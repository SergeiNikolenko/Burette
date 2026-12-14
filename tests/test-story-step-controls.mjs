import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePDB } from '@molstar/io/reader/pdb/parser';
import { trajectoryFromPDB } from '@molstar/model/formats/structure/pdb';

const source = readFileSync(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
const controls = source.slice(source.indexOf('  function controlMolstarStory('), source.indexOf('  // Mol* keeps the author'));
const applied = [];
const reported = [];
let applying = false;
const manager = {
  state: { current: 'one', entries: ['one', 'two', 'three'].map(id => ({ key: id, snapshot: { id } })) },
  setCurrent(id) { this.state.current = id; return { id }; },
  async applyNext(direction) {
    const index = this.state.entries.findIndex(entry => entry.snapshot.id === this.state.current);
    await viewer.plugin.state.setSnapshot(this.setCurrent(this.state.entries[(index + direction + 3) % 3].snapshot.id));
  },
};
const viewer = { plugin: { managers: { snapshot: manager }, state: {
  async setSnapshot(snapshot) {
    assert.equal(applying, false, 'snapshot applications cannot overlap');
    applying = true;
    await new Promise(resolve => setTimeout(resolve, 5));
    applied.push(snapshot.id);
    applying = false;
  },
} } };
const context = {
  activeViewer: viewer, activeConfig: {}, window: {},
  document: { querySelector: () => null },
  molstarStoryState: () => ({ available: true, stepIndex: manager.state.entries.findIndex(entry => entry.snapshot.id === manager.state.current) }),
  molstarStoryResult: () => ({ current: manager.state.current }),
  agentActionFailure: (_command, code) => ({ error: code }),
  configuredMolstarStyle: () => 'default', configuredMolstarAppearance: () => 'illustrative',
  molstarStoryPresentationRequiresRebuild: () => false,
  applyMolstarStoryStyleToSnapshots() {}, setMolstarStoryTransition() {}, syncMolstarStoryUi() { reported.push(manager.state.current); },
  MOLSTAR_STORY_TRANSITION_MS: 180,
};
const control = new Function(...Object.keys(context), `let molstarStoryStepQueue = Promise.resolve(), pendingStoryNavigation = null, molstarStoryStepInFlight = false; let molstarStoryReportedAt = 0; ${controls}; return controlMolstarStory;`)(...Object.values(context));
const results = await Promise.all([
  control({ operation: 'goto', id: 'two' }),
  control({ operation: 'goto', id: 'two' }),
  control({ operation: 'next' }),
  control({ operation: 'previous' }),
]);
assert.deepEqual(applied, ['two', 'three', 'two'], 'duplicate selection must not rebuild; rapid steps stay ordered');
assert.deepEqual(results, [{ current: 'two' }, { current: 'two' }, { current: 'three' }, { current: 'two' }]);
assert.deepEqual(await control({ operation: 'goto', id: 'missing' }), { error: 'STORY_STEP_NOT_FOUND' });
assert.deepEqual(await control({ operation: 'goto', index: 0 }), { current: 'one' });
{
  const load = viewer.plugin.state.setSnapshot;
  viewer.plugin.state.setSnapshot = async snapshot => {
    if (snapshot.id === 'two') throw new Error('failed read');
    return load(snapshot);
  };
  await assert.rejects(control({ operation: 'next' }), /failed read/);
  assert.equal(reported.at(-1), 'one');
  viewer.plugin.state.setSnapshot = load;
  await control({ operation: 'goto', key: 'two' });
  assert.deepEqual(applied.slice(-2), ['one', 'two']);
  await control({ operation: 'previous' });
}
console.log('Story controls: ordered steps, duplicate selection skipped, invalid selection preserves queue');

{
  const next = () => control({ operation: 'next' }, true);
  const previous = () => control({ operation: 'previous' }, true);
  const jump = id => control({ operation: 'goto', id }, true);
  const settled = viewer.plugin.state.setSnapshot;
  const savedEntries = manager.state.entries;
  manager.state.entries = savedEntries.map(({ snapshot }) => ({ snapshot }));
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  viewer.plugin.state.setSnapshot = async snapshot => {
    started.resolve();
    await resume.promise;
    return settled(snapshot);
  };
  applied.length = 0;
  const first = next();
  await started.promise;
  const burst = Array.from({ length: 100 }, next);
  resume.resolve();
  await Promise.all([first, ...burst]);
  assert.deepEqual(applied, ['two', 'three'], 'a burst should load only the active and final destinations');
  viewer.plugin.state.setSnapshot = settled;
  await Promise.all([previous(), jump('two'), next(), previous()]);
  assert.equal(manager.state.current, 'two', 'an explicit choice supersedes pending arrows even for keyless steps');
  await Promise.all([next(), previous()]);
  assert.deepEqual(applied, ['two', 'three', 'two'], 'opposite arrows cancel without a rebuild');
  await Promise.all([previous(), previous(), control({ operation: 'next' }), next()]);
  assert.deepEqual(applied.slice(-3), ['three', 'one', 'two'], 'agent requests keep their own place in the queue');
  manager.state.isPlaying = true;
  manager.stop = async () => { manager.state.isPlaying = false; };
  await jump('three');
  assert.equal(manager.state.isPlaying, false);
  assert.equal(manager.state.current, 'three');
  const stale = next();
  manager.state.entries = savedEntries;
  assert.deepEqual(await stale, { error: 'NO_STORY' });
  assert.equal(manager.state.current, 'three', 'steps must not leak into a replacement Story');
  await next();
  assert.equal(manager.state.current, 'one');
}

// Exporting an ordinary molecule must not install the Story snapshot mutator.
const observer = source.slice(source.indexOf('  function observeMolstarStoryState(viewer)'), source.indexOf('  function buretteSceneSpecOperations'));
for (const kind of ['pdb', 'session', 'sdf']) {
  let cleaned = false;
  const snapshot = { canvas3d: { props: { postprocessing: { outline: true } } } };
  const observe = new Function('activeMolstarPrepared', 'molstarStoryStateCleanup', 'detachMolstarStoryPresentation', `${observer}; return observeMolstarStoryState;`)(
    { kind }, () => { cleaned = true; }, () => { delete snapshot.canvas3d; },
  );
  observe({ plugin: { managers: { snapshot: { state: { entries: [{ snapshot }] } } } } });
  assert.equal(cleaned, true);
  assert.deepEqual(snapshot, { canvas3d: { props: { postprocessing: { outline: true } } } });
}

const focusSource = source.slice(source.indexOf('  function requestMolstarStructureFocus(viewer, options = {})'), source.indexOf('  function observeMolstarViewportPanel()'));
for (const mode of ['orthographic', 'perspective']) {
  let reset;
  let atomFit = false;
  const camera = { state: { mode, radius: 10 }, target: [0, 0, 0], getFocus: () => ({ mode }) };
  const focus = new Function('document', 'fittedMolstarStructureFocus', 'debug', `${focusSource}; return requestMolstarStructureFocus;`)(
    { body: { classList: { contains: () => false } } }, () => { atomFit = true; return {}; }, () => {},
  );
  focus({ plugin: { canvas3d: { camera, requestCameraReset: value => { reset = value; } } } }, { mode });
  assert.equal(reset.snapshot.mode, mode);
  assert.equal(atomFit, mode === 'perspective');
}

{
  const { Window } = await import('happy-dom');
  const window = new Window();
  const document = window.document;
  const root = document.body.appendChild(document.createElement('div'));
  root.innerHTML = '<div class="buret-docking-pose-main"></div>';
  const cells = new Map();
  const entries = { motion: { snapshot: {} }, still: { snapshot: {} } };
  const manager = { state: { current: 'motion', isPlaying: false }, getEntry: id => entries[id] };
  let stateUpdates = 0;
  let failCommit = false;
  const plugin = {
    managers: { snapshot: manager },
    state: {
      data: {
        cells,
        build: () => {
          let targetRef = '';
          let updater = null;
          return {
            to(ref) {
              targetRef = ref;
              return {
                update(fn) {
                  updater = fn;
                  return this;
                },
                commit: async () => {
                  if (failCommit) throw new Error('commit failed');
                  const cell = cells.get(targetRef);
                  if (cell && updater) {
                    cell.transform.params = updater(cell.transform.params);
                    cell.obj = { data: { modelIndex: cell.transform.params.modelIndex } };
                    stateUpdates += 1;
                  }
                },
              };
            },
          };
        },
      },
    },
  };
  class MockCustomProperties {
    constructor() {
      this.disposed = false;
    }
    dispose() {
      this.disposed = true;
    }
  }
  const sharedSymmetry = { spacegroup: 'P1' };
  const sharedBonds = { count: 1 };
  const sharedHierarchy = {};
  const makeFrame = (i) => ({
    id: `orig-${i}`,
    modelNum: i + 1,
    atomicHierarchy: sharedHierarchy,
    atomicConformation: { id: `conf-${i}`, x: new Float32Array([i, i + 1]), y: new Float32Array([0, 1]), z: new Float32Array([0, 0]) },
    customProperties: new MockCustomProperties(),
    _dynamicPropertyData: Object.assign(Object.create(null), {
      __Center__: [i, 0, 0],
      __UnwrappedConformation__: () => ({}),
      __PeriodicBox__: { size: [10, 10, 10] },
      model_symmetry: sharedSymmetry,
      index_pair_bonds: sharedBonds,
    }),
  });
  const origFrames = [0, 1, 2, 3].map(makeFrame);
  const origTrajectory = {
    frames: origFrames,
    frameCount: origFrames.length,
    duration: origFrames.length,
    representative: origFrames[0],
    getFrameAtIndex: i => origFrames[i],
  };
  const model = { transform: { ref: 'model', parent: 'frames', transformer: { id: 'ms-plugin.model-from-trajectory' }, params: { modelIndex: 2 } }, obj: { data: {} } };
  cells.set('model', model);
  cells.set('frames', { obj: { data: origTrajectory, props: { label: 'Trajectory' } } });
  window.BuretteTrajectorySmoothing = {
    smoothCoordinates({ frames: inputFrames }) {
      const smoothed = [0, 1, 2, 3, 4, 5].map(i => ({
        x: new Float32Array([i * 0.5, i * 0.5 + 1]),
        y: new Float32Array([0, 1]),
        z: new Float32Array([0, 0]),
      }));
      assert.equal(inputFrames.length, 4);
      return { frames: smoothed, frameCount: smoothed.length };
    },
  };
  const frames = [];
  let onFrame;
  const scrub = source.slice(source.indexOf('  function installScrubNumberField('), source.indexOf('  function formatTrajectoryTimeNs('));
  const setup = source.slice(source.indexOf('  function storyTrajectoryModel('), source.indexOf('  function renderMolstarStoryControls('));
  const count = source.slice(source.indexOf('  function nativeTrajectoryFrameCount('), source.indexOf('  function nativeTrajectoryModelTransform('));
  const fps = source.match(/  const DEFAULT_TRAJECTORY_LOOP_FPS = \d+;/)[0];
  const { sync, done } = new Function('document', 'window', 'activeViewer', 'setNativeTrajectoryPoseDirect',
    `let molstarStoryStepQueue = Promise.resolve(); ${fps} ${count} ${scrub} ${setup}
     return { sync: syncStoryTrajectory, done: () => molstarStoryStepQueue };`)(
    document, window, { plugin }, async index => {
      frames.push(index);
      onFrame?.();
      model.transform.params.modelIndex = index;
    },
  );
  const story = { current: { id: 'motion' }, isPlaying: false };
  sync(root, story);
  let slider = root.querySelector('input[type=range]');
  assert.equal(slider.value, '3');
  let loop = root.querySelector('[data-buret-story-trajectory-loop]');
  assert.equal(loop.textContent, 'Loop');
  let smooth = root.querySelector('.buret-trajectory-smooth-button');
  assert.equal(smooth.textContent, 'Smooth');
  const speed = root.querySelector('input[type=number]');
  assert.equal(speed.value, '30');
  await done();
  assert.equal(smooth.getAttribute('aria-pressed'), 'true');
  assert.equal(slider.value, '4');
  smooth.click();
  await done();
  assert.equal(smooth.getAttribute('aria-pressed'), 'false');
  assert.equal(slider.value, '3');
  for (const [input, expected] of [['0', '0.1'], ['65', '60'], ['', '60'], ['7.5', '7.5']]) {
    speed.value = input;
    speed.dispatchEvent(new window.Event('change'));
    assert.equal(speed.value, expected);
  }
  speed.value = '5';
  speed.dispatchEvent(new window.Event('change'));
  sync(root, { current: { id: 'still' } });
  sync(root, story);
  await done();
  assert.equal(root.querySelector('input[type=number]').value, '5');
  slider = root.querySelector('input[type=range]');
  loop = root.querySelector('[data-buret-story-trajectory-loop]');
  smooth = root.querySelector('.buret-trajectory-smooth-button');
  assert.equal(smooth.getAttribute('aria-pressed'), 'false');
  loop.click();
  assert.equal(loop.textContent, 'Stop');
  await done();
  loop.click();
  assert.equal(loop.textContent, 'Loop');
  assert.equal(slider.value, '4');
  for (const value of ['3', '1']) {
    slider.value = value;
    slider.dispatchEvent(new window.Event('input'));
  }
  await done();
  assert.deepEqual(frames, [3, 0]);
  smooth.click();
  assert.equal(smooth.disabled, true);
  assert.equal(slider.disabled, true);
  assert.equal(loop.disabled, false);
  await done();
  assert.equal(smooth.disabled, false);
  assert.equal(slider.disabled, false);
  assert.equal(loop.disabled, false);
  assert.equal(smooth.getAttribute('aria-pressed'), 'true');
  const smoothedTraj = cells.get('frames').obj.data;
  assert.equal(smoothedTraj.frameCount, 6);
  const sm0 = smoothedTraj.getFrameAtIndex(0);
  const sm1 = smoothedTraj.getFrameAtIndex(1);
  assert.ok(sm0.customProperties instanceof MockCustomProperties);
  assert.ok(sm1.customProperties instanceof MockCustomProperties);
  assert.notEqual(sm0.customProperties, origFrames[0].customProperties);
  assert.notEqual(sm0.customProperties, sm1.customProperties);
  sm0.customProperties.dispose();
  assert.equal(origFrames[0].customProperties.disposed, false);
  assert.equal(sm1.customProperties.disposed, false);
  assert.equal('__Center__' in sm0._dynamicPropertyData, false);
  assert.equal('__UnwrappedConformation__' in sm0._dynamicPropertyData, false);
  assert.equal('__PeriodicBox__' in sm0._dynamicPropertyData, false);
  assert.equal(sm0._dynamicPropertyData.model_symmetry, sharedSymmetry);
  assert.equal(sm0._dynamicPropertyData.index_pair_bonds, sharedBonds);
  assert.deepEqual(sm1._dynamicPropertyData.__TrajectoryInfo__, { index: 1, size: 6 });
  assert.equal(slider.max, '6');
  assert.equal(stateUpdates, 3);
  manager.state.current = 'still';
  cells.delete('frames');
  sync(root, { current: { id: 'still' } });
  const reloadedTrajectory = { ...origTrajectory };
  cells.set('frames', { obj: { data: reloadedTrajectory } });
  manager.state.current = 'motion';
  sync(root, story);
  await done();
  smooth = root.querySelector('.buret-trajectory-smooth-button');
  slider = root.querySelector('input[type=range]');
  loop = root.querySelector('[data-buret-story-trajectory-loop]');
  assert.equal(smooth.getAttribute('aria-pressed'), 'true');
  assert.equal(slider.max, '6');
  assert.equal(loop.textContent, 'Loop');
  assert.notEqual(cells.get('frames').obj.data, smoothedTraj);
  smooth.click();
  await done();
  assert.equal(smooth.getAttribute('aria-pressed'), 'false');
  assert.equal(cells.get('frames').obj.data, reloadedTrajectory);
  assert.equal(slider.max, '4');
  assert.equal(stateUpdates, 5);
  const trajObjBeforeError = cells.get('frames').obj;
  failCommit = true;
  smooth.click();
  await done();
  failCommit = false;
  assert.equal(cells.get('frames').obj, trajObjBeforeError);
  assert.equal(root.querySelector('.buret-story-trajectory').frameCount, 4);
  assert.equal(smooth.getAttribute('aria-pressed'), 'false');
  assert.equal(slider.max, '4');
  assert.equal(smooth.disabled, false);
  assert.equal(slider.disabled, false);
  assert.equal(loop.disabled, false);
  loop.click();
  await done();
  assert.equal(slider.value, '2');
  smooth.click();
  await done();
  await done();
  assert.deepEqual([smooth.getAttribute('aria-pressed'), loop.textContent, slider.value], ['true', 'Stop', '4']);
  smooth.click();
  await done();
  await done();
  assert.deepEqual([smooth.getAttribute('aria-pressed'), loop.textContent, slider.value], ['false', 'Stop', '4']);
  smooth.click();
  loop.click();
  await done();
  assert.equal(loop.textContent, 'Loop');
  loop.click();
  manager.state.current = 'still';
  cells.clear();
  sync(root, { current: { id: 'still' } });
  await done();
  assert.equal(root.querySelector('input[type=range]'), null);
  assert.deepEqual(frames, [3, 0, 1, 3, 3]);
  const atoms = readFileSync(new URL('../samples/mini.pdb', import.meta.url), 'utf8')
    .split('\n').filter(line => line.startsWith('ATOM')).join('\n');
  new Function('window', readFileSync(new URL('../PreviewExtension/Web/trajectory-smoothing.js', import.meta.url), 'utf8'))(window);
  manager.state.current = 'motion';
  cells.set('model', model);
  for (const compatible of [false, true]) {
    const next = compatible ? atoms.replace('-1.204', '-1.100') : atoms.replace(' CB ', ' CG ');
    const parsed = await parsePDB(`MODEL        1\n${atoms}\nENDMDL\nMODEL        2\n${next}\nENDMDL\nEND\n`).run();
    const trajectory = await trajectoryFromPDB(parsed.result).run();
    assert.deepEqual(trajectory.frames.map(frame => frame.atomicConformation.x.length), [9, 9]);
    entries.motion.snapshot = {};
    cells.set('frames', { obj: { data: trajectory } });
    sync(root, story);
    await done();
    smooth = root.querySelector('.buret-trajectory-smooth-button');
    assert.equal(smooth.disabled, !compatible);
    assert.equal(smooth.getAttribute('aria-pressed'), String(compatible));
    assert.equal(cells.get('frames').obj.data === trajectory, !compatible);
    slider = root.querySelector('input[type=range]');
    loop = root.querySelector('[data-buret-story-trajectory-loop]');
    const nextIndex = Number(slider.value) % Number(slider.max);
    onFrame = () => loop.click();
    loop.click();
    await done();
    onFrame = undefined;
    assert.equal(loop.textContent, 'Loop');
    assert.equal(model.transform.params.modelIndex, nextIndex);
    assert.equal(slider.value, String(nextIndex + 1));
    assert.equal(root.querySelector('.buret-story-trajectory-count').textContent, `${nextIndex + 1}/${slider.max}`);
  }
  let reads = 0;
  entries.motion.snapshot = {};
  cells.set('frames', { obj: { data: {
    frameCount: 50000, representative: origFrames[0], getFrameAtIndex() { reads++; },
  } } });
  sync(root, story);
  await done();
  assert.equal(reads, 0, 'Opening a streamed trajectory cannot decode the entire file');
  await window.happyDOM.close();
}

{
  const position = source.slice(source.indexOf('  function positionMolstarStoryDetails('), source.indexOf('  function showMolstarStoryDetails('));
  const viewport = { innerWidth: 500, innerHeight: 760 };
  const place = new Function('window', `${position}; return positionMolstarStoryDetails;`)(viewport);
  const menu = { getBoundingClientRect: () => ({ top: 100, bottom: 200, left: 16, right: 250 }) };
  const anchor = { ...menu, closest: () => menu };
  const card = { style: {}, getBoundingClientRect: () => ({ height: 220 }) };
  place(card, anchor);
  assert.ok(parseFloat(card.style.top) > 200);
  assert.ok(parseFloat(card.style.left) + parseFloat(card.style.width) <= viewport.innerWidth);
  viewport.innerWidth = 1220;
  place(card, anchor);
  assert.ok(parseFloat(card.style.left) > 250);
  assert.equal(card.style.maxHeight, '');
}

{
  const expanded = new Set();
  const reconcile = new Function('sceneTreeExpandedRefs', 'sceneTreeKnownRefs',
    `let sceneTreeMenuRef = '', sceneTreeSelectedRef = '';
    ${source.slice(source.indexOf('  function reconcileSceneTreeExpansion('), source.indexOf('  function sceneTreeActionButton('))}
    return reconcileSceneTreeExpansion;`)(expanded, new Set());
  const node = (ref, children = [], typeClass = 'Object') => ({ ref, children, typeClass });
  const component = node('ligand');
  const tree = [node('file', [node('model', [component])]), node('labels', [node('text', [], 'Representation3D')])];
  reconcile(tree);
  component.children.push(node('sticks', [], 'Representation3D'));
  reconcile(tree);
  assert.deepEqual([...expanded], ['file', 'model']);
  expanded.add('ligand');
  expanded.delete('model');
  reconcile(tree);
  assert.deepEqual([...expanded], ['file', 'ligand']);
  reconcile([]);
  reconcile(tree);
  assert.deepEqual([...expanded], ['file', 'model']);
}

{
  const syncIgnoreLight = new Function(
    `${source.slice(source.indexOf('  async function syncMolstarIgnoreLight('), source.indexOf('  async function applyMolstarNonIllustrativePostprocessing('))}
    return syncMolstarIgnoreLight;`)();
  const updates = [];
  const cells = new Map([
    ['mesh', { transform: { transformer: { id: 'mvs.shape-representation-3d' }, params: {} }, obj: { data: { repr: { props: { ignoreLight: false } }, sourceData: { params: { ignoreLight: {} } } } } }],
    ['label', { transform: { transformer: { id: 'mvs.shape-representation-3d' }, params: {} }, obj: { data: { repr: { props: { fontFamily: 'sans' } }, sourceData: { params: { fontFamily: {} } } } } }],
  ]);
  let committed = 0;
  const plugin = {
    managers: { structure: { hierarchy: { current: { structures: [] } } } },
    state: {
      data: {
        cells,
        build: () => ({
          to: cell => ({ update: fn => updates.push([cell, fn(cell.transform.params)]) }),
          commit: async () => { committed++; },
        }),
      },
    },
  };
  await syncIgnoreLight(plugin, true);
  assert.equal(committed, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0][0], cells.get('mesh'));
  assert.deepEqual(updates[0][1], { ignoreLight: true });
}

{
  const { Window } = await import('happy-dom');
  const window = new Window();
  const document = window.document;
  try {
    const renderSource = source.slice(
      source.indexOf('  function renderMolstarStoryControls()'),
      source.indexOf('  function disposeDockingPoseControls()'),
    );
    let detailsHidden = 0;
    const steps = [];
    const canvas = document.createElement('canvas');
    canvas.tabIndex = 0;
    document.body.append(canvas);
    const entries = [
      { id: 'step-1', index: 0, name: '1 · Intro', current: true },
      { id: 'step-2', index: 1, name: 'Pocket', current: false },
    ];
    const scope = {
      window,
      document,
      molstarStoryState: () => ({ available: true, isPlaying: false }),
      molstarStoryControlEntries: () => entries,
      updateMolstarStoryControls: () => false,
      hideMolstarStoryDetails: () => { detailsHidden += 1; },
      activeMolstarPrepared: null,
      sceneTreeIconElement: () => document.createElement('span'),
      APP_ICON_DATA: { Menu: {}, ChevronRight: {}, ChevronDown: {}, InfoCircle: {}, Check: {} },
      installHoverNameMarquee() {},
      activeConfig: {},
      resolveViewerTheme: () => 'light',
      setSceneTreeOpen() {},
      createMarqueeRowName: (_btn, text) => {
        const span = document.createElement('span');
        span.textContent = text;
        return span;
      },
      storyStepListLabel: new Function(source.slice(source.indexOf('  function storyStepListLabel('), source.indexOf('  function updateMolstarStoryControls(')) + '; return storyStepListLabel;')(),
      scheduleMolstarStoryDetails() {},
      scheduleMolstarStoryDetailsHide() {},
      viewportPlugin: () => ({ canvas3dContext: { canvas } }),
      controlMolstarStory: async action => { steps.push(action.operation); },
      reportMolstarStoryToHost: () => Promise.resolve(),
      repositionDockingPoseControlsForLayout() {},
      styleDockingPoseSurface() {},
      restoreDockingPoseControlsPosition() {},
      initDockingPoseControlsDrag: () => () => {},
    };
    const render = new Function(
      ...Object.keys(scope),
      `let molstarStoryDetailsTimer = 0; ${renderSource}; return renderMolstarStoryControls;`,
    )(...Object.values(scope));
    render();
    const root = document.querySelector('.buret-molstar-story');
    const trigger = root.querySelector('.buret-docking-pose-current');
    const firstOption = root.querySelector('.buret-docking-pose-file');
    assert.equal(trigger.querySelector('.buret-docking-pose-current-text').textContent, 'Intro');
    assert.equal(scope.storyStepListLabel('1.5 Å', 0), '1.5 Å');
    assert.equal(scope.storyStepListLabel('2 · Intro', 0), '2 · Intro');
    const press = (target, key, options = {}) => {
      const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    assert.equal(press(document.body, 'ArrowRight'), true);
    assert.equal(press(canvas, 'ArrowLeft'), true);
    assert.equal(press(canvas, 'ArrowLeft', { repeat: true }), true);
    for (const modifier of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey', 'isComposing']) {
      assert.equal(press(canvas, 'ArrowRight', { [modifier]: true }), false, modifier);
    }
    document.documentElement.classList.add('buret-annotating');
    assert.equal(press(canvas, 'ArrowRight'), false);
    document.documentElement.classList.remove('buret-annotating');
    const row = document.createElement('div');
    row.className = 'buret-story-trajectory';
    row.innerHTML = '<input type="range"><input type="number"><button data-buret-story-trajectory-loop>Loop</button>';
    let toggles = 0;
    row.lastElementChild.onclick = () => { toggles++; };
    assert.equal(press(canvas, ' '), false);
    root.append(row);
    for (const field of row.children) {
      assert.equal(press(field, 'ArrowLeft'), false);
      assert.equal(press(field, ' '), false);
    }
    assert.equal(press(canvas, ' '), true);
    assert.equal(press(canvas, ' ', { repeat: true }), true);
    assert.equal(press(document.body, ' ', { ctrlKey: true }), false);
    assert.equal(press(document.body, ' '), true);
    assert.equal(press(trigger, ' '), false);
    document.documentElement.classList.add('buret-annotating');
    assert.equal(press(canvas, ' '), false);
    document.documentElement.classList.remove('buret-annotating');
    assert.equal(toggles, 2);
    row.remove();
    const poses = document.createElement('div');
    poses.className = 'buret-docking-poses';
    poses.innerHTML = '<button>Next pose</button>';
    document.body.append(poses);
    assert.equal(press(poses.firstChild, 'ArrowRight'), false);
    poses.classList.add('buret-docking-poses-files-open');
    assert.equal(press(canvas, 'ArrowRight'), false);
    poses.remove();
    trigger.click();
    assert.equal(press(trigger, 'ArrowRight'), false);
    assert.equal(root.classList.contains('buret-docking-poses-files-open'), true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    firstOption.focus();
    const escapeEvent = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    firstOption.dispatchEvent(escapeEvent);
    assert.equal(escapeEvent.defaultPrevented, true);
    assert.equal(root.classList.contains('buret-docking-poses-files-open'), false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, trigger);
    assert.equal(press(trigger, 'ArrowRight'), true);
    assert.equal(document.activeElement, trigger);
    assert.ok(detailsHidden >= 2);
    root.__buretStoryDragCleanup?.();
    assert.equal(press(canvas, 'ArrowRight'), false);
    assert.deepEqual(steps, ['next', 'previous', 'next']);
  } finally {
    await window.happyDOM.close();
  }
}

{
  const { PluginContext } = await import('@molstar/plugin');
  const { DefaultPluginSpec } = await import('@molstar/plugin/default-spec');
  const { ModifiersKeys } = await import('@molstar/core/util/input/input-observer');
  const { StructureElement } = await import('@molstar/model/model/structure');
  const { EmptyLoci } = await import('@molstar/model/model/loci');
  const calls = [];
  const install = new Function('controlMolstarStory', source.match(/  function installStoryClickBindings\(plugin\) \{[\s\S]*?\n  \}/)[0] + '; return installStoryClickBindings;')((action, interactive) => calls.push({ action, interactive }));
  const plugin = new PluginContext(DefaultPluginSpec());
  try {
    await plugin.init();
    const raw = await plugin.builders.data.rawData({ data: readFileSync(new URL('../samples/mini.pdb', import.meta.url), 'utf8') });
    const trajectory = await plugin.builders.structure.parseTrajectory(raw, 'pdb');
    const model = await plugin.builders.structure.createModel(trajectory);
    const result = await plugin.builders.structure.createStructure(model);
    const loci = StructureElement.Loci.all(result.obj.data);
    plugin.canvas3d = { mark() {}, dispose() {} };
    plugin.managers.camera.focusLoci = () => calls.push('camera');
    plugin.managers.camera.reset = () => calls.push('reset');
    plugin.managers.structure.focus.setFromLoci = () => calls.push('environment');
    plugin.managers.markdownExtensions.tryExecute = (event, commands) => calls.push(commands[event]);
    const click = (props = {}, modifiers = {}, pick = loci) => plugin.behaviors.interaction.click.next({
      current: { loci: pick, repr: { props } }, button: 1, modifiers: ModifiersKeys.create(modifiers),
    });
    const teardown = install(plugin);
    click();
    click({}, {}, EmptyLoci);
    assert.deepEqual(calls, [], 'Reading a Story must not fly the camera or create a focus environment');
    click({ snapshotKey: 'next' });
    click({ markdownCommands: { click: 'action' } });
    assert.deepEqual(calls, [{ action: { operation: 'goto', key: 'next' }, interactive: true }, 'action']);
    plugin.selectionMode = true;
    click({ snapshotKey: 'next' });
    assert.ok(plugin.managers.structure.selection.stats.elementCount > 0);
    click({}, {}, EmptyLoci);
    assert.equal(plugin.managers.structure.selection.stats.elementCount, 0);
    assert.deepEqual(calls, [{ action: { operation: 'goto', key: 'next' }, interactive: true }, 'action']);
    plugin.selectionMode = false;
    click({}, { control: true }, EmptyLoci);
    assert.ok(calls.includes('reset'), 'Control-click still requests an explicit reset');
    calls.length = 0;
    teardown();
    click();
    assert.deepEqual(calls.sort(), ['camera', 'environment'], 'Ordinary viewer bindings are restored');
    calls.length = 0;
    click({}, {}, EmptyLoci);
    assert.ok(calls.includes('reset'), 'An empty click resets the camera again after Story teardown');
    console.log('Story clicks keep the camera and environment stable, links and explicit selection still work');
  } finally {
    plugin.dispose();
  }
}
