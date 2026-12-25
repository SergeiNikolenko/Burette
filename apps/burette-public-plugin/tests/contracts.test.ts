import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { z } from "zod/v4";
import {
  publicStructureOutputSchema,
  molecularSceneInputSchema,
  PUBLIC_OUTPUT_LIMITS,
  TOOL_ANNOTATIONS,
  viewerToolMeta,
} from "../lib/contracts";
import {
  createKetcherWidgetHtml,
  createViewerResourceMeta,
  createViewerWidgetHtml,
  VIEWER_RESOURCE_URI,
  VIEWER_MOBILE_SCRIPT_PATH,
  VIEWER_APP_BRIDGE_SCRIPT_PATH,
  VIEWER_SHELL_SCRIPT_PATH,
  VIEWER_SHELL_STYLES_PATH,
} from "../lib/widget";
import {
  GET as getPluginRoot,
  PLUGIN_DOCUMENTATION_URL,
} from "../app/route";
import nextConfig from "../next.config";
import {
  createSceneContext,
  createSelectionContext,
  sanitizeViewerActions,
} from "../lib/hosted-context";

describe("submission tool contract", () => {
  test("sets every required action hint explicitly", () => {
    expect(TOOL_ANNOTATIONS).toEqual({
      readOnlyHint: true,
      openWorldHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
  });

  test("declares a parseable output schema", () => {
    const schema = z.object(publicStructureOutputSchema);
    const parsed = schema.parse({
      source: "rcsb",
      pdbId: "1CRN",
      fileName: "1CRN.pdb",
      format: "PDB",
      kind: "Macromolecule",
      summaryLine: "PDB macromolecule, 1 chain, 327 atoms, 0 ligand instances",
      byteCount: 1234,
      lineCount: 90,
      counts: { atoms: 327, chains: 1 },
      rows: [{ label: "Atoms", value: "327" }],
      components: { chains: [{ id: "A", atoms: 327 }] },
      notes: [],
      viewerAvailable: true,
    });
    expect(parsed.pdbId).toBe("1CRN");

    const jsonSchema = z.toJSONSchema(z.object(publicStructureOutputSchema), {
      io: "output",
    }) as {
      properties?: Record<string, { maxLength?: number; maxItems?: number }>;
    };
    expect(jsonSchema.properties?.summaryLine?.maxLength).toBe(
      PUBLIC_OUTPUT_LIMITS.scalarChars,
    );
    expect(jsonSchema.properties?.rows?.maxItems).toBe(PUBLIC_OUTPUT_LIMITS.rows);
  });

  test("links render tools to the versioned viewer resource", () => {
    const meta = viewerToolMeta("Loading…", "Loaded");
    expect(meta.ui.resourceUri).toBe(VIEWER_RESOURCE_URI);
    expect(meta.ui).toEqual({ resourceUri: VIEWER_RESOURCE_URI });
    expect(meta["openai/outputTemplate"]).toBe(VIEWER_RESOURCE_URI);
    expect(meta["openai/widgetAccessible"]).toBe(false);
  });

  test("bounds molecular scene actions and selector fields", () => {
    const schema = molecularSceneInputSchema;
    expect(schema.parse({
      source: "pdb",
      pdbId: "1CRN",
      actions: [{
        type: "select_residues",
        selector: { auth_asym_id: "A", beg_auth_seq_id: 10, end_auth_seq_id: 20 },
        mode: "replace",
      }],
    }).actions).toHaveLength(1);
    expect(() => schema.parse({
      source: "pdb",
      pdbId: "1CRN",
      actions: Array.from({ length: 9 }, () => ({ type: "reset_camera" })),
    })).toThrow();
    expect(() => schema.parse({
      source: "pdb",
      pdbId: "1CRN",
      actions: [{ type: "select_residues", selector: { arbitrary: "javascript" } }],
    })).toThrow();
    expect(() => schema.parse({
      source: "attachment",
      pdbId: "1CRN",
      actions: [{ type: "reset_camera" }],
    })).toThrow();

    const jsonSchema = z.toJSONSchema(schema, { io: "input" }) as {
      properties?: Record<string, unknown>;
    };
    expect(jsonSchema.properties).toHaveProperty("pdbId");
    expect(jsonSchema.properties).toHaveProperty("structureFile");
  });
});

describe("viewer resource contract", () => {
  test("allows only the hosted Burette runtime and same-origin assets", () => {
    const meta = createViewerResourceMeta("https://burette.example");
    expect(meta.ui.domain).toBe("https://burette.example");
    expect(meta.ui.csp.connectDomains).toEqual(["https://burette.example"]);
    expect(meta.ui.csp.resourceDomains).toEqual(["https://burette.example"]);
    expect(meta.ui.csp).not.toHaveProperty("frameDomains");
    expect(meta.ui.prefersBorder).toBe(false);
    expect(meta["openai/widgetPrefersBorder"]).toBe(false);
    expect(meta["openai/ui"]).toEqual({
      availableDisplayModes: ["inline", "fullscreen"],
      preferredDisplayMode: "fullscreen",
    });
    expect(meta["openai/widgetCSP"]).not.toHaveProperty("frame_domains");
  });

  test("mounts the real Burette shell directly and listens for MCP tool results", () => {
    const html = createViewerWidgetHtml("https://burette.example");
    expect(VIEWER_RESOURCE_URI).toBe("ui://burette/molecular-viewer-v21.html");
    expect(html).toContain(`https://burette.example${VIEWER_SHELL_SCRIPT_PATH}`);
    expect(html).toContain(`https://burette.example${VIEWER_SHELL_STYLES_PATH}`);
    expect(html).toContain("?v=viewer-v28");
    // Chunks import the entry without a query; a versioned entry URL would
    // instantiate the shell module twice.
    expect(html).not.toContain(`${VIEWER_SHELL_SCRIPT_PATH}?`);
    expect(html).toContain(`https://burette.example${VIEWER_MOBILE_SCRIPT_PATH}`);
    expect(html).toContain(`https://burette.example${VIEWER_APP_BRIDGE_SCRIPT_PATH}`);
    expect(html).toContain('window.matchMedia("(max-width: 600px)").matches');
    expect(html).toContain("navigator.userAgent");
    expect(html).toContain("iPhone|iPad|iPod");
    expect(html).toContain("ui/notifications/tool-result");
    expect(html).toContain("__BURETTE_HOSTED_MCP_WIDGET__");
    expect(html).toContain(
      '"analyticsOrigin":"https://burette.example"',
    );
    expect(html).toContain("__BURETTE_HOSTED_ANALYTICS_ORIGIN__");
    expect(html).toContain("__BURETTE_HOSTED_MCP_BRIDGE_READY__");
    expect(html).toContain("__BURETTE_HOSTED_OPENAI_GLOBALS__");
    expect(html).toContain("callServerTool");
    expect(html).toContain("Burette viewer failed to load.");
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain("body .app-shell { width: 100%; height: 100%; }");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("Open full viewer");
    expect(html).not.toContain("OpenAI App");
    expect(html).not.toContain("molstar.Viewer");
    expect(html).not.toContain('class="metrics"');
    expect(html).not.toContain('class="header"');
  });

  test("uses a direct mobile viewer without a second iframe", () => {
    const source = readFileSync(path.resolve(
      import.meta.dir,
      "../assets/burette-hosted-mobile.js",
    ), "utf8");
    expect(source).toContain('root.id = "app"');
    expect(source).toContain('quickLookBuild: "burette-hosted-mobile-direct"');
    expect(source).toContain('document.body.className = "burette-opaque-background burette-mobile-host"');
    expect(source).toContain('molstarPowerPreference: "default"');
    expect(source).toContain('window.BuretteMolstarURL = `${assetsBase}/molstar.js`');
    expect(source).toContain('molstarPreferWebgl1: true');
    expect(source).toContain('molstarDisableAntialiasing: true');
    expect(source).toContain('molstarPixelScale: 2');
    expect(source).toContain('molstarPickScale: 0.75');
    expect(source).toContain('molstarResolutionMode: "scaled"');
    expect(source).toContain('layoutShowControls: false');
    expect(source).toContain('layoutShowSequence: false');
    expect(source).toContain('layoutShowLog: false');
    expect(source).toContain('layoutShowLeftPanel: false');
    expect(source).toContain('await Promise.all([\n      addStylesheet("viewer-runtime.css"),\n      addStylesheet("molstar.css"),\n    ])');
    expect(source).not.toContain('link.rel = "preload"');
    expect(source).not.toContain('preloadScript');
    expect(source).toContain('canvasBackground: "auto"');
    expect(source).not.toContain('canvasBackground: "black"');
    expect(source).toContain("BuretteHostedAppBridge");
    expect(source).toContain('"viewer-react.js"');
    expect(source).toContain('"native-viewer-menus.js"');
    expect(source).toContain('"scene-file-actions.js"');
    expect(source).toContain('"svg-sanitizer.js"');
    expect(source.indexOf('"viewer-react.js"')).toBeLessThan(source.indexOf('"native-viewer-menus.js"'));
    expect(source.indexOf('"native-viewer-menus.js"')).toBeLessThan(source.indexOf('"viewer.js"'));
    expect(source).not.toContain("<iframe");
    expect(source).not.toContain("srcdoc");
  });

  test("bootstraps inside a WKWebView with protected native WebKit globals", () => {
    const source = readFileSync(path.resolve(
      import.meta.dir,
      "../../../PreviewExtension/Web/viewer-bootstrap.js",
    ), "utf8");
    const posted: unknown[] = [];
    const parent = {
      postMessage(message: unknown) {
        posted.push(message);
      },
    };
    const window = { parent } as {
      parent: typeof parent;
      webkit?: unknown;
      BuretteConfig?: Record<string, unknown>;
      BuretteDataBase64?: string;
      __mqlPost?: (type: string, message: string, payload?: Record<string, unknown>) => void;
    };
    Object.defineProperty(window, "webkit", {
      configurable: false,
      value: Object.freeze({ messageHandlers: Object.freeze({}) }),
      writable: false,
    });
    const runtimeElements = new Map([
      ["burette-runtime-config", { textContent: JSON.stringify({ documentId: "document-1" }) }],
      ["burette-runtime-data", { textContent: JSON.stringify("QUJD") }],
      ["burette-docking-payloads", { textContent: JSON.stringify({ receptor: { dataBase64: "QQ==" }, ligands: [{ dataBase64: "Qg==" }] }) }],
    ]);
    const document = {
      getElementById(id: string) {
        return runtimeElements.get(id) || null;
      },
    };

    vm.runInNewContext(source, { document, window });

    expect(window.BuretteConfig).toEqual({ documentId: "document-1" });
    expect(window.BuretteDataBase64).toBe("QUJD");
    expect((window as Record<string, unknown>).BuretteDockingPayloads).toEqual({
      receptor: { dataBase64: "QQ==" },
      ligands: [{ dataBase64: "Qg==" }],
    });
    window.__mqlPost?.("ready", "Ready");
    expect(posted).toEqual([{
      source: "burette-viewer",
      body: { type: "ready", message: "Ready", documentId: "document-1" },
    }]);
  });

  test("preserves the native Quick Look message handler", () => {
    const source = readFileSync(path.resolve(
      import.meta.dir,
      "../../../PreviewExtension/Web/viewer-bootstrap.js",
    ), "utf8");
    const posted: unknown[] = [];
    const nativeHandler = Object.freeze({
      postMessage(message: unknown) {
        posted.push(message);
      },
    });
    const window = {
      parent: null,
      webkit: Object.freeze({
        messageHandlers: Object.freeze({ burette: nativeHandler }),
      }),
    } as {
      parent: null;
      webkit: unknown;
      __mqlAction?: (name: string) => void;
    };
    const document = { getElementById: () => null };

    vm.runInNewContext(source, { document, window });
    window.__mqlAction?.("resetCamera");

    expect(posted).toEqual([{ type: "action", message: "resetCamera" }]);
  });

  test("does not expose local diagnostics inside the hosted widget", () => {
    const source = readFileSync(path.resolve(
      import.meta.dir,
      "../../../PreviewExtension/Web/viewer.js",
    ), "utf8");
    expect(source).toContain("window.__BURETTE_HOSTED_MCP_WIDGET__ === true");
    expect(source).toContain("? ''\n      : '\\n\\nCheck: ./scripts/tail-log.sh'");
  });

  test("starts the mobile viewer when tool output and metadata arrive separately", () => {
    const source = readFileSync(path.resolve(
      import.meta.dir,
      "../assets/burette-hosted-mobile.js",
    ), "utf8");
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const root = {
      id: "root",
      insertedHtml: "",
      insertAdjacentHTML(_position: string, html: string) {
        this.insertedHtml = html;
      },
    };
    const createElement = () => {
      const elementListeners = new Map<string, Array<() => void>>();
      return {
        addEventListener(type: string, listener: () => void) {
          const handlers = elementListeners.get(type) || [];
          handlers.push(listener);
          elementListeners.set(type, handlers);
        },
        style: { setProperty() {} },
        textContent: "",
      };
    };
    const parent = {};
    const window = {
      parent,
      setTimeout: () => 1,
      clearTimeout() {},
      addEventListener(type: string, listener: (event: unknown) => void) {
        const handlers = listeners.get(type) || [];
        handlers.push(listener);
        listeners.set(type, handlers);
      },
      dispatchOpenAI(globals: Record<string, unknown>) {
        for (const listener of listeners.get("openai:set_globals") || []) {
          listener({ detail: { globals } });
        }
      },
    };
    const document = {
      body: { className: "", appendChild() {} },
      head: { appendChild() {} },
      documentElement: { classList: { add() {} } },
      getElementById(id: string) {
        return id === root.id ? root : null;
      },
      createElement,
    };

    vm.runInNewContext(source, {
      TextEncoder,
      btoa,
      document,
      navigator: { userAgent: "iPhone" },
      window,
    });

    window.dispatchOpenAI({ toolOutput: { fileName: "1CRN.pdb" } });
    expect(root.id).toBe("root");
    window.dispatchOpenAI({
      toolResponseMetadata: {
        structure: { data: "ATOM\nEND\n", format: "pdb", label: "1CRN.pdb" },
      },
    });
    expect(root.id).toBe("app");
    expect(root.insertedHtml).toContain("Loading structure");
  });

  test("starts the mobile viewer when toolOutput carries the full CallToolResult envelope", () => {
    const source = readFileSync(path.resolve(
      import.meta.dir,
      "../assets/burette-hosted-mobile.js",
    ), "utf8");
    const root = { id: "root", insertedHtml: "", insertAdjacentHTML(_pos: string, html: string) { this.insertedHtml = html; } };
    const window = {
      parent: {},
      setTimeout: () => 1,
      clearTimeout() {},
      addEventListener() {},
      openai: {
        toolOutput: {
          structuredContent: { fileName: "1STP.pdb" },
          _meta: { structure: { data: "ATOM\nEND\n", format: "pdb", label: "1STP.pdb" } },
        },
        toolResponseMetadata: null,
      },
    };
    const document = {
      body: { className: "", appendChild() {} },
      head: { appendChild() {} },
      documentElement: { classList: { add() {} } },
      getElementById: (id: string) => (id === root.id ? root : null),
      createElement: () => ({ addEventListener() {}, style: { setProperty() {} }, textContent: "" }),
    };
    vm.runInNewContext(source, { TextEncoder, btoa, document, navigator: { userAgent: "iPhone" }, window });
    expect(root.id).toBe("app");
    expect(root.insertedHtml).toContain("Loading structure");
  });

  test("keeps desktop background and narrow tabs on the desktop shell while routing mobile hosts to mobile", () => {
    const html = createViewerWidgetHtml("https://burette.example");
    const bodyScriptMatch = html.match(/<div id="root"><\/div>\s*<script>([\s\S]*?)<\/script>/u);
    expect(bodyScriptMatch).not.toBeNull();
    const loaderCode = bodyScriptMatch![1];

    const runLoader = (opts: {
      innerWidth: number;
      coarsePointer: boolean;
      userAgent: string;
      deviceType?: string;
    }) => {
      const appended: Array<{ src?: string; type?: string }> = [];
      const windowObj = {
        innerWidth: opts.innerWidth,
        __BURETTE_HOSTED_KETCHER_WIDGET__: false,
        openai: opts.deviceType ? { userAgent: { device: { type: opts.deviceType } } } : undefined,
        matchMedia(query: string) {
          if (query.includes("max-width: 600px")) return { matches: opts.innerWidth <= 600 };
          if (query.includes("pointer: coarse")) return { matches: opts.coarsePointer };
          return { matches: false };
        },
        setTimeout: () => 1,
        clearTimeout() {},
      };
      const documentObj = {
        createElement: () => ({ addEventListener() {} }),
        getElementById: () => null,
        body: { appendChild(el: { src?: string; type?: string }) { appended.push(el); } },
      };
      vm.runInNewContext(loaderCode, {
        window: windowObj,
        document: documentObj,
        navigator: { userAgent: opts.userAgent },
      });
      return appended[0];
    };

    expect(runLoader({ innerWidth: 0, coarsePointer: false, userAgent: "Mozilla/5.0 Macintosh", deviceType: "desktop" })?.src)
      .toContain(VIEWER_SHELL_SCRIPT_PATH);
    expect(runLoader({ innerWidth: 480, coarsePointer: false, userAgent: "Mozilla/5.0 Macintosh", deviceType: "desktop" })?.src)
      .toContain(VIEWER_SHELL_SCRIPT_PATH);
    expect(runLoader({ innerWidth: 0, coarsePointer: false, userAgent: "Mozilla/5.0 Macintosh" })?.src)
      .toContain(VIEWER_SHELL_SCRIPT_PATH);
    expect(runLoader({ innerWidth: 390, coarsePointer: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" })?.src)
      .toContain(VIEWER_MOBILE_SCRIPT_PATH);
    expect(runLoader({ innerWidth: 412, coarsePointer: true, userAgent: "Mozilla/5.0", deviceType: "mobile" })?.src)
      .toContain(VIEWER_MOBILE_SCRIPT_PATH);
  });

  test("parses rgb() surfaceBackgroundColor and host theme synchronously in the head bootstrap", () => {
    const html = createViewerWidgetHtml("https://burette.example");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThanOrEqual(1);
    const headBootstrap = scripts[0];
    const cssProps = new Map<string, string>();
    const dataset: Record<string, string> = {};
    const windowObj: Record<string, unknown> = {
      parent: {},
      openai: {
        theme: "dark",
        surfaceBackgroundColor: "rgb(24, 24, 24)",
        safeArea: { insets: { bottom: 16 } },
      },
      addEventListener() {},
      dispatchEvent() {},
    };
    const documentObj = {
      documentElement: {
        dataset,
        style: { setProperty(k: string, v: string) { cssProps.set(k, v); } },
      },
    };
    vm.runInNewContext(headBootstrap, { window: windowObj, document: documentObj, CustomEvent, TextEncoder });
    expect(dataset.hostTheme).toBe("dark");
    expect(cssProps.get("--burette-host-background")).toBe("#181818");
    expect(cssProps.get("--burette-hosted-bottom-inset")).toBe("16px");
    const bridge = windowObj.BuretteHostedAppBridge as { theme?: string; backgrounds?: { light: string; dark: string } };
    expect(bridge.theme).toBe("dark");
    expect(bridge.backgrounds).toEqual({ light: "#ffffff", dark: "#181818" });
  });

  test("initializes the Apps bridge before publishing bounded viewer state", () => {
    const source = readFileSync(path.resolve(
      import.meta.dir,
      "../assets/burette-hosted-app.ts",
    ), "utf8");
    expect(source).toContain("new App(");
    expect(source).toContain("app.connect()");
    expect(source).toContain("getHostCapabilities()?.updateModelContext");
    expect(source).toContain("await app.updateModelContext(params)");
    expect(source).toContain('from "@vercel/analytics"');
    expect(source).toContain("disableAutoTrack: true");
    expect(source).toContain('viewEndpoint: `${analyticsOrigin}/api/analytics/view?surface=${analyticsSurface}`');
    expect(source).toContain('route: "/mcp/widget", path: "/mcp/widget"');
    expect(source).not.toContain("pdbId");
    expect(source).not.toContain("fileName");

    const selection = createSelectionContext({
      source: "lasso",
      atoms: 1,
      residues: [{ chain: "A", sequence: 12, compId: "CYS" }],
      atomIdentities: [{ chain: "A", sequence: 12, compId: "CYS", atomName: "CA" }],
    }, "document-1", { kind: "pdb", pdbId: "1CRN" });
    expect(selection.structuredContent.burette.activeSelection?.atomIdentities).toEqual([
      { chain: "A", sequence: 12, compId: "CYS", atomName: "CA" },
    ]);
    expect(selection.structuredContent.burette.source).toEqual({ kind: "pdb", pdbId: "1CRN" });
    expect(createSelectionContext(null, "document-1", {
      kind: "attachment",
      fileName: "example.pdb",
      nested: { unbounded: "x".repeat(10_000) },
    }).structuredContent.burette.source).toEqual({
      kind: "attachment",
      fileName: "example.pdb",
    });
    expect(createSelectionContext(null, "document-1").structuredContent.burette.activeSelection).toBeNull();

    expect(sanitizeViewerActions([
      { type: "hide_components", kind: "water" },
      { type: "raw_burette_agent", command: "loadMVS" },
      { type: "select_residues", selector: { auth_asym_id: "A" }, mode: "add" },
    ])).toEqual([{ type: "hide_components", kind: "water" }]);

    const ligand = { auth_asym_id: "A", auth_comp_id: "BTN", auth_seq_id: 300 };
    expect(sanitizeViewerActions([
      { type: "select_residues", selector: ligand, granularity: "residue" },
      { type: "focus_selection", selector: ligand },
      { type: "hide_components", kind: "water" },
      { type: "show_components", kind: "polymer" },
    ])).toEqual([
      { type: "hide_components", kind: "water" },
      { type: "show_components", kind: "polymer" },
      { type: "select_residues", selector: ligand, mode: "replace", granularity: "residue" },
      { type: "focus_selection", selector: ligand },
    ]);

    const scene = createSceneContext({
      revision: 2,
      selection: null,
      results: [{ ok: true, command: "hide_components" }],
    }, { kind: "pdb", pdbId: "1CRN" });
    expect(scene.structuredContent.burette.scene.results).toEqual([
      { ok: true, command: "hide_components", error: null },
    ]);
  });

  test("uses a true black MCP widget background in dark mode", () => {
    const html = createViewerWidgetHtml("https://burette.example");
    expect(html).toContain("background: var(--burette-host-background, #000000);");
    expect(html).toContain("html, body, #root, #app { min-height: 0; height: 100%; }");
    expect(html).not.toContain("background: #111315;");
    // Both editors fill the height allocated by the host, not 80% of it.
    for (const widget of [html, createKetcherWidgetHtml("https://burette.example")]) {
      expect(widget).toContain("html { height: 100vh; }");
      expect(widget).not.toContain("height: min(80vh, 760px)");
    }
  });

  test("builds the stable hosted shell entry assets", () => {
    const publicRoot = path.resolve(import.meta.dir, "../public");
    const shellScript = path.join(publicRoot, VIEWER_SHELL_SCRIPT_PATH.slice(1));
    expect(existsSync(shellScript)).toBe(true);
    expect(existsSync(path.join(publicRoot, VIEWER_SHELL_STYLES_PATH.slice(1)))).toBe(true);
    const source = readFileSync(shellScript, "utf8");
    const staticImports = [...source.matchAll(/from"([^"]+)"/gu)]
      .map((match) => match[1]);
    expect(staticImports.some((specifier) => specifier.includes("ketcher"))).toBe(false);
    expect(source).not.toContain("/private/tmp");
    expect(source).not.toContain("/Users/");
    expect(existsSync(path.join(publicRoot, "demo/1htb.pdb"))).toBe(false);
  });

  test("does not resandbox Mol* inside the isolated hosted widget", () => {
    const viewerFrameSource = readFileSync(path.resolve(
      import.meta.dir,
      "../../desktop/src/components/editor-area/viewer-frame.tsx",
    ), "utf8");
    expect(viewerFrameSource).toContain("? undefined");
    expect(viewerFrameSource).toContain("...(sandbox ? { sandbox } : {})");
  });

  test("bootstraps hosted viewer data without executable inline scripts", () => {
    const browserDocumentsSource = readFileSync(path.resolve(
      import.meta.dir,
      "../../desktop/src/lib/browser-dev-documents.ts",
    ), "utf8");
    expect(browserDocumentsSource).toContain('id="burette-runtime-config" type="application/json"');
    expect(browserDocumentsSource).toContain('id="burette-runtime-data" type="application/json"');
    expect(browserDocumentsSource).toContain('id="burette-docking-payloads" type="application/json"');
    expect(browserDocumentsSource).toContain('viewerAsset("viewer-bootstrap.js")');
    expect(browserDocumentsSource).toContain('WEB_ASSETS_BASE.replace(/\\/$/u, "")');
  });

  test("hardens the directly served shell and enables cross-origin assets", async () => {
    const headers = await nextConfig.headers?.();
    const shellDocument = headers?.find((entry) => entry.source === "/viewer-shell/index.html");
    const webDemoDocument = headers?.find((entry) => entry.source === "/web-demo/index.html");
    const shellAssets = headers?.find((entry) => entry.source === "/viewer-shell/:path*");
    expect(shellDocument?.headers).toContainEqual({
      key: "Content-Security-Policy",
      value: expect.stringContaining("frame-ancestors 'none'"),
    });
    expect(shellAssets?.headers).toContainEqual({
      key: "Access-Control-Allow-Origin",
      value: "*",
    });
    expect(webDemoDocument?.headers).toContainEqual({
      key: "Content-Security-Policy",
      value: expect.stringContaining("'unsafe-eval'"),
    });
    expect(webDemoDocument?.headers).toContainEqual({
      key: "Content-Security-Policy",
      value: expect.stringContaining("frame-ancestors 'self' https://burette-landing.vercel.app"),
    });
  });

  test("redirects the service root to the public plugin documentation", () => {
    const response = getPluginRoot();
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(PLUGIN_DOCUMENTATION_URL);
  });
});
