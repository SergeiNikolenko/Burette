import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const SSH_HOST_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const REMOTE_CACHE_TTL_MS = 60_000;
const REMOTE_PROBE_TIMEOUT_MS = 2_800;
const REMOTE_FETCH_TIMEOUT_MS = 20_000;
const MAX_REMOTE_FILE_BYTES = 64 * 1024 * 1024;
const MAX_REMOTE_HOSTS = 12;

const REMOTE_RECENT_PYTHON = [
  'import base64, glob, json, os, sys',
  'exts = tuple(json.loads(base64.b64decode(sys.argv[1]).decode("utf-8")))',
  'def ok(p):',
  '    if not isinstance(p, str) or not p.startswith("/"):',
  '        return False',
  '    if "/Application Support/com.local.BuretteV10/compute/artifacts/" in p:',
  '        return False',
  '    lo = p.lower()',
  '    return any(lo.endswith(e) for e in exts)',
  'excluded = []',
  'for d in [os.path.join(os.environ.get("TMPDIR", "/tmp"), "burette-mcp-app"), "/tmp/burette-mcp-app", os.path.expanduser("~/.burette/molecular-sessions")]:',
  '    excluded.append(d)',
  '    try: excluded.append(os.path.realpath(d))',
  '    except Exception: pass',
  'excluded = [e.rstrip("/") + "/" for e in set(excluded) if e]',
  'items = []',
  'for pat in ["/tmp/burette-mcp-app/*/session.json", os.path.expanduser("~/.burette/molecular-sessions/*/session.json")]:',
  '    for sp in glob.glob(pat):',
  '        try:',
  '            mt = int(os.path.getmtime(sp) * 1000)',
  '            docs = json.load(open(sp, encoding="utf-8")).get("documents") or []',
  '            for doc in reversed(docs):',
  '                dp = (doc or {}).get("path")',
  '                if not ok(dp) or any(dp.startswith(ex) for ex in excluded): continue',
  '                items.append((mt, dp, (doc or {}).get("label") or os.path.basename(dp), (doc or {}).get("format") or ""))',
  '        except Exception: pass',
  'for dp in [',
  '    os.path.expanduser("~/Library/Application Support/com.local.BuretteV10/recent-documents-v1.json"),',
  '    os.path.expanduser("~/.config/com.local.BuretteV10/recent-documents-v1.json"),',
  '    os.path.expanduser("~/.local/share/com.local.BuretteV10/recent-documents-v1.json"),',
  ']:',
  '    try:',
  '        docs = json.load(open(dp, encoding="utf-8")).get("documents") or []',
  '        for doc in docs:',
  '            fp = (doc or {}).get("path")',
  '            if not ok(fp): continue',
  '            oa = (doc or {}).get("openedAt")',
  '            mt = int(oa) if isinstance(oa, (int, float)) else 0',
  '            title = (doc or {}).get("title")',
  '            lbl = title.strip() if isinstance(title, str) and title.strip() else os.path.basename(fp)',
  '            ext = (doc or {}).get("extension")',
  '            items.append((mt, fp, lbl, ext.lower() if isinstance(ext, str) else ""))',
  '    except Exception: pass',
  'items.sort(key=lambda x: x[0], reverse=True)',
  'out, seen = [], set()',
  'for mt, fp, lbl, fmt in items:',
  '    if fp in seen: continue',
  '    try:',
  '        if not os.path.isfile(fp): continue',
  '    except Exception: continue',
  '    seen.add(fp)',
  '    out.append({"path": fp, "label": lbl, "format": fmt, "openedAtMs": mt})',
  '    if len(out) >= 10: break',
  'sys.stdout.write(json.dumps(out))',
].join('\n');

const REMOTE_FETCH_PYTHON = [
  'import os, sys',
  'max_bytes = int(sys.argv[1])',
  'path = sys.stdin.read().strip()',
  'if not path.startswith("/") or chr(0) in path:',
  '    sys.exit(2)',
  'st = os.stat(path)',
  'if not os.path.isfile(path) or st.st_size > max_bytes:',
  '    sys.exit(3)',
  'with open(path, "rb") as f:',
  '    while True:',
  '        chunk = f.read(65536)',
  '        if not chunk: break',
  '        sys.stdout.buffer.write(chunk)',
].join('\n');
const REMOTE_FETCH_B64 = Buffer.from(REMOTE_FETCH_PYTHON, 'utf8').toString('base64');

export function isValidSshHostAlias(host) {
  return typeof host === 'string' && SSH_HOST_ALIAS.test(host) && !host.startsWith('-');
}

export function parseSshConfigHosts(content) {
  const aliases = new Map();
  for (const rawLine of String(content || '').split(/\r?\n/u)) {
    const line = rawLine.replace(/#.*$/u, '').trim();
    const match = /^Host\s+(.+)$/iu.exec(line);
    if (!match) continue;
    for (const token of match[1].trim().split(/\s+/u)) {
      if (!token || token.startsWith('!') || /[*?]/u.test(token)) continue;
      if (!isValidSshHostAlias(token)) continue;
      const lower = token.toLowerCase();
      if (!aliases.has(lower)) aliases.set(lower, token);
    }
  }
  return aliases;
}

function extractCodexRemoteHosts(text) {
  const found = [];
  const seen = new Set();
  for (const match of String(text || '').matchAll(/remote-ssh-discovered:([A-Za-z0-9][A-Za-z0-9._-]{0,63})/gu)) {
    const host = match[1];
    const key = host.toLowerCase();
    if (!seen.has(key)) { seen.add(key); found.push(host); }
  }
  return found;
}

function runProcess(command, args, { stdin = null, timeoutMs = REMOTE_PROBE_TIMEOUT_MS, maxBytes = 256 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const finish = (err, stdout) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(stdout);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error(`${command} timed out`));
    }, timeoutMs);
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        child.kill('SIGKILL');
        finish(new Error(`${command} output exceeded limit`));
        return;
      }
      chunks.push(chunk);
    });
    child.on('error', err => finish(err));
    child.on('close', code => {
      if (code === 0) finish(null, Buffer.concat(chunks).toString('utf8'));
      else finish(new Error(`${command} exited with ${code}`));
    });
    if (stdin !== null) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

async function readConfiguredSshAliases(homeDir) {
  const content = await readFile(join(homeDir, '.ssh', 'config'), 'utf8').catch(() => '');
  return parseSshConfigHosts(content);
}

async function readCodexSqliteHosts(homeDir) {
  const dbPath = join(homeDir, '.codex', '.codex-global-state.sqlite');
  if (!await stat(dbPath).then(s => s.isFile(), () => false)) return [];
  const sql = "SELECT key || ' ' || substr(cast(value as text), 1, 2048) FROM settings WHERE key = 'agent-mode-by-host-id' OR key LIKE '%remote-ssh-discovered%' LIMIT 100;";
  const out = await runProcess('sqlite3', ['-readonly', dbPath, sql], { timeoutMs: 1200 }).catch(() => '');
  return extractCodexRemoteHosts(out);
}

export async function discoverRecentSshHosts(options = {}) {
  const homeDir = options.homeDir ?? homedir();
  const localNames = new Set(
    [options.localHostname ?? hostname(), (options.localHostname ?? hostname()).split('.')[0]]
      .filter(Boolean)
      .map(name => name.toLowerCase()),
  );
  const sshAliases = options.sshAliases ?? await readConfiguredSshAliases(homeDir);
  const discovered = [];
  const seen = new Set();
  const add = candidate => {
    if (!isValidSshHostAlias(candidate)) return;
    const key = candidate.toLowerCase();
    if (localNames.has(key) || seen.has(key)) return;
    const canonical = sshAliases.get(key);
    if (!canonical) return;
    seen.add(key);
    discovered.push(canonical);
  };

  const envHosts = (options.envHosts ?? process.env.BURETTE_RECENT_SSH_HOSTS ?? '').split(',');
  for (const h of envHosts) add(h.trim());

  const hostConfig = await readFile(join(homeDir, '.burette', 'recent-hosts.json'), 'utf8')
    .then(JSON.parse, () => null);
  for (const h of Array.isArray(hostConfig) ? hostConfig : (Array.isArray(hostConfig?.hosts) ? hostConfig.hosts : [])) {
    add(String(h || '').trim());
  }

  const [tomlText, jsonText, sqliteHosts] = await Promise.all([
    readFile(join(homeDir, '.codex', 'config.toml'), 'utf8').catch(() => ''),
    readFile(join(homeDir, '.codex', '.codex-global-state.json'), 'utf8').catch(() => ''),
    options.skipSqlite ? Promise.resolve([]) : readCodexSqliteHosts(homeDir),
  ]);
  for (const h of [...sqliteHosts, ...extractCodexRemoteHosts(tomlText), ...extractCodexRemoteHosts(jsonText)]) {
    add(h);
  }
  return discovered.slice(0, MAX_REMOTE_HOSTS);
}

async function probeHostRecent(host, extensions, timeoutMs = REMOTE_PROBE_TIMEOUT_MS) {
  const extB64 = Buffer.from(JSON.stringify(extensions), 'utf8').toString('base64');
  const out = await runProcess('ssh', [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=2',
    '-o', 'NumberOfPasswordPrompts=0',
    '-o', 'LogLevel=ERROR',
    '--', host, 'python3', '-', extB64,
  ], { stdin: REMOTE_RECENT_PYTHON, timeoutMs });
  const parsed = JSON.parse(out);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(item => item && typeof item.path === 'string' && item.path.startsWith('/'))
    .map(item => ({
      host,
      path: item.path,
      label: typeof item.label === 'string' && item.label ? item.label : basename(item.path),
      format: typeof item.format === 'string' ? item.format : '',
      openedAtMs: typeof item.openedAtMs === 'number' && Number.isFinite(item.openedAtMs) ? item.openedAtMs : 0,
    }));
}

export async function readRemoteRecentCandidates(extensions, options = {}) {
  const homeDir = options.homeDir ?? homedir();
  const cachePath = options.cachePath ?? join(homeDir, '.burette', 'remote-recent-cache.json');
  const ttlMs = options.cacheTtlMs ?? REMOTE_CACHE_TTL_MS;
  const now = options.now ?? Date.now();

  const cached = await readFile(cachePath, 'utf8').then(JSON.parse, () => null);
  if (cached && typeof cached.updatedAtMs === 'number' && (now - cached.updatedAtMs) < ttlMs && Array.isArray(cached.entries)) {
    return cached.entries;
  }

  const hosts = options.hosts ?? await discoverRecentSshHosts(options);
  if (!hosts.length) return [];
  const probe = options.probeHost ?? ((host) => probeHostRecent(host, extensions, options.timeoutMs));
  const results = await Promise.allSettled(hosts.map(host => probe(host)));
  const entries = [];
  const prevByHost = new Map();
  if (Array.isArray(cached?.entries)) {
    for (const item of cached.entries) {
      if (!item?.host) continue;
      const list = prevByHost.get(item.host) ?? [];
      list.push(item);
      prevByHost.set(item.host, list);
    }
  }
  for (let i = 0; i < hosts.length; i++) {
    const res = results[i];
    if (res.status === 'fulfilled' && Array.isArray(res.value)) {
      entries.push(...res.value);
    } else if (prevByHost.has(hosts[i])) {
      entries.push(...prevByHost.get(hosts[i]));
    }
  }
  try {
    await mkdir(join(homeDir, '.burette'), { recursive: true, mode: 0o700 });
    const tmp = `${cachePath}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify({ updatedAtMs: now, entries }), { mode: 0o600 });
    await rename(tmp, cachePath);
  } catch {
    // Cache persistence is best-effort.
  }
  return entries;
}

export async function fetchRemoteRecentFile(host, remotePath, allowedExtensions, options = {}) {
  if (!isValidSshHostAlias(host)) throw new Error('Invalid remote host.');
  if (typeof remotePath !== 'string' || !remotePath.startsWith('/') || /[\r\n\0]/u.test(remotePath)) {
    throw new Error('Invalid remote file path.');
  }
  const lower = remotePath.toLowerCase();
  if (!allowedExtensions.some(ext => lower.endsWith(ext))) {
    throw new Error('Unsupported remote molecular file format.');
  }
  const homeDir = options.homeDir ?? homedir();
  const sshAliases = options.sshAliases ?? await readConfiguredSshAliases(homeDir);
  const canonicalHost = sshAliases.get(host.toLowerCase());
  if (!canonicalHost) throw new Error(`Unknown SSH host ${host}.`);

  const cacheRoot = options.cacheRoot ?? join(tmpdir(), 'burette-remote-files');
  const hash = createHash('sha256').update(`${canonicalHost}:${remotePath}`).digest('hex').slice(0, 16);
  const fileName = basename(remotePath).replace(/[^A-Za-z0-9._-]/gu, '_') || 'structure';
  const targetDir = join(cacheRoot, canonicalHost, hash);
  const targetPath = join(targetDir, fileName);
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  const tempPath = `${targetPath}.${randomUUID()}.tmp`;

  await new Promise((resolve, reject) => {
    const child = spawn('ssh', [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=5',
      '-o', 'NumberOfPasswordPrompts=0',
      '-o', 'LogLevel=ERROR',
      '--', canonicalHost, 'python3', '-c',
      "'import base64,sys;exec(base64.b64decode(sys.argv.pop(1)).decode())'",
      REMOTE_FETCH_B64, String(MAX_REMOTE_FILE_BYTES),
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = createWriteStream(tempPath, { mode: 0o600 });
    let bytes = 0;
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      out.destroy();
      unlink(tempPath).catch(() => {});
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error(`Timed out fetching ${fileName} from ${canonicalHost}.`)), options.timeoutMs ?? REMOTE_FETCH_TIMEOUT_MS);
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_REMOTE_FILE_BYTES) {
        fail(new Error(`Remote file ${fileName} exceeds the 64 MiB limit.`));
        return;
      }
      out.write(chunk);
    });
    child.on('error', fail);
    out.on('error', fail);
    child.on('close', code => {
      if (settled) return;
      if (code !== 0 || bytes === 0) {
        fail(new Error(`Could not read ${fileName} from ${canonicalHost}.`));
        return;
      }
      out.end(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
    });
    child.stdin.end(remotePath);
  });

  await rename(tempPath, targetPath);
  return targetPath;
}
