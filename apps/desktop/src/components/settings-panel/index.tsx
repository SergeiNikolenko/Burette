import { useChemicalEditorTargets } from "../../hooks/use-chemical-editor-targets";
import { UsageStatistics } from "../usage-statistics";
import { SshConnections } from "../ssh/ssh-projects";
import { useMemo } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { ViewerPreferences, XtbSettings } from "../../types";
import type { UpdateChannel } from "../../update";
import { CURRENT_VERSION, defaultUpdatePreferences } from "../../update";
import { settingsSectionLabel, type SettingsSectionId } from "../../lib/settings-sections";
import { defaultPreferences } from "../../stores/settings-store";
import { isTauriRuntime } from "../../lib/tauri";
import { fileManagerName, isMacPlatform } from "../../lib/platform";
import { XTB_METHOD_LABELS, XTB_OPT_LEVEL_LABELS, XTB_SOLVATION_LABELS, XTB_SOLVENT_LABELS, XTB_SOLVENT_OPTIONS } from "../../lib/chemistry-settings";
import { useFinderIconUrl } from "../../hooks/use-finder-icon-url";
import { AgentIntegrationPanel } from "../agent-integration-panel";
import { resetOnboarding } from "../onboarding";
import { EditorScrollContainer } from "../editor-area/editor-scroll-container";
import { RadixDropdownMenu } from "../radix-menu";
import { Button, ButtonStyleContext } from "../ui/button";
import { ChevronDown } from "../ui/app-icons";
import { Card } from "../ui/card";
import { Spinner } from "../ui/spinner";
import { compactUpdatePhase } from "../sidebar/update-banner";
import type { AppSettingsSectionId, ChemicalEditorTarget, ShellActions, ShellViewState } from "../types";
import type { MenuItemSpec } from "../menu-types";
import {
  SettingsSection,
  RangeControl,
  SelectControl,
  ToggleControl,
  actionRow,
  selectPreferenceRow,
  type SettingRow,
} from "./setting-control";
import { KeyboardShortcutsSection } from "./keyboard-shortcuts-section";
import { AppearanceSettings } from "./themes-section";
import { ViewerDefaultsSection } from "./viewer-defaults-section";
import { JobsSettingsSections, restoreSessionRow, useMaintenanceCacheRows } from "./app-settings-sections";
import { ExtensionsSection, type ExtensionsSectionProps } from "./extensions-section";

const defaultRendererModeOptions: Array<ViewerPreferences["rendererMode"]> = ["auto", "molstar", "xyzrender-external"];
const structureStyleLabels: Record<ViewerPreferences["molstarStyle"], string> = {
  default: "Standard",
  illustrative: "Illustrative",
  "illustrative-surface": "Illustrative surface",
  "polymer-ligand": "Polymer and ligand",
  cartoon: "Cartoon",
  "ball-and-stick": "Ball and stick",
  spacefill: "Spacefill",
  line: "Lines",
  "molecular-surface": "Molecular surface",
  "blob-surface": "Envelope",
};
const structureStyleOptions = Object.keys(structureStyleLabels) as Array<ViewerPreferences["molstarStyle"]>;
type SettingsPanelLocation = { kind: "settings"; section: AppSettingsSectionId };
type OpenInDefaultDestination = ViewerPreferences["openInDefaultDestination"];
type OpenDestinationOption = {
  value: OpenInDefaultDestination;
  label: string;
  iconText: string;
  iconUrl?: string;
};

function preferenceRow<K extends Extract<keyof ViewerPreferences, string>>(
  label: string,
  description: string,
  value: ViewerPreferences[K],
  options: ViewerPreferences[K][],
  defaultValue: ViewerPreferences[K],
  onChange: (value: ViewerPreferences[K]) => void,
  labels?: Record<string, string>,
): SettingRow {
  return selectPreferenceRow(
    label,
    description,
    String(value),
    options.map(String),
    String(defaultValue),
    (next) => onChange(next as ViewerPreferences[K]),
    labels,
  );
}

export function SettingsPanel({ location, state, actions, extensions }: { location: SettingsPanelLocation; state: ShellViewState; actions: ShellActions; extensions?: ExtensionsSectionProps["extensions"] }) {
  const preferences = state.preferences;
  const update = state.update;
  const section = location.section;
  const openDestinationProbePath = state.activeDocument?.path ?? state.documents[0]?.path ?? "structure.pdb";

  const { targets: openDestinationTargets } = useChemicalEditorTargets(
    section === "general" ? openDestinationProbePath : null,
    actions.listChemicalEditorTargets,
  );

  const openDestinationRows = useMemo<SettingRow[]>(() => [
    openDestinationPreferenceRow(
      preferences.openInDefaultDestination,
      openDestinationTargets,
      (openInDefaultDestination) => actions.setPreference("openInDefaultDestination", openInDefaultDestination),
    ),
  ], [actions, openDestinationTargets, preferences.openInDefaultDestination]);
  const maintenanceCacheRows = useMaintenanceCacheRows(actions.clearCache);

  const versionDescription = useMemo(() => {
    const pkgLabel = update.linuxPackage === "appimage"
      ? "AppImage"
      : update.linuxPackage === "deb"
        ? "deb"
        : update.linuxPackage === "rpm"
          ? "rpm"
          : null;
    const baseVersion = pkgLabel ? CURRENT_VERSION + " (" + pkgLabel + ")" : CURRENT_VERSION;
    const statusLower = update.statusText.toLowerCase();
    if (update.isChecking) {
      return <span className="tabular-nums">{baseVersion} · <span className="text-(--color-text-secondary)">Checking…</span></span>;
    }
    if (statusLower.includes("failed")) {
      return <span className="tabular-nums">{baseVersion} · <span className="text-(--color-text-danger)">Check failed</span></span>;
    }
    if (statusLower.includes("up to date")) {
      return <span className="tabular-nums">{baseVersion} · <span className="text-(--color-text-success)">Up to date</span></span>;
    }
    return <span className="tabular-nums">{baseVersion}</span>;
  }, [update.isChecking, update.linuxPackage, update.statusText]);

  const updateRows: SettingRow[] = [
    actionRow("Version", versionDescription, update.isChecking ? "Checking…" : "Check", () => void actions.checkForUpdates(), update.isChecking),
    {
      label: "Automatic checks",
      control: (
        <ToggleControl
          label="Automatic checks"
          checked={update.preferences.checkAutomatically}
          onChange={(checked) => actions.setUpdatePreferences({ ...update.preferences, checkAutomatically: checked })}
        />
      ),
      reset: () => actions.setUpdatePreferences({ ...update.preferences, checkAutomatically: defaultUpdatePreferences.checkAutomatically }),
      isModified: update.preferences.checkAutomatically !== defaultUpdatePreferences.checkAutomatically,
    },
    selectPreferenceRow(
      "Channel",
      "",
      update.preferences.channel,
      ["stable", "beta"],
      defaultUpdatePreferences.channel,
      (channel) => actions.setUpdatePreferences({ ...update.preferences, channel: channel as UpdateChannel }),
      { stable: "Stable", beta: "Beta" },
    ),
  ];

  return (
    <div className="settings-panel" data-settings-panel data-settings-section={section}>
      <EditorScrollContainer>
        <div className="settings-panel-content">
          {section === "agent" ? (
            <AgentIntegrationPanel embedded />
          ) : (
            <>
              <h1>{settingsSectionLabel(section)}</h1>
              {section === "general" ? (
                <>
                  <SettingsSection title="Work mode" rows={[...openDestinationRows, restoreSessionRow(preferences, actions.setPreference)]} />
                  <SettingsSection title="Getting started" rows={[actionRow("Onboarding", "", "Reset onboarding", resetOnboarding)]} />
                  <UsageStatistics settings />
                </>
              ) : null}
              {section === "appearance" ? (
                <AppearanceSettings preferences={preferences} actions={actions} />
              ) : null}
              {section === "keyboard" ? <KeyboardShortcutsSection /> : null}
              {section === "structure" ? (
                <SettingsSection
                  title="Structure rendering"
                  rows={[
                    preferenceRow<"rendererMode">("Mode", "Preferred renderer for direct previews. Files opened normally use Auto; use Open As to choose a renderer for one file.", preferences.rendererMode, defaultRendererModeOptions, defaultPreferences.rendererMode, (rendererMode) => actions.setPreference("rendererMode", rendererMode), { auto: "Auto", molstar: "Interactive 3D", "xyzrender-external": "3D render" }),
                    preferenceRow<"molstarStyle">("Default style", "Representation and lighting used when a structure opens.", preferences.molstarStyle, structureStyleOptions, defaultPreferences.molstarStyle, (molstarStyle) => actions.setPreference("molstarStyle", molstarStyle), structureStyleLabels),
                    {
                      label: "Desktop preview limit",
                      description: "Maximum source file size the desktop app opens in the structure viewer.",
                      control: <RangeControl value={preferences.desktopPreviewLimitMiB} min={1} max={1024} step={1} suffix="MiB" onChange={(desktopPreviewLimitMiB) => actions.setPreference("desktopPreviewLimitMiB", desktopPreviewLimitMiB)} />,
                      reset: () => actions.setPreference("desktopPreviewLimitMiB", defaultPreferences.desktopPreviewLimitMiB),
                      isModified: preferences.desktopPreviewLimitMiB !== defaultPreferences.desktopPreviewLimitMiB,
                    },
                    {
                      label: "Conformer set candidates",
                      description: "How many conformers to ask the engine for before RMSD pruning.",
                      control: <RangeControl value={preferences.conformerCandidateCount} min={8} max={256} step={8} onChange={(conformerCandidateCount) => actions.setPreference("conformerCandidateCount", conformerCandidateCount)} />,
                      reset: () => actions.setPreference("conformerCandidateCount", defaultPreferences.conformerCandidateCount),
                      isModified: preferences.conformerCandidateCount !== defaultPreferences.conformerCandidateCount,
                    },
                    {
                      label: "Conformer set RMSD pruning",
                      description: "Minimum RMSD used while pruning generated conformer sets. Lower values keep more poses.",
                      control: <RangeControl value={preferences.conformerRmsdCutoff} min={0} max={3} step={0.25} onChange={(conformerRmsdCutoff) => actions.setPreference("conformerRmsdCutoff", conformerRmsdCutoff)} />,
                      reset: () => actions.setPreference("conformerRmsdCutoff", defaultPreferences.conformerRmsdCutoff),
                      isModified: preferences.conformerRmsdCutoff !== defaultPreferences.conformerRmsdCutoff,
                    },
                  ]}
                />
              ) : null}
              {section === "structure" ? <ViewerDefaultsSection preferences={preferences} actions={actions} /> : null}
              {section === "jobs" ? <JobsSettingsSections preferences={preferences} actions={actions} /> : null}
              {section === "extensions" && extensions ? <ExtensionsSection extensions={extensions} /> : null}
              {section === "xtb" ? (
                <>
                  <SettingsSection
                    title="xTB runtime"
                    rows={[
                      actionRow(
                        "Status",
                        // xtb --version is a banner with the build host; show the number only.
                        state.xtbStatus?.installed ? ["Ready", state.xtbStatus.version?.match(/\d+(?:\.\d+)+/u)?.[0]].filter(Boolean).join(" · ") : state.xtbStatus?.installHint ?? "xTB status has not been checked.",
                        "Check",
                        () => void actions.checkXtbStatus(),
                      ),
                      actionRow(
                        "Executable",
                        state.xtbStatus?.executablePath ?? "No xTB executable found.",
                        "Use existing…",
                        () => void actions.chooseXtbExecutable(),
                      ),
                      actionRow(
                        "Selection",
                        state.xtbStatus?.selectedExecutablePath ? "An explicit executable is selected." : "Burette is discovering xTB automatically.",
                        "Use automatically",
                        () => void actions.clearXtbExecutableSelection(),
                        !state.xtbStatus?.selectedExecutablePath,
                      ),
                      actionRow(
                        "Managed runtime",
                        "Install xTB in an isolated Burette environment.",
                        "Install managed",
                        () => void actions.installXtb(),
                      ),
                      actionRow(
                        "Runs",
                        "Open recent and active xTB jobs.",
                        "Jobs",
                        () => {
                          actions.openDockTab("bottom", "jobs");
                          actions.setDockActiveTab("bottom", "jobs");
                          actions.setDockOpen("bottom", true);
                        },
                      ),
                    ]}
                  />
                  <SettingsSection
                    title="Calculation defaults"
                    rows={xtbSettingsRows(state.xtbSettings, actions.setXtbSettings)}
                  />
                </>
              ) : null}
              {section === "updates" ? (
                <>
                  <SettingsUpdateBanner update={update} actions={actions} />
                  <SettingsSection title="Updates" rows={updateRows} hideTitle />
                </>
              ) : null}
              {section === "connections" ? <SshConnections /> : null}
              {section === "workspace" ? (
                <SettingsSection
                  title="Files and projects"
                  rows={[
                    actionRow("Project folder", state.workspacePath ?? "No active project folder.", "Open", () => void actions.openWorkspaceFolder(), !state.workspacePath),
                    actionRow("Add project folder", "Choose a folder to show in the sidebar project list.", "Choose", () => void actions.chooseWorkspace()),
                    actionRow("Recent structures", "Clear saved recent structure entries.", "Clear", actions.clearRecentStructures, state.recentStructures.length === 0, true),
                  ]}
                />
              ) : null}
              {section === "maintenance" ? (
                <SettingsSection
                  title="System"
                  rows={[
                    ...(isMacPlatform() ? [actionRow("Quick Look", "Refresh Finder preview registration and cache.", "Reset", () => void actions.resetQuickLook(), false, true)] : []),
                    actionRow("Logs", isMacPlatform() ? "Open the Quick Look extension log folder." : "Open the Burette log folder.", "Open", () => void actions.openLogs()),
                    actionRow("Diagnostics", "Export logs, environment, size report, performance marks, and recent errors.", "Export", () => void actions.exportDiagnostics()),
                    actionRow("Runtime doctor", "Check external runtime availability for molecular workflows.", "Run", () => void actions.runExternalRuntimeDoctor()),
                    ...maintenanceCacheRows,
                  ]}
                />
              ) : null}
            </>
          )}
        </div>
      </EditorScrollContainer>
    </div>
  );
}

function openDestinationPreferenceRow(
  value: OpenInDefaultDestination,
  targets: ChemicalEditorTarget[],
  onChange: (value: OpenInDefaultDestination) => void,
): SettingRow {
  return {
    label: "Default open destination",
    control: <OpenDestinationControl value={value} targets={targets} onChange={onChange} />,
    reset: () => onChange(defaultPreferences.openInDefaultDestination),
    isModified: value !== defaultPreferences.openInDefaultDestination,
  };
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

function xtbSettingsRows(
  settings: XtbSettings,
  onChange: (settings: XtbSettings) => void,
): SettingRow[] {
  const update = <K extends keyof XtbSettings>(key: K, value: XtbSettings[K]) => onChange({ ...settings, [key]: value });
  return [
    {
      label: "Method",
      description: "GFN2 is the default for small-molecule single-point and optimization jobs.",
      control: <SelectControl value={settings.method} options={["gfn2", "gfn1", "gfn0", "gfnff"]} labels={XTB_METHOD_LABELS} onChange={(method) => update("method", method as XtbSettings["method"])} />,
      reset: () => update("method", defaultXtbSettings.method),
      isModified: settings.method !== defaultXtbSettings.method,
    },
    {
      label: "Solvent",
      description: "Solvent name for ALPB, GBSA, COSMO, or CPCM-X.",
      control: <SelectControl value={settings.solvent} options={XTB_SOLVENT_OPTIONS} labels={XTB_SOLVENT_LABELS} onChange={(solvent) => update("solvent", solvent)} />,
      reset: () => update("solvent", defaultXtbSettings.solvent),
      isModified: settings.solvent !== defaultXtbSettings.solvent,
    },
    {
      label: "Solvation model",
      description: "Continuum solvation model passed to xTB.",
      control: <SelectControl value={settings.solvationModel} options={["none", "alpb", "gbsa", "cosmo", "cpcmx"]} labels={XTB_SOLVATION_LABELS} onChange={(solvationModel) => update("solvationModel", solvationModel as XtbSettings["solvationModel"])} />,
      reset: () => update("solvationModel", defaultXtbSettings.solvationModel),
      isModified: settings.solvationModel !== defaultXtbSettings.solvationModel,
    },
    {
      label: "Optimization level",
      description: "Geometry optimization level for --opt and --ohess.",
      control: <SelectControl value={settings.optLevel} options={["loose", "normal", "tight", "verytight"]} labels={XTB_OPT_LEVEL_LABELS} onChange={(optLevel) => update("optLevel", optLevel as XtbSettings["optLevel"])} />,
      reset: () => update("optLevel", defaultXtbSettings.optLevel),
      isModified: settings.optLevel !== defaultXtbSettings.optLevel,
    },
    {
      label: "Charge",
      description: "Total molecular charge passed as --chrg.",
      control: <RangeControl value={settings.charge} min={-5} max={5} step={1} onChange={(charge) => update("charge", charge)} />,
      reset: () => update("charge", defaultXtbSettings.charge),
      isModified: settings.charge !== defaultXtbSettings.charge,
    },
    {
      label: "Unpaired electrons",
      description: "Spin setting passed as --uhf.",
      control: <RangeControl value={settings.uhf} min={0} max={10} step={1} onChange={(uhf) => update("uhf", uhf)} />,
      reset: () => update("uhf", defaultXtbSettings.uhf),
      isModified: settings.uhf !== defaultXtbSettings.uhf,
    },
    {
      label: "Threads",
      description: "Passed as --parallel and OMP_NUM_THREADS. Zero leaves xTB automatic.",
      control: <RangeControl value={settings.threads} min={0} max={32} step={1} onChange={(threads) => update("threads", threads)} />,
      reset: () => update("threads", defaultXtbSettings.threads),
      isModified: settings.threads !== defaultXtbSettings.threads,
    },
    {
      label: "Accuracy",
      description: "SCC accuracy passed as --acc; lower is more strict.",
      control: <RangeControl value={settings.accuracy} min={0.05} max={10} step={0.05} onChange={(accuracy) => update("accuracy", accuracy)} />,
      reset: () => update("accuracy", defaultXtbSettings.accuracy),
      isModified: settings.accuracy !== defaultXtbSettings.accuracy,
    },
    {
      label: "Electronic temperature",
      description: "Electronic temperature in Kelvin passed as --etemp.",
      control: <RangeControl value={settings.electronicTemperature} min={50} max={5000} step={50} onChange={(electronicTemperature) => update("electronicTemperature", electronicTemperature)} />,
      reset: () => update("electronicTemperature", defaultXtbSettings.electronicTemperature),
      isModified: settings.electronicTemperature !== defaultXtbSettings.electronicTemperature,
    },
    {
      label: "MD temperature",
      description: "Thermostat temperature in Kelvin for MD and metadynamics.",
      control: <RangeControl value={settings.mdTemperature} min={50} max={2000} step={10} onChange={(mdTemperature) => update("mdTemperature", mdTemperature)} />,
      reset: () => update("mdTemperature", defaultXtbSettings.mdTemperature),
      isModified: settings.mdTemperature !== defaultXtbSettings.mdTemperature,
    },
    {
      label: "MD time",
      description: "Total dynamics length in picoseconds. Longer runs produce longer trajectories.",
      control: <RangeControl value={settings.mdTimePs} min={0.05} max={100} step={0.05} onChange={(mdTimePs) => update("mdTimePs", mdTimePs)} />,
      reset: () => update("mdTimePs", defaultXtbSettings.mdTimePs),
      isModified: settings.mdTimePs !== defaultXtbSettings.mdTimePs,
    },
    {
      label: "MD step",
      description: "Integration step in femtoseconds for MD and metadynamics.",
      control: <RangeControl value={settings.mdStepFs} min={0.1} max={10} step={0.1} onChange={(mdStepFs) => update("mdStepFs", mdStepFs)} />,
      reset: () => update("mdStepFs", defaultXtbSettings.mdStepFs),
      isModified: settings.mdStepFs !== defaultXtbSettings.mdStepFs,
    },
    {
      label: "Trajectory snapshots",
      description: "Requested trajectory frame count for MD/metadyn output and the metadynamics bias snapshot count.",
      control: <RangeControl value={settings.mdSnapshots} min={1} max={1000} step={1} onChange={(mdSnapshots) => update("mdSnapshots", mdSnapshots)} />,
      reset: () => update("mdSnapshots", defaultXtbSettings.mdSnapshots),
      isModified: settings.mdSnapshots !== defaultXtbSettings.mdSnapshots,
    },
    {
      label: "Save run files",
      description: "Store xTB run directories such as xtb_optimize_N next to the input structure. Turn off to use temporary storage.",
      control: <ToggleControl label="Save xTB run files" checked={settings.saveRunFiles} onChange={(saveRunFiles) => update("saveRunFiles", saveRunFiles)} />,
      reset: () => update("saveRunFiles", defaultXtbSettings.saveRunFiles),
      isModified: settings.saveRunFiles !== defaultXtbSettings.saveRunFiles,
    },
    {
      label: "Timeout",
      description: "Maximum runtime for ordinary xTB jobs in seconds.",
      control: <RangeControl value={settings.timeoutSeconds} min={30} max={1200} step={30} onChange={(timeoutSeconds) => update("timeoutSeconds", timeoutSeconds)} />,
      reset: () => update("timeoutSeconds", defaultXtbSettings.timeoutSeconds),
      isModified: settings.timeoutSeconds !== defaultXtbSettings.timeoutSeconds,
    },
  ];
}

function OpenDestinationControl({
  value,
  targets,
  onChange,
}: {
  value: OpenInDefaultDestination;
  targets: ChemicalEditorTarget[];
  onChange: (value: OpenInDefaultDestination) => void;
}) {
  const finderIconUrl = useFinderIconUrl();
  const options = openDestinationOptions(value, targets, finderIconUrl);
  const selected = options.find((option) => option.value === value) ?? options[0];
  const items: MenuItemSpec[] = options.map((option) => ({
    kind: "item",
    id: `open-destination-${option.value}`,
    text: option.label,
    iconText: option.iconText,
    iconUrl: option.iconUrl,
    action: () => onChange(option.value),
  }));

  return (
    <RadixDropdownMenu
      align="end"
      side="bottom"
      sideOffset={4}
      contentClassName="settings-open-destination-menu"
      items={items}
      trigger={(
        <Button variant="outline" size="settings" className="settings-open-destination-trigger" aria-label="Default open destination">
          <span className="settings-open-destination-value">
            {selected.iconUrl ? (
              <img className="settings-open-destination-icon" src={selected.iconUrl} width={18} height={18} alt="" aria-hidden="true" />
            ) : (
              <span className="settings-open-destination-icon" aria-hidden="true">{selected.iconText}</span>
            )}
            <span className="truncate">{selected.label}</span>
          </span>
          <ChevronDown size={14} aria-hidden />
        </Button>
      )}
    />
  );
}

function openDestinationOptions(
  value: OpenInDefaultDestination,
  targets: ChemicalEditorTarget[],
  finderIconUrl: string | null,
): OpenDestinationOption[] {
  const options: OpenDestinationOption[] = [
    { value: "finder", label: fileManagerName(), iconText: "FI", iconUrl: finderIconUrl ?? undefined },
    { value: "default-app", label: "Default app", iconText: "DA" },
    ...targets.map((target) => ({
      value: `editor:${target.id}` as OpenInDefaultDestination,
      label: target.name,
      iconText: editorIconText(target.name),
      iconUrl: editorIconUrl(target) ?? undefined,
    })),
  ];
  if (value.startsWith("editor:") && !options.some((option) => option.value === value)) {
    options.push({ value, label: "Saved editor", iconText: "ED" });
  }
  return options;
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

function editorIconText(name: string) {
  const compact = name.replace(/[^a-z0-9]+/giu, " ").trim();
  const parts = compact.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return compact.slice(0, 2).toUpperCase() || "ED";
}

function formatReleaseSize(bytes: number | undefined): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return (mb >= 10 ? Math.round(mb).toString() : mb.toFixed(1)) + " MB";
}

function SettingsUpdateBanner({
  update,
  actions,
}: {
  update: ShellViewState["update"];
  actions: Pick<ShellActions, "installUpdate" | "openUpdateRelease" | "checkForUpdates">;
}) {
  const release = update.availableRelease;
  const sparkleReady = Boolean(update.sparkleReady);
  if (!update.isInstalling && !release && !sparkleReady) return null;

  const progress = typeof update.installProgress === "number" && Number.isFinite(update.installProgress)
    ? Math.max(0, Math.min(1, update.installProgress))
    : null;
  const versionLabel = release?.tagName ?? null;
  const sizeLabel = formatReleaseSize(release?.installAsset?.size);

  if (update.isInstalling) {
    const percent = progress !== null ? Math.round(progress * 100) : null;
    return (
      <section className="settings-section">
        <Card className="settings-card settings-update-card" data-settings-update-card data-state="installing">
          <div className="settings-update-row">
            <div className="settings-update-copy">
              <Spinner className="size-4 shrink-0 self-center text-(--text-icon-muted)" />
              <span className="settings-update-title tabular-nums">{compactUpdatePhase(update.installPhase, versionLabel)}</span>
            </div>
            {percent !== null ? <span className="settings-update-size tabular-nums">{percent}%</span> : null}
          </div>
          {progress !== null ? (
            <div className="settings-update-progress" aria-hidden="true">
              <div className="settings-update-progress-fill" style={{ width: Math.max(4, Math.round(progress * 100)) + "%" }} />
            </div>
          ) : null}
        </Card>
      </section>
    );
  }

  const canInstall = sparkleReady || Boolean(release?.installAsset);
  const primaryLabel = sparkleReady
    ? "Restart to update"
    : canInstall
      ? "Update and restart"
      : "View release";

  return (
    <section className="settings-section">
      <Card className="settings-card settings-update-card" data-settings-update-card data-state="available">
        <div className="settings-update-row">
          <div className="settings-update-copy">
            <span className="sidebar-update-dot self-center" aria-hidden="true" />
            <span className="settings-update-title tabular-nums">
              {versionLabel ? "Burette " + versionLabel : "Update ready"}
            </span>
            {sizeLabel ? <span className="settings-update-size tabular-nums">{sizeLabel}</span> : null}
          </div>
          <ButtonStyleContext value="app">
            <div className="settings-update-actions">
              {release ? (
                <Button type="button" variant="ghost" size="toolbar" onClick={() => void actions.openUpdateRelease()}>
                  Release notes
                </Button>
              ) : null}
              <Button
                type="button"
                variant="default"
                size="toolbar"
                onClick={() => {
                  if (sparkleReady) void actions.checkForUpdates();
                  else if (canInstall) void actions.installUpdate();
                  else void actions.openUpdateRelease();
                }}
              >
                {primaryLabel}
              </Button>
            </div>
          </ButtonStyleContext>
        </div>
      </Card>
    </section>
  );
}
