import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
// The hosted shell renders the same molecular viewer HTML; each local helper
// referenced there must be shipped by the hosted asset-copy build.
const browserDocuments = readFileSync(new URL('../apps/desktop/src/lib/browser-dev-documents.ts', import.meta.url), 'utf8');
const hostedBuild = readFileSync(new URL('../apps/burette-public-plugin/scripts/build-hosted-viewer.mjs', import.meta.url), 'utf8');
const hostedFiles = new Set(JSON.parse(`[${hostedBuild.match(/const VIEWER_FILES = \[([\s\S]*?)\];/)[1].replace(/,\s*$/, '')}]`));
const localScripts = [...browserDocuments.matchAll(/<script src="\$\{viewerAsset\("([^"]+\.js)"\)\}/g)]
  .map(match => match[1]).filter(name => name !== 'molstar.js');
for (const script of localScripts) assert.ok(hostedFiles.has(script), `Hosted viewer must ship ${script}`);
const viewerSource = readFileSync(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
const ignoredLazyScripts = new Set(['molstar.js', 'preview-config.js', 'preview-data.js']);
for (const match of viewerSource.matchAll(/loadScript\([^\n]*?['"](?:\.\/)?([a-z0-9-]+\.js)['"]/g)) {
  if (ignoredLazyScripts.has(match[1])) continue;
  assert.ok(hostedFiles.has(match[1]), `Hosted viewer must ship lazy-loaded ${match[1]}`);
}
const window = {};
vm.runInNewContext(readFileSync(new URL('../PreviewExtension/Web/scene-file-actions.js', import.meta.url), 'utf8'), { window, TextEncoder, Set, WeakMap });
const cells = new Map([['root', { transform: { parent: 'root' } }], ['protein', { transform: { parent: 'root' }, style: 'cartoon' }]]);
const removed = [];
const viewer = { plugin: { managers: { structure: { hierarchy: { current: { models: [] } } } }, state: { data: { cells, build: () => ({ delete(ref) { removed.push(ref); return this; }, async commit() { removed.forEach(ref => cells.delete(ref)); } }) } } } };
const camera = { position: [10, 20, 30], target: [0, 0, 0] };
let restored;
const loaded = [];
const context = { capture: () => camera, restore: (_, value) => { restored = value; }, load: async (_, source) => {
  loaded.push(source);
  cells.set(source.path, { transform: { parent: 'root' } });
  if (source.path === '/broken.cif') throw new Error('parse failed');
} };
const source = path => ({ path, format: 'pdb', data: 'ATOM', label: path });
const result = await window.BuretteSceneFiles.append(viewer, { sources: [source('/ligand.pdb')], existingPaths: ['/protein.pdb'] }, context);
assert.equal(result.result.added, 1);
assert.equal(cells.get('protein').style, 'cartoon');
assert.equal(restored, camera);
await assert.rejects(window.BuretteSceneFiles.append(viewer, { sources: [source('/ligand.pdb')] }, context), /already in this scene/);
await assert.rejects(window.BuretteSceneFiles.append(viewer, { sources: [source('/new.pdb'), source('/broken.cif')] }, context), /parse failed/);
assert.deepEqual([...cells.keys()], ['root', 'protein', '/ligand.pdb']);
assert.equal(restored, camera);
await window.BuretteSceneFiles.append(viewer, { sources: [source('/new.pdb')] }, context);
assert.ok(cells.has('/new.pdb'), 'failed imports must not poison duplicate detection');
console.log('Scene file imports preserve existing objects and camera, reject duplicates, and roll back partial imports');

// Deleting a structure in the scene tree frees its file: it can be added again
// and the host no longer counts it when the scene is rebuilt.
const ROOT = '-=root=-';
const liveCells = new Map([[ROOT, { transform: { parent: ROOT } }], ['p', { transform: { parent: ROOT }, obj: { label: 'protein.pdb' } }]]);
const liveViewer = { plugin: { managers: { structure: { hierarchy: { current: { models: [] } } } }, state: { data: { tree: { root: { ref: ROOT } }, cells: liveCells } } } };
const liveContext = { ...context, load: async (_, item) => { liveCells.set(item.path, { transform: { parent: ROOT }, obj: { label: item.path.split('/').pop() } }); } };
await window.BuretteSceneFiles.append(liveViewer, { sources: [source('/run/ligand.pdb')], existingPaths: ['/run/protein.pdb'] }, liveContext);
await assert.rejects(window.BuretteSceneFiles.append(liveViewer, { sources: [source('/run/ligand.pdb')] }, liveContext), /already in this scene/);
liveCells.delete('/run/ligand.pdb');
assert.deepEqual(window.BuretteSceneFiles.livePaths(liveViewer, ['/run/protein.pdb', '/run/ligand.pdb']), ['/run/protein.pdb']);
assert.equal((await window.BuretteSceneFiles.append(liveViewer, { sources: [source('/run/ligand.pdb')] }, liveContext)).result.added, 1);
for (const ref of [...liveCells.keys()]) if (ref !== ROOT) liveCells.delete(ref);
assert.equal(window.BuretteSceneFiles.livePaths(liveViewer, ["/run/protein.pdb", "/run/ligand.pdb"]).length, 0);
console.log('Structures deleted in the scene tree can be imported again');

// Grid records use names for display, but names cannot identify rows or sources.
const gridSource = readFileSync('PreviewExtension/Web/grid-viewer.js', 'utf8');
function gridFunction(name) {
  const start = gridSource.indexOf(`  function ${name}(`);
  assert.ok(start >= 0);
  const end = gridSource.indexOf('\n  function ', start + 1);
  return gridSource.slice(start, end);
}
const rows = [{ index: 0, name: 'Ligand', molblock: 'pose 1' }, { index: 1, name: 'Ligand', molblock: 'pose 2' }];
const gridState = { selected: new Set([0, 1]), remoteMode: false, all: rows };
const recordsForRow = new Function('state', 'rowReactionText', 'serializeSdfRows', `
  ${['gridDragRecordsForRow', 'gridDragRecord', 'safeStructureFileStem'].map(gridFunction).join('\n')}
  return gridDragRecordsForRow;
`)(gridState, () => '', selected => selected[0].molblock);
const records = recordsForRow(rows[0], 'collection-a');
assert.equal(new Set(records.map(record => record.path)).size, 2);
assert.deepEqual(recordsForRow(rows[0], 'collection-a'), records);
assert.notEqual(recordsForRow(rows[0], 'collection-b')[0].path, records[0].path);
assert.deepEqual(records.map(record => record.path.split('/').pop()), ['ligand.sdf', 'ligand.sdf']);
assert.deepEqual(recordsForRow(rows[0]).map(record => record.path), ['ligand.sdf', 'ligand.sdf']);
const imports = records.map(record => ({ path: record.path, data: record.text, format: record.inputExtension }));
assert.equal((await window.BuretteSceneFiles.append(viewer, { sources: imports }, context)).result.added, 2);
await assert.rejects(window.BuretteSceneFiles.append(viewer, { sources: [imports[0]] }, context), /already in this scene/);
console.log('Same-name grid poses import separately with stable source-scoped identities');

await window.BuretteSceneFiles.append(viewer, { sources: [{ path: '/poses.sdf', format: 'sdf', data: 'poses' }] }, context);
assert.equal(loaded.at(-1).loadPreset, 'all-models', 'append must retain every ligand in an SDF collection');

// Re-dropping a folder only appends new files, without failing the whole batch.
const freshDrop = await window.BuretteSceneFiles.append(viewer, {
  sources: [source('/protein.pdb'), source('/new-from-folder.pdb'), source('/new-from-folder.pdb')],
  skipExisting: true,
}, context);
assert.equal(freshDrop.result.added, 1);
const repeatedDrop = await window.BuretteSceneFiles.append(viewer, {
  sources: [source('/new-from-folder.pdb')], skipExisting: true,
}, context);
assert.equal(repeatedDrop.result.added, 0);
assert.equal(cells.get('protein').style, 'cartoon');
assert.equal(restored, camera);
const otherCells = new Map([['root', { transform: { parent: 'root' } }]]);
const otherViewer = { plugin: { managers: { structure: { hierarchy: { current: { models: [] } } } }, state: { data: { cells: otherCells } } } };
const otherContext = { ...context, load: async (_, item) => otherCells.set(item.path, { transform: { parent: 'root' } }) };
assert.equal((await window.BuretteSceneFiles.append(otherViewer, {
  sources: [source('/new-from-folder.pdb')], skipExisting: true,
}, otherContext)).result.added, 1, 'duplicate tracking belongs to each scene');
