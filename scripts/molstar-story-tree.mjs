import { SortedArray } from '@molstar/core/data/int';
import { pairedCallout } from './molstar-story-callouts.mjs';

function calloutOwner(ctx, components) {
  const pair = pairedCallout(ctx?.primitives);
  if (!pair || !pair.label.text?.trim() || ctx.options?.instances) return;
  const endpoint = pair.tube[pair.endpoint];
  const cached = !Array.isArray(endpoint) && ctx.positionCache?.get(JSON.stringify(endpoint));
  const point = Array.isArray(endpoint) ? endpoint : cached?.[0] && cached[1].center;
  if (!point || point.length !== 3 || !point.every(Number.isFinite)) return;
  // PDB coordinates and authored endpoints can round independently to 0.001 Å.
  const matches = components.filter(({ structure }) =>
    (!ctx.defaultStructure || structure.root === ctx.defaultStructure.root)
      && structure.lookup3d.check(...point, 0.002));
  if (!matches.length) return;
  const owner = matches.reduce((a, b) => a.structure.elementCount <= b.structure.elementCount ? a : b);
  const inner = owner.structure;
  for (const match of matches) {
    if (match === owner) continue;
    const { structure } = match;
    if (structure.root !== inner.root || structure.elementCount === inner.elementCount) return;
    if (!inner.units.every(unit => {
      const parent = structure.unitMap.get(unit.id);
      return parent && SortedArray.isSubset(parent.elements, unit.elements);
    })) return;
  }
  return owner;
}

export function describeStoryScene(state, nodes) {
  const annotations = [];
  const components = [];
  const visit = list => list.filter(node => {
    if (node.group === 'annotations') {
      annotations.push(node);
      return false;
    }
    const cell = state.cells.get(node.ref);
    if (cell?.transform.transformer.id === 'ms-plugin.structure-component') {
      const structure = cell.obj.data;
      const source = node.label.replace(/ \(auth\)$/, '');
      const count = structure.elementCount;
      if (structure.isAtomic) node.note = count === 1 ? '1 atom' : `${count} atoms`;
      if (source !== node.label) {
        node.sourceLabel = node.label;
        node.label = /^[A-Za-z]+$/.test(source) ? `Chain ${source}` : source;
      }
      if (structure.isAtomic && node.children.length) components.push({ node, structure, labels: [] });
    }
    node.children = visit(node.children);
    return true;
  });
  const structures = visit(nodes);
  for (const annotation of annotations) {
    const ctx = state.cells.get(annotation.ref)?.obj?.data;
    const owner = calloutOwner(ctx, components);
    if (!owner) continue;
    owner.labels.push(annotation);
    annotation.linkedRef = owner.node.ref;
    annotation.marker = owner.node.value;
  }
  for (const { node, labels } of components) {
    if (labels.length !== 1) continue;
    const [annotation] = labels;
    node.linkedRef = annotation.ref;
    if (node.theme === 'mvs-multilayer' && node.value === null) continue;
    if (!node.sourceLabel?.endsWith(' (auth)') && !['All', 'Polymer', 'Ligand'].includes(node.label)) continue;
    node.detail = [node.label, node.note].filter(Boolean).join(' — ');
    node.note = node.label;
    node.label = annotation.label;
  }
  return [...structures, ...annotations];
}
