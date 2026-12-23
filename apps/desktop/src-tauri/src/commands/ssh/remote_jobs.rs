//! Detached calculations on SSH hosts. A job keeps running when the app quits,
//! the Mac sleeps, or the network drops; the app polls it, downloads its `work/`
//! folder into the local run folder when it ends, and reattaches to unfinished
//! jobs after a restart. See docs/remote-jobs.md.
use super::{run, run_worker, validate, Request};
use crate::preview::runtime_utils::SimplifiedCanonicalize;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{Manager, Runtime};

const RUNNER: &str = include_str!("runner.py");
const JOBS_ROOT: &str = "~/burette-jobs";
const STORE_FILE: &str = "remote-jobs.json";
const MAX_RECORDS: usize = 200;
const MAX_UPLOAD_BYTES: u64 = 24 * 1024 * 1024;
const MAX_REMOTE_ARCHIVE_ENTRIES: usize = 10_000;
const MAX_REMOTE_EXPANDED_BYTES: u64 = 512 * 1024 * 1024;
const MAX_REMOTE_ENTRY_NAME_BYTES: usize = 512;
const MAX_REMOTE_PATH_DEPTH: usize = 64;
const POLL_INTERVAL: Duration = Duration::from_secs(15);
const RETRY_INTERVAL: Duration = Duration::from_secs(60);
const LOST_NOTE: &str = "\nThe job stopped on the host without reporting a result.\n";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RemoteTool {
    Xtb,
    Crest,
    Prism,
}

impl RemoteTool {
    pub(crate) fn executable(self) -> &'static str {
        match self {
            Self::Xtb => "xtb",
            Self::Crest => "crest",
            Self::Prism => "prism",
        }
    }
}

/// A remote job as remembered on this Mac until its results are downloaded.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteJob {
    pub(crate) id: String,
    pub(crate) host: String,
    pub(crate) tool: RemoteTool,
    pub(crate) work_dir: String,
    pub(crate) log_path: String,
    pub(crate) command: Vec<String>,
    /// Tool-specific request details needed to finish the run after a restart.
    pub(crate) context: Value,
    pub(crate) state: String,
    pub(crate) submitted_at: u128,
}

/// A second attempt the host makes on its own when the first run's log matches `pattern`.
#[derive(Serialize)]
pub(crate) struct RemoteRetry {
    pub(crate) args: Vec<String>,
    /// Python regular expression searched in the combined log.
    pub(crate) pattern: &'static str,
    pub(crate) label: &'static str,
}

pub(crate) struct RemoteOutcome {
    exit_code: i32,
}

impl RemoteOutcome {
    pub(crate) fn exit_status(&self) -> std::process::ExitStatus {
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            std::process::ExitStatus::from_raw(self.exit_code << 8)
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::ExitStatusExt;
            std::process::ExitStatus::from_raw(self.exit_code as u32)
        }
    }
}

struct Attachment {
    host: String,
    detached: bool,
}

fn attachments() -> &'static Mutex<HashMap<String, Attachment>> {
    static ATTACHMENTS: OnceLock<Mutex<HashMap<String, Attachment>>> = OnceLock::new();
    ATTACHMENTS.get_or_init(Default::default)
}

/// Marks a job as followed by this app process; one follower per job.
struct Attached(String);

impl Attached {
    fn new(job: &RemoteJob) -> Result<Self, String> {
        let mut map = attachments()
            .lock()
            .map_err(|_| "Remote job registry is unavailable.")?;
        if map.contains_key(&job.id) {
            return Err("This remote job is already followed in another window.".into());
        }
        map.insert(
            job.id.clone(),
            Attachment {
                host: job.host.clone(),
                detached: false,
            },
        );
        Ok(Self(job.id.clone()))
    }

    fn detached(&self) -> bool {
        attachments()
            .lock()
            .map(|map| map.get(&self.0).is_some_and(|entry| entry.detached))
            .unwrap_or(false)
    }

    /// Sleeps for `delay`, returning early with `true` once the job is detached.
    fn pause(&self, delay: Duration) -> bool {
        let end = Instant::now() + delay;
        while let Some(remaining) = end.checked_duration_since(Instant::now()) {
            if self.detached() {
                return true;
            }
            std::thread::sleep(remaining.min(Duration::from_secs(1)));
        }
        self.detached()
    }
}

impl Drop for Attached {
    fn drop(&mut self) {
        if let Ok(mut map) = attachments().lock() {
            map.remove(&self.0);
        }
    }
}

static STORE_LOCK: Mutex<()> = Mutex::new(());

fn store_path<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(STORE_FILE))
}

fn load(path: &Path) -> Vec<RemoteJob> {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn update_store<R: Runtime>(
    app: &tauri::AppHandle<R>,
    change: impl FnOnce(&mut Vec<RemoteJob>),
) -> Result<(), String> {
    let _guard = STORE_LOCK
        .lock()
        .map_err(|_| "Remote job store is unavailable.")?;
    let path = store_path(app)?;
    let mut jobs = load(&path);
    change(&mut jobs);
    let excess = jobs.len().saturating_sub(MAX_RECORDS);
    jobs.drain(..excess);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let temporary = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(&jobs).map_err(|e| e.to_string())?;
    fs::write(&temporary, bytes).map_err(|e| format!("{}: {e}", temporary.display()))?;
    fs::rename(&temporary, &path).map_err(|e| format!("{}: {e}", path.display()))
}

fn call(host: &str, payload: Value, timeout: Duration) -> Result<Value, String> {
    validate(&Request {
        host: host.into(),
        root: JOBS_ROOT.into(),
        path: String::new(),
        chemical: false,
        archive: false,
    })?;
    let bytes = run_worker(
        host,
        RUNNER,
        payload.to_string().as_bytes(),
        2 * 1024 * 1024,
        timeout,
    )?;
    let reply: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid remote job response: {e}"))?;
    match reply.get("error").and_then(Value::as_str) {
        Some(error) => Err(format!("{host}: {error}")),
        None => Ok(reply),
    }
}

/// Rewrites file arguments relative to `work_dir`, copying inputs that live
/// elsewhere into it, so the same command runs inside the remote `work/` folder.
pub(crate) fn stage_args(args: &[String], work_dir: &Path) -> Result<Vec<String>, String> {
    let work_dir = work_dir
        .canonicalize_simplified()
        .map_err(|e| format!("{}: {e}", work_dir.display()))?;
    args.iter()
        .map(|arg| {
            let path = Path::new(arg);
            let Some(path) = path
                .is_absolute()
                .then(|| path.canonicalize_simplified().ok())
                .flatten()
                .filter(|path| path.is_file())
            else {
                return Ok(arg.clone());
            };
            if let Ok(relative) = path.strip_prefix(&work_dir) {
                if relative.components().count() == 1 {
                    return Ok(relative.to_string_lossy().into_owned());
                }
            }
            let name = path.file_name().ok_or("Input has no file name")?;
            let staged = work_dir.join(name);
            if !staged.exists() {
                fs::copy(&path, &staged).map_err(|e| format!("{}: {e}", staged.display()))?;
            }
            Ok(name.to_string_lossy().into_owned())
        })
        .collect()
}

fn upload_files(work_dir: &Path) -> Result<Vec<Value>, String> {
    let mut total = 0;
    let mut files = Vec::new();
    for entry in fs::read_dir(work_dir).map_err(|e| format!("{}: {e}", work_dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let metadata = entry.metadata().map_err(|e| e.to_string())?;
        if !metadata.is_file() {
            continue;
        }
        total += metadata.len();
        if total > MAX_UPLOAD_BYTES {
            return Err("Inputs for a remote job are limited to 24 MB.".into());
        }
        let data = fs::read(entry.path()).map_err(|e| e.to_string())?;
        files.push(json!({
            "name": entry.file_name().to_string_lossy(),
            "data": base64::engine::general_purpose::STANDARD.encode(data),
        }));
    }
    Ok(files)
}

/// Uploads the prepared run folder and starts `args` on the host, detached.
pub(crate) fn submit<R: Runtime>(
    app: &tauri::AppHandle<R>,
    job: &RemoteJob,
    args: &[String],
    threads: Option<u32>,
    timeout: Duration,
    retry: Option<RemoteRetry>,
) -> Result<(), String> {
    if !is_safe_job_id(&job.id) {
        return Err("Invalid remote job id.".into());
    }
    let payload = json!({
        "operation": "submit",
        "root": JOBS_ROOT,
        "id": job.id,
        "tool": job.tool.executable(),
        "args": args,
        "threads": threads.unwrap_or(0),
        "timeout": timeout.as_secs(),
        "retry": retry,
        "files": upload_files(Path::new(&job.work_dir))?,
    });
    call(&job.host, payload, Duration::from_secs(180))?;
    update_store(app, |jobs| {
        jobs.retain(|entry| entry.id != job.id);
        jobs.push(job.clone());
    })
}

/// Follows the job until it ends, then downloads its outputs into the run folder.
pub(crate) fn wait<R: Runtime>(
    app: &tauri::AppHandle<R>,
    job: &RemoteJob,
) -> Result<RemoteOutcome, String> {
    let attached = Attached::new(job)?;
    let mut known_state = job.state.clone();
    let mut record_state = |state: &str| {
        if known_state != state {
            known_state = state.to_string();
            let _ = update_store(app, |jobs| {
                for entry in jobs.iter_mut().filter(|entry| entry.id == job.id) {
                    entry.state = state.to_string();
                }
            });
        }
    };
    let mut delay = Duration::ZERO;
    let mut log = String::new();
    let (state, exit_code) = loop {
        if attached.pause(delay) {
            break ("cancelled".to_string(), None);
        }
        let status = json!({"operation": "status", "root": JOBS_ROOT, "id": job.id});
        match call(&job.host, status, Duration::from_secs(45)) {
            Ok(reply) => {
                log = reply["log"].as_str().unwrap_or_default().to_string();
                let _ = fs::write(&job.log_path, &log);
                let state = reply["status"]["state"].as_str().unwrap_or("queued");
                record_state(state);
                if matches!(state, "success" | "failed" | "cancelled" | "lost") {
                    break (state.to_string(), reply["status"]["exitCode"].as_i64());
                }
                delay = POLL_INTERVAL;
            }
            // Network errors leave the remote job alone; the next poll may reach it again.
            Err(_) => {
                record_state("unreachable");
                delay = RETRY_INTERVAL;
            }
        }
    };
    let exit_code = match state.as_str() {
        "cancelled" => 130,
        "lost" => {
            log.push_str(LOST_NOTE);
            1
        }
        _ => exit_code
            .and_then(|code| i32::try_from(code).ok())
            .unwrap_or(1),
    };
    if state != "cancelled" {
        fetch(job)?;
    }
    // The download may replace the log with the uploaded placeholder.
    let _ = fs::write(&job.log_path, &log);
    update_store(app, |jobs| jobs.retain(|entry| entry.id != job.id))?;
    Ok(RemoteOutcome { exit_code })
}

fn fetch(job: &RemoteJob) -> Result<(), String> {
    let bytes = run(
        &Request {
            host: job.host.clone(),
            root: JOBS_ROOT.into(),
            path: format!("{}/work", job.id),
            chemical: false,
            archive: true,
        },
        "archive",
    )?;
    let work_dir = Path::new(&job.work_dir);
    fs::create_dir_all(work_dir).map_err(|e| format!("{}: {e}", work_dir.display()))?;
    extract_remote_results_zip(&bytes, work_dir)
}

fn zip_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn zip_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn is_windows_reserved_name(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or("");
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn safe_remote_zip_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_REMOTE_ENTRY_NAME_BYTES
        && !path.contains('\\')
        && !path.contains(':')
        && !path.chars().any(char::is_control)
        && path.split('/').count() <= MAX_REMOTE_PATH_DEPTH
        && path.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.ends_with('.')
                && !part.ends_with(' ')
                && !is_windows_reserved_name(part)
        })
}

fn ensure_no_symlink_components(base: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut current = base.to_path_buf();
    for component in relative.split('/') {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!(
                    "Refusing to unpack through symbolic link: {}",
                    current.display()
                ));
            }
            Ok(_) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("{}: {err}", current.display())),
        }
    }
    Ok(current)
}

struct RemoteZipEntry {
    path: String,
    directory: bool,
    method: u16,
    crc32: u32,
    compressed: usize,
    expanded: u64,
    data_offset: usize,
}

fn extract_remote_results_zip(bytes: &[u8], work_dir: &Path) -> Result<(), String> {
    const INVALID: &str = "Could not unpack the results downloaded from the host.";
    let search_from = bytes.len().saturating_sub(22 + 65_535);
    let eocd = (search_from..bytes.len().saturating_sub(21))
        .rev()
        .find(|&offset| {
            zip_u32(bytes, offset) == Some(0x0605_4b50)
                && zip_u16(bytes, offset + 20).is_some_and(|comment_len| {
                    offset + 22 + usize::from(comment_len) == bytes.len()
                })
        })
        .ok_or(INVALID)?;
    let (disk, cd_disk) = (zip_u16(bytes, eocd + 4), zip_u16(bytes, eocd + 6));
    let (on_disk, total) = (zip_u16(bytes, eocd + 8), zip_u16(bytes, eocd + 10));
    let (cd_size, cd_offset) = (zip_u32(bytes, eocd + 12), zip_u32(bytes, eocd + 16));
    let (Some(0), Some(0), Some(on_disk), Some(total), Some(cd_size), Some(cd_offset)) =
        (disk, cd_disk, on_disk, total, cd_size, cd_offset)
    else {
        return Err(INVALID.into());
    };
    if on_disk != total || usize::from(total) > MAX_REMOTE_ARCHIVE_ENTRIES || cd_offset == u32::MAX
    {
        return Err(INVALID.into());
    }
    let cd_end = (cd_offset as usize)
        .checked_add(cd_size as usize)
        .filter(|&end| end <= eocd)
        .ok_or(INVALID)?;
    let mut cursor = cd_offset as usize;
    let mut seen = HashSet::new();
    let mut expanded_total = 0_u64;
    let mut entries = Vec::with_capacity(usize::from(total));
    for _ in 0..total {
        if zip_u32(bytes, cursor) != Some(0x0201_4b50) {
            return Err(INVALID.into());
        }
        let made_by = zip_u16(bytes, cursor + 4).ok_or(INVALID)?;
        let flags = zip_u16(bytes, cursor + 8).ok_or(INVALID)?;
        let method = zip_u16(bytes, cursor + 10).ok_or(INVALID)?;
        let crc32 = zip_u32(bytes, cursor + 16).ok_or(INVALID)?;
        let compressed = zip_u32(bytes, cursor + 20).ok_or(INVALID)?;
        let expanded = zip_u32(bytes, cursor + 24).ok_or(INVALID)?;
        let name_len = usize::from(zip_u16(bytes, cursor + 28).ok_or(INVALID)?);
        let extra_len = usize::from(zip_u16(bytes, cursor + 30).ok_or(INVALID)?);
        let comment_len = usize::from(zip_u16(bytes, cursor + 32).ok_or(INVALID)?);
        let external = zip_u32(bytes, cursor + 38).ok_or(INVALID)?;
        let local = zip_u32(bytes, cursor + 42).ok_or(INVALID)?;
        let name = bytes
            .get(cursor + 46..cursor + 46 + name_len)
            .and_then(|raw| std::str::from_utf8(raw).ok())
            .ok_or(INVALID)?;
        cursor += 46 + name_len + extra_len + comment_len;
        if cursor > cd_end
            || flags & 0x0001 != 0
            || !matches!(method, 0 | 8)
            || [compressed, expanded, local].contains(&u32::MAX)
        {
            return Err(INVALID.into());
        }
        let unix_mode = if matches!(made_by >> 8, 3 | 19) {
            external >> 16
        } else {
            0
        };
        let file_type = unix_mode & 0o170_000;
        if file_type == 0o120_000 {
            return Err("Remote results archive contains a symbolic link.".into());
        }
        if !matches!(file_type, 0 | 0o040_000 | 0o100_000) {
            return Err("Remote results archive contains an unsupported special file.".into());
        }
        let directory = name.ends_with('/');
        let trimmed = name.trim_end_matches('/');
        if !safe_remote_zip_path(trimmed) {
            return Err("Remote results archive contains an unsafe path.".into());
        }
        if !seen.insert(trimmed.to_lowercase()) {
            return Err("Remote results archive contains duplicate paths.".into());
        }
        expanded_total = expanded_total
            .checked_add(u64::from(expanded))
            .filter(|&sum| sum <= MAX_REMOTE_EXPANDED_BYTES)
            .ok_or("Remote results archive expands beyond the 512 MiB limit.")?;
        let local = local as usize;
        if zip_u32(bytes, local) != Some(0x0403_4b50) {
            return Err(INVALID.into());
        }
        let local_name = usize::from(zip_u16(bytes, local + 26).ok_or(INVALID)?);
        let local_extra = usize::from(zip_u16(bytes, local + 28).ok_or(INVALID)?);
        if bytes.get(local + 30..local + 30 + local_name) != Some(name.as_bytes()) {
            return Err("Remote results archive header path mismatch.".into());
        }
        let data_offset = local
            .checked_add(30 + local_name + local_extra)
            .ok_or(INVALID)?;
        if data_offset
            .checked_add(compressed as usize)
            .is_none_or(|end| end > cd_offset as usize)
        {
            return Err(INVALID.into());
        }
        entries.push(RemoteZipEntry {
            path: trimmed.to_string(),
            directory,
            method,
            crc32,
            compressed: compressed as usize,
            expanded: u64::from(expanded),
            data_offset,
        });
    }

    let mut written_total = 0_u64;
    for entry in &entries {
        let destination = ensure_no_symlink_components(work_dir, &entry.path)?;
        if entry.directory {
            fs::create_dir_all(&destination)
                .map_err(|e| format!("{}: {e}", destination.display()))?;
            continue;
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        let data = &bytes[entry.data_offset..entry.data_offset + entry.compressed];
        let temp_path =
            destination.with_extension(format!("burette-part-{}", uuid::Uuid::new_v4().simple()));
        let write_result = (|| -> Result<u64, String> {
            let mut file = fs::File::create(&temp_path)
                .map_err(|e| format!("{}: {e}", temp_path.display()))?;
            let mut crc = flate2::Crc::new();
            let mut entry_written = 0_u64;
            if entry.method == 0 {
                if data.len() as u64 != entry.expanded {
                    return Err(INVALID.into());
                }
                crc.update(data);
                file.write_all(data)
                    .map_err(|e| format!("{}: {e}", temp_path.display()))?;
                entry_written = data.len() as u64;
            } else {
                let mut decoder =
                    flate2::read::DeflateDecoder::new(data).take(entry.expanded.saturating_add(1));
                let mut buffer = [0_u8; 64 * 1024];
                loop {
                    let read = decoder.read(&mut buffer).map_err(|_| INVALID.to_string())?;
                    if read == 0 {
                        break;
                    }
                    let chunk = &buffer[..read];
                    entry_written = entry_written
                        .checked_add(read as u64)
                        .filter(|&sum| sum <= entry.expanded)
                        .ok_or_else(|| INVALID.to_string())?;
                    crc.update(chunk);
                    file.write_all(chunk)
                        .map_err(|e| format!("{}: {e}", temp_path.display()))?;
                }
            }
            if entry_written != entry.expanded || crc.sum() != entry.crc32 {
                return Err(INVALID.into());
            }
            written_total = written_total
                .checked_add(entry_written)
                .filter(|&sum| sum <= MAX_REMOTE_EXPANDED_BYTES)
                .ok_or("Remote results archive expands beyond the 512 MiB limit.")?;
            Ok(entry_written)
        })();
        if let Err(err) = write_result {
            let _ = fs::remove_file(&temp_path);
            return Err(err);
        }
        #[cfg(windows)]
        if destination.exists() {
            let _ = fs::remove_file(&destination);
        }
        if let Err(err) = fs::rename(&temp_path, &destination) {
            let _ = fs::remove_file(&temp_path);
            return Err(format!("{}: {err}", destination.display()));
        }
    }
    Ok(())
}

/// Stops a job this process follows. Returns false for jobs that are not remote.
/// When the host cannot be reached, the job is detached from this Mac instead.
pub(crate) fn cancel(job_id: &str) -> bool {
    let Some(host) = attachments()
        .lock()
        .ok()
        .and_then(|map| map.get(job_id).map(|entry| entry.host.clone()))
    else {
        return false;
    };
    let request = json!({"operation": "cancel", "root": JOBS_ROOT, "id": job_id});
    if call(&host, request, Duration::from_secs(45)).is_err() {
        if let Ok(mut map) = attachments().lock() {
            if let Some(entry) = map.get_mut(job_id) {
                entry.detached = true;
            }
        }
    }
    true
}

fn is_safe_job_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Remote jobs started earlier that no window currently follows.
#[tauri::command]
pub(crate) async fn remote_job_list<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<RemoteJob>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let followed: HashSet<String> = attachments()
            .lock()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default();
        Ok(load(&store_path(&app)?)
            .into_iter()
            .filter(|job| !followed.contains(&job.id))
            .collect())
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Reattaches to a remote job and resolves with the same result shape a local run returns.
#[tauri::command]
pub(crate) async fn remote_job_resume<R: Runtime>(
    app: tauri::AppHandle<R>,
    job_id: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let job = load(&store_path(&app)?)
            .into_iter()
            .find(|job| job.id == job_id)
            .ok_or("This remote job is no longer known.")?;
        match job.tool {
            RemoteTool::Xtb => {
                serde_json::to_value(crate::commands::xtb::resume_remote(&app, job)?)
            }
            RemoteTool::Crest | RemoteTool::Prism => {
                serde_json::to_value(crate::commands::conformer::resume_remote(&app, job)?)
            }
        }
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_arguments_point_into_the_run_folder() {
        let root = std::env::temp_dir().join(format!("burette-stage-{}", uuid::Uuid::new_v4()));
        let work = root.join("xtb_md_1");
        fs::create_dir_all(&work).unwrap();
        fs::write(work.join("md.inp"), "$md\n$end\n").unwrap();
        fs::write(root.join("ligand.xyz"), "1\n\nH 0 0 0\n").unwrap();
        let args = [
            root.join("ligand.xyz").to_string_lossy().into_owned(),
            "--input".into(),
            work.join("md.inp").to_string_lossy().into_owned(),
            "--chrg".into(),
            "-1".into(),
        ];
        assert_eq!(
            stage_args(&args, &work).unwrap(),
            ["ligand.xyz", "--input", "md.inp", "--chrg", "-1"]
        );
        assert!(work.join("ligand.xyz").is_file());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn job_ids_cannot_leave_the_jobs_root() {
        assert!(is_safe_job_id("xtb-1760000000000-ab12cd"));
        for id in ["", "../x", "a/b", "x y", ".."] {
            assert!(!is_safe_job_id(id));
        }
    }

    fn build_test_zip(entries: &[(&str, &[u8], u32, bool)]) -> Vec<u8> {
        let (mut body, mut directory) = (Vec::new(), Vec::new());
        for &(name, raw, mode, deflate) in entries {
            let mut crc = flate2::Crc::new();
            crc.update(raw);
            let (method, payload): (u16, Vec<u8>) = if deflate {
                let mut enc =
                    flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                enc.write_all(raw).unwrap();
                (8, enc.finish().unwrap())
            } else {
                (0, raw.to_vec())
            };
            let offset = body.len() as u32;
            body.extend_from_slice(&0x0403_4b50_u32.to_le_bytes());
            body.extend_from_slice(&20_u16.to_le_bytes());
            body.extend_from_slice(&0_u16.to_le_bytes());
            body.extend_from_slice(&method.to_le_bytes());
            body.extend_from_slice(&[0, 0, 0, 0]);
            body.extend_from_slice(&crc.sum().to_le_bytes());
            body.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            body.extend_from_slice(&(raw.len() as u32).to_le_bytes());
            body.extend_from_slice(&(name.len() as u16).to_le_bytes());
            body.extend_from_slice(&0_u16.to_le_bytes());
            body.extend_from_slice(name.as_bytes());
            body.extend_from_slice(&payload);

            directory.extend_from_slice(&0x0201_4b50_u32.to_le_bytes());
            directory.extend_from_slice(&((3_u16 << 8) | 20).to_le_bytes());
            directory.extend_from_slice(&20_u16.to_le_bytes());
            directory.extend_from_slice(&0_u16.to_le_bytes());
            directory.extend_from_slice(&method.to_le_bytes());
            directory.extend_from_slice(&[0, 0, 0, 0]);
            directory.extend_from_slice(&crc.sum().to_le_bytes());
            directory.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            directory.extend_from_slice(&(raw.len() as u32).to_le_bytes());
            directory.extend_from_slice(&(name.len() as u16).to_le_bytes());
            directory.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
            directory.extend_from_slice(&(mode << 16).to_le_bytes());
            directory.extend_from_slice(&offset.to_le_bytes());
            directory.extend_from_slice(name.as_bytes());
        }
        let (cd_offset, cd_size, count) = (
            body.len() as u32,
            directory.len() as u32,
            entries.len() as u16,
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

    #[test]
    fn remote_zip_extraction_unpacks_valid_files_and_rejects_traversal_and_symlinks() {
        let root = std::env::temp_dir().join(format!("burette-rzip-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let valid = build_test_zip(&[
            ("nested/", b"", 0o40_755, false),
            ("nested/xtbopt.xyz", b"1\n\nH 0 0 0\n", 0o100_644, true),
        ]);
        extract_remote_results_zip(&valid, &root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("nested/xtbopt.xyz")).unwrap(),
            "1\n\nH 0 0 0\n"
        );

        for bad in [
            build_test_zip(&[("../escape.txt", b"x", 0o100_644, false)]),
            build_test_zip(&[("/abs/escape.txt", b"x", 0o100_644, false)]),
            build_test_zip(&[("a\\b.txt", b"x", 0o100_644, false)]),
            build_test_zip(&[("link", b"/etc/passwd", 0o120_777, false)]),
            build_test_zip(&[("CON", b"x", 0o100_644, false)]),
            build_test_zip(&[("nested/nul.txt", b"x", 0o100_644, false)]),
            build_test_zip(&[("foo.", b"x", 0o100_644, false)]),
            build_test_zip(&[("bar ", b"x", 0o100_644, false)]),
        ] {
            assert!(extract_remote_results_zip(&bad, &root).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
