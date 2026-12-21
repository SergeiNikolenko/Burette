use std::num::NonZeroUsize;

use burette_compute_core::{
    evaluate_distance_constraints, initialize_conformer_positions, optimize_distance_geometry,
    DistanceConstraint, DistanceGeometryOptimizationOptions, FINGERPRINT_WORDS,
};
use burette_compute_protocol::{ResourceLimits, MIN_COMPUTE_MEMORY_BYTES};
use metal::CompileOptions;

use std::mem::size_of_val;

use burette_compute_core::{
    Fingerprint2048, GraphBuildOptions, TanimotoCounts, TanimotoQueryOptions,
};
use burette_compute_protocol::SimilarityCutoff;
use metal::{Device, MTLSize};

use super::conformer::{
    ConformerDistanceBatchV1, ConformerInitializeBatchV1, ConformerOptimizeConfigV1,
};
use super::similarity::{
    TanimotoKnnBatchV1, TanimotoQueryBatchV1, TanimotoQueryCountsV1, TanimotoTileV1,
    UmapEpochConfigV1,
};
use super::support::{
    admit_knn_memory, admit_memory, admit_query_memory, admit_umap_memory, buffer_with_slice,
    completed_gpu_time, pipeline, read_buffer, MEMORY_HEADROOM_BYTES,
};
use super::MetalHost;

#[test]
fn tile_abi_matches_the_checked_in_kernel_contract() {
    assert_eq!(std::mem::size_of::<TanimotoTileV1>(), 56);
    assert_eq!(std::mem::align_of::<TanimotoTileV1>(), 8);
    assert_eq!(std::mem::offset_of!(TanimotoTileV1, cutoff_denominator), 48);
    assert_eq!(std::mem::size_of::<TanimotoQueryBatchV1>(), 24);
    assert_eq!(std::mem::align_of::<TanimotoQueryBatchV1>(), 8);
    assert_eq!(std::mem::offset_of!(TanimotoQueryBatchV1, row_count), 16);
    assert_eq!(std::mem::size_of::<TanimotoQueryCountsV1>(), 8);
    assert_eq!(std::mem::align_of::<TanimotoQueryCountsV1>(), 8);
    assert_eq!(std::mem::size_of::<TanimotoKnnBatchV1>(), 32);
    assert_eq!(std::mem::align_of::<TanimotoKnnBatchV1>(), 8);
    assert_eq!(std::mem::offset_of!(TanimotoKnnBatchV1, neighbor_count), 24);
    assert_eq!(std::mem::size_of::<UmapEpochConfigV1>(), 56);
    assert_eq!(std::mem::align_of::<UmapEpochConfigV1>(), 8);
    assert_eq!(std::mem::offset_of!(UmapEpochConfigV1, component_count), 24);
    assert_eq!(std::mem::offset_of!(UmapEpochConfigV1, alpha), 40);
    assert_eq!(std::mem::offset_of!(UmapEpochConfigV1, method), 52);
    assert_eq!(std::mem::size_of::<ConformerInitializeBatchV1>(), 16);
    assert_eq!(std::mem::align_of::<ConformerInitializeBatchV1>(), 8);
    assert_eq!(
        std::mem::offset_of!(ConformerInitializeBatchV1, output_atom_offset),
        8
    );
    assert_eq!(std::mem::size_of::<ConformerDistanceBatchV1>(), 16);
    assert_eq!(std::mem::align_of::<ConformerDistanceBatchV1>(), 4);
    assert_eq!(
        std::mem::offset_of!(ConformerDistanceBatchV1, constraint_count),
        8
    );
    assert_eq!(std::mem::size_of::<ConformerOptimizeConfigV1>(), 48);
    assert_eq!(std::mem::align_of::<ConformerOptimizeConfigV1>(), 4);
    assert_eq!(
        std::mem::offset_of!(ConformerOptimizeConfigV1, gradient_tolerance),
        32
    );
    assert_eq!(
        std::mem::offset_of!(ConformerOptimizeConfigV1, max_step_factor),
        44
    );
}

#[test]
fn memory_admission_counts_directed_output_twice() {
    let base = MEMORY_HEADROOM_BYTES + (256 * 2 + 16 + 16 + 16 + 8) + 16;
    assert!(admit_memory(1, 2, base + 32).is_ok());
    assert!(admit_memory(1, 2, base + 31).is_err());
}

#[test]
fn query_memory_admission_counts_all_resident_views() {
    let base = MEMORY_HEADROOM_BYTES + 256 + 24;
    let bytes_per_record = 256 * 2 + 8 * 2 + 16;
    assert!(admit_query_memory(1, base + bytes_per_record).is_ok());
    assert!(admit_query_memory(1, base + bytes_per_record - 1).is_err());
}

#[test]
fn knn_memory_admission_counts_results_and_device_score_row() {
    let required = MEMORY_HEADROOM_BYTES + 256 * 2 + 3 * 8 + 8 + 3 * 8 + 32;
    assert!(admit_knn_memory(1, 3, required).is_ok());
    assert!(admit_knn_memory(1, 3, required - 1).is_err());
}

#[test]
fn umap_memory_admission_counts_cpu_and_gpu_graph_views() {
    let required = MEMORY_HEADROOM_BYTES + 2 * 16 + 2 * 16 + 48;
    assert!(admit_umap_memory(1, 2, required).is_ok());
    assert!(admit_umap_memory(1, 2, required - 1).is_err());
}

#[test]
#[ignore = "manual real-GPU smoke; production loads only a verified precompiled metallib"]
fn dispatches_the_known_answer_graph_on_the_real_gpu() {
    let device = Device::system_default().expect("Metal device");
    let compile_options = CompileOptions::new();
    let source = [
        include_str!("../../../../../compute/metal/tanimoto.v2.metal"),
        include_str!("../../../../../compute/metal/conformer-initialize.v1.metal"),
        include_str!("../../../../../compute/metal/conformer-distance.v1.metal"),
        include_str!("../../../../../compute/metal/conformer-optimize.v1.metal"),
    ]
    .join("\n");
    let library = device
        .new_library_with_source(&source, &compile_options)
        .expect("test-only Metal compilation");
    let host = MetalHost::from_library(device, &library).expect("test Metal host");
    let mut left = [0_u64; FINGERPRINT_WORDS];
    left[0] = 0b11;
    let mut right = [0_u64; FINGERPRINT_WORDS];
    right[0] = 0b01;
    let fingerprints = [
        Fingerprint2048::from_words(left),
        Fingerprint2048::from_words(right),
        Fingerprint2048::ZERO,
    ];
    let limits = ResourceLimits {
        max_edges: 3,
        max_memory_bytes: MIN_COMPUTE_MEMORY_BYTES,
        max_dispatch_ms: 2_000,
    };
    let graph_options = GraphBuildOptions::from_resource_limits(
        NonZeroUsize::new(2).expect("nonzero tile"),
        &limits,
    )
    .expect("graph options");
    let graph = host
        .build_graph(
            &fingerprints,
            SimilarityCutoff {
                numerator: 1,
                denominator: 2,
            },
            graph_options,
        )
        .expect("real Metal graph");
    assert_eq!(graph.row_offsets(), &[0, 1, 2, 2]);
    assert_eq!(graph.column_indices(), &[1, 0]);
    let query_options = TanimotoQueryOptions::from_resource_limits(&limits).expect("query options");
    let counts = host
        .score_query(&fingerprints[0], &fingerprints, query_options)
        .expect("real Metal query");
    assert_eq!(
        counts,
        vec![
            TanimotoCounts {
                intersection: 2,
                union: 2,
            },
            TanimotoCounts {
                intersection: 1,
                union: 2,
            },
            TanimotoCounts {
                intersection: 0,
                union: 2,
            },
        ]
    );
}

#[test]
#[ignore = "manual source-compiled real-GPU parity smoke"]
fn dispatches_conformer_initialization_on_the_real_gpu() {
    let device = Device::system_default().expect("Metal device");
    assert!(device.has_unified_memory(), "Apple unified memory required");
    let library = device
        .new_library_with_source(
            include_str!("../../../../../compute/metal/conformer-initialize.v1.metal"),
            &CompileOptions::new(),
        )
        .expect("compile conformer initializer");
    let pipeline = pipeline(&device, &library, "burette_conformer_initialize_v1")
        .expect("conformer initializer pipeline");
    let seeds = [[1_u32, 2, 3, 4], [5_u32, 6, 7, 8]];
    let atom_count = 3_u32;
    let batch = ConformerInitializeBatchV1 {
        atom_count,
        conformer_count: seeds.len() as u32,
        output_atom_offset: 0,
    };
    let seed_buffer = buffer_with_slice(&device, &seeds);
    let output_buffer = buffer_with_slice(&device, &[[0.0_f32; 4]; 6]);
    let queue = device.new_command_queue();
    let command = queue.new_command_buffer();
    let encoder = command.new_compute_command_encoder();
    encoder.set_compute_pipeline_state(&pipeline);
    encoder.set_buffer(0, Some(&seed_buffer), 0);
    encoder.set_bytes(
        1,
        size_of_val(&batch) as u64,
        (&batch as *const ConformerInitializeBatchV1).cast(),
    );
    encoder.set_buffer(2, Some(&output_buffer), 0);
    encoder.dispatch_threads(
        MTLSize {
            width: 6,
            height: 1,
            depth: 1,
        },
        MTLSize {
            width: pipeline.thread_execution_width(),
            height: 1,
            depth: 1,
        },
    );
    encoder.end_encoding();
    command.commit();
    command.wait_until_completed();
    completed_gpu_time(command).expect("real GPU completion evidence");

    let observed = read_buffer::<[f32; 4]>(&output_buffer, 6, "conformer position")
        .expect("read conformer positions");
    let expected = seeds
        .into_iter()
        .flat_map(|seed| initialize_conformer_positions(seed, atom_count))
        .collect::<Vec<_>>();
    assert_eq!(observed, expected);
}

#[test]
#[ignore = "manual source-compiled real-GPU distance parity smoke"]
fn dispatches_distance_objective_on_the_real_gpu() {
    let device = Device::system_default().expect("Metal device");
    assert!(device.has_unified_memory(), "Apple unified memory required");
    let source = [
        include_str!("../../../../../compute/metal/tanimoto.v2.metal"),
        include_str!("../../../../../compute/metal/conformer-initialize.v1.metal"),
        include_str!("../../../../../compute/metal/conformer-distance.v1.metal"),
        include_str!("../../../../../compute/metal/conformer-optimize.v1.metal"),
    ]
    .join("\n");
    let library = device
        .new_library_with_source(&source, &CompileOptions::new())
        .expect("compile native compute kernels");
    let host = MetalHost::from_library(device, &library).expect("load Metal pipelines");
    let positions = [[0.0; 4], [2.0, 0.5, 0.0, 0.0]];
    let constraints = [DistanceConstraint {
        left_atom: 0,
        right_atom: 1,
        lower_squared: 1.0,
        upper_squared: 4.0,
        weight: 0.75,
    }];
    let expected =
        evaluate_distance_constraints(&positions, &constraints).expect("CPU distance oracle");
    let observed = host
        .evaluate_distance_constraints_profiled(
            &positions,
            2,
            &constraints,
            MIN_COMPUTE_MEMORY_BYTES,
        )
        .expect("real Metal distance objective");

    let close = |left: &[f32], right: &[f32]| {
        left.len() == right.len()
            && left
                .iter()
                .zip(right)
                .all(|(left, right)| (left - right).abs() <= 1.0e-6)
    };
    assert!(close(&observed.atom_energies, &expected.atom_energies));
    assert!(close(
        observed.gradients.as_flattened(),
        expected.gradients.as_flattened(),
    ));
    assert!(observed.gpu_time_seconds >= 0.0);
}

#[test]
#[ignore = "manual source-compiled real-GPU L-BFGS parity smoke"]
fn optimizes_distance_geometry_on_the_real_gpu() {
    let device = Device::system_default().expect("Metal device");
    assert!(device.has_unified_memory(), "Apple unified memory required");
    let source = [
        include_str!("../../../../../compute/metal/tanimoto.v2.metal"),
        include_str!("../../../../../compute/metal/conformer-initialize.v1.metal"),
        include_str!("../../../../../compute/metal/conformer-distance.v1.metal"),
        include_str!("../../../../../compute/metal/conformer-optimize.v1.metal"),
    ]
    .join("\n");
    let library = device
        .new_library_with_source(&source, &CompileOptions::new())
        .expect("compile native compute kernels");
    let host = MetalHost::from_library(device, &library).expect("load Metal pipelines");
    let positions = [
        [0.0; 4],
        [4.0, 1.0, 0.5, 0.0],
        [0.0; 4],
        [3.0, -1.0, 0.25, 0.0],
    ];
    let constraints = [DistanceConstraint {
        left_atom: 0,
        right_atom: 1,
        lower_squared: 1.0,
        upper_squared: 2.0,
        weight: 1.0,
    }];
    let options = DistanceGeometryOptimizationOptions::default();
    let expected = positions
        .as_chunks::<2>()
        .0
        .iter()
        .map(|conformer| {
            optimize_distance_geometry(conformer, &constraints, options).expect("CPU L-BFGS oracle")
        })
        .collect::<Vec<_>>();
    let observed = host
        .optimize_distance_geometry_profiled(
            &positions,
            2,
            &constraints,
            options,
            MIN_COMPUTE_MEMORY_BYTES,
        )
        .expect("real Metal L-BFGS");

    assert_eq!(observed.statuses, vec![0, 0]);
    for (index, expected) in expected.iter().enumerate() {
        assert!((observed.energies[index] - expected.energy).abs() <= 1.0e-5);
        assert!(observed.scaled_gradient_maxima[index] <= 1.0e-4);
        let start = index * 2;
        for (actual, expected) in observed.positions[start..start + 2]
            .iter()
            .flatten()
            .zip(expected.positions.iter().flatten())
        {
            assert!((actual - expected).abs() <= 1.0e-4);
        }
    }
    assert!(observed.gpu_time_seconds >= 0.0);
}
