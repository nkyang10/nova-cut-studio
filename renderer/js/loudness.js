// renderer/js/loudness.js - Sprint 61A (task-103): the Per-Platform Loudness
// Targets engine. Research N37 (phase-8 deep audio): per-platform LUFS
// targets are the normalization currency - YouTube/Spotify/TikTok normalize
// at -14 LUFS, Apple Music and podcast mastering guidance sit at -16, and
// broadcast compliance is EBU R128's -23 LUFS. The S40-B audiochain already
// exposes ONE loudnorm stage (audiochain.js, -16 default) and the exporter
// runs ONE final-mix string (`loudnorm=I=-14:TP=-1.5:LRA=11:linear=true`,
// exporter.js); this module generalizes both into a per-platform target
// registry + the FFmpeg arg shapes that ship real commands. Pure ESM,
// DEPENDENCY-FREE BY CONTRACT (imports nothing) - the same contract
// audiochain.js/queueModel.js/autocut.js follow. The GUI/exporter runs
// FFmpeg; this module only shapes args and parses measurement text (the
// autocut.js silencedetect precedent).
//
// EMPIRICAL FILTER VERIFICATION (house pattern; bundled FFmpeg 6.1.1-essentials
// via node_modules/ffmpeg-static, verified with `-h filter=<name>` + live
// render probes BEFORE committing to any option name/shape):
//   loudnorm options (-h filter=loudnorm on 6.1.1):
//     I  -70..-5 (default -24), LRA 1..50 (default 7), TP -9..0 (default -2),
//     linear boolean (default true), print_format int 0=none/1=json/2=summary,
//     plus the two-pass inputs measured_I/measured_TP/measured_LRA/
//     measured_thresh/offset. NOTE: there is NO `print` option in this build -
//     `loudnorm=...:print=summary` fails with "Error applying option 'print'
//     ... Option not found"; the verified option name is print_format.
//   single-pass shape (VERIFIED LIVE): audiochain.js's loudnorm stage emits
//     `loudnorm=I=<lufs>:TP=<tp>:LRA=<lra>:linear=<bool>` and the exporter's
//     final mix runs `loudnorm=I=-14:TP=-1.5:LRA=11:linear=true`; a sine probe
//     (-21.75 LUFS in) ran clean through the exact platform shape
//     `loudnorm=I=-14:TP=-1:LRA=11:linear=true` and landed at -14.05 LUFS out
//     (linear path, TP -10.31 dBTP, under the -1.5 ceiling). loudnormArgs()
//     emits the SAME byte shape (pinned against audiochain.stageFilter in the
//     tests). SINGLE-PASS SEMANTICS (audiochain.js loudnorm stage doc):
//     loudnorm measures while buffering, then applies; linear=true applies a
//     constant offset when possible instead of dynamic processing (the
//     exporter's final-mix choice).
//   two-pass shape (VERIFIED LIVE): the first pass measures (print_format=json
//     prints input_i/input_tp/input_lra/input_thresh), the second pass feeds
//     measured_I/measured_TP/measured_LRA/measured_thresh back in; a minimal
//     two-pass carrying only measured_I+measured_TP ALSO runs clean - loudnorm
//     falls back to its native defaults (measured_LRA 0, measured_thresh -70)
//     when those are omitted. twoPassLoudnormArgs() emits that canonical
//     order; the offset option stays at its native 0 default (omitted).
//   measure (VERIFIED LIVE): `ebur128=peak=true` prints a Summary block on
//     STDERR - Integrated loudness `I: <x> LUFS`, Loudness range `LRA: <x> LU`,
//     and (peak mode only) `True peak: Peak: <x> dBFS`. QUIRK: with peak=true
//     the value is a TRUE peak (dBTP) but the label stays "dBFS" -
//     parseLoudnessMeasure treats that field as true peak. Without peak mode
//     there is NO True peak block (the parser returns a null truePeak).
//     Frame-log lines carry a running `I: <x> LUFS` value (chronological; the
//     Summary I is the final integrated value - Summary wins when present).
//   cross-check (VERIFIED LIVE): `astats=measure_overall=RMS_level+Peak_level`
//     prints per-channel sections then a FINAL "Overall" section with
//     `Peak level dB:` (SAMPLE peak, dBFS - NOT true peak) and `RMS level dB:`.
//     astats measures no LUFS, so ebur128 remains the integrated-loudness
//     source; astats is the sample-peak/RMS cross-check only.
//
// POLICY STANCES (the platform's normalization stance - documented decision):
//   'attenuate-only' - the platform lowers content LOUDER than the target
//     only; quieter content passes through unchanged (YouTube/Spotify/TikTok
//     loudness-normalization semantics). Mastering to the exact target is
//     safe; exceeding it gets attenuated downstream.
//   'normalize' - loudness is matched toward the target in BOTH directions:
//     either the platform does it (Apple Music Sound Check's consistency
//     goal), or nothing downstream does it and the MASTER itself must hit the
//     target (podcast directories apply no processing; EBU R128 broadcast
//     compliance is two-sided - above AND below -23 LUFS are deviations).
//
// DEFAULT POLICY (documented): an unknown platform id resolves to
// DEFAULT_LOUDNESS_TARGET = -14 LUFS / -1 dBTP / attenuate-only - the
// social-streaming consensus (YouTube = Spotify = TikTok at -14/-1). Apple
// attenuates a -14 master down to -16 without penalty; podcast directories
// do no processing (-14 is acceptable); broadcast is the outlier and must be
// selected explicitly. A non-object junk input resolves to the same default;
// an OBJECT input {lufs,tp,...} is a custom-target request and repairs
// against LOUDNESS_TARGETS.custom's values instead.
//
// House contract (same as audiochain.js / queueModel.js):
//   - pure ESM: no DOM, no node: imports, no module-level mutable state.
//   - deterministic: identical input -> byte-identical output, every run.
//   - junk-tolerant: malformed input never throws; values are repaired or
//     defaulted, and when the caller supplies opts.warnings (an array) each
//     repair pushes one human-readable warning.
//   - non-mutating: frozen input objects are never written to; returned
//     objects/arrays are always fresh (the frozen registry never aliases).
//
// API:
//   LOUDNESS_TARGETS / LOUDNESS_TARGET_IDS / LOUDNESS_POLICIES /
//   DEFAULT_LOUDNESS_TARGET / LOUDNESS_MEASURE   frozen registry + constants.
//   targetFor(id|{lufs,tp}, opts?) -> fresh { platform, label, lufs, tp, lra,
//     policy, standard, linear } target.
//   loudnormArgs(target, opts?) -> the single-pass loudnorm filter string.
//   measureLoudnessArgs() -> frozen { filter, args, crossCheckFilter }.
//   parseLoudnessMeasure(text, opts?) -> { integratedLufs, truePeak,
//     loudnessRangeLu, threshold, samplePeakDb, rmsLevelDb, source }.
//   twoPassLoudnormArgs(measured, target, opts?) -> the two-pass loudnorm
//     filter string (single-pass fallback when the measurement is unusable).
//   masterToTarget(input, opts?) -> { filter, target, mode, warnings }
//     one-click mastering composer (mode 'single-pass' | 'two-pass';
//     opts.measurement is a measurement object or raw ffmpeg output text).

// ---- small local helpers (dependency-free contract: no util.js import) ----
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (n) => Math.round(n * 1e6) / 1e6;

// Deterministic filter-value formatting: byte-identical to audiochain.js's
// fmtNum (at most 6 decimals, no trailing zeros, never exponent notation) so
// the emitted loudnorm strings match the S40-B stage shape exactly.
function fmtNum(n) {
  if (!Number.isFinite(n)) return '0';
  const r = round6(n);
  let s = String(r);
  if (s.includes('e') || s.includes('E')) {
    s = r.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    if (!s || s === '-') s = '0';
  }
  return s;
}

const deepFreeze = (o) => {
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(o);
};

// ---- the target registry ---------------------------------------------------
// Product ranges are the audiochain.js loudnorm stage ranges (subset of the
// FFmpeg 6.1.1 native ranges verified above): lufs -40..-5 (native -70..-5;
// a target below -40 LUFS is inaudible, not a user choice), tp -9..0 (native),
// lra 1..20 (native 1..50; single-track targets above 20 are unrealistic).
// lra 11 = the exporter final-mix value (audiochain.js loudnorm LRA default);
// loudnorm consults LRA only when dynamic processing kicks in.
const LUFS_MIN = -40, LUFS_MAX = -5;
const TP_MIN = -9, TP_MAX = 0;
const LRA_MIN = 1, LRA_MAX = 20;

export const LOUDNESS_POLICIES = Object.freeze(['attenuate-only', 'normalize']);

export const LOUDNESS_TARGETS = deepFreeze({
  // -14 LUFS social-streaming consensus; the platforms attenuate over-target
  // content only, never boost quiet uploads (POLICY STANCES above).
  youtube: { label: 'YouTube', lufs: -14, tp: -1, lra: 11, policy: 'attenuate-only', standard: null },
  spotify: { label: 'Spotify', lufs: -14, tp: -1, lra: 11, policy: 'attenuate-only', standard: null },
  tiktok: { label: 'TikTok', lufs: -14, tp: -1, lra: 11, policy: 'attenuate-only', standard: null },
  // -16 LUFS: Apple Music Sound Check / mastering guidance; Sound Check
  // matches perceived level in both directions -> 'normalize'.
  appleMusic: { label: 'Apple Music', lufs: -16, tp: -1, lra: 11, policy: 'normalize', standard: null },
  // -16 LUFS podcast mastering guidance; directories apply NO processing, so
  // the master itself must hit the target -> 'normalize'.
  podcast: { label: 'Podcast', lufs: -16, tp: -1, lra: 11, policy: 'normalize', standard: null },
  // EBU R128 broadcast compliance: -23 LUFS integrated, max true peak -1
  // dBTP; two-sided deviation -> 'normalize'.
  broadcast: { label: 'Broadcast (EBU R128)', lufs: -23, tp: -1, lra: 11, policy: 'normalize', standard: 'EBU R128' },
  // PLACEHOLDER entry: targetFor('custom') returns these values (-16/-1/
  // normalize); a REAL custom target passes an object - targetFor({lufs,tp}).
  custom: { label: 'Custom', lufs: -16, tp: -1, lra: 11, policy: 'normalize', standard: null }
});

export const LOUDNESS_TARGET_IDS = Object.freeze(Object.keys(LOUDNESS_TARGETS));

// The unknown-platform default: the -14/-1 social consensus (see DEFAULT
// POLICY above). platform 'default' marks the fallback in GUI copy.
export const DEFAULT_LOUDNESS_TARGET = deepFreeze({
  platform: 'default', label: 'Default (-14 LUFS)', lufs: -14, tp: -1, lra: 11,
  policy: 'attenuate-only', standard: null, linear: true
});

// Custom-object repair defaults, derived from the registry (single source).
const CUSTOM_DEFAULTS = deepFreeze({
  lufs: LOUDNESS_TARGETS.custom.lufs,
  tp: LOUDNESS_TARGETS.custom.tp,
  lra: LOUDNESS_TARGETS.custom.lra,
  policy: LOUDNESS_TARGETS.custom.policy
});

// ---- internal resolution ----------------------------------------------------

// opts.warnings collection (queueModel.js precedent: warnings ride a caller-
// supplied array; absent array -> silent repair, never throw).
function collectWarnings(opts) {
  return isObj(opts) && Array.isArray(opts.warnings) ? opts.warnings : [];
}

function defaultTarget() {
  return {
    platform: DEFAULT_LOUDNESS_TARGET.platform,
    label: DEFAULT_LOUDNESS_TARGET.label,
    lufs: DEFAULT_LOUDNESS_TARGET.lufs,
    tp: DEFAULT_LOUDNESS_TARGET.tp,
    lra: DEFAULT_LOUDNESS_TARGET.lra,
    policy: DEFAULT_LOUDNESS_TARGET.policy,
    standard: DEFAULT_LOUDNESS_TARGET.standard,
    linear: DEFAULT_LOUDNESS_TARGET.linear
  };
}

// Repair one numeric target field against its product range (audiochain.js
// normalizeParams semantics: absent -> default silently; non-finite ->
// default + warning; out of range -> clamp + warning; numeric strings are
// accepted and canonicalized; numbers round to 6 decimals).
function repairNum(value, name, min, max, fallback, warnings) {
  if (value === undefined) return fallback;
  const n = toNum(value);
  if (!Number.isFinite(n)) {
    warnings.push(`Target "${name}" is not a finite number; using ${fallback}.`);
    return fallback;
  }
  const clamped = clampNum(n, min, max);
  if (n < min || n > max) warnings.push(`Target "${name}" ${n} clamped to ${clamped}.`);
  return round6(clamped);
}

// Resolve any caller input into a fresh canonical target object with the key
// order { platform, label, lufs, tp, lra, policy, standard, linear }.
//   string  -> registry hit (trimmed, exact canonical lowercase id) or the
//             documented default + warning;
//   object  -> custom-target request: lufs/tp/lra/policy/linear repaired
//             against CUSTOM_DEFAULTS (platform 'custom');
//   junk    -> the documented default + warning.
function resolveTarget(raw, warnings) {
  if (typeof raw === 'string') {
    const id = raw.trim();
    if (!FORBIDDEN.has(id) && Object.hasOwn(LOUDNESS_TARGETS, id)) {
      const entry = LOUDNESS_TARGETS[id];
      return {
        platform: id, label: entry.label, lufs: entry.lufs, tp: entry.tp,
        lra: entry.lra, policy: entry.policy, standard: entry.standard, linear: true
      };
    }
    warnings.push(`Unknown loudness target "${id.slice(0, 30)}"; using the default -14 LUFS / -1 dBTP attenuate-only target.`);
    return defaultTarget();
  }
  if (isObj(raw)) {
    let policy = CUSTOM_DEFAULTS.policy;
    if (raw.policy !== undefined) {
      if (typeof raw.policy === 'string' && LOUDNESS_POLICIES.includes(raw.policy)) policy = raw.policy;
      else warnings.push(`Target "policy" is not one of ${LOUDNESS_POLICIES.join('|')}; using ${CUSTOM_DEFAULTS.policy}.`);
    }
    let linear = true;
    if (raw.linear !== undefined) {
      if (typeof raw.linear === 'boolean') linear = raw.linear;
      else warnings.push('Target "linear" is not a boolean; using true.');
    }
    return {
      platform: 'custom', label: LOUDNESS_TARGETS.custom.label,
      lufs: repairNum(raw.lufs, 'lufs', LUFS_MIN, LUFS_MAX, CUSTOM_DEFAULTS.lufs, warnings),
      tp: repairNum(raw.tp, 'tp', TP_MIN, TP_MAX, CUSTOM_DEFAULTS.tp, warnings),
      lra: repairNum(raw.lra, 'lra', LRA_MIN, LRA_MAX, CUSTOM_DEFAULTS.lra, warnings),
      policy, standard: null, linear
    };
  }
  warnings.push('Loudness target is not a platform id or {lufs,tp} object; using the default -14 LUFS / -1 dBTP attenuate-only target.');
  return defaultTarget();
}

// ---- public: targetFor -------------------------------------------------------

// targetFor(platformId | {lufs,tp,...}, opts?) -> a FRESH target object
// { platform, label, lufs, tp, lra, policy, standard, linear }. Platform ids
// are the canonical lowercase LOUDNESS_TARGET_IDS keys (trimmed, exact -
// 'YouTube' is unknown and resolves to the documented default). An object
// input is a custom-target request; junk resolves to DEFAULT_LOUDNESS_TARGET.
// The result never aliases the frozen registry (mutating it is safe).
export function targetFor(platformId, opts = {}) {
  return resolveTarget(platformId, collectWarnings(opts));
}

// ---- public: loudnormArgs (single-pass) --------------------------------------

// The canonical single-pass filter builder (no warnings of its own).
function buildLoudnormFilter(t) {
  return `loudnorm=I=${fmtNum(t.lufs)}:TP=${fmtNum(t.tp)}:LRA=${fmtNum(t.lra)}:linear=${t.linear}`;
}

// loudnormArgs(target, opts?) -> the FFmpeg loudnorm filter string
// `loudnorm=I=<lufs>:TP=<tp>:LRA=<lra>:linear=<bool>` - byte-shape verified
// against audiochain.js's loudnorm stage + the exporter final mix + a live
// 6.1.1 render probe (module header). Accepts a platform id string, a
// {lufs,tp,...} object, or junk (-> documented default + warning). linear
// defaults to true (the exporter's constant-offset choice); an object target
// may set linear:false. Warnings ride opts.warnings.
export function loudnormArgs(target, opts = {}) {
  const t = resolveTarget(target, collectWarnings(opts));
  return buildLoudnormFilter(t);
}

// ---- public: two-pass composition ---------------------------------------------

// Canonical two-pass builder (no warnings of its own): measured_I/measured_TP
// are required (single-pass fallback + warning otherwise); measured_LRA/
// measured_thresh are emitted only when the measurement carries them (loudnorm
// native defaults 0 / -70 apply otherwise - verified that the minimal
// two-pass runs clean). Parameter order is fixed for determinism:
// I, TP, LRA, measured_I, measured_TP, measured_LRA?, measured_thresh?, linear.
function buildTwoPassFilter(measurement, t, warnings) {
  const iLufs = toNum(measurement.integratedLufs);
  const iTp = toNum(measurement.truePeak);
  if (!Number.isFinite(iLufs) || !Number.isFinite(iTp)) {
    warnings.push('Two-pass measurement is missing usable integratedLufs/truePeak; single-pass loudnorm emitted instead.');
    return buildLoudnormFilter(t);
  }
  const lraM = toNum(measurement.loudnessRangeLu);
  const thM = toNum(measurement.threshold);
  let s = `loudnorm=I=${fmtNum(t.lufs)}:TP=${fmtNum(t.tp)}:LRA=${fmtNum(t.lra)}`;
  s += `:measured_I=${fmtNum(iLufs)}:measured_TP=${fmtNum(iTp)}`;
  if (Number.isFinite(lraM)) s += `:measured_LRA=${fmtNum(lraM)}`;
  else warnings.push('Measurement has no loudnessRangeLu; measured_LRA omitted (loudnorm native default 0 applies).');
  if (Number.isFinite(thM)) s += `:measured_thresh=${fmtNum(thM)}`;
  else warnings.push('Measurement has no threshold; measured_thresh omitted (loudnorm native default -70 applies).');
  s += `:linear=${t.linear}`;
  return s;
}

// twoPassLoudnormArgs(measured, target, opts?) -> the two-pass loudnorm
// filter string for a measurement (typically parseLoudnessMeasure output or
// a loudnorm print_format=json first pass) + target. Unusable measurement ->
// the single-pass filter + warning (never throws). Warnings ride opts.warnings.
export function twoPassLoudnormArgs(measured, target, opts = {}) {
  const warnings = collectWarnings(opts);
  const t = resolveTarget(target, warnings);
  if (!isObj(measured)) {
    warnings.push('Two-pass measurement is not an object; single-pass loudnorm emitted instead.');
    return buildLoudnormFilter(t);
  }
  return buildTwoPassFilter(measured, t, warnings);
}

// ---- public: measurement args + parsing ---------------------------------------

// The measure contract (module header MEASURE/CROSS-CHECK notes): ebur128
// with peak mode is the one-pass source for integrated LUFS + true peak;
// astats is the sample-peak/RMS cross-check only (it measures no LUFS).
// Stats print on ffmpeg's STDERR - the GUI captures stderr (the autocut.js
// silencedetect precedent) and feeds the text to parseLoudnessMeasure.
export const LOUDNESS_MEASURE = deepFreeze({
  filter: 'ebur128=peak=true',
  args: Object.freeze(['-af', 'ebur128=peak=true']),
  crossCheckFilter: 'astats=measure_overall=RMS_level+Peak_level'
});

// measureLoudnessArgs() -> the frozen measure contract { filter, args,
// crossCheckFilter }: `args` is the ['-af', <filter>] argv fragment to splice
// into an ffmpeg command (autocut.js shape), `crossCheckFilter` the astats
// sample-peak/RMS cross-check filter. Pure constant - deterministic by
// construction; no opts.
export function measureLoudnessArgs() {
  return LOUDNESS_MEASURE;
}

// First regex match -> finite number, else null (never throws).
function reNum(text, re) {
  const m = re.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

// parseLoudnessMeasure(text, opts?) -> { integratedLufs, truePeak,
// loudnessRangeLu, threshold, samplePeakDb, rmsLevelDb, source } from
// ebur128 / astats / loudnorm-json output text (module header documents the
// three verified shapes + the ebur128 "dBFS"-labelled true-peak quirk).
// Merge rules (fixed, deterministic): source priority loudnorm-json > ebur128
// > astats (loudnorm's own measurement is what two-pass consumes; astats
// sample peak NEVER fills truePeak - different unit, separate field);
// first-wins per field; `source` is the contributing sources joined '+'.
// Missing/unparseable fields are null; junk input never throws (warning when
// opts.warnings is supplied).
export function parseLoudnessMeasure(text, opts = {}) {
  const warnings = collectWarnings(opts);
  const out = {
    integratedLufs: null, truePeak: null, loudnessRangeLu: null,
    threshold: null, samplePeakDb: null, rmsLevelDb: null, source: null
  };
  if (typeof text !== 'string') {
    warnings.push('Loudness measurement output is not text; nothing parsed.');
    return out;
  }
  if (text.trim() === '') return out;
  const sources = [];
  const set = (key, value) => { if (out[key] === null && value !== null) out[key] = value; };

  // --- source 1: loudnorm print_format=json first-pass measurement ---
  const jI = reNum(text, /"input_i"\s*:\s*"(-?\d+(?:\.\d+)?)"/);
  const jTP = reNum(text, /"input_tp"\s*:\s*"(-?\d+(?:\.\d+)?)"/);
  const jLRA = reNum(text, /"input_lra"\s*:\s*"(-?\d+(?:\.\d+)?)"/);
  const jTH = reNum(text, /"input_thresh"\s*:\s*"(-?\d+(?:\.\d+)?)"/);
  if (jI !== null || jTP !== null) {
    sources.push('loudnorm-json');
    set('integratedLufs', jI); set('truePeak', jTP);
    set('loudnessRangeLu', jLRA); set('threshold', jTH);
  }

  // --- source 2: ebur128 (Summary block preferred, frame-log fallback) ---
  const summaryIdx = text.indexOf('Summary:');
  if (summaryIdx >= 0) {
    const scope = text.slice(summaryIdx);
    const eI = reNum(scope, /I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
    const eLRA = reNum(scope, /LRA:\s*(-?\d+(?:\.\d+)?)\s*LU\b/);
    const eTH = reNum(scope, /Threshold:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
    let eTP = null;
    const tpIdx = scope.indexOf('True peak');
    if (tpIdx >= 0) eTP = reNum(scope.slice(tpIdx), /Peak:\s*(-?\d+(?:\.\d+)?)\s*dB(?:FS|TP)?/);
    if (eI !== null || eLRA !== null || eTP !== null || eTH !== null) {
      sources.push('ebur128');
      set('integratedLufs', eI); set('truePeak', eTP);
      set('loudnessRangeLu', eLRA); set('threshold', eTH);
    }
  } else {
    // Frame-log fallback: the last running I: value (frame logs are
    // chronological; no Summary means no final integrated value - the last
    // running value is the best available estimate).
    const matches = [...text.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
    if (matches.length) {
      sources.push('ebur128');
      set('integratedLufs', Number(matches[matches.length - 1][1]));
    }
  }

  // --- source 3: astats (the final "Overall" section preferred) ---
  const lines = text.split('\n');
  let overallIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/\bOverall\s*$/.test(lines[i].trim())) { overallIdx = i; break; }
  }
  // No Overall marker (truncated output): fall back to the full text - the
  // last per-channel values are the approximation (documented).
  const astatsScope = overallIdx >= 0 ? lines.slice(overallIdx).join('\n') : text;
  const aPeak = reNum(astatsScope, /Peak level dB:\s*(-?\d+(?:\.\d+)?)/);
  const aRms = reNum(astatsScope, /RMS level dB:\s*(-?\d+(?:\.\d+)?)/);
  if (aPeak !== null || aRms !== null) {
    sources.push('astats');
    set('samplePeakDb', aPeak); set('rmsLevelDb', aRms);
  }

  out.source = sources.length ? sources.join('+') : null;
  if (out.source === null) {
    warnings.push('No loudness measurement found in the provided text (expected ebur128, astats, or loudnorm json output).');
  }
  return out;
}

// ---- public: masterToTarget (one-click mastering composer) ---------------------

// masterToTarget(input, opts?) -> { filter, target, mode, warnings } - the
// one-click mastering composer: resolves the target (targetFor rules), then
// emits the single-pass loudnorm filter, or - when opts.measurement carries a
// usable { integratedLufs, truePeak } (object, or raw ffmpeg output text run
// through parseLoudnessMeasure) - the two-pass filter (mode 'two-pass').
// Unlike its scalar-returning siblings, THIS function carries its warnings in
// the result object (audiochain.js {chain, warnings} precedent); opts.warnings
// is not touched. Pure + deterministic; frozen inputs are never mutated.
export function masterToTarget(input, opts = {}) {
  const warnings = [];
  const target = resolveTarget(input, warnings);
  const rawMeasurement = isObj(opts) ? opts.measurement : undefined;
  let measurement = null;
  if (typeof rawMeasurement === 'string') {
    measurement = parseLoudnessMeasure(rawMeasurement, { warnings });
  } else if (isObj(rawMeasurement)) {
    measurement = rawMeasurement;
  }
  const usable = measurement !== null
    && Number.isFinite(toNum(measurement.integratedLufs))
    && Number.isFinite(toNum(measurement.truePeak));
  if (usable) {
    return { filter: buildTwoPassFilter(measurement, target, warnings), target, mode: 'two-pass', warnings };
  }
  if (measurement !== null) {
    warnings.push('opts.measurement has no usable integratedLufs/truePeak; single-pass mastering filter emitted.');
  }
  return { filter: buildLoudnormFilter(target), target, mode: 'single-pass', warnings };
}