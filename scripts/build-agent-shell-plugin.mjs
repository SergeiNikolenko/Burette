#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const pluginRoot = resolve(repoRoot, 'plugins/burette-agent');
const shellDist = resolve(pluginRoot, 'browser-shell-dist');
const previewWeb = resolve(pluginRoot, 'preview-web');
const mcpLibDir = resolve(pluginRoot, 'mcp/lib');
const runtimeScripts = [
  'amber_nc_preview_extract.py',
  'agent-preview.mjs',
  'agent-shell-server.mjs',
  'agent-server-process.mjs',
  'agent-server-idle.mjs',
  'model-runtime-path.mjs',
  'generated-files-root.mjs',
  'burette-agent.mjs',
  'molecular-coordinates.mjs',
  'coordinate-interchange.mjs',
  'internal-coordinates.mjs',
  'zmatrix-document.mjs',
  'zmatrix-export.mjs',
  'trajectory-frame-data.mjs',
  'workbench-agent-contract.mjs',
  'workbench-artifact.mjs',
  'burette-deep-links.mjs',
  'dev-namespace.mjs',
  'mvs-story.mjs',
  'mvs-story-templates.mjs',
];
const requiredPreviewAssets = [
  'svg-sanitizer.js',
  'viewer.js',
  'viewer-bootstrap.js',
  'viewer-shell.js',
  'viewer-runtime.css',
  'trajectory-smoothing.js',
  'molstar-preset-preview-controller.js',
  'superposition-panel.js',
  'molecule-preview-interactions.js',
  'molecule-preview-ocl.js',
  'renderer-view-state.js',
  'xyzrender-3d-editor.js',
  'color-picker.js',
  'viewer-react.js',
  'sequence-panel.js',
  'native-viewer-menus.js',
  'scene-file-actions.js',
  'geometry-preview.js',
  'polymer-pick.js',
  'atom-drag.js',
  'scene-media.js',
  'measurement-coordinate.js',
  'sdf-collection-scene.js',
  'molstar.js',
  'molstar.css',
  'mesoscale.js',
  'mesoscale.css',
  'burette-agent.js',
  'grid-viewer.js',
  'grid-ui.js',
  'grid.css',
  'openchemlib/openchemlib.js',
  'openchemlib/LICENSE',
  'rdkit/RDKit_minimal.js',
  'rdkit/RDKit_minimal.wasm',
];

await mkdir(resolve(pluginRoot, 'scripts'), { recursive: true });

for (const script of runtimeScripts) {
  await cp(resolve(repoRoot, 'scripts', script), resolve(pluginRoot, 'scripts', script));
}
if (process.argv.includes('--scripts-only')) process.exit(0);
await rm(shellDist, { recursive: true, force: true });
await rm(previewWeb, { recursive: true, force: true });
const storyTemplateAssets = resolve(pluginRoot, 'assets', 'mvs-story-templates');
await rm(storyTemplateAssets, { recursive: true, force: true });
await cp(resolve(repoRoot, 'templates', 'mvs-story'), storyTemplateAssets, { recursive: true });
// The standalone validator is generated from the same pinned source as the viewer.
await cp(resolve(repoRoot, 'scripts/mvs-schema-validator.mjs'), resolve(pluginRoot, 'scripts/mvs-schema-validator.mjs'));
// previewWeb was removed above, so a plain recursive copy mirrors the source.
await cp(resolve(repoRoot, 'PreviewExtension/Web'), previewWeb, { recursive: true });
for (const asset of requiredPreviewAssets) {
  const source = resolve(previewWeb, asset);
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) throw new Error(`Missing required preview runtime asset: ${asset}`);
}

for (const file of await readdir(mcpLibDir)) {
  if (/^server-(?:bundle|chunk)-?.*\.mjs$/u.test(file)) {
    await rm(resolve(mcpLibDir, file), { force: true });
  }
}

await run('bun', [
  'build',
  resolve(pluginRoot, 'mcp/server.mjs'),
  '--outdir',
  mcpLibDir,
  '--entry-naming',
  'server-bundle.mjs',
  '--chunk-naming',
  'server-chunk-[hash].mjs',
  '--target',
  'node',
  '--format',
  'esm',
  '--minify',
  '--splitting',
]);
for (const file of await readdir(mcpLibDir)) {
  if (!/^server-(?:bundle|chunk)-?.*\.mjs$/u.test(file)) continue;
  const outputPath = resolve(mcpLibDir, file);
  const output = await readFile(outputPath, 'utf8');
  await writeFile(outputPath, output.replace(/[ \t]+$/gmu, ''));
}

await run('bun', ['run', 'build'], {
  cwd: resolve(repoRoot, 'apps/desktop'),
  env: {
    ...process.env,
    BURETTE_AGENT_SHELL_OUT_DIR: shellDist,
    VITE_BURETTE_AGENT_SHELL: '1',
    VITE_BURETTE_WEB_ASSETS_BASE: '/__burette/runtime/',
    VITE_BURETTE_BUILD_IDENTIFIER: 'browser-agent-shell',
    VITE_BURETTE_DEV_INSTANCE: 'agent',
  },
});

function run(command, args, options) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      ...options,
      stdio: 'inherit',
    });
    child.on('error', rejectRun);
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolveRun();
        return;
      }
      rejectRun(new Error(`${command} ${args.join(' ')} failed with ${signal || code}`));
    });
  });
}
