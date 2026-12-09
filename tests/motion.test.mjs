// tests/motion.test.mjs - Sprint 41 (task-80 item 5): the deterministic
// column-energy motion analysis engine (renderer/js/highlights.js S41 block)
// + the main.js 'motion:analyze' IPC contract it consumes. NEW file
// (documented choice): the engine lives in highlights.js, whose own suite
// (tests/highlights.test.mjs) is pinned to the frozen S7 contract and is out
// of the S41 write scope; the buildShortExportPlan consumption tests live in
// tests/shortspipeline.test.mjs. Hermetic: synthetic byte buffers, no ffmpeg,
// no DOM, no files touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const H = await core('highlights');
const {
  MOTION_ANALYSIS_DEFAULTS, columnEnergyFromGrayFrames,
  centroidFromColumnEnergy, motionBiasFromCentroid,
  MOTION_BIAS_LEFT_MAX, MOTION_BIAS_RIGHT_MIN, REFRAME_BIAS_IDS
} = H;

// ---------- fixtures ----------

// width x height x frames grayscale buffer. fn(f, y, x) -> byte value.
const gray = (width, height, frames, fn) => {
  const out = new Uint8Array(width * height * frames);
  let i = 0;
  for (let f = 0; f < frames; f++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) out[i++] = fn(f, y, x);
    }
  }
  return out;
};

// ---------- the cost-contract constants ----------

test('S41 MOTION_ANALYSIS_DEFAULTS: the documented cost contract', () => {
  assert.equal(MOTION_ANALYSIS_DEFAULTS.width, 32);
  assert.equal(MOTION_ANALYSIS_DEFAULTS.height, 18);
  assert.equal(MOTION_ANALYSIS_DEFAULTS.frames, 12);
  assert.equal(MOTION_ANALYSIS_DEFAULTS.defaultWindowSec, 10);
  // the documented byte budget: 32*18*12 = 6912 bytes (~6.75 KB) per analysis
  assert.equal(MOTION_ANALYSIS_DEFAULTS.width * MOTION_ANALYSIS_DEFAULTS.height * MOTION_ANALYSIS_DEFAULTS.frames, 6912);
});

// ---------- columnEnergyFromGrayFrames ----------

test('S41 columnEnergy: static frames -> zero energy; motion columns earn energy', () => {
  const w = 8, h = 2, n = 4;
  // static: every pixel identical across frames
  const staticBuf = gray(w, h, n, () => 128);
  const staticEnergy = columnEnergyFromGrayFrames(staticBuf, w, h, n);
  assert.equal(staticEnergy.length, w);
  assert.ok(staticEnergy.every(e => e === 0), 'a static clip has no motion energy');
  // motion on the RIGHT half only: left columns stay at 0, right columns earn
  const rightBuf = gray(w, h, n, (f, y, x) => (x >= 4 ? (f % 2 ? 255 : 0) : 128));
  const rightEnergy = columnEnergyFromGrayFrames(rightBuf, w, h, n);
  assert.equal(rightEnergy.length, w);
  assert.ok(rightEnergy.slice(0, 4).every(e => e === 0), 'static left columns earn nothing');
  assert.ok(rightEnergy.slice(4).every(e => e > 0), 'every right column earns energy');
  // the variance of an alternating 0/255 column over 4 frames: 16256.25
  assert.ok(Math.abs(rightEnergy[4] - 16256.25) < 1e-9, `variance value: ${rightEnergy[4]}`);
  // motion ANYWHERE in a column counts (row-mean aggregation): bottom-row
  // motion in column 1 still earns column 1
  const bottomBuf = gray(w, h, n, (f, y, x) => (y === 1 && x === 1 ? (f % 2 ? 200 : 50) : 100));
  const bottomEnergy = columnEnergyFromGrayFrames(bottomBuf, w, h, n);
  assert.ok(bottomEnergy[1] > 0, 'bottom-row motion earns its column');
  assert.equal(bottomEnergy[0], 0);
  assert.equal(bottomEnergy[2], 0);
});

test('S41 columnEnergy: junk-tolerant + total (never throws)', () => {
  const buf = gray(4, 2, 2, () => 10);
  // unusable dims / buffers -> null
  assert.equal(columnEnergyFromGrayFrames(buf, 0, 2, 2), null);
  assert.equal(columnEnergyFromGrayFrames(buf, 4, -1, 2), null);
  assert.equal(columnEnergyFromGrayFrames(buf, 4, 2, 0), null);
  assert.equal(columnEnergyFromGrayFrames(null, 4, 2, 2), null);
  const exact = columnEnergyFromGrayFrames(buf, 4, 2, 2);
  assert.ok(Array.isArray(exact) && exact.length === 4, 'an exact-length buffer analyzes fine');
  // short buffer -> null (an incomplete analysis never fabricates energy)
  assert.equal(columnEnergyFromGrayFrames(buf.subarray(0, 10), 4, 2, 2), null);
  // junk byte values coerce to 0 (a sparse/corrupt buffer still analyzes)
  const junky = new Array(16).fill('nope');
  const e = columnEnergyFromGrayFrames(junky, 4, 2, 2);
  assert.ok(Array.isArray(e) && e.length === 4);
  assert.ok(e.every(v => v === 0), 'all-junk bytes read as zero energy');
  // extra bytes beyond the window are ignored
  const extra = gray(4, 2, 2, () => 7);
  const padded = new Uint8Array(extra.length + 5);
  padded.set(extra);
  assert.deepEqual(columnEnergyFromGrayFrames(padded, 4, 2, 2), columnEnergyFromGrayFrames(extra, 4, 2, 2));
  // purity: the input buffer is never mutated
  const before = Array.from(buf);
  columnEnergyFromGrayFrames(buf, 4, 2, 2);
  assert.deepEqual(Array.from(buf), before);
});

// ---------- centroidFromColumnEnergy ----------

test('S41 centroid: energy-weighted position in [0,1], null on no signal', () => {
  assert.equal(centroidFromColumnEnergy([1, 0, 0]), 0, 'all energy left -> 0');
  assert.equal(centroidFromColumnEnergy([0, 0, 1]), 1, 'all energy right -> 1');
  assert.equal(centroidFromColumnEnergy([1, 1]), 0.5, 'symmetric -> center');
  assert.equal(centroidFromColumnEnergy([0, 2, 0, 0]), 0.333333, 'single spike at index 1 of 4 (r6-rounded)');
  assert.equal(centroidFromColumnEnergy([0, 0, 0]), null, 'no signal -> null (never a fake center)');
  assert.equal(centroidFromColumnEnergy([-5, -1]), null, 'all-negative energy is no signal');
  assert.equal(centroidFromColumnEnergy([]), null);
  assert.equal(centroidFromColumnEnergy(null), null);
  assert.equal(centroidFromColumnEnergy('junk'), null);
  assert.equal(centroidFromColumnEnergy([0, 3]), 1, 'energy in the last column reads 1');
  assert.equal(centroidFromColumnEnergy([5]), 0.5, 'a single-column list with signal reads 0.5');
  // junk entries coerce to 0 (they never drag the centroid)
  assert.equal(centroidFromColumnEnergy([1, 'x', null, 0]), 0);
  // r6-rounded: a spike at index 2 of 4 reads 2/3 -> 0.666667
  const c = centroidFromColumnEnergy([0, 0, 1, 0]);
  assert.equal(c, 0.666667);
  assert.ok(Number.isFinite(c));
});

// ---------- motionBiasFromCentroid ----------

test('S41 motionBias: centroid thresholds map to the reframe bias ids', () => {
  assert.equal(MOTION_BIAS_LEFT_MAX, 1 / 3);
  assert.equal(MOTION_BIAS_RIGHT_MIN, 2 / 3);
  assert.equal(motionBiasFromCentroid(0), 'left');
  assert.equal(motionBiasFromCentroid(0.3), 'left');
  assert.equal(motionBiasFromCentroid(0.5), 'center');
  assert.equal(motionBiasFromCentroid(0.66), 'center');
  assert.equal(motionBiasFromCentroid(0.7), 'right', '0.7 > 2/3: the right band opens just above the boundary');
  assert.equal(motionBiasFromCentroid(1), 'right');
  // the boundary judgement: exactly 1/3 is NOT left (strict <), exactly 2/3 is NOT right
  assert.equal(motionBiasFromCentroid(MOTION_BIAS_LEFT_MAX), 'center');
  assert.equal(motionBiasFromCentroid(MOTION_BIAS_RIGHT_MIN), 'center');
  // every result is a valid engine bias id
  for (const c of [0, 0.2, 0.33, 0.5, 0.66, 0.7, 1]) {
    assert.ok(REFRAME_BIAS_IDS.includes(motionBiasFromCentroid(c)), String(c));
  }
});

test('S41 motionBias: null centroid is a quiet null; junk warns', () => {
  // the no-signal result: null, and NO warning (a static clip is legitimate)
  const quiet = [];
  assert.equal(motionBiasFromCentroid(null, quiet), null);
  assert.equal(motionBiasFromCentroid(undefined, quiet), null);
  assert.deepEqual(quiet, [], 'no signal must not warn');
  // junk: warn + null (a broken hint never fabricates a bias)
  const warns = [];
  assert.equal(motionBiasFromCentroid('left', warns), null);
  assert.equal(motionBiasFromCentroid(NaN, warns), null);
  assert.ok(warns.length >= 2, 'both junk values announce: ' + JSON.stringify(warns));
  // out of range: clamp + warn (0.9 clamps to 1 -> right)
  const clampWarns = [];
  assert.equal(motionBiasFromCentroid(1.5, clampWarns), 'right');
  assert.ok(clampWarns.some(w => w.includes('outside')), JSON.stringify(clampWarns));
  assert.equal(motionBiasFromCentroid(-0.5, []), 'left', 'negative clamps to 0 -> left');
  // the warnings array is optional (no throw without it)
  assert.equal(motionBiasFromCentroid('x'), null);
});

// ---------- the end-to-end chain (the GUI's exact call sequence) ----------

test('S41 chain: frames -> column energy -> centroid -> bias hint, right-side motion', () => {
  // the main.js IPC ships base64 rawvideo; the GUI decodes and runs the chain
  const w = 16, h = 9, n = 12; // MOTION_ANALYSIS_DEFAULTS geometry
  const buf = gray(w, h, n, (f, y, x) => (x >= 11 ? (f % 2 ? 240 : 10) : 120));
  const energy = columnEnergyFromGrayFrames(buf, w, h, n);
  const centroid = centroidFromColumnEnergy(energy);
  const hint = motionBiasFromCentroid(centroid);
  assert.equal(hint, 'right', 'right-side motion reads as a right bias hint');
  assert.ok(centroid > MOTION_BIAS_RIGHT_MIN, `centroid ${centroid}`);
  // mirrored: left-side motion -> left hint
  const leftBuf = gray(w, h, n, (f, y, x) => (x <= 4 ? (f % 2 ? 240 : 10) : 120));
  const leftHint = motionBiasFromCentroid(centroidFromColumnEnergy(columnEnergyFromGrayFrames(leftBuf, w, h, n)));
  assert.equal(leftHint, 'left');
  // static: no signal -> null hint (the GUI falls back to the user bias)
  const staticBuf = gray(w, h, n, () => 128);
  assert.equal(motionBiasFromCentroid(centroidFromColumnEnergy(columnEnergyFromGrayFrames(staticBuf, w, h, n))), null);
  // determinism: the same buffer analyzes identically
  assert.equal(hint, motionBiasFromCentroid(centroidFromColumnEnergy(columnEnergyFromGrayFrames(buf, w, h, n))));
});

test('S41 chain: the base64 round-trip the main.js IPC contract implies', () => {
  // main.js returns { width, height, frames, data(base64) }; the renderer
  // decodes with atob + Uint8Array.from(charCodeAt) - pinned here so the
  // byte-exact contract survives a main.js-side refactor
  const w = 8, h = 4, n = 3;
  const buf = gray(w, h, n, (f, y, x) => (x >= 5 ? (f % 2 ? 255 : 0) : 64));
  const data = Buffer.from(buf).toString('base64');
  const decoded = Uint8Array.from(Buffer.from(data, 'base64'));
  assert.equal(decoded.length, w * h * n);
  assert.deepEqual(Array.from(decoded), Array.from(buf), 'base64 round-trip is byte-exact');
  const hint = motionBiasFromCentroid(centroidFromColumnEnergy(columnEnergyFromGrayFrames(decoded, w, h, n)));
  assert.equal(hint, 'right');
  // the frames count the GUI derives: floor(bytes / (width*height))
  assert.equal(Math.floor(decoded.length / (w * h)), n);
});