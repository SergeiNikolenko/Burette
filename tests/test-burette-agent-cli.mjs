#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, get as httpGet } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';

function get(url, headers = {}) {
  return new Promise((resolveRequest, rejectRequest) => {
    httpGet(new URL(url), { headers }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolveRequest({
        statusCode: response.statusCode,
        headers: response.headers,
        body,
      }));
    }).on('error', rejectRequest);
  });
}

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForReady(child) {
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const start = stdout.indexOf('{');
    const end = stdout.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(stdout.slice(start, end + 1));
    }
    if (child.exitCode != null) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`agent-preview did not become ready. stdout=${stdout} stderr=${stderr}`);
}

function runCli(args) {
  return spawnSync(process.execPath, ['scripts/burette-agent.mjs', ...args], {
    encoding: 'utf8'
  });
}

function runCliWithEnv(args, env) {
  return spawnSync(process.execPath, ['scripts/burette-agent.mjs', ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

const port = await freePort();
const child = spawn(process.execPath, ['scripts/agent-preview.mjs', 'samples/mini.pdb', '--port', String(port)], {
  stdio: ['ignore', 'pipe', 'pipe']
});

try {
  const cliSource = await readFile(resolve('scripts/burette-agent.mjs'), 'utf8');
  assert.match(cliSource, /'browser-agent-shell'/);
  assert.match(cliSource, /'browser-dev-shell'/);
  assert.match(cliSource, /function openAuto\(file, options\)/);
  assert.match(cliSource, /function openBrowserPreview\(file, options/);
  assert.match(cliSource, /function openBrowserAgentShell\(file, options\)/);
  assert.match(cliSource, /function openPrebuiltBrowserAgentShell/);
  assert.match(cliSource, /agent-shell-server\.mjs/);
  assert.match(cliSource, /BURETTE_AGENT_SHELL_DIST_DIR/);
  assert.match(cliSource, /runtime: 'prebuilt-static'/);
  assert.match(cliSource, /await allocatePort\(host\)/);
  assert.match(cliSource, /mkdtemp\(resolve\(tmpdir\(\), 'burette-agent-shell-'\)\)/);
  assert.match(cliSource, /BURETTE_AGENT_SHELL_SESSION_DIR: sessionDir/);
  assert.match(cliSource, /const logPath = resolve\(sessionDir, 'server\.log'\)/);
  assert.match(cliSource, /VITE_BURETTE_AGENT_SHELL: '1'/);
  assert.match(cliSource, /VITE_BURETTE_DEV_INSTANCE: 'agent'/);
  assert.match(cliSource, /url\.searchParams\.set\('devFiles', initialFile\)/);
  assert.match(cliSource, /url\.searchParams\.set\('agentLayout', 'focus'\)/);
  assert.match(cliSource, /sessionDir,/);
  assert.match(cliSource, /async function browserShellSessionDir\(urlText\)/);
  assert.match(cliSource, /async function assertSessionResponsive\(sessionDir\)/);
  assert.match(cliSource, /return \{ \.\.\.observed, ok: action\.status === 'completed' && action\.result\?\.ok !== false, action \};/);
  assert.match(cliSource, /BROWSER_AGENT_SHELL_UNAVAILABLE/);
  assert.match(cliSource, /BROWSER_AGENT_SHELL_FAILED/);
  assert.match(cliSource, /readLogTail/);
  assert.match(cliSource, /logPath,/);
  assert.match(cliSource, /observe: `node scripts\/burette-agent\.mjs observe --session-dir/);
  assert.match(cliSource, /act: `node scripts\/burette-agent\.mjs act --session-dir/);
  assert.match(cliSource, /function desktopOpenArgs\(app, sessionDir, file\)/);
  assert.match(cliSource, /spawn\('open', desktopOpenArgs\(app, sessionDir, resolve\(file\)\)/);
  assert.match(cliSource, /return \['-n', app, \.\.\.agentArgs\];/);
  assert.match(cliSource, /return \['-n', '-a', app, \.\.\.agentArgs\];/);

  const ready = await waitForReady(child);
  const observed = runCli(['observe', '--url', ready.url]);
  assert.equal(observed.status, 0, observed.stderr);
  const payload = JSON.parse(observed.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.apiVersion, 'burette-agent-cli/v1');
  assert.equal(payload.result.apiVersion, 'burette-agent-control/v1');
  assert.equal(payload.result.mode, 'browser-preview');
  assert.equal(payload.result.activeDocument.title, 'mini.pdb');
  assert.equal(payload.result.scene.known, false);

  const actionFile = resolve(tmpdir(), `burette-agent-action-${process.pid}.json`);
  await writeFile(actionFile, JSON.stringify({ type: 'reset_camera' }));
  const statusAlias = runCli(['status', '--url', ready.url]);
  assert.equal(statusAlias.status, 0, statusAlias.stderr);
  assert.equal(JSON.parse(statusAlias.stdout).result.activeDocument.title, 'mini.pdb');
  const actionFileResult = runCli(['action', '--url', ready.url, '--action-file', actionFile]);
  assert.equal(actionFileResult.status, 0, actionFileResult.stderr);
  assert.equal(JSON.parse(actionFileResult.stdout).result.action.type, 'reset_camera');
  const namedSceneResult = runCli(['scene', 'show-surface', '--url', ready.url]);
  assert.equal(namedSceneResult.status, 0, namedSceneResult.stderr);
  assert.equal(JSON.parse(namedSceneResult.stdout).result.action.type, 'show_surface');
  const stdinResult = spawnSync(process.execPath, ['scripts/burette-agent.mjs', 'action', '--url', ready.url, '--stdin'], {
    encoding: 'utf8',
    input: JSON.stringify({ type: 'hide_waters' })
  });
  assert.equal(stdinResult.status, 0, stdinResult.stderr);
  assert.equal(JSON.parse(stdinResult.stdout).result.action.type, 'hide_waters');
  const oversizedInput = spawnSync(process.execPath, ['scripts/burette-agent.mjs', 'action', '--url', ready.url, '--stdin'], {
    encoding: 'utf8',
    input: JSON.stringify({ type: 'reset_camera', padding: 'x'.repeat(256 * 1024) })
  });
  assert.equal(oversizedInput.status, 2);
  assert.equal(JSON.parse(oversizedInput.stderr).error.code, 'INVALID_ARGS');
  await rm(actionFile, { force: true });

  const action = runCli(['act', '--url', ready.url, '{"type":"reset_camera"}']);
  assert.equal(action.status, 0, action.stderr);
  const actionPayload = JSON.parse(action.stdout);
  assert.equal(actionPayload.ok, true);
  assert.equal(actionPayload.apiVersion, 'burette-agent-cli/v1');
  assert.equal(actionPayload.result.ok, true);
  assert.equal(actionPayload.result.action.status, 'queued');
  assert.equal(actionPayload.result.action.type, 'reset_camera');

  const sceneAction = runCli(['act', '--url', ready.url, '{"type":"hide_waters"}']);
  assert.equal(sceneAction.status, 0, sceneAction.stderr);
  const sceneActionPayload = JSON.parse(sceneAction.stdout);
  assert.equal(sceneActionPayload.ok, true);
  assert.equal(sceneActionPayload.result.action.status, 'queued');
  assert.equal(sceneActionPayload.result.action.type, 'hide_waters');

  const sceneSpec = runCli(['act', '--url', ready.url, '{"type":"apply_scene","components":[{"selector":"protein","label":"Protein","highlight":true},{"selector":{"chain":"A","range":[1,3]},"label":"Active loop","select":true,"focus":true}]}']);
  assert.equal(sceneSpec.status, 0, sceneSpec.stderr);
  const sceneSpecPayload = JSON.parse(sceneSpec.stdout);
  assert.equal(sceneSpecPayload.ok, true);
  assert.equal(sceneSpecPayload.result.action.status, 'queued');
  assert.equal(sceneSpecPayload.result.action.type, 'apply_scene');

  const browserPanel = runCli(['render-panel', '--url', ready.url, '--kind', 'markdown', '--file', 'README.md']);
  assert.equal(browserPanel.status, 0, browserPanel.stderr);
  const browserPanelPayload = JSON.parse(browserPanel.stdout);
  assert.equal(browserPanelPayload.ok, true);
  assert.equal(browserPanelPayload.result.action.status, 'queued');
  assert.equal(browserPanelPayload.result.action.type, 'render_panel');

  const invalidAction = runCli(['act', '--url', ready.url, '{"type":"delete_everything"}']);
  assert.equal(invalidAction.status, 1);
  const invalidActionError = JSON.parse(invalidAction.stderr);
  assert.equal(invalidActionError.ok, false);
  assert.equal(invalidActionError.error.code, 'ACT_FAILED');

  const missingUrl = runCli(['observe']);
  assert.equal(missingUrl.status, 2);
  const missingUrlError = JSON.parse(missingUrl.stderr);
  assert.equal(missingUrlError.ok, false);
  // The same message reaches MCP callers, so it names the parameter and the flag.
  assert.match(missingUrlError.error.message, /requires url \(--url\).*sessionDir \(--session-dir\)/u);

  const fakeBin = await mkdtemp(resolve(tmpdir(), 'burette-fake-vp-'));
  const fakeVp = resolve(fakeBin, 'vp');
  await writeFile(fakeVp, '#!/bin/sh\necho "fake vp native binding failure" >&2\nexit 42\n');
  await chmod(fakeVp, 0o755);
  try {
    const prebuiltDist = await mkdtemp(resolve(tmpdir(), 'burette-agent-shell-dist-'));
    await mkdir(resolve(prebuiltDist, 'assets'), { recursive: true });
    await writeFile(resolve(prebuiltDist, 'index.html'), '<!doctype html><title>Burette Agent Shell</title><main>ready</main>');
    try {
      for (const [mode, host] of [
        ['browser-agent-shell', '0.0.0.0'],
        ['browser-preview', '192.0.2.1'],
      ]) {
        const invalidHost = runCliWithEnv(['open', '--mode', mode, '--host', host, 'samples/mini.pdb'], {
          BURETTE_AGENT_SHELL_DIST_DIR: prebuiltDist,
          PATH: `${fakeBin}:${process.env.PATH}`,
        });
        if (invalidHost.status === 0) {
          const unexpectedPayload = JSON.parse(invalidHost.stdout);
          if (unexpectedPayload.result?.processId) {
            try {
              process.kill(unexpectedPayload.result.processId, 'SIGTERM');
            } catch {}
          }
        }
        assert.equal(invalidHost.status, 2, `${mode} accepted ${host}`);
        assert.equal(JSON.parse(invalidHost.stderr).error.code, 'INVALID_HOST');
      }
      const prebuiltShell = runCliWithEnv(['open', '--mode', 'browser-agent-shell', 'samples/mini.pdb'], {
        BURETTE_AGENT_SHELL_DIST_DIR: prebuiltDist,
        PATH: `${fakeBin}:${process.env.PATH}`,
      });
      assert.equal(prebuiltShell.status, 0, prebuiltShell.stderr);
      const prebuiltPayload = JSON.parse(prebuiltShell.stdout);
      const shellToken = new URL(prebuiltPayload.result.url).searchParams.get('shellToken');
      assert.ok(shellToken);
      const shellHeaders = { Authorization: `Bearer ${shellToken}` };
      const shellFetch = (url, options = {}) => fetch(url, { ...options, headers: { ...options.headers, ...shellHeaders } });
      assert.equal(prebuiltPayload.ok, true);
      assert.equal(prebuiltPayload.result.mode, 'browser-agent-shell');
      assert.equal(prebuiltPayload.result.runtime, 'prebuilt-static');
      assert.equal(new URL(prebuiltPayload.result.url).searchParams.get('agentLayout'), 'focus');
      const fsUrl = new URL(`/@fs${resolve('samples/mini.pdb')}`, prebuiltPayload.result.url);
      const fsResponse = await shellFetch(fsUrl);
      assert.equal(fsResponse.status, 200);
      assert.match(await fsResponse.text(), /^HEADER\s+MINI GLY-ALA PEPTIDE/u);
      const viewerRuntimeUrl = new URL(`/@fs${resolve('PreviewExtension/Web/viewer-shell.js')}`, prebuiltPayload.result.url);
      const viewerRuntimeResponse = await shellFetch(viewerRuntimeUrl);
      assert.equal(viewerRuntimeResponse.status, 200);
      assert.match(await viewerRuntimeResponse.text(), /window\.BuretteViewerShell/);
      const stableViewerRuntimeResponse = await shellFetch(new URL('/__burette/runtime/viewer.js', prebuiltPayload.result.url));
      assert.equal(stableViewerRuntimeResponse.status, 200);
      assert.match(stableViewerRuntimeResponse.headers.get('content-type') ?? '', /^text\/javascript\b/u);
      assert.match(await stableViewerRuntimeResponse.text(), /BuretteAgent|BuretteDataBase64|molstar/u);
      const nativeComputeStatusResponse = await shellFetch(new URL('/__burette/native-compute', prebuiltPayload.result.url));
      assert.equal(nativeComputeStatusResponse.status, 200);
      assert.match(nativeComputeStatusResponse.headers.get('content-type') ?? '', /^application\/json\b/u);
      const nativeComputeStatus = await nativeComputeStatusResponse.json();
      assert.equal(typeof nativeComputeStatus.available, 'boolean');
      assert.equal(Array.isArray(nativeComputeStatus.operations), true);
      if (nativeComputeStatus.available) {
        assert.deepEqual(nativeComputeStatus.operations, [
          'generate3d',
          'generateEnsemble',
          'optimizeGeometry',
          'semiempiricalRm1',
          'alignPoses',
          'chemicalSpace',
          'chemicalSpaceCluster',
        ]);
      }
      const invalidNativeComputeResponse = await shellFetch(new URL('/__burette/native-compute', prebuiltPayload.result.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: '{}',
      });
      assert.equal(invalidNativeComputeResponse.status, 500);
      assert.doesNotMatch(await invalidNativeComputeResponse.text(), /Method not allowed/u);
      for (const [runtimePath, contentType] of [
        ['viewer-bootstrap.js', /^text\/javascript\b/u],
        ['trajectory-smoothing.js', /^text\/javascript\b/u],
        ['grid-viewer.js', /^text\/javascript\b/u],
        ['grid-ui.js', /^text\/javascript\b/u],
        ['grid.css', /^text\/css\b/u],
        ['openchemlib/openchemlib.js', /^text\/javascript\b/u],
        ['rdkit/RDKit_minimal.js', /^text\/javascript\b/u],
        ['rdkit/RDKit_minimal.wasm', /^application\/wasm\b/u],
      ]) {
        const response = await shellFetch(new URL(`/__burette/runtime/${runtimePath}`, prebuiltPayload.result.url));
        assert.equal(response.status, 200, runtimePath);
        assert.match(response.headers.get('content-type') ?? '', contentType, runtimePath);
        assert.equal((await response.arrayBuffer()).byteLength > 0, true, runtimePath);
      }
      const reusedSession = runCliWithEnv([
        'open',
        '--mode', 'browser-agent-shell',
        '--session-dir', prebuiltPayload.result.sessionDir,
        'samples/mini.pdb',
      ], {
        BURETTE_AGENT_SHELL_DIST_DIR: prebuiltDist,
        PATH: `${fakeBin}:${process.env.PATH}`,
      });
      if (reusedSession.status === 0) {
        const unexpectedPayload = JSON.parse(reusedSession.stdout);
        if (unexpectedPayload.result?.processId) {
          try {
            process.kill(unexpectedPayload.result.processId, 'SIGTERM');
          } catch {}
        }
      }
      assert.equal(reusedSession.status, 1);
      const reusedSessionError = JSON.parse(reusedSession.stderr);
      assert.equal(reusedSessionError.error.code, 'SESSION_IN_USE');
      for (const invalidUrl of [
        'file:///tmp/not-a-browser-session',
        'https://localhost:443/',
        'http://192.0.2.1:9/',
      ]) {
        const invalidSessionDir = await mkdtemp(resolve(tmpdir(), 'burette-agent-invalid-session-'));
        try {
          await writeFile(resolve(invalidSessionDir, 'session.json'), JSON.stringify({
            mode: 'browser-dev-shell',
            url: invalidUrl,
          }));
          const invalidSession = runCliWithEnv([
            'open',
            '--mode', 'browser-agent-shell',
            '--session-dir', invalidSessionDir,
            'samples/mini.pdb',
          ], {
            BURETTE_AGENT_SHELL_DIST_DIR: prebuiltDist,
            PATH: `${fakeBin}:${process.env.PATH}`,
          });
          if (invalidSession.status === 0) {
            const unexpectedPayload = JSON.parse(invalidSession.stdout);
            if (unexpectedPayload.result?.processId) {
              try {
                process.kill(unexpectedPayload.result.processId, 'SIGTERM');
              } catch {}
            }
          }
          assert.equal(invalidSession.status, 1, invalidUrl);
          assert.equal(JSON.parse(invalidSession.stderr).error.code, 'INVALID_SESSION_URL', invalidUrl);
        } finally {
          await rm(invalidSessionDir, { recursive: true, force: true });
        }
      }
      const wasmUrl = new URL(`/@fs${resolve('PreviewExtension/Web/rdkit/RDKit_minimal.wasm')}`, prebuiltPayload.result.url);
      const wasmResponse = await shellFetch(wasmUrl);
      assert.equal(wasmResponse.status, 200);
      assert.equal(wasmResponse.headers.get('content-type'), 'application/wasm');
      assert.equal(Buffer.from(await wasmResponse.arrayBuffer()).subarray(0, 4).toString('hex'), '0061736d');
      const rdkitWasmRouteResponse = await shellFetch(new URL('/__burette/rdkit-wasm', prebuiltPayload.result.url));
      assert.equal(rdkitWasmRouteResponse.status, 200);
      assert.equal(rdkitWasmRouteResponse.headers.get('content-type'), 'application/wasm');
      assert.equal(Buffer.from(await rdkitWasmRouteResponse.arrayBuffer()).subarray(0, 4).toString('hex'), '0061736d');
      const miniFsPath = resolve('samples/mini.pdb').split('/').map(encodeURIComponent).join('/');
      const miniFs = await get(`${prebuiltPayload.result.url.split('?')[0]}@fs/${miniFsPath}`, shellHeaders);
      assert.equal(miniFs.statusCode, 200);
      assert.match(miniFs.body, /^HEADER\s+MINI GLY-ALA PEPTIDE/u);
      assert.doesNotMatch(miniFs.body, /Burette Agent Shell/);
      const shellSessionDir = prebuiltPayload.result.sessionDir;
      const shellSession = JSON.parse(await readFile(resolve(shellSessionDir, 'session.json'), 'utf8'));
      assert.equal(shellSession.allowedRoots.includes(resolve('samples')), true);
      const shellActionsBefore = await readFile(resolve(shellSessionDir, 'actions.json'), 'utf8');
      // The shell server answers 403 outside its roots; act must say so before queueing.
      for (const action of [
        { type: 'manage_tabs', operation: 'open_file', path: resolve('README.md') },
        { type: 'open_files', paths: [resolve('samples/mini.pdb'), resolve('README.md')] },
        { type: 'render_panel', kind: 'markdown', file: 'README.md' },
      ]) {
        const outsideRoot = runCli(['act', '--url', prebuiltPayload.result.url, JSON.stringify(action), '--wait-ms', '1000']);
        assert.equal(outsideRoot.status, 1, `${action.type}: ${outsideRoot.stdout}`);
        const outsideRootError = JSON.parse(outsideRoot.stderr).error;
        assert.equal(outsideRootError.code, 'PATH_NOT_ALLOWED', action.type);
        assert.match(outsideRootError.message, /outside this workspace's allowed roots/u);
        assert.equal(outsideRootError.details.resolvedPath, resolve('README.md'));
      }
      const unsupportedGridAction = runCli(['act', '--url', prebuiltPayload.result.url, '{"type":"grid_sort"}']);
      assert.equal(unsupportedGridAction.status, 2);
      assert.equal(JSON.parse(unsupportedGridAction.stderr).error.code, 'UNSUPPORTED_ACTION');
      assert.equal(await readFile(resolve(shellSessionDir, 'actions.json'), 'utf8'), shellActionsBefore);
      const insideRoot = runCli(['act', '--url', prebuiltPayload.result.url, JSON.stringify({ type: 'open_files', paths: [resolve('samples/mini.pdb')] })]);
      assert.equal(insideRoot.status, 0, insideRoot.stderr);
      assert.equal(JSON.parse(insideRoot.stdout).result.action.status, 'queued');
      const finderIcon = await get(`${prebuiltPayload.result.url.split('?')[0]}__burette/app-icon/finder.png`, shellHeaders);
      if (process.platform === 'darwin') {
        assert.equal(finderIcon.statusCode, 200);
        assert.match(finderIcon.headers['content-type'] ?? '', /^image\/png\b/u);
      } else {
        assert.equal(finderIcon.statusCode, 404);
        assert.deepEqual(JSON.parse(finderIcon.body), { error: 'Icon not found' });
      }
      assert.doesNotMatch(finderIcon.body, /Burette Agent Shell/);
      const closed = runCli(['close', '--session-dir', prebuiltPayload.result.sessionDir]);
      assert.equal(closed.status, 0, closed.stderr);
      assert.deepEqual(JSON.parse(closed.stdout).result, { closed: true, alreadyStopped: false });
      await assert.rejects(get(new URL('/healthz', prebuiltPayload.result.url)));
      const closedAgain = runCli(['close', '--session-dir', prebuiltPayload.result.sessionDir]);
      assert.deepEqual(JSON.parse(closedAgain.stdout).result, { closed: false, alreadyStopped: true });
      const staleAssetDist = await mkdtemp(resolve(tmpdir(), 'burette-agent-stale-shell-dist-'));
      try {
        await writeFile(resolve(staleAssetDist, 'index.html'), '<!doctype html><script src="/@fs/tmp/stale/Burette/PreviewExtension/Web/viewer.js"></script>');
        const staleAssetShell = runCliWithEnv(['open', '--mode', 'browser-agent-shell', 'samples/mini.pdb'], {
          BURETTE_AGENT_SHELL_DIST_DIR: staleAssetDist,
          PATH: `${fakeBin}:${process.env.PATH}`,
        });
        assert.equal(staleAssetShell.status, 0, staleAssetShell.stderr);
        const staleAssetPayload = JSON.parse(staleAssetShell.stdout);
        const staleAsset = await get(`${staleAssetPayload.result.url.split('?')[0]}@fs/tmp/stale/Burette/PreviewExtension/Web/viewer.js`, { Authorization: `Bearer ${new URL(staleAssetPayload.result.url).searchParams.get('shellToken')}` });
        assert.equal(staleAsset.statusCode, 200);
        assert.match(staleAsset.body, /BuretteAgent|BuretteDataBase64|molstar/u);
        assert.doesNotMatch(staleAsset.body, /Burette Agent Shell/);
        if (staleAssetPayload.result.processId) {
          try {
            process.kill(staleAssetPayload.result.processId, 'SIGTERM');
          } catch {}
        }
      } finally {
        await rm(staleAssetDist, { recursive: true, force: true });
      }
    } finally {
      await rm(prebuiltDist, { recursive: true, force: true });
    }

    const failedShell = runCliWithEnv(['open', '--mode', 'browser-agent-shell', 'samples/mini.pdb'], {
      BURETTE_AGENT_SHELL_FORCE_VP: '1',
      PATH: `${fakeBin}:${process.env.PATH}`,
    });
    assert.equal(failedShell.status, 1);
    const failedPayload = JSON.parse(failedShell.stderr);
    assert.equal(failedPayload.ok, false);
    assert.equal(failedPayload.error.code, 'BROWSER_AGENT_SHELL_FAILED');
    assert.match(failedPayload.error.details.logTail, /fake vp native binding failure/);
    const autoFallback = runCliWithEnv(['open', '--mode', 'auto', 'samples/mini.pdb'], {
      BURETTE_AGENT_SHELL_FORCE_VP: '1',
      PATH: `${fakeBin}:${process.env.PATH}`,
    });
    assert.equal(autoFallback.status, 0, autoFallback.stderr);
    const autoFallbackPayload = JSON.parse(autoFallback.stdout);
    assert.equal(autoFallbackPayload.ok, true);
    assert.equal(autoFallbackPayload.result.mode, 'browser-preview');
    assert.equal(autoFallbackPayload.result.fallback.from, 'browser-agent-shell');
    assert.equal(autoFallbackPayload.result.fallback.reason.code, 'BROWSER_AGENT_SHELL_FAILED');
    const occupiedDir = autoFallbackPayload.result.sessionDir;
    const preserved = { 'session.json': '{"mode":"browser-preview"}\n', 'actions.json': '{"actions":[{"id":"keep"}]}\n' };
    for (const [name, contents] of Object.entries(preserved)) await writeFile(resolve(occupiedDir, name), contents);
    const conflict = runCli(['open', '--mode', 'browser-agent-shell', '--session-dir', occupiedDir, 'samples/mini.pdb']);
    assert.equal(conflict.status, 1);
    assert.equal(JSON.parse(conflict.stderr).error.code, 'SESSION_IN_USE');
    for (const [name, contents] of Object.entries(preserved)) assert.equal(await readFile(resolve(occupiedDir, name), 'utf8'), contents);
    if (autoFallbackPayload.result.processId) {
      try {
        process.kill(autoFallbackPayload.result.processId, 'SIGTERM');
      } catch {}
    }
  } finally {
    await rm(fakeBin, { recursive: true, force: true });
  }
  assert.equal(missingUrlError.error.code, 'INVALID_ARGS');

  const sessionDir = await mkdtemp(resolve(tmpdir(), 'burette-agent-cli-test-'));
  try {
    const invalidSessionDir = resolve(sessionDir, 'not-a-session');
    await mkdir(invalidSessionDir);
    const invalidSessionAction = runCli(['act', '--session-dir', invalidSessionDir, '{"type":"reset_camera"}']);
    assert.equal(invalidSessionAction.status, 1);
    assert.equal(JSON.parse(invalidSessionAction.stderr).error.code, 'INVALID_SESSION_DIRECTORY');

    const desktop = runCli(['open', '--mode', 'desktop-app', '--session-dir', sessionDir, '--no-launch', 'samples/mini.pdb']);
    assert.equal(desktop.status, 0, desktop.stderr);
    const desktopPayload = JSON.parse(desktop.stdout);
    assert.equal(desktopPayload.ok, true);
    assert.equal(desktopPayload.result.mode, 'desktop-app');
    assert.equal(desktopPayload.result.sessionDir, sessionDir);
    assert.equal(desktopPayload.result.launched, false);
    const sessionLink = new URL(desktopPayload.result.deepLink);
    assert.equal(sessionLink.protocol, 'burette:');
    assert.equal(sessionLink.hostname, 'session');
    await rm(resolve(homedir(), 'Library/Application Support/com.local.BuretteV10/deep-links', `${sessionLink.pathname.slice(1)}.json`));

    const session = JSON.parse(await readFile(resolve(sessionDir, 'session.json'), 'utf8'));
    assert.equal(session.mode, 'desktop-app');
    assert.deepEqual(session.initialPaths, [resolve('samples/mini.pdb')]);

    await writeFile(resolve(sessionDir, 'observe.json'), JSON.stringify({
      apiVersion: 'burette-agent-control/v1',
      mode: 'desktop-app',
      activeDocument: { ready: true, title: 'mini.pdb' }
    }));
    const desktopObserve = runCli(['observe', '--session-dir', sessionDir]);
    assert.equal(desktopObserve.status, 0, desktopObserve.stderr);
    const desktopObservePayload = JSON.parse(desktopObserve.stdout);
    assert.equal(desktopObservePayload.ok, true);
    assert.equal(desktopObservePayload.result.mode, 'desktop-app');
    assert.equal(desktopObservePayload.result.activeDocument.title, 'mini.pdb');

    const desktopAction = runCli(['act', '--session-dir', sessionDir, '{"type":"open_files","paths":["samples/mini.pdb"]}']);
    assert.equal(desktopAction.status, 0, desktopAction.stderr);
    const desktopActionPayload = JSON.parse(desktopAction.stdout);
    assert.equal(desktopActionPayload.ok, true);
    assert.equal(desktopActionPayload.result.action.status, 'queued');
    assert.equal(desktopActionPayload.result.action.type, 'open_files');

    const panel = runCli(['render-panel', '--session-dir', sessionDir, '--kind', 'markdown', '--file', 'README.md']);
    assert.equal(panel.status, 0, panel.stderr);
    const panelPayload = JSON.parse(panel.stdout);
    assert.equal(panelPayload.ok, true);
    assert.equal(panelPayload.result.action.status, 'queued');
    assert.equal(panelPayload.result.action.type, 'render_panel');
    const panelActionsFile = JSON.parse(await readFile(resolve(sessionDir, 'actions.json'), 'utf8'));
    assert.equal(panelActionsFile.actions.at(-1).action.kind, 'markdown');
    assert.equal(panelActionsFile.actions.at(-1).action.file, resolve('README.md'));

    const invalidPanel = runCli(['render-panel', '--session-dir', sessionDir, '--kind', 'image', '--file', 'README.md']);
    assert.equal(invalidPanel.status, 2);
    const invalidPanelError = JSON.parse(invalidPanel.stderr);
    assert.equal(invalidPanelError.error.code, 'INVALID_ARGS');

    const badScene = runCli(['open', '--mode', 'browser-agent-shell', 'README.md', '--scene', 'bogus']);
    assert.equal(badScene.status, 2);
    assert.equal(JSON.parse(badScene.stderr).error.code, 'INVALID_ARGS');

    const tooFewScene = runCli(['open', '--mode', 'browser-agent-shell', 'samples/mini.pdb', '--scene', 'structureAll']);
    assert.equal(tooFewScene.status, 2);
    assert.equal(JSON.parse(tooFewScene.stderr).error.code, 'INVALID_ARGS');

    const actionsFile = JSON.parse(await readFile(resolve(sessionDir, 'actions.json'), 'utf8'));
    const queued = actionsFile.actions[0];
    queued.status = 'completed';
    queued.completedAt = new Date().toISOString();
    queued.result = { ok: true, command: 'open_files', result: { pathCount: 1 } };
    await writeFile(resolve(sessionDir, 'actions.json'), JSON.stringify(actionsFile));

    const waitedAction = runCli(['act', '--session-dir', sessionDir, '{"type":"reset_camera"}', '--wait-ms', '1000']);
    assert.equal(waitedAction.status, 1);
    const waitedActionError = JSON.parse(waitedAction.stderr);
    assert.equal(waitedActionError.error.code, 'ACTION_TIMEOUT');

    const completedHistory = Array.from({ length: 140 }, (_, index) => ({
      id: `completed-${index}`,
      action: { type: 'reset_camera' },
      status: 'completed',
      createdAt: new Date(index * 1000).toISOString(),
      completedAt: new Date(index * 1000 + 1).toISOString(),
    }));
    await writeFile(resolve(sessionDir, 'actions.json'), JSON.stringify({
      apiVersion: 'burette-agent-control/v1',
      actions: completedHistory,
    }));
    const boundedHistoryAction = runCli(['act', '--session-dir', sessionDir, '{"type":"reset_camera"}']);
    assert.equal(boundedHistoryAction.status, 0, boundedHistoryAction.stderr);
    const boundedHistory = JSON.parse(await readFile(resolve(sessionDir, 'actions.json'), 'utf8'));
    assert.equal(boundedHistory.actions.length, 128);
    assert.equal(boundedHistory.actions[0].id, 'completed-13');
    assert.equal(boundedHistory.actions.at(-1).status, 'queued');

    // capture queues a screenshot, writes the returned image and drops the data
    // URI from actions.json once the file exists.
    const invalidCapture = runCli(['capture', '--session-dir', sessionDir, '--width', '800']);
    assert.equal(invalidCapture.status, 2);
    assert.equal(JSON.parse(invalidCapture.stderr).error.code, 'INVALID_ARGS');
    const invalidModel = runCli(['export-model', '--session-dir', sessionDir, '--format', 'stl']);
    assert.equal(invalidModel.status, 2);
    assert.equal(JSON.parse(invalidModel.stderr).error.code, 'INVALID_ARGS');
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==';
    const capturePath = resolve(sessionDir, 'view.png');
    const captureChild = spawn(process.execPath, ['scripts/burette-agent.mjs', 'capture', '--session-dir', sessionDir, '--output', capturePath, '--width', '800', '--height', '600', '--wait-ms', '10000'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let captureStdout = '';
    let captureStderr = '';
    captureChild.stdout.on('data', chunk => { captureStdout += chunk; });
    captureChild.stderr.on('data', chunk => { captureStderr += chunk; });
    const captureExit = new Promise(resolveExit => captureChild.on('exit', resolveExit));
    let queuedCapture = null;
    for (let attempt = 0; attempt < 100 && !queuedCapture; attempt += 1) {
      await new Promise(resolveWait => setTimeout(resolveWait, 50));
      const current = JSON.parse(await readFile(resolve(sessionDir, 'actions.json'), 'utf8'));
      queuedCapture = current.actions.find(item => item.action?.type === 'screenshot');
      if (queuedCapture) {
        assert.deepEqual(queuedCapture.action.args, { format: 'png', width: 800, height: 600 });
        Object.assign(queuedCapture, {
          status: 'completed',
          completedAt: new Date().toISOString(),
          result: { ok: true, command: 'screenshot', result: { dataUri: `data:image/png;base64,${pngBase64}`, mimeType: 'image/png', width: 1, height: 1 } },
        });
        await writeFile(resolve(sessionDir, 'actions.json'), JSON.stringify(current));
      }
    }
    assert.equal(await captureExit, 0, captureStderr);
    assert.deepEqual(JSON.parse(captureStdout).result, {
      path: capturePath,
      mimeType: 'image/png',
      byteCount: Buffer.from(pngBase64, 'base64').length,
      width: 1,
      height: 1,
      transparent: false,
      actionId: queuedCapture.id,
    });
    assert.equal((await readFile(capturePath)).toString('base64'), pngBase64);
    const capturedActions = JSON.parse(await readFile(resolve(sessionDir, 'actions.json'), 'utf8'));
    assert.deepEqual(capturedActions.actions.find(item => item.id === queuedCapture.id).result.result, { mimeType: 'image/png', width: 1, height: 1, path: capturePath });
    const existingCapture = runCli(['capture', '--session-dir', sessionDir, '--output', capturePath]);
    assert.equal(existingCapture.status, 2);
    assert.equal(JSON.parse(existingCapture.stderr).error.code, 'OUTPUT_EXISTS');

    // Unknown action types fail up front, whatever document kind is active.
    const actionsBeforeUnsupported = await readFile(resolve(sessionDir, 'actions.json'), 'utf8');
    for (const actionText of ['{"type":"grid_sort"}', '{"label":"missing type"}', '{"type":"preview_geometry","atoms":[0],"notify":false}',
      ...['geometry_binding', 'update_geometry', 'scalar_field_binding', 'scalar_field_validate', 'show_scalar_field', 'select_source_atom', 'geometry_topology_scene_capture', 'geometry_topology_scene_validate']
        .map(type => JSON.stringify({ type, lease: null, expected: {}, text: 42 }))]) {
      const unsupported = runCli(['act', '--session-dir', sessionDir, actionText, '--wait-ms', '1000']);
      assert.equal(unsupported.status, 2, actionText);
      const unsupportedError = JSON.parse(unsupported.stderr).error;
      assert.equal(unsupportedError.code, 'UNSUPPORTED_ACTION', actionText);
      assert.equal(unsupportedError.details.supportedTypes.includes('reset_camera'), true);
    }
    assert.equal(await readFile(resolve(sessionDir, 'actions.json'), 'utf8'), actionsBeforeUnsupported);
    for (const request of [
      { type: 'indexed_trajectory_frame', limit: 101 },
      { type: 'indexed_trajectory_frame', includeSummary: 'yes' },
      { type: 'indexed_trajectory_frame', expected: { frameIndex: 2, frameCount: 2 } },
      { type: 'indexed_trajectory_frame', rawSource: 'not an allowed field' },
    ]) {
      const invalid = runCli(['act', '--session-dir', sessionDir, JSON.stringify(request), '--wait-ms', '1000']);
      assert.equal(invalid.status, 2);
      assert.equal(JSON.parse(invalid.stderr).error.code, 'INVALID_ARGS');
    }
    assert.equal(await readFile(resolve(sessionDir, 'actions.json'), 'utf8'), actionsBeforeUnsupported);
  } finally {
    await rm(sessionDir, { recursive: true, force: true });
  }

  // The CLI rejects action types before queueing, so its allowlist must match
  // what the shell (use-agent-session.ts) and the Mol* viewer (viewer.js) run.
  const cliTypeList = (name) => {
    const match = cliSource.match(new RegExp(`const ${name} = \\[([^\\]]*)\\];`, 'u'));
    assert.ok(match, name);
    return [...match[1].matchAll(/'([a-z_]+)'/gu)].map(item => item[1]).sort();
  };
  const sourceBody = (source, start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from !== -1 && to !== -1, start);
    return source.slice(from, to);
  };
  const quotedTypes = (body) => [...new Set([
    ...[...body.matchAll(/type === ['"]([a-z_]+)['"]/gu)].map(item => item[1]),
    ...[...body.matchAll(/\[([^\]]*)\]\.includes\(type\)/gu)]
      .flatMap(item => [...item[1].matchAll(/['"]([a-z_]+)['"]/gu)].map(entry => entry[1])),
  ])].sort();
  const viewerSource = await readFile('PreviewExtension/Web/viewer.js', 'utf8');
  const shellSource = await readFile('apps/desktop/src/hooks/use-agent-session.ts', 'utf8');
  // Geometry edits, atom drags, scalar fields and polymer role picks use host-owned source/iframe leases. They do
  // not belong to the public CLI: edits stage through the source, and fields carry
  // a full Cube payload. See renderer-support.md and scalar-field-binding.md.
  const hostOnlyViewerActions = [
    'workspace_scene_snapshot', 'scene_source_paths', 'scene_science_binding', 'scene_science_restore_ack', 'measurement_preview_capture', 'preview_geometry',
    'geometry_binding', 'update_geometry', 'scalar_field_binding', 'scalar_field_validate', 'show_scalar_field', 'select_source_atom', 'geometry_topology_scene_capture', 'geometry_topology_scene_validate',
    'atom_drag', 'atom_draw', 'select_command', 'export_svg', 'record_movie', 'indexed_trajectory_scan', 'calculation_overlay', 'polymer_source_binding', 'polymer_pick_atom', 'polymer_source_release', 'polymer_source_validate',
    'focus_residue', 'residue_view', 'trajectory_rmsd',
  ];
  for (const privateAction of hostOnlyViewerActions) {
    assert.ok(!cliTypeList('SESSION_VIEWER_ACTION_TYPES').includes(privateAction), `${privateAction} must stay outside the public CLI`);
  }
  assert.deepEqual(
    cliTypeList('SESSION_VIEWER_ACTION_TYPES'),
    // Native window handoff and the shell's scene file probe stay outside the public MCP/CLI action contract.
    quotedTypes(sourceBody(viewerSource, 'async function executeBuretteAgentAction(', 'async function captureAgentScene('))
      .filter(type => !hostOnlyViewerActions.includes(type)),
  );
  assert.deepEqual(
    cliTypeList('SESSION_SHELL_ACTION_TYPES'),
    quotedTypes(sourceBody(shellSource, 'async function executeDesktopAgentAction(', 'async function renderPanel(')),
  );

  console.log('burette-agent CLI tests passed');
} finally {
  child.kill('SIGTERM');
}
