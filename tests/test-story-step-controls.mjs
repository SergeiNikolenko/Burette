import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
const controls = source.slice(source.indexOf('  function controlMolstarStory(action)'), source.indexOf('  // Mol* keeps the author'));
const applied = [];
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
  molstarStoryState: () => ({ available: true }),
  molstarStoryResult: () => ({ current: manager.state.current }),
  agentActionFailure: (_command, code) => ({ error: code }),
  configuredMolstarStyle: () => 'default', configuredMolstarAppearance: () => 'illustrative',
  molstarStoryPresentationRequiresRebuild: () => false,
  applyMolstarStoryStyleToSnapshots() {}, setMolstarStoryTransition() {}, syncMolstarStoryUi() {},
  MOLSTAR_STORY_TRANSITION_MS: 180,
};
const control = new Function(...Object.keys(context), `let molstarStoryStepQueue = Promise.resolve(); let molstarStoryReportedAt = 0; ${controls}; return controlMolstarStory;`)(...Object.values(context));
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
console.log('Story controls: ordered steps, duplicate selection skipped, invalid selection preserves queue');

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
  const manager = { state: { current: 'motion', isPlaying: false } };
  const plugin = { managers: { snapshot: manager }, state: { data: { cells } } };
  const model = { transform: { ref: 'model', parent: 'frames', transformer: { id: 'ms-plugin.model-from-trajectory' }, params: { modelIndex: 2 } } };
  cells.set('model', model);
  cells.set('frames', { obj: { data: { frameCount: 4 } } });
  const frames = [];
  const scrub = source.slice(source.indexOf('  function installScrubNumberField('), source.indexOf('  function formatTrajectoryTimeNs('));
  const setup = source.slice(source.indexOf('  function storyTrajectoryModel('), source.indexOf('  function renderMolstarStoryControls('));
  const count = source.slice(source.indexOf('  function nativeTrajectoryFrameCount('), source.indexOf('  function nativeTrajectoryModelTransform('));
  const { sync, done } = new Function('document', 'window', 'activeViewer', 'setNativeTrajectoryPoseDirect',
    `let molstarStoryStepQueue = Promise.resolve(); ${count} ${scrub} ${setup}
     return { sync: syncStoryTrajectory, done: () => molstarStoryStepQueue };`)(
    document, window, { plugin }, async index => { frames.push(index); model.transform.params.modelIndex = index; },
  );
  const story = { current: { id: 'motion' }, isPlaying: false };
  sync(root, story);
  let slider = root.querySelector('input');
  assert.equal(slider.value, '3');
  const speed = root.querySelector('input[type=number]');
  for (const [input, expected] of [['0', '0.1'], ['65', '60'], ['', '60'], ['7.5', '7.5']]) {
    speed.value = input;
    speed.dispatchEvent(new window.Event('change'));
    assert.equal(speed.value, expected);
  }
  speed.value = '5';
  speed.dispatchEvent(new window.Event('change'));
  sync(root, { current: { id: 'still' } });
  sync(root, story);
  assert.equal(root.querySelector('input[type=number]').value, '5');
  slider = root.querySelector('input');
  root.querySelector('button').click();
  await done();
  root.querySelector('button').click();
  assert.equal(slider.value, '4');
  for (const value of ['3', '1']) {
    slider.value = value;
    slider.dispatchEvent(new window.Event('input'));
  }
  await done();
  assert.deepEqual(frames, [3, 0]);
  root.querySelector('button').click();
  manager.state.current = 'still';
  cells.clear();
  sync(root, { current: { id: 'still' } });
  await done();
  assert.equal(root.querySelector('input'), null);
  assert.deepEqual(frames, [3, 0]);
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
