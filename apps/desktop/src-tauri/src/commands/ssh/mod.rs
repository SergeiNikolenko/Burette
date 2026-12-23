//! Read-only SSH previews using the user's OpenSSH configuration and agent.
use serde::{Deserialize, Serialize};
mod preview_cache;
mod transport;
use std::{
    io::{Read, Write},
    process::Stdio,
    time::{Duration, Instant},
};
use tauri::Manager;
pub(crate) mod download;
pub(crate) mod remote_jobs;

const WORKER: &str = concat!(
    include_str!("chemistry.py"),
    "\n",
    include_str!("archive.py"),
    "\n",
    include_str!("reader.py")
);
const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    host: String,
    root: String,
    path: String,
    #[serde(default)]
    chemical: bool,
    #[serde(default)]
    archive: bool,
}

#[derive(Serialize)]
pub(crate) struct Host {
    alias: String,
}

fn validate(request: &Request) -> Result<(), String> {
    if request.host.is_empty()
        || request.host.len() > 255
        || request.host.starts_with('-')
        || !request
            .host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-@:".contains(&c))
    {
        return Err("Choose an SSH alias or user@hostname".into());
    }
    if request.root.len() + request.path.len() > 8192
        || request.root.contains('\0')
        || request.path.contains('\0')
    {
        return Err("Invalid remote path".into());
    }
    Ok(())
}

fn run(request: &Request, operation: &str) -> Result<Vec<u8>, String> {
    run_conditional(request, operation, None)
}

fn run_conditional(
    request: &Request,
    operation: &str,
    known: Option<&str>,
) -> Result<Vec<u8>, String> {
    validate(request)?;
    let mut payload =
        serde_json::json!({"operation": operation, "root": request.root, "path": request.path});
    if operation == "list" && request.chemical {
        let registry: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../../config/preview-formats.json"
        ))
        .map_err(|e| e.to_string())?;
        let extensions: Vec<_> = registry["formats"]
            .as_array()
            .ok_or("Invalid format registry")?
            .iter()
            .filter(|format| format["preview"]["strategy"] != "text")
            .flat_map(|format| {
                format["extensions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .cloned()
            })
            .collect();
        payload["operation"] = "discover".into();
        payload["extensions"] = extensions.into();
    }
    if let Some(fingerprint) = known {
        payload["known"] = fingerprint.into();
    }
    let payload = payload.to_string();
    if payload.len() > 8192 {
        return Err("Remote path request is too large".into());
    }
    let limit = if operation == "archive" {
        512 * 1024 * 1024
    } else if operation == "preview" {
        MAX_BYTES + 1024
    } else if operation == "read" {
        MAX_BYTES
    } else {
        2 * 1024 * 1024
    };
    let timeout = Duration::from_secs(if operation == "archive" { 120 } else { 45 });
    run_worker(&request.host, WORKER, payload.as_bytes(), limit, timeout)
}

/// Runs a bundled Python worker on `host`, writing `payload` to its stdin.
fn run_worker(
    host: &str,
    worker: &str,
    payload: &[u8],
    limit: u64,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    let _connection = transport::Connection::acquire()?;
    // Only the bundled worker is shell-quoted. User paths travel as JSON on stdin.
    let remote_command = format!("python3 -c '{}'", worker.replace('\'', "'\\''"));
    let mut child = transport::ssh_command()
        .args(transport::CONNECTION_OPTIONS)
        .args([
            "-T",
            "-oBatchMode=yes",
            "-oStrictHostKeyChecking=yes",
            "-oConnectTimeout=10",
            "-oServerAliveInterval=5",
            "-oServerAliveCountMax=2",
            "-oForwardAgent=no",
            "-oClearAllForwardings=yes",
            "--",
            host,
            &remote_command,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut input = child.stdin.take().ok_or("SSH stdin unavailable")?;
    let output = child.stdout.take().ok_or("SSH stdout unavailable")?;
    let errors = child.stderr.take().ok_or("SSH stderr unavailable")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        output
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let error_reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        errors.take(8192).read_to_end(&mut bytes).map(|_| bytes)
    });
    let written = input.write_all(payload);
    drop(input);
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if started.elapsed() < timeout && written.is_ok() => {
                std::thread::sleep(Duration::from_millis(25))
            }
            other => {
                transport::kill_process_tree(&mut child);
                let _ = child.wait();
                break Err(match other {
                    Err(e) => e.to_string(),
                    _ => "SSH request timed out or connection closed".into(),
                });
            }
        }
    };
    let bytes = reader
        .join()
        .map_err(|_| "SSH reader failed")?
        .map_err(|e| e.to_string())?;
    let errors = error_reader
        .join()
        .map_err(|_| "SSH error reader failed")?
        .map_err(|e| e.to_string())?;
    if !status?.success() {
        return Err(format!("SSH: {}", String::from_utf8_lossy(&errors).trim()));
    }
    if bytes.len() as u64 > limit {
        return Err("SSH response exceeds preview limit".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub(crate) async fn ssh_hosts() -> Result<Vec<Host>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Literal aliases are suggestions; OpenSSH resolves Include, Match and ProxyJump on connection.
        let home = crate::preview::runtime_utils::home_dir().ok_or("No home folder")?;
        let mut config = String::new();
        if let Ok(file) = std::fs::File::open(home.join(".ssh").join("config")) {
            file.take(512 * 1024)
                .read_to_string(&mut config)
                .map_err(|e| e.to_string())?;
        }
        let mut aliases = std::collections::BTreeSet::new();
        for line in config.lines().take(10000) {
            let mut words = line
                .split('#')
                .next()
                .unwrap_or_default()
                .split_whitespace();
            if !words
                .next()
                .is_some_and(|key| key.eq_ignore_ascii_case("host"))
            {
                continue;
            }
            for alias in words {
                if !alias.contains(['*', '?', '!'])
                    && validate(&Request {
                        host: alias.into(),
                        root: String::new(),
                        path: String::new(),
                        chemical: false,
                        archive: false,
                    })
                    .is_ok()
                {
                    aliases.insert(alias.to_owned());
                }
            }
        }
        Ok(aliases
            .into_iter()
            .take(100)
            .map(|alias| Host { alias })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn ssh_list(request: Request) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = run(&request, "list")?;
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid directory response: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn ssh_delete_folder(request: Request) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = run(&request, "delete-folder")?;
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid deletion response: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn ssh_preview(app: tauri::AppHandle, request: Request) -> Result<String, String> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("ssh-previews");
    tauri::async_runtime::spawn_blocking(move || preview_cache::preview(&cache, &request))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "manual read-only SSH pipe smoke; set BURETTE_TEST_SSH_HOST"]
    fn subprocess_transport_round_trips_piped_worker_io() {
        let host = std::env::var("BURETTE_TEST_SSH_HOST").expect("SSH test host");
        validate(&Request {
            host: host.clone(),
            root: String::new(),
            path: String::new(),
            chemical: false,
            archive: false,
        })
        .expect("valid SSH host");
        for _ in 0..2 {
            let reply = run_worker(
                &host,
                "import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())",
                b"burette-ssh-pipe-check",
                1024,
                Duration::from_secs(20),
            )
            .expect("remote Python echo through piped stdin/stdout/stderr");
            assert_eq!(reply, b"burette-ssh-pipe-check");
        }
    }

    #[test]
    fn rejects_ssh_options_and_shell_fragments_before_spawning() {
        for host in [
            "-oProxyCommand=evil",
            "user@host;touch /tmp/x",
            "$(id)",
            "host\nother",
        ] {
            let request = Request {
                host: host.into(),
                root: "~".into(),
                path: ".".into(),
                chemical: false,
                archive: false,
            };
            assert!(run(&request, "list").is_err());
        }
        for host in ["Research", "user@server.example", "192.0.2.1"] {
            assert!(validate(&Request {
                host: host.into(),
                root: "~/My structures".into(),
                path: "ligand's molecule.sdf".into(),
                chemical: false,
                archive: false
            })
            .is_ok());
        }
    }
    #[test]
    #[ignore = "requires an explicitly selected trusted SSH host and directory"]
    fn live_concurrent_remote_lists() {
        let request = Request {
            host: std::env::var("BURETTE_SSH_TEST_HOST").expect("test host"),
            root: std::env::var("BURETTE_SSH_TEST_ROOT").expect("test root"),
            path: ".".into(),
            chemical: false,
            archive: false,
        };
        let start = std::sync::Arc::new(std::sync::Barrier::new(2));
        let workers: Vec<_> = (0..2)
            .map(|_| {
                let request = request.clone();
                let start = start.clone();
                std::thread::spawn(move || {
                    start.wait();
                    let bytes = run(&request, "list").expect("queued remote listing");
                    let listing: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                    assert!(listing["entries"].is_array());
                })
            })
            .collect();
        for worker in workers {
            worker.join().expect("concurrent SSH request");
        }
    }

    #[test]
    #[ignore = "requires an explicitly selected trusted SSH host and sample directory"]
    fn live_remote_structure_roundtrip() {
        let host = std::env::var("BURETTE_SSH_TEST_HOST").expect("test host");
        let root = std::env::var("BURETTE_SSH_TEST_ROOT").expect("test root");
        let mut request = Request {
            host,
            root,
            path: ".".into(),
            chemical: false,
            archive: false,
        };
        let listing: serde_json::Value =
            serde_json::from_slice(&run(&request, "list").expect("remote listing")).unwrap();
        assert!(listing["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["name"] == "mini.pdb"));
        request.path = "mini.pdb".into();
        let bytes = run(&request, "read").expect("remote file");
        let molecule = String::from_utf8(bytes).unwrap();
        assert!(molecule
            .lines()
            .any(|line| line.starts_with("ATOM") || line.starts_with("HETATM")));
        request.path = "../outside.pdb".into();
        assert!(run(&request, "read").is_err());
    }
}
