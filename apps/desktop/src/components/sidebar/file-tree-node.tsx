import { FolderExpandCollapseIcon } from "./folder-expand-collapse-icon";
import { TreeCollapse } from "./tree-collapse";
import { VirtualProjectItem } from "./virtual-project-item";
import { useWorkspaceMenus } from "../workspace-menus";
import { SidebarTooltip } from "./sidebar-tooltip";
import { Pin, PinFilled } from "../ui/app-icons";
import { AnimatedMoreIcon } from "../ui/animated-icons";
import { SidebarFolderIcon } from "./sidebar-folder-icon";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import type { SidebarProject, SidebarProjectItem } from "../../lib/sidebar-projects";
import { hasStructureDrag, readStructureDragPayload, type StructureDragPayload } from "../../lib/structure-drag";
import { runShellDropActionChoices, shellDropActionChoices } from "../drop-action-executor";

import { MarqueeName } from "../marquee-name";
import { rendererLabel } from "../format";
import { showNativeContextMenu } from "../native-context-menu";
import type { ShellActions, ShellViewState } from "../types";
import { FileKindIcon, fileKindForPath } from "./file-kind-icon";
import { folderHoverCard, structureHoverCard, useSidebarHoverCard } from "./sidebar-hover-card";
import { useSidebarStructureDrag } from "./use-sidebar-structure-drag";
import { openSidebarFile } from "../../lib/sidebar-file-preview";
import { useSourceEditing } from "../../lib/source-editing/context";

const COLLAPSED_PROJECT_ITEM_LIMIT = 5;
// Collapse only when at least two rows would hide behind "Show more".
const COLLAPSE_PROJECT_ITEMS_FROM = 7;

type ProjectTreeNode =
  | {
    kind: "folder";
    key: string;
    name: string;
    path: string;
    children: ProjectTreeNode[];
  }
  | {
    kind: "item";
    key: string;
    item: SidebarProjectItem;
  };

export function ProjectGroup({
  project,
  state,
  actions,
  expandFoldersByDefault = false,
}: {
  project: SidebarProject;
  state: ShellViewState;
  actions: ShellActions;
  expandFoldersByDefault?: boolean;
}) {

  const menus = useWorkspaceMenus();
  // Folders come only from the files they contain, so a folder without
  // anything Burette opens never takes a row.
  const projectTree = useMemo(() => buildProjectTree(project.items), [project.items]);
  const defaultExpandedFolderPaths = useMemo(
    () => expandFoldersByDefault ? collectProjectFolderPaths(projectTree) : singleFolderChain(projectTree),
    [expandFoldersByDefault, projectTree],
  );
  const [showAllItems, setShowAllItems] = useState(false);
  const [expandedFolderPaths, setExpandedFolderPaths] = useState<Set<string>>(() => new Set(defaultExpandedFolderPaths));
  const [showAllFolderPaths, setShowAllFolderPaths] = useState<Set<string>>(() => new Set());
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(project.title);
  const folderExpansionChangedRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const skipRenameCommitRef = useRef(false);
  const sidebarQuery = state.sidebarQuery.trim();
  const hasSidebarQuery = sidebarQuery.length > 0;
  const expanded = hasSidebarQuery || state.expandedProjectIds.includes(project.id);
  const canRenameProject = Boolean(project.rootPath);
  // A search shows every match inline. Closed folders and overflow tails are
  // mounted on demand; TreeCollapse retains them only through the closing slide.
  const limitItems = !hasSidebarQuery && projectTree.length >= COLLAPSE_PROJECT_ITEMS_FROM;
  const leadingTree = limitItems ? projectTree.slice(0, COLLAPSED_PROJECT_ITEM_LIMIT) : projectTree;
  const trailingTree = limitItems ? projectTree.slice(COLLAPSED_PROJECT_ITEM_LIMIT) : [];
  const hiddenItemCount = trailingTree.length;
  const sidebarDrag = useSidebarStructureDrag({
    actions,
    disabled: renaming,
    getPayload: () => sidebarProjectItemsDragPayload(project.items, project.rootPath),
    state,
  });
  const hoverCard = useSidebarHoverCard(folderHoverCard({
    title: project.title,
    path: project.rootPath,
    items: project.items,
    pinned: project.isPinned,
  }));

  useEffect(() => {
    if (!renaming) setRenameDraft(project.title);
  }, [project.title, renaming]);

  useEffect(() => {
    if (folderExpansionChangedRef.current) return;
    setExpandedFolderPaths(new Set(defaultExpandedFolderPaths));
  }, [defaultExpandedFolderPaths, expandFoldersByDefault]);

  useEffect(() => {
    if (!renaming) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renaming]);

  useEffect(() => {
    const expandAll = (event: Event) => {
      const expanded = (event as CustomEvent<boolean>).detail;
      setExpandedFolderPaths(new Set(expanded ? collectProjectFolderPaths(projectTree) : []));
      setShowAllItems(expanded);
      setShowAllFolderPaths(new Set(expanded ? collectProjectFolderPaths(projectTree) : []));
    };
    window.addEventListener("burette-sidebar-expand-all", expandAll);
    return () => window.removeEventListener("burette-sidebar-expand-all", expandAll);
  }, [projectTree]);

  const handleToggle = () => {
    if (renaming) return;
    if (!expanded) setExpandedFolderPaths(current => new Set([...current, ...singleFolderChain(projectTree)]));
    actions.toggleProjectExpanded(project.id);
  };

  // Every click toggles, as in Codex: rapid clicks are not a double click.
  const handleRowClick = () => handleToggle();

  const handleRowMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.detail < 2) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const startRename = () => {
    if (!canRenameProject) return;
    skipRenameCommitRef.current = false;
    setRenameDraft(project.title);
    setRenaming(true);
  };

  const cancelRename = () => {
    skipRenameCommitRef.current = true;
    setRenameDraft(project.title);
    setRenaming(false);
  };

  const commitRename = () => {
    if (skipRenameCommitRef.current) {
      skipRenameCommitRef.current = false;
      return;
    }
    if (!project.rootPath) {
      cancelRename();
      return;
    }
    actions.renameProjectRoot(project.rootPath, renameDraft);
    setRenaming(false);
  };

  const handleRecursiveToggle = () => {
    const folderPaths = collectProjectFolderPaths(projectTree);
    folderExpansionChangedRef.current = true;
    setExpandedFolderPaths((current) => {
      const next = new Set(current);
      for (const folderPath of folderPaths) {
        if (expanded) next.delete(folderPath);
        else next.add(folderPath);
      }
      return next;
    });
    actions.toggleProjectExpanded(project.id);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "F2") {
      event.preventDefault();
      event.stopPropagation();
      startRename();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleToggle();
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void showNativeContextMenu(menus.folder(project, project.rootPath ?? "", true, startRename), { x: event.clientX, y: event.clientY });
  };
  const toggleFolderPath = (path: string) => {
    const descendantPaths = collectProjectFolderPathsFor(projectTree, path).slice(1);
    folderExpansionChangedRef.current = true;
    setExpandedFolderPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
        for (const descendantPath of descendantPaths) next.delete(descendantPath);
        for (const child of singleFolderChain(childrenForFolder(projectTree, path))) next.add(child);
      }
      return next;
    });
  };
  const toggleFolderPathRecursive = (path: string) => {
    const folderPaths = collectProjectFolderPathsFor(projectTree, path);
    folderExpansionChangedRef.current = true;
    setExpandedFolderPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        for (const folderPath of folderPaths) next.delete(folderPath);
      } else {
        for (const folderPath of folderPaths) next.add(folderPath);
      }
      return next;
    });
  };
  const toggleShowAllFolderPath = (path: string) => {
    setShowAllFolderPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };
  const renderNode = (node: ProjectTreeNode) => (
    <ProjectTreeNodeView
      key={node.key}
      node={node}
      project={project}
      state={state}
      actions={actions}
      depth={1}
      expandedFolderPaths={expandedFolderPaths}
      showAllFolderPaths={showAllFolderPaths}
      forceExpanded={hasSidebarQuery}
      virtualizeItems={project.items.length > 100}
      toggleFolderPath={toggleFolderPath}
      toggleFolderPathRecursive={toggleFolderPathRecursive}
      toggleShowAllFolderPath={toggleShowAllFolderPath}
    />
  );

  return (
    <div className="project-group" role="listitem">
      <div
        role="treeitem"
        tabIndex={0}
        className="project-group-row"
        {...hoverCard}
        data-drop-directory={project.rootPath ?? undefined}
        draggable={!renaming && project.items.length > 0}
        onMouseDown={(event) => {
          handleRowMouseDown(event);
          sidebarDrag.onMouseDown(event);
        }}
        onClickCapture={sidebarDrag.onClickCapture}
        onClick={handleRowClick}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onContextMenu={handleContextMenu}
        onDragStart={sidebarDrag.onDragStart}
        onDragEnd={sidebarDrag.onDragEnd}
        onKeyDown={handleKeyDown}
        aria-expanded={expanded}
        aria-label={`${project.title}, ${project.items.length} file${project.items.length === 1 ? "" : "s"}`}
      >
        <SidebarFolderIcon expanded={expanded} />
        <span className="project-group-copy">
          {renaming ? (
            <input
              ref={renameInputRef}
              className="project-group-title-input"
              value={renameDraft}
              aria-label={`Rename ${project.title}`}
              onChange={(event) => setRenameDraft(event.currentTarget.value)}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitRename();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  cancelRename();
                }
              }}
              onBlur={commitRename}
            />
          ) : (
            <MarqueeName className="project-group-title">{project.title}</MarqueeName>
          )}
        </span>
        <button
          type="button"
          className="project-folder-toggle-button"
          aria-label={expanded ? `Collapse ${project.title}` : `Expand ${project.title}`}
          onClick={(event) => {
            event.stopPropagation();
            handleRecursiveToggle();
          }}
        >
          <FolderExpandCollapseIcon collapse={expanded} />
        </button>
        <span className="project-group-actions">
          {project.rootPath && (
            <FolderPinButton
              pinned={project.isPinned}
              title={project.title}
              onToggle={() => actions.togglePinnedProjectRoot(project.rootPath!)}
            />
          )}
          <button
            type="button"
            className="project-group-menu-button"
            aria-label={`${project.title} options`}
            aria-haspopup="menu"
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              void showNativeContextMenu(menus.folder(project, project.rootPath ?? "", true, startRename), { x: rect.left, y: rect.bottom }, { presentation: "dropdown" });
            }}
          >
            <MoreIcon />
          </button>
        </span>
      </div>
      <TreeCollapse
        className="project-group-children-shell"
        open={expanded}
      >
        {() => <div className="project-children" role="list">
          {leadingTree.map(renderNode)}
          {limitItems && (
            <>
              <TreeCollapse
                className="project-tail-shell"
                open={showAllItems}
              >
                {() => <div className="project-tail">
                  {trailingTree.map(renderNode)}
                </div>}
              </TreeCollapse>
              <button
                type="button"
                className="project-show-more"
                onClick={() => setShowAllItems((value) => !value)}
                aria-expanded={showAllItems}
                aria-label={showAllItems ? `Show fewer files in ${project.title}` : `Show ${hiddenItemCount} more files in ${project.title}`}
              >
                {showAllItems ? "Show less" : "Show more"}
              </button>
            </>
          )}
        </div>}
      </TreeCollapse>
    </div>
  );
}

function ProjectTreeNodeView({
  node,
  project,
  state,
  actions,
  depth,
  expandedFolderPaths,
  showAllFolderPaths,
  forceExpanded,
  virtualizeItems,
  toggleFolderPath,
  toggleFolderPathRecursive,
  toggleShowAllFolderPath,
}: {
  node: ProjectTreeNode;
  project: SidebarProject;
  state: ShellViewState;
  actions: ShellActions;
  depth: number;
  expandedFolderPaths: Set<string>;
  showAllFolderPaths: Set<string>;
  forceExpanded: boolean;
  virtualizeItems: boolean;
  toggleFolderPath: (path: string) => void;
  toggleFolderPathRecursive: (path: string) => void;
  toggleShowAllFolderPath: (path: string) => void;
}) {
  if (node.kind === "item") {
    return (
      <ProjectItemNodeView
        item={node.item}
        state={state}
        actions={actions}
        depth={depth}
        virtualizeItems={virtualizeItems}
      />
    );
  }
  return (
    <ProjectFolderNodeView
      node={node}
      project={project}
      state={state}
      actions={actions}
      depth={depth}
      expandedFolderPaths={expandedFolderPaths}
      showAllFolderPaths={showAllFolderPaths}
      forceExpanded={forceExpanded}
      virtualizeItems={virtualizeItems}
      toggleFolderPath={toggleFolderPath}
      toggleFolderPathRecursive={toggleFolderPathRecursive}
      toggleShowAllFolderPath={toggleShowAllFolderPath}
    />
  );
}

function ProjectItemNodeView({
  item,
  state,
  actions,
  depth,
  virtualizeItems,
}: {
  item: SidebarProjectItem;
  state: ShellViewState;
  actions: ShellActions;
  depth: number;
  virtualizeItems: boolean;
}) {
  const menus = useWorkspaceMenus();
  const renderItem = () => <ProjectItem item={item} state={state} actions={actions} depth={depth} />;
  return virtualizeItems
    ? <VirtualProjectItem item={item} selected={menus.selected.has(item.path)} retainMounted={state.structureDragActive}>{renderItem}</VirtualProjectItem>
    : renderItem();
}

function ProjectFolderNodeView({
  node,
  project,
  state,
  actions,
  depth,
  expandedFolderPaths,
  showAllFolderPaths,
  forceExpanded,
  virtualizeItems,
  toggleFolderPath,
  toggleFolderPathRecursive,
  toggleShowAllFolderPath,
}: {
  node: Extract<ProjectTreeNode, { kind: "folder" }>;
  project: SidebarProject;
  state: ShellViewState;
  actions: ShellActions;
  depth: number;
  expandedFolderPaths: Set<string>;
  showAllFolderPaths: Set<string>;
  forceExpanded: boolean;
  virtualizeItems: boolean;
  toggleFolderPath: (path: string) => void;
  toggleFolderPathRecursive: (path: string) => void;
  toggleShowAllFolderPath: (path: string) => void;
}) {
  const menus = useWorkspaceMenus();

  const expanded = forceExpanded || expandedFolderPaths.has(node.path);
  const folderPath = project.rootPath ? `${project.rootPath}/${node.path}` : null;
  const displayName = folderPath ? state.projectNameOverrides?.[folderPath]?.trim() || node.name : node.name;
  const handleToggle = () => {
    if (!forceExpanded) toggleFolderPath(node.path);
  };
  const handleRowClick = () => handleToggle();
  const startRename = () => {
    if (!folderPath) return;
    const command = menus.folder(project, folderPath, false, () => {}).find(entry => entry.kind === "item" && entry.id === "rename-folder");
    if (command?.kind === "item") command.action?.();
  };

  const handleRowMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.detail < 2) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "F2") {
      event.preventDefault();
      event.stopPropagation();
      startRename();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleToggle();
    }
  };
  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void showNativeContextMenu(menus.folder(project, folderPath ?? "", false, startRename), { x: event.clientX, y: event.clientY });
  };
  const sidebarDrag = useSidebarStructureDrag({
    actions,
    getPayload: () => sidebarProjectItemsDragPayload(projectTreeNodeItems(node), folderPath),
    state,
  });
  const nodeItems = useMemo(() => projectTreeNodeItems(node), [node]);
  const hoverCard = useSidebarHoverCard(folderHoverCard({ title: displayName, path: folderPath, items: nodeItems }));
  const showAllChildren = showAllFolderPaths.has(node.path);
  const limitChildren = !forceExpanded && node.children.length >= COLLAPSE_PROJECT_ITEMS_FROM;
  const leadingChildren = limitChildren ? node.children.slice(0, COLLAPSED_PROJECT_ITEM_LIMIT) : node.children;
  const trailingChildren = limitChildren ? node.children.slice(COLLAPSED_PROJECT_ITEM_LIMIT) : [];
  const hiddenChildCount = trailingChildren.length;
  const renderChild = (child: ProjectTreeNode) => (
    <ProjectTreeNodeView
      key={child.key}
      node={child}
      project={project}
      state={state}
      actions={actions}
      depth={depth + 1}
      expandedFolderPaths={expandedFolderPaths}
      showAllFolderPaths={showAllFolderPaths}
      forceExpanded={forceExpanded}
      virtualizeItems={virtualizeItems}
      toggleFolderPath={toggleFolderPath}
      toggleFolderPathRecursive={toggleFolderPathRecursive}
      toggleShowAllFolderPath={toggleShowAllFolderPath}
    />
  );

  return (
    <div className="project-folder-node" role="listitem">
      <div
        role="treeitem"
        tabIndex={0}
        className="project-folder-row"
        {...hoverCard}
        data-drop-directory={project.rootPath ? `${project.rootPath}/${node.path}` : undefined}
        style={projectDepthStyle(depth)}
        draggable
        onMouseDown={(event) => {
          handleRowMouseDown(event);
          sidebarDrag.onMouseDown(event);
        }}
        onClickCapture={sidebarDrag.onClickCapture}
        onClick={handleRowClick}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onContextMenu={handleContextMenu}
        onDragStart={sidebarDrag.onDragStart}
        onDragEnd={sidebarDrag.onDragEnd}
        onKeyDown={handleKeyDown}
        aria-expanded={expanded}
        aria-label={node.path}
      >
        <SidebarFolderIcon expanded={expanded} />
        <MarqueeName className="project-folder-name">{displayName}</MarqueeName>
        <button
          type="button"
          className="project-folder-toggle-button"
          aria-label={expanded ? `Collapse ${node.path}` : `Expand ${node.path}`}
          onClick={(event) => {
            event.stopPropagation();
            if (!forceExpanded) toggleFolderPathRecursive(node.path);
          }}
        >
          <FolderExpandCollapseIcon collapse={expanded} />
        </button>
        {folderPath && (
          <FolderPinButton
            className="project-row-pin"
            pinned={false}
            title={displayName}
            onToggle={() => actions.togglePinnedProjectRoot(folderPath)}
          />
        )}
      </div>
      <TreeCollapse
        className="project-folder-children-shell"
        open={expanded}
      >
        {() => <div className="project-folder-children" role="list">
          {leadingChildren.map(renderChild)}
          {limitChildren && (
            <>
              <TreeCollapse
                className="project-tail-shell"
                open={showAllChildren}
              >
                {() => <div className="project-tail">
                  {trailingChildren.map(renderChild)}
                </div>}
              </TreeCollapse>
              <button
                type="button"
                className="project-show-more"
                style={projectDepthStyle(depth + 1)}
                onClick={() => toggleShowAllFolderPath(node.path)}
                aria-expanded={showAllChildren}
                aria-label={showAllChildren ? `Show fewer files in ${node.path}` : `Show ${hiddenChildCount} more files in ${node.path}`}
              >
                {showAllChildren ? "Show less" : "Show more"}
              </button>
            </>
          )}
        </div>}
      </TreeCollapse>
    </div>
  );
}

export function ProjectItem({
  item,
  state,
  actions,
  nested = true,
  depth,
}: {
  item: SidebarProjectItem;
  state: ShellViewState;
  actions: ShellActions;
  nested?: boolean;
  depth?: number;
}) {
  const menus = useWorkspaceMenus();
  const sidebarDrag = useSidebarStructureDrag({
    actions,
    getPayload: () => sidebarProjectItemsDragPayload(menus.selected.has(item.path)
      ? Array.from(new Map(state.sidebarProjects.flatMap(project => project.items)
        .filter(file => menus.selected.has(file.path)).map(file => [file.path, file])).values()) : [item]),
    state,
  });
  const hoverCard = useSidebarHoverCard(structureHoverCard(item));
  const sourceEditing = useSourceEditing();
  const previewState = useRef({ state, actions, sourceEditing });
  previewState.current = { state, actions, sourceEditing };
  const openItem = (permanent = false) => {
    void openSidebarFile(item.path, permanent, () => previewState.current.actions, document => {
      const current = previewState.current;
      const source = current.sourceEditing?.sessionForDocument(document);
      return current.state.dirtyGridDocuments.has(document.id) || Boolean(source?.dirty || source?.saving);
    }, id => previewState.current.state.tabs.some(tab => tab.id === id)).catch(error => console.warn("Sidebar file open failed", error));
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!menus.select(item.path, event)) openItem(true);
    }
  };

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasStructureDrag(event.dataTransfer)) return;
    const payload = readStructureDragPayload(event.dataTransfer);
    if (shellDropActionChoices(payload, sidebarDropTarget(item, state), { kind: "sidebar" }).length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
  };
  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasStructureDrag(event.dataTransfer)) return;
    const payload = readStructureDragPayload(event.dataTransfer);
    const choices = shellDropActionChoices(payload, sidebarDropTarget(item, state), { kind: "sidebar" });
    if (choices.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    actions.setStructureDragActive(false);
    runShellDropActionChoices(actions, payload, choices, { x: event.clientX, y: event.clientY });
  };
  const handleContextMenu = async (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const paths = menus.selected.has(item.path) ? Array.from(menus.selected) : [item.path];
    void showNativeContextMenu(await menus.files(paths), { x: event.clientX, y: event.clientY });
  };
  const className = [
    "project",
    item.isActive ? "active" : "",
    menus.selected.has(item.path) ? "selected" : "",
    item.isPinned ? "pinned" : "",
    nested ? "nested-project" : "",
  ].filter(Boolean).join(" ");
  const fileKind = fileKindForPath(item.path, item.extension);

  return (
    <div
      role="treeitem"
      tabIndex={0}
      draggable
      className={className}
      {...hoverCard}
      style={projectDepthStyle(depth ?? (nested ? 1 : 0))}
      data-sidebar-structure-path={item.path}
      data-sidebar-structure-renderer={item.renderer}
      data-sidebar-structure-document-id={item.documentId ?? undefined}
      data-drop-document-path={item.path}
      data-drop-document-renderer={item.renderer}
      data-drop-document-id={item.documentId ?? undefined}
      onMouseDown={sidebarDrag.onMouseDown}
      onClickCapture={sidebarDrag.onClickCapture}
      onClick={event => { if (!menus.select(item.path, event)) openItem(); }}
      onDoubleClick={event => { event.preventDefault(); openItem(true); }}
      aria-selected={menus.selected.has(item.path)}
      onDragStart={sidebarDrag.onDragStart}
      onDragEnd={sidebarDrag.onDragEnd}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onContextMenu={handleContextMenu}
      onKeyDown={handleKeyDown}
      aria-label={`${item.relativePath}, ${rendererLabel(item.renderer)}${item.isPinned ? ", pinned" : ""}`}
    >
      <span className="project-icon" data-file-kind={fileKind} aria-hidden="true">
        <FileKindIcon kind={fileKind} />
      </span>
      <span className="project-copy">
        <MarqueeName className="project-name">{item.title}</MarqueeName>
      </span>
      <span className="project-actions">
        <SidebarTooltip label={item.isPinned ? "Unpin structure" : "Pin structure"}>
          <button
            type="button"
            className={item.isPinned ? "pin-hit pinned" : "pin-hit"}
            aria-label={(item.isPinned ? "Unpin " : "Pin ") + item.title}
            onClick={(event) => {
              event.stopPropagation();
              actions.togglePinnedStructure(item.path);
            }}
          >
            <PinIcon pinned={item.isPinned} />
          </button>
        </SidebarTooltip>
      </span>
    </div>
  );
}

function buildProjectTree(items: SidebarProjectItem[]) {
  const roots: ProjectTreeNode[] = [];
  const folders = new Map<string, Extract<ProjectTreeNode, { kind: "folder" }>>();

  const childrenFor = (folderPath: string | null): ProjectTreeNode[] => {
    if (!folderPath) return roots;
    let folder = folders.get(folderPath);
    if (!folder) {
      const segments = folderPath.split("/");
      folder = {
        kind: "folder",
        key: `folder:${folderPath}`,
        name: segments.at(-1) ?? folderPath,
        path: folderPath,
        children: [],
      };
      folders.set(folderPath, folder);
      const parentPath = segments.length > 1 ? segments.slice(0, -1).join("/") : null;
      childrenFor(parentPath).push(folder);
    }
    return folder.children;
  };

  for (const item of items) {
    const segments = item.relativePath.split("/").filter(Boolean);
    const parentPath = segments.length > 1 ? segments.slice(0, -1).join("/") : null;
    childrenFor(parentPath).push({
      kind: "item",
      key: item.key,
      item,
    });
  }

  return roots;
}

function singleFolderChain(nodes: ProjectTreeNode[]): string[] {
  const paths: string[] = [];
  while (nodes.length === 1 && nodes[0].kind === "folder") {
    paths.push(nodes[0].path);
    nodes = nodes[0].children;
  }
  return paths;
}

function childrenForFolder(nodes: ProjectTreeNode[], path: string): ProjectTreeNode[] {
  for (const node of nodes) {
    if (node.kind !== "folder") continue;
    if (node.path === path) return node.children;
    const found = childrenForFolder(node.children, path);
    if (found.length) return found;
  }
  return [];
}

function collectProjectFolderPaths(nodes: ProjectTreeNode[]) {
  const paths: string[] = [];
  const pending = [...nodes].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind !== "folder") continue;
    paths.push(node.path);
    for (let index = node.children.length - 1; index >= 0; index--) pending.push(node.children[index]);
  }
  return paths;
}

function collectProjectFolderPathsFor(nodes: ProjectTreeNode[], path: string): string[] {
  for (const node of nodes) {
    if (node.kind !== "folder") continue;
    if (node.path === path) return [node.path, ...collectProjectFolderPaths(node.children)];
    const childPaths = collectProjectFolderPathsFor(node.children, path);
    if (childPaths.length > 0) return childPaths;
  }
  return [];
}

function projectTreeNodeItems(node: ProjectTreeNode): SidebarProjectItem[] {
  if (node.kind === "item") {
    return [node.item];
  }
  return node.children.flatMap(projectTreeNodeItems);
}

function sidebarProjectItemsDragPayload(
  items: SidebarProjectItem[],
  folderPath?: string | null,
): StructureDragPayload | null {
  const draggableItems = items.filter((item) => item.path.trim().length > 0);
  if (draggableItems.length === 0) return null;
  return {
    ...(folderPath ? { entries: [folderPath] } : {}),
    paths: draggableItems.map((item) => item.path),
    records: [],
    items: draggableItems.map((item) => ({
      kind: "file",
      title: item.title,
      detail: item.relativePath,
      path: item.path,
    })),
  };
}

function projectDepthStyle(depth: number): CSSProperties {
  return { "--project-depth": depth } as CSSProperties;
}

// Pinning a folder promotes it to a pinned project, same as the folder menu's Pin.
function FolderPinButton({ pinned, title, onToggle, className }: {
  pinned: boolean;
  title: string;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <SidebarTooltip label={pinned ? "Unpin folder" : "Pin folder"}>
      <button
        type="button"
        className={["pin-hit", pinned ? "pinned" : "", className ?? ""].filter(Boolean).join(" ")}
        aria-label={(pinned ? "Unpin " : "Pin ") + title}
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
      >
        <PinIcon pinned={pinned} />
      </button>
    </SidebarTooltip>
  );
}

function PinIcon({ pinned }: { pinned: boolean }) {
  const Icon = pinned ? PinFilled : Pin;
  return <Icon size={14} aria-hidden="true" />;
}

function MoreIcon() {
  return <AnimatedMoreIcon size={16} />;
}


function sidebarDropTarget(item: SidebarProjectItem, state: ShellViewState) {
  const document = item.documentId
    ? state.documents.find((candidate) => candidate.id === item.documentId)
    : state.documents.find((candidate) => candidate.path === item.path);
  return {
    kind: "active-viewer" as const,
    documentId: item.documentId,
    documentPath: item.path,
    renderer: item.renderer,
    dockingRequest: document?.dockingRequest ?? null,
  };
}
