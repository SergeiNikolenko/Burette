import { useChemicalEditorTargets } from "../hooks/use-chemical-editor-targets";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { RadixDropdownMenu } from "./radix-menu";
import { ShortcutTooltip } from "./shortcut-tooltip";
import type { ChemicalEditorTarget, ShellActions, ShellViewState } from "./types";
import type { MenuItemSpec } from "./menu-types";
import { isTauriRuntime } from "../lib/tauri";
import { revealInFileManagerLabel } from "../lib/platform";
import { useFinderIconUrl } from "../hooks/use-finder-icon-url";
import { useDefaultApplicationIconUrl } from "../hooks/use-default-application-icon-url";
import { AppImageIcon } from "./ui/app-image-icon";
import { ChevronDown } from "./ui/app-icons";
import { WorkspaceFileHeader } from "./workspace-file-header";
import { useNativeApplicationIcons } from "../hooks/use-native-application-icons";
import { visibleEditorTargets } from "../lib/chemical-editor-targets";
import { useCompressedSource } from "../lib/compressed-files/sources";
import { BrowserStructureDownload } from "./browser-structure-download";
import { useImportedOriginal } from "../lib/workbench/scientific-source-state";
import { isAbsoluteNativeFilePath } from "../lib/native-menu-paths";

type ActiveFile = {
  path: string;
  label: string;
};

export function OpenInEditorMenu({ state, actions, presentation = "chrome", navigation }: { state: ShellViewState; actions: ShellActions; presentation?: "chrome" | "file-header"; navigation?: (items: MenuItemSpec[], onOpenChange: (open: boolean) => void) => ReactNode }) {
  const activeFile = useMemo(() => activeFileFromState(state), [state]);
  const compressed = useCompressedSource(activeFile?.path ?? null);
  const original = useImportedOriginal(state.activeDocument?.path === activeFile?.path ? state.activeDocument?.id ?? null : null);
  const download = !isTauriRuntime() && (original || compressed) && activeFile ? <BrowserStructureDownload file={activeFile} document={state.activeDocument} /> : undefined;
  const filePath = activeFile && isAbsoluteNativeFilePath(activeFile.path) ? activeFile.path : null;
  const [menuOpened, setMenuOpened] = useState(false);
  const handleMenuOpenChange = useCallback((open: boolean) => {
    if (open) setMenuOpened(true);
  }, []);
  const isNativeWorkspace = typeof window !== "undefined" && Boolean(window.BuretteMcpWorkspace);
  const destination = state.preferences.openInDefaultDestination;
  const shouldDiscoverTargets = !isNativeWorkspace || menuOpened || destination.startsWith("editor:");
  const localFinderIconUrl = useFinderIconUrl();
  const localDefaultIconUrl = useDefaultApplicationIconUrl(filePath);
  const { targets: discoveredTargets, loading } = useChemicalEditorTargets(
    filePath,
    actions.listChemicalEditorTargets,
    shouldDiscoverTargets,
  );
  const targets = useMemo(() => visibleEditorTargets(discoveredTargets), [discoveredTargets]);
  const requestedNativeIcons = useMemo(() => {
    if (!isNativeWorkspace) return undefined;
    if (menuOpened) return ["finder", "default", ...targets.map((target) => target.id)];
    if (destination === "default-app") return ["default"];
    if (destination.startsWith("editor:")) {
      const id = destination.slice("editor:".length);
      return id ? [id] : ["finder"];
    }
    return ["finder"];
  }, [destination, isNativeWorkspace, menuOpened, targets]);
  const nativeIcons = useNativeApplicationIcons(filePath, targets, requestedNativeIcons);
  const finderIconUrl = window.BuretteMcpWorkspace ? nativeIcons.finder ?? null : localFinderIconUrl;
  const defaultApplicationIconUrl = window.BuretteMcpWorkspace ? nativeIcons.default ?? null : localDefaultIconUrl;
  const items = useMemo<MenuItemSpec[]>(() => {
    if (!activeFile || !filePath) return [];
    const visibleTargets = targets.length > 0 ? targets : browserDevPreviewTargets(activeFile.path);
    const targetItems: MenuItemSpec[] = visibleTargets.map((target) => ({
      kind: "item",
      id: `chemical-editor-${target.id}`,
      text: target.name,
      iconText: editorIconText(target.name),
      iconUrl: nativeIcons[target.id] ?? editorIconUrl(target) ?? undefined,
      action: () => {
        void actions.openPathInChemicalEditor(activeFile.path, target.id, target.name);
      },
    }));
    return [
      ...(loading ? [{
        kind: "item" as const,
        id: "chemical-editor-loading",
        text: "Finding editors...",
        disabled: true,
      }] : []),
      ...(targetItems.length > 0 ? targetItems : [{
        kind: "item" as const,
        id: "chemical-editor-empty",
        text: "No compatible chemical editors found",
        disabled: true,
      }]),
      { kind: "separator" as const },
      {
        kind: "submenu", id: "open-default-destination", text: "Default for Open",
        items: [
          { value: "default-app" as const, label: "System default app" },
          { value: "finder" as const, label: revealInFileManagerLabel() },
          ...visibleTargets.map(target => ({ value: `editor:${target.id}` as const, label: target.name })),
        ].map(option => ({
          kind: "checkbox" as const, id: `open-default-${option.value}`, text: option.label,
          checked: state.preferences.openInDefaultDestination === option.value,
          action: () => actions.setPreference("openInDefaultDestination", option.value),
        })),
      },
      { kind: "separator" as const },
      {
        kind: "item" as const,
        id: "chemical-editor-default",
        text: "Open with Default App",
        iconText: "DA",
        iconUrl: defaultApplicationIconUrl ?? undefined,
        action: () => {
          void actions.openPathWithDefaultApp(activeFile.path);
        },
      },
      {
        kind: "item" as const,
        id: "chemical-editor-finder",
        text: revealInFileManagerLabel(),
        iconText: "FI",
        iconUrl: finderIconUrl ?? undefined,
        action: () => {
          void actions.revealPath(activeFile.path, activeFile.label);
        },
      },
    ];
  }, [actions, activeFile, filePath, defaultApplicationIconUrl, finderIconUrl, loading, targets, nativeIcons, state.preferences.openInDefaultDestination]);

  if (!activeFile) return navigation ? <header className="workspace-file-header" aria-label="Workspace">{navigation([], handleMenuOpenChange)}</header> : null;
  if (download && presentation !== "file-header") return download;
  if (!filePath && presentation !== "file-header") return null;

  const visibleTargets = targets.length > 0 ? targets : browserDevPreviewTargets(activeFile.path);
  const preferredTarget = preferredTargetForDestination(state.preferences.openInDefaultDestination, visibleTargets);
  const preferredIconUrl = (preferredTarget && nativeIcons[preferredTarget.id]) || openDestinationIconUrl(
    state.preferences.openInDefaultDestination,
    preferredTarget,
    finderIconUrl,
    defaultApplicationIconUrl,
  );
  const label = openDestinationLabel(state.preferences.openInDefaultDestination, preferredTarget);
  if (presentation === "file-header") {
    const renderer = state.activeDocument?.renderer;
    return <WorkspaceFileHeader navigation={navigation?.(items, handleMenuOpenChange)} activeFile={activeFile} fileAction={download}
      bandDocumentId={renderer === "molstar" || renderer === "xyzrender-external" ? state.activeDocument?.id ?? null : null}
      fileActionsAvailable={Boolean(filePath)}
      rightDockOpen={state.rightDockOpen}
      defaultApplicationIconUrl={preferredIconUrl} items={items} actions={actions} openLabel={label}
      onMenuOpenChange={handleMenuOpenChange}
      onOpen={() => {
        if (preferredTarget) void actions.openPathInChemicalEditor(activeFile.path, preferredTarget.id, preferredTarget.name);
        else if (state.preferences.openInDefaultDestination === "finder") void actions.revealPath(activeFile.path, activeFile.label);
        else void actions.openPathWithDefaultApp(activeFile.path);
      }} />;
  }

  return (
    <RadixDropdownMenu
      align="end"
      side="bottom"
      sideOffset={6}
      contentClassName="open-editor-menu-content"
      onOpenChange={handleMenuOpenChange}
      items={items}
      trigger={(
        <ShortcutTooltip label={label}>
          <button
            type="button"
            className="chrome-button open-editor-trigger"
            onMouseDown={(event) => event.preventDefault()}
            aria-label={label}
          >
            <span className={preferredIconUrl ? "open-editor-trigger-icon open-editor-trigger-icon-image" : "open-editor-trigger-icon"} aria-hidden="true">
              {preferredIconUrl ? (
                <AppImageIcon src={preferredIconUrl} fallback={openDestinationIconText(state.preferences.openInDefaultDestination, preferredTarget)} />
              ) : openDestinationIconText(state.preferences.openInDefaultDestination, preferredTarget)}
            </span>
            <span className="open-editor-trigger-label">Open</span>
            <ChevronDown className="open-editor-chevron" size={14} aria-hidden="true" />
          </button>
        </ShortcutTooltip>
      )}
    />
  );
}

function preferredTargetForDestination(destination: string, targets: ChemicalEditorTarget[]) {
  if (destination.startsWith("editor:")) {
    const targetId = destination.slice("editor:".length);
    return targets.find((target) => target.id === targetId) ?? null;
  }
  if (destination === "default-app" || destination === "finder") return null;
  return null;
}

function openDestinationLabel(destination: string, target: ChemicalEditorTarget | null) {
  if (destination === "default-app") return "Open with Default App";
  if (target) return `Open in ${target.name}`;
  return destination === "finder" || destination === "auto" ? revealInFileManagerLabel() : "Open with Default App";
}

function openDestinationIconUrl(
  destination: string,
  target: ChemicalEditorTarget | null,
  finderIconUrl: string | null,
  defaultApplicationIconUrl: string | null,
) {
  if (target) return editorIconUrl(target);
  if (destination === "finder" || destination === "auto") return finderIconUrl;
  return defaultApplicationIconUrl;
}

function openDestinationIconText(destination: string, target: ChemicalEditorTarget | null) {
  if (destination === "default-app") return "DA";
  if (destination === "finder" || destination === "auto") return "FI";
  return target ? editorIconText(target.name) : "OP";
}

function activeFileFromState(state: ShellViewState): ActiveFile | null {
  if (state.activeDocument?.path) {
    return { path: state.activeDocument.path, label: state.activeDocument.title };
  }
  const location = state.activeTab?.location;
  if (location?.kind !== "text-file") return null;
  const document = state.textDocuments.find((candidate) => (
    candidate.id === location.documentId || candidate.path === location.path
  ));
  return document?.path ? { path: document.path, label: "file" } : null;
}

function editorIconText(name: string) {
  const compact = name.replace(/[^a-z0-9]+/giu, " ").trim();
  const parts = compact.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return compact.slice(0, 2).toUpperCase() || "ED";
}

function editorIconUrl(target: ChemicalEditorTarget) {
  if (target.iconUrl) return target.iconUrl;
  if (target.iconPath && isTauriRuntime()) return convertFileSrc(target.iconPath);
  if (!isTauriRuntime() && import.meta.env.DEV) return browserDevIconUrl(target);
  return null;
}

function browserDevIconUrl(target: ChemicalEditorTarget) {
  const appPath = target.appPath.toLowerCase();
  const name = target.name.toLowerCase();
  if (appPath.includes("maestro.app") || name === "maestro") return "/__burette/app-icon/maestro.png";
  if (appPath.includes("chimerax") || name === "chimerax") return "/__burette/app-icon/chimerax.png";
  if (appPath.includes("pymol.app") || name === "pymol") return "/__burette/app-icon/pymol.png";
  if (appPath.includes("avogadro") || name.startsWith("avogadro")) return "/__burette/app-icon/avogadro2.png";
  if (appPath.includes("datawarrior") || name === "datawarrior") return "/__burette/app-icon/datawarrior.png";
  if (appPath.includes("vesta") || name === "vesta") return "/__burette/app-icon/vesta.png";
  return null;
}

function browserDevPreviewTargets(path: string): ChemicalEditorTarget[] {
  if (isTauriRuntime() || window.BuretteMcpWorkspace || !import.meta.env.DEV) return [];
  const params = new URLSearchParams(window.location.search);
  if (!params.has("devFiles")) return [];
  const previewTargets: Array<{
    name: string;
    bundleId: string;
    appPath: string;
    iconUrl: string;
    supportedExtensions: string[];
  }> = [
    {
      name: "Maestro",
      bundleId: "com.schrodinger.maestro",
      appPath: "/Applications/SchrodingerSuites2026-1/Maestro.app",
      iconUrl: "/__burette/app-icon/maestro.png",
      supportedExtensions: ["pdb", "cif", "sdf", "mol2", "mae"],
    },
    {
      name: "ChimeraX",
      bundleId: "edu.ucsf.rbvi.ChimeraX",
      appPath: "/Applications/ChimeraX-1.10.app",
      iconUrl: "/__burette/app-icon/chimerax.png",
      supportedExtensions: ["pdb", "cif", "mol2", "sdf"],
    },
    {
      name: "PyMOL",
      bundleId: "org.pymol.PyMOL",
      appPath: "/Applications/PyMOL.app",
      iconUrl: "/__burette/app-icon/pymol.png",
      supportedExtensions: ["pdb", "cif", "mol2"],
    },
    {
      name: "Avogadro2",
      bundleId: "org.openchemistry.Avogadro2",
      appPath: "/Applications/Avogadro2.app",
      iconUrl: "/__burette/app-icon/avogadro2.png",
      supportedExtensions: ["pdb", "cif", "sdf", "mol", "mol2", "xyz"],
    },
    {
      name: "DataWarrior",
      bundleId: "com.actelion.research.datawarrior",
      appPath: "/Applications/DataWarrior.app",
      iconUrl: "/__burette/app-icon/datawarrior.png",
      supportedExtensions: ["sdf", "mol", "smi", "csv"],
    },
    {
      name: "VESTA",
      bundleId: "jp.riken.VESTA",
      appPath: "/Applications/VESTA.app",
      iconUrl: "/__burette/app-icon/vesta.png",
      supportedExtensions: ["cif", "pdb", "xyz"],
    },
  ];

  return previewTargets.map((target, index) => ({
      id: `browser-dev-${target.name.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}`,
      name: target.name,
      bundleId: target.bundleId,
      appPath: target.appPath,
      iconUrl: target.iconUrl,
      rank: (index + 1) * 10,
      supportedExtensions: target.supportedExtensions,
      matchReason: "Browser dev preview target",
  }));
}
