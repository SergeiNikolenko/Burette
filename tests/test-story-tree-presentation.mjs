import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('Story tree hides import plumbing and empty components without changing state', async () => {
  const source = await readFile(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
  const body = source.match(/function sceneTreeNodes\(viewer\) \{[\s\S]*?\n  \}/)[0];
  const cells = new Map();
  const children = new Map();
  function node(ref, parent, name, transformer = '', elements) {
    cells.set(ref, { transform: { parent, transformer: { id: transformer } }, obj: { label: ref, type: { name }, data: { elementCount: elements } }, state: {} });
    children.set(parent, [...(children.get(parent) || []), ref]);
  }
  node('receptor', 'root', 'Data');
  node('trajectory', 'receptor', 'Trajectory');
  node('model', 'trajectory', 'Model');
  node('structure', 'model', 'Structure', 'ms-plugin.structure-from-model', 2000);
  node('polymer', 'structure', 'Structure', '', 2000);
  node('cartoon', 'polymer', 'Structure 3D');
  node('empty-ligand', 'structure', 'Structure', '', 0);
  node('pocket', 'structure', 'Structure', '', 49);
  node('contacts', 'root', 'Primitive Data');
  const deps = {
    document: { getElementById: () => null }, window: {},
    activeSdfCollectionVisibilityState: null, activeDockingPoseCollectionState: null, activeXyzFrameOverlayState: null,
    sceneTreeChildRefs: () => ({ children, rootRef: 'root' }), sceneTreeColorTargets: () => new Map(),
    isSceneTreeDecorator: () => false, molstarStoryState: () => ({ available: true }),
    sceneTreeCellNote: cell => cell.obj.description || '',
    sceneTreeMeasurementTargets: () => [], sceneTreeRowLabel: (cell, label) => ({ label }), sceneTreeCellHidden: () => false,
  };
  const build = new Function(...Object.keys(deps), `${body}; return sceneTreeNodes;`)(...Object.values(deps));
  const before = JSON.stringify([...cells]);
  const tree = build({ plugin: { state: { data: { cells } } } });
  assert.deepEqual(tree.map(n => [n.ref, n.children.map(c => c.ref)]), [['receptor', ['polymer', 'pocket']], ['contacts', []]]);
  assert.equal(tree[0].children[0].children[0].ref, 'cartoon');
  assert.equal(JSON.stringify([...cells]), before);
});

test('a measurement has one named row with its custom label text', async () => {
  const source = await readFile(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
  const body = source.match(/function sceneTreeNodes\(viewer\) \{[\s\S]*?\n  \}/)[0];
  const cells = new Map([
    ['group', { transform: {}, obj: { label: 'Measurements', type: { name: 'Group' } }, state: {} }],
    ['label', { transform: {}, obj: { label: 'Label', description: '1 source(s), 1 element(s)', type: { name: 'Shape' } }, state: {} }],
    ['shape', { transform: { params: { customText: 'Binding site' } }, obj: { label: 'Label', type: { name: 'Representation3D' } }, state: {} }],
  ]);
  const children = new Map([['root', ['group']], ['group', ['label']], ['label', ['shape']]]);
  const deps = {
    activeSdfCollectionVisibilityState: null, activeDockingPoseCollectionState: null, activeXyzFrameOverlayState: null,
    sceneTreeChildRefs: () => ({ children, rootRef: 'root' }), sceneTreeColorTargets: () => new Map(),
    isSceneTreeDecorator: () => false, molstarStoryState: () => ({ available: false }),
    sceneTreeCellNote: cell => cell.obj.description || '',
    sceneTreeMeasurementTargets: (_viewer, ref) => ref === 'group' ? [cells.get('shape')]
      : ref === 'label' || ref === 'shape' ? [cells.get('shape')] : [],
    sceneTreeMeasurementValue: targets => targets[0]?.transform.params.customText,
    sceneTreeMeasurementSource: () => 'MOL A 1',
    sceneTreeRowLabel: (_cell, label) => ({ label }), sceneTreeCellHidden: () => false,
  };
  const build = new Function(...Object.keys(deps), `${body}; return sceneTreeNodes;`)(...Object.values(deps));
  const tree = build({ plugin: { state: { data: { cells } } } });
  assert.deepEqual(tree[0].children.map(node => [node.ref, node.label, node.note, node.children.length]),
    [['label', 'Label', 'Binding site · MOL A 1', 0]]);
});

test('measurement source identifies its residue without walking every atom', async () => {
  const source = await readFile(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
  const body = source.match(/function sceneTreeMeasurementSource\(cell\) \{[\s\S]*?\n  \}/)[0];
  const loci = { kind: 'element-loci' };
  let reads = 0;
  const location = {};
  const StructureElement = { Loci: {
    getFirstLocation: value => { assert.equal(value, loci); reads++; return location; },
    size: () => 24,
  } };
  const StructureProperties = {
    residue: { auth_comp_id: () => 'MOL', auth_seq_id: () => 1 },
    chain: { auth_asym_id: () => 'A' },
    atom: { auth_atom_id: () => 'C1' },
  };
  const label = new Function('window', 'molstarContextResidueLabel', `${body}; return sceneTreeMeasurementSource;`)(
    { molstar: { lib: { structure: { StructureElement, StructureProperties } } } },
    atom => `${atom.auth_comp_id} ${atom.auth_asym_id} ${atom.auth_seq_id}`,
  );
  assert.equal(label({ obj: { data: [{ loci }] } }), 'MOL A 1');
  assert.equal(reads, 1);
});

test('Focus uses all measurement endpoints', async () => {
  const source = await readFile(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
  const body = source.match(/function focusSceneTreeNode\(ref\) \{[\s\S]*?\n  \}/)[0];
  const loci = [{ kind: 'element-loci', id: 'a' }, { kind: 'element-loci', id: 'b' }];
  const calls = [];
  const plugin = {
    state: { data: { cells: new Map([['distance', { obj: { data: loci.map(value => ({ loci: value })) } }]]) } },
    managers: { camera: { focusLoci: (...args) => calls.push(args) } },
  };
  const focus = new Function('activeMolstarViewer', 'debug', `${body}; return focusSceneTreeNode;`)(
    () => ({ plugin }), () => {},
  );
  focus('distance');
  assert.deepEqual(calls, [[loci, { durationMs: 250 }]]);
});

test('docking Story retains measured distances without residue-name labels or custom molecular styling', async () => {
  const story = JSON.parse(await readFile(new URL('../samples/mvs/docking_story.mvsj', import.meta.url), 'utf8'));
  for (const step of story.snapshots) {
    const nodes = [];
    function walk(n) { nodes.push(n); for (const c of n.children || []) walk(c); }
    walk(step.root);
    assert.equal(nodes.some(n => n.kind === 'opacity'), false);
    assert.equal(nodes.some(n => n.custom?.molstar_color_theme_params?.carbonColor), false);
    const distances = nodes.filter(n => n.kind === 'primitive');
    assert.equal(distances.length, 6);
    for (const { params } of distances) {
      assert.equal(params.kind, 'distance_measurement');
      const measured = Math.hypot(...params.start.map((value, i) => value - params.end[i]));
      assert.equal(params.label_template, `${measured.toFixed(1)} Å`);
    }
    const environment = nodes.find(n => n.ref === 'burette-environment');
    assert.ok(environment.params.selector.length > 0);
    assert.equal(environment.children, undefined);
    assert.match(step.metadata.description, /Computed contacts/);
  }
});

test('A callout names only a uniquely identified component, even on a moving frame', async () => {
  const { describeStoryScene } = await import('../scripts/molstar-story-tree.mjs');
  const cells = new Map();
  const component = (ref, root, elements) => {
    const unit = { id: 0, elements };
    const data = {
      root, isAtomic: true, elementCount: elements.length, units: [unit], unitMap: new Map([[unit.id, unit]]),
      lookup3d: { check: (x, y, z, radius) => elements.some(i => Math.hypot(i - x, y, z) <= radius) },
    };
    cells.set(ref, { transform: { transformer: { id: 'ms-plugin.structure-component' } }, obj: { data } });
    return { ref, children: [{ ref: ref + '-repr', children: [] }], label: 'X501 (auth)', value: 0xa23311 };
  };
  const annotation = (label, end, point) => {
    const start = [10, 10, 10];
    const primitives = [
      { params: { kind: 'tube', start, end } },
      { params: { kind: 'label', text: label, position: start } },
    ];
    const positionCache = new Map([[JSON.stringify(end), [!!point, { center: point }]]]);
    cells.set(label, { obj: { data: { primitives, positionCache } } });
    return { ref: label, label, group: 'annotations', children: [] };
  };
  const render = (...nodes) => describeStoryScene({ cells }, structuredClone(nodes));
  const chain = component('chain', 'model', [1, 2, 3, 4]);
  const ligand = component('ligand', 'model', [1, 2]);
  const label = annotation('Chelator', [1, 0, 0]);
  const moving = annotation('Linker', { atom_index: 3 }, [3, 0, 0]);
  const result = render(chain, ligand, label, moving);
  assert.deepEqual(result.map(n => [n.label, n.linkedRef]), [
    ['Linker', 'Linker'], ['Chelator', 'Chelator'], ['Chelator', 'ligand'], ['Linker', 'chain'],
  ]);
  assert.equal(result[2].marker, ligand.value);
  for (const other of [
    component('twin', 'model', [1, 2]),
    component('overlap', 'model', [1, 3, 4]),
    component('superposed', 'second model', [1, 2, 3]),
  ]) {
    assert.deepEqual(render(other, ligand, label).map(n => n.linkedRef), [undefined, undefined, undefined]);
  }
  const unbound = annotation('Off molecule', [7, 0, 0]);
  assert.equal(render(ligand, unbound)[1].linkedRef, undefined);
  assert.equal(render(chain, label, moving)[0].label, 'X501');
  const protein = component('protein', 'model', [1, 2, 3]);
  cells.get('protein').obj.data.atomicResidueCount = 3;
  for (const [source, expected] of [
    ['A (auth)', 'Chain A'], ['A1 (auth)', 'Chain A1'], ['1 (auth)', 'Chain 1'],
    ['A:92-94 (auth)', 'A:92-94'], ['Binding domain', 'Binding domain'],
  ]) {
    const [row] = render({ ...protein, label: source }, annotation('His94', [1, 0, 0]));
    assert.deepEqual([row.label, row.note, row.linkedRef], [expected, 'His94', 'His94']);
  }
});

test('Story names a verified contour but never attributes an open or ambiguous path', async () => {
  const { describeStoryScene } = await import('../scripts/molstar-story-tree.mjs');
  const render = (...shapes) => {
    const cells = new Map(shapes.map((params, i) => [i, { obj: { data: { primitives: [{ params }] } } }]));
    return describeStoryScene({ cells }, shapes.map((shape, i) => ({
      ref: i, label: shape.kind === 'lines' ? 'Lines' : 'Boundary', group: 'annotations', children: [],
    })))[0].label;
  };
  const ellipse = { kind: 'ellipse', major_axis: [2, 0, 0], minor_axis: [0, 1, 0], center: [0, 0, 1] };
  const points = Array.from({ length: 12 }, (_, i) => i * Math.PI / 6);
  const path = { kind: 'lines',
    vertices: points.flatMap(a => [2 * Math.cos(a), Math.sin(a), 1]),
    indices: points.flatMap((_, i) => [i, (i + 1) % points.length]),
  };
  assert.equal(render(path, ellipse), 'Outline — Boundary');
  assert.equal(render(path, ellipse, ellipse), 'Lines');
  assert.equal(render({ ...path, indices: path.indices.slice(0, -2) }, ellipse), 'Lines');
  assert.equal(render(path, { ...ellipse, center: [0, 0, 2] }), 'Lines');
});

test('Short selections use actual residue names, chain and insertion codes', async () => {
  const { describeStoryScene } = await import('../scripts/molstar-story-tree.mjs');
  const column = (...values) => ({ value: index => values[index] });
  const atomicHierarchy = {
    atoms: { auth_comp_id: column('GLY', 'GLY', 'ASN') },
    chains: { auth_asym_id: column('B') },
    residues: { auth_seq_id: column(12, 13), pdbx_PDB_ins_code: column('', 'A') },
  };
  const unit = { model: { atomicHierarchy }, chainIndex: [0, 0, 0], residueIndex: [0, 0, 1], elements: [0, 1, 2] };
  const data = { units: [unit], atomicResidueCount: 2, elementCount: 3, isAtomic: true };
  const cells = new Map([['part', { obj: { data }, transform: { transformer: { id: 'ms-plugin.structure-component' } } }]]);
  const read = label => {
    const [row] = describeStoryScene({ cells }, [{ ref: 'part', label, children: [{ ref: 'sticks', children: [] }] }]);
    return [row.label, row.note];
  };
  assert.deepEqual(read('Polymer'), ['Chain B', '2 residues']);
  assert.deepEqual(read('B: 2 residues (auth)'), ['G12 N13A', 'Chain B']);
  assert.deepEqual(read('Named site'), ['Named site', '3 atoms']);
});

test('Mol* hover names the archive member without exposing the archive identifier', async () => {
  const { patchMolstarArchiveLabel } = await import('../scripts/molstar-archive-label.mjs');
  const source = patchMolstarArchiveLabel('let entry = location.unit.model.entry; return entry;');
  const label = new Function('location', source);
  const entry = value => label({ unit: { model: { entry: value } } });
  assert.equal(entry('arcp://ni,MurmurHash3_128;example/path/chain%20A.pdb?test'), 'chain A.pdb');
  assert.equal(entry('arcp://id/<b>'), 'Model');
  assert.equal(entry('1HTB'), '1HTB');
});

test('Scene isolates independent Story sources, keeping linked labels and restoring only changed visibility', async () => {
  const { Window } = await import('happy-dom');
  const dom = new Window();
  try {
    const source = await readFile(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
    const fn = name => source.match(new RegExp('  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}'))[0];
    const cells = new Map();
    const add = (ref, parent = 'root', isHidden = false) => {
      const cell = { transform: { ref, parent }, obj: { data: {} }, state: { isHidden } };
      cells.set(ref, cell);
      return { cell };
    };
    add('fileA');
    add('fileB');
    const structures = [add('a1', 'fileA'), add('a2', 'fileA')];
    add('ligand', 'a2');
    add('hidden surface', 'a1', true);
    add('label');
    add('leader', 'label');
    add('membrane');
    let change;
    const snapshot = { state: { current: 'one' }, events: { changed: {
      subscribe(callback) { change = callback; return { unsubscribe() {} }; },
    } } };
    const state = { cells, updateCellState: (ref, flags) => Object.assign(cells.get(ref).state, flags) };
    const viewer = { plugin: { state: { data: state }, managers: { snapshot, structure: { hierarchy: { current: { structures } } } } } };
    const rows = () => ['fileA', 'fileB', 'label', 'membrane'].map(ref => ({
      ref, label: ref, children: [], hidden: cells.get(ref).state.isHidden,
      group: ref.startsWith('file') ? 'structures' : 'annotations', linkedRef: ref === 'label' ? 'ligand' : undefined,
    }));
    let trajectory = false;
    const deps = {
      document: dom.document, activeMolstarViewer: () => viewer, sceneTreeNodes: rows,
      molstarStoryState: () => ({ available: true }), storyTrajectoryModel: () => trajectory,
      sceneTreeIconElement: () => dom.document.createElement('span'), SCENE_TREE_ICON: {}, SCENE_TREE_TYPE_COLOR: {},
      sceneTreeSelectedRef: '', scheduleSceneTreeRender() {}, molstarSceneMenuUndoLabel: () => null,
      activeMolstarPrepared: { kind: 'mvs' }, detachMolstarStoryPresentation() {}, setMolstarStoryTransition() {},
      MOLSTAR_STORY_TRANSITION_MS: 0, installStoryClickBindings() {}, molstarStoryStepInFlight: true, activeConfig: {},
      ensureDynamicSceneObserver() {}, syncMolstarStoryUi() {}, molstarStoryReportedAt: 0,
    };
    const funcs = ['sceneTreeChildRefs', 'sceneTreeSubtreeRefs', 'sceneTreeCellHidden', 'liveSuperpositionRootStructures',
      'storyStructureSources', 'toggleStoryStructure', 'restoreStoryStructures', 'observeMolstarStoryState',
      'sceneTreeActionButton', 'sceneTreeFocusRef', 'sceneTreeNodeElement', 'onSceneTreeClick', 'runSceneTreeAction'];
    const ui = new Function(...Object.keys(deps), 'let storyIsolation, molstarStoryStateCleanup, molstarStoryRestoredStateId;\n'
      + funcs.map(fn).join('\n') + '\nreturn {storyStructureSources,sceneTreeNodeElement,onSceneTreeClick,observeMolstarStoryState};')(...Object.values(deps));
    ui.observeMolstarStoryState(viewer);
    const sources = () => ui.storyStructureSources(viewer, rows());
    assert.equal(sources().size, 0, 'two Mol* structures from one source are not a comparison');
    structures.push(add('b', 'fileB'));
    trajectory = true;
    assert.equal(sources().size, 0, 'a trajectory uses its own navigation');
    trajectory = false;
    assert.deepEqual([...sources().keys()], ['fileA', 'fileB']);
    const button = index => {
      const row = rows()[index];
      return ui.sceneTreeNodeElement({ ...row, isolatable: sources().has(row.ref) })
        .querySelector('[data-scene-tree-action="isolate-structure"]');
    };
    const hidden = () => [...cells.keys()].filter(ref => cells.get(ref).state.isHidden);
    const click = index => ui.onSceneTreeClick({ target: button(index) });
    assert.equal(button(1).getAttribute('aria-label'), 'Show only fileB');
    click(1);
    assert.deepEqual(hidden(), ['fileA', 'a1', 'a2', 'ligand', 'hidden surface', 'label', 'leader']);
    assert.equal(button(1).getAttribute('aria-pressed'), 'true');
    click(0);
    assert.deepEqual(hidden(), ['fileB', 'hidden surface', 'b']);
    click(0);
    assert.deepEqual(hidden(), ['hidden surface']);
    click(1);
    snapshot.state.current = 'two';
    change();
    assert.deepEqual(hidden(), ['hidden surface'], 'release isolation before snapshot caching');
  } finally {
    await dom.happyDOM.close();
  }
});

test('Story comparison switches only alternatives, retains context and discards stale pose controls', async () => {
  const { Window } = await import('happy-dom');
  const dom = new Window();
  try {
    const { document } = dom;
    const source = await readFile(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
    const panel = await readFile(new URL('../PreviewExtension/Web/superposition-panel.js', import.meta.url), 'utf8');
    new Function('window', 'document', panel)(dom, document);
    const fn = name => source.match(new RegExp('  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}'))[0];
    const cells = new Map();
    const add = (ref, parent = 'root', polymerResidueCount = 0, chain = 'A') => {
      const cell = { transform: { ref, parent }, obj: { data: { polymerResidueCount, chain } }, state: { isHidden: false } };
      cells.set(ref, cell);
      return { cell };
    };
    const nodes = [];
    const structures = ['Target receptor', 'First', 'Second', 'Third'].map((name, i) => {
      add(name);
      const structure = add('model ' + name, name, i === 0 ? 180 : 12);
      const component = add('component ' + name, structure.cell.transform.ref, structure.cell.obj.data.polymerResidueCount);
      structure.components = [component];
      nodes.push({ ref: name, label: name, group: 'structures' });
      add('label ' + name);
      nodes.push({ ref: 'label ' + name, label: name, group: 'annotations', linkedRef: component.cell.transform.ref });
      return structure;
    });
    const changes = [];
    const state = { cells, updateCellState(ref, flags) { changes.push(ref); Object.assign(cells.get(ref).state, flags); } };
    const entry = { snapshot: {} };
    const snapshot = { state: { current: 'one' }, getEntry: () => entry };
    const viewer = { plugin: { state: { data: state }, managers: { snapshot, structure: { hierarchy: { current: { structures } } } } } };
    const deps = {
      window: dom, document, activeViewer: viewer, activeMolstarViewer: () => viewer, sceneTreeNodes: () => nodes,
      molstarStoryState: () => ({ available: true }), storyTrajectoryModel: () => false, molstarStoryStepInFlight: false,
      sceneTreeIconElement: () => document.createElement('span'), APP_ICON_DATA: {}, scheduleSceneTreeRender() {},
      molstarStructureChainIds: data => [data.chain], storyComparisons: new WeakMap(), activeStructureAlignmentControl: null,
      createStructureSuperpositionController: () => ({ destroy() {} }),
    };
    const funcs = ['sceneTreeChildRefs', 'sceneTreeSubtreeRefs', 'sceneTreeCellHidden', 'liveSuperpositionRootStructures',
      'storyStructureSources', 'toggleStoryStructure', 'restoreStoryStructures', 'syncStoryComparison'];
    const sync = new Function(...Object.keys(deps), 'let storyIsolation;\n' + funcs.map(fn).join('\n')
      + '\nreturn syncStoryComparison;')(...Object.values(deps));
    const root = document.createElement('div');
    document.body.append(root);
    const render = () => sync(root, { current: { id: snapshot.state.current } });
    const hidden = () => nodes.filter(node => cells.get(node.ref).state.isHidden).map(node => node.ref);
    render();
    assert.deepEqual(hidden(), ['Second', 'label Second', 'Third', 'label Third']);
    const select = root.querySelector('select');
    assert.equal(select.options.length, 4);
    assert.equal(root.querySelector('.buret-docking-pose-align'), null);
    changes.length = 0;
    root.querySelector('.buret-docking-pose-next').click();
    assert.deepEqual(hidden(), ['First', 'label First', 'Third', 'label Third']);
    assert.equal(changes.some(name => name.includes('Third')), false, 'unchanged poses never flash back');
    select.value = '2';
    select.dispatchEvent(new dom.Event('change'));
    assert.deepEqual(hidden(), ['First', 'label First', 'Second', 'label Second']);
    root.querySelector('.buret-docking-pose-all').click();
    assert.deepEqual(hidden(), []);
    let row = root.querySelector('.buret-story-comparison');
    assert.ok(row.toggleVisibility('Second'));
    assert.deepEqual(hidden(), ['Second', 'label Second']);
    select.value = '1';
    select.dispatchEvent(new dom.Event('change'));
    assert.deepEqual(hidden(), ['First', 'label First', 'Third', 'label Third']);
    row.toggleVisibility('Second');
    assert.deepEqual(hidden(), ['Second', 'label Second']);
    row.toggleVisibility('Second');
    assert.deepEqual(hidden(), []);
    row.toggleVisibility('Second');
    select.value = '1';
    select.dispatchEvent(new dom.Event('change'));
    root.querySelector('.buret-docking-pose-all').click();
    assert.deepEqual(hidden(), ['Second', 'label Second']);
    row.dispose();
    nodes.find(node => node.ref === 'Second').hidden = true;
    render();
    row = root.querySelector('.buret-story-comparison');
    assert.equal(row.querySelector('select').options.length, 4);
    assert.deepEqual(hidden(), ['Second', 'label Second']);
    nodes.find(node => node.ref === 'Second').hidden = false;
    row.dispose();
    for (const cell of cells.values()) cell.state.isHidden = false;
    render();
    row = root.querySelector('.buret-story-comparison');
    assert.deepEqual(hidden(), ['Second', 'label Second']);
    row.toggleVisibility('Second');
    root.querySelector('.buret-docking-pose-next').click();
    row.toggleVisibility('Second');
    assert.equal(row.querySelector('select').value, '1');
    assert.deepEqual(hidden(), ['First', 'label First', 'Third', 'label Third']);
    root.querySelector('.buret-docking-pose-all').click();
    assert.deepEqual(hidden(), []);
    snapshot.state.current = 'two';
    select.value = '0';
    select.dispatchEvent(new dom.Event('change'));
    assert.deepEqual(hidden(), []);
    entry.snapshot = {};
    nodes.splice(4);
    structures.splice(2);
    structures[1].cell.obj.data.polymerResidueCount = 120;
    structures[1].components[0].cell.obj.data.polymerResidueCount = 120;
    nodes[0].label = 'Protein A';
    render();
    assert.equal(root.querySelectorAll('.buret-docking-pose-align-options').length, 1);
    assert.equal(root.querySelector('select').value, '-1');
    structures[1].components[0].cell.obj.data = { chain: 'B', polymerResidueCount: 10 };
    structures[0].components.push(add('bound', 'model Target receptor', 12, 'B'));
    entry.snapshot = {};
    render();
    root.querySelector('.buret-docking-pose-previous').click();
    assert.equal(cells.get('bound').state.isHidden, true);
    assert.equal(cells.get('component Target receptor').state.isHidden, false);
    assert.equal(root.querySelector('.buret-docking-pose-align'), null);
  } finally {
    await dom.happyDOM.close();
  }
});

test('Story comparison keeps manual hiding and aligned label suppression in sync across resets, revisits, and show-all', async () => {
  const { Window } = await import('happy-dom');
  const dom = new Window();
  try {
    const { document } = dom;
    const source = await readFile(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
    const panel = await readFile(new URL('../PreviewExtension/Web/superposition-panel.js', import.meta.url), 'utf8');
    new Function('window', 'document', panel)(dom, document);
    const fn = name => source.match(new RegExp('  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}'))[0];
    const cells = new Map();
    const add = (ref, parent = 'root', polymerResidueCount = 0) => {
      const cell = { transform: { ref, parent, tags: [] }, obj: { data: { polymerResidueCount, chain: 'A' } }, state: { isHidden: false } };
      cells.set(ref, cell);
      return { cell };
    };
    const nodes = [];
    const structures = ['Protein A', 'Protein B'].map(name => {
      add(name);
      const structure = add('model ' + name, name, 120);
      const component = add('component ' + name, structure.cell.transform.ref, 120);
      structure.components = [component];
      nodes.push({ ref: name, label: name, group: 'structures' });
      add('label ' + name);
      nodes.push({ ref: 'label ' + name, label: name, group: 'annotations', linkedRef: component.cell.transform.ref });
      return structure;
    });
    const state = { cells, updateCellState(ref, flags) { Object.assign(cells.get(ref).state, flags); } };
    const entry = { snapshot: {} };
    const snapshot = { state: { current: 'align-step' }, getEntry: () => entry };
    const viewer = { plugin: { state: { data: state }, managers: { snapshot, structure: { hierarchy: { current: { structures } } } } } };
    let restoredMetadata = null;
    const deps = {
      window: dom, document, activeViewer: viewer, activeMolstarViewer: () => viewer, sceneTreeNodes: () => nodes,
      molstarStoryState: () => ({ available: true }), storyTrajectoryModel: () => false, molstarStoryStepInFlight: false,
      sceneTreeIconElement: () => document.createElement('span'), APP_ICON_DATA: {}, scheduleSceneTreeRender() {},
      molstarStructureChainIds: data => [data.chain], storyComparisons: new WeakMap(), activeStructureAlignmentControl: null,
      superpositionTransformTag: ref => 'burette-superposition:' + ref,
      createStructureSuperpositionController: () => ({ destroy() {}, restoreMetadata(plan) { restoredMetadata = plan; }, isAligned: () => false }),
      showAllSceneTreeNodes() { for (const cell of cells.values()) cell.state.isHidden = false; },
    };
    const funcs = ['sceneTreeChildRefs', 'sceneTreeSubtreeRefs', 'sceneTreeCellHidden', 'liveSuperpositionRootStructures',
      'storyStructureSources', 'toggleStoryStructure', 'restoreStoryStructures', 'syncStoryComparison', 'runSceneTreeAction'];
    const api = new Function(...Object.keys(deps), 'let storyIsolation;\n' + funcs.map(fn).join('\n')
      + '\nreturn { syncStoryComparison, runSceneTreeAction };')(...Object.values(deps));
    const root = document.createElement('div');
    document.body.append(root);
    const render = () => api.syncStoryComparison(root, { current: { id: snapshot.state.current } });
    const hidden = () => nodes.filter(node => cells.get(node.ref).state.isHidden).map(node => node.ref);
    const plan = { pairs: [{ poseIndex: 1 }] };
    render();
    let row = root.querySelector('.buret-story-comparison');

    row.toggleVisibility('Protein B');
    assert.deepEqual(hidden(), ['Protein B', 'label Protein B']);
    row.aligned(plan);
    row.toggleVisibility('Protein B');
    assert.deepEqual(hidden(), ['label Protein B'], 'showing aligned structure keeps stale linked label suppressed');
    row.aligned(null);
    assert.deepEqual(hidden(), [], 'resetting alignment restores previously suppressed linked label');

    row.aligned(plan);
    assert.deepEqual(hidden(), ['label Protein B']);
    row.toggleVisibility('Protein B');
    assert.deepEqual(hidden(), ['Protein B', 'label Protein B']);
    row.aligned(null);
    assert.deepEqual(hidden(), ['Protein B', 'label Protein B'], 'resetting alignment does not orphan label of manually hidden structure');
    row.toggleVisibility('Protein B');
    assert.deepEqual(hidden(), [], 're-showing structure after alignment reset restores its linked label');

    row.aligned(plan);
    assert.deepEqual(hidden(), ['label Protein B']);
    row.dispose();
    for (const cell of cells.values()) cell.state.isHidden = false;
    render();
    row = root.querySelector('.buret-story-comparison');
    assert.equal(restoredMetadata, null);
    row.toggleVisibility('Protein B');
    row.toggleVisibility('Protein B');
    assert.deepEqual(hidden(), [], 'revisiting without transform tags clears stale suppressed labels');

    row.toggleVisibility('Protein B');
    assert.deepEqual(hidden(), ['Protein B', 'label Protein B']);
    await api.runSceneTreeAction('show-all', 'Protein A');
    assert.deepEqual(hidden(), []);
    row.toggleVisibility('Protein B');
    assert.deepEqual(hidden(), ['Protein B', 'label Protein B'], 'hide still works after Scene show-all');
  } finally {
    await dom.happyDOM.close();
  }
});
