(() => {
  'use strict';

  const root = document.getElementById('app');
  const status = document.getElementById('status');
  const CARD_MIN_STORAGE_KEY = 'buret.grid.cardMin';
  const GRID_VIEW_MODE_STORAGE_KEY = 'buret.grid.viewMode';
  const CARD_HIDDEN_PROPERTIES_STORAGE_KEY = 'buret.grid.cardHiddenProperties';
  const TABLE_HIDDEN_COLUMNS_STORAGE_KEY = 'buret.grid.tableHiddenColumns';
  const TABLE_PINNED_COLUMNS_STORAGE_KEY = 'buret.grid.tablePinnedColumns';
  const TABLE_COLUMN_WIDTHS_STORAGE_KEY = 'buret.grid.tableColumnWidths';
  const CARD_RENDERER_STORAGE_KEY = 'buret.grid.cardRenderer';
  const HOVER_PREVIEW_SVG_LIMIT = 512_000;
  const XYZRENDER_USE_3D_COORDS_STORAGE_KEY = 'buret.grid.xyzrenderUse3DCoords';
  const RDKIT_USE_INPUT_COORDS_STORAGE_KEY = 'buret.grid.rdkitUseInputCoords';
  // The toolbar H toggle. Values match the xyzrender display option: 'none'
  // folds hydrogens into heteroatom labels (OH, NH2), 'all' draws every H.
  const HYDROGEN_DISPLAY_STORAGE_KEY = 'buret.grid.hydrogenDisplay';
  const HYDROGEN_DISPLAY_MODES = ['none', 'all'];
  const CLUSTER_CUTOFF_STORAGE_KEY = 'buret.grid.clusterCutoff';
  const GRID_SELECTION_BRIDGE_LIMIT = 100000;
  const CHEMICAL_SPACE_RECORD_LIMIT = 20000;
  const CHEMICAL_SPACE_INPUT_BYTES_LIMIT = 8 * 1024 * 1024;
  const COLLECTION_CHART_COLUMN_LIMIT = 6;
  const COLLECTION_CHART_TEXT_LIMIT = 120;
  const CONFORMER_VARIANT_STORAGE_KEY = 'buret.grid.conformerVariant';
  const MMFF_VARIANT_STORAGE_KEY = 'buret.grid.mmffVariant';
  const SEMIEMPIRICAL_METHOD_STORAGE_KEY = 'buret.grid.semiempiricalMethod';
  const CONFORMER_VARIANTS = ['DG', 'KDG', 'ETDG', 'ETDGv2', 'ETKDG', 'ETKDGv2', 'ETKDGv3', 'srETKDGv3'];
  const MMFF_VARIANTS = ['MMFF94', 'MMFF94s'];
  const SEMIEMPIRICAL_METHODS = ['RM1', 'AM1', 'PM3', 'PM6', 'PM6_D', 'PM6_D3H4', 'PM6_SP', 'AM1_STAR'];
  const DEFAULT_XYZRENDER_PRESETS = [
    { value: 'default', label: 'Default' },
    { value: 'flat', label: 'Flat' },
    { value: 'paton', label: 'Paton' },
    { value: 'pmol', label: 'PMol' },
    { value: 'skeletal', label: 'Skeletal' },
    { value: 'bubble', label: 'Bubble' },
    { value: 'tube', label: 'Tube' },
    { value: 'btube', label: 'BTube' },
    { value: 'mtube', label: 'MTube' },
    { value: 'wire', label: 'Wire' },
    { value: 'graph', label: 'Graph' },
    { value: 'vdw', label: 'vdW' },
    { value: 'custom', label: 'Custom JSON' }
  ];
  const MIN_CARD_MIN = 86;
  const MAX_CARD_MIN = 360;
  const DEFAULT_CARD_MIN = 174;
  const RDKIT_SVG_SIZE = 260;
  // Each picture is drawn for the box that shows it, in drawing units of about
  // one CSS pixel (table cells twice that, for sharp edges), with the bond length
  // capped so a small molecule is not blown up and labels kept readable. The long
  // axis lies across the box. A 260-unit card squeezed into a 52 px table cell
  // left 3 px letters.
  const RDKIT_DRAWINGS = {
    // flagCloseContactsDist: RDKit marks atoms closer than 3 px with red boxes,
    // which in a thumbnail is every ring.
    card: { width: RDKIT_SVG_SIZE, height: RDKIT_SVG_SIZE, fixedBondLength: 24, minFontSize: 10, maxFontSize: 14, flagCloseContactsDist: -1 },
    table: { width: 104, height: 104, fixedBondLength: 36, minFontSize: 6, maxFontSize: 22, flagCloseContactsDist: -1 },
    // R-group and scaffold cells: attachment points as the usual wavy line.
    fragment: { width: 192, height: 104, fixedBondLength: 36, minFontSize: 18, maxFontSize: 24, dummiesAreAttachments: true, flagCloseContactsDist: -1 }
  };
  // A reaction is drawn as a row of structures around an arrow, so it needs a
  // landscape box rather than the square one a single molecule gets.
  const RDKIT_REACTION_SVG_WIDTH = 560;
  const RDKIT_REACTION_SVG_HEIGHT = 200;
  const SVG_FIT_MIN_PADDING = 12;
  const SVG_FIT_PADDING_FRACTION = 0.08;
  const XYZRENDER_CARD_CONCURRENCY = 4;
  const GRID_LOAD_AHEAD_PX = 720;
  const RDKIT_CARD_ROOT_MARGIN = 900;
  const XYZRENDER_CARD_ROOT_MARGIN = '600px 0px';
  const XYZRENDER_CARD_BATCH_SIZE = 12;
  const XYZRENDER_CARD_BATCH_MIN_CONCURRENCY = 1;
  // The native pool allows a cold worker 60 s to start and each card 20 s, and
  // always answers per card. Wait past that bound so a slow first start
  // still delivers its drawings instead of timing out the whole batch.
  const XYZRENDER_CARD_BATCH_TIMEOUT_MS = 120000;
  const XYZRENDER_CARD_BATCH_DELAY_MS = 16;
  const XYZRENDER_CARD_PREFETCH_DELAY_MS = 200;
  const RDKIT_CARD_FRAME_BATCH = 6;
  const RDKIT_CARD_FRAME_BUDGET_MS = 8;
  const GRID_WINDOW_OVERSCAN_ROWS = 4;
  const GRID_MAX_WINDOW_ROWS = 18;
  const GRID_MIN_ESTIMATED_ROW_HEIGHT = 190;
  // An auto-width trailing cell takes the width the fixed columns leave, so the
  // table spans the pane like its totals bar without stretching any column.
  const TABLE_FILL_CELL = '<td class="buret-grid-table-fill" aria-hidden="true"></td>';
  const GRID_EDIT_HISTORY_LIMIT = 50;
  const GRID_RAIL_ITEM_SIZE = 10;
  const GRID_RAIL_PILL_WIDTH = 12;
  const GRID_RAIL_LENS_RANGE = 3;
  const GRID_RAIL_MAGNIFICATION = 3;
  const NATIVE_MOLSTAR_SELECTION_LIMIT = 100;
  const NATIVE_KETCHER_SELECTION_LIMIT = 25;
  const NATIVE_GENERATE_3D_SELECTION_LIMIT = 20;
  const TABLE_COLUMN_PICKER_LIMIT = 240;
  const TABLE_DEFAULT_COLUMN_WIDTH = 118;
  const TABLE_COLUMN_MIN_WIDTH = 64;
  const TABLE_COLUMN_MAX_WIDTH = 640;
  const TABLE_COLUMN_OVERSCAN_PX = 360;
  const CARD_INTERNAL_PROPERTY_IDS = new Set(['prop:CSV row', 'prop:SMILES column']);
  const CARD_DEFAULT_PROPERTY_LIMIT = 6;
  const CARD_CUSTOM_PROPERTY_LIMIT = 40;
  // Above the row count of a typical SDF, so a re-windowed grid redraws from
  // cache instead of queueing RDKit layout again for every card.
  const RDKIT_SVG_CACHE_LIMIT = 2000;
  const RDKIT_SVG_CACHE_BYTES = 32 * 1024 * 1024;
  const RDKIT_SVG_ENTRY_BYTES = 2 * 1024 * 1024;
  const XYZRENDER_CARD_CACHE_LIMIT = 1500;
  const STRUCTURE_DRAG_MIME = 'application/x-burette-structure-paths';
  let activeStructureDrag = false;
  const state = {
    rdkit: null,
    externalHoverIndex: null,
    rdkitInitPromise: null,
    rdkitError: '',
    all: Array.isArray(window.BuretteGridRecords) ? window.BuretteGridRecords : [],
    rows: [],
    totalRows: 0,
    recordsIndexed: 0,
    recordsTotalHint: null,
    bytesIndexed: 0,
    bytesTotal: 0,
    indexReady: false,
    indexError: null,
    indexStateKnown: false,
    indexing: false,
    visibleCount: 0,
    renderedCount: 0,
    query: '',
    searchTimer: 0,
    searchTextCache: new WeakMap(),
    dataToken: 0,
    remoteLoadToken: 0,
    smarts: '',
    smartsError: '',
    smartsMatches: new Map(),
    sourceAtomHighlight: null,
    sort: 'index',
    descriptorFilters: [],
    descriptorSort: null,
    showProperties: false,
    viewMode: storedGridViewMode(),
    tableColumnPanelOpen: false,
    cardPropertyPanelOpen: false,
    tableFiltersOpen: false,
    gridViewportCover: 0,
    tableColumnQuery: '',
    tableColumnVisibleLimit: TABLE_COLUMN_PICKER_LIMIT,
    cardPropertyQuery: '',
    cardPropertyVisibleLimit: TABLE_COLUMN_PICKER_LIMIT,
    cardHiddenProperties: storedStringSet(CARD_HIDDEN_PROPERTIES_STORAGE_KEY),
    cardPropertiesCustomized: hasStoredItem(CARD_HIDDEN_PROPERTIES_STORAGE_KEY),
    tableHiddenColumns: storedStringSet(TABLE_HIDDEN_COLUMNS_STORAGE_KEY),
    tablePinnedColumns: storedStringSet(TABLE_PINNED_COLUMNS_STORAGE_KEY),
    tablePinnedOffsets: new Map(),
    tableColumnWidths: storedColumnWidths(TABLE_COLUMN_WIDTHS_STORAGE_KEY),
    tableColumnFilters: {},
    tableColumnCatalogCache: null,
    filterColumnStatsCache: new Map(),
    filterColumnVariationCache: new Map(),
    filterColumnStatsRows: null,
    filterCategoryPins: new Map(),
    rowListFilter: null,
    reactionRowsCache: null,
    tableColumnPanelOutsideController: null,
    cardPropertyPanelOutsideController: null,
    tableScrollLeft: 0,
    tableColumnScrollFrame: 0,
    remoteDescriptorIds: [],
    remoteAnalysisColumns: [],
    tableFilterTimer: 0,
    cardRenderer: storedCardRenderer(),
    xyzrenderPreset: null,
    xyzrenderUse3DCoords: storedBoolean(XYZRENDER_USE_3D_COORDS_STORAGE_KEY, true),
    rdkitUseInputCoords: storedBoolean(RDKIT_USE_INPUT_COORDS_STORAGE_KEY, false),
    hydrogenDisplay: storedChoice(HYDROGEN_DISPLAY_STORAGE_KEY, HYDROGEN_DISPLAY_MODES, 'none'),
    cardMin: storedOptionalInteger(CARD_MIN_STORAGE_KEY, MIN_CARD_MIN, MAX_CARD_MIN),
    hiddenRows: new Set(),
    deletedPropColumns: new Set(),
    selected: new Set(),
    chemicalSpaceFilterActive: false,
    lastChemicalSpaceVisibility: null,
    chemicalSpaceVisibilitySubscribers: new Set(),
    chemicalSpaceVisibilityRequest: null,
    chemicalSpaceVisibilityGeneration: 0,
    chemicalSpaceVisibilityScanning: false,
    collectionChartRequests: new Map(),
    ketcherOpenPendingUntil: 0,
    selectionAnchorIndex: null,
    selectionKeydownHandler: null,
    editingText: false,
    textFocusListenersInstalled: false,
    textFocusUpdateTimer: 0,
    svgCache: createRdkitSvgCache(),
    rdkitCardQueue: [],
    rdkitCardRendering: false,
    rdkitCardPending: new Map(),
    rdkitCardSeq: 0,
    rdkitCardObserver: null,
    rdkitCardLazyJobs: new WeakMap(),
    rdkitCardLazyTargets: [],
    xyzrenderCardCache: new Map(),
    xyzrenderInitialPrefetched: false,
    xyzrenderCardQueue: [],
    xyzrenderCardsRunning: 0,
    xyzrenderBatchesRunning: 0,
    xyzrenderBatchTimer: 0,
    xyzrenderCardPrefetchTimer: 0,
    xyzrenderCardSeq: 0,
    xyzrenderCardObserver: null,
    xyzrenderCardLazyJobs: new WeakMap(),
    xyzrenderCardLazyTargets: [],
    hoveredGridRowIndex: null,
    lastGridRowIndex: null,
    hostRequests: new Map(),
    remoteMode: false,
    remoteLoading: false,
    hostReadOnly: window.name === 'burette-read-only',
    closeTransitionActive: false,
    saveAsPending: false,
    dirty: false,
    dirtyReason: '',
    sourceRevision: 0,
    undoStack: [],
    redoStack: [],
    rowPatches: new Map(),
    insertedRows: [],
    // Set Value Range is column metadata rather than a rewrite: the limits ride
    // the undo stack with every other edit and are applied wherever a value is
    // read, so one entry restores the whole column.
    columnValueRanges: new Map(),
    indexPollTimer: null,
    requestSeq: 0,
    token: 0,
    rendering: false,
    pendingRender: false,
    pendingLoad: false,
    loadObserver: null,
    scrollHandler: null,
    resizeHandler: null,
    resizeTimer: 0,
    virtualFrame: 0,
    lastPerfMetricAt: 0,
    windowStart: 0,
    windowEnd: 0,
    estimatedColumnCount: 1,
    estimatedRowHeight: GRID_MIN_ESTIMATED_ROW_HEIGHT,
    estimatedGridGap: 10,
    contextMenuOutsideHandler: null,
    contextMenuKeyHandler: null,
    contextMenuReturnFocus: null,
    generating3d: false,
    conformerVariant: storedChoice(CONFORMER_VARIANT_STORAGE_KEY, CONFORMER_VARIANTS, 'ETKDGv3'),
    mmffVariant: storedChoice(MMFF_VARIANT_STORAGE_KEY, MMFF_VARIANTS, 'MMFF94s'),
    aligningPoses: false,
    evaluatingSemiempirical: false,
    semiempiricalMethod: storedChoice(SEMIEMPIRICAL_METHOD_STORAGE_KEY, SEMIEMPIRICAL_METHODS, 'RM1'),
    clustering: false,
    findingSimilar: false,
    exportingClusterRepresentatives: false,
    clusterCutoff: storedClusterCutoff(),
    tableMoleculePreview: null,
    rightDockOpen: false,
    railHoveredMarker: null,
    railPopoverSuppressed: false,
    railPopoverHideTimer: null,
    railDragging: false,
    pendingGridScrollIndex: null,
    pendingGridRailPosition: null,
    menuStateSignature: '',
    chemicalSpaceHoverToken: 0,
    chemicalSpaceOpenToken: 0,
  };

  function post(type, message, payload = {}) {
    try {
      if (window.__mqlPost) window.__mqlPost(type, message || '', payload);
      else {
        const body = { type, message: String(message || ''), ...payload };
        if (window.BuretteConfig && window.BuretteConfig.previewRequestID) {
          body.requestID = String(window.BuretteConfig.previewRequestID);
        }
        if (window.BuretteConfig && window.BuretteConfig.documentId) {
          body.documentId = String(window.BuretteConfig.documentId);
        }
        window.parent?.postMessage({ source: 'burette-grid', body }, '*');
        window.webkit?.messageHandlers?.burette?.postMessage(body);
      }
    } catch (_) {}
  }

  // One-time contextual guides live in the app shell, which places the card by
  // this frame-relative rect and drops repeats once the guide has been shown.
  function requestContextualGuide(id, element, cfg) {
    if (cfg?.appViewer !== true || window.parent === window || !element) return;
    const { left, top, width, height } = element.getBoundingClientRect();
    try {
      window.parent.postMessage({ type: 'burette:contextual-guide', id, rect: { left, top, width, height } }, '*');
    } catch (_) {}
  }

  function gridReadyPayload(cfg = config(), extra = {}) {
    const cards = root ? root.querySelectorAll('.buret-card').length : 0;
    const rdkitImages = root ? root.querySelectorAll('.buret-rdkit-card-image').length : 0;
    const rdkitPending = (root ? root.querySelectorAll('[data-buret-rdkit-card-key]').length : 0)
      + state.rdkitCardQueue.length
      + state.rdkitCardPending.size;
    const xyzrenderImages = root ? root.querySelectorAll('.buret-xyzrender-card-image').length : 0;
    const moleculeRowCount = state.rows.reduce((count, row) => (
      count + (String(row?.molblock || row?.smiles || '').trim() ? 1 : 0)
    ), 0);
    return {
      mode: 'grid2d',
      renderer: state.cardRenderer === 'xyzrender' ? 'xyzrender-grid' : 'rdkit',
      format: cfg?.format || '',
      sourceExtension: cfg?.sourceExtension || cfg?.format || '',
      rowCount: state.rows.length,
      moleculeRowCount,
      renderedCount: state.renderedCount,
      rdkitLoaded: Boolean(state.rdkit),
      rdkitImages,
      rdkitPending,
      xyzrenderImages,
      cards,
      ...extra
    };
  }

  function postGridReady(cfg = config(), extra = {}) {
    post('ready', 'ready', gridReadyPayload(cfg, extra));
  }

  function isEditableShortcutTarget(target) {
    const tagName = target?.tagName?.toLowerCase();
    return target?.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select';
  }

  function initShellShortcutBridge() {
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && activeStructureDrag) {
        activeStructureDrag = false;
        event.preventDefault();
        post('structureDragCancel', '');
        return;
      }
      if (event.defaultPrevented || isEditableShortcutTarget(event.target)) return;
      const key = event.key?.toLowerCase();
      const commandKey = event.metaKey || event.ctrlKey;
      const togglesSidebar = commandKey && !event.altKey && !event.shiftKey && key === 'b';
      const opensCommandPalette = (commandKey && !event.altKey && key === 'p') || (!commandKey && !event.altKey && key === '/');
      if (!opensCommandPalette && !togglesSidebar) return;
      event.preventDefault();
      post(togglesSidebar ? 'toggleSidebar' : 'openCommandPalette');
    }, true);
  }

  initShellShortcutBridge();

  function syncGridTextEditingState() {
    const editingText = isEditableShortcutTarget(document.activeElement);
    if (editingText === state.editingText) return;
    state.editingText = editingText;
    const cfg = safeConfig();
    if (cfg) notifyGridMenuState(cfg);
  }

  function scheduleGridTextEditingStateSync() {
    if (state.textFocusUpdateTimer) window.clearTimeout(state.textFocusUpdateTimer);
    state.textFocusUpdateTimer = window.setTimeout(() => {
      state.textFocusUpdateTimer = 0;
      syncGridTextEditingState();
    }, 0);
  }

  // The host owns the full-size molecule preview in the inspector. Keep the
  // payload bounded while still giving that preview the row's useful data.
  function hoverRowProps(row) {
    const entries = [];
    const push = (columnId, label, value) => {
      if (entries.length >= 24) return;
      const text = String(value ?? '').trim();
      if (!text) return;
      entries.push({
        columnId: String(columnId).slice(0, 160),
        label: String(label).slice(0, 96),
        value: text.slice(0, 96)
      });
    };
    const props = row?.props && typeof row.props === 'object' ? row.props : {};
    for (const [label, value] of Object.entries(props)) push(`prop:${label}`, label, value);
    const descriptors = row?.descriptors && typeof row.descriptors === 'object' ? row.descriptors : {};
    for (const [id, cell] of Object.entries(descriptors)) {
      const value = cell?.value;
      if (value == null || value === '') continue;
      push(`descriptor:${id}`, cell?.label || id, typeof value === 'number' && !Number.isInteger(value) ? value.toFixed(3) : value);
    }
    return entries;
  }

  function gridRowByIndex(index) {
    const pool = state.remoteMode ? state.rows : state.all;
    return pool.find(candidate => Number(candidate?.index) === index) || null;
  }

  function postGridRowHover(index, cfg) {
    const row = Number.isSafeInteger(index) && index >= 0 ? gridRowByIndex(index) : null;
    const smartsMatch = row ? state.smartsMatches.get(Number(row.index)) : null;
    // Drawn-atom indices: the inspector applies the same H display before using them.
    const sourceMatch = row && state.sourceAtomHighlight?.index === index ? state.sourceAtomHighlight.drawn : null;
    const match = sourceMatch || smartsMatch;
    state.hoveredGridRowIndex = row ? index : null;
    if (row) state.lastGridRowIndex = index;
    let previewSvg = '';
    if (row && state.cardRenderer === 'xyzrender') {
      const record = gridDragRecord(row);
      if (record) {
        const cachedSvg = state.xyzrenderCardCache.get(xyzrenderCardKey(row, record))?.svg || '';
        if (cachedSvg.length <= HOVER_PREVIEW_SVG_LIMIT) previewSvg = cachedSvg;
      }
    } else if (row) {
      // The inspector shows the card's own drawing - substructure highlight and
      // content fit included - so the two surfaces never disagree about a row.
      // Only drawings that already exist are sent: drawing here would omit an
      // invalid row as a side effect of hovering it.
      const drawn = root?.querySelector(`[data-index="${index}"] svg[data-buret-rdkit-svg="true"]`)?.outerHTML
        || state.svgCache.get(rdkitCardKey(row))
        || '';
      if (drawn.length <= HOVER_PREVIEW_SVG_LIMIT) previewSvg = drawn;
    }
    post('gridRowHover', '', {
      documentId: cfg?.documentId || null,
      row: row && rowHasMolecule(row)
        ? {
            index,
            name: String(row.name || ''),
            smiles: String(row.smiles || ''),
            molblock: String(row.molblock || ''),
            cardRenderer: state.cardRenderer,
            hydrogenDisplay: state.hydrogenDisplay,
            highlightSmarts: smartsMatch && !sourceMatch ? state.smarts.slice(0, 4096) : '',
            previewSvg,
            useInputCoords: state.rdkitUseInputCoords && hasMolblockInputCoordinates(row.molblock),
            highlightAtoms: Array.isArray(match?.atoms) ? match.atoms.slice(0, 256) : [],
            highlightBonds: Array.isArray(match?.bonds) ? match.bonds.slice(0, 256) : [],
            props: hoverRowProps(row)
          }
        : null
    });
  }

  // Re-sends the row the inspector is showing after its drawing changed,
  // without claiming the pointer is over it.
  function repostInspectorRow(cfg) {
    const hovered = state.hoveredGridRowIndex;
    const index = Number.isSafeInteger(hovered) ? hovered : state.lastGridRowIndex;
    if (!Number.isSafeInteger(index)) return;
    postGridRowHover(index, cfg);
    state.hoveredGridRowIndex = hovered;
  }

  // Marks the row the chemical-space map is pointing at, so a point under the
  // cursor there reads back here without stealing the selection.
  function applyExternalHoverHighlight(index) {
    if (state.externalHoverIndex === index) return;
    state.externalHoverIndex = index;
    document.querySelectorAll('.buret-card[data-index], .buret-grid-table-row[data-index]').forEach(node => {
      node.classList.toggle('external-hover', Number(node.getAttribute('data-index')) === index);
    });
  }

  function installRowHoverPreview(cfg) {
    const root = document.getElementById('app');
    if (!root || root.dataset.hoverPreviewBound === '1') return;
    root.dataset.hoverPreviewBound = '1';
    let lastHoverIndex = null;
    root.addEventListener('pointerover', (event) => {
      const cell = event.target?.closest?.('td');
      const text = cell?.querySelector('.buret-cell-marquee');
      if (text) {
        const shift = Math.max(0, text.firstElementChild.scrollWidth - text.clientWidth);
        text.style.setProperty('--marquee-shift', `${shift}px`);
        text.style.setProperty('--marquee-duration', `${Math.max(0.45, shift / 34)}s`);
      }
      const target = event.target?.closest?.(
        '.buret-card[data-index], .buret-grid-table-row[data-index], .buret-grid-rail-tick[data-buret-grid-rail-index]'
      );
      if (!target) return;
      const index = Number(target.getAttribute('data-index') ?? target.getAttribute('data-buret-grid-rail-index'));
      if (!Number.isSafeInteger(index) || index < 0 || index === lastHoverIndex) return;
      const row = gridRowByIndex(index);
      if (!row || !rowHasMolecule(row)) return;
      lastHoverIndex = index;
      postGridRowHover(index, cfg);
      postChemicalSpaceHover(index);
    });
    root.addEventListener('pointerleave', () => {
      lastHoverIndex = null;
      postGridRowHover(null, cfg);
      postChemicalSpaceHover(null);
    });
  }

  function installGridTextFocusListeners() {
    if (state.textFocusListenersInstalled) {
      syncGridTextEditingState();
      return;
    }
    state.textFocusListenersInstalled = true;
    document.addEventListener('focusin', () => {
      if (state.textFocusUpdateTimer) {
        window.clearTimeout(state.textFocusUpdateTimer);
        state.textFocusUpdateTimer = 0;
      }
      syncGridTextEditingState();
    });
    document.addEventListener('focusout', scheduleGridTextEditingStateSync);
    syncGridTextEditingState();
  }

  function nowMs() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  function emitGridPerfMetric(cfg, phase, startedAt, payload = {}) {
    if (!cfg || cfg.appViewer !== true) return;
    const now = nowMs();
    const elapsedMs = Math.max(0, now - Number(startedAt || now));
    if (!payload.force && phase === 'window-render' && now - state.lastPerfMetricAt < 500) return;
    state.lastPerfMetricAt = now;
    post('gridPerfMetric', '[grid] Performance metric.', {
      phase,
      renderer: state.cardRenderer,
      remoteMode: state.remoteMode,
      elapsedMs: Math.round(elapsedMs * 10) / 10,
      rowsLoaded: state.rows.length,
      totalRows: state.totalRows,
      renderedCount: state.renderedCount,
      windowStart: state.windowStart,
      windowEnd: state.windowEnd,
      cards: root ? root.querySelectorAll('.buret-card').length : 0,
      rdkitImages: root ? root.querySelectorAll('.buret-rdkit-card-image').length : 0,
      xyzrenderImages: root ? root.querySelectorAll('.buret-xyzrender-card-image').length : 0,
      domNodes: root ? root.getElementsByTagName('*').length : 0,
      scrollY: Math.round(window.scrollY || document.documentElement.scrollTop || 0),
      ...payload
    });
  }

  function setStatus(message, kind = 'info', notifyHost = true) {
    const cfg = window.BuretteConfig && typeof window.BuretteConfig === 'object' ? window.BuretteConfig : {};
    if (status) {
      setStatusText(String(message || ''));
      status.classList.toggle('error', kind === 'error');
      status.classList.toggle('hidden', kind !== 'error' && !window.BuretteDebug);
      if (kind === 'error' && status && !window.BuretteDebug && cfg.appViewer === true) status.classList.add('hidden');
    }
    if (notifyHost && (kind === 'error' || window.BuretteDebug)) post(kind === 'error' ? 'error' : 'status', message || '');
  }

  function setStatusText(text) {
    if (!status) return;
    let message = status.querySelector('[data-buret-status-message]');
    let dismiss = status.querySelector('[data-buret-status-dismiss]');
    if (!message) {
      message = document.createElement('span');
      message.setAttribute('data-buret-status-message', '');
    }
    if (!dismiss) {
      dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.setAttribute('data-buret-status-dismiss', '');
      dismiss.setAttribute('aria-label', 'Dismiss status message');
      dismiss.textContent = 'Dismiss';
      dismiss.addEventListener('click', event => {
        event.preventDefault();
        status.classList.add('hidden');
      });
    }
    message.textContent = text;
    status.replaceChildren(message, dismiss);
  }

  function config() {
    if (!window.BuretteConfig || typeof window.BuretteConfig !== 'object') {
      throw new Error('preview-config.js did not define window.BuretteConfig.');
    }
    return window.BuretteConfig;
  }

  function safeConfig() {
    try {
      return config();
    } catch (_) {
      return null;
    }
  }

  function capabilities(cfg) {
    const caps = cfg.capabilities || {};
    const molecularGrid = effectiveMolecularGrid(cfg);
    const editing = caps.editing !== false && !state.hostReadOnly && !state.saveAsPending;
    return {
      editing,
      selection: !!caps.selection,
      export: !!caps.export,
      substructureSearch: molecularGrid && !!caps.substructureSearch,
      // Opening the SELECTION in Ketcher or Molstar builds a fresh document
      // from the rows (with a SMILES -> molblock fallback), so it only needs
      // structures - unlike rendererSwitch, which re-renders the source file
      // and stays gated on formats that support it (sdf/sd).
      ketcherOpen: editing && cfg.appViewer === true && molecularGrid,
      molstarOpen: molecularGrid && cfg.appViewer === true,
      rendererSwitch: molecularGrid && (cfg.appViewer === true || cfg.quickLookViewer === true) && !!caps.rendererSwitch,
      cluster: molecularGrid && cfg.appViewer === true && cfg.gridDataMode === 'bridge'
    };
  }

  function rowHasMolecule(row) {
    return !!String(row?.smiles || '').trim() || !!String(row?.molblock || '').trim();
  }

  function effectiveMolecularGrid(cfg) {
    if (typeof cfg?.molecularGrid === 'boolean') return cfg.molecularGrid;
    if (state.remoteMode) return true;
    return state.all.some(rowHasMolecule);
  }

  function isRemoteMode(cfg) {
    return cfg.appViewer === true && cfg.gridDataMode === 'bridge' && !Array.isArray(window.BuretteGridRecords);
  }

  function setGridCloseTransition(active) {
    state.closeTransitionActive = active;
    root.inert = active;
    root.toggleAttribute('aria-busy', active);
    if (active && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    let overlay = document.getElementById('buret-grid-close-transition');
    if (!active) {
      overlay?.remove();
      return;
    }
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.id = 'buret-grid-close-transition';
    overlay.className = 'buret-grid-close-transition';
    overlay.setAttribute('role', 'status');
    overlay.innerHTML = '<span>Finishing current change…</span>';
    document.body.appendChild(overlay);
  }

  function setGridReadOnly(readOnly) {
    state.hostReadOnly = readOnly;
    root.dataset.readOnly = readOnly ? 'true' : 'false';
    hideMoleculeContextMenu();
    const cfg = safeConfig();
    if (!cfg) return;
    refreshGridControls(cfg);
    syncGridEditControls();
    notifyGridMenuState(cfg);
  }

  // Annotate mode: report the rows (or, between rows, the text) under a
  // rectangle in this document's client pixels. Bounded for the agent context.
  function describeGridRegion(rect) {
    const box = { left: Number(rect?.left), top: Number(rect?.top) };
    box.right = box.left + Number(rect?.width);
    box.bottom = box.top + Number(rect?.height);
    if (!Object.values(box).every(Number.isFinite)) return { ok: false, command: 'describe_region', error: { code: 'INVALID_ARGS' } };
    const overlaps = r => r.width > 0 && r.height > 0 && r.right >= box.left && r.left <= box.right && r.bottom >= box.top && r.top <= box.bottom;
    // A row counts when the region covers a real share of it (or sits inside
    // it), so a region that grazes a neighbouring card does not pull it in.
    const boxArea = Math.max(1, (box.right - box.left) * (box.bottom - box.top));
    const rows = [...document.querySelectorAll('.buret-card[data-index], .buret-grid-table-row[data-index]')].filter(row => {
      const r = row.getBoundingClientRect();
      if (!overlaps(r)) return false;
      const shared = Math.max(0, Math.min(r.right, box.right) - Math.max(r.left, box.left)) * Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top));
      return shared >= 0.3 * Math.min(r.width * r.height, boxArea);
    });
    if (rows.length) {
      // A click snaps the host's box to the card or table row it landed on.
      const clicked = rows.length === 1 && box.right - box.left <= 24 && box.bottom - box.top <= 24 ? rows[0].getBoundingClientRect() : null;
      return { ok: true, command: 'describe_region', result: { surface: 'grid', rowCount: rows.length,
        ...(clicked ? { box: { left: clicked.left, top: clicked.top, width: clicked.width, height: clicked.height } } : {}),
        sourceIndexes: rows.slice(0, 64).map(row => Number(row.getAttribute('data-index'))).filter(Number.isSafeInteger),
        text: rows.slice(0, 8).map(row => row.innerText.replace(/\s+/g, ' ').trim().slice(0, 160)).join('\n') } };
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let text = '';
    for (let node = walker.nextNode(); node && text.length < 1200; node = walker.nextNode()) {
      if (!node.nodeValue.trim()) continue;
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some(overlaps)) text += `${node.nodeValue.trim()} `;
    }
    return { ok: true, command: 'describe_region', result: { surface: 'document', text: text.trim().slice(0, 1200) } };
  }

  function installHostMessageListener() {
    window.addEventListener('message', event => {
      if (window.parent && event.source !== window.parent) return;
      const data = event.data;
      if (data?.source === 'burette-agent-host' && data.body?.type === 'agent-action' && data.body.action?.type === 'describe_region') {
        event.source?.postMessage({ source: 'burette-agent-viewer',
          body: { type: 'agent-action-result', id: data.body.id, result: describeGridRegion(data.body.action.rect) } }, '*');
        return;
      }
      if (!data || (data.source !== 'burette-grid-host' && data.source !== 'burette-host')) return;
      const body = data.body || {};
      if (body.type === 'gridRestoreViewMode') {
        if (event.source !== window.parent || state.hostViewModeSession) return;
        state.hostViewModeSession = true;
        if (typeof body.snapshot === 'string' && body.snapshot) {
          void restoreGridPresentation(body.snapshot);
          return;
        }
        if (body.value === 'cards' || body.value === 'table') {
          const cfg = config();
          setGridViewMode(effectiveMolecularGrid(cfg) ? body.value : 'table', cfg);
        }
        notifyGridMenuState(config());
        return;
      }
      if (body.type === 'gridWindowCapture' || body.type === 'gridWindowRestore' || body.type === 'gridWindowReady') {
        if (event.source !== window.parent || typeof body.requestId !== 'string' || body.requestId.length > 120) return;
        void handleGridWindowTransfer(body);
        return;
      }
      // Applied in place like the structure viewer: the config already carries
      // the token sets for both themes, so a theme change never reopens the grid.
      if (body.type === 'setViewerTheme') {
        if (event.source !== window.parent) return;
        const cfg = safeConfig();
        if (!cfg) return;
        if (body.themeTokens && typeof body.themeTokens === 'object') cfg.themeTokens = body.themeTokens;
        if (body.canvasBackground !== undefined) {
          cfg.canvasBackground = normalizeCanvasBackground(body.canvasBackground);
          cfg.transparentBackground = cfg.canvasBackground === 'transparent';
        }
        cfg.theme = body.value === 'light' || body.value === 'dark' ? body.value : 'auto';
        applyTheme(cfg);
        return;
      }
      if (Object.hasOwn(GRID_APP_DEFAULT_MESSAGES, body.type)) {
        setGridAppDefault(GRID_APP_DEFAULT_MESSAGES[body.type], body.value);
        return;
      }
      if (body.type === 'gridSetColumnFilter') {
        applyGridColumnFilter(config(), String(body.columnId || ''), String(body.part || ''), body.value);
        return;
      }
      if (body.type === 'gridClearColumnFilters') {
        clearGridColumnFilters(config(), body.columnId ? String(body.columnId) : null);
        return;
      }
      if (body.type === 'gridViewportCover') {
        setGridViewportCover(Number(body.cover) || 0);
        state.rightDockOpen = body.rightDockOpen === true;
        if (state.rightDockOpen) hideTableMoleculePreview();
        return;
      }
      if (body.type === 'workspaceHistoryCommand') {
        const direction = body.direction === 'redo' ? 'redo' : 'undo';
        let handled = false;
        if (!state.closeTransitionActive) {
          if (direction === 'undo' && state.undoStack.length) {
            undoLastGridEdit(config());
            handled = true;
          } else if (direction === 'redo' && state.redoStack.length) {
            redoLastGridEdit(config());
            handled = true;
          }
        }
        event.source?.postMessage({
          source: 'burette-grid',
          body: {
            type: 'workspaceHistoryCommandResult',
            requestId: body.requestId,
            handled
          }
        }, '*');
        return;
      }
      if (body.type === 'gridCloseTransitionChanged') {
        setGridCloseTransition(body.active === true);
        if (body.requestId) {
          post('gridCloseTransitionAcknowledged', '', {
            requestId: String(body.requestId),
            active: state.closeTransitionActive
          });
        }
        return;
      }
      if (body.type === 'gridReadOnlyChanged') {
        setGridReadOnly(body.readOnly === true);
        return;
      }
      if (body.type === 'gridMenuCommand') {
        if (state.closeTransitionActive || state.saveAsPending) return;
        const cfg = safeConfig();
        executeGridMenuCommand(body, cfg);
        if (typeof body.requestId === 'string' && body.requestId.length <= 128 && ['view.grid-table', 'view.grid-cards'].includes(body.command)) post('gridMenuCommandResult', '', { requestId: body.requestId });
        return;
      }
      if (body.type === 'chemicalSpaceSelectionChanged') {
        state.chemicalSpaceOpenToken += 1;
        const indexes = Array.isArray(body.sourceRecordIds)
          ? body.sourceRecordIds
            .slice(0, GRID_SELECTION_BRIDGE_LIMIT)
            .map(Number)
            .filter(index => Number.isSafeInteger(index) && index >= 0)
          : [];
        state.selected = new Set(indexes);
        state.chemicalSpaceFilterActive = body.filterToSelection === true && indexes.length > 0;
        state.selectionAnchorIndex = indexes.length ? indexes[indexes.length - 1] : null;
        const cfg = config();
        const refreshed = refresh(cfg);
        const token = state.dataToken;
        const focusIndex = body.focusSourceRecordId;
        if (Number.isSafeInteger(focusIndex) && indexes.includes(focusIndex)) {
          void Promise.resolve(refreshed).then(() => revealChemicalSpaceRow(focusIndex, cfg, token));
        }
        return;
      }
      if (body.type === 'gridSourceAtomSelection') {
        applySourceAtomSelection(body, config());
        return;
      }
      if (body.type === 'chemicalSpaceOpenMolecule') {
        if (state.closeTransitionActive || state.saveAsPending || !capabilities(config()).molstarOpen) return;
        const index = body.sourceRecordId;
        if (!Number.isSafeInteger(index) || index < 0) return;
        const token = state.dataToken;
        const openToken = ++state.chemicalSpaceOpenToken;
        const isCurrent = () => token === state.dataToken && openToken === state.chemicalSpaceOpenToken;
        void chemicalSpaceRow(index).then(row => {
          if (!row || !isCurrent()) return;
          return requestSingleMolstarDocument(row, config(), 'active-tab', {
            documentId: body.navigationDocumentId, isCurrent
          });
        }).catch(() => setStatus('[grid] Could not open the selected molecule.', 'error'));
        return;
      }
      if (body.type === 'chemicalSpaceRequestState') {
        state.menuStateSignature = '';
        notifyGridMenuState(config());
        if (state.lastChemicalSpaceVisibility) {
          post('chemicalSpaceVisibilityChanged', '', state.lastChemicalSpaceVisibility);
        }
        return;
      }
      if (body.type === 'chemicalSpaceVisibilitySubscription') {
        const subscriberId = String(body.subscriberId || '');
        if (!subscriberId) return;
        if (body.active === true) {
          if (state.chemicalSpaceVisibilitySubscribers.has(subscriberId)) return;
          state.chemicalSpaceVisibilitySubscribers.add(subscriberId);
          requestChemicalSpaceVisibility(config());
        } else {
          state.chemicalSpaceVisibilitySubscribers.delete(subscriberId);
          if (!state.chemicalSpaceVisibilitySubscribers.size) {
            state.chemicalSpaceVisibilityGeneration += 1;
            state.chemicalSpaceVisibilityScanning = false;
          }
        }
        return;
      }
      if (body.type === 'chemicalSpaceRequestRecords') {
        postChemicalSpaceRecords(body.requestId);
        return;
      }
      if (body.type === 'chemicalSpaceRequestColumns') {
        postChemicalSpaceColumns(body.requestId, { includeAllColumns: body.includeAllColumns === true });
        return;
      }
      if (body.type === 'chemicalSpaceRequestIndexState') {
        postChemicalSpaceIndexState(body.requestId);
        return;
      }
      if (body.type === 'chemicalSpaceRequestColumnValues') {
        postChemicalSpaceColumnValues(body.requestId, body.columnId);
        return;
      }
      if (body.type === 'chemicalSpaceRequestColumnText') {
        postChemicalSpaceColumnText(body.requestId, body.columnId);
        return;
      }
      if (body.type === 'collectionChartRequestData') {
        void postCollectionChartData(body, config());
        return;
      }
      if (body.type === 'chemicalSpaceHoverChanged') {
        // Number(null) is 0, so leaving the map used to read as "hover row 0"
        // and pinned the first molecule instead of clearing.
        const raw = body.sourceRecordId;
        const index = raw === null || raw === undefined || raw === '' ? Number.NaN : Number(raw);
        const normalizedIndex = Number.isSafeInteger(index) && index >= 0 ? index : null;
        applyExternalHoverHighlight(normalizedIndex);
        postGridRowHover(normalizedIndex, config());
        if (normalizedIndex === null) {
          state.chemicalSpaceHoverToken += 1;
          post('chemicalSpaceMoleculePreview', '', { sourceRecordId: null });
        } else {
          void postChemicalSpaceMoleculePreview(normalizedIndex, config());
        }
        return;
      }
      if (body.type === 'gridRecordsAppended') {
        if (!capabilities(config()).editing) return;
        const recordsAppended = Math.max(0, Number(body.recordsAppended || 0));
        state.hiddenRows.clear();
        state.deletedPropColumns.clear();
        state.selected.clear();
        state.chemicalSpaceFilterActive = false;
        state.undoStack = [];
        state.redoStack = [];
        state.svgCache.clear();
        state.xyzrenderCardCache.clear();
        state.totalRows += recordsAppended;
        state.recordsIndexed += recordsAppended;
        const previousTotalHint = Number(state.recordsTotalHint);
        state.recordsTotalHint = Number.isFinite(previousTotalHint)
          ? previousTotalHint + recordsAppended
          : state.totalRows;
        markGridDirty('appended molecules');
        setStatus(`[grid] Added ${recordsAppended.toLocaleString()} molecule${recordsAppended === 1 ? '' : 's'}.`);
        void refreshRemote(config());
        return;
      }
      if (body.type === 'gridAppendRecords') {
        void appendGridRecordsFromHost(body, config());
        return;
      }
      if (body.type === 'gridHideRows') {
        const removed = hideGridRowIndexes(
          Array.isArray(body.rowIndexes) ? body.rowIndexes : [],
          String(body.label || 'Delete Molecules')
        );
        refresh(config());
        setStatus(removed
          ? `[grid] Removed ${removed.toLocaleString()} molecule${removed === 1 ? '' : 's'}.`
          : '[grid] Nothing to remove.');
        return;
      }
      if (body.type === 'gridSetValueRange') {
        const columnId = String(body.columnId || '');
        const range = setGridColumnValueRange(columnId, body.min, body.max);
        if (range === false) return;
        refresh(config());
        const label = String(body.columnLabel || columnId);
        setStatus(range
          ? `[grid] ${label} is limited to ${formatValueRangeBound(range.min, 'no lower limit')} … ${formatValueRangeBound(range.max, 'no upper limit')}.`
          : `[grid] ${label} has no value range any more.`);
        return;
      }
      if (body.type === 'gridMergeRows') {
        void mergeGridEquivalentRows(body, config());
        return;
      }
      if (body.type === 'gridDeleteColumns') {
        const removed = deleteGridPropColumns(Array.isArray(body.columnKeys) ? body.columnKeys : []);
        refresh(config());
        setStatus(removed
          ? `[grid] Removed ${removed.toLocaleString()} column${removed === 1 ? '' : 's'}.`
          : '[grid] Nothing to remove.');
        return;
      }
      if (body.type === 'gridSplitRows') {
        void splitGridMultipleValueRows(body, config());
        return;
      }
      if (body.type === 'gridRequestTable') {
        void postGridTable(body, config());
        return;
      }
      if (body.type === 'gridRequestSelection') {
        post('gridSelection', '', {
          requestId: String(body.requestId || ''),
          indexes: [...state.selected].map(Number).filter(index => Number.isSafeInteger(index) && index >= 0)
            .slice(0, GRID_SELECTION_BRIDGE_LIMIT).sort((a, b) => a - b),
          truncated: state.selected.size > GRID_SELECTION_BRIDGE_LIMIT
        });
        return;
      }
      if (body.type === 'gridRowListCommand') {
        applyRowListCommand(body, config());
        return;
      }
      if (body.type === 'gridApplyRowEdits') {
        void applyGridRowEdits(body, config());
        return;
      }
      if (body.type === 'gridDescriptorControls') {
        applyDescriptorGridControls(body, config());
        return;
      }
      if (body.type === 'gridDescriptorResults') {
        applyDescriptorGridResults(body, config());
        return;
      }
      if (body.type === 'gridDescriptorFinished') {
        applyDescriptorGridRunFinished(body, config());
        return;
      }
      if (body.type === 'gridGenerate3DStarted') {
        setGridGenerate3DPending(true);
        setStatus('[grid] Generating 3D conformers.');
        return;
      }
      if (body.type === 'gridAlignmentStarted') {
        state.aligningPoses = true;
        refreshGridControls(config());
        setStatus('[grid] Aligning and scoring selected poses on Metal.');
        return;
      }
      if (body.type === 'gridAlignmentFinished') {
        state.aligningPoses = false;
        refreshGridControls(config());
        void refreshRemote(config());
        return;
      }
      if (body.type === 'gridAlignmentError') {
        state.aligningPoses = false;
        refreshGridControls(config());
        setStatus(body.error || '[grid] Pose alignment failed.', 'error', false);
        return;
      }
      if (body.type === 'gridSemiempiricalStarted') {
        state.evaluatingSemiempirical = true;
        refreshGridControls(config());
        setStatus('[grid] Calculating RM1 energies and atomic charges; execution provenance will identify Metal or CPU fallback.');
        return;
      }
      if (body.type === 'gridSemiempiricalFinished') {
        state.evaluatingSemiempirical = false;
        refreshGridControls(config());
        void refreshRemote(config());
        return;
      }
      if (body.type === 'gridSemiempiricalError') {
        state.evaluatingSemiempirical = false;
        refreshGridControls(config());
        setStatus(body.error || '[grid] RM1 evaluation failed.', 'error', false);
        return;
      }
      if (body.type === 'gridGenerate3DFinished') {
        setGridGenerate3DPending(false);
        if (body.gridApplied === true) void refreshRemote(config());
        return;
      }
      if (body.type === 'gridGenerate3DError') {
        setGridGenerate3DPending(false);
        setStatus(body.error || '[grid] 3D generation failed.', 'error', false);
        return;
      }
      if (body.type === 'gridClusterStarted') {
        setGridClusteringPending(true);
        setStatus('[grid] Preparing immutable clustering inputs.');
        return;
      }
      if (body.type === 'gridClusterProgress') {
        setGridClusteringPending(true);
        const completed = Number(body.completedRecords || 0);
        const total = Number(body.totalRecords || 0);
        if (body.phase === 'fingerprints' && total > 0) {
          setStatus(`[grid] Fingerprints ${completed.toLocaleString()} / ${total.toLocaleString()}.`);
        } else if (body.phase === 'similarity') {
          setStatus('[grid] Building blockwise Tanimoto neighbors and Butina clusters.');
        } else if (body.phase === 'publishing') {
          setStatus('[grid] Publishing verified cluster results.');
        }
        return;
      }
      if (body.type === 'gridClusterCancellationRequested') {
        setStatus('[grid] Cancelling clustering at the current durable stage boundary.');
        return;
      }
      if (body.type === 'gridClusterCancelled') {
        setGridClusteringPending(false);
        setStatus('[grid] Clustering cancelled.');
        return;
      }
      if (body.type === 'gridClusterCancellationError') {
        setStatus(body.error || '[grid] Clustering cancellation failed.', 'error');
        return;
      }
      if (body.type === 'gridClusterFinished') {
        setGridClusteringPending(false);
        const backend = body.backend === 'nativeMetal' ? 'Metal GPU' : 'reference CPU';
        const clusterCount = Number(body.clusterCount || 0);
        const failed = Number(body.failedRecords || 0);
        const warning = String(body.gridWarning || '').trim();
        setStatus(
          warning
            ? `[grid] Created ${clusterCount.toLocaleString()} clusters via ${backend}; Grid writeback warning: ${warning}`
            : `[grid] Created ${clusterCount.toLocaleString()} clusters via ${backend}${failed ? `; ${failed.toLocaleString()} fingerprint failures` : ''}.`,
          warning ? 'error' : 'info'
        );
        if (body.gridApplied === true) void refreshRemote(config());
        return;
      }
      if (body.type === 'gridClusterError') {
        setGridClusteringPending(false);
        setStatus(body.error || '[grid] Clustering failed.', 'error');
        return;
      }
      if (body.type === 'gridSimilaritySearchStarted') {
        setGridSimilaritySearchPending(true);
        setStatus('[grid] Scoring the verified fingerprint library against the selected query.');
        return;
      }
      if (body.type === 'gridSimilaritySearchFinished') {
        setGridSimilaritySearchPending(false);
        const backend = body.backend === 'nativeMetal' ? 'Metal GPU' : 'reference CPU';
        const displayed = Array.isArray(body.matches) ? body.matches.length : 0;
        const qualified = Number(body.qualifiedMatchCount || displayed);
        const library = Number(body.validRecordCount || body.libraryRecordCount || 0);
        const warning = String(body.gridWarning || '').trim();
        setStatus(
          warning
            ? `[grid] Found ${displayed.toLocaleString()} displayed matches via ${backend}; Grid writeback warning: ${warning}`
            : `[grid] Found ${displayed.toLocaleString()} displayed match${displayed === 1 ? '' : 'es'} via ${backend} from ${library.toLocaleString()} valid molecules${qualified > displayed ? `; ${qualified.toLocaleString()} passed the cutoff` : ''}.`,
          warning ? 'error' : 'info'
        );
        if (body.gridApplied === true) void refreshRemote(config());
        return;
      }
      if (body.type === 'gridSimilaritySearchError') {
        setGridSimilaritySearchPending(false);
        setStatus(body.error || '[grid] Similarity search failed.', 'error');
        return;
      }
      if (body.type === 'gridClusterRepresentativesExportStarted') {
        setGridClusterRepresentativeExportPending(true);
        setStatus('[grid] Preparing an immutable diverse-representative bundle.');
        return;
      }
      if (body.type === 'gridClusterRepresentativesExportFinished') {
        setGridClusterRepresentativeExportPending(false);
        const count = Number(body.representativeCount || 0);
        const bundlePath = String(body.bundlePath || '').trim();
        setStatus(
          `[grid] Exported ${count.toLocaleString()} diverse representative${count === 1 ? '' : 's'}${bundlePath ? ` to ${bundlePath}` : ''}.`,
          'info'
        );
        return;
      }
      if (body.type === 'gridClusterRepresentativesExportCancelled') {
        setGridClusterRepresentativeExportPending(false);
        setStatus('[grid] Diverse-representative export cancelled.');
        return;
      }
      if (body.type === 'gridClusterRepresentativesExportError') {
        setGridClusterRepresentativeExportPending(false);
        setStatus(body.error || '[grid] Diverse-representative export failed.', 'error');
        return;
      }
      if (body.type === 'poseReviewSelection') {
        selectPoseReviewRow(body.activePose, config());
        return;
      }
      if (body.type === 'gridSavedAs') {
        state.saveAsPending = false;
        if (body.sourceRevision === state.sourceRevision) markGridClean();
        setStatus(`[grid] Saved as ${body.name || 'collection file'}.`);
        updateChrome(config());
        return;
      }
      if (body.type === 'gridSaveAsCancelled') {
        state.saveAsPending = false;
        syncGridEditControls();
        updateChrome(config());
        return;
      }
      if (body.type === 'gridSaveAsError') {
        state.saveAsPending = false;
        syncGridEditControls();
        updateChrome(config());
        setStatus(body.error || '[grid] Save As failed.', 'error');
        return;
      }
      if (body.type === 'gridSaved') {
        if (!capabilities(config()).editing) return;
        if (body.sourceRevision === state.sourceRevision) markGridClean();
        else {
          state.dirty = true;
          state.dirtyReason = 'changes after save';
          notifyGridDirty(true);
          syncGridEditControls();
          // Historical clean flags refer to the disk state before this save.
          for (const entry of [...state.undoStack, ...state.redoStack]) {
            entry.snapshot.dirty = true;
          }
        }
        setStatus(`[grid] Saved ${body.name || 'collection file'}.`);
        updateChrome(config());
        return;
      }
      if (body.type === 'gridSaveError') {
        setStatus(body.error || '[grid] Save failed.', 'error');
        return;
      }
      if (body.type === 'gridApplyKetcherRow') {
        if (state.closeTransitionActive || state.saveAsPending) return;
        if (!capabilities(config()).editing) return;
        applyKetcherGridRow(body, config());
        return;
      }
      if (body.type === 'gridMoleculeExported') {
        setStatus(`[grid] Exported ${body.name || 'molecule file'}.`);
        return;
      }
      if (body.type === 'gridMoleculeExportError') {
        setStatus(body.error || '[grid] Export molecule failed.', 'error');
        return;
      }
      const requestId = String(body.requestId || '');
      if (!requestId || !state.hostRequests.has(requestId)) return;
      const pending = state.hostRequests.get(requestId);
      state.hostRequests.delete(requestId);
      try { clearTimeout(pending.timeoutId); } catch (_) {}
      if (body.type === 'gridPage' || body.type === 'xyzrenderCard') pending.resolve(body.result || {});
      else if (body.type === 'structureText') pending.resolve({ text: String(body.text || '') });
      else if (body.type === 'xyzrenderSheetItemRendered') pending.resolve(body);
      else pending.reject(new Error(body.error || 'Grid host request failed.'));
    });
  }

  // The molecule preview card acts on the row under the pointer, not on the
  // selection, so a command may name the row it means. Everything else about
  // the command - capability gate, record extraction, status text - stays the
  // same as when the menu drives it.
  function commandTargetRow(body) {
    const index = Number(body?.rowIndex);
    if (!Number.isSafeInteger(index) || index < 0) return null;
    const row = gridRowByIndex(index);
    return row && rowHasMolecule(row) ? row : null;
  }

  function executeGridMenuCommand(body, cfg = null) {
    const cfgValue = cfg || safeConfig();
    if (!cfgValue) return;
    const command = String(body?.command || '').trim();
    const caps = capabilities(cfgValue);
    const selectedStructureCount = selectedMolecularGridRowCount();
    const selectedComputeCount = caps.cluster ? state.selected.size : selectedStructureCount;
    switch (command) {
      case 'file.save':
        if (!caps.export) return;
        void saveGrid(cfgValue);
        return;
      case 'file.save-as':
        if (!caps.export) return;
        void saveGridAs(cfgValue);
        return;
      case 'file.export-smiles':
        if (!caps.export) return;
        void exportSmiles(cfgValue);
        return;
      case 'file.export-csv':
        if (!caps.export) return;
        void exportCSV(cfgValue);
        return;
      case 'edit.undo-grid':
        if (!caps.editing) return;
        undoLastGridEdit(cfgValue);
        return;
      case 'edit.redo-grid':
        if (!caps.editing) return;
        redoLastGridEdit(cfgValue);
        return;
      case 'edit.find': {
        const search = document.getElementById('search');
        if (search instanceof HTMLElement) search.focus();
        return;
      }
      case 'collection.copy-selected':
        if (!caps.selection || selectedGridRowCount() < 1) return;
        void copySelected();
        return;
      case 'collection.select-all':
        if (!caps.selection) return;
        selectAllRows(cfgValue);
        return;
      case 'collection.clear-selection':
        if (!caps.selection) return;
        clearSelection(cfgValue);
        return;
      case 'collection.record-view': {
        // Opens on the first selected row the view shows, or on its first row.
        const row = state.rows.find(candidate => state.selected.has(Number(candidate.index))) || state.rows[0];
        if (row) showMoleculeDetail(row, cfgValue);
        return;
      }
      case 'collection.delete-rows.selected': {
        if (!caps.editing || !caps.selection) return;
        const removed = hideGridRowIndexes([...state.selected], 'Delete Selected Molecules');
        refresh(cfgValue);
        setStatus(removed
          ? `[grid] Removed ${removed.toLocaleString()} selected molecule${removed === 1 ? '' : 's'}.`
          : '[grid] Nothing selected to remove.', removed ? undefined : 'error');
        return;
      }
      case 'collection.delete-rows.duplicates':
        if (!caps.editing) return;
        post('gridFindDuplicates', '[grid] Find duplicate molecules.', {
          documentId: cfgValue.documentId || null
        });
        setStatus('[grid] Looking for duplicate molecules.');
        return;
      case 'analyze.cluster':
        // The toolbar's Cluster button: selection first, filtered set otherwise.
        if (!capabilities(cfgValue).cluster) return;
        requestClustering(cfgValue);
        return;
      case 'analyze.diverse':
        if (!capabilities(cfgValue).cluster) return;
        requestClusterRepresentativeExport(cfgValue);
        return;
      case 'collection.calculate-descriptors':
        if (state.dirty) {
          setStatus('[grid] Save the collection before calculating descriptors for all molecules.', 'error');
          return;
        }
        post('calculateGridDescriptors', '[grid] Calculate descriptors for all molecules.', {
          documentId: cfgValue.documentId || null
        });
        setStatus('[grid] Calculating descriptors for all molecules.');
        return;
      case 'view.grid-cards':
        setGridViewMode('cards', cfgValue);
        return;
      case 'view.grid-table':
        setGridViewMode('table', cfgValue);
        return;
      case 'view.grid-properties':
        onShowGridProperties(cfgValue);
        return;
      case 'view.grid-renderer-rdkit':
        setCardRenderer('rdkit', cfgValue);
        return;
      case 'view.grid-renderer-xyzrender':
        setCardRenderer('xyzrender', cfgValue);
        return;
      case 'structure.open-in-molstar': {
        const targetRow = commandTargetRow(body);
        if (targetRow && caps.molstarOpen) {
          void requestSingleMolstarDocument(targetRow, cfgValue, 'new-tab');
          return;
        }
        if ((!caps.molstarOpen && !caps.rendererSwitch) || selectedStructureCount < 1 || selectedStructureCount > NATIVE_MOLSTAR_SELECTION_LIMIT) return;
        requestRendererSwitch('molstar', cfgValue);
        return;
      }
      case 'structure.edit-in-ketcher': {
        if (!caps.ketcherOpen) return;
        const targetRow = commandTargetRow(body);
        if (targetRow) {
          requestOpenInKetcher(targetRow, cfgValue);
          return;
        }
        if (selectedStructureCount < 1 || selectedStructureCount > NATIVE_KETCHER_SELECTION_LIMIT) return;
        const rows = selectedMolstarRows();
        if (rows.length === 1) requestOpenInKetcher(rows[0], cfgValue);
        else requestSelectedKetcherDocument(cfgValue);
        return;
      }
      case 'structure.generate-3d':
        if (!caps.selection || selectedComputeCount < 1 || selectedComputeCount > NATIVE_GENERATE_3D_SELECTION_LIMIT) return;
        requestSelected3DGeneration(cfgValue);
        return;
      case 'structure.calculate-properties':
      case 'structure.refine-geometry':
      case 'file.close-tab':
        return;
      default:
        if (command) console.warn('[grid] Unknown menu command:', command);
    }
  }

  function onShowGridProperties(cfg) {
    if (!cfg) return;
    state.showProperties = !state.showProperties;
    applyGridPreferences(cfg);
    void render(cfg);
  }

  function notifyGridMenuState(cfg) {
    if (cfg?.appViewer !== true) return;
    publishGridPresentation();
    const undoEntry = state.undoStack[state.undoStack.length - 1] || null;
    const redoEntry = state.redoStack[state.redoStack.length - 1] || null;
    const caps = capabilities(cfg);
    if (!caps.editing) return;
    const selectedStructureCount = selectedMolecularGridRowCount();
    const selectedComputeCount = caps.cluster ? state.selected.size : selectedStructureCount;
    const selectedSourceIndexes = state.selected.size <= GRID_SELECTION_BRIDGE_LIMIT
      ? [...state.selected].map(Number).filter(index => Number.isSafeInteger(index) && index >= 0)
      : [];
    const payload = {
      selectedCount: selectedGridRowCount(),
      selectedStructureCount,
      selectedSourceIndexes,
      selectionTruncated: state.selected.size > GRID_SELECTION_BRIDGE_LIMIT,
      dirty: state.dirty,
      canUndo: undoEntry !== null,
      canRedo: redoEntry !== null,
      undoLabel: undoEntry?.label || null,
      redoLabel: redoEntry?.label || null,
      editingText: state.editingText,
      viewMode: state.viewMode,
      showProperties: state.showProperties,
      cardRenderer: state.cardRenderer,
      hasMolecules: effectiveMolecularGrid(cfg),
      // The Reaction menu is only live for collections that hold reactions.
      hasReactions: gridHasReactionRows(),
      saveEnabled: caps.export && collectionIndexReady(),
      exportEnabled: caps.export,
      selectionEnabled: caps.selection,
      canOpenSelectedInMolstar: (caps.molstarOpen || caps.rendererSwitch) && selectedStructureCount > 0 && selectedStructureCount <= NATIVE_MOLSTAR_SELECTION_LIMIT,
      canOpenSelectedInKetcher: caps.ketcherOpen && selectedStructureCount > 0 && selectedStructureCount <= NATIVE_KETCHER_SELECTION_LIMIT,
      canGenerate3dForSelection: caps.selection && selectedComputeCount > 0 && selectedComputeCount <= NATIVE_GENERATE_3D_SELECTION_LIMIT,
      supportsXyzrender: supportsXyzrenderCards(cfg),
      generating3d: state.generating3d
    };
    const signature = JSON.stringify(payload);
    if (signature === state.menuStateSignature) return;
    state.menuStateSignature = signature;
    post('gridMenuStateChanged', '', payload);
  }

  function selectedMolecularGridRowCount() {
    if (!state.selected.size) return 0;
    const pool = state.remoteMode ? state.rows : state.all;
    return pool.reduce((count, row) => (
      state.selected.has(Number(row?.index)) && rowHasMolecule(row) ? count + 1 : count
    ), 0);
  }

  function selectedGridRowCount() {
    if (!state.selected.size) return 0;
    const pool = state.remoteMode ? state.rows : state.all;
    return pool.reduce((count, row) => (
      state.selected.has(Number(row?.index)) ? count + 1 : count
    ), 0);
  }

  function hostRequest(type, payload = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const cfg = config();
      const requestId = `grid-${++state.requestSeq}`;
      const timeoutId = window.setTimeout(() => {
        state.hostRequests.delete(requestId);
        reject(new Error('Grid host request timed out.'));
      }, timeoutMs);
      state.hostRequests.set(requestId, { resolve, reject, timeoutId });
      post(type, `[grid] ${type}`, {
        requestId,
        documentId: cfg.documentId,
        ...payload
      });
    });
  }

  function applyGridPageState(result) {
    state.totalRows = Number(result.totalRows || 0);
    state.recordsIndexed = Number(result.recordsIndexed || state.totalRows || 0);
    state.recordsTotalHint = result.recordsTotalHint == null ? null : Number(result.recordsTotalHint || 0);
    state.bytesIndexed = Number(result.bytesIndexed || 0);
    state.bytesTotal = Number(result.bytesTotal || 0);
    state.indexReady = result.indexReady !== false;
    state.indexError = result.indexError == null ? null : String(result.indexError);
    state.indexStateKnown = true;
    state.indexing = result.indexing === true || !state.indexReady;
    state.remoteDescriptorIds = Array.isArray(result.descriptorIds) ? result.descriptorIds.map(String) : [];
    state.remoteAnalysisColumns = Array.isArray(result.analysisColumns)
      ? result.analysisColumns.filter(column => column && typeof column === 'object')
      : [];
  }

  function applyInitialGridIndexState(cfg) {
    if (!state.remoteMode) {
      state.indexStateKnown = true;
      state.indexReady = true;
      state.indexError = null;
      state.indexing = false;
      state.bytesIndexed = 0;
      state.bytesTotal = 0;
      return;
    }
    state.indexStateKnown = typeof cfg.indexReady === 'boolean';
    state.indexReady = cfg.indexReady === true;
    state.indexError = null;
    state.indexing = !state.indexStateKnown || cfg.indexing === true || !state.indexReady;
    state.recordsIndexed = Number(cfg.recordsIndexed || 0);
    state.bytesIndexed = 0;
    state.bytesTotal = Number(cfg.byteCount || 0);
    state.recordsTotalHint = state.indexReady && Number.isFinite(Number(cfg.recordsTotal))
      ? Number(cfg.recordsTotal)
      : null;
  }

  function scheduleIndexPoll(cfg) {
    if (!state.remoteMode || !state.indexing || state.indexPollTimer) return;
    state.indexPollTimer = window.setTimeout(() => {
      state.indexPollTimer = null;
      if (state.indexing) void pollIndexProgress(cfg);
    }, 500);
  }

  // While the backend indexes, the grid only needs the counters: how many records
  // exist so far and whether indexing finished. This used to call loadMoreRemote,
  // which appended every row indexed so far and re-armed itself, so an unattended
  // window pulled the entire collection — 400k rows with their molblocks — into
  // memory without anyone scrolling. Rows are now fetched on demand only.
  async function pollIndexProgress(cfg) {
    if (!state.remoteMode) return;
    const token = state.token;
    try {
      const result = await hostRequest('gridFetchPage', gridFetchPayload({
        query: state.query || '',
        sort: state.sort || 'index',
        offset: 0,
        limit: 1
      }));
      if (token !== state.token) return;
      const wasIndexing = state.indexing;
      applyGridPageState(result);
      updateChrome(cfg);
      if (state.indexError) {
        setStatus(`[grid] Indexing failed: ${state.indexError}`, 'error');
      } else if (state.indexing) {
        scheduleIndexPoll(cfg);
      } else if (wasIndexing) {
        // The collection is complete now; top up only if the viewport wants more.
        maybeLoadMore(cfg);
      }
    } catch (error) {
      setStatus(error?.message || String(error), 'error');
    }
  }

  // Emscripten's factory promise never settles when init aborts (for example
  // after being fed non-wasm bytes), which used to leave the grid stuck on
  // "Loading RDKit.js..." forever and every structure action silently dead.
  // The single-flight promise keeps concurrent callers on one init, and the
  // timeout turns a hung init into an error the status line can show.
  const RDKIT_INIT_TIMEOUT_MS = 25000;

  // initRDKitOnce announces the start of the load, so this is the only place
  // that can honestly announce its end. Leaving that to the callers left the
  // grid reading "Loading RDKit.js..." indefinitely in two ways: nobody wrote
  // anything after a successful load, and the callers that swallow a rejection
  // (Molstar hand-off, chemical-space hover) re-entered a fresh attempt that
  // overwrote an already-reported error with the loading line again. Owning
  // both outcomes here means every load ends on a message, never on a promise.
  async function initRDKit() {
    if (state.rdkit) return state.rdkit;
    if (state.rdkitInitPromise) return state.rdkitInitPromise;
    state.rdkitInitPromise = initRDKitOnce();
    try {
      state.rdkit = await state.rdkitInitPromise;
      state.rdkitError = '';
      setStatus('[grid] RDKit.js is ready.');
      return state.rdkit;
    } catch (error) {
      state.rdkitError = error?.message || String(error);
      setStatus(`RDKit renderer unavailable: ${state.rdkitError}`, 'error');
      throw error;
    } finally {
      state.rdkitInitPromise = null;
    }
  }

  async function initRDKitOnce() {
    if (typeof window.initRDKitModule !== 'function') {
      throw new Error('RDKit_minimal.js is missing. Run bun run vendor:rdkit and rebuild.');
    }
    setStatus('[grid] Loading RDKit.js...');
    const cfg = config();
    const wasmPaths = rdkitWasmCandidates(cfg);
    let wasmPath = wasmPaths[0] || '../assets/rdkit/RDKit_minimal.wasm';
    const options = { locateFile: () => wasmPath };
    if (window.BuretteRDKitWasmBase64) {
      options.wasmBinary = base64ToBytes(window.BuretteRDKitWasmBase64);
      window.BuretteRDKitWasmBase64 = '';
    } else if (wasmPaths.length) {
      const loaded = await loadFirstWasmBinary(wasmPaths);
      wasmPath = loaded.path;
      options.locateFile = () => wasmPath;
      options.wasmBinary = loaded.bytes;
    }
    let timeoutId = 0;
    try {
      return await Promise.race([
        window.initRDKitModule(options),
        new Promise((_, reject) => {
          timeoutId = window.setTimeout(
            () => reject(new Error('RDKit initialization timed out.')),
            RDKIT_INIT_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  function rdkitWasmCandidates(cfg) {
    const paths = [];
    const push = value => {
      const path = String(value || '').trim();
      if (path && !paths.includes(path)) paths.push(path);
    };
    push(cfg.rdkitWasmPath);
    push(rdkitWasmAssetURLFromLocation());
    try {
      push(new URL('../assets/rdkit/RDKit_minimal.wasm', window.location.href).href);
    } catch (_) {}
    push('../assets/rdkit/RDKit_minimal.wasm');
    return paths;
  }

  function rdkitWasmAssetURLFromLocation() {
    const prefix = 'asset://localhost/';
    const href = String(window.location.href || '');
    if (!href.startsWith(prefix)) return '';
    const encodedPath = href.slice(prefix.length).split(/[?#]/u)[0];
    let filePath = '';
    try {
      filePath = decodeURIComponent(encodedPath);
    } catch (_) {
      return '';
    }
    const assetPath = filePath.replace(/\/viewer\/[^/]+\/index\.html$/u, '/viewer/assets/rdkit/RDKit_minimal.wasm');
    if (assetPath === filePath) return '';
    return `${prefix}${encodeURIComponent(assetPath)}`;
  }

  async function loadFirstWasmBinary(paths) {
    let lastError = null;
    for (const path of paths) {
      try {
        return { path, bytes: await loadWasmBinary(path) };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error('Failed to load RDKit wasm.');
  }

  async function loadWasmBinary(path) {
    let response;
    try {
      response = await fetch(String(path));
    } catch (error) {
      try {
        return await loadWasmBinaryViaXHR(path);
      } catch (xhrError) {
        const message = xhrError && xhrError.message ? xhrError.message : String(error);
        throw new Error(`Failed to fetch RDKit wasm from ${path}: ${message}`);
      }
    }
    if (!response.ok) {
      throw new Error(`Failed to load RDKit wasm from ${path}: ${response.status} ${response.statusText}`.trim());
    }
    return assertWasmBytes(new Uint8Array(await response.arrayBuffer()), path);
  }

  // A dev server that is still warming up can answer a wasm URL with its SPA
  // fallback page (HTML, status 200). Feeding those bytes to emscripten aborts
  // the runtime with a promise that never settles, so reject anything without
  // the `\0asm` magic before it reaches the factory.
  function assertWasmBytes(bytes, path) {
    if (bytes.length < 4 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
      throw new Error(`Response from ${path} is not WebAssembly (${bytes.length} bytes).`);
    }
    return bytes;
  }

  function loadWasmBinaryViaXHR(path) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('GET', String(path), true);
      request.responseType = 'arraybuffer';
      request.onload = () => {
        if ((request.status >= 200 && request.status < 300) || (request.status === 0 && request.response)) {
          try {
            resolve(assertWasmBytes(new Uint8Array(request.response), path));
          } catch (error) {
            reject(error);
          }
          return;
        }
        reject(new Error(`${request.status} ${request.statusText}`.trim()));
      };
      request.onerror = () => reject(new Error('XHR load failed'));
      request.send();
    });
  }

  function base64ToBytes(value) {
    const binary = atob(String(value || ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function loadBatchSize(cfg) {
    const value = Number(cfg.pageSize || 720);
    return Number.isFinite(value) ? Math.max(12, Math.min(1000, Math.floor(value))) : 720;
  }

  function storedOptionalInteger(key, min, max) {
    try {
      const value = window.localStorage?.getItem(key);
      if (value == null || value === 'auto') return null;
      return clampInteger(value, min, max, DEFAULT_CARD_MIN);
    } catch (_) {
      return null;
    }
  }

  function storedCardRenderer() {
    try {
      return window.localStorage?.getItem(CARD_RENDERER_STORAGE_KEY) === 'xyzrender' ? 'xyzrender' : 'rdkit';
    } catch (_) {
      return 'rdkit';
    }
  }

  function storedGridViewMode() {
    try {
      return window.localStorage?.getItem(GRID_VIEW_MODE_STORAGE_KEY) === 'table' ? 'table' : 'cards';
    } catch (_) {
      return 'cards';
    }
  }

  function storedChoice(key, choices, fallback) {
    try {
      const value = window.localStorage?.getItem(key);
      return choices.includes(value) ? value : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function storedStringSet(key) {
    try {
      const raw = window.localStorage?.getItem(key);
      const values = JSON.parse(raw || '[]');
      return new Set(Array.isArray(values) ? values.map(value => String(value || '')).filter(Boolean) : []);
    } catch (_) {
      return new Set();
    }
  }

  function hasStoredItem(key) {
    try {
      return window.localStorage?.getItem(key) !== null;
    } catch (_) {
      return false;
    }
  }

  function storeStringSet(key, values) {
    try {
      window.localStorage?.setItem(key, JSON.stringify([...values].sort()));
    } catch (_) {}
  }

  function storedColumnWidths(key) {
    try {
      const parsed = JSON.parse(window.localStorage?.getItem(key) || '{}');
      const widths = new Map();
      for (const [id, value] of Object.entries(parsed && typeof parsed === 'object' ? parsed : {})) {
        const width = Number(value);
        if (id && Number.isFinite(width)) widths.set(id, clampTableColumnWidth(width));
      }
      return widths;
    } catch (_) {
      return new Map();
    }
  }

  function storeColumnWidths(key, widths) {
    try {
      window.localStorage?.setItem(key, JSON.stringify(Object.fromEntries(widths)));
    } catch (_) {}
  }

  function clampTableColumnWidth(width) {
    return Math.min(TABLE_COLUMN_MAX_WIDTH, Math.max(TABLE_COLUMN_MIN_WIDTH, Math.round(width)));
  }

  function supportsXyzrenderCards(cfg) {
    return cfg?.appViewer === true && (
      cfg?.gridDataMode === 'bridge'
      || (typeof cfg?.xyzrenderEndpoint === 'string' && cfg.xyzrenderEndpoint.trim().length > 0)
    );
  }

  function normalizeCardRenderer(cfg) {
    if (!effectiveMolecularGrid(cfg)) {
      state.cardRenderer = 'rdkit';
      return;
    }
    if (state.cardRenderer !== 'xyzrender' || supportsXyzrenderCards(cfg)) return;
    state.cardRenderer = 'rdkit';
    store(CARD_RENDERER_STORAGE_KEY, 'rdkit');
  }

  function normalizeGridViewMode(cfg) {
    if (effectiveMolecularGrid(cfg)) return;
    state.viewMode = 'table';
  }

  function storedBoolean(key, fallback) {
    try {
      const value = window.localStorage?.getItem(key);
      if (value === 'true') return true;
      if (value === 'false') return false;
      return fallback;
    } catch (_) {
      return fallback;
    }
  }

  function storedClusterCutoff() {
    try {
      const value = Number(window.localStorage?.getItem(CLUSTER_CUTOFF_STORAGE_KEY));
      return [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9].includes(value) ? value : 0.7;
    } catch (_) {
      return 0.7;
    }
  }

  function setClusterCutoff(value) {
    const cutoff = Number(value);
    if (![0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9].includes(cutoff)) return;
    state.clusterCutoff = cutoff;
    store(CLUSTER_CUTOFF_STORAGE_KEY, cutoff);
    syncGridClusterControls();
  }

  function clampInteger(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
  }

  function store(key, value) {
    try { window.localStorage?.setItem(key, String(value)); } catch (_) {}
  }

  function removeStored(key) {
    try { window.localStorage?.removeItem(key); } catch (_) {}
  }

  // App Settings own the starting view, card drawing, card size and hydrogens
  // (cfg.viewerDefaults). A toolbar change still persists, but only against the
  // app default it was made under: once Settings change that default, the old
  // override is dropped so every grid follows the new setting.
  const GRID_APP_DEFAULTS = {
    gridViewMode: { key: GRID_VIEW_MODE_STORAGE_KEY, normalize: value => (value === 'table' ? 'table' : 'cards') },
    gridCardRenderer: { key: CARD_RENDERER_STORAGE_KEY, normalize: value => (value === 'xyzrender' ? 'xyzrender' : 'rdkit') },
    gridCardSize: {
      key: CARD_MIN_STORAGE_KEY,
      normalize: value => (Number(value) > 0 ? clampInteger(value, MIN_CARD_MIN, MAX_CARD_MIN, DEFAULT_CARD_MIN) : null)
    },
    hydrogenDisplay: { key: HYDROGEN_DISPLAY_STORAGE_KEY, normalize: value => (HYDROGEN_DISPLAY_MODES.includes(value) ? value : 'none') }
  };
  const GRID_APP_DEFAULT_MESSAGES = {
    setGridViewModeDefault: 'gridViewMode',
    setGridCardRendererDefault: 'gridCardRenderer',
    setGridCardSizeDefault: 'gridCardSize',
    setGridHydrogenDisplayDefault: 'hydrogenDisplay'
  };

  // Returns true when no toolbar override survives, so the app default applies.
  function adoptGridAppDefault(key, value) {
    const stampKey = `${key}.appDefault`;
    const stamp = value == null ? 'auto' : String(value);
    try {
      const previous = window.localStorage?.getItem(stampKey);
      // The first stamp keeps an override made before Settings owned the default.
      if (previous != null && previous !== stamp) window.localStorage?.removeItem(key);
      if (previous !== stamp) window.localStorage?.setItem(stampKey, stamp);
      return window.localStorage?.getItem(key) == null;
    } catch (_) {
      return true;
    }
  }

  function applyGridAppDefaults(cfg) {
    const defaults = cfg?.viewerDefaults;
    if (!defaults || typeof defaults !== 'object') return;
    const fields = { gridViewMode: 'viewMode', gridCardRenderer: 'cardRenderer', gridCardSize: 'cardMin', hydrogenDisplay: 'hydrogenDisplay' };
    for (const [name, { key, normalize }] of Object.entries(GRID_APP_DEFAULTS)) {
      const value = normalize(defaults[name]);
      if (adoptGridAppDefault(key, value)) state[fields[name]] = value;
    }
  }

  // Settings changed while this grid is open: adopt the new default in place.
  function setGridAppDefault(name, rawValue) {
    const cfg = safeConfig();
    const entry = GRID_APP_DEFAULTS[name];
    if (!cfg || !entry) return;
    const value = entry.normalize(rawValue);
    cfg.viewerDefaults = { ...(cfg.viewerDefaults || {}), [name]: rawValue };
    adoptGridAppDefault(entry.key, value);
    if (name === 'gridViewMode') {
      setGridViewMode(value, cfg);
      normalizeGridViewMode(cfg);
    } else if (name === 'gridCardRenderer') {
      setCardRenderer(value, cfg);
    } else if (name === 'hydrogenDisplay') {
      setHydrogenDisplay(value, cfg);
    } else if (state.cardMin !== value) {
      state.cardMin = value;
      applyGridPreferences(cfg);
    }
    // The setters persist their value; drop it again so it stays the default.
    removeStored(entry.key);
  }

  function applyTheme(cfg) {
    const theme = resolveTheme(cfg.theme);
    const canvasBackground = resolveCanvasBackground(theme, cfg.canvasBackground);
    const transparent = cfg.transparentBackground === true || canvasBackground === 'transparent';
    document.documentElement.dataset.buretTheme = theme;
    document.body.dataset.buretTheme = theme;
    document.body.classList.toggle('buret-theme-light', theme === 'light');
    document.body.classList.toggle('buret-theme-dark', theme !== 'light');
    document.body.classList.toggle('burette-transparent-background', transparent);
    document.body.classList.toggle('burette-opaque-background', !transparent);
    applyThemeTokens(cfg, theme);
    const themed = window.BuretteGridUI.themeColors(cfg.themeTokens?.[theme], theme).background;
    const background = normalizeCanvasBackground(cfg.canvasBackground) === 'auto' ? themed : canvasBackgroundCSS(canvasBackground);
    document.documentElement.style.backgroundColor = background;
    document.documentElement.style.setProperty('--buret-grid-canvas-background', background);
    window.dispatchEvent(new Event('burette-grid-theme-changed'));
  }

  function applyThemeTokens(cfg, theme) {
    const tokens = cfg.themeTokens && cfg.themeTokens[theme];
    if (!tokens || typeof tokens !== 'object') return;
    // Resolve legacy and missing colors the way the Codex surfaces do.
    const { accent, background, foreground } = window.BuretteGridUI.themeColors(tokens, theme);
    const uiFont = typeof tokens.uiFont === 'string' ? tokens.uiFont : '';
    const opacity = 1 - (clampThemeNumber(tokens.translucent, theme === 'light' ? 10 : 20) / 100) * 0.95;
    const contrast = 0.2 + (clampThemeNumber(tokens.contrast, theme === 'light' ? 20 : 16) / 100) * 0.8;
    const root = document.documentElement;
    root.style.setProperty('--buret-accent', accent);
    root.style.setProperty('--buret-bg', `color-mix(in srgb, ${background} ${Math.round(opacity * 100)}%, transparent)`);
    root.style.setProperty('--buret-surface', `color-mix(in srgb, ${foreground} ${Math.round(contrast * 16)}%, transparent)`);
    root.style.setProperty('--buret-surface-raised', `color-mix(in srgb, ${foreground} ${Math.round(contrast * 28)}%, transparent)`);
    root.style.setProperty('--buret-input', `color-mix(in srgb, ${foreground} ${Math.round(contrast * 22)}%, transparent)`);
    root.style.setProperty('--buret-border', `color-mix(in srgb, ${foreground} ${Math.round(contrast * 18)}%, transparent)`);
    root.style.setProperty('--buret-border-strong', `color-mix(in srgb, ${foreground} ${Math.round(contrast * 30)}%, transparent)`);
    root.style.setProperty('--buret-text', `color-mix(in srgb, ${foreground} 94%, transparent)`);
    root.style.setProperty('--buret-muted', `color-mix(in srgb, ${foreground} 62%, transparent)`);
    root.style.setProperty('--buret-faint', `color-mix(in srgb, ${foreground} 38%, transparent)`);
    if (uiFont) document.body.style.fontFamily = uiFont;
  }

  function clampThemeNumber(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(Math.max(number, 0), 100);
  }

  function resolveTheme(value) {
    if (value === 'light' || value === 'dark') return value;
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (_) {
      return 'dark';
    }
  }

  function normalizeCanvasBackground(value) {
    return ['auto', 'black', 'graphite', 'white', 'transparent'].includes(value) ? value : 'auto';
  }

  function resolveCanvasBackground(theme, value) {
    const background = normalizeCanvasBackground(value);
    if (background === 'auto') return theme === 'light' ? 'white' : 'graphite';
    return background;
  }

  function canvasBackgroundCSS(background) {
    if (background === 'white') return '#ffffff';
    if (background === 'graphite') return '#111111';
    if (background === 'transparent') return 'transparent';
    return '#000000';
  }

  function installThemeListener(cfg) {
    if (!window.matchMedia) return;
    try {
      const media = window.matchMedia('(prefers-color-scheme: light)');
      // Always installed: the host can switch a fixed theme back to Auto later.
      const update = () => {
        if (cfg.theme !== 'light' && cfg.theme !== 'dark') applyTheme(cfg);
      };
      if (typeof media.addEventListener === 'function') media.addEventListener('change', update);
      else if (typeof media.addListener === 'function') media.addListener(update);
    } catch (_) {}
  }

  function buildUI(cfg) {
    const caps = capabilities(cfg);
    root.innerHTML = `
      <section class="buret-grid-shell">
        <div id="grid-controls"></div>
        <nav class="buret-grid-rail" data-buret-grid-rail aria-label="${effectiveMolecularGrid(cfg) ? 'Molecule navigation' : 'Row navigation'}">
          <div class="buret-grid-rail-ticks" data-buret-grid-rail-ticks></div>
          <div class="buret-grid-rail-popover" data-buret-grid-rail-popover hidden>
            <div class="buret-grid-rail-popover-name" data-buret-grid-rail-popover-name></div>
            <div class="buret-grid-rail-popover-index" data-buret-grid-rail-popover-index></div>
          </div>
        </nav>
        <main id="grid" class="buret-grid"></main>
        <div id="load-sentinel" class="buret-load-sentinel" aria-hidden="true"></div>
        <footer id="footer" class="buret-grid-footer"></footer>
      </section>`;
    mountGridControls(cfg, caps);
    if (root.dataset.contextMenuBound !== '1') {
      root.addEventListener('contextmenu', handleGridShellContextMenu);
      root.dataset.contextMenuBound = '1';
    }
    initRdkitCoordinatesControl();
    if (state.selectionKeydownHandler) {
      document.removeEventListener('keydown', state.selectionKeydownHandler);
    }
    state.selectionKeydownHandler = event => handleGridSelectionKeydown(event, cfg);
    document.addEventListener('keydown', state.selectionKeydownHandler);
    applyGridPreferences(cfg);
    initGridRail(cfg);
    initInfiniteLoading(cfg);
  }

  function mountGridControls(cfg, caps) {
    const host = document.getElementById('grid-controls');
    if (!host || !window.BuretteGridUI || typeof window.BuretteGridUI.mountGridControls !== 'function') {
      throw new Error('BuretteGridUI is missing. Ensure grid-ui.js loads before grid-viewer.js.');
    }
    window.BuretteGridUI.mountGridControls(host, {
      format: ['csv', 'dwar', 'sdf', 'smiles', 'tsv'].includes(cfg.format) ? cfg.format : 'smiles',
      label: cfg.label || 'Molecule collection',
      exportEnabled: caps.export,
      selectionEnabled: caps.selection,
      substructureSearch: caps.substructureSearch,
      exportScopeLabel: exportScopeLabel(),
      exportPending: Boolean(state.searchTimer || state.remoteLoading || !collectionIndexReady()),
      supportsXyzrenderCards: supportsXyzrenderCards(cfg),
      viewMode: state.viewMode,
      cardRenderer: state.cardRenderer,
      xyzrenderPreset: currentXyzrenderPreset(cfg),
      xyzrenderPresetOptions: xyzrenderPresetOptions(cfg),
      hydrogenDisplay: state.hydrogenDisplay,
      ketcherOpen: caps.ketcherOpen,
      molstarOpen: caps.molstarOpen,
      ...gridSelectionState(),
      rendererSwitch: caps.rendererSwitch,
      generating3d: state.generating3d,
      conformerVariant: state.conformerVariant,
      mmffVariant: state.mmffVariant,
      aligningPoses: state.aligningPoses,
      evaluatingSemiempirical: state.evaluatingSemiempirical,
      semiempiricalEnabled: caps.cluster,
      semiempiricalMethod: state.semiempiricalMethod,
      clusterEnabled: caps.cluster,
      clustering: state.clustering,
      findingSimilar: state.findingSimilar,
      exportingClusterRepresentatives: state.exportingClusterRepresentatives,
      clusterRepresentativesAvailable: Boolean(latestRepresentativeAnalysisColumn()),
      similarityQuerySelected: state.selected.size === 1,
      clusterCutoff: state.clusterCutoff,
      selectedInput3d: selectedRowsHaveInput3dCoordinates(),
      ...gridEditState(),
      sortOptions: propertyOptionList(cfg),
      searchQuery: state.query,
      onSearchInput(value) {
        scheduleSearch(value || '', cfg);
      },
      onSortChange(value) {
        state.sort = value || 'index';
        state.descriptorSort = null;
        refresh(cfg);
      },
      onShowProperties() {
        state.showProperties = !state.showProperties;
        if (!state.showProperties) closeCardPropertyPanel(cfg, { rerender: false });
        applyGridPreferences(cfg);
      },
      onSelectAll() { selectAllRows(cfg); },
      onClearSelection() { clearSelection(cfg); },
      onCluster() { requestClustering(cfg); },
      onFindSimilar() { requestSimilaritySearch(cfg); },
      onExportClusterRepresentatives() { requestClusterRepresentativeExport(cfg); },
      onClusterCutoffChange(value) { setClusterCutoff(value); },
      onCopySelected() { copySelected(); },
      onSaveGrid() { saveGrid(cfg); },
      onSaveGridAs() { saveGridAs(cfg); },
      onUndoGridEdit() { undoLastGridEdit(cfg); },
      onExportSmiles() { exportSmiles(cfg); },
      onExportCSV() { exportCSV(cfg); },
      onViewModeChange(value) {
        setGridViewMode(value, cfg);
        requestContextualGuide('grid', document.querySelector('[aria-label="Grid view mode"]'), cfg);
      },
      onToggleTableColumns() { toggleTableColumnPanel(cfg); },
      onToggleCardProperties() { toggleCardPropertyPanel(cfg); },
      onToggleTableFilters() { toggleTableFilters(cfg); },
      onSetCardRenderer(value) { setCardRenderer(value, cfg); },
      onXyzrenderPresetChange(value) { setXyzrenderPreset(value, cfg); },
      onHydrogenDisplayChange(value) { setHydrogenDisplay(value, cfg); },
      onOpenKetcher() { requestSelectedKetcherDocument(cfg); },
      onAlignSelectedPoses() { requestSelectedPoseAlignment(cfg); },
      onEvaluateSemiempirical() { requestSelectedSemiempiricalEvaluation(cfg); },
      onSemiempiricalMethodChange(value) {
        state.semiempiricalMethod = SEMIEMPIRICAL_METHODS.includes(value) ? value : 'RM1';
        store(SEMIEMPIRICAL_METHOD_STORAGE_KEY, state.semiempiricalMethod);
        refreshGridControls(cfg);
      },
      onGenerate3D() { requestSelected3DGeneration(cfg); },
      onOptimizeGeometry() { requestSelectedGeometryOptimization(cfg); },
      onConformerVariantChange(value) {
        state.conformerVariant = CONFORMER_VARIANTS.includes(value) ? value : 'ETKDGv3';
        store(CONFORMER_VARIANT_STORAGE_KEY, state.conformerVariant);
        refreshGridControls(cfg);
      },
      onMmffVariantChange(value) {
        state.mmffVariant = MMFF_VARIANTS.includes(value) ? value : 'MMFF94s';
        store(MMFF_VARIANT_STORAGE_KEY, state.mmffVariant);
        refreshGridControls(cfg);
      },
      onCalculateSelectedDescriptors() { requestSelectedDescriptorCalculation(cfg); },
      onRendererSwitch(value) { requestRendererSwitch(value, cfg); },
      onRdkitUseInputCoordsChange(checked) {
        if (state.cardRenderer === 'xyzrender') {
          state.xyzrenderUse3DCoords = checked === true;
          store(XYZRENDER_USE_3D_COORDS_STORAGE_KEY, String(state.xyzrenderUse3DCoords));
          resetXyzrenderCardObserver();
          resetCardRenderQueues();
          render(cfg);
          repostInspectorRow(cfg);
          return;
        }
        state.rdkitUseInputCoords = checked === true;
        store(RDKIT_USE_INPUT_COORDS_STORAGE_KEY, state.rdkitUseInputCoords ? 'true' : 'false');
        state.svgCache.clear();
        render(cfg);
        post('chemicalSpaceMoleculePreviewsStale', '', {});
      }
    });
    const sortControl = document.getElementById('sort');
    if (sortControl) {
      const currentSort = tableActiveSort();
      const value = state.descriptorSort ? `descriptor:${state.descriptorSort.id}` : state.sort;
      if (![...sortControl.options].some(option => option.value === value)) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = `${tableColumnCatalog().find(column => column.id === currentSort?.columnId)?.label || value} ${currentSort?.direction === 'desc' ? '↓' : '↑'}`;
        sortControl.append(option);
      }
      sortControl.value = value;
    }
    bindGridEditControlHandlers(cfg);
    applyGridToolbarInset();
    updateGridToolbarCondensed();
  }

  function refreshGridControls(cfg) {
    const currentCfg = cfg || config();
    mountGridControls(currentCfg, capabilities(currentCfg));
  }

  function bindGridEditControlHandlers(cfg) {
    const bindings = [
      ['save-grid', () => saveGrid(cfg)],
      ['undo-grid-edit', () => undoLastGridEdit(cfg)]
    ];
    bindings.forEach(([id, handler]) => {
      const button = document.getElementById(id);
      if (!button || button.dataset.buretGridEditBound === '1') return;
      button.dataset.buretGridEditBound = '1';
      button.addEventListener('click', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        handler();
      }, true);
    });
  }

  function applyGridPreferences(cfg) {
    const currentCfg = cfg || config();
    document.body.classList.add('buret-grid-size-compact');
    document.body.classList.toggle('buret-hide-properties', !state.showProperties);
    if (state.cardMin == null) {
      document.body.classList.remove('buret-grid-manual-size');
      document.documentElement.style.removeProperty('--buret-card-effective-min');
      document.documentElement.style.removeProperty('--buret-card-min');
    } else {
      document.body.classList.add('buret-grid-manual-size');
      document.documentElement.style.setProperty('--buret-card-effective-min', `${state.cardMin}px`);
      document.documentElement.style.setProperty('--buret-card-min', `${state.cardMin}px`);
    }
    const propertiesToggle = document.getElementById('show-properties');
    if (propertiesToggle) {
      propertiesToggle.hidden = state.viewMode !== 'cards';
      propertiesToggle.classList.toggle('active', state.showProperties);
      propertiesToggle.setAttribute('aria-pressed', state.showProperties ? 'true' : 'false');
    }
    syncCardRendererSwitch();
    syncGridViewModeSwitch();
    syncTableColumnsButton();
    syncCardPropertiesButton();
    syncCardPropertyPanel(currentCfg);
    syncTableFiltersButtons();
    syncXyzrenderPresetControl(currentCfg);
    syncRdkitCoordinatesControl();
    syncGridEditControls();
    syncGridGenerate3DControls();
    notifyGridMenuState(currentCfg);
  }

  function gridEditState() {
    const cfg = safeConfig();
    const editing = cfg ? capabilities(cfg).editing : !state.hostReadOnly;
    const saveReady = collectionIndexReady();
    const readOnlyTitle = 'This embedded collection preview is read-only';
    return {
      saveEnabled: editing && state.dirty && saveReady,
      saveAsEnabled: editing && saveReady,
      undoEnabled: editing && state.undoStack.length > 0,
      saveTitle: !editing
        ? readOnlyTitle
        : !saveReady ? 'Wait for collection indexing to finish before saving'
        : state.dirty ? 'Overwrite the source collection file' : 'No unsaved changes',
      saveAsTitle: !editing
        ? readOnlyTitle
        : saveReady ? 'Save this collection as a new file' : 'Wait for collection indexing to finish before saving',
      undoTitle: !editing
        ? readOnlyTitle
        : state.undoStack.length ? 'Undo the last collection edit' : 'Nothing to undo'
    };
  }

  // React owns selection controls together, so re-rendering the toolbar cannot
  // restore a stale hidden/disabled attribute after the runtime updates it.
  function gridSelectionState() {
    const indexes = selectableRowIndexes();
    return {
      selectedCount: state.selected.size,
      selectableCount: indexes.length,
      allVisibleSelected: indexes.length > 0 && indexes.every(index => state.selected.has(index)),
      ketcherPending: Date.now() < state.ketcherOpenPendingUntil
    };
  }

  function syncGridEditControls() {
    const edit = gridEditState();
    const apply = (id, enabled, title) => {
      const button = document.getElementById(id);
      if (!button) return;
      button.disabled = !enabled;
      button.title = title;
    };
    apply('save-grid', edit.saveEnabled, edit.saveTitle);
    apply('undo-grid-edit', edit.undoEnabled, edit.undoTitle);
    apply('save-grid-as', edit.saveAsEnabled, edit.saveAsTitle);
    // File actions live in the Actions menu, which is absent from the DOM until
    // it opens. Re-render when edit or selection state changes so both the menu
    // and the persistent selection controls receive fresh props.
    const signature = `${edit.saveEnabled}|${edit.saveAsEnabled}|${edit.undoEnabled}|${exportScopeLabel()}|${Boolean(state.searchTimer || state.remoteLoading)}|${JSON.stringify(gridSelectionState())}`;
    if (state.gridEditSignature !== signature) {
      state.gridEditSignature = signature;
      const cfg = safeConfig();
      if (cfg) refreshGridControls(cfg);
    }
  }

  function xyzrenderPresetOptions(cfg) {
    const seen = new Set();
    const rows = Array.isArray(cfg?.xyzrenderPresetOptions) && cfg.xyzrenderPresetOptions.length
      ? cfg.xyzrenderPresetOptions
      : DEFAULT_XYZRENDER_PRESETS;
    const options = [];
    for (const row of rows) {
      const value = normalizeXyzrenderPreset(row?.value);
      if (seen.has(value)) continue;
      seen.add(value);
      options.push({ value, label: String(row?.label || value) });
    }
    return options.length ? options : DEFAULT_XYZRENDER_PRESETS;
  }

  function normalizeXyzrenderPreset(value) {
    const raw = String(value || 'default').trim().toLowerCase();
    return DEFAULT_XYZRENDER_PRESETS.some(row => row.value === raw) ? raw : 'default';
  }

  function currentXyzrenderPreset(cfg) {
    if (state.xyzrenderPreset) return state.xyzrenderPreset;
    const preset = normalizeXyzrenderPreset(cfg?.externalArtifact?.preset || cfg?.xyzrenderPreset || 'default');
    state.xyzrenderPreset = preset;
    return preset;
  }

  function setXyzrenderPreset(value, cfg) {
    const next = normalizeXyzrenderPreset(value);
    if (currentXyzrenderPreset(cfg) === next) return;
    state.xyzrenderPreset = next;
    resetXyzrenderCardObserver();
    // Preset is part of the cache key; keep finished images for switching back.
    // Failed renders can be retried by returning to the preset.
    for (const [key, cached] of state.xyzrenderCardCache) {
      if (cached.error) state.xyzrenderCardCache.delete(key);
    }
    resetCardRenderQueues();
    refreshGridControls(cfg);
    applyGridPreferences(cfg);
    if (state.cardRenderer === 'xyzrender') render(cfg);
  }

  // Both card caches are keyed by the mode, so switching back redraws from
  // cache; only queued xyzrender jobs for the old mode are dropped.
  function setHydrogenDisplay(value, cfg) {
    const next = HYDROGEN_DISPLAY_MODES.includes(value) ? value : 'none';
    if (state.hydrogenDisplay === next) return;
    state.hydrogenDisplay = next;
    store(HYDROGEN_DISPLAY_STORAGE_KEY, next);
    resetXyzrenderCardObserver();
    resetCardRenderQueues();
    refreshGridControls(cfg);
    render(cfg);
    repostInspectorRow(cfg);
  }

  function xyzrenderCardControls() {
    return { displayHydrogens: state.hydrogenDisplay };
  }

  function propertyOptionList(cfg) {
    const options = [{ value: 'index', label: 'File order' }];
    if (effectiveMolecularGrid(cfg)) {
      options.push(
        { value: 'name', label: 'Name' },
        { value: 'smiles', label: 'SMILES' }
      );
    }
    if (isRemoteMode(cfg)) return options;
    const keys = new Set();
    for (const row of state.all) {
      Object.keys(row.props || {}).forEach(key => {
        if (keys.size < 24) keys.add(key);
      });
      if (keys.size >= 24) break;
    }
    for (const key of [...keys].sort()) options.push({ value: `prop:${key}`,
      label: options.some(option => option.label.toLowerCase() === key.toLowerCase()) ? `${key} (file)` : key });
    return options;
  }

  function setCardRenderer(value, cfg) {
    const next = value === 'xyzrender' && supportsXyzrenderCards(cfg) ? 'xyzrender' : 'rdkit';
    if (state.cardRenderer === next) return;
    state.cardRenderer = next;
    store(CARD_RENDERER_STORAGE_KEY, next);
    refreshGridControls(cfg);
    applyGridPreferences(cfg);
    render(cfg);
    repostInspectorRow(cfg);
  }

  function setGridViewMode(value, cfg) {
    const next = value === 'table' ? 'table' : 'cards';
    if (state.viewMode === next) return;
    state.viewMode = next;
    store(GRID_VIEW_MODE_STORAGE_KEY, next);
    if (next !== 'table') {
      state.tableColumnPanelOpen = false;
      state.tableFiltersOpen = false;
      state.tableColumnPanelOutsideController?.abort();
      state.tableColumnPanelOutsideController = null;
    } else {
      closeCardPropertyPanel(cfg, { rerender: false });
    }
    refreshGridControls(cfg);
    applyGridPreferences(cfg);
    void render(cfg);
  }

  function toggleTableColumnPanel(cfg) {
    if (state.viewMode !== 'table') {
      state.viewMode = 'table';
      store(GRID_VIEW_MODE_STORAGE_KEY, 'table');
    }
    if (state.tableColumnPanelOpen) {
      closeTableColumnPanel(cfg);
      return;
    }
    state.tableColumnPanelOpen = !state.tableColumnPanelOpen;
    applyGridPreferences(cfg);
    void render(cfg);
  }

  function toggleTableFilters(cfg) {
    if (state.viewMode !== 'table') {
      state.viewMode = 'table';
      store(GRID_VIEW_MODE_STORAGE_KEY, 'table');
    }
    state.tableFiltersOpen = !state.tableFiltersOpen;
    applyGridPreferences(cfg);
    void render(cfg);
  }

  function closeTableColumnPanel(cfg) {
    if (!state.tableColumnPanelOpen) return;
    state.tableColumnPanelOpen = false;
    state.tableColumnPanelOutsideController?.abort();
    state.tableColumnPanelOutsideController = null;
    applyGridPreferences(cfg);
    void render(cfg);
  }

  function toggleCardPropertyPanel(cfg) {
    if (state.viewMode !== 'cards') {
      state.viewMode = 'cards';
      store(GRID_VIEW_MODE_STORAGE_KEY, 'cards');
    }
    if (!state.showProperties) {
      state.showProperties = true;
    }
    if (state.cardPropertyPanelOpen) {
      closeCardPropertyPanel(cfg, { rerender: false });
      return;
    }
    state.cardPropertyPanelOpen = true;
    applyGridPreferences(cfg);
  }

  function closeCardPropertyPanel(cfg, options = {}) {
    if (!state.cardPropertyPanelOpen) {
      document.querySelector('.buret-card-property-panel')?.remove();
      return;
    }
    state.cardPropertyPanelOpen = false;
    state.cardPropertyPanelOutsideController?.abort();
    state.cardPropertyPanelOutsideController = null;
    document.querySelector('.buret-card-property-panel')?.remove();
    if (options.rerender !== false) applyGridPreferences(cfg);
    else syncCardPropertiesButton();
  }

  function applyDescriptorGridControls(body, cfg) {
    state.descriptorFilters = normalizeDescriptorFilters(body.filters || body.descriptorFilters);
    state.descriptorSort = normalizeDescriptorSort(body.descriptorSort);
    setStatus('[grid] Descriptor controls applied.');
    if (state.remoteMode) void refreshRemote(cfg);
    else refresh(cfg);
  }

  // A desktop run writes descriptor values into the collection database instead
  // of handing them back row by row, so the columns only appear once a page is
  // re-read; descriptorIds ride along with the page payload.
  function applyDescriptorGridRunFinished(body, cfg) {
    if (body.resultKind === 'rgroup') markGridDirty('R-group analysis');
    const added = Math.max(0, Number(body.descriptorIdCount || 0));
    setStatus(added > 0
      ? `[grid] Descriptors ready: ${added.toLocaleString()} column${added === 1 ? '' : 's'}.`
      : '[grid] Descriptor calculation finished.');
    if (state.remoteMode) void refreshRemote(cfg);
    else refresh(cfg);
  }

  function applyDescriptorGridResults(body, cfg) {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const descriptorIds = new Set(state.remoteDescriptorIds || []);
    let applied = 0;
    for (const result of rows) {
      const index = Number(result?.index);
      if (!Number.isFinite(index)) continue;
      const target = state.all.find(row => Number(row.index) === index);
      if (!target) continue;
      const descriptors = normalizeDescriptorResultMap(result.descriptors);
      const ids = Object.keys(descriptors);
      if (!ids.length) continue;
      target.descriptors = { ...target.descriptors, ...descriptors };
      ids.forEach(id => descriptorIds.add(id));
      applied += 1;
    }
    state.remoteDescriptorIds = Array.from(descriptorIds).sort((left, right) => left.localeCompare(right));
    if (Array.isArray(window.BuretteGridRecords)) window.BuretteGridRecords = state.all;
    invalidateTableColumnCatalog();
    refreshOpenMoleculeDetail(cfg);
    setStatus(`[grid] Applied descriptors to ${applied.toLocaleString()} molecule${applied === 1 ? '' : 's'}.`);
    refresh(cfg);
  }

  function normalizeDescriptorResultMap(value) {
    if (!value || typeof value !== 'object') return {};
    const descriptors = {};
    for (const [id, cell] of Object.entries(value)) {
      if (!id || !cell || typeof cell !== 'object') continue;
      descriptors[id] = {
        label: String(cell.label || cell.id || id),
        value: cell.value === undefined ? null : cell.value,
        missingKind: cell.missingKind ?? null,
        errorText: cell.errorText ?? null
      };
    }
    return descriptors;
  }

  function normalizeDescriptorFilters(filters) {
    if (!Array.isArray(filters)) return [];
    return filters
      .map(filter => {
        const id = String(filter?.id || '').trim();
        if (!id) return null;
        const min = Number(filter?.min);
        const max = Number(filter?.max);
        const normalized = { id };
        if (Number.isFinite(min)) normalized.min = min;
        if (Number.isFinite(max)) normalized.max = max;
        return normalized.min === undefined && normalized.max === undefined ? null : normalized;
      })
      .filter(Boolean);
  }

  function normalizeDescriptorSort(sort) {
    const id = String(sort?.id || '').trim();
    if (!id) return null;
    return {
      id,
      direction: sort?.direction === 'desc' ? 'desc' : 'asc'
    };
  }

  function gridFetchPayload(fields) {
    return {
      ...fields,
      columnFilters: remoteTableColumnFilters(),
      descriptorFilters: mergedDescriptorFilters(),
      analysisFilters: mergedAnalysisFilters(),
      descriptorSort: state.descriptorSort
    };
  }

  function remoteTableColumnFilters() {
    const filters = [];
    for (const [columnId, filter] of Object.entries(state.tableColumnFilters || {})) {
      if (!filter || (columnId.startsWith('descriptor:') && filter.type !== 'text') || columnId.startsWith('analysis:')) continue;
      const row = { id: columnId, filterType: filter.type === 'number' ? 'number' : 'text' };
      if (row.filterType === 'number') {
        const min = Number(filter.min);
        const max = Number(filter.max);
        if (Number.isFinite(min)) row.min = min;
        if (Number.isFinite(max)) row.max = max;
        if (row.min === undefined && row.max === undefined) continue;
      } else {
        const text = String(filter.text || '').trim();
        if (!text) continue;
        row.text = text;
      }
      filters.push(row);
    }
    return filters;
  }

  function mergedDescriptorFilters() {
    const merged = [...state.descriptorFilters];
    for (const [columnId, filter] of Object.entries(state.tableColumnFilters || {})) {
      if (!columnId.startsWith('descriptor:') || filter?.type !== 'number') continue;
      const id = columnId.slice('descriptor:'.length);
      const min = Number(filter.min);
      const max = Number(filter.max);
      const row = { id };
      if (Number.isFinite(min)) row.min = min;
      if (Number.isFinite(max)) row.max = max;
      if (row.min !== undefined || row.max !== undefined) merged.push(row);
    }
    return merged;
  }

  function mergedAnalysisFilters() {
    const filters = [];
    for (const [columnId, filter] of Object.entries(state.tableColumnFilters || {})) {
      if (!columnId.startsWith('analysis:') || filter?.type !== 'number') continue;
      const valueId = columnId.slice('analysis:'.length);
      const column = (state.remoteAnalysisColumns || []).find(candidate => String(candidate.valueId || '') === valueId);
      const runId = String(column?.runId || '');
      if (!runId) continue;
      const row = { runId, valueId };
      const min = Number(filter.min);
      const max = Number(filter.max);
      if (Number.isFinite(min)) row.min = min;
      if (Number.isFinite(max)) row.max = max;
      if (row.min !== undefined || row.max !== undefined) filters.push(row);
    }
    return filters;
  }

  function syncCardRendererSwitch() {
    document.body.dataset.buretGridCardRenderer = state.cardRenderer;
    const select = document.getElementById('card-renderer');
    if (select && select.value !== state.cardRenderer) select.value = state.cardRenderer;
  }

  function syncGridViewModeSwitch() {
    const molecularGrid = effectiveMolecularGrid(safeConfig());
    document.body.dataset.buretGridViewMode = state.viewMode;
    root.querySelectorAll('[data-buret-grid-view-mode]').forEach(button => {
      const active = button.getAttribute('data-buret-grid-view-mode') === state.viewMode;
      button.hidden = !molecularGrid && !active;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function syncTableColumnsButton() {
    const button = document.getElementById('table-columns');
    if (!button) return;
    button.hidden = state.viewMode !== 'table';
    button.classList.toggle('active', state.tableColumnPanelOpen);
    button.setAttribute('aria-pressed', state.tableColumnPanelOpen ? 'true' : 'false');
  }

  function syncCardPropertiesButton() {
    const button = document.getElementById('card-properties');
    if (!button) return;
    const available = state.viewMode === 'cards' && state.showProperties && cardPropertyCatalog().length > 0;
    button.hidden = !available;
    if (!available && state.cardPropertyPanelOpen) {
      state.cardPropertyPanelOpen = false;
      state.cardPropertyPanelOutsideController?.abort();
      state.cardPropertyPanelOutsideController = null;
      document.querySelector('.buret-card-property-panel')?.remove();
    }
    button.classList.toggle('active', state.cardPropertyPanelOpen);
    button.setAttribute('aria-pressed', state.cardPropertyPanelOpen ? 'true' : 'false');
  }

  function syncTableFiltersButtons() {
    root.querySelectorAll('[data-buret-table-filter-toggle]').forEach(button => {
      button.classList.toggle('active', state.tableFiltersOpen);
      button.setAttribute('aria-pressed', state.tableFiltersOpen ? 'true' : 'false');
    });
  }

  function syncXyzrenderPresetControl(cfg) {
    const control = document.getElementById('xyzrender-preset-control');
    const select = document.getElementById('xyzrender-preset');
    if (!control || !select) return;
    const enabled = state.cardRenderer === 'xyzrender';
    control.hidden = !enabled;
    select.disabled = !enabled;
    select.value = currentXyzrenderPreset(cfg);
  }

  function initRdkitCoordinatesControl() {
    syncRdkitCoordinatesControl();
  }

  function syncRdkitCoordinatesControl() {
    const control = document.getElementById('rdkit-use-input-coords-control');
    const toggle = document.getElementById('rdkit-use-input-coords');
    if (!control || !toggle) return;
    const xyzrender = state.cardRenderer === 'xyzrender';
    const hasInputCoordinates = !xyzrender && hasInputCoordinateRows();
    const use3D = xyzrender ? state.xyzrenderUse3DCoords : hasInputCoordinates && state.rdkitUseInputCoords;
    control.hidden = !xyzrender && !hasInputCoordinates;
    toggle.disabled = xyzrender ? !state.rdkit : !hasInputCoordinates;
    toggle.title = xyzrender ? 'Switch between 2D and 3D coordinates' : hasInputCoordinates ? 'Use coordinates embedded in the file' : 'No file coordinates in this grid';
    toggle.setAttribute('aria-label', xyzrender ? '2D/3D coordinates' : 'Use file coords');
    toggle.setAttribute('aria-pressed', use3D ? 'true' : 'false');
    const label = toggle.querySelector('[data-coordinate-mode]');
    if (label) label.textContent = use3D ? '3D' : '2D';
  }

  function hasInputCoordinateRows() {
    const rows = state.rows.length ? state.rows : state.all;
    return rows.some(row => hasMolblockInputCoordinates(row.molblock));
  }

  function requestRendererSwitch(renderer, cfg) {
    const value = normalizeRenderer(renderer);
    if (value === 'molstar') {
      if (cfg?.quickLookViewer === true) {
        post('setRenderer', '[grid] Switch renderer to molstar.', {
          value,
          documentId: cfg?.documentId || null
        });
        return;
      }
      void requestSdfPoseDocument(cfg);
      return;
    }
    post('setRenderer', `[grid] Switch renderer to ${value}.`, {
      value,
      documentId: cfg?.documentId || null
    });
  }

  // An empty record set has two very different causes: the structures could
  // not be parsed, or the RDKit runtime that powers the SMILES -> molblock
  // fallback never came up. Blaming "no SDF data" for the latter sent people
  // hunting through their files for a runtime problem.
  function molstarRecordFailureReason(subject) {
    if (state.rdkitError) {
      return `${subject} could not be prepared for Molstar: RDKit is unavailable (${state.rdkitError}).`;
    }
    return `${subject} do not have parseable structure data for Molstar.`;
  }

  async function requestSdfPoseDocument(cfg) {
    const receptorPath = String(cfg?.dockingReceptorPath || '').trim();
    const rows = selectedMolstarRows();
    if (!rows.length) {
      setStatus('[grid] Select one or more molecules before opening Molstar.', 'error');
      return;
    }
    if (rows.length > 1) setStatus('[grid] Aligning selected molecules for Molstar.');
    const records = await sdfRecordTextsForMolstar(rows);
    if (!records.length) {
      setStatus(`[grid] ${molstarRecordFailureReason('Selected molecules')}`, 'error');
      return;
    }
    const entireCollection = state.remoteMode
      ? !state.indexing && rows.length === (state.recordsTotalHint || state.recordsIndexed)
      : rows.length === state.all.length;
    const title = entireCollection && cfg?.label
      ? `${String(cfg.label).replace(/\.[^.]+$/u, '')}.sdf`
      : records.length === 1
      ? `${safeStructureFileStem(rows[0]?.name || `molecule-${Number(rows[0]?.index) + 1 || 1}`, Number(rows[0]?.index))}.sdf`
      : `selected-${records.length}-molecules.sdf`;
    post('openSdfMolstarDocument', '[grid] Open selected molecules in Molstar.', {
      openTarget: 'new-tab',
      documentId: cfg?.documentId || null,
      title,
      extension: 'sdf',
      // Records already end with '\n$$$$\n'; joining with '\n' would leave a
      // blank line after each delimiter, shifting every following record's
      // header block down one line and losing the molecule names.
      textBase64: textToBase64(records.join('')),
      controlLabel: 'Molecule',
      sourceRecordIds: records.length === rows.length ? rows.map(row => Number(row.index)) : null,
      receptorPath: receptorPath || null
    });
    setStatus(`[grid] Opening ${records.length.toLocaleString()} selected molecule${records.length === 1 ? '' : 's'} in Molstar.`);
  }

  async function requestSingleMolstarDocument(row, cfg, openTarget = 'new-tab', navigation = null) {
    const records = await sdfRecordTextsForMolstar([row]);
    if (navigation && !navigation.isCurrent()) return;
    const record = records[0] || null;
    const label = row?.name || `Molecule ${Number(row?.index) + 1 || 1}`;
    if (!record) {
      setStatus(`[grid] ${molstarRecordFailureReason(label)}`, 'error');
      return;
    }
    const receptorPath = String(cfg?.dockingReceptorPath || '').trim();
    const title = `${safeStructureFileStem(label, Number(row?.index))}.sdf`;
    post('openSdfMolstarDocument', `[grid] Open ${label} in Molstar.`, {
      openTarget,
      documentId: cfg?.documentId || null,
      title,
      extension: 'sdf',
      textBase64: textToBase64(record),
      controlLabel: 'Molecule',
      sourceRecordIds: [Number(row.index)],
      navigationDocumentId: navigation?.documentId ?? null,
      receptorPath: receptorPath || null
    });
    setStatus(`[grid] Opening ${label} in Molstar.`);
  }

  function requestSelectedKetcherDocument(cfg) {
    if (!capabilities(cfg).editing) return;
    const now = Date.now();
    if (now < state.ketcherOpenPendingUntil) return;
    const rows = selectedMolstarRows();
    if (!rows.length) {
      setStatus('[grid] Select one or more molecules before opening the molecular editor.', 'error');
      return;
    }
    const fragments = rows.map(row => {
      const record = gridDragRecord(row);
      if (!record) return null;
      const text = ketcherFragmentText(record);
      if (!text.trim()) return null;
      return {
        title: record.path,
        extension: record.inputExtension,
        textBase64: textToBase64(text)
      };
    }).filter(Boolean);
    if (!fragments.length) {
      setStatus('[grid] Selected molecules do not have structure data for the molecular editor.', 'error');
      return;
    }
    post('openSdfKetcherDocument', '[grid] Open selected molecules in the molecular editor.', {
      documentId: cfg?.documentId || null,
      fragments
    });
    state.ketcherOpenPendingUntil = now + 1200;
    updateChrome(cfg);
    window.setTimeout(() => updateChrome(cfg), 1250);
    setStatus(`[grid] Opening ${fragments.length.toLocaleString()} selected molecule${fragments.length === 1 ? '' : 's'} in the molecular editor.`);
  }

  function selectedMolstarRows() {
    if (!state.selected.size) return [];
    const pool = state.remoteMode ? state.rows : state.all;
    return pool
      .filter(row => state.selected.has(Number(row.index)))
      .sort((a, b) => Number(a.index) - Number(b.index));
  }

  function selectedRowsHaveInput3dCoordinates() {
    const rows = selectedMolstarRows();
    return state.selected.size > 0
      && (capabilities(safeConfig()).cluster || rows.length === state.selected.size)
      && rows.every(row => hasMolblockInput3DCoordinates(row.molblock));
  }

  function requestSelected3DGeneration(cfg) {
    const rows = selectedMolstarRows();
    if (!state.selected.size) {
      setStatus('[grid] Select one or more molecules before generating 3D.', 'error');
      return;
    }
    if (!capabilities(cfg).cluster && rows.length !== state.selected.size) {
      setStatus('[grid] Load every selected molecule before generating 3D.', 'error');
      return;
    }
    request3DGenerationForRows(rows, cfg, [...state.selected]);
  }

  function requestSelectedGeometryOptimization(cfg) {
    const rows = selectedMolstarRows();
    if (!state.selected.size || !rows.every(row => hasMolblockInput3DCoordinates(row.molblock))) {
      setStatus('[grid] Generate 3D coordinates for every selected molecule before optimizing geometry.', 'error');
      return;
    }
    const molecules = capabilities(cfg).cluster ? [] : rows.map(row => gridConformerGenerationInput(row)).filter(Boolean);
    const title = `${cfg?.label || 'Molecules'} — optimized geometry`;
    setGridGenerate3DPending(true);
    post('optimizeGeometryGridSelection', '[grid] Optimize selected input geometry.', {
      documentId: cfg?.documentId || null,
      title,
      sourceIndexes: [...state.selected].map(Number).sort((a, b) => a - b),
      molecules,
      conformerVariant: state.conformerVariant,
      mmffVariant: state.mmffVariant
    });
    setStatus(`[grid] Optimizing ${state.selected.size.toLocaleString()} input geometr${state.selected.size === 1 ? 'y' : 'ies'}.`);
  }

  function requestSelectedPoseAlignment(cfg) {
    if (state.aligningPoses) return;
    const rows = selectedMolstarRows();
    if (state.selected.size < 2) {
      setStatus('[grid] Select at least two 3D poses. The first selected row is the reference.', 'error');
      return;
    }
    if (!rows.every(row => hasMolblockInput3DCoordinates(row.molblock))) {
      setStatus('[grid] Generate 3D coordinates for every selected molecule before aligning poses.', 'error');
      return;
    }
    state.aligningPoses = true;
    refreshGridControls(cfg);
    post('alignGridPoses', '[grid] Align and compare selected poses.', {
      documentId: cfg?.documentId || null,
      sourceIndexes: [...state.selected].map(Number).sort((a, b) => a - b)
    });
    setStatus(`[grid] Aligning ${state.selected.size.toLocaleString()} poses to the first selected row on Metal.`);
  }

  function requestSelectedSemiempiricalEvaluation(cfg) {
    if (state.evaluatingSemiempirical) return;
    const rows = selectedMolstarRows();
    const methodLabel = state.semiempiricalMethod === 'AM1_STAR' ? 'AM1*' : state.semiempiricalMethod;
    if (!state.selected.size || !rows.every(row => hasMolblockInput3DCoordinates(row.molblock))) {
      setStatus(`[grid] Generate 3D coordinates for every selected molecule before calculating ${methodLabel}.`, 'error');
      return;
    }
    state.evaluatingSemiempirical = true;
    refreshGridControls(cfg);
    post('evaluateSemiempiricalGridSelection', `[grid] Calculate ${methodLabel} energies and charges.`, {
      documentId: cfg?.documentId || null,
      sourceIndexes: [...state.selected].map(Number).sort((a, b) => a - b),
      method: state.semiempiricalMethod
    });
    setStatus(`[grid] Calculating ${methodLabel} energies and charges for ${state.selected.size.toLocaleString()} selected molecule${state.selected.size === 1 ? '' : 's'}; execution provenance will identify Metal or CPU fallback.`);
  }

  function requestSingle3DGeneration(row, cfg) {
    if (!row) {
      setStatus('[grid] Select a molecule before generating 3D.', 'error');
      return;
    }
    request3DGenerationForRows([row], cfg);
  }

  function request3DGenerationForRows(rows, cfg, sourceIndexes = rows.map(row => Number(row.index))) {
    const nativeSource = capabilities(cfg).cluster && !!cfg.documentId;
    const molecules = nativeSource ? [] : rows
      .map(row => gridConformerGenerationInput(row))
      .filter(Boolean);
    if (!nativeSource && !molecules.length) {
      setStatus('[grid] Selected molecules do not have SDF or SMILES structure data for 3D generation.', 'error');
      return;
    }
    const title = molecules.length === 1
      ? `${safeStructureFileStem(rows[0]?.name || `molecule-${Number(rows[0]?.index) + 1 || 1}`, Number(rows[0]?.index))}-3d.sdf`
      : `${baseName(cfg?.label || 'selected-molecules')}-3d.sdf`;
    setGridGenerate3DPending(true);
    post('generate3dGridSelection', '[grid] Generate 3D for selected molecules.', {
      documentId: cfg?.documentId || null,
      title,
      sourceIndexes,
      molecules,
      conformerVariant: state.conformerVariant,
      mmffVariant: state.mmffVariant
    });
    setStatus(`[grid] Generating 3D for ${(nativeSource ? sourceIndexes.length : molecules.length).toLocaleString()} molecule${sourceIndexes.length === 1 ? '' : 's'}.`);
  }

  function gridConformerGenerationInput(row) {
    const record = gridDragRecord(row);
    if (!record || !['sdf', 'sd', 'mol', 'smi', 'smiles'].includes(String(record.inputExtension || '').toLowerCase())) return null;
    const text = String(record.text || '').trim();
    if (!text) return null;
    return {
      title: record.path,
      extension: record.inputExtension,
      sourceIndex: Number(row.index),
      textBase64: textToBase64(text)
    };
  }

  function setGridGenerate3DPending(pending) {
    state.generating3d = pending === true;
    syncGridGenerate3DControls();
    const cfg = safeConfig();
    if (cfg) notifyGridMenuState(cfg);
  }

  function requestClustering(cfg) {
    if (state.clustering) {
      post('cancelClusterMolecules', '[grid] Cancel clustering.', {
        documentId: cfg?.documentId || null,
      });
      setStatus('[grid] Requesting clustering cancellation.');
      return;
    }
    if (state.findingSimilar) return;
    if (!requireCollectionIndexReady('clustering')) return;
    const sourceIndexes = [...state.selected]
      .map(Number)
      .filter(index => Number.isSafeInteger(index) && index >= 0)
      .sort((left, right) => left - right);
    const columnFilters = remoteTableColumnFilters();
    const descriptorFilters = mergedDescriptorFilters();
    const analysisFilters = mergedAnalysisFilters();
    const filteredScope = !sourceIndexes.length && (
      state.query.trim()
      || columnFilters.length
      || descriptorFilters.length
      || analysisFilters.length
    ) ? {
      kind: 'filtered',
      query: { kind: 'text', text: state.query || '' },
      columnFilters,
      descriptorFilters,
      analysisFilters,
    } : null;
    setGridClusteringPending(true);
    post('clusterMolecules', '[grid] Cluster molecules.', {
      documentId: cfg?.documentId || null,
      sourceIndexes,
      filteredScope,
      cutoff: state.clusterCutoff,
    });
    setStatus(sourceIndexes.length
      ? `[grid] Clustering ${sourceIndexes.length.toLocaleString()} selected molecules.`
      : filteredScope
      ? '[grid] Clustering the current filtered molecule scope.'
      : '[grid] Clustering the full collection.');
  }

  function setGridClusteringPending(pending) {
    state.clustering = pending === true;
    syncGridClusterControls();
  }

  function requestSimilaritySearch(cfg) {
    if (state.clustering || state.findingSimilar) return;
    if (!requireCollectionIndexReady('searching for similar molecules')) return;
    if (state.selected.size !== 1) {
      setStatus('[grid] Select exactly one query molecule before similarity search.', 'error');
      return;
    }
    const jobId = String(latestRepresentativeAnalysisColumn()?.runId || '').trim();
    if (!jobId) {
      setStatus('[grid] Run clustering before searching its verified fingerprint snapshot.', 'error');
      return;
    }
    const querySourceIndex = Number([...state.selected][0]);
    if (!Number.isSafeInteger(querySourceIndex) || querySourceIndex < 0) {
      setStatus('[grid] The selected query molecule has no valid source index.', 'error');
      return;
    }
    setGridSimilaritySearchPending(true);
    post('findSimilarMolecules', '[grid] Find similar molecules.', {
      documentId: cfg?.documentId || null,
      jobId,
      querySourceIndex,
      cutoff: state.clusterCutoff,
      topK: 50
    });
    setStatus(`[grid] Finding up to 50 molecules with Tanimoto similarity at least ${Number(state.clusterCutoff).toFixed(2)}.`);
  }

  function setGridSimilaritySearchPending(pending) {
    state.findingSimilar = pending === true;
    syncGridClusterControls();
  }

  function latestRepresentativeAnalysisColumn() {
    return (state.remoteAnalysisColumns || []).find(column => (
      String(column?.valueId || '') === 'isRepresentative'
      && String(column?.valueKind || '') === 'boolean'
      && String(column?.runId || '').trim()
    )) || null;
  }

  function requestClusterRepresentativeExport(cfg) {
    if (state.clustering || state.exportingClusterRepresentatives) return;
    const column = latestRepresentativeAnalysisColumn();
    const jobId = String(column?.runId || '').trim();
    if (!jobId) {
      setStatus('[grid] Run clustering before exporting diverse representatives.', 'error');
      return;
    }
    setGridClusterRepresentativeExportPending(true);
    post('exportClusterRepresentatives', '[grid] Export diverse representatives.', {
      documentId: cfg?.documentId || null,
      jobId,
      collectionName: baseName(cfg?.label || 'molecules')
    });
  }

  function setGridClusterRepresentativeExportPending(pending) {
    state.exportingClusterRepresentatives = pending === true;
    syncGridClusterControls();
  }

  function syncGridClusterControls() {
    const button = document.getElementById('cluster-molecules');
    const similarityButton = document.getElementById('find-similar-molecules');
    const exportButton = document.getElementById('export-cluster-representatives');
    const cutoff = document.getElementById('cluster-cutoff');
    const total = state.remoteMode
      ? (state.recordsTotalHint || state.recordsIndexed || state.totalRows)
      : state.all.length;
    const indexReady = collectionIndexReady();
    const unavailable = state.clustering
      || state.findingSimilar
      || !indexReady
      || total === 0;
    if (button) {
      button.disabled = unavailable;
      button.setAttribute('aria-busy', state.clustering ? 'true' : 'false');
      if (state.clustering) {
        button.title = 'Clustering is running';
      } else if (!indexReady) {
        button.title = state.indexError
          ? `Indexing failed: ${state.indexError}`
          : 'Wait for indexing to finish';
      } else if (state.selected.size) {
        button.title = `Cluster ${state.selected.size.toLocaleString()} selected molecules`;
      } else {
        button.title = 'Cluster the full collection';
      }
      const label = button.querySelector('[data-buret-grid-cluster-label]');
      if (label) {
        label.textContent = state.clustering
          ? 'Clustering...'
          : state.selected.size
          ? `Cluster selected (${state.selected.size.toLocaleString()})`
          : 'Cluster all';
      }
    }
    if (cutoff) {
      cutoff.disabled = state.clustering || state.findingSimilar;
      cutoff.value = Number(state.clusterCutoff).toFixed(2);
    }
    if (similarityButton) {
      const available = Boolean(latestRepresentativeAnalysisColumn());
      const querySelected = state.selected.size === 1;
      similarityButton.disabled = unavailable || !available || !querySelected;
      similarityButton.setAttribute('aria-busy', state.findingSimilar ? 'true' : 'false');
      similarityButton.title = state.findingSimilar
        ? 'Similarity search is running'
        : !available
        ? 'Run clustering before searching its verified fingerprint snapshot'
        : !querySelected
        ? 'Select exactly one query molecule'
        : `Find the top 50 matches at Tanimoto ≥ ${Number(state.clusterCutoff).toFixed(2)}`;
      const label = similarityButton.querySelector('[data-buret-grid-similarity-label]');
      if (label) label.textContent = state.findingSimilar ? 'Searching...' : 'Find similar';
    }
    if (exportButton) {
      const available = Boolean(latestRepresentativeAnalysisColumn());
      exportButton.disabled = state.clustering || state.exportingClusterRepresentatives || !available;
      exportButton.setAttribute('aria-busy', state.exportingClusterRepresentatives ? 'true' : 'false');
      exportButton.title = state.exportingClusterRepresentatives
        ? 'Representative export is running'
        : available
        ? 'Export immutable diverse representatives with provenance'
        : 'Run clustering before exporting diverse representatives';
      const label = exportButton.querySelector('[data-buret-grid-representative-export-label]');
      if (label) label.textContent = state.exportingClusterRepresentatives ? 'Exporting...' : 'Export diverse';
    }
  }

  function syncGridGenerate3DControls() {
    const button = document.getElementById('generate-3d-selected');
    if (button) {
      button.disabled = state.generating3d || state.selected.size === 0;
      button.classList.toggle('generating', state.generating3d);
      button.title = state.generating3d
        ? '3D generation is running'
        : state.selected.size
        ? 'Generate 3D conformers for selected molecules'
        : 'Select one or more molecules first';
    }
    const label = button?.querySelector?.('[data-buret-grid-generate-3d-label]');
    if (label) label.textContent = state.generating3d ? 'Generating...' : 'Generate 3D';
  }

  function selectedDescriptorRows() {
    if (!state.selected.size) return [];
    const pool = state.remoteMode ? state.rows : state.all;
    return pool
      .filter(row => state.selected.has(Number(row.index)))
      .sort((a, b) => Number(a.index) - Number(b.index));
  }

  function requestSelectedDescriptorCalculation(cfg) {
    const rows = selectedDescriptorRows();
    if (!rows.length) {
      setStatus('[grid] Select one or more molecules before calculating descriptors.', 'error');
      return;
    }
    requestDescriptorCalculationForRows(rows, cfg);
  }

  function requestDescriptorCalculationForRow(row, cfg) {
    requestDescriptorCalculationForRows([row], cfg);
  }

  function requestDescriptorCalculationForRows(rows, cfg) {
    const rowIndexes = rows
      .map(row => Math.trunc(Number(row?.index)))
      .filter(index => Number.isFinite(index) && index >= 0);
    if (!rowIndexes.length) {
      setStatus('[grid] No molecule rows are available for descriptor calculation.', 'error');
      return;
    }
    post('calculateGridDescriptors', `[grid] Calculate descriptors for ${rowIndexes.length} molecule${rowIndexes.length === 1 ? '' : 's'}.`, {
      documentId: cfg?.documentId || null,
      rowIndexes
    });
    setStatus(`[grid] Calculating descriptors for ${rowIndexes.length.toLocaleString()} molecule${rowIndexes.length === 1 ? '' : 's'}.`);
  }

  function sdfRecordTextForMolstar(row) {
    const record = gridDragRecord(row);
    if (!record) return null;
    if (record.inputExtension !== 'sdf') return smilesRecordTextForMolstar(row);
    const text = String(record.text || '').trimEnd();
    if (!text.trim()) return null;
    return sdfRecordFromMolblock(text);
  }

  async function smilesRecordTextForMolstar(row) {
    // A reaction has no single 3D structure to hand over; feeding its $RXN
    // block to Molstar as if it were a molfile would draw nonsense.
    if (rowReactionText(row)) return null;
    const molblock = String(row?.molblock || '').trimEnd();
    if (molblock.trim()) {
      return sdfRecordFromMolblock(molblock);
    }
    const smiles = String(row?.smiles || '').trim();
    if (!smiles) return null;
    let mol = null;
    try {
      const rdkit = await initRDKit();
      mol = rdkit.get_mol(smiles);
      if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) return null;
      try { mol.set_new_coords?.(); } catch (_) {}
      const molblock = typeof mol.get_molblock === 'function' ? mol.get_molblock() : '';
      return sdfRecordFromMolblock(molblock);
    } catch (error) {
      state.rdkitError = error?.message || String(error);
      return null;
    } finally {
      try { mol?.delete?.(); } catch {}
    }
  }

  async function sdfRecordTextsForMolstar(rows) {
    if (!Array.isArray(rows) || rows.length <= 1) {
      return (await Promise.all((rows || []).map(row => sdfRecordTextForMolstar(row))))
        .filter(text => typeof text === 'string' && text.trim().length > 0);
    }
    // generate_aligned_coords() replaces conformers with a flat 2D depiction,
    // which destroys docking poses and 3D overlays - if any selected record
    // carries 3D coordinates the whole batch goes to Molstar untouched, or a
    // 2D template row would flatten the 3D rows behind it.
    if (rows.some(row => sdfRowHasEmbedded3dCoordinates(row))) {
      const original = (await Promise.all(rows.map(row => sdfRecordTextForMolstar(row))))
        .filter(text => typeof text === 'string' && text.trim().length > 0);
      if (original.length) return original;
    }
    const aligned = await alignedSdfRecordTextsForMolstar(rows);
    if (aligned.length) return aligned;
    return (await Promise.all(rows.map(row => sdfRecordTextForMolstar(row))))
      .filter(text => typeof text === 'string' && text.trim().length > 0);
  }

  function sdfRowHasEmbedded3dCoordinates(row) {
    const record = gridDragRecord(row);
    if (!record || record.inputExtension !== 'sdf') return false;
    const lines = String(record.text || '').split(/\r?\n/u);
    const countsIndex = lines.findIndex(line => /\bV(2000|3000)\b/u.test(line));
    if (countsIndex < 0) return false;
    if (/\bV3000\b/u.test(lines[countsIndex])) {
      return lines.some(line => {
        if (!/^\s*M\s+V30\s+\d+\s+\S+\s+/u.test(line)) return false;
        const z = Number(line.trim().split(/\s+/u)[6]);
        return Number.isFinite(z) && Math.abs(z) > 1e-6;
      });
    }
    const atomCount = Number.parseInt(lines[countsIndex].slice(0, 3).trim() || lines[countsIndex].trim().split(/\s+/u)[0], 10);
    if (!Number.isFinite(atomCount) || atomCount <= 0) return false;
    return lines.slice(countsIndex + 1, countsIndex + 1 + atomCount).some(line => {
      const parts = line.trim().split(/\s+/u);
      if (parts.length < 4) return false;
      const z = Number(parts[2]);
      return Number.isFinite(z) && Math.abs(z) > 1e-6;
    });
  }

  async function alignedSdfRecordTextsForMolstar(rows) {
    let rdkit = null;
    try {
      rdkit = await initRDKit();
    } catch (error) {
      state.rdkitError = error?.message || String(error);
      return [];
    }

    const molecules = [];
    let templateMol = null;
    try {
      for (const row of rows) {
        const mol = rdkitMolForMolstarRow(rdkit, row);
        if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) {
          try { mol?.delete?.(); } catch {}
          continue;
        }
        if (!templateMol) {
          ensureRdkitMolCoordinates(mol);
          templateMol = mol;
        }
        molecules.push({ mol, row });
      }
      if (!templateMol) return [];
      return molecules
        .map(({ mol, row }) => serializeSdfRows([{ ...row, molblock: alignedMolblockForMolstar(mol, templateMol) }]))
        .filter(text => typeof text === 'string' && text.trim().length > 0);
    } finally {
      for (const { mol } of molecules) {
        try { mol?.delete?.(); } catch {}
      }
    }
  }

  function rdkitMolForMolstarRow(rdkit, row) {
    const record = gridDragRecord(row);
    if (!record) return null;
    if (record.inputExtension === 'sdf') {
      const text = String(record.text || '').replace(/\n?\$\$\$\$\s*$/u, '').trimEnd();
      return text.trim() ? rdkit.get_mol(text) : null;
    }
    const smiles = String(row?.smiles || '').trim();
    return smiles ? rdkit.get_mol(smiles) : null;
  }

  function ensureRdkitMolCoordinates(mol) {
    if (typeof mol?.has_coords === 'function' && mol.has_coords()) return;
    if (typeof mol?.set_new_coords === 'function') mol.set_new_coords();
  }

  function alignedMolblockForMolstar(mol, templateMol) {
    if (mol !== templateMol && typeof mol?.generate_aligned_coords === 'function') {
      mol.generate_aligned_coords(templateMol, JSON.stringify({
        acceptFailure: true,
        useCoordGen: false
      }));
    } else {
      ensureRdkitMolCoordinates(mol);
    }
    return typeof mol?.get_molblock === 'function' ? mol.get_molblock() : '';
  }

  function sdfRecordFromMolblock(value) {
    const text = String(value || '').trimEnd();
    if (!text.trim()) return null;
    return `${text.replace(/\n?\$\$\$\$\s*$/u, '').trimEnd()}\n$$$$\n`;
  }

  function requestOpenInKetcher(row, cfg) {
    if (!capabilities(cfg).editing) return;
    const record = gridDragRecord(row);
    const label = row?.name || `Molecule ${Number(row?.index) + 1 || 1}`;
    if (!record) {
      setStatus(`[grid] ${label} has no structure data for the molecular editor.`, 'error');
      return;
    }
    const sourceRow = Number(row?.props?.['CSV row']);
    const structureColumn = String(row?.props?.['SMILES column'] || '').trim();
    const payload = {
      title: record.path,
      extension: record.inputExtension,
      textBase64: textToBase64(ketcherFragmentText(record)),
      documentId: cfg?.documentId || null,
      rowIndex: Number(row?.index),
      gridEdit: true,
      ...(Number.isSafeInteger(sourceRow) && sourceRow > 0 ? { sourceRow } : {}),
      ...(structureColumn ? { structureColumn } : {})
    };
    const message = `[grid] Open ${label} in the molecular editor.`;
    post('openInKetcher', message, payload);
  }

  function ketcherFragmentText(record) {
    const text = String(record?.text || '').trimEnd();
    const extension = String(record?.inputExtension || '').toLowerCase();
    if (!text.trim()) return '';
    if (extension === 'rxn') return `${text}\n`;
    if (extension === 'sdf' || extension === 'sd') {
      return text.replace(/\n?\$\$\$\$\s*$/u, '').trimEnd() + '\n';
    }
    return text;
  }

  function xyzrenderFragmentText(record) {
    const text = String(record?.text || '').trim();
    const extension = String(record?.inputExtension || '').toLowerCase();
    if (extension === 'smi' || extension === 'smiles') {
      const firstLine = text.split(/\r?\n/u).find(line => line.trim()) || '';
      const smiles = firstLine.trim().split(/\s+/u)[0] || '';
      return smiles ? `${smiles}\n` : text;
    }
    return text;
  }

  function xyzrenderCardInputText(row, record) {
    const molblock = String(row?.molblock || '').trimEnd();
    if (molblock.trim()) {
      return `${molblock.replace(/\n?\$\$\$\$\s*$/u, '').trimEnd()}\n$$$$\n`;
    }
    const smiles = String(row?.smiles || '').trim();
    if (smiles) return `${smiles}\n`;
    return xyzrenderFragmentText(record);
  }

  // Generate a new flat layout only for the displayed card. File coordinates
  // and exported records remain intact; returning to 3D reuses the original pose.
  function xyzrenderCardInput(row, record) {
    if (state.xyzrenderUse3DCoords && (!row.molblock || hasMolblockInput3DCoordinates(row.molblock))) {
      return { text: xyzrenderCardInputText(row, record), extension: record.inputExtension };
    }
    const mol = state.rdkit?.get_mol(row.molblock || row.smiles || xyzrenderFragmentText(record));
    if (!mol) throw new Error('Could not prepare molecule coordinates');
    try {
      if (state.xyzrenderUse3DCoords) return { text: mol.get_smiles() + '\n', extension: 'smi' };
      mol.set_new_coords();
      return { text: mol.get_molblock() + '\n$$$$\n', extension: 'sdf' };
    } finally {
      mol.delete();
    }
  }

  function normalizeRenderer(renderer) {
    const value = String(renderer || 'molstar').toLowerCase();
    return value === 'xyzrender-external' || value === 'xyzrender' ? 'xyzrender-external' : 'molstar';
  }

  function queryLooksLikeExplicitSMARTS(value) {
    const text = String(value || '').trim();
    return !!text && !/\s/u.test(text) && /[[\]#@:+\\/$()=~!;]/u.test(text);
  }

  function queryLooksLikeSMILESFragment(value) {
    const text = String(value || '').trim();
    if (!text || /\s/u.test(text) || queryLooksLikeExplicitSMARTS(text)) return false;
    const withoutAtomsAndBonds = text.replace(/Cl|Br|[BCNOFPSIbcHnops]|\d|%[0-9]{2}|[.=#\-+:\\/\\\\@*]/gu, '');
    return withoutAtomsAndBonds === '' && /Cl|Br|[BCNOFPSIbcHnops]/u.test(text);
  }

  function queryLooksLikeSMARTS(value) {
    return queryLooksLikeExplicitSMARTS(value) || queryLooksLikeSMILESFragment(value);
  }

  function shouldFallbackSMARTSToTextSearch() {
    return !!state.smartsError && !!state.smarts.trim() && !queryLooksLikeExplicitSMARTS(state.query);
  }

  // The single search input is interpreted automatically: SMARTS and
  // SMILES-fragment queries drive the substructure filter, anything else is
  // matched as text.
  function setUnifiedSearchQuery(value, cfg) {
    state.query = value || '';
    state.smarts = capabilities(cfg).substructureSearch && queryLooksLikeSMARTS(value) ? value || '' : '';
  }

  function scheduleSearch(value, cfg) {
    clearTimeout(state.searchTimer);
    setUnifiedSearchQuery(value, cfg);
    // Obsolete page/SMARTS requests must stop applying while the user types,
    // rather than remaining valid until the debounce expires.
    state.token += 1;
    state.dataToken += 1;
    state.searchTimer = setTimeout(async () => {
      await refresh(cfg);
      // Anchored under the whole toolbar so the card never covers the query.
      if (state.smarts.trim() && state.smartsMatches.size) {
        requestContextualGuide('smarts-search', document.getElementById('grid-controls'), cfg);
      }
    }, 120);
    refreshGridControls(cfg);
  }

  function normalizedSearchText(row) {
    const cached = state.searchTextCache.get(row);
    if (cached && cached.revision === state.sourceRevision
      && cached.name === row.name && cached.smiles === row.smiles && cached.props === row.props) return cached.text;
    const text = normalize([row.name, row.smiles, ...Object.entries(row.props || {}).flat()].join('\n'));
    state.searchTextCache.set(row, {
      revision: state.sourceRevision, name: row.name, smiles: row.smiles, props: row.props, text
    });
    return text;
  }

  function refresh(cfg) {
    state.dataToken += 1;
    clearTimeout(state.searchTimer);
    state.searchTimer = 0;
    resetGridWindowForNewResultSet();
    if (state.remoteMode) {
      // A SMARTS query walks the collection itself and applies the client-side
      // filters to what it finds.
      const clientFiltered = clientRowFiltersActive() && !state.smarts.trim();
      if (state.chemicalSpaceFilterActive && !clientFiltered) {
        const loaded = new Set(state.rows.map(row => Number(row.index)));
        const allLoaded = [...state.selected].every(index => loaded.has(Number(index)));
        if (allLoaded) {
          state.rows = filterByChemicalSpaceSelection(state.rows);
          state.totalRows = state.rows.length;
          return render(cfg);
        }
      }
      if (state.chemicalSpaceFilterActive || clientFiltered) return refreshRemoteChemicalSpaceSelection(cfg);
      return refreshRemote(cfg);
    }
    const query = state.smarts.trim() ? '' : normalize(state.query);
    const allRows = currentLocalCollectionRows();
    const textRows = query
      ? allRows.filter(row => normalizedSearchText(row).includes(query))
      : allRows.slice();
    // The pre-selection set is what the Chemical Space map dims against: the
    // lasso's own selection filter must not feed back into map visibility.
    let visibilityRows = filterByTableColumnControls(filterByDescriptorControls(filterBySMARTS(textRows)));
    state.rows = filterByChemicalSpaceSelection(visibilityRows);
    if (shouldFallbackSMARTSToTextSearch()) {
      const fallbackQuery = normalize(state.query);
      state.smartsError = '';
      state.smartsMatches = new Map();
      const fallbackRows = fallbackQuery
        ? allRows.filter(row => normalizedSearchText(row).includes(fallbackQuery))
        : allRows.slice();
      visibilityRows = filterByTableColumnControls(filterByDescriptorControls(fallbackRows));
      state.rows = filterByChemicalSpaceSelection(visibilityRows);
    }
    state.rows.sort((a, b) => compareWithDescriptorSort(a, b));
    state.totalRows = state.rows.length;
    const rendered = render(cfg);
    postChemicalSpaceVisibility(visibilityRows);
    // The inspector keeps the last row on screen while the user types, so a new
    // substructure query has to reach its drawing without another hover.
    repostInspectorRow(cfg);
    return rendered;
  }

  function chemicalSpaceGridFiltersActive() {
    return !!state.query.trim()
      || !!state.smarts.trim()
      || remoteTableColumnFilters().length > 0
      || clientRowFiltersActive()
      || mergedDescriptorFilters().length > 0
      || mergedAnalysisFilters().length > 0;
  }

  function postChemicalSpaceVisibility(rows) {
    state.chemicalSpaceVisibilityRequest = null;
    if (!chemicalSpaceGridFiltersActive()) {
      state.lastChemicalSpaceVisibility = { kind: 'all' };
      if (state.chemicalSpaceVisibilitySubscribers.size) post('chemicalSpaceVisibilityChanged', '', state.lastChemicalSpaceVisibility);
      return;
    }
    const sourceRecordIds = [];
    for (const row of rows) {
      if (sourceRecordIds.length >= GRID_SELECTION_BRIDGE_LIMIT) break;
      const index = Number(row?.index);
      if (Number.isSafeInteger(index) && index >= 0) sourceRecordIds.push(index);
    }
    state.lastChemicalSpaceVisibility = { kind: 'filtered', sourceRecordIds };
    if (state.chemicalSpaceVisibilitySubscribers.size) post('chemicalSpaceVisibilityChanged', '', state.lastChemicalSpaceVisibility);
  }

  function updateRemoteChemicalSpaceVisibility(result, cfg, token) {
    if (!chemicalSpaceGridFiltersActive() || state.rows.length >= state.totalRows) {
      postChemicalSpaceVisibility(state.rows);
      return;
    }
    const pageRows = Array.isArray(result.rows) ? result.rows : [];
    state.lastChemicalSpaceVisibility = null;
    state.chemicalSpaceVisibilityRequest = {
      token, sort: state.sort || 'index', offset: pageRows.length,
      total: Number(result.totalRows || 0),
      sourceRecordIds: pageRows.map(row => Number(row.index)).filter(index => Number.isSafeInteger(index) && index >= 0)
    };
    requestChemicalSpaceVisibility(cfg);
  }

  function requestChemicalSpaceVisibility(cfg) {
    if (!state.chemicalSpaceVisibilitySubscribers.size) return;
    if (state.lastChemicalSpaceVisibility) {
      post('chemicalSpaceVisibilityChanged', '', state.lastChemicalSpaceVisibility);
      return;
    }
    const request = state.chemicalSpaceVisibilityRequest;
    if (!request || request.token !== state.dataToken || state.chemicalSpaceVisibilityScanning) return;
    void collectRemoteChemicalSpaceVisibility(cfg, request);
  }

  // Fetch the remaining IDs only while a map consumes them. Continue after the
  // already fetched page, in the same order, to avoid duplicate page transfers.
  async function collectRemoteChemicalSpaceVisibility(cfg, request) {
    const generation = ++state.chemicalSpaceVisibilityGeneration;
    state.chemicalSpaceVisibilityScanning = true;
    try {
      const sourceRecordIds = request.sourceRecordIds.slice(0, GRID_SELECTION_BRIDGE_LIMIT);
      let offset = request.offset;
      let total = request.total;
      const limit = Math.max(120, loadBatchSize(cfg));
      while (offset < total && sourceRecordIds.length < GRID_SELECTION_BRIDGE_LIMIT) {
        if (request.token !== state.dataToken || generation !== state.chemicalSpaceVisibilityGeneration
          || !state.chemicalSpaceVisibilitySubscribers.size) return;
        const result = await hostRequest('gridFetchPage', gridFetchPayload({
          query: state.query || '',
          sort: request.sort,
          offset,
          limit
        }));
        const pageRows = Array.isArray(result.rows) ? result.rows : [];
        total = Number(result.totalRows || 0);
        for (const row of pageRows) {
          const index = Number(row?.index);
          if (Number.isSafeInteger(index) && index >= 0) sourceRecordIds.push(index);
          if (sourceRecordIds.length >= GRID_SELECTION_BRIDGE_LIMIT) break;
        }
        offset += pageRows.length;
        if (!pageRows.length || sourceRecordIds.length >= GRID_SELECTION_BRIDGE_LIMIT) break;
      }
      if (request.token !== state.dataToken || generation !== state.chemicalSpaceVisibilityGeneration
        || !state.chemicalSpaceVisibilitySubscribers.size) return;
      state.lastChemicalSpaceVisibility = { kind: 'filtered', sourceRecordIds };
      post('chemicalSpaceVisibilityChanged', '', state.lastChemicalSpaceVisibility);
    } catch (_) {
      // Keep the previous visibility rather than flashing everything visible.
    } finally {
      if (generation === state.chemicalSpaceVisibilityGeneration) state.chemicalSpaceVisibilityScanning = false;
    }
  }

  function filterByChemicalSpaceSelection(rows) {
    if (!state.chemicalSpaceFilterActive) return rows;
    return rows.filter(row => state.selected.has(Number(row.index)));
  }

  function resetGridWindowForNewResultSet() {
    cancelVirtualWindowRender();
    state.windowStart = 0;
    state.windowEnd = 0;
    state.renderedCount = 0;
    state.visibleCount = 0;
    const grid = document.getElementById('grid');
    if (!grid) return;
    const top = grid.getBoundingClientRect().top + scrollTop();
    if (scrollTop() > top) window.scrollTo({ top, left: window.scrollX || 0, behavior: 'auto' });
  }

  function filterByDescriptorControls(rows) {
    if (!state.descriptorFilters.length) return rows;
    return rows.filter(row => state.descriptorFilters.every(filter => {
      const value = descriptorNumericValue(row.descriptors?.[filter.id]);
      if (!Number.isFinite(value)) return false;
      if (Number.isFinite(filter.min) && value < filter.min) return false;
      if (Number.isFinite(filter.max) && value > filter.max) return false;
      return true;
    }));
  }

  function filterByTableColumnControls(rows) {
    const filters = Object.entries(state.tableColumnFilters || {});
    const list = state.rowListFilter?.indexes;
    if (!filters.length && !list) return rows;
    return rows.filter(row => (!list || list.has(Number(row.index)))
      && filters.every(([columnId, filter]) => tableColumnFilterMatches(row, columnId, filter)));
  }

  // Row lists are named selections the host keeps per document. The grid only
  // ever sees the rows of one: to select them, to show nothing else, or to
  // export them. Showing a list is a filter of its own - it survives a change
  // of selection, which is what tells it apart from the selection it was saved from.
  function applyRowListCommand(body, cfg) {
    const indexes = (Array.isArray(body.indexes) ? body.indexes : [])
      .slice(0, GRID_SELECTION_BRIDGE_LIMIT).map(Number)
      .filter(index => Number.isSafeInteger(index) && index >= 0);
    if (body.action === 'filter') {
      state.rowListFilter = body.id && indexes.length
        ? { id: String(body.id), name: String(body.name || '').slice(0, 120), indexes: new Set(indexes) }
        : null;
      void refresh(cfg);
      return;
    }
    if (!capabilities(cfg).selection || !indexes.length) return;
    const wasFilteringSelection = state.chemicalSpaceFilterActive;
    state.selected = new Set(indexes);
    state.chemicalSpaceFilterActive = false;
    state.selectionAnchorIndex = indexes[indexes.length - 1];
    if (wasFilteringSelection) void refresh(cfg);
    else {
      syncRenderedSelection();
      updateChrome(cfg);
    }
    // The export commands take the selection, so the list is what they write.
    if (body.action === 'export-csv' && capabilities(cfg).export) void exportCSV(cfg);
    else if (body.action === 'export-smiles' && capabilities(cfg).export) void exportSmiles(cfg);
  }

  // A cleared bound is stored as an empty string, and Number('') is 0, so the
  // bounds have to be read as "blank means unbounded" rather than coerced.
  function tableColumnFilterBound(value) {
    const text = String(value ?? '').trim();
    return text ? Number(text) : NaN;
  }

  function tableColumnFilterMatches(row, columnId, filter) {
    if (!filter) return true;
    if (filter.type === 'number') {
      const value = tableColumnNumericValue(row, columnId);
      if (!Number.isFinite(value)) return false;
      const min = tableColumnFilterBound(filter.min);
      const max = tableColumnFilterBound(filter.max);
      if (Number.isFinite(min) && value < min) return false;
      if (Number.isFinite(max) && value > max) return false;
      return true;
    }
    const display = tableColumnDisplayValue(row, columnId);
    // A category filter keeps the rows whose cell is one of the picked values;
    // the empty string among them stands for the empty cells.
    if (filter.values?.length && !filter.values.includes(display.trim())) return false;
    const text = String(filter.text || '').trim().toLowerCase();
    if (!text) return true;
    return display.toLowerCase().includes(text);
  }

  // The collection database filters a page by "contains" and by number range.
  // A list of picked values and a row list are not something it evaluates, so
  // on a paged collection those filters are applied here to the pages as they
  // are walked.
  function clientRowFiltersActive() {
    return state.rowListFilter !== null
      || Object.values(state.tableColumnFilters || {}).some(filter => filter?.values?.length > 0);
  }

  function rowPassesClientFilters(row) {
    if (state.rowListFilter && !state.rowListFilter.indexes.has(Number(row.index))) return false;
    for (const [columnId, filter] of Object.entries(state.tableColumnFilters || {})) {
      if (filter?.values?.length && !filter.values.includes(tableColumnDisplayValue(row, columnId).trim())) return false;
    }
    return true;
  }

  function filterBySMARTS(rows) {
    state.smartsError = '';
    state.smartsMatches = new Map();
    const pattern = state.smarts.trim();
    if (!pattern) return rows;
    if (!state.rdkit || typeof state.rdkit.get_qmol !== 'function') {
      state.smartsError = 'This RDKit build does not support SMARTS queries.';
      return rows;
    }

    let qmol = null;
    try {
      qmol = state.rdkit.get_qmol(pattern);
      if (!qmol || (typeof qmol.is_valid === 'function' && !qmol.is_valid())) throw new Error('invalid SMARTS');
      const matches = [];
      for (const row of rows) {
        const match = substructureMatch(row, qmol);
        if (!match) continue;
        state.smartsMatches.set(Number(row.index), match);
        matches.push(row);
      }
      return matches;
    } catch (error) {
      state.smartsError = error?.message || String(error);
      return rows;
    } finally {
      try { qmol?.delete?.(); } catch (_) {}
    }
  }

  function substructureMatch(row, qmol) {
    let mol = null;
    try {
      mol = state.rdkit.get_mol(row.molblock || row.smiles || '');
      if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) return null;
      return molSubstructureMatch(mol, qmol);
    } catch (_) {
      return null;
    } finally {
      try { mol?.delete?.(); } catch {}
    }
  }

  function molSubstructureMatch(mol, qmol) {
    const raw = mol.get_substruct_match(qmol);
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
    const atoms = Array.isArray(parsed?.atoms) ? parsed.atoms.filter(Number.isInteger) : [];
    const bonds = Array.isArray(parsed?.bonds) ? parsed.bonds.filter(Number.isInteger) : [];
    return atoms.length ? { atoms, bonds } : null;
  }

  function compare(a, b, key) {
    const descending = key.startsWith('desc:');
    if (descending) key = key.slice(5);
    const numeric = key.startsWith('numeric:') || key === 'index';
    if (key.startsWith('numeric:')) key = key.slice(8);
    const get = row => key.startsWith('prop:') ? (row.props || {})[key.slice(5)]
      : key.startsWith('analysis:') ? analysisDisplayValue(row.analyses?.[key.slice(9)]) : row[key];
    const left = get(a), right = get(b);
    const missing = value => value == null || String(value).trim() === '' || (numeric && !Number.isFinite(Number(value)));
    if (missing(left) !== missing(right)) return missing(left) ? 1 : -1;
    const result = numeric ? (Number(left) - Number(right))
      : String(left ?? '').localeCompare(String(right ?? ''), undefined, { numeric: true, sensitivity: 'base' });
    return (descending ? -result : result) || Number(a.index) - Number(b.index);
  }

  function compareWithDescriptorSort(a, b) {
    if (state.descriptorSort?.id) {
      const left = descriptorNumericValue(a.descriptors?.[state.descriptorSort.id]);
      const right = descriptorNumericValue(b.descriptors?.[state.descriptorSort.id]);
      const leftFinite = Number.isFinite(left);
      const rightFinite = Number.isFinite(right);
      if (leftFinite && rightFinite && left !== right) {
        return state.descriptorSort.direction === 'desc' ? right - left : left - right;
      }
      if (leftFinite !== rightFinite) return leftFinite ? -1 : 1;
    }
    return compare(a, b, state.sort);
  }

  function descriptorNumericValue(value) {
    if (!value || value.errorText || value.missingKind) return Number.NaN;
    const numeric = Number(value.value);
    return Number.isFinite(numeric) ? numeric : Number.NaN;
  }

  function initInfiniteLoading(cfg) {
    const sentinel = document.getElementById('load-sentinel');
    if (!sentinel) return;
    state.loadObserver?.disconnect?.();
    if (typeof IntersectionObserver === 'function') {
      state.loadObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) loadMore(cfg);
      }, { root: null, rootMargin: `${GRID_LOAD_AHEAD_PX}px 0px` });
      state.loadObserver.observe(sentinel);
    }
    if (state.scrollHandler) window.removeEventListener('scroll', state.scrollHandler);
    state.scrollHandler = () => handleGridScroll(cfg);
    window.addEventListener('scroll', state.scrollHandler, { passive: true });
    if (state.resizeHandler) window.removeEventListener('resize', state.resizeHandler);
    if (state.resizeTimer) window.clearTimeout(state.resizeTimer);
    state.resizeTimer = 0;
    // CSS keeps the toolbar and existing cards responsive during a panel drag.
    // Re-windowing walks the cards and can redraw structures, so measure only
    // after the gesture settles rather than competing with each pointer frame.
    state.resizeHandler = () => {
      if (state.resizeTimer) window.clearTimeout(state.resizeTimer);
      state.resizeTimer = window.setTimeout(() => {
        state.resizeTimer = 0;
        updateVirtualGridMetrics();
        scheduleVirtualWindowRender(cfg);
        updateGridRailActive();
        updateTableHeaderStick();
        maybeLoadMore(cfg);
      }, 120);
    };
    window.addEventListener('resize', state.resizeHandler, { passive: true });
  }

  function handleGridScroll(cfg) {
    scheduleGridPresentation();
    updateGridToolbarCondensed();
    scheduleVirtualWindowRender(cfg);
    maybeLoadMore(cfg);
    updateTableHeaderStick();
  }

  function updateGridToolbarCondensed() {
    document.getElementById('grid-controls')?.classList.toggle('buret-grid-controls-condensed', scrollTop() > 24);
  }

  function hasMoreRows() {
    if (state.remoteMode) return state.visibleCount < state.rows.length || state.rows.length < state.totalRows || state.indexing;
    return false;
  }

  function maybeLoadMore(cfg) {
    if (!hasMoreRows()) return;
    const sentinel = document.getElementById('load-sentinel');
    const rect = sentinel?.getBoundingClientRect();
    if (!rect || rect.top <= window.innerHeight + GRID_LOAD_AHEAD_PX) loadMore(cfg);
  }

  async function render(cfg, { visibleCount } = {}) {
    const token = ++state.token;
    const grid = document.getElementById('grid');
    cancelVirtualWindowRender();
    resetRdkitCardObserver();
    resetXyzrenderCardObserver();
    resetCardRenderQueues();
    root.querySelector('.buret-grid-molecule-context-menu')?.remove();
    grid.innerHTML = '';
    state.renderedCount = 0;
    state.windowStart = 0;
    state.windowEnd = 0;
    state.visibleCount = Number.isSafeInteger(visibleCount) && visibleCount >= 0
      ? Math.min(visibleCount, state.rows.length)
      : state.remoteMode ? Math.min(loadBatchSize(cfg), state.rows.length) : state.rows.length;
    if (!state.rows.length) {
      grid.innerHTML = '<div class="buret-empty">No molecules match this search.</div>';
      updateChrome(cfg);
      postGridReady(cfg);
      return;
    }
    await renderVirtualWindow(cfg, token, { force: true });
  }

  async function loadMore(cfg) {
    if (state.restoringGridPresentation) return;
    if (state.remoteMode) {
      await loadMoreRemote(cfg);
      return;
    }
    if (state.rendering) {
      state.pendingLoad = hasMoreRows();
      return;
    }
    if (!hasMoreRows()) return;
    state.visibleCount = state.remoteMode
      ? Math.min(state.rows.length, state.visibleCount + loadBatchSize(cfg))
      : state.rows.length;
    await renderVirtualWindow(cfg, state.token, { force: true });
  }

  async function refreshRemote(cfg) {
    const token = ++state.dataToken;
    const loadToken = ++state.remoteLoadToken;
    state.token += 1;
    state.chemicalSpaceVisibilityGeneration += 1;
    state.chemicalSpaceVisibilityScanning = false;
    state.chemicalSpaceVisibilityRequest = null;
    state.lastChemicalSpaceVisibility = null;
    state.smartsError = '';
    state.smartsMatches = new Map();
    state.rows = [];
    invalidateTableColumnCatalog();
    state.totalRows = 0;
    state.renderedCount = 0;
    state.visibleCount = 0;
    const grid = document.getElementById('grid');
    if (grid) grid.innerHTML = '';
    state.remoteLoading = true;
    updateChrome(cfg);
    try {
      if (state.smarts.trim()) {
        const matches = (await scanRemoteBySMARTS(cfg, token)).filter(rowPassesClientFilters);
        if (token !== state.dataToken) return;
        if (!shouldFallbackSMARTSToTextSearch()) {
          state.rows = matches;
          invalidateTableColumnCatalog();
          state.totalRows = matches.length;
          state.visibleCount = Math.min(loadBatchSize(cfg), state.rows.length);
          await renderVirtualWindow(cfg, state.token, { force: true });
          postChemicalSpaceVisibility(state.rows);
          return;
        }
        state.smartsError = '';
        state.smartsMatches = new Map();
      }
      const result = await hostRequest('gridFetchPage', gridFetchPayload({
        query: state.query || '',
        sort: state.sort || 'index',
        offset: 0,
        limit: loadBatchSize(cfg)
      }));
      if (token !== state.dataToken) return;
      state.rows = applyVirtualGridEdits(await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg));
      invalidateTableColumnCatalog();
      applyGridPageState(result);
      state.visibleCount = Math.min(loadBatchSize(cfg), state.rows.length);
      await renderVirtualWindow(cfg, state.token, { force: true });
      scheduleIndexPoll(cfg);
      updateRemoteChemicalSpaceVisibility(result, cfg, token);
    } catch (error) {
      if (token !== state.dataToken) return;
      const message = error?.message || String(error);
      setStatus(message, 'error');
    } finally {
      if (loadToken === state.remoteLoadToken) {
        state.remoteLoading = false;
        syncGridEditControls();
      }
    }
  }

  // A chemical-space lasso can select molecules far past the loaded window, so
  // filtering the fetched rows alone showed a handful of the selection. Page
  // through the collection like the SMARTS scan does and keep every selected row.
  // The same walk serves the filters only the grid can evaluate - a category
  // filter's picked values - with or without a selection to keep to.
  async function refreshRemoteChemicalSpaceSelection(cfg) {
    const token = ++state.dataToken;
    const loadToken = ++state.remoteLoadToken;
    state.token += 1;
    const wanted = state.chemicalSpaceFilterActive ? new Set([...state.selected].map(Number)) : null;
    state.smartsError = '';
    state.smartsMatches = new Map();
    state.rows = [];
    invalidateTableColumnCatalog();
    state.totalRows = 0;
    state.renderedCount = 0;
    state.visibleCount = 0;
    const grid = document.getElementById('grid');
    if (grid) grid.innerHTML = '';
    updateChrome(cfg);
    try {
      state.remoteLoading = true;
      const matches = [];
      let offset = 0;
      let total = null;
      const limit = Math.max(120, loadBatchSize(cfg));
      while ((total === null || offset < total) && (!wanted || matches.length < wanted.size)) {
        if (token !== state.dataToken) return;
        const result = await hostRequest('gridFetchPage', gridFetchPayload({
          query: state.query || '',
          sort: state.sort || 'index',
          offset,
          limit
        }));
        const pageRows = applyVirtualGridEdits(await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg));
        if (token !== state.dataToken) return;
        applyGridPageState(result);
        total = Number(result.totalRows || 0);
        for (const row of pageRows) {
          if ((!wanted || wanted.has(Number(row.index))) && rowPassesClientFilters(row)) matches.push(row);
        }
        offset += Math.max(pageRows.length, Number(result.rows?.length || 0));
        if (!result.rows?.length) break;
        setStatus(wanted
          ? `[grid] Loading selection ${matches.length.toLocaleString()} / ${wanted.size.toLocaleString()} molecules...`
          : `[grid] Filtering ${Math.min(offset, total).toLocaleString()} / ${total.toLocaleString()} rows...`);
      }
      if (token !== state.dataToken) return;
      state.rows = matches;
      invalidateTableColumnCatalog();
      state.totalRows = matches.length;
      state.visibleCount = Math.min(loadBatchSize(cfg), state.rows.length);
      await renderVirtualWindow(cfg, state.token, { force: true });
      // A lasso's own selection must not feed back into the map; a filter does.
      if (!wanted) postChemicalSpaceVisibility(matches);
      setStatus(wanted
        ? `[grid] Showing ${matches.length.toLocaleString()} selected molecule${matches.length === 1 ? '' : 's'}.`
        : `[grid] Showing ${matches.length.toLocaleString()} of ${Number(total || 0).toLocaleString()} rows.`);
    } catch (error) {
      if (token !== state.dataToken) return;
      const message = error?.message || String(error);
      setStatus(message, 'error');
    } finally {
      if (loadToken === state.remoteLoadToken) {
        state.remoteLoading = false;
        syncGridEditControls();
      }
    }
  }

  async function scanRemoteBySMARTS(cfg, token) {
    const pattern = state.smarts.trim();
    if (!pattern) return [];
    if (!state.rdkit || typeof state.rdkit.get_qmol !== 'function') {
      state.smartsError = 'This RDKit build does not support SMARTS queries.';
      return [];
    }
    let qmol = null;
    try {
      qmol = state.rdkit.get_qmol(pattern);
      if (!qmol || (typeof qmol.is_valid === 'function' && !qmol.is_valid())) throw new Error('invalid SMARTS');
      const matches = [];
      let offset = 0;
      let total = null;
      const limit = Math.max(120, loadBatchSize(cfg));
      while (total === null || offset < total) {
        if (token !== state.dataToken) return matches;
        const result = await hostRequest('gridFetchPage', gridFetchPayload({
          query: '',
          sort: state.sort || 'index',
          offset,
          limit
        }));
        const pageRows = await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg);
        if (token !== state.dataToken) return [];
        applyGridPageState(result);
        total = Number(result.totalRows || 0);
        for (const row of pageRows) {
          const match = substructureMatch(row, qmol);
          if (!match) continue;
          state.smartsMatches.set(Number(row.index), match);
          matches.push(row);
        }
        offset += pageRows.length;
        if (!pageRows.length) break;
        setStatus(`[grid] SMARTS scan ${Math.min(offset, total).toLocaleString()} / ${total.toLocaleString()} rows...`);
      }
      return matches;
    } catch (error) {
      if (token === state.dataToken) state.smartsError = error?.message || String(error);
      return [];
    } finally {
      try { qmol?.delete?.(); } catch (_) {}
    }
  }

  function prefetchInitialXyzrenderCards(cfg) {
    if (state.xyzrenderInitialPrefetched || !state.rows.length
      || cfg.appViewer !== true || cfg.gridDataMode !== 'bridge'
      || !effectiveMolecularGrid(cfg)
      || (state.viewMode === 'cards' && state.cardRenderer === 'xyzrender')) return;
    state.xyzrenderInitialPrefetched = true;
    // Prepare only the initial screen, not the collection. The normal queue and
    // content/style keys let an immediate switch join the same in-flight work.
    // Foreground requests keep priority over these unmounted targets.
    for (const row of state.rows.slice(0, 24)) {
      const record = gridDragRecord(row);
      if (!record || record.inputExtension === 'rxn') continue;
      enqueueXyzrenderCard(row, cfg, record, xyzrenderCardKey(row, record), null);
    }
  }

  function pumpXyzrenderCardQueue() {
    const cfg = config();
    if (cfg.appViewer === true && cfg.gridDataMode === 'bridge') {
      scheduleXyzrenderCardBatchQueue();
      return;
    }
    while (state.xyzrenderCardsRunning < XYZRENDER_CARD_CONCURRENCY && state.xyzrenderCardQueue.length) {
      sortXyzrenderCardQueue();
      const job = state.xyzrenderCardQueue.shift();
      state.xyzrenderCardsRunning++;
      void requestXyzrenderCard(job.row, job.cfg, job.record, job.key).finally(() => {
        state.xyzrenderCardsRunning--;
        pumpXyzrenderCardQueue();
      });
    }
  }

  function scheduleXyzrenderCardBatchQueue() {
    if (
      state.xyzrenderBatchesRunning >= xyzrenderCardBatchConcurrency()
      || state.xyzrenderBatchTimer
      || !state.xyzrenderCardQueue.length
    ) return;
    state.xyzrenderBatchTimer = window.setTimeout(() => {
      state.xyzrenderBatchTimer = 0;
      pumpXyzrenderCardBatchQueue();
    }, XYZRENDER_CARD_BATCH_DELAY_MS);
  }

  function pumpXyzrenderCardBatchQueue() {
    if (!state.xyzrenderCardQueue.length) return;
    const concurrency = xyzrenderCardBatchConcurrency();
    while (
      state.xyzrenderBatchesRunning < concurrency
      && state.xyzrenderCardQueue.length
    ) {
      const jobs = takeXyzrenderCardBatchJobs();
      if (!jobs.length) return;
      state.xyzrenderBatchesRunning++;
      void requestXyzrenderCardBatch(jobs).finally(() => {
        state.xyzrenderBatchesRunning = Math.max(0, state.xyzrenderBatchesRunning - 1);
        scheduleXyzrenderCardBatchQueue();
      });
    }
  }

  function xyzrenderCardBatchConcurrency() {
    // One native batch already owns a worker pool. Starting several pools at
    // once starves later cards and used to turn a quick jump to the end of a
    // collection into permanent 15-second timeout tiles.
    return XYZRENDER_CARD_BATCH_MIN_CONCURRENCY;
  }

  function takeXyzrenderCardBatchJobs() {
    sortXyzrenderCardQueue();
    const batchLimit = state.xyzrenderCardCache?.size < 4
      ? Math.min(4, XYZRENDER_CARD_BATCH_SIZE)
      : XYZRENDER_CARD_BATCH_SIZE;
    const visible = [];
    const deferred = [];
    for (const job of state.xyzrenderCardQueue) {
      if (visible.length < batchLimit && cardRenderPriority(job.target) === 0) {
        visible.push(job);
      } else {
        deferred.push(job);
      }
    }
    const jobs = visible.length ? visible : deferred.splice(0, batchLimit);
    if (!jobs.length) return;
    const selected = new Set(jobs);
    state.xyzrenderCardQueue = state.xyzrenderCardQueue.filter(job => !selected.has(job));
    return jobs;
  }

  async function loadMoreRemote(cfg) {
    if (state.searchTimer) return;
    if (state.remoteLoading) {
      state.pendingLoad = true;
      return;
    }
    if (!hasMoreRows()) return;
    if (state.visibleCount < state.rows.length) {
      state.visibleCount = Math.min(state.rows.length, state.visibleCount + loadBatchSize(cfg));
      await renderVirtualWindow(cfg, state.token, { force: true });
      return;
    }
    const token = state.dataToken;
    const loadToken = ++state.remoteLoadToken;
    state.remoteLoading = true;
    try {
      const result = await hostRequest('gridFetchPage', gridFetchPayload({
        query: state.query || '',
        sort: state.sort || 'index',
        offset: state.rows.length,
        limit: loadBatchSize(cfg)
      }));
      if (token !== state.dataToken) return;
      const nextRows = applyVirtualGridEdits(await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg));
      applyGridPageState(result);
      state.rows.push(...nextRows);
      if (nextRows.length) invalidateTableColumnCatalog();
      state.visibleCount = Math.min(state.rows.length, state.visibleCount + loadBatchSize(cfg));
      await renderVirtualWindow(cfg, state.token, { force: true });
      // No self-chaining here: renderVirtualWindow drains state.pendingLoad and
      // calls maybeLoadMore, so the next page is fetched when the viewport (or a
      // rail jump) actually needs it. Chaining unconditionally loaded the whole
      // collection into the iframe heap.
      if (!nextRows.length && state.indexing) scheduleIndexPoll(cfg);
    } catch (error) {
      if (token !== state.dataToken) return;
      setStatus(error?.message || String(error), 'error');
    } finally {
      if (loadToken === state.remoteLoadToken) {
        state.remoteLoading = false;
        syncGridEditControls();
      }
    }
  }

  function applyVirtualGridEdits(rows) {
    return rows
      .filter(row => !state.hiddenRows.has(Number(row.index)))
      .map(row => {
        const index = Number(row.index);
        const patch = state.rowPatches.get(index);
        const merged = patch
          ? {
            ...row,
            name: patch.name,
            molblock: patch.molblock,
            smiles: patch.smiles,
            props: patch.props || row.props || {}
          }
          : row;
        return applyColumnValueRanges(stripDeletedPropColumns(merged));
      });
  }

  // Delete Columns rides the same virtual layer as row edits: the props stay in
  // the source rows and disappear from every view and every save until the
  // collection is materialized, so Undo can bring a column back whole.
  function stripDeletedPropColumns(row) {
    if (!state.deletedPropColumns.size) return row;
    const props = row.props || {};
    const kept = {};
    let removed = false;
    for (const [key, value] of Object.entries(props)) {
      if (state.deletedPropColumns.has(key)) { removed = true; continue; }
      kept[key] = value;
    }
    return removed ? { ...row, props: kept } : row;
  }

  function materializeRemoteCollectionRows(rows) {
    const materialized = applyVirtualGridEdits(rows);
    const includedIndexes = new Set(materialized.map(row => Number(row.index)));
    for (const row of applyVirtualGridEdits(state.insertedRows)) {
      const index = Number(row.index);
      if (includedIndexes.has(index)) continue;
      includedIndexes.add(index);
      materialized.push(row);
    }
    return materialized;
  }

  function currentLocalCollectionRows() {
    return applyVirtualGridEdits(state.all);
  }

  function cancelVirtualWindowRender() {
    if (!state.virtualFrame) return;
    window.cancelAnimationFrame(state.virtualFrame);
    state.virtualFrame = 0;
  }

  function scheduleVirtualWindowRender(cfg) {
    if (state.virtualFrame || state.rendering || !state.rows.length) return;
    state.virtualFrame = window.requestAnimationFrame(() => {
      state.virtualFrame = 0;
      void renderVirtualWindow(cfg, state.token);
    });
  }

  function handleTableColumnScroll(wrapper, cfg) {
    const next = Math.max(0, Math.round(wrapper.scrollLeft || 0));
    if (next === state.tableScrollLeft) return;
    state.tableScrollLeft = next;
    scheduleGridPresentation();
    if (state.tableColumnScrollFrame || state.rendering || !state.rows.length) return;
    state.tableColumnScrollFrame = window.requestAnimationFrame(() => {
      state.tableColumnScrollFrame = 0;
      const columns = tableColumnWindow(tableVisibleColumns(tableColumnCatalog()));
      if (wrapper.dataset.columnWindow === columns.windowColumns.map(column => column.id).join('|')) {
        startVisibleRdkitCards();
        return;
      }
      void renderVirtualWindow(cfg, state.token, { force: true });
    });
  }

  function handleTableWheel(event, wrapper, cfg) {
    const maxScrollLeft = Math.max(0, wrapper.scrollWidth - wrapper.clientWidth);
    if (maxScrollLeft <= 0) return;
    const deltaX = Number(event.deltaX) || 0;
    const deltaY = Number(event.deltaY) || 0;
    const shouldScrollHorizontally = Math.abs(deltaX) > Math.abs(deltaY) || event.shiftKey;
    if (!shouldScrollHorizontally) return;
    const delta = Math.abs(deltaX) > 0 ? deltaX : deltaY;
    const next = Math.max(0, Math.min(maxScrollLeft, wrapper.scrollLeft + delta));
    if (next === wrapper.scrollLeft) return;
    event.preventDefault();
    wrapper.scrollLeft = next;
    handleTableColumnScroll(wrapper, cfg);
  }

  // Invalid records remain source rows for tables, analysis and export. Only
  // the molecular view omits them; raw paging offsets must never change.
  const invalidCardSources = new WeakMap();

  function omitInvalidCard(row) {
    const source = row.molblock || row.smiles || '';
    const changed = !invalidCardSources.has(row) || invalidCardSources.get(row) !== source;
    invalidCardSources.set(row, source);
    if (changed && state.viewMode !== 'table') {
      requestAnimationFrame(() => { void renderVirtualWindow(safeConfig(), state.token, { force: true }); });
    }
  }

  function cardViewRows(rows) {
    if (state.viewMode === 'table') return rows;
    return rows.filter(row => !invalidCardSources.has(row)
      || invalidCardSources.get(row) !== (row.molblock || row.smiles || ''));
  }

  async function renderVirtualWindow(cfg, token, options = {}) {
    const grid = document.getElementById('grid');
    if (!grid || token !== state.token) return;
    if (state.rendering) {
      state.pendingRender = true;
      return;
    }
    const startedAt = nowMs();
    const range = virtualWindowRange(grid);
    if (!options.force && range.start === state.windowStart && range.end === state.windowEnd) {
      updateGridRailActive();
      return;
    }
    state.rendering = true;
    try {
      resetRdkitCardObserver();
      resetXyzrenderCardObserver();
      resetCardRenderQueues();
      const fragment = document.createDocumentFragment();
      const cards = [];
      const rows = cardViewRows(state.rows.slice(0, state.visibleCount)).slice(range.start, range.end);
      if (state.viewMode === 'table') {
        fragment.appendChild(gridTable(rows, cfg, range));
        grid.replaceChildren(fragment);
        restoreTableScrollPosition(grid);
        requestAnimationFrame(startVisibleRdkitCards);
        updateTableHeaderStick();
        state.windowStart = range.start;
        state.windowEnd = range.end;
        state.renderedCount = Math.max(0, range.end - range.start);
        updateVirtualGridMetrics();
        updateChrome(cfg);
        scrollPendingGridRow();
        maybeLoadMoreForRenderedRange(cfg, range);
        postGridReady(cfg);
        emitGridPerfMetric(cfg, 'window-render', startedAt, { force: true });
        if (status && !window.BuretteDebug) status.classList.add('hidden');
        return;
      }
      if (range.topHeight > 0) fragment.appendChild(gridSpacer('top', range.topHeight));
      for (const row of rows) {
        if (token !== state.token) return;
        const nextCard = card(row, cfg);
        cards.push({ row, card: nextCard });
        fragment.appendChild(nextCard);
      }
      if (range.bottomHeight > 0) fragment.appendChild(gridSpacer('bottom', range.bottomHeight));
      grid.replaceChildren(fragment);
      for (const { row, card: nextCard } of cards) {
        scheduleRdkitCard(nextCard, row);
        scheduleXyzrenderCard(nextCard, row, cfg);
      }
      requestAnimationFrame(startVisibleRdkitCards);
      state.windowStart = range.start;
      state.windowEnd = range.end;
      state.renderedCount = Math.max(0, range.end - range.start);
      updateVirtualGridMetrics();
      updateChrome(cfg);
      scrollPendingGridRow();
      maybeLoadMoreForRenderedRange(cfg, range);
      postGridReady(cfg);
      emitGridPerfMetric(cfg, 'window-render', startedAt, { force: true });
      if (status && !window.BuretteDebug) status.classList.add('hidden');
    } finally {
      state.rendering = false;
      if (token === state.token) {
        if (state.pendingRender) {
          state.pendingRender = false;
          requestAnimationFrame(() => {
            void renderVirtualWindow(cfg, token, { force: true });
            maybeLoadMore(cfg);
          });
          return;
        }
        prefetchInitialXyzrenderCards(cfg);
        if (state.pendingLoad) {
          state.pendingLoad = false;
          loadMore(cfg);
        } else {
          requestAnimationFrame(() => {
            scheduleVirtualWindowRender(cfg);
            maybeLoadMore(cfg);
          });
        }
      }
    }
  }

  // The horizontal scroll box around the table makes CSS position:sticky
  // useless against the window's vertical scroll (the wrap, not the window,
  // is the header cells' nearest scroll container), so the header is pinned
  // by hand: every scroll translates the thead down to sit flush under the
  // sticky toolbar.
  function updateTableHeaderStick() {
    const head = document.querySelector('.buret-grid-table thead');
    if (!head) return;
    const table = head.closest('table');
    if (!table) return;
    // Pin under the toolbar while it is on screen, at the viewport top once
    // it has scrolled away.
    const toolbar = document.querySelector('.buret-grid-toolbar');
    const stickTop = Math.max(0, toolbar ? toolbar.getBoundingClientRect().bottom : 0);
    const tableRect = table.getBoundingClientRect();
    const headHeight = head.getBoundingClientRect().height;
    const maxOffset = Math.max(0, tableRect.height - headHeight);
    const offset = Math.min(maxOffset, Math.max(0, stickTop - tableRect.top));
    head.style.transform = offset > 0 ? `translateY(${Math.round(offset)}px)` : '';
  }

  function restoreTableScrollPosition(grid) {
    const wrapper = grid?.querySelector?.('.buret-grid-table-wrap');
    if (!wrapper) return;
    const left = Math.max(0, Number(state.tableScrollLeft) || 0);
    wrapper.scrollLeft = left;
    window.requestAnimationFrame(() => {
      const current = grid?.querySelector?.('.buret-grid-table-wrap');
      if (current) current.scrollLeft = left;
    });
  }

  function gridSpacer(position, height) {
    const spacer = document.createElement('div');
    spacer.className = `buret-grid-spacer buret-grid-spacer-${position}`;
    spacer.style.height = `${Math.max(0, Math.round(height))}px`;
    spacer.setAttribute('aria-hidden', 'true');
    return spacer;
  }

  function maybeLoadMoreForRenderedRange(cfg, range) {
    if (!hasMoreRows() || state.remoteLoading) return;
    if (range.end >= Math.max(0, cardViewRows(state.rows.slice(0, state.visibleCount)).length - GRID_WINDOW_OVERSCAN_ROWS)) {
      window.setTimeout(() => loadMore(cfg), 0);
    }
  }

  function virtualWindowRange(grid) {
    updateVirtualGridMetrics();
    const visibleRows = cardViewRows(state.rows.slice(0, state.visibleCount)).length;
    if (!visibleRows) return { start: 0, end: 0, topHeight: 0, bottomHeight: 0 };
    const columns = Math.max(1, state.estimatedColumnCount);
    const totalGridRows = Math.ceil(visibleRows / columns);
    const gridTop = grid.getBoundingClientRect().top + scrollTop();
    const viewportTop = Math.max(0, scrollTop() - gridTop);
    const viewportBottom = viewportTop + viewportHeight();
    const rowHeight = estimatedRowStride();
    // A wider pane packs the rows into fewer grid rows while the scroll offset
    // still points into the old, taller layout. Clamping keeps the last screen
    // of cards in the window; otherwise it lands past the end, renders nothing,
    // and the top spacer holds the page height so the scroll never clamps back.
    const tailGridRows = Math.ceil(viewportHeight() / rowHeight) + GRID_WINDOW_OVERSCAN_ROWS;
    const firstGridRow = Math.min(
      Math.max(0, totalGridRows - tailGridRows),
      Math.max(0, Math.floor(viewportTop / rowHeight) - GRID_WINDOW_OVERSCAN_ROWS)
    );
    const lastGridRow = Math.min(
      totalGridRows,
      Math.ceil(viewportBottom / rowHeight) + GRID_WINDOW_OVERSCAN_ROWS
    );
    const cappedLastGridRow = Math.min(totalGridRows, firstGridRow + GRID_MAX_WINDOW_ROWS);
    const start = Math.min(visibleRows, firstGridRow * columns);
    const end = Math.min(visibleRows, Math.max(start + columns, cappedLastGridRow * columns));
    return {
      start,
      end,
      topHeight: firstGridRow * rowHeight,
      bottomHeight: Math.max(0, (totalGridRows - Math.ceil(end / columns)) * rowHeight)
    };
  }

  function updateVirtualGridMetrics() {
    const grid = document.getElementById('grid');
    if (!grid) return;
    const styles = getComputedStyle(grid);
    const gap = cssPixels(styles.rowGap || styles.gap, state.estimatedGridGap || 10);
    state.estimatedGridGap = gap;
    if (state.viewMode === 'table') {
      const row = grid.querySelector('.buret-grid-table-row');
      const rect = row?.getBoundingClientRect?.();
      state.estimatedColumnCount = 1;
      state.estimatedGridGap = 0;
      state.estimatedRowHeight = rect && Number.isFinite(rect.height) && rect.height > 0
        ? Math.max(36, rect.height)
        : effectiveMolecularGrid(safeConfig()) ? 61 : 36;
      return;
    }
    const card = grid.querySelector('.buret-card');
    // Content width: the cards inset their trailing edge by the dock cover.
    const gridWidth = (grid.getBoundingClientRect().width - cssPixels(styles.paddingLeft, 0) - cssPixels(styles.paddingRight, 0))
      || window.innerWidth || DEFAULT_CARD_MIN;
    if (card) {
      const rect = card.getBoundingClientRect();
      if (Number.isFinite(rect.width) && rect.width > 0) {
        state.estimatedColumnCount = Math.max(1, Math.floor((gridWidth + gap) / (rect.width + gap)));
      }
      if (Number.isFinite(rect.height) && rect.height > 0) {
        state.estimatedRowHeight = Math.max(GRID_MIN_ESTIMATED_ROW_HEIGHT, rect.height);
      }
      return;
    }
    const cardMin = state.cardMin || DEFAULT_CARD_MIN;
    state.estimatedColumnCount = Math.max(1, Math.floor((gridWidth + gap) / (cardMin + gap)));
    state.estimatedRowHeight = Math.max(GRID_MIN_ESTIMATED_ROW_HEIGHT, cardMin + (state.showProperties ? 120 : 0));
  }

  function cssPixels(value, fallback) {
    const number = Number.parseFloat(String(value || ''));
    return Number.isFinite(number) ? number : fallback;
  }

  function estimatedRowStride() {
    if (state.viewMode === 'table') {
      return Math.max(36, state.estimatedRowHeight + state.estimatedGridGap);
    }
    return Math.max(GRID_MIN_ESTIMATED_ROW_HEIGHT, state.estimatedRowHeight + state.estimatedGridGap);
  }

  function scrollTop() {
    return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
  }

  function viewportHeight() {
    return window.innerHeight || document.documentElement.clientHeight || 800;
  }

  function updateChrome(cfg) {
    postGridFilterModel(cfg);
    const total = state.remoteMode
      ? (state.recordsTotalHint || state.recordsIndexed || state.totalRows)
      : Number(cfg.recordsTotal || state.all.length);
    const included = state.remoteMode ? state.recordsIndexed : Number(cfg.recordsIncluded || state.all.length);
    const visible = state.remoteMode ? state.totalRows : state.rows.length;
    const scrollable = Math.min(state.visibleCount, state.rows.length);
    const loadStatus = document.getElementById('load-status');
    if (loadStatus) {
      loadStatus.textContent = state.indexError
        ? `Indexing failed: ${state.indexError}`
        : state.indexing
        ? `Indexing ${included.toLocaleString()}${state.recordsTotalHint ? ` / ${state.recordsTotalHint.toLocaleString()}` : ''} ${effectiveMolecularGrid(cfg) ? 'molecules' : 'rows'}`
        : '';
    }
    const searchInput = document.getElementById('search');
    if (searchInput) searchInput.setAttribute('aria-invalid', String(!!state.smartsError));
    syncCardPropertiesButton();
    syncCardPropertyPanel(cfg);
    syncGridClusterControls();
    syncRdkitCoordinatesControl();
    syncGridEditControls();
    let footerText;
    if (state.smartsError) {
      footerText = `SMARTS error: ${state.smartsError}`;
    } else if (state.indexError) {
      footerText = `Collection indexing failed: ${state.indexError}`;
    } else if (state.dirty) {
      footerText = `Unsaved changes. Use Save to overwrite the source file, Save As to write a new file, or Undo to revert the last edit.`;
    } else if (state.indexing) {
      footerText = `Indexing continues in the background. Search and sort use ${included.toLocaleString()} indexed molecules so far.`;
    } else if (total > included && !state.remoteMode) {
      footerText = `Showing first ${included.toLocaleString()} of ${total.toLocaleString()} records.`;
    } else if (hasMoreRows()) {
      footerText = `Scroll to load more. ${scrollable.toLocaleString()} of ${visible.toLocaleString()} visible ${effectiveMolecularGrid(cfg) ? 'molecules' : 'rows'} are scrollable.`;
    } else {
      footerText = '';
    }
    const footer = document.getElementById('footer');
    footer.textContent = footerText;
    footer.hidden = !footerText;
    updateGridRail();
    notifyGridMenuState(cfg);
    notifyGridAgentState(cfg, total, visible);
  }

  function moleculeCountLabel(count) {
    const numeric = Math.max(0, Number(count || 0));
    if (!effectiveMolecularGrid(safeConfig())) {
      return `${numeric.toLocaleString()} ${numeric === 1 ? 'row' : 'rows'}`;
    }
    return `${numeric.toLocaleString()} ${numeric === 1 ? 'molecule' : 'molecules'}`;
  }

  function initGridRail(cfg) {
    const rail = root.querySelector('[data-buret-grid-rail]');
    const ticks = root.querySelector('[data-buret-grid-rail-ticks]');
    if (!rail || !ticks) return;
    rail.addEventListener('focusin', event => {
      if (state.railPopoverSuppressed) return;
      const target = event.target instanceof Element ? event.target.closest('[data-buret-grid-rail-marker]') : null;
      if (!target) return;
      const markerIndex = Number(target.getAttribute('data-buret-grid-rail-marker'));
      const position = Number(target.getAttribute('data-buret-grid-rail-position'));
      updateGridRailLens(markerIndex);
      showGridRailPopover(position, target.getBoundingClientRect().top + target.getBoundingClientRect().height / 2);
      updateGridRailActive();
    });
    rail.addEventListener('focusout', event => {
      if (event.relatedTarget instanceof Node && rail.contains(event.relatedTarget)) return;
      updateGridRailLens(null);
      hideGridRailPopover();
    });
    ticks.addEventListener('click', event => {
      const target = event.target instanceof Element ? event.target.closest('[data-buret-grid-rail-position], [data-buret-grid-rail-index]') : null;
      if (!target) return;
      const position = Number(target.getAttribute('data-buret-grid-rail-position'));
      const index = Number(target.getAttribute('data-buret-grid-rail-index'));
      if (Number.isFinite(position)) void scrollToGridPosition(position, cfg, { behavior: 'smooth' });
      else scrollToGridRow(index, cfg, { behavior: 'smooth' });
      state.railPopoverSuppressed = true;
      updateGridRailLens(null);
      hideGridRailPopover();
    });
    ticks.addEventListener('pointerenter', event => {
      state.railPopoverSuppressed = false;
      updateGridRailHoverFromPointer(event.clientY);
    });
    ticks.addEventListener('pointermove', event => updateGridRailHoverFromPointer(event.clientY));
    ticks.addEventListener('pointerleave', () => {
      state.railPopoverSuppressed = false;
      updateGridRailLens(null);
      hideGridRailPopover();
    });
    ticks.addEventListener('pointerdown', event => startGridRailTrackPointer(event, cfg));
    window.addEventListener('resize', updateGridRail, { passive: true });
    updateGridRail();
  }

  const gridRailMarkup = new WeakMap();
  const gridRailRowPositions = new WeakMap();

  function updateGridRail() {
    const rail = root.querySelector('[data-buret-grid-rail]');
    const ticks = root.querySelector('[data-buret-grid-rail-ticks]');
    if (!rail || !ticks) return;
    const rows = state.rows || [];
    // Nothing to navigate when every molecule already fits on screen.
    const contentHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    rail.hidden = gridRailTotalRows() < 2 || (!hasMoreRows() && contentHeight <= viewportHeight() + 1);
    if (rail.hidden) return;
    const railRows = gridRailRows(rows).filter(({ row }) => !row || cardViewRows([row]).length > 0);
    const markup = railRows.map(({ row, position }, markerIndex) => {
      const index = row ? Number(row.index) : null;
      const title = escapeAttr(row?.name || `Molecule ${position + 1}`);
      const indexAttr = Number.isFinite(index) ? ` data-buret-grid-rail-index="${index}"` : '';
      return `<button type="button" class="buret-grid-rail-tick" data-buret-grid-rail-marker="${markerIndex}" data-buret-grid-rail-position="${position}"${indexAttr} aria-label="Jump to ${title}"><span class="buret-grid-rail-tick-pill" aria-hidden="true"></span></button>`;
    }).join('');
    if (gridRailMarkup.get(ticks) !== markup) {
      ticks.innerHTML = markup;
      gridRailMarkup.set(ticks, markup);
      updateGridRailLens(state.railHoveredMarker);
    }
    updateGridRailActive();
  }

  function gridRailRows(rows) {
    const total = gridRailTotalRows();
    const availableHeight = Math.min(window.innerHeight * 0.58, 420);
    const limit = Math.max(12, Math.min(96, Math.floor(availableHeight / GRID_RAIL_ITEM_SIZE)));
    if (total <= limit) {
      return Array.from({ length: total }, (_, position) => ({ row: rows[position] || null, position }));
    }
    const step = total / limit;
    const sampled = [];
    for (let i = 0; i < limit; i++) {
      const position = Math.min(total - 1, Math.floor(i * step));
      sampled.push({ row: rows[position] || null, position });
    }
    return sampled;
  }

  function gridRailTotalRows() {
    return state.remoteMode ? Math.max(state.totalRows, state.rows.length) : state.rows.length;
  }

  function updateGridRailActive() {
    const cards = [...document.querySelectorAll('.buret-card[data-index], .buret-grid-table-row[data-index]')];
    if (!cards.length) return;
    const threshold = Math.max(96, window.innerHeight * 0.24);
    let activeIndex = Number(cards[0].getAttribute('data-index'));
    for (const card of cards) {
      if (card.getBoundingClientRect().top <= threshold) activeIndex = Number(card.getAttribute('data-index'));
      else break;
    }
    updateGridRailCurrentMarker(activeIndex);
  }

  function updateGridRailCurrentMarker(activeIndex) {
    const ticks = root.querySelector('[data-buret-grid-rail-ticks]');
    const rows = state.rows || [];
    const total = gridRailTotalRows();
    if (!ticks) return;
    const markers = [...ticks.querySelectorAll('[data-buret-grid-rail-position]')];
    if (total < 2 || !Number.isFinite(activeIndex) || !markers.length) return;
    // Result replacement covers sorting/filtering/edits; remote pages append.
    let positions = gridRailRowPositions.get(rows);
    if (!positions || positions.length !== rows.length) {
      positions = {
        length: rows.length,
        byIndex: new Map(rows.map((row, position) => [Number(row.index), position])),
      };
      gridRailRowPositions.set(rows, positions);
    }
    let rowPosition = positions.byIndex.get(activeIndex);
    if (rowPosition === undefined) {
      rowPosition = rows.reduce((nearest, row, position) => {
        return Math.abs(Number(row.index) - activeIndex) < Math.abs(Number(rows[nearest].index) - activeIndex) ? position : nearest;
      }, 0);
    }
    const current = markers.reduce((nearest, marker) => {
      const distance = Math.abs(Number(marker.getAttribute('data-buret-grid-rail-position')) - rowPosition);
      const nearestDistance = Math.abs(Number(nearest.getAttribute('data-buret-grid-rail-position')) - rowPosition);
      return distance < nearestDistance ? marker : nearest;
    }, markers[0]);
    for (const marker of markers) {
      const isCurrent = marker === current;
      if (marker.classList.contains('is-current') === isCurrent) continue;
      marker.classList.toggle('is-current', isCurrent);
      if (isCurrent) marker.setAttribute('aria-current', 'location');
      else marker.removeAttribute('aria-current');
    }
  }

  function updateGridRailHoverFromPointer(clientY) {
    if (state.railPopoverSuppressed) return;
    const ticks = root.querySelector('[data-buret-grid-rail-ticks]');
    if (!ticks) return;
    const markerIndex = gridRailMarkerFromPointer(clientY, ticks);
    const marker = markerIndex == null
      ? null
      : ticks.querySelector(`[data-buret-grid-rail-marker="${markerIndex}"]`);
    if (!marker) return;
    const position = Number(marker.getAttribute('data-buret-grid-rail-position'));
    updateGridRailLens(markerIndex);
    showGridRailPopover(position, clientY);
  }

  // The cosine lens follows Vivid Layer's Chat Minimap, adapted from Mantine
  // Lens Select. The grid keeps its own paging, scrolling, and row semantics.
  function updateGridRailLens(hoveredIndex) {
    const ticks = root.querySelector('[data-buret-grid-rail-ticks]');
    if (!ticks) return;
    state.railHoveredMarker = Number.isFinite(hoveredIndex) ? hoveredIndex : null;
    ticks.querySelectorAll('[data-buret-grid-rail-marker]').forEach(marker => {
      const index = Number(marker.getAttribute('data-buret-grid-rail-marker'));
      const pill = marker.querySelector('.buret-grid-rail-tick-pill');
      if (!pill) return;
      pill.style.setProperty('--buret-grid-rail-tick-width', `${gridRailMarkerWidth(index, state.railHoveredMarker).toFixed(2)}px`);
    });
  }

  function gridRailMarkerWidth(index, hoveredIndex) {
    const minWidth = GRID_RAIL_PILL_WIDTH;
    const maxWidth = GRID_RAIL_PILL_WIDTH * GRID_RAIL_MAGNIFICATION;
    if (hoveredIndex == null) return minWidth;
    const distance = Math.abs(index - hoveredIndex);
    if (distance >= GRID_RAIL_LENS_RANGE) return minWidth;
    const factor = (1 + Math.cos((Math.PI * distance) / GRID_RAIL_LENS_RANGE)) / 2;
    return minWidth + (maxWidth - minWidth) * factor;
  }

  function gridRailMarkerFromPointer(clientY, ticks) {
    const markers = ticks.querySelectorAll('[data-buret-grid-rail-marker]');
    if (!markers.length) return null;
    const rect = ticks.getBoundingClientRect();
    if (!rect.height) return null;
    const y = Math.max(rect.top, Math.min(clientY, rect.bottom - 0.01));
    return Math.max(0, Math.min(markers.length - 1, Math.floor(((y - rect.top) / rect.height) * markers.length)));
  }

  function showGridRailPopover(position, clientY) {
    const popover = root.querySelector('[data-buret-grid-rail-popover]');
    const ticks = root.querySelector('[data-buret-grid-rail-ticks]');
    if (!popover || !ticks) return;
    const total = gridRailTotalRows();
    if (total < 2) return;
    const target = Math.max(0, Math.min(total - 1, Math.round(position)));
    const row = state.rows[target];
    const indexNode = popover.querySelector('[data-buret-grid-rail-popover-index]');
    const nameNode = popover.querySelector('[data-buret-grid-rail-popover-name]');
    if (indexNode) indexNode.textContent = `${effectiveMolecularGrid(safeConfig()) ? 'Molecule' : 'Row'} ${(target + 1).toLocaleString()} of ${total.toLocaleString()}`;
    if (nameNode) nameNode.textContent = row?.name || `${effectiveMolecularGrid(safeConfig()) ? 'Molecule' : 'Row'} ${target + 1}`;
    const rect = ticks.getBoundingClientRect();
    const y = Math.max(rect.top, Math.min(clientY, rect.bottom));
    popover.style.setProperty('--buret-grid-rail-popover-offset', `${(y - rect.top - rect.height / 2).toFixed(2)}px`);
    popover.hidden = false;
    if (state.railPopoverHideTimer) window.clearTimeout(state.railPopoverHideTimer);
    state.railPopoverHideTimer = window.setTimeout(() => {
      state.railPopoverHideTimer = null;
      if (state.railDragging) return;
      popover.hidden = true;
      updateGridRailLens(null);
    }, 1200);
  }

  function hideGridRailPopover() {
    if (state.railPopoverHideTimer) window.clearTimeout(state.railPopoverHideTimer);
    state.railPopoverHideTimer = null;
    const popover = root.querySelector('[data-buret-grid-rail-popover]');
    if (popover) popover.hidden = true;
  }

  // Map IDs are source identities, not positions in the current sorted/filtered
  // result. Resolve the row through that result before asking virtualization to
  // reveal it; a newer query or map click cancels the outstanding navigation.
  async function revealChemicalSpaceRow(index, cfg, token) {
    if (token !== state.dataToken) return;
    const loadToken = ++state.remoteLoadToken;
    if (state.remoteMode) state.remoteLoading = true;
    try {
      while (!state.rows.some(row => Number(row.index) === index)
        && state.remoteMode && state.rows.length < state.totalRows) {
        const result = await hostRequest('gridFetchPage', gridFetchPayload({
          query: state.query || '',
          sort: state.sort || 'index',
          offset: state.rows.length,
          limit: Math.max(loadBatchSize(cfg), 240)
        }));
        if (token !== state.dataToken) return;
        const rows = applyVirtualGridEdits(await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg));
        if (token !== state.dataToken) return;
        applyGridPageState(result);
        if (!rows.length) break;
        state.rows.push(...rows);
        invalidateTableColumnCatalog();
      }
      if (token !== state.dataToken) return;
      if (state.rows.some(row => Number(row.index) === index)) {
        scrollToGridRow(index, cfg, { behavior: 'auto' });
      } else {
        setStatus('The selected molecule is hidden by the current grid filters.');
      }
    } catch (error) {
      if (token === state.dataToken) setStatus(error?.message || String(error), 'error');
    } finally {
      if (loadToken === state.remoteLoadToken) {
        state.remoteLoading = false;
        syncGridEditControls();
      }
    }
  }

  function scrollToGridRow(index, cfg, options = {}) {
    const behavior = options.behavior || (state.railDragging ? 'auto' : 'smooth');
    let card = document.querySelector(`.buret-card[data-index="${index}"], .buret-grid-table-row[data-index="${index}"]`);
    if (card) {
      state.pendingGridScrollIndex = null;
      scrollGridCardIntoView(card, behavior);
      return;
    }
    const rowIndex = state.rows.findIndex(row => Number(row.index) === index);
    if (rowIndex >= 0) {
      state.pendingGridScrollIndex = index;
      state.visibleCount = Math.min(state.rows.length, Math.max(state.visibleCount, rowIndex + 1));
      scrollToEstimatedGridRow(cardViewRows(state.rows.slice(0, rowIndex)).length, behavior);
      if (state.rendering) {
        state.pendingLoad = true;
        return;
      }
      void renderVirtualWindow(cfg, state.token, { force: true });
      return;
    }
    state.pendingGridScrollIndex = null;
  }

  async function scrollToGridPosition(position, cfg, options = {}) {
    if (!Number.isFinite(position)) return;
    const total = gridRailTotalRows();
    const target = Math.max(0, Math.min(total - 1, Math.round(position)));
    if (state.remoteMode && target >= state.rows.length) {
      await loadRemoteRowsThrough(target, cfg, options);
    }
    const row = state.rows[target];
    if (row) scrollToGridRow(Number(row.index), cfg, options);
  }

  async function loadRemoteRowsThrough(position, cfg, options = {}) {
    if (!state.remoteMode || state.remoteLoading || state.searchTimer) {
      state.pendingGridRailPosition = position;
      return;
    }
    const token = state.dataToken;
    const loadToken = ++state.remoteLoadToken;
    state.remoteLoading = true;
    try {
      while (token === state.dataToken && state.rows.length <= position && state.rows.length < state.totalRows) {
        const result = await hostRequest('gridFetchPage', gridFetchPayload({
          query: state.query || '',
          sort: state.sort || 'index',
          offset: state.rows.length,
          limit: Math.max(loadBatchSize(cfg), 240)
        }));
        if (token !== state.dataToken) return;
        const nextRows = applyVirtualGridEdits(await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg));
        state.totalRows = Number(result.totalRows || state.totalRows);
        if (!nextRows.length) break;
        state.rows.push(...nextRows);
        invalidateTableColumnCatalog();
      }
      if (position < state.rows.length) {
        const row = state.rows[position];
        if (row) state.pendingGridScrollIndex = Number(row.index);
        state.visibleCount = Math.min(state.rows.length, Math.max(state.visibleCount, position + 1));
        if (state.rendering) {
          state.pendingLoad = true;
          return;
        }
        scrollToEstimatedGridRow(position, options.behavior || 'auto');
        await renderVirtualWindow(cfg, state.token, { force: true });
      }
    } catch (error) {
      if (token !== state.dataToken) return;
      setStatus(error?.message || String(error), 'error');
    } finally {
      if (loadToken !== state.remoteLoadToken) return;
      state.remoteLoading = false;
      syncGridEditControls();
      const pending = state.pendingGridRailPosition;
      state.pendingGridRailPosition = null;
      if (token === state.dataToken && pending != null && pending !== position) void scrollToGridPosition(pending, cfg, options);
    }
  }

  function scrollPendingGridRow() {
    if (state.pendingGridScrollIndex == null) return false;
    const card = document.querySelector(`.buret-card[data-index="${state.pendingGridScrollIndex}"], .buret-grid-table-row[data-index="${state.pendingGridScrollIndex}"]`);
    if (!card) return false;
    state.pendingGridScrollIndex = null;
    scrollGridCardIntoView(card, 'auto');
    return true;
  }

  function scrollGridCardIntoView(card, behavior = 'smooth') {
    card.scrollIntoView({ block: 'center', behavior });
    updateGridRailActive();
  }

  function scrollToEstimatedGridRow(position, behavior = state.railDragging ? 'auto' : 'smooth') {
    const grid = document.getElementById('grid');
    if (!grid || !Number.isFinite(position)) return;
    updateVirtualGridMetrics();
    const gridTop = grid.getBoundingClientRect().top + scrollTop();
    const row = Math.floor(Math.max(0, position) / Math.max(1, state.estimatedColumnCount));
    window.scrollTo({ top: Math.max(0, gridTop + row * estimatedRowStride()), behavior });
  }

  function startGridRailTrackPointer(event, cfg) {
    if (event.button != null && event.button !== 0) return;
    const ticks = root.querySelector('[data-buret-grid-rail-ticks]');
    if (!ticks) return;
    event.preventDefault();
    event.stopPropagation();
    state.railPopoverSuppressed = false;
    const pointerId = event.pointerId;
    const parentWindow = gridRailSameOriginParentWindow();
    let dragging = false;
    let finished = false;
    let lastClientY = event.clientY;
    const startClientY = event.clientY;
    try { ticks.setPointerCapture(pointerId); } catch (_) {}
    updateGridRailHoverFromPointer(event.clientY);
    const scrollFromPoint = (clientY, behavior) => {
      const position = gridRailIndexFromPointer(clientY, ticks);
      if (position == null) return;
      const markerIndex = gridRailMarkerFromPointer(clientY, ticks);
      updateGridRailLens(markerIndex);
      showGridRailPopover(position, clientY);
      scrollToGridPosition(position, cfg, { behavior });
    };
    const onMove = moveEvent => {
      if (moveEvent.pointerId !== pointerId) return;
      lastClientY = moveEvent.clientY;
      if (Math.abs(lastClientY - startClientY) > 4) dragging = true;
      if (!dragging) {
        updateGridRailHoverFromPointer(lastClientY);
        return;
      }
      state.railDragging = true;
      document.body.classList.add('buret-grid-rail-dragging');
      scrollFromPoint(lastClientY, 'auto');
    };
    const onEnd = endEvent => {
      if (finished || (Number.isFinite(endEvent.pointerId) && endEvent.pointerId !== pointerId)) return;
      finished = true;
      if (!dragging && endEvent.type === 'pointerup') scrollFromPoint(lastClientY, 'smooth');
      const keepHover = endEvent.type === 'pointerup'
        && endEvent.view === window
        && gridRailPointInside(ticks, endEvent.clientX, endEvent.clientY);
      state.railDragging = false;
      document.body.classList.remove('buret-grid-rail-dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      window.removeEventListener('blur', onBoundaryExit);
      document.documentElement.removeEventListener('pointerleave', onBoundaryExit);
      ticks.removeEventListener('lostpointercapture', onLostCapture);
      parentWindow?.removeEventListener('pointerup', onEnd);
      parentWindow?.removeEventListener('pointercancel', onEnd);
      parentWindow?.removeEventListener('blur', onBoundaryExit);
      if (endEvent.type === 'pointerup') state.railPopoverSuppressed = true;
      if (state.railPopoverSuppressed) {
        updateGridRailLens(null);
        hideGridRailPopover();
      } else if (keepHover) updateGridRailHoverFromPointer(endEvent.clientY);
      else {
        updateGridRailLens(null);
        hideGridRailPopover();
      }
      updateGridRailActive();
    };
    const onBoundaryExit = () => onEnd({
      type: 'pointercancel',
      pointerId,
      clientX: Number.NaN,
      clientY: Number.NaN,
      view: window,
    });
    const onLostCapture = captureEvent => {
      if (captureEvent.pointerId === pointerId) onBoundaryExit();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    window.addEventListener('blur', onBoundaryExit);
    document.documentElement.addEventListener('pointerleave', onBoundaryExit);
    ticks.addEventListener('lostpointercapture', onLostCapture);
    parentWindow?.addEventListener('pointerup', onEnd);
    parentWindow?.addEventListener('pointercancel', onEnd);
    parentWindow?.addEventListener('blur', onBoundaryExit);
  }

  function gridRailSameOriginParentWindow() {
    try {
      if (window.parent === window || !window.parent.document) return null;
      return window.parent;
    } catch (_) {
      return null;
    }
  }

  function gridRailPointInside(ticks, clientX, clientY) {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
    const rect = ticks.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }

  function gridRailIndexFromPointer(clientY, ticks) {
    const total = gridRailTotalRows();
    if (!total) return null;
    const rect = ticks.getBoundingClientRect();
    if (!rect.height) return null;
    const y = Math.max(rect.top, Math.min(clientY, rect.bottom));
    const progress = (y - rect.top) / Math.max(1, rect.height);
    return Math.max(0, Math.min(total - 1, Math.round(progress * (total - 1))));
  }

  function card(row, cfg) {
    const caps = capabilities(cfg);
    const cardFields = cardPropertyCatalog();
    const showSmiles = Boolean(row.smiles) && cardPropertyIsVisible('smiles', cardFields);
    const el = document.createElement('article');
    const index = Number(row.index);
    el.className = 'buret-card';
    el.dataset.index = String(row.index);
    if (state.selected.has(index)) el.classList.add('selected');
    el.setAttribute('aria-selected', state.selected.has(index) ? 'true' : 'false');
    if (state.smartsMatches.has(index)) el.classList.add('smarts-match');
    el.innerHTML = `
      <div class="buret-molecule-picture" data-buret-molecule-picture>${draw(row, cfg)}</div>
      <div class="buret-card-body">
        ${state.smartsMatches.has(index) ? '<div class="buret-match-badge">SMARTS match</div>' : ''}
        <h2>${escapeHTML(row.name || `Molecule ${index + 1}`)}</h2>
        ${showSmiles ? `<div class="buret-smiles">${escapeHTML(row.smiles)}</div>` : ''}
        ${metadata(row, cardFields, showSmiles)}
      </div>
      <span class="buret-card-resize-handle buret-card-resize-handle-x" role="separator" aria-orientation="vertical" tabindex="0" title="Drag left or right to resize grid cards. Double-click to reset width." data-buret-card-resize="x"></span>
      <span class="buret-card-resize-handle buret-card-resize-handle-y" role="separator" aria-orientation="horizontal" tabindex="0" title="Drag up or down to resize grid cards. Double-click to reset size." data-buret-card-resize="y"></span>
      <span class="buret-card-resize-handle buret-card-resize-handle-xy" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize cards in both directions. Double-click to reset size." data-buret-card-resize="xy"></span>`;
    if (caps.selection) {
      el.tabIndex = 0;
      el.role = 'button';
      el.setAttribute('aria-label', row.name || `Molecule ${index + 1}`);
      el.addEventListener('click', event => handleCardSelection(event, row, cfg, el));
      el.addEventListener('keydown', event => {
        if (event.key === ' ' || event.key === 'Enter') {
          handleCardSelection(event, row, cfg, el);
        }
      });
    }
    el.addEventListener('dblclick', event => handleTableRowOpen(event, row, cfg));
    el.addEventListener('contextmenu', event => showMoleculeContextMenu(event, row));
    installCardHover(el, row, cfg);
    installCardResizeHandle(el);
    installCardDrag(el, row);
    installCardDrop(el, row, cfg);
    return el;
  }


  const FILTER_BINS = 32;
  const FILTER_CATEGORY_LIMIT = 60;
  const FILTER_CATEGORY_VALUE_CHARS = 80;

  function filterModelColumns() {
    // Remote collections expose their loaded columns here while filter
    // application remains server-side. Numeric distributions are provisional
    // until every indexed row has been loaded.
    const catalog = tableColumnCatalog();
    const visible = new Set(tableVisibleColumns(catalog).map(column => column.id));
    return catalog.filter(column => {
      if (column.spacer || column.type === 'none' || column.id === 'index') return false;
      return visible.has(column.id) || Boolean(state.tableColumnFilters[column.id]);
    });
  }

  // The distribution is measured over every loaded row rather than the filtered
  // ones, so its shape stays put while a range moves across it.
  function filterColumnStats(column) {
    const rows = state.filterColumnStatsRows ??= tableColumnDiscoveryRows();
    if (!state.filterColumnStatsCache.has(column.id)) {
      const values = [];
      let min = Infinity;
      let max = -Infinity;
      for (const row of rows) {
        const value = tableColumnNumericValue(row, column.id);
        if (!Number.isFinite(value)) continue;
        values.push(value);
        if (value < min) min = value;
        if (value > max) max = value;
      }
      let stats = null;
      if (values.length >= 2 && max > min) {
        const bins = new Array(FILTER_BINS).fill(0);
        for (const value of values) {
          bins[Math.min(FILTER_BINS - 1, Math.floor(((value - min) / (max - min)) * FILTER_BINS))] += 1;
        }
        stats = { min, max, bins };
      }
      state.filterColumnStatsCache.set(column.id, stats);
    }
    const stats = state.filterColumnStatsCache.get(column.id);
    if (!stats || !state.remoteMode) return stats;
    const statsRows = state.filterColumnStatsRows.length;
    const statsTotal = remoteCollectionTotal();
    return { ...stats, statsRows, statsTotal, statsComplete: state.indexReady && statsTotal > 0 && statsRows >= statsTotal };
  }

  // How often each value of a column occurs, most frequent first; the empty
  // string counts the empty cells. Pure on purpose, and null as soon as the
  // column turns out to be free text: more distinct values than `limit`, or a
  // value too long to be a category. Same counting as categoryCounts in
  // apps/desktop/src/lib/table-shaping.ts, which the grid frame cannot import.
  function categoryValueCounts(rows, read, limit, maxLength) {
    const counts = new Map();
    for (const row of rows) {
      const value = String(read(row) ?? '').trim();
      const count = counts.get(value);
      if (count !== undefined) {
        counts.set(value, count + 1);
        continue;
      }
      if (counts.size >= limit || value.length > maxLength) return null;
      counts.set(value, 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]
      || a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: 'base' }));
  }

  // A text column is offered as a category filter when its values repeat: on
  // average every value at least twice, which leaves names and identifiers
  // out. The counts are taken over every loaded row, like the numeric
  // distribution, so they stay put while other filters narrow the view.
  function filterColumnCategories(column) {
    const rows = state.filterColumnStatsRows ??= tableColumnDiscoveryRows();
    const key = `categories:${column.id}`;
    if (!state.filterColumnStatsCache.has(key)) {
      const counts = categoryValueCounts(rows, row => tableColumnDisplayValue(row, column.id), FILTER_CATEGORY_LIMIT, FILTER_CATEGORY_VALUE_CHARS);
      state.filterColumnStatsCache.set(key, counts && counts.length > 1 && counts.length * 2 <= rows.length ? counts : null);
    }
    const categories = state.filterColumnStatsCache.get(key);
    if (!state.remoteMode) return categories ? { categories } : null;
    // A paged collection only holds the rows its filters let through, so the
    // values a column offered when its own filter was set stay on offer;
    // otherwise picking one value would take the others off the list.
    if (state.tableColumnFilters[column.id]?.values?.length && state.filterCategoryPins.has(column.id)) {
      return state.filterCategoryPins.get(column.id);
    }
    const statsRows = rows.length;
    const statsTotal = remoteCollectionTotal();
    const offered = categories
      ? { categories, statsRows, statsTotal, statsComplete: state.indexReady && statsTotal > 0 && statsRows >= statsTotal }
      : null;
    state.filterCategoryPins.set(column.id, offered);
    return offered;
  }

  function filterColumnVaries(column) {
    const rows = state.all.length ? state.all : state.rows;
    let first;
    for (const row of rows) {
      const value = column.type === 'number'
        ? tableColumnRawNumericValue(row, column.id)
        : tableColumnRawDisplayValue(row, column.id).trim();
      if (column.type === 'number' ? !Number.isFinite(value) : !value) continue;
      if (first === undefined) first = value;
      else if (value !== first) return true;
    }
    return false;
  }

  function filterColumnIsRowIndex(column) {
    const normalizedId = String(column.id || '').trim().toLowerCase();
    const normalizedLabel = String(column.label || '').trim().toLowerCase();
    // CSV ingestion adds this synthetic provenance field to every record. It
    // is useful internally for source-row tracking, but it is not molecular
    // data and should not appear as an inspector metric or user filter.
    if (normalizedId === 'prop:csv row' || normalizedLabel === 'csv row') return true;
    if (column.type !== 'number') return false;
    const rows = state.all.length ? state.all : state.rows;
    let seen = 0;
    for (const row of rows) {
      const value = tableColumnRawNumericValue(row, column.id);
      if (!Number.isFinite(value)) continue;
      seen += 1;
      if (value !== Number(row.index) + 1) return false;
    }
    return seen > 1;
  }

  function remoteCollectionTotal(cfg = safeConfig()) {
    const totals = [
      cfg?.recordsTotal,
      state.recordsTotalHint,
      state.recordsIndexed,
      state.totalRows,
      state.rows.length
    ]
      .map(Number)
      .filter(Number.isFinite);
    return totals.length ? Math.max(...totals) : 0;
  }

  function gridFilterModel(cfg) {
    const columns = filterModelColumns().map(column => {
      const filter = state.tableColumnFilters[column.id] || null;
      const allowed = state.columnValueRanges.get(column.id) || null;
      const entry = { id: column.id, label: column.label, type: column.type === 'number' ? 'number' : 'text' };
      if (!state.filterColumnVariationCache.has(column.id)) {
        state.filterColumnVariationCache.set(column.id, filterColumnVaries(column) && !filterColumnIsRowIndex(column));
      }
      entry.varied = state.filterColumnVariationCache.get(column.id);
      if (filter) {
        entry.filter = { min: filter.min ?? '', max: filter.max ?? '', text: filter.text ?? '' };
        if (filter.values?.length) entry.filter.values = filter.values;
      }
      if (column.type !== 'number') {
        const categories = filterColumnCategories(column);
        if (categories) Object.assign(entry, categories);
      }
      if (column.type === 'number') {
        const stats = filterColumnStats(column);
        if (stats) Object.assign(entry, stats);
        if (Number.isFinite(allowed?.min)) entry.allowedMin = allowed.min;
        if (Number.isFinite(allowed?.max)) entry.allowedMax = allowed.max;
      }
      return entry;
    });
    return {
      documentId: cfg?.documentId || null,
      rowListFilter: state.rowListFilter ? state.rowListFilter.id : null,
      visible: state.remoteMode ? state.totalRows : state.rows.length,
      total: state.remoteMode
        ? remoteCollectionTotal(cfg)
        : (state.all.length || state.rows.length),
      columns,
    };
  }

  // Published to the host so the Info panel can render the filters; the model is
  // only sent when it actually changes, since it rides every chrome update.
  function postGridFilterModel(cfg) {
    const model = gridFilterModel(cfg);
    const signature = JSON.stringify(model);
    if (signature === state.gridFilterModelSignature) return;
    state.gridFilterModelSignature = signature;
    post('gridFilterModel', '[grid] Column filter model.', { model });
  }

  // Read-only grid state for the agent observe payload. Every field is bounded
  // so a 1M-row selection or a long query never reaches agent context in full.
  const GRID_AGENT_MAX_SELECTED_IDS = 50;
  const GRID_AGENT_MAX_FILTERS = 20;
  const GRID_AGENT_MAX_TEXT = 256;

  function gridAgentText(value) {
    return String(value ?? '').slice(0, GRID_AGENT_MAX_TEXT);
  }

  function gridAgentFilters() {
    const filters = [];
    for (const filter of state.descriptorFilters || []) {
      if (!filter?.id) continue;
      const row = { id: gridAgentText(`descriptor:${filter.id}`), type: 'number' };
      if (Number.isFinite(Number(filter.min))) row.min = Number(filter.min);
      if (Number.isFinite(Number(filter.max))) row.max = Number(filter.max);
      filters.push(row);
    }
    for (const [columnId, filter] of Object.entries(state.tableColumnFilters || {})) {
      if (!filter || tableColumnFilterEmpty(filter)) continue;
      const row = { id: gridAgentText(columnId), type: filter.type === 'number' ? 'number' : 'text' };
      if (row.type === 'number') {
        if (String(filter.min ?? '').trim() && Number.isFinite(Number(filter.min))) row.min = Number(filter.min);
        if (String(filter.max ?? '').trim() && Number.isFinite(Number(filter.max))) row.max = Number(filter.max);
      } else {
        // A category filter reads as the values it lets through.
        row.text = gridAgentText([
          String(filter.text || '').trim(),
          (filter.values || []).map(value => value || '(empty)').join(' | ')
        ].filter(Boolean).join(' & '));
      }
      filters.push(row);
    }
    return filters;
  }

  function notifyGridAgentState(cfg, totalRows, visibleRows) {
    if (cfg?.appViewer !== true) return;
    const sort = tableActiveSort();
    const selectedRowIds = [];
    for (const index of state.selected) {
      if (selectedRowIds.length >= GRID_AGENT_MAX_SELECTED_IDS) break;
      const numeric = Number(index);
      if (Number.isSafeInteger(numeric) && numeric >= 0) selectedRowIds.push(numeric);
    }
    const filters = gridAgentFilters();
    const query = String(state.query || '');
    const payload = {
      sort: sort ? { key: gridAgentText(sort.columnId), direction: sort.direction } : { key: 'index', direction: 'asc' },
      searchQuery: query.slice(0, GRID_AGENT_MAX_TEXT),
      searchQueryTruncated: query.length > GRID_AGENT_MAX_TEXT,
      smartsSearch: Boolean(state.smarts),
      filters: filters.slice(0, GRID_AGENT_MAX_FILTERS),
      filterCount: filters.length,
      chemicalSpaceFilterActive: state.chemicalSpaceFilterActive === true,
      selectedCount: state.selected.size,
      selectedRowIds,
      selectionTruncated: state.selected.size > selectedRowIds.length,
      totalRows: Math.max(0, Number(totalRows) || 0),
      visibleRows: Math.max(0, Number(visibleRows) || 0),
      viewMode: gridAgentText(state.viewMode),
      indexing: state.indexing === true,
    };
    const signature = JSON.stringify(payload);
    if (signature === state.gridAgentStateSignature) return;
    state.gridAgentStateSignature = signature;
    post('gridAgentState', '', { gridState: payload });
  }

  // How far the right dock floats over the grid. A spilling grid keeps its full
  // width, so this is pushed from the host rather than read from a resize.
  function setGridViewportCover(cover) {
    const next = Math.max(0, Math.round(cover));
    if (next === state.gridViewportCover) return;
    state.gridViewportCover = next;
    applyGridToolbarInset();
    // Cards reflow into the exposed strip (grid.css); the iframe itself keeps
    // its size, so re-run the resize path to re-window the virtual rows.
    document.documentElement.style.setProperty('--buret-grid-viewport-cover', `${next}px`);
    state.resizeHandler?.();
  }

  // Cap the toolbar to the strip the dock is not covering, so its buttons and
  // the menus anchored to them stay clickable while the table spills under it.
  // The cover is also mirrored onto the host dataset, where the React island's
  // menus read it live when they position themselves.
  function applyGridToolbarInset() {
    const host = document.getElementById('grid-controls');
    if (!host) return;
    const cover = state.gridViewportCover;
    host.dataset.viewportCover = String(cover);
    host.style.maxWidth = cover > 0
      ? Math.max(0, document.documentElement.clientWidth - cover - Math.max(0, host.getBoundingClientRect().left) - 8) + 'px'
      : '';
  }

  function applyGridColumnFilter(cfg, columnId, part, value) {
    if (!columnId || !['min', 'max', 'text', 'values'].includes(part)) return;
    const current = { ...state.tableColumnFilters[columnId] };
    current.type = part === 'text' || part === 'values' ? 'text' : 'number';
    if (part === 'values') {
      current.values = [...new Set((Array.isArray(value) ? value : []).map(item => String(item ?? '').trim()))]
        .slice(0, FILTER_CATEGORY_LIMIT);
    } else {
      current[part] = String(value ?? '');
    }
    if (tableColumnFilterEmpty(current)) delete state.tableColumnFilters[columnId];
    else state.tableColumnFilters[columnId] = current;
    void refresh(cfg);
  }

  function clearGridColumnFilters(cfg, columnId) {
    if (columnId) delete state.tableColumnFilters[columnId];
    else state.tableColumnFilters = {};
    void refresh(cfg);
  }

  function gridTable(rows, cfg, range) {
    const catalog = tableColumnCatalog();
    const allColumns = tableVisibleColumns(catalog);
    const columnWindow = tableColumnWindow(allColumns);
    const columns = tableRenderedColumns(columnWindow);
    const searchColumns = tableSearchMatchColumns(rows, columns);
    const columnSpan = tableRenderedColumnSpan(columnWindow);
    const wrapper = document.createElement('div');
    wrapper.className = 'buret-grid-table-wrap';
    wrapper.classList.toggle('buret-grid-table-molecular', effectiveMolecularGrid(cfg));
    wrapper.dataset.columnWindow = columnWindow.windowColumns.map(column => column.id).join('|');
    wrapper.tabIndex = 0;
    wrapper.setAttribute('aria-label', effectiveMolecularGrid(cfg) ? 'Molecule table' : 'Data table');
    wrapper.innerHTML = `
      ${state.tableColumnPanelOpen ? tableColumnPanelHTML(catalog, allColumns) : ''}
      <table class="buret-grid-table">
        <thead>
          <tr>${tableHeaderCellsHTML(columnWindow, searchColumns)}${TABLE_FILL_CELL.replaceAll('td', 'th')}</tr>
          ${''/* Filters live in the rail beside the table, not in this header. */}
        </thead>
        <tbody>
          ${range.topHeight > 0 ? `<tr class="buret-grid-table-spacer" aria-hidden="true"><td colspan="${columnSpan + 1}" style="height:${Math.max(0, Math.round(range.topHeight))}px"></td></tr>` : ''}
          ${rows.map(row => tableRowHTML(row, columns, cfg)).join('')}
          ${range.bottomHeight > 0 ? `<tr class="buret-grid-table-spacer" aria-hidden="true"><td colspan="${columnSpan + 1}" style="height:${Math.max(0, Math.round(range.bottomHeight))}px"></td></tr>` : ''}
        </tbody>
      </table>
      ${tableTotalsHTML(state.rows, columnWindow)}`;
    wrapper.scrollLeft = state.tableScrollLeft;
    wrapper.addEventListener('scroll', () => handleTableColumnScroll(wrapper, cfg), { passive: true });
    wrapper.addEventListener('wheel', event => handleTableWheel(event, wrapper, cfg), { passive: false });
    wrapper.querySelectorAll('th[data-column]').forEach(header => {
      header.addEventListener('contextmenu', event => {
        const column = catalog.find(column => column.id === header.dataset.column);
        if (column) showColumnContextMenu(event, column, cfg);
      });
    });
    wrapper.querySelectorAll('[data-buret-table-filter-toggle]').forEach(button => {
      button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        toggleTableFilters(cfg);
      });
    });
    wrapper.querySelectorAll('.buret-grid-table-row').forEach(rowEl => {
      const index = Number(rowEl.getAttribute('data-index'));
      const row = state.rows.find(candidate => Number(candidate.index) === index);
      if (!row) return;
      rowEl.addEventListener('click', event => handleTableRowSelection(event, row, cfg, rowEl));
      rowEl.addEventListener('keydown', event => {
        if (event.key === ' ' || event.key === 'Enter') handleTableRowSelection(event, row, cfg, rowEl);
      });
      rowEl.addEventListener('dblclick', event => handleTableRowOpen(event, row, cfg));
      rowEl.addEventListener('contextmenu', event => showMoleculeContextMenu(event, row));
      installTableMoleculeHover(rowEl, row, cfg);
      installCardDrag(rowEl, row);
      scheduleRdkitCard(rowEl, row);
      scheduleXyzrenderCard(rowEl, row, cfg);
    });
    wrapper.querySelectorAll('[data-buret-table-resize]').forEach(handle => {
      installTableColumnResize(handle, wrapper, cfg);
    });
    bindTableColumnPanel(wrapper, cfg, catalog);
    bindTableFilterControls(wrapper, cfg);
    return wrapper;
  }

  // Column resizing: dragging the handle live-updates the rendered cells of
  // that column, and the width persists on release so the virtual column
  // window math sees the same number the stylesheet paints.
  function installTableColumnResize(handle, wrapper, cfg) {
    const columnId = handle.getAttribute('data-buret-table-resize');
    if (!columnId) return;
    // The header cell doubles as the filters toggle; the handle keeps its
    // pointer traffic to itself so a resize never reads as a header click.
    handle.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
    });
    handle.addEventListener('dblclick', event => {
      event.preventDefault();
      event.stopPropagation();
      state.tableColumnWidths.delete(columnId);
      storeColumnWidths(TABLE_COLUMN_WIDTHS_STORAGE_KEY, state.tableColumnWidths);
      void render(cfg);
    });
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const th = handle.closest('th');
      const startWidth = th?.getBoundingClientRect()?.width || tableColumnWidth({ id: columnId });
      const startX = event.clientX;
      const selector = `th[data-column="${CSS.escape(columnId)}"], td[data-column="${CSS.escape(columnId)}"]`;
      const cells = wrapper.querySelectorAll(selector);
      try { handle.setPointerCapture(event.pointerId); } catch (_) {}
      document.body.classList.add('buret-grid-table-resizing');
      let width = clampTableColumnWidth(startWidth);
      let done = false;
      const move = moveEvent => {
        width = clampTableColumnWidth(startWidth + (moveEvent.clientX - startX));
        cells.forEach(cell => {
          cell.style.width = `${width}px`;
          cell.style.minWidth = `${width}px`;
          cell.style.maxWidth = `${width}px`;
        });
      };
      const finish = () => {
        if (done) return;
        done = true;
        handle.removeEventListener('pointermove', move);
        document.body.classList.remove('buret-grid-table-resizing');
        state.tableColumnWidths.set(columnId, width);
        storeColumnWidths(TABLE_COLUMN_WIDTHS_STORAGE_KEY, state.tableColumnWidths);
        void render(cfg);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', finish, { once: true });
      handle.addEventListener('pointercancel', finish, { once: true });
    });
  }

  function tableColumnCatalog() {
    const rows = tableColumnDiscoveryRows();
    const cacheKey = tableColumnCatalogKey(rows);
    if (state.tableColumnCatalogCache?.key === cacheKey) {
      return state.tableColumnCatalogCache.columns;
    }
    const columns = [
      { id: 'index', label: '#', type: 'number', fixed: true, get: row => String(Number(row.index) + 1) },
      ...(effectiveMolecularGrid(safeConfig())
        ? [
            { id: 'molecule', label: 'Mol', type: 'none', fixed: true, html: (row, cfg) => `<div class="buret-grid-table-molecule" data-buret-molecule-picture>${draw({ ...row, drawing: 'table' }, cfg)}</div>` },
            { id: 'name', label: 'Name', type: 'text', fixed: true, get: row => row.name || `Molecule ${Number(row.index) + 1}` },
            { id: 'smiles', label: 'SMILES', type: 'text', fixed: true, get: row => rowSmiles(row) }
          ]
        : [{ id: 'name', label: 'Row', type: 'text', fixed: true, get: row => row.name || `Row ${Number(row.index) + 1}` }])
    ];
    const descriptorColumns = new Map();
    const analysisColumns = new Map();
    // Server metadata defines the result order; sparse row objects may arrive
    // alphabetically and must not move primary energies behind charge arrays.
    if (state.remoteMode) {
      for (const column of state.remoteAnalysisColumns || []) {
        const valueId = String(column?.valueId || '');
        if (valueId) analysisColumns.set(valueId, column);
      }
    }
    const propColumns = new Set();
    for (const row of rows) {
      for (const [id, value] of Object.entries(row.descriptors || {})) {
        if (!descriptorColumns.has(id)) descriptorColumns.set(id, value?.label || id);
      }
      for (const [id, value] of Object.entries(row.analyses || {})) {
        if (!analysisColumns.has(id)) analysisColumns.set(id, {
          runId: value?.runId || '',
          valueId: value?.valueId || id,
          label: id,
          valueKind: value?.valueKind || 'text'
        });
      }
      for (const key of Object.keys(row.props || {})) {
        propColumns.add(key);
      }
    }
    if (state.remoteMode) {
      for (const id of state.remoteDescriptorIds || []) {
        if (!descriptorColumns.has(id)) descriptorColumns.set(id, id);
      }
    }
    for (const key of propColumns) {
      columns.push({
        id: `prop:${key}`,
        label: columns.some(column => column.label.toLowerCase() === key.toLowerCase()) ? `${key} (file)` : key,
        type: inferPropColumnType(rows, key),
        kind: 'property',
        get: row => row.props?.[key] ?? ''
      });
    }
    for (const [id, label] of descriptorColumns) {
      columns.push({
        id: `descriptor:${id}`,
        label,
        type: id.startsWith('RGroup_') || id === 'Scaffold' ? 'text' : 'number',
        kind: 'descriptor',
        title: descriptorHelpText(id, label),
        get: row => descriptorDisplayValue(row.descriptors?.[id])
      });
    }
    for (const [id, analysis] of analysisColumns) {
      const valueKind = String(analysis?.valueKind || 'text');
      columns.push({
        id: `analysis:${id}`,
        label: String(analysis?.label || id),
        type: valueKind === 'integer' || valueKind === 'real' ? 'number' : 'text',
        kind: 'analysis',
        title: `Analysis result ${id} · run ${String(analysis?.runId || '')}`,
        get: row => analysisDisplayValue(row.analyses?.[id])
      });
    }
    columns.forEach(column => {
      column.searchText = tableColumnPickerSearchText(column);
    });
    state.tableColumnCatalogCache = { key: cacheKey, columns };
    return columns;
  }

  function invalidateTableColumnCatalog() {
    state.tableColumnCatalogCache = null;
    state.filterColumnStatsCache.clear();
    state.filterColumnVariationCache.clear();
    state.filterColumnStatsRows = null;
  }

  function tableColumnDiscoveryRows() {
    return state.remoteMode ? state.rows : currentLocalCollectionRows();
  }

  function tableColumnCatalogKey(rows) {
    const first = rows[0];
    const last = rows[rows.length - 1];
    const firstKey = tableColumnCatalogRowKey(first);
    const lastKey = tableColumnCatalogRowKey(last);
    const sourceSize = state.remoteMode ? state.rows.length : state.all.length;
    return [
      state.remoteMode ? 'remote' : 'local',
      sourceSize,
      rows.length,
      state.totalRows,
      state.recordsIndexed,
      state.remoteMode ? (state.remoteDescriptorIds || []).join('\u001f') : '',
      state.remoteMode ? JSON.stringify(state.remoteAnalysisColumns || []) : '',
      firstKey,
      lastKey,
      state.rowPatches.size,
      state.insertedRows.length,
      state.hiddenRows.size
    ].join('|');
  }

  function tableColumnCatalogRowKey(row) {
    if (!row) return 'empty';
    return `${row.rowId ?? ''}:${row.index ?? ''}:${Object.keys(row.descriptors || {}).length}:${Object.keys(row.analyses || {}).length}:${Object.keys(row.props || {}).length}`;
  }

  function tableVisibleColumns(catalog) {
    return catalog.filter(column => column.fixed || !state.tableHiddenColumns.has(column.id))
      .sort((a, b) => Number(state.tablePinnedColumns.has(b.id)) - Number(state.tablePinnedColumns.has(a.id))
        || Number(['prop:CSV row', 'prop:SMILES column'].includes(a.id))
          - Number(['prop:CSV row', 'prop:SMILES column'].includes(b.id)));
  }

  function tableColumnWindow(columns) {
    const fixedColumns = columns.filter(column => state.tablePinnedColumns.has(column.id));
    let fixedWidth = 0;
    state.tablePinnedOffsets = new Map();
    for (const column of fixedColumns) {
      state.tablePinnedOffsets.set(column.id, fixedWidth);
      fixedWidth += tableColumnWidth(column);
    }
    columns = columns.filter(column => !state.tablePinnedColumns.has(column.id));
    const viewportWidth = Math.max(TABLE_DEFAULT_COLUMN_WIDTH, tableViewportWidth() - fixedWidth);
    const scrollLeft = Math.max(0, Number(state.tableScrollLeft) || 0);
    const visibleLeft = Math.max(0, scrollLeft - TABLE_COLUMN_OVERSCAN_PX);
    const visibleRight = scrollLeft + viewportWidth + TABLE_COLUMN_OVERSCAN_PX;
    const widths = columns.map(tableColumnWidth);
    const totalWidth = widths.reduce((sum, width) => sum + width, 0);
    const maxScrollLeft = Math.max(0, totalWidth - viewportWidth);
    if (state.tableScrollLeft > maxScrollLeft) state.tableScrollLeft = maxScrollLeft;
    let offset = 0;
    let start = 0;
    while (start < columns.length && offset + widths[start] < visibleLeft) {
      offset += widths[start];
      start += 1;
    }
    let end = start;
    let rightOffset = offset;
    while (end < columns.length && rightOffset <= visibleRight) {
      rightOffset += widths[end];
      end += 1;
    }
    if (start === end && columns.length) {
      end = Math.min(columns.length, start + 1);
      rightOffset += widths[start] || TABLE_DEFAULT_COLUMN_WIDTH;
    }
    return {
      fixedColumns,
      scrollColumns: columns,
      windowColumns: columns.slice(start, end),
      leftSpacerWidth: offset,
      rightSpacerWidth: Math.max(0, totalWidth - rightOffset)
    };
  }

  function tableViewportWidth() {
    const wrapper = document.querySelector('.buret-grid-table-wrap');
    const grid = document.getElementById('grid');
    const width = wrapper?.clientWidth || grid?.clientWidth || window.innerWidth || 960;
    return Math.max(TABLE_DEFAULT_COLUMN_WIDTH, Number(width) || 960);
  }

  function tableRenderedColumns(columnWindow) {
    const columns = [...columnWindow.fixedColumns];
    if (columnWindow.leftSpacerWidth > 0) columns.push(tableSpacerColumn('left', columnWindow.leftSpacerWidth));
    columns.push(...columnWindow.windowColumns);
    if (columnWindow.rightSpacerWidth > 0) columns.push(tableSpacerColumn('right', columnWindow.rightSpacerWidth));
    return columns;
  }

  function tableRenderedColumnSpan(columnWindow) {
    return tableRenderedColumns(columnWindow).length;
  }

  function tableSpacerColumn(side, width) {
    return {
      id: `virtual-spacer:${side}`,
      type: 'none',
      spacer: true,
      width
    };
  }

  function tableColumnWidth(column) {
    const override = state.tableColumnWidths.get(column.id);
    if (Number.isFinite(override)) return override;
    if (column.id === 'index') return 44;
    if (column.id === 'molecule') return 74;
    if (column.id === 'name') return 160;
    if (column.id === 'smiles') return 180;
    return TABLE_DEFAULT_COLUMN_WIDTH;
  }

  // Use the same widths for layout and column virtualization to avoid jumps.
  function tableColumnWidthStyle(column) {
    const pinnedLeft = state.tablePinnedOffsets.get(column.id);
    if (pinnedLeft !== undefined) {
      const width = tableColumnWidth(column);
      return ` data-buret-pinned-column="true" style="position:sticky;left:${pinnedLeft}px;width:${width}px;min-width:${width}px;max-width:${width}px"`;
    }
    const width = tableColumnWidth(column);
    return ` style="width:${width}px;min-width:${width}px;max-width:${width}px"`;
  }

  function tableColumnResizable(column) {
    return !column.spacer && column.id !== 'molecule';
  }

  // The active sort, mapped onto table column ids so the header can carry the
  // shadcn-style direction arrow. Descriptor sorting wins, mirroring
  // compareWithDescriptorSort; plain file order draws no marker.
  function tableActiveSort() {
    if (state.descriptorSort?.id) {
      return {
        columnId: `descriptor:${state.descriptorSort.id}`,
        direction: state.descriptorSort.direction === 'desc' ? 'desc' : 'asc'
      };
    }
    const key = state.sort || 'index';
    if (key === 'index') return null;
    return { columnId: key.replace(/^desc:/, '').replace(/^numeric:/, ''), direction: key.startsWith('desc:') ? 'desc' : 'asc' };
  }

  function tableSortIndicatorHTML(direction) {
    const path = direction === 'desc'
      ? '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>'
      : '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>';
    return `<svg class="buret-grid-table-sort-indicator" aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  }

  function tableHeaderCellsHTML(columnWindow, searchColumns = new Set()) {
    const activeSort = tableActiveSort();
    return tableRenderedColumns(columnWindow).map(column => {
      if (column.spacer) return tableSpacerCellHTML('th', column);
      const sorted = activeSort?.columnId === column.id;
      const classes = [
        searchColumns.has(column.id) ? 'buret-grid-table-search-column' : '',
        column.type !== 'none' || column.id === 'index' ? 'buret-grid-table-filter-header' : '',
        sorted ? 'buret-grid-table-sorted' : ''
      ].filter(Boolean).join(' ');
      const className = classes ? ` class="${classes}"` : '';
      const sortAttr = sorted ? ` aria-sort="${activeSort.direction === 'desc' ? 'descending' : 'ascending'}"` : '';
      const filterToggle = column.type !== 'none' || column.id === 'index'
        ? ` data-buret-table-filter-toggle aria-pressed="${state.tableFiltersOpen ? 'true' : 'false'}" title="Show table filters" aria-label="Show table filters for ${escapeAttr(column.label)}"`
        : '';
      const content = `${escapeHTML(column.label)}${sorted ? tableSortIndicatorHTML(activeSort.direction) : ''}${
        tableColumnResizable(column)
          ? `<span class="buret-grid-table-resize" data-buret-table-resize="${escapeAttr(column.id)}" title="Drag to resize · double-click to reset" aria-hidden="true"></span>`
          : ''
      }`;
      if (column.id === 'index') {
        return `<th scope="col" data-column="${escapeHTML(column.id)}"${tableNumericAttr(column)}${className}${sortAttr}${filterToggle}${tableColumnWidthStyle(column)}>${content}</th>`;
      }
      return `<th scope="col" data-column="${escapeHTML(column.id)}"${tableNumericAttr(column)}${className}${sortAttr}${filterToggle}${column.title ? ` title="${escapeAttr(column.title)}"` : ''}${tableColumnWidthStyle(column)}>${content}</th>`;
    }).join('');
  }

  // Numeric columns are right-aligned and tabular, so a column's cells line up
  // digit by digit down the table.
  function tableNumericAttr(column) {
    return column.type === 'number' ? ' data-buret-grid-numeric="1"' : '';
  }

  // Running totals for the visible rows, mirroring the collection summary that
  // the table view otherwise leaves to the status footer.
  function tableTotalsHTML(rows, columnWindow) {
    const numericColumns = tableRenderedColumns(columnWindow)
      .filter(column => !column.spacer && column.type === 'number' && column.id !== 'index' && column.get)
      .slice(0, 4);
    const means = numericColumns.map(column => {
      const values = rows
        .map(row => Number.parseFloat(String(column.get(row) ?? '')))
        .filter(value => Number.isFinite(value));
      if (!values.length) return '';
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      const decimals = Math.abs(mean) >= 100 ? 1 : 2;
      return `<span>Mean ${escapeHTML(column.label)}<strong>${mean.toFixed(decimals)}</strong></span>`;
    }).filter(Boolean);
    return `
      <div class="buret-grid-table-totals" role="status">
        <span class="buret-grid-table-totals-count">${moleculeCountLabel(rows.length)}</span>
        ${means.join('')}
      </div>`;
  }

  function tableSpacerCellHTML(tagName, column) {
    const width = Math.max(0, Math.round(Number(column.width) || 0));
    return `<${tagName} class="buret-grid-table-column-spacer" data-column="${escapeHTML(column.id)}" style="width:${width}px;min-width:${width}px;max-width:${width}px"></${tagName}>`;
  }

  function tableRowHTML(row, columns, cfg) {
    const index = Number(row.index);
    const selected = state.selected.has(index);
    const className = `buret-grid-table-row${selected ? ' selected' : ''}${state.smartsMatches.has(index) ? ' smarts-match' : ''}`;
    const rowSearchMatch = tableRowMatchesSearch(row, columns);
    const selectionAttributes = capabilities(cfg).selection ? ' tabindex="0"' : '';
    return `
      <tr class="${className}" data-index="${escapeHTML(String(index))}" aria-selected="${selected ? 'true' : 'false'}"${selectionAttributes}>
        ${columns.map(column => {
          if (column.spacer) return tableSpacerCellHTML('td', column);
          const searchMatch = tableColumnMatchesSearch(row, column) || (column.id === 'molecule' && rowSearchMatch);
          const searchClass = searchMatch ? ' class="buret-grid-table-search-match"' : '';
          return `<td data-column="${escapeHTML(column.id)}"${tableNumericAttr(column)}${searchClass}${tableColumnWidthStyle(column)}>${tableCellHTML(row, column, cfg)}</td>`;
        }).join('')}${TABLE_FILL_CELL}
      </tr>`;
  }

  function tableCellHTML(row, column, cfg) {
    if (column.html) return column.html(row, cfg);
    const value = String(column.get(row) ?? '');
    const id = column.id.replace(/^(?:descriptor|prop):/u, '');
    // Enumerate library writes each product's reactants as Reactant N columns.
    if (value && /^(?:Scaffold|RGroup_(?:Core|R[1-9][0-9]*|Components)|Reactant [1-9][0-9]*)$/u.test(id)) {
      // A hydrogen substituent has nothing to draw but its letter.
      if (/^(?:\[\*(?::\d+)?\]\[H\]|\[H\]\[\*(?::\d+)?\])$/u.test(value)) {
        return `<div class="buret-grid-table-fragment buret-grid-table-hydrogen" role="img" aria-label="H" title="${escapeAttr(value)}">H</div>`;
      }
      const fragment = { index: 'fragment', smiles: value, fragment: true };
      return `<div class="buret-grid-table-fragment" data-buret-fragment-smiles="${escapeAttr(value)}" data-buret-molecule-picture role="img" aria-label="${escapeAttr(value)}" title="${escapeAttr(value)}">${drawRdkitPlaceholder(fragment)}</div>`;
    }
    return `<span class="buret-cell-marquee"><span>${tableHighlightedTextHTML(value)}</span></span>`;
  }

  function tableHighlightedTextHTML(text) {
    const rawQuery = String(state.query || '').trim();
    if (!rawQuery) return escapeHTML(text);
    const index = text.toLowerCase().indexOf(rawQuery.toLowerCase());
    if (index < 0) return escapeHTML(text);
    const before = text.slice(0, index);
    const match = text.slice(index, index + rawQuery.length);
    const after = text.slice(index + rawQuery.length);
    return `${escapeHTML(before)}<mark class="buret-grid-table-search-mark">${escapeHTML(match)}</mark>${escapeHTML(after)}`;
  }

  function tableSearchMatchColumns(rows, columns) {
    const query = tableSearchQuery();
    if (!query) return new Set();
    const matches = new Set();
    for (const column of columns) {
      if (column.spacer || column.type === 'none') continue;
      if (rows.some(row => tableColumnMatchesSearch(row, column, query))) matches.add(column.id);
    }
    return matches;
  }

  function tableColumnMatchesSearch(row, column, query = tableSearchQuery()) {
    if (!query || !column || column.spacer || column.type === 'none') return false;
    return normalize(tableColumnDisplayValue(row, column.id)).includes(query);
  }

  function tableRowMatchesSearch(row, columns, query = tableSearchQuery()) {
    if (!query) return false;
    return columns.some(column => tableColumnMatchesSearch(row, column, query));
  }

  function tableSearchQuery() {
    return normalize(state.query).trim();
  }

  function tableColumnPanelHTML(catalog, visibleColumns) {
    const manageable = catalog.filter(column => !column.fixed);
    const visible = new Set(visibleColumns.map(column => column.id));
    const query = state.tableColumnQuery;
    const matches = tableColumnPickerMatches(manageable, query);
    const shown = tableColumnPickerShown(matches);
    const visibleManageableCount = manageable.filter(column => visible.has(column.id)).length;
    const allManageableVisible = manageable.length > 0 && visibleManageableCount === manageable.length;
    return `
      <section class="buret-table-column-panel" aria-label="Table columns">
        <button type="button" class="buret-table-column-select-all" data-buret-table-column-action="toggle-all" aria-pressed="${allManageableVisible ? 'true' : 'false'}">
          <span class="buret-table-column-checkbox" aria-hidden="true">${allManageableVisible ? '✓' : ''}</span>
          <span>Select all / none</span>
        </button>
        <input type="search" class="buret-table-column-search" value="${escapeAttr(query)}" placeholder="Search" aria-label="Search columns" data-buret-table-column-search>
        <div class="buret-table-column-summary">${tableColumnPanelSummary(visible.size, catalog.length, shown.length, matches.length, manageable.length)}</div>
        <div class="buret-table-column-list">
          ${tableColumnPickerItemsHTML(shown, visible, matches.length)}
        </div>
      </section>`;
  }

  function tableColumnPickerShown(matches) {
    const limit = Math.max(TABLE_COLUMN_PICKER_LIMIT, Number(state.tableColumnVisibleLimit) || TABLE_COLUMN_PICKER_LIMIT);
    return matches.slice(0, limit);
  }

  function tableColumnPickerMatches(columns, query) {
    const normalized = String(query || '').trim().toLowerCase();
    return normalized
      ? columns.filter(column => tableColumnPickerSearchText(column).includes(normalized))
      : columns;
  }

  function tableColumnPickerSearchText(column) {
    return column.searchText || `${column.label} ${column.id} ${column.kind || ''} ${column.type || ''}`.toLowerCase();
  }

  function tableColumnPanelSummary(visibleCount, totalCount, shownCount, matchCount, manageableCount) {
    const visibleText = `${visibleCount.toLocaleString()} of ${totalCount.toLocaleString()} columns visible`;
    const shownText = matchCount === manageableCount
      ? `showing ${shownCount.toLocaleString()} of ${manageableCount.toLocaleString()} manageable columns`
      : `showing ${shownCount.toLocaleString()} of ${matchCount.toLocaleString()} matches`;
    return `${visibleText} · ${shownText}`;
  }

  function tableColumnPickerItemsHTML(columns, visible, matchCount = columns.length) {
    if (!columns.length) {
      return '<div class="buret-table-column-empty">No matching columns.</div>';
    }
    const items = columns.map(column => `
      <label class="buret-table-column-item" data-column-search="${escapeAttr(tableColumnPickerSearchText(column))}">
        <input type="checkbox" ${visible.has(column.id) ? 'checked' : ''} data-buret-table-column="${escapeAttr(column.id)}">
        <span>${escapeHTML(column.label)}</span>
        ${column.kind === 'descriptor' || column.kind === 'analysis'
          ? `<small>${escapeHTML(column.kind)}</small>`
          : ''}
      </label>
    `).join('');
    const remaining = Math.max(0, matchCount - columns.length);
    if (!remaining) return items;
    return `${items}
      <button type="button" class="buret-table-column-more" data-buret-table-column-show-more>
        Show next ${Math.min(TABLE_COLUMN_PICKER_LIMIT, remaining).toLocaleString()} columns
      </button>`;
  }

  // The panel is fixed, so it has to be placed against its trigger rather than
  // against the table it is rendered inside — that box scrolls and would clip
  // the panel to the height of the table.
  function positionTableColumnPanel(panel) {
    const trigger = document.getElementById('table-columns');
    positionFloatingColumnPanel(panel, trigger);
  }

  function positionFloatingColumnPanel(panel, trigger) {
    const margin = 8;
    const rect = trigger?.getBoundingClientRect();
    const width = panel.offsetWidth || 340;
    const top = rect ? rect.bottom + 6 : margin;
    const preferredLeft = rect
      ? (rect.left + width <= window.innerWidth - margin ? rect.left : rect.right - width)
      : margin;
    panel.style.top = `${Math.round(Math.max(margin, top))}px`;
    panel.style.left = `${Math.round(Math.min(Math.max(margin, preferredLeft), Math.max(margin, window.innerWidth - width - margin)))}px`;
  }

  function cardPropertyOrder(column) {
    if (column.id === 'smiles') return 0;
    if (column.kind === 'analysis') return 1;
    if (column.kind === 'descriptor') return 2;
    if (CARD_INTERNAL_PROPERTY_IDS.has(column.id)) return 4;
    return 3;
  }

  function cardPropertyCatalog() {
    const catalog = tableColumnCatalog();
    return catalog
      .filter(column => column.id === 'smiles' || !column.fixed)
      .sort((left, right) => cardPropertyOrder(left) - cardPropertyOrder(right));
  }

  function cardPropertyIsVisible(id, catalog = cardPropertyCatalog()) {
    if (state.cardPropertiesCustomized) return !state.cardHiddenProperties.has(id);
    if (!CARD_INTERNAL_PROPERTY_IDS.has(id)) return true;
    return !catalog.some(column => column.id !== 'smiles' && !CARD_INTERNAL_PROPERTY_IDS.has(column.id));
  }

  function ensureCustomCardHiddenProperties(catalog) {
    if (state.cardPropertiesCustomized) return;
    state.cardHiddenProperties = new Set(
      catalog.filter(column => !cardPropertyIsVisible(column.id, catalog)).map(column => column.id)
    );
    state.cardPropertiesCustomized = true;
  }

  function cardPropertyPanelSummary(visibleCount, totalCount, shownCount, matchCount) {
    const visibleText = `${visibleCount.toLocaleString()} of ${totalCount.toLocaleString()} visible`;
    if (matchCount !== totalCount) return `${visibleText} (${matchCount.toLocaleString()} matches)`;
    if (shownCount < totalCount) return `${visibleText} (${shownCount.toLocaleString()} shown)`;
    return visibleText;
  }

  function cardPropertyPickerItemsHTML(columns, visible, matchCount = columns.length) {
    if (!columns.length) {
      return '<div class="buret-table-column-empty">No matching properties.</div>';
    }
    const items = columns.map(column => `
      <label class="buret-table-column-item" data-column-search="${escapeAttr(tableColumnPickerSearchText(column))}">
        <input type="checkbox" ${visible.has(column.id) ? 'checked' : ''} data-buret-card-property="${escapeAttr(column.id)}">
        <span>${escapeHTML(column.label)}</span>
        ${column.kind === 'descriptor' || column.kind === 'analysis'
          ? `<small>${escapeHTML(column.kind)}</small>`
          : ''}
      </label>
    `).join('');
    const remaining = Math.max(0, matchCount - columns.length);
    if (!remaining) return items;
    return `${items}
      <button type="button" class="buret-table-column-more" data-buret-card-property-show-more>
        Show next ${Math.min(TABLE_COLUMN_PICKER_LIMIT, remaining).toLocaleString()} properties
      </button>`;
  }

  function syncCardPropertyPanel(cfg) {
    const existing = document.querySelector('.buret-card-property-panel');
    const catalog = cardPropertyCatalog();
    if (!state.cardPropertyPanelOpen || state.viewMode !== 'cards' || !state.showProperties || !catalog.length) {
      existing?.remove();
      state.cardPropertyPanelOutsideController?.abort();
      state.cardPropertyPanelOutsideController = null;
      return;
    }
    if (existing) {
      positionFloatingColumnPanel(existing, document.getElementById('card-properties'));
      return;
    }
    const panel = document.createElement('section');
    panel.className = 'buret-table-column-panel buret-card-property-panel';
    panel.setAttribute('aria-label', 'Card properties');
    panel.innerHTML = `
      <button type="button" class="buret-table-column-select-all" data-buret-card-property-action="toggle-all" aria-pressed="false">
        <span class="buret-table-column-checkbox" aria-hidden="true"></span>
        <span>Select all / none</span>
      </button>
      <input type="search" class="buret-table-column-search" value="${escapeAttr(state.cardPropertyQuery)}" placeholder="Search" aria-label="Search card properties" data-buret-card-property-search>
      <div class="buret-table-column-summary"></div>
      <div class="buret-table-column-list"></div>`;
    (root || document.body).appendChild(panel);
    bindCardPropertyPanel(panel, cfg);
  }

  function bindCardPropertyPanel(panel, cfg) {
    const trigger = document.getElementById('card-properties');
    positionFloatingColumnPanel(panel, trigger);
    state.cardPropertyPanelOutsideController?.abort();
    state.cardPropertyPanelOutsideController = new AbortController();
    const signal = state.cardPropertyPanelOutsideController.signal;
    const followTrigger = event => {
      if (event?.target instanceof Node && panel.contains(event.target)) return;
      positionFloatingColumnPanel(panel, document.getElementById('card-properties'));
    };
    window.addEventListener('resize', followTrigger, { signal });
    window.addEventListener('scroll', followTrigger, { capture: true, signal });
    document.addEventListener('pointerdown', event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.buret-card-property-panel, #card-properties')) return;
      closeCardPropertyPanel(cfg);
    }, { capture: true, signal });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeCardPropertyPanel(cfg);
      document.getElementById('card-properties')?.focus?.();
    }, { capture: true, signal });

    const renderList = () => {
      const catalog = cardPropertyCatalog();
      const visible = new Set(catalog.filter(column => cardPropertyIsVisible(column.id, catalog)).map(column => column.id));
      const matches = tableColumnPickerMatches(catalog, state.cardPropertyQuery);
      const limit = Math.max(TABLE_COLUMN_PICKER_LIMIT, Number(state.cardPropertyVisibleLimit) || TABLE_COLUMN_PICKER_LIMIT);
      const shown = matches.slice(0, limit);
      const allVisible = catalog.length > 0 && visible.size === catalog.length;
      const selectAll = panel.querySelector('[data-buret-card-property-action="toggle-all"]');
      if (selectAll) {
        selectAll.setAttribute('aria-pressed', allVisible ? 'true' : 'false');
        const mark = selectAll.querySelector('.buret-table-column-checkbox');
        if (mark) mark.textContent = allVisible ? '✓' : '';
      }
      const summary = panel.querySelector('.buret-table-column-summary');
      if (summary) {
        summary.textContent = cardPropertyPanelSummary(visible.size, catalog.length, shown.length, matches.length);
      }
      const list = panel.querySelector('.buret-table-column-list');
      if (!list) return;
      list.innerHTML = cardPropertyPickerItemsHTML(shown, visible, matches.length);
      list.querySelectorAll('[data-buret-card-property]').forEach(input => {
        input.addEventListener('change', event => {
          const propertyId = event.currentTarget.getAttribute('data-buret-card-property');
          if (!propertyId) return;
          const latestCatalog = cardPropertyCatalog();
          ensureCustomCardHiddenProperties(latestCatalog);
          if (event.currentTarget.checked) state.cardHiddenProperties.delete(propertyId);
          else state.cardHiddenProperties.add(propertyId);
          storeStringSet(CARD_HIDDEN_PROPERTIES_STORAGE_KEY, state.cardHiddenProperties);
          renderList();
          void render(cfg);
        });
      });
      list.querySelector('[data-buret-card-property-show-more]')?.addEventListener('click', event => {
        event.preventDefault();
        state.cardPropertyVisibleLimit += TABLE_COLUMN_PICKER_LIMIT;
        renderList();
      });
    };

    const search = panel.querySelector('[data-buret-card-property-search]');
    if (search) {
      const applySearch = () => {
        const nextQuery = String(search.value || '');
        if (nextQuery !== state.cardPropertyQuery) {
          state.cardPropertyVisibleLimit = TABLE_COLUMN_PICKER_LIMIT;
        }
        state.cardPropertyQuery = nextQuery;
        renderList();
      };
      search.addEventListener('input', applySearch);
      search.addEventListener('keyup', applySearch);
      search.addEventListener('change', applySearch);
      search.addEventListener('search', applySearch);
    }
    panel.querySelector('[data-buret-card-property-action="toggle-all"]')?.addEventListener('click', () => {
      const catalog = cardPropertyCatalog();
      const allVisible = catalog.every(column => cardPropertyIsVisible(column.id, catalog));
      state.cardPropertiesCustomized = true;
      if (allVisible) {
        state.cardHiddenProperties = new Set(catalog.map(column => column.id));
      } else {
        state.cardHiddenProperties = new Set();
      }
      storeStringSet(CARD_HIDDEN_PROPERTIES_STORAGE_KEY, state.cardHiddenProperties);
      renderList();
      void render(cfg);
    });
    renderList();
  }

  function bindTableColumnPanel(wrapper, cfg, catalog) {
    const panel = wrapper.querySelector('.buret-table-column-panel');
    if (!panel) return;
    positionTableColumnPanel(panel);
    state.tableColumnPanelOutsideController?.abort();
    state.tableColumnPanelOutsideController = new AbortController();
    // Follow the trigger instead of closing: the table's own horizontal scroll
    // does not move the toolbar, and restoring that scroll offset while the
    // panel opens used to close it again before it could be seen.
    const followTrigger = event => {
      if (event?.target instanceof Node && panel.contains(event.target)) return;
      positionTableColumnPanel(panel);
    };
    window.addEventListener('resize', followTrigger, {
      signal: state.tableColumnPanelOutsideController.signal
    });
    window.addEventListener('scroll', followTrigger, {
      capture: true,
      signal: state.tableColumnPanelOutsideController.signal
    });
    const handleOutsidePointerDown = event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.buret-table-column-panel, #table-columns')) return;
      closeTableColumnPanel(cfg);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, {
      capture: true,
      signal: state.tableColumnPanelOutsideController.signal
    });
    const manageable = catalog.filter(column => !column.fixed);
    const bindColumnToggles = () => {
      panel.querySelectorAll('[data-buret-table-column]').forEach(input => {
        input.addEventListener('change', event => {
          const columnId = event.currentTarget.getAttribute('data-buret-table-column');
          if (!columnId) return;
          if (event.currentTarget.checked) state.tableHiddenColumns.delete(columnId);
          else state.tableHiddenColumns.add(columnId);
          storeStringSet(TABLE_HIDDEN_COLUMNS_STORAGE_KEY, state.tableHiddenColumns);
          void render(cfg);
        });
      });
    };
    const bindShowMore = () => {
      panel.querySelector('[data-buret-table-column-show-more]')?.addEventListener('click', event => {
        event.preventDefault();
        state.tableColumnVisibleLimit += TABLE_COLUMN_PICKER_LIMIT;
        renderColumnList();
      });
    };
    const renderColumnList = () => {
      const list = panel.querySelector('.buret-table-column-list');
      if (!list) return;
      const visible = new Set(tableVisibleColumns(catalog).map(column => column.id));
      const matches = tableColumnPickerMatches(manageable, state.tableColumnQuery);
      const shown = tableColumnPickerShown(matches);
      list.innerHTML = tableColumnPickerItemsHTML(shown, visible, matches.length);
      const summary = panel.querySelector('.buret-table-column-summary');
      if (summary) {
        summary.textContent = tableColumnPanelSummary(visible.size, catalog.length, shown.length, matches.length, manageable.length);
      }
      bindColumnToggles();
      bindShowMore();
    };
    const search = panel.querySelector('[data-buret-table-column-search]');
    if (search) {
      const applySearch = () => {
        const nextQuery = String(search.value || '');
        if (nextQuery !== state.tableColumnQuery) {
          state.tableColumnVisibleLimit = TABLE_COLUMN_PICKER_LIMIT;
        }
        state.tableColumnQuery = nextQuery;
        renderColumnList();
      };
      search.addEventListener('input', applySearch);
      search.addEventListener('keyup', applySearch);
      search.addEventListener('change', applySearch);
      search.addEventListener('search', applySearch);
    }
    bindColumnToggles();
    bindShowMore();
    panel.querySelectorAll('[data-buret-table-column-action]').forEach(button => {
      button.addEventListener('click', event => {
        const action = event.currentTarget.getAttribute('data-buret-table-column-action');
        const descriptorIds = catalog.filter(column => column.kind === 'descriptor').map(column => column.id);
        const matchedIds = tableColumnPickerMatches(manageable, state.tableColumnQuery).map(column => column.id);
        if (action === 'toggle-all') {
          const allVisible = manageable.every(column => !state.tableHiddenColumns.has(column.id));
          manageable.forEach(column => {
            if (allVisible) state.tableHiddenColumns.add(column.id);
            else state.tableHiddenColumns.delete(column.id);
          });
        } else if (action === 'show-all') {
          state.tableHiddenColumns.clear();
        } else if (action === 'show-matches') {
          const matched = new Set(matchedIds);
          manageable.forEach(column => {
            if (matched.has(column.id)) state.tableHiddenColumns.delete(column.id);
            else state.tableHiddenColumns.add(column.id);
          });
        } else if (action === 'hide-matches') {
          matchedIds.forEach(id => state.tableHiddenColumns.add(id));
        } else if (action === 'hide-descriptors') {
          descriptorIds.forEach(id => state.tableHiddenColumns.add(id));
        } else if (action === 'show-descriptors') {
          descriptorIds.forEach(id => state.tableHiddenColumns.delete(id));
        }
        storeStringSet(TABLE_HIDDEN_COLUMNS_STORAGE_KEY, state.tableHiddenColumns);
        void render(cfg);
      });
    });
  }

  function bindTableFilterControls(wrapper, cfg) {
    wrapper.querySelectorAll('[data-buret-table-filter]').forEach(input => {
      input.addEventListener('input', event => {
        const columnId = event.currentTarget.getAttribute('data-buret-table-filter');
        const part = event.currentTarget.getAttribute('data-buret-table-filter-part');
        if (!columnId || !part) return;
        const current = { ...state.tableColumnFilters[columnId] };
        current.type = part === 'text' ? 'text' : 'number';
        current[part] = String(event.currentTarget.value || '');
        if (tableColumnFilterEmpty(current)) delete state.tableColumnFilters[columnId];
        else state.tableColumnFilters[columnId] = current;
        scheduleTableFilterRefresh(cfg);
      });
    });
  }

  function scheduleTableFilterRefresh(cfg) {
    clearTimeout(state.tableFilterTimer);
    state.tableFilterTimer = setTimeout(() => refresh(cfg), 180);
  }

  function tableColumnFilterEmpty(filter) {
    if (!filter) return true;
    if (filter.type === 'number') return !String(filter.min || '').trim() && !String(filter.max || '').trim();
    return !String(filter.text || '').trim() && !(filter.values?.length > 0);
  }

  function inferPropColumnType(rows, key) {
    let seen = 0;
    for (const row of rows) {
      const value = row.props?.[key];
      if (value === undefined || value === null || String(value).trim() === '') continue;
      seen += 1;
      if (!Number.isFinite(Number(value))) return 'text';
      if (seen >= 50) break;
    }
    return seen > 0 ? 'number' : 'text';
  }

  // Every value the table shows, every analysis channel and every filter reads
  // a column through these two, so a value range set on a column is applied
  // once here instead of in each consumer.
  function tableColumnDisplayValue(row, columnId) {
    return clampTextToValueRange(
      tableColumnRawDisplayValue(row, columnId),
      state.columnValueRanges.get(columnId)
    );
  }

  function tableColumnRawDisplayValue(row, columnId) {
    if (columnId === 'index') return String(Number(row.index) + 1);
    if (columnId === 'name') return row.name || `Molecule ${Number(row.index) + 1}`;
    if (columnId === 'smiles') return rowSmiles(row);
    if (columnId.startsWith('prop:')) return String(row.props?.[columnId.slice(5)] ?? '');
    if (columnId.startsWith('descriptor:')) return descriptorDisplayValue(row.descriptors?.[columnId.slice('descriptor:'.length)]);
    if (columnId.startsWith('analysis:')) return analysisDisplayValue(row.analyses?.[columnId.slice('analysis:'.length)]);
    return '';
  }

  function tableColumnNumericValue(row, columnId) {
    return clampToValueRange(
      tableColumnRawNumericValue(row, columnId),
      state.columnValueRanges.get(columnId)
    );
  }

  function tableColumnRawNumericValue(row, columnId) {
    if (columnId === 'index') return Number(row.index) + 1;
    if (columnId.startsWith('descriptor:')) return descriptorNumericValue(row.descriptors?.[columnId.slice('descriptor:'.length)]);
    if (columnId.startsWith('analysis:')) {
      const value = row.analyses?.[columnId.slice('analysis:'.length)]?.value;
      return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
    }
    const text = tableColumnRawDisplayValue(row, columnId).trim();
    if (!text) return Number.NaN;
    const value = Number(text);
    return Number.isFinite(value) ? value : Number.NaN;
  }

  // A range limits a number; anything that is not one - a blank cell, a name,
  // a censored "<0.1" - is left exactly as it was.
  function clampToValueRange(value, range) {
    if (!range || !Number.isFinite(value)) return value;
    if (Number.isFinite(range.min) && value < range.min) return range.min;
    if (Number.isFinite(range.max) && value > range.max) return range.max;
    return value;
  }

  function clampTextToValueRange(text, range) {
    if (!range) return text;
    const raw = String(text ?? '');
    if (!raw.trim()) return raw;
    const value = Number(raw);
    if (!Number.isFinite(value)) return raw;
    const clamped = clampToValueRange(value, range);
    return clamped === value ? raw : String(clamped);
  }

  // Blank means "no limit on this side". A bound that is not a number comes
  // back as NaN so the caller refuses the whole range instead of quietly
  // dropping one side of it.
  function parseValueRangeBound(value) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const number = Number(text);
    return Number.isFinite(number) ? number : Number.NaN;
  }

  function formatValueRangeBound(value, fallback) {
    return Number.isFinite(value) ? formatMoleculeDetailNumber(value) : fallback;
  }

  function formatMoleculeDetailNumber(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return String(value ?? '');
    if (Number.isInteger(numeric)) return numeric.toLocaleString();
    const magnitude = Math.abs(numeric);
    const decimals = magnitude >= 100 ? 1 : magnitude >= 10 ? 2 : 3;
    return numeric.toFixed(decimals).replace(/\.?0+$/u, '');
  }

  // Property cells are the ones that reach a saved file, so the limits are
  // applied to them where rows are materialised as well as where they are read.
  function applyColumnValueRanges(row) {
    if (!state.columnValueRanges.size) return row;
    let props = null;
    for (const [columnId, range] of state.columnValueRanges) {
      if (!columnId.startsWith('prop:')) continue;
      const key = columnId.slice(5);
      const source = props || row.props || {};
      if (!(key in source)) continue;
      const before = String(source[key] ?? '');
      const after = clampTextToValueRange(before, range);
      if (after === before) continue;
      props = { ...source, [key]: after };
    }
    return props ? { ...row, props } : row;
  }

  function installCardDrag(el, row) {
    const record = gridDragRecord(row);
    if (!record) return;
    let cardDragSourceAllowed = true;
    el.draggable = true;
    el.addEventListener('pointerdown', event => {
      cardDragSourceAllowed = isCardDragSource(event.target);
    }, true);
    el.addEventListener('dragstart', event => {
      if (!cardDragSourceAllowed || !isCardDragSource(event.target)) {
        event.preventDefault();
        return;
      }
      const records = gridDragRecordsForRow(row, window.BuretteConfig?.documentId || window.location.href);
      const selectedCount = state.selected.has(Number(row.index)) && state.selected.size > 1 ? state.selected.size : 1;
      if (records.length !== selectedCount || records.length > 200 || records.reduce((size, record) => size + new TextEncoder().encode(record.text).length, 0) > 24 * 1024 * 1024) {
        event.preventDefault();
        setStatus('[grid] Drag up to 200 loaded molecules (24 MB). Load the selected rows before dragging the whole selection.', 'error');
        return;
      }
      if (!records.length) {
        event.preventDefault();
        return;
      }
      const payload = { paths: [], records };
      try {
        event.dataTransfer?.setData(STRUCTURE_DRAG_MIME, JSON.stringify(payload));
        event.dataTransfer?.setData('text/plain', records.map(item => item.text.trimEnd()).join('\n') + '\n');
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
        const preview = document.createElement('div');
        preview.className = 'buret-structure-drag-preview';
        preview.textContent = records.length === 1 ? records[0].path.split('/').pop() : `${records.length} molecules`;
        document.body.appendChild(preview);
        event.dataTransfer?.setDragImage(preview, 12, 12);
        requestAnimationFrame(() => preview.remove());
        activeStructureDrag = true;
        post('structureDragStart', '', { payload });
      } catch (_) {}
    });
    el.addEventListener('dragend', () => {
      activeStructureDrag = false;
      cardDragSourceAllowed = true;
      post('structureDragEnd', '');
    });
  }

  function isCardDragSource(target) {
    if (!(target instanceof Element)) return true;
    return !target.closest('[data-buret-card-resize], button, input, select, textarea, [contenteditable="true"]');
  }

  function installCardDrop(el, row, cfg) {
    el.addEventListener('dragover', event => {
      if (!dataTransferHasStructurePayload(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      el.classList.add('buret-card-drop-target');
    });
    el.addEventListener('dragleave', event => {
      const next = event.relatedTarget;
      if (next instanceof Node && el.contains(next)) return;
      el.classList.remove('buret-card-drop-target');
    });
    el.addEventListener('drop', event => {
      if (!dataTransferHasStructurePayload(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      el.classList.remove('buret-card-drop-target');
      const payload = readStructureDropPayload(event.dataTransfer);
      const sourceCount = payload ? payload.records.length + payload.paths.length + payload.files.length : 0;
      if (!payload || sourceCount !== 1) {
        setStatus('[grid] Drop a single molecule record or file to replace a grid row.', 'error');
        return;
      }
      void replaceGridRowFromDropPayload(row, payload, cfg);
    });
  }

  function dataTransferHasStructurePayload(dataTransfer) {
    const types = dataTransfer?.types;
    if (!types) return false;
    if (typeof types.includes === 'function') return types.includes(STRUCTURE_DRAG_MIME) || types.includes('Files');
    if (typeof types.contains === 'function') return types.contains(STRUCTURE_DRAG_MIME) || types.contains('Files');
    try {
      const values = Array.from(types);
      return values.includes(STRUCTURE_DRAG_MIME) || values.includes('Files');
    } catch (_) {
      return false;
    }
  }

  function readStructureDropPayload(dataTransfer) {
    try {
      const raw = dataTransfer?.getData(STRUCTURE_DRAG_MIME);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          const paths = Array.isArray(parsed?.paths)
            ? [...new Set(parsed.paths.map(path => String(path || '').trim()).filter(Boolean))]
            : [];
          const records = Array.isArray(parsed?.records)
            ? parsed.records.map(normalizeStructureDropRecord).filter(Boolean)
            : [];
          return { paths, records, files: [] };
        } catch (_) {}
      }
      const files = Array.from(dataTransfer?.files || []);
      const paths = [...new Set(files.map(file => String(file?.path || '').trim()).filter(Boolean))];
      const inlineFiles = files.filter(file => !String(file?.path || '').trim());
      if (paths.length > 0 || inlineFiles.length > 0) return { paths, records: [], files: inlineFiles };
    } catch (_) {
      return null;
    }
    return null;
  }

  async function appendGridRecordsFromHost(body, cfg) {
    if (state.remoteMode) {
      setStatus('[grid] Browser append is unavailable for the desktop paged grid.', 'error');
      return;
    }
    const records = Array.isArray(body.records)
      ? body.records.map(normalizeStructureDropRecord).filter(Boolean)
      : [];
    const suppliedRows = Array.isArray(body.rows)
      ? body.rows.map(normalizeGridAppendRow).filter(Boolean)
      : [];
    const errors = [];
    const paths = [...new Set(Array.isArray(body.paths) ? body.paths.map(path => String(path || '').trim()).filter(Boolean) : [])];
    for (const path of paths) {
      try {
        const response = await hostRequest('readStructureText', { path });
        const record = normalizeStructureDropRecord({
          path,
          inputExtension: structureRecordExtension(null, path),
          text: response.text
        });
        if (record) records.push(record);
        else errors.push(`${path}: file is empty`);
      } catch (error) {
        errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const appendedRows = [];
    let nextIndex = nextGridRowIndex();
    for (const row of suppliedRows) {
      appendedRows.push({ ...row, index: nextIndex });
      nextIndex += 1;
    }
    for (const record of records) {
      const result = gridRowsFromStructureRecord(record, cfg, nextIndex);
      if (result.error) errors.push(result.error);
      appendedRows.push(...result.rows);
      nextIndex += result.rows.length;
    }
    if (!appendedRows.length) {
      setStatus(errors[0] || '[grid] No supported molecule records were provided for append.', 'error');
      return;
    }
    pushUndoSnapshot('append molecules');
    state.all.push(...appendedRows);
    window.BuretteGridRecords = state.all;
    state.selected.clear();
    state.chemicalSpaceFilterActive = false;
    state.selectionAnchorIndex = null;
    state.svgCache.clear();
    state.xyzrenderCardCache.clear();
    invalidateTableColumnCatalog();
    markGridDirty('appended molecules');
    refresh(cfg);
    const message = `[grid] Added ${appendedRows.length.toLocaleString()} molecule${appendedRows.length === 1 ? '' : 's'}.`;
    setStatus(errors.length ? `${message} Skipped ${errors.length.toLocaleString()} unsupported source${errors.length === 1 ? '' : 's'}: ${errors[0]}` : message, errors.length ? 'error' : 'info');
  }

  function gridRowsFromStructureRecord(record, cfg, startIndex) {
    const extension = structureRecordExtension(record, record?.path);
    const targetFormat = String(cfg?.format || '').toLowerCase();
    const sourceFormat = extension === 'sdf' || extension === 'sd'
      ? 'sdf'
      : extension === 'smi' || extension === 'smiles'
      ? 'smiles'
      : '';
    if (!sourceFormat || sourceFormat !== targetFormat) {
      return {
        rows: [],
        error: `${record?.path || 'Molecule record'}: cannot append ${sourceFormat || extension || 'unknown'} records to ${targetFormat || 'this'} grid`
      };
    }
    const recordTexts = sourceFormat === 'sdf'
      ? splitSdfDropRecords(record.text)
      : String(record.text || '').split(/\r?\n/u).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    const rows = [];
    for (const text of recordTexts) {
      const index = startIndex + rows.length;
      const patch = recordToGridRowPatch({ ...record, text }, { index, name: `Molecule ${index + 1}`, props: {} });
      if (!patch) continue;
      rows.push({
        index,
        name: patch.name,
        molblock: patch.molblock || '',
        smiles: patch.smiles || '',
        props: patch.props || {}
      });
    }
    return {
      rows,
      error: rows.length ? '' : `${record?.path || 'Molecule record'}: no supported molecule records found`
    };
  }

  function normalizeGridAppendRow(row) {
    if (!row || typeof row !== 'object') return null;
    const props = row.props && typeof row.props === 'object'
      ? Object.fromEntries(Object.entries(row.props)
        .filter(([key, value]) => String(key).trim() && String(value ?? '').trim())
        .map(([key, value]) => [String(key), String(value)]))
      : {};
    const descriptors = row.descriptors && typeof row.descriptors === 'object' ? row.descriptors : null;
    return {
      name: String(row.name || '').trim() || 'Molecule',
      molblock: String(row.molblock || '').trimEnd(),
      smiles: String(row.smiles || '').trim(),
      props,
      ...(descriptors ? { descriptors } : {})
    };
  }

  function splitSdfDropRecords(text) {
    const records = [];
    let lines = [];
    const finish = () => {
      const record = lines.join('\n').trim();
      lines = [];
      if (record) records.push(record);
    };
    for (const line of String(text || '').replace(/\r\n?/gu, '\n').split('\n')) {
      if (/^\s*\$\$\$\$\s*$/u.test(line)) finish();
      else lines.push(line);
    }
    finish();
    return records;
  }

  async function replaceGridRowFromDropPayload(row, payload, cfg) {
    let record = payload.records[0] || null;
    if (!record && payload.files.length === 1) {
      const file = payload.files[0];
      if (Number(file?.size || 0) > 25 * 1024 * 1024) {
        setStatus('[grid] Dropped file is larger than the 25 MB row-replacement limit.', 'error');
        return;
      }
      try {
        const text = typeof file?.text === 'function' ? await file.text() : '';
        record = normalizeStructureDropRecord({
          path: String(file?.name || 'dropped-structure'),
          inputExtension: structureRecordExtension(null, file?.name),
          text
        });
      } catch (error) {
        setStatus(`[grid] Could not read dropped file: ${error instanceof Error ? error.message : String(error)}`, 'error');
        return;
      }
    }
    if (!record && payload.paths.length === 1) {
      const path = payload.paths[0];
      try {
        const response = await hostRequest('readStructureText', { path });
        record = normalizeStructureDropRecord({
          path,
          inputExtension: structureRecordExtension(null, path),
          text: response.text
        });
      } catch (error) {
        setStatus(`[grid] Could not read dropped file: ${error instanceof Error ? error.message : String(error)}`, 'error');
        return;
      }
    }
    const recordExtension = structureRecordExtension(record, record?.path);
    if ((recordExtension === 'sdf' || recordExtension === 'sd') && splitSdfDropRecords(record?.text).length !== 1) {
      setStatus('[grid] Drop exactly one SDF molecule to replace a grid row.', 'error');
      return;
    }
    const patch = recordToGridRowPatch(record, row);
    if (!patch) {
      setStatus('[grid] Dropped molecule record is not supported for grid row replacement.', 'error');
      return;
    }
    if (replaceGridRow(row, patch, cfg)) {
      setStatus(`[grid] Replaced ${row.name || `Molecule ${Number(row.index) + 1}`} with ${patch.name}. Unsaved changes.`);
    }
  }

  function normalizeStructureDropRecord(record) {
    const text = String(record?.text || '').trim();
    if (!text) return null;
    const path = String(record?.path || '').trim();
    const inputExtension = structureRecordExtension(record, path);
    return { path, inputExtension, text };
  }

  function structureRecordExtension(record, path) {
    const explicit = String(record?.inputExtension || '').trim().toLowerCase().replace(/^\./u, '');
    if (explicit) return explicit;
    const match = String(path || '').match(/\.([a-z0-9]+)$/iu);
    return match ? match[1].toLowerCase() : '';
  }

  function recordToGridRowPatch(record, row) {
    const extension = structureRecordExtension(record, record?.path);
    const text = String(record?.text || '').trim();
    if (!text) return null;
    const fallbackName = row?.name || `Molecule ${Number(row?.index) + 1 || 1}`;
    // Ketcher hands a reaction edit back as an RDfile record: the RXN block plus
    // the reaction SMILES it exported as a field, the way a molecule edit rides
    // back as an SDF record with a SMILES field.
    if (extension === 'rxn' || extension === 'rdf') {
      const parsed = parseReactionRecordPatch(text);
      if (!parsed) return null;
      return {
        name: structureRecordDisplayName(record, parsed.title, fallbackName),
        molblock: parsed.molblock,
        smiles: parsed.smiles,
        props: { ...row?.props, ...parsed.props }
      };
    }
    if (extension === 'sdf' || extension === 'sd' || extension === 'mol') {
      const parsed = parseSdfRecordPatch(text);
      const molblock = parsed.molblock;
      if (!molblock) return null;
      const title = molblock.split(/\r?\n/u).find(line => line.trim()) || '';
      return {
        name: structureRecordDisplayName(record, title, fallbackName),
        molblock,
        smiles: parsed.smiles,
        props: { ...row?.props, ...parsed.props }
      };
    }
    if (extension === 'smi' || extension === 'smiles') {
      const firstLine = text.split(/\r?\n/u).find(line => line.trim()) || '';
      const parts = firstLine.trim().split(/\s+/u);
      const smiles = parts[0] || '';
      if (!smiles) return null;
      const inlineName = parts.slice(1).join(' ');
      return {
        name: structureRecordDisplayName(record, inlineName, fallbackName),
        molblock: '',
        smiles
      };
    }
    return null;
  }

  function structureRecordDisplayName(record, preferred, fallback) {
    const value = String(preferred || '').trim();
    if (value) return value;
    const path = String(record?.path || '').trim();
    const base = path.split(/[\\/]/u).pop()?.replace(/\.[^.]+$/u, '').trim();
    return base || String(fallback || '').trim() || 'Molecule';
  }

  // Reads one MDL reaction record: a bare $RXN block, or an RDfile record whose
  // $DTYPE/$DATUM fields carry the reaction SMILES beside it. The `$MOL` lines
  // inside the block separate its components and are kept.
  function parseReactionRecordPatch(text) {
    const lines = String(text || '').replace(/\r\n?/gu, '\n').split('\n');
    const block = [];
    const props = {};
    let field = '';
    let inStructure = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('$DTYPE ')) {
        inStructure = false;
        field = trimmed.slice(7).trim();
        continue;
      }
      if (trimmed.startsWith('$DATUM ')) {
        if (field) props[field] = trimmed.slice(7).trim();
        continue;
      }
      if (trimmed.startsWith('$RXN')) {
        inStructure = true;
        block.push(line);
        continue;
      }
      if (trimmed.startsWith('$MOL')) {
        if (inStructure) block.push(line);
        continue;
      }
      if (trimmed.startsWith('$')) continue;
      if (inStructure) block.push(line);
    }
    const molblock = block.join('\n').trimEnd();
    if (!looksLikeRxnBlockText(molblock)) return null;
    const smilesKey = Object.keys(props).find(key => key.toLowerCase() === 'smiles');
    const smiles = smilesKey ? String(props[smilesKey] || '').trim() : '';
    if (smilesKey) delete props[smilesKey];
    return {
      molblock,
      smiles: looksLikeReactionSmilesValue(smiles) ? smiles : '',
      props,
      title: String(block[1] || '').trim()
    };
  }

  function parseSdfRecordPatch(text) {
    const record = String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split(/\n\$\$\$\$\s*/u)[0]
      .trimEnd();
    const lines = record.split('\n');
    const propStart = lines.findIndex(line => /^>\s*</u.test(line));
    const molblockLines = propStart >= 0 ? lines.slice(0, propStart) : lines;
    const props = propStart >= 0 ? parseSdfRecordProps(lines.slice(propStart)) : {};
    const smilesKey = Object.keys(props).find(key => key.toLowerCase() === 'smiles');
    const smiles = smilesKey ? String(props[smilesKey] || '').trim() : '';
    if (smilesKey) delete props[smilesKey];
    return {
      molblock: molblockLines.join('\n').trimEnd(),
      smiles,
      props
    };
  }

  function parseSdfRecordProps(lines) {
    const props = {};
    for (let index = 0; index < lines.length; index++) {
      const header = String(lines[index] || '').match(/^>\s*<([^>]+)>/u);
      if (!header) continue;
      const key = header[1].trim();
      if (!key) continue;
      const values = [];
      index++;
      while (index < lines.length) {
        const line = String(lines[index] || '');
        if (/^>\s*</u.test(line)) {
          index--;
          break;
        }
        if (!line.trim()) break;
        values.push(line);
        index++;
      }
      props[key] = values.join('\n').trimEnd();
    }
    return props;
  }

  function renameGridRow(row, value, cfg) {
    if (state.closeTransitionActive || state.saveAsPending || !capabilities(cfg).editing) return false;
    const name = String(value ?? '').trim();
    if (!name || name.length > 160 || /[\r\n\u0000]/u.test(name)) return false;
    const current = state.rows.find(candidate => Number(candidate.index) === Number(row.index));
    if (!current || current.name === name) return false;
    const props = { ...current.props };
    // Name takes precedence over the molfile title when an SDF is reopened.
    // Keep identifiers (ID, compound_id, etc.) independent of the display name.
    for (const key of Object.keys(props)) {
      if (key.toLowerCase() === 'name') props[key] = name;
    }
    const molblock = current.molblock
      ? String(current.molblock).replace(/^[^\r\n]*/u, () => name)
      : current.molblock;
    pushUndoSnapshot('Rename Molecule');
    return replaceGridRow(current, { ...current, name, props, molblock }, cfg, { undo: false });
  }

  function beginGridRowRename(row, cfg) {
    if (state.closeTransitionActive || state.saveAsPending || !capabilities(cfg).editing) return;
    const rowElement = root.querySelector(`[data-index="${Number(row.index)}"]`);
    const target = rowElement?.querySelector('td[data-column="name"], .buret-card-body h2')
      || rowElement?.querySelector('td[data-column]');
    if (!target || target.querySelector('input')) return;
    const previous = [...target.childNodes];
    const input = document.createElement('input');
    input.className = 'buret-grid-name-input';
    input.setAttribute('aria-label', 'Compound name');
    input.maxLength = 160;
    input.value = row.name || '';
    target.replaceChildren(input);
    let finished = false;
    const finish = (commit, restoreFocus = false) => {
      if (finished) return;
      finished = true;
      target.replaceChildren(...previous);
      if (commit) renameGridRow(row, input.value, cfg);
      if (restoreFocus) rowElement.focus({ preventScroll: true });
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        finish(event.key === 'Enter', true);
      }
    });
    input.focus();
    input.select();
  }

  function replaceGridRow(row, patch, cfg, options = {}) {
    if (state.closeTransitionActive || state.saveAsPending) return false;
    if (!capabilities(cfg).editing) return false;
    const index = Number(row?.index);
    if (!Number.isFinite(index)) return false;
    if (options.undo !== false) pushUndoSnapshot('Replace Molecule');
    let replaced = false;
    const replace = candidate => {
      if (Number(candidate?.index) !== index) return candidate;
      replaced = true;
      return {
        ...candidate,
        name: patch.name,
        molblock: patch.molblock,
        smiles: patch.smiles,
        index: candidate.index,
        props: patch.props || candidate.props || {}
      };
    };
    state.rows = state.rows.map(replace);
    if (!replaced) return false;
    if (!state.remoteMode) state.all = state.all.map(replace);
    state.rowPatches.set(index, {
      name: patch.name,
      molblock: patch.molblock,
      smiles: patch.smiles,
      props: patch.props || row.props || {}
    });
    invalidateTableColumnCatalog();
    state.svgCache.clear();
    state.xyzrenderCardCache.clear();
    markGridDirty('row edits');
    void render(cfg);
    return true;
  }

  function duplicateGridRow(row, cfg) {
    if (state.closeTransitionActive || state.saveAsPending) return false;
    if (!capabilities(cfg).editing) return false;
    const index = Number(row?.index);
    if (!Number.isFinite(index)) return false;
    pushUndoSnapshot('Duplicate Molecule');
    const duplicate = {
      ...row,
      index: nextGridRowIndex(),
      name: `${row.name || `Molecule ${index + 1}`} copy`,
      props: { ...row.props }
    };
    insertAfterRow(state.rows, index, duplicate);
    if (state.remoteMode) state.insertedRows.push(duplicate);
    else insertAfterRow(state.all, index, duplicate);
    invalidateTableColumnCatalog();
    state.totalRows += 1;
    if (state.remoteMode) {
      const previousTotalHint = Number(state.recordsTotalHint);
      state.recordsTotalHint = Number.isFinite(previousTotalHint)
        ? previousTotalHint + 1
        : state.totalRows;
    }
    markGridDirty('row edits');
    void render(cfg);
    return true;
  }

  function insertAfterRow(rows, index, row) {
    const position = rows.findIndex(candidate => Number(candidate.index) === index);
    if (position >= 0) rows.splice(position + 1, 0, row);
    else rows.push(row);
  }

  // A paged collection only holds one window client-side, so an operation that
  // walked the whole collection passes what it read: a new row must not be
  // given the index of a row that simply was not loaded.
  function nextGridRowIndex(knownRows = []) {
    const indexes = [...state.rows, ...state.all, ...state.insertedRows, ...knownRows]
      .map(row => Number(row?.index))
      .filter(Number.isFinite);
    return indexes.length ? Math.max(...indexes) + 1 : 0;
  }

  // Split Multiple Value Rows. Pure on purpose: a cell holding "5.2; 7.1"
  // becomes two rows, the row that was there keeps the first value - so its id,
  // its selection and everything already computed for it stay attached - and
  // the rest are born beside it.
  function splitCellValues(text, delimiter) {
    const raw = String(text ?? '');
    if (!delimiter) return raw.trim() ? [raw] : [];
    return raw.split(delimiter).map(part => part.trim()).filter(part => part !== '');
  }

  function planMultipleValueRowSplit(rows, propKey, delimiter, firstNewIndex) {
    const patches = [];
    const inserts = [];
    let nextIndex = Number(firstNewIndex) || 0;
    for (const row of rows) {
      const values = splitCellValues(row?.props?.[propKey], delimiter);
      if (values.length < 2) continue;
      const index = Number(row.index);
      if (!Number.isSafeInteger(index) || index < 0) continue;
      patches.push({ index, row: { ...row, props: { ...row.props, [propKey]: values[0] } } });
      for (const value of values.slice(1)) {
        inserts.push({
          afterIndex: index,
          row: { ...row, index: nextIndex++, props: { ...row.props, [propKey]: value } }
        });
      }
    }
    return { patches, inserts };
  }

  async function splitGridMultipleValueRows(body, cfg) {
    if (state.closeTransitionActive || state.saveAsPending) return;
    if (!capabilities(cfg).editing) return;
    const columnId = String(body.columnId || '');
    const propKey = columnId.startsWith('prop:') ? columnId.slice('prop:'.length) : '';
    const delimiter = String(body.delimiter ?? '');
    const label = String(body.columnLabel || propKey || columnId);
    if (!propKey || !delimiter) {
      setStatus('[grid] Splitting rows needs a data column and a separator.', 'error');
      return;
    }
    if (!requireCollectionIndexReady('splitting rows')) return;
    const rows = state.remoteMode
      ? await collectAllRemoteRows(cfg, '', 'index', 'the row split', 'collection')
      : currentLocalCollectionRows();
    if (state.closeTransitionActive || state.saveAsPending) return;
    const plan = planMultipleValueRowSplit(rows, propKey, delimiter, nextGridRowIndex(rows));
    if (plan.inserts.length === 0) {
      setStatus(`[grid] No row holds more than one value in ${label}.`);
      return;
    }
    pushUndoSnapshot('Split Multiple Value Rows');
    for (const patch of plan.patches) {
      state.rowPatches.set(patch.index, {
        name: patch.row.name,
        molblock: patch.row.molblock,
        smiles: patch.row.smiles,
        props: patch.row.props
      });
    }
    if (state.remoteMode) {
      // The window that is loaded shows the split at once; the rows outside it
      // carry their patch when their page arrives, and every new row is part of
      // the collection that gets saved.
      state.rows = applyVirtualGridEdits(state.rows);
      const loaded = new Set(state.rows.map(row => Number(row.index)));
      for (const insert of plan.inserts) {
        state.insertedRows.push(insert.row);
        if (loaded.has(insert.afterIndex)) insertAfterRow(state.rows, insert.afterIndex, insert.row);
      }
      state.totalRows += plan.inserts.length;
      const previousTotalHint = Number(state.recordsTotalHint);
      state.recordsTotalHint = Number.isFinite(previousTotalHint)
        ? previousTotalHint + plan.inserts.length
        : state.totalRows;
    } else {
      for (const insert of plan.inserts) insertAfterRow(state.all, insert.afterIndex, insert.row);
    }
    invalidateTableColumnCatalog();
    markGridDirty('row edits');
    if (state.remoteMode) void render(cfg);
    else refresh(cfg);
    setStatus(`[grid] Split ${plan.patches.length.toLocaleString()} row${plan.patches.length === 1 ? '' : 's'} of ${label} into ${(plan.patches.length + plan.inserts.length).toLocaleString()}.`);
  }

  // Pivot, Unpivot and Merge File by Key are worked out by the host over the
  // whole collection, so it reads the cells here first: one array per row, the
  // row's index followed by the text of every asked column. The revision lets
  // the edit that comes back be refused if the collection changed meanwhile.
  async function postGridTable(body, cfg) {
    const requestId = String(body.requestId || '');
    const columnIds = (Array.isArray(body.columnIds) ? body.columnIds : []).map(id => String(id || '')).filter(Boolean);
    try {
      if (!requireCollectionIndexReady('reading the table')) throw new Error('The collection is still being indexed.');
      const rows = await collectCurrentCollectionRows(cfg);
      post('gridTable', '', {
        requestId,
        sourceRevision: state.sourceRevision,
        rows: rows.map(row => [Number(row.index), ...columnIds.map(id => tableColumnRawDisplayValue(row, id))])
      });
    } catch (error) {
      post('gridTable', '', { requestId, error: error?.message || String(error) });
    }
  }

  // A row edit planned outside the grid arrives as cell changes: `set` writes
  // cells, an empty text clears one, `remove` drops cells by name.
  function editedRowProps(props, edit) {
    const next = { ...props };
    for (const key of Array.isArray(edit?.remove) ? edit.remove : []) delete next[String(key)];
    for (const [key, value] of Object.entries(edit?.set && typeof edit.set === 'object' ? edit.set : {})) {
      const text = String(value ?? '');
      if (!key.trim()) continue;
      if (text.trim()) next[key] = text;
      else delete next[key];
    }
    return next;
  }

  // Pure on purpose. An inserted row is a copy of the row it follows - the
  // structure with it - as that row was before its own patch, so a reshape can
  // describe every output row from the same source row.
  function planGridRowEdits(rows, body, firstNewIndex) {
    const byIndex = new Map(rows.map(row => [Number(row.index), row]));
    const hide = [...new Set((Array.isArray(body.hide) ? body.hide : []).map(Number))].filter(index => byIndex.has(index));
    const hidden = new Set(hide);
    const patches = [];
    const inserts = [];
    let nextIndex = Number(firstNewIndex) || 0;
    for (const patch of Array.isArray(body.patches) ? body.patches : []) {
      const row = byIndex.get(Number(patch?.index));
      if (!row || hidden.has(Number(row.index))) continue;
      patches.push({ index: Number(row.index), row: { ...row, props: editedRowProps(row.props || {}, patch) } });
    }
    for (const insert of Array.isArray(body.inserts) ? body.inserts : []) {
      const row = byIndex.get(Number(insert?.afterIndex));
      if (!row || hidden.has(Number(row.index))) continue;
      inserts.push({
        afterIndex: Number(row.index),
        row: { ...row, index: nextIndex++, props: editedRowProps(row.props || {}, insert) }
      });
    }
    return { patches, inserts, hide };
  }

  async function applyGridRowEdits(body, cfg) {
    const requestId = String(body.requestId || '');
    const refuse = error => post('gridRowEditsApplied', '', { requestId, error });
    if (state.closeTransitionActive || state.saveAsPending || !capabilities(cfg).editing) {
      refuse('The collection cannot be edited right now.');
      return;
    }
    if (Number(body.sourceRevision) !== state.sourceRevision) {
      refuse('The collection changed in the meantime. Run the command again.');
      return;
    }
    if (!requireCollectionIndexReady('editing the table')) {
      refuse('The collection is still being indexed.');
      return;
    }
    const rows = await collectCurrentCollectionRows(cfg);
    if (state.closeTransitionActive || state.saveAsPending || Number(body.sourceRevision) !== state.sourceRevision) {
      refuse('The collection changed in the meantime. Run the command again.');
      return;
    }
    const plan = planGridRowEdits(rows, body, nextGridRowIndex(rows));
    if (plan.patches.length + plan.inserts.length + plan.hide.length > 0) {
      pushUndoSnapshot(String(body.label || 'Edit Rows').slice(0, 80));
      for (const patch of plan.patches) {
        state.rowPatches.set(patch.index, {
          name: patch.row.name,
          molblock: patch.row.molblock,
          smiles: patch.row.smiles,
          props: patch.row.props
        });
      }
      const doomed = new Set(plan.hide);
      for (const index of doomed) {
        state.selected.delete(index);
        state.hiddenRows.add(index);
      }
      // Inserts that follow the same row are placed last one first, so they end
      // up in the order they were listed.
      const inserts = plan.inserts.slice().reverse();
      if (state.remoteMode) {
        state.rows = applyVirtualGridEdits(state.rows);
        const loaded = new Set(state.rows.map(row => Number(row.index)));
        for (const insert of inserts) {
          state.insertedRows.push(insert.row);
          if (loaded.has(insert.afterIndex)) insertAfterRow(state.rows, insert.afterIndex, insert.row);
        }
        const delta = inserts.length - doomed.size;
        state.totalRows = Math.max(0, state.totalRows + delta);
        const previousTotalHint = Number(state.recordsTotalHint);
        state.recordsTotalHint = Number.isFinite(previousTotalHint)
          ? Math.max(0, previousTotalHint + delta)
          : state.totalRows;
      } else {
        state.all = state.all.filter(row => !doomed.has(Number(row.index)));
        for (const insert of inserts) insertAfterRow(state.all, insert.afterIndex, insert.row);
      }
      invalidateTableColumnCatalog();
      markGridDirty('row edits');
      if (state.remoteMode) void render(cfg);
      else refresh(cfg);
      if (body.summary) setStatus(`[grid] ${String(body.summary).slice(0, 240)}`);
    }
    post('gridRowEditsApplied', '', {
      requestId,
      patched: plan.patches.length,
      inserted: plan.inserts.length,
      hidden: plan.hide.length
    });
  }

  function applyKetcherGridRow(body, cfg) {
    if (!capabilities(cfg).editing) return;
    const rowIndex = Number(body.rowIndex);
    if (!Number.isFinite(rowIndex)) {
      setStatus('[grid] Editor apply did not identify a grid row.', 'error');
      return;
    }
    const text = String(body.text || '').trim();
    const extension = String(body.extension || 'sdf').trim().toLowerCase().replace(/^\./u, '') || 'sdf';
    const row = [...state.rows, ...state.all].find(candidate => Number(candidate.index) === rowIndex);
    if (!row) {
      setStatus('[grid] Editor apply target row is no longer visible.', 'error');
      return;
    }
    const patch = recordToGridRowPatch({
      path: body.title || row.name || `molecule-${rowIndex + 1}.${extension}`,
      inputExtension: extension,
      text
    }, row);
    if (!patch) {
      setStatus('[grid] Editor apply returned an unsupported molecule record.', 'error');
      return;
    }
    patch.name = row.name || `Molecule ${rowIndex + 1}`;
    if (replaceGridRow(row, patch, cfg)) {
      const label = row.name || `Molecule ${rowIndex + 1}`;
      const sourceRow = Number(body.sourceRow);
      const structureColumn = String(body.structureColumn || '').trim();
      if (body.save === true
        && cfg?.tauriViewer
        && ['csv', 'tsv'].includes(String(cfg?.format || '').toLowerCase())
        && Number.isSafeInteger(sourceRow)
        && sourceRow > 0
        && structureColumn
        && patch.smiles) {
        post('saveGridRow', `[grid] Save edited structure to ${label}.`, {
          sourceRow,
          structureColumn,
          value: patch.smiles
        });
        setStatus(`[grid] Saving edited structure to ${label}.`);
      } else if (body.save === true) {
        void saveGrid(cfg);
      } else {
        setStatus(`[grid] Applied edited structure to ${label}. Unsaved changes.`);
      }
    }
  }

  function gridDragRecordsForRow(row, sceneScope) {
    const recordForRow = candidate => {
      const record = gridDragRecord(candidate);
      if (record && sceneScope) record.path = `grid-record/${encodeURIComponent(sceneScope)}/${candidate.index}/${record.path}`;
      return record;
    };
    const rowIndex = Number(row?.index);
    if (!Number.isFinite(rowIndex) || !state.selected.has(rowIndex) || state.selected.size < 2) {
      return [recordForRow(row)].filter(Boolean);
    }
    const pool = state.remoteMode ? state.rows : state.all;
    return pool
      .filter(candidate => state.selected.has(Number(candidate.index)))
      .map(recordForRow)
      .filter(Boolean);
  }

  function gridDragRecord(row) {
    const label = String(row?.name || `Molecule ${Number(row?.index) + 1 || 1}`).trim() || 'Molecule';
    const baseName = safeStructureFileStem(label, Number(row?.index));
    // A reaction travels as a reaction: Ketcher reads $RXN and reaction SMILES
    // on import, and packing one into an SDF record would lose the arrow.
    const reaction = rowReactionText(row);
    if (reaction) {
      return {
        path: `${baseName}.rxn`,
        inputExtension: 'rxn',
        text: looksLikeRxnBlockText(reaction) ? `${reaction.trimEnd()}\n` : `${reaction}\n`
      };
    }
    const molblock = String(row?.molblock || '').trimEnd();
    if (molblock.trim()) {
      const text = serializeSdfRows([row]);
      return {
        path: `${baseName}.sdf`,
        inputExtension: 'sdf',
        text
      };
    }
    const smiles = String(row?.smiles || '').trim();
    if (smiles) {
      return {
        path: `${baseName}.smi`,
        inputExtension: 'smi',
        text: `${smiles} ${label}\n`
      };
    }
    return null;
  }

  function safeStructureFileStem(value, index) {
    const fallback = Number.isFinite(index) ? `molecule-${index + 1}` : 'molecule';
    const stem = String(value || fallback)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 80);
    return stem || fallback;
  }

  function selectableRowIndexes() {
    return state.rows
      .map(row => Number(row.index))
      .filter(index => Number.isFinite(index));
  }

  function syncRenderedSelection() {
    root.querySelectorAll('.buret-card[data-index], .buret-grid-table-row[data-index]').forEach(card => {
      const index = Number(card.getAttribute('data-index'));
      const selected = state.selected.has(index);
      card.classList.toggle('selected', selected);
      // Re-rendered rows would otherwise drop the map's hover marker.
      card.classList.toggle('external-hover', index === state.externalHoverIndex);
      card.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
    // Toolbar actions live in a menu that React unmounts while closed, so the
    // imperative syncs below cannot reach them. Re-mount with a fresh
    // selectedCount instead, or a reopened menu renders a stale disabled state.
    refreshGridControls();
  }

  function postChemicalSpaceHover(index) {
    post('gridHoverChanged', '', {
      sourceRecordId: Number.isSafeInteger(index) && index >= 0 ? index : null,
    });
  }

  async function chemicalSpaceRow(index) {
    const localPool = state.remoteMode ? state.rows : state.all;
    let row = localPool.find(candidate => Number(candidate?.index) === index) || null;
    if (!row && state.remoteMode) {
      const result = await hostRequest('gridFetchPage', {
        query: '',
        sort: 'index',
        columnFilters: [],
        descriptorFilters: [],
        analysisFilters: [],
        descriptorSort: null,
        offset: index,
        limit: 1
      });
      row = Array.isArray(result.rows)
        ? result.rows.find(candidate => Number(candidate?.index) === index) || null
        : null;
    }
    return row;
  }

  async function postChemicalSpaceMoleculePreview(index, cfg) {
    const token = ++state.chemicalSpaceHoverToken;
    try {
      const row = await chemicalSpaceRow(index);
      if (token !== state.chemicalSpaceHoverToken || !row) return;
      const input = String(row.molblock || row.smiles || '').trim();
      let svg = '';
      if (input) {
        const rdkit = await initRDKit();
        let molecule = null;
        try {
          molecule = rdkit.get_mol(input);
          if (molecule) {
            // The map's hover card draws the molecule the way its grid card does.
            applyHydrogenDisplay(molecule, null);
            if (!(state.rdkitUseInputCoords && hasMolblockInputCoordinates(row.molblock))) {
              try { molecule.set_new_coords?.(); } catch (_) {}
            }
            svg = molecule.get_svg(240, 160);
          }
        } finally {
          molecule?.delete?.();
        }
      }
      if (token !== state.chemicalSpaceHoverToken) return;
      post('chemicalSpaceMoleculePreview', '', {
        sourceRecordId: index,
        name: String(row.name || `Molecule ${index + 1}`).slice(0, 240),
        smiles: String(row.smiles || '').slice(0, 4096),
        svgBase64: svg ? textToBase64(svg.slice(0, 262144)) : ''
      });
    } catch (_) {
      if (token === state.chemicalSpaceHoverToken) {
        post('chemicalSpaceMoleculePreview', '', {
          sourceRecordId: index,
          name: `Molecule ${index + 1}`,
          smiles: '',
          svgBase64: ''
        });
      }
    }
  }

  function postChemicalSpaceRecords(requestId) {
    const pool = state.remoteMode ? state.rows : state.all;
    const records = [];
    let inputBytes = 0;
    for (const row of pool) {
      if (records.length >= CHEMICAL_SPACE_RECORD_LIMIT) break;
      const sourceRecordId = Number(row?.index);
      if (!Number.isSafeInteger(sourceRecordId) || sourceRecordId < 0) continue;
      const molblock = String(row?.molblock || '').trim();
      const smiles = String(row?.smiles || '').trim();
      const input = molblock || smiles;
      if (!input) continue;
      const nextBytes = new TextEncoder().encode(input).byteLength;
      if (inputBytes + nextBytes > CHEMICAL_SPACE_INPUT_BYTES_LIMIT) break;
      inputBytes += nextBytes;
      records.push({
        sourceRecordId,
        moleculeContentSha256: `browser-${sourceRecordId}-${hash(input)}`,
        format: molblock ? 'molblock' : 'smiles',
        input
      });
    }
    post('chemicalSpaceRecords', '', {
      requestId: String(requestId || ''),
      records,
      truncated: records.length >= CHEMICAL_SPACE_RECORD_LIMIT
        || inputBytes >= CHEMICAL_SPACE_INPUT_BYTES_LIMIT
    });
  }

  function chemicalSpaceColumnPool() {
    return state.remoteMode ? state.rows : state.all;
  }

  // Chemical Space asks for the numeric property columns it can colour by. The
  // table operations need more than that - a text column to split, a computed
  // column to limit - so they ask for the catalog the table itself renders,
  // which is the only column list that also exists for a paged collection.
  function postChemicalSpaceColumns(requestId, options = {}) {
    if (options.includeAllColumns === true) {
      const columns = tableColumnCatalog()
        .filter(column => !column.fixed && !column.spacer && column.type !== 'none')
        .map(column => ({
          id: column.id,
          label: column.label,
          type: column.type === 'number' ? 'number' : 'text',
          kind: column.kind || 'property'
        }));
      post('chemicalSpaceColumns', '', { requestId: String(requestId || ''), columns });
      return;
    }
    const pool = chemicalSpaceColumnPool();
    const keys = new Set();
    for (const row of pool) {
      if (keys.size >= 64) break;
      for (const key of Object.keys(row?.props || {})) {
        keys.add(key);
        if (keys.size >= 64) break;
      }
    }
    const columns = [];
    for (const key of [...keys].sort()) {
      if (inferPropColumnType(pool, key) !== 'number') continue;
      columns.push({ id: `prop:${key}`, label: key });
    }
    post('chemicalSpaceColumns', '', { requestId: String(requestId || ''), columns });
  }

  // Chemical Space needs to know whether the collection is still being indexed:
  // the backend refuses to run compute until it is complete, and without this the
  // panel showed that refusal as a fatal error.
  function postChemicalSpaceIndexState(requestId) {
    const indexStateKnown = !state.remoteMode || state.indexStateKnown;
    post('chemicalSpaceIndexState', '', {
      requestId: String(requestId || ''),
      recordsIndexed: Number(state.recordsIndexed || state.rows.length || 0),
      recordsTotal: Number(state.recordsTotalHint ?? state.totalRows ?? 0),
      indexing: state.remoteMode && (!indexStateKnown || state.indexing === true),
      indexReady: !state.remoteMode
        || (indexStateKnown && state.indexReady === true && !state.indexError),
      indexError: state.indexError,
      bytesIndexed: state.bytesIndexed,
      bytesTotal: state.bytesTotal,
      indexStateKnown,
      sourceRevision: state.sourceRevision,
    });
  }

  // The numeric channel drops anything that is not a number, which is exactly
  // what Merge Columns needs to keep. Same shape, display text instead.
  function postChemicalSpaceColumnText(requestId, columnId) {
    const id = String(columnId || '');
    const pool = chemicalSpaceColumnPool();
    const values = [];
    if (id) {
      for (const row of pool) {
        if (values.length >= CHEMICAL_SPACE_RECORD_LIMIT) break;
        const sourceRecordId = Number(row?.index);
        if (!Number.isSafeInteger(sourceRecordId) || sourceRecordId < 0) continue;
        const text = String(tableColumnDisplayValue(row, id) ?? '');
        if (!text) continue;
        values.push([sourceRecordId, text.slice(0, 4096)]);
      }
    }
    post('chemicalSpaceColumnText', '', { requestId: String(requestId || ''), columnId: id, values });
  }

  function postChemicalSpaceColumnValues(requestId, columnId) {
    const id = String(columnId || '');
    const pool = chemicalSpaceColumnPool();
    const values = [];
    if (id) {
      for (const row of pool) {
        if (values.length >= CHEMICAL_SPACE_RECORD_LIMIT) break;
        const sourceRecordId = Number(row?.index);
        if (!Number.isSafeInteger(sourceRecordId) || sourceRecordId < 0) continue;
        const value = tableColumnNumericValue(row, id);
        if (!Number.isFinite(value)) continue;
        values.push([sourceRecordId, value]);
      }
    }
    post('chemicalSpaceColumnValues', '', { requestId: String(requestId || ''), columnId: id, values });
  }

  // The Chart tab plots whole columns, so it reads up to the selection bridge
  // limit instead of the chemical-space one and takes every column it draws in
  // one answer. A paged collection holds only the loaded window, so there the
  // rows come from one walk over the unfiltered pages; a newer request from the
  // same chart replaces a walk that is still running.
  async function postCollectionChartData(body, cfg) {
    const requestId = String(body.requestId || '');
    const subscriberId = String(body.subscriberId || '');
    if (!requestId || !subscriberId) return;
    const columns = (Array.isArray(body.columns) ? body.columns : [])
      .slice(0, COLLECTION_CHART_COLUMN_LIMIT)
      .map(column => ({ id: String(column?.id || ''), numeric: column?.valueType === 'number', values: [] }))
      .filter(column => column.id);
    const sourceRecordIds = [];
    const append = rows => {
      for (const row of rows) {
        if (sourceRecordIds.length >= GRID_SELECTION_BRIDGE_LIMIT) return;
        const index = Number(row?.index);
        if (!Number.isSafeInteger(index) || index < 0) continue;
        sourceRecordIds.push(index);
        for (const column of columns) {
          if (column.numeric) {
            const value = tableColumnNumericValue(row, column.id);
            column.values.push(Number.isFinite(value) ? value : null);
          } else {
            column.values.push(String(tableColumnDisplayValue(row, column.id) ?? '').slice(0, COLLECTION_CHART_TEXT_LIMIT));
          }
        }
      }
    };
    const sourceRevision = state.sourceRevision;
    state.collectionChartRequests.set(subscriberId, requestId);
    const current = () => state.collectionChartRequests.get(subscriberId) === requestId
      && sourceRevision === state.sourceRevision && safeConfig()?.documentId === cfg.documentId;
    let total = 0;
    try {
      if (!state.remoteMode) {
        const rows = currentLocalCollectionRows();
        total = rows.length;
        append(rows);
      } else {
        let offset = 0;
        let pageTotal = null;
        const limit = Math.max(120, loadBatchSize(cfg));
        while ((pageTotal === null || offset < pageTotal) && sourceRecordIds.length < GRID_SELECTION_BRIDGE_LIMIT) {
          const result = await hostRequest('gridFetchPage', { query: '', sort: 'index', offset, limit });
          if (!current()) return;
          const pageRows = Array.isArray(result.rows) ? result.rows : [];
          pageTotal = Number(result.totalRows || 0);
          append(applyVirtualGridEdits(pageRows));
          offset += pageRows.length;
          if (!pageRows.length) break;
        }
        const walked = new Set(sourceRecordIds);
        const inserted = applyVirtualGridEdits(state.insertedRows).filter(row => !walked.has(Number(row.index)));
        append(inserted);
        total = Math.max(0, Number(pageTotal || 0) - state.hiddenRows.size) + inserted.length;
      }
      post('collectionChartData', '', {
        requestId,
        sourceRevision,
        sourceRecordIds,
        columns: columns.map(column => ({ id: column.id, valueType: column.numeric ? 'number' : 'text', values: column.values })),
        total: Math.max(total, sourceRecordIds.length)
      });
    } catch (_) {
      if (current()) post('collectionChartData', '', { requestId, failed: true });
    } finally {
      if (state.collectionChartRequests.get(subscriberId) === requestId) state.collectionChartRequests.delete(subscriberId);
    }
  }

  function toggleSelection(index, cfg) {
    if (!Number.isFinite(index)) return;
    if (state.selected.has(index)) state.selected.delete(index);
    else state.selected.add(index);
    state.selectionAnchorIndex = index;
    syncRenderedSelection();
    updateChrome(cfg);
  }

  function selectRangeTo(index, cfg) {
    if (!Number.isFinite(index)) return;
    const indexes = selectableRowIndexes();
    const targetPosition = indexes.indexOf(index);
    const anchorPosition = indexes.indexOf(state.selectionAnchorIndex);
    if (targetPosition < 0 || anchorPosition < 0) {
      state.selected.add(index);
      state.selectionAnchorIndex = index;
      syncRenderedSelection();
      updateChrome(cfg);
      return;
    }
    const start = Math.min(anchorPosition, targetPosition);
    const end = Math.max(anchorPosition, targetPosition);
    indexes.slice(start, end + 1).forEach(rowIndex => state.selected.add(rowIndex));
    syncRenderedSelection();
    updateChrome(cfg);
  }

  function selectAllRows(cfg) {
    const indexes = selectableRowIndexes();
    state.selected = new Set(indexes);
    state.selectionAnchorIndex = indexes.length ? indexes[indexes.length - 1] : null;
    syncRenderedSelection();
    updateChrome(cfg);
  }

  function selectPoseReviewRow(activePose, cfg) {
    const index = Math.max(0, Math.trunc(Number(activePose) || 0));
    state.selected.clear();
    state.selected.add(index);
    state.selectionAnchorIndex = index;
    syncRenderedSelection();
    updateChrome(cfg);
  }

  function clearSelection(cfg) {
    const wasFilteringChemicalSpace = state.chemicalSpaceFilterActive;
    state.selected.clear();
    state.chemicalSpaceFilterActive = false;
    state.selectionAnchorIndex = null;
    if (wasFilteringChemicalSpace) {
      refresh(cfg);
      return;
    }
    syncRenderedSelection();
    updateChrome(cfg);
  }

  function handleCardSelection(event, row, cfg, cardElement) {
    if (event.defaultPrevented || event.target?.closest?.('[data-buret-card-resize]')) return;
    if (event.target?.closest?.('button, input, select, textarea, [contenteditable="true"]')) return;
    if (event instanceof MouseEvent && event.button !== 0) return;
    event.preventDefault();
    hideMoleculeContextMenu();
    const index = Number(row.index);
    if (event.shiftKey) selectRangeTo(index, cfg);
    else toggleSelection(index, cfg);
    cardElement?.focus?.({ preventScroll: true });
  }

  function handleTableRowSelection(event, row, cfg, rowElement) {
    if (!capabilities(cfg).selection) return;
    if (event.defaultPrevented || event.target?.closest?.('button, input, select, textarea, [contenteditable="true"]')) return;
    if (event instanceof MouseEvent && event.button !== 0) return;
    event.preventDefault();
    hideMoleculeContextMenu();
    const index = Number(row.index);
    if (event.shiftKey) selectRangeTo(index, cfg);
    else toggleSelection(index, cfg);
    rowElement?.focus?.({ preventScroll: true });
  }

  function handleTableRowOpen(event, row, cfg) {
    if (event.defaultPrevented || event.target?.closest?.('button, input, select, textarea, [contenteditable="true"]')) return;
    if (event instanceof MouseEvent && event.button !== 0) return;
    event.preventDefault();
    hideMoleculeContextMenu();
    if (capabilities(cfg).editing && event.target?.closest?.('td[data-column="name"], .buret-card-body h2')) {
      beginGridRowRename(row, cfg);
      return;
    }
    showMoleculeDetail(row, cfg);
    setStatus(`[grid] Opened ${row.name || `Molecule ${Number(row.index) + 1}`}.`);
  }

  function handleGridSelectionKeydown(event, cfg) {
    const target = event.target;
    if (event.defaultPrevented || isEditableShortcutTarget(target)) return;
    const key = event.key?.toLowerCase();
    const commandKey = event.metaKey || event.ctrlKey;
    if (commandKey && !event.altKey && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redoLastGridEdit(cfg);
      else undoLastGridEdit(cfg);
      return;
    }
    if (!capabilities(cfg).selection) return;
    if (target?.closest?.('button, [data-buret-card-resize]')) return;
    if (commandKey && key === 'a') {
      event.preventDefault();
      selectAllRows(cfg);
      return;
    }
    if (event.key === 'Escape' && state.selected.size) {
      event.preventDefault();
      clearSelection(cfg);
    }
  }

  function hideMoleculeContextMenu() {
    root.querySelector('.buret-grid-molecule-context-menu')?.remove();
    if (state.contextMenuOutsideHandler) {
      document.removeEventListener('pointerdown', state.contextMenuOutsideHandler, true);
      window.removeEventListener('scroll', state.contextMenuOutsideHandler, true);
      window.removeEventListener('resize', state.contextMenuOutsideHandler, true);
      state.contextMenuOutsideHandler = null;
    }
    if (state.contextMenuKeyHandler) {
      document.removeEventListener('keydown', state.contextMenuKeyHandler);
      state.contextMenuKeyHandler = null;
    }
    const returnFocus = state.contextMenuReturnFocus;
    state.contextMenuReturnFocus = null;
    if (returnFocus?.isConnected) returnFocus.focus?.({ preventScroll: true });
  }

  function handleGridShellContextMenu(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('.buret-grid-molecule-context-menu')) return;
    if (target.closest('button, input, select, textarea, [contenteditable="true"]')) return;
    if (target.closest('.buret-card')) return;
    event.preventDefault();
    event.stopPropagation();
    hideMoleculeContextMenu();
  }

  function positionMoleculeContextMenu(menu, clientX, clientY) {
    const margin = 8;
    menu.style.left = margin + 'px';
    menu.style.top = margin + 'px';
    const rect = menu.getBoundingClientRect();
    const left = Math.min(Math.max(margin, clientX), Math.max(margin, window.innerWidth - rect.width - margin));
    const top = Math.min(Math.max(margin, clientY), Math.max(margin, window.innerHeight - rect.height - margin));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  function isMoleculeContextTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest('[data-buret-card-resize], button, input, select, textarea, [contenteditable="true"]')) return false;
    // The whole row is the molecule, not just its picture: right-clicking a
    // name, a SMILES or a property cell has to reach the same menu.
    return !!target.closest('[data-buret-molecule-picture], .buret-card, .buret-grid-table-row');
  }

  function removeGridRow(row, options = {}) {
    if (state.closeTransitionActive || state.saveAsPending) return false;
    const cfg = safeConfig();
    if (cfg && !capabilities(cfg).editing) return false;
    const index = Number(row.index);
    if (options.undo !== false) pushUndoSnapshot('Delete Molecule');
    state.selected.delete(index);
    state.hiddenRows.add(index);
    if (!state.remoteMode) {
      const allIndex = state.all.findIndex(candidate => Number(candidate.index) === index);
      if (allIndex >= 0) state.all.splice(allIndex, 1);
    }
    state.rows = state.rows.filter(candidate => Number(candidate.index) !== index);
    invalidateTableColumnCatalog();
    state.totalRows = Math.max(0, state.totalRows - 1);
    if (state.remoteMode) {
      const previousTotalHint = Number(state.recordsTotalHint);
      state.recordsTotalHint = Number.isFinite(previousTotalHint)
        ? Math.max(0, previousTotalHint - 1)
        : state.totalRows;
    }
    markGridDirty('row edits');
    return true;
  }

  // Hides many rows under a single undo entry. Deletion in this grid is
  // virtual - hiddenRows is applied to every page that arrives and to the
  // materialised file on save - so this works the same on a paged remote
  // collection as on a fully loaded one.
  function hideGridRowIndexes(indexes, label) {
    if (state.closeTransitionActive || state.saveAsPending) return 0;
    const cfg = safeConfig();
    if (cfg && !capabilities(cfg).editing) return 0;
    const targets = [...new Set(indexes.map(Number))]
      .filter(index => Number.isSafeInteger(index) && index >= 0 && !state.hiddenRows.has(index));
    if (targets.length === 0) return 0;
    pushUndoSnapshot(label);
    const doomed = new Set(targets);
    for (const index of targets) {
      state.selected.delete(index);
      state.hiddenRows.add(index);
    }
    if (!state.remoteMode) {
      state.all = state.all.filter(row => !doomed.has(Number(row.index)));
    }
    state.rows = state.rows.filter(row => !doomed.has(Number(row.index)));
    invalidateTableColumnCatalog();
    state.totalRows = Math.max(0, state.totalRows - targets.length);
    if (state.remoteMode) {
      const previousTotalHint = Number(state.recordsTotalHint);
      state.recordsTotalHint = Number.isFinite(previousTotalHint)
        ? Math.max(0, previousTotalHint - targets.length)
        : state.totalRows;
    }
    markGridDirty('row edits');
    return targets.length;
  }

  function deleteGridPropColumns(columnKeys) {
    if (state.closeTransitionActive || state.saveAsPending) return 0;
    const cfg = safeConfig();
    if (cfg && !capabilities(cfg).editing) return 0;
    const targets = [...new Set(columnKeys.map(key => String(key || '').trim()))]
      .filter(key => key && !state.deletedPropColumns.has(key));
    if (targets.length === 0) return 0;
    pushUndoSnapshot('Delete Columns');
    for (const key of targets) {
      state.deletedPropColumns.add(key);
      // A filter on a deleted column would keep constraining the page fetch
      // silently after the column left the table.
      delete state.tableColumnFilters[`prop:${key}`];
    }
    invalidateTableColumnCatalog();
    state.svgCache.clear();
    markGridDirty('column edits');
    return targets.length;
  }

  // Set Value Range. Limits are metadata on the column - the collection keeps
  // every value it had - and one undo entry takes the column back.
  // Returns the range it set, null when it cleared one, and false when it
  // refused the request - the caller has nothing to report in that case.
  function setGridColumnValueRange(columnId, min, max) {
    if (state.closeTransitionActive || state.saveAsPending) return false;
    const cfg = safeConfig();
    if (cfg && !capabilities(cfg).editing) return false;
    const id = String(columnId || '');
    if (!id) return false;
    const low = parseValueRangeBound(min);
    const high = parseValueRangeBound(max);
    if (Number.isNaN(low) || Number.isNaN(high)) {
      setStatus('[grid] A value range limit has to be a number.', 'error');
      return false;
    }
    if (low !== null && high !== null && low > high) {
      setStatus('[grid] The lower limit of a value range cannot exceed the upper one.', 'error');
      return false;
    }
    const range = low === null && high === null ? null : { min: low, max: high };
    pushUndoSnapshot(range ? 'Set Value Range' : 'Clear Value Range');
    if (range) state.columnValueRanges.set(id, range);
    else state.columnValueRanges.delete(id);
    invalidateTableColumnCatalog();
    markGridDirty('value ranges');
    return range;
  }

  // Merge Equivalent Rows. The host decides which rows are the same molecule -
  // the InChI-Key that Delete Duplicate Molecules already uses - and the grid,
  // which is where the cells are, joins what those rows say. Values that differ
  // are kept side by side instead of one of them being thrown away.
  function mergeRowPropValues(rows, separator) {
    const values = new Map();
    for (const row of rows) {
      for (const [key, value] of Object.entries(row?.props || {})) {
        const text = String(value ?? '').trim();
        if (!text) continue;
        const list = values.get(key) || [];
        if (!list.includes(text)) list.push(text);
        values.set(key, list);
      }
    }
    const merged = {};
    for (const [key, list] of values) merged[key] = list.join(separator);
    return merged;
  }

  function planEquivalentRowMerge(rows, groups, separator) {
    const byIndex = new Map(rows.map(row => [Number(row.index), row]));
    const patches = [];
    const hide = [];
    for (const group of groups) {
      const keepIndex = Number(group?.keepIndex);
      const keep = byIndex.get(keepIndex);
      if (!keep) continue;
      const members = [keep];
      const equivalent = [];
      for (const candidate of group?.mergeIndexes || []) {
        const index = Number(candidate);
        const row = index === keepIndex ? null : byIndex.get(index);
        if (!row) continue;
        members.push(row);
        equivalent.push(index);
      }
      if (equivalent.length === 0) continue;
      patches.push({ index: keepIndex, row: { ...keep, props: mergeRowPropValues(members, separator) } });
      hide.push(...equivalent);
    }
    return { patches, hide };
  }

  async function mergeGridEquivalentRows(body, cfg) {
    if (state.closeTransitionActive || state.saveAsPending) return;
    if (!capabilities(cfg).editing) return;
    const groups = Array.isArray(body.groups) ? body.groups : [];
    const separator = String(body.separator ?? '; ');
    if (groups.length === 0) return;
    if (!requireCollectionIndexReady('merging equivalent rows')) return;
    const rows = state.remoteMode
      ? await collectAllRemoteRows(cfg, '', 'index', 'the row merge', 'collection')
      : currentLocalCollectionRows();
    if (state.closeTransitionActive || state.saveAsPending) return;
    const plan = planEquivalentRowMerge(rows, groups, separator);
    if (plan.hide.length === 0) {
      setStatus('[grid] No equivalent rows are left to merge.');
      return;
    }
    pushUndoSnapshot('Merge Equivalent Rows');
    for (const patch of plan.patches) {
      state.rowPatches.set(patch.index, {
        name: patch.row.name,
        molblock: patch.row.molblock,
        smiles: patch.row.smiles,
        props: patch.row.props
      });
    }
    const doomed = new Set(plan.hide);
    for (const index of doomed) {
      state.selected.delete(index);
      state.hiddenRows.add(index);
    }
    if (!state.remoteMode) state.all = state.all.filter(row => !doomed.has(Number(row.index)));
    // The loaded window loses the rows that were folded in and shows the joined
    // values on the ones that stayed.
    state.rows = applyVirtualGridEdits(state.rows);
    state.totalRows = Math.max(0, state.totalRows - doomed.size);
    if (state.remoteMode) {
      const previousTotalHint = Number(state.recordsTotalHint);
      state.recordsTotalHint = Number.isFinite(previousTotalHint)
        ? Math.max(0, previousTotalHint - doomed.size)
        : state.totalRows;
    }
    invalidateTableColumnCatalog();
    markGridDirty('row edits');
    if (state.remoteMode) void render(cfg);
    else refresh(cfg);
    setStatus(`[grid] Merged ${(plan.patches.length + doomed.size).toLocaleString()} rows into ${plan.patches.length.toLocaleString()} molecule${plan.patches.length === 1 ? '' : 's'}.`);
  }

  function markGridDirty(reason) {
    state.dirty = true;
    state.dirtyReason = reason || state.dirtyReason || 'edits';
    state.sourceRevision += 1;
    // Every edit advances the native Grid source revision and invalidates
    // Chemical Space caches, even when the document was already dirty.
    notifyGridDirty(true);
    syncGridEditControls();
    const cfg = safeConfig();
    if (cfg) notifyGridMenuState(cfg);
  }

  function markGridClean() {
    const wasDirty = state.dirty;
    state.dirty = false;
    state.dirtyReason = '';
    state.undoStack = [];
    state.redoStack = [];
    if (wasDirty) notifyGridDirty(false);
    syncGridEditControls();
    const cfg = safeConfig();
    if (cfg) notifyGridMenuState(cfg);
  }

  function notifyGridDirty(dirty) {
    const cfg = window.BuretteConfig && typeof window.BuretteConfig === 'object' ? window.BuretteConfig : {};
    const recordsTotal = state.remoteMode
      ? Number(state.recordsTotalHint ?? state.totalRows ?? 0)
      : state.all.length;
    post('gridDirtyChanged', dirty ? '[grid] Unsaved changes.' : '[grid] Saved changes.', {
      documentId: cfg.documentId || null,
      dirty,
      dirtyReason: dirty ? state.dirtyReason : '',
      recordsTotal,
      sourceRevision: state.sourceRevision
    });
  }

  async function handleGridWindowTransfer(body) {
    const cfg = config();
    try {
      if (body.type === 'gridWindowReady') {
        if (collectionIndexReady() && !state.remoteLoading && !state.restoringGridPresentation) post('gridWindowResult', '', { requestId: body.requestId, ok: true });
        return;
      }
      if (!collectionIndexReady() || state.remoteLoading || state.restoringGridPresentation || state.searchTimer || state.tableFilterTimer || state.saveAsPending
        || state.clustering || state.generating3d || state.aligningPoses || state.evaluatingSemiempirical || state.findingSimilar || state.exportingClusterRepresentatives) {
        throw new Error('Wait for the collection to finish its current operation.');
      }
      if (body.type === 'gridWindowCapture') {
        if (!state.closeTransitionActive) throw new Error('The collection is not locked for transfer.');
        post('gridWindowResult', '', { requestId: body.requestId, ok: true, snapshot: captureGridWindowState() });
      } else {
        if (state.lastGridWindowRestoreId !== body.requestId) {
          const scrollY = restoreGridWindowState(body.snapshot);
          refreshGridControls(cfg);
          applyGridPreferences(cfg);
          await render(cfg, { visibleCount: state.visibleCount });
          window.scrollTo({ top: scrollY, behavior: 'instant' });
          state.lastGridWindowRestoreId = body.requestId;
        }
        notifyGridMenuState(cfg);
        post('gridWindowResult', '', { requestId: body.requestId, ok: true });
      }
    } catch (error) {
      post('gridWindowResult', '', { requestId: body.requestId, ok: false, error: String(error?.message || error) });
    }
  }

  function captureGridWindowState() {
    const encode = value => JSON.parse(JSON.stringify(value, (_key, entry) => entry instanceof Set
      ? { collection: 'set', entries: [...entry] }
      : entry instanceof Map ? { collection: 'map', entries: [...entry] } : entry));
    const view = {};
    for (const key of gridWindowViewKeys()) view[key] = state[key];
    const snapshot = JSON.stringify({ version: 1, scrollY: scrollTop(), visibleCount: state.visibleCount, edit: encode(snapshotGridEditState()),
      undo: encode(state.undoStack), redo: encode(state.redoStack), view: encode(view) });
    if (new TextEncoder().encode(snapshot).length > 1500 * 1024) throw new Error('This collection is too large to move with its edits. Keep it in this window.');
    return snapshot;
  }

  function gridWindowViewKeys() {
    return ['query', 'smarts', 'sort', 'descriptorFilters', 'descriptorSort', 'showProperties', 'viewMode',
      'tableHiddenColumns', 'tablePinnedColumns', 'tableColumnWidths', 'tableColumnFilters', 'tableScrollLeft',
      'remoteDescriptorIds', 'remoteAnalysisColumns', 'cardRenderer', 'xyzrenderPreset', 'xyzrenderUse3DCoords',
      'rdkitUseInputCoords', 'hydrogenDisplay', 'cardMin', 'chemicalSpaceFilterActive', 'selectionAnchorIndex'];
  }

  // Restart checkpoints contain presentation only. Rows, edits and undo history
  // belong to the transfer protocol, never to the persisted tab location.
  function gridPresentationKeys() {
    return gridWindowViewKeys().filter(key => key !== 'remoteDescriptorIds' && key !== 'remoteAnalysisColumns');
  }

  function captureGridPresentation() {
    if (state.visibleCount > 100000 || state.selected.size > 100000) return '';
    const view = {};
    for (const key of gridPresentationKeys()) view[key] = state[key] instanceof Set ? [...state[key]]
      : state[key] instanceof Map ? Object.fromEntries(state[key]) : state[key];
    const snapshot = JSON.stringify({ version: 1, view, selected: [...state.selected],
      scrollY: scrollTop(), visibleCount: state.visibleCount });
    // Empty checkpoints explicitly invalidate a previous, now stale selection.
    return snapshot.length <= 32768 ? snapshot : '';
  }

  function readGridPresentation(serialized) {
    if (typeof serialized !== 'string' || serialized.length > 32768) return null;
    try {
      const saved = JSON.parse(serialized);
      if (saved?.version !== 1 || !saved.view || typeof saved.view !== 'object'
        || !Number.isFinite(saved.scrollY) || saved.scrollY < 0 || saved.scrollY > 1e9
        || !Number.isSafeInteger(saved.visibleCount) || saved.visibleCount < 0 || saved.visibleCount > 100000
        || !Array.isArray(saved.selected) || !saved.selected.every(index => Number.isSafeInteger(index) && index >= 0)
        || !['cards', 'table'].includes(saved.view.viewMode)) return null;
      for (const key of gridPresentationKeys()) {
        const value = saved.view[key], current = state[key];
        if (current instanceof Set ? !Array.isArray(value) || !value.every(item => typeof item === 'string')
          : Array.isArray(current) ? !Array.isArray(value)
          : current !== null ? typeof value !== typeof current || value === null
          : value !== null && typeof value !== 'object' && typeof value !== 'number' && typeof value !== 'string') return null;
      }
      if (!Number.isFinite(saved.view.tableScrollLeft) || saved.view.tableScrollLeft < 0) return null;
      const view = saved.view;
      const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
      const optionalNumber = value => value === undefined || Number.isFinite(value);
      if (!record(view.tableColumnWidths) || !Object.values(view.tableColumnWidths).every(value => Number.isFinite(value) && value > 0 && value <= 10000)
        || !record(view.tableColumnFilters) || !Object.values(view.tableColumnFilters).every(filter => record(filter)
          && Object.values(filter).every(value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)))
        || !view.descriptorFilters.every(filter => record(filter) && typeof filter.id === 'string' && optionalNumber(filter.min) && optionalNumber(filter.max))
        || (view.descriptorSort !== null && (!record(view.descriptorSort) || typeof view.descriptorSort.id !== 'string' || !['asc', 'desc'].includes(view.descriptorSort.direction)))
        || (view.selectionAnchorIndex !== null && (!Number.isSafeInteger(view.selectionAnchorIndex) || view.selectionAnchorIndex < 0))
        || (view.cardMin !== null && (!Number.isSafeInteger(view.cardMin) || view.cardMin < 0 || view.cardMin > 4096))
        || !['none', 'all'].includes(view.hydrogenDisplay) || !['rdkit', 'xyzrender'].includes(view.cardRenderer)) return null;
      return saved;
    } catch { return null; }
  }

  function publishGridPresentation() {
    if (!state.hostViewModeSession || !state.gridPresentationReady || state.restoringGridPresentation) return;
    post('gridViewModeChanged', '', { value: state.viewMode, snapshot: captureGridPresentation() });
  }

  function scheduleGridPresentation() {
    if (state.gridPresentationTimer) return;
    state.gridPresentationTimer = window.setTimeout(() => {
      state.gridPresentationTimer = 0;
      publishGridPresentation();
    }, 100);
  }

  async function restoreGridPresentation(serialized) {
    const generation = state.gridPresentationGeneration || 0;
    const cancelled = () => generation !== (state.gridPresentationGeneration || 0);
    state.restoringGridPresentation = true;
    try {
      await state.gridPresentationInitialization;
      if (cancelled()) return;
      const saved = readGridPresentation(serialized);
      if (!saved) return;
      for (const key of gridPresentationKeys()) state[key] = state[key] instanceof Set ? new Set(saved.view[key])
        : state[key] instanceof Map ? new Map(Object.entries(saved.view[key])) : saved.view[key];
      state.selected = new Set(saved.selected);
      const cfg = config();
      if (!effectiveMolecularGrid(cfg)) state.viewMode = 'table';
      const search = document.getElementById('search');
      if (search) search.value = state.query;
      refreshGridControls(cfg);
      applyGridPreferences(cfg);
      const refreshing = refresh(cfg);
      // Capture the refresh generation before yielding: a newer query may
      // replace its result set while the initial page is still loading.
      const token = state.dataToken;
      await refreshing;
      if (cancelled() || token !== state.dataToken) return;
      while (state.remoteMode && state.visibleCount < saved.visibleCount && hasMoreRows()) {
        const before = state.visibleCount;
        await loadMoreRemote(cfg);
        if (cancelled() || token !== state.dataToken) return;
        if (state.visibleCount <= before) break;
      }
      if (token !== state.dataToken) return;
      await render(cfg, { visibleCount: saved.visibleCount });
      if (cancelled()) return;
      window.scrollTo({ top: saved.scrollY, behavior: 'instant' });
      await renderVirtualWindow(cfg, state.token, { force: true });
    } catch (error) {
      setStatus(error?.message || String(error), 'error');
    } finally {
      state.restoringGridPresentation = false;
      publishGridPresentation();
    }
  }

  function restoreGridWindowState(serialized) {
    if (typeof serialized !== 'string' || new TextEncoder().encode(serialized).length > 1500 * 1024) throw new Error('Invalid collection transfer.');
    const snapshot = JSON.parse(serialized, (_key, entry) => {
      if (entry?.collection === 'set' && Array.isArray(entry.entries)) return new Set(entry.entries);
      if (entry?.collection === 'map' && Array.isArray(entry.entries) && entry.entries.every(pair => Array.isArray(pair) && pair.length === 2)) return new Map(entry.entries);
      return entry;
    });
    const validEdit = edit => edit && ['rows', 'all', 'insertedRows'].every(key => Array.isArray(edit[key]) && edit[key].every(row => row && typeof row === 'object' && Number.isSafeInteger(row.index)))
      && ['hiddenRows', 'selected', 'deletedPropColumns'].every(key => edit[key] instanceof Set)
      && ['rowPatches', 'columnValueRanges'].every(key => edit[key] instanceof Map)
      && typeof edit.dirty === 'boolean' && typeof edit.dirtyReason === 'string'
      && Number.isFinite(edit.totalRows) && (edit.recordsTotalHint === null || Number.isFinite(edit.recordsTotalHint));
    const validHistory = history => Array.isArray(history) && history.length <= GRID_EDIT_HISTORY_LIMIT
      && history.every(entry => typeof entry.label === 'string' && validEdit(entry.snapshot));
    if (snapshot?.version !== 1 || !Number.isFinite(snapshot.scrollY) || snapshot.scrollY < 0 || !validEdit(snapshot.edit) || !validHistory(snapshot.undo) || !validHistory(snapshot.redo) || !snapshot.view || typeof snapshot.view !== 'object') throw new Error('Invalid collection transfer.');
    if (snapshot.visibleCount !== undefined && (!Number.isSafeInteger(snapshot.visibleCount) || snapshot.visibleCount < 0 || snapshot.visibleCount > snapshot.edit.rows.length)) throw new Error('Invalid collection visible row count.');
    for (const key of gridWindowViewKeys()) {
      const value = snapshot.view[key], current = state[key];
      if (current instanceof Set ? !(value instanceof Set) : current instanceof Map ? !(value instanceof Map)
        : Array.isArray(current) ? !Array.isArray(value) : current !== null && typeof value !== typeof current) throw new Error('Invalid collection view.');
    }
    restoreGridEditState(snapshot.edit);
    state.visibleCount = snapshot.visibleCount ?? state.rows.length;
    state.undoStack = snapshot.undo;
    state.redoStack = snapshot.redo;
    for (const key of gridWindowViewKeys()) state[key] = snapshot.view[key];
    state.searchTextCache = new WeakMap();
    state.smartsMatches.clear();
    const search = document.getElementById('search');
    if (search) search.value = state.query;
    return snapshot.scrollY;
  }

  function snapshotGridEditState() {
    return {
      rows: state.rows.slice(),
      all: state.all.slice(),
      totalRows: state.totalRows,
      recordsTotalHint: state.recordsTotalHint,
      hiddenRows: new Set(state.hiddenRows),
      deletedPropColumns: new Set(state.deletedPropColumns),
      selected: new Set(state.selected),
      rowPatches: new Map(state.rowPatches),
      insertedRows: state.insertedRows.slice(),
      columnValueRanges: new Map(state.columnValueRanges),
      dirty: state.dirty,
      dirtyReason: state.dirtyReason
    };
  }

  function restoreGridEditState(snapshot) {
    state.rows = snapshot.rows.slice();
    state.all = snapshot.all.slice();
    state.totalRows = snapshot.totalRows;
    state.recordsTotalHint = snapshot.recordsTotalHint;
    state.hiddenRows = new Set(snapshot.hiddenRows);
    state.deletedPropColumns = new Set(snapshot.deletedPropColumns || []);
    state.selected = new Set(snapshot.selected);
    state.rowPatches = new Map(snapshot.rowPatches);
    state.insertedRows = snapshot.insertedRows.slice();
    state.columnValueRanges = new Map(snapshot.columnValueRanges);
    state.dirty = snapshot.dirty;
    state.dirtyReason = snapshot.dirtyReason;
    state.sourceRevision += 1;
    invalidateTableColumnCatalog();
    state.svgCache.clear();
    state.xyzrenderCardCache.clear();
    notifyGridDirty(state.dirty);
    syncGridEditControls();
  }

  function pushUndoSnapshot(label) {
    pushGridEditHistoryEntry(state.undoStack, label, snapshotGridEditState());
    state.redoStack = [];
    syncGridEditControls();
    const cfg = safeConfig();
    if (cfg) notifyGridMenuState(cfg);
  }

  function pushGridEditHistoryEntry(stack, label, snapshot) {
    stack.push({
      label: String(label || 'Edit'),
      snapshot
    });
    if (stack.length > GRID_EDIT_HISTORY_LIMIT) stack.shift();
  }

  function undoLastGridEdit(cfg) {
    if (state.closeTransitionActive || state.saveAsPending) return;
    if (!capabilities(cfg).editing) return;
    const entry = state.undoStack.pop();
    if (!entry) {
      syncGridEditControls();
      return;
    }
    pushGridEditHistoryEntry(state.redoStack, entry.label, snapshotGridEditState());
    restoreGridEditState(entry.snapshot);
    setStatus(`[grid] Undid ${entry.label}.`);
    notifyGridMenuState(cfg);
    void render(cfg);
  }

  function redoLastGridEdit(cfg) {
    if (state.closeTransitionActive || state.saveAsPending) return;
    if (!capabilities(cfg).editing) return;
    const entry = state.redoStack.pop();
    if (!entry) {
      syncGridEditControls();
      return;
    }
    pushGridEditHistoryEntry(state.undoStack, entry.label, snapshotGridEditState());
    restoreGridEditState(entry.snapshot);
    setStatus(`[grid] Redid ${entry.label}.`);
    notifyGridMenuState(cfg);
    void render(cfg);
  }

  function describeGridRow(row) {
    const props = Object.entries(row.props || {});
    const parts = [
      row.name || `Molecule ${Number(row.index) + 1}`,
      row.smiles ? `SMILES: ${row.smiles}` : '',
      props.length ? `${props.length} properties` : 'no properties'
    ].filter(Boolean);
    return parts.join(' · ');
  }

  // The detail overlay is also the record view: one row at a time with its
  // structure and every field, stepping through the rows the grid shows - the
  // filters and the sort order apply. `carry` is what a step keeps from the
  // record it left: the element to give focus back to on close, the open tab
  // and which step button had focus.
  function showMoleculeDetail(row, cfg, carry = null) {
    hideMoleculeDetail();
    const previousFocus = carry?.previousFocus
      || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const index = Number(row.index);
    const position = state.rows.findIndex(candidate => Number(candidate.index) === index);
    const total = Math.max(state.rows.length, state.remoteMode ? Number(state.totalRows) || 0 : 0);
    const overlay = document.createElement('div');
    overlay.className = 'buret-grid-molecule-detail-overlay';
    overlay.dataset.buretDetailRowIndex = Number.isFinite(index) ? String(index) : '';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'buret-grid-molecule-detail-title');
    const props = Object.entries(row.props || {})
      .filter(([, value]) => String(value ?? '').trim().length > 0);
    const detailColumns = new Map(tableColumnCatalog().map(column => [column.id, column]));
    overlay.innerHTML = `
      <div class="buret-grid-molecule-detail">
        <div class="buret-grid-molecule-detail-image" data-buret-molecule-picture>${draw(row, cfg)}</div>
        <div class="buret-grid-molecule-detail-body">
          <div class="buret-grid-molecule-detail-title-row">
            <div>
              <h2 id="buret-grid-molecule-detail-title">${escapeHTML(row.name || `Molecule ${index + 1}`)}</h2>
            </div>
            ${position >= 0 && total > 1 ? `<div class="buret-grid-molecule-detail-nav" role="group" aria-label="Record">
              <button type="button" data-buret-detail-step="-1" aria-label="Previous record" title="Previous record (←)"${position === 0 ? ' disabled' : ''}>&lsaquo;</button>
              <span class="buret-grid-molecule-detail-position">${(position + 1).toLocaleString()} of ${total.toLocaleString()}</span>
              <button type="button" data-buret-detail-step="1" aria-label="Next record" title="Next record (→)"${position >= total - 1 ? ' disabled' : ''}>&rsaquo;</button>
            </div>` : ''}
            <button type="button" data-buret-detail-close aria-label="Close molecule detail" title="Close">&times;</button>
          </div>
          <div class="buret-grid-molecule-detail-tabs" role="tablist" aria-label="Molecule preview sections">
            <button type="button" role="tab" class="active" aria-selected="true" data-buret-detail-tab="details">Details</button>
            <button type="button" role="tab" aria-selected="false" data-buret-detail-tab="descriptors">Descriptors (${descriptorEntries(row).length.toLocaleString()})</button>
            <button type="button" role="tab" aria-selected="false" data-buret-detail-tab="json">JSON</button>
            <button type="button" role="tab" aria-selected="false" data-buret-detail-tab="source">Source</button>
          </div>
          <div class="buret-grid-molecule-detail-tab-panel" data-buret-detail-panel="details">
            ${row.smiles ? `<div class="buret-grid-molecule-detail-smiles">${escapeHTML(row.smiles)}</div>` : ''}
            ${props.length
              ? `<dl class="buret-grid-molecule-detail-props">${props.map(([key, value]) => moleculeDetailPropertyHTML(key, value, detailColumns.get(`prop:${key}`))).join('')}</dl>`
              : '<div class="buret-no-metadata">No metadata</div>'}
          </div>
          <div class="buret-grid-molecule-detail-tab-panel" data-buret-detail-panel="descriptors" hidden>
            ${moleculeDetailDescriptors(row)}
          </div>
          <div class="buret-grid-molecule-detail-tab-panel" data-buret-detail-panel="json" hidden>
            <pre class="buret-grid-molecule-detail-json">${escapeHTML(moleculeDetailJson(row))}</pre>
          </div>
          <div class="buret-grid-molecule-detail-tab-panel" data-buret-detail-panel="source" hidden>
            <pre class="buret-grid-molecule-detail-source">${escapeHTML(moleculeDetailSource(row))}</pre>
          </div>
          <div class="buret-grid-molecule-detail-actions">
            <button type="button" data-buret-detail-action="descriptors">Calculate descriptors</button>
            <button type="button" data-buret-detail-action="molstar">Open in new tab</button>
            <button type="button" data-buret-detail-action="ketcher">Edit in molecular editor</button>
            <button type="button" data-buret-detail-action="generate3d">Generate 3D</button>
            <button type="button" data-buret-detail-action="copy">Copy structure</button>
            <button type="button" data-buret-detail-action="export">Export molecule...</button>
          </div>
        </div>
      </div>`;
    root.appendChild(overlay);
    overlay._buretDetailPreviousFocus = previousFocus;
    overlay._buretDetailInertNodes = [...root.children]
      .filter(child => child !== overlay)
      .map(child => ({ child, inert: child.inert }));
    overlay._buretDetailInertNodes.forEach(({ child }) => { child.inert = true; });
    overlay.querySelector('[data-buret-detail-close]')?.addEventListener('click', hideMoleculeDetail);
    overlay.addEventListener('pointerdown', event => {
      if (event.target === overlay) hideMoleculeDetail();
    });
    overlay.querySelectorAll('[data-buret-detail-action]').forEach(button => {
      button.addEventListener('click', () => {
        const action = button.getAttribute('data-buret-detail-action') || '';
        if (action === 'descriptors') requestDescriptorCalculationForRow(row, cfg);
        else if (action === 'molstar') void requestSingleMolstarDocument(row, cfg);
        else if (action === 'ketcher') requestOpenInKetcher(row, cfg);
        else if (action === 'generate3d') requestSingle3DGeneration(row, cfg);
        else if (action === 'copy') void copyMoleculeStructure(row);
        else if (action === 'export') exportMolecule(row);
      });
    });
    installMoleculeDetailTabs(overlay);
    installMoleculeDetailDescriptorSearch(overlay);
    if (carry?.tab) overlay.querySelector(`[data-buret-detail-tab="${carry.tab}"]`)?.click();
    const step = delta => void stepMoleculeDetail(overlay, position + delta, delta, cfg);
    overlay.querySelectorAll('[data-buret-detail-step]').forEach(button => {
      button.addEventListener('click', () => step(Number(button.getAttribute('data-buret-detail-step'))));
    });
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        hideMoleculeDetail();
        return;
      }
      // The arrow keys step through the records unless they are moving a caret.
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && position >= 0
        && !event.metaKey && !event.ctrlKey && !event.altKey && !isEditableShortcutTarget(event.target)) {
        event.preventDefault();
        step(event.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...overlay.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    overlay._buretDetailKeyHandler = onKey;
    document.addEventListener('keydown', onKey);
    scheduleRdkitCard(overlay, row);
    scheduleXyzrenderCard(overlay, row, cfg);
    const stepButton = carry?.step ? overlay.querySelector(`[data-buret-detail-step="${carry.step}"]:not([disabled])`) : null;
    (stepButton || overlay.querySelector('[data-buret-detail-close]'))?.focus?.();
  }

  // A paged collection holds only the pages it has shown, so stepping past the
  // last loaded row loads through the one that is asked for first.
  async function stepMoleculeDetail(overlay, position, delta, cfg) {
    if (overlay._buretDetailStepping || position < 0) return;
    if (position >= state.rows.length) {
      if (!state.remoteMode || position >= state.totalRows) return;
      overlay._buretDetailStepping = true;
      const token = state.dataToken;
      try {
        await loadRemoteRowsThrough(position, cfg);
      } finally {
        overlay._buretDetailStepping = false;
      }
      if (token !== state.dataToken || !overlay.isConnected) return;
    }
    const row = state.rows[position];
    if (!row) return;
    showMoleculeDetail(row, cfg, {
      previousFocus: overlay._buretDetailPreviousFocus,
      tab: overlay.querySelector('[data-buret-detail-tab][aria-selected="true"]')?.getAttribute('data-buret-detail-tab'),
      step: delta
    });
  }

  function moleculeDetailPropertyHTML(key, value, column) {
    const columnId = `prop:${key}`;
    const numeric = Number(value);
    const stats = column ? filterColumnStats(column) : null;
    const allowed = state.columnValueRanges.get(columnId) || null;
    const lower = Number.isFinite(allowed?.min) ? allowed.min : stats?.min;
    const upper = Number.isFinite(allowed?.max) ? allowed.max : stats?.max;
    const outside = Number.isFinite(numeric) && (
      (Number.isFinite(allowed?.min) && numeric < allowed.min)
      || (Number.isFinite(allowed?.max) && numeric > allowed.max)
    );
    const position = Number.isFinite(numeric) && stats && stats.max > stats.min
      ? Math.max(0, Math.min(1, (numeric - stats.min) / (stats.max - stats.min)))
      : null;
    const rangeSource = allowed
      ? 'Allowed'
      : stats?.statsComplete === false
        ? `Loaded ${Number(stats.statsRows).toLocaleString()}/${Number(stats.statsTotal).toLocaleString()}`
        : 'Observed';
    const rangeLabel = lower == null && upper == null
      ? ''
      : `${rangeSource} ${formatValueRangeBound(lower, '−∞')} … ${formatValueRangeBound(upper, '+∞')}`;
    return `<dt>${escapeHTML(key)}</dt><dd${outside ? ' class="buret-grid-molecule-detail-prop-outside"' : ''}>
      <span class="buret-grid-molecule-detail-prop-value" title="${escapeHTML(value)}">${escapeHTML(Number.isFinite(numeric) ? formatMoleculeDetailNumber(numeric) : value)}</span>
      ${rangeLabel ? `<small class="buret-grid-molecule-detail-prop-range">${escapeHTML(rangeLabel)}</small>` : ''}
      ${position == null ? '' : `<span class="buret-grid-molecule-detail-prop-track" aria-hidden="true"><span style="left:${(position * 100).toFixed(1)}%"></span></span>`}
    </dd>`;
  }

  function refreshOpenMoleculeDetail(cfg) {
    const overlay = root.querySelector('.buret-grid-molecule-detail-overlay');
    if (!overlay) return;
    const index = Number(overlay.dataset.buretDetailRowIndex);
    if (!Number.isFinite(index)) return;
    const row = state.all.find(candidate => Number(candidate.index) === index)
      || state.rows.find(candidate => Number(candidate.index) === index);
    if (!row) return;
    const descriptorTab = overlay.querySelector('[data-buret-detail-tab="descriptors"]');
    if (descriptorTab) descriptorTab.textContent = `Descriptors (${descriptorEntries(row).length.toLocaleString()})`;
    const descriptorPanel = overlay.querySelector('[data-buret-detail-panel="descriptors"]');
    if (descriptorPanel) {
      descriptorPanel.innerHTML = moleculeDetailDescriptors(row);
      installMoleculeDetailDescriptorSearch(overlay);
    }
    const jsonPre = overlay.querySelector('.buret-grid-molecule-detail-json');
    if (jsonPre) jsonPre.textContent = moleculeDetailJson(row);
    scheduleRdkitCard(overlay, row);
    scheduleXyzrenderCard(overlay, row, cfg);
  }

  function installMoleculeDetailTabs(overlay) {
    const tabs = [...overlay.querySelectorAll('[data-buret-detail-tab]')];
    const panels = [...overlay.querySelectorAll('[data-buret-detail-panel]')];
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        const next = tab.getAttribute('data-buret-detail-tab') || 'details';
        tabs.forEach(candidate => {
          const selected = candidate === tab;
          candidate.setAttribute('aria-selected', selected ? 'true' : 'false');
          candidate.classList.toggle('active', selected);
        });
        panels.forEach(panel => {
          panel.hidden = panel.getAttribute('data-buret-detail-panel') !== next;
        });
      });
    });
  }

  function installMoleculeDetailDescriptorSearch(overlay) {
    const input = overlay.querySelector('[data-buret-detail-descriptor-search]');
    const rows = [...overlay.querySelectorAll('[data-buret-detail-descriptor-row]')];
    const count = overlay.querySelector('[data-buret-detail-descriptor-count]');
    if (!input || !rows.length) return;
    const apply = () => {
      const query = String(input.value || '').trim().toLowerCase();
      let visible = 0;
      rows.forEach(row => {
        const matches = !query || String(row.getAttribute('data-buret-descriptor-search') || '').includes(query);
        row.hidden = !matches;
        if (matches) visible += 1;
      });
      if (count) count.textContent = `${visible.toLocaleString()} of ${rows.length.toLocaleString()}`;
    };
    input.addEventListener('input', apply);
    apply();
  }

  function moleculeDetailDescriptors(row) {
    const entries = descriptorEntries(row);
    if (!entries.length) {
      return '<div class="buret-no-metadata">No descriptors calculated for this molecule yet.</div>';
    }
    return `
      <div class="buret-grid-molecule-detail-descriptor-toolbar">
        <input type="search" placeholder="Filter descriptors" aria-label="Filter descriptors" data-buret-detail-descriptor-search>
        <span data-buret-detail-descriptor-count>${entries.length.toLocaleString()} of ${entries.length.toLocaleString()}</span>
      </div>
      <div class="buret-grid-molecule-detail-descriptor-table" role="table" aria-label="Calculated descriptors">
        <div class="buret-grid-molecule-detail-descriptor-head" role="row">
          <span role="columnheader">Descriptor</span>
          <span role="columnheader" aria-label="Info"></span>
          <span role="columnheader">Value</span>
        </div>
        ${entries.map(([id, value]) => descriptorDetailRow(id, value)).join('')}
      </div>`;
  }

  // Mordred's own order is alphabetical, which opens the list on ABC and ABCGG
  // and buries molecular weight sixteen hundred rows down. Lead with the
  // descriptors the runner gave a human label to, and keep the rest behind them
  // in that alphabetical order.
  function descriptorEntries(row) {
    return Object.entries(row.descriptors || {})
      .filter(([, value]) => descriptorDisplayValue(value))
      .sort(([leftId, left], [rightId, right]) => {
        const leftNamed = Boolean(left?.label) && left.label !== leftId;
        const rightNamed = Boolean(right?.label) && right.label !== rightId;
        if (leftNamed !== rightNamed) return leftNamed ? -1 : 1;
        return leftId.localeCompare(rightId);
      });
  }

  function descriptorDetailRow(id, value) {
    const label = value?.label || id;
    const display = descriptorDisplayValue(value);
    const help = descriptorHelpText(id, label);
    const searchText = `${id} ${label} ${display} ${value?.missingKind || ''} ${value?.errorText || ''}`.toLowerCase();
    return `
      <div class="buret-grid-molecule-detail-descriptor-row" role="row" data-buret-detail-descriptor-row data-buret-descriptor-search="${escapeAttr(searchText)}">
        <span class="buret-grid-molecule-detail-descriptor-name" role="cell">
          <strong>${escapeHTML(label)}</strong>
        </span>
        <span class="buret-grid-molecule-detail-descriptor-info-cell" role="cell">
          <button type="button" class="buret-grid-molecule-detail-descriptor-info" title="${escapeAttr(help)}" aria-label="${escapeAttr(help)}">i</button>
        </span>
        <span class="buret-grid-molecule-detail-descriptor-value" role="cell">${escapeHTML(display)}</span>
      </div>`;
  }

  function moleculeDetailSource(row) {
    const molblock = String(row.molblock || '').trim();
    if (molblock) return molblock;
    const smiles = String(row.smiles || '').trim();
    return smiles || 'No structure source for this record.';
  }

  function moleculeDetailJson(row) {
    const payload = {
      mode: 'auto',
      messages: [],
      descriptors: {}
    };
    for (const [id, value] of Object.entries(row.descriptors || {})) {
      const normalized = descriptorJsonValue(id, value);
      if (normalized.kind === 'value') {
        payload.descriptors[id] = normalized.value;
      } else if (normalized.message) {
        payload.messages.push(normalized.message);
      }
    }
    return JSON.stringify(payload, null, 2);
  }

  function descriptorJsonValue(id, value) {
    if (!value) return { kind: 'missing', message: null };
    if (value.errorText) {
      return { kind: 'missing', message: `${id}: ${value.errorText}` };
    }
    if (value.missingKind) {
      return { kind: 'missing', message: `${id}: ${value.missingKind}` };
    }
    if (typeof value !== 'object') return { kind: 'value', value };
    if (value.value === null || value.value === undefined) return { kind: 'missing', message: null };
    return { kind: 'value', value: value.value };
  }

  function hideMoleculeDetail() {
    const overlay = root.querySelector('.buret-grid-molecule-detail-overlay');
    const handler = overlay?._buretDetailKeyHandler;
    if (handler) document.removeEventListener('keydown', handler);
    const inertNodes = overlay?._buretDetailInertNodes || [];
    inertNodes.forEach(({ child, inert }) => { child.inert = inert; });
    const previousFocus = overlay?._buretDetailPreviousFocus;
    overlay?.remove();
    previousFocus?.focus?.();
  }

  async function copyMoleculeStructure(row) {
    const record = gridDragRecord(row);
    const label = row?.name || `Molecule ${Number(row?.index) + 1 || 1}`;
    if (!record) {
      setStatus(`[grid] ${label} has no structure data to copy.`, 'error');
      return;
    }
    const text = record.inputExtension === 'sdf'
      ? record.text.replace(/\n?\$\$\$\$\s*$/u, '').trimEnd() + '\n$$$$\n'
      : record.text;
    if (await writeClipboardText(text, `[grid] Copied ${label}.`)) return;
    if (canUseNativeBridge()) {
      post('copyText', `[grid] Copy ${label}.`, { text });
      setStatus(`[grid] Copy requested for ${label}.`);
      return;
    }
    setStatus('Clipboard is unavailable in this WebView.', 'error');
  }

  function exportMolecule(row) {
    const record = gridDragRecord(row);
    const label = row?.name || `Molecule ${Number(row?.index) + 1 || 1}`;
    if (!record) {
      setStatus(`[grid] ${label} has no structure data to export.`, 'error');
      return;
    }
    const mimeType = record.inputExtension === 'sdf'
      ? 'chemical/x-mdl-sdfile'
      : 'chemical/x-daylight-smiles';
    if (canUseNativeBridge()) {
      post('exportGridMolecule', `[grid] Export ${label}.`, {
        text: record.text,
        name: record.path,
        mimeType
      });
      setStatus(`[grid] Export requested: ${record.path}.`);
      return;
    }
    download(record.text, record.path, mimeType);
  }

  function moleculeContextMenuAction(action, row) {
    const cfg = config();
    const label = row.name || `Molecule ${Number(row.index) + 1}`;
    if (action === 'rename') {
      hideMoleculeContextMenu();
      beginGridRowRename(row, cfg);
    } else if (action === 'open') {
      hideMoleculeContextMenu();
      showMoleculeDetail(row, cfg);
      setStatus(`[grid] Opened ${label}.`);
    } else if (action === 'remove') {
      removeGridRow(row);
      void render(cfg);
      setStatus(`[grid] Deleted ${label}. Unsaved changes.`);
    } else if (action === 'molstar') {
      void requestSingleMolstarDocument(row, cfg);
    } else if (action === 'ketcher') {
      requestOpenInKetcher(row, cfg);
      setStatus(`[grid] Opening ${label} in the molecular editor.`);
    } else if (action === 'duplicate') {
      duplicateGridRow(row, cfg);
      setStatus(`[grid] Duplicated ${label}. Unsaved changes.`);
    } else if (action === 'copy') {
      void copyMoleculeStructure(row);
    } else if (action === 'export') {
      exportMolecule(row);
    } else if (action === 'pubchem-identity' || action === 'pubchem-similarity') {
      void openGridPubChemSearch(row, action === 'pubchem-identity' ? 'identity' : 'similarity');
    } else {
      setStatus(`[grid] Molecule action is unavailable for ${label}.`);
    }
    hideMoleculeContextMenu();
  }

  function showMoleculeContextMenu(event, row) {
    const cfg = config();
    if (event.target?.closest?.('[data-buret-card-resize]')) return;
    if (!isMoleculeContextTarget(event.target)) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      hideMoleculeContextMenu();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const index = Number(row.index);
    const editing = capabilities(cfg).editing;
    const actions = [
      ['open', 'Preview molecule'],
      ['molstar', 'Open in 3D'],
      ...(editing ? [
        ['rename', 'Rename…'],
        ['ketcher', 'Edit in molecular editor'],
        ['duplicate', 'Duplicate'],
        ['remove', 'Delete from collection']
      ] : []),
      ['copy', 'Copy structure'],
      ['export', 'Export molecule...']
    ];
    if (cfg.appViewer === true && cfg.pubChemSearch === true && (String(row?.smiles || '').trim() || String(row?.molblock || '').trim())) {
      actions.push(['pubchem-identity', 'Search PubChem — Identical']);
      actions.push(['pubchem-similarity', 'Search PubChem — Similar (90%)']);
    }
    const entries = actions.map(([id, label]) => ({ id, label, action: () => moleculeContextMenuAction(id, row) }));
    if (rowSmiles(row)) entries.push({ id: 'copy-smiles', label: 'Copy SMILES', action: () => copyGridText(rowSmiles(row), 'SMILES') });
    const cell = event.target.closest('td[data-column]');
    const column = cell && tableColumnCatalog().find(column => column.id === cell.dataset.column);
    if (column?.get) {
      const value = String(column.get(row) ?? '');
      entries.unshift(
        { id: 'copy-cell', label: 'Copy Cell Value', action: () => copyGridText(value, column.label) },
        { id: 'filter-cell', label: 'Filter by This Value', disabled: !value.trim(), action: () => {
          state.tableColumnFilters[column.id] = column.type === 'number'
            ? { type: 'number', min: value, max: value } : { type: 'text', text: value };
          void refresh(cfg);
        } }, null);
    }
    if (state.selected.size > 1 && state.selected.has(index)) {
      entries.unshift(
        { id: 'copy-selected', label: `Copy ${state.selected.size} Selected SMILES`, action: () => copySelected() },
        { id: 'export-selected', label: `Export ${state.selected.size} Selected Rows as CSV…`, action: () => exportCSV(cfg) },
        { id: 'export-selected-smiles', label: 'Export Selected as SMILES…', action: () => exportSmiles(cfg) }, null);
    }
    if (cfg.appViewer === true && window.parent !== window) {
      entries.push(
        { id: 'copy-name', label: 'Name', action: () => copyGridText(row.name || `Molecule ${index + 1}`, 'name') },
        { id: 'select-row', label: 'Molecule', action: () => { state.selected = new Set([index]); void refresh(cfg); } },
        { id: 'select-all', label: 'All', action: () => selectAllRows(cfg) },
        { id: 'clear-selection', label: 'None', action: () => clearSelection(cfg) }
      );
      if (state.selected.size > 1 && state.selected.has(index)) entries.push({ id: 'selected-molstar', label: 'Together', action: () => requestSdfPoseDocument(cfg) });
      const requestId = `grid-menu-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const receive = event => {
        const body = event.source === window.parent && event.data?.source === 'burette-grid-host' ? event.data.body : null;
        if (body?.type !== 'gridWorkspaceMenuResult' || body.requestId !== requestId) return;
        window.removeEventListener('message', receive);
        clearTimeout(timeout);
        const entry = entries.find(entry => entry?.id === body.command && !entry.disabled);
        if (entry) Promise.resolve().then(entry.action).catch(error => setStatus(String(error), 'error'));
      };
      const timeout = setTimeout(() => window.removeEventListener('message', receive), 60000);
      window.addEventListener('message', receive);
      post('gridWorkspaceMenu', '', { requestId, x: event.clientX, y: event.clientY,
        entries: entries.filter(Boolean).map(({ id, label, disabled }) => ({ id, label, disabled })),
        records: (() => { const records = gridDragRecordsForRow(row, cfg.documentId || window.location.href); return records.length <= 200 && (state.selected.size < 2 || !state.selected.has(index) || records.length === state.selected.size) && records.reduce((size, record) => size + new TextEncoder().encode(record.text).length, 0) <= 24 * 1024 * 1024 ? records : []; })()
      });
      return;
    }
    showGridContextMenu(event, row.name || `Molecule ${index + 1}`, entries, row.smiles || '');
  }

  async function copyGridText(text, label) {
    if (await writeClipboardText(text, `[grid] Copied ${label}.`)) return;
    if (canUseNativeBridge()) post('copyText', `[grid] Copy ${label}.`, { text });
    else setStatus('Clipboard is unavailable in this WebView.', 'error');
  }

  function showGridContextMenu(event, title, entries, detail = '') {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    hideMoleculeContextMenu();
    state.contextMenuReturnFocus = event.target.closest?.('[tabindex], .buret-card, .buret-grid-table-row');
    const menu = document.createElement('div');
    menu.className = 'buret-grid-molecule-context-menu';
    menu.setAttribute('role', 'menu');
    menu.tabIndex = -1;
    menu.setAttribute('aria-label', title);
    const heading = document.createElement('div');
    heading.className = 'buret-grid-molecule-context-menu-title';
    heading.textContent = title;
    menu.append(heading);
    if (detail) {
      const subtitle = document.createElement('div');
      subtitle.className = 'buret-grid-molecule-context-menu-subtitle';
      subtitle.textContent = detail;
      menu.append(subtitle);
    }
    entries.forEach(entry => {
      if (!entry) { const divider = document.createElement('hr'); divider.setAttribute('role', 'separator'); menu.append(divider); return; }
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.dataset.buretMoleculeAction = entry.id;
      button.textContent = entry.label;
      button.disabled = Boolean(entry.disabled);
      button.addEventListener('click', () => {
        hideMoleculeContextMenu();
        Promise.resolve().then(entry.action).catch(error => setStatus(String(error), 'error'));
      });
      menu.appendChild(button);
    });
    root.appendChild(menu);
    positionMoleculeContextMenu(menu, event.clientX, event.clientY);
    queueMicrotask(() => {
      if (config().appViewer !== true || window.parent === window || !menu.isConnected || menu.getAttribute('role') !== 'menu') return;
      window.BuretteNativeViewerMenus?.show(menu, {
        x: event.clientX, y: event.clientY,
        post: body => { post(body.type, '', body); return true; },
        close: () => { if (menu.isConnected) hideMoleculeContextMenu(); }
      });
    });
    (menu.querySelector('button:not(:disabled)') || menu).focus({ preventScroll: true });
    state.contextMenuOutsideHandler = outsideEvent => {
      if (!menu.contains(outsideEvent.target)) hideMoleculeContextMenu();
    };
    state.contextMenuKeyHandler = keyEvent => {
      if (keyEvent.key === 'Escape') { hideMoleculeContextMenu(); return; }
      if (keyEvent.key === 'Tab') {
        if (!menu.querySelector('input')) { hideMoleculeContextMenu(); return; }
        keyEvent.preventDefault();
        const controls = [...menu.querySelectorAll('input, button:not(:disabled)')];
        const next = (controls.indexOf(document.activeElement) + (keyEvent.shiftKey ? -1 : 1) + controls.length) % controls.length;
        controls[next]?.focus({ preventScroll: true });
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(keyEvent.key) || keyEvent.target?.matches?.('input')) return;
      keyEvent.preventDefault();
      const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
      const current = buttons.indexOf(document.activeElement);
      const index = keyEvent.key === 'Home' ? 0 : keyEvent.key === 'End' ? buttons.length - 1
        : (current + (keyEvent.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[index]?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', state.contextMenuOutsideHandler, true);
    window.addEventListener('scroll', state.contextMenuOutsideHandler, true);
    window.addEventListener('resize', state.contextMenuOutsideHandler, true);
    document.addEventListener('keydown', state.contextMenuKeyHandler);
    return menu;
  }

  function showColumnContextMenu(event, column, cfg) {
    const canSort = column.type !== 'none' && (!state.remoteMode || !column.id.startsWith('analysis:'));
    const sort = direction => {
      state.descriptorSort = column.id.startsWith('descriptor:') ? { id: column.id.slice(11), direction } : null;
      state.sort = state.descriptorSort ? 'index'
        : `${direction === 'desc' ? 'desc:' : ''}${column.type === 'number' && column.id !== 'index' ? 'numeric:' : ''}${column.id}`;
      refreshGridControls(cfg);
      void refresh(cfg);
    };
    showGridContextMenu(event, column.label, [
      { id: 'sort-asc', label: 'Sort Ascending', disabled: !canSort, action: () => sort('asc') },
      { id: 'sort-desc', label: 'Sort Descending', disabled: !canSort, action: () => sort('desc') },
      { id: 'clear-sort', label: 'Restore File Order', action: () => { state.sort = 'index'; state.descriptorSort = null; refreshGridControls(cfg); void refresh(cfg); } }, null,
      { id: 'filter-column', label: 'Filter Column…', disabled: column.type === 'none', action: () => showColumnFilterMenu(event, column, cfg) },
      { id: 'clear-column-filter', label: 'Clear Column Filter', disabled: !state.tableColumnFilters[column.id], action: () => clearGridColumnFilters(cfg, column.id) },
      { id: 'pin-column', label: state.tablePinnedColumns.has(column.id) ? 'Unpin Column' : 'Pin Column', action: () => {
        if (state.tablePinnedColumns.has(column.id)) state.tablePinnedColumns.delete(column.id);
        else state.tablePinnedColumns.add(column.id);
        storeStringSet(TABLE_PINNED_COLUMNS_STORAGE_KEY, state.tablePinnedColumns);
        void render(cfg);
      } },
      { id: 'hide-column', label: 'Hide Column', disabled: column.fixed, action: () => { state.tableHiddenColumns.add(column.id); storeStringSet(TABLE_HIDDEN_COLUMNS_STORAGE_KEY, state.tableHiddenColumns); void render(cfg); } },
      { id: 'choose-columns', label: 'Show / Hide Columns…', action: () => toggleTableColumnPanel(cfg) },
      { id: 'reset-column-width', label: 'Reset Column Width', action: () => { state.tableColumnWidths.delete(column.id); storeColumnWidths(TABLE_COLUMN_WIDTHS_STORAGE_KEY, state.tableColumnWidths); void render(cfg); } }, null,
      { id: 'column-statistics', label: 'Column Statistics', disabled: column.type !== 'number', action: () => {
        const rows = tableColumnDiscoveryRows();
        const values = rows.map(row => tableColumnNumericValue(row, column.id)).filter(Number.isFinite);
        let min = Infinity, max = -Infinity, sum = 0;
        for (const value of values) { min = Math.min(min, value); max = Math.max(max, value); sum += value; }
        const details = `Count: ${values.length} · Missing: ${rows.length - values.length}` + (values.length ? ` · Min: ${min} · Max: ${max} · Mean: ${(sum / values.length).toPrecision(5)}` : '');
        const panel = showGridContextMenu(event, column.label, [], `${state.remoteMode ? 'Loaded rows only. ' : ''}${details}`);
        panel.classList.add('buret-grid-statistics-menu');
        panel.setAttribute('role', 'dialog');
      } },
    ]);
  }

  function showColumnFilterMenu(event, column, cfg) {
    const filter = state.tableColumnFilters[column.id] || {};
    const fields = column.type === 'number' ? ['min', 'max'] : ['text'];
    const draft = { type: column.type === 'number' ? 'number' : 'text', ...filter };
    const menu = showGridContextMenu(event, `Filter ${column.label}`, [{ id: 'apply-filter', label: 'Apply Filter', action: () => {
      if (tableColumnFilterEmpty(draft)) delete state.tableColumnFilters[column.id];
      else state.tableColumnFilters[column.id] = draft;
      void refresh(cfg);
    } }]);
    menu.setAttribute('role', 'dialog');
    fields.forEach(part => {
      const label = document.createElement('label');
      label.textContent = part === 'text' ? 'Contains' : part === 'min' ? 'Minimum' : 'Maximum';
      const input = document.createElement('input');
      input.type = column.type === 'number' ? 'number' : 'text';
      if (input.type === 'number') input.step = 'any';
      input.value = draft[part] ?? '';
      input.addEventListener('input', () => { draft[part] = input.value; });
      input.addEventListener('keydown', key => { if (key.key === 'Enter') menu.querySelector('button')?.click(); });
      label.append(input);
      menu.insertBefore(label, menu.querySelector('button'));
    });
    positionMoleculeContextMenu(menu, event.clientX, event.clientY);
    menu.querySelector('input')?.focus({ preventScroll: true });
  }

  function installCardHover(card, row, cfg) {
    const picture = card.querySelector('[data-buret-molecule-picture]');
    if (!picture) return;
    const index = Number(card.getAttribute('data-index'));
    picture.addEventListener('pointerenter', () => {
      card.classList.add('buret-card-hovering-molecule');
      postChemicalSpaceHover(index);
    });
    picture.addEventListener('pointermove', () => card.classList.add('buret-card-hovering-molecule'));
    picture.addEventListener('pointerleave', () => {
      card.classList.remove('buret-card-hovering-molecule');
      postChemicalSpaceHover(null);
    });
    card.addEventListener('focusin', () => {
      card.classList.add('buret-card-hovering-molecule');
      postGridRowHover(index, cfg);
    });
    card.addEventListener('focusout', () => {
      card.classList.remove('buret-card-hovering-molecule');
      postGridRowHover(null, cfg);
    });
  }

  function installTableMoleculeHover(rowEl, row, cfg) {
    const picture = rowEl.querySelector('td[data-column="molecule"]');
    if (!picture || !rowHasMolecule(row)) return;
    picture.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      postChemicalSpaceHover(Number(row.index));
      showTableMoleculePreview(event, row, cfg);
    });
    picture.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      if (!state.tableMoleculePreview) showTableMoleculePreview(event, row, cfg);
      positionTableMoleculePreview(event);
    });
    picture.addEventListener('pointerleave', () => {
      postChemicalSpaceHover(null);
      hideTableMoleculePreview();
    });
    picture.addEventListener('contextmenu', hideTableMoleculePreview);
  }

  function showTableMoleculePreview(event, row, cfg) {
    hideTableMoleculePreview();
    if (state.rightDockOpen) return;
    const label = row.name || `Molecule ${Number(row.index) + 1}`;
    const popover = document.createElement('div');
    popover.className = 'buret-grid-table-molecule-popover';
    popover.setAttribute('role', 'tooltip');
    popover.innerHTML = `
      <div class="buret-grid-table-molecule-popover-image" data-buret-molecule-picture>${draw(row, cfg)}</div>
      <div class="buret-grid-table-molecule-popover-title">${escapeHTML(label)}</div>`;
    document.body.appendChild(popover);
    state.tableMoleculePreview = popover;
    scheduleRdkitCard(popover, row);
    scheduleXyzrenderCard(popover, row, cfg);
    window.addEventListener('scroll', hideTableMoleculePreview, true);
    window.addEventListener('resize', hideTableMoleculePreview, true);
    positionTableMoleculePreview(event);
  }

  function positionTableMoleculePreview(event) {
    const popover = state.tableMoleculePreview;
    if (!popover) return;
    const margin = 12;
    const offset = 16;
    const rect = popover.getBoundingClientRect();
    let left = event.clientX + offset;
    let top = event.clientY + offset;
    if (left + rect.width + margin > window.innerWidth) left = event.clientX - rect.width - offset;
    if (top + rect.height + margin > window.innerHeight) top = window.innerHeight - rect.height - margin;
    left = Math.max(margin, left);
    top = Math.max(margin, top);
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function hideTableMoleculePreview() {
    if (!state.tableMoleculePreview) return;
    state.tableMoleculePreview.remove();
    state.tableMoleculePreview = null;
    window.removeEventListener('scroll', hideTableMoleculePreview, true);
    window.removeEventListener('resize', hideTableMoleculePreview, true);
  }

  function installCardResizeHandle(card) {
    const handles = card.querySelectorAll('[data-buret-card-resize]');
    handles.forEach(handle => {
      const axis = handle.getAttribute('data-buret-card-resize') || 'x';
      handle.addEventListener('click', event => {
        event.stopPropagation();
      });
      handle.addEventListener('dblclick', event => {
        event.preventDefault();
        event.stopPropagation();
        resetCardResize(axis);
      });
      handle.addEventListener('keydown', event => handleResizeKeydown(event, card, axis));
      handle.addEventListener('pointerdown', event => startCardResize(event, card, axis));
    });
  }

  function measuredCardWidth(card) {
    const width = card.getBoundingClientRect().width;
    return Number.isFinite(width) && width > 0 ? width : DEFAULT_CARD_MIN;
  }

  function resetCardResize(_axis) {
    state.cardMin = null;
    removeStored(CARD_MIN_STORAGE_KEY);
    applyGridPreferences();
  }

  function handleResizeKeydown(event, card, axis) {
    const widthKey = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const heightKey = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    if (!widthKey && !heightKey && event.key !== 'Home') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Home') {
      resetCardResize(axis);
      return;
    }
    if (((axis === 'x' || axis === 'xy') && widthKey) || ((axis === 'y' || axis === 'xy') && heightKey)) {
      const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
      const limits = cardWidthLimits(card);
      state.cardMin = clampInteger((state.cardMin || measuredCardWidth(card)) + direction * 8, limits.min, limits.max, DEFAULT_CARD_MIN);
      store(CARD_MIN_STORAGE_KEY, state.cardMin);
    }
    applyGridPreferences();
  }

  function cardWidthLimits(card) {
    const grid = card.closest('.buret-grid');
    const styles = getComputedStyle(grid || document.documentElement);
    const gridWidth = ((grid?.getBoundingClientRect().width || 0) - (parseFloat(styles.paddingLeft) || 0) - (parseFloat(styles.paddingRight) || 0))
      || window.innerWidth || DEFAULT_CARD_MIN;
    const gap = parseFloat(styles.columnGap || '0') || 0;
    const minByColumns = (gridWidth - gap * 29) / 30;
    const maxByColumns = (gridWidth - gap * 2) / 3;
    return {
      min: clampInteger(minByColumns, MIN_CARD_MIN, MAX_CARD_MIN, MIN_CARD_MIN),
      max: clampInteger(maxByColumns, MIN_CARD_MIN, MAX_CARD_MIN, MAX_CARD_MIN)
    };
  }

  function startCardResize(event, card, axis) {
    if (event.button != null && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startWidth = state.cardMin || measuredCardWidth(card);
    const limits = cardWidthLimits(card);
    document.body.classList.add('buret-grid-resizing');
    document.body.dataset.buretGridResizeAxis = axis;
    card.classList.add('buret-card-resizing');
    card.dataset.buretGridResizeAxis = axis;
    const pointerId = event.pointerId;
    let pendingWidth = startWidth;
    let resizeFrame = 0;
    const applyPendingWidth = () => {
      resizeFrame = 0;
      if (state.cardMin === pendingWidth) return;
      state.cardMin = pendingWidth;
      applyGridPreferences();
    };
    try { event.currentTarget.setPointerCapture(pointerId); } catch (_) {}
    const onMove = moveEvent => {
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      const delta = axis === 'x'
        ? deltaX
        : (axis === 'y' ? deltaY : (Math.abs(deltaX) >= Math.abs(deltaY) ? deltaX : deltaY));
      pendingWidth = clampInteger(startWidth + delta, limits.min, limits.max, DEFAULT_CARD_MIN);
      if (!resizeFrame) resizeFrame = requestAnimationFrame(applyPendingWidth);
    };
    const onUp = () => {
      if (resizeFrame) {
        cancelAnimationFrame(resizeFrame);
        applyPendingWidth();
      }
      store(CARD_MIN_STORAGE_KEY, state.cardMin || pendingWidth);
      document.body.classList.remove('buret-grid-resizing');
      delete document.body.dataset.buretGridResizeAxis;
      card.classList.remove('buret-card-resizing');
      delete card.dataset.buretGridResizeAxis;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
    window.addEventListener('pointercancel', onUp, { once: true });
  }

  function draw(row, cfg) {
    return state.cardRenderer === 'xyzrender' ? drawXyzrenderCard(row, cfg) : drawRdkitPlaceholder(row);
  }

  function rdkitCardKey(row) {
    const match = state.smartsMatches.get(Number(row.index));
    const source = sourceAtomHighlightFor(row);
    const useInputCoords = state.rdkitUseInputCoords && hasMolblockInputCoordinates(row.molblock);
    return `${row.index}|${row.smiles || ''}|${hash(row.molblock || '')}|${state.smarts}|${useInputCoords ? 'file-coords' : 'new-coords'}|H:${state.hydrogenDisplay}|${match ? `${match.atoms.join(',')}:${match.bonds.join(',')}` : ''}${source ? `|text:${source.atoms.join(',')}` : ''}${row.drawing ? `|draw:${row.drawing}` : ''}`;
  }

  function sourceAtomHighlightFor(row) {
    const source = state.sourceAtomHighlight;
    return source && source.index === Number(row?.index) ? source : null;
  }

  // Atoms selected in the file's text mark their record's card. The card is
  // selected and revealed, and the inspector follows it; an empty list clears.
  function applySourceAtomSelection(body, cfg) {
    const index = Number(body.record);
    const atoms = Array.isArray(body.atoms)
      ? [...new Set(body.atoms.slice(0, 256).map(Number).filter(atom => Number.isSafeInteger(atom) && atom >= 0))]
      : [];
    if (!Number.isSafeInteger(index) || index < 0 || !atoms.length) {
      if (!state.sourceAtomHighlight) return;
      state.sourceAtomHighlight = null;
      render(cfg);
      repostInspectorRow(cfg);
      return;
    }
    state.sourceAtomHighlight = { index, atoms, drawn: null };
    state.selected = new Set([index]);
    state.selectionAnchorIndex = index;
    state.lastGridRowIndex = index;
    const token = state.dataToken;
    void Promise.resolve(render(cfg)).then(() => {
      repostInspectorRow(cfg);
      return revealChemicalSpaceRow(index, cfg, token);
    });
  }

  // RDKit keeps a molblock's explicit H and H removal keeps the remaining atoms
  // in order, so a file atom is drawn at its rank among the atoms still present.
  function sourceAtomMatch(mol, fileAtoms, atomicNumbers) {
    const drawn = JSON.parse(mol.get_json() || '{}').molecules?.[0] || {};
    const count = Array.isArray(drawn.atoms) ? drawn.atoms.length : 0;
    let heavyCount = 0;
    const heavyRank = atomicNumbers.map(z => (z === 1 ? null : heavyCount++));
    let drawnIndex;
    if (count >= atomicNumbers.length) drawnIndex = index => index;
    else if (count === heavyCount) drawnIndex = index => heavyRank[index];
    else return null;
    const atoms = fileAtoms.filter(index => index < atomicNumbers.length).map(drawnIndex).filter(Number.isInteger);
    const marked = new Set(atoms);
    const bonds = (Array.isArray(drawn.bonds) ? drawn.bonds : []).flatMap((bond, index) => (
      Array.isArray(bond?.atoms) && bond.atoms.every(atom => marked.has(atom)) ? [index] : []
    ));
    return atoms.length ? { atoms, bonds } : null;
  }

  function createRdkitSvgCache() {
    let retainedBytes = 0;
    // UTF-16 key + value payload is conservative for JS strings. Entry/object
    // overhead is additionally bounded by the unchanged entry-count limit.
    const bytes = (key, html) => 2 * (key.length + html.length);
    return new class extends Map {
      get retainedBytes() { return retainedBytes; }
      set(key, html) {
        this.delete(key);
        const size = bytes(key, html);
        if (size > RDKIT_SVG_ENTRY_BYTES || size > RDKIT_SVG_CACHE_BYTES) return this;
        while (this.size >= RDKIT_SVG_CACHE_LIMIT || retainedBytes + size > RDKIT_SVG_CACHE_BYTES) {
          this.delete(this.keys().next().value);
        }
        super.set(key, html);
        retainedBytes += size;
        return this;
      }
      delete(key) {
        if (!super.has(key)) return false;
        retainedBytes -= bytes(key, super.get(key));
        return super.delete(key);
      }
      clear() {
        super.clear();
        retainedBytes = 0;
      }
    }();
  }

  function drawRdkitPlaceholder(row) {
    const key = rdkitCardKey(row);
    if (state.svgCache.has(key)) {
      const html = state.svgCache.get(key);
      state.svgCache.delete(key);
      state.svgCache.set(key, html);
      return html;
    }
    const drawing = row.drawing ? ` data-buret-rdkit-drawing="${escapeAttr(row.drawing)}"` : '';
    return `<div class="buret-molecule-loading" data-buret-rdkit-card-key="${escapeAttr(key)}"${drawing} aria-label="Rendering molecule"></div>`;
  }

  // A row carries a reaction when its structure is an MDL $RXN block (.rxn,
  // .rdf, a Ketcher reaction edit) or a reaction SMILES (a CSV reaction column).
  // '>' occurs nowhere else in SMILES, so counting the separators identifies one.
  function looksLikeReactionSmilesValue(value) {
    const text = String(value || '').trim();
    if (!text || /\s/u.test(text)) return false;
    const parts = text.split('>');
    return parts.length === 3 && parts[0].trim() !== '' && parts[2].trim() !== '';
  }

  function looksLikeRxnBlockText(value) {
    return /^\s*\$RXN/u.test(String(value || ''));
  }

  function rowReactionText(row) {
    const molblock = String(row?.molblock || '');
    if (looksLikeRxnBlockText(molblock)) return molblock;
    const smiles = String(row?.smiles || '').trim();
    return looksLikeReactionSmilesValue(smiles) ? smiles : '';
  }

  // Called from the menu-state notification, which fires on every selection
  // change. The scan stops at the first reaction, so a reaction collection is
  // free either way; the memo is what keeps a local collection - which can hold
  // every row of the file - from being walked again on each notification.
  function gridHasReactionRows() {
    if (state.remoteMode) return state.rows.some(row => !!rowReactionText(row));
    const signature = `${state.all.length}|${state.rowPatches.size}|${state.insertedRows.length}`;
    if (state.reactionRowsCache?.signature !== signature) {
      state.reactionRowsCache = {
        signature,
        value: state.all.some(row => !!rowReactionText(row))
      };
    }
    return state.reactionRowsCache.value;
  }

  function drawRdkitReaction(row, text, key) {
    let rxn = null;
    let html = '';
    try {
      rxn = state.rdkit.get_rxn(text);
      if (!rxn) throw new Error('invalid reaction');
      html = sanitizeSVG(String(rxn.get_svg(RDKIT_REACTION_SVG_WIDTH, RDKIT_REACTION_SVG_HEIGHT) || ''));
      html = stripSVGClipping(html);
      html = padSVGViewBox(html, 8);
      if (!html.includes('<svg')) throw new Error('empty drawing');
    } catch (error) {
      html = moleculeErrorHTML(row.name || 'Reaction', error.message || String(error));
    } finally {
      try { rxn?.delete?.(); } catch (_) {}
    }
    state.svgCache.set(key, html);
    return html;
  }

  function drawRdkit(row) {
    if (!state.rdkit) {
      const label = row.smiles || row.name || 'Molecule';
      const message = state.rdkitError || 'RDKit renderer is unavailable.';
      return moleculeErrorHTML(label, message);
    }
    const reactionText = rowReactionText(row);
    if (reactionText) {
      const reactionKey = rdkitCardKey(row);
      if (state.svgCache.has(reactionKey)) return state.svgCache.get(reactionKey);
      return drawRdkitReaction(row, reactionText, reactionKey);
    }
    const source = sourceAtomHighlightFor(row);
    let match = source ? null : state.smartsMatches.get(Number(row.index));
    const useInputCoords = state.rdkitUseInputCoords && hasMolblockInputCoordinates(row.molblock);
    const key = rdkitCardKey(row);
    if (state.svgCache.has(key)) return state.svgCache.get(key);
    let mol = null;
    let html = '';
    try {
      mol = state.rdkit.get_mol(row.molblock || row.smiles || '');
      if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid()) || mol.get_num_atoms?.() === 0) {
        if (row.fragment) return escapeHTML(row.smiles);
        omitInvalidCard(row);
        return '';
      }
      const atomicNumbers = source ? JSON.parse(mol.get_json() || '{}').molecules?.[0]?.atoms?.map(atom => atom.z ?? 6) ?? [] : null;
      match = applyHydrogenDisplay(mol, match);
      if (source) match = source.drawn = sourceAtomMatch(mol, source.atoms, atomicNumbers);
      try {
        if (!useInputCoords) {
          try { mol.set_new_coords?.(); } catch (_) {}
        }
        const drawing = RDKIT_DRAWINGS[row.fragment ? 'fragment' : row.drawing === 'table' ? 'table' : 'card'];
        // A file's own layout is kept as drawn; generated coordinates are turned.
        const molblock = mol.get_molblock();
        const rotate = useInputCoords ? 0 : depictionLongAxisAngle(molblock);
        html = mol.get_svg_with_highlights(JSON.stringify({
          ...drawing,
          rotate,
          ...(drawing === RDKIT_DRAWINGS.table ? { bondLineWidth: tableBondLineWidth(molblock, rotate) } : {}),
          ...(match ? { atoms: match.atoms, bonds: match.bonds } : {})
        }));
      } catch (_) {
        html = mol.get_svg();
      }
      html = sanitizeSVG(String(html || ''));
      html = stripSVGClipping(html);
      html = padSVGViewBox(html, 8);
      if (!html.includes('<svg')) throw new Error('empty drawing');
      if (isDegenerateMoleculeSVG(html)) throw new Error('invalid molecule drawing');
    } catch (error) {
      if (!mol) {
        if (row.fragment) return escapeHTML(row.smiles);
        omitInvalidCard(row);
        return '';
      }
      const label = row.smiles || row.name || 'Molecule';
      html = moleculeErrorHTML(label, error.message || String(error));
    } finally {
      try { mol?.delete?.(); } catch {}
    }
    state.svgCache.set(key, html);
    return html;
  }

  // Added H are appended after the heavy atoms, so a match found on the file's
  // atoms still holds; removal renumbers atoms, so the highlight is re-matched.
  // The angle of the principal axis of a molblock's atom positions, for RDKit's
  // rotate option; mirrors lib/depiction-axis.ts in the app.
  function depictionLongAxisAngle(molblock) {
    const { points } = depictionPoints(molblock);
    if (points.length < 2) return 0;
    const meanX = points.reduce((sum, point) => sum + point[0], 0) / points.length;
    const meanY = points.reduce((sum, point) => sum + point[1], 0) / points.length;
    let xx = 0, yy = 0, xy = 0;
    for (const [x, y] of points) {
      xx += (x - meanX) ** 2;
      yy += (y - meanY) ** 2;
      xy += (x - meanX) * (y - meanY);
    }
    return 0.5 * Math.atan2(2 * xy, xx - yy) * 180 / Math.PI;
  }

  // Atom positions and the mean bond length of a V2000 molblock.
  function depictionPoints(molblock) {
    const lines = String(molblock || '').split('\n');
    const points = [];
    for (const line of lines.slice(4)) {
      const atom = /^\s*(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+-?\d+\.\d+\s+[A-Za-z*]/.exec(line);
      if (atom) points.push([Number(atom[1]), Number(atom[2])]);
      else if (points.length) break;
    }
    const bondCount = Number(lines[3]?.slice(3, 6)) || 0;
    let total = 0;
    let counted = 0;
    for (const line of lines.slice(4 + points.length, 4 + points.length + bondCount)) {
      const a = points[Number(line.slice(0, 3)) - 1];
      const b = points[Number(line.slice(3, 6)) - 1];
      if (!a || !b) continue;
      total += Math.hypot(a[0] - b[0], a[1] - b[1]);
      counted += 1;
    }
    return { points, bond: counted ? total / counted : 1.5 };
  }

  // A table thumbnail's lines are as thick as its bonds are long, about a tenth
  // of the bond and 0.6 to 1.5 CSS px (the drawing is made at twice the cell
  // size). A fixed 1 px line on a 3 px bond fills the rings in.
  function tableBondLineWidth(molblock, rotate) {
    const { points, bond } = depictionPoints(molblock);
    if (points.length < 2) return 3;
    const angle = rotate * Math.PI / 180;
    const span = (x, y) => {
      const projected = points.map(point => point[0] * x + point[1] * y);
      return Math.max(...projected) - Math.min(...projected) || 1;
    };
    const { width, height, fixedBondLength } = RDKIT_DRAWINGS.table;
    const fitted = Math.min(width * 0.88 / span(Math.cos(angle), Math.sin(angle)), height * 0.88 / span(-Math.sin(angle), Math.cos(angle))) * bond;
    return Math.min(3, Math.max(1.2, 0.09 * Math.min(fixedBondLength, fitted)));
  }

  function applyHydrogenDisplay(mol, match) {
    if (state.hydrogenDisplay === 'all') {
      try { mol.add_hs_in_place?.(); } catch (_) {}
      return match;
    }
    try { mol.remove_hs_in_place?.(); } catch (_) { return match; }
    if (!match) return match;
    let qmol = null;
    try {
      qmol = state.rdkit.get_qmol(state.smarts.trim());
      return qmol ? molSubstructureMatch(mol, qmol) : null;
    } catch (_) {
      return null;
    } finally {
      try { qmol?.delete?.(); } catch (_) {}
    }
  }

  function fillMissingSmilesFromMolblocks() {
    if (!state.rdkit) return false;
    let changed = false;
    for (const row of state.all) {
      if (String(row?.smiles || '').trim() || !String(row?.molblock || '').trim()) continue;
      const smiles = smilesFromMolblock(row.molblock);
      if (!smiles) continue;
      row.smiles = smiles;
      changed = true;
    }
    if (changed) {
      invalidateTableColumnCatalog();
    }
    return changed;
  }

  function rowSmiles(row) {
    const current = String(row?.smiles || '').trim();
    if (current) return current;
    if (!state.rdkit || !String(row?.molblock || '').trim()) return '';
    const smiles = smilesFromMolblock(row.molblock);
    if (!smiles) return '';
    row.smiles = smiles;
    invalidateTableColumnCatalog();
    return smiles;
  }

  function smilesFromMolblock(molblock) {
    let mol = null;
    try {
      mol = state.rdkit.get_mol(String(molblock || ''));
      if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) return '';
      if (typeof mol.get_smiles === 'function') return String(mol.get_smiles() || '').trim();
    } catch (_) {
      return '';
    } finally {
      try { mol?.delete?.(); } catch {}
    }
    return '';
  }

  async function openGridPubChemSearch(row, searchType) {
    try {
      if (searchType !== 'identity' && searchType !== 'similarity') throw new Error('Unsupported PubChem search type.');
      const smiles = await canonicalPubChemSmiles(row);
      if (!validPubChemSmiles(smiles)) throw new Error('The molecule does not have a complete PubChem-searchable SMILES.');
      post('openPubChemSearch', `[grid] Opening PubChem ${searchType === 'identity' ? 'identity' : '90% similarity'} search.`, {
        searchType,
        smiles
      });
    } catch (error) {
      setStatus(`[grid] PubChem search failed.\n\n${error?.message || String(error)}`, 'error');
    }
  }

  async function canonicalPubChemSmiles(row) {
    const molblock = String(row?.molblock || '').trim();
    const sourceSmiles = String(row?.smiles || '').trim();
    if (!molblock && !sourceSmiles) return '';
    const rdkit = state.rdkit || await initRDKit();
    let molecule = null;
    try {
      molecule = rdkit.get_mol(molblock || sourceSmiles);
      if (!molecule || (typeof molecule.is_valid === 'function' && !molecule.is_valid())) return '';
      return typeof molecule.get_smiles === 'function' ? String(molecule.get_smiles() || '').trim() : '';
    } catch (_) {
      return '';
    } finally {
      try { molecule?.delete?.(); } catch {}
    }
  }

  function validPubChemSmiles(smiles) {
    const value = String(smiles || '').trim();
    return value.length > 0
      && value.length <= 4096
      && !value.includes('*')
      && !/[\u0000-\u001F\u007F]/u.test(value);
  }

  function scheduleRdkitCard(card, row) {
    for (const target of card.querySelectorAll('[data-buret-rdkit-card-key]')) {
      const key = target.getAttribute('data-buret-rdkit-card-key');
      if (!key) continue;
      const fragment = target.closest('[data-buret-fragment-smiles]');
      const drawing = target.getAttribute('data-buret-rdkit-drawing');
      const source = fragment
        ? { index: 'fragment', smiles: fragment.getAttribute('data-buret-fragment-smiles'), fragment: true }
        : drawing ? { ...row, drawing } : row;
      const start = () => enqueueRdkitCard(source, key, target);
      state.rdkitCardLazyJobs.set(target, start);
      state.rdkitCardLazyTargets.push(target);
      // Finder can create an offscreen Quick Look WebView. Its intersection
      // observer never reports visible cards, even though the preview is live.
      // The preview is bounded to 750 records; render its initial cards eagerly.
      if (config().quickLookViewer === true) {
        startLazyRdkitCard(target);
        continue;
      }
      const observer = ensureRdkitCardObserver();
      if (observer) observer.observe(target);
      else window.setTimeout(() => startLazyRdkitCard(target), 0);
    }
  }

  function ensureRdkitCardObserver() {
    if (typeof IntersectionObserver !== 'function') return null;
    if (state.rdkitCardObserver) return state.rdkitCardObserver;
    state.rdkitCardObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        startLazyRdkitCard(entry.target);
      }
    }, { root: null, rootMargin: `${RDKIT_CARD_ROOT_MARGIN}px 0px` });
    return state.rdkitCardObserver;
  }

  function startLazyRdkitCard(target) {
    state.rdkitCardObserver?.unobserve?.(target);
    const start = state.rdkitCardLazyJobs.get(target);
    if (!start) return;
    state.rdkitCardLazyJobs.delete(target);
    start();
  }

  function startVisibleRdkitCards() {
    const targets = [...state.rdkitCardLazyTargets];
    for (const target of targets) {
      if (!isElementNearViewport(target, RDKIT_CARD_ROOT_MARGIN)) continue;
      startLazyRdkitCard(target);
    }
  }

  function isElementNearViewport(target, margin) {
    if (!target || typeof target.getBoundingClientRect !== 'function') return false;
    const rect = target.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
    return rect.bottom >= -margin
      && rect.top <= viewportHeight + margin
      && rect.right >= -margin
      && rect.left <= viewportWidth + margin;
  }

  function enqueueRdkitCard(row, key, target) {
    if (state.svgCache.has(key)) {
      updateRdkitCard(key, state.svgCache.get(key), target);
      return;
    }
    const existing = state.rdkitCardPending.get(key);
    if (existing) {
      existing.targets ??= new Set([existing.target]);
      existing.targets.add(target);
      return;
    }
    const job = { row, key, target, seq: state.rdkitCardSeq++ };
    state.rdkitCardPending.set(key, job);
    state.rdkitCardQueue.push(job);
    pumpRdkitCardQueue();
  }

  function pumpRdkitCardQueue() {
    if (state.rdkitCardRendering || !state.rdkitCardQueue.length) return;
    if (!state.rdkit && !state.rdkitError) return;
    state.rdkitCardRendering = true;
    const renderBatch = () => {
      for (const job of state.rdkitCardQueue) job.priority = cardRenderPriority(job.target);
      state.rdkitCardQueue.sort(compareCardRenderJobs);
      const startedAt = nowMs();
      let processed = 0;
      try {
        while (state.rdkitCardQueue.length && processed < RDKIT_CARD_FRAME_BATCH) {
          const job = state.rdkitCardQueue.shift();
          const html = drawRdkit(job.row);
          for (const target of job.targets || [job.target]) updateRdkitCard(job.key, html, target);
          state.rdkitCardPending.delete(job.key);
          processed++;
          const now = nowMs();
          if (now - startedAt >= RDKIT_CARD_FRAME_BUDGET_MS) break;
        }
      } finally {
        try {
          emitGridPerfMetric(config(), 'rdkit-batch', startedAt, { processed });
          if (processed > 0) postGridReady(config(), { phase: 'rdkit-batch', rdkitRenderedInBatch: processed });
        } catch (_) {}
        state.rdkitCardRendering = false;
        if (state.rdkitCardQueue.length) window.setTimeout(pumpRdkitCardQueue, 0);
      }
    };
    // Offscreen Quick Look WebViews may also suspend animation frames. Keep
    // ordinary app/browser batches aligned to frames for interactive scrolling.
    if (config().quickLookViewer === true) window.setTimeout(renderBatch, 0);
    else requestAnimationFrame(renderBatch);
  }

  function sortXyzrenderCardQueue() {
    for (const job of state.xyzrenderCardQueue) job.priority = cardRenderPriority(job.target);
    state.xyzrenderCardQueue.sort((a, b) => (a.priority - b.priority) || ((a.seq || 0) - (b.seq || 0)));
  }

  function compareCardRenderJobs(a, b) {
    const delta = a.priority - b.priority;
    return delta || ((a.seq || 0) - (b.seq || 0));
  }

  function cardRenderPriority(target) {
    if (!target || target.isConnected === false || typeof target.getBoundingClientRect !== 'function') return Number.MAX_SAFE_INTEGER;
    const rect = target.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return Number.MAX_SAFE_INTEGER;
    if (rect.bottom >= 0 && rect.top <= viewportHeight) return 0;
    if (rect.top > viewportHeight) return rect.top - viewportHeight;
    return Math.abs(rect.bottom);
  }

  function updateRdkitCard(key, html, target) {
    if (!target || target.getAttribute('data-buret-rdkit-card-key') !== key) return;
    target.classList.remove('buret-molecule-loading');
    target.removeAttribute('data-buret-rdkit-card-key');
    target.removeAttribute('aria-label');
    target.innerHTML = html;
    const card = target.closest('.buret-card');
    if (card) fitCardSVGs(card);
    if (card?.hasAttribute('data-index') && Number(card.getAttribute('data-index')) === state.lastGridRowIndex) {
      repostInspectorRow(config());
    }
  }

  function resetRdkitCardObserver() {
    state.rdkitCardObserver?.disconnect?.();
    state.rdkitCardObserver = null;
    state.rdkitCardLazyJobs = new WeakMap();
    state.rdkitCardLazyTargets = [];
  }

  function drawXyzrenderCard(row, cfg) {
    const record = gridDragRecord(row);
    if (!record) return xyzrenderUnavailableHTML('No structure data');
    const key = xyzrenderCardKey(row, record);
    const cached = state.xyzrenderCardCache.get(key);
    if (cached?.html) {
      state.xyzrenderCardCache.delete(key);
      state.xyzrenderCardCache.set(key, cached);
      return cached.html;
    }
    if (cached?.error) return xyzrenderUnavailableHTML(cached.error);
    const preview = '<div class="buret-molecule-loading" aria-label="Rendering molecule with xyzrender"></div>';
    return `<div class="buret-molecule-picture buret-xyzrender-preview" data-buret-xyzrender-card-key="${escapeAttr(key)}">${preview}</div>`;
  }

  function xyzrenderCardKey(row, record) {
    return `${row.index}|${record.inputExtension}|${currentXyzrenderPreset(config())}|H:${state.hydrogenDisplay}|${state.xyzrenderUse3DCoords ? '3D' : '2D'}|${hash(xyzrenderCardInputText(row, record))}|${state.smarts}`;
  }

  function scheduleXyzrenderCard(card, row, cfg) {
    if (state.cardRenderer !== 'xyzrender') return;
    const target = card.querySelector('[data-buret-xyzrender-card-key]');
    if (!target) return;
    const record = gridDragRecord(row);
    if (!record) return;
    const key = xyzrenderCardKey(row, record);
    const start = () => enqueueXyzrenderCard(row, cfg, record, key, target);
    state.xyzrenderCardLazyJobs.set(target, start);
    state.xyzrenderCardLazyTargets.push(target);
    const observer = ensureXyzrenderCardObserver();
    if (observer) {
      observer.observe(target);
      scheduleXyzrenderCardPrefetch();
      return;
    }
    window.setTimeout(() => startLazyXyzrenderCard(target), 0);
  }

  // Warm only nearby mounted cards; the observer admits more as the user scrolls.
  function scheduleXyzrenderCardPrefetch() {
    if (state.xyzrenderCardPrefetchTimer) return;
    state.xyzrenderCardPrefetchTimer = window.setTimeout(() => {
      state.xyzrenderCardPrefetchTimer = 0;
      for (const target of state.xyzrenderCardLazyTargets) {
        if (isElementNearViewport(target, 600)) startLazyXyzrenderCard(target);
      }
    }, XYZRENDER_CARD_PREFETCH_DELAY_MS);
  }

  function ensureXyzrenderCardObserver() {
    if (typeof IntersectionObserver !== 'function') return null;
    if (state.xyzrenderCardObserver) return state.xyzrenderCardObserver;
    state.xyzrenderCardObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        startLazyXyzrenderCard(entry.target);
      }
    }, { root: null, rootMargin: XYZRENDER_CARD_ROOT_MARGIN });
    return state.xyzrenderCardObserver;
  }

  function startLazyXyzrenderCard(target) {
    state.xyzrenderCardObserver?.unobserve?.(target);
    const start = state.xyzrenderCardLazyJobs.get(target);
    if (!start) return;
    state.xyzrenderCardLazyJobs.delete(target);
    start();
  }

  function resetXyzrenderCardObserver() {
    if (state.xyzrenderCardPrefetchTimer) {
      window.clearTimeout(state.xyzrenderCardPrefetchTimer);
      state.xyzrenderCardPrefetchTimer = 0;
    }
    state.xyzrenderCardObserver?.disconnect?.();
    state.xyzrenderCardObserver = null;
    state.xyzrenderCardLazyJobs = new WeakMap();
    state.xyzrenderCardLazyTargets = [];
  }

  function resetCardRenderQueues() {
    state.rdkitCardQueue = [];
    state.rdkitCardPending.clear();
    for (const job of state.xyzrenderCardQueue) {
      if (!job.target) state.xyzrenderInitialPrefetched = false;
      state.xyzrenderCardCache.delete(job.key);
    }
    state.xyzrenderCardQueue = [];
    if (state.xyzrenderBatchTimer) {
      window.clearTimeout(state.xyzrenderBatchTimer);
      state.xyzrenderBatchTimer = 0;
    }
  }

  function resetDocumentRuntimeState() {
    cancelVirtualWindowRender();
    state.dataToken += 1;
    state.xyzrenderInitialPrefetched = false;
    state.remoteLoadToken += 1;
    state.remoteLoading = false;
    window.clearTimeout(state.searchTimer);
    state.searchTimer = 0;
    state.searchTextCache = new WeakMap();
    state.chemicalSpaceVisibilitySubscribers.clear();
    state.chemicalSpaceVisibilityRequest = null;
    state.chemicalSpaceVisibilityGeneration += 1;
    state.chemicalSpaceVisibilityScanning = false;
    state.lastChemicalSpaceVisibility = null;
    state.query = '';
    state.smarts = '';
    state.smartsError = '';
    state.smartsMatches = new Map();
    state.rows = [];
    state.all = Array.isArray(window.BuretteGridRecords) ? window.BuretteGridRecords : [];
    state.remoteAnalysisColumns = [];
    state.selected = new Set();
    state.chemicalSpaceFilterActive = false;
    state.hiddenRows = new Set();
    state.deletedPropColumns = new Set();
    state.findingSimilar = false;
    state.exportingClusterRepresentatives = false;
    state.dirty = false;
    state.dirtyReason = '';
    state.sourceRevision = 0;
    state.undoStack = [];
    state.redoStack = [];
    state.editingText = false;
    if (state.textFocusUpdateTimer) {
      window.clearTimeout(state.textFocusUpdateTimer);
      state.textFocusUpdateTimer = 0;
    }
    state.menuStateSignature = '';
    state.rowPatches = new Map();
    state.insertedRows = [];
    state.columnValueRanges = new Map();
    state.filterCategoryPins = new Map();
    state.rowListFilter = null;
    state.xyzrenderPreset = null;
    state.selectionAnchorIndex = null;
    state.visibleCount = 0;
    state.renderedCount = 0;
    state.totalRows = 0;
    state.pendingLoad = false;
    state.pendingGridScrollIndex = null;
    state.pendingGridRailPosition = null;
    state.hoveredGridRowIndex = null;
    state.lastGridRowIndex = null;
    state.windowStart = 0;
    state.windowEnd = 0;
    invalidateTableColumnCatalog();
    // Two documents can have the same row count, so the reaction memo has to be
    // dropped with the rest of the per-document state rather than left to its
    // signature.
    state.reactionRowsCache = null;
    resetRdkitCardObserver();
    resetXyzrenderCardObserver();
    resetCardRenderQueues();
  }

  function enqueueXyzrenderCard(row, cfg, record, key, target) {
    const cached = state.xyzrenderCardCache.get(key);
    // A render may finish after this placeholder was mounted but before its
    // observer runs. Consume that result instead of leaving an empty tile.
    if (cached?.html || cached?.error) {
      updateXyzrenderCard(key, drawXyzrenderCard(row, cfg));
      return;
    }
    if (cached?.pending) {
      cached.target = target || cached.target;
      cached.job.target = cached.target;
      return;
    }
    const job = { row, cfg, record, key, target, seq: state.xyzrenderCardSeq++ };
    state.xyzrenderCardCache.set(key, { pending: true, target, job });
    state.xyzrenderCardQueue.push(job);
    pumpXyzrenderCardQueue();
  }

  async function requestXyzrenderCard(row, cfg, record, key) {
    const endpoint = String(cfg.xyzrenderEndpoint || '/__burette/xyzrender');
    const startedAt = nowMs();
    try {
      const input = xyzrenderCardInput(row, record);
      const request = {
        path: record.path,
        preset: currentXyzrenderPreset(cfg),
        controls: xyzrenderCardControls(),
        inputDataBase64: textToBase64(input.text),
        inputExtension: input.extension
      };
      let payload;
      if (cfg.appViewer === true && cfg.gridDataMode === 'bridge') {
        payload = await hostRequest('renderXyzrenderCard', request);
      } else {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            path: request.path,
            preset: request.preset,
            controls: request.controls,
            inputDataBase64: request.inputDataBase64,
            inputExtension: request.inputExtension
          })
        });
        payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : `xyzrender request failed with status ${response.status}`);
      }
      if (typeof payload?.svg !== 'string' || !payload.svg.trim()) throw new Error('xyzrender endpoint returned no SVG payload');
      const svg = prepareXyzrenderCardSVG(payload.svg);
      if (!svg.includes('<svg')) throw new Error('empty xyzrender drawing');
      const html = svgDataImageHTML(svg, 'buret-xyzrender-card-image', row.name || `Molecule ${Number(row.index) + 1}`);
      state.xyzrenderCardCache.set(key, { html, svg });
      evictXyzrenderCardCache();
      updateXyzrenderCard(key, html);
      if (state.hoveredGridRowIndex === Number(row.index)) postGridRowHover(Number(row.index), cfg);
      emitGridPerfMetric(cfg, 'xyzrender-card', startedAt, {
        rowIndex: Number(row.index),
        xyzrenderElapsedMs: Number(payload?.elapsedMs) || null,
        cacheHit: payload?.cacheHit === true
      });
    } catch (error) {
      const message = error?.message || String(error);
      state.xyzrenderCardCache.set(key, { error: message });
      updateXyzrenderCard(key, xyzrenderUnavailableHTML(message));
      emitGridPerfMetric(cfg, 'xyzrender-card-error', startedAt, {
        rowIndex: Number(row.index),
        error: message
      });
    }
  }

  async function requestXyzrenderCardBatch(jobs) {
    if (!jobs.length) return;
    const cfg = jobs[0].cfg;
    const startedAt = nowMs();
    try {
      const items = [];
      jobs = jobs.filter(job => {
        try {
          const input = xyzrenderCardInput(job.row, job.record);
          items.push({
            id: job.key,
            path: job.record.path,
            preset: currentXyzrenderPreset(job.cfg),
            controls: xyzrenderCardControls(),
            inputDataBase64: textToBase64(input.text),
            inputExtension: input.extension
          });
          return true;
        } catch (error) {
          markXyzrenderCardError(job, error?.message || String(error));
          return false;
        }
      });
      if (!items.length) return;
      const payload = await hostRequest('renderXyzrenderCards', { items }, XYZRENDER_CARD_BATCH_TIMEOUT_MS);
      const results = Array.isArray(payload?.items) ? payload.items : [];
      const byId = new Map(results.map(item => [String(item?.id || ''), item]));
      let frameStartedAt = nowMs();
      for (const job of jobs) {
        // SVG sanitization and DOM insertion share the UI thread with scrolling.
        // Yield between expensive cards, including when the native cache is hot.
        if (nowMs() - frameStartedAt >= RDKIT_CARD_FRAME_BUDGET_MS) {
          await new Promise(resolve => window.setTimeout(resolve, 0));
          frameStartedAt = nowMs();
        }
        const item = byId.get(job.key);
        if (!item) {
          markXyzrenderCardError(job, 'xyzrender batch returned no result');
          continue;
        }
        if (item.error) {
          markXyzrenderCardError(job, String(item.error));
          continue;
        }
        if (typeof item.svg !== 'string' || !item.svg.trim()) {
          markXyzrenderCardError(job, 'xyzrender batch returned no SVG payload');
          continue;
        }
        const svg = prepareXyzrenderCardSVG(item.svg);
        if (!svg.includes('<svg')) {
          markXyzrenderCardError(job, 'empty xyzrender drawing');
          continue;
        }
        const html = svgDataImageHTML(svg, 'buret-xyzrender-card-image', job.row.name || `Molecule ${Number(job.row.index) + 1}`);
        state.xyzrenderCardCache.set(job.key, { html, svg });
        evictXyzrenderCardCache();
        updateXyzrenderCard(job.key, html);
        if (state.hoveredGridRowIndex === Number(job.row.index)) postGridRowHover(Number(job.row.index), job.cfg);
        emitGridPerfMetric(cfg, 'xyzrender-card', startedAt, {
          rowIndex: Number(job.row.index),
          xyzrenderElapsedMs: Number(item.elapsedMs) || null,
          cacheHit: item.cacheHit === true,
          batchSize: jobs.length,
          batchConcurrency: xyzrenderCardBatchConcurrency()
        });
      }
    } catch (error) {
      const message = error?.message || String(error);
      for (const job of jobs) markXyzrenderCardError(job, message);
    }
  }

  function markXyzrenderCardError(job, message) {
    // Speculative failures must not poison the first explicit 3D request (for
    // example, if the runtime was unavailable while the table was opening).
    if (!job.target) {
      state.xyzrenderCardCache.delete(job.key);
      return;
    }
    state.xyzrenderCardCache.set(job.key, { error: message });
    updateXyzrenderCard(job.key, xyzrenderUnavailableHTML(message));
    emitGridPerfMetric(job.cfg, 'xyzrender-card-error', nowMs(), {
      rowIndex: Number(job.row.index),
      error: message
    });
  }

  async function fetchXyzrenderCard(endpoint, request) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(typeof payload?.error === 'string' ? payload.error : `xyzrender request failed with status ${response.status}`);
    }
    return payload;
  }

  function prepareXyzrenderCardSVG(svg) {
    let html = sanitizeSVG(String(svg || ''));
    html = stripSVGClipping(html);
    // The card surface supplies the white paper. Remove only the renderer's full-
    // canvas white rectangle, not white atoms, gradients or molecular geometry.
    const doc = new DOMParser().parseFromString(html, 'image/svg+xml');
    if (!doc.querySelector('parsererror')) {
      for (const rect of doc.documentElement.querySelectorAll(':scope > rect[width="100%"][height="100%"]')) {
        if (/^(#fff(?:fff)?|white)$/i.test(rect.getAttribute('fill') || '')) rect.remove();
      }
      html = new XMLSerializer().serializeToString(doc.documentElement);
    }
    html = markSVGForFitting(html, 'data-buret-xyzrender-svg');
    return html;
  }

  function evictXyzrenderCardCache() {
    for (const [key, value] of state.xyzrenderCardCache) {
      if (state.xyzrenderCardCache.size <= XYZRENDER_CARD_CACHE_LIMIT) break;
      if (!value?.pending) state.xyzrenderCardCache.delete(key);
    }
  }

  function moleculeErrorHTML(label, message) {
    const denseClass = String(label).length > 36 ? ' buret-molecule-error-dense' : '';
    return `<div class="buret-molecule-error${denseClass}"><strong>${escapeHTML(label)}</strong><span>${escapeHTML(message)}</span></div>`;
  }

  function sanitizeXyzrenderErrorTooltip(message) {
    const raw = String(message || '').trim();
    if (!raw) return 'Cannot generate 3D coordinates for this structure.';
    if (/failed to embed|embedmolecule|conformer|3d coordinates/i.test(raw)) {
      return 'Cannot generate 3D coordinates for this structure.';
    }
    if (/could not parse|invalid smiles|sanitize/i.test(raw)) {
      return 'Cannot parse this structure for 3D rendering.';
    }
    if (/no structure data/i.test(raw)) {
      return 'No structure data available.';
    }
    const compact = raw
      .replace(/\s+/g, ' ')
      .replace(/SMILES\s*['"][^'"]*['"]/gi, 'SMILES');
    return compact.length > 160 ? `${compact.slice(0, 157)}...` : compact;
  }

  function xyzrenderUnavailableHTML(rawError) {
    const tooltip = sanitizeXyzrenderErrorTooltip(rawError);
    return `<div class="buret-molecule-unavailable" title="${escapeAttr(tooltip)}" aria-label="${escapeAttr(tooltip)}"><span>3D unavailable</span></div>`;
  }

  function isDegenerateMoleculeSVG(svg) {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return false;
    const atomsAndBonds = doc.querySelectorAll('path, line, polygon, polyline, circle, ellipse').length;
    const labels = [...doc.querySelectorAll('text')]
      .map(node => String(node.textContent || '').trim())
      .filter(Boolean);
    if (atomsAndBonds > 0) return false;
    return labels.length > 0;
  }

  function markSVGForFitting(svg, marker) {
    return String(svg || '').replace(/<svg\b([^>]*)>/i, (tag, attrs) => {
      let next = tag;
      if (!new RegExp(`\\s${marker}=`, 'i').test(attrs)) {
        next = next.replace('<svg', `<svg ${marker}="true"`);
      }
      if (!/\spreserveAspectRatio=/i.test(attrs)) {
        next = next.replace('<svg', '<svg preserveAspectRatio="xMidYMid meet"');
      }
      return next;
    });
  }

  function updateXyzrenderCard(key, html) {
    root.querySelectorAll('[data-buret-xyzrender-card-key]').forEach(target => {
      if (target.getAttribute('data-buret-xyzrender-card-key') !== key) return;
      target.classList.remove('buret-molecule-loading');
      target.removeAttribute('data-buret-xyzrender-card-key');
      target.innerHTML = html;
      const card = target.closest('.buret-card');
      if (card) fitCardSVGs(card);
    });
  }

  function hasMolblockInputCoordinates(value) {
    const text = String(value || '');
    if (!text.includes('\n')) return false;
    const lines = text.split(/\r?\n/u);
    const countsIndex = lines.findIndex(line => /\bV(2000|3000)\b/u.test(line) || /^\s*\d+\s+\d+\s+/u.test(line));
    if (countsIndex < 0) return false;
    if (/\bV3000\b/u.test(lines[countsIndex])) {
      return lines.some(line => {
        if (!/^\s*M\s+V30\s+\d+\s+\S+\s+/u.test(line)) return false;
        const parts = line.trim().split(/\s+/u);
        const x = Number(parts[4]);
        const y = Number(parts[5]);
        const z = Number(parts[6]);
        return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
          && (Math.abs(x) > 1e-6 || Math.abs(y) > 1e-6 || Math.abs(z) > 1e-6);
      });
    }
    const countText = lines[countsIndex].slice(0, 3).trim() || lines[countsIndex].trim().split(/\s+/u)[0];
    const atomCount = Number.parseInt(countText, 10);
    if (!Number.isFinite(atomCount) || atomCount <= 0) return false;
    return lines.slice(countsIndex + 1, countsIndex + 1 + atomCount).some(line => {
      const parts = line.trim().split(/\s+/u);
      if (parts.length < 4) return false;
      const x = Number(parts[0]);
      const y = Number(parts[1]);
      const z = Number(parts[2]);
      return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
        && (Math.abs(x) > 1e-6 || Math.abs(y) > 1e-6 || Math.abs(z) > 1e-6);
    });
  }

  function hasMolblockInput3DCoordinates(value) {
    if (!hasMolblockInputCoordinates(value)) return false;
    const lines = String(value || '').split(/\r?\n/u);
    const countsIndex = lines.findIndex(line => /\bV(2000|3000)\b/u.test(line) || /^\s*\d+\s+\d+\s+/u.test(line));
    if (countsIndex < 0) return false;
    if (/\b3D\b/u.test(lines[countsIndex - 2] || '')) return true;
    if (/\bV3000\b/u.test(lines[countsIndex])) {
      return lines.some(line => {
        if (!/^\s*M\s+V30\s+\d+\s+\S+\s+/u.test(line)) return false;
        const z = Number(line.trim().split(/\s+/u)[6]);
        return Number.isFinite(z) && Math.abs(z) > 1e-6;
      });
    }
    const atomCount = Number.parseInt(lines[countsIndex].slice(0, 3).trim(), 10);
    if (!Number.isFinite(atomCount) || atomCount <= 0) return false;
    return lines.slice(countsIndex + 1, countsIndex + 1 + atomCount).some(line => {
      const z = Number(line.trim().split(/\s+/u)[2]);
      return Number.isFinite(z) && Math.abs(z) > 1e-6;
    });
  }

  function stripSVGClipping(svg) {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return svg;
    for (const node of [...doc.querySelectorAll('clipPath, mask')]) node.remove();
    for (const node of [...doc.querySelectorAll('*')]) {
      node.removeAttribute('clip-path');
      node.removeAttribute('mask');
    }
    return new XMLSerializer().serializeToString(doc.documentElement);
  }

  function padSVGViewBox(svg, padding) {
    return String(svg || '').replace(/<svg\b([^>]*)>/i, (tag, attrs) => {
      let next = tag;
      if (!/\sdata-buret-rdkit-svg=/i.test(attrs)) {
        next = next.replace('<svg', '<svg data-buret-rdkit-svg="true"');
      }
      if (!/\sclass=/i.test(attrs)) {
        next = next.replace('<svg', '<svg class="buret-rdkit-card-image"');
      } else if (!/\bclass="[^"]*\bburet-rdkit-card-image\b/i.test(attrs)) {
        next = next.replace(/\sclass="([^"]*)"/i, ' class="$1 buret-rdkit-card-image"');
      }
      if (!/\spreserveAspectRatio=/i.test(attrs)) {
        next = next.replace('<svg', '<svg preserveAspectRatio="xMidYMid meet"');
      }
      return next.replace(/viewBox="([^"]+)"/i, (_match, value) => {
        const parts = value.trim().split(/\s+/).map(Number);
        if (parts.length !== 4 || parts.some(part => !Number.isFinite(part))) return _match;
        const [x, y, width, height] = parts;
        return `viewBox="${x - padding} ${y - padding} ${width + padding * 2} ${height + padding * 2}"`;
      });
    });
  }

  function svgDataImageHTML(svg, className, label) {
    const encoded = encodeURIComponent(String(svg || ''));
    return `<img class="${escapeAttr(className)}" alt="${escapeAttr(label || 'Molecule')}" src="data:image/svg+xml;charset=utf-8,${encoded}" />`;
  }

  function fitCardSVGs(card) {
    if (!card) return;
    card.querySelectorAll('svg[data-buret-rdkit-svg="true"], svg[data-buret-xyzrender-svg="true"]').forEach(svg => fitSVGToContent(svg));
  }

  function fitRenderedGridSVGs() {
    root.querySelectorAll('svg[data-buret-rdkit-svg="true"], svg[data-buret-xyzrender-svg="true"]').forEach(svg => fitSVGToContent(svg));
  }

  function fitSVGToContent(svg) {
    const bounds = contentBounds(svg) || svgBounds(svg);
    if (!bounds) return;
    const width = bounds.x2 - bounds.x1;
    const height = bounds.y2 - bounds.y1;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const size = Math.max(width, height);
    const padding = Math.max(SVG_FIT_MIN_PADDING, size * SVG_FIT_PADDING_FRACTION);
    const centerX = bounds.x1 + width / 2;
    const centerY = bounds.y1 + height / 2;
    const viewSize = size + padding * 2;
    svg.setAttribute('viewBox', `${centerX - viewSize / 2} ${centerY - viewSize / 2} ${viewSize} ${viewSize}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.removeAttribute('width');
    svg.removeAttribute('height');
  }

  function svgBounds(svg) {
    let box = null;
    try { box = svg.getBBox(); } catch (_) {}
    if (!box || !Number.isFinite(box.width) || !Number.isFinite(box.height)) return null;
    if (box.width <= 0 || box.height <= 0) return null;
    return {
      x1: box.x,
      y1: box.y,
      x2: box.x + box.width,
      y2: box.y + box.height
    };
  }

  function contentBounds(svg) {
    const content = svg.querySelectorAll('path, line, circle, ellipse, polygon, polyline, text');
    let bounds = null;
    content.forEach(node => {
      const next = transformedNodeBounds(node, svg);
      if (!next) return;
      bounds = bounds
        ? {
            x1: Math.min(bounds.x1, next.x1),
            y1: Math.min(bounds.y1, next.y1),
            x2: Math.max(bounds.x2, next.x2),
            y2: Math.max(bounds.y2, next.y2)
          }
        : next;
    });
    return bounds;
  }

  function transformedNodeBounds(node, svg) {
    let box = null;
    let matrix = null;
    try {
      box = node.getBBox();
      const svgMatrix = svg.getCTM();
      const nodeMatrix = node.getCTM();
      matrix = svgMatrix && nodeMatrix ? svgMatrix.inverse().multiply(nodeMatrix) : null;
    } catch (_) {}
    if (!box || !matrix || !Number.isFinite(box.width) || !Number.isFinite(box.height)) return null;
    if (box.width <= 0 && box.height <= 0) return null;
    const corners = [
      new DOMPoint(box.x, box.y),
      new DOMPoint(box.x + box.width, box.y),
      new DOMPoint(box.x, box.y + box.height),
      new DOMPoint(box.x + box.width, box.y + box.height)
    ].map(point => point.matrixTransform(matrix));
    const xs = corners.map(point => point.x).filter(Number.isFinite);
    const ys = corners.map(point => point.y).filter(Number.isFinite);
    if (xs.length !== 4 || ys.length !== 4) return null;
    return {
      x1: Math.min(...xs),
      y1: Math.min(...ys),
      x2: Math.max(...xs),
      y2: Math.max(...ys)
    };
  }

  function metadata(row, catalog = cardPropertyCatalog(), showSmiles = false) {
    const visibleFields = catalog.filter(column => column.id !== 'smiles' && cardPropertyIsVisible(column.id, catalog));
    if (!visibleFields.length) {
      return state.cardPropertiesCustomized || showSmiles ? '' : '<div class="buret-no-metadata">No metadata</div>';
    }
    const items = [];
    const categoryCounts = { analysis: 0, descriptor: 0, property: 0 };
    for (const column of visibleFields) {
      const kind = column.kind === 'analysis' ? 'analysis' : column.kind === 'descriptor' ? 'descriptor' : 'property';
      if (!state.cardPropertiesCustomized && categoryCounts[kind] >= CARD_DEFAULT_PROPERTY_LIMIT) continue;
      const value = String(column.get(row) ?? '').trim();
      if (!value) continue;
      items.push(`<dt>${escapeHTML(column.label)}</dt><dd>${escapeHTML(value)}</dd>`);
      categoryCounts[kind] += 1;
      if (state.cardPropertiesCustomized && items.length >= CARD_CUSTOM_PROPERTY_LIMIT) break;
    }
    if (!items.length) {
      return state.cardPropertiesCustomized || showSmiles ? '' : '<div class="buret-no-metadata">No metadata</div>';
    }
    return `<dl class="buret-metadata">${items.join('')}</dl>`;
  }

  function analysisDisplayValue(cell) {
    if (!cell || cell.value === null || cell.value === undefined) return '';
    if (cell.valueKind === 'boolean') return cell.value === true ? 'true' : 'false';
    if (cell.valueKind === 'integer') return String(Math.trunc(Number(cell.value)));
    if (cell.valueKind === 'real' && typeof cell.value === 'number') return String(Number(cell.value.toPrecision(8)));
    return String(cell.value);
  }

  // One decimal flattened most of the set: molecular weight lost its fraction
  // and every topological index collapsed onto the same handful of values.
  // Keep integers whole and give small magnitudes the digits that carry them.
  function descriptorNumberText(value) {
    if (!Number.isFinite(value)) return String(value);
    if (Number.isInteger(value)) return String(value);
    const magnitude = Math.abs(value);
    const text = magnitude >= 1000 ? value.toFixed(1)
      : magnitude >= 1 ? value.toFixed(3)
      : value.toPrecision(3);
    return text.includes('.') ? text.replace(/\.?0+$/u, '') : text;
  }

  function descriptorDisplayValue(value) {
    if (!value) return '';
    if (value.errorText) return value.errorText;
    if (value.missingKind) return value.missingKind;
    if (typeof value.value === 'number') return descriptorNumberText(value.value);
    if (typeof value.value === 'boolean') return value.value ? 'true' : 'false';
    if (value.value === null || value.value === undefined) return '';
    return String(value.value);
  }

  function descriptorHelpText(id, label) {
    const definitions = {
      MW: 'Molecular weight calculated from the atoms in the parsed molecule.',
      AMW: 'Average atomic weight for the molecule.',
      nAtom: 'Total number of atoms in the parsed molecular graph.',
      nHeavyAtom: 'Number of non-hydrogen atoms.',
      nHetero: 'Number of atoms that are neither carbon nor hydrogen.',
      nBonds: 'Total number of bonds in the parsed molecular graph.',
      nBondsO: 'Mordred bond-count descriptor that accounts for bond order.',
      nBondsS: 'Number of single bonds.',
      nRot: 'Number of rotatable bonds according to Mordred/RDKit perception.',
      nRing: 'Number of rings perceived in the molecular graph.',
      nAromAtom: 'Number of atoms marked aromatic after molecule sanitization.',
      nAromBond: 'Number of bonds marked aromatic after molecule sanitization.',
      TopoPSA: 'Topological estimate of polar surface area from polar fragments.',
      SLogP: 'Wildman-Crippen style estimate of octanol/water partition coefficient.'
    };
    return `${label || id}: ${definitions[id] || 'Mordred descriptor calculated from the parsed molecule.'}`;
  }

  function selectedOrFiltered() {
    const pool = state.remoteMode ? state.rows : state.all;
    return state.selected.size ? pool.filter(row => state.selected.has(Number(row.index))) : state.rows;
  }

  function exportScopeLabel() {
    const count = state.selected.size || (state.remoteMode ? state.totalRows : state.rows.length);
    const scope = state.selected.size ? 'selected'
      : chemicalSpaceGridFiltersActive() || state.chemicalSpaceFilterActive ? 'filtered' : 'all';
    return `${Number(count).toLocaleString()} ${scope} ${Number(count) === 1 ? 'row' : 'rows'}`;
  }

  async function collectExportRows(cfg) {
    if (state.searchTimer || state.remoteLoading) {
      setStatus('[grid] Wait for the current search before exporting.', 'error');
      return null;
    }
    if (!requireCollectionIndexReady('exporting')) return null;
    const selected = new Set([...state.selected].map(Number));
    if (!state.remoteMode) {
      return selected.size
        ? currentLocalCollectionRows().filter(row => selected.has(Number(row.index)))
        : state.rows;
    }
    const token = state.token;
    const revision = state.sourceRevision;
    try {
      if (!selected.size) {
        const rows = state.smarts.trim() ? state.rows : await collectAllRemoteRows(cfg);
        if (token !== state.token || revision !== state.sourceRevision) throw new Error('The view changed. Export again.');
        return rows;
      }
      const found = new Map(materializeRemoteCollectionRows(state.rows)
        .filter(row => selected.has(Number(row.index))).map(row => [Number(row.index), row]));
      let offset = 0;
      let total = null;
      const limit = Math.max(120, loadBatchSize(cfg));
      while (found.size < selected.size && (total === null || offset < total)) {
        // Selection may include rows outside the filtered or loaded window.
        // Fetch the collection without its current view filters, retaining only
        // selected records rather than materializing the entire collection.
        const result = await hostRequest('gridFetchPage', { query: '', sort: 'index', offset, limit });
        if (token !== state.token || revision !== state.sourceRevision) throw new Error('The view changed. Export again.');
        const pageRows = applyVirtualGridEdits(await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg));
        for (const row of pageRows) {
          if (selected.has(Number(row.index))) found.set(Number(row.index), row);
        }
        total = Number(result.totalRows || 0);
        offset += result.rows?.length || 0;
        if (!result.rows?.length) break;
      }
      if (found.size !== selected.size) throw new Error('Some selected rows are no longer available. Refresh the selection before exporting.');
      return [...found.values()].sort((left, right) => Number(left.index) - Number(right.index));
    } catch (error) {
      setStatus(error?.message || String(error), 'error');
      return null;
    }
  }

  function shouldCollectAllRemoteRows() {
    return state.remoteMode && state.selected.size === 0 && !state.smarts.trim();
  }

  function collectionIndexReady() {
    return Boolean(
      !state.remoteMode
      || (state.indexStateKnown && state.indexReady && !state.indexing && !state.indexError)
    );
  }

  function requireCollectionIndexReady(action) {
    if (collectionIndexReady()) return true;
    setStatus(
      state.indexError
        ? `[grid] Cannot continue because collection indexing failed: ${state.indexError}`
        : `[grid] Wait for collection indexing to finish before ${action}.`,
      'error',
    );
    return false;
  }

  async function copySelected() {
    const sourceRows = await collectExportRows(config());
    if (!sourceRows) return;
    const text = sourceRows.map(row => `${row.smiles || ''}\t${row.name || ''}`.trim()).join('\n');
    if (await writeClipboardText(text, '[grid] Copied molecules.')) return;
    if (canUseNativeBridge()) {
      post('copyText', '[grid] Copy selected molecules.', { text });
      setStatus('[grid] Copy requested.');
      return;
    }
    setStatus('Clipboard is unavailable in this WebView.', 'error');
  }

  async function writeClipboardText(text, successMessage) {
    if (!navigator.clipboard?.writeText) return false;
    try {
      await navigator.clipboard.writeText(text);
      setStatus(successMessage);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function exportSmiles(cfg) {
    const rows = await collectExportRows(cfg);
    if (!rows) return;
    const text = rows
      .map(row => `${row.smiles || ''}\t${row.name || `mol_${Number(row.index) + 1}`}`.trim())
      .filter(Boolean)
      .join('\n') + '\n';
    download(text, baseName(cfg.label) + '.smi', 'chemical/x-daylight-smiles');
  }

  async function exportCSV(cfg) {
    const rows = await collectExportRows(cfg);
    if (!rows) return;
    download(serializeDelimitedRows(rows, ',', true), baseName(cfg.label) + '.csv', 'text/csv');
  }

  async function saveGridAs(cfg) {
    if (!capabilities(cfg).editing || state.closeTransitionActive) return;
    if (!requireCollectionIndexReady('saving')) return;
    state.saveAsPending = true;
    syncGridEditControls();
    updateChrome(cfg);
    let awaitingHost = false;
    try {
      const rows = await collectCurrentCollectionRows(cfg);
      if (state.closeTransitionActive) return;
      if (!rows.length) {
        setStatus('[grid] There are no molecules to save.', 'error');
        return;
      }
      const snapshot = { ...gridSaveAsSnapshot(rows, cfg), sourceRevision: state.sourceRevision };
      if (canUseNativeBridge()) {
        post('saveGridAs', `[grid] Save As ${snapshot.name}.`, snapshot);
        awaitingHost = true;
        setStatus(`[grid] Save As requested: ${snapshot.name}.`);
        return;
      }
      download(snapshot.text, snapshot.name, snapshot.mimeType);
      markGridClean();
      setStatus(`[grid] Saved as ${snapshot.name}.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      if (!awaitingHost) {
        state.saveAsPending = false;
        syncGridEditControls();
        updateChrome(cfg);
      }
    }
  }

  async function saveGrid(cfg) {
    if (!capabilities(cfg).editing) return;
    if (!requireCollectionIndexReady('saving')) return;
    const sourceRevision = state.sourceRevision;
    const rows = await collectCurrentCollectionRows(cfg);
    if (sourceRevision !== state.sourceRevision) {
      setStatus('[grid] The collection changed while preparing Save. Save again.', 'error');
      return;
    }
    if (state.closeTransitionActive || state.saveAsPending) return;
    if (!rows.length) {
      setStatus('[grid] There are no molecules to save.', 'error');
      return;
    }
    const snapshot = { ...gridSaveAsSnapshot(rows, cfg), sourceRevision };
    if (canUseNativeBridge()) {
      post('saveGrid', `[grid] Save ${snapshot.name}.`, snapshot);
      setStatus(`[grid] Save requested: ${snapshot.name}.`);
      return;
    }
    download(snapshot.text, snapshot.name, snapshot.mimeType);
    markGridClean();
    setStatus(`[grid] Saved ${snapshot.name}.`);
    updateChrome(cfg);
  }

  async function collectCurrentCollectionRows(cfg) {
    if (state.remoteMode) {
      const rows = await collectAllRemoteRows(cfg, '', 'index', 'the collection', 'collection');
      return materializeRemoteCollectionRows(rows);
    }
    return currentLocalCollectionRows();
  }

  function gridSaveAsSnapshot(rows, cfg) {
    const label = baseName(cfg.label);
    if (cfg.format === 'sdf' && rows.every(row => String(row.molblock || '').trim())) {
      return {
        text: serializeSdfRows(rows),
        name: `${label}.sdf`,
        mimeType: 'chemical/x-mdl-sdfile'
      };
    }
    if (cfg.format === 'smiles' && rows.every(row => String(row.smiles || '').trim())) {
      return {
        text: serializeSmilesRows(rows),
        name: `${label}.smi`,
        mimeType: 'chemical/x-daylight-smiles'
      };
    }
    const separator = cfg.format === 'tsv' ? '\t' : ',';
    const extension = cfg.format === 'tsv' ? 'tsv' : 'csv';
    return {
      text: serializeDelimitedRows(rows, separator),
      name: `${label}.${extension}`,
      mimeType: extension === 'tsv' ? 'text/tab-separated-values' : 'text/csv'
    };
  }

  function withSarProperties(rows) {
    return rows.map(row => {
      const props = { ...row.props };
      for (const [id, cell] of Object.entries(row.descriptors || {})) {
        if (id.startsWith('RGroup_') || id === 'Scaffold' || id === 'ScaffoldCount') props[id] = cell.value ?? '';
      }
      return { ...row, props };
    });
  }

  function serializeSmilesRows(rows) {
    return rows
      .map(row => `${row.smiles || ''}\t${row.name || `mol_${Number(row.index) + 1}`}`.trim())
      .filter(Boolean)
      .join('\n') + '\n';
  }

  function serializeSdfRows(rows) {
    rows = withSarProperties(rows);
    return rows.map(row => {
      const molblock = String(row.molblock || '').replace(/\n?\$\$\$\$\s*$/u, '').trimEnd();
      const props = {
        Name: row.name || `Molecule ${Number(row.index) + 1}`,
        ...(row.smiles ? { SMILES: row.smiles } : {}),
        ...row.props
      };
      const propText = Object.entries(props)
        .filter(([, value]) => String(value ?? '').trim().length > 0)
        .map(([key, value]) => `> <${String(key).replace(/[<>]/g, '')}>\n${String(value)}\n`)
        .join('\n');
      return `${molblock}${propText ? `\n\n${propText}\n` : '\n'}$$$$`;
    }).join('\n') + '\n';
  }

  function serializeDelimitedRows(rows, separator, spreadsheet = false) {
    rows = withSarProperties(rows);
    const props = [...new Set(rows.flatMap(row => Object.keys(row.props || {})))];
    const data = [
      ['burette_encoding', 'index', 'name', 'smiles', 'molblock', ...props],
      ...rows.map(row => [
        'escaped-v1',
        row.index,
        row.name || '',
        row.smiles || '',
        row.molblock || '',
        ...props.map(prop => (row.props || {})[prop] ?? '')
      ])
    ];
    return data.map(row => row.map(value => gridDelimitedCell(
      spreadsheet ? spreadsheetCell(String(value ?? '')) : value, separator
    )).join(separator)).join('\n') + '\n';
  }

  function spreadsheetCell(value) {
    const significant = value.replace(/^[\s\u0000-\u001f\u007f-\u009f]*/u, '');
    if (!/^[=+\-@＝＋－＠]/u.test(significant)) return value;
    const number = significant.replace(/[\s\u0000-\u001f\u007f-\u009f]*$/u, '');
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(number)) return value;
    return "'" + value;
  }

  function gridDelimitedCell(value, separator) {
    const escaped = String(value ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/\r\n|\r|\n/g, '\\n')
      .replace(/\t/g, '\\t');
    return separator === '\t' ? escaped : csv(escaped);
  }

  function download(text, name, type) {
    if (canUseNativeBridge()) {
      post('exportText', `[grid] Export ${name}.`, { text, name, mimeType: type });
      setStatus(state.dirty ? `[grid] Export requested: ${name}. Source file is unchanged.` : `[grid] Export requested: ${name}`);
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 1000);
  }

  function csv(value) {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function tsv(value) {
    return String(value ?? '').replace(/\t/g, ' ').replace(/\r?\n/g, '\\n');
  }

  function baseName(value) {
    return String(value || 'molecules').replace(/\.[^.]+$/, '').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 80) || 'molecules';
  }

  // Saving and exporting are not the only reasons to walk a paged collection:
  // the table operations read every row too, and they say so rather than
  // telling the user an export is being prepared.
  // `scope` decides what "every row" means. An export takes the view: what the
  // filters show is what the user asked to export. A table operation rewrites
  // the collection, so it takes the whole thing - local mode already walks
  // state.all, and a filtered remote walk would quietly mutate only the rows the
  // current filter happens to show, leaving the same menu item with two
  // different meanings depending on collection size.
  async function collectAllRemoteRows(cfg, query = state.query || '', sort = state.sort || 'index', purpose = 'export', scope = 'view') {
    if (!state.remoteMode) return state.rows;
    const wholeCollection = scope === 'collection';
    const filtered = remoteTableColumnFilters().length > 0
      || mergedDescriptorFilters().length > 0
      || mergedAnalysisFilters().length > 0;
    if (!(wholeCollection && filtered)
      && query === (state.query || '') && sort === (state.sort || 'index')
      && state.rows.length >= state.totalRows && state.totalRows > 0) {
      return state.rows.slice();
    }
    const rows = [];
    let offset = 0;
    let total = null;
    const limit = Math.max(120, loadBatchSize(cfg));
    setStatus(`[grid] Preparing ${purpose}...`);
    while (total === null || offset < total) {
      const page = { query, sort, offset, limit };
      const result = await hostRequest('gridFetchPage', wholeCollection
        ? { ...page, descriptorSort: state.descriptorSort }
        : gridFetchPayload(page));
      const pageRows = applyVirtualGridEdits(await hydrateDataWarriorRows(Array.isArray(result.rows) ? result.rows : [], cfg));
      applyGridPageState(result);
      total = Number(result.totalRows || 0);
      rows.push(...pageRows);
      offset += Math.max(pageRows.length, Number(result.rows?.length || 0));
      if (!Array.isArray(result.rows) || result.rows.length === 0) break;
      setStatus(`[grid] Preparing ${purpose} ${Math.min(offset, total).toLocaleString()} / ${total.toLocaleString()} rows...`);
    }
    return rows;
  }

  function normalize(value) {
    return String(value || '').toLowerCase().normalize('NFKD');
  }

  function hash(value) {
    let h = 0;
    for (let i = 0; i < value.length; i++) h = ((h << 5) - h + value.charCodeAt(i)) | 0;
    return h >>> 0;
  }

  function textToBase64(value) {
    const bytes = new TextEncoder().encode(String(value || ''));
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }

  function canUseNativeBridge() {
    const cfg = window.BuretteConfig && typeof window.BuretteConfig === 'object' ? window.BuretteConfig : {};
    return cfg.appViewer === true || !!window.webkit?.messageHandlers?.burette;
  }

  function sanitizeSVG(svg) {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return '';
    for (const node of [...doc.querySelectorAll('script, foreignObject')]) node.remove();
    for (const node of [...doc.querySelectorAll('*')]) {
      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        const value = String(attr.value || '').trim().toLowerCase();
        if (name.startsWith('on') || value.startsWith('javascript:')) node.removeAttribute(attr.name);
      }
    }
    return new XMLSerializer().serializeToString(doc.documentElement);
  }

  function escapeHTML(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeAttr(value) {
    return escapeHTML(value).replace(/`/g, '&#96;');
  }

  async function hydrateDataWarriorRows(rows, cfg) {
    if (!Array.isArray(rows) || !rows.some(row => String(row?.idcode || '').trim())) return rows;
    const openChemLib = window.BuretteOpenChemLib;
    if (!openChemLib?.Molecule?.fromIDCode) throw new Error('OpenChemLib IDCode decoder is unavailable.');
    return rows.map(row => {
      const idcode = String(row?.idcode || '').trim();
      if (!idcode || row.molblock) return row;
      try {
        const coordinates = String(row?.idcoordinates || '').trim();
        const molecule = coordinates
          ? openChemLib.Molecule.fromIDCode(idcode, coordinates)
          : openChemLib.Molecule.fromIDCode(idcode, true);
        return {
          ...row,
          molblock: molecule.toMolfile(),
          smiles: molecule.toIsomericSmiles(),
        };
      } catch (error) {
        return {
          ...row,
          props: {
            ...(row.props || {}),
            'DataWarrior decode error': error?.message || String(error),
          },
        };
      }
    });
  }

  async function main() {
    let finishPresentationInitialization;
    state.gridPresentationInitialization = new Promise(resolve => { finishPresentationInitialization = resolve; });
    try {
      const cfg = config();
      resetDocumentRuntimeState();
      state.remoteMode = isRemoteMode(cfg);
      applyInitialGridIndexState(cfg);
      if (!state.remoteMode) state.all = await hydrateDataWarriorRows(state.all, cfg);
      state.totalRows = state.remoteMode ? 0 : state.all.length;
      applyTheme(cfg);
      installThemeListener(cfg);
      installHostMessageListener();
      applyGridAppDefaults(cfg);
      normalizeCardRenderer(cfg);
      normalizeGridViewMode(cfg);
      buildUI(cfg);
      post('gridViewModeReady', '', {});
      installGridTextFocusListeners();
      installRowHoverPreview(cfg);
      await refresh(cfg);
      try {
        await initRDKit();
        pumpRdkitCardQueue();
        const filledSmiles = !state.remoteMode && fillMissingSmilesFromMolblocks();
        if (state.cardRenderer === 'rdkit') {
          if (state.remoteMode) {
            if (state.rows.length) await renderVirtualWindow(cfg, state.token, { force: true });
          } else {
            await render(cfg);
          }
        } else if (filledSmiles) {
          await refresh(cfg);
        }
      } catch {
        // initRDKit already recorded the failure and reported it; the queue
        // still has to be pumped so the cards fall back to their text form.
        pumpRdkitCardQueue();
      }
    } catch (error) {
      const message = error?.message || String(error);
      setStatus(message, 'error');
    } finally {
      state.gridPresentationReady = true;
      finishPresentationInitialization();
      publishGridPresentation();
    }
  }

  window.addEventListener('pagehide', publishGridPresentation);
  for (const type of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(type, event => {
    if (event.isTrusted && state.restoringGridPresentation) {
      state.gridPresentationGeneration = (state.gridPresentationGeneration || 0) + 1;
    }
  }, { capture: true, passive: true });

  window.addEventListener('beforeunload', event => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main, { once: true });
  else main();
})();
