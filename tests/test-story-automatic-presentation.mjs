import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installAutomaticStoryPresentation } from '../scripts/molstar-story-presentation.mjs';

function setup() {
  const calls = [];
  const snapshot = { id: 'step', data: { tree: { transforms: [
    { ref: 'root', transformer: 'root' },
    { ref: 'structure', parent: 'root', transformer: 'structure' },
    { ref: 'representation', parent: 'structure', transformer: 'ms-plugin.structure-representation-3d' },
    { ref: 'overpaint', parent: 'representation', transformer: 'overpaint' },
  ] } }, camera: { current: { target: [1, 2, 3] } }, canvas3d: { props: { old: true } } };
  const settings = { preset: 'automatic', appearance: 'illustrative' };
  const built = { tree: { transforms: [{ ref: 'standard-auto' }] } };
  const plugin = {
    state: { async setSnapshot(value) { calls.push(['snapshot', value]); }, data: { getSnapshot: () => built } },
    managers: { snapshot: { state: { entries: [{ snapshot }] } } },
    canvas3d: { pause: () => calls.push(['pause']), resume: () => calls.push(['resume']), requestDraw: () => calls.push(['draw']) },
  };
  const presentation = {
    settings: () => settings,
    appearance: async value => calls.push(['appearance', value]),
    automatic: async () => calls.push(['auto']),
    resolveCamera: value => { calls.push(['resolve', value]); return { resolved: value }; },
    camera: async value => calls.push(['camera', value]),
  };
  const original = plugin.state.setSnapshot;
  const dispose = installAutomaticStoryPresentation(plugin, presentation);
  return { plugin, snapshot, calls, presentation, settings, built, dispose, original };
}

test('first frame uses actual Auto, preserves source, and builds no discarded geometry', async () => {
  const x = setup();
  const before = structuredClone(x.snapshot);
  await x.plugin.state.setSnapshot(x.snapshot);
  assert.deepEqual(x.calls.map(c => c[0]), ['pause', 'snapshot', 'resolve', 'appearance', 'auto', 'camera', 'resume', 'draw']);
  assert.deepEqual(x.calls.find(c => c[0] === 'camera')[1], { resolved: x.snapshot.camera });
  const loaded = x.calls[1][1];
  assert.deepEqual(loaded.data.tree.transforms.map(t => t.ref), ['root', 'structure']);
  assert.equal(loaded.canvas3d, undefined);
  assert.equal(loaded.camera, undefined);
  assert.deepEqual(x.snapshot, before);
  x.calls.length = 0;
  await x.plugin.state.setSnapshot(x.snapshot);
  assert.equal(x.calls.some(c => c[0] === 'auto' || c[0] === 'resolve'), false);
  assert.equal(x.calls.find(c => c[0] === 'snapshot')[1].data, x.built);
  // Auto already removed the components; reuse the camera resolved before it.
  assert.deepEqual(x.calls.find(c => c[0] === 'camera')[1], { resolved: x.snapshot.camera });
});

test('appearance change invalidates cache; non-Story and explicit presets are untouched', async () => {
  const x = setup();
  await x.plugin.state.setSnapshot(x.snapshot);
  x.settings.appearance = 'default';
  await x.plugin.state.setSnapshot(x.snapshot);
  assert.equal(x.calls.filter(c => c[0] === 'auto').length, 2);
  x.calls.length = 0;
  x.settings.preset = 'ball-and-stick';
  await x.plugin.state.setSnapshot(x.snapshot);
  await x.plugin.state.setSnapshot({ id: 'not-a-story' });
  assert.deepEqual(x.calls, [['snapshot', x.snapshot], ['snapshot', { id: 'not-a-story' }]]);
  x.dispose();
  assert.equal(x.plugin.state.setSnapshot, x.original);
});

test('failed preset resumes drawing and does not poison later steps', async () => {
  const x = setup();
  x.presentation.automatic = async () => { throw new Error('preset failed'); };
  await assert.rejects(x.plugin.state.setSnapshot(x.snapshot), /preset failed/);
  assert.deepEqual(x.calls.slice(-2), [['resume'], ['draw']]);
  x.presentation.automatic = async () => {};
  await x.plugin.state.setSnapshot(x.snapshot);
});

test('animated story frames preserve Illustrative ignoreLight without mutating source', async () => {
  const x = setup();
  const animated = {
    id: 'animated-step',
    data: { tree: { transforms: [
      { ref: 'mesh-builder', transformer: 'mvs.mvs-build-primitive-shape', params: { kind: 'mesh' } },
      { ref: 'lines-builder', transformer: 'mvs.mvs-build-primitive-shape', params: { kind: 'lines' } },
      { ref: 'label-builder', transformer: 'mvs.mvs-build-primitive-shape', params: { kind: 'labels' } },
      { ref: 'repr', transformer: 'ms-plugin.structure-representation-3d', params: { type: { name: 'cartoon', params: { alpha: 1 } } } },
      { ref: 'mesh-shape', parent: 'mesh-builder', transformer: 'mvs.shape-representation-3d' },
      { ref: 'lines-shape', parent: 'lines-builder', transformer: 'mvs.shape-representation-3d' },
      { ref: 'label-shape', parent: 'label-builder', transformer: 'mvs.shape-representation-3d' },
    ] } },
    transition: { autoplay: true, frames: [{ durationInMs: 50, data: { tree: { transforms: [
      { ref: 'mesh-builder', transformer: 'mvs.mvs-build-primitive-shape', params: { kind: 'mesh' } },
      { ref: 'repr', transformer: 'ms-plugin.structure-representation-3d', params: { type: { name: 'cartoon', params: { alpha: 1 } } } },
      { ref: 'mesh-shape', parent: 'mesh-builder', transformer: 'mvs.shape-representation-3d' },
    ] } } }] },
  };
  x.plugin.managers.snapshot.state.entries.push({ snapshot: animated });
  const before = structuredClone(animated);
  await x.plugin.state.setSnapshot(animated);
  const applied = x.calls.find(c => c[0] === 'snapshot')[1];
  assert.equal(applied.data.tree.transforms.find(t => t.ref === 'repr').params.type.params.ignoreLight, true);
  assert.equal(applied.data.tree.transforms.find(t => t.ref === 'mesh-shape').params.ignoreLight, true);
  assert.equal(applied.data.tree.transforms.find(t => t.ref === 'lines-shape').params.ignoreLight, true);
  assert.equal(applied.data.tree.transforms.find(t => t.ref === 'label-shape').params, undefined);
  assert.equal(applied.transition.frames[0].data.tree.transforms.find(t => t.ref === 'repr').params.type.params.ignoreLight, true);
  assert.equal(applied.transition.frames[0].data.tree.transforms.find(t => t.ref === 'mesh-shape').params.ignoreLight, true);
  assert.deepEqual(animated, before);
  x.calls.length = 0;
  x.settings.appearance = 'default';
  await x.plugin.state.setSnapshot(animated);
  assert.equal(x.calls.find(c => c[0] === 'snapshot')[1], animated);
});

test('Automatic reduces default MVS sticks while keeping explicit sizes and colors', async () => {
  const x = setup();
  const repr = x.snapshot.data.tree.transforms[2];
  repr.params = {
    type: { name: 'ball-and-stick', params: { sizeFactor: 0.5, sizeAspectRatio: 0.5 } },
    colorTheme: { name: 'uniform', params: { value: 0x72c4ff } },
    sizeTheme: { name: 'uniform', params: { value: 1 } },
  };
  const custom = structuredClone(repr);
  custom.params.sizeTheme.params.value = 0.6;
  x.snapshot.data.tree.transforms.push(custom);
  await x.plugin.state.setSnapshot(x.snapshot);
  const loaded = x.calls.find(c => c[0] === 'snapshot')[1].data.tree.transforms;
  assert.ok(loaded[2].params.type.params.sizeFactor < repr.params.type.params.sizeFactor);
  assert.equal(loaded.at(-1).params.type.params.sizeFactor, 0.5);
  assert.deepEqual(loaded[2].params.colorTheme, repr.params.colorTheme);
});

test('Illustrative overview keeps thin MVS bonds readable without enlarging atoms or changing the element palette', async () => {
  const x = setup();
  const repr = x.snapshot.data.tree.transforms[2];
  repr.params = {
    type: { name: 'ball-and-stick', params: { sizeFactor: 0.5, sizeAspectRatio: 0.5 } },
    colorTheme: { name: 'mvs-multilayer', params: { layers: [{ color: 0x06b6d4 }, { color: 0xdc2626 }] } },
    sizeTheme: { name: 'uniform', params: { value: 0.38 } },
  };
  async function apply(radius, appearance = 'illustrative', bondRatio = 0.5) {
    const snapshot = structuredClone(x.snapshot);
    snapshot.camera.current.radius = radius;
    snapshot.data.tree.transforms[2].params.type.params.sizeAspectRatio = bondRatio;
    const before = structuredClone(snapshot);
    x.plugin.managers.snapshot.state.entries = [{ snapshot }];
    x.settings.appearance = appearance;
    x.calls.length = 0;
    await x.plugin.state.setSnapshot(snapshot);
    assert.deepEqual(snapshot, before);
    return x.calls.find(c => c[0] === 'snapshot')[1].data.tree.transforms[2].params;
  }
  const overview = await apply(31);
  const ratio = overview.type.params.sizeAspectRatio;
  assert.ok(ratio > 0.5 && ratio <= 2 / 3);
  assert.deepEqual(overview, { ...repr.params, type: {
    name: 'ball-and-stick', params: { sizeFactor: 0.5, sizeAspectRatio: ratio, ignoreLight: true },
  } });
  assert.equal((await apply(16)).type.params.sizeAspectRatio, 0.5);
  assert.equal((await apply(31, 'illustrative', 0.4)).type.params.sizeAspectRatio, 0.4);
  assert.deepEqual(await apply(31, 'default'), repr.params);
});

test('Automatic keeps Illustrative ignoreLight on primitive shapes even when structure has no authored color', async () => {
  const x = setup();
  x.snapshot.data.tree.transforms.push(
    { ref: 'mesh-builder', transformer: 'mvs.mvs-build-primitive-shape', params: { kind: 'mesh' } },
    { ref: 'mesh-shape', parent: 'mesh-builder', transformer: 'mvs.shape-representation-3d' },
    { ref: 'lines-builder', transformer: 'mvs.mvs-build-primitive-shape', params: { kind: 'lines' } },
    { ref: 'lines-shape', parent: 'lines-builder', transformer: 'mvs.shape-representation-3d' },
    { ref: 'label-builder', transformer: 'mvs.mvs-build-primitive-shape', params: { kind: 'labels' } },
    { ref: 'label-shape', parent: 'label-builder', transformer: 'mvs.shape-representation-3d' },
  );
  await x.plugin.state.setSnapshot(x.snapshot);
  const loaded = x.calls.find(c => c[0] === 'snapshot')[1].data.tree.transforms;
  assert.equal(loaded.find(t => t.ref === 'mesh-shape').params.ignoreLight, true);
  assert.equal(loaded.find(t => t.ref === 'lines-shape').params.ignoreLight, true);
  assert.equal(loaded.find(t => t.ref === 'label-shape').params, undefined);
});

test('Auto widens only thin callout leaders ending at a label and preserves the source', async () => {
  const x = setup();
  const callout = (end, radius) => ({
    transformer: 'mvs.mvs-inline-primitive-data',
    params: { node: { params: { label_background_color: 'red' }, children: [
      { params: { kind: 'label', position: [1, 2, 3], label_size: 2.5 } },
      { params: { kind: 'tube', start: [0, 0, 0], end, radius } },
    ] } },
  });
  x.snapshot.data.tree.transforms.push(callout([1, 2, 3], 0.16), callout([1, 2, 0], 0.16), callout([1, 2, 3], 0.4));
  const before = structuredClone(x.snapshot);
  await x.plugin.state.setSnapshot(x.snapshot);
  const loaded = x.calls.find(c => c[0] === 'snapshot')[1].data.tree.transforms;
  assert.deepEqual(loaded.slice(-3).map(t => t.params.node.children[1].params.radius), [2.5 * 0.085, 0.16, 0.4]);
  assert.deepEqual(x.snapshot, before);
});

test('manual camera follows a shared reference across ligands and returns, while scenes remain independent', async () => {
  const x = setup();
  x.dispose();
  const drag = new EventTarget();
  const camera = { position: [0, 9, 10], target: [2, 4, 3], radius: 22 };
  const canvas = x.plugin.canvas3d;
  canvas.camera = {
    getSnapshot: () => structuredClone(camera),
    transition: { complete: () => x.calls.push(['settle']) },
  };
  canvas.props = { camera: { manualReset: false } };
  canvas.setProps = props => { canvas.props = props; };
  canvas.commit = () => x.calls.push(['commit', canvas.props.camera.manualReset]);
  x.plugin.canvas3d.input = { drag: { subscribe(fn) {
    drag.addEventListener('move', fn);
    return { unsubscribe: () => drag.removeEventListener('move', fn) };
  } } };
  const dispose = installAutomaticStoryPresentation(x.plugin, x.presentation);
  const entries = x.plugin.managers.snapshot.state.entries;
  entries.length = 0;
  const create = (url, ligand, x, modelIndex = 0) => {
    const transforms = [
      { ref: 'src', transformer: 'ms-plugin.download', params: { url }, version: url },
      { ref: 'model', parent: 'src', transformer: 'ms-plugin.model-from-trajectory', params: { modelIndex }, version: String(modelIndex) },
      { ref: 'structure', parent: 'model', transformer: 'ms-plugin.structure-from-model', version: 'model' },
      { ref: 'lig', transformer: 'ms-plugin.download', params: { url: ligand }, version: ligand },
    ];
    const snapshot = { id: String(x), camera: { current: { target: [x, 0, 0] } }, data: { tree: { transforms } } };
    entries.push({ snapshot });
    return snapshot;
  };
  const a = create('a/model.cif', 'lig1', 0);
  const b = create('a/model.cif', 'lig1', 1);
  const c = create('a/model.cif', 'lig2', 2);
  const d = create('b/model.cif', 'lig1', 3);
  const show = async snapshot => {
    x.calls.length = 0;
    await x.plugin.state.setSnapshot(snapshot);
    return x.calls.find(c => c[0] === 'camera')?.[1];
  };
  await show(a);
  assert.deepEqual(await show(b), { resolved: b.camera });
  assert.ok(!x.calls.some(c => c[0] === 'snapshot'));
  drag.dispatchEvent(new Event('move'));
  assert.deepEqual((await show(c)).current, camera);
  assert.deepEqual(x.calls.slice(-4), [['commit', true], ['settle'], ['resume'], ['draw']]);
  assert.equal(canvas.props.camera.manualReset, false);
  assert.ok(x.calls.some(c => c[0] === 'snapshot'));
  assert.deepEqual(await show(d), { resolved: d.camera });
  assert.deepEqual((await show(a)).current, camera);
  camera.position = [1, 2, 3];
  drag.dispatchEvent(new Event('move'));
  assert.equal(await show(b), undefined);
  assert.deepEqual((await show(c)).current, camera);
  const e = create('a/model.cif', 'lig2', 4, 1);
  assert.deepEqual(await show(e), { resolved: e.camera });
  assert.deepEqual((await show(c)).current, camera);
  dispose.resetView();
  assert.deepEqual(await show(a), { resolved: a.camera });
  drag.dispatchEvent(new Event('move'));
  entries.shift();
  assert.deepEqual(await show(b), { resolved: b.camera });
  dispose();
});

test('manual navigation cuts directly to a cached view and autoplay restores its transition', async () => {
  const { plugin, snapshot, calls } = setup();
  snapshot.camera.transitionStyle = 'animate';
  snapshot.camera.transitionDurationInMs = 180;
  await plugin.state.setSnapshot(snapshot);
  snapshot.camera.transitionStyle = 'instant';
  snapshot.camera.transitionDurationInMs = 0;
  await plugin.state.setSnapshot(snapshot);
  snapshot.camera.transitionStyle = 'animate';
  snapshot.camera.transitionDurationInMs = 180;
  await plugin.state.setSnapshot(snapshot);
  assert.deepEqual(calls.filter(([name]) => name === 'camera').map(([, value]) =>
    [value.transitionStyle, value.transitionDurationInMs]), [['animate', 180], ['instant', 0], ['animate', 180]]);
});

test('dispose during an in-flight snapshot switch resumes canvas without running follow-up steps', async () => {
  let releaseSnapshot;
  const calls = [];
  const snapshot = { id: 'step', data: { tree: { transforms: [{ ref: 'root', transformer: 'root' }] } }, camera: { current: { target: [0, 0, 0] } } };
  const plugin = {
    state: {
      setSnapshot: () => new Promise(resolve => { releaseSnapshot = resolve; }),
      data: { getSnapshot: () => ({ tree: { transforms: [] } }) },
    },
    managers: { snapshot: { state: { entries: [{ snapshot }] } } },
    canvas3d: {
      pause: () => calls.push('pause'),
      resume: () => calls.push('resume'),
      requestDraw: () => calls.push('draw'),
    },
  };
  const presentation = {
    settings: () => ({ preset: 'automatic', appearance: 'illustrative' }),
    appearance: async () => calls.push('appearance'),
    automatic: async () => calls.push('auto'),
    resolveCamera: value => value,
    camera: async () => calls.push('camera'),
  };
  const dispose = installAutomaticStoryPresentation(plugin, presentation);
  const pending = plugin.state.setSnapshot(snapshot);
  await Promise.resolve();
  dispose();
  releaseSnapshot();
  await pending;
  assert.deepEqual(calls, ['pause', 'resume', 'draw']);
});
