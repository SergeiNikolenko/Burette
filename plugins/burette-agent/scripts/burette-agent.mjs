#!/usr/bin/env node
import { validateTrajectoryFrameRequest } from './trajectory-frame-data.mjs';
import { browserGeneratedFilesRoot } from './generated-files-root.mjs';
import { navigationLink, registerSessionLink } from './burette-deep-links.mjs';
import { startAgentServer, stopAgentServer, closeAgentServer, assertAgentServerAvailable } from './agent-server-process.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, delimiter, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { validateMvsDocumentFile, validateMvsStoryFile, writeMvsStoryFile } from './mvs-story.mjs';
import { instantiateMvsStoryTemplate, listMvsStoryTemplates } from './mvs-story-templates.mjs';
import { getOfficialMvsAuthoringReference } from './mvs-schema-validator.mjs';
import { convertMolecularCoordinates } from './molecular-coordinates.mjs';
import { WORKBENCH_LIMITS, validateWorkbenchRequest } from './workbench-agent-contract.mjs';
import { writeWorkbenchArtifact } from './workbench-artifact.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const agentPreviewScript = resolve(__dirname, 'agent-preview.mjs');
const agentShellServerScript = resolve(__dirname, 'agent-shell-server.mjs');
const agentShellDistDir = process.env.BURETTE_AGENT_SHELL_DIST_DIR
  ? resolve(process.env.BURETTE_AGENT_SHELL_DIST_DIR)
  : defaultAgentShellDistDir();
const browserDevGeneratedFilesRoot = browserGeneratedFilesRoot();
const apiVersion = 'burette-agent-cli/v1';
const supportedModes = new Set(['auto', 'browser-preview', 'browser-agent-shell', 'browser-dev-shell', 'desktop-app']);
const MAX_AGENT_ACTION_HISTORY = 128;
const MAX_PENDING_AGENT_ACTIONS = 64;
const MAX_ACTION_INPUT_BYTES = 256 * 1024;
const MAX_CAPTURE_EDGE = 8192;
const CAPTURE_MIME_TYPES = new Map([['png', 'image/png'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp']]);
const MODEL_FORMATS = ['glb', 'ply', 'obj', 'x3d', 'wrl', 'pov'];

function usage() {
  console.error(`Usage:
  node scripts/burette-agent.mjs open --mode auto <file> [--host 127.0.0.1]
  node scripts/burette-agent.mjs open --mode browser-preview <file> [--port 5177] [--host 127.0.0.1]
  node scripts/burette-agent.mjs open --mode browser-agent-shell <file> [--host 127.0.0.1]
  node scripts/burette-agent.mjs open --mode desktop-app <file> [--app Burette] [--session-dir /tmp/session] [--no-launch]
  node scripts/burette-agent.mjs link pdb <id> | link open <absolute-path> | link project <absolute-path>
  node scripts/burette-agent.mjs link --session-dir <desktop-agent-session>
  node scripts/burette-agent.mjs convert --file molecule.xyz --format zmat --output molecule.zmat [--overwrite]
  node scripts/burette-agent.mjs convert --file molecule.zmat --format xyz --output molecule.xyz [--overwrite]
  node scripts/burette-agent.mjs observe --url <tokenized-preview-url>
  node scripts/burette-agent.mjs observe --session-dir <desktop-agent-session>
  node scripts/burette-agent.mjs status --session-dir <session>
  node scripts/burette-agent.mjs close --session-dir <browser-session>
  node scripts/burette-agent.mjs act --url <tokenized-preview-url> '<json-action>' [--wait-ms 5000]
  node scripts/burette-agent.mjs act --session-dir <desktop-agent-session> '<json-action>' [--action-file action.json] [--stdin] [--wait-ms 5000]
  node scripts/burette-agent.mjs scene <reset-camera|hide-waters|show-waters|show-surface|color-by-chain|focus-ligand|contacts> --session-dir <session> [--wait-ms 5000]
  node scripts/burette-agent.mjs render-panel --session-dir <desktop-agent-session> --kind markdown --file /tmp/notes.md [--area right]
  node scripts/burette-agent.mjs capture --session-dir <session> | --url <url> [--output /tmp/view.png] [--width 1600 --height 1000] [--format png|jpeg|webp] [--quality 0.9] [--transparent] [--auto-crop] [--overwrite] [--wait-ms 15000]
  node scripts/burette-agent.mjs export-model --session-dir <session> | --url <url> [--format glb|ply|obj|x3d|wrl|pov] [--output /tmp/scene.glb] [--overwrite] [--wait-ms 60000]
  node scripts/burette-agent.mjs workbench --session-dir <browser-agent-shell-session> '{"operation":"observe"}' [--stdin] [--action-file request.json] [--wait-ms 15000]
  node scripts/burette-agent.mjs workbench --session-dir <session> '{"operation":"export","jobId":"wbj-…","artifact":"cube"}' [--output /tmp/result.cube] [--overwrite]
  node scripts/burette-agent.mjs story-create --spec /tmp/story.json --output /tmp/story.mvsx [--asset protein.pdb=/path/protein.pdb]
  node scripts/burette-agent.mjs story-validate --file /tmp/story.mvsx
  node scripts/burette-agent.mjs story-template-list
  node scripts/burette-agent.mjs story-template-create --template binding-site-tour --output /tmp/story.mvsx --var protein_url=protein.pdb --var ligand_url=ligand.sdf [--asset protein.pdb=/path/protein.pdb]
  node scripts/burette-agent.mjs story-schema [--schema scene|animation] [--node component]

Aliases: status=observe, action=act, render=render-panel. Use --action-file or --stdin when shell quoting JSON is inconvenient.

The CLI is the readable Burette agent contract. Auto mode starts the full
browser-agent-shell when available and falls back to browser-preview when the
shell cannot start. Browser-preview mode uses a tokenized localhost server.
Browser-agent-shell mode starts an agent-owned full Browser workspace shell.
Browser servers stop after 10 minutes without clients. Set --idle-timeout-ms
on open to change this positive timeout; close stops the entire server tree.
Desktop app mode uses an explicit file-backed local session directory passed to
the app at launch.`);
}

function parseOptions(args) {
  const out = { rest: [], assets: [], variables: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--mode') {
      out.mode = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--port') {
      out.port = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--host') {
      out.host = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--url') {
      out.url = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--session-dir') {
      out.sessionDir = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--app') {
      out.app = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--kind') {
      out.kind = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--scene') {
      out.scene = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--file') {
      out.file = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--spec') {
      out.spec = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--output') {
      out.output = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--template') {
      out.template = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--schema') {
      out.schema = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--node') {
      out.node = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--var') {
      out.variables.push(requireValue(args, index, arg));
      index += 1;
      continue;
    }
    if (arg === '--asset') {
      out.assets.push(requireValue(args, index, arg));
      index += 1;
      continue;
    }
    if (arg === '--overwrite') {
      out.overwrite = true;
      continue;
    }
    if (arg === '--width' || arg === '--height' || arg === '--quality') {
      out[arg.slice(2)] = Number(requireValue(args, index, arg));
      index += 1;
      continue;
    }
    if (arg === '--format') {
      out.format = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--transparent') {
      out.transparent = true;
      continue;
    }
    if (arg === '--auto-crop') {
      out.autoCrop = true;
      continue;
    }
    if (arg === '--area') {
      out.area = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--wait-ms') {
      out.waitMs = Number(requireValue(args, index, arg));
      index += 1;
      continue;
    }
    if (arg === '--idle-timeout-ms') {
      out.idleTimeoutMs = Number(requireValue(args, index, arg));
      index += 1;
      continue;
    }
    if (arg === '--action-file') {
      out.actionFile = requireValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === '--stdin') {
      out.stdin = true;
      continue;
    }
    if (arg === '--no-launch') {
      out.noLaunch = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      out.help = true;
      continue;
    }
    out.rest.push(arg);
  }
  return out;
}

function requireValue(args, index, flag) {
  const value = args[index + 1];
  if (!value) fail('INVALID_ARGS', `Missing value for ${flag}.`, 2);
  return value;
}

function fail(code, message, exitCode = 1, details) {
  console.error(JSON.stringify({
    ok: false,
    apiVersion,
    error: { code, message, details }
  }, null, 2));
  process.exit(exitCode);
}

async function main() {
  const [command = 'help', ...args] = process.argv.slice(2);
  const options = parseOptions(args);
  if (command === 'help' || options.help) {
    usage();
    return;
  }
  if (command === 'link') {
    const deepLink = options.sessionDir
      ? await registerSessionLink(resolve(options.sessionDir))
      : navigationLink(options.rest[0], options.rest[1] || '');
    console.log(JSON.stringify({ ok: true, apiVersion, result: { deepLink } }, null, 2));
    return;
  }
  if (command === 'convert') {
    if (options.rest.length) fail('INVALID_ARGS', 'convert accepts named options only.', 2);
    try {
      const result = await convertMolecularCoordinates(options);
      console.log(JSON.stringify({ ok: true, apiVersion, result }, null, 2));
    } catch (error) {
      fail(error?.code || 'CONVERSION_FAILED', error?.message || String(error), 1);
    }
    return;
  }
  if (command === 'open') {
    options.idleTimeoutMs ??= 10 * 60 * 1000;
    if (!Number.isSafeInteger(options.idleTimeoutMs) || options.idleTimeoutMs <= 0) {
      fail('INVALID_ARGS', '--idle-timeout-ms must be a positive integer.', 2);
    }
    await open(options);
    return;
  }
  if (command === 'close') {
    if (!options.sessionDir) fail('INVALID_ARGS', 'close requires --session-dir.', 2);
    const result = await closeAgentServer(resolve(options.sessionDir));
    console.log(JSON.stringify({ ok: true, apiVersion, result }, null, 2));
    return;
  }
  if (command === 'observe' || command === 'status') {
    await observe(options);
    return;
  }
  if (command === 'act' || command === 'action') {
    await act(options);
    return;
  }
  if (command === 'scene') {
    await scene(options);
    return;
  }
  if (command === 'render-panel' || command === 'render') {
    await renderPanel(options);
    return;
  }
  if (command === 'capture') {
    await capture(options);
    return;
  }
  if (command === 'export-model') {
    await exportModel(options);
    return;
  }
  if (command === 'workbench') {
    await workbench(options);
    return;
  }
  if (command === 'story-create') {
    await storyCreate(options);
    return;
  }
  if (command === 'story-validate') {
    await storyValidate(options);
    return;
  }
  if (command === 'story-template-list') {
    await storyTemplateList();
    return;
  }
  if (command === 'story-template-create') {
    await storyTemplateCreate(options);
    return;
  }
  if (command === 'story-schema') {
    storySchema(options);
    return;
  }
  fail('UNKNOWN_COMMAND', `Unknown command: ${command}.`, 2);
}

async function storyCreate(options) {
  if (!options.spec) fail('INVALID_ARGS', 'story-create requires --spec.', 2);
  if (!options.output) fail('INVALID_ARGS', 'story-create requires --output.', 2);
  let story;
  try {
    story = JSON.parse(await readFile(resolve(options.spec), 'utf8'));
  } catch (error) {
    fail('INVALID_STORY_SPEC', `Could not read Story spec: ${error?.message || String(error)}.`, 2);
  }
  const assets = parseAssignments(options.assets, '--asset', { resolveValues: true, valueLabel: 'local/path' });
  try {
    const result = await writeMvsStoryFile({
      story,
      outputPath: resolve(options.output),
      assets,
      overwrite: options.overwrite === true,
    });
    console.log(JSON.stringify({ ok: true, apiVersion, result }, null, 2));
  } catch (error) {
    fail(error?.code || 'STORY_CREATE_FAILED', error?.message || String(error), 1, error?.details || null);
  }
}

async function storyTemplateList() {
  try {
    const templates = await listMvsStoryTemplates();
    console.log(JSON.stringify({ ok: true, apiVersion, result: { templates, count: templates.length } }, null, 2));
  } catch (error) {
    fail(error?.code || 'STORY_TEMPLATE_LIST_FAILED', error?.message || String(error), 1, error?.details || null);
  }
}

async function storyTemplateCreate(options) {
  if (!options.template) fail('INVALID_ARGS', 'story-template-create requires --template.', 2);
  if (!options.output) fail('INVALID_ARGS', 'story-template-create requires --output.', 2);
  const variables = parseAssignments(options.variables, '--var', { valueLabel: 'value' });
  const assets = parseAssignments(options.assets, '--asset', { resolveValues: true, valueLabel: 'local/path' });
  try {
    const instantiated = await instantiateMvsStoryTemplate(options.template, variables);
    const written = await writeMvsStoryFile({
      story: instantiated.story,
      outputPath: resolve(options.output),
      assets,
      overwrite: options.overwrite === true,
    });
    console.log(JSON.stringify({
      ok: true,
      apiVersion,
      result: {
        template: instantiated.template,
        variables: instantiated.variables,
        ...written,
      },
    }, null, 2));
  } catch (error) {
    fail(error?.code || 'STORY_TEMPLATE_CREATE_FAILED', error?.message || String(error), 1, error?.details || null);
  }
}

function storySchema(options) {
  try {
    const result = getOfficialMvsAuthoringReference({
      schema: options.schema || 'scene',
      nodeKind: options.node,
    });
    console.log(JSON.stringify({ ok: true, apiVersion, result }, null, 2));
  } catch (error) {
    fail(error?.code || 'MVS_REFERENCE_FAILED', error?.message || String(error), 1, error?.details || null);
  }
}

function parseAssignments(values, flag, { resolveValues = false, valueLabel = 'value' } = {}) {
  const result = {};
  for (const value of values) {
    const separator = value.indexOf('=');
    if (separator <= 0 || separator === value.length - 1) fail('INVALID_ARGS', `${flag} must use name=${valueLabel}.`, 2);
    const name = value.slice(0, separator).trim();
    const assignedValue = value.slice(separator + 1).trim();
    if (!name || !assignedValue) fail('INVALID_ARGS', `${flag} must use name=${valueLabel}.`, 2);
    if (Object.hasOwn(result, name)) fail('INVALID_ARGS', `Duplicate ${flag} name: ${name}.`, 2);
    result[name] = resolveValues ? resolve(assignedValue) : assignedValue;
  }
  return result;
}

async function storyValidate(options) {
  if (!options.file) fail('INVALID_ARGS', 'story-validate requires --file.', 2);
  const result = await validateMvsStoryFile(resolve(options.file));
  const boundedResult = boundedStoryValidationResult(result);
  if (!result.ok) fail('STORY_INVALID', 'MolViewSpec Story validation failed.', 1, boundedResult);
  console.log(JSON.stringify({ ok: true, apiVersion, result: boundedResult }, null, 2));
}

async function validateStoryBeforeOpen(file) {
  const path = resolve(file);
  const extension = path.toLowerCase().endsWith('.mvsj') ? 'mvsj' : path.toLowerCase().endsWith('.mvsx') ? 'mvsx' : null;
  if (!extension) return;
  const documentResult = await validateMvsDocumentFile(path);
  const result = documentResult.story?.kind === 'multiple'
    ? await validateMvsStoryFile(path)
    : documentResult;
  const relativeResources = result.issues?.filter(issue => issue.code === 'RELATIVE_RESOURCE_REQUIRES_MVSX') || [];
  if (relativeResources.length > 0) {
    fail('STORY_RESOURCE_MISSING', 'Relative MVSJ resources cannot be resolved by the embedded viewer. Package them as MVSX.', 1, boundedStoryValidationResult(result));
  }
  if (!result.ok) fail('STORY_INVALID', `MolViewSpec Story validation failed for ${path}.`, 1, boundedStoryValidationResult(result));
}

function boundedStoryValidationResult(result) {
  const { story: _story, ...rest } = result || {};
  const boundList = (value, limit) => Array.isArray(value) ? value.slice(0, limit) : [];
  return {
    ...rest,
    issues: boundList(rest.issues, 50),
    warnings: boundList(rest.warnings, 50),
    resourceNames: boundList(rest.resourceNames, 50),
    bounds: {
      ...(rest.bounds || {}),
      issues: { total: rest.issues?.length || 0, returned: Math.min(rest.issues?.length || 0, 50), truncated: (rest.issues?.length || 0) > 50 },
      warnings: { total: rest.warnings?.length || 0, returned: Math.min(rest.warnings?.length || 0, 50), truncated: (rest.warnings?.length || 0) > 50 },
      resourceNames: { total: rest.resourceNames?.length || 0, returned: Math.min(rest.resourceNames?.length || 0, 50), truncated: (rest.resourceNames?.length || 0) > 50 },
    },
  };
}

async function open(options) {
  const mode = canonicalMode(options.mode || 'browser-preview');
  if (!supportedModes.has(mode)) fail('INVALID_ARGS', `Unsupported mode: ${mode}.`, 2);
  const file = options.rest[0];
  if (!file) fail('INVALID_ARGS', 'open requires a structure file path.', 2);
  await validateStoryBeforeOpen(file);
  if (mode === 'auto') {
    await openAuto(file, options);
    return;
  }
  if (mode === 'desktop-app') {
    await openDesktopApp(file, options);
    return;
  }
  if (mode === 'browser-agent-shell') {
    await openBrowserAgentShell(file, options);
    return;
  }

  await openBrowserPreview(file, options);
}

async function openAuto(file, options) {
  try {
    await openBrowserAgentShell(file, { ...options, recover: true });
  } catch (error) {
    if (!error?.buretteAgentError) throw error;
    await openBrowserPreview(file, options, {
      from: 'browser-agent-shell',
      reason: errorPayload(error),
    });
  }
}

async function openBrowserPreview(file, options, fallback = null) {
  const initialFile = resolve(file);
  const host = requireLocalHost(options.host);
  const port = options.port ? Number(options.port) : await allocatePort(host);
  if (!Number.isInteger(port) || port <= 0) fail('INVALID_ARGS', '--port must be a positive integer.', 2);
  const token = randomUUID();
  const url = `http://${hostForUrl(host)}:${port}/index.html?token=${encodeURIComponent(token)}`;
  const sessionDir = options.sessionDir ? resolve(options.sessionDir) : await mkdtemp(resolve(tmpdir(), 'burette-agent-preview-'));
  await assertBrowserSessionDirectoryAvailable(sessionDir);
  await mkdir(sessionDir, { recursive: true });
  const logPath = resolve(sessionDir, 'server.log');
  let childExit = null;
  const childArgs = [agentPreviewScript, initialFile, '--host', host, '--port', String(port), '--token', token];
  const child = await startAgentServer(process.execPath, childArgs, {
    cwd: repoRoot, logPath, sessionDir, idleTimeoutMs: options.idleTimeoutMs,
  });
  child.once('error', (error) => {
    childExit = { error };
  });
  child.once('exit', (code, signal) => {
    childExit = { code, signal };
  });
  try {
    await waitForHttpReady(new URL(`http://${hostForUrl(host)}:${port}/healthz`), 10000, {
      childExit: () => childExit || (child.exitCode !== null || child.signalCode ? { code: child.exitCode, signal: child.signalCode } : null),
      logPath,
      failureCode: 'BROWSER_PREVIEW_FAILED',
      timeoutCode: 'BROWSER_PREVIEW_TIMEOUT',
      label: 'Browser preview',
    });
  } catch (error) {
    await stopAgentServer(child);
    if (error?.buretteAgentError) fail(error.code, error.message, 1, error.details);
    throw error;
  }
  child.release();
  child.unref();
  console.log(JSON.stringify({
    ok: true,
    apiVersion,
    result: {
      mode: 'browser-preview',
      transport: 'http-local-token',
      url,
      token,
      host,
      port,
      launched: false,
      sessionDir,
      logPath,
      initialPaths: [initialFile],
      processId: child.pid,
      idleTimeoutMs: options.idleTimeoutMs,
      close: `node scripts/burette-agent.mjs close --session-dir ${JSON.stringify(sessionDir)}`,
      fallback,
    },
  }, null, 2));
}

function canonicalMode(mode) {
  return mode === 'browser-dev-shell' ? 'browser-agent-shell' : mode;
}

const SCENE_STRUCTURE_EXTENSIONS = new Set([
  'pdb', 'ent', 'pdbqt', 'pqr', 'xpdb',
  'cif', 'mmcif', 'mcif', 'bcif', 'mmtf',
  'sdf', 'sd', 'mol', 'mol2', 'xyz', 'gro',
]);

function sceneModeOption(options) {
  const mode = String(options.scene ?? '').trim();
  if (!mode) return null;
  if (mode === 'structureAll' || mode === 'structurePoses') return mode;
  fail('INVALID_ARGS', '--scene must be structureAll or structurePoses.', 2);
  return null;
}

const SCENE_MAX_FILES = 64;

async function sceneFilesFor(target, options) {
  const info = await stat(target).catch(() => null);
  if (info?.isDirectory()) {
    const names = await readdir(target);
    const files = names
      .filter(name => SCENE_STRUCTURE_EXTENSIONS.has(name.split('.').pop()?.toLowerCase() ?? ''))
      .sort()
      .map(name => resolve(target, name));
    if (files.length < 2) fail('INVALID_ARGS', `--scene needs at least two structure files in ${target}.`, 2);
    if (files.length > SCENE_MAX_FILES) fail('INVALID_ARGS', `--scene folder holds ${files.length} structure files; the limit is ${SCENE_MAX_FILES}. Point --scene at a smaller folder or pass an explicit file list.`, 2);
    return files;
  }
  const files = options.rest.map(path => resolve(path));
  if (files.length < 2) fail('INVALID_ARGS', '--scene needs a folder or at least two structure files.', 2);
  if (files.length > SCENE_MAX_FILES) fail('INVALID_ARGS', `--scene received ${files.length} files; the limit is ${SCENE_MAX_FILES}.`, 2);
  return files;
}

async function openBrowserAgentShell(file, options) {
  const sceneMode = sceneModeOption(options);
  const sceneFiles = sceneMode ? await sceneFilesFor(resolve(file), options) : null;
  const initialFile = sceneFiles ? sceneFiles[0] : resolve(file);
  const sessionDir = options.sessionDir ? resolve(options.sessionDir) : await mkdtemp(resolve(tmpdir(), 'burette-agent-shell-'));
  const token = randomUUID();
  // The shell server only reads files under these roots (HTTP 403 otherwise);
  // act checks queued action paths against them before the shell sees them.
  const allowedRoots = [...browserDevFsAllowRoots(initialFile, sceneFiles ?? []), sessionDir];
  await assertBrowserSessionDirectoryAvailable(sessionDir);
  await mkdir(sessionDir, { recursive: true });
  await writeJsonFile(resolve(sessionDir, 'session.json'), {
    apiVersion,
    mode: 'browser-dev-shell',
    token,
    createdAt: new Date().toISOString(),
    initialPaths: [initialFile],
    allowedRoots,
  });
  await writeJsonFile(resolve(sessionDir, 'actions.json'), {
    apiVersion: 'burette-agent-control/v1',
    actions: [],
  });
  const host = requireLocalHost(options.host);
  const port = options.port ? Number(options.port) : await allocatePort(host);
  if (!Number.isInteger(port) || port <= 0) fail('INVALID_ARGS', '--port must be a positive integer.', 2);
  const url = new URL(`http://${hostForUrl(host)}:${port}/`);
  if (sceneFiles) {
    url.searchParams.set('devDocking', sceneFiles.join('\n'));
    url.searchParams.set('devScene', sceneMode);
  } else {
    url.searchParams.set('devFiles', initialFile);
  }
  url.searchParams.set('agentLayout', 'focus');
  url.searchParams.set('shellToken', token);
  await writeJsonFile(resolve(sessionDir, 'session.json'), {
    apiVersion,
    mode: 'browser-dev-shell',
    token,
    createdAt: new Date().toISOString(),
    initialPaths: [initialFile],
    allowedRoots,
    sessionDir,
    host,
    port,
    url: url.toString(),
  });
  const env = {
    ...process.env,
    BURETTE_DEV_DEFAULT_FILES: initialFile,
    BURETTE_DEV_FS_ALLOW: browserDevFsAllowRoots(initialFile, sceneFiles ?? []).join(delimiter),
    BURETTE_BROWSER_DEV_GENERATED_FILES_ROOT: browserDevGeneratedFilesRoot,
    BURETTE_AGENT_SHELL_SESSION_DIR: sessionDir,
    BURETTE_AGENT_SHELL_TOKEN: token,
    VITE_BURETTE_AGENT_SHELL: '1',
    VITE_BURETTE_BUILD_IDENTIFIER: 'browser-agent-shell',
    VITE_BURETTE_DEV_INSTANCE: 'agent',
  };
  const logPath = resolve(sessionDir, 'server.log');
  if (hasPrebuiltAgentShell() && process.env.BURETTE_AGENT_SHELL_FORCE_VP !== '1') {
    await openPrebuiltBrowserAgentShell({
      initialFile,
      sceneFiles,
      sessionDir,
      host,
      port,
      url,
      logPath,
      options,
    });
    return;
  }
  let childExit = null;
  const child = await startAgentServer('vp', ['dev', 'apps/desktop', '--host', host, '--port', String(port), '--strictPort', '--config', 'apps/desktop/vite.config.ts'], {
    cwd: repoRoot,
    env, logPath, sessionDir, idleTimeoutMs: options.idleTimeoutMs,
  });
  child.once('error', (error) => {
    childExit = { error };
  });
  child.once('exit', (code, signal) => {
    childExit = { code, signal };
  });
  try {
    await waitForHttpReady(url, 30000, {
      childExit: () => childExit || (child.exitCode !== null || child.signalCode ? { code: child.exitCode, signal: child.signalCode } : null),
      logPath,
      failureCode: 'BROWSER_AGENT_SHELL_FAILED',
      timeoutCode: 'BROWSER_AGENT_SHELL_TIMEOUT',
      label: 'Browser agent shell',
    });
  } catch (error) {
    await stopAgentServer(child);
    if (options.recover && error?.buretteAgentError) throw error;
    if (error?.buretteAgentError) fail(error.code, error.message, 1, error.details);
    throw error;
  }
  child.release();
  child.unref();
  console.log(JSON.stringify({
    ok: true,
    apiVersion,
    result: {
      mode: 'browser-agent-shell',
      legacyMode: 'browser-dev-shell',
      runtime: 'vite-dev',
      url: url.toString(),
      host,
      port,
      launched: false,
      sessionDir,
      logPath,
      initialPaths: [initialFile],
      processId: child.pid,
      idleTimeoutMs: options.idleTimeoutMs,
      close: `node scripts/burette-agent.mjs close --session-dir ${JSON.stringify(sessionDir)}`,
      browser: 'Codex in-app Browser',
      observe: `node scripts/burette-agent.mjs observe --session-dir ${JSON.stringify(sessionDir)}`,
      act: `node scripts/burette-agent.mjs act --session-dir ${JSON.stringify(sessionDir)} '<json-action>'`,
    },
  }, null, 2));
}

function hasPrebuiltAgentShell() {
  return existsSync(resolve(agentShellDistDir, 'index.html')) && existsSync(agentShellServerScript);
}

function defaultAgentShellDistDir() {
  const pluginDist = resolve(repoRoot, 'browser-shell-dist');
  if (existsSync(resolve(pluginDist, 'index.html'))) return pluginDist;
  return resolve(repoRoot, 'apps/desktop/dist');
}

async function openPrebuiltBrowserAgentShell({ initialFile, sceneFiles, sessionDir, host, port, url, logPath, options }) {
  let childExit = null;
  const child = await startAgentServer(process.execPath, [
    agentShellServerScript,
    '--dist', agentShellDistDir,
    '--session-dir', sessionDir,
    ...browserDevFsAllowRoots(initialFile, sceneFiles ?? []).flatMap((root) => ['--allow', root]),
    '--host', host,
    '--port', String(port),
  ], {
    cwd: repoRoot, logPath, sessionDir, idleTimeoutMs: options.idleTimeoutMs,
  });
  child.once('error', (error) => {
    childExit = { error };
  });
  child.once('exit', (code, signal) => {
    childExit = { code, signal };
  });
  try {
    await waitForHttpReady(url, 10000, {
      childExit: () => childExit,
      logPath,
      failureCode: 'BROWSER_AGENT_SHELL_FAILED',
      timeoutCode: 'BROWSER_AGENT_SHELL_TIMEOUT',
      label: 'Browser agent shell',
    });
  } catch (error) {
    await stopAgentServer(child);
    if (options.recover && error?.buretteAgentError) throw error;
    if (error?.buretteAgentError) fail(error.code, error.message, 1, error.details);
    throw error;
  }
  child.release();
  child.unref();
  console.log(JSON.stringify({
    ok: true,
    apiVersion,
    result: {
      mode: 'browser-agent-shell',
      legacyMode: 'browser-dev-shell',
      runtime: 'prebuilt-static',
      url: url.toString(),
      host,
      port,
      launched: false,
      sessionDir,
      logPath,
      initialPaths: [initialFile],
      processId: child.pid,
      idleTimeoutMs: options.idleTimeoutMs,
      close: `node scripts/burette-agent.mjs close --session-dir ${JSON.stringify(sessionDir)}`,
      browser: 'Codex in-app Browser',
      observe: `node scripts/burette-agent.mjs observe --session-dir ${JSON.stringify(sessionDir)}`,
      act: `node scripts/burette-agent.mjs act --session-dir ${JSON.stringify(sessionDir)} '<json-action>'`,
    },
  }, null, 2));
}

function browserDevFsAllowRoots(initialFile, extraFiles = []) {
  const explicitRoots = (process.env.BURETTE_DEV_FS_ALLOW ?? "").split(delimiter).filter(Boolean);
  const fileRoots = [initialFile, ...extraFiles].filter(Boolean).map(path => dirname(path));
  const roots = explicitRoots.length > 0 ? explicitRoots : fileRoots;
  return Array.from(new Set([...roots, browserDevGeneratedFilesRoot]));
}

async function allocatePort(host) {
  const server = createServer();
  await new Promise((resolveReady, rejectReady) => {
    server.once('error', rejectReady);
    server.listen(0, host, resolveReady);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : null;
  await new Promise(resolveClose => server.close(resolveClose));
  if (!port) fail('PORT_UNAVAILABLE', 'Could not allocate a browser agent shell port.', 1);
  return port;
}

async function waitForHttpReady(url, timeoutMs, options = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const childExit = options.childExit?.();
    if (childExit) {
      const logTail = await readLogTail(options.logPath);
      const cause = childExit.error
        ? { message: childExit.error?.message || String(childExit.error) }
        : { code: childExit.code, signal: childExit.signal };
      throw agentError(
        options.failureCode || 'BROWSER_PROCESS_FAILED',
        `${options.label || 'Browser process'} exited before ${url} became ready.`,
        { url: url.toString(), logPath: options.logPath, logTail, cause },
      );
    }
    try {
      const response = await fetchWithTimeout(url, Math.max(1, Math.min(1000, deadline - Date.now())));
      await response.body?.cancel();
      if (response.ok) return;
    } catch (_) {
      // Vite is still booting.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw agentError(
    options.timeoutCode || 'BROWSER_PROCESS_TIMEOUT',
    `Timed out waiting for ${options.label || 'browser process'} at ${url}.`,
    { url: url.toString(), logPath: options.logPath, logTail: await readLogTail(options.logPath) },
  );
}

function agentError(code, message, details = null) {
  const error = new Error(message);
  error.buretteAgentError = true;
  error.code = code;
  error.details = details;
  return error;
}

function errorPayload(error) {
  return {
    code: error?.code || 'BROWSER_PROCESS_FAILED',
    message: error?.message || String(error),
    details: error?.details || null,
  };
}

async function readLogTail(logPath) {
  if (!logPath) return null;
  try {
    const text = await readFile(logPath, 'utf8');
    return text.split(/\r?\n/u).slice(-80).join('\n');
  } catch (error) {
    return `Could not read log file ${logPath}: ${error?.message || String(error)}`;
  }
}

async function observe(options) {
  if (options.sessionDir) {
    await observeDesktopSession(options);
    return;
  }
  if (!options.url) fail('INVALID_ARGS', 'observe requires url (--url) with the tokenized workspace URL, or sessionDir (--session-dir).', 2);
  const localUrl = requireLocalAgentUrl(options.url, 'INVALID_URL');
  const shellSessionDir = await browserShellSessionDir(localUrl.toString());
  if (shellSessionDir) {
    await observeDesktopSession({ ...options, sessionDir: shellSessionDir });
    return;
  }
  const response = await fetch(buildAgentUrl(localUrl, '/__agent/observe'));
  const body = await response.text();
  if (!response.ok) {
    fail('OBSERVE_FAILED', `Observe request failed with HTTP ${response.status}.`, 1, body);
  }
  try {
    const parsed = JSON.parse(body);
    console.log(JSON.stringify({
      ok: true,
      apiVersion,
      result: parsed
    }, null, 2));
  } catch (error) {
    fail('INVALID_RESPONSE', 'Observe response was not JSON.', 1, { message: error?.message, body });
  }
}

const SCENE_ACTIONS = new Map([
  ['reset-camera', { type: 'reset_camera' }],
  ['hide-waters', { type: 'hide_waters' }],
  ['show-waters', { type: 'show_waters' }],
  ['show-surface', { type: 'show_surface' }],
  ['color-by-chain', { type: 'color_by_chain' }],
  ['focus-ligand', { type: 'focus_ligand' }],
  ['show-ligands', { type: 'show_ligands' }],
  ['contacts', { type: 'contacts' }],
]);

async function scene(options) {
  const name = options.rest[0];
  if (!name || name === 'help') {
    fail('INVALID_ARGS', `scene requires one of: ${Array.from(SCENE_ACTIONS.keys()).join(', ')}.`, 2);
  }
  const action = SCENE_ACTIONS.get(String(name).toLowerCase());
  if (!action) fail('INVALID_ARGS', `Unknown scene action: ${name}.`, 2);
  options.rest = [JSON.stringify(action)];
  await act(options);
}

async function act(options) {
  const { sessionDir, result } = await runAgentAction(options, () => readAction(options));
  if (result.action?.type === 'workbench') await finishWorkbenchAction(sessionDir, result);
  console.log(JSON.stringify({ ok: true, apiVersion, result }, null, 2));
}

// Runs one workbench operation and prints only its bounded result. An export's
// artifact is written to --output (or the session's workbench-artifacts folder)
// and only its path, size and digest are printed.
async function workbench(options) {
  const waitMs = Number.isFinite(options.waitMs) ? options.waitMs : 15000;
  if (!(waitMs > 0)) fail('INVALID_ARGS', 'workbench waits for its result; --wait-ms must be positive.', 2);
  const outputPath = options.output ? resolve(options.output) : null;
  if (outputPath && !options.overwrite && existsSync(outputPath)) fail('OUTPUT_EXISTS', `${outputPath} already exists. Pass --overwrite to replace it.`, 2);
  if (outputPath && !existsSync(dirname(outputPath))) fail('INVALID_ARGS', `The --output folder ${dirname(outputPath)} does not exist.`, 2);
  const { sessionDir, result } = await runAgentAction({ ...options, command: 'workbench', waitMs }, async () => {
    const action = await readAction(options);
    const request = action && typeof action === 'object' && !Array.isArray(action) && action.type === undefined ? { type: 'workbench', ...action } : action;
    if (request?.type !== 'workbench') fail('INVALID_ARGS', 'workbench requests are objects with an "operation" and no other action type.', 2);
    if (outputPath && request.operation !== 'export') fail('INVALID_ARGS', '--output applies only to the export operation.', 2);
    return request;
  });
  await finishWorkbenchAction(sessionDir, result, { outputPath, overwrite: options.overwrite === true });
  const outcome = result.action?.result;
  if (outcome?.ok !== true) {
    const error = outcome?.error || { code: 'WORKBENCH_FAILED', message: 'The workspace did not report a workbench result.' };
    fail(error.code || 'WORKBENCH_FAILED', error.message || 'Workbench operation failed.', 1, error.details ?? null);
  }
  const body = { ok: true, apiVersion, result: outcome.result, actionId: result.action.id };
  if (Buffer.byteLength(JSON.stringify(body)) > WORKBENCH_LIMITS.responseBytes) {
    fail('RESPONSE_TOO_LARGE', `The workbench response exceeds ${WORKBENCH_LIMITS.responseBytes} bytes.`, 1, { actionId: result.action.id });
  }
  console.log(JSON.stringify(body, null, 2));
}

// Writes a completed workbench export to a file and replaces its inline content in
// actions.json and in `result` with that path, as capture does for images.
async function finishWorkbenchAction(sessionDir, result, { outputPath = null, overwrite = false } = {}) {
  const outcome = result.action?.result;
  if (!sessionDir || outcome?.ok !== true || outcome.result?.operation !== 'export') return;
  const { content, ...artifact } = outcome.result.artifact || {};
  if (typeof content !== 'string') fail('INVALID_RESPONSE', 'The workbench export returned no artifact content.', 1, { actionId: result.action.id });
  const bytes = Buffer.from(content, 'utf8');
  const sha256 = `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
  if (bytes.length > WORKBENCH_LIMITS.artifactBytes) fail('ARTIFACT_TOO_LARGE', 'The workbench artifact exceeds the transport limit.', 1);
  if (bytes.length !== artifact.byteCount || sha256 !== artifact.sha256) {
    fail('ARTIFACT_INTEGRITY', 'The exported artifact does not match its reported size and digest.', 1, { actionId: result.action.id, byteCount: bytes.length, sha256 });
  }
  const fileName = String(artifact.fileName || `${artifact.name || 'artifact'}.txt`).replace(/[^A-Za-z0-9._-]/gu, '_').replace(/^\.+/u, '').slice(0, 128) || 'artifact.txt';
  const path = outputPath || resolve(sessionDir, 'workbench-artifacts', `${outcome.result.jobId}-${fileName}`);
  if (!outputPath) await mkdir(dirname(path), { recursive: true });
  try {
    await writeWorkbenchArtifact(path, bytes, { overwrite });
  } catch (error) {
    fail(error?.code === 'EEXIST' ? 'OUTPUT_EXISTS' : 'WRITE_FAILED', `Could not write ${path}: ${error?.message || String(error)}`, 1);
  }
  const written = { ...artifact, path };
  outcome.result.artifact = written;
  const actionsPath = resolve(sessionDir, 'actions.json');
  const actionsFile = await readJsonFile(actionsPath, null);
  const item = actionsFile?.actions?.find?.(entry => entry?.id === result.action.id);
  if (item?.result?.result?.artifact) {
    item.result.result.artifact = written;
    await writeJsonFile(actionsPath, actionsFile);
  }
}

// Resolves the workspace transport, queues one action and, with waitMs, waits
// for its result. sessionDir is null for tokenized browser-preview sessions.
async function runAgentAction(options, loadAction) {
  const waitMs = Number.isFinite(options.waitMs) ? options.waitMs : 0;
  if (options.sessionDir) return { sessionDir: options.sessionDir, result: await runSessionAction(options.sessionDir, loadAction, waitMs) };
  if (!options.url) fail('INVALID_ARGS', `${options.command || 'act'} requires url (--url) with the tokenized workspace URL, or sessionDir (--session-dir).`, 2);
  const localUrl = requireLocalAgentUrl(options.url, 'INVALID_URL');
  const shellSessionDir = await browserShellSessionDir(localUrl.toString());
  if (shellSessionDir) return { sessionDir: shellSessionDir, result: await runSessionAction(shellSessionDir, loadAction, waitMs) };
  const loaded = await loadAction();
  if (loaded?.type === 'workbench') fail('SURFACE_UNSUPPORTED', 'Tokenized browser previews have no workbench. Open a browser-agent-shell workspace and pass its --session-dir.', 2);
  const action = await normalizeAgentActionPaths(loaded);
  const response = await fetch(buildAgentUrl(localUrl, '/__agent/act'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action)
  });
  const body = await response.text();
  if (!response.ok) {
    fail('ACT_FAILED', `Action request failed with HTTP ${response.status}.`, 1, body);
  }
  const parsed = parseJsonBody(body, 'Action response was not JSON.');
  if (!waitMs || !parsed.action?.id) return { sessionDir: null, result: parsed };
  return { sessionDir: null, result: await waitForAction(localUrl, parsed.action.id, waitMs) };
}

async function capture(options) {
  const format = options.format || 'png';
  const mimeType = CAPTURE_MIME_TYPES.get(format);
  if (!mimeType) fail('INVALID_ARGS', 'capture --format must be png, jpeg, or webp.', 2);
  const args = { format };
  if (options.width !== undefined || options.height !== undefined) {
    const valid = [options.width, options.height].every(value => Number.isInteger(value) && value > 0 && value <= MAX_CAPTURE_EDGE);
    if (!valid) fail('INVALID_ARGS', `capture --width and --height must both be integers from 1 to ${MAX_CAPTURE_EDGE}.`, 2);
    args.width = options.width;
    args.height = options.height;
  }
  if (options.quality !== undefined) {
    if (!(options.quality >= 0 && options.quality <= 1)) fail('INVALID_ARGS', 'capture --quality must be a number from 0 to 1.', 2);
    args.quality = options.quality;
  }
  if (options.transparent) args.transparent = true;
  if (options.autoCrop) args.autoCrop = true;
  const outputPath = options.output ? resolve(options.output) : null;
  if (outputPath && !options.overwrite && existsSync(outputPath)) {
    fail('OUTPUT_EXISTS', `${outputPath} already exists. Pass --overwrite to replace it.`, 2);
  }

  const { sessionDir, result } = await runAgentAction(
    { ...options, command: 'capture', waitMs: Number.isFinite(options.waitMs) ? options.waitMs : 15000 },
    async () => ({ type: 'screenshot', args }),
  );
  let actionResult = result.action?.result || null;
  if (actionResult?.truncated && actionResult.artifact?.url) {
    // Tokenized previews keep large action results out of observe as artifacts.
    const response = await fetch(buildAgentUrl(options.url, actionResult.artifact.url));
    if (!response.ok) fail('CAPTURE_FAILED', `Capture artifact request failed with HTTP ${response.status}.`, 1);
    actionResult = parseJsonBody(await response.text(), 'Capture artifact was not JSON.');
  }
  const image = /^data:(image\/[a-z+]+);base64,(.+)$/su.exec(actionResult?.result?.dataUri || '');
  if (!result.ok || actionResult?.ok === false || !image) {
    fail('CAPTURE_FAILED', actionResult?.error?.message || 'The active viewer did not return an image.', 1, {
      action: result.action ? { id: result.action.id, status: result.action.status, error: actionResult?.error || null } : null,
    });
  }
  const bytes = Buffer.from(image[2], 'base64');
  const extension = [...CAPTURE_MIME_TYPES].find(([, mime]) => mime === image[1])?.[0] || 'png';
  const path = outputPath || resolve(
    sessionDir ? resolve(sessionDir, 'captures') : resolve(tmpdir(), 'burette-agent-captures'),
    `capture-${new Date().toISOString().replace(/[:.]/gu, '-')}-${randomUUID().slice(0, 8)}.${extension === 'jpeg' ? 'jpg' : extension}`,
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: options.overwrite ? 'w' : 'wx' });
  if (sessionDir && result.action?.id) await replaceInlineBytes(sessionDir, result.action.id, 'dataUri', path);
  console.log(JSON.stringify({
    ok: true,
    apiVersion,
    result: {
      path,
      mimeType: image[1],
      byteCount: bytes.length,
      ...imageDimensions(bytes),
      transparent: args.transparent === true,
      actionId: result.action?.id || null,
    }
  }, null, 2));
}

// The viewer reports images and models inline; keep actions.json small by replacing
// the inline bytes with the written path once the file is on disk.
async function replaceInlineBytes(sessionDir, actionId, key, path) {
  const actionsPath = resolve(sessionDir, 'actions.json');
  const actionsFile = await readJsonFile(actionsPath, null);
  const item = actionsFile?.actions?.find?.(action => action?.id === actionId);
  if (!item?.result?.result?.[key]) return;
  const { [key]: _inline, ...rest } = item.result.result;
  item.result.result = { ...rest, path };
  await writeJsonFile(actionsPath, actionsFile);
}

// The visible scene as a 3D model in scene coordinates (angstrom), as the viewport
// menu's Export 3D model writes it; the file is at most 16 MiB.
async function exportModel(options) {
  const format = options.format || 'glb';
  if (!MODEL_FORMATS.includes(format)) fail('INVALID_ARGS', `export-model --format must be one of ${MODEL_FORMATS.join(', ')}.`, 2);
  const outputPath = options.output ? resolve(options.output) : null;
  if (outputPath && !options.overwrite && existsSync(outputPath)) fail('OUTPUT_EXISTS', `${outputPath} already exists. Pass --overwrite to replace it.`, 2);
  const { sessionDir, result } = await runAgentAction(
    { ...options, command: 'export-model', waitMs: Number.isFinite(options.waitMs) ? options.waitMs : 60000 },
    async () => ({ type: 'export_scene_model', format }),
  );
  let actionResult = result.action?.result || null;
  if (actionResult?.truncated && actionResult.artifact?.url) {
    const response = await fetch(buildAgentUrl(options.url, actionResult.artifact.url));
    if (!response.ok) fail('EXPORT_FAILED', `Model artifact request failed with HTTP ${response.status}.`, 1);
    actionResult = parseJsonBody(await response.text(), 'Model artifact was not JSON.');
  }
  const model = actionResult?.result;
  if (!result.ok || actionResult?.ok === false || typeof model?.dataBase64 !== 'string') {
    fail('EXPORT_FAILED', actionResult?.error?.message || 'The active viewer did not return a 3D model.', 1, {
      action: result.action ? { id: result.action.id, status: result.action.status, error: actionResult?.error || null } : null,
    });
  }
  const bytes = Buffer.from(model.dataBase64, 'base64');
  const sanitizedModelName = basename(String(model.name || `scene.${format}`))
    .replace(/[^\w.-]+/gu, '_')
    .replace(/^\.+/u, '') || `scene.${format}`;
  const defaultModelName = `${sanitizedModelName.replace(/\.[^.]+$/u, '')}-${randomUUID().slice(0, 8)}.${format}`;
  const path = outputPath || resolve(sessionDir ? resolve(sessionDir, 'models') : resolve(tmpdir(), 'burette-agent-models'),
    defaultModelName);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: options.overwrite ? 'w' : 'wx' });
  if (sessionDir && result.action?.id) await replaceInlineBytes(sessionDir, result.action.id, 'dataBase64', path);
  console.log(JSON.stringify({ ok: true, apiVersion, result: { path, format, mimeType: model.mimeType, byteCount: bytes.length,
    vertexCount: model.vertexCount, faceCount: model.faceCount, actionId: result.action?.id || null } }, null, 2));
}

function imageDimensions(bytes) {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString('latin1', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  // JPEG: walk segments to the first start-of-frame marker.
  for (let offset = 2; bytes[0] === 0xff && bytes[1] === 0xd8 && offset + 9 < bytes.length;) {
    const marker = bytes[offset + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  return { width: null, height: null };
}

async function renderPanel(options) {
  if (!options.kind) fail('INVALID_ARGS', 'render-panel requires --kind markdown, table, or chart.', 2);
  if (!['markdown', 'table', 'chart'].includes(String(options.kind))) {
    fail('INVALID_ARGS', 'render-panel --kind must be markdown, table, or chart.', 2);
  }
  if (!options.file) fail('INVALID_ARGS', 'render-panel requires --file.', 2);
  if (options.area && !['right', 'bottom'].includes(String(options.area))) {
    fail('INVALID_ARGS', 'render-panel --area must be right or bottom.', 2);
  }
  options.rest = [JSON.stringify({
    type: 'render_panel',
    kind: options.kind,
    file: resolve(options.file),
    area: options.area || 'right'
  })];
  await act(options);
}

async function openDesktopApp(file, options) {
  const sessionDir = options.sessionDir ? resolve(options.sessionDir) : await mkdtemp(resolve(tmpdir(), 'burette-agent-'));
  await mkdir(sessionDir, { recursive: true });
  const token = randomUUID();
  await writeJsonFile(resolve(sessionDir, 'session.json'), {
    apiVersion,
    mode: 'desktop-app',
    token,
    createdAt: new Date().toISOString(),
    initialPaths: [resolve(file)]
  });
  await writeJsonFile(resolve(sessionDir, 'actions.json'), {
    apiVersion: 'burette-agent-control/v1',
    actions: []
  });
  const deepLink = await registerSessionLink(sessionDir);
  if (!options.noLaunch) {
    const app = options.app || 'Burette';
    const child = spawn('open', desktopOpenArgs(app, sessionDir, resolve(file)), {
      cwd: repoRoot,
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
  }
  console.log(JSON.stringify({
    ok: true,
    apiVersion,
    result: {
      mode: 'desktop-app',
      deepLink,
      sessionDir,
      launched: !options.noLaunch,
      initialPaths: [resolve(file)],
      observe: `node scripts/burette-agent.mjs observe --session-dir ${JSON.stringify(sessionDir)}`,
      act: `node scripts/burette-agent.mjs act --session-dir ${JSON.stringify(sessionDir)} '<json-action>'`
    }
  }, null, 2));
}

function desktopOpenArgs(app, sessionDir, file) {
  const agentArgs = ['--args', '--burette-agent-session', sessionDir, file];
  if (String(app).includes('/') || String(app).endsWith('.app')) {
    return ['-n', app, ...agentArgs];
  }
  return ['-n', '-a', app, ...agentArgs];
}

async function observeDesktopSession(options) {
  const observed = await readJsonFile(resolve(options.sessionDir, 'observe.json'), null);
  if (!observed) {
    fail('OBSERVE_UNAVAILABLE', 'Desktop app has not reported observe.json for this session yet.', 1);
  }
  console.log(JSON.stringify({
    ok: true,
    apiVersion,
    result: observed
  }, null, 2));
}

async function runSessionAction(sessionDir, loadAction, waitMs) {
  const session = await assertSessionResponsive(sessionDir);
  let action = await loadAction();
  assertSessionActionSupported(action);
  if (action.type === 'indexed_trajectory_frame') {
    try { action = { type: 'indexed_trajectory_frame', ...validateTrajectoryFrameRequest(action) }; }
    catch (error) { fail('INVALID_ARGS', error.message, 2); }
  }
  if (action.type === 'workbench') action = assertWorkbenchAction(action, session, waitMs);
  action = await normalizeAgentActionPaths(action);
  await assertActionPathsAllowed(action, session);
  const actionsPath = resolve(sessionDir, 'actions.json');
  const actionsFile = await readJsonFile(actionsPath, { apiVersion: 'burette-agent-control/v1', actions: [] });
  const itemId = `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const item = {
    id: itemId,
    action: action?.type === 'control_ketcher' && !action.actionId
      ? { ...action, actionId: itemId }
      : action,
    status: 'queued',
    createdAt: new Date().toISOString()
  };
  const existingActions = Array.isArray(actionsFile.actions) ? actionsFile.actions : [];
  const pendingCount = existingActions.filter(actionItem => !['completed', 'failed'].includes(actionItem?.status)).length;
  if (pendingCount >= MAX_PENDING_AGENT_ACTIONS) fail('ACTION_QUEUE_FULL', `Agent session already has ${pendingCount} pending actions.`, 1);
  const actions = boundedAgentActions([...existingActions, item]);
  await writeJsonFile(actionsPath, { apiVersion: 'burette-agent-control/v1', actions });
  if (!waitMs) return { ok: true, action: publicDesktopAction(item) };
  return waitForDesktopAction(actionsPath, resolve(sessionDir, 'observe.json'), item.id, waitMs);
}

async function readAction(options) {
  const sources = [options.rest[0], options.actionFile, options.stdin ? 'stdin' : null].filter(Boolean);
  if (sources.length !== 1) {
    fail('INVALID_ARGS', 'act requires exactly one action source: a JSON argument, --action-file, or --stdin.', 2);
  }
  let actionText;
  if (options.actionFile) {
    try {
      const actionPath = resolve(options.actionFile);
      const actionInfo = await stat(actionPath);
      if (!actionInfo.isFile()) fail('INVALID_ARGS', '--action-file must point to a file.', 2);
      if (actionInfo.size > MAX_ACTION_INPUT_BYTES) {
        fail('INVALID_ARGS', `Action exceeds the ${MAX_ACTION_INPUT_BYTES}-byte input limit.`, 2);
      }
      actionText = await readFile(actionPath, 'utf8');
    } catch (error) {
      fail('INVALID_ARGS', `Could not read --action-file: ${error?.message || String(error)}.`, 2);
    }
  } else if (options.stdin) {
    try {
      actionText = await readStdin();
    } catch (error) {
      fail('INVALID_ARGS', error?.message || String(error), 2);
    }
  } else {
    actionText = options.rest[0];
  }
  if (Buffer.byteLength(actionText, 'utf8') > MAX_ACTION_INPUT_BYTES) {
    fail('INVALID_ARGS', `Action exceeds the ${MAX_ACTION_INPUT_BYTES}-byte input limit.`, 2);
  }
  try {
    return JSON.parse(actionText);
  } catch (error) {
    fail('INVALID_ARGS', `Action is not valid JSON: ${error?.message || String(error)}.`, 2);
  }
}

let stdinPromise;
function readStdin() {
  if (!stdinPromise) {
    stdinPromise = (async () => {
      const chunks = [];
      let byteCount = 0;
      for await (const chunk of process.stdin) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        byteCount += bytes.length;
        if (byteCount > MAX_ACTION_INPUT_BYTES) {
          throw new Error(`Action exceeds the ${MAX_ACTION_INPUT_BYTES}-byte input limit.`);
        }
        chunks.push(bytes);
      }
      return Buffer.concat(chunks).toString('utf8');
    })();
  }
  return stdinPromise;
}

async function normalizeAgentActionPaths(action) {
  if (action?.type === 'manage_tabs' && action?.operation === 'open_file' && typeof action.path === 'string') {
    return { ...action, path: await canonicalFilePath(action.path) };
  }
  if (action?.type === 'render_panel' && typeof action.file === 'string' && action.file.trim() && !isVirtualDocumentPath(action.file)) {
    return { ...action, file: await canonicalFilePath(action.file) };
  }
  if (action?.type === 'load_mvs' && typeof action.file === 'string' && action.file.trim() && !isVirtualDocumentPath(action.file)) {
    return { ...action, file: await canonicalFilePath(action.file) };
  }
  if ((action?.type === 'append_scene_files' || action?.type === 'align_scene_files') && Array.isArray(action.paths)) {
    const paths = await Promise.all(action.paths.map((entry) =>
      typeof entry === 'string' && entry.trim() && !isVirtualDocumentPath(entry) ? canonicalFilePath(entry) : entry
    ));
    return { ...action, paths };
  }
  if ((action?.type === 'append_scene_files' || action?.type === 'align_scene_files') && Array.isArray(action.files)) {
    const files = await Promise.all(action.files.map((entry) =>
      typeof entry === 'string' && entry.trim() && !isVirtualDocumentPath(entry) ? canonicalFilePath(entry) : entry
    ));
    return { ...action, files };
  }
  return action;
}

async function canonicalFilePath(path) {
  const absolutePath = resolve(String(path).trim());
  return await realpath(absolutePath).catch(() => absolutePath);
}

// In-memory workspace documents use scheme paths such as burette-ketcher://id/title.
function isVirtualDocumentPath(path) {
  return /^[a-z][a-z0-9+.-]+:\//iu.test(String(path).trim());
}

// Action types a desktop or browser-agent-shell session can execute: shell
// actions handled in apps/desktop/src/hooks/use-agent-session.ts plus Mol*
// viewer actions handled by executeBuretteAgentAction in
// PreviewExtension/Web/viewer.js. tests/test-burette-agent-cli.mjs keeps this
// list in sync with both sources.
const SESSION_SHELL_ACTION_TYPES = [
  'set_workspace_panel', 'open_ketcher', 'control_ketcher', 'open_files',
  'open_docking_view', 'manage_tabs', 'render_panel', 'workbench',
];
const SESSION_VIEWER_ACTION_TYPES = [
  'indexed_trajectory_frame', 'workspace_scene_state', 'align_scene_files', 'export_scene_structure', 'export_scene_model', 'copy_scene_sequence',
  'append_scene_files', 'story_observe', 'story_control', 'get_xtb_context', 'focus_ligand',
  'show_ligands', 'hide_components', 'show_components', 'edit_components', 'open_components_menu',
  'remove_components', 'create_component', 'select_residues', 'clear_selection', 'set_sdf_molecule',
  'set_structure_pose', 'set_frame', 'play_mode', 'apply_trajectory_smoothing', 'apply_external_trajectory_smoothing',
  'set_trajectory_smoothing_view', 'set_trajectory_playback', 'set_molstar_style', 'set_sdf_context_style',
  'set_sdf_context_opacity', 'set_sdf_context_color', 'set_sdf_pose_mode', 'set_sdf_pose_index',
  'focus_selection', 'show_assembly_symmetry', 'hide_assembly_symmetry', 'show_water_bridges',
  'apply_mesoscale_preset', 'color_xtb_charges', 'color_xtb_fukui', 'label_selection', 'contacts',
  'reset_camera', 'observe_scene', 'query_atoms', 'query_groups', 'named_selection', 'select_atoms',
  'measure_geometry', 'list_scene_layers', 'patch_scene_layers', 'capture_scene', 'replace_document',
  'set_scene_motion', 'set_scene_wiggle', 'rotate_camera', 'set_camera_projection', 'view_axis', 'hide_waters', 'show_waters',
  'show_surface', 'color_by_chain', 'render_panel', 'apply_scene', 'load_mvs', 'observe_story', 'control_story',
  'export_session', 'screenshot', 'export_image', 'describe_region', 'annotation_snapshot',
  'raw_burette_agent',
];
const SESSION_ACTION_TYPES = new Set([...SESSION_SHELL_ACTION_TYPES, ...SESSION_VIEWER_ACTION_TYPES]);

function assertSessionActionSupported(action) {
  const type = typeof action?.type === 'string' ? action.type : '';
  if (SESSION_ACTION_TYPES.has(type)) return;
  fail(
    'UNSUPPORTED_ACTION',
    type
      ? `Unsupported workspace action type: ${type}. It was rejected before queueing; see details.supportedTypes.`
      : 'Workspace actions require a string type; see details.supportedTypes.',
    2,
    { type: type || null, supportedTypes: [...SESSION_ACTION_TYPES] },
  );
}

// Workbench requests are validated against the shared contract before queueing.
// Reads and jobs run in browser agent shells and the desktop app; capabilities answers anywhere.
// An export needs a waiting caller that takes its artifact off the action log.
function assertWorkbenchAction(action, session, waitMs) {
  const validated = validateWorkbenchRequest(action);
  if (!validated.ok) fail(validated.error.code, validated.error.message, 2, validated.error.details ?? null);
  const { request } = validated;
  if (request.operation !== 'capabilities' && !['browser-dev-shell', 'desktop-app'].includes(session?.mode)) {
    fail('SURFACE_UNSUPPORTED', `Workbench ${request.operation} runs only in browser-agent-shell and desktop-app workspaces; this session is ${session?.mode || 'unknown'}. The capabilities operation describes any session.`, 2, { mode: session?.mode ?? null });
  }
  if (request.operation === 'export' && !(waitMs > 0)) fail('INVALID_ARGS', 'A workbench export must wait for its artifact; pass --wait-ms.', 2);
  return request;
}

function actionFilePaths(action) {
  const paths = [];
  if (action?.type === 'manage_tabs' && action.operation === 'open_file') paths.push(action.path);
  if (action?.type === 'open_files' && Array.isArray(action.paths)) paths.push(...action.paths);
  if (action?.type === 'render_panel') paths.push(action.file);
  if (action?.type === 'load_mvs') paths.push(action.file);
  if (action?.type === 'append_scene_files' || action?.type === 'align_scene_files') {
    if (Array.isArray(action.paths)) paths.push(...action.paths);
    if (Array.isArray(action.files)) paths.push(...action.files);
  }
  if (action?.type === 'open_docking_view') {
    paths.push(action.receptorPath);
    if (Array.isArray(action.ligandPaths)) paths.push(...action.ligandPaths);
  }
  return paths.filter(path => typeof path === 'string' && path.trim() && !isVirtualDocumentPath(path));
}

function isPathWithin(root, target) {
  const relation = relative(root, target);
  return relation === '' || (!isAbsolute(relation) && relation !== '..' && !relation.startsWith(`..${sep}`));
}

// Browser agent shells only serve files under the roots recorded at open time.
// Reject other paths here so the agent gets PATH_NOT_ALLOWED instead of an
// HTTP 403 that only surfaces as a UI toast and an effect timeout.
async function assertActionPathsAllowed(action, session) {
  if (session?.mode !== 'browser-dev-shell' || !Array.isArray(session.allowedRoots)) return;
  const paths = actionFilePaths(action);
  if (paths.length === 0) return;
  const roots = await Promise.all(session.allowedRoots
    .filter(root => typeof root === 'string' && root.trim())
    .map(canonicalFilePath));
  for (const path of paths) {
    const resolvedPath = await canonicalFilePath(path);
    if (roots.some(root => isPathWithin(root, resolvedPath))) continue;
    fail(
      'PATH_NOT_ALLOWED',
      `${path} is outside this workspace's allowed roots (${roots.join(', ')}). Move or copy the file into an allowed root, or open a new workspace for it.`,
      1,
      { type: action.type, path, resolvedPath, allowedRoots: roots },
    );
  }
}

async function assertSessionResponsive(sessionDir) {
  const session = await readJsonFile(resolve(sessionDir, 'session.json'), null);
  if (!session
    || session.apiVersion !== apiVersion
    || !['browser-dev-shell', 'desktop-app'].includes(session.mode)
    || typeof session.token !== 'string'
    || !session.token.trim()) {
    fail('INVALID_SESSION_DIRECTORY', 'The session directory is not an initialized Burette agent workspace.', 1, { sessionDir: resolve(sessionDir) });
  }
  if (session.mode !== 'browser-dev-shell' || typeof session.url !== 'string') return session;
  const sessionUrl = requireLocalAgentUrl(session.url, 'INVALID_SESSION_URL', { sessionDir });
  try {
    await fetchWithTimeout(sessionUrl, 1500);
  } catch (error) {
    fail('BROWSER_AGENT_SHELL_UNAVAILABLE', `Browser agent shell is not reachable at ${session.url}. Reopen the workspace instead of waiting for an action timeout.`, 1, { sessionDir, cause: error?.message || String(error) });
  }
  return session;
}

async function assertBrowserSessionDirectoryAvailable(sessionDir) {
  try {
    await assertAgentServerAvailable(sessionDir);
  } catch (error) {
    if (error.code === 'SESSION_IN_USE') fail(error.code, error.message, 1, { sessionDir });
    throw error;
  }
  const session = await readJsonFile(resolve(sessionDir, 'session.json'), null);
  if (!session || session.mode !== 'browser-dev-shell' || typeof session.url !== 'string') return;
  const sessionUrl = requireLocalAgentUrl(session.url, 'INVALID_SESSION_URL', { sessionDir });
  let response;
  try {
    response = await fetchWithTimeout(new URL('/healthz', sessionUrl).toString(), 1500);
  } catch (_) {
    return;
  }
  if (!response.ok) return;
  fail(
    'SESSION_IN_USE',
    `Browser agent session directory is already owned by a live workspace at ${session.url}. Use its URL/sessionDir or open a new workspace without reusing --session-dir.`,
    1,
    { sessionDir, url: session.url },
  );
}

function requireLocalAgentUrl(value, code, details = null) {
  let url;
  try {
    url = new URL(value);
  } catch (_) {
    fail(code, `Burette agent URL is invalid: ${String(value)}.`, 1, details);
  }
  const port = Number.parseInt(url.port, 10);
  const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
  if (url.protocol !== 'http:' || !loopbackHosts.has(url.hostname.toLowerCase()) || !Number.isInteger(port) || port <= 0 || port > 65535) {
    fail(code, 'Burette agent URLs must use http://127.0.0.1:<port>, http://localhost:<port>, or http://[::1]:<port>.', 1, {
      ...details,
      url: url.toString(),
    });
  }
  return url;
}

function requireLocalHost(value) {
  const host = String(value || '127.0.0.1').trim().toLowerCase();
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
    return host === '[::1]' ? '::1' : host;
  }
  fail('INVALID_HOST', '--host must be 127.0.0.1, localhost, or ::1 for a local Burette agent workspace.', 2, { host });
}

function hostForUrl(host) {
  return host.includes(':') ? `[${host}]` : host;
}

async function browserShellSessionDir(urlText) {
  if (!urlText) return null;
  let url;
  try {
    url = new URL(urlText);
  } catch (_) {
    return null;
  }
  if (url.searchParams.has('token')) return null;
  try {
    const sessionUrl = new URL('/__burette/agent-session/session.json', url);
    if (url.searchParams.has('shellToken')) sessionUrl.searchParams.set('shellToken', url.searchParams.get('shellToken'));
    const response = await fetchWithTimeout(sessionUrl.toString(), 1500);
    if (!response.ok) return null;
    const session = await response.json();
    return typeof session?.sessionDir === 'string' && session.sessionDir.trim() ? session.sessionDir : null;
  } catch (_) {
    return null;
  }
}

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function waitForDesktopAction(actionsPath, observePath, actionId, waitMs) {
  const deadline = Date.now() + waitMs;
  while (Date.now() <= deadline) {
    const actionsFile = await readJsonFile(actionsPath, { actions: [] });
    const action = (Array.isArray(actionsFile.actions) ? actionsFile.actions : []).find(item => item.id === actionId);
    if (action && ['completed', 'failed'].includes(action.status)) {
      if (action.status === 'completed' && desktopActionNeedsEffectConfirmation(action)) {
        const confirmed = await waitForDesktopActionEffect(observePath, action, deadline);
        if (!confirmed) fail('ACTION_EFFECT_TIMEOUT', `Action ${actionId} completed, but its workspace effect was not observed.`, 1, { action: publicDesktopAction(action) });
      }
      return { ok: action.status === 'completed', action: publicDesktopAction(action) };
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  fail('ACTION_TIMEOUT', `Timed out waiting for action ${actionId}.`, 1);
}

function desktopActionNeedsEffectConfirmation(action) {
  const type = action?.action?.type;
  const operation = action?.action?.operation;
  return type === 'open_ketcher'
    || (type === 'manage_tabs' && ['focus', 'next', 'previous', 'open_file', 'close', 'move'].includes(operation));
}

async function waitForDesktopActionEffect(observePath, action, deadline) {
  const type = action?.action?.type;
  const operation = action?.action?.operation;
  const result = action?.result?.result;
  const tabId = typeof result?.tabId === 'string' ? result.tabId : typeof action?.action?.tabId === 'string' ? action.action.tabId : null;
  while (Date.now() <= deadline) {
    const observe = await readJsonFile(observePath, null);
    if (type === 'open_ketcher' && observe?.activeSurface?.kind === 'ketcher' && observe.activeSurface.ready === true) return true;
    if (type === 'manage_tabs') {
      if (['focus', 'next', 'previous'].includes(operation) && tabId && observe?.activeTabId === tabId) return true;
      if (operation === 'open_file' && observe?.activeDocument?.path === action.action.path && observe.activeDocument.ready === true) return true;
      if (operation === 'close' && tabId && Array.isArray(observe?.tabs) && !observe.tabs.some(tab => tab?.id === tabId)) return true;
      if (operation === 'move' && tabId && Number.isInteger(result?.toIndex) && observe?.tabs?.[result.toIndex]?.id === tabId) return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(1, deadline - Date.now()))));
  }
  return false;
}

function publicDesktopAction(action) {
  return {
    id: action.id,
    type: action.action?.type || null,
    status: action.status,
    createdAt: action.createdAt || null,
    dispatchedAt: action.dispatchedAt || null,
    completedAt: action.completedAt || null,
    result: action.result || null
  };
}

async function waitForAction(url, actionId, waitMs) {
  const deadline = Date.now() + waitMs;
  while (Date.now() <= deadline) {
    const response = await fetch(buildAgentUrl(url, '/__agent/observe'));
    const body = await response.text();
    if (!response.ok) {
      fail('OBSERVE_FAILED', `Observe request failed with HTTP ${response.status}.`, 1, body);
    }
    const observed = parseJsonBody(body, 'Observe response was not JSON.');
    const action = (observed.actions?.recent || []).find(item => item.id === actionId) || observed.actions?.last;
    if (action?.id === actionId && ['completed', 'failed'].includes(action.status)) {
      return { ...observed, ok: action.status === 'completed' && action.result?.ok !== false, action };
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  fail('ACTION_TIMEOUT', `Timed out waiting for action ${actionId}.`, 1);
}

function boundedAgentActions(actions) {
  const pending = actions.filter(item => !['completed', 'failed'].includes(item?.status));
  const completed = actions.filter(item => ['completed', 'failed'].includes(item?.status));
  const completedLimit = Math.max(0, MAX_AGENT_ACTION_HISTORY - pending.length);
  const keep = new Set([...pending, ...completed.slice(-completedLimit)]);
  return actions.filter(item => keep.has(item));
}

function parseJsonBody(body, message) {
  try {
    return JSON.parse(body);
  } catch (error) {
    fail('INVALID_RESPONSE', message, 1, { message: error?.message, body });
  }
}

async function readJsonFile(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (fallback !== undefined) return fallback;
    fail('READ_FAILED', `${path}: ${error?.message || String(error)}`, 1);
  }
}

async function writeJsonFile(path, value) {
  await writeWorkbenchArtifact(path, Buffer.from(`${JSON.stringify(value, null, 2)}\n`), { overwrite: true });
}

function buildAgentUrl(input, pathname) {
  let parsed;
  try {
    parsed = new URL(input);
  } catch (error) {
    fail('INVALID_ARGS', `Invalid --url value: ${error?.message || String(error)}.`, 2);
  }
  const token = parsed.searchParams.get('token');
  parsed.pathname = pathname;
  parsed.search = '';
  if (token) parsed.searchParams.set('token', token);
  return parsed;
}

main().catch(error => {
  fail('UNHANDLED_ERROR', error?.message || String(error), 1, error?.stack);
});
