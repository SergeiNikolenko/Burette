// Transport adapter for the shared build: executable modules remain modules,
// including cycles and lazy imports. No eval, HTTP listener, or CDN fallback.
export const LAZY_WORKER_PREFIX = 'https://burette.invalid/__burette_lazy_worker__/';

export function decodeBase64(base64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isWorkerAssetPath(path) {
  return /(?:^|\/)[^/]*worker[^/]*\.js$/iu.test(path);
}

function isDeferredCssResource(url) {
  return url.includes('KaTeX_') || url.includes('onboarding/guides/');
}

export function createWorkspaceAssets({ manifest, exchange, isClosed, onProgress = () => {}, batchMaxBytes = 0, maxChunkBytes = 192 * 1024 }) {
  const assets = new Map();
  const mapped = new Set();
  const urls = new Set();
  const deferredCssBlocks = [];
  let moduleQueue = Promise.resolve();
  let activeReads = 0;
  let transferredBytes = 0;
  const waitingReads = [];
  const maxConcurrentReads = batchMaxBytes > 0 ? 8 : 4;
  async function readChunk(request) {
    if (activeReads >= maxConcurrentReads) await new Promise(resolve => waitingReads.push(resolve));
    else activeReads += 1;
    try { assertOpen(); return await exchange(request); }
    finally {
      const next = waitingReads.shift();
      if (next) next();
      else activeReads -= 1;
    }
  }
  const originalFetch = window.fetch.bind(window);
  const assertOpen = () => { if (isClosed()) throw new Error('Burette workspace is closed.'); };
  const resolve = (path, base = 'shell/index.js') => {
    const url = new URL(path, `https://burette.invalid/${base}`);
    if (url.origin !== 'https://burette.invalid') throw new Error('External workspace assets are not allowed.');
    return url.pathname.replace(/^\/(?:__burette\/)?/u, '');
  };
  async function materializeAsset(path, entry, chunks) {
    const buffer = await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    if (buffer.byteLength !== entry.byteCount) throw new Error('Workspace asset size mismatch.');
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))].map(value => value.toString(16).padStart(2, '0')).join('');
    if (digest !== entry.sha256) throw new Error('Workspace asset integrity check failed.');
    assertOpen();
    let contents = buffer;
    if (entry.mimeType !== 'text/css' && entry.resources?.length) {
      contents = new TextDecoder().decode(buffer);
      const parentIsWorker = isWorkerAssetPath(path);
      const eager = [];
      for (const resource of entry.resources) {
        if (!parentIsWorker && isWorkerAssetPath(resource)) {
          contents = contents.replaceAll(JSON.stringify(`burette-packaged:${resource}`), JSON.stringify(`${LAZY_WORKER_PREFIX}${resource}`));
        } else {
          eager.push(resource);
        }
      }
      if (eager.length) {
        prefetchBatch(eager);
        const resolvedUrls = await Promise.all(eager.map(resource => asset(resource)));
        for (let i = 0; i < eager.length; i += 1) {
          contents = contents.replaceAll(JSON.stringify(`burette-packaged:${eager[i]}`), JSON.stringify(resolvedUrls[i]));
        }
      }
    }
    if (entry.mimeType === 'text/css') {
      let css = new TextDecoder().decode(buffer);
      // Defer KaTeX font-face blocks (dropping obsolete .woff/.ttf fallbacks) and onboarding
      // guide banners so the core stylesheet paints without 62 serial round-trips.
      if (css.includes('KaTeX_') || css.includes('onboarding/guides/')) {
        const deferredParts = [];
        css = css.replace(/@font-face\{[^}]*KaTeX_[^}]*\}/gu, block => {
          const woff2Only = block.replace(/,url\([^)]*\.(?:woff|ttf)\)format\([^)]*\)/gu, '');
          deferredParts.push(woff2Only);
          return '';
        });
        css = css.replace(/\.contextual-guide-[a-z-]+\{[^}]*onboarding\/guides\/[^}]*\}/gu, block => {
          deferredParts.push(block);
          return block.replace(/url\([^)]*onboarding\/guides\/[^)]*\)/gu, 'none');
        });
        if (deferredParts.length) deferredCssBlocks.push({ basePath: path, css: deferredParts.join('\n') });
      }
      const references = [...css.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/gu)].filter(match => !match[1].startsWith('data:') && !match[1].startsWith('#'));
      if (references.length) {
        const resolvedPaths = [...new Set(references.map(match => resolve(match[1], path)))];
        prefetchBatch(resolvedPaths);
        const resolvedMap = new Map(await Promise.all(resolvedPaths.map(async p => [p, await asset(p)])));
        for (const match of references) css = css.replace(match[0], `url("${resolvedMap.get(resolve(match[1], path))}")`);
      }
      contents = css;
    }
    assertOpen();
    const url = URL.createObjectURL(new Blob([contents], { type: entry.mimeType }));
    urls.add(url);
    return url;
  }

  function prefetchBatch(paths) {
    if (!batchMaxBytes || !Array.isArray(paths) || !paths.length) return;
    const small = [];
    const large = [];
    const seen = new Set();
    for (const path of paths) {
      if (seen.has(path) || assets.has(path)) continue;
      seen.add(path);
      const entry = Object.hasOwn(manifest.assets, path) ? manifest.assets[path] : null;
      if (!entry) continue;
      if (entry.packedBytes <= batchMaxBytes) small.push([path, entry]);
      else large.push(path);
    }
    // Pack small files into <= batchMaxBytes / <= 64 path batches.
    small.sort((a, b) => b[1].packedBytes - a[1].packedBytes);
    const batches = [];
    for (const item of small) {
      let target = batches.find(b => b.paths.length < 64 && b.bytes + item[1].packedBytes <= batchMaxBytes);
      if (!target) { target = { paths: [], entries: [], bytes: 0 }; batches.push(target); }
      target.paths.push(item[0]);
      target.entries.push(item[1]);
      target.bytes += item[1].packedBytes;
    }
    for (const batch of batches) {
      const requestPromise = readChunk({ asset: { paths: batch.paths } });
      batch.paths.forEach((path, idx) => {
        const entry = batch.entries[idx];
        const promise = requestPromise.then(reply => {
          assertOpen();
          const b64 = reply?.items?.[path];
          if (typeof b64 !== 'string') throw new Error(`Workspace asset batch missing ${path}.`);
          const bytes = decodeBase64(b64);
          if (bytes.length !== entry.packedBytes) throw new Error('Workspace asset is incomplete.');
          transferredBytes += bytes.length;
          onProgress({ transferredBytes });
          return materializeAsset(path, entry, [bytes]);
        }).catch(error => { assets.delete(path); throw error; });
        assets.set(path, promise);
      });
    }
    for (const path of large) void asset(path).catch(() => {});
  }

  async function hydrateDeferredStyles() {
    if (!deferredCssBlocks.length || isClosed()) return;
    const blocks = deferredCssBlocks.splice(0, deferredCssBlocks.length);
    const allRefs = [];
    for (const block of blocks) {
      for (const match of block.css.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/gu)) {
        if (!match[1].startsWith('data:') && !match[1].startsWith('#')) allRefs.push(resolve(match[1], block.basePath));
      }
    }
    const uniquePaths = [...new Set(allRefs)].filter(p => Object.hasOwn(manifest.assets, p));
    if (!uniquePaths.length) return;
    prefetchBatch(uniquePaths);
    const resolvedMap = new Map(await Promise.all(uniquePaths.map(async p => [p, await asset(p)])));
    if (isClosed()) return;
    const cssText = blocks.map(block => block.css.replace(/url\(\s*["']?([^\s"')]+)["']?\s*\)/gu, (full, ref) => {
      if (ref.startsWith('data:') || ref.startsWith('#')) return full;
      const blobUrl = resolvedMap.get(resolve(ref, block.basePath));
      return blobUrl ? `url("${blobUrl}")` : full;
    })).join('\n');
    if (typeof document !== 'undefined' && document.head) {
      const style = document.createElement('style');
      style.dataset.buretteWorkspaceStyle = 'deferred';
      style.textContent = cssText;
      document.head.appendChild(style);
    }
  }

  async function asset(path) {
    assertOpen();
    const entry = Object.hasOwn(manifest.assets, path) ? manifest.assets[path] : null;
    if (!entry) throw new Error(`Unknown workspace asset: ${path}`);
    if (!assets.has(path)) assets.set(path, (async () => {
      const chunkBytes = maxChunkBytes;
      if (!Number.isSafeInteger(entry.packedBytes) || entry.packedBytes < 1 || entry.packedBytes > 24 * 1024 * 1024) throw new Error('Invalid workspace asset bounds.');
      const chunks = await Promise.all(Array.from({ length: Math.ceil(entry.packedBytes / chunkBytes) }, async (_, index) => {
        const offset = index * chunkBytes;
        assertOpen();
        const req = chunkBytes !== 192 * 1024 ? { asset: { path, offset, chunkBytes } } : { asset: { path, offset } };
        const part = await readChunk(req);
        assertOpen();
        const bytes = decodeBase64(part.dataBase64);
        const end = Math.min(offset + chunkBytes, entry.packedBytes);
        if (bytes.length !== end - offset) throw new Error('Workspace asset is incomplete.');
        if ((part.nextOffset ?? null) !== (end < entry.packedBytes ? end : null)) throw new Error('Invalid workspace asset continuation.');
        transferredBytes += bytes.length;
        onProgress({ transferredBytes });
        return bytes;
      }));
      return materializeAsset(path, entry, chunks);
    })().catch(error => { assets.delete(path); throw error; }));
    return assets.get(path);
  }
  async function prepareModule(path) {
    assertOpen();
    const needed = new Set();
    const visit = name => {
      if (needed.has(name)) return;
      const entry = manifest.assets[name];
      if (!entry || entry.mimeType !== 'text/javascript') throw new Error(`Unknown workspace module: ${name}`);
      needed.add(name);
      entry.dependencies.forEach(visit);
    };
    visit(path);
    const imports = {};
    prefetchBatch([...needed]);
    await Promise.all([...needed].map(async name => { imports[`burette:${name}`] = await asset(name); }));
    assertOpen();
    return { url: await asset(path), imports };
  }
  async function importModule(path) {
    // Serialize import-map extension, but not module evaluation: a module may
    // itself await a lazy import while being evaluated.
    const prepare = moduleQueue.then(async () => {
      const prepared = await prepareModule(path);
      const imports = Object.fromEntries(Object.entries(prepared.imports).filter(([name]) => !mapped.has(name)));
      const names = Object.keys(imports);
      if (names.length) {
        const map = document.createElement('script');
        map.type = 'importmap';
        map.textContent = JSON.stringify({ imports });
        document.head.appendChild(map);
        names.forEach(name => mapped.add(name));
      }
      return prepared.url;
    });
    moduleQueue = prepare.catch(() => {});
    return import(await prepare);
  }
  return {
    asset, importModule, prepareModule, prefetchBatch, hydrateDeferredStyles, resolve,
    importModuleAt: (base, path) => importModule(resolve(path, base)),
    moduleBase: path => `https://burette.invalid/${path}`,
    response: async path => originalFetch(await asset(path)),
    dispose() { for (const url of urls) URL.revokeObjectURL(url); urls.clear(); assets.clear(); mapped.clear(); },
    snapshot: () => ({ loadedAssetCount: urls.size, loadedModuleCount: mapped.size }),
  };
}
