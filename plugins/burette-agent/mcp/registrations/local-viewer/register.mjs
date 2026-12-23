import { isAbsolute } from 'node:path';
import { snapshotNativeResources } from '../../lib/native-resource-snapshot.mjs';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { recentMcpDocuments, runMcpAppOperation } from '../../../../../scripts/mcp-app-session.mjs';
import { fetchRemoteRecentFile } from '../../../../../scripts/mcp-remote-recent.mjs';
import { captureToolResult } from '../../../../../scripts/mcp-app-capture.mjs';
import { pluginPath } from '../../lib/plugin-root.mjs';
import { pdbIdSchema, resolvePdbEntry } from '../../lib/pdb-entry.mjs';

const uri = 'ui://burette/local-viewer.html';
const workspaceUri = 'ui://burette/native-workspace-v1.html';
const editorUri = 'ui://burette/native-editor-v1.html';
const locator = { sessionId: z.string().uuid() };
const annotations = { destructiveHint: false, openWorldHint: false };
const layerOperation = z.object({
  type: z.enum(['create', 'update', 'delete']), layerId: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  structureId: z.string().min(1).max(512).optional(), expression: z.record(z.string(), z.unknown()).optional(),
  label: z.string().min(1).max(80).optional(), visible: z.boolean().optional(),
  appearance: z.object({ type: z.enum(['cartoon', 'ball-and-stick', 'spacefill', 'line']),
    opacity: z.number().min(0).max(1).optional(),
    color: z.object({ name: z.enum(['element-symbol', 'chain-id', 'uniform']), value: z.string().regex(/^#[0-9a-f]{6}$/i).optional() }).strict(),
  }).strict().optional(),
}).strict();
// Molecular formats the native workspace opens; generic tables stay with the
// host's own viewer.
// gzip and BGZF copies of coordinate files open as their inner format.
const fileViewerExtensions = ['.pdb', '.ent', '.pdbqt', '.pqr', '.cif', '.mmcif', '.gro', '.mol2', '.sdf', '.sd', '.mol', '.smi', '.smiles', '.xyz', '.ket', '.rxn', '.mvsj', '.mvsx',
  ...['.pdb', '.ent', '.cif', '.mmcif'].flatMap(extension => ['.gz', '.bgz', '.bgzf'].map(suffix => extension + suffix))];
const examples = { '1htb': '1htb.pdb', caffeine: 'caffeine.xyz' };

// App-relative deep links into the Burette sidebar app, e.g.
// codex://plugins/burette@<marketplace>/app/burette.open_app?path=%2Fpdb%2F1HTB.
// Returns the files to add to the open workspace, or null for the home page.
async function deepLinkFiles(url) {
  // Only app paths: no authority (//host), fragment or backslash tricks.
  if (!/^\/(?!\/)[^#\\]*$/u.test(url)) throw new Error('Burette cannot open the link: it is not an app path.');
  const link = new URL(url, 'burette-app:/');
  const [kind, value, ...rest] = link.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!kind) return null;
  if (kind === 'pdb' && value && !rest.length && pdbIdSchema.safeParse(value).success) return { paths: [await resolvePdbEntry(value)] };
  if (kind === 'example' && Object.hasOwn(examples, value) && !rest.length) {
    return { paths: [pluginPath('assets', 'examples', examples[value])], view: value === 'caffeine' ? 'xyzrender' : 'auto' };
  }
  const path = link.searchParams.get('path');
  const host = link.searchParams.get('host');
  if (kind === 'open' && !value && path && isAbsolute(path) && fileViewerExtensions.some(extension => path.toLowerCase().endsWith(extension))) {
    if (host) return { paths: [await fetchRemoteRecentFile(host, path, fileViewerExtensions)] };
    return { paths: [path] };
  }
  throw new Error(`Burette cannot open the link ${link.pathname}${link.search}.`);
}
const openRequestId = z.string().uuid().optional().describe('A fresh UUID v4 for each intentional workspace. Reuse the same ID and paths/options when retrying a timed-out opener; it reuses the snapshot/session and the newest card takes it over.');

async function runOperation(input, privateResult, assetRoot) {
  // Use the CLI-owned implementation in this persistent server, not one new
  // CLI process for every heartbeat and source chunk. The bundle includes it.
  let result;
  try { result = await runMcpAppOperation(input, { assetRoot }); }
  catch (error) { return { isError: true, content: [{ type: 'text', text: error.message || 'Local viewer operation failed.' }] }; }
  if (privateResult) return { content: [], _meta: { payload: result } };
  const capture = captureToolResult(result);
  if (capture) return capture;
  const { token, presentationId, ...publicResult } = result;
  // The JSON text only mirrors structuredContent for older clients.
  return { ...(result.status === 'failed' ? { isError: true } : {}), content: [{ type: 'text', text: JSON.stringify(publicResult), annotations: { audience: ['assistant'] } }], structuredContent: publicResult, ...(token ? { _meta: { session: { sessionId: result.sessionId, token, ...(presentationId ? { presentationId } : {}) } } } : {}) };
}

export async function registerLocalViewer(server) {
  const resources = await snapshotNativeResources(pluginPath('assets'));
  const operation = (input, privateResult = false) => runOperation(input, privateResult, resources.assetRoot);
  registerAppResource(server, 'burette-native-workspace', workspaceUri, {
    title: 'Burette',
    description: 'Interactive local Burette molecular workspace for 3D structures, collections, stories, and molecular editing.',
    mimeType: RESOURCE_MIME_TYPE,
  }, async () => ({
    contents: [{ uri: workspaceUri, mimeType: RESOURCE_MIME_TYPE, text: resources.workspace, _meta: { ui: { csp: { connectDomains: ['blob:'], resourceDomains: ['blob:', 'data:'], frameDomains: ['blob:'] }, prefersBorder: false }, 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' } } }],
  }));
  registerAppResource(server, 'burette-native-editor', editorUri, {
    title: 'Burette Molecular Editor',
    description: 'Inline 2D molecular editor surface inside the Burette workspace.',
    mimeType: RESOURCE_MIME_TYPE,
  }, async () => ({
    contents: [{ uri: editorUri, mimeType: RESOURCE_MIME_TYPE, text: resources.workspace, _meta: { ui: { csp: { connectDomains: ['blob:'], resourceDomains: ['blob:', 'data:'], frameDomains: ['blob:'] }, prefersBorder: false }, 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'inline' } } }],
  }));
  registerAppResource(server, 'burette-local-viewer', uri, {
    title: 'Burette Inline Viewer',
    description: 'Compact single-structure local Mol* viewer card.',
    mimeType: RESOURCE_MIME_TYPE,
  }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: resources.compact, _meta: { ui: { csp: { connectDomains: ['blob:'], resourceDomains: ['blob:', 'data:'], frameDomains: ['blob:'] }, prefersBorder: true }, 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'inline' } } }],
  }));
  registerAppTool(server, 'burette.open_molecular_editor', {
    title: 'Molecular Editor',
    description: 'Open Burette\'s molecular editor inline in the main chat for drawing or editing a molecule or reaction. Optionally seed with structure (SMILES, MOL, SDF, or KET) or an existing sketch file. Structures and 3D viewing belong in burette.open_viewer (side pane).',
    inputSchema: {
      structure: z.object({ format: z.enum(['smi', 'mol', 'sdf', 'ket']), content: z.string().min(1).max(65536) }).strict().optional().describe('Pass the requested molecule directly instead of a file. Aspirin: {format:"smi",content:"CC(=O)Oc1ccccc1C(=O)O"}.'),
      file: z.string().min(1).optional().describe('Optional local sketch file path (MOL, SDF, SMILES, KET, RXN) to load into the editor.'),
      displayMode: z.enum(['inline', 'fullscreen']).optional().describe('Defaults to inline in the main chat. Only expand to fullscreen on request.'),
      openRequestId,
    },
    annotations: { ...annotations, readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: editorUri } },
  }, async (input) => {
    if (input.file != null && input.structure != null) {
      return { isError: true, content: [{ type: 'text', text: 'Provide at most one of file or structure.' }] };
    }
    const empty = input.file == null && input.structure == null;
    return operation({ operation: 'open', ...input, empty, view: 'ketcher', workspace: true, displayMode: input.displayMode ?? 'inline' });
  });
  registerAppTool(server, 'burette.open_viewer', {
    title: 'Burette',
    description: 'Default tool for showing molecular structures in the Burette side pane inside Codex, including requests such as show 1HTB. Opens the full native workspace without a Browser tab or localhost server. Use burette.open_molecular_editor to open the 2D molecular editor inline in the main chat. Use burette.open_workspace only for an explicitly requested Browser/desktop workflow or an explained unsupported native capability. Do not append a desktop link or duplicate Web preview. Bundled example 1htb or caffeine works without a project folder. Otherwise provide file, pdbId, structure, example, or dockingSets. DOCKING & POSE OVERLAYS: never merge multiple ligand poses into a single flat PDB to view in Burette. For one receptor + ligand poses, pass file (receptor), additionalFiles (separate ligand files or a multi-pose SDF), view:"docking", and poseMode:"all" to open Burette\'s native pose overlay immediately with pose switcher, reference pinning, per-pose coloring, and Align/RMSD. For 2–8 docking complexes as separate tabs in one side pane, pass dockingSets:[{receptor,ligands:[...],poseMode:"all"},...] (works even while awaiting_mount). Reuse an existing session with control_inline_viewer: use {type:"replace_file",path:"/absolute/updated.mvsx"} to update the active scene/Story in-place, {type:"open_files",paths:[...]} to add tabs, or {type:"open_docking_view",receptorPath,ligandPaths,poseMode:"all"} to add a docking tab. Supports structures, collections, sketches, docking and MVSX; up to 32 files/32 MiB total (16 MiB per file). For >8 complexes or custom-styled narrative scenes, use .mvsx. view xyzrender opens small molecules as xyzrender SVG; proteins above 1500 atoms, SDF collections, sources over 512 KiB or failed renders stay in Mol*: read notes and activeDocument.externalRenderer. Keep sessionId. Creation is not rendering: observe readiness before claiming a molecule is shown. awaiting_mount is host mounting (Codex mounts cards only while the chat is visible), not a missing folder or failure; after one short re-check, finish and say the card appears when the chat is opened. Never switch to the desktop app to repair it. For an authored MVSJ/MVSX scene, once mounted, a load error in viewerAgent.lastMessage means a blank pane, so fix the file and reload it in-place with replace_file.',
    inputSchema: { file: z.string().min(1).optional(), pdbId: pdbIdSchema.optional(),
      example: z.enum(['1htb', 'caffeine']).optional().describe('Bundled protein or 3D xyzrender example; mutually exclusive with file and structure.'),
      structure: z.object({ format: z.enum(['smi', 'mol', 'sdf', 'ket']), content: z.string().min(1).max(65536) }).strict().optional().describe('For the molecular editor, pass the requested molecule directly instead of a file. Aspirin: {format:"smi",content:"CC(=O)Oc1ccccc1C(=O)O"}. Requires view editor. No project folder or placeholder file needed.'),
      dockingSets: z.array(z.object({
        receptor: z.string().min(1),
        ligands: z.array(z.string().min(1)).min(1).max(31),
        poseMode: z.enum(['single', 'all']).optional(),
        sceneMode: z.enum(['structureAll', 'structurePoses']).optional(),
        activePose: z.number().int().nonnegative().optional(),
      }).strict()).min(1).max(8).optional().describe('Open 1–8 native docking overlay tabs in one side pane (each tab combines one receptor with separate ligand pose files or a multi-pose SDF). Mutually exclusive with file, pdbId, structure, and example.'),
      displayMode: z.enum(['inline', 'fullscreen']).optional().describe('Molecular editor defaults to inline chat; structures default to the side pane.'),
      openRequestId, additionalFiles: z.array(z.string().min(1)).max(31).optional(), view: z.enum(['auto', 'editor', 'ketcher', 'docking', 'xyzrender']).optional(),
      poseMode: z.enum(['single', 'all']).optional().describe('Initial pose overlay mode for docking views: "all" overlays all poses simultaneously on open; "single" shows one pose with the pose stepper.'),
      sceneMode: z.enum(['structureAll', 'structurePoses']).optional().describe('Optional multi-structure comparison mode for view "docking".'),
      activePose: z.number().int().nonnegative().optional().describe('Zero-based starting pose index for docking views.') }, annotations: { ...annotations, readOnlyHint: false, idempotentHint: false, openWorldHint: true },
    _meta: { ui: { resourceUri: workspaceUri } },
  }, async ({ pdbId, ...input }) => {
    if ([input.file, input.structure, input.example, pdbId, input.dockingSets].filter(value => value != null).length !== 1) {
      return { isError: true, content: [{ type: 'text', text: 'Provide exactly one of file, pdbId, structure, example, or dockingSets.' }] };
    }
    if (input.dockingSets != null && input.additionalFiles?.length) {
      return { isError: true, content: [{ type: 'text', text: 'Provide dockingSets without additionalFiles.' }] };
    }
    let file = input.example ? pluginPath('assets', 'examples', examples[input.example]) : input.file;
    try { if (pdbId) file = await resolvePdbEntry(pdbId); }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
    const normalizedView = input.dockingSets != null ? 'docking' : (input.view === 'editor' ? 'ketcher' : input.view);
    return operation({ operation: 'open', ...input, file, view: normalizedView ?? (input.example === 'caffeine' ? 'xyzrender' : 'auto'), workspace: true, displayMode: input.displayMode ?? (normalizedView === 'ketcher' ? 'inline' : 'fullscreen') });
  });
  // OpenAI MCP Extensions file entrypoint: Codex offers Burette as the viewer
  // for these files. The argument only carries an opaque host URI. The host adds
  // the opened file's trusted absolute path to calls the mounted app makes, so
  // an opening call without it asks the app to repeat the call itself.
  registerAppTool(server, 'burette.open_file', {
    title: 'Burette',
    description: 'Codex file viewer entrypoint for molecular files. Models should call burette.open_workspace or burette.open_viewer instead.',
    inputSchema: { file: z.object({ name: z.string().min(1), resourceUri: z.string().min(1) }) },
    annotations: { ...annotations, readOnlyHint: false, idempotentHint: false },
    _meta: { ui: { resourceUri: workspaceUri, visibility: ['app'] }, 'openai/ui': { entrypoints: [{ type: 'file', extensions: fileViewerExtensions }] } },
  }, (input, extra) => {
    const path = extra?._meta?.['openai/resource']?.path;
    if (typeof path !== 'string' || !isAbsolute(path)) {
      return { content: [{ type: 'text', text: `Opening ${input.file.name} in Burette.` }], structuredContent: { fileInput: input.file } };
    }
    return operation({ operation: 'open', file: path, view: 'auto', workspace: true, displayMode: 'fullscreen', entrypoint: 'file' });
  });
  // Thread and global entrypoints: the user opens an empty workspace as a tab
  // beside the chat or as the Burette app in the sidebar. Hosts call them with
  // `{}` and show the tool title; a thread tab title should not repeat the
  // plugin name, while the sidebar app keeps it.
  for (const [name, type, title] of [['burette.open_tab', 'thread', 'Molecule Workspace'], ['burette.open_app', 'global', 'Burette']]) {
    registerAppTool(server, name, {
      title,
      description: 'Codex entrypoint that opens an empty Burette workspace. Models should call burette.open_workspace or burette.open_viewer instead.',
      inputSchema: {},
      annotations: { ...annotations, readOnlyHint: false, idempotentHint: false },
      _meta: { ui: { resourceUri: workspaceUri, visibility: ['app'] }, 'openai/ui': { entrypoints: [{ type }] } },
    }, () => operation({ operation: 'open', empty: true, workspace: true, view: 'auto', entrypoint: type }));
  }
  registerAppTool(server, 'burette.open_deep_link', {
    title: 'Open Burette link', description: 'Private sidebar-app transport: opens the files a Codex deep link names in the mounted workspace.',
    inputSchema: { ...locator, url: z.string().startsWith('/').max(4096) },
    annotations: { ...annotations, readOnlyHint: false, idempotentHint: false, openWorldHint: true }, _meta: { ui: { visibility: ['app'] } },
  }, async ({ sessionId, url }) => {
    let files;
    try { files = await deepLinkFiles(url); }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
    if (!files) return { content: [], structuredContent: { opened: [] } };
    return operation({ operation: 'act', sessionId, action: { type: 'open_files', paths: files.paths, view: files.view || 'auto' }, waitMs: 0 });
  });
  registerAppTool(server, 'burette.recent_files', {
    title: 'Recent Burette files', description: 'Private start-page transport: the newest local files earlier Burette viewers opened.',
    inputSchema: {}, annotations: { ...annotations, readOnlyHint: true, idempotentHint: true }, _meta: { ui: { visibility: ['app'] } },
  }, async () => ({ content: [], structuredContent: { files: await recentMcpDocuments() } }));
  registerAppTool(server, 'burette.open_inline_viewer', {
    title: 'Open compact inline Burette viewer',
    description: 'Open a compact inline MCP viewer of one local PDB/mmCIF file. It is single-document: no open_files, tabs, molecular editor, Story, docking, panels or xyzrender. For structures in the side pane use burette.open_viewer; for the inline molecular editor use burette.open_molecular_editor. This App has no localhost server or upload. Wait for observe_inline_viewer.ready before controlling; fullscreen changes placement on the same session.',
    inputSchema: { file: z.string().min(1), openRequestId }, annotations: { ...annotations, readOnlyHint: false, idempotentHint: false },
    _meta: { ui: { resourceUri: uri } },
  }, input => operation({ operation: 'open', ...input }));
  server.registerTool('burette.observe_inline_viewer', {
    title: 'Observe local Burette viewer', description: 'Get bounded live readiness, activeDocument, tabs, closedTabs, counts, camera, display mode, revision and last action. A created session alone does not prove rendering.',
    inputSchema: locator, annotations: { ...annotations, readOnlyHint: true, idempotentHint: true },
  }, input => operation({ operation: 'observe', ...input }));
  server.registerTool('burette.control_inline_viewer', {
    title: 'Control local Burette viewer', description: 'Visual self-check: action {type:"capture_scene",scope:"auto"} returns actual PNG images to you; a selected ligand automatically adds matching 2D. scope ligand requires one selected ligand; scene omits 2D. Capture keeps the camera and selection. Inspect depiction.status for missing 2D. For an xyzrender document, capture_scene returns the rendered SVG as PNG and observe_scene reports externalRenderer. Operate the current molecular scene, not source code. Reuse this task\'s sessionId. Color chains with action {type:"color_by_chain",palette:["#34c759","#af52de"]}; palette is 1–32 hex colors in author-chain order. Hide water and keep the rest of the scene: {type:"hide_components",kind:"water"}; {type:"show_components",kind:"water"} shows it again. kind is water, ion, ligand or polymer (protein); hide again after set_molstar_style. Native workspace only (burette.open_viewer / burette.open_molecular_editor sessions; the compact inline viewer is single-document): to update or replace the currently active scene or MVSX Story in-place without opening a new card or extra tab, send {type:"replace_file",path:"/absolute/updated-file.mvsx"}; to add another distinct tab, send {type:"open_files",paths:["/absolute/new-file.pdb"],view:"auto"|"xyzrender"}; to add a native docking overlay tab (auto-authorizing its receptor and ligand files), send {type:"open_docking_view",receptorPath:"/abs/rec.pdb",ligandPaths:["/abs/poses.sdf"],poseMode:"all"|"single"}; toggle overlay mode or active pose on an open docking view with {type:"set_sdf_pose_mode",mode:"all"|"single"} and {type:"set_sdf_pose_index",index:0,keepPoseMode:true}. Limit: 32 unique files/32 MiB total (16 MiB per file) per session. xyzrender: {type:"set_xyzrender_view",preset?:"default|flat|paton|pmol|skeletal|bubble|tube|btube|mtube|wire|graph|vdw",controls?:{atomScale,bondWidth,canvasSize,displayHydrogens:"all|auto|none",bondNotation:"aromatic|kekule",fog,gradients,transparentBackground,showVdw,hideBonds,molColor,...},renderer?:"xyzrender"|"molstar"}; controls merge with the current ones, null restores a preset default; it completes after the new SVG renders. Also supports activate_tab, close_tab, close_other_tabs, move_tab (tabId; zero-based toIndex), close_all_tabs, set_workspace_panel, Mol* scene/style/selection/camera, molecular editor and Story actions. Molecular editor fields are top-level; take surfaceId and expectedRevision from observe chemicalEditor.surfaceId/structureRevision. Replace: {type:"control_ketcher",command:"set_structure",surfaceId:"desktop-ketcher:tab-2",expectedRevision:1,format:"smiles",content:"CC(=O)Oc1ccccc1C(=O)O"}; result.snapshot.structure.smiles is the new SMILES and structureRevision advances. Read back: {type:"control_ketcher",command:"get_structure",surfaceId,expectedRevision:<current structureRevision>,formats:["smiles"]} returns result.result.formats.smiles. actionId is optional; formats: smiles (alias smi), mol, ket, rxn; output also sdf, reaction_smiles, cdxml. Tab and file actions complete after observation shows the new state. Wait for acknowledgement; queued is not completed. Observe activeDocument before molecular commands; stale targets are rejected. set_display_mode changes placement without reloading. An unmounted pane must be brought back, not replaced by another opener.',
    inputSchema: { ...locator, waitMs: z.number().int().min(0).max(30000).optional(), action: z.object({ type: z.enum(['query_atoms', 'query_groups', 'named_selection', 'select_atoms', 'measure_geometry', 'list_scene_layers', 'patch_scene_layers', 'hide_components', 'show_components', 'focus_ligand', 'select_residues', 'focus_selection', 'reset_camera', 'clear_selection', 'set_display_mode', 'set_molstar_style', 'color_by_chain', 'set_scene_motion', 'set_scene_wiggle', 'rotate_camera', 'observe_scene', 'capture_scene', 'activate_tab', 'close_tab', 'close_other_tabs', 'close_all_tabs', 'move_tab', 'open_ketcher', 'control_ketcher', 'open_files', 'replace_file', 'open_docking_view', 'set_sdf_pose_mode', 'set_sdf_pose_index', 'set_sdf_context_style', 'set_sdf_context_opacity', 'set_sdf_context_color', 'story_observe', 'story_control', 'manage_tabs', 'set_workspace_panel', 'set_xyzrender_view']), path: z.string().min(1).max(4096).optional(), selectionVersion: z.literal(1).optional(), operations: z.array(layerOperation).min(1).max(8).optional(), structureId: z.string().max(512).optional(), sceneId: z.string().uuid().optional(), expectedRevision: z.number().int().nonnegative().optional(), expression: z.record(z.string(), z.unknown()).optional(), groupBy: z.enum(['residue', 'chain']).optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(32).optional(), dryRun: z.boolean().optional(), measurement: z.enum(['distance', 'angle', 'dihedral']).optional(), atomIds: z.array(z.string().max(512)).min(2).max(4).optional(),
      kind: z.enum(['water', 'ion', 'ligand', 'polymer']).optional().describe('hide_components/show_components only: built-in Mol* component to hide or show.'),
      view: z.string().max(16).optional().describe('open_files only: auto or xyzrender renderer request for the added files; defaults to the session view.'),
      preset: z.string().max(24).optional().describe('set_xyzrender_view only: built-in xyzrender preset.'),
      renderer: z.string().max(16).optional().describe('set_xyzrender_view only: xyzrender or molstar; switches the active document renderer.'),
      controls: z.record(z.string(), z.unknown()).optional().describe('set_xyzrender_view only: bounded xyzrender controls; null restores a preset default.') }).passthrough() },
    annotations: { ...annotations, readOnlyHint: false, idempotentHint: false },
  }, input => operation({ operation: 'act', ...input, waitMs: input.waitMs ?? (['capture_scene', 'set_xyzrender_view'].includes(input.action.type) ? 30000 : 12000) }));
  registerAppTool(server, 'burette.inline_viewer_exchange', {
    title: 'Exchange local viewer state', description: 'Private mounted-app transport for source chunks, observation and action acknowledgements.',
    inputSchema: { ...locator, token: z.string().uuid(), presentationId: z.string().uuid().optional(), close: z.boolean().optional(), source: z.boolean().optional(), documentId: z.string().uuid().optional(), offset: z.number().int().nonnegative().optional(), chunkBytes: z.number().int().min(65536).max(524288).optional(), state: z.record(z.string(), z.unknown()).optional(), completed: z.record(z.string(), z.unknown()).optional(),
      fileAction: z.object({ type: z.enum(['list_apps', 'app_icon', 'reveal', 'open_default', 'open_with']), documentId: z.string().uuid(), targetId: z.string().max(24).optional() }).optional(),
      checkpoint: z.object({ key: z.string().max(64), value: z.string().max(699052).optional() }).optional(),
      xyzrender: z.object({ documentId: z.string().uuid().optional(), inputDataBase64: z.string().max(699052).optional(), inputExtension: z.string().max(8).optional(), preset: z.string().max(24).optional(), orientationRef: z.string().max(65536).nullable().optional(),
        orientation: z.array(z.number().min(-360).max(360)).length(3).optional(),
        animation: z.record(z.string(), z.unknown()).refine(value => JSON.stringify(value).length <= 4096).optional(),
        exportFormat: z.enum(['svg', 'png', 'pdf', 'tiff']).optional(),
        activeModel: z.number().int().nonnegative().nullable().optional(), controls: z.record(z.string(), z.unknown()).refine(value => JSON.stringify(value).length <= 16384).optional() }).optional(),
      asset: z.object({ manifest: z.boolean().optional(), compressed: z.boolean().optional(), path: z.string().max(256).optional(), paths: z.array(z.string().max(256)).min(1).max(64).optional(), offset: z.number().int().nonnegative().optional(), chunkBytes: z.number().int().min(65536).max(524288).optional() }).optional() },
    annotations: { ...annotations, readOnlyHint: false, idempotentHint: false }, _meta: { ui: { visibility: ['app'] } },
  }, input => operation({ operation: 'exchange', ...input }, true));
}
