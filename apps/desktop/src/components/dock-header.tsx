import { useLayoutEffect, useRef, type ComponentProps, type MouseEvent } from "react";
import * as RovingFocusGroup from "@radix-ui/react-roving-focus";
import { DOCK_TAB_LABELS, type DockArea, type DockTab, type DockTabKind } from "../lib/dock";
import { Archive, Atom, BarChart, Bolt, BookBookmark, Chart, ColorTheme, Compare, Compass, Cube, Edit, Expand, Eye, FileDocument, Focus, Folder, InfoCircle, Layers, MoveHorizontal, Orbit, Plus, SettingsSlider, SettingsWrench, SlidersHorizontal, Sparkles, Stack, Stopwatch, Terminal, X, type AppIconType } from "./ui/app-icons";
import { AnimatedLibraryIcon, AnimatedOrbitIcon, AnimatedProjectsIcon, AnimatedTasksIcon } from "./ui/animated-icons";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";

const icons: Record<DockTabKind, AppIconType> = {
  scene: Stack, xyzrender: ColorTheme, files: Folder, spectrum: Chart, text: FileDocument,
  plots: BarChart, orbitals: Orbit, potential: Bolt, fields: Layers, "scientific-spectra": SlidersHorizontal, vibrations: MoveHorizontal, geometry: SettingsSlider, crystal: Cube, symmetry: Atom, "structure-edit": Edit,
  story: BookBookmark, inspector: InfoCircle, folding: Sparkles, residues: Layers, "structure-basket": Archive,
  compare: Compare, jobs: Stopwatch, logs: Terminal, diagnostics: SettingsWrench,
  review: Eye, "chemical-space": Compass, "collection-chart": BarChart, interactions: Focus,
};

function DockTabIcon({ kind }: { kind: DockTabKind }) {
  if (kind === "files") return <AnimatedProjectsIcon size={16} />;
  if (kind === "jobs") return <AnimatedTasksIcon size={16} />;
  if (kind === "story") return <AnimatedLibraryIcon size={16} />;
  if (kind === "orbitals") return <AnimatedOrbitIcon size={16} />;
  const Icon = icons[kind];
  return <Icon className="size-4 anim-icon dock-tab-glyph" aria-hidden />;
}

export function DockHeader({ area, tabs, activeKind, panelId, readOnly, transientTabId, fileDragProps, onSelect, onClose, onAdd, onHide, onOpenScreen, openScreenLabel = "Open as Workspace Tab" }: {
  area: DockArea;
  tabs: DockTab[];
  activeKind: DockTabKind;
  panelId: string;
  readOnly: boolean;
  transientTabId?: string;
  fileDragProps: Pick<ComponentProps<"button">, "draggable" | "onMouseDown" | "onClickCapture" | "onDragStart" | "onDragEnd">;
  onSelect: (kind: DockTabKind) => void;
  onClose: (id: string) => void;
  onAdd: (event: MouseEvent<HTMLButtonElement>) => void;
  onHide: () => void;
  onOpenScreen?: () => void;
  openScreenLabel?: string;
}) {
  const header = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    header.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [tabs, activeKind]);

  const close = (id: string) => {
    if (tabs.length === 1) { onHide(); return; }
    restoreFocus.current = true;
    onClose(id);
  };

  // The right dock's header shares the window title row (Codex side panel), so
  // its empty space drags the window and the title-row toggle hides it.
  return <TooltipProvider><div className="dock-header" ref={header} data-tauri-drag-region={area === "right" || undefined}>
    <RovingFocusGroup.Root asChild orientation="horizontal" loop>
      <div className="dock-tab-strip" role="tablist" aria-label={`${area} dock tabs`}>
        {tabs.map(tab => {
          const active = tab.kind === activeKind;
          const closable = !readOnly && tab.id !== transientTabId;
          return <div className="dock-tab-shell" data-active={active || undefined} key={tab.id}>
            <RovingFocusGroup.Item asChild active={active}>
              <Button type="button" variant="ghost" size="sm" className="dock-tab" role="tab"
                id={`${panelId}-${tab.kind}`} aria-controls={panelId} aria-selected={active}
                aria-label={DOCK_TAB_LABELS[tab.kind]} aria-keyshortcuts={closable ? "Delete" : undefined}
                data-active={active || undefined} data-closable={closable || undefined}
                {...(tab.kind === "files" ? fileDragProps : {})}
                onClick={() => onSelect(tab.kind)}
                onKeyDown={event => {
                  if (event.key === "Delete" && closable) { event.preventDefault(); close(tab.id); }
                }}>
                <DockTabIcon kind={tab.kind} /><span>{DOCK_TAB_LABELS[tab.kind]}</span>
              </Button>
            </RovingFocusGroup.Item>
            {closable && <Tooltip><TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon-2xs" className="dock-tab-close"
                aria-label={`Close ${DOCK_TAB_LABELS[tab.kind]}`} onClick={() => close(tab.id)}><X aria-hidden /></Button>
            </TooltipTrigger><TooltipContent compact showArrow={false}>Close {DOCK_TAB_LABELS[tab.kind]}</TooltipContent></Tooltip>}
          </div>;
        })}
      </div>
    </RovingFocusGroup.Root>
    {!readOnly && <>
      {onOpenScreen && <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-toolbar" className="dock-icon-button" onClick={onOpenScreen} aria-label={openScreenLabel}><Expand aria-hidden /></Button></TooltipTrigger><TooltipContent compact showArrow={false}>{openScreenLabel}</TooltipContent></Tooltip>}
      <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-toolbar" className="dock-icon-button" onClick={onAdd} aria-label={`Add ${area} dock tab`}><Plus aria-hidden /></Button></TooltipTrigger><TooltipContent compact showArrow={false}>Add panel</TooltipContent></Tooltip>
      {area === "bottom" && <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-toolbar" className="dock-icon-button dock-hide-button" onClick={onHide} aria-label={`Close ${area} dock`}><X aria-hidden /></Button></TooltipTrigger><TooltipContent compact showArrow={false}>Close panel</TooltipContent></Tooltip>}
    </>}
  </div></TooltipProvider>;
}
