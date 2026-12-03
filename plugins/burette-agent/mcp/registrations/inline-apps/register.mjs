import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

import { editGeometryFile } from "../../lib/geometry-edit.mjs";
import {
  LOCAL_MOLSTAR_CSS_URI,
  LOCAL_MOLSTAR_JS_URI,
  LOCAL_VIEWER_RESOURCE_URI,
  readLocalViewerHtml,
} from "../../lib/inline-viewer-html.mjs";
import {
  INLINE_TEXT_LIMIT_BYTES,
  InlineViewerService,
  MAX_CHUNK_BYTES,
} from "../../lib/inline-viewer-service.mjs";
import { pluginPath } from "../../lib/plugin-root.mjs";
import { summarizeStructureFile } from "../../lib/structure-summary.mjs";
import { toolText } from "../../lib/tool-response.mjs";

export function registerInlineApps(server, options = {}) {
  const service = options.service ?? new InlineViewerService();
  const previewWebDir = options.previewWebDir ?? pluginPath("preview-web");

  // 1. Register MCP Apps UI resources (view HTML + vendored Mol* asset fallbacks)
  registerAppResource(
    server,
    "burette-local-viewer",
    LOCAL_VIEWER_RESOURCE_URI,
    {
      title: "Burette Inline Molecular Viewer",
      description: "Interactive local Mol* viewer with region selection, 3D geometry edit bar, mode playback, and live file reload.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: LOCAL_VIEWER_RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: await readLocalViewerHtml(),
        },
      ],
    }),
  );

  server.registerResource(
    "burette-molstar-js",
    LOCAL_MOLSTAR_JS_URI,
    {
      title: "Vendored Mol* runtime JS",
      description: "Fallback Mol* JavaScript bundle for MCP Apps hosts without loopback service proxying.",
      mimeType: "application/javascript",
    },
    async () => ({
      contents: [
        {
          uri: LOCAL_MOLSTAR_JS_URI,
          mimeType: "application/javascript",
          text: await readFile(path.join(previewWebDir, "molstar.js"), "utf8"),
        },
      ],
    }),
  );

  server.registerResource(
    "burette-molstar-css",
    LOCAL_MOLSTAR_CSS_URI,
    {
      title: "Vendored Mol* runtime CSS",
      description: "Fallback Mol* stylesheet for MCP Apps hosts without loopback service proxying.",
      mimeType: "text/css",
    },
    async () => ({
      contents: [
        {
          uri: LOCAL_MOLSTAR_CSS_URI,
          mimeType: "text/css",
          text: await readFile(path.join(previewWebDir, "molstar.css"), "utf8"),
        },
      ],
    }),
  );

  async function buildOpenResult(toolName, file, extra = {}) {
    const entry = await service.registerFile(file);
    const loopback = await service.ensureLoopbackServer();
    let summary = null;
    try {
      summary = await summarizeStructureFile(entry.path);
    } catch {
      summary = null;
    }
    const inlinePayload = {
      handle: entry.handle,
      path: entry.path,
      label: entry.label,
      format: entry.format,
      mtimeMs: entry.mtimeMs,
      byteLength: entry.byteLength,
      packedCrystal: entry.packedInfo,
      ...(entry.byteLength <= INLINE_TEXT_LIMIT_BYTES ? { inlineText: entry.text } : {}),
      ...extra,
    };
    const summaryText = summary?.summaryLine ? ` (${summary.summaryLine})` : "";
    const packedText = entry.packedInfo
      ? ` Packed ${entry.packedInfo.operators} symmetry operators into ${entry.packedInfo.atoms} unique P1 atoms.`
      : "";
    return {
      content: toolText(
        `Opened ${entry.label}${summaryText} in Burette inline viewer.${packedText}`,
      ),
      structuredContent: {
        ok: true,
        tool: toolName,
        structure: {
          handle: entry.handle,
          path: entry.path,
          label: entry.label,
          format: entry.format,
          mtimeMs: entry.mtimeMs,
          byteLength: entry.byteLength,
          packedCrystal: entry.packedInfo,
          ...extra,
        },
        summary: summary ? { summaryLine: summary.summaryLine, counts: summary.counts } : null,
      },
      _meta: {
        "burette/service": loopback,
        "ai.iowarp.clio/service": loopback,
        inlineStructure: inlinePayload,
      },
    };
  }

  // 2. Model-facing inline MCP Apps tools
  registerAppTool(
    server,
    "burette.open_inline_viewer",
    {
      title: "Open Inline Molecular Viewer",
      description:
        "Open any local molecular structure file (PDB, PDBQT, mmCIF, CIF with automatic P1 packing, SDF/MOL, XYZ/extxyz, GRO, MOL2) directly in an inline MCP Apps view with no 3 MiB cloud limit, live file auto-reload (1.5 s), region selection, and interactive 3D geometry editing.",
      inputSchema: {
        file: z.string().trim().min(1).describe("Path to the local molecular structure file."),
        frame: z.number().int().nonnegative().optional().describe("Optional 0-based frame or model index."),
        focus: z.string().trim().optional().describe("Optional initial focus expression or residue label."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: LOCAL_VIEWER_RESOURCE_URI, visibility: ["model"] },
        "ai.iowarp.clio/paths": { file: { machine: "local", access: "read" } },
        "ai.iowarp.clio/state": ["frame", "mode", "focus", "selection", "region", "path", "frame_count", "playing"],
      },
    },
    async ({ file, frame, focus }) => {
      try {
        return await buildOpenResult("burette.open_inline_viewer", file, {
          ...(frame != null ? { frame } : {}),
          ...(focus ? { focus } : {}),
        });
      } catch (error) {
        return {
          isError: true,
          content: toolText(`burette.open_inline_viewer failed: ${error instanceof Error ? error.message : String(error)}`),
          structuredContent: { ok: false, error: error instanceof Error ? error.message : String(error) },
        };
      }
    },
  );

  registerAppTool(
    server,
    "burette.play_mode",
    {
      title: "Play Normal Mode or Trajectory",
      description:
        "Open a multi-frame XYZ normal mode (such as an imaginary frequency displacement) or short trajectory in the inline viewer and start looped playback immediately.",
      inputSchema: {
        file: z.string().trim().min(1).describe("Path to the multi-frame XYZ/extxyz file."),
        fps: z.number().int().min(1).max(60).optional().describe("Playback speed in frames per second (default 12)."),
        loop: z.boolean().optional().describe("Loop playback continuously (default true)."),
        frame: z.number().int().nonnegative().optional().describe("Starting 0-based frame index (default 0)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: LOCAL_VIEWER_RESOURCE_URI, visibility: ["model"] },
        "ai.iowarp.clio/paths": { file: { machine: "local", access: "read" } },
      },
    },
    async ({ file, fps = 12, loop = true, frame = 0 }) => {
      try {
        return await buildOpenResult("burette.play_mode", file, {
          frame,
          playMode: { playing: true, fps, loop },
        });
      } catch (error) {
        return {
          isError: true,
          content: toolText(`burette.play_mode failed: ${error instanceof Error ? error.message : String(error)}`),
          structuredContent: { ok: false, error: error instanceof Error ? error.message : String(error) },
        };
      }
    },
  );

  // 3. App-only helper tools called by the inline viewer widget
  registerAppTool(
    server,
    "burette.read_structure_chunk",
    {
      title: "Read Structure Chunk",
      description: "Read a bounded chunk (up to 512 KiB) of a previously registered structure handle. Called by the viewer widget.",
      inputSchema: {
        handle: z.string().trim().min(1),
        offset: z.number().int().nonnegative().optional(),
        length: z.number().int().min(1).max(MAX_CHUNK_BYTES).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ handle, offset = 0, length = MAX_CHUNK_BYTES }) => {
      try {
        const data = await service.readChunk(handle, offset, length);
        return { content: toolText(`Read ${data.chunk.length} bytes at offset ${data.offset}.`), structuredContent: { ok: true, ...data } };
      } catch (error) {
        return { isError: true, content: toolText(error instanceof Error ? error.message : String(error)) };
      }
    },
  );

  registerAppTool(
    server,
    "burette.stat_structure",
    {
      title: "Stat Registered Structure",
      description: "Return current mtimeMs and size of a registered structure handle for live auto-reload. Called by the viewer widget.",
      inputSchema: { handle: z.string().trim().min(1) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ handle }) => {
      try {
        const info = await service.statHandle(handle);
        return { content: toolText(`${info.label} mtime ${info.mtimeMs}`), structuredContent: { ok: true, ...info } };
      } catch (error) {
        return { isError: true, content: toolText(error instanceof Error ? error.message : String(error)) };
      }
    },
  );

  registerAppTool(
    server,
    "burette.apply_inline_geometry_edit",
    {
      title: "Apply Viewer Geometry Edit",
      description: "Apply a non-destructive geometry edit initiated from the inline viewer Edit bar and register the resulting name.editN.ext handle.",
      inputSchema: {
        handle: z.string().trim().min(1),
        atoms: z.array(z.number().int().nonnegative()).min(1).max(4),
        value: z.number().finite().optional(),
        position: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
        displacement: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
        frame: z.number().int().nonnegative().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ handle, atoms, value, position, displacement, frame = 0 }) => {
      try {
        const entry = service.getEntry(handle);
        if (!entry) throw new Error(`Unknown structure handle: ${handle}`);
        const kind = atoms.length === 1 ? "move_atom" : atoms.length === 2 ? "distance" : atoms.length === 3 ? "angle" : "dihedral";
        const edit = await editGeometryFile(entry.path, { kind, atoms, value, position, displacement, frame });
        const newEntry = await service.registerFile(edit.editedPath);
        return {
          content: toolText(`Applied ${kind} edit and wrote ${edit.editedPath}.`),
          structuredContent: {
            ok: true,
            edit,
            structure: {
              handle: newEntry.handle,
              path: newEntry.path,
              label: newEntry.label,
              format: newEntry.format,
              mtimeMs: newEntry.mtimeMs,
              byteLength: newEntry.byteLength,
              ...(newEntry.byteLength <= INLINE_TEXT_LIMIT_BYTES ? { inlineText: newEntry.text } : {}),
            },
          },
        };
      } catch (error) {
        return { isError: true, content: toolText(error instanceof Error ? error.message : String(error)) };
      }
    },
  );

  return { service };
}

