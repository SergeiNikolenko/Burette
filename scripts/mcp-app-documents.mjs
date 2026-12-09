import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

export const MAX_WORKSPACE_FILES = 32;
const maxFileBytes = 16 * 1024 * 1024;
const maxTotalBytes = 32 * 1024 * 1024;
const workspaceExtensions = new Set(['.pdb', '.ent', '.pdbqt', '.pqr', '.cif', '.mmcif', '.gro', '.mol2', '.sdf', '.sd', '.mol', '.smi', '.smiles', '.csv', '.tsv', '.mvsj', '.mvsx', '.ket', '.rxn', '.xyz']);
// gzip and BGZF copies of coordinate files open as their inner format. The
// browser's DecompressionStream stops after the first gzip member, so BGZF
// blocks are inflated here.
const compressedStructure = /\.(pdb|ent|cif|mmcif)\.(?:gz|bgz|bgzf)$/u;

function inflate(path, bytes) {
  try { return gunzipSync(bytes, { maxOutputLength: maxFileBytes }); }
  catch (error) {
    throw new Error(error.code === 'ERR_BUFFER_TOO_LARGE' ? 'Decompressed structure exceeds 16 MiB.' : `Cannot decompress ${basename(path)}.`);
  }
}

export async function snapshotMcpDocuments(files, workspace, existing = []) {
  if (!Array.isArray(files) || !files.length || files.length > MAX_WORKSPACE_FILES || files.some(file => typeof file !== 'string' || !file)) throw new Error(`Provide between 1 and ${MAX_WORKSPACE_FILES} file paths.`);
  const paths = [...new Set(await Promise.all(files.map(file => realpath(file))))];
  const additions = paths.filter(path => !existing.some(item => item.path === path));
  if (existing.length + additions.length > MAX_WORKSPACE_FILES) throw new Error(`A native workspace supports at most ${MAX_WORKSPACE_FILES} files.`);
  const snapshots = [];
  let totalBytes = existing.reduce((sum, item) => sum + item.byteCount, 0);
  for (const path of additions) {
    const compressed = compressedStructure.exec(basename(path).toLowerCase());
    const extension = compressed ? `.${compressed[1]}` : extname(path).toLowerCase();
    if (!(workspace ? workspaceExtensions.has(extension) : ['.pdb', '.cif', '.mmcif'].includes(extension))) throw new Error('Unsupported native workspace file format.');
    const info = await stat(path);
    if (!info.isFile() || info.size > maxFileBytes || info.size === 0) throw new Error('Structure must be a nonempty regular file of at most 16 MiB.');
    const bytes = compressed ? inflate(path, await readFile(path)) : await readFile(path);
    totalBytes += bytes.length;
    if (!bytes.length || totalBytes > maxTotalBytes) throw new Error('Native workspace sources exceed 32 MiB in total or are empty.');
    snapshots.push({ bytes, document: { id: randomUUID(), label: basename(path), path, format: ['.cif', '.mmcif'].includes(extension) ? 'mmcif' : extension.slice(1), byteCount: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } });
  }
  return { paths, snapshots };
}

// The model-facing open_files action authorizes new paths. The app-only source
// exchange never does. Serialize catalog updates across MCP server processes.
export async function appendMcpDocuments(sessionDir, files, { allowClosedPanel = false } = {}) {
  const lockPath = join(sessionDir, 'documents.lock');
  const deadline = Date.now() + 5000;
  let lock;
  while (!lock) {
    try { lock = await open(lockPath, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('Another file addition is still in progress. Retry this workspace; do not open another pane.');
      await delay(25);
    }
  }
  try {
    if (!allowClosedPanel && await stat(join(sessionDir, 'closed.json')).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    })) throw new Error('Viewer is closed.');
    const session = JSON.parse(await readFile(join(sessionDir, 'session.json'), 'utf8'));
    if (!session.workspace) throw new Error('Adding files requires the full native workspace.');
    const { paths, snapshots } = await snapshotMcpDocuments(files, true, session.documents);
    if (snapshots.length) {
      // The first document of a session always lives at `source`, including
      // the first file added to a workspace that opened empty.
      for (const [index, item] of snapshots.entries()) {
        const name = session.documents.length === 0 && index === 0 ? 'source' : `source-${item.document.id}`;
        await writeFile(join(sessionDir, name), item.bytes, { mode: 0o600 });
      }
      session.documents.push(...snapshots.map(item => item.document));
      const temporary = join(sessionDir, `session-${randomUUID()}.tmp`);
      await writeFile(temporary, JSON.stringify(session), { mode: 0o600 });
      await rename(temporary, join(sessionDir, 'session.json'));
    }
    return { session, paths };
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

// Replace an existing document snapshot in place so iterative edits refresh
// the active Burette pane without spawning a new session or duplicate tab.
export async function replaceMcpDocument(sessionDir, filePath, documentId, activePath) {
  const lockPath = join(sessionDir, 'documents.lock');
  const deadline = Date.now() + 5000;
  let lock;
  while (!lock) {
    try { lock = await open(lockPath, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('Another document update is already in progress.');
      await delay(25);
    }
  }
  try {
    if (await stat(join(sessionDir, 'closed.json')).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) {
      throw new Error('Viewer is closed.');
    }
    const session = JSON.parse(await readFile(join(sessionDir, 'session.json'), 'utf8'));
    if (!session.workspace) throw new Error('In-place file replacement requires the full native workspace.');
    const targetIndex = session.documents.findIndex(item => (documentId && item.id === documentId) || (activePath && item.path === activePath));
    const idx = targetIndex >= 0 ? targetIndex : 0;
    const target = session.documents[idx];
    if (!target) throw new Error('No open document to replace.');
    const others = session.documents.filter((_, i) => i !== idx);
    const { snapshots } = await snapshotMcpDocuments([filePath], true, others);
    const fresh = snapshots[0];
    if (!fresh) throw new Error('Target file is already open in another tab.');
    const updatedDoc = { ...fresh.document, id: target.id };
    const sourceName = idx === 0 ? 'source' : `source-${target.id}`;
    const tmpSource = join(sessionDir, `${sourceName}-${randomUUID()}.tmp`);
    await writeFile(tmpSource, fresh.bytes, { mode: 0o600 });
    await rename(tmpSource, join(sessionDir, sourceName));
    session.documents[idx] = updatedDoc;
    if (idx === 0) {
      session.label = updatedDoc.label;
      session.format = updatedDoc.format;
      session.byteCount = updatedDoc.byteCount;
      session.sha256 = updatedDoc.sha256;
    }
    const temporary = join(sessionDir, `session-${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(session), { mode: 0o600 });
    await rename(temporary, join(sessionDir, 'session.json'));
    return { session, document: updatedDoc };
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}
