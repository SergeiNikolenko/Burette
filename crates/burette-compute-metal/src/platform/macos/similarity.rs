use std::mem::{size_of, size_of_val};

use burette_compute_core::{
    fit_umap_curve, ChemicalSpaceMethod, Fingerprint2048, GraphBuildOptions, SymmetricCsr,
    TanimotoCounts, TanimotoKnnOptions, TanimotoQueryOptions, TanimotoUmapGraph, UmapOptions,
};
use burette_compute_protocol::SimilarityCutoff;
use metal::{
    BufferRef, ComputeCommandEncoderRef, ComputePipelineStateRef, MTLResourceOptions, MTLSize,
};
use objc::rc::autoreleasepool;

use crate::platform::{MetalTanimotoKnnDispatch, MetalUmapDispatch};
use crate::MetalRuntimeError;

use super::support::{
    admit_knn_memory, admit_memory, admit_query_memory, admit_umap_memory, buffer_with_slice,
    completed_gpu_time, memory_overflow, prefix_offsets, read_buffer, resource_limit,
    MAX_TANIMOTO_KNN_BATCH_ROWS,
};
use super::MetalHost;

const MAX_TILE_RECORDS: usize = 1_024;
const MAX_QUERY_BATCH_RECORDS: usize = 262_144;
const MAX_TANIMOTO_NEIGHBORS: usize = 64;

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct TanimotoTileV1 {
    record_count: u64,
    row_start: u64,
    row_count: u64,
    column_start: u64,
    column_count: u64,
    cutoff_numerator: u64,
    pub(super) cutoff_denominator: u64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct TanimotoQueryBatchV1 {
    record_count: u64,
    row_start: u64,
    pub(super) row_count: u64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct TanimotoKnnBatchV1 {
    record_count: u64,
    row_start: u64,
    row_count: u64,
    pub(super) neighbor_count: u32,
    reserved: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct UmapEpochConfigV1 {
    vertex_count: u64,
    edge_count: u64,
    random_seed: u64,
    pub(super) component_count: u32,
    negative_sample_rate: u32,
    epoch: u32,
    epoch_count: u32,
    pub(super) alpha: f32,
    curve_a: f32,
    curve_b: f32,
    pub(super) method: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Default)]
pub(super) struct TanimotoQueryCountsV1 {
    intersection: u32,
    union: u32,
}

impl MetalHost {
    pub(crate) fn build_graph(
        &self,
        fingerprints: &[Fingerprint2048],
        cutoff: SimilarityCutoff,
        options: GraphBuildOptions,
    ) -> Result<SymmetricCsr, MetalRuntimeError> {
        self.build_graph_profiled(fingerprints, cutoff, options)
            .map(|(graph, _)| graph)
    }

    pub(crate) fn build_graph_profiled(
        &self,
        fingerprints: &[Fingerprint2048],
        cutoff: SimilarityCutoff,
        options: GraphBuildOptions,
    ) -> Result<(SymmetricCsr, f64), MetalRuntimeError> {
        let cutoff = cutoff
            .normalized()
            .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()))?;
        if fingerprints.is_empty() {
            return SymmetricCsr::try_new(vec![0], Vec::new())
                .map(|graph| (graph, 0.0))
                .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()));
        }
        let record_count = fingerprints.len();
        if record_count > u32::MAX as usize {
            return resource_limit("fingerprint count exceeds the Metal uint32 row limit");
        }
        admit_memory(record_count, 0, options.max_memory_bytes())?;
        let fingerprints_buffer = buffer_with_slice(&self.device, fingerprints);
        let degree_buffer = buffer_with_slice(&self.device, &vec![0_u64; record_count]);
        let mut gpu_time_seconds = self.dispatch_tiles(
            record_count,
            cutoff,
            options.tile_size().get(),
            &self.degree_pipeline,
            |encoder| {
                encoder.set_buffer(0, Some(&fingerprints_buffer), 0);
                encoder.set_buffer(2, Some(&degree_buffer), 0);
            },
        )?;
        let degrees = read_buffer::<u64>(&degree_buffer, record_count, "degree")?;
        let row_offsets = prefix_offsets(&degrees, record_count, options.max_undirected_edges())?;
        let directed_entries = row_offsets
            .last()
            .copied()
            .ok_or_else(|| MetalRuntimeError::Dispatch("Metal CSR row offsets are empty".into()))?;
        admit_memory(record_count, directed_entries, options.max_memory_bytes())?;
        if directed_entries == 0 {
            return SymmetricCsr::try_new(row_offsets, Vec::new())
                .map(|graph| (graph, gpu_time_seconds))
                .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()));
        }

        let entry_count = usize::try_from(directed_entries)
            .map_err(|_| MetalRuntimeError::ResourceLimit("CSR exceeds address space".into()))?;
        let offsets_buffer = buffer_with_slice(&self.device, &row_offsets);
        let cursor_buffer = buffer_with_slice(&self.device, &row_offsets[..record_count]);
        let column_buffer = buffer_with_slice(&self.device, &vec![0_u64; entry_count]);
        let status_buffer = buffer_with_slice(&self.device, &vec![0_u32; record_count]);
        gpu_time_seconds += self.dispatch_tiles(
            record_count,
            cutoff,
            options.tile_size().get(),
            &self.fill_pipeline,
            |encoder| {
                encoder.set_buffer(0, Some(&fingerprints_buffer), 0);
                encoder.set_buffer(2, Some(&offsets_buffer), 0);
                encoder.set_buffer(3, Some(&cursor_buffer), 0);
                encoder.set_buffer(4, Some(&column_buffer), 0);
                encoder.set_buffer(5, Some(&status_buffer), 0);
            },
        )?;
        let cursors = read_buffer::<u64>(&cursor_buffer, record_count, "cursor")?;
        let statuses = read_buffer::<u32>(&status_buffer, record_count, "status")?;
        if statuses.iter().any(|status| *status != 0) || cursors != row_offsets[1..] {
            return Err(MetalRuntimeError::Dispatch(
                "Metal CSR fill violated its counted row bounds".into(),
            ));
        }
        let columns = read_buffer::<u64>(&column_buffer, entry_count, "column")?;
        SymmetricCsr::try_new(row_offsets, columns)
            .map(|graph| (graph, gpu_time_seconds))
            .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()))
    }

    pub(crate) fn score_query(
        &self,
        query: &Fingerprint2048,
        fingerprints: &[Fingerprint2048],
        options: TanimotoQueryOptions,
    ) -> Result<Vec<TanimotoCounts>, MetalRuntimeError> {
        self.score_query_profiled(query, fingerprints, options)
            .map(|(counts, _)| counts)
    }

    pub(crate) fn score_query_profiled(
        &self,
        query: &Fingerprint2048,
        fingerprints: &[Fingerprint2048],
        options: TanimotoQueryOptions,
    ) -> Result<(Vec<TanimotoCounts>, f64), MetalRuntimeError> {
        if fingerprints.is_empty() {
            return Ok((Vec::new(), 0.0));
        }
        let record_count = fingerprints.len();
        if record_count > u32::MAX as usize {
            return resource_limit("fingerprint count exceeds the Metal uint32 row limit");
        }
        admit_query_memory(record_count, options.max_memory_bytes())?;
        let fingerprints_buffer = buffer_with_slice(&self.device, fingerprints);
        let output_buffer = buffer_with_slice(
            &self.device,
            &vec![TanimotoQueryCountsV1::default(); record_count],
        );
        let query_words = query.to_metal_words();
        let thread_width = self
            .query_pipeline
            .thread_execution_width()
            .min(self.query_pipeline.max_total_threads_per_threadgroup());
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal query pipeline advertises a zero thread width".into(),
            ));
        }

        let mut gpu_time_seconds = 0.0;
        for row_start in (0..record_count).step_by(MAX_QUERY_BATCH_RECORDS) {
            let row_count = MAX_QUERY_BATCH_RECORDS.min(record_count - row_start);
            let batch = TanimotoQueryBatchV1 {
                record_count: record_count as u64,
                row_start: row_start as u64,
                row_count: row_count as u64,
            };
            gpu_time_seconds += autoreleasepool(|| {
                let command = self.queue.new_command_buffer();
                let encoder = command.new_compute_command_encoder();
                encoder.set_compute_pipeline_state(&self.query_pipeline);
                encoder.set_buffer(0, Some(&fingerprints_buffer), 0);
                encoder.set_bytes(
                    1,
                    size_of_val(&query_words) as u64,
                    query_words.as_ptr().cast(),
                );
                encoder.set_buffer(2, Some(&output_buffer), 0);
                encoder.set_bytes(
                    3,
                    size_of_val(&batch) as u64,
                    (&batch as *const TanimotoQueryBatchV1).cast(),
                );
                encoder.dispatch_threads(
                    MTLSize {
                        width: row_count as u64,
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

        let raw_counts =
            read_buffer::<TanimotoQueryCountsV1>(&output_buffer, record_count, "query count")?;
        let mut counts = Vec::with_capacity(record_count);
        for value in raw_counts {
            if value.intersection > value.union || value.union > 2_048 {
                return Err(MetalRuntimeError::Dispatch(
                    "Metal query returned impossible Tanimoto counts".into(),
                ));
            }
            counts.push(TanimotoCounts {
                intersection: u64::from(value.intersection),
                union: u64::from(value.union),
            });
        }
        Ok((counts, gpu_time_seconds))
    }

    pub(crate) fn build_tanimoto_knn_profiled(
        &self,
        fingerprints: &[Fingerprint2048],
        options: TanimotoKnnOptions,
    ) -> Result<MetalTanimotoKnnDispatch, MetalRuntimeError> {
        let record_count = fingerprints.len();
        let neighbors_per_vertex = options
            .neighbor_count()
            .get()
            .min(record_count.saturating_sub(1));
        if neighbors_per_vertex == 0 {
            return Ok(MetalTanimotoKnnDispatch {
                source_indices: Vec::new(),
                similarities: Vec::new(),
                neighbors_per_vertex,
                gpu_time_seconds: 0.0,
            });
        }
        if neighbors_per_vertex > MAX_TANIMOTO_NEIGHBORS {
            return resource_limit("native Metal top-K supports at most 64 neighbors per vertex");
        }
        if record_count > u32::MAX as usize {
            return resource_limit("fingerprint count exceeds the Metal uint32 row limit");
        }
        admit_knn_memory(
            record_count,
            neighbors_per_vertex,
            options.max_memory_bytes(),
        )?;

        let fingerprints_buffer = buffer_with_slice(&self.device, fingerprints);
        let batch_capacity = record_count.min(MAX_TANIMOTO_KNN_BATCH_ROWS);
        let counts_count = batch_capacity
            .checked_mul(record_count)
            .ok_or_else(memory_overflow)?;
        let counts_bytes = counts_count
            .checked_mul(size_of::<TanimotoQueryCountsV1>())
            .ok_or_else(memory_overflow)?;
        let counts_buffer = self
            .device
            .new_buffer(counts_bytes as u64, MTLResourceOptions::StorageModePrivate);
        let output_capacity = batch_capacity
            .checked_mul(neighbors_per_vertex)
            .ok_or_else(memory_overflow)?;
        let output_indices = buffer_with_slice(&self.device, &vec![u32::MAX; output_capacity]);
        let output_similarities = buffer_with_slice(&self.device, &vec![f32::NAN; output_capacity]);
        let thread_width = self.counts_batch_pipeline.thread_execution_width().min(
            self.counts_batch_pipeline
                .max_total_threads_per_threadgroup(),
        );
        let top_k_thread_width = self.top_k_batch_pipeline.thread_execution_width().min(
            self.top_k_batch_pipeline
                .max_total_threads_per_threadgroup(),
        );
        if thread_width == 0 || top_k_thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal Tanimoto kNN pipeline advertises a zero thread width".into(),
            ));
        }

        let result_count = record_count
            .checked_mul(neighbors_per_vertex)
            .ok_or_else(memory_overflow)?;
        let mut source_indices = Vec::with_capacity(result_count);
        let mut similarities = Vec::with_capacity(result_count);
        let mut gpu_time_seconds = 0.0;
        for row_start in (0..record_count).step_by(batch_capacity) {
            let row_count = batch_capacity.min(record_count - row_start);
            let config = TanimotoKnnBatchV1 {
                record_count: record_count as u64,
                row_start: row_start as u64,
                row_count: row_count as u64,
                neighbor_count: neighbors_per_vertex as u32,
                reserved: 0,
            };
            gpu_time_seconds += autoreleasepool(|| {
                let command = self.queue.new_command_buffer();
                let encoder = command.new_compute_command_encoder();
                encoder.set_compute_pipeline_state(&self.counts_batch_pipeline);
                encoder.set_buffer(0, Some(&fingerprints_buffer), 0);
                encoder.set_buffer(1, Some(&counts_buffer), 0);
                encoder.set_bytes(
                    2,
                    size_of_val(&config) as u64,
                    (&config as *const TanimotoKnnBatchV1).cast(),
                );
                encoder.dispatch_threads(
                    MTLSize {
                        width: record_count as u64,
                        height: row_count as u64,
                        depth: 1,
                    },
                    MTLSize {
                        width: thread_width,
                        height: 1,
                        depth: 1,
                    },
                );
                encoder.end_encoding();
                let top_k_encoder = command.new_compute_command_encoder();
                top_k_encoder.set_compute_pipeline_state(&self.top_k_batch_pipeline);
                top_k_encoder.set_buffer(0, Some(&counts_buffer), 0);
                top_k_encoder.set_buffer(1, Some(&output_indices), 0);
                top_k_encoder.set_buffer(2, Some(&output_similarities), 0);
                top_k_encoder.set_bytes(
                    3,
                    size_of_val(&config) as u64,
                    (&config as *const TanimotoKnnBatchV1).cast(),
                );
                top_k_encoder.dispatch_threads(
                    MTLSize {
                        width: row_count as u64,
                        height: 1,
                        depth: 1,
                    },
                    MTLSize {
                        width: top_k_thread_width,
                        height: 1,
                        depth: 1,
                    },
                );
                top_k_encoder.end_encoding();
                command.commit();
                command.wait_until_completed();
                completed_gpu_time(command)
            })?;
            let selected_indices =
                read_buffer::<u32>(&output_indices, output_capacity, "Tanimoto top-K index")?;
            let selected_similarities = read_buffer::<f32>(
                &output_similarities,
                output_capacity,
                "Tanimoto top-K similarity",
            )?;
            let active_count = row_count * neighbors_per_vertex;
            let invalid =
                selected_indices[..active_count]
                    .iter()
                    .enumerate()
                    .find(|(offset, index)| {
                        let row_index = row_start + offset / neighbors_per_vertex;
                        **index as usize >= record_count
                            || **index as usize == row_index
                            || !selected_similarities[*offset].is_finite()
                            || !(0.0..=1.0).contains(&selected_similarities[*offset])
                    });
            if let Some((offset, index)) = invalid {
                let row_index = row_start + offset / neighbors_per_vertex;
                return Err(MetalRuntimeError::Dispatch(format!(
                    "Metal Tanimoto top-K returned invalid neighbors: row {row_index} rank {} \
                     selected index {index} (records {record_count}) with similarity {}",
                    offset % neighbors_per_vertex,
                    selected_similarities[offset],
                )));
            }
            source_indices.extend_from_slice(&selected_indices[..active_count]);
            similarities.extend_from_slice(&selected_similarities[..active_count]);
        }
        Ok(MetalTanimotoKnnDispatch {
            source_indices,
            similarities,
            neighbors_per_vertex,
            gpu_time_seconds,
        })
    }

    pub(crate) fn optimize_embedding_profiled(
        &self,
        graph: &TanimotoUmapGraph,
        options: UmapOptions,
        method: ChemicalSpaceMethod,
        max_memory_bytes: u64,
    ) -> Result<MetalUmapDispatch, MetalRuntimeError> {
        let vertex_count = graph.vertex_count();
        if vertex_count == 0 {
            return Ok(MetalUmapDispatch {
                positions: Vec::new(),
                gpu_time_seconds: 0.0,
            });
        }
        if vertex_count > u32::MAX as usize || graph.edge_count() > u32::MAX as usize {
            return resource_limit("UMAP graph exceeds the Metal UInt32 grid limit");
        }
        admit_umap_memory(vertex_count, graph.edge_count(), max_memory_bytes)?;
        let (curve_a, curve_b) = fit_umap_curve(options.spread(), options.min_dist())
            .map_err(|error| MetalRuntimeError::Dispatch(error.to_string()))?;
        let row_offsets = buffer_with_slice(&self.device, graph.row_offsets());
        let column_indices = buffer_with_slice(&self.device, graph.column_indices());
        let weights = buffer_with_slice(&self.device, graph.weights());
        let empty_positions = vec![[0.0_f32; 4]; vertex_count];
        let positions_a = buffer_with_slice(&self.device, &empty_positions);
        let positions_b = buffer_with_slice(&self.device, &empty_positions);
        let initialize_width = self.umap_initialize_pipeline.thread_execution_width().min(
            self.umap_initialize_pipeline
                .max_total_threads_per_threadgroup(),
        );
        let epoch_width = self
            .umap_epoch_pipeline
            .thread_execution_width()
            .min(self.umap_epoch_pipeline.max_total_threads_per_threadgroup());
        if initialize_width == 0 || epoch_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal UMAP pipeline advertises a zero thread width".into(),
            ));
        }

        let mut config = UmapEpochConfigV1 {
            vertex_count: vertex_count as u64,
            edge_count: graph.edge_count() as u64,
            random_seed: options.random_seed(),
            component_count: options.n_components(),
            negative_sample_rate: options.negative_sample_rate(),
            epoch: 0,
            epoch_count: options.n_epochs(),
            alpha: options.learning_rate(),
            curve_a,
            curve_b,
            method: method.metal_discriminant(),
        };
        let mut gpu_time_seconds = autoreleasepool(|| {
            let command = self.queue.new_command_buffer();
            let encoder = command.new_compute_command_encoder();
            encoder.set_compute_pipeline_state(&self.umap_initialize_pipeline);
            encoder.set_buffer(0, Some(&positions_a), 0);
            encoder.set_bytes(
                1,
                size_of_val(&config) as u64,
                (&config as *const UmapEpochConfigV1).cast(),
            );
            encoder.dispatch_threads(
                MTLSize {
                    width: vertex_count as u64,
                    height: 1,
                    depth: 1,
                },
                MTLSize {
                    width: initialize_width,
                    height: 1,
                    depth: 1,
                },
            );
            encoder.end_encoding();
            command.commit();
            command.wait_until_completed();
            completed_gpu_time(command)
        })?;

        for epoch in 0..options.n_epochs() {
            config.epoch = epoch;
            config.alpha =
                options.learning_rate() * (1.0 - epoch as f32 / options.n_epochs() as f32);
            let (input, output): (&BufferRef, &BufferRef) = if epoch.is_multiple_of(2) {
                (&positions_a, &positions_b)
            } else {
                (&positions_b, &positions_a)
            };
            gpu_time_seconds += autoreleasepool(|| {
                let command = self.queue.new_command_buffer();
                let encoder = command.new_compute_command_encoder();
                encoder.set_compute_pipeline_state(&self.umap_epoch_pipeline);
                encoder.set_buffer(0, Some(input), 0);
                encoder.set_buffer(1, Some(&row_offsets), 0);
                encoder.set_buffer(2, Some(&column_indices), 0);
                encoder.set_buffer(3, Some(&weights), 0);
                encoder.set_buffer(4, Some(output), 0);
                encoder.set_bytes(
                    5,
                    size_of_val(&config) as u64,
                    (&config as *const UmapEpochConfigV1).cast(),
                );
                encoder.dispatch_threads(
                    MTLSize {
                        width: vertex_count as u64,
                        height: 1,
                        depth: 1,
                    },
                    MTLSize {
                        width: epoch_width,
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
        let final_buffer = if options.n_epochs().is_multiple_of(2) {
            &positions_a
        } else {
            &positions_b
        };
        let positions = read_buffer::<[f32; 4]>(final_buffer, vertex_count, "UMAP position")?;
        if positions.iter().flatten().any(|value| !value.is_finite())
            || (options.n_components() == 2 && positions.iter().any(|position| position[2] != 0.0))
        {
            return Err(MetalRuntimeError::Dispatch(
                "Metal UMAP returned invalid positions".into(),
            ));
        }
        Ok(MetalUmapDispatch {
            positions,
            gpu_time_seconds,
        })
    }

    fn dispatch_tiles(
        &self,
        record_count: usize,
        cutoff: SimilarityCutoff,
        requested_tile: usize,
        pipeline: &ComputePipelineStateRef,
        bind: impl Fn(&ComputeCommandEncoderRef),
    ) -> Result<f64, MetalRuntimeError> {
        let tile_size = requested_tile.min(MAX_TILE_RECORDS);
        let thread_width = pipeline
            .thread_execution_width()
            .min(pipeline.max_total_threads_per_threadgroup());
        if thread_width == 0 {
            return Err(MetalRuntimeError::KernelUnavailable(
                "Metal pipeline advertises a zero thread width".into(),
            ));
        }
        let mut gpu_time_seconds = 0.0;
        for row_start in (0..record_count).step_by(tile_size) {
            let row_count = tile_size.min(record_count - row_start);
            for column_start in (0..record_count).step_by(tile_size) {
                let tile = TanimotoTileV1 {
                    record_count: record_count as u64,
                    row_start: row_start as u64,
                    row_count: row_count as u64,
                    column_start: column_start as u64,
                    column_count: tile_size.min(record_count - column_start) as u64,
                    cutoff_numerator: u64::from(cutoff.numerator),
                    cutoff_denominator: u64::from(cutoff.denominator),
                };
                gpu_time_seconds += autoreleasepool(|| {
                    let command = self.queue.new_command_buffer();
                    let encoder = command.new_compute_command_encoder();
                    encoder.set_compute_pipeline_state(pipeline);
                    bind(encoder);
                    encoder.set_bytes(
                        1,
                        size_of_val(&tile) as u64,
                        (&tile as *const TanimotoTileV1).cast(),
                    );
                    encoder.dispatch_threads(
                        MTLSize {
                            width: row_count as u64,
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
        }
        Ok(gpu_time_seconds)
    }
}
