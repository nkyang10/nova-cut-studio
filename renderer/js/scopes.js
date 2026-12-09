// renderer/js/scopes.js - Color Scopes engine (Sprint 69A, research N41: video
// scopes are the grading measurement currency). Pure ESM; ZERO imports - safe
// in the browser renderer AND the headless CLI and unit-testable in node --test.
//
// This module shapes scope DATA (histogram / waveform / vectorscope) from pixel
// arrays the CALLER hands it. It does NOT read video, decode frames, or touch
// the DOM - that is the GUI's job (see the FRAME-SAMPLING CONTRACT below). The
// analysis precedents it follows: highlights.js columnEnergyFromGrayFrames (S41
// motion analysis - the app samples frames via a bounded ffmpeg decode and the
// pure engine shapes the signal) and color.js (S10 - Rec.601 luma coefficients
// 0.299/0.587/0.114 reused here for waveform + histogram luma, matching the
// bw-classic LUT look).
//
// PIXEL INPUT CONTRACT (the ONE shape every entry point accepts)
//   A frame is { width, height, data }:
//     width, height - positive integers (coerced with Math.floor(Number(..)));
//     data          - array-like (Uint8Array / Uint8ClampedArray / Array) of
//                     length >= width*height*3, RGB-INTERLACED row-major:
//                       pixel (x, y) lives at offset (y*width + x)*3 with
//                       R = +0, G = +1, B = +2.
//   Channel values are 8-BIT VIDEO RANGE 0..255 (the motion.js gray-byte
//   convention). There is NO 0..1 auto-detection - a normalized 0..1 input is
//   read as near-black and clamped, which is the documented behavior. Values
//   outside [0, 255] clamp to the nearest edge; non-finite/junk entries coerce
//   to 0 (a corrupt buffer still analyzes, never throws). Extra bytes past
//   width*height*3 are ignored. Inputs are NEVER mutated (frozen-input pure).
//
// COLOR SPACES (documented, deterministic)
//   Luma: Rec.601, Y = 0.299R + 0.587G + 0.114B on 0..255 channels (float
//   result in [0, 255]; histogram bins round it, waveform keeps the float).
//   Vectorscope: BT.601 FULL-RANGE YCbCr Cb/Cr scatter. Each pixel maps to
//   (cb, cr) in [0, 1] with 0.5 = neutral; gray lands exactly on the centre,
//   saturated primaries push outward (hue = angle, saturation = radius). The
//   exact constants live in rgbToCbCr() below so tests and UIs derive the same
//   numbers instead of re-hardcoding them.
//
// FALLBACK POLICY (documented deviation from highlights.js's null-on-junk):
//   every entry point ALWAYS returns a well-shaped, drawable result - never
//   null - so the scopes GUI can render empty axes without null-checking.
//   Structurally unusable input (missing/odd dims, short buffer, non-array)
//   yields the empty/zero-filled form of that scope:
//     histogramFromFrame  -> { binCount, total: 0, red/green/blue/luma: zeros }
//     waveformFromFrames  -> { width: 0, min/max/mean: [] }
//     vectorscopeFromFrame-> { space: 'ycbcr', points: [], count: 0 }
//
// FRAME-SAMPLING CONTRACT (item 4 of task-116)
//   The GUI owns decoding and sampling: it hands the engine whole frames (any
//   number, any resolution it chose to decode). The engine treats every frame
//   it is given as complete and computes deterministically from exactly those
//   pixels - it never reaches for video itself. Cost control therefore lives
//   with the caller (the S41 motion path decodes N downscaled frames over a
//   bounded window; the scopes GUI may do the same, or downscale before
//   passing). Two engine-side bounds keep output sizes sane:
//     - histogram/waveform output is O(bins)/O(width) regardless of pixel
//       count (they aggregate), so they always scan every pixel given;
//     - vectorscope output is O(pixels), so it accepts opts.stride (default 1
//       = every pixel) to deterministically subsample: pixel p is processed
//       when p % stride === 0, i.e. a fixed-step walk from the first pixel.
//
// DETERMINISM / PURITY
//   No randomness, no clock, no I/O, no module-level mutable state. Same input
//   -> byte-identical output, always. Input objects and buffers are only read;
//   frozen inputs work and are never written to. opts.warn (optional function)
//   receives at most one self-describing message per call when junk is coerced
//   or an option falls back; the default is a silent no-op.

// ---------- constants ----------

// Documented cost/shape defaults (frozen; callers may override per call).
export const SCOPES_DEFAULTS = Object.freeze({
  bins: 256,   // histogram bin count (256 = one bin per 8-bit level)
  stride: 1    // vectorscope pixel subsample step (1 = every pixel)
});

// Rec.601 luma coefficients - identical to color.js's bw-classic look.
const LUMA_R = 0.299;
const LUMA_G = 0.587;
const LUMA_B = 0.114;

// BT.601 full-range Cb/Cr scale factors: 2*(1 - k) normalizes the color
// differences so a fully saturated primary reaches the edge of [0, 1].
const CB_SCALE = 2 * (1 - LUMA_B); // 1.772
const CR_SCALE = 2 * (1 - LUMA_R); // 1.402

// The vectorscope color space id (returned so the GUI can label/branch).
export const VECTORSPACE_YCBCR = 'ycbcr';

// ---------- helpers ----------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Clamp a raw channel value to [0, 255]; junk (non-finite) -> 0. No rounding -
// callers that bin round explicitly so luma math keeps full precision.
function clamp255(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : (n > 255 ? 255 : n);
}

// Structural validation of one frame. Returns { width, height, data } when the
// frame is usable (positive integer dims, array-like data with enough bytes),
// else null. Never throws; never mutates.
function usableFrame(pixels) {
  if (!isObj(pixels)) return null;
  const w = Math.floor(Number(pixels.width));
  const h = Math.floor(Number(pixels.height));
  if (!(w > 0) || !(h > 0)) return null;
  const data = pixels.data;
  if (!data || typeof data.length !== 'number' || data.length < w * h * 3) return null;
  return { width: w, height: h, data };
}

// Coerce an option to a positive integer, falling back (with a warning) on
// junk. undefined/null silently keep the fallback; a present-but-invalid value
// warns (present-but-broken is repaired WITH a message, color.js precedent).
function positiveInt(v, fallback, warn, label) {
  if (v === undefined || v === null) return fallback;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) {
    warn(`${label} ${JSON.stringify(String(v).slice(0, 20))} is not a positive integer; using ${fallback}.`);
    return fallback;
  }
  return n;
}

// ---------- public math helpers (exported so tests/UI derive the same numbers) ----------

// Rec.601 luma of one pixel from raw 0..255 channels -> float in [0, 255].
// Junk channels coerce to 0. A gray pixel (v, v, v) reads v (the coefficients
// sum to 1; the result is exact up to double-precision epsilon ~1e-13, since
// 0.299/0.587/0.114 are not binary-exact) - the property waveform fixtures
// rely on with a 1e-9 tolerance, per the house float-math convention.
export function rec601Luma(r, g, b) {
  return LUMA_R * clamp255(r) + LUMA_G * clamp255(g) + LUMA_B * clamp255(b);
}

// BT.601 full-range YCbCr of one pixel from raw 0..255 channels.
//   y  in [0, 1]   (Rec.601 luma, normalized)
//   cb in [0, 1],  cr in [0, 1], both 0.5 = neutral
// Gray (r == g == b) lands EXACTLY on (0.5, 0.5): the color-difference terms
// cancel because (-0.168736 - 0.331264 + 0.5) = 0 and (0.5 - 0.418688 -
// 0.081312) = 0. Pure red reads ~ (0.4048, 0.8566), pure green ~ (0.3131,
// 0.2014), pure blue ~ (0.7822, 0.4420) - the classic vectorscope layout.
// Pure + deterministic; junk channels coerce to 0.
export function rgbToCbCr(r, g, b) {
  const rn = clamp255(r) / 255;
  const gn = clamp255(g) / 255;
  const bn = clamp255(b) / 255;
  const y = LUMA_R * rn + LUMA_G * gn + LUMA_B * bn;
  const cb = 0.5 + (-0.168736 * rn - 0.331264 * gn + 0.5 * bn) / CB_SCALE;
  const cr = 0.5 + (0.5 * rn - 0.418688 * gn - 0.081312 * bn) / CR_SCALE;
  return { y, cb, cr };
}

// ---------- 1. histogram ----------

// histogramFromFrame(pixels, opts) -> { binCount, total, red, green, blue, luma }
//
// Per-channel 8-bit distribution of ONE frame. Each of red/green/blue/luma is
// an array of length binCount holding raw pixel COUNTS per bin (the GUI
// normalizes for drawing). Default binCount 256 = one bin per level; a smaller
// opts.bins folds the [0, 256) range into that many equal-width buckets
// (bucket = floor(level * bins / 256), so bins = 2 splits at 128, etc.).
// luma uses Rec.601 (see header). total = width*height pixels analyzed.
//
// Unusable frame -> zero-filled arrays + total 0 (documented fallback, never
// null). Junk channel values coerce to 0 with one warn. Out-of-range values
// clamp to the nearest edge bin. Pure + deterministic; input never mutated.
export function histogramFromFrame(pixels, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const warn = typeof o.warn === 'function' ? o.warn : () => {};
  const bins = positiveInt(o.bins, SCOPES_DEFAULTS.bins, warn, 'bins');
  const red = new Array(bins).fill(0);
  const green = new Array(bins).fill(0);
  const blue = new Array(bins).fill(0);
  const luma = new Array(bins).fill(0);
  const frame = usableFrame(pixels);
  if (!frame) {
    // documented fallback: no usable pixels -> honest empty histogram
    return { binCount: bins, total: 0, red, green, blue, luma };
  }
  const { width, height, data } = frame;
  let sawJunk = false;
  // read one channel: flag + coerce junk, clamp to [0, 255] (no rounding)
  const chan = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) { sawJunk = true; return 0; }
    return n < 0 ? 0 : (n > 255 ? 255 : n);
  };
  // fold a 0..255 level into a bin and count it
  const addBin = (arr, level) => {
    const bin = Math.min(bins - 1, Math.floor(Math.round(level) * bins / 256));
    arr[bin]++;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const r = chan(data[i]);
      const g = chan(data[i + 1]);
      const b = chan(data[i + 2]);
      addBin(red, r);
      addBin(green, g);
      addBin(blue, b);
      addBin(luma, LUMA_R * r + LUMA_G * g + LUMA_B * b);
    }
  }
  if (sawJunk) warn('non-finite pixel values coerced to 0');
  return { binCount: bins, total: width * height, red, green, blue, luma };
}

// ---------- 2. waveform ----------

// waveformFromFrames(frames, opts) -> { width, min, max, mean }
//
// A waveform monitor: luma vs HORIZONTAL POSITION across several frames. For
// every x column in [0, width), the min / max / MEAN luma over all rows of all
// usable frames. min/max/mean are parallel arrays of length width (floats in
// [0, 255]; Rec.601 luma is kept unrounded so means stay exact). width comes
// from the FIRST usable frame; a narrower later frame simply contributes fewer
// samples to the columns past its own width (the first frame always reaches
// every column, so no column is ever empty).
//
// Unusable/empty frames -> { width: 0, min: [], max: [], mean: [] } (documented
// fallback, never null). Junk channel values coerce to 0 via rec601Luma. Pure +
// deterministic; frames are iterated in the GIVEN order; inputs never mutated.
export function waveformFromFrames(frames, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const warn = typeof o.warn === 'function' ? o.warn : () => {};
  const list = Array.isArray(frames) ? frames : [];
  const usable = [];
  let skipped = 0;
  for (const f of list) {
    const u = usableFrame(f);
    if (u) usable.push(u);
    else skipped++;
  }
  if (skipped > 0) warn(`${skipped} of ${list.length} frame(s) unusable and skipped`);
  if (!usable.length) {
    // documented fallback: no horizontal resolution to build columns from
    return { width: 0, min: [], max: [], mean: [] };
  }
  const width = usable[0].width;
  const min = new Array(width).fill(0);
  const max = new Array(width).fill(0);
  const mean = new Array(width).fill(0);
  for (let x = 0; x < width; x++) {
    let lo = Infinity;
    let hi = -Infinity;
    let sum = 0;
    let n = 0;
    for (const f of usable) {
      if (x >= f.width) continue; // narrower frame: nothing to contribute here
      for (let y = 0; y < f.height; y++) {
        const i = (y * f.width + x) * 3;
        const l = rec601Luma(f.data[i], f.data[i + 1], f.data[i + 2]);
        if (l < lo) lo = l;
        if (l > hi) hi = l;
        sum += l;
        n++;
      }
    }
    // n >= 1 is guaranteed: usable[0].width === width > x, so frame 0 samples.
    min[x] = lo;
    max[x] = hi;
    mean[x] = n > 0 ? sum / n : 0;
  }
  return { width, min, max, mean };
}

// ---------- 3. vectorscope ----------

// vectorscopeFromFrame(pixels, opts) -> { space, points, count }
//
// Chroma scatter of ONE frame in BT.601 full-range Cb/Cr (see header). Each
// sampled pixel becomes { x: cb, y: cr } in [0, 1]; gray sits at the centre
// (0.5, 0.5), saturation is the radius, hue the angle. space is the constant
// 'ycbcr' so the GUI can label/branch on it.
//
// Output is O(pixels), so opts.stride (default 1 = every pixel) subsamples
// deterministically: pixel index p is processed when p % stride === 0 (a fixed
// -step walk from the first pixel). count = points.length. Unusable frame ->
// { space: 'ycbcr', points: [], count: 0 } (documented fallback, never null).
// Junk channel values coerce to 0 with one warn. Pure + deterministic; input
// never mutated.
export function vectorscopeFromFrame(pixels, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const warn = typeof o.warn === 'function' ? o.warn : () => {};
  const stride = positiveInt(o.stride, SCOPES_DEFAULTS.stride, warn, 'stride');
  const points = [];
  const frame = usableFrame(pixels);
  if (!frame) {
    // documented fallback: no usable pixels -> empty scatter
    return { space: VECTORSPACE_YCBCR, points, count: 0 };
  }
  const { width, height, data } = frame;
  const pixelCount = width * height;
  let sawJunk = false;
  const chan = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) { sawJunk = true; return 0; }
    return n < 0 ? 0 : (n > 255 ? 255 : n);
  };
  for (let p = 0; p < pixelCount; p += stride) {
    const i = p * 3;
    const r = chan(data[i]);
    const g = chan(data[i + 1]);
    const b = chan(data[i + 2]);
    const { cb, cr } = rgbToCbCr(r, g, b);
    points.push({ x: cb, y: cr });
  }
  if (sawJunk) warn('non-finite pixel values coerced to 0');
  return { space: VECTORSPACE_YCBCR, points, count: points.length };
}