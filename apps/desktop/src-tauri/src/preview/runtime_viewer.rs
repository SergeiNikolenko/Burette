use base64::Engine;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::{Manager, Runtime};

use super::formats::{normalize_renderer_mode, FormatInfo};
use super::runtime::{ViewerPreferences, ViewerReloadOptions};
use super::runtime_utils::{
    asset_document_url, asset_url, create_runtime_dir, escape_html, prune_runtime_dirs, stable_id,
};
use super::text_xyz::{converted_data_from_text, decode_structure_text, xyz_data_from_text};
use super::trace::{runtime_manifest, write_bytes_atomic, write_json_atomic};
use super::xyz::{xyz_frame, XyzPayload};
use super::xyzrender::{
    create_xyzrender_artifact, default_xyzrender_document_defaults, xyzrender_preset_options,
};

const XYZRENDER_LARGE_STRUCTURE_ATOM_LIMIT: usize = 1500;
const KETCHER_EDIT_MAX_BYTES: usize = 1024 * 1024;
const KETCHER_EDIT_MAX_ATOMS: usize = 300;
const EMBEDDED_PREVIEW_DATA_SCRIPT_MAX_BYTES: usize = 32 * 1024 * 1024;
const RDKIT_WASM_MAX_BYTES: usize = 16 * 1024 * 1024;
const VIEWER_MOLSTAR_CSP: &str = "default-src 'self' file: asset: data: blob:; connect-src 'self' file: asset: https://data.rcsb.org; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' file: asset:; style-src 'self' 'unsafe-inline' file: asset:; img-src 'self' file: asset: data: blob:; worker-src 'self' blob:;";
const VIEWER_EXTERNAL_ARTIFACT_CSP: &str = "default-src 'self' file: asset: data: blob:; connect-src 'self' file: asset:; script-src 'self' 'unsafe-inline' file: asset:; style-src 'self' 'unsafe-inline' file: asset:; img-src 'self' file: asset: data: blob:; worker-src 'none';";
const VIEWER_MINIMAL_CSP: &str = "default-src 'self' file: asset: data: blob:; connect-src 'self' file: asset:; script-src 'self' 'unsafe-inline' file: asset:; style-src 'self' 'unsafe-inline' file: asset:; img-src 'self' file: asset: data: blob:; worker-src 'none';";

pub(crate) struct CreatedRuntime {
    pub(crate) path: PathBuf,
    pub(crate) renderer: String,
    pub(crate) viewer_profile: String,
}

pub(crate) struct DockingRuntimeSource {
    pub(crate) path: String,
    pub(crate) label: String,
    pub(crate) extension: String,
    pub(crate) format: String,
    pub(crate) binary: bool,
    pub(crate) data: Vec<u8>,
    pub(crate) byte_count: usize,
    /// True when this model was derived from the trajectory itself rather than
    /// read from a topology the user supplied.
    pub(crate) synthetic: bool,
    pub(crate) indexed_trajectory: Option<super::trajectory::IndexedTrajectory>,
}

// Full topology scenes travel only in transient reload options; ordinary views keep their 8 KiB cap.
fn supported_renderer_view_state(value: &str) -> bool {
    if value.len() <= 8192 {
        return true;
    }
    if value.len() > 2 * 1024 * 1024 + 8192 {
        return false;
    }
    serde_json::from_str::<serde_json::Value>(value)
        .ok()
        .is_some_and(|state| state["version"] == 1 && state["topologyScene"]["version"] == 1)
}

pub(crate) fn create_runtime<R: Runtime>(
    app: &tauri::AppHandle<R>,
    file_path: &Path,
    extension: &str,
    format: &FormatInfo,
    renderer: &str,
    data: &[u8],
    preferences: &ViewerPreferences,
    reload_options: Option<&ViewerReloadOptions>,
) -> Result<CreatedRuntime, String> {
    let popout_sheet = crate::commands::popout_scene::sheet_checkpoint(app, file_path)?;
    let source_identity = crate::commands::popout_scene::recovery_source(app, file_path)?;
    let file_path = source_identity
        .as_ref()
        .map(|source| source.source_path.as_path())
        .unwrap_or(file_path);
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|err| err.to_string())?
        .join("viewer");
    let assets = base.join("assets");
    let runtime = base.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&assets).map_err(|err| err.to_string())?;
    create_runtime_dir(&base, &runtime)?;
    prune_runtime_dirs(&base);

    let label = file_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("structure");
    let maestro_text = (extension == "maegz")
        .then(|| decode_structure_text(data, extension))
        .transpose()?;
    let (conversion_data, conversion_extension) = maestro_text
        .as_ref()
        .map(|text| (text.as_bytes(), "mae"))
        .unwrap_or((data, extension));
    let source_xyz_data = xyz_data_from_text(conversion_data, conversion_extension, label);
    let converted_molstar_data =
        converted_data_from_text(conversion_data, conversion_extension, label);
    if extension == "maegz" && source_xyz_data.is_none() && converted_molstar_data.is_none() {
        return Err("Maestro gzip file contains no supported preview coordinates".to_string());
    }
    let external_molstar_data = if format.external_only
        || should_use_converted_molstar_data(format, &converted_molstar_data)
    {
        converted_molstar_data.clone()
    } else {
        None
    };
    if format.external_only
        && external_molstar_data.is_none()
        && source_xyz_data.is_none()
        && should_require_extracted_standalone_coordinates(extension)
    {
        let message = format!(
            "{label} does not contain standalone molecular coordinates Burette can preview. Open the referenced structure file directly if this output report points to one."
        );
        return create_not_renderable_runtime(file_path, &runtime, &message);
    }
    let active_model = reload_options.and_then(|options| options.active_model);
    let xyz_frame_source = external_molstar_data
        .as_ref()
        .filter(|converted| converted.extension == "xyz")
        .map(|converted| converted.data.as_slice())
        .unwrap_or(data);
    let xyz_payload = if format.molstar_format == "xyz" && !format.is_binary {
        xyz_frame(xyz_frame_source, active_model.unwrap_or(0))
    } else {
        None
    };
    let xyz_frame_count = xyz_payload
        .as_ref()
        .and_then(|payload| payload.frame_count)
        .unwrap_or(0);
    let pdb_model_count = if format.molstar_format == "pdb" && !format.is_binary {
        count_pdb_models(data)
    } else {
        0
    };
    let trajectory_frame_count = xyz_frame_count.max(pdb_model_count);
    let is_trajectory = trajectory_frame_count > 1;
    let xyzrender_available = xyzrender_available_for_document(format, data);
    let mut renderer = renderer.to_string();
    let requested_renderer = normalize_renderer_mode(&preferences.renderer_mode);
    if is_trajectory && requested_renderer == "auto" && renderer != "molstar" {
        renderer = "molstar".to_string();
    }
    if renderer == "xyzrender-external" && !xyzrender_available {
        renderer = "molstar".to_string();
    }
    if renderer == "molstar" && format.external_only && external_molstar_data.is_none() {
        renderer = "xyzrender-external".to_string();
    }
    if popout_sheet.is_some() {
        renderer = "xyzrender-external".to_owned();
    }
    let mut external_artifact = None;
    let mut external_status = None;
    let default_xyzrender = default_xyzrender_document_defaults(extension, file_path, data);
    let xyzrender_controls = reload_options
        .and_then(|options| options.xyzrender_controls.as_ref())
        .or(default_xyzrender
            .as_ref()
            .map(|defaults| &defaults.controls));
    let xyzrender_artifact_input = default_xyzrender
        .as_ref()
        .and_then(|defaults| defaults.input_path.as_deref())
        .unwrap_or(file_path);
    let xyzrender_input_data = if matches!(extension, "cub" | "cube") {
        None
    } else {
        xyz_payload
            .as_ref()
            .map(|payload| payload.data.as_slice())
            .or(source_xyz_data.as_deref())
    };
    if renderer == "xyzrender-external" && popout_sheet.is_none() {
        match create_xyzrender_artifact(
            xyzrender_artifact_input,
            &runtime,
            Some(&base.join("xyzrender-cache")),
            reload_options.and_then(|options| options.xyzrender_preset.as_deref()),
            reload_options.and_then(|options| options.xyzrender_orientation_ref.as_deref()),
            xyzrender_controls,
            None,
            xyzrender_input_data,
        ) {
            Ok(artifact) => {
                external_artifact = Some(artifact);
            }
            Err(error) if !format.external_only || external_molstar_data.is_some() => {
                renderer = "molstar".to_string();
                external_status = Some(json!({
                    "status": "fallback",
                    "requested": "xyzrender-external",
                    "message": format!("Using Mol* because external xyzrender failed: {error}")
                }));
            }
            Err(error) => return Err(error),
        }
    }
    let mesoscale = renderer == "molstar" && is_mesoscale_document(file_path, extension, data);
    let asset_profile = if mesoscale {
        AssetProfile::Mesoscale
    } else {
        AssetProfile::for_viewer_renderer(&renderer)
    };
    copy_web_assets(app, &assets, asset_profile)?;

    let mut payload = if renderer == "molstar" {
        XyzPayload {
            data: external_molstar_data
                .as_ref()
                .map(|converted| converted.data.clone())
                .unwrap_or_else(|| data.to_vec()),
            frame_count: None,
        }
    } else {
        XyzPayload {
            data: data.to_vec(),
            frame_count: None,
        }
    };

    let mut mvs_resource_urls = Vec::new();
    if renderer == "molstar" && extension == "mvsj" {
        let staged = super::mvs_resources::stage_resources(file_path, &runtime, &payload.data)?;
        payload.data = staged.data;
        mvs_resource_urls = staged.resource_urls;
    }

    let molstar_format = if renderer == "molstar" && external_molstar_data.is_some() {
        external_molstar_data
            .as_ref()
            .map(|converted| converted.extension)
            .unwrap_or(format.molstar_format.as_str())
    } else {
        format.molstar_format.as_str()
    };
    let source_path = file_path.to_string_lossy().to_string();
    let xyzrender_source_path = xyzrender_artifact_input.to_string_lossy().to_string();
    let mut config = json!({
        "format": molstar_format,
        "molstarFormat": molstar_format,
        "binary": format.is_binary,
        "renderer": renderer,
        "requestedRenderer": normalize_renderer_mode(&preferences.renderer_mode),
        "allowMolstarFallback": true,
        "label": label,
        "sourcePath": source_path,
        "xyzrenderSourcePath": xyzrender_source_path,
        "byteCount": data.len(),
        "previewByteCount": payload.data.len(),
        "sourceExtension": extension,
        "quickLookBuild": "burette-tauri",
        "debug": false,
        "theme": preferences.theme_for_runtime(),
        "themeTokens": preferences.theme_tokens(),
        "canvasBackground": preferences.canvas_background_for_runtime(),
        "documentId": stable_id(file_path),
        "uiScale": 0.9,
        "overlayOpacity": 0.90,
        "transparentBackground": preferences.resolved_transparent_background(),
        "sdfGrid": true,
        "sdfPosePager": renderer == "molstar" && molstar_format == "sdf" && !format.is_binary,
        "trajectoryControls": renderer == "molstar" && is_trajectory,
        "trajectoryFrameCount": trajectory_frame_count,
        "appViewer": true,
        "pubChemSearch": true,
        "tauriViewer": true,
        "molstarStyle": preferences.resolved_molstar_style(),
        "waterRepresentation": "line",
        "xyzrenderViewer": false,
        "xyzrenderAvailable": xyzrender_available,
        "molstarAvailable": !format.external_only || external_molstar_data.is_some(),
        "canOpenInVesta": format.can_open_in_vesta,
        "ketcherEditable": false,
        "showPanelControls": true,
        "defaultLayoutState": { "left": "hidden", "right": "hidden", "top": "hidden", "bottom": "hidden" }
    });
    config["viewerDefaults"] = preferences.viewer_defaults.runtime_config();
    if renderer == "molstar" && crate::commands::interaction_diagram::maps_interactions(extension) {
        config["interactionDiagramPage"] = json!(interaction_diagram_page(app));
    }
    config["xyzrenderAnimationSourcePath"] = json!(source_path);
    config["autoFocusStructure"] = json!(true);
    config["rendererViewState"] = json!(reload_options
        .and_then(|options| options.renderer_view_state.as_deref())
        .filter(|value| supported_renderer_view_state(value)));
    config["viewerProfile"] = json!(if mesoscale { "mesoscale" } else { "structure" });
    if mesoscale {
        config["graphicsMode"] = json!("balanced");
        config["uiMode"] = json!("hosted");
    }
    if let Some(input_data) = xyzrender_input_data {
        config["xyzrenderInputDataBase64"] =
            json!(base64::engine::general_purpose::STANDARD.encode(input_data));
        config["xyzrenderInputExtension"] = json!("xyz");
    }
    config["mvsResourceUrls"] = json!(mvs_resource_urls);
    if let Some(index) = active_model {
        config["activeModel"] = json!(index);
    }
    if let Some(cells) =
        reload_options.and_then(|options| options.sdf_collection_spread_cells.as_ref())
    {
        config["sdfCollectionSpreadCells"] = json!(cells);
    }

    if let Some(ketcher_config) = ketcher_edit_config(
        file_path,
        extension,
        data,
        data.len(),
        sdf_record_count(data),
    ) {
        if let Some(object) = ketcher_config.as_object() {
            for (key, value) in object {
                config[key.as_str()] = value.clone();
            }
        }
    }

    if let Some(artifact) = external_artifact {
        config["xyzrenderViewer"] = json!(true);
        config["xyzrenderPreset"] = json!(artifact.preset);
        config["xyzrenderPresetOptions"] = xyzrender_preset_options();
        if let Some(controls) = xyzrender_controls {
            config["xyzrenderControls"] =
                serde_json::to_value(controls).map_err(|err| err.to_string())?;
        }
        config["externalArtifact"] = json!({
            "path": artifact.relative_path,
            "inlineSvg": artifact.inline_svg,
            "type": artifact.output_type,
            "renderer": "xyzrender",
            "preset": artifact.preset,
            "configArgument": artifact.config_argument,
            "surfaceMode": artifact.surface_mode,
            "cacheKey": artifact.cache_key,
            "cacheHit": artifact.cache_hit,
            "cacheMiss": !artifact.cache_hit,
            "elapsedMs": artifact.elapsed_ms,
            "log": artifact.log
        });
    }
    if let Some(sheet) = popout_sheet {
        config["xyzrenderViewer"] = json!(true);
        config["xyzrenderPresetOptions"] = xyzrender_preset_options();
        config["xyzrenderPreset"] = sheet["items"][0]["preset"].clone();
        config["xyzrenderControls"] = sheet["items"][0]["controls"].clone();
        config["externalArtifact"] = json!({ "inlineSvg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1 1\"></svg>", "type": "svg", "renderer": "xyzrender" });
        config["popoutSheet"] = sheet;
    }
    if let Some(status) = external_status {
        config["externalRendererStatus"] = status;
    }
    if let Some(converted) = external_molstar_data.as_ref() {
        if !converted.staged_entries.is_empty() {
            if converted
                .staged_entries
                .iter()
                .any(|entry| entry.representation == "structure-scene-entry")
            {
                config["structureSceneMode"] = json!("structurePoses");
            }
            config["stagedEntries"] = json!(converted
                .staged_entries
                .iter()
                .map(|entry| json!({
                    "label": entry.label,
                    "format": entry.extension,
                    "binary": false,
                    "representation": entry.representation,
                    "requiredForReady": true,
                    "dataBase64": base64::engine::general_purpose::STANDARD.encode(&entry.data)
                }))
                .collect::<Vec<_>>());
        }
    }

    let config_text = serde_json::to_string(&config).map_err(|err| err.to_string())?;
    let include_data_script = should_embed_preview_data_script(payload.data.len());
    write_bytes_atomic(
        &runtime.join("index.html"),
        if mesoscale {
            mesoscale_viewer_html(
                file_path,
                &runtime,
                &assets,
                preferences,
                include_data_script,
            )
        } else {
            viewer_html(
                file_path,
                &runtime,
                &assets,
                &renderer,
                preferences,
                include_data_script,
            )
        }
        .as_bytes(),
    )?;
    write_bytes_atomic(
        &runtime.join("viewer-bridge.js"),
        viewer_bridge_js().as_bytes(),
    )?;
    write_bytes_atomic(
        &runtime.join("preview-config.js"),
        format!("window.BuretteConfig = {config_text};\n").as_bytes(),
    )?;
    write_bytes_atomic(&runtime.join("preview-data.bin"), &payload.data)?;
    if include_data_script {
        write_bytes_atomic(
            &runtime.join("preview-data.js"),
            format!(
                "window.BuretteDataBase64 = \"{}\";\nwindow.BuretteDataURL = null;\n",
                base64::engine::general_purpose::STANDARD.encode(&payload.data)
            )
            .as_bytes(),
        )?;
    }
    write_json_atomic(
        &runtime.join("manifest.json"),
        &runtime_manifest(
            &renderer,
            extension,
            &stable_id(file_path),
            data.len(),
            payload.data.len(),
            asset_profile.name(),
        ),
    )?;
    Ok(CreatedRuntime {
        path: runtime.join("index.html"),
        renderer,
        viewer_profile: if mesoscale { "mesoscale" } else { "structure" }.to_string(),
    })
}

pub(crate) fn create_combined_sdf_pose_runtime<R: Runtime>(
    app: &tauri::AppHandle<R>,
    label_path: &Path,
    title: &str,
    data: &[u8],
    preferences: &ViewerPreferences,
) -> Result<CreatedRuntime, String> {
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|err| err.to_string())?
        .join("viewer");
    let assets = base.join("assets");
    let runtime = base.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&assets).map_err(|err| err.to_string())?;
    create_runtime_dir(&base, &runtime)?;
    copy_web_assets(app, &assets, AssetProfile::Molstar)?;
    prune_runtime_dirs(&base);

    let document_id = stable_id(label_path);
    let mut config = json!({
        "format": "sdf",
        "molstarFormat": "sdf",
        "binary": false,
        "renderer": "molstar",
        "requestedRenderer": "molstar",
        "allowMolstarFallback": false,
        "label": title,
        "byteCount": data.len(),
        "previewByteCount": data.len(),
        "sourceExtension": "sdf",
        "quickLookBuild": "burette-tauri-combined-sdf-poses",
        "debug": false,
        "theme": preferences.theme_for_runtime(),
        "themeTokens": preferences.theme_tokens(),
        "canvasBackground": preferences.canvas_background_for_runtime(),
        "documentId": document_id,
        "uiScale": 0.9,
        "overlayOpacity": 0.90,
        "transparentBackground": preferences.resolved_transparent_background(),
        "sdfGrid": false,
        "sdfPosePager": true,
        "defaultSdfPoseMode": "all",
        "sdfPoseModeStorageKey": format!("buret.sdf.poseMode.{document_id}"),
        "trajectoryControls": false,
        "trajectoryFrameCount": 0,
        "appViewer": true,
        "pubChemSearch": true,
        "tauriViewer": true,
        "molstarStyle": preferences.resolved_molstar_style(),
        "waterRepresentation": "line",
        "xyzrenderViewer": false,
        "xyzrenderAvailable": false,
        "molstarAvailable": true,
        "canOpenInVesta": false,
        "ketcherEditable": false,
        "showPanelControls": true,
        "defaultLayoutState": { "left": "hidden", "right": "hidden", "top": "hidden", "bottom": "hidden" }
    });
    config["viewerDefaults"] = preferences.viewer_defaults.runtime_config();
    config["autoFocusStructure"] = json!(true);
    let config_text = serde_json::to_string(&config).map_err(|err| err.to_string())?;
    fs::write(
        runtime.join("index.html"),
        viewer_html(label_path, &runtime, &assets, "molstar", preferences, true),
    )
    .map_err(|err| err.to_string())?;
    fs::write(runtime.join("viewer-bridge.js"), viewer_bridge_js())
        .map_err(|err| err.to_string())?;
    fs::write(
        runtime.join("preview-config.js"),
        format!("window.BuretteConfig = {config_text};\n"),
    )
    .map_err(|err| err.to_string())?;
    fs::write(runtime.join("preview-data.bin"), data).map_err(|err| err.to_string())?;
    fs::write(
        runtime.join("preview-data.js"),
        format!(
            "window.BuretteDataBase64 = \"{}\";\nwindow.BuretteDataURL = null;\n",
            base64::engine::general_purpose::STANDARD.encode(data)
        ),
    )
    .map_err(|err| err.to_string())?;
    Ok(CreatedRuntime {
        path: runtime.join("index.html"),
        renderer: "molstar".to_string(),
        viewer_profile: "structure".to_string(),
    })
}

fn should_require_extracted_standalone_coordinates(extension: &str) -> bool {
    extension == "out"
}

fn should_embed_preview_data_script(byte_count: usize) -> bool {
    byte_count <= EMBEDDED_PREVIEW_DATA_SCRIPT_MAX_BYTES
}

fn create_not_renderable_runtime(
    file_path: &Path,
    runtime: &Path,
    message: &str,
) -> Result<CreatedRuntime, String> {
    let index_path = runtime.join("index.html");
    write_bytes_atomic(
        &index_path,
        not_renderable_html(file_path, message).as_bytes(),
    )?;
    write_json_atomic(
        &runtime.join("manifest.json"),
        &runtime_manifest(
            "not-renderable",
            file_path
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or(""),
            &stable_id(file_path),
            0,
            0,
            "not-renderable",
        ),
    )?;
    Ok(CreatedRuntime {
        path: index_path,
        renderer: "not-renderable".to_string(),
        viewer_profile: "structure".to_string(),
    })
}

fn count_pdb_models(data: &[u8]) -> usize {
    let text = String::from_utf8_lossy(data);
    text.lines()
        .filter(|line| line.trim_start().starts_with("MODEL"))
        .count()
}

pub(crate) fn create_docking_runtime<R: Runtime>(
    app: &tauri::AppHandle<R>,
    document_id: &str,
    label: &str,
    receptor: DockingRuntimeSource,
    ligands: Vec<DockingRuntimeSource>,
    active_pose: Option<usize>,
    scene_mode: Option<&str>,
    pose_mode: Option<&str>,
    preferences: &ViewerPreferences,
) -> Result<CreatedRuntime, String> {
    if ligands.is_empty() {
        return Err("Choose at least one ligand or pose file for docking view".to_string());
    }
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|err| err.to_string())?
        .join("viewer");
    let assets = base.join("assets");
    let runtime = base.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&assets).map_err(|err| err.to_string())?;
    create_runtime_dir(&base, &runtime)?;
    copy_web_assets(app, &assets, AssetProfile::Molstar)?;
    prune_runtime_dirs(&base);

    let preview_byte_count = receptor.data.len()
        + ligands
            .iter()
            .map(|ligand| ligand.data.len())
            .sum::<usize>();
    let byte_count = receptor.byte_count
        + ligands
            .iter()
            .map(|ligand| ligand.byte_count)
            .sum::<usize>();
    let source_config = |source: &DockingRuntimeSource| {
        json!({
            "path": source.path,
            "label": source.label,
            "extension": source.extension,
            "format": source.format,
            "binary": source.binary,
            "byteCount": source.byte_count,
            "synthetic": source.synthetic,
            "indexedTrajectory": source.indexed_trajectory
        })
    };
    let sdf_grid_path = ligands
        .iter()
        .find(|ligand| ligand.format == "sdf" && sdf_record_count(&ligand.data) > 1)
        .map(|ligand| ligand.path.as_str());
    let mut config = json!({
        "format": receptor.format.as_str(),
        "molstarFormat": receptor.format.as_str(),
        "binary": receptor.binary,
        "renderer": "molstar",
        "requestedRenderer": "molstar",
        "allowMolstarFallback": false,
        "label": label,
        "byteCount": byte_count,
        "previewByteCount": preview_byte_count,
        "quickLookBuild": "burette-tauri-docking",
        "debug": false,
        "theme": preferences.theme_for_runtime(),
        "themeTokens": preferences.theme_tokens(),
        "canvasBackground": preferences.canvas_background_for_runtime(),
        "documentId": document_id,
        "uiScale": 0.9,
        "overlayOpacity": 0.90,
        "transparentBackground": preferences.resolved_transparent_background(),
        "sdfGrid": false,
        "sdfGridPath": sdf_grid_path,
        "appViewer": true,
        "pubChemSearch": true,
        "tauriViewer": true,
        "molstarStyle": preferences.resolved_molstar_style(),
        "waterRepresentation": "line",
        "xyzrenderViewer": false,
        "xyzrenderAvailable": false,
        "molstarAvailable": true,
        "canOpenInVesta": false,
        "showPanelControls": true,
        "defaultLayoutState": { "left": "hidden", "right": "hidden", "top": "hidden", "bottom": "hidden" },
        "docking": {
            "activePose": active_pose,
            "sceneMode": scene_mode,
            "poseMode": pose_mode,
            "receptor": source_config(&receptor),
            "ligands": ligands.iter().map(source_config).collect::<Vec<_>>()
        }
    });
    config["viewerDefaults"] = preferences.viewer_defaults.runtime_config();
    config["autoFocusStructure"] = json!(true);
    let payloads = json!({
        "receptor": {
            "dataBase64": base64::engine::general_purpose::STANDARD.encode(&receptor.data)
        },
        "ligands": ligands.iter().map(|ligand| json!({
            "dataBase64": base64::engine::general_purpose::STANDARD.encode(&ligand.data)
        })).collect::<Vec<_>>()
    });
    let config_text = serde_json::to_string(&config).map_err(|err| err.to_string())?;
    let payload_text = serde_json::to_string(&payloads).map_err(|err| err.to_string())?;
    let title_path = PathBuf::from(label);
    write_bytes_atomic(
        &runtime.join("index.html"),
        viewer_html(&title_path, &runtime, &assets, "molstar", preferences, true).as_bytes(),
    )?;
    write_bytes_atomic(
        &runtime.join("viewer-bridge.js"),
        viewer_bridge_js().as_bytes(),
    )?;
    write_bytes_atomic(
        &runtime.join("preview-config.js"),
        format!("window.BuretteConfig = {config_text};\n").as_bytes(),
    )?;
    write_bytes_atomic(&runtime.join("preview-data.bin"), b"\n")?;
    write_bytes_atomic(
        &runtime.join("preview-data.js"),
        format!(
            "window.BuretteDataBase64 = \"Cg==\";\nwindow.BuretteDataURL = null;\nwindow.BuretteDockingPayloads = {payload_text};\n"
        )
        .as_bytes(),
    )?;
    write_json_atomic(
        &runtime.join("manifest.json"),
        &runtime_manifest(
            "molstar",
            "docking",
            document_id,
            byte_count,
            preview_byte_count,
            AssetProfile::Molstar.name(),
        ),
    )?;
    Ok(CreatedRuntime {
        path: runtime.join("index.html"),
        renderer: "molstar".to_string(),
        viewer_profile: "structure".to_string(),
    })
}

fn sdf_record_count(data: &[u8]) -> usize {
    String::from_utf8_lossy(data)
        .split("$$$$")
        .filter(|record| !record.trim().is_empty())
        .count()
}

fn ketcher_edit_config(
    file_path: &Path,
    extension: &str,
    data: &[u8],
    source_byte_count: usize,
    sdf_record_count: usize,
) -> Option<serde_json::Value> {
    if source_byte_count > KETCHER_EDIT_MAX_BYTES {
        return None;
    }
    let text = String::from_utf8_lossy(data);
    let atom_count = match extension {
        "pdb" | "ent" => {
            if source_byte_count > 512 * 1024
                || text
                    .lines()
                    .filter(|line| line.starts_with("MODEL "))
                    .count()
                    > 1
            {
                return None;
            }
            text.lines()
                .filter(|line| line.starts_with("ATOM  ") || line.starts_with("HETATM"))
                .count()
        }
        "mol" => molfile_atom_count(&text),
        "sdf" | "sd" => {
            if sdf_record_count != 1 {
                return None;
            }
            let record = text.split("$$$$").next().unwrap_or(text.as_ref());
            molfile_atom_count(record)
        }
        _ => return None,
    };
    if atom_count == 0 || atom_count > KETCHER_EDIT_MAX_ATOMS {
        return None;
    }
    let title = file_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("structure");
    Some(json!({
        "ketcherEditable": true,
        "ketcherSourcePath": file_path.to_string_lossy(),
        "ketcherSourceExtension": extension,
        "ketcherSourceTitle": title,
        "ketcherAtomCount": atom_count,
        "ketcherMaxAtoms": KETCHER_EDIT_MAX_ATOMS,
        "ketcherMaxBytes": KETCHER_EDIT_MAX_BYTES
    }))
}

fn molfile_atom_count(text: &str) -> usize {
    text.lines()
        .nth(3)
        .and_then(|line| line.get(..3))
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(0)
}

fn should_use_converted_molstar_data(
    format: &FormatInfo,
    data: &Option<super::text_xyz::ConvertedStructureData>,
) -> bool {
    data.is_some()
        && !format.is_binary
        && matches!(
            format.molstar_format.as_str(),
            "gro"
                | "mmcif"
                | "cifCore"
                | "lammpstrj"
                | "dump"
                | "pos"
                | "cfg"
                | "data"
                | "lammps"
                | "lmp"
        )
}

fn xyzrender_available_for_document(format: &FormatInfo, data: &[u8]) -> bool {
    if format.external_only || !can_use_external_xyzrender(format) {
        return true;
    }
    if !matches!(
        format.molstar_format.as_str(),
        "pdb" | "pdbqt" | "mmcif" | "cifCore"
    ) {
        return true;
    }
    let atom_count = protein_like_atom_record_count(data);
    atom_count == 0 || atom_count <= XYZRENDER_LARGE_STRUCTURE_ATOM_LIMIT
}

fn can_use_external_xyzrender(format: &FormatInfo) -> bool {
    !format.is_binary
        && matches!(
            format.molstar_format.as_str(),
            "sdf" | "pdb" | "pdbqt" | "mmcif" | "cifCore"
        )
}

fn protein_like_atom_record_count(data: &[u8]) -> usize {
    let text = String::from_utf8_lossy(data);
    let mut count = 0;
    for line in text.lines() {
        if line.starts_with("ATOM") || line.starts_with("HETATM") {
            count += 1;
            if count > XYZRENDER_LARGE_STRUCTURE_ATOM_LIMIT {
                return count;
            }
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::{
        copy_web_assets, ketcher_edit_config, protein_like_atom_record_count,
        xyzrender_available_for_document, AssetProfile,
    };
    use crate::preview::formats::FormatInfo;
    use crate::preview::runtime::ViewerPreferences;
    use std::fs;
    use std::path::Path;

    #[test]
    fn renderer_view_state_keeps_ordinary_views_small_and_bounds_topology_reload_bytes() {
        assert!(super::supported_renderer_view_state(&"x".repeat(8192)));
        assert!(!super::supported_renderer_view_state(&"x".repeat(8193)));
        for value in [
            serde_json::json!({"version": 1, "camera": {"padding": "x".repeat(8192)}}),
            serde_json::json!({"version": 2, "topologyScene": {"version": 1}, "padding": "x".repeat(8192)}),
            serde_json::json!({"version": 1, "topologyScene": {"version": 2}, "padding": "x".repeat(8192)}),
        ] {
            assert!(!super::supported_renderer_view_state(&value.to_string()));
        }
        let prefix = r#"{"version":1,"topologyScene":{"version":1},"padding":""#;
        let suffix = r#""}"#;
        let remaining = 2 * 1024 * 1024 + 8192 - prefix.len() - suffix.len();
        let padding = format!(
            "{}{}",
            "界".repeat(remaining / 3),
            "x".repeat(remaining % 3)
        );
        let exact = format!("{prefix}{padding}{suffix}");
        assert!(super::supported_renderer_view_state(&exact));
        assert!(!super::supported_renderer_view_state(&format!("{exact} ")));
    }

    #[test]
    fn ordinary_and_mesoscale_sessions_choose_their_own_runtime() {
        for (transformer, expected) in [
            ("ms-plugin.raw-data", false),
            ("ms-plugin.mesoscale-state", true),
        ] {
            let session = serde_json::json!({"entries": [{"snapshot": {"data": {"tree": {
                "transforms": [{"transformer": transformer}]
            }}}}]});
            assert_eq!(
                super::is_mesoscale_document(
                    Path::new("scene.molj"),
                    "molj",
                    session.to_string().as_bytes()
                ),
                expected
            );
            let json = session.to_string();
            let archive = crate::preview::session_archive::tests::archive(&[
                ("assets/first", b"asset", false),
                ("state.json", json.as_bytes(), true),
            ]);
            assert_eq!(
                super::is_mesoscale_document(Path::new("scene.molx"), "molx", &archive),
                expected
            );
        }
        assert!(super::is_mesoscale_document(
            Path::new("broken.molx"),
            "molx",
            b"broken"
        ));
    }

    #[test]
    fn extracted_pdb_molecules_offer_ketcher_without_enabling_large_or_multi_model_files() {
        let atom =
            "HETATM    1 FE   HEM H   1       1.000   2.000   3.000  1.00  0.00          FE\n";
        let path = Path::new("HEM-H-1.pdb");
        let config = ketcher_edit_config(path, "pdb", atom.as_bytes(), atom.len(), 0).unwrap();
        assert_eq!(config["ketcherAtomCount"], 1);
        assert_eq!(config["ketcherSourceExtension"], "pdb");
        for text in [
            atom.repeat(301),
            format!("MODEL        1\n{atom}ENDMDL\nMODEL        2\n{atom}ENDMDL\n"),
            "END\n".into(),
        ] {
            assert!(ketcher_edit_config(path, "pdb", text.as_bytes(), text.len(), 0).is_none());
        }
    }

    fn format(molstar_format: &str) -> FormatInfo {
        FormatInfo {
            molstar_format: molstar_format.to_string(),
            is_binary: false,
            external_only: false,
            can_open_in_vesta: false,
        }
    }

    fn preferences() -> ViewerPreferences {
        ViewerPreferences {
            theme: "auto".to_string(),
            canvas_background: "opaque".to_string(),
            renderer_mode: "auto".to_string(),
            molstar_style: "default".to_string(),
            desktop_preview_limit_mib: 1024,
            theme_light_accent: "#0066cc".to_string(),
            theme_light_background: "#ffffff".to_string(),
            theme_light_foreground: "#111111".to_string(),
            theme_light_ui_font: "system".to_string(),
            theme_light_editor_font: "monospace".to_string(),
            theme_light_translucent: 0.8,
            theme_light_contrast: 1.0,
            theme_dark_accent: "#66aaff".to_string(),
            theme_dark_background: "#111111".to_string(),
            theme_dark_foreground: "#ffffff".to_string(),
            theme_dark_ui_font: "system".to_string(),
            theme_dark_editor_font: "monospace".to_string(),
            theme_dark_translucent: 0.8,
            theme_dark_contrast: 1.0,
            viewer_defaults: Default::default(),
        }
    }

    #[test]
    fn disables_xyzrender_for_large_protein_like_pdb() {
        let data = (0..1501)
            .map(|index| {
                format!(
                    "ATOM  {:5}  CA  ALA A{:4}       0.000   0.000   0.000  1.00 20.00           C\n",
                    index + 1,
                    index + 1
                )
            })
            .collect::<String>();
        assert_eq!(protein_like_atom_record_count(data.as_bytes()), 1501);
        assert!(!xyzrender_available_for_document(
            &format("pdb"),
            data.as_bytes()
        ));
    }

    #[test]
    fn keeps_xyzrender_for_small_pdb_ligand() {
        let data =
            b"ATOM      1  C   LIG A   1       0.000   0.000   0.000  1.00 20.00           C\n";
        assert!(xyzrender_available_for_document(&format("pdb"), data));
    }

    #[test]
    fn maps_asset_profiles_to_only_required_files() {
        assert_eq!(
            AssetProfile::for_viewer_renderer("molstar"),
            AssetProfile::Molstar
        );
        assert_eq!(
            AssetProfile::for_viewer_renderer("xyzrender-external"),
            AssetProfile::ExternalXyzrender
        );
        assert!(AssetProfile::Molstar.copies_rdkit());
        assert_eq!(AssetProfile::Mesoscale.name(), "desktop-mesoscale");
        assert_eq!(
            AssetProfile::Mesoscale.files(),
            ["mesoscale.js", "mesoscale.css"]
        );
        assert!(!AssetProfile::Mesoscale.copies_rdkit());
        assert!(AssetProfile::Grid.copies_rdkit());
        for helper in [
            "superposition-panel.js",
            "molecule-preview-interactions.js",
            "renderer-view-state.js",
            "color-picker.js",
            "viewer-react.js",
            "native-viewer-menus.js",
            "scene-file-actions.js",
            "sequence-panel.js",
        ] {
            assert!(AssetProfile::Molstar.files().contains(&helper));
            assert!(AssetProfile::ExternalXyzrender.files().contains(&helper));
        }
        assert!(!AssetProfile::Molstar.files().contains(&"grid-viewer.js"));
        assert!(!AssetProfile::Molstar.files().contains(&"xyz-fast.js"));
        assert!(!AssetProfile::Grid.files().contains(&"molstar.js"));
        assert!(!AssetProfile::ExternalXyzrender
            .files()
            .contains(&"molstar.js"));
    }

    #[test]
    fn molstar_profile_copies_rdkit_for_ligand_previews_without_grid_assets() {
        let app = tauri::test::mock_app();
        let assets = std::env::temp_dir().join(format!("burette-assets-{}", uuid::Uuid::new_v4()));

        copy_web_assets(app.handle(), &assets, AssetProfile::Molstar)
            .expect("molstar assets should copy");

        assert!(assets.join("molstar.js").is_file());
        assert!(assets.join("molstar.css").is_file());
        assert!(assets.join("viewer.js").is_file());
        assert!(assets.join("sequence-panel.js").is_file());
        let helper = "sdf-collection-scene.js";
        let source = super::bundled_web_dir(app.handle()).expect("bundled web assets");
        assert_eq!(
            fs::read(assets.join(helper)).expect("collection helper should copy"),
            fs::read(source.join(helper)).expect("collection helper source")
        );
        assert!(!assets.join("grid-viewer.js").exists());
        assert!(!assets.join("grid.css").exists());
        assert!(assets.join("rdkit").join("RDKit_minimal.js").is_file());
        assert!(assets.join("rdkit").join("RDKit_minimal.wasm").is_file());
        let wasm_data = fs::read_to_string(assets.join("rdkit-wasm-data.js"))
            .expect("RDKit wasm data script should exist");
        assert!(wasm_data.starts_with("// sha256:"));
        assert!(wasm_data.contains("\nwindow.BuretteRDKitWasmBase64 = \""));

        fs::write(
            assets.join("rdkit-wasm-data.js"),
            "// sha256:stale\npartial",
        )
        .expect("write stale RDKit wasm data script");
        copy_web_assets(app.handle(), &assets, AssetProfile::Molstar)
            .expect("stale RDKit wasm data should be replaced");
        let repaired_wasm_data = fs::read_to_string(assets.join("rdkit-wasm-data.js"))
            .expect("repaired RDKit wasm data script should exist");
        assert!(repaired_wasm_data.starts_with("// sha256:"));
        assert!(!repaired_wasm_data.contains("partial"));

        let _ = fs::remove_dir_all(assets);
    }

    #[test]
    fn cached_profile_repairs_deleted_files_and_changed_wasm_script() {
        let base =
            std::env::temp_dir().join(format!("burette-profile-cache-{}", uuid::Uuid::new_v4()));
        let source = base.join("source");
        let assets = base.join("assets");
        fs::create_dir_all(source.join("rdkit")).unwrap();
        for name in AssetProfile::Grid.files() {
            fs::write(source.join(name), name).unwrap();
        }
        fs::write(
            source.join("rdkit/RDKit_minimal.wasm"),
            b"small wasm fixture",
        )
        .unwrap();
        super::copy_profile_assets(&source, &assets, AssetProfile::Grid).unwrap();
        let wasm_data = assets.join("rdkit-wasm-data.js");
        let expected = fs::read(&wasm_data).unwrap();
        let modified = fs::metadata(&wasm_data).unwrap().modified().unwrap();
        for _ in 0..1000 {
            super::copy_profile_assets(&source, &assets, AssetProfile::Grid).unwrap();
        }
        assert_eq!(
            fs::metadata(&wasm_data).unwrap().modified().unwrap(),
            modified
        );

        fs::write(&wasm_data, "// stale").unwrap();
        super::copy_profile_assets(&source, &assets, AssetProfile::Grid).unwrap();
        assert_eq!(fs::read(&wasm_data).unwrap(), expected);
        fs::remove_file(assets.join("grid-viewer.js")).unwrap();
        fs::remove_file(assets.join("rdkit/RDKit_minimal.wasm")).unwrap();
        super::copy_profile_assets(&source, &assets, AssetProfile::Grid).unwrap();
        assert_eq!(
            fs::read(assets.join("grid-viewer.js")).unwrap(),
            b"grid-viewer.js"
        );
        assert_eq!(
            fs::read(assets.join("rdkit/RDKit_minimal.wasm")).unwrap(),
            b"small wasm fixture"
        );
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn skips_embedded_preview_data_script_for_large_payloads() {
        assert!(super::should_embed_preview_data_script(1024));
        assert!(!super::should_embed_preview_data_script(
            super::EMBEDDED_PREVIEW_DATA_SCRIPT_MAX_BYTES + 1
        ));
    }

    #[test]
    fn grid_profile_copies_rdkit_once_and_skips_matching_files() {
        let app = tauri::test::mock_app();
        let assets = std::env::temp_dir().join(format!("burette-assets-{}", uuid::Uuid::new_v4()));

        copy_web_assets(app.handle(), &assets, AssetProfile::Grid)
            .expect("grid assets should copy");
        let wasm = assets.join("rdkit").join("RDKit_minimal.wasm");
        let first_modified = fs::metadata(&wasm)
            .expect("RDKit wasm should exist")
            .modified()
            .expect("RDKit wasm mtime should be readable");

        copy_web_assets(app.handle(), &assets, AssetProfile::Grid)
            .expect("matching grid assets should be skipped");
        let second_modified = fs::metadata(&wasm)
            .expect("RDKit wasm should still exist")
            .modified()
            .expect("RDKit wasm mtime should still be readable");

        assert_eq!(first_modified, second_modified);
        assert!(assets.join("grid-viewer.js").is_file());
        assert!(assets.join("grid.css").is_file());
        assert!(!assets.join("molstar.js").exists());

        let _ = fs::remove_dir_all(assets);
    }

    #[test]
    fn external_artifact_csp_does_not_grant_eval_or_wasm() {
        let html = super::viewer_html(
            Path::new("example.pdb"),
            Path::new("/tmp/runtime"),
            Path::new("/tmp/assets"),
            "xyzrender-external",
            &preferences(),
            false,
        );

        assert!(html.contains("Content-Security-Policy"));
        assert!(!html.contains("unsafe-eval"));
        assert!(!html.contains("wasm-unsafe-eval"));
        assert!(html.contains("worker-src 'none'"));
    }

    #[test]
    fn molstar_csp_allows_eval_and_wasm_for_rdkit_ligand_previews() {
        let html = super::viewer_html(
            Path::new("example.pdb"),
            Path::new("/tmp/runtime"),
            Path::new("/tmp/assets"),
            "molstar",
            &preferences(),
            false,
        );

        assert!(html.contains("Content-Security-Policy"));
        assert!(html.contains("unsafe-eval"));
        assert!(html.contains("wasm-unsafe-eval"));
        assert!(html.contains("window.BuretteRDKitWasmDataURL"));
        assert!(html.contains("rdkit-wasm-data.js"));
        // All native viewer helpers must load before the viewer installs menus.
        let scripts: Vec<_> = html
            .lines()
            .filter(|line| line.contains("<script src="))
            .collect();
        for helper in [
            "superposition-panel.js",
            "color-picker.js",
            "molecule-preview-interactions.js",
            "renderer-view-state.js",
            "sequence-panel.js",
        ] {
            let helper_index = scripts
                .iter()
                .position(|line| line.contains(helper))
                .expect("native viewer helper script");
            let viewer_index = scripts
                .iter()
                .position(|line| line.contains("viewer.js\""))
                .expect("viewer script");
            assert!(helper_index < viewer_index);
        }
    }

    /// Collects every path under `assets` that the HTML references, whether as
    /// an eager `<script src>` / `<link href>` or as a lazy `window.*URL` global.
    fn referenced_asset_paths(html: &str, assets: &Path) -> Vec<String> {
        // Asset names are joined to `assets` with the platform separator.
        let separator = if cfg!(windows) { "%5C" } else { "%2F" };
        let prefix = format!("{}{separator}", super::asset_url(assets));
        html.match_indices(&prefix)
            .map(|(index, _)| {
                let rest = &html[index + prefix.len()..];
                let end = rest.find('"').expect("asset URL should be quoted");
                rest[..end].replace("%2F", "/").replace("%5C", "/")
            })
            .collect()
    }

    fn assert_html_assets_are_copied(html: &str, assets: &Path, profile: AssetProfile) {
        let referenced = referenced_asset_paths(html, assets);
        assert!(
            !referenced.is_empty(),
            "viewer HTML should reference assets"
        );
        for path in referenced {
            let copied = profile.files().contains(&path.as_str())
                || (profile.copies_rdkit()
                    && (path.starts_with("rdkit/") || path == "rdkit-wasm-data.js"));
            assert!(
                copied,
                "{path} is referenced by viewer_html but {:?} does not copy it",
                profile
            );
        }
    }

    #[test]
    fn molstar_viewer_html_references_only_copied_assets() {
        let assets = Path::new("/tmp/assets");
        let html = super::viewer_html(
            Path::new("example.pdb"),
            Path::new("/tmp/runtime"),
            assets,
            "molstar",
            &preferences(),
            false,
        );

        let referenced = referenced_asset_paths(&html, assets);
        for lazy in [
            "native-viewer-menus.js",
            "scene-file-actions.js",
            "sdf-collection-scene.js",
            "molstar.js",
            "rdkit/RDKit_minimal.js",
            "rdkit-wasm-data.js",
        ] {
            assert!(
                referenced.iter().any(|path| path == lazy),
                "{lazy} should be referenced by the Mol* viewer HTML"
            );
        }
        assert_html_assets_are_copied(&html, assets, AssetProfile::Molstar);
    }

    #[test]
    fn external_artifact_html_loads_only_copied_scripts_eagerly() {
        let assets = Path::new("/tmp/assets");
        let html = super::viewer_html(
            Path::new("example.pdb"),
            Path::new("/tmp/runtime"),
            assets,
            "xyzrender-external",
            &preferences(),
            false,
        );

        // The external renderer never loads Mol* or RDKit, so only the eager tags
        // must resolve against the copied profile.
        let eager: String = html
            .lines()
            .filter(|line| line.contains("<script src=") || line.contains("<link rel="))
            .collect::<Vec<_>>()
            .join("\n");
        assert_html_assets_are_copied(&eager, assets, AssetProfile::ExternalXyzrender);
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) enum AssetProfile {
    Molstar,
    Mesoscale,
    Grid,
    ExternalXyzrender,
}

impl AssetProfile {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Molstar => "desktop-molstar",
            Self::Mesoscale => "desktop-mesoscale",
            Self::Grid => "desktop-grid",
            Self::ExternalXyzrender => "external-artifact",
        }
    }

    fn files(self) -> &'static [&'static str] {
        match self {
            Self::Molstar => &[
                "molstar.js",
                "molstar.css",
                "viewer-runtime.css",
                "viewer-shell.js",
                "burette-agent.js",
                "trajectory-smoothing.js",
                "molstar-preset-preview-controller.js",
                "superposition-panel.js",
                "molecule-preview-interactions.js",
                "renderer-view-state.js",
                "color-picker.js",
                "viewer-react.js",
                "native-viewer-menus.js",
                "scene-file-actions.js",
                "geometry-preview.js",
                "atom-drag.js",
                "scene-media.js",
                "sdf-collection-scene.js",
                "sequence-panel.js",
                "svg-sanitizer.js",
                "viewer.js",
            ],
            Self::Mesoscale => &["mesoscale.js", "mesoscale.css"],
            Self::Grid => &[
                "viewer-react.js",
                "native-viewer-menus.js",
                "grid-ui.js",
                "grid-viewer.js",
                "grid.css",
            ],
            Self::ExternalXyzrender => &[
                "molstar.css",
                "viewer-runtime.css",
                "viewer-shell.js",
                "burette-agent.js",
                "trajectory-smoothing.js",
                "molstar-preset-preview-controller.js",
                "superposition-panel.js",
                "molecule-preview-interactions.js",
                "renderer-view-state.js",
                "color-picker.js",
                "viewer-react.js",
                "native-viewer-menus.js",
                "scene-file-actions.js",
                "geometry-preview.js",
                "atom-drag.js",
                "scene-media.js",
                "sequence-panel.js",
                "svg-sanitizer.js",
                "viewer.js",
            ],
        }
    }

    fn copies_rdkit(self) -> bool {
        matches!(self, Self::Molstar | Self::Grid)
    }

    fn for_viewer_renderer(renderer: &str) -> Self {
        match renderer {
            "molstar" => Self::Molstar,
            "xyzrender-external" => Self::ExternalXyzrender,
            _ => Self::Molstar,
        }
    }
}

pub(crate) fn copy_web_assets<R: Runtime>(
    app: &tauri::AppHandle<R>,
    assets: &Path,
    profile: AssetProfile,
) -> Result<(), String> {
    let source = bundled_web_dir(app)?;
    copy_profile_assets(&source, assets, profile)
}

#[derive(Eq, PartialEq)]
struct AssetStamp {
    source: Option<(u64, SystemTime)>,
    destination: Option<(u64, SystemTime)>,
    rdkit: Option<(u64, SystemTime)>,
    wasm_source: Option<(u64, SystemTime)>,
    wasm_data: Option<(u64, SystemTime)>,
}

impl AssetStamp {
    fn read(source: &Path, assets: &Path, profile: AssetProfile) -> Self {
        fn metadata(path: &Path) -> Option<(u64, SystemTime)> {
            let metadata = fs::metadata(path).ok()?;
            Some((metadata.len(), metadata.modified().ok()?))
        }
        Self {
            source: metadata(source),
            destination: metadata(assets),
            rdkit: profile
                .copies_rdkit()
                .then(|| metadata(&assets.join("rdkit")))
                .flatten(),
            wasm_source: profile
                .copies_rdkit()
                .then(|| metadata(&source.join("rdkit/RDKit_minimal.wasm")))
                .flatten(),
            wasm_data: profile
                .copies_rdkit()
                .then(|| metadata(&assets.join("rdkit-wasm-data.js")))
                .flatten(),
        }
    }
}

struct AssetValidation {
    stamp: AssetStamp,
    checked: Instant,
}

fn copy_profile_assets(source: &Path, assets: &Path, profile: AssetProfile) -> Result<(), String> {
    type AssetKey = (PathBuf, PathBuf, AssetProfile);
    static VALIDATED: OnceLock<Mutex<HashMap<AssetKey, AssetValidation>>> = OnceLock::new();
    let mut validated = VALIDATED
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|error| error.to_string())?;
    let key = (source.to_path_buf(), assets.to_path_buf(), profile);
    let stamp = AssetStamp::read(source, assets, profile);
    // Packaged sources are immutable for the process lifetime. Constant-size
    // sentinels catch cache deletion and WASM-script corruption immediately;
    // periodic full validation also repairs in-place edits during development.
    if validated.get(&key).is_some_and(|entry| {
        entry.stamp == stamp && entry.checked.elapsed() < Duration::from_secs(60)
    }) {
        return Ok(());
    }
    fs::create_dir_all(assets).map_err(|err| err.to_string())?;
    for name in profile.files() {
        copy_file_if_needed(&source.join(name), &assets.join(name), name)?;
    }
    if profile.copies_rdkit() {
        let rdkit_source = source.join("rdkit");
        if rdkit_source.exists() {
            copy_dir_if_needed(&rdkit_source, &assets.join("rdkit"))?;
            write_rdkit_wasm_data_if_needed(
                &rdkit_source.join("RDKit_minimal.wasm"),
                &assets.join("rdkit-wasm-data.js"),
            )?;
        }
    }
    validated.insert(
        key,
        AssetValidation {
            stamp: AssetStamp::read(source, assets, profile),
            checked: Instant::now(),
        },
    );
    Ok(())
}

fn write_rdkit_wasm_data_if_needed(source: &Path, destination: &Path) -> Result<(), String> {
    let bytes = fs::read(source).map_err(|error| format!("read RDKit wasm: {error}"))?;
    if bytes.len() > RDKIT_WASM_MAX_BYTES {
        return Err(format!(
            "RDKit wasm exceeds the {} MiB asset limit",
            RDKIT_WASM_MAX_BYTES / (1024 * 1024)
        ));
    }
    let fingerprint = format!(
        "// sha256:{}",
        base64::engine::general_purpose::STANDARD.encode(Sha256::digest(&bytes))
    );
    let destination_is_current = fs::File::open(destination)
        .ok()
        .and_then(|file| BufReader::new(file.take(256)).lines().next()?.ok())
        .is_some_and(|line| line == fingerprint);
    if destination_is_current {
        return Ok(());
    }
    let base64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    write_bytes_atomic(
        destination,
        format!("{fingerprint}\nwindow.BuretteRDKitWasmBase64 = \"{base64}\";\n").as_bytes(),
    )
    .map_err(|error| format!("write RDKit wasm data: {error}"))
}

// The 2D interaction map page, a bundle resource beside the viewer assets. The
// viewer's ligand card frames it and the app computes its diagrams.
fn interaction_diagram_page<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    let page = app
        .path()
        .resolve(
            "interaction-diagram/index.html",
            tauri::path::BaseDirectory::Resource,
        )
        .ok()?;
    page.is_file().then(|| asset_document_url(&page))
}

fn bundled_web_dir<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    if let Ok(resource) = app
        .path()
        .resolve("ViewerWeb", tauri::path::BaseDirectory::Resource)
    {
        if resource.exists() {
            return Ok(resource);
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .unwrap_or(&manifest_dir);
    let dev = repo_root.join("PreviewExtension").join("Web");
    if dev.exists() {
        return Ok(dev);
    }
    Err("Burette Web runtime assets were not found".into())
}

fn copy_dir_if_needed(source: &Path, destination: &Path) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|err| err.to_string())?;
    for entry in fs::read_dir(source).map_err(|err| err.to_string())? {
        let entry = entry.map_err(|err| err.to_string())?;
        let ty = entry.file_type().map_err(|err| err.to_string())?;
        let next_dest = destination.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_if_needed(&entry.path(), &next_dest)?;
        } else {
            let entry_path = entry.path();
            let label = entry_path.strip_prefix(source).unwrap_or(&entry_path);
            copy_file_if_needed(
                &entry_path,
                &next_dest,
                &format!("rdkit/{}", label.display()),
            )?;
        }
    }
    Ok(())
}

fn copy_file_if_needed(source: &Path, destination: &Path, label: &str) -> Result<(), String> {
    if destination_matches_source(source, destination)? {
        return Ok(());
    }
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    fs::copy(source, destination).map_err(|err| format!("copy {label}: {err}"))?;
    eprintln!("Burette asset copied: {label}");
    Ok(())
}

fn destination_matches_source(source: &Path, destination: &Path) -> Result<bool, String> {
    let source_metadata = fs::metadata(source).map_err(|err| err.to_string())?;
    let Ok(destination_metadata) = fs::metadata(destination) else {
        return Ok(false);
    };
    if source_metadata.len() != destination_metadata.len() {
        return Ok(false);
    }
    let source_modified = source_metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let destination_modified = destination_metadata
        .modified()
        .unwrap_or(SystemTime::UNIX_EPOCH);
    Ok(destination_modified >= source_modified)
}

fn viewer_html(
    file_path: &Path,
    runtime: &Path,
    assets: &Path,
    renderer: &str,
    preferences: &ViewerPreferences,
    include_data_script: bool,
) -> String {
    let title = escape_html(
        file_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("structure"),
    );
    let background_class = if preferences.canvas_background == "transparent" {
        "burette-transparent-background"
    } else {
        "burette-opaque-background"
    };
    let runtime_css = asset_url(&assets.join("viewer-runtime.css"));
    let shell_js = asset_url(&assets.join("viewer-shell.js"));
    let bridge_js = asset_url(&runtime.join("viewer-bridge.js"));
    let config_js = asset_url(&runtime.join("preview-config.js"));
    let data_js = asset_url(&runtime.join("preview-data.js"));
    let data_bin_js = asset_url(&runtime.join("preview-data.bin"));
    let data_script = if include_data_script {
        format!(r#"<script src="{data_js}"></script>"#)
    } else {
        String::new()
    };
    let csp = viewer_csp(renderer);
    let agent_js = asset_url(&assets.join("burette-agent.js"));
    let trajectory_smoothing_js = asset_url(&assets.join("trajectory-smoothing.js"));
    let preset_preview_controller_js =
        asset_url(&assets.join("molstar-preset-preview-controller.js"));
    let viewer_react_js = asset_url(&assets.join("viewer-react.js"));
    let native_menus_js = asset_url(&assets.join("native-viewer-menus.js"));
    let scene_files_js = asset_url(&assets.join("scene-file-actions.js"));
    let geometry_preview_js = asset_url(&assets.join("geometry-preview.js"));
    let atom_drag_js = asset_url(&assets.join("atom-drag.js"));
    let scene_media_js = asset_url(&assets.join("scene-media.js"));
    let sdf_collection_js = asset_url(&assets.join("sdf-collection-scene.js"));
    let superposition_panel_js = asset_url(&assets.join("superposition-panel.js"));
    let color_picker_js = asset_url(&assets.join("color-picker.js"));
    let sequence_panel_js = asset_url(&assets.join("sequence-panel.js"));
    let molecule_preview_interactions_js =
        asset_url(&assets.join("molecule-preview-interactions.js"));
    let renderer_view_state_js = asset_url(&assets.join("renderer-view-state.js"));
    let sanitizer_js = asset_url(&assets.join("svg-sanitizer.js"));
    let viewer_js = asset_url(&assets.join("viewer.js"));
    let molstar_css = asset_url(&assets.join("molstar.css"));
    let molstar_js = asset_url(&assets.join("molstar.js"));
    let rdkit_js = asset_url(&assets.join("rdkit/RDKit_minimal.js"));
    let rdkit_wasm = asset_url(&assets.join("rdkit/RDKit_minimal.wasm"));
    let rdkit_wasm_data = asset_url(&assets.join("rdkit-wasm-data.js"));
    let (renderer_styles, renderer_scripts) = match renderer {
        "xyzrender-external" => (
            format!(r#"<link rel="stylesheet" href="{molstar_css}" />"#),
            "".to_string(),
        ),
        _ => (
            format!(r#"<link rel="stylesheet" href="{molstar_css}" />"#),
            format!(r#"<script src="{molstar_js}"></script>"#),
        ),
    };
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="{csp}" />
  <title>Burette - {title}</title>
  {renderer_styles}
  <link rel="stylesheet" href="{runtime_css}" />
  <script src="{bridge_js}"></script>
  <script>
    window.BurettePreviewConfigURL = {config_js:?};
    window.BurettePreviewDataScriptURL = {data_js:?};
    window.BuretteDataURL = {data_bin_js:?};
    window.BuretteSceneFilesURL = {scene_files_js:?};
    window.BuretteGeometryPreviewURL = {geometry_preview_js:?};
    window.BuretteAtomDragURL = {atom_drag_js:?};
    window.BuretteSceneMediaURL = {scene_media_js:?};
    window.BuretteSdfCollectionURL = {sdf_collection_js:?};
    window.BuretteMolstarURL = {molstar_js:?};
    window.BuretteRDKitJSURL = {rdkit_js:?};
    window.BuretteRDKitWasmURL = {rdkit_wasm:?};
    window.BuretteRDKitWasmDataURL = {rdkit_wasm_data:?};
  </script>
</head>
<body class="{background_class}">
  <div id="app"></div>
  <script src="{shell_js}"></script>
  <script src="{viewer_react_js}"></script>
  <script src="{native_menus_js}"></script>
  <div id="status" class="hidden">Loading {title}...</div>
  {renderer_scripts}
  <script src="{config_js}"></script>
  {data_script}
  <script src="{agent_js}"></script>
  <script src="{trajectory_smoothing_js}"></script>
  <script src="{preset_preview_controller_js}"></script>
  <script src="{superposition_panel_js}"></script>
  <script src="{color_picker_js}"></script>
  <script src="{sequence_panel_js}"></script>
  <script src="{molecule_preview_interactions_js}"></script>
  <script src="{renderer_view_state_js}"></script>
  <script src="{sanitizer_js}"></script>
  <script src="{viewer_js}"></script>
</body>
</html>"#
    )
}

fn mesoscale_viewer_html(
    file_path: &Path,
    runtime: &Path,
    assets: &Path,
    preferences: &ViewerPreferences,
    include_data_script: bool,
) -> String {
    let title = escape_html(
        file_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("mesoscale model"),
    );
    let background_class = if preferences.canvas_background == "transparent" {
        "burette-transparent-background"
    } else {
        "burette-opaque-background"
    };
    let bridge_js = asset_url(&runtime.join("viewer-bridge.js"));
    let config_js = asset_url(&runtime.join("preview-config.js"));
    let data_js = asset_url(&runtime.join("preview-data.js"));
    let data_url = asset_url(&runtime.join("preview-data.bin"));
    let mesoscale_css = asset_url(&assets.join("mesoscale.css"));
    let mesoscale_js = asset_url(&assets.join("mesoscale.js"));
    let data_script = if include_data_script {
        format!(r#"<script src="{data_js}"></script>"#)
    } else {
        String::new()
    };
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="{VIEWER_MOLSTAR_CSP}" />
  <title>Burette Mesoscale - {title}</title>
  <link rel="stylesheet" href="{mesoscale_css}" />
  <style>html,body,#app{{width:100%;height:100%;margin:0;overflow:hidden}}#status{{position:fixed;left:16px;bottom:16px;z-index:10000;padding:10px 12px;border-radius:8px;background:#17191f;color:#fff;font:13px -apple-system,BlinkMacSystemFont,sans-serif}}.hidden{{display:none}}</style>
  <script src="{bridge_js}"></script>
  <script>window.BuretteDataURL = {data_url:?};</script>
</head>
<body class="{background_class}">
  <div id="app"></div>
  <div id="status" class="hidden">Loading {title}...</div>
  <script src="{config_js}"></script>
  {data_script}
  <script src="{mesoscale_js}"></script>
</body>
</html>"#
    )
}

fn is_mesoscale_document(file_path: &Path, extension: &str, data: &[u8]) -> bool {
    if extension == "molj" {
        // Ordinary Mol* sessions and Mesoscale sessions share the same extension.
        return burette_core::molj::is_mesoscale_molj(data);
    }
    if extension == "molx" {
        return super::session_archive::molx_state(data)
            .is_none_or(|state| is_mesoscale_document(file_path, "molj", &state));
    }
    if extension == "mesozip" {
        return true;
    }
    let name = file_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if extension == "bcif" {
        return name.contains("cellpack")
            || name.contains("petworld")
            || name.contains("mesoscale");
    }
    if !matches!(extension, "cif" | "mmcif" | "mcif") {
        return false;
    }
    let header_len = data.len().min(256 * 1024);
    let header = String::from_utf8_lossy(&data[..header_len]).to_ascii_uppercase();
    header.contains("CELLPACK")
        || header.contains("_PDBX_MODEL.")
        || header.contains("_PDBX_MODEL ")
}

fn not_renderable_html(file_path: &Path, message: &str) -> String {
    let title = escape_html(
        file_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("structure"),
    );
    let message = escape_html(message);
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="{VIEWER_MINIMAL_CSP}" />
  <title>Burette - {title}</title>
  <style>
    html, body {{ margin: 0; width: 100%; height: 100%; background: #111317; color: #f2f2f2; }}
    body {{ box-sizing: border-box; padding: 28px; font: 14px/1.45 -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }}
    h1 {{ margin: 0 0 14px; font-size: 22px; line-height: 1.2; }}
    p {{ max-width: 760px; margin: 0; color: rgba(242,242,242,0.84); }}
  </style>
</head>
<body>
  <h1>Burette could not preview {title}</h1>
  <p>{message}</p>
</body>
</html>"#
    )
}

fn viewer_csp(renderer: &str) -> &'static str {
    match renderer {
        "molstar" => VIEWER_MOLSTAR_CSP,
        "xyzrender-external" => VIEWER_EXTERNAL_ARTIFACT_CSP,
        _ => VIEWER_MINIMAL_CSP,
    }
}

fn viewer_bridge_js() -> &'static str {
    r#"(() => {
  const postToParent = (body) => {
    if (window.BuretteConfig && window.BuretteConfig.documentId) {
      body.documentId = String(window.BuretteConfig.documentId);
    }
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ source: 'burette-viewer', body }, '*');
      } catch (_) {}
    }
  };
  const webkit = window.webkit || {};
  const messageHandlers = webkit.messageHandlers || {};
  if (!messageHandlers.burette) {
    messageHandlers.burette = { postMessage: postToParent };
  }
  webkit.messageHandlers = messageHandlers;
  window.webkit = webkit;
  window.__mqlPost = (type, message, payload) => postToParent({ type, message: message || '', ...(payload || {}) });
  window.__mqlAction = (name) => messageHandlers.burette.postMessage({ type: 'action', message: name });
  window.__mqlDebug = () => {};
  window.BuretteInlineMode = true;
  window.BuretteDebug = false;
  window.BurettePanelControlsVisible = false;
  window.BuretteCacheBuster = String(Date.now());
  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.source !== 'burette-native-host' || !data.body) return;
    const body = data.body;
    if (body.type === 'nativeData' && window.BuretteReceiveNativeData) {
      window.BuretteReceiveNativeData(body.payload || {});
    }
    if (body.type === 'nativeRuntimeFile' && window.BuretteReceiveNativeRuntimeFile) {
      window.BuretteReceiveNativeRuntimeFile(body.payload || {});
    }
  });
})();"#
}
