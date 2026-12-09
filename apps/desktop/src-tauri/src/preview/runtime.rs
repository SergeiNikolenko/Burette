use burette_core::{PreviewLifecycle, PreviewLifecycleState, PreviewSubsystem};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use tauri::Runtime;

use super::formats::{
    format_for_data, normalize_renderer_mode, preview_plan_for_extension, resolve_renderer,
    structure_path_extension,
};
use super::grid_store::GridParseOptions;
use super::runtime_grid::{create_grid_runtime_with_options, grid_requires_preview};
use super::runtime_utils::{file_title, stable_id};
use super::runtime_viewer::{create_docking_runtime, create_runtime, DockingRuntimeSource};
use super::synthetic_topology::{synthetic_topology_for_trajectory, SYNTHETIC_TOPOLOGY_EXTENSIONS};
use super::text_xyz::converted_data_from_text;
use super::trace::{append_preview_trace, elapsed_ms, preview_error_code, PreviewTraceEvent};
use crate::preview::runtime_utils::SimplifiedCanonicalize;

pub(crate) const MAX_STRUCTURE_FILE_SIZE: u64 = 75 * 1024 * 1024;
const DEFAULT_DESKTOP_PREVIEW_LIMIT_MIB: u64 = 1024;
const MIN_DESKTOP_PREVIEW_LIMIT_MIB: u64 = 1;
const MAX_DESKTOP_PREVIEW_LIMIT_MIB: u64 = 4096;
const MAESTRO_PREVIEW_READ_LIMIT: u64 = 64 * 1024 * 1024;
const MD_COORDINATE_EXTENSIONS: &[&str] = &[
    "xtc",
    "trr",
    "dcd",
    "nctraj",
    "tng",
    "h5md",
    "gsd",
    "trz",
    "coor",
    "namdbin",
    "nc",
    "ncdf",
    "netcdf",
    "ncrst",
    "lammpstrj",
    "dump",
    "pos",
    "cfg",
    "trj",
    "mdcrd",
    "crdbox",
    "trc",
    "arc",
    "config",
    "history",
];
const MD_TOPOLOGY_EXTENSIONS: &[&str] = &[
    "pdb", "ent", "pdbqt", "pqr", "xpdb", "gro", "cif", "mmcif", "mcif", "bcif", "mmtf", "mol2",
    "psf", "prmtop", "top", "tpr", "parm7", "parm", "itp", "data", "lammps", "lmp", "txyz", "xml",
    "inpcrd", "rst7", "crd", "rst", "state",
];
const STANDALONE_MD_TOPOLOGY_EXTENSIONS: &[&str] = &[
    "psf", "prmtop", "top", "tpr", "parm7", "parm", "itp", "data", "lammps", "lmp", "txyz",
];
const MD_VISUAL_COORDINATE_COMPANION_EXTENSIONS: &[&str] = &["pdb", "ent", "pdbqt", "pqr", "gro"];
const MOLSTAR_MD_COORDINATE_EXTENSIONS: &[&str] = &[
    "xtc",
    "trr",
    "dcd",
    "nctraj",
    "nc",
    "ncdf",
    "netcdf",
    "ncrst",
    "lammpstrj",
];
const MOLSTAR_MD_MODEL_EXTENSIONS: &[&str] = &[
    "pdb", "ent", "pdbqt", "pqr", "xpdb", "gro", "cif", "mmcif", "mcif", "psf", "prmtop", "top",
    "tpr",
];
const CONVENTIONAL_MD_TOPOLOGY_STEMS: &[&str] = &["topology", "topol", "reference"];

#[derive(Debug, Clone, PartialEq, Eq)]
enum StructureAttachmentRole {
    Topology,
    Trajectory,
    TrajectoryPointer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StructureAttachment {
    role: StructureAttachmentRole,
    path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum StructureBundleKind {
    Desmond,
    Md,
    /// A trajectory paired with a topology derived from its own header, because
    /// no real topology was found beside it.
    MdSynthetic,
    Single,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StructureFileBundle {
    kind: StructureBundleKind,
    primary_path: PathBuf,
    input_path: PathBuf,
    attachments: Vec<StructureAttachment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ViewerPreferences {
    pub(crate) theme: String,
    pub(crate) canvas_background: String,
    pub(crate) renderer_mode: String,
    pub(crate) molstar_style: String,
    #[serde(default = "default_desktop_preview_limit_mib")]
    pub(crate) desktop_preview_limit_mib: u64,
    #[serde(default = "default_light_accent")]
    pub(crate) theme_light_accent: String,
    #[serde(default = "default_light_background")]
    pub(crate) theme_light_background: String,
    #[serde(default = "default_light_foreground")]
    pub(crate) theme_light_foreground: String,
    #[serde(default = "default_system_font")]
    pub(crate) theme_light_ui_font: String,
    #[serde(default = "default_system_font")]
    pub(crate) theme_light_editor_font: String,
    #[serde(default = "default_light_translucent")]
    pub(crate) theme_light_translucent: f64,
    #[serde(default = "default_light_contrast")]
    pub(crate) theme_light_contrast: f64,
    #[serde(default = "default_dark_accent")]
    pub(crate) theme_dark_accent: String,
    #[serde(default = "default_dark_background")]
    pub(crate) theme_dark_background: String,
    #[serde(default = "default_dark_foreground")]
    pub(crate) theme_dark_foreground: String,
    #[serde(default = "default_system_font")]
    pub(crate) theme_dark_ui_font: String,
    #[serde(default = "default_system_font")]
    pub(crate) theme_dark_editor_font: String,
    #[serde(default = "default_dark_translucent")]
    pub(crate) theme_dark_translucent: f64,
    #[serde(default = "default_dark_contrast")]
    pub(crate) theme_dark_contrast: f64,
    #[serde(flatten)]
    pub(crate) viewer_defaults: ViewerDefaults,
}

/// Screenshot, molecule grid and Quick Look defaults chosen in app Settings.
/// The viewer runtimes start from `runtime_config`; the toolbar can still
/// override them per session.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct ViewerDefaults {
    pub(crate) screenshot_resolution: String,
    pub(crate) screenshot_format: String,
    pub(crate) screenshot_transparent: bool,
    pub(crate) grid_view_mode: String,
    pub(crate) grid_card_renderer: String,
    /// 0 keeps the grid's fluid card width.
    pub(crate) grid_card_size: f64,
    pub(crate) hydrogen_display: String,
    /// The ligand card in the 3D view: what it shows first, its map design and
    /// whether it opens on hover or stays open.
    pub(crate) ligand_card_content: String,
    pub(crate) ligand_card_diagram_style: String,
    pub(crate) ligand_card_display: String,
    pub(crate) quick_look_grid_sdf: bool,
    pub(crate) quick_look_grid_smiles: bool,
    pub(crate) quick_look_grid_csv: bool,
    pub(crate) quick_look_grid_tsv: bool,
}

impl Default for ViewerDefaults {
    fn default() -> Self {
        Self {
            screenshot_resolution: "viewport".to_string(),
            screenshot_format: "png".to_string(),
            screenshot_transparent: false,
            grid_view_mode: "cards".to_string(),
            grid_card_renderer: "rdkit".to_string(),
            grid_card_size: 0.0,
            hydrogen_display: "none".to_string(),
            ligand_card_content: "diagram".to_string(),
            ligand_card_diagram_style: DEFAULT_LIGAND_CARD_DIAGRAM_STYLE.to_string(),
            ligand_card_display: "hover".to_string(),
            quick_look_grid_sdf: true,
            quick_look_grid_smiles: true,
            quick_look_grid_csv: true,
            quick_look_grid_tsv: true,
        }
    }
}

const DEFAULT_LIGAND_CARD_DIAGRAM_STYLE: &str = "style-schrodinger";

// Mirrors MIN_CARD_MIN/MAX_CARD_MIN in PreviewExtension/Web/grid-viewer.js.
const MIN_GRID_CARD_SIZE: f64 = 86.0;
const MAX_GRID_CARD_SIZE: f64 = 360.0;

impl ViewerDefaults {
    /// The `viewerDefaults` object of the runtime config, with unknown values
    /// replaced by the runtime defaults.
    pub(crate) fn runtime_config(&self) -> Value {
        fn choice<'a>(value: &'a str, choices: &[&'a str]) -> &'a str {
            choices
                .iter()
                .copied()
                .find(|choice| *choice == value)
                .unwrap_or(choices[0])
        }
        let card_size = if self.grid_card_size.is_finite() && self.grid_card_size > 0.0 {
            self.grid_card_size
                .clamp(MIN_GRID_CARD_SIZE, MAX_GRID_CARD_SIZE)
                .round()
        } else {
            0.0
        };
        // The diagram page lists the map designs; any well-formed id is kept.
        let diagram_style = if !self.ligand_card_diagram_style.is_empty()
            && self
                .ligand_card_diagram_style
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        {
            self.ligand_card_diagram_style.as_str()
        } else {
            DEFAULT_LIGAND_CARD_DIAGRAM_STYLE
        };
        json!({
            "screenshotResolution": choice(
                &self.screenshot_resolution,
                &["viewport", "hd", "full-hd", "ultra-hd", "8k-ultra-hd"],
            ),
            "screenshotFormat": choice(&self.screenshot_format, &["png", "jpeg", "webp"]),
            "screenshotTransparent": self.screenshot_transparent,
            "gridViewMode": choice(&self.grid_view_mode, &["cards", "table"]),
            "gridCardRenderer": choice(&self.grid_card_renderer, &["rdkit", "xyzrender"]),
            "gridCardSize": card_size,
            "hydrogenDisplay": choice(&self.hydrogen_display, &["none", "all"]),
            "ligandCardContent": choice(&self.ligand_card_content, &["diagram", "molecule"]),
            "ligandCardDiagramStyle": diagram_style,
            "ligandCardDisplay": choice(&self.ligand_card_display, &["hover", "always"]),
        })
    }

    /// The `UserDefaults` keys `MoleculeGridFileSupport` in the Quick Look
    /// extension reads from the containing app's preferences domain.
    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn quick_look_grid_support(&self) -> [(&'static str, bool); 4] {
        [
            ("gridPreviewSupportsSDF", self.quick_look_grid_sdf),
            ("gridPreviewSupportsSMILES", self.quick_look_grid_smiles),
            ("gridPreviewSupportsCSV", self.quick_look_grid_csv),
            ("gridPreviewSupportsTSV", self.quick_look_grid_tsv),
        ]
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ViewerReloadOptions {
    pub(crate) renderer_view_state: Option<String>,
    pub(crate) xyzrender_orientation_ref: Option<String>,
    pub(crate) xyzrender_preset: Option<String>,
    pub(crate) xyzrender_controls: Option<XyzrenderControls>,
    pub(crate) active_model: Option<usize>,
    /// One `[x, y]` cell per SDF record, in molecule widths, for the spread layout.
    #[serde(default)]
    pub(crate) sdf_collection_spread_cells: Option<Vec<[f64; 2]>>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderControls {
    pub(crate) transparent_background: Option<bool>,
    pub(crate) canvas_size: Option<f64>,
    pub(crate) atom_scale: Option<f64>,
    pub(crate) bond_width: Option<f64>,
    pub(crate) atom_stroke_width: Option<f64>,
    pub(crate) mol_color: Option<String>,
    pub(crate) gradients: Option<bool>,
    pub(crate) fog: Option<bool>,
    pub(crate) fog_strength: Option<f64>,
    pub(crate) show_vdw: Option<bool>,
    pub(crate) vdw_atoms: Option<String>,
    pub(crate) vdw_opacity: Option<f64>,
    pub(crate) vdw_scale: Option<f64>,
    pub(crate) hull_mode: Option<String>,
    pub(crate) hull_atoms: Option<String>,
    pub(crate) hull_opacity: Option<f64>,
    pub(crate) pore_opacity: Option<f64>,
    pub(crate) hide_bonds: Option<bool>,
    pub(crate) display_hydrogens: Option<String>,
    pub(crate) bond_notation: Option<String>,
    pub(crate) show_cell: Option<bool>,
    pub(crate) show_ghosts: Option<bool>,
    pub(crate) show_axes: Option<bool>,
    pub(crate) cell_width: Option<f64>,
    pub(crate) supercell: Option<[i32; 3]>,
    pub(crate) field_mode: Option<String>,
    pub(crate) field_iso: Option<f64>,
    pub(crate) field_opacity: Option<f64>,
    pub(crate) field_surface_style: Option<String>,
    pub(crate) field_mo_positive_color: Option<String>,
    pub(crate) field_mo_negative_color: Option<String>,
    pub(crate) field_density_color: Option<String>,
    pub(crate) field_cmap_palette: Option<String>,
    pub(crate) field_cmap_min: Option<f64>,
    pub(crate) field_cmap_max: Option<f64>,
    pub(crate) custom_config_path: Option<String>,
    pub(crate) extra_arguments: Option<String>,
    pub(crate) regions: Option<Vec<XyzrenderRegion>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderRegion {
    pub(crate) atoms: String,
    pub(crate) preset: String,
}

impl ViewerPreferences {
    pub(crate) fn theme_for_runtime(&self) -> &str {
        match self.theme.as_str() {
            "dark" | "light" | "auto" => self.theme.as_str(),
            _ => "auto",
        }
    }

    pub(crate) fn resolved_molstar_style(&self) -> &str {
        match self.molstar_style.as_str() {
            "default"
            | "illustrative"
            | "illustrative-surface"
            | "polymer-ligand"
            | "cartoon"
            | "ball-and-stick"
            | "spacefill"
            | "line"
            | "molecular-surface"
            | "blob-surface" => self.molstar_style.as_str(),
            _ => "illustrative",
        }
    }

    pub(crate) fn canvas_background_for_runtime(&self) -> &str {
        match self.canvas_background.as_str() {
            "auto" | "black" | "graphite" | "white" | "transparent" => {
                self.canvas_background.as_str()
            }
            _ => "auto",
        }
    }

    pub(crate) fn resolved_transparent_background(&self) -> bool {
        self.canvas_background_for_runtime() == "transparent"
    }

    pub(crate) fn desktop_preview_limit_mib(&self) -> u64 {
        self.desktop_preview_limit_mib
            .clamp(MIN_DESKTOP_PREVIEW_LIMIT_MIB, MAX_DESKTOP_PREVIEW_LIMIT_MIB)
    }

    pub(crate) fn desktop_preview_limit_bytes(&self) -> u64 {
        self.desktop_preview_limit_mib() * 1024 * 1024
    }

    pub(crate) fn theme_tokens(&self) -> Value {
        json!({
            "light": {
                "accent": codex_theme_color(&self.theme_light_accent, "#AF52DE", "#339cff"),
                "background": codex_theme_color(&self.theme_light_background, "#FFFFFF", "#ffffff"),
                "foreground": codex_theme_color(&self.theme_light_foreground, "#0D0D0D", "#1a1c1f"),
                "uiFont": self.theme_light_ui_font,
                "editorFont": self.theme_light_editor_font,
                "translucent": self.theme_light_translucent,
                "contrast": self.theme_light_contrast,
            },
            "dark": {
                "accent": codex_theme_color(&self.theme_dark_accent, "#AF52DE", "#339cff"),
                "background": self.theme_dark_background,
                "foreground": codex_theme_color(&self.theme_dark_foreground, "#FCFCFC", "#ffffff"),
                "uiFont": self.theme_dark_ui_font,
                "editorFont": self.theme_dark_editor_font,
                "translucent": self.theme_dark_translucent,
                "contrast": self.theme_dark_contrast,
            }
        })
    }
}

/// Appearance colours saved before the Codex theme were never customized, so the
/// viewer frames get the Codex default, as `codexThemeFromTokens` does for the shell.
fn codex_theme_color(value: &str, legacy: &str, fallback: &str) -> String {
    if value.trim().eq_ignore_ascii_case(legacy) {
        fallback.to_string()
    } else {
        value.to_string()
    }
}

fn default_system_font() -> String {
    "-apple-system-body, ui-sans-serif, -apple-system, system-ui, \"Segoe UI\", Helvetica, \"Apple Color Emoji\", Arial, sans-serif, \"Segoe UI Emoji\", \"Segoe UI Symbol\"".to_string()
}

fn default_desktop_preview_limit_mib() -> u64 {
    DEFAULT_DESKTOP_PREVIEW_LIMIT_MIB
}

fn default_light_accent() -> String {
    "#AF52DE".to_string()
}

fn default_light_background() -> String {
    "#FFFFFF".to_string()
}

fn default_light_foreground() -> String {
    "#0D0D0D".to_string()
}

fn default_light_translucent() -> f64 {
    30.0
}

fn default_light_contrast() -> f64 {
    20.0
}

fn default_dark_accent() -> String {
    "#AF52DE".to_string()
}

fn default_dark_background() -> String {
    "#111111".to_string()
}

fn default_dark_foreground() -> String {
    "#FCFCFC".to_string()
}

fn default_dark_translucent() -> f64 {
    20.0
}

fn default_dark_contrast() -> f64 {
    16.0
}

#[cfg(test)]
mod viewer_preferences_tests {
    use super::{
        default_dark_accent, default_dark_background, default_dark_contrast,
        default_dark_foreground, default_dark_translucent, default_light_accent,
        default_light_background, default_light_contrast, default_light_foreground,
        default_light_translucent, default_system_font, ViewerPreferences,
    };

    fn preferences(theme: &str, canvas_background: &str) -> ViewerPreferences {
        ViewerPreferences {
            theme: theme.to_string(),
            canvas_background: canvas_background.to_string(),
            renderer_mode: "auto".to_string(),
            molstar_style: "illustrative".to_string(),
            desktop_preview_limit_mib: super::default_desktop_preview_limit_mib(),
            theme_light_accent: default_light_accent(),
            theme_light_background: default_light_background(),
            theme_light_foreground: default_light_foreground(),
            theme_light_ui_font: default_system_font(),
            theme_light_editor_font: default_system_font(),
            theme_light_translucent: default_light_translucent(),
            theme_light_contrast: default_light_contrast(),
            theme_dark_accent: default_dark_accent(),
            theme_dark_background: default_dark_background(),
            theme_dark_foreground: default_dark_foreground(),
            theme_dark_ui_font: default_system_font(),
            theme_dark_editor_font: default_system_font(),
            theme_dark_translucent: default_dark_translucent(),
            theme_dark_contrast: default_dark_contrast(),
            viewer_defaults: Default::default(),
        }
    }

    #[test]
    fn preserves_auto_theme_for_runtime() {
        assert_eq!(preferences("auto", "auto").theme_for_runtime(), "auto");
        assert_eq!(preferences("light", "auto").theme_for_runtime(), "light");
        assert_eq!(preferences("weird", "auto").theme_for_runtime(), "auto");
    }

    #[test]
    fn preserves_auto_canvas_background_for_runtime() {
        assert_eq!(
            preferences("auto", "auto").canvas_background_for_runtime(),
            "auto"
        );
        assert_eq!(
            preferences("auto", "white").canvas_background_for_runtime(),
            "white"
        );
        assert_eq!(
            preferences("auto", "broken").canvas_background_for_runtime(),
            "auto"
        );
    }

    #[test]
    fn preserves_supported_molstar_styles_for_runtime() {
        let mut preferences = preferences("auto", "auto");
        for style in [
            "default",
            "illustrative",
            "illustrative-surface",
            "polymer-ligand",
            "cartoon",
            "ball-and-stick",
            "spacefill",
            "line",
            "molecular-surface",
            "blob-surface",
        ] {
            preferences.molstar_style = style.to_string();
            assert_eq!(preferences.resolved_molstar_style(), style);
        }

        preferences.molstar_style = "unsupported".to_string();
        assert_eq!(preferences.resolved_molstar_style(), "illustrative");
    }

    #[test]
    fn viewer_defaults_deserialize_flat_and_normalize_for_runtime() {
        let preferences: ViewerPreferences = serde_json::from_value(serde_json::json!({
            "theme": "auto", "canvasBackground": "auto", "rendererMode": "auto",
            "molstarStyle": "illustrative", "screenshotResolution": "full-hd",
            "screenshotFormat": "tiff", "screenshotTransparent": true,
            "gridViewMode": "table", "gridCardSize": 9000, "hydrogenDisplay": "all",
            "ligandCardContent": "molecule", "ligandCardDiagramStyle": "../moe",
            "ligandCardDisplay": "always", "quickLookGridCsv": false
        }))
        .unwrap();
        assert_eq!(
            preferences.viewer_defaults.runtime_config(),
            serde_json::json!({
                "screenshotResolution": "full-hd", "screenshotFormat": "png",
                "screenshotTransparent": true, "gridViewMode": "table",
                "gridCardRenderer": "rdkit", "gridCardSize": 360.0, "hydrogenDisplay": "all",
                "ligandCardContent": "molecule", "ligandCardDiagramStyle": "style-schrodinger",
                "ligandCardDisplay": "always"
            })
        );
        assert_eq!(
            preferences.viewer_defaults.quick_look_grid_support(),
            [
                ("gridPreviewSupportsSDF", true),
                ("gridPreviewSupportsSMILES", true),
                ("gridPreviewSupportsCSV", false),
                ("gridPreviewSupportsTSV", true),
            ]
        );
    }

    #[test]
    fn transparent_background_only_when_explicit() {
        assert!(preferences("auto", "transparent").resolved_transparent_background());
        assert!(!preferences("auto", "auto").resolved_transparent_background());
    }

    #[test]
    fn clamps_desktop_preview_limit_for_runtime() {
        let mut preferences = preferences("auto", "auto");
        preferences.desktop_preview_limit_mib = 2048;
        assert_eq!(preferences.desktop_preview_limit_mib(), 2048);
        preferences.desktop_preview_limit_mib = 0;
        assert_eq!(
            preferences.desktop_preview_limit_mib(),
            super::MIN_DESKTOP_PREVIEW_LIMIT_MIB
        );
        preferences.desktop_preview_limit_mib = 10_000;
        assert_eq!(
            preferences.desktop_preview_limit_mib(),
            super::MAX_DESKTOP_PREVIEW_LIMIT_MIB
        );
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenDocumentsResult {
    pub(crate) documents: Vec<ViewerDocument>,
    pub(crate) errors: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ViewerDocument {
    id: String,
    path: String,
    title: String,
    extension: String,
    renderer: String,
    runtime_path: String,
    #[serde(skip_serializing_if = "is_false")]
    runtime_deferred: bool,
    byte_count: u64,
    viewer_profile: String,
    #[serde(rename = "virtual", skip_serializing_if = "is_false")]
    is_virtual: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    docking_request: Option<DockingDocumentRequest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    open_claim_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery_path: Option<String>,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    recovery_state: Option<crate::commands::popout_scene::RecoverySource>,
}

impl ViewerDocument {
    /// Admission records source identity without parsing it or building assets.
    /// The mounted viewer prepares it through the ordinary open command.
    pub(crate) fn deferred_file(
        path: PathBuf,
        preferences: &ViewerPreferences,
    ) -> Result<Self, String> {
        let canonical = path
            .canonicalize_simplified()
            .map_err(|error| format!("{}: {error}", path.display()))?;
        let metadata = fs::metadata(&canonical).map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err(format!("{} is not a file", canonical.display()));
        }
        let extension = structure_path_extension(&canonical);
        let plan = preview_plan_for_extension(&extension, &preferences.renderer_mode)?;
        Ok(Self {
            id: stable_id(&canonical),
            path: canonical.to_string_lossy().to_string(),
            title: file_title(&canonical),
            extension,
            viewer_profile: if plan.renderer == "grid2d" {
                "grid"
            } else {
                "structure"
            }
            .to_string(),
            renderer: plan.renderer,
            runtime_path: String::new(),
            runtime_deferred: true,
            byte_count: metadata.len(),
            is_virtual: false,
            docking_request: None,
            open_claim_id: None,
            recovery_path: None,
            recovery_state: None,
        })
    }

    pub(crate) fn file_path(&self) -> Option<&Path> {
        (!self.is_virtual).then(|| Path::new(&self.path))
    }

    pub(crate) fn runtime_path(&self) -> Option<&Path> {
        (!self.runtime_path.is_empty()).then(|| Path::new(&self.runtime_path))
    }

    pub(crate) fn set_open_claim_id(&mut self, claim_id: String) {
        self.open_claim_id = Some(claim_id);
    }

    pub(crate) fn into_virtual(mut self) -> Self {
        self.is_virtual = true;
        self
    }

    pub(crate) fn virtual_structure(
        path: String,
        title: String,
        extension: String,
        renderer: String,
        runtime_path: String,
        byte_count: u64,
    ) -> Self {
        Self {
            id: stable_id(Path::new(&path)),
            path,
            title,
            extension,
            renderer,
            runtime_path,
            runtime_deferred: false,
            byte_count,
            viewer_profile: "structure".to_string(),
            is_virtual: true,
            docking_request: None,
            open_claim_id: None,
            recovery_path: None,
            recovery_state: None,
        }
    }
}

fn is_false(value: &bool) -> bool {
    !*value
}

pub(crate) fn open_document_for_window<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    path: PathBuf,
    preferences: &ViewerPreferences,
    reload_options: Option<&ViewerReloadOptions>,
) -> Result<ViewerDocument, String> {
    open_document_for_window_with_source_epoch(
        app,
        window_label,
        path,
        preferences,
        reload_options,
        None,
    )
}

pub(crate) fn open_document_for_window_with_source_epoch<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    path: PathBuf,
    preferences: &ViewerPreferences,
    reload_options: Option<&ViewerReloadOptions>,
    source_epoch: Option<&crate::commands::source_editing::SourceRegistrationEpoch>,
) -> Result<ViewerDocument, String> {
    open_document_with_grid_options_guarded(
        app,
        window_label,
        path,
        preferences,
        reload_options,
        &GridParseOptions::default(),
        source_epoch,
    )
}

#[cfg(test)]
pub(crate) fn open_document<R: Runtime>(
    app: &tauri::AppHandle<R>,
    path: PathBuf,
    preferences: &ViewerPreferences,
    reload_options: Option<&ViewerReloadOptions>,
) -> Result<ViewerDocument, String> {
    open_document_for_window(
        app,
        crate::windows::MAIN_WINDOW_LABEL,
        path,
        preferences,
        reload_options,
    )
}

pub(crate) fn open_document_with_grid_options<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    path: PathBuf,
    preferences: &ViewerPreferences,
    reload_options: Option<&ViewerReloadOptions>,
    grid_options: &GridParseOptions,
) -> Result<ViewerDocument, String> {
    open_document_with_grid_options_guarded(
        app,
        window_label,
        path,
        preferences,
        reload_options,
        grid_options,
        None,
    )
}

fn open_document_with_grid_options_guarded<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    path: PathBuf,
    preferences: &ViewerPreferences,
    reload_options: Option<&ViewerReloadOptions>,
    grid_options: &GridParseOptions,
    source_epoch: Option<&crate::commands::source_editing::SourceRegistrationEpoch>,
) -> Result<ViewerDocument, String> {
    let started = SystemTime::now();
    let trace_document_id = stable_id(&path);
    let trace_extension = structure_path_extension(&path);
    let mut lifecycle = PreviewLifecycle::default();
    let _ = lifecycle.transition(PreviewLifecycleState::Created);
    let _ = append_preview_trace(
        app,
        PreviewTraceEvent {
            document_id: &trace_document_id,
            state: PreviewLifecycleState::Created,
            subsystem: PreviewSubsystem::Desktop,
            source_extension: Some(&trace_extension),
            renderer: None,
            runtime_path: None,
            elapsed_ms: Some(0),
            error_code: None,
            message: Some("open_document"),
        },
    );

    let recovery_source = crate::commands::popout_scene::recovery_source(app, &path)?;
    let recovery_path = path.to_string_lossy().into_owned();
    let result = open_document_with_grid_options_inner(
        app,
        window_label,
        path,
        preferences,
        reload_options,
        grid_options,
        source_epoch,
    )
    .map(|mut document| {
        if let Some(source) = recovery_source {
            document.id = stable_id(&source.source_path);
            document.path = source.source_path.to_string_lossy().into_owned();
            document.title = file_title(&source.source_path);
            document.extension = structure_path_extension(&source.source_path);
            document.recovery_path = Some(recovery_path);
            document.recovery_state = Some(source);
        }
        document
    });
    match &result {
        Ok(document) => {
            let _ = lifecycle.transition(PreviewLifecycleState::Completed);
            let runtime_path = Path::new(&document.runtime_path);
            let _ = append_preview_trace(
                app,
                PreviewTraceEvent {
                    document_id: &document.id,
                    state: PreviewLifecycleState::Completed,
                    subsystem: PreviewSubsystem::Desktop,
                    source_extension: Some(&document.extension),
                    renderer: Some(&document.renderer),
                    runtime_path: Some(runtime_path),
                    elapsed_ms: Some(elapsed_ms(started)),
                    error_code: None,
                    message: Some("preview runtime created"),
                },
            );
        }
        Err(error) => {
            let _ = lifecycle.transition(PreviewLifecycleState::Failed);
            let _ = append_preview_trace(
                app,
                PreviewTraceEvent {
                    document_id: &trace_document_id,
                    state: PreviewLifecycleState::Failed,
                    subsystem: PreviewSubsystem::Desktop,
                    source_extension: Some(&trace_extension),
                    renderer: None,
                    runtime_path: None,
                    elapsed_ms: Some(elapsed_ms(started)),
                    error_code: Some(preview_error_code(error)),
                    message: Some(error),
                },
            );
        }
    }
    result
}

fn open_document_with_grid_options_inner<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    path: PathBuf,
    preferences: &ViewerPreferences,
    reload_options: Option<&ViewerReloadOptions>,
    grid_options: &GridParseOptions,
    source_epoch: Option<&crate::commands::source_editing::SourceRegistrationEpoch>,
) -> Result<ViewerDocument, String> {
    let canonical = path
        .canonicalize_simplified()
        .map_err(|err| format!("{}: {err}", path.display()))?;
    let metadata = fs::metadata(&canonical).map_err(|err| err.to_string())?;
    if !metadata.is_file() {
        return Err(format!("{} is not a file", canonical.display()));
    }
    let extension = structure_path_extension(&canonical);
    // Checked before the size guards: `clickme.dtr` is an empty pointer file and
    // the trajectory is read frame by frame, never whole.
    let desmond_preview_error =
        match open_desmond_trajectory_document(app, &canonical, &extension, preferences) {
            Some(Ok(document)) => return Ok(document),
            Some(Err(error)) => Some(error),
            None => None,
        };
    let requested_renderer = normalize_renderer_mode(&preferences.renderer_mode);
    let is_sdf = matches!(extension.as_str(), "sd" | "sdf");
    let streamed_table = matches!(
        extension.as_str(),
        "csv" | "tsv" | "smi" | "smiles" | "dwar"
    );
    let should_use_viewer_for_sdf =
        crate::commands::popout_scene::sheet_checkpoint(app, &canonical)?.is_some()
            || (is_sdf
                && reload_options.is_some()
                && (requested_renderer == "molstar" || requested_renderer == "xyzrender-external"));
    let desktop_limit = preferences.desktop_preview_limit_bytes();
    let indexed_coordinates = matches!(extension.as_str(), "dcd" | "xtc" | "trr");
    if metadata.len() > desktop_limit
        && !indexed_coordinates
        && ((!is_sdf && !streamed_table) || should_use_viewer_for_sdf)
    {
        return Err(format!(
            "{} is larger than the {} MiB desktop preview limit",
            canonical.display(),
            preferences.desktop_preview_limit_mib()
        ));
    }
    if metadata.len() == 0 {
        return Err(format!("{} is empty", canonical.display()));
    }
    if let Some(bundle) = resolve_molstar_md_file_bundle(&canonical, &extension) {
        return open_md_trajectory_document(app, bundle, preferences);
    }
    if let Some(bundle) = resolve_synthetic_md_file_bundle(app, &canonical, &extension) {
        return open_md_trajectory_document(app, bundle?, preferences);
    }
    let uses_bounded_maestro_preview =
        is_maestro_preview_extension(&extension) && metadata.len() > MAX_STRUCTURE_FILE_SIZE;
    let document_id = stable_id(&canonical);
    let title = file_title(&canonical);
    let mut preloaded_sdf_data = None;
    if (is_sdf || streamed_table) && !should_use_viewer_for_sdf {
        // Small SDFs still need the ordinary single-molecule fallback. Feeding
        // them through the strict streaming collection parser first would make
        // a valid molecule with a large property block fail the 512 KiB
        // collection-record guard before we could discover that it is not a
        // collection. Large sources and sources beyond the configured preview
        // budget stay file-backed and are never read wholesale.
        let grid_source = if is_sdf
            && metadata.len() <= MAX_STRUCTURE_FILE_SIZE
            && metadata.len() <= desktop_limit
        {
            preloaded_sdf_data = Some(fs::read(&canonical).map_err(|error| error.to_string())?);
            preloaded_sdf_data.as_deref()
        } else {
            None
        };
        let runtime_document_id = crate::windows::runtime_document_id(window_label, &document_id);
        if let Some(runtime_path) = create_grid_runtime_with_options(
            app,
            &document_id,
            &runtime_document_id,
            &canonical,
            &extension,
            grid_source,
            metadata.len(),
            preferences,
            grid_options,
            source_epoch,
        )? {
            return Ok(ViewerDocument {
                id: document_id.clone(),
                path: canonical.to_string_lossy().to_string(),
                title,
                extension,
                renderer: "grid2d".to_string(),
                runtime_path: runtime_path.to_string_lossy().to_string(),
                runtime_deferred: false,
                byte_count: metadata.len(),
                viewer_profile: "grid".to_string(),
                is_virtual: false,
                docking_request: None,
                open_claim_id: None,
                recovery_path: None,
                recovery_state: None,
            });
        }
        // A single SDF is intentionally a Mol* document unless Grid was
        // requested explicitly. It is safe to fall back only while the source
        // still fits the normal preview budget; a giant one-record SDF must not
        // re-enter the full-file read path.
        if metadata.len() > desktop_limit {
            return Err(format!(
                "{} is larger than the {} MiB desktop preview limit and does not contain a molecule collection",
                canonical.display(),
                preferences.desktop_preview_limit_mib()
            ));
        }
    }
    let data = if uses_bounded_maestro_preview {
        read_file_prefix(&canonical, MAESTRO_PREVIEW_READ_LIMIT)?
    } else if let Some(data) = preloaded_sdf_data {
        data
    } else {
        fs::read(&canonical).map_err(|err| err.to_string())?
    };
    let standalone_lammps_preview_data = if is_lammps_data_extension(&extension) {
        converted_data_from_text(&data, &extension, &title)
    } else {
        None
    };
    if is_standalone_md_topology_extension(&extension)
        && resolve_md_file_bundle(&canonical, &extension).is_none()
        && standalone_lammps_preview_data.is_none()
    {
        return Err(format!(
            "{} is a topology file and does not contain standalone molecular coordinates",
            canonical.display()
        ));
    }
    let preview_plan = preview_plan_for_extension(&extension, requested_renderer).ok();
    let should_prepare_maestro_preview = is_maestro_preview_extension(&extension)
        && (uses_bounded_maestro_preview
            || preview_plan.as_ref().map(|plan| plan.renderer.as_str())
                != Some("xyzrender-external"));
    let maestro_preview_data = if should_prepare_maestro_preview {
        converted_data_from_text(&data, &extension, &title)
    } else {
        None
    };
    if uses_bounded_maestro_preview && maestro_preview_data.is_none() {
        let mut message = format!(
            "{} is larger than the normal preview limit and no Maestro atom table could be extracted from the first 64 MB",
            canonical.display()
        );
        if let Some(error) = desmond_preview_error {
            message.push_str(&format!(
                "; Desmond trajectory preview also failed: {error}"
            ));
        }
        return Err(message);
    }
    // SDF already took the streaming Grid path above. If it returned `None`,
    // this is a single molecule and should proceed directly to its viewer
    // fallback instead of rebuilding and reparsing the same Grid runtime.
    if !is_sdf && !should_use_viewer_for_sdf {
        let runtime_document_id = crate::windows::runtime_document_id(window_label, &document_id);
        if let Some(runtime_path) = create_grid_runtime_with_options(
            app,
            &document_id,
            &runtime_document_id,
            &canonical,
            &extension,
            Some(&data),
            metadata.len(),
            preferences,
            grid_options,
            source_epoch,
        )? {
            return Ok(ViewerDocument {
                id: document_id.clone(),
                path: canonical.to_string_lossy().to_string(),
                title: file_title(&canonical),
                extension,
                renderer: "grid2d".to_string(),
                runtime_path: runtime_path.to_string_lossy().to_string(),
                runtime_deferred: false,
                byte_count: metadata.len(),
                viewer_profile: "grid".to_string(),
                is_virtual: false,
                docking_request: None,
                open_claim_id: None,
                recovery_path: None,
                recovery_state: None,
            });
        }
    }
    if grid_requires_preview(&extension) {
        return Err(format!(
            "{} does not contain supported molecule grid records",
            canonical.display()
        ));
    }

    let pharmacophore_preview_data = if matches!(extension.as_str(), "ph4" | "json") {
        converted_data_from_text(&data, &extension, &title)
    } else {
        None
    };
    let runtime_extension = pharmacophore_preview_data
        .as_ref()
        .map(|preview| preview.extension)
        .or_else(|| {
            maestro_preview_data
                .as_ref()
                .map(|preview| preview.extension)
        })
        .or_else(|| {
            standalone_lammps_preview_data
                .as_ref()
                .map(|preview| preview.extension)
        })
        .unwrap_or(extension.as_str());
    let runtime_data = pharmacophore_preview_data
        .as_ref()
        .map(|preview| preview.data.as_slice())
        .or_else(|| {
            maestro_preview_data
                .as_ref()
                .map(|preview| preview.data.as_slice())
        })
        .or_else(|| {
            standalone_lammps_preview_data
                .as_ref()
                .map(|preview| preview.data.as_slice())
        })
        .unwrap_or(&data);
    let format = format_for_data(runtime_extension, runtime_data)?;
    let requested_renderer_for_document = if pharmacophore_preview_data.is_some()
        || maestro_preview_data.is_some()
        || standalone_lammps_preview_data.is_some()
    {
        "molstar"
    } else if matches!(extension.as_str(), "sd" | "sdf") && reload_options.is_none() {
        default_renderer_mode_for_document(&extension, requested_renderer, reload_options)
    } else if let Some(preview_plan) = preview_plan.as_ref() {
        preview_plan.renderer.as_str()
    } else {
        default_renderer_mode_for_document(&extension, requested_renderer, reload_options)
    };
    // Periodic extended XYZ opens in Mol* like every other structure, matching
    // browser-dev and the hosted widget. The xyzrender view that draws the
    // Lattice cell stays one "Open As" away.
    let renderer = resolve_renderer(&format, requested_renderer_for_document);
    let runtime = create_runtime(
        app,
        &canonical,
        runtime_extension,
        &format,
        &renderer,
        runtime_data,
        preferences,
        reload_options,
    )?;
    Ok(ViewerDocument {
        id: document_id,
        path: canonical.to_string_lossy().to_string(),
        title,
        extension,
        renderer: runtime.renderer,
        runtime_path: runtime.path.to_string_lossy().to_string(),
        runtime_deferred: false,
        byte_count: metadata.len(),
        viewer_profile: runtime.viewer_profile,
        is_virtual: false,
        docking_request: None,
        open_claim_id: None,
        recovery_path: None,
        recovery_state: None,
    })
}

fn is_maestro_preview_extension(extension: &str) -> bool {
    matches!(extension, "cms" | "mae" | "maegz")
}

fn is_lammps_data_extension(extension: &str) -> bool {
    matches!(extension, "data" | "lammps" | "lmp")
}

/// Opens a Desmond CMS/DTR pair as a Mol* trajectory of the full system.
///
/// Returns `None` for anything that is not a Desmond pair, and an error when the
/// pair exists but cannot be converted, so the caller can fall back to the static
/// CMS structure.
fn open_desmond_trajectory_document<R: Runtime>(
    app: &tauri::AppHandle<R>,
    path: &Path,
    extension: &str,
    preferences: &ViewerPreferences,
) -> Option<Result<ViewerDocument, String>> {
    let bundle = resolve_desmond_file_bundle(path, extension)?;
    let attachment = |role: StructureAttachmentRole| {
        bundle
            .attachments
            .iter()
            .find(|attachment| attachment.role == role)
            .map(|attachment| attachment.path.clone())
    };
    let (Some(cms), Some(trj_dir)) = (
        attachment(StructureAttachmentRole::Topology),
        attachment(StructureAttachmentRole::Trajectory),
    ) else {
        return None;
    };
    Some(
        super::trajectory::prepare_desmond(app, &cms, &trj_dir).and_then(
            |(topology, indexed, first_frame)| {
                let source = DockingRuntimeSource {
                    path: cms.to_string_lossy().to_string(),
                    label: file_title(&cms),
                    extension: "dtr".into(),
                    format: "dcd".into(),
                    binary: true,
                    byte_count: indexed.source_byte_count as usize,
                    data: first_frame,
                    synthetic: false,
                    indexed_trajectory: Some(indexed),
                };
                open_md_trajectory_with_source(
                    app,
                    StructureFileBundle {
                        kind: StructureBundleKind::Md,
                        // Opening `clickme.dtr` shows the run under its CMS name.
                        primary_path: bundle.primary_path.clone(),
                        input_path: bundle.primary_path.clone(),
                        attachments: vec![
                            StructureAttachment {
                                role: StructureAttachmentRole::Topology,
                                path: topology,
                            },
                            StructureAttachment {
                                role: StructureAttachmentRole::Trajectory,
                                path: trj_dir,
                            },
                        ],
                    },
                    preferences,
                    Some(source),
                )
            },
        ),
    )
}

fn resolve_structure_file_bundle(path: &Path, extension: &str) -> StructureFileBundle {
    resolve_desmond_file_bundle(path, extension)
        .or_else(|| resolve_md_file_bundle(path, extension))
        .unwrap_or_else(|| StructureFileBundle {
            kind: StructureBundleKind::Single,
            primary_path: path.to_path_buf(),
            input_path: path.to_path_buf(),
            attachments: Vec::new(),
        })
}

pub(crate) fn document_identity_path(path: &Path) -> PathBuf {
    // A Desmond pointer opens under its CMS identity. Resolve it before source
    // reservations and provisional claims, not only after trajectory conversion.
    if structure_path_extension(path) == "dtr" {
        if let Some(bundle) = resolve_desmond_file_bundle(path, "dtr") {
            return bundle
                .primary_path
                .canonicalize_simplified()
                .unwrap_or(bundle.primary_path);
        }
    }
    path.to_path_buf()
}

pub(crate) fn companion_paths_for_open_path(path: &Path, extension: &str) -> Vec<PathBuf> {
    let bundle = resolve_structure_file_bundle(path, extension);
    let mut paths = Vec::new();
    if let Some(companion) = visual_coordinate_companion_for_topology(path, extension) {
        paths.push(companion);
    }
    if bundle.kind == StructureBundleKind::Single
        || resolve_molstar_md_file_bundle(path, extension).is_some()
    {
        return paths;
    }
    for candidate in std::iter::once(bundle.primary_path).chain(
        bundle
            .attachments
            .into_iter()
            .map(|attachment| attachment.path),
    ) {
        if candidate != path && candidate.is_file() && !paths.iter().any(|seen| seen == &candidate)
        {
            paths.push(candidate);
        }
    }
    paths
}

fn visual_coordinate_companion_for_topology(path: &Path, extension: &str) -> Option<PathBuf> {
    if !is_standalone_md_topology_extension(extension) {
        return None;
    }
    let base = path.with_extension("");
    MD_VISUAL_COORDINATE_COMPANION_EXTENSIONS
        .iter()
        .map(|candidate| base.with_extension(candidate))
        .find(|candidate| candidate.is_file())
}

fn is_standalone_md_topology_extension(extension: &str) -> bool {
    STANDALONE_MD_TOPOLOGY_EXTENSIONS.contains(&extension)
}

fn resolve_desmond_file_bundle(path: &Path, extension: &str) -> Option<StructureFileBundle> {
    match extension {
        "cms" => {
            let parent = path.parent()?;
            for base in candidate_desmond_bases(path) {
                let trj_dir = parent.join(format!("{base}_trj"));
                if !trj_dir.is_dir() {
                    continue;
                }
                let clickme = trj_dir.join("clickme.dtr");
                let mut attachments = vec![
                    StructureAttachment {
                        role: StructureAttachmentRole::Topology,
                        path: path.to_path_buf(),
                    },
                    StructureAttachment {
                        role: StructureAttachmentRole::Trajectory,
                        path: trj_dir,
                    },
                ];
                if clickme.is_file() {
                    attachments.push(StructureAttachment {
                        role: StructureAttachmentRole::TrajectoryPointer,
                        path: clickme,
                    });
                }
                return Some(StructureFileBundle {
                    kind: StructureBundleKind::Desmond,
                    primary_path: path.to_path_buf(),
                    input_path: path.to_path_buf(),
                    attachments,
                });
            }
            None
        }
        "dtr" => {
            let trj_dir = path.parent()?;
            let base = trj_dir
                .file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.strip_suffix("_trj").unwrap_or(value).to_string())?;
            if !trj_dir.is_dir() {
                return None;
            }
            let mut candidates = Vec::new();
            for candidate_base in candidate_desmond_base_names(&base) {
                if let Some(parent) = trj_dir.parent() {
                    candidates.push(parent.join(format!("{candidate_base}-out.cms")));
                    candidates.push(parent.join(format!("{candidate_base}.cms")));
                }
            }
            let cms_path = candidates
                .into_iter()
                .find(|candidate| candidate.is_file())?;
            Some(StructureFileBundle {
                kind: StructureBundleKind::Desmond,
                primary_path: cms_path.clone(),
                input_path: path.to_path_buf(),
                attachments: vec![
                    StructureAttachment {
                        role: StructureAttachmentRole::Topology,
                        path: cms_path,
                    },
                    StructureAttachment {
                        role: StructureAttachmentRole::Trajectory,
                        path: trj_dir.to_path_buf(),
                    },
                    StructureAttachment {
                        role: StructureAttachmentRole::TrajectoryPointer,
                        path: path.to_path_buf(),
                    },
                ],
            })
        }
        _ => None,
    }
}

fn resolve_md_file_bundle(path: &Path, extension: &str) -> Option<StructureFileBundle> {
    let base = path.with_extension("");
    if MD_COORDINATE_EXTENSIONS.contains(&extension) {
        let topology = MD_TOPOLOGY_EXTENSIONS
            .iter()
            .map(|candidate| base.with_extension(candidate))
            .find(|candidate| candidate.is_file())
            .or_else(|| conventional_md_topology_companion(path))?;
        return Some(StructureFileBundle {
            kind: StructureBundleKind::Md,
            primary_path: topology.clone(),
            input_path: path.to_path_buf(),
            attachments: vec![
                StructureAttachment {
                    role: StructureAttachmentRole::Topology,
                    path: topology,
                },
                StructureAttachment {
                    role: StructureAttachmentRole::Trajectory,
                    path: path.to_path_buf(),
                },
            ],
        });
    }
    if MD_TOPOLOGY_EXTENSIONS.contains(&extension) {
        let trajectory = MD_COORDINATE_EXTENSIONS
            .iter()
            .map(|candidate| base.with_extension(candidate))
            .find(|candidate| candidate.is_file())?;
        return Some(StructureFileBundle {
            kind: StructureBundleKind::Md,
            primary_path: path.to_path_buf(),
            input_path: path.to_path_buf(),
            attachments: vec![
                StructureAttachment {
                    role: StructureAttachmentRole::Topology,
                    path: path.to_path_buf(),
                },
                StructureAttachment {
                    role: StructureAttachmentRole::Trajectory,
                    path: trajectory,
                },
            ],
        });
    }
    None
}

/// Pairs a sibling-less trajectory with a topology derived from its own header.
///
/// Only reached once [`resolve_molstar_md_file_bundle`] has failed to find a real
/// topology, so a trajectory that ships with one is never affected.
fn resolve_synthetic_md_file_bundle<R: Runtime>(
    app: &tauri::AppHandle<R>,
    path: &Path,
    extension: &str,
) -> Option<Result<StructureFileBundle, String>> {
    if !SYNTHETIC_TOPOLOGY_EXTENSIONS.contains(&extension) {
        return None;
    }
    Some(
        synthetic_topology_for_trajectory(app, path).map(|topology| StructureFileBundle {
            kind: StructureBundleKind::MdSynthetic,
            primary_path: topology.clone(),
            input_path: path.to_path_buf(),
            attachments: vec![
                StructureAttachment {
                    role: StructureAttachmentRole::Topology,
                    path: topology,
                },
                StructureAttachment {
                    role: StructureAttachmentRole::Trajectory,
                    path: path.to_path_buf(),
                },
            ],
        }),
    )
}

fn conventional_md_topology_companion(path: &Path) -> Option<PathBuf> {
    let parent = path.parent()?;
    CONVENTIONAL_MD_TOPOLOGY_STEMS.iter().find_map(|stem| {
        MD_TOPOLOGY_EXTENSIONS
            .iter()
            .map(|extension| parent.join(format!("{stem}.{extension}")))
            .find(|candidate| candidate.is_file())
    })
}

fn resolve_molstar_md_file_bundle(path: &Path, extension: &str) -> Option<StructureFileBundle> {
    let bundle = resolve_md_file_bundle(path, extension)?;
    let topology_supported = bundle.attachments.iter().any(|attachment| {
        attachment.role == StructureAttachmentRole::Topology
            && MOLSTAR_MD_MODEL_EXTENSIONS
                .contains(&structure_path_extension(&attachment.path).as_str())
    });
    let trajectory_supported = bundle.attachments.iter().any(|attachment| {
        attachment.role == StructureAttachmentRole::Trajectory
            && MOLSTAR_MD_COORDINATE_EXTENSIONS
                .contains(&structure_path_extension(&attachment.path).as_str())
    });
    (topology_supported && trajectory_supported).then_some(bundle)
}

fn open_md_trajectory_document<R: Runtime>(
    app: &tauri::AppHandle<R>,
    bundle: StructureFileBundle,
    preferences: &ViewerPreferences,
) -> Result<ViewerDocument, String> {
    open_md_trajectory_with_source(app, bundle, preferences, None)
}

fn open_md_trajectory_with_source<R: Runtime>(
    app: &tauri::AppHandle<R>,
    bundle: StructureFileBundle,
    preferences: &ViewerPreferences,
    prepared_source: Option<DockingRuntimeSource>,
) -> Result<ViewerDocument, String> {
    let topology_path = bundle
        .attachments
        .iter()
        .find(|attachment| attachment.role == StructureAttachmentRole::Topology)
        .map(|attachment| attachment.path.as_path())
        .ok_or_else(|| "MD trajectory bundle is missing its topology.".to_string())?;
    let trajectory_path = bundle
        .attachments
        .iter()
        .find(|attachment| attachment.role == StructureAttachmentRole::Trajectory)
        .map(|attachment| attachment.path.as_path())
        .ok_or_else(|| "MD trajectory bundle is missing its coordinates.".to_string())?;
    let mut topology_source = read_docking_source(&topology_path.to_string_lossy())?;
    topology_source.synthetic = bundle.kind == StructureBundleKind::MdSynthetic;
    let trajectory_source = match prepared_source {
        Some(source) => source,
        None => read_trajectory_source(app, &trajectory_path.to_string_lossy())?,
    };
    let document_id = stable_id(&bundle.input_path);
    let title = file_title(&bundle.input_path);
    let extension = structure_path_extension(&bundle.input_path);
    let byte_count = topology_source.byte_count as u64 + trajectory_source.byte_count as u64;
    let docking_request = DockingDocumentRequest {
        receptor_path: topology_source.path.clone(),
        ligand_paths: vec![trajectory_source.path.clone()],
        active_pose: None,
        scene_mode: None,
        pose_mode: None,
        synthetic_topology: topology_source.synthetic,
    };
    let runtime = create_docking_runtime(
        app,
        &document_id,
        &title,
        topology_source,
        vec![trajectory_source],
        None,
        None,
        None,
        preferences,
    )?;
    Ok(ViewerDocument {
        id: document_id,
        path: bundle.input_path.to_string_lossy().to_string(),
        title,
        extension,
        renderer: runtime.renderer,
        runtime_path: runtime.path.to_string_lossy().to_string(),
        runtime_deferred: false,
        byte_count,
        viewer_profile: runtime.viewer_profile,
        is_virtual: false,
        docking_request: Some(docking_request),
        open_claim_id: None,
        recovery_path: None,
        recovery_state: None,
    })
}

fn candidate_desmond_bases(path: &Path) -> Vec<String> {
    let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
        return Vec::new();
    };
    candidate_desmond_base_names(stem)
}

fn candidate_desmond_base_names(stem: &str) -> Vec<String> {
    let mut bases = vec![stem.to_string()];
    for suffix in ["-out", "_out", "-in", "_in"] {
        if let Some(base) = stem.strip_suffix(suffix) {
            if !base.is_empty() && !bases.iter().any(|value| value == base) {
                bases.push(base.to_string());
            }
        }
    }
    for base in bases.clone() {
        let normalized = base.replace("_replica_", "_replica");
        if !normalized.is_empty() && !bases.iter().any(|value| value == &normalized) {
            bases.push(normalized);
        }
        let normalized = base.replace("replica_", "replica");
        if !normalized.is_empty() && !bases.iter().any(|value| value == &normalized) {
            bases.push(normalized);
        }
    }
    bases
}

fn read_file_prefix(path: &PathBuf, max_bytes: u64) -> Result<Vec<u8>, String> {
    let mut file = File::open(path).map_err(|err| err.to_string())?;
    let mut data = Vec::with_capacity(max_bytes.min(usize::MAX as u64) as usize);
    file.by_ref()
        .take(max_bytes)
        .read_to_end(&mut data)
        .map_err(|err| err.to_string())?;
    Ok(data)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DockingDocumentRequest {
    receptor_path: String,
    ligand_paths: Vec<String>,
    active_pose: Option<usize>,
    scene_mode: Option<String>,
    #[serde(default)]
    pose_mode: Option<String>,
    /// Set when `receptor_path` points at a topology Burette derived from the
    /// trajectory rather than one the user supplied. Never sent by the frontend,
    /// which is why it defaults.
    #[serde(default)]
    synthetic_topology: bool,
}

pub(crate) fn open_docking_document<R: Runtime>(
    app: &tauri::AppHandle<R>,
    request: DockingDocumentRequest,
    preferences: &ViewerPreferences,
) -> Result<ViewerDocument, String> {
    let receptor_path = renderable_docking_receptor_path(&request.receptor_path);
    let receptor = read_docking_source(&receptor_path)?;
    let ligands = request
        .ligand_paths
        .iter()
        .map(|path| {
            if request.scene_mode.is_none() && request.ligand_paths.len() == 1 {
                read_trajectory_source(app, path)
            } else {
                read_docking_source(path)
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    if ligands.is_empty() {
        return Err("Choose at least one ligand or pose file for docking view".to_string());
    }
    let source_id = format!(
        "docking:{}:{}",
        receptor.path,
        ligands
            .iter()
            .map(|ligand| ligand.path.as_str())
            .collect::<Vec<_>>()
            .join("|")
    );
    let document_id = stable_id(PathBuf::from(&source_id).as_path());
    let scene_mode = normalized_docking_scene_mode(request.scene_mode.as_deref());
    let is_trajectory = scene_mode.is_none()
        && ligands
            .iter()
            .all(|ligand| is_coordinate_trajectory_format(&ligand.format));
    let pose_mode = if is_trajectory {
        None
    } else {
        normalized_docking_pose_mode(request.pose_mode.as_deref())
    };
    let title = if is_trajectory {
        format!(
            "Trajectory: {} + {} segment{}",
            receptor.label,
            ligands.len(),
            if ligands.len() == 1 { "" } else { "s" }
        )
    } else if scene_mode.is_some() {
        format!(
            "Mol* scene: {} + {} more structure{}",
            receptor.label,
            ligands.len(),
            if ligands.len() == 1 { "" } else { "s" }
        )
    } else {
        format!(
            "Docking: {} + {} ligand{}",
            receptor.label,
            ligands.len(),
            if ligands.len() == 1 { "" } else { "s" }
        )
    };
    let byte_count = receptor.byte_count as u64
        + ligands
            .iter()
            .map(|ligand| ligand.byte_count as u64)
            .sum::<u64>();
    let docking_request = DockingDocumentRequest {
        receptor_path: receptor.path.clone(),
        ligand_paths: ligands.iter().map(|ligand| ligand.path.clone()).collect(),
        active_pose: request.active_pose,
        scene_mode: scene_mode.map(str::to_string),
        pose_mode: pose_mode.map(str::to_string),
        synthetic_topology: false,
    };
    let runtime = create_docking_runtime(
        app,
        &document_id,
        &title,
        receptor,
        ligands,
        request.active_pose,
        scene_mode,
        pose_mode,
        preferences,
    )?;
    Ok(ViewerDocument {
        id: document_id.clone(),
        path: format!("burette-docking://{document_id}"),
        title,
        extension: "docking".to_string(),
        renderer: runtime.renderer,
        runtime_path: runtime.path.to_string_lossy().to_string(),
        runtime_deferred: false,
        byte_count,
        viewer_profile: runtime.viewer_profile,
        is_virtual: true,
        docking_request: Some(docking_request),
        open_claim_id: None,
        recovery_path: None,
        recovery_state: None,
    })
}

fn is_coordinate_trajectory_format(format: &str) -> bool {
    matches!(
        format,
        "xtc" | "trr" | "dcd" | "nctraj" | "nc" | "ncdf" | "netcdf" | "ncrst" | "lammpstrj"
    )
}

fn renderable_docking_receptor_path(path: &str) -> String {
    let requested = PathBuf::from(path);
    let canonical = requested.canonicalize_simplified().unwrap_or(requested);
    let extension = structure_path_extension(&canonical);
    if extension == "tpr" {
        if let Some(companion) = visual_coordinate_companion_for_topology(&canonical, &extension) {
            return companion.to_string_lossy().to_string();
        }
    }
    canonical.to_string_lossy().to_string()
}

fn normalized_docking_scene_mode(value: Option<&str>) -> Option<&'static str> {
    match value {
        Some("structureAll") => Some("structureAll"),
        Some("structurePoses") => Some("structurePoses"),
        _ => None,
    }
}

fn normalized_docking_pose_mode(value: Option<&str>) -> Option<&'static str> {
    match value {
        Some("all") => Some("all"),
        Some("single") => Some("single"),
        _ => None,
    }
}

fn read_docking_source(path: &str) -> Result<DockingRuntimeSource, String> {
    let canonical = PathBuf::from(path)
        .canonicalize_simplified()
        .map_err(|err| format!("{path}: {err}"))?;
    let metadata = fs::metadata(&canonical).map_err(|err| err.to_string())?;
    if !metadata.is_file() {
        return Err(format!("{} is not a file", canonical.display()));
    }
    if metadata.len() > MAX_STRUCTURE_FILE_SIZE {
        return Err(format!(
            "{} is larger than the 75 MB preview limit",
            canonical.display()
        ));
    }
    let data = fs::read(&canonical).map_err(|err| err.to_string())?;
    if data.is_empty() {
        return Err(format!("{} is empty", canonical.display()));
    }
    let extension = structure_path_extension(&canonical);
    let format = format_for_data(&extension, &data)?;
    let label = file_title(&canonical);
    if format.external_only {
        let converted = converted_data_from_text(&data, &extension, &label).ok_or_else(|| {
            format!(
                "{} cannot be added to Mol* docking view because it needs xyzrender conversion",
                canonical.display()
            )
        })?;
        return Ok(DockingRuntimeSource {
            path: canonical.to_string_lossy().to_string(),
            label,
            extension,
            format: converted.extension.to_string(),
            binary: false,
            data: converted.data,
            byte_count: metadata.len() as usize,
            synthetic: false,
            indexed_trajectory: None,
        });
    }
    Ok(DockingRuntimeSource {
        path: canonical.to_string_lossy().to_string(),
        label,
        extension,
        format: format.molstar_format,
        binary: format.is_binary,
        data,
        byte_count: metadata.len() as usize,
        synthetic: false,
        indexed_trajectory: None,
    })
}

fn read_trajectory_source<R: Runtime>(
    app: &tauri::AppHandle<R>,
    path: &str,
) -> Result<DockingRuntimeSource, String> {
    let canonical = PathBuf::from(path)
        .canonicalize_simplified()
        .map_err(|error| error.to_string())?;
    let extension = structure_path_extension(&canonical);
    if let Some(bundle) = resolve_desmond_file_bundle(&canonical, &extension) {
        let cms = bundle
            .attachments
            .iter()
            .find(|item| item.role == StructureAttachmentRole::Topology)
            .ok_or("Desmond topology is missing.")?;
        let trj = bundle
            .attachments
            .iter()
            .find(|item| item.role == StructureAttachmentRole::Trajectory)
            .ok_or("Desmond trajectory is missing.")?;
        let (_, indexed, data) = super::trajectory::prepare_desmond(app, &cms.path, &trj.path)?;
        return Ok(DockingRuntimeSource {
            path: canonical.to_string_lossy().to_string(),
            label: file_title(&canonical),
            extension: "dtr".into(),
            format: "dcd".into(),
            binary: true,
            byte_count: indexed.source_byte_count as usize,
            data,
            synthetic: false,
            indexed_trajectory: Some(indexed),
        });
    }
    if !matches!(extension.as_str(), "dcd" | "xtc" | "trr") {
        return read_docking_source(path);
    }
    let (indexed, first_frame) = super::trajectory::prepare(app, &canonical)?;
    Ok(DockingRuntimeSource {
        path: canonical.to_string_lossy().to_string(),
        label: file_title(&canonical),
        extension: extension.clone(),
        format: extension,
        binary: true,
        data: first_frame,
        byte_count: fs::metadata(&canonical)
            .map_err(|error| error.to_string())?
            .len() as usize,
        synthetic: false,
        indexed_trajectory: Some(indexed),
    })
}

fn default_renderer_mode_for_document<'a>(
    extension: &str,
    requested_renderer: &'a str,
    reload_options: Option<&ViewerReloadOptions>,
) -> &'a str {
    if matches!(extension, "sd" | "sdf")
        && requested_renderer == "xyzrender-external"
        && reload_options.is_none()
    {
        return "molstar";
    }
    requested_renderer
}

#[cfg(test)]
pub(crate) mod document_open_tests {
    use super::{
        default_dark_accent, default_dark_background, default_dark_contrast,
        default_dark_foreground, default_dark_translucent, default_light_accent,
        default_light_background, default_light_contrast, default_light_foreground,
        default_light_translucent, default_system_font, open_docking_document, open_document,
        resolve_desmond_file_bundle, DockingDocumentRequest, ViewerPreferences,
        ViewerReloadOptions,
    };
    use crate::commands::documents::open_documents_for_window_label;
    use crate::commands::source_editing::OpenedSourceRegistry;
    use crate::preview::grid_store::GridRuntimeRegistry;
    use crate::preview::runtime_utils::SimplifiedCanonicalize;
    use base64::Engine;
    use std::collections::BTreeMap;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::OnceLock;
    use tauri::Manager;

    /// Pins HOME to one empty directory for the whole test process.
    ///
    /// `app_cache_dir()` is derived from HOME, so every test that opens a
    /// document writes its viewer cache below it. The fake-xyzrender helpers
    /// used to point HOME at a temporary tree and delete that tree afterwards,
    /// which removed the cache directory out from under tests running in
    /// parallel — they failed with a missing RDKit asset or an unopenable
    /// collection database, depending on where they happened to be.
    ///
    /// The directory deliberately contains no `.local/bin/xyzrender`, so
    /// `resolve_xyzrender_executable` skips the HOME candidate and falls
    /// through to PATH, which is where the fake executable is injected. It also
    /// keeps the tests out of the real user cache.
    pub(crate) fn isolated_test_home() -> &'static Path {
        static TEST_HOME: OnceLock<PathBuf> = OnceLock::new();
        TEST_HOME.get_or_init(|| {
            let home =
                std::env::temp_dir().join(format!("burette-test-home-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&home).expect("test home should be created");
            // macOS temp_dir is a symlink (/var -> /private/var); tests compare
            // canonical app_data_dir paths against stored ones.
            let home = home
                .canonicalize_simplified()
                .expect("test home should resolve");
            std::env::set_var("HOME", &home);
            home
        })
    }

    #[test]
    fn deferred_admission_preserves_identity_without_reading_or_building_a_runtime() {
        let root = std::env::temp_dir().join(format!("burette-deferred-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("large.pdb");
        fs::File::create(&path)
            .unwrap()
            .set_len(100 * 1024 * 1024)
            .unwrap();
        let document =
            super::ViewerDocument::deferred_file(path.clone(), &viewer_preferences()).unwrap();
        let json = serde_json::to_value(&document).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "id": super::stable_id(&path.canonicalize_simplified().unwrap()),
                "path": path.canonicalize_simplified().unwrap().to_string_lossy(),
                "title": "large.pdb", "extension": "pdb", "renderer": "molstar",
                "runtimePath": "", "runtimeDeferred": true,
                "byteCount": 100 * 1024 * 1024, "viewerProfile": "structure",
            })
        );
        fs::remove_file(path).unwrap();
        fs::remove_dir(root).unwrap();
    }

    fn viewer_preferences() -> ViewerPreferences {
        ViewerPreferences {
            theme: "auto".to_string(),
            canvas_background: "auto".to_string(),
            renderer_mode: "auto".to_string(),
            molstar_style: "illustrative".to_string(),
            desktop_preview_limit_mib: super::default_desktop_preview_limit_mib(),
            theme_light_accent: default_light_accent(),
            theme_light_background: default_light_background(),
            theme_light_foreground: default_light_foreground(),
            theme_light_ui_font: default_system_font(),
            theme_light_editor_font: default_system_font(),
            theme_light_translucent: default_light_translucent(),
            theme_light_contrast: default_light_contrast(),
            theme_dark_accent: default_dark_accent(),
            theme_dark_background: default_dark_background(),
            theme_dark_foreground: default_dark_foreground(),
            theme_dark_ui_font: default_system_font(),
            theme_dark_editor_font: default_system_font(),
            theme_dark_translucent: default_dark_translucent(),
            theme_dark_contrast: default_dark_contrast(),
            viewer_defaults: Default::default(),
        }
    }

    fn mock_app_with_grid_registry() -> tauri::App<tauri::test::MockRuntime> {
        isolated_test_home();
        let app = tauri::test::mock_app();
        app.manage(GridRuntimeRegistry::default());
        app.manage(OpenedSourceRegistry::default());
        app
    }

    fn repo_root() -> PathBuf {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        manifest_dir
            .parent()
            .and_then(Path::parent)
            .and_then(Path::parent)
            .unwrap_or(&manifest_dir)
            .to_path_buf()
    }

    fn fixture_path(relative: &str) -> PathBuf {
        repo_root().join("samples").join(relative)
    }

    fn temp_fixture_path(relative: &str) -> PathBuf {
        let source = fixture_path(relative);
        let directory = create_temp_directory();
        let file_name = source
            .file_name()
            .expect("fixture path should have a file name");
        let target = directory.join(file_name);
        fs::copy(&source, &target).unwrap_or_else(|error| {
            panic!("{} should copy to temp fixture: {error}", source.display())
        });
        target
    }

    #[cfg(unix)]
    fn prepend_fake_xyzrender_environment(script: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("burette-open-document-{}", uuid::Uuid::new_v4()));
        let bin_dir = root.join(".local").join("bin");
        fs::create_dir_all(&bin_dir).expect("fake xyzrender bin dir should be created");
        let executable = bin_dir.join("xyzrender");
        fs::write(&executable, script).expect("fake xyzrender should be written");
        let mut permissions = fs::metadata(&executable)
            .expect("fake xyzrender metadata should be readable")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&executable, permissions).expect("fake xyzrender should be executable");
        root
    }

    fn with_fake_xyzrender<T>(run: impl FnOnce() -> T) -> T {
        #[cfg(windows)]
        let script = concat!(
            "@echo off\r\n",
            "set \"out=\"\r\n",
            ":next\r\n",
            "if \"%~1\"==\"\" goto write\r\n",
            "if \"%~1\"==\"-o\" set \"out=%~2\"\r\n",
            "shift\r\n",
            "goto next\r\n",
            ":write\r\n",
            "> \"%out%\" echo ^<svg xmlns=\"http://www.w3.org/2000/svg\"^>^</svg^>\r\n"
        );
        #[cfg(unix)]
        let script = concat!(
            "#!/bin/sh\n",
            "out=\"\"\n",
            "while [ \"$#\" -gt 0 ]; do\n",
            "  if [ \"$1\" = \"-o\" ]; then\n",
            "    out=\"$2\"\n",
            "    shift 2\n",
            "    continue\n",
            "  fi\n",
            "  shift\n",
            "done\n",
            "printf '%s\\n' '<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>' > \"$out\"\n"
        );
        with_fake_xyzrender_script(script, run)
    }

    fn with_failing_fake_xyzrender<T>(run: impl FnOnce() -> T) -> T {
        #[cfg(windows)]
        let script = concat!(
            "@echo off\r\n",
            ">&2 echo fake xyzrender failure\r\n",
            "exit /b 1\r\n"
        );
        #[cfg(unix)]
        let script = concat!(
            "#!/bin/sh\n",
            "printf '%s\\n' 'fake xyzrender failure' >&2\n",
            "exit 1\n"
        );
        with_fake_xyzrender_script(script, run)
    }

    fn with_fake_xyzrender_script<T>(script: &str, run: impl FnOnce() -> T) -> T {
        let _lock = super::super::env_lock()
            .lock()
            .expect("env lock should not be poisoned");
        // HOME stays pinned to the shared test home: the fake executable is
        // injected through PATH (or the bundled runtime folder on Windows)
        // alone, so nothing a parallel test depends on moves while this test runs.
        isolated_test_home();
        #[cfg(unix)]
        let (fake_root, old_path) = {
            let fake_bin_root = prepend_fake_xyzrender_environment(script);
            let old_path = std::env::var_os("PATH");
            let mut joined_path = vec![fake_bin_root.join(".local").join("bin")];
            if let Some(path) = &old_path {
                joined_path.extend(std::env::split_paths(path));
            }
            let joined_path =
                std::env::join_paths(joined_path).expect("fake xyzrender path should be valid");
            std::env::set_var("PATH", &joined_path);
            (fake_bin_root, old_path)
        };
        // PATH is searched only for `xyzrender.exe` on Windows, so the fake
        // wrapper goes where an installed Burette keeps its bundled one:
        // `xyzrender-runtime\bin\xyzrender.cmd` beside the executable.
        #[cfg(windows)]
        let fake_root = {
            let root = std::env::current_exe()
                .expect("test executable should resolve")
                .with_file_name("xyzrender-runtime");
            let bin_dir = root.join("bin");
            fs::create_dir_all(&bin_dir).expect("fake xyzrender bin dir should be created");
            fs::write(bin_dir.join("xyzrender.cmd"), script)
                .expect("fake xyzrender should be written");
            root
        };

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));

        #[cfg(unix)]
        match old_path {
            Some(value) => std::env::set_var("PATH", value),
            None => std::env::remove_var("PATH"),
        }
        let _ = fs::remove_dir_all(fake_root);

        match result {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    fn create_temp_file(extension: &str, data: &[u8]) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("burette-runtime-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).expect("temp test directory should be created");
        let path = directory.join(format!("probe.{extension}"));
        fs::write(&path, data).expect("temp test file should be written");
        path
    }

    fn create_temp_directory() -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("burette-runtime-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).expect("temp test directory should be created");
        directory
    }

    fn trajectory_fixture(format: &str) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut int = |value: i32| bytes.extend_from_slice(&value.to_be_bytes());
        if format == "xtc" {
            for value in [1995, 1, 0, 0] {
                int(value);
            }
            for value in [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0] {
                bytes.extend_from_slice(&value.to_be_bytes());
            }
            bytes.extend_from_slice(&1i32.to_be_bytes());
            bytes.extend_from_slice(&[0; 12]);
        } else {
            for value in [1993, 13, 12] {
                int(value);
            }
            bytes.extend_from_slice(b"GMX_trn_file");
            for value in [0i32, 0, 36, 0, 0, 0, 0, 12, 0, 0, 1, 0, 0] {
                bytes.extend_from_slice(&value.to_be_bytes());
            }
            bytes.extend_from_slice(&[0; 8]);
            for value in [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0] {
                bytes.extend_from_slice(&value.to_be_bytes());
            }
            bytes.extend_from_slice(&[0; 12]);
        }
        bytes
    }

    #[test]
    fn standalone_psf_topology_is_not_treated_as_renderable_coordinates() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file("psf", b"PSF EXT\n\n0 !NATOM\n");

        let error = open_document(app.handle(), path.clone(), &preferences, None)
            .expect_err("standalone PSF topology should not create a Molstar document");

        assert!(error.contains("does not contain standalone molecular coordinates"));
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn standalone_xtc_opens_with_a_derived_topology() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file("xtc", &trajectory_fixture("xtc"));

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .expect("standalone XTC should open against a derived topology");
        let request = document
            .docking_request
            .expect("derived trajectory should retain its pairing");

        assert!(request.synthetic_topology);
        assert!(request.receptor_path.ends_with(".gro"));
        assert_eq!(
            request.ligand_paths,
            vec![path
                .canonicalize_simplified()
                .unwrap()
                .to_string_lossy()
                .to_string()]
        );
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_same_stem_xtc_and_pdb_as_native_trajectory_pair() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let directory = create_temp_directory();
        let trajectory = directory.join("production.xtc");
        let topology = directory.join("production.pdb");
        fs::write(&trajectory, trajectory_fixture("xtc")).expect("XTC fixture should be written");
        fs::write(
            &topology,
            b"ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\nEND\n",
        )
        .expect("PDB topology should be written");

        let result = open_documents_for_window_label(
            app.handle(),
            crate::windows::MAIN_WINDOW_LABEL,
            vec![trajectory.to_string_lossy().to_string()],
            preferences,
            None,
            None,
        )
        .expect("same-stem XTC and PDB should open as a trajectory pair");
        assert!(result.errors.is_empty());
        assert_eq!(result.documents.len(), 1);
        let document = &result.documents[0];
        let canonical_trajectory = trajectory
            .canonicalize_simplified()
            .expect("XTC fixture should canonicalize");
        let canonical_topology = topology
            .canonicalize_simplified()
            .expect("PDB topology should canonicalize");
        let docking_request = document
            .docking_request
            .as_ref()
            .expect("native trajectory document should retain its topology and coordinates");

        assert_eq!(document.path, canonical_trajectory.to_string_lossy());
        assert_eq!(document.title, "production.xtc");
        assert_eq!(document.renderer, "molstar");
        assert_eq!(
            docking_request.receptor_path,
            canonical_topology.to_string_lossy()
        );
        assert_eq!(
            docking_request.ligand_paths,
            vec![canonical_trajectory.to_string_lossy().to_string()]
        );

        let runtime_directory = Path::new(&document.runtime_path)
            .parent()
            .expect("trajectory runtime should have a parent");
        let config = fs::read_to_string(runtime_directory.join("preview-config.js"))
            .expect("trajectory config should be readable");
        let payload = fs::read_to_string(runtime_directory.join("preview-data.js"))
            .expect("trajectory payload should be readable");
        assert!(config.contains("\"autoFocusStructure\":true"));
        assert!(config.contains("\"docking\""));
        assert!(config.contains("\"format\":\"pdb\""));
        assert!(config.contains("\"format\":\"xtc\""));
        assert!(payload.contains("window.BuretteDockingPayloads = "));

        remove_runtime_artifacts(&document.runtime_path);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn opens_xtc_with_conventional_topology_pdb_as_native_trajectory_pair() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let directory = create_temp_directory();
        let trajectory = directory.join("nvt.xtc");
        let topology = directory.join("topology.pdb");
        fs::write(&trajectory, trajectory_fixture("xtc")).expect("XTC fixture should be written");
        fs::write(
            &topology,
            b"ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\nEND\n",
        )
        .expect("PDB topology should be written");

        let result = open_documents_for_window_label(
            app.handle(),
            crate::windows::MAIN_WINDOW_LABEL,
            vec![trajectory.to_string_lossy().to_string()],
            preferences,
            None,
            None,
        )
        .expect("XTC should use a conventional topology.pdb companion");
        assert!(result.errors.is_empty());
        assert_eq!(result.documents.len(), 1);
        let document = &result.documents[0];
        let docking_request = document
            .docking_request
            .as_ref()
            .expect("native trajectory document should retain its topology and coordinates");

        assert_eq!(
            docking_request.receptor_path,
            topology
                .canonicalize_simplified()
                .expect("PDB topology should canonicalize")
                .to_string_lossy()
        );
        assert_eq!(
            docking_request.ligand_paths,
            vec![trajectory
                .canonicalize_simplified()
                .expect("XTC fixture should canonicalize")
                .to_string_lossy()
                .to_string()]
        );

        remove_runtime_artifacts(&document.runtime_path);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn applies_configured_desktop_preview_limit() {
        let app = mock_app_with_grid_registry();
        let mut preferences = viewer_preferences();
        preferences.desktop_preview_limit_mib = 1;
        let path = create_temp_file("pdb", &vec![b' '; 1024 * 1024 + 1]);

        let error = open_document(app.handle(), path.clone(), &preferences, None)
            .expect_err("desktop open should respect configured source limit");

        assert!(error.contains("1 MiB desktop preview limit"));
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn combined_grids_own_independent_runtimes_and_cancel_without_replacing_an_adopted_grid() {
        let app = mock_app_with_grid_registry();
        let directory = create_temp_directory();
        let first_path = directory.join("first.sdf");
        let second_path = directory.join("second.sdf");
        let first_source = b"First\n  Burette\n\nM  END\n>  <ID>\nfirst\n\n$$$$\n";
        let second_source = b"Second\n  Burette\n\nM  END\n>  <ID>\nsecond\n\n$$$$\n";
        fs::write(&first_path, first_source).unwrap();
        fs::write(&second_path, second_source).unwrap();
        let open_combined = || {
            open_documents_for_window_label(
                app.handle(),
                crate::windows::MAIN_WINDOW_LABEL,
                vec![
                    first_path.to_string_lossy().to_string(),
                    second_path.to_string_lossy().to_string(),
                ],
                viewer_preferences(),
                None,
                Some(crate::commands::documents::OpenDocumentsMode::CombineGrid),
            )
            .unwrap()
            .documents
            .remove(0)
        };
        let adopted = open_combined();
        let registry = app.state::<GridRuntimeRegistry>();
        let adopted_id =
            crate::windows::runtime_document_id(crate::windows::MAIN_WINDOW_LABEL, &adopted.id);
        let query = crate::preview::grid_store::GridQuery {
            query: String::new(),
            sort: "index".to_string(),
            column_filters: Vec::new(),
            descriptor_filters: Vec::new(),
            analysis_filters: Vec::new(),
            descriptor_sort: None,
            offset: 0,
            limit: 96,
        };
        let before =
            serde_json::to_value(registry.fetch_page(&adopted_id, &query).unwrap()).unwrap();
        let cancelled = open_combined();
        assert_ne!(cancelled.id, adopted.id);
        assert_ne!(cancelled.path, adopted.path);
        assert_eq!(cancelled.title, adopted.title);
        assert!(cancelled.is_virtual && adopted.is_virtual);
        let cancelled_id =
            crate::windows::runtime_document_id(crate::windows::MAIN_WINDOW_LABEL, &cancelled.id);
        assert_eq!(
            registry
                .fetch_page(&cancelled_id, &query)
                .unwrap()
                .total_rows,
            2
        );
        registry.unregister(&cancelled_id).unwrap();
        assert!(registry.fetch_page(&cancelled_id, &query).is_err());
        assert_eq!(
            serde_json::to_value(registry.fetch_page(&adopted_id, &query).unwrap()).unwrap(),
            before
        );
        assert_eq!(fs::read(&first_path).unwrap(), first_source);
        assert_eq!(fs::read(&second_path).unwrap(), second_source);
        registry.unregister(&adopted_id).unwrap();
        remove_runtime_artifacts(&adopted.runtime_path);
        remove_runtime_artifacts(&cancelled.runtime_path);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn opens_sdf_grid_above_desktop_preview_limit_without_source_buffering() {
        let app = mock_app_with_grid_registry();
        let mut preferences = viewer_preferences();
        preferences.desktop_preview_limit_mib = 1;
        let mut sdf = Vec::new();
        let mut index = 0usize;
        while sdf.len() <= 1024 * 1024 {
            sdf.extend_from_slice(
                format!("Molecule {index}\n  Burette\n\nM  END\n>  <ID>\n{index}\n\n$$$$\n")
                    .as_bytes(),
            );
            index += 1;
        }
        let path = create_temp_file("sdf", &sdf);

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .expect("large SDF collection should use the streaming grid runtime");

        assert_eq!(document.renderer, "grid2d");
        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_single_sdf_larger_than_stream_record_limit_as_molecule() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let mut sdf = b"Large molecule\n  Burette\n\nM  END\n>  <ANNOTATION>\n".to_vec();
        sdf.extend(std::iter::repeat_n(b'x', 600 * 1024));
        sdf.extend_from_slice(b"\n\n$$$$\n");
        let path = create_temp_file("sdf", &sdf);

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .expect("a bounded single-record SDF must retain the molecule viewer fallback");

        assert_ne!(document.renderer, "grid2d");
        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn psf_open_adds_same_stem_pdb_companion_as_renderable_document() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let directory = create_temp_directory();
        let psf = directory.join("system.psf");
        let pdb = directory.join("system.pdb");
        fs::write(&psf, b"PSF EXT\n\n1 !NATOM\n").expect("PSF fixture should be written");
        fs::write(
            &pdb,
            b"ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\nEND\n",
        )
        .expect("PDB companion should be written");

        let result = open_documents_for_window_label(
            app.handle(),
            crate::windows::MAIN_WINDOW_LABEL,
            vec![psf.to_string_lossy().to_string()],
            preferences,
            None,
            None,
        )
        .expect("PDB companion should open even when PSF is topology-only");

        assert_eq!(result.documents.len(), 1);
        assert_eq!(result.documents[0].title, "system.pdb");
        assert!(result
            .errors
            .iter()
            .any(|error| error.contains("does not contain standalone molecular coordinates")));
        remove_runtime_artifacts(&result.documents[0].runtime_path);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn tpr_trajectory_docking_uses_same_stem_gro_for_rendering() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let directory = create_temp_directory();
        let tpr = directory.join("em_free.tpr");
        let gro = directory.join("em_free.gro");
        let trr = directory.join("em_free.trr");
        fs::write(&tpr, b"\0\0\0\x0f\0\0\0\x0eVERSION 2026.1")
            .expect("TPR fixture should be written");
        fs::write(
            &gro,
            b"Protein\n1\n    1MET      N    1   0.000   0.000   0.000\n   1.00000   1.00000   1.00000\n",
        )
        .expect("GRO companion should be written");
        fs::write(&trr, trajectory_fixture("trr")).expect("TRR fixture should be written");

        let document = open_docking_document(
            app.handle(),
            DockingDocumentRequest {
                receptor_path: tpr.to_string_lossy().to_string(),
                ligand_paths: vec![trr.to_string_lossy().to_string()],
                active_pose: None,
                scene_mode: None,
                pose_mode: None,
                synthetic_topology: false,
            },
            &preferences,
        )
        .expect("TPR trajectory pair should use its GRO companion");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime should have a parent");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");

        assert!(config.contains("\"format\":\"gro\""));
        // The receptor path is canonicalized, which on Windows also expands 8.3
        // short names such as the CI runner's temp folder.
        let gro_json = serde_json::to_string(&gro.canonicalize_simplified().unwrap()).unwrap();
        assert!(config.contains(gro_json.trim_matches('"')));
        assert!(!config.contains("\"format\":\"tpr\""));
        remove_runtime_artifacts(&document.runtime_path);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn open_docking_document_persists_explicit_pose_mode() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let directory = std::env::temp_dir().join(format!(
            "burette-docking-pose-mode-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&directory).expect("temp directory should be created");
        let receptor = directory.join("rec.pdb");
        let ligand = directory.join("lig.sdf");
        fs::write(
            &receptor,
            "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n",
        )
        .expect("receptor should be written");
        fs::write(&ligand, "lig\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n")
            .expect("ligand should be written");
        let document = open_docking_document(
            app.handle(),
            DockingDocumentRequest {
                receptor_path: receptor.to_string_lossy().to_string(),
                ligand_paths: vec![ligand.to_string_lossy().to_string()],
                active_pose: Some(0),
                scene_mode: None,
                pose_mode: Some("all".to_string()),
                synthetic_topology: false,
            },
            &preferences,
        )
        .expect("docking document should open with explicit poseMode");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime should have a parent");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        assert!(config.contains("\"poseMode\":\"all\""));
        remove_runtime_artifacts(&document.runtime_path);
        let _ = fs::remove_dir_all(directory);
    }

    fn remove_runtime_artifacts(runtime_path: &str) {
        if let Some(runtime_dir) = Path::new(runtime_path).parent() {
            let _ = fs::remove_dir_all(runtime_dir);
        }
    }

    fn expected_real_renderer(path: &Path) -> &'static str {
        match super::structure_path_extension(path).as_str() {
            "abi" | "com" | "cub" | "cube" | "fdf" | "in" | "inp" | "log" | "nw" | "out"
            | "psi4" | "qcin" | "vasp" => "xyzrender-external",
            "cms" | "mae" | "maegz" => "xyzrender-external",
            "cif" | "mol2" | "pdb" => "molstar",
            "sdf" => {
                if path.file_name().and_then(|value| value.to_str()) == Some("multi_mol.sdf") {
                    "grid2d"
                } else {
                    "molstar"
                }
            }
            "xyz" => "molstar",
            other => panic!("unexpected supported real example extension: {other}"),
        }
    }

    #[test]
    fn resolves_replica_input_cms_to_normalized_trajectory_name() {
        let root = create_temp_directory();
        let cms_path = root.join("desmond_remd_job_1_replica_0-in.cms");
        let trj_dir = root.join("desmond_remd_job_1_replica0_trj");
        fs::create_dir_all(&trj_dir).expect("trajectory directory should be created");
        fs::write(&cms_path, b"cms").expect("cms fixture should be written");

        let bundle = resolve_desmond_file_bundle(&cms_path, "cms")
            .expect("replica input cms should resolve to normalized trajectory directory");
        assert_eq!(bundle.primary_path, cms_path);
        assert!(
            bundle
                .attachments
                .iter()
                .any(|attachment| attachment.path == trj_dir),
            "cms bundle should include the normalized replica trajectory directory"
        );

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn opens_supported_formats_with_expected_renderers() {
        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let preferences = viewer_preferences();
            let mut opened = Vec::new();
            let mut created_files = Vec::new();

            let cube = create_temp_file("cube", b"dummy cube");
            let com = create_temp_file("com", b"dummy input");
            use flate2::{write::GzEncoder, Compression};
            use std::io::Write;
            let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
            encoder
                .write_all(include_bytes!(
                    "../../../../../tests/fixtures/real-systembuilder-mini.cms"
                ))
                .unwrap();
            let mae_gz = create_temp_file("mae.gz", &encoder.finish().unwrap());
            created_files.push(cube.clone());
            created_files.push(com.clone());
            created_files.push(mae_gz.clone());

            let mini_xyz = temp_fixture_path("mini.xyz");
            let mini_pdb = temp_fixture_path("mini.pdb");
            let single_sdf = temp_fixture_path("collections/sdf/single.sdf");
            let multi_sdf = temp_fixture_path("collections/sdf/multi.sdf");
            let lammps_dump = temp_fixture_path("md/paired/paired.lammpstrj");
            let reaction_fixtures = repo_root().join("tests/fixtures/reactions");
            let rxn = reaction_fixtures.join("amidation.rxn");
            let rdf = reaction_fixtures.join("three-reactions.rdf");
            created_files.push(mini_xyz.clone());
            created_files.push(mini_pdb.clone());
            created_files.push(single_sdf.clone());
            created_files.push(multi_sdf.clone());
            created_files.push(lammps_dump.clone());

            let cases = vec![
                (mini_xyz, "molstar"),
                (mini_pdb, "molstar"),
                (single_sdf, "molstar"),
                (multi_sdf, "grid2d"),
                (lammps_dump, "molstar"),
                (rxn, "grid2d"),
                (rdf, "grid2d"),
                (cube, "xyzrender-external"),
                (com, "xyzrender-external"),
                (mae_gz, "molstar"),
            ];

            for (path, expected_renderer) in cases {
                let document = open_document(app.handle(), path.clone(), &preferences, None)
                    .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
                assert_eq!(document.renderer, expected_renderer, "{}", path.display());
                assert!(
                    Path::new(&document.runtime_path).is_file(),
                    "{} should create a runtime HTML file",
                    path.display()
                );
                opened.push(document.runtime_path);
            }

            for runtime_path in opened {
                remove_runtime_artifacts(&runtime_path);
            }
            for path in created_files {
                if let Some(parent) = path.parent() {
                    let _ = fs::remove_dir_all(parent);
                }
            }
        });
    }

    #[test]
    fn opens_convertible_external_text_as_molstar_when_requested() {
        let app = mock_app_with_grid_registry();
        let mut preferences = viewer_preferences();
        preferences.renderer_mode = "molstar".to_string();
        let path = create_temp_file(
            "out",
            br#"
CARTESIAN COORDINATES (ANGSTROEM)
---------------------------------
  O     -2.304659   -0.473599    0.509723
  C     -2.246527    0.624277   -0.047679
"#,
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        let preview_data = fs::read_to_string(
            Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent")
                .join("preview-data.bin"),
        )
        .expect("converted preview data should be written");
        assert!(preview_data.starts_with("REMARK Converted from probe.out\nHETATM"));
        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_convertible_external_text_as_molstar_on_auto() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file(
            "abi",
            br#"
# ABINIT coordinates
natom 3
znucl 6 7 8
typat 1 2 3
xangst
  0.000000 0.000000 0.000000
  1.100000 0.000000 0.000000
  0.000000 1.200000 0.000000
"#,
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        let preview_data = fs::read_to_string(
            Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent")
                .join("preview-data.bin"),
        )
        .expect("converted preview data should be written");
        assert!(preview_data.starts_with("REMARK Converted from probe.abi\nHETATM"));
        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_standalone_lammps_data_as_molecule_on_auto() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file(
            "data",
            br#"LAMMPS data file via write_data

12 atoms
2 atom types

0 8 xlo xhi
0 8 ylo yhi
0 8 zlo zhi

Masses

1 12.01
2 1.007

Atoms # charge

1 2 6.193684336440899 5.210694607129946 4.7243488996052125 3.953587943496973
2 1 5.216866494753594 4.7243488996052125 3.953587943496973
3 1 5.196836789231362 3.310398668452587 4.001097697877303
4 2 6.130830857558428 2.7226726888119903 4.001339694268381
"#,
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.extension, "data");
        assert_eq!(document.renderer, "molstar");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime html should have a parent");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        let preview_data = fs::read_to_string(runtime_dir.join("preview-data.bin"))
            .expect("converted preview data should be written");
        assert!(config.contains("\"molstarFormat\":\"pdb\""));
        assert!(preview_data.starts_with("REMARK Converted from probe.data\nHETATM"));
        assert!(preview_data.contains("HETATM    1 H    MOL A   1       5.211   4.724   3.954"));
        assert!(preview_data.contains("HETATM    2 C    MOL A   1       5.217   4.724   3.954"));

        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_fdf_as_converted_pdb_in_molstar_on_auto() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file(
            "fdf",
            include_bytes!("../../../../../samples/quantum/inputs/caffeine.fdf"),
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime html should have a parent");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        let preview_data = fs::read_to_string(runtime_dir.join("preview-data.bin"))
            .expect("converted preview data should be written");
        assert!(config.contains("\"sourceExtension\":\"fdf\""));
        assert!(config.contains("\"molstarFormat\":\"pdb\""));
        assert!(preview_data.starts_with("REMARK Converted from probe.fdf\nHETATM"));
        assert!(preview_data.contains("HETATM   24 H    MOL A   1       5.000   7.383   8.415"));

        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_non_coordinate_output_report_as_not_renderable_preview() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file(
            "out",
            b"/home/example/ppm_report_source.pdb\nPPM report without embedded coordinates\n",
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "not-renderable");
        let html = fs::read_to_string(&document.runtime_path)
            .expect("not-renderable runtime HTML should be written");
        assert!(html.contains("does not contain standalone molecular coordinates"));
        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_multiframe_xyz_in_molstar_with_trajectory_controls_on_auto() {
        for extension in ["xyz", "trj"] {
            let app = mock_app_with_grid_registry();
            let preferences = viewer_preferences();
            let path = create_temp_file(
                extension,
                b"2\nfirst frame\nH 0 0 0\nO 0 0 1\n2\nsecond frame\nH 1 0 0\nO 1 0 1\n",
            );

            let document = open_document(app.handle(), path.clone(), &preferences, None)
                .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
            assert_eq!(document.renderer, "molstar");
            let runtime_dir = Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent");
            let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
                .expect("preview config should be written");
            assert!(config.contains("\"trajectoryControls\":true"));
            assert!(config.contains("\"trajectoryFrameCount\":2"));
            assert!(config.contains("\"molstarFormat\":\"xyz\""));
            assert_eq!(document.extension, extension);
            let scene_source = super::read_docking_source(path.to_str().unwrap()).unwrap();
            assert_eq!(scene_source.format, "xyz");
            assert_eq!(scene_source.extension, extension);
            assert_eq!(scene_source.data, fs::read(&path).unwrap());

            remove_runtime_artifacts(&document.runtime_path);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        }
    }

    #[test]
    fn opens_selected_multiframe_xyz_frame_in_xyzrender() {
        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let mut preferences = viewer_preferences();
            preferences.renderer_mode = "xyzrender-external".to_string();
            let path = create_temp_file(
                "xyz",
                b"2\nfirst frame\nH 0 0 0\nO 0 0 1\n2\nsecond frame\nH 1 0 0\nO 1 0 1\n",
            );

            let document = open_document(
                app.handle(),
                path.clone(),
                &preferences,
                Some(&ViewerReloadOptions {
                    renderer_view_state: None,
                    xyzrender_orientation_ref: None,
                    xyzrender_preset: None,
                    xyzrender_controls: None,
                    active_model: Some(1),
                    sdf_collection_spread_cells: None,
                }),
            )
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));

            assert_eq!(document.renderer, "xyzrender-external");
            let runtime_dir = Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent");
            let config_js = fs::read_to_string(runtime_dir.join("preview-config.js"))
                .expect("preview config should be written");
            let config_json = config_js
                .trim()
                .strip_prefix("window.BuretteConfig = ")
                .and_then(|value| value.strip_suffix(';'))
                .expect("preview config should be a JS assignment");
            let config: serde_json::Value =
                serde_json::from_str(config_json).expect("preview config should be JSON");
            let input_base64 = config["xyzrenderInputDataBase64"]
                .as_str()
                .expect("xyzrender input should be embedded");
            let input = String::from_utf8(
                base64::engine::general_purpose::STANDARD
                    .decode(input_base64)
                    .expect("embedded input should decode"),
            )
            .expect("embedded input should be utf8");

            assert_eq!(config["activeModel"], 1);
            assert_eq!(config["trajectoryFrameCount"], 2);
            assert_eq!(
                config["xyzrenderAnimationSourcePath"],
                path.canonicalize_simplified()
                    .unwrap()
                    .to_string_lossy()
                    .as_ref()
            );
            assert!(input.contains("second frame"));
            assert!(!input.contains("first frame"));

            remove_runtime_artifacts(&document.runtime_path);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        });
    }

    #[test]
    fn opens_lammps_dump_as_multiframe_xyz_in_molstar_on_auto() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file(
            "lammpstrj",
            br#"ITEM: TIMESTEP
0
ITEM: NUMBER OF ATOMS
2
ITEM: BOX BOUNDS pp pp pp
0 10
0 10
0 10
ITEM: ATOMS id element x y z
1 C 0.0 0.0 0.0
2 O 1.2 0.0 0.0
ITEM: TIMESTEP
1
ITEM: NUMBER OF ATOMS
2
ITEM: BOX BOUNDS pp pp pp
0 10
0 10
0 10
ITEM: ATOMS id element x y z
1 C 0.5 0.0 0.0
2 O 1.7 0.0 0.0
"#,
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime html should have a parent");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        let preview_data = fs::read_to_string(runtime_dir.join("preview-data.bin"))
            .expect("converted preview data should be written");
        assert!(config.contains("\"molstarFormat\":\"xyz\""));
        assert!(preview_data.contains("Converted from probe.lammpstrj frame 1"));
        assert!(preview_data.contains("Converted from probe.lammpstrj frame 2"));

        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_multi_ct_maestro_in_molstar_with_trajectory_controls_on_auto() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = create_temp_file(
            "mae",
            br#"
f_m_ct {
  s_ffio_ct_type
  :::
  full_system
  m_atom[2] {
    i_m_mmod_type
    i_m_atomic_number
    r_m_x_coord
    r_m_y_coord
    r_m_z_coord
    s_m_pdb_residue_name
    s_m_pdb_atom_name
    i_m_residue_number
    s_m_chain_name
    :::
    1 6 1.000000 2.000000 3.000000 "ALA " " CA " 10 "A"
    1 8 2.000000 3.000000 4.000000 "MOL " " O1 " 1 "L"
    :::
  }
}
f_m_ct {
  s_ffio_ct_type
  :::
  full_system
  m_atom[2] {
    i_m_mmod_type
    i_m_atomic_number
    r_m_x_coord
    r_m_y_coord
    r_m_z_coord
    s_m_pdb_residue_name
    s_m_pdb_atom_name
    i_m_residue_number
    s_m_chain_name
    :::
    1 6 5.000000 6.000000 7.000000 "ALA " " CA " 10 "A"
    1 8 6.000000 7.000000 8.000000 "MOL " " O1 " 1 "L"
    :::
  }
}
"#,
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime html should have a parent");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        assert!(config.contains("\"trajectoryControls\":true"));
        assert!(config.contains("\"trajectoryFrameCount\":2"));

        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn rejects_oversized_maestro_gzip_before_external_renderer_fallback() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
            let block = [b' '; 64 * 1024];
            for _ in 0..1024 {
                encoder.write_all(&block).unwrap();
            }
            encoder.write_all(b"x").unwrap();
            let path = create_temp_file("maegz", &encoder.finish().unwrap());
            for renderer in ["auto", "xyzrender-external"] {
                let mut preferences = viewer_preferences();
                preferences.renderer_mode = renderer.to_string();
                let error =
                    open_document(app.handle(), path.clone(), &preferences, None).unwrap_err();
                assert!(error.contains("64 MiB"), "{renderer}: {error}");
            }
            fs::remove_dir_all(path.parent().unwrap()).unwrap();

            let fixture =
                include_bytes!("../../../../../tests/fixtures/real-systembuilder-mini.cms");
            let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
            encoder.write_all(fixture).unwrap();
            let path = create_temp_file("maegz", &encoder.finish().unwrap());
            for renderer in ["auto", "xyzrender-external"] {
                let mut preferences = viewer_preferences();
                preferences.renderer_mode = renderer.to_string();
                let document =
                    open_document(app.handle(), path.clone(), &preferences, None).unwrap();
                assert_eq!(
                    document.renderer,
                    if renderer == "auto" {
                        "molstar"
                    } else {
                        renderer
                    }
                );
                remove_runtime_artifacts(&document.runtime_path);
            }
            fs::remove_dir_all(path.parent().unwrap()).unwrap();
        });
    }

    #[test]
    fn keeps_maestro_in_xyzrender_when_external_renderer_is_requested() {
        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let mut preferences = viewer_preferences();
            preferences.renderer_mode = "xyzrender-external".to_string();
            let path = create_temp_file(
                "mae",
                br#"
f_m_ct {
  s_ffio_ct_type
  :::
  full_system
  m_atom[2] {
    i_m_mmod_type
    i_m_atomic_number
    r_m_x_coord
    r_m_y_coord
    r_m_z_coord
    s_m_pdb_residue_name
    s_m_pdb_atom_name
    i_m_residue_number
    s_m_chain_name
    :::
    1 6 1.000000 2.000000 3.000000 "ALA " " CA " 10 "A"
    1 8 2.000000 3.000000 4.000000 "MOL " " O1 " 1 "L"
    :::
  }
}
"#,
            );

            let document = open_document(app.handle(), path.clone(), &preferences, None)
                .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
            assert_eq!(document.renderer, "xyzrender-external");
            let runtime_dir = Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent");
            let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
                .expect("preview config should be written");
            assert!(config.contains("\"sourceExtension\":\"mae\""));
            assert!(config.contains("\"xyzrenderViewer\":true"));

            remove_runtime_artifacts(&document.runtime_path);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        });
    }

    #[test]
    fn treats_removed_fast_renderer_preference_as_auto_for_multiframe_xyz() {
        let app = mock_app_with_grid_registry();
        let mut preferences = viewer_preferences();
        preferences.renderer_mode = "xyz-fast".to_string();
        let path = create_temp_file(
            "xyz",
            b"2\nfirst frame\nH 0 0 0\nO 0 0 1\n2\nsecond frame\nH 1 0 0\nO 1 0 1\n",
        );

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime html should have a parent");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        assert!(config.contains("\"trajectoryControls\":true"));
        assert!(config.contains("\"trajectoryFrameCount\":2"));

        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn default_desktop_runtime_embeds_preview_data_script_for_tauri_asset_protocol() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = temp_fixture_path("structures/proteins/1htb.pdb");

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime html should have a parent");
        let html = fs::read_to_string(runtime_dir.join("index.html"))
            .expect("runtime HTML should be written");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        assert!(runtime_dir.join("preview-data.bin").is_file());
        assert!(runtime_dir.join("preview-data.js").is_file());
        assert!(config.contains("\"autoFocusStructure\":true"));
        assert!(html.contains("window.BuretteDataURL = "));
        assert!(html.contains("preview-data.js\"></script>"));
        let data_script = fs::read_to_string(runtime_dir.join("preview-data.js"))
            .expect("preview data script should be written");
        assert!(data_script.contains("window.BuretteDataBase64 = "));
        assert!(data_script.contains("window.BuretteDataURL = null;"));

        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn grid_runtime_embeds_rdkit_wasm_binary_for_tauri_asset_protocol() {
        let app = mock_app_with_grid_registry();
        let preferences = viewer_preferences();
        let path = temp_fixture_path("collections/sdf/multi.sdf");

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "grid2d");
        let runtime_dir = Path::new(&document.runtime_path)
            .parent()
            .expect("runtime html should have a parent");
        let html = fs::read_to_string(runtime_dir.join("index.html"))
            .expect("runtime HTML should be written");
        let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
            .expect("preview config should be written");
        assert!(config.contains(&format!(
            r#""rdkitWasmPath":"{}"#,
            crate::preview::runtime_utils::asset_url(Path::new(""))
        )));
        assert!(config.contains("RDKit_minimal.wasm"));
        assert!(html.contains("rdkit-wasm-data.js"));
        assert!(html.contains("RDKit_minimal.js"));

        // The wasm and its base64 copy live in the shared asset directory, written
        // once per app version behind a fingerprint check. Copying and re-encoding
        // them into every runtime directory cost ~16 MiB of writes per document
        // open and left that much behind per open document.
        let assets_dir = runtime_dir
            .parent()
            .expect("runtime dir should sit under the viewer cache")
            .join("assets");
        assert!(assets_dir.join("rdkit").join("RDKit_minimal.wasm").exists());
        assert!(assets_dir.join("rdkit-wasm-data.js").exists());
        assert!(!runtime_dir.join("RDKit_minimal.wasm").exists());
        assert!(!runtime_dir.join("preview-rdkit-wasm.js").exists());

        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn applies_cube_surface_defaults_to_xyzrender_config() {
        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let mut preferences = viewer_preferences();
            preferences.renderer_mode = "xyzrender-external".to_string();
            let path = create_temp_file(
                "cube",
                b"Cube data generated by ORCA\nMolecular orbital 50 of operator 0\n   -1 0 0 0\n    1 1.0 0.0 0.0\n    1 0.0 1.0 0.0\n    1 0.0 0.0 1.0\n    6 0.0 0.0 0.0 0.0\n",
            );

            let document = open_document(app.handle(), path.clone(), &preferences, None)
                .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
            assert_eq!(document.renderer, "xyzrender-external");
            let runtime_dir = Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent");
            let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
                .expect("preview config should be written");
            assert!(config.contains("\"fieldMode\":\"mo\""));
            assert!(config.contains("\"fieldOpacity\":0.62"));
            assert!(config.contains("\"fieldSurfaceStyle\":\"solid\""));
            assert!(config.contains("\"molstarAvailable\":true"));
            assert!(config.contains("\"sourceExtension\":\"cube\""));
            assert!(!config.contains("--vdw"));

            remove_runtime_artifacts(&document.runtime_path);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        });
    }

    #[test]
    fn keeps_cube_in_molstar_when_molstar_is_requested() {
        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let mut preferences = viewer_preferences();
            preferences.renderer_mode = "molstar".to_string();
            let path = create_temp_file(
                "cube",
                b"Cube data generated by ORCA\nMolecular orbital 50 of operator 0\n   -1 0 0 0\n    1 1.0 0.0 0.0\n    1 0.0 1.0 0.0\n    1 0.0 0.0 1.0\n    6 0.0 0.0 0.0 0.0\n",
            );

            let document = open_document(app.handle(), path.clone(), &preferences, None)
                .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
            assert_eq!(document.renderer, "molstar");
            let runtime_dir = Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent");
            let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
                .expect("preview config should be written");
            assert!(config.contains("\"molstarAvailable\":true"));
            assert!(!config.contains("\"fieldMode\":\"mo\""));

            remove_runtime_artifacts(&document.runtime_path);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        });
    }

    #[test]
    fn keeps_single_sdf_in_molstar_when_global_renderer_is_xyzrender() {
        let app = mock_app_with_grid_registry();
        let mut preferences = viewer_preferences();
        preferences.renderer_mode = "xyzrender-external".to_string();
        let path = temp_fixture_path("collections/sdf/single.sdf");

        let document = open_document(app.handle(), path.clone(), &preferences, None)
            .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
        assert_eq!(document.renderer, "molstar");
        remove_runtime_artifacts(&document.runtime_path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn opens_periodic_xyz_in_molstar_by_default_and_keeps_lattice_for_xyzrender() {
        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let path = temp_fixture_path("structures/demo/caffeine_cell.xyz");
            let document = open_document(app.handle(), path.clone(), &viewer_preferences(), None)
                .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
            assert_eq!(document.renderer, "molstar");
            remove_runtime_artifacts(&document.runtime_path);

            let mut preferences = viewer_preferences();
            preferences.renderer_mode = "xyzrender-external".to_string();
            let document = open_document(app.handle(), path.clone(), &preferences, None)
                .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
            assert_eq!(document.renderer, "xyzrender-external");
            let config_js = fs::read_to_string(
                Path::new(&document.runtime_path)
                    .parent()
                    .unwrap()
                    .join("preview-config.js"),
            )
            .unwrap();
            let config: serde_json::Value = serde_json::from_str(
                config_js
                    .trim()
                    .strip_prefix("window.BuretteConfig = ")
                    .and_then(|value| value.strip_suffix(';'))
                    .unwrap(),
            )
            .unwrap();
            let input = base64::engine::general_purpose::STANDARD
                .decode(config["xyzrenderInputDataBase64"].as_str().unwrap())
                .unwrap();
            assert!(String::from_utf8(input).unwrap().contains("Lattice=\""));
            remove_runtime_artifacts(&document.runtime_path);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        });
    }

    #[test]
    fn falls_back_to_molstar_for_cif_when_xyzrender_fails() {
        with_failing_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let mut preferences = viewer_preferences();
            preferences.renderer_mode = "xyzrender-external".to_string();
            let path = temp_fixture_path("mini.cif");

            let document = open_document(app.handle(), path.clone(), &preferences, None)
                .unwrap_or_else(|error| panic!("{} should open: {error}", path.display()));
            assert_eq!(document.renderer, "molstar");
            let runtime_dir = Path::new(&document.runtime_path)
                .parent()
                .expect("runtime html should have a parent");
            let config = fs::read_to_string(runtime_dir.join("preview-config.js"))
                .expect("preview config should be written");
            assert!(config.contains("\"externalRendererStatus\""));
            assert!(config.contains("Using Mol* because external xyzrender failed"));
            remove_runtime_artifacts(&document.runtime_path);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        });
    }

    #[test]
    fn opens_real_example_corpus_when_configured() {
        let Some(root) = std::env::var_os("BURETTE_REAL_EXAMPLES_ROOT") else {
            return;
        };
        let root = PathBuf::from(root);
        let inputs = root.join("inputs");
        let structures = root.join("structures");
        assert!(inputs.is_dir(), "{} should exist", inputs.display());
        assert!(structures.is_dir(), "{} should exist", structures.display());

        with_fake_xyzrender(|| {
            let app = mock_app_with_grid_registry();
            let result = open_documents_for_window_label(
                app.handle(),
                crate::windows::MAIN_WINDOW_LABEL,
                vec![
                    inputs.to_string_lossy().to_string(),
                    structures.to_string_lossy().to_string(),
                ],
                viewer_preferences(),
                None,
                None,
            )
            .expect("real example corpus should open");

            assert!(
                result.errors.is_empty(),
                "unexpected open errors: {}",
                result.errors.join("; ")
            );
            assert_eq!(result.documents.len(), 52);

            let documents_by_name: BTreeMap<String, (&str, &str)> = result
                .documents
                .iter()
                .map(|document| {
                    (
                        Path::new(&document.path)
                            .file_name()
                            .expect("real example file should have a name")
                            .to_string_lossy()
                            .to_string(),
                        (document.renderer.as_str(), document.runtime_path.as_str()),
                    )
                })
                .collect();

            for expected_absent in [
                "caffeine_charges.txt",
                "ethanol_dip.json",
                "ethanol_forces_efield.json",
                "mn-h2.log",
                "sn2.gif",
                "sn2_label.txt",
            ] {
                assert!(
                    !documents_by_name.contains_key(expected_absent),
                    "{expected_absent} should stay excluded from structure opening"
                );
            }

            for document in &result.documents {
                let path = Path::new(&document.path);
                assert_eq!(
                    document.renderer,
                    expected_real_renderer(path),
                    "{}",
                    path.display()
                );
                assert!(
                    Path::new(&document.runtime_path).is_file(),
                    "{} should create a runtime HTML file",
                    path.display()
                );
            }

            for document in &result.documents {
                remove_runtime_artifacts(&document.runtime_path);
            }
        });
    }
}
