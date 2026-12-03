// Minimal local MCP Apps host harness for testing Burette's inline UI views
// without needing ChatGPT, Codex, Claude Desktop, or CLIO.
// Spawns a stdio MCP server, serves an iframe host page that completes the
// ui/initialize handshake, proxies the server's bearer-authenticated loopback
// service, relays tools/call and resources/read, and records ui/update-model-context.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";

export class StdioMcpClient {
  constructor(command, args, options = {}) {
    this.child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.stderr = "";
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString("utf8");
    });
    this.child.stdout.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");
      while (this.buffer.includes("\n")) {
        const idx = this.buffer.indexOf("\n");
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id != null && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
      }
    });
  }

  request(method, params = {}, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout waiting for ${method}: ${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async initialize() {
    const res = await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "burette-mcp-apps-harness", version: "1.0.0" },
    });
    this.notify("notifications/initialized", {});
    return res;
  }

  close() {
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
    if (this.child.exitCode === null) this.child.kill("SIGTERM");
  }
}

function buildHostPageHtml(theme = "light", initialToolResult = null) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Burette MCP Apps Test Harness</title>
<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;}iframe{width:100%;height:100vh;border:0;}</style>
</head>
<body>
<iframe id="view"></iframe>
<script>
(function () {
  const frame = document.getElementById("view");
  const contextLog = [];
  const pendingViewRpc = new Map();
  let viewRpcId = 1000;
  let initialized = false;
  const initialToolResult = ${JSON.stringify(initialToolResult)};

  window.__HARNESS__ = {
    get initialized() { return initialized; },
    get contextLog() { return contextLog; },
    sendToolResult(result) {
      frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*");
    },
    setTheme(nextTheme) {
      frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: nextTheme } }, "*");
    },
    callAppTool(name, args) {
      const id = viewRpcId++;
      return new Promise((resolve, reject) => {
        pendingViewRpc.set(id, { resolve, reject });
        frame.contentWindow.postMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args || {} } }, "*");
      });
    },
  };

  window.addEventListener("message", async (event) => {
    const msg = event.data;
    if (!msg || msg.jsonrpc !== "2.0") return;
    if (msg.id != null && !msg.method && pendingViewRpc.has(msg.id)) {
      const p = pendingViewRpc.get(msg.id);
      pendingViewRpc.delete(msg.id);
      p.resolve(msg.result);
      return;
    }
    if (msg.method === "ui/initialize" && msg.id != null) {
      frame.contentWindow.postMessage({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: "2025-06-18",
          hostInfo: { name: "burette-harness", version: "1.0.0" },
          hostCapabilities: { updateModelContext: { structuredContent: {} } },
          hostContext: {
            theme: ${JSON.stringify(theme)},
            "burette/service": { url: location.origin + "/service" },
          },
        },
      }, "*");
      return;
    }
    if (msg.method === "ui/notifications/initialized") {
      initialized = true;
      if (initialToolResult) {
        window.__HARNESS__.sendToolResult(initialToolResult);
      }
      return;
    }
    if (msg.method === "ui/update-model-context" && msg.id != null) {
      contextLog.push(msg.params);
      await fetch("/api/context-log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg.params) });
      frame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
      return;
    }
    if (msg.method === "tools/call" && msg.id != null) {
      const res = await fetch("/api/tools/call", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg.params) });
      const data = await res.json();
      frame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result: data }, "*");
      return;
    }
    if (msg.method === "resources/read" && msg.id != null) {
      const res = await fetch("/api/resources/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg.params) });
      const data = await res.json();
      frame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result: data }, "*");
    }
  });
  frame.src = "/view";
})();
</script>
</body>
</html>`;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export async function startMcpAppsHarness({
  serverScript = path.resolve("plugins/burette-agent/mcp/lib/server-bundle.mjs"),
  viewUri = "ui://burette/local-viewer-v1.html",
  theme = "light",
  initialToolResult = null,
} = {}) {
  const client = new StdioMcpClient(process.execPath, [serverScript, "--stdio"]);
  await client.initialize();
  let activeService = null;
  const contextLog = [];
  let pendingInitialResult = initialToolResult;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/") {
        const qTheme = url.searchParams.get("theme");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(buildHostPageHtml(qTheme === "dark" || qTheme === "light" ? qTheme : theme, pendingInitialResult));
        return;
      }
      if (url.pathname === "/view") {
        const viewRes = await client.request("resources/read", { uri: viewUri });
        const html = viewRes.contents?.[0]?.text || "";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (url.pathname === "/api/tools/call" && req.method === "POST") {
        const body = await readJsonBody(req);
        const out = await client.request("tools/call", body);
        const svc = out?._meta?.["burette/service"] || out?._meta?.["ai.iowarp.clio/service"];
        if (svc && svc.port && svc.token) activeService = svc;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(out));
        return;
      }
      if (url.pathname === "/api/resources/read" && req.method === "POST") {
        const body = await readJsonBody(req);
        const out = await client.request("resources/read", body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(out));
        return;
      }
      if (url.pathname === "/api/context-log") {
        if (req.method === "POST") {
          contextLog.push(await readJsonBody(req));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(contextLog));
        return;
      }
      if (url.pathname.startsWith("/service/") && activeService) {
        const upstreamPath = url.pathname.slice("/service".length);
        const upstream = await fetch(`http://127.0.0.1:${activeService.port}${upstreamPath}`, {
          headers: { Authorization: `Bearer ${activeService.token}` },
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, {
          "content-type": upstream.headers.get("content-type") || "application/octet-stream",
        });
        res.end(buf);
        return;
      }
      res.writeHead(404); res.end("Not found");
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    client,
    contextLog,
    setInitialToolResult(result) {
      pendingInitialResult = result;
      const svc = result?._meta?.["burette/service"] || result?._meta?.["ai.iowarp.clio/service"];
      if (svc && svc.port && svc.token) activeService = svc;
    },
    async close() {
      client.close();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

