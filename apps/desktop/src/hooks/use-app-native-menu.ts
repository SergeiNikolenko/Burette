import { openAlphaFoldSearch } from "../stores/ui-store";
import { adjacentMainTabId } from "../stores/molecule-store";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm as confirmDialog, message as messageDialog } from "@tauri-apps/plugin-dialog";
import type { ShellActions, ShellViewState, StructureViewerAction } from "../components/types";
import { reopenClosedTab } from "../components/workspace-panes/pane-actions";
import { checkpointNativePopoutForExit } from "../components/workspace-panes/native-scene-window";
import { nativeWindowTransferBusy } from "../lib/window-transfer";
import { journalAction } from "../lib/action-journal";
import { canInspectConformerEnsemble } from "../lib/conformer-ensemble";
import { isMolstarViewerExtension } from "../lib/docking-documents";
import { isKetcherImportExtension } from "../lib/drop-actions";
import {
  EXIT_PREFLIGHT_EVENT,
  EXIT_TRANSITION_RESUMED_EVENT,
  type ExitPreflightRequest,
  type GridNativeMenuState,
  type NativeMenuCommand,
  type NativeMenuState,
  nextDocumentRegistryRevision,
} from "../lib/native-menu";
import {
  fileBackedViewerDocumentPath,
  isAbsoluteNativeFilePath,
  nativeOpenDocumentPaths,
  nativeTabDocumentPaths,
} from "../lib/native-menu-paths";
import type { DerivedColumnKind } from "../lib/derived-columns";
import { nativeMenuAccelerators } from "../lib/keyboard-shortcuts";
import { openEnumerateLibrary } from "../lib/library-enumeration-task";
import { structureEditAvailable } from "../lib/workbench/graph-draft";
import { canEditIn3d, openEdit3d, subscribeEditIn3d } from "../lib/workbench/edit-3d";
import { assemblySourceFormat } from "../lib/workbench/assembly-source";
import { polymerSourceFormat } from "../lib/workbench/polymer-tool";
import { useLogicalSource } from "../lib/science-session/state";
import { useTrajectoryFrame } from "../lib/workbench/source";
import { geometryPanelAvailable } from "../lib/geometry-editing";
import { openWorkbenchDialog } from "../lib/workbench/dialog-store";
import { requestOptimizationCommand, type OptimizationCommand } from "../lib/workbench/optimization-commands";
import { toast } from "../components/ui/toast";
import { useSettingsStore } from "../stores/settings-store";
import { isTauriRuntime, trackTauriListener } from "../lib/tauri";
import { postGridCommand } from "../lib/viewer-bridge";
import { decideWindowClose } from "../lib/window-close";
import {
  resumeWindowMutations,
  sealWindowMutations,
} from "../lib/window-mutation-barrier";
import type { ViewerPreferences, ViewerReloadOptions } from "../types";
import { useMenuEvents } from "./use-menu-events";
import { requestTextFind } from "../lib/text-find";
import { isMacPlatform } from "../lib/platform";

const PROJECT_URL = "https://github.com/SergeiNikolenko/Burette";
const ADD_COLUMN_COMMAND_KINDS: Record<string, DerivedColumnKind> = {
  "collection.add-column.formula": "formula",
  "collection.add-column.smiles": "canonical-smiles",
  "collection.add-column.inchi": "inchi",
  "collection.add-column.inchikey": "inchikey",
  "collection.add-column.idcode": "idcode",
  // Transform writes a column the same way Add Column does, so it dispatches
  // through the same map rather than growing a parallel one.
  "collection.transform.largest-fragment": "largest-fragment",
  "collection.reaction.add-smiles": "reaction-smiles",
  "collection.reaction.extract-reactants": "reaction-reactants",
  "collection.reaction.extract-catalysts": "reaction-catalysts",
  "collection.reaction.extract-products": "reaction-products",
  "collection.reaction.extract-transformation": "reaction-transformation",
};
const GENERATE_3D_EXTENSIONS = new Set(["sdf", "sd", "mol", "smi", "smiles"]);
const DIRECT_XTB_EXTENSIONS = new Set(["sdf", "sd", "mol", "xyz", "pdb"]);
const CREST_OPENBABEL_EXTENSIONS = new Set(["sdf", "sd", "mol", "mol2", "pdb", "pdbqt", "ent", "cif", "mmcif", "mcif"]);
const MAX_RECENT_PATH_CHARS = 4096;
const MAX_RECENT_TITLE_CHARS = 512;

type OpenDocuments = (
  paths: string[],
  reloadOptions?: ViewerReloadOptions,
  preferences?: Partial<ViewerPreferences>,
  options?: { replace?: boolean; inActiveTab?: boolean; shouldApply?: () => boolean },
) => void | Promise<unknown>;

type UseAppNativeMenuOptions = {
  state: ShellViewState;
  actions: ShellActions;
  gridMenuState: GridNativeMenuState | null;
  openDocuments: OpenDocuments;
  getWindowDocumentDirtySnapshot: () => {
    dirty: boolean;
    gridDirty: boolean;
    sourceDirty: boolean;
    sceneDirty?: boolean;
    revision: number;
    closeTransitionActive: boolean;
  };
  confirmSourceCloseWindow: () => Promise<boolean>;
  windowDocumentDirty: boolean;
  sourceSaveEnabled: boolean;
  saveActiveSource: () => void | Promise<void>;
};

const postGridMenuCommand = postGridCommand;

async function openExternalUrl(url: string) {
  await invoke("open_external_url", { url });
}

const OPTIMIZATION_MENU_COMMANDS: Record<string, OptimizationCommand> = {
  "structure.optimize-geometry": "optimize",
  "structure.auto-optimize": "auto-optimize",
  "structure.calculate-energy": "calculate-energy",
  "structure.configure-optimization": "configure",
  "structure.freeze-atoms": "freeze",
  "structure.unfreeze-atoms": "unfreeze",
};

export function useAppNativeMenu({
  state,
  actions,
  gridMenuState,
  openDocuments,
  getWindowDocumentDirtySnapshot,
  confirmSourceCloseWindow,
  windowDocumentDirty,
  sourceSaveEnabled,
  saveActiveSource,
}: UseAppNativeMenuOptions) {
  const [pendingAnalysis, setPendingAnalysis] = useState<{ command: string; path: string; tabId: string | null; opensNewTab: boolean } | null>(null);
  const [shellEditingText, setShellEditingText] = useState(false);
  const activeDocument = state.activeDocument;
  const analysisRequestRef = useRef(0);
  const analysisTargetRef = useRef({ tabId: state.activeTabId, documentId: activeDocument?.id });
  analysisTargetRef.current = { tabId: state.activeTabId, documentId: activeDocument?.id };
  const isGrid = activeDocument?.renderer === "grid2d";
  const extension = activeDocument?.extension.trim().toLowerCase().replace(/^\./u, "") ?? "";
  const activeDocumentFileBacked = Boolean(activeDocument
    && fileBackedViewerDocumentPath(activeDocument));
  const activeDocumentReadable = activeDocumentFileBacked;
  const canOpenCollectionAnalysis = Boolean(!isGrid && activeDocumentReadable
    && (extension === "sdf" || extension === "sd"));
  const activeDocumentTabPath = state.activeTab?.location.kind === "document" && isAbsoluteNativeFilePath(state.activeTab.location.path)
    ? state.activeTab.location.path
    : null;
  const activeTextTabFileBacked = state.activeTab?.location.kind === "text-file"
    && isAbsoluteNativeFilePath(state.activeTab.location.path);
  const selectedMoleculeCount = isGrid ? gridMenuState?.selectedStructureCount ?? 0 : 0;
  const activeTabClosable = Boolean(state.activeTab && state.activeTab.location.kind !== "launcher");
  const closableTabCount = state.tabs.filter((tab) => tab.location.kind !== "launcher").length;
  const activeLigandSelection = state.viewerLigandSelection?.documentId === activeDocument?.id
    ? state.viewerLigandSelection
    : null;
  const conformerSelection: StructureViewerAction | null = activeLigandSelection ? {
    type: "focus_ligand",
    label: activeLigandSelection.label,
    selector: activeLigandSelection.selector,
  } : null;
  const hasAvailableXtb = state.xtbStatus?.installed === true;
  const canOpenInMolstar = Boolean(activeDocument && (isGrid
    ? gridMenuState?.canOpenSelectedInMolstar
    : activeDocumentReadable
      && activeDocument.renderer !== "molstar"
      && isMolstarViewerExtension(extension)));
  const canEditInKetcher = Boolean(activeDocument && (isGrid
    ? gridMenuState?.canOpenSelectedInKetcher
    : activeDocumentReadable && isKetcherImportExtension(extension)));
  const canGenerate3d = Boolean(activeDocument && (isGrid
    ? gridMenuState?.canGenerate3dForSelection
    : activeDocumentReadable && GENERATE_3D_EXTENSIONS.has(extension)));
  const crestInputReady = extension === "xyz"
    || (CREST_OPENBABEL_EXTENSIONS.has(extension)
      && state.conformerStatus?.openbabel?.installed === true);
  const canRunCrest = Boolean(activeDocument
    && !isGrid
    && activeDocumentReadable
    && crestInputReady
    && (!activeLigandSelection
      || (activeLigandSelection.atoms !== null && activeLigandSelection.atoms <= 300))
    && hasAvailableXtb
    && state.conformerStatus?.crest.installed === true);
  const canRunPrism = Boolean(activeDocument
    && !isGrid
    && activeDocumentReadable
    && canInspectConformerEnsemble(extension)
    && state.conformerStatus?.prism.installed === true);
  // Avogadro's Optimize Geometry and Calculate commands run in the panel that edits the coordinates.
  const logicalSource = useLogicalSource(activeDocument?.id ?? null);
  const activeTrajectoryFrame = useTrajectoryFrame(activeDocument?.id ?? null);
  const optimizationPanel = structureEditAvailable(activeDocument) ? "structure-edit" : geometryPanelAvailable(activeDocument) ? "geometry" : null;
  const canOptimizeGeometry = Boolean(!isGrid && optimizationPanel);
  const canEditActiveIn3d = Boolean(!isGrid && canEditIn3d(activeDocument));
  const canBuildPolymer = Boolean(!isGrid && activeDocument && polymerSourceFormat(activeDocument, logicalSource?.extension ?? activeDocument.extension) !== null);
  const canBuildAssembly = Boolean(!isGrid && activeDocument && assemblySourceFormat(activeDocument));
  const canRunXtb = Boolean(activeDocument
    && !isGrid
    && activeDocumentReadable
    && hasAvailableXtb
    && (activeLigandSelection
      ? activeLigandSelection.atoms !== null && activeLigandSelection.atoms <= 300
      : DIRECT_XTB_EXTENSIONS.has(extension)));
  const recentDocuments = useMemo(() => {
    const seenPaths = new Set<string>();
    const documents: NonNullable<NativeMenuState["recentDocuments"]> = [];
    for (const { path, title } of state.recentStructures) {
      if (!isAbsoluteNativeFilePath(path) || !path.trim() || path.length > MAX_RECENT_PATH_CHARS || seenPaths.has(path)) continue;
      seenPaths.add(path);
      documents.push({ path, title: title.slice(0, MAX_RECENT_TITLE_CHARS) });
      if (documents.length === 10) break;
    }
    return documents;
  }, [state.recentStructures]);
  const openDocumentPaths = useMemo(
    () => nativeOpenDocumentPaths(
      state.documents,
      state.textDocuments,
      nativeTabDocumentPaths(state.tabs),
    ),
    [state.documents, state.textDocuments, state.tabs],
  );
  const documentRegistryRevision = useMemo(
    () => nextDocumentRegistryRevision(),
    [openDocumentPaths],
  );

  useEffect(() => {
    let updateTimer = 0;
    const syncEditingState = () => {
      const activeElement = document.activeElement;
      const tagName = activeElement?.tagName.toLowerCase();
      setShellEditingText(activeElement instanceof HTMLElement && (
        activeElement.isContentEditable
        || tagName === "input"
        || tagName === "textarea"
        || tagName === "select"
      ));
    };
    const scheduleEditingStateSync = () => {
      if (updateTimer) window.clearTimeout(updateTimer);
      updateTimer = window.setTimeout(syncEditingState, 0);
    };
    document.addEventListener("focusin", syncEditingState, true);
    document.addEventListener("focusout", scheduleEditingStateSync, true);
    syncEditingState();
    return () => {
      if (updateTimer) window.clearTimeout(updateTimer);
      document.removeEventListener("focusin", syncEditingState, true);
      document.removeEventListener("focusout", scheduleEditingStateSync, true);
    };
  }, []);

  const nativeState = useMemo<NativeMenuState>(() => ({
    documentRegistryRevision,
    hasActiveTab: state.activeTab !== null,
    activeTabClosable,
    tabCount: state.tabs.length,
    closableTabCount,
    hasActiveFile: activeDocumentFileBacked || activeTextTabFileBacked || activeDocumentTabPath !== null,
    hasActiveDocument: activeDocument !== null,
    canExportExternalPreview: activeDocument?.renderer === "xyzrender-external",
    documentDirty: windowDocumentDirty,
    isGrid,
    canOpenCollectionAnalysis,
    sidebarOpen: state.sidebarOpen,
    rightDockOpen: state.rightDockOpen,
    bottomDockOpen: state.bottomDockOpen,
    canSave: sourceSaveEnabled
      || Boolean(isGrid && gridMenuState?.saveEnabled && gridMenuState.dirty && !activeDocument?.virtual),
    canSaveAs: Boolean(isGrid && gridMenuState?.saveEnabled && gridMenuState.hasMolecules),
    canUndo: Boolean(isGrid && gridMenuState?.canUndo),
    canRedo: Boolean(isGrid && gridMenuState?.canRedo),
    undoLabel: isGrid ? gridMenuState?.undoLabel ?? null : null,
    redoLabel: isGrid ? gridMenuState?.redoLabel ?? null : null,
    gridEditingText: Boolean(isGrid && (shellEditingText || gridMenuState?.editingText !== false)),
    gridViewMode: isGrid ? gridMenuState?.viewMode ?? null : null,
    gridPropertiesShown: Boolean(isGrid && gridMenuState?.showProperties),
    gridCardRenderer: isGrid ? gridMenuState?.cardRenderer ?? null : null,
    selectedMoleculeCount,
    selectedGridRowCount: isGrid ? gridMenuState?.selectedCount ?? 0 : 0,
    gridHasMolecules: Boolean(isGrid && gridMenuState?.hasMolecules),
    gridHasReactions: Boolean(isGrid && gridMenuState?.hasReactions),
    gridDirty: Boolean(isGrid && gridMenuState?.dirty),
    gridExportEnabled: Boolean(isGrid && gridMenuState?.exportEnabled),
    gridSelectionEnabled: Boolean(isGrid && gridMenuState?.selectionEnabled),
    gridSupportsXyzrender: Boolean(isGrid && gridMenuState?.supportsXyzrender),
    gridGenerating3d: Boolean(isGrid && gridMenuState?.generating3d),
    canOpenInMolstar,
    canEditInKetcher,
    canEditIn3d: canEditActiveIn3d,
    canBuildPolymer,
    canBuildAssembly,
    canGenerate3d,
    canRunCrest,
    canRunPrism,
    canRunXtb,
    canOptimizeGeometry,
    rgroupRuntimeAvailable: state.rgroupRuntimeAvailable,
    openDocumentPaths,
    recentDocuments: null,
  }), [activeDocument, activeTabClosable, canBuildAssembly, canBuildPolymer, canEditActiveIn3d, canEditInKetcher, canGenerate3d, canOpenInMolstar, canRunCrest, canRunPrism, canRunXtb, canOptimizeGeometry, closableTabCount, canOpenCollectionAnalysis, documentRegistryRevision, gridMenuState, isGrid, openDocumentPaths, selectedMoleculeCount, shellEditingText, sourceSaveEnabled, state.activeTab, state.rgroupRuntimeAvailable, state.bottomDockOpen, state.rightDockOpen, state.sidebarOpen, state.tabs.length, windowDocumentDirty]);
  const nativeStateRef = useRef<NativeMenuState>({ ...nativeState, recentDocuments });
  const closingWindowRef = useRef(false);
  const closeRequestInFlightRef = useRef(false);
  const exitCheckpointRef = useRef<AbortController | null>(null);
  const getWindowDocumentDirtySnapshotRef = useRef(getWindowDocumentDirtySnapshot);
  const confirmSourceCloseWindowRef = useRef(confirmSourceCloseWindow);
  nativeStateRef.current = { ...nativeState, recentDocuments };
  getWindowDocumentDirtySnapshotRef.current = getWindowDocumentDirtySnapshot;
  confirmSourceCloseWindowRef.current = confirmSourceCloseWindow;

  // The single close coordinator for this window: the title-bar close button
  // and File > Close Window both land here. Every window, including the last,
  // runs its own unsaved-changes checks. Cmd+Q owns the separate app quit flow.
  const closeCurrentWindow = useCallback(async () => {
    // A close request that is already waiting on a confirm dialog must not be
    // re-entered by a second click or shortcut.
    if (closingWindowRef.current || closeRequestInFlightRef.current) return;
    closeRequestInFlightRef.current = true;
    try {
      // A moved scene closes with its window; Move to Main Window sends it back.
      if (nativeWindowTransferBusy()) return;
      const barrier = sealWindowMutations();
      const snapshot = getWindowDocumentDirtySnapshotRef.current();
      const decision = await decideWindowClose({
        pendingCount: barrier.pendingCount,
        closeTransitionActive: snapshot.closeTransitionActive || barrier.closeTransitionActive,
        dirty: snapshot.dirty,
        gridDirty: snapshot.gridDirty || snapshot.sceneDirty === true,
        sourceDirty: snapshot.sourceDirty,
        confirm: () => confirmDialog("Discard unsaved changes and close this window?", {
          title: "Unsaved Changes",
          kind: "warning",
          okLabel: "Discard",
          cancelLabel: "Cancel",
        }),
        sourceConfirm: () => confirmSourceCloseWindowRef.current(),
        notifySaveInProgress: async () => {
          await messageDialog(
            "A document is still being saved. Wait for it to finish before closing.",
            { title: "Save in Progress", kind: "info" },
          );
        },
      });
      if (decision === "abort" || nativeWindowTransferBusy()) {
        resumeWindowMutations();
        return;
      }
      closingWindowRef.current = true;
      try {
        const closed = await invoke<boolean>("close_workspace_window");
        // false means this became the last window meanwhile and the quit flow
        // took over; it owns the window from here.
        if (!closed) closingWindowRef.current = false;
      } catch (error) {
        closingWindowRef.current = false;
        resumeWindowMutations();
        console.warn("Window close failed", error);
      }
    } catch (error) {
      closingWindowRef.current = false;
      resumeWindowMutations();
      console.warn("Window close preparation failed", error);
    } finally {
      closeRequestInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (isTauriRuntime()) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!getWindowDocumentDirtySnapshotRef.current().dirty && !nativeWindowTransferBusy()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // Settings > Keyboard shortcuts: apply overrides on launch and after each edit.
  const shortcutOverrides = useSettingsStore((store) => store.preferences.shortcutOverrides);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invoke("set_menu_accelerators", { accelerators: nativeMenuAccelerators(shortcutOverrides) }).catch((error) => {
      console.warn("Native menu shortcut sync failed", error);
    });
  }, [shortcutOverrides]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invoke("sync_native_menu", { state: nativeState }).catch((error) => {
      console.warn("Native menu state sync failed", error);
    });
  }, [nativeState]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invoke("sync_native_menu", {
      state: nativeStateRef.current,
    }).catch((error) => {
      console.warn("Native recent menu sync failed", error);
    });
  }, [recentDocuments]);

  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    return trackTauriListener(getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return;
      void invoke("sync_native_menu", { state: nativeStateRef.current }).catch((error) => {
        console.warn("Native menu focus sync failed", error);
      });
    }), "native menu focus sync");
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    return trackTauriListener(getCurrentWindow().onCloseRequested((event) => {
      // The coordinator checks unsaved edits before the native window closes.
      event.preventDefault();
      void closeCurrentWindow();
    }), "native window close guard");
  }, [closeCurrentWindow]);

  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let active = true;
    let registrationId: string | null = null;
    // Global listeners also receive requests addressed to other windows. Each
    // window must checkpoint once, otherwise repeated requests race that work.
    const listener = getCurrentWindow().listen<ExitPreflightRequest>(EXIT_PREFLIGHT_EVENT, ({ payload }) => {
      exitCheckpointRef.current?.abort();
      const checkpointController = new AbortController();
      exitCheckpointRef.current = checkpointController;
      const barrier = sealWindowMutations();
      const snapshot = getWindowDocumentDirtySnapshotRef.current();
      const transferBusy = nativeWindowTransferBusy();
      void checkpointNativePopoutForExit(checkpointController.signal).then(() => false, (error: unknown) => {
        if (checkpointController.signal.aborted) return true;
        console.warn("Native exit scene checkpoint failed", error);
        return true;
      }).then(checkpointFailed => {
        if (checkpointController.signal.aborted) return;
        const closeTransitionActive = snapshot.closeTransitionActive || transferBusy
          || barrier.closeTransitionActive || barrier.pendingCount > 0;
        if (closeTransitionActive || checkpointFailed) journalAction("status", "exit-preflight-blocked", { detail: {
          requestId: payload.requestId,
          documentTransition: snapshot.closeTransitionActive,
          transferBusy,
          checkpointFailed,
          closeTransition: barrier.closeTransitionActive,
          pendingMutations: barrier.pendingCount,
        } });
        return invoke("respond_to_exit_preflight", {
          requestId: payload.requestId,
          closeTransitionActive,
          // A scene that could not be saved (its viewer asleep behind another
          // app, say) asks to quit without saving; blocking left Cmd+Q silent.
          dirty: snapshot.dirty || barrier.pendingCount > 0 || checkpointFailed,
          revision: snapshot.revision,
        });
      }).catch((error) => {
        console.warn("Native exit preflight response failed", error);
      });
    });
    const cleanup = trackTauriListener(listener, EXIT_PREFLIGHT_EVENT, () => {
      if (!active) return;
      void invoke<string>("register_exit_preflight_listener").then((token) => {
        registrationId = token;
        if (!active) void invoke("unregister_exit_preflight_listener", { registrationId: token });
      }).catch((error) => {
        console.warn("Native exit protection registration failed", error);
      });
    });
    return () => {
      active = false;
      exitCheckpointRef.current?.abort();
      cleanup();
      if (registrationId) {
        void invoke("unregister_exit_preflight_listener", { registrationId });
      }
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    return trackTauriListener(
      listen(EXIT_TRANSITION_RESUMED_EVENT, () => {
        exitCheckpointRef.current?.abort();
        exitCheckpointRef.current = null;
        resumeWindowMutations();
      }),
      EXIT_TRANSITION_RESUMED_EVENT,
    );
  }, []);

  const handleNativeMenuCommand = useCallback(async ({ command, recentPath }: NativeMenuCommand) => {
    if (closingWindowRef.current) return;
    const gridCommand = () => {
      if (activeDocument?.renderer === "grid2d") postGridMenuCommand(activeDocument.id, command);
    };
    const selectAdjacentTab = (offset: -1 | 1) => {
      const nextId = adjacentMainTabId(state.tabs, state.activeTabId, offset);
      if (nextId) actions.selectTab(nextId);
    };

    if (command.startsWith("analyze.") && canOpenCollectionAnalysis && activeDocument) {
      const request = ++analysisRequestRef.current;
      const target = analysisTargetRef.current;
      setPendingAnalysis({ command, path: activeDocument.path, tabId: state.activeTabId, opensNewTab: state.activeTab?.pinned === true });
      try {
        await openDocuments([activeDocument.path], undefined, { rendererMode: "grid2d" }, {
          inActiveTab: true,
          shouldApply: () => analysisRequestRef.current === request
            && analysisTargetRef.current.tabId === target.tabId
            && analysisTargetRef.current.documentId === target.documentId,
        });
      } catch (error) {
        if (analysisRequestRef.current === request) setPendingAnalysis(null);
        await messageDialog(String(error), { title: "Cannot Open Collection Analysis", kind: "error" });
      }
      return;
    }

    switch (command) {
      case "settings.open":
        actions.openSettings();
        return;
      case "file.new-window":
        await actions.openNewWindow();
        return;
      case "file.new-tab":
        actions.openNewTab();
        return;
      case "file.open":
        await actions.chooseFiles();
        return;
      case "file.open-clipboard":
        await actions.openClipboard();
        return;
      case "file.open-recent": {
        if (recentPath
          && isAbsoluteNativeFilePath(recentPath)
          && recentPath.length <= MAX_RECENT_PATH_CHARS) {
          await actions.openPaths([recentPath]);
          return;
        }
        console.warn("Native recent menu item did not contain a valid absolute path.");
        void invoke("sync_native_menu", { state: nativeStateRef.current });
        return;
      }
      case "file.clear-recent":
        await actions.clearRecentStructures();
        return;
      case "file.reveal-active":
        await actions.revealActiveDocument();
        return;
      case "file.copy-active-path":
        await actions.copyActiveDocumentPath();
        return;
      case "file.show-active-metadata":
        await actions.showActiveDocumentMetadata();
        return;
      case "file.export-preview-png":
        await actions.exportActivePreviewAsPng();
        return;
      case "file.export-preview-svg":
        await actions.exportActivePreviewAsSvg();
        return;
      case "maintenance.clear-preview-cache":
        await actions.clearCache();
        return;
      case "maintenance.reset-quick-look":
        // Quick Look exists only on macOS.
        if (isMacPlatform()) await actions.resetQuickLook();
        return;
      case "maintenance.open-logs":
        await actions.openLogs();
        return;
      case "updater.check":
        await actions.checkForUpdates();
        return;
      case "file.save":
        if (sourceSaveEnabled) await saveActiveSource();
        else gridCommand();
        return;
      case "edit.find":
        if (requestTextFind()) return;
        if (isGrid) gridCommand();
        else actions.focusSidebarSearch();
        return;
      case "file.save-as":
      case "file.export-smiles":
      case "file.export-csv":
      case "edit.undo-grid":
      case "edit.redo-grid":
      case "view.grid-cards":
      case "view.grid-table":
      case "view.grid-properties":
      case "view.grid-renderer-rdkit":
      case "view.grid-renderer-xyzrender":
      case "collection.copy-selected":
      case "collection.select-all":
      case "collection.clear-selection":
      case "collection.record-view":
        gridCommand();
        return;
      case "collection.calculate-descriptors":
        // Opens the Calculate Properties dialog; the Mordred descriptor run is
        // one of its options rather than the whole command.
        if (activeDocument && isGrid) actions.openCalculateProperties(activeDocument.id);
        return;
      case "collection.add-column.formula":
      case "collection.add-column.smiles":
      case "collection.add-column.inchi":
      case "collection.add-column.inchikey":
      case "collection.add-column.idcode":
      case "collection.transform.largest-fragment":
      case "collection.reaction.add-smiles":
      case "collection.reaction.extract-reactants":
      case "collection.reaction.extract-catalysts":
      case "collection.reaction.extract-products":
      case "collection.reaction.extract-transformation": {
        if (!activeDocument || !isGrid) return;
        const kind = ADD_COLUMN_COMMAND_KINDS[command];
        if (kind) actions.addDerivedGridColumn(activeDocument.id, kind);
        return;
      }
      case "collection.delete-rows.selected":
        // The grid owns the selection, so it performs this one itself.
        if (isGrid) gridCommand();
        return;
      case "collection.delete-rows.duplicates":
        if (activeDocument && isGrid) actions.deleteDuplicateGridRows(activeDocument.id);
        return;
      case "analyze.chemical-space":
        if (isGrid) actions.openDockTab("bottom", "chemical-space");
        return;
      case "analyze.chart":
        if (isGrid) actions.openDockTab("bottom", "collection-chart");
        return;
      case "analyze.cluster":
      case "analyze.diverse":
        // Clustering lives in the grid; the command is forwarded whole and the
        // grid re-checks its own capability before doing anything.
        if (activeDocument && isGrid) postGridMenuCommand(activeDocument.id, command);
        return;
      case "analyze.scaffolds":
        if (activeDocument && isGrid) actions.addScaffoldGridColumns(activeDocument.id);
        return;
      case "analyze.substructure-count":
        if (activeDocument && isGrid) actions.openSubstructureCount(activeDocument.id);
        return;
      case "analyze.find-similar":
        if (activeDocument && isGrid) await actions.findSimilarInFile(activeDocument.id);
        return;
      case "analyze.rgroups":
        if (activeDocument && isGrid) actions.openRGroupDecomposition(activeDocument.id);
        return;
      case "analyze.matched-pairs":
        if (activeDocument && isGrid) actions.openMatchedPairs(activeDocument.id);
        return;
      case "analyze.sar-table":
        if (activeDocument && isGrid) actions.openSarTable(activeDocument.id);
        return;
      case "collection.add-column.calculated":
        if (activeDocument && isGrid) actions.openCalculatedColumn(activeDocument.id);
        return;
      case "collection.merge-columns":
        if (activeDocument && isGrid) actions.openMergeColumns(activeDocument.id);
        return;
      case "collection.add-column.bins":
        if (activeDocument && isGrid) await actions.openBinsColumn(activeDocument.id);
        return;
      case "collection.add-column.row-number":
        if (activeDocument && isGrid) actions.addRowNumberGridColumn(activeDocument.id);
        return;
      case "collection.delete-columns":
        if (activeDocument && isGrid) await actions.openDeleteColumns(activeDocument.id);
        return;
      case "collection.transform.value-range":
        // Limits a column the grid already holds, so the dialog opens with the
        // grid's own column catalog and the grid applies the range itself.
        if (activeDocument && isGrid) actions.openSetValueRange(activeDocument.id);
        return;
      case "collection.transform.split-rows":
        if (activeDocument && isGrid) actions.openSplitValueRows(activeDocument.id);
        return;
      case "collection.merge-rows":
        // No dialog: what counts as equivalent is the identity Delete Duplicate
        // Molecules already uses, and the merge is one undo entry.
        if (activeDocument && isGrid) actions.mergeEquivalentGridRows(activeDocument.id);
        return;
      case "collection.pivot":
      case "collection.unpivot":
      case "collection.merge-by-key":
        // The dialog reads the table out of the grid and the grid applies the
        // reshaped rows through its edit layer, so nothing goes through actions.
        if (activeDocument && isGrid) {
          openWorkbenchDialog({ kind: command.slice("collection.".length) as "pivot" | "unpivot" | "merge-by-key", document: activeDocument });
        }
        return;
      case "collection.reaction.perform":
        // Runs a reaction over the collection's molecules, so it opens a dialog
        // for the reaction rather than reading one off the rows.
        if (activeDocument && isGrid) actions.openPerformReaction(activeDocument.id);
        return;
      case "collection.reaction.enumerate":
        // The result is a new collection, so this one only offers itself as the
        // first building-block list.
        openEnumerateLibrary(activeDocument && isGrid ? activeDocument : null);
        return;
      case "collection.transform.logarithmic":
        // The same dialog, opened with the transform already written: naming the
        // column and picking which one to take the logarithm of is the only part
        // left, and the formula editor validates it the way it validates any
        // other computed column.
        if (activeDocument && isGrid) {
          actions.openCalculatedColumn(activeDocument.id, { formula: "log10()", label: "log10" });
        }
        return;
      case "analyze.correlation-matrix":
        if (activeDocument && isGrid) actions.openCorrelationMatrix(activeDocument.id);
        return;
      case "file.close-tab":
        if (activeTabClosable || (state.activeTabId && state.tabs.length > 1)) await actions.closeActiveDocument();
        else await closeCurrentWindow();
        return;
      case "file.close-other-tabs":
        if (!state.activeTabId) return;
        await actions.closeOtherTabs(state.activeTabId);
        return;
      case "file.close-all-tabs":
        await actions.clearAllDocuments();
        return;
      case "file.reopen-closed-tab":
        await reopenClosedTab(actions);
        return;
      case "file.close-window":
        await closeCurrentWindow();
        return;
      case "database.search-chembl": actions.openDatabaseQuery("chembl"); return;
      case "database.chembl-actives": actions.openDatabaseQuery("chembl-actives"); return;
      case "database.search-cod": actions.openDatabaseQuery("cod"); return;
      case "database.retrieve-wikipedia": actions.openDatabaseQuery("wikipedia"); return;
      case "database.search-building-blocks": actions.openDatabaseQuery("building-blocks"); return;
      case "database.search-chemspace": actions.openDatabaseQuery("chemspace"); return;
      case "database.search-google-patents": actions.openDatabaseQuery("patents"); return;
      case "database.retrieve-alphafold": openAlphaFoldSearch(); return;
      case "database.retrieve-url": actions.openDatabaseQuery("url"); return;
      case "database.retrieve-sql": actions.openDatabaseQuery("sql"); return;
      case "view.navigate-back": actions.navigateBack(); return;
      case "view.navigate-forward": actions.navigateForward(); return;
      case "view.toggle-sidebar": actions.toggleSidebar(); return;
      case "view.toggle-inspector": actions.toggleDock("right"); return;
      case "view.toggle-bottom-panel": actions.toggleDock("bottom"); return;
      case "view.command-palette": actions.openCommandPalette(); return;
      case "structure.open-in-molstar":
        if (!activeDocument || !canOpenInMolstar) return;
        if (isGrid) gridCommand();
        else await openDocuments([activeDocument.path], undefined, { rendererMode: "molstar" }, { inActiveTab: true });
        return;
      case "structure.edit-in-ketcher":
        if (!activeDocument || !canEditInKetcher) return;
        if (isGrid) gridCommand();
        else await actions.openKetcherWithStructures([activeDocument.path]);
        return;
      case "structure.edit-3d":
        if (!activeDocument || !canEditActiveIn3d) return;
        try {
          await openEdit3d(activeDocument, actions, {
            ligand: activeLigandSelection ? {
              label: activeLigandSelection.label,
              selector: activeLigandSelection.selector,
              atoms: activeLigandSelection.atoms,
            } : null,
            frameIndex: activeTrajectoryFrame?.frameIndex,
          });
        } catch (error) {
          toast.add({ title: "Cannot edit in 3D", description: error instanceof Error ? error.message : String(error), type: "error" });
        }
        return;
      case "structure.build-peptide":
        openWorkbenchDialog({ kind: "builder", builder: "peptide", document: activeDocument });
        return;
      case "structure.build-nucleic":
        openWorkbenchDialog({ kind: "builder", builder: "nucleic", document: activeDocument });
        return;
      case "structure.build-metal":
        openWorkbenchDialog({ kind: "builder", builder: "metal", document: activeDocument });
        return;
      case "structure.build-polymer":
        if (!activeDocument || !canBuildPolymer) return;
        openWorkbenchDialog({ kind: "builder", builder: "polymer", document: activeDocument });
        return;
      case "structure.build-assembly":
        if (!activeDocument || !canBuildAssembly) return;
        openWorkbenchDialog({ kind: "assembly", document: activeDocument });
        return;
      case "structure.generate-3d":
        if (!activeDocument || !canGenerate3d) return;
        if (isGrid) gridCommand();
        else await actions.generate3DConformer(activeDocument);
        return;
      case "structure.crest-generate":
        if (!activeDocument || isGrid || !canRunCrest) return;
        await actions.runConformerOperation("crest-generate", activeDocument, conformerSelection);
        return;
      case "structure.prism-prune":
        if (!activeDocument || isGrid || !canRunPrism) return;
        await actions.runConformerOperation("prism-prune", activeDocument);
        return;
      case "structure.optimize-geometry":
      case "structure.auto-optimize":
      case "structure.calculate-energy":
      case "structure.configure-optimization":
      case "structure.freeze-atoms":
      case "structure.unfreeze-atoms":
        if (!activeDocument || !canOptimizeGeometry || !optimizationPanel) return;
        requestOptimizationCommand(actions, activeDocument, optimizationPanel, OPTIMIZATION_MENU_COMMANDS[command]);
        return;
      case "structure.xtb-optimize":
        if (!activeDocument || isGrid || !canRunXtb) return;
        await actions.runXtbActiveOperation("optimize");
        return;
      case "structure.xtb-properties":
        if (!activeDocument || isGrid || !canRunXtb) return;
        await actions.runXtbActiveOperation("properties");
        return;
      case "structure.xtb-frequencies":
        if (!activeDocument || isGrid || !canRunXtb) return;
        await actions.runXtbActiveOperation("optimized-hessian");
        return;
      case "structure.xtb-vipea":
        if (!activeDocument || isGrid || !canRunXtb) return;
        await actions.runXtbActiveOperation("vipea");
        return;
      case "structure.xtb-fukui":
        if (!activeDocument || isGrid || !canRunXtb) return;
        await actions.runXtbActiveOperation("vfukui");
        return;
      case "window.previous-tab": selectAdjacentTab(-1); return;
      case "window.next-tab": selectAdjacentTab(1); return;
      case "help.open": await openExternalUrl(PROJECT_URL); return;
      case "help.keyboard-shortcuts": actions.openSettingsSection("keyboard"); return;
      case "help.whats-new": await openExternalUrl(`${PROJECT_URL}/releases`); return;
      case "help.report-issue": await openExternalUrl(`${PROJECT_URL}/issues/new`); return;
      case "help.runtime-doctor": await actions.runExternalRuntimeDoctor(); return;
      case "help.export-diagnostics": await actions.exportDiagnostics(); return;
      default:
        console.warn(`Unknown native menu command: ${command}`);
    }
  }, [actions, activeDocument, activeLigandSelection, activeTabClosable, activeTrajectoryFrame?.frameIndex, canBuildAssembly, canBuildPolymer, canOpenCollectionAnalysis, canEditActiveIn3d, canEditInKetcher, canGenerate3d, canOpenInMolstar, canRunCrest, canRunPrism, canRunXtb, canOptimizeGeometry, optimizationPanel, closeCurrentWindow, conformerSelection, isGrid, openDocuments, saveActiveSource, sourceSaveEnabled, state.activeTabId, state.activeTab?.pinned, state.tabs]);

  useEffect(() => subscribeEditIn3d(({ document, mode }) => {
    const ligand = state.viewerLigandSelection?.documentId === document.id ? {
      label: state.viewerLigandSelection.label,
      selector: state.viewerLigandSelection.selector,
      atoms: state.viewerLigandSelection.atoms,
    } : null;
    const frameIndex = activeDocument?.id === document.id ? activeTrajectoryFrame?.frameIndex : undefined;
    void openEdit3d(document, actions, { ligand, mode, frameIndex }).catch((error) => {
      toast.add({ title: "Cannot edit in 3D", description: error instanceof Error ? error.message : String(error), type: "error" });
    });
  }), [actions, activeDocument?.id, activeTrajectoryFrame?.frameIndex, state.viewerLigandSelection]);

  // Grid commands need the mounted grid and its records, not just a new document.
  // Cancel if the user leaves the target tab while it is opening.
  useEffect(() => {
    if (!pendingAnalysis) return;
    // Opening from a pinned source intentionally creates a new grid tab.
    if ((state.activeTabId !== pendingAnalysis.tabId && !(pendingAnalysis.opensNewTab && isGrid)) || activeDocument?.path !== pendingAnalysis.path) {
      analysisRequestRef.current += 1;
      setPendingAnalysis(null);
      return;
    }
    if (!isGrid || !gridMenuState?.saveEnabled) return;
    setPendingAnalysis(null);
    if (gridMenuState.hasMolecules) {
      void handleNativeMenuCommand({ command: pendingAnalysis.command });
    }
  }, [pendingAnalysis, state.activeTabId, activeDocument?.path, isGrid, gridMenuState, handleNativeMenuCommand]);

  useMenuEvents({
    handleNativeMenuCommand,
  });
}
