use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};
use std::env;
#[cfg(target_os = "macos")]
use std::ffi::CString;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::IpAddr;
#[cfg(target_os = "macos")]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
#[cfg(target_os = "macos")]
use std::sync::mpsc;
use std::thread::sleep;
use std::time::{Duration, Instant};
use tauri::{Manager, Runtime};
#[cfg(not(target_os = "macos"))]
use tauri_plugin_dialog::DialogExt;

use crate::commands::source_editing::{OpenedSourceRegistry, SourceRegistrationEpoch};
use crate::menu::OpenDocumentRegistry;
use crate::preview::formats::{
    format_for_extension, preview_plan_for_extension, structure_path_extension,
    supported_structure_extensions,
};
use crate::preview::grid_store::{GridParseOptions, GridRuntimeRegistry, GridRuntimeRelease};
use crate::preview::runtime::{
    companion_paths_for_open_path, document_identity_path,
    open_docking_document as open_docking_document_runtime, open_document_for_window,
    open_document_for_window_with_source_epoch, open_document_with_grid_options,
    DockingDocumentRequest, OpenDocumentsResult, ViewerDocument, ViewerPreferences,
    ViewerReloadOptions, XyzrenderControls,
};
use crate::preview::runtime_grid::create_grid_runtime_with_options;
use crate::preview::runtime_utils::SimplifiedCanonicalize;
use crate::preview::runtime_viewer::create_combined_sdf_pose_runtime;
use crate::preview::text_xyz::{decode_structure_text, xyz_data_from_text};
use crate::preview::xyzrender::{
    create_xyzrender_artifact, create_xyzrender_card_batch_artifacts, XyzrenderCardBatchRequest,
};
use burette_core::collection_merge::{
    collection_family, merge_collection_files, merge_collection_text,
    parse_delimited_collection_cells, parse_delimited_collection_header, read_bounded,
    with_generated_output, CollectionFamily, MergeSlot, MAX_MERGE_BYTES,
};

const XYZRENDER_SHEET_MAX_STRUCTURE_FILE_SIZE: u64 = 75 * 1024 * 1024;
const FETCHED_PDB_MAX_BYTES: usize = 75 * 1024 * 1024;
const KETCHER_IMPORT_MAX_STRUCTURE_FILE_SIZE: u64 = 10 * 1024 * 1024;
const PROJECT_STRUCTURE_SCAN_MAX_FILES: usize = 2_000;
const PROJECT_STRUCTURE_SCAN_MAX_DIRECTORIES: usize = 400;
const PROJECT_STRUCTURE_SCAN_MAX_ENTRIES: usize = 20_000;
const PROJECT_STRUCTURE_SCAN_MAX_ROOTS: usize = 16;
const PROJECT_STRUCTURE_SCAN_REQUEST_MAX_FILES: usize = 4_000;
const PROJECT_STRUCTURE_SCAN_REQUEST_MAX_DIRECTORIES: usize = 800;
const PROJECT_STRUCTURE_SCAN_REQUEST_MAX_ENTRIES: usize = 20_000;
const CONFORMER_PYTHON_STATUS_TIMEOUT: Duration = Duration::from_secs(10);
const PROJECT_TEXT_PREVIEW_EXTENSIONS: &[&str] = &[
    "", "md", "markdown", "mdx", "txt", "log", "out", "err", "sh", "bash", "zsh", "py", "rs", "js",
    "jsx", "mjs", "cjs", "ts", "tsx", "json", "yaml", "yml", "toml", "xml", "html", "htm", "css",
    "npy", "npz", "pkl",
];
const PROJECT_IMAGE_PREVIEW_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp"];

#[derive(Clone, Copy)]
struct ProjectStructureScanLimits {
    max_files: usize,
    max_directories: usize,
    max_entries: usize,
}

const PROJECT_STRUCTURE_SCAN_LIMITS: ProjectStructureScanLimits = ProjectStructureScanLimits {
    max_files: PROJECT_STRUCTURE_SCAN_MAX_FILES,
    max_directories: PROJECT_STRUCTURE_SCAN_MAX_DIRECTORIES,
    max_entries: PROJECT_STRUCTURE_SCAN_MAX_ENTRIES,
};

const PROJECT_STRUCTURE_SCAN_REQUEST_LIMITS: ProjectStructureScanLimits =
    ProjectStructureScanLimits {
        max_files: PROJECT_STRUCTURE_SCAN_REQUEST_MAX_FILES,
        max_directories: PROJECT_STRUCTURE_SCAN_REQUEST_MAX_DIRECTORIES,
        max_entries: PROJECT_STRUCTURE_SCAN_REQUEST_MAX_ENTRIES,
    };

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderSheetRenderRequest {
    path: String,
    preset: Option<String>,
    controls: Option<XyzrenderControls>,
    input_data_base64: Option<String>,
    input_extension: Option<String>,
    orientation_ref: Option<String>,
    cache_scope: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderSheetRenderResult {
    svg: String,
    preset: String,
    elapsed_ms: u128,
    log: String,
    cache_hit: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderSheetRenderBatchRequest {
    items: Vec<XyzrenderSheetRenderBatchItemRequest>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderSheetRenderBatchItemRequest {
    id: String,
    #[serde(flatten)]
    request: XyzrenderSheetRenderRequest,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderSheetRenderBatchResult {
    items: Vec<XyzrenderSheetRenderBatchItemResult>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct XyzrenderSheetRenderBatchItemResult {
    id: String,
    svg: Option<String>,
    preset: Option<String>,
    elapsed_ms: Option<u128>,
    log: String,
    cache_hit: bool,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MergedCollectionRequest {
    paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppendCollectionRequest {
    target_path: String,
    extension: String,
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateCollectionRequest {
    output_path: String,
    extension: String,
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceDelimitedCollectionCellRequest {
    path: String,
    row_number: usize,
    column: String,
    value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextStructureRequest {
    title: String,
    extension: String,
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FetchRemoteStructureRequest {
    url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FetchPdbStructureRequest {
    pdb_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FetchRemoteStructureResult {
    url: String,
    title: String,
    extension: String,
    text: String,
    byte_count: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FetchStructureResult {
    title: String,
    extension: String,
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConformerGenerationRequest {
    title: String,
    extension: String,
    text: String,
    engine: Option<String>,
    mode: Option<String>,
    candidate_count: Option<usize>,
    rmsd_cutoff: Option<f64>,
    source_3d: Option<ConformerGenerationSource>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConformerGenerationSource {
    title: String,
    extension: String,
    text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConformerGenerationResult {
    title: String,
    extension: String,
    text: String,
    method: String,
    conformer_count: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClassifiedOpenPaths {
    files: Vec<String>,
    directories: Vec<String>,
    errors: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectStructureFile {
    path: String,
    title: String,
    extension: String,
    renderer: String,
    byte_count: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectStructureRootScan {
    root: String,
    files: Vec<ProjectStructureFile>,
    truncated: bool,
    scanned_entries: usize,
    scanned_directories: usize,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DelimitedGridOpenRequest {
    path: String,
    smiles_column: String,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OpenDocumentsMode {
    Individual,
    CombinePoses,
    CombineGrid,
}

#[tauri::command]
pub(crate) async fn pick_open_targets<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            pick_open_targets_macos(&app)
        }

        #[cfg(not(target_os = "macos"))]
        {
            let files = app
                .dialog()
                .file()
                .set_title("Open Structures")
                .blocking_pick_files()
                .unwrap_or_default();
            Ok(files
                .into_iter()
                .filter_map(|path| path.into_path().ok())
                .map(|path| path.to_string_lossy().to_string())
                .collect())
        }
    })
    .await
    .map_err(|err| format!("Open dialog task failed: {err}"))?
}

#[tauri::command]
pub(crate) async fn classify_open_paths(paths: Vec<String>) -> Result<ClassifiedOpenPaths, String> {
    tauri::async_runtime::spawn_blocking(move || classify_open_paths_blocking(paths))
        .await
        .map_err(|error| format!("Path classification task failed: {error}"))
}

fn classify_open_paths_blocking(paths: Vec<String>) -> ClassifiedOpenPaths {
    let mut files = BTreeSet::new();
    let mut directories = BTreeSet::new();
    let mut errors = Vec::new();
    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            continue;
        }
        let input_path = PathBuf::from(trimmed);
        match input_path.canonicalize_simplified() {
            Ok(canonical) => match fs::metadata(&canonical) {
                Ok(metadata) if metadata.is_file() => {
                    files.insert(canonical.to_string_lossy().to_string());
                }
                Ok(metadata) if metadata.is_dir() => {
                    directories.insert(canonical.to_string_lossy().to_string());
                }
                Ok(_) => errors.push(format!(
                    "{} is neither a file nor a directory",
                    canonical.display()
                )),
                Err(error) => errors.push(format!("{}: {error}", canonical.display())),
            },
            Err(error) => errors.push(format!("{trimmed}: {error}")),
        }
    }
    ClassifiedOpenPaths {
        files: files.into_iter().collect(),
        directories: directories.into_iter().collect(),
        errors,
    }
}

#[tauri::command]
pub(crate) async fn open_documents<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    paths: Vec<String>,
    preferences: ViewerPreferences,
    reload_options: Option<ViewerReloadOptions>,
    mode: Option<OpenDocumentsMode>,
    defer_runtime: Option<bool>,
    open_state_revision: u64,
) -> Result<OpenDocumentsResult, String> {
    let window_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<OpenDocumentRegistry>();
        if matches!(
            mode,
            Some(OpenDocumentsMode::CombinePoses | OpenDocumentsMode::CombineGrid)
        ) {
            let mut documents = Vec::new();
            let (document_paths, mut errors) = expand_open_document_paths(paths);
            let claimed_paths = document_paths.clone();
            let result = match mode {
                Some(OpenDocumentsMode::CombinePoses) => open_with_provisional_read_claims(
                    &registry,
                    &window_label,
                    &claimed_paths,
                    open_state_revision,
                    || open_combined_pose_document(&app, document_paths, &preferences, &mut errors),
                ),
                Some(OpenDocumentsMode::CombineGrid) => open_with_provisional_read_claims(
                    &registry,
                    &window_label,
                    &claimed_paths,
                    open_state_revision,
                    || {
                        open_combined_grid_document(
                            &app,
                            &window_label,
                            document_paths,
                            &preferences,
                            &mut errors,
                        )
                    },
                ),
                _ => unreachable!("combined modes are handled above"),
            };
            match result {
                Ok(document) => documents.push(document),
                Err(error) => errors.push(error),
            }
            if documents.is_empty() && !errors.is_empty() {
                return Err(errors.join("; "));
            }
            return Ok(OpenDocumentsResult { documents, errors });
        }

        let mut documents = Vec::new();
        let (document_paths, mut errors) = expand_open_document_paths(paths);
        for path in document_paths {
            let opened_sources = app.state::<OpenedSourceRegistry>();
            let recovery_source = match crate::commands::popout_scene::recovery_source(&app, &path)
            {
                Ok(source) => source.map(|descriptor| descriptor.source_path),
                Err(error) => {
                    errors.push(error);
                    continue;
                }
            };
            let claimed_path = recovery_source.clone().unwrap_or_else(|| path.clone());
            let source_registration =
                claimed_path
                    .canonicalize_simplified()
                    .ok()
                    .map(|source_path| {
                        let document_id = crate::preview::runtime_utils::stable_id(&source_path);
                        (source_path, document_id)
                    });
            match open_with_provisional_claim(
                &registry,
                &window_label,
                &claimed_path,
                open_state_revision,
                Some(&opened_sources),
                |source_epoch| {
                    let result = (|| {
                        let source_guard = source_registration.as_ref().zip(source_epoch).map(
                            |((_, document_id), epoch)| SourceRegistrationEpoch {
                                document_id: document_id.clone(),
                                owner: window_label.clone(),
                                epoch,
                            },
                        );
                        // Desmond pointer files normalize to their CMS identity;
                        // let that existing bundle opener resolve them atomically.
                        let deferred = (defer_runtime.unwrap_or(false)
                            && recovery_source.is_none()
                            && structure_path_extension(&path) != "dtr")
                            .then(|| ViewerDocument::deferred_file(path.clone(), &preferences).ok())
                            .flatten();
                        let document = match deferred {
                            Some(document) => document,
                            None => open_document_for_window_with_source_epoch(
                                &app,
                                &window_label,
                                path,
                                &preferences,
                                reload_options.as_ref(),
                                source_guard.as_ref(),
                            )?,
                        };
                        if let (Some((source_path, document_id)), Some(epoch)) =
                            (&source_registration, source_epoch)
                        {
                            if !opened_sources.register_if_epoch(
                                document_id.clone(),
                                window_label.clone(),
                                source_path.clone(),
                                "structure",
                                epoch,
                            )? {
                                return Err("The document was closed while opening.".to_string());
                            }
                        }
                        Ok(document)
                    })();
                    if result.is_err() {
                        if let (Some((_, document_id)), Some(epoch)) =
                            (&source_registration, source_epoch)
                        {
                            let _ = opened_sources.discard_registration_epoch(
                                document_id,
                                &window_label,
                                epoch,
                            );
                        }
                    }
                    result
                },
            ) {
                Ok(document) => documents.push(document),
                Err(error) => errors.push(error),
            }
        }
        if documents.is_empty() && !errors.is_empty() {
            return Err(errors.join("; "));
        }
        Ok(OpenDocumentsResult { documents, errors })
    })
    .await
    .map_err(|error| format!("Document loading task failed: {error}"))?
}

fn open_with_provisional_claim(
    registry: &OpenDocumentRegistry,
    window_label: &str,
    path: &Path,
    baseline_revision: u64,
    opened_sources: Option<&OpenedSourceRegistry>,
    open: impl FnOnce(Option<u64>) -> Result<ViewerDocument, String>,
) -> Result<ViewerDocument, String> {
    let claim_id = registry.begin_provisional_open(window_label, path, baseline_revision)?;
    // Reserve the claim before its source incarnation so another cancellation
    // cannot remove the source between epoch lookup and claim publication.
    let source_registration_epoch = opened_sources
        .map(|sources| {
            sources.registration_epoch(
                &crate::preview::runtime_utils::stable_id(path),
                window_label,
            )
        })
        .transpose();
    let source_registration_epoch = match source_registration_epoch {
        Ok(epoch) => epoch,
        Err(error) => {
            if let Some(claim_id) = &claim_id {
                let _ = registry.abort_open_claim(window_label, claim_id);
            }
            return Err(error);
        }
    };
    if let (Some(claim_id), Some(epoch)) = (&claim_id, source_registration_epoch) {
        if let Err(error) = registry.bind_open_claim_source_epoch(window_label, claim_id, epoch) {
            let _ = registry.abort_open_claim(window_label, claim_id);
            if let Some(sources) = opened_sources {
                let _ = sources.discard_registration_epoch(
                    &crate::preview::runtime_utils::stable_id(path),
                    window_label,
                    epoch,
                );
            }
            return Err(error);
        }
    }
    finish_provisional_open(
        registry,
        window_label,
        claim_id,
        open(source_registration_epoch),
    )
}

fn finish_provisional_open(
    registry: &OpenDocumentRegistry,
    window_label: &str,
    claim_id: Option<String>,
    result: Result<ViewerDocument, String>,
) -> Result<ViewerDocument, String> {
    match result {
        Ok(mut document) => {
            if let Some(claim_id) = claim_id {
                if document.file_path().is_some() {
                    registry.bind_open_claim_runtime_path(
                        window_label,
                        &claim_id,
                        document.runtime_path(),
                    )?;
                    document.set_open_claim_id(claim_id);
                } else {
                    let _ = registry.abort_open_claim(window_label, &claim_id);
                }
            }
            Ok(document)
        }
        Err(error) => {
            if let Some(claim_id) = claim_id {
                let _ = registry.abort_open_claim(window_label, &claim_id);
            }
            Err(error)
        }
    }
}

fn open_with_provisional_read_claims<T>(
    registry: &OpenDocumentRegistry,
    window_label: &str,
    paths: &[PathBuf],
    baseline_revision: u64,
    read: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let mut claim_ids = Vec::new();
    for path in paths {
        match registry.begin_provisional_open(window_label, path, baseline_revision) {
            Ok(Some(claim_id)) => claim_ids.push(claim_id),
            Ok(None) => {}
            Err(error) => {
                for claim_id in claim_ids {
                    let _ = registry.abort_open_claim(window_label, &claim_id);
                }
                return Err(error);
            }
        }
    }

    let result = read();
    for claim_id in claim_ids {
        let _ = registry.abort_open_claim(window_label, &claim_id);
    }
    result
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum CollectionWriteTarget {
    ExistingOrNew,
    NewDocument,
}

fn write_collection_with_provisional_claim<T>(
    registry: &OpenDocumentRegistry,
    window_label: &str,
    output_path: &Path,
    baseline_revision: u64,
    target: CollectionWriteTarget,
    write: impl FnOnce() -> Result<T, String>,
) -> Result<(T, Option<String>), String> {
    let claim_id = registry.begin_provisional_open(window_label, output_path, baseline_revision)?;
    if target == CollectionWriteTarget::NewDocument && claim_id.is_none() {
        return Err("Close the destination document before replacing it.".into());
    }
    match registry.with_claimed_write_permit(
        window_label,
        output_path,
        Some(output_path),
        claim_id.as_deref(),
        write,
    ) {
        Ok(result) => Ok((result, claim_id)),
        Err(error) => {
            if let Some(claim_id) = claim_id {
                let _ = registry.abort_open_claim(window_label, &claim_id);
            }
            Err(error)
        }
    }
}

#[cfg(test)]
pub(crate) fn open_documents_for_window_label<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    paths: Vec<String>,
    preferences: ViewerPreferences,
    reload_options: Option<ViewerReloadOptions>,
    mode: Option<OpenDocumentsMode>,
) -> Result<OpenDocumentsResult, String> {
    let mut documents = Vec::new();
    let (document_paths, mut errors) = expand_open_document_paths(paths);
    if mode == Some(OpenDocumentsMode::CombinePoses) {
        match open_combined_pose_document(app, document_paths, &preferences, &mut errors) {
            Ok(document) => documents.push(document),
            Err(error) => errors.push(error),
        }
        if documents.is_empty() && !errors.is_empty() {
            return Err(errors.join("; "));
        }
        return Ok(OpenDocumentsResult { documents, errors });
    }
    if mode == Some(OpenDocumentsMode::CombineGrid) {
        match open_combined_grid_document(
            app,
            window_label,
            document_paths,
            &preferences,
            &mut errors,
        ) {
            Ok(document) => documents.push(document),
            Err(error) => errors.push(error),
        }
        if documents.is_empty() && !errors.is_empty() {
            return Err(errors.join("; "));
        }
        return Ok(OpenDocumentsResult { documents, errors });
    }
    for path in document_paths {
        let opened_sources = app.state::<OpenedSourceRegistry>();
        let source_registration = path
            .canonicalize_simplified()
            .ok()
            .map(|source_path| -> Result<_, String> {
                let document_id = crate::preview::runtime_utils::stable_id(&source_path);
                let epoch = opened_sources.registration_epoch(&document_id, window_label)?;
                Ok((source_path, document_id, epoch))
            })
            .transpose()?;
        let source_guard =
            source_registration
                .as_ref()
                .map(|(_, document_id, epoch)| SourceRegistrationEpoch {
                    document_id: document_id.clone(),
                    owner: window_label.to_string(),
                    epoch: *epoch,
                });
        match open_document_for_window_with_source_epoch(
            app,
            window_label,
            path,
            &preferences,
            reload_options.as_ref(),
            source_guard.as_ref(),
        ) {
            Ok(document) => {
                if let Some((source_path, document_id, epoch)) = source_registration {
                    if !opened_sources.register_if_epoch(
                        document_id,
                        window_label.to_string(),
                        source_path,
                        "structure",
                        epoch,
                    )? {
                        errors.push("The document was closed while opening.".to_string());
                        continue;
                    }
                }
                documents.push(document)
            }
            Err(error) => errors.push(error),
        }
    }
    if documents.is_empty() && !errors.is_empty() {
        return Err(errors.join("; "));
    }
    Ok(OpenDocumentsResult { documents, errors })
}

fn open_combined_pose_document<R: Runtime>(
    app: &tauri::AppHandle<R>,
    document_paths: Vec<PathBuf>,
    preferences: &ViewerPreferences,
    errors: &mut Vec<String>,
) -> Result<ViewerDocument, String> {
    let sdf_paths = sdf_paths_from_documents(&document_paths);
    if sdf_paths.is_empty() {
        return Err("No SDF docking poses found to combine".to_string());
    }
    push_skipped_sdf_warning(
        document_paths.len(),
        sdf_paths.len(),
        "combining poses",
        errors,
    );

    let label_path = common_sdf_label_path(&sdf_paths);
    let combined = combined_sdf_data(&sdf_paths)?;
    let title = combined_sdf_title(&label_path, "docking poses", "Combined docking poses");
    let runtime =
        create_combined_sdf_pose_runtime(app, &label_path, &title, &combined.data, preferences)?;
    let path = format!("{}#combined-sdf-poses", label_path.to_string_lossy());
    Ok(ViewerDocument::virtual_structure(
        path,
        title,
        "sdf".to_string(),
        runtime.renderer,
        runtime.path.to_string_lossy().to_string(),
        combined.byte_count,
    ))
}

fn open_combined_grid_document<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    document_paths: Vec<PathBuf>,
    preferences: &ViewerPreferences,
    errors: &mut Vec<String>,
) -> Result<ViewerDocument, String> {
    let sdf_paths = sdf_paths_from_documents(&document_paths);
    if sdf_paths.is_empty() {
        return Err("No SDF files found to combine as a grid".to_string());
    }
    push_skipped_sdf_warning(
        document_paths.len(),
        sdf_paths.len(),
        "building grid",
        errors,
    );

    let label_path = common_sdf_label_path(&sdf_paths);
    let combined = combined_sdf_data(&sdf_paths)?;
    // Each derived collection owns its runtime. Recombining the same sources
    // must not replace an already-open (possibly edited) collection before the
    // frontend accepts this result.
    let path = format!(
        "{}#combined-sdf-grid:{}",
        label_path.to_string_lossy(),
        uuid::Uuid::new_v4()
    );
    let title = combined_sdf_title(&label_path, "SDF grid", "Combined SDF grid");
    let document_id = crate::preview::runtime_utils::stable_id(Path::new(&path));
    let runtime_document_id = crate::windows::runtime_document_id(window_label, &document_id);
    let runtime_path = create_grid_runtime_with_options(
        app,
        &document_id,
        &runtime_document_id,
        &label_path,
        "sdf",
        Some(&combined.data),
        combined.data.len() as u64,
        preferences,
        &GridParseOptions {
            include_single_sdf: true,
            ..GridParseOptions::default()
        },
        None,
    )?
    .ok_or_else(|| "No SDF records found to combine as a grid".to_string())?;
    Ok(ViewerDocument::virtual_structure(
        path,
        title,
        "sdf".to_string(),
        "grid2d".to_string(),
        runtime_path.to_string_lossy().to_string(),
        combined.byte_count,
    ))
}

fn push_skipped_sdf_warning(
    total: usize,
    sdf_count: usize,
    action: &str,
    errors: &mut Vec<String>,
) {
    let skipped = total.saturating_sub(sdf_count);
    if skipped > 0 {
        errors.push(format!(
            "Skipped {skipped} non-SDF structure file(s) while {action}"
        ));
    }
}

fn sdf_paths_from_documents(document_paths: &[PathBuf]) -> Vec<PathBuf> {
    document_paths
        .iter()
        .filter(|path| is_sdf_path(path))
        .cloned()
        .collect()
}

fn is_sdf_path(path: &Path) -> bool {
    matches!(structure_path_extension(path).as_str(), "sd" | "sdf")
}

struct CombinedSdfData {
    data: Vec<u8>,
    byte_count: u64,
}

fn combined_sdf_data(sdf_paths: &[PathBuf]) -> Result<CombinedSdfData, String> {
    let mut data = Vec::new();
    let mut byte_count = 0_u64;
    for path in sdf_paths {
        let bytes =
            read_sdf_file_with_limit(path, crate::preview::runtime::MAX_STRUCTURE_FILE_SIZE)?;
        if bytes.iter().all(|byte| byte.is_ascii_whitespace()) {
            continue;
        }
        byte_count = byte_count.saturating_add(bytes.len() as u64);
        if !data.is_empty() && !data.ends_with(b"\n") {
            data.push(b'\n');
        }
        data.extend_from_slice(bytes.trim_ascii_end());
        if !data.ends_with(b"$$$$") {
            data.extend_from_slice(b"\n$$$$");
        }
        data.push(b'\n');
    }
    if data.is_empty() {
        return Err("No SDF docking poses found to combine".to_string());
    }
    Ok(CombinedSdfData { data, byte_count })
}

fn read_sdf_file_with_limit(path: &Path, maximum_bytes: u64) -> Result<Vec<u8>, String> {
    let mut input = fs::File::open(path).map_err(|err| format!("{}: {err}", path.display()))?;
    let mut bytes = Vec::new();
    Read::by_ref(&mut input)
        .take(maximum_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|err| format!("{}: {err}", path.display()))?;
    if bytes.len() as u64 > maximum_bytes {
        return Err(format!(
            "{} is larger than the 75 MB preview limit",
            path.display()
        ));
    }
    Ok(bytes)
}

fn common_sdf_label_path(sdf_paths: &[PathBuf]) -> PathBuf {
    common_parent(sdf_paths).unwrap_or_else(|| {
        sdf_paths
            .first()
            .and_then(|path| path.parent())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("Combined SDF"))
    })
}

fn common_parent(paths: &[PathBuf]) -> Option<PathBuf> {
    let mut components = paths.first()?.parent()?.components().collect::<Vec<_>>();
    for path in paths.iter().skip(1) {
        let parent_components = path.parent()?.components().collect::<Vec<_>>();
        let shared = components
            .iter()
            .zip(parent_components.iter())
            .take_while(|(left, right)| left == right)
            .count();
        components.truncate(shared);
    }
    if components.is_empty() {
        return None;
    }
    Some(components.iter().collect())
}

fn combined_sdf_title(label_path: &Path, suffix: &str, fallback: &str) -> String {
    label_path
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .map(|value| format!("{value} {suffix}"))
        .unwrap_or_else(|| fallback.to_string())
}

fn expand_open_document_paths(paths: Vec<String>) -> (Vec<PathBuf>, Vec<String>) {
    let mut expanded_paths = Vec::new();
    let mut seen_paths = HashSet::new();
    let mut errors = Vec::new();

    for path in paths {
        match expand_open_targets(PathBuf::from(&path)) {
            Ok(expanded) if expanded.is_empty() => {
                errors.push(format!("{path} does not contain supported structure files"));
            }
            Ok(expanded) => {
                for expanded_path in expanded {
                    let expanded_path = document_identity_path(&expanded_path);
                    if seen_paths.insert(expanded_path.clone()) {
                        expanded_paths.push(expanded_path);
                    }
                }
            }
            Err(error) => errors.push(error),
        }
    }

    (expanded_paths, errors)
}

#[tauri::command]
pub(crate) async fn list_project_structure_files(
    paths: Vec<String>,
    max_entries: Option<usize>,
) -> Result<Vec<ProjectStructureRootScan>, String> {
    let request_limits = ProjectStructureScanLimits {
        max_entries: max_entries
            .unwrap_or(PROJECT_STRUCTURE_SCAN_REQUEST_MAX_ENTRIES)
            .clamp(1, PROJECT_STRUCTURE_SCAN_REQUEST_MAX_ENTRIES),
        ..PROJECT_STRUCTURE_SCAN_REQUEST_LIMITS
    };
    tauri::async_runtime::spawn_blocking(move || {
        list_project_structure_files_blocking_with_limits(
            paths,
            PROJECT_STRUCTURE_SCAN_LIMITS,
            request_limits,
            PROJECT_STRUCTURE_SCAN_MAX_ROOTS,
        )
    })
    .await
    .map_err(|error| format!("Project file scan task failed: {error}"))?
}

#[cfg(test)]
fn list_project_structure_files_blocking(
    paths: Vec<String>,
) -> Result<Vec<ProjectStructureRootScan>, String> {
    list_project_structure_files_blocking_with_limits(
        paths,
        PROJECT_STRUCTURE_SCAN_LIMITS,
        PROJECT_STRUCTURE_SCAN_REQUEST_LIMITS,
        PROJECT_STRUCTURE_SCAN_MAX_ROOTS,
    )
}

fn list_project_structure_files_blocking_with_limits(
    paths: Vec<String>,
    per_root_limits: ProjectStructureScanLimits,
    request_limits: ProjectStructureScanLimits,
    max_roots: usize,
) -> Result<Vec<ProjectStructureRootScan>, String> {
    if paths.len() > max_roots {
        return Err(format!(
            "Project file scan accepts at most {max_roots} roots per request"
        ));
    }
    let mut remaining = request_limits;
    let mut scans = Vec::with_capacity(paths.len());
    for root in paths {
        let root = root.trim().to_string();
        if root.is_empty() {
            continue;
        }
        if remaining.max_files == 0 || remaining.max_directories == 0 || remaining.max_entries == 0
        {
            scans.push(ProjectStructureRootScan {
                root,
                files: Vec::new(),
                truncated: true,
                scanned_entries: 0,
                scanned_directories: 0,
                error: Some(
                    "The shared project scan budget was exhausted before this root".to_string(),
                ),
            });
            continue;
        }
        let limits = ProjectStructureScanLimits {
            max_files: per_root_limits.max_files.min(remaining.max_files),
            max_directories: per_root_limits
                .max_directories
                .min(remaining.max_directories),
            max_entries: per_root_limits.max_entries.min(remaining.max_entries),
        };
        let outcome =
            match expand_project_structure_targets_with_metadata(PathBuf::from(&root), limits) {
                Ok(outcome) => outcome,
                Err(error) => {
                    scans.push(ProjectStructureRootScan {
                        root,
                        files: Vec::new(),
                        truncated: false,
                        scanned_entries: 0,
                        scanned_directories: 0,
                        error: Some(error),
                    });
                    continue;
                }
            };
        remaining.max_files = remaining.max_files.saturating_sub(outcome.paths.len());
        remaining.max_directories = remaining
            .max_directories
            .saturating_sub(outcome.scanned_directories);
        remaining.max_entries = remaining
            .max_entries
            .saturating_sub(outcome.scanned_entries);

        let mut files = Vec::with_capacity(outcome.paths.len());
        let mut errors = Vec::new();
        for path in outcome.paths {
            match project_structure_file(path) {
                Ok(Some(file)) => files.push(file),
                Ok(None) => {}
                Err(error) => errors.push(error),
            }
        }
        scans.push(ProjectStructureRootScan {
            root,
            files,
            truncated: outcome.truncated,
            scanned_entries: outcome.scanned_entries,
            scanned_directories: outcome.scanned_directories,
            error: (!errors.is_empty()).then(|| errors.join("; ")),
        });
    }
    Ok(scans)
}

fn project_structure_file(path: PathBuf) -> Result<Option<ProjectStructureFile>, String> {
    let metadata = match fs::metadata(&path) {
        Ok(metadata) if metadata.is_file() => metadata,
        Ok(_) => return Err(format!("{} is not a file", path.display())),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    let extension = structure_path_extension(&path);
    let renderer = if PROJECT_IMAGE_PREVIEW_EXTENSIONS.contains(&extension.as_str()) {
        "image".to_string()
    } else if PROJECT_TEXT_PREVIEW_EXTENSIONS.contains(&extension.as_str()) {
        "text".to_string()
    } else {
        preview_plan_for_extension(&extension, "auto")
            .map_err(|error| format!("{}: {error}", path.display()))?
            .renderer
    };
    Ok(Some(ProjectStructureFile {
        path: path.to_string_lossy().to_string(),
        title: path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("structure")
            .to_string(),
        extension,
        renderer,
        byte_count: metadata.len(),
    }))
}

#[cfg(test)]
fn expand_project_structure_targets(
    path: PathBuf,
    limits: ProjectStructureScanLimits,
) -> Result<Vec<PathBuf>, String> {
    expand_project_structure_targets_with_metadata(path, limits).map(|outcome| outcome.paths)
}

struct ProjectStructureScanOutcome {
    paths: Vec<PathBuf>,
    truncated: bool,
    scanned_entries: usize,
    scanned_directories: usize,
}

fn expand_project_structure_targets_with_metadata(
    path: PathBuf,
    limits: ProjectStructureScanLimits,
) -> Result<ProjectStructureScanOutcome, String> {
    let canonical = path
        .canonicalize_simplified()
        .map_err(|err| format!("{}: {err}", path.display()))?;
    let metadata =
        fs::metadata(&canonical).map_err(|err| format!("{}: {err}", canonical.display()))?;
    if metadata.is_file() {
        let mut paths = expand_open_targets(canonical)?;
        let truncated = paths.len() > limits.max_files;
        paths.truncate(limits.max_files);
        return Ok(ProjectStructureScanOutcome {
            scanned_entries: paths.len(),
            scanned_directories: 0,
            paths,
            truncated,
        });
    }
    if !metadata.is_dir() {
        return Err(format!(
            "{} is neither a file nor a directory",
            canonical.display()
        ));
    }

    let supported_extensions = supported_open_target_extensions()?;
    let mut scan = ProjectStructureScan::new(limits);
    scan.collect(&canonical, &supported_extensions)?;
    Ok(scan.into_outcome())
}

#[tauri::command]
pub(crate) async fn open_delimited_grid_document<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    request: DelimitedGridOpenRequest,
    preferences: ViewerPreferences,
    open_state_revision: u64,
) -> Result<ViewerDocument, String> {
    let window_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<OpenDocumentRegistry>();
        let path = PathBuf::from(request.path);
        let claimed_path = path.clone();
        open_with_provisional_claim(
            &registry,
            &window_label,
            &claimed_path,
            open_state_revision,
            None,
            |_| {
                open_document_with_grid_options(
                    &app,
                    &window_label,
                    path,
                    &preferences,
                    None,
                    &GridParseOptions {
                        smiles_column: Some(request.smiles_column),
                        ..GridParseOptions::default()
                    },
                )
            },
        )
    })
    .await
    .map_err(|err| format!("Delimited grid loading task failed: {err}"))?
}

#[tauri::command]
pub(crate) async fn read_structure_text(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let input_path = PathBuf::from(&path);
        let extension = structure_path_extension(&input_path);
        let supported = supported_structure_extensions()?;
        if !supported.contains(&extension) {
            return Err(format!("Unsupported structure extension: {extension}"));
        }
        let metadata =
            fs::metadata(&input_path).map_err(|err| format!("{}: {err}", input_path.display()))?;
        if !metadata.is_file() {
            return Err(format!("{} is not a file", input_path.display()));
        }
        if metadata.len() > KETCHER_IMPORT_MAX_STRUCTURE_FILE_SIZE {
            return Err(format!(
                "{} is too large for the molecular editor",
                input_path.display()
            ));
        }
        fs::read_to_string(&input_path).map_err(|err| format!("{}: {err}", input_path.display()))
    })
    .await
    .map_err(|err| format!("Reading structure text task failed: {err}"))?
}

#[tauri::command]
pub(crate) async fn fetch_pdb_structure(
    request: FetchPdbStructureRequest,
) -> Result<FetchStructureResult, String> {
    let pdb_id = normalize_pdb_id(&request.pdb_id)?;
    tauri::async_runtime::spawn_blocking(move || fetch_pdb_structure_blocking(&pdb_id))
        .await
        .map_err(|error| format!("PDB fetch task failed: {error}"))?
}

fn normalize_pdb_id(input: &str) -> Result<String, String> {
    let pdb_id = input.trim().to_ascii_uppercase();
    let mut chars = pdb_id.chars();
    let valid = pdb_id.len() == 4
        && matches!(chars.next(), Some('1'..='9'))
        && chars.all(|character| character.is_ascii_alphanumeric());
    if !valid {
        return Err("PDB ID must be four characters and start with 1-9".to_string());
    }
    Ok(pdb_id)
}

fn fetch_pdb_structure_blocking(pdb_id: &str) -> Result<FetchStructureResult, String> {
    let url = format!("https://files.rcsb.org/download/{pdb_id}.pdb");
    let max_filesize = FETCHED_PDB_MAX_BYTES.to_string();
    let mut command = crate::preview::runtime_utils::background_command(
        crate::preview::runtime_utils::curl_program(),
    );
    command.args([
        "--fail",
        "--location",
        "--silent",
        "--show-error",
        "--max-time",
        "120",
        "--max-filesize",
        &max_filesize,
        "--user-agent",
        "Burette/1.0",
        &url,
    ]);
    let output = burette_core::bounded_process::run(
        &mut command,
        &[],
        burette_core::bounded_process::Limits {
            stdout_bytes: FETCHED_PDB_MAX_BYTES,
            stderr_bytes: 64 * 1024,
            deadline: Instant::now() + Duration::from_secs(120),
        },
    )
    .map_err(|error| format!("Failed to download {url}: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!(
                "Failed to download {url}: curl exited with {}",
                output.status
            )
        } else {
            format!("Failed to download {url}: {stderr}")
        });
    }
    if output.stdout.is_empty() {
        return Err(format!("RCSB PDB returned an empty structure for {pdb_id}"));
    }
    if output.stdout.len() > FETCHED_PDB_MAX_BYTES {
        return Err(format!(
            "{pdb_id}.pdb is larger than the 75 MB preview limit"
        ));
    }
    let text = String::from_utf8(output.stdout)
        .map_err(|error| format!("{pdb_id}.pdb is not valid UTF-8: {error}"))?;
    Ok(FetchStructureResult {
        title: format!("{pdb_id}.pdb"),
        extension: "pdb".to_string(),
        text,
    })
}

#[tauri::command]
pub(crate) async fn generate_3d_conformer(
    request: ConformerGenerationRequest,
) -> Result<ConformerGenerationResult, String> {
    tauri::async_runtime::spawn_blocking(move || generate_3d_conformer_impl(request))
        .await
        .map_err(|error| format!("conformer task failed: {error}"))?
}

fn generate_3d_conformer_impl(
    request: ConformerGenerationRequest,
) -> Result<ConformerGenerationResult, String> {
    let extension = request
        .extension
        .trim()
        .trim_start_matches('.')
        .to_lowercase();
    if !matches!(extension.as_str(), "sdf" | "sd" | "mol" | "smi" | "smiles") {
        return Err(
            "3D conformer generation currently supports MOL, SDF, and SMILES input.".to_string(),
        );
    }
    let engine = request
        .engine
        .as_deref()
        .unwrap_or("rdkit")
        .trim()
        .to_lowercase();
    // Older clients may still request the retired Datamol engine. Both names
    // use RDKit; Metal generation is routed through the native compute service.
    if !matches!(engine.as_str(), "datamol" | "rdkit") {
        return Err(
            "This legacy conformer endpoint supports RDKit only; use native compute for Metal."
                .to_string(),
        );
    }
    let mode = if request.mode.as_deref().unwrap_or("single").trim() == "ensemble" {
        "ensemble"
    } else {
        "single"
    };
    let candidate_count = request.candidate_count.unwrap_or(128).clamp(1, 512);
    let rmsd_cutoff = request.rmsd_cutoff.unwrap_or(0.75);
    let rmsd_cutoff = if rmsd_cutoff.is_finite() {
        rmsd_cutoff.clamp(0.0, 5.0)
    } else {
        0.75
    };
    if request.text.trim().is_empty() {
        return Err("Draw a molecule first".to_string());
    }
    if request.text.len() as u64 > KETCHER_IMPORT_MAX_STRUCTURE_FILE_SIZE {
        return Err("Structure text is too large".to_string());
    }
    if request.text.contains("$RXN") {
        return Err(
            "3D conformer generation supports single small molecules, not reactions.".to_string(),
        );
    }
    if let Some(source_3d) = &request.source_3d {
        if !matches!(
            source_3d
                .extension
                .trim()
                .trim_start_matches('.')
                .to_lowercase()
                .as_str(),
            "sdf" | "sd" | "mol"
        ) {
            return Err("3D pose preservation currently supports MOL and SDF sources.".to_string());
        }
        if source_3d.text.len() as u64 > KETCHER_IMPORT_MAX_STRUCTURE_FILE_SIZE {
            return Err("Source 3D structure text is too large".to_string());
        }
    }

    let script = rdkit_conformer_python_script();
    let input_payload = serde_json::json!({
        "text": request.text,
        "extension": extension,
        "engine": "rdkit",
        "mode": mode,
        "candidateCount": candidate_count,
        "rmsdCutoff": rmsd_cutoff,
        "source3d": request.source_3d,
    })
    .to_string();
    let mut candidate_errors = Vec::new();
    for python in conformer_python_candidates() {
        let mut command = crate::preview::runtime_utils::background_command(&python.command);
        command
            .args(&python.args)
            .envs(python.envs.iter().map(|(key, value)| (key, value)))
            .arg("-c")
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let output = match super::conformer_process::run(
            &mut command,
            input_payload.as_bytes(),
            Duration::from_secs(180),
        ) {
            Ok(output) => output,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                candidate_errors.push(format!("{}: {error}", python.label));
                continue;
            }
            Err(error) => return Err(format!("{}: {error}", python.label)),
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            candidate_errors.push(if stderr.is_empty() {
                format!(
                    "{}: conformer generator exited with {}",
                    python.label, output.status
                )
            } else {
                format!("{}: {stderr}", python.label)
            });
            continue;
        }
        let generated: ConformerPythonResult =
            serde_json::from_slice(&output.stdout).map_err(|error| {
                format!(
                    "{}: invalid conformer generator output: {error}",
                    python.label
                )
            })?;
        if generated.text.trim().is_empty() {
            return Err("3D conformer generator returned an empty structure.".to_string());
        }
        return Ok(ConformerGenerationResult {
            title: if mode == "ensemble" {
                generated_conformer_set_title(&request.title)
            } else {
                generated_conformer_title(&request.title)
            },
            extension: "sdf".to_string(),
            text: generated.text,
            method: generated.method,
            conformer_count: generated.conformer_count,
        });
    }

    Err(if candidate_errors.is_empty() {
        "RDKit Python is required for 3D conformer generation. Set BURETTE_RDKIT_PYTHON to a Python executable with rdkit installed.".to_string()
    } else {
        format!(
            "RDKit conformer generation failed: {}",
            format_conformer_candidate_errors(&candidate_errors)
        )
    })
}

fn format_conformer_candidate_errors(errors: &[String]) -> String {
    errors
        .iter()
        .take(6)
        .map(|error| {
            const LIMIT: usize = 500;
            if error.chars().count() <= LIMIT {
                error.clone()
            } else {
                format!("{}…", error.chars().take(LIMIT).collect::<String>())
            }
        })
        .collect::<Vec<_>>()
        .join("; ")
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConformerPythonResult {
    text: String,
    method: String,
    conformer_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PythonCommand {
    label: String,
    command: String,
    args: Vec<String>,
    envs: Vec<(String, String)>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConformerPythonRuntimeStatus {
    available: bool,
    engine: &'static str,
    package_name: &'static str,
    python_label: Option<String>,
    executable_path: Option<String>,
    command: Option<Vec<String>>,
    version: Option<String>,
    message: String,
    install_hint: Option<String>,
    last_error: Option<String>,
}

pub(crate) fn conformer_python_runtime_status() -> ConformerPythonRuntimeStatus {
    let mut last_error = None;
    for python in conformer_python_status_candidates() {
        match conformer_python_status_probe(
            &python,
            "import rdkit\nprint(getattr(rdkit, '__version__', 'unknown'))",
        ) {
            Ok(version) => {
                return ConformerPythonRuntimeStatus {
                    available: true,
                    engine: "rdkit",
                    package_name: "rdkit",
                    python_label: Some(python.label.clone()),
                    executable_path: Some(python.command.clone()),
                    command: Some(python.argv()),
                    version,
                    message: "RDKit conformer Python is available".to_string(),
                    install_hint: None,
                    last_error: None,
                };
            }
            Err(error) => last_error = Some(error),
        }
    }
    ConformerPythonRuntimeStatus {
        available: false,
        engine: "rdkit",
        package_name: "rdkit",
        python_label: None,
        executable_path: None,
        command: None,
        version: None,
        message: match &last_error {
            Some(error) => format!("RDKit conformer Python was not found: {error}"),
            None => "RDKit conformer Python was not found".to_string(),
        },
        install_hint: Some("Set BURETTE_RDKIT_PYTHON to a Python executable with rdkit installed, or install rdkit into python3.".to_string()),
        last_error,
    }
}

fn conformer_python_candidates() -> Vec<PythonCommand> {
    let mut candidates = Vec::new();
    if let Some(python) = super::app_preferences::python_override() {
        let python = python.to_string_lossy().to_string();
        candidates.push(PythonCommand {
            label: python.clone(),
            command: python,
            args: Vec::new(),
            envs: Vec::new(),
        });
    }
    if let Ok(value) = env::var("BURETTE_RDKIT_PYTHON") {
        let value = value.trim();
        if !value.is_empty() {
            candidates.push(PythonCommand {
                label: value.to_string(),
                command: value.to_string(),
                args: Vec::new(),
                envs: Vec::new(),
            });
        }
    }
    if let Ok(executable) = env::current_exe() {
        candidates.extend(bundled_conformer_python_candidates_from_executable(
            &executable,
        ));
    }
    if let Some(uvx) = resolve_executable(
        "uvx",
        &[
            crate::preview::runtime_utils::home_dir().map(|home| {
                home.join(".local/bin")
                    .join(crate::preview::runtime_utils::executable_name("uvx"))
            }),
            Some(PathBuf::from("/opt/homebrew/bin/uvx")),
            Some(PathBuf::from("/usr/local/bin/uvx")),
        ],
    ) {
        candidates.push(PythonCommand {
            label: format!("{} --from rdkit python", uvx.display()),
            command: uvx.to_string_lossy().to_string(),
            args: vec![
                "--from".to_string(),
                "rdkit".to_string(),
                "python".to_string(),
            ],
            envs: Vec::new(),
        });
    }
    candidates.push(PythonCommand {
        label: "python3".to_string(),
        command: "python3".to_string(),
        args: Vec::new(),
        envs: Vec::new(),
    });
    candidates.push(PythonCommand {
        label: "python".to_string(),
        command: "python".to_string(),
        args: Vec::new(),
        envs: Vec::new(),
    });
    let mut seen = HashSet::new();
    candidates.retain(|candidate| {
        let key = format!(
            "{}\0{}\0{}",
            candidate.command,
            candidate.args.join("\0"),
            candidate
                .envs
                .iter()
                .map(|(key, value)| format!("{key}={value}"))
                .collect::<Vec<_>>()
                .join("\0")
        );
        seen.insert(key)
    });
    candidates
}

fn bundled_conformer_python_candidates_from_executable(executable: &Path) -> Vec<PythonCommand> {
    let mut candidates = Vec::new();
    for resources in crate::preview::runtime_utils::bundled_resource_dirs(executable) {
        let python =
            crate::preview::runtime_utils::standalone_python(&resources.join("xyzrender-python"));
        if !python.is_file() || !is_executable(&python) {
            continue;
        }
        let runtime_lib = resources.join("xyzrender-runtime").join("lib");
        let Some(site_packages) = find_bundled_site_packages(&runtime_lib) else {
            continue;
        };
        candidates.push(PythonCommand {
            label: format!("bundled conformer Python ({})", python.display()),
            command: python.to_string_lossy().to_string(),
            args: Vec::new(),
            envs: vec![
                (
                    "PYTHONPATH".to_string(),
                    site_packages.to_string_lossy().to_string(),
                ),
                ("PYTHONNOUSERSITE".to_string(), "1".to_string()),
                ("PYTHONDONTWRITEBYTECODE".to_string(), "1".to_string()),
            ],
        });
    }
    candidates
}

fn find_bundled_site_packages(runtime_lib: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(runtime_lib).ok()?;
    for entry in entries.flatten() {
        let candidate = entry.path().join("site-packages");
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

impl PythonCommand {
    fn argv(&self) -> Vec<String> {
        let mut argv = Vec::with_capacity(self.args.len() + 1);
        argv.push(self.command.clone());
        argv.extend(self.args.clone());
        argv
    }
}

fn conformer_python_status_candidates() -> Vec<PythonCommand> {
    conformer_python_candidates()
        .into_iter()
        .filter(|candidate| !is_uvx_from_python_candidate(candidate))
        .collect()
}

fn is_uvx_from_python_candidate(candidate: &PythonCommand) -> bool {
    candidate.args.first().map(String::as_str) == Some("--from")
        && candidate.args.last().map(String::as_str) == Some("python")
}

fn conformer_python_status_probe(
    python: &PythonCommand,
    script: &str,
) -> Result<Option<String>, String> {
    let mut child = crate::preview::runtime_utils::background_command(&python.command)
        .args(&python.args)
        .envs(python.envs.iter().map(|(key, value)| (key, value)))
        .arg("-c")
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("{}: {error}", python.label))?;
    let deadline = Instant::now() + CONFORMER_PYTHON_STATUS_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut stdout = String::new();
                let mut stderr = String::new();
                if let Some(mut pipe) = child.stdout.take() {
                    let _ = pipe.read_to_string(&mut stdout);
                }
                if let Some(mut pipe) = child.stderr.take() {
                    let _ = pipe.read_to_string(&mut stderr);
                }
                if status.success() {
                    return Ok(stdout
                        .lines()
                        .map(str::trim)
                        .find(|line| !line.is_empty())
                        .map(str::to_string));
                }
                let error = stderr
                    .lines()
                    .map(str::trim)
                    .find(|line| !line.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| status.to_string());
                return Err(format!("{}: {error}", python.label));
            }
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{}: status probe timed out", python.label));
            }
            Ok(None) => sleep(Duration::from_millis(50)),
            Err(error) => return Err(format!("{}: {error}", python.label)),
        }
    }
}

fn resolve_executable(name: &str, preferred_paths: &[Option<PathBuf>]) -> Option<PathBuf> {
    for path in preferred_paths.iter().flatten() {
        if path.exists() {
            return Some(path.clone());
        }
    }
    if let Some(paths) = env::var_os("PATH") {
        for row in env::split_paths(&paths) {
            let candidate = row.join(crate::preview::runtime_utils::executable_name(name));
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

fn generated_conformer_title(title: &str) -> String {
    let file_name = safe_text_structure_file_name(title, "sdf");
    let stem = Path::new(&file_name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("molecule");
    format!("{stem}-3d.sdf")
}

fn generated_conformer_set_title(title: &str) -> String {
    let file_name = safe_text_structure_file_name(title, "sdf");
    let stem = Path::new(&file_name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("molecule");
    format!("{stem}-3d-conformers.sdf")
}

fn rdkit_conformer_python_script() -> &'static str {
    include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../scripts/rdkit_conformer.py"
    ))
}

#[tauri::command]
pub(crate) fn open_text_structure<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    request: TextStructureRequest,
    preferences: ViewerPreferences,
    reload_options: Option<ViewerReloadOptions>,
) -> Result<ViewerDocument, String> {
    open_text_structure_for_window_label(&app, window.label(), request, preferences, reload_options)
}

#[tauri::command]
pub(crate) async fn fetch_remote_structure(
    request: FetchRemoteStructureRequest,
) -> Result<FetchRemoteStructureResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let parsed =
            url::Url::parse(request.url.trim()).map_err(|err| format!("Invalid URL: {err}"))?;
        match parsed.scheme() {
            "http" | "https" => {}
            _ => return Err("Structure fetch supports only http and https URLs".to_string()),
        }
        reject_private_fetch_target(&parsed)?;
        let title = remote_structure_title(&parsed);
        let extension = remote_structure_extension(&title)?;
        let text = super::database::http::fetch_text(
            &super::database::http::DatabaseRequest::get(parsed.as_str())
                .with_timeout(30)
                .with_max_bytes(KETCHER_IMPORT_MAX_STRUCTURE_FILE_SIZE),
        )?;
        if text.trim().is_empty() {
            return Err("Fetched structure is empty".to_string());
        }
        Ok(FetchRemoteStructureResult {
            url: parsed.to_string(),
            title,
            extension,
            byte_count: text.len() as u64,
            text,
        })
    })
    .await
    .map_err(|err| format!("Remote structure fetch task failed: {err}"))?
}

fn open_text_structure_for_window_label<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
    request: TextStructureRequest,
    preferences: ViewerPreferences,
    reload_options: Option<ViewerReloadOptions>,
) -> Result<ViewerDocument, String> {
    let output_path = write_text_structure(app, request)?;
    open_document_for_window(
        app,
        window_label,
        output_path,
        &preferences,
        reload_options.as_ref(),
    )
    .map(|document| document.into_virtual())
}

// Persist the bounded source without constructing a viewer in the caller's window.
// A detached preview constructs its runtime once, in the destination window.
pub(crate) fn write_text_structure<R: Runtime>(
    app: &tauri::AppHandle<R>,
    request: TextStructureRequest,
) -> Result<PathBuf, String> {
    let extension = request
        .extension
        .trim()
        .trim_start_matches('.')
        .to_lowercase();
    if extension.is_empty() {
        return Err("Missing structure extension".to_string());
    }
    let supported = supported_structure_extensions()?;
    if !supported.contains(&extension) {
        return Err(format!("Unsupported structure extension: {extension}"));
    }
    if request.text.trim().is_empty() {
        return Err("Structure text is empty".to_string());
    }
    let byte_count = request.text.len() as u64;
    if byte_count > KETCHER_IMPORT_MAX_STRUCTURE_FILE_SIZE {
        return Err("Structure text is too large".to_string());
    }

    let output_directory = app
        .path()
        .app_cache_dir()
        .map_err(|err| err.to_string())?
        .join("viewer")
        .join("ketcher")
        .join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&output_directory).map_err(|err| err.to_string())?;
    let output_path =
        output_directory.join(safe_text_structure_file_name(&request.title, &extension));
    fs::write(&output_path, request.text)
        .map_err(|err| format!("{}: {err}", output_path.display()))?;
    Ok(output_path)
}

#[tauri::command]
pub(crate) async fn open_docking_document<R: Runtime>(
    app: tauri::AppHandle<R>,
    request: DockingDocumentRequest,
    preferences: ViewerPreferences,
) -> Result<ViewerDocument, String> {
    // File access may wait for macOS consent or remote storage. Keep the
    // window's event loop free while preparing every structure in the scene.
    tauri::async_runtime::spawn_blocking(move || {
        open_docking_document_runtime(&app, request, &preferences)
    })
    .await
    .map_err(|err| format!("Docking scene preparation task failed: {err}"))?
}

#[tauri::command]
pub(crate) async fn open_merged_collection<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    request: MergedCollectionRequest,
    preferences: ViewerPreferences,
) -> Result<ViewerDocument, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = MergeSlot::acquire()?;
        let (extension, text) = merge_collection_files(&request.paths)?;
        let output_directory = app
            .path()
            .app_cache_dir()
            .map_err(|err| err.to_string())?
            .join("viewer")
            .join("merged")
            .join(uuid::Uuid::new_v4().to_string());
        with_generated_output(&output_directory, &extension, &text, |output_path| {
            open_document_for_window(&app, window.label(), output_path, &preferences, None)
                .map(|document| document.into_virtual())
        })
    })
    .await
    .map_err(|err| format!("Merged collection task failed: {err}"))?
}

#[tauri::command(async)]
pub(crate) fn append_to_molecule_collection<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    registry: tauri::State<'_, OpenDocumentRegistry>,
    request: AppendCollectionRequest,
    preferences: ViewerPreferences,
    open_state_revision: u64,
) -> Result<ViewerDocument, String> {
    let _slot = MergeSlot::acquire()?;
    if request.text.len() > MAX_MERGE_BYTES {
        return Err("Collection edit exceeds the 75 MiB input limit".into());
    }
    let target_path = PathBuf::from(&request.target_path)
        .canonicalize_simplified()
        .map_err(|err| format!("{}: {err}", request.target_path))?;
    let metadata =
        fs::metadata(&target_path).map_err(|err| format!("{}: {err}", target_path.display()))?;
    if !metadata.is_file() {
        return Err(format!("{} is not a file", target_path.display()));
    }

    let target_extension = structure_path_extension(&target_path);
    let target_family = collection_family(&target_extension).ok_or_else(|| {
        format!(
            "{} is not a supported molecule collection",
            target_path.display()
        )
    })?;
    let append_extension = request
        .extension
        .trim()
        .trim_start_matches('.')
        .to_lowercase();
    let append_family = collection_family(&append_extension)
        .ok_or_else(|| format!("Unsupported structure extension: {append_extension}"))?;
    if target_family != append_family {
        return Err(
            "Collection append supports one format family at a time: SDF, SMILES, CSV, or TSV"
                .to_string(),
        );
    }
    if request.text.trim().is_empty() {
        return Err("Structure text is empty".to_string());
    }

    let ((), claim_id) = write_collection_with_provisional_claim(
        &registry,
        window.label(),
        &target_path,
        open_state_revision,
        CollectionWriteTarget::ExistingOrNew,
        || {
            let remaining = MAX_MERGE_BYTES
                .checked_sub(request.text.len())
                .ok_or("Collection append exceeds the 75 MiB edit limit")?;
            let existing = read_bounded(&target_path, remaining)?;
            let merged =
                merge_collection_text(target_family, &[existing.as_str(), request.text.as_str()])?;
            if merged.trim().is_empty() {
                return Err("Merged collection is empty".to_string());
            }
            write_text_atomically(&target_path, &merged)
        },
    )?;
    finish_provisional_open(
        &registry,
        window.label(),
        claim_id,
        open_document_for_window(&app, window.label(), target_path, &preferences, None),
    )
}

#[tauri::command(async)]
pub(crate) fn create_molecule_collection<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    registry: tauri::State<'_, OpenDocumentRegistry>,
    request: CreateCollectionRequest,
    preferences: ViewerPreferences,
    open_state_revision: u64,
) -> Result<ViewerDocument, String> {
    let _slot = MergeSlot::acquire()?;
    if request.text.len() > MAX_MERGE_BYTES {
        return Err("Collection edit exceeds the 75 MiB input limit".into());
    }
    let requested_output_path = PathBuf::from(&request.output_path);
    if requested_output_path.as_os_str().is_empty() {
        return Err("Missing collection output path".to_string());
    }
    if !requested_output_path.is_absolute() {
        return Err("Collection output path must be absolute".to_string());
    }
    let extension = structure_path_extension(&requested_output_path);
    let output_family = collection_family(&extension).ok_or_else(|| {
        format!(
            "{} is not a supported molecule collection",
            requested_output_path.display()
        )
    })?;
    let request_extension = request
        .extension
        .trim()
        .trim_start_matches('.')
        .to_lowercase();
    let request_family = collection_family(&request_extension)
        .ok_or_else(|| format!("Unsupported structure extension: {request_extension}"))?;
    if output_family != request_family {
        return Err(
            "New collection extension must match the exported structure family".to_string(),
        );
    }
    if output_family != CollectionFamily::Sdf {
        return Err("Molecular editor sketches can only create SDF collections".to_string());
    }
    if request.text.trim().is_empty() {
        return Err("Structure text is empty".to_string());
    }
    let parent = requested_output_path
        .parent()
        .ok_or_else(|| "Collection output path has no parent directory".to_string())?;
    let file_name = requested_output_path
        .file_name()
        .ok_or_else(|| "Collection output path must name a file".to_string())?;
    fs::create_dir_all(parent).map_err(|err| format!("{}: {err}", parent.display()))?;
    let output_path = parent
        .canonicalize_simplified()
        .map_err(|err| format!("{}: {err}", parent.display()))?
        .join(file_name);
    let ((), claim_id) = write_collection_with_provisional_claim(
        &registry,
        window.label(),
        &output_path,
        open_state_revision,
        CollectionWriteTarget::NewDocument,
        || {
            let merged = merge_collection_text(output_family, &[request.text.as_str()])?;
            write_text_atomically(&output_path, &merged)
        },
    )?;
    finish_provisional_open(
        &registry,
        window.label(),
        claim_id,
        open_document_for_window(&app, window.label(), output_path, &preferences, None),
    )
}

#[tauri::command]
pub(crate) async fn save_molecule_collection_as<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    path: String,
    output_path: String,
) -> Result<String, String> {
    let app = window.app_handle().clone();
    let window_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<OpenDocumentRegistry>();
        let input_path = PathBuf::from(&path)
            .canonicalize_simplified()
            .map_err(|err| format!("{path}: {err}"))?;
        let extension = structure_path_extension(&input_path);
        if collection_family(&extension).is_none() {
            return Err(format!(
                "{} is not a supported molecule collection",
                input_path.display()
            ));
        }
        let output = PathBuf::from(&output_path);
        if !output.is_absolute() {
            return Err("Save destination must be an absolute path".into());
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(|err| format!("{}: {err}", parent.display()))?;
        }
        registry.with_write_permit(&window_label, &output, Some(&input_path), || {
            copy_file_atomically(&input_path, &output)
        })?;
        Ok(output.to_string_lossy().to_string())
    })
    .await
    .map_err(|err| format!("Saving molecule collection task failed: {err}"))?
}

#[tauri::command]
pub(crate) async fn replace_delimited_collection_cell<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    request: ReplaceDelimitedCollectionCellRequest,
) -> Result<String, String> {
    let app = window.app_handle().clone();
    let window_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<OpenDocumentRegistry>();
        let path = PathBuf::from(&request.path)
            .canonicalize_simplified()
            .map_err(|err| format!("{}: {err}", request.path))?;
        let separator = match structure_path_extension(&path).as_str() {
            "csv" => ',',
            "tsv" => '\t',
            extension => {
                return Err(format!(
                    "Editing one collection cell is not supported for {extension} files"
                ))
            }
        };
        let source =
            fs::read_to_string(&path).map_err(|err| format!("{}: {err}", path.display()))?;
        let updated = replace_delimited_collection_cell_text(
            &source,
            separator,
            request.row_number,
            &request.column,
            &request.value,
        )?;
        registry.with_save_as_permit(&window_label, &path, &path, || {
            write_text_atomically(&path, &updated)
        })?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|err| format!("Editing collection cell task failed: {err}"))?
}

#[tauri::command]
pub(crate) async fn save_text_as<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    text: String,
    output_path: String,
    source_path: Option<String>,
) -> Result<String, String> {
    let app = window.app_handle().clone();
    let window_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<OpenDocumentRegistry>();
        let output = PathBuf::from(&output_path);
        if !output.is_absolute() {
            return Err("Save destination must be an absolute path".into());
        }
        let source = source_path.map(PathBuf::from);
        if source.as_ref().is_some_and(|path| !path.is_absolute()) {
            return Err("Save source must be an absolute path".into());
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(|err| format!("{}: {err}", parent.display()))?;
        }
        match source.as_deref() {
            Some(source) => registry.with_save_as_permit(&window_label, &output, source, || {
                write_text_atomically(&output, &text)
            })?,
            None => registry.with_write_permit(&window_label, &output, None, || {
                write_text_atomically(&output, &text)
            })?,
        }
        Ok(output.to_string_lossy().to_string())
    })
    .await
    .map_err(|err| format!("Saving text file task failed: {err}"))?
}

#[tauri::command]
pub(crate) fn release_save_as_reservation<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    registry: tauri::State<'_, OpenDocumentRegistry>,
    output_path: String,
    source_path: String,
) -> Result<bool, String> {
    let output = PathBuf::from(output_path);
    let source = PathBuf::from(source_path);
    if !output.is_absolute() || !source.is_absolute() {
        return Err("Save As reservation paths must be absolute".into());
    }
    registry.release_save_as_reservation(window.label(), &output, &source)
}

#[tauri::command]
pub(crate) fn abort_open_document_claim<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    registry: tauri::State<'_, OpenDocumentRegistry>,
    opened_sources: tauri::State<'_, OpenedSourceRegistry>,
    grids: tauri::State<'_, GridRuntimeRegistry>,
    claim_id: String,
) -> Result<bool, String> {
    let claim_id = uuid::Uuid::parse_str(&claim_id)
        .map_err(|_| "Open document claim ID is invalid".to_string())?
        .to_string();
    registry.abort_open_claim_with_cleanup(
        window.label(),
        &claim_id,
        |path, epoch, runtime_path| {
            release_cancelled_open_runtime(
                &opened_sources,
                &grids,
                window.label(),
                path,
                epoch,
                runtime_path,
            )
        },
    )
}

fn release_cancelled_open_runtime(
    opened_sources: &OpenedSourceRegistry,
    grids: &GridRuntimeRegistry,
    owner: &str,
    source_path: &Path,
    epoch: Option<u64>,
    runtime_path: Option<&Path>,
) -> Result<(), String> {
    let document_id = crate::preview::runtime_utils::stable_id(source_path);
    let mut may_release_source = true;
    let mut release_grid = || {
        if let Some(directory) = runtime_path.and_then(Path::parent) {
            may_release_source = !matches!(
                grids.unregister_if_runtime_directory(
                    &crate::windows::runtime_document_id(owner, &document_id),
                    directory
                )?,
                GridRuntimeRelease::Replaced,
            );
        }
        Ok(())
    };
    if let Some(epoch) = epoch {
        let registration = SourceRegistrationEpoch {
            document_id: document_id.clone(),
            owner: owner.to_string(),
            epoch,
        };
        opened_sources.with_registration_epoch(&registration, release_grid)?;
        if may_release_source {
            opened_sources.unregister_if_epoch(&document_id, owner, epoch)?;
        }
        Ok(())
    } else {
        release_grid()
    }
}

#[tauri::command]
pub(crate) async fn render_xyzrender_sheet_item<R: Runtime>(
    app: tauri::AppHandle<R>,
    request: XyzrenderSheetRenderRequest,
) -> Result<XyzrenderSheetRenderResult, String> {
    let viewer_cache_directory = app
        .path()
        .app_cache_dir()
        .map_err(|err| err.to_string())?
        .join("viewer");
    let output_directory = viewer_cache_directory
        .join("sheet")
        .join(uuid::Uuid::new_v4().to_string());
    let cache_directory = match request.cache_scope.as_deref() {
        Some("grid-card") => Some(viewer_cache_directory.join("grid-xyzrender-card-cache")),
        _ => None,
    };
    tauri::async_runtime::spawn_blocking(move || {
        render_xyzrender_sheet_item_blocking(output_directory, cache_directory, request)
    })
    .await
    .map_err(|err| format!("xyzrender sheet render task failed: {err}"))?
}

#[tauri::command]
pub(crate) async fn render_xyzrender_sheet_items<R: Runtime>(
    app: tauri::AppHandle<R>,
    request: XyzrenderSheetRenderBatchRequest,
) -> Result<XyzrenderSheetRenderBatchResult, String> {
    let viewer_cache_directory = app
        .path()
        .app_cache_dir()
        .map_err(|err| err.to_string())?
        .join("viewer");
    tauri::async_runtime::spawn_blocking(move || {
        render_xyzrender_sheet_items_blocking(viewer_cache_directory, request)
    })
    .await
    .map_err(|err| format!("xyzrender sheet batch render task failed: {err}"))?
}

fn render_xyzrender_sheet_items_blocking(
    viewer_cache_directory: PathBuf,
    request: XyzrenderSheetRenderBatchRequest,
) -> Result<XyzrenderSheetRenderBatchResult, String> {
    let mut results = Vec::new();
    let mut batch_requests = Vec::new();
    for item in request.items {
        let output_directory = viewer_cache_directory
            .join("sheet")
            .join(uuid::Uuid::new_v4().to_string());
        let cache_directory = match item.request.cache_scope.as_deref() {
            Some("grid-card") => Some(viewer_cache_directory.join("grid-xyzrender-card-cache")),
            _ => None,
        };
        if let Some(batch_request) =
            prepare_xyzrender_card_batch_request(&item, &output_directory, cache_directory.clone())
        {
            match batch_request {
                Ok(value) => {
                    batch_requests.push(value);
                    continue;
                }
                Err(error) => {
                    results.push(XyzrenderSheetRenderBatchItemResult {
                        id: item.id,
                        svg: None,
                        preset: Some("default".to_string()),
                        elapsed_ms: Some(0),
                        log: String::new(),
                        cache_hit: false,
                        error: Some(error),
                    });
                    continue;
                }
            }
        }
        match render_xyzrender_sheet_item_blocking(output_directory, cache_directory, item.request)
        {
            Ok(result) => results.push(XyzrenderSheetRenderBatchItemResult {
                id: item.id,
                svg: Some(result.svg),
                preset: Some(result.preset),
                elapsed_ms: Some(result.elapsed_ms),
                log: result.log,
                cache_hit: result.cache_hit,
                error: None,
            }),
            Err(error) => results.push(XyzrenderSheetRenderBatchItemResult {
                id: item.id,
                svg: None,
                preset: Some("default".to_string()),
                elapsed_ms: Some(0),
                log: String::new(),
                cache_hit: false,
                error: Some(error),
            }),
        }
    }
    results.extend(
        create_xyzrender_card_batch_artifacts(batch_requests)
            .into_iter()
            .map(|result| XyzrenderSheetRenderBatchItemResult {
                id: result.id,
                svg: result.svg,
                preset: Some(result.preset),
                elapsed_ms: Some(result.elapsed_ms),
                log: result.log,
                cache_hit: result.cache_hit,
                error: result.error,
            }),
    );
    Ok(XyzrenderSheetRenderBatchResult { items: results })
}

/// Routes a grid card to the pooled xyzrender workers when the card only needs
/// an inline structure and a preset, which is every card the grid renders for a
/// collection. Hydrogen visibility is supported by the pool; other per-card
/// controls still need the CLI argument surface.
fn prepare_xyzrender_card_batch_request(
    item: &XyzrenderSheetRenderBatchItemRequest,
    output_directory: &Path,
    cache_directory: Option<PathBuf>,
) -> Option<Result<XyzrenderCardBatchRequest, String>> {
    let request = &item.request;
    if request.orientation_ref.is_some() {
        return None;
    }
    if let Some(controls) = request.controls.as_ref() {
        // Grid cards always supply displayHydrogens, including the default
        // "none". Reject only controls the worker cannot apply, so ordinary
        // cards do not fall back to one cold CLI process per molecule.
        let values = serde_json::to_value(controls).ok()?;
        if values
            .as_object()?
            .iter()
            .any(|(key, value)| key != "displayHydrogens" && !value.is_null())
        {
            return None;
        }
    }
    if matches!(request.preset.as_deref(), Some("custom")) {
        return None;
    }
    let input_data_base64 = request
        .input_data_base64
        .as_deref()
        .filter(|value| !value.is_empty())?;
    let extension = match normalize_inline_structure_extension(
        request.input_extension.as_deref(),
        Path::new(&request.path),
    ) {
        Ok(value) => value,
        Err(error) => return Some(Err(error)),
    };
    if !matches!(
        extension.as_str(),
        "smi" | "smiles" | "mol" | "sdf" | "xyz" | "mol2" | "pdb" | "cif"
    ) {
        return None;
    }
    let data = match base64::engine::general_purpose::STANDARD.decode(input_data_base64) {
        Ok(value) => value,
        Err(error) => {
            return Some(Err(format!(
                "Could not decode inline xyzrender sheet input: {error}"
            )))
        }
    };
    if data.len() as u64 > XYZRENDER_SHEET_MAX_STRUCTURE_FILE_SIZE {
        return Some(Err(
            "Inline structure is too large for an xyzrender sheet item".into(),
        ));
    }
    if let Err(error) = fs::create_dir_all(output_directory) {
        return Some(Err(error.to_string()));
    }
    let input_path = output_directory.join(format!("sheet-input.{extension}"));
    if let Err(error) = fs::write(&input_path, &data) {
        return Some(Err(format!("{}: {error}", input_path.display())));
    }
    let is_smiles = matches!(extension.as_str(), "smi" | "smiles");
    let direct_smiles = if is_smiles {
        match smiles_from_sheet_data(&data) {
            Ok(value) => Some(value),
            Err(error) => return Some(Err(error)),
        }
    } else {
        None
    };
    Some(Ok(XyzrenderCardBatchRequest {
        id: item.id.clone(),
        input_path,
        input_data: (!is_smiles).then_some(data),
        output_directory: output_directory.to_path_buf(),
        cache_directory,
        preset: request.preset.clone(),
        controls: request.controls.clone(),
        direct_smiles,
    }))
}

fn render_xyzrender_sheet_item_blocking(
    output_directory: PathBuf,
    cache_directory: Option<PathBuf>,
    request: XyzrenderSheetRenderRequest,
) -> Result<XyzrenderSheetRenderResult, String> {
    fs::create_dir_all(&output_directory).map_err(|err| err.to_string())?;

    let inline_data = match request
        .input_data_base64
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        Some(value) => Some(
            base64::engine::general_purpose::STANDARD
                .decode(value)
                .map_err(|err| format!("Could not decode inline xyzrender sheet input: {err}"))?,
        ),
        None => None,
    };

    let (input_path, extension, data, label) = if let Some(data) = inline_data {
        if data.len() as u64 > XYZRENDER_SHEET_MAX_STRUCTURE_FILE_SIZE {
            return Err("Inline structure is too large for an xyzrender sheet item".into());
        }
        let extension = normalize_inline_structure_extension(
            request.input_extension.as_deref(),
            Path::new(&request.path),
        )?;
        let input_path = output_directory.join(format!("sheet-input.{extension}"));
        fs::write(&input_path, &data).map_err(|err| format!("{}: {err}", input_path.display()))?;
        let label = Path::new(&request.path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("structure")
            .to_string();
        (input_path, extension, data, label)
    } else {
        let input_path = PathBuf::from(&request.path)
            .canonicalize_simplified()
            .map_err(|err| format!("{}: {err}", request.path))?;
        let metadata =
            fs::metadata(&input_path).map_err(|err| format!("{}: {err}", input_path.display()))?;
        if !metadata.is_file() {
            return Err(format!("{} is not a file", input_path.display()));
        }
        if metadata.len() > XYZRENDER_SHEET_MAX_STRUCTURE_FILE_SIZE {
            return Err(format!(
                "{} is too large for an xyzrender sheet item",
                input_path.display()
            ));
        }
        let extension = structure_path_extension(&input_path);
        let data =
            fs::read(&input_path).map_err(|err| format!("{}: {err}", input_path.display()))?;
        let label = input_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("structure")
            .to_string();
        (input_path, extension, data, label)
    };
    let direct_smiles = if matches!(extension.as_str(), "smi" | "smiles") {
        Some(smiles_from_sheet_data(&data)?)
    } else {
        let format = format_for_extension(&extension)?;
        if format.is_binary {
            return Err(format!(
                "{} is a binary format and cannot be added to an xyzrender sheet",
                input_path.display()
            ));
        }
        None
    };

    let converted_xyz = if direct_smiles.is_some() || matches!(extension.as_str(), "cub" | "cube") {
        None
    } else {
        let maestro_text = (extension == "maegz")
            .then(|| decode_structure_text(&data, &extension))
            .transpose()?;
        let (conversion_data, conversion_extension) = maestro_text
            .as_ref()
            .map(|text| (text.as_bytes(), "mae"))
            .unwrap_or((&data, &extension));
        let converted = xyz_data_from_text(conversion_data, conversion_extension, &label);
        if extension == "maegz" && converted.is_none() {
            return Err("Maestro gzip file contains no supported preview coordinates".to_string());
        }
        converted
    };
    let artifact = create_xyzrender_artifact(
        &input_path,
        &output_directory,
        cache_directory.as_deref(),
        request.preset.as_deref(),
        request.orientation_ref.as_deref(),
        request.controls.as_ref(),
        direct_smiles.as_deref(),
        converted_xyz.as_deref(),
    )?;
    let svg_path = output_directory.join(artifact.relative_path);
    let svg =
        fs::read_to_string(&svg_path).map_err(|err| format!("{}: {err}", svg_path.display()))?;
    Ok(XyzrenderSheetRenderResult {
        svg,
        preset: artifact.preset.to_string(),
        elapsed_ms: artifact.elapsed_ms,
        log: artifact.log,
        cache_hit: artifact.cache_hit,
    })
}

fn normalize_inline_structure_extension(
    input_extension: Option<&str>,
    path: &Path,
) -> Result<String, String> {
    let extension = input_extension
        .map(|value| value.trim().trim_start_matches('.').to_lowercase())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| structure_path_extension(path));
    if matches!(extension.as_str(), "smi" | "smiles") {
        return Ok("smi".to_string());
    }
    let extension = if extension == "mae.gz" {
        "maegz".to_string()
    } else {
        extension
    };
    format_for_extension(&extension)?;
    Ok(extension)
}

fn smiles_from_sheet_data(data: &[u8]) -> Result<String, String> {
    let text = String::from_utf8_lossy(data);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let candidate = trimmed
            .split(|ch: char| ch.is_whitespace() || ch == ',')
            .find(|value| !value.trim().is_empty())
            .unwrap_or_default()
            .trim();
        if candidate.eq_ignore_ascii_case("smiles") || candidate.eq_ignore_ascii_case("smile") {
            continue;
        }
        if !candidate.is_empty() {
            return Ok(candidate.to_string());
        }
    }
    Err("SMILES sheet input is empty".to_string())
}

fn safe_text_structure_file_name(title: &str, extension: &str) -> String {
    let raw_stem = Path::new(title)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("molecule");
    let stem: String = raw_stem
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                ch
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches(['-', '_', '.'])
        .to_string();
    let stem = if stem.is_empty() {
        "molecule".to_string()
    } else {
        stem
    };
    format!("{stem}.{extension}")
}

fn remote_structure_title(url: &url::Url) -> String {
    url.path_segments()
        .and_then(|mut segments| segments.next_back())
        .filter(|segment| !segment.trim().is_empty())
        .unwrap_or("remote-structure.pdb")
        .to_string()
}

fn remote_structure_extension(title: &str) -> Result<String, String> {
    let extension = structure_path_extension(Path::new(title))
        .trim_start_matches('.')
        .to_lowercase();
    if extension.is_empty() {
        return Err("Remote structure URL must include a supported file extension".to_string());
    }
    let supported = supported_structure_extensions()?;
    if !supported.contains(&extension) {
        return Err(format!(
            "Unsupported remote structure extension: {extension}"
        ));
    }
    Ok(extension)
}

// Syntactic preflight only. DNS is resolved, validated and pinned under the
// shared request deadline immediately before each native HTTP hop.
pub(crate) fn reject_private_fetch_target(url: &url::Url) -> Result<(), String> {
    let host = url.host_str().ok_or("Remote URL must include a host")?;
    let normalized = host
        .trim_end_matches('.')
        .trim_start_matches('[')
        .trim_end_matches(']');
    if normalized.eq_ignore_ascii_case("localhost")
        || normalized.to_ascii_lowercase().ends_with(".localhost")
    {
        return Err("Local and non-public network URLs are not supported for remote fetch".into());
    }
    if let Ok(ip) = normalized.parse::<IpAddr>() {
        reject_private_ip(ip)?;
    }
    Ok(())
}

pub(crate) fn public_fetch_addresses(
    url: &url::Url,
    deadline: Instant,
) -> Result<Vec<IpAddr>, String> {
    if Instant::now() >= deadline {
        return Err("Remote request deadline expired".into());
    }
    reject_private_fetch_target(url)?;
    let host = url.host_str().ok_or("Remote URL must include a host")?;
    let normalized = host
        .trim_end_matches('.')
        .trim_start_matches('[')
        .trim_end_matches(']');
    let addresses = if let Ok(ip) = normalized.parse::<IpAddr>() {
        vec![ip]
    } else {
        burette_core::bounded_resolver::resolve(
            normalized,
            url.port_or_known_default().unwrap_or(443),
            deadline,
        )
        .map_err(|error| format!("Could not resolve remote host: {error}"))?
    };
    if addresses.is_empty() {
        return Err("Remote host has no addresses".into());
    }
    for address in &addresses {
        reject_private_ip(*address)?;
    }
    Ok(addresses)
}

fn reject_private_ip(ip: IpAddr) -> Result<(), String> {
    let public = match ip {
        IpAddr::V4(value) => {
            let [a, b, c, _] = value.octets();
            !(value.is_private()
                || value.is_loopback()
                || value.is_link_local()
                || a == 0
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0 && (c == 0 || c == 2))
                || (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
                || (a == 203 && b == 0 && c == 113))
        }
        IpAddr::V6(value) => {
            if let Some(mapped) = value.to_ipv4_mapped() {
                return reject_private_ip(IpAddr::V4(mapped));
            }
            let segments = value.segments();
            // Global unicast only; excludes local, multicast and translation prefixes.
            segments[0] & 0xe000 == 0x2000
                && segments[0] != 0x2002
                && segments[0] != 0x3fff
                && !(segments[0] == 0x2001 && (segments[1] < 0x0200 || segments[1] == 0x0db8))
        }
    };
    if public {
        Ok(())
    } else {
        Err("Local and non-public network URLs are not supported for remote fetch".into())
    }
}

#[tauri::command]
pub(crate) async fn sync_viewer_preferences(
    app: tauri::AppHandle,
    preferences: ViewerPreferences,
) -> Result<(), String> {
    // Keep AppKit menus, materials and dialogs aligned with the web shell.
    // None removes the override so Auto follows subsequent system changes.
    app.set_theme(match preferences.theme.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    });
    #[cfg(target_os = "macos")]
    {
        use std::sync::{
            atomic::{AtomicU64, Ordering},
            Mutex,
        };
        static PREFS_SYNC_SEQ: AtomicU64 = AtomicU64::new(0);
        static PREFS_SYNC_LOCK: Mutex<()> = Mutex::new(());
        let seq = PREFS_SYNC_SEQ.fetch_add(1, Ordering::AcqRel) + 1;
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = PREFS_SYNC_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if PREFS_SYNC_SEQ.load(Ordering::Acquire) != seq {
                return Ok(());
            }
            objc::rc::autoreleasepool(|| sync_viewer_preferences_macos(&preferences))
        })
        .await
        .map_err(|err| err.to_string())?
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = preferences;
        Ok(())
    }
}

fn expand_open_targets(path: PathBuf) -> Result<Vec<PathBuf>, String> {
    let canonical = path
        .canonicalize_simplified()
        .map_err(|err| format!("{}: {err}", path.display()))?;
    let metadata =
        fs::metadata(&canonical).map_err(|err| format!("{}: {err}", canonical.display()))?;
    if metadata.is_file() {
        let extension = structure_path_extension(&canonical);
        let mut paths = vec![canonical.clone()];
        for companion in companion_paths_for_open_path(&canonical, &extension) {
            paths.push(companion);
        }
        return Ok(paths);
    }
    if !metadata.is_dir() {
        return Err(format!(
            "{} is neither a file nor a directory",
            canonical.display()
        ));
    }

    let supported_extensions = supported_open_target_extensions()?;
    let mut scan = ProjectStructureScan::following_symlinks(PROJECT_STRUCTURE_SCAN_LIMITS);
    scan.collect(&canonical, &supported_extensions)?;
    Ok(scan.into_paths())
}

fn replace_delimited_collection_cell_text(
    text: &str,
    separator: char,
    row_number: usize,
    column: &str,
    value: &str,
) -> Result<String, String> {
    if row_number == 0 {
        return Err("Collection row numbers start at 1".to_string());
    }
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let trailing_newline = text.ends_with('\n');
    let mut lines = text.lines().map(str::to_string).collect::<Vec<_>>();
    let header_index = lines
        .iter()
        .position(|line| !line.trim().is_empty())
        .ok_or_else(|| "Delimited collection is empty".to_string())?;
    let header = parse_delimited_collection_header(
        lines[header_index].trim_start_matches('\u{feff}'),
        separator,
    );
    let normalized_column = column.trim().to_lowercase();
    let column_index = header
        .iter()
        .position(|candidate| candidate == &normalized_column)
        .ok_or_else(|| format!("Collection column {column:?} was not found"))?;
    let target_index = lines
        .iter()
        .enumerate()
        .skip(header_index + 1)
        .filter(|(_, line)| !line.trim().is_empty())
        .nth(row_number - 1)
        .map(|(index, _)| index)
        .ok_or_else(|| format!("Collection row {row_number} was not found"))?;
    let mut cells = parse_delimited_collection_cells(&lines[target_index], separator);
    if cells.len() != header.len() {
        return Err(format!(
            "Collection row {row_number} has {} cells; expected {}",
            cells.len(),
            header.len()
        ));
    }
    cells[column_index] = value.to_string();
    let separator_text = separator.to_string();
    lines[target_index] = cells
        .iter()
        .map(|cell| delimited_collection_cell(cell, separator))
        .collect::<Vec<_>>()
        .join(&separator_text);
    let mut updated = lines.join(newline);
    if trailing_newline {
        updated.push_str(newline);
    }
    Ok(updated)
}

fn delimited_collection_cell(value: &str, separator: char) -> String {
    if value.contains(separator)
        || value.contains('"')
        || value.contains('\n')
        || value.contains('\r')
    {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn write_file_atomically(
    path: &Path,
    write_contents: impl FnOnce(&mut fs::File) -> Result<(), String>,
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("{} has no parent directory", path.display()))?;
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("collection");
    let temporary_path = parent.join(format!(".{file_name}.tmp-{}", uuid::Uuid::new_v4()));
    let existing_metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() {
                return Err(format!("{} is a symbolic link", path.display()));
            }
            if metadata.permissions().readonly() {
                return Err(format!("{} is read-only", path.display()));
            }
            Some(metadata)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    let result = (|| {
        let mut temporary = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .map_err(|err| format!("{}: {err}", temporary_path.display()))?;
        if let Some(metadata) = &existing_metadata {
            preserve_file_metadata(path, &temporary_path)?;
            fs::set_permissions(&temporary_path, metadata.permissions())
                .map_err(|err| format!("{}: {err}", temporary_path.display()))?;
        }
        write_contents(&mut temporary)?;
        temporary
            .sync_all()
            .map_err(|err| format!("{}: {err}", temporary_path.display()))?;
        drop(temporary);
        fs::rename(&temporary_path, path).map_err(|error| format!("{}: {error}", path.display()))
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary_path);
        return Err(error);
    }
    Ok(())
}

fn write_text_atomically(path: &Path, text: &str) -> Result<(), String> {
    write_file_atomically(path, |temporary| {
        temporary
            .write_all(text.as_bytes())
            .map_err(|err| format!("{}: {err}", path.display()))
    })
}

fn copy_file_atomically(source: &Path, destination: &Path) -> Result<(), String> {
    let mut input = fs::File::open(source).map_err(|err| format!("{}: {err}", source.display()))?;
    write_file_atomically(destination, |temporary| {
        std::io::copy(&mut input, temporary)
            .map(|_| ())
            .map_err(|err| format!("{} -> {}: {err}", source.display(), destination.display()))
    })
}

#[cfg(target_os = "macos")]
fn preserve_file_metadata(source: &Path, destination: &Path) -> Result<(), String> {
    use std::ffi::{c_char, c_void};

    const COPYFILE_METADATA: u32 = (1 << 0) | (1 << 1) | (1 << 2);
    extern "C" {
        fn copyfile(from: *const c_char, to: *const c_char, state: *mut c_void, flags: u32) -> i32;
    }

    let source = CString::new(source.as_os_str().as_bytes())
        .map_err(|_| format!("{} contains a NUL byte", source.display()))?;
    let destination = CString::new(destination.as_os_str().as_bytes())
        .map_err(|_| format!("{} contains a NUL byte", destination.display()))?;
    let result = unsafe {
        copyfile(
            source.as_ptr(),
            destination.as_ptr(),
            std::ptr::null_mut(),
            COPYFILE_METADATA,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(format!(
            "could not preserve file metadata: {}",
            std::io::Error::last_os_error()
        ))
    }
}

#[cfg(not(target_os = "macos"))]
fn preserve_file_metadata(_source: &Path, _destination: &Path) -> Result<(), String> {
    Ok(())
}

fn supported_open_target_extensions() -> Result<BTreeSet<String>, String> {
    let mut supported = supported_structure_extensions()?;
    supported.extend(
        ["ms", "magma", "mgf", "msp", "mzml", "mzxml"]
            .into_iter()
            .map(str::to_string),
    );
    supported.extend(
        PROJECT_TEXT_PREVIEW_EXTENSIONS
            .iter()
            .chain(PROJECT_IMAGE_PREVIEW_EXTENSIONS.iter())
            .map(|extension| (*extension).to_string()),
    );
    Ok(supported)
}

struct ProjectStructureScan {
    limits: ProjectStructureScanLimits,
    follow_symlinks: bool,
    root_boundary: Option<PathBuf>,
    visited_directories: HashSet<PathBuf>,
    collected: BTreeSet<PathBuf>,
    visited_count: usize,
    visited_entry_count: usize,
    truncated: bool,
}

impl ProjectStructureScan {
    fn new(limits: ProjectStructureScanLimits) -> Self {
        Self::with_symlink_policy(limits, false)
    }

    fn following_symlinks(limits: ProjectStructureScanLimits) -> Self {
        Self::with_symlink_policy(limits, true)
    }

    fn with_symlink_policy(limits: ProjectStructureScanLimits, follow_symlinks: bool) -> Self {
        Self {
            limits,
            follow_symlinks,
            root_boundary: None,
            visited_directories: HashSet::new(),
            collected: BTreeSet::new(),
            visited_count: 0,
            visited_entry_count: 0,
            truncated: false,
        }
    }

    fn collect(
        &mut self,
        directory: &Path,
        supported_extensions: &BTreeSet<String>,
    ) -> Result<(), String> {
        if self.truncated {
            return Ok(());
        }
        let canonical_directory = directory
            .canonicalize_simplified()
            .map_err(|err| format!("{}: {err}", directory.display()))?;
        if let Some(root) = &self.root_boundary {
            if !canonical_directory.starts_with(root) {
                return Ok(());
            }
        } else {
            self.root_boundary = Some(canonical_directory.clone());
        }
        if !self.visited_directories.insert(canonical_directory.clone()) {
            return Ok(());
        }
        self.visited_count += 1;
        if self.visited_count > self.limits.max_directories {
            self.truncated = true;
            return Ok(());
        }

        let mut entries = Vec::new();
        let read_directory = if self.follow_symlinks {
            directory
        } else {
            canonical_directory.as_path()
        };
        for entry in fs::read_dir(read_directory)
            .map_err(|err| format!("{}: {err}", read_directory.display()))?
        {
            if self.visited_entry_count >= self.limits.max_entries {
                self.truncated = true;
                break;
            }
            self.visited_entry_count += 1;
            if let Ok(entry) = entry {
                entries.push(entry);
            }
        }
        entries.sort_by_key(|entry| entry.path());

        for entry in entries {
            if self.collected.len() >= self.limits.max_files {
                self.truncated = true;
                return Ok(());
            }
            let path = entry.path();
            let Ok(metadata) = fs::symlink_metadata(&path) else {
                continue;
            };
            if metadata.file_type().is_symlink() {
                let Ok(canonical_target) = path.canonicalize_simplified() else {
                    continue;
                };
                // Alias spelling may be preserved, but selecting a directory
                // never grants access to targets outside that directory.
                if !self.is_within_root(&canonical_target) {
                    continue;
                }
                let Ok(target_metadata) = fs::metadata(&canonical_target) else {
                    continue;
                };
                if target_metadata.is_dir() {
                    if is_ignored_project_scan_directory(&path)
                        || is_ignored_project_scan_directory(&canonical_target)
                    {
                        continue;
                    }
                    let recurse_path = if self.follow_symlinks {
                        path.as_path()
                    } else {
                        canonical_target.as_path()
                    };
                    let _ = self.collect(recurse_path, supported_extensions);
                } else if target_metadata.is_file()
                    && looks_like_supported_structure_file(
                        if self.follow_symlinks {
                            path.as_path()
                        } else {
                            canonical_target.as_path()
                        },
                        supported_extensions,
                    )
                {
                    self.collected.insert(if self.follow_symlinks {
                        path
                    } else {
                        canonical_target
                    });
                }
                continue;
            }
            if metadata.is_dir() {
                if is_ignored_project_scan_directory(&path) {
                    continue;
                }
                let _ = self.collect(&path, supported_extensions);
                continue;
            }
            if metadata.is_file()
                && looks_like_supported_structure_file(&path, supported_extensions)
            {
                if let Ok(canonical_file) = path.canonicalize_simplified() {
                    if self.is_within_root(&canonical_file) {
                        self.collected.insert(if self.follow_symlinks {
                            path
                        } else {
                            canonical_file
                        });
                    }
                }
            }
        }
        Ok(())
    }

    fn is_within_root(&self, path: &Path) -> bool {
        self.root_boundary
            .as_ref()
            .is_some_and(|root| path.starts_with(root))
    }

    fn into_paths(self) -> Vec<PathBuf> {
        self.collected.into_iter().collect()
    }

    fn into_outcome(self) -> ProjectStructureScanOutcome {
        ProjectStructureScanOutcome {
            paths: self.collected.into_iter().collect(),
            truncated: self.truncated,
            scanned_entries: self.visited_entry_count,
            scanned_directories: self.visited_count.min(self.limits.max_directories),
        }
    }
}

fn is_ignored_project_scan_directory(path: &Path) -> bool {
    if matches!(
        path.file_name().and_then(|value| value.to_str()),
        Some(".git" | ".hg" | ".svn" | ".venv" | "__pycache__" | "node_modules")
    ) {
        return true;
    }
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "app" | "bundle" | "framework" | "plugin" | "kext" | "xcarchive" | "dsym"
            )
        })
}

fn looks_like_supported_structure_file(
    path: &std::path::Path,
    supported_extensions: &BTreeSet<String>,
) -> bool {
    let extension = structure_path_extension(path);
    supported_extensions.contains(&extension)
}

#[cfg(target_os = "macos")]
fn sync_viewer_preferences_macos(preferences: &ViewerPreferences) -> Result<(), String> {
    use cocoa::base::{id, NO, YES};
    use objc::{class, msg_send, sel, sel_impl};

    unsafe {
        let defaults: id = msg_send![class!(NSUserDefaults), standardUserDefaults];
        set_defaults_string(defaults, "viewerTheme", &preferences.theme)?;
        set_defaults_string(
            defaults,
            "viewerCanvasBackground",
            &preferences.canvas_background,
        )?;
        set_defaults_string(
            defaults,
            "structureRendererMode",
            &preferences.renderer_mode,
        )?;
        set_defaults_string(defaults, "molstarStyle", &preferences.molstar_style)?;
        set_defaults_string(
            defaults,
            "themeLightAccent",
            &preferences.theme_light_accent,
        )?;
        set_defaults_string(
            defaults,
            "themeLightBackground",
            &preferences.theme_light_background,
        )?;
        set_defaults_string(
            defaults,
            "themeLightForeground",
            &preferences.theme_light_foreground,
        )?;
        set_defaults_string(
            defaults,
            "themeLightUiFont",
            &preferences.theme_light_ui_font,
        )?;
        set_defaults_string(
            defaults,
            "themeLightEditorFont",
            &preferences.theme_light_editor_font,
        )?;
        set_defaults_double(
            defaults,
            "themeLightTranslucent",
            preferences.theme_light_translucent,
        )?;
        set_defaults_double(
            defaults,
            "themeLightContrast",
            preferences.theme_light_contrast,
        )?;
        set_defaults_string(defaults, "themeDarkAccent", &preferences.theme_dark_accent)?;
        set_defaults_string(
            defaults,
            "themeDarkBackground",
            &preferences.theme_dark_background,
        )?;
        set_defaults_string(
            defaults,
            "themeDarkForeground",
            &preferences.theme_dark_foreground,
        )?;
        set_defaults_string(defaults, "themeDarkUiFont", &preferences.theme_dark_ui_font)?;
        set_defaults_string(
            defaults,
            "themeDarkEditorFont",
            &preferences.theme_dark_editor_font,
        )?;
        set_defaults_double(
            defaults,
            "themeDarkTranslucent",
            preferences.theme_dark_translucent,
        )?;
        set_defaults_double(
            defaults,
            "themeDarkContrast",
            preferences.theme_dark_contrast,
        )?;

        let transparent_key = autoreleased_nsstring("useTransparentPreviewBackground")?;
        let transparent_value = if preferences.resolved_transparent_background() {
            YES
        } else {
            NO
        };
        let _: () = msg_send![defaults, setBool: transparent_value forKey: transparent_key];
        // Quick Look reads these per format before choosing the molecule grid.
        for (key, enabled) in preferences.viewer_defaults.quick_look_grid_support() {
            let key = autoreleased_nsstring(key)?;
            let value = if enabled { YES } else { NO };
            let _: () = msg_send![defaults, setBool: value forKey: key];
        }
        let _: () = msg_send![defaults, synchronize];
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn set_defaults_double(defaults: cocoa::base::id, key: &str, value: f64) -> Result<(), String> {
    use objc::{msg_send, sel, sel_impl};

    unsafe {
        let key = autoreleased_nsstring(key)?;
        let _: () = msg_send![defaults, setDouble: value forKey: key];
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn set_defaults_string(defaults: cocoa::base::id, key: &str, value: &str) -> Result<(), String> {
    use objc::{msg_send, sel, sel_impl};

    unsafe {
        let key = autoreleased_nsstring(key)?;
        let value = autoreleased_nsstring(value)?;
        let _: () = msg_send![defaults, setObject: value forKey: key];
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn autoreleased_nsstring(value: &str) -> Result<cocoa::base::id, String> {
    use cocoa::base::id;
    use objc::{class, msg_send, sel, sel_impl};

    let c_value = CString::new(value).map_err(|_| format!("invalid NSString value: {value}"))?;
    unsafe {
        let string: id = msg_send![class!(NSString), alloc];
        let string: id = msg_send![string, initWithUTF8String: c_value.as_ptr()];
        if string.is_null() {
            return Err("failed to allocate NSString".into());
        }
        let string: id = msg_send![string, autorelease];
        Ok(string)
    }
}

#[cfg(target_os = "macos")]
fn pick_open_targets_macos<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<Vec<String>, String> {
    use cocoa::appkit::{NSApp, NSModalResponse, NSOpenPanel, NSSavePanel};
    use cocoa::base::{id, nil, NO, YES};
    use objc::{class, msg_send, sel, sel_impl};
    use std::ffi::CStr;
    use std::os::raw::c_char;

    let (sender, receiver) = mpsc::channel();
    app.run_on_main_thread(move || unsafe {
        let panel: id = NSOpenPanel::openPanel(nil);
        panel.setCanChooseFiles_(YES);
        panel.setCanChooseDirectories_(YES);
        panel.setAllowsMultipleSelection_(YES);
        panel.setCanCreateDirectories(NO);
        panel.setResolvesAliases_(YES);

        let title: id = msg_send![class!(NSString), alloc];
        let title: id = msg_send![title, initWithUTF8String: c"Open Structures".as_ptr()];
        let _: () = msg_send![panel, setTitle: title];

        let response: NSModalResponse = panel.runModal();
        if response != NSModalResponse::NSModalResponseOk {
            let _ = sender.send(Ok(Vec::new()));
            return;
        }

        let urls: id = panel.URLs();
        let count: usize = msg_send![urls, count];
        let mut paths = Vec::with_capacity(count);
        for index in 0..count {
            let url: id = msg_send![urls, objectAtIndex: index];
            let path_value: id = msg_send![url, path];
            let utf8: *const c_char = msg_send![path_value, UTF8String];
            if !utf8.is_null() {
                paths.push(CStr::from_ptr(utf8).to_string_lossy().into_owned());
            }
        }
        let _: id = msg_send![title, autorelease];
        let _: id = msg_send![NSApp(), activateIgnoringOtherApps: YES];
        let _ = sender.send(Ok(paths));
    })
    .map_err(|err| err.to_string())?;

    receiver.recv().map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{
        bundled_conformer_python_candidates_from_executable, classify_open_paths_blocking,
        conformer_python_candidates, conformer_python_status_candidates,
        expand_open_document_paths, expand_open_targets, expand_project_structure_targets,
        generate_3d_conformer_impl, generated_conformer_title,
        list_project_structure_files_blocking, list_project_structure_files_blocking_with_limits,
        looks_like_supported_structure_file, normalize_inline_structure_extension,
        open_text_structure_for_window_label, open_with_provisional_claim,
        open_with_provisional_read_claims, read_sdf_file_with_limit,
        release_cancelled_open_runtime, smiles_from_sheet_data, supported_open_target_extensions,
        write_collection_with_provisional_claim, CollectionWriteTarget, ConformerGenerationRequest,
        ProjectStructureScan, ProjectStructureScanLimits, TextStructureRequest,
    };
    #[cfg(unix)]
    use super::{copy_file_atomically, write_text_atomically};
    use crate::menu::OpenDocumentRegistry;
    use crate::preview::grid_store::GridRuntimeRegistry;
    use crate::preview::runtime::{ViewerDocument, ViewerPreferences};
    use crate::preview::runtime_utils::SimplifiedCanonicalize;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::path::Path;
    use tauri::Manager;

    fn viewer_preferences() -> ViewerPreferences {
        ViewerPreferences {
            theme: "auto".to_string(),
            canvas_background: "auto".to_string(),
            renderer_mode: "auto".to_string(),
            molstar_style: "illustrative".to_string(),
            desktop_preview_limit_mib: 1024,
            theme_light_accent: "#AF52DE".to_string(),
            theme_light_background: "#FFFFFF".to_string(),
            theme_light_foreground: "#0D0D0D".to_string(),
            theme_light_ui_font: "-apple-system-body".to_string(),
            theme_light_editor_font: "-apple-system-body".to_string(),
            theme_light_translucent: 10.0,
            theme_light_contrast: 20.0,
            theme_dark_accent: "#AF52DE".to_string(),
            theme_dark_background: "#111111".to_string(),
            theme_dark_foreground: "#FCFCFC".to_string(),
            theme_dark_ui_font: "-apple-system-body".to_string(),
            theme_dark_editor_font: "-apple-system-body".to_string(),
            theme_dark_translucent: 20.0,
            theme_dark_contrast: 16.0,
            viewer_defaults: Default::default(),
        }
    }

    #[test]
    fn failed_open_releases_its_provisional_claim() {
        let registry = OpenDocumentRegistry::default();
        let path = Path::new("/tmp/burette-failed-open.sdf");

        let error = open_with_provisional_claim(&registry, "main", path, 7, None, |_| {
            Err::<ViewerDocument, _>("parse failed".to_string())
        })
        .expect_err("the simulated open should fail");
        assert_eq!(error, "parse failed");

        registry
            .with_write_permit("workspace", path, None, || Ok(()))
            .expect("a failed open must release its provisional claim");
    }

    #[test]
    fn combined_read_claims_block_writes_then_release_on_success() {
        let registry = OpenDocumentRegistry::default();
        let path = Path::new("/tmp/burette-combined-read.sdf");

        open_with_provisional_read_claims(&registry, "main", &[path.into()], 7, || {
            assert!(registry
                .with_write_permit("workspace", path, None, || Ok(()))
                .is_err());
            Ok(())
        })
        .expect("combined read should succeed");

        registry
            .with_write_permit("workspace", path, None, || Ok(()))
            .expect("a successful virtual result must release its source claims");
    }

    #[test]
    fn failed_combined_read_releases_its_source_claims() {
        let registry = OpenDocumentRegistry::default();
        let path = Path::new("/tmp/burette-failed-combined-read.sdf");

        let error = open_with_provisional_read_claims(&registry, "main", &[path.into()], 7, || {
            Err::<(), _>("combine failed".to_string())
        })
        .expect_err("the simulated combined read should fail");
        assert_eq!(error, "combine failed");

        registry
            .with_write_permit("workspace", path, None, || Ok(()))
            .expect("a failed virtual result must release its source claims");
    }

    #[test]
    fn collection_write_claim_blocks_cross_window_overwrite() {
        let registry = OpenDocumentRegistry::default();
        let path = Path::new("/tmp/burette-collection-write.sdf");

        let ((), claim_id) = write_collection_with_provisional_claim(
            &registry,
            "main",
            path,
            7,
            CollectionWriteTarget::ExistingOrNew,
            || Ok(()),
        )
        .expect("collection write should succeed");
        let claim_id = claim_id.expect("new collection should retain an open claim");
        assert!(registry
            .with_write_permit("workspace", path, None, || Ok(()))
            .is_err());
        registry
            .abort_open_claim("main", &claim_id)
            .expect("release test claim");

        registry
            .with_write_permit("workspace", path, None, || Ok(()))
            .expect("the released collection destination may be reused");
    }

    #[test]
    fn failed_collection_write_releases_its_provisional_claim() {
        let registry = OpenDocumentRegistry::default();
        let path = Path::new("/tmp/burette-failed-collection-write.sdf");

        let error = write_collection_with_provisional_claim(
            &registry,
            "main",
            path,
            7,
            CollectionWriteTarget::ExistingOrNew,
            || Err::<(), _>("write failed".to_string()),
        )
        .expect_err("the simulated collection write should fail");
        assert_eq!(error, "write failed");

        registry
            .with_write_permit("workspace", path, None, || Ok(()))
            .expect("a failed collection write must release its provisional claim");
    }

    #[test]
    fn bounded_sdf_read_enforces_the_actual_byte_limit() {
        let root =
            std::env::temp_dir().join(format!("burette-bounded-sdf-read-{}", uuid::Uuid::new_v4()));
        let path = root.join("combined.sdf");
        fs::create_dir_all(&root).expect("create test directory");
        fs::write(&path, b"12345").expect("write SDF source");

        let error = read_sdf_file_with_limit(&path, 4).expect_err("source must exceed the limit");

        assert!(error.contains("larger than"));
        fs::remove_file(path).expect("remove SDF source");
        fs::remove_dir(root).expect("remove test directory");
    }

    fn mock_app_with_grid_registry() -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        app.manage(GridRuntimeRegistry::default());
        app
    }

    #[test]
    fn cancelled_grid_result_releases_ingestion_after_the_last_claim() {
        use crate::commands::source_editing::OpenedSourceRegistry;
        use crate::preview::grid_store::build_grid_store;
        use std::sync::atomic::Ordering;

        for source_editable in [true, false] {
            let root = std::env::temp_dir()
                .join(format!("burette-cancelled-grid-{}", uuid::Uuid::new_v4()));
            let runtime = root.join("runtime");
            fs::create_dir_all(&runtime).unwrap();
            let root = root.canonicalize_simplified().unwrap();
            let runtime = root.join("runtime");
            let path = root.join("source.smi");
            let document_id = crate::preview::runtime_utils::stable_id(&path);
            let runtime_id = crate::windows::runtime_document_id("main", &document_id);
            let claims = OpenDocumentRegistry::default();
            let sources = OpenedSourceRegistry::default();
            let grids = GridRuntimeRegistry::default();
            let first = claims
                .begin_provisional_open("main", &path, 0)
                .unwrap()
                .unwrap();
            let second = claims
                .begin_provisional_open("main", &path, 0)
                .unwrap()
                .unwrap();
            let epoch =
                source_editable.then(|| sources.registration_epoch(&document_id, "main").unwrap());
            if let Some(epoch) = epoch {
                claims
                    .bind_open_claim_source_epoch("main", &first, epoch)
                    .unwrap();
                claims
                    .bind_open_claim_source_epoch("main", &second, epoch)
                    .unwrap();
                sources
                    .register_if_epoch(
                        document_id.clone(),
                        "main".into(),
                        path.clone(),
                        "structure",
                        epoch,
                    )
                    .unwrap();
            }
            for claim in [&first, &second] {
                claims
                    .bind_open_claim_runtime_path("main", claim, Some(&runtime.join("index.html")))
                    .unwrap();
            }
            let grid = build_grid_store(&runtime, "smi", b"CC Ethane\n")
                .unwrap()
                .unwrap();
            let cancelled = grid.cancel_token.clone();
            grids
                .register(
                    &runtime_id,
                    grid.database_path,
                    grid.summary.format,
                    grid.cancel_token,
                    grid.ingest_worker,
                )
                .unwrap();
            let lease = grids.acquire_snapshot_lease(&runtime_id).unwrap();
            let abort = |claim: &str| {
                claims.abort_open_claim_with_cleanup("main", claim, |path, epoch, runtime_path| {
                    release_cancelled_open_runtime(
                        &sources,
                        &grids,
                        "main",
                        path,
                        epoch,
                        runtime_path,
                    )
                })
            };
            abort(&first).unwrap();
            assert!(!cancelled.load(Ordering::Relaxed));
            abort(&second).unwrap();
            assert!(cancelled.load(Ordering::Relaxed));
            assert!(grids.acquire_snapshot_lease(&runtime_id).is_err());
            assert!(
                lease.database_path_for_freeze().is_file(),
                "a compute snapshot still pins its exact files"
            );
            drop(lease);
            let _ = fs::remove_dir_all(root);
        }
    }

    #[test]
    fn stale_cancelled_grid_result_preserves_a_new_runtime_at_the_same_document_id() {
        use crate::commands::source_editing::OpenedSourceRegistry;
        use crate::preview::grid_store::build_grid_store;
        use std::sync::atomic::Ordering;

        let root =
            std::env::temp_dir().join(format!("burette-reopened-grid-{}", uuid::Uuid::new_v4()));
        let current_runtime = root.join("current-runtime");
        fs::create_dir_all(&current_runtime).unwrap();
        let source = root.join("source.smi");
        let document_id = crate::preview::runtime_utils::stable_id(&source);
        let runtime_id = crate::windows::runtime_document_id("main", &document_id);
        let sources = OpenedSourceRegistry::default();
        let epoch = sources.registration_epoch(&document_id, "main").unwrap();
        sources
            .register_if_epoch(
                document_id.clone(),
                "main".into(),
                source.clone(),
                "structure",
                epoch,
            )
            .unwrap();
        let grids = GridRuntimeRegistry::default();
        let grid = build_grid_store(&current_runtime, "smi", b"CCC Propane\n")
            .unwrap()
            .unwrap();
        let cancelled = grid.cancel_token.clone();
        grids
            .register(
                &runtime_id,
                grid.database_path,
                grid.summary.format,
                grid.cancel_token,
                grid.ingest_worker,
            )
            .unwrap();
        release_cancelled_open_runtime(
            &sources,
            &grids,
            "main",
            &source,
            Some(epoch),
            Some(&root.join("old-runtime/index.html")),
        )
        .unwrap();
        assert!(!cancelled.load(Ordering::Relaxed));
        assert!(grids.acquire_snapshot_lease(&runtime_id).is_ok());
        assert_eq!(
            sources.registration_epoch(&document_id, "main").unwrap(),
            epoch
        );
        grids.unregister(&runtime_id).unwrap();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn generated_conformer_title_adds_3d_suffix() {
        assert_eq!(generated_conformer_title("molecule.sdf"), "molecule-3d.sdf");
        assert_eq!(generated_conformer_title("Ligand A.mol"), "Ligand-A-3d.sdf");
    }

    #[test]
    fn conformer_python_candidates_include_default_python_names() {
        let candidates = conformer_python_candidates();
        assert!(candidates
            .iter()
            .any(|candidate| candidate.label == "python3"));
        assert!(candidates
            .iter()
            .any(|candidate| candidate.label == "python"));
    }

    #[test]
    fn legacy_conformer_endpoint_accepts_rdkit_and_retired_engine_name() {
        for engine in [None, Some("rdkit"), Some("datamol"), Some(" Datamol ")] {
            let request: ConformerGenerationRequest = serde_json::from_value(serde_json::json!({
                "title": "test.smi", "extension": "smi", "text": "", "engine": engine
            }))
            .unwrap();
            // Accepted engine names reach structure validation without probing Python.
            assert_eq!(
                generate_3d_conformer_impl(request).unwrap_err(),
                "Draw a molecule first"
            );
        }
        let request: ConformerGenerationRequest = serde_json::from_value(serde_json::json!({
            "title": "test.smi", "extension": "smi", "text": "CC", "engine": "metal"
        }))
        .unwrap();
        assert_eq!(
            generate_3d_conformer_impl(request).unwrap_err(),
            "This legacy conformer endpoint supports RDKit only; use native compute for Metal."
        );
    }

    #[test]
    fn bundled_conformer_python_candidate_uses_runtime_site_packages() {
        let directory =
            std::env::temp_dir().join(format!("burette-conformer-python-{}", uuid::Uuid::new_v4()));
        let contents = directory.join("Burette.app").join("Contents");
        let resources = contents.join("Resources");
        let app_executable = contents.join("MacOS").join("burette");
        let python =
            crate::preview::runtime_utils::standalone_python(&resources.join("xyzrender-python"));
        let site_packages = resources
            .join("xyzrender-runtime")
            .join("lib")
            .join("python3.13")
            .join("site-packages");
        fs::create_dir_all(app_executable.parent().expect("app executable parent")).unwrap();
        fs::create_dir_all(python.parent().expect("python parent")).unwrap();
        fs::create_dir_all(&site_packages).unwrap();
        fs::write(&app_executable, "").unwrap();
        fs::write(&python, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = fs::metadata(&python).unwrap().permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(&python, permissions).unwrap();
        }

        let candidates = bundled_conformer_python_candidates_from_executable(&app_executable);

        assert!(candidates.iter().any(|candidate| {
            candidate.command == python.to_string_lossy()
                && candidate.envs.iter().any(|(key, value)| {
                    key == "PYTHONPATH" && value == &site_packages.to_string_lossy().to_string()
                })
                && candidate
                    .envs
                    .iter()
                    .any(|(key, value)| key == "PYTHONNOUSERSITE" && value == "1")
                && candidate
                    .envs
                    .iter()
                    .any(|(key, value)| key == "PYTHONDONTWRITEBYTECODE" && value == "1")
        }));
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn conformer_python_status_candidates_skip_uvx_from_python_probe() {
        let status_candidates = conformer_python_status_candidates();
        assert!(status_candidates.iter().all(|candidate| !(candidate
            .args
            .first()
            .map(String::as_str)
            == Some("--from")
            && candidate.args.last().map(String::as_str) == Some("python"))));
    }

    #[test]
    fn recognizes_supported_structure_files() {
        let supported_extensions =
            supported_open_target_extensions().expect("supported extensions should load");
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("mini.pdb"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("mini.cif"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("mini.sdf"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("caffeine.com"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("caffeine.psi4"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("ligand.mae.gz"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("system.cms"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("mn-h2.log"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("MassSpecGymID0075191.ms"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("candidate.magma"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("notes.txt"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("plot.png"),
            &supported_extensions
        ));
        assert!(looks_like_supported_structure_file(
            std::path::Path::new("SHA256SUMS"),
            &supported_extensions
        ));
    }

    #[test]
    fn classifies_open_paths_without_expanding_directories() {
        let root = std::env::temp_dir().join(format!(
            "burette-classify-open-paths-{}",
            std::process::id()
        ));
        let nested = root.join("nested");
        let pdb = root.join("mini.pdb");
        fs::create_dir_all(&nested).unwrap();
        fs::write(&pdb, "HEADER TEST\n").unwrap();

        let classified = classify_open_paths_blocking(vec![
            pdb.to_string_lossy().to_string(),
            nested.to_string_lossy().to_string(),
            root.join("missing.pdb").to_string_lossy().to_string(),
        ]);

        assert_eq!(
            classified.files,
            vec![pdb
                .canonicalize_simplified()
                .unwrap()
                .to_string_lossy()
                .to_string()]
        );
        assert_eq!(
            classified.directories,
            vec![nested
                .canonicalize_simplified()
                .unwrap()
                .to_string_lossy()
                .to_string()]
        );
        assert_eq!(classified.errors.len(), 1);
        assert!(classified.errors[0].contains("missing.pdb"));

        fs::remove_file(pdb).unwrap();
        fs::remove_dir(nested).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn grid_card_hydrogen_controls_use_pool_without_dropping_other_controls() {
        use super::{prepare_xyzrender_card_batch_request, XyzrenderSheetRenderBatchItemRequest};
        let root = std::env::temp_dir().join(format!("burette-card-pool-{}", uuid::Uuid::new_v4()));
        let cases = [
            (serde_json::Value::Null, true),
            (serde_json::json!({ "displayHydrogens": "none" }), true),
            (serde_json::json!({ "displayHydrogens": "auto" }), true),
            (serde_json::json!({ "displayHydrogens": "all" }), true),
            (
                serde_json::json!({ "displayHydrogens": "all", "atomScale": 0.8 }),
                false,
            ),
            (serde_json::json!({ "transparentBackground": false }), false),
        ];
        for (controls, pooled) in cases {
            let item: XyzrenderSheetRenderBatchItemRequest =
                serde_json::from_value(serde_json::json!({
                    "id": "card", "path": "collection.smi", "preset": "default",
                    "controls": controls, "inputDataBase64": "Q0MK", "inputExtension": "smi",
                    "cacheScope": "grid-card"
                }))
                .unwrap();
            let prepared = prepare_xyzrender_card_batch_request(&item, &root, None);
            assert_eq!(prepared.is_some(), pooled);
            if let Some(prepared) = prepared {
                let prepared = prepared.unwrap();
                assert_eq!(prepared.direct_smiles.as_deref(), Some("CC"));
                assert_eq!(
                    serde_json::to_value(prepared.controls).unwrap(),
                    serde_json::to_value(&item.request.controls).unwrap(),
                );
            }
        }
        for extra in [
            serde_json::json!({"preset": "custom"}),
            serde_json::json!({"orientationRef": "reference"}),
        ] {
            let mut input = serde_json::json!({
                "id": "card", "path": "collection.smi", "controls": {"displayHydrogens": "none"},
                "inputDataBase64": "Q0MK", "inputExtension": "smi"
            });
            input
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let item = serde_json::from_value(input).unwrap();
            assert!(prepare_xyzrender_card_batch_request(&item, &root, None).is_none());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_corrupt_maestro_sheet_inputs_before_renderer_fallback() {
        let root =
            std::env::temp_dir().join(format!("burette-sheet-gzip-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("corrupt.mae.gz");
        fs::write(&path, b"not gzip").unwrap();
        for (inline, extension) in [(false, "maegz"), (true, "maegz"), (true, " .MAE.GZ ")] {
            let request = super::XyzrenderSheetRenderRequest {
                path: path.to_string_lossy().to_string(),
                preset: None,
                controls: None,
                input_data_base64: inline.then(|| {
                    base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b"not gzip")
                }),
                input_extension: Some(extension.to_string()),
                orientation_ref: None,
                cache_scope: None,
            };
            let error = super::render_xyzrender_sheet_item_blocking(
                root.join(format!("output-{inline}")),
                None,
                request,
            )
            .unwrap_err();
            assert!(
                error.contains("Cannot decompress Maestro preview"),
                "{error}"
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn normalizes_inline_smiles_for_xyzrender_sheet_items() {
        assert_eq!(
            normalize_inline_structure_extension(
                Some("smiles"),
                std::path::Path::new("molecules.csv")
            )
            .unwrap(),
            "smi"
        );
        assert_eq!(
            normalize_inline_structure_extension(Some(".smi"), std::path::Path::new("row.csv"))
                .unwrap(),
            "smi"
        );
        assert_eq!(
            smiles_from_sheet_data(b"SMILES name\n\nc1ccccc1 benzene\n").unwrap(),
            "c1ccccc1"
        );
    }

    #[test]
    fn merges_csv_collections_without_duplicate_headers() {
        let merged = super::merge_collection_text(
            super::CollectionFamily::Csv,
            &[
                "smiles,name\nCCO,ethanol\n",
                "smiles,name\nc1ccccc1,benzene\n",
                "\nsmiles,name\nCCN,ethylamine\n",
            ],
        )
        .expect("matching CSV headers should merge");

        assert_eq!(
            merged,
            "smiles,name\nCCO,ethanol\nc1ccccc1,benzene\nCCN,ethylamine\n"
        );
        assert_eq!(merged.matches("smiles,name").count(), 1);
    }

    #[test]
    fn rejects_collection_merge_with_mismatched_delimited_headers() {
        let error = super::merge_collection_text(
            super::CollectionFamily::Csv,
            &["smiles,name\nCCO,ethanol\n", "name,smiles\nwater,O\n"],
        )
        .expect_err("reordered CSV columns should fail closed");

        assert!(error.contains("same columns in the same order"));
    }

    #[test]
    fn replaces_one_csv_structure_without_changing_the_collection_schema() {
        let source = concat!(
            "SMILES,Molecule_Name,score,flag\r\n",
            "CCO,First,1.25,true\r\n",
            "c1ccccc1,\"Second, lead\",2.5,false\r\n",
        );

        let updated =
            super::replace_delimited_collection_cell_text(source, ',', 2, "SMILES", "CC(=O)O")
                .expect("the edited structure should replace its source CSV cell");

        assert_eq!(
            updated,
            concat!(
                "SMILES,Molecule_Name,score,flag\r\n",
                "CCO,First,1.25,true\r\n",
                "CC(=O)O,\"Second, lead\",2.5,false\r\n",
            )
        );
    }

    #[test]
    fn sdf_collection_merge_uses_record_delimiter_lines() {
        let merged = super::merge_collection_text(
            super::CollectionFamily::Sdf,
            &[
                "First\nM  END\n> <NOTE>\nprice $$$$ marker\n\n$$$$\n",
                "Second\nM  END\n$$$$\n",
            ],
        )
        .expect("inline dollar text is not an SDF record separator");

        assert_eq!(merged.matches("\n$$$$").count(), 2);
        assert!(merged.contains("price $$$$ marker"));
    }

    #[test]
    fn opens_inline_single_sdf_as_grid_when_explicitly_requested() {
        let app = mock_app_with_grid_registry();
        let mut preferences = viewer_preferences();
        preferences.renderer_mode = "grid2d".to_string();

        let document = open_text_structure_for_window_label(
            app.handle(),
            crate::windows::MAIN_WINDOW_LABEL,
            TextStructureRequest {
                title: "molecule.sdf".to_string(),
                extension: "sdf".to_string(),
                text: concat!(
                    "Molecule sketch\n",
                    "\n",
                    "\n",
                    "  3  2  0  0  0  0  0  0  0  0999 V2000\n",
                    "   10.3881   -6.0500    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n",
                    "   11.2541   -5.5500    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n",
                    "    9.5221   -5.5500    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n",
                    "  1  2  1  0     0  0\n",
                    "  1  3  1  0     0  0\n",
                    "M  END\n",
                    "$$$$\n",
                )
                .to_string(),
            },
            preferences,
            Some(super::ViewerReloadOptions {
                renderer_view_state: None,
                xyzrender_orientation_ref: None,
                xyzrender_preset: None,
                xyzrender_controls: None,
                active_model: None,
                sdf_collection_spread_cells: None,
            }),
        )
        .expect("explicit grid Ketcher SDF should open");

        let value = serde_json::to_value(document).expect("document should serialize");
        assert_eq!(value["renderer"], "grid2d");
        assert!(
            Path::new(
                value["runtimePath"]
                    .as_str()
                    .expect("runtime path should be present")
            )
            .is_file(),
            "grid runtime HTML should be created"
        );
    }

    #[test]
    fn expands_directories_into_supported_files() {
        let root =
            std::env::temp_dir().join(format!("burette-open-targets-{}", std::process::id()));
        let nested = root.join("nested");
        fs::create_dir_all(&nested).unwrap();
        let pdb = root.join("mini.pdb");
        let cif = nested.join("mini.cif");
        let input = nested.join("caffeine.com");
        let log = root.join("mn-h2.log");
        let spectrum = nested.join("MassSpecGymID0075191.ms");
        let txt = nested.join("notes.txt");
        fs::write(&pdb, "HEADER TEST\n").unwrap();
        fs::write(&cif, "data_test\n").unwrap();
        fs::write(&input, "%chk=test\n").unwrap();
        fs::write(&log, "SCF DONE\n").unwrap();
        fs::write(
            &spectrum,
            ">compound MassSpecGymID0075191\n>ms2peaks\n100 42\n",
        )
        .unwrap();
        fs::write(&txt, "ignore\n").unwrap();

        let canonical_root = root.canonicalize_simplified().unwrap();
        let expanded = expand_open_targets(root.clone()).unwrap();
        assert_eq!(
            expanded,
            vec![
                canonical_root.join("mini.pdb"),
                canonical_root.join("mn-h2.log"),
                canonical_root
                    .join("nested")
                    .join("MassSpecGymID0075191.ms"),
                canonical_root.join("nested").join("caffeine.com"),
                canonical_root.join("nested").join("mini.cif"),
                canonical_root.join("nested").join("notes.txt")
            ]
        );

        fs::remove_file(txt).unwrap();
        fs::remove_file(spectrum).unwrap();
        fs::remove_file(log).unwrap();
        fs::remove_file(cif).unwrap();
        fs::remove_file(input).unwrap();
        fs::remove_file(pdb).unwrap();
        fs::remove_dir(nested).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn deduplicates_overlapping_open_document_inputs() {
        let root = std::env::temp_dir().join(format!(
            "burette-open-targets-overlap-{}",
            std::process::id()
        ));
        let nested = root.join("nested");
        fs::create_dir_all(&nested).unwrap();
        let pdb = nested.join("mini.pdb");
        fs::write(&pdb, "HEADER TEST\n").unwrap();

        let canonical_pdb = pdb.canonicalize_simplified().unwrap();
        let (expanded, errors) = expand_open_document_paths(vec![
            root.to_string_lossy().to_string(),
            nested.to_string_lossy().to_string(),
            pdb.to_string_lossy().to_string(),
        ]);
        assert_eq!(expanded, vec![canonical_pdb]);
        assert!(errors.is_empty());

        fs::remove_file(pdb).unwrap();
        fs::remove_dir(nested).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn desmond_pointer_claim_uses_cms_identity_and_cancel_invalidates_source() {
        use crate::commands::source_editing::OpenedSourceRegistry;
        let root =
            std::env::temp_dir().join(format!("burette-desmond-claim-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("run_trj")).unwrap();
        fs::write(root.join("run-out.cms"), b"cms").unwrap();
        fs::write(root.join("run_trj/clickme.dtr"), b"").unwrap();
        let cms = root.join("run-out.cms").canonicalize_simplified().unwrap();
        let pointer = root.join("run_trj/clickme.dtr");
        let (paths, errors) = expand_open_document_paths(vec![
            pointer.to_string_lossy().into_owned(),
            cms.to_string_lossy().into_owned(),
        ]);
        assert_eq!(paths, vec![cms.clone()]);
        assert!(errors.is_empty());
        // CMS still resolves the trajectory pointer: normalizing ownership does
        // not remove the coordinate/segment source used by the runtime.
        assert!(super::companion_paths_for_open_path(&cms, "cms")
            .contains(&pointer.canonicalize_simplified().unwrap()));
        let sources = OpenedSourceRegistry::default();
        let claims = OpenDocumentRegistry::default();
        let id = crate::preview::runtime_utils::stable_id(&cms);
        let mut captured_epoch = None;
        let document =
            open_with_provisional_claim(&claims, "main", &paths[0], 0, Some(&sources), |epoch| {
                captured_epoch = epoch;
                assert!(sources.register_if_epoch(
                    id.clone(),
                    "main".into(),
                    cms.clone(),
                    "structure",
                    epoch.unwrap()
                )?);
                ViewerDocument::deferred_file(cms.clone(), &viewer_preferences())
            })
            .unwrap();
        let value = serde_json::to_value(document).unwrap();
        assert_eq!(value["id"], id);
        let claim = value["openClaimId"].as_str().unwrap();
        claims
            .abort_open_claim_with_cleanup("main", claim, |path, epoch, runtime| {
                release_cancelled_open_runtime(
                    &sources,
                    &GridRuntimeRegistry::default(),
                    "main",
                    path,
                    epoch,
                    runtime,
                )
            })
            .unwrap();
        assert!(!sources
            .register_if_epoch(id, "main".into(), cms, "structure", captured_epoch.unwrap())
            .unwrap());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn lists_project_structure_files_with_metadata() {
        let root =
            std::env::temp_dir().join(format!("burette-project-files-{}", std::process::id()));
        let nested = root.join("nested");
        fs::create_dir_all(&nested).unwrap();
        let pdb = root.join("mini.pdb");
        let csv = root.join("molecules.csv");
        let state_csv = root.join("state.csv");
        let plot = root.join("plot.png");
        let checksums = root.join("SHA256SUMS");
        let cif = nested.join("mini.cif");
        let txt = nested.join("notes.txt");
        fs::write(&pdb, "HEADER TEST\n").unwrap();
        fs::write(&csv, "smiles,name\nCC,ethane\n").unwrap();
        fs::write(&state_csv, "step,energy\n1,-2.5\n").unwrap();
        fs::write(&plot, [0x89, b'P', b'N', b'G']).unwrap();
        fs::write(&checksums, "abc  mini.pdb\n").unwrap();
        fs::write(&cif, "data_test\n").unwrap();
        fs::write(&txt, "ignore\n").unwrap();

        let canonical_root = root.canonicalize_simplified().unwrap();
        let scans = list_project_structure_files_blocking(vec![root.to_string_lossy().to_string()])
            .expect("project files should be listed");
        assert_eq!(scans.len(), 1);
        let scan = &scans[0];
        assert!(!scan.truncated);
        assert_eq!(scan.scanned_directories, 2);
        assert_eq!(scan.scanned_entries, 8);
        assert!(scan.error.is_none());
        let files = &scan.files;
        assert_eq!(files.len(), 7);
        let pdb_file = files.iter().find(|file| file.extension == "pdb").unwrap();
        assert_eq!(
            pdb_file.path,
            canonical_root.join("mini.pdb").to_string_lossy()
        );
        assert_eq!(pdb_file.title, "mini.pdb");
        assert_eq!(pdb_file.renderer, "molstar");
        assert_eq!(pdb_file.byte_count, "HEADER TEST\n".len() as u64);
        let csv_file = files.iter().find(|file| file.extension == "csv").unwrap();
        assert_eq!(
            csv_file.path,
            canonical_root.join("molecules.csv").to_string_lossy()
        );
        assert_eq!(csv_file.title, "molecules.csv");
        assert_eq!(csv_file.renderer, "grid2d");
        assert_eq!(
            files
                .iter()
                .find(|file| file.title == "state.csv")
                .unwrap()
                .renderer,
            "grid2d"
        );
        assert_eq!(
            files
                .iter()
                .find(|file| file.title == "plot.png")
                .unwrap()
                .renderer,
            "image"
        );
        assert_eq!(
            files
                .iter()
                .find(|file| file.title == "SHA256SUMS")
                .unwrap()
                .renderer,
            "text"
        );
        assert_eq!(
            files
                .iter()
                .find(|file| file.title == "notes.txt")
                .unwrap()
                .renderer,
            "text"
        );
        let cif_file = files.iter().find(|file| file.extension == "cif").unwrap();
        assert_eq!(
            cif_file.path,
            canonical_root
                .join("nested")
                .join("mini.cif")
                .to_string_lossy()
        );

        fs::remove_file(txt).unwrap();
        fs::remove_file(cif).unwrap();
        fs::remove_file(checksums).unwrap();
        fs::remove_file(plot).unwrap();
        fs::remove_file(state_csv).unwrap();
        fs::remove_file(csv).unwrap();
        fs::remove_file(pdb).unwrap();
        fs::remove_dir(nested).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn project_structure_scan_reports_partial_root_metadata() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-partial-metadata-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        for index in 0..4 {
            fs::write(root.join(format!("{index}.pdb")), "HEADER TEST\n").unwrap();
        }

        let scans = list_project_structure_files_blocking_with_limits(
            vec![root.to_string_lossy().to_string()],
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 2,
            },
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 16,
            },
            4,
        )
        .expect("bounded project scan should report partial metadata");

        assert_eq!(scans.len(), 1);
        assert!(scans[0].truncated);
        assert_eq!(scans[0].scanned_directories, 1);
        assert_eq!(scans[0].scanned_entries, 2);
        assert_eq!(scans[0].files.len(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_structure_roots_share_one_request_budget() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-shared-budget-{}",
            uuid::Uuid::new_v4()
        ));
        let first = root.join("first");
        let second = root.join("second");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::write(first.join("a.pdb"), "HEADER A\n").unwrap();
        fs::write(second.join("b.pdb"), "HEADER B\n").unwrap();
        fs::write(second.join("c.pdb"), "HEADER C\n").unwrap();

        let scans = list_project_structure_files_blocking_with_limits(
            vec![
                first.to_string_lossy().to_string(),
                second.to_string_lossy().to_string(),
            ],
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 16,
            },
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 2,
            },
            4,
        )
        .expect("project roots should share the request budget");

        assert_eq!(scans.len(), 2);
        assert!(!scans[0].truncated);
        assert!(scans[1].truncated);
        assert_eq!(
            scans.iter().map(|scan| scan.scanned_entries).sum::<usize>(),
            2
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_structure_scan_keeps_scientific_target_directories() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-target-directory-{}",
            uuid::Uuid::new_v4()
        ));
        let target = root.join("target");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("candidate.sdf"), "candidate\n").unwrap();

        let files = expand_project_structure_targets(
            root.clone(),
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 16,
            },
        )
        .expect("scientific target directory should be scanned");

        assert_eq!(
            files,
            vec![root
                .canonicalize_simplified()
                .unwrap()
                .join("target/candidate.sdf")]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_structure_scan_limits_file_count() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-files-limit-{}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        for file_name in ["a.pdb", "b.cif", "c.sdf"] {
            fs::write(root.join(file_name), "structure\n").unwrap();
        }

        let files = expand_project_structure_targets(
            root.clone(),
            ProjectStructureScanLimits {
                max_files: 2,
                max_directories: 16,
                max_entries: 16,
            },
        )
        .expect("bounded project scan should succeed");
        let file_names = files
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().to_string())
            .collect::<Vec<_>>();

        assert_eq!(file_names, vec!["a.pdb", "b.cif"]);
        fs::remove_file(root.join("a.pdb")).unwrap();
        fs::remove_file(root.join("b.cif")).unwrap();
        fs::remove_file(root.join("c.sdf")).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn project_structure_scan_limits_directory_count() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-directory-limit-{}",
            std::process::id()
        ));
        let first = root.join("a-first");
        let second = root.join("b-second");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::write(first.join("inside.pdb"), "HEADER FIRST\n").unwrap();
        fs::write(second.join("inside.cif"), "data_second\n").unwrap();

        let files = expand_project_structure_targets(
            root.clone(),
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 2,
                max_entries: 16,
            },
        )
        .expect("bounded project scan should succeed");
        let file_names = files
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().to_string())
            .collect::<Vec<_>>();

        assert_eq!(file_names, vec!["inside.pdb"]);
        fs::remove_file(first.join("inside.pdb")).unwrap();
        fs::remove_file(second.join("inside.cif")).unwrap();
        fs::remove_dir(first).unwrap();
        fs::remove_dir(second).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn project_structure_scan_skips_metadata_and_build_trees() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-ignored-directories-{}",
            uuid::Uuid::new_v4()
        ));
        let git_objects = root.join(".git").join("objects");
        let node_modules = root.join("node_modules").join("package");
        fs::create_dir_all(&git_objects).unwrap();
        fs::create_dir_all(&node_modules).unwrap();
        fs::write(root.join("visible.pdb"), "HEADER VISIBLE\n").unwrap();
        fs::write(git_objects.join("hidden.pdb"), "HEADER HIDDEN\n").unwrap();
        fs::write(node_modules.join("hidden.cif"), "data_hidden\n").unwrap();

        let files = expand_project_structure_targets(
            root.clone(),
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 32,
            },
        )
        .expect("metadata directories should be skipped");

        assert_eq!(
            files,
            vec![root.canonicalize_simplified().unwrap().join("visible.pdb")]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_structure_scan_limits_directory_entries() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-entry-limit-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        for index in 0..8 {
            fs::write(root.join(format!("note-{index}.unsupported")), "ignore\n").unwrap();
        }
        let supported_extensions =
            supported_open_target_extensions().expect("supported extensions should load");
        let mut scan = ProjectStructureScan::new(ProjectStructureScanLimits {
            max_files: 16,
            max_directories: 16,
            max_entries: 2,
        });

        scan.collect(&root, &supported_extensions)
            .expect("entry-limited scan should complete");

        assert!(scan.truncated);
        assert_eq!(scan.visited_entry_count, 2);
        assert!(scan.collected.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_structure_scan_skips_platform_package_directories() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-package-directories-{}",
            uuid::Uuid::new_v4()
        ));
        let app_contents = root.join("Archived.app").join("Contents");
        let symbols = root.join("Archived.dSYM").join("Contents");
        fs::create_dir_all(&app_contents).unwrap();
        fs::create_dir_all(&symbols).unwrap();
        fs::write(root.join("visible.pdb"), "HEADER VISIBLE\n").unwrap();
        fs::write(app_contents.join("hidden.pdb"), "HEADER HIDDEN\n").unwrap();
        fs::write(symbols.join("hidden.cif"), "data_hidden\n").unwrap();

        let files = expand_project_structure_targets(
            root.clone(),
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 32,
            },
        )
        .expect("platform package directories should be skipped");

        assert_eq!(
            files,
            vec![root.canonicalize_simplified().unwrap().join("visible.pdb")]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn expands_directories_with_symlink_loops_once() {
        let root =
            std::env::temp_dir().join(format!("burette-open-targets-loop-{}", std::process::id()));
        let nested = root.join("nested");
        let loop_link = nested.join("loop");
        let pdb = root.join("mini.pdb");
        fs::create_dir_all(&nested).unwrap();
        fs::write(&pdb, "HEADER TEST\n").unwrap();
        symlink(&root, &loop_link).unwrap();

        let canonical_root = root.canonicalize_simplified().unwrap();
        let expanded = expand_open_targets(root.clone()).unwrap();
        assert_eq!(expanded, vec![canonical_root.join("mini.pdb")]);

        fs::remove_file(loop_link).unwrap();
        fs::remove_file(pdb).unwrap();
        fs::remove_dir(nested).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn project_scan_does_not_follow_directory_symlinks_outside_selected_root() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-symlink-boundary-{}",
            uuid::Uuid::new_v4()
        ));
        let selected = root.join("selected");
        let outside = root.join("outside");
        let outside_link = selected.join("outside-link");
        fs::create_dir_all(&selected).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(selected.join("inside.pdb"), "HEADER INSIDE\n").unwrap();
        fs::write(outside.join("outside.pdb"), "HEADER OUTSIDE\n").unwrap();
        symlink(&outside, &outside_link).unwrap();

        let files = expand_project_structure_targets(
            selected.clone(),
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 32,
            },
        )
        .expect("selected project root should be scanned");

        assert_eq!(
            files,
            vec![selected
                .canonicalize_simplified()
                .unwrap()
                .join("inside.pdb")]
        );

        fs::remove_file(outside_link).unwrap();
        fs::remove_file(selected.join("inside.pdb")).unwrap();
        fs::remove_file(outside.join("outside.pdb")).unwrap();
        fs::remove_dir(selected).unwrap();
        fs::remove_dir(outside).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn project_scan_rechecks_root_boundary_for_every_canonical_directory() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-canonical-boundary-{}",
            uuid::Uuid::new_v4()
        ));
        let selected = root.join("selected");
        let outside = root.join("outside");
        fs::create_dir_all(&selected).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(selected.join("inside.pdb"), "HEADER INSIDE\n").unwrap();
        fs::write(outside.join("outside.pdb"), "HEADER OUTSIDE\n").unwrap();
        let supported = supported_open_target_extensions().unwrap();
        let mut scan = ProjectStructureScan::new(ProjectStructureScanLimits {
            max_files: 16,
            max_directories: 16,
            max_entries: 32,
        });

        scan.collect(&selected, &supported).unwrap();
        scan.collect(&outside, &supported).unwrap();

        assert_eq!(
            scan.into_paths(),
            vec![selected
                .canonicalize_simplified()
                .unwrap()
                .join("inside.pdb")]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn project_scan_follows_internal_directory_symlinks_without_duplicates() {
        let root = std::env::temp_dir().join(format!(
            "burette-project-internal-symlink-{}",
            uuid::Uuid::new_v4()
        ));
        let selected = root.join("selected");
        let library = selected.join("library");
        let alias = selected.join("library-alias");
        fs::create_dir_all(&library).unwrap();
        fs::write(library.join("inside.pdb"), "HEADER INSIDE\n").unwrap();
        symlink(&library, &alias).unwrap();

        let files = expand_project_structure_targets(
            selected.clone(),
            ProjectStructureScanLimits {
                max_files: 16,
                max_directories: 16,
                max_entries: 32,
            },
        )
        .expect("an internal library alias should remain visible");

        assert_eq!(
            files,
            vec![library
                .canonicalize_simplified()
                .unwrap()
                .join("inside.pdb")]
        );
        fs::remove_file(alias).unwrap();
        fs::remove_file(library.join("inside.pdb")).unwrap();
        fs::remove_dir(library).unwrap();
        fs::remove_dir(selected).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn skips_broken_symlinks_inside_directories() {
        let root = std::env::temp_dir().join(format!(
            "burette-open-targets-broken-link-{}",
            std::process::id()
        ));
        let pdb = root.join("mini.pdb");
        let broken_link = root.join("broken.pdb");
        fs::create_dir_all(&root).unwrap();
        fs::write(&pdb, "HEADER TEST\n").unwrap();
        symlink(root.join("missing.pdb"), &broken_link).unwrap();

        let canonical_root = root.canonicalize_simplified().unwrap();
        let expanded = expand_open_targets(root.clone()).unwrap();
        assert_eq!(expanded, vec![canonical_root.join("mini.pdb")]);

        fs::remove_file(pdb).unwrap();
        fs::remove_file(broken_link).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn preserves_symlink_alias_paths_for_nested_files() {
        let root =
            std::env::temp_dir().join(format!("burette-open-targets-alias-{}", std::process::id()));
        let real = root.join("real.pdb");
        let alias = root.join("alias.pdb");
        fs::create_dir_all(&root).unwrap();
        fs::write(&real, "HEADER TEST\n").unwrap();
        symlink(&real, &alias).unwrap();

        let canonical_root = root.canonicalize_simplified().unwrap();
        let expanded = expand_open_targets(root.clone()).unwrap();
        assert_eq!(
            expanded,
            vec![
                canonical_root.join("alias.pdb"),
                canonical_root.join("real.pdb")
            ]
        );

        fs::remove_file(alias).unwrap();
        fs::remove_file(real).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn explicit_directory_open_confines_nested_aliases_but_preserves_explicit_selection() {
        let root =
            std::env::temp_dir().join(format!("burette-open-boundary-{}", uuid::Uuid::new_v4()));
        let selected = root.join("selected");
        let outside = root.join("selected-other");
        let internal = selected.join("library");
        fs::create_dir_all(&internal).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(internal.join("inside.pdb"), "HEADER INSIDE\n").unwrap();
        fs::write(outside.join("outside.pdb"), "HEADER OUTSIDE\n").unwrap();
        symlink(&outside, selected.join("outside-dir")).unwrap();
        symlink(
            outside.join("outside.pdb"),
            selected.join("outside-file.pdb"),
        )
        .unwrap();
        symlink(&internal, selected.join("alias-dir")).unwrap();
        let root_alias = root.join("selected-alias");
        symlink(&selected, &root_alias).unwrap();

        let files = expand_open_targets(selected.clone()).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(
            files[0],
            selected
                .canonicalize_simplified()
                .unwrap()
                .join("alias-dir/inside.pdb")
        );
        assert_eq!(expand_open_targets(root_alias).unwrap(), files);
        assert_eq!(
            expand_open_targets(selected.join("outside-file.pdb")).unwrap(),
            vec![outside
                .canonicalize_simplified()
                .unwrap()
                .join("outside.pdb")]
        );
        assert_eq!(
            expand_open_targets(selected.join("outside-dir")).unwrap(),
            vec![outside
                .canonicalize_simplified()
                .unwrap()
                .join("outside.pdb")]
        );
        let mut scan =
            ProjectStructureScan::following_symlinks(super::PROJECT_STRUCTURE_SCAN_LIMITS);
        let supported = supported_open_target_extensions().unwrap();
        scan.collect(&selected.canonicalize_simplified().unwrap(), &supported)
            .unwrap();
        scan.collect(&outside, &supported).unwrap();
        assert_eq!(scan.into_paths(), files);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn atomic_text_save_preserves_permissions() {
        let root = std::env::temp_dir().join(format!(
            "burette-atomic-save-permissions-{}",
            uuid::Uuid::new_v4()
        ));
        let path = root.join("collection.csv");
        fs::create_dir_all(&root).expect("create test directory");
        fs::write(&path, "old\n").expect("write original");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640))
            .expect("set original permissions");

        write_text_atomically(&path, "new\n").expect("save replacement");

        assert_eq!(
            fs::read_to_string(&path).expect("read replacement"),
            "new\n"
        );
        assert_eq!(
            fs::metadata(&path)
                .expect("replacement metadata")
                .permissions()
                .mode()
                & 0o777,
            0o640
        );
        fs::remove_file(path).expect("remove test file");
        fs::remove_dir(root).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_text_save_rejects_read_only_files() {
        let root = std::env::temp_dir().join(format!(
            "burette-atomic-save-read-only-{}",
            uuid::Uuid::new_v4()
        ));
        let path = root.join("collection.csv");
        fs::create_dir_all(&root).expect("create test directory");
        fs::write(&path, "original\n").expect("write original");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o444))
            .expect("set read-only permissions");

        let error =
            write_text_atomically(&path, "replacement\n").expect_err("read-only save must fail");

        assert!(error.contains("read-only"));
        assert_eq!(
            fs::read_to_string(&path).expect("read original"),
            "original\n"
        );
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644))
            .expect("restore writable permissions");
        fs::remove_file(path).expect("remove test file");
        fs::remove_dir(root).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_collection_copy_rejects_symlink_destinations() {
        let root = std::env::temp_dir().join(format!(
            "burette-atomic-copy-symlink-{}",
            uuid::Uuid::new_v4()
        ));
        let source = root.join("source.sdf");
        let real_destination = root.join("real-destination.sdf");
        let destination = root.join("destination.sdf");
        fs::create_dir_all(&root).expect("create test directory");
        fs::write(&source, b"source\0bytes").expect("write source");
        fs::write(&real_destination, b"original").expect("write real destination");
        symlink(&real_destination, &destination).expect("create destination symlink");

        let error = copy_file_atomically(&source, &destination)
            .expect_err("an atomic collection copy must reject a symlink destination");

        assert!(error.contains("symbolic link"));
        assert_eq!(
            fs::read(&real_destination).expect("read real destination"),
            b"original"
        );
        fs::remove_file(destination).expect("remove symlink");
        fs::remove_file(real_destination).expect("remove real destination");
        fs::remove_file(source).expect("remove source");
        fs::remove_dir(root).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_collection_copy_preserves_bytes_and_destination_permissions() {
        let root = std::env::temp_dir().join(format!(
            "burette-atomic-copy-permissions-{}",
            uuid::Uuid::new_v4()
        ));
        let source = root.join("source.sdf");
        let destination = root.join("destination.sdf");
        let source_bytes = b"molecule\0collection\n$$$$\n";
        fs::create_dir_all(&root).expect("create test directory");
        fs::write(&source, source_bytes).expect("write source");
        fs::write(&destination, b"old").expect("write destination");
        fs::set_permissions(&destination, fs::Permissions::from_mode(0o640))
            .expect("set destination permissions");

        copy_file_atomically(&source, &destination).expect("copy collection atomically");

        assert_eq!(
            fs::read(&destination).expect("read destination"),
            source_bytes
        );
        assert_eq!(
            fs::metadata(&destination)
                .expect("destination metadata")
                .permissions()
                .mode()
                & 0o777,
            0o640
        );
        fs::remove_file(destination).expect("remove destination");
        fs::remove_file(source).expect("remove source");
        fs::remove_dir(root).expect("remove test directory");
    }
}
