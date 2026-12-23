import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readMcpAppAsset, verifyMcpAppAssets } from '../scripts/mcp-app-assets.mjs';

test('packaged assets use an exact manifest and bounded chunks, never arbitrary paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'burette-assets-test-'));
  try {
  const bytes = Buffer.alloc(200 * 1024, 42);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const manifest = { assets: { 'app.js': { sha256, packedBytes: bytes.length } } };
    await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(join(root, `${sha256}.gz`), bytes);
  assert.deepEqual(await readMcpAppAsset({ manifest: true }, root), { manifest, batchMaxBytes: 512 * 1024, maxChunkBytes: 512 * 1024 });
  const compressed = await readMcpAppAsset({ manifest: true, compressed: true }, root);
  assert.equal(compressed.batchMaxBytes, 512 * 1024);
  assert.equal(compressed.maxChunkBytes, 512 * 1024);
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(compressed.manifestGzipBase64, 'base64')).toString('utf8')), manifest);
    const first = await readMcpAppAsset({ path: 'app.js' }, root);
    const second = await readMcpAppAsset({ path: 'app.js', offset: first.nextOffset }, root);
    assert.deepEqual(Buffer.concat([first, second].map(part => Buffer.from(part.dataBase64, 'base64'))), bytes);
  assert.equal(first.nextOffset, 192 * 1024);
  const single = await readMcpAppAsset({ path: 'app.js', chunkBytes: 512 * 1024 }, root);
  assert.equal(single.nextOffset, null);
  assert.deepEqual(Buffer.from(single.dataBase64, 'base64'), bytes);
  const batch = await readMcpAppAsset({ paths: ['app.js'] }, root);
  assert.deepEqual(Buffer.from(batch.items['app.js'], 'base64'), bytes);
    assert.equal(second.nextOffset, null);
    for (const path of ['../manifest.json', '/etc/passwd', 'constructor', '__proto__']) {
      await assert.rejects(readMcpAppAsset({ path }, root), /Unknown/);
    }
    for (const offset of [-1, 0.1, bytes.length, Infinity]) {
      await assert.rejects(readMcpAppAsset({ path: 'app.js', offset }, root), /offset/);
    }
    await rm(join(root, `${sha256}.gz`));
    await symlink(join(root, 'manifest.json'), join(root, `${sha256}.gz`));
    await assert.rejects(readMcpAppAsset({ path: 'app.js' }, root), /symbolic link/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('verifyMcpAppAssets rejects missing or size-mismatched runtime blobs before opening a viewer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'burette-assets-verify-'));
  try {
    const bytes = Buffer.from('console.log("ok");');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const manifest = { entry: 'shell/index.js', assets: { 'shell/index.js': { sha256, packedBytes: bytes.length } } };
    await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(join(root, `${sha256}.gz`), bytes);
    const verified = await verifyMcpAppAssets(root);
    assert.equal(verified.ok, true);

    await writeFile(join(root, `${sha256}.gz`), Buffer.concat([bytes, Buffer.from('extra')]));
    await assert.rejects(verifyMcpAppAssets(root), /corrupted/);

    await rm(join(root, `${sha256}.gz`));
    await assert.rejects(verifyMcpAppAssets(root), /missing/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
