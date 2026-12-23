import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { localFileAction } from './local-file-actions.mjs';
import { mcpFileActionPath } from './mcp-app-file-actions.mjs';
import { renderNativeWorkspaceXyz } from './native-workspace-xyzrender.mjs';
import { readMcpAppAsset, verifyMcpAppAssets } from './mcp-app-assets.mjs';
import { MAX_WORKSPACE_FILES, snapshotMcpDocuments, appendMcpDocuments, replaceMcpDocument } from './mcp-app-documents.mjs';
import { captureToolResult } from './mcp-app-capture.mjs';
import { mcpAppCheckpoint } from './mcp-app-checkpoint.mjs';
import { completeMcpAction, enqueueMcpAction, pendingMcpActions, readMcpAction, withMcpAdmission } from './mcp-app-action-log.mjs';
import { openMcpSession } from './mcp-app-open.mjs';
import { molecularSessionRoot, molecularCapabilities, molecularSessionAction } from './molecular-session-actions.mjs';
import { compactViewerActionError, validateMcpAppAction, xyzrenderOpenNotes } from './mcp-app-action-rules.mjs';
import { readRemoteRecentCandidates } from './mcp-remote-recent.mjs';

const root = join(tmpdir(), 'burette-mcp-app');
const maxStateBytes = 64 * 1024;
const apiVersion = 'burette-mcp-app/v1';
const actions = new Set(['focus_ligand', 'select_residues', 'focus_selection', 'reset_camera', 'clear_selection', 'set_display_mode', 'set_molstar_style', 'hide_components', 'show_components', 'color_by_chain', 'set_scene_motion', 'set_scene_wiggle', 'rotate_camera', 'observe_scene', 'capture_scene', 'activate_tab', 'close_tab', 'close_other_tabs', 'close_all_tabs', 'move_tab']);
const workspaceActions = new Set(['query_atoms', 'query_groups', 'named_selection', 'select_atoms', 'measure_geometry', 'list_scene_layers', 'patch_scene_layers', 'open_ketcher', 'control_ketcher', 'open_files', 'replace_file', 'open_docking_view', 'set_sdf_pose_mode', 'set_sdf_pose_index', 'set_sdf_context_style', 'set_sdf_context_opacity', 'set_sdf_context_color', 'story_observe', 'story_control', 'manage_tabs', 'set_workspace_panel', 'set_xyzrender_view']);
const workspaceShellActions = new Set(['activate_tab', 'close_tab', 'close_other_tabs', 'close_all_tabs', 'move_tab', 'set_display_mode', 'open_ketcher', 'open_files', 'replace_file', 'open_docking_view', 'manage_tabs', 'set_workspace_panel']);

async function writeJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await rename(temporary, path);
}

async function directory(sessionId) {
  if (!/^[0-9a-f-]{36}$/u.test(sessionId || '')) throw new Error('Invalid MCP App session ID.');
  const durable = join(molecularSessionRoot, sessionId);
  if (await stat(join(durable, 'session.json')).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) return durable;
  return join(root, sessionId);
}

async function readSession(sessionId) {
  try { return JSON.parse(await readFile(join(await directory(sessionId), 'session.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const recentViewerExtensions = ['.pdb', '.ent', '.pdbqt', '.pqr', '.cif', '.mmcif', '.gro', '.mol2', '.sdf', '.sd', '.mol', '.smi', '.smiles', '.xyz', '.ket', '.rxn', '.mvsj', '.mvsx',
  ...['.pdb', '.ent', '.cif', '.mmcif'].flatMap(extension => ['.gz', '.bgz', '.bgzf'].map(suffix => extension + suffix))];

function isOpenableRecentPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return false;
  const lower = path.toLowerCase();
  return recentViewerExtensions.some(extension => lower.endsWith(extension));
}

function isInternalComputeArtifact(path) {
  return path.includes('/Application Support/com.local.BuretteV10/compute/artifacts/');
}

async function readSessionDirCandidates(dirPath, excludedRoots) {
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const sessions = (await Promise.all(entries.filter(entry => entry.isDirectory() && /^[0-9a-f-]{36}$/u.test(entry.name)).map(entry => {
    const path = join(dirPath, entry.name, 'session.json');
    return stat(path).then(info => ({ path, openedAtMs: info.mtimeMs }), () => null);
  }))).filter(Boolean).sort((a, b) => b.openedAtMs - a.openedAtMs).slice(0, 64);
  const candidates = [];
  for (const session of sessions) {
    const documents = await readFile(session.path, 'utf8').then(text => JSON.parse(text).documents, () => null);
    for (const document of Array.isArray(documents) ? documents.toReversed() : []) {
      const { path, label, format } = document || {};
      if (!isOpenableRecentPath(path) || excludedRoots.some(prefix => path.startsWith(`${prefix}/`))) continue;
      candidates.push({ path, label: label || basename(path), format: format || '', openedAtMs: session.openedAtMs });
    }
  }
  return candidates;
}

async function readDesktopRecentCandidates(desktopRecentPath) {
  if (!desktopRecentPath) return [];
  const data = await readFile(desktopRecentPath, 'utf8').then(JSON.parse, () => null);
  const documents = Array.isArray(data?.documents) ? data.documents : [];
  const candidates = [];
  for (const document of documents) {
    const { path, title, extension, openedAt } = document || {};
    if (!isOpenableRecentPath(path) || isInternalComputeArtifact(path)) continue;
    const openedAtMs = typeof openedAt === 'number' && Number.isFinite(openedAt) ? openedAt : Date.parse(String(openedAt || ''));
    candidates.push({
      path,
      label: typeof title === 'string' && title.trim() ? title.trim() : basename(path),
      format: typeof extension === 'string' ? extension.toLowerCase() : '',
      openedAtMs: Number.isFinite(openedAtMs) ? openedAtMs : 0,
    });
  }
  return candidates;
}

// Start page of an empty workspace: the newest molecular files opened across
// local MCP sessions, durable autonomous sessions, desktop Burette, and
// reachable remote SSH machines.
export async function recentMcpDocuments(limit = 12, options = {}) {
  const mcpRoot = options.mcpRoot ?? root;
  const durableRoot = options.durableRoot ?? molecularSessionRoot;
  const desktopRecentPaths = options.desktopRecentPath === undefined
    ? [
      join(homedir(), 'Library', 'Application Support', 'com.local.BuretteV10', 'recent-documents-v1.json'),
      join(homedir(), '.config', 'com.local.BuretteV10', 'recent-documents-v1.json'),
      join(homedir(), '.local', 'share', 'com.local.BuretteV10', 'recent-documents-v1.json'),
    ]
    : (options.desktopRecentPath ? [options.desktopRecentPath] : []);
  const includeRemote = options.includeRemote ?? (
    options.mcpRoot === undefined && options.durableRoot === undefined && options.desktopRecentPath === undefined
  );
  // Sketches live inside session directories and die with them.
  const excludedRoots = (await Promise.all([mcpRoot, durableRoot].map(async dir => [dir, await realpath(dir).catch(() => null)])))
    .flat()
    .filter(Boolean);
  const [tempCandidates, durableCandidates, desktopLists, remoteCandidates] = await Promise.all([
    readSessionDirCandidates(mcpRoot, excludedRoots),
    readSessionDirCandidates(durableRoot, excludedRoots),
    Promise.all(desktopRecentPaths.map(readDesktopRecentCandidates)),
    includeRemote
      ? (options.fetchRemoteRecent
        ? options.fetchRemoteRecent(recentViewerExtensions)
        : readRemoteRecentCandidates(recentViewerExtensions, options.remoteOptions)).catch(() => [])
      : Promise.resolve([]),
  ]);
  const merged = [...tempCandidates, ...durableCandidates, ...desktopLists.flat(), ...remoteCandidates]
    .sort((a, b) => b.openedAtMs - a.openedAtMs);
  const recent = new Map();
  for (const item of merged) {
    if (recent.size >= limit) break;
    const key = item.host ? `${item.host}:${item.path}` : item.path;
    if (recent.has(key)) continue;
    if (item.host) {
      const openedAt = item.openedAtMs > 0 ? new Date(item.openedAtMs).toISOString() : '';
      recent.set(key, { path: item.path, label: item.label, format: item.format, openedAt, host: item.host });
      continue;
    }
    if (await stat(item.path).then(info => info.isFile(), () => false)) {
      const openedAt = item.openedAtMs > 0 ? new Date(item.openedAtMs).toISOString() : '';
      recent.set(key, { path: item.path, label: item.label, format: item.format, openedAt });
    }
  }
  return [...recent.values()];
}

// The CLI owns this transport. MCP only forwards bounded operations to it.
export async function runMcpAppOperation(input, { assetRoot } = {}) {
  if (input.operation === 'open') {
    if (assetRoot && input.workspace) await verifyMcpAppAssets(assetRoot);
    const normalizedView = input.dockingSets != null ? 'docking' : (input.view === 'editor' ? 'ketcher' : input.view);
    if (normalizedView != null && !['auto', 'ketcher', 'docking', 'xyzrender'].includes(normalizedView)) throw new Error('Unknown native workspace view.');
    if (input.displayMode != null && !['inline', 'fullscreen'].includes(input.displayMode)) throw new Error('Display mode must be inline or fullscreen.');
    if (input.additionalFiles != null && (!Array.isArray(input.additionalFiles) || input.additionalFiles.length > MAX_WORKSPACE_FILES - 1)) throw new Error(`A native workspace supports at most ${MAX_WORKSPACE_FILES} files.`);
    if (input.poseMode != null && !['single', 'all'].includes(input.poseMode)) throw new Error('poseMode must be single or all.');
    if (input.sceneMode != null && !['structureAll', 'structurePoses'].includes(input.sceneMode)) throw new Error('sceneMode must be structureAll or structurePoses.');
    if (input.activePose != null && (!Number.isInteger(input.activePose) || input.activePose < 0)) throw new Error('activePose must be a non-negative integer.');
    if (input.dockingSets != null) {
      if (!Array.isArray(input.dockingSets) || !input.dockingSets.length || input.dockingSets.length > 8) throw new Error('dockingSets must contain between 1 and 8 entries.');
      for (const set of input.dockingSets) {
        if (set?.poseMode != null && !['single', 'all'].includes(set.poseMode)) throw new Error('dockingSets poseMode must be single or all.');
        if (set?.sceneMode != null && !['structureAll', 'structurePoses'].includes(set.sceneMode)) throw new Error('dockingSets sceneMode must be structureAll or structurePoses.');
        if (set?.activePose != null && (!Number.isInteger(set.activePose) || set.activePose < 0)) throw new Error('dockingSets activePose must be a non-negative integer.');
      }
    }
    if (input.entrypoint != null && !['file', 'thread', 'global'].includes(input.entrypoint)) throw new Error('Unknown host entrypoint.');
    return openMcpSession(input.autonomous ? molecularSessionRoot : root, input, async (sessionId, sessionDir) => {
      let sourceFile = input.file;
      if (input.structure != null) {
        sourceFile = join(sessionDir, `sketch.${input.structure.format}`);
        await writeFile(sourceFile, input.structure.content, { mode: 0o600, flag: 'wx' });
      }
      const rawFiles = input.dockingSets != null
        ? input.dockingSets.flatMap(set => [set.receptor, ...set.ligands])
        : [sourceFile, ...(input.additionalFiles || [])];
      const { snapshots } = input.empty ? { snapshots: [] } : await snapshotMcpDocuments(rawFiles, input.autonomous ? false : input.workspace);
      if (normalizedView === 'docking' && input.dockingSets == null && snapshots.length < 2) throw new Error('Docking requires a receptor and at least one ligand file.');
      if (normalizedView === 'ketcher' && snapshots.length > 0 && !['mol', 'sdf', 'sd', 'smi', 'smiles', 'ket', 'rxn'].includes(snapshots[0].document.format)) throw new Error('The molecular editor requires MOL, SDF, SMILES, KET or RXN input.');
      let resolvedDockingSets;
      if (input.dockingSets != null) {
        resolvedDockingSets = await Promise.all(input.dockingSets.map(async set => {
          const receptor = await realpath(set.receptor);
          const ligands = await Promise.all(set.ligands.map(path => realpath(path)));
          const poseMode = set.poseMode ?? input.poseMode;
          const sceneMode = set.sceneMode ?? input.sceneMode;
          const activePose = set.activePose ?? input.activePose;
          return { receptor, ligands, ...(poseMode != null ? { poseMode } : {}), ...(sceneMode != null ? { sceneMode } : {}), ...(activePose != null ? { activePose } : {}) };
        }));
      }
      const dockingOptions = normalizedView === 'docking' && resolvedDockingSets == null
        ? { ...(input.poseMode != null ? { poseMode: input.poseMode } : {}), ...(input.sceneMode != null ? { sceneMode: input.sceneMode } : {}), ...(input.activePose != null ? { activePose: input.activePose } : {}) }
        : null;
      await mkdir(join(sessionDir, 'actions'), { mode: 0o700 });
      const { label, format, byteCount, sha256 } = snapshots[0]?.document ?? { label: 'Burette', format: null, byteCount: 0, sha256: null };
      const session = { apiVersion, sessionId, token: randomUUID(), label, format, byteCount, sha256, documents: snapshots.map(item => item.document), requestedDisplayMode: input.displayMode || 'inline', ...(input.workspace ? { workspace: true, view: normalizedView || 'auto' } : {}), ...(resolvedDockingSets ? { dockingSets: resolvedDockingSets } : {}), ...(dockingOptions && Object.keys(dockingOptions).length ? { dockingOptions } : {}), ...(input.entrypoint ? { entrypoint: input.entrypoint } : {}) };
      // Snapshot once; publish the session only after all its sources and state.
      for (const [index, item] of snapshots.entries()) await writeFile(join(sessionDir, index === 0 ? 'source' : `source-${item.document.id}`), item.bytes, { mode: 0o600 });
      await writeJson(join(sessionDir, 'observe.json'), { ready: false, revision: 0, displayMode: 'inline' });
      await writeJson(join(sessionDir, 'session.json'), session);
      return { ...session, ready: false, ...(session.view === 'xyzrender' ? { notes: xyzrenderOpenNotes(session.documents) } : {}) };
    });
  }
  let session = await readSession(input.sessionId);
  // A host may replay an old tool card after the OS has removed its temporary
  // snapshots. Report terminal state without leaking paths or reopening files.
  if (!session) {
    if (input.operation === 'exchange') return { closed: true, expired: true, actions: [] };
    if (input.operation === 'observe') return { apiVersion, sessionId: input.sessionId, ready: false, closed: true, expired: true, tabs: [], activeDocument: null, selection: null };
    throw new Error('Viewer session has expired. Open a new viewer to start a new session.');
  }
  const sessionDir = await directory(session.sessionId);
  if (input.operation === 'molecular') return molecularSessionAction(sessionDir, session, input);
  const closed = await readFile(join(sessionDir, 'closed.json'), 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (input.operation === 'observe') {
    if (closed) return { apiVersion, sessionId: session.sessionId, ...closed, ready: false, closed: true, tabs: [], activeDocument: null, selection: null };
    const state = JSON.parse(await readFile(join(sessionDir, 'observe.json'), 'utf8'));
    const age = Date.now() - Date.parse(state.updatedAt);
    const fresh = Number.isFinite(age) && age >= 0 && age < 15000;
    const status = !Number.isFinite(age) ? 'awaiting_mount' : !fresh ? 'stale'
      : state.error ? 'error' : state.ready === true ? 'ready'
        : Array.isArray(state.tabs) && state.tabs.length === 0 ? 'empty' : 'loading';
    return { apiVersion, sessionId: session.sessionId, label: session.label, sha256: session.sha256, ...state,
      ready: state.ready === true && fresh,
      molecular: { ...molecularCapabilities, dataReady: session.documents.some(document => ['pdb', 'ent', 'mmcif', 'cif'].includes(document.format)) },
      lifecycle: { status, heartbeatAgeMs: Number.isFinite(age) ? Math.max(0, age) : null },
    };
  }
  if (input.operation === 'act') {
    if (closed) throw new Error('Viewer is closed. Open a new viewer to start a new session.');
    const waitMs = input.waitMs ?? 0;
    if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 30000) throw new Error('waitMs must be an integer from 0 to 30000.');
    const type = input.action?.type;
    if (!session.workspace && workspaceActions.has(type)) throw new Error(compactViewerActionError(type));
    if (!actions.has(type) && !workspaceActions.has(type)) throw new Error(`Unsupported MCP App action: ${String(type).slice(0, 64)}.`);
    const actionLimit = input.action.type === 'control_ketcher' ? 72 * 1024 : 8192;
    if (Buffer.byteLength(JSON.stringify(input.action)) > actionLimit) throw new Error('Action exceeds its payload limit.');
    // Ketcher replays by actionId; like burette.control_ketcher, mint one when the model omits it.
    if (input.action.type === 'control_ketcher' && input.action.actionId === undefined) input = { ...input, action: { ...input.action, actionId: randomUUID() } };
    if (session.workspace) {
      const paths = input.action.type === 'manage_tabs' && input.action.operation === 'open_file' ? [input.action.path] : [];
      if (!Array.isArray(paths) || paths.some(path => !session.documents.some(item => item.path === path))) throw new Error('File is not authorized for this workspace.');
    }
    validateMcpAppAction(input.action);
    const state = await runMcpAppOperation({ operation: 'observe', sessionId: session.sessionId });
    if (['activate_tab', 'close_tab', 'close_other_tabs', 'move_tab'].includes(input.action.type)) {
      const tabId = input.action.tabId || state.activeDocument?.id;
      const catalog = input.action.type === 'activate_tab'
        ? session.workspace ? [...(state.tabs || []), ...(state.closedTabs || [])] : session.documents
        : state.tabs;
      if (!catalog?.some(item => item.id === tabId)) throw new Error('Unknown document tab.');
      if (input.action.type === 'move_tab' && (!Number.isInteger(input.action.toIndex) || input.action.toIndex < 0 || input.action.toIndex >= state.tabs.length)) throw new Error('Invalid tab move.');
    }
    const canReopen = input.action.type === 'activate_tab' && Array.isArray(state.closedTabs) && Date.now() - Date.parse(state.updatedAt) < 15000;
    const canUseShell = session.workspace && workspaceShellActions.has(input.action.type) && Array.isArray(state.tabs)
      && !['awaiting_mount', 'stale'].includes(state.lifecycle.status);
    if (!state.ready && !canReopen && !canUseShell) {
      throw new Error(`Viewer is not mounted and ready (${state.lifecycle.status}). Bring back the existing MCP App before controlling it.`);
    }
    const { actionId } = await enqueueMcpAction(sessionDir, async () => {
      if (await stat(join(sessionDir, 'closed.json')).then(() => true).catch(error => { if (error.code === 'ENOENT') return false; throw error; })) throw new Error('Viewer is closed.');
      if (session.workspace && input.action.type === 'open_files') {
        if (state.capabilities?.addFiles !== true) throw new Error('Reload the existing Burette pane to enable file additions; do not open a duplicate workspace.');
        const appended = await appendMcpDocuments(sessionDir, input.action.paths);
        session = appended.session;
        input = { ...input, action: { ...input.action, paths: appended.paths } };
      }
      if (session.workspace && input.action.type === 'open_docking_view') {
        const rawPaths = [input.action.receptorPath, ...input.action.ligandPaths];
        const alreadyAuthorized = rawPaths.every(path => session.documents.some(item => item.path === path));
        if (!alreadyAuthorized) {
          if (state.capabilities?.addFiles !== true) throw new Error('File is not authorized for this workspace.');
          const appended = await appendMcpDocuments(sessionDir, rawPaths);
          session = appended.session;
          const receptorPath = await realpath(input.action.receptorPath);
          const ligandPaths = await Promise.all(input.action.ligandPaths.map(path => realpath(path)));
          input = { ...input, action: { ...input.action, receptorPath, ligandPaths } };
        }
      }
      if (session.workspace && input.action.type === 'replace_file') {
        if (typeof input.action.path !== 'string' || !input.action.path.trim()) throw new Error('replace_file requires an absolute path.');
        const previousPath = state.activeDocument?.path || null;
        const shellDocumentId = state.activeDocument?.id || null;
        const replaced = await replaceMcpDocument(sessionDir, input.action.path.trim(), shellDocumentId, previousPath);
        session = replaced.session;
        input = { ...input, action: { ...input.action, path: replaced.document.path, documentId: replaced.document.id, previousPath, shellDocumentId } };
      }
      return { actionId: randomUUID(), action: input.action, documentId: state.activeDocument?.id, status: 'queued', queuedAt: process.hrtime.bigint().toString() };
    });
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const action = await readMcpAction(sessionDir, actionId);
      if (!action) throw new Error('Action record is unavailable.');
      if (action.status !== 'queued') return { sessionId: session.sessionId, ...action };
      if (await stat(join(sessionDir, 'closed.json')).then(() => true).catch(() => false)) {
        const closeRequested = ['close_tab', 'close_all_tabs'].includes(input.action.type)
          || (input.action.type === 'manage_tabs' && ['close', 'close_all'].includes(input.action.operation))
          || (input.action.type === 'set_display_mode' && input.action.mode === 'inline');
        return { sessionId: session.sessionId, actionId, status: closeRequested ? 'completed' : 'failed', result: { closed: true }, ...(!closeRequested ? { error: 'Viewer closed before this action was acknowledged.' } : {}) };
      }
      await delay(Math.min(50, Math.max(1, deadline - Date.now())));
    }
    const final = await readMcpAction(sessionDir, actionId);
    return final?.status !== 'queued' && final ? { sessionId: session.sessionId, ...final } : { sessionId: session.sessionId, actionId, status: 'queued' };
  }
  if (input.operation !== 'exchange' || input.token !== session.token) throw new Error('Invalid MCP App capability.');
  if (closed) return { closed: true, actions: [] };
  if (input.presentationId != null) {
    // A retried opener handed the session to a newer card. The older card steps
    // aside without closing, observing or acknowledging anything.
    const owner = await readFile(join(sessionDir, 'presentation.json'), 'utf8').then(JSON.parse, error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (owner && owner.presentationId !== input.presentationId) return { closed: true, superseded: true, actions: [] };
  }
  if (input.checkpoint) return mcpAppCheckpoint(sessionDir, input.checkpoint);
  if (input.asset) return readMcpAppAsset(input.asset, assetRoot);
  if (input.close === true) {
    await withMcpAdmission(sessionDir, () => writeJson(join(sessionDir, 'closed.json'), { updatedAt: new Date().toISOString(), closedTabs: session.documents || [] }));
    return { closed: true, actions: [] };
  }
  if (input.fileAction) {
    const document = session.documents?.find(item => item.id === input.fileAction.documentId);
    if (!document?.path) throw new Error('Document is not authorized for this workspace.');
    const filePath = await mcpFileActionPath(sessionDir, session, document);
    return localFileAction({ ...input.fileAction, path: filePath }, {
      authorize: path => path === filePath,
    });
  }
  if (input.xyzrender) {
    const document = session.documents?.find(item => item.id === input.xyzrender.documentId);
    if (!document && !input.xyzrender.inputDataBase64) throw new Error('Document is not authorized for this workspace.');
    const source = document ? { format: document.format, path: join(sessionDir, document.id === session.documents[0].id ? 'source' : `source-${document.id}`) } : undefined;
    return renderNativeWorkspaceXyz(input.xyzrender, { source });
  }
  if (input.source === true) {
    const sourceDocument = input.documentId ? session.documents?.find(item => item.id === input.documentId) : session.documents?.[0];
    if (input.documentId && !sourceDocument) throw new Error('Document is not authorized for this workspace.');
    const descriptor = sourceDocument || session;
    const offset = input.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0 || offset >= descriptor.byteCount) throw new Error('Invalid source offset.');
    const chunkSize = Number.isInteger(input.chunkBytes) ? Math.max(64 * 1024, Math.min(512 * 1024, input.chunkBytes)) : 192 * 1024;
    const end = Math.min(offset + chunkSize, descriptor.byteCount);
    const bytes = Buffer.alloc(end - offset);
    const source = await open(join(sessionDir, sourceDocument && sourceDocument.id !== session.documents[0].id ? `source-${sourceDocument.id}` : 'source'), 'r');
    try {
      let read = 0;
      while (read < bytes.length) {
        const { bytesRead } = await source.read(bytes, read, bytes.length - read, offset + read);
        if (!bytesRead) throw new Error('Source snapshot is truncated.');
        read += bytesRead;
      }
    } finally { await source.close(); }
    return { config: { documentId: sourceDocument?.id, label: descriptor.label, format: descriptor.format, byteCount: descriptor.byteCount, binary: descriptor.format === 'mvsx', visualizationOnly: true, autoFocusStructure: true, showPanelControls: true, enablePreviewDocks: true, defaultPreviewDocks: [], defaultLayoutState: { left: 'hidden', right: 'hidden', top: 'hidden', bottom: 'hidden' }, theme: 'auto' }, dataBase64: bytes.toString('base64'), nextOffset: end < descriptor.byteCount ? end : null };
  }
  if (input.state) {
    if (Buffer.byteLength(JSON.stringify(input.state)) > maxStateBytes) throw new Error('Viewer state exceeds 64 KiB.');
    await writeJson(join(sessionDir, 'observe.json'), { ...input.state, updatedAt: new Date().toISOString() });
  }
  if (input.completed) {
    const actionId = input.completed.actionId;
    if (!/^[0-9a-f-]{36}$/u.test(actionId || '')) throw new Error('Invalid action ID.');
    const action = await readMcpAction(sessionDir, actionId);
    if (!action) throw new Error('Unknown action ID.');
    const capture = action.action.type === 'capture_scene';
    if (Buffer.byteLength(JSON.stringify(input.completed)) > (capture ? 3 * 1024 * 1024 : maxStateBytes)) throw new Error(capture ? 'Capture result exceeds 3 MiB.' : 'Action result exceeds 64 KiB.');
    if (capture && !input.completed.error && !captureToolResult({ ...action, result: input.completed.result })) throw new Error('Capture result is missing images.');
    if (action.status === 'queued') await completeMcpAction(sessionDir, { ...action, status: input.completed.error ? 'failed' : 'completed', result: input.completed.result, error: input.completed.error });
  }
  const records = await pendingMcpActions(sessionDir);
  const documents = session.workspace ? (await readSession(session.sessionId)).documents : null;
  return { ...(documents ? { documents } : {}), actions: records.slice(0, 1) };
}
