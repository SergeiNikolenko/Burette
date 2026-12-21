use std::mem::size_of_val;

use burette_compute_core::{
    validate_stereo_constraints, ChiralVolumeConstraint, DistanceConstraint,
    DistanceGeometryOptimizationOptions, TetrahedralConstraint,
};
use metal::MTLSize;
use objc::rc::autoreleasepool;

use crate::platform::{
    MetalDistanceDispatch, MetalDistanceOptimizationDispatch, MetalStereoValidationDispatch,
};
use crate::MetalRuntimeError;

use super::support::{
    buffer_with_slice, completed_gpu_time, memory_overflow, read_buffer, resource_limit,
    MEMORY_HEADROOM_BYTES,
};
use super::MetalHost;

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct ConformerInitializeBatchV1 {
    pub(super) atom_count: u32,
    pub(super) conformer_count: u32,
    pub(super) output_atom_offset: u64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct ConformerDistanceBatchV1 {
    atom_count: u32,
    conformer_count: u32,
    pub(super) constraint_count: u32,
    reserved: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct ConformerOptimizeConfigV1 {
    atom_count: u32,
    conformer_count: u32,
    constraint_count: u32,
    max_iterations: u32,
    history_size: u32,
    max_line_search_steps: u32,
    reserved0: u32,
    reserved1: u32,
    pub(super) gradient_tolerance: f32,
    relative_step_tolerance: f32,
    armijo_coefficient: f32,
    pub(super) max_step_factor: f32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct ConformerStereoBatchV1 {
    atom_count: u32,
    conformer_count: u32,
    chiral_count: u32,
    tetrahedral_count: u32,
}

impl MetalHost {
    pub(crate) fn initialize_conformers_profiled(
        &self,
        seed_words: &[[u32; 4]],
        atom_count: u32,
        max_memory_bytes: u64,
    ) -> Result<(Vec<[f32; 4]>, f64), MetalRuntimeError> {
        if seed_words.is_empty() || atom_count == 0 {
            return resource_limit("conformer initialization requires seeds and atoms");
        }
        let conformer_count = u32::try_from(seed_words.len()).map_err(|_| {
            MetalRuntimeError::ResourceLimit("conformer count exceeds uint32".into())
        })?;
        let item_count = u64::from(atom_count)
            .checked_mul(u64::from(conformer_count))
            .ok_or_else(memory_overflow)?;
        if item_count > u64::from(u32::MAX) {
            return resource_limit("conformer initialization grid exceeds uint32");
        }
        let seed_bytes = u64::try_from(seed_words.len())
            .ok()
            .and_then(|count| count.checked_mul(size_of_val(&seed_words[0]) as u64))
            .ok_or_else(memory_overflow)?;
        // Apple Silicon uses unified memory: count caller input, Metal storage,
        // and the returned host Vec while it is copied from the completed buffer.
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(seed_bytes.checked_mul(2).ok_or_else(memory_overflow)?)
            .and_then(|bytes| bytes.checked_add(item_count.checked_mul(32)?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "conformer initialization requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let output_len = usize::try_from(item_count).map_err(|_| {
            MetalRuntimeError::ResourceLimit("conformer output exceeds address space".into())
        })?;
        let seeds_buffer = buffer_with_slice(&self.device, seed_words);
        let output_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; output_len]);
        let batch = ConformerInitializeBatchV1 {
            atom_count,
            conformer_count,
            output_atom_offset: 0,
        };
        let thread_width = self
            .conformer_initialize_pipeline
            .thread_execution_width()
            .min(
                self.conformer_initialize_pipeline
                    .max_total_threads_per_threadgroup(),
            );
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal conformer initializer advertises zero thread width".into(),
            ));
        }
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.conformer_initialize_pipeline);
            encoder.set_buffer(0, Some(&seeds_buffer), 0);
            encoder.set_bytes(
                1,
                size_of_val(&batch) as u64,
                (&batch as *const ConformerInitializeBatchV1).cast(),
            );
            encoder.set_buffer(2, Some(&output_buffer), 0);
            encoder.dispatch_threads(
                MTLSize {
                    width: item_count,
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
        let positions = read_buffer::<[f32; 4]>(&output_buffer, output_len, "conformer position")?;
        Ok((positions, gpu_time))
    }

    pub(crate) fn evaluate_distance_constraints_profiled(
        &self,
        positions: &[[f32; 4]],
        atom_count: u32,
        constraints: &[DistanceConstraint],
        max_memory_bytes: u64,
    ) -> Result<MetalDistanceDispatch, MetalRuntimeError> {
        if atom_count == 0
            || positions.is_empty()
            || !positions.len().is_multiple_of(atom_count as usize)
        {
            return resource_limit(
                "distance evaluation positions must contain complete non-empty conformers",
            );
        }
        if positions.iter().flatten().any(|value| !value.is_finite()) {
            return Err(MetalRuntimeError::Dispatch(
                "distance evaluation positions must be finite".into(),
            ));
        }
        let conformer_count =
            u32::try_from(positions.len() / atom_count as usize).map_err(|_| {
                MetalRuntimeError::ResourceLimit("conformer count exceeds uint32".into())
            })?;
        let constraint_count = u32::try_from(constraints.len()).map_err(|_| {
            MetalRuntimeError::ResourceLimit("constraint count exceeds uint32".into())
        })?;
        for constraint in constraints {
            if constraint.left_atom >= atom_count
                || constraint.right_atom >= atom_count
                || constraint.left_atom == constraint.right_atom
                || !constraint.lower_squared.is_finite()
                || !constraint.upper_squared.is_finite()
                || constraint.lower_squared < 0.0
                || constraint.upper_squared <= 0.0
                || constraint.upper_squared < constraint.lower_squared
                || !constraint.weight.is_finite()
                || constraint.weight < 0.0
            {
                return Err(MetalRuntimeError::Dispatch(
                    "distance constraint is outside the supported domain".into(),
                ));
            }
        }
        let item_count = u64::try_from(positions.len()).map_err(|_| memory_overflow())?;
        if item_count > u64::from(u32::MAX) {
            return resource_limit("distance evaluation grid exceeds uint32");
        }
        let constraint_storage_count = u64::from(constraint_count).max(1);
        let constraint_bytes = constraint_storage_count
            .checked_mul(60)
            .ok_or_else(memory_overflow)?;
        let item_bytes = item_count.checked_mul(72).ok_or_else(memory_overflow)?;
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(32)
            .and_then(|bytes| bytes.checked_add(constraint_bytes))
            .and_then(|bytes| bytes.checked_add(item_bytes))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "distance evaluation requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }

        let mut pairs = constraints
            .iter()
            .map(|term| [term.left_atom, term.right_atom])
            .collect::<Vec<_>>();
        let mut bounds = constraints
            .iter()
            .map(|term| [term.lower_squared, term.upper_squared])
            .collect::<Vec<_>>();
        let mut weights = constraints
            .iter()
            .map(|term| term.weight)
            .collect::<Vec<_>>();
        if constraints.is_empty() {
            pairs.push([0, 0]);
            bounds.push([0.0, 0.0]);
            weights.push(0.0);
        }
        let position_buffer = buffer_with_slice(&self.device, positions);
        let pair_buffer = buffer_with_slice(&self.device, &pairs);
        let bounds_buffer = buffer_with_slice(&self.device, &bounds);
        let weight_buffer = buffer_with_slice(&self.device, &weights);
        let energy_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; positions.len()]);
        let gradient_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; positions.len()]);
        let batch = ConformerDistanceBatchV1 {
            atom_count,
            conformer_count,
            constraint_count,
            reserved: 0,
        };
        let thread_width = self
            .conformer_distance_pipeline
            .thread_execution_width()
            .min(
                self.conformer_distance_pipeline
                    .max_total_threads_per_threadgroup(),
            );
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal distance pipeline advertises zero thread width".into(),
            ));
        }
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.conformer_distance_pipeline);
            encoder.set_buffer(0, Some(&position_buffer), 0);
            encoder.set_buffer(1, Some(&pair_buffer), 0);
            encoder.set_buffer(2, Some(&bounds_buffer), 0);
            encoder.set_buffer(3, Some(&weight_buffer), 0);
            encoder.set_bytes(
                4,
                size_of_val(&batch) as u64,
                (&batch as *const ConformerDistanceBatchV1).cast(),
            );
            encoder.set_buffer(5, Some(&energy_buffer), 0);
            encoder.set_buffer(6, Some(&gradient_buffer), 0);
            encoder.dispatch_threads(
                MTLSize {
                    width: item_count,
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
        let energies = read_buffer::<f32>(&energy_buffer, positions.len(), "atom energy")?;
        let gradients =
            read_buffer::<[f32; 4]>(&gradient_buffer, positions.len(), "distance gradient")?;
        Ok(MetalDistanceDispatch {
            atom_energies: energies,
            gradients,
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn optimize_distance_geometry_profiled(
        &self,
        positions: &[[f32; 4]],
        atom_count: u32,
        constraints: &[DistanceConstraint],
        options: DistanceGeometryOptimizationOptions,
        max_memory_bytes: u64,
    ) -> Result<MetalDistanceOptimizationDispatch, MetalRuntimeError> {
        let options = options
            .validate()
            .map_err(|error| MetalRuntimeError::ResourceLimit(error.to_string()))?;
        if atom_count == 0
            || positions.is_empty()
            || !positions.len().is_multiple_of(atom_count as usize)
        {
            return resource_limit(
                "distance optimization positions must contain complete non-empty conformers",
            );
        }
        if positions.iter().flatten().any(|value| !value.is_finite()) {
            return Err(MetalRuntimeError::Dispatch(
                "distance optimization positions must be finite".into(),
            ));
        }
        let conformer_count =
            u32::try_from(positions.len() / atom_count as usize).map_err(|_| {
                MetalRuntimeError::ResourceLimit("conformer count exceeds uint32".into())
            })?;
        let constraint_count = u32::try_from(constraints.len()).map_err(|_| {
            MetalRuntimeError::ResourceLimit("constraint count exceeds uint32".into())
        })?;
        for constraint in constraints {
            if constraint.left_atom >= atom_count
                || constraint.right_atom >= atom_count
                || constraint.left_atom == constraint.right_atom
                || !constraint.lower_squared.is_finite()
                || !constraint.upper_squared.is_finite()
                || constraint.lower_squared < 0.0
                || constraint.upper_squared <= 0.0
                || constraint.upper_squared < constraint.lower_squared
                || !constraint.weight.is_finite()
                || constraint.weight < 0.0
            {
                return Err(MetalRuntimeError::Dispatch(
                    "distance constraint is outside the supported domain".into(),
                ));
            }
        }

        let item_count = u64::try_from(positions.len()).map_err(|_| memory_overflow())?;
        let history_count = item_count
            .checked_mul(u64::from(options.history_size))
            .ok_or_else(memory_overflow)?;
        let scalar_history_count = u64::from(conformer_count)
            .checked_mul(u64::from(options.history_size))
            .ok_or_else(memory_overflow)?;
        let constraint_storage_count = u64::from(constraint_count).max(1);
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(48)
            .and_then(|bytes| bytes.checked_add(constraint_storage_count.checked_mul(60)?))
            .and_then(|bytes| bytes.checked_add(item_count.checked_mul(112)?))
            .and_then(|bytes| bytes.checked_add(history_count.checked_mul(48)?))
            .and_then(|bytes| bytes.checked_add(scalar_history_count.checked_mul(12)?))
            .and_then(|bytes| bytes.checked_add(u64::from(conformer_count).checked_mul(32)?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "distance optimization requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let item_len = usize::try_from(item_count).map_err(|_| memory_overflow())?;
        let history_len = usize::try_from(history_count).map_err(|_| memory_overflow())?;
        let scalar_history_len =
            usize::try_from(scalar_history_count).map_err(|_| memory_overflow())?;
        let conformer_len = conformer_count as usize;

        let mut pairs = constraints
            .iter()
            .map(|term| [term.left_atom, term.right_atom])
            .collect::<Vec<_>>();
        let mut bounds = constraints
            .iter()
            .map(|term| [term.lower_squared, term.upper_squared])
            .collect::<Vec<_>>();
        let mut weights = constraints
            .iter()
            .map(|term| term.weight)
            .collect::<Vec<_>>();
        if constraints.is_empty() {
            pairs.push([0, 0]);
            bounds.push([0.0, 1.0]);
            weights.push(0.0);
        }
        let position_buffer = buffer_with_slice(&self.device, positions);
        let pair_buffer = buffer_with_slice(&self.device, &pairs);
        let bounds_buffer = buffer_with_slice(&self.device, &bounds);
        let weight_buffer = buffer_with_slice(&self.device, &weights);
        let gradient_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let direction_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let old_position_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let old_gradient_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; item_len]);
        let history_step_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; history_len]);
        let history_gradient_buffer =
            buffer_with_slice(&self.device, &vec![[0.0_f32; 4]; history_len]);
        let inverse_curvature_buffer =
            buffer_with_slice(&self.device, &vec![0.0_f32; scalar_history_len]);
        let alpha_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; scalar_history_len]);
        let energy_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; conformer_len]);
        let gradient_max_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; conformer_len]);
        let iteration_buffer = buffer_with_slice(&self.device, &vec![0_u32; conformer_len]);
        let status_buffer = buffer_with_slice(&self.device, &vec![3_u32; conformer_len]);
        let config = ConformerOptimizeConfigV1 {
            atom_count,
            conformer_count,
            constraint_count,
            max_iterations: options.max_iterations,
            history_size: u32::from(options.history_size),
            max_line_search_steps: u32::from(options.max_line_search_steps),
            reserved0: 0,
            reserved1: 0,
            gradient_tolerance: options.gradient_tolerance,
            relative_step_tolerance: options.relative_step_tolerance,
            armijo_coefficient: options.armijo_coefficient,
            max_step_factor: options.max_step_factor,
        };
        if self
            .conformer_optimize_pipeline
            .max_total_threads_per_threadgroup()
            < 32
        {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal optimizer pipeline cannot dispatch the required 32-thread group".into(),
            ));
        }

        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.conformer_optimize_pipeline);
            for (index, buffer) in [
                &position_buffer,
                &pair_buffer,
                &bounds_buffer,
                &weight_buffer,
            ]
            .into_iter()
            .enumerate()
            {
                encoder.set_buffer(index as u64, Some(buffer), 0);
            }
            encoder.set_bytes(
                4,
                size_of_val(&config) as u64,
                (&config as *const ConformerOptimizeConfigV1).cast(),
            );
            for (index, buffer) in [
                &gradient_buffer,
                &direction_buffer,
                &old_position_buffer,
                &old_gradient_buffer,
                &history_step_buffer,
                &history_gradient_buffer,
                &inverse_curvature_buffer,
                &alpha_buffer,
                &energy_buffer,
                &gradient_max_buffer,
                &iteration_buffer,
                &status_buffer,
            ]
            .into_iter()
            .enumerate()
            {
                encoder.set_buffer((index + 5) as u64, Some(buffer), 0);
            }
            encoder.dispatch_thread_groups(
                MTLSize {
                    width: u64::from(conformer_count),
                    height: 1,
                    depth: 1,
                },
                MTLSize {
                    width: 32,
                    height: 1,
                    depth: 1,
                },
            );
            encoder.end_encoding();
            command.commit();
            command.wait_until_completed();
            completed_gpu_time(command)
        })?;
        Ok(MetalDistanceOptimizationDispatch {
            positions: read_buffer(&position_buffer, item_len, "optimized position")?,
            energies: read_buffer(&energy_buffer, conformer_len, "optimized energy")?,
            scaled_gradient_maxima: read_buffer(
                &gradient_max_buffer,
                conformer_len,
                "optimized gradient maximum",
            )?,
            iterations: read_buffer(&iteration_buffer, conformer_len, "optimizer iteration")?,
            statuses: read_buffer(&status_buffer, conformer_len, "optimizer status")?,
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn validate_stereo_profiled(
        &self,
        positions: &[[f32; 4]],
        atom_count: u32,
        chiral: &[ChiralVolumeConstraint],
        tetrahedral: &[TetrahedralConstraint],
        max_memory_bytes: u64,
    ) -> Result<MetalStereoValidationDispatch, MetalRuntimeError> {
        if atom_count == 0
            || positions.is_empty()
            || !positions.len().is_multiple_of(atom_count as usize)
        {
            return resource_limit(
                "stereo validation positions must contain complete non-empty conformers",
            );
        }
        validate_stereo_constraints(atom_count as usize, chiral, tetrahedral)
            .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()))?;
        if tetrahedral
            .iter()
            .any(|constraint| constraint.in_fused_small_ring && constraint.atoms[0] >= atom_count)
        {
            return Err(MetalRuntimeError::Dispatch(
                "tetrahedral center is outside the supported atom range".into(),
            ));
        }
        let conformer_count =
            u32::try_from(positions.len() / atom_count as usize).map_err(|_| {
                MetalRuntimeError::ResourceLimit("conformer count exceeds uint32".into())
            })?;
        let chiral_count = u32::try_from(chiral.len()).map_err(|_| {
            MetalRuntimeError::ResourceLimit("chiral term count exceeds uint32".into())
        })?;
        let tetrahedral_count = u32::try_from(tetrahedral.len()).map_err(|_| {
            MetalRuntimeError::ResourceLimit("tetrahedral term count exceeds uint32".into())
        })?;
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(
                u64::try_from(positions.len())
                    .map_err(|_| memory_overflow())?
                    .checked_mul(32)
                    .ok_or_else(memory_overflow)?,
            )
            .and_then(|bytes| bytes.checked_add(u64::from(chiral_count).max(1).checked_mul(48)?))
            .and_then(|bytes| {
                bytes.checked_add(u64::from(tetrahedral_count).max(1).checked_mul(44)?)
            })
            .and_then(|bytes| bytes.checked_add(u64::from(conformer_count).checked_mul(8)?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "stereo validation requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }

        let mut chiral_atoms = chiral.iter().map(|term| term.atoms).collect::<Vec<_>>();
        let mut chiral_bounds = chiral
            .iter()
            .map(|term| [term.lower, term.upper])
            .collect::<Vec<_>>();
        if chiral_atoms.is_empty() {
            chiral_atoms.push([0; 4]);
            chiral_bounds.push([0.0; 2]);
        }
        let mut tetrahedral_atoms = tetrahedral
            .iter()
            .flat_map(|term| term.atoms)
            .collect::<Vec<_>>();
        let mut tetrahedral_flags = tetrahedral
            .iter()
            .map(|term| u32::from(term.in_fused_small_ring))
            .collect::<Vec<_>>();
        if tetrahedral_atoms.is_empty() {
            tetrahedral_atoms.extend([0; 5]);
            tetrahedral_flags.push(0);
        }
        let position_buffer = buffer_with_slice(&self.device, positions);
        let chiral_atom_buffer = buffer_with_slice(&self.device, &chiral_atoms);
        let chiral_bounds_buffer = buffer_with_slice(&self.device, &chiral_bounds);
        let tetrahedral_atom_buffer = buffer_with_slice(&self.device, &tetrahedral_atoms);
        let tetrahedral_flags_buffer = buffer_with_slice(&self.device, &tetrahedral_flags);
        let failure_buffer =
            buffer_with_slice(&self.device, &vec![0_u32; conformer_count as usize]);
        let batch = ConformerStereoBatchV1 {
            atom_count,
            conformer_count,
            chiral_count,
            tetrahedral_count,
        };
        let thread_width = self.conformer_stereo_pipeline.thread_execution_width().min(
            self.conformer_stereo_pipeline
                .max_total_threads_per_threadgroup(),
        );
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal stereo pipeline advertises zero thread width".into(),
            ));
        }
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.conformer_stereo_pipeline);
            for (index, buffer) in [
                &position_buffer,
                &chiral_atom_buffer,
                &chiral_bounds_buffer,
                &tetrahedral_atom_buffer,
                &tetrahedral_flags_buffer,
            ]
            .into_iter()
            .enumerate()
            {
                encoder.set_buffer(index as u64, Some(buffer), 0);
            }
            encoder.set_bytes(
                5,
                size_of_val(&batch) as u64,
                (&batch as *const ConformerStereoBatchV1).cast(),
            );
            encoder.set_buffer(6, Some(&failure_buffer), 0);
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
        let failure_flags =
            read_buffer(&failure_buffer, conformer_count as usize, "stereo failure")?;
        if failure_flags.iter().any(|flags| flags & !0b111 != 0) {
            return Err(MetalRuntimeError::Dispatch(
                "Metal stereo validator returned unknown failure bits".into(),
            ));
        }
        Ok(MetalStereoValidationDispatch {
            failure_flags,
            gpu_time_seconds: gpu_time,
        })
    }
}
