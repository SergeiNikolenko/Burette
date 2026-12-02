import { readFile } from "node:fs/promises";
import { pluginPath } from "./plugin-root.mjs";

export const LOCAL_VIEWER_RESOURCE_URI = "ui://burette/local-viewer-v1.html";
export const LOCAL_MOLSTAR_JS_URI = "ui://burette/assets/molstar.js";
export const LOCAL_MOLSTAR_CSS_URI = "ui://burette/assets/molstar.css";

export async function readLocalViewerHtml() {
  return readFile(pluginPath("mcp", "assets", "local-viewer.html"), "utf8");
}

