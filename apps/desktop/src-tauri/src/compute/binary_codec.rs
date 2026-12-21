use burette_compute_core::{
    DistanceGeometryOptimizationOptions, DistanceGeometryOptimizationStatus,
};

pub(super) fn push_u32(output: &mut Vec<u8>, value: u32) {
    output.extend_from_slice(&value.to_le_bytes());
}

pub(super) fn push_i32(output: &mut Vec<u8>, value: i32) {
    output.extend_from_slice(&value.to_le_bytes());
}

pub(super) fn push_u64(output: &mut Vec<u8>, value: u64) {
    output.extend_from_slice(&value.to_le_bytes());
}

pub(super) fn push_f32(output: &mut Vec<u8>, value: f32) {
    output.extend_from_slice(&value.to_le_bytes());
}

pub(super) fn push_f64(output: &mut Vec<u8>, value: f64) {
    output.extend_from_slice(&value.to_le_bytes());
}

pub(super) fn checked_u32_count(value: usize, label: &str) -> Result<u32, String> {
    u32::try_from(value).map_err(|_| format!("too many {label}"))
}

pub(super) fn push_dg_options(output: &mut Vec<u8>, options: DistanceGeometryOptimizationOptions) {
    push_u32(output, options.max_iterations);
    push_u32(output, options.history_size.into());
    push_u32(output, options.max_line_search_steps.into());
    push_f32(output, options.gradient_tolerance);
    push_f32(output, options.relative_step_tolerance);
    push_f32(output, options.armijo_coefficient);
    push_f32(output, options.max_step_factor);
}

pub(super) fn dg_status_tag(status: DistanceGeometryOptimizationStatus) -> u32 {
    match status {
        DistanceGeometryOptimizationStatus::ConvergedGradient => 0,
        DistanceGeometryOptimizationStatus::ConvergedStep => 1,
        DistanceGeometryOptimizationStatus::LineSearchExhausted => 2,
        DistanceGeometryOptimizationStatus::MaxIterations => 3,
    }
}

pub(super) fn dg_status(
    tag: u32,
    domain: &str,
) -> Result<DistanceGeometryOptimizationStatus, String> {
    match tag {
        0 => Ok(DistanceGeometryOptimizationStatus::ConvergedGradient),
        1 => Ok(DistanceGeometryOptimizationStatus::ConvergedStep),
        2 => Ok(DistanceGeometryOptimizationStatus::LineSearchExhausted),
        3 => Ok(DistanceGeometryOptimizationStatus::MaxIterations),
        _ => Err(format!("{domain} status is invalid")),
    }
}

pub(super) struct Cursor<'a> {
    bytes: &'a [u8],
    offset: usize,
    domain: &'static str,
}

impl<'a> Cursor<'a> {
    pub(super) fn new(bytes: &'a [u8], domain: &'static str) -> Self {
        Self {
            bytes,
            offset: 0,
            domain,
        }
    }

    pub(super) fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.offset)
    }

    pub(super) fn read_array<const N: usize>(&mut self) -> Result<[u8; N], String> {
        let end = self
            .offset
            .checked_add(N)
            .filter(|end| *end <= self.bytes.len())
            .ok_or_else(|| format!("{} payload is truncated", self.domain))?;
        let value = self.bytes[self.offset..end]
            .try_into()
            .expect("validated fixed-size slice");
        self.offset = end;
        Ok(value)
    }

    pub(super) fn check_magic(&mut self, expected: &[u8; 4]) -> Result<(), String> {
        if self.read_array::<4>()? == *expected {
            Ok(())
        } else {
            Err(format!("{} operation magic is invalid", self.domain))
        }
    }

    pub(super) fn read_u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.read_array()?))
    }

    pub(super) fn read_i32(&mut self) -> Result<i32, String> {
        Ok(i32::from_le_bytes(self.read_array()?))
    }

    pub(super) fn read_u64(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.read_array()?))
    }

    pub(super) fn read_f32(&mut self) -> Result<f32, String> {
        Ok(f32::from_le_bytes(self.read_array()?))
    }

    pub(super) fn read_finite_f32(&mut self) -> Result<f32, String> {
        let value = self.read_f32()?;
        value
            .is_finite()
            .then_some(value)
            .ok_or_else(|| format!("{} payload contains a non-finite float", self.domain))
    }

    pub(super) fn read_f64(&mut self) -> Result<f64, String> {
        Ok(f64::from_le_bytes(self.read_array()?))
    }

    pub(super) fn read_count(&mut self, label: &str) -> Result<usize, String> {
        usize::try_from(self.read_u64()?)
            .map_err(|_| format!("{label} count exceeds this process address space"))
    }

    pub(super) fn read_position(&mut self) -> Result<[f32; 4], String> {
        Ok([
            self.read_finite_f32()?,
            self.read_finite_f32()?,
            self.read_finite_f32()?,
            self.read_finite_f32()?,
        ])
    }

    pub(super) fn read_u32_array<const N: usize>(&mut self) -> Result<[u32; N], String> {
        let mut values = [0_u32; N];
        for value in &mut values {
            *value = self.read_u32()?;
        }
        Ok(values)
    }

    pub(super) fn read_finite_f32_array<const N: usize>(&mut self) -> Result<[f32; N], String> {
        let mut values = [0.0_f32; N];
        for value in &mut values {
            *value = self.read_finite_f32()?;
        }
        Ok(values)
    }

    pub(super) fn read_i8_array<const N: usize>(&mut self) -> Result<[i8; N], String> {
        Ok(self.read_array::<N>()?.map(|value| value as i8))
    }

    pub(super) fn read_dg_options(
        &mut self,
    ) -> Result<DistanceGeometryOptimizationOptions, String> {
        let max_iterations = self.read_u32()?;
        let history_size = u8::try_from(self.read_u32()?)
            .map_err(|_| format!("{} history is invalid", self.domain))?;
        let max_line_search_steps = u8::try_from(self.read_u32()?)
            .map_err(|_| format!("{} line search is invalid", self.domain))?;
        DistanceGeometryOptimizationOptions {
            max_iterations,
            history_size,
            gradient_tolerance: self.read_finite_f32()?,
            relative_step_tolerance: self.read_finite_f32()?,
            armijo_coefficient: self.read_finite_f32()?,
            max_line_search_steps,
            max_step_factor: self.read_finite_f32()?,
        }
        .validate()
        .map_err(|error| error.to_string())
    }
}
