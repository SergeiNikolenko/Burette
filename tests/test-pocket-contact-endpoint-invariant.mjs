// Invariant tests for protein binding-pocket contacts, water bridges, and measurements:
// every dashed contact, water-bridge leg, or measurement endpoint rendered in either
// Burette's Mol* viewer (PreviewExtension/Web) or the MVS scene generator
// (burette-render.mjs) must terminate on an explicitly rendered atomic entity
// (ligand, polymer ball-and-stick residue, or #4DB6FF water) — never empty air or
// a bare cartoon ribbon.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { PluginContext } from '@molstar/plugin';
import { DefaultRegistry } from '@molstar/plugin/default-registry';
import { StructureElement, StructureProperties } from '@molstar/model/model/structure';
import { OrderedSet } from '@molstar/core/data/int';
import { InteractionsRepresentationProvider } from '@molstar/graphics/props/computed/representations/interactions';
import { InteractionTypeColorThemeProvider } from '@molstar/graphics/props/computed/themes/interaction-type';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const pdb7rpzPath = resolve(repoRoot, 'samples/structures/proteins/7rpz.pdb');
const pdb7rpzText = readFileSync(pdb7rpzPath, 'utf8');

function extractResiduesFromStructure(structure) {
  const residues = new Map();
  if (!structure) return residues;
  const location = StructureElement.Location.create(structure);
  for (const unit of structure.units || []) {
    location.unit = unit;
    for (let i = 0; i < unit.elements.length; i++) {
      location.element = unit.elements[i];
      const chain = String(StructureProperties.chain.auth_asym_id(location) || '');
      const seqId = Number(StructureProperties.residue.auth_seq_id(location));
      const compId = String(StructureProperties.atom.label_comp_id(location) || '');
      const entityType = String(StructureProperties.entity.type(location) || '').toLowerCase();
      const key = `${chain}:${seqId}`;
      if (!residues.has(key)) {
        residues.set(key, { key, chain, seqId, compId, entityType });
      }
    }
  }
  return residues;
}

function collectTaggedState(plugin, tag) {
  const cells = [...plugin.state.data.cells.values()].filter(cell => cell?.transform?.tags?.includes(tag));
  const components = [];
  const representations = [];
  for (const cell of cells) {
    if (cell.obj?.type?.name === 'Structure') {
      components.push({
        ref: cell.transform.ref,
        label: cell.obj.label,
        residues: extractResiduesFromStructure(cell.obj.data)
      });
    } else if (cell.transform?.transformer?.definition?.name === 'structure-representation-3d') {
      representations.push({
        ref: cell.transform.ref,
        params: cell.transform.params
      });
    }
  }
  return { cells, components, representations };
}

function unionResidues(components) {
  const out = new Map();
  for (const comp of components) {
    for (const [k, v] of comp.residues.entries()) out.set(k, v);
  }
  return out;
}

const dom = new Window({ url: 'http://localhost/' });
const prevDocument = globalThis.document;
const prevWindow = globalThis.window;
globalThis.document = dom.document;

const plugins = [];

try {
  // -------------------------------------------------------------------------
  // 1. Main Burette viewer agent runtime (PreviewExtension/Web/burette-agent.js)
  // -------------------------------------------------------------------------
  {
    const plugin = new PluginContext({ registry: DefaultRegistry, behaviors: [] });
    plugins.push(plugin);
    await plugin.init();
    plugin.representation.structure.registry.add(InteractionsRepresentationProvider);
    plugin.representation.structure.themes.colorThemeRegistry.add(InteractionTypeColorThemeProvider);
    const raw = await plugin.builders.data.rawData({ data: pdb7rpzText });
    const model = await plugin.builders.structure.createModel(await plugin.builders.structure.parseTrajectory(raw, 'pdb'));
    await plugin.builders.structure.createStructure(model);

    const mockWindow = {
      molstar: {
        lib: {
          structure: { StructureElement, StructureProperties },
          OrderedSet
        }
      },
      BuretteAgent: null
    };
    globalThis.window = mockWindow;
    const agentSource = readFileSync(resolve(repoRoot, 'PreviewExtension/Web/burette-agent.js'), 'utf8');
    new Function('window', agentSource)(mockWindow);
    assert.ok(mockWindow.BuretteAgent?.attach, 'BuretteAgent must attach to window');
    mockWindow.BuretteAgent.notifyStructureLoaded({ viewer: { plugin }, plugin, config: { format: 'pdb', filename: '7rpz.pdb' } });

    // 1a. focusLigand with showNeighborhood must render sticks for every neighborhood residue
    const focusRes = await mockWindow.BuretteAgent.run({
      command: 'focusLigand',
      args: { selector: { label_comp_id: '6IC', auth_asym_id: 'A', auth_seq_id: 202 }, showNeighborhood: true, radiusA: 4.0 }
    });
    assert.equal(focusRes.ok, true, `focusLigand failed: ${JSON.stringify(focusRes.error)}`);
    assert.ok(focusRes.result.neighborhood?.residues?.length > 0, '7rpz 6IC must have pocket neighborhood residues');
    assert.equal(
      focusRes.result.partnerResiduesDisplayed,
      focusRes.result.neighborhood.residues.length,
      'every neighborhood polymer residue must be rendered as partner sticks'
    );
    const focusPartners = collectTaggedState(plugin, 'burette-focus-pocket-partners');
    assert.ok(focusPartners.representations.some(r => r.params?.type?.name === 'ball-and-stick'),
      'focusLigand partner residues must have ball-and-stick representation');
    const focusStickKeys = unionResidues(focusPartners.components);
    for (const res of focusRes.result.neighborhood.residues) {
      const k = `${res.auth_asym_id}:${res.auth_seq_id}`;
      assert.ok(focusStickKeys.has(k), `focusLigand partner residue ${k} (${res.label_comp_id}) missing from ball-and-stick component`);
    }

    // 1b. showWaterBridges must scope interactions strictly to rendered partners + #4DB6FF waters
    const wbRes = await mockWindow.BuretteAgent.run({
      command: 'showWaterBridges',
      args: { selector: { label_comp_id: '6IC', auth_asym_id: 'A', auth_seq_id: 202 } }
    });
    assert.equal(wbRes.ok, true, `showWaterBridges failed: ${JSON.stringify(wbRes.error)}`);
    assert.ok(wbRes.result.bridgeCount >= 1, '7rpz 6IC must detect at least one water bridge');
    assert.ok(wbRes.result.partnerResidueCount >= 1, 'water-bridge partner sticks must be created');
    assert.ok(wbRes.result.bridgingWaterCount >= 1, 'bridging water representation must be created');
    assert.ok(
      wbRes.result.partnerResidues.some(r => r.auth_asym_id === 'A' && r.auth_seq_id === 34),
      '7rpz water bridge must include PRO34 (A:34)'
    );

    const wbScope = collectTaggedState(plugin, 'burette-water-bridge-candidates');
    const wbPartners = collectTaggedState(plugin, 'burette-water-bridge-partners');
    const wbWaters = collectTaggedState(plugin, 'burette-water-bridge-waters');
    assert.ok(wbScope.representations.some(r => r.params?.type?.name === 'interactions'),
      'water bridges must add interactions representation');
    assert.ok(wbPartners.representations.some(r => r.params?.type?.name === 'ball-and-stick'),
      'water-bridge partners must be rendered as ball-and-stick');
    assert.ok(wbWaters.representations.length >= 1, 'bridging waters must have explicit representation');
    for (const repr of wbWaters.representations) {
      assert.equal(repr.params?.colorTheme?.name, 'uniform', 'bridging waters must use uniform sky-blue color');
      assert.equal(repr.params?.colorTheme?.params?.value, 0x4db6ff, 'bridging waters must use Burette sky-blue #4DB6FF');
    }

    const wbScopeResidues = unionResidues(wbScope.components);
    const wbPartnerKeys = unionResidues(wbPartners.components);
    const wbWaterKeys = unionResidues(wbWaters.components);
    for (const [key, res] of wbScopeResidues.entries()) {
      if (res.entityType === 'polymer') {
        assert.ok(
          wbPartnerKeys.has(key),
          `Water-bridge interaction scope contains polymer residue ${key} (${res.compId}) without ball-and-stick representation`
        );
      } else if (res.entityType === 'water') {
        assert.ok(
          wbWaterKeys.has(key),
          `Water-bridge interaction scope contains water ${key} without #4DB6FF water representation`
        );
      }
    }
    assert.ok(wbPartnerKeys.has('A:34'), 'PRO34 (A:34) must be explicitly rendered in ball-and-stick for water bridge');

    // 1c. contacts with show: true must render sticks for every partner in interactions scope
    const contactsRes = await mockWindow.BuretteAgent.run({
      command: 'contacts',
      args: { source: { label_comp_id: '6IC', auth_asym_id: 'A', auth_seq_id: 202 }, target: { kind: 'polymer' }, radiusA: 4.0, show: true }
    });
    assert.equal(contactsRes.ok, true, `contacts(show:true) failed: ${JSON.stringify(contactsRes.error)}`);
    const contactPartners = collectTaggedState(plugin, 'burette-contact-partners');
    const contactScope = collectTaggedState(plugin, 'burette-contact-interactions');
    const contactPartnerKeys = unionResidues(contactPartners.components);
    const contactScopeResidues = unionResidues(contactScope.components);
    assert.ok(contactPartners.representations.some(r => r.params?.type?.name === 'ball-and-stick'));
    for (const res of contactsRes.result.residues) {
      const k = `${res.auth_asym_id}:${res.auth_seq_id}`;
      assert.ok(contactPartnerKeys.has(k), `Contact partner residue ${k} missing from ball-and-stick component`);
    }
    for (const [key, res] of contactScopeResidues.entries()) {
      if (res.entityType === 'polymer') {
        assert.ok(contactPartnerKeys.has(key), `Contact interactions scope leaks bare polymer residue ${key}`);
      }
    }

    // -----------------------------------------------------------------------
    // 2. Main Burette viewer (PreviewExtension/Web/viewer.js) endpoint helper
    // -----------------------------------------------------------------------
    const viewerSource = readFileSync(resolve(repoRoot, 'PreviewExtension/Web/viewer.js'), 'utf8');
    const extractFn = name => {
      const m = viewerSource.match(new RegExp(`\n  (?:async )?function ${name}\\([\\s\\S]*?\n  \\}`, 'u'));
      assert.ok(m, `Could not find function ${name} in PreviewExtension/Web/viewer.js`);
      return m[0];
    };
    const helperNames = [
      'molstarCurrentStructures',
      'molstarExportLib',
      'molstarRuntime',
      'molstarContextNumberOrUndefined',
      'molstarContextOrderedSetForEach',
      'molstarLociIsEmpty',
      'molstarContextElementLoci',
      'molstarWaterLineRepresentation',
      'molstarWaterPointRepresentation',
      'molstarWaterRepresentationFor',
      'ensureMolstarEndpointResiduesVisible'
    ];
    const { ensureMolstarEndpointResiduesVisible } = new Function(
      'activeMolstarViewer',
      'window',
      `${helperNames.map(extractFn).join('\n')}\nreturn { ensureMolstarEndpointResiduesVisible };`
    )(() => ({ plugin }), mockWindow);

    const structure = plugin.managers.structure.hierarchy.current.structures[0].cell.obj.data;
    const findResidueAtomLoci = (chain, seqId) => {
      const loc = StructureElement.Location.create(structure);
      for (const unit of structure.units) {
        loc.unit = unit;
        for (let i = 0; i < unit.elements.length; i++) {
          loc.element = unit.elements[i];
          if (
            String(StructureProperties.chain.auth_asym_id(loc)) === chain
            && Number(StructureProperties.residue.auth_seq_id(loc)) === seqId
          ) {
            return StructureElement.Loci(structure, [{ unit, indices: OrderedSet.ofSingleton(i) }]);
          }
        }
      }
      return null;
    };
    const pro34Loci = findResidueAtomLoci('A', 34);
    const hoh357Loci = findResidueAtomLoci('A', 357);
    assert.ok(pro34Loci && hoh357Loci, '7rpz.pdb must contain PRO A:34 and HOH A:357');
    const created = await ensureMolstarEndpointResiduesVisible(plugin, [pro34Loci, hoh357Loci], {
      tag: 'burette-test-endpoint-partners',
      key: 'burette-test-endpoint-partners',
      label: 'Test endpoint partners',
      replace: true
    });
    assert.equal(created, 2, 'ensureMolstarEndpointResiduesVisible must create both polymer sticks and water components (including Mol* Interval OrderedSets)');
    const epState = collectTaggedState(plugin, 'burette-test-endpoint-partners');
    const epResidues = unionResidues(epState.components);
    assert.ok(epResidues.has('A:34'), 'viewer.js endpoint helper must include PRO A:34');
    assert.ok(epResidues.has('A:357'), 'viewer.js endpoint helper must include HOH A:357');
    assert.ok(epState.representations.some(r => r.params?.type?.name === 'ball-and-stick'), 'PRO A:34 must get ball-and-stick');
    assert.ok(
      epState.representations.some(r => r.params?.colorTheme?.name === 'uniform' && r.params?.colorTheme?.params?.value === 0x4db6ff),
      'HOH A:357 must get Burette sky-blue #4DB6FF water representation'
    );
  }

  // -------------------------------------------------------------------------
  // 3. MVS scene generator invariant (burette-render.mjs) on 7rpz.pdb
  // -------------------------------------------------------------------------
  const generatorPath = '/Users/nikolenko/.agents/skills/media-studio/modules/cleanshot-studio/src/cleanshot_studio/runtime/burette-render.mjs';
  if (existsSync(generatorPath)) {
    const gen = await import(pathToFileURL(generatorPath).href);
    const info = gen.inspectStructure(pdb7rpzPath, { preferredLigandId: '6IC', cutoffA: 4.0 });
    assert.ok(info.primaryLigand && info.primaryLigand.compId === '6IC', '7rpz primary ligand must be 6IC');
    assert.ok(info.contacts.length >= 8, '7rpz must have >= 8 direct contacts');
    assert.ok(info.waterBridges.length >= 1, '7rpz must have >= 1 water bridge');

    const allAtoms = [
      ...info.polymerAtoms.map(a => ({ kind: 'polymer', chain: a.chain, seqId: a.resseq, resname: a.resname, pt: [a.x, a.y, a.z] })),
      ...info.primaryLigand.atoms.map(a => ({ kind: 'ligand', chain: info.primaryLigand.chain, seqId: info.primaryLigand.resseq, resname: info.primaryLigand.compId, pt: [a.x, a.y, a.z] })),
      ...info.waterAtoms.map(a => ({ kind: 'water', chain: a.chain, seqId: a.resseq, resname: a.resname, pt: [a.x, a.y, a.z] }))
    ];
    const matchPoint = pt => {
      let best = null;
      let bestD = Infinity;
      for (const atom of allAtoms) {
        const d = Math.hypot(atom.pt[0] - pt[0], atom.pt[1] - pt[1], atom.pt[2] - pt[2]);
        if (d < bestD) { bestD = d; best = atom; }
      }
      assert.ok(best && bestD < 0.05, `Endpoint ${JSON.stringify(pt)} did not match any atom in 7rpz.pdb (min dist ${bestD})`);
      return best;
    };

    const cases = [
      { theme: 'light', palette: 'emerald-coral', pocketResiduesMode: 'key', showPocket: true, showContacts: true, showWaterBridges: true, showMeasurements: true },
      { theme: 'dark', palette: 'obsidian-amber', pocketResiduesMode: 'key', showPocket: true, showContacts: true, showWaterBridges: true, showMeasurements: true },
      { theme: 'light', palette: 'emerald-amber', pocketResiduesMode: 'A:12', showPocket: true, showContacts: true, showWaterBridges: true, showMeasurements: false },
      { theme: 'dark', palette: 'obsidian-amber', pocketResiduesMode: 'all', showPocket: true, showContacts: true, showWaterBridges: true, showMeasurements: false },
      { theme: 'light', palette: 'emerald-coral', pocketResiduesMode: 'key', showPocket: false, showContacts: false, showWaterBridges: true, showMeasurements: false }
    ];

    for (const tc of cases) {
      const colors = gen.resolveColorScheme({ palette: tc.palette }, tc.theme);
      const { structureChildren, extraPrimitives } = gen.buildComplexStructureNodes(info, colors, {
        showPocket: tc.showPocket,
        showContacts: tc.showContacts,
        showWaterBridges: tc.showWaterBridges,
        showMeasurements: tc.showMeasurements,
        showWaters: true,
        pocketResiduesMode: tc.pocketResiduesMode
      });

      const envComp = structureChildren.find(n => n.ref === 'burette-environment');
      const renderedPolymerKeys = new Set(
        (Array.isArray(envComp?.params?.selector) ? envComp.params.selector : [])
          .map(s => `${s.auth_asym_id}:${s.auth_seq_id}`)
      );
      const waterComps = structureChildren.filter(n => n.ref === 'burette-water-bridges' || n.ref === 'burette-water-overview');
      const allWatersRendered = waterComps.some(n => n.params?.selector === 'water');
      const renderedWaterKeys = new Set();
      for (const wc of waterComps) {
        if (Array.isArray(wc.params?.selector)) {
          for (const s of wc.params.selector) renderedWaterKeys.add(`${s.auth_asym_id}:${s.auth_seq_id}`);
        }
        for (const rep of wc.children || []) {
          const colorNodes = (rep.children || []).filter(c => c.kind === 'color');
          assert.ok(colorNodes.length > 0, 'water representation must have explicit color node');
          for (const cn of colorNodes) {
            assert.equal(cn.params.color.toUpperCase(), '#4DB6FF', 'all water spheres must be sky-blue #4DB6FF');
          }
        }
      }

      let checkedEndpoints = 0;
      for (const group of extraPrimitives) {
        for (const prim of group.children || []) {
          const pts = prim.params?.kind === 'distance_measurement'
            ? [prim.params.start, prim.params.end]
            : prim.params?.kind === 'angle_measurement'
              ? [prim.params.a, prim.params.b, prim.params.c]
              : [];
          for (const pt of pts) {
            checkedEndpoints += 1;
            const atom = matchPoint(pt);
            const key = `${atom.chain}:${atom.seqId}`;
            if (atom.kind === 'polymer') {
              assert.ok(
                renderedPolymerKeys.has(key),
                `[${tc.theme}/${tc.pocketResiduesMode}] dangling ${prim.params.kind} endpoint on ${atom.resname}${atom.seqId} (${key}): residue not rendered in burette-environment sticks`
              );
            } else if (atom.kind === 'water') {
              assert.ok(
                allWatersRendered || renderedWaterKeys.has(key),
                `[${tc.theme}/${tc.pocketResiduesMode}] dangling ${prim.params.kind} endpoint on water ${key}: water not rendered`
              );
            }
          }
        }
      }
      assert.ok(checkedEndpoints > 0, `expected measurement/contact endpoints to be checked for ${JSON.stringify(tc)}`);

      if (tc.showContacts && tc.showPocket) {
        assert.ok(renderedPolymerKeys.has('A:96'), 'TYR96 (previously dropped by slice(0,6)) must be in sticks');
        assert.ok(renderedPolymerKeys.has('A:64'), 'TYR64 (previously dropped by slice(0,6)) must be in sticks');
      }
      if (tc.showWaterBridges) {
        assert.ok(renderedPolymerKeys.has('A:34'), 'PRO34 (outside 4.0 A cutoff, reached by HOH357 water bridge) must be in sticks');
      }
    }
  }

  console.log('Pocket contact, water-bridge, and measurement endpoint invariants passed across Burette viewer and burette-render.mjs.');
} finally {
  for (const plugin of plugins) plugin.dispose();
  globalThis.document = prevDocument;
  globalThis.window = prevWindow;
}

