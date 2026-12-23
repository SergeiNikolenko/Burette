(function () {
  'use strict';

  const METHODS = [
    ['auto', 'Auto', 'Residue numbers first, then sequence when numbering does not overlap.'],
    ['atoms', 'Residue numbers', 'Fit matching Cα atoms by author residue number.'],
    ['sequence', 'Sequence', 'Align residue sequences, then fit matched Cα atoms.'],
    ['binding-site', 'Binding site', 'Fit reference-chain Cα atoms within 10 Å of reference ligand heavy atoms.'],
    ['chains', 'Chains', 'Use Mol* chain superposition with optional sequence guidance.'],
    ['tm-align', 'TM-align', 'Structure-based single-chain alignment with directional TM-scores.'],
    ['uniprot', 'UniProt', 'Use intersecting SIFTS UniProt residue mappings.'],
    ['selected-atoms', 'Selected atoms', 'Fit ordered atom selections from each structure.'],
  ];

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function createSelect(label, options, value) {
    const row = element('label', 'buret-superposition-field');
    row.append(element('span', '', label));
    const select = document.createElement('select');
    for (const option of options) {
      const node = document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      node.disabled = option.disabled === true;
      select.append(node);
    }
    if (value != null) select.value = String(value);
    row.append(select);
    return { row, select };
  }

  function methodDescription(method) {
    return METHODS.find(([value]) => value === method)?.[2] || '';
  }

  function methodNeedsChains(method) {
    return method !== 'uniprot' && method !== 'selected-atoms';
  }

  function formatMetric(value, digits = 2) {
    return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : '—';
  }

  function create(options) {
    let entries = Array.isArray(options.entries) ? options.entries : [];
    let busy = false;
    let aligned = false;
    let result = null;
    const root = element('aside', 'buret-superposition-panel');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'false');
    root.setAttribute('aria-label', 'Burette Superposition');
    root.tabIndex = -1;
    root.hidden = true;

    const header = element('header', 'buret-superposition-header');
    const heading = element('div');
    heading.append(element('strong', '', 'Advanced alignment'));
    const close = element('button', 'buret-superposition-close', '×');
    close.type = 'button';
    close.title = 'Close Superposition';
    close.setAttribute('aria-label', 'Close Superposition');
    header.append(heading, close);

    const body = element('div', 'buret-superposition-body');
    const referenceField = createSelect('Reference', entries.map(entry => ({ value: entry.id, label: entry.label })), entries[0]?.id);
    const moving = element('fieldset', 'buret-superposition-moving');
    const movingLegend = element('legend', '', 'Moving structures');
    moving.append(movingLegend);
    let selectedMethod = 'auto';
    const methods = options.story ? METHODS.filter(([value]) => value !== 'binding-site') : METHODS;
    const methodField = createSelect('Method', methods.map(([value, label]) => ({ value, label })), selectedMethod);
    const methodSection = element('section', 'buret-superposition-methods');
    methodSection.append(methodField.row);
    const help = element('p', 'buret-superposition-help', methodDescription(selectedMethod));
    methodSection.append(help);
    const alignSequences = element('label', 'buret-superposition-option');
    const alignSequencesInput = document.createElement('input');
    alignSequencesInput.type = 'checkbox';
    alignSequencesInput.checked = true;
    alignSequences.append(alignSequencesInput, element('span', '', 'Guide chain fit by sequence alignment'));
    methodSection.append(alignSequences);

    const resultSection = element('section', 'buret-superposition-result');
    const resultHeading = element('div', 'buret-superposition-section-title', 'Result');
    const resultBody = element('div', 'buret-superposition-result-body', 'No superposition applied.');
    resultSection.append(resultHeading, resultBody);
    resultSection.hidden = true;

    const footer = element('footer', 'buret-superposition-footer');
    const reset = element('button', 'buret-superposition-reset', 'Reset');
    reset.type = 'button';
    const apply = element('button', 'buret-superposition-apply', 'Apply');
    apply.type = 'button';
    footer.append(reset, apply);
    body.append(referenceField.row, moving, methodSection, resultSection, footer);
    root.append(header, body);
    document.body.append(root);

    function selectedReference() {
      return entries.find(entry => entry.id === referenceField.select.value) || entries[0] || null;
    }

    function selectedMovingIds() {
      return Array.from(moving.querySelectorAll('input[data-moving-id]:checked')).map(input => input.dataset.movingId);
    }

    function chainSelections() {
      const selected = {};
      for (const select of moving.querySelectorAll('select[data-chain-entry]')) {
        selected[select.dataset.chainEntry] = select.value;
      }
      const referenceChain = body.querySelector('select[data-reference-chain]');
      if (referenceChain) selected[referenceField.select.value] = referenceChain.value;
      return selected;
    }

    function chainOptions(entry) {
      return (entry?.chains || []).map(chain => ({ value: chain.id, label: chain.label }));
    }

    function renderMoving() {
      moving.replaceChildren(movingLegend);
      const reference = selectedReference();
      if (!reference) return;
      if (methodNeedsChains(selectedMethod)) {
        const chain = createSelect('Reference chain', chainOptions(reference), reference.chains?.[0]?.id);
        chain.row.classList.add('buret-superposition-reference-chain');
        chain.select.dataset.referenceChain = 'true';
        moving.append(chain.row);
      }
      for (const entry of entries) {
        if (entry.id === reference.id) continue;
        const row = element('div', 'buret-superposition-moving-row');
        const label = element('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = true;
        input.dataset.movingId = entry.id;
        label.append(input, element('span', '', entry.label));
        row.append(label);
        if (methodNeedsChains(selectedMethod)) {
          const select = document.createElement('select');
          select.dataset.chainEntry = entry.id;
          for (const option of chainOptions(entry)) {
            const node = document.createElement('option');
            node.value = option.value;
            node.textContent = option.label;
            select.append(node);
          }
          row.append(select);
        }
        moving.append(row);
      }
      refreshButtons();
    }

    function renderResult() {
      resultBody.replaceChildren();
      if (!result) {
        resultSection.hidden = true;
        return;
      }
      resultSection.hidden = false;
      const summary = element('div', 'buret-superposition-result-summary');
      const method = result.method === 'auto-native' ? 'Automatic alignment' : result.methodLabel;
      summary.append(element('strong', '', method || result.method || 'Superposition'));
      summary.append(element('span', '', `Reference: ${result.referenceLabel || '—'}`));
      resultBody.append(summary);
      if (options.onViewAlignment && result.method !== 'selected-atoms') {
        const view = element('button', 'buret-button', 'View alignment');
        view.type = 'button';
        view.addEventListener('click', options.onViewAlignment);
        resultBody.append(view);
      }
      for (const pair of result.pairs || []) {
        const row = element('div', 'buret-superposition-result-row');
        row.append(element('strong', '', pair.movingLabel || 'Moving structure'));
        const metrics = [];
        if (pair.matchedCount != null && Number.isFinite(Number(pair.matchedCount))) {
          metrics.push(`${pair.matchedCount} ${pair.matchedUnit || 'pairs'}`);
        }
        if (Number.isFinite(Number(pair.rmsdAngstrom))) {
          metrics.push(`RMSD ${formatMetric(pair.rmsdAngstrom)} Å`);
        }
        if (pair.tmScores) {
          metrics.push(`TM ${formatMetric(pair.tmScores.referenceNormalized, 4)} / ${formatMetric(pair.tmScores.movingNormalized, 4)}`);
        }
        row.append(element('span', '', metrics.join(' · ')));
        resultBody.append(row);
      }
      for (const warning of result.warnings || []) resultBody.append(element('p', 'buret-superposition-warning', warning));
    }

    function refreshButtons() {
      const movingIds = selectedMovingIds();
      apply.disabled = busy || movingIds.length === 0;
      apply.textContent = busy ? 'Applying…' : 'Apply';
      reset.disabled = busy || !aligned;
      referenceField.select.disabled = busy;
      methodField.select.disabled = busy;
      alignSequences.hidden = selectedMethod !== 'chains';
      const selected = [selectedReference(), ...entries.filter(entry => movingIds.includes(entry.id))].filter(Boolean);
      const uniprot = Array.from(methodField.select.options).find(option => option.value === 'uniprot');
      if (uniprot) {
        const available = selected.length >= 2 && selected.every(entry => entry.canUseSifts === true);
        uniprot.disabled = !available;
        uniprot.title = available ? '' : 'UniProt needs SIFTS mapping in every selected structure.';
      }
    }

    function setMethod(method) {
      if (!methods.some(([value]) => value === method)) return;
      selectedMethod = method;
      methodField.select.value = selectedMethod;
      help.textContent = methodDescription(selectedMethod);
      renderMoving();
      refreshButtons();
    }

    methodField.select.addEventListener('change', () => setMethod(methodField.select.value));
    referenceField.select.addEventListener('change', renderMoving);
    moving.addEventListener('change', refreshButtons);
    close.addEventListener('click', () => { root.hidden = true; options.onClose?.(); });
    reset.addEventListener('click', () => { Promise.resolve(options.onReset?.()).catch(() => {}); });
    apply.addEventListener('click', () => {
      const reference = selectedReference();
      if (!reference || busy) return;
      Promise.resolve(options.onApply?.({
        method: selectedMethod,
        referenceId: reference.id,
        movingIds: selectedMovingIds(),
        chains: chainSelections(),
        alignSequences: alignSequencesInput.checked,
      })).catch(() => {});
    });

    renderMoving();
    renderResult();
    refreshButtons();

    return {
      open(method) {
        if (method) setMethod(method);
        root.hidden = false;
        root.focus({ preventScroll: true });
      },
      close() { root.hidden = true; },
      destroy() { root.remove(); },
      isOpen() { return !root.hidden; },
      setBusy(value) { busy = Boolean(value); refreshButtons(); },
      setAligned(value) { aligned = Boolean(value); refreshButtons(); renderResult(); },
      setResult(value) { result = value || null; aligned = Boolean(value); refreshButtons(); renderResult(); },
      setEntries(value) {
        entries = Array.isArray(value) ? value : [];
        referenceField.select.replaceChildren();
        for (const entry of entries) {
          const option = document.createElement('option');
          option.value = entry.id;
          option.textContent = entry.label;
          referenceField.select.append(option);
        }
        renderMoving();
      },
      element: root,
    };
  }

  function storyModels({ sources, nodes, live, chains, subtree, manualHidden }) {
    const groups = [];
    for (const [ref, refs] of sources) {
      const entries = live.filter(entry => refs.has(entry.cell.transform.ref));
      const components = entries.flatMap(entry => entry.components || []).map(item => item.cell)
        .filter(cell => cell?.obj?.data && (!cell.state?.isHidden || manualHidden?.get(ref)?.includes(cell.transform.ref)));
      const label = nodes.find(node => node.ref === ref)?.label;
      const polymer = components.some(cell => cell.obj.data.polymerResidueCount >= 40);
      groups.push({ ref, entries, components, label, polymer });
    }
    if (groups.length < 2 || groups.every(group => group.entries.every(entry =>
      entry.cell.obj.data.atomicResidueCount === 1 && entry.cell.obj.data.elementCount < 20))) return null;
    const named = groups.filter(group => /\breceptor\b/i.test(group.label));
    const large = groups.filter(group => group.polymer);
    const context = named.length === 1 ? named[0] : large.length === 1 ? large[0] : null;
    let docking = false;
    if (context && context.components.length) {
      const others = groups.filter(group => group !== context);
      const chain = cell => chains(cell.obj.data).join(',');
      const alternatives = new Set(others.flatMap(group => group.components.map(chain)));
      const shared = context.components.filter(cell => cell.obj.data.polymerResidueCount >= 40);
      const parts = context.components.filter(cell => !shared.includes(cell) && alternatives.has(chain(cell)));
      if (shared.length && alternatives.size === 1 && !alternatives.has('') && parts.length &&
          !shared.some(cell => alternatives.has(chain(cell)))) {
        const refs = new Set(parts.flatMap(cell => subtree(cell.transform.ref)));
        for (const node of nodes) {
          if (node.group === 'annotations' && refs.has(node.linkedRef)) {
            for (const ref of subtree(node.ref)) refs.add(ref);
          }
        }
        sources.set(context.ref, refs);
        docking = true;
      } else if (others.length >= 2 && (named.length === 1 ||
          others.every(group => group.entries.every(entry => entry.cell.obj.data.polymerResidueCount < 40)))) {
        sources.delete(context.ref);
        docking = true;
      } else if (others.every(group => group.entries.every(entry => !entry.cell.obj.data.polymerResidueCount))) return null;
    }
    const labels = [];
    for (const [ref, refs] of sources) {
      const linked = nodes.filter(node => node.group === 'annotations' && refs.has(node.linkedRef));
      const label = linked.length === 1 ? linked[0].label : groups.find(group => group.ref === ref).label;
      labels.push(label || 'Structure ' + (labels.length + 1));
    }
    const canAlign = !docking && live.length === groups.length && groups.every(group =>
      group.entries.length === 1 && group.entries[0].cell.obj.data.polymerResidueCount >= 3);
    return { labels, docking, canAlign };
  }

  function storyComparison({ labels, docking, canAlign, choose, icon }) {
    const row = element('div', 'buret-docking-pose-toggles buret-story-comparison');
    const item = docking ? 'pose' : 'structure';
    const button = (action, label, glyph) => {
      const control = element('button', 'buret-docking-pose-' + action, glyph ? null : label);
      control.type = 'button';
      control.setAttribute('aria-label', label);
      if (glyph) control.append(icon(glyph));
      row.append(control);
      return control;
    };
    const previous = button('previous', 'Previous ' + item, 'ChevronRight');
    const select = element('select');
    select.setAttribute('aria-label', 'Choose ' + item);
    select.setAttribute('data-native-selectcontrol', '');
    ['All ' + labels.length + ' ' + item + 's', ...labels].forEach((label, i) => {
      const option = element('option', '', i ? i + ' · ' + label : label);
      option.value = String(i - 1);
      select.append(option);
    });
    row.append(select);
    const next = button('next', 'Next ' + item, 'ChevronRight');
    const all = button('all', 'All');
    if (canAlign) {
      row.alignButton = button('align', 'Align');
      row.options = button('align-options', 'Alignment options', 'SettingsSlider');
      row.options.dataset.buretAction = 'align-options';
      row.options.setAttribute('aria-haspopup', 'dialog');
    }
    let last = 0;
    row.refresh = index => {
      if (index >= 0) last = index;
      select.value = String(index);
      select.title = select.selectedOptions[0]?.textContent ?? '';
      all.classList.toggle('active', index < 0);
      all.setAttribute('aria-pressed', String(index < 0));
      all.title = index < 0 ? 'Show only ' + labels[last] : 'Show all ' + item + 's';
    };
    select.addEventListener('change', () => choose(Number(select.value)));
    previous.addEventListener('click', () => choose((Math.max(0, Number(select.value)) + labels.length - 1) % labels.length));
    next.addEventListener('click', () => choose((Number(select.value) + 1) % labels.length));
    all.addEventListener('click', () => choose(select.value === '-1' ? last : -1));
    return row;
  }

  const paintTag = 'burette-residue-profile';
  const sessions = new WeakMap();

  function readChains(plugin, fit, names, align) {
    const { StructureElement: E, StructureProperties: P } = window.molstar.lib.structure;
    const wrappers = plugin.managers.structure.hierarchy.current.structures;
    const rows = [], sites = [];
    const token = crypto.randomUUID();
    for (const [index, entry] of wrappers.entries()) {
      const structure = entry.transform?.cell.obj?.data || entry.cell.obj?.data;
      if (!structure?.polymerResidueCount) continue;
      const location = E.Location.create(structure);
      const representations = entry.components.flatMap(c => c.representations);
      const theme = representations.find(r => !r.cell.state.isHidden)?.cell.obj?.data?.repr?.theme?.color;
      const name = String(names[index] || structure.label || 'Structure ' + (index + 1)).slice(0, 80);
      const chains = window.molstar.BuretteSuperposition.polymerChains(structure);
      const chosen = fit?.chains?.[index] || chains[0]?.id;
      for (const chain of chains) {
        const residues = [];
        const loci = E.Loci.remap(chain.loci, structure);
        for (const { unit } of loci.elements) {
          if (unit.kind !== 0) continue;
          location.unit = unit;
          let current;
          for (let i = 0; i < unit.elements.length; i++) {
            location.element = unit.elements[i];
            const id = unit.residueIndex[location.element];
            if (current?.id !== id) {
              if (P.entity.type(location) !== 'polymer' || P.chain.label_asym_id(location) !== chain.labelChainId) continue;
              if (sites.length >= 6000) throw new Error('Choose a smaller scene with up to 6,000 residues.');
              const site = { id, index: sites.length, indices: [], unit, entry, structure };
              sites.push(site);
              const residue = { site: site.index, name: P.atom.label_comp_id(location),
                auth: P.residue.auth_seq_id(location), label: P.residue.label_seq_id(location),
                ins: P.residue.pdbx_PDB_ins_code(location) || '', color: theme?.color(location, false) ?? 0x808080 };
              residues.push(residue);
              current = site;
            }
            current.indices.push(i);
            if (P.atom.label_atom_id(location) === 'CA' && !residues.at(-1).point) {
              residues.at(-1).point = Array.from(unit.conformation.position(location.element, [0, 0, 0]));
            }
          }
        }
        if (!residues.length) continue;
        const rank = fit ? [fit.referenceIndex, ...fit.pairs.map(pair => pair.poseIndex)].indexOf(index) : index;
        rows.push({ name, chain: chain.authChainId, labelChain: chain.labelChainId, residues,
          rank: chain.id === chosen ? rank : -1, copy: chain.operatorName, model: chain.modelNumber });
      }
    }
    if (!rows.length) throw new Error('Open a structure containing a polymer chain.');
    const aligned = rows.filter(row => row.rank >= 0).sort((a, b) => a.rank - b.rank);
    if (aligned.length <= 32 && aligned.every(row => row.residues.length <= 2000)) {
      for (const row of aligned.slice(1)) row.trace = align(aligned[0].residues, row.residues, true);
    }
    sessions.set(plugin, { token, sites });
    return { rows, token, fitted: Boolean(fit) };
  }

  async function residueAction(plugin, action) {
    const session = sessions.get(plugin);
    if (!session || session.token !== action.token) throw new Error('Refresh the residue view for this scene.');
    const { sites } = session;
    const { StructureElement: E } = window.molstar.lib.structure;
    const hierarchy = plugin.managers.structure.hierarchy.current.structures;
    const entries = new Map(hierarchy.map(entry => [entry.cell.transform.ref, entry]));
    const checked = new Map();
    for (const site of sites) {
      if (checked.has(site.structure)) continue;
      const entry = entries.get(site.entry.cell.transform.ref);
      if ((entry?.transform?.cell.obj?.data || entry?.cell.obj?.data) !== site.structure) throw new Error('The scene changed. Refresh the residue view.');
      checked.set(site.structure, entry);
    }
    function loci(site) {
      return E.Loci(site.structure, [{ unit: site.unit, indices: Int32Array.from(site.indices) }]);
    }
    if (action.mode === 'selection') {
      const selected = new Map([...checked.keys()].map(s => [s, plugin.managers.structure.selection.getLoci(s)]));
      return { sites: sites.filter(site => E.Loci.areIntersecting(selected.get(site.structure), loci(site))).map(s => s.index) };
    }
    const interactivity = plugin.managers.interactivity;
    if (action.mode === 'hover') {
      if (sites[action.site]) interactivity.lociHighlights.highlightOnly({ loci: loci(sites[action.site]) }, false);
      else interactivity.lociHighlights.clearHighlights();
    } else if (action.mode === 'select' && sites[action.site]) {
      const ids = action.columnSites;
      if (!Array.isArray(ids) || ids.length > 32 || !ids.includes(action.site)
        || ids.some(id => !Number.isInteger(id) || !sites[id])) throw new Error('Invalid residue column.');
      interactivity.lociSelects.selectOnly({ loci: loci(sites[ids[0]]) }, false);
      for (const id of ids.slice(1)) interactivity.lociSelects.select({ loci: loci(sites[id]) }, false);
    } else if (action.mode === 'focus' && sites[action.site]) {
      plugin.managers.camera.focusLoci(loci(sites[action.site]));
    } else if (action.mode === 'paint' || action.mode === 'clear') {
      const state = plugin.state.data, update = state.build();
      const transform = window.molstar.lib.plugin.StateTransforms.Representation.OverpaintStructureRepresentation3DFromBundle;
      for (const cell of state.selectQ(q => q.root.subtree().withTransformer(transform).withTag(paintTag))) update.delete(cell);
      if (action.mode === 'paint') {
        if (!Array.isArray(action.colors) || action.colors.length > sites.length) throw new Error('Invalid residue colors.');
        const groups = new Map();
        for (const [i, color] of action.colors.entries()) {
          if (color == null) continue;
          if (!Number.isInteger(color) || color < 0 || color > 0xffffff) throw new Error('Invalid residue color.');
          const site = sites[i];
          if (!groups.has(site.structure)) groups.set(site.structure, new Map());
          const bins = groups.get(site.structure);
          if (!bins.has(color)) bins.set(color, new Map());
          if (bins.size > 64) throw new Error('Use at most 64 residue colors.');
          const units = bins.get(color);
          if (!units.has(site.unit)) units.set(site.unit, []);
          units.get(site.unit).push(...site.indices);
        }
        if (!groups.size) throw new Error('No residues to color.');
        for (const [structure, bins] of groups) {
          const layers = [...bins].map(([color, units]) => {
            const elements = [...units].map(([unit, indices]) => ({ unit, indices: Int32Array.from(indices) }));
            return { color, clear: false, bundle: E.Bundle.fromLoci(E.Loci(structure, elements)) };
          });
          for (const component of checked.get(structure).components) {
            for (const repr of component.representations) update.to(repr.cell).apply(transform, { layers }, { tags: paintTag });
          }
        }
      }
      await update.commit({ doNotUpdateCurrent: true, revertOnError: true });
    } else throw new Error('Unknown residue action.');
    return {};
  }

  window.BuretteSuperpositionPanel = Object.freeze({ readChains, residueAction, create, storyModels, storyComparison });
})();
