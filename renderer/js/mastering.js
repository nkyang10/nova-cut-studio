// mastering.js - Sprint 64A (task-108): the Mastering Chain Presets engine
// (research signal N40: the documented mastering workflow - EQ > compressor >
// limiter > loudness target - is exactly what mastering guides and the 2026
// one-click "master" tools run). Pure ESM. This module MAY import audiochain.js
// + loudness.js (the audiorepair.js S63-A precedent: COMPOSE, never duplicate -
// audiochain.js/loudness.js are dependency-free BY CONTRACT and import nothing,
// so no cycle can form): every audiochain stage's filter emission delegates to
// audiochain.stageFilter so the mastered graph is BYTE-COMPOSABLE with the
// S40-B chain output, and the final loudness stage composes the S61 loudness
// target (targetFor) into the audiochain loudnorm stage shape.
//
// EMPIRICAL FILTER VERIFICATION (house pattern; bundled FFmpeg 6.1.1-essentials
// via node_modules/ffmpeg-static, verified with `-h filter=alimiter` + render
// probes BEFORE committing to any option name/shape - this ships real FFmpeg
// commands):
//   limiter -> alimiter     PRESENT ("Audio lookahead limiter"; one input #0
//                  "main", one output). AVOptions from `-h filter=alimiter`:
//                  level_in 0.015625..64 (default 1), level_out 0.015625..64
//                  (default 1), limit 0.0625..1 (default 1), attack 0.1..80 ms
//                  (default 5), release 1..8000 ms (default 50), asc boolean
//                  (default false), asc_level 0..1 (default 0.5), level boolean
//                  "auto level" (default TRUE), latency boolean "compensate
//                  delay" (default false).
//   limit        AVOption is LINEAR 0.0625..1 (= -24..0 dB), but the "dB"
//                  suffix parses and applies correctly EXACTLY like
//                  acompressor/agate/sidechaincompress (S40-A/S62-A): render
//                  probes (440 Hz sine, 0.9 peak, volumedetect) found
//                  limit=-12dB and limit=0.251189 produce IDENTICAL output
//                  (max -12.0 / mean -15.0 dB), limit=-13dB == limit=0.223872
//                  (max -13.0 / mean -16.0), limit=-24dB == limit=0.0630957
//                  (max -24.0 / mean -27.0). Out-of-range dB is REJECTED, not
//                  clamped ("Result too large" for limit=-25dB, below the -24 dB
//                  native minimum; "Unable to parse option value" for the junk
//                  unit "limit=-12xyz"), so the schema band is exactly the
//                  native -24..0 dB and the builder emits "limit=<db>dB".
//   level        the native default TRUE ("auto level") rescales the output
//                  RELATIVE to the limit - probe-verified gain ~= 1/limit
//                  (0.9 peak / limit -12dB -> max 0.0 / mean -3.0 dB = the
//                  limited signal x 3.98; 0.25 peak / limit -6dB -> x 1.996,
//                  output peak 0.499): the absolute ceiling is erased, which
//                  defeats a mastering ceiling (everything would ride at the
//                  ceiling-relative level instead of the ceiling itself). The
//                  builder therefore emits level=false EXPLICITLY (probe-
//                  verified: transparent ABSOLUTE limiting - the output peak
//                  settles at the limit value for -12/-13/-24/-1.5 dB and a
//                  below-limit source passes through unchanged).
//   latency      "compensate delay" (default false): with latency=false the
//                  limiter's lookahead delay rides into the output (a burst
//                  starting at 0.5 s surfaces at 0.502 s with attack=2 ms -
//                  silencedetect), which would drift the A/V sync of a video
//                  export; latency=true compensates EXACTLY (onset bit-
//                  identical to the anull control at 0.500021 s, also with
//                  attack=0.1/release=8000). The builder emits latency=true.
//   attack/release  parse across the product band and genuinely affect
//                  processing (attack=0.1:release=8000 shifts a continuous
//                  -12 dB-limited tone's mean from -15.0 to -26.5 dB). The
//                  product bands ARE the native bands (0.1..80 / 1..8000 ms).
//   asc/asc_level/level_in/level_out stay at their FFmpeg defaults
//                  (false/0.5/1/1) - NOT emitted, to keep the graph byte-
//                  stable (ducking.js precedent: non-default options are
//                  emitted explicitly, filter defaults are documented here
//                  instead). level=false + latency=true above ARE emitted -
//                  both differ from the native defaults.
//   FULL-CHAIN PROBE (the shape that ships): bass+treble EQ -> acompressor
//                  (dB-suffix threshold) -> alimiter=limit=-1.5dB:attack=2:
//                  release=100:level=false:latency=true -> loudnorm=I=-14:TP=-1:
//                  LRA=11:linear=true ran clean on a 440+120 Hz probe and
//                  landed at I: -14.0 LUFS with true peak -8.5 dBFS (ebur128
//                  peak mode) - the composed string hits its S61 target end
//                  to end, ceiling included.
//
// COMPOSE WITH S40-B + S61-A (read-only): the preset stage list composes
// audiochain CHAIN_STAGES ids (gate/noiseRemove/eq/compressor/loudnorm/volume -
// the whitelist below accepts ALL of them, so a custom preset can stack
// denoise/gain around the workflow) + ONE mastering-local "limiter" stage
// (alimiter - the one filter the S40-B stage set does not carry). The registry
// presets themselves stay inside the documented N40 workflow: eq -> compressor
// -> limiter, with the loudness target (loudness.js platform id) composed as
// the FINAL stage - applyMasteringTarget appends the loudnorm stage from
// targetFor(target) at the end when the stage list has no loudnorm stage, and
// REWRITES the params of an existing loudnorm stage in place when it does
// (the target wins - it is the master-to-target contract; ORDER is preserved,
// the audiochain house rule). The composed loudnorm stage emits through
// audiochain.stageFilter, so its string is byte-identical to loudness.js
// loudnormArgs() output (loudness.js pins that parity itself) and to whatever
// the S40-B chain builder emits for the same params - triple parity by
// construction, pinned in tests/mastering.test.mjs.
//
// TWO-PASS BOUNDARY (documented): the in-chain loudnorm stage is the SINGLE-
// pass shape (loudnorm measures while buffering, then applies - the exporter
// final-mix choice). Two-pass measurement composition is masterToTarget()'s
// job in loudness.js (the caller splices its filter at the same chain
// position); the chain model never carries measurement state.
//
// House contract (same as audiochain.js / loudness.js / ducking.js):
//   - pure ESM: no DOM, no node: imports, no module-level mutable state; the
//     only imports are the sibling engines above (audiorepair.js precedent).
//   - deterministic: identical input -> byte-identical output, every run;
//     canonical key orders everywhere, so the output JSON is byte-stable.
//   - junk-tolerant: malformed input never throws; unknown stages/targets are
//     dropped or defaulted, values are repaired or clamped, and a junk input
//     resolves to the MINIMAL master (the default-target loudnorm stage) -
//     still a valid FFmpeg graph. When the caller supplies opts.warnings (an
//     array) each repair pushes one human-readable warning; normalizeMasteringPreset
//     and applyMasteringTarget instead carry warnings in the result object
//     (normalizeChain / masterToTarget precedent).
//   - frozen-input purity: frozen input objects are never written to; returned
//     objects/arrays are always fresh (the frozen registry never aliases).
//
// API:
//   MASTERING_PRESETS / MASTERING_PRESET_IDS / MASTERING_STAGE_IDS /
//   MASTER_STAGES   frozen registry + constants.
//   masterPreset(id) -> a fresh, mutable deep copy of the preset, or null.
//   normalizeMasteringPreset(input) -> { preset, warnings }.
//   applyMasteringTarget(input, target) -> { preset, chain, filter, target,
//     warnings } - composes the chosen loudness target into the chain.
//   masteringChainToFilters(input, opts?) -> the composed FFmpeg filter string.

import { CHAIN_STAGES, CHAIN_STAGE_IDS, stageFilter } from './audiochain.js';
import { targetFor, LOUDNESS_TARGETS } from './loudness.js';

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

// ---- small local helpers (mirrored from audiochain.js/loudness.js - their
// helpers are module-private, so the house pattern duplicates them) ----------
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
// the emitted limiter string composes with the S40-B stage shapes exactly.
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

// ---- the mastering-local stage registry -------------------------------------
// The S40-B chain stages live in audiochain.js CHAIN_STAGES (read-only); this
// module adds the ONE stage the chain stage set does not carry: the peak
// limiter. Schema shape mirrors audiochain.js defineStage: { id, name, params,
// defaults } with defaults derived from the param defaults (they can never
// drift). Schema ranges are PRODUCT ranges and are always a SUBSET of the
// FFmpeg 6.1.1 ranges verified in the header (limit -24..0 dB IS the native
// linear 0.0625..1 band; attack/release are the native bands verbatim), so a
// normalized model can never emit an out-of-range option value.
function defineMasterStage(id, name, params) {
  const defaults = {};
  for (const [key, spec] of Object.entries(params)) defaults[key] = spec.default;
  return deepFreeze({ id, name, params: deepFreeze(params), defaults: deepFreeze(defaults) });
}

export const MASTER_STAGES = deepFreeze({
  limiter: defineMasterStage('limiter', 'Peak Limiter', {
    limitDb: { type: 'number', min: -24, max: 0, default: -1.5, unit: 'dB',
      doc: 'Peak ceiling the limiter clamps to (alimiter limit AVOption is linear 0.0625..1 = -24..0 dB; the builder emits the verified "dB" suffix form). -1.5 dB leaves true-peak headroom under the -1 dBTP loudnorm ceiling; FFmpeg REJECTS out-of-range dB values, so the band is exactly the native one.' },
    attackMs: { type: 'number', min: 0.1, max: 80, default: 2, unit: 'ms',
      doc: 'How fast the limiter clamps an overshoot (alimiter native 0.1..80 ms; filter default 5). 2 ms = a fast mastering attack (probe-verified).' },
    releaseMs: { type: 'number', min: 1, max: 8000, default: 100, unit: 'ms',
      doc: 'How fast gain reduction recovers after the signal drops below the ceiling (alimiter native 1..8000 ms; filter default 50). 100 ms.' }
  })
});

// The recommended mastering signal-flow order (N40: EQ > compressor > limiter
// > loudness): the audiochain order with "limiter" spliced in after the
// compressor; gate/noiseRemove/volume keep their audiochain positions for
// custom presets. Tests pin the derivation invariant (CHAIN_STAGE_IDS + limiter).
export const MASTERING_STAGE_IDS = Object.freeze(
  ['gate', 'noiseRemove', 'eq', 'compressor', 'limiter', 'loudnorm', 'volume']
);

// Resolve a stage id (audiochain or mastering-local) to its schema.
function masterStageSchema(id) {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (FORBIDDEN.has(trimmed)) return null;
  if (Object.hasOwn(MASTER_STAGES, trimmed)) return MASTER_STAGES[trimmed];
  if (Object.hasOwn(CHAIN_STAGES, trimmed)) return CHAIN_STAGES[trimmed];
  return null;
}

// ---- preset registry ---------------------------------------------------------
// Named mastering chains - the documented N40 workflow (eq -> compressor ->
// limiter) + a loudness target from loudness.js. The registry presets stay
// inside the workflow (no gate/noiseRemove/volume); the STAGE WHITELIST still
// accepts every audiochain stage + the limiter, so custom presets can stack
// them. Targets: podcast directories (-16, no downstream processing), Spotify
// (-14, attenuate-only), YouTube (-14, attenuate-only), EBU R128 broadcast
// (-23, two-sided normalize).
export const MASTERING_PRESETS = deepFreeze({
  // S5/S40 podcastVoice parity: the same tone intent (rumble cut + presence
  // lift) and the SAME compressor numbers as CHAIN_PRESETS.podcastVoice, under
  // the N40 workflow with a limiter ceiling and the -16 LUFS podcast target.
  podcastMaster: {
    label: 'Podcast Master',
    description: 'Podcast-directory master (N40 workflow): warm S5/S40-parity voice tone (rumble cut + presence lift), S40 podcastVoice compression numbers, -1.5 dB lookahead-limiter ceiling, composed to the -16 LUFS podcast target (directories apply no downstream processing - the master must hit the target).',
    stages: [
      { id: 'eq', params: { bassGainDb: -2, bassFreqHz: 110, trebleGainDb: 2.5, trebleFreqHz: 4000 } },
      { id: 'compressor', params: { thresholdDb: -18, ratio: 3, attackMs: 12, releaseMs: 180, makeup: 4 } },
      { id: 'limiter', params: { limitDb: -1.5, attackMs: 2, releaseMs: 100 } }
    ],
    target: 'podcast'
  },
  // Music distribution: gentle full-range shelf shaping, light glue
  // compression, tight ceiling, the -14 LUFS social-streaming consensus.
  musicMaster: {
    label: 'Music Master',
    description: 'Music/streaming master (N40 workflow): gentle full-range shelf shaping, light glue compression, tight -1 dB ceiling, composed to the -14 LUFS Spotify target (the social-streaming consensus; platforms attenuate over-target content only).',
    stages: [
      { id: 'eq', params: { bassGainDb: -1, bassFreqHz: 80, trebleGainDb: 1, trebleFreqHz: 8000 } },
      { id: 'compressor', params: { thresholdDb: -14, ratio: 2, attackMs: 10, releaseMs: 150, makeup: 1 } },
      { id: 'limiter', params: { limitDb: -1, attackMs: 2, releaseMs: 50 } }
    ],
    target: 'spotify'
  },
  // Voiceover for video platforms: intelligibility-forward tone, moderate
  // compression, YouTube -14 (video platforms normalize attenuate-only).
  voiceMaster: {
    label: 'Voice Master',
    description: 'Voiceover master for video platforms (N40 workflow): rumble cut + presence/air lift for intelligibility, moderate compression, -2 dB ceiling, composed to the -14 LUFS YouTube target (video platforms normalize attenuate-only).',
    stages: [
      { id: 'eq', params: { bassGainDb: -1.5, bassFreqHz: 90, trebleGainDb: 3, trebleFreqHz: 5000 } },
      { id: 'compressor', params: { thresholdDb: -16, ratio: 2.5, attackMs: 8, releaseMs: 150, makeup: 2 } },
      { id: 'limiter', params: { limitDb: -2, attackMs: 1, releaseMs: 80 } }
    ],
    target: 'youtube'
  },
  // S40 broadcast parity tone/compression + the EBU R128 compliance target.
  broadcastMaster: {
    label: 'Broadcast Master',
    description: 'EBU R128 broadcast master (N40 workflow): S40-broadcast-parity tone and compression, -1 dB ceiling, composed to the -23 LUFS / -1 dBTP broadcast target (two-sided normalize compliance).',
    stages: [
      { id: 'eq', params: { bassGainDb: -1.5, bassFreqHz: 100, trebleGainDb: 2, trebleFreqHz: 5000 } },
      { id: 'compressor', params: { thresholdDb: -20, ratio: 4, attackMs: 10, releaseMs: 200, makeup: 3 } },
      { id: 'limiter', params: { limitDb: -1, attackMs: 2, releaseMs: 100 } }
    ],
    target: 'broadcast'
  }
});

export const MASTERING_PRESET_IDS = Object.freeze(Object.keys(MASTERING_PRESETS));

// masterPreset(id) -> a fresh, mutable deep copy of the preset (the frozen
// registry never leaks into project state), or null for unknown ids
// (audiochain.presetChain precedent; ids are trimmed).
export function masterPreset(id) {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (FORBIDDEN.has(trimmed) || !Object.hasOwn(MASTERING_PRESETS, trimmed)) return null;
  return JSON.parse(JSON.stringify(MASTERING_PRESETS[trimmed]));
}

// ---- preset normalization ------------------------------------------------------
// normalizeMasterParams(stageId, raw, warnings) mirrors audiochain.js
// normalizeParams EXACTLY (same semantics, same warning texts) against the
// merged schema (CHAIN_STAGES for audiochain ids, MASTER_STAGES for the
// limiter): absent params -> defaults silently (presets rely on this);
// non-finite -> default + warning; out of range -> clamp + warning; wrong type
// -> default + warning; numeric strings accepted and canonicalized (the
// mediaorg rating precedent); numbers round to 6 decimals; unknown param keys
// dropped with a warning. Params come out in schema order -> the normalized
// preset JSON is byte-stable.
function normalizeMasterParams(stageId, raw, warnings) {
  const schema = masterStageSchema(stageId).params;
  let src = null;
  if (raw === undefined || raw === null) {
    // absent params == all defaults (presets and lean chains rely on this)
  } else if (isObj(raw)) {
    src = raw;
  } else {
    warnings.push(`The "${stageId}" stage parameters are not an object; using defaults.`);
  }
  const out = {};
  for (const [key, spec] of Object.entries(schema)) {
    const value = src && Object.hasOwn(src, key) ? src[key] : undefined;
    if (spec.type === 'number') {
      if (value === undefined) { out[key] = spec.default; continue; }
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        warnings.push(`Parameter "${key}" is not a finite number; using ${spec.default}${spec.unit ? ' ' + spec.unit : ''}.`);
        out[key] = spec.default;
        continue;
      }
      const clamped = clampNum(n, spec.min, spec.max);
      if (n < spec.min || n > spec.max) warnings.push(`Parameter "${key}" ${n} clamped to ${clamped}.`);
      out[key] = round6(clamped);
    } else if (spec.type === 'boolean') {
      if (value === undefined) { out[key] = spec.default; continue; }
      if (typeof value !== 'boolean') {
        warnings.push(`Parameter "${key}" is not a boolean; using ${spec.default}.`);
        out[key] = spec.default;
      } else {
        out[key] = value;
      }
    } else { // enum
      if (value === undefined) { out[key] = spec.default; continue; }
      if (typeof value !== 'string' || !spec.enum.includes(value)) {
        warnings.push(`Parameter "${key}" is not one of ${spec.enum.join('|')}; using ${spec.default}.`);
        out[key] = spec.default;
      } else {
        out[key] = value;
      }
    }
  }
  if (src) {
    for (const key of Object.keys(src)) {
      if (!Object.hasOwn(schema, key)) warnings.push(`Unknown "${stageId}" parameter "${key.slice(0, 30)}" dropped.`);
    }
  }
  return out;
}

const DEFAULT_LABEL = 'Custom Master';

// resolvePreset(input, warnings) -> the canonical preset { id, label,
// description, stages, target } (canonical key order, fresh objects):
//   - string input: a registry id (trimmed) copies label/description/stages/
//     target from the frozen registry; an unknown id warns and builds an empty
//     stage list (the target stays null -> the compose-time default applies);
//   - object input: the caller's own preset - stages normalized (whitelist:
//     every CHAIN_STAGE_IDS id + "limiter"; one stage per type, FIRST occurrence
//     wins - the audiochain duplicate policy; non-object junk dropped; params
//     repaired per schema); label/description optional strings (absent -> the
//     default label / empty description); target: a known loudness platform id
//     (trimmed) is kept, an object is kept as a FRESH copy (its values are
//     repaired at compose time by targetFor), anything else warns and nulls;
//   - junk input: empty stage list + default label + a warning.
// The input is NEVER mutated (frozen-input pure).
function resolvePreset(input, warnings) {
  let id = null;
  let label = DEFAULT_LABEL;
  let description = '';
  let stagesIn = null;
  let targetIn;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!FORBIDDEN.has(trimmed) && Object.hasOwn(MASTERING_PRESETS, trimmed)) {
      const reg = MASTERING_PRESETS[trimmed];
      id = trimmed;
      label = reg.label;
      description = reg.description;
      stagesIn = reg.stages;
      targetIn = reg.target;
    } else {
      warnings.push(`Mastering preset "${trimmed.slice(0, 30)}" is not a registered preset id; building an empty stage list.`);
    }
  } else if (isObj(input)) {
    stagesIn = Array.isArray(input.stages) ? input.stages : null;
    if (!Array.isArray(input.stages)) warnings.push('Mastering preset "stages" is not an array; using an empty stage list.');
    targetIn = input.target;
    if (typeof input.label === 'string' && input.label.trim() !== '') label = input.label.trim();
    else if (input.label !== undefined) warnings.push('Mastering preset "label" is not a non-empty string; using the default.');
    if (typeof input.description === 'string') description = input.description.trim();
    else if (input.description !== undefined) warnings.push('Mastering preset "description" is not a string; using an empty one.');
  } else {
    warnings.push('Mastering preset is not a preset id or object; building an empty stage list.');
  }
  // stages: whitelist + first-wins dedupe + schema repair, input order preserved
  const stages = [];
  const seen = new Set();
  for (const raw of stagesIn ?? []) {
    if (!isObj(raw) || FORBIDDEN.has(String(raw.id ?? ''))) {
      warnings.push('Dropped a mastering stage that is not an object.');
      continue;
    }
    const sid = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!masterStageSchema(sid)) {
      warnings.push(`Dropped unknown mastering stage "${sid.slice(0, 30)}".`);
      continue;
    }
    if (seen.has(sid)) {
      warnings.push(`Duplicate "${sid}" stage dropped (one stage per type; the first occurrence is kept).`);
      continue;
    }
    seen.add(sid);
    stages.push({ id: sid, params: normalizeMasterParams(sid, raw.params, warnings) });
  }
  // target: canonicalize the input shape (id string / fresh object copy / null);
  // value repair happens at compose time via loudness.js targetFor.
  let target = null;
  if (targetIn !== undefined) {
    if (typeof targetIn === 'string') {
      const t = targetIn.trim();
      if (!FORBIDDEN.has(t) && Object.hasOwn(LOUDNESS_TARGETS, t)) target = t;
      else warnings.push(`Mastering preset target "${t.slice(0, 30)}" is not a loudness platform id; ignored (the default target applies at compose time).`);
    } else if (isObj(targetIn)) {
      target = { ...targetIn };
    } else {
      warnings.push('Mastering preset target is not a platform id or object; ignored (the default target applies at compose time).');
    }
  }
  return { id, label, description, stages, target };
}

// normalizeMasteringPreset(input) -> { preset, warnings } (result-carried,
// normalizeChain precedent). Idempotent: normalize(normalize(x).preset).preset
// deep-equals normalize(x).preset (the canonical form is a fixed point).
export function normalizeMasteringPreset(input) {
  const warnings = [];
  const preset = resolvePreset(input, warnings);
  return { preset, warnings };
}

// ---- chain composition ----------------------------------------------------------
// The loudnorm stage params for a resolved S61 target. The product ranges are
// identical on both sides (loudness.js: lufs -40..-5 / tp -9..0 / lra 1..20 ==
// the audiochain loudnorm schema), so the composed params are always in range
// and canonical (linear is a boolean) - no repair can fire.
function loudnormParamsFor(target) {
  return { targetLufs: target.lufs, truePeakDb: target.tp, lra: target.lra, linear: target.linear };
}

// composeChain(preset, resolvedTarget) -> the mastered chain: the preset's
// stages (fresh copies, input order preserved) with the loudness target
// composed in - an EXISTING loudnorm stage gets its params REWRITTEN in place
// (the target wins; order preserved, the audiochain house rule), otherwise the
// loudnorm stage is APPENDED at the end (the N40 workflow's final step).
function composeChain(preset, target) {
  const stages = preset.stages.map(s => ({ id: s.id, params: { ...s.params } }));
  const params = loudnormParamsFor(target);
  const idx = stages.findIndex(s => s.id === 'loudnorm');
  if (idx >= 0) stages[idx] = { id: 'loudnorm', params };
  else stages.push({ id: 'loudnorm', params });
  return stages;
}

// limiterFilter(params) -> the alimiter filter string (empirically verified
// shape, module header): limit in the verified "dB" form + attack/release in ms
// + the pinned level=false (absolute ceiling; the native auto-level default
// would erase it) + latency=true (A/V-sync-safe delay compensation). Params are
// silently re-repaired here exactly like audiochain.stageFilter does, so the
// string is ALWAYS valid for a known stage - no NaN/Infinity/junk can reach
// the graph. asc/asc_level/level_in/level_out stay at their FFmpeg defaults
// (header) - not emitted.
function limiterFilter(stage) {
  const p = normalizeMasterParams('limiter', stage.params, []);
  return `alimiter=limit=${fmtNum(p.limitDb)}dB:attack=${fmtNum(p.attackMs)}:release=${fmtNum(p.releaseMs)}:level=false:latency=true`;
}

// masterStageFilter(stage) -> one stage's filter string. Audiochain stages
// delegate to audiochain.stageFilter (BYTE-PARITY with the S40-B builder by
// construction); the limiter stage uses limiterFilter.
function masterStageFilter(stage) {
  if (stage.id === 'limiter') return limiterFilter(stage);
  return stageFilter(stage);
}

// emitChain(stages) -> comma-joined filter string (chainToFilters shape).
function emitChain(stages) {
  return stages.map(masterStageFilter).filter(s => typeof s === 'string' && s).join(',');
}

// ---- public: applyMasteringTarget ------------------------------------------------
// applyMasteringTarget(input, target) -> { preset, chain, filter, target,
// warnings } - the builder model's compose step: resolve the preset (registry
// id or object), resolve the loudness target through loudness.js targetFor
// rules (a platform id string, a {lufs,tp,...} custom object, or - when target
// is undefined - the preset's OWN target; junk resolves to the documented
// default -14 LUFS / -1 dBTP attenuate-only target + warning), compose the
// chain (loudnorm stage from the target), emit the filter. Warnings ride the
// RESULT object (masterToTarget precedent; opts-style collection is
// masteringChainToFilters's job). The returned preset carries the canonical
// target input (trimmed id / fresh object copy / null); the returned target is
// the fresh resolved loudness.js target object (never aliased).
export function applyMasteringTarget(input, target) {
  const warnings = [];
  const preset = resolvePreset(input, warnings);
  const targetInput = target === undefined ? preset.target : (isObj(target) ? { ...target } : target);
  const resolved = targetFor(targetInput, { warnings });
  const chain = composeChain(preset, resolved);
  return {
    preset: { ...preset, target: targetInput },
    chain,
    filter: emitChain(chain),
    target: resolved,
    warnings
  };
}

// ---- public: masteringChainToFilters ----------------------------------------------
// masteringChainToFilters(input, opts?) -> the composed FFmpeg filter string -
// the preset's stages in order + the composed loudness target, comma-joined;
// every audiochain segment is byte-identical to audiochain.stageFilter output
// (delegated emission) and the final loudnorm segment is byte-identical to
// loudness.js loudnormArgs() (pinned in the tests). opts: { target?, warnings? }
// - opts.target overrides the preset's own target (same resolution rules as
// applyMasteringTarget's second argument); opts.warnings (an array) collects
// repair notices. Unknown/junk input NEVER throws: it resolves to the minimal
// master (empty stage list + the default-target loudnorm stage) + warnings -
// still a valid FFmpeg graph.
export function masteringChainToFilters(input, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : [];
  const preset = resolvePreset(input, warnings);
  const targetInput = o.target === undefined ? preset.target : (isObj(o.target) ? { ...o.target } : o.target);
  const resolved = targetFor(targetInput, { warnings });
  return emitChain(composeChain(preset, resolved));
}