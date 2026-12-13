import { OrderedSet } from '@molstar/core/data/int';
import { Loci } from '@molstar/model/model/loci';
import { StructureElement, StructureProperties as Props, Unit } from '@molstar/model/model/structure';
import { MVSAnnotationTooltipsLabelProvider } from '@molstar/mvs/components/annotation-tooltips-prop';
import { CustomTooltipsLabelProvider } from '@molstar/mvs/components/custom-tooltips-prop';
import { pairedCallout, pickStoryCallout } from './molstar-story-callouts.mjs';

function atomLoci(structure, unit, index) {
  return StructureElement.Loci(structure, [{ unit, indices: OrderedSet.ofSingleton(index) }]);
}

function calloutAtom(plugin, node, pair) {
  const endpoint = pair?.tube[pair.endpoint];
  let point = endpoint;
  let owner;
  if (Number.isInteger(endpoint?.atom_index)) {
    for (const cell of plugin.state.data.cells.values()) {
      const ctx = cell.obj?.data;
      if (ctx?.node !== node || !ctx.defaultStructure) continue;
      const cached = ctx.positionCache?.get(JSON.stringify(endpoint));
      if (!cached?.[0]) return;
      point = cached[1].center;
      owner = ctx.defaultStructure.root;
      break;
    }
  }
  if (point?.length !== 3 || !point.every(Number.isFinite)) return;
  let hit;
  for (const entry of plugin.managers.structure.hierarchy.current.structures) {
    const structure = entry.cell.obj?.data;
    if (owner && structure?.root !== owner) continue;
    const result = structure?.lookup3d.find(...point, 0.002);
    if (!result?.count) continue;
    if (hit || result.count !== 1) return;
    const unit = result.units[0];
    const index = result.indices[0];
    if (owner && unit.model.atomicHierarchy.atomSourceIndex.value(unit.elements[index]) !== endpoint.atom_index) return;
    hit = atomLoci(structure, unit, index);
  }
  return hit;
}

function storyDetails(plugin, target) {
  const fields = [];
  if (target?.kind === 'group-loci' && target.shape.sourceData?.kind === 'mvs-primitives' && target.groups.length) {
    const { node, groupToNode } = target.shape.sourceData;
    const group = OrderedSet.start(target.groups[0].ids);
    const pair = pairedCallout(node.children);
    fields.push(groupToNode.get(group)?.params.text || pair?.label.text, target.shape.getLabel(group, target.groups[0].instance));
    target = !node.params?.instances && calloutAtom(plugin, node, pair);
  }
  const bond = target?.kind === 'bond-loci' && target.bonds[0];
  const atoms = bond ? [
    atomLoci(bond.aStructure, bond.aUnit, bond.aIndex),
    atomLoci(bond.bStructure, bond.bUnit, bond.bIndex)
  ] : target?.kind === 'element-loci' ? [target] : [];
  const labels = [];
  const descriptions = [];
  for (const atom of atoms) {
    const loci = Loci.normalize(atom);
    const location = StructureElement.Loci.getFirstLocation(loci);
    if (!location || !Unit.isAtomic(location.unit)) continue;
    const count = StructureElement.Loci.size(loci);
    const { unit, indices } = loci.elements[0];
    const last = unit.elements[OrderedSet.max(indices)];
    if (loci.elements.length > 1 || unit.residueIndex[location.element] !== unit.residueIndex[last]) {
      labels.push(count + ' atoms');
      continue;
    }
    const chain = Props.chain.auth_asym_id(location);
    const number = String(Props.residue.auth_seq_id(location)) + (Props.residue.pdbx_PDB_ins_code(location) || '');
    labels.push([
      Props.residue.label_comp_id(location) + ' ' + number,
      chain && 'Chain ' + chain,
      count === 1 && Props.atom.label_atom_id(location)
    ].filter(Boolean).join(' · '));
    descriptions.push(CustomTooltipsLabelProvider.label(loci), MVSAnnotationTooltipsLabelProvider.label(loci));
  }
  fields.push(labels.join(' — '), ...descriptions);
  const lines = fields.filter(Boolean).map(text => text.slice(0, 8192)).join('\n').split(/\s+\|\s+|\r?\n/, 24);
  return Array.from(new Set(lines.map(line => line.trim()).filter(Boolean)));
}

export function installStoryReadout(plugin, { closeIcon, blocked }) {
  const { snapshot } = plugin.managers;
  const interaction = plugin.behaviors.interaction;
  let card;
  let step;
  let ready = false;
  const close = () => {
    card?.remove();
    card = null;
  };
  const dismiss = event => {
    if (event.key === 'Escape') close();
  };
  const click = interaction.click.subscribe(({ current, button: mouseButton, modifiers, page }) => {
    if (!ready || mouseButton !== 1 || Object.values(modifiers || {}).some(Boolean)) return;
    close();
    const props = current?.repr?.props;
    if (plugin.selectionMode || blocked() || props?.snapshotKey?.trim() || Object.keys(props?.markdownCommands || {}).length) return;
    const [title, ...details] = storyDetails(plugin, pickStoryCallout(plugin, page) ?? current?.loci);
    if (!title) return;
    step = snapshot.state.current;
    card = document.createElement('aside');
    card.className = 'buret-story-readout';
    card.setAttribute('aria-label', 'Structure details');
    const header = document.createElement('header');
    const heading = document.createElement('strong');
    heading.textContent = title;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'buret-tree-editor-close';
    button.setAttribute('aria-label', 'Close details');
    button.append(closeIcon());
    button.onclick = close;
    header.append(heading, button);
    card.append(header);
    for (const text of details) {
      const line = document.createElement('p');
      line.textContent = text;
      card.append(line);
    }
    document.body.append(card);
  });
  ready = true;
  const changed = snapshot.events.changed.subscribe(() => {
    if (card && step !== snapshot.state.current) close();
  });
  const selection = interaction.selectionMode.subscribe(active => { if (active) close(); });
  document.addEventListener('keydown', dismiss);
  return () => {
    close();
    document.removeEventListener('keydown', dismiss);
    click.unsubscribe();
    changed.unsubscribe();
    selection.unsubscribe();
  };
}
