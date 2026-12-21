use std::mem::size_of_val;

use burette_compute_core::{
    validate_mmff_parameters, DistanceGeometryOptimizationOptions, MmffParameters,
};
use metal::MTLSize;
use objc::rc::autoreleasepool;

use crate::platform::{MetalMmffDispatch, MetalMmffOptimizationDispatch};
use crate::MetalRuntimeError;

use super::support::{
    buffer_with_slice, completed_gpu_time, memory_overflow, read_buffer, resource_limit,
    MEMORY_HEADROOM_BYTES,
};
use super::MetalHost;

#[repr(C)]
#[derive(Clone, Copy)]
struct MmffBatchV1 {
    atom_count: u32,
    conformer_count: u32,
    bond_count: u32,
    angle_count: u32,
    stretch_bend_count: u32,
    out_of_plane_count: u32,
    torsion_count: u32,
    van_der_waals_count: u32,
    electrostatic_count: u32,
    reserved0: u32,
    reserved1: u32,
    reserved2: u32,
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Default)]
struct MmffTermV1 {
    atoms: [u32; 4],
    parameters0: [f32; 4],
    parameters1: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MmffOptimizeConfigV1 {
    batch: MmffBatchV1,
    max_iterations: u32,
    history_size: u32,
    max_line_search_steps: u32,
    bfgs_max_atoms: u32,
    gradient_tolerance: f32,
    relative_step_tolerance: f32,
    armijo_coefficient: f32,
    max_step_factor: f32,
}

impl MetalHost {
    pub(crate) fn evaluate_mmff_profiled(
        &self,
        positions: &[[f32; 4]],
        parameters: &MmffParameters,
        max_memory_bytes: u64,
    ) -> Result<MetalMmffDispatch, MetalRuntimeError> {
        validate_mmff_parameters(parameters)
            .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()))?;
        let atom_count = parameters.atom_count;
        if positions.is_empty() || !positions.len().is_multiple_of(atom_count as usize) {
            return resource_limit("MMFF positions must contain complete non-empty conformers");
        }
        if positions.iter().flatten().any(|value| !value.is_finite()) {
            return Err(MetalRuntimeError::Dispatch(
                "MMFF positions must be finite".into(),
            ));
        }
        let conformer_count =
            u32::try_from(positions.len() / atom_count as usize).map_err(|_| {
                MetalRuntimeError::ResourceLimit("MMFF conformer count exceeds uint32".into())
            })?;
        let (batch, packed_terms, term_count) = pack_mmff_terms(parameters, conformer_count)?;
        let item_count = u64::try_from(positions.len()).map_err(|_| memory_overflow())?;
        // Unified-memory peak includes the caller coordinates, mutable Metal
        // coordinates, gradient buffer plus returned gradient Vec, both
        // breakdown views, and caller/packed/Metal representations of terms.
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(item_count.checked_mul(64).ok_or_else(memory_overflow)?)
            .and_then(|bytes| bytes.checked_add(u64::from(conformer_count).checked_mul(64)?))
            .and_then(|bytes| bytes.checked_add(term_count.checked_mul(144)?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "MMFF evaluation requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }

        let position_buffer = buffer_with_slice(&self.device, positions);
        let term_buffers = packed_terms
            .each_ref()
            .map(|terms| buffer_with_slice(&self.device, terms));
        let breakdown_buffer = buffer_with_slice(
            &self.device,
            &vec![[0.0_f32; 4]; conformer_count as usize * 2],
        );
        let gradient_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; positions.len()]);
        let mut gpu_time_seconds = 0.0;
        for (pipeline, output) in [
            (&self.mmff_energy_pipeline, &breakdown_buffer),
            (&self.mmff_gradient_pipeline, &gradient_buffer),
        ] {
            let thread_width = pipeline
                .thread_execution_width()
                .min(pipeline.max_total_threads_per_threadgroup());
            if thread_width == 0 {
                return Err(MetalRuntimeError::KernelUnavailable(
                    "Metal MMFF pipeline advertises zero thread width".into(),
                ));
            }
            gpu_time_seconds += autoreleasepool(|| {
                let command = self.queue.new_command_buffer();
                let encoder = command.new_compute_command_encoder();
                encoder.set_compute_pipeline_state(pipeline);
                encoder.set_buffer(0, Some(&position_buffer), 0);
                encoder.set_bytes(
                    1,
                    size_of_val(&batch) as u64,
                    (&batch as *const MmffBatchV1).cast(),
                );
                for (index, buffer) in term_buffers.iter().enumerate() {
                    encoder.set_buffer((index + 2) as u64, Some(buffer), 0);
                }
                encoder.set_buffer(9, Some(output), 0);
                encoder.dispatch_threads(
                    MTLSize {
                        width: u64::from(conformer_count),
                        height: 1,
                        depth: 1,
                    },
                    MTLSize {
                        width: thread_width,
                        height: 1,
                        depth: 1,
                    },
                );
                encoder.end_encoding();
                command.commit();
                command.wait_until_completed();
                completed_gpu_time(command)
            })?;
        }
        Ok(MetalMmffDispatch {
            breakdown_vectors: read_buffer(
                &breakdown_buffer,
                conformer_count as usize * 2,
                "MMFF energy breakdown",
            )?,
            gradients: read_buffer(&gradient_buffer, positions.len(), "MMFF gradient")?,
            gpu_time_seconds,
        })
    }

    pub(crate) fn optimize_mmff_profiled(
        &self,
        positions: &[[f32; 4]],
        parameters: &MmffParameters,
        options: DistanceGeometryOptimizationOptions,
        max_memory_bytes: u64,
    ) -> Result<MetalMmffOptimizationDispatch, MetalRuntimeError> {
        validate_mmff_parameters(parameters)
            .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()))?;
        let options = options
            .validate()
            .map_err(|error| MetalRuntimeError::ResourceLimit(error.to_string()))?;
        let atom_count = parameters.atom_count;
        if positions.is_empty() || !positions.len().is_multiple_of(atom_count as usize) {
            return resource_limit("MMFF optimization requires complete non-empty conformers");
        }
        if positions.iter().flatten().any(|value| !value.is_finite()) {
            return Err(MetalRuntimeError::Dispatch(
                "MMFF optimization positions must be finite".into(),
            ));
        }
        let conformer_count =
            u32::try_from(positions.len() / atom_count as usize).map_err(|_| {
                MetalRuntimeError::ResourceLimit("MMFF conformer count exceeds uint32".into())
            })?;
        let (batch, packed_terms, term_count) = pack_mmff_terms(parameters, conformer_count)?;
        let item_count = u64::try_from(positions.len()).map_err(|_| memory_overflow())?;
        let use_bfgs = atom_count <= 32;
        let history_items = if use_bfgs {
            1
        } else {
            item_count
                .checked_mul(u64::from(options.history_size))
                .ok_or_else(memory_overflow)?
        };
        let scalar_history_items = if use_bfgs {
            1
        } else {
            u64::from(conformer_count)
                .checked_mul(u64::from(options.history_size))
                .ok_or_else(memory_overflow)?
        };
        let coordinate_count = u64::from(atom_count)
            .checked_mul(3)
            .ok_or_else(memory_overflow)?;
        let hessian_items = if use_bfgs {
            u64::from(conformer_count)
                .checked_mul(coordinate_count)
                .and_then(|value| value.checked_mul(coordinate_count))
                .ok_or_else(memory_overflow)?
        } else {
            1
        };
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(item_count.checked_mul(112).ok_or_else(memory_overflow)?)
            .and_then(|bytes| bytes.checked_add(history_items.checked_mul(32)?))
            .and_then(|bytes| bytes.checked_add(scalar_history_items.checked_mul(8)?))
            .and_then(|bytes| bytes.checked_add(hessian_items.checked_mul(8)?))
            .and_then(|bytes| bytes.checked_add(u64::from(conformer_count).checked_mul(48)?))
            .and_then(|bytes| bytes.checked_add(term_count.checked_mul(144)?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "MMFF optimization requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let item_len = usize::try_from(item_count).map_err(|_| memory_overflow())?;
        let history_len = usize::try_from(history_items).map_err(|_| memory_overflow())?;
        let scalar_history_len =
            usize::try_from(scalar_history_items).map_err(|_| memory_overflow())?;
        let hessian_len = usize::try_from(hessian_items).map_err(|_| memory_overflow())?;
        let conformer_len = conformer_count as usize;
        let position_buffer = buffer_with_slice(&self.device, positions);
        let term_buffers = packed_terms
            .each_ref()
            .map(|terms| buffer_with_slice(&self.device, terms));
        let gradient_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let direction_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let old_position_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let old_gradient_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let history_step_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; history_len]);
        let history_delta_buffer =
            buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; history_len]);
        let inverse_curvature_buffer =
            buffer_with_slice(&self.device, &vec![0.0_f32; scalar_history_len]);
        let alpha_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; scalar_history_len]);
        let hessian_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; hessian_len]);
        let energy_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; conformer_len]);
        let gradient_max_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; conformer_len]);
        let iteration_buffer = buffer_with_slice(&self.device, &vec![0_u32; conformer_len]);
        let status_buffer = buffer_with_slice(&self.device, &vec![3_u32; conformer_len]);
        let optimizer_buffer = buffer_with_slice(&self.device, &vec![2_u32; conformer_len]);
        let config = MmffOptimizeConfigV1 {
            batch,
            max_iterations: options.max_iterations,
            history_size: u32::from(options.history_size),
            max_line_search_steps: u32::from(options.max_line_search_steps),
            bfgs_max_atoms: 32,
            gradient_tolerance: options.gradient_tolerance,
            relative_step_tolerance: options.relative_step_tolerance,
            armijo_coefficient: options.armijo_coefficient,
            max_step_factor: options.max_step_factor,
        };
        let thread_width = self.mmff_optimize_pipeline.thread_execution_width().min(
            self.mmff_optimize_pipeline
                .max_total_threads_per_threadgroup(),
        );
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal MMFF optimizer advertises zero thread width".into(),
            ));
        }
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.mmff_optimize_pipeline);
            encoder.set_buffer(0, Some(&position_buffer), 0);
            encoder.set_bytes(
                1,
                size_of_val(&config) as u64,
                (&config as *const MmffOptimizeConfigV1).cast(),
            );
            for (index, buffer) in term_buffers.iter().enumerate() {
                encoder.set_buffer((index + 2) as u64, Some(buffer), 0);
            }
            for (index, buffer) in [
                &gradient_buffer,
                &direction_buffer,
                &old_position_buffer,
                &old_gradient_buffer,
                &history_step_buffer,
                &history_delta_buffer,
                &inverse_curvature_buffer,
                &alpha_buffer,
                &hessian_buffer,
                &energy_buffer,
                &gradient_max_buffer,
                &iteration_buffer,
                &status_buffer,
                &optimizer_buffer,
            ]
            .into_iter()
            .enumerate()
            {
                encoder.set_buffer((index + 9) as u64, Some(buffer), 0);
            }
            encoder.dispatch_threads(
                MTLSize {
                    width: u64::from(conformer_count),
                    height: 1,
                    depth: 1,
                },
                MTLSize {
                    width: thread_width,
                    height: 1,
                    depth: 1,
                },
            );
            encoder.end_encoding();
            command.commit();
            command.wait_until_completed();
            completed_gpu_time(command)
        })?;
        Ok(MetalMmffOptimizationDispatch {
            positions: read_buffer(&position_buffer, item_len, "MMFF optimized position")?,
            energies: read_buffer(&energy_buffer, conformer_len, "MMFF optimized energy")?,
            scaled_gradient_maxima: read_buffer(
                &gradient_max_buffer,
                conformer_len,
                "MMFF optimized gradient maximum",
            )?,
            iterations: read_buffer(&iteration_buffer, conformer_len, "MMFF optimizer iteration")?,
            statuses: read_buffer(&status_buffer, conformer_len, "MMFF optimizer status")?,
            optimizers: read_buffer(&optimizer_buffer, conformer_len, "MMFF optimizer kind")?,
            gpu_time_seconds: gpu_time,
        })
    }
}

fn pack_mmff_terms(
    parameters: &MmffParameters,
    conformer_count: u32,
) -> Result<(MmffBatchV1, [Vec<MmffTermV1>; 7], u64), MetalRuntimeError> {
    let count = |value: usize| {
        u32::try_from(value)
            .map_err(|_| MetalRuntimeError::ResourceLimit("MMFF term count exceeds uint32".into()))
    };
    let counts = [
        count(parameters.bonds.len())?,
        count(parameters.angles.len())?,
        count(parameters.stretch_bends.len())?,
        count(parameters.out_of_planes.len())?,
        count(parameters.torsions.len())?,
        count(parameters.van_der_waals.len())?,
        count(parameters.electrostatics.len())?,
    ];
    let term_count = counts
        .iter()
        .try_fold(0_u64, |total, count| {
            total.checked_add(u64::from(*count).max(1))
        })
        .ok_or_else(memory_overflow)?;
    let mut groups = [
        parameters
            .bonds
            .iter()
            .map(|term| MmffTermV1 {
                atoms: [term.atoms[0], term.atoms[1], 0, 0],
                parameters0: [term.force_constant, term.equilibrium_distance, 0.0, 0.0],
                parameters1: [0.0; 4],
            })
            .collect::<Vec<_>>(),
        parameters
            .angles
            .iter()
            .map(|term| MmffTermV1 {
                atoms: [term.atoms[0], term.atoms[1], term.atoms[2], 0],
                parameters0: [
                    term.force_constant,
                    term.equilibrium_degrees,
                    u8::from(term.linear) as f32,
                    0.0,
                ],
                parameters1: [0.0; 4],
            })
            .collect::<Vec<_>>(),
        parameters
            .stretch_bends
            .iter()
            .map(|term| MmffTermV1 {
                atoms: [term.atoms[0], term.atoms[1], term.atoms[2], 0],
                parameters0: [
                    term.force_ij,
                    term.force_kj,
                    term.equilibrium_ij,
                    term.equilibrium_kj,
                ],
                parameters1: [term.equilibrium_degrees, 0.0, 0.0, 0.0],
            })
            .collect::<Vec<_>>(),
        parameters
            .out_of_planes
            .iter()
            .map(|term| MmffTermV1 {
                atoms: term.atoms,
                parameters0: [term.force_constant, 0.0, 0.0, 0.0],
                parameters1: [0.0; 4],
            })
            .collect::<Vec<_>>(),
        parameters
            .torsions
            .iter()
            .map(|term| MmffTermV1 {
                atoms: term.atoms,
                parameters0: [term.v1, term.v2, term.v3, 0.0],
                parameters1: [0.0; 4],
            })
            .collect::<Vec<_>>(),
        parameters
            .van_der_waals
            .iter()
            .map(|term| MmffTermV1 {
                atoms: [term.atoms[0], term.atoms[1], 0, 0],
                parameters0: [term.r_star, term.epsilon, 0.0, 0.0],
                parameters1: [0.0; 4],
            })
            .collect::<Vec<_>>(),
        parameters
            .electrostatics
            .iter()
            .map(|term| MmffTermV1 {
                atoms: [term.atoms[0], term.atoms[1], 0, 0],
                parameters0: [
                    term.charge_product,
                    u8::from(term.is_one_four) as f32,
                    0.0,
                    0.0,
                ],
                parameters1: [0.0; 4],
            })
            .collect::<Vec<_>>(),
    ];
    for group in &mut groups {
        if group.is_empty() {
            group.push(MmffTermV1::default());
        }
    }
    Ok((
        MmffBatchV1 {
            atom_count: parameters.atom_count,
            conformer_count,
            bond_count: counts[0],
            angle_count: counts[1],
            stretch_bend_count: counts[2],
            out_of_plane_count: counts[3],
            torsion_count: counts[4],
            van_der_waals_count: counts[5],
            electrostatic_count: counts[6],
            reserved0: 0,
            reserved1: 0,
            reserved2: 0,
        },
        groups,
        term_count,
    ))
}
