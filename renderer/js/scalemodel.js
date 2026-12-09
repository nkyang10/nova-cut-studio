// renderer/js/scalemodel.js - Sprint 85-A (task-142): SCALE MODEL engine.
// Pure ESM, no DOM, no node built-ins, no I/O: a deterministic performance-
// scale model for large NovaCut projects (phase 11 "Performance & Scale",
// sprints 85-92 -> v2.9.0). Same house discipline as kinetictext.js /
// textlayout.js / textpresets.js: frozen-input purity (same inputs ->
// deep-equal outputs, outputs deep-frozen, inputs never mutated), junk
// tolerance through a warnings channel (the textpresets.js opts.warn
// callback precedent + result.warnings arrays where a result object
// exists), and NO throws anywhere - every junk input degrades with a
// warning (documented loud-refusal exception: this engine has none).
//
// ---------- what this engine owns ----------
//   1. OPERATION-COST ESTIMATES for timeline work at N clips: insert,
//      select, LOD tier transition, health scan, serialize, deserialize -
//      cost functions of (N clips, N tracks, N cues) built from the
//      documented constant table below (CALIBRATION anchors).
//   2. TIER-BOUNDARY WARNINGS extending the mediaorg.js HEALTH_THRESHOLDS
//      stance: the 400/1500 dense-LOD counts and the 5MB/25MB save-size
//      bands are IMPORTED from mediaorg.js (single source of truth -
//      mediaorg.js is dependency-free and DOM-free, so importing it is
//      safe and keeps one registry of decisions), plus the timeline.js
//      width ladder (24/8/4 px) and the paint/frame/startup budgets
//      (mirrored - timeline.js binds browser globals at import time and
//      cannot be imported; the mirror is pinned behaviorally in
//      tests/scalemodel.test.mjs via the marked-block extraction pattern
//      of tests/timeline-lod.test.mjs).
//   3. A DETERMINISTIC SYNTHETIC-PROJECT GENERATOR SPEC: a seeded
//      xorshift32 PRNG (NO Math.random, NO Date.now - integer-only 32-bit
//      ops, deterministic across runs and platforms) producing
//      clip/track/cue distributions at a requested N in the exact
//      store.js makeClip/makeTrack + validate.js project shapes. Consumed
//      by the S85-B GUI sprint (health-dialog reporting) and the
//      perf-probe scale ladder (tools/perf-probe.mjs extension).
//   4. BUDGET PREDICATES: staysWithinBudgets(shape, viewport, opts) and
//      friends - what stays under the paint/frame (and optionally
//      startup/save) budgets at which N.
//
// ---------- composition points (READ-ONLY sources) ----------
//   * renderer/js/mediaorg.js  HEALTH_THRESHOLDS (IMPORTED): TIMELINE_TIER1_COUNT
//     400 / TIMELINE_TIER2_COUNT 1500 / SAVE_WARN_BYTES 5MB / SAVE_FAIL_BYTES
//     25MB. mediaorg mirrors timeline.js LOD DENSE_TIER1_COUNT/DENSE_TIER2_COUNT;
//     this engine mirrors BOTH through the single import + the test pins.
//   * renderer/js/timeline.js  the marked LOD pure-helper block (READ-ONLY,
//     cannot be imported): TITLE_MIN_W 24, THUMB_MIN_W 8, FLAT_MIN_W 4,
//     DETAIL_ZOOM 4, PAINT_BUDGET_MS 12, DEGRADE_AFTER 2, RECOVER_FRAMES 90.
//     Mirrored in LOD_MIRROR below; pinned in tests against the live block.
//   * tools/perf-probe.mjs (READ-ONLY): the measurement harness - budgets
//     (BUDGET_STARTUP_MS 2500, FRAME_MS 1000/60), the synthetic-project
//     builder (4 video tracks x 280 clips x 2s + 40 audio clips, titles
//     every 10th clip, round-robin media, packed sequential starts) and the
//     viewport metrics mirror (pps = 50 * zoom, HEADER_W 186, visible =
//     clip rects intersecting the scroll window).
//   * renderer/js/store.js makeClip/makeTrack/addTrack + newProject (READ-ONLY):
//     the clip/track/project key shapes the generator emits; selectClip
//     verified NOT to push history (the select cost model charges handler
//     + repaint only); addClipToTrack DOES pushHistory (the insert cost
//     model charges a per-clip history-clone term).
//   * renderer/js/validate.js (READ-ONLY, minimal): the LIMITS registry
//     (clips 5000 / tracks 64 / subtitles 5000 / media 5000) mirrored as
//     SCALE_LIMITS (the generator must emit projects the loader accepts)
//     and the cue shape { id, start, end, text, words? } (words ABSENT
//     stays absent - the byte-stability precedent).
//
// ---------- calibration basis (docs/PERF.md measured section, 2026-12-09) ----------
// Host: win32/x64, 16 logical CPUs (AMD Ryzen 7 9700X), 125.7 GB RAM,
// Node v24.22.3, Electron 45.6.1. Every constant below traces to one of
// these measured anchors (CALIBRATION data, frozen):
//   A1 startup (real user path, default project): 576 ms  < 2500 ms budget
//   A2 synthetic 1160 clips / 5 tracks / 560 s: load + first repaints
//      (deserialize + five store-driven paints + DOM re-render) = 184.9 ms,
//      0 loader warnings
//   A3 paint samples (21, zoom sweep): p50 2.1 / p90 3.8 / p95 3.9 /
//      max 14.3 ms; budgets 12 ms (LOD) / 16.7 ms (60fps frame); 1/21
//      over the 12 ms budget (the LOD guard degrades - "system working")
//   A4 sweep points (visible clips, avg px/clip, LOD tier, p50 paint):
//      (316, 19.8, t1, 1.7) (140, 48.8, t0, 2.0) (70, 97.5, t0, 2.1)
//      (35, 195, t0, 2.2) at viewport 1551x267
//   A5 probe builder geometry: 2 s clips packed sequentially, titles on
//      every 10th clip, media round-robin, audio bed fixed 2 s clips.
// Extrapolations BEYOND the measured band are labeled as such in the
// constant comments - the model is a planning tool, not a simulation.
//
// ---------- S85-B consumer contract ----------
//   * generateSyntheticProject(opts) returns the INNER project object
//     (store state.project shape / validate.js normalizeProject input);
//     opts.wrap === true returns the full .ncproj envelope
//     { format: 'novacut-project', version: 2, project } exactly like
//     store.js serializeProject / the perf-probe writer, so a generated
//     file loads through the app's own read path warning-free.
//   * Generator outputs are DEEP-FROZEN and byte-identical for a given
//     seed (JSON.stringify pinned in tests). Consumers that need to
//     mutate must clone (the store's deserialize/normalize path clones
//     anyway - feeding JSON.stringify'd output is the intended flow).
//   * estimate* / *Cost* functions take a MODEL SHAPE { clips, tracks,
//     cues, media?, durationSec?, avgClipSec? } - NOT a project object.
//     shapeFromProject(project) bridges a real/generated project to the
//     model shape. A bare number is accepted as { clips: n } (the
//     staysWithinBudgets(n, opts)-style convenience of the sprint spec).
//   * viewport { width, height, zoom } defaults to the measured probe
//     viewport (DEFAULT_VIEWPORT); zoom junk normalizes to 1 (the
//     timeline.js lodTier precedent).
//   * warnings ride opts.warn (callback) and/or result.warnings (array);
//     nothing throws.
// ============================================================================

import { HEALTH_THRESHOLDS } from './mediaorg.js';

// ---------------------------------------------------------------------------
// helpers (house shapes: textlayout.js deepFreeze, mediaorg.js coercion)
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Finite-number coercion (mediaorg healthNum stance: numbers + non-blank
// numeric strings; arrays/objects/booleans/NaN/Infinity never sneak through).
function smNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Non-negative integer coercion (floor). Junk/negative -> null.
function smInt(value) {
  const n = smNum(value);
  return n === null || n < 0 ? null : Math.floor(n);
}

const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r3 = (n) => Math.round(n * 1000) / 1000; // kinetictext.js round3 parity

// Safe description for warning messages: JSON.stringify OMITS functions
// (returns undefined) and throws on circular structures, so the junk path
// falls back to String() - a warning about junk must never crash on junk.
const desc = (v) => {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  if (s === undefined) s = String(v);
  return s.slice(0, 40);
};

// The warnings channel: collect into an array AND forward to opts.warn when
// the caller supplied one (textpresets.js normalizeTextPreset precedent).
function makeWarns(opts) {
  const list = [];
  const cb = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : null;
  const push = (msg) => { list.push(msg); if (cb) cb(msg); };
  return { list, push };
}

// ---------------------------------------------------------------------------
// 1. Mirrored + imported constants (single source of truth where possible)
// ---------------------------------------------------------------------------

// timeline.js LOD pure-block mirror (READ-ONLY source; the module body binds
// browser globals so it cannot be imported - pinned behaviorally in
// tests/scalemodel.test.mjs against the live marked block, the
// tests/timeline-lod.test.mjs pattern). The DENSE counts are NOT mirrored
// here: they arrive through the mediaorg.js HEALTH_THRESHOLDS import below.
export const LOD_MIRROR = Object.freeze({
  TITLE_MIN_W: 24,    // avg width < 24px -> tier 1: title text + fit/speed badges dropped
  THUMB_MIN_W: 8,     // avg width < 8px  -> tier 1 drops thumb tiles
  FLAT_MIN_W: 4,      // avg width < 4px  -> tier 2: flat colored rect + thin border
  DETAIL_ZOOM: 4,     // zoom >= 4: density-only escalation suppressed (width tiers still apply)
  PAINT_BUDGET_MS: 12, // a paint slower than this is an "overrun" (~half a 60fps frame)
  DEGRADE_AFTER: 2,   // consecutive overruns that degrade the tier by one (guard hysteresis)
  RECOVER_FRAMES: 90  // clean paints that recover one penalty step
});

// perf-probe.mjs viewport-metrics mirror (computeLodMetrics/metricsAt).
export const VIEWPORT_MIRROR = Object.freeze({
  PPS_PER_ZOOM: 50,   // probe: `const pps = 50 * nc.state.zoom`
  HEADER_W: 186       // probe: track-header gutter; the uniform fraction model
                      // uses the full clientWidth (calibration finding: the
                      // probe's per-zoom table aggregates scroll fractions -
                      // see estimateViewport's documented error band)
});

// validate.js LIMITS mirror - the GENERATOR caps (its output must survive
// the loader). Cost functions deliberately do NOT clamp: prediction above
// the loader limit is honest extrapolation (S90 extreme-scale context),
// generation above it would produce a project validate.js rejects.
// Pinned by source-regex in tests/scalemodel.test.mjs.
export const SCALE_LIMITS = Object.freeze({
  clips: 5000,    // validate.js LIMITS.clips
  tracks: 64,     // validate.js LIMITS.tracks
  cues: 5000,     // validate.js LIMITS.subtitles
  media: 5000     // validate.js LIMITS.media
});

// perf-probe.mjs budgets (BUDGET_STARTUP_MS / FRAME_MS) + the mediaorg save
// bands, assembled into the budget registry the predicates read.
export const BUDGETS = Object.freeze({
  PAINT_MS: LOD_MIRROR.PAINT_BUDGET_MS,          // 12 - timeline.js LOD mirror
  FRAME_MS: 1000 / 60,                           // 16.667 - probe FRAME_MS (raw;
                                                // the PERF.md report rounds to 16.7)
  STARTUP_MS: 2500,                             // probe BUDGET_STARTUP_MS (v2.0.0 budget)
  SAVE_WARN_BYTES: HEALTH_THRESHOLDS.SAVE_WARN_BYTES,   // 5 MB  - mediaorg stance
  SAVE_FAIL_BYTES: HEALTH_THRESHOLDS.SAVE_FAIL_BYTES,   // 25 MB - mediaorg stance
  TIER1_COUNT: HEALTH_THRESHOLDS.TIMELINE_TIER1_COUNT,  // 400  - info ("by design")
  TIER2_COUNT: HEALTH_THRESHOLDS.TIMELINE_TIER2_COUNT   // 1500 - warn ("by design")
});

// The measured probe viewport (docs/PERF.md "Viewport: 1551x267 px") - the
// default for every estimate that needs scroll geometry.
export const DEFAULT_VIEWPORT = Object.freeze({ width: 1551, height: 267, zoom: 1 });

// Probe builder geometry constants (A5): the ladder packs 2 s clips; used as
// the fallback avg-clip duration when a shape does not carry one.
export const AVG_CLIP_SEC = 2;

// ---------------------------------------------------------------------------
// 2. Cost constants (ALL documented; every value traces to CALIBRATION)
// ---------------------------------------------------------------------------

export const COSTS = Object.freeze({
  // --- paint (per synchronous draw() call) ---
  // A4: measured p50 sits at 1.7-2.2 ms across 35 -> 316 visible clips, i.e.
  // paint is OVERHEAD-DOMINATED below ~300 visible and the per-clip term is
  // below measurement resolution in that band. PAINT_FIXED_MS is the measured
  // floor band midpoint; the per-tier rates are chosen (not fitted to noise)
  // so the documented 12 ms crossings land at clean, defensible N. First
  // visible count whose paint estimate reaches 12 ms (IEEE-exact: the
  // max-within figures are the floor of (12 - 1.8) / rate):
  //   tier 0 (titles+thumbs+badges):  over at 850  (max within: 849)
  //   tier 1 (no titles/thumbs):      over at 2040 (max within: 2039)
  //   tier 2 (flat rects):            over at 5100 (max within: 5099)
  // Frame-budget (16.667 ms) equivalents: 1239 / 2974 / 7434 first-over.
  // Anchor check: 316 visible @ tier 1 -> 1.8 + 316*0.005 = 3.38 ms, which
  // brackets the measured p50 1.7 / p90 3.8 / p95 3.9 (A3/A4) - conservative
  // at low counts, honest at the budget edge.
  PAINT_FIXED_MS: 1.8,
  PER_CLIP_PAINT_MS: Object.freeze([0.012, 0.005, 0.002]), // tier 0 / 1 / 2

  // --- insert (addClipToTrack path: pushHistory + makeClip + push +
  //     reconcileTrack local pass + selectClip + emit('change') repaint) ---
  // The history term is the only N-scaling piece: pushHistory deep-clones the
  // project (the S51 history-bytes precedent), ~0.01 ms/clip for structuredClone
  // of the makeClip shape. Extrapolation beyond the measured band.
  INSERT_FIXED_MS: 0.3,
  INSERT_PER_CLIP_MS: 0.01,

  // --- select (selectClip: Set ops + emit('selection'); store.js verified -
  //     selection does NOT push history, so no history term) ---
  SELECT_FIXED_MS: 0.2,

  // --- LOD tier transition (guard bookkeeping O(1) + the marginal repaint
  //     delta: the tier flip changes the per-clip decoration cost of the
  //     NEXT paint; the guard hysteresis itself is DEGRADE_AFTER/RECOVER_FRAMES
  //     frame-counted, not millisecond-counted) ---
  LOD_TRANSITION_FIXED_MS: 0.1,

  // --- health scan (mediaorg projectHealthReport: one flat pass over clips +
  //     track/media rows + threshold math; runs when the health dialog opens) ---
  // 0.005 ms/clip is a generous upper bound for the per-clip lookup+math;
  // 1160 clips -> ~6.8 ms, plausible for a dialog-open scan.
  HEALTH_FIXED_MS: 1,
  HEALTH_PER_CLIP_MS: 0.005,
  HEALTH_PER_TRACK_MS: 0.02,
  HEALTH_PER_MEDIA_MS: 0.01,

  // --- deserialize (JSON.parse + validate.js normalizeProject + store wiring;
  //     A2 anchor: the measured 184.9 ms is the JOINT load+repaint+DOM figure,
  //     so a deserialize-only estimate of 182.4 ms at 1160 clips is a
  //     conservative lower-bound calibration (~conservative by construction)) ---
  DESER_FIXED_MS: 20,
  DESER_PER_CLIP_MS: 0.14,

  // --- serialize (JSON.stringify of the envelope; ~500 MB/s modern V8) ---
  SERIALIZE_FIXED_MS: 1,
  SERIALIZE_MS_PER_KB: 0.002,

  // --- startup ---
  // STARTUP_BASE_MS is the A1 measured real-path figure (default project).
  // Loading a project of N clips adds the deserialize estimate + LOAD_REPAINT_
  // RESIDUAL_MS: A2's 184.9 ms joint figure minus the ~163 ms deserialize
  // estimate share leaves ~20 ms of modeled first-repaint/DOM residual
  // (over-estimate by ~9% against the joint anchor - documented, conservative).
  STARTUP_BASE_MS: 576,
  LOAD_REPAINT_RESIDUAL_MS: 20,

  // --- JSON byte model (shape-derived estimates of the store/probe shapes) ---
  // makeClip full shape (transform/chroma/title nested) ~ 420 B; probe media
  // row ~ 220 B; track row ~ 140 B; cue {id,start,end,text} ~ 160 B; envelope
  // (format/version/name/brand/mix/subtitleStyle/markers) ~ 450 B.
  // Anchor check: 1160 clips -> ~489 KB, the right order for the probe file.
  CLIP_JSON_BYTES: 420,
  TRACK_JSON_BYTES: 140,
  CUE_JSON_BYTES: 160,
  MEDIA_JSON_BYTES: 220,
  ENVELOPE_JSON_BYTES: 450
});

// The measured anchors as data (frozen) - the calibration basis in one place.
export const CALIBRATION = Object.freeze({
  measuredAt: '2026-12-09T21:27:15.088Z',
  host: 'win32/x64 - 16 logical CPUs (AMD Ryzen 7 9700X) - Node v24.22.3 - Electron 45.6.1',
  source: 'docs/PERF.md PERF:MEASURED section (tools/perf-probe.mjs)',
  anchors: Object.freeze({
    startupMs: 576,
    loadRepaintJointMs: 184.9,
    project: Object.freeze({ clips: 1160, tracks: 5, durationSec: 560 }),
    paint: Object.freeze({ p50: 2.1, p90: 3.8, p95: 3.9, max: 14.3, overBudgetSamples: '1/21' }),
    viewport: Object.freeze({ width: 1551, height: 267 }),
    sweep: Object.freeze([
      Object.freeze({ zoom: 0.2, visible: 316, pxPerClip: 19.8, tier: 1, p50: 1.7 }),
      Object.freeze({ zoom: 0.5, visible: 140, pxPerClip: 48.8, tier: 0, p50: 2 }),
      Object.freeze({ zoom: 1, visible: 70, pxPerClip: 97.5, tier: 0, p50: 2.1 }),
      Object.freeze({ zoom: 2, visible: 35, pxPerClip: 195, tier: 0, p50: 2.2 })
    ])
  })
});

// Operation ids accepted by estimateOperationCost (frozen registry).
export const SCALE_OPS = Object.freeze(['insert', 'select', 'lod-transition', 'health-scan', 'serialize', 'deserialize']);

// ---------------------------------------------------------------------------
// 3. Deterministic PRNG - xorshift32 (Marsaglia 2003). NO Math.random, NO
//    Date.now: the state is a uint32 advanced ONLY by 32-bit integer ops
//    (<<, >>>, ^), which IEEE 754 + ECMAScript define exactly, so the stream
//    is byte-identical across runs, Node versions, and platforms for a given
//    seed (pinned by literal vectors in tests/scalemodel.test.mjs).
// ---------------------------------------------------------------------------

// Golden-ratio hash constant (Knuth) - the documented fixed default seed.
export const SCALE_DEFAULT_SEED = 0x9e3779b9;

// djb2 string hash -> uint32 (nonzero). Lets consumers pass readable string
// seeds ("ladder-10k") deterministically. Empty/any string -> a uint32; 0
// remaps to 1 (xorshift32 has a fixed point at 0).
export function seedFromString(str) {
  const s = typeof str === 'string' ? str : String(str == null ? '' : str);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (((h << 5) + h) + s.charCodeAt(i)) >>> 0;
  return (h >>> 0) || 1;
}

// Seed coercion for the generator: uint32 number, numeric string, or a plain
// string (djb2). Junk (NaN/Infinity/negative-object/...) -> null (caller
// falls back to SCALE_DEFAULT_SEED with a warning).
function coerceSeed(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff) return value >>> 0;
  if (typeof value === 'string' && value.trim() !== '') return seedFromString(value);
  if (smNum(value) !== null) {
    const n = smNum(value);
    if (Number.isInteger(n) && n >= 0 && n <= 0xffffffff) return (n >>> 0) || 1;
    if (n >= 0) return (Math.floor(n) >>> 0) || 1;
  }
  return null;
}

// Stateful PRNG handle. DOCUMENTED IMPURITY BOUNDARY: the handle is a
// single-use mutable generator (like a cursor), never a model output - the
// model functions around it are pure. For pure replay use prngFloats(seed, n)
// or recreate from the seed. state() exposes the current uint32 for pinning.
export function createScalePrng(seed) {
  let state = (coerceSeed(seed) ?? SCALE_DEFAULT_SEED) >>> 0;
  if (state === 0) state = 1; // xorshift32 fixed point at 0 - documented remap
  const nextU32 = () => {
    state ^= (state << 13); state >>>= 0;
    state ^= (state >>> 17);
    state ^= (state << 5); state >>>= 0;
    return state >>> 0;
  };
  return Object.freeze({
    nextU32,
    nextFloat: () => nextU32() / 4294967296, // [0, 1) - exact IEEE division
    nextInt: (lo, hiExcl) => {
      const a = Number.isInteger(lo) ? lo : 0;
      const b = Number.isInteger(hiExcl) && hiExcl > a ? hiExcl : a + 1;
      return a + (nextU32() % (b - a));
    },
    pick: (arr) => (Array.isArray(arr) && arr.length ? arr[nextU32() % arr.length] : undefined),
    state: () => state >>> 0
  });
}

// Pure stream helper: the first `count` floats of the seeded stream, frozen.
// Used by the tests to pin literal vectors and by consumers who want the
// stream without a mutable handle.
export function prngFloats(seed, count) {
  const prng = createScalePrng(seed);
  const n = clampNum(smInt(count) ?? 0, 0, 100000);
  const out = [];
  for (let i = 0; i < n; i++) out.push(prng.nextFloat());
  return deepFreeze(out);
}

// ---------------------------------------------------------------------------
// 4. Model-shape coercion (junk-tolerant; a bare number means { clips: n })
// ---------------------------------------------------------------------------

// normalizeShape(shape, warns) -> frozen { clips, tracks, cues, media,
// durationSec, avgClipSec }. Rules:
//   * bare finite number -> { clips: n } (the staysWithinBudgets(n) convenience)
//   * clips/tracks/cues/media: non-negative ints; junk -> 0 + warning
//     (NO upper clamp here - prediction above the loader LIMITS is honest
//     extrapolation; only the GENERATOR clamps)
//   * durationSec: finite >= 0; missing -> clips * AVG_CLIP_SEC (derived, no
//     warning); junk -> derived + warning
//   * avgClipSec: finite > 0; missing/junk -> AVG_CLIP_SEC (+ warning on junk)
function normalizeShape(shape, push) {
  let src = shape;
  if (typeof shape === 'number' && Number.isFinite(shape)) src = { clips: shape };
  if (!isObj(src)) {
    push(`scalemodel: shape is not an object (${desc(shape)}); using zeros`);
    src = {};
  }
  const clips = smInt(src.clips);
  if (src.clips !== undefined && clips === null) push(`scalemodel: clips "${desc(src.clips)}" is junk; using 0`);
  const tracks = smInt(src.tracks);
  if (src.tracks !== undefined && tracks === null) push(`scalemodel: tracks "${desc(src.tracks)}" is junk; using 0`);
  const cues = smInt(src.cues);
  if (src.cues !== undefined && cues === null) push(`scalemodel: cues "${desc(src.cues)}" is junk; using 0`);
  const media = smInt(src.media);
  if (src.media !== undefined && media === null) push(`scalemodel: media "${desc(src.media)}" is junk; using 0`);
  const avg = smNum(src.avgClipSec);
  let avgClipSec = AVG_CLIP_SEC;
  if (src.avgClipSec !== undefined) {
    if (avg === null || avg <= 0) { push(`scalemodel: avgClipSec "${desc(src.avgClipSec)}" is junk; using ${AVG_CLIP_SEC}`); }
    else avgClipSec = avg;
  }
  let durationSec = null;
  if (src.durationSec !== undefined) {
    const d = smNum(src.durationSec);
    if (d === null || d < 0) { push(`scalemodel: durationSec "${desc(src.durationSec)}" is junk; deriving clips * ${AVG_CLIP_SEC}s`); }
    else durationSec = d;
  }
  if (durationSec === null) durationSec = (clips ?? 0) * avgClipSec;
  return deepFreeze({
    clips: clips ?? 0,
    tracks: tracks ?? 0,
    cues: cues ?? 0,
    media: media ?? 0,
    durationSec,
    avgClipSec
  });
}

// Viewport coercion (junk -> DEFAULT_VIEWPORT + warning; zoom junk -> 1, the
// timeline.js lodTier precedent).
function normalizeViewport(viewport, push) {
  if (viewport === undefined || viewport === null) return { ...DEFAULT_VIEWPORT };
  if (!isObj(viewport)) {
    push(`scalemodel: viewport is not an object (${desc(viewport)}); using the measured probe viewport`);
    return { ...DEFAULT_VIEWPORT };
  }
  const width = smNum(viewport.width);
  const height = smNum(viewport.height);
  const zoom = smNum(viewport.zoom);
  const out = {};
  if (width === null || width <= 0) {
    if (viewport.width !== undefined) push(`scalemodel: viewport.width "${desc(viewport.width)}" is junk; using ${DEFAULT_VIEWPORT.width}`);
    out.width = DEFAULT_VIEWPORT.width;
  } else out.width = width;
  if (height === null || height <= 0) {
    if (viewport.height !== undefined) push(`scalemodel: viewport.height "${desc(viewport.height)}" is junk; using ${DEFAULT_VIEWPORT.height}`);
    out.height = DEFAULT_VIEWPORT.height;
  } else out.height = height;
  if (zoom === null || zoom <= 0) {
    if (viewport.zoom !== undefined) push(`scalemodel: viewport.zoom "${desc(viewport.zoom)}" is junk; using 1`);
    out.zoom = 1;
  } else out.zoom = zoom;
  return out;
}

// ---------------------------------------------------------------------------
// 5. Viewport geometry (the probe's computeLodMetrics mirror, uniform form)
// ---------------------------------------------------------------------------

// estimateViewport(shape, viewport, opts) -> frozen
//   { visibleClips, visibleFraction, pxPerClip, pps, zoom, timelineWidthPx,
//     warnings }
//
// UNIFORM-DURATION APPROXIMATION (documented error band): the probe counts
// clips whose rects intersect [scrollLeft + HEADER_W, scrollLeft + clientWidth]
// at pps = 50 * zoom. This model approximates visibleClips as
//   clips * min(1, viewportWidth / (durationSec * pps))
// and pxPerClip as avgClipSec * pps (fully-visible-clip width). Calibrated
// against the A4 sweep at the measured 1160-clip project (viewport 1551x267,
// 2 s clips, 560 s): pxPerClip predictions 20/50/100/200 vs measured
// 19.8/48.8/97.5/195 (<= 2.6% error - the tight half of the model);
// visibleClips predictions 321/128/64/32 vs measured 316/140/70/35
// (-9%..+2% - the sweep table aggregates scroll fractions; the audio bed's
// non-uniform time distribution is the known skew at high zoom). Planning
// accuracy, not simulation accuracy.
export function estimateViewport(shape, viewport, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const vp = normalizeViewport(viewport, push);
  const pps = VIEWPORT_MIRROR.PPS_PER_ZOOM * vp.zoom;
  const timelineWidthPx = s.durationSec * pps;
  let fraction;
  if (timelineWidthPx <= 0) {
    fraction = s.clips > 0 ? 1 : 0;
    if (s.clips > 0) push(`scalemodel: durationSec 0 with ${s.clips} clips is degenerate; treating the whole timeline as visible`);
  } else {
    fraction = Math.min(1, vp.width / timelineWidthPx);
  }
  const visibleClips = Math.round(s.clips * fraction);
  const pxPerClip = s.clips > 0 ? s.avgClipSec * pps : 0;
  return deepFreeze({
    visibleClips,
    visibleFraction: fraction,
    pxPerClip,
    pps,
    zoom: vp.zoom, // carried through: every downstream tier prediction reads it
    timelineWidthPx,
    warnings: list
  });
}

// ---------------------------------------------------------------------------
// 6. LOD tier prediction (exact behavioral mirror of timeline.js lodTier)
// ---------------------------------------------------------------------------

// predictLodTier(state, opts) -> frozen { tier, warnings }. `state` mirrors
// lodTier's input: { visibleClipCount, pxPerClip, zoom, decorationFlags }.
// Coercion rules are the lodTier rules (count junk -> 0, avg width junk -> 0,
// zoom junk -> 1, absent decorationFlags -> worst case "costly"); the density
// escalation counts come from the HEALTH_THRESHOLDS import (400/1500), which
// mediaorg.js mirrors from timeline.js LOD.DENSE_TIER1_COUNT/DENSE_TIER2_COUNT.
// Parity against the live timeline.js block is pinned in the tests.
export function predictLodTier(state, opts) {
  const { list, push } = makeWarns(opts);
  const st = isObj(state) ? state : {};
  if (state !== undefined && state !== null && !isObj(state)) {
    push(`scalemodel: lod state is not an object (${desc(state)}); using tier 0`);
  }
  const count = smInt(st.visibleClipCount) ?? 0;
  if (st.visibleClipCount !== undefined && smInt(st.visibleClipCount) === null) {
    push(`scalemodel: visibleClipCount "${desc(st.visibleClipCount)}" is junk; using 0`);
  }
  if (count === 0) return deepFreeze({ tier: 0, warnings: list }); // nothing painted -> decoration is free
  const avgW = smNum(st.pxPerClip) !== null ? Math.max(0, smNum(st.pxPerClip)) : 0;
  const z = smNum(st.zoom) !== null ? smNum(st.zoom) : 1; // junk zoom normalizes to 1: density stays active
  const flags = isObj(st.decorationFlags) ? st.decorationFlags : {};
  const costly = flags.titles !== false || flags.thumbs !== false
    || flags.keyframes !== false || flags.transitions !== false;

  let widthTier = 0;
  if (avgW < LOD_MIRROR.FLAT_MIN_W) widthTier = 2;
  else if (avgW < LOD_MIRROR.THUMB_MIN_W) widthTier = 1;
  else if (avgW < LOD_MIRROR.TITLE_MIN_W) widthTier = 1;

  let tier = widthTier;
  const densityActive = costly && z < LOD_MIRROR.DETAIL_ZOOM;
  if (densityActive) {
    if (count >= BUDGETS.TIER2_COUNT) tier = Math.max(tier, 2);
    else if (count >= BUDGETS.TIER1_COUNT) tier = Math.max(tier, 1);
  }
  return deepFreeze({ tier, warnings: list });
}

// The per-tier paint rate (COSTS.PER_CLIP_PAINT_MS), tier coerced to 0..2.
function paintRate(tier) {
  const t = Number.isFinite(tier) ? clampNum(Math.floor(tier), 0, 2) : 0;
  return COSTS.PER_CLIP_PAINT_MS[t];
}

// paintEstimateMs(visibleClips, tier) -> number (ms). Fixed overhead +
// per-clip decoration cost. NOT exported as a throwing surface: junk
// visibleClips coerces to 0 (the fixed overhead still paints - ruler/track
// chrome - documented), junk tier coerces to 0.
export function paintEstimateMs(visibleClips, tier, opts) {
  const push = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : () => {};
  const v = smInt(visibleClips);
  if (visibleClips !== undefined && visibleClips !== null && v === null) {
    push(`scalemodel: visibleClips "${desc(visibleClips)}" is junk; using 0`);
  }
  return COSTS.PAINT_FIXED_MS + (v ?? 0) * paintRate(tier);
}

// The largest visible-clip count whose paint estimate stays UNDER budgetMs
// (the ladder-facing "what N stays under paint/frame budgets" answer).
export function maxVisibleWithinPaintBudget(budgetMs, tier) {
  const b = smNum(budgetMs);
  const budget = b !== null && b > 0 ? b : BUDGETS.PAINT_MS;
  const rate = paintRate(tier);
  if (COSTS.PAINT_FIXED_MS >= budget) return 0; // fixed overhead alone busts the budget
  return Math.floor((budget - COSTS.PAINT_FIXED_MS) / rate);
}

// ---------------------------------------------------------------------------
// 7. Operation-cost estimates
// ---------------------------------------------------------------------------

// estimateSaveBytes(shape) -> frozen { bytes, breakdown, warnings } - the
// JSON byte model (COSTS.*_JSON_BYTES). The .ncproj envelope is included
// (store.js serializeProject wraps { format, version, project }).
export function estimateSaveBytes(shape, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const clipsB = s.clips * COSTS.CLIP_JSON_BYTES;
  const tracksB = s.tracks * COSTS.TRACK_JSON_BYTES;
  const cuesB = s.cues * COSTS.CUE_JSON_BYTES;
  const mediaB = s.media * COSTS.MEDIA_JSON_BYTES;
  return deepFreeze({
    bytes: clipsB + tracksB + cuesB + mediaB + COSTS.ENVELOPE_JSON_BYTES,
    breakdown: { clips: clipsB, tracks: tracksB, cues: cuesB, media: mediaB, envelope: COSTS.ENVELOPE_JSON_BYTES },
    warnings: list
  });
}

// estimateDeserializeMs(shape) -> frozen { ms, breakdown, warnings }.
export function estimateDeserializeMs(shape, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const perClip = s.clips * COSTS.DESER_PER_CLIP_MS;
  return deepFreeze({
    ms: COSTS.DESER_FIXED_MS + perClip,
    breakdown: { fixed: COSTS.DESER_FIXED_MS, perClip },
    warnings: list
  });
}

// estimateSerializeMs(shape) -> frozen { ms, breakdown, warnings }.
export function estimateSerializeMs(shape, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const bytes = estimateSaveBytes(s, { warn: push }).bytes;
  const kb = bytes / 1024;
  const varPart = kb * COSTS.SERIALIZE_MS_PER_KB;
  return deepFreeze({
    ms: COSTS.SERIALIZE_FIXED_MS + varPart,
    breakdown: { fixed: COSTS.SERIALIZE_FIXED_MS, bytes, kb: r3(kb) },
    warnings: list
  });
}

// estimateStartupMs(shape, opts) -> frozen { ms, breakdown, warnings }.
// opts.load === false -> the base figure only (the A1 default-project path);
// default true -> base + deserialize + first-repaint/DOM residual (the
// "open a project of N clips" startup the phase-11 ladder cares about).
export function estimateStartupMs(shape, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const load = !isObj(opts) || opts.load !== false;
  const deser = load ? estimateDeserializeMs(s, { warn: push }).ms : 0;
  const residual = load ? COSTS.LOAD_REPAINT_RESIDUAL_MS : 0;
  return deepFreeze({
    ms: COSTS.STARTUP_BASE_MS + deser + residual,
    breakdown: { base: COSTS.STARTUP_BASE_MS, deserialize: deser, loadRepaintResidual: residual, load },
    warnings: list
  });
}

// healthScanCostMs(shape) -> frozen { ms, breakdown, warnings }.
export function healthScanCostMs(shape, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const perClip = s.clips * COSTS.HEALTH_PER_CLIP_MS;
  const perTrack = s.tracks * COSTS.HEALTH_PER_TRACK_MS;
  const perMedia = s.media * COSTS.HEALTH_PER_MEDIA_MS;
  return deepFreeze({
    ms: COSTS.HEALTH_FIXED_MS + perClip + perTrack + perMedia,
    breakdown: { fixed: COSTS.HEALTH_FIXED_MS, perClip, perTrack, perMedia },
    warnings: list
  });
}

// insertCostMs(shape, viewport) -> frozen { ms, breakdown, warnings }:
// fixed handler + per-clip history-clone term + the emit('change') repaint
// at the viewport's predicted tier.
export function insertCostMs(shape, viewport, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const vp = estimateViewport(s, viewport, { warn: push });
  const tier = predictLodTier({
    visibleClipCount: vp.visibleClips, pxPerClip: vp.pxPerClip, zoom: vp.zoom
  }, { warn: push }).tier;
  const history = s.clips * COSTS.INSERT_PER_CLIP_MS;
  const repaint = paintEstimateMs(vp.visibleClips, tier);
  return deepFreeze({
    ms: COSTS.INSERT_FIXED_MS + history + repaint,
    breakdown: { fixed: COSTS.INSERT_FIXED_MS, history, repaint, visibleClips: vp.visibleClips, tier },
    warnings: list
  });
}

// selectCostMs(shape, viewport) -> frozen { ms, breakdown, warnings }:
// handler + repaint ONLY (store.js selectClip verified: no pushHistory).
export function selectCostMs(shape, viewport, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const vp = estimateViewport(s, viewport, { warn: push });
  const tier = predictLodTier({
    visibleClipCount: vp.visibleClips, pxPerClip: vp.pxPerClip, zoom: vp.zoom
  }, { warn: push }).tier;
  const repaint = paintEstimateMs(vp.visibleClips, tier);
  return deepFreeze({
    ms: COSTS.SELECT_FIXED_MS + repaint,
    breakdown: { fixed: COSTS.SELECT_FIXED_MS, repaint, visibleClips: vp.visibleClips, tier },
    warnings: list
  });
}

// lodTransitionCostMs(shape, viewport, opts) -> frozen { ms, breakdown,
// warnings }. The MARGINAL cost of a tier flip: guard bookkeeping (O(1)) +
// the per-clip decoration-rate delta * visible clips (the next paint runs at
// the new tier's rate). opts.fromTier/toTier default to (predicted-1,
// predicted) at the viewport state.
export function lodTransitionCostMs(shape, viewport, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const vp = estimateViewport(s, viewport, { warn: push });
  const to = isObj(opts) && smInt(opts.toTier) !== null ? clampNum(Math.floor(opts.toTier), 0, 2)
    : predictLodTier({ visibleClipCount: vp.visibleClips, pxPerClip: vp.pxPerClip, zoom: vp.zoom }, { warn: push }).tier;
  const from = isObj(opts) && smInt(opts.fromTier) !== null ? clampNum(Math.floor(opts.fromTier), 0, 2)
    : clampNum(to - 1, 0, 2);
  const delta = Math.abs(paintRate(to) - paintRate(from)) * vp.visibleClips;
  return deepFreeze({
    ms: COSTS.LOD_TRANSITION_FIXED_MS + delta,
    breakdown: { fixed: COSTS.LOD_TRANSITION_FIXED_MS, delta, fromTier: from, toTier: to, visibleClips: vp.visibleClips, repaintAtNewTier: paintEstimateMs(vp.visibleClips, to) },
    warnings: list
  });
}

// estimateOperationCost(op, shape, viewport, opts) -> frozen
//   { op, ms, breakdown, warnings }. Unknown op degrades (ms null + warning -
//   the textpresets.js "unknown preset -> null + warning" stance; this engine
//   never throws).
export function estimateOperationCost(op, shape, viewport, opts) {
  const { list, push } = makeWarns(opts);
  const id = typeof op === 'string' ? op : '';
  const s = normalizeShape(shape, push);
  const dispatch = {
    insert: () => insertCostMs(s, viewport, { warn: push }),
    select: () => selectCostMs(s, viewport, { warn: push }),
    'lod-transition': () => lodTransitionCostMs(s, viewport, isObj(opts) ? { ...opts, warn: push } : { warn: push }),
    'health-scan': () => healthScanCostMs(s, { warn: push }),
    serialize: () => estimateSerializeMs(s, { warn: push }),
    deserialize: () => estimateDeserializeMs(s, { warn: push })
  };
  if (!Object.prototype.hasOwnProperty.call(dispatch, id)) {
    push(`scalemodel: unknown operation "${id.slice(0, 40)}"; expected one of ${SCALE_OPS.join(', ')}`);
    return deepFreeze({ op: id, ms: null, breakdown: null, warnings: list });
  }
  const r = dispatch[id]();
  // The sub-calls forward their warnings through `push`, so `list` already
  // carries every message exactly once - merging r.warnings again would
  // double them.
  return deepFreeze({ op: id, ms: r.ms, breakdown: r.breakdown, warnings: list });
}

// ---------------------------------------------------------------------------
// 8. Tier-boundary warnings (the HEALTH_THRESHOLDS stance, extended)
// ---------------------------------------------------------------------------

// Crossings the model predicts for a shape at a viewport. Each entry:
//   { id, label, threshold, value, nAtCrossing, severity, message }
// severity mirrors the mediaorg stance: tier1 = 'info' (expected, ok),
// tier2 = 'warn' (by design), paint overrun = 'warn' (the LOD guard degrades -
// "system working as designed" per the probe report), frame/startup = 'warn',
// save-warn = 'warn', save-fail = 'fail'. nAtCrossing is the total-clip N at
// which the threshold would be reached AT THIS viewport/zoom (null when the
// geometry makes it unreachable); it is a linear-model extrapolation beyond
// the measured band where noted.
export function tierBoundaryWarnings(shape, viewport, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const vp = estimateViewport(s, viewport, { warn: push });
  const tier = predictLodTier({
    visibleClipCount: vp.visibleClips, pxPerClip: vp.pxPerClip, zoom: vp.zoom
  }, { warn: push }).tier;
  const crossings = [];
  const add = (id, label, threshold, value, nAtCrossing, severity, message) => {
    crossings.push(deepFreeze({ id, label, threshold, value, nAtCrossing, severity, message }));
  };

  // tier counts (HEALTH_THRESHOLDS TIMELINE_TIER1_COUNT / TIMELINE_TIER2_COUNT)
  const frac = vp.visibleFraction;
  const nAt = (threshold) => (frac > 0 ? Math.ceil(threshold / frac) : null);
  add('tier1', `dense LOD tier 1 (>= ${BUDGETS.TIER1_COUNT} visible clips)`, BUDGETS.TIER1_COUNT,
    vp.visibleClips, nAt(BUDGETS.TIER1_COUNT),
    vp.visibleClips >= BUDGETS.TIER1_COUNT ? 'info' : 'clear',
    vp.visibleClips >= BUDGETS.TIER1_COUNT
      ? 'tier 1 expected at this density - by design, ok (mediaorg TIMELINE_TIER1_COUNT stance)'
      : 'below the dense tier-1 count');
  add('tier2', `dense LOD tier 2 (>= ${BUDGETS.TIER2_COUNT} visible clips)`, BUDGETS.TIER2_COUNT,
    vp.visibleClips, nAt(BUDGETS.TIER2_COUNT),
    vp.visibleClips >= BUDGETS.TIER2_COUNT ? 'warn' : 'clear',
    vp.visibleClips >= BUDGETS.TIER2_COUNT
      ? 'tier 2 expected at this density - warn: by design (mediaorg TIMELINE_TIER2_COUNT stance)'
      : 'below the dense tier-2 count');

  // paint + frame budgets at the predicted tier. nAtCrossing is the total-clip
  // N at which the visible count first reaches the first-over figure at THIS
  // viewport/zoom (conservative: ceil of the integer division; the tier itself
  // may escalate with N, which only makes paints cheaper - documented).
  const paint = paintEstimateMs(vp.visibleClips, tier);
  const paintOverN = maxVisibleWithinPaintBudget(BUDGETS.PAINT_MS, tier) + 1;
  const frameOverN = maxVisibleWithinPaintBudget(BUDGETS.FRAME_MS, tier) + 1;
  add('paint', `LOD paint budget (${BUDGETS.PAINT_MS} ms)`, BUDGETS.PAINT_MS, r3(paint),
    frac > 0 ? Math.ceil(paintOverN / frac) : null,
    paint >= BUDGETS.PAINT_MS ? 'warn' : 'clear',
    paint >= BUDGETS.PAINT_MS
      ? `paint estimate ${r3(paint)} ms reaches the ${BUDGETS.PAINT_MS} ms budget - the LOD guard degrades the effective tier (system working as designed)`
      : 'paint estimate under the LOD budget');
  add('frame', `60fps frame budget (${Math.round(BUDGETS.FRAME_MS * 10) / 10} ms)`, BUDGETS.FRAME_MS, r3(paint),
    frac > 0 ? Math.ceil(frameOverN / frac) : null,
    paint >= BUDGETS.FRAME_MS ? 'fail' : 'clear',
    paint >= BUDGETS.FRAME_MS
      ? `paint estimate ${r3(paint)} ms reaches the 60fps frame ceiling`
      : 'paint estimate under the frame ceiling');

  // startup budget (linear extrapolation beyond the measured 1160-clip anchor)
  const startup = estimateStartupMs(s, { warn: push, load: true }).ms;
  const startupN = Math.ceil((BUDGETS.STARTUP_MS - COSTS.STARTUP_BASE_MS - COSTS.DESER_FIXED_MS - COSTS.LOAD_REPAINT_RESIDUAL_MS) / COSTS.DESER_PER_CLIP_MS);
  add('startup', `startup budget (${BUDGETS.STARTUP_MS} ms)`, BUDGETS.STARTUP_MS, r3(startup), startupN,
    startup >= BUDGETS.STARTUP_MS ? 'warn' : 'clear',
    startup >= BUDGETS.STARTUP_MS
      ? `startup estimate ${r3(startup)} ms reaches the ${BUDGETS.STARTUP_MS} ms budget (linear extrapolation past the measured anchor)`
      : 'startup estimate under budget at this N');

  // save-size bands (mediaorg SAVE_WARN_BYTES / SAVE_FAIL_BYTES stance)
  const bytes = estimateSaveBytes(s, { warn: push }).bytes;
  const nonClipBytes = bytes - s.clips * COSTS.CLIP_JSON_BYTES;
  const saveWarnN = Math.ceil((BUDGETS.SAVE_WARN_BYTES - nonClipBytes) / COSTS.CLIP_JSON_BYTES);
  const saveFailN = Math.ceil((BUDGETS.SAVE_FAIL_BYTES - nonClipBytes) / COSTS.CLIP_JSON_BYTES);
  add('saveWarn', `save-size warn (${BUDGETS.SAVE_WARN_BYTES / (1024 * 1024)} MB)`, BUDGETS.SAVE_WARN_BYTES, bytes, saveWarnN,
    bytes >= BUDGETS.SAVE_WARN_BYTES ? 'warn' : 'clear',
    bytes >= BUDGETS.SAVE_WARN_BYTES
      ? `save estimate ${(bytes / (1024 * 1024)).toFixed(1)} MB reaches the warn band (saves/snapshots scale)`
      : 'save estimate under the warn band');
  add('saveFail', `save-size fail (${BUDGETS.SAVE_FAIL_BYTES / (1024 * 1024)} MB)`, BUDGETS.SAVE_FAIL_BYTES, bytes, saveFailN,
    bytes >= BUDGETS.SAVE_FAIL_BYTES ? 'fail' : 'clear',
    bytes >= BUDGETS.SAVE_FAIL_BYTES
      ? `save estimate ${(bytes / (1024 * 1024)).toFixed(1)} MB reaches the fail band (structural size)`
      : 'save estimate under the fail band');

  const ok = !crossings.some((c) => c.severity === 'fail');
  return deepFreeze({ ok, visibleClips: vp.visibleClips, tier, crossings, warnings: list });
}

// ---------------------------------------------------------------------------
// 9. Budget predicates
// ---------------------------------------------------------------------------

// staysWithinBudgets(shape, viewport, opts) -> frozen verdict
//   { ok, budgets, estimates, breaches, warnings }
// The sprint-spec predicate: what stays under paint/frame budgets at which N.
//   * shape may be a bare number (the { clips: n } convenience).
//   * ALWAYS checked: paint (< BUDGETS.PAINT_MS) and frame (< BUDGETS.FRAME_MS)
//     at the viewport's predicted tier.
//   * opts.startup === true adds the startup check (< BUDGETS.STARTUP_MS).
//   * opts.save === true adds the save-size check (fail band blocks ok; the
//     warn band is reported but does not block - the mediaorg stance).
//   * opts.budgets = { paintMs?, frameMs? } override the defaults (the
//     advanceLodGuard opts precedent) - documented for what-if ladders.
// ok = every checked estimate is strictly under its budget. A paint overrun
// carries severity 'warn' (the LOD guard degrades - by design) but still
// flips ok: the predicate answers "under budget", the guard answers "graceful".
export function staysWithinBudgets(shape, viewport, opts) {
  const { list, push } = makeWarns(opts);
  const s = normalizeShape(shape, push);
  const vp = estimateViewport(s, viewport, { warn: push });
  const tier = predictLodTier({
    visibleClipCount: vp.visibleClips, pxPerClip: vp.pxPerClip, zoom: vp.zoom
  }, { warn: push }).tier;
  const o = isObj(opts) ? opts : {};
  const bOv = isObj(o.budgets) ? o.budgets : {};
  const paintBudget = smNum(bOv.paintMs) !== null && smNum(bOv.paintMs) > 0 ? smNum(bOv.paintMs) : BUDGETS.PAINT_MS;
  const frameBudget = smNum(bOv.frameMs) !== null && smNum(bOv.frameMs) > 0 ? smNum(bOv.frameMs) : BUDGETS.FRAME_MS;
  const paint = paintEstimateMs(vp.visibleClips, tier);
  const budgets = {
    paintMs: paintBudget,
    frameMs: frameBudget,
    startupMs: o.startup === true ? BUDGETS.STARTUP_MS : null,
    saveFailBytes: o.save === true ? BUDGETS.SAVE_FAIL_BYTES : null
  };
  const estimates = { visibleClips: vp.visibleClips, tier, paintMs: r3(paint) };
  const breaches = [];
  if (paint >= paintBudget) {
    breaches.push(deepFreeze({ id: 'paint', severity: 'warn', budget: paintBudget, estimate: r3(paint),
      message: `paint estimate ${r3(paint)} ms reaches the ${paintBudget} ms LOD paint budget (the LOD guard degrades the effective tier - by design)` }));
  }
  if (paint >= frameBudget) {
    breaches.push(deepFreeze({ id: 'frame', severity: 'fail', budget: frameBudget, estimate: r3(paint),
      message: `paint estimate ${r3(paint)} ms reaches the ${Math.round(frameBudget * 10) / 10} ms frame budget` }));
  }
  let startupRaw = null;
  if (o.startup === true) {
    startupRaw = estimateStartupMs(s, { warn: push }).ms;
    estimates.startupMs = r3(startupRaw);
    if (startupRaw >= BUDGETS.STARTUP_MS) {
      breaches.push(deepFreeze({ id: 'startup', severity: 'warn', budget: BUDGETS.STARTUP_MS, estimate: r3(startupRaw),
        message: `startup estimate ${r3(startupRaw)} ms reaches the ${BUDGETS.STARTUP_MS} ms budget` }));
    }
  }
  if (o.save === true) {
    const bytes = estimateSaveBytes(s, { warn: push }).bytes;
    estimates.saveBytes = bytes;
    if (bytes >= BUDGETS.SAVE_FAIL_BYTES) {
      breaches.push(deepFreeze({ id: 'saveFail', severity: 'fail', budget: BUDGETS.SAVE_FAIL_BYTES, estimate: bytes,
        message: `save estimate ${(bytes / (1024 * 1024)).toFixed(1)} MB reaches the ${BUDGETS.SAVE_FAIL_BYTES / (1024 * 1024)} MB fail band` }));
    } else if (bytes >= BUDGETS.SAVE_WARN_BYTES) {
      breaches.push(deepFreeze({ id: 'saveWarn', severity: 'warn', budget: BUDGETS.SAVE_WARN_BYTES, estimate: bytes,
        message: `save estimate ${(bytes / (1024 * 1024)).toFixed(1)} MB reaches the ${BUDGETS.SAVE_WARN_BYTES / (1024 * 1024)} MB warn band (reported, does not block ok - mediaorg stance)` }));
    }
  }
  const ok = breaches.every((b) => b.severity !== 'fail')
    && paint < paintBudget && paint < frameBudget
    && (o.startup !== true || startupRaw < BUDGETS.STARTUP_MS)
    && (o.save !== true || estimates.saveBytes < BUDGETS.SAVE_FAIL_BYTES);
  return deepFreeze({ ok, budgets, estimates, breaches, warnings: list });
}

// ---------------------------------------------------------------------------
// 10. Project bridge (model shape <-> real/generated project)
// ---------------------------------------------------------------------------

// shapeFromProject(project) -> frozen { shape, warnings }. Counts the
// store/validate project shape junk-tolerantly (non-object tracks and
// non-array clip lists are skipped - the mediaorg projectClips stance):
// durationSec = the longest track end; avgClipSec = the mean clip duration.
export function shapeFromProject(project, opts) {
  const { list, push } = makeWarns(opts);
  const p = isObj(project) ? project : {};
  if (!isObj(project)) push(`scalemodel: project is not an object; shape reports zeros`);
  const tracks = Array.isArray(p.tracks) ? p.tracks : [];
  let clipCount = 0, durSum = 0, durN = 0, endMax = 0;
  for (const tr of tracks) {
    if (!isObj(tr) || !Array.isArray(tr.clips)) continue;
    for (const c of tr.clips) {
      clipCount += 1;
      if (!isObj(c)) continue;
      const d = smNum(c.duration);
      const st = smNum(c.start);
      if (d !== null && d > 0) { durSum += d; durN += 1; }
      if (st !== null && d !== null) endMax = Math.max(endMax, st + d);
    }
  }
  const media = Array.isArray(p.media) ? p.media.length : 0;
  const cues = Array.isArray(p.subtitles) ? p.subtitles.length : 0;
  return deepFreeze({
    shape: {
      clips: clipCount,
      tracks: tracks.length,
      cues,
      media,
      durationSec: endMax,
      avgClipSec: durN > 0 ? durSum / durN : AVG_CLIP_SEC
    },
    warnings: list
  });
}

// ---------------------------------------------------------------------------
// 11. Deterministic synthetic-project generator (the S85-B / ladder spec)
// ---------------------------------------------------------------------------

// Generator defaults (the measured-anchor project): 1160 clips / 5 tracks /
// 0 cues is the A2 shape; titleShare 0.10 mirrors the probe's "every 10th
// clip" title density; media scales sublinearly (sqrt rule, capped [2, 16])
// - a real library grows slower than the clip count (the probe reused 4 media
// for 1160 clips).
const GEN_DEFAULTS = Object.freeze({
  clips: 1160,
  tracks: 5,
  cues: 0,
  titleShare: 0.1
});

// The default synthetic media directory: a POSIX-style ABSOLUTE path (the
// validate.js mediaPathProblem shape rule - relative paths make the loader
// drop the media row and every clip referencing it). Points at nothing on
// purpose: generated projects are honest synthetic data unless the caller
// supplies real paths (opts.mediaPaths / opts.mediaDir).
const GEN_MEDIA_DIR = '/nova-synthetic';

// basename without node:path (the generator stays pure): the loader's own
// baseName convention (backslashes folded, everything after the last slash).
const genBaseName = (p) => {
  const s = String(p).replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1) || 'Media';
};

// coerceGenInt(value, def, lo, hi, label, push) - generator-side clamping
// (unlike the cost functions, the generator MUST stay under the loader
// LIMITS or validate.js rejects the project).
function coerceGenInt(value, def, lo, hi, label, push) {
  if (value === undefined || value === null) return def;
  const n = smInt(value);
  if (n === null) { push(`scalemodel: generator ${label} "${desc(value)}" is junk; using ${def}`); return def; }
  if (n < lo) { push(`scalemodel: generator ${label} ${n} below ${lo}; clamped`); return lo; }
  if (n > hi) { push(`scalemodel: generator ${label} ${n} above ${hi} (the loader limit); clamped`); return hi; }
  return n;
}

// generateSyntheticProjectSpec(opts) -> frozen
//   { project, warnings, seedUsed, requested }
// The pure, warning-carrying surface. generateSyntheticProject(opts) returns
// spec(opts).project (the opts.warn channel still carries the warnings).
//
// DETERMINISM CONTRACT (pinned in tests): for a given opts seed/counts the
// JSON.stringify'd output is byte-identical across runs, Node versions, and
// platforms - the stream comes only from xorshift32 over integer ops, every
// float is rounded to 3 decimals (the kinetictext.js r3 precedent) before it
// reaches the output, and object key order is literal insertion order.
//
// DISTRIBUTION CHOICES (documented):
//   * clips: video tracks get weight 8 per track, audio weight 1 (the probe
//     put 96.6% of clips on video tracks); largest-remainder distribution so
//     the counts sum EXACTLY to the requested N.
//   * tracks: audioCount = max(1, floor(tracks/4)) for tracks >= 2 (5 tracks
//     -> 1 audio bed, the probe shape); video tracks first, audio pushed last
//     (the store addTrack insertion order).
//   * durations: video clips uniform-integer 1-5 s (mean 3 s - exercises
//     duration variance; the probe ladder uses fixed 2 s); audio-bed clips
//     fixed 2 s with cycling inPoint (the probe mirror, keeping every clip
//     inside its media duration); packed sequential starts, no gaps.
//   * media: kinds cycle video/image/audio like the probe (last = audio
//     music, second-to-last = image still, rest video); video tracks draw
//     round-robin from the video+image pool (the probe's videoMedia included
//     the still), audio tracks from the audio pool. PATHS must be absolute
//     local paths or validate.js DROPS the media row (the SSRF guard, F5) -
//     and every clip referencing a dropped row goes with it. Default: the
//     POSIX-style placeholder directory /nova-synthetic/ (loader-valid on
//     every platform, points at nothing - honest synthetic data). A real-file
//     ladder passes opts.mediaPaths (the probe's testmedia set, cycled) or
//     opts.mediaDir (a base directory joined onto the synthetic names).
//   * titles: PRNG-driven at titleShare density (default 0.10 = the probe's
//     stride density); text deterministic ("synthetic title N").
//   * cues: uniform start over [0, durationSec], 1-4 s duration, { id, start,
//     end, text } - words ABSENT stays absent (the validate.js byte-stability
//     precedent). At durationSec 0 the pre-repaired form (0 -> 3) is emitted.
//   * ids: deterministic slugs (c<track>_<i> / t<i> / gm<i> / cue-<i>) - the
//     store uid() is Date.now + Math.random and is deliberately NOT used.
//   * NOT generated: keyframes/transition decoration - transitions require
//     overlapping geometry (the reconcileTrack invariant re-spaces following
//     clips) and keyframes ride normalizeKeyframes shapes; both are consumer
//     territory (the perf-probe ladder can extend the spec additively).
export function generateSyntheticProjectSpec(opts) {
  const { list, push } = makeWarns(opts);
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts) && opts !== undefined && opts !== null) push(`scalemodel: generator opts is not an object; using defaults`);

  let seed = coerceSeed(o.seed);
  if (o.seed !== undefined && seed === null) {
    push(`scalemodel: generator seed "${desc(o.seed)}" is junk; using the default seed ${SCALE_DEFAULT_SEED}`);
    seed = SCALE_DEFAULT_SEED;
  }
  const seedUsed = seed ?? SCALE_DEFAULT_SEED;
  const prng = createScalePrng(seedUsed);

  const clips = coerceGenInt(o.clips, GEN_DEFAULTS.clips, 0, SCALE_LIMITS.clips, 'clips', push);
  const tracks = coerceGenInt(o.tracks, GEN_DEFAULTS.tracks, 1, SCALE_LIMITS.tracks, 'tracks', push);
  const cues = coerceGenInt(o.cues, GEN_DEFAULTS.cues, 0, SCALE_LIMITS.cues, 'cues', push);
  let mediaCount;
  if (o.mediaCount === undefined || o.mediaCount === null) {
    mediaCount = clampNum(Math.round(Math.sqrt(clips)), 2, 16);
  } else {
    mediaCount = coerceGenInt(o.mediaCount, clampNum(Math.round(Math.sqrt(clips)), 2, 16), 1, SCALE_LIMITS.media, 'mediaCount', push);
  }
  let titleShare = GEN_DEFAULTS.titleShare;
  if (o.titleShare !== undefined && o.titleShare !== null) {
    const ts = smNum(o.titleShare);
    if (ts === null || ts < 0 || ts > 1) { push(`scalemodel: generator titleShare "${desc(o.titleShare)}" is junk; using ${GEN_DEFAULTS.titleShare}`); }
    else titleShare = ts;
  }

  // --- media pool (kinds cycle video/image/audio like the probe) ---
  // Path source resolution (the absolute-path rule: relative media paths make
  // the loader drop the row + every referencing clip):
  //   opts.mediaPaths - verbatim strings, cycled (the real-file ladder flow);
  //   opts.mediaDir   - base directory joined onto the synthetic names;
  //   default         - the /nova-synthetic/ placeholder (loader-valid).
  // Backslashes fold to '/' (the probe's own path convention).
  let pathSource = null;
  if (o.mediaPaths !== undefined && o.mediaPaths !== null) {
    if (Array.isArray(o.mediaPaths) && o.mediaPaths.length
      && o.mediaPaths.every((p) => typeof p === 'string' && p.trim() !== '')) {
      pathSource = o.mediaPaths;
    } else {
      push('scalemodel: generator mediaPaths is not a non-empty array of strings; using the default directory');
    }
  }
  let mediaDir = GEN_MEDIA_DIR;
  if (!pathSource && o.mediaDir !== undefined && o.mediaDir !== null) {
    if (typeof o.mediaDir === 'string' && o.mediaDir.trim() !== '') {
      mediaDir = o.mediaDir.replace(/[\\/]+$/, '');
    } else {
      push(`scalemodel: generator mediaDir "${desc(o.mediaDir)}" is junk; using ${GEN_MEDIA_DIR}`);
    }
  }
  const media = [];
  for (let i = 0; i < mediaCount; i++) {
    const kind = mediaCount === 1 ? 'audio'
      : mediaCount === 2 ? (i === 0 ? 'video' : 'audio')
      : i === mediaCount - 1 ? 'audio'
      : i === mediaCount - 2 ? 'image'
      : 'video';
    const id = `gm${i}`;
    const ext = kind === 'audio' ? 'mp3' : kind === 'image' ? 'png' : 'mp4';
    const path = (pathSource ? pathSource[i % pathSource.length] : `${mediaDir}/synthetic-${i}.${ext}`).replace(/\\/g, '/');
    const name = genBaseName(path);
    let row;
    if (kind === 'audio') {
      row = { id, path, name, kind, duration: 8, width: 0, height: 0, fps: 0, hasVideo: false, hasAudio: true, thumbUrl: null };
    } else if (kind === 'image') {
      row = { id, path, name, kind, duration: 5, width: 1280, height: 720, fps: 30, hasVideo: true, hasAudio: false, thumbUrl: null };
    } else {
      // 6-10 s: every generated video clip (<= 5 s) stays inside the media
      // duration (the probe's "clip durations clamped inside each media item"
      // rule).
      row = { id, path, name, kind, duration: 6 + prng.nextInt(0, 5), width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null };
    }
    media.push(row);
  }
  const videoPool = media.filter((m) => m.kind !== 'audio').map((m) => m.id);
  const audioPool = media.filter((m) => m.kind === 'audio').map((m) => m.id);
  const musicDur = media.length ? media[media.length - 1].duration : 8;

  // --- track mix (video first, audio pushed last - the addTrack order) ---
  const audioCount = tracks >= 2 ? Math.max(1, Math.floor(tracks / 4)) : 0;
  const videoCount = tracks - audioCount;
  const kinds = [];
  for (let i = 0; i < videoCount; i++) kinds.push('video');
  for (let i = 0; i < audioCount; i++) kinds.push('audio');

  // --- clip distribution (weight 8 video / 1 audio, largest remainder) ---
  const weights = kinds.map((k) => (k === 'video' ? 8 : 1));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const exact = weights.map((w) => (clips * w) / totalWeight);
  const base = exact.map((e) => Math.floor(e));
  let left = clips - base.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ frac: e - Math.floor(e), i }))
    .sort((a, b) => (b.frac - a.frac) || (a.i - b.i)); // deterministic tie-break
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) base[order[k].i] += 1;

  // --- build the tracks (packed sequential starts, probe geometry) ---
  const builtTracks = [];
  let endMax = 0;
  let globalClipIdx = 0;
  for (let t = 0; t < kinds.length; t++) {
    const kind = kinds[t];
    const n = base[t];
    const trackClips = [];
    let cursor = 0;
    for (let i = 0; i < n; i++) {
      const id = `c${t}_${i}`;
      let duration, mediaId, inPoint = 0;
      if (kind === 'video') {
        duration = 1 + prng.nextInt(0, 5); // uniform-integer 1-5 s
        mediaId = videoPool.length ? videoPool[i % videoPool.length] : media[0].id;
      } else {
        duration = 2; // the probe's fixed audio-bed CLIP_SEC
        mediaId = audioPool.length ? audioPool[i % audioPool.length] : media[media.length - 1].id;
        inPoint = cursor % Math.max(0.1, musicDur - duration); // the probe's cycling inPoint
      }
      const clip = {
        id, mediaId,
        start: cursor,
        inPoint,
        duration,
        speed: 1, volume: 1, opacity: 1, muted: false,
        fit: 'contain',
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        fadeIn: 0, fadeOut: 0,
        chroma: { on: false, color: '#00ff00', similarity: 0.3, blend: 0.1, bg: { type: 'none', color: '#000000', mediaId: null } },
        title: {
          on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
          animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded'
        },
        transition: null
      };
      if (prng.nextFloat() < titleShare) {
        clip.title.on = true;
        clip.title.text = `synthetic title ${globalClipIdx}`;
      }
      trackClips.push(clip);
      cursor += duration;
      globalClipIdx += 1;
    }
    endMax = Math.max(endMax, cursor);
    const track = {
      id: `t${t}`, kind,
      name: kind === 'video' ? `Video ${t + 1}` : (t === videoCount ? 'Music' : `Audio ${t - videoCount + 1}`),
      height: kind === 'video' ? 64 : 48,
      muted: false, locked: false, visible: true,
      clips: trackClips
    };
    if (kind === 'audio') track.role = 'music';
    builtTracks.push(track);
  }

  // --- cues (uniform starts over the timeline; words absent stays absent) ---
  const builtCues = [];
  for (let i = 0; i < cues; i++) {
    if (endMax <= 0) {
      builtCues.push({ id: `cue-${i}`, start: 0, end: 3, text: `synthetic cue ${i}` });
      continue;
    }
    const start = r3(prng.nextFloat() * endMax);
    const end = r3(start + 1 + prng.nextFloat() * 3); // 1-4 s, end > start by construction
    builtCues.push({ id: `cue-${i}`, start, end, text: `synthetic cue ${i}` });
  }

  // --- the inner project (the probe envelope key order - loads warning-free
  //     through validate.js exactly like the measured project) ---
  const project = {
    name: `synthetic-${(seedUsed >>> 0).toString(36)}-${clips}clips`,
    width: 1920, height: 1080, fps: 30, preset: 'youtube',
    tracks: builtTracks,
    media,
    subtitles: builtCues,
    markers: [],
    brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
    mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1 },
    subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' }
  };

  const out = o.wrap === true
    ? { format: 'novacut-project', version: 2, project }
    : project;
  return deepFreeze({
    project: out,
    warnings: list,
    seedUsed: seedUsed >>> 0,
    requested: deepFreeze({ clips, tracks, cues, mediaCount, titleShare })
  });
}

// generateSyntheticProject(opts) -> the frozen project (inner shape, or the
// .ncproj envelope when opts.wrap === true). Warnings ride opts.warn only -
// the output stays a clean project shape; use generateSyntheticProjectSpec
// for the warning-carrying surface.
export function generateSyntheticProject(opts) {
  return generateSyntheticProjectSpec(opts).project;
}