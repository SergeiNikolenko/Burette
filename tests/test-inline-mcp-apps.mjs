#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";

import { InlineViewerService } from "../plugins/burette-agent/mcp/lib/inline-viewer-service.mjs";

const tempDir = await mkdtemp(path.join(tmpdir(), "burette-inline-apps-"));
const xyzPath = path.join(tempDir, "mode.xyz");
const xyzFrame1 = [
  "4",
  "frame 0",
  "O -1.390000 -0.620000 0.000000",
  "C -0.750000  0.640000 0.000000",
  "C  0.750000  0.640000 0.000000",
  "O  1.390000 -0.620000 0.000000",
  "4",
  "frame 1",
  "O -1.350000 -0.600000 0.100000",
  "C -0.750000  0.640000 0.000000",
  "C  0.750000  0.640000 0.000000",
  "O  1.350000 -0.600000 -0.100000",
  "",
].join("\n");
await writeFile(xyzPath, xyzFrame1, "utf8");

const child = spawn(process.execPath, ["plugins/burette-agent/mcp/lib/server-bundle.mjs", "--stdio"], {
  stdio: ["pipe", "pipe", "pipe"],
});
let stderr = "";
let buf = "";
let nextId = 1;
const pending = new Map();
child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
child.stdout.on("data", (c) => {
  buf += c.toString("utf8");
  while (buf.includes("\n")) {
    const i = buf.indexOf("\n");
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id != null && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  }
});
const req = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout ${method}: ${stderr}`)); }, 8000);
  pending.set(id, { resolve, reject, timer });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
});

try {
  await req("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "inline-test", version: "1" } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

  // 1. Check UI resources
  const resources = await req("resources/list");
  const uris = resources.resources.map((r) => r.uri);
  assert.ok(uris.includes("ui://burette/local-viewer-v1.html"));
  assert.ok(uris.includes("ui://burette/assets/molstar.js"));
  assert.ok(uris.includes("ui://burette/assets/molstar.css"));

  const htmlRes = await req("resources/read", { uri: "ui://burette/local-viewer-v1.html" });
  assert.match(htmlRes.contents[0].text, /ui\/update-model-context/);
  assert.match(htmlRes.contents[0].text, /burette\.stat_structure/);
  assert.match(htmlRes.contents[0].text, /describe_region/);
  assert.match(htmlRes.contents[0].text, /viewer-runtime\.css/);
  assert.match(htmlRes.contents[0].text, /native-viewer-menus\.js/);
  assert.match(htmlRes.contents[0].text, /burette-runtime-config/);
  assert.match(htmlRes.contents[0].text, /BuretteViewerActions/);
  assert.match(htmlRes.contents[0].text, /setViewerTheme/);
  const htmlText = htmlRes.contents[0].text;
  const scriptStart = htmlText.indexOf("<script>") + 8;
  const scriptEnd = htmlText.lastIndexOf("</script>");
  new vm.Script(htmlText.slice(scriptStart, scriptEnd), { filename: "local-viewer.html" });

  // 2. Open inline viewer & test loopback bearer auth
  const openRes = await req("tools/call", {
    name: "burette.open_inline_viewer",
    arguments: { file: xyzPath },
  });
  assert.equal(openRes.isError, undefined);
  const handle = openRes.structuredContent.structure.handle;
  const svc = openRes._meta["burette/service"];
  assert.ok(handle && svc && svc.port > 0 && svc.token);

  // Unauthorized request must fail with 401
  const unauth = await fetch(`http://127.0.0.1:${svc.port}/structure/${handle}`);
  assert.equal(unauth.status, 401);

  // Authorized request returns exact file content
  const authed = await fetch(`http://127.0.0.1:${svc.port}/structure/${handle}`, {
    headers: { Authorization: `Bearer ${svc.token}` },
  });
  assert.equal(authed.status, 200);
  assert.equal(await authed.text(), xyzFrame1);

  // Authenticated preview-web runtime assets are served cleanly, traversal rejected
  const runtimeCss = await fetch(`http://127.0.0.1:${svc.port}/preview-web/viewer-runtime.css?token=${svc.token}`);
  assert.equal(runtimeCss.status, 200);
  assert.match(runtimeCss.headers.get("content-type") || "", /text\/css/);
  const traversal = await fetch(`http://127.0.0.1:${svc.port}/preview-web/../../package.json?token=${svc.token}`);
  assert.ok(traversal.status === 403 || traversal.status === 404);

  // 3. Test chunked fallback reading (small chunks)
  let offset = 0;
  let assembled = "";
  for (;;) {
    const chunkRes = await req("tools/call", {
      name: "burette.read_structure_chunk",
      arguments: { handle, offset, length: 64 },
    });
    assembled += chunkRes.structuredContent.chunk;
    if (chunkRes.structuredContent.done) break;
    offset = chunkRes.structuredContent.nextOffset;
  }
  assert.equal(assembled, xyzFrame1);

  // 4. Test mtime polling detection after external modification
  const stat1 = await req("tools/call", { name: "burette.stat_structure", arguments: { handle } });
  await new Promise((r) => setTimeout(r, 30));
  const updatedXyz = xyzFrame1.replace("frame 0", "frame 0 modified");
  await writeFile(xyzPath, updatedXyz, "utf8");
  const stat2 = await req("tools/call", { name: "burette.stat_structure", arguments: { handle } });
  assert.notEqual(stat2.structuredContent.mtimeMs, stat1.structuredContent.mtimeMs);

  // 5. Test play_mode
  const playRes = await req("tools/call", {
    name: "burette.play_mode",
    arguments: { file: xyzPath, fps: 15, loop: true },
  });
  assert.equal(playRes.isError, undefined);
  assert.deepEqual(playRes.structuredContent.structure.playMode, { playing: true, fps: 15, loop: true });

  // 6. Test viewer-initiated non-destructive geometry edit
  const editRes = await req("tools/call", {
    name: "burette.apply_inline_geometry_edit",
    arguments: { handle, atoms: [0, 1, 2, 3], value: 60, frame: 0 },
  });
  assert.equal(editRes.isError, undefined);
  assert.equal(editRes.structuredContent.ok, true);
  assert.ok(Math.abs(editRes.structuredContent.edit.after - 60) < 0.01);
  assert.match(path.basename(editRes.structuredContent.edit.editedPath), /^mode\.edit1\.xyz$/);
  assert.equal(await readFile(xyzPath, "utf8"), updatedXyz);

  // 7. Test InlineViewerService bounded LRU eviction & UTF-8 multi-byte chunk boundary safety
  const utfPath1 = path.join(tempDir, "u1.xyz");
  const utfPath2 = path.join(tempDir, "u2.xyz");
  const utfPath3 = path.join(tempDir, "u3.xyz");
  const utfContent = "2\ndistance 1.54 Å — angle 109.5° — ΔE\nH 0 0 0\nH 0.74 0 0\n";
  await writeFile(utfPath1, utfContent, "utf8");
  await writeFile(utfPath2, "1\ntwo\nC 0 0 0\n", "utf8");
  await writeFile(utfPath3, "1\nthree\nO 0 0 0\n", "utf8");
  const lruSvc = new InlineViewerService({ maxHandles: 2 });
  const e1 = await lruSvc.registerFile(utfPath1);
  // Read 3-byte chunks across multi-byte UTF-8 characters (Å, —, °, Δ) without corruption
  let uOff = 0;
  let uJoined = "";
  for (;;) {
    const ch = await lruSvc.readChunk(e1.handle, uOff, 3);
    uJoined += ch.chunk;
    if (ch.done) break;
    uOff = ch.nextOffset;
  }
  assert.equal(uJoined, utfContent);
  const e2 = await lruSvc.registerFile(utfPath2);
  // Refresh e1 recency so e2 becomes oldest, then register e3 -> e2 evicted
  await lruSvc.registerFile(utfPath1);
  const e3 = await lruSvc.registerFile(utfPath3);
  assert.ok(lruSvc.getEntry(e1.handle));
  assert.equal(lruSvc.getEntry(e2.handle), null);
  assert.ok(lruSvc.getEntry(e3.handle));

  console.log("inline MCP Apps tests passed");
} finally {
  if (child.exitCode === null) child.kill("SIGTERM");
  await rm(tempDir, { recursive: true, force: true });
}

