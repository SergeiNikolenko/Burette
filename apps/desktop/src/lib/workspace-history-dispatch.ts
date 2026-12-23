import type { ShellActions } from "../components/types";
import { isViewerFrameVisible } from "./viewer-frame-visibility";

type WorkspaceHistoryDirection = "undo" | "redo";

let requestSequence = 0;

function nextRequestId() {
  requestSequence += 1;
  return `workspace-history-command-${requestSequence}`;
}

function focusedViewerFrame() {
  const active = document.activeElement;
  return active instanceof HTMLIFrameElement && active.matches(".viewer-iframe")
    ? active
    : null;
}

function activeViewerFrame() {
  const focused = focusedViewerFrame();
  if (focused && focused.dataset.readOnly !== "true") return focused;
  const visible = Array.from(document.querySelectorAll<HTMLIFrameElement>(".viewer-iframe"))
    .filter(isViewerFrameVisible);
  const editable = (frame: HTMLIFrameElement) => frame.dataset.readOnly !== "true";
  const active = (frame: HTMLIFrameElement) => Boolean(frame.closest('.page-surface[data-active]:not([data-active="false"])'));
  return visible.find((frame) => active(frame) && editable(frame))
    ?? visible.find(editable)
    ?? focused
    ?? visible.find(active)
    ?? visible[0]
    ?? null;
}

export function isKetcherWorkspaceTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest(".ketcher-page") !== null;
}

function requestRuntimeWorkspaceHistory(
  iframe: HTMLIFrameElement | null,
  direction: WorkspaceHistoryDirection,
  timeoutMs: number,
) {
  const target = iframe?.contentWindow;
  if (!target) return Promise.resolve(false);
  const requestId = nextRequestId();
  return new Promise<boolean>((resolve) => {
    let resolved = false;
    const finish = (handled: boolean) => {
      if (resolved) return;
      resolved = true;
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      resolve(handled);
    };
    const timeout = window.setTimeout(() => finish(false), timeoutMs);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== target) return;
      const data = event.data && typeof event.data === "object" ? event.data : null;
      const body = data && "body" in data && data.body && typeof data.body === "object"
        ? data.body as { handled?: unknown; requestId?: unknown; type?: unknown }
        : null;
      if (body?.type !== "workspaceHistoryCommandResult" || body.requestId !== requestId) return;
      finish(body.handled === true);
    };
    window.addEventListener("message", onMessage);
    target.postMessage({
      source: "burette-host",
      body: {
        type: "workspaceHistoryCommand",
        direction,
        requestId,
      },
    }, "*");
  });
}

export function requestFocusedRuntimeWorkspaceHistory(direction: WorkspaceHistoryDirection, timeoutMs = 160) {
  return requestRuntimeWorkspaceHistory(focusedViewerFrame(), direction, timeoutMs);
}

export function requestActiveRuntimeWorkspaceHistory(direction: WorkspaceHistoryDirection, timeoutMs = 160) {
  return requestRuntimeWorkspaceHistory(activeViewerFrame(), direction, timeoutMs);
}

export async function dispatchWorkspaceHistoryCommand(direction: WorkspaceHistoryDirection, actions: ShellActions) {
  if (await requestFocusedRuntimeWorkspaceHistory(direction)) return true;
  return direction === "undo"
    ? actions.undoWorkspaceAction()
    : actions.redoWorkspaceAction();
}
