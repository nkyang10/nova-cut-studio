// audiochain.js - Sprint 40A: the Audio Chain Builder engine (research signal
// N25: the r/podcasting pro chain "EQ > Manual Normalization > Compression >
// Volume"; 2026 tools like CreateGears/Flowstacker collapse four-app workflows
// into one chain). Pure ESM, DEPENDENCY-FREE BY CONTRACT (imports nothing):
// store.js and validate.js both import from here, so this module must never
// grow an import - the same contract mediaorg.js/feedback.js/autocut.js
// follow. It models per-track processing chains, normalizes them (the SAME
// repair the load path in validate.js and the store write APIs apply - the
// house split: warnings live on the load path, silent repair on writes), and
// emits FFmpeg filter strings.
//
// EMPIRICAL FILTER VERIFICATION (house pattern; bundled FFmpeg 6.1.1-essentials
// via node_modules/ffmpeg-static, verified with `-h filter=<name>` + render
// probes BEFORE committing to any option name):
//   gate         -> agate          PRESENT (native audio gate). NOTE: there is
//                  NO "noisegate"/"gate" filter in this build (-h filter=
//                  noisegate -> "Unknown filter"); agate IS the substitute, so
//                  the gate stage ships instead of being dropped. Its threshold
//                  AVOption is linear 0..1, but the "dB" unit suffix parses and
//                  applies correctly (astats probe: threshold=-30dB gates a
//                  -40 dBFS source to ~-78 dB RMS and passes a -20 dBFS source
//                  ~unchanged - identical behaviour to the linear 0.0316 form),
//                  so the builder emits "threshold=<db>dB". mode is fixed
//                  downward; range/knee/level_* stay at filter defaults
//                  (range 0.06125 ~ -24 dB max reduction).
//   noiseRemove  -> afftdn         the S5 shipped denoiser. Defaults below are
//                  BYTE-PARITY with exporter.js NOISE_REMOVE_FILTER
//                  ('afftdn=nf=-55:nr=12:tn=true'); tn (track_noise) verified
//                  present on 6.1.1.
//   eq           -> bass + treble  CHOICE (spec offered treble/bass vs
//                  firequalizer, both verified present): bass/lowshelf and
//                  treble/high are IIR shelf filters - zero added latency, no
//                  expression interpolation, and the S5 punchy preset already
//                  uses treble. firequalizer is an FIR gain-curve EXPRESSION
//                  engine (gain/gain_entry strings, window functions, FIR
//                  latency) - too complex and too risky to interpolate for a
//                  voice chain. Width is fixed at the filter defaults
//                  (width_type=q, w=0.5), emitted explicitly for determinism.
//   compressor   -> acompressor    the S5 preset workhorse. threshold AVOption
//                  is linear 0.000976563..1, but the "dB" suffix parses and
//                  applies correctly (astats probe: threshold=-18dB:ratio=10
//                  compresses a source peaking at -18.06 dBFS to ~-21.7 dB
//                  RMS, matching the exact linear 0.125 form - NOT clamped to
//                  the option minimum), so the builder emits
//                  "threshold=<db>dB" exactly like VOICE_PRESET_FILTERS.
//   loudnorm     -> loudnorm       EBU R128; single-pass semantics documented
//                  at the stage (linear=true applies a constant offset when
//                  possible - the exporter's own final-mix choice).
//   volume       -> volume         the gain filter (punchy preset parity).
//
// Preset parity: CHAIN_PRESETS extends (never replaces) validate.js
// VOICE_PRESETS / exporter.js VOICE_PRESET_FILTERS - same ids intent, same
// compressor numbers where the S5 chains have them, documented approximations
// where the fixed S5 strings use filters outside the chain stage set.
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

// ---- small local helpers (dependency-free contract: no util.js import) ----
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (n) => Math.round(n * 1e6) / 1e6;

// Deterministic filter-value formatting: at most 6 decimals, no trailing
// zeros, never exponent notation (every schema range keeps |v| >= 0.001
// anyway; the toFixed branch is defence in depth).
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

// ---- stage registry ------------------------------------------------------
// Each stage: { id, name, defaults, params }. A param schema entry is
// { type: 'number'|'boolean'|'enum', min?, max?, default, unit?, enum?, doc }.
// Schema ranges are PRODUCT ranges (sensible voice-chain values); they are
// always a SUBSET of the FFmpeg 6.1.1 option ranges verified above (the docs
// per param name the native range), so a normalized chain can never emit an
// out-of-range option value. `defaults` is derived from the param defaults -
// the two can never drift.
function defineStage(id, name, params) {
  const defaults = {};
  for (const [key, spec] of Object.entries(params)) defaults[key] = spec.default;
  return deepFreeze({ id, name, params: deepFreeze(params), defaults: deepFreeze(defaults) });
}

export const CHAIN_STAGES = deepFreeze({
  gate: defineStage('gate', 'Noise Gate', {
    thresholdDb: { type: 'number', min: -60, max: 0, default: -35, unit: 'dBFS',
      doc: 'Level below which the gate closes. FFmpeg agate threshold is linear 0..1; the builder emits the verified "dB" suffix form.' },
    ratio: { type: 'number', min: 1, max: 20, default: 10,
      doc: 'Gate closure ratio (agate native 1..9000; clamped to a voice-sane band).' },
    attackMs: { type: 'number', min: 0.1, max: 500, default: 5, unit: 'ms',
      doc: 'Gate close time (agate native 0.01..9000 ms).' },
    releaseMs: { type: 'number', min: 1, max: 2000, default: 100, unit: 'ms',
      doc: 'Gate open time (agate native 0.01..9000 ms).' },
    makeup: { type: 'number', min: 1, max: 8, default: 1,
      doc: 'Linear makeup gain, 1 = off (agate native 1..64).' },
    detection: { type: 'enum', enum: ['rms', 'peak'], default: 'rms',
      doc: 'Gate detection mode.' }
  }),
  noiseRemove: defineStage('noiseRemove', 'Noise Removal', {
    noiseFloorDb: { type: 'number', min: -80, max: -20, default: -55, unit: 'dB',
      doc: 'Noise floor estimate (afftdn nf, native -80..-20). -55 = S5 NOISE_REMOVE_FILTER parity.' },
    reductionDb: { type: 'number', min: 1, max: 48, default: 12, unit: 'dB',
      doc: 'Noise reduction amount (afftdn nr, native 0.01..97). 12 = S5 parity.' },
    trackNoise: { type: 'boolean', default: true,
      doc: 'Track the noise floor over time (afftdn tn). true = S5 parity.' }
  }),
  eq: defineStage('eq', 'EQ (Tone)', {
    bassGainDb: { type: 'number', min: -24, max: 24, default: 0, unit: 'dB',
      doc: 'Low-shelf gain (bass g, native +-900). Negative tames rumble/boom.' },
    bassFreqHz: { type: 'number', min: 20, max: 500, default: 100, unit: 'Hz',
      doc: 'Low-shelf corner frequency (bass f).' },
    trebleGainDb: { type: 'number', min: -24, max: 24, default: 0, unit: 'dB',
      doc: 'High-shelf gain (treble g, native +-900). Positive adds presence/air.' },
    trebleFreqHz: { type: 'number', min: 2000, max: 16000, default: 7000, unit: 'Hz',
      doc: 'High-shelf corner frequency (treble f).' }
  }),
  compressor: defineStage('compressor', 'Compressor', {
    thresholdDb: { type: 'number', min: -60, max: 0, default: -18, unit: 'dBFS',
      doc: 'Compression threshold. acompressor threshold is linear 0.000976563..1; the builder emits the verified "dB" suffix form (S5 preset style). -18 ~ the filter default 0.125.' },
    ratio: { type: 'number', min: 1, max: 20, default: 2,
      doc: 'Compression ratio (acompressor native 1..20; default 2 = filter default).' },
    attackMs: { type: 'number', min: 0.1, max: 500, default: 20, unit: 'ms',
      doc: 'Attack time (acompressor native 0.01..2000 ms; default 20 = filter default).' },
    releaseMs: { type: 'number', min: 1, max: 2000, default: 250, unit: 'ms',
      doc: 'Release time (acompressor native 0.01..9000 ms; default 250 = filter default).' },
    makeup: { type: 'number', min: 1, max: 8, default: 1,
      doc: 'Linear makeup gain, 1 = off (acompressor native 1..64; S5 presets use 2..5).' }
  }),
  loudnorm: defineStage('loudnorm', 'Loudness Normalize', {
    targetLufs: { type: 'number', min: -40, max: -5, default: -16, unit: 'LUFS',
      doc: 'Integrated loudness target (loudnorm I, native -70..-5; clamped - a target below -40 LUFS is inaudible, not a user choice). -16 sits between the Apple (-16) and YouTube/Spotify (-14) standards.' },
    truePeakDb: { type: 'number', min: -9, max: 0, default: -1.5, unit: 'dBTP',
      doc: 'Maximum true peak (loudnorm TP, native -9..0).' },
    lra: { type: 'number', min: 1, max: 20, default: 11,
      doc: 'Loudness range target (loudnorm LRA, native 1..50; clamped - single-track targets above 20 are unrealistic). 11 = the exporter final-mix value.' },
    linear: { type: 'boolean', default: true,
      doc: 'Normalize linearly when possible (constant offset instead of dynamic processing). Single-pass semantics: loudnorm measures while buffering, then applies; linear=true is the exporter final-mix choice.' }
  }),
  volume: defineStage('volume', 'Volume', {
    gain: { type: 'number', min: 0, max: 4, default: 1,
      doc: 'Linear gain factor. 0 = mute, 1 = unity, 4 ~ +12 dB. The volume filter option is an unbounded expression; the schema clamps to a voice-sane band (S5 punchy uses 1.25).' }
  })
});

// Recommended signal-flow order (the N25 pro chain reads gate -> cleanup ->
// EQ -> compression -> normalization -> output gain). normalizeChain does NOT
// reorder - it preserves the chain's own ordering - this list is for GUI
// display and for tests that build canonical chains.
export const CHAIN_STAGE_IDS = Object.freeze(['gate', 'noiseRemove', 'eq', 'compressor', 'loudnorm', 'volume']);

// ---- chain normalization ---------------------------------------------------
// normalizeChain(chain) -> { chain, warnings }
//   - stage whitelist: only CHAIN_STAGES ids survive (unknown ids dropped);
//   - DUPLICATE POLICY (documented): ONE stage per type. A chain is a serial
//     signal path, so two compressors in series are a mistake, not a stack -
//     the FIRST occurrence wins and later duplicates are dropped with a
//     warning (first-wins matches the "your first intent" reading of a chain
//     the user edited by hand; the alternative - last-wins - would silently
//     rewrite what the user configured first). Multiple noiseRemove stages
//     collapse the same way: one denoiser per chain.
//   - ORDERING PRESERVED: stages keep their input order (the N25 chain order
//     is a recommendation, not a constraint - a user may put volume before
//     compressor and the engine honours it).
//   - params: every schema key is present in the output (missing -> default,
//     silently - presets rely on this); junk values are repaired with a
//     warning (non-finite -> default; out of range -> clamped; wrong type ->
//     default); unknown param keys are dropped with a warning; numeric strings
//     are accepted and canonicalized to numbers (the mediaorg rating
//     precedent); numbers round to 6 decimals (canonical, deterministic).
//   - the output stage objects use the canonical key order { id, params }
//     with params in schema order, so normalizeChain is idempotent and its
//     output JSON is byte-stable across passes.
export function normalizeChain(chain) {
  const warnings = [];
  if (!Array.isArray(chain)) {
    warnings.push('Audio chain is not an array; ignored.');
    return { chain: [], warnings };
  }
  const out = [];
  const seen = new Set();
  for (const raw of chain) {
    if (!isObj(raw) || FORBIDDEN.has(String(raw.id ?? ''))) {
      warnings.push('Dropped a chain stage that is not an object.');
      continue;
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!Object.hasOwn(CHAIN_STAGES, id)) {
      warnings.push(`Dropped unknown audio chain stage "${String(raw.id ?? '').slice(0, 30)}".`);
      continue;
    }
    if (seen.has(id)) {
      warnings.push(`Duplicate "${id}" stage dropped (one stage per type; the first occurrence is kept).`);
      continue;
    }
    seen.add(id);
    out.push({ id, params: normalizeParams(id, raw.params, warnings) });
  }
  return { chain: out, warnings };
}

function normalizeParams(stageId, raw, warnings) {
  const schema = CHAIN_STAGES[stageId].params;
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

// ---- FFmpeg filter emission -------------------------------------------------
// stageFilter(stage) -> filter string, or null when `stage` is not an object
// with a known stage id (callers that need warnings should normalizeChain
// first; this is the fast per-stage path). Params are silently repaired here
// exactly like normalizeChain does (the filter string is ALWAYS valid for a
// known id - no NaN/Infinity/junk can reach the graph).
export function stageFilter(stage) {
  if (!isObj(stage) || FORBIDDEN.has(String(stage.id ?? ''))) return null;
  const id = typeof stage.id === 'string' ? stage.id.trim() : '';
  if (!Object.hasOwn(CHAIN_STAGES, id)) return null;
  const p = normalizeParams(id, stage.params, []);
  switch (id) {
    case 'gate':
      // downward gate only (mode fixed); range/knee/level_* at filter defaults
      return `agate=threshold=${fmtNum(p.thresholdDb)}dB:ratio=${fmtNum(p.ratio)}:attack=${fmtNum(p.attackMs)}:release=${fmtNum(p.releaseMs)}:makeup=${fmtNum(p.makeup)}:detection=${p.detection}`;
    case 'noiseRemove':
      // S5 NOISE_REMOVE_FILTER parity at defaults: afftdn=nf=-55:nr=12:tn=true
      return `afftdn=nf=${fmtNum(p.noiseFloorDb)}:nr=${fmtNum(p.reductionDb)}:tn=${p.trackNoise}`;
    case 'eq':
      // bass + treble shelves; width fixed at the filter defaults (q, 0.5),
      // emitted explicitly for a deterministic graph
      return `bass=g=${fmtNum(p.bassGainDb)}:f=${fmtNum(p.bassFreqHz)}:width_type=q:w=0.5,treble=g=${fmtNum(p.trebleGainDb)}:f=${fmtNum(p.trebleFreqHz)}:width_type=q:w=0.5`;
    case 'compressor':
      return `acompressor=threshold=${fmtNum(p.thresholdDb)}dB:ratio=${fmtNum(p.ratio)}:attack=${fmtNum(p.attackMs)}:release=${fmtNum(p.releaseMs)}:makeup=${fmtNum(p.makeup)}`;
    case 'loudnorm':
      return `loudnorm=I=${fmtNum(p.targetLufs)}:TP=${fmtNum(p.truePeakDb)}:LRA=${fmtNum(p.lra)}:linear=${p.linear}`;
    case 'volume':
      return `volume=${fmtNum(p.gain)}`;
    default:
      return null; // unreachable: CHAIN_STAGES has no other keys
  }
}

// chainToFilters(chain) -> comma-joined filter string, DETERMINISTIC:
// normalizes first (canonical stage + param order), so the same logical chain
// always emits the same string regardless of input key order or junk, and
// stage order follows the chain's own order. Unknown/duplicate stages are
// dropped exactly like normalizeChain; an empty (or all-junk) chain -> ''.
export function chainToFilters(chain) {
  const { chain: stages } = normalizeChain(chain);
  return stages.map(stageFilter).filter(s => typeof s === 'string' && s).join(',');
}

// ---- chain presets ----------------------------------------------------------
// CHAIN_PRESETS extends the existing VOICE_PRESETS semantics (validate.js ids
// podcast/punchy/asmr + exporter.js VOICE_PRESET_FILTERS fixed chains) -
// PARITY, NOT REPLACEMENT: the same compressor numbers wherever the S5 chain
// has them, the same tonal intent, expressed as editable chains. Approximations
// where the fixed S5 strings use filters outside the stage set are documented
// per preset. The broadcast entry is new (no S5 counterpart): it stacks the
// noiseRemove + loudnorm stages the fixed S5 chains cannot express - the
// "one chain replaces the four-app workflow" story of the 2026 tool wave.
export const CHAIN_PRESETS = deepFreeze({
  // ~ S5 'podcast' (highpass=f=80, acompressor=-18dB:3:12:180:4,
  //   equalizer=f=3200:t=q:w=1.2:g=3): warm broadcast voice.
  // APPROXIMATIONS: the 80 Hz rumble highpass becomes a -2 dB bass-shelf cut
  // at 110 Hz (same intent - rumble control - gentler slope); the 3200 Hz
  // presence band (Q 1.2, +3 dB) becomes a +2.5 dB treble-shelf lift at
  // 4 kHz (same direction at a nearby corner). The compressor numbers are
  // EXACT S5 parity.
  podcastVoice: [
    { id: 'eq', params: { bassGainDb: -2, bassFreqHz: 110, trebleGainDb: 2.5, trebleFreqHz: 4000 } },
    { id: 'compressor', params: { thresholdDb: -18, ratio: 3, attackMs: 12, releaseMs: 180, makeup: 4 } }
  ],
  // ~ S5 'punchy' (acompressor=-14dB:5:5:110:5, treble=g=4:f=7000:width_type=h:w=5000,
  //   volume=1.25): loud, bright, club-ready.
  // APPROXIMATIONS: the treble exciter used width_type=h w=5000; the chain eq
  // stage fixes width_type=q w=0.5 - same +4 dB @ 7 kHz corner, shelf slope
  // instead of the Hertz width. Compressor + volume numbers are EXACT parity.
  punchy: [
    { id: 'eq', params: { bassGainDb: -1, bassFreqHz: 100, trebleGainDb: 4, trebleFreqHz: 7000 } },
    { id: 'compressor', params: { thresholdDb: -14, ratio: 5, attackMs: 5, releaseMs: 110, makeup: 5 } },
    { id: 'volume', params: { gain: 1.25 } }
  ],
  // ~ S5 'asmr' (lowpass=f=12000, acompressor=-24dB:2:20:300:2): soft and
  //   dark, whisper-friendly.
  // APPROXIMATION: the 12 kHz lowpass becomes a -4 dB treble-shelf cut at
  //   6 kHz (same "roll off harshness" intent, gentler). Compressor numbers
  //   are EXACT S5 parity.
  asmr: [
    { id: 'eq', params: { bassGainDb: 0, bassFreqHz: 100, trebleGainDb: -4, trebleFreqHz: 6000 } },
    { id: 'compressor', params: { thresholdDb: -24, ratio: 2, attackMs: 20, releaseMs: 300, makeup: 2 } }
  ],
  // broadcast (NEW - no S5 counterpart): radio-polished voice. Stages the
  // fixed S5 chains cannot express: S5-parity denoise up front, tone shaping,
  // moderate compression, and a per-track -16 LUFS loudness target. This is
  // the consolidation story: denoise + EQ + compress + normalize in ONE chain
  // instead of four apps.
  broadcast: [
    { id: 'noiseRemove', params: { noiseFloorDb: -55, reductionDb: 12, trackNoise: true } },
    { id: 'eq', params: { bassGainDb: -1.5, bassFreqHz: 100, trebleGainDb: 2, trebleFreqHz: 5000 } },
    { id: 'compressor', params: { thresholdDb: -20, ratio: 4, attackMs: 10, releaseMs: 200, makeup: 3 } },
    { id: 'loudnorm', params: { targetLufs: -16, truePeakDb: -1.5, lra: 11, linear: true } }
  ]
});

export const CHAIN_PRESET_IDS = Object.freeze(Object.keys(CHAIN_PRESETS));

// presetChain(id) -> a fresh, mutable deep copy of the preset chain (the
// frozen registry never leaks into project state), or null for unknown ids.
export function presetChain(id) {
  if (typeof id !== 'string' || !Object.hasOwn(CHAIN_PRESETS, id)) return null;
  return JSON.parse(JSON.stringify(CHAIN_PRESETS[id]));
}

// ---- Sprint 40B (task-79): pure GUI session helpers ------------------------
// The Studio-panel 🎛 Audio chain card keeps its editor state on top of the
// model above: an ordered list of { id, params, bypass } stages. These three
// helpers are the PURE half of that editor (no DOM, no store) - appended here
// per the beat.js/pacing.js S38-B/S39-B precedent, and still dependency-free
// by contract (they use only the locals above).
//
// BYPASS SEMANTICS (documented decision): bypass is an EDITOR-only concept.
// The chain model has no bypass field - normalizeChain's canonical output is
// { id, params } only, so a persisted bypass flag would be silently dropped
// by the store write path (house split: the write path repairs silently).
// The mapping to chainToFilters is therefore SKIP, not pass-through:
// acbEffectiveChain drops bypassed stages entirely, so the live filter
// preview always shows exactly what the exporter would run if the editor
// were saved right now. Un-bypassing restores the stage with its settings
// intact (the editor keeps them); saving while a stage is bypassed EXCLUDES
// it - and saving an all-bypassed (or empty) editor writes zero stages,
// which the store policy turns into a CLEAR (setTrackAudioChain never stores
// empty lists; clearTrackAudioChain deletes the entry).
//
// acbEffectiveChain(stages) -> the chain the editor would export/save right
// now: bypassed stages skipped, unknown-id and non-object junk dropped,
// canonical { id, params } order preserved. Value repair/clamping is
// normalizeChain's job (the store + chainToFilters apply it) - this helper
// only decides WHICH stages ride, and copies the params so the editor's own
// objects never alias the returned chain.
export function acbEffectiveChain(stages) {
  if (!Array.isArray(stages)) return [];
  const out = [];
  for (const s of stages) {
    if (!isObj(s)) continue;
    const id = typeof s.id === 'string' ? s.id.trim() : '';
    if (!Object.hasOwn(CHAIN_STAGES, id)) continue; // unknown ids never ride
    if (s.bypass === true) continue; // SKIP semantics (see BYPASS SEMANTICS)
    out.push({ id, params: isObj(s.params) ? { ...s.params } : {} });
  }
  return out;
}

// acbParamStep(spec) -> the slider/number-input step for a numeric param
// schema entry, DERIVED from the schema alone (no per-param table to drift):
//   - any bound or the default is fractional -> 0.1 (attackMs/releaseMs 0.1
//     floors, truePeakDb's -1.5 default);
//   - integer bounds with span <= 4 -> 0.05 (the volume gain 0..4 band: the
//     punchy preset's 1.25 stays representable);
//   - integer bounds with span <= 60 -> 0.5 (the shelf-gain / threshold /
//     ratio / LUFS bands: preset values -1.5, +2.5, -18, -14, -24, -20 all
//     stay representable);
//   - anything wider -> 1 (ms and Hz corner ranges).
// Every current CHAIN_PRESETS param value is representable under this rule
// (pinned in tests/audiochain.test.mjs). Non-number specs return undefined -
// the GUI renders booleans/enums with their own controls anyway.
export function acbParamStep(spec) {
  if (!isObj(spec) || spec.type !== 'number') return undefined;
  const { min, max, default: d } = spec;
  if (!Number.isInteger(min) || !Number.isInteger(max) || !Number.isInteger(d)) return 0.1;
  const span = max - min;
  if (span <= 4) return 0.05;
  if (span <= 60) return 0.5;
  return 1;
}

// acbDirtyJson(stages) -> the canonical JSON the GUI's unsaved-changes
// indicator compares against the stored chain: normalizeChain over
// acbEffectiveChain, so clamping / dedupe / junk repair match EXACTLY what a
// save would write - the dirty flag can never disagree with the store's
// no-op policy (setTrackAudioChain compares the same normalized JSON).
export function acbDirtyJson(stages) {
  return JSON.stringify(normalizeChain(acbEffectiveChain(stages)).chain);
}