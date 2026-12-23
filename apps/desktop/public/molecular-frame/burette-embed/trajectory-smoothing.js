(function () {
  'use strict';

  const PRESETS = {
    light: { targetRatio: 0.55, passes: 1 },
    balanced: { targetRatio: 0.32, passes: 2 },
    strong: { targetRatio: 0.18, passes: 3 }
  };

  const LARGE_ATOM_THRESHOLD = 4000;
  const LARGE_ATOM_SAMPLE_COUNT = 2000;

  function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function parsePdb(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const frames = [];
    let current = [];
    let inModel = false;
    const flush = () => {
      if (current.length) frames.push(current);
      current = [];
    };
    for (const line of lines) {
      if (/^MODEL\b/.test(line)) {
        if (inModel) flush();
        inModel = true;
      } else if (/^ENDMDL\b/.test(line)) {
        flush();
        inModel = false;
      } else if (/^(ATOM  |HETATM)/.test(line)) {
        current.push({
          line,
          x: finiteNumber(line.slice(30, 38), NaN),
          y: finiteNumber(line.slice(38, 46), NaN),
          z: finiteNumber(line.slice(46, 54), NaN)
        });
      }
    }
    flush();
    if (frames.length < 2 || frames.some(frame => frame.length !== frames[0].length)) {
      throw new Error('Smoothing needs a multi-model PDB with the same atoms in every frame.');
    }
    return {
      format: 'pdb',
      frames: frames.map(frame => frame.map(atom => [atom.x, atom.y, atom.z])),
      atomLines: frames[0].map(atom => atom.line)
    };
  }

  function parseXyz(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const frames = [];
    let index = 0;
    while (index < lines.length) {
      while (index < lines.length && !lines[index].trim()) index += 1;
      if (index >= lines.length) break;
      const atomCount = Number(lines[index].trim());
      if (!Number.isInteger(atomCount) || atomCount <= 0) throw new Error('Invalid XYZ trajectory frame.');
      const comment = lines[index + 1] || '';
      const atoms = [];
      for (let atomIndex = 0; atomIndex < atomCount; atomIndex += 1) {
        const fields = String(lines[index + 2 + atomIndex] || '').trim().split(/\s+/);
        if (fields.length < 4) throw new Error('Invalid XYZ atom row.');
        atoms.push({ element: fields[0], coords: fields.slice(1, 4).map(value => finiteNumber(value, NaN)) });
      }
      frames.push({ comment, atoms });
      index += atomCount + 2;
    }
    if (frames.length < 2 || frames.some(frame => frame.atoms.length !== frames[0].atoms.length)) {
      throw new Error('Smoothing needs a multi-frame XYZ with the same atoms in every frame.');
    }
    return {
      format: 'xyz',
      frames: frames.map(frame => frame.atoms.map(atom => atom.coords)),
      elements: frames[0].atoms.map(atom => atom.element)
    };
  }

  function centroid(frame) {
    const center = [0, 0, 0];
    for (const point of frame) {
      center[0] += point[0]; center[1] += point[1]; center[2] += point[2];
    }
    return center.map(value => value / frame.length);
  }

  function rmsdSeries(frames, referenceIndex, centerFrames) {
    const reference = frames[referenceIndex];
    const referenceCenter = centerFrames ? centroid(reference) : [0, 0, 0];
    return frames.map(frame => {
      const frameCenter = centerFrames ? centroid(frame) : [0, 0, 0];
      let squared = 0;
      for (let atom = 0; atom < frame.length; atom += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
          const delta = (frame[atom][axis] - frameCenter[axis]) - (reference[atom][axis] - referenceCenter[axis]);
          squared += delta * delta;
        }
      }
      return Math.sqrt(squared / frame.length);
    });
  }

  function smoothSeries(values, radius, passes) {
    let current = values.slice();
    for (let pass = 0; pass < passes; pass += 1) {
      const next = current.map((_, index) => {
        let sum = 0;
        let weight = 0;
        for (let offset = -radius; offset <= radius; offset += 1) {
          const source = Math.max(0, Math.min(current.length - 1, index + offset));
          const localWeight = radius + 1 - Math.abs(offset);
          sum += current[source] * localWeight;
          weight += localWeight;
        }
        return sum / weight;
      });
      current = next;
    }
    return current;
  }

  function extrema(values) {
    const frames = [0];
    for (let index = 1; index < values.length - 1; index += 1) {
      const before = values[index - 1];
      const value = values[index];
      const after = values[index + 1];
      if ((value > before && value >= after) || (value < before && value <= after)) frames.push(index);
    }
    frames.push(values.length - 1);
    return Array.from(new Set(frames));
  }

  function thinKeyframes(frames, target) {
    if (frames.length <= target) return frames;
    return Array.from({ length: target }, (_, index) => frames[Math.round(index * (frames.length - 1) / (target - 1))]);
  }

  function interpolateFrames(source, keyframes, outputFrameCount = source.length) {
    const count = Math.max(2, Math.trunc(finiteNumber(outputFrameCount, source.length)));
    const output = new Array(count);
    let segment = 1;
    for (let frameIndex = 0; frameIndex < count; frameIndex += 1) {
      const sourcePosition = frameIndex * (source.length - 1) / (count - 1);
      while (segment < keyframes.length - 1 && sourcePosition > keyframes[segment]) segment += 1;
      const start = keyframes[segment - 1];
      const end = keyframes[segment];
      const t = end === start ? 0 : Math.max(0, Math.min(1, (sourcePosition - start) / (end - start)));
      output[frameIndex] = source[start].map((point, atom) => point.map((value, axis) => (
        value + (source[end][atom][axis] - value) * t
      )));
    }
    return output;
  }

  function formatPdb(parsed, frames) {
    const output = [];
    frames.forEach((frame, frameIndex) => {
      output.push(`MODEL     ${String(frameIndex + 1).padStart(4, ' ')}`);
      parsed.atomLines.forEach((line, atomIndex) => {
        const [x, y, z] = frame[atomIndex];
        output.push(`${line.slice(0, 30)}${x.toFixed(3).padStart(8, ' ')}${y.toFixed(3).padStart(8, ' ')}${z.toFixed(3).padStart(8, ' ')}${line.slice(54)}`);
      });
      output.push('ENDMDL');
    });
    output.push('END');
    return `${output.join('\n')}\n`;
  }

  function formatXyz(parsed, frames) {
    const output = [];
    frames.forEach((frame, frameIndex) => {
      output.push(String(frame.length), `Smoothed motion frame ${frameIndex + 1}`);
      frame.forEach((point, atomIndex) => output.push(`${parsed.elements[atomIndex]} ${point.map(value => value.toFixed(6)).join(' ')}`));
    });
    return `${output.join('\n')}\n`;
  }

  function smooth(input) {
    const format = String(input?.format || '').toLowerCase();
    const parsed = format === 'pdb' ? parsePdb(input.data) : format === 'xyz' ? parseXyz(input.data) : null;
    if (!parsed) throw new Error('This first smoothing version supports multi-model PDB and multi-frame XYZ trajectories.');
    const preset = PRESETS[input.preset] || PRESETS.balanced;
    const referenceIndex = Math.max(0, Math.min(parsed.frames.length - 1, Math.trunc(finiteNumber(input.referenceFrame, 1)) - 1));
    const targetFrames = Math.max(2, Math.min(parsed.frames.length, Math.trunc(finiteNumber(input.targetFrames, parsed.frames.length * preset.targetRatio))));
    const radius = Math.max(1, Math.round(parsed.frames.length / Math.max(8, targetFrames * 2)));
    const rawSignal = rmsdSeries(parsed.frames, referenceIndex, input.align !== false);
    const filteredSignal = smoothSeries(rawSignal, radius, preset.passes);
    const keyframes = thinKeyframes(extrema(filteredSignal), targetFrames);
    const outputFrameCount = Math.max(
      parsed.frames.length,
      Math.min(600, Math.trunc(finiteNumber(input.outputFrames, parsed.frames.length)))
    );
    const frames = interpolateFrames(parsed.frames, keyframes, outputFrameCount);
    return {
      data: parsed.format === 'pdb' ? formatPdb(parsed, frames) : formatXyz(parsed, frames),
      format: parsed.format,
      frameCount: frames.length,
      keyframes,
      rawSignal,
      filteredSignal,
      targetFrames,
      sourceFrameCount: parsed.frames.length,
      interpolation: 'linear'
    };
  }

  function isArrayLikeNumbers(value) {
    return value != null
      && typeof value !== 'string'
      && typeof value.length === 'number'
      && Number.isInteger(value.length)
      && value.length >= 0;
  }

  function validateCoordinateFrames(frames) {
    if (!Array.isArray(frames) || frames.length < 2) {
      throw new Error('Coordinate smoothing requires an array of at least 2 frames.');
    }
    let atomCount = -1;
    for (let i = 0; i < frames.length; i += 1) {
      const frame = frames[i];
      if (!frame || typeof frame !== 'object') {
        throw new Error(`Invalid coordinate frame at index ${i}.`);
      }
      const { x, y, z } = frame;
      if (!isArrayLikeNumbers(x) || !isArrayLikeNumbers(y) || !isArrayLikeNumbers(z)) {
        throw new Error(`Frame ${i} must provide numeric array-like x, y, and z coordinates.`);
      }
      if (x.length !== y.length || x.length !== z.length) {
        throw new Error(`Frame ${i} has mismatched coordinate lengths (${x.length}, ${y.length}, ${z.length}).`);
      }
      if (atomCount === -1) {
        atomCount = x.length;
        if (atomCount <= 0) {
          throw new Error('Coordinate smoothing requires frames with at least 1 atom.');
        }
      } else if (x.length !== atomCount) {
        throw new Error(`Frame ${i} has ${x.length} atoms, expected ${atomCount}.`);
      }
    }
    return atomCount;
  }

  function buildSampleIndices(atomCount) {
    if (atomCount <= LARGE_ATOM_THRESHOLD) return null;
    const sampleCount = Math.min(LARGE_ATOM_SAMPLE_COUNT, atomCount);
    const indices = new Int32Array(sampleCount);
    const scale = (atomCount - 1) / (sampleCount - 1);
    for (let i = 0; i < sampleCount; i += 1) {
      indices[i] = Math.round(i * scale);
    }
    return indices;
  }

  function centroidTyped(frame, atomCount, sampleIndices) {
    const { x, y, z } = frame;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    const count = sampleIndices ? sampleIndices.length : atomCount;
    for (let i = 0; i < count; i += 1) {
      const idx = sampleIndices ? sampleIndices[i] : i;
      sx += x[idx];
      sy += y[idx];
      sz += z[idx];
    }
    return [sx / count, sy / count, sz / count];
  }

  function kabschRotation(sxx, sxy, sxz, syx, syy, syz, szx, szy, szz, mat, vec) {
    mat[0] = sxx + syy + szz;  mat[1] = syz - szy;        mat[2] = szx - sxz;        mat[3] = sxy - syx;
    mat[4] = syz - szy;        mat[5] = sxx - syy - szz;  mat[6] = sxy + syx;        mat[7] = sxz + szx;
    mat[8] = szx - sxz;        mat[9] = sxy + syx;        mat[10] = -sxx + syy - szz; mat[11] = syz + szy;
    mat[12] = sxy - syx;       mat[13] = sxz + szx;       mat[14] = syz + szy;       mat[15] = -sxx - syy + szz;

    vec.fill(0);
    vec[0] = 1; vec[5] = 1; vec[10] = 1; vec[15] = 1;

    for (let sweep = 0; sweep < 32; sweep += 1) {
      let p = 0;
      let q = 1;
      let maxOffDiag = Math.abs(mat[1]);
      for (let row = 0; row < 3; row += 1) {
        for (let col = row + 1; col < 4; col += 1) {
          const value = Math.abs(mat[row * 4 + col]);
          if (value > maxOffDiag) {
            maxOffDiag = value;
            p = row;
            q = col;
          }
        }
      }
      if (maxOffDiag <= 1e-12) break;

      const app = mat[p * 4 + p];
      const aqq = mat[q * 4 + q];
      const apq = mat[p * 4 + q];
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0
        ? 1 / (tau + Math.sqrt(1 + tau * tau))
        : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;

      mat[p * 4 + p] = app - t * apq;
      mat[q * 4 + q] = aqq + t * apq;
      mat[p * 4 + q] = 0;
      mat[q * 4 + p] = 0;

      for (let r = 0; r < 4; r += 1) {
        if (r === p || r === q) continue;
        const arp = mat[r * 4 + p];
        const arq = mat[r * 4 + q];
        const nextRp = c * arp - s * arq;
        const nextRq = s * arp + c * arq;
        mat[r * 4 + p] = nextRp;
        mat[p * 4 + r] = nextRp;
        mat[r * 4 + q] = nextRq;
        mat[q * 4 + r] = nextRq;
      }

      for (let r = 0; r < 4; r += 1) {
        const vrp = vec[r * 4 + p];
        const vrq = vec[r * 4 + q];
        vec[r * 4 + p] = c * vrp - s * vrq;
        vec[r * 4 + q] = s * vrp + c * vrq;
      }
    }

    let best = 0;
    let bestEigenvalue = mat[0];
    for (let i = 1; i < 4; i += 1) {
      const value = mat[i * 4 + i];
      if (value > bestEigenvalue) {
        bestEigenvalue = value;
        best = i;
      }
    }

    let qw = vec[best];
    let qx = vec[4 + best];
    let qy = vec[8 + best];
    let qz = vec[12 + best];
    const norm = Math.hypot(qw, qx, qy, qz);
    if (norm > 0) {
      qw /= norm; qx /= norm; qy /= norm; qz /= norm;
    } else {
      qw = 1; qx = 0; qy = 0; qz = 0;
    }

    const xx = qx * qx; const yy = qy * qy; const zz = qz * qz;
    const xy = qx * qy; const xz = qx * qz; const yz = qy * qz;
    const wx = qw * qx; const wy = qw * qy; const wz = qw * qz;
    return [
      1 - 2 * (yy + zz), 2 * (xy - wz),     2 * (xz + wy),
      2 * (xy + wz),     1 - 2 * (xx + zz), 2 * (yz - wx),
      2 * (xz - wy),     2 * (yz + wx),     1 - 2 * (xx + yy)
    ];
  }

  function computeCoordinateAlignments(frames, atomCount, referenceIndex, align, sampleIndices) {
    const frameCount = frames.length;
    const refFrame = frames[referenceIndex];
    const refX = refFrame.x;
    const refY = refFrame.y;
    const refZ = refFrame.z;
    const count = sampleIndices ? sampleIndices.length : atomCount;
    const refCenter = align ? centroidTyped(refFrame, atomCount, sampleIndices) : [0, 0, 0];
    const rcx = refCenter[0];
    const rcy = refCenter[1];
    const rcz = refCenter[2];
    const rawSignal = new Array(frameCount);
    const alignments = align ? new Array(frameCount) : null;
    const mat = align ? new Float64Array(16) : null;
    const vec = align ? new Float64Array(16) : null;

    for (let f = 0; f < frameCount; f += 1) {
      const frame = frames[f];
      const fx = frame.x;
      const fy = frame.y;
      const fz = frame.z;
      if (!align) {
        let sumSq = 0;
        for (let s = 0; s < count; s += 1) {
          const idx = sampleIndices ? sampleIndices[s] : s;
          const dx = fx[idx] - refX[idx];
          const dy = fy[idx] - refY[idx];
          const dz = fz[idx] - refZ[idx];
          sumSq += dx * dx + dy * dy + dz * dz;
        }
        rawSignal[f] = Math.sqrt(sumSq / count);
        continue;
      }

      if (f === referenceIndex) {
        alignments[f] = { center: refCenter, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
        rawSignal[f] = 0;
        continue;
      }

      const center = centroidTyped(frame, atomCount, sampleIndices);
      const cx = center[0];
      const cy = center[1];
      const cz = center[2];
      let sxx = 0; let sxy = 0; let sxz = 0;
      let syx = 0; let syy = 0; let syz = 0;
      let szx = 0; let szy = 0; let szz = 0;
      for (let s = 0; s < count; s += 1) {
        const idx = sampleIndices ? sampleIndices[s] : s;
        const px = fx[idx] - cx; const py = fy[idx] - cy; const pz = fz[idx] - cz;
        const qx = refX[idx] - rcx; const qy = refY[idx] - rcy; const qz = refZ[idx] - rcz;
        sxx += px * qx; sxy += px * qy; sxz += px * qz;
        syx += py * qx; syy += py * qy; syz += py * qz;
        szx += pz * qx; szy += pz * qy; szz += pz * qz;
      }

      const rotation = kabschRotation(sxx, sxy, sxz, syx, syy, syz, szx, szy, szz, mat, vec);
      alignments[f] = { center, rotation };

      const r00 = rotation[0]; const r01 = rotation[1]; const r02 = rotation[2];
      const r10 = rotation[3]; const r11 = rotation[4]; const r12 = rotation[5];
      const r20 = rotation[6]; const r21 = rotation[7]; const r22 = rotation[8];
      let sumSq = 0;
      for (let s = 0; s < count; s += 1) {
        const idx = sampleIndices ? sampleIndices[s] : s;
        const px = fx[idx] - cx; const py = fy[idx] - cy; const pz = fz[idx] - cz;
        const dx = (r00 * px + r01 * py + r02 * pz) - (refX[idx] - rcx);
        const dy = (r10 * px + r11 * py + r12 * pz) - (refY[idx] - rcy);
        const dz = (r20 * px + r21 * py + r22 * pz) - (refZ[idx] - rcz);
        sumSq += dx * dx + dy * dy + dz * dz;
      }
      rawSignal[f] = Math.sqrt(sumSq / count);
    }

    return { rawSignal, alignments, refCenter };
  }

  function materializeCoordinateKeyframe(frame, atomCount, alignment, refCenter) {
    const fx = frame.x;
    const fy = frame.y;
    const fz = frame.z;
    const ox = new Float32Array(atomCount);
    const oy = new Float32Array(atomCount);
    const oz = new Float32Array(atomCount);
    if (!alignment) {
      ox.set(fx);
      oy.set(fy);
      oz.set(fz);
      return { x: ox, y: oy, z: oz };
    }
    const [cx, cy, cz] = alignment.center;
    const [rcx, rcy, rcz] = refCenter;
    const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = alignment.rotation;
    for (let i = 0; i < atomCount; i += 1) {
      const px = fx[i] - cx;
      const py = fy[i] - cy;
      const pz = fz[i] - cz;
      ox[i] = r00 * px + r01 * py + r02 * pz + rcx;
      oy[i] = r10 * px + r11 * py + r12 * pz + rcy;
      oz[i] = r20 * px + r21 * py + r22 * pz + rcz;
    }
    return { x: ox, y: oy, z: oz };
  }

  function interpolateCoordinateFrames(keyframeCoords, keyframes, originalFrameCount, outputFrameCount, atomCount) {
    const count = Math.max(2, Math.trunc(finiteNumber(outputFrameCount, originalFrameCount)));
    const output = new Array(count);
    let segment = 1;
    for (let frameIndex = 0; frameIndex < count; frameIndex += 1) {
      const sourcePosition = frameIndex * (originalFrameCount - 1) / (count - 1);
      while (segment < keyframes.length - 1 && sourcePosition > keyframes[segment]) segment += 1;
      const startKey = keyframes[segment - 1];
      const endKey = keyframes[segment];
      const t = endKey === startKey ? 0 : Math.max(0, Math.min(1, (sourcePosition - startKey) / (endKey - startKey)));
      const startFrame = keyframeCoords[segment - 1];
      const endFrame = keyframeCoords[segment];
      const ox = new Float32Array(atomCount);
      const oy = new Float32Array(atomCount);
      const oz = new Float32Array(atomCount);
      if (t === 0) {
        ox.set(startFrame.x);
        oy.set(startFrame.y);
        oz.set(startFrame.z);
      } else if (t === 1) {
        ox.set(endFrame.x);
        oy.set(endFrame.y);
        oz.set(endFrame.z);
      } else {
        const sx = startFrame.x; const sy = startFrame.y; const sz = startFrame.z;
        const ex = endFrame.x; const ey = endFrame.y; const ez = endFrame.z;
        for (let i = 0; i < atomCount; i += 1) {
          ox[i] = sx[i] + (ex[i] - sx[i]) * t;
          oy[i] = sy[i] + (ey[i] - sy[i]) * t;
          oz[i] = sz[i] + (ez[i] - sz[i]) * t;
        }
      }
      output[frameIndex] = { x: ox, y: oy, z: oz };
    }
    return output;
  }

  function smoothCoordinates(options = {}) {
    const frames = options?.frames;
    const atomCount = validateCoordinateFrames(frames);
    const originalFrameCount = frames.length;
    const requestedPreset = typeof options.preset === 'string' ? options.preset.toLowerCase() : '';
    const presetName = Object.prototype.hasOwnProperty.call(PRESETS, requestedPreset) ? requestedPreset : 'balanced';
    const preset = PRESETS[presetName];
    const referenceIndex = Math.max(0, Math.min(originalFrameCount - 1, Math.trunc(finiteNumber(options.referenceFrame, 1)) - 1));
    const targetFrames = Math.max(2, Math.min(originalFrameCount, Math.trunc(finiteNumber(options.targetFrames, originalFrameCount * preset.targetRatio))));
    const radius = Math.max(1, Math.round(originalFrameCount / Math.max(8, targetFrames * 2)));
    const align = options.align !== false;
    const sampleIndices = buildSampleIndices(atomCount);

    const { rawSignal, alignments, refCenter } = computeCoordinateAlignments(
      frames,
      atomCount,
      referenceIndex,
      align,
      sampleIndices
    );
    const filteredSignal = smoothSeries(rawSignal, radius, preset.passes);
    const keyframes = thinKeyframes(extrema(filteredSignal), targetFrames);
    const keyframeCoords = keyframes.map(frameIndex => materializeCoordinateKeyframe(
      frames[frameIndex],
      atomCount,
      alignments ? alignments[frameIndex] : null,
      refCenter
    ));
    const outputFrameCount = Math.max(2, Math.trunc(finiteNumber(options.outputFrames, originalFrameCount)));
    const smoothedFrames = interpolateCoordinateFrames(
      keyframeCoords,
      keyframes,
      originalFrameCount,
      outputFrameCount,
      atomCount
    );

    return {
      frames: smoothedFrames,
      frameCount: smoothedFrames.length,
      originalFrameCount,
      atomCount,
      keyframes,
      preset: presetName,
      interpolation: 'linear',
      rawSignal,
      filteredSignal,
      targetFrames
    };
  }

  function concatenateXtcSegments(segments) {
    if (!Array.isArray(segments) || segments.length === 0) {
      throw new Error('Combined trajectory needs at least one XTC segment.');
    }
    let byteCount = 0;
    for (const segment of segments) {
      if (!segment || typeof segment.length !== 'number' || typeof segment.subarray !== 'function') {
        throw new Error('Every XTC trajectory segment must be binary data.');
      }
      if (segment.length === 0) {
        throw new Error('XTC trajectory segments must not be empty.');
      }
      byteCount += segment.length;
    }
    const combined = new Uint8Array(byteCount);
    let offset = 0;
    for (const segment of segments) {
      combined.set(segment, offset);
      offset += segment.length;
    }
    return combined;
  }

  function countXtcFrames(segment) {
    if (!segment || typeof segment.length !== 'number' || typeof segment.subarray !== 'function') {
      throw new Error('XTC trajectory segment must be binary data.');
    }
    const bytes = segment instanceof Uint8Array
      ? segment
      : new Uint8Array(segment.buffer, segment.byteOffset || 0, segment.byteLength);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;
    let frameCount = 0;
    while (offset < bytes.byteLength) {
      if (bytes.byteLength - offset < 56 || view.getInt32(offset) !== 1995) {
        throw new Error(`XTC segment does not contain a valid XTC frame at byte ${offset}.`);
      }
      const atomCount = view.getInt32(offset + 4);
      const coordinateCount = view.getInt32(offset + 52);
      if (atomCount <= 0 || coordinateCount !== atomCount) {
        throw new Error(`XTC frame at byte ${offset} has inconsistent atom counts.`);
      }
      let frameByteLength;
      if (atomCount <= 9) {
        frameByteLength = 56 + atomCount * 12;
      } else {
        if (bytes.byteLength - offset < 92) {
          throw new Error(`XTC frame at byte ${offset} is truncated.`);
        }
        const compressedByteLength = view.getInt32(offset + 88);
        if (compressedByteLength < 0) {
          throw new Error(`XTC frame at byte ${offset} has an invalid compressed payload size.`);
        }
        frameByteLength = 92 + Math.ceil(compressedByteLength / 4) * 4;
      }
      if (offset + frameByteLength > bytes.byteLength) {
        throw new Error(`XTC frame at byte ${offset} is truncated.`);
      }
      offset += frameByteLength;
      frameCount += 1;
    }
    return frameCount;
  }

  const api = { smooth, smoothCoordinates, concatenateXtcSegments, countXtcFrames };
  if (typeof window !== 'undefined') {
    window.BuretteTrajectorySmoothing = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
