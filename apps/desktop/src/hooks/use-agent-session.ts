import { useCallback, useEffect, useRef } from "react";
import { useStorySource } from "./use-story-source";
import { withScientificExportWarning, type ScientificExportOwner } from "../lib/agent-scientific-export";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { DockingPoseMode, DockingSceneMode, ViewerDocument } from "../types";
import type { OpenTextFilesResult } from "../types";
import { isTauriRuntime, trackTauriListener } from "../lib/tauri";
import type { DockArea } from "../lib/dock";
import { executeAgentTabAction, type AgentTabActions } from "../lib/agent-tab-actions";
import { agentGridState, recordAgentGridState } from "../lib/agent-grid-state";
import { setAgentRightPanel, setAgentWorkspacePanel } from "../lib/agent-workspace-panel";
import { perfNow, tracePerf } from "../lib/perf-trace";
import { createWorkbenchAgentController, readWorkbenchAgentSource, type WorkbenchAgentController } from "../lib/workbench/agent-controller";
import type { MoleculeTab } from "../stores/molecule-store";
import { createSelectionContext } from "../../../burette-public-plugin/lib/hosted-context";

const AGENT_API_VERSION = "burette-agent-control/v1";
const ACTION_POLL_INTERVAL_MS = window.BuretteMcpWorkspace ? 1000 : 500;
const BROWSER_AGENT_SESSION_DIR = "__browser_agent_shell__";
const MAX_OBSERVED_DOCUMENTS = 128;
const MAX_OBSERVED_TABS = 128;
const MAX_OBSERVED_PANELS = 64;
// Scene captures and large screenshots render offscreen and can outlast the default wait.
// Background and pose-mode changes restyle every molecule of a collection; a
// cold surface pass over ~90 molecules routinely outlasts the 5 s default.
const SLOW_VIEWER_ACTION_TYPES = new Set([
  "capture_scene", "screenshot", "export_image",
  "set_sdf_pose_mode", "set_sdf_pose_index", "set_sdf_context_style", "set_sdf_context_opacity", "set_sdf_context_color",
]);
const isBrowserAgentShell = import.meta.env.VITE_BURETTE_AGENT_SHELL === "1";

type KetcherAgentModule = typeof import("../lib/ketcher-agent");
let ketcherAgentModulePromise: Promise<KetcherAgentModule> | null = null;

function loadKetcherAgentModule() {
  ketcherAgentModulePromise ??= import("../lib/ketcher-agent");
  return ketcherAgentModulePromise;
}

type OpenPaths = (paths: string[]) => void | Promise<void>;
type OpenKetcherTab = () => void | Promise<void>;
type OpenDockingDocument = (
  receptorPath: string,
  ligandPaths: string[],
  options?: { activePose?: number | null; sceneMode?: DockingSceneMode | null; poseMode?: DockingPoseMode | null },
) => void | Promise<ViewerDocument | null>;
type OpenTextDocuments = (
  paths: string[],
  options?: { inActiveTab?: boolean; background?: boolean },
) => Promise<OpenTextFilesResult | null>;

type AgentActionItem = {
  id: string;
  action: Record<string, unknown>;
  status: "queued" | "dispatched" | "completed" | "failed";
  createdAt?: string;
  dispatchedAt?: string;
  completedAt?: string;
  result?: unknown;
};

type AgentActionsFile = {
  apiVersion?: string;
  actions?: AgentActionItem[];
};

type ReadTextFileResult = {
  content: string;
};

type AgentWorkspacePanel = {
  id: string;
  area: DockArea;
  kind: string;
  title: string;
  path: string | null;
  documentId: string;
};

type ViewerAgentState = {
  documentId: string;
  agentReady: boolean;
  viewerReady: boolean;
  lastMessage: string | null;
  lastError: string | null;
  lastAction: AgentSceneAction | null;
  selection: AgentSceneSelection | null;
  story: AgentStoryState | null;
  updatedAt: string;
};

type AgentStoryState = {
  available: boolean;
  title: string | null;
  stepIndex: number | null;
  stepCount: number;
  current: Record<string, unknown> | null;
  steps: Array<Record<string, unknown>>;
  isPlaying: boolean;
};

type AgentSceneAction = {
  ok: boolean | null;
  command: string | null;
  errorCode: string | null;
  completedAt: string;
};

type AgentSceneSelection = {
  selectionId: string | null;
  selector: unknown;
  ligand: unknown;
  counts: unknown;
};

type UseAgentSessionArgs = {
  activeDocument: ViewerDocument | null | undefined;
  activeTabId: string | null | undefined;
  activeTabKind: string | null | undefined;
  openDockingDocument: OpenDockingDocument;
  tabs: MoleculeTab[];
  tabActions: AgentTabActions;
  openKetcherTab: OpenKetcherTab;
  documents: ViewerDocument[];
  openTextDocuments: OpenTextDocuments;
  openPaths: OpenPaths;
  pushErrorStatus: (error: unknown, prefix?: string) => void;
  setDockDocument: (area: DockArea, documentId: string | null) => void;
  /** Unsaved editor text of a document; without it, workbench reads use the saved source. */
  sourceDraftForDocument?: (document: ViewerDocument) => string | null;
};

export function useAgentSession({
  activeDocument: focusedDocument,
  activeTabId,
  activeTabKind,
  openDockingDocument,
  tabs,
  tabActions,
  openKetcherTab,
  documents,
  openTextDocuments,
  openPaths,
  pushErrorStatus,
  setDockDocument,
  sourceDraftForDocument,
}: UseAgentSessionArgs) {
  const storySource = useStorySource(tabs, activeTabId, documents);
  const activeDocument = storySource?.document ?? focusedDocument;
  const sessionDirRef = useRef<string | null>(null);
  const activeDocumentRef = useRef<ViewerDocument | null | undefined>(activeDocument);
  const activeTabIdRef = useRef<string | null | undefined>(activeTabId);
  const activeTabKindRef = useRef<string | null | undefined>(activeTabKind);
  const documentsRef = useRef<ViewerDocument[]>(documents);
  const tabsRef = useRef<MoleculeTab[]>(tabs);
  const tabActionsRef = useRef(tabActions);
  const openPathsRef = useRef(openPaths);
  const openDockingDocumentRef = useRef(openDockingDocument);
  const openKetcherTabRef = useRef(openKetcherTab);
  const openTextDocumentsRef = useRef(openTextDocuments);
  const pushErrorStatusRef = useRef(pushErrorStatus);
  const setDockDocumentRef = useRef(setDockDocument);
  const pollingRef = useRef<Promise<void> | null>(null);
  const pollNowRef = useRef<(() => void) | null>(null);
  const activationRef = useRef(Promise.resolve());
  const pendingViewerActionsRef = useRef(new Map<string, (result: unknown, source?: MessageEventSource | null) => void>());
  const workspacePanelsRef = useRef<AgentWorkspacePanel[]>([]);
  const viewerAgentStatesRef = useRef<Record<string, ViewerAgentState>>({});
  const sourceDraftRef = useRef(sourceDraftForDocument);
  sourceDraftRef.current = sourceDraftForDocument;
  activeDocumentRef.current = activeDocument;
  const workbenchRef = useRef<WorkbenchAgentController | null>(null);
  const draftsVisible = Boolean(sourceDraftForDocument);

  activeTabIdRef.current = activeTabId;
  activeTabKindRef.current = activeTabKind;
  tabsRef.current = tabs;
  tabActionsRef.current = tabActions;

  useEffect(() => {
    activeDocumentRef.current = activeDocument;
    documentsRef.current = documents;
    void writeObserve(sessionDirRef.current, activeDocument, documents, tabs, workspacePanelsRef.current, viewerAgentStatesRef.current, activeTabIdRef.current, activeTabKindRef.current);
  }, [activeDocument, activeTabId, activeTabKind, documents, tabs]);

  // One workbench controller per mounted session. Unmounting, or a page that is
  // going away for good, terminates its workers and refuses later actions.
  useEffect(() => {
    const workbench = createWorkbenchAgentController({
      runtime: window.BuretteMcpWorkspace ? "plugin-widget" : isBrowserAgentShell ? "browser-agent-shell" : "desktop-app",
      documents: () => documentsRef.current,
      activeDocument: () => activeDocumentRef.current,
      readSource: (document) => readWorkbenchAgentSource(document, sourceDraftRef.current),
      draftsVisible,
    });
    workbenchRef.current = workbench;
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) workbench.dispose();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      workbench.dispose();
      if (workbenchRef.current === workbench) workbenchRef.current = null;
    };
  }, [draftsVisible]);

  // Workbench jobs of closed documents are cancelled and their results released.
  useEffect(() => {
    workbenchRef.current?.documentsChanged(new Set(documents.map((document) => document.id)));
  }, [documents]);

  useEffect(() => {
    openPathsRef.current = openPaths;
    openDockingDocumentRef.current = openDockingDocument;
    openKetcherTabRef.current = openKetcherTab;
    openTextDocumentsRef.current = openTextDocuments;
    pushErrorStatusRef.current = pushErrorStatus;
    setDockDocumentRef.current = setDockDocument;
  }, [openDockingDocument, openKetcherTab, openPaths, openTextDocuments, pushErrorStatus, setDockDocument]);

  const activateSession = useCallback((sessionDir: string | null | undefined, prepare?: () => void | Promise<void>) => {
    activationRef.current = activationRef.current.then(async () => {
      const cleanSessionDir = typeof sessionDir === "string" ? sessionDir.trim() : "";
      if (!cleanSessionDir) return;
      const previous = sessionDirRef.current;
      sessionDirRef.current = null;
      try {
        // Finish the previous session's action before replacing its document or transport.
        await pollingRef.current;
        if (isTauriRuntime()) {
          const claimed = await invoke<boolean>("claim_agent_session", { sessionDir: cleanSessionDir });
          if (!claimed) throw new Error("This agent session is already open in another Burette window.");
        }
        await prepare?.();
        sessionDirRef.current = cleanSessionDir;
        await writeObserve(cleanSessionDir, activeDocumentRef.current, documentsRef.current, tabsRef.current, workspacePanelsRef.current, viewerAgentStatesRef.current, activeTabIdRef.current, activeTabKindRef.current);
        pollNowRef.current?.();
      } catch (error) {
        sessionDirRef.current = previous;
        pushErrorStatusRef.current(error, "Cannot attach agent session");
      }
    });
    return activationRef.current;
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let cancelled = false;
    const drainSession = () => invoke<string | null>("startup_agent_session")
      .then((sessionDir) => {
        if (!cancelled) void activateSession(sessionDir);
      })
      .catch((error) => pushErrorStatusRef.current(error, "Agent session startup failed"));

    const cleanup = trackTauriListener(listen("agent-session", () => {
      void drainSession();
    }).then((unlisten) => {
      void drainSession();
      return unlisten;
    }), "agent-session");

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [activateSession]);

  useEffect(() => {
    if (!isBrowserAgentShell) return undefined;
    activateSession(BROWSER_AGENT_SESSION_DIR);
    return undefined;
  }, [activateSession]);

  useEffect(() => {
    if (!isTauriRuntime() && !isBrowserAgentShell) return undefined;
    const handler = (event: MessageEvent) => {
      if (event.data?.source === "burette-agent-viewer") {
        const body = event.data.body;
        if (!body || body.type !== "agent-action-result" || typeof body.id !== "string") return;
        const activeDocumentId = activeDocumentRef.current?.id;
        if (activeDocumentId) {
          viewerAgentStatesRef.current[activeDocumentId] = viewerAgentStateWithActionResult(
            activeDocumentId,
            viewerAgentStatesRef.current[activeDocumentId],
            body.result,
          );
          void writeObserve(
            sessionDirRef.current,
            activeDocumentRef.current,
            documentsRef.current,
            tabsRef.current,
            workspacePanelsRef.current,
            viewerAgentStatesRef.current,
            activeTabIdRef.current,
            activeTabKindRef.current,
          );
        }
        const resolve = pendingViewerActionsRef.current.get(body.id);
        if (!resolve) return;
        pendingViewerActionsRef.current.delete(body.id);
        resolve(body.result, event.source);
        return;
      }
      if (
        (event.data?.source === "burette-grid" || event.data?.source === "burette-viewer")
        && event.data.body?.type === "gridAgentState"
      ) {
        if (!recordAgentGridState(event.data.body)) return;
        void writeObserve(
          sessionDirRef.current,
          activeDocumentRef.current,
          documentsRef.current,
          tabsRef.current,
          workspacePanelsRef.current,
          viewerAgentStatesRef.current,
          activeTabIdRef.current,
          activeTabKindRef.current,
        );
        return;
      }
      if (event.data?.source !== "burette-viewer" && !(window.BuretteMcpWorkspace && event.data?.source === "burette-grid")) return;
      const body = event.data.body;
      if (!body || typeof body.documentId !== "string") return;
      const nextState = viewerAgentStateFromMessage(body, viewerAgentStatesRef.current[body.documentId]);
      if (!nextState) return;
      viewerAgentStatesRef.current[body.documentId] = nextState;
      void writeObserve(
        sessionDirRef.current,
        activeDocumentRef.current,
        documentsRef.current,
        tabsRef.current,
        workspacePanelsRef.current,
        viewerAgentStatesRef.current,
        activeTabIdRef.current,
        activeTabKindRef.current,
      );
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  const hasKetcherTab = activeTabKind === "ketcher" || tabs.some((tab) => tab.location.kind === "ketcher");

  useEffect(() => {
    if ((!isTauriRuntime() && !isBrowserAgentShell) || !hasKetcherTab) return undefined;
    let disposed = false;
    let unsubscribe: () => void = () => undefined;
    const seenReadySurfaces = new Set<string>();
    void loadKetcherAgentModule().then((module) => {
      if (disposed) return;
      const notify = () => {
        const activeController = module.getKetcherAgentController(activeTabIdRef.current);
        const snapshot = activeController?.snapshot();
        const newlyReady = Boolean(snapshot?.phase === "ready" && !seenReadySurfaces.has(snapshot.surfaceId));
        if (newlyReady && snapshot) seenReadySurfaces.add(snapshot.surfaceId);
        void writeObserve(
          sessionDirRef.current,
          activeDocumentRef.current,
          documentsRef.current,
          tabsRef.current,
          workspacePanelsRef.current,
          viewerAgentStatesRef.current,
          activeTabIdRef.current,
          activeTabKindRef.current,
        ).then(() => {
          if (newlyReady) pollNowRef.current?.();
        });
      };
      unsubscribe = module.subscribeKetcherAgentRegistry(notify);
      notify();
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [hasKetcherTab]);

  useEffect(() => {
    if (!isTauriRuntime() && !isBrowserAgentShell) return undefined;
    let busy = false;
    const pollNow = () => {
      const sessionDir = sessionDirRef.current;
      if (!sessionDir || busy) return;
      busy = true;
      pollingRef.current = pollAgentActions(
        sessionDir,
        openPathsRef.current,
        openDockingDocumentRef.current,
        openKetcherTabRef.current,
        openTextDocumentsRef.current,
        setDockDocumentRef.current,
        pendingViewerActionsRef.current,
        workspacePanelsRef.current,
        activeDocumentRef.current,
        documentsRef.current,
        tabsRef.current,
        tabActionsRef.current,
        viewerAgentStatesRef.current,
        activeTabIdRef.current,
        activeTabKindRef.current,
        workbenchRef.current,
        { current: () => activeDocumentRef.current, draft: document => sourceDraftRef.current?.(document) ?? null },
      )
        .then((processed) => processed ? writeObserve(
          sessionDirRef.current, activeDocumentRef.current, documentsRef.current,
          tabsRef.current, workspacePanelsRef.current, viewerAgentStatesRef.current,
          activeTabIdRef.current, activeTabKindRef.current,
        ) : undefined)
        .catch((error) => pushErrorStatusRef.current(error, "Agent action failed"))
        .finally(() => {
          busy = false;
          pollingRef.current = null;
        });
    };
    pollNowRef.current = pollNow;
    const timer = window.setInterval(pollNow, ACTION_POLL_INTERVAL_MS);
    const browserActionEvents = isBrowserAgentShell && !window.BuretteMcpWorkspace
      ? new EventSource("/__burette/agent-session/events")
      : null;
    browserActionEvents?.addEventListener("actions", pollNow);
    pollNow();
    return () => {
      pollNowRef.current = null;
      window.clearInterval(timer);
      browserActionEvents?.close();
    };
  }, []);
  return activateSession;
}

let observeWriteRevision = 0;
let observeWriteQueue = Promise.resolve();

async function writeObserve(
  sessionDir: string | null,
  activeDocument: ViewerDocument | null | undefined,
  documents: ViewerDocument[],
  tabs: MoleculeTab[],
  workspacePanels: AgentWorkspacePanel[],
  viewerAgentStates: Record<string, ViewerAgentState>,
  activeTabId: string | null | undefined,
  activeTabKind: string | null | undefined,
) {
  if (!sessionDir || (!isTauriRuntime() && !isBrowserAgentSessionDir(sessionDir))) return;
  const revision = ++observeWriteRevision;
  const activeAgentState = activeDocument ? viewerAgentStates[activeDocument.id] : undefined;
  const activeMolstar = !!activeDocument && activeDocument.renderer === "molstar";
  const ketcherAgent = activeTabKind === "ketcher" ? await loadKetcherAgentModule() : null;
  const activeKetcher = ketcherAgent?.getKetcherAgentController(activeTabId) ?? null;
  const ketcherSnapshot = activeKetcher?.snapshot() ?? null;
  const activeReady = activeDocument
    ? activeMolstar || (window.BuretteMcpWorkspace && activeDocument.renderer === "grid2d")
      ? !!(activeAgentState?.viewerReady || activeAgentState?.agentReady)
      : true
    : false;
  const observe = {
    apiVersion: AGENT_API_VERSION,
    mode: isBrowserAgentSessionDir(sessionDir) ? "browser-agent-shell" : "desktop-app",
    transport: isBrowserAgentSessionDir(sessionDir) ? "browser-agent-http-session" : "file-session-token",
    reportedAt: new Date().toISOString(),
    activeDocument: activeDocument
      ? {
          title: activeDocument.title,
          path: activeDocument.path,
          renderer: activeDocument.renderer,
          byteCount: activeDocument.byteCount,
          ready: activeReady,
        }
      : {
          ready: false,
          note: activeKetcher ? "The active surface is the molecular editor." : "No active document is open in the desktop app.",
        },
    documents: documents.slice(0, MAX_OBSERVED_DOCUMENTS).map((document) => ({
      id: document.id,
      title: boundedSessionString(document.title, 512),
      path: boundedSessionString(document.path, 4096),
      renderer: document.renderer,
      byteCount: document.byteCount,
    })),
    tabs: tabs.slice(0, MAX_OBSERVED_TABS).map((tab, index) => observedTab(tab, index, activeTabId, documents)),
    activeTabId: activeTabId ?? null,
    activeSurface: activeKetcher
      ? {
          kind: "ketcher",
          tabId: activeTabId ?? null,
          surfaceId: ketcherSnapshot?.surfaceId ?? null,
          phase: ketcherSnapshot?.phase ?? "loading",
          ready: ketcherSnapshot?.phase === "ready",
        }
      : activeDocument
        ? { kind: "viewer", documentId: activeDocument.id, renderer: activeDocument.renderer }
        : null,
    chemicalEditor: ketcherSnapshot,
    viewerAgent: {
      apiVersion: "burette-agent/v1",
      available: activeMolstar && !!activeAgentState?.agentReady,
      documentId: activeDocument?.id ?? null,
      ready: activeMolstar && !!activeAgentState?.agentReady,
      viewerReady: activeMolstar && !!activeAgentState?.viewerReady,
      lastMessage: activeAgentState?.lastMessage ?? null,
      lastError: activeAgentState?.lastError ?? null,
      updatedAt: activeAgentState?.updatedAt ?? null,
      note: activeMolstar
        ? "Actions are relayed to the active Mol* viewer iframe after the viewer reports BuretteAgent readiness."
        : "Agent actions require an active Mol* viewer document.",
    },
    scene: {
      known: activeMolstar && !!activeAgentState?.agentReady,
      selection: activeAgentState?.selection ?? null,
      lastAction: activeAgentState?.lastAction ?? null,
    },
    story: activeAgentState?.story ?? null,
    grid: activeDocument?.renderer === "grid2d" ? agentGridState(activeDocument.id) : null,
    panels: ["viewer", ...workspacePanels.slice(-MAX_OBSERVED_PANELS).map((panel) => panel.id)],
    workspacePanels: workspacePanels.slice(-MAX_OBSERVED_PANELS),
    bounds: {
      documents: { total: documents.length, returned: Math.min(documents.length, MAX_OBSERVED_DOCUMENTS), truncated: documents.length > MAX_OBSERVED_DOCUMENTS },
      tabs: { total: tabs.length, returned: Math.min(tabs.length, MAX_OBSERVED_TABS), truncated: tabs.length > MAX_OBSERVED_TABS },
      workspacePanels: { total: workspacePanels.length, returned: Math.min(workspacePanels.length, MAX_OBSERVED_PANELS), truncated: workspacePanels.length > MAX_OBSERVED_PANELS },
    },
    errors: [],
  };
  const write = observeWriteQueue.then(async () => {
    if (revision !== observeWriteRevision) return;
    await writeJson(joinSessionPath(sessionDir, "observe.json"), observe);
  });
  observeWriteQueue = write.catch(() => {});
  await write;
}

function observedTab(
  tab: MoleculeTab,
  index: number,
  activeTabId: string | null | undefined,
  documents: ViewerDocument[],
) {
  const documentId = tab.location.kind === "file" ? tab.location.documentId : null;
  const document = documentId ? documents.find(item => item.id === documentId) ?? null : null;
  const kind = tab.location.kind;
  const title = document?.title ?? ({
    launcher: "New tab",
    ketcher: "Molecular editor",
    settings: "Settings",
    "fep-setup": "FEP setup",
    "fep-network": "FEP network",
    "pose-review": "Pose review",
    "text-file": "Text file",
  } as Record<string, string>)[kind] ?? kind;
  return {
    id: tab.id,
    index,
    kind,
    title,
    path: document?.path ?? ("path" in tab.location && typeof tab.location.path === "string" ? tab.location.path : null),
    active: tab.id === activeTabId,
  };
}

async function pollAgentActions(
  sessionDir: string,
  openPaths: OpenPaths,
  openDockingDocument: OpenDockingDocument,
  openKetcherTab: OpenKetcherTab,
  openTextDocuments: OpenTextDocuments,
  setDockDocument: (area: DockArea, documentId: string | null) => void,
  pendingViewerActions: Map<string, (result: unknown, source?: MessageEventSource | null) => void>,
  workspacePanels: AgentWorkspacePanel[],
  activeDocument: ViewerDocument | null | undefined,
  documents: ViewerDocument[],
  tabs: MoleculeTab[],
  tabActions: AgentTabActions,
  viewerAgentStates: Record<string, ViewerAgentState>,
  activeTabId: string | null | undefined,
  activeTabKind: string | null | undefined,
  workbench: WorkbenchAgentController | null,
  exportOwner: ScientificExportOwner,
) {
  const actionsPath = joinSessionPath(sessionDir, "actions.json");
  const actionsFile = await readJson<AgentActionsFile>(actionsPath, { apiVersion: AGENT_API_VERSION, actions: [] });
  const actions = Array.isArray(actionsFile.actions) ? actionsFile.actions : [];
  const nextAction = actions.find((item) => item.status === "queued");
  if (!nextAction) return;
  nextAction.status = "dispatched";
  nextAction.dispatchedAt = new Date().toISOString();
  await writeJson(actionsPath, { apiVersion: AGENT_API_VERSION, actions });
  const startedAt = perfNow();
  const result = await executeDesktopAgentAction(
    nextAction,
    openPaths,
    openDockingDocument,
    openKetcherTab,
    openTextDocuments,
    setDockDocument,
    pendingViewerActions,
    workspacePanels,
    activeDocument,
    viewerAgentStates,
    activeTabId,
    activeTabKind,
    tabs,
    tabActions,
    workbench,
    exportOwner,
  );
  tracePerf("agent:action", {
    at: startedAt,
    ms: perfNow() - startedAt,
    detail: { id: nextAction.id, type: String(nextAction.action?.type || ""), failed: isFailedResult(result) },
  });
  nextAction.completedAt = new Date().toISOString();
  nextAction.result = result;
  nextAction.status = isFailedResult(result) ? "failed" : "completed";
  await writeJson(actionsPath, { apiVersion: AGENT_API_VERSION, actions });
  await writeObserve(sessionDir, activeDocument, documents, tabs, workspacePanels, viewerAgentStates, activeTabId, activeTabKind);
  return true;
}

async function executeDesktopAgentAction(
  item: AgentActionItem,
  openPaths: OpenPaths,
  openDockingDocument: OpenDockingDocument,
  openKetcherTab: OpenKetcherTab,
  openTextDocuments: OpenTextDocuments,
  setDockDocument: (area: DockArea, documentId: string | null) => void,
  pendingViewerActions: Map<string, (result: unknown, source?: MessageEventSource | null) => void>,
  workspacePanels: AgentWorkspacePanel[],
  activeDocument: ViewerDocument | null | undefined,
  viewerAgentStates: Record<string, ViewerAgentState>,
  activeTabId: string | null | undefined,
  activeTabKind: string | null | undefined,
  tabs: MoleculeTab[],
  tabActions: AgentTabActions,
  workbench: WorkbenchAgentController | null,
  exportOwner: ScientificExportOwner,
) {
  const type = String(item.action?.type || "");
  if (type === 'set_workspace_panel') return setAgentWorkspacePanel(item.action, activeTabId, tabs);
  if (type === "open_ketcher") {
    await openKetcherTab();
    return { ok: true, command: type, result: { opened: true } };
  }
  if (type === "control_ketcher") {
    if (activeTabKind !== "ketcher") {
      return agentFailure(type, "STALE_TARGET", "Molecular editor actions require the observed active molecular editor tab.");
    }
    const ketcherAgent = await loadKetcherAgentModule();
    const controller = ketcherAgent.getKetcherAgentController(activeTabId);
    if (!controller) return agentFailure(type, "STALE_TARGET", "The observed molecular editor surface is no longer mounted.");
    if (item.action.surfaceId !== controller.surfaceId) {
      return agentFailure(type, "STALE_TARGET", "The requested molecular editor surface is not the active observed tab.");
    }
    return controller.execute(item.action);
  }
  if (type === "open_files") {
    const paths = Array.isArray(item.action.paths) ? item.action.paths.filter((path): path is string => typeof path === "string" && path.trim().length > 0) : [];
    if (paths.length === 0) {
      return agentFailure(type, "INVALID_ARGS", "open_files requires a non-empty paths array.");
    }
    await openPaths(paths);
    return { ok: true, command: "open_files", result: { pathCount: paths.length } };
  }
  if (type === "open_docking_view") {
    const receptorPath = typeof item.action.receptorPath === "string" ? item.action.receptorPath.trim() : "";
    const ligandPaths = Array.isArray(item.action.ligandPaths)
      ? item.action.ligandPaths.filter((path): path is string => typeof path === "string" && path.trim().length > 0)
      : [];
    if (!receptorPath || ligandPaths.length === 0) {
      return agentFailure(type, "INVALID_ARGS", "open_docking_view requires a receptorPath and at least one ligand path.");
    }
    const activePose = item.action.activePose;
    if (activePose !== undefined && (!Number.isInteger(activePose) || Number(activePose) < 0)) {
      return agentFailure(type, "INVALID_ARGS", "open_docking_view activePose must be a non-negative integer.");
    }
    const sceneMode = item.action.sceneMode;
    if (sceneMode !== undefined && sceneMode !== "structureAll" && sceneMode !== "structurePoses") {
      return agentFailure(type, "INVALID_ARGS", "open_docking_view sceneMode must be structureAll or structurePoses.");
    }
    const poseMode = item.action.poseMode;
    if (poseMode !== undefined && poseMode !== "single" && poseMode !== "all") {
      return agentFailure(type, "INVALID_ARGS", "open_docking_view poseMode must be single or all.");
    }
    const document = await openDockingDocument(receptorPath, ligandPaths, {
      activePose: activePose === undefined ? null : Number(activePose),
      sceneMode: sceneMode === undefined ? null : sceneMode,
      poseMode: poseMode === undefined ? null : poseMode,
    });
    if (!document) {
      return agentFailure(type, "OPEN_FAILED", "The docking or trajectory view could not be opened.");
    }
    return {
      ok: true,
      command: type,
      result: {
        documentId: document.id,
        path: document.path,
        title: document.title,
        ligandCount: ligandPaths.length,
      },
    };
  }
  if (type === "manage_tabs") {
    return executeAgentTabAction(item.action as AgentActionItem["action"] & { type: "manage_tabs" }, tabs, activeTabId, tabActions, openPaths);
  }
  if (type === "render_panel") {
    return renderPanel(item.action, openTextDocuments, setDockDocument, workspacePanels);
  }
  // Workbench reads and jobs run in the shell; they never reach the Mol* viewer.
  if (type === "workbench") {
    return workbench?.execute(item.action) ?? agentFailure(type, "WORKBENCH_CLOSED", "The workspace closed; workbench actions are not accepted.");
  }
  return withScientificExportWarning(item.action, activeDocument, exportOwner, frame =>
    postActionToActiveViewer(item, pendingViewerActions, activeDocument, viewerAgentStates, frame));
}

async function renderPanel(
  action: Record<string, unknown>,
  openTextDocuments: OpenTextDocuments,
  setDockDocument: (area: DockArea, documentId: string | null) => void,
  workspacePanels: AgentWorkspacePanel[],
) {
  const kind = String(action.kind || "").trim();
  if (!["markdown", "table", "chart"].includes(kind)) {
    return agentFailure("render_panel", "INVALID_ARGS", "render_panel kind must be markdown, table, or chart.");
  }
  const file = typeof action.file === "string" ? action.file.trim() : "";
  if (!file) {
    return agentFailure("render_panel", "INVALID_ARGS", "render_panel requires a file path.");
  }
  const result = await openTextDocuments([file], { background: true });
  const document = result?.documents[0] ?? null;
  if (!document) {
    return agentFailure(
      "render_panel",
      "OPEN_FAILED",
      `Panel file could not be opened as a text document: ${file}. Check that it exists and is inside the workspace's allowed roots.`,
    );
  }
  const area: DockArea = action.area === "bottom" ? "bottom" : "right";
  if (area === "right") setAgentRightPanel(true, document.id);
  else setDockDocument(area, document.id);
  const panel = {
    id: `agent-panel:${area}:${kind}:${document.title}`,
    area,
    kind,
    title: document.title,
    path: document.path,
    documentId: document.id,
  };
  const existing = workspacePanels.findIndex((item) => item.area === area);
  if (existing === -1) workspacePanels.push(panel);
  else workspacePanels[existing] = panel;
  return {
    ok: true,
    command: "render_panel",
    result: {
      kind,
      area,
      documentId: document.id,
      title: document.title,
      path: document.path,
    },
  };
}

async function postActionToActiveViewer(
  item: AgentActionItem,
  pendingViewerActions: Map<string, (result: unknown, source?: MessageEventSource | null) => void>,
  activeDocument: ViewerDocument | null | undefined,
  viewerAgentStates: Record<string, ViewerAgentState>,
  exportFrame?: HTMLIFrameElement,
) {
  if (!activeDocument || activeDocument.renderer !== "molstar") {
    return agentFailure(String(item.action?.type || ""), "NO_VIEWER", "No active Mol* viewer document is available.");
  }
  const agentState = viewerAgentStates[activeDocument.id];
  if (!agentState?.agentReady) {
    return agentFailure(String(item.action?.type || ""), "NO_VIEWER", "The active Mol* viewer has not reported BuretteAgent readiness yet.");
  }
  const iframe = exportFrame ?? (activeDocument.id
    ? Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.viewer-iframe[data-document-id]")).find(
        (item) => item.dataset.documentId === activeDocument.id,
      )
    : null);
  if (!iframe?.contentWindow) {
    return agentFailure(String(item.action?.type || ""), "NO_VIEWER", "No active viewer iframe is available.");
  }
  const result = await new Promise<unknown>((resolve) => {
    const timeout = window.setTimeout(() => {
      pendingViewerActions.delete(item.id);
      resolve(agentFailure(String(item.action?.type || ""), "ACTION_TIMEOUT", "The active viewer did not report an action result."));
    }, SLOW_VIEWER_ACTION_TYPES.has(String(item.action?.type || "")) ? 30000 : 5000);
    pendingViewerActions.set(item.id, (value, source) => {
      window.clearTimeout(timeout);
      resolve(exportFrame && source !== exportFrame.contentWindow
        ? agentFailure(String(item.action?.type || ""), "STALE_TARGET", "The export response came from a different viewer.") : value);
    });
    iframe.contentWindow?.postMessage({
      source: "burette-agent-host",
      body: {
        type: "agent-action",
        id: item.id,
        action: item.action,
      },
    }, "*");
  });
  return result;
}

function viewerAgentStateFromMessage(body: { type?: unknown; message?: unknown; documentId?: unknown; selection?: unknown }, previous?: ViewerAgentState) {
  const documentId = typeof body.documentId === "string" ? body.documentId : "";
  if (!documentId) return null;
  const type = String(body.type || "");
  const message = typeof body.message === "string" ? body.message : null;
  const next: ViewerAgentState = {
    documentId,
    agentReady: previous?.agentReady ?? false,
    viewerReady: previous?.viewerReady ?? false,
    lastMessage: previous?.lastMessage ?? null,
    lastError: previous?.lastError ?? null,
    lastAction: previous?.lastAction ?? null,
    selection: previous?.selection ?? null,
    story: previous?.story ?? null,
    updatedAt: new Date().toISOString(),
  };
  if (type === "selectionChanged") {
    const selection = createSelectionContext(body.selection, documentId).structuredContent.burette.activeSelection;
    next.selection = selection ? {
      selectionId: null,
      selector: null,
      ligand: null,
      counts: selection,
    } : null;
    return next;
  }
  if (type === "mvsStoryChanged") {
    const story = storyStateFromViewerEvent(body as Record<string, unknown>);
    if (!story) return null;
    next.story = story;
    next.lastMessage = story.current && typeof story.current.title === "string"
      ? `Story step: ${story.current.title}`
      : "MolViewSpec Story updated";
    return next;
  }
  if (type === "agentReady") {
    next.agentReady = true;
    next.viewerReady = true;
    next.lastMessage = message || "Burette agent ready";
    next.lastError = null;
    return next;
  }
  if (type === "ready" || (type === "status" && message?.startsWith("[web] Rendered "))) {
    next.viewerReady = true;
    next.lastMessage = message || "Viewer ready";
    return next;
  }
  if (type === "error") {
    next.lastError = message || "Viewer reported an error.";
    next.lastMessage = message || next.lastMessage;
    return next;
  }
  return null;
}

function storyStateFromViewerEvent(body: Record<string, unknown>): AgentStoryState | null {
  const steps = Array.isArray(body.steps)
    ? body.steps.filter((step): step is Record<string, unknown> => typeof step === "object" && step !== null).slice(0, 256)
    : [];
  const stepCount = Number.isInteger(body.stepCount) ? Math.max(0, Math.min(256, Number(body.stepCount))) : steps.length;
  const stepIndex = Number.isInteger(body.stepIndex) ? Number(body.stepIndex) : null;
  if (stepCount === 0 || stepIndex === null || stepIndex < 0 || stepIndex >= stepCount) return null;
  const current = typeof body.current === "object" && body.current !== null
    ? boundedStoryStep(body.current as Record<string, unknown>)
    : null;
  return {
    available: true,
    title: typeof body.title === "string" ? body.title.slice(0, 512) : null,
    stepIndex,
    stepCount,
    current,
    steps: steps.map(boundedStoryStep),
    isPlaying: body.isPlaying === true,
  };
}

function boundedStoryStep(step: Record<string, unknown>) {
  return {
    id: typeof step.id === "string" ? step.id.slice(0, 256) : null,
    key: typeof step.key === "string" ? step.key.slice(0, 256) : null,
    title: typeof step.title === "string" ? step.title.slice(0, 512) : null,
    description: typeof step.description === "string" ? step.description.slice(0, 8_000) : "",
    descriptionFormat: step.descriptionFormat === "plaintext" ? "plaintext" : "markdown",
  };
}

function viewerAgentStateWithActionResult(
  documentId: string,
  previous: ViewerAgentState | undefined,
  result: unknown,
): ViewerAgentState {
  const object = typeof result === "object" && result !== null ? result as Record<string, unknown> : {};
  const ok = typeof object.ok === "boolean" ? object.ok : null;
  const command = typeof object.command === "string" ? object.command : null;
  const error = typeof object.error === "object" && object.error !== null ? object.error as Record<string, unknown> : null;
  const next: ViewerAgentState = {
    documentId,
    agentReady: previous?.agentReady ?? true,
    viewerReady: previous?.viewerReady ?? true,
    lastMessage: command ? `Action ${command} ${ok === false ? "failed" : "completed"}` : (previous?.lastMessage ?? null),
    lastError: ok === false && typeof error?.message === "string" ? error.message : null,
    lastAction: {
      ok,
      command,
      errorCode: typeof error?.code === "string" ? error.code : null,
      completedAt: new Date().toISOString(),
    },
    selection: command === "clear_selection" && ok ? null : sceneSelectionFromActionResult(result) ?? previous?.selection ?? null,
    story: storyStateFromActionResult(result) ?? previous?.story ?? null,
    updatedAt: new Date().toISOString(),
  };
  return next;
}

function storyStateFromActionResult(result: unknown): AgentStoryState | null {
  if (typeof result !== "object" || result === null) return null;
  const outer = result as Record<string, unknown>;
  if (outer.command !== "story_observe" && outer.command !== "story_control") return null;
  const story = typeof outer.result === "object" && outer.result !== null ? outer.result as Record<string, unknown> : null;
  if (!story || typeof story.available !== "boolean") return null;
  const steps = Array.isArray(story.steps)
    ? story.steps.filter((step): step is Record<string, unknown> => typeof step === "object" && step !== null).slice(0, 256)
    : [];
  return {
    available: story.available,
    title: typeof story.title === "string" ? story.title.slice(0, 512) : null,
    stepIndex: Number.isInteger(story.stepIndex) ? Number(story.stepIndex) : null,
    stepCount: Number.isInteger(story.stepCount) ? Math.max(0, Math.min(256, Number(story.stepCount))) : steps.length,
    current: typeof story.current === "object" && story.current !== null ? boundedStoryStep(story.current as Record<string, unknown>) : null,
    steps: steps.map(boundedStoryStep),
    isPlaying: story.isPlaying === true,
  };
}

function boundedSessionString(value: unknown, limit: number) {
  return typeof value === "string" ? value.slice(0, limit) : value ?? null;
}

function sceneSelectionFromActionResult(result: unknown): AgentSceneSelection | null {
  if (typeof result !== "object" || result === null) return null;
  const outer = result as Record<string, unknown>;
  const payload = typeof outer.result === "object" && outer.result !== null ? outer.result as Record<string, unknown> : null;
  if (!payload) return null;
  const selectionId = typeof payload.selectionId === "string" ? payload.selectionId : null;
  const selector = payload.selectorEcho ?? null;
  const ligand = payload.ligand ?? null;
  const rawCounts = typeof payload.counts === "object" && payload.counts !== null ? payload.counts as Record<string, unknown> : null;
  const counts = rawCounts ? {
    ...rawCounts,
    residueCount: rawCounts.residueCount ?? rawCounts.residues,
    residues: Array.isArray(payload.residuesPreview) ? payload.residuesPreview.slice(0, 96).map((item: Record<string, unknown>) => ({
      chain: item.auth_asym_id ?? item.label_asym_id,
      sequence: item.auth_seq_id ?? item.label_seq_id,
      compId: item.auth_comp_id ?? item.label_comp_id,
    })) : [],
  } : null;
  if (!selectionId && !selector && !ligand && !counts) return null;
  return { selectionId, selector, ligand, counts };
}

function isFailedResult(result: unknown) {
  return typeof result === "object" && result !== null && "ok" in result && (result as { ok?: unknown }).ok === false;
}

function agentFailure(command: string, code: string, message: string) {
  return {
    ok: false,
    command,
    error: { code, message },
  };
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  const browserFile = browserAgentSessionFile(path);
  if (browserFile) {
    try {
      const response = await fetch(`/__burette/agent-session/${browserFile}`, { cache: "no-store" });
      if (!response.ok) return fallback;
      return await response.json() as T;
    } catch {
      return fallback;
    }
  }
  try {
    const file = await invoke<ReadTextFileResult>("read_text_file", { path });
    return JSON.parse(file.content) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(path: string, value: unknown) {
  const browserFile = browserAgentSessionFile(path);
  if (browserFile) {
    const response = await fetch(`/__burette/agent-session/${browserFile}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    });
    if (!response.ok) {
      throw new Error(`Agent shell session write failed for ${browserFile}: HTTP ${response.status}`);
    }
    return;
  }
  await invoke<string>("write_text_file", {
    request: {
      outputPath: path,
      contents: `${JSON.stringify(value, null, 2)}\n`,
    },
  });
}

function joinSessionPath(sessionDir: string, fileName: string) {
  return `${sessionDir.replace(/\/+$/u, "")}/${fileName}`;
}

function isBrowserAgentSessionDir(sessionDir: string) {
  return sessionDir === BROWSER_AGENT_SESSION_DIR;
}

function browserAgentSessionFile(path: string) {
  const prefix = `${BROWSER_AGENT_SESSION_DIR}/`;
  if (!path.startsWith(prefix)) return null;
  const fileName = path.slice(prefix.length);
  return ["actions.json", "observe.json"].includes(fileName) ? fileName : null;
}
