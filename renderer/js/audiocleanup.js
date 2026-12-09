// audiocleanup.js - Sprint 66A (task-109): the Guided Audio-Cleanup engine.
// Pure ESM. Composes with audiorepair.js (S63-A: REPAIR_PRESETS,
// REPAIR_CANONICAL_ORDER, normalizeRepairOptions, composeRepairChains -
// READ-ONLY) and consumes the measurement shapes metering.js (S65-A)
// produces (parseAstats/parseEbur128 - READ-ONLY). This module imports
// audiorepair.js ONLY (the house dependency-free exception audiorepair.js
// itself makes for audiochain.js): the cleanup rules must emit EXACTLY the
// S63 preset shapes, never a second copy of the filter knowledge.
//
// WHAT IT IS: the deterministic RULES layer of the "Clean audio" guided
// workflow. The GUI measures the track (ffmpeg ebur128/astats via
// metering.meterArgs + parsers, plus its own spectral probes for hum /
// sibilance / clicks), hands the structured measurements in here, and gets
// back (1) per-condition repair SUGGESTIONS with a REASON each, and (2) a
// cleanup PLAN - the canonically ordered preset list + the single composed
// filter string - that the GUI applies as ONE undo step.
//
// MEASUREMENTS INPUT SCHEMA (every field optional; junk degrades per rule
// with a warning, never throws - see JUNK TOLERANCE below):
//   noiseFloorDb  number  - estimated noise floor in dBFS (the GUI may pass
//                  its own estimate; an explicit value always wins).
//   astats        string | object - the floor DERIVATION source, used only
//                  when noiseFloorDb is absent:
//                    * string: raw astats stderr text - this engine reads the
//                      filter's OWN "Noise floor dB" key, LAST-OCCURRENCE-
//                      WINS (the Overall block trails the channel blocks;
//                      the metering last-wins precedent). "-inf" normalizes
//                      to null (the metering dbNum precedent - the
//                      digital-silence marker is not a reading).
//                    * object: a parseAstats(...) result - the parser keeps
//                      "RMS trough" (the quietest RMS window) but not the
//                      raw Noise-floor line, so rmsTrough is the documented
//                      floor surrogate.
//                  ebur128 contributes NOTHING to the floor (it measures
//                  K-weighted loudness, not the noise floor) - documented.
//   hum           boolean | { freq } | 50 | 60 | '50' | '60'
//                 - hum DETECTION is the GUI's job (a spectral probe); this
//                 engine only reads it. true / an object without a usable
//                 freq / other truthy junk -> detected at the 50 Hz default
//                 (warned). { freq } must be 50 or 60 (numeric string
//                 accepted - the house precedent), else the 50 Hz default
//                 (warned). Extra keys on the hum object (e.g. levelDb) are
//                 measurement context and are ignored silently.
//   sibilanceDb   number  - measured sibilance-band (harsh-highs) level in
//                  dBFS. Derivation hint for the GUI: an astats run AFTER a
//                  high-pass (e.g. -af "highpass=f=5000,astats") - its RMS
//                  level IS the sibilance-band level.
//   clickCount    number  - detected impulsive-click event count (>= 0;
//                  fractional counts round; negatives warn + clamp to 0).
//
// RULES (documented thresholds; each rule is a pure function of ONE
// measurement field and fires only when its condition is met - "strictly
// above" for the dB thresholds):
//   noiseFloor -> denoise   fires when noiseFloorDb > -50 dBFS. Rationale:
//                  -50 is the audibility boundary above the S5/S40-B parity
//                  reference (afftdn nf=-55): a floor at or below -50 IS the
//                  clean reference; above it is audible room/hiss noise.
//                  params: noiseFloorDb = clamp(measured, -80, -20) - the
//                  afftdn nf band AND the S63 probe rule that nf must sit
//                  near the TRUE floor or the filter under-reduces;
//                  reductionDb ramps LINEARLY with severity:
//                  f = (floor - (-50)) / 30 clamped 0..1, then
//                  12 + round(12*f)  ->  -50 dBFS: 12 dB (S5 parity),
//                  -35: 18, -20 dBFS and above: 24 dB (double parity - past
//                  this more reduction artefacts on voice; the S63 probe
//                  showed nr 12->24 buys little on stationary noise).
//                  trackNoise/noiseType stay at the S5/S40-B parity defaults.
//   hum        -> deHum     fires when hum is detected. params: { freq }
//                  ONLY - depthDb -40 / q 30 / harmonics true stay at the
//                  probe-verified S63 defaults (the fundamental + 2nd/3rd
//                  harmonic notches).
//   sibilance  -> deEss     fires when sibilanceDb > -35 dBFS: a sibilance
//                  band louder than -35 dBFS is harsh-highs territory over a
//                  typical voice program. params: maxReductionDb ramps
//                  LINEARLY: f = (db - (-35)) / 15 clamped 0..1, then
//                  6 + round(18*f)  ->  -35: 6 dB (gentle), -27.5: 15,
//                  -20 dBFS and above: 24 dB (the preset default = half the
//                  deesser's 48 dB ceiling). intensity stays at the 0.7
//                  default ON PURPOSE: the filter scales it pow(i,5), so a
//                  keyed intensity would be misleading (the response
//                  saturates - see the S63 probe log).
//   impulses   -> deClick   fires when clickCount >= 1 (any detected click
//                  merits cleanup; the S63 transparency probe shows default
//                  adeclick settings leave a clean source bit-identical).
//                  params: intensity ramps with the count:
//                  f = count/50 clamped 0..1, then 0.6 + 0.4*f  ->  count 1:
//                  0.608 (adeclick t=4, inside the probe-verified t=1..8
//                  narrow-impulse removal band), count >= 50: 1.0 (t=1,
//                  maximum detection). window/overlap/arorder/burst stay at
//                  the defaults. NOTE (S63 limitation, do not "fix"):
//                  adeclick removes NARROW impulses only - wide bursts need
//                  a different tool.
//
// ONE-UNDO-STEP CONTRACT (the engine half): a cleanup plan is PURE DATA -
// a deep-frozen, JSON-serializable { presets, filter, warnings } object
// with no functions - and its filter is ONE comma-joined FFmpeg filtergraph
// string composed through audiorepair composeRepairChains (the canonical
// deClick -> deHum -> denoise -> deEss order, exactly what S63 emits for
// the same set). The GUI (S66-B) applies a plan by replacing the track's
// cleanup filtergraph with plan.filter in a SINGLE state mutation + ONE
// pushHistory - undo/redo therefore moves the whole cleanup as one step.
// The engine never touches app state; it only shapes the plan.
//
// JUNK TOLERANCE (house pattern): non-object/missing measurements, junk
// fields and junk opts never throw - every degradation warns and the
// affected rule is skipped (or falls back to its documented default). The
// fallback for missing/junk measurements is an EMPTY plan
// ({ presets: [], filter: '', warnings }). A valid empty object ({} -
// nothing measured / nothing wrong) yields an empty plan WITHOUT warnings.
// Numeric strings are accepted and canonicalized (the house
// numeric-string precedent). Outputs are frozen; inputs are never mutated;
// every result is deterministic (no Date/random/iteration-order effects).
import {
  REPAIR_PRESETS,
  REPAIR_CANONICAL_ORDER,
  normalizeRepairOptions,
  composeRepairChains
} from './audiorepair.js';

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

// ---- small local helpers (house style; mirrors audiorepair.js) -------------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (n) => Math.round(n * 1e6) / 1e6;
const round2 = (n) => Math.round(n * 100) / 100;

const deepFreeze = (o) => {
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(o);
};

// Safe junk description for warning text (never JSON.stringify arbitrary
// input - a cyclic or huge value must not blow up the warning path).
const describeValue = (v) => {
  if (typeof v === 'string') return `the string ${JSON.stringify(v.length > 30 ? v.slice(0, 30) : v)}`;
  if (typeof v === 'number') return String(v);
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'an array';
  return `a ${typeof v}`;
};

// ---- the rules registry ----------------------------------------------------
// One rule per measured condition, 1:1 onto the four S63 repair presets.
// The thresholds/ramps live in CLEANUP_THRESHOLDS so the tests pin them in
// ONE place; each rule's doc states the trigger + the intensity mapping.
export const CLEANUP_RULE_IDS = Object.freeze(['noiseFloor', 'hum', 'sibilance', 'impulses']);

export const CLEANUP_THRESHOLDS = deepFreeze({
  noiseFloorDb: -50,        // denoise fires STRICTLY above (dBFS)
  sibilanceDb: -35,         // deEss fires STRICTLY above (dBFS)
  clickMinCount: 1,         // deClick fires at or above (count)
  humFrequencies: Object.freeze([50, 60]), // the deHum freq enum (S63)
  noiseFloorTopDb: -20,     // denoise reductionDb ramp top (also the afftdn
                            // nf product-band top - the clamp below)
  sibilanceTopDb: -20,      // deEss maxReductionDb ramp top
  denoiseReductionDb: Object.freeze({ min: 12, max: 24 }), // S5 parity -> double parity
  deEssReductionDb: Object.freeze({ min: 6, max: 24 }),    // gentle -> preset default
  deClickIntensity: Object.freeze({ base: 0.6, fullAtCount: 50 }) // t=4 -> t=1 band
});

export const CLEANUP_RULES = deepFreeze({
  noiseFloor: {
    id: 'noiseFloor', presetId: 'denoise', input: 'noiseFloorDb',
    doc: 'Noise floor above the -50 dBFS audibility boundary -> denoise; noiseFloorDb = clamp(measured, -80, -20), reductionDb ramps 12..24 dB linearly with the floor severity (-50 -> 12, -20+ -> 24).'
  },
  hum: {
    id: 'hum', presetId: 'deHum', input: 'hum',
    doc: 'Mains hum detected at 50/60 Hz -> deHum{freq}; depth/Q/harmonics stay at the probe-verified S63 defaults. Detection itself is the GUI\'s job; junk frequencies fall back to 50 Hz with a warning.'
  },
  sibilance: {
    id: 'sibilance', presetId: 'deEss', input: 'sibilanceDb',
    doc: 'Sibilance-band level above -35 dBFS -> deEss; maxReductionDb ramps 6..24 dB linearly with the level severity (-35 -> 6, -20+ -> 24). intensity stays at the 0.7 default (the pow(i,5) response saturates - a keyed intensity would mislead).'
  },
  impulses: {
    id: 'impulses', presetId: 'deClick', input: 'clickCount',
    doc: 'At least 1 detected impulsive click -> deClick; intensity ramps 0.6..1.0 with the count (1 -> 0.608 = adeclick t=4, >= 50 -> 1.0 = t=1, both inside the probe-verified removal band). Narrow impulses only (documented adeclick limitation).'
  }
});

// Rule ids in the S63 canonical preset order (deClick, deHum, denoise,
// deEss) - suggestions and plan presets are emitted in THAT order, so the
// same measurement SET always yields the same output (determinism across
// input-key orderings).
const RULES_BY_PRESET = new Map(CLEANUP_RULE_IDS.map((id) => [CLEANUP_RULES[id].presetId, id]));
const ORDERED_RULE_IDS = REPAIR_CANONICAL_ORDER
  .map((presetId) => RULES_BY_PRESET.get(presetId))
  .filter((id) => id !== undefined);

// ---- measurement normalization ----------------------------------------------
// Every reader is a pure function of the measurements object: it returns
// null when the field is absent/unusable (with a warning when the field was
// PRESENT but junk - an absent field is a legitimate "not measured").
const ASTATS_FLOOR_RE = /Noise floor dB:\s*(-?\d+(?:\.\d+)?|-inf)/g;

function readDbField(src, key, ruleName, warnings) {
  if (!Object.hasOwn(src, key) || src[key] === undefined || src[key] === null) return null;
  const n = toNum(src[key]);
  if (!Number.isFinite(n)) {
    warnings.push(`Measurement "${key}" is not a finite number; the ${ruleName} rule is skipped.`);
    return null;
  }
  return n;
}

function readNoiseFloor(src, warnings) {
  // An explicit noiseFloorDb always wins; junk on the explicit field warns +
  // skips the rule (NO silent fallback to astats - predictability).
  if (Object.hasOwn(src, 'noiseFloorDb') && src.noiseFloorDb !== undefined && src.noiseFloorDb !== null) {
    const n = toNum(src.noiseFloorDb);
    if (!Number.isFinite(n)) {
      warnings.push('Measurement "noiseFloorDb" is not a finite number; the noise-floor rule is skipped.');
      return null;
    }
    return n;
  }
  if (!Object.hasOwn(src, 'astats') || src.astats === undefined || src.astats === null) return null;
  const a = src.astats;
  if (typeof a === 'string') {
    // Raw astats stderr text: the filter's own "Noise floor dB" key,
    // LAST-OCCURRENCE-WINS (Overall trails the channel blocks; the
    // metering last-wins precedent). -inf -> null (dbNum precedent).
    let floor = null;
    for (const m of a.matchAll(ASTATS_FLOOR_RE)) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) floor = n;
    }
    return floor;
  }
  if (isObj(a)) {
    // parseAstats(...) result: rmsTrough is the documented floor surrogate
    // (the quietest RMS window; the parser does not keep the raw line).
    if (a.rmsTrough === undefined || a.rmsTrough === null) return null;
    const n = toNum(a.rmsTrough);
    if (!Number.isFinite(n)) {
      warnings.push('Measurement "astats.rmsTrough" is not a finite number; the noise-floor derivation is skipped.');
      return null;
    }
    return n;
  }
  warnings.push('Measurement "astats" is not a string or object; the noise-floor derivation is skipped.');
  return null;
}

function readHum(src, warnings) {
  if (!Object.hasOwn(src, 'hum')) return null;
  const h = src.hum;
  if (h === undefined || h === null || h === false) return null;
  const missingFreq = 'Hum is detected without a usable frequency; assuming 50 Hz (the deHum default).';
  if (h === true) {
    warnings.push(missingFreq);
    return { freq: 50 };
  }
  if (isObj(h)) {
    if (h.freq === undefined || h.freq === null) {
      warnings.push(missingFreq);
      return { freq: 50 };
    }
    const n = toNum(h.freq);
    if (n === 50 || n === 60) return { freq: n };
    warnings.push(`Hum frequency ${describeValue(h.freq)} is not 50 or 60; assuming 50 Hz.`);
    return { freq: 50 };
  }
  if (typeof h === 'number' || typeof h === 'string') {
    const n = toNum(h);
    if (n === 50 || n === 60) return { freq: n };
    warnings.push(`Hum frequency ${describeValue(h)} is not 50 or 60; assuming 50 Hz.`);
    return { freq: 50 };
  }
  warnings.push('The hum detection value is not usable; assuming hum detected at 50 Hz.');
  return { freq: 50 };
}

function readClickCount(src, warnings) {
  if (!Object.hasOwn(src, 'clickCount') || src.clickCount === undefined || src.clickCount === null) return null;
  const n = toNum(src.clickCount);
  if (!Number.isFinite(n)) {
    warnings.push('Measurement "clickCount" is not a finite number; the impulse rule is skipped.');
    return null;
  }
  if (n < 0) {
    warnings.push('Measurement "clickCount" is negative; clamped to 0 (no de-click suggestion).');
    return 0;
  }
  return Math.round(n);
}

function normalizeMeasurements(measurements, warnings) {
  const conds = { noiseFloorDb: null, hum: null, sibilanceDb: null, clickCount: null };
  if (!isObj(measurements)) {
    warnings.push('Cleanup measurements are missing or not an object; no cleanup conditions can be evaluated (empty plan).');
    return conds;
  }
  conds.noiseFloorDb = readNoiseFloor(measurements, warnings);
  conds.hum = readHum(measurements, warnings);
  conds.sibilanceDb = readDbField(measurements, 'sibilanceDb', 'sibilance', warnings);
  conds.clickCount = readClickCount(measurements, warnings);
  return conds;
}

// ---- opts normalization -------------------------------------------------------
// opts = { rules?: string[] } - the subset of rules to apply (the GUI's
// per-checklist override surface). Absent/unknown shape -> every rule (with
// a warning); an explicit EMPTY array is a deliberate opt-out (empty plan,
// no warning).
function resolveRuleSelection(opts, warnings) {
  if (opts === undefined || opts === null) return new Set(CLEANUP_RULE_IDS);
  if (!isObj(opts)) {
    warnings.push('Cleanup options are not an object; suggesting every rule.');
    return new Set(CLEANUP_RULE_IDS);
  }
  if (!Object.hasOwn(opts, 'rules') || opts.rules === undefined || opts.rules === null) {
    return new Set(CLEANUP_RULE_IDS);
  }
  const rules = opts.rules;
  if (!Array.isArray(rules)) {
    warnings.push('Cleanup option "rules" is not an array; suggesting every rule.');
    return new Set(CLEANUP_RULE_IDS);
  }
  const selected = new Set();
  for (const raw of rules) {
    if (typeof raw !== 'string' || FORBIDDEN.has(raw.trim())) {
      warnings.push('Dropped a cleanup rule entry that is not a string.');
      continue;
    }
    const id = raw.trim();
    if (!Object.hasOwn(CLEANUP_RULES, id)) {
      warnings.push(`Unknown cleanup rule "${id.slice(0, 30)}" dropped.`);
      continue;
    }
    selected.add(id);
  }
  return selected;
}

// ---- rule evaluation ----------------------------------------------------------
// Each rule is a pure function of its ONE condition field: fire check ->
// linear severity ramp -> params through normalizeRepairOptions (the S63
// load path: schema-order keys, range clamping, junk-free by construction)
// -> a REASON string quoting the measured value.
function evaluateRule(ruleId, conds) {
  const T = CLEANUP_THRESHOLDS;
  if (ruleId === 'noiseFloor') {
    const floor = conds.noiseFloorDb;
    if (floor === null || floor <= T.noiseFloorDb) return null;
    const nfSpec = REPAIR_PRESETS.denoise.params.noiseFloorDb; // -80..-20 band
    const noiseFloorDb = round6(clampNum(floor, nfSpec.min, nfSpec.max));
    const f = clampNum((floor - T.noiseFloorDb) / (T.noiseFloorTopDb - T.noiseFloorDb), 0, 1);
    const reductionDb = T.denoiseReductionDb.min
      + Math.round((T.denoiseReductionDb.max - T.denoiseReductionDb.min) * f);
    const { params, warnings } = normalizeRepairOptions('denoise', { noiseFloorDb, reductionDb });
    return {
      ruleId, presetId: 'denoise', params, warnings,
      reason: `Noise floor measured at ${round2(floor)} dBFS - above the ${T.noiseFloorDb} dBFS cleanup threshold; ${reductionDb} dB reduction keyed to the floor.`,
      measured: { noiseFloorDb: floor }
    };
  }
  if (ruleId === 'hum') {
    const hum = conds.hum;
    if (hum === null) return null;
    const { params, warnings } = normalizeRepairOptions('deHum', { freq: hum.freq });
    return {
      ruleId, presetId: 'deHum', params, warnings,
      reason: `Mains hum detected at ${hum.freq} Hz - the fundamental and its harmonics are notched at the probe-verified defaults.`,
      measured: { freq: hum.freq }
    };
  }
  if (ruleId === 'sibilance') {
    const db = conds.sibilanceDb;
    if (db === null || db <= T.sibilanceDb) return null;
    const f = clampNum((db - T.sibilanceDb) / (T.sibilanceTopDb - T.sibilanceDb), 0, 1);
    const maxReductionDb = T.deEssReductionDb.min
      + Math.round((T.deEssReductionDb.max - T.deEssReductionDb.min) * f);
    const { params, warnings } = normalizeRepairOptions('deEss', { maxReductionDb });
    return {
      ruleId, presetId: 'deEss', params, warnings,
      reason: `Sibilance-band level measured at ${round2(db)} dBFS - above the ${T.sibilanceDb} dBFS threshold; ${maxReductionDb} dB max reduction keyed to the level.`,
      measured: { sibilanceDb: db }
    };
  }
  // impulses
  const count = conds.clickCount;
  if (count === null || count < T.clickMinCount) return null;
  const f = clampNum(count / T.deClickIntensity.fullAtCount, 0, 1);
  const intensity = round6(T.deClickIntensity.base + (1 - T.deClickIntensity.base) * f);
  const { params, warnings } = normalizeRepairOptions('deClick', { intensity });
  return {
    ruleId, presetId: 'deClick', params, warnings,
    reason: `${count} impulsive click${count === 1 ? '' : 's'} detected - de-click intensity ${intensity} keyed to the count.`,
    measured: { clickCount: count }
  };
}

// ---- public API -----------------------------------------------------------------
// suggestRepairs(measurements, opts) -> { suggestions, warnings } (frozen).
// suggestions is in the S63 canonical preset order; each entry:
//   { ruleId, presetId, params, reason, measured }
// - params: the FULL normalized S63 param set (schema-order keys).
// - reason: why the rule fired, quoting the measured value.
// - measured: the triggering reading ({ noiseFloorDb } | { freq } |
//   { sibilanceDb } | { clickCount }).
export function suggestRepairs(measurements, opts) {
  const warnings = [];
  const conds = normalizeMeasurements(measurements, warnings);
  const selected = resolveRuleSelection(opts, warnings);
  const suggestions = [];
  for (const ruleId of ORDERED_RULE_IDS) {
    if (!selected.has(ruleId)) continue;
    const s = evaluateRule(ruleId, conds);
    if (s) suggestions.push(s);
  }
  // Rule params are curated (in-band by construction) so their normalize
  // warnings are empty in practice; merged defensively anyway, after the
  // measurement/opts warnings (house warning order).
  for (const s of suggestions) warnings.push(...s.warnings);
  return deepFreeze({ suggestions, warnings });
}

// buildCleanupPlan(measurements, opts) -> { presets, filter, warnings }
// (frozen - the ONE-UNDO-STEP data unit, see the header contract):
//   presets: [{ presetId, params, reason }] in the canonical order;
//   filter:  the ONE comma-joined FFmpeg filtergraph string - exactly what
//            audiorepair composeRepairChains emits for the same preset set +
//            params (the GUI replaces the track's cleanup filtergraph with
//            this single string inside ONE pushHistory);
//   warnings: measurement/opts warnings (the composition half is curated and
//            warning-free by construction; merged defensively).
// Empty/junk measurements -> { presets: [], filter: '', warnings } (the
// documented fallback - never throws, never a half-plan).
export function buildCleanupPlan(measurements, opts) {
  const { suggestions, warnings } = suggestRepairs(measurements, opts);
  const presets = suggestions.map((s) => ({ presetId: s.presetId, params: s.params, reason: s.reason }));
  const paramsById = {};
  for (const p of presets) paramsById[p.presetId] = p.params;
  const composed = composeRepairChains(presets.map((p) => p.presetId), paramsById);
  return deepFreeze({ presets, filter: composed.filter, warnings: [...warnings, ...composed.warnings] });
}