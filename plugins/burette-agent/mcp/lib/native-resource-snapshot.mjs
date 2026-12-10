import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const snapshotPrefix = 'burette-mcp-resources-';

function snapshotBaseDir() {
  return process.env.BURETTE_MCP_RESOURCES_DIR || join(homedir(), '.burette', 'mcp-resources');
}

async function cloneDirectory(sourceDir, destinationDir) {
  if (process.platform === 'darwin') {
    try {
      await execFileAsync('/bin/cp', ['-cR', sourceDir, destinationDir]);
      return;
    } catch {}
  }
  await cp(sourceDir, destinationDir, { recursive: true, dereference: false });
}

// Cache versions can disappear during a plugin update while this server is
// still serving mounted widgets. Keep one immutable generation per process.
// Store generations outside os.tmpdir() so OS temp cleaners (e.g. macOS
// tmpcleaner sweeping files with preserved >3-day build mtimes) never delete
// packaged assets out from under live MCP servers.
export async function snapshotNativeResources(source) {
  const baseDir = snapshotBaseDir();
  await mkdir(baseDir, { recursive: true, mode: 0o700 });
  await removeOrphanedSnapshots(baseDir);
  const root = await mkdtemp(join(baseDir, `${snapshotPrefix}${process.pid}-`));
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  try {
    const [workspace, compact] = await Promise.all([
      readFile(join(source, 'native-workspace.html'), 'utf8'),
      readFile(join(source, 'local-viewer.html'), 'utf8'),
    ]);
    const assetRoot = join(root, 'native-workspace');
    await cloneDirectory(join(source, 'native-workspace'), assetRoot);
    process.once('exit', cleanup);
    return { workspace, compact, assetRoot, dispose() {
      process.off('exit', cleanup);
      cleanup();
    } };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

// Hosts stop MCP servers with signals, which skip the exit handler. Each
// generation is named after its owning process, so remove those whose owner
// is gone before adding another.
async function removeOrphanedSnapshots(baseDir) {
  const dirs = [...new Set([baseDir, tmpdir()])];
  await Promise.all(dirs.map(async (dir) => {
    const names = await readdir(dir).catch(() => []);
    await Promise.all(names.map((name) => {
      const pid = Number(/^burette-mcp-resources-(\d+)-/u.exec(name)?.[1]);
      if (!pid || isRunning(pid)) return null;
      return rm(join(dir, name), { recursive: true, force: true });
    }));
  }));
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}
