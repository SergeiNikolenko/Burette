import { openBrowserCheckpointSession, type BrowserCheckpointSession } from "../lib/browser-source-checkpoint-session";
import { recoverBrowserSource, useBrowserSourceRecovery } from "./use-browser-source-recovery";
import { adoptRestoredScientificSource, importedOriginalFor, type ImportedRevision } from "../lib/workbench/scientific-source-state";
import { useMoleculeStore } from "../stores/molecule-store";
import { useTopologyTransfer } from "./use-topology-transfer";
import { rememberViewerAtomSelection } from "../lib/workbench/selection";
import { rendererXyzText, sameXyzAtomIdentities } from "../lib/geometry-source-text";
import { readGeometryBinding, type GeometryBinding } from "../lib/geometry-binding";
import { useSourceDraftRecovery } from "./use-source-draft-recovery";
import { useSourceCloseConfirmation } from "./use-source-close-confirmation";
import { structureEditAvailable } from "../lib/workbench/graph-draft";
import type { DockTabKind } from "../lib/dock";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirm as confirmDialog, message as messageDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { PreparedGeometryTopology, SourceEditingBeginOptions, DraftUpdateOptions, SourceEditingContextValue, SourceEditingView, SourcePreviewState, SourceEditingTransfer } from "../lib/source-editing/context";
import { captureSourceEditorView } from "../lib/source-editing/view-state";
import { SourcePreviewAdapter } from "../lib/source-preview/adapter";
import type { SourcePreviewCandidate, SourcePreviewIdentity } from "../lib/source-preview/types";
import { isBrowserDraftSource, openBrowserDevTextDocument } from "../lib/browser-dev-documents";
import { readStructureTextDocument } from "../lib/structure-text";
import { downloadTextFile, safeExportFileName } from "../lib/file-export";
import { isTauriRuntime } from "../lib/tauri";
import { captureLogicalSourceOwner, captureSourceCloseOwner, logicalSourceFor, subscribeLogicalSources } from "../lib/science-session/state";
import { rendererViewReloadOptions } from "../lib/renderer-view-state";
import { activeViewerIframeForDocument, captureViewerActionTarget, requestViewerAction } from "../lib/viewer-bridge";
import { captureViewerView } from "../lib/viewer-view-capture";
import { measurementPreviewTarget, measurementPreviewTransfer } from "../lib/workbench/measurement-preview";
import { prepareDeferredViewerRuntime } from "./use-deferred-viewer-runtime";
import type { ViewerDocument, ViewerPreferences } from "../types";
import { classifySourceShape, sourceDraftValidationError, sourceNotEditableMessage } from "../lib/source-editing/policy";
import { openRightTool } from "../lib/right-workspace-panel";

const LIVE_PREVIEW_LIMIT = 1_000_000;
const SOURCE_EDIT_LIMIT = 3_000_000;
const LIVE_PREVIEW_DELAY_MS = 450;
const SOURCE_REPLACED_MESSAGE = "Recover or discard the previous source draft before editing the restored scene.";
const EDITABLE_EXTENSIONS = new Set(["pdb", "ent", "pdbqt", "pqr", "xpdb", "cif", "mmcif", "mcif", "mol", "mol2", "sdf", "sd", "xyz", "gro", "vasp"]);

type FileRevision = {
  modifiedAt: number;
  byteCount: number;
  contentHash: string;
};

type InternalSourceSession = SourceEditingView & {
  sessionId: string;
  checkpoint: BrowserCheckpointSession;
  isSourceCurrent: () => boolean;
  geometryBinding: GeometryBinding | null;
  geometryFrame: { frame: HTMLIFrameElement; source: Window; identity: SourcePreviewIdentity; src: string | null; srcdoc: string | null; promoted: boolean } | null;
  geometryReload: boolean;
  /** Camera policy belongs to the draft revision, including manual Apply and retries. */
  previewView?: "keep" | "fit";
  topology: PreparedGeometryTopology | null;
  geometryReceiptRevoked: boolean;
  lastValidContent: string;
  title: string;
  extension: string;
  handleId: string | null;
  revision: number;
  lastValidRevision: number;
  expectedRevision: FileRevision | null;
  baseContent: string;
  previewState: SourcePreviewState;
};

function ownsSource(session: InternalSourceSession) {
  if (!session.isSourceCurrent()) return false;
  // Once its candidate is active, an older iframe may never revive this session.
  const own = session.geometryFrame, active = session.sourcePreview?.slots[session.sourcePreview.activeSlot];
  if (!own || active?.identity?.requestId !== own.identity.requestId) return !session.geometryBinding || session.geometryBinding.target.isCurrent();
  const currentFrame = Boolean(own.identity.documentId === session.documentId && active.identity.documentId === session.documentId
    && active.identity.sessionId === session.sessionId && own.frame.dataset.readOnly !== "true"
    && own.frame.getAttribute("src") === own.src && own.frame.getAttribute("srcdoc") === own.srcdoc
    && active.identity.requestId === own.identity.requestId && active.identity.revision === own.identity.revision
    && activeViewerIframeForDocument(session.documentId) === own.frame && own.frame.contentWindow === own.source
    && own.frame.dataset.sourcePreviewRequestId === own.identity.requestId
    && own.frame.dataset.sourcePreviewRevision === String(own.identity.revision));
  return currentFrame || (!own.promoted && session.geometryBinding?.target.isCurrent() === true);
}

type NativeOpenResult = {
  handleId: string;
  content: string;
  revision: FileRevision;
  previewMode: "live" | "manual";
};

type NativeSaveResult = {
  revision: FileRevision;
};

type NativeSourceError = {
  code?: string;
  message?: string;
  details?: { actualRevision?: FileRevision; reason?: string };
};

type UseSourceEditingOptions = {
  activeDocument: ViewerDocument | null;
  preferences: ViewerPreferences;
  pushErrorStatus: (error: unknown, prefix?: string, details?: string[]) => void;
};

function sourceOpeningTicket() {
  let complete!: () => void;
  const done = new Promise<void>(resolve => { complete = resolve; });
  return { done, complete };
}

function randomId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function statusFor(session: Pick<InternalSourceSession, "dirty" | "previewState" | "saving">) {
  if (session.saving) return "Saving…";
  switch (session.previewState) {
    case "queued": return session.dirty ? "Edited — Updating Preview…" : "Saved — Updating Preview…";
    case "staging": return "Updating Preview…";
    case "manual": return session.dirty ? "Preview Not Applied" : "Saved — Preview Not Applied";
    case "paused": return session.dirty ? "Preview Paused" : "Saved — Preview Paused";
    case "unsupported": return "Read Only";
    default: return session.dirty ? "Edited" : "Saved";
  }
}

function parseNativeSourceError(error: unknown): NativeSourceError | null {
  const value = typeof error === "string" ? error : error instanceof Error ? error.message : null;
  if (!value) return null;
  try {
    return JSON.parse(value) as NativeSourceError;
  } catch {
    return null;
  }
}

export function useSourceEditingController({
  activeDocument,
  preferences,
  pushErrorStatus,
}: UseSourceEditingOptions): SourceEditingContextValue & {
  ownsCurrentSourceFrame: (document: ViewerDocument, frame: HTMLIFrameElement) => boolean;
} {
  const { recovery, requestRecovery, invalidateRecovery } = useSourceDraftRecovery();
  const { closeConfirmation, requestCloseConfirmation } = useSourceCloseConfirmation();
  const topologyTransfer = useTopologyTransfer();
  const topologyLifetime = useRef(Symbol());
  const [sessions, setSessions] = useState<Record<string, InternalSourceSession>>({});
  const sessionsRef = useRef(sessions);
  const adaptersRef = useRef(new Map<string, SourcePreviewAdapter>());
  const timersRef = useRef(new Map<string, number>());
  const savingPathsRef = useRef(new Set<string>());
  const closingDocumentIdsRef = useRef(new Set<string>());
  const openingSourceTokensRef = useRef(new Map<string, ReturnType<typeof sourceOpeningTicket>>());
  const geometryRequestsRef = useRef(new Map<string, { controller: AbortController; isCurrent: () => boolean }>());
  const operationTokensRef = useRef(new Map<string, Set<symbol>>());
  const stagingWindowsRef = useRef(new Map<WindowProxy, { path: string; identity: SourcePreviewIdentity; frame: HTMLIFrameElement }>());
  const dirtySnapshotRef = useRef({ signature: "", revision: 0 });

  const captureOperation = useCallback((document: ViewerDocument) => {
    const isSourceCurrent = captureLogicalSourceOwner(document.id);
    const geometryTarget = logicalSourceFor(document.id)?.extension === "xyz" ? captureViewerActionTarget(document.id, isSourceCurrent) : undefined;
    const tokens = operationTokensRef.current.get(document.id) ?? new Set<symbol>();
    const token = Symbol();
    tokens.add(token);
    operationTokensRef.current.set(document.id, tokens);
    return {
      isCurrent: () => operationTokensRef.current.get(document.id) === tokens && tokens.has(token)
        && !closingDocumentIdsRef.current.has(document.id) && isSourceCurrent() && (geometryTarget === undefined || geometryTarget?.isCurrent() === true),
      release: () => {
        tokens.delete(token);
        if (!tokens.size && operationTokensRef.current.get(document.id) === tokens) operationTokensRef.current.delete(document.id);
      },
    };
  }, []);

  const commitSessions = useCallback((update: (current: Record<string, InternalSourceSession>) => Record<string, InternalSourceSession>) => {
    const current = sessionsRef.current;
    const next = update(current);
    if (next === current) return;
    sessionsRef.current = next;
    for (const session of Object.values(next)) {
      const prior = current[session.path];
      if (!session.checkpoint || !ownsSource(session) || (!session.dirty && !prior?.dirty)
        || (prior?.sessionId === session.sessionId && prior.content === session.content && prior.dirty === session.dirty)) continue;
      const currentCheckpoint = () => {
        const latest = sessionsRef.current[session.path];
        return latest?.sessionId === session.sessionId && latest.revision === session.revision && ownsSource(latest);
      };
      void session.checkpoint.write(session, currentCheckpoint)
        .catch(error => { if (currentCheckpoint()) pushErrorStatus(error, "Save browser draft"); });
    }
    setSessions(next);
  }, [pushErrorStatus]);

  const clearStagingWindows = useCallback((path: string, identity?: SourcePreviewIdentity) => {
    for (const [source, staged] of stagingWindowsRef.current) {
      if (staged.path !== path) continue;
      if (identity && (staged.identity.sessionId !== identity.sessionId
        || staged.identity.requestId !== identity.requestId
        || staged.identity.revision !== identity.revision)) continue;
      stagingWindowsRef.current.delete(source);
    }
  }, []);

  const updateSession = useCallback((path: string, update: (session: InternalSourceSession) => InternalSourceSession) => {
    commitSessions((current) => {
      const session = current[path];
      if (!session) return current;
      const next = update(session);
      return { ...current, [path]: { ...next, status: statusFor(next) } };
    });
  }, [commitSessions]);

  useLayoutEffect(() => {
    for (const session of Object.values(sessionsRef.current)) {
      const own = session.geometryFrame;
      if (own && !own.promoted && activeViewerIframeForDocument(session.documentId) === own.frame
        && session.sourcePreview?.slots[session.sourcePreview.activeSlot]?.identity?.requestId === own.identity.requestId) {
        updateSession(session.path, current => current.geometryFrame === own ? { ...current, geometryFrame: { ...own, promoted: true } } : current);
      }
    }
  }, [sessions, updateSession]);

  const recoverRetiredSessions = useCallback((retired: InternalSourceSession[]) => {
    const owners = [...new Set(retired.map(session => session.documentId))].map(captureSourceCloseOwner);
    const drafts = retired.map(({ sessionId, documentId, path, title, extension, content }) => ({ sessionId, documentId, path, title, extension, content }));
    const matches = (session: InternalSourceSession) => drafts.some(draft => draft.sessionId === session.sessionId && draft.path === session.path && draft.content === session.content);
    return requestRecovery(drafts, () => owners.every(current => current()) && retired.every(session => {
      const current = sessionsRef.current[session.path];
      return current && matches(current) && !ownsSource(current) && current.dirty && !current.saving;
    }), () => {
      for (const session of Object.values(sessionsRef.current)) if (matches(session) && !ownsSource(session) && session.handleId) {
        void invoke("close_source_edit_session", { request: { handleId: session.handleId } }).catch(() => {});
      }
      const discard = () => commitSessions(current => Object.fromEntries(Object.entries(current).filter(([, session]) => !matches(session) || ownsSource(session))));
      const checkpoints = retired.flatMap(session => session.checkpoint ? [session.checkpoint] : []);
      if (checkpoints.length) void Promise.all(checkpoints.map(checkpoint => checkpoint.discard(() => owners.every(current => current()))))
        .then(() => { if (owners.every(current => current())) discard(); })
        .catch(error => { if (owners.every(current => current())) pushErrorStatus(error, "Discard browser draft"); });
      else discard();
    });
  }, [commitSessions, pushErrorStatus, requestRecovery]);

  const cancelGeometryPreview = useCallback((documentId: string) => {
    const pending = geometryRequestsRef.current.get(documentId);
    geometryRequestsRef.current.delete(documentId);
    pending?.controller.abort();
  }, []);

  const retireReplacedSession = useCallback((session: InternalSourceSession) => {
    if (sessionsRef.current[session.path]?.sessionId !== session.sessionId || ownsSource(session)) return;
    cancelGeometryPreview(session.documentId);
    const timer = timersRef.current.get(session.path);
    if (timer !== undefined) window.clearTimeout(timer);
    timersRef.current.delete(session.path);
    clearStagingWindows(session.path);
    adaptersRef.current.get(session.path)?.dispose();
    adaptersRef.current.delete(session.path);
    if (session.dirty || session.saving) {
      if (session.saveDisabledReason !== SOURCE_REPLACED_MESSAGE) updateSession(session.path, current => ({ ...current, previewState: "paused", diagnostic: SOURCE_REPLACED_MESSAGE, saveDisabledReason: SOURCE_REPLACED_MESSAGE }));
      return;
    }
    if (session.handleId) void invoke("close_source_edit_session", { request: { handleId: session.handleId } }).catch(() => {});
    commitSessions(current => Object.fromEntries(Object.entries(current).filter(([, entry]) => entry.sessionId !== session.sessionId)));
  }, [cancelGeometryPreview, clearStagingWindows, commitSessions, updateSession]);

  useEffect(() => subscribeLogicalSources(() => {
    for (const [id, pending] of geometryRequestsRef.current) if (!pending.isCurrent()) cancelGeometryPreview(id);
    for (const session of Object.values(sessionsRef.current)) if (!ownsSource(session)) retireReplacedSession(session);
    invalidateRecovery();
  }), [cancelGeometryPreview, invalidateRecovery, retireReplacedSession]);
  useEffect(invalidateRecovery, [invalidateRecovery, sessions]);

  const beginEditing = useCallback(async (document: ViewerDocument, revealTab: DockTabKind = "text", beginOptions?: SourceEditingBeginOptions) => {
    if (closingDocumentIdsRef.current.has(document.id)) return;
    if (revealTab === "structure-edit" && !structureEditAvailable(document)) {
      pushErrorStatus(new Error("This structure source is read-only in the first live-editing release."), "Edit source");
      return;
    }
    const retired = Object.values(sessionsRef.current).filter(session => session.documentId === document.id && !ownsSource(session) && session.dirty && !session.saving);
    if (retired.length) { await recoverRetiredSessions(retired); return; }
    const isSourceCurrent = captureLogicalSourceOwner(document.id);
    if (!isSourceCurrent()) {
      pushErrorStatus(new Error("This structure source is read-only in the first live-editing release."), "Edit source");
      return;
    }
    const restored = logicalSourceFor(document.id);
    const logicalXyzGeometry = restored?.extension === "xyz" && revealTab === "geometry";
    const suppliedBinding = beginOptions?.geometryBinding;
    const geometryBaselineText = (text: string) => logicalXyzGeometry ? text : rendererXyzText(text);
    const xyzGeometry = revealTab === "geometry" && (restored?.extension ?? document.extension.replace(/^\./u, "").toLowerCase()) === "xyz";
    const browserXyzSource = !restored && document.extension.replace(/^\./u, "").toLowerCase() === "xyz"
      && (revealTab === "text" || (xyzGeometry && Boolean(suppliedBinding))) && isBrowserDraftSource(document);
    // A generated crystal or XYZ molecule takes Crystal and Symmetry edits in its own draft.
    const browserCrystalSource = !restored && (revealTab === "crystal" || revealTab === "symmetry")
      && ["cif", "xyz", "vasp"].includes(document.extension.replace(/^\./u, "").toLowerCase()) && isBrowserDraftSource(document);
    const browserDraftSource = browserXyzSource || browserCrystalSource;
    // The editor's model key may end after its accepted edit; the session keeps
    // the same physical renderer and source generation, without minting a new lease.
    const geometryTarget = suppliedBinding || logicalXyzGeometry ? captureViewerActionTarget(document.id, isSourceCurrent) : null;
    if ((logicalXyzGeometry || suppliedBinding) && (!xyzGeometry || !geometryTarget || !geometryTarget.isCurrent()
      || (suppliedBinding && (suppliedBinding.target.documentId !== document.id || !suppliedBinding.target.isCurrent()
        || suppliedBinding.target.source !== geometryTarget.source)))) {
      pushErrorStatus(new Error("Open the scene and wait for it to load."), "Edit source"); return;
    }
    if (restored?.extension === "xyz" && !logicalXyzGeometry) {
      pushErrorStatus(new Error("This structure source is read-only in the first live-editing release."), "Edit source"); return;
    }
    const existing = sessionsRef.current[document.path];
    if (existing && !ownsSource(existing)) retireReplacedSession(existing);
    if (sessionsRef.current[document.path] && (!ownsSource(sessionsRef.current[document.path]) || existing?.documentId !== document.id)) {
      pushErrorStatus(new Error(SOURCE_REPLACED_MESSAGE), "Edit source");
      return;
    }
    if (sessionsRef.current[document.path]) {
      if (suppliedBinding) {
        if (suppliedBinding.text !== geometryBaselineText(sessionsRef.current[document.path].content)) {
          pushErrorStatus(new Error("The scene no longer shows this source. Reopen Geometry for the current scene."), "Edit source"); return;
        }
        if (logicalXyzGeometry) { cancelGeometryPreview(document.id); updateSession(document.path, current => ({ ...current, geometryBinding: { ...suppliedBinding, target: geometryTarget! } })); }
      }
      if (beginOptions?.reveal !== false) openRightTool(revealTab, document.path);
      return;
    }
    // Logical XYZ is admitted only by Geometry; graph and crystal sources keep their real-format preview lane.
    const logical = restored?.extension === "sdf" || restored?.extension === "mol" || restored?.extension === "cif" || restored?.extension === "vasp" || logicalXyzGeometry ? restored : null;
    const extension = logical?.extension ?? document.extension.toLowerCase().replace(/^\./u, "");
    if ((document.virtual && !logicalXyzGeometry && !structureEditAvailable(document) && !(browserDraftSource && isBrowserDraftSource(document))) || document.dockingRequest || document.mergedCollection || !EDITABLE_EXTENSIONS.has(extension)) {
      pushErrorStatus(new Error("This structure source is read-only in the first live-editing release."), "Edit source");
      return;
    }
    const pendingOpening = openingSourceTokensRef.current.get(document.id);
    if (pendingOpening) { await pendingOpening.done; return; }
    const token = sourceOpeningTicket();
    openingSourceTokensRef.current.set(document.id, token);
    const isOpeningCurrent = () => openingSourceTokensRef.current.get(document.id) === token && !closingDocumentIdsRef.current.has(document.id) && isSourceCurrent()
      && (!geometryTarget || geometryTarget.isCurrent()) && (!suppliedBinding || suppliedBinding.target.isCurrent())
      && (!browserDraftSource || isBrowserDraftSource(document));
    let unusedHandleId: string | null = null;
    try {
      document = await prepareDeferredViewerRuntime(document, preferences);
      if (!isOpeningCurrent()
        || (document.virtual && !logicalXyzGeometry && !structureEditAvailable(document) && !(browserDraftSource && isBrowserDraftSource(document)))) return;
      const sessionId = randomId();
      let content: string;
      let handleId: string | null = null;
      let expectedRevision: FileRevision | null = null;
      let previewMode: "live" | "manual";
      if (logical) {
        content = logical.text;
        const byteCount = new TextEncoder().encode(content).byteLength;
        if (byteCount > SOURCE_EDIT_LIMIT) throw new Error("Source is larger than the 3 MB editing limit.");
        previewMode = byteCount <= LIVE_PREVIEW_LIMIT ? "live" : "manual";
      } else if (isTauriRuntime()) {
        const opened = await invoke<NativeOpenResult>("open_source_edit_session", {
          request: { documentId: document.id, sessionId },
        });
        if (!isOpeningCurrent()) {
          await invoke("close_source_edit_session", { request: { handleId: opened.handleId } }).catch(() => {});
          return;
        }
        content = opened.content;
        handleId = opened.handleId;
        unusedHandleId = handleId;
        expectedRevision = opened.revision;
        previewMode = opened.previewMode;
      } else {
        const textDocument = await readStructureTextDocument(document.path, {
          id: document.id,
          path: document.path,
          title: document.title,
          extension,
          byteCount: document.byteCount,
        }, { maxBytes: SOURCE_EDIT_LIMIT + 1 });
        if (textDocument.truncated || new TextEncoder().encode(textDocument.content).byteLength > SOURCE_EDIT_LIMIT) {
          throw new Error("Source is larger than the 3 MB editing limit.");
        }
        content = textDocument.content;
        previewMode = new TextEncoder().encode(content).byteLength <= LIVE_PREVIEW_LIMIT ? "live" : "manual";
      }

      // Reading the source also yields: ownership must survive until publication.
      if (!isOpeningCurrent()
        || (document.virtual && !logicalXyzGeometry && !structureEditAvailable(document) && !(browserDraftSource && isBrowserDraftSource(document)))) return;
      let geometryBinding: GeometryBinding | null = null;
      if (suppliedBinding) {
        if (suppliedBinding.text !== geometryBaselineText(content)) throw new Error("The scene no longer shows this source. Reopen Geometry for the current scene.");
        if (logicalXyzGeometry) geometryBinding = { ...suppliedBinding, target: geometryTarget! };
      } else if (geometryTarget) {
        const pending = { controller: new AbortController(), isCurrent: isOpeningCurrent };
        geometryRequestsRef.current.set(document.id, pending);
        try {
          geometryBinding = await readGeometryBinding(document, (target, action, options) => requestViewerAction(target.id, action, 15_000, options?.signal, options), () => isSourceCurrent() && geometryTarget.isCurrent(), pending.controller.signal);
          if (!isOpeningCurrent()) return;
          if (geometryBinding.text !== content) throw new Error("The scene no longer shows this source. Reopen Geometry for the current scene.");
        } finally {
          if (geometryRequestsRef.current.get(document.id) === pending) geometryRequestsRef.current.delete(document.id);
        }
      }
      const checkpoint = await openBrowserCheckpointSession(document, isOpeningCurrent);
      if (!isOpeningCurrent()) return;
      const baseContent = content;
      const recovered = checkpoint?.checkpoint;
      if (recovered) {
        content = recovered.text;
        adoptRestoredScientificSource(document.id, recovered.science ? { text: content, document: recovered.science } : null, importedOriginalFor(document.id), recovered.companions);
      }
      const adapter = new SourcePreviewAdapter({
        activeRuntime: { runtimeKey: `source:${document.id}:base`, runtimePath: document.runtimePath },
        onChange: (sourcePreview) => updateSession(document.path, (session) => session.sessionId === sessionId && ownsSource(session) ? { ...session, sourcePreview } : session),
        onStageFailure: (identity, reason) => {
          clearStagingWindows(document.path, identity);
          updateSession(document.path, (session) => {
            if (identity.sessionId !== session.sessionId || !ownsSource(session) || identity.revision !== session.revision) return session;
            return { ...session, previewState: reason === "superseded" ? "queued" : "paused", diagnostic: reason === "timed-out" ? "Preview timed out. The last valid structure is still shown." : session.diagnostic };
          });
        },
      });
      adaptersRef.current.set(document.path, adapter);
      const session: InternalSourceSession = {
        documentId: document.id,
        path: document.path,
        title: document.title,
        extension,
        sessionId,
        checkpoint,
        isSourceCurrent,
        geometryBinding,
        geometryFrame: null,
        geometryReload: false,
        geometryReceiptRevoked: false,
        topology: null,
        lastValidContent: content,
        handleId,
        expectedRevision,
        baseContent,
        content,
        editable: true,
        dirty: Boolean(recovered),
        saving: false,
        status: recovered ? "Edited" : "Saved",
        diagnostic: null,
        previewMode,
        previewState: recovered ? "manual" : "current",
        revision: 0,
        lastValidRevision: recovered ? -1 : 0,
        saveDisabledReason: logical ? "Saved with the scene: Export → Scene" : null,
        saveLabel: isTauriRuntime() && !document.virtual ? "Save" : "Save copy",
        sourcePreview: adapter.getSnapshot(),
      };
      commitSessions((current) => ({ ...current, [document.path]: session }));
      unusedHandleId = null;
      if (beginOptions?.reveal !== false) openRightTool(revealTab, document.path);
    } catch (error) {
      if (!isOpeningCurrent()) return;
      const parsed = parseNativeSourceError(error);
      const message = parsed?.code === "source_not_editable" && parsed.details?.reason === "unsupported_shape"
        ? sourceNotEditableMessage("unsupported_shape")
        : parsed?.message;
      const failure = message ? new Error(message) : error;
      if (beginOptions?.failure === "throw") throw failure;
      pushErrorStatus(failure, "Edit source");
    } finally {
      if (unusedHandleId) void invoke("close_source_edit_session", { request: { handleId: unusedHandleId } }).catch(() => {});
      if (openingSourceTokensRef.current.get(document.id) === token) openingSourceTokensRef.current.delete(document.id);
      token.complete();
    }
  }, [cancelGeometryPreview, clearStagingWindows, commitSessions, preferences, pushErrorStatus, recoverRetiredSessions, retireReplacedSession, updateSession]);

  const prepareGeometryTopology = useCallback(async (document: ViewerDocument, target: ImportedRevision, binding: GeometryBinding) => {
    const session = sessionsRef.current[document.path], lifetime = topologyLifetime.current;
    const frameTarget = captureViewerActionTarget(document.id, session?.isSourceCurrent);
    if (!session || !ownsSource(session) || session.documentId !== document.id || !session.geometryBinding || session.geometryReceiptRevoked
      || session.content !== session.lastValidContent || binding.text !== session.lastValidContent
      || !frameTarget || !binding.target.isCurrent() || frameTarget.source !== binding.target.source) throw new Error("Read the current Geometry before changing atoms.");
    const current = () => topologyLifetime.current === lifetime && !closingDocumentIdsRef.current.has(document.id) && frameTarget.isCurrent()
      && sessionsRef.current[document.path]?.sessionId === session.sessionId
      && sessionsRef.current[document.path]?.revision === session.revision && ownsSource(sessionsRef.current[document.path]);
    return topologyTransfer.prepare(document, target, { ...binding, target: frameTarget }, current);
  }, [topologyTransfer]);

  const preparePreview = useCallback(async (document: ViewerDocument, content?: string, revision?: number) => {
    const session = sessionsRef.current[document.path];
    const adapter = adaptersRef.current.get(document.path);
    if (!session || session.documentId !== document.id || !ownsSource(session) || !adapter) return;
    // Explicit Apply consumes the pending live preview. Otherwise its timer can
    // replace this candidate while the scene is loading or being validated.
    const timer = timersRef.current.get(document.path);
    if (timer !== undefined) window.clearTimeout(timer);
    timersRef.current.delete(document.path);
    if (session.geometryReceiptRevoked) {
      updateSession(document.path, current => ({ ...current, previewState: "paused", diagnostic: "The scene changed. Reopen the scene before applying this draft." }));
      return;
    }
    const targetContent = content ?? session.content;
    const targetRevision = revision ?? session.revision;
    const view = session.previewView;
    const matchesTarget = (current = sessionsRef.current[document.path]) => current?.documentId === document.id
      && current.sessionId === session.sessionId && current.revision === targetRevision
      && ownsSource(current) && adaptersRef.current.get(document.path) === adapter;
    const byteCount = new TextEncoder().encode(targetContent).byteLength;
    if (byteCount > SOURCE_EDIT_LIMIT) {
      updateSession(document.path, (current) => ({ ...current, previewState: "unsupported", diagnostic: "Draft exceeds the 3 MB editing limit." }));
      return;
    }
    if (classifySourceShape(session.extension, targetContent) !== "single") {
      updateSession(document.path, (current) => ({ ...current, previewState: "paused", diagnostic: "Collections and multi-frame drafts are read-only in this release." }));
      return;
    }
    const validationError = sourceDraftValidationError(session.extension, targetContent);
    if (validationError) {
      updateSession(document.path, (current) => ({ ...current, previewState: "paused", diagnostic: validationError }));
      return;
    }
    if (logicalSourceFor(document.id)?.extension === "xyz" && !session.geometryReload && targetContent !== session.lastValidContent
      && (!session.geometryBinding || !sameXyzAtomIdentities(session.lastValidContent, targetContent))) {
      updateSession(document.path, current => matchesTarget(current) ? { ...current, previewState: "paused",
        diagnostic: "Use Geometry to retain scene data when editing this MOLX source. The text draft remains available to save as a copy." } : current);
      return;
    }
    updateSession(document.path, (current) => matchesTarget(current) ? { ...current, previewState: "staging", diagnostic: null } : current);
    if (session.geometryBinding && !session.geometryReload) {
      cancelGeometryPreview(document.id);
      const pending = { controller: new AbortController(), isCurrent: matchesTarget };
      geometryRequestsRef.current.set(document.id, pending);
      const currentRequest = () => matchesTarget() && geometryRequestsRef.current.get(document.id) === pending && !pending.controller.signal.aborted;
      try {
        await requestViewerAction(document.id, { type: "update_geometry", label: "Geometry", text: targetContent, lease: session.geometryBinding.lease, notify: false }, 15_000, pending.controller.signal, { target: session.geometryBinding.target });
        if (currentRequest()) updateSession(document.path, current => ({ ...current, previewState: "current", lastValidRevision: targetRevision, lastValidContent: targetContent, diagnostic: null }));
      } catch (error) {
        if (currentRequest()) updateSession(document.path, current => ({ ...current, previewState: "paused", diagnostic: error instanceof Error ? error.message : String(error) }));
      } finally {
        if (geometryRequestsRef.current.get(document.id) === pending) geometryRequestsRef.current.delete(document.id);
      }
      return;
    }
    const topologyRequest = session.geometryReload ? { controller: new AbortController(), isCurrent: matchesTarget } : null;
    if (topologyRequest) { cancelGeometryPreview(document.id); geometryRequestsRef.current.set(document.id, topologyRequest); }
    try {
      if (topologyRequest) {
        if (!session.geometryBinding) throw new Error("Open Geometry for the current scene before changing atoms.");
        await requestViewerAction(document.id, { type: "update_geometry", label: "Geometry", text: session.lastValidContent,
          lease: session.geometryBinding.lease, notify: false }, 15_000, topologyRequest.controller.signal, { target: session.geometryBinding.target });
        if (!matchesTarget() || topologyRequest.controller.signal.aborted) return;
      }
      let reloadOptions: { rendererViewState: string | null } | undefined = view === "fit" ? { rendererViewState: null } : undefined;
      if (topologyRequest) {
        if (!session.topology || !topologyTransfer.owns(session.topology)) throw new Error("Prepare the current scene before changing atoms.");
        await session.topology.validate(matchesTarget, topologyRequest.controller.signal);
        reloadOptions = { rendererViewState: session.topology.rendererViewState };
      }
      if (view === "keep" && !topologyRequest) {
        const frame = activeViewerIframeForDocument(document.id, "molstar");
        const captured = frame ? await captureViewerView(frame, document.id, 500) : null;
        if (!matchesTarget()) return;
        const viewState = captured?.viewState.camera ? JSON.stringify(captured.viewState) : null;
        reloadOptions = viewState && new TextEncoder().encode(viewState).byteLength <= 8192 ? { rendererViewState: viewState } : rendererViewReloadOptions(document.path);
      }
      const target = ["sdf", "sd", "mol"].includes(session.extension) ? await measurementPreviewTarget(document.id, targetContent) : null;
      if (target) {
        const capture = await requestViewerAction(document.id, { type: "measurement_preview_capture" }, 5000);
        const measurementTransfer = measurementPreviewTransfer(document.id, target, capture);
        const state = JSON.stringify({ ...JSON.parse(reloadOptions?.rendererViewState || "{}"), measurementTransfer });
        if (new TextEncoder().encode(state).byteLength > 8192) throw new Error("There are too many measurement settings to retain.");
        reloadOptions = { rendererViewState: state };
        if (!matchesTarget()) return;
      }
      const previewTitle = logicalSourceFor(document.id)
        ? `${session.title.replace(/\.[^.]+$/u, "")}.${session.extension}` : session.title;
      // Restored and transferred documents can differ from the global default.
      // Keep the staged runtime compatible with this document's scene owner.
      const rendererMode = document.renderer === "molstar" || document.renderer === "grid2d" || document.renderer === "xyzrender-external"
        ? document.renderer : preferences.rendererMode;
      const previewPreferences = { ...preferences, rendererMode };
      const candidateDocument = isTauriRuntime()
        ? await invoke<ViewerDocument>("open_text_structure", {
          request: { title: previewTitle, extension: session.extension, text: targetContent },
          preferences: previewPreferences,
          reloadOptions,
        })
        : await openBrowserDevTextDocument(previewTitle, session.extension, targetContent, previewPreferences, reloadOptions, document.id);
      if (!matchesTarget()) return;
      const identity: SourcePreviewIdentity = {
        documentId: document.id,
        sessionId: session.sessionId,
        requestId: randomId(),
        revision: targetRevision,
      };
      const candidate: SourcePreviewCandidate = {
        runtimeKey: `${session.sessionId}:${targetRevision}:${identity.requestId}`,
        runtimePath: candidateDocument.runtimePath,
        identity,
      };
      adapter.stage(candidate);
    } catch (error) {
      if (!matchesTarget()) return;
      let geometryReceiptRevoked = false;
      if (topologyRequest) {
        if (topologyRequest.controller.signal.aborted || geometryRequestsRef.current.get(document.id) !== topologyRequest) return;
        try {
          if (!session.geometryBinding) throw new Error("The retained Geometry binding is unavailable.");
          await requestViewerAction(document.id, { type: "update_geometry", label: "Geometry", text: session.lastValidContent,
            lease: session.geometryBinding.lease, notify: false }, 15_000, topologyRequest.controller.signal, { target: session.geometryBinding.target });
        } catch { geometryReceiptRevoked = true; }
        if (!matchesTarget() || topologyRequest.controller.signal.aborted || geometryRequestsRef.current.get(document.id) !== topologyRequest) return;
      }
      updateSession(document.path, (current) => ({ ...current, geometryReceiptRevoked, previewState: "paused", diagnostic: error instanceof Error ? error.message : String(error) }));
    } finally {
      if (topologyRequest && geometryRequestsRef.current.get(document.id) === topologyRequest) geometryRequestsRef.current.delete(document.id);
    }
  }, [cancelGeometryPreview, preferences, topologyTransfer, updateSession]);

  const updateDraft = useCallback((document: ViewerDocument, content: string, options?: DraftUpdateOptions) => {
    const session = sessionsRef.current[document.path];
    if (!session || session.documentId !== document.id || !ownsSource(session) || closingDocumentIdsRef.current.has(document.id)) return;
    const geometryReload = Boolean(session.geometryBinding && options && "view" in options);
    const supplied = options && "geometryBinding" in options ? options.geometryBinding : undefined;
    const topology = options && "topology" in options ? options.topology : null;
    if (geometryReload && (!topology || !topologyTransfer.owns(topology) || !topology.canPublish() || topology.fromText !== session.lastValidContent || topology.text !== content)) return;
    const geometryTarget = supplied ? captureViewerActionTarget(document.id, session.isSourceCurrent) : null;
    if (session.geometryBinding && (geometryReload || supplied) && (!supplied || !geometryTarget || supplied.target.documentId !== document.id || !supplied.target.isCurrent()
      || geometryTarget.source !== supplied.target.source || supplied.text !== session.lastValidContent)) return;
    cancelGeometryPreview(document.id);
    const adapter = adaptersRef.current.get(document.path);
    const snapshot = adapter?.getSnapshot();
    const staged = snapshot?.slots[snapshot.activeSlot === "primary" ? "secondary" : "primary"];
    if (staged?.identity) adapter?.reject(staged.identity);
    clearStagingWindows(document.path);
    const revision = session.revision + 1;
    const byteCount = new TextEncoder().encode(content).byteLength;
    const previewMode = byteCount <= LIVE_PREVIEW_LIMIT ? "live" : "manual";
    const previewApplied = Boolean(options && "previewApplied" in options) && !session.geometryReceiptRevoked;
    const previewState = byteCount > SOURCE_EDIT_LIMIT ? "unsupported" : session.geometryReceiptRevoked ? "paused" : previewApplied ? "current" : previewMode === "manual" ? "manual" : "queued";
    updateSession(document.path, (current) => ({
      ...current,
      content,
      revision,
      geometryReload,
      previewView: options && "view" in options ? options.view : undefined,
      topology: geometryReload ? topology ?? null : null,
      geometryBinding: current.geometryBinding && supplied ? { ...supplied, text: previewApplied ? content : supplied.text, target: geometryTarget! } : current.geometryBinding,
      lastValidContent: previewApplied ? content : current.lastValidContent,
      dirty: content !== current.baseContent,
      previewMode,
      previewState,
      lastValidRevision: previewState === "current" ? revision : current.lastValidRevision,
      diagnostic: byteCount > SOURCE_EDIT_LIMIT ? "Draft exceeds the 3 MB editing limit." : current.geometryReceiptRevoked ? current.diagnostic : null,
    }));
    const previousTimer = timersRef.current.get(document.path);
    if (previousTimer !== undefined) window.clearTimeout(previousTimer);
    if (previewState === "queued") {
      const timer = window.setTimeout(() => {
        timersRef.current.delete(document.path);
        if (sessionsRef.current[document.path]?.sessionId === session.sessionId) void preparePreview(document, content, revision);
      }, LIVE_PREVIEW_DELAY_MS);
      timersRef.current.set(document.path, timer);
    }
  }, [cancelGeometryPreview, clearStagingWindows, preparePreview, topologyTransfer, updateSession]);

  const stagingLoaded = useCallback((document: ViewerDocument, identity: SourcePreviewIdentity, frame: HTMLIFrameElement) => {
    if (frame.contentWindow) stagingWindowsRef.current.set(frame.contentWindow, { path: document.path, identity, frame });
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!event.source || typeof event.source !== "object") return;
      const staged = stagingWindowsRef.current.get(event.source as WindowProxy);
      if (!staged) return;
      const envelope = event.data as { source?: unknown; body?: { type?: unknown; message?: unknown; renderer?: unknown; molstarStructureCount?: unknown } } | null;
      if (envelope?.source !== "burette-viewer" || !envelope.body || typeof envelope.body.type !== "string") return;
      const adapter = adaptersRef.current.get(staged.path);
      if (!adapter) return;
      if (envelope.body.type === "error") {
        adapter.reject(staged.identity);
        stagingWindowsRef.current.delete(event.source as WindowProxy);
        updateSession(staged.path, (session) => staged.identity.sessionId === session.sessionId && ownsSource(session) && staged.identity.revision === session.revision
          ? { ...session, previewState: "paused", diagnostic: typeof envelope.body?.message === "string" ? envelope.body.message : "Preview failed. The last valid structure is still shown." }
          : session);
        return;
      }
      if (envelope.body.type !== "ready") return;
      if (sessionsRef.current[staged.path]?.revision !== staged.identity.revision) {
        adapter.reject(staged.identity);
        stagingWindowsRef.current.delete(event.source as WindowProxy);
        return;
      }
      if (envelope.body.renderer === "molstar" && Number(envelope.body.molstarStructureCount ?? 0) < 1) {
        adapter.reject(staged.identity);
        stagingWindowsRef.current.delete(event.source as WindowProxy);
        updateSession(staged.path, (session) => staged.identity.sessionId === session.sessionId && ownsSource(session) && staged.identity.revision === session.revision
          ? { ...session, previewState: "paused", diagnostic: "The draft did not produce a molecular structure. The last valid structure is still shown." }
          : session);
        return;
      }
      stagingWindowsRef.current.delete(event.source as WindowProxy);
      const source = event.source as Window, session = sessionsRef.current[staged.path];
      const matchesCandidate = () => {
        const current = sessionsRef.current[staged.path], snapshot = adapter.getSnapshot();
        const candidate = snapshot.slots[snapshot.activeSlot === "primary" ? "secondary" : "primary"];
        return current?.sessionId === staged.identity.sessionId && current.revision === staged.identity.revision && ownsSource(current)
          && adaptersRef.current.get(staged.path) === adapter && candidate?.identity?.requestId === staged.identity.requestId;
      };
      if (!session || !matchesCandidate()) return;
      const pending = session.geometryReload ? { controller: new AbortController(), isCurrent: matchesCandidate } : null;
      if (pending) { cancelGeometryPreview(session.documentId); geometryRequestsRef.current.set(session.documentId, pending); }
      void (async () => {
        if (pending) {
          if (!session.geometryBinding) throw new Error("Read the current Geometry before changing atoms.");
          // The old owner may have undergone native Undo while the candidate loaded.
          // Recheck the SAME receipt immediately before publication; never reacquire it.
          await requestViewerAction(session.documentId, { type: "update_geometry", label: "Geometry", text: session.lastValidContent,
            lease: session.geometryBinding.lease, notify: false }, 15_000, pending.controller.signal, { target: session.geometryBinding.target });
          if (!session.topology) throw new Error("The prepared topology scene is unavailable.");
          await session.topology.validate(matchesCandidate, pending.controller.signal);
          if (pending.controller.signal.aborted || geometryRequestsRef.current.get(session.documentId) !== pending) return;
        }
        if (!matchesCandidate()) return;
        updateSession(staged.path, current => current.geometryReload ? { ...current,
          geometryFrame: { frame: staged.frame, source, identity: staged.identity,
            src: staged.frame.getAttribute("src"), srcdoc: staged.frame.getAttribute("srcdoc"), promoted: false } } : current);
        const result = await adapter.ready(staged.identity);
        if (result.status !== "promoted") return;
        const promoted = sessionsRef.current[staged.path];
        if (!promoted || promoted.sessionId !== session.sessionId || promoted.revision !== staged.identity.revision || !ownsSource(promoted)) return;
        session.topology?.accepted();
        if (session.topology) rememberViewerAtomSelection(session.documentId, { atoms: session.topology.selection.length,
          atomIdentities: session.topology.selection.map(sourceIndex => ({ sourceIndex })) });
        updateSession(staged.path, current => current.sessionId === staged.identity.sessionId && ownsSource(current) && current.revision === staged.identity.revision
          ? { ...current, previewState: "current", lastValidRevision: staged.identity.revision, lastValidContent: current.content, diagnostic: null } : current);
      })().catch(error => {
        if (!matchesCandidate() || pending?.controller.signal.aborted) return;
        adapter.reject(staged.identity);
        updateSession(staged.path, current => ({ ...current, geometryReceiptRevoked: Boolean(pending), previewState: "paused", diagnostic: error instanceof Error ? error.message : String(error) }));
      }).finally(() => {
        if (pending && geometryRequestsRef.current.get(session.documentId) === pending) geometryRequestsRef.current.delete(session.documentId);
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [cancelGeometryPreview, updateSession]);

  const save = useCallback(async (document: ViewerDocument) => {
    if (closingDocumentIdsRef.current.has(document.id)) return;
    const session = sessionsRef.current[document.path];
    if (!session?.dirty || session.documentId !== document.id || !ownsSource(session) || session.saveDisabledReason || savingPathsRef.current.has(document.path)) return;
    if (!isTauriRuntime()) {
      if (new TextEncoder().encode(session.content).byteLength > SOURCE_EDIT_LIMIT) {
        updateSession(document.path, current => ({ ...current, diagnostic: "Draft exceeds the 3 MB editing limit." }));
        return;
      }
      // A browser download is a copy, never a write to the opened source. Keep
      // baseContent and dirty intact so closing still protects the local draft.
      const stem = safeExportFileName(session.title).replace(/\.[^.]+$/u, "").slice(0, 100);
      const downloadError = "Could not download the draft. Try Save copy again.";
      try {
        downloadTextFile(`${stem || "structure"}.${session.extension}`, session.content);
        updateSession(document.path, current => current.diagnostic === downloadError ? { ...current, diagnostic: null } : current);
      } catch { updateSession(document.path, current => ({ ...current, diagnostic: downloadError })); }
      return;
    }
    if (document.virtual) {
      const stem = safeExportFileName(session.title).replace(/\.[^.]+$/u, "").slice(0, 100);
      const defaultPath = `${stem || "structure"}.${session.extension}`;
      savingPathsRef.current.add(document.path);
      updateSession(document.path, (current) => ({ ...current, saving: true }));
      try {
        const outputPath = await saveDialog({
          defaultPath,
          filters: [{ name: session.extension.toUpperCase(), extensions: [session.extension] }],
        });
        if (!outputPath) return;
        await invoke<string>("save_text_as", {
          text: session.content,
          outputPath,
          sourcePath: null,
        });
        updateSession(document.path, (current) => current.sessionId !== session.sessionId || !ownsSource(current) ? current : ({
          ...current,
          baseContent: session.content,
          dirty: current.content !== session.content,
          diagnostic: null,
        }));
      } catch (error) {
        updateSession(document.path, (current) => current.sessionId !== session.sessionId ? current : ({
          ...current,
          diagnostic: error instanceof Error ? error.message : String(error),
        }));
      } finally {
        savingPathsRef.current.delete(document.path);
        updateSession(document.path, (current) => current.sessionId !== session.sessionId ? current : ({ ...current, saving: false }));
      }
      return;
    }
    if (!session.handleId || !session.expectedRevision) return;
    const isCurrentSource = () => sessionsRef.current[document.path]?.sessionId === session.sessionId
      && ownsSource(sessionsRef.current[document.path]);
    savingPathsRef.current.add(document.path);
    updateSession(document.path, (current) => ({ ...current, saving: true }));
    try {
      if (session.previewState !== "current" || session.lastValidRevision !== session.revision) {
        const confirmed = isTauriRuntime()
          ? await confirmDialog("The current draft has not produced a valid preview. Save it anyway?", {
            title: "Unverified Source Draft",
            kind: "warning",
            okLabel: "Save Anyway",
            cancelLabel: "Cancel",
          })
          : window.confirm("The current draft has not produced a valid preview. Save it anyway?");
        if (!confirmed || !isCurrentSource()) return;
      }
      const persist = (overwriteConfirmedRevision: FileRevision | null) => {
        if (!isCurrentSource()) throw new DOMException("The source changed while saving.", "AbortError");
        if (sessionsRef.current[document.path]?.revision !== session.revision) throw new Error("The draft changed while saving. Save again.");
        return invoke<NativeSaveResult>("save_source_document", {
          request: {
            handleId: session.handleId,
            content: session.content,
            expectedRevision: session.expectedRevision,
            overwriteConfirmedRevision,
          },
        });
      };
      const applySavedRevision = (revision: FileRevision) => {
        const store = useMoleculeStore.getState();
        const saved = store.documents.find(candidate => candidate.id === document.id);
        if (saved?.recoveryPath) {
          const { recoveryPath: _recoveryPath, ...currentSource } = saved;
          store.replaceDocument(saved.id, currentSource);
        }
        updateSession(document.path, (current) => current.sessionId !== session.sessionId || !ownsSource(current) ? current : ({
          ...current,
          expectedRevision: revision,
          baseContent: session.content,
          dirty: current.content !== session.content,
          diagnostic: null,
        }));
      };
      try {
        const result = await persist(null);
        applySavedRevision(result.revision);
      } catch (error) {
        if (!isCurrentSource()) return;
        const sourceError = parseNativeSourceError(error);
        const conflictRevision = sourceError?.code === "source_conflict" ? sourceError.details?.actualRevision : undefined;
        if (conflictRevision) {
          if (sessionsRef.current[document.path]?.revision !== session.revision) {
            updateSession(document.path, (current) => ({ ...current, diagnostic: "The draft changed while saving. Save again to resolve the disk conflict." }));
            return;
          }
          const overwrite = await confirmDialog(
            "The source changed on disk after editing began. Overwrite those external changes with this draft?",
            { title: "Source Changed on Disk", kind: "warning", okLabel: "Overwrite", cancelLabel: "Cancel" },
          );
          if (!isCurrentSource()) return;
          if (overwrite) {
            try {
              const result = await persist(conflictRevision);
              applySavedRevision(result.revision);
              return;
            } catch (retryError) {
              error = retryError;
            }
          } else {
            updateSession(document.path, (current) => ({ ...current, diagnostic: "The file changed on disk. Your draft remains unsaved." }));
            return;
          }
        }
        if (!isCurrentSource()) return;
        const finalSourceError = parseNativeSourceError(error);
        if (finalSourceError?.code === "source_commit_uncertain") {
          try {
            const result = await invoke<NativeSaveResult>("reconcile_source_commit", { request: { handleId: session.handleId } });
            applySavedRevision(result.revision);
            return;
          } catch (reconcileError) {
            error = reconcileError;
          }
        }
        if (!isCurrentSource()) return;
        updateSession(document.path, (current) => current.sessionId !== session.sessionId || !ownsSource(current) ? current : ({ ...current, diagnostic: parseNativeSourceError(error)?.message ?? (error instanceof Error ? error.message : String(error)) }));
      }
    } finally {
      savingPathsRef.current.delete(document.path);
      updateSession(document.path, (current) => current.sessionId === session.sessionId ? { ...current, saving: false } : current);
    }
  }, [updateSession]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
      if (!activeDocument || !sessionsRef.current[activeDocument.path]?.editable) return;
      event.preventDefault();
      void save(activeDocument);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeDocument, save]);

  const hasUnsavedOrSavingSessions = Object.values(sessions).some((session) => session.dirty || session.saving);
  const getWindowDirtySnapshot = useCallback(() => {
    const unsafeSessions = Object.values(sessionsRef.current)
      .map((session) => ({
        path: session.path,
        revision: session.revision,
        dirty: session.dirty,
        saving: session.saving || savingPathsRef.current.has(session.path) || closingDocumentIdsRef.current.has(session.documentId),
      }))
      .filter((session) => session.dirty || session.saving)
      .sort((left, right) => left.path.localeCompare(right.path));
    const signature = JSON.stringify(unsafeSessions);
    if (signature !== dirtySnapshotRef.current.signature) {
      dirtySnapshotRef.current = {
        signature,
        revision: dirtySnapshotRef.current.revision + 1,
      };
    }
    return {
      dirty: unsafeSessions.length > 0,
      revision: dirtySnapshotRef.current.revision,
      closeTransitionActive: unsafeSessions.some((session) => session.saving),
    };
  }, []);

  const confirmCloseWindow = useCallback(async () => {
    const closeOwners = [...new Set(Object.values(sessionsRef.current).map(session => session.documentId))].map(captureSourceCloseOwner);
    const savingCount = Object.values(sessionsRef.current).filter(
      (session) => session.saving || savingPathsRef.current.has(session.path) || closingDocumentIdsRef.current.has(session.documentId),
    ).length;
    if (savingCount > 0) {
      const text = savingCount === 1
        ? "A source file is still being saved. Wait for it to finish before closing."
        : `${savingCount} source files are still being saved. Wait for them to finish before closing.`;
      if (isTauriRuntime()) {
        await messageDialog(text, { title: "Save in Progress", kind: "info" });
      } else {
        window.alert(text);
      }
      return false;
    }
    const retired = Object.values(sessionsRef.current).filter(session => session.dirty && !ownsSource(session));
    if (retired.length) return recoverRetiredSessions(retired);
    const dirtyCount = Object.values(sessionsRef.current).filter((session) => session.dirty).length;
    if (dirtyCount === 0) return true;
    const text = dirtyCount === 1
      ? "Discard the unsaved source edit and close this window?"
      : `Discard unsaved source edits in ${dirtyCount} documents and close this window?`;
    const confirmed = isTauriRuntime() ? await confirmDialog(text, {
      title: "Unsaved Source Changes",
      kind: "warning",
      okLabel: "Discard",
      cancelLabel: "Cancel",
    }) : window.confirm(text);
    if (!confirmed || !closeOwners.every(current => current())) return false;
    try {
      for (const session of Object.values(sessionsRef.current)) await session.checkpoint?.discard(() => closeOwners.every(current => current()));
      return closeOwners.every(current => current());
    } catch (error) { if (closeOwners.every(current => current())) pushErrorStatus(error, "Discard browser draft"); return false; }
  }, [pushErrorStatus, recoverRetiredSessions]);

  useEffect(() => {
    if (!hasUnsavedOrSavingSessions || isTauriRuntime()) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedOrSavingSessions]);

  useEffect(() => () => {
    topologyLifetime.current = Symbol();
    operationTokensRef.current.clear();
    openingSourceTokensRef.current.clear();
    for (const pending of geometryRequestsRef.current.values()) pending.controller.abort();
    geometryRequestsRef.current.clear();
    for (const timer of timersRef.current.values()) window.clearTimeout(timer);
    for (const adapter of adaptersRef.current.values()) adapter.dispose();
  }, []);

  const closeDocuments = useCallback(async (documentIds: string[], transferred = false) => {
    const wanted = new Set(documentIds);
    if (!wanted.size) return true;
    if (documentIds.some(id => closingDocumentIdsRef.current.has(id))) return false;
    const recoveryActions = { beginEditing, sessionForDocument: (document: ViewerDocument | null) => document ? sessionsRef.current[document.path] ?? null : null, applyPreview: preparePreview };
    const admissionOwners = [...wanted].map(captureSourceCloseOwner);
    try {
      for (const document of useMoleculeStore.getState().documents.filter(document => wanted.has(document.id))) {
        await recoverBrowserSource(document, recoveryActions, () => admissionOwners.every(current => current()));
      }
    } catch (error) { pushErrorStatus(error, "Recover source draft"); return false; }
    if (!admissionOwners.every(current => current()) || documentIds.some(id => closingDocumentIdsRef.current.has(id))) return false;
    const targets = Object.values(sessionsRef.current).filter((session) => wanted.has(session.documentId));
    const closeOwners = [...wanted].map(captureSourceCloseOwner);
    const canClose = () => closeOwners.every(current => current());
    if (targets.some((session) => session.saving || savingPathsRef.current.has(session.path))) {
      const text = "This source is still being saved. Wait for it to finish before closing the document.";
      try {
        if (isTauriRuntime()) await messageDialog(text, { title: "Save in Progress", kind: "info" });
        else window.alert(text);
      } catch (error) {
        pushErrorStatus(error, "Close source");
      }
      return false;
    }
    // The asynchronous confirmation is part of the close transition. Keep its
    // draft stable and reject overlapping saves/closes until Cancel or release.
    for (const id of wanted) closingDocumentIdsRef.current.add(id);
    let releaseConfirmation: (() => void) | undefined;
    try {
      const retired = targets.filter(session => session.dirty && !ownsSource(session));
      if (retired.length) return await recoverRetiredSessions(retired);
      const dirtyCount = targets.filter((session) => session.dirty).length;
      if (dirtyCount > 0 && !transferred) {
        const text = dirtyCount === 1
          ? "Discard the unsaved source edit and close this document?"
          : `Discard unsaved source edits in ${dirtyCount} documents and close them?`;
        const browserPrompt = isTauriRuntime() ? null : requestCloseConfirmation(dirtyCount === 1
          ? `Discard unsaved changes to “${targets.find(session => session.dirty)!.title}” and close this document?` : text);
        releaseConfirmation = browserPrompt?.release;
        const confirmed = browserPrompt ? await browserPrompt.result
          : await confirmDialog(text, { title: "Unsaved Source Changes", kind: "warning", okLabel: "Discard", cancelLabel: "Cancel" });
        if (!confirmed || !canClose()) return false;
      }
      if (!canClose()) return false;
      for (const id of wanted) { openingSourceTokensRef.current.delete(id); cancelGeometryPreview(id); }
      if (isTauriRuntime()) {
        await invoke("close_opened_source_documents", { documentIds: [...wanted] });
      }
      if (!canClose()) return false;
      for (const session of targets) {
        await session.checkpoint?.discard(canClose);
        if (!canClose()) return false;
        const timer = timersRef.current.get(session.path);
        if (timer !== undefined) window.clearTimeout(timer);
        timersRef.current.delete(session.path);
        adaptersRef.current.get(session.path)?.dispose();
        adaptersRef.current.delete(session.path);
        clearStagingWindows(session.path);
        if (session.handleId && !isTauriRuntime()) {
          void invoke("close_source_edit_session", { request: { handleId: session.handleId } }).catch(() => {});
        }
      }
      commitSessions((current) => Object.fromEntries(
        Object.entries(current).filter(([, session]) => !wanted.has(session.documentId)),
      ));
      // Invalidate pending edits even when no source session has opened.
      for (const id of wanted) operationTokensRef.current.delete(id);
      return true;
    } catch (error) {
      pushErrorStatus(error, "Close source");
      return false;
    } finally {
      releaseConfirmation?.();
      for (const id of wanted) closingDocumentIdsRef.current.delete(id);
    }
  }, [preparePreview, beginEditing, cancelGeometryPreview, clearStagingWindows, commitSessions, pushErrorStatus, recoverRetiredSessions, requestCloseConfirmation]);

  const checkpointActions = useMemo(() => ({ beginEditing, applyPreview: preparePreview,
    sessionForDocument: (document: ViewerDocument | null) => document ? sessionsRef.current[document.path] ?? null : null,
  }), [beginEditing, preparePreview]);
  useBrowserSourceRecovery(activeDocument, checkpointActions, pushErrorStatus);

  const beginTransfer = useCallback((document: ViewerDocument): SourceEditingTransfer | null => {
    const session = sessionsRef.current[document.path];
    if (closingDocumentIdsRef.current.has(document.id) || openingSourceTokensRef.current.has(document.id)
      || session?.saving || savingPathsRef.current.has(document.path)) throw new Error("Wait for source editing to finish before moving this tab.");
    closingDocumentIdsRef.current.add(document.id);
    if (!session) return null;
    return { path: session.path, content: session.content, baseContent: session.baseContent,
      viewState: captureSourceEditorView(session.path),
      expectedRevision: session.expectedRevision ? { ...session.expectedRevision } : null };
  }, []);

  const finishTransfer = useCallback(async (document: ViewerDocument, committed: boolean) => {
    if (!closingDocumentIdsRef.current.delete(document.id)) return false;
    return committed ? closeDocuments([document.id], true) : true;
  }, [closeDocuments]);

  const receiveTransfer = useCallback(async (document: ViewerDocument, snapshot: SourceEditingTransfer) => {
    if (snapshot.path !== document.path || sessionsRef.current[document.path]) throw new Error("This source is already being edited in the receiving window.");
    await beginEditing(document);
    const session = sessionsRef.current[document.path];
    if (!session) throw new Error("The receiving window could not open source editing.");
    updateSession(document.path, current => ({ ...current, content: snapshot.content,
      viewState: snapshot.viewState,
      baseContent: snapshot.baseContent, expectedRevision: snapshot.expectedRevision,
      dirty: snapshot.content !== snapshot.baseContent, revision: current.revision + 1,
      previewState: "manual", diagnostic: null }));
  }, [beginEditing, updateSession]);

  return useMemo(() => ({
    recovery, closeConfirmation,
    // Async callers must see updates made since their render.
    sessionForDocument: (document: ViewerDocument | null) => {
      if (!document) return null;
      const session = sessionsRef.current[document.path];
      return session?.documentId === document.id && ownsSource(session) ? session : null;
    },
    ownsCurrentSourceFrame: (document: ViewerDocument, frame: HTMLIFrameElement) => {
      if (closingDocumentIdsRef.current.has(document.id)) return false;
      const session = sessionsRef.current[document.path];
      if (!session) return true;
      if (session.documentId !== document.id || !ownsSource(session) || !session.editable || session.lastValidRevision !== session.revision) return false;
      const snapshot = adaptersRef.current.get(document.path)?.getSnapshot();
      const active = snapshot?.slots[snapshot.activeSlot];
      if (!active) return false;
      const identity = active.identity;
      // The initial scene has no request identity. An acknowledged in-place
      // update keeps this runtime; staged replacements carry their own identity.
      if (!identity) return !frame.dataset.sourcePreviewRequestId && !frame.dataset.sourcePreviewRevision;
      return identity.documentId === document.id && identity.sessionId === session.sessionId
        && frame.dataset.sourcePreviewRequestId === identity.requestId
        && frame.dataset.sourcePreviewRevision === String(identity.revision);
    },
    captureOperation,
    beginEditing,
    prepareGeometryTopology,
    updateDraft,
    applyPreview: (document: ViewerDocument) => preparePreview(document),
    save,
    stagingLoaded,
    closeDocuments,
    confirmCloseWindow,
    getWindowDirtySnapshot,
    hasUnsavedOrSavingSessions,
    beginTransfer, finishTransfer, receiveTransfer,
  }), [beginEditing, captureOperation, closeDocuments, confirmCloseWindow, recovery, closeConfirmation, getWindowDirtySnapshot, hasUnsavedOrSavingSessions, prepareGeometryTopology, preparePreview, save, sessions, stagingLoaded, updateDraft, beginTransfer, finishTransfer, receiveTransfer]);
}
