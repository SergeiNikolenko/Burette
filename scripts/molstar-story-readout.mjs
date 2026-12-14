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
    fields.push(groupToNode.get(group)?.params.text || pair?.label.text,
      target.shape.getLabel(group, target.groups[0].instance) || pair?.tube.tooltip || node.params?.tooltip);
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
  let preview;
  let focused;
  let step;
  let ready = false;
  const close = () => {
    focused?.removeAttribute('aria-describedby');
    focused = preview = null;
    card?.remove();
    card = null;
  };
  const dismiss = event => {
    if (event.key === 'Escape') close();
  };
  const show = ([title, ...details]) => {
    if (!title) return;
    step = snapshot.state.current;
    card = document.createElement('aside');
    card.className = 'buret-story-readout';
    const header = document.createElement('header');
    const heading = document.createElement('strong');
    heading.textContent = title;
    header.append(heading);
    if (preview) {
      card.id = 'buret-story-tooltip';
      card.setAttribute('role', 'tooltip');
      focused?.setAttribute('aria-describedby', card.id);
    } else {
      card.setAttribute('aria-label', 'Structure details');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'buret-tree-editor-close';
      button.setAttribute('aria-label', 'Close details');
      button.append(closeIcon());
      button.onclick = close;
      header.append(button);
    }
    card.append(header);
    for (const text of details) {
      const line = document.createElement('p');
      line.textContent = text;
      card.append(line);
    }
    document.body.append(card);
  };
  const click = interaction.click.subscribe(({ current, button: mouseButton, modifiers, page }) => {
    if (!ready || mouseButton !== 1 || Object.values(modifiers || {}).some(Boolean)) return;
    close();
    const props = current?.repr?.props;
    if (plugin.selectionMode || blocked() || props?.snapshotKey?.trim() || Object.keys(props?.markdownCommands || {}).length) return;
    show(storyDetails(plugin, pickStoryCallout(plugin, page) ?? current?.loci));
  });
  const previewLabel = (node, trigger) => {
    if (card && !preview) return;
    if (node && (plugin.selectionMode || blocked())) node = null;
    if (node && node === preview && trigger === focused) return;
    if (preview) close();
    if (!node) return;
    const pair = pairedCallout(node.children);
    const title = pair?.label.text || node.children?.find(child => child.params?.kind === 'label')?.params.text;
    const tooltip = (pair?.tube.tooltip || node.params?.tooltip)?.trim();
    if (!title || !tooltip) return;
    const explanation = tooltip.slice(0, 1024).split(/\s+\|\s+|\r?\n/, 24).find(line => line && line !== title);
    if (!explanation) return;
    preview = node;
    focused = trigger;
    show([title, explanation]);
  };
  const input = plugin.canvas3d?.input;
  const move = input?.move?.subscribe(({ x, y, inside, onElement, buttons }) => {
    if ((card && !preview) || (focused && !onElement)) return;
    const hit = inside && onElement && !buttons && pickStoryCallout(plugin, [x, y]);
    previewLabel(hit?.shape?.sourceData?.node);
  });
  const leave = input?.leave?.subscribe(() => { if (preview && !focused) close(); });
  const focus = event => {
    const trigger = event.target.closest?.('#buret-scene-tree .buret-tree-trigger');
    const ref = trigger?.closest('.buret-tree-row')?.dataset.ref;
    const cell = ref && plugin.state.data.cells.get(ref);
    if (cell && !cell.state?.isHidden) previewLabel(cell.obj?.data?.node, trigger);
  };
  const blur = event => { if (event.target === focused) close(); };
  ready = true;
  const changed = snapshot.events.changed.subscribe(() => {
    if (card && step !== snapshot.state.current) close();
  });
  const scene = plugin.state?.data?.events?.cell?.stateUpdated?.subscribe(({ cell }) => {
    if (card && (cell.state.isHidden || cell.transform.transformer.id === 'ms-plugin.transform-structure-conformation')) close();
  });
  const selection = interaction.selectionMode.subscribe(active => { if (active) close(); });
  document.addEventListener('keydown', dismiss);
  document.addEventListener('focusin', focus);
  document.addEventListener('focusout', blur);
  return () => {
    close();
    document.removeEventListener('keydown', dismiss);
    document.removeEventListener('focusin', focus);
    document.removeEventListener('focusout', blur);
    move?.unsubscribe();
    leave?.unsubscribe();
    click.unsubscribe();
    changed.unsubscribe();
    scene?.unsubscribe();
    selection.unsubscribe();
  };
}
