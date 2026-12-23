mod artifact;
mod capability;
mod error;
mod event;
mod job;
mod pack;
mod snapshot;
mod validation;
mod wire;
mod workflow;

pub use artifact::{
    ArtifactFile, ArtifactManifest, ArtifactManifestSchemaVersion, ResultPackVersion,
    StageProvenance,
};
pub use capability::{
    CapabilityEntry, CapabilityExpectation, CapabilityLimits, CapabilityMaturity, CapabilityReason,
    CapabilityReasonCode, CapabilityReportSchemaVersion, ComputeAvailability,
    ComputeCapabilityReport, GpuDeviceIdentity, PlatformIdentity, ProtocolRange, RuntimeIdentity,
};
pub use error::{ComputeErrorCode, ComputeFailure, ProtocolError};
pub use event::{ComputeJobEventSchemaVersion, JobRevisionEvent};
pub use job::{
    Backend, EngineIdentity, ExecutionPartition, ExecutionPlan, ExecutionPlanVersion,
    FallbackDecision, FallbackReasonCode, JobState, OwnerSurface, PlannedStage, Precision,
    StageKind, ALIGNMENT_STAGE_IDS, CLUSTER_STAGE_IDS, CONFORMER_STAGE_IDS,
    SEMIEMPIRICAL_STAGE_IDS,
};
pub use pack::{
    encode_hex, EnginePackManifest, EnginePackRef, EnginePackVersion, FrozenSourceIdentity,
    MolecularSnapshotManifest, MolecularSnapshotRecordV1, MolecularSnapshotRecordVersion,
    MolecularSnapshotRef, MolecularSnapshotVersion, OrderedRecordMoleculeIdentityHasher,
    PackedArrayDescriptor, PackedByteOrder, PackedDType, PackedFileDescriptor, PackedLayout,
    ResultPackManifest, ResultPackRef, ALIGNMENT_RESULT_ARRAY_NAMES,
    CLUSTER_FINGERPRINT_ARRAY_NAME, CLUSTER_FINGERPRINT_SEMANTIC, CLUSTER_FINGERPRINT_WORDS,
    CONFORMER_ENGINE_ARRAY_NAMES, CONFORMER_RESULT_ARRAY_NAMES, CONFORMER_RESULT_V2_ARRAY_NAMES,
    MAX_JSON_SAFE_INTEGER, MAX_MOLECULAR_SNAPSHOT_MANIFEST_BYTES, MAX_PACK_ARRAYS, MAX_PACK_BYTES,
    MAX_PACK_FILES, MAX_PACK_RECORDS, MOLECULAR_RECORDS_FILE_NAME, MOLECULAR_RECORDS_FILE_PATH,
    MOLECULAR_RECORDS_MEDIA_TYPE, MOLECULE_CONTENT_HASHES_ARRAY_NAME,
    MOLECULE_CONTENT_HASHES_SEMANTIC, ORDERED_RECORD_MOLECULE_IDENTITY_DOMAIN,
    SEMIEMPIRICAL_RESULT_ARRAY_NAMES, SOURCE_RECORD_IDS_ARRAY_NAME, SOURCE_RECORD_IDS_SEMANTIC,
};
pub use snapshot::{
    AttemptSnapshot, AttemptState, ComputeJobSnapshotSchemaVersion, JobOutcomeSummary, JobProgress,
    JobSnapshot, StageSnapshot, StageState,
};
pub use wire::control::{
    ControlCommand, ControlErrorCode, ControlRequest, ControlResponse, ControlResult,
    JobCapabilityToken, SessionToken, WorkerCommand, WorkerControlRequest, WorkerControlResponse,
    WorkerExchange, WorkerOperation, WorkerResult,
};
pub use wire::{
    decode_frame, encode_frame, read_frame, write_frame, WireMessage, MAX_CONTROL_FRAME_BYTES,
};
pub use workflow::{
    AlignmentModeV1, AlignmentV1Parameters, AlignmentV1SubmitRequest, AllGridScope, AnalysisFilter,
    AnalysisResourceLimits, BackendPolicy, ClusterV1Parameters, ClusterV1SubmitRequest,
    ColumnFilter, ColumnFilterKind, ComputeJobSchemaVersion, ComputeSubmitRequest,
    ConformerInitialization, ConformerResourceLimits, ConformerV1Parameters,
    ConformerV1SubmitRequest, ConformerVariant, DescriptorFilter, ExecutionPolicy,
    FilteredGridScope, FingerprintAlgorithm, FingerprintInputOrder, FingerprintSettings, GridScope,
    GridSourceReference, GridTextQuery, MmffVariant, RdkitBaselineVersion, RepresentativePolicy,
    ResourceLimits, SchedulingPolicy, SelectedGridScope, SemiempiricalMethodV1,
    SemiempiricalV1Parameters, SemiempiricalV1SubmitRequest, SimilarityCutoff, SimilaritySettings,
    WorkflowTemplateId, MAX_COMPUTE_MEMORY_BYTES, MAX_CONFORMERS_PER_BATCH,
    MAX_CONFORMERS_PER_MOLECULE, MAX_CONFORMER_ATTEMPTS, MAX_UNDIRECTED_SIMILARITY_EDGES,
    MIN_COMPUTE_MEMORY_BYTES,
};

pub const COMPUTE_JOB_SCHEMA_V1: &str = "burette.compute-job.v1";
pub const COMPUTE_JOB_SNAPSHOT_SCHEMA_V1: &str = "burette.compute-job-snapshot.v1";
pub const ARTIFACT_MANIFEST_SCHEMA_V1: &str = "burette.compute-artifact-manifest.v1";
pub const CAPABILITY_REPORT_SCHEMA_V1: &str = "burette.compute-capability-report.v1";
pub const PROTOCOL_VERSION: u32 = 1;
