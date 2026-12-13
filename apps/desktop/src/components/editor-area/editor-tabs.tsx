import { useWorkspacePanesStore, type WorkspaceGroup } from "../../stores/workspace-panes-store";
import { selectedGroupTab } from "../workspace-panes/use-pane-tabs";
import { findIndexedDocument } from "./document-index";
import { useTabWindow } from "./use-tab-window";
import { useWorkspaceMenus } from "../workspace-menus";
import { menuSections, submenu } from "../workspace-menu-items";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ShellActions, ShellViewState } from "../types";
import type { MenuItemSpec } from "../menu-types";
import type { CSSProperties } from "react";
import { ScrollFade } from "../scroll-fade";
import { TAB_DRAG_MIME, hasStructureDrag, readStructureDragPayload, type StructureDragPayload, writeStructureDragPayload } from "../../lib/structure-drag";
import { runShellDropActionChoices, shellDropActionChoices } from "../drop-action-executor";
import { showNativeContextMenu } from "../native-context-menu";
import { pageKind } from "./page-kinds";
import { isMoleculeCollectionPath } from "../../lib/collection-documents";
import { CloseIcon } from "../close-icon";
import { MarqueeName } from "../marquee-name";
import { Badge } from "../ui/badge";
import type { DropTargetContext } from "../../lib/drop-actions";
import { describeDropTargetElement } from "../../lib/drop-target";
import { canTransferNativeTab, transferNativeTab } from "./native-tab-transfer";
import { TabDragPreview } from "./tab-drag-preview";
import { TabHoverPreview, type TabPreviewInfo } from "./tab-hover-preview";
import { captureTabThumbnail, pruneTabThumbnails } from "./tab-thumbnails";
import { ShortcutTooltip } from "../shortcut-tooltip";
import { defaultShortcutLabel } from "../../lib/keyboard-shortcuts";
import { isMacPlatform, revealInFileManagerLabel } from "../../lib/platform";
import { ToolbarButton } from "../ui/toolbar-button";
import { Plus } from "../ui/app-icons";
import { isMainTab, useMoleculeStore, type MoleculeTab } from "../../stores/molecule-store";
import { SCREEN_ENTRIES, openScreenInGroup, paneMoveItems, placeScreen } from "../workspace-panes/pane-actions";
import { TabKindIcon } from "./tab-kind-icon";
import { TabNameDialog } from "../scene-name-dialog";
import { canStartNativeFileDrag, startNativeFileDrag } from "../../lib/native-file-drag";
import { isFileDragTab, tabFileDragPayload } from "./tab-file-drag";
import { useSourceEditing } from "../../lib/source-editing/context";
import { toast } from "../ui/toast";
import { tracePerf } from "../../lib/perf-trace";
import { basename, parentDirectory } from "../../lib/sidebar-projects";

const TAB_REORDER_ANIMATION_MS = 130;
const TAB_DRAG_ACTIVATE_DELAY_MS = 520;
const TAB_MOUSE_REORDER_THRESHOLD_PX = 8;
// Lets a freshly shown page paint before its hover-preview image is taken. A
// tab visited for the first time is still loading its viewer at the first
// mark, so it is captured again once the viewer has drawn.
const TAB_THUMBNAIL_SETTLE_MS = [1000, 4000];

export function EditorTabs({
  state,
  actions,
  readOnly = false,
  group: requestedGroup,
}: {
  state: ShellViewState;
  actions: ShellActions;
  readOnly?: boolean;
  group?: WorkspaceGroup;
}) {
  const workspaceMenus = useWorkspaceMenus();
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const sourceEditing = useSourceEditing();
  const nativeDragPendingRef = useRef(false);
  const nativeDragGenerationRef = useRef(0);
  const suppressDragClickRef = useRef(false);
  const fullViewTabId = useWorkspacePanesStore(store => store.fullViewTabId);
  const selectedTabs = useWorkspacePanesStore(store => store.selectedTabs);
  const group = requestedGroup ?? (state.tabs.find(tab => tab.id === fullViewTabId)?.pane ?? "main");
  const visibleTabs = useMemo(() => state.tabs.filter(tab => (tab.pane ?? "main") === group && tab.location.kind !== "settings"), [state.tabs, group]);
  const selectedTab = selectedGroupTab(state.tabs, state.activeTabId, selectedTabs, group);
  const activeTabIndex = visibleTabs.findIndex(tab => tab.id === selectedTab?.id);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [selectedTabIds, setSelectedTabIds] = useState<Set<string>>(() => new Set());
  const [selectionAnchorTabId, setSelectionAnchorTabId] = useState<string | null>(null);
  const [newTabMenuOpen, setNewTabMenuOpen] = useState(false);
  const draggingTabIdRef = useRef<string | null>(null);
  const selectedTabIdsRef = useRef<Set<string>>(new Set());
  const reorderSnapshotRef = useRef<string[] | null>(null);
  const mouseDragRef = useRef<{ tabId: string; startX: number; startY: number; active: boolean } | null>(null);
  const removeMouseDragListenersRef = useRef<(() => void) | null>(null);
  const dragActivationRef = useRef<{ tabId: string; timeout: number } | null>(null);
  const tabWindow = useTabWindow(visibleTabs, selectedTab?.id ?? null, draggingTabId);
  const tabShellRefs = tabWindow.shells;
  const pendingFocusRef = useRef<string | null>(null);
  const previousTabRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const reorderAnimations = useRef(new WeakMap<HTMLDivElement, Animation>());
  const latestTabsRef = useRef(visibleTabs);
  latestTabsRef.current = visibleTabs;
  const stripRef = useRef<HTMLDivElement>(null);
  const activeTabId = selectedTab?.id;
  const thumbnailPath = selectedTab?.location.kind === "file" ? selectedTab.location.path : undefined;
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const renamingTab = state.tabs.find(tab => tab.id === renamingTabId) ?? null;

  useEffect(() => {
    if (!activeTabId) return;
    const timers = TAB_THUMBNAIL_SETTLE_MS.map((delay) => window.setTimeout(() => void captureTabThumbnail(activeTabId, thumbnailPath), delay));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [activeTabId, thumbnailPath]);

  useEffect(() => {
    for (const tab of state.tabs) {
      if (!tab.preview || tab.location.kind !== "file") continue;
      const document = findIndexedDocument(state.documents, tab.location, "first");
      const source = sourceEditing?.sessionForDocument(document);
      if (document && (state.dirtyGridDocuments?.has(document.id) || document.sceneUnsaved || source?.dirty || source?.saving)) {
        useMoleculeStore.getState().promotePreviewTab(tab.id);
      }
    }
  }, [state.tabs, state.documents, state.dirtyGridDocuments, sourceEditing]);

  useEffect(() => {
    pruneTabThumbnails(new Set(state.tabs.map((tab) => tab.id)));
  }, [state.tabs]);

  const updateSelectedTabIds = useCallback((next: Set<string>, anchorId: string | null = selectionAnchorTabId) => {
    selectedTabIdsRef.current = next;
    setSelectedTabIds(next);
    setSelectionAnchorTabId(anchorId);
  }, [selectionAnchorTabId]);

  const setTabShellRef = useCallback((tabId: string, node: HTMLDivElement | null) => {
    if (node) {
      tabShellRefs.current.set(tabId, node);
      return;
    }
    tabShellRefs.current.delete(tabId);
  }, []);

  const measureTabRects = useCallback(() => {
    const rects = new Map<string, DOMRect>();
    for (const [id, element] of tabShellRefs.current) {
      rects.set(id, element.getBoundingClientRect());
    }
    return rects;
  }, []);

  useLayoutEffect(() => {
    const previousRects = previousTabRectsRef.current;
    if (!previousRects) return;
    previousTabRectsRef.current = null;
    // The previous rects are the positions currently on screen. Read all new
    // positions after cancelling interrupted animations, then animate.
    for (const element of tabShellRefs.current.values()) reorderAnimations.current.get(element)?.cancel();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const nextRects = measureTabRects();
    for (const [id, element] of tabShellRefs.current) {
      if (id === draggingTabId) continue;
      const previousRect = previousRects.get(id);
      const nextRect = nextRects.get(id);
      if (!previousRect || !nextRect) continue;
      const deltaX = previousRect.left - nextRect.left;
      if (Math.abs(deltaX) < 0.5) continue;
      const animation = element.animate(
        [
          { transform: `translateX(${deltaX}px)` },
          { transform: "translateX(0)" },
        ],
        { duration: TAB_REORDER_ANIMATION_MS, easing: "cubic-bezier(.19, 1, .22, 1)" },
      );
      // Retargeting on the next pointer move intentionally cancels this run.
      void animation.finished.catch(() => {});
      reorderAnimations.current.set(element, animation);
    }
  }, [state.tabs]);

  const tabPathForLocation = useCallback((tab: ShellViewState["tabs"][number]) => {
    if (tab.location.kind === "file") return tab.location.path;
    if (tab.location.kind === "text-file" || tab.location.kind === "document") return tab.location.path;
    return null;
  }, []);

  const tabPayloadItem = useCallback((tab: ShellViewState["tabs"][number], path: string) => {
    const kind = pageKind(tab.location);
    return {
      kind: tab.location.kind === "ketcher" ? "ketcher" as const : tab.location.kind === "text-file" ? "writer" as const : "tab" as const,
      title: tab.title ?? kind.title(tab.location, state),
      detail: kind.description,
      path,
    };
  }, [state]);

  const tabStructurePayloadForIds = useCallback((tabIds: string[]): StructureDragPayload | null => {
    const wanted = new Set(tabIds);
    const paths: string[] = [];
    const items: StructureDragPayload["items"] = [];
    for (const tab of latestTabsRef.current) {
      if (!wanted.has(tab.id)) continue;
      const path = tabPathForLocation(tab);
      if (!path) continue;
      paths.push(path);
      items.push(tabPayloadItem(tab, path));
    }
    return paths.length > 0 ? { paths, records: [], items } : null;
  }, [tabPathForLocation, tabPayloadItem]);

  const tabStructurePayload = useCallback((tabId: string): StructureDragPayload | null => {
    const selected = selectedTabIdsRef.current;
    const sourceIds = selected.has(tabId) && selected.size > 1
      ? latestTabsRef.current.filter((tab) => selected.has(tab.id)).map((tab) => tab.id)
      : [tabId];
    return tabStructurePayloadForIds(sourceIds);
  }, [tabStructurePayloadForIds]);

  const selectableTabIds = useCallback(() => (
    latestTabsRef.current
      .filter((tab) => Boolean(tabPathForLocation(tab)))
      .map((tab) => tab.id)
  ), [tabPathForLocation]);

  const selectAllTabs = useCallback(() => {
    const ids = selectableTabIds();
    updateSelectedTabIds(new Set(ids), ids[ids.length - 1] ?? null);
  }, [selectableTabIds, updateSelectedTabIds]);

  const clearSelectedTabs = useCallback(() => {
    updateSelectedTabIds(new Set(), null);
  }, [updateSelectedTabIds]);

  const toggleSelectedTab = useCallback((tabId: string) => {
    const tab = latestTabsRef.current.find((candidate) => candidate.id === tabId);
    if (!tab || !tabPathForLocation(tab)) return;
    const next = new Set(selectedTabIdsRef.current);
    if (next.has(tabId)) next.delete(tabId);
    else next.add(tabId);
    updateSelectedTabIds(next, tabId);
  }, [tabPathForLocation, updateSelectedTabIds]);

  const selectTabRange = useCallback((tabId: string) => {
    const ids = selectableTabIds();
    const targetIndex = ids.indexOf(tabId);
    const anchorIndex = ids.indexOf(selectionAnchorTabId ?? "");
    if (targetIndex < 0 || anchorIndex < 0) {
      updateSelectedTabIds(new Set([tabId]), tabId);
      return;
    }
    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    updateSelectedTabIds(new Set(ids.slice(start, end + 1)), selectionAnchorTabId);
  }, [selectableTabIds, selectionAnchorTabId, updateSelectedTabIds]);

  const handleTabClick = useCallback((tabId: string, event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.metaKey || event.ctrlKey) {
      toggleSelectedTab(tabId);
      actions.selectTab(tabId);
      return;
    }
    if (event.shiftKey) {
      selectTabRange(tabId);
      actions.selectTab(tabId);
      return;
    }
    clearSelectedTabs();
    actions.selectTab(tabId);
  }, [actions, clearSelectedTabs, selectTabRange, toggleSelectedTab]);

  const handleTabListKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectAllTabs();
      return;
    }
    if (event.key === "Escape" && selectedTabIdsRef.current.size > 0) {
      event.preventDefault();
      clearSelectedTabs();
    }
  }, [clearSelectedTabs, selectAllTabs]);

  useEffect(() => {
    const currentIds = new Set(visibleTabs.map((tab) => tab.id));
    const next = new Set([...selectedTabIdsRef.current].filter((id) => currentIds.has(id)));
    if (next.size !== selectedTabIdsRef.current.size) {
      updateSelectedTabIds(next, next.has(selectionAnchorTabId ?? "") ? selectionAnchorTabId : null);
    }
  }, [selectionAnchorTabId, updateSelectedTabIds, visibleTabs]);

  const dropTargetForTabId = useCallback((tabId: string): DropTargetContext | null => {
    const tab = latestTabsRef.current.find((candidate) => candidate.id === tabId);
    const fileLocation = tab?.location.kind === "file" ? tab.location : null;
    if (!fileLocation) return null;
    const document = findIndexedDocument(state.documents, fileLocation, "first");
    return {
      kind: "active-viewer",
      documentId: document?.id ?? fileLocation.documentId,
      documentPath: document?.path ?? fileLocation.path,
      renderer: document?.renderer ?? null,
      dockingRequest: document?.dockingRequest ?? null,
    };
  }, [state.documents]);

  const tabIdFromPoint = useCallback((clientX: number, clientY: number, excludedTabId: string | null = null) => {
    for (const [id, element] of tabShellRefs.current) {
      if (id === excludedTabId) continue;
      const rect = element.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) return id;
    }
    return null;
  }, []);

  const activeViewerDropTargetAtPoint = useCallback((sourceTabId: string, clientX: number, clientY: number): DropTargetContext | null => {
    const element = typeof document === "undefined" ? null : document.elementFromPoint(clientX, clientY);
    if (!element?.closest(".molecule-stage, .main-stage")) return null;
    if (state.activeTabId === sourceTabId) return null;
    const activeDocument = state.activeDocument;
    if (!activeDocument) return null;
    return {
      kind: "active-viewer",
      documentId: activeDocument.id,
      documentPath: activeDocument.path,
      renderer: activeDocument.renderer,
      dockingRequest: activeDocument.dockingRequest ?? null,
    };
  }, [state.activeDocument, state.activeTabId]);

  const dockDropTargetAtPoint = useCallback((clientX: number, clientY: number) => {
    const element = typeof document === "undefined" ? null : document.elementFromPoint(clientX, clientY);
    const descriptor = describeDropTargetElement(element);
    return descriptor?.kind === "dock" ? descriptor : null;
  }, []);

  const runTabDropAtPoint = useCallback((sourceTabId: string, clientX: number, clientY: number) => {
    if (clientX <= 0 && clientY <= 0) return false;
    const payload = tabStructurePayload(sourceTabId);
    if (!payload || (payload.paths.length === 0 && payload.records.length === 0)) return false;
    const dockTarget = dockDropTargetAtPoint(clientX, clientY);
    if (dockTarget) {
      actions.setStructureDragActive(false);
      void actions.openDockPayload({ area: dockTarget.area, tabKind: dockTarget.tabKind, payload });
      return true;
    }
    const targetTabId = tabIdFromPoint(clientX, clientY, sourceTabId);
    const target = targetTabId
      ? dropTargetForTabId(targetTabId)
      : activeViewerDropTargetAtPoint(sourceTabId, clientX, clientY);
    if (!target) return false;
    const choices = shellDropActionChoices(payload, target, { kind: "tab" });
    if (choices.length === 0) return false;
    actions.setStructureDragActive(false);
    return runShellDropActionChoices(actions, payload, choices, { x: clientX, y: clientY });
  }, [actions, activeViewerDropTargetAtPoint, dockDropTargetAtPoint, dropTargetForTabId, tabIdFromPoint, tabStructurePayload]);

  const moveDraggedTab = useCallback((tabId: string, pointerX: number) => {
    const orderedTabs = latestTabsRef.current;
    if (!state.tabs.some(tab => tab.id === tabId)) return;
    const otherTabs = orderedTabs.filter((tab) => tab.id !== tabId);
    let targetIndex = tabWindow.reorderIndex(tabId, pointerX) ?? otherTabs.length;
    for (let index = 0; !tabWindow.windowed && index < otherTabs.length; index += 1) {
      const element = tabShellRefs.current.get(otherTabs[index].id);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (pointerX < rect.left + rect.width / 2) {
        targetIndex = index;
        break;
      }
    }
    const currentIndex = orderedTabs.findIndex((tab) => tab.id === tabId);
    const movingBetweenGroups = currentIndex < 0;
    if (!movingBetweenGroups && currentIndex === targetIndex) return;
    if (movingBetweenGroups) placeScreen(tabId, group === "main" ? null : group);
    const stateTabsWithoutDragged = state.tabs.filter((tab) => tab.id !== tabId);
    const targetTabId = otherTabs[targetIndex]?.id ?? null;
    const stateTargetIndex = targetTabId
      ? stateTabsWithoutDragged.findIndex((tab) => tab.id === targetTabId)
      : stateTabsWithoutDragged.length;
    previousTabRectsRef.current = measureTabRects();
    actions.moveTab(tabId, stateTargetIndex);
  }, [actions, group, measureTabRects, state.tabs, tabWindow.reorderIndex, tabWindow.windowed]);

  const moveDraggedTabRef = useRef(moveDraggedTab);
  moveDraggedTabRef.current = moveDraggedTab;

  const clearDragActivation = useCallback(() => {
    const activation = dragActivationRef.current;
    if (!activation) return;
    window.clearTimeout(activation.timeout);
    dragActivationRef.current = null;
  }, []);

  const removeMouseDragListeners = useCallback(() => {
    removeMouseDragListenersRef.current?.();
    removeMouseDragListenersRef.current = null;
    mouseDragRef.current = null;
  }, []);

  const scheduleDragActivation = useCallback((tabId: string) => {
    const draggedTabId = draggingTabIdRef.current;
    if (tabId === draggedTabId || tabId === state.activeTabId) {
      clearDragActivation();
      return;
    }
    if (dragActivationRef.current?.tabId === tabId) return;
    clearDragActivation();
    dragActivationRef.current = {
      tabId,
      timeout: window.setTimeout(() => {
        dragActivationRef.current = null;
        actions.selectTab(tabId);
      }, TAB_DRAG_ACTIVATE_DELAY_MS),
    };
  }, [actions, clearDragActivation, state.activeTabId]);

  const selectAndFocusTab = useCallback((tabId: string) => {
    pendingFocusRef.current = tabId;
    tabWindow.reveal(tabId);
    actions.selectTab(tabId);
  }, [actions, tabWindow.reveal]);

  useLayoutEffect(() => {
    const id = pendingFocusRef.current;
    const button = id ? tabShellRefs.current.get(id)?.querySelector<HTMLButtonElement>('[role="tab"]') : null;
    if (button) {
      button.focus({ preventScroll: true });
      pendingFocusRef.current = null;
    }
  });

  const stopTabDrag = useCallback(() => {
    if (mouseDragRef.current || reorderSnapshotRef.current) tracePerf("tab:drag-stop", { detail: { active: mouseDragRef.current?.active ?? false, rollback: reorderSnapshotRef.current !== null } });
    nativeDragGenerationRef.current += 1;
    const originalOrder = reorderSnapshotRef.current;
    reorderSnapshotRef.current = null;
    originalOrder?.forEach((id, index) => actionsRef.current.moveTab(id, index));
    removeMouseDragListeners();
    clearDragActivation();
    if (draggingTabIdRef.current) actionsRef.current.setStructureDragActive(false);
    draggingTabIdRef.current = null;
    setDraggingTabId(null);
    window.setTimeout(() => { suppressDragClickRef.current = false; }, 0);
  }, [clearDragActivation, removeMouseDragListeners]);

  const startNativeTabDrag = (tabId: string) => {
    removeMouseDragListeners();
    const selected = selectedTabIdsRef.current;
    const tabs = latestTabsRef.current.filter(tab => selected.has(tabId) && selected.size > 1 ? selected.has(tab.id) : tab.id === tabId);
    const generation = ++nativeDragGenerationRef.current;
    nativeDragPendingRef.current = true;
    suppressDragClickRef.current = true;
    draggingTabIdRef.current = tabId;
    setDraggingTabId(tabId);
    actions.setStructureDragActive(true);
    void tabFileDragPayload(tabs, state, sourceEditing).then(async payload => {
      if (generation !== nativeDragGenerationRef.current) return;
      const { inAppDrop } = await startNativeFileDrag(payload, tabId);
      if (!inAppDrop || generation !== nativeDragGenerationRef.current) return;
      if (document.elementFromPoint(inAppDrop.x, inAppDrop.y)?.closest(".tab-strip")) window.dispatchEvent(new CustomEvent("burette-native-tab-drop", { detail: { tabId, x: inAppDrop.x, y: inAppDrop.y } }));
      else runTabDropAtPoint(tabId, inAppDrop.x, inAppDrop.y);
    }).catch(() => {
      toast.add({ title: "Could not drag this tab. Save the file and try again.", type: "error" });
    }).finally(() => {
      nativeDragPendingRef.current = false;
      stopTabDrag();
      window.setTimeout(() => { suppressDragClickRef.current = false; }, 0);
    });
  };

  const startMouseTabReorder = useCallback((tabId: string, tabHasDockPayload: boolean, event: React.PointerEvent<HTMLButtonElement>) => {
    tracePerf("tab:drag-start", { detail: { button: event.button, altKey: event.altKey, x: event.clientX, y: event.clientY } });
    if (event.button !== 0 || event.altKey) return;
    const button = event.currentTarget;
    button.setPointerCapture(event.pointerId);
    removeMouseDragListeners();
    mouseDragRef.current = { tabId, startX: event.clientX, startY: event.clientY, active: false };
    tracePerf("tab:drag-armed");
    let frame = 0;
    let pointer = { x: event.clientX, y: event.clientY };
    const scrollAtEdge = () => {
      frame = 0;
      if (!mouseDragRef.current?.active) return;
      if (document.elementFromPoint(pointer.x, pointer.y)?.closest(".tab-strip") === stripRef.current) {
        moveDraggedTabRef.current(tabId, pointer.x);
      }
      frame = window.requestAnimationFrame(scrollAtEdge);
    };

    const activateDrag = (x: number, y: number) => {
      const drag = mouseDragRef.current;
      if (!drag || drag.tabId !== tabId) return false;
      if (!drag.active) {
        if (Math.hypot(x - drag.startX, y - drag.startY) < TAB_MOUSE_REORDER_THRESHOLD_PX) return false;
        drag.active = true;
        if (state.tabs.find(tab => tab.id === tabId)?.preview) useMoleculeStore.getState().promotePreviewTab(tabId);
        reorderSnapshotRef.current = state.tabs.map(tab => tab.id);
        suppressDragClickRef.current = true;
        draggingTabIdRef.current = tabId;
        setDraggingTabId(tabId);
        if (tabHasDockPayload) actions.setStructureDragActive(true);
        frame = window.requestAnimationFrame(scrollAtEdge);
      }
      return true;
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      pointer = { x: moveEvent.clientX, y: moveEvent.clientY };
      if ((moveEvent.buttons & 1) !== 1) {
        tracePerf("tab:drag-cancel", { detail: { reason: "no-primary-button", buttons: moveEvent.buttons } });
        stopTabDrag();
        return;
      }
      if (!activateDrag(pointer.x, pointer.y)) return;
      const outsideWindow = moveEvent.clientX < 0 || moveEvent.clientY < 0 || moveEvent.clientX >= window.innerWidth || moveEvent.clientY >= window.innerHeight;
      if (outsideWindow && canTransferNativeTab(tabId)) {
        nativeDragPendingRef.current = true;
        setDraggingTabId(null);
        removeMouseDragListeners();
        const generation = ++nativeDragGenerationRef.current;
        void transferNativeTab(tabId, () => generation !== nativeDragGenerationRef.current).then(moved => {
          if (moved) reorderSnapshotRef.current = null;
        }).catch(() => {
          toast.add({ title: "Could not move tab", type: "error" });
        }).finally(() => {
          nativeDragPendingRef.current = false;
          stopTabDrag();
        });
        return;
      }
      if (document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest(".tab-strip") === stripRef.current) {
        moveDraggedTabRef.current(tabId, moveEvent.clientX);
      }
    };
    const handleMouseUp = (upEvent: MouseEvent) => {
      tracePerf("tab:drag-release", { detail: { active: mouseDragRef.current?.active ?? false, x: upEvent.clientX, y: upEvent.clientY } });
      // Fast gestures can deliver the release before an intermediate move.
      // Resolve local drops from that final position; native transfers must
      // still begin while the pointer is held down.
      if (upEvent.clientX >= 0 && upEvent.clientY >= 0
        && upEvent.clientX < window.innerWidth && upEvent.clientY < window.innerHeight) {
        activateDrag(upEvent.clientX, upEvent.clientY);
      }
      const drag = mouseDragRef.current;
      if (drag?.tabId === tabId && drag.active) {
        const strip = document.elementFromPoint(upEvent.clientX, upEvent.clientY)?.closest(".tab-strip");
        if (strip) {
          reorderSnapshotRef.current = null;
          window.dispatchEvent(new CustomEvent("burette-native-tab-drop", { detail: { tabId, x: upEvent.clientX, y: upEvent.clientY } }));
        } else if (tabHasDockPayload && runTabDropAtPoint(tabId, upEvent.clientX, upEvent.clientY)) {
          reorderSnapshotRef.current = null;
        }
      }
      stopTabDrag();
      window.setTimeout(() => { suppressDragClickRef.current = false; }, 0);
    };

    window.addEventListener("pointermove", handleMouseMove);
    window.addEventListener("pointerup", handleMouseUp, { once: true });
    window.addEventListener("pointercancel", stopTabDrag, { once: true });
    removeMouseDragListenersRef.current = () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", handleMouseMove);
      window.removeEventListener("pointerup", handleMouseUp);
      window.removeEventListener("pointercancel", stopTabDrag);
      if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
    };
  }, [actions, state.tabs, moveDraggedTab, removeMouseDragListeners, runTabDropAtPoint, stopTabDrag]);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") stopTabDrag(); };
    const blur = () => { if (!nativeDragPendingRef.current) stopTabDrag(); };
    window.addEventListener("blur", blur);
    window.addEventListener("burette-structure-drag-cancel", stopTabDrag);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("burette-structure-drag-cancel", stopTabDrag);
      window.removeEventListener("keydown", escape, true);
      removeMouseDragListeners();
    };
  }, [removeMouseDragListeners, stopTabDrag]);

  useEffect(() => {
    if (readOnly) return;
    const drop = (event: Event) => {
      const { tabId, x, y } = (event as CustomEvent<{ tabId: string; x?: number; y?: number }>).detail;
      if (x === undefined || y === undefined || document.elementFromPoint(x, y)?.closest(".tab-strip") !== stripRef.current) return;
      reorderSnapshotRef.current = null;
      if (Number.isFinite(x) && state.tabs.some(tab => tab.id === tabId)) {
        moveDraggedTab(tabId, x!);
        selectAndFocusTab(tabId);
      }
      stopTabDrag();
    };
    const hover = (event: Event) => {
      const { tabId, sourceTabId, x } = (event as CustomEvent<{ tabId: string | null; sourceTabId: string | null; x?: number }>).detail;
      if (sourceTabId) {
        clearDragActivation();
        if (tabId && latestTabsRef.current.some(tab => tab.id === tabId) && latestTabsRef.current.some(tab => tab.id === sourceTabId) && Number.isFinite(x)) moveDraggedTab(sourceTabId, x!);
      } else if (tabId) scheduleDragActivation(tabId);
      else clearDragActivation();
    };
    window.addEventListener("burette-native-tab-drop", drop);
    window.addEventListener("burette-native-drag-hover", hover);
    window.addEventListener("burette-native-drag-end", clearDragActivation);
    return () => {
      window.removeEventListener("burette-native-tab-drop", drop);
      window.removeEventListener("burette-native-drag-hover", hover);
      window.removeEventListener("burette-native-drag-end", clearDragActivation);
    };
  }, [readOnly, state.tabs, moveDraggedTab, stopTabDrag, scheduleDragActivation, clearDragActivation, selectAndFocusTab]);

  const updateNativeTabDrag = useCallback((event: React.DragEvent<HTMLElement>) => {
    const tabId = draggingTabIdRef.current;
    if (!tabId) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    moveDraggedTab(tabId, event.clientX);
  }, [moveDraggedTab]);

  const handleEmptyTabStripDragOver = useCallback((event: React.DragEvent<HTMLElement>) => {
    updateNativeTabDrag(event);
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".tab-shell")) return;
    clearDragActivation();
    if (draggingTabIdRef.current || !hasStructureDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
  }, [clearDragActivation, updateNativeTabDrag]);

  const handleEmptyTabStripDrop = useCallback((event: React.DragEvent<HTMLElement>) => {
    if (draggingTabIdRef.current) {
      event.preventDefault();
      event.stopPropagation();
      stopTabDrag();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".tab-shell") || !hasStructureDrag(event.dataTransfer)) return;
    const payload = readStructureDragPayload(event.dataTransfer);
    if (payload.paths.length === 0 && payload.records.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    actions.setStructureDragActive(false);
    const choices = shellDropActionChoices(payload, { kind: "workspace" }, { kind: "tab" });
    runShellDropActionChoices(actions, payload, choices, { x: event.clientX, y: event.clientY });
  }, [actions, stopTabDrag]);

  const describeTabPreview = (tabId: string): TabPreviewInfo | null => {
    const tab = visibleTabs.find((candidate) => candidate.id === tabId);
    if (!tab) return null;
    const path = tabPathForLocation(tab);
    return {
      title: tab.title ?? pageKind(tab.location).title(tab.location, state),
      subtitle: path ? parentDirectory(path)?.replace(/^\/Users\/[^/]+(?=\/|$)/, "~") ?? null : null,
      active: tab.id === activeTabId,
      newTab: tab.location.kind === "launcher",
    };
  };

  return (
    // Entering the strip usually precedes a switch, so the page is still visible here.
    <div ref={stripRef} className="tab-strip" data-workspace-group={group} style={{ "--tab-count": visibleTabs.length || 1 } as CSSProperties} onPointerEnter={() => { if (activeTabId) void captureTabThumbnail(activeTabId, thumbnailPath); }}>
      {draggingTabId && !nativeDragPendingRef.current ? <TabDragPreview tabId={draggingTabId} title={describeTabPreview(draggingTabId)?.title ?? ""} /> : null}
      <TabHoverPreview stripRef={stripRef} describe={describeTabPreview} />
      <TabNameDialog tab={renamingTab} defaultName={renamingTab ? pageKind(renamingTab.location).title(renamingTab.location, state) : ""} onClose={() => setRenamingTabId(null)} />
      <ScrollFade
        axis="horizontal"
        ref={tabWindow.viewportRef}
        onScroll={tabWindow.syncViewport}
        onFocusCapture={tabWindow.onFocus}
        onBlurCapture={tabWindow.onBlur}
        className="tab-scroll-region"
        role="tablist"
        aria-label={group === "main" ? "Workspace tabs" : `${group} tabs`}
        onDragOver={readOnly ? undefined : handleEmptyTabStripDragOver}
        onDrop={readOnly ? undefined : handleEmptyTabStripDrop}
        onKeyDown={handleTabListKeyDown}
      >
        <div style={tabWindow.windowed ? { position: "relative", width: tabWindow.totalWidth, height: 32, flex: "0 0 auto" } : { display: "contents" }}>
        {tabWindow.indices.map((index) => {
          const tab = visibleTabs[index];
          const kind = pageKind(tab.location);
          const title = tab.title ?? kind.title(tab.location, state);
          const active = index === activeTabIndex;
          const fileLocation = tab.location.kind === "file" ? tab.location : null;
          const textFileLocation = tab.location.kind === "text-file" ? tab.location : null;
          const tabPath = tabPathForLocation(tab);
          const tabDragItem = {
            kind: tab.location.kind === "ketcher" ? "ketcher" as const : tab.location.kind === "text-file" ? "writer" as const : "tab" as const,
            title,
            detail: kind.description,
            path: tabPath ?? undefined,
          };
          const tabDocument = fileLocation
            ? findIndexedDocument(state.documents, fileLocation, "first")
            : null;
          const textDocument = textFileLocation
            ? findIndexedDocument(state.textDocuments, textFileLocation, "first")
            : null;
          // A grid edit or a Geometry, Edit or Crystal draft not yet written to the file.
          const dirty = Boolean(tabDocument && (state.dirtyGridDocuments?.has(tabDocument.id) || sourceEditing?.sessionForDocument(tabDocument)?.dirty));
          const isDragging = draggingTabId === tab.id;
          const selected = selectedTabIds.has(tab.id);
          const tabDropTarget = fileLocation
            ? {
                kind: "active-viewer" as const,
                documentId: tabDocument?.id ?? fileLocation.documentId,
                documentPath: tabDocument?.path ?? fileLocation.path,
                renderer: tabDocument?.renderer ?? null,
                dockingRequest: tabDocument?.dockingRequest ?? null,
              }
            : null;
          const showTabMenu = async (event: React.MouseEvent<HTMLButtonElement> | React.KeyboardEvent<HTMLButtonElement>) => {
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            const at = "key" in event ? { x: rect.left, y: rect.bottom } : { x: event.clientX, y: event.clientY };
            const canSaveAs = tabDocument && isMoleculeCollectionPath(tabDocument.path);
            const tabsToRight = visibleTabs.slice(index + 1).filter(tab => !tab.pinned);
            const items: MenuItemSpec[] = [
              { kind: "item", id: tab.pinned ? "unpin-tab" : "pin-tab", text: tab.pinned ? "Unpin Tab" : "Pin Tab",
                action: () => actions.togglePinnedTab(tab.id) },
            ];
            if (tabPath) items.push(
              { kind: "item", id: "show-tab-in-sidebar", text: "Show in Sidebar", action: () => {
                if (!state.sidebarOpen) actions.toggleSidebar();
                const project = state.sidebarProjects.find(project => project.items.some(item => item.path === tabPath));
                if (project && !state.expandedProjectIds.includes(project.id)) actions.toggleProjectExpanded(project.id);
                actions.setSidebarQuery(basename(tabPath));
              } },
            );
            if (canSaveAs) items.push({ kind: "item", id: "save-as", text: "Save as…",
              action: () => { void actions.saveMoleculeCollectionAs(tabDocument.id); } });
            if (tabDocument && !tabDocument.virtual) items.push(
              { kind: "separator" },
              { kind: "item", id: "open-tab-document-as-text", text: "Open as Text", action: () => { void actions.openTextPaths([tabDocument.path]); } },
              { kind: "item", id: "reveal-tab-document", text: revealInFileManagerLabel("Show in Finder"), action: () => { void actions.revealDocument(tabDocument); } },
              { kind: "item", id: "copy-tab-document-path", text: "Copy path", action: () => { void actions.copyDocumentPath(tabDocument); } },
            );
            if (textDocument) items.push(
              { kind: "separator" },
              { kind: "item", id: "reveal-tab-text-file", text: revealInFileManagerLabel("Show in Finder"), action: () => { void actions.revealPath(textDocument.path, "file"); } },
              { kind: "item", id: "copy-tab-text-file-path", text: "Copy path", action: () => { void actions.copyPath(textDocument.path, "file"); } },
            );
            items.push({ kind: "separator" },
              { kind: "item", id: "close-tab", text: "Close tab", action: () => actions.closeTab(tab.id) });
            if (visibleTabs.some(other => other.id !== tab.id && !other.pinned)) items.push(
              { kind: "item", id: "close-other-tabs", text: "Close other tabs", action: () => { void actions.closeTabs(visibleTabs.filter(other => other.id !== tab.id && !other.pinned).map(other => other.id)); } });
            if (tabsToRight.length) items.push(
              { kind: "item", id: "close-tabs-right", text: "Close tabs to the right", action: () => { void actions.closeTabs(tabsToRight.map(tab => tab.id)); } });
            if (visibleTabs.length > 1) items.push(
              { kind: "item", id: "close-all-tabs", text: "Close all tabs", action: () => { void actions.closeTabs(visibleTabs.filter(other => !other.pinned).map(other => other.id)); } });
            const chosenTabs = selectedTabIds.has(tab.id) && selectedTabIds.size > 1
              ? visibleTabs.filter(candidate => selectedTabIds.has(candidate.id)) : [tab];
            const chosenPaths = chosenTabs.flatMap(candidate => { const path = tabPathForLocation(candidate); return path ? [path] : []; });
            const shared = chosenPaths.length === chosenTabs.length ? await workspaceMenus.files(chosenPaths) : [];
            const closing = chosenTabs.length > 1 ? [{ kind: "item" as const, id: "close-selected", text: "Selected", action: () => { void actions.closeTabs(chosenTabs.map(tab => tab.id)); } }]
              : items.filter(entry => entry.kind === "item" && entry.id.startsWith("close-")).map(entry => entry.kind === "item" ? { ...entry, text: ({ "close-tab": "Tab", "close-other-tabs": "Others", "close-tabs-right": "To the Right", "close-all-tabs": "All" } as Record<string, string>)[entry.id] ?? entry.text } : entry);
            const pin = { kind: "item" as const, id: "pin-tabs", text: chosenTabs.every(tab => tab.pinned) ? "Unpin" : "Pin", action: () => {
              const pinned = chosenTabs.every(tab => tab.pinned); chosenTabs.forEach(tab => { if (Boolean(tab.pinned) === pinned) actions.togglePinnedTab(tab.id); });
            } };
            const sceneMenu = chosenTabs.length === 1 && tabDocument ? workspaceMenus.scene(tabDocument).filter(entry => !("id" in entry && entry.id === "rename-scene")) : [];
            const rename: MenuItemSpec[] = chosenTabs.length === 1
              ? [{ kind: "item", id: "rename-tab", text: "Rename tab…", action: () => setRenamingTabId(tab.id) }] : [];
            const newTabToRight: MenuItemSpec[] = group === "floating" ? [] : [{
              kind: "item", id: "new-tab-to-right", text: "New tab to the right", icon: "Plus",
              action: () => {
                const store = useMoleculeStore.getState();
                const anchor = store.tabs.findIndex(current => current.id === tab.id);
                if (anchor < 0) return;
                const id = store.openScreenTab({ kind: "launcher" }, tab.pane ?? null, { newTab: true });
                store.moveTab(id, anchor + 1);
              },
            }];
            const tabMenu = shared.filter(entry => !("id" in entry && ["pin-files", "trash-file", "rename-file", "duplicate-file"].includes(entry.id)));
            if (sceneMenu.length) {
              const exports = tabMenu.find(entry => entry.kind === "submenu" && entry.id === "file-export");
              if (exports?.kind === "submenu") exports.items = exports.items.filter(entry => !("id" in entry && entry.id === "save-scene"));
            }
            const open = tabMenu.find(entry => entry.kind === "submenu" && entry.id === "file-open");
            const reveal: MenuItemSpec[] = [];
            if (open?.kind === "submenu") {
              const finder = open.items.find(entry => entry.kind === "item" && entry.id === "open-finder");
              if (finder?.kind === "item") reveal.push({ ...finder, text: revealInFileManagerLabel() });
              // A scene tab adds the whole scene through its own entry; the file one would add only its first structure.
              const hidden = ["open-tabs", "open-as", "open-external", "open-finder", ...(sceneMenu.length ? ["add-scene"] : [])];
              open.items = open.items.filter(entry => !("id" in entry && hidden.includes(entry.id)));
            }
            const compact = tabMenu.filter(entry => entry.kind !== "separator" && !(entry.kind === "submenu" && !entry.items.length));
            const opening = compact.filter(entry => "id" in entry && ["file-open", "file-edit"].includes(entry.id));
            // One way to close reads as a plain command; a tab with nothing else to offer keeps it next to Pin.
            const only = closing.length === 1 && closing[0].kind === "item" ? closing[0] : undefined;
            const close: MenuItemSpec[] = only ? [{ ...only, id: "close-tabs", text: `Close ${only.text}` }] : submenu("close-tabs", "Close", closing, "xmark");
            const bare = !compact.length && !sceneMenu.length && !reveal.length;
            const canMove = !window.BuretteMcpWorkspace || window.BuretteMcpWorkspace.placement?.getSnapshot()?.mode === "fullscreen";
            void showNativeContextMenu(menuSections(opening, [...newTabToRight, pin, ...rename, ...sceneMenu, ...(bare ? close : [])],
              [...compact.filter(entry => !opening.includes(entry)), ...reveal], canMove ? paneMoveItems(tab, state, actions) : [], bare ? [] : close), at);
          };
          return (
            <div
              key={tab.id}
              ref={(node) => setTabShellRef(tab.id, node)}
              className="tab-shell"
              style={tabWindow.windowed ? { position: "absolute", left: tabWindow.offsets[index], top: 0, maxWidth: tabWindow.viewportWidth || undefined } : undefined}
              data-tab-id={tab.id}
              data-active={active || undefined}
              data-selected={selected || undefined}
              data-dragging={isDragging || undefined}
              data-drop-document-path={tabDropTarget?.documentPath}
              data-drop-document-id={tabDropTarget?.documentId ?? undefined}
              data-drop-document-renderer={tabDropTarget?.renderer ?? undefined}
              onDragOver={readOnly ? undefined : (event) => {
                updateNativeTabDrag(event);
                if (hasStructureDrag(event.dataTransfer)) scheduleDragActivation(tab.id);
              }}
              onDragLeave={readOnly ? undefined : (event) => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clearDragActivation();
              }}
              onDrop={readOnly ? undefined : (event) => {
                clearDragActivation();
                if (!draggingTabIdRef.current) return;
                event.preventDefault();
                event.stopPropagation();
                stopTabDrag();
              }}
            >
              <button
                type="button"
                role="tab"
                draggable={false}
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                aria-posinset={index + 1}
                aria-setsize={visibleTabs.length}
                aria-label={dirty ? `${title}, Unsaved changes` : title}
                className={active ? "tab active" : "tab"}
                aria-grabbed={isDragging || undefined}
                title={isMacPlatform() ? "Drag to move tab; Option-drag to export file" : "Drag to move tab"}
                onPointerDown={readOnly ? undefined : (event) => {
                  if (event.button !== 0) return;
                  event.currentTarget.draggable = event.altKey;
                  startMouseTabReorder(tab.id, true, event);
                }}
                onClick={(event) => {
                  if (suppressDragClickRef.current) { event.preventDefault(); event.stopPropagation(); return; }
                  handleTabClick(tab.id, event);
                }}
                onDoubleClick={readOnly ? undefined : () => useMoleculeStore.getState().promotePreviewTab(tab.id)}
                onContextMenu={readOnly ? undefined : showTabMenu}
                onDragStart={readOnly ? undefined : (event) => {
                  if (canStartNativeFileDrag() && isFileDragTab(tab)) {
                    event.preventDefault();
                    startNativeTabDrag(tab.id);
                    return;
                  }
                  removeMouseDragListeners();
                  draggingTabIdRef.current = tab.id;
                  setDraggingTabId(tab.id);
                  event.dataTransfer.effectAllowed = "copyMove";
                  event.dataTransfer.setData(TAB_DRAG_MIME, tab.id);
                  const payload = tabStructurePayload(tab.id) ?? {
                    paths: tabPath ? [tabPath] : [],
                    records: [],
                    items: [tabDragItem],
                  };
                  writeStructureDragPayload(event.dataTransfer, payload);
                  // Non-file screens still reorder internally but offer no text to Finder.
                  if (canStartNativeFileDrag()) event.dataTransfer.clearData("text/plain");
                  actions.setStructureDragActive(true);
                }}
                // Only drop handlers execute native drops. dragend also fires
                // after Escape and must never open a file or run an action.
                onDragEnd={readOnly ? undefined : () => { if (!nativeDragPendingRef.current) stopTabDrag(); }}
                onDragOver={readOnly ? undefined : (event) => {
                  if (!hasStructureDrag(event.dataTransfer) || draggingTabIdRef.current) return;
                  if (!tabDropTarget) return;
                  scheduleDragActivation(tab.id);
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = "copy";
                }}
                onDrop={readOnly ? undefined : (event) => {
                  clearDragActivation();
                  if (draggingTabIdRef.current) {
                    event.preventDefault();
                    event.stopPropagation();
                    stopTabDrag();
                    return;
                  }
                  if (!tabDocument || !hasStructureDrag(event.dataTransfer)) return;
                  const payload = readStructureDragPayload(event.dataTransfer);
                  if (payload.paths.length === 0 && payload.records.length === 0) return;
                  if (!tabDropTarget) return;
                  const choices = shellDropActionChoices(payload, tabDropTarget, { kind: "tab" });
                  if (choices.length === 0) return;
                  event.preventDefault();
                  event.stopPropagation();
                  actions.setStructureDragActive(false);
                  runShellDropActionChoices(actions, payload, choices, { x: event.clientX, y: event.clientY });
                }}
                onKeyDown={(event) => {
                  if (!readOnly && (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) {
                    void showTabMenu(event);
                    return;
                  }
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    actions.selectTab(tab.id);
                    return;
                  }
                  if (event.key === "ArrowRight") {
                    event.preventDefault();
                    const next = visibleTabs[(index + 1) % visibleTabs.length];
                    if (next) selectAndFocusTab(next.id);
                    return;
                  }
                  if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    const next = visibleTabs[(index - 1 + visibleTabs.length) % visibleTabs.length];
                    if (next) selectAndFocusTab(next.id);
                    return;
                  }
                  if (event.key === "Home") {
                    event.preventDefault();
                    const next = visibleTabs[0];
                    if (next) selectAndFocusTab(next.id);
                    return;
                  }
                  if (event.key === "End") {
                    event.preventDefault();
                    const next = visibleTabs[visibleTabs.length - 1];
                    if (next) selectAndFocusTab(next.id);
                  }
                }}
              >
                <span className="tab-kind-icon" aria-hidden><TabKindIcon location={tab.location} state={state} /></span>
                <MarqueeName className={tab.preview ? "tab-title italic" : "tab-title"}>{`${tab.pinned ? "⌖ " : ""}${title}`}</MarqueeName>
                {dirty ? <Badge className="ml-1.5 size-2 p-0" aria-hidden="true" /> : null}
              </button>
              {!readOnly && !tab.pinned ? <button
                type="button"
                className="tab-close"
                aria-label={`Close ${title} tab`}
                onClick={(event) => {
                  event.stopPropagation();
                  actions.closeTab(tab.id);
                }}
              >
                <CloseIcon size={13} />
              </button> : null}
            </div>
          );
        })}
        </div>
      </ScrollFade>
      {!readOnly ? <ShortcutTooltip label="New tab" shortcut={defaultShortcutLabel("file.new-tab")} open={newTabMenuOpen ? false : undefined}>
        <ToolbarButton type="button" className="new-tab" onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            setNewTabMenuOpen(true);
            void showNewTabMenu(event, group, selectedTab, state).finally(() => setNewTabMenuOpen(false));
          }}
          onContextMenu={(event) => {
            setNewTabMenuOpen(true);
            void showNewTabMenu(event, group, selectedTab, state).finally(() => setNewTabMenuOpen(false));
          }}
          aria-label="New tab" aria-haspopup="menu">
          <Plus size={16} aria-hidden />
        </ToolbarButton>
      </ShortcutTooltip> : null}
      <div
        className="tab-strip-spacer"
        data-file-drop-zone="tab-strip"
        data-tauri-drag-region
        onDragOver={readOnly ? undefined : handleEmptyTabStripDragOver}
        onDrop={readOnly ? undefined : handleEmptyTabStripDrop}
      />
    </div>
  );
}

function showNewTabMenu(event: React.MouseEvent<HTMLButtonElement>, group: WorkspaceGroup, selected: MoleculeTab | null, state: ShellViewState) {
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect();
  const pane = group === "main" ? null : group;
  const location = selected?.location;
  const main = selectedGroupTab(state.tabs, state.activeTabId, useWorkspacePanesStore.getState().selectedTabs, "main")?.location;
  const sourcePath = (location?.kind === "file" ? location.path : location?.kind === "tool" ? location.sourcePath : null)
    ?? state.activeDocument?.path ?? (main?.kind === "file" ? main.path : null);
  const entries = window.BuretteMcpWorkspace
    ? SCREEN_ENTRIES.filter((entry) => entry.location.kind === "launcher" || entry.location.kind === "ketcher")
    : [...SCREEN_ENTRIES];
  if (sourcePath) entries.push(
    { id: "screen-info", text: "Info", icon: "InfoCircle", location: { kind: "tool", tool: "inspector", area: "right", sourcePath } },
    { id: "screen-text", text: "Text", icon: "FileDocument", location: { kind: "tool", tool: "text", area: "right", sourcePath } },
    { id: "screen-interactions", text: "Interactions", icon: "Focus", location: { kind: "tool", tool: "interactions", area: "right" } },
  );
  const items: MenuItemSpec[] = entries.map((entry) => ({
    kind: "item",
    id: `new-tab-${entry.id}`,
    text: entry.text,
    icon: entry.icon,
    accelerator: entry.location.kind === "launcher" ? "CmdOrCtrl+T" : undefined,
    action: () => openScreenInGroup(entry.location, pane, selected?.id),
  }));
  return showNativeContextMenu(items, { x: rect.left, y: rect.bottom + 4 }, { presentation: "dropdown", contentClassName: "workspace-new-tab-menu" });
}
