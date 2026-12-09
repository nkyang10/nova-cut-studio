// beat.js - offline beat / onset detection for promo montages.
// Pure DSP helpers (no DOM, no dependencies) so they can be unit-tested and
// reused by the headless CLI. The renderer feeds in decoded PCM samples from
// an AudioContext; the CLI can decode with ffmpeg and pass a Float32Array.

const DEFAULT_FRAME = 1024;
const DEFAULT_HOP = 512;

function rmsOf(samples, start, length) {
  let sum = 0;
  const end = Math.min(samples.length, start + length);
  if (end <= start) return 0;
  for (let i = start; i < end; i++) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / (end - start));
}

// Energy envelope + positive-difference onset strength.
export function energyEnvelope(samples, sampleRate, opts = {}) {
  const frame = Math.max(64, Math.round(opts.frameSize || DEFAULT_FRAME));
  const hop = Math.max(32, Math.round(opts.hopSize || DEFAULT_HOP));
  const env = [];
  for (let i = 0; i + frame <= samples.length; i += hop) {
    env.push(rmsOf(samples, i, frame));
  }
  const flux = new Array(env.length).fill(0);
  for (let i = 1; i < env.length; i++) {
    flux[i] = Math.max(0, env[i] - env[i - 1]);
  }
  const frameRate = sampleRate / hop;
  return { env, flux, frameRate };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Pick local maxima of the onset strength envelope.
export function pickOnsets(flux, frameRate, opts = {}) {
  const minGap = Math.max(0.12, Number(opts.minGap) || 0.18); // seconds
  const gapFrames = Math.max(1, Math.round(minGap * frameRate));
  const window = Math.max(4, Math.round(frameRate * 1.5));
  const sensitivity = Number.isFinite(Number(opts.sensitivity)) ? Number(opts.sensitivity) : 1.4;

  const onsets = [];
  for (let i = 1; i < flux.length; i++) {
    const from = Math.max(0, i - window), to = Math.min(flux.length, i + window + 1);
    let sum = 0;
    for (let k = from; k < to; k++) sum += flux[k];
    const mean = sum / (to - from);
    const threshold = mean * sensitivity + 1e-5;
    if (flux[i] < threshold) continue;
    // local maximum within the min-gap neighbourhood
    let isMax = true;
    for (let k = Math.max(1, i - gapFrames); k <= Math.min(flux.length - 1, i + gapFrames); k++) {
      if (flux[k] > flux[i]) { isMax = false; break; }
    }
    if (!isMax) continue;
    if (onsets.length && (i - onsets[onsets.length - 1]) / frameRate < minGap) {
      // keep the stronger of two close onsets
      if (flux[i] > flux[onsets[onsets.length - 1]]) onsets[onsets.length - 1] = i;
      continue;
    }
    onsets.push(i);
  }
  return onsets.map(i => i / frameRate);
}

// Estimate a tempo from inter-onset intervals, folded into 60..190 BPM.
export function estimateBpm(onsets) {
  if (!Array.isArray(onsets) || onsets.length < 4) return 0;
  const gaps = [];
  for (let i = 1; i < onsets.length; i++) {
    const g = onsets[i] - onsets[i - 1];
    if (g >= 0.25 && g <= 1.5) gaps.push(g);
  }
  if (gaps.length < 3) return 0;
  let bpm = 60 / median(gaps);
  while (bpm < 60) bpm *= 2;
  while (bpm > 190) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

// Full analysis: onsets + tempo + a regular beat grid anchored on the first onset.
export function detectBeats(samples, sampleRate, opts = {}) {
  const data = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  const sr = Number(sampleRate) || 48000;
  if (data.length < 2048) {
    return { ok: false, bpm: 0, beats: [], onsets: [], duration: data.length / sr, reason: 'audio too short' };
  }
  const { flux, frameRate } = energyEnvelope(data, sr, opts);
  const onsets = pickOnsets(flux, frameRate, opts);
  const bpm = estimateBpm(onsets);
  const duration = data.length / sr;
  const beats = [];
  if (bpm > 0) {
    const period = 60 / bpm;
    // anchor the grid on the first onset so cuts land on the groove
    const anchor = onsets.length ? onsets[0] : 0;
    for (let t = anchor; t <= duration + 1e-6; t += period) beats.push(Math.round(t * 1000) / 1000);
    // snap each grid point to a nearby onset when one is very close
    for (let i = 0; i < beats.length; i++) {
      let best = beats[i], bestD = period * 0.28;
      for (const o of onsets) {
        const d = Math.abs(o - beats[i]);
        if (d < bestD) { bestD = d; best = o; }
      }
      beats[i] = Math.round(best * 1000) / 1000;
    }
    // enforce strictly increasing times after snapping
    for (let i = 1; i < beats.length; i++) {
      if (beats[i] <= beats[i - 1] + 0.05) beats[i] = Math.round((beats[i - 1] + period) * 1000) / 1000;
    }
  } else {
    // no clear pulse: fall back to a 2s grid so montage still works
    for (let t = 0; t <= duration + 1e-6; t += 2) beats.push(Math.round(t * 1000) / 1000);
  }
  return {
    ok: onsets.length >= 4,
    bpm,
    beats,
    onsets,
    duration,
    reason: onsets.length >= 4 ? null : 'no clear beat detected - using a steady grid'
  };
}

export function nearestBeat(t, beats) {
  if (!Array.isArray(beats) || !beats.length) return Number(t) || 0;
  let best = beats[0], bestD = Math.abs(beats[0] - t);
  for (const b of beats) {
    const d = Math.abs(b - t);
    if (d < bestD) { bestD = d; best = b; }
  }
  return best;
}

export function beatsInRange(beats, from, to) {
  if (!Array.isArray(beats)) return [];
  return beats.filter(b => b >= from - 1e-9 && b <= to + 1e-9);
}

// Down-sample a Float32Array to `buckets` peak values (0..1) for waveform UIs.
export function peaks(samples, buckets = 400) {
  const n = Math.max(1, Math.round(buckets));
  const out = new Array(n).fill(0);
  const data = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  if (!data.length) return out;
  const step = data.length / n;
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * step), to = Math.min(data.length, Math.floor((i + 1) * step));
    let peak = 0;
    for (let k = from; k < to; k++) {
      const v = Math.abs(data[k]);
      if (v > peak) peak = v;
    }
    out[i] = Math.round(peak * 1000) / 1000;
  }
  return out;
}

// =====================================================================
// S38-A (task-73) - Beat-synced cutting engine (phase-5 research signal
// N24: Canva Beat Sync / vidio.ai productized beat-synced cutting for
// montages and social energy). Two additions on top of the S3/S7
// energy-envelope engine above, plus one in montage.js (montageToBeats):
//
//   beatGrid()          onset-style peak-picking tuned for beat grids:
//                       adaptive-threshold local maxima of the envelope's
//                       positive difference, min-interval enforced,
//                       sub-frame parabolic refinement, IOI-median tempo
//                       estimate with a stability-gated bpm/confidence
//   snapTimesToBeats()  move arbitrary timeline times onto the nearest
//                       detected beat (within maxSnapSec) so edits can be
//                       beat-locked (the vidio.ai/Canva "cut on the beat"
//                       interaction, computed offline and deterministically)
//
// PCM CONTRACT (same as correlationSync in multicam.js): sample i maps to
// time i / sampleRate seconds; samples is a Float32Array (or a plain array
// whose non-finite entries are zeroed). Pure + deterministic: no DOM, no
// randomness, no I/O; identical input -> identical output; inputs are
// never mutated. Junk/empty/silent input never throws: it returns
// { beats: [], bpm: 0, confidence: 0, warnings: [...] }.
// =====================================================================

const BG_DEFAULTS = { minIntervalSec: 0.25, sensitivity: 1.4 };
const BG_HOP_SEC = 0.008;           // analysis grid: ~8 ms envelope steps
const BG_THRESHOLD_WINDOW_SEC = 1.5; // adaptive local-mean window (each side)
const BG_FLUX_FLOOR = 1e-5;          // absolute onset floor (silence rejection)
const BG_REL_FLOOR = 0.05;           // onset floor as a fraction of max flux
const BG_MIN_IOI_SEC = 0.2;          // plausible inter-onset band for tempo
const BG_MAX_IOI_SEC = 2.0;
const BG_STABLE_TOL = 0.12;          // IOIs within 12% of the median = stable
const BG_STABLE_FRAC = 0.75;         // ... and >= 75% of the gaps must be stable

// ms rounding for output times (detectBeats precedent); -0 normalises to 0.
const bgR3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };

// Float32Array passes through; plain arrays are converted element-wise with
// non-finite entries zeroed (multicam.js toSamples precedent - junk never
// throws and never poisons the RMS sums). Anything else -> null (junk).
function bgToSamples(v) {
  if (v instanceof Float32Array) return v;
  if (Array.isArray(v)) {
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) {
      const n = Number(v[i]);
      out[i] = Number.isFinite(n) ? n : 0;
    }
    return out;
  }
  return null;
}

/**
 * Detect a beat grid by onset-style peak-picking on the energy envelope.
 *
 * ALGORITHM (all steps deterministic):
 *   1. energyEnvelope() over the samples on a ~8 ms grid (hop = 0.008 s,
 *      frame = 2 * hop - the beat.js default ratio), then onset strength =
 *      positive difference of the envelope with an edge correction (flux[0]
 *      = env[0], so an onset at the very start of the audio still counts).
 *   2. candidate peaks: frames above an adaptive threshold (local mean over
 *      a +-1.5 s window * sensitivity, plus an absolute 1e-5 floor and a
 *      5%-of-max-flux relative floor) that are local maxima (not lower than
 *      the previous frame, strictly higher than the next - plateaus resolve
 *      to their first frame).
 *   3. min-interval enforcement: candidates closer than minIntervalSec to
 *      the previous accepted peak are dropped, keeping the stronger one
 *      (pickOnsets precedent; gap count is CEILed so the spacing is always
 *      >= minIntervalSec).
 *   4. sub-frame refinement: the parabolic vertex of the ENERGY envelope
 *      around each peak (clamped to +-1 frame) - click-style onsets sit on
 *      a two-frame RMS plateau where the vertex lands mid-plateau, keeping
 *      every beat within ~1.5 hops (< 12 ms at 48 kHz) of the true onset.
 *   5. tempo: inter-onset-interval median folded into 60..190 BPM
 *      (estimateBpm precedent), reported ONLY when the pulse is
 *      tempo-stable (>= 75% of IOIs within 12% of the median, >= 4 IOIs);
 *      otherwise bpm stays 0 and a warning explains.
 *   6. confidence in [0,1] = (0.45 periodicity + 0.35 onset-contrast +
 *      0.20 coverage) * min(1, beatCount/8): periodicity = the stability
 *      fraction, contrast = median onset flux vs median overall flux,
 *      coverage saturates at 8 beats.
 *
 * @param {Float32Array|number[]} samples  mono PCM (contract above)
 * @param {number} sampleRate
 * @param {object} [opts]
 * @param {number} [opts.minIntervalSec=0.25]  minimum beat spacing (clamped 0.05..5)
 * @param {number} [opts.sensitivity=1.4]      adaptive-threshold multiplier (clamped 0.5..5)
 * @returns {{beats:number[], bpm:number, confidence:number, warnings:string[]}}
 *          times in seconds (ms-rounded, strictly increasing); bpm 0 = no
 *          stable tempo estimated.
 */
export function beatGrid(samples, sampleRate, opts = {}) {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const fail = (reason) => { warn(reason); return { beats: [], bpm: 0, confidence: 0, warnings }; };

  const o = (opts && typeof opts === 'object') ? opts : {};
  let minIntervalSec = Number(o.minIntervalSec);
  if (!Number.isFinite(minIntervalSec) || minIntervalSec <= 0) minIntervalSec = BG_DEFAULTS.minIntervalSec;
  minIntervalSec = Math.min(5, Math.max(0.05, minIntervalSec));
  let sensitivity = Number(o.sensitivity);
  if (!Number.isFinite(sensitivity)) sensitivity = BG_DEFAULTS.sensitivity;
  sensitivity = Math.min(5, Math.max(0.5, sensitivity));

  const data = bgToSamples(samples);
  if (!data) return fail('samples is not a Float32Array or plain array; treated as junk.');
  const sr = Number(sampleRate);
  if (!Number.isFinite(sr) || sr <= 0) return fail('sampleRate must be a positive finite number.');
  if (!data.length) return fail('samples are empty.');

  const hop = Math.max(32, Math.round(BG_HOP_SEC * sr));
  const frame = Math.max(64, hop * 2);
  if (data.length < frame + hop) return fail('audio too short for onset analysis.');
  const { env, frameRate } = energyEnvelope(data, sr, { frameSize: frame, hopSize: hop });
  const n = env.length;
  if (n < 8) return fail('audio too short for onset analysis.');

  // onset strength with the edge correction (see header step 1)
  const f = new Array(n);
  f[0] = env[0];
  let maxF = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) f[i] = Math.max(0, env[i] - env[i - 1]);
    if (f[i] > maxF) maxF = f[i];
  }
  if (!(maxF > BG_FLUX_FLOOR)) return fail('no audible energy above the silence floor.');

  // prefix sums for O(1) adaptive-threshold windows
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + f[i];
  const W = Math.max(4, Math.round(BG_THRESHOLD_WINDOW_SEC * frameRate));
  const gapFrames = Math.max(1, Math.ceil(minIntervalSec * frameRate - 1e-9));

  const accepted = []; // candidate frame indices: increasing, >= gapFrames apart
  for (let i = 0; i < n; i++) {
    if (f[i] < BG_FLUX_FLOOR) continue;
    const from = Math.max(0, i - W), to = Math.min(n, i + W + 1);
    const mean = (pre[to] - pre[from]) / (to - from);
    const threshold = Math.max(mean * sensitivity, BG_REL_FLOOR * maxF) + BG_FLUX_FLOOR;
    if (f[i] < threshold) continue;
    // local maximum (f[-1] = f[n] = 0 at the edges)
    const fPrev = i > 0 ? f[i - 1] : 0;
    const fNext = i < n - 1 ? f[i + 1] : 0;
    if (!(f[i] >= fPrev && f[i] > fNext)) continue;
    if (accepted.length && i - accepted[accepted.length - 1] < gapFrames) {
      const last = accepted[accepted.length - 1];
      if (f[i] > f[last]) accepted[accepted.length - 1] = i; // keep the stronger
      continue;
    }
    accepted.push(i);
  }
  if (!accepted.length) return fail('no onset above the adaptive threshold.');

  // sub-frame refinement + ms rounding (header steps 4)
  const beats = [];
  for (const i of accepted) {
    let delta = 0;
    if (i > 0 && i < n - 1) {
      const c0 = env[i - 1], c1 = env[i], c2 = env[i + 1];
      const denom = c0 - 2 * c1 + c2;
      if (denom < -1e-12) { // concave (a true local max): vertex offset
        delta = 0.5 * (c0 - c2) / denom;
        if (!Number.isFinite(delta)) delta = 0;
        delta = Math.max(-1, Math.min(1, delta));
      }
    }
    beats.push(bgR3((i + delta) / frameRate));
  }
  // strictly increasing after refinement (rounding collisions)
  for (let i = 1; i < beats.length; i++) {
    if (beats[i] <= beats[i - 1]) beats[i] = bgR3(beats[i - 1] + minIntervalSec);
  }

  // tempo estimate + stability gate (header step 5)
  let bpm = 0;
  let stableFrac = 0;
  const gaps = [];
  for (let i = 1; i < beats.length; i++) {
    const g = beats[i] - beats[i - 1];
    if (g >= BG_MIN_IOI_SEC && g <= BG_MAX_IOI_SEC) gaps.push(g);
  }
  if (gaps.length >= 4) {
    const med = median(gaps);
    const tol = Math.max(0.01, BG_STABLE_TOL * med);
    let stable = 0;
    for (const g of gaps) if (Math.abs(g - med) <= tol) stable++;
    stableFrac = stable / gaps.length;
    if (stableFrac >= BG_STABLE_FRAC) {
      bpm = 60 / med;
      while (bpm < 60) bpm *= 2;   // fold into the 60..190 BPM musical band
      while (bpm > 190) bpm /= 2;
      bpm = Math.round(bpm * 10) / 10;
    }
  }

  // confidence (header step 6)
  const onFlux = accepted.map(i => f[i]).sort((a, b) => a - b);
  const medOn = median(onFlux);
  const medAll = median(f.slice().sort((a, b) => a - b));
  const ratio = medAll > 1e-9 ? medOn / medAll : (medOn > 1e-9 ? 1e6 : 1);
  const contrast = Math.max(0, Math.min(1, (ratio - 1) / 2));
  const coverage = Math.min(1, beats.length / 8);
  let confidence = (0.45 * stableFrac + 0.35 * contrast + 0.2 * coverage)
    * Math.min(1, beats.length / 8);
  confidence = bgR3(Math.max(0, Math.min(1, confidence)));

  if (bpm <= 0) {
    warn(gaps.length < 4
      ? 'too few onsets to estimate a stable tempo; bpm omitted.'
      : 'pulse not tempo-stable; bpm omitted.');
  }
  return { beats, bpm, confidence, warnings };
}

/**
 * Snap timeline times onto the nearest beat of a detected grid.
 *
 * Each input time moves to the nearest beat when one lies within
 * maxSnapSec, otherwise it is kept untouched. Ties resolve to the EARLIER
 * beat (ascending scan with strict <). Deterministic + pure: the input
 * array is never mutated.
 *
 * @param {number[]} times          seconds (non-finite entries are dropped)
 * @param {{beats:number[]}|number[]} grid  beatGrid() result OR a bare array
 *                                           of beat times
 * @param {object} [opts]
 * @param {number} [opts.maxSnapSec=0.25]   snap radius (clamped 0..5;
 *                                           non-finite/negative -> default)
 * @returns {Array<{time:number, snapped:boolean, deltaSec:number}>}
 *          time = the (snapped) output time in seconds; deltaSec = how far
 *          the time MOVED (beat - original, ms-rounded) - 0 when unsnapped.
 */
export function snapTimesToBeats(times, grid, opts = {}) {
  const rawBeats = Array.isArray(grid) ? grid
    : (grid && typeof grid === 'object' && Array.isArray(grid.beats)) ? grid.beats : [];
  const beatList = [];
  for (const b of rawBeats) {
    const x = Number(b);
    if (Number.isFinite(x)) beatList.push(x);
  }
  beatList.sort((a, b) => a - b);

  const o = (opts && typeof opts === 'object') ? opts : {};
  let maxSnapSec = Number(o.maxSnapSec);
  if (!Number.isFinite(maxSnapSec) || maxSnapSec < 0) maxSnapSec = 0.25;
  maxSnapSec = Math.min(5, maxSnapSec);

  const out = [];
  for (const tRaw of Array.isArray(times) ? times : []) {
    const t = Number(tRaw);
    if (!Number.isFinite(t)) continue; // junk entries are dropped
    let best = t, bestD = Infinity;
    for (const b of beatList) { // ascending: strict < keeps the earlier beat on ties
      const d = Math.abs(b - t);
      if (d < bestD) { bestD = d; best = b; }
    }
    if (beatList.length && bestD <= maxSnapSec + 1e-9) {
      out.push({ time: best, snapped: true, deltaSec: bgR3(best - t) });
    } else {
      out.push({ time: t, snapped: false, deltaSec: 0 });
    }
  }
  return out;
}

// =====================================================================
// S38-B (task-77) - Beat-synced cutting GUI: pure session helpers.
// Extracted from the GUI (renderer/js/app.js) so the snap-preview row
// math and the montage beat-coverage math are unit-tested hermetically
// (tests/beatsync.test.mjs) without a DOM. Same contract family as
// beatGrid/snapTimesToBeats above: pure, deterministic, junk-tolerant
// (never throws), inputs never mutated.
// =====================================================================

/**
 * Snap preview rows for clip boundaries (the 🥁 Snap cuts to beats dialog).
 *
 * Each clip contributes ONE boundary: its start (the cut point). Times are
 * fed through snapTimesToBeats, so the rows carry the engine's exact
 * semantics (maxSnapSec radius, ties -> earlier beat, ms-rounded deltas).
 *
 * @param {Array<{id:string, start:number}>} clips  any order; entries
 *        without a string id or a finite start are dropped
 * @param {{beats:number[]}|number[]} grid  beatGrid() result OR a bare array
 * @param {object} [opts]  snapTimesToBeats opts ({maxSnapSec})
 * @returns {Array<{clipId:string, time:number, newTime:number, snapped:boolean, deltaSec:number}>}
 *          sorted by the ORIGINAL start (the preview list order);
 *          newTime = time + deltaSec (the time the clip would move to).
 *          Empty input -> [].
 */
export function snapClipBoundaries(clips, grid, opts = {}) {
  const valid = [];
  for (const cRaw of Array.isArray(clips) ? clips : []) {
    if (!cRaw || typeof cRaw !== 'object') continue;
    if (typeof cRaw.id !== 'string' || !cRaw.id) continue;
    const start = Number(cRaw.start);
    if (!Number.isFinite(start)) continue;
    valid.push({ id: cRaw.id, start });
  }
  valid.sort((a, b) => a.start - b.start);
  const snapped = snapTimesToBeats(valid.map(c => c.start), grid, opts);
  return valid.map((c, i) => {
    const s = snapped[i] || { time: c.start, snapped: false, deltaSec: 0 };
    return {
      clipId: c.id,
      time: c.start,
      newTime: bgR3(c.start + s.deltaSec),
      snapped: !!s.snapped,
      deltaSec: s.deltaSec
    };
  });
}

/**
 * Beat coverage of a montage plan (the ⚡ Auto-montage to beat preview).
 *
 * A plan's CUT of clip k is its visible end: start + duration minus the
 * outgoing transition overlap (the exact quantity montageToBeats lands on
 * beats - see tests/beatsync.test.mjs section 5). A cut counts as "on a
 * beat" when some beat lies within toleranceSec. The last clip carries no
 * transition, so its raw end is used as the cut.
 *
 * @param {{clips?:Array}} plan  planMontage/montageToBeats output
 * @param {{beats:number[]}|number[]} beats  grid result OR bare array
 * @param {object} [opts]
 * @param {number} [opts.toleranceSec=0.01]  match radius (clamped 0..1)
 * @returns {{cuts:number, onBeat:number, beatCount:number, coverage:number}}
 *          coverage = onBeat / cuts rounded to 3 decimals (0 when there are
 *          no cuts). Junk plans/beats degrade to zeros, never throw.
 */
export function beatCoverage(plan, beats, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  let tol = Number(o.toleranceSec);
  if (!Number.isFinite(tol) || tol < 0) tol = 0.01;
  tol = Math.min(1, tol);

  const rawBeats = Array.isArray(beats) ? beats
    : (beats && typeof beats === 'object' && Array.isArray(beats.beats)) ? beats.beats : [];
  const beatList = [];
  for (const b of rawBeats) {
    const x = Number(b);
    if (Number.isFinite(x)) beatList.push(x);
  }
  beatList.sort((a, b) => a - b);

  const clips = (plan && typeof plan === 'object' && Array.isArray(plan.clips)) ? plan.clips : [];
  let cuts = 0;
  let onBeat = 0;
  for (const c of clips) {
    if (!c || typeof c !== 'object') continue;
    const start = Number(c.start);
    const dur = Number(c.duration);
    if (!Number.isFinite(start) || !Number.isFinite(dur)) continue;
    const tr = (c.transition && typeof c.transition === 'object') ? Number(c.transition.duration) : NaN;
    // cut = visible end; the overlap only subtracts for a real transition
    const cut = Number.isFinite(tr) && tr > 0 ? start + dur - tr : start + dur;
    cuts++;
    if (beatList.length && beatList.some(b => Math.abs(b - cut) <= tol + 1e-9)) onBeat++;
  }
  const coverage = cuts > 0 ? Math.round((onBeat / cuts) * 1000) / 1000 : 0;
  return { cuts, onBeat, beatCount: beatList.length, coverage };
}
