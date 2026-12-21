#[path = "macos/alignment.rs"]
mod alignment;
#[path = "macos/conformer.rs"]
mod conformer;
#[path = "macos/etk.rs"]
mod etk;
#[path = "macos/mmff.rs"]
mod mmff;
#[path = "macos/semiempirical.rs"]
mod semiempirical;
#[path = "macos/similarity.rs"]
mod similarity;
#[path = "macos/support.rs"]
mod support;
#[cfg(test)]
#[path = "macos/tests.rs"]
mod tests;

use burette_compute_protocol::GpuDeviceIdentity;
use metal::{CommandQueue, ComputePipelineState, Device, LibraryRef};
use objc::rc::autoreleasepool;

use crate::MetalRuntimeError;

use self::support::pipeline;

#[derive(Debug)]
pub(crate) struct MetalHost {
    device: Device,
    queue: CommandQueue,
    degree_pipeline: ComputePipelineState,
    fill_pipeline: ComputePipelineState,
    query_pipeline: ComputePipelineState,
    counts_batch_pipeline: ComputePipelineState,
    top_k_batch_pipeline: ComputePipelineState,
    umap_initialize_pipeline: ComputePipelineState,
    umap_epoch_pipeline: ComputePipelineState,
    conformer_initialize_pipeline: ComputePipelineState,
    conformer_distance_pipeline: ComputePipelineState,
    conformer_optimize_pipeline: ComputePipelineState,
    conformer_stereo_pipeline: ComputePipelineState,
    conformer_etk_pipeline: ComputePipelineState,
    conformer_etk_optimize_pipeline: ComputePipelineState,
    mmff_energy_pipeline: ComputePipelineState,
    mmff_gradient_pipeline: ComputePipelineState,
    mmff_optimize_pipeline: ComputePipelineState,
    alignment_score_pipeline: ComputePipelineState,
    rm1_fock_pipeline: ComputePipelineState,
    pm6_pair_fock_pipeline: ComputePipelineState,
    rm1_eigen_pipeline: ComputePipelineState,
    rm1_pair_rotate_pipeline: ComputePipelineState,
    pm6_h4_hh_pipeline: ComputePipelineState,
    pm6_d3_pipeline: ComputePipelineState,
    pm6_one_center_fock_pipeline: ComputePipelineState,
}

impl MetalHost {
    pub(crate) fn load(library_bytes: &[u8]) -> Result<Self, MetalRuntimeError> {
        autoreleasepool(|| {
            if std::env::consts::ARCH != "aarch64" {
                return Err(MetalRuntimeError::UnsupportedPlatform(
                    "native Metal compute requires Apple Silicon".into(),
                ));
            }
            let device = Device::system_default().ok_or_else(|| {
                MetalRuntimeError::MetalUnavailable("Metal has no default GPU device".into())
            })?;
            if !device.has_unified_memory() {
                return Err(MetalRuntimeError::UnsupportedPlatform(
                    "native compute requires a unified-memory Apple GPU".into(),
                ));
            }
            let library = device
                .new_library_with_data(library_bytes)
                .map_err(|error| {
                    MetalRuntimeError::KernelUnavailable(format!(
                        "verified Metal library cannot load: {error}"
                    ))
                })?;
            Self::from_library(device, &library)
        })
    }

    fn from_library(device: Device, library: &LibraryRef) -> Result<Self, MetalRuntimeError> {
        let degree_pipeline = pipeline(&device, library, "burette_tanimoto_degree_count_v1")?;
        let fill_pipeline = pipeline(&device, library, "burette_tanimoto_csr_fill_v1")?;
        let query_pipeline = pipeline(&device, library, "burette_tanimoto_query_counts_v1")?;
        let counts_batch_pipeline = pipeline(&device, library, "burette_tanimoto_counts_batch_v1")?;
        let top_k_batch_pipeline = pipeline(&device, library, "burette_tanimoto_top_k_batch_v1")?;
        let umap_initialize_pipeline = pipeline(&device, library, "burette_umap_initialize_v1")?;
        let umap_epoch_pipeline = pipeline(&device, library, "burette_umap_epoch_v1")?;
        let conformer_initialize_pipeline =
            pipeline(&device, library, "burette_conformer_initialize_v1")?;
        let conformer_distance_pipeline =
            pipeline(&device, library, "burette_conformer_distance_v1")?;
        let conformer_optimize_pipeline =
            pipeline(&device, library, "burette_conformer_optimize_v1")?;
        let conformer_stereo_pipeline =
            pipeline(&device, library, "burette_conformer_stereo_validate_v1")?;
        let conformer_etk_pipeline = pipeline(&device, library, "burette_conformer_etk_v1")?;
        let conformer_etk_optimize_pipeline =
            pipeline(&device, library, "burette_conformer_etk_optimize_v1")?;
        let mmff_energy_pipeline = pipeline(&device, library, "burette_mmff_energy_v1")?;
        let mmff_gradient_pipeline =
            pipeline(&device, library, "burette_mmff_analytic_gradient_v1")?;
        let mmff_optimize_pipeline = pipeline(&device, library, "burette_mmff_optimize_v1")?;
        let alignment_score_pipeline = pipeline(&device, library, "burette_alignment_score_v1")?;
        let rm1_fock_pipeline = pipeline(&device, library, "burette_rm1_pair_fock_v1")?;
        let pm6_pair_fock_pipeline = pipeline(&device, library, "burette_pm6_pair_fock_v1")?;
        let rm1_eigen_pipeline = pipeline(&device, library, "burette_rm1_symmetric_eigen_v1")?;
        let rm1_pair_rotate_pipeline = pipeline(&device, library, "burette_rm1_pair_rotate_v1")?;
        let pm6_h4_hh_pipeline = pipeline(&device, library, "burette_pm6_h4_hh_v1")?;
        let pm6_d3_pipeline = pipeline(&device, library, "burette_pm6_d3_v2")?;
        let pm6_one_center_fock_pipeline =
            pipeline(&device, library, "burette_pm6_one_center_fock_v1")?;
        Ok(Self {
            queue: device.new_command_queue(),
            device,
            degree_pipeline,
            fill_pipeline,
            query_pipeline,
            counts_batch_pipeline,
            top_k_batch_pipeline,
            umap_initialize_pipeline,
            umap_epoch_pipeline,
            conformer_initialize_pipeline,
            conformer_distance_pipeline,
            conformer_optimize_pipeline,
            conformer_stereo_pipeline,
            conformer_etk_pipeline,
            conformer_etk_optimize_pipeline,
            mmff_energy_pipeline,
            mmff_gradient_pipeline,
            mmff_optimize_pipeline,
            alignment_score_pipeline,
            rm1_fock_pipeline,
            pm6_pair_fock_pipeline,
            rm1_eigen_pipeline,
            rm1_pair_rotate_pipeline,
            pm6_h4_hh_pipeline,
            pm6_d3_pipeline,
            pm6_one_center_fock_pipeline,
        })
    }

    pub(crate) fn device_identity(&self) -> GpuDeviceIdentity {
        GpuDeviceIdentity {
            name: self.device.name().into(),
            registry_id: Some(format!("0x{:x}", self.device.registry_id())),
            low_power: self.device.is_low_power(),
            unified_memory: self.device.has_unified_memory(),
        }
    }

    pub(crate) fn recommended_max_working_set_size(&self) -> u64 {
        self.device.recommended_max_working_set_size()
    }
}
