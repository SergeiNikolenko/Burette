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

  window.BuretteSuperpositionPanel = Object.freeze({ create, storyModels, storyComparison });
})();
