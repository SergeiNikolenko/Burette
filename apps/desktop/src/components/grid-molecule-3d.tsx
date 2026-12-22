import { useEffect, useMemo, useRef, useState } from "react";
import bootstrapUrl from "../preview-grid/molecule-preview-bootstrap.js?url&no-inline";
import { logFrontendError } from "../lib/frontend-error-log";

// Use the same packaged renderer, presets and menu as the main viewport.
const assets = import.meta.glob<string>("../../../../PreviewExtension/Web/{molstar.js,molstar.css,svg-sanitizer.js,viewer.js,viewer-shell.js,viewer-runtime.css,renderer-view-state.js,molstar-preset-preview-controller.js,color-picker.js,viewer-react.js,sequence-panel.js,native-viewer-menus.js,scene-file-actions.js}", { eager: true, query: "?url", import: "default" });
const asset = (name: string) => new URL(assets[`../../../../PreviewExtension/Web/${name}`], window.location.href).href;

export default function GridMolecule3D({ molblock, dataURL, hydrogenDisplay, theme, height, onOpen, format = "mol", label = "Molecule" }: { format?: "mol" | "sdf" | "mmcif"; label?: string; dataURL?: string; molblock: string; hydrogenDisplay: "none" | "all"; theme: string; height: number; onOpen: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [initial, setInitial] = useState(() => ({
    format,
    text: !dataURL && molblock && molblock.length <= 350_000 ? molblock : "",
  }));
  let initialMolblock = initial.text;
  if (initial.format !== format) {
    const nextText = !dataURL && molblock && molblock.length <= 350_000 ? molblock : "";
    setInitial({ format, text: nextText });
    initialMolblock = nextText;
  } else if (!dataURL && !initial.text && molblock && molblock.length <= 350_000) {
    setInitial({ format, text: molblock });
    initialMolblock = molblock;
  }
  const [initialTheme] = useState(theme);
  const [firstHydrogens] = useState(hydrogenDisplay);
  const initialHydrogens = dataURL ? hydrogenDisplay : firstHydrogens;
  const open = useRef(onOpen);
  useEffect(() => { open.current = onOpen; }, [onOpen]);
  const { html, channel } = useMemo(() => {
    const theme = initialTheme;
    if (!initialMolblock && !dataURL) return { html: "<!doctype html><html></html>", channel: "" };
    const channel = crypto.randomUUID();
    const config = { format: format === "mmcif" ? "cif" : format, molstarFormat: format, renderer: "molstar", label, appViewer: true,
      hydrogenDisplay: initialHydrogens, inspectorPreview: true, inspectorChannel: channel, autoFocusStructure: true, theme, canvasBackground: theme === "dark" ? "#111111" : "#ffffff",
      molstarPreset: "automatic", molstarStyle: "illustrative", xyzrenderAvailable: false, sdfGrid: false,
      defaultLayoutState: { left: "hidden", right: "hidden", top: "hidden", bottom: "hidden" } };
    const data = dataURL ? undefined : btoa(Array.from(new TextEncoder().encode(initialMolblock), byte => String.fromCharCode(byte)).join(""));
    const scripts = ["molstar.js", "viewer-shell.js", "renderer-view-state.js", "molstar-preset-preview-controller.js", "color-picker.js", "viewer-react.js", "sequence-panel.js", "native-viewer-menus.js", "scene-file-actions.js", "svg-sanitizer.js", "viewer.js"];
    return { channel, html: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color-scheme:${theme === "dark" ? "dark" : "light"};background:${theme === "dark" ? "#111111" : "#ffffff"}}</style>
      <link rel="stylesheet" data-buret-molstar-stylesheet href="${asset("molstar.css")}"><link rel="stylesheet" href="${asset("viewer-runtime.css")}">
      <style>html,body,#app{margin:0;width:100%;height:100%;overflow:hidden}#status,.msp-toast-container,.msp-highlight-toast-wrapper{display:none!important}
      #buret-toolbar{left:auto!important;right:4px!important;top:4px!important;bottom:auto!important;width:auto!important}
      .buret-toolbar-content>*:not([data-buret-molstar-preset-slot]){display:none!important}
      .msp-viewport-controls,.buret-viewport-corner,.buret-viewport-rail,.buret-generate-3d-control,.buret-grip{display:none!important}
      html{--preview-menu:#ffffff;--preview-border:#e5e5e5;--preview-trigger:#f5f5f5}
      html[data-buret-theme="light"]{color-scheme:light}
      html[data-buret-theme="dark"]{color-scheme:dark;--preview-menu:#202020;--preview-border:#383838;--preview-trigger:#262626}
      .buret-molstar-preset-menu,.buret-tree-menu{background:var(--preview-menu)!important;border:1px solid var(--preview-border)!important;border-radius:8px;box-shadow:0 8px 24px #0003;backdrop-filter:none!important}
      .buret-molstar-preset-menu{max-height:calc(100vh - 44px);font-size:12px}
      .buret-molstar-preset-trigger{background:var(--preview-trigger)!important;border:0!important;border-radius:6px}

      </style></head><body><div id="app" class="buret-inspector-updating"></div><div id="status" class="hidden"></div>
      <script type="application/json" id="burette-inspector-input">${JSON.stringify({ config, data, dataURL }).replaceAll("<", "\\u003c")}</script>
      <script src="${new URL(bootstrapUrl, window.location.href).href}"></script>
      ${scripts.map(name => `<script src="${asset(name)}"></script>`).join("")}
      </body></html>` };
  }, [initialTheme, initialMolblock, initialHydrogens, format, label, dataURL]);
  useEffect(() => {
    const send = () => {
      const target = frame.current?.contentWindow;
      target?.postMessage({ source: "burette-host", body: { type: "setViewerTheme", value: theme, canvasBackground: theme === "dark" ? "graphite" : "white" } }, "*");
      if (!dataURL) target?.postMessage({ source: "burette-inspector-host", channel, molblock, hydrogenDisplay }, "*");
    };
    const ready = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.channel !== channel) return;
      if (event.data?.source === "burette-inspector-ready") send();
      if (event.data?.source === "burette-inspector-error") logFrontendError("inspector-preview", String(event.data.message).slice(0, 1024));
      if (event.data?.source === "burette-inspector-open") open.current();
    };
    window.addEventListener("message", ready);
    const timer = window.setTimeout(send, 60);
    return () => { window.clearTimeout(timer); window.removeEventListener("message", ready); };
  }, [molblock, hydrogenDisplay, html, channel, dataURL, theme]);
  return <iframe ref={frame} className="grid-molecule-3d" title="Molecule 3D preview" style={{ height }} srcDoc={html} sandbox="allow-scripts allow-same-origin allow-downloads" />;
}
