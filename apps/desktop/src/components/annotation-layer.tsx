import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { captureAnnotatedView, clearRegionSelection, clickTargetBox, controlAt, deliverAnnotations, describeRegion, type Annotation, type AnnotationImage, type RegionGranularity, type RegionRect, type RegionTarget } from "../lib/annotation-region";
import { useAnnotationStore } from "../stores/annotation-store";
import { ShortcutTooltip } from "./shortcut-tooltip";
import { formatAccelerator } from "../lib/keyboard-shortcuts";
import { Annotate, Camera, Check, Compare, Delete, Eye, EyeOff, FileImage, X } from "./ui/app-icons";
import { useAnnotationViewer, type ScenePoint } from "./annotation-viewer";
import { useStorySource } from "../hooks/use-story-source";
import type { ShellViewState } from "./types";
import "./annotation-layer.css";

const CLICK_BOX = 16;
const MAX_ANNOTATIONS = 20;
const NOTE_LIMIT = `This view has ${MAX_ANNOTATIONS} annotations. Add them to chat or remove one before adding another.`;
const MAX_VIEWS = 64;
const MAX_IMAGES = 8;
const COMPOSER_WIDTH = 320;

type Draft = { key: number; projection?: string; rect: RegionRect; pin: { x: number; y: number }; comment: string; element: boolean; id?: number; target?: RegionTarget | null; pending?: Promise<RegionTarget | null> };
type Phase = { kind: "idle" } | { kind: "done"; message: string } | { kind: "error"; message: string; canAddText?: boolean };

export function shouldCompactAnnotateToggle({
  viewportWidth,
  sidebarLayoutWidth,
  tabCount,
  nativeWorkspaceChrome,
}: {
  viewportWidth: number;
  sidebarLayoutWidth: number;
  tabCount: number;
  nativeWorkspaceChrome: boolean;
}) {
  if (viewportWidth <= 640) return true;
  if (tabCount <= 1) return false;
  const leadingReserve = Math.max(nativeWorkspaceChrome ? 48 : 112, sidebarLayoutWidth + 8);
  const expandedTrailingReserve = 160;
  const topbarInternalReserve = 96;
  const availableForTabs = Math.max(0, viewportWidth - leadingReserve - expandedTrailingReserve - topbarInternalReserve);
  return availableForTabs / tabCount < 180;
}

export function AnnotateToggle({ className, compact = false }: { className?: string; compact?: boolean }) {
  const active = useAnnotationStore((state) => state.active);
  const toggle = useAnnotationStore((state) => state.toggle);
  if (!window.BuretteMcpWorkspace) return null;
  return (
    <ShortcutTooltip label={active ? "Click anywhere to annotate, or click and drag to select a region. Scroll to zoom or hold Space to interact with the view." : "Annotate this page"} shortcut={active ? undefined : formatAccelerator("CmdOrCtrl+.")}>
      <button type="button" className={`annotate-toggle ${className ?? ""}`} data-active={active || undefined} data-compact={compact || undefined} data-annotate-ignore="" aria-pressed={active}
        aria-label="Annotate" onMouseDown={(event) => event.preventDefault()} onClick={toggle}>
        <Annotate size={16} aria-hidden />
        <span>Annotate</span>
      </button>
    </ShortcutTooltip>
  );
}

type LayerProps = {
  documentTitle: string; documentId?: string; storyStep?: number; picksResidues: boolean;
  page?: string; tabs?: ShellViewState["tabs"]; documents?: ShellViewState["documents"]; disabled?: boolean;
};
type Notes = {
  annotations: Annotation[]; draft: Draft | null; snapshot: AnnotationImage | null;
  page?: string; documentId?: string; attaching?: boolean; capturing?: boolean; pending?: Promise<AnnotationImage | null>;
};

const emptyNotes: Notes = { annotations: [], draft: null, snapshot: null };

function pageKey(tab: ShellViewState["tabs"][number]) {
  const location = tab.location;
  return JSON.stringify([tab.id, location.kind, "path" in location ? location.path : location]);
}

type AnnotationWorkspace = Pick<ShellViewState, "tabs" | "activeTab" | "activeTabId" | "documents" | "activeDocument" | "structureStories">;

export function WorkspaceAnnotationLayer({ state }: { state: AnnotationWorkspace }) {
  const source = useStorySource(state.tabs, state.activeTabId, state.documents);
  const tab = source?.tab ?? state.activeTab;
  if (!tab) return null;
  const document = source?.document ?? state.activeDocument;
  return <AnnotationLayer
    page={pageKey(tab)} tabs={state.tabs} documents={state.documents} disabled={tab.location.kind === "launcher"}
    documentId={document?.id}
    documentTitle={document?.title ?? "Burette"}
    storyStep={document ? state.structureStories?.[document.id]?.stepIndex : undefined}
    picksResidues={document?.renderer === "molstar"}
  />;
}

export function AnnotationLayer({ documentTitle, documentId, storyStep, picksResidues, page, tabs, documents, disabled }: LayerProps) {
  const active = useAnnotationStore((state) => state.active && !disabled);
  const setActive = useAnnotationStore((state) => state.setActive);
  const layerRef = useRef<HTMLDivElement>(null);
  const [notes, setNotes] = useState(() => new Map<string, Notes>());
  const [projection, setProjection] = useState("");
  const [frame, setFrame] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [original, setOriginal] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const scene = JSON.stringify([page, documentId, storyStep, picksResidues ? frame : ""]);
  const { annotations, draft, snapshot, capturing, attaching } = notes.get(scene) ?? emptyNotes;
  function updateScene(update: (previous: Notes) => Notes) {
    setNotes(previous => {
      const before = previous.get(scene) ?? emptyNotes;
      const after = update(before);
      if (before === after) return previous;
      const next = new Map(previous);
      if (!after.annotations.length && !after.draft && !after.snapshot && !after.capturing && !after.attaching) next.delete(scene);
      else next.set(scene, { ...after, page, documentId });
      return next;
    });
  }
  function setDraft(value: Draft | null | ((draft: Draft | null) => Draft | null)) {
    updateScene(batch => {
      const draft = typeof value === "function" ? value(batch.draft) : value;
      return draft === batch.draft ? batch : { ...batch, draft };
    });
  }
  useLayoutEffect(() => {
    if (!tabs || !documents) return;
    setNotes(previous => {
      if (!previous.size) return previous;
      const pages = new Set(tabs.map(pageKey));
      const current = new Map(previous);
      for (const [key, batch] of previous) {
        if ((batch.page && !pages.has(batch.page)) ||
            (batch.documentId && !documents.some(item => item.id === batch.documentId))) current.delete(key);
      }
      return current.size === previous.size ? previous : current;
    });
  }, [tabs, documents]);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [barOffset, setBarOffset] = useState({ x: 0, y: 0 });
  const [granularity, setGranularity] = useState<RegionGranularity>("atom");
  const [markersVisible, setMarkersVisible] = useState(true);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);
  const generation = useRef(0);
  const [passthrough, setPassthrough] = useState(false);
  const nextId = useRef(1);
  const draftKey = useRef(0);
  const closeTimer = useRef(0);
  const currentDraft = useRef(draft);
  useLayoutEffect(() => { currentDraft.current = draft; }, [draft]);
  useLayoutEffect(() => { setMenuOpen(false); setFrame(""); }, [page, documentId]);

  useLayoutEffect(() => {
    if (!active) return;
    setDrag(null);
    setPhase({ kind: "idle" });
    setPreviewVisible(false);
    setPassthrough(false);
    setSpaceHeld(false);
    setConfirmDiscard(false);
    setOriginal(false);
    return () => {
      generation.current++;
      window.clearTimeout(closeTimer.current);
      const pending = currentDraft.current;
      if (pending && !pending.comment.trim()) setDraft(previous => previous === pending ? null : previous);
      if (pending?.target) clearRegionSelection([{ ...pending, id: -1, target: pending.target }]);
    };
  }, [scene, active]);

  useAnnotationViewer({
    enabled: active && picksResidues, documentId, through: spaceHeld,
    watchProjection: draft || annotations.length ? scene : undefined,
    onProjection: next => {
      if (next === projection) return;
      if (draft?.projection === next || draft?.projection === projection ||
          annotations.some(mark => mark.projection === projection || mark.projection === next)) setProjection(next);
    },
    onStart: beginDrag, onMove: moveDrag, onEnd: onPointerUp, onCancel: () => setDrag(null), onFrame: (index, open) => {
      setFrame(index);
      setMenuOpen(open);
      if (open) {
        setDrag(null);
        if (draft && !draft.comment.trim() && draft.id == null) cancelDraft();
      }
    },
  });

  useLayoutEffect(() => {
    if (draft?.projection && draft.projection !== projection && draft.target) {
      clearRegionSelection([{ ...draft, id: -1, target: draft.target }]);
    }
  }, [draft, projection]);

  useEffect(() => {
    const layer = layerRef.current;
    if (!active || !passthrough || !layer) return;
    const check = (x: number, y: number) => { if (!controlAt(layer, x, y)) setPassthrough(false); };
    const onMove = (event: PointerEvent) => check(event.clientX, event.clientY);
    document.addEventListener("pointermove", onMove, true);
    const detach = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.viewer-iframe")).map((frame) => {
      let inner: Document | null = null;
      try { inner = frame.contentDocument; } catch { /* cross-origin frames report nothing */ }
      const onFrameMove = (event: PointerEvent) => {
        const rect = frame.getBoundingClientRect();
        check(event.clientX + rect.left, event.clientY + rect.top);
      };
      inner?.addEventListener("pointermove", onFrameMove, true);
      return () => inner?.removeEventListener("pointermove", onFrameMove, true);
    });
    return () => {
      document.removeEventListener("pointermove", onMove, true);
      for (const remove of detach) remove();
    };
  }, [active, passthrough]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest?.("input, textarea, [contenteditable=true]")) return;
      if (event.code === "Space" && !(event.target as HTMLElement)?.closest?.("button, [role=button]")) { event.preventDefault(); setSpaceHeld(true); return; }
      if (event.key !== "Escape" || menuOpen) return;
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (confirmDiscard) setConfirmDiscard(false);
      else if (draft) cancelDraft();
      else if (drag) setDrag(null);
      else setActive(false);
    };
    const onKeyUp = (event: KeyboardEvent) => { if (event.code === "Space") setSpaceHeld(false); };
    const resetSpace = () => { if (!document.hasFocus()) setSpaceHeld(false); };
    const documents = [document];
    for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe.viewer-iframe")) {
      try { if (frame.contentDocument) documents.push(frame.contentDocument); } catch { /* sandboxed document */ }
    }
    for (const doc of documents) { doc.addEventListener("keydown", onKeyDown); doc.addEventListener("keyup", onKeyUp); }
    window.addEventListener("blur", resetSpace);
    return () => {
      for (const doc of documents) { doc.removeEventListener("keydown", onKeyDown); doc.removeEventListener("keyup", onKeyUp); }
      window.removeEventListener("blur", resetSpace);
    };
  }, [active, confirmDiscard, menuOpen, draft, drag, setActive]);

  function cancelDraft() {
    draftKey.current++;
    if (draft?.target && draft.id == null) clearRegionSelection([{ ...draft, id: -1, target: draft.target }]);
    setDraft(null);
  }

  if (!active) return null;
  const bounds = layerRef.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const local = (rect: RegionRect) => ({ left: rect.left - bounds.left, top: rect.top - bounds.top, width: rect.width, height: rect.height });
  const workspace = window.BuretteMcpWorkspace;
  const draftCount = workspace?.annotationDraftCount ?? 0;
  const busy = capturing || attaching || phase.kind === "done";

  async function commitDraft(current: Draft) {
    const comment = current.comment.trim().slice(0, 2000);
    setPhase({ kind: "idle" });
    setPreviewVisible(false);
    if (current.id != null) {
      if (!comment) clearRegionSelection(annotations.filter(item => item.id === current.id));
      const edited = comment ? annotations.map(item => item.id === current.id ? { ...item, comment } : item)
        : annotations.filter(item => item.id !== current.id);
      updateScene(() => ({ annotations: edited, draft: null, snapshot: comment ? snapshot : null }));
      return;
    }
    if (!comment || !layerRef.current) return;
    if (annotations.length >= MAX_ANNOTATIONS) {
      setPhase({ kind: "error", message: NOTE_LIMIT });
      return;
    }
    const annotation = { id: nextId.current++, projection: current.projection, rect: current.rect, pin: current.pin, comment, target: current.target ?? null };
    updateScene(batch => ({ ...batch, draft: null, snapshot: null, capturing: current.target === undefined,
      annotations: [...batch.annotations, annotation] }));
    const target = current.target !== undefined ? current.target : await (current.pending ?? describeRegion(layerRef.current, current.rect, granularity));
    clearRegionSelection([{ ...annotation, target }]);
    if (current.target === undefined) {
      updateScene(batch => batch.annotations.includes(annotation)
        ? { ...batch, capturing: false, annotations: batch.annotations.map(item => item === annotation ? { ...item, target } : item) }
        : batch);
    }
  }

  function roomForNotes() {
    if (notes.has(scene) || notes.size < MAX_VIEWS) return true;
    setPhase({ kind: "error", message: "Attach or discard notes in another view before marking a new one." });
    return false;
  }

  function moveDrag(event: ScenePoint) {
    setDrag(previous => previous && { ...previous, x1: event.clientX, y1: event.clientY });
  }

  function onSurfaceMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (drag) moveDrag(event);
    else if (layerRef.current && controlAt(layerRef.current, event.clientX, event.clientY)) setPassthrough(true);
  }

  function beginDrag(event: ScenePoint) {
    if (confirmDiscard || menuOpen || original || busy || spaceHeld) return false;
    if (!roomForNotes()) return false;
    const adding = draft?.id == null && Boolean(draft?.comment.trim());
    if (draft?.comment.trim()) void commitDraft(draft);
    else if (draft) cancelDraft();
    if (annotations.length + Number(adding) >= MAX_ANNOTATIONS) {
      setPhase({ kind: "error", message: NOTE_LIMIT });
      return false;
    }
    setDrag({ x0: event.clientX, y0: event.clientY, x1: event.clientX, y1: event.clientY });
    return true;
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if (layerRef.current && controlAt(layerRef.current, event.clientX, event.clientY)) {
      setPassthrough(true);
      return;
    }
    if (beginDrag(event)) event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerUp({ clientX: x, clientY: y, projection }: ScenePoint) {
    if (!drag || !layerRef.current) return;
    setDrag(null);
    const width = Math.abs(x - drag.x0), height = Math.abs(y - drag.y0);
    const point = width < 4 && height < 4;
    if (point && controlAt(layerRef.current, x, y)) return;
    const box = point ? clickTargetBox(layerRef.current, x, y) : null;
    const rect = box ?? (point
      ? { left: x - CLICK_BOX / 2, top: y - CLICK_BOX / 2, width: CLICK_BOX, height: CLICK_BOX }
      : { left: Math.min(drag.x0, x), top: Math.min(drag.y0, y), width, height });
    const key = ++draftKey.current;
    const revision = generation.current;
    const pin = point ? { x: rect.left + rect.width, y: rect.top } : { x, y };
    const pending = describeRegion(layerRef.current, rect, granularity, point);
    if (projection) setProjection(projection);
    setDraft({ key, rect, pin, projection, comment: "", element: Boolean(box), pending });
    void pending.then(target => {
      if (revision !== generation.current || key !== draftKey.current) {
        clearRegionSelection([{ id: -1, rect, pin, comment: "", target }]);
        return;
      }
      setDraft(previous => {
        if (previous?.key !== key) return previous;
        const snap = point && target?.box;
        return snap ? { ...previous, target, rect: snap, element: true, pin: { x: snap.left + snap.width, y: snap.top } }
          : { ...previous, target };
      });
    });
  }

  async function addToChat(mode: "with-image" | "text" = "with-image") {
    const revision = generation.current;
    updateScene(batch => ({ ...batch, attaching: true }));
    try {
      const title = [documentTitle, storyStep != null && `Step ${storyStep + 1}`, frame && `Frame ${Number(frame) + 1}`].filter(Boolean).join(" · ");
      const delivery = await deliverAnnotations(title, annotations, snapshot, documentId, mode);
      updateScene(batch => batch.annotations === annotations ? emptyNotes : batch);
      if (revision !== generation.current) return;
      setPreviewVisible(false);
      setPhase({ kind: "done", message: delivery === "attached" ? "Added to chat draft" : "Copied. Paste into your agent chat" });
      closeTimer.current = window.setTimeout(() => setActive(false), 1200);
    } catch (error) {
      updateScene(batch => batch.annotations === annotations ? { ...batch, attaching: false } : batch);
      if (revision === generation.current) setPhase({
        kind: "error", message: error instanceof Error ? error.message : String(error),
        canAddText: mode === "with-image" && error instanceof Error && error.name === "AnnotationImageUploadError",
      });
    }
  }

  async function clearChatDraft() {
    if (!workspace?.clearAnnotationDraft) return;
    const revision = generation.current;
    updateScene(batch => ({ ...batch, attaching: true }));
    try {
      await workspace.clearAnnotationDraft();
      if (revision === generation.current) setPhase({ kind: "idle" });
    } catch (error) {
      if (revision === generation.current) setPhase({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      updateScene(batch => ({ ...batch, attaching: false }));
    }
  }

  function discard() {
    generation.current++;
    setConfirmDiscard(false);
    updateScene(() => emptyNotes);
    clearRegionSelection([...annotations, ...(draft?.target ? [{ ...draft, id: -1, target: draft.target }] : [])]);
    setDrag(null); setPreviewVisible(false);
    setMarkersVisible(true); setPhase({ kind: "idle" });
  }

  async function takeScreenshot() {
    if (!roomForNotes()) return;
    if (!snapshot && [...notes.values()].filter(batch => batch.snapshot || batch.pending).length >= MAX_IMAGES) {
      setPhase({ kind: "error", message: "Attach or discard an attached screenshot before capturing another." });
      return;
    }
    const revision = generation.current;
    const pending = captureAnnotatedView(annotations, documentId);
    updateScene(batch => ({ ...batch, capturing: true, pending }));
    let image: AnnotationImage | null = null;
    try {
      image = await pending;
      if (!image) throw new Error("This view does not support screenshots.");
      if (revision === generation.current) { setPreviewVisible(true); setPhase({ kind: "idle" }); }
    } catch (error) {
      if (revision === generation.current) setPhase({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      updateScene(batch => batch.pending === pending ? { ...batch, snapshot: image ?? batch.snapshot, capturing: false, pending: undefined } : batch);
    }
  }

  function moveBar(x: number, y: number, bar: HTMLElement | null) {
    const area = layerRef.current;
    const maxX = Math.max(0, ((area?.clientWidth ?? 0) - (bar?.clientWidth ?? 0)) / 2 - 8);
    const minY = -Math.max(0, (area?.clientHeight ?? 0) - 68);
    setBarOffset({ x: Math.min(maxX, Math.max(-maxX, x)), y: Math.min(12, Math.max(minY, y)) });
  }

  function startBarDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    const origin = { x: event.clientX - barOffset.x, y: event.clientY - barOffset.y };
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => {
      moveBar(next.clientX - origin.x, next.clientY - origin.y, target.parentElement);
    };
    const end = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", end); target.removeEventListener("pointercancel", end); };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  }

  const dragRect = drag ? local({ left: Math.min(drag.x0, drag.x1), top: Math.min(drag.y0, drag.y1), width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0) }) : null;
  const composerLeft = draft ? (draft.pin.x - bounds.left + 20 + COMPOSER_WIDTH > bounds.width ? draft.pin.x - bounds.left - 20 - COMPOSER_WIDTH : draft.pin.x - bounds.left + 20) : 0;
  const count = annotations.length;
  const detachedDraft = draft?.projection && draft.projection !== projection;
  const detached = annotations.filter(mark => mark.projection && mark.projection !== projection);

  return (
    <div ref={layerRef} className="annotation-layer" data-suspended={menuOpen || original || spaceHeld || undefined} data-capturing={capturing || undefined} data-passthrough={spaceHeld || passthrough || undefined}>
      {!picksResidues && <div className="annotation-surface" data-passthrough={spaceHeld || passthrough || undefined} onPointerDown={onPointerDown} onPointerUp={onPointerUp}
        onPointerCancel={() => setDrag(null)} onPointerMove={onSurfaceMove} />}
      {markersVisible && annotations.map((annotation, index) => draft?.id === annotation.id || detached.includes(annotation) ? null : (
        <div key={annotation.id}>
          <div className="annotation-region" style={local(annotation.rect)} />
          <ShortcutTooltip label={annotation.comment}>
            <button type="button" className="annotation-pin" style={{ left: annotation.pin.x - bounds.left, top: annotation.pin.y - bounds.top }}
              aria-label={`Edit annotation ${index + 1}: ${annotation.comment}`} disabled={busy || Boolean(draft)}
              onClick={() => setDraft({ key: ++draftKey.current, projection: annotation.projection, rect: annotation.rect, pin: annotation.pin, comment: annotation.comment, element: false, id: annotation.id })}>
              {index + 1}
            </button>
          </ShortcutTooltip>
        </div>
      ))}
      {dragRect ? <div className="annotation-region" style={dragRect} /> : null}
      {draft ? <>
        {!detachedDraft && <>
          <div className="annotation-region" data-element={draft.element || undefined} style={local(draft.rect)} />
          <span className="annotation-pin" aria-hidden style={{ left: draft.pin.x - bounds.left, top: draft.pin.y - bounds.top }} />
        </>}
        <form className="annotation-composer" style={detachedDraft ? { left: "50%", bottom: 112, transform: "translateX(-50%)" } : { left: Math.max(8, Math.min(composerLeft, bounds.width - COMPOSER_WIDTH - 8)), top: Math.min(Math.max(8, draft.pin.y - bounds.top - 20), bounds.height - 48) }}
          onSubmit={(event) => { event.preventDefault(); if (!busy) void commitDraft(draft); }}>
          <input autoFocus value={draft.comment} maxLength={2000} placeholder="Describe a change or ask a question" aria-label="Annotation comment"
            onChange={(event) => setDraft({ ...draft, comment: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); cancelDraft(); } }} />
          {draft.id != null && <button type="button" className="annotation-tool" aria-label="Delete annotation" onClick={() => void commitDraft({ ...draft, comment: "" })}>
            <Delete size={16} aria-hidden />
          </button>}
          <button type="submit" className="annotation-submit" aria-label={draft.id == null ? "Add annotation" : "Save annotation"} disabled={busy || !draft.comment.trim()}>
            <Check size={16} aria-hidden />
          </button>
        </form>
      </> : null}
      {snapshot && previewVisible ? <figure className="annotation-screenshot-preview">
        <img src={`data:${snapshot.mimeType};base64,${snapshot.data}`} alt="Screenshot to include with annotations" />
        <figcaption>Screenshot attached</figcaption>
      </figure> : null}
      <div className="annotation-accessories">
        {phase.kind === "error" ? <div className="annotation-error" role="alert">
          {phase.message}
          {phase.canAddText && (
            <button type="button" disabled={busy || Boolean(draft) || !count} onClick={() => void addToChat("text")}>Add text only</button>
          )}
        </div> : null}
        {markersVisible && detached.length > 0 && !draft && <div className="annotation-detached">
          <span>Other views</span>
          {detached.map(annotation => {
            const number = annotations.indexOf(annotation) + 1;
            return <ShortcutTooltip key={annotation.id} label={annotation.comment}>
              <button type="button" className="annotation-tool" aria-label={`Edit annotation ${number}: ${annotation.comment}`} disabled={busy}
                onClick={() => setDraft({ ...annotation, key: ++draftKey.current, element: false })}>{number}</button>
            </ShortcutTooltip>;
          })}
        </div>}
        {draftCount > 0 && phase.kind !== "done" && <button type="button" className="annotation-in-draft" disabled={busy}
          aria-label={`Remove ${draftCount} annotations from chat draft`} onClick={() => void clearChatDraft()}>
          {draftCount} in draft <X size={14} aria-hidden />
        </button>}
        {picksResidues ? <div className="annotation-selection-options" role="radiogroup" aria-label="Select in the structure">
          {(["atom", "residue"] as const).map(value => <button key={value} type="button" role="radio" aria-checked={granularity === value}
            disabled={busy} onClick={() => setGranularity(value)}>{value === "atom" ? "Atoms" : "Residues"}</button>)}
        </div> : null}
      </div>
      <div className="annotation-bar" role="toolbar" aria-label="Annotations" style={{ transform: `translate(calc(-50% + ${barOffset.x}px), ${barOffset.y}px)` }}>
        {confirmDiscard ? <>
          <span className="annotation-bar-label">Discard annotations for this view?</span>
          <button type="button" className="annotation-send" autoFocus onClick={() => setConfirmDiscard(false)}>Cancel</button>
          <button type="button" className="annotation-send" onClick={discard}>Discard</button>
        </> : phase.kind === "done" ? <span className="annotation-bar-label">{phase.message}</span> : <>
          <span className="annotation-grip" role="button" tabIndex={0} aria-label="Move toolbar" title="Drag or use arrow keys to move. Press Home to reset."
            onPointerDown={startBarDrag} onKeyDown={event => {
              if (event.key === "Home") setBarOffset({ x: 0, y: 0 });
              else if (event.key.startsWith("Arrow")) {
                const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
                const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
                moveBar(barOffset.x + dx * 12, barOffset.y + dy * 12, event.currentTarget.parentElement);
              } else return;
              event.preventDefault();
            }} />
          <span className="annotation-bar-label" aria-live="polite" data-error={phase.kind === "error" || undefined}>
            {spaceHeld ? "Paused" : attaching ? "Adding…" : capturing ? "Capturing…" : `Annotating · ${count}`}
          </span>
          <span className="annotation-divider" aria-hidden />
          <ShortcutTooltip label="Take a screenshot" side="top">
            <button type="button" className="annotation-tool" aria-label="Take a screenshot" disabled={busy} onClick={() => void takeScreenshot()}>
              <Camera size={16} aria-hidden />
            </button>
          </ShortcutTooltip>
          <ShortcutTooltip label={markersVisible ? "Hide markers" : "Show markers"} side="top">
            <button type="button" className="annotation-tool" aria-label={markersVisible ? "Hide markers" : "Show markers"} aria-pressed={!markersVisible} disabled={busy} onClick={() => setMarkersVisible(!markersVisible)}>
              {markersVisible ? <Eye size={16} aria-hidden /> : <EyeOff size={16} aria-hidden />}
            </button>
          </ShortcutTooltip>
          <ShortcutTooltip label="Toggle screenshot preview" side="top">
            <button type="button" className="annotation-tool" aria-label="Toggle screenshot preview" aria-pressed={previewVisible} disabled={!snapshot || busy} onClick={() => setPreviewVisible(!previewVisible)}>
              <FileImage size={16} aria-hidden />
            </button>
          </ShortcutTooltip>
          <ShortcutTooltip label="Hold to view original" side="top">
            <button type="button" className="annotation-tool" aria-label="Hold to view original" aria-pressed={original}
              onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); setOriginal(true); }}
              onLostPointerCapture={() => setOriginal(false)} onBlur={() => setOriginal(false)}
              onKeyDown={event => { if (event.key === " " || event.key === "Enter") setOriginal(true); }}
              onKeyUp={() => setOriginal(false)}>
              <Compare size={16} aria-hidden />
            </button>
          </ShortcutTooltip>
          <ShortcutTooltip label="Discard annotations" side="top">
            <button type="button" className="annotation-tool" aria-label="Discard annotations" disabled={busy || (!count && !draft && !snapshot)} onClick={() => count || draft?.comment || snapshot ? setConfirmDiscard(true) : discard()}>
              <Delete size={16} aria-hidden />
            </button>
          </ShortcutTooltip>
          <button type="button" className="annotation-send" disabled={busy || Boolean(draft) || !count} onClick={() => void addToChat()}>
            {workspace?.addAnnotationsToChat ? "Add to chat" : "Copy"}
          </button>
          <ShortcutTooltip label="Close annotations" side="top">
            <button type="button" className="annotation-tool annotation-close" aria-label="Close annotations" disabled={attaching} onClick={() => setActive(false)}>
              <X size={16} aria-hidden />
            </button>
          </ShortcutTooltip>
        </>}
      </div>
    </div>
  );
}
