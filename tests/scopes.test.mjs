// tests/scopes.test.mjs - Sprint 69A (task-116): the Color Scopes engine
// (renderer/js/scopes.js). NEW, UNREGISTERED file - run directly with
// `node --test tests/scopes.test.mjs` (the lead registers it after the wave).
// Hermetic: synthetic pixel arrays only, no ffmpeg, no DOM, no files touched.
// Known input -> known distribution, plus determinism / frozen-input purity /
// junk tolerance / bin-count + edge handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const S = await core('scopes');
const {
  SCOPES_DEFAULTS, VECTORSPACE_YCBCR, rec601Luma, rgbToCbCr,
  histogramFromFrame, waveformFromFrames, vectorscopeFromFrame
} = S;

// ---------- fixtures ----------

// Build an RGB-interlaced frame { width, height, data } from row-major pixels.
// pixels: array of [r, g, b] (length === width*height). Plain Array data so the
// purity tests can Object.freeze it.
const rgbFrame = (width, height, pixels) => {
  const data = new Array(width * height * 3);
  let i = 0;
  for (const [r, g, b] of pixels) { data[i++] = r; data[i++] = g; data[i++] = b; }
  return { width, height, data };
};

// The canonical 2x2 fixture: red, green, blue, white (row-major).
const FOUR_PIXELS = [
  [255, 0, 0],     // (0,0) red
  [0, 255, 0],     // (1,0) green
  [0, 0, 255],     // (0,1) blue
  [255, 255, 255]  // (1,1) white
];
const fourPixelFrame = () => rgbFrame(2, 2, FOUR_PIXELS);

// House float-math convention (motion.test.mjs precedent): Rec.601 luma is a
// float and 0.299/0.587/0.114 are not binary-exact, so gray values read v up
// to ~1e-13 dust. Float comparisons use this 1e-9 tolerance; structural ones
// (lengths, counts, bin indices) stay exact.
const close = (actual, expected, eps = 1e-9, msg) =>
  assert.ok(Math.abs(actual - expected) < eps, msg || `${actual} !~= ${expected}`);

// ---------- documented constants ----------

test('S69A SCOPES_DEFAULTS: the documented shape/cost defaults', () => {
  assert.equal(SCOPES_DEFAULTS.bins, 256);
  assert.equal(SCOPES_DEFAULTS.stride, 1);
  assert.ok(Object.isFrozen(SCOPES_DEFAULTS), 'defaults are frozen');
  assert.equal(VECTORSPACE_YCBCR, 'ycbcr');
});

// ---------- public math helpers ----------

test('S69A rec601Luma: Rec.601 luma, gray reads its level (float tolerance)', () => {
  assert.equal(rec601Luma(0, 0, 0), 0);
  close(rec601Luma(255, 255, 255), 255);
  close(rec601Luma(128, 128, 128), 128); // coefficients sum to 1
  close(rec601Luma(255, 0, 0), 76.245);
  close(rec601Luma(0, 255, 0), 149.685);
  close(rec601Luma(0, 0, 255), 29.07);
  // junk coerces to 0, never NaN
  assert.equal(rec601Luma('nope', NaN, undefined), 0);
  // out-of-range clamps
  assert.equal(rec601Luma(300, 300, 300), 255);
  assert.equal(rec601Luma(-10, -10, -10), 0);
});

test('S69A rgbToCbCr: gray is dead centre, primaries push outward', () => {
  const gray = rgbToCbCr(128, 128, 128);
  assert.ok(Math.abs(gray.cb - 0.5) < 1e-9, `gray cb ${gray.cb}`);
  assert.ok(Math.abs(gray.cr - 0.5) < 1e-9, `gray cr ${gray.cr}`);

  const red = rgbToCbCr(255, 0, 0);
  assert.ok(red.cb < 0.5 && red.cr > 0.5, 'red: low Cb, high Cr');
  assert.ok(red.cr > 0.7, 'red Cr is strongly positive');
  assert.ok(Math.abs(red.cb - 0.4048) < 1e-3 && Math.abs(red.cr - 0.8566) < 1e-3,
    `red ~ (0.4048, 0.8566), got (${red.cb}, ${red.cr})`);

  const blue = rgbToCbCr(0, 0, 255);
  assert.ok(blue.cb > 0.5 && blue.cr < 0.5, 'blue: high Cb, low Cr');
  assert.ok(blue.cb > 0.7, 'blue Cb is strongly positive');

  const green = rgbToCbCr(0, 255, 0);
  assert.ok(green.cb < 0.5 && green.cr < 0.5, 'green: low Cb, low Cr');
  assert.ok(green.cr < 0.3, 'green Cr is strongly negative');

  // every coordinate stays inside [0, 1] for any 0..255 input
  for (const c of [red, blue, green, gray]) {
    assert.ok(c.cb >= 0 && c.cb <= 1 && c.cr >= 0 && c.cr <= 1, 'Cb/Cr in [0,1]');
  }
});

// ---------- 1. histogram ----------

test('S69A histogram: known 4-pixel frame -> known per-channel distribution', () => {
  const h = histogramFromFrame(fourPixelFrame());
  assert.equal(h.binCount, 256);
  assert.equal(h.total, 4);
  for (const ch of ['red', 'green', 'blue', 'luma']) {
    assert.equal(h[ch].length, 256, `${ch} has binCount entries`);
  }
  // red channel: two pixels carry R=255 (red + white), two carry R=0
  assert.equal(h.red[255], 2);
  assert.equal(h.red[0], 2);
  // green channel: two at 255 (green + white), two at 0
  assert.equal(h.green[255], 2);
  assert.equal(h.green[0], 2);
  // blue channel: two at 255 (blue + white), two at 0
  assert.equal(h.blue[255], 2);
  assert.equal(h.blue[0], 2);
  // luma (Rec.601, rounded): red 76, green 150, blue 29, white 255 - one each
  assert.equal(h.luma[76], 1);
  assert.equal(h.luma[150], 1);
  assert.equal(h.luma[29], 1);
  assert.equal(h.luma[255], 1);
  // the counts sum to the pixel count per channel
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  assert.equal(sum(h.red), 4);
  assert.equal(sum(h.luma), 4);
});

test('S69A histogram: downsampled bins fold equal-width buckets', () => {
  const h = histogramFromFrame(fourPixelFrame(), { bins: 2 });
  assert.equal(h.binCount, 2);
  assert.equal(h.red.length, 2);
  // channels: 255 -> bucket 1, 0 -> bucket 0
  assert.deepEqual(h.red, [2, 2]);
  assert.deepEqual(h.green, [2, 2]);
  assert.deepEqual(h.blue, [2, 2]);
  // luma: 76,29 -> bucket 0 ; 150,255 -> bucket 1
  assert.deepEqual(h.luma, [2, 2]);
});

test('S69A histogram: bins = 1 collapses everything into bin 0', () => {
  const h = histogramFromFrame(fourPixelFrame(), { bins: 1 });
  assert.equal(h.binCount, 1);
  assert.deepEqual(h.red, [4]);
  assert.deepEqual(h.luma, [4]);
  assert.equal(h.total, 4);
});

test('S69A histogram: junk-tolerant fallbacks + warn (never throws)', () => {
  const msgs = [];
  const warn = (m) => msgs.push(m);
  // null / non-object / bad dims / short buffer -> zero-filled histogram
  for (const bad of [null, undefined, 42, 'nope',
    { width: 0, height: 2, data: new Array(12).fill(0) },
    { width: 2, height: -1, data: new Array(12).fill(0) },
    { width: 2, height: 2, data: new Array(6).fill(0) }]) {
    const h = histogramFromFrame(bad, { warn });
    assert.equal(h.binCount, 256);
    assert.equal(h.total, 0);
    assert.deepEqual(h.red, new Array(256).fill(0));
    assert.deepEqual(h.luma, new Array(256).fill(0));
  }
  // junk channel values coerce to 0 -> all land in bin 0, one warn fires
  const junky = rgbFrame(2, 2, [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]);
  junky.data = new Array(12).fill('nope');
  const msgs2 = [];
  const h = histogramFromFrame(junky, { warn: (m) => msgs2.push(m) });
  assert.equal(h.total, 4);
  assert.equal(h.red[0], 4);
  assert.equal(h.luma[0], 4);
  assert.equal(msgs2.length, 1, 'exactly one junk warning');
  assert.match(msgs2[0], /non-finite/);
  // invalid bins falls back to 256 WITH a warning
  const msgs3 = [];
  const h2 = histogramFromFrame(fourPixelFrame(), { bins: 'lots', warn: (m) => msgs3.push(m) });
  assert.equal(h2.binCount, 256);
  assert.equal(msgs3.length, 1);
  assert.match(msgs3[0], /bins/);
});

test('S69A histogram: frozen input is pure (no mutation, no throw)', () => {
  const frame = fourPixelFrame();
  Object.freeze(frame.data);
  Object.freeze(frame);
  const before = frame.data.slice();
  const h = histogramFromFrame(frame); // must not throw on frozen input
  assert.deepEqual(frame.data, before, 'input buffer untouched');
  assert.equal(h.total, 4);
  // returned channel arrays are fresh, not aliased to the input
  assert.notEqual(h.red, frame.data);
});

// ---------- 2. waveform ----------

// Two 2x2 gray frames (gray luma == its level exactly). Column 0 sees
// {64, 192, 128, 128}; column 1 sees {0, 255, 32, 224}.
const waveFrames = () => [
  rgbFrame(2, 2, [
    [64, 64, 64], [0, 0, 0],       // row 0: x0=64, x1=0
    [192, 192, 192], [255, 255, 255] // row 1: x0=192, x1=255
  ]),
  rgbFrame(2, 2, [
    [128, 128, 128], [32, 32, 32],   // row 0: x0=128, x1=32
    [128, 128, 128], [224, 224, 224] // row 1: x0=128, x1=224
  ])
];

test('S69A waveform: per-column luma min/max/mean across frames', () => {
  const w = waveformFromFrames(waveFrames());
  assert.equal(w.width, 2);
  assert.equal(w.min.length, 2);
  assert.equal(w.max.length, 2);
  assert.equal(w.mean.length, 2);
  // column 0: {64, 192, 128, 128}
  close(w.min[0], 64);
  close(w.max[0], 192);
  close(w.mean[0], 128); // (64+192+128+128)/4
  // column 1: {0, 255, 32, 224}
  close(w.min[1], 0);
  close(w.max[1], 255);
  close(w.mean[1], 127.75); // (0+255+32+224)/4
});

test('S69A waveform: single frame, junk frames skipped, empty -> width 0', () => {
  // a single frame works on its own
  const one = waveformFromFrames([waveFrames()[0]]);
  assert.equal(one.width, 2);
  close(one.min[0], 64); close(one.min[1], 0);
  close(one.max[0], 192); close(one.max[1], 255);
  // junk frames are skipped with a warning, valid ones still analyze
  const msgs = [];
  const w = waveformFromFrames([null, waveFrames()[0], { width: 0, height: 1, data: [] }],
    { warn: (m) => msgs.push(m) });
  assert.equal(w.width, 2);
  assert.equal(msgs.length, 1);
  assert.match(msgs[0], /unusable/);
  // empty / non-array -> documented empty fallback, never null
  for (const bad of [[], null, undefined, 'nope']) {
    const e = waveformFromFrames(bad);
    assert.deepEqual(e, { width: 0, min: [], max: [], mean: [] });
  }
});

test('S69A waveform: mixed widths - first frame sets width, narrow frames contribute less', () => {
  // frame0 width 3, frame1 width 2 -> width 3; column 2 only sees frame0
  const wide = rgbFrame(3, 1, [[10, 10, 10], [20, 20, 20], [30, 30, 30]]);
  const narrow = rgbFrame(2, 1, [[200, 200, 200], [50, 50, 50]]);
  const w = waveformFromFrames([wide, narrow]);
  assert.equal(w.width, 3);
  // column 0: {10, 200} ; column 1: {20, 50} ; column 2: {30} (frame0 only)
  close(w.min[0], 10); close(w.min[1], 20); close(w.min[2], 30);
  close(w.max[0], 200); close(w.max[1], 50); close(w.max[2], 30);
  close(w.mean[2], 30); // single sample
  close(w.mean[0], 105); // (10+200)/2
});

test('S69A waveform: frozen input is pure (no mutation, no throw)', () => {
  const frames = waveFrames();
  for (const f of frames) { Object.freeze(f.data); Object.freeze(f); }
  const before = frames.map(f => f.data.slice());
  const w = waveformFromFrames(frames);
  frames.forEach((f, i) => assert.deepEqual(f.data, before[i], 'input buffer untouched'));
  assert.equal(w.width, 2);
});

// ---------- 3. vectorscope ----------

// 2x2 fixture: gray (centre), red, blue, green (row-major).
const scopeFrame = () => rgbFrame(2, 2, [
  [128, 128, 128], // (0,0) gray -> centre
  [255, 0, 0],     // (1,0) red
  [0, 0, 255],     // (0,1) blue
  [0, 255, 0]      // (1,1) green
]);

test('S69A vectorscope: Cb/Cr scatter, gray centre, primaries outward', () => {
  const v = vectorscopeFromFrame(scopeFrame());
  assert.equal(v.space, 'ycbcr');
  assert.equal(v.count, 4);
  assert.equal(v.points.length, 4);
  const [gray, red, blue, green] = v.points;
  // gray sits exactly on the centre
  assert.ok(Math.abs(gray.x - 0.5) < 1e-9 && Math.abs(gray.y - 0.5) < 1e-9,
    `gray centre, got (${gray.x}, ${gray.y})`);
  // red: low Cb, high Cr
  assert.ok(red.x < 0.5 && red.y > 0.5, 'red quadrant');
  // blue: high Cb, low Cr
  assert.ok(blue.x > 0.5 && blue.y < 0.5, 'blue quadrant');
  // green: low Cb, low Cr
  assert.ok(green.x < 0.5 && green.y < 0.5, 'green quadrant');
  // saturation: gray radius 0, primaries clearly off-centre
  const radius = (p) => Math.hypot(p.x - 0.5, p.y - 0.5);
  assert.ok(radius(gray) < 1e-9);
  assert.ok(radius(red) > 0.2 && radius(blue) > 0.2 && radius(green) > 0.2);
  // all coordinates in [0, 1]
  for (const p of v.points) {
    assert.ok(p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1);
  }
});

test('S69A vectorscope: stride subsamples deterministically', () => {
  const v = vectorscopeFromFrame(scopeFrame(), { stride: 2 });
  assert.equal(v.count, 2); // pixels 0 and 2 of 4
  assert.equal(v.points.length, 2);
  // pixel 0 = gray (centre), pixel 2 = blue (high Cb, low Cr)
  assert.ok(Math.abs(v.points[0].x - 0.5) < 1e-9);
  assert.ok(v.points[1].x > 0.5 && v.points[1].y < 0.5);
  // stride larger than the pixel count -> still just the first pixel
  const v2 = vectorscopeFromFrame(scopeFrame(), { stride: 99 });
  assert.equal(v2.count, 1);
  assert.ok(Math.abs(v2.points[0].x - 0.5) < 1e-9);
});

test('S69A vectorscope: junk-tolerant fallbacks + warn (never throws)', () => {
  const msgs = [];
  const warn = (m) => msgs.push(m);
  // unusable frame -> empty scatter
  for (const bad of [null, undefined, 42,
    { width: 0, height: 2, data: new Array(12).fill(0) },
    { width: 2, height: 2, data: new Array(3).fill(0) }]) {
    const v = vectorscopeFromFrame(bad, { warn });
    assert.deepEqual(v, { space: 'ycbcr', points: [], count: 0 });
  }
  // junk channel values coerce to 0 (gray-ish -> near centre), one warn
  const junky = scopeFrame();
  junky.data = new Array(12).fill(NaN);
  const msgs2 = [];
  const v = vectorscopeFromFrame(junky, { warn: (m) => msgs2.push(m) });
  assert.equal(v.count, 4);
  assert.equal(msgs2.length, 1);
  assert.match(msgs2[0], /non-finite/);
  // invalid stride falls back to 1 WITH a warning
  const msgs3 = [];
  const v2 = vectorscopeFromFrame(scopeFrame(), { stride: 0, warn: (m) => msgs3.push(m) });
  assert.equal(v2.count, 4); // stride 1 -> every pixel
  assert.equal(msgs3.length, 1);
  assert.match(msgs3[0], /stride/);
});

test('S69A vectorscope: frozen input is pure (no mutation, no throw)', () => {
  const frame = scopeFrame();
  Object.freeze(frame.data);
  Object.freeze(frame);
  const before = frame.data.slice();
  const v = vectorscopeFromFrame(frame); // must not throw on frozen input
  assert.deepEqual(frame.data, before, 'input buffer untouched');
  assert.equal(v.count, 4);
});

// ---------- determinism across all three entry points ----------

test('S69A determinism: identical input -> byte-identical output', () => {
  const frame = fourPixelFrame();
  const frames = waveFrames();
  const a = histogramFromFrame(frame);
  const b = histogramFromFrame(fourPixelFrame());
  assert.deepEqual(a, b);

  const w1 = waveformFromFrames(frames);
  const w2 = waveformFromFrames(waveFrames());
  assert.deepEqual(w1, w2);

  const v1 = vectorscopeFromFrame(scopeFrame());
  const v2 = vectorscopeFromFrame(scopeFrame());
  assert.deepEqual(v1, v2);
});