#[cfg(target_os = "macos")]
mod binary_codec;
mod capability;
#[cfg(target_os = "macos")]
mod conformer;
#[cfg(target_os = "macos")]
mod etk;
#[cfg(target_os = "macos")]
mod mmff;
#[cfg(target_os = "macos")]
mod runtime;
mod semiempirical;
#[cfg(target_os = "macos")]
mod stereo;
#[cfg(not(target_os = "macos"))]
mod unavailable;

pub use capability::{
    available_capability_report, current_executable_sha256, now_ms, parse_runtime_root,
    platform_identity, protocol_range, reason_code_for_runtime_error, sha256_hex,
    unavailable_capability_report, RuntimeRootError,
};
#[cfg(target_os = "macos")]
pub use runtime::{run_compute_service, ComputeServiceClient};
pub use semiempirical::evaluate_semiempirical_molecule;
#[cfg(not(target_os = "macos"))]
pub use unavailable::{run_compute_service, ComputeServiceClient};
