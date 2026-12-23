use base64::Engine as _;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::future::Future;
use std::io::Read;
#[cfg(any(target_os = "macos", test))]
use std::io::{Seek, SeekFrom};
use std::path::{Path, PathBuf};
#[cfg(any(target_os = "macos", target_os = "linux", windows, test))]
use std::process::Stdio;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Manager;

use super::update_progress;
use crate::preview::runtime_utils;

#[cfg(any(target_os = "macos", test))]
const APP_ID: &str = "com.local.BuretteV10";
#[cfg(any(target_os = "macos", test))]
const EXTENSION_ID: &str = "com.local.BuretteV10.Preview";
const RELEASE_DOWNLOAD_PREFIX: &str =
    "https://github.com/SergeiNikolenko/Burette/releases/download/";
const RELEASE_SIGNING_PUBLIC_KEY_B64: &str =
    include_str!("../../../../../packages/burette/bin/release-signing-key.txt");
const MAX_UPDATE_ASSET_BYTES: u64 = 1024 * 1024 * 1024;
#[cfg(any(target_os = "macos", test))]
const MAX_UPDATE_EXPANDED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
#[cfg(any(target_os = "macos", test))]
const MAX_UPDATE_ZIP_ENTRIES: usize = 100_000;
const DOWNLOAD_PROGRESS_START: f64 = 0.04;
const DOWNLOAD_PROGRESS_END: f64 = 0.34;
const DOWNLOAD_PROGRESS_POLL_INTERVAL: Duration = Duration::from_millis(500);
static UPDATE_INSTALL_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
pub(crate) fn update_install_is_active() -> bool {
    UPDATE_INSTALL_ACTIVE.load(Ordering::Acquire)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UpdatePackageKind {
    MacosZip,
    WindowsNsisInstaller,
    LinuxAppImage,
    LinuxDeb,
    LinuxRpm,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum LinuxPackageFormat {
    AppImage,
    Deb,
    Rpm,
}

pub(crate) fn detected_linux_package_format() -> Option<LinuxPackageFormat> {
    #[cfg(target_os = "linux")]
    {
        current_linux_install_target()
            .ok()
            .map(|target| target.format)
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

#[cfg(target_os = "macos")]
struct InstallTarget {
    current_app: PathBuf,
    destination_app: PathBuf,
}

#[cfg(windows)]
struct InstallTarget {
    install_dir: PathBuf,
    target_exe: PathBuf,
}

#[cfg(target_os = "linux")]
struct InstallTarget {
    format: LinuxPackageFormat,
    target_exe: PathBuf,
    working_dir: PathBuf,
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
struct InstallTarget;

struct UpdateInstallLease;

impl UpdateInstallLease {
    fn acquire() -> Result<Self, String> {
        UPDATE_INSTALL_ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| "Another update installation is already in progress.".to_string())
    }
}

impl Drop for UpdateInstallLease {
    fn drop(&mut self) {
        UPDATE_INSTALL_ACTIVE.store(false, Ordering::Release);
    }
}

struct InstallerProcessGuard {
    child: Option<Child>,
}

impl InstallerProcessGuard {
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    fn new(child: Child) -> Self {
        Self { child: Some(child) }
    }

    fn abort(mut self) -> Result<(), String> {
        self.child
            .take()
            .map_or(Ok(()), |mut child| terminate_installer_helper(&mut child))
    }

    fn commit(mut self) {
        self.child.take();
    }
}

impl Drop for InstallerProcessGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = terminate_installer_helper(&mut child);
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateInstallRequest {
    tag_name: String,
    asset_name: String,
    browser_download_url: String,
    size: u64,
    sha256_asset_name: Option<String>,
    sha256_browser_download_url: Option<String>,
    sha256_size: Option<u64>,
    ed25519_asset_name: Option<String>,
    ed25519_browser_download_url: Option<String>,
    ed25519_size: Option<u64>,
    manifest_asset_name: Option<String>,
    manifest_browser_download_url: Option<String>,
    manifest_size: Option<u64>,
    manifest_signature_asset_name: Option<String>,
    manifest_signature_browser_download_url: Option<String>,
    manifest_signature_size: Option<u64>,
    #[cfg_attr(
        not(any(target_os = "macos", target_os = "linux", windows, test)),
        allow(dead_code)
    )]
    allow_same_version: Option<bool>,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateManifest {
    schema_version: u8,
    tag_name: String,
    version: String,
    asset_name: String,
    asset_url: String,
    asset_size: u64,
    asset_sha256: String,
    bundle_id: String,
    extension_id: String,
    minimum_system_version: String,
}

async fn continue_after_exit_confirmation<P, Continue, ContinueFuture, Stop>(
    decision: Result<Option<P>, String>,
    on_stop: Stop,
    proceed: Continue,
) -> Result<bool, String>
where
    Continue: FnOnce(P) -> ContinueFuture,
    ContinueFuture: Future<Output = Result<bool, String>>,
    Stop: FnOnce(),
{
    match decision {
        Ok(Some(permit)) => proceed(permit).await,
        Ok(None) => {
            on_stop();
            Ok(false)
        }
        Err(error) => {
            on_stop();
            Err(error)
        }
    }
}

#[tauri::command]
pub(crate) async fn install_update(
    app: tauri::AppHandle,
    request: UpdateInstallRequest,
) -> Result<bool, String> {
    if app
        .try_state::<super::native_updates::Availability>()
        .is_some_and(|state| {
            !matches!(
                state.inner(),
                super::native_updates::Availability::Legacy { .. }
            )
        })
    {
        return Err("This build uses native updates. Open Check for Updates instead.".into());
    }
    let _install_lease = UpdateInstallLease::acquire()?;
    let package_version = app.package_info().version.to_string();
    let app_data_dir = app.path().app_data_dir().map_err(|err| err.to_string())?;
    let install_target = resolve_install_target()?;
    #[cfg(target_os = "linux")]
    let linux_format = install_target.format;
    let progress_app = app.clone();
    let download_app_data_dir = app_data_dir.clone();
    let release_tag = request.tag_name.clone();

    update_progress::show(&app, "Preparing update...", Some(0.04));
    let staged_result = tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        validate_windows_release_identity(&request, &package_version)?;
        #[cfg(target_os = "linux")]
        validate_linux_release_identity(&request, &package_version, linux_format)?;
        let archive = download_update(
            &progress_app,
            &download_app_data_dir,
            &package_version,
            &request,
        )?;
        #[cfg(target_os = "macos")]
        {
            let staged_payload = unpack_and_validate_update(
                &progress_app,
                &download_app_data_dir,
                &archive,
                &package_version,
                &request,
            )?;
            Ok::<PathBuf, String>(staged_payload)
        }
        #[cfg(any(windows, target_os = "linux"))]
        {
            Ok::<PathBuf, String>(archive)
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
        {
            let _ = archive;
            Err::<PathBuf, String>(
                "Automatic in-place updates are not supported on this platform.".into(),
            )
        }
    })
    .await;

    let staged_payload = match staged_result {
        Ok(Ok(staged_payload)) => staged_payload,
        Ok(Err(error)) => {
            update_progress::close(&app);
            return Err(error);
        }
        Err(error) => {
            update_progress::close(&app);
            return Err(error.to_string());
        }
    };

    update_progress::show(&app, "Ready to restart...", Some(0.92));
    let mut interaction_pause = match crate::menu::ExitTransition::acquire(&app) {
        Ok(pause) => pause,
        Err(error) => {
            update_progress::close(&app);
            return Err(error);
        }
    };
    let confirmation = crate::menu::confirm_exit(
        &app,
        crate::menu::ExitIntent::RestartForUpdate,
        &mut interaction_pause,
    )
    .await;
    let stop_app = app.clone();
    continue_after_exit_confirmation(
        confirmation,
        move || update_progress::close(&stop_app),
        move |permit| async move {
            let validated_permit = match crate::menu::validate_exit_permit(&app, permit).await {
                Ok(Some(validated)) => validated,
                Ok(None) => {
                    update_progress::close(&app);
                    return Ok(false);
                }
                Err(error) => {
                    update_progress::close(&app);
                    return Err(error);
                }
            };

            update_progress::show(&app, "Preparing installer...", Some(0.96));
            let launch_result = tauri::async_runtime::spawn_blocking(move || {
                #[cfg(target_os = "macos")]
                {
                    launch_installer(
                        &app_data_dir,
                        &staged_payload,
                        &install_target.current_app,
                        &install_target.destination_app,
                        &release_tag,
                    )
                }
                #[cfg(windows)]
                {
                    launch_windows_installer(
                        &app_data_dir,
                        &staged_payload,
                        &install_target.install_dir,
                        &install_target.target_exe,
                        &release_tag,
                    )
                }
                #[cfg(target_os = "linux")]
                {
                    launch_linux_installer(
                        &app_data_dir,
                        &staged_payload,
                        install_target.format,
                        &install_target.working_dir,
                        &install_target.target_exe,
                        &release_tag,
                    )
                }
                #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
                {
                    let _ = (
                        &app_data_dir,
                        &staged_payload,
                        &install_target,
                        &release_tag,
                    );
                    Err("Automatic in-place updates are not supported on this platform.".into())
                }
            })
            .await;

            match launch_result {
                Ok(Ok(helper)) => {
                    if let Err(error) = crate::menu::authorize_exit(&app, validated_permit) {
                        return finish_failed_exit_authorization(&app, helper, error);
                    }
                    helper.commit();
                    interaction_pause.keep_paused();
                    update_progress::show(&app, "Restarting Burette...", Some(1.0));
                    app.exit(0);
                    Ok(true)
                }
                Ok(Err(error)) => finish_failed_installer_launch(&app, error),
                Err(error) => finish_failed_installer_launch(&app, error.to_string()),
            }
        },
    )
    .await
}

fn resolve_install_target() -> Result<InstallTarget, String> {
    #[cfg(target_os = "macos")]
    {
        let current_app = current_app_bundle()?;
        let destination_app = canonical_update_destination(&current_app);
        Ok(InstallTarget {
            current_app,
            destination_app,
        })
    }
    #[cfg(windows)]
    {
        let (install_dir, target_exe) = current_windows_install_target()?;
        Ok(InstallTarget {
            install_dir,
            target_exe,
        })
    }
    #[cfg(target_os = "linux")]
    {
        current_linux_install_target()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        Err(
            "Automatic in-place updates are not supported on this platform. Download the latest release from GitHub."
                .into(),
        )
    }
}

fn finish_failed_installer_launch(
    app: &tauri::AppHandle,
    launch_error: String,
) -> Result<bool, String> {
    update_progress::close(app);
    Err(launch_error)
}

fn finish_failed_exit_authorization(
    app: &tauri::AppHandle,
    helper: InstallerProcessGuard,
    authorization_error: String,
) -> Result<bool, String> {
    let helper_cleanup = helper.abort();
    update_progress::close(app);
    match helper_cleanup {
        Ok(()) => Err(authorization_error),
        Err(cleanup_error) => Err(format!(
            "{authorization_error} Updater helper cleanup also failed: {cleanup_error}"
        )),
    }
}

fn terminate_installer_helper(helper: &mut Child) -> Result<(), String> {
    if helper
        .try_wait()
        .map_err(|error| error.to_string())?
        .is_none()
    {
        if let Err(kill_error) = helper.kill() {
            if helper
                .try_wait()
                .map_err(|error| error.to_string())?
                .is_none()
            {
                return Err(format!("Could not stop the updater helper: {kill_error}"));
            }
        }
    }
    helper
        .wait()
        .map(|_| ())
        .map_err(|error| format!("Could not reap the updater helper: {error}"))
}

fn download_update(
    app: &tauri::AppHandle,
    app_data_dir: &Path,
    package_version: &str,
    request: &UpdateInstallRequest,
) -> Result<PathBuf, String> {
    let package_kind = validate_request(request)?;
    #[cfg(target_os = "macos")]
    let use_manifest = should_verify_manifest(request);
    let updates_dir = update_dir(app_data_dir, &request.tag_name)?;
    let archive = updates_dir.join(safe_path_component(&request.asset_name));
    let temporary = updates_dir.join(format!(
        "{}.download",
        safe_path_component(&request.asset_name)
    ));
    remove_path_if_exists(&temporary)?;
    remove_path_if_exists(&archive)?;

    let title = download_title(&request.tag_name);
    update_progress::show_with_detail(
        app,
        title.clone(),
        format_download_detail(0, request.size, 0.0),
        Some(DOWNLOAD_PROGRESS_START),
    );
    download_asset_with_progress(
        app,
        package_version,
        &title,
        &request.browser_download_url,
        &temporary,
        request.size,
    )?;
    update_progress::show(app, "Checking downloaded update...", Some(0.34));

    let downloaded_size = fs::metadata(&temporary)
        .map_err(|err| err.to_string())?
        .len();
    if downloaded_size != request.size {
        remove_path_if_exists(&temporary)?;
        return Err(format!(
            "Downloaded update archive size mismatch: expected {} bytes, got {} bytes.",
            request.size, downloaded_size
        ));
    }
    let mut staged_digest: Option<(PathBuf, PathBuf)> = None;
    let mut staged_signature: Option<(PathBuf, PathBuf)> = None;

    if request_has_digest_assets(request) {
        let digest_name = request
            .sha256_asset_name
            .as_deref()
            .expect("digest mode requires sha256 asset name");
        let digest_url = request
            .sha256_browser_download_url
            .as_deref()
            .expect("digest mode requires sha256 download url");
        let digest_size = request
            .sha256_size
            .expect("digest mode requires sha256 size");

        let digest = updates_dir.join(safe_path_component(digest_name));
        let temporary_digest =
            updates_dir.join(format!("{}.download", safe_path_component(digest_name)));
        remove_path_if_exists(&temporary_digest)?;
        remove_path_if_exists(&digest)?;

        update_progress::show(app, "Downloading update metadata...", None);
        download_asset(package_version, digest_url, &temporary_digest)?;

        update_progress::show(app, "Verifying update metadata...", Some(0.50));
        let downloaded_digest_size = fs::metadata(&temporary_digest)
            .map_err(|err| err.to_string())?
            .len();
        if downloaded_digest_size != digest_size {
            remove_path_if_exists(&temporary)?;
            remove_path_if_exists(&temporary_digest)?;
            return Err(format!(
                "Downloaded update digest size mismatch: expected {} bytes, got {} bytes.",
                digest_size, downloaded_digest_size
            ));
        }
        let expected_sha256 = read_expected_sha256(&temporary_digest)?;

        #[cfg(target_os = "macos")]
        if use_manifest {
            let manifest_name = request
                .manifest_asset_name
                .as_deref()
                .expect("manifest mode requires manifest asset name");
            let manifest_url = request
                .manifest_browser_download_url
                .as_deref()
                .expect("manifest mode requires manifest download url");
            let manifest_size = request
                .manifest_size
                .expect("manifest mode requires manifest size");
            let signature_name = request
                .manifest_signature_asset_name
                .as_deref()
                .expect("manifest mode requires signature asset name");
            let signature_url = request
                .manifest_signature_browser_download_url
                .as_deref()
                .expect("manifest mode requires signature download url");
            let signature_size = request
                .manifest_signature_size
                .expect("manifest mode requires signature size");
            let manifest = updates_dir.join(safe_path_component(manifest_name));
            let manifest_signature = updates_dir.join(safe_path_component(signature_name));
            let temporary_manifest =
                updates_dir.join(format!("{}.download", safe_path_component(manifest_name)));
            let temporary_manifest_signature =
                updates_dir.join(format!("{}.download", safe_path_component(signature_name)));
            remove_path_if_exists(&temporary_manifest)?;
            remove_path_if_exists(&temporary_manifest_signature)?;
            remove_path_if_exists(&manifest)?;
            remove_path_if_exists(&manifest_signature)?;
            download_asset(package_version, manifest_url, &temporary_manifest)?;
            download_asset(
                package_version,
                signature_url,
                &temporary_manifest_signature,
            )?;
            let downloaded_manifest_size = fs::metadata(&temporary_manifest)
                .map_err(|err| err.to_string())?
                .len();
            if downloaded_manifest_size != manifest_size {
                cleanup_downloads(&[
                    &temporary,
                    &temporary_digest,
                    &temporary_manifest,
                    &temporary_manifest_signature,
                ])?;
                return Err(format!(
                    "Downloaded update manifest size mismatch: expected {} bytes, got {} bytes.",
                    manifest_size, downloaded_manifest_size
                ));
            }
            let downloaded_signature_size = fs::metadata(&temporary_manifest_signature)
                .map_err(|err| err.to_string())?
                .len();
            if downloaded_signature_size != signature_size {
                cleanup_downloads(&[
                    &temporary,
                    &temporary_digest,
                    &temporary_manifest,
                    &temporary_manifest_signature,
                ])?;
                return Err(format!(
                    "Downloaded update manifest signature size mismatch: expected {} bytes, got {} bytes.",
                    signature_size, downloaded_signature_size
                ));
            }
            let manifest_bytes = fs::read(&temporary_manifest).map_err(|err| err.to_string())?;
            let manifest_signature_text =
                fs::read_to_string(&temporary_manifest_signature).map_err(|err| err.to_string())?;
            let manifest_payload =
                verify_update_manifest(&manifest_bytes, &manifest_signature_text)?;
            validate_update_manifest(&manifest_payload, request)?;
            if expected_sha256 != manifest_payload.asset_sha256 {
                cleanup_downloads(&[
                    &temporary,
                    &temporary_digest,
                    &temporary_manifest,
                    &temporary_manifest_signature,
                ])?;
                return Err(
                    "Release digest sidecar does not match the signed update manifest.".into(),
                );
            }
            fs::rename(&temporary_manifest, &manifest).map_err(|err| err.to_string())?;
            fs::rename(&temporary_manifest_signature, &manifest_signature)
                .map_err(|err| err.to_string())?;
        }
        let actual_sha256 = file_sha256(&temporary)?;
        if actual_sha256 != expected_sha256 {
            cleanup_downloads(&[&temporary, &temporary_digest])?;
            return Err("Downloaded update archive SHA256 does not match release digest.".into());
        }

        staged_digest = Some((temporary_digest, digest));
    }

    if request_has_ed25519_assets(request) {
        let signature_name = request
            .ed25519_asset_name
            .as_deref()
            .expect("ed25519 verification requires signature asset name");
        let signature_url = request
            .ed25519_browser_download_url
            .as_deref()
            .expect("ed25519 verification requires signature download url");
        let signature_size = request
            .ed25519_size
            .expect("ed25519 verification requires signature size");
        let signature = updates_dir.join(safe_path_component(signature_name));
        let temporary_signature =
            updates_dir.join(format!("{}.download", safe_path_component(signature_name)));
        remove_path_if_exists(&temporary_signature)?;
        remove_path_if_exists(&signature)?;

        update_progress::show(app, "Verifying publisher signature...", Some(0.54));
        download_asset(package_version, signature_url, &temporary_signature)?;
        let downloaded_signature_size = fs::metadata(&temporary_signature)
            .map_err(|err| err.to_string())?
            .len();
        if downloaded_signature_size != signature_size {
            let mut to_clean: Vec<&Path> = vec![&temporary, &temporary_signature];
            if let Some((temp_digest, _)) = &staged_digest {
                to_clean.push(temp_digest);
            }
            cleanup_downloads(&to_clean)?;
            return Err(format!(
                "Downloaded update signature size mismatch: expected {} bytes, got {} bytes.",
                signature_size, downloaded_signature_size
            ));
        }
        let asset_bytes = fs::read(&temporary).map_err(|err| err.to_string())?;
        let signature_text =
            fs::read_to_string(&temporary_signature).map_err(|err| err.to_string())?;
        if let Err(error) = verify_release_ed25519_signature(&asset_bytes, &signature_text) {
            let mut to_clean: Vec<&Path> = vec![&temporary, &temporary_signature];
            if let Some((temp_digest, _)) = &staged_digest {
                to_clean.push(temp_digest);
            }
            cleanup_downloads(&to_clean)?;
            return Err(error);
        }
        staged_signature = Some((temporary_signature, signature));
    } else if matches!(
        package_kind,
        UpdatePackageKind::WindowsNsisInstaller
            | UpdatePackageKind::LinuxAppImage
            | UpdatePackageKind::LinuxDeb
            | UpdatePackageKind::LinuxRpm
    ) {
        remove_path_if_exists(&temporary)?;
        return Err(
            "In-app updates on this platform require a publisher Ed25519 signature.".into(),
        );
    }

    if let Some((temporary_digest, digest)) = staged_digest {
        fs::rename(&temporary_digest, &digest).map_err(|err| err.to_string())?;
    }
    if let Some((temporary_signature, signature)) = staged_signature {
        fs::rename(&temporary_signature, &signature).map_err(|err| err.to_string())?;
    }

    fs::rename(&temporary, &archive).map_err(|err| err.to_string())?;
    update_progress::show(app, "Download complete...", Some(0.58));
    Ok(archive)
}

fn download_asset(package_version: &str, url: &str, target: &Path) -> Result<(), String> {
    let status = curl_download_command(package_version, url, target, 65_536)
        .status()
        .map_err(|err| format!("Could not start curl: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("curl failed with status {status}."))
    }
}

fn download_asset_with_progress(
    app: &tauri::AppHandle,
    package_version: &str,
    title: &str,
    url: &str,
    target: &Path,
    total_size: u64,
) -> Result<(), String> {
    let mut child = curl_download_command(package_version, url, target, MAX_UPDATE_ASSET_BYTES)
        .spawn()
        .map_err(|err| format!("Could not start curl: {err}"))?;
    let started_at = Instant::now();

    loop {
        match child
            .try_wait()
            .map_err(|err| format!("Could not check curl status: {err}"))?
        {
            Some(status) => {
                show_download_progress(app, title, target, total_size, started_at);
                if status.success() {
                    return Ok(());
                }
                return Err(format!("curl failed with status {status}."));
            }
            None => {
                thread::sleep(DOWNLOAD_PROGRESS_POLL_INTERVAL);
                show_download_progress(app, title, target, total_size, started_at);
            }
        }
    }
}

fn curl_download_command(
    package_version: &str,
    url: &str,
    target: &Path,
    max_bytes: u64,
) -> Command {
    let mut command = runtime_utils::background_command(runtime_utils::curl_program());
    command
        .arg("--disable")
        .args(["--proto", "=https", "--proto-redir", "=https"])
        .args([
            "--fail",
            "--location",
            "--max-redirs",
            "5",
            "--max-filesize",
            &max_bytes.to_string(),
            "--silent",
            "--show-error",
        ])
        .args([
            "--connect-timeout",
            "20",
            "--speed-limit",
            "1024",
            "--speed-time",
            "60",
            "--retry",
            "2",
            "--retry-delay",
            "1",
        ]);
    #[cfg(not(windows))]
    command.arg("--retry-all-errors");
    command
        .arg("--header")
        .arg(format!("User-Agent: Burette/{package_version}"))
        .arg("--output")
        .arg(target)
        .arg("--")
        .arg(url);
    command
}

fn show_download_progress(
    app: &tauri::AppHandle,
    title: &str,
    target: &Path,
    total_size: u64,
    started_at: Instant,
) {
    let downloaded = fs::metadata(target)
        .map(|metadata| metadata.len())
        .unwrap_or(0)
        .min(total_size);
    let elapsed = started_at.elapsed();
    let speed = if downloaded == 0 {
        0.0
    } else {
        downloaded as f64 / elapsed.as_secs_f64().max(0.001)
    };

    update_progress::show_with_detail(
        app,
        title,
        format_download_detail(downloaded, total_size, speed),
        Some(download_progress_value(downloaded, total_size)),
    );
}

fn download_progress_value(downloaded: u64, total_size: u64) -> f64 {
    let fraction = if total_size == 0 {
        0.0
    } else {
        (downloaded as f64 / total_size as f64).clamp(0.0, 1.0)
    };
    DOWNLOAD_PROGRESS_START + (DOWNLOAD_PROGRESS_END - DOWNLOAD_PROGRESS_START) * fraction
}

fn download_title(tag_name: &str) -> String {
    format!(
        "Downloading Burette {}",
        tag_name.strip_prefix('v').unwrap_or(tag_name)
    )
}

fn format_download_detail(downloaded: u64, total_size: u64, bytes_per_second: f64) -> String {
    format!(
        "{} of {} · {}",
        format_download_size(downloaded.min(total_size)),
        format_download_size(total_size),
        format_download_speed(bytes_per_second)
    )
}

fn format_download_size(bytes: u64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = KIB * 1024.0;
    const GIB: f64 = MIB * 1024.0;

    let size = bytes as f64;
    if size < KIB {
        format!("{size:.0} B")
    } else if size < MIB {
        format_download_unit(size / KIB, "KiB")
    } else if size < GIB {
        format_download_unit(size / MIB, "MiB")
    } else {
        format_download_unit(size / GIB, "GiB")
    }
}

fn format_download_speed(bytes_per_second: f64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = KIB * 1024.0;
    const GIB: f64 = MIB * 1024.0;

    let speed = bytes_per_second.max(0.0);
    if speed < KIB {
        format!("{speed:.0} B/s")
    } else if speed < MIB {
        format_download_unit(speed / KIB, "KiB/s")
    } else if speed < GIB {
        format_download_unit(speed / MIB, "MiB/s")
    } else {
        format_download_unit(speed / GIB, "GiB/s")
    }
}

fn format_download_unit(value: f64, unit: &str) -> String {
    if value >= 10.0 {
        format!("{value:.0} {unit}")
    } else {
        format!("{value:.1} {unit}")
    }
}

#[cfg(target_os = "macos")]
fn unpack_and_validate_update(
    app: &tauri::AppHandle,
    app_data_dir: &Path,
    archive: &Path,
    current_version: &str,
    request: &UpdateInstallRequest,
) -> Result<PathBuf, String> {
    let updates_dir = update_dir(app_data_dir, &request.tag_name)?;
    let staging_dir = updates_dir.join(format!("Install-{}", safe_path_component(&uuid())));
    fs::create_dir_all(&staging_dir).map_err(|err| err.to_string())?;

    update_progress::show(app, "Inspecting update archive...", Some(0.60));
    validate_macos_update_zip(archive)?;

    update_progress::show(app, "Extracting update...", Some(0.64));
    run_status(
        "/usr/bin/ditto",
        &["-x", "-k", path_str(archive)?, path_str(&staging_dir)?],
    )?;

    update_progress::show(app, "Validating update...", Some(0.78));
    let app = find_downloaded_app(&staging_dir)?;
    validate_downloaded_app(
        &app,
        current_version,
        &request.tag_name,
        request.allow_same_version.unwrap_or(false),
    )?;
    Ok(app)
}

fn validate_request(request: &UpdateInstallRequest) -> Result<UpdatePackageKind, String> {
    let target = if cfg!(windows) {
        RequestPlatform::Windows
    } else if cfg!(target_os = "linux") {
        RequestPlatform::Linux
    } else {
        RequestPlatform::Macos
    };
    validate_request_for_target(request, target)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RequestPlatform {
    Macos,
    Windows,
    Linux,
}

#[cfg(test)]
fn validate_request_for_platform(
    request: &UpdateInstallRequest,
    is_windows: bool,
) -> Result<UpdatePackageKind, String> {
    validate_request_for_target(
        request,
        if is_windows {
            RequestPlatform::Windows
        } else {
            RequestPlatform::Macos
        },
    )
}

fn validate_request_for_target(
    request: &UpdateInstallRequest,
    platform: RequestPlatform,
) -> Result<UpdatePackageKind, String> {
    let has_digest = request_has_digest_assets(request);
    let has_partial_digest = has_partial_digest_assets(request);
    let has_ed25519 = request_has_ed25519_assets(request);
    let has_partial_ed25519 = has_partial_ed25519_assets(request);
    let has_manifest = request_has_manifest_assets(request);
    let has_partial_manifest = has_partial_manifest_assets(request);
    if !is_valid_release_download_url(
        &request.browser_download_url,
        Some(&request.tag_name),
        Some(&request.asset_name),
    ) {
        return Err("Only Burette GitHub release assets can be installed.".into());
    }
    let lower_name = request.asset_name.to_ascii_lowercase();
    let package_kind = match platform {
        RequestPlatform::Windows => {
            if !lower_name.ends_with("-setup.exe") {
                return Err(
                    "Automatic installation on Windows supports Burette NSIS installers only."
                        .into(),
                );
            }
            UpdatePackageKind::WindowsNsisInstaller
        }
        RequestPlatform::Linux => {
            if lower_name.ends_with(".appimage") {
                UpdatePackageKind::LinuxAppImage
            } else if lower_name.ends_with(".deb") {
                UpdatePackageKind::LinuxDeb
            } else if lower_name.ends_with(".rpm") {
                UpdatePackageKind::LinuxRpm
            } else {
                return Err(
                    "Automatic installation on Linux supports signed AppImage, deb, or rpm packages only.".into(),
                );
            }
        }
        RequestPlatform::Macos => {
            if !lower_name.ends_with(".zip") {
                return Err(
                    "Automatic installation supports zipped Burette app archives only.".into(),
                );
            }
            UpdatePackageKind::MacosZip
        }
    };
    if request.size == 0 || request.size > MAX_UPDATE_ASSET_BYTES {
        return Err("Release asset size is invalid.".into());
    }
    if has_partial_digest || has_partial_ed25519 || has_partial_manifest {
        return Err(
            "Release integrity sidecars must be provided as a complete digest set and optional complete manifest set.".into(),
        );
    }
    if matches!(
        package_kind,
        UpdatePackageKind::WindowsNsisInstaller
            | UpdatePackageKind::LinuxAppImage
            | UpdatePackageKind::LinuxDeb
            | UpdatePackageKind::LinuxRpm
    ) && (!has_digest || !has_ed25519)
    {
        return Err(
            "Automatic installation requires both SHA256 digest and Ed25519 signature sidecars."
                .into(),
        );
    }
    if has_manifest && !has_digest {
        return Err("Release manifest sidecars require a release digest sidecar.".into());
    }
    if has_digest {
        let sha256_url = request
            .sha256_browser_download_url
            .as_deref()
            .expect("integrity validation requires sha256 url");
        let sha256_name = request
            .sha256_asset_name
            .as_deref()
            .expect("integrity validation requires sha256 asset name");
        let sha256_size = request
            .sha256_size
            .expect("integrity validation requires sha256 size");
        if !is_valid_release_download_url(sha256_url, Some(&request.tag_name), Some(sha256_name)) {
            return Err("Only Burette GitHub release digest assets can be installed.".into());
        }
        if sha256_name != format!("{}.sha256", request.asset_name) {
            return Err(
                "Release digest asset must be named after the update asset with .sha256.".into(),
            );
        }
        if sha256_size == 0 || sha256_size > 4096 {
            return Err("Release digest asset size is invalid.".into());
        }
    }
    if has_ed25519 {
        let signature_url = request
            .ed25519_browser_download_url
            .as_deref()
            .expect("ed25519 validation requires signature url");
        let signature_name = request
            .ed25519_asset_name
            .as_deref()
            .expect("ed25519 validation requires signature asset name");
        let signature_size = request
            .ed25519_size
            .expect("ed25519 validation requires signature size");
        if !is_valid_release_download_url(
            signature_url,
            Some(&request.tag_name),
            Some(signature_name),
        ) {
            return Err("Only Burette GitHub release signature assets can be installed.".into());
        }
        if signature_name != format!("{}.ed25519", request.asset_name) {
            return Err(
                "Release Ed25519 signature asset must be named after the update asset with .ed25519."
                    .into(),
            );
        }
        if signature_size == 0 || signature_size > 512 {
            return Err("Release Ed25519 signature asset size is invalid.".into());
        }
    }
    if has_manifest {
        let manifest_url = request
            .manifest_browser_download_url
            .as_deref()
            .expect("integrity validation requires manifest url");
        let manifest_name = request
            .manifest_asset_name
            .as_deref()
            .expect("integrity validation requires manifest asset name");
        let manifest_size = request
            .manifest_size
            .expect("integrity validation requires manifest size");
        let signature_url = request
            .manifest_signature_browser_download_url
            .as_deref()
            .expect("integrity validation requires signature url");
        let signature_name = request
            .manifest_signature_asset_name
            .as_deref()
            .expect("integrity validation requires signature asset name");
        let signature_size = request
            .manifest_signature_size
            .expect("integrity validation requires signature size");

        if !is_valid_release_download_url(
            manifest_url,
            Some(&request.tag_name),
            Some(manifest_name),
        ) {
            return Err("Only Burette GitHub release manifest assets can be installed.".into());
        }
        if manifest_name != format!("{}.manifest.json", request.asset_name) {
            return Err(
                "Release manifest asset must be named after the zip asset with .manifest.json."
                    .into(),
            );
        }
        if !is_valid_release_download_url(
            signature_url,
            Some(&request.tag_name),
            Some(signature_name),
        ) {
            return Err(
                "Only Burette GitHub release manifest signature assets can be installed.".into(),
            );
        }
        if signature_name != format!("{}.sig", manifest_name) {
            return Err(
                "Release manifest signature asset must be named after the manifest asset with .sig."
                    .into(),
            );
        }
        if manifest_size == 0 || manifest_size > 16384 {
            return Err("Release manifest asset size is invalid.".into());
        }
        if signature_size == 0 || signature_size > 512 {
            return Err("Release manifest signature asset size is invalid.".into());
        }
    }
    Ok(package_kind)
}

fn is_valid_release_download_url(
    raw_url: &str,
    expected_tag: Option<&str>,
    expected_asset_name: Option<&str>,
) -> bool {
    if !raw_url.starts_with(RELEASE_DOWNLOAD_PREFIX)
        || raw_url.contains('\\')
        || raw_url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    let raw_suffix = &raw_url[RELEASE_DOWNLOAD_PREFIX.len()..];
    let raw_parts: Vec<&str> = raw_suffix.split('/').collect();
    if raw_parts.len() != 2 {
        return false;
    }
    for part in &raw_parts {
        let lower = part.to_ascii_lowercase();
        if part.is_empty()
            || *part == "."
            || *part == ".."
            || lower.contains("%2e")
            || lower.contains("%2f")
            || lower.contains("%5c")
            || part.contains('?')
            || part.contains('#')
        {
            return false;
        }
    }
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return false;
    }
    let Some(segments) = parsed.path_segments() else {
        return false;
    };
    let segments: Vec<&str> = segments.collect();
    if segments.len() != 6
        || segments[0] != "SergeiNikolenko"
        || segments[1] != "Burette"
        || segments[2] != "releases"
        || segments[3] != "download"
    {
        return false;
    }
    if let Some(tag) = expected_tag {
        if segments[4] != tag {
            return false;
        }
    }
    if let Some(asset_name) = expected_asset_name {
        if segments[5] != asset_name {
            return false;
        }
    }
    true
}

#[cfg(any(target_os = "macos", test))]
fn update_zip_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

#[cfg(any(target_os = "macos", test))]
fn update_zip_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

#[cfg(any(target_os = "macos", test))]
fn update_zip_u64(bytes: &[u8], offset: usize) -> Option<u64> {
    Some(u64::from_le_bytes(
        bytes.get(offset..offset + 8)?.try_into().ok()?,
    ))
}

#[cfg(any(target_os = "macos", test))]
fn safe_update_zip_entry_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.contains('\\')
        && !path.contains(':')
        && !path.chars().any(char::is_control)
        && path.split('/').count() <= 64
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

#[cfg(any(target_os = "macos", test))]
fn symlink_target_stays_within_staging(_entry_path: &str, target: &str) -> bool {
    if target.is_empty()
        || target.starts_with('/')
        || target.contains('\\')
        || target.chars().any(char::is_control)
    {
        return false;
    }
    !target.split('/').any(|component| component == "..")
}

#[cfg(any(target_os = "macos", test))]
fn validate_macos_update_zip(archive_path: &Path) -> Result<(), String> {
    const INVALID: &str = "The update archive is malformed or unsafe to extract.";
    let mut file = fs::File::open(archive_path).map_err(|err| err.to_string())?;
    let file_len = file.metadata().map_err(|err| err.to_string())?.len();
    if !(22..=MAX_UPDATE_ASSET_BYTES).contains(&file_len) {
        return Err(INVALID.into());
    }
    let tail_len = file_len.min(22 + 65_535) as usize;
    let tail_offset = file_len - tail_len as u64;
    file.seek(SeekFrom::Start(tail_offset))
        .map_err(|err| err.to_string())?;
    let mut tail = vec![0_u8; tail_len];
    file.read_exact(&mut tail).map_err(|err| err.to_string())?;
    let eocd = (0..=tail_len - 22)
        .rev()
        .find(|&offset| {
            update_zip_u32(&tail, offset) == Some(0x0605_4b50)
                && update_zip_u16(&tail, offset + 20)
                    .is_some_and(|comment_len| offset + 22 + usize::from(comment_len) == tail_len)
        })
        .ok_or(INVALID)?;
    let (disk, cd_disk) = (
        update_zip_u16(&tail, eocd + 4),
        update_zip_u16(&tail, eocd + 6),
    );
    let (on_disk, total_u16) = (
        update_zip_u16(&tail, eocd + 8),
        update_zip_u16(&tail, eocd + 10),
    );
    let (cd_size_u32, cd_offset_u32) = (
        update_zip_u32(&tail, eocd + 12),
        update_zip_u32(&tail, eocd + 16),
    );
    let (Some(0), Some(0), Some(on_disk), Some(total_u16), Some(cd_size_u32), Some(cd_offset_u32)) = (
        disk,
        cd_disk,
        on_disk,
        total_u16,
        cd_size_u32,
        cd_offset_u32,
    ) else {
        return Err(INVALID.into());
    };
    if on_disk != total_u16 {
        return Err(INVALID.into());
    }
    let (total, cd_size, cd_offset) =
        if total_u16 == u16::MAX || cd_size_u32 == u32::MAX || cd_offset_u32 == u32::MAX {
            if eocd < 20 || update_zip_u32(&tail, eocd - 20) != Some(0x0706_4b50) {
                return Err(INVALID.into());
            }
            let zip64_eocd_offset = update_zip_u64(&tail, eocd - 12).ok_or(INVALID)?;
            if zip64_eocd_offset.saturating_add(56) > file_len {
                return Err(INVALID.into());
            }
            let mut z64 = [0_u8; 56];
            file.seek(SeekFrom::Start(zip64_eocd_offset))
                .map_err(|err| err.to_string())?;
            file.read_exact(&mut z64).map_err(|err| err.to_string())?;
            if update_zip_u32(&z64, 0) != Some(0x0606_4b50) {
                return Err(INVALID.into());
            }
            let total =
                usize::try_from(update_zip_u64(&z64, 32).ok_or(INVALID)?).map_err(|_| INVALID)?;
            let cd_size = update_zip_u64(&z64, 40).ok_or(INVALID)?;
            let cd_offset = update_zip_u64(&z64, 48).ok_or(INVALID)?;
            (total, cd_size, cd_offset)
        } else {
            (
                usize::from(total_u16),
                u64::from(cd_size_u32),
                u64::from(cd_offset_u32),
            )
        };
    if total > MAX_UPDATE_ZIP_ENTRIES
        || cd_size > 64 * 1024 * 1024
        || cd_offset
            .checked_add(cd_size)
            .is_none_or(|end| end > file_len)
    {
        return Err(INVALID.into());
    }
    file.seek(SeekFrom::Start(cd_offset))
        .map_err(|err| err.to_string())?;
    let mut cd = vec![0_u8; cd_size as usize];
    file.read_exact(&mut cd).map_err(|err| err.to_string())?;
    let mut cursor = 0_usize;
    let mut expanded_total = 0_u64;
    for _ in 0..total {
        if update_zip_u32(&cd, cursor) != Some(0x0201_4b50) {
            return Err(INVALID.into());
        }
        let made_by = update_zip_u16(&cd, cursor + 4).ok_or(INVALID)?;
        let flags = update_zip_u16(&cd, cursor + 8).ok_or(INVALID)?;
        let method = update_zip_u16(&cd, cursor + 10).ok_or(INVALID)?;
        let compressed_u32 = update_zip_u32(&cd, cursor + 20).ok_or(INVALID)?;
        let expanded_u32 = update_zip_u32(&cd, cursor + 24).ok_or(INVALID)?;
        let name_len = usize::from(update_zip_u16(&cd, cursor + 28).ok_or(INVALID)?);
        let extra_len = usize::from(update_zip_u16(&cd, cursor + 30).ok_or(INVALID)?);
        let comment_len = usize::from(update_zip_u16(&cd, cursor + 32).ok_or(INVALID)?);
        let external = update_zip_u32(&cd, cursor + 38).ok_or(INVALID)?;
        let local_u32 = update_zip_u32(&cd, cursor + 42).ok_or(INVALID)?;
        let name_end = cursor + 46 + name_len;
        let extra_end = name_end + extra_len;
        let next_cursor = extra_end + comment_len;
        if next_cursor > cd.len() || flags & 0x0001 != 0 {
            return Err(INVALID.into());
        }
        let name = std::str::from_utf8(&cd[cursor + 46..name_end]).map_err(|_| INVALID)?;
        let trimmed = name.trim_end_matches('/');
        if !safe_update_zip_entry_path(trimmed) {
            return Err("Update archive contains an unsafe file path.".into());
        }
        let mut expanded = u64::from(expanded_u32);
        let mut compressed = u64::from(compressed_u32);
        let mut local = u64::from(local_u32);
        if expanded_u32 == u32::MAX || compressed_u32 == u32::MAX || local_u32 == u32::MAX {
            let extra = &cd[name_end..extra_end];
            let mut pos = 0_usize;
            while pos + 4 <= extra.len() {
                let header_id = update_zip_u16(extra, pos).ok_or(INVALID)?;
                let size = usize::from(update_zip_u16(extra, pos + 2).ok_or(INVALID)?);
                pos += 4;
                if pos + size > extra.len() {
                    return Err(INVALID.into());
                }
                if header_id == 0x0001 {
                    let block = &extra[pos..pos + size];
                    let mut field = 0_usize;
                    if expanded_u32 == u32::MAX {
                        expanded = update_zip_u64(block, field).ok_or(INVALID)?;
                        field += 8;
                    }
                    if compressed_u32 == u32::MAX {
                        compressed = update_zip_u64(block, field).ok_or(INVALID)?;
                        field += 8;
                    }
                    if local_u32 == u32::MAX {
                        local = update_zip_u64(block, field).ok_or(INVALID)?;
                    }
                }
                pos += size;
            }
        }
        expanded_total = expanded_total
            .checked_add(expanded)
            .filter(|&sum| sum <= MAX_UPDATE_EXPANDED_BYTES)
            .ok_or("Update archive expands beyond the allowed size limit.")?;
        let unix_mode = if matches!(made_by >> 8, 3 | 19) {
            external >> 16
        } else {
            0
        };
        let file_type = unix_mode & 0o170_000;
        if !matches!(file_type, 0 | 0o040_000 | 0o100_000 | 0o120_000) {
            return Err("Update archive contains an unsupported special file.".into());
        }
        if local.saturating_add(30) > cd_offset {
            return Err(INVALID.into());
        }
        let mut lfh = [0_u8; 30];
        file.seek(SeekFrom::Start(local))
            .map_err(|err| err.to_string())?;
        file.read_exact(&mut lfh).map_err(|err| err.to_string())?;
        if update_zip_u32(&lfh, 0) != Some(0x0403_4b50) {
            return Err(INVALID.into());
        }
        let lfh_name_len = usize::from(update_zip_u16(&lfh, 26).ok_or(INVALID)?);
        let lfh_extra_len = u64::from(update_zip_u16(&lfh, 28).ok_or(INVALID)?);
        if lfh_name_len != name_len {
            return Err(INVALID.into());
        }
        let lfh_name_end = local
            .checked_add(30)
            .and_then(|v| v.checked_add(lfh_name_len as u64))
            .ok_or(INVALID)?;
        if lfh_name_end > cd_offset {
            return Err(INVALID.into());
        }
        let mut lfh_name_bytes = vec![0_u8; lfh_name_len];
        file.read_exact(&mut lfh_name_bytes)
            .map_err(|err| err.to_string())?;
        if lfh_name_bytes.as_slice() != &cd[cursor + 46..name_end] {
            return Err("Update archive header path mismatch.".into());
        }
        let data_offset = lfh_name_end.checked_add(lfh_extra_len).ok_or(INVALID)?;
        if data_offset
            .checked_add(compressed)
            .is_none_or(|end| end > cd_offset)
        {
            return Err(INVALID.into());
        }
        if file_type == 0o120_000 {
            if expanded > 4096 || compressed > 4096 || !matches!(method, 0 | 8) {
                return Err("Update archive contains an invalid symbolic link.".into());
            }
            file.seek(SeekFrom::Start(data_offset))
                .map_err(|err| err.to_string())?;
            let mut raw = vec![0_u8; compressed as usize];
            file.read_exact(&mut raw).map_err(|err| err.to_string())?;
            let target_bytes = if method == 0 {
                if raw.len() as u64 != expanded {
                    return Err("Update archive contains an invalid symbolic link.".into());
                }
                raw
            } else {
                let mut decoded = Vec::new();
                flate2::read::DeflateDecoder::new(raw.as_slice())
                    .take(4097)
                    .read_to_end(&mut decoded)
                    .map_err(|_| INVALID)?;
                if decoded.len() > 4096 || decoded.len() as u64 != expanded {
                    return Err("Update archive contains an invalid symbolic link.".into());
                }
                decoded
            };
            let target = std::str::from_utf8(&target_bytes)
                .map_err(|_| "Update archive contains a non-UTF-8 symbolic link.")?;
            if !symlink_target_stays_within_staging(trimmed, target) {
                return Err("Update archive contains a symbolic link escaping staging.".into());
            }
        }
        cursor = next_cursor;
    }
    Ok(())
}

fn request_has_digest_assets(request: &UpdateInstallRequest) -> bool {
    [
        request.sha256_asset_name.is_some(),
        request.sha256_browser_download_url.is_some(),
        request.sha256_size.is_some(),
    ]
    .into_iter()
    .all(std::convert::identity)
}

fn has_partial_digest_assets(request: &UpdateInstallRequest) -> bool {
    let fields = [
        request.sha256_asset_name.is_some(),
        request.sha256_browser_download_url.is_some(),
        request.sha256_size.is_some(),
    ];
    fields.into_iter().any(std::convert::identity)
        && !fields.into_iter().all(std::convert::identity)
}

fn request_has_ed25519_assets(request: &UpdateInstallRequest) -> bool {
    [
        request.ed25519_asset_name.is_some(),
        request.ed25519_browser_download_url.is_some(),
        request.ed25519_size.is_some(),
    ]
    .into_iter()
    .all(std::convert::identity)
}

fn has_partial_ed25519_assets(request: &UpdateInstallRequest) -> bool {
    let fields = [
        request.ed25519_asset_name.is_some(),
        request.ed25519_browser_download_url.is_some(),
        request.ed25519_size.is_some(),
    ];
    fields.into_iter().any(std::convert::identity)
        && !fields.into_iter().all(std::convert::identity)
}

fn request_has_manifest_assets(request: &UpdateInstallRequest) -> bool {
    [
        request.manifest_asset_name.is_some(),
        request.manifest_browser_download_url.is_some(),
        request.manifest_size.is_some(),
        request.manifest_signature_asset_name.is_some(),
        request.manifest_signature_browser_download_url.is_some(),
        request.manifest_signature_size.is_some(),
    ]
    .into_iter()
    .all(std::convert::identity)
}

fn has_partial_manifest_assets(request: &UpdateInstallRequest) -> bool {
    let fields = [
        request.manifest_asset_name.is_some(),
        request.manifest_browser_download_url.is_some(),
        request.manifest_size.is_some(),
        request.manifest_signature_asset_name.is_some(),
        request.manifest_signature_browser_download_url.is_some(),
        request.manifest_signature_size.is_some(),
    ];
    fields.into_iter().any(std::convert::identity)
        && !fields.into_iter().all(std::convert::identity)
}

#[cfg(any(target_os = "macos", test))]
fn should_verify_manifest(request: &UpdateInstallRequest) -> bool {
    request_has_digest_assets(request)
        && request_has_manifest_assets(request)
        && manifest_public_key().is_some()
}

#[cfg(any(target_os = "macos", test))]
fn manifest_public_key() -> Option<&'static str> {
    option_env!("BURETTE_UPDATE_MANIFEST_PUBLIC_KEY_HEX").and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

#[cfg(target_os = "macos")]
fn verify_update_manifest(
    manifest_bytes: &[u8],
    signature_text: &str,
) -> Result<UpdateManifest, String> {
    let public_key = manifest_public_key().ok_or_else(|| {
        "This Burette build does not contain an update manifest public key.".to_string()
    })?;
    verify_update_manifest_with_key(manifest_bytes, signature_text, public_key)
}

#[cfg(any(target_os = "macos", test))]
fn verify_update_manifest_with_key(
    manifest_bytes: &[u8],
    signature_text: &str,
    public_key_hex: &str,
) -> Result<UpdateManifest, String> {
    let public_key_bytes = hex_bytes(public_key_hex)?;
    let public_key: [u8; 32] = public_key_bytes
        .try_into()
        .map_err(|_| "Update manifest public key must be 32 bytes.".to_string())?;
    let verifying_key = VerifyingKey::from_bytes(&public_key)
        .map_err(|_| "Update manifest public key is invalid.".to_string())?;

    let signature_bytes = hex_bytes(signature_text)?;
    let signature = Signature::from_slice(&signature_bytes)
        .map_err(|_| "Update manifest signature must be 64 bytes.".to_string())?;
    verifying_key
        .verify(manifest_bytes, &signature)
        .map_err(|_| "Update manifest signature is invalid.".to_string())?;

    serde_json::from_slice(manifest_bytes)
        .map_err(|err| format!("Update manifest JSON is invalid: {err}"))
}

#[cfg(any(target_os = "macos", test))]
fn validate_update_manifest(
    manifest: &UpdateManifest,
    request: &UpdateInstallRequest,
) -> Result<(), String> {
    if manifest.schema_version != 1 {
        return Err("Update manifest schema version is unsupported.".into());
    }
    if manifest.tag_name != request.tag_name {
        return Err("Update manifest tag does not match the release request.".into());
    }
    if manifest.version != request.tag_name.trim_start_matches('v') {
        return Err("Update manifest version does not match the release tag.".into());
    }
    if manifest.asset_name != request.asset_name {
        return Err("Update manifest asset name does not match the release request.".into());
    }
    if manifest.asset_url != request.browser_download_url {
        return Err("Update manifest asset URL does not match the release request.".into());
    }
    if manifest.asset_size != request.size {
        return Err("Update manifest asset size does not match the release request.".into());
    }
    if manifest.bundle_id != APP_ID {
        return Err("Update manifest bundle id is invalid.".into());
    }
    if manifest.extension_id != EXTENSION_ID {
        return Err("Update manifest extension id is invalid.".into());
    }
    if manifest.minimum_system_version.trim().is_empty() {
        return Err("Update manifest minimum system version is missing.".into());
    }
    ensure_macos_version_at_least(&manifest.minimum_system_version)?;
    if !is_sha256_hex(&manifest.asset_sha256) {
        return Err("Update manifest archive SHA256 is invalid.".into());
    }
    Ok(())
}

fn verify_release_ed25519_signature(
    asset_bytes: &[u8],
    signature_text: &str,
) -> Result<(), String> {
    verify_release_ed25519_signature_with_key(
        asset_bytes,
        signature_text,
        RELEASE_SIGNING_PUBLIC_KEY_B64,
    )
}

fn verify_release_ed25519_signature_with_key(
    asset_bytes: &[u8],
    signature_text: &str,
    public_key_b64: &str,
) -> Result<(), String> {
    let public_key_bytes = base64::engine::general_purpose::STANDARD
        .decode(public_key_b64.trim())
        .map_err(|_| "Embedded Burette release public key is invalid.".to_string())?;
    let public_key: [u8; 32] = public_key_bytes
        .try_into()
        .map_err(|_| "Embedded Burette release public key must be 32 bytes.".to_string())?;
    let verifying_key = VerifyingKey::from_bytes(&public_key)
        .map_err(|_| "Embedded Burette release public key is invalid.".to_string())?;

    let signature_bytes = base64::engine::general_purpose::STANDARD
        .decode(signature_text.trim())
        .map_err(|_| "Release asset Ed25519 signature is malformed.".to_string())?;
    let signature = Signature::from_slice(&signature_bytes)
        .map_err(|_| "Release asset Ed25519 signature must be 64 bytes.".to_string())?;
    verifying_key.verify(asset_bytes, &signature).map_err(|_| {
        "Downloaded update is not signed by the trusted Burette publisher.".to_string()
    })?;
    Ok(())
}

#[cfg(any(windows, test))]
fn validate_windows_release_identity(
    request: &UpdateInstallRequest,
    current_version: &str,
) -> Result<(), String> {
    let release_version = request.tag_name.trim().trim_start_matches(['v', 'V']);
    if release_version.is_empty() {
        return Err("Release tag is empty.".into());
    }
    let comparison = compare_versions(release_version, current_version);
    let allow_same_version = request.allow_same_version.unwrap_or(false);
    if comparison < 0 || (comparison == 0 && !allow_same_version) {
        return Err(format!(
            "Release version {release_version} is not newer than {current_version}."
        ));
    }
    let expected_prefix = format!("burette_{}_", release_version.to_ascii_lowercase());
    let lower_asset = request.asset_name.to_ascii_lowercase();
    if !lower_asset.starts_with(&expected_prefix) || !lower_asset.ends_with("-setup.exe") {
        return Err(format!(
            "Windows installer name {} does not match release {}.",
            request.asset_name, request.tag_name
        ));
    }
    for url in [
        request.browser_download_url.as_str(),
        request
            .sha256_browser_download_url
            .as_deref()
            .unwrap_or_default(),
        request
            .ed25519_browser_download_url
            .as_deref()
            .unwrap_or_default(),
    ] {
        if !is_valid_release_download_url(url, Some(&request.tag_name), None) {
            return Err(format!(
                "Windows update asset URL must belong to release {}.",
                request.tag_name
            ));
        }
    }
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
fn validate_linux_release_identity(
    request: &UpdateInstallRequest,
    current_version: &str,
    expected_format: LinuxPackageFormat,
) -> Result<(), String> {
    let release_version = request.tag_name.trim().trim_start_matches(['v', 'V']);
    if release_version.is_empty() {
        return Err("Release tag is empty.".into());
    }
    let comparison = compare_versions(release_version, current_version);
    let allow_same_version = request.allow_same_version.unwrap_or(false);
    if comparison < 0 || (comparison == 0 && !allow_same_version) {
        return Err(format!(
            "Release version {release_version} is not newer than {current_version}."
        ));
    }
    let lower_version = release_version.to_ascii_lowercase();
    let lower_asset = request.asset_name.to_ascii_lowercase();
    let matches_format = match expected_format {
        LinuxPackageFormat::AppImage => {
            lower_asset.starts_with(&format!("burette_{lower_version}_"))
                && lower_asset.ends_with(".appimage")
        }
        LinuxPackageFormat::Deb => {
            lower_asset.starts_with(&format!("burette_{lower_version}_"))
                && lower_asset.ends_with(".deb")
        }
        LinuxPackageFormat::Rpm => {
            lower_asset.starts_with(&format!("burette-{lower_version}-"))
                && lower_asset.ends_with(".rpm")
        }
    };
    if !matches_format {
        return Err(format!(
            "Linux update asset {} does not match installed {:?} package for release {}.",
            request.asset_name, expected_format, request.tag_name
        ));
    }
    for url in [
        request.browser_download_url.as_str(),
        request
            .sha256_browser_download_url
            .as_deref()
            .unwrap_or_default(),
        request
            .ed25519_browser_download_url
            .as_deref()
            .unwrap_or_default(),
    ] {
        if !is_valid_release_download_url(url, Some(&request.tag_name), None) {
            return Err(format!(
                "Linux update asset URL must belong to release {}.",
                request.tag_name
            ));
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn find_downloaded_app(directory: &Path) -> Result<PathBuf, String> {
    let mut stack = vec![directory.to_path_buf()];
    while let Some(path) = stack.pop() {
        for entry in fs::read_dir(&path).map_err(|err| err.to_string())? {
            let entry = entry.map_err(|err| err.to_string())?;
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if path.extension().is_some_and(|extension| extension == "app")
                && read_plist_value(&path.join("Contents/Info.plist"), "CFBundleIdentifier")
                    .as_deref()
                    == Ok(APP_ID)
            {
                return Ok(path);
            }
            if meta.is_dir() {
                stack.push(path);
            }
        }
    }
    Err("The update archive does not contain Burette.app.".into())
}

#[cfg(target_os = "macos")]
fn validate_downloaded_app(
    app: &Path,
    current_version: &str,
    release_tag: &str,
    allow_same_version: bool,
) -> Result<(), String> {
    let info_plist = app.join("Contents/Info.plist");
    let bundle_id = read_plist_value(&info_plist, "CFBundleIdentifier")?;
    if bundle_id != APP_ID {
        return Err("The archive does not contain com.local.BuretteV10.".into());
    }

    let downloaded_version = read_plist_value(&info_plist, "CFBundleShortVersionString")?;
    let current_comparison = compare_versions(&downloaded_version, current_version);
    if current_comparison < 0 || (current_comparison == 0 && !allow_same_version) {
        return Err(format!(
            "Downloaded version {downloaded_version} is not newer than {current_version}."
        ));
    }
    let release_version = release_tag.trim_start_matches('v');
    if compare_versions(&downloaded_version, release_version) != 0 {
        return Err(format!(
            "Downloaded version {downloaded_version} does not match release {release_tag}."
        ));
    }

    let executable = app.join("Contents/MacOS/burette");
    if !executable.is_file() {
        return Err("The downloaded app executable is missing.".into());
    }

    validate_downloaded_app_signature(app)
}

#[cfg(target_os = "macos")]
fn validate_downloaded_app_signature(app: &Path) -> Result<(), String> {
    run_status(
        "/usr/bin/codesign",
        &["--verify", "--deep", "--strict", path_str(app)?],
    )?;

    let current_signature = code_signature_descriptor(&current_app_bundle()?)?;
    let downloaded_signature = code_signature_descriptor(app)?;
    let mode = validate_downloaded_app_descriptor(&current_signature, &downloaded_signature)?;
    if matches!(mode, DownloadSignatureMode::DeveloperId { .. }) {
        run_status(
            "/usr/sbin/spctl",
            &["--assess", "--type", "execute", path_str(app)?],
        )?;
    }
    validate_downloaded_extension_signature(app, &downloaded_signature, mode)?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn validate_downloaded_extension_signature(
    app: &Path,
    downloaded_app_signature: &CodeSignatureDescriptor,
    mode: DownloadSignatureMode,
) -> Result<(), String> {
    let extension = app
        .join("Contents")
        .join("PlugIns")
        .join("BurettePreview.appex");
    if !extension.is_dir() {
        return Err("Downloaded app is missing the Quick Look extension.".into());
    }
    let info_plist = extension.join("Contents").join("Info.plist");
    let bundle_id = read_plist_value(&info_plist, "CFBundleIdentifier")?;
    if bundle_id != EXTENSION_ID {
        return Err("Downloaded Quick Look extension bundle identifier is invalid.".into());
    }
    run_status(
        "/usr/bin/codesign",
        &["--verify", "--deep", "--strict", path_str(&extension)?],
    )?;
    let signature = code_signature_descriptor(&extension)?;
    if signature.identifier.as_deref() != Some(EXTENSION_ID) {
        return Err("Downloaded Quick Look extension signature identifier is invalid.".into());
    }
    match mode {
        DownloadSignatureMode::AdHoc => {
            if signature.is_ad_hoc != downloaded_app_signature.is_ad_hoc
                || signature.team_identifier != downloaded_app_signature.team_identifier
            {
                return Err(
                    "Downloaded Quick Look extension signature does not match the app.".into(),
                );
            }
        }
        DownloadSignatureMode::DeveloperId { team_identifier } => {
            if signature.team_identifier.as_deref() != Some(team_identifier.as_str())
                || signature.is_ad_hoc
            {
                return Err(
                    "Downloaded Quick Look extension signature does not match the app.".into(),
                );
            }
        }
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Debug, PartialEq, Eq)]
enum DownloadSignatureMode {
    AdHoc,
    DeveloperId { team_identifier: String },
}

#[cfg(any(target_os = "macos", test))]
fn validate_downloaded_app_descriptor(
    current_signature: &CodeSignatureDescriptor,
    downloaded_signature: &CodeSignatureDescriptor,
) -> Result<DownloadSignatureMode, String> {
    if downloaded_signature.identifier.as_deref() != Some(APP_ID) {
        return Err("Downloaded app signature identifier is invalid.".into());
    }
    if let Some(current_team) = current_signature.team_identifier.as_deref() {
        if downloaded_signature.team_identifier.as_deref() != Some(current_team) {
            return Err("Downloaded app TeamIdentifier does not match the installed app.".into());
        }
        if downloaded_signature.is_ad_hoc {
            return Err("Downloaded app is ad-hoc signed.".into());
        }
        return Ok(DownloadSignatureMode::DeveloperId {
            team_identifier: current_team.to_string(),
        });
    }
    if let Some(downloaded_team) = downloaded_signature.team_identifier.as_deref() {
        if downloaded_signature.is_ad_hoc {
            return Err("Downloaded app is ad-hoc signed.".into());
        }
        Ok(DownloadSignatureMode::DeveloperId {
            team_identifier: downloaded_team.to_string(),
        })
    } else {
        Ok(DownloadSignatureMode::AdHoc)
    }
}

#[cfg(target_os = "macos")]
fn launch_installer(
    app_data_dir: &Path,
    staged_app: &Path,
    current_app: &Path,
    destination_app: &Path,
    release_tag: &str,
) -> Result<InstallerProcessGuard, String> {
    let updates_dir = update_dir(app_data_dir, release_tag)?;
    let script = updates_dir.join(format!("install-{}.sh", safe_path_component(release_tag)));
    let log = updates_dir.join(format!("install-{}.log", safe_path_component(release_tag)));
    let body = installer_script(
        std::process::id(),
        staged_app,
        current_app,
        destination_app,
        &log,
    )?;
    fs::write(&script, body).map_err(|err| err.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&script)
            .map_err(|err| err.to_string())?
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&script, permissions).map_err(|err| err.to_string())?;
    }

    Command::new("/bin/bash")
        .arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(InstallerProcessGuard::new)
        .map_err(|err| format!("Could not launch the updater helper: {err}"))
}

#[cfg(any(target_os = "macos", test))]
fn installer_script(
    app_pid: u32,
    staged_app: &Path,
    current_app: &Path,
    destination_app: &Path,
    log: &Path,
) -> Result<String, String> {
    Ok(format!(
        r#"#!/bin/bash
set -euo pipefail

APP_PID={app_pid}
NEW_APP={new_app}
CURRENT_APP={current_app}
DEST_APP={destination_app}
APP_ID='{APP_ID}'
EXT_ID='{EXTENSION_ID}'
LEGACY_EXT_ID='com.local.BurreteV10.Preview'
LOG_FILE={log}

mkdir -p "$(dirname "$LOG_FILE")"
exec >>"$LOG_FILE" 2>&1
echo "== Burette updater $(date) =="
echo "new app: $NEW_APP"
echo "current app: $CURRENT_APP"
echo "destination: $DEST_APP"

for _ in $(seq 1 80); do
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
if kill -0 "$APP_PID" 2>/dev/null; then
  echo "error: Burette did not quit in time"
  exit 1
fi

clean_detritus() {{
  local path="$1"
  [ -e "$path" ] || return 0
  /usr/bin/xattr -cr "$path" 2>/dev/null || true
  /usr/bin/dot_clean -m "$path" 2>/dev/null || true
  /usr/bin/find "$path" \( -name '._*' -o -name '.DS_Store' \) -delete 2>/dev/null || true
}}

PARENT_DIR="$(dirname "$DEST_APP")"
TMP_APP="${{DEST_APP}}.updating"
BACKUP_APP="${{DEST_APP}}.previous"
mkdir -p "$PARENT_DIR"
rm -rf "$TMP_APP"
/bin/cp -R "$NEW_APP" "$TMP_APP"
clean_detritus "$TMP_APP"

ACTUAL_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$TMP_APP/Contents/Info.plist")"
if [ "$ACTUAL_ID" != "$APP_ID" ]; then
  echo "error: bundle id mismatch: $ACTUAL_ID"
  rm -rf "$TMP_APP"
  exit 1
fi

rm -rf "$BACKUP_APP"
if [ -d "$DEST_APP" ]; then
  /bin/mv "$DEST_APP" "$BACKUP_APP"
fi
if ! /bin/mv "$TMP_APP" "$DEST_APP"; then
  if [ -d "$BACKUP_APP" ]; then
    /bin/mv "$BACKUP_APP" "$DEST_APP"
  fi
  exit 1
fi
rm -rf "$BACKUP_APP"

APPEX="$DEST_APP/Contents/PlugIns/BurettePreview.appex"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ "$CURRENT_APP" != "$DEST_APP" ]; then
  [ -x "$LSREGISTER" ] && "$LSREGISTER" -u "$CURRENT_APP" || true
  /usr/bin/pluginkit -e ignore -i "$LEGACY_EXT_ID" 2>/dev/null || true
fi
[ -x "$LSREGISTER" ] && "$LSREGISTER" -f -R "$DEST_APP" || true
[ -d "$APPEX" ] && /usr/bin/pluginkit -a "$APPEX" 2>/dev/null || true
/usr/bin/pluginkit -e use -i "$EXT_ID" 2>/dev/null || true
/usr/bin/qlmanage -r >/dev/null 2>&1 || true
/usr/bin/qlmanage -r cache >/dev/null 2>&1 || true
/usr/bin/killall quicklookd >/dev/null 2>&1 || true
/usr/bin/killall Finder >/dev/null 2>&1 || true
sync_burette_codex_plugin() {{
  local plugin_src="$DEST_APP/Contents/Resources/plugins/burette-agent"
  if [ ! -f "$plugin_src/.codex-plugin/plugin.json" ]; then
    echo "codex plugin sync skipped: bundled plugin not found"
    return 0
  fi
  if [ -z "${{HOME:-}}" ]; then
    echo "codex plugin sync skipped: HOME is not set"
    return 0
  fi
  # Preserve native widget capability even when JavaScript is unavailable and
  # synchronization would otherwise use the Python cache fallback.
  local staged_plugin="$HOME/.codex/plugins/burette-marketplace/plugins/burette"
  if [ -f "$HOME/.codex/plugins/burette-widget-marketplace/plugins/burette/assets/native-workspace.html" ]; then
    staged_plugin="$HOME/.codex/plugins/burette-widget-marketplace/plugins/burette"
  fi
  local cloud_workspace="$HOME/.codex/plugins/burette-cloud-marketplace/plugins/burette-cloud-viewer"
  if [ -f "$cloud_workspace/assets/native-workspace.html" ]; then
    staged_plugin="$cloud_workspace"
  fi
  if [ -f "$staged_plugin/assets/native-workspace.html" ]; then
    local required
    for required in assets/native-workspace.html assets/native-workspace/manifest.json assets/local-viewer.html mcp/registrations/local-viewer/register.mjs scripts/mcp-app-session.mjs; do
      if [ ! -f "$plugin_src/$required" ]; then
        echo "codex plugin sync skipped: preserving installed native widget"
        return 0
      fi
    done
  fi
  # A plugin installed from a source checkout is newer than any bundled copy;
  # replacing it would silently downgrade the widget.
  local install_marker="$staged_plugin/.burette-agent-install.json"
  if [ -f "$install_marker" ] && ! /usr/bin/grep -q '\.app/Contents/Resources"' "$install_marker"; then
    echo "codex plugin sync skipped: preserving source checkout install"
    return 0
  fi
  local plugin_installer="$plugin_src/scripts/install-local.mjs"
  local javascript_bin
  javascript_bin="$(PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v node || PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v bun || true)"
  if [ -f "$plugin_installer" ] && [ -n "$javascript_bin" ]; then
    if BURETTE_APP_BUNDLE="$DEST_APP" PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" "$javascript_bin" "$plugin_installer"; then
      echo "codex plugin synced with bundled installer"
      return 0
    fi
    echo "warning: bundled Codex plugin installer failed; using cache fallback"
  fi
  # The legacy Python fallback owns a different marketplace. Never migrate a
  # native widget through it after a missing runtime or installer failure.
  if [ -f "$plugin_src/assets/native-workspace.html" ]; then
    echo "codex plugin sync skipped: native widget requires its bundled JavaScript installer"
    return 0
  fi
  local python_bin
  python_bin="$(PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v python3 || true)"
  if [ -z "$python_bin" ]; then
    echo "codex plugin sync skipped: python3 was not found"
    return 0
  fi
  BURETTE_PLUGIN_SRC="$plugin_src" BURETTE_DEST_APP="$DEST_APP" PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" "$python_bin" <<'PY' || echo "warning: Codex plugin sync failed"
import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

plugin_src = Path(os.environ["BURETTE_PLUGIN_SRC"])
dest_app = os.environ["BURETTE_DEST_APP"]
home = Path(os.environ["HOME"])
marketplace_path = home / ".agents" / "plugins" / "marketplace.json"
plugin_symlink = home / ".agents" / "plugins" / "burette"
plugin_source_root = home / ".codex" / "plugins" / "burette"
plugin_cache_root = home / ".codex" / "plugins" / "cache"
codex_config = home / ".codex" / "config.toml"

manifest = json.loads((plugin_src / ".codex-plugin" / "plugin.json").read_text(encoding="utf-8"))
plugin_version = str(manifest.get("version") or "").strip()
if not re.fullmatch(r"[0-9A-Za-z][0-9A-Za-z.+-]*", plugin_version):
    raise RuntimeError("bundled Codex plugin manifest has an invalid version")

def marketplace_name():
    if marketplace_path.exists():
        try:
            data = json.loads(marketplace_path.read_text(encoding="utf-8"))
            name = str(data.get("name") or "").strip()
            if name:
                return name
        except Exception:
            pass
    return "burette"

marketplace = marketplace_name()
install_root = plugin_cache_root / marketplace / "burette" / plugin_version
source_temporary = plugin_source_root.with_name(f"{{plugin_source_root.name}}.updating")
source_backup = plugin_source_root.with_name(f"{{plugin_source_root.name}}.previous")

shutil.rmtree(source_temporary, ignore_errors=True)
shutil.rmtree(source_backup, ignore_errors=True)
source_temporary.parent.mkdir(parents=True, exist_ok=True)
shutil.copytree(plugin_src, source_temporary, ignore=shutil.ignore_patterns("node_modules"))

if not (source_temporary / "mcp" / "lib" / "server-bundle.mjs").is_file():
    shutil.rmtree(source_temporary, ignore_errors=True)
    print("codex plugin sync skipped: bundled MCP server is unavailable")
    raise SystemExit(0)

(source_temporary / ".burette-agent-install.json").write_text(
    json.dumps(
        {{
            "appBundle": dest_app,
            "installedAt": datetime.now(timezone.utc).isoformat(),
            "version": plugin_version,
        }},
        indent=2,
    )
    + "\n",
    encoding="utf-8",
)

if plugin_source_root.exists():
    plugin_source_root.rename(source_backup)
try:
    source_temporary.rename(plugin_source_root)
except Exception:
    if source_backup.exists():
        source_backup.rename(plugin_source_root)
    raise
shutil.rmtree(source_backup, ignore_errors=True)

plugin_symlink.parent.mkdir(parents=True, exist_ok=True)
if plugin_symlink.is_symlink() or plugin_symlink.is_file():
    plugin_symlink.unlink()
if not plugin_symlink.exists():
    plugin_symlink.symlink_to(plugin_source_root)

marketplace_path.parent.mkdir(parents=True, exist_ok=True)
marketplace_data = {{"name": marketplace, "interface": {{"displayName": "Burette" if marketplace == "burette" else marketplace}}, "plugins": []}}
if marketplace_path.exists():
    try:
        marketplace_data = json.loads(marketplace_path.read_text(encoding="utf-8"))
    except Exception:
        pass
marketplace_data["name"] = marketplace
marketplace_data["interface"] = marketplace_data.get("interface") or {{"displayName": "Burette" if marketplace == "burette" else marketplace}}
plugins = [plugin for plugin in marketplace_data.get("plugins", []) if plugin.get("name") != "burette"]
plugins.append(
    {{
        "name": "burette",
        "source": {{"source": "local", "path": "./.codex/plugins/burette"}},
        "policy": {{"installation": "AVAILABLE", "authentication": "ON_INSTALL", "products": ["CODEX"]}},
        "category": "Scientific Research",
    }}
)
marketplace_data["plugins"] = plugins
marketplace_path.write_text(json.dumps(marketplace_data, indent=2) + "\n", encoding="utf-8")

temporary = install_root.with_name(f"{{install_root.name}}.updating")
backup = install_root.with_name(f"{{install_root.name}}.previous")
shutil.rmtree(temporary, ignore_errors=True)
shutil.rmtree(backup, ignore_errors=True)
temporary.parent.mkdir(parents=True, exist_ok=True)
shutil.copytree(plugin_source_root, temporary, symlinks=True)
if install_root.exists():
    install_root.rename(backup)
try:
    temporary.rename(install_root)
except Exception:
    if backup.exists():
        backup.rename(install_root)
    raise
shutil.rmtree(backup, ignore_errors=True)

codex_config.parent.mkdir(parents=True, exist_ok=True)
existing = codex_config.read_text(encoding="utf-8") if codex_config.exists() else ""
cleaned = re.sub(r'\n?\[plugins\."burette@[^"]+"\]\n(?:[^\n\[]*\n)*', "\n", existing)
cleaned = re.sub(r"\n{{3,}}", "\n\n", cleaned).rstrip()
plugin_block = f'[plugins."burette@{{marketplace}}"]\nenabled = true\n'
if f'[plugins."burette@{{marketplace}}"]' not in cleaned:
    cleaned = f"{{cleaned}}\n\n{{plugin_block}}" if cleaned else plugin_block
codex_config.write_text(cleaned.rstrip() + "\n", encoding="utf-8")

print(f"codex plugin synced with cache fallback: {{install_root}}")
PY
}}
sync_burette_codex_plugin
[ -x "$LSREGISTER" ] && "$LSREGISTER" -u "$NEW_APP" || true
rm -rf "$NEW_APP"
/usr/bin/open "$DEST_APP"
if [ "$CURRENT_APP" != "$DEST_APP" ]; then
  rm -rf "$CURRENT_APP"
fi
echo "update installed"
"#,
        new_app = shell_quote(path_str(staged_app)?),
        current_app = shell_quote(path_str(current_app)?),
        destination_app = shell_quote(path_str(destination_app)?),
        log = shell_quote(path_str(log)?),
    ))
}

#[cfg(windows)]
fn current_windows_install_target() -> Result<(PathBuf, PathBuf), String> {
    use crate::preview::runtime_utils::SimplifiedCanonicalize;

    let executable = std::env::current_exe().map_err(|err| err.to_string())?;
    let executable = executable.canonicalize_simplified().unwrap_or(executable);
    let install_dir = executable
        .parent()
        .ok_or_else(|| "Could not resolve Burette installation directory.".to_string())?
        .to_path_buf();
    let exe_name = executable
        .file_name()
        .filter(|name| !name.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("Burette.exe"));
    let target_exe = install_dir.join(exe_name);
    Ok((install_dir, target_exe))
}

#[cfg(windows)]
fn powershell_program() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe")
}

#[cfg(windows)]
fn launch_windows_installer(
    app_data_dir: &Path,
    installer_path: &Path,
    install_dir: &Path,
    target_exe: &Path,
    release_tag: &str,
) -> Result<InstallerProcessGuard, String> {
    let updates_dir = update_dir(app_data_dir, release_tag)?;
    let safe_tag = safe_path_component(release_tag);
    let script = updates_dir.join(format!("install-{safe_tag}.ps1"));
    let log = updates_dir.join(format!("install-{safe_tag}.log"));
    let cleanup_paths = [
        installer_path.to_path_buf(),
        PathBuf::from(format!("{}.sha256", installer_path.display())),
        PathBuf::from(format!("{}.ed25519", installer_path.display())),
    ];
    let body = windows_installer_script(
        std::process::id(),
        installer_path,
        install_dir,
        target_exe,
        &log,
        &cleanup_paths,
    )?;
    // Write UTF-8 with BOM so Windows PowerShell 5.1 preserves non-ASCII paths.
    let mut bytes = Vec::with_capacity(body.len() + 3);
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(body.as_bytes());
    fs::write(&script, bytes).map_err(|err| err.to_string())?;

    runtime_utils::background_command(powershell_program())
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(InstallerProcessGuard::new)
        .map_err(|err| format!("Could not launch the Windows updater helper: {err}"))
}

#[cfg(any(windows, test))]
fn windows_installer_script(
    app_pid: u32,
    installer_path: &Path,
    install_dir: &Path,
    target_exe: &Path,
    log: &Path,
    cleanup_paths: &[PathBuf],
) -> Result<String, String> {
    let cleanup_items = cleanup_paths
        .iter()
        .map(|path| Ok(powershell_quote(path_str(path)?)))
        .collect::<Result<Vec<_>, String>>()?
        .join(", ");
    Ok(format!(
        r#"$ErrorActionPreference = 'Stop'
$appPid = {app_pid}
$installerPath = {installer_path}
$installDir = {install_dir}
$targetExe = {target_exe}
$logFile = {log}
$cleanupPaths = @({cleanup_items})

function Write-Log([string]$message) {{
  $timestamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Add-Content -LiteralPath $logFile -Value "[$timestamp] $message" -Encoding UTF8
}}

$logDir = Split-Path -Parent $logFile
if ($logDir -and -not (Test-Path -LiteralPath $logDir)) {{
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
}}

Write-Log '== Burette Windows updater =='
Write-Log "installer: $installerPath"
Write-Log "install dir: $installDir"
Write-Log "target exe: $targetExe"

$exited = $false
for ($i = 0; $i -lt 120; $i++) {{
  if (-not (Get-Process -Id $appPid -ErrorAction SilentlyContinue)) {{
    $exited = $true
    break
  }}
  Start-Sleep -Milliseconds 250
}}
if (-not $exited) {{
  Write-Log 'error: Burette did not quit in time'
  exit 1
}}

Start-Sleep -Seconds 1
$installPrefix = $installDir.TrimEnd('\') + '\'
for ($i = 0; $i -lt 20; $i++) {{
  $stray = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {{
    $_.Id -ne $PID -and $_.Path -and $_.Path.StartsWith($installPrefix, [System.StringComparison]::OrdinalIgnoreCase)
  }})
  if ($stray.Count -eq 0) {{
    break
  }}
  if ($i -eq 19) {{
    foreach ($proc in $stray) {{
      Write-Log "stopping leftover worker pid=$($proc.Id) path=$($proc.Path)"
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }}
    Start-Sleep -Milliseconds 500
  }} else {{
    Start-Sleep -Milliseconds 250
  }}
}}

Write-Log 'starting silent NSIS installer'
$installer = Start-Process -FilePath $installerPath -ArgumentList ('/S /D=' + $installDir) -Wait -PassThru
Write-Log "installer exit code: $($installer.ExitCode)"
if ($installer.ExitCode -ne 0) {{
  exit $installer.ExitCode
}}

if (Test-Path -LiteralPath $targetExe) {{
  Write-Log 'relaunching Burette'
  Start-Process -FilePath $targetExe -WorkingDirectory $installDir
}} else {{
  Write-Log "warning: expected executable not found at $targetExe"
}}

foreach ($path in $cleanupPaths) {{
  if ($path -and (Test-Path -LiteralPath $path)) {{
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  }}
}}
Write-Log 'update installed'
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
"#,
        installer_path = powershell_quote(path_str(installer_path)?),
        install_dir = powershell_quote(path_str(install_dir)?),
        target_exe = powershell_quote(path_str(target_exe)?),
        log = powershell_quote(path_str(log)?),
    ))
}

#[cfg(any(windows, test))]
fn powershell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(target_os = "linux")]
fn command_exists_on_linux(program: &str) -> bool {
    Command::new("sh")
        .args(["-c", &format!("command -v {program} >/dev/null 2>&1")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(target_os = "linux")]
fn current_linux_install_target() -> Result<InstallTarget, String> {
    if let Some(appimage_os) = std::env::var_os("APPIMAGE") {
        let appimage = PathBuf::from(appimage_os);
        if appimage.is_file() {
            let working_dir = appimage
                .parent()
                .ok_or_else(|| "Could not resolve AppImage directory.".to_string())?
                .to_path_buf();
            return Ok(InstallTarget {
                format: LinuxPackageFormat::AppImage,
                target_exe: appimage,
                working_dir,
            });
        }
    }

    let executable = std::env::current_exe().map_err(|err| err.to_string())?;
    let canonical_exe = fs::canonicalize(&executable).unwrap_or(executable);
    let working_dir = canonical_exe
        .parent()
        .ok_or_else(|| "Could not resolve Burette executable directory.".to_string())?
        .to_path_buf();

    if !command_exists_on_linux("pkexec") {
        return Err(
            "Automatic package updates on Linux require PolicyKit (pkexec); download the package from GitHub Releases instead.".into(),
        );
    }

    if Command::new("dpkg-query")
        .arg("-S")
        .arg(&canonical_exe)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
    {
        return Ok(InstallTarget {
            format: LinuxPackageFormat::Deb,
            target_exe: canonical_exe,
            working_dir,
        });
    }

    if Command::new("rpm")
        .arg("-qf")
        .arg(&canonical_exe)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
    {
        return Ok(InstallTarget {
            format: LinuxPackageFormat::Rpm,
            target_exe: canonical_exe,
            working_dir,
        });
    }

    Err("Automatic in-place updates on Linux require an AppImage, deb, or rpm installation.".into())
}

#[cfg(target_os = "linux")]
fn launch_linux_installer(
    app_data_dir: &Path,
    installer_path: &Path,
    format: LinuxPackageFormat,
    working_dir: &Path,
    target_exe: &Path,
    release_tag: &str,
) -> Result<InstallerProcessGuard, String> {
    let updates_dir = update_dir(app_data_dir, release_tag)?;
    let safe_tag = safe_path_component(release_tag);
    let script = updates_dir.join(format!("install-{safe_tag}.sh"));
    let log = updates_dir.join(format!("install-{safe_tag}.log"));
    let cleanup_paths = [
        installer_path.to_path_buf(),
        PathBuf::from(format!("{}.sha256", installer_path.display())),
        PathBuf::from(format!("{}.ed25519", installer_path.display())),
    ];
    let body = linux_installer_script(
        std::process::id(),
        format,
        installer_path,
        working_dir,
        target_exe,
        &log,
        &cleanup_paths,
    )?;
    fs::write(&script, body).map_err(|err| err.to_string())?;
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&script)
            .map_err(|err| err.to_string())?
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&script, permissions).map_err(|err| err.to_string())?;
    }
    Command::new("/bin/bash")
        .arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(InstallerProcessGuard::new)
        .map_err(|err| format!("Could not launch the Linux updater helper: {err}"))
}

#[cfg(any(target_os = "linux", test))]
fn linux_installer_script(
    app_pid: u32,
    format: LinuxPackageFormat,
    installer_path: &Path,
    working_dir: &Path,
    target_exe: &Path,
    log: &Path,
    cleanup_paths: &[PathBuf],
) -> Result<String, String> {
    let cleanup_lines = cleanup_paths
        .iter()
        .map(|path| Ok(format!("rm -f -- {}", shell_quote(path_str(path)?))))
        .collect::<Result<Vec<_>, String>>()?;
    let cleanup_block = cleanup_lines.join("\n");
    let install_step = match format {
        LinuxPackageFormat::AppImage => r#"TMP_APPIMAGE="${TARGET_EXE}.updating"
BACKUP_APPIMAGE="${TARGET_EXE}.previous"
rm -f -- "$TMP_APPIMAGE" "$BACKUP_APPIMAGE"
cp -f -- "$INSTALLER_PATH" "$TMP_APPIMAGE"
chmod 0755 "$TMP_APPIMAGE"
if [ -f "$TARGET_EXE" ]; then
  mv -f -- "$TARGET_EXE" "$BACKUP_APPIMAGE"
fi
if ! mv -f -- "$TMP_APPIMAGE" "$TARGET_EXE"; then
  if [ -f "$BACKUP_APPIMAGE" ]; then
    mv -f -- "$BACKUP_APPIMAGE" "$TARGET_EXE"
  fi
  echo "error: failed to replace AppImage"
  exit 1
fi
rm -f -- "$BACKUP_APPIMAGE""#
            .to_string(),
        LinuxPackageFormat::Deb => r#"STAGE_DIR="$(mktemp -d /tmp/burette-update.XXXXXX)"
chmod 0755 "$STAGE_DIR"
STAGE_PKG="$STAGE_DIR/$(basename "$INSTALLER_PATH")"
cp -f -- "$INSTALLER_PATH" "$STAGE_PKG"
chmod 0644 "$STAGE_PKG"
set +e
pkexec /bin/sh -c 'if command -v apt-get >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades "$1"; else dpkg -i "$1"; fi' _ "$STAGE_PKG"
INSTALL_STATUS=$?
set -e
rm -rf -- "$STAGE_DIR"
if [ "$INSTALL_STATUS" -ne 0 ]; then
  echo "error: deb package install exited with $INSTALL_STATUS"
  if [ -x "$TARGET_EXE" ]; then
    (cd "$WORKING_DIR" && env -u APPDIR -u APPIMAGE -u ARGV0 -u OWD "$TARGET_EXE" >/dev/null 2>&1 &)
  fi
  exit "$INSTALL_STATUS"
fi"#
            .to_string(),
        LinuxPackageFormat::Rpm => r#"STAGE_DIR="$(mktemp -d /tmp/burette-update.XXXXXX)"
chmod 0755 "$STAGE_DIR"
STAGE_PKG="$STAGE_DIR/$(basename "$INSTALLER_PATH")"
cp -f -- "$INSTALLER_PATH" "$STAGE_PKG"
chmod 0644 "$STAGE_PKG"
set +e
pkexec /bin/sh -c 'if command -v dnf >/dev/null 2>&1; then dnf install -y "$1"; elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive install --allow-unsigned-rpm "$1"; else rpm -Uvh --replacepkgs "$1"; fi' _ "$STAGE_PKG"
INSTALL_STATUS=$?
set -e
rm -rf -- "$STAGE_DIR"
if [ "$INSTALL_STATUS" -ne 0 ]; then
  echo "error: rpm package install exited with $INSTALL_STATUS"
  if [ -x "$TARGET_EXE" ]; then
    (cd "$WORKING_DIR" && env -u APPDIR -u APPIMAGE -u ARGV0 -u OWD "$TARGET_EXE" >/dev/null 2>&1 &)
  fi
  exit "$INSTALL_STATUS"
fi"#
            .to_string(),
    };
    Ok(format!(
        r#"#!/bin/bash
set -euo pipefail

APP_PID={app_pid}
INSTALLER_PATH={installer_path}
WORKING_DIR={working_dir}
TARGET_EXE={target_exe}
LOG_FILE={log}

mkdir -p "$(dirname "$LOG_FILE")"
exec >>"$LOG_FILE" 2>&1
echo "== Burette Linux updater $(date) =="
echo "installer: $INSTALLER_PATH"
echo "target exe: $TARGET_EXE"

for _ in $(seq 1 120); do
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
if kill -0 "$APP_PID" 2>/dev/null; then
  echo "error: Burette did not quit in time"
  exit 1
fi

{install_step}

if [ -x "$TARGET_EXE" ]; then
  echo "relaunching Burette"
  (cd "$WORKING_DIR" && env -u APPDIR -u APPIMAGE -u ARGV0 -u OWD "$TARGET_EXE" >/dev/null 2>&1 &)
else
  echo "warning: expected executable not found at $TARGET_EXE"
fi

{cleanup_block}
echo "update installed"
rm -f -- "$0"
"#,
        installer_path = shell_quote(path_str(installer_path)?),
        working_dir = shell_quote(path_str(working_dir)?),
        target_exe = shell_quote(path_str(target_exe)?),
        log = shell_quote(path_str(log)?),
    ))
}

#[cfg(any(target_os = "macos", test))]
fn canonical_update_destination(current_app: &Path) -> PathBuf {
    if current_app
        .file_name()
        .is_some_and(|name| name == "Burrete.app")
    {
        current_app.with_file_name("Burette.app")
    } else {
        current_app.to_path_buf()
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn relocate_legacy_install_on_startup() -> Result<bool, String> {
    let current_app = current_app_bundle()?;
    let destination_app = canonical_update_destination(&current_app);
    if current_app == destination_app {
        return Ok(false);
    }

    let bundle_id = read_plist_value(
        &current_app.join("Contents/Info.plist"),
        "CFBundleIdentifier",
    )?;
    if !should_relocate_legacy_install(&current_app, &bundle_id) {
        return Ok(false);
    }

    let pid = std::process::id();
    let temporary_dir = std::env::temp_dir();
    let script = temporary_dir.join(format!("burette-relocate-{pid}.sh"));
    let log = temporary_dir.join(format!("burette-relocate-{pid}.log"));
    fs::write(
        &script,
        legacy_relocation_script(pid, &current_app, &destination_app, &log)?,
    )
    .map_err(|error| error.to_string())?;
    let mut permissions = fs::metadata(&script)
        .map_err(|error| error.to_string())?
        .permissions();
    use std::os::unix::fs::PermissionsExt;
    permissions.set_mode(0o755);
    fs::set_permissions(&script, permissions).map_err(|error| error.to_string())?;

    Command::new("/bin/bash")
        .arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| true)
        .map_err(|error| format!("Could not launch the app migration helper: {error}"))
}

#[cfg(any(target_os = "macos", test))]
fn should_relocate_legacy_install(current_app: &Path, bundle_id: &str) -> bool {
    canonical_update_destination(current_app) != current_app
        && bundle_id == APP_ID
        && !current_app
            .components()
            .any(|component| component.as_os_str() == "AppTranslocation")
}

#[cfg(any(target_os = "macos", test))]
fn legacy_relocation_script(
    app_pid: u32,
    current_app: &Path,
    destination_app: &Path,
    log: &Path,
) -> Result<String, String> {
    Ok(format!(
        r#"#!/bin/bash
set -euo pipefail

APP_PID={app_pid}
CURRENT_APP={current_app}
DEST_APP={destination_app}
APP_ID='{APP_ID}'
EXT_ID='{EXTENSION_ID}'
LEGACY_EXT_ID='com.local.BurreteV10.Preview'
LOG_FILE={log}

exec >>"$LOG_FILE" 2>&1
echo "== Burette app migration $(date) =="

for _ in $(seq 1 80); do
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
if kill -0 "$APP_PID" 2>/dev/null; then
  echo "error: Burette did not quit in time"
  exit 1
fi

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
[ -x "$LSREGISTER" ] && "$LSREGISTER" -u "$CURRENT_APP" || true
/usr/bin/pluginkit -e ignore -i "$LEGACY_EXT_ID" 2>/dev/null || true

BACKUP_APP="${{DEST_APP}}.previous"
rm -rf "$BACKUP_APP"
if [ -d "$DEST_APP" ]; then
  /bin/mv "$DEST_APP" "$BACKUP_APP"
fi
if ! /bin/mv "$CURRENT_APP" "$DEST_APP"; then
  if [ -d "$BACKUP_APP" ]; then
    /bin/mv "$BACKUP_APP" "$DEST_APP"
  fi
  exit 1
fi
rm -rf "$BACKUP_APP"

APPEX="$DEST_APP/Contents/PlugIns/BurettePreview.appex"
[ -x "$LSREGISTER" ] && "$LSREGISTER" -f -R "$DEST_APP" || true
[ -d "$APPEX" ] && /usr/bin/pluginkit -a "$APPEX" 2>/dev/null || true
/usr/bin/pluginkit -e use -i "$EXT_ID" 2>/dev/null || true
/usr/bin/qlmanage -r >/dev/null 2>&1 || true
/usr/bin/qlmanage -r cache >/dev/null 2>&1 || true
/usr/bin/killall quicklookd >/dev/null 2>&1 || true

PLUGIN_INSTALLER="$DEST_APP/Contents/Resources/plugins/burette-agent/scripts/install-local.mjs"
JAVASCRIPT_BIN="$(PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v node || PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v bun || true)"
if [ -f "$PLUGIN_INSTALLER" ] && [ -n "$JAVASCRIPT_BIN" ]; then
  BURETTE_APP_BUNDLE="$DEST_APP" PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" "$JAVASCRIPT_BIN" "$PLUGIN_INSTALLER" || true
fi

/usr/bin/open "$DEST_APP"
rm -f "$0"
echo "app migration complete"
"#,
        current_app = shell_quote(path_str(current_app)?),
        destination_app = shell_quote(path_str(destination_app)?),
        log = shell_quote(path_str(log)?),
    ))
}

#[cfg(target_os = "macos")]
fn current_app_bundle() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|err| err.to_string())?;
    let macos_dir = executable
        .parent()
        .ok_or_else(|| "Could not resolve app executable directory.".to_string())?;
    let contents_dir = macos_dir
        .parent()
        .ok_or_else(|| "Could not resolve app Contents directory.".to_string())?;
    let app = contents_dir
        .parent()
        .ok_or_else(|| "Could not resolve app bundle directory.".to_string())?;
    Ok(app.to_path_buf())
}

fn update_dir(app_data_dir: &Path, release_tag: &str) -> Result<PathBuf, String> {
    let directory = app_data_dir
        .join("Updates")
        .join(safe_path_component(release_tag));
    fs::create_dir_all(&directory).map_err(|err| err.to_string())?;
    Ok(directory)
}

#[cfg(target_os = "macos")]
fn read_plist_value(plist: &Path, key: &str) -> Result<String, String> {
    let output = Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", &format!("Print :{key}")])
        .arg(plist)
        .output()
        .map_err(|err| err.to_string())?;
    if !output.status.success() {
        return Err(format!("Could not read {key} from {}.", plist.display()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[cfg(target_os = "macos")]
fn code_signature_descriptor(app: &Path) -> Result<CodeSignatureDescriptor, String> {
    let output = Command::new("/usr/bin/codesign")
        .args(["-dv", "--verbose=4"])
        .arg(app)
        .output()
        .map_err(|err| err.to_string())?;
    if !output.status.success() {
        return Err(format!("codesign failed for {}.", app.display()));
    }
    let text = String::from_utf8_lossy(&output.stderr);
    let mut identifier = None;
    let mut team_identifier = None;
    let mut is_ad_hoc = false;
    for line in text.lines().map(str::trim) {
        if let Some(value) = line.strip_prefix("Identifier=") {
            identifier = Some(value.to_string());
        } else if let Some(value) = line.strip_prefix("TeamIdentifier=") {
            if !value.is_empty() && value != "not set" {
                team_identifier = Some(value.to_string());
            }
        } else if line == "Signature=adhoc" || line.contains("(adhoc") {
            is_ad_hoc = true;
        }
    }
    Ok(CodeSignatureDescriptor {
        identifier,
        team_identifier,
        is_ad_hoc,
    })
}

#[cfg(any(target_os = "macos", test))]
struct CodeSignatureDescriptor {
    identifier: Option<String>,
    team_identifier: Option<String>,
    is_ad_hoc: bool,
}

#[cfg(target_os = "macos")]
fn run_status(executable: &str, arguments: &[&str]) -> Result<(), String> {
    let status = Command::new(executable)
        .args(arguments)
        .status()
        .map_err(|err| format!("Could not start {executable}: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{executable} exited with status {status}."))
    }
}

fn remove_path_if_exists(path: &Path) -> Result<(), String> {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => {
            fs::remove_dir_all(path).map_err(|err| err.to_string())
        }
        Ok(_) => fs::remove_file(path).map_err(|err| err.to_string()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

fn cleanup_downloads(paths: &[&Path]) -> Result<(), String> {
    for path in paths {
        remove_path_if_exists(path)?;
    }
    Ok(())
}

fn read_expected_sha256(path: &Path) -> Result<String, String> {
    let text = fs::read_to_string(path).map_err(|err| err.to_string())?;
    let digest = text
        .split_whitespace()
        .next()
        .ok_or_else(|| "Release digest asset is empty.".to_string())?
        .to_ascii_lowercase();
    if !is_sha256_hex(&digest) {
        return Err("Release digest asset does not start with a SHA256 hex digest.".into());
    }
    Ok(digest)
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path)
        .map_err(|err| format!("Could not open {} for SHA256: {err}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|err| format!("Could not read {} for SHA256: {err}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let mut digest = String::with_capacity(64);
    for byte in hasher.finalize() {
        use std::fmt::Write as _;
        let _ = write!(&mut digest, "{byte:02x}");
    }
    Ok(digest)
}

#[cfg(any(target_os = "macos", test))]
fn ensure_macos_version_at_least(minimum: &str) -> Result<(), String> {
    let output = Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .map_err(|err| format!("Could not determine macOS version: {err}"))?;
    if !output.status.success() {
        return Err("Could not determine macOS version.".into());
    }
    let current = String::from_utf8_lossy(&output.stdout);
    if compare_versions(current.trim(), minimum) < 0 {
        return Err(format!(
            "This update requires macOS {minimum} or newer; this Mac is running {}.",
            current.trim()
        ));
    }
    Ok(())
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|character| character.is_ascii_hexdigit())
}

#[cfg(any(target_os = "macos", test))]
fn hex_bytes(value: &str) -> Result<Vec<u8>, String> {
    let normalized: String = value
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();
    if !normalized.len().is_multiple_of(2) {
        return Err("Hex value has odd length.".into());
    }
    let mut bytes = Vec::with_capacity(normalized.len() / 2);
    for index in (0..normalized.len()).step_by(2) {
        let byte = u8::from_str_radix(&normalized[index..index + 2], 16)
            .map_err(|_| "Hex value contains non-hex characters.".to_string())?;
        bytes.push(byte);
    }
    Ok(bytes)
}

#[cfg(any(target_os = "macos", target_os = "linux", windows, test))]
fn path_str(path: &Path) -> Result<&str, String> {
    path.to_str()
        .ok_or_else(|| format!("Path is not valid UTF-8: {}", path.display()))
}

fn safe_path_component(value: &str) -> String {
    let safe: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_') {
                character
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = safe.trim_matches(['.', '-']);
    if trimmed.is_empty() {
        "release".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(target_os = "macos")]
fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(any(target_os = "macos", target_os = "linux", windows, test))]
fn compare_versions(left: &str, right: &str) -> i8 {
    let left_version = parse_version(left);
    let right_version = parse_version(right);
    let count = left_version.core.len().max(right_version.core.len());
    for index in 0..count {
        let left = left_version.core.get(index).copied().unwrap_or(0);
        let right = right_version.core.get(index).copied().unwrap_or(0);
        if left != right {
            return if left > right { 1 } else { -1 };
        }
    }
    compare_prerelease(&left_version.prerelease, &right_version.prerelease)
}

#[cfg(any(target_os = "macos", target_os = "linux", windows, test))]
#[derive(Clone, Debug, PartialEq, Eq)]
struct ParsedVersion {
    core: Vec<u64>,
    prerelease: Vec<PrereleaseIdentifier>,
}

#[cfg(any(target_os = "macos", target_os = "linux", windows, test))]
#[derive(Clone, Debug, PartialEq, Eq)]
enum PrereleaseIdentifier {
    Numeric(u64),
    Text(String),
}

#[cfg(any(target_os = "macos", target_os = "linux", windows, test))]
fn parse_version(value: &str) -> ParsedVersion {
    let trimmed = value
        .trim()
        .strip_prefix(['v', 'V'])
        .unwrap_or(value.trim());
    let release = trimmed
        .split_once('+')
        .map(|(prefix, _)| prefix)
        .unwrap_or(trimmed);
    let (core, prerelease) = match release.split_once('-') {
        Some((core, prerelease)) => (core, prerelease),
        None => (release, ""),
    };
    ParsedVersion {
        core: core
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect(),
        prerelease: if prerelease.is_empty() {
            Vec::new()
        } else {
            prerelease
                .split('.')
                .filter(|part| !part.is_empty())
                .map(|part| match part.parse::<u64>() {
                    Ok(value) => PrereleaseIdentifier::Numeric(value),
                    Err(_) => PrereleaseIdentifier::Text(part.to_string()),
                })
                .collect()
        },
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", windows, test))]
fn compare_prerelease(left: &[PrereleaseIdentifier], right: &[PrereleaseIdentifier]) -> i8 {
    if left.is_empty() && right.is_empty() {
        return 0;
    }
    if left.is_empty() {
        return 1;
    }
    if right.is_empty() {
        return -1;
    }

    let count = left.len().max(right.len());
    for index in 0..count {
        let Some(left_identifier) = left.get(index) else {
            return -1;
        };
        let Some(right_identifier) = right.get(index) else {
            return 1;
        };
        match (left_identifier, right_identifier) {
            (
                PrereleaseIdentifier::Numeric(left_value),
                PrereleaseIdentifier::Numeric(right_value),
            ) => {
                if left_value != right_value {
                    return if left_value > right_value { 1 } else { -1 };
                }
            }
            (PrereleaseIdentifier::Numeric(_), PrereleaseIdentifier::Text(_)) => return -1,
            (PrereleaseIdentifier::Text(_), PrereleaseIdentifier::Numeric(_)) => return 1,
            (PrereleaseIdentifier::Text(left_value), PrereleaseIdentifier::Text(right_value)) => {
                if left_value != right_value {
                    return if left_value > right_value { 1 } else { -1 };
                }
            }
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const TEST_PUBLIC_KEY_HEX: &str =
        "9c5fe2e84e83317228f7792b06428614f83ecdc3531e9a1949b48d1914822065";
    const TEST_MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "tagName": "v0.10.32",
  "version": "0.10.32",
  "assetName": "Burette-0.10.32.zip",
  "assetUrl": "https://github.com/SergeiNikolenko/Burette/releases/download/v0.10.32/Burette-0.10.32.zip",
  "assetSize": 12345,
  "assetSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "bundleId": "com.local.BuretteV10",
  "extensionId": "com.local.BuretteV10.Preview",
  "minimumSystemVersion": "12.0"
}
"#;
    const TEST_SIGNATURE_HEX: &str = "e9f4d47940c0006b3f02dc1d6a6b4b29349796870f798c8c3db4ff511bc9342c0f23bf1c9a11401e3293dbc1572b1220cc1664b3b186eaf8cce2172d350b5307";

    fn install_request() -> UpdateInstallRequest {
        UpdateInstallRequest {
            tag_name: "v0.10.32".to_string(),
            asset_name: "Burette-0.10.32.zip".to_string(),
            browser_download_url: "https://github.com/SergeiNikolenko/Burette/releases/download/v0.10.32/Burette-0.10.32.zip".to_string(),
            size: 12345,
            sha256_asset_name: Some("Burette-0.10.32.zip.sha256".to_string()),
            sha256_browser_download_url: Some("https://github.com/SergeiNikolenko/Burette/releases/download/v0.10.32/Burette-0.10.32.zip.sha256".to_string()),
            sha256_size: Some(80),
            ed25519_asset_name: None,
            ed25519_browser_download_url: None,
            ed25519_size: None,
            manifest_asset_name: Some("Burette-0.10.32.zip.manifest.json".to_string()),
            manifest_browser_download_url: Some("https://github.com/SergeiNikolenko/Burette/releases/download/v0.10.32/Burette-0.10.32.zip.manifest.json".to_string()),
            manifest_size: Some(TEST_MANIFEST.len() as u64),
            manifest_signature_asset_name: Some("Burette-0.10.32.zip.manifest.json.sig".to_string()),
            manifest_signature_browser_download_url: Some("https://github.com/SergeiNikolenko/Burette/releases/download/v0.10.32/Burette-0.10.32.zip.manifest.json.sig".to_string()),
            manifest_signature_size: Some(TEST_SIGNATURE_HEX.len() as u64 + 1),
            allow_same_version: None,
        }
    }

    #[test]
    fn accepts_legacy_zip_only_requests() {
        let mut request = install_request();
        request.sha256_asset_name = None;
        request.sha256_browser_download_url = None;
        request.sha256_size = None;
        request.manifest_asset_name = None;
        request.manifest_browser_download_url = None;
        request.manifest_size = None;
        request.manifest_signature_asset_name = None;
        request.manifest_signature_browser_download_url = None;
        request.manifest_signature_size = None;

        validate_request_for_platform(&request, false)
            .expect("legacy zip-only request should remain supported");
        assert!(!should_verify_manifest(&request));
    }

    #[test]
    fn accepts_digest_only_requests() {
        let mut request = install_request();
        request.manifest_asset_name = None;
        request.manifest_browser_download_url = None;
        request.manifest_size = None;
        request.manifest_signature_asset_name = None;
        request.manifest_signature_browser_download_url = None;
        request.manifest_signature_size = None;

        validate_request_for_platform(&request, false)
            .expect("sha256-only request should be supported");
        assert!(!should_verify_manifest(&request));
        assert!(request_has_digest_assets(&request));
    }

    #[test]
    fn compare_versions_orders_prereleases_before_stable() {
        assert_eq!(compare_versions("1.0.0-alpha", "1.0.0"), -1);
        assert_eq!(compare_versions("1.0.0", "1.0.0-alpha"), 1);
    }

    #[test]
    fn compare_versions_orders_prerelease_identifiers() {
        assert_eq!(compare_versions("v0.10.35-beta.2", "0.10.35-beta.1"), 1);
        assert_eq!(compare_versions("0.10.35-beta.1", "0.10.35-beta.2"), -1);
    }

    #[test]
    fn compare_versions_ignores_build_metadata() {
        assert_eq!(compare_versions("0.10.35+build.7", "v0.10.35"), 0);
    }

    #[test]
    fn compare_versions_accepts_uppercase_v_prefix() {
        assert_eq!(compare_versions("V1.0.0", "1.0.0"), 0);
        assert_eq!(compare_versions("V1.0.1", "1.0.0"), 1);
    }

    #[test]
    fn download_title_drops_the_tag_prefix() {
        assert_eq!(download_title("v1.0.32"), "Downloading Burette 1.0.32");
        assert_eq!(download_title("1.0.32"), "Downloading Burette 1.0.32");
    }

    #[test]
    fn download_progress_value_maps_archive_fraction_to_update_stage() {
        assert_eq!(download_progress_value(0, 100), DOWNLOAD_PROGRESS_START);
        assert_eq!(download_progress_value(100, 100), DOWNLOAD_PROGRESS_END);
        assert_eq!(
            download_progress_value(50, 100),
            DOWNLOAD_PROGRESS_START + (DOWNLOAD_PROGRESS_END - DOWNLOAD_PROGRESS_START) * 0.5
        );
    }

    #[test]
    fn format_download_detail_includes_transferred_size_and_speed() {
        assert_eq!(
            format_download_detail(16_855_040, 203_428_538, 64_204.8),
            "16 MiB of 194 MiB · 63 KiB/s"
        );
        assert_eq!(
            format_download_detail(2_621_440, 203_428_538, 1_310_720.0),
            "2.5 MiB of 194 MiB · 1.2 MiB/s"
        );
        assert_eq!(
            format_download_detail(250_000_000, 203_428_538, 0.0),
            "194 MiB of 194 MiB · 0 B/s"
        );
    }

    #[test]
    fn rejects_partial_integrity_sidecars() {
        let mut request = install_request();
        request.manifest_signature_asset_name = None;

        let error = validate_request_for_platform(&request, false)
            .expect_err("partial sidecars must be rejected");
        assert!(error.contains("complete digest set"));
    }

    // The manifest carries a minimum macOS version; Linux never installs in place.
    #[cfg(target_os = "macos")]
    #[test]
    fn verifies_signed_update_manifest_and_request_binding() {
        let manifest = verify_update_manifest_with_key(
            TEST_MANIFEST.as_bytes(),
            TEST_SIGNATURE_HEX,
            TEST_PUBLIC_KEY_HEX,
        )
        .expect("signed test manifest should verify");

        validate_update_manifest(&manifest, &install_request())
            .expect("manifest should match request");
    }

    #[test]
    fn rejects_tampered_update_manifest() {
        let tampered = TEST_MANIFEST.replace("12345", "12346");
        let error = verify_update_manifest_with_key(
            tampered.as_bytes(),
            TEST_SIGNATURE_HEX,
            TEST_PUBLIC_KEY_HEX,
        )
        .expect_err("tampered manifest must fail signature verification");

        assert!(error.contains("signature is invalid"));
    }

    #[test]
    fn rejects_update_manifest_request_mismatch() {
        let manifest = verify_update_manifest_with_key(
            TEST_MANIFEST.as_bytes(),
            TEST_SIGNATURE_HEX,
            TEST_PUBLIC_KEY_HEX,
        )
        .expect("signed test manifest should verify");
        let mut request = install_request();
        request.asset_name = "Other.zip".to_string();

        let error = validate_update_manifest(&manifest, &request)
            .expect_err("manifest must be bound to the selected release asset");
        assert!(error.contains("asset name"));
    }

    #[test]
    fn ad_hoc_install_accepts_ad_hoc_downloads() {
        let current = CodeSignatureDescriptor {
            identifier: Some(APP_ID.to_string()),
            team_identifier: None,
            is_ad_hoc: true,
        };
        let downloaded = CodeSignatureDescriptor {
            identifier: Some(APP_ID.to_string()),
            team_identifier: None,
            is_ad_hoc: true,
        };

        assert_eq!(
            validate_downloaded_app_descriptor(&current, &downloaded)
                .expect("ad-hoc update should be allowed"),
            DownloadSignatureMode::AdHoc
        );
    }

    #[test]
    fn ad_hoc_install_accepts_developer_signed_downloads() {
        let current = CodeSignatureDescriptor {
            identifier: Some(APP_ID.to_string()),
            team_identifier: None,
            is_ad_hoc: true,
        };
        let downloaded = CodeSignatureDescriptor {
            identifier: Some(APP_ID.to_string()),
            team_identifier: Some("TEAM123".to_string()),
            is_ad_hoc: false,
        };

        assert_eq!(
            validate_downloaded_app_descriptor(&current, &downloaded)
                .expect("developer-signed update should be allowed"),
            DownloadSignatureMode::DeveloperId {
                team_identifier: "TEAM123".to_string(),
            }
        );
    }

    #[test]
    fn developer_signed_install_still_requires_same_team() {
        let current = CodeSignatureDescriptor {
            identifier: Some(APP_ID.to_string()),
            team_identifier: Some("TEAM123".to_string()),
            is_ad_hoc: false,
        };
        let downloaded = CodeSignatureDescriptor {
            identifier: Some(APP_ID.to_string()),
            team_identifier: Some("OTHER999".to_string()),
            is_ad_hoc: false,
        };

        let error = validate_downloaded_app_descriptor(&current, &downloaded)
            .expect_err("mismatched team must still be rejected");
        assert!(error.contains("TeamIdentifier"));
    }

    #[test]
    fn update_exit_confirmation_gates_installer_continuation() {
        tauri::async_runtime::block_on(async {
            let stopped = Cell::new(0);
            let proceeded = Cell::new(0);
            let cancelled = continue_after_exit_confirmation(
                Ok(None::<u8>),
                || stopped.set(stopped.get() + 1),
                |_: u8| async {
                    proceeded.set(proceeded.get() + 1);
                    Ok(true)
                },
            )
            .await;
            assert_eq!(cancelled, Ok(false));
            assert_eq!(stopped.get(), 1);
            assert_eq!(proceeded.get(), 0);

            stopped.set(0);
            let blocked = continue_after_exit_confirmation(
                Err::<Option<u8>, _>("blocked".to_string()),
                || stopped.set(stopped.get() + 1),
                |_: u8| async {
                    proceeded.set(proceeded.get() + 1);
                    Ok(true)
                },
            )
            .await;
            assert_eq!(blocked, Err("blocked".to_string()));
            assert_eq!(stopped.get(), 1);
            assert_eq!(proceeded.get(), 0);

            stopped.set(0);
            let received_permit = Cell::new(0);
            let proceeded_ref = &proceeded;
            let received_permit_ref = &received_permit;
            let continued = continue_after_exit_confirmation(
                Ok(Some(7_u8)),
                || stopped.set(stopped.get() + 1),
                |permit| async move {
                    proceeded_ref.set(proceeded_ref.get() + 1);
                    received_permit_ref.set(permit);
                    Ok(true)
                },
            )
            .await;
            assert_eq!(continued, Ok(true));
            assert_eq!(stopped.get(), 0);
            assert_eq!(proceeded.get(), 1);
            assert_eq!(received_permit.get(), 7);
        });
    }

    #[test]
    fn terminates_and_reaps_a_running_installer_helper() {
        // `ping -n 30` is the stock Windows way to wait about 30 seconds.
        let mut child = if cfg!(windows) {
            let mut command = Command::new("ping");
            command
                .args(["-n", "30", "127.0.0.1"])
                .stdout(Stdio::null());
            command
        } else {
            let mut command = Command::new("/bin/sleep");
            command.arg("30");
            command
        }
        .spawn()
        .expect("spawn sleep helper");

        terminate_installer_helper(&mut child).expect("terminate helper");
        assert!(child.try_wait().expect("query helper").is_some());
    }

    #[test]
    fn accepts_an_installer_helper_that_already_exited() {
        let mut child = if cfg!(windows) {
            let mut command = Command::new("cmd");
            command.args(["/C", "exit", "0"]);
            command
        } else {
            Command::new("/usr/bin/true")
        }
        .spawn()
        .expect("spawn completed helper");
        child.wait().expect("wait for completed helper");

        terminate_installer_helper(&mut child).expect("reap completed helper");
    }

    #[test]
    fn legacy_bundle_name_updates_to_the_canonical_app_path() {
        assert_eq!(
            canonical_update_destination(Path::new("/Applications/Burrete.app")),
            PathBuf::from("/Applications/Burette.app")
        );
        assert_eq!(
            canonical_update_destination(Path::new("/Applications/Burette.app")),
            PathBuf::from("/Applications/Burette.app")
        );
    }

    #[test]
    fn installer_unregisters_and_removes_the_legacy_bundle() {
        let script = installer_script(
            42,
            Path::new("/tmp/staged/Burette.app"),
            Path::new("/Applications/Burrete.app"),
            Path::new("/Applications/Burette.app"),
            Path::new("/tmp/install.log"),
        )
        .expect("render installer");

        assert!(script.contains("CURRENT_APP='/Applications/Burrete.app'"));
        assert!(script.contains("DEST_APP='/Applications/Burette.app'"));
        assert!(script.contains("\"$LSREGISTER\" -u \"$CURRENT_APP\""));
        assert!(script.contains("com.local.BurreteV10.Preview"));
        assert!(script.contains("\"$LSREGISTER\" -u \"$NEW_APP\""));
        assert!(script.contains("rm -rf \"$NEW_APP\""));
        assert!(!script.contains("/usr/bin/swift"));
        assert!(script.contains("rm -rf \"$CURRENT_APP\""));
        assert!(script.contains("/usr/bin/open \"$DEST_APP\""));
        assert!(
            script.find("/usr/bin/open \"$DEST_APP\"") < script.find("rm -rf \"$CURRENT_APP\"")
        );
    }

    #[test]
    fn startup_relocation_only_moves_new_identity_from_the_legacy_path() {
        assert!(should_relocate_legacy_install(
            Path::new("/Applications/Burrete.app"),
            APP_ID
        ));
        assert!(!should_relocate_legacy_install(
            Path::new("/Applications/Burrete.app"),
            "com.local.BurreteV10"
        ));
        assert!(!should_relocate_legacy_install(
            Path::new("/Applications/Burette.app"),
            APP_ID
        ));
        assert!(!should_relocate_legacy_install(
            Path::new("/private/var/folders/example/AppTranslocation/ABC/d/Burrete.app"),
            APP_ID
        ));
    }

    #[test]
    fn startup_relocation_replaces_the_path_and_reregisters_the_app() {
        let script = legacy_relocation_script(
            42,
            Path::new("/Applications/Burrete.app"),
            Path::new("/Applications/Burette.app"),
            Path::new("/tmp/relocate.log"),
        )
        .expect("render relocation helper");

        assert!(script.contains("\"$LSREGISTER\" -u \"$CURRENT_APP\""));
        assert!(script.contains("/bin/mv \"$CURRENT_APP\" \"$DEST_APP\""));
        assert!(script.contains("\"$LSREGISTER\" -f -R \"$DEST_APP\""));
        assert!(!script.contains("/usr/bin/swift"));
        assert!(script.contains("/usr/bin/open \"$DEST_APP\""));
    }

    fn windows_install_request() -> UpdateInstallRequest {
        UpdateInstallRequest {
            tag_name: "v2026.11.38".to_string(),
            asset_name: "Burette_2026.11.38_x64-setup.exe".to_string(),
            browser_download_url: "https://github.com/SergeiNikolenko/Burette/releases/download/v2026.11.38/Burette_2026.11.38_x64-setup.exe".to_string(),
            size: 98_765_432,
            sha256_asset_name: Some("Burette_2026.11.38_x64-setup.exe.sha256".to_string()),
            sha256_browser_download_url: Some("https://github.com/SergeiNikolenko/Burette/releases/download/v2026.11.38/Burette_2026.11.38_x64-setup.exe.sha256".to_string()),
            sha256_size: Some(99),
            ed25519_asset_name: Some("Burette_2026.11.38_x64-setup.exe.ed25519".to_string()),
            ed25519_browser_download_url: Some("https://github.com/SergeiNikolenko/Burette/releases/download/v2026.11.38/Burette_2026.11.38_x64-setup.exe.ed25519".to_string()),
            ed25519_size: Some(89),
            manifest_asset_name: None,
            manifest_browser_download_url: None,
            manifest_size: None,
            manifest_signature_asset_name: None,
            manifest_signature_browser_download_url: None,
            manifest_signature_size: None,
            allow_same_version: None,
        }
    }

    #[test]
    fn windows_request_requires_digest_and_ed25519_signature() {
        let request = windows_install_request();
        assert_eq!(
            validate_request_for_platform(&request, true)
                .expect("signed Windows NSIS request should validate"),
            UpdatePackageKind::WindowsNsisInstaller
        );
        validate_windows_release_identity(&request, "2026.11.37")
            .expect("newer Windows release should be accepted");

        let mut unsigned = windows_install_request();
        unsigned.ed25519_asset_name = None;
        unsigned.ed25519_browser_download_url = None;
        unsigned.ed25519_size = None;
        let error = validate_request_for_platform(&unsigned, true)
            .expect_err("unsigned Windows installer must be rejected");
        assert!(error.contains("Ed25519"));

        let downgrade = validate_windows_release_identity(&request, "2026.11.38")
            .expect_err("same version without opt-in must be rejected");
        assert!(downgrade.contains("not newer"));

        let mut mismatched_name = windows_install_request();
        mismatched_name.asset_name = "Burette_2026.11.39_x64-setup.exe".to_string();
        let mismatch = validate_windows_release_identity(&mismatched_name, "2026.11.37")
            .expect_err("installer name must match release tag");
        assert!(mismatch.contains("does not match release"));
    }

    #[test]
    fn verifies_ed25519_release_signature_and_rejects_tampering() {
        // RFC 8032 test vector 1 (empty message) + pinned Burette key decode check.
        let pinned_bytes = base64::engine::general_purpose::STANDARD
            .decode(RELEASE_SIGNING_PUBLIC_KEY_B64.trim())
            .expect("pinned release key must be valid base64");
        let pinned_array: [u8; 32] = pinned_bytes
            .try_into()
            .expect("pinned release key must be 32 bytes");
        VerifyingKey::from_bytes(&pinned_array).expect("pinned release key must be valid Ed25519");

        let public_key_b64 = base64::engine::general_purpose::STANDARD
            .encode(hex_bytes(TEST_PUBLIC_KEY_HEX).expect("valid test public key hex"));
        let signature_b64 = base64::engine::general_purpose::STANDARD
            .encode(hex_bytes(TEST_SIGNATURE_HEX).expect("valid test signature hex"));
        verify_release_ed25519_signature_with_key(
            TEST_MANIFEST.as_bytes(),
            &signature_b64,
            &public_key_b64,
        )
        .expect("valid Ed25519 signature should verify");

        let error = verify_release_ed25519_signature_with_key(
            b"tampered installer bytes",
            &signature_b64,
            &public_key_b64,
        )
        .expect_err("tampered payload must fail verification");
        assert!(error.contains("trusted Burette publisher"));
    }

    #[test]
    fn computes_file_sha256_in_pure_rust() {
        let path = std::env::temp_dir().join(format!(
            "burette-updater-sha256-{}.bin",
            uuid::Uuid::new_v4()
        ));
        fs::write(&path, b"abc").expect("write temp file");
        let digest = file_sha256(&path).expect("hash temp file");
        let _ = fs::remove_file(&path);
        assert_eq!(
            digest,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn renders_windows_silent_nsis_updater_script_with_escaped_paths() {
        let script = windows_installer_script(
            4242,
            Path::new(r"C:\Users\O'Brien\AppData\Roaming\com.local.BuretteV10\Updates\v2026.11.38\Burette_2026.11.38_x64-setup.exe"),
            Path::new(r"C:\Users\O'Brien\AppData\Local\Burette"),
            Path::new(r"C:\Users\O'Brien\AppData\Local\Burette\Burette.exe"),
            Path::new(r"C:\Users\O'Brien\AppData\Roaming\com.local.BuretteV10\Updates\v2026.11.38\install-v2026.11.38.log"),
            &[PathBuf::from(r"C:\temp\Burette_2026.11.38_x64-setup.exe")],
        )
        .expect("render Windows updater script");

        assert!(script.contains("$appPid = 4242"));
        assert!(script.contains("O''Brien"));
        assert!(script.contains("('/S /D=' + $installDir)"));
        assert!(script.contains("Start-Process -FilePath $targetExe -WorkingDirectory $installDir"));
        assert!(script.contains("Remove-Item -LiteralPath $PSCommandPath"));
    }

    fn linux_install_request(asset_name: &str) -> UpdateInstallRequest {
        UpdateInstallRequest {
            tag_name: "v2026.11.40".to_string(),
            asset_name: asset_name.to_string(),
            browser_download_url: format!(
                "https://github.com/SergeiNikolenko/Burette/releases/download/v2026.11.40/{asset_name}"
            ),
            size: 120_000_000,
            sha256_asset_name: Some(format!("{asset_name}.sha256")),
            sha256_browser_download_url: Some(format!(
                "https://github.com/SergeiNikolenko/Burette/releases/download/v2026.11.40/{asset_name}.sha256"
            )),
            sha256_size: Some(98),
            ed25519_asset_name: Some(format!("{asset_name}.ed25519")),
            ed25519_browser_download_url: Some(format!(
                "https://github.com/SergeiNikolenko/Burette/releases/download/v2026.11.40/{asset_name}.ed25519"
            )),
            ed25519_size: Some(89),
            manifest_asset_name: None,
            manifest_browser_download_url: None,
            manifest_size: None,
            manifest_signature_asset_name: None,
            manifest_signature_browser_download_url: None,
            manifest_signature_size: None,
            allow_same_version: None,
        }
    }

    #[test]
    fn linux_requests_validate_signed_appimage_deb_and_rpm_packages() {
        let appimage = linux_install_request("Burette_2026.11.40_amd64.AppImage");
        assert_eq!(
            validate_request_for_target(&appimage, RequestPlatform::Linux)
                .expect("signed AppImage should validate"),
            UpdatePackageKind::LinuxAppImage
        );
        validate_linux_release_identity(&appimage, "2026.11.39", LinuxPackageFormat::AppImage)
            .expect("matching AppImage identity should pass");

        let deb = linux_install_request("Burette_2026.11.40_amd64.deb");
        assert_eq!(
            validate_request_for_target(&deb, RequestPlatform::Linux)
                .expect("signed deb should validate"),
            UpdatePackageKind::LinuxDeb
        );
        validate_linux_release_identity(&deb, "2026.11.39", LinuxPackageFormat::Deb)
            .expect("matching deb identity should pass");

        let rpm = linux_install_request("Burette-2026.11.40-1.x86_64.rpm");
        assert_eq!(
            validate_request_for_target(&rpm, RequestPlatform::Linux)
                .expect("signed rpm should validate"),
            UpdatePackageKind::LinuxRpm
        );
        validate_linux_release_identity(&rpm, "2026.11.39", LinuxPackageFormat::Rpm)
            .expect("matching rpm identity should pass");

        validate_linux_release_identity(&deb, "2026.11.39", LinuxPackageFormat::Rpm)
            .expect_err("deb asset must be rejected for rpm install");

        let mut unsigned = linux_install_request("Burette_2026.11.40_amd64.AppImage");
        unsigned.ed25519_asset_name = None;
        unsigned.ed25519_browser_download_url = None;
        unsigned.ed25519_size = None;
        let err = validate_request_for_target(&unsigned, RequestPlatform::Linux)
            .expect_err("unsigned Linux asset must be rejected");
        assert!(err.contains("Ed25519"));
    }

    #[test]
    fn renders_linux_appimage_and_pkexec_updater_scripts() {
        let appimage_script = linux_installer_script(
            9001,
            LinuxPackageFormat::AppImage,
            Path::new("/home/alice/.local/share/com.local.BuretteV10/Updates/v2026.11.40/Burette_2026.11.40_amd64.AppImage"),
            Path::new("/home/alice/Applications"),
            Path::new("/home/alice/Applications/Burette.AppImage"),
            Path::new("/home/alice/.local/share/com.local.BuretteV10/Updates/v2026.11.40/install.log"),
            &[PathBuf::from("/tmp/staged.AppImage")],
        )
        .expect("render AppImage updater");
        assert!(appimage_script.contains("chmod 0755 \"$TMP_APPIMAGE\""));
        assert!(appimage_script.contains("env -u APPDIR -u APPIMAGE -u ARGV0 -u OWD"));
        assert!(!appimage_script.contains("pkexec"));

        let deb_script = linux_installer_script(
            9002,
            LinuxPackageFormat::Deb,
            Path::new("/home/alice/.local/share/com.local.BuretteV10/Updates/v2026.11.40/Burette_2026.11.40_amd64.deb"),
            Path::new("/usr/bin"),
            Path::new("/usr/bin/Burette"),
            Path::new("/home/alice/.local/share/com.local.BuretteV10/Updates/v2026.11.40/install.log"),
            &[],
        )
        .expect("render deb updater");
        assert!(deb_script.contains("pkexec /bin/sh -c"));
        assert!(deb_script.contains("apt-get install -y --allow-downgrades"));
    }

    #[test]
    fn release_url_validation_rejects_traversal_and_enforces_exact_release_path() {
        assert!(is_valid_release_download_url(
            "https://github.com/SergeiNikolenko/Burette/releases/download/v2026.12.35/Burette-2026.12.35.zip",
            Some("v2026.12.35"),
            Some("Burette-2026.12.35.zip"),
        ));
        for bad in [
            "https://github.com/SergeiNikolenko/Burette/releases/download/../../../attacker/repo/releases/download/v1/evil.zip",
            "https://github.com/SergeiNikolenko/Burette/releases/download/%2e%2e/evil.zip",
            "https://github.com/SergeiNikolenko/Burette/releases/download/v1/sub/Burette.zip",
            "https://github.com/SergeiNikolenko/Burette/releases/download/v1/Burette.zip?foo=1",
            "https://github.com/SergeiNikolenko/Burette/releases/download/v1/Burette.zip#frag",
            "https://github.com/SergeiNikolenko/Burette/releases/download/v1/Burette.zip\t",
            "https://github.com/SergeiNikolenko/Burette/releases/download/v1/Burette.zip\n",
        ] {
            assert!(!is_valid_release_download_url(bad, None, None), "{bad}");
        }
        let cmd = curl_download_command(
            "2026.12.35",
            "https://github.com/SergeiNikolenko/Burette/releases/download/v2026.12.35/Burette.zip",
            Path::new("/tmp/Burette.zip"),
            MAX_UPDATE_ASSET_BYTES,
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args.first().map(String::as_str), Some("--disable"));
        assert!(args.windows(2).any(|w| w == ["--proto", "=https"]));
        assert!(args.windows(2).any(|w| w == ["--proto-redir", "=https"]));
        assert!(args.windows(2).any(|w| w == ["--max-redirs", "5"]));
        assert!(args.windows(2).any(|w| w[0] == "--max-filesize"));
    }

    #[test]
    fn macos_update_zip_validation_allows_internal_framework_symlinks_and_rejects_escapes() {
        fn build_stored_zip(files: &[(&str, &str, &[u8], u32, u8)]) -> Vec<u8> {
            let (mut body, mut directory) = (Vec::new(), Vec::new());
            for &(lfh_name, cd_name, data, mode, create_system) in files {
                let mut crc = flate2::Crc::new();
                crc.update(data);
                let offset = body.len() as u32;
                body.extend_from_slice(&0x0403_4b50_u32.to_le_bytes());
                body.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
                body.extend_from_slice(&crc.sum().to_le_bytes());
                body.extend_from_slice(&(data.len() as u32).to_le_bytes());
                body.extend_from_slice(&(data.len() as u32).to_le_bytes());
                body.extend_from_slice(&(lfh_name.len() as u16).to_le_bytes());
                body.extend_from_slice(&[0, 0]);
                body.extend_from_slice(lfh_name.as_bytes());
                body.extend_from_slice(data);
                directory.extend_from_slice(&0x0201_4b50_u32.to_le_bytes());
                directory.extend_from_slice(&[20, create_system, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
                directory.extend_from_slice(&crc.sum().to_le_bytes());
                directory.extend_from_slice(&(data.len() as u32).to_le_bytes());
                directory.extend_from_slice(&(data.len() as u32).to_le_bytes());
                directory.extend_from_slice(&(cd_name.len() as u16).to_le_bytes());
                directory.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
                directory.extend_from_slice(&(mode << 16).to_le_bytes());
                directory.extend_from_slice(&offset.to_le_bytes());
                directory.extend_from_slice(cd_name.as_bytes());
            }
            let (cd_offset, cd_size, count) = (
                body.len() as u32,
                directory.len() as u32,
                files.len() as u16,
            );
            body.extend_from_slice(&directory);
            body.extend_from_slice(&0x0605_4b50_u32.to_le_bytes());
            body.extend_from_slice(&[0, 0, 0, 0]);
            body.extend_from_slice(&count.to_le_bytes());
            body.extend_from_slice(&count.to_le_bytes());
            body.extend_from_slice(&cd_size.to_le_bytes());
            body.extend_from_slice(&cd_offset.to_le_bytes());
            body.extend_from_slice(&[0, 0]);
            body
        }

        assert!(symlink_target_stays_within_staging(
            "Burette.app/Contents/Frameworks/Sparkle.framework/Versions/Current",
            "B"
        ));
        assert!(symlink_target_stays_within_staging(
            "Burette.app/Contents/Frameworks/Sparkle.framework/Sparkle",
            "Versions/Current/Sparkle"
        ));
        assert!(!symlink_target_stays_within_staging(
            "Burette.app/evil",
            "../../outside"
        ));
        assert!(!symlink_target_stays_within_staging(
            "Burette.app/a/l1",
            "../b"
        ));
        assert!(!symlink_target_stays_within_staging(
            "Burette.app/evil",
            "/etc/passwd"
        ));
        let dir = std::env::temp_dir().join(format!("burette-updzip-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("test.zip");
        let good = build_stored_zip(&[
            (
                "Burette.app/Contents/Frameworks/Sparkle.framework/Versions/Current",
                "Burette.app/Contents/Frameworks/Sparkle.framework/Versions/Current",
                b"B",
                0o120_777,
                3,
            ),
            (
                "Burette.app/Contents/Info.plist",
                "Burette.app/Contents/Info.plist",
                b"<plist/>",
                0o100_644,
                3,
            ),
        ]);
        fs::write(&archive, good).unwrap();
        validate_macos_update_zip(&archive).expect("internal framework symlink should pass");

        let escaping = build_stored_zip(&[(
            "Burette.app/evil",
            "Burette.app/evil",
            b"../../etc/passwd",
            0o120_777,
            3,
        )]);
        fs::write(&archive, escaping).unwrap();
        assert!(validate_macos_update_zip(&archive).is_err());

        let darwin_symlink = build_stored_zip(&[(
            "Burette.app/osx_link",
            "Burette.app/osx_link",
            b"/etc/passwd",
            0o120_777,
            19,
        )]);
        fs::write(&archive, darwin_symlink).unwrap();
        assert!(validate_macos_update_zip(&archive).is_err());

        let mismatched_lfh = build_stored_zip(&[(
            "Burette.app/../../pwned.txt",
            "Burette.app/safe.txt",
            b"x",
            0o100_644,
            3,
        )]);
        fs::write(&archive, mismatched_lfh).unwrap();
        assert!(validate_macos_update_zip(&archive).is_err());

        let traversal = build_stored_zip(&[("../evil.app", "../evil.app", b"x", 0o100_644, 3)]);
        fs::write(&archive, traversal).unwrap();
        assert!(validate_macos_update_zip(&archive).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
