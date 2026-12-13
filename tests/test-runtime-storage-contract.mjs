#!/usr/bin/env node
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

async function source(path) {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

async function runtimeWebFiles(dir = new URL("../PreviewExtension/Web/", import.meta.url), prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const url = new URL(entry.name, dir);
    if (entry.isDirectory()) return runtimeWebFiles(new URL(`${entry.name}/`, dir), name);
    return name;
  }));
  return files.flat().sort();
}

function storageConstants(sourceText) {
  return [...sourceText.matchAll(/const\s+([A-Z0-9_]+(?:_STORAGE_KEY|_KEY_PREFIX))\s*=\s*'([^']+)'/g)]
    .map((match) => [match[1], match[2]])
    .sort(([left], [right]) => left.localeCompare(right));
}

function sortedPairs(pairs) {
  return pairs.toSorted(([left], [right]) => left.localeCompare(right));
}

function literalStorageKeys(sourceText) {
  return [...new Set([...sourceText.matchAll(/(?:localStorage|sessionStorage)(?:\?\.)?\.(?:getItem|setItem|removeItem)\('([^']+)'/g)]
    .map((match) => match[1]))].sort();
}

const [viewer, gridViewer] = await Promise.all([
  source("PreviewExtension/Web/viewer.js"),
  source("PreviewExtension/Web/grid-viewer.js"),
]);

const storageRuntimeFiles = [];
for (const file of await runtimeWebFiles()) {
  const text = await source(`PreviewExtension/Web/${file}`);
  if (/\b(?:localStorage|sessionStorage)\b/.test(text)) storageRuntimeFiles.push(file);
}
assert.deepEqual(storageRuntimeFiles, ["grid-viewer.js", "renderer-view-state.js", "viewer.js"]);

assert.deepEqual(storageConstants(viewer), sortedPairs([
  ["MOLSTAR_OUTLINE_BRIGHTNESS_STORAGE_KEY", "buret.molstar.outlineBrightness"],
  ["SDF_CONTEXT_COLOR_STORAGE_KEY", "buret.sdf.contextColor"],
  ["SDF_CONTEXT_OPACITY_STORAGE_KEY", "buret.sdf.contextOpacity"],
  ["SDF_CONTEXT_STYLE_STORAGE_KEY", "buret.sdf.contextStyle"],
  ["SDF_POSE_MODE_STORAGE_KEY", "buret.sdf.poseMode"],
  ["VIEWER_THEME_STORAGE_KEY", "buret.viewer.theme"],
  ["XYZ_FRAME_MODE_STORAGE_KEY", "buret.xyz.frameMode"],
]));

assert.deepEqual(storageConstants(gridViewer), sortedPairs([
  ["CARD_HIDDEN_PROPERTIES_STORAGE_KEY", "buret.grid.cardHiddenProperties"],
  ["CARD_MIN_STORAGE_KEY", "buret.grid.cardMin"],
  ["CARD_RENDERER_STORAGE_KEY", "buret.grid.cardRenderer"],
  ["CLUSTER_CUTOFF_STORAGE_KEY", "buret.grid.clusterCutoff"],
  ["CONFORMER_VARIANT_STORAGE_KEY", "buret.grid.conformerVariant"],
  ["GRID_VIEW_MODE_STORAGE_KEY", "buret.grid.viewMode"],
  ["HYDROGEN_DISPLAY_STORAGE_KEY", "buret.grid.hydrogenDisplay"],
  ["MMFF_VARIANT_STORAGE_KEY", "buret.grid.mmffVariant"],
  ["RDKIT_USE_INPUT_COORDS_STORAGE_KEY", "buret.grid.rdkitUseInputCoords"],
  ["XYZRENDER_USE_3D_COORDS_STORAGE_KEY", "buret.grid.xyzrenderUse3DCoords"],
  ["SEMIEMPIRICAL_METHOD_STORAGE_KEY", "buret.grid.semiempiricalMethod"],
  ["TABLE_COLUMN_WIDTHS_STORAGE_KEY", "buret.grid.tableColumnWidths"],
  ["TABLE_HIDDEN_COLUMNS_STORAGE_KEY", "buret.grid.tableHiddenColumns"],
  ["TABLE_PINNED_COLUMNS_STORAGE_KEY", "buret.grid.tablePinnedColumns"],
]));

assert.deepEqual(literalStorageKeys(viewer), [
  "buret.dockingPoseControls.position.version",
  "buret.sequence.height",
  "buret.toolbar.collapsed",
  "buret.toolbar.collapsed.version",
  "buret.toolbar.position",
  "buret.toolbar.position.version",
  "buret.viewportRail.position",
  "buret.viewportRail.position.version",
]);
assert.deepEqual(literalStorageKeys(gridViewer), []);

assert.match(viewer, /function dockingPosePositionStorageKey\(root\)/);
assert.match(viewer, /\? 'buret\.molstarStoryControls\.position'/);
assert.match(viewer, /: 'buret\.dockingPoseControls\.position'/);
assert.match(viewer, /return `\$\{SDF_CONTEXT_STYLE_STORAGE_KEY\}\.\$\{documentId\}`/);
assert.match(viewer, /return `\$\{SDF_CONTEXT_STYLE_STORAGE_KEY\}\.fallback-\$\{stableTextHash\(fallback\)\}`/);
assert.match(viewer, /return `\$\{SDF_CONTEXT_OPACITY_STORAGE_KEY\}\.\$\{documentId\}`/);
assert.match(viewer, /return `\$\{SDF_CONTEXT_COLOR_STORAGE_KEY\}\.\$\{documentId\}`/);
assert.doesNotMatch(viewer, /buret\.xyzrender\.popover\.open/);
assert.match(viewer, /return `buret\.structureScene\.poseMode\.\$\{documentId\}`/);
assert.match(viewer, /return `buret\.structureScene\.poseMode\.fallback-\$\{stableTextHash\(fallback\)\}`/);
assert.match(viewer, /return `buret\.docking\.poseMode\.\$\{documentId\}`/);
assert.match(viewer, /return `buret\.docking\.poseMode\.fallback-\$\{stableTextHash\(fallback\)\}`/);
assert.match(viewer, /return `burette\.dockingPose\.\$\{documentId\}`/);
assert.match(viewer, /return `burette\.dockingPose\.fallback-\$\{stableTextHash\(fallback\)\}`/);
assert.match(viewer, /return `burette\.trajectoryControl\.\$\{documentId\}`/);
assert.match(viewer, /return `burette\.trajectoryControl\.fallback-\$\{stableTextHash\(fallback\)\}`/);
assert.match(viewer, /return `\$\{trajectoryControlStorageKey\(config, prepared\)\}\.fps\.v1`/);

// Exercise the real theme setters: a theme switch keeps the canvas setting (so
// "Match theme" follows it) and Auto persists, so a later OS appearance change takes effect.
const themeFunctions = ["normalizeViewerTheme", "readStoredViewerTheme", "resolveViewerTheme", "setViewerTheme", "toggleViewerTheme"]
  .map((name) => {
    const match = viewer.match(new RegExp(`\n  function ${name}\\([\\s\\S]*?\n  \\}`, "u"));
    assert.ok(match, `missing ${name}`);
    return match[0];
  }).join("\n");
const storedThemes = new Map();
const systemTheme = { matches: false };
const themeRuntime = new Function("window", `
  let viewerTheme = 'auto', canvasBackground = 'auto', transparentBackground = false;
  const activeViewer = null, VIEWER_THEME_STORAGE_KEY = 'buret.viewer.theme';
  function applyBackgroundMode() {}
  function applyViewerBackground() {}
  function updateThemeButton() {}
  function scheduleViewerResize() {}
  function scheduleVisibleMolstarPresetPreviewRefresh() {}
  ${themeFunctions}
  return {
    toggle: toggleViewerTheme,
    stored: readStoredViewerTheme,
    state: () => ({ theme: viewerTheme, resolved: resolveViewerTheme(), canvasBackground, transparentBackground }),
  };
`)({
  matchMedia: () => systemTheme,
  localStorage: { getItem: (key) => storedThemes.get(key), setItem: (key, value) => storedThemes.set(key, value) },
});
for (const [theme, resolved] of [["light", "light"], ["dark", "dark"], ["auto", "dark"]]) {
  assert.equal(themeRuntime.toggle(), theme);
  assert.equal(themeRuntime.stored(), theme);
  assert.deepEqual(themeRuntime.state(), { theme, resolved, canvasBackground: "auto", transparentBackground: false });
}
systemTheme.matches = true;
assert.deepEqual(themeRuntime.state(), { theme: "auto", resolved: "light", canvasBackground: "auto", transparentBackground: false });

const poseFunctions = ["dockingSceneMode", "readSdfPoseMode", "poseModeStorageKey"]
  .map((name) => {
    const match = viewer.match(new RegExp(`\n  function ${name}\\([\\s\\S]*?\n  \\}`, "u"));
    assert.ok(match, `missing ${name}`);
    return match[0];
  }).join("\n");
const storedModes = new Map([["buret.sdf.poseMode", "all"], ["buret.docking.poseMode.doc-2", "all"]]);
const poseRuntime = new Function("window", `
  const SDF_POSE_MODE_STORAGE_KEY = 'buret.sdf.poseMode';
  const XYZ_FRAME_MODE_STORAGE_KEY = 'buret.xyz.frameMode';
  const normalizeFormat = value => String(value || '').toLowerCase();
  const stableTextHash = value => String(value).length;
  ${poseFunctions}
  return { read: readSdfPoseMode, key: poseModeStorageKey };
`)({
  location: { pathname: "/", search: "" },
  localStorage: { getItem: (key) => storedModes.get(key) },
});
assert.equal(poseRuntime.key({ documentId: "doc-1", format: "pdb", docking: {} }), "buret.docking.poseMode.doc-1");
assert.equal(poseRuntime.read({ documentId: "doc-1", format: "pdb", docking: { poseMode: "all" } }), "all");
assert.equal(poseRuntime.read({ documentId: "doc-2", format: "pdb", docking: { poseMode: "single" } }), "single");
assert.equal(poseRuntime.read({ documentId: "doc-2", format: "pdb", docking: {} }), "all");
assert.equal(poseRuntime.read({ documentId: "doc-1", format: "pdb", docking: {} }), "single");
assert.equal(poseRuntime.read({ documentId: "doc-3", format: "pdb", docking: { sceneMode: "structureAll", poseMode: "all" } }), "all");

console.log("runtime storage contract tests passed");
