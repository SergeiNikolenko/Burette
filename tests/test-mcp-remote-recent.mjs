import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSshConfigHosts, discoverRecentSshHosts, readRemoteRecentCandidates, isValidSshHostAlias } from '../scripts/mcp-remote-recent.mjs';
import { recentMcpDocuments } from '../scripts/mcp-app-session.mjs';

test('parseSshConfigHosts parses concrete aliases and skips wildcards and negations', () => {
  const aliases = parseSshConfigHosts([
    '# comment',
    'Host * !bad',
    'Host Lobachevsky lobachevsky Gauss',
    'Host foo?bar valid-host_1.local',
  ].join('\n'));
  assert.equal(aliases.get('lobachevsky'), 'Lobachevsky');
  assert.equal(aliases.get('gauss'), 'Gauss');
  assert.equal(aliases.get('valid-host_1.local'), 'valid-host_1.local');
  assert.equal(aliases.has('*'), false);
  assert.equal(aliases.has('!bad'), false);
  assert.equal(aliases.has('foo?bar'), false);
  assert.equal(isValidSshHostAlias('-oProxyCommand=bad'), false);
});

test('discoverRecentSshHosts intersects Codex remote hosts with ssh config and skips local host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'burette-ssh-discover-'));
  try {
    await mkdir(join(dir, '.ssh'), { recursive: true });
    await mkdir(join(dir, '.codex'), { recursive: true });
    await writeFile(join(dir, '.ssh/config'), 'Host Lobachevsky\nHost Gauss\nHost LocalMac\n');
    await writeFile(join(dir, '.codex/config.toml'), 'k = "remote-ssh-discovered:Gauss"\n');
    await writeFile(join(dir, '.codex/.codex-global-state.json'), '{"a":"remote-ssh-discovered:Lobachevsky","b":"remote-ssh-discovered:LocalMac","c":"remote-ssh-discovered:NotInSsh"}');
    const hosts = await discoverRecentSshHosts({ homeDir: dir, localHostname: 'LocalMac.local', skipSqlite: true, envHosts: '' });
    assert.deepEqual(hosts, ['Gauss', 'Lobachevsky']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recentMcpDocuments merges local and remote entries newest first and keeps distinct host keys', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'burette-remote-recent-'));
  try {
    const localFile = join(dir, 'local.pdb');
    await writeFile(localFile, 'END\n');
    const desktopRecent = join(dir, 'recent-documents-v1.json');
    await writeFile(desktopRecent, JSON.stringify({
      documents: [{ path: localFile, title: 'local.pdb', extension: 'pdb', openedAt: 1_700_000_000_000 }],
    }));
    const items = await recentMcpDocuments(8, {
      mcpRoot: join(dir, 'mcp'),
      durableRoot: join(dir, 'durable'),
      desktopRecentPath: desktopRecent,
      includeRemote: true,
      fetchRemoteRecent: async () => [
        { host: 'Lobachevsky', path: '/remote/ood50.pdb', label: 'ood50.pdb', format: 'pdb', openedAtMs: 1_800_000_000_000 },
        { host: 'Gauss', path: '/remote/ood50.pdb', label: 'ood50.pdb', format: 'pdb', openedAtMs: 1_750_000_000_000 },
      ],
    });
    assert.equal(items.length, 3);
    assert.equal(items[0].host, 'Lobachevsky');
    assert.equal(items[1].host, 'Gauss');
    assert.equal(items[2].host, undefined);
    assert.equal(items[2].path, localFile);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('readRemoteRecentCandidates caches probe results across calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'burette-remote-cache-'));
  try {
    let probes = 0;
    const cachePath = join(dir, 'cache.json');
    const first = await readRemoteRecentCandidates(['.pdb'], {
      homeDir: dir,
      cachePath,
      hosts: ['Lobachevsky'],
      now: 10_000,
      probeHost: async host => { probes++; return [{ host, path: '/r/a.pdb', label: 'a.pdb', format: 'pdb', openedAtMs: 9_000 }]; },
    });
    const second = await readRemoteRecentCandidates(['.pdb'], {
      homeDir: dir,
      cachePath,
      hosts: ['Lobachevsky'],
      now: 20_000,
      probeHost: async () => { probes++; return []; },
    });
    assert.equal(probes, 1);
    assert.deepEqual(second, first);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('local-viewer bundle includes viewer-react.js and native-viewer-menus.js before viewer.js', async () => {
  const html = await readFile(join(import.meta.dirname, '../plugins/burette-agent/assets/local-viewer.html'), 'utf8');
  const match = /<script id="burette-assets" type="application\/octet-stream">([A-Za-z0-9+/=]+)<\/script>/u.exec(html);
  assert.ok(match, 'local-viewer.html must contain packed runtime archive');
  const assets = JSON.parse(gunzipSync(Buffer.from(match[1], 'base64')).toString('utf8'));
  assert.ok(typeof assets['viewer-react.js'] === 'string' && assets['viewer-react.js'].length > 100);
  assert.ok(typeof assets['native-viewer-menus.js'] === 'string' && assets['native-viewer-menus.js'].includes('BuretteNativeViewerMenus'));
  const ui = await readFile(join(import.meta.dirname, '../plugins/burette-agent/ui/local-viewer.mjs'), 'utf8');
  assert.ok(ui.indexOf("'viewer-react.js'") > 0 && ui.indexOf("'viewer-react.js'") < ui.indexOf("'native-viewer-menus.js'"));
  assert.ok(ui.indexOf("'native-viewer-menus.js'") < ui.indexOf("'viewer.js'"));
});
