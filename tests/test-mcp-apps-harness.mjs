#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { startMcpAppsHarness } from "./mcp-apps-harness/harness-server.mjs";

const tempDir = await mkdtemp(path.join(tmpdir(), "burette-harness-"));
const samplePath = path.join(tempDir, "sample.xyz");
await writeFile(samplePath, [
  "2",
  "H2 molecule",
  "H 0.000000 0.000000 0.000000",
  "H 0.740000 0.000000 0.000000",
  "",
].join("\n"), "utf8");

const harness = await startMcpAppsHarness();
try {
  const hostRes = await fetch(harness.url);
  assert.equal(hostRes.status, 200);
  assert.match(await hostRes.text(), /Burette MCP Apps Test Harness/);

  const viewRes = await fetch(`${harness.url}/view`);
  assert.equal(viewRes.status, 200);
  assert.match(await viewRes.text(), /Burette Inline Molecular Viewer/);

  // Call burette.open_inline_viewer through the harness API and verify loopback proxy
  const callRes = await fetch(`${harness.url}/api/tools/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "burette.open_inline_viewer", arguments: { file: samplePath } }),
  });
  assert.equal(callRes.status, 200);
  const callJson = await callRes.json();
  const handle = callJson.structuredContent.structure.handle;
  assert.ok(handle);

  // Harness proxies /service/structure/<handle> using the private bearer token
  const proxied = await fetch(`${harness.url}/service/structure/${handle}`);
  assert.equal(proxied.status, 200);
  assert.match(await proxied.text(), /H2 molecule/);

  // Verify context-log recording endpoint
  const logPost = await fetch(`${harness.url}/api/context-log`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ structuredContent: { burette: "viewer/v1", frame: 0 } }),
  });
  assert.equal(logPost.status, 200);
  const logGet = await (await fetch(`${harness.url}/api/context-log`)).json();
  assert.equal(logGet.length, 1);
  assert.equal(logGet[0].structuredContent.burette, "viewer/v1");

  console.log("MCP Apps harness tests passed");
} finally {
  await harness.close();
  await rm(tempDir, { recursive: true, force: true });
}

