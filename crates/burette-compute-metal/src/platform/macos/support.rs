use std::{ffi::c_void, mem::size_of_val};

use metal::{
    Buffer, BufferRef, ComputePipelineState, Device, MTLCommandBufferStatus, MTLResourceOptions,
};
use objc::{runtime::Sel, Message};

use crate::MetalRuntimeError;

pub(super) const MEMORY_HEADROOM_BYTES: u64 = 64 * 1024;
pub(super) const MAX_TANIMOTO_KNN_BATCH_ROWS: usize = 32;

pub(super) fn completed_gpu_time(
    command: &metal::CommandBufferRef,
) -> Result<f64, MetalRuntimeError> {
    if command.status() != MTLCommandBufferStatus::Completed {
        return Err(MetalRuntimeError::Dispatch(format!(
            "Metal command buffer ended with {:?}",
            command.status()
        )));
    }
    let gpu_start = command_gpu_timestamp(command, "GPUStartTime")?;
    let gpu_end = command_gpu_timestamp(command, "GPUEndTime")?;
    if !gpu_start.is_finite() || !gpu_end.is_finite() || gpu_start < 0.0 || gpu_end < gpu_start {
        return Err(MetalRuntimeError::Dispatch(
            "Metal command buffer returned invalid GPU timing evidence".into(),
        ));
    }
    Ok(gpu_end - gpu_start)
}

fn command_gpu_timestamp(
    command: &metal::CommandBufferRef,
    selector: &str,
) -> Result<f64, MetalRuntimeError> {
    unsafe { command.send_message(Sel::register(selector), ()) }.map_err(|error| {
        MetalRuntimeError::Dispatch(format!(
            "Metal command buffer cannot read {selector}: {error}"
        ))
    })
}

pub(super) fn pipeline(
    device: &Device,
    library: &metal::LibraryRef,
    name: &str,
) -> Result<ComputePipelineState, MetalRuntimeError> {
    let function = library.get_function(name, None).map_err(|error| {
        MetalRuntimeError::KernelUnavailable(format!("Metal entrypoint {name} is missing: {error}"))
    })?;
    device
        .new_compute_pipeline_state_with_function(&function)
        .map_err(|error| {
            MetalRuntimeError::KernelUnavailable(format!(
                "Metal entrypoint {name} cannot create a pipeline: {error}"
            ))
        })
}

pub(super) fn buffer_with_slice<T>(device: &Device, values: &[T]) -> Buffer {
    device.new_buffer_with_data(
        values.as_ptr().cast::<c_void>(),
        size_of_val(values) as u64,
        MTLResourceOptions::StorageModeShared,
    )
}

pub(super) fn read_buffer<T: Copy>(
    buffer: &BufferRef,
    count: usize,
    label: &str,
) -> Result<Vec<T>, MetalRuntimeError> {
    let expected = count
        .checked_mul(std::mem::size_of::<T>())
        .ok_or_else(|| MetalRuntimeError::ResourceLimit(format!("{label} buffer overflow")))?;
    if buffer.length() != expected as u64 || buffer.contents().is_null() {
        return Err(MetalRuntimeError::Dispatch(format!(
            "Metal {label} buffer has an invalid mapped length"
        )));
    }
    Ok(unsafe { std::slice::from_raw_parts(buffer.contents().cast::<T>(), count) }.to_vec())
}

pub(super) fn prefix_offsets(
    degrees: &[u64],
    record_count: usize,
    max_edges: u64,
) -> Result<Vec<u64>, MetalRuntimeError> {
    let mut offsets = Vec::with_capacity(record_count + 1);
    let mut directed = 0_u64;
    offsets.push(directed);
    for degree in degrees {
        if *degree >= record_count as u64 {
            return Err(MetalRuntimeError::Dispatch(
                "Metal degree exceeds the loop-free graph bound".into(),
            ));
        }
        directed = directed.checked_add(*degree).ok_or_else(|| {
            MetalRuntimeError::ResourceLimit("CSR directed entry count overflowed".into())
        })?;
        offsets.push(directed);
    }
    if !directed.is_multiple_of(2) {
        return Err(MetalRuntimeError::Dispatch(
            "Metal degree sum is not symmetric".into(),
        ));
    }
    let edges = directed / 2;
    if edges > max_edges {
        return resource_limit(format!(
            "Metal graph exceeds the undirected edge budget {max_edges} (observed {edges})"
        ));
    }
    Ok(offsets)
}

pub(super) fn admit_memory(
    record_count: usize,
    directed_entries: u64,
    limit: u64,
) -> Result<(), MetalRuntimeError> {
    let records = record_count as u64;
    let required = MEMORY_HEADROOM_BYTES
        .checked_add(
            records
                .checked_mul(256 * 2 + 16 + 16 + 16 + 8)
                .ok_or_else(memory_overflow)?,
        )
        .and_then(|total| total.checked_add(16))
        .and_then(|total| total.checked_add(directed_entries.checked_mul(16)?))
        .ok_or_else(memory_overflow)?;
    if required > limit {
        return resource_limit(format!(
            "Metal graph requires {required} accounted bytes; limit is {limit}"
        ));
    }
    Ok(())
}

pub(super) fn admit_query_memory(record_count: usize, limit: u64) -> Result<(), MetalRuntimeError> {
    let records = record_count as u64;
    // Rust input + shared fingerprint buffer, shared/raw query outputs, final
    // u64 CPU counts, the query value and one parameter block.
    let required = MEMORY_HEADROOM_BYTES
        .checked_add(
            records
                .checked_mul(256 * 2 + 8 * 2 + 16)
                .ok_or_else(memory_overflow)?,
        )
        .and_then(|total| total.checked_add(256 + 24))
        .ok_or_else(memory_overflow)?;
    if required > limit {
        return resource_limit(format!(
            "Metal Tanimoto query requires {required} accounted bytes; limit is {limit}"
        ));
    }
    Ok(())
}

pub(super) fn admit_knn_memory(
    record_count: usize,
    neighbors_per_vertex: usize,
    limit: u64,
) -> Result<(), MetalRuntimeError> {
    let records = record_count as u64;
    let neighbors = neighbors_per_vertex as u64;
    let batch_rows = record_count.min(MAX_TANIMOTO_KNN_BATCH_ROWS) as u64;
    let required = MEMORY_HEADROOM_BYTES
        .checked_add(records.checked_mul(256 * 2).ok_or_else(memory_overflow)?)
        .and_then(|total| total.checked_add(records.checked_mul(neighbors)?.checked_mul(8)?))
        .and_then(|total| total.checked_add(records.checked_mul(batch_rows)?.checked_mul(8)?))
        .and_then(|total| total.checked_add(batch_rows.checked_mul(neighbors)?.checked_mul(8)?))
        .and_then(|total| total.checked_add(32))
        .ok_or_else(memory_overflow)?;
    if required > limit {
        return resource_limit(format!(
            "Metal Tanimoto kNN requires {required} accounted bytes; limit is {limit}"
        ));
    }
    Ok(())
}

pub(super) fn admit_umap_memory(
    vertex_count: usize,
    edge_count: usize,
    limit: u64,
) -> Result<(), MetalRuntimeError> {
    let vertices = vertex_count as u64;
    let edges = edge_count as u64;
    let offsets = vertices.checked_add(1).ok_or_else(memory_overflow)?;
    let required = MEMORY_HEADROOM_BYTES
        .checked_add(offsets.checked_mul(16).ok_or_else(memory_overflow)?)
        .and_then(|total| total.checked_add(edges.checked_mul(16)?))
        .and_then(|total| total.checked_add(vertices.checked_mul(48)?))
        .ok_or_else(memory_overflow)?;
    if required > limit {
        return resource_limit(format!(
            "Metal UMAP requires {required} accounted bytes; limit is {limit}"
        ));
    }
    Ok(())
}

pub(super) fn memory_overflow() -> MetalRuntimeError {
    MetalRuntimeError::ResourceLimit("Metal working-set accounting overflowed".into())
}

pub(super) fn resource_limit<T>(message: impl Into<String>) -> Result<T, MetalRuntimeError> {
    Err(MetalRuntimeError::ResourceLimit(message.into()))
}
