use std::{
    ffi::OsStr,
    fmt::Write,
    fs::File,
    io::Read,
    path::PathBuf,
    sync::OnceLock,
    time::{SystemTime, UNIX_EPOCH},
};

use burette_compute_metal::{MetalRuntimeError, MetalTanimotoRuntime};
use burette_compute_protocol::{
    CapabilityEntry, CapabilityLimits, CapabilityReason, CapabilityReasonCode,
    CapabilityReportSchemaVersion, ComputeAvailability, ComputeCapabilityReport, PlatformIdentity,
    ProtocolRange, MAX_CONTROL_FRAME_BYTES, PROTOCOL_VERSION,
};
use sha2::{Digest, Sha256};

pub fn available_capability_report(
    runtime: &MetalTanimotoRuntime,
    capabilities: Vec<CapabilityEntry>,
) -> ComputeCapabilityReport {
    ComputeCapabilityReport {
        schema_version: CapabilityReportSchemaVersion::V1,
        report_revision: 1,
        protocol: protocol_range(),
        availability: ComputeAvailability::Available,
        platform: platform_identity(),
        runtime: Some(runtime.runtime_identity().clone()),
        device: Some(runtime.device_identity().clone()),
        capabilities,
        limits: runtime.limits().clone(),
        reasons: Vec::new(),
        generated_at_ms: now_ms(),
    }
}

pub fn unavailable_capability_report(
    reason_code: CapabilityReasonCode,
    reason_message: String,
    capabilities: Vec<CapabilityEntry>,
) -> ComputeCapabilityReport {
    ComputeCapabilityReport {
        schema_version: CapabilityReportSchemaVersion::V1,
        report_revision: 1,
        protocol: protocol_range(),
        availability: ComputeAvailability::Unavailable,
        platform: platform_identity(),
        runtime: None,
        device: None,
        capabilities,
        limits: CapabilityLimits {
            max_control_frame_bytes: MAX_CONTROL_FRAME_BYTES as u64,
            max_edges: 0,
            max_memory_bytes: 0,
            max_dispatch_ms: 0,
        },
        reasons: vec![CapabilityReason {
            code: reason_code,
            message: reason_message,
        }],
        generated_at_ms: now_ms(),
    }
}

pub fn protocol_range() -> ProtocolRange {
    ProtocolRange {
        min: PROTOCOL_VERSION,
        max: PROTOCOL_VERSION,
    }
}

pub fn platform_identity() -> PlatformIdentity {
    PlatformIdentity {
        architecture: std::env::consts::ARCH.into(),
        os_name: if std::env::consts::OS == "macos" {
            "macOS".into()
        } else {
            std::env::consts::OS.into()
        },
        os_version: os_version(),
    }
}

pub fn reason_code_for_runtime_error(error: &MetalRuntimeError) -> CapabilityReasonCode {
    match error {
        MetalRuntimeError::RuntimeMissing(_) => CapabilityReasonCode::RuntimeMissing,
        MetalRuntimeError::Integrity(_) => CapabilityReasonCode::RuntimeIntegrityError,
        MetalRuntimeError::UnsupportedPlatform(_) => {
            if std::env::consts::OS == "macos" {
                CapabilityReasonCode::UnsupportedArchitecture
            } else {
                CapabilityReasonCode::UnsupportedOperatingSystem
            }
        }
        MetalRuntimeError::MetalUnavailable(_) | MetalRuntimeError::ResourceLimit(_) => {
            CapabilityReasonCode::MetalUnavailable
        }
        MetalRuntimeError::KernelUnavailable(_) | MetalRuntimeError::Dispatch(_) => {
            CapabilityReasonCode::KernelUnavailable
        }
    }
}

pub fn current_executable_sha256() -> Result<String, String> {
    let path = std::env::current_exe()
        .map_err(|error| format!("The Burette executable path is unavailable: {error}"))?;
    let mut file = File::open(&path).map_err(|error| {
        format!(
            "The Burette executable cannot be opened for runtime attestation at {}: {error}",
            path.display()
        )
    })?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("The Burette executable cannot be hashed: {error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let mut encoded = String::with_capacity(64);
    for byte in hasher.finalize() {
        write!(encoded, "{byte:02x}").expect("writing to a String cannot fail");
    }
    Ok(encoded)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    burette_compute_protocol::encode_hex(Sha256::digest(bytes))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeRootError {
    Usage(&'static str),
    Missing(&'static str),
    Invalid(&'static str),
}

impl std::fmt::Display for RuntimeRootError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Usage(binary) => write!(f, "usage: {binary} --runtime-root <directory>"),
            Self::Missing(label) => write!(f, "{label} runtime root is missing"),
            Self::Invalid(label) => write!(f, "{label} runtime root is invalid"),
        }
    }
}

impl std::error::Error for RuntimeRootError {}

pub fn parse_runtime_root(
    binary: &'static str,
    label: &'static str,
) -> Result<PathBuf, RuntimeRootError> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new("--runtime-root")) {
        return Err(RuntimeRootError::Usage(binary));
    }
    let root = args
        .next()
        .map(PathBuf::from)
        .ok_or(RuntimeRootError::Missing(label))?;
    if args.next().is_some() || !root.is_dir() {
        return Err(RuntimeRootError::Invalid(label));
    }
    Ok(root)
}

#[cfg(target_os = "macos")]
fn os_version() -> String {
    static CACHED: OnceLock<String> = OnceLock::new();
    CACHED
        .get_or_init(|| {
            std::process::Command::new("/usr/bin/sw_vers")
                .arg("-productVersion")
                .output()
                .ok()
                .filter(|output| output.status.success())
                .and_then(|output| String::from_utf8(output.stdout).ok())
                .map(|version| version.trim().to_owned())
                .filter(|version| !version.is_empty())
                .unwrap_or_else(|| "unknown".into())
        })
        .clone()
}

#[cfg(not(target_os = "macos"))]
fn os_version() -> String {
    static CACHED: OnceLock<String> = OnceLock::new();
    CACHED
        .get_or_init(|| {
            std::fs::read_to_string("/proc/sys/kernel/osrelease")
                .ok()
                .map(|version| version.trim().chars().take(160).collect::<String>())
                .filter(|version| !version.is_empty())
                .unwrap_or_else(|| "unknown".into())
        })
        .clone()
}
