import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { BehaviorSubject, Subject } from 'rxjs';
import { OrderedSet } from '@molstar/core/data/int';
import { Bond, StructureElement } from '@molstar/model/model/structure';
import { ShapeGroup } from '@molstar/model/model/shape';
import { installStoryReadout } from '../scripts/molstar-story-readout.mjs';

const dom = new Window();
globalThis.document = dom.document;
const group = { params: { kind: 'label', text: 'P3-05' } };
const loci = ShapeGroup.Loci({
  sourceData: { kind: 'mvs-primitives', node: { children: [group] }, groupToNode: new Map([[0, group]]) },
  getLabel: () => 'P3-05 | First explanation | Second explanation | <b>test</b>'
}, [{ ids: OrderedSet.ofSingleton(0), instance: 0 }]);
const hit = { button: 1, current: { loci } };
const click = new BehaviorSubject(hit);
const selectionMode = new BehaviorSubject(false);
const changed = new Subject();
const snapshot = { state: { current: 'one' }, events: { changed } };
const plugin = {
  managers: { snapshot },
  behaviors: { interaction: { click, selectionMode } },
  get selectionMode() { return selectionMode.value; }
};
let annotating = false;
const dispose = installStoryReadout(plugin, {
  closeIcon: () => document.createElement('span'),
  blocked: () => annotating
});
const card = () => document.querySelector('.buret-story-readout');
try {
  assert.equal(card(), null, 'replaying the previous click must not open a card');
  click.next(hit);
  assert.deepEqual([...card().children].map(child => child.textContent), [
    'P3-05', 'First explanation', 'Second explanation', '<b>test</b>'
  ]);
  assert.equal(card().querySelector('b'), null);
  const column = (...values) => ({ value: i => values[i] });
  const unit = {
    kind: 0, elements: [0, 1], residueIndex: [0, 0], chainIndex: [0, 0],
    model: { atomicHierarchy: {
      atoms: { label_comp_id: column('GLY', 'GLY'), label_atom_id: column('N', 'CA') },
      residues: { auth_seq_id: column(12), pdbx_PDB_ins_code: column('') },
      chains: { auth_asym_id: column('A') }, atomSourceIndex: column(100, 101)
    } }
  };
  const structure = {
    customPropertyDescriptors: { hasReference: () => false },
    lookup3d: { find: () => ({ units: [unit], indices: [1], count: 1 }) }
  };
  structure.root = structure;
  const bond = Bond.Loci(structure, [Bond.Location(structure, unit, 0, structure, unit, 1)]);
  click.next({ button: 1, current: { loci: bond } });
  assert.equal(card().textContent, 'GLY 12 · Chain A · N — GLY 12 · Chain A · CA');
  const ribbon = StructureElement.Loci(structure, [{ unit, indices: OrderedSet.ofBounds(0, 2) }]);
  click.next({ button: 1, current: { loci: ribbon } });
  assert.equal(card().textContent, 'GLY 12 · Chain A');
  unit.residueIndex[1] = 1;
  click.next({ button: 1, current: { loci: ribbon } });
  assert.equal(card().textContent, '2 atoms');
  unit.residueIndex[1] = 0;
  const node = loci.shape.sourceData.node;
  const endpoint = { atom_index: 101 };
  group.params.position = [0, 0, 0];
  node.children.push({ params: { kind: 'tube', start: group.params.position, end: endpoint } });
  const cache = new Map([[JSON.stringify(endpoint), [true, { center: [0, 0, 1] }]]]);
  plugin.state = { data: { cells: [{ obj: { data: { node, defaultStructure: structure, positionCache: cache } } }] } };
  plugin.managers.structure = { hierarchy: { current: { structures: [{ cell: { obj: { data: structure } } }] } } };
  click.next(hit);
  assert.equal(card().querySelector('p').textContent, 'First explanation');
  assert.match(card().textContent, /GLY 12 · Chain A · CA/);
  unit.model.atomicHierarchy.atomSourceIndex = column(100, 102);
  click.next(hit);
  assert.doesNotMatch(card().textContent, /GLY/);
  changed.next();
  assert.ok(card());
  snapshot.state.current = 'two';
  changed.next();
  assert.equal(card(), null);
  annotating = true;
  click.next(hit);
  assert.equal(card(), null);
  annotating = false;
  click.next(hit);
  selectionMode.next(true);
  click.next(hit);
  assert.equal(card(), null);
  selectionMode.next(false);
  click.next({ ...hit, modifiers: { shift: true } });
  click.next({ ...hit, button: 2 });
  for (const props of [{ snapshotKey: 'two' }, { markdownCommands: { jump: true } }]) {
    click.next({ ...hit, current: { loci, repr: { props } } });
    assert.equal(card(), null);
  }
  click.next(hit);
  card().querySelector('button').click();
  assert.equal(card(), null);
  click.next(hit);
  document.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(card(), null);
  click.next(hit);
  click.next({ button: 1, current: { loci: { kind: 'empty-loci' } } });
  assert.equal(card(), null);
  const tree = document.createElement('aside');
  tree.id = 'buret-scene-tree';
  tree.innerHTML = '<div class="buret-tree-row" data-ref="tag"><button class="buret-tree-trigger">P3-05</button></div>';
  document.body.append(tree);
  const button = tree.querySelector('button');
  plugin.state.data.cells = new Map([['tag', { obj: { data: { node } } }]]);
  node.params = { tooltip: 'P3-05 | Short explanation | Extra details' };
  button.focus();
  assert.equal(card().textContent, 'P3-05Short explanation');
  assert.equal(button.getAttribute('aria-describedby'), card().id);
  button.blur();
  assert.equal(button.hasAttribute('aria-describedby'), false);
  assert.equal(card(), null);
  node.params.tooltip = null;
  button.focus();
  assert.equal(card(), null, 'no stock description when there is no authored tooltip');
  button.blur();
  tree.remove();
  click.next(hit);
} finally {
  dispose();
  click.next(hit);
  assert.equal(card(), null);
  assert.equal([click, selectionMode, changed].some(event => event.observed), false);
  await dom.happyDOM.close();
  delete globalThis.document;
}
console.log('Story readout handles exact picks, navigation, selection, annotation, dismissal and teardown.');
