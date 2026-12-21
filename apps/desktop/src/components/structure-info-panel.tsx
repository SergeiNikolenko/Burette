import { useNativeSceneComposition } from "../hooks/use-native-scene-composition";
import { Checkbox } from "./ui/checkbox";
import { Slider } from "./ui/slider";
import { TrajectorySetting } from "./trajectory-setting";
import { compositionStyleMenu } from "./composition-style-menu";
import { isAbsoluteNativeFilePath } from "../lib/native-menu-paths";
import { basename } from "../lib/sidebar-projects";
import { XTB_METHOD_LABELS, XTB_OPT_LEVEL_LABELS, XTB_SOLVATION_LABELS, XTB_SOLVENT_LABELS, XTB_SOLVENT_OPTIONS } from "../lib/chemistry-settings";
import { ChevronRight as AppChevronRight, Eye as AppEye, EyeOff as AppEyeOff, Delete as AppDelete, Stopwatch } from "./ui/app-icons";
import { AnimatedMoreIcon } from "./ui/animated-icons";
import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { showNativeContextMenu } from "./native-context-menu";
import { formatBytes } from "./format";
import { RangeControl, SelectControl, ToggleControl } from "./settings-panel/setting-control";
import { ShortcutTooltip } from "./shortcut-tooltip";
import { FoldingResultsPanel, useFoldingResult } from "./folding-results-panel";
import type { MenuItemSpec } from "./menu-types";
import type { ShellActions, ShellViewState, StructureOverlayMode, StructureViewerAction } from "./types";
import { classifyCifStructure, type CifStructureClassification } from "../lib/cif-structure-classification";
import { useLogicalSource } from "../lib/science-session/state";
import { useSourceEditing } from "../lib/source-editing/context";
import { structureBriefForDocument, type StructureBriefRow as BriefRow } from "../lib/structure-brief";
import { parseStructureComposition, unitCellComposition, type StructureCompositionSummary, type StructureSummaryRow } from "../lib/structure-composition";
import { periodicCrystalFormat } from "../lib/molecular-workbench/crystal-io";
import { SOURCE_EDIT_MAX_BYTES } from "../lib/source-editing/policy";
import { runReaderTask } from "../lib/workbench/reader-task";
import { activeViewerIframeForDocument, isKnownViewerMessageSource, requestViewerAction } from "../lib/viewer-bridge";
import { compositionSceneAction } from "../lib/composition-scene-actions";
import { compositionRowFromScene, type CompositionSceneState } from "../lib/composition-scene-state";
import { canInspectConformerEnsemble, canShowConformerWorkflow, canUseConformerWorkflow } from "../lib/conformer-ensemble";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PanelEmptyState } from "./ui/panel-empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrubNumberField } from "@/components/ui/scrub-number-input";
import { Item, ItemContent, ItemDescription, ItemGroup } from "@/components/ui/item";
import { InspectorToolRow } from "./inspector-tool-row";
import { PropertiesToolRow } from "./workbench/properties-entrypoint";
import { StructureEditToolRow } from "./workbench/structure-edit-entrypoint";
import { sourceExtension, useTrajectoryFrame, type TrajectoryFrameState } from "../lib/workbench/source";
import { CoordinateSetCard } from "./workbench/coordinate-set-card";
import { CalculationResultsCard } from "./workbench/calculation-results-card";
import { CollapsibleSection } from "./ui/collapsible-section";
import { Field, FieldGroup, FieldTitle, FieldLabel, FieldDescription, FieldSet, FieldLegend } from "./ui/field";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import { Switch } from "./ui/switch";
import { NativeSelect, NativeSelectOption, NativeSelectOptGroup } from "./ui/native-select";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DIRECT_CHEMISTRY_JOB_ATOM_LIMIT, structureAtomCountFromSummary } from "../lib/direct-chemistry-guard";
import { extensionForDocking } from "../lib/docking-documents";
import { readBrowserDevVirtualTextDocument } from "../lib/browser-dev-documents";
import { readStructureText } from "../lib/structure-text";
import { GridDescriptorStatus } from "./grid-descriptor-status";
import { GridHoverMoleculeCard } from "./grid-hover-molecule";
import type { GridFilterModel } from "./types";
import { isHostedMcpWidget } from "../lib/hosted-mcp-widget";
import { getMdsmoothCapabilities, installDeepTica, runMdsmooth, type MdsmoothMode, type MdsmoothProgress, type MdsmoothResult, type MdsmoothSignal } from "../lib/mdsmooth";
import { Progress } from "@/components/ui/progress";
import { claimContextualGuide, markContextualGuideSeen, releaseContextualGuide, resetOnboardingEvent } from "./onboarding/progress";
import { ContextualGuideCard } from "./onboarding/contextual-guide-card";
import { isTauriRuntime } from "../lib/tauri";
import { isMacPlatform } from "../lib/platform";
import { showMacAvailability } from "../lib/browser-availability";
import { useHoveredGridRow, usePendingTrajectorySmoothingToggle, useViewerRuntimeStore } from "../stores/viewer-runtime-store";
import type { ConformerSettings, TextFileDocument, ViewerDocument, XtbArtifact, XtbRunResult, XtbSettings, HoveredGridRow } from "../types";

// The filter charts pull in recharts. This panel is the right dock's default tab
// and stays mounted even while the dock is closed, so a static import shipped the
// charting stack in the entry chunk.
const GridFilterSection = lazy(() => import("./grid-filter-section").then((module) => ({
  default: module.GridFilterSection,
})));

type StructureInfoPanelProps = {
  gridFilterModel: GridFilterModel | null;
  document: ViewerDocument | null;
  textDocument?: TextFileDocument | null;
  dockDrops: ShellViewState["dockDroppedStructures"];
  conformerStatus: ShellViewState["conformerStatus"];
  conformerSettings: ShellViewState["conformerSettings"];
  viewerLigandSelection: ShellViewState["viewerLigandSelection"];
  structureOverlayMode: StructureOverlayMode;
  xtbStatus: ShellViewState["xtbStatus"];
  xtbSettings: ShellViewState["xtbSettings"];
  xtbJobs: ShellViewState["xtbJobs"];
  preferences: ShellViewState["preferences"];
  isBrowserDev: boolean;
  actions: ShellActions;
  hoveredGridRow?: HoveredGridRow | null;
};

type XtbSettingsCategory = "core" | "solvation" | "properties" | "dynamics" | "output";
type InspectorStructureTextSource = {
  text?: string;
  path: string;
  extension: string;
  virtual: boolean;
};
type TrajectorySmoothingResult = {
  frameCount: number;
  keyframeCount: number;
  keyframes: number[];
  rawSignal: number[];
  filteredSignal: number[];
  interpolation: string;
  outputPath?: string;
  signal?: MdsmoothSignal;
  cutoffFrequency?: number | null;
  spectrum?: MdsmoothResult["spectrum"];
  diagnostics?: MdsmoothResult["diagnostics"];
  mode?: MdsmoothMode;
  preset?: "light" | "balanced" | "strong";
  settingsSignature?: string;
};
type TrajectoryPlaybackState = TrajectoryFrameState;
type AssemblySymmetryState = {
  available: boolean;
  shown: boolean;
};

const SDF_CONTEXT_STYLE_OPTIONS = [
  { value: "line", label: "Line" },
  { value: "ball-and-stick", label: "Ball+Stick" },
  { value: "cartoon", label: "Cartoon" },
  { value: "spacefill", label: "Spacefill" },
  { value: "molecular-surface", label: "Surface" },
  { value: "blob-surface", label: "Envelope" },
  { value: "match", label: "Match" },
] as const;

type SdfContextStyleOption = typeof SDF_CONTEXT_STYLE_OPTIONS[number];
type SdfContextStyle = SdfContextStyleOption["value"];
type SdfContextColor = "gray" | "colored";
// Small molecules have no polymer chains, so a cartoon representation falls
// back to ball-and-stick inside the viewer; offering the button would just be
// a second Ball+Stick. XYZ frames and SDF collections both use this subset.
const SMALL_MOLECULE_CONTEXT_STYLE_OPTIONS = [
  { value: "line", label: "Line" },
  { value: "ball-and-stick", label: "Ball+Stick" },
  { value: "spacefill", label: "Spacefill" },
  { value: "molecular-surface", label: "Surface" },
  { value: "blob-surface", label: "Envelope" },
  { value: "match", label: "Match" },
] as const satisfies readonly SdfContextStyleOption[];
const SDF_CONTEXT_OPACITY_DEFAULT = 0.4;
const SDF_CONTEXT_OPACITY_MIN = 0.04;
const SDF_CONTEXT_OPACITY_MAX = 1;
const SDF_CONTEXT_STYLE_DEFAULT: SdfContextStyle = "match";
const SDF_CONTEXT_COLOR_DEFAULT: SdfContextColor = "colored";
const INFO_TRAJECTORY_CONTROL_LIMIT = 200;
const TRAJECTORY_SMOOTHING_PRESET_TARGET_RATIO = {
  light: 0.55,
  balanced: 0.32,
  strong: 0.18,
} as const;
const TRAJECTORY_SMOOTHING_EXTENSIONS = new Set([
  "xyz", "pdb", "ent", "gro", "xtc", "trr", "dcd", "nctraj", "nc", "ncdf", "netcdf", "ncrst", "lammpstrj",
]);

export function StructureInfoPanel({ gridFilterModel, document, textDocument, dockDrops, conformerStatus, conformerSettings, viewerLigandSelection, structureOverlayMode, xtbStatus, xtbSettings, xtbJobs, preferences, isBrowserDev, hoveredGridRow: hoveredGridRowProp, actions }: StructureInfoPanelProps) {
  const hostedMcpWidget = isHostedMcpWidget();
  const pluginSurface = hostedMcpWidget || (typeof window !== "undefined" && Boolean(window.BuretteMcpWorkspace));
  const storeHoveredGridRow = useHoveredGridRow(document?.renderer === "grid2d" ? document.id : null);
  const hoveredGridRow = hoveredGridRowProp !== undefined ? hoveredGridRowProp : storeHoveredGridRow;
  const composition = useStructureComposition(document);
  const [activeActionKey, setActiveActionKey] = useState<string | null>(null);
  const [gridFilterFocus, setGridFilterFocus] = useState<{ columnId: string; requestId: number } | null>(null);
  const [sdfContextStyle, setSdfContextStyle] = useState<SdfContextStyle>(SDF_CONTEXT_STYLE_DEFAULT);
  const [sdfContextColor, setSdfContextColor] = useState<SdfContextColor>(SDF_CONTEXT_COLOR_DEFAULT);
  const [sdfContextOpacity, setSdfContextOpacity] = useState(SDF_CONTEXT_OPACITY_DEFAULT);
  const [xtbOpen, setXtbOpen] = useState(true);
  const [xtbOperation, setXtbOperation] = useState<keyof typeof XTB_ACTION_TOOLTIPS>("optimize");
  const [trajectorySmoothingOpen, setTrajectorySmoothingOpen] = useState(false);
  const [trajectorySmoothingAdvanced, setTrajectorySmoothingAdvanced] = useState(false);
  const [trajectorySmoothingPreset, setTrajectorySmoothingPreset] = useState<"light" | "balanced" | "strong">("balanced");
  const [trajectorySmoothingTargetFrames, setTrajectorySmoothingTargetFrames] = useState(50);
  const [trajectorySmoothingReferenceFrame, setTrajectorySmoothingReferenceFrame] = useState(1);
  const [trajectorySmoothingAlign, setTrajectorySmoothingAlign] = useState(true);
  const [trajectorySmoothingBuilt, setTrajectorySmoothingBuilt] = useState(false);
  const [trajectorySmoothingView, setTrajectorySmoothingView] = useState<"original" | "smoothed">("original");
  const [trajectorySmoothingResult, setTrajectorySmoothingResult] = useState<TrajectorySmoothingResult | null>(null);
  const [trajectorySmoothingSignal, setTrajectorySmoothingSignal] = useState<MdsmoothSignal>("rmsd");
  const [trajectorySmoothingMode, setTrajectorySmoothingMode] = useState<MdsmoothMode>("extrema");
  const trajectoryPlayback = useTrajectoryFrame(document?.id ?? null);
  const [assemblySymmetry, setAssemblySymmetry] = useState<AssemblySymmetryState>({ available: false, shown: false });
  const [assemblySymmetryPending, setAssemblySymmetryPending] = useState(false);
  const trajectorySmoothingSourcePath = useRef("");
  const foldingResult = useFoldingResult(document);

  useEffect(() => {
    setActiveActionKey(null);
    setAssemblySymmetry({ available: false, shown: false });
    setAssemblySymmetryPending(false);
    setTrajectorySmoothingBuilt(false);
    setTrajectorySmoothingView("original");
    setTrajectorySmoothingResult(null);
    trajectorySmoothingSourcePath.current = "";
  }, [document?.id]);

  useEffect(() => {
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      if (String(detail?.documentId || "") !== document?.id) return;
      setAssemblySymmetry({
        available: detail.hasAssemblySymmetry === true,
        shown: detail.assemblySymmetryShown === true,
      });
      setAssemblySymmetryPending(false);
    };
    window.addEventListener("burette:molstar-capabilities-changed", handle);
    return () => window.removeEventListener("burette:molstar-capabilities-changed", handle);
  }, [document?.id]);

  useEffect(() => {
    const playback = trajectoryPlayback;
    const sourcePath = playback?.sourcePath || "";
    if (!playback || !sourcePath) return;
    if (trajectorySmoothingSourcePath.current && trajectorySmoothingSourcePath.current !== sourcePath) {
      setTrajectorySmoothingBuilt(false);
      setTrajectorySmoothingView("original");
      setTrajectorySmoothingResult(null);
    }
    setTrajectorySmoothingTargetFrames(Math.max(
      2,
      Math.round(playback.frameCount * TRAJECTORY_SMOOTHING_PRESET_TARGET_RATIO[trajectorySmoothingPreset]),
    ));
    trajectorySmoothingSourcePath.current = sourcePath;
  }, [trajectoryPlayback?.sourcePath]);

  // Closing the molecule card clears the selection inside the viewer, so a row
  // highlighted from a ligand click here has to let go of it too - otherwise the
  // panel keeps claiming a scope the viewer no longer has.
  useEffect(() => {
    if (viewerLigandSelection) return;
    setActiveActionKey((current) => current && current.includes("focus_ligand") ? null : current);
  }, [viewerLigandSelection]);

  useEffect(() => {
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      if (String(detail?.documentId || "") !== document?.id) return;
      if (detail.view === "original" || detail.view === "smoothed") setTrajectorySmoothingView(detail.view);
      if (detail.view === "smoothed") setTrajectorySmoothingBuilt(true);
      if (!Array.isArray(detail.rawSignal) || !Array.isArray(detail.filteredSignal)) return;
      setTrajectorySmoothingBuilt(true);
      setTrajectorySmoothingResult({
        frameCount: Number(detail.frameCount) || detail.rawSignal.length,
        keyframeCount: Number(detail.keyframeCount) || 0,
        keyframes: Array.isArray(detail.keyframes) ? detail.keyframes.map(Number) : [],
        rawSignal: detail.rawSignal.map(Number),
        filteredSignal: detail.filteredSignal.map(Number),
        interpolation: String(detail.interpolation || "linear"),
      });
    };
    window.addEventListener("burette:trajectory-smoothing-changed", handle);
    return () => window.removeEventListener("burette:trajectory-smoothing-changed", handle);
  }, [document?.id]);

  useEffect(() => {
    if (!document) return;
    setSdfContextStyle(readSdfContextStylePreference(document));
    setSdfContextColor(readSdfContextColorPreference(document));
    setSdfContextOpacity(readSdfContextOpacityPreference(document));
  }, [document]);

  // Agent actions change the background inside the viewer without a click here.
  // Store what the viewer applied so a later document refresh cannot restore a
  // stale choice either.
  useEffect(() => {
    if (!document) return;
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      if (String(detail?.documentId || "") !== document.id) return;
      const style = normalizeSdfContextStyle(String(detail.style ?? ""));
      const opacity = normalizeSdfContextOpacity(typeof detail.opacity === "number" ? detail.opacity : null);
      const color = normalizeSdfContextColor(String(detail.color ?? ""));
      setSdfContextStyle(style);
      setSdfContextOpacity(opacity);
      setSdfContextColor(color);
      writeSdfContextStylePreference(document, style);
      writeSdfContextOpacityPreference(document, opacity);
      writeSdfContextColorPreference(document, color);
    };
    window.addEventListener("burette:sdf-context-changed", handle);
    return () => window.removeEventListener("burette:sdf-context-changed", handle);
  }, [document]);

  if (!document) {
    if (textDocument) {
      return <TextFileInfoPanel document={textDocument} dockDrops={dockDrops} actions={actions} />;
    }
    return (
      <div className="dock-content structure-brief">
        <PanelEmptyState title="No structure selected" icon={<StructureEmptyIcon />}
          action={hostedMcpWidget ? undefined : { label: "Open structure", run: () => void actions.chooseFiles() }} />
        <StructureDropSummary dockDrops={dockDrops} />
      </div>
    );
  }

  const brief = structureBriefForDocument(document, formatBytes(document.byteCount), composition.cifKind);
  const derivedTopology = document.dockingRequest?.syntheticTopology === true;
  // Placeholder atoms have no chemical identity, so a parsed composition would
  // mislabel atom count as residues/ligands and must stay hidden until the user
  // attaches the matching topology.
  const compositionSummary = !derivedTopology && composition.documentId === document.id ? composition.summary : null;
  const periodicCrystal = composition.documentId === document.id && composition.periodic;
  const compositionPending = !derivedTopology && composition.documentId === document.id && composition.loading;
  const rawCompositionError = !derivedTopology && composition.documentId === document.id ? composition.error : null;
  const virtualScene = isVirtualMolstarScene(document);
  const compositionError = virtualScene ? null : rawCompositionError;
  const selectedEntity = selectedStructureRow(document, compositionSummary, activeActionKey);
  const poseControls = structurePoseControlsFor(document, compositionSummary) ?? trajectoryPlaybackControlsFor(document, trajectoryPlayback);
  const trajectoryDocument = isTrajectorySmoothingDocument(document, poseControls);
  const contextStyleCard = structureContextStyleCardFor(document, compositionSummary, structureOverlayMode);
  const latestXtbJob = latestXtbJobForDocument(document, xtbJobs);
  const runningXtbJob = latestXtbJob?.status === "running" ? latestXtbJob : null;
  const structureXtbArtifact = xtbArtifactInfoForPath(document.path, document.extension);
  // Only a checked-and-missing binary disables the run buttons; an unchecked one
  // is not yet known to be missing.
  const xtbMissing = xtbStatus?.installed === false;
  // A direct job is refused once it starts if the object it runs on is over the
  // atom cap, with a message telling you to select something smaller. The count
  // is already parsed, so the card can say that before the click. When something
  // is selected the run scopes to it, so the cap applies to the selection's size
  // - picking a whole chain or all polymers is still too big and must stay
  // blocked, not just "a selection exists".
  const structureAtoms = compositionSummary ? structureAtomCountFromSummary(compositionSummary) : null;
  const jobScopedToSelection = Boolean(selectedEntity || viewerLigandSelection);
  const scopedAtoms = selectedScopeAtomCount(selectedEntity, viewerLigandSelection);
  const effectiveAtoms = jobScopedToSelection ? scopedAtoms : structureAtoms;
  const oversizedForDirectJob = effectiveAtoms !== null && effectiveAtoms > DIRECT_CHEMISTRY_JOB_ATOM_LIMIT;
  const oversizedNotice: EngineTool[] = oversizedForDirectJob ? [{
    name: "Scope",
    installed: false,
    hint: jobScopedToSelection
      ? `This selection has ${effectiveAtoms.toLocaleString()} atoms. Pick a single ligand or a smaller object — direct runs are capped at ${DIRECT_CHEMISTRY_JOB_ATOM_LIMIT}.`
      : `This structure has ${effectiveAtoms.toLocaleString()} atoms. Select a ligand or chain first — direct runs are capped at ${DIRECT_CHEMISTRY_JOB_ATOM_LIMIT}.`,
  }] : [];
  const xtbBlocked = xtbMissing || oversizedForDirectJob;
  const showFileActionsMenu = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    void showNativeContextMenu([
      {
        kind: "item",
        id: "show-metadata",
        text: "Show metadata",
        detail: document.title,
        action: () => void actions.showDocumentMetadata(document),
      },
      {
        kind: "item",
        id: "copy-path",
        text: "Copy path", icon: "Link",
        detail: document.path,
        action: () => void actions.copyDocumentPath(document),
      },
      {
        kind: "item",
        id: "reveal-file",
        text: "Reveal file",
        detail: document.title,
        action: () => void actions.revealDocument(document),
      },
    ], { x: rect.left, y: rect.bottom + 6 });
  };

  return (
    <div className="dock-content structure-brief">
      <section className="structure-brief-card structure-inspector-header">
        <div className="structure-brief-title-row">
          <h3 title={document.title}>{document.title}</h3>
          <Badge variant="secondary">{brief.format}</Badge>
          {!hostedMcpWidget && !document.virtual && isAbsoluteNativeFilePath(document.path) ? (
            <TooltipProvider><Tooltip><TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon-2xs" aria-label="File actions" aria-haspopup="menu" onClick={showFileActionsMenu}>
                <AnimatedMoreIcon size={16} />
              </Button>
            </TooltipTrigger><TooltipContent>File actions</TooltipContent></Tooltip></TooltipProvider>
          ) : null}
        </div>
        {document.renderer !== "grid2d" && (!compositionSummary || compositionPending || compositionError) ? (
          <p>{inspectorSummaryLine(brief.kind, compositionSummary, compositionPending, compositionError)}</p>
        ) : null}
        {document.renderer !== "grid2d" ? (
          <InspectorHeaderStats document={document} summary={compositionSummary} pending={compositionPending} />
        ) : null}
      </section>

      {document.renderer === "grid2d" ? (
        <GridHoverMoleculeCard
          key={document.id}
          row={hoveredGridRow ?? null}
          filterModel={gridFilterModel}
          documentId={document.id}
          onInspectProperty={(columnId) => setGridFilterFocus((previous) => ({
            columnId,
            requestId: (previous?.requestId ?? 0) + 1,
          }))}
        />
      ) : null}

      {gridFilterModel ? (
        <Suspense fallback={null}>
          <GridFilterSection model={gridFilterModel} actions={actions} focusRequest={gridFilterFocus} />
        </Suspense>
      ) : null}

      {assemblySymmetry.available ? (
        <AssemblySymmetryCard
          shown={assemblySymmetry.shown}
          pending={assemblySymmetryPending}
          onToggle={() => {
            setAssemblySymmetryPending(true);
            actions.runStructureViewerAction(document, {
              type: assemblySymmetry.shown ? "hide_assembly_symmetry" : "show_assembly_symmetry",
              label: assemblySymmetry.shown ? "Hide assembly symmetry" : "Show assembly symmetry",
              notify: false,
            });
          }}
        />
      ) : null}

      {contextStyleCard ? (
        <SdfContextStyleCard
          document={document}
          actions={actions}
          value={sdfContextStyle}
          setValue={setSdfContextStyle}
          color={sdfContextColor}
          setColor={setSdfContextColor}
          opacity={sdfContextOpacity}
          setOpacity={setSdfContextOpacity}
          copy={contextStyleCard}
        />
      ) : null}

      {(compositionSummary || compositionPending || compositionError) ? (
        <StructureCompositionCard
          summary={compositionSummary}
          pending={compositionPending}
          error={compositionError}
          document={document}
          actions={actions}
          activeActionKey={activeActionKey}
          setActiveActionKey={setActiveActionKey}
        />
      ) : null}

      {!pluginSurface && document.renderer === "molstar" && (document.dockingRequest || ["pdb", "pdbqt", "cif", "mmcif", "bcif", "molx"].includes(document.extension.toLowerCase())) ? (
        <Button variant="secondary" size="sm" onClick={() => { actions.setDockDocument("bottom", document.id); actions.openDockTab("bottom", "residues"); }}>Residue data &amp; alignment</Button>
      ) : null}

      {!pluginSurface ? <FoldingResultsPanel state={foldingResult} actions={actions} /> : null}

      {!pluginSurface && !trajectoryDocument && !derivedTopology && !virtualScene ? <>
        {/* The conformer card and the standalone descriptor card are gone: both
            are tool rows inside Tools now. */}
        <InspectorEngineCard
          className="structure-inspector-xtb-card"
          title="Tools"
          status={runningXtbJob ? `Running ${operationTitle(runningXtbJob.operation).toLowerCase()}` : xtbStatus?.installed ? null : xtbStatusLine(xtbStatus, isBrowserDev)}
          open={xtbOpen}
          onToggle={() => setXtbOpen((open) => !open)}
          summary={xtbSettingsModified(xtbSettings) ? "Calculation settings changed from the defaults" : ""}
          summaryTooltip="Hamiltonian, convergence, charge, spin, solvation, and parallelism."
          summaryModified={xtbSettingsModified(xtbSettings)}
          onReset={xtbSettingsModified(xtbSettings) ? () => actions.setXtbSettings(defaultXtbSettings) : undefined}
          // xTB takes the viewer's selection as its scope the same way CREST does,
          // and that changes what the run costs - worth saying out loud.
          scope={runningXtbJob ? (
            <>
              {runningXtbJob.inputLabel} is running.
              {" "}
              <Button type="button" variant="outline" size="xs" onClick={() => void actions.cancelXtbJob(runningXtbJob.id)}>
                Cancel
              </Button>
            </>
          ) : jobScopedToSelection ? "Scope: selected object" : undefined}
          notice={(
            <>
              <EngineToolNotice
                tools={[{
                  name: "Molecular calculations",
                  installed: xtbStatus?.installed !== false,
                  hint: xtbStatus?.installHint ?? "",
                  install: () => void actions.installXtb(),
                }]}
                onCheck={() => void actions.checkXtbStatus()}
              />
            </>
          )}
        >
          <ItemGroup className="gap-1">
            <StructureEditToolRow
              document={document}
              viewerLigandSelection={viewerLigandSelection}
              selectedEntity={selectedEntity}
              actions={actions}
            />
            <PropertiesToolRow document={document} actions={actions} />
            {/* xTB and CREST treat the input as an isolated molecule; a periodic cell is not one. */}
            {periodicCrystal ? null : <InspectorToolRow
              name="Molecular calculations"
              detail={xtbMissing ? "Not installed" : oversizedForDirectJob ? oversizedNotice[0].hint : runningXtbJob ? `${operationTitle(runningXtbJob.operation)} · ${runningXtbJob.inputLabel}` : xtbSettingsShort(xtbSettings)}
              detailTitle={runningXtbJob || xtbBlocked ? undefined : xtbSettingsSummary(xtbSettings)}
              state={runningXtbJob ? "running" : xtbMissing ? "missing" : "ready"}
              primaryLabel="Optimize"
              primaryDisabled={xtbBlocked}
              onPrimary={() => void actions.runXtbActiveOperation("optimize", document)}
              key={document.id}
              inputLabel={document.title}
              onHistory={() => actions.toggleDockTab("bottom", "jobs")}
              runLabel={xtbOperation === "optimize" ? "Optimize" : operationTitle(xtbOperation)}
              onRun={() => void actions.runXtbActiveOperation(xtbOperation, document)}
            >
              <FieldGroup className="mb-5">
                <Field>
                <FieldLabel htmlFor="inspector-xtb-operation">Operation</FieldLabel>
                <TooltipProvider><Tooltip><TooltipTrigger asChild>
                <div>
                <NativeSelect name="operation" aria-description={XTB_ACTION_TOOLTIPS[xtbOperation]} id="inspector-xtb-operation" value={xtbOperation} onChange={(event) => setXtbOperation(event.target.value as keyof typeof XTB_ACTION_TOOLTIPS)}>
                  {XTB_MENU_GROUPS.map(([group, operations]) => (
                    <NativeSelectOptGroup key={group} label={group}>
                      {operations.map(([operation, label]) => <NativeSelectOption key={operation} value={operation}>{label}</NativeSelectOption>)}
                    </NativeSelectOptGroup>
                  ))}
                </NativeSelect>
                </div>
                </TooltipTrigger><TooltipContent>{XTB_ACTION_TOOLTIPS[xtbOperation]}</TooltipContent></Tooltip></TooltipProvider>
                </Field>
              </FieldGroup>
              <XtbInlineSettings settings={xtbSettings} xtbStatus={xtbStatus} actions={actions} />
            </InspectorToolRow>}
          </ItemGroup>
          {periodicCrystal ? null : <ConformerToolRows
            document={document}
            selectedEntity={selectedEntity}
            viewerLigandSelection={viewerLigandSelection}
            status={conformerStatus}
            settings={conformerSettings}
            oversizedNotice={oversizedNotice}
            actions={actions}
          />}
          {document.renderer === "grid2d" ? (
            <ItemGroup>
              <GridDescriptorStatus documentId={document.id} />
            </ItemGroup>
          ) : null}
        </InspectorEngineCard>

        {latestXtbJob?.result ? (
          <XtbResultsPanel document={document} job={latestXtbJob} actions={actions} />
        ) : null}

      </> : null}

      {sourceExtension(document) === "mol" ? <CoordinateSetCard document={document} /> : null}
      <CalculationResultsCard document={document} />

      {derivedTopology ? (
        <DerivedTopologyCard document={document} isBrowserDev={isBrowserDev} actions={actions} />
      ) : null}

      {poseControls ? (
        <>
          {!pluginSurface && trajectoryDocument && !derivedTopology && !virtualScene ? (
            <section className="structure-brief-section" aria-label="3D editing">
              <ItemGroup className="gap-1">
                <StructureEditToolRow
                  document={document}
                  viewerLigandSelection={viewerLigandSelection}
                  selectedEntity={selectedEntity}
                  actions={actions}
                />
              </ItemGroup>
            </section>
          ) : null}
          {trajectoryDocument && !virtualScene ? (
            <TrajectorySmoothingCard
              document={document}
              controls={poseControls}
              actions={actions}
              open={trajectorySmoothingOpen}
              setOpen={setTrajectorySmoothingOpen}
              advanced={trajectorySmoothingAdvanced}
              setAdvanced={setTrajectorySmoothingAdvanced}
              preset={trajectorySmoothingPreset}
              setPreset={setTrajectorySmoothingPreset}
              targetFrames={trajectorySmoothingTargetFrames}
              setTargetFrames={setTrajectorySmoothingTargetFrames}
              referenceFrame={trajectorySmoothingReferenceFrame}
              setReferenceFrame={setTrajectorySmoothingReferenceFrame}
              align={trajectorySmoothingAlign}
              setAlign={setTrajectorySmoothingAlign}
              built={trajectorySmoothingBuilt}
              view={trajectorySmoothingView}
              setView={setTrajectorySmoothingView}
              result={trajectorySmoothingResult}
              setResult={setTrajectorySmoothingResult}
              setBuilt={setTrajectorySmoothingBuilt}
              signal={trajectorySmoothingSignal}
              setSignal={setTrajectorySmoothingSignal}
              mode={trajectorySmoothingMode}
              setMode={setTrajectorySmoothingMode}
              playback={trajectoryPlayback}
            />
          ) : null}
          {/* A docking scene counts as a trajectory because of its ligand list,
              but the smoothing card is skipped for virtual scenes - which left
              those scenes with no pose control at all. */}
          {!trajectoryDocument || virtualScene ? (
            <StructurePoseControlsCard
              document={document}
              controls={poseControls}
              actions={actions}
              activeActionKey={activeActionKey}
              setActiveActionKey={setActiveActionKey}
            />
          ) : null}
        </>
      ) : null}

      {document.renderer !== "grid2d" ? <StructureDetailsSection
        dockDrops={dockDrops}
        xtbArtifact={structureXtbArtifact}
        brief={brief}
        compositionSummary={compositionSummary}
        compositionPending={compositionPending}
        document={document}
        hostedMcpWidget={hostedMcpWidget}
        actions={actions}
      /> : null}
    </div>
  );
}

function StructureEmptyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M4.6 10.4 8 5.4l3.6 3.2" strokeLinecap="round" />
      <circle cx="4.1" cy="11" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="8.2" cy="4.9" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="12" cy="8.7" r="1.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

// The counts people open the panel for were only reachable by scrolling past
// every card and expanding Details. They ride in the header instead, so they
// survive the scroll along with the file name.
const HEADER_STAT_LABELS = ["Chains", "Molecules", "Frames", "Models"] as const;

function inspectorHeaderStats(document: ViewerDocument, summary: StructureCompositionSummary | null) {
  const size = { label: "Size", value: formatBytes(document.byteCount) };
  if (!summary) return [size];
  const atomCount = structureAtomCountFromSummary(summary) ?? (summary.sceneRequestId && valueForLabel(summary.rows, "Atoms") === "0" ? 0 : null);
  const counts = [
    atomCount === null ? null : { label: "Atoms", value: atomCount.toLocaleString() },
    ...HEADER_STAT_LABELS.map((label) => {
      const value = valueForLabel(summary.rows, label);
      return value === null ? null : { label, value };
    }),
  ].filter((stat) => stat !== null);
  return [...counts.slice(0, 2), size];
}

function InspectorHeaderStats({
  document,
  summary,
  pending,
}: {
  document: ViewerDocument;
  summary: StructureCompositionSummary | null;
  pending: boolean;
}) {
  if (pending) {
    return (
      <div className="structure-inspector-header-stats">
        <div><span>Atoms</span><Skeleton className="structure-inspector-header-stat-skeleton" /></div>
        <div><span>Chains</span><Skeleton className="structure-inspector-header-stat-skeleton" /></div>
        <div><span>Size</span><strong>{formatBytes(document.byteCount)}</strong></div>
      </div>
    );
  }
  const stats = inspectorHeaderStats(document, summary);
  // A lone size reads as a stray label, and the file card already carries it.
  if (stats.length < 2) return null;
  return (
    <div className="structure-inspector-header-stats">
      {stats.map((stat) => (
        <div key={stat.label}>
          <span>{stat.label}</span>
          <strong title={stat.value}>{stat.value}</strong>
        </div>
      ))}
    </div>
  );
}

function AssemblySymmetryCard({
  shown,
  pending,
  onToggle,
}: {
  shown: boolean;
  pending: boolean;
  onToggle: () => void;
}) {
  return (
    <section className="structure-brief-card structure-inspector-symmetry-card" aria-label="Assembly symmetry">
      <div>
        <h4>Assembly symmetry</h4>
        <p>{shown ? "Axes and cage are visible in the scene." : "Available for this biological assembly."}</p>
      </div>
      <Button type="button" size="sm" variant={shown ? "outline" : "default"} disabled={pending} onClick={onToggle}>
        {pending ? (shown ? "Hiding…" : "Adding…") : shown ? "Hide axes" : "Show axes"}
      </Button>
    </section>
  );
}

function hasSdfMoleculeCollection(summary: StructureCompositionSummary) {
  return summary.componentRows.filter((row) => row.action?.type === "set_sdf_molecule").length > 1;
}

type StructurePoseControls = {
  kind: "frames";
  title: string;
  detail: string;
  controlLabel: string;
  actions: Array<StructureViewerAction & { type: "set_structure_pose" }>;
};

function structurePoseControlsFor(document: ViewerDocument, summary: StructureCompositionSummary | null): StructurePoseControls | null {
  if (document.renderer !== "molstar") return null;
  // molstarSceneStructureCount already returns 0 for anything that is not a
  // virtual scene, so the count alone identifies one. Requiring !summary as well
  // used the parser failing as the signal, and for a scene built from real files
  // the receptor almost always parses - so the stepper went missing exactly when
  // there were several structures to step through.
  const sceneStructureCount = molstarSceneStructureCount(document);
  if (sceneStructureCount > 1 && sceneStructureCount <= INFO_TRAJECTORY_CONTROL_LIMIT) {
    return {
      kind: "frames",
      title: "Structures",
      detail: `${sceneStructureCount} structures`,
      controlLabel: "Structure",
      actions: Array.from({ length: sceneStructureCount }, (_, index) => ({
        type: "set_structure_pose",
        label: `Show structure ${index + 1}`,
        index,
      })),
    };
  }
  if (!summary) return null;
  const maestroEntryCount = maestroPreviewEntryCount(summary);
  if (maestroEntryCount !== null && maestroEntryCount > 1 && maestroEntryCount <= INFO_TRAJECTORY_CONTROL_LIMIT) {
    return {
      kind: "frames",
      title: "Structures",
      detail: `${maestroEntryCount} structures`,
      controlLabel: "Structure",
      actions: Array.from({ length: maestroEntryCount }, (_, index) => ({
        type: "set_structure_pose",
        label: `Show structure ${index + 1}`,
        index,
      })),
    };
  }
  const frameCount = numberFromSummaryRows(summary.rows, "Frames") ?? numberFromSummaryRows(summary.rows, "Models");
  if (frameCount && frameCount > 1 && frameCount <= INFO_TRAJECTORY_CONTROL_LIMIT) {
    const controlLabel = numberFromSummaryRows(summary.rows, "Models") === frameCount ? "Model" : "Frame";
    return {
      kind: "frames",
      title: `${controlLabel}s`,
      detail: `${frameCount} ${controlLabel.toLowerCase()}s`,
      controlLabel,
      actions: Array.from({ length: frameCount }, (_, index) => ({
        type: "set_structure_pose",
        label: `Show ${controlLabel.toLowerCase()} ${index + 1}`,
        index,
      })),
    };
  }
  return null;
}

function isTrajectorySmoothingDocument(document: ViewerDocument, controls: StructurePoseControls | null) {
  return Boolean(controls && controls.actions.length > 1 && (
    TRAJECTORY_SMOOTHING_EXTENSIONS.has(document.extension) || document.dockingRequest?.ligandPaths.length
  ));
}

function trajectoryPlaybackControlsFor(document: ViewerDocument, playback: TrajectoryPlaybackState | null): StructurePoseControls | null {
  if (!document.dockingRequest || !playback || playback.frameCount <= 1 || playback.frameCount > INFO_TRAJECTORY_CONTROL_LIMIT) return null;
  return {
    kind: "frames",
    title: "Frames",
    detail: `${playback.frameCount} frames`,
    controlLabel: "Frame",
    actions: Array.from({ length: playback.frameCount }, (_, index) => ({
      type: "set_structure_pose",
      label: `Show frame ${index + 1}`,
      index: playback.segmentStartFrame + index,
    })),
  };
}

function TrajectoryNumberField({
  label,
  "aria-describedby": describedBy,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  "aria-describedby"?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <span className="trajectory-smoothing-number">
      <ScrubNumberField
        aria-label={label}
        aria-describedby={describedBy}
        className="w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        onValueChange={onChange}
      />
    </span>
  );
}

function TrajectorySmoothingCard({
  document,
  controls,
  actions,
  open,
  setOpen,
  advanced,
  setAdvanced,
  preset,
  setPreset,
  targetFrames,
  setTargetFrames,
  referenceFrame,
  setReferenceFrame,
  align,
  setAlign,
  built,
  view,
  setView,
  result,
  setResult,
  setBuilt,
  signal,
  setSignal,
  mode,
  setMode,
  playback,
}: {
  document: ViewerDocument;
  controls: StructurePoseControls;
  actions: ShellActions;
  open: boolean;
  setOpen: (value: boolean) => void;
  advanced: boolean;
  setAdvanced: (value: boolean) => void;
  preset: "light" | "balanced" | "strong";
  setPreset: (value: "light" | "balanced" | "strong") => void;
  targetFrames: number;
  setTargetFrames: (value: number) => void;
  referenceFrame: number;
  setReferenceFrame: (value: number) => void;
  align: boolean;
  setAlign: (value: boolean) => void;
  built: boolean;
  view: "original" | "smoothed";
  setView: (value: "original" | "smoothed") => void;
  result: TrajectorySmoothingResult | null;
  setResult: (value: TrajectorySmoothingResult | null) => void;
  setBuilt: (value: boolean) => void;
  signal: MdsmoothSignal;
  setSignal: (value: MdsmoothSignal) => void;
  mode: MdsmoothMode;
  setMode: (value: MdsmoothMode) => void;
  playback: TrajectoryPlaybackState | null;
}) {
  const frameCount = controls.actions.length;
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<TrajectorySmoothingProgressState | null>(null);
  const [installingDeepTica, setInstallingDeepTica] = useState(false);
  const [deepTicaInstalled, setDeepTicaInstalled] = useState<boolean | null>(null);
  const [showUpdated, setShowUpdated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rmsdFilter, setRmsdFilter] = useState<"frames" | "cutoff" | "power">("frames");
  const [cutoffFrequency, setCutoffFrequency] = useState(0.1);
  const [powerRetained, setPowerRetained] = useState(0.95);
  const [filterOrder, setFilterOrder] = useState(5);
  const [includeEnds, setIncludeEnds] = useState(true);
  const [showEducation, setShowEducation] = useState(false);
  const [kineticStates, setKineticStates] = useState(5);
  const [lagFrames, setLagFrames] = useState(Math.max(1, Math.min(50, Math.round(frameCount / 20))));
  const failedAutoUpdate = useRef<string | null>(null);
  const requestSerial = useRef(0);
  const updatedTimer = useRef<number | null>(null);
  const openSettings = () => {
    setOpen(true);
    if (claimContextualGuide("trajectory-smoothing")) setShowEducation(true);
  };
  const dismissEducation = () => {
    markContextualGuideSeen("trajectory-smoothing");
    releaseContextualGuide("trajectory-smoothing");
    setShowEducation(false);
  };
  useEffect(() => {
    setShowEducation(false);
    const reset = () => setShowEducation(false);
    window.addEventListener(resetOnboardingEvent, reset);
    return () => {
      window.removeEventListener(resetOnboardingEvent, reset);
      releaseContextualGuide("trajectory-smoothing");
    };
  }, [document.id]);
  const settingsSignature = JSON.stringify([document.id, document.runtimePath, playback?.sourcePath, signal, mode, preset, targetFrames, referenceFrame, align, rmsdFilter, cutoffFrequency, powerRetained, filterOrder, includeEnds, kineticStates, lagFrames]);
  const latestSettingsSignature = useRef(settingsSignature);
  latestSettingsSignature.current = settingsSignature;
  const latestPlayback = useRef(playback);
  latestPlayback.current = playback;
  const build = async () => {
    if (running) return;
    if (import.meta.env.VITE_BURETTE_WEB_DEMO === "1") {
      showMacAvailability(`Trajectory smoothing uses a local runtime in the ${isMacPlatform() ? "Mac" : "desktop"} app and is not available in this browser preview.`);
      return;
    }
    const requestedSignature = settingsSignature;
    const updatingExisting = built;
    const serial = requestSerial.current + 1;
    requestSerial.current = serial;
    setRunning(true);
    setError(null);
    // Until the runner reports, uv may still be resolving its environment.
    setProgress({ label: "Preparing", value: null });
    try {
      const pair = trajectoryPathsFor(document, playback);
      // WKWebView cannot fetch arbitrary asset URLs from an asset iframe. Stage
      // the result beside this preview and use its existing scoped file bridge.
      // The viewer replays binary coordinates over the topology it already holds:
      // the paired one, or the first model of a multi-model PDB or XYZ file.
      const coordinatesOnly = Boolean(pair.topologyPath) || ["pdb", "ent", "xyz"].includes(document.extension);
      const outputName = `mdsmooth-${serial}-${crypto.randomUUID()}.${coordinatesOnly ? "dcd" : "pdb"}`;
      const outputPath = isTauriRuntime()
        ? document.runtimePath.replace(/[^/\\]+$/, outputName)
        : undefined;
      const response = await runMdsmooth({
        trajectoryPath: pair.trajectoryPath,
        topologyPath: pair.topologyPath,
        outputPath,
        outputFormat: coordinatesOnly ? "dcd" : undefined,
        signal,
        mode,
        targetFrames: Math.max(2, Math.min(frameCount, targetFrames)),
        cutoffFrequency: signal === "rmsd" && rmsdFilter === "cutoff" ? cutoffFrequency : undefined,
        powerCutoff: signal === "rmsd" && rmsdFilter === "power" ? powerRetained : undefined,
        order: filterOrder,
        includeEnds,
        referenceFrame: Math.max(1, Math.min(frameCount, referenceFrame)),
        align,
        lag: lagFrames,
        states: kineticStates,
        microstates: Math.min(100, frameCount),
        ticaDimensions: 3,
      }, (update) => {
        if (serial === requestSerial.current) setProgress(trajectorySmoothingProgress(update));
      });
      if (serial !== requestSerial.current || requestedSignature !== latestSettingsSignature.current) return;
      setProgress({ label: "Loading frames", value: 98 });
      const currentPlayback = latestPlayback.current;
      await requestViewerAction(document.id, {
        type: "apply_external_trajectory_smoothing",
        sourceUrl: outputPath ? outputName : trajectoryOutputUrl(response.outputPath),
        sourceFormat: response.outputFormat ?? "xyz",
        frameCount: response.frameCount,
        interpolation: response.interpolation,
        frameIndex: currentPlayback?.frameIndex ?? 0,
        originalFrameIndex: currentPlayback?.globalFrameIndex ?? 0,
        originalSegmentStartFrame: currentPlayback?.segmentStartFrame ?? 0,
        sourcePath: currentPlayback?.sourcePath || "",
        playing: Boolean(currentPlayback?.playing),
      });
      if (serial !== requestSerial.current || requestedSignature !== latestSettingsSignature.current) return;
      failedAutoUpdate.current = null;
      if (updatedTimer.current) window.clearTimeout(updatedTimer.current);
      if (updatingExisting) {
        setShowUpdated(true);
        updatedTimer.current = window.setTimeout(() => setShowUpdated(false), 1400);
      }
      setResult({
        frameCount: response.frameCount,
        keyframeCount: response.keyframes.length,
        keyframes: response.keyframes,
        rawSignal: response.rawSignal,
        filteredSignal: response.filteredSignal,
        interpolation: response.interpolation,
        outputPath: response.outputPath,
        signal: response.signal,
        cutoffFrequency: response.cutoffFrequency,
        spectrum: response.spectrum,
        diagnostics: response.diagnostics,
        mode,
        preset,
        settingsSignature: requestedSignature,
      });
      setBuilt(true);
      setView("smoothed");
    } catch (reason) {
      if (serial !== requestSerial.current || requestedSignature !== latestSettingsSignature.current) return;
      failedAutoUpdate.current = requestedSignature;
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (serial === requestSerial.current) {
        setRunning(false);
        setProgress(null);
      }
    }
  };
  const selectPreset = (nextPreset: "light" | "balanced" | "strong") => {
    const nextTargetFrames = Math.max(2, Math.round(frameCount * TRAJECTORY_SMOOTHING_PRESET_TARGET_RATIO[nextPreset]));
    setPreset(nextPreset);
    setTargetFrames(nextTargetFrames);
  };
  const resultDirty = Boolean(result && result.settingsSignature !== settingsSignature);
  useEffect(() => {
    if (signal !== "deeptica") return;
    let cancelled = false;
    void getMdsmoothCapabilities()
      .then((capabilities) => { if (!cancelled) setDeepTicaInstalled(capabilities.deepTicaInstalled); })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { cancelled = true; };
  }, [signal]);
  useEffect(() => {
    if (!built || !resultDirty || running || failedAutoUpdate.current === settingsSignature) return;
    const timer = window.setTimeout(() => void build(), 450);
    return () => window.clearTimeout(timer);
  }, [built, resultDirty, running, settingsSignature]);
  useEffect(() => () => {
    requestSerial.current += 1;
    if (updatedTimer.current) window.clearTimeout(updatedTimer.current);
  }, []);
  const changeView = async (nextView: "original" | "smoothed") => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      await requestViewerAction(document.id, { type: "set_trajectory_smoothing_view", view: nextView });
      setView(nextView);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRunning(false);
    }
  };
  const setFrame = (index: number) => {
    actions.runStructureViewerAction(document, {
      type: "set_structure_pose",
      label: `Show frame ${index + 1}`,
      index: (view === "smoothed" ? 0 : playback?.segmentStartFrame ?? 0) + index,
    });
  };
  const pendingSmoothingToggle = usePendingTrajectorySmoothingToggle(document.id);
  useEffect(() => {
    if (!pendingSmoothingToggle) return;
    if (!useViewerRuntimeStore.getState().consumeTrajectorySmoothingToggle(document.id, pendingSmoothingToggle.requestId)) return;
    openSettings();
    if (!built) void build();
    else void changeView(view === "smoothed" ? "original" : "smoothed");
  }, [pendingSmoothingToggle, document.id, built, view, openSettings, build, changeView]);
  return (
    <TooltipProvider delayDuration={180}>
      <CollapsibleSection title="Smooth motion" open={open} onOpenChange={next => {
        if (next) openSettings();
        else { setOpen(false); if (showEducation) dismissEducation(); }
      }}
        className="structure-inspector-section trajectory-smoothing-card"
        actions={
          <SegmentedControl aria-label="Smooth motion" value={built && view === "smoothed" ? "on" : "off"} onValueChange={(value) => {
            if (value === "off" && built) changeView("original");
            if (value === "on") { openSettings(); if (built) changeView("smoothed"); else void build(); }
          }}>
            <SegmentedControlItem value="off">Off</SegmentedControlItem>
            <SegmentedControlItem value="on">On</SegmentedControlItem>
          </SegmentedControl>
        }
      >
        <div className="grid min-w-0 gap-3">
          {showEducation ? <section role="note" aria-label="About smoothing"><ContextualGuideCard id="trajectory-smoothing" title="h3" onDone={dismissEducation} /></section> : null}
          <SegmentedControl className="w-full" aria-label="Smoothing strength" value={preset} disabled={mode === "kinetic"} onValueChange={(value) => {
            if (value === "light" || value === "balanced" || value === "strong") selectPreset(value);
          }}>
            {(["light", "balanced", "strong"] as const).map((value) => (
              <SegmentedControlItem
                key={value}
                value={value}
                className="flex-1 p-0!"
              >
                {/* Portal above the scrolling inspector rather than clipping the hint. */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="flex h-full w-full items-center justify-center px-2">{value[0].toUpperCase() + value.slice(1)}</span>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={6} showArrow={false}>
                    {value === "light" ? "Keeps more source frames and removes only the fastest jitter." : value === "strong" ? "Keeps fewer source frames for the calmest, most simplified playback." : "Balances retained molecular detail with smoother playback."}
                  </TooltipContent>
                </Tooltip>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          <CollapsibleSection title="Scientific settings" open={advanced} onOpenChange={setAdvanced}>
            <div className="trajectory-smoothing-settings">
              <TrajectorySetting hint={mode === "kinetic" ? "Use this to tour distinct long-lived shapes, not to smooth the original timeline. It needs a longer trajectory with repeated transitions between shapes." : "Smooth one measured motion over time, or build a short tour through distinct long-lived shapes."}>
                <span>Analysis method</span>
                <NativeSelect className="w-full" name="trajectory-method" aria-label="Trajectory key-frame model" value={mode} onChange={(event) => setMode(event.target.value as MdsmoothMode)}>
                  <NativeSelectOption value="extrema">Smooth motion</NativeSelectOption>
                  <NativeSelectOption value="kinetic">Long-lived shapes</NativeSelectOption>
                </NativeSelect>
              </TrajectorySetting>
              {mode === "extrema" ? (
                <>
                  <TrajectorySetting hint={trajectorySignalDescription(signal)}>
                    <span>Signal</span>
                    <NativeSelect className="w-full" name="trajectory-signal" aria-label="Trajectory smoothing signal" value={signal} onChange={(event) => { setSignal(event.target.value as MdsmoothSignal); setError(null); }}>
                      <NativeSelectOption value="rmsd">RMSD</NativeSelectOption>
                      <NativeSelectOption value="pc1">PCA</NativeSelectOption>
                      <NativeSelectOption value="ic1">tICA</NativeSelectOption>
                      <NativeSelectOption value="dpca">Backbone angles</NativeSelectOption>
                      <NativeSelectOption value="deeptica">DeepTICA</NativeSelectOption>
                    </NativeSelect>
                  </TrajectorySetting>

                </>
              ) : (
                <>

                  <div className="trajectory-smoothing-group-label">Kinetic model</div>
                  <TrajectorySetting hint="How many distinct long-lived shapes to show. Start with 5; reduce it if the trajectory does not revisit enough states."><span>States to show</span><TrajectoryNumberField label="States to show" min={2} max={12} value={kineticStates} onChange={setKineticStates} /></TrajectorySetting>
                  <TrajectorySetting hint="How far apart frames must be before a transition is counted. Start near 10 frames; a longer lag ignores brief back-and-forth jitter."><span>Lag, frames</span><TrajectoryNumberField label="Lag, frames" min={1} max={Math.max(1, Math.floor(frameCount / 3))} value={lagFrames} onChange={setLagFrames} /></TrajectorySetting>
                </>
              )}
              <div className="trajectory-smoothing-group-label">Sampling</div>
              {mode === "extrema" ? <TrajectorySetting hint="Start with 50. More source frames preserve detail; fewer frames make a shorter, calmer movie.">
                <span>Target frames</span>
                <TrajectoryNumberField label="Target frames" min={2} max={frameCount} value={Math.max(2, Math.min(frameCount, targetFrames))} onChange={setTargetFrames} />
              </TrajectorySetting> : null}
              {signal === "rmsd" && mode === "extrema" ? (
                <>
                  <TrajectorySetting hint="Choose the easy frame-count control, or set the low-pass filter directly if you know the signal spectrum.">
                    <span>RMSD filter</span>
                    <NativeSelect className="w-full" name="trajectory-filter" aria-label="RMSD filter control" value={rmsdFilter} onChange={(event) => setRmsdFilter(event.target.value as "frames" | "cutoff" | "power")}>
                      <NativeSelectOption value="frames">Frame count</NativeSelectOption>
                      <NativeSelectOption value="cutoff">Frequency cutoff</NativeSelectOption>
                      <NativeSelectOption value="power">Signal power</NativeSelectOption>
                    </NativeSelect>
                  </TrajectorySetting>
                  {rmsdFilter === "cutoff" ? <TrajectorySetting hint="Normalized low-pass cutoff. Lower values remove more rapid motion."><span>Cutoff frequency</span><TrajectoryNumberField label="Cutoff frequency" min={0.0001} max={0.5} step={0.001} value={cutoffFrequency} onChange={setCutoffFrequency} /></TrajectorySetting> : null}
                  {rmsdFilter === "power" ? <TrajectorySetting hint="Fraction of signal power preserved by the low-pass filter."><span>Power retained</span><TrajectoryNumberField label="Power retained" min={0.5} max={0.999} step={0.01} value={powerRetained} onChange={setPowerRetained} /></TrajectorySetting> : null}
                  <TrajectorySetting hint="How sharply the filter separates slow motion from fast jitter. Leave this at 5 unless you are tuning the spectrum manually."><span>Filter order</span><TrajectoryNumberField label="Filter order" min={1} max={12} value={filterOrder} onChange={setFilterOrder} /></TrajectorySetting>
                  <TrajectorySetting className="trajectory-smoothing-check" hint="Keeps the trajectory endpoints even when they are not signal turning points."><Checkbox checked={includeEnds} onCheckedChange={(checked) => setIncludeEnds(checked === true)} /><span>Always include first and last frames</span></TrajectorySetting>
                </>
              ) : null}
              <TrajectorySetting hint="The frame RMSD compares against. Frame 1 is the safe default; choose another only when it is a better known reference conformation.">
                <span>Reference frame</span>
                <TrajectoryNumberField label="Reference frame" min={1} max={frameCount} value={Math.max(1, Math.min(frameCount, referenceFrame))} onChange={setReferenceFrame} />
              </TrajectorySetting>
              <TrajectorySetting className="trajectory-smoothing-check" hint="Removes whole-structure tumbling before measuring motion, so the signal follows internal conformational change instead of camera-like movement.">
                <Checkbox checked={align} onCheckedChange={(checked) => setAlign(checked === true)} />
                <span>Align structures before analysis</span>
              </TrajectorySetting>
              {mode === "extrema" && signal === "deeptica" ? (
                <div className="flex items-center gap-2">
                  {deepTicaInstalled ? null : deepTicaInstalled === null ? <span role="status" className="text-sm">Checking availability…</span> : <Button type="button" variant="secondary" size="sm" disabled={installingDeepTica} onClick={async () => {
                  setInstallingDeepTica(true);
                  setError(null);
                  try {
                    await installDeepTica();
                    setDeepTicaInstalled(true);
                    failedAutoUpdate.current = null;
                    if (built) void build();
                  }
                  catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
                  finally { setInstallingDeepTica(false); }
                }}>
                  {installingDeepTica ? "Installing…" : "Install nonlinear analysis"}
                </Button>}
                </div>
              ) : null}
            </div>
          </CollapsibleSection>
          {progress ? <TrajectorySmoothingProgress progress={progress} /> : resultDirty || (running && built) ? <div role="status" className="trajectory-smoothing-update-status">Updating…</div> : showUpdated ? <div role="status" className="trajectory-smoothing-update-status" data-complete>Updated</div> : null}
          {result ? <TrajectorySmoothingChart result={result} playback={playback} preset={result.preset ?? preset} setFrame={setFrame} /> : null}
          {result?.spectrum ? <TrajectorySpectrum spectrum={result.spectrum} cutoffFrequency={result.cutoffFrequency ?? null} /> : null}
          {error ? <Alert variant="destructive"><AlertDescription>Could not complete smoothing. Try again.</AlertDescription></Alert> : null}
          {/* Full width and an input-coloured face made this read as a text
              field; it is the section's one action, so it looks like the
              buttons every other section uses. */}
          {(!built || error) && !progress ? <Button type="button" variant="secondary" size="sm" className="trajectory-smoothing-build" disabled={running} onClick={() => void build()}>
            {running ? "Enabling smoothing…" : error ? "Try again" : "Enable smoothing"}
          </Button> : null}
        </div>
      </CollapsibleSection>
    </TooltipProvider>
  );
}

type TrajectorySmoothingProgressState = { label: string; value: number | null; detail?: string };

const TRAJECTORY_SMOOTHING_STAGE_LABELS: Record<MdsmoothProgress["stage"], string> = {
  read: "Reading frames",
  analyze: "Analyzing motion",
  smooth: "Building smooth path",
  write: "Writing frames",
  done: "Finishing",
};

function trajectorySmoothingProgress(update: MdsmoothProgress): TrajectorySmoothingProgressState {
  // The viewer load that follows the runner takes the last few percent.
  const value = Math.round(Math.max(0, Math.min(1, update.fraction)) * 95);
  const counted = update.total ? `${(update.done ?? 0).toLocaleString()} / ${update.total.toLocaleString()}` : undefined;
  return { label: TRAJECTORY_SMOOTHING_STAGE_LABELS[update.stage] ?? "Smoothing", value, detail: counted ?? (value ? `${value}%` : undefined) };
}

function TrajectorySmoothingProgress({ progress }: { progress: TrajectorySmoothingProgressState }) {
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
        <span className="truncate">{progress.label}…</span>
        {progress.detail ? <span className="shrink-0 tabular-nums">{progress.detail}</span> : null}
      </div>
      <Progress
        value={progress.value ?? undefined}
        indeterminate={progress.value === null}
        aria-label={progress.value === null ? "Smoothing in progress" : `Smoothing ${progress.value}% complete`}
      />
    </div>
  );
}

function TrajectorySmoothingChart({
  result,
  playback,
  preset,
  setFrame,
}: {
  result: TrajectorySmoothingResult;
  playback: TrajectoryPlaybackState | null;
  preset: "light" | "balanced" | "strong";
  setFrame: (index: number) => void;
}) {
  const lastRequestedFrame = useRef<number | null>(null);
  const width = 300;
  const height = 112;
  const padding = 10;
  const values = [...result.rawSignal, ...result.filteredSignal].filter(Number.isFinite);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  const span = Math.max(1e-9, max - min);
  const points = (series: number[]) => series.map((value, index) => {
    const x = padding + index * (width - padding * 2) / Math.max(1, series.length - 1);
    const y = height - padding - (value - min) * (height - padding * 2) / span;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const activeIndex = playback
    ? Math.max(0, Math.min(result.filteredSignal.length - 1, playback.frameIndex))
    : 0;
  const activeX = padding + activeIndex * (width - padding * 2) / Math.max(1, result.filteredSignal.length - 1);
  const frameFromPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const viewBoxX = (event.clientX - rect.left) * width / Math.max(1, rect.width);
    const ratio = Math.max(0, Math.min(1, (viewBoxX - padding) / (width - padding * 2)));
    return Math.round(ratio * Math.max(0, result.frameCount - 1));
  };
  const requestFrame = (index: number) => {
    const next = Math.max(0, Math.min(result.frameCount - 1, index));
    if (lastRequestedFrame.current === next) return;
    lastRequestedFrame.current = next;
    setFrame(next);
  };
  const scrub = (event: ReactPointerEvent<SVGSVGElement>) => {
    requestFrame(frameFromPointer(event));
  };
  return (
    <div className="trajectory-smoothing-chart">
      <div className="trajectory-smoothing-chart-header">
        <strong>{result.mode === "kinetic" ? "MSM / PCCA+ states" : `${trajectorySignalLabel(result.signal)} · ${preset[0].toUpperCase() + preset.slice(1)}`}</strong>
        <span className="trajectory-smoothing-playback" data-playing={playback?.playing || undefined}>
          {playback?.playing ? "Playing · " : ""}Frame {(playback?.frameIndex ?? 0) + 1} / {playback?.frameCount ?? result.frameCount}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="slider"
        tabIndex={0}
        aria-label="Trajectory frame on raw and filtered RMSD signal"
        aria-valuemin={1}
        aria-valuemax={result.frameCount}
        aria-valuenow={activeIndex + 1}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          scrub(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) scrub(event);
        }}
        onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
        onPointerCancel={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") requestFrame(activeIndex - 1);
          else if (event.key === "ArrowRight") requestFrame(activeIndex + 1);
          else if (event.key === "Home") requestFrame(0);
          else if (event.key === "End") requestFrame(result.frameCount - 1);
          else return;
          event.preventDefault();
        }}
      >
        <polyline className="trajectory-smoothing-chart-raw" points={points(result.rawSignal)} />
        <polyline className="trajectory-smoothing-chart-filtered" points={points(result.filteredSignal)} />
        <line className="trajectory-smoothing-chart-playhead" x1={activeX} x2={activeX} y1={padding} y2={height - padding} />
        {result.keyframes.map((frame) => {
          const index = Math.max(0, Math.min(result.filteredSignal.length - 1, frame));
          const x = padding + index * (width - padding * 2) / Math.max(1, result.filteredSignal.length - 1);
          const y = height - padding - (result.filteredSignal[index] - min) * (height - padding * 2) / span;
          return <circle key={frame} cx={x} cy={y} r="2.6" />;
        })}
      </svg>
      <div className="trajectory-smoothing-chart-legend"><span>Raw</span><span>{result.mode === "kinetic" ? "State coordinate" : `${preset[0].toUpperCase() + preset.slice(1)} filtered`}</span><span>{result.keyframeCount} key frames</span></div>
    </div>
  );
}

// Every topology format Mol* can build a model from. A trajectory only pairs
// with a topology describing the same atoms, so nothing else is worth offering.
const ATTACHABLE_TOPOLOGY_EXTENSIONS = [
  "pdb", "ent", "pdbqt", "pqr", "xpdb", "gro", "cif", "mmcif", "mcif", "psf", "prmtop", "top", "tpr",
];

// Shown when the displayed model was derived from the trajectory. The pairing
// this offers is the same one dragging a topology onto a trajectory produces;
// the button exists because that gesture is undiscoverable when all the user has
// is a lone trajectory file.
function DerivedTopologyCard({ document, isBrowserDev, actions }: {
  document: ViewerDocument;
  isBrowserDev: boolean;
  actions: ShellActions;
}) {
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devCandidates, setDevCandidates] = useState<string[] | null>(null);
  const trajectoryPath = document.dockingRequest?.ligandPaths[0] || document.path;

  const pair = async (topologyPath: string) => {
    // Pairing failures are reported through the shell status; a null result
    // means the two files could not be paired at all.
    const paired = await actions.openDockingDocument(topologyPath, [trajectoryPath]);
    if (!paired) setError("That file could not be paired with this trajectory.");
  };

  // Browser dev has no native file picker, so offer the topologies the dev
  // server already exposes rather than hiding the action entirely.
  const attachInBrowserDev = async () => {
    const response = await fetch("/__burette/dev-files", { cache: "no-store" });
    if (!response.ok) throw new Error(`Could not list files: ${response.status}`);
    const payload = await response.json() as { files?: string[] };
    const candidates = (payload.files ?? []).filter((path) =>
      ATTACHABLE_TOPOLOGY_EXTENSIONS.includes(extensionForDocking(path)));
    if (candidates.length === 0) {
      setError("No topology files are visible to the dev server.");
      return;
    }
    if (candidates.length === 1) {
      await pair(candidates[0]);
      return;
    }
    setDevCandidates(candidates);
  };

  const attach = async () => {
    setAttaching(true);
    setError(null);
    try {
      if (isBrowserDev) {
        await attachInBrowserDev();
        return;
      }
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selection = await open({
        multiple: false,
        filters: [{ name: "Topology", extensions: ATTACHABLE_TOPOLOGY_EXTENSIONS }],
      });
      const topologyPath = Array.isArray(selection) ? selection[0] : selection;
      if (topologyPath) await pair(topologyPath);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAttaching(false);
    }
  };

  return (
    <Alert className="structure-inspector-engine-notice">
      <AlertDescription>
        This trajectory arrived without a topology, so the atoms shown were derived from it:
        positions only, with no elements, residues or bonds. Attach the matching topology to see
        the real chemistry.
      </AlertDescription>
      {error ? <AlertDescription role="alert">{error}</AlertDescription> : null}
      {devCandidates ? (
        <AlertDescription>
          {devCandidates.map((path) => (
            <Button
              key={path}
              type="button"
              variant="outline"
              size="xs"
              className="justify-self-start"
              onClick={() => { setDevCandidates(null); void pair(path); }}
            >
              {basename(path)}
            </Button>
          ))}
        </AlertDescription>
      ) : (
        <AlertAction>
          <Button type="button" variant="outline" size="xs" disabled={attaching} onClick={() => void attach()}>
            {attaching ? "Attaching…" : "Attach topology…"}
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}

function trajectoryPathsFor(document: ViewerDocument, playback: TrajectoryPlaybackState | null) {
  const dockingTopologyPath = document.dockingRequest?.receptorPath || null;
  const playbackPath = playback?.sourcePath?.trim() || "";
  // The viewer reports the actual coordinate source for a paired trajectory
  // (for example `nvt_protein.xtc`) even when the active document is its PDB
  // topology. Always analyze that source; running MDSmooth against the PDB
  // alone produces a one-frame universe and makes smoothing appear disabled.
  if (playbackPath) {
    return {
      trajectoryPath: playbackPath,
      topologyPath: dockingTopologyPath || (playbackPath === document.path ? null : document.path),
    };
  }
  const trajectoryPath = document.dockingRequest?.ligandPaths[0] || document.path;
  return { trajectoryPath, topologyPath: dockingTopologyPath };
}

function trajectorySignalLabel(signal?: MdsmoothSignal) {
  if (signal === "pc1") return "PCA · PC1";
  if (signal === "ic1") return "tICA · IC1";
  if (signal === "dpca") return "Dihedral PCA";
  if (signal === "deeptica") return "DeepTICA";
  return "RMSD signal";
}

function trajectorySignalDescription(signal: MdsmoothSignal) {
  if (signal === "pc1") return "Use PCA when one large, obvious motion dominates, such as a hinge or domain opening. Large thermal breathing can also dominate it.";
  if (signal === "ic1") return "Use tICA when the important motion is slow but not the largest. It needs enough sampled transitions and a sensible lag time.";
  if (signal === "dpca") return "Use backbone angles for flexible loops or backbone rearrangements. It follows internal protein angles and does not work for ligand-only motion.";
  if (signal === "deeptica") return "Use DeepTICA only when PCA or tICA miss a suspected nonlinear slow motion. Training is slower; trust it only when independent seeds agree.";
  return "Start here. RMSD tracks how far the structure moves from a reference frame, needs almost no tuning, and is the safest choice for quick smoothing.";
}

function trajectoryOutputUrl(path: string) {
  return isTauriRuntime() ? convertFileSrc(path) : `/__burette/read-file?path=${encodeURIComponent(path)}`;
}

function TrajectorySpectrum({ spectrum, cutoffFrequency }: { spectrum: MdsmoothResult["spectrum"]; cutoffFrequency: number | null }) {
  const width = 300;
  const height = 80;
  const padding = 10;
  const frequencies = spectrum.frequencies.slice(1);
  const power = spectrum.power.slice(1);
  const maxPower = Math.max(1e-12, ...power.filter(Number.isFinite));
  const maxFrequency = Math.max(1e-12, ...frequencies.filter(Number.isFinite));
  const points = power.map((value, index) => {
    const x = padding + frequencies[index] / maxFrequency * (width - padding * 2);
    const y = height - padding - value / maxPower * (height - padding * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const cutoffX = cutoffFrequency == null ? null : padding + cutoffFrequency / maxFrequency * (width - padding * 2);
  return (
    <div className="trajectory-smoothing-chart trajectory-smoothing-spectrum">
      <div className="trajectory-smoothing-chart-header"><strong>Power spectrum</strong><span>{cutoffFrequency == null ? "MSM states" : `cutoff ${cutoffFrequency.toFixed(4)}`}</span></div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Trajectory signal power spectrum">
        <polyline className="trajectory-smoothing-chart-filtered" points={points} />
        {cutoffX == null ? null : <line className="trajectory-smoothing-chart-playhead" x1={cutoffX} x2={cutoffX} y1={padding} y2={height - padding} />}
      </svg>
    </div>
  );
}

type StructureContextStyleCardCopy = {
  title: string;
  detail: string;
  styleAriaLabel: string;
  opacityAriaLabel: string;
  styleOptions?: readonly SdfContextStyleOption[];
};

function structureContextStyleCardFor(
  document: ViewerDocument,
  summary: StructureCompositionSummary | null,
  structureOverlayMode: StructureOverlayMode,
): StructureContextStyleCardCopy | null {
  if (document.renderer !== "molstar") return null;
  if (structureOverlayMode !== "all") return null;
  if (isVirtualMolstarScene(document)) {
    return {
      title: "All background",
      detail: "Context structures",
      styleAriaLabel: "All background style",
      opacityAriaLabel: "All background opacity",
    };
  }
  if (!summary) return null;
  if (hasSdfMoleculeCollection(summary)) {
    return {
      title: "All background",
      detail: "Context molecules",
      styleAriaLabel: "All background style",
      opacityAriaLabel: "All background opacity",
      styleOptions: SMALL_MOLECULE_CONTEXT_STYLE_OPTIONS,
    };
  }
  const maestroEntryCount = maestroPreviewEntryCount(summary);
  if (maestroEntryCount !== null && maestroEntryCount > 1 && maestroEntryCount <= INFO_TRAJECTORY_CONTROL_LIMIT) {
    return {
      title: "All background",
      detail: "Context structures",
      styleAriaLabel: "All background style",
      opacityAriaLabel: "All background opacity",
    };
  }
  const frameCount = numberFromSummaryRows(summary.rows, "Frames") ?? numberFromSummaryRows(summary.rows, "Models");
  if (frameCount !== null && frameCount > 1 && frameCount <= INFO_TRAJECTORY_CONTROL_LIMIT) {
    return {
      title: "All background",
      detail: "Background frames",
      styleAriaLabel: "All background frame style",
      opacityAriaLabel: "All background frame opacity",
      styleOptions: isXyzStructureDocument(document) ? SMALL_MOLECULE_CONTEXT_STYLE_OPTIONS : undefined,
    };
  }
  return null;
}

function isXyzStructureDocument(document: ViewerDocument) {
  return document.extension.trim().toLowerCase() === "xyz" || document.path.trim().toLowerCase().endsWith(".xyz");
}

function isVirtualMolstarScene(document: ViewerDocument) {
  return document.renderer === "molstar" && Boolean(document.dockingRequest?.sceneMode);
}

function molstarSceneStructureCount(document: ViewerDocument) {
  if (!isVirtualMolstarScene(document)) return 0;
  return Math.max(1, 1 + (document.dockingRequest?.ligandPaths?.length ?? 0));
}

function maestroPreviewEntryCount(summary: StructureCompositionSummary) {
  return numberFromSummaryRows(summary.rows, "Preview entries") ?? (summary.maestroRows && summary.maestroRows.length > 1 ? summary.maestroRows.length : null);
}

function numberFromSummaryRows(rows: BriefRow[], label: string) {
  const value = rows.find((row) => row.label === label)?.value;
  if (!value) return null;
  const parsed = Number.parseInt(value.replace(/,/g, ""), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

// CREST and PRISM are separate tools that happened to share a card called
// Conformers. They contribute rows to the Tools section instead, next to xTB,
// and keep their own inline settings underneath.
function ConformerToolRows({
  document,
  selectedEntity,
  viewerLigandSelection,
  status,
  settings,
  oversizedNotice,
  actions,
}: {
  document: ViewerDocument;
  selectedEntity: SelectedStructureRow | null;
  viewerLigandSelection: ShellViewState["viewerLigandSelection"];
  status: ShellViewState["conformerStatus"];
  settings: ShellViewState["conformerSettings"];
  oversizedNotice: EngineTool[];
  actions: ShellActions;
}) {
  const selectedConformerAction = conformerSelectionAction(selectedEntity, viewerLigandSelection);
  const canRunCrest = (document.renderer !== "grid2d" && canUseConformerWorkflow(document.extension)) || Boolean(selectedConformerAction);
  const canRunPrism = canInspectConformerEnsemble(document.extension);
  if (!canShowConformerWorkflow(document.extension, document.renderer) && !selectedConformerAction) return null;
  if (!canRunCrest && !canRunPrism) return null;
  // CREST reads the whole structure the same way xTB does, so the atom cap
  // applies to it too. PRISM only prunes an existing ensemble file.
  const oversized = oversizedNotice.length > 0;
  const crestDisabled = !canRunCrest || oversized || status?.crest.installed === false;
  const prismDisabled = !canRunPrism || status?.prism.installed === false;
  // A disabled button with no reason next to it is a dead end, and the three
  // reasons CREST refuses a run are not interchangeable.
  const crestUnavailableDetail = status?.crest.installed === false
    ? "Not installed"
    : oversized
      ? "Selection is too large for a direct run"
      : "Open or select a single small molecule";
  return (
    <>
      {/* The atom cap is one fact about the scope, not one per engine, so the
          section states it once above; each row still says what blocks it. */}
      <EngineToolNotice
        tools={conformerTools(status)}
        onCheck={() => void actions.checkConformerStatus()}
      />
      <ItemGroup className="gap-1">
        <InspectorToolRow
          name="Conformer sampling"
          detail={crestDisabled ? crestUnavailableDetail : conformerSettingsShort(settings)}
          detailTitle={crestDisabled ? undefined : conformerSettingsSummary(settings)}
          state={status?.crest.installed === false ? "missing" : "ready"}
          primaryLabel="Sample"
          primaryDisabled={crestDisabled}
          onPrimary={() => void actions.runConformerOperation("crest-generate", document, selectedConformerAction)}
          key={`crest-${document.id}`}
          inputLabel={document.title}
          onHistory={() => actions.toggleDockTab("bottom", "jobs")}
        >
          <ConformerInlineSettings panel="crest" settings={settings} status={status} actions={actions} />
        </InspectorToolRow>
        <InspectorToolRow
          name="Ensemble pruning"
          detail={status?.prism.installed === false ? "Not installed" : canRunPrism ? "Remove redundant conformers" : "Open an ensemble file to prune it"}
          state={status?.prism.installed === false ? "missing" : "ready"}
          primaryLabel="Prune"
          primaryDisabled={prismDisabled}
          onPrimary={() => void actions.runConformerOperation("prism-prune", document)}
          key={`prism-${document.id}`}
          inputLabel={document.title}
          onHistory={() => actions.toggleDockTab("bottom", "jobs")}
        >
          <ConformerInlineSettings panel="prism" settings={settings} status={status} actions={actions} />
        </InspectorToolRow>
      </ItemGroup>
    </>
  );
}

// Open Babel only appears once the backend has reported on it; the older status
// payloads leave it out entirely.
function conformerTools(status: ShellViewState["conformerStatus"]): EngineTool[] {
  if (!status) return [];
  const tools: EngineTool[] = [
    { name: "Conformer sampling", installed: status.crest.installed, hint: status.crest.installHint },
    { name: "Ensemble pruning", installed: status.prism.installed, hint: status.prism.installHint },
  ];
  if (status.openbabel) {
    tools.push({ name: "Format conversion", installed: status.openbabel.installed, hint: status.openbabel.installHint });
  }
  return tools;
}

function ConformerInlineSettings({
  panel,
  settings,
  status,
  actions,
}: {
  panel: "all" | "crest" | "prism";
  settings: ConformerSettings;
  status: ShellViewState["conformerStatus"];
  actions: ShellActions;
}) {
  const updateSettings = (patch: Partial<ConformerSettings>) => actions.setConformerSettings({ ...settings, ...patch });
  const showCrest = panel === "all" || panel === "crest";
  const showPrism = panel === "all" || panel === "prism";
  const available = status && (!showCrest || status.crest.installed) && (!showPrism || status.prism.installed);
  return (
    <div className="structure-inspector-xtb-settings conformer-inline-settings">
      {!available ? <div className="flex items-center justify-between gap-3 text-sm">
        <span>{status ? "Not installed" : "Not checked"}</span>
        <Button type="button" variant="secondary" size="xs" onClick={() => void actions.checkConformerStatus()}>Check</Button>
      </div> : null}
      {showCrest ? (
        <InlineSettingsSection title="Sampling">
          <InlineXtbSetting label="Method">
            <InlineSegmentedControl
              value={settings.method}
              options={["gfn2", "gfn1", "gfn0", "gfnff"]}
              labels={XTB_METHOD_LABELS}
              ariaLabel="CREST method"
              onChange={(value) => updateSettings({ method: value as ConformerSettings["method"] })}
            />
          </InlineXtbSetting>
          <InlineXtbSetting label="Sampling">
            <SelectControl value={settings.samplingMode} options={["auto", "normal", "quick", "squick", "mquick"]} labels={CONFORMER_SAMPLING_LABELS} onChange={(value) => updateSettings({ samplingMode: value as ConformerSettings["samplingMode"] })} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Solvent">
            <SelectControl value={settings.solvent} options={["none", "water", "methanol", "acetonitrile", "dmso", "chloroform"]} labels={CONFORMER_SOLVENT_LABELS} onChange={(value) => updateSettings({ solvent: value as ConformerSettings["solvent"] })} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Charge">
            <RangeControl value={settings.charge} min={-8} max={8} step={1} onChange={(value) => updateSettings({ charge: value })} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Unpaired electrons">
            <RangeControl value={settings.uhf} min={0} max={12} step={1} onChange={(value) => updateSettings({ uhf: value })} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Threads">
            <RangeControl value={settings.threads} min={1} max={16} step={1} onChange={(value) => updateSettings({ threads: value })} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Energy window">
            <NumberXtbControl label="Energy window" value={settings.energyWindowKcalMol} min={1} max={60} step={0.5} suffix="kcal/mol" onChange={(value) => updateSettings({ energyWindowKcalMol: value })} />
          </InlineXtbSetting>
          <InlineXtbSetting label="RMSD threshold">
            <NumberXtbControl label="RMSD threshold" value={settings.rmsdThresholdAngstrom} min={0.01} max={2} step={0.005} suffix="Å" onChange={(value) => updateSettings({ rmsdThresholdAngstrom: value })} />
          </InlineXtbSetting>
        </InlineSettingsSection>
      ) : null}
      {showPrism ? (
        <InlineSettingsSection title="Pruning">
          <InlineXtbSetting label="Timeout">
            <RangeControl value={settings.prismTimeoutSeconds} min={5} max={86400} step={5} suffix="s" onChange={(value) => updateSettings({ prismTimeoutSeconds: value })} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Sort by energy">
            <Switch aria-label="Sort by energy" checked={settings.prismEnergySort} onCheckedChange={(value) => updateSettings({ prismEnergySort: value })} />
          </InlineXtbSetting>
        </InlineSettingsSection>
      ) : null}
    </div>
  );
}

function conformerSelectionAction(
  selectedEntity: SelectedStructureRow | null,
  viewerLigandSelection: ShellViewState["viewerLigandSelection"],
): StructureViewerAction | null {
  if (selectedEntity && conformerActionCanScopeCrest(selectedEntity.action)) return selectedEntity.action;
  if (!viewerLigandSelection) return null;
  return {
    type: "focus_ligand",
    label: viewerLigandSelection.label,
    selector: viewerLigandSelection.selector,
  };
}

function conformerActionCanScopeCrest(action: StructureViewerAction) {
  return action.type === "focus_ligand" || action.type === "select_residues";
}

function conformerSettingsShort(settings: ConformerSettings) {
  return `${settings.method.toUpperCase()} · ${settings.samplingMode} sampling`;
}

function conformerSettingsSummary(settings: ConformerSettings) {
  const solvent = settings.solvent === "none" ? "gas phase" : settings.solvent;
  return `${settings.method.toUpperCase()} · ${settings.samplingMode} · charge ${settings.charge} · UHF ${settings.uhf} · ${solvent}`;
}

function sdfContextStyleStorageKey(document: ViewerDocument) {
  return `buret.sdf.contextStyle.${document.id}`;
}

function sdfContextOpacityStorageKey(document: ViewerDocument) {
  return `buret.sdf.contextOpacity.${document.id}`;
}

function sdfContextColorStorageKey(document: ViewerDocument) {
  return `buret.sdf.contextColor.${document.id}`;
}

function normalizeSdfContextStyle(value: string | null | undefined): SdfContextStyle {
  return SDF_CONTEXT_STYLE_OPTIONS.some((option) => option.value === value) ? value as SdfContextStyle : SDF_CONTEXT_STYLE_DEFAULT;
}

function normalizeSdfContextOpacity(value: string | number | null | undefined) {
  // Number(null) and Number("") are 0, which would clamp a missing stored
  // preference to the 4% floor instead of the intended 40% default.
  if (value == null || value === "") return SDF_CONTEXT_OPACITY_DEFAULT;
  const opacity = Number(value);
  if (!Number.isFinite(opacity)) return SDF_CONTEXT_OPACITY_DEFAULT;
  return Math.max(SDF_CONTEXT_OPACITY_MIN, Math.min(SDF_CONTEXT_OPACITY_MAX, opacity));
}

function normalizeSdfContextColor(value: string | null | undefined): SdfContextColor {
  return value === "gray" ? "gray" : SDF_CONTEXT_COLOR_DEFAULT;
}

function readSdfContextStylePreference(document: ViewerDocument): SdfContextStyle {
  try {
    return normalizeSdfContextStyle(window.localStorage?.getItem(sdfContextStyleStorageKey(document)));
  } catch (_) {
    return SDF_CONTEXT_STYLE_DEFAULT;
  }
}

function writeSdfContextStylePreference(document: ViewerDocument, value: SdfContextStyle) {
  try {
    window.localStorage?.setItem(sdfContextStyleStorageKey(document), value);
  } catch (_) {}
}

function readSdfContextOpacityPreference(document: ViewerDocument) {
  try {
    return normalizeSdfContextOpacity(window.localStorage?.getItem(sdfContextOpacityStorageKey(document)));
  } catch (_) {
    return SDF_CONTEXT_OPACITY_DEFAULT;
  }
}

function writeSdfContextOpacityPreference(document: ViewerDocument, value: number) {
  try {
    window.localStorage?.setItem(sdfContextOpacityStorageKey(document), normalizeSdfContextOpacity(value).toFixed(2));
  } catch (_) {}
}

function readSdfContextColorPreference(document: ViewerDocument): SdfContextColor {
  try {
    return normalizeSdfContextColor(window.localStorage?.getItem(sdfContextColorStorageKey(document)));
  } catch (_) {
    return SDF_CONTEXT_COLOR_DEFAULT;
  }
}

function writeSdfContextColorPreference(document: ViewerDocument, value: SdfContextColor) {
  try {
    window.localStorage?.setItem(sdfContextColorStorageKey(document), normalizeSdfContextColor(value));
  } catch (_) {}
}

function StructurePoseControlsCard({
  document,
  controls,
  actions,
  activeActionKey,
  setActiveActionKey,
}: {
  document: ViewerDocument;
  controls: StructurePoseControls;
  actions: ShellActions;
  activeActionKey: string | null;
  setActiveActionKey: (key: string | null) => void;
}) {
  const runAction = (action: StructureViewerAction) => {
    const key = selectionActionKey(document, action);
    actions.runStructureViewerAction(document, action);
    if (key) setActiveActionKey(key);
  };
  // A docking scene knows which file each pose came from, and that name is the
  // only thing distinguishing one pose from another; a multi-model file has
  // nothing but the index, so it keeps the numbered grid.
  // A scene is the receptor followed by its ligands, so the names line up with
  // the actions only once the receptor is counted in.
  const poseNames = document.dockingRequest
    ? [document.dockingRequest.receptorPath, ...document.dockingRequest.ligandPaths]
    : [];
  if (poseNames.length > 0 && poseNames.length === controls.actions.length) {
    return (
      <InspectorSection className="structure-inspector-pose-controls" title={controls.title} detail={controls.detail}>
        <div className="structure-inspector-pose-list" role="group" aria-label={`${controls.controlLabel} controls`}>
          {controls.actions.map((action, index) => {
            const key = selectionActionKey(document, action);
            const selected = key !== null && key === activeActionKey;
            const name = fileName(poseNames[index]);
            return (
              <ShortcutTooltip key={`${action.type}:${action.index}`} label={name}>
                <Button
                  type="button"
                  variant={selected ? "secondary" : "ghost"}
                  size="sm"
                  className="structure-inspector-pose-row text-(--color-text)"
                  data-selected={selected || undefined}
                  aria-pressed={selected}
                  onClick={() => runAction(action)}
                >
                  <span className="structure-inspector-pose-rank">{action.index + 1}</span>
                  <span className="structure-inspector-pose-name">{name}</span>
                </Button>
              </ShortcutTooltip>
            );
          })}
        </div>
      </InspectorSection>
    );
  }
  return (
    <InspectorSection className="structure-inspector-pose-controls" title={controls.title} detail={controls.detail}>
      <div className="structure-inspector-pose-options" role="group" aria-label={`${controls.controlLabel} controls`}>
        {controls.actions.map((action) => {
          const key = selectionActionKey(document, action);
          const selected = key !== null && key === activeActionKey;
          return (
            <ShortcutTooltip key={`${action.type}:${action.index}`} label={action.label}>
              <Button
                type="button"
                variant={selected ? "secondary" : "ghost"}
                size="sm"
                className="min-w-0 overflow-hidden px-1 tabular-nums"
                aria-label={action.label}
                data-selected={selected || undefined}
                aria-pressed={selected}
                onClick={() => runAction(action)}
              >
                {action.index + 1}
              </Button>
            </ShortcutTooltip>
          );
        })}
      </div>
    </InspectorSection>
  );
}

function SdfContextStyleCard({
  document,
  actions,
  value,
  setValue,
  color,
  setColor,
  opacity,
  setOpacity,
  copy,
}: {
  document: ViewerDocument;
  actions: ShellActions;
  value: SdfContextStyle;
  setValue: (value: SdfContextStyle) => void;
  color: SdfContextColor;
  setColor: (value: SdfContextColor) => void;
  opacity: number;
  setOpacity: (value: number) => void;
  copy: StructureContextStyleCardCopy;
}) {
  const applyStyle = (style: SdfContextStyle) => {
    setValue(style);
    writeSdfContextStylePreference(document, style);
    actions.runStructureViewerAction(document, {
      type: "set_sdf_context_style",
      label: `All background: ${SDF_CONTEXT_STYLE_OPTIONS.find((option) => option.value === style)?.label ?? style}`,
      notify: false,
      style,
    });
  };
  // Send the latest value each frame; the viewer coalesces representation work.
  // Keep the pending gesture scoped to its document when the inspector changes.
  const displayedOpacity = useRef(opacity);
  displayedOpacity.current = opacity;
  const opacityUpdates = useMemo(() => {
    let frame: number | null = null;
    let pending: number | null = null;
    let changed: number | null = null;
    let applied: number | null = null;
    const flush = () => {
      frame = null;
      if (pending === null) return;
      const opacity = pending;
      pending = null;
      applied = opacity;
      actions.runStructureViewerAction(document, {
        type: "set_sdf_context_opacity",
        label: `All background opacity: ${Math.round(opacity * 100)}%`,
        notify: false,
        opacity,
      });
    };
    const commit = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      flush();
      if (changed !== null) writeSdfContextOpacityPreference(document, changed);
      changed = null;
    };
    return {
      update(opacity: number) {
        if (pending === null && opacity === applied && opacity === displayedOpacity.current) return;
        pending = changed = opacity;
        if (frame === null) frame = window.requestAnimationFrame(flush);
      },
      commit,
      dispose() {
        // Closing a tab can remove its iframe before this effect cleans up.
        if (!activeViewerIframeForDocument(document.id)) pending = null;
        commit();
      },
    };
  }, [document, actions.runStructureViewerAction]);
  useEffect(() => () => opacityUpdates.dispose(), [opacityUpdates]);
  const applyOpacity = (nextOpacity: number) => {
    const normalized = normalizeSdfContextOpacity(nextOpacity);
    setOpacity(normalized);
    opacityUpdates.update(normalized);
    displayedOpacity.current = normalized;
  };
  const applyColor = (nextColor: SdfContextColor) => {
    const normalized = normalizeSdfContextColor(nextColor);
    setColor(normalized);
    writeSdfContextColorPreference(document, normalized);
    actions.runStructureViewerAction(document, {
      type: "set_sdf_context_color",
      label: `All background color: ${normalized === "colored" ? "Colored" : "Gray"}`,
      notify: false,
      color: normalized,
    });
  };
  const styleOptions = copy.styleOptions ?? SDF_CONTEXT_STYLE_OPTIONS;
  const selectedStyle = styleOptions.some((option) => option.value === value)
    ? value
    : styleOptions.some((option) => option.value === "line")
      ? "line"
      : SDF_CONTEXT_STYLE_DEFAULT;
  return (
    <InspectorSection className="structure-inspector-context-style" title={copy.title} detail={copy.detail}>
      <div className="structure-inspector-style-options" role="group" aria-label={copy.styleAriaLabel}>
        {styleOptions.map((option) => (
          <Button
            key={option.value}
            type="button"
            variant={option.value === selectedStyle ? "secondary" : "ghost"}
            size="sm"
            className="min-w-0"
            data-selected={option.value === selectedStyle || undefined}
            aria-pressed={option.value === selectedStyle}
            onClick={() => applyStyle(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
      <div className="structure-inspector-color-row">
        <span>Color</span>
        <div className="structure-inspector-style-options" role="group" aria-label="All background color">
          {[
            { value: "gray" as const, label: "Gray" },
            { value: "colored" as const, label: "Colored" },
          ].map((option) => (
            <Button
              key={option.value}
              type="button"
              variant={option.value === color ? "secondary" : "ghost"}
              size="sm"
              className="min-w-0"
              data-selected={option.value === color || undefined}
              aria-pressed={option.value === color}
              onClick={() => applyColor(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>
      <div className="structure-inspector-opacity-control">
        <span>Opacity</span>
        <Slider
          tone="neutral"
          min={SDF_CONTEXT_OPACITY_MIN}
          max={SDF_CONTEXT_OPACITY_MAX}
          step={0.01}
          value={[opacity]}
          aria-label={copy.opacityAriaLabel}
          onValueChange={values => { if (values[0] !== undefined) applyOpacity(values[0]); }}
          onValueCommit={values => {
            if (values[0] !== undefined) applyOpacity(values[0]);
            opacityUpdates.commit();
          }}
        />
        <strong>{Math.round(opacity * 100)}%</strong>
      </div>
    </InspectorSection>
  );
}

function TextFileInfoPanel({ document, dockDrops, actions }: { document: TextFileDocument; dockDrops: ShellViewState["dockDroppedStructures"]; actions: ShellActions }) {
  const artifact = xtbArtifactInfoForTextDocument(document);
  const showFileActionsMenu = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    void showNativeContextMenu([
      {
        kind: "item",
        id: "show-metadata",
        text: "Show metadata",
        detail: document.title,
        action: () => void actions.showTextFileMetadata(document),
      },
      {
        kind: "item",
        id: "copy-path",
        text: "Copy path", icon: "Link",
        detail: document.path,
        action: () => void actions.copyPath(document.path, "file"),
      },
      {
        kind: "item",
        id: "reveal-file",
        text: "Reveal file",
        detail: document.title,
        action: () => void actions.revealPath(document.path, "file"),
      },
    ], { x: rect.left, y: rect.bottom + 6 });
  };

  return (
    <div className="dock-content structure-brief">
      <section className="structure-brief-card structure-inspector-header">
        <div className="structure-brief-kicker">{artifact ? "xTB Artifact Inspector" : "File Inspector"}</div>
        <div className="structure-brief-title-row">
          <h3 title={document.title}>{document.title}</h3>
          <span>{document.extension ? document.extension.toUpperCase() : "FILE"}</span>
          <TooltipProvider><Tooltip><TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon-2xs" aria-label="File actions" aria-haspopup="menu" onClick={showFileActionsMenu}>
              <AnimatedMoreIcon size={16} />
            </Button>
          </TooltipTrigger><TooltipContent>File actions</TooltipContent></Tooltip></TooltipProvider>
        </div>
        <p>{artifact?.summary ?? "Text artifact opened in the file viewer."}</p>
      </section>

      {artifact ? (
        <XtbArtifactInfoCard artifact={artifact} byteCount={document.byteCount} previewDocument={document} />
      ) : (
        <section className="structure-brief-card">
          <StructureSectionHeader title="Text file" detail={document.language || document.extension || "text"} />
          <div className="structure-brief-rows">
            <StructureBriefRow label="Size" value={formatBytes(document.byteCount)} />
            <StructureBriefRow label="Path" value={document.path} />
          </div>
        </section>
      )}
      <StructureDropSummary dockDrops={dockDrops} />
    </div>
  );
}

function XtbArtifactInfoCard({
  artifact,
  byteCount,
  previewDocument,
}: {
  artifact: XtbTextArtifactInfo;
  byteCount: number;
  previewDocument?: TextFileDocument;
}) {
  return (
    <section className="structure-brief-card structure-inspector-xtb-artifact-card">
      <StructureSectionHeader title={artifact.title} detail={artifact.kind} />
      <div className="structure-brief-rows">
        <StructureBriefRow label="Purpose" value={artifact.purpose} />
        <StructureBriefRow label="Use" value={artifact.use} />
        <StructureBriefRow label="Format" value={artifact.format} />
        <StructureBriefRow label="Run folder" value={artifact.runName ?? "Outside xTB run"} />
        <StructureBriefRow label="Size" value={formatBytes(byteCount)} />
      </div>
      {artifact.notes.length > 0 ? (
        <div className="structure-brief-notes">
          {artifact.notes.map((note) => <span key={note}>{note}</span>)}
        </div>
      ) : null}
      {previewDocument ? <XtbArtifactPreview document={previewDocument} artifact={artifact} /> : null}
    </section>
  );
}

type StructureCompositionState = {
  documentId: string | null;
  sourceIdentity: object | null;
  cifKind: CifStructureClassification["kind"];
  /** A periodic crystal (CIF with fractional sites, POSCAR, XYZ with a Lattice). */
  periodic: boolean;
  loading: boolean;
  summary: StructureCompositionSummary | null;
  error: string | null;
};

// Closing the right panel unmounts the inspector, and reopening it used to
// reread and reparse the file behind a skeleton. A document object stays the
// same until its source changes, so its last parsed composition is reused.
const parsedCompositions = new WeakMap<ViewerDocument, { logical: unknown; draft: string | undefined; state: StructureCompositionState }>();

function cachedComposition(document: ViewerDocument | null, logical: unknown, draft: string | undefined) {
  const entry = document ? parsedCompositions.get(document) : undefined;
  return entry && entry.logical === logical && entry.draft === draft ? entry.state : null;
}

function useStructureComposition(document: ViewerDocument | null) {
  const logical = useLogicalSource(document?.id);
  const native = useNativeSceneComposition(document?.renderer === "molstar" && document.extension.replace(/^\./u, "").toLowerCase() === "molx" && !logical ? document : null);
  const draft = useSourceEditing()?.sessionForDocument(document)?.content;
  const sourceIdentity = useMemo(() => ({ document, logical, draft }), [document, logical, draft]);
  const [state, setState] = useState<StructureCompositionState>(() => {
    const cached = cachedComposition(document, logical, draft);
    return cached ? { ...cached, sourceIdentity }
      : { documentId: null, sourceIdentity: null, cifKind: null, periodic: false, loading: false, summary: null, error: null };
  });

  useEffect(() => {
    const cached = cachedComposition(document, logical, draft);
    if (cached) {
      setState(current => current.sourceIdentity === sourceIdentity ? current : { ...cached, sourceIdentity });
      return undefined;
    }
    // A MOLX is an archive, not coordinate text. Its validated logical source
    // arrives asynchronously; foreign scenes have no text composition to parse.
    if (!document || (document.extension.replace(/^\./u, "").toLowerCase() === "molx" && !logical)) {
      setState({ documentId: document?.id ?? null, sourceIdentity, cifKind: null, periodic: false, loading: false, summary: null, error: null });
      return undefined;
    }
    let cancelled = false;
    setState({ documentId: document.id, sourceIdentity, cifKind: null, periodic: false, loading: true, summary: null, error: null });
    const source = document.dockingRequest ? structureCompositionSourceForDocument(document)
      : { ...structureCompositionSourceForDocument(document), extension: logical?.extension ?? document.extension,
          text: draft ?? logical?.text };
    void readInspectorStructureText(source)
      .then(async (text) => {
        if (cancelled) return;
        // Reuse this source read; publish its classification only for this exact revision.
        const cifKind = ["cif", "mmcif"].includes(source.extension.replace(/^\./u, "").toLowerCase())
          ? (await classifyCifStructure(text)).kind : null;
        const format = text.length <= SOURCE_EDIT_MAX_BYTES ? periodicCrystalFormat(source.extension.replace(/^\./u, "").toLowerCase(), text) : null;
        const summary = parseStructureComposition(text, source.extension);
        const parsed: StructureCompositionState = {
          documentId: document.id,
          sourceIdentity, cifKind, periodic: format !== null,
          loading: false,
          summary,
          error: null,
        };
        setState(parsed);
        // A crystal is shown as its full unit cell, so it is counted that way once it is read.
        if (!format || format === "xyz") {
          parsedCompositions.set(document, { logical, draft, state: parsed });
          return;
        }
        const cell = await runReaderTask({ action: "crystal", format, text }).catch(() => null);
        if (cancelled) return;
        const complete = cell ? { ...parsed, summary: unitCellComposition(summary, cell.atoms) } : parsed;
        parsedCompositions.set(document, { logical, draft, state: complete });
        if (cell) setState((current) => current.sourceIdentity === sourceIdentity ? complete : current);
      })
      .catch((error) => {
        if (cancelled) return;
        setState({
          documentId: document.id,
          sourceIdentity, cifKind: null, periodic: false,
          loading: false,
          summary: null,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [document, logical, draft]);

  return { ...state, summary: native ?? state.summary, cifKind: state.sourceIdentity === sourceIdentity ? state.cifKind : null };
}

function structureCompositionSourceForDocument(document: ViewerDocument): InspectorStructureTextSource {
  if (document.dockingRequest?.receptorPath) {
    return {
      path: document.dockingRequest.receptorPath,
      extension: extensionForDocking(document.dockingRequest.receptorPath),
      virtual: false,
    };
  }
  return { path: document.path, extension: document.extension, virtual: document.virtual === true };
}

function readInspectorStructureText(source: InspectorStructureTextSource) {
  const maxBytes = compositionReadLimit(source);
  const virtualText = source.text ?? (source.virtual ? readBrowserDevVirtualTextDocument(source.path) : null);
  if (virtualText !== null) {
    return Promise.resolve(maxBytes === undefined ? virtualText : virtualText.slice(0, maxBytes));
  }
  return readStructureText(source.path, { maxBytes });
}

function compositionReadLimit(source: InspectorStructureTextSource) {
  const extension = source.extension.toLowerCase();
  if (["mae", "maegz", "cms"].includes(extension)) return 12 * 1024 * 1024;
  return undefined;
}

function StructureSectionHeader({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="structure-inspector-section-header">
      <h4>{title}</h4>
      {detail ? <span>{detail}</span> : null}
    </div>
  );
}

function inspectorSummaryLine(
  kind: string,
  summary: StructureCompositionSummary | null,
  loading: boolean,
  error: string | null,
) {
  if (summary) {
    const chains = valueForLabel(summary.rows, "Chains");
    const residues = valueForLabel(summary.rows, "Residues");
    const atoms = valueForLabel(summary.rows, "Preview atoms") ?? valueForLabel(summary.rows, "Atoms") ?? valueForLabel(summary.rows, "Atom sites");
    const ligands = countFromSummaryValue(valueForLabel(summary.componentRows, "Ligands"), "instances");
    const water = countFromSummaryValue(valueForLabel(summary.componentRows, "Water"), "molecules");
    return [chains && `${chains} chains`, residues && `${residues} residues`, ligands && `${ligands} ligands`, water && `${water} water`, atoms && `${atoms} atoms`]
      .filter(Boolean)
      .join(" · ") || kind;
  }
  if (loading) return "Reading coordinate text for molecular components.";
  if (error) return "Composition parser could not read this source.";
  return kind;
}

function xtbStatusLine(xtbStatus: ShellViewState["xtbStatus"], isBrowserDev: boolean) {
  if (!xtbStatus) return "Not checked";
  if (xtbStatus.installed) return "Ready";
  if (isBrowserDev) return "Not found";
  return "Not installed";
}

const defaultXtbSettings: XtbSettings = {
  method: "gfn2",
  optLevel: "normal",
  solvationModel: "none",
  solvent: "none",
  charge: 0,
  uhf: 0,
  threads: 0,
  accuracy: 1,
  electronicTemperature: 300,
  properties: {
    dipole: true,
    wbo: true,
    population: false,
    molden: false,
    alpha: false,
    fod: false,
    esp: false,
    fukui: false,
  },
  mdTemperature: 298,
  mdTimePs: 2,
  mdStepFs: 1,
  mdSnapshots: 100,
  timeoutSeconds: 180,
  saveRunFiles: true,
};

function xtbSettingsModified(settings: XtbSettings) {
  return settings.method !== defaultXtbSettings.method
    || settings.optLevel !== defaultXtbSettings.optLevel
    || settings.solvationModel !== defaultXtbSettings.solvationModel
    || settings.solvent !== defaultXtbSettings.solvent
    || settings.charge !== defaultXtbSettings.charge
    || settings.uhf !== defaultXtbSettings.uhf
    || settings.threads !== defaultXtbSettings.threads
    || settings.accuracy !== defaultXtbSettings.accuracy
    || settings.electronicTemperature !== defaultXtbSettings.electronicTemperature
    || settings.mdTemperature !== defaultXtbSettings.mdTemperature
    || settings.mdTimePs !== defaultXtbSettings.mdTimePs
    || settings.mdStepFs !== defaultXtbSettings.mdStepFs
    || settings.mdSnapshots !== defaultXtbSettings.mdSnapshots
    || settings.saveRunFiles !== defaultXtbSettings.saveRunFiles
    || Object.keys(settings.properties).some((key) => (
      settings.properties[key as keyof XtbSettings["properties"]] !== defaultXtbSettings.properties[key as keyof XtbSettings["properties"]]
    ))
    || settings.timeoutSeconds !== defaultXtbSettings.timeoutSeconds;
}

// A tool row has room for one clause. The full settings line is still one
// hover away, and every value in it is editable from the row's own menu.
function xtbSettingsShort(settings: XtbSettings) {
  const solvent = settings.solvationModel === "none" || settings.solvent === "none" ? "gas phase" : settings.solvent;
  return `${settings.method.toUpperCase()} · ${settings.optLevel} opt · ${solvent}`;
}

function xtbSettingsSummary(settings: XtbSettings) {
  const charge = settings.charge > 0 ? `+${settings.charge}` : String(settings.charge);
  const solvent = settings.solvationModel === "none" || settings.solvent === "none" ? "gas phase" : `${settings.solvationModel.toUpperCase()} ${settings.solvent}`;
  const threads = settings.threads > 0 ? ` · ${settings.threads} threads` : "";
  return `${settings.method.toUpperCase()} · ${settings.optLevel} opt · charge ${charge} · UHF ${settings.uhf} · ${solvent}${threads}`;
}

const XTB_ACTION_TOOLTIPS = {
  optimize: "Relax atomic coordinates toward a local minimum on the selected potential energy surface.",
  properties: "Evaluate single-point electronic properties at the current geometry.",
  "optimized-hessian": "Optimize geometry, then compute Hessian-derived vibrational frequencies.",
  vipea: "Estimate vertical ionization potential and electron affinity.",
  vfukui: "Estimate local electrophilic and nucleophilic Fukui reactivity descriptors.",
  md: "Sample finite-temperature molecular motion with molecular dynamics.",
  metadyn: "Bias the dynamics to explore conformational space beyond local minima.",
} satisfies Record<string, string>;

// Seven operations in one flat run read as a wall. They divide into what the
// run does to the molecule - move its atoms, probe its electrons, let it move -
// so the menu names those three groups and spells each operation out instead of
// abbreviating it to "MD" and "Metadyn".
const XTB_MENU_GROUPS = [
  ["Geometry", [
    ["optimize", "Optimize"],
    ["optimized-hessian", "Optimize + frequencies"],
  ]],
  ["Electronic", [
    ["properties", "Properties"],
    ["vipea", "IP / EA"],
    ["vfukui", "Fukui reactivity"],
  ]],
  ["Dynamics", [
    ["md", "Molecular dynamics"],
    ["metadyn", "Metadynamics"],
  ]],
] as const satisfies readonly (readonly [string, readonly (readonly [keyof typeof XTB_ACTION_TOOLTIPS, string])[]])[];

const XTB_SETTING_TOOLTIPS = {
  method: "Choose the xTB Hamiltonian. GFN2 is the default balanced method; GFNFF is faster for large systems.",
  optLevel: "Controls geometry optimization convergence. Loose is faster; tight and verytight are more conservative.",
  solvation: "Select the implicit solvation model used when a solvent is selected.",
  solvent: "Select the solvent name passed to the chosen implicit solvation model.",
  charge: "Total molecular charge passed with --chrg.",
  uhf: "Number of unpaired electrons passed with --uhf.",
  threads: "CPU threads for xTB parallel execution. Zero lets xTB choose the default.",
  accuracy: "xTB --acc quality/speed setting. Lower values are stricter and usually slower.",
  electronicTemperature: "Electronic temperature in Kelvin for fractional occupation handling.",
  properties: "Choose electronic property outputs such as dipoles, WBO, populations, orbitals, ESP, and Fukui data.",
  mdTemperature: "MD thermostat temperature in Kelvin.",
  mdTime: "Total MD simulation time in picoseconds.",
  mdStep: "MD integration step in femtoseconds.",
  mdSnapshots: "Number of molecular geometries sampled from the trajectory.",
  saveRunFiles: "Persist xTB inputs, logs, structures, properties, and restart files for reproducibility.",
  timeout: "Maximum wall-clock time allowed for the xTB calculation.",
} satisfies Record<string, string>;

const XTB_PROPERTY_TOOLTIPS = {
  dipole: "Write dipole information into the result summary.",
  wbo: "Write Wiberg bond orders for bond inspection.",
  population: "Write Mulliken population/charge output.",
  molden: "Write Molden orbital output for external viewers.",
  alpha: "Calculate molecular polarizability output.",
  fod: "Calculate fractional occupation density artifacts.",
  esp: "Write electrostatic potential related output.",
  fukui: "Write Fukui reactivity output during property jobs.",
} satisfies Record<string, string>;

const XTB_SETTINGS_CATEGORIES: Array<{ key: XtbSettingsCategory; label: string; tooltip: string }> = [
  { key: "core", label: "Core", tooltip: "Method, optimization level, charge, spin, threads, accuracy, and electronic temperature." },
  { key: "solvation", label: "Solvation", tooltip: "Implicit solvent model and solvent name." },
  { key: "properties", label: "Properties", tooltip: "Dipole, WBO, population, Molden, alpha, FOD, ESP, and Fukui outputs." },
  { key: "dynamics", label: "Dynamics", tooltip: "MD and metadynamics temperature, time, step, and snapshot settings." },
  { key: "output", label: "Output", tooltip: "Run file persistence and timeout." },
];

function XtbSettingsCategoryBar() {
  return (
    <TabsList className="w-full" aria-label="Calculation settings categories">
      {XTB_SETTINGS_CATEGORIES.map((item) => (
        <TabsTrigger key={item.key} value={item.key} title={item.tooltip}>{item.label}</TabsTrigger>
      ))}
    </TabsList>
  );
}

// The conformer and xTB cards were the same card written twice: a collapsible
// header with a status, a settings summary, a grid of runs and an inline
// settings body. They now share one.
function InspectorEngineCard({
  scope,
  className,
  title,
  status,
  open,
  onToggle,
  summary,
  summaryTooltip,
  summaryModified,
  onReset,
  notice,
  footer,
  children,
}: {
  className: string;
  title: string;
  status: ReactNode;
  open: boolean;
  onToggle: () => void;
  summary: string;
  summaryTooltip?: string;
  summaryModified?: boolean;
  onReset?: () => void;
  notice?: ReactNode;
  scope?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <CollapsibleSection
      title={title}
      detail={status}
      open={open}
      onOpenChange={onToggle}
      className={`structure-inspector-section ${className}`}
    >
        {/* Each tool row already carries its own settings line, so the card only
            keeps this one when it has something the rows do not say. */}
        {summary ? (
          <div
            className="structure-inspector-xtb-summary"
            data-modified={summaryModified || undefined}
            data-xtb-tooltip={summaryTooltip}
          >
            <span>{summary}</span>
            {onReset ? (
              <ShortcutTooltip label="Restore the default settings.">
                <Button type="button" variant="outline" size="xs" onClick={onReset}>
                  Reset
                </Button>
              </ShortcutTooltip>
            ) : null}
          </div>
        ) : null}
        {scope ? (
          <div className="structure-brief-notes">
            <span>{scope}</span>
          </div>
        ) : null}
        {notice}
        {children}
        {/* What the run is scoped to belongs under the rows it constrains, said
            once and quietly - as a banner above them it shouted over the tools. */}
        {footer ? <div className="structure-inspector-tool-footer">{footer}</div> : null}
    </CollapsibleSection>
  );
}

// Every block used to be a card of its own, so a protein with a calculation
// stacked a dozen of them and nothing sat at a predictable height. They are
// sections of one list now: same header, same disclosure, same count badge, and
// an order that does not change when a neighbour is absent.
function InspectorSection({
  className,
  title,
  detail,
  defaultOpen = true,
  children,
}: {
  className?: string;
  title: string;
  detail?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <CollapsibleSection
      title={title}
      detail={detail}
      defaultOpen={defaultOpen}
      className={`structure-inspector-section ${className ?? ""}`.trim()}
    >
        {children}
    </CollapsibleSection>
  );
}

type EngineTool = {
  name: string;
  installed: boolean;
  hint: string;
  install?: () => void;
};

// Keep setup actions next to availability, without exposing backend paths or commands.
function EngineToolNotice({ tools, onCheck }: { tools: EngineTool[]; onCheck: () => void }) {
  const missing = tools.filter((tool) => !tool.installed);
  if (missing.length === 0) return null;
  return <div className="grid gap-1">
    {missing.map((tool, index) => <div key={tool.name} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1 pl-2 text-sm">
      <span>{tool.name}: <span className="text-(--color-text-secondary)">not installed</span></span>
      <div className="flex items-center gap-1.5">
        {index === 0 ? <Button type="button" variant="ghost" size="xs" onClick={onCheck}>Check</Button> : null}
        {tool.install ? <Button type="button" variant="secondary" size="xs" onClick={tool.install}>Install</Button> : null}
      </div>
    </div>)}
  </div>;
}

function XtbInlineSettings({
  settings,
  xtbStatus,
  actions,
}: {
  settings: XtbSettings;
  xtbStatus: ShellViewState["xtbStatus"];
  actions: ShellActions;
}) {
  const update = <K extends keyof XtbSettings>(key: K, value: XtbSettings[K]) => actions.setXtbSettings({ ...settings, [key]: value });
  const updateProperty = <K extends keyof XtbSettings["properties"]>(key: K, value: boolean) => actions.setXtbSettings({
    ...settings,
    properties: { ...settings.properties, [key]: value },
  });
  return (
    <Tabs defaultValue="core" className="gap-4">
      {!xtbStatus?.installed ? <div className="flex items-center justify-between gap-3 text-sm">
        <span>{xtbStatus ? "Not installed" : "Not checked"}</span>
        <div className="flex gap-2">
          {xtbStatus ? <Button type="button" variant="secondary" size="xs" onClick={() => void actions.installXtb()}>Install</Button> : null}
          <Button type="button" variant="ghost" size="xs" onClick={() => void actions.checkXtbStatus()}>Check</Button>
        </div>
      </div> : null}
      <XtbSettingsCategoryBar />
      <TabsContent value="core">
        <FieldGroup className="gap-4">
          <InlineXtbSetting label="Method" tooltip={XTB_SETTING_TOOLTIPS.method} reset={() => update("method", defaultXtbSettings.method)} modified={settings.method !== defaultXtbSettings.method}>
            <InlineSegmentedControl
              value={settings.method}
              options={["gfn2", "gfn1", "gfn0", "gfnff"]}
              labels={XTB_METHOD_LABELS}
              ariaLabel="Calculation method"
              onChange={(method) => update("method", method as XtbSettings["method"])}
            />
          </InlineXtbSetting>
            <InlineXtbSetting label="Convergence" tooltip={XTB_SETTING_TOOLTIPS.optLevel} reset={() => update("optLevel", defaultXtbSettings.optLevel)} modified={settings.optLevel !== defaultXtbSettings.optLevel}>
              <InlineSegmentedControl
                value={settings.optLevel}
                options={["loose", "normal", "tight", "verytight"]}
                labels={XTB_OPT_LEVEL_LABELS}
                ariaLabel="Optimization convergence"
                onChange={(optLevel) => update("optLevel", optLevel as XtbSettings["optLevel"])}
              />
            </InlineXtbSetting>
          <InlineXtbSetting label="Charge" tooltip={XTB_SETTING_TOOLTIPS.charge} reset={() => update("charge", defaultXtbSettings.charge)} modified={settings.charge !== defaultXtbSettings.charge}>
            <RangeControl value={settings.charge} min={-8} max={8} step={1} onChange={(charge) => update("charge", charge)} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Unpaired electrons" tooltip={XTB_SETTING_TOOLTIPS.uhf} reset={() => update("uhf", defaultXtbSettings.uhf)} modified={settings.uhf !== defaultXtbSettings.uhf}>
            <RangeControl value={settings.uhf} min={0} max={12} step={1} onChange={(uhf) => update("uhf", uhf)} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Threads" tooltip={XTB_SETTING_TOOLTIPS.threads} reset={() => update("threads", defaultXtbSettings.threads)} modified={settings.threads !== defaultXtbSettings.threads}>
            <RangeControl value={settings.threads} min={0} max={32} step={1} onChange={(threads) => update("threads", threads)} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Accuracy" tooltip={XTB_SETTING_TOOLTIPS.accuracy} reset={() => update("accuracy", defaultXtbSettings.accuracy)} modified={settings.accuracy !== defaultXtbSettings.accuracy}>
            <NumberXtbControl label="Accuracy" value={settings.accuracy} min={0.05} max={10} step={0.05} onChange={(accuracy) => update("accuracy", accuracy)} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Electronic temp" tooltip={XTB_SETTING_TOOLTIPS.electronicTemperature} reset={() => update("electronicTemperature", defaultXtbSettings.electronicTemperature)} modified={settings.electronicTemperature !== defaultXtbSettings.electronicTemperature}>
            <RangeControl value={settings.electronicTemperature} min={50} max={5000} step={50} suffix="K" onChange={(electronicTemperature) => update("electronicTemperature", electronicTemperature)} />
          </InlineXtbSetting>
        </FieldGroup>
      </TabsContent>
      <TabsContent value="solvation">
        <FieldGroup className="gap-4">
          <InlineXtbSetting label="Model" tooltip={XTB_SETTING_TOOLTIPS.solvation} reset={() => update("solvationModel", defaultXtbSettings.solvationModel)} modified={settings.solvationModel !== defaultXtbSettings.solvationModel}>
            <InlineSegmentedControl
              value={settings.solvationModel}
              options={["none", "alpb", "gbsa", "cosmo", "cpcmx"]}
              labels={XTB_SOLVATION_LABELS}
              ariaLabel="Solvation model"
              onChange={(solvationModel) => update("solvationModel", solvationModel as XtbSettings["solvationModel"])}
            />
          </InlineXtbSetting>
          <InlineXtbSetting label="Solvent" tooltip={XTB_SETTING_TOOLTIPS.solvent} reset={() => update("solvent", defaultXtbSettings.solvent)} modified={settings.solvent !== defaultXtbSettings.solvent}>
            <SelectControl value={settings.solvent} options={XTB_SOLVENT_OPTIONS} labels={XTB_SOLVENT_LABELS} onChange={(solvent) => update("solvent", solvent)} />
          </InlineXtbSetting>
        </FieldGroup>
      </TabsContent>
      <TabsContent value="properties">
        <FieldGroup className="gap-4">
        <div className="grid grid-cols-2 gap-4" aria-label="xTB property outputs" data-xtb-tooltip={XTB_SETTING_TOOLTIPS.properties}>
          <XtbToggle label="Dipole" tooltip={XTB_PROPERTY_TOOLTIPS.dipole} checked={settings.properties.dipole} onChange={(value) => updateProperty("dipole", value)} />
          <XtbToggle label="WBO" tooltip={XTB_PROPERTY_TOOLTIPS.wbo} checked={settings.properties.wbo} onChange={(value) => updateProperty("wbo", value)} />
          <XtbToggle label="Mulliken" tooltip={XTB_PROPERTY_TOOLTIPS.population} checked={settings.properties.population} onChange={(value) => updateProperty("population", value)} />
          <XtbToggle label="Molden" tooltip={XTB_PROPERTY_TOOLTIPS.molden} checked={settings.properties.molden} onChange={(value) => updateProperty("molden", value)} />
          <XtbToggle label="Alpha" tooltip={XTB_PROPERTY_TOOLTIPS.alpha} checked={settings.properties.alpha} onChange={(value) => updateProperty("alpha", value)} />
          <XtbToggle label="FOD" tooltip={XTB_PROPERTY_TOOLTIPS.fod} checked={settings.properties.fod} onChange={(value) => updateProperty("fod", value)} />
          <XtbToggle label="ESP" tooltip={XTB_PROPERTY_TOOLTIPS.esp} checked={settings.properties.esp} onChange={(value) => updateProperty("esp", value)} />
          <XtbToggle label="Fukui" tooltip={XTB_PROPERTY_TOOLTIPS.fukui} checked={settings.properties.fukui} onChange={(value) => updateProperty("fukui", value)} />
        </div>
        </FieldGroup>
      </TabsContent>
      <TabsContent value="dynamics">
        <FieldGroup className="gap-4">
          <InlineXtbSetting label="Temperature" tooltip={XTB_SETTING_TOOLTIPS.mdTemperature} reset={() => update("mdTemperature", defaultXtbSettings.mdTemperature)} modified={settings.mdTemperature !== defaultXtbSettings.mdTemperature}>
            <RangeControl value={settings.mdTemperature} min={50} max={2000} step={10} suffix="K" onChange={(mdTemperature) => update("mdTemperature", mdTemperature)} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Duration" tooltip={XTB_SETTING_TOOLTIPS.mdTime} reset={() => update("mdTimePs", defaultXtbSettings.mdTimePs)} modified={settings.mdTimePs !== defaultXtbSettings.mdTimePs}>
            <NumberXtbControl label="Duration" value={settings.mdTimePs} min={0.05} max={100} step={0.05} onChange={(mdTimePs) => update("mdTimePs", mdTimePs)} suffix="ps" />
          </InlineXtbSetting>
          <InlineXtbSetting label="Time step" tooltip={XTB_SETTING_TOOLTIPS.mdStep} reset={() => update("mdStepFs", defaultXtbSettings.mdStepFs)} modified={settings.mdStepFs !== defaultXtbSettings.mdStepFs}>
            <NumberXtbControl label="Time step" value={settings.mdStepFs} min={0.1} max={10} step={0.1} onChange={(mdStepFs) => update("mdStepFs", mdStepFs)} suffix="fs" />
          </InlineXtbSetting>
          <InlineXtbSetting label="Snapshots" tooltip={XTB_SETTING_TOOLTIPS.mdSnapshots} reset={() => update("mdSnapshots", defaultXtbSettings.mdSnapshots)} modified={settings.mdSnapshots !== defaultXtbSettings.mdSnapshots}>
            <RangeControl value={settings.mdSnapshots} min={1} max={1000} step={1} onChange={(mdSnapshots) => update("mdSnapshots", mdSnapshots)} />
          </InlineXtbSetting>
        </FieldGroup>
      </TabsContent>
      <TabsContent value="output">
        <FieldGroup className="gap-4">
          <InlineXtbSetting label="Keep run files" tooltip={XTB_SETTING_TOOLTIPS.saveRunFiles} reset={() => update("saveRunFiles", defaultXtbSettings.saveRunFiles)} modified={settings.saveRunFiles !== defaultXtbSettings.saveRunFiles}>
            <Switch aria-label="Save xTB run files" checked={settings.saveRunFiles} onCheckedChange={(saveRunFiles) => update("saveRunFiles", saveRunFiles)} />
          </InlineXtbSetting>
          <InlineXtbSetting label="Timeout" tooltip={XTB_SETTING_TOOLTIPS.timeout} reset={() => update("timeoutSeconds", defaultXtbSettings.timeoutSeconds)} modified={settings.timeoutSeconds !== defaultXtbSettings.timeoutSeconds}>
            <RangeControl value={settings.timeoutSeconds} min={30} max={1200} step={30} suffix="s" onChange={(timeoutSeconds) => update("timeoutSeconds", timeoutSeconds)} />
          </InlineXtbSetting>
        </FieldGroup>
      </TabsContent>
    </Tabs>
  );
}

function XtbToggle({ label, tooltip, checked, onChange }: { label: string; tooltip: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <Field orientation="horizontal" title={tooltip}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
    </Field>
  );
}

function NumberXtbControl({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="structure-inspector-number-control">
      <ScrubNumberField
        aria-label={label}
        className="w-full"
        value={value}
        min={min}
        max={max}
        step={step}
        onValueChange={onChange}
      />
      {suffix ? <span>{suffix}</span> : null}
    </div>
  );
}

type XtbTextArtifactInfo = {
  title: string;
  kind: string;
  summary: string;
  purpose: string;
  use: string;
  format: string;
  notes: string[];
  runName: string | null;
};

function xtbArtifactInfoForTextDocument(document: TextFileDocument): XtbTextArtifactInfo | null {
  return xtbArtifactInfoForPath(document.path, document.extension, document.content);
}

function xtbArtifactInfoForPath(path: string, extension: string, content = ""): XtbTextArtifactInfo | null {
  const runName = xtbRunNameForPath(path);
  const name = fileName(path);
  const lowerName = name.toLowerCase();
  const normalizedExtension = extension.toLowerCase();
  const base = XTB_TEXT_ARTIFACTS[lowerName] ?? xtbArtifactInfoByPattern(lowerName, normalizedExtension);
  if (!base && !runName) return null;
  const notes = [...(base?.notes ?? [])];
  if (lowerName === "xtb.log" && /Fukui functions:/u.test(content)) {
    notes.push("This log contains the Fukui table. xTB prints f(+), f(-), and f(0) here rather than writing a separate Fukui file.");
  }
  return {
    title: base?.title ?? "xTB run artifact",
    kind: base?.kind ?? "xTB artifact",
    summary: base?.summary ?? "File generated inside an xTB run directory.",
    purpose: base?.purpose ?? "Preserves intermediate or output data from the local xTB calculation.",
    use: base?.use ?? "Retains reproducibility data from the local xTB calculation.",
    format: base?.format ?? artifactFormatLabel(normalizedExtension, name),
    notes,
    runName,
  };
}

function xtbArtifactInfoByPattern(name: string, extension: string) {
  if (name.startsWith('input-with-h.')) return XTB_PATTERN_ARTIFACTS.inputWithHydrogens;
  if (name.startsWith('input.')) return XTB_PATTERN_ARTIFACTS.input;
  if (/^secondary-.*-with-h\./u.test(name)) return XTB_PATTERN_ARTIFACTS.secondaryInput;
  if (/^xtbopt\.(pdb|xyz|sdf|mol)$/u.test(name)) return XTB_PATTERN_ARTIFACTS.optimizedStructure;
  if (["cub", "cube"].includes(extension)) return XTB_PATTERN_ARTIFACTS.cube;
  if (name.endsWith(".trj") || name.endsWith(".arc")) return XTB_PATTERN_ARTIFACTS.trajectory;
  if (name === "g98.out" || name.endsWith(".g98.out")) return XTB_PATTERN_ARTIFACTS.frequencyOutput;
  if (name === "molden.input" || name.endsWith(".molden")) return XTB_PATTERN_ARTIFACTS.molden;
  return null;
}

function XtbArtifactPreview({ document, artifact }: { document: TextFileDocument; artifact: XtbTextArtifactInfo }) {
  const rows = xtbArtifactPreviewRows(document, artifact);
  if (rows.length === 0) return null;
  return (
    <div className="structure-inspector-xtb-artifact-preview">
      <strong>Preview</strong>
      {rows.map((row) => (
        <div key={`${row.label}-${row.value}`} className="structure-brief-row">
          <span>{row.label}</span>
          <strong title={row.value}>{row.value}</strong>
        </div>
      ))}
    </div>
  );
}

function xtbArtifactPreviewRows(document: TextFileDocument, artifact: XtbTextArtifactInfo): BriefRow[] {
  const name = fileName(document.path).toLowerCase();
  const content = readBrowserDevVirtualTextDocument(document.path) ?? document.content;
  if (name === "charges") {
    return numericPreviewRows(content, "charge");
  }
  if (name === "wbo") {
    return content.trim().split(/\r?\n/u).slice(0, 4).map((line, index) => {
      const [from, to, order] = line.trim().split(/\s+/u);
      return { label: `Bond ${index + 1}`, value: from && to && order ? `${from}-${to}: ${order}` : line.trim() };
    }).filter((row) => row.value);
  }
  if (name === "xtb.log" && /Fukui functions:/u.test(content)) {
    return fukuiPreviewRows(content);
  }
  if (name === "xtbout.json") {
    return xtboutPreviewRows(content);
  }
  if (artifact.kind === "Log" || artifact.kind === "Report" || artifact.kind === "Input") {
    return content.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).slice(0, 3).map((line, index) => ({
      label: `Line ${index + 1}`,
      value: truncateInline(line, 120),
    }));
  }
  return [];
}

function numericPreviewRows(text: string, label: string): BriefRow[] {
  return text.trim().split(/\r?\n/u).slice(0, 6).map((line, index) => ({
    label: `Atom ${index + 1}`,
    value: `${label} ${line.trim()}`,
  })).filter((row) => row.value.trim() !== label);
}

function fukuiPreviewRows(text: string): BriefRow[] {
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => line.includes("Fukui functions:"));
  if (start < 0) return [];
  return lines.slice(start + 3, start + 9).map((line) => line.trim()).filter((line) => /^\d+/u.test(line)).map((line) => {
    const match = line.match(/^(\d+)\s*([A-Za-z]{1,3})\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/u);
    return {
      label: match ? `${match[1]}${match[2]}` : "Fukui",
      value: match ? `f+ ${match[3]}, f- ${match[4]}, f0 ${match[5]}` : line,
    };
  });
}

function xtboutPreviewRows(text: string): BriefRow[] {
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    return [
      { label: "Energy", value: formatMaybeNumber(data["total energy"], " Eh") },
      { label: "HL gap", value: formatMaybeNumber(data["HOMO-LUMO gap / eV"], " eV") },
      { label: "Charges", value: Array.isArray(data["partial charges"]) ? `${data["partial charges"].length} atoms` : "Not present" },
    ];
  } catch (_) {
    return [];
  }
}

function xtbRunNameForPath(path: string) {
  const match = path.replace(/\\/g, "/").match(/\/(xtb_(?:run|optimize|properties|hessian|ip_ea|fukui|md|metadyn)_\d+)(?:\/|$)/u);
  if (match) return match[1];
  if (path.includes("/burette-xtb-jobs/")) return "temporary xTB run";
  return null;
}

function artifactFormatLabel(extension: string, name: string) {
  if (extension) return extension.toUpperCase();
  if (name.startsWith(".")) return "marker file";
  return "plain text";
}

function fileName(path: string) {
  return path.split(/[\\/]/u).filter(Boolean).pop() ?? path;
}

function truncateInline(text: string, limit: number) {
  return text.length <= limit ? text : `${text.slice(0, limit)}...`;
}

const XTB_TEXT_ARTIFACTS: Record<string, Omit<XtbTextArtifactInfo, "runName">> = {
  ".xtboptok": {
    title: "Optimization success marker",
    kind: "Marker",
    summary: "xTB marker created when geometry optimization finished successfully.",
    purpose: "Lets xTB and Burette distinguish a completed optimization from a partial run.",
    use: "Marker for completed geometry relaxation; useful when auditing run completeness.",
    format: "empty marker file",
    notes: ["Presence is the signal; file content is usually empty."],
  },
  charges: {
    title: "Partial charges",
    kind: "Table",
    summary: "Atomic partial charges from the xTB calculation.",
    purpose: "Shows charge distribution atom-by-atom in the same atom order as the xTB input/topology.",
    use: "Use for charge inspection, electrostatics, Fukui/IP/EA context, and result tables.",
    format: "one numeric charge per atom",
    notes: [],
  },
  wbo: {
    title: "Wiberg bond orders",
    kind: "Table",
    summary: "Bond order estimates for atom pairs.",
    purpose: "Helps inspect bonding, connectivity, and bond-strength changes after xTB jobs.",
    use: "Use alongside the structure/topology to explain which bonds xTB considers strong or weak.",
    format: "atom index, atom index, WBO value",
    notes: ["Atom indices follow xTB input order."],
  },
  "xtb-prep.log": {
    title: "Input preparation log",
    kind: "Log",
    summary: "Records how Burette prepared the input before xTB.",
    purpose: "Explains whether hydrogens were added and which tool/path was used.",
    use: "Check this first when optimized geometry looks odd because missing hydrogens or conversion can change results.",
    format: "plain text log",
    notes: ["Generated by Burette, not by xTB itself."],
  },
  "xtb-report.md": {
    title: "Burette xTB report",
    kind: "Report",
    summary: "Human-readable summary of one xTB job.",
    purpose: "Collects operation, status, command, artifacts, JSON summary, and log tail in one place.",
    use: "Use as the compact audit trail for operation, command, outputs, and log tail.",
    format: "Markdown",
    notes: ["Safe to share as a compact run report when paths are acceptable."],
  },
  "xtb.log": {
    title: "xTB run log",
    kind: "Log",
    summary: "Full xTB stdout/stderr log for the calculation.",
    purpose: "Contains convergence, warnings, command details, and text-only property sections.",
    use: "Use to debug failed jobs or inspect values not exported to JSON, including Fukui functions.",
    format: "plain text log",
    notes: ["For Fukui jobs, the f(+), f(-), and f(0) table is printed here."],
  },
  "xtbopt.log": {
    title: "Optimization trajectory",
    kind: "Trajectory",
    summary: "XYZ-like trajectory frames written during xTB geometry optimization.",
    purpose: "Shows how the structure moved from the starting geometry to the optimized pose.",
    use: "Use as trajectory frames to inspect coordinate relaxation step-by-step.",
    format: "XYZ trajectory text",
    notes: ["The .log extension is misleading here; xTB writes repeated XYZ frames into this file."],
  },
  "xtbout.json": {
    title: "Machine-readable xTB summary",
    kind: "JSON",
    summary: "Structured xTB output used by Burette result cards.",
    purpose: "Stores energy, gap, dipole, partial charges, orbital data, method, version, and command metadata.",
    use: "Use for tables, comparisons, and automated parsing instead of scraping xtb.log.",
    format: "JSON",
    notes: ["Fukui functions are not present in current xTB JSON output; they must be parsed from xtb.log."],
  },
  "xtb.json": {
    title: "Machine-readable xTB summary",
    kind: "JSON",
    summary: "Structured xTB output used by result cards.",
    purpose: "Stores calculation summary values in JSON form.",
    use: "Use for automated parsing and report generation.",
    format: "JSON",
    notes: [],
  },
  xtbrestart: {
    title: "xTB restart data",
    kind: "Restart",
    summary: "Restart/state data written by xTB.",
    purpose: "Allows xTB internals to reuse state or continue related calculations.",
    use: "Keep for reproducibility; usually not useful to inspect manually.",
    format: "xTB restart text/binary-like data",
    notes: ["Do not edit unless you are intentionally debugging xTB restart behavior."],
  },
  "xtbtopo.mol": {
    title: "xTB topology",
    kind: "Structure",
    summary: "MOL topology inferred or written during the xTB run.",
    purpose: "Preserves atom/bond connectivity used for interpreting results.",
    use: "Use as the connectivity reference for charges and WBO.",
    format: "MOL",
    notes: ["Useful companion for charges and WBO tables."],
  },
  "md.inp": {
    title: "xTB dynamics input",
    kind: "Input",
    summary: "Control file for MD or metadynamics parameters.",
    purpose: "Stores temperature, time, step size, and related dynamics settings passed to xTB.",
    use: "Use to verify what dynamics settings were actually run.",
    format: "xTB input/control text",
    notes: ["Generated from the xTB Settings panel."],
  },
  "xcontrol.inp": {
    title: "xTB control input",
    kind: "Input",
    summary: "Extra xTB control file for specialized property jobs.",
    purpose: "Carries options that cannot be represented as simple command-line flags.",
    use: "Use to audit cube/grid or other advanced property setup.",
    format: "xTB input/control text",
    notes: [],
  },
};

const XTB_PATTERN_ARTIFACTS: Record<string, Omit<XtbTextArtifactInfo, "runName">> = {
  input: {
    title: "Copied xTB input",
    kind: "Input",
    summary: "Input structure copied into the run directory.",
    purpose: "Freezes the exact coordinates passed into this xTB run.",
    use: "Use as the coordinate reference for reproducing energy or property calculations with the same xTB setup.",
    format: "structure file",
    notes: ["This can differ from the original file when the run used a selected fragment or inline input."],
  },
  inputWithHydrogens: {
    title: "Prepared input with hydrogens",
    kind: "Input",
    summary: "Structure after Burette/Open Babel hydrogen preparation.",
    purpose: "xTB generally needs chemically complete hydrogens for stable local calculations.",
    use: "Use to verify chemical completeness if geometry or charge distribution looks unexpected.",
    format: "structure file",
    notes: ["This is the file usually passed to xTB after preparation."],
  },
  secondaryInput: {
    title: "Prepared secondary input",
    kind: "Input",
    summary: "Second structure prepared for workflows that need two inputs.",
    purpose: "Used for paired or docking-like xTB operations.",
    use: "Use to verify the paired structure in two-input workflows.",
    format: "structure file",
    notes: [],
  },
  optimizedStructure: {
    title: "Optimized structure",
    kind: "Structure",
    summary: "Geometry produced by xTB optimization.",
    purpose: "Stores the post-optimization coordinates.",
    use: "Use as the post-relaxation geometry for energy/property interpretation or downstream calculations.",
    format: "structure file",
    notes: ["This is the main output of Optimize workflows."],
  },
  cube: {
    title: "Volumetric grid",
    kind: "Cube",
    summary: "Cube/grid output such as density, ESP, FOD, or orbital fields.",
    purpose: "Stores a scalar field on a 3D grid for surface visualization.",
    use: "Use for isosurfaces or volume maps of density, ESP, FOD, or orbital fields.",
    format: "Cube",
    notes: [],
  },
  trajectory: {
    title: "Trajectory frames",
    kind: "Trajectory",
    summary: "Frames generated by MD or metadynamics.",
    purpose: "Stores time-series coordinates from dynamics.",
    use: "Use to inspect conformational motion and representative frames.",
    format: "trajectory",
    notes: ["Frame count depends on MD/metadyn settings."],
  },
  frequencyOutput: {
    title: "Frequency output",
    kind: "Frequencies",
    summary: "Frequency/Hessian output in Gaussian-style text form.",
    purpose: "Stores vibrational analysis data for frequency inspection.",
    use: "Use for checking normal modes or passing data to tools that understand Gaussian-like output.",
    format: "Gaussian-style output",
    notes: [],
  },
  molden: {
    title: "Molden output",
    kind: "Orbitals",
    summary: "Molden-compatible orbital or vibration data.",
    purpose: "Exports xTB results for external visualization tools.",
    use: "Use with Molden-compatible orbital or vibration analysis.",
    format: "Molden",
    notes: [],
  },
};

function latestXtbJobForDocument(document: ViewerDocument, jobs: ShellViewState["xtbJobs"]) {
  const documentPaths = [document.path, document.sourcePath].filter((path): path is string => Boolean(path));
  return jobs.find((job) => {
    // The label is set when the job is queued; everything else only exists once
    // it finishes. Testing it behind `result &&` meant a running job could never
    // match its own document, so the panel stayed silent until the run ended.
    if (job.inputLabel === document.title) return true;
    const result = job.result;
    return Boolean(result) && (
      documentPaths.includes(result!.primaryOpenPath ?? "")
      || result!.command.some((part) => documentPaths.includes(part))
      || result!.artifacts.some((artifact) => documentPaths.includes(artifact.path))
    );
  }) ?? null;
}

function XtbResultsPanel({ document, job, actions }: { document: ViewerDocument; job: ShellViewState["xtbJobs"][number]; actions: ShellActions }) {
  const result = job.result;
  if (!result) return null;
  const summary = result.summary && typeof result.summary === "object" ? result.summary as Record<string, unknown> : {};
  const allCharges = numericArray(summary["partial charges"] ?? summary.buretteCharges);
  const charges = allCharges.slice(0, 12);
  const wbo = wboRows(summary.buretteWbo).slice(0, 12);
  const fukui = fukuiRows(summary.buretteFukui);
  const fukuiPreview = fukui.slice(0, 12);
  const artifactGroups = groupXtbArtifacts(result.artifacts);
  const chargesArtifact = xtbChargesArtifact(result.artifacts);
  const runName = xtbRunNameForPath(result.workDir) ?? fileName(result.workDir);
  const commandSummary = xtbCommandSummary(result.command);
  const openedInMs = Number.isFinite(result.elapsedMs) ? `${Math.max(0.1, result.elapsedMs / 1000).toFixed(1)} s` : "n/a";
  // Both renderers took the same action with the same payload; only the button
  // label differed.
  const colorCharges = () => {
    actions.runStructureViewerAction(document, {
      type: "color_xtb_charges",
      label: "Color xTB charges",
      charges: allCharges,
      chargeFilePath: chargesArtifact?.path,
    });
  };
  const colorFukuiInMolstar = (mode: "fplus" | "fminus" | "fzero") => {
    actions.runStructureViewerAction(document, {
      type: "color_xtb_fukui",
      label: `Highlight xTB ${fukuiModeLabel(mode)}`,
      mode,
      values: fukui.map((row) => row[mode]),
    });
  };
  const showResultsMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void showNativeContextMenu(xtbResultMenuItems(result, actions), { x: event.clientX, y: event.clientY });
  };
  const showArtifactMenu = (event: MouseEvent<HTMLButtonElement>, artifact: XtbArtifact) => {
    event.preventDefault();
    event.stopPropagation();
    void showNativeContextMenu(xtbArtifactMenuItems(artifact, actions), { x: event.clientX, y: event.clientY });
  };
  return (
    <InspectorSection className="structure-inspector-xtb-results" title="Results" detail={operationTitle(result.operation)}>
      <div className="structure-inspector-xtb-result-header" onContextMenu={showResultsMenu}>
        <div>
          <h3>{job.title}</h3>
        </div>
        <span className="structure-inspector-xtb-status" data-status={job.status}>{job.status}</span>
      </div>
      <p className="structure-inspector-xtb-result-context">{commandSummary} · Scope: {job.inputLabel} · Run: {runName}</p>
      <div className="structure-inspector-xtb-metrics" aria-label="xTB run summary">
        <XtbMetric label="Energy" value={formatMaybeNumber(summary["total energy"], " Eh")} />
        <XtbMetric label="HL gap" value={formatMaybeNumber(summary["HOMO-LUMO gap / eV"], " eV")} />
        <XtbMetric label="Dipole" value={formatDipole(summary["dipole / a.u."])} />
        <XtbMetric label="Files" value={String(result.artifacts.length)} />
        <XtbMetric label={<><Stopwatch size={12} aria-hidden="true" /> Elapsed</>} value={openedInMs} />
        <XtbMetric label="Exit code" value={result.exitCode === null || result.exitCode === undefined ? "n/a" : String(result.exitCode)} />
      </div>
      {charges.length > 0 ? (
        <XtbResultTable
          title="Charges"
          note="Partial atomic charges from xTB output."
          columns={["Atom", "Charge"]}
          rows={charges.map((charge, index) => [`#${index + 1}`, charge.toFixed(4)])}
          action={document.renderer === "molstar" ? (
            <button type="button" className="structure-inspector-xtb-table-action" onClick={colorCharges}>
              Color in Mol*
            </button>
          ) : document.renderer === "xyzrender-external" && chargesArtifact ? (
            <button type="button" className="structure-inspector-xtb-table-action" onClick={colorCharges}>
              Color in xyzr
            </button>
          ) : null}
        />
      ) : null}
      {wbo.length > 0 ? (
        <XtbResultTable
          title="WBO"
          note="Wiberg bond orders for the strongest reported bonds."
          columns={["Bond", "Order"]}
          rows={wbo.map((row) => [`${row.from}-${row.to}`, row.order.toFixed(3)])}
        />
      ) : null}
      {fukuiPreview.length > 0 ? (
        <XtbResultTable
          title="Fukui"
          note="Condensed Fukui functions from xTB log."
          columns={["Atom", "f+", "f-", "f0"]}
          rows={fukuiPreview.map((row) => [`#${row.atom}${row.element}`, row.fplus.toFixed(3), row.fminus.toFixed(3), row.fzero.toFixed(3)])}
          action={document.renderer === "molstar" ? (
            <div className="structure-inspector-xtb-table-actions">
              <button type="button" className="structure-inspector-xtb-table-action" onClick={() => colorFukuiInMolstar("fplus")}>
                f+ in Mol*
              </button>
              <button type="button" className="structure-inspector-xtb-table-action" onClick={() => colorFukuiInMolstar("fminus")}>
                f- in Mol*
              </button>
              <button type="button" className="structure-inspector-xtb-table-action" onClick={() => colorFukuiInMolstar("fzero")}>
                f0 in Mol*
              </button>
            </div>
          ) : null}
        />
      ) : null}
      <div className="structure-inspector-xtb-file-groups" aria-label="xTB output files">
        {artifactGroups.map((group) => (
          <div className="structure-inspector-xtb-file-group" key={group.title}>
            <strong>{group.title}</strong>
            <div>
              {group.artifacts.map((artifact) => (
                <ShortcutTooltip key={artifact.path} label={xtbArtifactButtonTitle(artifact)}>
                  <button
                    type="button"
                    className="dock-action structure-inspector-xtb-file-button"
                    onClick={() => void openXtbArtifact(artifact, actions)}
                    onContextMenu={(event) => showArtifactMenu(event, artifact)}
                  >
                    {artifact.title}
                  </button>
                </ShortcutTooltip>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="dock-action-row structure-inspector-xtb-result-actions">
        {result.primaryOpenPath ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => void actions.openPaths([result.primaryOpenPath!])}>
            Open result
          </Button>
        ) : null}
        <Button type="button" variant="secondary" size="sm" onClick={() => void actions.revealPath(result.workDir, "xTB run folder")}>
          Open run folder
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => void actions.openTextPaths([result.logPath])}>
          Log
        </Button>
      </div>
    </InspectorSection>
  );
}

function XtbMetric({ label, value }: { label: ReactNode; value: string }) {
  return (
    <div className="structure-inspector-xtb-metric">
      <span>{label}</span>
      <strong title={value}>{value}</strong>
    </div>
  );
}

function XtbResultTable({
  title,
  note,
  columns,
  rows,
  action,
}: {
  title: string;
  note: string;
  columns: string[];
  rows: string[][];
  action?: ReactNode;
}) {
  return (
    <div className="structure-inspector-xtb-table">
      <div className="structure-inspector-xtb-table-title">
        <div>
          <strong>{title}</strong>
          <span>{note}</span>
        </div>
        {action}
      </div>
      <table>
        <thead>
          <tr>
            {columns.map((column) => <th key={column}>{column}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${title}-${index}`}>
              {row.map((cell, cellIndex) => <td key={`${title}-${index}-${cellIndex}`}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function groupXtbArtifacts(artifacts: XtbArtifact[]) {
  const groups: Array<{ title: string; artifacts: XtbArtifact[] }> = [
    { title: "Structures", artifacts: [] },
    { title: "Trajectories", artifacts: [] },
    { title: "Properties", artifacts: [] },
    { title: "Logs", artifacts: [] },
    { title: "Restart", artifacts: [] },
    { title: "Other", artifacts: [] },
  ];
  const byTitle = new Map(groups.map((group) => [group.title, group]));
  for (const artifact of artifacts) {
    byTitle.get(xtbArtifactGroupTitle(artifact))!.artifacts.push(artifact);
  }
  return groups.filter((group) => group.artifacts.length > 0);
}

function xtbArtifactGroupTitle(artifact: XtbArtifact) {
  const name = artifact.title.toLowerCase();
  const kind = artifact.kind.toLowerCase();
  if (kind === "structure" || ["input.pdb", "input-with-h.pdb", "xtbopt.pdb", "xtbopt.xyz", "xtbtopo.mol"].includes(name)) return "Structures";
  if (kind === "trajectory" || name.endsWith(".trj") || name.endsWith(".arc") || name === "xtbopt.log") return "Trajectories";
  if (["charges", "wbo", "xtbout.json"].includes(name) || kind === "cube") return "Properties";
  if (name.endsWith(".log") || name.endsWith(".out") || name.endsWith(".md")) return "Logs";
  if (name.includes("restart") || name.startsWith(".xtb")) return "Restart";
  return "Other";
}

function xtbChargesArtifact(artifacts: XtbArtifact[]) {
  return artifacts.find((artifact) => artifact.title.toLowerCase() === "charges" || basename(artifact.path).toLowerCase() === "charges") ?? null;
}

function openXtbArtifact(artifact: XtbArtifact, actions: ShellActions) {
  if (artifact.kind === "structure" || artifact.kind === "cube" || artifact.kind === "trajectory") {
    return actions.openPaths([artifact.path]);
  }
  return actions.openTextPaths([artifact.path]);
}

function xtbArtifactButtonTitle(artifact: XtbArtifact) {
  const info = xtbArtifactInfoForPath(artifact.path, artifact.extension);
  return info ? `${info.title}: ${info.summary}` : artifact.path;
}

// Keyed by the exact flags xtb_solvation_flag emits in the backend. The previous
// list guessed "--cpcm", so a CPCM-X run was reported back as gas phase.
const XTB_SOLVATION_FLAG_LABELS: Record<string, string> = {
  "--alpb": "ALPB",
  "--gbsa": "GBSA",
  "--cosmo": "COSMO",
  "--cpcmx": "CPCM-X",
};

function operationTitle(operation: XtbRunResult["operation"]) {
  switch (operation) {
    case "optimize":
      return "Geometry optimization";
    case "properties":
      return "Single-point properties";
    case "optimized-hessian":
      return "Optimized Hessian";
    case "vipea":
      return "IP/EA workflow";
    case "vfukui":
      return "Fukui workflow";
    case "md":
      return "Molecular dynamics";
    case "metadyn":
      return "Metadynamics";
    default:
      return "xTB run";
  }
}

function xtbCommandSummary(command: string[]) {
  const joined = command.join(" ");
  const method = command.find((part) => /^--?gfn\d$/iu.test(part))?.replace(/^--/u, "").toUpperCase() ?? "xTB";
  const optIndex = command.indexOf("--opt");
  const opt = optIndex >= 0 ? `opt ${command[optIndex + 1] ?? "normal"}` : null;
  const chargeIndex = command.indexOf("--chrg");
  const charge = chargeIndex >= 0 ? `charge ${command[chargeIndex + 1] ?? "0"}` : null;
  const uhfIndex = command.indexOf("--uhf");
  const uhf = uhfIndex >= 0 ? `UHF ${command[uhfIndex + 1] ?? "0"}` : null;
  const solventFlag = command.find((part) => XTB_SOLVATION_FLAG_LABELS[part.toLowerCase()]);
  const solventIndex = solventFlag ? command.indexOf(solventFlag) : -1;
  const solvent = solventFlag
    ? `${XTB_SOLVATION_FLAG_LABELS[solventFlag.toLowerCase()]} ${command[solventIndex + 1] ?? ""}`.trim()
    : "gas phase";
  return [method, opt, charge, uhf, solvent].filter(Boolean).join(" · ") || truncateInline(joined, 80);
}

function xtbArtifactMenuItems(artifact: XtbArtifact, actions: ShellActions): MenuItemSpec[] {
  return [
    { kind: "label", id: "artifact-open", text: "Open" },
    {
      kind: "item",
      id: "open-artifact-file",
      text: "As file",
      tooltip: artifact.title,
      action: () => void actions.openPaths([artifact.path]),
    },
    {
      kind: "item",
      id: "open-artifact-text",
      text: "As text",
      tooltip: artifact.title,
      action: () => void actions.openTextPaths([artifact.path]),
    },
    { kind: "separator" },
    {
      kind: "item",
      id: "copy-artifact-path",
      text: "Copy path", icon: "Link",
      tooltip: artifact.path,
      action: () => void actions.copyPath(artifact.path, "xTB artifact"),
    },
    {
      kind: "item",
      id: "reveal-artifact",
      text: "Reveal file",
      tooltip: artifact.title,
      action: () => void actions.revealPath(artifact.path, "xTB artifact"),
    },
  ];
}

// Each entry used to print its filename on a second line, which widened the
// menu to fit a path and buried the three verbs. The filename is the tooltip.
function xtbResultMenuItems(result: XtbRunResult, actions: ShellActions): MenuItemSpec[] {
  return [
    { kind: "label", id: "result-open", text: "Open" },
    {
      kind: "item",
      id: "open-primary-result",
      text: "Result as file",
      tooltip: result.primaryOpenPath?.split(/[\\/]/u).pop() ?? "No primary result",
      disabled: !result.primaryOpenPath,
      action: result.primaryOpenPath ? () => void actions.openPaths([result.primaryOpenPath!]) : undefined,
    },
    {
      kind: "item",
      id: "open-report",
      text: "Report",
      tooltip: result.reportPath.split(/[\\/]/u).pop() ?? "xtb-report.md",
      action: () => void actions.openTextPaths([result.reportPath]),
    },
    {
      kind: "item",
      id: "open-log",
      text: "Log",
      tooltip: result.logPath.split(/[\\/]/u).pop() ?? "xtb.log",
      action: () => void actions.openTextPaths([result.logPath]),
    },
    { kind: "separator" },
    {
      kind: "item",
      id: "copy-workdir",
      text: "Copy work dir",
      tooltip: result.workDir,
      action: () => void actions.copyPath(result.workDir, "xTB work dir"),
    },
  ];
}

function numericArray(value: unknown) {
  return Array.isArray(value) ? value.map(Number).filter(Number.isFinite) : [];
}

function wboRows(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((row) => {
    const source = row && typeof row === "object" ? row as Record<string, unknown> : {};
    return { from: Number(source.from), to: Number(source.to), order: Number(source.order) };
  }).filter((row) => Number.isFinite(row.from) && Number.isFinite(row.to) && Number.isFinite(row.order));
}

function fukuiRows(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((row) => {
    const source = row && typeof row === "object" ? row as Record<string, unknown> : {};
    return {
      atom: Number(source.atom),
      element: String(source.element ?? ""),
      fplus: Number(source.fplus),
      fminus: Number(source.fminus),
      fzero: Number(source.fzero),
    };
  }).filter((row) => Number.isInteger(row.atom) && row.atom > 0 && Number.isFinite(row.fplus) && Number.isFinite(row.fminus) && Number.isFinite(row.fzero));
}

function fukuiModeLabel(mode: "fplus" | "fminus" | "fzero") {
  if (mode === "fminus") return "f(-)";
  if (mode === "fzero") return "f(0)";
  return "f(+)";
}

function formatMaybeNumber(value: unknown, suffix: string) {
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toFixed(6)}${suffix}` : "n/a";
}

function formatDipole(value: unknown) {
  const rows = numericArray(value);
  return rows.length >= 3 ? rows.slice(0, 3).map((number) => number.toFixed(3)).join(", ") : "n/a";
}

const CONFORMER_SAMPLING_LABELS: Record<string, string> = {
  auto: "Auto", normal: "Normal", quick: "Quick", squick: "Super quick", mquick: "Micro quick",
};
const CONFORMER_SOLVENT_LABELS: Record<string, string> = {
  none: "Gas phase", water: "Water", methanol: "Methanol",
  acetonitrile: "Acetonitrile", dmso: "DMSO", chloroform: "Chloroform",
};

// Small mutually exclusive sets read far better as one switch than as a dropdown
// you have to open to see the alternatives - the same trade the viewport menus make.
function InlineSegmentedControl({
  value,
  options,
  labels,
  ariaLabel,
  onChange,
}: {
  value: string;
  options: readonly string[];
  labels: Record<string, string>;
  ariaLabel: string;
  onChange: (value: string) => void;
}) {
  return (
    <SegmentedControl
      value={value}
      aria-label={ariaLabel}
      className="w-full"
      onValueChange={onChange}
    >
      {options.map((option) => (
        <SegmentedControlItem key={option} value={option} className="min-w-0 flex-1 truncate">
          {labels[option] ?? option}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

function InlineSettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <FieldSet>
      <FieldLegend variant="label">{title}</FieldLegend>
      <FieldGroup className="gap-4">{children}</FieldGroup>
    </FieldSet>
  );
}

function InlineXtbSetting({
  label,
  tooltip,
  reset,
  modified,
  children,
}: {
  label: string;
  tooltip?: string;
  reset?: () => void;
  modified?: boolean;
  children: ReactNode;
}) {
  return (
    <Field orientation="horizontal" className="structure-inspector-xtb-setting-row" aria-label={label} title={tooltip}>
      <FieldTitle>{label}</FieldTitle>
      <div className="structure-inspector-xtb-setting-control">
        {reset ? (
          <ShortcutTooltip label={`Restore the default ${label} parameter.`}>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="settings-reset-button"
              aria-hidden={!modified}
              tabIndex={modified ? 0 : -1}
              data-hidden={!modified || undefined}
              onClick={reset}
            >
              Reset
            </Button>
          </ShortcutTooltip>
        ) : null}
        {children}
      </div>
    </Field>
  );
}

function countFromSummaryValue(value: string | null, unit: string) {
  if (!value || value === "None detected") return null;
  const match = value.match(new RegExp(`(\\d[\\d,]*)\\s+${unit}\\b`, "u"));
  return match?.[1] ?? null;
}

// How many atoms a scoped run would actually touch. A ligand pick carries its
// own count; a composition row (a chain, all polymers, all ligands) states it in
// its value text. Used to keep the pre-click size gate honest for large
// selections, not just for the whole structure.
function selectedScopeAtomCount(
  selectedEntity: SelectedStructureRow | null,
  viewerLigandSelection: ShellViewState["viewerLigandSelection"],
): number | null {
  if (viewerLigandSelection?.atoms) return viewerLigandSelection.atoms;
  if (selectedEntity) {
    const atoms = countFromSummaryValue(selectedEntity.row.value, "atoms");
    if (atoms) return Number(atoms.replace(/,/gu, ""));
  }
  return null;
}

function valueForLabel(rows: StructureSummaryRow[], label: string) {
  return rows.find((row) => row.label === label)?.value ?? null;
}

function visibleComponentRows(rows: StructureSummaryRow[]) {
  const visibleRows = rows.filter((row) => row.value !== "None detected" || row.action);
  return visibleRows.length > 0 ? visibleRows : rows;
}

type SelectedStructureRow = {
  row: StructureSummaryRow;
  action: StructureViewerAction;
  key: string;
  group: string;
};

function selectedStructureRow(
  document: ViewerDocument,
  summary: StructureCompositionSummary | null,
  activeActionKey: string | null,
): SelectedStructureRow | null {
  if (!summary || !activeActionKey) return null;
  const groups: Array<[string, StructureSummaryRow[]]> = [
    ["Component", summary.componentRows],
    ["Maestro entry", summary.maestroRows ?? []],
    ["Chain", summary.polymerRows],
    ["Ligand", summary.ligandRows],
    ["Water / ion", summary.solventRows],
  ];
  for (const [group, rows] of groups) {
    for (const row of rows) {
      if (!row.action) continue;
      const key = selectionActionKey(document, row.action);
      if (key && key === activeActionKey) return { row, action: row.action, key, group };
    }
  }
  return null;
}

function StructureBriefRow({ label, value }: BriefRow) {
  return (
    <div className="structure-brief-row">
      <span>{label}</span>
      <strong title={value}>{value}</strong>
    </div>
  );
}

function plural(count: number, noun: string) {
  return count === 1 ? noun : `${noun}s`;
}

// Arrow keys walk the rows of a list — and of the composition tree, where the
// walk crosses group boundaries because the buttons are collected from the
// container rather than from any one group.
function structureRowsKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  const button = target?.closest<HTMLButtonElement>("button.structure-brief-action-row, button.structure-brief-chip-button");
  if (!button || !event.currentTarget.contains(button)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button.structure-brief-action-row, button.structure-brief-chip-button"))
    .filter((candidate) => !candidate.disabled);
  const index = buttons.indexOf(button);
  if (index < 0) return;
  const nextIndex = event.key === "ArrowDown"
    ? Math.min(buttons.length - 1, index + 1)
    : Math.max(0, index - 1);
  if (nextIndex === index) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[nextIndex].focus();
  buttons[nextIndex].click();
}

// The scene tree marks every row with a dot in the colour the object is drawn
// in, so the panel does the same: a chain reads as the same thing in both
// places without matching names by eye.
type CompositionTone = "polymer" | "ligand" | "ion" | "water" | "entry";

function compositionToneFor(label: string): CompositionTone {
  if (label === "Polymers" || label.startsWith("Chain")) return "polymer";
  if (label === "Ligands") return "ligand";
  if (label === "Ions") return "ion";
  if (label === "Water") return "water";
  return "entry";
}

type CompositionGroup = {
  key: string;
  row: StructureSummaryRow;
  tone: CompositionTone;
  children: StructureSummaryRow[];
};

// Every component row ends in "N atoms", which is the one figure that puts the
// groups on a common scale - a bar of those shares says what the structure is
// mostly made of before a single row is read.
function compositionAtomCount(value: string) {
  const match = value.match(/(\d[\d,]*)\s+atoms/u);
  if (!match) return 0;
  const parsed = Number.parseInt(match[1].replace(/,/g, ""), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compositionShares(groups: CompositionGroup[]) {
  const shares = groups
    .map((group) => ({ tone: group.tone, label: group.row.label, atoms: compositionAtomCount(group.row.value) }))
    .filter((share) => share.atoms > 0);
  const total = shares.reduce((sum, share) => sum + share.atoms, 0);
  // Entries have no tone of their own, so a bar made only of them is a grey strip.
  if (total === 0 || shares.length < 2 || shares.every((share) => share.tone === "entry")) return [];
  return shares.map((share) => ({ ...share, percent: (share.atoms / total) * 100 }));
}

// The parser spells a group out in full - "2 chains / 748 residues / 5552
// atoms" - which is more than a tree row can hold and gets cut mid-word. The
// row keeps the one figure that names the group and hands the rest to the
// tooltip.
const COMPOSITION_VALUE_WORDS: Array<[RegExp, string]> = [
  [/\bresidues\b/u, "res"],
  [/\bmolecules\b/u, "mol"],
  [/\binstances\b/u, "inst"],
];

function compositionShortValue(label: string, value: string) {
  const segments = value.split(" / ");
  const preferred = label.startsWith("Chain")
    ? segments.find((segment) => segment.includes("residues")) ?? segments[0]
    : segments[0];
  return COMPOSITION_VALUE_WORDS.reduce((text, [pattern, short]) => text.replace(pattern, short), preferred ?? value);
}

function compositionMatchesQuery(group: CompositionGroup, needle: string) {
  if (!needle) return { row: true, children: group.children };
  const inRow = `${group.row.label} ${group.row.value}`.toLowerCase().includes(needle);
  const children = group.children.filter((child) => `${child.label} ${child.value}`.toLowerCase().includes(needle));
  return { row: inRow || children.length > 0, children: inRow && children.length === 0 ? group.children : children };
}

// The parser reports each group twice: once as a summary line and once as the
// members behind it, and the panel used to render those as separate cards. They
// are one hierarchy, so they are shown as one.
function compositionGroups(summary: StructureCompositionSummary): CompositionGroup[] {
  const groups = visibleComponentRows(summary.componentRows).map((row) => ({
    key: `component:${row.label}`,
    row,
    tone: compositionToneFor(row.label),
    children: row.label === "Polymers" ? summary.polymerRows
      : row.label === "Ligands" ? summary.ligandRows
      : row.label === "Ions" ? summary.solventRows
      : [],
  }));
  const maestroRows = summary.maestroRows ?? [];
  if (maestroRows.length === 0) return groups;
  return [...groups, {
    key: "maestro",
    row: { label: "Maestro entries", value: `${maestroRows.length} CT ${plural(maestroRows.length, "block")}` },
    tone: "entry" as CompositionTone,
    children: maestroRows,
  }];
}

// A handful of chains or ligands is what people open a structure to look at, so
// those groups start open; a hundred of them would just be the old wall of rows.
const COMPOSITION_AUTO_EXPAND_LIMIT = 8;

function defaultExpandedCompositionGroups(groups: CompositionGroup[]) {
  return new Set(groups
    .filter((group) => group.children.length > 0 && group.children.length <= COMPOSITION_AUTO_EXPAND_LIMIT)
    .map((group) => group.key));
}

function StructureCompositionCard({
  summary,
  pending,
  error,
  document,
  actions,
  activeActionKey,
  setActiveActionKey,
}: {
  summary: StructureCompositionSummary | null;
  pending: boolean;
  error: string | null;
  document: ViewerDocument;
  actions: ShellActions;
  activeActionKey: string | null;
  setActiveActionKey: (key: string | null) => void;
}) {
  const sourceGroups = useMemo(() => summary ? compositionGroups(summary) : [], [summary]);
  const [sceneRows, setSceneRows] = useState<Map<string, CompositionSceneState>>(new Map());
  const groups = useMemo(() => sourceGroups.flatMap(group => {
    const row = compositionRowFromScene(group.row, sceneRows.get(structureActionRowKey(group.row, 0)));
    if (!row) return [];
    const children = group.children.flatMap(child => {
      const current = compositionRowFromScene(child, sceneRows.get(structureActionRowKey(child, 0)));
      return current ? [current] : [];
    });
    return [{ ...group, row, children }];
  }), [sourceGroups, sceneRows]);
  const [expanded, setExpanded] = useState<Set<string>>(() => defaultExpandedCompositionGroups(sourceGroups));
  useEffect(() => {
    setExpanded(defaultExpandedCompositionGroups(sourceGroups));
  }, [sourceGroups]);
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const [query, setQuery] = useState("");
  // Group rows retain their requested state; scoped rows also receive updates
  // from their real scene cells, including changes made in the viewer's tree.
  const [hiddenRows, setHiddenRows] = useState<Set<string>>(new Set());
  const [rowColors, setRowColors] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    setQuery("");
    setHiddenRows(new Set());
    setRowColors(new Map());
    setSceneRows(new Map());
  }, [document.id]);
  useEffect(() => {
    const keys = new Map<string, string>();
    // Keep removed rows registered so Undo can restore them from a later snapshot.
    for (const group of sourceGroups) {
      for (const row of [group.row, ...group.children]) {
        const action = compositionSceneAction(row, "hide");
        if (action && "query" in action && action.query) keys.set(action.query, structureActionRowKey(row, 0));
      }
    }
    const requestVisibility = () => {
      activeViewerIframeForDocument(document.id)?.contentWindow?.postMessage({
        source: "burette-agent-host", body: { type: "compositionVisibilityRequest", queries: [...keys.keys()].slice(0, 128) },
      }, "*");
    };
    const receive = (event: MessageEvent) => {
      if (!isKnownViewerMessageSource(event.source, document.id)) return;
      const body = event.data?.body;
      if (body?.type === "ready") requestVisibility();
      if (body?.type !== "compositionVisibilityChanged" || !Array.isArray(body.rows)) return;
      if (summary?.sceneRequestId && (!Array.isArray(body.hierarchyRequestIds) || body.hierarchyRequestIds.length > 16 || !body.hierarchyRequestIds.includes(summary.sceneRequestId))) return;
      setSceneRows(current => {
        const next = new Map(current);
        for (const row of body.rows.slice(0, 128)) {
          const key = keys.get(row?.query);
          if (key && typeof row.present === "boolean") next.set(key, { present: row.present, counts: row.counts });
        }
        return next;
      });
      setRowColors(current => {
        const next = new Map(current);
        for (const row of body.rows.slice(0, 128)) {
          const key = keys.get(row?.query);
          if (!key) continue;
          if (typeof row.color === "string" && /^#[0-9a-f]{6}$/i.test(row.color)) next.set(key, row.color);
          else next.delete(key);
        }
        return next;
      });
      setHiddenRows((current) => {
        const next = new Set(current);
        for (const row of body.rows.slice(0, 128)) {
          const key = keys.get(row?.query);
          if (!key || typeof row.hidden !== "boolean") continue;
          if (row.hidden) next.add(key);
          else next.delete(key);
        }
        return next;
      });
    };
    window.addEventListener("message", receive);
    requestVisibility();
    return () => window.removeEventListener("message", receive);
  }, [document.id, sourceGroups, summary?.sceneRequestId]);
  const markHidden = (row: StructureSummaryRow, hide: boolean) => {
    setHiddenRows((current) => {
      const next = new Set(current);
      const key = structureActionRowKey(row, 0);
      if (hide) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  const shares = useMemo(() => compositionShares(groups), [groups]);
  const needle = query.trim().toLowerCase();
  const visibleGroups = useMemo(() => groups
    .map((group) => ({ group, match: compositionMatchesQuery(group, needle) }))
    .filter((entry) => entry.match.row), [groups, needle]);

  return (
    <InspectorSection title="Composition" detail={groups.length ? `${groups.length} ${plural(groups.length, "group")}` : undefined}>
      {summary ? (<>
        {shares.length > 0 ? (
          <div className="structure-inspector-composition-bar" role="img" aria-label={shares.map((share) => `${share.label} ${Math.round(share.percent)}%`).join(", ")}>
            {shares.map((share) => (
              <i key={share.label} data-tone={share.tone} style={{ width: `${share.percent}%` }} title={`${share.label} · ${share.atoms.toLocaleString()} atoms`} />
            ))}
          </div>
        ) : null}
        {groups.length > 2 ? (
          <Input
            variant="compact"
            type="search"
            name="component-search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder="Find chain, ligand, residue…"
            aria-label="Find a component"
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        ) : null}
        {visibleGroups.length === 0 ? (
          <div className="dock-empty">{query ? `Nothing matches “${query}”.` : "No components in this scene."}</div>
        ) : (
        <div className="structure-brief-rows structure-inspector-tree" data-flat={visibleGroups.every(({ group }) => group.children.length === 0) || undefined} onKeyDown={structureRowsKeyDown}>
          {visibleGroups.map(({ group, match }) => {
            const open = needle ? true : expanded.has(group.key);
            return (
              <div className="structure-inspector-tree-group" key={group.key}>
                <StructureActionRow
                  row={group.row}
                  tone={group.tone}
                  color={rowColors.get(structureActionRowKey(group.row, 0))}
                  hidden={hiddenRows.has(structureActionRowKey(group.row, 0))}
                  onHiddenChange={(hidden) => markHidden(group.row, hidden)}
                  document={document}
                  actions={actions}
                  activeActionKey={activeActionKey}
                  setActiveActionKey={setActiveActionKey}
                  compact={false}
                  leading={group.children.length > 0 ? (
                    <ShortcutTooltip label={open ? "Collapse" : "Expand"}>
                      <button
                        type="button"
                        className="structure-inspector-tree-toggle"
                        aria-expanded={open}
                        aria-label={`${open ? "Collapse" : "Expand"} ${group.row.label}`}
                        onClick={() => toggle(group.key)}
                      >
                        <TreeDisclosureIcon />
                      </button>
                    </ShortcutTooltip>
                  ) : <span className="structure-inspector-tree-spacer" aria-hidden="true" />}
                />
                {open && match.children.length > 0 ? (
                  <div className="structure-inspector-tree-children">
                    {match.children.map((child, index) => (
                      <StructureActionRow
                        key={structureActionRowKey(child, index)}
                        row={child}
                        tone={group.tone}
                        color={rowColors.get(structureActionRowKey(child, 0))}
                        hidden={hiddenRows.has(structureActionRowKey(child, 0))}
                        onHiddenChange={(hidden) => markHidden(child, hidden)}
                        document={document}
                        actions={actions}
                        activeActionKey={activeActionKey}
                        setActiveActionKey={setActiveActionKey}
                        compact
                        leading={<span className="structure-inspector-tree-spacer" aria-hidden="true" />}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        )}
      </>) : pending ? (
        <div className="structure-inspector-loading" aria-live="polite" aria-busy="true">
          <span className="sr-only">Reading structure text</span>
          <Skeleton className="structure-inspector-loading-row" style={{ width: "88%" }} />
          <Skeleton className="structure-inspector-loading-row" style={{ width: "64%" }} />
          <Skeleton className="structure-inspector-loading-row" style={{ width: "76%" }} />
          <Skeleton className="structure-inspector-loading-row" style={{ width: "52%" }} />
        </div>
      ) : (
        <Alert className="structure-inspector-engine-notice">
          <AlertDescription>{`This file could not be parsed for composition: ${error}. The coordinates still open in the viewer.`}</AlertDescription>
        </Alert>
      )}
    </InspectorSection>
  );
}

// The scene tree's twisty is this chevron at 11px inside a 16px box; matching
// both keeps the two lists indented to the same rhythm.
function TreeDisclosureIcon() {
  return <AppChevronRight size={11} aria-hidden="true" />;
}

function structureActionRowKey(row: StructureSummaryRow, index: number) {
  const actionKey = row.action ? `${row.action.type}:${"index" in row.action ? row.action.index : ""}` : "";
  return `${row.label}:${actionKey}:${index}`;
}

function StructureActionRow({
  row,
  tone,
  hidden,
  color,
  onHiddenChange,
  document,
  actions,
  activeActionKey,
  setActiveActionKey,
  compact,
  leading,
}: {
  row: StructureSummaryRow;
  tone?: CompositionTone;
  hidden?: boolean;
  color?: string;
  onHiddenChange?: (hidden: boolean) => void;
  document: ViewerDocument;
  actions: ShellActions;
  activeActionKey: string | null;
  setActiveActionKey: (key: string | null) => void;
  compact: boolean;
  leading?: ReactNode;
}) {
  // A tree row reads left to right - what it is, how big it is - and ends in the
  // colour it wears in the viewer, so the dot lines up with the row actions
  // rather than pushing the text off centre.
  // The viewer's scene tree lists the same objects, so a row here is built from
  // the same parts in the same order - colour bar, name, figure - and differs
  // only in what the panel knows that the tree does not.
  const content = () => tone ? (
    <span className="structure-inspector-row-content" data-tree="true">
      <span className="structure-inspector-row-bar" data-tone={tone} style={color ? { backgroundColor: color } : undefined} aria-hidden="true" />
      <span className="structure-inspector-row-label">{row.label}</span>
      <em title={row.value}>{compositionShortValue(row.label, row.value)}</em>
    </span>
  ) : (
    <span className="structure-inspector-row-content">
      <span className="structure-inspector-row-label">{row.label}</span>
      <strong title={row.value}>{row.value}</strong>
    </span>
  );
  if (!row.action) {
    // A group heading with no action of its own still has to line up with the
    // rows around it, so it keeps the entry layout instead of falling back to a
    // plain row.
    if (leading) {
      return (
        <div className="structure-brief-action-entry" data-leading="true">
          {leading}
          <div className="structure-brief-action-summary" title={`${row.label}: ${row.value}`}>
            {content()}
          </div>
        </div>
      );
    }
    return compact ? (
      <span title={`${row.label}: ${row.value}`}>
        <strong>{row.label}</strong>
        {row.value}
      </span>
    ) : (
      <StructureBriefRow label={row.label} value={row.value} />
    );
  }

  const primaryAction = row.action;
  const secondaryAction = row.secondaryAction;
  const primaryActionKey = selectionActionKey(document, primaryAction);
  const selected = primaryActionKey !== null && primaryActionKey === activeActionKey;
  const runAction = (action: StructureViewerAction) => {
    const key = selectionActionKey(document, action);
    if (key && key === activeActionKey) {
      actions.runStructureViewerAction(document, { type: "clear_selection", label: "Clear selection" });
      setActiveActionKey(null);
      return;
    }
    actions.runStructureViewerAction(document, action);
    if (key) setActiveActionKey(key);
    if (!("query" in action) || !action.query) {
      if (action.type === "hide_components" || action.type === "hide_waters" || action.type === "remove_components") onHiddenChange?.(true);
      if (action.type === "show_components" || action.type === "show_waters") onHiddenChange?.(false);
    }
  };
  const hideAction = compositionSceneAction(row, "hide");
  const showAction = compositionSceneAction(row, "show");
  const removeAction = compositionSceneAction(row, "remove");
  const showContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.detail === 0 ? event.currentTarget.getBoundingClientRect() : null;
    const point = rect ? { x: rect.left + rect.width / 2, y: rect.bottom } : { x: event.clientX, y: event.clientY };
    if (hideAction?.type === "hide_components" && hideAction.query && hideAction.kind) {
      actions.runStructureViewerAction(document, {
        type: "open_components_menu", label: row.label, componentLabel: row.label,
        query: hideAction.query, kind: hideAction.kind,
        x: point.x, y: point.y, notify: false,
      });
      return;
    }
    void showNativeContextMenu(contextMenuItems({
      row,
      document,
      primaryAction,
      secondaryAction,
      selected,
      hidden: hidden === true,
      color,
      runAction,
      clearSelection: () => {
        actions.runStructureViewerAction(document, { type: "clear_selection", label: "Clear selection" });
        setActiveActionKey(null);
      },
    }), point);
  };

  if (secondaryAction) {
    return (
      <div className="structure-brief-action-entry" data-actions="pair" data-leading={leading ? "true" : undefined} data-selected={selected || undefined} onContextMenu={showContextMenu}>
        {leading}
        <div
          className={compact ? "structure-brief-chip-summary" : "structure-brief-action-summary"}
          title={`${row.label}: ${row.value}`}
        >
          {content()}
        </div>
        <StructureMiniAction action={primaryAction} run={runAction} />
        <StructureMiniAction action={secondaryAction} run={runAction} />
      </div>
    );
  }

  return (
    <div className="structure-brief-action-entry" data-leading={leading ? "true" : undefined} data-selected={selected || undefined} data-hidden={hidden ? "true" : undefined} onContextMenu={showContextMenu}>
      {leading}
      <ShortcutTooltip label={primaryAction.label}>
        <button
          type="button"
          className={compact ? "structure-brief-chip-button" : "structure-brief-action-row"}
          onClick={() => runAction(primaryAction)}
          aria-pressed={selected}
        >
          {content()}
        </button>
      </ShortcutTooltip>
      {hideAction && showAction && removeAction ? (
        // Remove sits ahead of the eye because that is the order the scene tree
        // puts them in; a row that reads the same in both places has to reach
        // the same control at the same spot.
        <span className="structure-inspector-row-actions">
          {color ? (
            <ShortcutTooltip label={`Colour ${row.label}`}>
              <button type="button" className="structure-inspector-row-dot" style={{ backgroundColor: color }} aria-label={`Colour ${row.label}`} onClick={showContextMenu} />
            </ShortcutTooltip>
          ) : null}
          <ShortcutTooltip label={`Remove ${row.label.toLowerCase()}`}>
            <Button
              type="button"
              variant="ghost"
              size="icon-2xs"
              className="structure-inspector-row-action"
              aria-label={`Remove ${row.label.toLowerCase()}`}
              onClick={() => runAction(removeAction)}
            >
              <TrashIcon />
            </Button>
          </ShortcutTooltip>
          <ShortcutTooltip label={`${hidden ? "Show" : "Hide"} ${row.label.toLowerCase()}`}>
            <Button
              type="button"
              variant="ghost"
              size="icon-2xs"
              className="structure-inspector-row-action"
              data-hidden={hidden ? "true" : undefined}
              aria-label={`${hidden ? "Show" : "Hide"} ${row.label.toLowerCase()}`}
              onClick={() => runAction(hidden ? showAction : hideAction)}
            >
              {hidden ? <EyeOffIcon /> : <EyeIcon />}
            </Button>
          </ShortcutTooltip>
        </span>
      ) : null}
    </div>
  );
}

function TrashIcon() {
  return <AppDelete size={13} aria-hidden="true" />;
}

function StructureDetailsSection({
  brief,
  compositionSummary,
  compositionPending,
  document,
  dockDrops,
  xtbArtifact,
  hostedMcpWidget,
  actions,
}: {
  brief: ReturnType<typeof structureBriefForDocument>;
  compositionSummary: StructureCompositionSummary | null;
  compositionPending: boolean;
  document: ViewerDocument;
  dockDrops: ShellViewState["dockDroppedStructures"];
  xtbArtifact: XtbTextArtifactInfo | null;
  hostedMcpWidget: boolean;
  actions: ShellActions;
}) {
  return (
    <InspectorSection className="structure-inspector-details" title="File" defaultOpen={false}>
      <div className="structure-inspector-details-body">
        {compositionSummary ? (
          <>
          <StructureSectionHeader title="Composition metrics" />
          <div className="structure-brief-rows">
            {compositionSummary.rows.map((row) => (
              <StructureBriefRow key={row.label} label={row.label} value={row.value} />
            ))}
          </div>
          </>
        ) : compositionPending ? <div role="status">Reading structure…</div> : null}

        <StructureSectionHeader title="File metadata" />
        <div className="structure-brief-rows">
          {brief.overviewRows.filter((row) => row.label !== "Renderer").map((row) => (
            <StructureBriefRow key={row.label} label={row.label} value={row.value} />
          ))}
        </div>

        {!hostedMcpWidget && (document.dockingRequest || document.mergedCollection) ? <>
          <StructureSectionHeader title="Inputs" />
          <div className="structure-brief-rows">
            {brief.usefulRows.map((row) => (
              <StructureBriefRow key={row.label} label={row.label} value={row.value} />
            ))}
          </div>
        </> : null}

        {!hostedMcpWidget ? <div className="structure-brief-actions">
          <Button type="button" variant="secondary" size="sm" onClick={() => void actions.showDocumentMetadata(document)}>
            Show metadata
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => void actions.revealDocument(document)}>
            Reveal file
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => void actions.copyDocumentPath(document)}>
            Copy path
          </Button>
        </div> : null}

        {xtbArtifact ? (
          <>
            <StructureSectionHeader title={xtbArtifact.title} detail={xtbArtifact.kind} />
            <div className="structure-brief-rows">
              <StructureBriefRow label="Purpose" value={xtbArtifact.purpose} />
              <StructureBriefRow label="Use" value={xtbArtifact.use} />
              <StructureBriefRow label="Run folder" value={xtbArtifact.runName ?? "Outside xTB run"} />
            </div>
          </>
        ) : null}

        <StructureDropSummary dockDrops={dockDrops} inline />
      </div>
    </InspectorSection>
  );
}

function selectionActionKey(document: ViewerDocument, action: StructureViewerAction) {
  if (action.type === "set_sdf_molecule") return JSON.stringify([document.id, action.type, action.index]);
  if (action.type === "set_structure_pose") return JSON.stringify([document.id, action.type, action.index]);
  if (action.type !== "select_residues" && action.type !== "focus_ligand") return null;
  return JSON.stringify([document.id, action.type, action.selector]);
}

// A component row offers what the viewer's own scene tree offers for the same
// object - select it, take it out of view, take it out of the scene - so the two
// places agree instead of the panel being a read-only echo of the tree.
function contextMenuItems({
  row,
  document,
  primaryAction,
  secondaryAction,
  selected,
  hidden,
  color,
  runAction,
  clearSelection,
}: {
  row: StructureSummaryRow;
  document: ViewerDocument;
  primaryAction: StructureViewerAction;
  secondaryAction?: StructureViewerAction;
  selected: boolean;
  hidden: boolean;
  color?: string;
  runAction: (action: StructureViewerAction) => void;
  clearSelection: () => void;
}): MenuItemSpec[] {
  const items: MenuItemSpec[] = [
    { kind: "label", id: "row-heading", text: row.label },
    {
      kind: "item",
      id: "primary-action",
      text: selected ? "Clear selection" : primaryAction.label,
      tooltip: `${row.label}: ${row.value}`,
      action: selected ? clearSelection : () => runAction(primaryAction),
    },
  ];
  if (secondaryAction) {
    items.push({
      kind: "item",
      id: "secondary-action",
      text: secondaryAction.label,
      tooltip: `${row.label}: ${row.value}`,
      action: () => runAction(secondaryAction),
    });
  }
  const hideAction = compositionSceneAction(row, "hide");
  const showAction = compositionSceneAction(row, "show");
  const removeAction = compositionSceneAction(row, "remove");
  if (hideAction && showAction && removeAction) {
    items.push(
      { kind: "separator" },
      { kind: "item", id: "toggle-component", text: hidden ? "Show" : "Hide", action: () => runAction(hidden ? showAction : hideAction) },
      ...compositionStyleMenu(row, runAction, color),
    );
  }
  items.push(
    { kind: "separator" },
    {
      kind: "item",
      id: "clear-selection",
      text: "Clear selection",
      disabled: !selected,
      action: clearSelection,
    },
    {
      kind: "item",
      id: "copy-label",
      text: "Copy label",
      tooltip: document.title,
      action: () => void navigator.clipboard?.writeText(`${row.label}: ${row.value}`),
    },
  );
  if (removeAction) items.push(
    { kind: "separator" },
    { kind: "item", id: "remove-component", text: "Remove", variant: "destructive", tooltip: `Take ${row.label} out of the scene`, action: () => runAction(removeAction) },
  );
  return items;
}

function miniActionLabel(label: string) {
  const [first] = label.split(/\s+/u);
  return first || label;
}

// Hiding and showing are the two actions the scene tree spends an icon on, so
// they read as icons here too; anything else keeps its word.
function StructureMiniAction({
  action,
  run,
}: {
  action: StructureViewerAction;
  run: (action: StructureViewerAction) => void;
}) {
  const hides = action.type === "hide_waters" || action.type === "hide_components";
  const shows = action.type === "show_waters" || action.type === "show_components";
  return (
    <ShortcutTooltip label={action.label}>
      <button
        type="button"
        className="structure-brief-mini-action"
        data-icon={hides || shows ? "visibility" : undefined}
        onClick={() => run(action)}
        aria-label={hides || shows ? action.label : undefined}
      >
        {hides ? <EyeIcon /> : shows ? <EyeOffIcon /> : miniActionLabel(action.label)}
      </button>
    </ShortcutTooltip>
  );
}

function EyeIcon() {
  return <AppEye size={13} aria-hidden="true" />;
}

function EyeOffIcon() {
  return <AppEyeOff size={13} aria-hidden="true" />;
}

// Inside the File section this is a plain group; on the empty panel there is no
// section to sit in, so it keeps a card of its own there.
function StructureDropSummary({ dockDrops, inline }: { dockDrops: ShellViewState["dockDroppedStructures"]; inline?: boolean }) {
  if (dockDrops.length === 0) return null;
  const rows = (
    <>
      <StructureSectionHeader title="Dropped inputs" detail={`${dockDrops.length} ${plural(dockDrops.length, "item")}`} />
      <div className="structure-brief-rows">
        {dockDrops.map((item) => (
          <StructureBriefRow key={item.id} label={item.title} value={item.detail} />
        ))}
      </div>
    </>
  );
  return inline ? rows : <section className="structure-brief-card">{rows}</section>;
}
