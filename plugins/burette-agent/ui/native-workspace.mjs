import { createAnnotationDelivery } from './native-workspace-annotations.mjs';
import { applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { createSelectionContext } from '../../../apps/burette-public-plugin/lib/hosted-context';
import { createWorkspaceAssets, decodeBase64, LAZY_WORKER_PREFIX } from './native-workspace-assets.mjs';
import { prepareWorkspaceFrame } from './native-workspace-frame.mjs';
import { createWorkspaceTransport } from './native-workspace-transport.mjs';
import { createWorkspaceAgent } from './native-workspace-agent.mjs';
import { prepareWorkspacePreview } from './native-workspace-preview.mjs';
import { createViewerLifetime } from './local-viewer-lifetime.mjs';
import { createWorkspacePlacement } from './native-workspace-placement.mjs';
import { createWorkspaceCheckpoint } from './native-workspace-checkpoint.mjs';
import { showWorkspaceOpening, showWorkspaceFailure } from './native-workspace-loading.mjs';

const featuredStructures = [
  { uri: '/example/1htb', name: '1HTB', title: '1HTB · Alcohol dehydrogenase', description: 'Bundled enzyme complex with NAD cofactor and zinc ions', badge: 'PDB' },
  { uri: '/example/caffeine', name: 'Caffeine', title: 'Caffeine · 3D small molecule', description: 'Bundled xyzrender 3D example', badge: 'XYZ' },
  { uri: '/pdb/1CRN', name: '1CRN', title: '1CRN · Crambin', description: '46-residue plant protein from Protein Data Bank', badge: 'PDB' },
  { uri: '/pdb/1STP', name: '1STP', title: '1STP · Streptavidin–biotin', description: 'Protein–ligand complex with bound biotin', badge: 'PDB' },
];

function normalizeHomeLink(link) {
  const trimmed = String(link || '').trim();
  if (trimmed.startsWith('/')) return trimmed;
  if (/^[0-9][A-Za-z0-9]{3}$/u.test(trimmed)) return `/pdb/${trimmed.toUpperCase()}`;
  const rcsb = /^https?:\/\/(?:www\.)?rcsb\.org\/structure\/([0-9][A-Za-z0-9]{3})(?:[/?#].*)?$/iu.exec(trimmed);
  if (rcsb) return `/pdb/${rcsb[1].toUpperCase()}`;
  return trimmed;
}

async function decodeManifestReply(reply) {
  if (reply?.manifest) return reply.manifest;
  if (typeof reply?.manifestGzipBase64 === 'string') {
    const bytes = decodeBase64(reply.manifestGzipBase64);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  throw new Error('Workspace asset manifest is missing.');
}

function collectModuleGraph(manifest, roots) {
  const visited = new Set();
  const visit = name => {
    if (visited.has(name)) return;
    const entry = manifest?.assets && Object.hasOwn(manifest.assets, name) ? manifest.assets[name] : null;
    if (!entry) return;
    visited.add(name);
    if (Array.isArray(entry.dependencies)) entry.dependencies.forEach(visit);
  };
  for (const root of roots) visit(root);
  return [...visited];
}

export async function startNativeWorkspace(app, initialResult) {
  const status = document.getElementById('status');
  const root = document.getElementById('root');
  root.inert = true;
  const backgrounds = { light: '#ffffff', dark: '#101010' };
  // Codex sends computed colors such as `rgb(24, 24, 24)`, while the shell's
  // theme math takes #rrggbb: paint the color once and read the pixel back.
  function opaqueHex(color) {
    if (/^#[0-9a-f]{6}$/iu.test(color || '')) return color;
    if (typeof color !== 'string' || !globalThis.CSS?.supports('color', color)) return null;
    const canvas = document.createElement('canvas').getContext('2d');
    if (!canvas) return null;
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
    return alpha === 255 ? `#${[red, green, blue].map(value => value.toString(16).padStart(2, '0')).join('')}` : null;
  }
  function syncHostBackground(context = {}) {
    const theme = resolveHostTheme(context.theme);
    const color = opaqueHex(context.styles?.variables?.['--color-background-primary']);
    if ((theme === 'light' || theme === 'dark') && color) backgrounds[theme] = color;
    document.documentElement.style.setProperty('--burette-host-background', backgrounds[theme] || backgrounds.light);
  }
  function resolveHostTheme(candidate) {
    if (candidate === 'light' || candidate === 'dark') return candidate;
    const current = document.documentElement.dataset.theme;
    if (current === 'light' || current === 'dark') return current;
    return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light';
  }
  function syncHostContext(context = {}) {
    if (!context || typeof context !== 'object') return;
    if (context.theme === 'light' || context.theme === 'dark') {
      applyDocumentTheme(context.theme);
    }
    if (context.styles?.variables && typeof context.styles.variables === 'object') {
      applyHostStyleVariables(context.styles.variables);
    }
    if (typeof context.styles?.css?.fonts === 'string' && context.styles.css.fonts.trim()) {
      applyHostFonts(context.styles.css.fonts);
    }
    const insets = context.safeAreaInsets;
    if (insets && typeof insets === 'object') {
      for (const side of ['top', 'right', 'bottom', 'left']) {
        const value = Number(insets[side]);
        if (Number.isFinite(value) && value >= 0) {
          document.documentElement.style.setProperty(`--burette-safe-area-${side}`, `${Math.round(value)}px`);
          if (side === 'bottom') document.documentElement.style.setProperty('--burette-hosted-bottom-inset', `${Math.round(value)}px`);
        }
      }
    }
    syncHostBackground(context);
  }
  const initialContext = app.getHostContext();
  const initialTheme = resolveHostTheme(initialContext?.theme);
  applyDocumentTheme(initialTheme);
  syncHostContext(initialContext);
  const placement = createWorkspacePlacement(app, status);
  let session, assets, transport, checkpoint;
  let started = false;
  const paintedDocuments = new Set();
  let runtimeLoaded = false;
  let startupFailed = false;
  let failureMessage;
  let latestState;
  let loadingDeadline;
  // A tab or sidebar entrypoint opens without files: its welcome screen is
  // the first render, so no document has to become ready first.
  let emptyWorkspace = false;
  let deferredStylesHydrated = false;
  function reveal() {
    // A restored Style tab owns focus while its molecular source remains in
    // the main pane. Agent document readiness is not workspace readiness.
    const focusedTool = latestState?.tabs?.some(tab => tab.active && tab.kind === 'tool');
    const toolSourcePainted = focusedTool && latestState.documents?.some(document => paintedDocuments.has(document.id));
    if (!startupFailed && runtimeLoaded && latestState && !latestState.error && (emptyWorkspace || toolSourcePainted || (latestState.ready &&
      (latestState.activeDocument?.renderer !== 'molstar' || paintedDocuments.has(latestState.activeDocument.id))))) {
      root.inert = false;
      clearTimeout(loadingDeadline);
      status.hidden = true;
      if (!deferredStylesHydrated) {
        deferredStylesHydrated = true;
        setTimeout(() => { if (!lifetime.closed) void assets?.hydrateDeferredStyles?.().catch(() => {}); }, 350);
      }
    }
  }
  const errorContext = message => ({ content: [{ type: 'text', annotations: { audience: ['assistant'] },
    text: `Burette workspace failed to render${session ? ` (sessionId ${session.sessionId})` : ''}: ${message}. Do not assume the molecular view is visible to the user.` }] });
  function fail(message) {
    clearTimeout(loadingDeadline);
    startupFailed = true;
    failureMessage = String(message || 'Workspace failed to load.').slice(0, 1000);
    root.inert = true;
    showWorkspaceFailure(status, failureMessage, retryWorkspace);
    if (!transport && app.getHostCapabilities()?.updateModelContext) {
      const context = errorContext(failureMessage);
      const signature = JSON.stringify(context);
      if (!annotations.ownsContext && signature !== contextSignature) {
        contextSignature = signature;
        contextQueue = contextQueue.then(() => app.updateModelContext(lifetime.closed ? { content: [] } : context)).catch(() => { contextSignature = ''; });
      }
    }
  }
  // A workspace the user opened from a host entrypoint is unknown to the model,
  // so its idle context names the session the model can add files to.
  const entrypoint = initialResult.structuredContent?.entrypoint;
  const idleContext = () => entrypoint && session ? { content: [{ type: 'text', annotations: { audience: ['assistant'] },
    text: `The user has a Burette workspace open in this ${entrypoint === 'global' ? 'app' : 'thread'} (sessionId ${session.sessionId}). To show files there, call burette.control_inline_viewer with {sessionId, action:{type:"open_files",paths:[absolute paths]}}; observe it with burette.observe_inline_viewer. Do not open another workspace for this.` }] } : { content: [] };
  // A Codex deep link names files for the sidebar app; they are added once the
  // mounted workspace accepts files. The host learns that from the exchange
  // after this observation, so an early rejection is retried a few times.
  let deepLink = app.getHostContext()?.['openai/deepLink']?.url;
  let pendingDeepLink = deepLink;
  let deepLinkAttempts = 0;
  let openingDeepLink = false;
  function openDeepLink(state) {
    if (!pendingDeepLink || openingDeepLink || !session || state.capabilities?.addFiles !== true) return;
    const url = pendingDeepLink;
    pendingDeepLink = undefined;
    if (url === '/') return;
    openingDeepLink = true;
    void app.callServerTool({ name: 'burette.open_deep_link', arguments: { sessionId: session.sessionId, url } })
      .then(result => { if (result.isError) throw new Error(result.content?.[0]?.text || `Could not open ${url}.`); deepLinkAttempts = 0; })
      .catch(error => {
        if (++deepLinkAttempts < 5 && !pendingDeepLink) pendingDeepLink = url;
        else app.sendLog({ level: 'warning', logger: 'burette', data: error.message }).catch(() => {});
      })
      .finally(() => { openingDeepLink = false; });
  }
  async function callTool(name, args) {
    const result = await app.callServerTool({ name, arguments: args });
    if (result.isError) throw new Error(result.content?.[0]?.text || `${name} failed.`);
    return result;
  }
  // Start-page operations of the shell's welcome screen.
  const home = {
    featured: featuredStructures,
    searchPlaceholder: 'Search Protein Data Bank or enter a PDB ID (e.g. 1HTB, insulin)…',
    open: async link => { await callTool('burette.open_deep_link', { sessionId: session.sessionId, url: normalizeHomeLink(link) }); },
    search: async query => (await callTool('burette.mentions', { query })).structuredContent?.items ?? [],
    recent: async () => (await callTool('burette.recent_files', {})).structuredContent?.files ?? [],
    async ask(text) {
      if (!app.getHostCapabilities()?.message) throw new Error('This chat does not accept messages from Burette.');
      const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
      if (result?.isError) throw new Error('The chat rejected the message.');
    },
  };
  let contextSignature = '';
  const annotations = createAnnotationDelivery(app, () => lifetime.closed);
  let contextQueue = Promise.resolve();
  const gridSelections = new Map();
  const workers = new Set();
  const NativeFetch = window.fetch;
  const NativeWorker = window.Worker;
  class LazyWorkspaceWorker {
    constructor(resourcePath, options) {
      this._queue = [];
      this._listeners = [];
      this._terminated = false;
      this._real = null;
      this._onmessage = null;
      this._onerror = null;
      this._onmessageerror = null;
      workers.add(this);
      void assets.asset(resourcePath).then(blobUrl => {
        if (this._terminated || lifetime.closed) return;
        const real = new NativeWorker(blobUrl, options);
        this._real = real;
        if (this._onmessage) real.onmessage = this._onmessage;
        if (this._onerror) real.onerror = this._onerror;
        if (this._onmessageerror) real.onmessageerror = this._onmessageerror;
        for (const [type, fn, opts] of this._listeners) real.addEventListener(type, fn, opts);
        this._listeners.length = 0;
        for (const [msg, transfer] of this._queue) {
          if (transfer !== undefined) real.postMessage(msg, transfer);
          else real.postMessage(msg);
        }
        this._queue.length = 0;
      }, error => {
        if (this._terminated) return;
        const event = typeof ErrorEvent === 'function' ? new ErrorEvent('error', { message: error?.message || String(error), error }) : { type: 'error', message: error?.message || String(error), error };
        this._onerror?.(event);
        for (const [type, fn] of this._listeners) if (type === 'error') {
          if (typeof fn === 'function') fn.call(this, event);
          else fn?.handleEvent?.(event);
        }
      });
    }
    get onmessage() { return this._real ? this._real.onmessage : this._onmessage; }
    set onmessage(fn) { this._onmessage = fn; if (this._real) this._real.onmessage = fn; }
    get onerror() { return this._real ? this._real.onerror : this._onerror; }
    set onerror(fn) { this._onerror = fn; if (this._real) this._real.onerror = fn; }
    get onmessageerror() { return this._real ? this._real.onmessageerror : this._onmessageerror; }
    set onmessageerror(fn) { this._onmessageerror = fn; if (this._real) this._real.onmessageerror = fn; }
    postMessage(message, transfer) {
      if (this._terminated) return;
      if (this._real) {
        if (transfer !== undefined) this._real.postMessage(message, transfer);
        else this._real.postMessage(message);
      } else this._queue.push([message, transfer]);
    }
    addEventListener(type, listener, options) {
      if (this._real) this._real.addEventListener(type, listener, options);
      else this._listeners.push([type, listener, options]);
    }
    removeEventListener(type, listener, options) {
      if (this._real) this._real.removeEventListener(type, listener, options);
      else this._listeners = this._listeners.filter(([t, fn]) => t !== type || fn !== listener);
    }
    dispatchEvent(event) { return this._real ? this._real.dispatchEvent(event) : false; }
    terminate() {
      this._terminated = true;
      this._queue.length = 0;
      this._listeners.length = 0;
      workers.delete(this);
      this._real?.terminate();
      this._real = null;
    }
  }
  class WorkspaceWorker {
    constructor(scriptURL, options) {
      const href = scriptURL instanceof URL ? scriptURL.href : String(scriptURL);
      if (href.startsWith(LAZY_WORKER_PREFIX) && assets) {
        return new LazyWorkspaceWorker(href.slice(LAZY_WORKER_PREFIX.length), options);
      }
      const real = new NativeWorker(scriptURL, options);
      workers.add(real);
      const origTerminate = real.terminate.bind(real);
      real.terminate = () => { workers.delete(real); origTerminate(); };
      return real;
    }
  }
  let retrying = false;
  function cleanupAttempt() {
    clearTimeout(loadingDeadline);
    placement.dispose();
    checkpoint?.dispose();
    for (const frame of document.querySelectorAll('iframe')) {
      try { void frame.contentWindow?.BuretteViewerActions?.run({ type: 'dispose_viewer' }); } catch {}
    }
    window.BuretteMcpWorkspace?.unmount?.();
    for (const worker of workers) worker.terminate();
    workers.clear();
    transport?.dispose();
    assets?.dispose();
    gridSelections.clear();
      for (const node of document.head?.querySelectorAll?.('[data-burette-workspace-style]') ?? []) node.remove();
    if (window.fetch !== NativeFetch) window.fetch = NativeFetch;
    if (window.Worker !== NativeWorker) window.Worker = NativeWorker;
  }
  function retryWorkspace() {
    if (retrying) return;
    retrying = true;
    window.removeEventListener?.('message', onWindowMessage);
    window.removeEventListener?.('pagehide', onPageHide);
    cleanupAttempt();
    root.replaceChildren?.();
    root.inert = true;
    showWorkspaceOpening(status);
    void startNativeWorkspace(app, initialResult);
  }
  const lifetime = createViewerLifetime({
    dispose({ terminal }) {
      cleanupAttempt();
      if (!terminal) {
        root.inert = true;
        showWorkspaceFailure(status, 'The workspace disconnected. Retry to restore this session.', retryWorkspace);
      }
      if (terminal) for (const key of Object.keys(localStorage)) if (key.endsWith(`.mcp-${session?.sessionId}`)) localStorage.removeItem(key);
    },
    clearContext: () => contextQueue.then(() => app.updateModelContext({ content: [] })).catch(() => {}),
    persist: () => session ? exchange({ close: true }).catch(() => {}) : Promise.resolve(),
    requestTeardown: () => app.requestTeardown(),
    showClosed(message = 'Burette workspace closed.') {
      document.body.replaceChildren(status);
      status.hidden = false;
      status.textContent = message;
      document.body.dataset.closed = 'true';
      void app.sendSizeChanged({ height: 48 }).catch(() => {});
    },
  });
  async function exchange(input) {
    if (input.state) input = { ...input, state: { ...input.state, displayMode: placement.mode,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    } };
    const result = await app.callServerTool({ name: 'burette.inline_viewer_exchange', arguments: JSON.parse(JSON.stringify({ ...session, ...input })) });
    if (result.isError || !result._meta?.payload) throw new Error(result.content?.[0]?.text || 'Workspace exchange failed.');
    if (result._meta.payload.superseded) void lifetime.supersede();
    return result._meta.payload;
  }
  function observe(state) {
    if (lifetime.closed) return;
    if (state.closed) { void lifetime.close(); return; }
    if (window.BuretteMcpWorkspace?.pendingInitialTarget && (state.activeDocument || state.chemicalEditor || state.tabs?.some(tab => tab.kind !== 'launcher'))) {
      window.BuretteMcpWorkspace.pendingInitialTarget = false;
    }
    placement.observe(state);
    latestState = state;
    reveal();
    openDeepLink(state);
    if (state.error) fail(state.error);
    const selection = state.scene?.selection?.counts;
    const editor = state.chemicalEditor;
    const grid = gridSelections.get(state.activeDocument?.id);
    const activeError = failureMessage || state.error;
    const context = activeError
      ? errorContext(activeError)
      : selection?.atoms > 0 && state.activeDocument?.ready
      ? { ...createSelectionContext(selection, state.activeDocument.id, { kind: 'attachment', fileName: state.activeDocument.title }), presentation: { composerAttachmentLayout: 'card', composerLabel: `Burette · ${state.activeDocument.title}` } }
      : editor?.phase === 'ready' && editor.selectedAtomCount > 0
        ? { content: [{ type: 'text', text: `Burette · Molecular editor. ${editor.selectedAtomCount} selected atoms in the current sketch. Atom indexes: ${editor.selectedAtoms.join(', ')}${editor.selectionTruncated ? ' (bounded sample)' : ''}.` }],
          structuredContent: { burette: { chemicalEditor: { surfaceId: editor.surfaceId, structureRevision: editor.structureRevision, selectedAtoms: editor.selectedAtoms, selectedAtomCount: editor.selectedAtomCount, selectionTruncated: editor.selectionTruncated } } },
          presentation: { composerAttachmentLayout: 'card', composerLabel: 'Burette · Molecular editor selection' },
        } : state.activeDocument?.ready && grid?.selectedCount > 0
          ? { content: [{ type: 'text', text: `Burette · ${state.activeDocument.title}. ${grid.selectedCount} selected collection rows. Source indexes (zero-based): ${grid.selectedSourceIndexes.join(', ')}${grid.selectionTruncated ? ' (bounded sample)' : ''}.` }],
            structuredContent: { burette: { collectionSelection: { documentId: state.activeDocument.id, ...grid } } },
            presentation: { composerAttachmentLayout: 'card', composerLabel: `Burette · ${state.activeDocument.title}` },
          } : idleContext();
    // Hosts label a text attachment with its `openai/title`.
    const label = context.presentation?.composerLabel;
    if (label) context.content = context.content.map(block => block.type === 'text' ? { ...block, _meta: { ...block._meta, 'openai/title': label } } : block);
    const signature = JSON.stringify(context);
    if (annotations.ownsContext || signature === contextSignature || !app.getHostCapabilities()?.updateModelContext) return;
    contextSignature = signature;
    contextQueue = contextQueue.then(() => app.updateModelContext(lifetime.closed ? { content: [] } : context)).catch(() => { contextSignature = ''; });
  }
  function updateAnnotationDraft(batch) {
    const delivery = annotations.update(batch, contextQueue);
    contextQueue = Promise.allSettled([contextQueue, delivery]).then(() => { contextSignature = ''; });
    return delivery;
  }
  async function load(result) {
    if (started || lifetime.closed || !result._meta?.session) return;
    started = true;
    session = result._meta.session;
    showWorkspaceOpening(status);
    loadingDeadline = setTimeout(() => {
      const error = 'Workspace loading timed out. Retry to restore this session.';
      fail(error);
      void exchange({ state: { ready: false, error } }).catch(() => {});
    }, 45000);
    try {
      placement.update(app.getHostContext());
      // Apply the opener's requested placement once, never again on resize.
      // Host entrypoints (sidebar app, thread tab, file viewer) already own
      // their placement and should not be collapsed back to inline.
      const requestedMode = result.structuredContent?.requestedDisplayMode;
      const placementPromise = (!entrypoint && (requestedMode === 'fullscreen' || requestedMode === 'inline') && placement.mode !== requestedMode && placement.getSnapshot()?.available !== false)
        ? placement.set(requestedMode)
        : Promise.resolve();
      const [mounted, manifestReply, loadedCheckpoint] = await Promise.all([
        exchange({}),
        exchange({ asset: { manifest: true, compressed: true } }),
        createWorkspaceCheckpoint({
          exchange,
          sessionId: session.sessionId,
          onRestored: () => { if (transport) observe(transport.state()); },
        }),
        placementPromise,
      ]);
      if (mounted.closed) { await lifetime.close(); return; }
      if (lifetime.closed) return;
      const manifest = await decodeManifestReply(manifestReply);
      const { batchMaxBytes = 0, maxChunkBytes = 192 * 1024 } = manifestReply;
      if (lifetime.closed) return;
      showWorkspaceOpening(status);
      assets = createWorkspaceAssets({ manifest, batchMaxBytes, maxChunkBytes, exchange, isClosed: () => lifetime.closed });
      checkpoint = loadedCheckpoint;
      const descriptor = { ...result.structuredContent, ...(checkpoint.restored ? { view: 'auto', dockingSets: undefined, dockingOptions: undefined } : {}), documents: mounted.documents || result.structuredContent.documents };
      emptyWorkspace = descriptor.documents.length === 0 && descriptor.view !== 'ketcher';
      const agent = createWorkspaceAgent({ displayMode: () => placement.mode });
      if (descriptor.view === 'xyzrender') agent.request(descriptor.documents.map(item => item.path), 'xyzrender');
      transport = createWorkspaceTransport({ descriptor, assets, exchange, isClosed: () => lifetime.closed, observe,
        setDisplayMode: placement.set,
        decorateState: state => checkpoint.update(agent.decorate(state)),
        agent,
        sourceChunkBytes: maxChunkBytes,
        // Added files follow the requested view, defaulting to the opener's.
        prepareOpen(paths, view = result.structuredContent?.view === 'xyzrender' ? 'xyzrender' : 'auto') {
          const workspace = window.BuretteMcpWorkspace;
          if (view === 'xyzrender') {
            if (workspace.initialRenderer !== 'xyzrender-external') Object.assign(workspace, { initialRenderer: 'xyzrender-external', initialPaths: [] });
            workspace.initialPaths = [...new Set([...workspace.initialPaths, ...paths])];
          } else workspace.initialPaths = workspace.initialPaths.filter(path => !paths.includes(path));
          agent.request(paths, view);
        },
      });
      window.BuretteMcpWorkspace = { ...assets, placement, sessionId: session.sessionId, get closed() { return lifetime.closed; },
        prepareFrame: path => prepareWorkspaceFrame(path, assets, window.origin),
        firstFrame(documentId) { if (!lifetime.closed) { paintedDocuments.add(documentId); reveal(); } },
        theme: resolveHostTheme(app.getHostContext()?.theme), backgrounds,
        initialPaths: !checkpoint.restored && ['auto', 'xyzrender'].includes(descriptor.view) ? descriptor.documents.map(item => item.path) : [],
        initialRenderer: descriptor.view === 'xyzrender' ? 'xyzrender-external' : undefined,
        pendingInitialTarget: !emptyWorkspace,
        restore: checkpoint.restored, storage: checkpoint.storage, authorizedPaths: descriptor.documents.map(item => item.path),
        fetch: transport.fetch, Worker: WorkspaceWorker, preparePreview: prepareWorkspacePreview, home,
        get annotationDraftCount() { return annotations.count; },
        canAttachAnnotationImage: Boolean(app.getHostCapabilities()?.updateModelContext?.image),
        addAnnotationsToChat: app.getHostCapabilities()?.updateModelContext ? updateAnnotationDraft : undefined,
        clearAnnotationDraft: () => updateAnnotationDraft(null),
      };
      window.fetch = transport.fetch;
      window.Worker = WorkspaceWorker;
      window.__BURETTE_WEB_ASSETS_BASE__ = '/__burette/runtime/';
      const resolvedTheme = resolveHostTheme(app.getHostContext()?.theme);
      document.documentElement.dataset.theme = resolvedTheme;
      document.documentElement.style.colorScheme = resolvedTheme;
      // Prefetch 3D viewer runtime and the primary document in parallel with shell boot.
      const placementRoots = manifest.assets
        ? collectModuleGraph(manifest, Object.keys(manifest.assets).filter(p => /^shell\/assets\/native-workspace-placement-control-[^/]+\.js$/u.test(p)))
        : [];
      if (!emptyWorkspace && !['ketcher', 'xyzrender'].includes(descriptor.view)) {
        const viewerRuntime = manifest.assets
          ? [
            'runtime/viewer.html', 'runtime/molstar.css', 'runtime/viewer-runtime.css', 'runtime/viewer-shell.js',
            'runtime/viewer-react.js', 'runtime/burette-agent.js', 'runtime/trajectory-smoothing.js',
            'runtime/molstar-preset-preview-controller.js', 'runtime/superposition-panel.js',
            'runtime/molecule-preview-interactions.js', 'runtime/renderer-view-state.js', 'runtime/color-picker.js',
            'runtime/sequence-panel.js', 'runtime/native-viewer-menus.js', 'runtime/scene-file-actions.js',
            'runtime/geometry-preview.js', 'runtime/svg-sanitizer.js', 'runtime/viewer.js', 'runtime/molstar.js',
          ].filter(p => Object.hasOwn(manifest.assets, p))
          : [];
        assets.prefetchBatch?.([...manifest.styles, ...placementRoots, ...viewerRuntime]);
        if (descriptor.documents[0] && typeof transport.source === 'function') void transport.source(descriptor.documents[0]).catch(() => {});
      } else if (descriptor.view === 'ketcher' && manifest.assets) {
        const assetKeys = Object.keys(manifest.assets);
        const editorRoots = assetKeys.filter(p =>
          /^shell\/assets\/(?:ketcher-page|molecular-editor|ketcher-agent)-[^/]+\.js$/u.test(p)
          || p === 'shell/molecular-frame/molecular-frame.js'
          || p === 'shell/molecular-frame/index.html'
          || /^shell\/molecular-frame\/assets\/(?:index|core)-[^/]+\.(?:js|css)$/u.test(p)
          || /^shell\/molecular-frame\/assets\/molecule_editor_bg-[^/]+\.wasm$/u.test(p)
        );
        assets.prefetchBatch?.([...manifest.styles, ...placementRoots, ...collectModuleGraph(manifest, editorRoots)]);
      } else if (emptyWorkspace && manifest.assets) {
        const homeRoots = Object.keys(manifest.assets).filter(p => /^shell\/assets\/native-workspace-home-[^/]+\.js$/u.test(p));
        assets.prefetchBatch?.([...manifest.styles, ...placementRoots, ...collectModuleGraph(manifest, homeRoots)]);
      } else {
        assets.prefetchBatch?.([...manifest.styles, ...placementRoots]);
      }
      const stylesPromise = Promise.all(manifest.styles.map(async path => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.dataset.buretteWorkspaceStyle = path;
        link.href = await assets.asset(path);
        await new Promise((resolve, reject) => {
          link.onload = resolve;
          link.onerror = () => reject(new Error(`Could not load workspace styles: ${path}`));
          document.head.appendChild(link);
        });
      }));
      const entryPromise = assets.importModule(manifest.entry);
      await Promise.all([stylesPromise, entryPromise]);
      if (lifetime.closed) return;
      runtimeLoaded = true;
      if (!lifetime.closed) reveal();
    } catch (error) {
      if (lifetime.closed) return;
      fail(`Burette could not load: ${error.message}`);
      await exchange({ state: { ready: false, error: error.message } }).catch(() => {});
    }
  }
  app.onhostcontextchanged = context => {
    if (lifetime.closed) return;
    syncHostContext(context);
    placement.update(context);
    const link = context['openai/deepLink']?.url;
    if (link && link !== deepLink) {
      deepLink = pendingDeepLink = link;
      deepLinkAttempts = 0;
      if (transport) observe(transport.state());
    }
    if (context.theme === 'light' || context.theme === 'dark') {
      if (window.BuretteMcpWorkspace) window.BuretteMcpWorkspace.theme = context.theme;
      window.dispatchEvent(new Event('burette-host-theme'));
    }
  };
  app.onteardown = async () => { await checkpoint?.flush(); await lifetime.detach(); return {}; };
  function onWindowMessage(event) {
    if (lifetime.closed) return;
    if (![...document.querySelectorAll('iframe')].some(frame => frame.contentWindow === event.source)) return;
    const viewerError = event.data?.source === 'burette-viewer' && event.data.body?.type === 'error'
      ? String(event.data.body.message || 'The molecular scene could not load.').slice(0, 1000)
      : event.data?.source === 'burette-molecular-frame' && event.data.type === 'error'
        ? String(event.data.value?.message || 'The molecular frame could not load.').slice(0, 1000)
        : null;
    if (viewerError) {
      fail(viewerError);
      if (transport) {
        const failedState = typeof transport.reportError === 'function'
          ? transport.reportError(viewerError)
          : { ...transport.state?.(), ready: false, error: viewerError, errors: [viewerError] };
        void exchange({ state: failedState }).catch(() => {});
      } else {
        void exchange({ state: { ready: false, error: viewerError, errors: [viewerError] } }).catch(() => {});
      }
      return;
    }
    if (event.data?.source !== 'burette-grid' || event.data.body?.type !== 'gridMenuStateChanged') return;
    const body = event.data.body;
    if (typeof body.documentId !== 'string' || !Number.isSafeInteger(body.selectedCount) || body.selectedCount < 0) return;
    gridSelections.set(body.documentId, { selectedCount: body.selectedCount,
      selectedSourceIndexes: Array.isArray(body.selectedSourceIndexes) ? body.selectedSourceIndexes.filter(Number.isSafeInteger).slice(0, 256) : [],
      selectionTruncated: body.selectionTruncated === true || body.selectedSourceIndexes?.length > 256,
    });
    if (transport) observe(transport.state());
  }
  function onPageHide(event) { if (!event.persisted) void lifetime.detach(); }
  window.addEventListener('message', onWindowMessage);
  window.addEventListener('pagehide', onPageHide);
  await load(initialResult);
}
