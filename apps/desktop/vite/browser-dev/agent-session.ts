import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, watch } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ViteDevServer } from "vite";
import { installAgentServerIdleTimeout } from "../../../../scripts/agent-server-idle.mjs";

import { readJsonBody, sendJson, sendJsonError } from "./http";

const SESSION_COOKIE_NAME = "burette-shell-token";

function readExpectedSessionToken(sessionDir: string): string | null {
  const envToken = process.env.BURETTE_AGENT_SHELL_TOKEN?.trim();
  if (envToken) return envToken;
  try {
    const sessionPath = resolve(sessionDir, "session.json");
    if (!existsSync(sessionPath)) return null;
    const parsed = JSON.parse(readFileSync(sessionPath, "utf8"));
    return typeof parsed?.token === "string" && parsed.token.trim() ? parsed.token.trim() : null;
  } catch {
    return null;
  }
}

function readCookieValue(cookieHeader: string | undefined, name: string): string {
  const prefix = `${name}=`;
  for (const part of String(cookieHeader || "").split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return "";
      }
    }
  }
  return "";
}

function isWithinDir(filePath: string, dir: string): boolean {
  const relation = relative(dir, filePath);
  return relation === "" || (!isAbsolute(relation) && relation !== ".." && !relation.startsWith(`..${sep}`));
}

export function registerBrowserDevAgentSessionRoute(server: ViteDevServer) {
  installAgentServerIdleTimeout(server.httpServer);
  server.middlewares.use((req, res, next) => {
    const sessionDir = process.env.BURETTE_AGENT_SHELL_SESSION_DIR
      ? resolve(process.env.BURETTE_AGENT_SHELL_SESSION_DIR)
      : null;
    if (sessionDir) {
      const expectedToken = readExpectedSessionToken(sessionDir);
      if (expectedToken) {
        try {
          const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
          if (parsedUrl.searchParams.get("shellToken") === expectedToken) {
            res.setHeader(
              "Set-Cookie",
              `${SESSION_COOKIE_NAME}=${encodeURIComponent(expectedToken)}; Path=/; HttpOnly; SameSite=Strict`,
            );
          }
        } catch {
          // Ignore malformed request URLs here; downstream routes will reject them.
        }
      }
    }
    next();
  });
  server.middlewares.use("/__burette/agent-session/", async (req, res) => {
    const sessionDir = process.env.BURETTE_AGENT_SHELL_SESSION_DIR
      ? resolve(process.env.BURETTE_AGENT_SHELL_SESSION_DIR)
      : null;
    const method = (req.method || "GET").toUpperCase();
    let url: URL;
    let fileName: string;
    try {
      url = new URL(req.url || "", "http://127.0.0.1");
      fileName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    } catch {
      sendJson(res, 400, { error: "Invalid path" });
      return;
    }
    if (!sessionDir || !["actions.json", "observe.json", "session.json", "events"].includes(fileName)) {
      sendJson(res, sessionDir ? 404 : 403, { error: sessionDir ? "Not found" : "Agent shell session is not enabled" });
      return;
    }
    const expectedToken = readExpectedSessionToken(sessionDir);
    if (!expectedToken) {
      sendJson(res, 503, { error: "Agent shell session token is unavailable" });
      return;
    }
    const cookie = readCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
    const bootstrapToken = url.searchParams.get("shellToken");
    if (req.headers.authorization !== `Bearer ${expectedToken}`
      && cookie !== expectedToken
      && bootstrapToken !== expectedToken) {
      sendJson(res, 401, { error: "Missing or invalid session token" });
      return;
    }
    if (bootstrapToken === expectedToken) {
      res.setHeader(
        "Set-Cookie",
        `${SESSION_COOKIE_NAME}=${encodeURIComponent(expectedToken)}; Path=/; HttpOnly; SameSite=Strict`,
      );
    }
    if (fileName === "events") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      let watcher: ReturnType<typeof watch>;
      try {
        watcher = watch(sessionDir, (_eventType, changedFileName) => {
          if (changedFileName === "actions.json" && !res.writableEnded) sendActionsEvent();
        });
      } catch (error) {
        sendJsonError(res, 500, error);
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      const sendActionsEvent = () => {
        res.write(`event: actions\ndata: ${JSON.stringify({ file: "actions.json", at: new Date().toISOString() })}\n\n`);
      };
      sendActionsEvent();
      watcher.on("error", () => {
        try { watcher.close(); } catch {}
        if (!res.writableEnded) res.end();
      });
      req.on("close", () => {
        try { watcher.close(); } catch {}
      });
      return;
    }
    const filePath = resolve(sessionDir, fileName);
    if (!isWithinDir(filePath, sessionDir)) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }
    try {
      if (method === "GET") {
        const fallback = fileName === "actions.json"
          ? { apiVersion: "burette-agent-control/v1", actions: [] }
          : {};
        let value = fallback;
        if (existsSync(filePath)) value = JSON.parse(await readFile(filePath, "utf8"));
        sendJson(res, 200, value, "no-cache");
        return;
      }
      if (method === "PUT") {
        if (fileName === "session.json") {
          sendJson(res, 405, { error: "session.json is read-only" });
          return;
        }
        const body = await readJsonBody(req);
        await mkdir(sessionDir, { recursive: true });
        const tempPath = resolve(sessionDir, `.${fileName}.${randomUUID()}.tmp`);
        try {
          await writeFile(tempPath, `${JSON.stringify(body, null, 2)}\n`);
          await rename(tempPath, filePath);
        } finally {
          await rm(tempPath, { force: true }).catch(() => {});
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
    } catch (error) {
      sendJsonError(res, 500, error);
    }
  });
}
