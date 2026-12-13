import { useEffect, useEffectEvent } from "react";
import { annotationCanvas, annotationProjection, annotationViewerFrames } from "../lib/annotation-region";

export type ScenePoint = { clientX: number; clientY: number; projection?: string };

type SceneInput = {
  enabled: boolean;
  documentId?: string;
  through: boolean;
  watchProjection?: string;
  onProjection: (projection: string) => void;
  onStart: (point: ScenePoint) => boolean;
  onMove: (point: ScenePoint) => void;
  onEnd: (point: ScenePoint) => void;
  onCancel: () => void;
  onFrame: (frame: string, menuOpen: boolean) => void;
};

export function useAnnotationViewer(input: SceneInput) {
  const { enabled, documentId, through, watchProjection } = input;
  const latest = useEffectEvent(() => input);
  useEffect(() => {
    if (!enabled) return;
    let frame: HTMLIFrameElement | undefined;
    let detach = () => {};
    const bind = () => {
      detach();
      detach = () => {};
      const viewer = frame;
      const doc = viewer?.contentDocument;
      if (!viewer || !doc?.head) return;
      const sync = () => latest().onProjection(annotationProjection(viewer));
      const resize = watchProjection && window.ResizeObserver ? new window.ResizeObserver(sync) : null;
      resize?.observe(viewer);
      const draw = watchProjection ? annotationCanvas(viewer)?.didDraw?.subscribe(sync) : undefined;
      if (watchProjection) sync();
      const point = (event: PointerEvent) => {
        const bounds = viewer.getBoundingClientRect();
        return { clientX: event.clientX + bounds.left, clientY: event.clientY + bounds.top };
      };
      let pointer: number | undefined;
      const start = (event: PointerEvent) => {
        const target = event.target as Element;
        if (through || pointer != null || event.button !== 0 || !target.matches("canvas") || !latest().onStart(point(event))) return;
        pointer = event.pointerId;
        target.setPointerCapture(pointer);
        event.preventDefault();
        event.stopPropagation();
      };
      const move = (event: PointerEvent) => {
        if (pointer !== event.pointerId) return;
        event.stopPropagation();
        latest().onMove(point(event));
      };
      const end = (event: PointerEvent) => {
        if (pointer !== event.pointerId) return;
        pointer = undefined;
        event.stopPropagation();
        if (event.type === "pointerup") latest().onEnd({ ...point(event), projection: annotationProjection(viewer) });
        else latest().onCancel();
      };
      const style = doc.createElement("style");
      if (!through) style.textContent = ".msp-plugin canvas {cursor:crosshair!important;touch-action:none}";
      doc.head.append(style);
      doc.documentElement.classList.add("buret-annotating");
      const readFrame = () => {
        const slider = doc.querySelector<HTMLInputElement>(".buret-story-trajectory .buret-docking-pose-slider")
          ?? doc.querySelector<HTMLInputElement>(".buret-docking-pose-slider");
        const index = slider?.dataset.globalFrameIndex ?? (slider ? String(Number(slider.value) - 1) : "");
        latest().onFrame(index, !!doc.querySelector(".buret-docking-poses-files-open"));
      };
      const observer = new MutationObserver(changes => {
        if (changes.some(change => change.type === "attributes" || [...change.addedNodes, ...change.removedNodes]
          .some(node => node.nodeType === 1 && (node as Element).matches(".buret-docking-poses, .buret-story-trajectory, .buret-docking-pose-slider")))) readFrame();
      });
      observer.observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-global-frame-index", "aria-valuetext", "aria-expanded"] });
      readFrame();
      doc.addEventListener("pointerdown", start, true);
      doc.addEventListener("pointermove", move, true);
      doc.addEventListener("pointerup", end, true);
      doc.addEventListener("pointercancel", end, true);
      doc.addEventListener("lostpointercapture", end, true);
      detach = () => {
        if (pointer != null) latest().onCancel();
        style.remove();
        doc.documentElement.classList.remove("buret-annotating");
        resize?.disconnect();
        draw?.unsubscribe();
        observer.disconnect();
        doc.removeEventListener("pointerdown", start, true);
        doc.removeEventListener("pointermove", move, true);
        doc.removeEventListener("pointerup", end, true);
        doc.removeEventListener("pointercancel", end, true);
        doc.removeEventListener("lostpointercapture", end, true);
      };
    };
    const connect = () => {
      const next = annotationViewerFrames(documentId)[0];
      if (frame === next) return;
      frame?.removeEventListener("load", bind);
      frame = next;
      frame?.addEventListener("load", bind);
      bind();
    };
    const frames = new MutationObserver(changes => {
      if (!frame?.isConnected || changes.some(change => change.type === "attributes")) connect();
    });
    frames.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-source-preview-role", "data-workspace-visible", "hidden", "inert"] });
    connect();
    return () => { frames.disconnect(); frame?.removeEventListener("load", bind); detach(); };
  }, [enabled, documentId, through, watchProjection]);
}
