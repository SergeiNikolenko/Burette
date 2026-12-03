#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const pythonCmd = process.platform === "win32" ? "python" : "python3";

// Verify resolve_node_binary() resolves nodejs_wheel.executable.ROOT_DIR before PATH fallback
const wheelCheck = spawnSync(
  pythonCmd,
  [
    "-c",
    [
      "import os, pathlib, sys, tempfile, types",
      "with tempfile.TemporaryDirectory() as td:",
      "  root = pathlib.Path(td)",
      "  rel = 'node.exe' if os.name == 'nt' else 'bin/node'",
      "  fake = root / rel",
      "  fake.parent.mkdir(parents=True, exist_ok=True)",
      "  fake.write_text('#!/bin/sh\\n')",
      "  mod = types.ModuleType('nodejs_wheel')",
      "  exe = types.ModuleType('nodejs_wheel.executable')",
      "  exe.ROOT_DIR = str(root)",
      "  mod.executable = exe",
      "  sys.modules['nodejs_wheel'] = mod",
      "  sys.modules['nodejs_wheel.executable'] = exe",
      "  from burette_mcp.launcher import resolve_node_binary",
      "  resolved = resolve_node_binary()",
      "  assert resolved == str(fake), f'Expected {fake}, got {resolved}'",
    ].join("\n"),
  ],
  {
    env: { ...process.env, PYTHONPATH: path.resolve("packages/burette-mcp/src") },
    encoding: "utf8",
  },
);
assert.equal(wheelCheck.status, 0, `nodejs_wheel.executable check failed: ${wheelCheck.stderr}`);

const child = spawn(pythonCmd, ["-m", "burette_mcp"], {
  env: {
    ...process.env,
    PYTHONPATH: path.resolve("packages/burette-mcp/src"),
  },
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
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout ${method}: ${stderr}`)); }, 10000);
  pending.set(id, { resolve, reject, timer });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
});

try {
  const init = await req("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "burette-mcp-launcher-test", version: "1.0.0" },
  });
  assert.equal(init.serverInfo.name, "burette");
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

  const list = await req("tools/list");
  const names = new Set(list.tools.map((t) => t.name));
  for (const expected of [
    "burette.set_geometry",
    "burette.move_atom",
    "burette.pack_crystal_cif",
    "burette.open_inline_viewer",
    "burette.play_mode",
  ]) {
    assert.equal(names.has(expected), true, `Missing ${expected}`);
  }
  console.log(`burette-mcp Python launcher tests passed (${names.size} tools)`);
} finally {
  if (child.exitCode === null) child.kill("SIGTERM");
}

