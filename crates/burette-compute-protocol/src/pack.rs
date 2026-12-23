mod common;
mod engine;
mod layout;
mod molecular;
mod records;
mod result;

pub use common::{
    EnginePackVersion, MolecularSnapshotVersion, MAX_JSON_SAFE_INTEGER, MAX_PACK_ARRAYS,
    MAX_PACK_BYTES, MAX_PACK_FILES, MAX_PACK_RECORDS,
};
pub use engine::{
    EnginePackManifest, EnginePackRef, CLUSTER_FINGERPRINT_ARRAY_NAME,
    CLUSTER_FINGERPRINT_SEMANTIC, CLUSTER_FINGERPRINT_WORDS, CONFORMER_ENGINE_ARRAY_NAMES,
};
pub use layout::{
    PackedArrayDescriptor, PackedByteOrder, PackedDType, PackedFileDescriptor, PackedLayout,
};
pub use molecular::{
    FrozenSourceIdentity, MolecularSnapshotManifest, MolecularSnapshotRef,
    MAX_MOLECULAR_SNAPSHOT_MANIFEST_BYTES, MOLECULE_CONTENT_HASHES_ARRAY_NAME,
    MOLECULE_CONTENT_HASHES_SEMANTIC, SOURCE_RECORD_IDS_ARRAY_NAME, SOURCE_RECORD_IDS_SEMANTIC,
};
pub use records::{
    encode_hex, MolecularSnapshotRecordV1, MolecularSnapshotRecordVersion,
    OrderedRecordMoleculeIdentityHasher, MOLECULAR_RECORDS_FILE_NAME, MOLECULAR_RECORDS_FILE_PATH,
    MOLECULAR_RECORDS_MEDIA_TYPE, ORDERED_RECORD_MOLECULE_IDENTITY_DOMAIN,
};
pub use result::{
    ResultPackManifest, ResultPackRef, ALIGNMENT_RESULT_ARRAY_NAMES, CONFORMER_RESULT_ARRAY_NAMES,
    CONFORMER_RESULT_V2_ARRAY_NAMES, SEMIEMPIRICAL_RESULT_ARRAY_NAMES,
};

#[cfg(test)]
mod tests;
