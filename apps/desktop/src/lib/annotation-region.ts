import { writeClipboardText } from "./clipboard";

// Annotate mode: the user marks a screen rectangle, writes a comment, and the
// batch is delivered to the agent. Viewer iframes answer `describe_region`
// (Mol* atoms and residues, xyzrender atoms, grid rows, or text) and select
// what the Mol* region covers; anything outside an iframe is read from the DOM.
// Every field that reaches the agent is bounded here.

export type RegionRect = { left: number; top: number; width: number; height: number };

export type RegionGranularity = "atom" | "residue";

type Residue = { chain: string; sequence: number | null; compId: string };

export type RegionTarget = {
  surface: "molstar" | "xyzrender" | "grid" | "document";
  atomCount?: number;
  atomIdentities?: (Residue & { atomName: string; atomIndex: number })[];
  residues?: Residue[];
  structures?: { label: string; atomCount: number; atoms: string | null }[];
  rowCount?: number;
  sourceIndexes?: number[];
  text?: string;
  // Element box a click snapped to (page pixels); layout only, never sent.
  box?: RegionRect;
};

export type Annotation = { id: number; rect: RegionRect; pin: { x: number; y: number }; comment: string; target: RegionTarget | null; projection?: string };
export type AnnotationImage = { data: string; mimeType: string };

const REGION_TIMEOUT_MS = 8000;
const MAX_TEXT = 1200;
const MAX_ANNOTATION_MESSAGE_BYTES = 256 * 1024;
// Keep DOM ownership local: frame references must never enter agent payloads.
const regionFrames = new WeakMap<RegionTarget, { frame: HTMLIFrameElement; mark: string }>();

function topElementAt(layer: HTMLElement, x: number, y: number) {
  return document.elementsFromPoint(x, y).find((element) => !layer.contains(element)) ?? null;
}

// A click (no drag) on ordinary DOM content annotates the element under the
// pointer, like the browser annotate tool; canvases and viewer frames keep the
// small click square and let the viewer pick. Interactive controls and shell
// chrome stay live and are never selected as annotation targets.
export function clickTargetBox(layer: HTMLElement, x: number, y: number): RegionRect | null {
  const element = topElementAt(layer, x, y);
  if (!element || element instanceof HTMLIFrameElement || element instanceof HTMLCanvasElement || isControl(element)) return null;
  const rect = element.getBoundingClientRect();
  const bounds = layer.getBoundingClientRect();
  if (rect.width * rect.height > bounds.width * bounds.height * 0.4) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

// Menus, toolbars and other controls keep working in annotate mode: only the
// scene and plain content take annotations.
const CONTROL = "button, a[href], input, select, textarea, summary, label, [contenteditable='true'], [role=button], [role=menu], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=listbox], [role=option], [role=tab], [role=slider], [role=checkbox], [role=switch], [role=spinbutton], [role=combobox], [role=toolbar], [role=dialog], .annotate-toggle, .topbar, .chrome-leading-controls, .chrome-trailing-controls, .workspace-file-header, .workspace-group-header, [data-annotate-ignore]";

function isControl(element: Element | null) {
  return Boolean(element && !(element instanceof HTMLCanvasElement) && element.closest(CONTROL));
}

export function controlAt(layer: HTMLElement, x: number, y: number) {
  const element = topElementAt(layer, x, y);
  if (!(element instanceof HTMLIFrameElement)) return isControl(element);
  let inner: Document | null = null;
  try { inner = element.contentDocument; } catch { /* cross-origin frames stay annotatable */ }
  const frameRect = element.getBoundingClientRect();
  return Boolean(inner && isControl(inner.elementFromPoint(x - frameRect.left, y - frameRect.top)));
}

export function annotationViewerFrames(documentId?: string) {
  return Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe.viewer-iframe[data-renderer="molstar"]'))
    .filter(item => (!documentId || item.dataset.documentId === documentId)
      && !item.closest("[hidden], [inert], .page-surface:not([data-workspace-visible])"));
}

type ViewerWindow = Window & {
  BuretteViewer?: { plugin?: { canvas3d?: {
    camera?: { projectionView?: ArrayLike<number> };
    didDraw?: { subscribe(callback: () => void): { unsubscribe(): void } };
  } } };
};

export function annotationCanvas(frame: HTMLIFrameElement) {
  return (frame.contentDocument?.defaultView as ViewerWindow | null)?.BuretteViewer?.plugin?.canvas3d;
}

export function annotationProjection(frame: HTMLIFrameElement) {
  const { left, top, width, height } = frame.getBoundingClientRect();
  const matrix = annotationCanvas(frame)?.camera?.projectionView;
  return [left, top, width, height, ...(matrix ? Array.from(matrix) : [])].join(",");
}

function frameAction<T>(frame: HTMLIFrameElement, action: Record<string, unknown>): Promise<T | null> {
  const target = frame.contentWindow;
  if (!target) return Promise.resolve(null);
  const id = `annotate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve) => {
    const finish = (result: T | null) => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      resolve(result);
    };
    const onMessage = (event: MessageEvent) => {
      const body = event.data?.body;
      if (event.source !== target || event.data?.source !== "burette-agent-viewer" || body?.type !== "agent-action-result" || body.id !== id) return;
      finish(body.result?.ok !== false && body.result?.result ? body.result.result : null);
    };
    const timeout = window.setTimeout(() => finish(null), REGION_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    target.postMessage({ source: "burette-agent-host", body: { type: "agent-action", id, action } }, "*");
  });
}

async function describeFrameRegion(frame: HTMLIFrameElement, rect: RegionRect, granularity: RegionGranularity, point = false): Promise<RegionTarget | null> {
  const frameRect = frame.getBoundingClientRect();
  const mark = crypto.randomUUID();
  const result = await frameAction<RegionTarget>(frame, {
    type: "describe_region", granularity, point, select: true, mark,
    rect: { left: rect.left - frameRect.left, top: rect.top - frameRect.top, width: rect.width, height: rect.height },
  });
  const box = result?.box;
  const target = result && box ? { ...result, box: { ...box, left: box.left + frameRect.left, top: box.top + frameRect.top } } : result;
  if (target) regionFrames.set(target, { frame, mark });
  return target;
}

export function clearRegionSelection(annotations: Annotation[]) {
  for (const { target } of annotations) {
    if (target?.surface !== "molstar") continue;
    const owner = regionFrames.get(target);
    regionFrames.delete(target);
    if (owner?.frame.isConnected) void frameAction(owner.frame, { type: "clear_selection", mark: owner.mark });
  }
}

function annotationView(annotations: Annotation[], documentId?: string) {
  const first = annotations.find((annotation) => annotation.target?.surface === "molstar");
  const frame = annotationViewerFrames(documentId).find((candidate) => {
    const r = candidate.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    if (!first || first.projection && documentId) return true;
    const x = first.rect.left + first.rect.width / 2, y = first.rect.top + first.rect.height / 2;
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  });
  return frame ? { frame, projection: annotationProjection(frame) } : null;
}

export async function captureAnnotatedView(annotations: Annotation[], documentId?: string) {
  return captureView(annotations, annotationView(annotations, documentId));
}

function fromAnotherView(original?: string, current?: string) {
  return original && current && original !== current;
}

async function captureView(annotations: Annotation[], view: ReturnType<typeof annotationView>) {
  if (!view) return null;
  const { frame, projection } = view;
  const frameRect = frame.getBoundingClientRect();
  const marks = annotations.flatMap(({ rect, pin, projection: original }, index) => fromAnotherView(original, projection) ? [] : [{ index: index + 1,
    left: rect.left - frameRect.left, top: rect.top - frameRect.top, width: rect.width, height: rect.height,
    pinX: pin.x - frameRect.left, pinY: pin.y - frameRect.top }]);
  if (annotations.length && !marks.length) return null;
  const shot = await frameAction<{ dataUri: string; mimeType: string }>(frame, { type: "annotation_snapshot", marks });
  if (marks.length && projection !== annotationProjection(frame)) return null;
  return shot?.dataUri ? { data: shot.dataUri.replace(/^data:[^,]*,/, ""), mimeType: shot.mimeType } : null;
}

function documentText(layer: HTMLElement, rect: RegionRect) {
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let text = "";
  for (let node = walker.nextNode(); node && text.length < MAX_TEXT; node = walker.nextNode()) {
    if (!node.nodeValue?.trim() || layer.contains(node)) continue;
    range.selectNodeContents(node);
    if (Array.from(range.getClientRects()).some((r) => r.right >= rect.left && r.left <= right && r.bottom >= rect.top && r.top <= bottom)) {
      text += `${node.nodeValue.trim()} `;
    }
  }
  return text.trim().slice(0, MAX_TEXT);
}

export async function describeRegion(layer: HTMLElement, rect: RegionRect, granularity: RegionGranularity, point = false): Promise<RegionTarget | null> {
  const element = topElementAt(layer, rect.left + rect.width / 2, rect.top + rect.height / 2);
  // Only viewer runtimes answer; sandboxed document frames would just time out.
  if (element instanceof HTMLIFrameElement) return element.matches(".viewer-iframe") ? describeFrameRegion(element, rect, granularity, point) : null;
  if (isControl(element)) return null;
  const text = documentText(layer, rect);
  return text ? { surface: "document", text } : null;
}

function residueList(residues: Residue[]) {
  const labels = [...new Set(residues.map((residue) => `${residue.chain ? `${residue.chain}:` : ""}${residue.compId}${residue.sequence ?? ""}`))];
  return labels.length > 12 ? `${labels.slice(0, 12).join(", ")} and ${labels.length - 12} more` : labels.join(", ");
}

function describeTarget(target: RegionTarget | null) {
  if (!target) return "Region in the viewer; its contents could not be read.";
  switch (target.surface) {
    case "molstar":
      if (!target.atomCount) return "Mol*: empty space, no atom centres in the region.";
      // A handful of atoms (typically a click) is named atom by atom.
      if (target.atomCount <= 8 && target.atomIdentities?.length === target.atomCount) {
        return `Mol*: ${target.atomIdentities.map((atom) => `${residueList([atom])} ${atom.atomName} (atom index ${atom.atomIndex})`).join(", ")}.`;
      }
      return `Mol*: ${target.atomCount} atoms in the region${target.residues?.length ? ` (residues ${residueList(target.residues)})` : ""}.`;
    case "xyzrender":
      return target.structures?.length
        ? `xyzrender: ${target.structures.map((item) => `${item.label} atom${item.atomCount === 1 ? "" : "s"} ${item.atoms} (1-based)`).join("; ")}.`
        : "xyzrender: no atoms in the region.";
    case "grid":
      return `Grid: ${target.rowCount} row${target.rowCount === 1 ? "" : "s"}, source indexes (zero-based) ${target.sourceIndexes?.join(", ")}.`;
    case "document":
      return `Text: "${target.text}"`;
  }
}

export function annotationText(documentTitle: string, annotations: Annotation[], projection?: string) {
  const lines = annotations.map((annotation, index) =>
    `${index + 1}. ${fromAnotherView(annotation.projection, projection) ? "[From another view] " : ""}${annotation.comment}\n   → ${describeTarget(annotation.target)}`);
  return `Burette annotations on ${documentTitle}:\n\n${lines.join("\n")}`;
}

// The batch's composer card: the readable list plus the structured targets.
export function annotationContext(documentTitle: string, annotations: Annotation[], projection?: string) {
  const items = annotations.map(({ comment, target }, index) => {
    const { box: _box, ...rest } = target ?? { surface: "document" as const };
    return { index: index + 1, comment, target: rest };
  });
  const count = annotations.length;
  return {
    content: [{ type: "text" as const, text: annotationText(documentTitle, annotations, projection) }],
    structuredContent: { burette: { annotations: { document: documentTitle, items } } },
    presentation: { composerAttachmentLayout: "card" as const, composerLabel: `Burette · ${count} annotation${count === 1 ? "" : "s"} · ${documentTitle}` },
  };
}

// The Codex native widget posts the batch into the chat as one message; every
// other surface (desktop, browser shell) has no chat, so Send copies it.
export async function deliverAnnotations(documentTitle: string, annotations: Annotation[], snapshot?: AnnotationImage | null, documentId?: string, mode: "with-image" | "text" = "with-image"): Promise<"sent" | "copied"> {
  const workspace = window.BuretteMcpWorkspace;
  if (!workspace?.sendAnnotations) {
    await writeClipboardText(annotationText(documentTitle, annotations));
    return "copied";
  }
  const view = snapshot ? null : annotationView(annotations, documentId);
  const context = annotationContext(documentTitle, annotations, view?.projection);
  const message = { text: context.content[0].text, context };
  if (new TextEncoder().encode(JSON.stringify(message)).byteLength > MAX_ANNOTATION_MESSAGE_BYTES) {
    throw new Error("This batch is too large to send. Your notes are saved. Shorten the comments or remove a large selection and try again.");
  }
  const image = mode === "text" ? null : snapshot ?? await captureView(annotations, view).catch(() => null);
  await workspace.sendAnnotations({ ...message, image });
  return "sent";
}
