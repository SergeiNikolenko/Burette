// Local file handle registry, chunked reader, mtime stat, and loopback HTTP
// asset/data service for Burette's inline MCP Apps viewer.
// The viewer never chooses arbitrary filesystem paths: only opaque handles
// explicitly registered by model-facing tools are readable.

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { packSmallMoleculeCif } from "./crystal-pack.mjs";
import { pluginPath } from "./plugin-root.mjs";

export const INLINE_TEXT_LIMIT_BYTES = 384 * 1024;
export const MAX_CHUNK_BYTES = 512 * 1024;

const FORMAT_BY_EXT = new Map([
  ["pdb", "pdb"],
  ["ent", "pdb"],
  ["pdbqt", "pdbqt"],
  ["cif", "cifCore"],
  ["mmcif", "mmcif"],
  ["sdf", "sdf"],
  ["sd", "sdf"],
  ["mol", "mol"],
  ["xyz", "xyz"],
  ["extxyz", "xyz"],
  ["gro", "gro"],
  ["mol2", "mol2"],
]);

export function detectViewerFormat(filePath, text = "") {
  const ext = path.extname(String(filePath || "")).replace(/^\./u, "").toLowerCase();
  const mapped = FORMAT_BY_EXT.get(ext);
  if (!mapped) {
    throw new Error(
      `Unsupported molecular file format .${ext || "unknown"} for inline viewer.`,
    );
  }
  if (mapped === "cifCore" && /_atom_site\.(?:group_PDB|Cartn_x)/u.test(text)) {
    return "mmcif";
  }
  return mapped;
}

export class InlineViewerService {
  constructor({ previewWebDir = pluginPath("preview-web"), maxHandles = 16 } = {}) {
    this.previewWebDir = previewWebDir;
    this.maxHandles = Math.max(1, maxHandles);
    this.token = randomBytes(24).toString("hex");
    this.handles = new Map(); // handle -> { handle, path, label, format, mtimeMs, cachedText, packedInfo }
    this.byPath = new Map(); // resolvedPath -> handle
    this.server = null;
    this.port = null;
    this.starting = null;
  }

  async registerFile(filePath) {
    const resolved = path.resolve(String(filePath || ""));
    const fileStat = await stat(resolved);
    if (!fileStat.isFile()) {
      throw new Error(`Not a readable file: ${resolved}`);
    }
    const existingHandle = this.byPath.get(resolved);
    const handle = existingHandle ?? `s_${randomBytes(8).toString("hex")}`;
    const entry = await this._loadEntry(handle, resolved, fileStat.mtimeMs);
    if (this.handles.has(handle)) this.handles.delete(handle);
    this.handles.set(handle, entry);
    this.byPath.set(resolved, handle);
    this._evictIfNeeded();
    return entry;
  }

  _evictIfNeeded() {
    while (this.handles.size > this.maxHandles) {
      const oldestKey = this.handles.keys().next().value;
      const oldest = this.handles.get(oldestKey);
      this.handles.delete(oldestKey);
      if (oldest && this.byPath.get(oldest.path) === oldestKey) {
        this.byPath.delete(oldest.path);
      }
    }
  }

  async _loadEntry(handle, resolved, mtimeMs) {
    const rawText = await readFile(resolved, "utf8");
    const format = detectViewerFormat(resolved, rawText);
    let text = rawText;
    let packedInfo = null;
    if (format === "cifCore") {
      const packed = packSmallMoleculeCif(rawText);
      if (packed) {
        text = packed.text;
        packedInfo = {
          operators: packed.operators,
          sites: packed.sites,
          atoms: packed.atoms,
          spaceGroup: packed.spaceGroup,
        };
      }
    }
    const buffer = Buffer.from(text, "utf8");
    const byteLength = buffer.length;
    return {
      handle,
      path: resolved,
      label: path.basename(resolved),
      format,
      mtimeMs: Math.round(mtimeMs),
      byteLength,
      text,
      buffer,
      packedInfo,
    };
  }

  async _refreshIfChanged(handle) {
    const entry = this.handles.get(handle);
    if (!entry) throw new Error(`Unknown structure handle: ${handle}`);
    const fileStat = await stat(entry.path);
    const nextMtime = Math.round(fileStat.mtimeMs);
    if (nextMtime !== entry.mtimeMs) {
      const updated = await this._loadEntry(handle, entry.path, fileStat.mtimeMs);
      this.handles.set(handle, updated);
      return updated;
    }
    return entry;
  }

  async statHandle(handle) {
    const entry = await this._refreshIfChanged(handle);
    return {
      handle: entry.handle,
      path: entry.path,
      label: entry.label,
      format: entry.format,
      mtimeMs: entry.mtimeMs,
      byteLength: entry.byteLength,
      packedCrystal: entry.packedInfo,
    };
  }

  async readChunk(handle, offset = 0, length = MAX_CHUNK_BYTES) {
    const entry = await this._refreshIfChanged(handle);
    const buf = entry.buffer;
    const start = Math.max(0, Math.min(buf.length, Math.trunc(offset)));
    const cappedLen = Math.max(1, Math.min(MAX_CHUNK_BYTES, Math.trunc(length)));
    let end = Math.min(buf.length, start + cappedLen);
    // Never split a multi-byte UTF-8 sequence across chunk boundaries.
    if (end < buf.length && (buf[end] & 0xc0) === 0x80) {
      let safeEnd = end;
      while (safeEnd > start && (buf[safeEnd] & 0xc0) === 0x80) safeEnd -= 1;
      if (safeEnd > start) {
        end = safeEnd;
      } else {
        while (end < buf.length && (buf[end] & 0xc0) === 0x80) end += 1;
      }
    }
    return {
      handle: entry.handle,
      offset: start,
      nextOffset: end,
      byteLength: buf.length,
      done: end >= buf.length,
      mtimeMs: entry.mtimeMs,
      chunk: buf.subarray(start, end).toString("utf8"),
    };
  }

  getEntry(handle) {
    return this.handles.get(handle) ?? null;
  }

  async ensureLoopbackServer() {
    if (this.server && this.port) {
      return { port: this.port, token: this.token };
    }
    if (this.starting) return this.starting;
    this.starting = new Promise((resolve, reject) => {
      const srv = createServer(async (req, res) => {
        try {
          await this._handleHttp(req, res);
        } catch (err) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      });
      srv.on("error", (err) => {
        this.starting = null;
        reject(err);
      });
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        this.server = srv;
        this.port = typeof addr === "object" && addr ? addr.port : 0;
        srv.unref();
        resolve({ port: this.port, token: this.token });
      });
    });
    return this.starting;
  }

  async _handleHttp(req, res) {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const queryToken = reqUrl.searchParams.get("token") || "";
    if (bearer !== this.token && queryToken !== this.token) {
      res.writeHead(401, { "content-type": "text/plain; charset=utf-8" });
      res.end("Unauthorized");
      return;
    }
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "Authorization, Content-Type",
      "cache-control": "no-store",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (reqUrl.pathname === "/assets/molstar.js" || reqUrl.pathname === "/assets/molstar.css") {
      const file = path.basename(reqUrl.pathname);
      const data = await readFile(path.join(this.previewWebDir, file));
      const contentType = file.endsWith(".js")
        ? "application/javascript; charset=utf-8"
        : "text/css; charset=utf-8";
      res.writeHead(200, { ...cors, "content-type": contentType });
      res.end(data);
      return;
    }
    if (reqUrl.pathname.startsWith("/preview-web/")) {
      const relPath = decodeURIComponent(reqUrl.pathname.slice("/preview-web/".length));
      const rootDir = path.resolve(this.previewWebDir);
      const targetPath = path.resolve(rootDir, relPath);
      if (!targetPath.startsWith(rootDir + path.sep)) {
        res.writeHead(403, { ...cors, "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      let data;
      try {
        data = await readFile(targetPath);
      } catch {
        res.writeHead(404, { ...cors, "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const ext = path.extname(targetPath).toLowerCase();
      const contentType = {
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".wasm": "application/wasm",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".json": "application/json; charset=utf-8",
      }[ext] || "application/octet-stream";
      res.writeHead(200, { ...cors, "content-type": contentType });
      res.end(data);
      return;
    }
    const match = /^\/structure\/([A-Za-z0-9_-]+)$/u.exec(reqUrl.pathname);
    if (match) {
      const entry = await this._refreshIfChanged(match[1]);
      res.writeHead(200, {
        ...cors,
        "content-type": "text/plain; charset=utf-8",
        "x-burette-mtime-ms": String(entry.mtimeMs),
        "x-burette-format": entry.format,
      });
      res.end(entry.buffer);
      return;
    }
    res.writeHead(404, { ...cors, "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }

  async close() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = null;
    this.starting = null;
    await new Promise((resolve) => srv.close(() => resolve()));
  }
}

