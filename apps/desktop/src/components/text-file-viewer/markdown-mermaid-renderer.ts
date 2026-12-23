import { renderMermaidSVG } from "beautiful-mermaid";

const SVG_CACHE_LIMIT = 50;
const svgCache = new Map<string, string>();

export interface RenderResult {
  svg: string;
  error?: undefined;
}

export interface RenderError {
  svg?: undefined;
  error: string;
}

const RENDER_OPTIONS = {
  bg: "var(--bg-base)",
  fg: "var(--fg-base)",
  transparent: true,
} as const;

const BLOCKED_SVG_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "foreignobject",
  "animate",
  "animatemotion",
  "animatetransform",
  "set",
  "handler",
  "listener",
  "a",
]);

const URL_PRESENTATION_ATTRS = new Set([
  "fill",
  "stroke",
  "filter",
  "mask",
  "clip-path",
  "marker-start",
  "marker-mid",
  "marker-end",
]);

function sanitizeSvgStyleText(css: string): string {
  return css
    .replace(/@import\b[^;]*(?:;|$)/gi, "")
    .replace(/url\(\s*(['"]?)\s*(?!#)[^)]*\1\s*\)/gi, "none")
    .replace(/expression\s*\(/gi, "disabled(");
}

function isSafeSvgRef(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed === ""
    || trimmed.startsWith("#")
    || /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)
  );
}

function sanitizeSvg(svg: string): string {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return svg
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
      .replace(/<script\b[^>]*\/>/gi, "")
      .replace(/<(?:iframe|object|embed|foreignobject|animate|animatemotion|animatetransform|set|handler|listener|a)\b[^>]*>[\s\S]*?<\/(?:iframe|object|embed|foreignobject|animate|animatemotion|animatetransform|set|handler|listener|a)\s*>/gi, "")
      .replace(/<(?:iframe|object|embed|foreignobject|animate|animatemotion|animatetransform|set|handler|listener|a)\b[^>]*\/>/gi, "")
      .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, css: string) => `<style>${sanitizeSvgStyleText(css)}</style>`)
      .replace(/\s+on[a-z]+\s*=\s*"[^"]*"/gi, "")
      .replace(/\s+on[a-z]+\s*=\s*'[^']*'/gi, "")
      .replace(/\s+on[a-z]+\s*=\s*[^\s>]+/gi, "");
  }
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) {
    throw new Error("Invalid Mermaid SVG output.");
  }
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const tagName = element.tagName.toLowerCase();
    if (BLOCKED_SVG_TAGS.has(tagName)) {
      element.remove();
      continue;
    }
    if (tagName === "style") {
      element.textContent = sanitizeSvgStyleText(element.textContent ?? "");
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on")) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if ((name === "href" || name.endsWith(":href") || name === "src") && !isSafeSvgRef(attribute.value)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "style") {
        element.setAttribute(attribute.name, sanitizeSvgStyleText(attribute.value));
        continue;
      }
      if (URL_PRESENTATION_ATTRS.has(name) && /url\s*\(/i.test(attribute.value)) {
        element.setAttribute(attribute.name, sanitizeSvgStyleText(attribute.value));
      }
    }
  }
  for (const attribute of Array.from(root.attributes)) {
    const name = attribute.name.toLowerCase();
    if (name.startsWith("on")) {
      root.removeAttribute(attribute.name);
      continue;
    }
    if (name === "style") {
      root.setAttribute(attribute.name, sanitizeSvgStyleText(attribute.value));
    }
  }
  return new XMLSerializer().serializeToString(root);
}

function cacheGet(key: string): string | undefined {
  const cached = svgCache.get(key);
  if (cached === undefined) return undefined;
  svgCache.delete(key);
  svgCache.set(key, cached);
  return cached;
}

function cacheSet(key: string, value: string): void {
  if (svgCache.has(key)) svgCache.delete(key);
  svgCache.set(key, value);
  while (svgCache.size > SVG_CACHE_LIMIT) {
    const oldest = svgCache.keys().next().value;
    if (oldest === undefined) break;
    svgCache.delete(oldest);
  }
}

export function renderMermaid(source: string): RenderResult | RenderError {
  const cached = cacheGet(source);
  if (cached !== undefined) return { svg: cached };

  try {
    const svg = sanitizeSvg(renderMermaidSVG(source, RENDER_OPTIONS));
    cacheSet(source, svg);
    return { svg };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export function clearMermaidCache() {
  svgCache.clear();
}
