use std::{mem::size_of_val, sync::OnceLock};

use burette_compute_core::{
    pm6_h4_covalent_radius, rm1_multipole_parameters, semiempirical_parameters, Pm6FockPair,
    Rm1FockPair, SemiempiricalMolecule,
};
use metal::MTLSize;
use objc::rc::autoreleasepool;

use crate::platform::{
    MetalPm6D3Dispatch, MetalPm6H4HhDispatch, MetalPm6OneCenterFockDispatch,
    MetalPm6PairFockDispatch, MetalRm1FockDispatch, MetalRm1PairRotationDispatch,
    MetalSymmetricEigenDispatch,
};
use crate::runtime::{MetalPm6CorrectionBatch, MetalPm6OneCenterFockBatch};
use crate::MetalRuntimeError;

use super::support::{
    buffer_with_slice, completed_gpu_time, memory_overflow, read_buffer, resource_limit,
    MEMORY_HEADROOM_BYTES,
};
use super::MetalHost;

#[repr(C)]
#[derive(Clone, Copy)]
struct Rm1FockPairV1 {
    left_start: u32,
    left_count: u32,
    right_start: u32,
    right_count: u32,
    tensor_start: u32,
    reserved: u32,
}

type Pm6FockPairV1 = Rm1FockPairV1;

#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct Rm1PairRotationV1 {
    spans: [u32; 4],
    model: [u32; 4],
    delta: [f32; 4],
}

#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct Rm1PairParametersV1 {
    left0: [f32; 4],
    left1: [f32; 4],
    right0: [f32; 4],
    right1: [f32; 4],
}

#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct Pm6CorrectionAtomV1 {
    position_radius: [f32; 4],
    identity: [u32; 4],
}

#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct Pm6CorrectionMoleculeV1 {
    span: [u32; 4],
}

struct Pm6D3MetalTables {
    covalent_radii: Vec<f32>,
    pair_r0: Vec<f32>,
    reference_offsets: Vec<u32>,
    references: Vec<[f32; 4]>,
}

const PM6_D3_TABLE: &[u8] =
    include_bytes!("../../../../burette-compute-core/src/semiempirical/pm6_d3.generated.bin");
const PM6_D3_ELEMENTS: usize = 94;
const PM6_D3_PAIRS: usize = PM6_D3_ELEMENTS * PM6_D3_ELEMENTS;
const PM6_D3_REFERENCES: usize = 64_516;
const PM6_D3_HEADER_BYTES: usize = 24;

impl MetalHost {
    pub(crate) fn contract_rm1_pair_fock_profiled(
        &self,
        orbital_count: u32,
        density: &[f32],
        pairs: &[Rm1FockPair],
        max_memory_bytes: u64,
    ) -> Result<MetalRm1FockDispatch, MetalRuntimeError> {
        let matrix_len = usize::try_from(orbital_count)
            .ok()
            .and_then(|count| count.checked_mul(count))
            .ok_or_else(memory_overflow)?;
        if orbital_count == 0
            || orbital_count > 256
            || density.len() != matrix_len
            || density.iter().any(|value| !value.is_finite())
        {
            return resource_limit(
                "RM1 Fock contraction requires a finite square density matrix through 256 orbitals",
            );
        }
        let mut descriptors = Vec::with_capacity(pairs.len().max(1));
        let mut repulsion = Vec::with_capacity(pairs.len().max(1) * 256);
        for (pair_index, pair) in pairs.iter().enumerate() {
            if pair.repulsion_ev.len() != 256
                || pair.left_orbital_count == 0
                || pair.left_orbital_count > 4
                || pair.right_orbital_count == 0
                || pair.right_orbital_count > 4
                || pair.left_orbital_start + pair.left_orbital_count > orbital_count as usize
                || pair.right_orbital_start + pair.right_orbital_count > orbital_count as usize
                || pair.repulsion_ev.iter().any(|value| !value.is_finite())
            {
                return resource_limit(format!(
                    "RM1 Fock pair {pair_index} has an invalid orbital span or tensor"
                ));
            }
            descriptors.push(Rm1FockPairV1 {
                left_start: pair.left_orbital_start as u32,
                left_count: pair.left_orbital_count as u32,
                right_start: pair.right_orbital_start as u32,
                right_count: pair.right_orbital_count as u32,
                tensor_start: repulsion.len() as u32,
                reserved: 0,
            });
            repulsion.extend(pair.repulsion_ev.iter().map(|value| *value as f32));
        }
        let pair_count = u32::try_from(pairs.len()).map_err(|_| memory_overflow())?;
        if descriptors.is_empty() {
            descriptors.push(Rm1FockPairV1 {
                left_start: 0,
                left_count: 1,
                right_start: 0,
                right_count: 1,
                tensor_start: 0,
                reserved: 0,
            });
            repulsion.resize(256, 0.0);
        }
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(
                (matrix_len as u64)
                    .checked_mul(12)
                    .ok_or_else(memory_overflow)?,
            )
            .and_then(|bytes| bytes.checked_add((descriptors.len() as u64).checked_mul(24)?))
            .and_then(|bytes| bytes.checked_add((repulsion.len() as u64).checked_mul(4)?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "RM1 Fock contraction requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let density_buffer = buffer_with_slice(&self.device, density);
        let pair_buffer = buffer_with_slice(&self.device, &descriptors);
        let repulsion_buffer = buffer_with_slice(&self.device, &repulsion);
        let output_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; matrix_len]);
        let thread_width = self
            .rm1_fock_pipeline
            .thread_execution_width()
            .min(self.rm1_fock_pipeline.max_total_threads_per_threadgroup());
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal RM1 Fock pipeline advertises zero thread width".into(),
            ));
        }
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.rm1_fock_pipeline);
            encoder.set_buffer(0, Some(&density_buffer), 0);
            encoder.set_buffer(1, Some(&pair_buffer), 0);
            encoder.set_buffer(2, Some(&repulsion_buffer), 0);
            encoder.set_bytes(
                3,
                size_of_val(&orbital_count) as u64,
                (&orbital_count as *const u32).cast(),
            );
            encoder.set_bytes(
                4,
                size_of_val(&pair_count) as u64,
                (&pair_count as *const u32).cast(),
            );
            encoder.set_buffer(5, Some(&output_buffer), 0);
            encoder.dispatch_threads(
                MTLSize {
                    width: matrix_len as u64,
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
        Ok(MetalRm1FockDispatch {
            contribution_ev: read_buffer(&output_buffer, matrix_len, "RM1 Fock contribution")?,
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn contract_pm6_pair_fock_profiled(
        &self,
        orbital_count: u32,
        density: &[f32],
        pairs: &[Pm6FockPair],
        max_memory_bytes: u64,
    ) -> Result<MetalPm6PairFockDispatch, MetalRuntimeError> {
        let matrix_len = usize::try_from(orbital_count)
            .ok()
            .and_then(|count| count.checked_mul(count))
            .ok_or_else(memory_overflow)?;
        if orbital_count == 0
            || orbital_count > 256
            || density.len() != matrix_len
            || density.iter().any(|value| !value.is_finite())
        {
            return resource_limit(
                "PM6 Fock contraction requires a finite square density matrix through 256 orbitals",
            );
        }
        let mut descriptors = Vec::with_capacity(pairs.len().max(1));
        let mut repulsion = Vec::new();
        for (pair_index, pair) in pairs.iter().enumerate() {
            let expected = pair
                .left_orbital_count
                .checked_mul(pair.left_orbital_count)
                .and_then(|value| value.checked_mul(pair.right_orbital_count))
                .and_then(|value| value.checked_mul(pair.right_orbital_count));
            if expected != Some(pair.repulsion_ev.len())
                || !matches!(pair.left_orbital_count, 1 | 4 | 9)
                || !matches!(pair.right_orbital_count, 1 | 4 | 9)
                || pair.left_orbital_start + pair.left_orbital_count > orbital_count as usize
                || pair.right_orbital_start + pair.right_orbital_count > orbital_count as usize
                || pair.repulsion_ev.iter().any(|value| !value.is_finite())
            {
                return resource_limit(format!(
                    "PM6 Fock pair {pair_index} has an invalid orbital span or tensor"
                ));
            }
            descriptors.push(Pm6FockPairV1 {
                left_start: u32::try_from(pair.left_orbital_start)
                    .map_err(|_| memory_overflow())?,
                left_count: pair.left_orbital_count as u32,
                right_start: u32::try_from(pair.right_orbital_start)
                    .map_err(|_| memory_overflow())?,
                right_count: pair.right_orbital_count as u32,
                tensor_start: u32::try_from(repulsion.len()).map_err(|_| memory_overflow())?,
                reserved: 0,
            });
            repulsion.extend(pair.repulsion_ev.iter().map(|value| *value as f32));
        }
        let pair_count = u32::try_from(pairs.len()).map_err(|_| memory_overflow())?;
        if descriptors.is_empty() {
            descriptors.push(Pm6FockPairV1 {
                left_start: 0,
                left_count: 1,
                right_start: 0,
                right_count: 1,
                tensor_start: 0,
                reserved: 0,
            });
            repulsion.push(0.0);
        }
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(
                (matrix_len as u64)
                    .checked_mul(12)
                    .ok_or_else(memory_overflow)?,
            )
            .and_then(|bytes| bytes.checked_add((descriptors.len() as u64).checked_mul(24)?))
            .and_then(|bytes| bytes.checked_add((repulsion.len() as u64).checked_mul(4)?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "PM6 Fock contraction requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let density_buffer = buffer_with_slice(&self.device, density);
        let pair_buffer = buffer_with_slice(&self.device, &descriptors);
        let repulsion_buffer = buffer_with_slice(&self.device, &repulsion);
        let output_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; matrix_len]);
        let thread_width = self.pm6_pair_fock_pipeline.thread_execution_width().min(
            self.pm6_pair_fock_pipeline
                .max_total_threads_per_threadgroup(),
        );
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal PM6 Fock pipeline advertises zero thread width".into(),
            ));
        }
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.pm6_pair_fock_pipeline);
            encoder.set_buffer(0, Some(&density_buffer), 0);
            encoder.set_buffer(1, Some(&pair_buffer), 0);
            encoder.set_buffer(2, Some(&repulsion_buffer), 0);
            encoder.set_bytes(
                3,
                size_of_val(&orbital_count) as u64,
                (&orbital_count as *const u32).cast(),
            );
            encoder.set_bytes(
                4,
                size_of_val(&pair_count) as u64,
                (&pair_count as *const u32).cast(),
            );
            encoder.set_buffer(5, Some(&output_buffer), 0);
            encoder.dispatch_threads(
                MTLSize {
                    width: matrix_len as u64,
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
        Ok(MetalPm6PairFockDispatch {
            contribution_ev: read_buffer(&output_buffer, matrix_len, "PM6 Fock contribution")?,
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn symmetric_eigen_profiled(
        &self,
        matrix: &[f32],
        order: u32,
        max_memory_bytes: u64,
    ) -> Result<MetalSymmetricEigenDispatch, MetalRuntimeError> {
        let matrix_len = usize::try_from(order)
            .ok()
            .and_then(|value| value.checked_mul(value))
            .ok_or_else(memory_overflow)?;
        if order == 0
            || order > 32
            || matrix.len() != matrix_len
            || matrix.iter().any(|value| !value.is_finite())
        {
            return resource_limit(
                "Metal symmetric eigensolver requires a finite square matrix through order 32",
            );
        }
        let required_bytes = MEMORY_HEADROOM_BYTES + 1024 * 4 * 3 + 32 * 4 + 8;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "Metal symmetric eigensolver requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let mut padded = vec![0.0_f32; 1024];
        for row in 0..order as usize {
            for column in 0..order as usize {
                padded[row * 32 + column] = matrix[row * order as usize + column];
            }
        }
        let matrix_buffer = buffer_with_slice(&self.device, &padded);
        let order_buffer = buffer_with_slice(&self.device, &[order]);
        let eigenvalue_buffer = buffer_with_slice(&self.device, &[0.0_f32; 32]);
        let eigenvector_buffer = buffer_with_slice(&self.device, &[0.0_f32; 1024]);
        let status_buffer = buffer_with_slice(&self.device, &[u32::MAX]);
        let matrix_count = 1_u32;
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.rm1_eigen_pipeline);
            encoder.set_buffer(0, Some(&matrix_buffer), 0);
            encoder.set_buffer(1, Some(&order_buffer), 0);
            encoder.set_bytes(
                2,
                size_of_val(&matrix_count) as u64,
                (&matrix_count as *const u32).cast(),
            );
            encoder.set_buffer(3, Some(&eigenvalue_buffer), 0);
            encoder.set_buffer(4, Some(&eigenvector_buffer), 0);
            encoder.set_buffer(5, Some(&status_buffer), 0);
            encoder.dispatch_thread_groups(
                MTLSize {
                    width: 1,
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
        let padded_vectors =
            read_buffer::<f32>(&eigenvector_buffer, 1024, "RM1 symmetric eigenvector")?;
        let mut eigenvectors = vec![0.0; matrix_len];
        for row in 0..order as usize {
            for column in 0..order as usize {
                eigenvectors[row * order as usize + column] = padded_vectors[row * 32 + column];
            }
        }
        let mut eigenvalues = read_buffer(&eigenvalue_buffer, 32, "RM1 eigenvalue")?;
        eigenvalues.truncate(order as usize);
        Ok(MetalSymmetricEigenDispatch {
            eigenvalues,
            eigenvectors,
            status: read_buffer::<u32>(&status_buffer, 1, "RM1 eigensolver status")?[0],
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn evaluate_pm6_h4_hh_profiled(
        &self,
        batch: MetalPm6CorrectionBatch<'_>,
        max_memory_bytes: u64,
    ) -> Result<MetalPm6H4HhDispatch, MetalRuntimeError> {
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(
                u64::try_from(batch.atoms.len())
                    .map_err(|_| memory_overflow())?
                    .checked_mul(std::mem::size_of::<Pm6CorrectionAtomV1>() as u64)
                    .ok_or_else(memory_overflow)?,
            )
            .and_then(|bytes| {
                bytes.checked_add(u64::try_from(batch.molecules.len()).ok()?.checked_mul(
                    (std::mem::size_of::<Pm6CorrectionMoleculeV1>()
                        + std::mem::size_of::<[f32; 2]>()) as u64,
                )?)
            })
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "PM6 H4/HH correction requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let atoms = batch
            .atoms
            .iter()
            .map(|atom| {
                let radius = pm6_h4_covalent_radius(atom.atomic_number).ok_or_else(|| {
                    MetalRuntimeError::Dispatch(format!(
                        "PM6 H4/HH correction does not support atomic number {}",
                        atom.atomic_number
                    ))
                })?;
                Ok(Pm6CorrectionAtomV1 {
                    position_radius: [
                        atom.position_angstrom[0] as f32,
                        atom.position_angstrom[1] as f32,
                        atom.position_angstrom[2] as f32,
                        radius as f32,
                    ],
                    identity: [u32::from(atom.atomic_number), 0, 0, 0],
                })
            })
            .collect::<Result<Vec<_>, MetalRuntimeError>>()?;
        let molecules = batch
            .molecules
            .iter()
            .map(|molecule| {
                Ok(Pm6CorrectionMoleculeV1 {
                    span: [
                        u32::try_from(molecule.atom_start).map_err(|_| memory_overflow())?,
                        u32::try_from(molecule.atom_count).map_err(|_| memory_overflow())?,
                        0,
                        0,
                    ],
                })
            })
            .collect::<Result<Vec<_>, MetalRuntimeError>>()?;
        let atom_buffer = buffer_with_slice(&self.device, &atoms);
        let molecule_buffer = buffer_with_slice(&self.device, &molecules);
        let output_buffer = buffer_with_slice(&self.device, &vec![[0.0_f32; 2]; molecules.len()]);
        let molecule_count = u32::try_from(molecules.len()).map_err(|_| memory_overflow())?;
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.pm6_h4_hh_pipeline);
            encoder.set_buffer(0, Some(&atom_buffer), 0);
            encoder.set_buffer(1, Some(&molecule_buffer), 0);
            encoder.set_bytes(
                2,
                size_of_val(&molecule_count) as u64,
                (&molecule_count as *const u32).cast(),
            );
            encoder.set_buffer(3, Some(&output_buffer), 0);
            let thread_width = self
                .pm6_h4_hh_pipeline
                .thread_execution_width()
                .min(u64::from(molecule_count))
                .max(1);
            encoder.dispatch_threads(
                MTLSize {
                    width: u64::from(molecule_count),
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
        Ok(MetalPm6H4HhDispatch {
            corrections_ev: read_buffer(&output_buffer, molecules.len(), "PM6 H4/HH correction")?,
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn evaluate_pm6_d3_profiled(
        &self,
        batch: MetalPm6CorrectionBatch<'_>,
        max_memory_bytes: u64,
    ) -> Result<MetalPm6D3Dispatch, MetalRuntimeError> {
        let tables = pm6_d3_metal_tables()?;
        let table_bytes =
            (tables.covalent_radii.len() + tables.pair_r0.len() + tables.references.len() * 4)
                .checked_mul(std::mem::size_of::<f32>())
                .and_then(|bytes| {
                    bytes.checked_add(tables.reference_offsets.len() * std::mem::size_of::<u32>())
                })
                .ok_or_else(memory_overflow)?;
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(
                u64::try_from(batch.atoms.len())
                    .map_err(|_| memory_overflow())?
                    .checked_mul(std::mem::size_of::<Pm6CorrectionAtomV1>() as u64)
                    .ok_or_else(memory_overflow)?,
            )
            .and_then(|bytes| {
                bytes.checked_add(u64::try_from(batch.molecules.len()).ok()?.checked_mul(
                    (std::mem::size_of::<Pm6CorrectionMoleculeV1>() + std::mem::size_of::<f32>())
                        as u64,
                )?)
            })
            .and_then(|bytes| bytes.checked_add(u64::try_from(table_bytes).ok()?))
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "PM6 D3 correction requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let atoms = batch
            .atoms
            .iter()
            .map(|atom| Pm6CorrectionAtomV1 {
                position_radius: [
                    atom.position_angstrom[0] as f32,
                    atom.position_angstrom[1] as f32,
                    atom.position_angstrom[2] as f32,
                    0.0,
                ],
                identity: [u32::from(atom.atomic_number), 0, 0, 0],
            })
            .collect::<Vec<_>>();
        let molecules = batch
            .molecules
            .iter()
            .map(|molecule| {
                Ok(Pm6CorrectionMoleculeV1 {
                    span: [
                        u32::try_from(molecule.atom_start).map_err(|_| memory_overflow())?,
                        u32::try_from(molecule.atom_count).map_err(|_| memory_overflow())?,
                        0,
                        0,
                    ],
                })
            })
            .collect::<Result<Vec<_>, MetalRuntimeError>>()?;
        let atom_buffer = buffer_with_slice(&self.device, &atoms);
        let molecule_buffer = buffer_with_slice(&self.device, &molecules);
        let output_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; molecules.len()]);
        let covalent_radii_buffer = buffer_with_slice(&self.device, &tables.covalent_radii);
        let pair_r0_buffer = buffer_with_slice(&self.device, &tables.pair_r0);
        let reference_offsets_buffer = buffer_with_slice(&self.device, &tables.reference_offsets);
        let references_buffer = buffer_with_slice(&self.device, &tables.references);
        let molecule_count = u32::try_from(molecules.len()).map_err(|_| memory_overflow())?;
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.pm6_d3_pipeline);
            encoder.set_buffer(0, Some(&atom_buffer), 0);
            encoder.set_buffer(1, Some(&molecule_buffer), 0);
            encoder.set_bytes(
                2,
                size_of_val(&molecule_count) as u64,
                (&molecule_count as *const u32).cast(),
            );
            encoder.set_buffer(3, Some(&covalent_radii_buffer), 0);
            encoder.set_buffer(4, Some(&pair_r0_buffer), 0);
            encoder.set_buffer(5, Some(&reference_offsets_buffer), 0);
            encoder.set_buffer(6, Some(&references_buffer), 0);
            encoder.set_buffer(7, Some(&output_buffer), 0);
            let thread_width = self
                .pm6_d3_pipeline
                .thread_execution_width()
                .min(u64::from(molecule_count))
                .max(1);
            encoder.dispatch_threads(
                MTLSize {
                    width: u64::from(molecule_count),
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
        Ok(MetalPm6D3Dispatch {
            dispersion_ev: read_buffer(&output_buffer, molecules.len(), "PM6 D3 correction")?,
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn evaluate_pm6_one_center_fock_profiled(
        &self,
        batch: MetalPm6OneCenterFockBatch<'_>,
        max_memory_bytes: u64,
    ) -> Result<MetalPm6OneCenterFockDispatch, MetalRuntimeError> {
        let block_count = batch.densities.len();
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(
                u64::try_from(block_count)
                    .map_err(|_| memory_overflow())?
                    .checked_mul((81 + 243 + 81) * std::mem::size_of::<f32>() as u64)
                    .ok_or_else(memory_overflow)?,
            )
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "PM6 one-center Fock requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let densities = batch
            .densities
            .iter()
            .flat_map(|block| block.iter().map(|value| *value as f32))
            .collect::<Vec<_>>();
        let w_integrals = batch
            .w_integrals
            .iter()
            .flat_map(|block| block.iter().map(|value| *value as f32))
            .collect::<Vec<_>>();
        let density_buffer = buffer_with_slice(&self.device, &densities);
        let w_buffer = buffer_with_slice(&self.device, &w_integrals);
        let output_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; block_count * 81]);
        let block_count_u32 = u32::try_from(block_count).map_err(|_| memory_overflow())?;
        let thread_count = u64::from(block_count_u32) * 45;
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.pm6_one_center_fock_pipeline);
            encoder.set_buffer(0, Some(&density_buffer), 0);
            encoder.set_buffer(1, Some(&w_buffer), 0);
            encoder.set_bytes(
                2,
                size_of_val(&block_count_u32) as u64,
                (&block_count_u32 as *const u32).cast(),
            );
            encoder.set_buffer(3, Some(&output_buffer), 0);
            let thread_width = self
                .pm6_one_center_fock_pipeline
                .thread_execution_width()
                .min(thread_count)
                .max(1);
            encoder.dispatch_threads(
                MTLSize {
                    width: thread_count,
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
        Ok(MetalPm6OneCenterFockDispatch {
            contributions_ev: read_buffer(&output_buffer, block_count * 81, "PM6 one-center Fock")?,
            gpu_time_seconds: gpu_time,
        })
    }

    pub(crate) fn prepare_rm1_pairs_profiled(
        &self,
        molecule: &SemiempiricalMolecule,
        max_memory_bytes: u64,
    ) -> Result<MetalRm1PairRotationDispatch, MetalRuntimeError> {
        let pair_count = molecule
            .atoms
            .len()
            .saturating_mul(molecule.atoms.len().saturating_sub(1))
            / 2;
        if pair_count == 0 {
            return Ok(MetalRm1PairRotationDispatch {
                repulsion_ev: Vec::new(),
                left_core_attraction_ev: Vec::new(),
                right_core_attraction_ev: Vec::new(),
                gpu_time_seconds: 0.0,
            });
        }
        let required_bytes = MEMORY_HEADROOM_BYTES
            .checked_add(
                u64::try_from(pair_count)
                    .map_err(|_| memory_overflow())?
                    .checked_mul(48 + 64 + 256 * 4 + 2 * 16 * 4)
                    .ok_or_else(memory_overflow)?,
            )
            .ok_or_else(memory_overflow)?;
        if required_bytes > max_memory_bytes {
            return resource_limit(format!(
                "RM1 pair rotation requires {required_bytes} accounted bytes; limit is {max_memory_bytes}"
            ));
        }
        let mut descriptors = Vec::with_capacity(pair_count);
        let mut pair_parameters = Vec::with_capacity(pair_count);
        for left_index in 0..molecule.atoms.len() {
            for right_index in (left_index + 1)..molecule.atoms.len() {
                let left_atom = &molecule.atoms[left_index];
                let right_atom = &molecule.atoms[right_index];
                let left = semiempirical_parameters(molecule.method, left_atom.atomic_number)
                    .ok_or_else(|| {
                        MetalRuntimeError::Dispatch(
                            "RM1 pair has an unsupported left element".into(),
                        )
                    })?;
                let right = semiempirical_parameters(molecule.method, right_atom.atomic_number)
                    .ok_or_else(|| {
                        MetalRuntimeError::Dispatch(
                            "RM1 pair has an unsupported right element".into(),
                        )
                    })?;
                let delta = [
                    right_atom.position_angstrom[0] - left_atom.position_angstrom[0],
                    right_atom.position_angstrom[1] - left_atom.position_angstrom[1],
                    right_atom.position_angstrom[2] - left_atom.position_angstrom[2],
                ];
                let left_multipole = rm1_multipole_parameters(left);
                let right_multipole = rm1_multipole_parameters(right);
                let model = match (left.orbital_count == 1, right.orbital_count == 1) {
                    (true, true) => 0,
                    (false, false) => 2,
                    _ => 1,
                };
                let heavy_is_left = left.orbital_count > 1;
                pair_parameters.push(Rm1PairParametersV1 {
                    left0: [
                        left_multipole.dipole_separation_bohr as f32,
                        left_multipole.quadrupole_separation_bohr as f32,
                        left_multipole.rho_monopole_bohr as f32,
                        left_multipole.rho_dipole_bohr as f32,
                    ],
                    left1: [left_multipole.rho_quadrupole_bohr as f32, 0.0, 0.0, 0.0],
                    right0: [
                        right_multipole.dipole_separation_bohr as f32,
                        right_multipole.quadrupole_separation_bohr as f32,
                        right_multipole.rho_monopole_bohr as f32,
                        right_multipole.rho_dipole_bohr as f32,
                    ],
                    right1: [right_multipole.rho_quadrupole_bohr as f32, 0.0, 0.0, 0.0],
                });
                descriptors.push(Rm1PairRotationV1 {
                    spans: [
                        u32::try_from(molecule.orbital_offsets[left_index])
                            .map_err(|_| memory_overflow())?,
                        u32::from(left.orbital_count),
                        u32::try_from(molecule.orbital_offsets[right_index])
                            .map_err(|_| memory_overflow())?,
                        u32::from(right.orbital_count),
                    ],
                    model: [
                        model,
                        u32::from(heavy_is_left),
                        u32::from(left.valence_electrons),
                        u32::from(right.valence_electrons),
                    ],
                    delta: [delta[0] as f32, delta[1] as f32, delta[2] as f32, 0.0],
                });
            }
        }
        let descriptor_buffer = buffer_with_slice(&self.device, &descriptors);
        let parameter_buffer = buffer_with_slice(&self.device, &pair_parameters);
        let repulsion_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; pair_count * 256]);
        let left_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; pair_count * 16]);
        let right_buffer = buffer_with_slice(&self.device, &vec![0.0_f32; pair_count * 16]);
        let pair_count_u32 = u32::try_from(pair_count).map_err(|_| memory_overflow())?;
        let gpu_time = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.rm1_pair_rotate_pipeline);
            encoder.set_buffer(0, Some(&descriptor_buffer), 0);
            encoder.set_buffer(1, Some(&parameter_buffer), 0);
            encoder.set_bytes(
                2,
                size_of_val(&pair_count_u32) as u64,
                (&pair_count_u32 as *const u32).cast(),
            );
            encoder.set_buffer(3, Some(&repulsion_buffer), 0);
            encoder.set_buffer(4, Some(&left_buffer), 0);
            encoder.set_buffer(5, Some(&right_buffer), 0);
            let thread_width = self
                .rm1_pair_rotate_pipeline
                .thread_execution_width()
                .min(pair_count as u64)
                .max(1);
            encoder.dispatch_threads(
                MTLSize {
                    width: pair_count as u64,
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
        Ok(MetalRm1PairRotationDispatch {
            repulsion_ev: read_buffer(&repulsion_buffer, pair_count * 256, "RM1 pair tensor")?,
            left_core_attraction_ev: read_buffer(
                &left_buffer,
                pair_count * 16,
                "RM1 left core attraction",
            )?,
            right_core_attraction_ev: read_buffer(
                &right_buffer,
                pair_count * 16,
                "RM1 right core attraction",
            )?,
            gpu_time_seconds: gpu_time,
        })
    }
}

fn pm6_d3_metal_tables() -> Result<&'static Pm6D3MetalTables, MetalRuntimeError> {
    static TABLES: OnceLock<Pm6D3MetalTables> = OnceLock::new();
    if let Some(tables) = TABLES.get() {
        return Ok(tables);
    }
    let r0_offset = PM6_D3_HEADER_BYTES + PM6_D3_ELEMENTS * 8;
    let offsets_offset = r0_offset + PM6_D3_PAIRS * 8;
    let references_offset = offsets_offset + (PM6_D3_PAIRS + 1) * 4;
    let expected_bytes = references_offset + PM6_D3_REFERENCES * 24;
    if PM6_D3_TABLE.len() != expected_bytes
        || &PM6_D3_TABLE[..8] != b"BD3V1\0\0\0"
        || read_d3_u32(8) as usize != PM6_D3_ELEMENTS
        || read_d3_u32(12) as usize != PM6_D3_PAIRS
        || read_d3_u32(16) as usize != PM6_D3_REFERENCES
        || read_d3_u32(20) as usize != PM6_D3_PAIRS + 1
    {
        return Err(MetalRuntimeError::Integrity(
            "embedded PM6 D3 table has an invalid layout".into(),
        ));
    }
    Ok(TABLES.get_or_init(|| Pm6D3MetalTables {
        covalent_radii: (0..PM6_D3_ELEMENTS)
            .map(|index| read_d3_f64(PM6_D3_HEADER_BYTES + index * 8) as f32)
            .collect(),
        pair_r0: (0..PM6_D3_PAIRS)
            .map(|index| read_d3_f64(r0_offset + index * 8) as f32)
            .collect(),
        reference_offsets: (0..=PM6_D3_PAIRS)
            .map(|index| read_d3_u32(offsets_offset + index * 4))
            .collect(),
        references: (0..PM6_D3_REFERENCES)
            .map(|index| {
                let offset = references_offset + index * 24;
                [
                    read_d3_f64(offset) as f32,
                    read_d3_f64(offset + 8) as f32,
                    read_d3_f64(offset + 16) as f32,
                    0.0,
                ]
            })
            .collect(),
    }))
}

fn read_d3_u32(offset: usize) -> u32 {
    u32::from_le_bytes(
        PM6_D3_TABLE[offset..offset + 4]
            .try_into()
            .expect("bounded PM6 D3 u32"),
    )
}

fn read_d3_f64(offset: usize) -> f64 {
    f64::from_le_bytes(
        PM6_D3_TABLE[offset..offset + 8]
            .try_into()
            .expect("bounded PM6 D3 f64"),
    )
}
