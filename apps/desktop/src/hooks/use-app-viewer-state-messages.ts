import { activeViewerIframeForDocument, isReadOnlyViewerMessageSource } from "../lib/viewer-bridge";
import { useCallback } from "react";
import type { StructureOverlayMode, ViewerLigandSelection } from "../components/types";
import type { ViewerDocument, ViewerPreferences } from "../types";
import type { DockTabKind } from "../lib/dock";
import { computeInteractionDiagram, readDiagramRequest, requestInteractionsLigand } from "../lib/interaction-diagram";
import { updateHostedMcpSelectionContext } from "../lib/hosted-mcp-widget";
import { rememberViewerAtomSelection } from "../lib/workbench/selection";
import { openWorkbenchDialog } from "../lib/workbench/dialog-store";
import { readMeasurementRequest, readXyzMeasurementAtoms } from "../lib/workbench/measurement-request";
import { requestGeometryFocus } from "../lib/workbench/geometry-focus";
import { geometryPanelAvailable } from "../lib/geometry-editing";
import { structureEditAvailable } from "../lib/workbench/graph-draft";
import { sourceExtension } from "../lib/science-session/state";
import { isViewerFrameVisible } from "../lib/viewer-frame-visibility";
import { structureStoryFromViewerMessage, type StructureStory } from "../lib/structure-story";
import { rendererViewReloadOptions } from "../lib/renderer-view-state";
import { dockCameraRestore } from "../lib/dock-camera-transfer";
import { postMessageToViewerSource } from "../lib/viewer-bridge";
import { openSmartsSelect } from "../lib/workbench/select-commands";
import { useViewerRuntimeStore } from "../stores/viewer-runtime-store";

type ViewerStateMessageBody = Record<string, unknown> | null | undefined;
type SetViewerLigandSelections = (
  updater: (
    previous: Record<string, ViewerLigandSelection | null>,
  ) => Record<string, ViewerLigandSelection | null>,
) => void;
type SetStructureOverlayModes = (
  updater: (
    previous: Record<string, StructureOverlayMode>,
  ) => Record<string, StructureOverlayMode>,
) => void;
type SetStructureStories = (
  updater: (
    previous: Record<string, StructureStory | null>,
  ) => Record<string, StructureStory | null>,
) => void;

// The viewer lists every selected xyzrender item so the animation inspector can
// render them as a batch; one or zero selected items send an empty list.
function dispatchXyzrenderSelection(body: Record<string, unknown>) {
  const selection = Array.isArray(body.selection) ? body.selection : [];
  const items = selection.length <= 500 ? selection.filter((item): item is Record<string, unknown> =>
    Boolean(item) && typeof item === "object" && typeof item.itemId === "string" && typeof item.path === "string") : [];
  window.dispatchEvent(new CustomEvent("burette:xyzrender-selection", {
    detail: { documentId: body.documentId, items: items.map(item => ({ ...item, previewSvg: "" })) },
  }));
}

type UseAppViewerStateMessagesOptions = {
  ownsCurrentSourceFrame: (document: ViewerDocument, frame: HTMLIFrameElement) => boolean;
  updateDirtyGridDocument: (documentId: string, dirty: boolean) => void;
  activeDocument: ViewerDocument | null;
  addDocuments: (documents: ViewerDocument[]) => void;
  documents: ViewerDocument[];
  openCommandPalette: () => void;
  openDockTab: (area: "right", kind: DockTabKind) => void;
  toggleDockTab: (area: "right", kind: DockTabKind) => void;
  setPreference: <K extends keyof ViewerPreferences>(key: K, value: ViewerPreferences[K]) => void;
  setViewerLigandSelections: SetViewerLigandSelections;
  setStructureOverlayModes: SetStructureOverlayModes;
  setStructureStories: SetStructureStories;
  toggleSidebar: () => void;
  toggleDock: (area: "right" | "bottom") => void;
};

type XyzrenderPresetOption = {
  value: string;
  label: string;
};

function bodyString(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function useAppViewerStateMessages({
  ownsCurrentSourceFrame,
  updateDirtyGridDocument,
  activeDocument,
  addDocuments,
  documents,
  openCommandPalette,
  openDockTab,
  toggleDockTab,
  setPreference,
  setViewerLigandSelections,
  setStructureOverlayModes,
  setStructureStories,
  toggleSidebar,
  toggleDock,
}: UseAppViewerStateMessagesOptions) {
  const handleViewerStateMessage = useCallback((sourceName: unknown, body: ViewerStateMessageBody, eventSource: MessageEventSource | null) => {
    if (sourceName === "burette-viewer" && body?.type === "editMeasurementCoordinate") {
      // Only the active, editable frame of the active graph document can open its own measurement.
      const request = readMeasurementRequest(body.measurement);
      const frame = activeDocument ? activeViewerIframeForDocument(activeDocument.id, "molstar") : null;
      const extension = activeDocument ? sourceExtension(activeDocument) : null;
      const xyzAtoms = readXyzMeasurementAtoms(body.measurement);
      const ownFrame = Boolean(eventSource && activeDocument && frame && activeDocument.id === body.documentId
        && frame.contentWindow === eventSource && !isReadOnlyViewerMessageSource(eventSource) && ownsCurrentSourceFrame(activeDocument, frame));
      if (xyzAtoms && ownFrame && extension === "xyz" && geometryPanelAvailable(activeDocument)) {
        requestGeometryFocus(activeDocument!.id, xyzAtoms);
        openDockTab("right", "geometry");
        return true;
      }
      if (request && eventSource && activeDocument && frame && activeDocument.id === body.documentId && structureEditAvailable(activeDocument)
        && (extension === "sd" ? "sdf" : extension) === request.sourceFormat
        && frame.contentWindow === eventSource && !isReadOnlyViewerMessageSource(eventSource) && ownsCurrentSourceFrame(activeDocument, frame)) {
        openWorkbenchDialog({
          kind: "measurement",
          document: activeDocument,
          measurement: { ...request, frameSource: eventSource, requestId: crypto.randomUUID() },
        });
      }
      return true;
    }
    if (sourceName === "burette-viewer" && body?.type === "selectBySmarts") {
      // The frame identifies the document; its runtime id can differ from the shell's.
      const document = documents.find(document => activeViewerIframeForDocument(document.id, "molstar")?.contentWindow === eventSource);
      if (document) openSmartsSelect(document);
      return true;
    }
    if (sourceName === "burette-viewer" && body?.type === "rendererViewStateRequest") {
      const document = documents.find(document => document.id === body.documentId);
      if (document && typeof body.requestId === "string" && body.requestId.length <= 128) {
        const dockView = dockCameraRestore(eventSource, document.id);
        postMessageToViewerSource(eventSource, { source: "burette-host", body: {
          type: "rendererViewStateResponse", documentId: document.id, requestId: body.requestId,
          // A new scene archive is authoritative; an older source-file camera
          // must not overwrite it. Later remounts retain this archive's edits.
          viewState: dockView?.viewState ?? rendererViewReloadOptions(document.recoveryPath ?? document.path).rendererViewState,
          sourceViewport: dockView?.sourceViewport,
        } });
      }
      return true;
    }
    if (sourceName === "burette-viewer" && body?.type === "toggleRightDock" && window.BuretteMcpWorkspace
      && activeDocument && activeViewerIframeForDocument(activeDocument.id, "molstar")?.contentWindow === eventSource) {
      toggleDock("right");
      return true;
    }
    if (sourceName === "burette-viewer" && body?.type === "structureDirtyChanged") {
      const documentId = bodyString(body.documentId);
      if (documentId && !isReadOnlyViewerMessageSource(eventSource)
        && activeViewerIframeForDocument(documentId, "molstar")?.contentWindow === eventSource
        && documents.some((document) => document.id === documentId)) {
        updateDirtyGridDocument(documentId, body.dirty === true);
      }
      return true;
    }
    if ((sourceName === "burette-viewer" || sourceName === "burette-grid") && body?.type === "openCommandPalette") {
      openCommandPalette();
      return true;
    }

    if ((sourceName === "burette-viewer" || sourceName === "burette-grid") && body?.type === "toggleSidebar") {
      toggleSidebar();
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "setTheme") {
      const theme = body.value === "auto" || body.value === "light" || body.value === "dark" ? body.value : null;
      if (theme) setPreference("theme", theme);
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "xyzrenderAtomSelection") {
      if (Array.isArray(body.selections) && body.selections.length <= 32) window.dispatchEvent(new CustomEvent("burette:xyzrender-atom-selection", { detail: body.selections }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "xyzrenderItemRemoved") {
      if (body.documentId === activeDocument?.id && typeof body.itemId === "string") window.dispatchEvent(new CustomEvent("burette:xyzrender-item-removed", { detail: body }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "xyzrenderActiveItem") {
      if (body.documentId === activeDocument?.id && typeof body.itemId === "string" && typeof body.path === "string" && typeof body.previewSvg === "string" && body.previewSvg.length <= 2_000_000) {
        dispatchXyzrenderSelection(body);
        window.dispatchEvent(new CustomEvent("burette:xyzrender-active-item", { detail: body }));
      }
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "xyzrenderSelection") {
      if (body.documentId === activeDocument?.id) dispatchXyzrenderSelection(body);
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "openXyzrenderAnimation") {
      if (typeof body.path === "string" && typeof body.previewSvg === "string" && body.previewSvg.length <= 2_000_000) {
        openDockTab("right", "xyzrender");
        dispatchXyzrenderSelection(body);
        window.dispatchEvent(new CustomEvent("burette:xyzrender-animation", { detail: body }));
      }
      return true;
    }

    // The frame identifies the document; its runtime id can differ from the shell's.
    // A click on the map in the ligand card shows that ligand's map in the dock.
    if (sourceName === "burette-viewer" && body?.type === "openInteractionsPanel") {
      const document = documents.find(document => activeViewerIframeForDocument(document.id, "molstar")?.contentWindow === eventSource);
      if (document && typeof body.ligand === "string") requestInteractionsLigand(document.id, body.ligand);
      openDockTab("right", "interactions");
      return true;
    }

    // The ligand card's map asks for its diagram.
    if (sourceName === "burette-viewer" && body?.type === "interactionDiagramRequest") {
      const document = documents.find(document => activeViewerIframeForDocument(document.id, "molstar")?.contentWindow === eventSource);
      const request = readDiagramRequest({ type: "diagram-request", id: body.requestId, ligand: body.ligand, rules: body.rules });
      if (document && request) {
        void computeInteractionDiagram(document.path, request).then(({ id, ...answer }) => {
          postMessageToViewerSource(eventSource, { source: "burette-host", body: { type: "interactionDiagram", requestId: id, ...answer } });
        });
      }
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "openXyzrenderInspector") {
      toggleDockTab("right", "xyzrender");
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "openTrajectorySmoothing") {
      const documentId = bodyString(body.documentId);
      if (documentId) useViewerRuntimeStore.getState().requestTrajectorySmoothingToggle(documentId);
      openDockTab("right", "inspector");
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "trajectorySmoothingChanged") {
      window.dispatchEvent(new CustomEvent("burette:trajectory-smoothing-changed", { detail: body }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "trajectoryFrameChanged") {
      window.dispatchEvent(new CustomEvent("burette:trajectory-frame-changed", { detail: body }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "sdfContextChanged") {
      window.dispatchEvent(new CustomEvent("burette:sdf-context-changed", { detail: body }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "molstarCapabilitiesChanged") {
      window.dispatchEvent(new CustomEvent("burette:molstar-capabilities-changed", { detail: body }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "molstarEditHistoryChanged") {
      window.dispatchEvent(new CustomEvent("burette:molstar-edit-history-changed", {
        detail: { ...body, frameSource: eventSource },
      }));
      return true;
    }

    if (sourceName === "burette-viewer" && (
      body?.type === "structureStoryChanged"
      || body?.type === "openStructureStory"
      || body?.type === "mvsStoryChanged"
    )) {
      const story = structureStoryFromViewerMessage(body);
      if (!story) return true;
      setStructureStories((previous) => ({ ...previous, [story.documentId]: story }));
      // Receiving Story metadata must not change the user's panel layout.
      if (body.type === "openStructureStory") {
        if (story.source === "mvs") toggleDockTab("right", "story");
        else openDockTab("right", "story");
      }
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "selectionChanged") {
      const documentId = bodyString(body.documentId);
      if (!documentId) return true;
      const selection = body.selection && typeof body.selection === "object"
        ? body.selection as Record<string, unknown>
        : null;
      const document = documents.find(document => document.id === documentId);
      const frame = document ? activeViewerIframeForDocument(documentId, "molstar") : null;
      if (document && frame && isViewerFrameVisible(frame) && frame.contentWindow === eventSource
        && !isReadOnlyViewerMessageSource(eventSource) && ownsCurrentSourceFrame(document, frame)) {
        rememberViewerAtomSelection(documentId, selection);
      }
      updateHostedMcpSelectionContext(selection, documentId);
      const atomCount = selection?.atoms == null ? null : Number(selection.atoms);
      setViewerLigandSelections((previous) => ({
        ...previous,
        [documentId]: selection?.selector ? {
          documentId,
          label: String(selection.label || "Selected ligand"),
          value: String(selection.value || ""),
          selector: selection.selector as ViewerLigandSelection["selector"],
          atoms: atomCount !== null && Number.isFinite(atomCount) && atomCount > 0
            ? Math.min(1_000_000, Math.trunc(atomCount))
            : null,
        } : null,
      }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "sceneActionsApplied") {
      void window.BuretteHostedAppBridge?.updateScene(body.report);
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "structureOverlayModeChanged") {
      const documentId = bodyString(body.documentId);
      if (!documentId) return true;
      const mode: StructureOverlayMode = body.mode === "all" ? "all" : "single";
      setStructureOverlayModes((previous) => ({ ...previous, [documentId]: mode }));
      return true;
    }

    if (sourceName === "burette-viewer" && body?.type === "rendererChanged") {
      const documentId = bodyString(body.documentId);
      const targetDocument = (documentId
        ? documents.find((document) => document.id === documentId)
        : null) ?? activeDocument;
      const renderer = body.renderer === "xyzrender-external" ? "xyzrender-external" : body.renderer === "molstar" ? "molstar" : null;
      if (targetDocument && renderer) {
        const presetOptions = body.presetOptions as XyzrenderPresetOption[] | null | undefined;
        addDocuments([{
          ...targetDocument,
          renderer,
          xyzrenderControls: body.controls ?? targetDocument.xyzrenderControls ?? null,
          xyzrenderPreset: typeof body.preset === "string" ? body.preset : targetDocument.xyzrenderPreset ?? null,
          xyzrenderPresetOptions: presetOptions
            ?.filter((option): option is XyzrenderPresetOption => Boolean(option?.value && option?.label))
            ?? targetDocument.xyzrenderPresetOptions
            ?? null,
        }]);
      }
      return true;
    }

    return false;
  }, [activeDocument, addDocuments, documents, openCommandPalette, openDockTab, toggleDockTab, ownsCurrentSourceFrame, setPreference, setStructureOverlayModes, setStructureStories, setViewerLigandSelections, toggleSidebar, toggleDock, updateDirtyGridDocument]);

  return { handleViewerStateMessage };
}
