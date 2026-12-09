// renderer/js/multicam.js - Multicam & Sync engine (Sprint 13).
// Pure ESM; the only imports are beat.js (energyEnvelope) and util.js (uid),
// both dependency-free - safe in the browser renderer AND the headless CLI
// (cli.mjs loads the core via NOVACUT_CORE) and unit-testable in node --test.
//
// FEATURE MAP
//   correlationSync()        waveform sync of two audio inputs by energy-envelope
//                            cross-correlation -> relative offset + confidence
//   planAngleSwitches()      live-cut switch plan over [0, duration] (fixed-interval
//                            rotation, optionally snapped to scene boundaries)
//   flattenMulticamPlan()    switch plan -> per-clip trim/offset ops (pure math;
//                            the GUI/CLI applies them through the store mutators)
//   normalizeMulticamGroup() untrusted-input repair for one project.multicamGroups
//                            entry (validate.js calls this per group on load)
//   audioEnergyPlan()        S33-A: audio-energy auto-switch plan (windowed
//                            RMS loudest-angle-wins + hysteresis + silence floor)
//   driftCorrection()        S33-A: refine stored angle offsets by re-running
//                            correlationSync against the reference angle
//
// DATA MODEL (project.multicamGroups; normalized by validate.js on load)
//   group = { id, name, angles: [{ clipId, offsetSec }], switches: [{ start, end, angleIndex }] }
//     angles      - the group's camera angles, in rotation order. clipId must
//                   exist in the project and belong to AT MOST ONE group (the
//                   store APIs and validate.js both enforce this). offsetSec is
//                   the correlationSync result for that angle vs the group
//                   reference (angle 0): positive = that angle's recording was
//                   DELAYED offsetSec seconds relative to the reference.
//     switches    - [{ start, end, angleIndex }] program-timeline windows in
//                   seconds; angleIndex positions into group.angles AFTER
//                   normalization. Windows are laid out back-to-back by
//                   flattenMulticamPlan (gaps collapse).
//
// PCM CONTRACT (how samples reach correlationSync - same as beat.js/wordtiming.js)
//   app.js getWordAudio()/analyseBeats decode media through the /__media/ URLs
//   (fetch -> WebAudio decodeAudioData -> mono mixdown) and hand the result to
//   the DSP modules as { samples: Float32Array (mono), sampleRate: number }.
//   correlationSync receives exactly that shape: sample i maps to time
//   i / sampleRate seconds. The caller fetches/decodes/slices; this module
//   never touches files, the DOM or node: APIs.
//
// SYNC ALGORITHM (correlationSync) - all steps deterministic:
//   1. integer decimation: each input is block-AVERAGED down toward a common
//      target rate (min(otherRate, 8000 Hz)) with whole-sample factors only -
//      no interpolation, no deps. 8 kHz keeps the speech energy band intact and
//      bounds the work for long recordings; the trailing partial block is
//      dropped. Rates after decimation may still differ slightly (e.g.
//      44.1k/5 = 8820 vs 48k/6 = 8000), so...
//   2. ...the RMS energy envelopes are computed with beat.js energyEnvelope
//      (50% overlap, hop = frameSec * rate samples) at each signal's own rate
//      and then linearly resampled onto a SHARED grid with exactly frameSec
//      spacing, so lag indices mean the same seconds for both inputs.
//      Envelope decimation to ~1s windows was evaluated and NOT needed: at the
//      default frameSec the correlation of a 60s podcast completes in tens of
//      milliseconds (see tests/multicam.test.mjs speed test) and coarser
//      envelopes would break the +-0.05s offset requirement.
//   3. normalized cross-correlation per lag (per-lag mean removal + unit
//      normalization, so partial overlaps stay comparable); lags with less
//      than max(8 frames, 25% of the shorter envelope) of overlap are skipped
//      (unreliable, excluded from peak AND mean).
//   4. peak lag -> offsetSec with parabolic (sub-frame) interpolation around
//      the grid peak. offsetSec sign: B relative to A - positive means B is
//      DELAYED (B(t) ~= A(t - offsetSec)); negative means B leads A.
//   5. confidence = peak correlation / mean |correlation| over the valid lags,
//      clamped 0..1. ok additionally requires the peak to be UNAMBIGUOUS: no
//      valid lag outside a +-0.3s guard band around the peak may reach 60% of
//      it (flat/periodic landscapes fail here even when the ratio looks good;
//      measured margins in the SYNC_AMBIGUITY_RATIO comment).
//   Empty/short/silent/junk inputs never throw: they return
//   { offsetSec: 0, confidence: 0, ok: false }.

import { energyEnvelope } from './beat.js';
import { uid } from './util.js';

// ---------- limits + caps (untrusted-input policy; mirrors validate.js LIMITS) ----------
export const MULTICAM_MAX_GROUPS = 16;       // validate.js truncates the array
export const MULTICAM_MAX_ANGLES = 32;       // per group
export const MULTICAM_MAX_SWITCHES = 1000;   // per group
export const MULTICAM_MAX_OFFSET_SEC = 300;  // sync offsets live within +-5 min
export const MULTICAM_NAME_MAX = 120;        // same cap as project/marker labels
export const MULTICAM_ID_MAX = 64;
export const MULTICAM_CLIP_ID_MAX = 128;

const SYNC_DEFAULTS = { maxOffsetSec: 30, frameSec: 0.02, minConfidence: 0.3 };
const SYNC_TARGET_RATE = 8000;        // decimate toward this energy-envelope rate
const SYNC_MAX_OFFSET_CAP = 600;      // sanity cap on maxOffsetSec
const SYNC_MIN_FRAMES = 8;            // shorter envelopes cannot be correlated
const SYNC_MIN_OVERLAP_FRAMES = 8;
const SYNC_GUARD_SEC = 0.3;           // ambiguity guard band around the peak
// Sidelobe gate: a valid lag outside the guard band must stay below peak *
// ratio or the peak counts as ambiguous. Measured on 30s synthetic bursts
// (tests/.tmp probes): same-content secondaries sit at <= ~0.41 x peak,
// different-content at >= ~0.82 x peak - 0.6 splits them with margin.
const SYNC_AMBIGUITY_RATIO = 0.6;

const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// r3 (millisecond) output rounding for times/confidences; -0 normalises to 0.
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };
// r6 rounding for plan math (autocut.js precedent).
const r6 = (x) => { const r = Math.round(x * 1e6) / 1e6; return r === 0 ? 0 : r; };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const EPS = 1e-9;

// Float32Array passes through; plain arrays are converted element-wise with
// non-finite entries zeroed (junk never throws, never poisons the RMS sums).
function toSamples(v) {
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

// Integer decimation by whole-sample block averaging toward `target` Hz.
// k = floor(rate / target); the trailing partial block is dropped. Returns the
// (possibly unchanged) samples plus the EFFECTIVE rate (rate / k), which may
// still differ between inputs - the envelope grid resampling below reconciles.
function decimateTo(samples, rate, target) {
  const k = Math.max(1, Math.floor(rate / target));
  if (k === 1) return { data: samples, rate };
  const n = Math.floor(samples.length / k);
  if (n < 2) return { data: samples, rate }; // too short to decimate meaningfully
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const from = i * k;
    for (let j = 0; j < k; j++) s += samples[from + j];
    out[i] = s / k;
  }
  return { data: out, rate: rate / k };
}

// RMS energy envelope at a frameSec time quantum via beat.js energyEnvelope
// (50% overlap: frame = 2 * hop, the beat.js default ratio). beat.js clamps
// frame >= 64 / hop >= 32 samples internally, so very low rates coarsen.
function envelopeAt(samples, rate, frameSec) {
  const hop = Math.max(32, Math.round(frameSec * rate));
  const frame = Math.max(64, hop * 2);
  const { env } = energyEnvelope(samples, rate, { frameSize: frame, hopSize: hop });
  return { env, stepSec: hop / rate }; // envelope index i ~ time i * stepSec
}

// Linear resample of one envelope onto `count` grid points spaced frameSec.
function resampleEnvelope(env, stepSec, frameSec, count) {
  const out = new Array(count);
  const last = env.length - 1;
  for (let g = 0; g < count; g++) {
    const x = (g * frameSec) / stepSec;
    const i0 = Math.min(last, Math.floor(x));
    const i1 = Math.min(last, i0 + 1);
    const f = x - Math.floor(x);
    out[g] = env[i0] * (1 - f) + env[i1] * f;
  }
  return out;
}

// ---------- 1. waveform sync ----------
// See the SYNC ALGORITHM header. Never throws on junk: every failure path
// returns { offsetSec: 0, confidence: 0, ok: false } (the argument is read
// INSIDE the try so even correlationSync(null) degrades gracefully).
export function correlationSync(args = {}, opts = {}) {
  const fail = { offsetSec: 0, confidence: 0, ok: false };
  try {
    const { samplesA, sampleRateA, samplesB, sampleRateB } =
      (args && typeof args === 'object') ? args : {};
    const a = toSamples(samplesA);
    const b = toSamples(samplesB);
    const srA = Number(sampleRateA);
    const srB = Number(sampleRateB);
    if (!a || !b || !a.length || !b.length) return fail;
    if (!Number.isFinite(srA) || srA <= 0 || !Number.isFinite(srB) || srB <= 0) return fail;

    const frameSecRaw = Number(opts.frameSec);
    const frameSec = Number.isFinite(frameSecRaw) && frameSecRaw > 0
      ? clampNum(frameSecRaw, 0.005, 0.5) : SYNC_DEFAULTS.frameSec;
    const maxOffRaw = Number(opts.maxOffsetSec);
    const maxOffsetSec = Number.isFinite(maxOffRaw) && maxOffRaw > 0
      ? Math.min(maxOffRaw, SYNC_MAX_OFFSET_CAP) : SYNC_DEFAULTS.maxOffsetSec;
    const minConfRaw = Number(opts.minConfidence);
    const minConfidence = Number.isFinite(minConfRaw)
      ? clampNum(minConfRaw, 0, 1) : SYNC_DEFAULTS.minConfidence;

    // 1. decimate toward a common target rate (block averaging, integer factors)
    const target = Math.min(srA, srB, SYNC_TARGET_RATE);
    const da = decimateTo(a, srA, target);
    const db = decimateTo(b, srB, target);

    // 2. energy envelopes on each signal's own time quantum
    const ea = envelopeAt(da.data, da.rate, frameSec);
    const eb = envelopeAt(db.data, db.rate, frameSec);
    if (ea.env.length < SYNC_MIN_FRAMES || eb.env.length < SYNC_MIN_FRAMES) return fail;

    // 3. shared grid: exactly frameSec spacing, covering both envelopes
    const covA = ea.env.length * ea.stepSec;
    const covB = eb.env.length * eb.stepSec;
    const count = Math.floor(Math.min(covA, covB) / frameSec);
    if (count < SYNC_MIN_FRAMES) return fail;
    const gridA = resampleEnvelope(ea.env, ea.stepSec, frameSec, count);
    const gridB = resampleEnvelope(eb.env, eb.stepSec, frameSec, count);

    // 4. normalized cross-correlation over the lag grid (frames of frameSec).
    //    corr(L) compares gridA[i] with gridB[i + L]: a peak at L = +D means
    //    B's content at time t + D matches A's at time t -> B DELAYED by D.
    const maxLag = Math.floor(maxOffsetSec / frameSec);
    const minOverlap = Math.max(SYNC_MIN_OVERLAP_FRAMES, Math.floor(count * 0.25));
    const lags = new Array(2 * maxLag + 1).fill(null);
    for (let li = 0; li < lags.length; li++) {
      const L = li - maxLag;
      const iLo = Math.max(0, -L);
      const iHi = Math.min(count, count - L);
      const overlap = iHi - iLo;
      if (overlap < minOverlap) continue; // unreliable partial overlap: skip
      let sp = 0, sa = 0, sb = 0, sxa = 0, sxb = 0;
      for (let i = iLo; i < iHi; i++) {
        const x = gridA[i], y = gridB[i + L];
        sp += x * y; sa += x * x; sb += y * y; sxa += x; sxb += y;
      }
      const ma = sxa / overlap, mb = sxb / overlap;
      const cov = sp / overlap - ma * mb;
      const va = sa / overlap - ma * ma;
      const vb = sb / overlap - mb * mb;
      let c = 0;
      if (va > 1e-12 && vb > 1e-12) c = cov / Math.sqrt(va * vb);
      lags[li] = Number.isFinite(c) ? c : 0;
    }

    // 5. peak (first maximum wins - deterministic) + parabolic refinement
    let best = -Infinity, bestLi = -1;
    for (let li = 0; li < lags.length; li++) {
      const c = lags[li];
      if (c !== null && c > best) { best = c; bestLi = li; }
    }
    if (bestLi < 0) return fail; // no valid lag at all
    let refinedLi = bestLi;
    if (bestLi > 0 && bestLi < lags.length - 1) {
      const c0 = lags[bestLi - 1], c1 = lags[bestLi], c2 = lags[bestLi + 1];
      if (c0 !== null && c2 !== null) {
        const denom = c0 - 2 * c1 + c2;
        if (denom < -1e-12) { // concave (a true local max): vertex offset
          let delta = 0.5 * (c0 - c2) / denom;
          if (!Number.isFinite(delta)) delta = 0;
          refinedLi = bestLi + clampNum(delta, -1, 1);
        }
      }
    }

    // 6. confidence + ambiguity
    let sumAbs = 0, valid = 0;
    for (const c of lags) {
      if (c !== null) { sumAbs += Math.abs(c); valid++; }
    }
    const meanAbs = valid ? sumAbs / valid : 0;
    let confidence = meanAbs > 1e-12 ? best / meanAbs : (best > 0 ? 1 : 0);
    confidence = clampNum(confidence, 0, 1);
    const guard = Math.max(2, Math.round(SYNC_GUARD_SEC / frameSec));
    let second = -Infinity;
    for (let li = 0; li < lags.length; li++) {
      const c = lags[li];
      if (c === null || Math.abs(li - bestLi) <= guard) continue;
      if (c > second) second = c;
    }
    const ambiguous = !(best > 0)
      || (second !== -Infinity && second >= best * SYNC_AMBIGUITY_RATIO);
    const ok = confidence >= minConfidence && !ambiguous;
    if (!ok) return { offsetSec: r3((bestLi - maxLag) * frameSec), confidence: r3(confidence), ok: false };

    return {
      offsetSec: r3((refinedLi - maxLag) * frameSec),
      confidence: r3(confidence),
      ok: true
    };
  } catch (e) {
    return fail; // never throws, whatever the input
  }
}

// ---------- 2. live-cut switch planning ----------
// Deterministic plan over [0, duration]: [{ start, end, angleIndex }].
//   - no boundaries: fixed-interval rotation - window k is
//     [k*intervalSec, (k+1)*intervalSec) with angleIndex = k % angleCount;
//     the last segment ends at duration.
//   - boundaries (scene-change times): each grid cut SNAPS to the nearest
//     boundary when one lies within half an interval of it (ties -> the
//     earlier boundary); grid cuts with no nearby boundary stay put. Two
//     intervals snapping to the same boundary collapse into one cut.
// Throws on invalid geometry (angleCount not an integer >= 1, duration not a
// positive finite number) - planners fail loudly, normalizers repair quietly.
export function planAngleSwitches({ angles, duration } = {}, opts = {}) {
  const angleCount = Number(angles);
  if (!Number.isInteger(angleCount) || angleCount < 1) {
    throw new Error(`planAngleSwitches: angleCount must be an integer >= 1 (got ${String(angles == null ? 'null' : angles).slice(0, 20)})`);
  }
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) {
    throw new Error('planAngleSwitches: duration must be a positive finite number');
  }
  const intervalRaw = Number(opts.intervalSec);
  const intervalSec = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : 8;

  // natural grid cuts, strictly inside (0, duration), index-based (no drift)
  const nIntervals = Math.max(1, Math.ceil(dur / intervalSec - EPS));
  const cuts = [];
  for (let k = 1; k < nIntervals; k++) cuts.push(k * intervalSec);

  // valid, deduped, sorted boundaries strictly inside (0, duration)
  const bounds = [];
  if (Array.isArray(opts.boundaries)) {
    const seen = new Set();
    for (const bRaw of opts.boundaries) {
      const b = Number(bRaw);
      if (!Number.isFinite(b) || b <= EPS || b >= dur - EPS) continue;
      const key = Math.round(b * 1000);
      if (seen.has(key)) continue;
      seen.add(key);
      bounds.push(b);
    }
    bounds.sort((x, y) => x - y);
  }

  // snap each grid cut to the nearest boundary within half an interval
  const half = intervalSec / 2 + EPS;
  const snapped = [];
  for (const c of cuts) {
    let pick = c;
    if (bounds.length) {
      let bestB = null, bestD = Infinity;
      for (const b of bounds) { // ascending: strict < keeps the earlier on ties
        const d = Math.abs(b - c);
        if (d < bestD) { bestD = d; bestB = b; }
      }
      if (bestB !== null && bestD <= half) pick = bestB;
    }
    snapped.push(pick);
  }
  // snapping can only move cuts by <= half an interval, so `snapped` stays
  // non-decreasing; collapse duplicates (two intervals -> same boundary)
  const dedup = [];
  for (const c of snapped) {
    if (!dedup.length || c - dedup[dedup.length - 1] > 1e-6) dedup.push(c);
  }

  const edges = [0, ...dedup, dur];
  const out = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const s = r3(edges[i]), e = r3(edges[i + 1]);
    if (!(e > s)) continue; // ms-degenerate segment: drop it
    out.push({ start: s, end: e, angleIndex: i % angleCount });
  }
  return out;
}

// ---------- 3. flatten a switch plan to single-timeline ops ----------
// Input: one normalized group ({ angles, switches }) + the project's clips
// (array of { id, start, inPoint, duration, speed } - anything else is ignored).
// Output: { ops: [{ clipId, start, inPoint, duration }], warnings }.
//
// SEMANTICS (tape-pause model - documented because it drives every number):
//   - The switch windows are laid out BACK-TO-BACK from program time 0 (gaps
//     between windows collapse; the plan IS the new program).
//   - Each angle's tape is read CONTIGUOUSLY from (inPoint + offsetSec *
//     speed), advancing ONLY while that angle is active. A window where
//     another angle plays does not consume the angle's source - its footage
//     simply resumes where it paused ("gaps between windows of the same angle
//     are collapsed"). The original clip.start placement is deliberately NOT
//     part of the mapping (flatten re-bases everything to the switch plan); a
//     placement that does not cover a window only raises a warning.
//   - offsetSec sign (correlationSync convention): positive = the angle's
//     recording was delayed, so its tape is read offsetSec * speed seconds
//     LATER in the source to align with the reference angle.
//   - Clip semantics mirror store.js/autocut.js: start/duration are TIMELINE
//     seconds, inPoint is SOURCE seconds, used source range =
//     [inPoint, inPoint + duration * speed]. speed != 1 is honoured: a window
//     of d timeline seconds consumes d * speed source seconds.
//   - Ops are fragment-style like autocut: several ops may share one clipId
//     (in program order); consecutive same-angle windows that land contiguously
//     on the new timeline are merged into ONE op. Clips not in the group get
//     no ops (left untouched). Windows whose angle runs out of source are
//     trimmed (warning) or dropped (warning). PURE: inputs never mutated.
export function flattenMulticamPlan({ group, clips, opts } = {}) {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  // `opts` is reserved for future tolerance knobs; nothing consumes it yet.
  void opts;

  // ---- angles ----
  const angles = [];
  const angleSeen = new Set();
  const rawAngles = isObj(group) && Array.isArray(group.angles) ? group.angles : [];
  for (const a of rawAngles) {
    if (!isObj(a)) { warn('dropped a non-object angle entry.'); continue; }
    const clipId = typeof a.clipId === 'string' ? a.clipId.trim() : '';
    if (!clipId) { warn('dropped an angle without a clip id.'); continue; }
    if (angleSeen.has(clipId)) { warn(`dropped duplicate angle clip "${clipId}".`); continue; }
    angleSeen.add(clipId);
    let off = Number(a.offsetSec);
    if (!Number.isFinite(off)) {
      warn(`angle "${clipId}": offsetSec ${String(a.offsetSec == null ? 'null' : String(a.offsetSec).slice(0, 20))} is not finite; using 0.`);
      off = 0;
    }
    angles.push({ clipId, offsetSec: clampNum(off, -MULTICAM_MAX_OFFSET_SEC, MULTICAM_MAX_OFFSET_SEC) });
  }
  if (!angles.length) {
    warn('group has no valid angles; nothing to flatten.');
    return { ops: [], warnings };
  }

  // ---- clips (first id wins; duplicates warned) ----
  const clipById = new Map();
  for (const c of Array.isArray(clips) ? clips : []) {
    if (!isObj(c) || typeof c.id !== 'string' || !c.id.trim()) continue;
    if (clipById.has(c.id)) { warn(`duplicate clip id "${c.id}" in clips input; first entry kept.`); continue; }
    clipById.set(c.id, c);
  }

  // ---- switches (planAngleSwitches shape) ----
  const rawSwitches = isObj(group) && Array.isArray(group.switches) ? group.switches : [];
  const windows = [];
  rawSwitches.forEach((s, i) => {
    if (!isObj(s)) { warn(`dropped switch #${i}: not an object.`); return; }
    const start = Number(s.start), end = Number(s.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) { warn(`dropped switch #${i}: non-finite times.`); return; }
    if (!(end > start)) { warn(`dropped switch #${i}: end must be after start.`); return; }
    const idx = Number(s.angleIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= angles.length) {
      warn(`dropped switch #${i}: angleIndex ${String(s.angleIndex == null ? 'null' : String(s.angleIndex).slice(0, 20))} out of range (0..${angles.length - 1}).`);
      return;
    }
    let st = start;
    if (st < 0) { warn(`switch #${i}: negative start ${st} clamped to 0.`); st = 0; }
    if (!(end > st)) { warn(`dropped switch #${i}: end must be after start.`); return; }
    windows.push({ start: st, end, angleIndex: idx, order: i });
  });
  windows.sort((a, b) => (a.start - b.start) || (a.order - b.order)); // stable, deterministic
  if (!windows.length) {
    warn('group has no valid switch windows; nothing to flatten.');
    return { ops: [], warnings };
  }

  // ---- per-angle tape cursors (offset-compensated source read points) ----
  const cursorByAngle = new Array(angles.length).fill(0);
  const clipIssue = new Array(angles.length).fill(null); // first fatal problem per angle
  for (let k = 0; k < angles.length; k++) {
    const clip = clipById.get(angles[k].clipId);
    if (!clip) { clipIssue[k] = `missing`; continue; }
    const inPoint = Number(clip.inPoint);
    const speed = Number(clip.speed);
    const duration = Number(clip.duration);
    if (!Number.isFinite(inPoint) || inPoint < 0 || !Number.isFinite(speed) || speed <= 0 || !Number.isFinite(duration) || duration <= 0) {
      clipIssue[k] = 'invalid';
      continue;
    }
    let cursor = inPoint + angles[k].offsetSec * speed;
    if (cursor < 0) {
      warn(`angle "${angles[k].clipId}": offset ${angles[k].offsetSec}s reads before the clip inPoint; clamped to ${inPoint}s.`);
      cursor = inPoint;
    }
    cursorByAngle[k] = cursor;
  }

  // ---- walk the windows: program layout + tape consumption ----
  const records = []; // { clipId, start, inPoint, duration } (unrounded)
  let cursor = 0; // new program timeline: windows play back-to-back from 0
  for (const w of windows) {
    const k = w.angleIndex;
    let d = w.end - w.start;
    if (clipIssue[k] === 'missing') {
      warn(`window [${r3(w.start)}, ${r3(w.end)}]s: angle clip "${angles[k].clipId}" is not in the project; dropped.`);
      continue;
    }
    if (clipIssue[k] === 'invalid') {
      warn(`window [${r3(w.start)}, ${r3(w.end)}]s: angle clip "${angles[k].clipId}" has invalid timing fields; dropped.`);
      continue;
    }
    const clip = clipById.get(angles[k].clipId);
    const speed = Number(clip.speed);
    const inPoint = Number(clip.inPoint);
    const clipStart = Number(clip.start);
    const clipDuration = Number(clip.duration);
    const clipSrcEnd = inPoint + clipDuration * speed;
    // placement coverage is advisory in the tape model (flatten re-bases to
    // the switch plan), but a clip that never sat over the window surprises
    // the user - surface it.
    if (Number.isFinite(clipStart) && Number.isFinite(clipDuration)
      && !(clipStart <= w.start + 1e-6 && clipStart + clipDuration >= w.end - 1e-6)) {
      warn(`window [${r3(w.start)}, ${r3(w.end)}]s: angle clip "${angles[k].clipId}" (timeline [${r3(clipStart)}, ${r3(clipStart + clipDuration)}]s) does not cover it on the program track.`);
    }
    const srcStart = cursorByAngle[k];
    let srcLen = d * speed;
    if (srcStart >= clipSrcEnd - EPS) {
      warn(`window [${r3(w.start)}, ${r3(w.end)}]s: angle "${angles[k].clipId}" has no source left; dropped.`);
      continue;
    }
    if (srcStart + srcLen > clipSrcEnd + EPS) {
      warn(`window [${r3(w.start)}, ${r3(w.end)}]s: angle "${angles[k].clipId}" runs out of source; trimmed.`);
      d = (clipSrcEnd - srcStart) / speed;
      srcLen = d * speed;
      if (d <= EPS) continue;
    }
    records.push({ clipId: angles[k].clipId, start: cursor, inPoint: srcStart, duration: d });
    cursorByAngle[k] += srcLen;
    cursor += d;
  }

  // ---- merge contiguous same-clip records into single ops ----
  records.sort((a, b) => (a.start - b.start) || (String(a.clipId) < String(b.clipId) ? -1 : String(a.clipId) > String(b.clipId) ? 1 : 0));
  const merged = [];
  for (const rec of records) {
    const last = merged[merged.length - 1];
    if (last && last.clipId === rec.clipId && Math.abs(rec.start - (last.start + last.duration)) < 1e-6) {
      last.duration += rec.duration; // source contiguity is guaranteed by the cursor walk
      continue;
    }
    merged.push({ ...rec });
  }
  const ops = merged.map(op => ({
    clipId: op.clipId,
    start: r6(op.start),
    inPoint: r6(op.inPoint),
    duration: r6(op.duration)
  }));
  return { ops, warnings };
}

// ---------- 4. untrusted-input normalization for one group ----------
// Repair/drop rules (validate.js calls this per entry on project load and
// prefixes the messages):
//   - id: trimmed string <= MULTICAM_ID_MAX; missing -> generated (uid) + warning
//   - name: trimmed string <= MULTICAM_NAME_MAX; missing -> 'Multicam' (silent,
//     track-name precedent)
//   - angles: non-object / clipId-less / duplicate / dangling (opts.knownClipIds)
//     entries dropped with warnings; offsetSec non-finite -> 0, beyond
//     +-MULTICAM_MAX_OFFSET_SEC -> clamped (warnings); list capped at
//     MULTICAM_MAX_ANGLES. Returns fresh objects; the input is never mutated.
//   - switches: planAngleSwitches shape - non-finite times / end <= start /
//     out-of-range angleIndex dropped with warnings; negative start clamped to
//     0; sorted by start; capped at MULTICAM_MAX_SWITCHES.
// NOTE: id generation uses uid() (Date.now + random, house precedent:
// validate.js ensureId), so two calls on an id-less group differ by id only.
export function normalizeMulticamGroup(group, opts = {}) {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const src = isObj(group) ? group : null;
  if (!src) warn('group is not an object; treated as empty.');

  let id = src && typeof src.id === 'string' ? src.id.trim().slice(0, MULTICAM_ID_MAX) : '';
  if (!id) {
    id = `mcam_${uid()}`;
    warn(`generated a missing group id (${id}).`);
  }
  let name = src && typeof src.name === 'string' ? src.name.trim().slice(0, MULTICAM_NAME_MAX) : '';
  if (!name) name = 'Multicam';

  const known = opts && opts.knownClipIds instanceof Set ? opts.knownClipIds
    : (opts && Array.isArray(opts.knownClipIds) ? new Set(opts.knownClipIds) : null);

  const angles = [];
  const seen = new Set();
  const rawAngles = src && Array.isArray(src.angles) ? src.angles : null;
  if (src && src.angles !== undefined && !Array.isArray(src.angles)) warn('angles is not an array; ignored.');
  for (const a of rawAngles || []) {
    if (angles.length >= MULTICAM_MAX_ANGLES) {
      warn(`angle list truncated to ${MULTICAM_MAX_ANGLES} entries.`);
      break;
    }
    if (!isObj(a)) { warn('dropped a non-object angle.'); continue; }
    const clipId = typeof a.clipId === 'string' ? a.clipId.trim().slice(0, MULTICAM_CLIP_ID_MAX) : '';
    if (!clipId) { warn('dropped an angle without a clip id.'); continue; }
    if (seen.has(clipId)) { warn(`dropped duplicate angle clip "${clipId}".`); continue; }
    if (known && !known.has(clipId)) { warn(`dropped dangling angle clip "${clipId}" (not in the project).`); continue; }
    seen.add(clipId);
    let off = Number(a.offsetSec);
    if (!Number.isFinite(off)) {
      warn(`angle "${clipId}": offsetSec ${String(a.offsetSec == null ? 'null' : String(a.offsetSec).slice(0, 20))} is not finite; using 0.`);
      off = 0;
    }
    if (off > MULTICAM_MAX_OFFSET_SEC || off < -MULTICAM_MAX_OFFSET_SEC) {
      const cl = clampNum(off, -MULTICAM_MAX_OFFSET_SEC, MULTICAM_MAX_OFFSET_SEC);
      warn(`angle "${clipId}": offset ${off}s clamped to ${cl}s.`);
      off = cl;
    }
    angles.push({ clipId, offsetSec: off });
  }

  const switches = [];
  const rawSwitches = src && Array.isArray(src.switches) ? src.switches : null;
  if (src && src.switches !== undefined && !Array.isArray(src.switches)) warn('switches is not an array; ignored.');
  for (const s of rawSwitches || []) {
    if (switches.length >= MULTICAM_MAX_SWITCHES) {
      warn(`switch list truncated to ${MULTICAM_MAX_SWITCHES} entries.`);
      break;
    }
    if (!isObj(s)) { warn('dropped a non-object switch.'); continue; }
    const start = Number(s.start), end = Number(s.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) { warn('dropped a switch with non-finite times.'); continue; }
    let st = start;
    if (st < 0) { warn(`switch at ${st}s: negative start clamped to 0.`); st = 0; }
    if (!(end > st)) { warn('dropped a switch whose end is not after its start.'); continue; }
    const idx = Number(s.angleIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= angles.length) {
      warn(`dropped switch at ${r3(st)}s: angleIndex out of range (0..${Math.max(0, angles.length - 1)}).`);
      continue;
    }
    switches.push({ start: r3(st), end: r3(end), angleIndex: idx });
  }
  switches.sort((a, b) => a.start - b.start); // stable: equal starts keep order

  return { group: { id, name, angles, switches }, warnings };
}

// =====================================================================
// S13-B (task-33) - GUI-side additions. The engine above is shipped and
// tested; everything appended here is what the Multicam dialog (app.js)
// and the timeline overlay (timeline.js) need ON TOP of it. Two kinds:
//   5. pure UI-math helpers - DOM-free, node --test unit-testable
//   6. the switch-preview session cache - module-local, mirrors the
//      scenes.js module-Map pattern (session-only, never serialized)
// =====================================================================

// ---------- 5. pure GUI helpers (S13-B) ----------

// Pastel palette for group colors (timeline badge/edge, ruler preview
// ticks, dialog card accents). Deterministic by the group's position
// index in project.multicamGroups - no randomness, no serialization.
const GROUP_COLORS = [
  '#FF5C93', // pink
  '#6FB3F2', // sky
  '#5ED3B4', // mint
  '#FFC94D', // butter
  '#B79BFF', // lavender
  '#FF8FC7', // blush
  '#4FC3A1', // deep mint
  '#FFA94D'  // apricot
];

// Badge letter for an angle index: 0 -> 'A' ... 25 -> 'Z'; indices past
// the alphabet fall back to the decimal number (1-based, 26 -> '27'), so
// all MULTICAM_MAX_ANGLES entries stay distinguishable. Junk -> '?':
// null/undefined/empty/boolean read '?', numbers coerce like the rest of
// the module (Number(), so '3' behaves like 3), everything else (non-
// integer, negative) is '?'. The GUI only ever passes real indices.
export function angleBadgeLabel(index) {
  const raw = typeof index === 'string' ? index.trim() : index;
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return '?';
  const i = Number(raw);
  if (!Number.isInteger(i) || i < 0) return '?';
  if (i < 26) return String.fromCharCode(65 + i);
  return String(i + 1);
}

// Deterministic group color by position index (see GROUP_COLORS). Indices
// wrap modulo the palette length; non-integer/negative indices fold to 0.
// Always a valid '#rrggbb' literal - safe for canvas fills and CSS.
export function groupColor(index) {
  const i = Number(index);
  const k = Number.isInteger(i) && i >= 0 ? i : 0;
  return GROUP_COLORS[k % GROUP_COLORS.length];
}

// Program duration for the switch planner, in timeline seconds: the latest
// end (start + duration) across the group's angle clips. Clips that are
// missing, or whose span is not finite/positive, are ignored; 0 when the
// group has no usable angle (the GUI treats <= 0 as "nothing to plan" and
// never reaches planAngleSwitches, which THROWS on duration <= 0).
// clips: array of { id, start, duration } (anything else ignored). Pure.
export function planDurationForGroup(group, clips) {
  const ids = new Set();
  const rawAngles = isObj(group) && Array.isArray(group.angles) ? group.angles : [];
  for (const a of rawAngles) {
    if (!isObj(a)) continue;
    const clipId = typeof a.clipId === 'string' ? a.clipId.trim() : '';
    if (clipId) ids.add(clipId);
  }
  if (!ids.size) return 0;
  let max = 0;
  for (const c of Array.isArray(clips) ? clips : []) {
    if (!isObj(c) || typeof c.id !== 'string' || !ids.has(c.id)) continue;
    const start = Number(c.start), dur = Number(c.duration);
    if (!Number.isFinite(start) || !Number.isFinite(dur)) continue;
    const end = start + dur;
    if (Number.isFinite(end) && end > max) max = end;
  }
  return r6(max);
}

// Snap boundaries for the group's plan, in TIMELINE seconds: every scene
// change of every angle clip's media, mapped through that clip's timeline
// placement - start + (t - inPoint) / speed, the exact mapping the Auto
// Cut stripes and scene ticks use (timeline.js). scenesByMedia is the
// scenes.js session-cache shape { mediaId: [{ time, score }] }, passed in
// by the GUI so this module stays import-free of scenes.js (header
// contract: beat.js + util.js only). Entries with non-finite times drop;
// out-of-range filtering is planAngleSwitches' job (it drops anything
// outside (0, duration) itself). Sorted ascending. Pure.
export function planBoundariesForGroup(group, clips, scenesByMedia) {
  const out = [];
  const byId = new Map();
  for (const c of Array.isArray(clips) ? clips : []) {
    if (isObj(c) && typeof c.id === 'string' && c.id && !byId.has(c.id)) byId.set(c.id, c);
  }
  const rawAngles = isObj(group) && Array.isArray(group.angles) ? group.angles : [];
  const seen = new Set();
  for (const a of rawAngles) {
    if (!isObj(a)) continue;
    const clipId = typeof a.clipId === 'string' ? a.clipId.trim() : '';
    if (!clipId || seen.has(clipId)) continue; // one angle entry per clip
    seen.add(clipId);
    const clip = byId.get(clipId);
    if (!clip) continue;
    const scenes = isObj(scenesByMedia) ? scenesByMedia[clip.mediaId] : null;
    if (!Array.isArray(scenes) || !scenes.length) continue;
    const start = Number(clip.start) || 0;
    const speedRaw = Number(clip.speed);
    const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
    const inPoint = Math.max(0, Number(clip.inPoint) || 0);
    for (const s of scenes) {
      const t = s ? Number(s.time) : NaN;
      if (!Number.isFinite(t)) continue;
      out.push(r6(start + (t - inPoint) / speed));
    }
  }
  out.sort((x, y) => x - y);
  return out;
}

// Layout ONE clip's flattenMulticamPlan ops into fragment descriptors for
// the GUI's apply step - the multicam twin of store.applyAutoCutPlan's
// fragment rebuild, which cannot be reused directly: a clip's multicam ops
// are NOT contiguous on the timeline (other angles play between them - the
// tape-pause model), and applyAutoCutPlan lays fragments back-to-back from
// a single shift. Input: the ops array for one clip, any order. Output, in
// program order (sorted by start): [{ start, inPoint, duration, first,
// last }]. Non-finite fields and non-positive durations drop; start/inPoint
// clamp to >= 0; times round to r6 like the flatten output. The GUI maps
// `first` onto the original clip object (id stability for the group's
// angle refs) and gives `last` the clip's outgoing transition - the
// applyAutoCutPlan conventions. Pure.
export function multicamFragmentLayout(ops) {
  const list = [];
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!isObj(op)) continue;
    const start = Number(op.start), inPoint = Number(op.inPoint), duration = Number(op.duration);
    if (!Number.isFinite(start) || !Number.isFinite(inPoint) || !Number.isFinite(duration)) continue;
    if (duration <= 0) continue;
    list.push({ start: Math.max(0, r6(start)), inPoint: Math.max(0, r6(inPoint)), duration: r6(duration) });
  }
  list.sort((a, b) => a.start - b.start);
  return list.map((f, i) => ({ ...f, first: i === 0, last: i === list.length - 1 }));
}

// ---------- 6. switch-preview session cache (GUI-side, module-local) ----------
// Mirrors the scenes.js module-Map pattern (and store.autoCut's silence
// cache): groupId -> planned switches [{ start, end, angleIndex }] in the
// planAngleSwitches output shape. The GUI writes it from the planning
// controls (Preview plan), timeline.js paints the ruler ticks from
// allSwitchPreviews(), and the entry is dropped when the plan is applied
// or its group is deleted. Session-only (never serialized); the CLI import
// path simply never uses it.

const switchPreviewCache = new Map();

// Clean a preview list: drop junk entries, clamp negative starts, round to
// ms, sort by start, cap at MULTICAM_MAX_SWITCHES (validate.js policy).
const cleanSwitches = (switches) => {
  const out = [];
  for (const s of Array.isArray(switches) ? switches : []) {
    if (!isObj(s)) continue;
    const start = Number(s.start), end = Number(s.end), idx = Number(s.angleIndex);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) continue;
    if (!Number.isInteger(idx) || idx < 0) continue;
    out.push({ start: Math.max(0, r3(start)), end: r3(end), angleIndex: idx });
  }
  out.sort((a, b) => a.start - b.start); // stable: equal starts keep order
  if (out.length > MULTICAM_MAX_SWITCHES) out.length = MULTICAM_MAX_SWITCHES;
  return out;
};

// Cache the preview plan for one group. Empty/invalid input clears the entry.
export function setSwitchPreview(groupId, switches) {
  const key = String(groupId ?? '');
  if (!key) return;
  const clean = cleanSwitches(switches);
  if (clean.length) switchPreviewCache.set(key, clean);
  else switchPreviewCache.delete(key);
}

// Cached preview plan for one group (fresh copies — callers must not
// mutate the cache), or null when nothing is cached.
export function getSwitchPreview(groupId) {
  const hit = switchPreviewCache.get(String(groupId ?? ''));
  return hit ? hit.map(s => ({ ...s })) : null;
}

// Snapshot of the whole cache: { groupId: [{start, end, angleIndex}, ...] }
// (fresh copies). timeline.js iterates this for the ruler ticks.
export function allSwitchPreviews() {
  const out = {};
  for (const [id, sw] of switchPreviewCache) out[id] = sw.map(s => ({ ...s }));
  return out;
}

// Drop cached previews: clearSwitchPreview() empties the cache,
// clearSwitchPreview(groupId) removes just that group's entry.
export function clearSwitchPreview(groupId) {
  if (groupId === undefined) switchPreviewCache.clear();
  else switchPreviewCache.delete(String(groupId));
}

// =====================================================================
// S33-A (task-62) - Podcast multicam auto-switch engine. Two pure,
// junk-tolerant functions that turn a group's DECODED audio (PCM
// CONTRACT above - the caller fetches/decodes/slices via the /__media/
// path and hands { samples: Float32Array (mono), sampleRate } per
// mediaId) into an editable switch plan + refined offsets, so a 60-min
// 2-cam episode no longer has to be cut angle-by-angle by hand:
//   7. audioEnergyPlan()  windowed per-angle RMS energy, loudest-angle-
//                         wins under a hysteresis state machine + a dB
//                         silence floor -> [{ start, end, angleIndex }]
//                         (planAngleSwitches output shape; consecutive
//                         same-angle windows merge; feeds flatten /
//                         setSwitchPreview unchanged)
//   8. driftCorrection()  per-angle correlationSync (SHIPPED function,
//                         reused as-is) against the reference angle's
//                         samples refines the stored offsets
// RETURN-SHAPE NOTE: both are specified to return a BARE array, so
// module-level warnings ride along as an own `warnings` property on the
// returned array (driftCorrection entries additionally carry a per-entry
// `warnings` array). deepEqual-style assertions should compare extracted
// entries - the extra own property would break a plain literal compare.
// =====================================================================

// ---------- 7. audio-energy auto-switch planning (S33-A) ----------
// audioEnergyPlan({ group, clips, samplesByMedia, opts }) -> [{ start, end, angleIndex }]
//
// Knobs (read from args.opts AND the positional opts - positional wins,
// flattenMulticamPlan/ correlationSync call-style precedent):
//   windowSec      output plan window length (default 8)
//   hysteresisSec  how long a challenger must dominate before a switch
//                  commits (default 1.5)
//   minEnergyDb    silence floor in dB: an angle below it is never a
//                  candidate (default -40)
//   marginDb       optional extra dB margin a challenger needs over the
//                  current angle (default 0 = strictly louder)
//
// ALGORITHM (deterministic; pure - inputs never mutated; never throws):
//   1. repair the group's angles with the flattenMulticamPlan rules - the
//      plan's angleIndex values position into this REPAIRED list (for a
//      group that already went through normalizeMulticamGroup/validate.js
//      that is identical to group.angles). Program duration =
//      planDurationForGroup (latest angle-clip end). Angles whose clip is
//      missing, or whose media has no usable samples, stay at their index
//      but are marked silent - they can never win a window (warning).
//   2. output grid: windowSec-sized windows over [0, duration), contiguous
//      and complete (the last may be short); consecutive same-angle
//      windows merge. Capped at MULTICAM_MAX_SWITCHES (validate policy).
//   3. energy: ONE beat.js energyEnvelope pass per angle with
//      NON-OVERLAPPING frames of frameSec = clamp(hysteresisSec/2, 0.1,
//      windowSec), over the source span that program [0, duration) maps
//      to. Program time t reads the angle's tape at
//      inPoint + offsetSec*speed + (t - clip.start)/speed (the
//      correlationSync offset sign + flatten's tape semantics), so a
//      DELAYED angle's audio is sampled offsetSec*speed seconds LATER in
//      its source. Frame RMS -> dB (1e-7 floor ~ -140 dB).
//   4. hysteresis state machine over the fine frames (the anti-flutter
//      core): the current angle is kept unless a challenger is the
//      loudest candidate (frame dB >= minEnergyDb) for
//      sustainFrames = max(2, ceil(hysteresisSec/frameSec)) CONSECUTIVE
//      frames AND exceeds the current angle by marginDb. Single-frame
//      spikes and alternating close energies therefore never switch -
//      "sustained >= hysteresisSec" is the sustain requirement. A switch
//      commits at the fine frame whose sustain completes; each output
//      window reports the MAJORITY frame decision (tie -> the angle in
//      effect at the window's first frame), so a mid-window commit
//      surfaces at the next window boundary (inherent to windowSec
//      granularity - the plan is editable).
//   5. junk paths: no angles / no duration / no usable samples -> [] +
//      warnings; anything unexpected -> [] + warning (never throws).
export function audioEnergyPlan(args = {}, opts = {}) {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const finish = (plan) => { plan.warnings = warnings; return plan; };
  try {
    const { group, clips, samplesByMedia } = (args && typeof args === 'object') ? args : {};
    // knobs from args.opts AND the positional opts (positional wins); copied
    // into a fresh object so the caller's opts is never mutated
    const o = {};
    if (isObj(args && args.opts)) Object.assign(o, args.opts);
    if (isObj(opts)) Object.assign(o, opts);

    // ---- knobs ----
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    let windowSec = num(o.windowSec, 8);
    if (windowSec <= 0) windowSec = 8;
    windowSec = clampNum(windowSec, 0.25, 3600);
    let hysteresisSec = num(o.hysteresisSec, 1.5);
    if (hysteresisSec <= 0) hysteresisSec = 1.5;
    hysteresisSec = clampNum(hysteresisSec, 0.1, 600);
    const minEnergyDb = num(o.minEnergyDb, -40);
    const marginDb = num(o.marginDb, 0);

    // ---- angles (flattenMulticamPlan repair rules; indexes stay stable) ----
    const rawAngles = isObj(group) && Array.isArray(group.angles) ? group.angles : [];
    const angles = [];
    const seen = new Set();
    for (const a of rawAngles) {
      if (!isObj(a)) { warn('dropped a non-object angle entry.'); continue; }
      const clipId = typeof a.clipId === 'string' ? a.clipId.trim() : '';
      if (!clipId) { warn('dropped an angle without a clip id.'); continue; }
      if (seen.has(clipId)) { warn(`dropped duplicate angle clip "${clipId}".`); continue; }
      seen.add(clipId);
      let off = Number(a.offsetSec);
      if (!Number.isFinite(off)) {
        warn(`angle "${clipId}": offsetSec ${String(a.offsetSec == null ? 'null' : String(a.offsetSec).slice(0, 20))} is not finite; using 0.`);
        off = 0;
      }
      angles.push({ clipId, offsetSec: clampNum(off, -MULTICAM_MAX_OFFSET_SEC, MULTICAM_MAX_OFFSET_SEC) });
    }
    if (!angles.length) { warn('group has no valid angles; nothing to plan.'); return finish([]); }

    const duration = planDurationForGroup(group, clips);
    if (!(duration > 0)) {
      warn('group has no positive program duration (no angle clip with usable timing); nothing to plan.');
      return finish([]);
    }

    const clipById = new Map();
    for (const c of Array.isArray(clips) ? clips : []) {
      if (!isObj(c) || typeof c.id !== 'string' || !c.id.trim()) continue;
      if (!clipById.has(c.id)) clipById.set(c.id, c);
    }

    // ---- per-angle tape mapping + usable samples (PCM CONTRACT shape) ----
    const byMedia = isObj(samplesByMedia) ? samplesByMedia : {};
    const tracks = [];
    for (const ang of angles) {
      const clip = clipById.get(ang.clipId);
      if (!clip) {
        warn(`angle "${ang.clipId}" has no clip in the project; it can never win a window.`);
        tracks.push(null);
        continue;
      }
      let start = Number(clip.start);
      if (!Number.isFinite(start)) { warn(`clip "${ang.clipId}": start is not finite; using 0.`); start = 0; }
      let speed = Number(clip.speed);
      if (!Number.isFinite(speed) || speed <= 0) { warn(`clip "${ang.clipId}": speed is not positive-finite; using 1.`); speed = 1; }
      let inPoint = Number(clip.inPoint);
      if (!Number.isFinite(inPoint) || inPoint < 0) { warn(`clip "${ang.clipId}": inPoint is not non-negative-finite; using 0.`); inPoint = 0; }
      const entry = isObj(byMedia[clip.mediaId]) ? byMedia[clip.mediaId] : null;
      const samples = entry ? toSamples(entry.samples) : null;
      const rate = entry ? Number(entry.sampleRate) : NaN;
      if (!samples || !samples.length || !Number.isFinite(rate) || rate <= 0) {
        warn(`angle "${ang.clipId}": no usable audio samples for media "${String(clip.mediaId)}"; it can never win a window.`);
        tracks.push(null);
        continue;
      }
      tracks.push({ clipId: ang.clipId, offsetSec: ang.offsetSec, start, speed, inPoint, samples, rate, frames: null, i0: 0, hop: 0 });
    }
    if (!tracks.some(Boolean)) {
      warn('no angle has usable audio samples; cannot plan.');
      return finish([]);
    }

    // ---- grids: output windows (windowSec) + analysis frames (hysteresis/2) ----
    const nWin = Math.max(1, Math.ceil(duration / windowSec - EPS));
    const frameSec = clampNum(hysteresisSec / 2, 0.1, windowSec);
    const sustainFrames = Math.max(2, Math.ceil(hysteresisSec / frameSec - EPS));
    const nFrames = Math.max(1, Math.ceil(duration / frameSec - EPS));

    // ---- one energyEnvelope pass per angle over the mapped source span ----
    let anyFrames = false;
    for (const tr of tracks) {
      if (!tr) continue;
      const s0 = tr.inPoint + tr.offsetSec * tr.speed + (0 - tr.start) / tr.speed;
      const s1 = tr.inPoint + tr.offsetSec * tr.speed + (duration - tr.start) / tr.speed;
      const len = tr.samples.length;
      const i0 = clampNum(Math.floor(s0 * tr.rate), 0, len);
      const i1 = clampNum(Math.ceil(s1 * tr.rate), 0, len);
      const hop = Math.max(32, Math.round(frameSec * tr.rate));
      if (i1 - i0 < hop) {
        warn(`angle "${tr.clipId}": mapped source span is shorter than one analysis frame; treated as silent.`);
        continue;
      }
      const { env } = energyEnvelope(tr.samples.subarray(i0, i1), tr.rate, { frameSize: hop, hopSize: hop });
      tr.frames = env;
      tr.i0 = i0;
      tr.hop = hop;
      anyFrames = true;
    }
    if (!anyFrames) {
      warn('no angle produced usable energy frames; cannot plan.');
      return finish([]);
    }

    // ---- hysteresis state machine over the fine frames ----
    const frameAngle = new Array(nFrames);
    let current = 0, challengerId = -1, streak = 0;
    for (let f = 0; f < nFrames; f++) {
      const tf = f * frameSec;
      const dbs = new Array(tracks.length);
      let candBestK = -1, candBestDb = -Infinity;
      for (let k = 0; k < tracks.length; k++) {
        const tr = tracks[k];
        let db = -Infinity;
        if (tr && tr.frames) {
          const s = tr.inPoint + tr.offsetSec * tr.speed + (tf - tr.start) / tr.speed;
          const i = Math.floor((s * tr.rate - tr.i0) / tr.hop);
          if (i >= 0 && i < tr.frames.length) db = 20 * Math.log10(Math.max(tr.frames[i], 1e-7));
        }
        dbs[k] = db;
        if (db >= minEnergyDb && db > candBestDb) { candBestDb = db; candBestK = k; }
      }
      if (f === 0 && candBestK >= 0) current = candBestK; // no switch cost at t=0
      if (candBestK < 0 || candBestK === current) {
        challengerId = -1; streak = 0;
      } else {
        if (candBestK === challengerId) streak++;
        else { challengerId = candBestK; streak = 1; }
        // a silent current angle (-Infinity dB) is always challengeable
        if (candBestDb >= dbs[current] + marginDb && streak >= sustainFrames) {
          current = candBestK;
          challengerId = -1; streak = 0;
        }
      }
      frameAngle[f] = current;
    }

    // ---- aggregate frames into merged output windows (majority; tie -> the
    // angle in effect at the window's first frame) ----
    const plan = [];
    for (let w = 0; w < nWin; w++) {
      const s = w * windowSec, e = Math.min(duration, (w + 1) * windowSec);
      const f0 = Math.min(nFrames - 1, Math.floor(s / frameSec));
      const f1 = Math.min(nFrames - 1, Math.ceil(e / frameSec) - 1);
      const counts = new Array(tracks.length).fill(0);
      for (let f = f0; f <= f1; f++) counts[frameAngle[f]]++;
      let bestK = frameAngle[f0];
      let bestC = counts[bestK];
      for (let k = 1; k < counts.length; k++) {
        if (counts[k] > bestC) { bestC = counts[k]; bestK = k; } // strict: ties keep the first-frame angle
      }
      const rs = r3(s), re = r3(e);
      if (!(re > rs)) { warn(`window [${rs}, ${re}]s: degenerate after rounding; dropped.`); continue; }
      const last = plan[plan.length - 1];
      if (last && last.angleIndex === bestK) last.end = re; // merge same-angle neighbours
      else plan.push({ start: rs, end: re, angleIndex: bestK });
    }
    if (plan.length > MULTICAM_MAX_SWITCHES) {
      warn(`plan truncated to ${MULTICAM_MAX_SWITCHES} windows.`);
      plan.length = MULTICAM_MAX_SWITCHES;
    }
    return finish(plan);
  } catch (e) {
    warn(`unexpected failure (${e && e.message ? String(e.message).slice(0, 80) : 'unknown'}); returning an empty plan.`);
    return finish([]);
  }
}

// ---------- 8. drift correction via correlationSync re-runs (S33-A) ----------
// driftCorrection({ group, samplesByRef, samplesByAngle, opts })
//   -> [{ clipId, oldOffsetSec, newOffsetSec, deltaSec, confidence, warnings }]
//
// Re-runs the SHIPPED correlationSync per non-reference angle against the
// reference angle's samples (samplesByRef = { samples, sampleRate }; the
// reference is group.angles[0] per the module's DATA MODEL - its stored
// offset is 0 by convention, so it is EXCLUDED from the output). The sync
// sign matches the stored convention (positive = the angle's recording was
// DELAYED relative to the reference), so its offsetSec IS the refined
// offset; deltaSec = newOffsetSec - oldOffsetSec (r3).
//
// CONFIDENCE POLICY: an angle is refined only when correlationSync reports
// ok - i.e. confidence >= minConfidence (default 0.3, pass-through via
// opts.minConfidence; frameSec/maxOffsetSec pass through too) AND the peak
// is unambiguous. Below that (or junk/missing samples) the entry keeps
// oldOffsetSec with a per-entry warning naming the measured confidence.
// deltaSec stays exactly 0 on kept offsets so callers can diff cheaply.
// Junk-tolerant like the rest of the module: never throws, [] + attached
// warnings on every failure path.
export function driftCorrection(args = {}, opts = {}) {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const finish = (out) => { out.warnings = warnings; return out; };
  try {
    const { group, samplesByRef, samplesByAngle } = (args && typeof args === 'object') ? args : {};
    // knobs from args.opts AND the positional opts (positional wins); copied
    // into a fresh object so the caller's opts is never mutated
    const o = {};
    if (isObj(args && args.opts)) Object.assign(o, args.opts);
    if (isObj(opts)) Object.assign(o, opts);

    // ---- angles (same repair as flattenMulticamPlan; order preserved) ----
    const rawAngles = isObj(group) && Array.isArray(group.angles) ? group.angles : [];
    const angles = [];
    const seen = new Set();
    for (const a of rawAngles) {
      if (!isObj(a)) { warn('dropped a non-object angle entry.'); continue; }
      const clipId = typeof a.clipId === 'string' ? a.clipId.trim() : '';
      if (!clipId) { warn('dropped an angle without a clip id.'); continue; }
      if (seen.has(clipId)) { warn(`dropped duplicate angle clip "${clipId}".`); continue; }
      seen.add(clipId);
      let off = Number(a.offsetSec);
      if (!Number.isFinite(off)) {
        warn(`angle "${clipId}": offsetSec ${String(a.offsetSec == null ? 'null' : String(a.offsetSec).slice(0, 20))} is not finite; using 0.`);
        off = 0;
      }
      angles.push({ clipId, offsetSec: clampNum(off, -MULTICAM_MAX_OFFSET_SEC, MULTICAM_MAX_OFFSET_SEC) });
    }
    if (angles.length < 2) {
      warn('drift correction needs at least 2 angles (angle 0 is the reference); nothing to do.');
      return finish([]);
    }

    const refEntry = isObj(samplesByRef) ? samplesByRef : null;
    const refSamples = refEntry ? toSamples(refEntry.samples) : null;
    const refRate = refEntry ? Number(refEntry.sampleRate) : NaN;
    if (!refSamples || !refSamples.length || !Number.isFinite(refRate) || refRate <= 0) {
      warn('reference samples are missing/invalid (samplesByRef = { samples, sampleRate }); no angle can be corrected.');
      return finish([]);
    }

    // pass-through knobs for the shipped correlationSync
    const syncOpts = {};
    for (const k of ['frameSec', 'maxOffsetSec', 'minConfidence']) {
      const n = Number(o[k]);
      if (Number.isFinite(n)) syncOpts[k] = n;
    }

    const byAngle = isObj(samplesByAngle) ? samplesByAngle : {};
    const out = [];
    for (let k = 1; k < angles.length; k++) { // angle 0 = reference: excluded
      const { clipId, offsetSec: old } = angles[k];
      const entry = { clipId, oldOffsetSec: old, newOffsetSec: old, deltaSec: 0, confidence: 0, warnings: [] };
      const sEntry = isObj(byAngle[clipId]) ? byAngle[clipId] : null;
      const s = sEntry ? toSamples(sEntry.samples) : null;
      const sr = sEntry ? Number(sEntry.sampleRate) : NaN;
      if (!s || !s.length || !Number.isFinite(sr) || sr <= 0) {
        entry.warnings.push(`angle "${clipId}": no usable samples; kept the stored offset ${old}s.`);
        out.push(entry);
        continue;
      }
      const r = correlationSync({ samplesA: refSamples, sampleRateA: refRate, samplesB: s, sampleRateB: sr }, syncOpts);
      entry.confidence = r.confidence;
      if (!r.ok) {
        entry.warnings.push(`angle "${clipId}": sync confidence ${r.confidence} below threshold (or ambiguous peak); kept the stored offset ${old}s.`);
        out.push(entry);
        continue;
      }
      const nw = clampNum(r.offsetSec, -MULTICAM_MAX_OFFSET_SEC, MULTICAM_MAX_OFFSET_SEC);
      entry.newOffsetSec = r3(nw);
      entry.deltaSec = r3(nw - old);
      out.push(entry);
    }
    return finish(out);
  } catch (e) {
    warn(`unexpected failure (${e && e.message ? String(e.message).slice(0, 80) : 'unknown'}); returning no corrections.`);
    return finish([]);
  }
}

// =====================================================================
// S33-B (task-67) - GUI-side PURE helpers for the podcast auto-switch
// surface (the Multicam dialog). Same contract as the S13-B additions
// above: DOM-free, pure, node --test unit-testable. They wrap the S33-A
// engine's documented RETURN-SHAPE QUIRK - audioEnergyPlan/driftCorrection
// return a BARE array with the module warnings attached as an own
// `warnings` property - so app.js never re-derives it at a call site.
// =====================================================================

// extractWarnings(result): fresh copy of the attached `warnings` array of an
// audioEnergyPlan/driftCorrection result (both return a BARE array - the
// property rides along as an own key, it is NOT an entry, so a plain
// deepEqual against a literal would fail; the GUI extracts instead).
// Junk-tolerant like the rest of the module: a non-array result, or a
// missing/non-array `warnings`, yields []. Entries pass through as-is (the
// engine only ever pushes strings). Pure.
export function extractWarnings(result) {
  if (!Array.isArray(result)) return [];
  const w = result.warnings;
  return Array.isArray(w) ? w.slice() : [];
}

// planStats(plan): { windows, switches } counts for the auto-switch toast /
// status line - windows = plan entries, switches = the INTERIOR boundaries
// (windows - 1, floored at 0 - exactly the ruler ticks timeline.js paints
// from the preview cache). Junk -> { windows: 0, switches: 0 }. Pure.
export function planStats(plan) {
  const n = Array.isArray(plan) ? plan.length : 0;
  return { windows: n, switches: Math.max(0, n - 1) };
}

// driftStats(results): { total, refined, kept } counts for the drift
// correction toast / status line. An entry counts as REFINED when its
// deltaSec is a non-zero finite number (the engine keeps deltaSec at
// exactly 0 on kept offsets so callers can diff cheaply); everything else
// counts as kept. Junk -> zeros, never throws. Pure.
export function driftStats(results) {
  const list = Array.isArray(results) ? results : [];
  let refined = 0;
  for (const e of list) {
    const d = isObj(e) ? Number(e.deltaSec) : NaN;
    if (Number.isFinite(d) && d !== 0) refined++;
  }
  return { total: list.length, refined, kept: list.length - refined };
}