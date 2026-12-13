import './test-dcd-time.mjs';
import './test-molstar-trajectory-playback.mjs';
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import "./test-trajectory-loop-timing.mjs";
import "./test-native-trajectory-smoothing.mjs";

const source = fs.readFileSync(new URL("../PreviewExtension/Web/trajectory-smoothing.js", import.meta.url), "utf8");
const context = { window: {} };
vm.runInNewContext(source, context);
const smooth = context.window.BuretteTrajectorySmoothing?.smooth;
const smoothCoordinates = context.window.BuretteTrajectorySmoothing?.smoothCoordinates;
const concatenateXtcSegments = context.window.BuretteTrajectorySmoothing?.concatenateXtcSegments;
const countXtcFrames = context.window.BuretteTrajectorySmoothing?.countXtcFrames;
assert.equal(typeof smooth, "function");
assert.equal(typeof smoothCoordinates, "function");
assert.equal(typeof concatenateXtcSegments, "function");
assert.equal(typeof countXtcFrames, "function");

function uncompressedXtcFrame({ atomCount = 2, step = 0, time = 0 } = {}) {
  const bytes = new Uint8Array(56 + atomCount * 12);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 1995);
  view.setInt32(4, atomCount);
  view.setInt32(8, step);
  view.setFloat32(12, time);
  view.setInt32(52, atomCount);
  return bytes;
}

const firstXtcSegment = Uint8Array.from([0, 1, 2]);
const secondXtcSegment = Uint8Array.from([3, 4]);
const combinedXtc = concatenateXtcSegments([firstXtcSegment, secondXtcSegment]);
assert.deepEqual(Array.from(combinedXtc), [0, 1, 2, 3, 4]);
assert.deepEqual(Array.from(firstXtcSegment), [0, 1, 2]);
assert.deepEqual(Array.from(secondXtcSegment), [3, 4]);
assert.throws(() => concatenateXtcSegments([]), /at least one XTC segment/);
assert.throws(() => concatenateXtcSegments([new Uint8Array(), secondXtcSegment]), /must not be empty/);

const oneFrameXtc = uncompressedXtcFrame();
const twoFrameXtc = concatenateXtcSegments([
  uncompressedXtcFrame({ step: 0, time: 0 }),
  uncompressedXtcFrame({ step: 1, time: 1 }),
]);
assert.equal(countXtcFrames(oneFrameXtc), 1);
assert.equal(countXtcFrames(twoFrameXtc), 2);
assert.throws(() => countXtcFrames(Uint8Array.from([0, 1, 2])), /valid XTC frame/);
const truncatedXtc = twoFrameXtc.subarray(0, twoFrameXtc.length - 1);
assert.throws(() => countXtcFrames(truncatedXtc), /truncated/);

const xyz = [0, 1, 3, 1, 0].map((x, index) => `2\nframe ${index + 1}\nC ${x} 0 0\nO ${x + 1} 0 0`).join("\n");
const result = smooth({ data: xyz, format: "xyz", preset: "balanced", targetFrames: 3, referenceFrame: 1, align: false });
assert.equal(result.frameCount, 5);
assert.equal(result.sourceFrameCount, 5);
assert.equal(result.rawSignal.length, 5);
assert.equal(result.filteredSignal.length, 5);
assert.equal(result.keyframes[0], 0);
assert.equal(result.keyframes.at(-1), 4);
assert.match(result.data, /Smoothed motion frame 5/);

const interpolated = smooth({ data: xyz, format: "xyz", targetFrames: 3, outputFrames: 17, align: false });
assert.equal(interpolated.frameCount, 17);
assert.equal(interpolated.sourceFrameCount, 5);
assert.match(interpolated.data, /Smoothed motion frame 17/);

const twoFrameXyz = "1\nstart\nC 0 0 0\n1\nend\nC 1 0 0";
const tweened = smooth({ data: twoFrameXyz, format: "xyz", targetFrames: 2, outputFrames: 5, align: false });
assert.match(tweened.data, /Smoothed motion frame 3\nC 0\.500000 0\.000000 0\.000000/);

assert.throws(
  () => smooth({ data: "", format: "xtc" }),
  /supports multi-model PDB and multi-frame XYZ/,
);

const cjsContext = { module: { exports: {} } };
vm.runInNewContext(source, cjsContext);
assert.equal(typeof cjsContext.module.exports.smoothCoordinates, "function");

{
  const startFrame = { x: [0, 2], y: [0, 4], z: [0, 6] };
  const endFrame = { x: [2, 6], y: [4, 8], z: [6, 12] };
  const res = smoothCoordinates({
    frames: [startFrame, endFrame],
    preset: "balanced",
    targetFrames: 2,
    outputFrames: 5,
    align: false,
  });
  assert.equal(res.frameCount, 5);
  assert.equal(res.originalFrameCount, 2);
  assert.equal(res.atomCount, 2);
  assert.equal(res.preset, "balanced");
  assert.equal(res.interpolation, "linear");
  assert.deepEqual(Array.from(res.keyframes), [0, 1]);
  for (const frame of res.frames) {
    assert.equal(Object.prototype.toString.call(frame.x), "[object Float32Array]");
    assert.equal(Object.prototype.toString.call(frame.y), "[object Float32Array]");
    assert.equal(Object.prototype.toString.call(frame.z), "[object Float32Array]");
    assert.equal(frame.x.length, 2);
    assert.equal(frame.y.length, 2);
    assert.equal(frame.z.length, 2);
  }
  assert.deepEqual(Array.from(res.frames[2].x), [1, 4]);
  assert.deepEqual(Array.from(res.frames[2].y), [2, 6]);
  assert.deepEqual(Array.from(res.frames[2].z), [3, 9]);
  assert.deepEqual(startFrame.x, [0, 2], "input frames must not be mutated");
}

{
  const jitterScore = (frames) => {
    let total = 0;
    for (let f = 1; f < frames.length - 1; f += 1) {
      for (let a = 0; a < frames[f].x.length; a += 1) {
        const ddx = frames[f + 1].x[a] - 2 * frames[f].x[a] + frames[f - 1].x[a];
        const ddy = frames[f + 1].y[a] - 2 * frames[f].y[a] + frames[f - 1].y[a];
        const ddz = frames[f + 1].z[a] - 2 * frames[f].z[a] + frames[f - 1].z[a];
        total += Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
      }
    }
    return total;
  };
  const frameCount = 25;
  const atomCount = 6;
  const rawFrames = Array.from({ length: frameCount }, (_, f) => {
    const x = new Float32Array(atomCount);
    const y = new Float32Array(atomCount);
    const z = new Float32Array(atomCount);
    const slow = Math.sin((f / (frameCount - 1)) * Math.PI) * 3.0;
    const jitter = (f % 2 === 0 ? 1 : -1) * 0.45;
    for (let a = 0; a < atomCount; a += 1) {
      x[a] = a * 1.5 + slow + jitter;
      y[a] = Math.cos(a) * 2.0 + (a === 0 ? jitter : 0);
      z[a] = (a % 3) * 1.2 - jitter * 0.5;
    }
    return { x, y, z };
  });
  const smoothed = smoothCoordinates({ frames: rawFrames, preset: "strong", align: false });
  assert.equal(smoothed.frameCount, frameCount);
  assert.equal(smoothed.originalFrameCount, frameCount);
  assert.equal(smoothed.atomCount, atomCount);
  assert.equal(smoothed.preset, "strong");
  assert.equal(smoothed.keyframes[0], 0);
  assert.equal(smoothed.keyframes.at(-1), frameCount - 1);
  const rawJitter = jitterScore(rawFrames);
  const smoothedJitter = jitterScore(smoothed.frames);
  assert.ok(smoothedJitter < rawJitter * 0.25, `expected smoothed jitter (${smoothedJitter}) << raw jitter (${rawJitter})`);
}

{
  const refX = Float32Array.from([0, 2, 0, 1, -1]);
  const refY = Float32Array.from([0, 0, 3, 1, 2]);
  const refZ = Float32Array.from([0, 0, 0, 2, -1]);
  const frames = Array.from({ length: 8 }, (_, f) => {
    const angle = (f / 7) * (Math.PI / 2);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const x = new Float32Array(refX.length);
    const y = new Float32Array(refX.length);
    const z = new Float32Array(refX.length);
    for (let i = 0; i < refX.length; i += 1) {
      x[i] = cos * refX[i] - sin * refY[i] + 50 + f * 3;
      y[i] = sin * refX[i] + cos * refY[i] - 20;
      z[i] = refZ[i] + 10;
    }
    return { x, y, z };
  });
  const aligned = smoothCoordinates({ frames, align: true, referenceFrame: 1 });
  for (let f = 0; f < aligned.frameCount; f += 1) {
    for (let i = 0; i < refX.length; i += 1) {
      assert.ok(Math.abs(aligned.frames[f].x[i] - frames[0].x[i]) < 1e-4);
      assert.ok(Math.abs(aligned.frames[f].y[i] - frames[0].y[i]) < 1e-4);
      assert.ok(Math.abs(aligned.frames[f].z[i] - frames[0].z[i]) < 1e-4);
    }
  }
}

{
  const atomCount = 5000;
  const frameCount = 40;
  const baseX = new Float32Array(atomCount);
  const baseY = new Float32Array(atomCount);
  const baseZ = new Float32Array(atomCount);
  for (let i = 0; i < atomCount; i += 1) {
    baseX[i] = (i % 50) * 1.1;
    baseY[i] = (Math.floor(i / 50) % 20) * 1.3;
    baseZ[i] = Math.floor(i / 1000) * 2.5;
  }
  const largeFrames = Array.from({ length: frameCount }, (_, f) => {
    const angle = (f / (frameCount - 1)) * (Math.PI / 3);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const x = new Float32Array(atomCount);
    const y = new Float32Array(atomCount);
    const z = new Float32Array(atomCount);
    for (let i = 0; i < atomCount; i += 1) {
      x[i] = cos * baseX[i] - sin * baseY[i] + 15;
      y[i] = sin * baseX[i] + cos * baseY[i] - 8;
      z[i] = baseZ[i] + 4;
    }
    return { x, y, z };
  });
  const startMs = performance.now();
  const largeResult = smoothCoordinates({ frames: largeFrames, preset: "balanced", align: true });
  const elapsedMs = performance.now() - startMs;
  assert.equal(largeResult.frameCount, frameCount);
  assert.equal(largeResult.atomCount, atomCount);
  for (const probeIndex of [0, 1, 2499, 4998, 4999]) {
    assert.ok(Math.abs(largeResult.frames.at(-1).x[probeIndex] - largeFrames[0].x[probeIndex]) < 1e-3);
    assert.ok(Math.abs(largeResult.frames.at(-1).y[probeIndex] - largeFrames[0].y[probeIndex]) < 1e-3);
    assert.ok(Math.abs(largeResult.frames.at(-1).z[probeIndex] - largeFrames[0].z[probeIndex]) < 1e-3);
  }
  assert.ok(elapsedMs < 150, `expected 40x5000 smoothCoordinates under 150ms, took ${elapsedMs.toFixed(1)}ms`);
}

assert.throws(() => smoothCoordinates(), /at least 2 frames/);
assert.throws(() => smoothCoordinates({ frames: [{ x: [0], y: [0], z: [0] }] }), /at least 2 frames/);
assert.throws(
  () => smoothCoordinates({ frames: [{ x: [], y: [], z: [] }, { x: [], y: [], z: [] }] }),
  /at least 1 atom/,
);
assert.throws(
  () => smoothCoordinates({
    frames: [
      { x: [0, 1], y: [0, 1], z: [0, 1] },
      { x: [0, 1, 2], y: [0, 1, 2], z: [0, 1, 2] },
    ],
  }),
  /expected 2/,
);
assert.throws(
  () => smoothCoordinates({
    frames: [
      { x: [0, 1], y: [0], z: [0, 1] },
      { x: [0, 1], y: [0, 1], z: [0, 1] },
    ],
  }),
  /mismatched coordinate lengths/,
);

console.log("trajectory smoothing tests passed");
