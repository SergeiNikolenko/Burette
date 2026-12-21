import { activeViewerIframeForDocument } from "./viewer-bridge";
import { isViewerFrameVisible } from "./viewer-frame-visibility";

const links = new WeakMap<HTMLIFrameElement, () => void>();

export function linkPredictionViews(reference: string, comparison: string) {
  const left = activeViewerIframeForDocument(reference);
  const right = activeViewerIframeForDocument(comparison);
  if (!left || !right || left === right) return;
  const pair = [left, right];
  const visible = () => pair.every((frame, i) => frame.isConnected && isViewerFrameVisible(frame)
    && frame.dataset.documentId === (i ? comparison : reference) && frame.contentWindow);
  if (!visible()) return;
  const token = crypto.randomUUID();
  const channel = new MessageChannel();
  const observer = new MutationObserver(() => { if (!visible()) disconnect(); });
  function disconnect() {
    observer.disconnect();
    for (const frame of pair) {
      links.delete(frame);
      frame.removeEventListener("load", disconnect);
      frame.contentWindow?.postMessage({ source: "burette-host", body: { type: "unlinkPredictionView", token } }, "*");
    }
  }
  pair.forEach((frame, i) => {
    links.get(frame)?.();
    links.set(frame, disconnect);
    frame.addEventListener("load", disconnect);
    frame.contentWindow?.postMessage({ source: "burette-host", body: {
      type: "linkPredictionView", documentId: frame.dataset.documentId, token, reference: i === 0,
    } }, "*", [i ? channel.port2 : channel.port1]);
    for (let el: Element | null = frame; el && el !== document.body; el = el.parentElement) {
      observer.observe(el, { childList: true, attributes: true, attributeFilter: ["data-active", "data-pane-shown", "data-document-id", "aria-hidden", "hidden"] });
    }
  });
}
