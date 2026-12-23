import { open, readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const defaultChunkBytes = 192 * 1024;
const maxChunkBytes = 512 * 1024;
const batchMaxBytes = 512 * 1024;
const batchMaxPaths = 64;
const installedRoot = fileURLToPath(new URL('../assets/native-workspace/', import.meta.url));
const sourceRoot = fileURLToPath(new URL('../plugins/burette-agent/assets/native-workspace/', import.meta.url));
const manifestCache = new Map();
const criticalRuntimeAssets = [
  'runtime/viewer.js',
  'runtime/molstar.js',
  'runtime/viewer-shell.js',
  'runtime/viewer-runtime.css',
  'runtime/index.html',
];

async function loadManifest(assetsRoot) {
  const root = assetsRoot || await realpath(installedRoot).catch(() => sourceRoot);
  const cached = manifestCache.get(root);
  if (cached) return cached;
  const resolvedRoot = await realpath(root);
  const rawManifest = await readFile(join(resolvedRoot, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(rawManifest);
  const manifestGzipBase64 = gzipSync(Buffer.from(rawManifest, 'utf8')).toString('base64');
  const entry = { resolvedRoot, manifest, manifestGzipBase64 };
  if (manifestCache.size >= 16) manifestCache.delete(manifestCache.keys().next().value);
  manifestCache.set(root, entry);
  return entry;
}

async function readPackedRange(resolvedRoot, entry, offset, length) {
  const target = join(resolvedRoot, `${entry.sha256}.gz`);
  const path = await realpath(target);
  if (path !== resolve(resolvedRoot, `${entry.sha256}.gz`)) throw new Error('Packaged asset must not be a symbolic link.');
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== entry.packedBytes || info.size > 24 * 1024 * 1024) throw new Error('Invalid packaged asset size.');
    const bytes = Buffer.alloc(Math.min(length, info.size - offset));
    let read = 0;
    while (read < bytes.length) {
      const part = await handle.read(bytes, read, bytes.length - read, offset + read);
      if (!part.bytesRead) throw new Error('Packaged asset is truncated.');
      read += part.bytesRead;
    }
    return { bytes, nextOffset: offset + read < info.size ? offset + read : null };
  } finally { await handle.close(); }
}

export async function verifyMcpAppAssets(assetsRoot) {
  const root = assetsRoot || await realpath(installedRoot).catch(() => sourceRoot);
  let resolvedRoot;
  let manifest;
  try {
    resolvedRoot = await realpath(root);
    manifest = JSON.parse(await readFile(join(resolvedRoot, 'manifest.json'), 'utf8'));
  } catch (error) {
    throw new Error(`Burette widget runtime assets are missing or unreadable (${error.message}). Reload or restart Codex to refresh the Burette plugin.`);
  }
  const assets = manifest?.assets;
  if (!assets || typeof assets !== 'object') {
    throw new Error('Burette widget asset manifest is invalid. Reload or restart Codex to refresh the Burette plugin.');
  }
  const candidates = new Set();
  if (typeof manifest.entry === 'string' && Object.hasOwn(assets, manifest.entry)) candidates.add(manifest.entry);
  if (Array.isArray(manifest.styles)) {
    for (const stylePath of manifest.styles) {
      if (typeof stylePath === 'string' && Object.hasOwn(assets, stylePath)) candidates.add(stylePath);
    }
  }
  for (const runtimePath of criticalRuntimeAssets) {
    if (Object.hasOwn(assets, runtimePath)) candidates.add(runtimePath);
  }
  if (candidates.size === 0) {
    for (const key of Object.keys(assets).slice(0, 8)) candidates.add(key);
  }
  for (const assetPath of candidates) {
    const entry = assets[assetPath];
    if (!entry || !/^[a-f0-9]{64}$/u.test(entry.sha256)) {
      throw new Error(`Burette widget asset manifest entry is invalid (${assetPath}). Reload or restart Codex to refresh the Burette plugin.`);
    }
    const expected = resolve(resolvedRoot, `${entry.sha256}.gz`);
    let actual;
    try {
      actual = await realpath(expected);
    } catch {
      throw new Error(`Burette widget runtime asset is missing (${assetPath}). Reload or restart Codex to refresh the Burette plugin.`);
    }
    if (actual !== expected) {
      throw new Error(`Burette widget runtime asset must not be a symbolic link (${assetPath}).`);
    }
    const info = await stat(actual);
    if (!info.isFile() || info.size !== entry.packedBytes || info.size > 24 * 1024 * 1024) {
      throw new Error(`Burette widget runtime asset is corrupted (${assetPath}: expected ${entry.packedBytes} bytes, found ${info.size}). Reload or restart Codex to refresh the Burette plugin.`);
    }
  }
  return { ok: true, checked: candidates.size };
}

// Only build-manifest entries are addressable. Never interpret an asset request
// as a filesystem path, and never expose packed bytes to model-visible output.
export async function readMcpAppAsset(request, assetsRoot) {
  const { resolvedRoot, manifest, manifestGzipBase64 } = await loadManifest(assetsRoot);
  if (request.manifest === true) {
    if (request.compressed === true) return { manifestGzipBase64, batchMaxBytes, maxChunkBytes };
    return { manifest, batchMaxBytes, maxChunkBytes };
  }
  if (Array.isArray(request.paths)) {
    if (request.paths.length < 1 || request.paths.length > batchMaxPaths) throw new Error('Invalid packaged asset batch size.');
    let totalPacked = 0;
    const entries = request.paths.map(assetPath => {
      const entry = Object.hasOwn(manifest.assets, assetPath) ? manifest.assets[assetPath] : null;
      if (!entry || !/^[a-f0-9]{64}$/u.test(entry.sha256)) throw new Error('Unknown packaged workspace asset.');
      totalPacked += entry.packedBytes;
      return [assetPath, entry];
    });
    if (totalPacked > batchMaxBytes) throw new Error('Packaged asset batch exceeds size limit.');
    const items = Object.fromEntries(await Promise.all(entries.map(async ([assetPath, entry]) => {
      const { bytes } = await readPackedRange(resolvedRoot, entry, 0, entry.packedBytes);
      return [assetPath, bytes.toString('base64')];
    })));
    return { items };
  }
  const entry = Object.hasOwn(manifest.assets, request.path) ? manifest.assets[request.path] : null;
  if (!entry || !/^[a-f0-9]{64}$/u.test(entry.sha256)) throw new Error('Unknown packaged workspace asset.');
  const offset = request.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= entry.packedBytes) throw new Error('Invalid asset offset.');
  const requestedChunk = request.chunkBytes ?? defaultChunkBytes;
  const chunkSize = Number.isSafeInteger(requestedChunk) ? Math.max(64 * 1024, Math.min(maxChunkBytes, requestedChunk)) : defaultChunkBytes;
  const { bytes, nextOffset } = await readPackedRange(resolvedRoot, entry, offset, chunkSize);
  return { dataBase64: bytes.toString('base64'), nextOffset };
}
