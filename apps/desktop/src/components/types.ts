import type { ViewerActionOptions } from "../lib/viewer-bridge";
import type { CrystalOpenRequest } from "../lib/extensions/open-crystal";
import type { ConformerJob, ConformerOperation, ConformerSettings, ConformerStatus, DerivedColumnJob, HoveredGridRow, DockingPoseMode, DockingSceneMode, FepSetupRequest, OpenDocumentsMode, RecentStructure, TextFileDocument, ViewerDocument, ViewerPreferences, ViewerReloadOptions, XtbJob, XtbOperation, XtbRunRequest, XtbSettings, XtbStatus, DatabaseJob } from "../types";
import type { DatabaseQueryDraft } from "../hooks/use-app-database";
import type { ResourceJob } from "../lib/extensions/resource-install-runner";
import type { InstalledResource } from "../lib/extensions/resource-bundle";
import type { DatabaseProvider } from "../lib/database";
import type { TextFileSaveOutcome } from "../lib/file-export";
import type { MoleculeTab } from "../stores/molecule-store";
import type { StructureDragPayload } from "../lib/structure-drag";
import type { StructureViewerAction as BaseStructureViewerAction } from "../lib/structure-composition";
import type { TextStructureSelection } from "../lib/text-structure-selection";
import type { DescriptorSourcePayload, GridDescriptorControls, GridDescriptorResultRow, GridDescriptorRunOptions } from "../lib/descriptors";
import type { DerivedColumnKind } from "../lib/derived-columns";
import type { UpdatePreferences, UpdateState } from "../update";
import type { SidebarProject } from "../lib/sidebar-projects";
import type { AppSettingsSectionId } from "../lib/settings-sections";
import type { DockArea, DockDropInput, DockDroppedStructure, DockTab, DockTabKind, DockToolKind } from "../lib/dock";
import type { StructureStory } from "../lib/structure-story";

export type { AppSettingsSectionId } from "../lib/settings-sections";

export type StructureViewerActionOptions = ViewerActionOptions & { signal?: AbortSignal };

export type AppPage = "viewer" | "settings";
export type StatusKind = "info" | "success" | "error";
export type StructureViewerAction =
  | BaseStructureViewerAction
  | {
      type: "color_xtb_charges";
      label: string;
      charges: number[];
      chargeFilePath?: string;
    }
  | {
      type: "color_xtb_fukui";
      label: string;
      mode: "fplus" | "fminus" | "fzero";
      values: number[];
    }
  | {
      type: "story_control";
      interactive?: boolean;
      label: string;
      operation: "next" | "previous" | "goto" | "play" | "pause";
      index?: number;
      key?: string;
      notify?: boolean;
    };

export type StatusNotice = {
  kind: StatusKind;
  message: string;
};

export type ViewerLigandSelection = {
  documentId: string;
  label: string;
  value: string;
  selector: Record<string, string | number | Array<string | number>>;
  atoms: number | null;
};

export type StructureOverlayMode = "single" | "all";

export type KetcherSketchTarget =
  | "grid"
  | "molstar"
  | "generate3d"
  | "generateEnsemble"
  | "optimizeGeometry"
  | "semiempiricalRm1"
  | "xyzrender"
  | "collection"
  | "xtb";

export type KetcherSketchRequest = {
  title: string;
  extension: "sdf" | "smi" | "csv" | "tsv";
  text: string;
  draftKet?: string;
  draftMolfile?: string;
  source3d?: KetcherSource3D;
  target: KetcherSketchTarget;
  collectionTargetPath?: string | null;
};

export type KetcherSource3D = {
  title: string;
  extension: string;
  text: string;
};

export type KetcherDraftRequest = {
  tabId: string;
  molfile: string;
  ket?: string;
};

export type KetcherImportRequest = {
  id: number;
  paths: string[];
  fragments?: Array<{
    title: string;
    text: string;
    source3d?: KetcherSource3D;
    source?: {
      kind: "grid-row";
      documentId: string;
      rowIndex: number;
      title: string;
      extension: string;
      sourceRow?: number;
      structureColumn?: string;
    };
  }>;
};

export type BuildInfo = {
  name: string;
  version: string;
  identifier: string;
  flavor: string | null;
  isDevBuild: boolean;
  isBrowserDev: boolean;
  isAgentShell: boolean;
  notes: string[];
  limitations: string[];
};

export type ChemicalEditorTarget = {
  id: string;
  name: string;
  bundleId: string | null;
  appPath: string;
  iconPath?: string | null;
  iconUrl?: string | null;
  rank: number;
  supportedExtensions: string[];
  matchReason: string;
};

export type FileOpenOptions = { shouldApply?: () => boolean; requireSuccess?: boolean; preferredPath?: string; preserveActiveTab?: boolean };

export type StructureRecordsOpenOptions = {
  shouldApply?: () => boolean;
  newDocument?: boolean;
  /** Host-only validation after preparation, immediately before the final adoption guard. */
  validateBeforeAdopt?: () => Promise<boolean>;
};

export type ShellActions = {
  chooseFiles: () => void | Promise<void>;
  openStructurePaths: (paths: string[], options?: { mode?: OpenDocumentsMode; rendererMode?: "molstar" | "grid2d" | "xyzrender-external"; gridViewMode?: "cards" | "table"; gridViewState?: string; shouldApply?: () => boolean }) => void | Promise<void>;
  openTextPaths: (paths: string[]) => void | Promise<void>;
  openPaths: (paths: string[], options?: FileOpenOptions) => void | Promise<void>;
  /** Prepared records are published only while shouldApply remains true; discarded results are released. */
  openStructureRecords: (records: StructureDragPayload["records"], directory?: string, options?: StructureRecordsOpenOptions) => Promise<ViewerDocument[]>;
  openStructureUrlInMolstar: (url: string) => void | Promise<void>;
  openRecentStructure: (structure: RecentStructure) => void | Promise<void>;
  openMostRecentStructure: () => void | Promise<void>;
  fetchPdbStructure: (pdbId: string) => void | Promise<void>;
  selectDocument: (id: string) => void;
  selectTab: (id: string) => void;
  openNewTab: () => void;
  canNavigateBack: boolean;
  canNavigateForward: boolean;
  navigateBack: () => void;
  navigateForward: () => void;
  undoWorkspaceAction: () => boolean;
  redoWorkspaceAction: () => boolean;
  focusSidebarSearch: () => void;
  openCommandPalette: () => void;
  openClipboard: () => void | Promise<void>;
  openNewWindow: (paths?: string[]) => void | Promise<void>;
  openSettings: () => void;
  openSettingsSection: (section: AppSettingsSectionId) => void;
  backToApp: () => void;
  openKetcher: () => void;
  openKetcherWithStructures: (paths: string[], fragments?: KetcherImportRequest["fragments"]) => void;
  openKetcherExportRaw: (request: {
    title: string;
    extension: string;
    text: string;
  }) => void;
  saveKetcherExportFile: (request: {
    title: string;
    extension: string;
    text: string;
    beforeWrite?: () => Promise<void>;
  }) => Promise<TextFileSaveOutcome>;
  openFepNetworkPreview: (request?: { title?: string; graphmlText?: string }) => void;
  applyKetcherToGridRow: (request: {
    documentId: string;
    rowIndex: number;
    title: string;
    extension: string;
    text: string;
    sourceRow?: number;
    structureColumn?: string;
  }) => void;
  openFepSetupWorkspace: (request: FepSetupRequest) => void;
  openKetcherSketch: (request: KetcherSketchRequest) => void | Promise<void>;
  openDescriptorSource: (source: DescriptorSourcePayload) => void;
  clearDescriptorSource: () => void;
  applyGridDescriptorControls: (documentId: string, controls: GridDescriptorControls) => void;
  applyGridDescriptorResults: (documentId: string, rows: GridDescriptorResultRow[]) => void;
  calculateGridDescriptors: (documentId: string, options?: GridDescriptorRunOptions) => void;
  addDerivedGridColumn: (documentId: string, kind: DerivedColumnKind) => void;
  clearDerivedColumnJobs: () => void;
  openCalculateProperties: (documentId: string) => void;
  deleteDuplicateGridRows: (documentId: string) => void;
  mergeEquivalentGridRows: (documentId: string) => void;
  openCorrelationMatrix: (documentId: string) => void;
  openCalculatedColumn: (documentId: string, seed?: { formula: string; label: string }) => void;
  openMergeColumns: (documentId: string) => void;
  openSetValueRange: (documentId: string) => void;
  openBinsColumn: (documentId: string) => void;
  openDeleteColumns: (documentId: string) => void;
  addRowNumberGridColumn: (documentId: string) => void;
  openSplitValueRows: (documentId: string) => void;
  openPerformReaction: (documentId: string) => void;
  addScaffoldGridColumns: (documentId: string) => void;
  openSubstructureCount: (documentId: string) => void;
  findSimilarInFile: (documentId: string) => void | Promise<void>;
  openRGroupDecomposition: (documentId: string) => void;
  openMatchedPairs: (documentId: string) => void;
  openSarTable: (documentId: string) => void;
  checkConformerStatus: () => void | Promise<void>;
  runConformerOperation: (operation: ConformerOperation, document?: ViewerDocument | null, selection?: StructureViewerAction | null, target?: { scenePath?: string }) => void | Promise<void>;
  cancelConformerJob: (jobId: string) => void | Promise<void>;
  setConformerSettings: (settings: ConformerSettings) => void;
  clearConformerJobs: () => void;
  openDatabaseQuery: (provider: DatabaseProvider, seed?: Partial<DatabaseQueryDraft>) => void;
  clearDatabaseJobs: () => void;
  openCrystalsStructure: (request: CrystalOpenRequest) => Promise<string>;
  installCrystals: () => Promise<ResourceJob>;
  removeCrystals: () => Promise<ResourceJob>;
  refreshResourceExtensions: () => Promise<void>;
  cancelResourceJob: (jobId: string) => void;
  clearResourceJobs: () => void;
  checkXtbStatus: () => void | Promise<void>;
  chooseXtbExecutable: () => void | Promise<void>;
  clearXtbExecutableSelection: () => void | Promise<void>;
  installXtb: () => void | Promise<void>;
  runXtbActiveOperation: (operation: XtbOperation, document?: ViewerDocument | null) => void | Promise<void>;
  runXtbJob: (request: XtbRunRequest, options?: { title?: string; inputLabel?: string; openPrimary?: boolean; openOptimizedPoseInCurrentView?: boolean; poseSourceDocument?: ViewerDocument | null }) => void | Promise<void>;
  cancelXtbJob: (jobId: string) => void | Promise<void>;
  runXtbKetcherSketch: (request: KetcherSketchRequest) => void | Promise<void>;
  runXtbGridScoring: (document?: ViewerDocument | null) => void | Promise<void>;
  clearXtbJobs: () => void;
  setXtbSettings: (settings: XtbSettings) => void;
  saveKetcherDraft: (request: KetcherDraftRequest) => void;
  clearKetcherImportRequest: (id: number) => void;
  moveTab: (id: string, toIndex: number) => void;
  chooseWorkspace: () => void | Promise<void>;
  openWorkspaceFolder: () => void | Promise<void>;
  openProjectFolder: (path: string | null) => void | Promise<void>;
  togglePinnedProjectRoot: (root: string) => void;
  renameProjectRoot: (root: string, name: string) => void;
  renameProjectFolder: (folderPath: string, name: string) => void;
  removeProjectRoot: (root: string) => void;
  toggleSidebar: () => void;
  toggleDock: (area: DockArea) => void;
  toggleDockTab: (area: DockArea, kind: DockTabKind) => void;
  setDockOpen: (area: DockArea, open: boolean) => void;
  setDockSize: (area: DockArea, size: number) => void;
  setGridColumnFilter: {
    (columnId: string, part: "min" | "max" | "text", value: string): void;
    /** A category filter: the rows whose cell is one of these values. */
    (columnId: string, part: "values", value: string[]): void;
  };
  clearGridColumnFilters: (columnId?: string) => void;
  openDockTab: (area: DockArea, kind: DockTabKind) => void;
  closeDockTab: (area: DockArea, tabId: string) => void;
  setDockActiveTab: (area: DockArea, kind: DockTabKind) => void;
  setDockDocument: (area: DockArea, documentId: string | null) => void;
  setDockTool: (area: DockArea, tool: DockToolKind | null) => void;
  addDockDrop: (input: DockDropInput) => void;
  openDockPayload: (input: DockDropInput) => void | Promise<void>;
  toggleProjectsOpen: () => void;
  setExpandedProjectIds: (projectIds: string[]) => void;
  setSidebarQuery: (query: string) => void;
  toggleProjectExpanded: (projectId: string) => void;
  togglePinnedStructure: (path: string) => void;
  closeDocument: (id: string) => void | Promise<void>;
  closeTab: (id: string) => void | Promise<void>;
  togglePinnedTab: (id: string) => void;
  closeTabs: (ids: string[]) => void | Promise<void>;
  closeOtherTabs: (id: string) => void | Promise<void>;
  closeActiveDocument: () => void | Promise<void>;
  clearAllDocuments: () => void | Promise<void>;
  openDockingDocument: (receptorPath: string, ligandPaths: string[], options?: { activePose?: number | null; sceneMode?: DockingSceneMode | null; poseMode?: DockingPoseMode | null; shouldApply?: () => boolean; moleculeSource?: ViewerDocument["moleculeSource"] }) => void | Promise<ViewerDocument | null>;
  openDockingStructureRecords: (receptorPath: string, ligandPaths: string[], records: StructureDragPayload["records"]) => void | Promise<void>;
  appendGridRecords: (targetDocumentId: string, payload: StructureDragPayload) => boolean;
  addXyzrenderSheetItems: (targetDocumentId: string, payload: StructureDragPayload) => boolean;
  mergeMoleculeCollections: (targetPath: string | null, paths: string[]) => void | Promise<void>;
  saveMoleculeCollectionAs: (targetPath: string) => void | Promise<void>;
  listChemicalEditorTargets: (path: string) => Promise<ChemicalEditorTarget[]>;
  openPathInChemicalEditor: (path: string, targetId: string, targetName: string) => void | Promise<void>;
  openPathWithDefaultApp: (path: string) => void | Promise<void>;
  revealActiveDocument: () => void | Promise<void>;
  revealDocument: (document: ViewerDocument) => void | Promise<void>;
  revealPath: (path: string, label?: string) => void | Promise<void>;
  copyActiveDocumentPath: () => void | Promise<void>;
  copyDocumentPath: (document: ViewerDocument) => void | Promise<void>;
  copyPath: (path: string, label?: string) => void | Promise<void>;
  showActiveDocumentMetadata: () => void | Promise<void>;
  showDocumentMetadata: (document: ViewerDocument) => void | Promise<void>;
  showTextFileMetadata: (document: TextFileDocument) => void | Promise<void>;
  closeQuickLookPreview: () => void;
  generate3DConformer: (document: ViewerDocument) => void | Promise<void>;
  runStructureViewerAction: (document: ViewerDocument, action: StructureViewerAction, options?: StructureViewerActionOptions) => void | Promise<unknown>;
  reloadXyzrenderDocument: (document: ViewerDocument, options: ViewerReloadOptions) => void | Promise<void>;
  selectTextStructure: (document: TextFileDocument, selection: TextStructureSelection | null) => void;
  exportActivePreviewAsPng: () => void | Promise<void>;
  exportActivePreviewAsSvg: () => void | Promise<void>;
  setStructureDragActive: (active: boolean) => void;
  clearRecentStructures: () => void;
  clearCache: () => void | Promise<void>;
  resetQuickLook: () => void | Promise<void>;
  runExternalRuntimeDoctor: () => void | Promise<void>;
  openLogs: () => void | Promise<void>;
  exportDiagnostics: () => void | Promise<void>;
  checkForUpdates: () => void | Promise<void>;
  installUpdate: () => void | Promise<void>;
  openUpdateRelease: () => void | Promise<void>;
  setPreference: <K extends keyof ViewerPreferences>(key: K, value: ViewerPreferences[K]) => void;
  setUpdatePreferences: (preferences: UpdatePreferences) => void;
};

// A copy of the grid runtime's filter model, published by the grid so the Info
// panel can draw filters for data that lives inside the preview frame.
export type GridFilterColumn = {
  id: string;
  label: string;
  type: "number" | "text";
  filter?: { min: string; max: string; text: string; values?: string[] };
  /** Value and row count of a text column whose values repeat, most frequent first; "" counts the empty cells. */
  categories?: Array<[string, number]>;
  min?: number;
  max?: number;
  allowedMin?: number;
  allowedMax?: number;
  bins?: number[];
  statsRows?: number;
  statsTotal?: number;
  statsComplete?: boolean;
  varied?: boolean;
};

export type GridFilterModel = {
  documentId: string | null;
  /** The row list the grid shows on its own, if any. */
  rowListFilter?: string | null;
  visible: number;
  total: number;
  columns: GridFilterColumn[];
};

// One entry of the grid's own column catalog, asked for when a dialog has to
// offer the columns of a collection the filter model does not describe.
export type GridColumnChoice = {
  id: string;
  label: string;
  type: "number" | "text";
  kind: string;
};

export type ShellViewState = {
  dirtyGridDocuments: ReadonlySet<string>;
  documents: ViewerDocument[];
  textDocuments: TextFileDocument[];
  tabs: MoleculeTab[];
  activeTab: MoleculeTab | null;
  activeTabId: string | null;
  activeDocument: ViewerDocument | null;
  activeDocumentId: string | null;
  quickLookDocument: ViewerDocument | null;
  quickLookError: string | null;
  quickLookStandalone: boolean;
  visibleDocuments: ViewerDocument[];
  recentStructures: RecentStructure[];
  sidebarProjects: SidebarProject[];
  projectsOpen: boolean;
  expandedProjectIds: string[];
  projectNameOverrides: Record<string, string>;
  pinnedStructurePaths: string[];
  workspacePath: string | null;
  page: AppPage;
  sidebarOpen: boolean;
  sidebarWidth: number;
  rightDockOpen: boolean;
  rightDockWidth: number;
  rightDockTabs: DockTab[];
  rightDockActiveTab: DockTabKind;
  rightDockDocumentId: string | null;
  rightDockTool: DockToolKind | null;
  bottomDockOpen: boolean;
  bottomDockHeight: number;
  bottomDockTabs: DockTab[];
  bottomDockActiveTab: DockTabKind;
  bottomDockDocumentId: string | null;
  bottomDockTool: DockToolKind | null;
  dockDroppedStructures: DockDroppedStructure[];
  structureDragActive: boolean;
  poseReviewSelections: Record<string, number>;
  ketcherImportRequest: KetcherImportRequest | null;
  ketcherDraftMolfile: string;
  descriptorSource: DescriptorSourcePayload | null;
  sidebarQuery: string;
  status: StatusNotice | null;
  dropActive: boolean;
  preferences: ViewerPreferences;
  conformerStatus: ConformerStatus | null;
  conformerSettings: ConformerSettings;
  conformerJobs: ConformerJob[];
  databaseJobs: DatabaseJob[];
  resourceJobs: readonly ResourceJob[];
  resourceExtensions: { installed: InstalledResource | null; initialized: boolean; error: string | null };
  viewerLigandSelection: ViewerLigandSelection | null;
  structureStory: StructureStory | null;
  structureOverlayMode: StructureOverlayMode;
  viewerLigandSelections?: Record<string, ViewerLigandSelection | null>;
  structureStories?: Record<string, StructureStory | null>;
  structureOverlayModes?: Record<string, StructureOverlayMode>;
  xtbStatus: XtbStatus | null;
  xtbSettings: XtbSettings;
  xtbJobs: XtbJob[];
  derivedColumnJobs: DerivedColumnJob[];
  rgroupRuntimeAvailable: boolean;
  hoveredGridRows?: Record<string, HoveredGridRow | null>;
  update: UpdateState;
  gridFilterModel: GridFilterModel | null;
  buildInfo: BuildInfo;
};
