import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Window } from 'happy-dom';

const source = readFileSync(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
const extract = name => source.match(new RegExp(`\\n  (?:async )?function ${name}\\([\\s\\S]*?\\n  \\}`, 'u'))[0];

// A hidden frame uses the timeout; returning to it must not run a backlog of
// already-completed paint waits. Exercise both possible rAF stages and a paint.
for (const mode of ['hidden', 'hidden-after-first-frame', 'visible']) {
  let id = 0;
  const frames = new Map(), timers = new Map();
  const window = {
    requestAnimationFrame: fn => (frames.set(++id, fn), id),
    cancelAnimationFrame: key => frames.delete(key),
    setTimeout: fn => (timers.set(++id, fn), id),
    clearTimeout: key => timers.delete(key),
  };
  const fire = queue => { const [key, fn] = queue.entries().next().value; queue.delete(key); fn(); };
  const waitForPaint = new Function('window', `${extract('nextMolstarPaint')} return nextMolstarPaint;`)(window);
  for (let i = 0; i < 25; i++) {
    const pending = waitForPaint();
    if (mode !== 'hidden') fire(frames);
    fire(mode === 'visible' ? frames : timers);
    await pending;
    assert.deepEqual([frames.size, timers.size], [0, 0], mode);
  }
}

// Fail at each phase of a multi-pose restyle, then retry. An error must not
// stamp the cache as successful or skip recovery of partially changed geometry.
for (const failureStage of [1, 2, 3]) {
  let calls = 0, fail = true;
  const state = { key: 'loaded', poseRefs: [['a'], ['b'], ['c']], poseStyles: ['', 'backdrop', ''], visible: [true] };
  const work = async () => { if (++calls === failureStage && fail) throw new Error('build failed'); };
  const style = new Function('applySdfCollectionMolstarStyle', 'applyMolstarWaterLineRepresentation', `
    const dockingSceneStructuresByPose = (_viewer, refs) => refs;
    const normalizeMolstarStyle = value => value;
    ${extract('dockingSceneStyleNeedsReload')}
    ${extract('styleDockingScenePoses')}
    return styleDockingScenePoses;
  `)(work, work);
  const wanted = ['backdrop', '', undefined];
  await assert.rejects(style({}, state, wanted, {}), /build failed/);
  assert.deepEqual({ key: state.key, styles: state.poseStyles, visible: state.visible },
    { key: null, styles: ['', 'backdrop', ''], visible: null });
  fail = false; calls = 0;
  await style({}, state, wanted, {});
  assert.equal(calls, 3, 'retry performs all required phases');
  assert.deepEqual(state.poseStyles, ['backdrop', '', '']);
  await style({}, state, wanted, {});
  assert.equal(calls, 3, 'successful unchanged styles are reused');
}
// Nested batch failure must release both the progress state and draw hold.
const drawCalls = [];
const canvas = {
  pause: () => drawCalls.push('pause'), commit: () => drawCalls.push('commit'), resume: () => drawCalls.push('resume'),
  animate: () => { throw new Error('must not start another render loop'); },
};
const hold = new Function(`
  let molstarDrawHoldDepth = 0, molstarDrawHoldEndedAt = 0, busy = 0;
  const performance = { now: () => 0 };
  const beginMolstarBusy = () => busy++;
  const endMolstarBusy = () => busy--;
  ${extract('withMolstarDrawHold')}
  return {run:withMolstarDrawHold, state:()=>({depth:molstarDrawHoldDepth,busy})};
`)();
const viewer = { plugin: { canvas3d: canvas } };
await assert.rejects(hold.run(viewer, () => hold.run(viewer, () => { throw new Error('failed batch'); })), /failed batch/);
assert.deepEqual(drawCalls, ['pause', 'commit', 'resume']);
assert.deepEqual(hold.state(), { depth: 0, busy: 0 });
console.log('Hidden-frame cleanup, scene-style recovery and failed batch release passed');

// Drive the real scene lifecycle, including hidden representations, cached
// stepping, authored-style reload and alignment restoration after that reload.
const hidden = new Map();
let structures = [], loads = 0, restores = 0, failBuild = false;
const sceneViewer = { plugin: {
  clear: async () => { structures = []; hidden.clear(); },
  state: { data: { updateCellState: (ref, state) => hidden.set(ref, state.isHidden) } },
} };
const prepared = { kind: 'docking', dockingSceneMode: true, poseCount: 3, poses: ['a', 'b', 'c'] };
const context = {
  activeConfig: { style: 'line' }, activeMolstarPrepared: prepared,
  activeDockingSceneVisibilityState: null,
  dockingSceneStateKey: (_prepared, style) => style,
  molstarCurrentStructures: () => structures,
  normalizeMolstarStyle: value => value, configuredMolstarStyle: config => config.style,
  resetXyzFrameOverlayState() {}, resetSdfCollectionVisibilityState() {}, resetDockingPoseCollectionState() {},
  loadMolstarEntry: async (_viewer, ref) => {
    loads++;
    structures.push({ cell: { transform: { ref } }, aligned: false, components: [
      { cell: { transform: { ref: ref + '-component' } }, representations: [{ cell: { transform: { ref: ref + '-rep' } } }] },
    ] });
  },
  applyMolstarStyle: async () => {}, applyMolstarWaterLineRepresentation: async () => {},
  applyDockingSceneMatchAppearance: async () => {},
  applySdfCollectionMolstarStyle: async () => { if (failBuild) throw new Error('build failed'); },
  activeStructureAlignmentControl: { restoreAfterSceneReload: async () => { restores++; structures.forEach(s => { s.aligned = true; }); } },
  dockingSceneBackgroundStyle: value => value, readSdfCollectionContextStyle: () => 'line',
  readSdfCollectionContextOpacity: () => 0.4, readSdfCollectionContextColor: () => 'gray',
  document: { querySelector: () => null }, updateStructureOverlayToggleButton() {}, scheduleMolstarStructureFocus() {},
  readTrajectoryControlIndex: () => 1,
};
const sceneFunctions = ['resetDockingSceneVisibilityState', 'molstarStructureCellRefs',
  'dockingSceneVisibilityStateStillLoaded', 'setDockingSceneRefsHidden', 'dockingSceneStructuresByPose',
  'dockingSceneStyleNeedsReload', 'styleDockingScenePoses', 'ensureDockingSceneState',
  'showDockingScenePoses', 'applyDockingSceneSinglePose', 'applyDockingSceneOverlayPoses', 'resyncDockingSceneAfterRestyle'];
runInNewContext(sceneFunctions.map(extract).join('\n'), context);
const single = index => context.applyDockingSceneSinglePose(sceneViewer, prepared, index, {});
const all = index => context.applyDockingSceneOverlayPoses(sceneViewer, prepared, index, {});
const visible = () => structures.filter(s => !hidden.get(s.cell.transform.ref)).map(s => s.cell.transform.ref);
await single(0);
assert.deepEqual(visible(), ['a']);
await all(0);
assert.deepEqual(visible(), ['a', 'b', 'c']);
await all(1);
await single(1);
await single(2);
assert.deepEqual([visible(), loads, restores], [['c'], 3, 1], 'simple styles reuse loaded poses');
context.applyDockingSceneVisibility = async () => single(1);
hidden.clear(); // A preset creates new representations visible by default.
await context.resyncDockingSceneAfterRestyle(sceneViewer);
assert.deepEqual([visible(), hidden.get('c-rep'), loads], [['b'], true, 3]);
context.activeConfig.style = 'illustrative';
await all(0);
await single(0);
const beforeReload = loads;
await single(1);
assert.equal(loads, beforeReload + 3);
assert.ok(structures.every(s => s.aligned), 'reloaded poses retain alignment, not just its button state');
failBuild = true;
await assert.rejects(all(1), /build failed/);
assert.equal(context.activeDockingSceneVisibilityState.key, null);
failBuild = false;
await all(1);
assert.deepEqual(visible(), ['a', 'b', 'c']);
assert.ok(structures.every(s => s.aligned));

// Do not turn partial representation creation into a successful cached style.
for (const failure of ['throw', 'empty']) {
  let built = 0;
  const plugin = { builders: { structure: { representation: { addRepresentation: async () => {
    if (++built === 2) { if (failure === 'throw') throw new Error('builder failed'); return null; }
    return {};
  } } } } };
  const buildContext = {
    molstarShowHydrogens: true,
    collectionRepresentations: new WeakMap(), updateCollectionRepresentations: async () => false,
    clearCollectionRepresentations: async () => {}, tryCreateMolstarComponent: async () => ({}),
  };
  const apply = runInNewContext(extract('molstarHydrogenRepresentation') + extract('addCollectionRepresentation') + extract('applyMolstarRepresentationsToStructures') + '\napplyMolstarRepresentationsToStructures', buildContext);
  await assert.rejects(apply({ plugin }, [{}, {}], {}), /builder failed|could not build/);
}
console.log('Scene switching, hidden presets, aligned reloads and partial builder failures passed');

// Selection/All/pins must never clear or reload the receptor. Only selected
// ligand structures belong in the live hierarchy; parsed offscreen data is cached.
{
  let clears = 0, parses = 0, receptorLoads = 0, receptorStyles = 0, waterStyles = 0, appearances = 0, fail = false;
  const live = new Set(), deleted = [], children = new Map();
  const pins = new Set(), selection = new Set(), references = new Set();
  const docking = { kind: 'docking', sdfPoseOverlayAvailable: true, receptorEntry: { label: 'receptor' },
    poses: Array.from({ length: 8 }, (_, i) => ({ label: `pose${i}` })),
    poseGroups: [{ startFrame: 0, endFrame: 2 }] };
  const camera = { props: { camera: { manualReset: false } },
    view: { zoom: 3, rotation: [1, 2, 3] }, setProps(value) { Object.assign(this.props.camera, value.camera); }, commit() {} };
  const poseViewer = { plugin: { canvas3d: camera,
    clear: async () => { clears++; live.clear(); },
    state: { data: { tree: { children }, build: () => {
      const refs = [];
      return { delete(ref) { refs.push(ref); return this; }, async commit() { for (const ref of refs) { deleted.push(ref); live.delete(ref); } } };
    } } },
    builders: { data: { rawData() {} }, structure: { parseTrajectory() {}, hierarchy: { applyPreset() {} } } },
  } };
  const context = {
    activeMolstarPrepared: docking, activeConfig: { molstarStyle: 'ball-and-stick' }, activeSdfPoseMode: 'single',
    activeDockingPoseCollectionState: null,
    configuredMolstarStyle: config => config.molstarStyle,
    dockingSceneBackgroundStyle: value => value, readSdfCollectionContextStyle: () => 'match',
    readSdfCollectionContextOpacity: () => 0.2, readSdfCollectionContextColor: () => 'gray',
    xyzFrameOverlayRawSignature: () => '',
    molstarRefsStillLoaded: (_viewer, refs) => refs.length && refs.every(ref => live.has(ref)),
    dockingPinnedPoseIndices: () => pins, dockingSelectedPoseIndices: () => selection, dockingReferencePoseIndices: () => references,
    dockingPinnedPoseState: { activeHidden: false }, dockingPoseCarbonColor: (_prepared, index) => [0x111111, 0x222222][index % 2],
    molstarStructuresByRefs: (_viewer, refs) => refs, molstarStructureRefsOf: refs => refs,
    loadMolstarEntryWithStructureRefs: async () => { receptorLoads++; live.add('receptor'); return ['receptor']; },
    applySdfCollectionMolstarStyle: async (_viewer, _style, refs) => {
      if (refs.includes('receptor')) receptorStyles++;
    },
    applyMolstarWaterLineRepresentation: async () => { waterStyles++; },
    applySdfCollectionMolstarRepresentations: async () => {
      if (fail) { fail = false; throw new Error('representation failed'); }
    },
    configuredMolstarAppearance: () => 'lit', applyMolstarAppearance: async () => { appearances++; },
    addDockingPoseLayers: async (_viewer, items) => items,
    document: { querySelector: () => null }, updateStructureOverlayToggleButton() {},
    resetXyzFrameOverlayState() {}, resetSdfCollectionVisibilityState() {},
    switchCachedPoseLayer: async (_viewer, layer, index, entry, style) => {
      layer.poseCache ||= new Map();
      if (!layer.poseCache.has(index)) {
        parses++;
        layer.poseCache.set(index, { raw: { ref: `raw${index}` }, trajectories: [{ ref: `trajectory${index}` }], sourceBytes: 100 });
      }
      children.set(`trajectory${index}`, new Set([entry.label]));
      await style([entry.label]);
      live.add(entry.label);
      layer.activeIndex = index; layer.activeRefs = [entry.label];
    },
  };
  runInNewContext(extract('dockingPoseCollectionStateKey') + extract('dockingPoseCollectionStateStillLoaded')
    + extract('resyncDockingSceneAfterRestyle') + extract('applyDockingPoseCollectionVisibilityNow'), context);
  context.applyDockingPoseCollectionVisibility = context.applyDockingPoseCollectionVisibilityNow;
  const render = index => context.applyDockingPoseCollectionVisibilityNow(poseViewer, docking, index, { focus: false });
  await render(0);
  selection.add(1); await render(0);
  assert.deepEqual([...live].sort(), ['pose0', 'pose1', 'receptor']);
  selection.delete(1); await render(0);
  assert.deepEqual([...live].sort(), ['pose0', 'receptor'], 'deselected structures do not leak into exports');
  selection.add(1); await render(0);
  assert.equal(parses, 2, 'reselect reuses the parsed ligand');
  fail = true; references.add(1);
  await assert.rejects(render(0), /representation failed/);
  assert.equal(context.activeDockingPoseCollectionState.layers.get(1).appearanceKey, null);
  references.delete(1); await render(0);
  assert.equal(context.activeDockingPoseCollectionState.layers.get(1).appearanceKey, JSON.stringify(['ball-and-stick', 1, 0x222222]), 'failed restyle is retried on rollback');
  pins.add(1); await render(0);
  const appearancesBeforeAll = appearances;
  context.activeSdfPoseMode = 'all'; await render(0);
  assert.deepEqual([...live].sort(), ['pose0', 'pose1', 'pose2', 'receptor']);
  assert.equal(appearances - appearancesBeforeAll, 1, 'appearance is applied once per change, not per pose');
  context.activeSdfPoseMode = 'single'; await render(0);
  fail = true; selection.add(3);
  await assert.rejects(render(0), /representation failed/);
  selection.delete(3); await render(0);
  assert.ok(deleted.includes('raw3'), 'failed builder is disposed');
  assert.deepEqual([...live].sort(), ['pose0', 'pose1', 'receptor']);
  context.dockingPinnedPoseState.activeHidden = true; await render(0);
  assert.deepEqual([...live].sort(), ['pose1', 'receptor'], 'a hidden stepper pose leaves the scene');
  context.dockingPinnedPoseState.activeHidden = false; await render(0);
  await context.resyncDockingSceneAfterRestyle(poseViewer);
  assert.deepEqual({ clears, receptorLoads, receptorStyles, waterStyles, camera: camera.view, manualReset: camera.props.camera.manualReset },
    { clears: 1, receptorLoads: 1, receptorStyles: 1, waterStyles: 1, camera: { zoom: 3, rotation: [1, 2, 3] }, manualReset: false });
  selection.clear(); pins.clear();
  for (let i = 0; i < 8; i++) await render(i);
  assert.ok(context.activeDockingPoseCollectionState.layers.size <= 5, 'inactive parsed cache is bounded');
}

// Light/outline appearance is independent of the geometric representation.
for (const appearance of ['illustrative', 'lit']) {
  const applied = [];
  const context = {
    activeConfig: { appearance }, normalizeMolstarStyle: value => value,
    sdfCollectionRepresentationForStyle: () => ({}),
    applyMolstarRepresentationsToStructures: async () => applied.push('geometry'),
    configuredMolstarAppearance: config => config.appearance,
    applyMolstarAppearance: async (_viewer, value) => applied.push(value),
  };
  const apply = runInNewContext(extract('applySdfCollectionMolstarStyle') + extract('applySdfCollectionMolstarRepresentations')
    + extract('sdfCollectionRepresentationPlan') + '\napplySdfCollectionMolstarStyle', context);
  await apply({}, 'ball-and-stick', [{}]);
  assert.deepEqual(applied, ['geometry', appearance]);
}

// New SDF/MOL pose layers load in two commits; anything else, empty
// structures and failed batches fall back to the per-pose builders.
{
  const cells = new Map();
  const deleted = [];
  let commits = 0, failRepresentations = false, nextRef = 0;
  const build = () => {
    const pending = [];
    const node = ref => ({ ref, apply(transformer, params) {
      const child = `${transformer}${++nextRef}`;
      pending.push({ ref: child, parent: ref, transformer, params });
      return node(child);
    } });
    return {
      toRoot: () => node('root'), to: node, delete(ref) { pending.push({ delete: ref }); return this; },
      async commit() {
        commits++;
        if (failRepresentations && pending.some(entry => entry.transformer === 'Representation')) throw new Error('commit failed');
        for (const entry of pending) {
          if (entry.delete) { deleted.push(entry.delete); cells.delete(entry.delete); continue; }
          let source = cells.get(entry.parent);
          while (source && source.transformer !== 'RawData') source = cells.get(source.parent);
          const atoms = entry.transformer === 'Component' && source?.params.data !== 'empty' ? 12 : 0;
          cells.set(entry.ref, { ...entry, obj: { data: { elementCount: atoms } } });
        }
      },
    };
  };
  const plugin = {
    state: { data: { build, cells } },
    builders: { structure: { representation: {
      buildRepresentation: (builder, ref, representation) => builder.to(ref).apply('Representation', representation),
    } } },
  };
  const recorded = [];
  const context = {
    window: { molstar: { lib: { plugin: { StateTransforms: {
      Data: { RawData: 'RawData' },
      Model: { TrajectoryFromSDF: 'Sdf', TrajectoryFromMOL: 'Mol', ModelFromTrajectory: 'Model', StructureFromModel: 'Structure', StructureComponent: 'Component' },
    } } } } },
    normalizeFormat: format => format, debug() {}, molstarHydrogenRepresentation: representation => representation,
    sdfCollectionRepresentationPlan: style => [{ type: style }], collectionRepresentations: new Map(),
    recordCollectionRepresentation: (_plugin, cell, ref) => {
      recorded.push([cell.ref, ref]);
      context.collectionRepresentations.set(cell, [...(context.collectionRepresentations.get(cell) || []), ref]);
    },
  };
  const addLayers = runInNewContext(extract('addDockingPoseLayers') + '\naddDockingPoseLayers', context);
  const item = (index, format, data) => ({ index, entry: { format, data, label: `pose${index}` },
    appearance: ['ball-and-stick', 1, 0x111111], layer: { activeIndex: -1, activeRefs: [] } });
  const items = [item(0, 'sdf', 'a'), item(1, 'pdb', 'b'), item(2, 'mol', 'empty')];
  const rest = await addLayers({ plugin }, items);
  assert.deepEqual({ rest: Array.from(rest, entry => entry.index), commits }, { rest: [1, 2], commits: 2 });
  const structure = items[0].layer.activeRefs[0];
  assert.equal(cells.get(structure).transformer, 'Structure');
  assert.deepEqual(Array.from(recorded, ([cell]) => cell), [structure]);
  assert.equal(context.collectionRepresentations.get(cells.get(structure)).layout, 1, 'restyles can reuse the batched representation');
  assert.ok(items[2].layer.poseCache.has(2) && !items[2].layer.activeRefs.length, 'an empty structure keeps its parse for the builders');
  assert.ok(deleted.length && deleted.every(ref => !cells.has(ref)));
  failRepresentations = true;
  const failed = [item(3, 'sdf', 'c')];
  assert.equal(await addLayers({ plugin }, failed), failed);
  assert.ok(![...cells.values()].some(cell => cell.params?.label === 'pose3'), 'a failed batch removes its data');
  assert.equal(failed[0].layer.poseCache?.has(3) ?? false, false);
}
console.log('Docking preset keeps receptor/pose cache and independent appearance');

// Old controls remain alive briefly while the next scene is loading. Their
// alignment must not touch either another viewer or new data in the same one.
let alignmentCommits = 0;
const alignmentContext = {
  superpositionStructureEntries: () => [],
  commitSuperpositionPlan: async () => { alignmentCommits++; },
  document: { querySelectorAll: () => [] },
};
const createAlignment = runInNewContext(extract('createStructureSuperpositionController') + '\ncreateStructureSuperpositionController', alignmentContext);
const controller = createAlignment(sceneViewer, prepared, { classList: { toggle() {} }, setAttribute() {} });
controller.restoreMetadata({ pairs: [] });
assert.equal(await controller.restoreAfterSceneReload({}, prepared), false);
assert.equal(await controller.restoreAfterSceneReload(sceneViewer, { ...prepared }), false);
assert.equal(alignmentCommits, 0);
assert.equal(await controller.restoreAfterSceneReload(sceneViewer, prepared), true);
assert.equal(alignmentCommits, 1);


// Collapsing a file preserves pose indices and scores, and removes closed rows
// from keyboard navigation without rebuilding them.
{
  const window = new Window();
  const document = window.document;
  const fileList = document.createElement('div');
  const fileButtons = [], fileTargets = [];
  const poseGroups = [
    { label: 'gnina.sdf', startFrame: 0, frameCount: 2, poses: [{ label: 'Pose 1', score: { value: -8.1, tag: 'Affinity' } }, { label: 'Pose 2' }] },
    { label: 'crystal.sdf', startFrame: 2, frameCount: 1, poses: [{ label: 'Pose 1' }] },
  ];
  const start = source.indexOf('    if (fileList && hasPoseGroups) {');
  const end = source.indexOf('    } else if (fileList) {', start);
  assert.ok(start > 0 && end > start);
  runInNewContext(source.slice(start, end) + '}', {
    document, fileList, hasPoseGroups: true, activePose: 0, poseGroups, fileButtons, fileTargets,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    groupControls: [], prepared: {}, editPoseVisibility() {}, openPickerMenu() {}, poseActions() {}, poseDots: [],
    createPoseDot: () => document.createElement('button'),
    createPosePin: () => Object.assign(document.createElement('button'), { className: 'buret-docking-pose-pin' }),
    createMarqueeRowName: (_trigger, label) => Object.assign(document.createElement('span'), { textContent: label }),
    dockingPoseSetColor: () => 0, sceneTreeColorHex: () => '#000000',
    sceneTreeIconElement: () => document.createElement('span'), APP_ICON_DATA: {},
  });
  document.body.append(fileList);
  const toggles = [...fileList.querySelectorAll('.buret-docking-pose-group-toggle')];
  const rows = toggles.map(toggle => document.getElementById(toggle.getAttribute('aria-controls')));
  assert.deepEqual(fileTargets, [0, 1, 2]);
  assert.equal(fileButtons[0].textContent, 'Pose 1-8.10');
  toggles[0].click();
  assert.deepEqual(rows.map(row => row.inert), [true, true]);
  assert.equal(toggles[0].getAttribute('aria-expanded'), 'false');
  assert.equal(fileList.querySelectorAll('[title]').length, 0);
  assert.equal(fileList.querySelectorAll('.buret-docking-pose-pin').length, 5, 'every file and pose carries a pin');
  toggles[1].click();
  assert.deepEqual(rows.map(row => row.inert), [true, false]);
  toggles[0].click();
  assert.deepEqual(rows.map(row => row.inert), [false, false]);
  assert.equal(toggles[0].getAttribute('aria-expanded'), 'true');
  assert.deepEqual([...rows[0].querySelectorAll('[role="menuitemradio"]')], fileButtons.slice(0, 2), 'expand reuses the original pose controls');
  const root = document.createElement('div');
  root.className = 'buret-docking-poses';
  const label = document.createElement('button');
  label.className = 'buret-docking-pose-current';
  root.append(label, fileList);
  document.body.append(root);
  const scheduled = [];
  let open = true, sideMenusClosed = 0;
  const context = {
    window, document, root, label, fileList, fileButtons, fileTargets, hasPoseGroups: true, hasTrajectorySegments: false, prepared: {},
    activePose: 0, Node: window.Node, Element: window.Element,
    isFileListOpen: () => open, setFileListOpen: value => { open = value; },
    scheduleSliderInputPose: index => scheduled.push(index), editPoseVisibility: (action, index) => scheduled.push([action, index]), fileListDisposer: null,
    setPose: index => { scheduled.push(index); return Promise.resolve(); },
    dockingPinnedPoseState: { activeHidden: false }, activeSdfPoseMode: 'single',
    setSdfPoseMode: () => {}, updateStructureOverlayToggleButton: () => {}, notifyStructureOverlayModeChanged: () => {}, all: null, activeMolstarPrepared: null,
    updatePoseDots() {}, selectedPoseIndices: () => new Set(),
    isDockingPoseKeyboardTarget: () => false,
    closeSceneTreeMenu: () => { sideMenusClosed++; document.getElementById('buret-scene-tree-menu')?.remove(); },
  };
  const eventsStart = source.indexOf("    if (fileList) {\n      label.addEventListener('click'");
  const eventsEnd = source.indexOf('    if (story && storyPanel)', eventsStart);
  runInNewContext(source.slice(eventsStart, eventsEnd), context);
  fileButtons[1].dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }));
  assert.deepEqual(scheduled, [], 'hover must not change the molecular scene');
  fileButtons[1].click();
  assert.deepEqual({ scheduled, open, focused: document.activeElement === label }, { scheduled: [1], open: true, focused: false }, 'a row goes to its pose and keeps the menu open');
  fileButtons[0].click();
  assert.deepEqual(scheduled, [1], 'the current row is already on screen');
  context.dockingPinnedPoseState.activeHidden = true;
  fileButtons[0].click();
  assert.deepEqual(scheduled.at(-1), ['toggle', 0], 'the current row shows its hidden pose again');
  scheduled.length = 0;
  const keysStart = source.indexOf('    const onKeyDown = (event) => {', eventsEnd);
  const keysEnd = source.indexOf('    mainRow.append(animation', keysStart);
  runInNewContext(source.slice(keysStart, keysEnd), context);
  const key = (target, value) => target.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  const groupShows = [...fileList.querySelectorAll('.buret-docking-pose-group-show')];
  toggles[1].click();
  open = false;
  key(label, 'ArrowUp');
  assert.equal(document.activeElement, groupShows[1], 'up from a closed trigger starts at the last visible item');
  key(toggles[1], 'ArrowLeft');
  assert.equal(rows[1].inert, true);
  const sideMenu = document.createElement('div');
  sideMenu.id = 'buret-scene-tree-menu';
  sideMenu.dataset.motion = 'side';
  document.body.append(sideMenu);
  key(toggles[1], 'Escape');
  assert.deepEqual({ open, sideMenusClosed }, { open: true, sideMenusClosed: 1 }, 'Escape closes a menu beside the picker first');
  key(toggles[1], 'Escape');
  assert.equal(open, false);
  assert.equal(document.activeElement, label);
  key(label, 'ArrowDown');
  assert.equal(document.activeElement, groupShows[0]);
  key(toggles[0], 'ArrowLeft');
  groupShows[0].focus();
  key(groupShows[0], 'ArrowDown');
  assert.equal(document.activeElement, groupShows[1], 'collapsed poses are skipped');
  const tooltipControl = runInNewContext(extract('molstarTooltipControlFromEvent') + '\nmolstarTooltipControlFromEvent');
  for (const target of [label, ...toggles, ...fileButtons]) assert.equal(tooltipControl({ target }), null);
  await window.happyDOM.close();
}
console.log('Docking file disclosure preserves pose indices, scores and keyboard exclusion');

// Pose visibility edits: rows show poses for now, the stepper's pose can be
// hidden, a whole file is All, pins survive steps, and failed renders roll back.
{
  const rendered = [];
  let fail = false;
  let visible = [];
  const poseGroups = [{ startFrame: 0, endFrame: 1, frameCount: 2 }, { startFrame: 2, endFrame: 2, frameCount: 1 }];
  const context = {
    activePose: 0, activeSdfPoseMode: 'single', prepared: { poseGroups }, viewer: {}, activeMolstarPrepared: null, poseGroups,
    dockingPinnedPoseState: { indices: new Set(), selected: new Set(), activeHidden: false },
    dockingPinnedPoseIndices: () => context.dockingPinnedPoseState.indices, dockingReferencePoseIndices: () => new Set(),
    setLoopActive() {}, setPose() {}, poseUpdateQueue: Promise.resolve(), molstarStructureFocusSerial: 0,
    setSdfPoseMode: mode => { context.activeSdfPoseMode = mode; context.dockingPinnedPoseState.activeHidden = false; },
    applyDockingPoseCollectionVisibility: async (_viewer, prepared, active) => {
      visible = []; // Rebuild has already cleared the previous scene.
      if (fail) { fail = false; throw new Error('load failed'); }
      visible = [...context.dockingVisiblePoseIndices(prepared, active)].sort();
      rendered.push(visible);
    },
    updateControls() {}, notifyDockingPoseChanged() {}, notifyStructureOverlayModeChanged() {},
    sessionStorage: { setItem() {} }, trajectoryControlStorageKey: () => 'pose', activeConfig: {}, setStatus() {}, console,
  };
  context.activeStructurePoseSetter = context.setPose;
  runInNewContext(extract('dockingVisiblePoseIndices'), context);
  const selectionStart = source.indexOf('    const selectedPoseIndices = () =>');
  const selectionEnd = source.indexOf('    // Dots follow the live colours', selectionStart);
  const editStart = source.indexOf('    const editPoseVisibility = (action, target) => {');
  const editEnd = source.indexOf('    if (fileList) {', editStart);
  const edit = runInNewContext(source.slice(selectionStart, selectionEnd) + source.slice(editStart, editEnd) + '\neditPoseVisibility', context);
  const run = async (action, target) => { edit(action, target); await context.poseUpdateQueue; };
  const state = () => ({ visible, mode: context.activeSdfPoseMode, active: context.activePose, pins: [...context.dockingPinnedPoseState.indices].sort() });
  edit('toggle', 1); edit('toggle', 2);
  await context.poseUpdateQueue;
  assert.deepEqual(rendered, [[0, 1], [0, 1, 2]], 'rapid clicks preserve both ordered changes');
  await run('toggle', 0);
  assert.deepEqual(state(), { visible: [1, 2], mode: 'single', active: 0, pins: [] }, 'the stepper pose can be hidden');
  await run('toggle', [0, 1]);
  assert.deepEqual(state(), { visible: [0, 1, 2], mode: 'all', active: 0, pins: [] }, 'showing the stepper file turns All on');
  await run('toggle', 1);
  assert.deepEqual(state(), { visible: [0, 2], mode: 'single', active: 0, pins: [] }, 'hiding part of All keeps the rest');
  const before = state();
  fail = true;
  await run('only', [2]);
  assert.deepEqual(state(), before, 'rollback restores the model and the scene');
  await run('only', [2]);
  assert.deepEqual(state(), { visible: [2], mode: 'single', active: 2, pins: [] });
  await run('pin', [0, 1]);
  assert.deepEqual(state(), { visible: [0, 1, 2], mode: 'single', active: 2, pins: [0, 1] });
  await run('pin', [0, 1]);
  assert.deepEqual(state(), { visible: [0, 1, 2], mode: 'single', active: 2, pins: [] }, 'unpinned poses stay on screen for now');
}
console.log('Docking pose visibility edits follow pins, sets and All, and recover failed changes');

// All can change through the visible control or the agent action without a
// frame step. Both paths must update the mounted picker, including references.
{
  const window = new Window();
  const document = window.document;
  const root = document.createElement('div');
  root.className = 'buret-docking-poses';
  const label = document.createElement('button');
  const fileList = document.createElement('div');
  const fileButtons = [0, 1, 2].map(() => document.createElement('button'));
  fileList.append(...fileButtons);
  root.append(label, fileList);
  document.body.append(root);
  const pins = new Set([2]);
  const poseGroups = [{ startFrame: 0, endFrame: 1, frameCount: 2 }, { startFrame: 2, endFrame: 2, frameCount: 1 }];
  const prepared = { kind: 'docking', sdfPoseOverlayAvailable: true, poseCount: 3, poseGroups };
  let visible = [];
  const context = {
    window, document, Event: window.Event, root, label, fileList, fileButtons, fileTargets: [0, 1, 2],
    prepared, poseGroups, activePose: 0, activeSdfPoseMode: 'single', hasPoseGroups: true, hasTrajectorySegments: false,
    dockingPinnedPoseIndices: () => pins, dockingPinnedPoseState: { selected: new Set(), activeHidden: false },
    groupControls: [], poseDots: [], posePins: [], trajectoryControlBounds: () => ({ start: 0, end: 1, count: 2 }),
    activeMolstarViewer: () => null, sceneTreeNodes: () => [], activeDockingPoseCollectionState: null,
    syncStepButtons() {},
    activeTrajectorySegment: () => ({ index: 0, segment: poseGroups[0] }),
    applyLabel() {}, previous: {}, next: {}, slider: { dataset: {} }, storyStep: null,
    refreshNativeTrajectoryStandalonePreview() {}, postHostMessage() {}, activeConfig: {}, loopActive: false,
    updateViewportAnimateState() {}, activeViewer: {}, activeMolstarPrepared: prepared,
    structureOverlayAvailable: () => true, structureOverlayNoun: () => 'poses', sceneComparison: null,
    setSdfPoseMode: mode => { context.activeSdfPoseMode = mode; },
    notifyStructureOverlayModeChanged() {}, updateSdfPoseButton() {}, setStatus() {}, readTrajectoryControlIndex: () => 0,
    notifyChemicalSpaceMolecule() {},
    applyDockingPoseCollectionVisibility: async () => { visible = [...context.selectedPoseIndices()].sort((a, b) => a - b); },
    agentActionFailure: (_command, _code, message) => { throw new Error(message); },
  };
  runInNewContext(extract('dockingVisiblePoseIndices'), context);
  const selectionStart = source.indexOf('    const selectedPoseIndices = () =>');
  const selectionEnd = source.indexOf('    const isFileListOpen =', selectionStart);
  Object.assign(context, runInNewContext(source.slice(selectionStart, selectionEnd)
    + '\n({ selectedPoseIndices, updateControls, setFileListOpen })', context));
  let modeChange;
  context.trackModeChange = promise => (modeChange = promise);
  // Wrap in the same VM evaluation: replacing the context property afterward
  // does not update Bun's internal binding used by toggleSdfPoseMode.
  runInNewContext(extract('reloadSdfPoseMode') + extract('toggleSdfPoseMode') + extract('setSdfPoseModeFromAction') + `
    const originalReloadSdfPoseMode = reloadSdfPoseMode;
    reloadSdfPoseMode = () => trackModeChange(originalReloadSdfPoseMode());
  `, context);
  const checks = () => fileButtons.map(button => button.dataset.shown);
  try {
    context.updateControls();
    assert.deepEqual(checks(), ['true', 'false', 'true']);
    context.toggleSdfPoseMode();
    assert.equal(typeof modeChange?.then, 'function', 'observe the real asynchronous reload');
    await modeChange;
    assert.deepEqual({ visible, checked: checks() }, { visible: [0, 1, 2], checked: ['true', 'true', 'true'] });
    context.toggleSdfPoseMode();
    assert.equal(typeof modeChange?.then, 'function', 'observe the real asynchronous reload');
    await modeChange;
    assert.deepEqual({ visible, checked: checks() }, { visible: [0, 2], checked: ['true', 'false', 'true'] });
    await context.setSdfPoseModeFromAction({ mode: 'all' });
    assert.deepEqual(checks(), ['true', 'true', 'true']);
    await context.setSdfPoseModeFromAction({ mode: 'single' });
    assert.deepEqual(checks(), ['true', 'false', 'true']);
    context.activeSdfPoseMode = 'all';
    context.setFileListOpen(true);
    assert.deepEqual(checks(), ['true', 'true', 'true'], 'reopening the menu resynchronizes selection without a frame step');
  } finally { await window.happyDOM.close(); }
}
console.log('Docking All control and agent changes keep picker checks synchronized');

// While Align builds a one-frame overlay, Mol* publishes its model before the
// overlay cache owns the new refs. That transient model cannot move the source pager.
{
  let changed, position = { index: 1, total: 6 }, disposed = false;
  const indices = [];
  const activeViewer = { plugin: { state: { data: { events: { changed: {
    subscribe(fn) { changed = fn; return { unsubscribe() { disposed = true; } }; },
  } } } } } };
  const install = new Function('activeViewer', 'xyzSingleFrameSceneActive', 'readNativeTrajectoryPosition',
    `${extract('installNativeTrajectoryPoseSync')} return installNativeTrajectoryPoseSync;`)(activeViewer, () => false, () => position);
  const dispose = install(6, index => indices.push(index));
  position = { index: 0, total: 1 }; changed();
  position = { index: 1, total: 6 }; changed();
  assert.deepEqual(indices, [1, 1]);
  dispose(); assert.equal(disposed, true);
}

// Selecting a derived reference must not redirect the source frame stepper.
{
  const fs = await import('node:fs');
  const vm = await import('node:vm');
  const viewer = fs.readFileSync(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
  const body = viewer.match(/\n  function nativeTrajectoryModelTransform\([\s\S]*?\n  \}/u)?.[0];
  assert.ok(body);
  const owner = { transform: { ref: 'source-model', params: { modelIndex: 1 }, transformer: { id: 'model-from-trajectory' } } };
  const comparison = { transform: { ref: 'comparison-model', params: { modelIndex: 4 }, transformer: { id: 'model-from-trajectory' } } };
  let validated = true;
  const plugin = { state: { data: { cells: new Map([['comparison-model', comparison], ['source-model', owner]]) } },
    managers: { structure: { hierarchy: { current: { structures: [{}, {}] }, selection: { structures: [{ model: { cell: comparison } }] } } } } };
  const scope = vm.createContext({ activeViewer: { plugin }, nativeTrajectoryFrameCount: () => 6,
    window: { BuretteSceneFiles: { science: { binding() { if (!validated) throw Error('Unrelated roots'); return { modelRef: 'source-model' }; } } } } });
  vm.runInContext(`${body}; globalThis.pick = nativeTrajectoryModelTransform;`, scope);
  assert.equal(scope.pick(6).ref, 'source-model', 'scientific owner wins over selected comparison and cell order');
  assert.equal(scope.pick(100).ref, 'source-model', 'stale frame total must not redirect playback');
  validated = false;
  assert.equal(scope.pick(6).ref, 'comparison-model', 'ordinary unrelated structures retain selection semantics');
  delete plugin.managers;
  assert.equal(scope.pick(6).ref, 'comparison-model', 'minimal runtimes without a hierarchy retain cell fallback');
}

{
  const { Window } = await import('happy-dom');
  const window = new Window();
  const document = window.document;
  try {
    const root = document.createElement('div');
    root.className = 'buret-docking-poses buret-docking-poses-structure-scene';
    const label = document.createElement('button');
    label.className = 'buret-docking-pose-current';
    const fileList = document.createElement('div');
    fileList.className = 'buret-docking-pose-files';
    const fileButtons = [0, 1].map(() => document.createElement('button'));
    fileButtons.forEach(btn => fileList.append(btn));
    root.append(label, fileList);
    document.body.append(root);
    const scheduled = [];
    const modes = [];
    let mode = 'all';
    let overlayUpdates = 0;
    let overlayNotifies = 0;
    let open = true;
    const context = {
      window, document, root, label, fileList, fileButtons, fileTargets: [0, 1],
      hasPoseGroups: false, hasTrajectorySegments: false, prepared: { dockingSceneMode: 'structureAll' },
      activePose: 0, Node: window.Node, Element: window.Element,
      isFileListOpen: () => open, setFileListOpen: value => { open = value; },
      scheduleSliderInputPose: index => scheduled.push(['hover', index]),
      editPoseVisibility: () => {}, fileListDisposer: null,
      setPose: (index, options) => { scheduled.push(['pose', index, options?.userStep]); return Promise.resolve(); },
      dockingPinnedPoseState: { activeHidden: false },
      get activeSdfPoseMode() { return mode; },
      setSdfPoseMode: next => { mode = next; modes.push(next); },
      updateStructureOverlayToggleButton: () => { overlayUpdates += 1; },
      notifyStructureOverlayModeChanged: () => { overlayNotifies += 1; },
      all: document.createElement('button'), activeMolstarPrepared: null,
      updatePoseDots() {}, selectedPoseIndices: () => new Set(),
    };
    const eventsStart = source.indexOf("    if (fileList) {\n      label.addEventListener('click'");
    const eventsEnd = source.indexOf('    if (story && storyPanel)', eventsStart);
    runInNewContext(source.slice(eventsStart, eventsEnd), context);
    fileButtons[1].dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }));
    assert.deepEqual(scheduled, [], 'hovering a multi-structure row must not switch the active structure');
    fileButtons[0].click();
    assert.deepEqual(modes, ['single'], 'clicking a structure row exits All mode');
    assert.deepEqual(scheduled, [['pose', 0, true]], 'clicking the current index while in All mode still isolates it');
    assert.equal(overlayUpdates, 1);
    assert.equal(overlayNotifies, 1);
    assert.equal(open, false);
    context.fileListDisposer?.();
  } finally { await window.happyDOM.close(); }
}

{
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'https://burette.test/' });
  const document = window.document;
  try {
    window.innerWidth = 900;
    window.innerHeight = 600;
    const saved = new Map();
    const storage = {
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, String(value)),
      removeItem: key => saved.delete(key),
    };
    const storyRoot = document.createElement('div');
    storyRoot.className = 'buret-docking-poses buret-molstar-story';
    storyRoot.dataset.defaultPosition = '0';
    storyRoot.getBoundingClientRect = () => ({ left: 100, top: 20, width: 260, height: 32 });
    const poseRoot = document.createElement('div');
    poseRoot.className = 'buret-docking-poses';
    poseRoot.dataset.defaultPosition = '0';
    poseRoot.getBoundingClientRect = () => ({ left: 140, top: 80, width: 220, height: 32 });
    document.body.append(storyRoot, poseRoot);
    const dragSlice = [
      'dockingPoseControlsBounds',
      'defaultDockingPoseControlsTop',
      'moveDockingPoseControls',
      'dockingPosePositionStorageKey',
      'saveDockingPoseControlsPosition',
      'repositionDockingPoseControls',
    ].map(extract).join('\n');
    const scope = {
      window: { innerWidth: 900, innerHeight: 600, localStorage: storage },
      document,
      TOOLBAR_MARGIN: 12,
      FLOATING_LAYOUT_GAP: 12,
      DOCKING_POSE_ROW_MIN_WIDTH: 224,
      DOCKING_POSE_POSITION_VERSION: '8',
      visibleRect: selector => {
        if (selector === '#buret-viewport-corner') return { left: 12, right: 200, top: 12, bottom: 52, width: 188, height: 40 };
        if (selector === '#buret-toolbar') return { left: 480, right: 888, top: 12, bottom: 44, width: 408, height: 32 };
        return null;
      },
      applyDefaultDockingPoseControlsPosition() {},
      syncSceneTreeClearance() {},
    };
    runInNewContext(dragSlice, scope);
    const bounds = scope.dockingPoseControlsBounds(null);
    assert.equal(scope.defaultDockingPoseControlsTop(storyRoot, bounds), 56, 'move the Story below the toolbar when its controls would overlap');
    storyRoot.classList.add('buret-docking-poses-collapsed');
    assert.equal(scope.defaultDockingPoseControlsTop(storyRoot, bounds), 12, 'the collapsed Story fits beside the toolbar');
    storyRoot.classList.remove('buret-docking-poses-collapsed');
    assert.equal(scope.defaultDockingPoseControlsTop(storyRoot, { ...bounds, left: 12 }), 12, 'keep the Story on the first row when space permits');
    scope.moveDockingPoseControls(storyRoot, 24, 16, null);
    assert.equal(storyRoot.style.left, '24px', 'custom drag must not jump around corner chrome');
    assert.equal(storyRoot.classList.contains('buret-docking-poses-compact'), false, 'custom drag must not flip compact mode');
    scope.saveDockingPoseControlsPosition(storyRoot);
    scope.saveDockingPoseControlsPosition(poseRoot);
    assert.ok(saved.has('buret.molstarStoryControls.position'));
    assert.ok(saved.has('buret.dockingPoseControls.position'));
    saved.clear();
    storyRoot.classList.add('buret-docking-poses-dragging');
    storyRoot.style.left = '300px';
    scope.repositionDockingPoseControls(storyRoot, null);
    assert.equal(storyRoot.style.left, '300px', 'reposition must skip while dragging');
    assert.equal(saved.size, 0, 'reposition must not save to localStorage');
    storyRoot.classList.remove('buret-docking-poses-dragging');
    scope.repositionDockingPoseControls(storyRoot, null);
    assert.equal(saved.size, 0, 'reposition on resize must not save to localStorage');
  } finally { await window.happyDOM.close(); }
}

{
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'https://burette.test/' });
  const document = window.document;
  try {
    const root = document.createElement('div');
    root.className = 'buret-docking-poses buret-molstar-story';
    root.dataset.defaultPosition = '1';
    const main = document.createElement('div');
    main.className = 'buret-docking-pose-main';
    root.append(main);
    document.body.append(root);
    let rectLeft = 100;
    let rectTop = 40;
    root.getBoundingClientRect = () => ({ left: rectLeft, top: rectTop, width: 220, height: 32 });
    const moves = [];
    let saves = 0;
    const scope = {
      window,
      document,
      clearTimeout: id => window.clearTimeout(id),
      moveDockingPoseControls: (_el, left, top) => {
        rectLeft = left;
        rectTop = top;
        moves.push([left, top]);
      },
      saveDockingPoseControlsPosition: () => { saves += 1; },
      repositionDockingPoseControls() {},
    };
    runInNewContext(extract('initDockingPoseControlsDrag'), scope);
    const cleanup = scope.initDockingPoseControlsDrag(root);
    main.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 1, button: 0, buttons: 1, pointerType: 'mouse', clientX: 110, clientY: 50, bubbles: true }));
    window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 1, buttons: 1, pointerType: 'mouse', clientX: 160, clientY: 90, bubbles: true }));
    assert.equal(root.classList.contains('buret-docking-poses-dragging'), true);
    assert.deepEqual(moves, [[150, 80]]);
    window.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 1, button: 0, buttons: 0, pointerType: 'mouse', clientX: 160, clientY: 90, bubbles: true }));
    assert.equal(root.classList.contains('buret-docking-poses-dragging'), false);
    assert.equal(saves, 1);
    window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 1, buttons: 1, pointerType: 'mouse', clientX: 200, clientY: 120, bubbles: true }));
    assert.equal(moves.length, 1);
    main.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 2, button: 0, buttons: 1, pointerType: 'mouse', clientX: 160, clientY: 90, bubbles: true }));
    window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 2, buttons: 1, pointerType: 'mouse', clientX: 200, clientY: 120, bubbles: true }));
    assert.equal(root.classList.contains('buret-docking-poses-dragging'), true);
    window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 2, buttons: 0, pointerType: 'mouse', clientX: 220, clientY: 140, bubbles: true }));
    assert.equal(root.classList.contains('buret-docking-poses-dragging'), false);
    assert.equal(saves, 1);
    cleanup();
  } finally { await window.happyDOM.close(); }
}

{
  let appliedProps = null;
  const scope = {
    molstarOutlineBrightness: 1,
    readMolstarOutlineBrightness: () => 1,
    molstarOutlineColor: () => 0x000000,
    molstarHasTranslucentNonWater: () => false,
  };
  runInNewContext(extract('enableMolstarIllustrativeOutline'), scope);
  scope.enableMolstarIllustrativeOutline({
    plugin: {
      canvas3d: {
        props: {
          postprocessing: {
            outline: { name: 'off', params: {} },
            occlusion: {
              name: 'on',
              params: {
                multiScale: { name: 'off', params: {} },
                radius: 7,
                bias: 0.9,
                blurKernelSize: 15,
                blurDepthBias: 0.5,
                samples: 32,
                resolutionScale: 1,
                color: 0x111111,
                transparentThreshold: 0.4,
              },
            },
          },
        },
        setProps: props => { appliedProps = props; },
      },
    },
  });
  assert.equal(appliedProps.multiSample.mode, 'off');
  assert.equal(appliedProps.postprocessing.occlusion.name, 'on');
  assert.equal(appliedProps.postprocessing.occlusion.params.blurKernelSize, 11);
  assert.equal(appliedProps.postprocessing.occlusion.params.samples, 16);
  assert.equal(appliedProps.postprocessing.occlusion.params.resolutionScale, 0.5);
  assert.equal(appliedProps.postprocessing.occlusion.params.radius, 7);
  assert.equal(appliedProps.postprocessing.occlusion.params.color, 0x111111);
}
