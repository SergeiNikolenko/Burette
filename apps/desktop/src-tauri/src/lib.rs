#![allow(deprecated, unexpected_cfgs)]
#![allow(clippy::items_after_test_module, clippy::too_many_arguments)]
// The native menu state fixture is one large serde_json::json! literal.
#![recursion_limit = "256"]

mod commands;
mod compute;
mod deep_links;
mod intro;
#[cfg(target_os = "macos")]
mod macos;
mod menu;
mod perf_trace;
mod preview;
mod startup;
mod window_state;
mod windows;
mod zoom;

use commands::descriptors::DescriptorGridJobRegistry;
use commands::recent_documents::RecentDocumentsRegistry;
use commands::source_editing::{OpenedSourceRegistry, SourceEditRegistry};
use preview::grid_store::GridRuntimeRegistry;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Once,
    },
    thread,
};
use tauri::{Manager, RunEvent};

static XYZRENDER_WARMUP_ARMED: AtomicBool = AtomicBool::new(false);
static XYZRENDER_STARTUP_WARMUP: Once = Once::new();

pub fn run_compute_service() -> Result<(), String> {
    burette_compute_service::run_compute_service()
}

pub fn run_compute_dev_backend() -> Result<(), String> {
    compute::dev_backend::run()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    disable_macos_state_restoration();

    #[cfg(target_os = "macos")]
    match commands::updater::relocate_legacy_install_on_startup() {
        Ok(true) => return,
        Ok(false) => {}
        Err(error) => eprintln!("failed to migrate the legacy app path: {error}"),
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if menu::exit_transition_is_active(app) {
                return;
            }
            let cwd = Some(PathBuf::from(cwd));
            let session_dir = startup::agent_session_from_argv(argv.clone(), cwd.clone());
            let links = argv
                .iter()
                .filter(|arg| arg.starts_with("burette") && arg.contains("://"))
                .cloned()
                .collect();
            let paths = startup::file_args_from_argv(argv, cwd);
            show_and_emit_startup(app, paths, session_dir);
            deep_links::receive(app, links);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(GridRuntimeRegistry::default())
        .manage(DescriptorGridJobRegistry::default())
        .manage(OpenedSourceRegistry::default())
        .manage(SourceEditRegistry::default())
        .manage(RecentDocumentsRegistry::default())
        .manage(commands::shell::ProjectRootWatcher::default())
        .manage(startup::PendingOpenDocuments::default())
        .manage(deep_links::PendingLinks::default())
        .manage(zoom::WindowZoom::default())
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                zoom::sync_on_page_load(webview);
                if XYZRENDER_WARMUP_ARMED.load(Ordering::Acquire) {
                    XYZRENDER_STARTUP_WARMUP.call_once(|| {
                        let _ = thread::Builder::new()
                            .name("burette-xyzrender-warmup".into())
                            .spawn(|| {
                                preview::xyzrender::warmup_renderer(
                                    preview::xyzrender::XyzrenderWarmup::Startup,
                                );
                            });
                    });
                }
            }
        })
        .setup(|app| {
            // Run LaunchServices maintenance after tauri_plugin_single_instance
            // has exited duplicate instances so secondary launches cannot race
            // with an in-progress update staging or Quick Look reset.
            #[cfg(target_os = "macos")]
            let _ = thread::Builder::new()
                .name("burette-launch-services".into())
                .spawn(|| {
                    if let Err(error) = commands::quicklook::maintain_launch_services_on_startup() {
                        eprintln!("failed to maintain LaunchServices registration: {error}");
                    }
                });
            commands::telemetry::initialize(app.handle())?;
            if let Ok(cache_dir) = app.path().app_cache_dir() {
                perf_trace::install(cache_dir);
            }
            let window_state = window_state::WindowStateRegistry::load(app.handle())
                .unwrap_or_else(|error| {
                    eprintln!("workspace window persistence is unavailable: {error}");
                    window_state::WindowStateRegistry::unavailable()
                });
            app.manage(window_state);
            let compute_coordinator = app
                .path()
                .app_data_dir()
                .map(|app_data| {
                    let resource_root = app.path().resource_dir().ok();
                    let metal_runtime_root =
                        resource_root.as_ref().map(|root| root.join("ComputeMetal"));
                    let viewer_runtime_root =
                        resource_root.as_ref().map(|root| root.join("ViewerWeb"));
                    compute::coordinator::ComputeCoordinator::initialize_background_with_service(
                        app_data.join("compute"),
                        metal_runtime_root,
                        viewer_runtime_root,
                        packaged_compute_service_path(),
                    )
                })
                .unwrap_or_else(|error| {
                    compute::coordinator::ComputeCoordinator::unavailable(format!(
                        "compute app-data directory is unavailable: {error}"
                    ))
                });
            app.manage(compute_coordinator);
            let argv: Vec<String> = std::env::args().collect();
            let launch_mode = startup::LaunchMode::current(&argv);
            let startup_links: Vec<String> = argv
                .iter()
                .filter(|arg| arg.starts_with("burette") && arg.contains("://"))
                .cloned()
                .collect();
            let startup_session =
                startup::agent_session_from_argv(argv.clone(), std::env::current_dir().ok());
            let startup_paths = startup::file_args_from_argv(argv, std::env::current_dir().ok());
            // A fresh install opened on its own plays the first-launch opening.
            let entrance = if cfg!(target_os = "macos")
                && startup_paths.is_empty()
                && startup_links.is_empty()
                && startup_session.is_none()
                && app.state::<window_state::WindowStateRegistry>().is_fresh()
            {
                windows::WindowEntrance::Intro
            } else {
                windows::WindowEntrance::Ordinary
            };
            #[cfg(target_os = "macos")]
            app.set_activation_policy(if launch_mode.is_register() && startup_paths.is_empty() {
                tauri::ActivationPolicy::Accessory
            } else {
                tauri::ActivationPolicy::Regular
            });
            menu::configure_menu(app)?;
            if launch_mode.is_register() && startup_paths.is_empty() {
                windows::hide_workspace_application(app.handle());
                startup::finish_workspace_restoration(app.handle());
            } else {
                XYZRENDER_WARMUP_ARMED.store(true, Ordering::Release);
                let initial_app = app.handle().clone();
                let initial_workspace = move || {
                    if let Err(error) = windows::restore_workspace_windows(&initial_app, entrance) {
                        eprintln!("failed to restore Burette workspaces: {error}");
                    }
                    show_and_emit_startup(&initial_app, startup_paths, startup_session);
                    startup::finish_workspace_restoration(&initial_app);
                    deep_links::receive(&initial_app, startup_links);
                    initial_app
                        .state::<compute::coordinator::ComputeCoordinator>()
                        .spawn_background_init();
                };
                #[cfg(target_os = "macos")]
                macos::after_current_appkit_event(initial_workspace);
                #[cfg(not(target_os = "macos"))]
                app.handle().run_on_main_thread(initial_workspace)?;
            }
            app.on_menu_event(|app, event| menu::handle_event(app, event.id().0.as_str()));
            Ok(())
        })
        .invoke_handler(perf_trace::timed::<tauri::Wry, _>(
            commands::recent_documents::ordered(tauri::generate_handler![
                intro::present_intro,
                current_memory_pressure_level,
                commands::telemetry::statistics_status,
                commands::telemetry::statistics_consent,
                commands::telemetry::statistics_record,
                commands::telemetry::statistics_flush,
                commands::telemetry::statistics_export,
                commands::clipboard::write_clipboard_text,
                commands::popout_scene::save_popout_scene,
                commands::popout_scene::save_popout_sheet,
                commands::popout_scene::relay_popout_handoff,
                commands::workspace_page::relay_workspace_page,
                compute::commands::compute_capabilities,
                compute::commands::compute_register_inline_source,
                compute::commands::compute_align_grid_poses,
                compute::commands::compute_evaluate_grid_semiempirical,
                compute::commands::compute_submit_job,
                compute::commands::compute_begin_conformer_submission,
                compute::commands::compute_submit_conformer_chunk,
                compute::commands::compute_execute_conformer_distance,
                compute::commands::compute_execute_conformer_stereo,
                compute::commands::compute_validate_conformer_reference,
                compute::commands::compute_publish_conformer,
                compute::commands::compute_begin_cluster_execution,
                compute::commands::compute_submit_fingerprint_chunk,
                compute::commands::compute_execute_cluster,
                compute::commands::compute_execute_chemical_space,
                compute::commands::compute_execute_learned_chemical_space,
                compute::commands::compute_cluster_chemical_space,
                compute::commands::compute_publish_cluster,
                compute::commands::compute_get_job,
                compute::commands::compute_list_jobs,
                compute::commands::compute_cancel_job,
                compute::commands::compute_get_artifact_manifest,
                compute::commands::compute_export_cluster_representatives,
                compute::commands::compute_find_similar,
                compute::commands::compute_purge_job,
                menu::sync_native_menu,
                menu::set_menu_accelerators,
                menu::drain_native_menu_commands,
                menu::request_app_quit,
                menu::register_exit_preflight_listener,
                menu::unregister_exit_preflight_listener,
                menu::respond_to_exit_preflight,
                commands::recent_documents::initialize_recent_documents,
                commands::recent_documents::merge_recent_documents,
                commands::recent_documents::prune_recent_documents,
                commands::recent_documents::clear_recent_documents,
                commands::agent_integration::agent_integration_status,
                commands::chemical_editors::default_application_icon_path,
                commands::chemical_editors::finder_icon_path,
                commands::chemical_editors::list_chemical_editor_targets,
                commands::chemical_editors::open_in_chemical_editor,
                commands::descriptors::descriptor_runtime_status,
                commands::descriptors::descriptor_runtime_install,
                commands::descriptors::descriptor_runtime_cancel_install,
                commands::chemical_space_models::chemical_space_model_runtime_status,
                commands::chemical_space_models::chemical_space_model_runtime_install,
                commands::chemical_space_models::chemical_space_model_runtime_cancel_install,
                commands::chemical_space_models::chemical_space_represent_start,
                commands::chemical_space_models::chemical_space_represent_status,
                commands::chemical_space_models::chemical_space_represent_cancel,
                commands::derived::derived_source_rows,
                commands::derived::derived_store_values,
                commands::rgroups::rgroup_runtime_status,
                commands::rgroups::rgroup_decompose,
                commands::rgroup_results::rgroup_store_results,
                commands::interaction_diagram::interaction_diagram,
                commands::descriptors::descriptor_calculate,
                commands::descriptors::descriptor_calculate_grid,
                commands::descriptors::descriptor_start_grid,
                commands::descriptors::descriptor_grid_job_status,
                commands::descriptors::descriptor_cancel_grid,
                commands::descriptors::descriptor_grid_summary,
                commands::startup::startup_documents,
                deep_links::drain_deep_links,
                deep_links::claim_agent_session,
                commands::startup::startup_agent_session,
                commands::database::database_search,
                commands::database::database_browser_url,
                commands::database::database_store_secret,
                commands::database::database_secret_status,
                commands::database::database_forget_secret,
                commands::documents::pick_open_targets,
                commands::documents::classify_open_paths,
                commands::documents::open_documents,
                commands::documents::list_project_structure_files,
                commands::folding_results::read_folding_result_bundle,
                commands::text_files::read_text_file,
                commands::text_files::read_document_file,
                commands::text_files::open_text_files,
                commands::documents::read_structure_text,
                commands::ketcher_pdb::prepare_ketcher_pdb,
                commands::alphafold_db::fetch_alphafold_structure,
                commands::documents::fetch_pdb_structure,
                commands::source_editing::open_source_edit_session,
                commands::source_editing::inspect_source_edit_session,
                commands::source_editing::reload_source_edit_session,
                commands::source_editing::save_source_document,
                commands::source_editing::reconcile_source_commit,
                commands::source_editing::close_source_edit_session,
                commands::source_editing::close_opened_source_document,
                commands::source_editing::close_opened_source_documents,
                commands::conformer::conformer_status,
                commands::conformer::prepare_conformer_job,
                commands::conformer::run_conformer_job,
                commands::conformer::cancel_conformer_job,
                commands::documents::generate_3d_conformer,
                commands::documents::open_text_structure,
                commands::documents::fetch_remote_structure,
                commands::documents::open_delimited_grid_document,
                commands::documents::open_docking_document,
                commands::documents::open_merged_collection,
                commands::documents::append_to_molecule_collection,
                commands::documents::create_molecule_collection,
                commands::documents::save_molecule_collection_as,
                commands::documents::replace_delimited_collection_cell,
                commands::documents::save_text_as,
                commands::documents::release_save_as_reservation,
                commands::documents::abort_open_document_claim,
                commands::xyzrender_editor::render_xyzrender_editor,
                commands::documents::render_xyzrender_sheet_item,
                commands::documents::render_xyzrender_sheet_items,
                commands::grid::grid_fetch_page,
                commands::grid::grid_mark_virtual_edit,
                commands::grid::grid_append_records,
                commands::grid::grid_delimited_columns,
                commands::grid::grid_append_delimited_records,
                commands::grid::grid_close_runtime,
                commands::mdsmooth::run_mdsmooth,
                commands::documents::sync_viewer_preferences,
                commands::app_preferences::sync_app_preferences,
                commands::app_preferences::tool_path_defaults,
                commands::job_host::set_sleep_prevention,
                commands::job_host::notify_job_finished,
                commands::preview_cache::preview_cache_size,
                zoom::set_interface_scale,
                commands::preview_cache::clear_preview_cache,
                commands::runtime_doctor::external_runtime_doctor,
                commands::shell::export_diagnostics_bundle,
                commands::shell::open_logs_folder,
                commands::shell::frontend_log,
                commands::action_journal::append_action_journal,
                perf_trace::append_perf_trace,
                preview::trajectory::read_indexed_trajectory_frame,
                commands::shell::open_external_url,
                commands::avogadro_plugins::fetch_avogadro_plugin_index,
                commands::avogadro_plugins::open_avogadro_plugin_link,
                commands::avogadro_plugins::avogadro_plugins_installed,
                commands::avogadro_plugins::avogadro_plugin_install,
                commands::avogadro_plugins::avogadro_plugin_remove,
                commands::avogadro_plugins::avogadro_plugin_prepare,
                commands::avogadro_plugins::avogadro_plugin_run,
                commands::avogadro_plugins::avogadro_plugin_options,
                commands::avogadro_plugins::avogadro_plugin_cancel,
                commands::energy_models::energy_models_list,
                commands::energy_models::energy_model_open,
                commands::energy_models::energy_model_evaluate,
                commands::energy_models::energy_model_evaluate_batch,
                commands::energy_models::energy_model_close,
                commands::shell::existing_paths,
                commands::shell::watch_project_roots,
                commands::shell::open_new_workspace_window,
                commands::shell::close_workspace_window,
                commands::shell::read_external_preview_svg,
                commands::shell::read_viewer_runtime_file_base64,
                commands::shell::reveal_path,
                commands::file_operations::operate_sidebar_file,
                commands::file_drag::start_file_drag,
                commands::tab_drag::start_tab_drag,
                commands::workspace_page::grid_transfer_source_version,
                commands::tab_thumbnail::capture_tab_thumbnail,
                commands::context_menu::popup_macos_context_menu,
                commands::folder_contents::read_folder_contents,
                commands::ssh::ssh_hosts,
                commands::ssh::ssh_list,
                commands::ssh::ssh_delete_folder,
                commands::ssh::ssh_preview,
                commands::ssh::download::ssh_download,
                commands::ssh::remote_jobs::remote_job_list,
                commands::ssh::remote_jobs::remote_job_resume,
                commands::shell::write_base64_file,
                commands::shell::write_text_file,
                commands::quicklook::reset_quick_look,
                commands::pubchem::open_pubchem_search,
                commands::updater::install_update,
                commands::native_updates::native_update,
                commands::xtb::xtb_status,
                commands::xtb::select_xtb_executable,
                commands::xtb::install_xtb,
                commands::xtb::run_xtb_job,
                commands::xtb::cancel_xtb_job,
            ]),
        ))
        .build(tauri::generate_context!())
        .expect("error while building Burette Tauri application");

    #[cfg(target_os = "macos")]
    menu::dock::install(app.handle()).expect("failed to install the macOS Dock menu");
    #[cfg(target_os = "macos")]
    macos::install_termination_handler(app.handle())
        .expect("failed to install the macOS termination handler");
    #[cfg(target_os = "macos")]
    if let Err(error) = macos::install_memory_pressure_monitor(app.handle()) {
        eprintln!("failed to install the macOS memory-pressure monitor: {error}");
    }

    commands::native_updates::initialize(app.handle());

    app.run(|app, event| match event {
        // Linux delivers opened files and links through argv instead, which
        // the startup and single-instance handlers above already route.
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let links = urls
                .iter()
                .filter(|url| url.scheme() != "file")
                .map(ToString::to_string)
                .collect();
            let paths: Vec<String> = urls
                .into_iter()
                .filter_map(|url| url.to_file_path().ok())
                .filter(|path| path.exists())
                .map(|path| path.to_string_lossy().to_string())
                .collect();
            perf_trace::mark(
                "open:request",
                serde_json::json!({ "paths": paths.iter().take(8).collect::<Vec<_>>() }),
            );
            #[cfg(target_os = "macos")]
            {
                let opened_app = app.clone();
                macos::after_current_appkit_event(move || {
                    show_and_emit_open_documents(&opened_app, paths);
                    deep_links::receive(&opened_app, links);
                });
            }
            #[cfg(not(target_os = "macos"))]
            {
                show_and_emit_open_documents(app, paths);
                deep_links::receive(app, links);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            // A visible inspector does not replace the main workspace. Reuse
            // the last workspace, unminimizing it, or create one if none remain.
            let _ = windows::focus_or_create_workspace_window(app, None);
        }
        RunEvent::ExitRequested { code, api, .. } if menu::should_prevent_exit(app) => {
            api.prevent_exit();
            #[cfg(target_os = "macos")]
            let keep_running_without_windows = should_keep_running_after_last_window_closed(
                code,
                !app.webview_windows().is_empty(),
            );
            #[cfg(not(target_os = "macos"))]
            let keep_running_without_windows = {
                let _ = code;
                false
            };
            if !keep_running_without_windows {
                menu::request_quit(app);
            }
        }
        RunEvent::Exit => {
            commands::energy_models::close_all();
            preview::xyzrender::shutdown_pool();
            app.state::<compute::coordinator::ComputeCoordinator>()
                .shutdown();
            #[cfg(target_os = "macos")]
            macos::cancel_memory_pressure_monitor();
        }
        _ => {}
    });
}

#[tauri::command]
fn current_memory_pressure_level() -> serde_json::Value {
    #[cfg(target_os = "macos")]
    {
        serde_json::json!(macos::MemoryPressureEvent {
            level: macos::current_memory_pressure_level(),
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        serde_json::json!({ "level": "normal" })
    }
}

#[cfg(target_os = "macos")]
fn should_keep_running_after_last_window_closed(code: Option<i32>, has_windows: bool) -> bool {
    code.is_none() && !has_windows
}

fn packaged_compute_service_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("BURETTE_COMPUTE_SERVICE_PATH").map(PathBuf::from) {
        return path.is_file().then_some(path);
    }
    // The service only runs Metal kernels; other platforms compute in process.
    if !cfg!(target_os = "macos") {
        return None;
    }
    let executable = std::env::current_exe().ok()?;
    let directory = executable.parent()?;
    let packaged = directory
        .parent()?
        .join("Helpers")
        .join("burette-compute-service");
    if packaged.is_file() {
        return Some(packaged);
    }
    let development = directory.join("burette-compute-service");
    development.is_file().then_some(development)
}

fn show_and_emit_open_documents<R: tauri::Runtime>(app: &tauri::AppHandle<R>, paths: Vec<String>) {
    startup::route_external_open_documents(app, paths);
}

fn show_and_emit_startup<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    paths: Vec<String>,
    session_dir: Option<String>,
) {
    if session_dir.is_none() {
        show_and_emit_open_documents(app, paths);
        return;
    }
    if menu::exit_transition_is_active(app) {
        return;
    }
    let preferred_label = windows::focused_window_label(app);
    let Ok(window) = windows::focus_or_create_workspace_window(app, preferred_label.as_deref())
    else {
        return;
    };
    startup::signal_open_documents_for_window(app, window.label(), paths);
    startup::emit_agent_session(app, window.label(), session_dir);
}

#[cfg(target_os = "macos")]
fn disable_macos_state_restoration() {
    use cocoa::base::{id, NO, YES};
    use objc::{class, msg_send, sel, sel_impl};
    use std::ffi::CString;

    unsafe fn nsstring(value: &str) -> Option<id> {
        use objc::{class, msg_send, sel, sel_impl};
        let c_value = CString::new(value).ok()?;
        let string: id = msg_send![class!(NSString), alloc];
        let string: id = msg_send![string, initWithUTF8String: c_value.as_ptr()];
        Some(msg_send![string, autorelease])
    }

    unsafe {
        let defaults: id = msg_send![class!(NSUserDefaults), standardUserDefaults];
        let Some(ignore_state_key) = nsstring("ApplePersistenceIgnoreState") else {
            return;
        };
        let Some(keep_windows_key) = nsstring("NSQuitAlwaysKeepsWindows") else {
            return;
        };
        let _: () = msg_send![defaults, setBool: YES forKey: ignore_state_key];
        let _: () = msg_send![defaults, setBool: NO forKey: keep_windows_key];
        let _: () = msg_send![defaults, synchronize];
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::should_keep_running_after_last_window_closed;

    #[test]
    fn keeps_the_app_alive_after_implicit_last_window_close() {
        assert!(should_keep_running_after_last_window_closed(None, false));
        assert!(!should_keep_running_after_last_window_closed(None, true));
        assert!(!should_keep_running_after_last_window_closed(
            Some(0),
            false
        ));
    }
}
