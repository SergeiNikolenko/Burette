import { createWorkspaceDownloads } from './native-workspace-downloads.mjs';

const json = (value, status = 200) => Response.json(value, { status });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function decodeBase64(base64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Longest wait for the observation to show a finished tab or file action.
const settleTimeouts = { open_files: 10000, open_docking_view: 10000, focus: 6000, open_file: 6000 };

export function createWorkspaceTransport({ descriptor, assets, exchange, isClosed, observe, setDisplayMode, decorateState = value => value, agent = null, prepareOpen = () => {}, sourceChunkBytes = 192 * 1024 }) {
  const originals = window.fetch.bind(window);
  const downloads = createWorkspaceDownloads();
  const startupIds = new Set();
  // Actions being executed locally or acknowledged after settling. The host
  // re-lists an action until its acknowledgement lands; never run it twice.
  const handled = new Set();
  const handed = new Map();
  const sources = new Map();
  let latest = {};
  const initialActions = descriptor.view === 'ketcher' ? [{ type: 'open_ketcher' }]
    : Array.isArray(descriptor.dockingSets) && descriptor.dockingSets.length
      ? descriptor.dockingSets.map(set => ({
        type: 'open_docking_view',
        receptorPath: set.receptor,
        ligandPaths: set.ligands,
        ...(set.poseMode != null ? { poseMode: set.poseMode } : {}),
        ...(set.sceneMode != null ? { sceneMode: set.sceneMode } : {}),
        ...(set.activePose != null ? { activePose: set.activePose } : {}),
      }))
      : descriptor.view === 'docking'
        ? [{
          type: 'open_docking_view',
          receptorPath: descriptor.documents[0].path,
          ligandPaths: descriptor.documents.slice(1).map(item => item.path),
          ...(descriptor.dockingOptions || {}),
        }]
        : [];
  let pendingStartup;
  let seeded = descriptor.view !== 'ketcher' || !descriptor.documents?.length;
  let startupError;
  let runtimeError;
  function documentFor(path) {
    const item = descriptor.documents.find(item => item.path === path);
    if (!item) throw new Error('File is not authorized for this workspace.');
    return item;
  }
  function source(item) {
    // Session snapshots are immutable and bounded to 32 files / 32 MiB total.
    // Share concurrent reads and retain verified bytes across tab revisits.
    if (!sources.has(item.id)) sources.set(item.id, readSource(item).catch(error => {
      sources.delete(item.id);
      throw error;
    }));
    return sources.get(item.id);
  }
  async function readSource(item) {
    const bytes = new Uint8Array(item.byteCount);
    const chunkSize = sourceChunkBytes;
    const totalChunks = Math.ceil(item.byteCount / chunkSize);
    let nextIdx = 0;
    const concurrency = Math.min(totalChunks, 8);
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (nextIdx < totalChunks) {
        const idx = nextIdx++;
        const offset = idx * chunkSize;
        if (isClosed()) throw new Error('Workspace is closed.');
        const req = chunkSize !== 192 * 1024 ? { source: true, documentId: item.id, offset, chunkBytes: chunkSize } : { source: true, documentId: item.id, offset };
        const part = await exchange(req);
        if (isClosed() || part.closed) throw new Error('Workspace is closed.');
        const chunk = decodeBase64(part.dataBase64);
        const expectedEnd = Math.min(offset + chunkSize, item.byteCount);
        if (chunk.length !== expectedEnd - offset) throw new Error('Invalid document chunk size.');
        bytes.set(chunk, offset);
        if ((part.nextOffset ?? null) !== (expectedEnd < item.byteCount ? expectedEnd : null)) throw new Error('Invalid document continuation.');
      }
    }));
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
    if (digest !== item.sha256) throw new Error('Document source integrity check failed.');
    return bytes;
  }
  function state() {
    const active = latest.activeDocument?.path ? latest.activeDocument : null;
    const error = startupError || runtimeError;
    const baseErrors = Array.isArray(latest.errors) ? latest.errors : [];
    const errors = error && !baseErrors.includes(error) ? [...baseErrors, error] : baseErrors;
    return decorateState({ ...latest, mode: 'native-mcp-workspace', transport: 'mcp-app',
      capabilities: { addFiles: true },
      ready: initialActions.length === 0 && !pendingStartup && seeded && !error && Boolean(active?.ready || latest.activeSurface?.ready),
      ...(error ? { error } : {}),
      ...(errors.length || Array.isArray(latest.errors) ? { errors } : {}),
      activeDocument: active ? { ...active, id: latest.viewerAgent?.documentId } : null,
      selection: latest.scene?.selection?.counts ?? null,
      revision: latest.chemicalEditor?.structureRevision ?? 0,
    });
  }
  function reportError(message) {
    const normalized = String(message || 'Workspace error.').slice(0, 1000);
    runtimeError = normalized;
    const current = state();
    observe(current);
    return current;
  }
  const tabOperations = { activate_tab: 'focus', close_tab: 'close', move_tab: 'move', close_other_tabs: 'close_others', close_all_tabs: 'close_all' };
  function remember(id) {
    handled.add(id);
    if (handled.size > 256) handled.delete(handled.values().next().value);
  }
  async function acknowledge(actionId, { status, result }) {
    // Publish the settled state in the same exchange: the host writes state
    // before completion, so an observation after the reply is never older.
    const current = state();
    observe(current);
    await exchange({ state: current, completed: { actionId, result, ...(status === 'failed' ? { error: result?.error?.message || 'Workspace action failed.' } : {}) } });
  }
  function settled(action) {
    const tabs = latest.tabs || [];
    if (action.type === 'open_files') return action.paths.every(path => tabs.some(tab => tab.path === path)) && state().ready;
    if (action.type === 'open_docking_view') return Boolean(latest.activeDocument?.path?.startsWith('burette-docking://')) && state().ready;
    if (action.type !== 'manage_tabs') return true;
    if (action.operation === 'focus') return latest.activeTabId === action.tabId && state().ready;
    if (action.operation === 'open_file') return tabs.some(tab => tab.path === action.path) && state().ready;
    if (action.operation === 'close') return !tabs.some(tab => tab.id === action.tabId);
    if (action.operation === 'close_others') return tabs.every(tab => tab.id === action.tabId);
    if (action.operation === 'close_all') return tabs.length === 0;
    if (action.operation === 'move') return tabs.findIndex(tab => tab.id === action.tabId) === action.toIndex;
    return true;
  }
  async function settle(actionId, action, outcome) {
    if (outcome.status === 'completed' && action) {
      const deadline = Date.now() + (settleTimeouts[action.type === 'manage_tabs' ? action.operation : action.type] ?? 3000);
      while (!settled(action) && Date.now() < deadline && !isClosed()) await sleep(50);
      if (!settled(action)) outcome = { ...outcome, result: { ...outcome.result, settled: false } };
      if (action.type === 'set_workspace_panel' && agent) outcome = await agent.settlePanel(action, outcome);
      if (action.type === 'open_files' && outcome.status === 'completed') {
        const documents = state().documents || [];
        outcome = { ...outcome, result: { ...outcome.result, documents: action.paths.map(path => {
          const document = documents.find(item => item.path === path);
          return { path, renderer: document?.renderer ?? null, ...(document?.externalRenderer ? { externalRenderer: document.externalRenderer } : {}) };
        }) } };
      }
    }
    await acknowledge(actionId, outcome);
  }
  function runLocally(actionId, type, execute) {
    remember(actionId);
    void (async () => {
      let outcome;
      try { outcome = await execute(); }
      catch (error) { outcome = { status: 'failed', result: { ok: false, command: type, error: { code: 'ACTION_FAILED', message: String(error?.message || error).slice(0, 512) } } }; }
      await acknowledge(actionId, outcome);
    })().catch(() => handled.delete(actionId));
  }
  async function actions() {
    if (!pendingStartup && initialActions.length > 0) {
      const id = crypto.randomUUID();
      startupIds.add(id);
      pendingStartup = { id, action: initialActions.shift(), status: 'queued' };
    }
    if (!pendingStartup && !seeded && latest.chemicalEditor?.phase === 'ready') {
      seeded = true;
      const item = descriptor.documents[0];
      const text = new TextDecoder().decode(await source(item));
      const format = ['smi', 'smiles'].includes(item.format) ? 'smiles' : item.format === 'ket' ? 'ket' : 'mol';
      const content = format === 'mol' ? text.split('$$$$')[0].trimEnd() : text;
      if (new TextEncoder().encode(content).length > 65536) throw new Error('Molecular editor seed exceeds 64 KiB.');
      const id = crypto.randomUUID();
      startupIds.add(id);
      pendingStartup = { id, status: 'queued', action: { type: 'control_ketcher', apiVersion: 'burette-ketcher-agent/v1', actionId: id,
        surfaceId: latest.chemicalEditor.surfaceId, expectedRevision: latest.chemicalEditor.structureRevision,
        command: 'set_structure', format, content,
      } };
    }
    if (pendingStartup) return [pendingStartup];
    // Checkpoint restoration can settle without another renderer observation.
    // Keep the local loading cover and the host on the same fresh snapshot.
    const current = state();
    observe(current);
    const reply = await exchange({ state: current });
    if (reply.closed) { observe({ closed: true }); return []; }
    if (reply.documents) descriptor.documents = reply.documents;
    const queued = [];
    for (const item of reply.actions || []) {
      if (handled.has(item.actionId)) continue;
      let local;
      if (item.action.type === 'set_display_mode') {
        await exchange({ completed: { actionId: item.actionId, result: await setDisplayMode(item.action.mode) } });
      } else if (item.action.type === 'open_files') {
        prepareOpen(item.action.paths, item.action.view);
        const paths = item.action.paths.filter(path => !latest.tabs?.some(tab => tab.path === path));
        const existing = latest.tabs?.find(tab => tab.path === item.action.paths[0]);
        const action = paths.length ? { ...item.action, paths } : { type: 'manage_tabs', operation: 'focus', tabId: existing.id };
        handed.set(item.actionId, action);
        queued.push({ id: item.actionId, status: 'queued', action });
      } else if (item.action.type === 'replace_file') {
        runLocally(item.actionId, 'replace_file', async () => {
          const doc = descriptor.documents.find(d => d.id === item.action.documentId) || descriptor.documents[0];
          if (!doc) throw new Error('Updated document was not found in workspace descriptor.');
          sources.delete(doc.id);
          const bytes = await source(doc);
          const frames = [...document.querySelectorAll('iframe')];
          const wins = frames.map(f => { try { return f.contentWindow; } catch { return null; } }).filter(w => w?.BuretteViewerActions);
          const matchId = item.action.shellDocumentId || doc.id;
          const matchPath = item.action.previousPath || doc.path;
          const frameWin = wins.find(w => w.BuretteConfig?.documentId === matchId)
            || wins.find(w => w.BuretteConfig?.path === matchPath || w.BuretteConfig?.sourcePath === matchPath)
            || wins[0];
          if (!frameWin) throw new Error('No active viewer frame available for in-place replacement.');
          const prevCfg = frameWin.BuretteConfig || {};
          const nextCfg = {
            ...prevCfg,
            documentId: prevCfg.documentId || doc.id,
            label: doc.label,
            path: doc.path,
            sourcePath: doc.path,
            sourceExtension: doc.format,
            molstarFormat: undefined,
            format: doc.format,
            byteCount: doc.byteCount,
            binary: doc.format === 'mvsx',
            docking: null,
            stagedEntries: [],
          };
          const result = await frameWin.BuretteViewerActions.run({ type: 'replace_document', config: nextCfg, bytes: new frameWin.Uint8Array(bytes) });
          if (!result?.ok) throw new Error(result?.error?.message || 'In-place document replacement failed.');
          return { status: 'completed', result: { ok: true, command: 'replace_file', documentId: doc.id, label: doc.label, path: doc.path, sha256: doc.sha256 } };
        });
      } else if (!tabOperations[item.action.type] && !['manage_tabs', 'open_ketcher', 'open_files', 'open_docking_view', 'set_workspace_panel'].includes(item.action.type)
        && item.documentId !== state().activeDocument?.id) {
        await exchange({ completed: { actionId: item.actionId, error: 'The active document changed before execution.', result: { ok: false, error: { code: 'STALE_TARGET', message: 'Observe the active document again.' } } } });
      } else if ((local = agent?.intercept(item.action, state))) runLocally(item.actionId, item.action.type, local);
      else {
        const action = tabOperations[item.action.type]
          ? { ...item.action, type: 'manage_tabs', operation: tabOperations[item.action.type], tabId: item.action.tabId || latest.activeTabId } : item.action;
        handed.set(item.actionId, action);
        queued.push({ id: item.actionId, status: 'queued', action });
      }
    }
    return queued;
  }
  async function request(input, init = {}) {
    if (isClosed()) throw new Error('Workspace is closed.');
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (raw.startsWith('blob:') || raw.startsWith('data:')) return originals(input, init);
    const url = new URL(raw, 'https://burette.invalid/');
    const path = url.pathname;
    const method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const body = () => JSON.parse(typeof init.body === 'string' ? init.body : '{}');
    if (url.origin !== 'https://burette.invalid' && url.origin !== location.origin) throw new Error('Network access is not enabled in this workspace.');
    if (path.startsWith('/__burette/runtime/') || path.startsWith('/shell/')) return assets.response(assets.resolve(url.href.replace(url.origin, '')));
    if (path === '/__burette/rdkit-wasm') return assets.response('runtime/rdkit/RDKit_minimal.wasm');
    if (path === '/__burette/trajectory-pair') return json({ error: 'No implicit trajectory pairing in an explicit native workspace.' }, 404);
    if (path === '/__burette/read-file' || path.startsWith('/@fs/') || path === '/__burette/read-text-file') {
      const item = documentFor(path.startsWith('/@fs/') ? decodeURIComponent(path.slice(4)) : url.searchParams.get('path'));
      const bytes = await source(item);
      if (path === '/__burette/read-text-file') return json({ id: item.id, path: item.path, title: item.label, extension: item.format, language: 'text', content: new TextDecoder().decode(bytes), byteCount: bytes.length, truncated: false, modifiedAt: null });
      return new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream', 'X-Burette-Source-Bytes': String(bytes.length) } });
    }
    if (path === '/__burette/file-action') {
      const action = body();
      return json(await exchange({ fileAction: { type: action.type, documentId: documentFor(action.path).id, targetId: action.targetId } }));
    }
    if (path === '/__burette/xyzrender-export' && method === 'POST') return json(downloads.save(body()));
    if (path === '/__burette/xyzrender') {
      const { path: inputPath, inputDataBase64, inputExtension, preset, orientationRef, orientation, animation, exportFormat, activeModel, controls } = body();
      const documentId = inputDataBase64 ? undefined : documentFor(inputPath).id;
      const render = () => exchange({ xyzrender: { documentId, inputDataBase64, inputExtension, preset, orientationRef, orientation, animation, exportFormat, activeModel, controls } });
      const tracked = agent && descriptor.documents.some(item => item.path === inputPath);
      return json(await (tracked ? agent.xyzrender(inputPath, { preset, controls }, render) : render()));
    }
    if (path === '/__burette/dev-files') return json({ files: descriptor.documents.map(item => item.path), truncated: false, scannedEntries: descriptor.documents.length, scannedDirectories: 0 });
    if (path === '/__burette/agent-session/observe.json') {
      if (method === 'PUT') { latest = body(); observe(state()); }
      return json(state());
    }
    if (path === '/__burette/agent-session/actions.json') {
      if (method === 'GET') return json({ actions: await actions() });
      for (const item of body().actions || []) {
        if (!['completed', 'failed'].includes(item.status)) continue;
        if (startupIds.has(item.id)) {
          pendingStartup = null;
          if (item.status === 'failed') {
            startupError = item.result?.error?.message || 'Workspace initialization failed.';
            observe(state());
          }
        } else if (!handled.has(item.id)) {
          remember(item.id);
          const action = handed.get(item.id);
          handed.delete(item.id);
          void settle(item.id, action, { status: item.status, result: item.result }).catch(() => handled.delete(item.id));
        }
      }
      return json({ ok: true });
    }
    return json({ error: `This operation is not available in the native workspace: ${path}` }, 404);
  }
  return { fetch: (input, init) => request(input, init).catch(error => json({ error: error.message }, 400)), state, source, reportError,
    dispose() { downloads.dispose(); latest = {}; initialActions.length = 0; pendingStartup = null; startupError = undefined; runtimeError = undefined; startupIds.clear(); sources.clear(); handled.clear(); handed.clear(); },
  };
}
