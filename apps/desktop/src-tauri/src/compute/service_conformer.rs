use burette_compute_core::{DistanceConstraint, DistanceGeometryOptimizationOptions};
use burette_compute_metal::MetalDistanceEmbedding;
use burette_compute_protocol::MAX_PACK_BYTES;

use super::binary_codec::{
    checked_u32_count, dg_status, dg_status_tag, push_dg_options, push_f32, push_u32, push_u64,
    Cursor,
};

const DG_INPUT_MAGIC: &[u8; 4] = b"BDG1";
const DG_OUTPUT_MAGIC: &[u8; 4] = b"BDO1";
const DG_HEADER_BYTES: u64 = 56;
const SEED_BYTES: u64 = 16;
const CONSTRAINT_BYTES: u64 = 20;
const POSITION_BYTES: u64 = 16;
const RESULT_BYTES: u64 = 16;

pub(super) struct OwnedDistanceInput {
    pub seeds: Vec<[u32; 4]>,
    pub atom_count: u32,
    pub constraints: Vec<DistanceConstraint>,
    pub options: DistanceGeometryOptimizationOptions,
    pub max_memory_bytes: u64,
}

pub(super) fn encode_distance_input(
    seeds: &[[u32; 4]],
    atom_count: u32,
    constraints: &[DistanceConstraint],
    options: DistanceGeometryOptimizationOptions,
    max_memory_bytes: u64,
) -> Result<Vec<u8>, String> {
    options.validate().map_err(|error| error.to_string())?;
    if seeds.is_empty() || atom_count == 0 {
        return Err("distance embedding requires seeds and atoms".into());
    }
    let seed_count = checked_u32_count(seeds.len(), "distance seeds")?;
    let constraint_count = checked_u32_count(constraints.len(), "distance constraints")?;
    let total = distance_input_bytes(seeds.len(), constraints.len())?;
    let mut output = Vec::with_capacity(total as usize);
    output.extend_from_slice(DG_INPUT_MAGIC);
    push_u32(&mut output, atom_count);
    push_u32(&mut output, seed_count);
    push_u32(&mut output, constraint_count);
    push_u32(&mut output, 0);
    push_dg_options(&mut output, options);
    push_u64(&mut output, max_memory_bytes);
    for seed in seeds {
        for word in seed {
            push_u32(&mut output, *word);
        }
    }
    for constraint in constraints {
        push_u32(&mut output, constraint.left_atom);
        push_u32(&mut output, constraint.right_atom);
        push_f32(&mut output, constraint.lower_squared);
        push_f32(&mut output, constraint.upper_squared);
        push_f32(&mut output, constraint.weight);
    }
    Ok(output)
}

pub(super) fn decode_distance_input(input: &[u8]) -> Result<OwnedDistanceInput, String> {
    let mut cursor = Cursor::new(input, "distance");
    cursor.check_magic(DG_INPUT_MAGIC)?;
    let atom_count = cursor.read_u32()?;
    let seed_count = cursor.read_u32()? as usize;
    let constraint_count = cursor.read_u32()? as usize;
    if cursor.read_u32()? != 0 || atom_count == 0 || seed_count == 0 {
        return Err("distance input header is invalid".into());
    }
    let options = cursor.read_dg_options()?;
    let max_memory_bytes = cursor.read_u64()?;
    if input.len() as u64 != distance_input_bytes(seed_count, constraint_count)? {
        return Err("distance input byte length is inconsistent".into());
    }
    let mut seeds = Vec::with_capacity(seed_count);
    for _ in 0..seed_count {
        seeds.push(cursor.read_u32_array()?);
    }
    let mut constraints = Vec::with_capacity(constraint_count);
    for _ in 0..constraint_count {
        let constraint = DistanceConstraint {
            left_atom: cursor.read_u32()?,
            right_atom: cursor.read_u32()?,
            lower_squared: cursor.read_finite_f32()?,
            upper_squared: cursor.read_finite_f32()?,
            weight: cursor.read_finite_f32()?,
        };
        if constraint.left_atom >= atom_count
            || constraint.right_atom >= atom_count
            || constraint.left_atom >= constraint.right_atom
            || constraint.lower_squared < 0.0
            || constraint.upper_squared < constraint.lower_squared
            || constraint.weight <= 0.0
        {
            return Err("distance constraint is outside the supported domain".into());
        }
        constraints.push(constraint);
    }
    Ok(OwnedDistanceInput {
        seeds,
        atom_count,
        constraints,
        options,
        max_memory_bytes,
    })
}

pub(super) fn distance_output_bound(
    atom_count: usize,
    conformer_count: usize,
) -> Result<u64, String> {
    let positions = atom_count
        .checked_mul(conformer_count)
        .ok_or("distance output position count overflow")?;
    DG_OUTPUT_HEADER_BYTES
        .checked_add(
            (positions as u64)
                .checked_mul(POSITION_BYTES)
                .ok_or("distance output position bytes overflow")?,
        )
        .and_then(|value| value.checked_add((conformer_count as u64).checked_mul(RESULT_BYTES)?))
        .filter(|value| *value <= MAX_PACK_BYTES)
        .ok_or_else(|| "distance output exceeds the compute exchange bound".into())
}

const DG_OUTPUT_HEADER_BYTES: u64 = 16;

pub(super) fn encode_distance_output(
    result: &MetalDistanceEmbedding,
    atom_count: u32,
) -> Result<Vec<u8>, String> {
    let conformer_count = result.energies.len();
    let expected_positions = conformer_count
        .checked_mul(atom_count as usize)
        .ok_or("distance output count overflow")?;
    if result.positions.len() != expected_positions
        || result.scaled_gradient_maxima.len() != conformer_count
        || result.iterations.len() != conformer_count
        || result.statuses.len() != conformer_count
    {
        return Err("distance output arrays are inconsistent".into());
    }
    let mut output =
        Vec::with_capacity(distance_output_bound(atom_count as usize, conformer_count)? as usize);
    output.extend_from_slice(DG_OUTPUT_MAGIC);
    push_u32(&mut output, atom_count);
    push_u32(&mut output, conformer_count as u32);
    push_u32(&mut output, 0);
    for position in &result.positions {
        for value in position {
            push_f32(&mut output, *value);
        }
    }
    for index in 0..conformer_count {
        push_f32(&mut output, result.energies[index]);
        push_f32(&mut output, result.scaled_gradient_maxima[index]);
        push_u32(&mut output, result.iterations[index]);
        push_u32(&mut output, dg_status_tag(result.statuses[index]));
    }
    Ok(output)
}

pub(super) fn decode_distance_output(
    output: &[u8],
    gpu_time_ms: u64,
) -> Result<MetalDistanceEmbedding, String> {
    let mut cursor = Cursor::new(output, "distance");
    cursor.check_magic(DG_OUTPUT_MAGIC)?;
    let atom_count = cursor.read_u32()? as usize;
    let conformer_count = cursor.read_u32()? as usize;
    if cursor.read_u32()? != 0 || atom_count == 0 || conformer_count == 0 {
        return Err("distance output header is invalid".into());
    }
    if output.len() as u64 != distance_output_bound(atom_count, conformer_count)? {
        return Err("distance output byte length is inconsistent".into());
    }
    let position_count = atom_count
        .checked_mul(conformer_count)
        .ok_or("distance output position count overflow")?;
    let mut positions = Vec::with_capacity(position_count);
    for _ in 0..position_count {
        positions.push(cursor.read_position()?);
    }
    let mut energies = Vec::with_capacity(conformer_count);
    let mut scaled_gradient_maxima = Vec::with_capacity(conformer_count);
    let mut iterations = Vec::with_capacity(conformer_count);
    let mut statuses = Vec::with_capacity(conformer_count);
    for _ in 0..conformer_count {
        energies.push(cursor.read_finite_f32()?);
        scaled_gradient_maxima.push(cursor.read_finite_f32()?);
        iterations.push(cursor.read_u32()?);
        statuses.push(dg_status(cursor.read_u32()?, "distance optimization")?);
    }
    Ok(MetalDistanceEmbedding {
        positions,
        energies,
        scaled_gradient_maxima,
        iterations,
        statuses,
        gpu_time_ms,
    })
}

fn distance_input_bytes(seeds: usize, constraints: usize) -> Result<u64, String> {
    DG_HEADER_BYTES
        .checked_add(
            (seeds as u64)
                .checked_mul(SEED_BYTES)
                .ok_or("distance seed byte length overflow")?,
        )
        .and_then(|value| value.checked_add((constraints as u64).checked_mul(CONSTRAINT_BYTES)?))
        .filter(|value| *value <= MAX_PACK_BYTES)
        .ok_or_else(|| "distance input exceeds the compute exchange bound".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use burette_compute_core::DistanceGeometryOptimizationStatus;

    #[test]
    fn distance_exchange_round_trips() {
        let seeds = [[1, 2, 3, 4], [5, 6, 7, 8]];
        let constraints = [DistanceConstraint {
            left_atom: 0,
            right_atom: 1,
            lower_squared: 1.0,
            upper_squared: 2.0,
            weight: 1.5,
        }];
        let options = DistanceGeometryOptimizationOptions::default();
        let input = encode_distance_input(&seeds, 2, &constraints, options, 64 * 1024 * 1024)
            .expect("encode distance input");
        let decoded = decode_distance_input(&input).expect("decode distance input");
        assert_eq!(decoded.seeds, seeds);
        assert_eq!(decoded.constraints, constraints);
        assert_eq!(decoded.options, options);

        let expected = MetalDistanceEmbedding {
            positions: vec![[0.0; 4]; 4],
            energies: vec![0.0, 0.1],
            scaled_gradient_maxima: vec![0.0, 0.01],
            iterations: vec![0, 4],
            statuses: vec![
                DistanceGeometryOptimizationStatus::ConvergedGradient,
                DistanceGeometryOptimizationStatus::ConvergedStep,
            ],
            gpu_time_ms: 9,
        };
        let output = encode_distance_output(&expected, 2).expect("encode output");
        assert_eq!(
            decode_distance_output(&output, 9).expect("decode output"),
            expected
        );
    }

    #[test]
    fn distance_exchange_rejects_truncated_and_non_finite_payloads() {
        let seeds = [[1, 2, 3, 4]];
        let constraints = [DistanceConstraint {
            left_atom: 0,
            right_atom: 1,
            lower_squared: 1.0,
            upper_squared: 2.0,
            weight: 1.0,
        }];
        let mut input = encode_distance_input(
            &seeds,
            2,
            &constraints,
            DistanceGeometryOptimizationOptions::default(),
            1024,
        )
        .expect("encode distance input");
        input.pop();
        assert!(decode_distance_input(&input).is_err());

        let mut output = Vec::new();
        output.extend_from_slice(DG_OUTPUT_MAGIC);
        push_u32(&mut output, 1);
        push_u32(&mut output, 1);
        push_u32(&mut output, 0);
        push_f32(&mut output, f32::NAN);
        output.extend_from_slice(&[0; 12 + RESULT_BYTES as usize]);
        assert!(decode_distance_output(&output, 0).is_err());
    }
}
