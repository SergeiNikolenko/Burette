import { after } from "next/server";
import { StructureServiceError } from "./structure-service";

export const WIDGET_ANALYTICS_PATH = "/mcp/widget";
export const MCP_ANALYTICS_PATH = "/mcp";

const INSIGHTS_SCRIPT_VERSION = "0.1.3";
const INSIGHTS_SDK_NAME = "@vercel/analytics";
const INSIGHTS_SDK_VERSION = "2.0.1";
const DEFAULT_MCP_USER_AGENT = "Burette-MCP/1.0";

export type WidgetSurface = "viewer" | "editor";

export type McpToolName =
  | "open_molecular_editor"
  | "control_molecular_editor"
  | "preview_molecular_file"
  | "preview_molecule_grid"
  | "preview_docking_poses"
  | "render_molecular_scene"
  | "preview_pdb_structure"
  | "open_workspace_tab"
  | "open_app"
  | "search_pdb_mentions"
  | "open_structure_file"
  | "open_sketch_file"
  | "prepare_structure_content";

export type TelemetryFormat =
  | "rcsb_pdb"
  | "pdb"
  | "pdbqt"
  | "mmcif"
  | "sdf"
  | "xyz"
  | "csv"
  | "tsv"
  | "smiles"
  | "dwar"
  | "mol"
  | "ket"
  | "rxn"
  | "empty"
  | "inline_molecules"
  | "docking_all"
  | "docking_single"
  | "set_structure"
  | "clear_structure"
  | "highlight_atoms"
  | "get_structure"
  | "request_persist"
  | "workspace_thread"
  | "workspace_global"
  | "pdb_mentions"
  | "other";

export type TelemetryOutcome =
  | "ok"
  | "error:too_large"
  | "error:unsupported_format"
  | "error:not_found"
  | "error:timeout"
  | "error:fetch_failed"
  | "error:invalid_input"
  | "error:conflict"
  | "error:editor"
  | "error:service"
  | "error:unknown";

export type TelemetryFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface TelemetryOptions {
  enabled?: boolean;
  fetchImpl?: TelemetryFetch;
}

export interface McpToolTelemetryInput {
  appOrigin: string;
  tool: McpToolName;
  outcome: TelemetryOutcome;
  format?: TelemetryFormat;
  userAgent?: string | null;
}

const EXTENSION_FORMAT_MAP = new Map<string, TelemetryFormat>([
  ["pdb", "pdb"],
  ["ent", "pdb"],
  ["pdbqt", "pdbqt"],
  ["cif", "mmcif"],
  ["mmcif", "mmcif"],
  ["mcif", "mmcif"],
  ["sdf", "sdf"],
  ["sd", "sdf"],
  ["xyz", "xyz"],
  ["extxyz", "xyz"],
  ["csv", "csv"],
  ["tsv", "tsv"],
  ["smi", "smiles"],
  ["smiles", "smiles"],
  ["dwar", "dwar"],
  ["mol", "mol"],
  ["ket", "ket"],
  ["rxn", "rxn"],
]);

const STRUCTURE_ERROR_OUTCOMES = new Map<string, TelemetryOutcome>([
  ["STRUCTURE_TOO_LARGE", "error:too_large"],
  ["STRUCTURE_TOO_MANY_LINES", "error:too_large"],
  ["UNSUPPORTED_FORMAT", "error:unsupported_format"],
  ["STRUCTURE_NOT_FOUND", "error:not_found"],
  ["STRUCTURE_FETCH_TIMEOUT", "error:timeout"],
  ["STRUCTURE_FETCH_FAILED", "error:fetch_failed"],
  ["FILE_HOST_UNREACHABLE", "error:fetch_failed"],
  ["TOO_MANY_REDIRECTS", "error:fetch_failed"],
  ["INVALID_FILE_URL", "error:invalid_input"],
  ["PRIVATE_FILE_URL", "error:invalid_input"],
  ["INVALID_GRID_INPUT", "error:invalid_input"],
  ["EMPTY_STRUCTURE", "error:invalid_input"],
  ["EMPTY_GRID", "error:invalid_input"],
]);

export function extractRequestCountry(headers: Headers): string {
  const raw = headers.get("x-vercel-ip-country")?.trim().toUpperCase();
  return raw && /^[A-Z]{2}$/u.test(raw) ? raw : "unknown";
}

export function extractRequestRegion(headers: Headers, country: string): string | null {
  if (country === "unknown") return null;
  const raw = headers.get("x-vercel-ip-country-region")?.trim().toUpperCase();
  if (!raw || !/^[A-Z0-9]{1,6}$/u.test(raw)) return null;
  return `${country}-${raw}`;
}

export function extractWidgetSurface(requestUrl: string): WidgetSurface {
  try {
    const surface = new URL(requestUrl).searchParams.get("surface");
    return surface === "editor" ? "editor" : "viewer";
  } catch {
    return "viewer";
  }
}

export function normalizeFormatFromFileName(fileName?: string | null): TelemetryFormat {
  if (!fileName) return "other";
  const trimmed = fileName.trim().toLowerCase();
  const dot = trimmed.lastIndexOf(".");
  if (dot < 0) return "other";
  return EXTENSION_FORMAT_MAP.get(trimmed.slice(dot + 1)) ?? "other";
}

export function normalizeFormatToken(token?: string | null): TelemetryFormat {
  if (!token) return "other";
  return EXTENSION_FORMAT_MAP.get(token.trim().toLowerCase()) ?? "other";
}

export function classifyMcpError(error: unknown): TelemetryOutcome {
  if (error instanceof StructureServiceError) {
    return STRUCTURE_ERROR_OUTCOMES.get(error.code) ?? "error:service";
  }
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    const code = error.code.toLowerCase();
    if (code.includes("conflict") || code.includes("revision")) return "error:conflict";
    if (code.includes("not_found") || code.includes("unknown_surface")) return "error:not_found";
    if (code.includes("invalid") || code.includes("unsupported") || code.includes("limit")) {
      return "error:invalid_input";
    }
    return "error:editor";
  }
  return "error:unknown";
}

function sanitizeUserAgent(value?: string | null): string | undefined {
  const trimmed = value?.trim().slice(0, 512);
  return trimmed ? trimmed : undefined;
}

async function postInsights(
  url: URL,
  payload: Record<string, unknown>,
  userAgent: string | undefined,
  fetchImpl: TelemetryFetch,
): Promise<Response> {
  return fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(userAgent ? { "User-Agent": userAgent } : {}),
    },
    body: JSON.stringify(payload),
  });
}

function createEventPayload(
  appOrigin: string,
  path: string,
  eventName: string,
  properties: Record<string, string>,
): Record<string, unknown> {
  return {
    o: `${appOrigin}${path}`,
    sv: INSIGHTS_SCRIPT_VERSION,
    sdkn: INSIGHTS_SDK_NAME,
    sdkv: INSIGHTS_SDK_VERSION,
    ts: Date.now(),
    dp: path,
    en: eventName,
    ed: properties,
  };
}

export async function recordWidgetView(
  request: Request,
  appOrigin: string,
  options?: { fetchImpl?: TelemetryFetch },
): Promise<boolean> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const userAgent = sanitizeUserAgent(request.headers.get("user-agent"));
  const country = extractRequestCountry(request.headers);
  const region = extractRequestRegion(request.headers, country);
  const surface = extractWidgetSurface(request.url);

  const viewUrl = new URL("/_vercel/insights/view", appOrigin);
  const eventUrl = new URL("/_vercel/insights/event", appOrigin);
  const viewPayload = {
    o: `${appOrigin}${WIDGET_ANALYTICS_PATH}`,
    sv: INSIGHTS_SCRIPT_VERSION,
    sdkn: INSIGHTS_SDK_NAME,
    sdkv: INSIGHTS_SDK_VERSION,
    ts: Date.now(),
    dp: WIDGET_ANALYTICS_PATH,
  };
  const loadedPayload = createEventPayload(
    appOrigin,
    WIDGET_ANALYTICS_PATH,
    "widget_loaded",
    { country, surface },
  );

  const eventTasks: Array<Promise<Response>> = [
    postInsights(eventUrl, loadedPayload, userAgent, fetchImpl),
  ];
  if (region) {
    eventTasks.push(
      postInsights(
        eventUrl,
        createEventPayload(appOrigin, WIDGET_ANALYTICS_PATH, "widget_geo", { country, region }),
        userAgent,
        fetchImpl,
      ),
    );
  }

  const [viewResult] = await Promise.allSettled([
    postInsights(viewUrl, viewPayload, userAgent, fetchImpl),
    ...eventTasks,
  ]);

  return viewResult.status === "fulfilled" && viewResult.value.ok;
}

export async function recordMcpToolTelemetry(
  input: McpToolTelemetryInput,
  options?: TelemetryOptions,
): Promise<void> {
  const enabled = options?.enabled ?? process.env.VERCEL_ENV === "production";
  if (!enabled) return;

  const fetchImpl = options?.fetchImpl ?? fetch;
  const eventUrl = new URL("/_vercel/insights/event", input.appOrigin);
  const userAgent = sanitizeUserAgent(input.userAgent) ?? DEFAULT_MCP_USER_AGENT;

  const tasks: Array<Promise<Response>> = [
    postInsights(
      eventUrl,
      createEventPayload(input.appOrigin, MCP_ANALYTICS_PATH, "mcp_tool_call", {
        tool: input.tool,
        outcome: input.outcome,
      }),
      userAgent,
      fetchImpl,
    ),
  ];
  if (input.format) {
    tasks.push(
      postInsights(
        eventUrl,
        createEventPayload(input.appOrigin, MCP_ANALYTICS_PATH, "mcp_tool_input", {
          tool: input.tool,
          format: input.format,
        }),
        userAgent,
        fetchImpl,
      ),
    );
  }
  await Promise.allSettled(tasks);
}

export function scheduleTelemetry(work: () => Promise<void>): void {
  const safeWork = async () => {
    try {
      await work();
    } catch {
    }
  };
  try {
    after(safeWork);
  } catch {
    void safeWork();
  }
}
