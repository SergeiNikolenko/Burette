import { ArrayTrajectory } from '@molstar/model/model/structure/trajectory';
import { pairedCallout } from './molstar-story-callouts.mjs';

export async function bindTrajectoryCallouts(plugin) {
  const structures = plugin.managers.structure?.hierarchy.current.structures;
  if (structures?.length !== 1) return;
  const [entry] = structures;
  const trajectory = entry.model?.trajectory?.cell.obj?.data;
  if (!(trajectory instanceof ArrayTrajectory) || trajectory.frameCount < 2
    || entry.model.cell.transform.params.modelIndex !== 0 || entry.transform
    || entry.cell.transform.params?.type?.name !== 'model') return;

  const state = plugin.state.data;
  const candidates = new Map();
  for (const { transform } of state.cells.values()) {
    if (transform.transformer.id !== 'mvs.mvs-inline-primitive-data'
      || transform.parent !== state.tree.root.ref || transform.dependsOn?.length) continue;
    const node = transform.params.node;
    if (!node.params.label_background_color || node.params.instances || node.custom?.molstar_mesh_params) continue;
    const pair = pairedCallout(node.children);
    const target = pair?.tube[pair.endpoint];
    if (!Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)) continue;
    const [x, y, z] = target.map(Math.fround);
    if (!candidates.has(x)) candidates.set(x, []);
    candidates.get(x).push({ transform, ...pair, y, z });
  }
  if (!candidates.size) return;

  const parent = entry.properties?.cell ?? entry.cell;
  const structure = parent.obj.data;
  const hierarchy = structure.model.atomicHierarchy;
  for (let i = 0; i < trajectory.frameCount; i++) {
    if (trajectory.getFrameAtIndex(i).atomicHierarchy !== hierarchy) return;
  }
  const { x, y, z } = structure.model.atomicConformation;
  for (const unit of structure.units) {
    if (unit.kind !== 0 || !unit.conformation.operator.isIdentity) return;
    for (const i of unit.elements) {
      const matches = candidates.get(x[i]);
      if (!matches) continue;
      for (const candidate of matches) {
        if (candidate.y === y[i] && candidate.z === z[i]) {
          candidate.atom = candidate.atom === undefined ? hierarchy.atomSourceIndex.value(i) : null;
        }
      }
    }
  }

  let tree;
  for (const group of candidates.values()) {
    for (const { transform, tube, endpoint, atom } of group) {
      if (!Number.isInteger(atom)) continue;
      const node = transform.params.node;
      const children = node.children.map(child => child.params === tube
        ? { ...child, params: { ...tube, [endpoint]: { atom_index: atom } } } : child);
      tree ??= state.tree.asTransient();
      tree.changeParent(transform.ref, parent.transform.ref);
      tree.setParams(transform.ref, { ...transform.params, node: { ...node, children } });
    }
  }
  if (tree) await plugin.runTask(state.updateTree(tree.asImmutable(), { revertOnError: true, doNotUpdateCurrent: true }));
}
