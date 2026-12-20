import { openAlphaFoldSearch } from "../stores/ui-store";
import { polymerSourceFormat } from "./workbench/polymer-tool";
import { openWorkbenchDialog } from "./workbench/dialog-store";
import { inputExportSupportsDocument } from "./workbench/structure";
import type { ShellActions, ShellViewState } from "../components/types";
import { parseAlphaFoldQuery, parsePdbFetchCommand, parseSmilesCommand } from "./structure-fetch";
import { fileManagerReference, isMacPlatform, revealInFileManagerLabel } from "./platform";
import type { ViewerPreferences } from "../types";
import { postGridCommand } from "./viewer-bridge";

export type ShellCommand = {
  id: string;
  group: string;
  label: string;
  description: string;
  run: () => void | Promise<void>;
};

const rendererCommands: Array<{
  id: string;
  label: string;
  value: ViewerPreferences["rendererMode"];
}> = [
  { id: "renderer-auto", label: "Renderer: Auto", value: "auto" },
  { id: "renderer-molstar", label: "Renderer: Interactive 3D", value: "molstar" },
  { id: "renderer-xyzrender", label: "Renderer: 3D render", value: "xyzrender-external" },
];

function promptRemoteStructureUrl(actions: ShellActions) {
  const url = window.prompt("Structure URL");
  if (!url?.trim()) return;
  return actions.openStructureUrlInMolstar(url);
}

export function buildShellCommands(
  state: ShellViewState,
  actions: ShellActions,
  query: string,
): ShellCommand[] {
  return [
    {
      id: "open-structure",
      group: "Suggested",
      label: "Open structure",
      description: "Choose molecular structure files",
      run: actions.chooseFiles,
    },
    ...(parseAlphaFoldQuery(query) ? [] : [{
      id: "database.retrieve-alphafold",
      group: "Database",
      label: "AlphaFold DB by UniProt ID…",
      description: "Database · Enter an accession, e.g. af P69905",
      run: openAlphaFoldSearch,
    }]),
    ...shellCommandsForQuery(query, actions),
    ...(polymerSourceFormat(state.activeDocument) ? [{
      id: "workbench-polymer", group: "Suggested", label: "Build polymer…", description: "",
      run: () => openWorkbenchDialog({ kind: "builder", builder: "polymer", document: state.activeDocument }),
    }] : []),
    {
      id: "workbench-peptide", group: "Suggested", label: "Build peptide…", description: "",
      run: () => openWorkbenchDialog({ kind: "builder", builder: "peptide", document: state.activeDocument }),
    },
    {
      id: "workbench-metal", group: "Suggested", label: "Build metal complex…", description: "",
      run: () => openWorkbenchDialog({ kind: "builder", builder: "metal", document: state.activeDocument }),
    },
    {
      id: "workbench-nucleic", group: "Suggested", label: "Build DNA or RNA…", description: "Create a DNA or RNA helix",
      run: () => openWorkbenchDialog({ kind: "builder", builder: "nucleic", document: state.activeDocument }),
    },
    ...(inputExportSupportsDocument(state.activeDocument) ? [{
      id: "workbench-input-export", group: "Suggested", label: "Export input file…", description: "",
      run: () => openWorkbenchDialog({ kind: "input", document: state.activeDocument }),
    }] : []),
    {
      id: "workbench-assembly", group: "Suggested", label: "Build biological assembly…", description: "",
      run: () => openWorkbenchDialog({ kind: "assembly", document: state.activeDocument }),
    },
    {
      id: "open-clipboard",
      group: "Suggested",
      label: "Open from clipboard",
      description: "Open molecular text or copied structure paths",
      run: actions.openClipboard,
    },
    {
      id: "fetch-structure-url",
      group: "Suggested",
      label: "Fetch structure from URL",
      description: "Download a remote structure and open it",
      run: () => promptRemoteStructureUrl(actions),
    },
    {
      id: "new-window",
      group: "Suggested",
      label: "New window",
      description: "Open another Burette workspace window",
      run: actions.openNewWindow,
    },
    {
      id: "open-recent",
      group: "Suggested",
      label: "Open recent",
      description: "Open the most recent structure",
      run: actions.openMostRecentStructure,
    },
    {
      id: "search-projects",
      group: "Suggested",
      label: "Search projects and structures",
      description: "Focus project and structure search",
      run: actions.focusSidebarSearch,
    },
    {
      id: "open-settings",
      group: "Suggested",
      label: "Settings",
      description: "Open Burette settings",
      run: actions.openSettings,
    },
    {
      id: "open-ketcher",
      group: "Suggested",
      label: "Molecular editor",
      description: "Open molecular editor tab",
      run: actions.openKetcher,
    },
    {
      id: "open-fep-network",
      group: "Suggested",
      label: "FEP network preview",
      description: "Open the ligand network graph workspace",
      run: actions.openFepNetworkPreview,
    },
    {
      id: "open-agent-integration",
      group: "Suggested",
      label: "Agents",
      description: "Open agent plugin status",
      run: () => actions.openSettingsSection("agent"),
    },
    ...(state.activeDocument?.renderer === "grid2d" ? [{
      id: "calculate-properties",
      group: "Suggested",
      label: "Calculate properties",
      description: "Add property columns to the active collection",
      run: () => actions.openCalculateProperties(state.activeDocument!.id),
    }, {
      id: "correlation-matrix",
      group: "Suggested",
      label: "Show correlation matrix",
      description: "Correlate the numeric columns of the active collection",
      run: () => actions.openCorrelationMatrix(state.activeDocument!.id),
    }, {
      id: "chart-columns",
      group: "Suggested",
      label: "Chart columns",
      description: "Scatter, histogram, bar and box charts of the active collection",
      run: () => actions.openDockTab("bottom", "collection-chart"),
    }, {
      id: "add-calculated-values",
      group: "Suggested",
      label: "Add calculated values",
      description: "Compute a new column from a formula over existing columns",
      run: () => actions.openCalculatedColumn(state.activeDocument!.id),
    }, {
      // The two SAR analyses that run entirely on the in-process engines are
      // reachable here as well as from the Analyze menu, which is also what
      // makes them work in browser dev, where there is no native menu.
      id: "analyse-scaffolds",
      group: "Suggested",
      label: "Analyse scaffolds",
      description: "Add the Murcko scaffold of each molecule and how many share it",
      run: () => actions.addScaffoldGridColumns(state.activeDocument!.id),
    }, {
      id: "substructure-count",
      group: "Suggested",
      label: "Substructure count",
      description: "Count how often a SMARTS query occurs in each molecule",
      run: () => actions.openSubstructureCount(state.activeDocument!.id),
    }, {
      id: "matched-pairs",
      group: "Suggested",
      label: "Matched pairs",
      description: "Find molecules that differ in one substituent and how a column changes between them",
      run: () => actions.openMatchedPairs(state.activeDocument!.id),
    }, {
      id: "sar-table",
      group: "Suggested",
      label: "SAR table",
      description: "Lay the R-group decomposition out as a matrix of two positions",
      run: () => actions.openSarTable(state.activeDocument!.id),
    }, {
      id: "delete-duplicate-rows",
      group: "Suggested",
      label: "Delete duplicate molecules",
      description: "Remove repeated structures from the active collection",
      run: () => actions.deleteDuplicateGridRows(state.activeDocument!.id),
    }, {
      id: "pivot-collection",
      group: "Suggested",
      label: "Pivot…",
      description: "",
      run: () => openWorkbenchDialog({ kind: "pivot", document: state.activeDocument }),
    }, {
      id: "unpivot-collection",
      group: "Suggested",
      label: "Unpivot…",
      description: "",
      run: () => openWorkbenchDialog({ kind: "unpivot", document: state.activeDocument }),
    }, {
      id: "merge-file-by-key",
      group: "Suggested",
      label: "Merge file by key…",
      description: "",
      run: () => openWorkbenchDialog({ kind: "merge-by-key", document: state.activeDocument }),
    }, {
      // One row at a time with all its fields; the grid opens it on the first
      // selected row, or on the first row it shows.
      id: "record-view",
      group: "Suggested",
      label: "Record view",
      description: "",
      run: () => postGridCommand(state.activeDocument!.id, "collection.record-view"),
    }] : []),
    {
      id: "toggle-sidebar",
      group: "Suggested",
      label: state.sidebarOpen ? "Hide sidebar" : "Show sidebar",
      description: "Toggle the molecule browser",
      run: actions.toggleSidebar,
    },
    {
      id: "close-active",
      group: "Suggested",
      label: "Close active tab",
      description: "Close the selected tab",
      run: actions.closeActiveDocument,
    },
    {
      id: "close-all",
      group: "Suggested",
      label: "Close all tabs",
      description: "Close every open workspace tab",
      run: actions.clearAllDocuments,
    },
    {
      id: "clear-recent",
      group: "Suggested",
      label: "Clear recent structures",
      description: "Forget the recent structure list",
      run: actions.clearRecentStructures,
    },
    {
      id: "clear-cache",
      group: "Suggested",
      label: "Clear preview cache",
      description: "Remove generated preview runtimes",
      run: actions.clearCache,
    },
    {
      id: "reveal-active",
      group: "Active structure",
      label: revealInFileManagerLabel(),
      description: `Show the active structure in ${fileManagerReference()}`,
      run: actions.revealActiveDocument,
    },
    {
      id: "copy-active-path",
      group: "Active structure",
      label: "Copy path",
      description: "Copy the active structure path",
      run: actions.copyActiveDocumentPath,
    },
    {
      id: "show-active-metadata",
      group: "Active structure",
      label: "Get Info",
      description: "Show active structure path, renderer, format, and size",
      run: actions.showActiveDocumentMetadata,
    },
    {
      id: "export-preview-png",
      group: "Active structure",
      label: "Export preview as PNG",
      description: "Save the active external SVG preview as PNG",
      run: actions.exportActivePreviewAsPng,
    },
    {
      id: "export-preview-svg",
      group: "Active structure",
      label: "Export preview as SVG",
      description: "Save the active external SVG preview",
      run: actions.exportActivePreviewAsSvg,
    },
    // Quick Look exists only on macOS.
    ...(isMacPlatform() ? [{
      id: "reset-quicklook",
      group: "Suggested",
      label: "Reset Quick Look",
      description: "Refresh Finder preview registration",
      run: actions.resetQuickLook,
    }] : []),
    {
      id: "open-logs",
      group: "Suggested",
      label: "Open logs folder",
      description: "Show Burette runtime logs",
      run: actions.openLogs,
    },
    {
      id: "export-diagnostics",
      group: "Suggested",
      label: "Export diagnostics",
      description: "Save logs, environment, size report, and performance marks",
      run: actions.exportDiagnostics,
    },
    {
      id: "runtime-doctor",
      group: "Suggested",
      label: "Runtime doctor",
      description: "Check external molecular runtime availability",
      run: actions.runExternalRuntimeDoctor,
    },
    {
      id: "check-updates",
      group: "Suggested",
      label: "Check for updates",
      description: "Check Burette releases",
      run: actions.checkForUpdates,
    },
    ...rendererCommands.map((command) => ({
      id: command.id,
      group: "Renderer",
      label: command.label,
      description: state.preferences.rendererMode === command.value ? "Current renderer mode" : "Switch renderer mode",
      run: () => actions.setPreference("rendererMode", command.value),
    })),
  ];
}

export function shellCommandsForQuery(query: string, actions: ShellActions): ShellCommand[] {
  const fetchCommand = parsePdbFetchCommand(query);
  const smilesCommand = parseSmilesCommand(query);
  const items: ShellCommand[] = [];
  const prediction = parseAlphaFoldQuery(query);
  if (prediction) {
    const { accession, fragment } = prediction;
    items.push({
      id: "fetch-alphafold-" + accession + "-" + fragment,
      group: "Commands",
      label: "Fetch " + (fragment === 1 ? accession : "AF-" + accession + "-F" + fragment) + " from AlphaFold DB",
      description: "Command: " + query.trim() + " · Model, pLDDT and PAE",
      run: async () => {
        const { fetchAlphaFoldModel } = await import("./alphafold-db");
        const { toast } = await import("../components/ui/toast");
        toast.add({ title: "Fetching " + accession + " from AlphaFold DB…", type: "info" });
        await actions.openStructurePaths([await fetchAlphaFoldModel(prediction)], { rendererMode: "molstar" });
      },
    });
  }
  if (fetchCommand) {
    items.push({
      id: `fetch-pdb-${fetchCommand.pdbId}`,
      group: "Commands",
      label: `Fetch ${fetchCommand.pdbId} from RCSB PDB`,
      description: `Command: ${fetchCommand.command} · Download and open in a new tab`,
      run: () => actions.fetchPdbStructure(fetchCommand.pdbId),
    });
  }
  if (smilesCommand) {
    const title = smilesTitle(smilesCommand.smiles);
    items.push({
      id: `draw-smiles-${smilesCommand.smiles}`,
      group: "Commands",
      label: `Draw SMILES in molecular editor: ${shortCommandValue(smilesCommand.smiles)}`,
      description: `Command: ${smilesCommand.command} · Import SMILES into the molecular editor`,
      run: () => actions.openKetcherWithStructures([], [{
        title,
        text: `${smilesCommand.smiles}\n`,
      }]),
    });
  }
  return items;
}

export function filterShellCommands<T extends ShellCommand>(commands: T[], query: string): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return commands;
  return commands.filter((command) => (
    command.label.toLowerCase().includes(normalized)
    || command.description.toLowerCase().includes(normalized)
  ));
}

function smilesTitle(smiles: string) {
  return `${shortCommandValue(smiles).replace(/[^a-z0-9_.-]+/giu, "-") || "smiles"}.smi`;
}

function shortCommandValue(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 48 ? `${trimmed.slice(0, 45)}...` : trimmed;
}
