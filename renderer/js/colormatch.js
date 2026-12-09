// renderer/js/colormatch.js - shot/color matching engine (Sprint 71A, Phase 9
// deep color; research N43: shot/color matching is a workflow).
// Pure ESM. The ONLY import is color.js (EQ_BRIGHTNESS_GAIN + normalizeClipColor
// - stable S10 exports; color.js is composed WITH, never modified), which is
// itself dependency-free except util.js - safe in the browser renderer AND the
// headless CLI, and unit-testable in node --test.
//
// WHAT THIS IS
//   A pure reference-matching model: measure a SOURCE frame and a REFERENCE
//   frame with frameStats(), derive the delta that aligns source -> reference
//   (matchCorrection / matchCorrectionEq), and map that delta onto the
//   existing clip.color model (correctionToColorPatch / matchClipColor).
//   The GUI (S71-B) drives the workflow: sample two frames -> compute the
//   correction -> apply it as ONE undo step. Nothing here touches FFmpeg or
//   the DOM - the fragments produced are the same shapes the exporter already
//   renders (empirically verified against the bundled FFmpeg 6.1.1; see the
//   EQ/COLORBALANCE section and tests/colormatch.test.mjs).
//
// PIXELS SHAPE (documented contract - the sampling shapes the same frame data
// S69 scopes.js consumes; {width,height,data} is the house frame container)
//   frameStats(pixels) accepts EITHER:
//     { width, height, data } - width/height: integers >= 1; data: array-like
//       of numbers (Array / Uint8ClampedArray / Buffer), row-major, RGB
//       (3 values/pixel) or RGBA (4). The stride is INFERRED: 4 when
//       data.length >= width*height*4, else 3. Data shorter than
//       width*height*3 measures the complete pixels it holds (warn).
//     a bare array-like - flat RGB triples (width = floor(length/3), height 1).
//   Channel values are 0..255 bytes: out-of-range values clamp (warn once),
//   non-finite values count as 0 (warn once). Junk returns null (warn) -
//   callers degrade, they never crash.
//
// FRAME STATS SHAPE (returned by frameStats; means/stddevs rounded to 4 decimals)
//   { width, height, pixels,
//     rMean, gMean, bMean,        // per-channel mean
//     rStd, gStd, bStd,           // per-channel POPULATION stddev (divide by N)
//     yMean, yStd,                // Rec.601 luma 0.299R + 0.587G + 0.114B
//                                 //   (same weights as color.js bw-classic)
//     chromaSpread }              // mean per-pixel (max-min channel spread):
//                                 //   the saturation proxy the match aligns
//
// MATCH FORMULAS (constants in MATCH below - exported so tests/UI can derive
// the same numbers instead of re-hardcoding them; AUTO_COLOR precedent.
// Deterministic; every knob clamped to the color.js range -1..1, r3-rounded):
//   balance(s)   = (rMean - bMean) / max(rMean + bMean, balanceFloor)
//   exposure     = clamp((refYMean - srcYMean) / exposureSpan)
//   contrast     = clamp((refYStd / max(srcYStd, contrastFloor) - 1) * contrastGain)
//                  0 when BOTH stds are below contrastFloor (flat/flat is
//                  neutral, not a -0.5 pull-down)
//   saturation   = clamp((refSpread / max(srcSpread, satFloor) - 1) * satGain)
//                  0 when BOTH spreads are below satFloor (same guard)
//   temperature  = clamp((balance(ref) - balance(src)) * tempGain)
//   Sign conventions match the color.js knobs: positive exposure brightens,
//   positive contrast widens luma spread, positive saturation boosts chroma,
//   positive temperature WARMS (color.js: negative = cool, positive = warm).
//   A junk/missing component degrades just its term to 0 - the other terms
//   still compute; a non-object stats argument warns and is unavailable.
//
// EQ / COLORBALANCE SHAPE (matchCorrectionEq - the ALTERNATIVE filter shape,
// for callers that want ready fragments instead of clip.color knobs)
//   exposure/contrast/saturation ride eq with color.js's EXACT verified
//   mapping: brightness = exposure * EQ_BRIGHTNESS_GAIN, contrast = 1 + knob,
//   saturation = 1 + knob; neutral components omitted, fixed option order
//   brightness:contrast:saturation, toFixed(4) literals only - a
//   buildColorFilters() eq fragment built from the same knobs is BYTE-IDENTICAL
//   (verified in the tests).
//   temperature rides colorbalance instead of colortemperature:
//     rm = rh =  temperature * cbGain
//     bm = bh = -temperature * cbGain
//   WHY midtones AND highlights (empirically verified against the bundled
//   FFmpeg 6.1.1 renders + the release/6.1 vf_colorbalance.c source): the
//   filter masks pixels by l = max(r,g,b) + min(r,g,b) (range 0..2, NOT an
//   average). The midtone mask peaks near l ~ 1/3 (dark pixels) and is ZERO
//   for mid gray (l ~ 1); the highlight mask takes over from l ~ 0.42 up.
//   Driving rm+rh (and bm+bh) therefore covers dark THROUGH mid-gray pixels;
//   shadows (rs/bs) stay untouched on purpose so blacks are never crushed.
//   pl keeps its filter default (0) and is not emitted. Verified renders:
//   mid gray + rh=0.5/bh=-0.5 -> R up / B down (mirror reverses); rm/bm
//   ALONE is a no-op on mid gray; dark 0x402020 + rm/bm=0.5 warms strongly.
//
// COMPOSE (color.js knobs are the model of record; absent-stays-absent)
//   correctionToColorPatch(c) -> { on: true, exposure, contrast, saturation,
//     temperature } - a clip.color knob patch with NO lut key (legacy-absent
//   semantics: an absent lut stays absent; color.js validate.js rules).
//   matchClipColor(currentColor, c) -> the FULL clip.color state:
//   normalizeClipColor() of the current state (warnings pass through), the
//   correction knobs overlaid, on forced true, the existing lut value kept.
//   The result feeds buildColorFilters() / the store's setClipProp('color')
//   exactly like hand-made grading.

import { EQ_BRIGHTNESS_GAIN, normalizeClipColor } from './color.js';

// Formula constants (documented above). All must be positive finite numbers;
// invalid overrides fall back to the defaults with a warning.
export const MATCH = {
  exposureSpan: 64,   // luma levels per unit exposure knob (knob 1.0 = eq
                      //   brightness 0.5 ~ 127 levels, so this span is
                      //   deliberately gentler than the full eq range)
  contrastGain: 0.5,  // (stdRatio - 1) * gain; ratio 3.0 -> knob +1
  contrastFloor: 4,   // luma-std noise floor (ratio guard)
  satGain: 0.5,       // (spreadRatio - 1) * gain
  satFloor: 4,        // chroma-spread noise floor
  tempGain: 2.5,      // R/B-balance delta per unit temperature knob
  balanceFloor: 1,    // (rMean + bMean) below this -> balance 0 (dark guard)
  cbGain: 0.3         // colorbalance strength per unit temperature knob
};

const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// array-like: real arrays, typed arrays, Uint8ClampedArray, Buffers - anything
// with a numeric length that is not a string/function.
const isArrLike = (v) => v !== null && typeof v === 'object' && typeof v.length === 'number';
// rounding precedent (color.js r3): -0 normalises to 0 so deepEqual comparisons
// and JSON output stay clean. Stats round finer (4) than knobs (3).
const r4 = (x) => { const r = Math.round(x * 10000) / 10000; return r === 0 ? 0 : r; };
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };
// color.js computeAutoColor() semantics: numbers pass, non-empty strings
// coerce, everything else (null/bool/objects/blank) is unavailable.
const num = (v) => {
  if (v == null || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// ---------- frame stats ----------
// Measures one frame's channel/luma statistics. Returns null (with a warning)
// for junk; never throws, never mutates the input (frozen-input safe).
export function frameStats(pixels, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};

  // ---- resolve the pixel buffer ----
  let data = null, width = 0, height = 0, stride = 3;
  if (isObj(pixels)) {
    if (!isArrLike(pixels.data)) {
      w('frame data is not an array-like of channel values; cannot measure.');
      return null;
    }
    width = pixels.width;
    height = pixels.height;
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
      w('frame width/height must be integers >= 1; cannot measure.');
      return null;
    }
    data = pixels.data;
    stride = data.length >= width * height * 4 ? 4 : 3;
    if (data.length < width * height * 3) {
      w(`frame data holds fewer than the declared ${width}x${height} pixels; measuring the complete pixels present.`);
    }
  } else if (isArrLike(pixels)) {
    data = pixels;
    width = Math.floor(pixels.length / 3);
    height = 1;
    stride = 3;
    if (width < 1) {
      w('frame data is empty; cannot measure.');
      return null;
    }
  } else {
    w('frame is not a {width,height,data} object or a flat RGB array; cannot measure.');
    return null;
  }

  const n = Math.min(width * height, Math.floor(data.length / stride));
  if (n < 1) {
    w('no complete pixels to measure.');
    return null;
  }

  // ---- accumulate (warn once per value category, never per pixel) ----
  let warnedBad = false, warnedRange = false;
  const chan = (v) => {
    const c = Number(v);
    if (!Number.isFinite(c)) { warnedBad = true; return 0; }
    if (c < 0 || c > 255) { warnedRange = true; return c < 0 ? 0 : 255; }
    return c;
  };
  let rSum = 0, gSum = 0, bSum = 0;
  let rSq = 0, gSq = 0, bSq = 0;
  let ySum = 0, ySq = 0, spreadSum = 0;
  for (let i = 0; i < n; i++) {
    const base = i * stride;
    const r = chan(data[base]);
    const g = chan(data[base + 1]);
    const b = chan(data[base + 2]);
    rSum += r; gSum += g; bSum += b;
    rSq += r * r; gSq += g * g; bSq += b * b;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    ySum += y; ySq += y * y;
    spreadSum += Math.max(r, g, b) - Math.min(r, g, b);
  }
  if (warnedBad) w('non-finite channel values counted as 0.');
  if (warnedRange) w('channel values outside 0..255 clamped.');

  // ---- population stddev (divide by N), Rec.601 luma ----
  const rMean = rSum / n, gMean = gSum / n, bMean = bSum / n;
  const yMean = ySum / n;
  const std = (sqSum, mean) => Math.sqrt(Math.max(0, sqSum / n - mean * mean));
  return {
    width, height, pixels: n,
    rMean: r4(rMean), gMean: r4(gMean), bMean: r4(bMean),
    rStd: r4(std(rSq, rMean)), gStd: r4(std(gSq, gMean)), bStd: r4(std(bSq, bMean)),
    yMean: r4(yMean), yStd: r4(std(ySq, yMean)),
    chromaSpread: r4(spreadSum / n)
  };
}

// ---------- constants resolution ----------
// opts may override any MATCH constant (a positive finite number); anything
// else keeps the default with a warning. Returns a fresh object every call.
function resolveConstants(opts, w) {
  const k = { ...MATCH };
  if (!isObj(opts)) return k;
  for (const key of Object.keys(MATCH)) {
    if (opts[key] === undefined) continue;
    const v = num(opts[key]);
    if (v !== null && v > 0) k[key] = v;
    else w(`match option "${key}" is not a positive finite number; using the default.`);
  }
  return k;
}

// ---------- match correction (color-model knobs) ----------
// The delta aligning source -> reference, in clip.color knob units (-1..1).
// opts overrides MATCH constants (positive finite numbers only); warn is the
// optional repair-warning callback (house pattern). Junk/missing stats degrade
// the affected term to 0; both-sides-junk yields the all-neutral correction.
// Deterministic; frozen inputs are never mutated.
export function matchCorrection(sourceStats, refStats, opts = {}, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(sourceStats)) w('source stats are not an object; treating them as unavailable.');
  if (!isObj(refStats)) w('reference stats are not an object; treating them as unavailable.');
  const k = resolveConstants(opts, w);
  const read = (stats, key) => (isObj(stats) ? num(stats[key]) : null);

  const srcY = read(sourceStats, 'yMean'), refY = read(refStats, 'yMean');
  const srcYs = read(sourceStats, 'yStd'), refYs = read(refStats, 'yStd');
  const srcSp = read(sourceStats, 'chromaSpread'), refSp = read(refStats, 'chromaSpread');
  const srcR = read(sourceStats, 'rMean'), srcB = read(sourceStats, 'bMean');
  const refR = read(refStats, 'rMean'), refB = read(refStats, 'bMean');

  // exposure: luma-mean delta (levels -> knob via exposureSpan)
  const exposure = (srcY !== null && refY !== null)
    ? clamp1((refY - srcY) / k.exposureSpan) : 0;

  // contrast: luma-std ratio (floor-guarded; flat/flat is neutral)
  let contrast = 0;
  if (srcYs !== null && refYs !== null) {
    if (!(srcYs < k.contrastFloor && refYs < k.contrastFloor)) {
      contrast = clamp1((refYs / Math.max(srcYs, k.contrastFloor) - 1) * k.contrastGain);
    }
  }

  // saturation: chroma-spread ratio (same guard)
  let saturation = 0;
  if (srcSp !== null && refSp !== null) {
    if (!(srcSp < k.satFloor && refSp < k.satFloor)) {
      saturation = clamp1((refSp / Math.max(srcSp, k.satFloor) - 1) * k.satGain);
    }
  }

  // temperature: R/B mean-balance delta (positive = warm, color.js convention)
  let temperature = 0;
  if (srcR !== null && srcB !== null && refR !== null && refB !== null) {
    const balance = (r, b) => (r - b) / Math.max(r + b, k.balanceFloor);
    temperature = clamp1((balance(refR, refB) - balance(srcR, srcB)) * k.tempGain);
  }

  return {
    exposure: r3(exposure), contrast: r3(contrast),
    saturation: r3(saturation), temperature: r3(temperature)
  };
}

// ---------- match correction (eq / colorbalance fragments) ----------
// The alternative ready-to-render shape. eq mirrors color.js's verified
// mapping EXACTLY (byte-identical fragments for identical knobs); temperature
// rides colorbalance (midtones + highlights, documented above). Returns:
//   { correction,            // the same knob correction matchCorrection gives
//     eq,                    // effective eq filter values {brightness,contrast,saturation}
//     colorbalance,          // {rm,rh,bm,bh} numbers, or null when temperature is neutral
//     filters,               // ready fragments (eq first, colorbalance second); [] when neutral
//     filterString }         // filters.join(',') - '' when neutral (byte identity)
export function matchCorrectionEq(sourceStats, refStats, opts = {}, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  const correction = matchCorrection(sourceStats, refStats, opts, w);
  // cbGain is re-resolved for the colorbalance split; matchCorrection already
  // warned about any invalid override, so this pass stays silent.
  const k = resolveConstants(opts, () => {});

  // eq: emit only the non-neutral components, fixed order (the filter's own
  // defaults are the neutral values: brightness 0.0 / contrast 1.0 /
  // saturation 1.0) - identical to color.js buildColorFilters().
  const eq = [];
  if (correction.exposure !== 0) eq.push(`brightness=${(correction.exposure * EQ_BRIGHTNESS_GAIN).toFixed(4)}`);
  if (correction.contrast !== 0) eq.push(`contrast=${(1 + correction.contrast).toFixed(4)}`);
  if (correction.saturation !== 0) eq.push(`saturation=${(1 + correction.saturation).toFixed(4)}`);

  // colorbalance: the temperature knob split across red (add) and blue
  // (subtract) on BOTH the midtone and highlight masks (the mask quirk above).
  let colorbalance = null;
  const cb = [];
  if (correction.temperature !== 0) {
    const pos = correction.temperature * k.cbGain;
    const neg = -pos;
    colorbalance = { rm: r4(pos), rh: r4(pos), bm: r4(neg), bh: r4(neg) };
    const ps = pos.toFixed(4), ns = neg.toFixed(4);
    cb.push(`rm=${ps}`, `rh=${ps}`, `bm=${ns}`, `bh=${ns}`);
  }

  const filters = [];
  if (eq.length) filters.push(`eq=${eq.join(':')}`);
  if (cb.length) filters.push(`colorbalance=${cb.join(':')}`);

  return {
    correction,
    eq: {
      brightness: correction.exposure * EQ_BRIGHTNESS_GAIN,
      contrast: 1 + correction.contrast,
      saturation: 1 + correction.saturation
    },
    colorbalance,
    filters,
    filterString: filters.join(',')
  };
}

// ---------- compose with the color.js model ----------
// A correction -> a clip.color knob patch. NO lut key is emitted: legacy
// projects carry no color at all and an absent lut stays absent (validate.js
// byte-stability). Knobs are re-validated + clamped like every other clip
// consumer does; junk degrades to a neutral patch (with a warning).
export function correctionToColorPatch(correction, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(correction)) w('correction is not an object; producing a neutral patch.');
  const c = isObj(correction) ? correction : {};
  const knob = (v) => {
    const n = num(v);
    return n === null ? 0 : clamp1(n);
  };
  return {
    on: true,
    exposure: r3(knob(c.exposure)),
    contrast: r3(knob(c.contrast)),
    saturation: r3(knob(c.saturation)),
    temperature: r3(knob(c.temperature))
  };
}

// The full compose: normalize the current clip.color (color.js semantics -
// warnings pass through), overlay the correction knobs, force on:true, keep
// the existing lut value. The result is a valid clip.color state for the
// store's setClipProp('color') / buildColorFilters(). Frozen inputs safe.
export function matchClipColor(currentColor, correction, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  const base = normalizeClipColor(currentColor, w);
  const patch = correctionToColorPatch(correction, w);
  return {
    ...base,
    on: true,
    exposure: patch.exposure,
    contrast: patch.contrast,
    saturation: patch.saturation,
    temperature: patch.temperature
  };
}