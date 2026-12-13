import { useProjectOrganization } from "./project-organization";
import { Plus, ChevronDown, ChevronRight, X } from "../ui/app-icons";
import { AnimatedComposeIcon, AnimatedMoreIcon, AnimatedSearchIcon } from "../ui/animated-icons";
import { Button } from "../ui/button";
import { FolderExpandCollapseIcon } from "./folder-expand-collapse-icon";
import { SshProjectDialog } from "../ssh/ssh-project-dialog";
import { SshProjects } from "../ssh/ssh-projects";
import { useSshProjects } from "../../lib/ssh-projects";
import { sidebarCreationItems } from "./context-actions";
import { showNativeContextMenu } from "../native-context-menu";
import { SidebarTooltip } from "./sidebar-tooltip";
import { useDropHighlightReset } from "../../hooks/use-drop-highlight-reset";
import { useId, useMemo, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { filterSidebarProjects, sortSidebarProjects } from "../../lib/sidebar-projects";
import { defaultShortcutLabel } from "../../lib/keyboard-shortcuts";
import { hasStructureDrag, readStructureDragPayload } from "../../lib/structure-drag";
import { isWebDemoWorkspace, webDemoProjectRoot } from "../../lib/web-demo-workspace";
import { runShellDropActionChoices, shellDropActionChoices } from "../drop-action-executor";
import { NativeDropdownMenu } from "../native-dropdown-menu";
import { ScrollFade } from "../scroll-fade";
import { useShellStore } from "../../stores/shell-store";
import { useWorkspaceHistoryStore } from "../../stores/workspace-history-store";
import type { ShellActions, ShellViewState } from "../types";
import { ProjectGroup, ProjectItem } from "./file-tree-node";
import { SCREEN_ENTRIES, openScreen } from "../workspace-panes/pane-actions";
import { TabKindIcon } from "../editor-area/tab-kind-icon";
import { useSidebarStructureDrag } from "./use-sidebar-structure-drag";
import { useWorkspaceMenus } from "../workspace-menus";

const SIDEBAR_TREE_ROW_SELECTOR = ".project-group-row, .project-folder-row, [data-sidebar-structure-path]";

// DOM-based tree keyboard navigation: move focus across visible rows with the
// arrow keys, expand/collapse the focused folder with Right/Left, and jump with
// Home/End. Rows inside a collapsed subtree ([data-expanded="false"]) are skipped.
function handleSidebarTreeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>, select: ReturnType<typeof useWorkspaceMenus>["select"]) {
  if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(SIDEBAR_TREE_ROW_SELECTOR),
  ).filter((row) => !row.closest('[data-expanded="false"]'));
  if (rows.length === 0) return;
  const active = document.activeElement as HTMLElement | null;
  const currentIndex = active ? rows.indexOf(active) : -1;

  if (active && active.hasAttribute("aria-expanded")) {
    const isExpanded = active.getAttribute("aria-expanded") === "true";
    if (event.key === "ArrowRight" && !isExpanded) {
      event.preventDefault();
      active.click();
      return;
    }
    if (event.key === "ArrowLeft" && isExpanded) {
      event.preventDefault();
      active.click();
      return;
    }
  }

  let nextIndex = currentIndex;
  switch (event.key) {
    case "ArrowDown":
    case "ArrowRight":
      nextIndex = currentIndex < 0 ? 0 : Math.min(rows.length - 1, currentIndex + 1);
      break;
    case "ArrowUp":
    case "ArrowLeft":
      nextIndex = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1);
      break;
    case "Home":
      nextIndex = 0;
      break;
    case "End":
      nextIndex = rows.length - 1;
      break;
  }
  const nextRow = rows[nextIndex];
  if (nextRow && nextRow !== active) {
    event.preventDefault();
    nextRow.focus();
    const path = nextRow.dataset.sidebarStructurePath;
    if (event.shiftKey && path) select(path, { ...event, currentTarget: nextRow });
  }
}

export function FileBrowser({
  state,
  actions,
  presentation = "sidebar",
}: {
  state: ShellViewState;
  actions: ShellActions;
  presentation?: "sidebar" | "panel";
}) {
  const id = useId();
  const sidebar = presentation === "sidebar";
  const treeId = sidebar ? "sidebar" : id;
  const menus = useWorkspaceMenus();
  const [sshDialogOpen, setSshDialogOpen] = useState(false);
  const sshProjects = useSshProjects();
  const hiddenProjectRoots = useShellStore((store) => store.hiddenProjectRoots);
  const organization = useProjectOrganization();
  const [pinnedOpen, setPinnedOpen] = useState(true);
  const [ketcherDropActive, setKetcherDropActive] = useState(false);
  useDropHighlightReset(setKetcherDropActive);
  const hideProjectPreviews = sidebar && state.buildInfo.isAgentShell && !state.workspacePath;
  const sidebarQuery = state.sidebarQuery.trim();
  const hasSidebarQuery = sidebarQuery.length > 0;
  const visibleProjects = useMemo(() => hideProjectPreviews ? [] : sortSidebarProjects(
    filterSidebarProjects(state.sidebarProjects, state.sidebarQuery), organization.sort,
  ), [hideProjectPreviews, state.sidebarProjects, state.sidebarQuery, organization.sort]);
  const pinnedItems = useMemo(() => visibleProjects.flatMap((project) => project.items.filter((item) => item.isPinned)), [visibleProjects]);
  const pinnedProjects = visibleProjects.filter((project) => project.isPinned);
  const recentProjects = visibleProjects.filter((project) => !project.isPinned);
  const hasPinned = pinnedProjects.length > 0 || pinnedItems.length > 0
    || (!hideProjectPreviews && sshProjects.some((project) => project.pinned && `${project.name} ${project.host} ${project.root}`.toLowerCase().includes(sidebarQuery.toLowerCase())));
  const pinnedExpanded = pinnedOpen || hasSidebarQuery;
  const projectsExpanded = state.projectsOpen || hasSidebarQuery;
  const visibleProjectIds = visibleProjects.map((project) => project.id);
  const allVisibleProjectsExpanded = visibleProjectIds.length > 0
    && visibleProjectIds.every((projectId) => state.expandedProjectIds.includes(projectId));
  const ketcherDrag = useSidebarStructureDrag({
    actions,
    getPayload: () => ({
      paths: [],
      records: [],
      items: [{
        kind: "ketcher",
        title: "Molecular editor",
        detail: "Molecule sketch editor",
      }],
    }),
    state,
  });

  const toggleAllProjectFolders = () => {
    if (!projectsExpanded) actions.toggleProjectsOpen();
    actions.setExpandedProjectIds(allVisibleProjectsExpanded ? [] : state.sidebarProjects.map((project) => project.id));
  };

  const handleKetcherDragOver = (event: ReactDragEvent<HTMLButtonElement>) => {
    if (!hasStructureDrag(event.dataTransfer)) return;
    const payload = readStructureDragPayload(event.dataTransfer);
    if (shellDropActionChoices(payload, { kind: "ketcher" }, { kind: "unknown" }).length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setKetcherDropActive(true);
  };

  const handleKetcherDragLeave = (event: ReactDragEvent<HTMLButtonElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setKetcherDropActive(false);
  };

  const handleKetcherDrop = (event: ReactDragEvent<HTMLButtonElement>) => {
    if (!hasStructureDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const payload = readStructureDragPayload(event.dataTransfer);
    const choices = shellDropActionChoices(payload, { kind: "ketcher" }, { kind: "unknown" });
    if (choices.length === 0) return;
    setKetcherDropActive(false);
    actions.setStructureDragActive(false);
    runShellDropActionChoices(actions, payload, choices, { x: event.clientX, y: event.clientY });
  };

  return (
    <ScrollFade className="sidebar-scroll" onContextMenu={event => {
      if ((event.target as HTMLElement).closest('[role="treeitem"], button, input')) return;
      event.preventDefault();
      void showNativeContextMenu(sidebarCreationItems(state, actions), { x: event.clientX, y: event.clientY });
    }}>
      {sidebar && <div className="sidebar-browser-header">
        <NativeDropdownMenu
          side="bottom"
          align="start"
          items={[
            { kind: "item", id: "header-add-project", text: "Add project folder…", icon: "FolderPlus", action: () => { void actions.chooseWorkspace(); } },
            { kind: "item", id: "header-open-project", text: "Open active project folder", icon: "FolderOpen", action: () => { void actions.openWorkspaceFolder(); } },
          ]}
          trigger={(
            <button type="button" className="sidebar-browser-brand" aria-label="Workspace actions">
              <strong className="sidebar-browser-title">Burette</strong>
              <ChevronDown size={14} className="sidebar-browser-brand-chevron" aria-hidden />
            </button>
          )}
        />
        <SidebarTooltip label={`Search commands and structures (${defaultShortcutLabel("view.command-palette")})`}>
          <button
            type="button"
            className="sidebar-search-toggle"
            data-sidebar-search-toggle
            onClick={() => { actions.setSidebarQuery(""); actions.openCommandPalette(); }}
            aria-label="Search commands and structures"
            aria-haspopup="dialog"
          >
            <AnimatedSearchIcon size={16} />
          </button>
        </SidebarTooltip>
      </div>}
      {menus.batch?.progress && <div className="flex items-center gap-2 px-3 py-1" role="status" aria-live="polite">
        <span className="min-w-0 flex-1 truncate text-sm tabular-nums">Opening {menus.batch.progress.completed} of {menus.batch.progress.total}…</span>
        <Button variant="ghost" size="icon-xs" aria-label="Cancel opening files" onClick={menus.batch.cancel}><X size={14} aria-hidden="true" /></Button>
      </div>}
      {/* Keep secondary screens in the new-tab menu and pane switchers. */}
      {sidebar && SCREEN_ENTRIES.filter(entry => entry.location.kind === "launcher").map(entry => {
        const current = !state.activeTab?.pane && state.activeTab?.location.kind === entry.location.kind;
        return <button key={entry.id} type="button" className="sidebar-tool-row" aria-current={current ? "page" : undefined}
          onClick={() => openScreen(entry.location)}>
          <span className="sidebar-tool-icon" aria-hidden="true"><TabKindIcon location={entry.location} state={state} /></span>
          <span className="sidebar-tool-label">{entry.text}</span>
        </button>;
      })}
      {sidebar && <SidebarTooltip label="Open molecular editor">
        <button
          type="button"
          className="sidebar-tool-row"
          aria-current={!state.activeTab?.pane && state.activeTab?.location.kind === "ketcher" ? "page" : undefined}
          data-file-drop-zone="ketcher"
          draggable
          onMouseDown={ketcherDrag.onMouseDown}
          onClickCapture={ketcherDrag.onClickCapture}
          onClick={actions.openKetcher}
          onDragStart={ketcherDrag.onDragStart}
          onDragEnd={ketcherDrag.onDragEnd}
          onDragOver={handleKetcherDragOver}
          onDragLeave={handleKetcherDragLeave}
          onDrop={handleKetcherDrop}
          data-drop-active={ketcherDropActive || undefined}
          aria-label="Open molecular editor"
        >
          <span className="sidebar-tool-icon" aria-hidden="true">
            <AnimatedComposeIcon size={16} />
          </span>
          <span className="sidebar-tool-label">Molecular editor</span>
        </button>
      </SidebarTooltip>}
      {hasPinned && (
        <section className="sidebar-section pinned-section" aria-label="Pinned">
          <div className="sidebar-section-header">
            <SidebarTooltip label={pinnedExpanded ? "Collapse pinned" : "Expand pinned"}>
              <button
                type="button"
                className="sidebar-section-title-button"
                onClick={() => setPinnedOpen((value) => !value)}
                aria-expanded={pinnedExpanded}
                aria-controls={`${treeId}-pinned-tree`}
              >
                <span>Pinned</span>
                <span className={pinnedExpanded ? "sidebar-section-chevron expanded" : "sidebar-section-chevron"} aria-hidden="true">
                  <ChevronRight size={14} aria-hidden />
                </span>
              </button>
            </SidebarTooltip>
          </div>
          {pinnedExpanded && (
            <div className="project-tree pinned-structures" role="tree" aria-multiselectable="true" id={`${treeId}-pinned-tree`} onKeyDown={event => handleSidebarTreeKeyDown(event, menus.select)}>
              {pinnedProjects.map((project) => (
                <ProjectGroup key={project.id} project={project} state={state} actions={actions}
                  expandFoldersByDefault={isWebDemoWorkspace() && project.rootPath === webDemoProjectRoot()} />
              ))}
              {pinnedItems.map((item) => (
                <ProjectItem key={`pinned:${item.key}`} item={item} state={state} actions={actions} nested={false} />
              ))}
              <SshProjects actions={actions} state={state} query={sidebarQuery} organization={organization.organization} sort={organization.sort} section="pinned" />
            </div>
          )}
        </section>
      )}
      {!hideProjectPreviews && (
      <section className="sidebar-section" aria-label="Projects">
        <div className="sidebar-section-header">
          <button
            type="button"
            className="sidebar-section-title-button"
            onClick={actions.toggleProjectsOpen}
            aria-expanded={projectsExpanded}
            aria-controls={`${treeId}-projects-tree`}
          >
            <span>Projects</span>
            <span className={projectsExpanded ? "sidebar-section-chevron expanded" : "sidebar-section-chevron"} aria-hidden="true">
              <ChevronRight size={14} aria-hidden />
            </span>
          </button>

          <button
            type="button"
            className="sidebar-section-menu-button sidebar-expand-projects"
            aria-label={allVisibleProjectsExpanded ? "Collapse all project folders" : "Expand all project folders"}
            onClick={toggleAllProjectFolders}
          >
            <FolderExpandCollapseIcon collapse={allVisibleProjectsExpanded} />
          </button>
          <NativeDropdownMenu
            items={[
              ...organization.items,
              { kind: "separator" },
              {
                kind: "item",
                id: "add-project-folder",
                text: "Add project folder…",
                action: () => {
                  void actions.chooseWorkspace();
                },
              },
              { kind: "separator" },
              state.sidebarProjects.length === 0 && hiddenProjectRoots.length > 0
                ? {
                    kind: "item",
                    id: "show-hidden-files",
                    text: "Show hidden files",
                    action: () => {
                      // One history entry, so Cmd+Z hides them again in one step.
                      const history = useWorkspaceHistoryStore.getState();
                      history.beginHistoryGroup("Show hidden files", "workspace");
                      for (const root of hiddenProjectRoots) useShellStore.getState().addProjectRoot(root);
                      history.commitHistoryGroup();
                    },
                  }
                : {
                    kind: "item",
                    id: "hide-all-files",
                    text: "Hide all files",
                    disabled: state.sidebarProjects.length === 0,
                    action: () => {
                      // Group the per-project removals so one Cmd+Z restores them all.
                      const history = useWorkspaceHistoryStore.getState();
                      history.beginHistoryGroup("Hide all files", "workspace");
                      for (const project of state.sidebarProjects) {
                        if (project.rootPath) actions.removeProjectRoot(project.rootPath);
                      }
                      history.commitHistoryGroup();
                    },
                  },
              {
                kind: "item",
                id: "close-all-tabs",
                text: "Close all tabs",
                action: actions.clearAllDocuments,
              },
            ]}
            trigger={(
              <button
                type="button"
                className="sidebar-section-menu-button"
                aria-label="Project options"
              >
                <AnimatedMoreIcon size={16} />
              </button>
            )}
          />
          <button type="button" className="sidebar-section-menu-button sidebar-add-project" aria-label="Add project" onClick={() => setSshDialogOpen(true)}><Plus size={16} /></button>
        </div>
        {projectsExpanded && (
          visibleProjects.length === 0 && sshProjects.length === 0 ? (
            <div className="empty-sidebar">
              {hasSidebarQuery ? "No matching projects or structures" : "No project structures yet"}
            </div>
          ) : (
            <div className="project-tree" role="tree" aria-multiselectable="true" id={`${treeId}-projects-tree`} onKeyDown={event => handleSidebarTreeKeyDown(event, menus.select)}>
              {organization.organization === "connection" && recentProjects.length > 0 && <div className="ssh-project-section-title">This computer</div>}
              {recentProjects.map((project) => (
                <ProjectGroup
                  key={project.id}
                  project={project}
                  state={state}
                  actions={actions}
                  expandFoldersByDefault={isWebDemoWorkspace() && project.rootPath === webDemoProjectRoot()}
                />
              ))}
              <SshProjects actions={actions} state={state} query={sidebarQuery} organization={organization.organization} sort={organization.sort} section="recent" />
            </div>
          )
        )}
      </section>
      )}
      {sshDialogOpen && <SshProjectDialog open onOpenChange={setSshDialogOpen} onLocal={actions.chooseWorkspace} />}
    </ScrollFade>
  );
}
