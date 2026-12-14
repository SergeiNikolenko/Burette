import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Window } from 'happy-dom';
import { Subject } from 'rxjs';
import { PluginContext } from '@molstar/plugin';
import { DefaultPluginSpec } from '@molstar/plugin/default-spec';
import { PluginSpec } from '@molstar/plugin/spec';
import { TransformStructureConformation } from '@molstar/plugin/state/transforms/structure/hierarchy';
import { MolViewSpec } from '@molstar/mvs/behavior';
import { loadMVSData } from '@molstar/mvs/components/formats';
import { createMVSX } from '@molstar/mvs-builder/export';
import { pickStoryCallout } from '../scripts/molstar-story-callouts.mjs';
import { BuretteStory } from '../scripts/molstar-story-facade.js';
import { MarkerAction } from '@molstar/core/util/marker-action';
import { Camera } from '@molstar/graphics/canvas3d/camera';
import { Canvas3DParams } from '@molstar/graphics/canvas3d/canvas3d';
import { ParamDefinition as PD } from '@molstar/core/util/param-definition';
import { setCanvasModule } from '@molstar/graphics/geo/geometry/text/font-atlas';

// State integration only; actual label rasterization is checked in the browser.
setCanvasModule({ createCanvas: () => ({ getContext: () => ({
  measureText: () => ({ width: 12 }), clearRect() {}, fillText() {},
  getImageData: (_x, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
}) }) });

const dom = new Window();
globalThis.document = dom.document;
const spec = DefaultPluginSpec();
spec.behaviors.push(PluginSpec.Behavior(MolViewSpec));
const plugin = new PluginContext(spec);
try {
  await plugin.init();
  plugin.canvas3d = {
    camera: new Camera(), props: PD.getDefaultValues(Canvas3DParams),
    setProps(props) { Object.assign(this.props, props); },
    add() {}, remove() {}, update() {}, mark() {}, syncVisibility() {},
    pause() {}, resume() {}, requestDraw() {}, requestCameraReset() {}, dispose() {},
    precompile: async () => {},
  };
  let presets = 0;
  let preset = 'automatic';
  BuretteStory.install(plugin, {
    settings: () => ({ preset, appearance: 'illustrative' }),
    appearance: () => plugin.managers.structure.component.setOptions({
      ...plugin.managers.structure.component.state.options, ignoreLight: true,
    }),
    automatic: () => { presets++; return BuretteStory.automatic(plugin); },
    resolveCamera: camera => BuretteStory.resolveCamera(plugin, camera),
    camera: async () => {}, // No WebGL canvas: state/preset integration, not visual acceptance.
  });
  const file = process.argv[2] || new URL('../samples/mvs/docking_story.mvsx', import.meta.url);
  await loadMVSData(plugin, new Uint8Array(await readFile(file)), 'mvsx');
  const manager = plugin.managers.snapshot;
  assert.equal(manager.state.entries.size, 5);
  const inspect = () => {
    const cells = [...plugin.state.data.cells.values()];
    const environment = cells.find(c => c.transform.tags?.includes('burette-story-environment'));
    assert.ok(environment?.obj?.data?.elementCount > 0);
    // Six authored residues, not a second radius expansion around those residues.
    assert.equal(environment.obj.data.polymerResidueCount, 6);
    assert.ok(!cells.some(c => c.transform.tags?.includes('structure-focus-surr-repr')));
    assert.ok(!cells.some(c => c.params?.values?.type?.name === 'label'));
    const reprs = cells.filter(c => c.transform.transformer.id === 'ms-plugin.structure-representation-3d');
    assert.ok(reprs.length > 0);
    assert.ok(reprs.some(c => c.params?.values?.type?.name === 'interactions' && c.params?.values?.type?.params?.ignoreLight === true));
    assert.ok(reprs.filter(c => c.params.values.type.name !== 'label')
      .every(c => c.params.values.type.params.ignoreLight === true));
    assert.ok(cells.every(c => c.status !== 'error'));
    assert.equal(plugin.managers.structure.selection.stats.elementCount, 0);
  };
  inspect();
  const liveRepresentations = () => [...plugin.state.data.cells.values()].filter(c => c.obj?.data?.repr).map(c => c.obj.data.repr);
  const initial = liveRepresentations();
  assert.ok(initial.length);
  await manager.applyNext(1);
  assert.ok(initial.every((repr, i) => repr === liveRepresentations()[i]));
  inspect();
  await manager.applyNext(-1);
  inspect();
  assert.equal(presets, 1, 'returning to an already prepared step must reuse its Auto state');
  for (let step = 1; step < 5; step++) {
    await manager.applyNext(1);
    inspect();
  }
  assert.equal(presets, 4, 'five steps share four distinct molecular scenes');
  await manager.applyNext(-1);
  inspect();
  assert.equal(presets, 4, 'cached steps do not rebuild molecular geometry');
  console.log('Story real Auto + six exact residues + all five steps + cached return passed');

  const colors = [0x2366de, 0xd8383a, 0xe59512, 0x9745d9];
  const resources = await Promise.all(['1htb-a', '1htb-b', '1htb-a-rotated', '1htb-b-rotated'].map(async id => ({
    name: id + '.pdb',
    content: new Uint8Array(await readFile(new URL(`../samples/structures/proteins/superposition-demo/${id}.pdb`, import.meta.url))),
  })));
  const snapshots = [colors, colors.slice().reverse()].map((palette, step) => ({
    metadata: { key: 'overlay-' + step, title: 'Overlay ' + (step + 1), linger_duration_ms: 2000, transition_duration_ms: 0 },
    root: { kind: 'root', children: resources.map(({ name }, index) => {
      const color = '#' + palette[index].toString(16).padStart(6, '0');
      const children = [{ kind: 'color', params: { color } }];
      if (step === 1) children.push({ kind: 'opacity', params: { opacity: 0.65 } });
      const polymer = { kind: 'component', params: { selector: 'polymer' }, children: [
        { kind: 'representation', params: { type: 'cartoon' }, children },
      ] };
      const structure = { kind: 'structure', params: { type: 'model' }, children: [polymer] };
      const parse = { kind: 'parse', params: { format: 'pdb' }, children: [structure] };
      return { kind: 'download', params: { url: name }, children: [parse] };
    }) },
  }));
  const overlay = await createMVSX({ kind: 'multiple', metadata: { version: '1' }, snapshots }, resources);
  await loadMVSData(plugin, overlay, 'mvsx', { replaceExisting: true });
  for (const [step, delta] of [[0, 0], [1, 1], [0, -1]]) {
    if (delta) await manager.applyNext(delta);
    const cartoons = [...plugin.state.data.cells.values()].filter(c => c.params?.values?.type?.name === 'cartoon');
    assert.deepEqual(cartoons.map(c => {
      const { colorTheme, type } = c.params.values;
      return [colorTheme.name, colorTheme.params.value, type.params.alpha, type.params.ignoreLight];
    }), (step ? colors.slice().reverse() : colors).map(color => ['uniform', color, step ? 0.65 : 1, true]));
  }
  console.log('Four independent Story colors, opacity and cached return passed');

  const sample = await readFile(new URL('../samples/mini.pdb', import.meta.url), 'utf8');
  const atoms = sample.split('\n').filter(line => line.startsWith('ATOM')).join('\n')
    .replace('   0.722   1.271', '  -1.204   0.176');
  const frames = ['0.000', '4.000'].map((x, i) =>
    `MODEL        ${i + 1}\n${atoms.replace('   0.000   0.000   0.000', `   ${x}   0.000   0.000`)}\nENDMDL\n`);
  const resourcesByStep = frames.map((_, i) => ({
    name: `motion-${i}.pdb`, content: new TextEncoder().encode(frames.slice(0, i + 1).join('') + 'END\n'),
  }));
  const callout = (text, end) => ({
    kind: 'primitives', params: { label_background_color: '#224488' }, children: [
      { kind: 'primitive', params: { kind: 'tube', start: [10, 10, 10], end, radius: 0.2 } },
      { kind: 'primitive', params: { kind: 'label', position: [10, 10, 10], text, label_size: 2 } },
    ],
  });
  const motion = await createMVSX({ kind: 'multiple', metadata: { version: '1' },
    snapshots: resourcesByStep.map(({ name }) => ({
      metadata: { key: name, title: name, linger_duration_ms: 1000, transition_duration_ms: 0 },
      root: { kind: 'root', children: [
        { ...snapshots[0].root.children[0], params: { url: name } },
        callout('Target', [0, 0, 0]),
        callout('Ambiguous', [-1.204, 0.176, 0]),
        callout('Unbound', [0.001, 0, -3]),
        {
          kind: 'primitives',
          params: { label_background_color: '#224488', label_attachment: 'middle-left', tooltip: 'Compare the backbone | Additional context' },
          custom: { molstar_label_params: { backgroundOpacity: 1, borderWidth: 0 } },
          children: [{ kind: 'primitive', params: { kind: 'label', position: [0, 0, 0], text: 'Backbone', label_size: 2 } }],
        },
      ] },
    })),
  }, resourcesByStep);
  await loadMVSData(plugin, motion, 'mvsx', { replaceExisting: true });
  const state = plugin.state.data;
  const anchorPositions = () => Object.fromEntries([...state.cells.values()]
    .filter(c => c.transform.transformer.id === 'mvs.mvs-inline-primitive-data' && c.obj.data.primitives.length === 2)
    .map(c => {
      const { primitives, positionCache } = c.obj.data;
      const [{ params: { end } }, { params: { text } }] = primitives;
      return [text, Array.isArray(end) ? end : positionCache.get(JSON.stringify(end))[1].center.map(Math.fround)];
    }));
  const expected = { Target: [0, 0, 0], Ambiguous: [-1.204, 0.176, 0], Unbound: [0.001, 0, -3] };
  assert.deepEqual(anchorPositions(), expected);
  const camera = plugin.canvas3d.camera;
  const text = [...state.cells.values()].find(c => c.obj?.data?.repr?.renderObjects?.[0]?.type === 'text').obj.data.repr;
  const values = text.renderObjects[0].values;
  const checkLeaders = automatic => {
    const meshes = [...state.cells.values()]
      .filter(c => c.obj && c.transform.transformer.id === 'mvs.shape-representation-3d'
        && state.cells.get(c.transform.parent)?.transform.params?.kind === 'mesh')
      .map(c => c.obj.data.repr);
    assert.equal(meshes.length, 3);
    for (const repr of meshes) {
      assert.ok(repr.state.pickable);
      assert.equal(repr.mark(repr.getAllLoci()[0], MarkerAction.Highlight), !automatic);
      repr.mark(repr.getAllLoci()[0], MarkerAction.RemoveHighlight);
    }
  };
  checkLeaders(true);
  const input = plugin.canvas3d.input = { pixelRatio: 2, move: new Subject(), leave: new Subject() };
  const disposeReadout = BuretteStory.installReadout(plugin, {
    closeIcon: () => document.createElement('span'),
    blocked: () => false,
  });
  const readout = () => document.querySelector('.buret-story-readout');
  for (const mode of ['perspective', 'orthographic']) {
    Object.assign(camera.viewport, { width: 840, height: 685 });
    camera.setState({ mode, position: [0, 0, -40], target: [0, 0, 0], up: [0, 1, 0], radius: 30, radiusMax: 30 }, 0);
    camera.update();
    const range = mode === 'perspective' ? Math.hypot(10, 10, 50) : 50;
    const base = values.aDepth.ref.value[0] * 0.95;
    const lift = values.uOffsetZ.ref.value + base;
    assert.ok(lift * 50 / range > 13.2, 'a neighboring leader cannot cross the text when the camera rotates');
    const magnification = mode === 'perspective' ? (range - base) / (range - lift) : 1;
    assert.ok(Math.abs(values.uSizeFactor.ref.value * magnification - text.props.sizeFactor) < 1e-6);
    assert.equal(values.uOffsetX.ref.value, 0);
    const center = camera.project([], [10, 10, 10]);
    const beforeHover = camera.getSnapshot();
    const [x, y] = camera.project([], [0, 0, 0]);
    const pointer = { x: x / 2 + 4, y: y / 2, inside: true, onElement: true, buttons: 0 };
    input.move.next(pointer);
    const tooltip = readout();
    assert.equal(tooltip?.getAttribute('role'), 'tooltip');
    assert.deepEqual([...tooltip.children].map(el => el.textContent), ['Backbone', 'Compare the backbone']);
    input.move.next(pointer);
    assert.equal(readout(), tooltip);
    input.leave.next();
    assert.equal(readout(), null);
    input.move.next({ ...pointer, buttons: 1 });
    assert.equal(readout(), null);
    input.move.next(pointer);
    plugin.behaviors.interaction.click.next({ ...plugin.behaviors.interaction.click.value, button: 1, page: [pointer.x, pointer.y] });
    input.leave.next();
    assert.equal(readout()?.lastChild.textContent, 'Additional context');
    const badge = [...state.cells.values()].find(c => c.obj?.data?.repr && c.obj.data.sourceData?.data?.node?.params?.tooltip?.startsWith('Compare'));
    state.updateCellState(badge.transform.ref, { isHidden: true });
    assert.equal(readout(), null, 'a hidden callout must not leave a pinned explanation');
    assert.deepEqual(camera.getSnapshot(), beforeHover);
    camera.setState({ position: [5, 0, -40] }, 0);
    camera.update();
    input.move.next(pointer);
    assert.equal(readout(), null);
    state.updateCellState(badge.transform.ref, { isHidden: false });
    await Promise.resolve();
    input.move.next(pointer);
    assert.equal(readout()?.querySelector('strong')?.textContent, 'Backbone', 'restored callouts must be pickable without moving again');
    input.leave.next();
    camera.setState(beforeHover, 0);
    camera.update();
    const pick = x => pickStoryCallout(plugin, [x / 2, center[1] / 2]);
    const picked = pick(center[0] + 3);
    assert.equal(picked?.kind, 'group-loci');
    assert.equal(picked.shape.sourceData.node.children[1].params.text, 'Target');
    assert.equal(pick(center[0] + 200), undefined);
    camera.viewport.width = mode === 'perspective' ? 338 : 420;
    camera.update();
    assert.ok(values.uOffsetX.ref.value > 0, 'the left callout moves inside the narrower Story viewport');
    camera.viewport.width = 840;
    camera.update();
    assert.equal(values.uOffsetX.ref.value, 0, 'closing Story restores the authored placement');
  }
  const [x, y] = camera.project([], [0, 0, 0]);
  plugin.behaviors.interaction.click.next({ ...plugin.behaviors.interaction.click.value, page: [x / 2 + 4, y / 2] });
  assert.ok(readout());
  const model = plugin.managers.structure.hierarchy.current.structures[0].cell;
  const moved = state.build().to(model).insert(TransformStructureConformation, {
    transform: { name: 'matrix', params: { data: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], transpose: false } },
  });
  await moved.commit();
  assert.equal(readout(), null, 'alignment invalidates a pinned explanation even within the same step');
  disposeReadout();
  assert.equal(input.move.observed || input.leave.observed, false);
  for (const option of ['automatic', 'automatic', 'default']) {
    preset = option;
    await manager.applyNext(1);
    const model = plugin.managers.structure.hierarchy.current.structures[0].model.cell.transform;
    await state.build().to(model.ref).update({ ...model.params, modelIndex: 1 }).commit();
    checkLeaders(option === 'automatic');
    assert.deepEqual(anchorPositions(), { ...expected, Target: option === 'automatic' ? [4, 0, 0] : [0, 0, 0] });
    await manager.applyNext(-1);
    assert.deepEqual(anchorPositions(), expected);
  }
  console.log('Story callouts track unique atoms on seek and cached return only in Auto');
} finally {
  plugin.dispose();
  await dom.happyDOM.abort();
}
