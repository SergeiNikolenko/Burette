import { SortedArray } from '@molstar/core/data/int';
import { getProteinOneLetterCode } from '@molstar/model/model/sequence/constants';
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

function describeSelection(node, structure) {
  if (structure.units.length !== 1) return;
  const [unit] = structure.units;
  const first = unit.elements[0];
  const chain = unit.chainIndex[first];
  if (unit.chainIndex[unit.elements.at(-1)] !== chain) return;
  const { atoms, chains, residues } = unit.model.atomicHierarchy;
  const id = chains.auth_asym_id.value(chain);
  if (!id || id === '?' || id === '.') return;
  if (node.label === 'Polymer') {
    node.label = `Chain ${id}`;
    const count = structure.atomicResidueCount;
    node.note = count === 1 ? '1 residue' : `${count} residues`;
  } else if (structure.atomicResidueCount <= 6) {
    const names = new Map();
    for (const element of unit.elements) {
      const index = unit.residueIndex[element];
      if (names.has(index)) continue;
      const code = getProteinOneLetterCode(atoms.auth_comp_id.value(element));
      const seq = residues.auth_seq_id.value(index);
      if (code === 'X' || !Number.isInteger(seq)) return;
      names.set(index, `${code}${seq}${residues.pdbx_PDB_ins_code.value(index) || ''}`);
    }
    node.label = [...names.values()].join(' ');
    node.detail = `Chain ${id} — ${node.note}`;
    node.note = `Chain ${id}`;
  }
}

function tracesEllipse(path, ellipse) {
  const { vertices, indices } = path;
  const { major_axis: a, minor_axis: b, center } = ellipse;
  if (![a, b, center].every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))
    || ellipse.radius_major != null || ellipse.radius_minor != null || ellipse.as_circle
    || ellipse.theta_start || (ellipse.theta_end ?? 2 * Math.PI) !== 2 * Math.PI) return false;
  if (!vertices || !indices || !Math.hypot(...a) || !Math.hypot(...b)) return false;
  const n = vertices.length / 3;
  if (n < 8 || n > 4096 || indices.length !== n * 2) return false;
  for (let i = 0; i < n; i++) {
    if (indices[2 * i] !== i || indices[2 * i + 1] !== (i + 1) % n) return false;
    const angle = i * 2 * Math.PI / n;
    for (let j = 0; j < 3; j++) {
      const expected = center[j] + a[j] * Math.cos(angle) + b[j] * Math.sin(angle);
      if (!(Math.abs(vertices[3 * i + j] - expected) < 0.002)) return false;
    }
  }
  return true;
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
        node.label = (/^[A-Za-z]+$/.test(source) || (structure.atomicResidueCount > 1 && /^[A-Za-z0-9]+$/.test(source))) ? `Chain ${source}` : source;
      }
      if (structure.isAtomic && node.children.length) components.push({ node, structure, labels: [] });
    }
    node.children = visit(node.children);
    return true;
  });
  const structures = visit(nodes);
  const ellipses = new Map();
  const paths = new Map();
  for (const annotation of annotations) {
    const ctx = state.cells.get(annotation.ref)?.obj?.data;
    const shape = ctx?.primitives?.length === 1 && !ctx.options?.instances && ctx.primitives[0].params;
    if (shape?.kind === 'ellipse') ellipses.set(annotation, shape);
    if (shape?.kind === 'lines' && annotation.label === 'Lines') paths.set(annotation, shape);
    const owner = calloutOwner(ctx, components);
    if (!owner) continue;
    owner.labels.push(annotation);
    annotation.linkedRef = owner.node.ref;
    annotation.marker = owner.node.value;
  }
  for (const [row, path] of paths) {
    const matches = paths.size * ellipses.size <= 256
      ? [...ellipses].filter(([, ellipse]) => tracesEllipse(path, ellipse)) : [];
    if (matches.length === 1) row.label = `Outline — ${matches[0][0].label}`;
    else if (path.indices?.length) row.note = `${path.indices.length / 2} segments`;
  }
  for (const { node, labels, structure } of components) {
    const mixed = node.theme === 'mvs-multilayer' && node.value === null;
    const broad = structure.atomicResidueCount > 1;
    if ((labels.length !== 1 || mixed || broad) && (node.label === 'Polymer' || /^.+: \d+ residues$/.test(node.label))) {
      describeSelection(node, structure);
    }
    if (labels.length !== 1) continue;
    const [annotation] = labels;
    node.linkedRef = annotation.ref;
    if (mixed || broad) {
      node.detail = [node.detail || node.note, annotation.label].filter(Boolean).join(' — ');
      node.note = annotation.label;
      continue;
    }
    if (!node.sourceLabel?.endsWith(' (auth)') && !['All', 'Polymer', 'Ligand'].includes(node.label)) continue;
    node.detail = [node.label, node.note].filter(Boolean).join(' — ');
    node.note = node.label;
    node.label = annotation.label;
  }
  return [...structures, ...annotations];
}
