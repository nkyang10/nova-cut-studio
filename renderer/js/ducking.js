// ducking.js - Sprint 62A (task-104): the Ducking Editor & Sidechain Routing
// engine. Pure ESM, DEPENDENCY-FREE BY CONTRACT (imports nothing) - the same
// contract audiochain.js/beat.js/pacing.js follow, so the module is importable
// from the renderer, the headless CLI and node --test alike. It models the
// ducking control surface (threshold / ratio / attack / release + which track
// is the sidechain trigger), builds the FFmpeg sidechain-compression filter
// string, and resolves the sidechain routing - junk-tolerant, deterministic,
// frozen-input pure.
//
// RESEARCH SIGNAL N38 (ROADMAP-S61-68): "sidechain/ducking is a craft with
// routing + recovery decisions - put the compressor on the sound you want to
// duck, follow the trigger and audio paths, set recovery by ear". This engine
// gives the S62-B editor those decisions as pure data + a verified filter
// builder; the routing half (which track triggers the duck) is
// resolveSidechainSource().
//
// EMPIRICAL FILTER VERIFICATION (house pattern, as S40-A did for its stages;
// bundled FFmpeg 6.1.1-essentials via node_modules/ffmpeg-static, verified
// with `-h filter=<name>` + render probes BEFORE committing to any option
// name):
//   sidechain -> sidechaincompress   PRESENT, and it IS the verified
//                  sidechain-compression pattern. `-h filter=` confirms two
//                  inputs - #0 "main" (the audio to duck) and #1 "sidechain"
//                  (the trigger) - and one output. NOTE: the roadmap's
//                  "sidechain input + acompressor" alternative is NOT
//                  possible: `-h filter=acompressor` shows acompressor is
//                  single-input with NO sidechain option, so an external
//                  trigger cannot feed it. sidechaincompress (already the
//                  filter the shipped S5/S40 ducking uses) is the shape.
//   threshold    AVOption is linear 0.000976563..1 (default 0.125), but the
//                  "dB" suffix parses and applies correctly EXACTLY like
//                  acompressor/agate (S40-A): a render probe found
//                  threshold=-26.0206dB and threshold=0.05 produce
//                  BIT-IDENTICAL output (RMS -32.475909 vs -32.475910 dB),
//                  and threshold=-26dB parses cleanly too. The builder emits
//                  "threshold=<db>dB" (the house compressor form). The linear
//                  range maps to -60..0 dB, so the schema band is -60..0.
//   ratio        1..20 (default 2).  attack 0.01..2000 ms (default 20).
//                  release 0.01..9000 ms (default 250).  makeup 1..64
//                  (default 1).  level_sc 0.015625..64 (default 1).  mode
//                  default downward, detection default rms, link default
//                  average, knee default 2.82843, mix default 1 - these stay
//                  at FFmpeg defaults (documented below, not emitted, to keep
//                  byte-parity with the shipped ducking graph).
//   DUCKING PROBE (render, not just -h): a 0.1125-peak music bed ducked by a
//                  loud sidechain drops ~5.4 dB RMS (RMS -21.98 -> -27.37 dB)
//                  while a SILENT sidechain leaves it BIT-IDENTICAL to an
//                  uncompressed control - the trigger genuinely gates the
//                  duck. A single-input sidechaincompress fails to initialise
//                  ("Cannot find a matching stream for unlabeled input pad"),
//                  re-confirming the two-input shape.
//   (probe pitfall recorded: this build's lavfi `sine` source peaks at
//                  -18.06 dBFS / 0.125 linear, NOT 0 dBFS - probes must scale
//                  accordingly or every level reads ~18 dB low.)
//
// COMPOSE WITH THE S40-B AUDIOCHAIN DUCKING STAGE (read-only): the shipped
// ducking (exporter.js final-mix segment) splices ONE sidechaincompress per
// music bed as
//     [musicLabel][sidechainLabel]sidechaincompress=threshold=0.05:ratio=6:
//       attack=18:release=420:level_sc=1:makeup=1[duckLabel]
// inside the denoise -> CHAIN -> ducking-hears-processed-voice -> loudnorm
// order. duckingFilterArgs() emits the SAME filter (same option set and order,
// level_sc/makeup pinned at 1 for determinism) so its output composes into
// that exact graph position; the threshold is expressed in the model's dB unit
// (S40-A verified form) instead of the legacy linear 0.05.
//
// DEFAULT = EXISTING BEHAVIOUR (byte-stability): DUCKING_DEFAULTS encodes the
// shipped ducking - ratio 6, attack 18 ms, release 420 ms EXACT, and a
// threshold of -26 dB, the clean product rounding of the shipped 0.05-linear
// threshold (0.05 linear = -26.02 dB; -26 dB = 0.0501 linear, functionally
// identical ducking). normalizeDucking() with NO editor state (undefined/null)
// returns exactly DUCKING_DEFAULTS, and duckingFilterArgs() over the defaults
// is a fixed, deterministic string - the "existing ducking behaviour is the
// default" contract. level_sc/makeup are NOT model fields (the S5 ducking
// pins them at 1); they are emitted, not editable.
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
// zeros, never exponent notation (every schema range keeps |v| >= 0.1 anyway;
// the toFixed branch is defence in depth). Mirrors audiochain.js fmtNum.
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

// Junk-tolerance warnings (house convention, pacing.js/feedback.js precedent):
// repairs are SILENT unless the caller supplies an array to collect them.
const warn = (warnings, msg) => { if (Array.isArray(warnings)) warnings.push(msg); };

// ---- the ducking control model ---------------------------------------------
// Schema is the single source of truth: DUCKING_DEFAULTS is DERIVED from the
// param defaults, so the two can never drift (audiochain.js defineStage
// precedent). Schema ranges are PRODUCT ranges (sensible ducking values); they
// are always a SUBSET of the FFmpeg 6.1.1 option ranges verified above, so a
// normalized model can never emit an out-of-range option value.
export const DUCKING_SCHEMA = Object.freeze({
  threshold: { type: 'number', min: -60, max: 0, default: -26, unit: 'dB',
    doc: 'Duck depth threshold. sidechaincompress threshold is linear 0.000976563..1 (= -60..0 dB); the builder emits the verified "dB" suffix form. -26 is the shipped ducking threshold (0.05 linear = -26.02 dB), rounded to a clean product default.' },
  ratio: { type: 'number', min: 1, max: 20, default: 6,
    doc: 'Compression ratio applied to the ducked track while the trigger is hot (sidechaincompress native 1..20; default 6 = the shipped ducking ratio).' },
  attack: { type: 'number', min: 0.1, max: 500, default: 18, unit: 'ms',
    doc: 'How fast the duck engages once the trigger crosses the threshold (sidechaincompress native 0.01..2000 ms; clamped to a voice-sane band). 18 ms = the shipped ducking attack.' },
  release: { type: 'number', min: 1, max: 2000, default: 420, unit: 'ms',
    doc: 'Recovery time - how fast the ducked track returns to full level after the trigger drops (sidechaincompress native 0.01..9000 ms; clamped). 420 ms = the shipped ducking release; N38 "set recovery by ear".' },
  sidechainSource: { type: 'string', default: 'voice',
    doc: 'Which track is the sidechain TRIGGER (the sound that ducks the others): a track id, or a role token such as "voice". Resolved against the project tracks by resolveSidechainSource().' },
  enabled: { type: 'boolean', default: true,
    doc: 'Master ducking switch. false -> duckingFilterArgs() emits nothing (null); the project-level mix.ducking gate remains the caller\'s concern.' }
});

export const DUCKING_DEFAULTS = Object.freeze(
  Object.fromEntries(Object.entries(DUCKING_SCHEMA).map(([key, spec]) => [key, spec.default]))
);

// ---- normalization ----------------------------------------------------------
// normalizeDucking(raw, warnings?) -> a fresh, canonical ducking model.
//   - raw undefined/null (NO editor state) -> exactly DUCKING_DEFAULTS, no
//     warnings (the "existing ducking behaviour is the default" contract);
//   - a non-object (number/string/array/...) -> DUCKING_DEFAULTS + a warning;
//   - an object: every schema key is present in the output (missing -> default,
//     silently); junk values are repaired with a warning (non-finite -> default;
//     out of range -> clamped; wrong type -> default); numeric strings are
//     accepted and canonicalized to numbers (mediaorg rating precedent);
//     numbers round to 6 decimals (canonical, deterministic). Unknown keys are
//     dropped (with a warning) - the model is closed.
// The input is NEVER mutated (frozen-input pure) and the output never aliases
// DUCKING_DEFAULTS or the input, so the result is idempotent:
// normalizeDucking(normalizeDucking(x)) deep-equals normalizeDucking(x).
export function normalizeDucking(raw, warnings = null) {
  if (raw === undefined || raw === null) return { ...DUCKING_DEFAULTS };
  if (!isObj(raw) || FORBIDDEN.has(String(raw.id ?? ''))) {
    warn(warnings, 'Ducking state is not an object; using defaults.');
    return { ...DUCKING_DEFAULTS };
  }
  const out = {};
  for (const [key, spec] of Object.entries(DUCKING_SCHEMA)) {
    const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (spec.type === 'number') {
      if (value === undefined) { out[key] = spec.default; continue; }
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        warn(warnings, `Ducking parameter "${key}" is not a finite number; using ${spec.default}${spec.unit ? ' ' + spec.unit : ''}.`);
        out[key] = spec.default;
        continue;
      }
      const clamped = clampNum(n, spec.min, spec.max);
      if (n < spec.min || n > spec.max) warn(warnings, `Ducking parameter "${key}" ${n} clamped to ${clamped}.`);
      out[key] = round6(clamped);
    } else if (spec.type === 'boolean') {
      if (value === undefined) { out[key] = spec.default; continue; }
      if (typeof value !== 'boolean') {
        warn(warnings, `Ducking parameter "${key}" is not a boolean; using ${spec.default}.`);
        out[key] = spec.default;
      } else {
        out[key] = value;
      }
    } else { // string
      if (value === undefined) { out[key] = spec.default; continue; }
      if (typeof value !== 'string') {
        warn(warnings, `Ducking parameter "${key}" is not a string; using "${spec.default}".`);
        out[key] = spec.default;
      } else {
        const trimmed = value.trim();
        if (trimmed === '' || FORBIDDEN.has(trimmed)) {
          warn(warnings, `Ducking parameter "${key}" is empty or reserved; using "${spec.default}".`);
          out[key] = spec.default;
        } else {
          out[key] = trimmed;
        }
      }
    }
  }
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(DUCKING_SCHEMA, key)) warn(warnings, `Unknown ducking parameter "${key.slice(0, 30)}" dropped.`);
  }
  return out;
}

// ---- FFmpeg filter emission ---------------------------------------------------
// Filtergraph labels are caller-built (the exporter wires sc0/duck0-style
// labels); a label only rides if it is a non-empty string of graph-safe
// characters, so a junk label can never corrupt the filtergraph.
const LABEL_SAFE = /^[A-Za-z0-9_.-]+$/;
const safeLabel = (v) => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t !== '' && LABEL_SAFE.test(t) ? t : null;
};

// duckingFilterArgs(ducking, opts?) -> the sidechain-compression filter string,
// or null when ducking is disabled.
//   - `ducking` may be raw or normalized junk; it is repaired exactly like
//     normalizeDucking (so the emitted string is ALWAYS valid for an enabled
//     model - no NaN/Infinity/junk can reach the graph). opts.warnings (an
//     array) collects repair notices; opts.labels does the graph wiring.
//   - opts: { main, sidechain, out } - filtergraph labels. `main` is the audio
//     to duck, `sidechain` the trigger track's feed (N38: "follow the trigger
//     and audio paths"), `out` the ducked result. When main+sidechain are both
//     valid the result is the wired two-input form
//     "[main][sidechain]sidechaincompress=...[out]"; otherwise the bare
//     "sidechaincompress=..." fragment (the caller splices labels itself).
//   - Emitted option set/order is BYTE-PARITY with the shipped S5/S40 ducking
//     (threshold:ratio:attack:release:level_sc:makeup), threshold in the
//     verified "dB" form; level_sc/makeup are pinned at 1 (the shipped values,
//     emitted explicitly for determinism); mode/detection/link/knee/mix stay
//     at FFmpeg defaults (downward/rms/average/2.82843/1) - NOT emitted, to
//     keep the graph identical to the shipped one.
export function duckingFilterArgs(ducking, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const model = normalizeDucking(ducking, Array.isArray(o.warnings) ? o.warnings : null);
  if (!model.enabled) return null;
  const options = `threshold=${fmtNum(model.threshold)}dB:ratio=${fmtNum(model.ratio)}` +
    `:attack=${fmtNum(model.attack)}:release=${fmtNum(model.release)}:level_sc=1:makeup=1`;
  const main = safeLabel(o.main);
  const sidechain = safeLabel(o.sidechain);
  if (main && sidechain) {
    const out = safeLabel(o.out);
    return `[${main}][${sidechain}]sidechaincompress=${options}${out ? `[${out}]` : ''}`;
  }
  if ((typeof o.main === 'string' && o.main.trim() !== '') || (typeof o.sidechain === 'string' && o.sidechain.trim() !== '')) {
    warn(o.warnings, 'Ducking filter labels rejected (must be non-empty graph-safe strings); emitting the bare filter.');
  }
  return `sidechaincompress=${options}`;
}

// ---- sidechain routing --------------------------------------------------------
// resolveSidechainSource(tracks, requestedId, warnings?) -> the trigger track
// (the object from `tracks` whose audio gates the duck), or null. N38: "which
// track ducks which". Resolution order (deterministic, first match wins):
//   1. requestedId is a track id (exact match)      -> that track;
//   2. requestedId is a role token (case-insensitive, e.g. "voice")
//                                                    -> the first such track;
//   3. requestedId absent/empty/junk, or it matches
//      nothing                                        -> the DEFAULT trigger:
//      the first role "voice" track (the shipped ducking ducks music under
//      the voiceover); null when the project has no voice track.
// Junk-tolerant: a non-array `tracks` yields null + a warning; frozen inputs
// are never mutated; the returned track is the caller's own object (read-only
// from this engine's perspective - it is never modified or wrapped).
export function resolveSidechainSource(tracks, requestedId, warnings = null) {
  if (!Array.isArray(tracks)) {
    warn(warnings, 'Sidechain routing: tracks is not an array; no trigger available.');
    return null;
  }
  let req = '';
  if (requestedId !== undefined && requestedId !== null) {
    if (typeof requestedId !== 'string') {
      warn(warnings, `Sidechain source is not a string; using the default trigger.`);
    } else {
      req = requestedId.trim();
    }
  }
  if (req !== '' && !FORBIDDEN.has(req)) {
    for (const t of tracks) {
      if (isObj(t) && t.id === req) return t; // 1. exact track id
    }
    const reqLower = req.toLowerCase();
    for (const t of tracks) {
      if (isObj(t) && typeof t.role === 'string' && t.role.toLowerCase() === reqLower) return t; // 2. role token
    }
    warn(warnings, `Sidechain source "${req.slice(0, 30)}" matches no track; using the default trigger.`);
  }
  // 3. default trigger: the first voice-role track (shipped ducking behaviour)
  for (const t of tracks) {
    if (isObj(t) && typeof t.role === 'string' && t.role.toLowerCase() === 'voice') return t;
  }
  return null;
}