#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const viewer = source("PreviewExtension/Web/viewer.js");

const fn = (name) => {
  const match = viewer.match(new RegExp(`\\n  (?:async )?function ${name}\\([\\s\\S]*?\\n  \\}`, "u"));
  assert.ok(match, `Missing function: ${name}`);
  return match[0];
};

// Superposition exposes explicit reference/moving structures, contextual target
// actions, PDB pairing modes, and Mol*'s native TM-align behind one controller.
assert.match(viewer, /function alignStructureSceneEntries\(prepared, request = 'auto'\)/);
assert.match(viewer, /\['align:advanced', 'Advanced alignment…'\]/);
assert.match(viewer, /moleculeMenuNestedAction\('align:menu:to', 'Align to', references\.map\(reference =>/);
assert.match(viewer, /moleculeMenuNestedAction\(`align:menu:target:\$\{reference\.id\}`, reference\.label, \[/);
assert.match(viewer, /superpositionContextAction\(\{ method: 'auto', referenceId: reference\.id, movingIds: \[moving\.id\] \}\), 'Automatic'/);
assert.match(viewer, /superpositionContextAction\(\{ method: 'tm-align', referenceId: reference\.id, movingIds: \[moving\.id\] \}\), 'TM-align'/);
assert.match(viewer, /moleculeMenuNestedAction\('align:menu:all-to-this', 'Align all to this', \[/);
assert.match(viewer, /superpositionContextAction\(\{ method: 'auto', referenceId: moving\.id, movingIds: references\.map\(reference => reference\.id\) \}\), 'Automatic'/);
assert.match(viewer, /superpositionContextAction\(\{ method: 'tm-align', referenceId: moving\.id, movingIds: references\.map\(reference => reference\.id\) \}\), 'TM-align'/);
assert.match(viewer, /method: 'chains',[\s\S]*?\[moving\.id\]: movingChain\.id/);
assert.match(viewer, /method: 'selected-atoms',[\s\S]*?useCurrentSelection: true/);
assert.match(fn("moleculeMenuCloseSubmenus"), /_buretParentSubmenu/);
assert.match(fn("moleculeMenuNestedSubmenu"), /aria-haspopup[\s\S]*?moleculeMenuActionItem/);
assert.match(fn("molstarContextActionsPayload"), /moleculeMenuLeafActions/);
const align = fn("alignStructureSceneEntries");
// Only the paired structures have to be PDB text: a scene may also hold mmCIF
// entries the request never touches.
assert.match(align, /\[referenceIndex, \.\.\.movingIndices\]\.some\(index => !\['pdb', 'pdbqt'\]\.includes\(normalizeFormat\(poses\[index\]\?\.format\)\)\)/);
assert.match(align, /referenceIndex[\s\S]*movingIndices[\s\S]*chainIds/);
assert.match(align, /if \(method !== 'auto'\) return build\(method\)/);
assert.match(align, /return build\('atoms'\)[\s\S]*const result = build\('sequence'\)/);
assert.match(align, /resolvedMode === 'binding-site'[\s\S]*pdbLigandHeavyAtoms/);
assert.match(fn("nativeSuperpositionPlan"), /facade\.alignWithTM\(nativeEntries\)/);
assert.match(fn("nativeSuperpositionPlan"), /facade\.alignChains\(nativeEntries/);
assert.match(fn("nativeSuperpositionPlan"), /facade\.alignWithSifts/);
assert.match(fn("nativeSuperpositionPlan"), /facade\.alignAtoms/);
// Align plans each moving structure on its own and skips the ones it cannot
// align, so one ligand-only file no longer fails the whole request.
const bestEffort = fn("bestEffortSuperpositionPlan");
assert.match(bestEffort, /method === 'auto' \? \['auto', 'chains', 'tm-align'\] : \[method\]/);
assert.match(bestEffort, /movingIds: \[moving\.id\]/);
assert.match(bestEffort, /if \(!plans\.length\) throw/);
assert.match(fn("createStructureSuperpositionController"), /const plan = await bestEffortSuperpositionPlan\(entries, request, prepared\)/);

// Needleman-Wunsch keeps its guard rail and only anchors on identical residues; a
// mismatched pair that the matrix walked through would drag the fit.
const nw = fn("alignResidueSequences");
assert.match(nw, /SEQUENCE_ALIGNMENT_MAX_CELLS/);
assert.match(nw, /referenceResidues\[row - 1\]\.name === movingResidues\[column - 1\]\.name/);
assert.match(viewer, /const SEQUENCE_ALIGNMENT_MAX_CELLS = 4e6/);

// The scene mutation is one Mol* transaction and metadata only changes after it
// commits, so a failed pair cannot leave a half-superposed scene.
assert.match(fn("commitSuperpositionPlan"), /state\.updateTree\(update, \{ revertOnError: true, revertIfAborted: true \}\)/);
assert.doesNotMatch(fn("commitSuperpositionPlan"), /update\.delete\(/);
const resetSuperposition = fn("resetSuperpositionTransforms");
assert.match(resetSuperposition, /identitySuperpositionTransformParams\(\)/);
assert.match(resetSuperposition, /update\.to\(cell\)\.update\(identityParams\)/);
assert.doesNotMatch(resetSuperposition, /update\.delete\(/);
assert.match(fn("createStructureSuperpositionController"), /await commitSuperpositionPlan\(viewer, entries, plan\);\s*\n\s*result = \{ \.\.\.plan, chains: request\.chains \};\s*postHostMessage\(\{ type: 'residueViewChanged' \}\)/);
assert.match(fn("createStructureSuperpositionController"), /entriesStillLoaded[\s\S]*ensureEntries/);
// Align resolves only structures already present in the live Mol* tree.
// Re-preparing the docking scene here would restore older visibility,
// representation, and selection state before applying the transform.
assert.match(
  fn("createStructureSuperpositionController"),
  /const refreshEntries = async \(\) => \{\s*\n\s*entries = superpositionStructureEntries\(viewer, prepared\);/,
);
assert.doesNotMatch(fn("createStructureSuperpositionController"), /prepareSuperpositionScene|applyDockingSceneVisibility/);
// Scene reload and alignment ownership are exercised behaviorally by
// test-viewer-scene-recovery.mjs, including scene replacement on one viewer.
// Superposition is a transform inside the scene, not a different scene. Keying
// the docking scene on the alignment flag made the first structure step after
// Align rebuild the scene from scratch, which dropped every transform cell and
// re-focused the camera.
assert.doesNotMatch(fn("dockingSceneStateKey"), /structureAlignmentEnabled/);

// PDB subsets are addressed by atom serial. Pairing the n-th ATOM line with the
// n-th Mol* atom drifts on files where a record does not become an atom, which
// silently shifted extracted chains.
assert.match(viewer, /function molstarPdbExportPayloadForAtomSerials\(requestedSerials, fileName\)/);
assert.doesNotMatch(viewer, /molstarPdbExportPayloadForAtomIndices|molstarCurrentAtomIndicesForExport/);
const exportPayload = fn("molstarPdbExportPayloadForAtomSerials");
assert.match(exportPayload, /const serial = pdbSerialFromLine\(line\);\s*\n\s*if \(serial == null \|\| !requestedSerials\.has\(serial\)\) continue;/);
assert.doesNotMatch(exportPayload, /atomIndex\+\+/);
for (const helper of ["molstarStructureAtomSerials", "molstarChainAtomSerials", "molstarAtomSerialsFromLoci"]) {
  assert.match(fn(helper), /StructureProperties\.atom\.id\(location\)/, helper);
}

// Execute the actual fallback boundary: overlapping serials from two scene
// structures must never reach the single-source filter and report success.
{
  let structures = [{ structure: { elementCount: 9 } }], reads = 0;
  const context = {
    molstarCurrentStructuresForExport: () => structures,
    molstarCurrentAtomSerialsForExport: () => { reads++; return new Set([1, 2, 3]); },
    molstarExportFileName: () => "mini.modified.pdb",
    molstarPdbExportPayloadForAtomSerials: (serials, name) => ({ name, count: serials.size }),
  };
  const exportPdb = runInNewContext(`${fn("molstarModifiedPdbExportPayload")}\nmolstarModifiedPdbExportPayload`, context);
  assert.equal(exportPdb().count, 3);
  structures = [...structures, { structure: { elementCount: 9 } }];
  assert.throws(() => exportPdb(), /Export mmCIF to keep all structures/);
  assert.equal(reads, 1, "multi-structure failure must precede source serial collection");
}

// Separate source namespaces must stay in separate CIF blocks, including when
// names collide; never pass unrelated models to the first-model category copier.
{
  const first = { metadata: 'first' }, second = { metadata: 'second' };
  let entries = [{ name: 'same', structure: first }], emptySecond = false;
  const calls = [];
  const exportCif = runInNewContext(`${fn('molstarModifiedMmCifExportPayload')}\nmolstarModifiedMmCifExportPayload`, {
    molstarCurrentStructuresForExport: () => entries,
    molstarExportFileName: () => 'scene.cif',
    molstarExportToMmCif: () => (name, structure, binary, options) => {
      assert.ok(structure === first || structure === second);
      assert.equal(binary, false);
      assert.equal(options.copyAllCategories, true);
      calls.push(name);
      return emptySecond && structure === second ? '' : `data_${name}\n_entry.id ${structure.metadata}\n#\n`;
    },
  });
  assert.equal(exportCif().text, 'data_same\n_entry.id first\n#\n');
  entries.push({ name: 'same', structure: second });
  const combined = exportCif();
  assert.equal(combined.count, 2);
  assert.equal(new Set(calls.slice(1)).size, 2);
  assert.match(combined.text, /_entry.id first[\s\S]*data_burette_modified_structures_2\n_entry.id second/);
  emptySecond = true;
  assert.throws(exportCif, /empty mmCIF export/);
}

// A source-backed filter must not label SDF bytes as a successful PDB file.
{
  let source = { format: "sdf", data: "Water\n  Burette\n\n  3  2  0  0  0  0            999 V2000\nM  END\n" };
  const context = {
    molstarContextSourceEntryForActiveConfig: () => source,
    molstarExportFileName: () => "water.modified.pdb",
    pdbSerialFromLine: line => Number(line.slice(6, 11).trim()),
    filteredPdbConectLine: () => null,
  };
  const exportPdb = runInNewContext(`${exportPayload}\nmolstarPdbExportPayloadForAtomSerials`, context);
  assert.throws(() => exportPdb(new Set([1, 2, 3])), /Export mmCIF to keep the scene geometry/);
  const atom = "HETATM    1  O1  MOL A   1       0.000   0.000   0.000  1.00 10.00           O";
  source = { format: "pdb", data: `${atom}\nEND\n` };
  assert.equal(exportPdb(new Set([1])).text, `${atom}\nEND\n`);
}

// Split and extract reach the scene's structure even when no pick supplied one.
assert.match(fn("splitMolstarStructureIntoChains"), /molstarTargetStructureData\(target\)/);
assert.match(fn("extractMolstarChainToFile"), /molstarTargetStructureData\(target\)/);
assert.match(fn("extractMolstarSelectionToFile"), /for \(const structure of molstarCurrentStructures\(activeMolstarViewer\(\)\)\)/);

// Selection tooling remains available to other surfaces, while the context menu
// uses its top segmented control for the target scope.
assert.match(fn("molstarSelectionQuery"), /plugin\?\.query\?\.structure\?\.registry[\s\S]*label[\s\S]*includes\(needle\)/);
assert.match(viewer, /applyMolstarSelectionQuery\('whole residues'\)/);
assert.match(viewer, /applyMolstarSelectionQuery\('surrounding residues', 'add'\)/);
// Invert is an atom-level command (test:select-commands); Mol*'s inverse query widens to the picking level.
assert.match(viewer, /runMolstarSelectCommand\('invert'\)/);
assert.match(viewer, /const MOLSTAR_SELECTION_LEVELS = \[\['element', 'Atom'\], \['residue', 'Residue'\], \['chain', 'Chain'\]\]/);
assert.match(fn("setMolstarSelectionLevel"), /interactivity\.setProps\(\{ granularity: level \}\)/);
assert.match(fn("molstarContextSelectionLoci"), /const pickingLevel = target\?\.pickingLevel \|\| molstarContextMenuMode/);
assert.match(fn("molstarContextSelectionLoci"), /molstarContextPickingLevelLoci\(target, pickingLevel\)/);
assert.match(fn("molstarContextPickingLevelLoci"), /level === 'residue'[\s\S]*molstarContextResidueAtomLociForStructure/);
assert.match(fn("molstarContextPickingLevelLoci"), /level === 'chain'[\s\S]*molstarContextChainLociFromPick/);
assert.match(fn("moleculePickingLevelSubmenu"), /for \(const \[level, levelLabel\] of VIEWPORT_GRANULARITIES\)/);
assert.match(fn("moleculePickingLevelSubmenu"), /setAttribute\('role', 'menuitemradio'\)/);
assert.match(fn("moleculePickingLevelSubmenu"), /setAttribute\('aria-checked', checked \? 'true' : 'false'\)/);
assert.match(fn("molstarContextResolvedLoci"), /molstarContextMenuMode === 'molecule' \|\| !pickedAtom/);
assert.match(fn("modifyMolstarContextVisibility"), /modifyByCurrentSelection\(components, operation\)/);
assert.match(fn("modifyMolstarContextVisibility"), /selection\.fromLoci\('set', loci, false\)/);
assert.match(fn("modifyMolstarContextVisibility"), /operation === 'intersect'[\s\S]*molstarComponentIntersectsLoci/);
assert.match(fn("modifyMolstarContextVisibility"), /state\?\.updateCellState\?\.\(ref, \{ isHidden: true \}\)/);
assert.match(fn("moleculeContextMenuAction"), /modifyMolstarContextVisibility\(target, 'subtract'\)/);
assert.match(fn("moleculeContextMenuAction"), /modifyMolstarContextVisibility\(target, 'intersect'\)/);
assert.match(fn("moleculeContextMenuAction"), /action === 'view:isolate'[\s\S]*focusMolstarContextPick\(\{ \.\.\.target, loci: isolateLoci \}\)/);
// The viewport menu keeps explicit, scoped operations only.
const viewportActions = fn("molstarContextMenuActions");
for (const removed of ["view:isolate", "view:show-all", "represent:component", "molstar-action:", "analyze:surroundings", "analyze:interactions"]) {
  assert.ok(!viewportActions.includes(removed), `removed menu action still offered: ${removed}`);
}
assert.ok(viewportActions.includes("analyze:pin-environment"));
assert.match(viewportActions, /molstarSurfaceMenuAction\(target, noun\)/);
const surfaceMenu = fn("molstarSurfaceMenuAction");
assert.match(surfaceMenu, /'represent:surface-options', 'Surface of…'/);
assert.match(surfaceMenu, /\['represent:surface-ligand', 'Ligand'\]/);
assert.match(surfaceMenu, /\['represent:surface-pocket', 'Pocket \(5 Å\)'\]/);
assert.match(surfaceMenu, /\['represent:surface-residue', 'Residue'\]/);
assert.match(surfaceMenu, /\['represent:surface-chain', 'Chain'\]/);
assert.match(surfaceMenu, /\['represent:surface-protein', 'Protein'\]/);
assert.match(fn("showMolstarContextMenu"), /moleculeMenuActionItem\(entry, menu, actionTarget/);


// Typed contacts come from Mol*'s interactions representation, not from a distance
// cutoff, and the component includes the environment or it renders nothing.
const interactions = fn("addMolstarInteractionsForTarget");
assert.match(interactions, /applyMolstarSelectionQuery\('surrounding residues', 'add'\)/);
assert.match(interactions, /representation: 'interactions'/);

// Colour presets skip interactions components, whose colours are the contact types,
// and only offer pLDDT when the model actually carries a quality metric.
assert.match(fn("molstarComponentDrawsInteractions"), /type\?\.name === 'interactions'/);
assert.match(fn("molstarColourPresetComponents"), /filter\(component => !molstarComponentDrawsInteractions\(component\)\)/);
assert.match(fn("molstarStructureHasQualityAssessment"), /startsWith\('ma_qa_metric'\)/);
assert.match(fn("molstarColourPresetsForTarget"), /name === 'plddt-confidence' && !hasQuality/);

// Distance, angle, and dihedral share one arming session.
assert.match(viewer, /distance: \{ points: 2, method: 'addDistance'/);
assert.match(viewer, /angle: \{ points: 3, method: 'addAngle'/);
assert.match(viewer, /dihedral: \{ points: 4, method: 'addDihedral'/);
const measurement = fn("beginMolstarMeasurement");
assert.match(measurement, /const session = \{\s*\n\s*points: \[\]/);
assert.match(measurement, /clicks\.subscribe\(event =>/);
assert.match(measurement, /acceptPicksAt: performance\.now\(\) \+ 180/);
assert.match(measurement, /pickAt < session\.acceptPicksAt/);
assert.match(measurement, /pickAt - session\.lastPickAt < 120/);
assert.match(measurement, /session\.points\.push\(loci\)/);
assert.match(measurement, /session\.points\.length < spec\.points/);

// Explicit menu actions that change the scene are undoable through the same stack
// the structure edits use, so Cmd-Z walks them in the order they were made.
// Exports stay out because they write files without changing the scene.
assert.match(fn("captureMolstarSceneUndoSnapshot"), /kind: 'scene'[\s\S]*plugin\.state\.data\.getSnapshot\(\)/);
assert.match(fn("captureMolstarSceneUndoSnapshot"), /superposition: activeStructureAlignmentControl\?\.snapshot\?\.\(\) \|\| null/);
assert.match(fn("restoreMolstarSceneUndoSnapshot"), /plugin\.runTask\(plugin\.state\.data\.setSnapshot\(snapshot\.state\)\)/);
// Superposition is a transform inside the scene now, so the scene snapshot
// already carries it and only the control's own metadata has to be restored.
// The separate 'align' history entry existed while Align rewrote coordinates
// and reloaded the scene, and nothing produces one any more.
assert.match(fn("restoreMolstarSceneUndoSnapshot"), /restoreMetadata\?\.\(snapshot\.superposition \|\| null\)/);
assert.doesNotMatch(viewer, /kind: 'align'/);
assert.match(fn("restoreMolstarEditUndoSnapshot"), /kind === 'scene'/);
assert.match(fn("pushMolstarHistorySnapshot"), /kind !== 'scene' && !snapshot\.payload\?\.text/);
assert.match(fn("pushMolstarEditUndoSnapshot"), /pushMolstarHistorySnapshot\(molstarEditUndoStack, snapshot\)/);
const undoLabels = fn("molstarContextSceneMutationLabel");
for (const undoable of [
  "colour:",
  "analyze:interactions",
  "analyze:label",
  "analyze:surroundings",
  "represent:surface",
  "represent:component",
  "view:hide",
  "view:isolate",
  "view:show-all",
  "select:",
]) {
  assert.ok(undoLabels.includes(undoable), `scene undo should cover ${undoable}`);
}
for (const skipped of ["extract:", "split:", "save-"]) {
  assert.ok(!undoLabels.includes(skipped), `scene undo should skip ${skipped}`);
}
// A failed action leaves the scene alone, so it must not consume an undo step.
assert.match(viewer, /if \(sceneUndoSnapshot && !actionFailed\) pushMolstarEditUndoSnapshot\(sceneUndoSnapshot\)/);
// Measurements land after the last pick, not when the menu item is chosen.
assert.match(fn("beginMolstarMeasurement"), /captureMolstarSceneUndoSnapshot\(`\$\{spec\.noun\} measurement`\)[\s\S]*pushMolstarEditUndoSnapshot\(undoSnapshot\)/);
assert.match(viewer, /const SCENE_TREE_MEASUREMENT_PARAM_KEYS = new Set/);
assert.match(fn("sceneTreeMeasurementTargets"), /sceneTreeSubtreeRefs\(state, ref, children\)/);
assert.match(fn("sceneTreeMeasurementTargets"), /\['Distance', 'Angle', 'Dihedral', 'Label'\]/);
// A shared child index must preserve the inspector's subtree boundaries and
// measurement filtering. Standalone actions must see a fresh state snapshot.
const measurementContext = { SCENE_TREE_MEASUREMENT_PARAM_KEYS: new Set(['textColor', 'customText']) };
runInNewContext(['sceneTreeChildRefs', 'sceneTreeSubtreeRefs', 'sceneTreeMeasurementTargets'].map(fn).join('\n'), measurementContext);
const cell = (parent, label, params = {}) => ({ transform: { parent, params }, obj: { label } });
const cells = new Map([
  ['root', cell('root', 'Root')],
  ['group', cell('root', 'Measurements')],
  ['distance', cell('group', 'Distance', { textColor: 1 })],
  ['nested', cell('group', 'Nested')],
  ['angle', cell('nested', 'Angle', { textColor: 2 })],
  ['dihedral', cell('nested', 'Dihedral', { customText: 'angle' })],
  ['unrelated', cell('group', 'Ball & Stick', { textColor: 3 })],
  ['empty', cell('group', 'Distance')],
  ['outside', cell('root', 'Label', { customText: 'outside' })],
]);
let childIndexScans = 0;
const forEachCell = cells.forEach.bind(cells);
cells.forEach = (...args) => { childIndexScans++; return forEachCell(...args); };
const treeState = { cells };
const treeViewer = { plugin: { state: { data: treeState } } };
const childIndex = measurementContext.sceneTreeChildRefs(treeState).children;
const targets = (ref, children) => Array.from(measurementContext.sceneTreeMeasurementTargets(treeViewer, ref, children));
for (const [ref, expected] of [
  ['group', ['dihedral', 'angle', 'distance']],
  ['nested', ['dihedral', 'angle']],
  ['distance', ['distance']],
  ['outside', ['outside']],
  ['unrelated', []], ['missing', []],
]) {
  assert.deepEqual(targets(ref, childIndex), expected.map(ref => cells.get(ref)));
}
assert.equal(childIndexScans, 1, 'one index serves every row in the snapshot');
assert.deepEqual(targets('group'), targets('group', childIndex));
assert.equal(childIndexScans, 2, 'a standalone inspector gets its own index');
cells.set('new-label', cell('nested', 'Label', { customText: 'new' }));
cells.delete('angle');
assert.deepEqual(targets('group'), ['new-label', 'dihedral', 'distance'].map(ref => cells.get(ref)));
assert.deepEqual(targets('missing'), []);
assert.deepEqual(Array.from(measurementContext.sceneTreeMeasurementTargets(null, 'group')), []);
assert.match(fn('sceneTreeNodes'), /sceneTreeMeasurementTargets\(viewer, nodeRef, children\)/);

assert.match(fn("applySceneTreeMeasurementParam"), /update\.to\(targetRef\)\.update\(old => \(\{ \.\.\.old, \[entry\.key\]: value \}\)\)/);
assert.match(fn("sceneTreeMeasurementMenu"), /'geometry-color'[\s\S]*'line-size'[\s\S]*sceneTreeMeasurementText\(menu, targets\)[\s\S]*'text-color'[\s\S]*'text-size'/);
assert.match(fn("sceneTreeMeasurementText"), /const field = 'custom-text'/);

// The first level stays compact: common target actions are direct, the long
// Maestro/PyMOL toolsets use submenus, while the short visibility actions stay one
// click away and the representation editor gets the same cascading treatment.
assert.match(viewer, /\{ id: 'primary', title: 'Target', direct: true, hideTitle: true \}/);
assert.doesNotMatch(viewer, /\{ id: 'selection', title: 'Selection'/);
assert.match(viewer, /\{ id: 'view', title: 'Visibility', direct: true, breakBefore: true \}/);
assert.match(viewer, /\{ id: 'represent', title: 'Appearance', direct: true, breakBefore: true \}/);
assert.match(viewer, /\{ id: 'analyze', title: 'Analyze', rootLabel: 'Tools', breakBefore: true \}/);
assert.match(viewer, /\{ id: 'export', title: 'Export' \}/);
assert.doesNotMatch(viewer, /\{ id: 'appearance', title: 'Appearance'/);
assert.match(viewer, /\{ id: 'align', title: 'Align' \}/);
assert.match(viewer, /\{ id: 'danger', title: 'Delete', direct: true, destructive: true, hideTitle: true, breakBefore: true \}/);
assert.match(fn("showMolstarContextMenu"), /const actionTarget = \{ \.\.\.menuTarget, pickingLevel: mode \}/);
assert.match(fn("showMolstarContextMenu"), /if \(!section\.hideTitle\)[\s\S]*moleculeMenuActionItem\(entry, menu, actionTarget/);
assert.match(fn("moleculeMenuSubmenu"), /aria-haspopup[\s\S]*buret-tree-menu-sub-trigger[\s\S]*buret-molecule-context-submenu/);
assert.match(fn("moleculeMenuRepresentationSubmenu"), /aria-haspopup[\s\S]*menu[\s\S]*sceneTreeRepresentationMenu/);
assert.match(fn("moleculeMenuRepresentationSubmenu"), /trigger\.addEventListener\('click'[\s\S]*event\.stopPropagation\(\)[\s\S]*open\(true\)/);
assert.match(fn("duplicateSceneTreeRepresentation"), /typeOverride[\s\S]*addRepresentation[\s\S]*type: nextType[\s\S]*return String\(created\?\.ref/);
assert.match(fn("moleculeMenuRepresentationTypePicker"), /Update current[\s\S]*Add another[\s\S]*typePreview\.commit[\s\S]*typePreview\.restore[\s\S]*duplicateSceneTreeRepresentation/);
assert.match(fn("moleculeMenuRepresentationTypePreview"), /kind === 'preview'[\s\S]*kind === 'restore'[\s\S]*kind === 'commit'/);
assert.match(fn("moleculeMenuRepresentationTypePicker"), /typePreview\.preview/);
assert.match(fn("moleculeMenuRepresentationTypePicker"), /typePreview\.commit/);
assert.match(fn("moleculeMenuRepresentationTypePicker"), /typePreview\.restore/);
assert.doesNotMatch(viewer, /function moleculeMenuRepresentationMode/);
assert.match(fn("moleculeMenuActionButton"), /pickingLevel: options\.pickingLevel \|\| options\.target\.pickingLevel/);
assert.match(fn("moleculeMenuActionButton"), /moleculeContextMenuAction\(action, label, target\)/);
assert.match(fn("moleculeContextMenuAction"), /const target = targetOverride \|\| molstarContextTarget\(\)/);
assert.doesNotMatch(fn("moleculeContextMenuAction"), /action === 'select'[\s\S]*activeViewer\.plugin\.selectionMode = true/);
assert.doesNotMatch(fn("moleculeContextMenuAction"), /action === 'select'[\s\S]*activeViewer\.plugin\.selectionMode = false/);
assert.match(fn("installMoleculeMenuKeyboard"), /ArrowLeft[\s\S]*stopPropagation/);
assert.match(viewer, /menu\._buretPreviousFocus = document\.activeElement/);
assert.match(viewer, /renderActions\(\);\s*\n\s*const point = \{[\s\S]*Number\.parseFloat\(menu\.style\.left\)[\s\S]*positionMolstarContextMenu/);
assert.match(fn("molstarContextMenuActions"), /VIEWPORT_GRANULARITIES\.find\(\(\[value\]\) => value === mode\)/);
assert.match(fn("molstarContextMenuActions"), /\['remove', molstarContextCanBulkDelete\(target\)/);
assert.doesNotMatch(fn("molstarContextMenuActions"), /select:level:/);
assert.match(fn("showMolstarContextMenu"), /let mode = molstarSelectionLevel\(\)/);
assert.match(fn("showMolstarContextMenu"), /moleculePickingLevelSubmenu\(menu, mode/);
assert.match(fn("showMolstarContextMenu"), /proteinScope \? 'Protein actions' : 'Molecule actions'/);
assert.match(fn("showMolstarContextMenu"), /const applyPickingLevel = levelLabel => \{\s*setMolstarSelectionLevel\(mode\)/);
assert.match(fn("showMolstarContextMenu"), /Picking level set to \$\{String\(levelLabel \|\| mode\)\.toLowerCase\(\)\}/);
assert.doesNotMatch(fn("showMolstarContextMenu"), /activeViewer\.plugin\.selectionMode = true/);
assert.doesNotMatch(fn("showMolstarContextMenu"), /selectMolstarContextPick/);
// Opening the menu and changing its radio group are observational. Only the
// explicit Select command may change the live selection.
assert.match(fn("showMolstarContextMenu"), /menu\.appendChild\(pickingLevel\);\s*\n\s*renderActions\(\)/);
assert.doesNotMatch(fn("molstarContextMenuActions"), /actions\.push\(\[`colour:/);
assert.match(fn("installMolstarContextMenu"), /document\.addEventListener\('mousedown', suppressSecondaryMouseEvent, true\)/);
assert.match(fn("installMolstarContextMenu"), /document\.addEventListener\('auxclick', suppressSecondaryMouseEvent, true\)/);
// Plain left-click behavior remains untouched by the context-menu selection
// contract; the existing sequence-selection preservation path is unchanged.
assert.doesNotMatch(fn("beginMolstarSelectionPreserve"), /molstarContextPickFromEvent/);
assert.match(fn("finishMolstarSelectionPreserve"), /restoreMolstarSelectionLociList\(preserve\.lociList\)/);
assert.match(fn("installMolstarContextMenu"), /const onPointerUp = \(event\) => \{\s*finishMolstarSelectionPreserve\(event\)/);
const group = fn("moleculeContextActionGroup");
assert.match(group, /name\.startsWith\('colour:'\)\) return 'colour'/);
assert.match(group, /name\.startsWith\('select:'\)\) return 'selection'/);
assert.match(group, /name\.startsWith\('align:'\) \|\| name === 'align-structures'\) return 'align'/);
assert.match(group, /name\.startsWith\('extract:'\) \|\| name\.startsWith\('split:'\)\) return 'export'/);

console.log("Structure operations contract tests passed");

// Hidden tree updates keep controls current without allocating invisible rows;
// opening (including after edits while closed) renders the newest snapshot.
const treeWindow = new Window();
try {
  const document = treeWindow.document;
  document.body.innerHTML = '<button id="buret-scene-tree-toggle"></button><div id="buret-viewport-rail"></div><div id="buret-scene-tree" class="hidden"><div data-buret-scene-tree-body></div></div>';
  let nodes = [{ label: 'Line' }], rowBuilds = 0, selectionUpdates = 0;
  const renderContext = {
    window: treeWindow,
    document, activeMolstarViewer: () => ({}), sceneTreeNodes: () => nodes,
    storyStructureSources: () => new Map(),
    reconcileSceneTreeExpansion() {}, updateSelectionBar: () => selectionUpdates++,
    updateSceneTreeExpandButton() {}, updateViewportCornerLayout() {},
    updateSceneTreeStoryCaption() {}, moveSceneTreeHighlight() {}, closeSceneTreeMenu() {},
    sceneTreeHoverRef: '', requestAnimationFrame: callback => callback(),
    sceneTreeNodeElement: node => { rowBuilds++; const row = document.createElement('div'); row.textContent = node.label; return row; },
  };
  runInNewContext(fn('renderSceneTree') + fn('setSceneTreeOpen'), renderContext);
  renderContext.renderSceneTree();
  assert.deepEqual([rowBuilds, selectionUpdates], [0, 1]);
  renderContext.setSceneTreeOpen(true);
  const body = document.querySelector('[data-buret-scene-tree-body]');
  assert.equal(body.textContent, 'Line');
  renderContext.setSceneTreeOpen(false);
  nodes = [{ label: 'Molecular Surface' }];
  renderContext.renderSceneTree();
  assert.equal(rowBuilds, 1);
  renderContext.setSceneTreeOpen(true);
  assert.equal(body.textContent, 'Molecular Surface');
  nodes = [];
  renderContext.renderSceneTree();
  assert.equal(body.textContent, '');
  assert.equal(document.getElementById('buret-scene-tree').getAttribute('aria-hidden'), 'true');
  assert.equal(document.getElementById('buret-scene-tree-toggle').classList.contains('hidden'), true);
} finally {
  await treeWindow.happyDOM.close();
}
