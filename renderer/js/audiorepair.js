// audiorepair.js - Sprint 63A (task-105): the Audio-Repair Presets engine
// (research signal N39: audio repair is a 2026 category - creators expect
// one-click fix-its for sibilance, clicks, hum and noise floor instead of
// hand-tuning EQ). Pure ESM. This module MAY import audiochain.js (the
// dependency-free-by-contract side is audiochain itself - it imports nothing;
// store.js/validate.js already import it the same way) - composeWithAudioChain
// reuses normalizeChain/stageFilter so the repair + chain composite is EXACTLY
// what the S40-B builder would emit for the chain half.
import { normalizeChain, stageFilter } from './audiochain.js';
//
// EMPIRICAL FILTER VERIFICATION (house pattern; bundled FFmpeg 6.1.1-essentials
// via node_modules/ffmpeg-static; every option name below was confirmed with
// `-h filter=<name>` AND probe-rendered with sine/aevalsrc/anoisesrc sources
// measured through volumedetect BEFORE committing to any shape):
//   deEss  -> deesser     PRESENT (native de-esser; NOT to be confused with a
//                  band-selective de-esser - see semantics below). AVOptions
//                  (af_deesser.c, FFmpeg 6.1): i = intensity 0..1 (default 0 -
//                  a TRUE no-op, probe-verified: i=0 leaves the source
//                  untouched; the filter scales it pow(i,5)*8192/overallscale,
//                  so the response is strongly nonlinear and saturates - on a
//                  6 kHz-highpassed white-noise "sibilance" source at
//                  m=0.5/f=0.5: i=0 -> -12.1 dB (unchanged), i=0.3 -> -23.1,
//                  i=0.5..1 -> -24.2 dB mean), m = max deessing 0..1 (default
//                  0.5) - NOT a "more is stronger" knob: the source caps the
//                  gain ratio at 10^((1-m)*48/20), so maxReductionDb =
//                  (1-m)*48 and m=1 means ZERO reduction (probe-verified:
//                  m=1 on a 7 kHz tone changed nothing; the builder therefore
//                  exposes maxReductionDb 0..48 and emits m = 1-db/48),
//                  f = frequency 0..1 (default 0.5) - an IIR detector blend
//                  (iirAmount = f^2/overallscale), NOT a band-edge in Hz,
//                  s = output mode 0/1/2 (default 1 = output; the builder pins
//                  s=1 explicitly for determinism).
//                  Tone probes (48 kHz sine, mean_volume): baseline -21.1 dB;
//                  7 kHz tone: i=1,m=0.75,f=0.25 -> -32.4 dB (-11.3), 
//                  i=1,m=0.5,f=0.15 -> -43.9 (-22.8, near the 24 dB cap of
//                  m=0.5); 1 kHz tone: UNCHANGED at every i/m/f tested (the
//                  detector ignores smooth low-frequency content).
//   deClick -> adeclick   PRESENT (native impulsive-noise remover).
//                  AVOptions: w/window 10..100 (default 55), o/overlap 50..95
//                  (default 75), a/arorder 0..25 (default 2), t/threshold
//                  1..100 (default 2 - LOWER detects MORE impulsive samples,
//                  per the filter docs), b/burst 0..10 (default 2), m/method
//                  add|save (default add; the builder pins m=add explicitly).
//                  Probe (440 Hz sine + full-scale impulse train every 250 ms,
//                  max/mean via volumedetect): impulses up to ~5 samples wide
//                  are removed at t=1..8 (max -0.0 -> -10.5 dB = the sine
//                  level remains, clicks gone); t>=10 removes NOTHING; a 2 ms
//                  wide burst is NOT removed at ANY window (w=10/25/55, t=1) -
//                  the 55-sample autoregression window absorbs wide bursts as
//                  signal. LIMITATION (documented, do not "fix" by tuning):
//                  adeclick targets sample-level/narrow impulses (pops,
//                  crackle); wide bursts need a different tool. Clean-source
//                  transparency probe: a plain 440 Hz sine through the default
//                  settings is bit-level unchanged (max/mean identical).
//                  The builder maps product intensity 0..1 to
//                  threshold = clamp(round(10*(1-intensity)), 1, 100): the
//                  default intensity 0.8 lands exactly on the filter default
//                  t=2 (probe-verified to remove narrow impulses), intensity 0
//                  lands on t=10 (the empirical no-detection boundary).
//   deHum  -> equalizer   NOTCH family. FFmpeg 6.1.1 has NO native notch/
//                  bandstop filter (-h filter=notch -> Unknown filter; the
//                  native bandpass is a two-pole Butterworth PASS filter - it
//                  would delete the voice, not the hum), so the hum notch is a
//                  high-Q negative-gain peaking EQ: equalizer=g=<dB>:f=<Hz>:
//                  width_type=q:w=<Q> (AVOptions verified: f 0..999999,
//                  width_type q/h/o/s/k, w 0..99999, g -900..900).
//                  Probes: pure 50 Hz hum (mean -21.1 dB) -> g=-40,Q=30 gives
//                  -45.8 dB (-24.7 at the fundamental), Q=10 gives -50.4;
//                  a 60 Hz source through the 50 Hz notch loses only 2.6 dB
//                  (selective - the notch cannot damage the other mains
//                  frequency); a 1 kHz tone through the 50 Hz notch is
//                  UNCHANGED (transparent to the voice band). Real hum carries
//                  harmonics: a 50/100/150 Hz stack (mean -7.2 dB) loses only
//                  4.8 dB to a single fundamental notch but 25.7 dB to three
//                  notches (50/100/150); the 60/120/180 stack loses 26.5 dB
//                  to its three-notch chain. The preset therefore notches the
//                  fundamental AND (harmonics=true default) the 2nd/3rd
//                  harmonics.
//   denoise -> afftdn     the S5/S40-B denoiser with its FULL tuning surface:
//                  nf/noise_floor -80..-20 (default -50; S5 parity -55),
//                  nr/noise_reduction 0.01..97 (default 12; S5 parity 12),
//                  tn/track_noise (default false; S5 parity true),
//                  nt/noise_type white|vinyl|shellac|custom (all four parse on
//                  6.1.1 - white/vinyl/shellac probed; custom needs bn band
//                  data and is out of product scope).
//                  Probes: a white-noise source whose mean sits at -55.2 dB
//                  (matching nf=-55): nf=-55:nr=12:tn=true -> -61.1 dB (-5.9),
//                  nr=24 -> -62.0 (-6.8), tn=false -> -65.4 (-10.2 - a FIXED
//                  floor beats tracking on perfectly stationary noise; real
//                  room noise drifts, which is why tn=true ships as the S5
//                  parity default). A LOUD source (mean -15.2 dB) with
//                  nf=-55 is almost untouched - nf MUST sit near the true
//                  noise floor or the filter under-reduces (documented on the
//                  param).
//
// Composition (composeRepairChains): repairs ride in a FIXED canonical signal
// order - deClick, deHum, denoise, deEss - NOT the caller's list order:
// impulses must go before the spectral denoiser (clicks pollute its noise-
// floor estimate), static notches before the dynamic de-esser (whose transient
// detector is level-sensitive), and the de-esser last (program-dependent
// dynamics settle the residual sibilance). Duplicates are dropped
// first-wins, exactly like audiochain normalizeChain's one-stage-per-type
// policy. composeWithAudioChain slots the repair filters IN FRONT OF the
// S40-B chain stages - repairs are cleanup, and cleanup runs before tone
// shaping, dynamics and normalization.
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

// ---- small local helpers (house style; mirrors audiochain.js) -------------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (n) => Math.round(n * 1e6) / 1e6;

// Deterministic filter-value formatting: at most 6 decimals, no trailing
// zeros, never exponent notation (same contract as audiochain fmtNum).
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

// ---- preset registry ------------------------------------------------------
// Same shape as audiochain CHAIN_STAGES: { id, name, params, defaults }, one
// defineRepairPreset factory so params/defaults can never drift. Param schema
// entries are { type: 'number'|'boolean'|'enum', min?, max?, default, unit?,
// enum?, doc }. Ranges are PRODUCT ranges and a strict SUBSET of the FFmpeg
// 6.1.1 option ranges verified above, so a normalized preset can never emit
// an out-of-range option value. The deHum freq enum accepts numbers OR their
// numeric strings (50 / '50') - the house numeric-string precedent.
function defineRepairPreset(id, name, params) {
  const defaults = {};
  for (const [key, spec] of Object.entries(params)) defaults[key] = spec.default;
  return deepFreeze({ id, name, params: deepFreeze(params), defaults: deepFreeze(defaults) });
}

export const REPAIR_PRESETS = deepFreeze({
  deEss: defineRepairPreset('deEss', 'De-Esser', {
    intensity: { type: 'number', min: 0, max: 1, default: 0.7,
      doc: 'De-esser detection intensity (deesser i, native 0..1). The filter scales it pow(i,5), so the response is nonlinear and saturates near the top; i=0 is a verified no-op. 0.7 sits in the saturated-safe zone (probe: ~12 dB off sibilance-like noise at m=0.5).' },
    maxReductionDb: { type: 'number', min: 0, max: 48, default: 24, unit: 'dB',
      doc: 'Maximum sibilance reduction (deesser m is INVERSE: the gain-ratio cap is 10^((1-m)*48/20), so the builder emits m = 1 - db/48; m=1 = zero reduction, verified). 24 dB = half the filter\'s 48 dB ceiling.' },
    frequency: { type: 'number', min: 0, max: 1, default: 0.5,
      doc: 'De-esser detector blend (deesser f, native 0..1). NOT a band edge in Hz - it weights the filter\'s internal IIR detector split (iirAmount = f^2/scale); lower f de-esses sustained high content more broadly. 0.5 = filter default.' }
  }),
  deClick: defineRepairPreset('deClick', 'Click / Pop Remover', {
    intensity: { type: 'number', min: 0, max: 1, default: 0.8,
      doc: 'Click-detection strength mapped to adeclick threshold = clamp(round(10*(1-intensity)), 1, 100). The default 0.8 lands on the filter default t=2 (probe-verified to remove sample-level impulses; t>=10 detects nothing). Removes NARROW impulses only - wide bursts survive every window setting (documented adeclick limitation).' },
    window: { type: 'number', min: 10, max: 100, default: 55,
      doc: 'Analysis window size in samples (adeclick w, native 10..100; default 55).' },
    overlap: { type: 'number', min: 50, max: 95, default: 75,
      doc: 'Window overlap percentage (adeclick o, native 50..95; default 75).' },
    arorder: { type: 'number', min: 0, max: 25, default: 2,
      doc: 'Autoregression order as a percentage of the window (adeclick a, native 0..25; default 2). Also controls the interpolation quality of repaired samples.' },
    burst: { type: 'number', min: 0, max: 10, default: 2,
      doc: 'Burst fusion - how many consecutive flagged samples are treated as one burst (adeclick b, native 0..10; default 2).' }
  }),
  deHum: defineRepairPreset('deHum', 'Hum Remover', {
    freq: { type: 'enum', enum: [50, 60], default: 50,
      doc: 'Mains hum frequency to notch: 50 (EU/Asia) or 60 (US/Americas). Numeric or numeric-string accepted.' },
    depthDb: { type: 'number', min: -90, max: 0, default: -40, unit: 'dB',
      doc: 'Notch depth as a NEGATIVE peaking gain (equalizer g, native -900..900). -40 dB is the probe-verified default (~25 dB off a pure hum tone).' },
    q: { type: 'number', min: 1, max: 100, default: 30,
      doc: 'Notch Q factor (equalizer width_type=q, w, native 0..99999). Higher Q = narrower notch = more selective (a 60 Hz source through the 50 Hz notch at Q=30 loses only ~2.6 dB); lower Q cuts wider and deeper. 30 = probe-verified default.' },
    harmonics: { type: 'boolean', default: true,
      doc: 'Also notch the 2nd and 3rd harmonics (2f, 3f). Real mains hum carries harmonics: probe - a 50/100/150 Hz stack loses only 4.8 dB to the fundamental alone but 25.7 dB with all three notches. true = default.' }
  }),
  denoise: defineRepairPreset('denoise', 'Noise Floor Removal', {
    noiseFloorDb: { type: 'number', min: -80, max: -20, default: -55, unit: 'dB',
      doc: 'Noise floor estimate (afftdn nf, native -80..-20; filter default -50). -55 = S5/S40-B parity. IMPORTANT: nf must sit near the TRUE noise floor - a probe with nf=-55 on a -15 dB noise source barely reduces anything. Set it from a silent passage.' },
    reductionDb: { type: 'number', min: 1, max: 48, default: 12, unit: 'dB',
      doc: 'Noise reduction amount (afftdn nr, native 0.01..97; filter default 12). 12 = S5/S40-B parity. Higher reduces more but can artefact on voice (probe: nr 12 -> 24 bought only ~1 dB more on stationary noise).' },
    trackNoise: { type: 'boolean', default: true,
      doc: 'Track the noise floor over time (afftdn tn, filter default false). true = S5/S40-B parity - real room noise drifts, so tracking is the safe production default (a fixed floor probes deeper on perfectly stationary noise).' },
    noiseType: { type: 'enum', enum: ['white', 'vinyl', 'shellac'], default: 'white',
      doc: 'Noise profile (afftdn nt, native white|vinyl|shellac|custom; all parse on 6.1.1 - the three probed). vinyl/shellac bias the spectral weighting for record noise. "custom" needs band data (bn) and is out of product scope.' }
  })
});

export const REPAIR_PRESET_IDS = Object.freeze(Object.keys(REPAIR_PRESETS));

// Canonical composition order (see the composition note in the header):
// impulses first, static notches second, spectral denoise third, dynamic
// de-ess last. composeRepairChains ALWAYS emits in this order.
export const REPAIR_CANONICAL_ORDER = Object.freeze(['deClick', 'deHum', 'denoise', 'deEss']);

// ---- option normalization --------------------------------------------------
// normalizeRepairOptions(presetId, opts) -> { params, warnings }
// The warning half of the house split (warnings on the load path, silent
// repair on emission): junk numbers -> default + warning, out of range ->
// clamp + warning, wrong type -> default + warning, unknown param keys ->
// dropped + warning, numeric strings accepted and canonicalized (the
// mediaorg rating precedent), numbers rounded to 6 decimals. Unknown preset
// ids return { params: null, warnings } - callers decide what to do.
// Output param key order follows the schema order (deterministic JSON).
export function normalizeRepairOptions(presetId, opts) {
  const warnings = [];
  if (typeof presetId !== 'string' || FORBIDDEN.has(presetId.trim())) {
    warnings.push('Repair preset id is not a usable string.');
    return { params: null, warnings };
  }
  const id = presetId.trim();
  if (!Object.hasOwn(REPAIR_PRESETS, id)) {
    warnings.push(`Unknown audio repair preset "${id.slice(0, 30)}".`);
    return { params: null, warnings };
  }
  const schema = REPAIR_PRESETS[id].params;
  let src = null;
  if (opts === undefined || opts === null) {
    // absent options == all defaults (presets rely on this)
  } else if (isObj(opts)) {
    src = opts;
  } else {
    warnings.push(`The "${id}" repair options are not an object; using defaults.`);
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
      // string enums ('white'|'vinyl'|...) match directly; numeric enums
      // (deHum freq 50|60) ALSO accept their numeric strings ('50') - the
      // house numeric-string precedent.
      let candidate = value;
      if (!spec.enum.includes(candidate)
        && typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
        candidate = Number(value);
      }
      if (!spec.enum.includes(candidate)) {
        warnings.push(`Parameter "${key}" is not one of ${spec.enum.join('|')}; using ${spec.default}.`);
        out[key] = spec.default;
      } else {
        out[key] = candidate;
      }
    }
  }
  if (src) {
    for (const key of Object.keys(src)) {
      if (!Object.hasOwn(schema, key)) warnings.push(`Unknown "${id}" parameter "${key.slice(0, 30)}" dropped.`);
    }
  }
  return { params: out, warnings };
}

// ---- FFmpeg filter emission -------------------------------------------------
// repairFilterFor(id, params) -> filter string for an ALREADY-normalized
// param set. Every shape is the empirically verified form from the header.
function repairFilterFor(id, p) {
  switch (id) {
    case 'deEss': {
      // m is the INVERSE reduction cap: maxReductionDb = (1-m)*48 (source +
      // probe verified); s=1 (output mode) pinned explicitly for determinism.
      const m = round6(1 - p.maxReductionDb / 48);
      return `deesser=i=${fmtNum(p.intensity)}:m=${fmtNum(m)}:f=${fmtNum(p.frequency)}:s=1`;
    }
    case 'deClick': {
      // intensity -> threshold mapping (see the deClick param doc); method
      // pinned to overlap-add (the filter default) explicitly.
      const t = clampNum(Math.round(10 * (1 - p.intensity)), 1, 100);
      return `adeclick=w=${fmtNum(p.window)}:o=${fmtNum(p.overlap)}:a=${fmtNum(p.arorder)}:t=${t}:b=${fmtNum(p.burst)}:m=add`;
    }
    case 'deHum': {
      // high-Q negative-gain peaking notch on the fundamental (+ 2nd/3rd
      // harmonics when enabled); equalizer option order mirrors the
      // audiochain eq stage (gain, freq, width_type, width).
      const freqs = p.harmonics ? [p.freq, p.freq * 2, p.freq * 3] : [p.freq];
      return freqs
        .map((f) => `equalizer=g=${fmtNum(p.depthDb)}:f=${f}:width_type=q:w=${fmtNum(p.q)}`)
        .join(',');
    }
    case 'denoise':
      // S5/S40-B parity at defaults (nf=-55:nr=12:tn=true); nt emitted
      // explicitly for determinism (white is the filter default).
      return `afftdn=nf=${fmtNum(p.noiseFloorDb)}:nr=${fmtNum(p.reductionDb)}:tn=${p.trackNoise}:nt=${p.noiseType}`;
    default:
      return null; // unreachable: REPAIR_PRESETS has no other keys
  }
}

// repairFilterArgs(presetId, opts) -> the FFmpeg filter string for ONE repair
// preset, or null for an unknown/junk preset id. Params are silently repaired
// exactly like normalizeRepairOptions does (the write-path split): the string
// is ALWAYS valid for a known id - no NaN/Infinity/junk can reach the graph.
export function repairFilterArgs(presetId, opts) {
  const { params } = normalizeRepairOptions(presetId, opts);
  if (params === null) return null;
  return repairFilterFor(presetId.trim(), params);
}

// repairPresetParams(id) -> a fresh, mutable deep copy of the preset's default
// params (the frozen registry never leaks into editor state; the
// audiochain presetChain precedent), or null for unknown ids.
export function repairPresetParams(id) {
  if (typeof id !== 'string' || !Object.hasOwn(REPAIR_PRESETS, id)) return null;
  return JSON.parse(JSON.stringify(REPAIR_PRESETS[id].defaults));
}

// ---- composition ------------------------------------------------------------
// composeRepairChains(presetIds, opts) -> { filter, warnings }
//   - presetIds: list of preset ids (strings). Unknown ids dropped + warning;
//     duplicates dropped FIRST-WINS + warning (the audiochain one-per-type
//     precedent); non-string junk entries dropped + warning.
//   - EMISSION ORDER is the canonical REPAIR_CANONICAL_ORDER regardless of
//     input order (see the header for the signal-flow rationale) - so the
//     same SET of repairs always emits the same string (determinism across
//     re-orderings).
//   - opts: { [presetId]: paramsObj } - per-preset overrides; junk option
//     objects are repaired with warnings (normalizeRepairOptions); option
//     entries for ids that did not ride are ignored silently (they describe
//     nothing the output contains).
//   - empty/all-junk input -> { filter: '', warnings }.
export function composeRepairChains(presetIds, opts) {
  const warnings = [];
  if (!Array.isArray(presetIds)) {
    warnings.push('Repair preset list is not an array; ignored.');
    return { filter: '', warnings };
  }
  if (opts !== undefined && opts !== null && !isObj(opts)) {
    warnings.push('Repair options are not an object; using defaults for every preset.');
  }
  const seen = new Set();
  for (const raw of presetIds) {
    if (typeof raw !== 'string' || FORBIDDEN.has(raw.trim())) {
      warnings.push('Dropped a repair preset entry that is not a string.');
      continue;
    }
    const id = raw.trim();
    if (!Object.hasOwn(REPAIR_PRESETS, id)) {
      warnings.push(`Dropped unknown audio repair preset "${id.slice(0, 30)}".`);
      continue;
    }
    if (seen.has(id)) {
      warnings.push(`Duplicate "${id}" repair dropped (one repair per type; the first occurrence is kept).`);
      continue;
    }
    seen.add(id);
  }
  const parts = [];
  for (const id of REPAIR_CANONICAL_ORDER) {
    if (!seen.has(id)) continue;
    const rawOpts = isObj(opts) && Object.hasOwn(opts, id) ? opts[id] : undefined;
    const { params, warnings: optWarnings } = normalizeRepairOptions(id, rawOpts);
    warnings.push(...optWarnings);
    const s = repairFilterFor(id, params);
    if (typeof s === 'string' && s) parts.push(s);
  }
  return { filter: parts.join(','), warnings };
}

// composeWithAudioChain(chain, presetIds, opts) -> { filter, warnings }
// Slots the composed repair filters IN FRONT OF the S40-B audio chain
// (repairs are cleanup; cleanup runs before gate/EQ/compression/loudness/
// volume). The chain half goes through audiochain normalizeChain + stageFilter
// - the SAME path chainToFilters uses - so junk stages/params are dropped and
// repaired identically to a plain chain export, and the warnings merge:
// repair warnings first, chain warnings second. Empty halves compose to the
// other half; both empty -> ''.
export function composeWithAudioChain(chain, presetIds, opts) {
  const repairs = composeRepairChains(presetIds, opts);
  const { chain: stages, warnings: chainWarnings } = normalizeChain(chain);
  const chainFilter = stages.map(stageFilter).filter((s) => typeof s === 'string' && s).join(',');
  const filter = repairs.filter && chainFilter
    ? `${repairs.filter},${chainFilter}`
    : (repairs.filter || chainFilter);
  return { filter, warnings: [...repairs.warnings, ...chainWarnings] };
}