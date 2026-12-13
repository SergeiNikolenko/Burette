import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

const source = readFileSync('PreviewExtension/Web/viewer.js', 'utf8');
const fn = name => {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
};
const dependencies = {
  activeSdfCollectionVisibilityState: null, activeDockingPoseCollectionState: null, activeXyzFrameOverlayState: null,
  molstarStoryState: () => ({ available: false }), sceneTreeColorTargets: () => new Map(),
  SCENE_TREE_MEASUREMENT_PARAM_KEYS: new Set(['linesSize']), sceneTreeMeasurementSource: () => '',
  sceneTreeMeasurementValue: () => undefined,
  sceneTreeRowLabel: (_cell, label) => ({ label }),
};
const read = new Function(...Object.keys(dependencies),
  ['sceneTreeChildRefs', 'isSceneTreeDecorator', 'sceneTreeCellHidden', 'sceneTreeSubtreeRefs', 'sceneTreeMeasurementTargets', 'isUnitCellCell', 'sceneTreeCellNote', 'sceneTreeNodes'].map(fn).join('\n') + '\nreturn sceneTreeNodes;')(...Object.values(dependencies));
const cells = new Map();
const add = (ref, parent, name, label, data = {}, transformer = '', decorator = false) => cells.set(ref, {
  transform: { ref, parent, transformer: { id: transformer, definition: { isDecorator: decorator } } },
  obj: { type: { name, typeClass: name === 'Null' ? 'Null' : 'Object' }, label, data }, state: {},
});
add('root', 'root', 'Root', 'Root');
add('file', 'root', 'Data', 'mini.pdb');
add('trajectory', 'file', 'Trajectory', 'mini.pdb', { frameCount: 1 });
add('model', 'trajectory', 'Model', 'Model 1');
add('model-props', 'model', 'Model', 'Model 1', {}, '', true);
add('structure', 'model-props', 'Structure', 'Model', { elementCount: 9 }, 'ms-plugin.structure-from-model');
add('all', 'structure', 'Structure', 'All', { elementCount: 9 });
add('rep', 'all', 'Representation', 'Ball & Stick');
add('surface', 'structure', 'Structure', 'Surface', { elementCount: 4 });
add('surface-rep', 'surface', 'Representation', 'Molecular Surface');
add('empty', 'structure', 'Null', 'Null');
add('zero', 'structure', 'Structure', 'Empty', { elementCount: 0 });
add('measurements', 'root', 'Group', 'Measurements');
add('distance', 'measurements', 'Measurement', 'Distance');
const viewer = { plugin: { state: { data: { cells } } } };
const shape = nodes => nodes.map(({ ref, children }) => [ref, shape(children)]);
const before = JSON.stringify([...cells]);
assert.deepEqual(shape(read(viewer)), [
  ['file', [['all', [['rep', []]]], ['surface', [['surface-rep', []]]]]],
  ['measurements', [['distance', []]]],
]);
assert.equal(JSON.stringify([...cells]), before, 'presentation never modifies scientific state');
cells.get('trajectory').obj.data.frameCount = 2;
add('model2', 'trajectory', 'Model', 'Model 2');
add('structure2', 'model2', 'Structure', 'Model', { elementCount: 9 }, 'ms-plugin.structure-from-model');
add('all2', 'structure2', 'Structure', 'All', { elementCount: 9 });
assert.deepEqual(shape(read(viewer))[0], ['file', [['trajectory', [
  ['model-props', [['all', [['rep', []]]], ['surface', [['surface-rep', []]]]]],
  ['model2', [['all2', []]]],
]]]]);
add('assembly', 'model2', 'Structure', 'Assembly 1', { elementCount: 18 }, 'ms-plugin.structure-from-model');
assert.deepEqual(shape(read(viewer))[0][1][0][1][1], ['model2', [
  ['structure2', [['all2', []]]], ['assembly', []],
]]);
add('named-null', 'file', 'Group', 'Null');
assert.ok(read(viewer)[0].children.some(node => node.ref === 'named-null'), 'a user label is not an empty state object');
// A crystal reaches Mol* as its expanded P1 cell (XYZ with a Lattice); its cell row must
// not claim P 1. A macromolecular cell keeps the space group its model declares.
const unitCell = (ref, kind, group) => {
  add(ref, 'model2', 'Representation', 'Unit Cell', { sourceData: { sourceData: { kind } } });
  cells.get(ref).transform.transformer.definition.name = 'model-unitcell-3d';
  cells.get(ref).obj.description = group;
};
unitCell('xyz-cell', 'xyz', 'P 1');
unitCell('mmcif-cell', 'mmCIF', 'P 21 21 21');
const notes = new Map();
const collect = nodes => nodes.forEach(node => { notes.set(node.ref, node.note); collect(node.children); });
collect(read(viewer));
assert.deepEqual([notes.get('xyz-cell'), notes.get('mmcif-cell')], ['', 'P 21 21 21']);
cells.delete('xyz-cell'); cells.delete('mmcif-cell');

// The visible file row holds raw data, while its geometry lives several cells
// below it. Focus must stay inside that file, even beside a much larger receptor.
const ligandSphere = { center: [2, 3, 4], radius: 3 };
const receptorSphere = { center: [0, 0, 0], radius: 40 };
const transformedSphere = { center: [12, 3, 4], radius: 3 };
cells.get('structure').obj.data.boundary = { sphere: ligandSphere };
cells.get('all').obj.data.boundary = { sphere: ligandSphere };
cells.get('surface').obj.data.boundary = { sphere: { center: [2, 3, 4], radius: 1 } };
add('receptor', 'root', 'Data', 'receptor.pdb');
add('receptor-structure', 'receptor', 'Structure', 'Receptor', { boundary: { sphere: receptorSphere } });
const focused = [];
const camera = {
  focusSpheres: (targets, sphere, options) => focused.push({ spheres: targets.map(sphere), options }),
  focusLoci: (loci, options) => focused.push({ loci, options }),
};
viewer.plugin.managers = { camera };
const focus = new Function('activeMolstarViewer', 'debug',
  ['sceneTreeChildRefs', 'isSceneTreeDecorator', 'focusSceneTreeNode'].map(fn).join('\n') + '\nreturn focusSceneTreeNode;')(() => viewer, error => { throw new Error(error); });
focus('file');
assert.deepEqual(focused.pop(), { spheres: [ligandSphere], options: { durationMs: 250 } });
focus('receptor');
assert.deepEqual(focused.pop(), { spheres: [receptorSphere], options: { durationMs: 250 } });
focus('surface');
assert.deepEqual(focused.pop().spheres, [cells.get('surface').obj.data.boundary.sphere]);
add('transformed', 'structure', 'Structure', 'Model', { boundary: { sphere: transformedSphere } }, '', true);
focus('file');
assert.deepEqual(focused.pop().spheres, [transformedSphere], 'focus uses the decorated structure coordinates');
const loci = { kind: 'element-loci', elements: [] };
cells.get('distance').obj.data = [{ loci }];
focus('distance');
assert.deepEqual(focused.pop(), { loci: [loci], options: { durationMs: 250 } });

const dom = new Window();
try {
  const { document } = dom;
  const annotation = { ref: 'callout', label: 'Site', group: 'annotations', linkedRef: 'surface', children: [] };
  add('callout', 'root', 'Primitive Data', 'Site');
  const env = {
    window: dom, document, activeMolstarViewer: () => viewer, focusSceneTreeNode: focus,
    sceneTreeNodes: () => [annotation], sceneTreeNodeByRef: rows => rows[0],
    sceneTreeRepresentationTargets: () => new Map(), sceneTreeColorTargets: () => new Map(),
    sceneTreeMeasurementTargets: () => [], isMolstarLassoSceneRef: () => false,
    sceneTreeIllustrativeTargets: () => [], sceneTreeMenuIllustrative() {}, sceneTreeMenuSection() {},
    sceneTreeIconElement: () => document.createElement('span'), SCENE_TREE_ICON: {}, SCENE_TREE_TYPE_COLOR: {},
    sceneTreeSelectedRef: '', molstarSceneMenuUndoLabel: () => null,
    closeSceneTreeMenu: () => document.getElementById('buret-scene-tree-menu')?.remove(),
    initViewportPanelDrag() {}, revealFloatingMenu() {}, showNativeViewerMenu() {},
  };
  const names = ['sceneTreeActionButton', 'sceneTreeFocusRef', 'sceneTreeNodeElement', 'sceneTreeMenuItem',
    'openSceneTreeMenu', 'onSceneTreeDoubleClick', 'onSceneTreeClick', 'runSceneTreeAction'];
  const ui = new Function(...Object.keys(env), 'let sceneTreeMenuRef;\n' + names.map(fn).join('\n')
    + '\nreturn {sceneTreeNodeElement, openSceneTreeMenu, onSceneTreeDoubleClick, onSceneTreeClick};')(...Object.values(env));
  const target = () => ui.sceneTreeNodeElement(annotation).querySelector('.buret-tree-trigger');
  const menuFocus = () => {
    ui.openSceneTreeMenu(annotation.ref, 10, 10);
    return document.querySelector('[data-scene-tree-action="focus"]');
  };
  ui.onSceneTreeDoubleClick({ target: target() });
  ui.onSceneTreeClick({ target: menuFocus() });
  assert.deepEqual(focused.splice(0).map(call => call.spheres), Array(2).fill([cells.get('surface').obj.data.boundary.sphere]));
  delete annotation.linkedRef;
  assert.equal(menuFocus(), null);
  ui.onSceneTreeDoubleClick({ target: target() });
  assert.deepEqual(focused, []);
  cells.get('callout').obj.data.boundary = { sphere: ligandSphere };
  ui.onSceneTreeClick({ target: menuFocus() });
  assert.deepEqual(focused.pop().spheres, [ligandSphere]);
  const panel = document.createElement('div');
  panel.id = 'buret-scene-tree';
  const button = target();
  panel.append(button);
  const hint = document.createElement('div');
  hint.getBoundingClientRect = () => ({ width: 240, height: 44 });
  const viewport = { innerWidth: dom.innerWidth, innerHeight: dom.innerHeight };
  const position = new Function('window', 'molstarControlTooltip', 'hideMolstarControlTooltip',
    fn('positionMolstarControlTooltip') + '\nreturn positionMolstarControlTooltip;')(viewport, hint, () => { hint.hidden = true; });
  for (const left of [12, dom.innerWidth - 284]) {
    panel.getBoundingClientRect = () => ({ left, right: left + 272 });
    button.getBoundingClientRect = () => ({ left, width: 180, height: 24, top: 252, bottom: 276 });
    position(button);
    const x = parseFloat(hint.style.left);
    assert.ok(x >= left + 272 || x + 240 <= left, 'Scene hint must not cover adjacent rows on either edge');
  }
  button.getBoundingClientRect = () => ({ left: 48, width: 180, height: 24, top: 252, bottom: 276 });
  for (viewport.innerWidth of [375, 480]) {
    panel.getBoundingClientRect = () => ({ left: 12, right: 284, top: 96, bottom: 450 });
    viewport.innerHeight = 650;
    position(button);
    assert.ok(!hint.hidden && parseFloat(hint.style.top) >= 450, 'Scene hint clears the entire panel on narrow screens');
    viewport.innerHeight = 480;
    position(button);
    assert.ok(!hint.hidden && parseFloat(hint.style.top) + 44 <= 96, 'Scene hint flips up when space runs out below');
  }
  panel.getBoundingClientRect = () => ({ left: 12, right: 284, top: 12, bottom: 468 });
  position(button);
  assert.ok(hint.hidden, 'Scene hint never covers a row if no placement fits');
} finally { await dom.happyDOM.close(); }
console.log('Scene presentation: empty cells hidden, single-model plumbing flattened, multiple models and assemblies preserved');

// Wide scenes must not rescan every sibling for every row. Count state reads
// rather than wall time so the regression is independent of the test machine.
for (const label of ['Data', 'Distance']) {
  const wideSceneReads = [];
  for (const count of [250, 500]) {
    let reads = 0;
    const wideCells = new class extends Map {
      get(ref) { reads++; return super.get(ref); }
      forEach(callback) { return super.forEach((cell, ref) => { reads++; callback(cell, ref); }); }
    }();
    wideCells.set('root', cells.get('root'));
    const expected = [];
    for (let index = 0; index < count; index++) {
      const ref = `file-${index}`;
      wideCells.set(ref, {
        transform: { ref, parent: 'root', params: label === 'Distance' ? { linesSize: 1 } : {}, transformer: { id: '', definition: {} } },
        obj: { type: { name: label, typeClass: 'Object' }, label, data: {} },
        state: {},
      });
      expected.push([ref, []]);
    }
    assert.deepEqual(shape(read({ plugin: { state: { data: { cells: wideCells } } } })), expected);
    wideSceneReads.push(reads);
  }
  assert.ok(wideSceneReads[1] <= wideSceneReads[0] * 2.5,
    `doubling a wide ${label} scene must retain near-linear state reads: ${wideSceneReads}`);
}
console.log('Wide scene presentation scales linearly in state reads');

const caption = { classList: { add() {}, remove() {} } };
const story = { available: true, stepIndex: 1, stepCount: 11, current: {} };
const update = new Function('document', 'molstarStoryState',
  fn('updateSceneTreeStoryCaption') + '\nreturn updateSceneTreeStoryCaption;')(
  { querySelector: () => caption }, () => story);
for (const title of ['2 · Example', '2. Example', 'Example']) {
  story.current.title = title;
  update();
  assert.equal(caption.textContent.trim().replace(/\s+/g, ' '), '2/11 Example');
}
story.current.title = '3. Group';
update();
assert.match(caption.textContent, /3\. Group/);

const treeFns = ['molstarPrimitiveDataLabel', 'sceneTreeRepresentationTint', 'sceneTreeChildRefs', 'previewSceneTreeRow'];
const hovered = [];
const { molstarPrimitiveDataLabel, sceneTreeRepresentationTint, previewSceneTreeRow } =
  new Function('activeMolstarViewer', 'window',
    treeFns.map(fn).join('\n') + '\nreturn { molstarPrimitiveDataLabel, sceneTreeRepresentationTint, previewSceneTreeRow };')(
    () => viewer, { molstar: { BuretteStory: { highlight: async (_, refs) => { hovered.push(refs); } } } });
const primitive = (...parts) => molstarPrimitiveDataLabel({ params: { values: {
  node: { children: parts.map(params => ({ params })) },
} } });
assert.deepEqual(primitive({ kind: 'tube' }, { kind: 'label', text: 'Chelator' }), { label: 'Chelator', note: '' });
assert.deepEqual(primitive({ kind: 'label', text: 'One' }, { kind: 'label', text: 'Two' }), { label: 'Labels', note: '2' });
const tint = (...layers) => sceneTreeRepresentationTint({ cell: { transform: { params: {
  colorTheme: { name: 'mvs-multilayer', params: { layers } },
} } } });
const layer = (args, value) => ({
  selection: { params: { args: [{ args }] } }, theme: { name: 'uniform', params: { value } },
});
const carbon = layer({ type_symbol: 'C' }, 0x117744);
assert.equal(tint(layer({ type_symbol: 'N' }, 0x1144ff), carbon), 0x117744);
assert.equal(tint(layer({ type_symbol: 'C', auth_seq_id: 42 }, 0x117744)), null);
assert.equal(tint(carbon, carbon), null);

add('note', 'root', 'Primitive Data', 'Annotation');
const repr = { getAllLoci() {} };
add('line', 'note', 'Shape 3D', 'Line', { repr });
add('label', 'note', 'Shape 3D', 'Label', { repr });
add('ligand', 'root', 'Structure', 'Ligand');
add('sticks', 'ligand', 'Structure 3D', 'Ball & Stick', { repr });
const row = { dataset: { ref: 'note', linkedRef: 'ligand' } };
previewSceneTreeRow(row);
cells.get('ligand').state.isHidden = true;
previewSceneTreeRow(row);
previewSceneTreeRow(null);
assert.deepEqual(hovered, [['line', 'label', 'sticks'], ['line', 'label'], []]);
