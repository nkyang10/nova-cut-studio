// tests/colormatch.test.mjs - Sprint 71A shot/color matching engine contract
// (task-118). Hermetic: everything runs in-process against the pure ESM
// modules; the only external dependency is the bundled FFmpeg for the filter
// smoke tests (skipped when node_modules is absent), which proves the
// eq/colorbalance fragments render in the REAL filter and move frame stats in
// the documented direction - including a full sample->match->render->re-measure
// closed loop (the rawvideo output is re-measured with frameStats itself).
// UNREGISTERED: run via `node --test tests/colormatch.test.mjs`; the lead
// registers it after the wave.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, core, FFMPEG } from './helpers.mjs';

const M = await core('colormatch');
const C = await core('color');

// ---------------------------------------------------------------------------
// 1. frameStats - documented pixels shape, known hand-computed stats
// ---------------------------------------------------------------------------

// A 2x2 RGB frame with clean arithmetic: channel values run 10..120 in steps
// of 10, so every channel's mean is 55/65/75 and the population stddev of
// each is sqrt(1125) = 33.5410... (deviations -45,-15,15,45). Rec.601 luma
// per pixel: 18.15 / 48.15 / 78.15 / 108.15 -> yMean 63.15, same stddev.
// Chroma spread (max-min per pixel) is 20 everywhere.
const RAMP2x2 = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120];
const STD_KNOWN = 33.541; // r4(sqrt(1125))

test('frameStats: {width,height,data} RGB - hand-computed means/stddevs', () => {
  const s = M.frameStats({ width: 2, height: 2, data: RAMP2x2 });
  assert.deepEqual(s, {
    width: 2, height: 2, pixels: 4,
    rMean: 55, gMean: 65, bMean: 75,
    rStd: STD_KNOWN, gStd: STD_KNOWN, bStd: STD_KNOWN,
    yMean: 63.15, yStd: STD_KNOWN,
    chromaSpread: 20
  });
});

test('frameStats: RGBA stride is inferred and ignored for measurement', () => {
  const rgba = [];
  for (let i = 0; i < RAMP2x2.length; i += 3) {
    rgba.push(RAMP2x2[i], RAMP2x2[i + 1], RAMP2x2[i + 2], 255);
  }
  const s = M.frameStats({ width: 2, height: 2, data: rgba });
  assert.equal(s.rMean, 55);
  assert.equal(s.yMean, 63.15);
  assert.equal(s.chromaSpread, 20);
  assert.equal(s.pixels, 4);
});

test('frameStats: bare flat RGB array measures as width=floor(n/3), height 1', () => {
  const s = M.frameStats([10, 20, 30, 40, 50, 60]);
  assert.equal(s.width, 2);
  assert.equal(s.height, 1);
  assert.equal(s.pixels, 2);
  assert.equal(s.rMean, 25);
  assert.equal(s.gMean, 35);
  assert.equal(s.bMean, 45);
  assert.equal(s.rStd, 15, 'stddev of 10/40 around mean 25');
  assert.equal(s.yMean, 33.15, '(18.15 + 48.15) / 2');
  assert.equal(s.chromaSpread, 20);
});

test('frameStats: Uint8ClampedArray data works like a plain array', () => {
  const s = M.frameStats({ width: 2, height: 2, data: new Uint8ClampedArray(RAMP2x2) });
  assert.equal(s.rMean, 55);
  assert.equal(s.yMean, 63.15);
});

test('frameStats: short data measures the complete pixels with a warning', () => {
  const warns = [];
  const s = M.frameStats({ width: 2, height: 2, data: [10, 20, 30, 40, 50, 60, 70] }, m => warns.push(m));
  assert.ok(warns.length >= 1, 'short data must warn');
  assert.equal(s.pixels, 2, 'floor(7/3) complete RGB pixels');
  assert.equal(s.rMean, 25);
});

test('frameStats: out-of-range clamps and non-finite counts as 0 (warn once each)', () => {
  const warns = [];
  const s = M.frameStats({ width: 1, height: 3, data: [300, -5, 128, NaN, 20, 30, 10, 10, 10] }, m => warns.push(m));
  assert.ok(Math.abs(s.rMean - (255 + 0 + 10) / 3) < 0.001, '300 clamps to 255, NaN counts as 0');
  assert.ok(Math.abs(s.gMean - (0 + 20 + 10) / 3) < 0.001);
  assert.ok(Math.abs(s.bMean - (128 + 30 + 10) / 3) < 0.001);
  assert.ok(warns.some(w => /clamped/i.test(w)), 'range warning');
  assert.ok(warns.some(w => /non-finite/i.test(w)), 'bad-value warning');
  assert.equal(warns.filter(w => /clamped/i.test(w)).length, 1, 'warn once, not per pixel');
});

test('frameStats: junk inputs return null with a warning, never throw', () => {
  for (const junk of [undefined, null, 'x', 42, true, {}, [], { width: 2, height: 2 },
    { width: 2, height: 2, data: 'x' }, { width: 0, height: 2, data: RAMP2x2 },
    { width: 2, height: -1, data: RAMP2x2 }, { width: 1.5, height: 2, data: RAMP2x2 }]) {
    const warns = [];
    const s = M.frameStats(junk, m => warns.push(m));
    assert.equal(s, null, `junk ${JSON.stringify(junk)} must return null`);
    assert.ok(warns.length >= 1, `junk ${JSON.stringify(junk)} must warn`);
  }
  assert.equal(M.frameStats(undefined), null, 'warn argument is optional');
});

test('frameStats: frozen-input purity + determinism', () => {
  const pixels = Object.freeze({ width: 2, height: 2, data: Object.freeze(RAMP2x2.slice()) });
  const a = M.frameStats(pixels);
  const b = M.frameStats(pixels);
  assert.deepEqual(a, b, 'same input, same stats');
  assert.deepEqual(pixels.data, RAMP2x2, 'input data never mutated');
  // the two runs are fresh objects
  assert.notEqual(a, b);
});

// ---------------------------------------------------------------------------
// 2. matchCorrection - known corrections, clamps, junk, determinism
// ---------------------------------------------------------------------------

// Known stats pair with hand-computable knobs (MATCH defaults:
// exposureSpan 64, contrastGain 0.5, contrastFloor 4, satGain 0.5, satFloor 4,
// tempGain 2.5, balanceFloor 1):
//   exposure    = (100 - 40) / 64            = 0.9375 -> r3 0.938
//   contrast    = (60 / 20 - 1) * 0.5        = 1      -> clamped 1
//   saturation  = (40 / 10 - 1) * 0.5        = 1.5    -> clamped 1
//   temperature = ((90-70)/160 - (40-44)/84) * 2.5
//               = (0.125 + 0.047619...) * 2.5 = 0.4315... -> r3 0.432
const SRC_STATS = { yMean: 40, yStd: 20, rMean: 40, gMean: 40, bMean: 44, chromaSpread: 10 };
const REF_STATS = { yMean: 100, yStd: 60, rMean: 90, gMean: 80, bMean: 70, chromaSpread: 40 };

test('matchCorrection: known source/ref stats -> known correction', () => {
  assert.deepEqual(M.matchCorrection(SRC_STATS, REF_STATS), {
    exposure: 0.938, contrast: 1, saturation: 1, temperature: 0.432
  });
});

test('matchCorrection: identical stats are neutral (all zero, no -0)', () => {
  const r = M.matchCorrection(REF_STATS, REF_STATS);
  assert.deepEqual(r, { exposure: 0, contrast: 0, saturation: 0, temperature: 0 });
  assert.ok(!Object.is(r.exposure, -0));
});

test('matchCorrection: knobs clamp to the color.js range -1..1', () => {
  const dark = { yMean: 0, yStd: 5, rMean: 10, gMean: 10, bMean: 10, chromaSpread: 5 };
  const bright = { yMean: 255, yStd: 200, rMean: 200, gMean: 200, bMean: 200, chromaSpread: 200 };
  const up = M.matchCorrection(dark, bright);
  assert.equal(up.exposure, 1, '255-level delta over a 64 span saturates');
  assert.ok(up.saturation === 1 && up.contrast === 1 && up.temperature >= -1 && up.temperature <= 1);
  const down = M.matchCorrection(bright, dark);
  assert.equal(down.exposure, -1);
  for (const v of Object.values(down)) assert.ok(v >= -1 && v <= 1);
});

test('matchCorrection: direction sanity (darker -> lift, cooler -> warm, flat -> contrast)', () => {
  const src = { yMean: 50, yStd: 15, rMean: 46, gMean: 50, bMean: 60, chromaSpread: 12 };
  const ref = { yMean: 90, yStd: 45, rMean: 80, gMean: 70, bMean: 50, chromaSpread: 36 };
  const r = M.matchCorrection(src, ref);
  assert.ok(r.exposure > 0, 'reference brighter -> positive exposure');
  assert.ok(r.contrast > 0, 'reference higher luma std -> positive contrast');
  assert.ok(r.saturation > 0, 'reference wider chroma -> positive saturation');
  assert.ok(r.temperature > 0, 'reference warmer (R>B) than source (B>R) -> positive temperature');
});

test('matchCorrection: flat/flat is neutral, not a -0.5 pull-down', () => {
  const flat = { yMean: 120, yStd: 0, rMean: 120, gMean: 120, bMean: 120, chromaSpread: 0 };
  const r = M.matchCorrection(flat, flat);
  assert.equal(r.contrast, 0, 'both stds below the floor -> neutral');
  assert.equal(r.saturation, 0, 'both spreads below the floor -> neutral');
  // one-sided: a flat source vs a contrasty reference still boosts
  const punchy = { ...flat, yStd: 60, chromaSpread: 40 };
  const r2 = M.matchCorrection(flat, punchy);
  assert.equal(r2.contrast, 1, 'ratio 60/4 floors -> saturates +1');
  assert.equal(r2.saturation, 1);
});

test('matchCorrection: junk stats degrade their term to zero and warn', () => {
  const warns = [];
  const w = m => warns.push(m);
  assert.deepEqual(M.matchCorrection(null, null, {}, w), { exposure: 0, contrast: 0, saturation: 0, temperature: 0 });
  assert.ok(warns.length >= 2, 'both junk sides warn');
  warns.length = 0;
  // field-level junk: the affected term drops to 0, the rest still compute
  const half = { yMean: 40, yStd: 'abc', rMean: 40, bMean: 44 };
  const r = M.matchCorrection(half, REF_STATS, {}, w);
  assert.equal(r.exposure, 0.938, 'yMean pair still valid');
  assert.equal(r.contrast, 0, 'junk yStd degrades the contrast term');
  assert.equal(r.saturation, 0, 'missing chromaSpread degrades the saturation term');
  assert.equal(r.temperature, 0.432, 'R/B pair still valid');
  assert.deepEqual(M.matchCorrection('stats', 42, {}, w), { exposure: 0, contrast: 0, saturation: 0, temperature: 0 });
});

test('matchCorrection: opts override constants; invalid overrides warn and keep defaults', () => {
  // exposureSpan 128 halves the exposure knob: 60/128 = 0.46875 -> r3 0.469
  assert.equal(M.matchCorrection(SRC_STATS, REF_STATS, { exposureSpan: 128 }).exposure, 0.469);
  const warns = [];
  const r = M.matchCorrection(SRC_STATS, REF_STATS, { exposureSpan: 'abc', tempGain: -2 }, m => warns.push(m));
  assert.equal(r.exposure, 0.938, 'invalid override keeps the default');
  assert.ok(warns.length >= 2, 'each invalid override warns');
});

test('matchCorrection: frozen-input purity + determinism', () => {
  const src = Object.freeze({ ...SRC_STATS });
  const ref = Object.freeze({ ...REF_STATS });
  const a = M.matchCorrection(src, ref);
  const b = M.matchCorrection(src, ref);
  assert.deepEqual(a, b);
  assert.deepEqual(src, SRC_STATS, 'stats never mutated');
  assert.notEqual(a, b);
});

// ---------------------------------------------------------------------------
// 3. matchCorrectionEq - filter shapes (color.js byte-identity) + literals
// ---------------------------------------------------------------------------

test('matchCorrectionEq: eq fragment is byte-identical to color.js buildColorFilters', () => {
  // stats engineered to produce knobs {0.4, -0.2, 0.3, 0}:
  //   exposure: (125.6 - 100)/64 = 0.4
  //   contrast: (30/50 - 1) * 0.5 = -0.2
  //   saturation: (40/25 - 1) * 0.5 = 0.3
  //   temperature: equal R/B balance -> 0
  const src = { yMean: 100, yStd: 50, rMean: 100, gMean: 90, bMean: 80, chromaSpread: 25 };
  const ref = { yMean: 125.6, yStd: 30, rMean: 100, gMean: 90, bMean: 80, chromaSpread: 40 };
  const r = M.matchCorrectionEq(src, ref);
  assert.deepEqual(r.correction, { exposure: 0.4, contrast: -0.2, saturation: 0.3, temperature: 0 });
  const knobs = { on: true, exposure: 0.4, contrast: -0.2, saturation: 0.3, temperature: 0, lut: 'none' };
  const colorJsEq = C.buildColorFilters(knobs).filters[0];
  assert.equal(colorJsEq, 'eq=brightness=0.2000:contrast=0.8000:saturation=1.3000');
  assert.equal(r.filters[0], colorJsEq, 'the eq fragment must be byte-identical');
  assert.equal(r.colorbalance, null, 'neutral temperature emits no colorbalance');
  assert.equal(r.filterString, r.filters.join(','));
});

test('matchCorrectionEq: temperature rides colorbalance (rm/rh add red, bm/bh subtract)', () => {
  // same knobs as above plus temperature: balance (90-110)/200 = -0.1 vs
  // (110-90)/200 = +0.1 -> delta 0.2 * tempGain 2.5 = 0.5 -> r3 0.5
  const src = { yMean: 100, yStd: 50, rMean: 90, gMean: 90, bMean: 110, chromaSpread: 25 };
  const ref = { yMean: 125.6, yStd: 30, rMean: 110, gMean: 90, bMean: 90, chromaSpread: 40 };
  const r = M.matchCorrectionEq(src, ref);
  assert.equal(r.correction.temperature, 0.5);
  assert.equal(r.filters[1], 'colorbalance=rm=0.1500:rh=0.1500:bm=-0.1500:bh=-0.1500',
    'cbGain 0.3 * knob 0.5 = 0.15');
  assert.deepEqual(r.colorbalance, { rm: 0.15, rh: 0.15, bm: -0.15, bh: -0.15 });
});

test('matchCorrectionEq: neutral correction -> empty filters (byte identity)', () => {
  const r = M.matchCorrectionEq(REF_STATS, REF_STATS);
  assert.deepEqual(r.filters, []);
  assert.equal(r.filterString, '');
  assert.equal(r.colorbalance, null);
  assert.deepEqual(r.eq, { brightness: 0, contrast: 1, saturation: 1 });
  for (const junk of [undefined, null, 'x', 42]) {
    const rj = M.matchCorrectionEq(junk, junk);
    assert.deepEqual(rj.filters, []);
    assert.deepEqual(rj.correction, { exposure: 0, contrast: 0, saturation: 0, temperature: 0 });
  }
});

test('matchCorrectionEq: every fragment is a validated literal (no injection surface)', () => {
  // extreme stats in every direction: warm source vs cool reference (so the
  // temperature knob saturates NEGATIVE), dark/bright luma, zero/wide spread
  const src = { yMean: 5, yStd: 1, rMean: 250, gMean: 120, bMean: 30, chromaSpread: 0 };
  const ref = { yMean: 255, yStd: 255, rMean: 30, gMean: 2, bMean: 250, chromaSpread: 255 };
  const r = M.matchCorrectionEq(src, ref);
  assert.equal(r.filters.length, 2);
  for (const f of r.filters) {
    assert.ok(!/NaN|undefined|Infinity/.test(f), `no junk literals: ${f}`);
  }
  assert.match(r.filters[0], /^eq=brightness=-?\d+\.\d{4}(:contrast=-?\d+\.\d{4})?(:saturation=-?\d+\.\d{4})?$/);
  assert.match(r.filters[1], /^colorbalance=rm=-?\d+\.\d{4}:rh=-?\d+\.\d{4}:bm=-?\d+\.\d{4}:bh=-?\d+\.\d{4}$/);
  // extreme knobs saturate, never overflow the literals
  assert.equal(r.correction.exposure, 1);
  assert.equal(r.correction.temperature, -1);
});

test('matchCorrectionEq: junk stats warn and stay neutral; frozen purity', () => {
  const warns = [];
  const r = M.matchCorrectionEq(null, 'junk', {}, m => warns.push(m));
  assert.deepEqual(r.filters, []);
  assert.ok(warns.length >= 2);
  const src = Object.freeze({ ...SRC_STATS });
  const ref = Object.freeze({ ...REF_STATS });
  assert.deepEqual(M.matchCorrectionEq(src, ref), M.matchCorrectionEq(src, ref));
  assert.deepEqual(src, SRC_STATS);
});

// ---------------------------------------------------------------------------
// 4. compose with the color.js model
// ---------------------------------------------------------------------------

test('correctionToColorPatch: knob patch, on:true, NO lut key (legacy-absent)', () => {
  const patch = M.correctionToColorPatch({ exposure: 0.5, contrast: 0.2, saturation: -0.3, temperature: 0.1 });
  assert.deepEqual(patch, { on: true, exposure: 0.5, contrast: 0.2, saturation: -0.3, temperature: 0.1 });
  assert.equal('lut' in patch, false, 'the patch must not introduce a lut key');
});

test('correctionToColorPatch: junk correction -> neutral on:true patch + warn; knobs clamp', () => {
  const warns = [];
  const p = M.correctionToColorPatch('junk', m => warns.push(m));
  assert.deepEqual(p, { on: true, exposure: 0, contrast: 0, saturation: 0, temperature: 0 });
  assert.ok(warns.length >= 1);
  const c = M.correctionToColorPatch({ exposure: 9, contrast: -9, saturation: NaN, temperature: 'abc' });
  assert.equal(c.exposure, 1);
  assert.equal(c.contrast, -1);
  assert.equal(c.saturation, 0, 'non-finite knob falls back to neutral');
  assert.equal(c.temperature, 0);
});

test('matchClipColor: overlays knobs on the normalized current color, keeps lut, forces on', () => {
  const current = { on: false, exposure: 0.9, contrast: 0.9, saturation: 0.9, temperature: 0.9, lut: 'teal-orange' };
  const before = JSON.stringify(current);
  const out = M.matchClipColor(current, { exposure: 0.4, contrast: -0.2, saturation: 0.3, temperature: 0.5 });
  assert.equal(out.on, true);
  assert.deepEqual(
    { exposure: out.exposure, contrast: out.contrast, saturation: out.saturation, temperature: out.temperature },
    { exposure: 0.4, contrast: -0.2, saturation: 0.3, temperature: 0.5 }
  );
  assert.equal(out.lut, 'teal-orange', 'the existing lut survives a match');
  assert.equal(JSON.stringify(current), before, 'input never mutated');
  assert.notEqual(out, current);
});

test('matchClipColor: junk current color degrades to defaults + correction, warnings pass through', () => {
  const warns = [];
  const out = M.matchClipColor('junk', { exposure: 0.5 }, m => warns.push(m));
  assert.equal(out.on, true);
  assert.equal(out.exposure, 0.5);
  assert.equal(out.lut, 'none');
  assert.ok(warns.length >= 1, 'color.js normalization warnings surface');
  // absent current color keeps the legacy-absent shape (no color key content)
  const out2 = M.matchClipColor(undefined, { exposure: 0.2 });
  assert.deepEqual(out2, { ...C.COLOR_DEFAULTS, on: true, exposure: 0.2 });
});

test('compose end-to-end: match result feeds buildColorFilters (eq + colortemperature)', () => {
  const src = { yMean: 40, yStd: 20, rMean: 40, gMean: 40, bMean: 44, chromaSpread: 10 };
  const ref = { yMean: 100, yStd: 60, rMean: 90, gMean: 80, bMean: 70, chromaSpread: 40 };
  const state = M.matchClipColor(undefined, M.matchCorrection(src, ref));
  const { filters, warnings } = C.buildColorFilters(state);
  assert.deepEqual(warnings, []);
  assert.ok(filters.length >= 2, 'eq + colortemperature expected for a non-neutral match');
  assert.match(filters[0], /^eq=brightness=0\.4690/);
  assert.match(filters[1], /^colortemperature=temperature=\d+$/);
  // the knob temperature 0.432 -> Kelvin = 6500 - 0.432*3500 = 4988
  assert.equal(filters[1], 'colortemperature=temperature=4988');
});

test('compose purity: frozen correction is never mutated', () => {
  const correction = Object.freeze({ exposure: 0.5, contrast: -0.25, saturation: 0.1, temperature: -0.4 });
  const patch = M.correctionToColorPatch(correction);
  assert.deepEqual(correction, { exposure: 0.5, contrast: -0.25, saturation: 0.1, temperature: -0.4 });
  assert.notEqual(patch, correction);
  assert.deepEqual(patch.exposure, 0.5);
});

// ---------------------------------------------------------------------------
// 5. real-ffmpeg smoke (bundled 6.1.1): the emitted fragments render through
// the REAL filters and move frame stats the documented way, including the
// sample->match->render->re-measure closed loop. Raw frames are re-measured
// with frameStats itself (dogfooding the pixels-shape contract).
// ---------------------------------------------------------------------------

const TMP = nodePath.join(ROOT, 'tests', '.tmp', 'colormatch');
fs.mkdirSync(TMP, { recursive: true });
let frameSeq = 0;

// Renders a lavfi source through a filter to rawvideo rgb24 and measures it
// with frameStats. Returns { stats, correction? } - the raw file is deleted
// after measurement.
function renderStats(srcSpec, filter) {
  const out = nodePath.join(TMP, `frame-${++frameSeq}.raw`);
  const args = ['-hide_banner', '-f', 'lavfi', '-i', srcSpec];
  if (filter) args.push('-vf', filter);
  args.push('-f', 'rawvideo', '-pix_fmt', 'rgb24', out, '-y');
  const r = spawnSync(FFMPEG, args, { encoding: 'utf8' });
  try {
    assert.equal(r.status, 0, `render failed: ${(r.stderr || '').slice(-800)}`);
    const buf = fs.readFileSync(out);
    assert.ok(buf.length >= 64 * 64 * 3, 'raw frame must hold 64x64 RGB');
    const stats = M.frameStats({ width: 64, height: 64, data: new Uint8Array(buf) });
    assert.ok(stats, 'frameStats must measure a rendered frame');
    return stats;
  } finally {
    fs.rmSync(out, { force: true });
  }
}

const ffmpegSmoke = { skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false };
const GRAY = 'color=0x808080:s=64x64:d=0.1:r=10';
const BARS = 'testsrc2=size=64x64:rate=10:duration=0.1';

test('real ffmpeg: eq brightness is an additive luma offset (color.js mapping)', ffmpegSmoke, () => {
  const base = renderStats(GRAY, null);
  const up = renderStats(GRAY, 'eq=brightness=0.2500');
  const down = renderStats(GRAY, 'eq=brightness=-0.2500');
  assert.ok(Math.abs(base.yMean - 128) < 3, `gray baseline ~128, got ${base.yMean}`);
  assert.ok(up.yMean > base.yMean + 20, `brightness +0.25 must lift luma, got ${base.yMean} -> ${up.yMean}`);
  assert.ok(down.yMean < base.yMean - 20, `brightness -0.25 must drop luma, got ${base.yMean} -> ${down.yMean}`);
});

test('real ffmpeg: eq contrast/saturation move luma-std / chroma-spread as documented', ffmpegSmoke, () => {
  const base = renderStats(BARS, null);
  const punchy = renderStats(BARS, 'eq=contrast=1.5000');
  const flat = renderStats(BARS, 'eq=contrast=0.5000');
  assert.ok(punchy.yStd > base.yStd, `contrast 1.5 must widen luma std: ${base.yStd} -> ${punchy.yStd}`);
  assert.ok(flat.yStd < base.yStd, `contrast 0.5 must narrow luma std: ${base.yStd} -> ${flat.yStd}`);
  const satUp = renderStats(BARS, 'eq=saturation=1.5000');
  const satDown = renderStats(BARS, 'eq=saturation=0.5000');
  assert.ok(satUp.chromaSpread > base.chromaSpread, `saturation 1.5 must widen chroma: ${base.chromaSpread} -> ${satUp.chromaSpread}`);
  assert.ok(satDown.chromaSpread < base.chromaSpread, `saturation 0.5 must narrow chroma: ${base.chromaSpread} -> ${satDown.chromaSpread}`);
});

test('real ffmpeg: colorbalance mask quirk - mid gray rides the HIGHLIGHT mask', ffmpegSmoke, () => {
  // l = max+min ~ 1.0 for mid gray: the midtone mask is ZERO there (verified
  // against vf_colorbalance.c) - rm/bm alone is a no-op, rh/bh does the work.
  const gray = renderStats(GRAY, null);
  const midOnly = renderStats(GRAY, 'colorbalance=rm=0.5000:bm=-0.5000');
  assert.ok(Math.abs(midOnly.rMean - gray.rMean) < 2 && Math.abs(midOnly.bMean - gray.bMean) < 2,
    'rm/bm must be a no-op on mid gray (documented mask quirk)');
  const hi = renderStats(GRAY, 'colorbalance=rh=0.5000:bh=-0.5000');
  assert.ok(hi.rMean > hi.gMean && hi.gMean > hi.bMean, `rh/bh +0.5 must warm mid gray: R${hi.rMean} G${hi.gMean} B${hi.bMean}`);
  const cool = renderStats(GRAY, 'colorbalance=rh=-0.5000:bh=0.5000');
  assert.ok(cool.bMean > cool.gMean && cool.gMean > cool.rMean, 'the mirror must cool mid gray');
});

test('real ffmpeg: colorbalance rm/bm warms dark pixels (midtone mask territory)', ffmpegSmoke, () => {
  const dark = 'color=0x402020:s=64x64:d=0.1:r=10'; // l = 63/255 + 30/255 ~ 0.37
  const base = renderStats(dark, null);
  const warm = renderStats(dark, 'colorbalance=rm=0.5000:bm=-0.5000');
  assert.ok(warm.rMean > base.rMean + 10, `rm must lift dark reds: ${base.rMean} -> ${warm.rMean}`);
  assert.ok(warm.bMean < base.bMean, `bm must drop dark blues: ${base.bMean} -> ${warm.bMean}`);
});

test('real ffmpeg closed loop: sample -> match -> render -> re-measure moves toward the reference', ffmpegSmoke, () => {
  // A cool, dark source shot; a warm reference shot. The match must lift the
  // luma mean and flip the R/B balance toward the reference.
  const src = renderStats('color=0x303050:s=64x64:d=0.1:r=10', null);
  const ref = renderStats('color=0x604040:s=64x64:d=0.1:r=10', null);
  assert.ok(src.rMean < src.bMean, 'source must read cool (B > R)');
  assert.ok(ref.rMean > ref.bMean, 'reference must read warm (R > B)');

  const eq = M.matchCorrectionEq(src, ref);
  assert.ok(eq.correction.exposure > 0, 'darker source -> positive exposure knob');
  assert.ok(eq.correction.temperature > 0, 'cooler source -> positive (warm) temperature knob');
  assert.ok(eq.filters.length >= 2, 'eq + colorbalance fragments expected');

  const fixed = renderStats('color=0x303050:s=64x64:d=0.1:r=10', eq.filterString);
  assert.ok(fixed.yMean > src.yMean + 5,
    `luma mean must rise toward the reference: ${src.yMean} -> ${fixed.yMean} (ref ${ref.yMean})`);
  const gapBefore = src.rMean - src.bMean, gapAfter = fixed.rMean - fixed.bMean;
  assert.ok(gapAfter > gapBefore + 5,
    `R/B balance must warm toward the reference: gap ${gapBefore} -> ${gapAfter} (ref gap ${ref.rMean - ref.bMean})`);
});