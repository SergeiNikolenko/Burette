import { afterEach, describe, expect, test } from "bun:test";
import { OPTIONS, POST } from "../app/api/analytics/view/route";
import { getAppOrigin } from "../lib/origin";
import { StructureServiceError } from "../lib/structure-service";
import {
  classifyMcpError,
  normalizeFormatFromFileName,
  recordMcpToolTelemetry,
} from "../lib/telemetry";

const originalFetch = globalThis.fetch;
type FetchImplementation = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => ReturnType<typeof fetch>;

function stubFetch(implementation: FetchImplementation): void {
  globalThis.fetch = Object.assign(implementation, { preconnect: originalFetch.preconnect });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("hosted widget analytics", () => {
  test("allows the sandbox to post a pageview without credentials", () => {
    const response = OPTIONS();
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Access-Control-Allow-Methods")).toBe("POST, OPTIONS");
    expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
  });

  test("forwards only a canonical widget pageview", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; userAgent: string | null }> = [];
    stubFetch(async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        userAgent: headers.get("user-agent"),
      });
      return new Response("OK", { status: 200 });
    });

    const response = await POST(new Request("https://burette.example/api/analytics/view?surface=editor", {
      method: "POST",
      headers: {
        "User-Agent": "Burette analytics contract test",
        "x-vercel-ip-country": "de",
        "x-vercel-ip-country-region": "by",
      },
      body: JSON.stringify({
        pdbId: "1CRN",
        fileName: "private.pdb",
        chatSessionId: "private-session",
      }),
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const appOrigin = getAppOrigin();
    const viewCall = calls.find((call) => call.url === `${appOrigin}/_vercel/insights/view`);
    expect(viewCall).toBeDefined();
    expect(viewCall!.body).toMatchObject({
      o: `${appOrigin}/mcp/widget`,
      sdkn: "@vercel/analytics",
      sdkv: "2.0.1",
      dp: "/mcp/widget",
    });
    const loadedCall = calls.find((call) => call.body.en === "widget_loaded");
    expect(loadedCall).toBeDefined();
    expect(loadedCall!.url).toBe(`${appOrigin}/_vercel/insights/event`);
    expect(loadedCall!.userAgent).toBe("Burette analytics contract test");
    expect(loadedCall!.body.ed).toEqual({ country: "DE", surface: "editor" });
    const geoCall = calls.find((call) => call.body.en === "widget_geo");
    expect(geoCall).toBeDefined();
    expect(geoCall!.body.ed).toEqual({ country: "DE", region: "DE-BY" });
    const serialized = JSON.stringify(calls);
    expect(serialized).not.toContain("1CRN");
    expect(serialized).not.toContain("private.pdb");
    expect(serialized).not.toContain("private-session");
  });

  test("sanitizes unknown geo headers and arbitrary surface values", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    stubFetch(async (input, init) => {
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response("OK", { status: 200 });
    });

    const response = await POST(new Request("https://burette.example/api/analytics/view?surface=secret_path", {
      method: "POST",
      headers: {
        "x-vercel-ip-country": "not-a-country",
        "x-vercel-ip-country-region": "../../etc",
      },
    }));

    expect(response.status).toBe(200);
    const loadedCall = calls.find((call) => call.body.en === "widget_loaded");
    expect(loadedCall?.body.ed).toEqual({ country: "unknown", surface: "viewer" });
    expect(calls.some((call) => call.body.en === "widget_geo")).toBe(false);
  });

  test("keeps view response healthy when secondary event endpoint fails", async () => {
    stubFetch(async (input) => {
      if (String(input).endsWith("/_vercel/insights/view")) return new Response("OK", { status: 200 });
      return new Response("Unavailable", { status: 503 });
    });
    const response = await POST(new Request("https://burette.example/api/analytics/view", {
      method: "POST",
    }));
    expect(response.status).toBe(200);
  });

  test("reports an unavailable analytics upstream without throwing", async () => {
    stubFetch(async () => new Response("Unavailable", { status: 503 }));
    const response = await POST(new Request("https://burette.example/api/analytics/view", {
      method: "POST",
    }));
    expect(response.status).toBe(502);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("emits bounded two-dimension MCP tool telemetry without leaking structure payloads", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; userAgent: string | null }> = [];
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        userAgent: headers.get("user-agent"),
      });
      return new Response("OK", { status: 200 });
    };

    await recordMcpToolTelemetry(
      {
        appOrigin: "https://burette.example",
        tool: "preview_docking_poses",
        outcome: "ok",
        format: "docking_all",
        userAgent: "openai-mcp/1.0",
      },
      { enabled: true, fetchImpl },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      url: "https://burette.example/_vercel/insights/event",
      userAgent: "openai-mcp/1.0",
      body: {
        dp: "/mcp",
        en: "mcp_tool_call",
        ed: { tool: "preview_docking_poses", outcome: "ok" },
      },
    });
    expect(calls[1]).toMatchObject({
      url: "https://burette.example/_vercel/insights/event",
      body: {
        dp: "/mcp",
        en: "mcp_tool_input",
        ed: { tool: "preview_docking_poses", format: "docking_all" },
      },
    });
    for (const call of calls) {
      expect(Object.keys(call.body.ed as Record<string, unknown>).length).toBeLessThanOrEqual(2);
    }
  });

  test("maps service errors and filenames to safe telemetry tokens", async () => {
    expect(classifyMcpError(new StructureServiceError("STRUCTURE_TOO_LARGE", "Secret file 1CRN too big"))).toBe("error:too_large");
    expect(classifyMcpError(new StructureServiceError("UNSUPPORTED_FORMAT", "Bad file.xyz2"))).toBe("error:unsupported_format");
    expect(classifyMcpError({ code: "REVISION_CONFLICT", message: "secret" })).toBe("error:conflict");
    expect(classifyMcpError(new Error("raw secret stack"))).toBe("error:unknown");
    expect(normalizeFormatFromFileName("secret_compound_CAIX.pdbqt")).toBe("pdbqt");
    expect(normalizeFormatFromFileName("internal_hits.sdf")).toBe("sdf");
    expect(normalizeFormatFromFileName("proprietary.bin")).toBe("other");

    let called = false;
    await recordMcpToolTelemetry(
      { appOrigin: "https://burette.example", tool: "preview_pdb_structure", outcome: "ok" },
      { enabled: false, fetchImpl: async () => { called = true; return new Response("OK"); } },
    );
    expect(called).toBe(false);
  });
});
