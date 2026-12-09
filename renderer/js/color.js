// renderer/js/color.js - per-clip color grading engine (Sprint 10 Color Studio).
// Pure ESM; the ONLY import is util.js (escapeFilterPath), which is itself
// dependency-free - safe in the browser renderer AND the headless CLI (cli.mjs
// loads the core via NOVACUT_CORE) and unit-testable in node --test.
//
// DATA MODEL
//   clip.color = { on, exposure, contrast, saturation, temperature, lut }
//     on          - boolean master switch (default false)
//     exposure    - -1..1, 0 = neutral
//     contrast    - -1..1, 0 = neutral
//     saturation  - -1..1, 0 = neutral
//     temperature - -1..1, 0 = neutral (negative = cool, positive = warm)
//     lut         - 'none' | a LUT_PACK id | { custom: absolutePath }
//   Legacy projects carry NO color key at all: validate.js keeps absence
//   absent (byte-stable round-trips), normalizeClipColor() repairs an
//   EXPLICIT object only. MISSING never means "off" - it means "no grading
//   data", and every consumer treats a missing color exactly like off.
//
// FFMPEG MAPPING (verified against the bundled FFmpeg 6.1.1-essentials build
// via `-h filter=`, real renders, and the release/6.1 libavfilter sources):
//   eq (vf_eq.c): options are EXPRESSION STRINGS in 6.1 (no parse-time range
//     enforcement), defaults brightness=0.0 / contrast=1.0 / saturation=1.0.
//     Verified behaviour on a gray source: brightness is an ADDITIVE luma
//     offset (128 + 0.5*255 -> 255 clipped, -0.5 -> 0), so:
//       exposure    (-1..1) -> eq brightness  = exposure * 0.5   (-0.5..0.5)
//       contrast    (-1..1) -> eq contrast    = 1 + contrast     (0..2, never
//                             negative: eq treats negative contrast as an
//                             inverted image, which is NOT what the slider means)
//       saturation  (-1..1) -> eq saturation  = 1 + saturation   (0..2, inside
//                             the classic 0..3 domain)
//   colortemperature (vf_colortemperature.c): temperature option, 1000..40000
//     Kelvin, default 6500. Verified direction on a white/gray source: 2000K
//     renders ORANGE (R255 G136 B13), 20000K renders BLUE (R170 G198 B255) -
//     LOW Kelvin = warm, HIGH Kelvin = cool. Mapping:
//       temperature (-1..1) -> Kelvin = 6500 - t * 3500  (warm 3000K .. cool
//                             10000K; t=0 -> 6500K, the filter's identity point,
//                             which the builder skips entirely)
//     mix/pl keep their filter defaults (1 / 0) and are not emitted.
//   lut3d (vf_lut3d.c): file= option. CRITICAL: lut3d_init() picks its parser
//     from the FILE EXTENSION and accepts only .cube/.dat/.3dl/.m3d/.csp - a
//     .txt path fails with "Unrecognized '.txt' file type" (verified on 6.1.1).
//     The temp-file channel (collectTexts -> prepareTexts) therefore writes
//     lut: ids with a .cube extension (see main.js / cli.mjs); buildExportArgs
//     still refuses to wire a prepared file that is not .cube (warn + skip).
//     .cube data ordering verified against parse_cube + a real render: lines
//     are read blue-slowest / green-middle / RED-FASTEST, each line "r g b"
//     holding the OUTPUT values for the implicit input grid point.
//
// INJECTION SAFETY: every number emitted below goes through clamp + toFixed
// (validated literals only - user text can never reach a filter string), and
// LUT file paths travel through escapeFilterPath() exactly like the drawtext
// textfile/fontfile paths do.
//
// PREVIEW: previewFilterString() maps the same knobs onto CSS filter functions
// for canvas ctx.filter. CSS has no .cube loader, so pack/custom LUTs are
// EXPORT-ONLY in v1; temperature is approximated (sepia cast when warm, a
// small hue-rotate nudge when cool). The preview need not be exact - the
// export is the reference.

import { escapeFilterPath } from './util.js';

export const COLOR_DEFAULTS = {
  on: false, exposure: 0, contrast: 0, saturation: 0, temperature: 0, lut: 'none'
};

// Slider (-1..1) -> ffmpeg constants. Exported so tests and the UI can derive
// the same numbers instead of re-hardcoding them.
export const EQ_BRIGHTNESS_GAIN = 0.5;    // exposure * 0.5 -> eq brightness span -0.5..0.5
export const TEMP_KELVIN_CENTER = 6500;   // neutral white point
export const TEMP_KELVIN_SPAN = 3500;     // warm = 6500 - span (3000K), cool = 6500 + span (10000K)
export const TEMP_KELVIN_MIN = 1000;      // colortemperature option range (verified via -h)
export const TEMP_KELVIN_MAX = 40000;

const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const clamp01 = (v) => Math.max(0, Math.min(1, v));
// validate.js toNum() semantics: numbers pass, non-empty strings coerce,
// everything else (null/bool/objects/blank strings) is NaN -> "invalid".
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// 3-decimal rounding for auto-color values; -0 normalises to 0 so deepEqual
// comparisons and JSON output stay clean (keyframes.js r6 precedent).
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };

// ---------- LUT value validation ----------
// Mirrors validate.js mediaPathProblem() (remote schemes, control characters
// and relative paths are rejected - the SSRF policy F5 rules) plus the .cube
// extension requirement and a single-quote ban. The quote ban is filtergraph-
// specific: lut3d file paths are the ONLY user-controlled paths that travel
// inside a filter STRING (media paths go to -i as argv), and a raw ' would
// terminate the quoted option. validate.js stays the AUTHORITATIVE check at
// project load; this mirror guards the export path (buildColorFilters) so a
// hand-made state object can never wire a remote/relative/LUT-less/quote
// path into lut3d=.
function customLutPathProblem(p) {
  if (typeof p !== 'string' || !p.trim()) return 'empty path';
  if (/[\u0000-\u001f\u007f]/.test(p)) return 'control characters in path';
  if (p.includes("'")) return 'single quote in path';
  if (!/\.cube$/i.test(p.trim())) return 'not a .cube file';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return 'remote path';
  if (/^[a-z]:[\\/]/i.test(p)) return null;                   // Windows drive absolute
  if (/^\\\\[^\\/]+[\\/]/.test(p)) return null;               // UNC \\server\share
  if (p.startsWith('/') && !p.startsWith('//')) return null;  // POSIX absolute
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return 'unsupported path scheme';
  return 'not an absolute local path';
}

// Structural repair of one LUT value (no clip context in messages - callers
// prefix, e.g. validate.js "Clip <id>: "). Returns 'none' | packId | {custom}.
//   undefined/null/missing -> 'none' silently (legacy-absent semantics)
//   'none' or a known pack id -> kept
//   unknown string -> 'none' + warning
//   { custom: path } -> kept (trimmed) when it is a non-empty string without
//     control characters and a .cube extension; otherwise 'none' + warning.
//     LOCALITY (absolute local path) is validate.js's job at load time and
//     customLutPathProblem()'s job on the export path.
//   anything else -> 'none' + warning
export function normalizeLut(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (value === undefined || value === null) return 'none';
  if (value === 'none') return 'none';
  if (typeof value === 'string') {
    if (lutById(value)) return value;
    w(`LUT "${value.slice(0, 30)}" is not a known LUT; using none.`);
    return 'none';
  }
  if (isObj(value)) {
    const p = typeof value.custom === 'string' ? value.custom.trim() : '';
    if (!p) { w('custom LUT has no path; using none.'); return 'none'; }
    if (/[\u0000-\u001f\u007f]/.test(p)) { w('custom LUT path contains control characters; using none.'); return 'none'; }
    if (p.includes("'")) { w('custom LUT path contains a single quote (filtergraph-unsafe); using none.'); return 'none'; }
    if (!/\.cube$/i.test(p)) { w(`custom LUT path "${p.slice(-30)}" does not end in .cube; using none.`); return 'none'; }
    return { custom: p };
  }
  w(`LUT value is not a LUT id or {custom} object; using none.`);
  return 'none';
}

// ---------- normalization ----------
// Repair one clip.color object from untrusted input. Returns a NEW object
// (input never mutated, COLOR_DEFAULTS never aliased). `warn` is an optional
// callback invoked once per repair with a self-describing message. Missing
// keys keep their defaults silently; present-but-invalid values are repaired
// WITH a warning; out-of-range sliders are clamped WITH a warning.
export function normalizeClipColor(state, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (state === undefined || state === null) return { ...COLOR_DEFAULTS };
  if (!isObj(state)) {
    w('color field is not an object; using defaults.');
    return { ...COLOR_DEFAULTS };
  }
  const out = { on: typeof state.on === 'boolean' ? state.on : COLOR_DEFAULTS.on };
  for (const key of ['exposure', 'contrast', 'saturation', 'temperature']) {
    if (state[key] === undefined) { out[key] = COLOR_DEFAULTS[key]; continue; }
    const raw = toNum(state[key]);
    if (!Number.isFinite(raw)) {
      w(`${key} ${JSON.stringify(String(state[key]).slice(0, 20))} is not a finite number; using 0.`);
      out[key] = 0;
      continue;
    }
    const clamped = clamp1(raw);
    if (clamped !== raw) w(`${key} ${raw} clamped to ${clamped}.`);
    out[key] = clamped;
  }
  out.lut = normalizeLut(state.lut, w);
  // Sprint 72-A advanced grading keys: EXPLICIT-only repair (the legacy
  // contract above - absent keys stay absent, nothing materialises). An
  // unusable value drops the key with a warning; a usable one is the repaired
  // object (possibly empty - explicit empties stay explicit, they emit
  // nothing downstream).
  if (state.curves !== undefined) {
    const curves = normalizeCurves(state.curves, w);
    if (curves !== null) out.curves = curves;
  }
  if (state.colorBalance !== undefined) {
    const balance = normalizeColorBalance(state.colorBalance, w);
    if (balance !== null) out.colorBalance = balance;
  }
  if (state.channelMixer !== undefined) {
    const mixer = normalizeChannelMixer(state.channelMixer, w);
    if (mixer !== null) out.channelMixer = mixer;
  }
  return out;
}

// ---------- ffmpeg filter builders ----------
// exposure/contrast/saturation/temperature -> eq + colortemperature literals.
// opts.textFiles resolves pack LUT ids ('lut:<id>' -> prepared .cube path);
// custom LUTs travel as user files via escapeFilterPath directly. Returns
// { filters, warnings }; filters is EMPTY when the color is off or neutral -
// that empty list is what keeps color-free projects byte-identical.
export function buildColorFilters(colorState, opts = {}) {
  const warnings = [];
  const filters = [];
  if (!isObj(colorState) || colorState.on !== true) return { filters, warnings };
  const knob = (v) => {
    const n = toNum(v);
    return Number.isFinite(n) ? clamp1(n) : 0;
  };
  const exposure = knob(colorState.exposure);
  const contrast = knob(colorState.contrast);
  const saturation = knob(colorState.saturation);
  const temperature = knob(colorState.temperature);

  // eq: emit only the non-neutral components, fixed order (neutral defaults
  // are the filter's own: brightness 0.0, contrast 1.0, saturation 1.0).
  const eq = [];
  if (exposure !== 0) eq.push(`brightness=${(exposure * EQ_BRIGHTNESS_GAIN).toFixed(4)}`);
  if (contrast !== 0) eq.push(`contrast=${(1 + contrast).toFixed(4)}`);
  if (saturation !== 0) eq.push(`saturation=${(1 + saturation).toFixed(4)}`);
  if (eq.length) filters.push(`eq=${eq.join(':')}`);

  // colortemperature: t=0 is the 6500K identity point and emits nothing.
  if (temperature !== 0) {
    const kelvin = Math.round(TEMP_KELVIN_CENTER - temperature * TEMP_KELVIN_SPAN);
    const k = Math.max(TEMP_KELVIN_MIN, Math.min(TEMP_KELVIN_MAX, kelvin));
    filters.push(`colortemperature=temperature=${k}`);
  }

  // LUT: custom .cube path (validated local + .cube) or a pack LUT whose
  // prepared .cube file the text channel handed us.
  const lut = colorState.lut;
  if (isObj(lut) && typeof lut.custom === 'string') {
    const problem = customLutPathProblem(lut.custom);
    if (problem) warnings.push(`custom LUT path rejected (${problem}); LUT skipped`);
    else filters.push(`lut3d=file='${escapeFilterPath(lut.custom.trim())}'`);
  } else if (typeof lut === 'string' && lut !== 'none') {
    if (!lutById(lut)) {
      warnings.push(`LUT "${lut.slice(0, 30)}" is unknown; skipped`);
    } else {
      const textFiles = isObj(opts.textFiles) ? opts.textFiles : null;
      const prepared = textFiles ? textFiles['lut:' + lut] : null;
      if (typeof prepared === 'string' && prepared && /\.cube$/i.test(prepared)) {
        filters.push(`lut3d=file='${escapeFilterPath(prepared)}'`);
      } else {
        warnings.push(`LUT "${lut}": no prepared .cube file available - LUT skipped`);
      }
    }
  }

  // Sprint 72-A advanced grading stages (curves / colorbalance /
  // colorchannelmixer) APPEND after lut3d when their keys are present; absent
  // keys append NOTHING (byte-stability for legacy and color-free projects).
  // buildAdvancedColorFilters re-validates every value itself, so a hand-made
  // state can never inject text into these fragments either.
  const advanced = buildAdvancedColorFilters(colorState);
  filters.push(...advanced.filters);
  warnings.push(...advanced.warnings);
  return { filters, warnings };
}

// ---------- preview (canvas ctx.filter) ----------
// CSS approximation of the same knobs. Documented deviations (export is the
// reference): CSS brightness() is multiplicative while eq brightness is an
// additive luma offset (the same +/-0.5 span is reused as a multiplier);
// temperature becomes a sepia cast when warm / a hue-rotate nudge when cool
// (CSS has no white-balance primitive); LUTs are export-only (ctx.filter
// cannot load .cube files). Returns '' when off/neutral - callers must treat
// an empty string as "do not touch ctx.filter".
export function previewFilterString(colorState) {
  if (!isObj(colorState) || colorState.on !== true) return '';
  const knob = (v) => {
    const n = toNum(v);
    return Number.isFinite(n) ? clamp1(n) : 0;
  };
  const parts = [];
  const exposure = knob(colorState.exposure);
  const contrast = knob(colorState.contrast);
  const saturation = knob(colorState.saturation);
  const temperature = knob(colorState.temperature);
  if (exposure !== 0) parts.push(`brightness(${(1 + exposure * EQ_BRIGHTNESS_GAIN).toFixed(3)})`);
  if (contrast !== 0) parts.push(`contrast(${(1 + contrast).toFixed(3)})`);
  if (saturation !== 0) parts.push(`saturate(${(1 + saturation).toFixed(3)})`);
  if (temperature > 0) parts.push(`sepia(${(temperature * 0.35).toFixed(3)})`);
  else if (temperature < 0) parts.push(`hue-rotate(${(temperature * 14).toFixed(1)}deg)`);
  return parts.join(' ');
}

// ---------- auto color (pure math) ----------
// signalstats-like frame statistics -> corrective exposure/contrast/saturation
// deltas in -1..1. Constants (documented, tested):
//   DARK_Y 90 / DARK_SPAN 60 - average luma below 90 lifts exposure, linear
//     from 0 at yAvg=90 to +1 at yAvg=30.
//   FLAT_RANGE 60 / FLAT_SPAN 60 - a luma range (yMax-yMin) below 60 counts
//     as flat and boosts contrast, linear from 0 at range=60 to +1 at range=0.
//   SAT_LOW 64 / SAT_SPAN 64 - saturationAvg below 64 (0..255 signalstats-like
//     scale) boosts saturation, linear from 0 at 64 to +1 at 0.
//   FLAT_SAT_GAIN 0.5 - a flat scene WITHOUT saturation data gets half the
//     flat contrast boost as saturation (flat frames read as dull).
// Neutral-in/neutral-out: a well-exposed, contrasty, saturated frame yields
// exactly { 0, 0, 0 }; junk/missing stats yield the same.
export const AUTO_COLOR = {
  darkY: 90, darkSpan: 60,
  flatRange: 60, flatSpan: 60,
  satLow: 64, satSpan: 64,
  flatSatGain: 0.5
};
export function computeAutoColor(stats) {
  const s = isObj(stats) ? stats : {};
  const num = (v) => {
    if (v == null || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const yAvg = num(s.yAvg);
  const yMin = num(s.yMin);
  const yMax = num(s.yMax);
  const satAvg = num(s.saturationAvg);
  let exposure = 0;
  let contrast = 0;
  let saturation = 0;
  if (yAvg !== null && yAvg < AUTO_COLOR.darkY) {
    exposure = clamp01((AUTO_COLOR.darkY - yAvg) / AUTO_COLOR.darkSpan);
  }
  let flatBoost = 0;
  if (yMin !== null && yMax !== null && yMax >= yMin) {
    const range = yMax - yMin;
    if (range < AUTO_COLOR.flatRange) {
      flatBoost = clamp01((AUTO_COLOR.flatRange - range) / AUTO_COLOR.flatSpan);
      contrast = flatBoost;
    }
  }
  let satFromFlat = flatBoost * AUTO_COLOR.flatSatGain;
  if (satAvg !== null && satAvg < AUTO_COLOR.satLow) {
    satFromFlat = Math.max(satFromFlat, clamp01((AUTO_COLOR.satLow - satAvg) / AUTO_COLOR.satSpan));
  }
  saturation = satFromFlat;
  return {
    exposure: r3(Math.max(-1, Math.min(1, exposure))),
    contrast: r3(Math.max(-1, Math.min(1, contrast))),
    saturation: r3(Math.max(-1, Math.min(1, saturation)))
  };
}

// ---------- LUT pack (procedural .cube texts) ----------
// Grid size: 16 points per axis (16^3 = 4096 data lines, ~100 KB of text per
// look - compact, and smooth monotonic curves interpolate cleanly at this
// density with ffmpeg's default tetrahedral interpolation).
export const LUT_SIZE = 16;

// Curve families - every per-channel curve maps [0,1] -> [0,1], keeps f(1) = 1
// and is monotonic NON-DECREASING by construction (proofs, u = 1-x):
//   dip(x, a)  = x * (1 - a*(1-x)^3)         pulls shadows DOWN.
//                f'(x) = 1 - a*(1-x)^2*(1-4x) >= 1 - a >= 0 for 0 <= a <= 1
//                (the bracket peaks at 1 when x=0).  dip(0)=0, dip(1)=1.
//   lift(x, a) = x + a*(1-x)^4               raises shadows.
//                f'(x) = 1 - 4a*(1-x)^3 >= 1 - 4a >= 0 for 0 <= a <= 0.25.
//                lift(0)=a (the lifted black point), lift(1)=1.
//   push(x, a) = (x + a*x^3) / (1 + a)       raises highlights.
//                f'(x) = (1 + 3a*x^2)/(1+a) > 0.  push(0)=0, push(1)=1.
// Compositions of the above stay monotonic; every constant used below sits
// inside the stated ranges.
const dip = (x, a) => x * (1 - a * Math.pow(1 - x, 3));
const lift = (x, a) => x + a * Math.pow(1 - x, 4);
const push = (x, a) => (x + a * Math.pow(x, 3)) / (1 + a);
const smoothstep = (x) => x * x * (3 - 2 * x); // S-curve around 0.5, f(0)=0 f(1)=1

// Builds a standard .cube document. Header order matters for ffmpeg's parser
// (verified in vf_lut3d.c parse_cube): the outer scan ignores EVERY line until
// LUT_3D_SIZE, and between data lines it only skips DOMAIN_*, TITLE, blank and
// '#' lines - so TITLE/LOOK_NAME are emitted BEFORE LUT_3D_SIZE (a LOOK_NAME
// after the size line would abort parsing). Data lines follow the verified
// ordering: blue slowest, green middle, RED fastest; each line is the OUTPUT
// "r g b" (0..1) for the implicit input grid point.
function buildCubeText(title, sample) {
  const head = [`TITLE "${title}"`, `LOOK_NAME "${title}"`, `LUT_3D_SIZE ${LUT_SIZE}`];
  const grid = [];
  for (let i = 0; i < LUT_SIZE; i++) grid.push(i / (LUT_SIZE - 1));
  const data = [];
  for (let k = 0; k < LUT_SIZE; k++) {         // blue: slowest axis
    for (let j = 0; j < LUT_SIZE; j++) {       // green: middle axis
      for (let i = 0; i < LUT_SIZE; i++) {     // red: fastest axis
        const o = sample(grid[i], grid[j], grid[k]);
        data.push(`${o[0].toFixed(6)} ${o[1].toFixed(6)} ${o[2].toFixed(6)}`);
      }
    }
  }
  return [...head, ...data].join('\n') + '\n';
}

// Look definitions - the math per look (all pure, deterministic):
//  teal-orange   - shadow teal tint + highlight warm lift: R dips in the
//                  shadows then pushes in the highlights (dip 0.10 -> push
//                  0.14), G lifts slightly (0.04) and B clearly (0.16) so dark
//                  pixels lean cyan-teal while bright pixels lean orange.
//  vintage-fade  - milky warm fade: every channel lifts its shadows, R most
//                  (0.12), G mid (0.09), B least (0.06) - the lifted black
//                  point stays warm-gray, whites untouched.
//  bw-classic    - Rec.601 luma (0.299/0.587/0.114) through a smoothstep
//                  S-curve, replicated to all three channels (true B&W needs
//                  channel mixing, so this look is NOT per-channel separable -
//                  the only one in the pack that isn't).
//  warm-golden   - golden hour: R pushes highlights (0.18), G pushes gently
//                  (0.06), B dips (0.10) - warm mids/highlights, suppressed
//                  blues.
//  cool-movie    - cool filmic look: R dips (0.10), G dips gently (0.04), B
//                  lifts (0.10) - blue-leaning shadows, near-identity highs.
const LOOK_CURVES = {
  'teal-orange': (r, g, b) => [push(dip(r, 0.10), 0.14), lift(g, 0.04), lift(b, 0.16)],
  'vintage-fade': (r, g, b) => [lift(r, 0.12), lift(g, 0.09), lift(b, 0.06)],
  'bw-classic': (r, g, b) => {
    const y = smoothstep(0.299 * r + 0.587 * g + 0.114 * b);
    return [y, y, y];
  },
  'warm-golden': (r, g, b) => [push(r, 0.18), push(g, 0.06), dip(b, 0.10)],
  'cool-movie': (r, g, b) => [dip(r, 0.10), dip(g, 0.04), lift(b, 0.10)]
};

const LUT_NAMES = {
  'none': 'None',
  'teal-orange': 'Teal & Orange',
  'vintage-fade': 'Vintage Fade',
  'bw-classic': 'B & W Classic',
  'warm-golden': 'Warm Golden',
  'cool-movie': 'Cool Movie'
};

// 'none' first (empty cubeText - selecting it never emits a lut3d filter),
// then the five generated looks. cubeText() results are cached per id.
const cubeCache = new Map();
export const LUT_PACK = [
  { id: 'none', name: LUT_NAMES['none'], cubeText: () => '' },
  ...Object.keys(LOOK_CURVES).map(id => ({
    id,
    name: LUT_NAMES[id],
    cubeText: () => {
      if (!cubeCache.has(id)) cubeCache.set(id, buildCubeText(LUT_NAMES[id], LOOK_CURVES[id]));
      return cubeCache.get(id);
    }
  }))
];

export function lutById(id) {
  return LUT_PACK.find(l => l.id === id) || null;
}

// Shallow copy of the pack (entries themselves are shared - treat them as
// read-only). Includes the 'none' entry so UIs can render it as the first
// swatch; callers that need only generated looks filter id !== 'none'.
export function listLuts() {
  return LUT_PACK.slice();
}

// ============================================================================
// SPRINT 72-A - ADVANCED GRADING CONTROLS (curves / colorbalance /
// colorchannelmixer). APPENDED, ADDITIVE BY CONTRACT: the S10 model above is
// untouched; three NEW OPTIONAL clip.color keys join it - absent stays absent
// and byte-stable:
//   color.curves       - { master?, red?, green?, blue? }, each an array of
//                        [x, y] control points with x, y in 0..1
//   color.colorBalance - { rs, gs, bs, rm, gm, bm, rh, gh, bh }, each -1..1
//                        (shadows / midtones / highlights x red/green/blue)
//   color.channelMixer - { rr, rg, rb, gr, gg, gb, br, bg, bb }, each -2..2
//                        (row = OUTPUT channel: outR = rr*inR + rg*inG + rb*inB)
// normalizeClipColor() repairs an EXPLICIT object only (the S10 pattern:
// missing keys stay missing, present-but-junk is repaired with a warning).
// buildColorFilters() APPENDS the three stages after lut3d when the keys are
// present and emits NOTHING when they are absent - legacy and color-free
// projects keep byte-identical args (golden-pinned in tests/color.test.mjs).
// Fixed stage order inside the color stage: eq -> colortemperature -> lut3d
// -> curves -> colorbalance -> colorchannelmixer (the advanced stages sculpt
// the graded/looked result; the fixed order keeps output deterministic).
//
// FFMPEG MAPPING (verified against the bundled FFmpeg 6.1.1-essentials build
// via `-h filter=`, real renders and the release/6.1 libavfilter sources):
//   curves (vf_curves.c): master/m, red/r, green/g, blue/b (+ all) take POINT
//     STRINGS - "x/y" pairs separated by single spaces, single-quoted inside
//     the filtergraph (probed: the quoted shape renders through BOTH -vf and
//     the exporter's filter_complex_script context). parse_points_str REJECTS
//     x or y outside [0,1] (probed: x=1.5 / y=1.5 / y=-0.2 fail the whole
//     graph, "Invalid key point coordinates") and requires x to strictly
//     increase at LUT resolution - (int)(x*255) must grow (probed: gaps of
//     0.002 and 0.0039 fail "too close from each other or not strictly
//     increasing", 0.005 passes) - hence CURVES_MIN_X_GAP = 0.005, STRICTER
//     than ffmpeg's 1/255 step so float rounding can never collide. There is
//     NO point-count cap in the filter (64 points probed OK);
//     CURVES_MAX_POINTS = 32 is a product bound, not an ffmpeg one. One point
//     parses but maps the channel to a FLAT COLOR (ffmpeg warns) - the
//     builder requires >= 2 usable points and skips the component otherwise.
//     Input below the first point / above the last pads with the endpoint's y
//     (probed: black + '0/0.2 1/0.8' -> 51, white -> 204). The master curve
//     composes AFTER the per-channel curves (config_input: graph[i][j] =
//     graph[MASTER][graph[i][j]]). interp (natural/pchip) and preset are NOT
//     emitted - filter defaults apply.
//   colorbalance (vf_colorbalance.c): rs/gs/bs (shadows), rm/gm/bm (mids),
//     rh/gh/bh (highlights), each float -1..1; probed: out-of-range (rs=1.5)
//     FAILS the whole graph ("Result too large"), so clamping is REQUIRED,
//     not cosmetic. pl (preserve lightness, default false) is not emitted.
//     S71-A MASK QUIRK (colormatch.test.mjs; re-probed here): the per-pixel
//     band coordinate is l = max(r,g,b) + min(r,g,b) - NOT an average, range
//     0..2 - and get_component() weights the bands with a=4, b=1/3,
//     scale=0.7, so MID GRAY (l ~= 1.0) lands in the HIGHLIGHT band: rm/gm/bm
//     are a NO-OP on 0x808080 (probed) while rh/gh/bh do the work (rh=0.5
//     lifts R 128 -> 217). Dark tones (l ~= 0.25 for 0x202020) answer rs and
//     slightly rm; bright tones answer rh/gh/bh. pl=true rebuilds each pixel
//     through HSL at the ORIGINAL (max+min)/2 lightness, with the quirk that
//     max==1 or min==0 forces saturation 0 (probed: pl on pure red yields a
//     gray at the same lightness). The 9 knobs map 1:1 onto the filter
//     options; the band behavior above is DOCUMENTED, not compensated.
//   colorchannelmixer (vf_colorchannelmixer.c): rr..bb doubles -2..2 (probed:
//     rr=3.0 / rr=-3.0 fail the graph - clamp required). Matrix direction
//     verified from the lut build AND renders: outR = rr*inR + rg*inG + rb*inB,
//     outG = gr*inR + gg*inG + gb*inB, outB = br*inR + bg*inG + bb*inB
//     (probed: green source + rg=1 paints red; red source + gr=1 paints
//     green; rr=0.5 halves red; negative gains clip at 0). Diagonal defaults
//     are 1 (rr/gg/bb), off-diagonal 0 - only non-default knobs are emitted,
//     in the fixed CHANNEL_MIXER_KEYS order. ALPHA options (ra/ga/ba/ar/ag/
//     ab/aa) are NEVER emitted: the exporter's opacity stage owns
//     colorchannelmixer=aa and grading must not touch alpha. pc/pa
//     (preserve color) are not emitted.
//   PIXEL FORMATS: all three filters are RGB-ONLY (no YUV format in their
//     lists). The exporter's color stage runs inside a format=yuva444p chain
//     (chromakey/overlay alpha upstream, fade alpha=1 + opacity aa
//     downstream), so ffmpeg auto-inserts conversions - probed
//     ALPHA-PRESERVING: an alpha plane of 128 (made with
//     colorchannelmixer=aa=0.5) survives each of the three filters alone AND
//     all three combined, and a downstream fade alpha=1 still ramps. No
//     format guard is emitted; the known cost is an 8-bit YUV->RGB->YUV round
//     trip per advanced stage.
//
// INJECTION SAFETY: every emitted number passes toNum + clamp + r4/toFixed
// (validated literals only); curves point strings can contain only [0-9],
// '.', '/' and single spaces - no quote/colon/comma can ever appear - and are
// wrapped in single quotes exactly like the lut3d paths above.
//
// PREVIEW: previewFilterString() is UNCHANGED - the advanced stages are
// EXPORT-ONLY in this wave (CSS filter functions cannot express control
// points / band balance / channel mixing; the S10 LUT export-only precedent).
// ============================================================================

// Curves component order in the emitted option string (matches -h order).
export const CURVES_COMPONENTS = ['master', 'red', 'green', 'blue'];
// Product bound on control points per component (ffmpeg has no cap - probed).
export const CURVES_MAX_POINTS = 32;
// Minimum x spacing between kept points: ffmpeg requires (int)(x*255) to
// strictly increase (probed: 0.0039 fails, 0.005 passes); 0.005*255 = 1.275
// guarantees a >= 1 integer step even with float rounding.
export const CURVES_MIN_X_GAP = 0.005;
// colorBalance: the 9 band knobs in emission order (rs..bh), each -1..1.
export const COLOR_BALANCE_KEYS = ['rs', 'gs', 'bs', 'rm', 'gm', 'bm', 'rh', 'gh', 'bh'];
export const COLOR_BALANCE_LIMIT = 1;
// channelMixer: the 9 RGB mixing gains in emission order; row = OUTPUT
// channel. Diagonal defaults 1, off-diagonal 0 (the filter's own defaults -
// only non-default knobs are emitted). Alpha gains are deliberately absent.
export const CHANNEL_MIXER_KEYS = ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'];
export const CHANNEL_MIXER_LIMIT = 2;
export const CHANNEL_MIXER_DEFAULTS = { rr: 1, rg: 0, rb: 0, gr: 0, gg: 1, gb: 0, br: 0, bg: 0, bb: 1 };
// The three new clip.color keys (for consumers that enumerate them).
export const ADVANCED_COLOR_KEYS = ['curves', 'colorBalance', 'channelMixer'];

// 4-decimal rounding; -0 normalises to 0 (r3 precedent, one decade finer).
const r4 = (x) => { const r = Math.round(x * 10000) / 10000; return r === 0 ? 0 : r; };
const clampTo = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// Compact deterministic literal for curve coordinates: r4 of a finite clamped
// number can only produce [0-9], '.', '-' (0.5 -> "0.5", 1 -> "1", -0 -> "0").
const fmtCoord = (v) => String(r4(v));

// Repairs ONE curves component (raw value -> array of [x, y] or null). The
// normalizer and the builder share this function, so both contexts repair
// identically and the repair is IDEMPOTENT (cleaned points pass through
// unchanged, silently). warn receives complete, self-describing messages.
// Rules (all probed - see the sprint header):
//  - non-array -> null + warning;
//  - entries must be arrays with two finite numbers (numeric strings coerce,
//    toNum); anything else is dropped with a warning;
//  - x/y clamp to 0..1 with a warning (ffmpeg REJECTS out-of-range points);
//  - stable sort by x, then a point closer than CURVES_MIN_X_GAP to the last
//    kept point is dropped with a warning;
//  - truncation to CURVES_MAX_POINTS with a warning;
//  - fewer than 2 usable points -> null (one point is a flat color, never the
//    grading intent); an EMPTY input array drops silently.
function cleanCurvePoints(value, warn, comp) {
  if (!Array.isArray(value)) {
    warn(`curves ${comp} is not a point array; skipped.`);
    return null;
  }
  const hadEntries = value.length > 0;
  const cleaned = [];
  value.forEach((entry, i) => {
    if (!Array.isArray(entry) || entry.length < 2) {
      warn(`curves ${comp} point ${i} is not an [x, y] pair; dropped.`);
      return;
    }
    const x = toNum(entry[0]);
    const y = toNum(entry[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      warn(`curves ${comp} point ${i} has non-finite coordinates; dropped.`);
      return;
    }
    const cx = clampTo(x, 0, 1);
    const cy = clampTo(y, 0, 1);
    if (cx !== x) warn(`curves ${comp} point ${i} x ${x} clamped to ${cx}.`);
    if (cy !== y) warn(`curves ${comp} point ${i} y ${y} clamped to ${cy}.`);
    cleaned.push([cx, cy]);
  });
  cleaned.sort((a, b) => a[0] - b[0]); // stable: equal x keeps input order
  const kept = [];
  for (const p of cleaned) {
    if (kept.length && p[0] - kept[kept.length - 1][0] < CURVES_MIN_X_GAP) {
      warn(`curves ${comp} point x=${p[0]} is closer than ${CURVES_MIN_X_GAP} to the previous point; dropped.`);
      continue;
    }
    kept.push(p);
  }
  if (kept.length > CURVES_MAX_POINTS) {
    warn(`curves ${comp} has more than ${CURVES_MAX_POINTS} points; truncated.`);
    kept.length = CURVES_MAX_POINTS;
  }
  if (kept.length < 2) {
    if (hadEntries) warn(`curves ${comp} has fewer than 2 usable points; skipped.`);
    return null;
  }
  return kept;
}

// Structural repair of one curves value: { master?, red?, green?, blue? }
// with cleaned [x, y] arrays. Returns null when the value itself is unusable
// (the caller then DROPS the key - absent stays absent). Unknown keys are
// ignored with a warning; the input is never mutated.
export function normalizeCurves(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(value)) {
    w('curves is not an object; ignored.');
    return null;
  }
  const out = {};
  for (const comp of CURVES_COMPONENTS) {
    if (value[comp] === undefined) continue;
    const pts = cleanCurvePoints(value[comp], w, comp);
    if (pts) out[comp] = pts;
  }
  for (const k of Object.keys(value)) {
    if (!CURVES_COMPONENTS.includes(k)) w(`curves has unknown key "${k.slice(0, 20)}"; ignored.`);
  }
  return out;
}

// Structural repair of one colorBalance value: only the knobs PRESENT in the
// input survive (repaired to -1..1; junk falls back to 0 with a warning -
// the slider precedent). Absent knobs stay absent (the filter's own 0
// defaults apply at render). null when the value itself is unusable.
export function normalizeColorBalance(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(value)) {
    w('colorBalance is not an object; ignored.');
    return null;
  }
  const out = {};
  for (const key of COLOR_BALANCE_KEYS) {
    if (value[key] === undefined) continue;
    const raw = toNum(value[key]);
    if (!Number.isFinite(raw)) {
      w(`colorBalance ${key} ${JSON.stringify(String(value[key]).slice(0, 20))} is not a finite number; using 0.`);
      out[key] = 0;
      continue;
    }
    const clamped = clampTo(raw, -COLOR_BALANCE_LIMIT, COLOR_BALANCE_LIMIT);
    if (clamped !== raw) w(`colorBalance ${key} ${raw} clamped to ${clamped}.`);
    out[key] = clamped;
  }
  for (const k of Object.keys(value)) {
    if (!COLOR_BALANCE_KEYS.includes(k)) w(`colorBalance has unknown key "${k.slice(0, 20)}"; ignored.`);
  }
  return out;
}

// Structural repair of one channelMixer value: only the knobs PRESENT in the
// input survive (repaired to -2..2; junk falls back to the key's filter
// default with a warning). Absent knobs stay absent. null when the value
// itself is unusable. Alpha keys are never part of the model (the opacity
// stage owns colorchannelmixer=aa).
export function normalizeChannelMixer(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(value)) {
    w('channelMixer is not an object; ignored.');
    return null;
  }
  const out = {};
  for (const key of CHANNEL_MIXER_KEYS) {
    if (value[key] === undefined) continue;
    const raw = toNum(value[key]);
    if (!Number.isFinite(raw)) {
      w(`channelMixer ${key} ${JSON.stringify(String(value[key]).slice(0, 20))} is not a finite number; using ${CHANNEL_MIXER_DEFAULTS[key]}.`);
      out[key] = CHANNEL_MIXER_DEFAULTS[key];
      continue;
    }
    const clamped = clampTo(raw, -CHANNEL_MIXER_LIMIT, CHANNEL_MIXER_LIMIT);
    if (clamped !== raw) w(`channelMixer ${key} ${raw} clamped to ${clamped}.`);
    out[key] = clamped;
  }
  for (const k of Object.keys(value)) {
    if (!CHANNEL_MIXER_KEYS.includes(k)) w(`channelMixer has unknown key "${k.slice(0, 20)}"; ignored.`);
  }
  return out;
}

// ---------- S72-A fragment builders ----------
// Each returns the filter string or null (nothing to emit). Junk KNOB values
// neutralise silently exactly like the S10 slider knobs (warnings live in
// normalizeClipColor at load time); STRUCTURAL junk (a key value that is not
// an object, a component that is not a point array) warns, like the LUT path
// rules above. Every number passes toNum + clamp + r4/toFixed, so only
// validated literals can reach a fragment.
function curvesFragment(curvesState, warnings) {
  if (!isObj(curvesState)) {
    warnings.push('curves is not an object; stage skipped');
    return null;
  }
  const parts = [];
  for (const comp of CURVES_COMPONENTS) {
    if (curvesState[comp] === undefined) continue;
    const pts = cleanCurvePoints(curvesState[comp], (m) => warnings.push(m), comp);
    if (pts) parts.push(`${comp}='${pts.map(p => `${fmtCoord(p[0])}/${fmtCoord(p[1])}`).join(' ')}'`);
  }
  return parts.length ? `curves=${parts.join(':')}` : null;
}

function colorBalanceFragment(cbState, warnings) {
  if (!isObj(cbState)) {
    warnings.push('colorBalance is not an object; stage skipped');
    return null;
  }
  const parts = [];
  for (const key of COLOR_BALANCE_KEYS) {
    if (cbState[key] === undefined) continue;
    const n = toNum(cbState[key]);
    const q = Number.isFinite(n) ? r4(clampTo(n, -COLOR_BALANCE_LIMIT, COLOR_BALANCE_LIMIT)) : 0;
    if (q !== 0) parts.push(`${key}=${q.toFixed(4)}`);
  }
  return parts.length ? `colorbalance=${parts.join(':')}` : null;
}

function channelMixerFragment(cmState, warnings) {
  if (!isObj(cmState)) {
    warnings.push('channelMixer is not an object; stage skipped');
    return null;
  }
  const parts = [];
  for (const key of CHANNEL_MIXER_KEYS) {
    if (cmState[key] === undefined) continue;
    const n = toNum(cmState[key]);
    const q = Number.isFinite(n)
      ? r4(clampTo(n, -CHANNEL_MIXER_LIMIT, CHANNEL_MIXER_LIMIT))
      : CHANNEL_MIXER_DEFAULTS[key];
    if (q !== CHANNEL_MIXER_DEFAULTS[key]) parts.push(`${key}=${q.toFixed(4)}`);
  }
  return parts.length ? `colorchannelmixer=${parts.join(':')}` : null;
}

// The three advanced stages as one builder: { filters, warnings } - empty
// when grading is off or no new key carries anything to emit. buildColorFilters
// appends these after lut3d; also callable standalone. opts is accepted for
// symmetry with buildColorFilters (the advanced stages need no text channel).
export function buildAdvancedColorFilters(colorState, opts = {}) {
  const warnings = [];
  const filters = [];
  if (!isObj(colorState) || colorState.on !== true) return { filters, warnings };
  if (colorState.curves !== undefined) {
    const f = curvesFragment(colorState.curves, warnings);
    if (f) filters.push(f);
  }
  if (colorState.colorBalance !== undefined) {
    const f = colorBalanceFragment(colorState.colorBalance, warnings);
    if (f) filters.push(f);
  }
  if (colorState.channelMixer !== undefined) {
    const f = channelMixerFragment(colorState.channelMixer, warnings);
    if (f) filters.push(f);
  }
  return { filters, warnings };
}