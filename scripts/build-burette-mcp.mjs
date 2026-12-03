#!/usr/bin/env node
import { spawn } from "node:child_process";
import { cp, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const pluginRoot = path.join(repoRoot, "plugins/burette-agent");
const bundleRoot = path.join(repoRoot, "packages/burette-mcp/src/burette_mcp/bundle");

await new Promise((resolve, reject) => {
  const child = spawn(
    "bun",
    [
      "build",
      path.join(pluginRoot, "mcp/server.mjs"),
      "--outdir",
      path.join(pluginRoot, "mcp/lib"),
      "--entry-naming",
      "server-bundle.mjs",
      "--chunk-naming",
      "server-chunk-[hash].mjs",
      "--target",
      "node",
      "--format",
      "esm",
      "--minify",
      "--splitting",
    ],
    { cwd: repoRoot, stdio: "inherit" },
  );
  child.on("error", reject);
  child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`bun build exited ${code}`))));
});

await mkdir(path.join(bundleRoot, "mcp/lib"), { recursive: true });
await mkdir(path.join(bundleRoot, "mcp/assets"), { recursive: true });
await mkdir(path.join(bundleRoot, ".codex-plugin"), { recursive: true });
await mkdir(path.join(bundleRoot, "preview-web"), { recursive: true });

await cp(
  path.join(pluginRoot, "mcp/lib/server-bundle.mjs"),
  path.join(bundleRoot, "mcp/lib/server-bundle.mjs"),
);
await cp(
  path.join(pluginRoot, "mcp/assets/local-viewer.html"),
  path.join(bundleRoot, "mcp/assets/local-viewer.html"),
);
await cp(
  path.join(pluginRoot, ".codex-plugin/plugin.json"),
  path.join(bundleRoot, ".codex-plugin/plugin.json"),
);
const PREVIEW_WEB_ASSETS = [
  "viewer-runtime.css",
  "molstar.css",
  "viewer-shell.js",
  "viewer-bootstrap.js",
  "molstar.js",
  "burette-agent.js",
  "trajectory-smoothing.js",
  "molstar-preset-preview-controller.js",
  "superposition-panel.js",
  "molecule-preview-interactions.js",
  "renderer-view-state.js",
  "color-picker.js",
  "sequence-panel.js",
  "native-viewer-menus.js",
  "scene-file-actions.js",
  "sdf-collection-scene.js",
  "geometry-preview.js",
  "atom-drag.js",
  "svg-sanitizer.js",
  "viewer.js",
];
for (const asset of PREVIEW_WEB_ASSETS) {
  const src = path.join(pluginRoot, "preview-web", asset);
  const info = await stat(src).catch(() => null);
  if (!info?.isFile()) throw new Error(`Missing required preview-web asset: ${src}`);
  await cp(src, path.join(bundleRoot, "preview-web", asset));
}
for (const rdkitAsset of ["rdkit/RDKit_minimal.js", "rdkit/RDKit_minimal.wasm"]) {
  const src = path.join(pluginRoot, "preview-web", rdkitAsset);
  const info = await stat(src).catch(() => null);
  if (info?.isFile()) {
    await mkdir(path.join(bundleRoot, "preview-web/rdkit"), { recursive: true });
    await cp(src, path.join(bundleRoot, "preview-web", rdkitAsset));
  }
}
console.log(`Staged burette-mcp bundle at ${bundleRoot}`);

