// tests/color.test.mjs - Sprint 10 Color Studio engine contract (task-23).
// Hermetic: everything runs in-process against the pure ESM modules; the only
// external dependency is the bundled FFmpeg for ONE smoke test (skipped when
// node_modules is absent), which proves the generated .cube texts parse and
// render through the real eq/colortemperature/lut3d chain - and that the
// lut3d extension gate rejects .txt (why the temp channel keeps .cube).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, core, media, clip, track, project, settings, FFMPEG } from './helpers.mjs';

const C = await core('color');
const E = await core('exporter');
const V = await core('validate');
const S = await core('store');
const U = await core('util');

const M1 = media('m1', 'clip1.mp4', 'video', 10);
const M2 = media('m2', 'clip2.mp4', 'video', 10);
const M3 = media('m3', 'music.mp3', 'audio', 10);
const M4 = media('m4', 'still.png', 'image', 2);

const graphOf = (p, extra = {}) => {
  const r = E.buildExportArgs(p, settings(extra), 'out.mp4', { warnings: [], ...extra.opts });
  return { ...r, graph: r.filterScript || '' };
};

// ---------------------------------------------------------------------------
// 1. COLOR_DEFAULTS + normalizeClipColor / normalizeLut
// ---------------------------------------------------------------------------

test('COLOR_DEFAULTS shape', () => {
  assert.deepEqual(C.COLOR_DEFAULTS, {
    on: false, exposure: 0, contrast: 0, saturation: 0, temperature: 0, lut: 'none'
  });
});

test('normalizeClipColor: absent/junk -> defaults, explicit object kept', () => {
  assert.deepEqual(C.normalizeClipColor(undefined), C.COLOR_DEFAULTS);
  assert.deepEqual(C.normalizeClipColor(null), C.COLOR_DEFAULTS);
  assert.deepEqual(C.normalizeClipColor({}), C.COLOR_DEFAULTS);
  const warns = [];
  assert.deepEqual(C.normalizeClipColor('junk', m => warns.push(m)), C.COLOR_DEFAULTS);
  assert.ok(warns.length >= 1, 'junk color must warn');
  // an explicit all-defaults object is kept (legacy-absent semantics live in
  // validate.js: missing stays missing, explicit stays explicit)
  assert.deepEqual(C.normalizeClipColor({ on: false, exposure: 0, contrast: 0, saturation: 0, temperature: 0, lut: 'none' }), C.COLOR_DEFAULTS);
});

test('normalizeClipColor: sliders clamp to -1..1 with warnings, numeric strings coerce', () => {
  const warns = [];
  const out = C.normalizeClipColor({ exposure: 5, contrast: -7, saturation: 0.3, temperature: 'abc' }, m => warns.push(m));
  assert.equal(out.exposure, 1);
  assert.equal(out.contrast, -1);
  assert.equal(out.saturation, 0.3);
  assert.equal(out.temperature, 0, 'non-finite temperature falls back to neutral');
  assert.ok(warns.some(w => w.includes('clamped')), 'clamp must warn');
  assert.ok(warns.some(w => w.includes('not a finite number')), 'junk must warn');
  assert.deepEqual(C.normalizeClipColor({ contrast: '0.25' }).contrast, 0.25);
  assert.equal(C.normalizeClipColor({ on: 'yes' }).on, false, 'non-boolean on falls back');
});

test('normalizeClipColor: input is never mutated, defaults are never aliased', () => {
  const src = Object.freeze({ on: true, exposure: 0.5, lut: 'teal-orange' });
  const out = C.normalizeClipColor(src);
  assert.notEqual(out, src);
  assert.notEqual(out, C.COLOR_DEFAULTS);
  assert.equal(out.on, true);
  assert.equal(out.exposure, 0.5);
  assert.equal(out.lut, 'teal-orange');
});

test('normalizeLut: pack ids kept, junk drops to none, {custom} structural rules', () => {
  const warns = [];
  const w = m => warns.push(m);
  assert.equal(C.normalizeLut(undefined), 'none');
  assert.equal(C.normalizeLut(null), 'none');
  assert.equal(C.normalizeLut('none'), 'none');
  assert.equal(C.normalizeLut('teal-orange'), 'teal-orange');
  assert.equal(C.normalizeLut('cool-movie'), 'cool-movie');
  assert.equal(C.normalizeLut('no-such-lut', w), 'none');
  assert.ok(warns.length >= 1);
  assert.deepEqual(C.normalizeLut({ custom: '  C:\\Users\\me\\My Look.CUBE  ' }), { custom: 'C:\\Users\\me\\My Look.CUBE' });
  assert.deepEqual(C.normalizeLut({ custom: 'relative/look.cube' }, w), { custom: 'relative/look.cube' },
    'locality is validate.js/exporter job - structural check keeps it');
  assert.equal(C.normalizeLut({ custom: 'x.txt' }, w), 'none');
  assert.equal(C.normalizeLut({ custom: '' }, w), 'none');
  assert.equal(C.normalizeLut({ custom: "C:\\o'brien\\x.cube" }, w), 'none', 'quotes are filtergraph-unsafe');
  assert.equal(C.normalizeLut(42, w), 'none');
  assert.equal(C.normalizeLut(['teal-orange'], w), 'none');
});

// ---------------------------------------------------------------------------
// 2. buildColorFilters - mappings, neutral-empty, injection safety
// ---------------------------------------------------------------------------

const colorOf = (patch) => Object.assign({ on: true, exposure: 0, contrast: 0, saturation: 0, temperature: 0, lut: 'none' }, patch);

test('buildColorFilters: off / absent / neutral all emit NOTHING (byte-identity)', () => {
  for (const st of [undefined, null, 'junk', 42]) {
    const r = C.buildColorFilters(st);
    assert.deepEqual(r.filters, [], 'non-object color must emit nothing');
    assert.deepEqual(r.warnings, []);
  }
  assert.deepEqual(C.buildColorFilters(colorOf({ on: false, exposure: 1 })).filters, []);
  assert.deepEqual(C.buildColorFilters(colorOf({})).filters, [], 'on + neutral sliders + no lut = empty');
});

test('buildColorFilters: eq mapping (exposure*0.5 brightness, 1+c contrast, 1+s saturation)', () => {
  assert.deepEqual(C.buildColorFilters(colorOf({ exposure: 1 })).filters, ['eq=brightness=0.5000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ exposure: -1 })).filters, ['eq=brightness=-0.5000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ contrast: 1 })).filters, ['eq=contrast=2.0000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ contrast: -1 })).filters, ['eq=contrast=0.0000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ saturation: 1 })).filters, ['eq=saturation=2.0000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ saturation: -1 })).filters, ['eq=saturation=0.0000']);
  // all three -> ONE eq filter, fixed option order
  assert.deepEqual(
    C.buildColorFilters(colorOf({ exposure: 0.4, contrast: -0.2, saturation: 0.3 })).filters,
    ['eq=brightness=0.2000:contrast=0.8000:saturation=1.3000']
  );
  // out-of-range input clamps instead of throwing
  assert.deepEqual(C.buildColorFilters(colorOf({ exposure: 9 })).filters, ['eq=brightness=0.5000']);
});

test('buildColorFilters: temperature maps -1..1 onto 10000K (cool) .. 3000K (warm)', () => {
  assert.deepEqual(C.buildColorFilters(colorOf({ temperature: 1 })).filters, ['colortemperature=temperature=3000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ temperature: -1 })).filters, ['colortemperature=temperature=10000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ temperature: 0.5 })).filters, ['colortemperature=temperature=4750']);
  assert.deepEqual(C.buildColorFilters(colorOf({ temperature: 0 })).filters, [], 'neutral temperature emits nothing');
});

test('buildColorFilters: fragment order is eq, colortemperature, lut3d', () => {
  const r = C.buildColorFilters(colorOf({ exposure: 0.2, temperature: 0.4, lut: 'teal-orange' }), {
    textFiles: { 'lut:teal-orange': 'C:\\temp\\lut_teal-orange.cube' }
  });
  assert.equal(r.filters.length, 3);
  assert.match(r.filters[0], /^eq=/);
  assert.match(r.filters[1], /^colortemperature=/);
  assert.match(r.filters[2], /^lut3d=/);
  assert.equal(r.filters[2], "lut3d=file='C\\:/temp/lut_teal-orange.cube'", 'escapeFilterPath: slashes + escaped drive colon');
  assert.deepEqual(r.warnings, []);
});

test('buildColorFilters: pack LUT without a prepared .cube file warns and skips', () => {
  const r = C.buildColorFilters(colorOf({ lut: 'teal-orange' }), { textFiles: {} });
  assert.deepEqual(r.filters, []);
  assert.ok(r.warnings.length >= 1 && /no prepared \.cube file/i.test(r.warnings[0]));
  // a prepared file that is NOT .cube is refused too (the temp channel
  // regression guard - lut3d would die on "Unrecognized '.txt' file type")
  const r2 = C.buildColorFilters(colorOf({ lut: 'vintage-fade' }), {
    textFiles: { 'lut:vintage-fade': 'C:\\temp\\lut_vintage-fade.txt' }
  });
  assert.deepEqual(r2.filters, []);
  assert.ok(r2.warnings.length >= 1);
  // unknown pack id
  const r3 = C.buildColorFilters(colorOf({ lut: 'bogus-lut' }));
  assert.deepEqual(r3.filters, []);
  assert.ok(r3.warnings.length >= 1);
});

test('buildColorFilters: custom .cube path travels via escapeFilterPath, local + .cube only', () => {
  const ok = C.buildColorFilters(colorOf({ lut: { custom: 'C:\\Users\\me\\looks\\warm.cube' } }));
  assert.deepEqual(ok.filters, ["lut3d=file='C\\:/Users/me/looks/warm.cube'"]);
  assert.deepEqual(ok.warnings, []);
  for (const bad of ['relative/look.cube', 'http://evil/x.cube', 'C:\\o\'brien\\x.cube', 'C:\\x\\y.txt', '']) {
    const r = C.buildColorFilters(colorOf({ lut: { custom: bad } }));
    assert.deepEqual(r.filters, [], `custom path ${JSON.stringify(bad)} must not reach the graph`);
    assert.ok(r.warnings.length >= 1, `custom path ${JSON.stringify(bad)} must warn`);
  }
});

test('buildColorFilters: injection safety - no user text ever reaches a fragment', () => {
  // junk numeric values coerce to neutral instead of interpolating
  for (const evil of ["1,eq=bogus=x", "0.5);destroy=1", {}, [], true, null, NaN, Infinity]) {
    const r = C.buildColorFilters(colorOf({ exposure: evil, contrast: evil, saturation: evil, temperature: evil }));
    assert.deepEqual(r.filters, [], `evil exposure ${String(evil)} must emit nothing`);
  }
  // every emitted fragment is a validated literal shape
  const r = C.buildColorFilters(colorOf({ exposure: 0.3333333, contrast: -0.6666666, saturation: 0.1, temperature: -0.9 }));
  for (const f of r.filters) {
    assert.match(f, /^(eq=brightness=-?\d+\.\d{4}(:contrast=-?\d+\.\d{4})?(:saturation=-?\d+\.\d{4})?|colortemperature=temperature=\d+)$/);
  }
});

// ---------------------------------------------------------------------------
// 3. LUT pack - cube validity, curve math, determinism
// ---------------------------------------------------------------------------

test('LUT_PACK: documented ids in order, none is empty, listLuts/lutById', () => {
  assert.deepEqual(C.LUT_PACK.map(l => l.id), ['none', 'teal-orange', 'vintage-fade', 'bw-classic', 'warm-golden', 'cool-movie']);
  assert.equal(C.lutById('none').cubeText(), '');
  assert.equal(C.lutById('nope'), null);
  const list = C.listLuts();
  assert.equal(list.length, C.LUT_PACK.length);
  for (const l of list) {
    assert.equal(typeof l.name, 'string');
    assert.ok(l.name.length > 0);
    assert.equal(typeof l.cubeText, 'function');
  }
});

// Parses a generated cube text and checks the structural contract ffmpeg's
// parse_cube enforces (verified against release/6.1 vf_lut3d.c):
//  - TITLE/LOOK_NAME/LUT_3D_SIZE header before the data,
//  - exactly LUT_3D_SIZE^3 data lines of three 0..1 floats,
//  - every value inside [0,1].
function parseCube(text) {
  const lines = text.split('\n');
  const sizeIdx = lines.findIndex(l => l.startsWith('LUT_3D_SIZE'));
  assert.ok(sizeIdx >= 0, 'LUT_3D_SIZE header missing');
  assert.ok(sizeIdx <= 3, 'header lines must precede the data block');
  assert.match(lines[0], /^TITLE "/, 'TITLE must be the first header line');
  assert.match(lines[1], /^LOOK_NAME "/, 'LOOK_NAME must precede LUT_3D_SIZE (ffmpeg only skips TITLE/DOMAIN between data lines)');
  const size = Number(lines[sizeIdx].trim().split(/\s+/)[1]);
  assert.ok(size >= 2 && size <= 64, `LUT size ${size} out of ffmpeg's 2..MAX_LEVEL`);
  assert.equal(size, C.LUT_SIZE);
  const data = lines.slice(sizeIdx + 1).filter(l => l.trim() !== '');
  assert.equal(data.length, size ** 3, 'data line count must equal LUT_3D_SIZE^3');
  const parsed = data.map(l => l.trim().split(/\s+/).map(Number));
  for (const row of parsed) {
    assert.equal(row.length, 3, 'each data line is "r g b"');
    for (const v of row) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `cube value ${v} outside 0..1`);
    }
  }
  return { size, rows: parsed };
}

test('generated cubes: header, size, line count, value range', () => {
  for (const look of C.LUT_PACK) {
    if (look.id === 'none') continue;
    const { rows } = parseCube(look.cubeText());
    assert.equal(rows.length, C.LUT_SIZE ** 3);
    // white is preserved by every look (f(1) = 1 per channel)
    const last = rows[rows.length - 1];
    assert.deepEqual(last, [1, 1, 1], `${look.id} must map white to white`);
    // determinism: the cached text is stable across calls
    assert.equal(look.cubeText(), look.cubeText());
  }
});

test('tone looks: per-channel curves are monotonic non-decreasing (verified ordering: red fastest)', () => {
  const N = C.LUT_SIZE;
  for (const id of ['teal-orange', 'vintage-fade', 'warm-golden', 'cool-movie']) {
    const { rows } = parseCube(C.lutById(id).cubeText());
    // separable looks: the R curve lives on lines (k=0,j=0,i), G on (k=0,i=0,j),
    // B on (k,i=0,j=0) - ffmpeg parse_cube reads blue slowest / red fastest.
    const rCurve = [], gCurve = [], bCurve = [];
    for (let i = 0; i < N; i++) rCurve.push(rows[i][0]);
    for (let j = 0; j < N; j++) gCurve.push(rows[j * N][1]);
    for (let k = 0; k < N; k++) bCurve.push(rows[k * N * N][2]);
    for (const [name, curve] of [['r', rCurve], ['g', gCurve], ['b', bCurve]]) {
      for (let i = 1; i < curve.length; i++) {
        assert.ok(curve[i] >= curve[i - 1] - 1e-9, `${id} ${name} curve not monotonic at ${i}: ${curve[i - 1]} -> ${curve[i]}`);
      }
    }
    // Black-point personality per look (the documented curve math):
    //  - vintage-fade lifts every channel, warmest in R (milky warm fade)
    //  - teal-orange tints the black point TEAL (G/B lift, R stays 0)
    //  - cool-movie lifts blue only
    //  - warm-golden keeps pure black (its warmth lives in the highlights)
    const black = rows[0];
    if (id === 'vintage-fade') {
      assert.ok(black[0] > 0.05 && black[1] > 0.02 && black[2] > 0, 'vintage-fade blacks must lift, warmest in R');
      assert.ok(black[0] > black[1] && black[1] > black[2], 'lift order R > G > B');
    } else if (id === 'teal-orange') {
      assert.deepEqual(black, [0, 0.04, 0.16], 'teal-orange tints black teal (G/B lift)');
    } else if (id === 'cool-movie') {
      assert.deepEqual(black, [0, 0, 0.1], 'cool-movie lifts blue only');
    } else if (id === 'warm-golden') {
      assert.deepEqual(black, [0, 0, 0], 'warm-golden keeps pure black');
    }
  }
});

test('teal-orange look: teal shadows (B/G up, R down-ish) + warm highlights (R up)', () => {
  const { rows } = parseCube(C.lutById('teal-orange').cubeText());
  const black = rows[0]; // (0,0,0) input
  assert.ok(black[2] > black[0], 'shadow blue must exceed shadow red (teal tint)');
  assert.ok(black[1] > black[0], 'shadow green must exceed shadow red (teal tint)');
  const whiteIn = rows[rows.length - 1];
  assert.deepEqual(whiteIn, [1, 1, 1]);
  // highlight push: R curve sits above the identity diagonal near the top
  const N = C.LUT_SIZE;
  const topR = rows[(N - 1) * N * N + (N - 1) * N + (N - 2)][0]; // r=(N-2)/(N-1), g/b maxed
  assert.ok(topR > 0.8, 'highlight red stays bright (warm lift)');
});

test('bw-classic: pure gray output = smoothstep(Rec.601 luma)', () => {
  const { rows } = parseCube(C.lutById('bw-classic').cubeText());
  const N = C.LUT_SIZE;
  for (let i = 0; i < N; i++) {
    const row = rows[i * N * N + i * N + i]; // r = g = b = grid[i]
    const x = i / (N - 1);
    const expect = x * x * (3 - 2 * x); // smoothstep
    assert.equal(row[0], row[1], 'B&W channels must be identical');
    assert.equal(row[1], row[2], 'B&W channels must be identical');
    assert.ok(Math.abs(row[0] - expect) < 1e-6, `luma S-curve mismatch at ${x}: ${row[0]} vs ${expect}`);
  }
});

// ---------------------------------------------------------------------------
// 4. computeAutoColor - dark lift / flat boost / neutral-in neutral-out
// ---------------------------------------------------------------------------

test('computeAutoColor: dark scene lifts exposure', () => {
  const r = C.computeAutoColor({ yAvg: 40, yMin: 10, yMax: 70 });
  assert.ok(r.exposure > 0.8 && r.exposure <= 1, `dark lift expected, got ${r.exposure}`);
  assert.equal(r.contrast, 0, 'range 60 is not flat');
});

test('computeAutoColor: very dark + fully flat clamps to +1 boosts', () => {
  const r = C.computeAutoColor({ yAvg: 0, yMin: 0, yMax: 0 });
  assert.equal(r.exposure, 1);
  assert.equal(r.contrast, 1);
  assert.ok(r.saturation > 0 && r.saturation <= 1);
});

test('computeAutoColor: flat scene boosts contrast (and saturation without sat data)', () => {
  const r = C.computeAutoColor({ yAvg: 120, yMin: 100, yMax: 130 }); // range 30
  assert.equal(r.contrast, 0.5, 'range 30 -> half flat boost');
  assert.equal(r.saturation, 0.25, 'flat without saturation data -> half-strength sat boost');
  assert.equal(r.exposure, 0);
});

test('computeAutoColor: dull saturation boosts saturation', () => {
  const r = C.computeAutoColor({ yAvg: 128, yMin: 20, yMax: 235, saturationAvg: 0 });
  assert.equal(r.saturation, 1);
  assert.equal(r.exposure, 0);
  assert.equal(r.contrast, 0);
});

test('computeAutoColor: neutral-in is neutral-out; junk/missing stats are safe', () => {
  const neutral = C.computeAutoColor({ yAvg: 128, yMin: 20, yMax: 235, saturationAvg: 120 });
  assert.deepEqual(neutral, { exposure: 0, contrast: 0, saturation: 0 });
  for (const junk of [undefined, null, {}, 'stats', 42, { yAvg: 'abc', yMin: null, yMax: undefined }]) {
    const r = C.computeAutoColor(junk);
    assert.deepEqual(r, { exposure: 0, contrast: 0, saturation: 0 });
  }
  // extreme inputs stay inside -1..1
  const extreme = C.computeAutoColor({ yAvg: -50, yMin: 200, yMax: -3, saturationAvg: -10 });
  for (const v of Object.values(extreme)) assert.ok(v >= -1 && v <= 1);
});

// ---------------------------------------------------------------------------
// 5. previewFilterString
// ---------------------------------------------------------------------------

test('previewFilterString: off/absent/neutral -> empty string', () => {
  for (const st of [undefined, null, 'junk', colorOf({ on: false, exposure: 1 }), colorOf({})]) {
    assert.equal(C.previewFilterString(st), '');
  }
});

test('previewFilterString: knob mappings + documented temperature approximation', () => {
  assert.equal(C.previewFilterString(colorOf({ exposure: 1 })), 'brightness(1.500)');
  assert.equal(C.previewFilterString(colorOf({ contrast: -1 })), 'contrast(0.000)');
  assert.equal(C.previewFilterString(colorOf({ saturation: 1 })), 'saturate(2.000)');
  assert.equal(C.previewFilterString(colorOf({ temperature: 1 })), 'sepia(0.350)');
  assert.equal(C.previewFilterString(colorOf({ temperature: -1 })), 'hue-rotate(-14.0deg)');
  // fixed part order, no NaN can leak through
  const all = C.previewFilterString(colorOf({ exposure: 0.5, contrast: 0.25, saturation: -0.5, temperature: 0.6 }));
  assert.equal(all, 'brightness(1.250) contrast(1.250) saturate(0.500) sepia(0.210)');
  assert.ok(!/NaN|undefined/.test(all));
});

// ---------------------------------------------------------------------------
// 6. exporter integration - fragments, stage order, temp channel, golden
// ---------------------------------------------------------------------------

test('exporter: colored clip emits eq + colortemperature + lut3d in its chain', () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 3, {
    color: { on: true, exposure: 0.4, contrast: -0.2, saturation: 0.3, temperature: 0.5, lut: 'teal-orange' }
  })])], [M1]);
  const r = graphOf(p, { opts: { textFiles: { 'lut:teal-orange': 'C:\\temp\\lut_teal-orange.cube' } } });
  assert.match(r.graph, /eq=brightness=0\.2000:contrast=0\.8000:saturation=1\.3000/);
  assert.match(r.graph, /colortemperature=temperature=4750/);
  assert.match(r.graph, /lut3d=file='C\\:\/temp\/lut_teal-orange\.cube'/);
  assert.deepEqual(r.warnings, []);
});

test('exporter: color stage sits AFTER the keyframe stage, BEFORE title/opacity/fades', () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 3, {
    color: colorOf({ exposure: 0.5 }),
    keyframes: [{ t: 0, prop: 'scale', value: 1, ease: 'linear' }, { t: 3, prop: 'scale', value: 1.2, ease: 'linear' }],
    title: { on: true, text: 'hi', x: 100, y: 100, size: 32, color: '#ffffff' },
    opacity: 0.8, fadeOut: 0.5
  })])], [M1]);
  const r = graphOf(p, { opts: { textFiles: { 't:a': 'C:\\tmp\\t_a.txt' } } });
  const posEq = r.graph.indexOf('eq=brightness=0.2500');
  const posOverlay = r.graph.indexOf('overlay=');
  const posTitle = r.graph.indexOf('drawtext=');
  const posOpacity = r.graph.indexOf('colorchannelmixer=aa=0.8');
  const posFade = r.graph.indexOf('fade=t=out');
  assert.ok(posEq > 0 && posOverlay > 0 && posTitle > 0 && posOpacity > 0 && posFade > 0, 'all stages present');
  assert.ok(posOverlay < posEq, 'color must run after the keyframe overlay stage');
  assert.ok(posEq < posTitle, 'color must run before the title');
  assert.ok(posTitle < posOpacity && posOpacity < posFade, 'baseline order intact');
});

test('exporter: color applies to stills too, never to audio-only formats', () => {
  const pStill = project([track('vt', 'video', [clip('s', 'm4', 0, 2, { color: colorOf({ exposure: 0.5 }) })])], [M4]);
  assert.match(graphOf(pStill).graph, /eq=brightness=0\.2500/, 'stills are graded');
  const pMp3 = project([track('vt', 'video', [clip('a', 'm1', 0, 3, { color: colorOf({ exposure: 0.5 }) })])], [M1]);
  const rMp3 = graphOf(pMp3, { format: 'mp3' });
  assert.ok(!rMp3.graph.includes('colortemperature') && !rMp3.graph.includes('lut3d'), 'audio-only export has no video color chain');
});

test('exporter: color warnings surface with clip context; bad custom lut degrades safely', () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 3, {
    color: { on: true, exposure: 0.2, lut: { custom: 'http://evil/x.cube' } }
  })])], [M1]);
  const r = graphOf(p);
  assert.ok(!r.graph.includes('lut3d'), 'remote custom lut must never reach the graph');
  assert.ok(!r.graph.includes('evil'), 'remote path text must not appear');
  assert.ok(r.warnings.some(w => w.startsWith('Clip a:') && /custom LUT/i.test(w)), `warning expected, got ${JSON.stringify(r.warnings)}`);
  // eq still applies around the skipped LUT
  assert.match(r.graph, /eq=brightness=0\.1000/);
});

test('collectTexts: one deduplicated lut:<id> entry per active pack LUT', () => {
  const p = project([track('vt', 'video', [
    clip('a', 'm1', 0, 3, { color: { on: true, lut: 'teal-orange' } }),
    clip('b', 'm1', 3, 3, { color: { on: true, lut: 'teal-orange' } }), // same pack -> dedupe
    clip('c', 'm1', 6, 3, { color: { on: false, lut: 'warm-golden' } }), // off -> nothing
    clip('d', 'm1', 9, 3, { color: { on: true, lut: 'none' } }),
    clip('e', 'm1', 12, 3, { color: { on: true, lut: { custom: 'C:\\x\\y.cube' } } }) // custom travels as user file
  ])], [M1]);
  const lutTexts = E.collectTexts(p).filter(t => t.id.startsWith('lut:'));
  assert.equal(lutTexts.length, 1);
  assert.equal(lutTexts[0].id, 'lut:teal-orange');
  assert.equal(lutTexts[0].text, C.lutById('teal-orange').cubeText());
  // hidden tracks contribute nothing
  const p2 = project([track('vt', 'video', [clip('a', 'm1', 0, 3, { color: { on: true, lut: 'cool-movie' } })], { visible: false })], [M1]);
  assert.equal(E.collectTexts(p2).filter(t => t.id.startsWith('lut:')).length, 0);
  // color-free projects emit no lut entries at all (channel regression guard)
  const p3 = project([track('vt', 'video', [clip('a', 'm1', 0, 3)])], [M1]);
  assert.equal(E.collectTexts(p3).filter(t => t.id.startsWith('lut:')).length, 0);
});

// ---------------------------------------------------------------------------
// 7. golden regression: color-free projects build BYTE-IDENTICALLY to the
// pre-color exporter. GOLDEN_* were captured from the unmodified exporter
// (tests/.tmp/color-golden-capture.mjs) for the rich fixture below: titles,
// fades, transitions, speed, subtitles with emphasis, brand watermark,
// music bed AND a blur-fill clip (whose background eq must stay untouched).
// ---------------------------------------------------------------------------

const GOLDEN_ARGS = ["-ss","0.000","-t","3.000","-i","<MEDIA>/clip1.mp4","-loop","1","-t","2.000","-i","<MEDIA>/still.png","-f","lavfi","-t","2.000","-i","anullsrc=r=48000:cl=stereo","-ss","0.000","-t","4.500","-i","<MEDIA>/clip1.mp4","-ss","0.000","-t","2.500","-i","<MEDIA>/clip2.mp4","-ss","0.000","-t","10.000","-i","<MEDIA>/music.mp3","-f","lavfi","-t","10.000","-i","color=c=black:s=640x360:r=30","-loop","1","-t","10.000","-i","<MEDIA>/still.png","-filter_complex","[0:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo0];[geo0]format=yuva444p,drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/t_a.txt':expansion=none:fontsize=64:fontcolor=#ffffff:borderw=2:bordercolor=black@0.45:x=960-text_w/2:y=540-text_h/2:alpha='min(1,min(max(0,t/0.8),max(0,(3-t)/0.8)))',colorchannelmixer=aa=0.9,fade=t=in:st=0:d=0.4:alpha=1,fade=t=out:st=2.600:d=0.4:alpha=1,format=yuva420p,settb=AVTB[vc0];[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,afade=t=in:st=0:d=0.4,afade=t=out:st=2.600:d=0.4,asetpts=PTS-STARTPTS[ac0];[1:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,crop=640:360:0:0[geo1];[geo1]format=yuva444p,format=yuva420p,settb=AVTB[vc1];[2:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[as2];[3:v]setpts=PTS-STARTPTS/1.5,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo3];[geo3]format=yuva444p,format=yuva420p,settb=AVTB[vc3];[3:a]atempo=1.5,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS,atrim=0:3.000,apad=whole_dur=3.000[ac3];[4:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,split=2[bgx4][fgx4];[bgx4]format=yuv420p,scale=640:360:force_original_aspect_ratio=increase,crop=640:360,boxblur=26:2,eq=brightness=-0.05:saturation=0.9[bgv4];[fgx4]scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[fgv4];[bgv4][fgv4]overlay=x=0:y=0:format=auto:shortest=0[geo4];[geo4]format=yuva444p,format=yuva420p,settb=AVTB[vc4];[4:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS[ac4];[5:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS[ac5];[vc0][vc1]concat=n=2:v=1:a=0[tcatvt_b];[tcatvt_b][vc3]xfade=transition=fade:duration=0.500:offset=4.500[txfvt_c];[txfvt_c][vc4]concat=n=2:v=1:a=0[tcatvt_d];[ac0][as2]concat=n=2:v=0:a=1[acatvt_b];[acatvt_b][ac3]acrossfade=d=0.500:c1=tri:c2=tri[axfvt_c];[axfvt_c][ac4]concat=n=2:v=0:a=1[acatvt_d];[6:v]settb=AVTB[vbase6];[vbase6][tcatvt_d]overlay=x=0:y=0:format=auto:shortest=0[vmixPre];[vmixPre]drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/s_s2.txt':expansion=none:fontsize=48:fontcolor=#ffffff:x=(w-text_w)/2:borderw=2:bordercolor=black@0.6:y=h-60-text_h:alpha='min(1,min(max(0,(t-3)/0.5),max(0,(5-t)/0.5)))':enable='between(t,3,5)'[vout];[vout]ass='C\\:/tmp/ass.txt'[vsubass];[7:v]fps=30,scale=102:57,format=yuva420p,colorchannelmixer=aa=0.9,settb=AVTB[brand];[vsubass][brand]overlay=x=490:y=255:format=auto:shortest=0[vbrand];[acatvt_d][ac5]amix=inputs=2:normalize=0:duration=longest[mix0];[mix0]alimiter=limit=0.97[mixraw];[mixraw]atrim=0:10.000,aresample=48000[mixnorm];[mixnorm]anull[aout]","-map","[vbrand]","-map","[aout]","-c:v","libx264","-preset","medium","-crf","26","-pix_fmt","yuv420p","-c:a","aac","-b:a","192k","-movflags","+faststart","-r","30","out.mp4"];
const GOLDEN_FILTER_SCRIPT = "[0:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo0];[geo0]format=yuva444p,drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/t_a.txt':expansion=none:fontsize=64:fontcolor=#ffffff:borderw=2:bordercolor=black@0.45:x=960-text_w/2:y=540-text_h/2:alpha='min(1,min(max(0,t/0.8),max(0,(3-t)/0.8)))',colorchannelmixer=aa=0.9,fade=t=in:st=0:d=0.4:alpha=1,fade=t=out:st=2.600:d=0.4:alpha=1,format=yuva420p,settb=AVTB[vc0];[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,afade=t=in:st=0:d=0.4,afade=t=out:st=2.600:d=0.4,asetpts=PTS-STARTPTS[ac0];[1:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,crop=640:360:0:0[geo1];[geo1]format=yuva444p,format=yuva420p,settb=AVTB[vc1];[2:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[as2];[3:v]setpts=PTS-STARTPTS/1.5,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo3];[geo3]format=yuva444p,format=yuva420p,settb=AVTB[vc3];[3:a]atempo=1.5,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS,atrim=0:3.000,apad=whole_dur=3.000[ac3];[4:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,split=2[bgx4][fgx4];[bgx4]format=yuv420p,scale=640:360:force_original_aspect_ratio=increase,crop=640:360,boxblur=26:2,eq=brightness=-0.05:saturation=0.9[bgv4];[fgx4]scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[fgv4];[bgv4][fgv4]overlay=x=0:y=0:format=auto:shortest=0[geo4];[geo4]format=yuva444p,format=yuva420p,settb=AVTB[vc4];[4:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS[ac4];[5:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS[ac5];[vc0][vc1]concat=n=2:v=1:a=0[tcatvt_b];[tcatvt_b][vc3]xfade=transition=fade:duration=0.500:offset=4.500[txfvt_c];[txfvt_c][vc4]concat=n=2:v=1:a=0[tcatvt_d];[ac0][as2]concat=n=2:v=0:a=1[acatvt_b];[acatvt_b][ac3]acrossfade=d=0.500:c1=tri:c2=tri[axfvt_c];[axfvt_c][ac4]concat=n=2:v=0:a=1[acatvt_d];[6:v]settb=AVTB[vbase6];[vbase6][tcatvt_d]overlay=x=0:y=0:format=auto:shortest=0[vmixPre];[vmixPre]drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/s_s2.txt':expansion=none:fontsize=48:fontcolor=#ffffff:x=(w-text_w)/2:borderw=2:bordercolor=black@0.6:y=h-60-text_h:alpha='min(1,min(max(0,(t-3)/0.5),max(0,(5-t)/0.5)))':enable='between(t,3,5)'[vout];[vout]ass='C\\:/tmp/ass.txt'[vsubass];[7:v]fps=30,scale=102:57,format=yuva420p,colorchannelmixer=aa=0.9,settb=AVTB[brand];[vsubass][brand]overlay=x=490:y=255:format=auto:shortest=0[vbrand];[acatvt_d][ac5]amix=inputs=2:normalize=0:duration=longest[mix0];[mix0]alimiter=limit=0.97[mixraw];[mixraw]atrim=0:10.000,aresample=48000[mixnorm];[mixnorm]anull[aout]";

test('color-free project builds byte-identical args (golden regression)', () => {
  const p = project(
    [
      track('vt', 'video', [
        clip('a', 'm1', 0, 3, {
          fadeIn: 0.4, fadeOut: 0.4, opacity: 0.9,
          title: { on: true, text: "it's a wrap", x: 960, y: 540, size: 64, color: '#ffffff' }
        }),
        clip('b', 'm4', 3, 2, { fit: 'cover' }),
        clip('c', 'm1', 4.5, 3, { transition: { type: 'fade', duration: 0.5 }, speed: 1.5 }),
        clip('d', 'm2', 7.5, 2.5, { fit: 'blur' })
      ]),
      track('at', 'audio', [clip('mus', 'm3', 0, 10)])
    ],
    [M1, M3, M4, M2],
    {
      subtitles: [
        { id: 's1', start: 0.5, end: 2, text: 'hello *world*' },
        { id: 's2', start: 3, end: 5, text: 'second cue' }
      ],
      brand: { on: true, mediaId: 'm4', corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1 }
    }
  );
  const MEDIA = nodePath.join(ROOT, 'testmedia').replace(/\\/g, '/');
  const norm = (s) => String(s).split(MEDIA).join('<MEDIA>');
  const r = E.buildExportArgs(p, settings(), 'out.mp4', {
    warnings: [],
    textFiles: { 't:a': 'C:\\tmp\\t_a.txt', 's:s1': 'C:\\tmp\\s_s1.txt', 's:s2': 'C:\\tmp\\s_s2.txt', 'ass:cues': 'C:\\tmp\\ass.txt' },
    fontDir: 'C:\\fonts'
  });
  assert.deepEqual(r.args.map(norm), GOLDEN_ARGS, 'ffmpeg args must be byte-identical');
  assert.equal(norm(r.filterScript), GOLDEN_FILTER_SCRIPT, 'filter graph must be byte-identical');
  assert.equal(r.total, 10);
  assert.deepEqual(r.warnings, []);
});

test('color-free project with color keys present-but-off stays byte-identical', () => {
  // on:false grading data must not leak into the graph either
  const base = project([track('vt', 'video', [clip('a', 'm1', 0, 3)])], [M1]);
  const graded = project([track('vt', 'video', [clip('a', 'm1', 0, 3, {
    color: { on: false, exposure: 1, contrast: 1, saturation: 1, temperature: 1, lut: 'teal-orange' }
  })])], [M1]);
  const rBase = E.buildExportArgs(base, settings(), 'out.mp4', { warnings: [] });
  const rGraded = E.buildExportArgs(graded, settings(), 'out.mp4', { warnings: [] });
  assert.deepEqual(rGraded.args, rBase.args);
  assert.equal(rGraded.filterScript, rBase.filterScript);
  // ...and collectTexts stays lut-free
  assert.equal(E.collectTexts(graded).filter(t => t.id.startsWith('lut:')).length, 0);
});

// ---------------------------------------------------------------------------
// 8. store: setClipProp('color', patch) deep-merge, one history step
// ---------------------------------------------------------------------------

function freshStore(clipExtra = {}) {
  S.newProject(); // resets history/future + state
  S.state.project = V.normalizeProject(project(
    [track('vt', 'video', [clip('a', 'm1', 0, 3, clipExtra)])], [M1]
  ));
  return S.getClip('a');
}

test('store: color patch creates defaults when absent and deep-merges', () => {
  const c = freshStore();
  assert.equal('color' in c, false, 'fixture starts without color (legacy-absent)');
  assert.equal(S.setClipProp('a', 'color', { exposure: 0.2 }), true);
  assert.deepEqual(c.color, { ...C.COLOR_DEFAULTS, exposure: 0.2 }, 'partial patch merges onto defaults');
  // second patch keeps the first keys
  S.setClipProp('a', 'color', { on: true, saturation: -0.5 });
  assert.equal(c.color.on, true);
  assert.equal(c.color.exposure, 0.2, 'unmentioned keys survive');
  assert.equal(c.color.saturation, -0.5);
  assert.equal(c.color.lut, 'none');
});

test('store: color patch clamps knobs, coerces on, whitelists lut', () => {
  const c = freshStore();
  S.setClipProp('a', 'color', { exposure: 9, contrast: -9, on: 'yes', lut: 'bogus-lut' });
  assert.equal(c.color.exposure, 1);
  assert.equal(c.color.contrast, -1);
  assert.equal(c.color.on, true);
  assert.equal(c.color.lut, 'none');
  S.setClipProp('a', 'color', { lut: 'cool-movie' });
  assert.equal(c.color.lut, 'cool-movie');
  S.setClipProp('a', 'color', { lut: { custom: 'C:\\x\\y.cube' } });
  assert.deepEqual(c.color.lut, { custom: 'C:\\x\\y.cube' });
  S.setClipProp('a', 'color', { lut: 'nope' });
  assert.equal(c.color.lut, 'none');
  // NaN from a cleared slider never reaches the model
  S.setClipProp('a', 'color', { exposure: NaN });
  assert.equal(c.color.exposure, 1, 'NaN patch is ignored, old value kept');
});

test('store: color mutation is ONE history step (undo restores the prior state)', () => {
  const c = freshStore();
  S.setClipProp('a', 'color', { on: true, exposure: 0.5, saturation: 0.25 });
  assert.ok(c.color);
  assert.equal(S.undo(), true);
  const after = S.getClip('a');
  assert.equal('color' in after, false, 'one undo reverts the whole color edit');
  assert.equal(S.redo(), true);
  assert.deepEqual(S.getClip('a').color, { ...C.COLOR_DEFAULTS, on: true, exposure: 0.5, saturation: 0.25 });
});

test('store: split/duplicate detach color so halves never share the lut object', () => {
  const c = freshStore({ color: { on: true, exposure: 0.3, lut: { custom: 'C:\\x\\y.cube' } } });
  const b = S.splitClipAt(c, 1.5);
  assert.ok(b);
  assert.notEqual(c.color, b.color);
  assert.notEqual(c.color.lut, b.color.lut, 'nested {custom} lut must be detached');
  assert.deepEqual(c.color.lut, { custom: 'C:\\x\\y.cube' });
  const copy = S.duplicateClip(c.id);
  assert.ok(copy);
  assert.notEqual(copy.color, c.color);
  assert.notEqual(copy.color.lut, c.color.lut);
  // absent color stays absent on both paths
  const c2 = freshStore();
  const b2 = S.splitClipAt(c2, 1.5);
  assert.equal('color' in c2, false);
  assert.equal('color' in b2, false);
  assert.equal('color' in S.duplicateClip(c2.id), false);
});

// ---------------------------------------------------------------------------
// 9. validate: clip.color normalization + round-trip stability
// ---------------------------------------------------------------------------

const normalizeClip = (clipExtra) => {
  const p = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 3, clipExtra)])], [M1]));
  return { clip: p.tracks[0].clips[0], warnings: p.warnings };
};

test('validate: missing color stays missing (byte-stable legacy round-trip)', () => {
  const { clip: c, warnings } = normalizeClip({});
  assert.equal('color' in c, false, 'absent must stay absent');
  assert.deepEqual(warnings.filter(w => /color/i.test(w)), []);
  // explicit null == missing
  const n = normalizeClip({ color: null });
  assert.equal('color' in n.clip, false);
  // double normalization is stable
  const once = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 3, { color: { on: true, exposure: 0.5 } })])], [M1]));
  const twice = V.normalizeProject(JSON.parse(JSON.stringify(once)));
  assert.equal(JSON.stringify(twice.tracks[0].clips[0].color), JSON.stringify(once.tracks[0].clips[0].color));
});

test('validate: explicit color object is normalized with warnings', () => {
  const { clip: c, warnings } = normalizeClip({ color: { on: true, exposure: 3, saturation: 'abc', lut: 'nope' } });
  assert.deepEqual(c.color, { ...C.COLOR_DEFAULTS, on: true, exposure: 1 });
  assert.ok(warnings.some(w => /color|exposure|saturation|LUT/i.test(w)), `warnings expected: ${JSON.stringify(warnings)}`);
  // junk color types drop the key
  for (const junk of ['x', 42, true, []]) {
    const r = normalizeClip({ color: junk });
    assert.equal('color' in r.clip, false, `junk ${JSON.stringify(junk)} must drop the key`);
    assert.ok(r.warnings.some(w => /color/i.test(w)));
  }
});

test('validate: custom lut path must be an absolute local .cube path', () => {
  const ok = normalizeClip({ color: { on: true, lut: { custom: 'C:\\Users\\me\\look.cube' } } });
  assert.deepEqual(ok.clip.color.lut, { custom: 'C:\\Users\\me\\look.cube' });
  for (const bad of ['relative/look.cube', 'http://x/y.cube', 'rel/x.cube', 'C:\\x\\y.txt', "C:\\o'brien\\x.cube"]) {
    const r = normalizeClip({ color: { on: true, lut: { custom: bad } } });
    assert.equal(r.clip.color.lut, 'none', `custom lut ${JSON.stringify(bad)} must fall back to none`);
    assert.ok(r.warnings.some(w => /custom LUT/i.test(w)), `warning expected for ${JSON.stringify(bad)}`);
  }
  // POSIX + UNC absolute paths are fine (same rules as media paths)
  const posix = normalizeClip({ color: { on: true, lut: { custom: '/home/me/look.cube' } } });
  assert.deepEqual(posix.clip.color.lut, { custom: '/home/me/look.cube' });
  const unc = normalizeClip({ color: { on: true, lut: { custom: '\\\\server\\share\\look.cube' } } });
  assert.deepEqual(unc.clip.color.lut, { custom: '\\\\server\\share\\look.cube' });
});

test('validate: validateProject accepts a graded project', () => {
  const p = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 3, {
    color: { on: true, exposure: 0.2, contrast: 0.1, saturation: -0.1, temperature: 0.3, lut: 'teal-orange' }
  })])], [M1]));
  const v = V.validateProject(p);
  assert.equal(v.valid, true, `errors: ${JSON.stringify(v.errors)}`);
});

// ---------------------------------------------------------------------------
// 10. real-ffmpeg smoke (bundled 6.1.1): the builder's own fragments + a
// generated .cube render through the real chain; .txt is rejected (the
// extension gate that forces the temp channel to write .cube for lut: ids).
// ---------------------------------------------------------------------------

test('real ffmpeg: builder fragments + generated cube render; .txt rejected', {
  skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false
}, () => {
  const tmp = nodePath.join(ROOT, 'tests', '.tmp', 'color-smoke');
  fs.mkdirSync(tmp, { recursive: true });
  const cubePath = nodePath.join(tmp, 'lut-teal-orange.cube');
  fs.writeFileSync(cubePath, C.lutById('teal-orange').cubeText(), 'utf8');
  const txtPath = nodePath.join(tmp, 'lut-teal-orange.txt');
  fs.writeFileSync(txtPath, C.lutById('teal-orange').cubeText(), 'utf8');

  // build the exact fragments the exporter would emit for a graded clip
  const cf = C.buildColorFilters(
    { on: true, exposure: 0.5, contrast: 0.2, saturation: 0.1, temperature: 1, lut: 'teal-orange' },
    { textFiles: { 'lut:teal-orange': cubePath } }
  );
  assert.equal(cf.filters.length, 3, 'eq + colortemperature + lut3d');
  const script = `[0:v]format=yuva444p,${cf.filters.join(',')},format=yuva420p,settb=AVTB[v]`;
  const scriptPath = nodePath.join(tmp, 'chain.txt');
  fs.writeFileSync(scriptPath, script, 'utf8');
  const base = [
    '-hide_banner', '-f', 'lavfi', '-i', 'color=0x4080c0:s=64x64:d=0.4:r=30',
    '-filter_complex_script', scriptPath, '-map', '[v]'
  ];
  const outMp4 = nodePath.join(tmp, 'graded.mp4');
  const ok = spawnSync(FFMPEG, [...base, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outMp4, '-y'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, `graded render failed:\n${(ok.stderr || '').slice(-1500)}`);
  assert.ok(fs.existsSync(outMp4) && fs.statSync(outMp4).size > 0, 'rendered file must exist');

  // the same chain with the lut text renamed to .txt must FAIL - this is the
  // gate main.js/cli.mjs satisfy by writing lut: ids as .cube
  const badScript = script.replace(U.escapeFilterPath(cubePath), U.escapeFilterPath(txtPath));
  const badScriptPath = nodePath.join(tmp, 'chain-bad.txt');
  fs.writeFileSync(badScriptPath, badScript, 'utf8');
  const bad = spawnSync(FFMPEG, [
    '-hide_banner', '-f', 'lavfi', '-i', 'color=0x4080c0:s=64x64:d=0.4:r=30',
    '-filter_complex_script', badScriptPath, '-map', '[v]', '-f', 'null', '-'
  ], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0, '.txt LUT must be rejected by lut3d');
  assert.match(bad.stderr || '', /Unrecognized '\.txt' file type/);
});

// ---------------------------------------------------------------------------
// 11. SPRINT 72-A - ADVANCED GRADING (curves / colorbalance / colorchannelmixer)
//     Additive engine contract: the three new optional clip.color keys, the
//     empirically-probed filter shapes (bundled 6.1.1: `-h filter=` + real
//     renders + the release/6.1 libavfilter sources - see the color.js
//     sprint header), absent-stays-absent byte stability, normalizeClipColor
//     explicit-only repair, determinism and frozen-input purity.
// ---------------------------------------------------------------------------

test('S72-A: constants - component/key orders, limits, mixer defaults', () => {
  assert.deepEqual(C.CURVES_COMPONENTS, ['master', 'red', 'green', 'blue']);
  assert.equal(C.CURVES_MAX_POINTS, 32);
  assert.equal(C.CURVES_MIN_X_GAP, 0.005, 'probed: 0.0039 fails ffmpeg strictly-increasing, 0.005 passes');
  assert.deepEqual(C.COLOR_BALANCE_KEYS, ['rs', 'gs', 'bs', 'rm', 'gm', 'bm', 'rh', 'gh', 'bh']);
  assert.equal(C.COLOR_BALANCE_LIMIT, 1);
  assert.deepEqual(C.CHANNEL_MIXER_KEYS, ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb']);
  assert.equal(C.CHANNEL_MIXER_LIMIT, 2);
  assert.deepEqual(C.CHANNEL_MIXER_DEFAULTS, { rr: 1, rg: 0, rb: 0, gr: 0, gg: 1, gb: 0, br: 0, bg: 0, bb: 1 });
  assert.deepEqual(C.ADVANCED_COLOR_KEYS, ['curves', 'colorBalance', 'channelMixer']);
  // alpha gains are NOT part of the mixer model (the opacity stage owns aa)
  assert.ok(!C.CHANNEL_MIXER_KEYS.some(k => k.endsWith('a')), 'no alpha keys in the mixer model');
});

test('S72-A: normalizeCurves component rules (probed ffmpeg constraints)', () => {
  const w = [];
  const warn = m => w.push(m);
  // valid points are kept as-is
  assert.deepEqual(C.normalizeCurves({ master: [[0, 0], [0.5, 0.6], [1, 1]] }),
    { master: [[0, 0], [0.5, 0.6], [1, 1]] });
  // unsorted input sorts by x (ffmpeg requires strictly increasing x)
  assert.deepEqual(C.normalizeCurves({ red: [[1, 1], [0, 0]] }), { red: [[0, 0], [1, 1]] });
  // numeric strings coerce (toNum semantics)
  assert.deepEqual(C.normalizeCurves({ green: [['0', '0.25'], ['1', '1']] }), { green: [[0, 0.25], [1, 1]] });
  // out-of-range clamps (ffmpeg REJECTS these - probed: the graph fails)
  w.length = 0;
  assert.deepEqual(C.normalizeCurves({ blue: [[-0.2, 0], [1.5, 2]] }, warn), { blue: [[0, 0], [1, 1]] });
  assert.ok(w.some(m => /clamped/.test(m)), 'clamp must warn');
  // junk entries drop with warnings
  w.length = 0;
  assert.deepEqual(C.normalizeCurves({ master: [[0, 0], 'x', [1], null, [1, 1]] }, warn),
    { master: [[0, 0], [1, 1]] });
  assert.ok(w.length >= 3, 'each junk entry must warn');
  // min-x-gap dedupe (probed: gaps < 0.005 fail ffmpeg's (int)(x*255) rule)
  w.length = 0;
  assert.deepEqual(
    C.normalizeCurves({ master: [[0, 0], [0.5, 0.4], [0.5001, 0.6], [1, 1]] }, warn),
    { master: [[0, 0], [0.5, 0.4], [1, 1]] });
  assert.ok(w.some(m => /closer than/.test(m)), 'gap drop must warn');
  // a single usable point -> component skipped (flat color is never the intent)
  w.length = 0;
  assert.deepEqual(C.normalizeCurves({ master: [[0.5, 0.5]] }, warn), {});
  assert.ok(w.some(m => /fewer than 2/.test(m)));
  // an empty array drops silently
  w.length = 0;
  assert.deepEqual(C.normalizeCurves({ master: [] }, warn), {});
  assert.equal(w.length, 0, 'empty array must not warn');
  // non-array component -> warning + skip; unknown key -> warning + ignore
  w.length = 0;
  assert.deepEqual(C.normalizeCurves({ red: 'junk', bogus: [[0, 0], [1, 1]] }, warn), {});
  assert.ok(w.some(m => /not a point array/.test(m)) && w.some(m => /unknown key/.test(m)));
  // non-object value -> null + warning (the caller drops the key)
  w.length = 0;
  assert.equal(C.normalizeCurves('junk', warn), null);
  assert.equal(C.normalizeCurves(42, warn), null);
  assert.equal(C.normalizeCurves([], warn), null);
  assert.ok(w.length >= 3);
  // truncation bound (ffmpeg has NO cap - probed 64 points OK; 32 is a product bound)
  w.length = 0;
  const many = Array.from({ length: 40 }, (_, i) => [i / 39, i / 39]);
  const t = C.normalizeCurves({ master: many }, warn);
  assert.equal(t.master.length, C.CURVES_MAX_POINTS);
  assert.ok(w.some(m => /truncated/.test(m)));
  // explicit empty object stays explicit (it emits nothing downstream)
  assert.deepEqual(C.normalizeCurves({}), {});
});

test('S72-A: normalizeColorBalance + normalizeChannelMixer knob rules', () => {
  const w = [];
  const warn = m => w.push(m);
  assert.deepEqual(C.normalizeColorBalance({ rs: 0.5, bm: -0.25 }), { rs: 0.5, bm: -0.25 });
  // absent knobs stay absent (the filter's own 0 defaults apply at render)
  assert.deepEqual(C.normalizeColorBalance({}), {});
  // clamp -1..1 (probed: out-of-range FAILS the whole graph)
  w.length = 0;
  assert.deepEqual(C.normalizeColorBalance({ rs: 5, bh: -7 }, warn), { rs: 1, bh: -1 });
  assert.equal(w.filter(m => /clamped/.test(m)).length, 2);
  // junk -> 0 + warning (the slider precedent)
  w.length = 0;
  assert.deepEqual(C.normalizeColorBalance({ rs: 'abc', gs: {} }, warn), { rs: 0, gs: 0 });
  assert.ok(w.length >= 2);
  // numeric strings coerce
  assert.deepEqual(C.normalizeColorBalance({ rm: '0.25' }), { rm: 0.25 });
  // unknown key -> warning + ignore; non-object -> null
  w.length = 0;
  assert.deepEqual(C.normalizeColorBalance({ rs: 0.1, xx: 1 }, warn), { rs: 0.1 });
  assert.ok(w.some(m => /unknown key/.test(m)));
  assert.equal(C.normalizeColorBalance('junk', warn), null);
  assert.equal(C.normalizeColorBalance(null, warn), null);
  // channelMixer: -2..2 clamp, junk falls back to the key's filter default
  w.length = 0;
  assert.deepEqual(C.normalizeChannelMixer({ rr: 9, bb: -9, gb: 0.5 }, warn), { rr: 2, bb: -2, gb: 0.5 });
  assert.deepEqual(C.normalizeChannelMixer({ rg: 'abc' }, warn), { rg: 0 });
  assert.deepEqual(C.normalizeChannelMixer({ gg: {} }, warn), { gg: 1 }, 'junk diagonal falls back to its default 1');
  assert.equal(C.normalizeChannelMixer([], warn), null);
  // alpha gains are not model keys - they are ignored like unknown keys
  w.length = 0;
  assert.deepEqual(C.normalizeChannelMixer({ aa: 0.5 }, warn), {});
  assert.ok(w.some(m => /unknown key/.test(m)));
});

test('S72-A: normalizeClipColor repairs explicit new keys, absent stays absent', () => {
  // legacy input: NO new key materialises (byte-stable round-trips)
  const legacy = C.normalizeClipColor({ on: true, exposure: 0.5 });
  assert.deepEqual(legacy, { ...C.COLOR_DEFAULTS, on: true, exposure: 0.5 });
  assert.deepEqual(Object.keys(legacy), ['on', 'exposure', 'contrast', 'saturation', 'temperature', 'lut']);
  // explicit curves repaired + kept
  const w1 = [];
  const c1 = C.normalizeClipColor({ curves: { master: [[0, 0], [1.5, 2]] } }, m => w1.push(m));
  assert.deepEqual(c1.curves, { master: [[0, 0], [1, 1]] });
  assert.ok(w1.some(m => /clamped/.test(m)));
  // junk drops the key with a warning (all three keys)
  for (const junk of ['x', 42, true, []]) {
    for (const key of C.ADVANCED_COLOR_KEYS) {
      const w = [];
      const out = C.normalizeClipColor({ [key]: junk }, m => w.push(m));
      assert.equal(key in out, false, `junk ${JSON.stringify(junk)} on ${key} must drop the key`);
      assert.ok(w.length >= 1, `junk ${key} must warn`);
    }
  }
  // the three keys together
  const w2 = [];
  const c2 = C.normalizeClipColor(
    { colorBalance: { rs: 5, bm: 'abc' }, channelMixer: { rr: -9 } }, m => w2.push(m));
  assert.equal(c2.colorBalance.rs, 1);
  assert.equal(c2.colorBalance.bm, 0);
  assert.equal(c2.channelMixer.rr, -2);
  assert.ok(w2.length >= 3);
  // double normalization is byte-stable (JSON round-trip)
  const once = C.normalizeClipColor({ curves: { red: [[0, 0], [0.5, 0.4], [0.5001, 0.6]] } });
  const twice = C.normalizeClipColor(once);
  assert.equal(JSON.stringify(twice), JSON.stringify(once));
  // explicit empty objects stay explicit and emit nothing downstream
  assert.deepEqual(C.normalizeClipColor({ curves: {}, colorBalance: {}, channelMixer: {} })
    .curves, {});
  assert.deepEqual(
    C.buildColorFilters(colorOf({ curves: {}, colorBalance: {}, channelMixer: {} })).filters, []);
});

test('S72-A: byte-stability - absent new keys emit the exact pre-S72 fragments', () => {
  // the legacy mappings are untouched (re-pinned with the new keys absent)
  assert.deepEqual(C.buildColorFilters(colorOf({ exposure: 0.4 })).filters, ['eq=brightness=0.2000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ contrast: -0.2, saturation: 0.3 })).filters,
    ['eq=contrast=0.8000:saturation=1.3000']);
  assert.deepEqual(C.buildColorFilters(colorOf({ temperature: 0.5 })).filters,
    ['colortemperature=temperature=4750']);
  assert.deepEqual(C.buildColorFilters(colorOf({})).filters, []);
  // new keys present but grading OFF -> nothing (the on gate covers them too)
  assert.deepEqual(C.buildColorFilters({
    on: false,
    curves: { master: [[0, 0], [1, 1]] },
    colorBalance: { rs: 1, gs: -1 },
    channelMixer: { rr: 2, bb: 0.5 }
  }).filters, []);
  // non-object color still emits nothing
  for (const st of [undefined, null, 'junk', 42]) {
    assert.deepEqual(C.buildColorFilters(st).filters, []);
  }
});

test('S72-A: fragment order is eq, colortemperature, lut3d, curves, colorbalance, colorchannelmixer', () => {
  const r = C.buildColorFilters(
    colorOf({
      exposure: 0.2, temperature: 0.4, lut: 'teal-orange',
      curves: { master: [[0, 0], [1, 1]] },
      colorBalance: { bm: 0.2 },
      channelMixer: { bb: 0.8 }
    }),
    { textFiles: { 'lut:teal-orange': 'C:\\temp\\lut_teal-orange.cube' } }
  );
  assert.equal(r.filters.length, 6);
  assert.match(r.filters[0], /^eq=/);
  assert.match(r.filters[1], /^colortemperature=/);
  assert.match(r.filters[2], /^lut3d=/);
  assert.match(r.filters[3], /^curves=/);
  assert.match(r.filters[4], /^colorbalance=/);
  assert.match(r.filters[5], /^colorchannelmixer=/);
  assert.deepEqual(r.warnings, []);
});

test('S72-A: curves fragment shapes (empirical - probed against bundled 6.1.1)', () => {
  // single component: "x/y" pairs, single spaces, single-quoted
  assert.deepEqual(
    C.buildColorFilters(colorOf({ curves: { master: [[0, 0], [0.5, 0.6], [1, 1]] } })).filters,
    ["curves=master='0/0 0.5/0.6 1/1'"]
  );
  // emission order is CURVES_COMPONENTS (master, red, green, blue), NOT input key order
  const multi = C.buildColorFilters(colorOf({
    curves: { blue: [[0, 0], [1, 1]], master: [[0, 0], [1, 1]], red: [[0, 0], [1, 1]] }
  }));
  assert.deepEqual(multi.filters, ["curves=master='0/0 1/1':red='0/0 1/1':blue='0/0 1/1'"]);
  // coordinate formatting: r4, compact literals, -0-safe
  const fmt = C.buildColorFilters(colorOf({
    curves: { master: [[0, 0], [0.333333333, 0.666666666], [1, 1]] }
  }));
  assert.equal(fmt.filters[0], "curves=master='0/0 0.3333/0.6667 1/1'");
  // unsorted input is sorted, out-of-range clamped (the probed ffmpeg rules)
  const repaired = C.buildColorFilters(colorOf({
    curves: { master: [[1, 1], [-0.5, 0], [0.5, 1.9]] }
  }));
  assert.equal(repaired.filters[0], "curves=master='0/0 0.5/1 1/1'");
  // a component with < 2 usable points is skipped; junk warns + skips
  const single = C.buildColorFilters(colorOf({ curves: { master: [[0.5, 0.5]] } }));
  assert.deepEqual(single.filters, []);
  assert.ok(single.warnings.length >= 1);
  const junkComp = C.buildColorFilters(colorOf({ curves: { red: 'nope' } }));
  assert.deepEqual(junkComp.filters, []);
  assert.ok(junkComp.warnings.some(m => /not a point array/.test(m)));
  // a non-object curves value warns + skips the stage
  const junk = C.buildColorFilters(colorOf({ curves: 42 }));
  assert.deepEqual(junk.filters, []);
  assert.ok(junk.warnings.some(m => /not an object/.test(m)));
});

test('S72-A: colorbalance fragment shapes (empirical; S71-A mask documented in color.js)', () => {
  // only non-zero knobs, fixed rs..bh order, toFixed(4) literals
  assert.deepEqual(
    C.buildColorFilters(colorOf({ colorBalance: { rm: 0.3, rs: -0.5, gh: 0 } })).filters,
    ['colorbalance=rs=-0.5000:rm=0.3000']
  );
  // all-zero / empty -> no filter
  assert.deepEqual(C.buildColorFilters(colorOf({ colorBalance: { rs: 0, gs: 0 } })).filters, []);
  assert.deepEqual(C.buildColorFilters(colorOf({ colorBalance: {} })).filters, []);
  // clamping is REQUIRED (probed: rs=1.5 fails the whole graph)
  assert.deepEqual(
    C.buildColorFilters(colorOf({ colorBalance: { rs: 9, bh: -12 } })).filters,
    ['colorbalance=rs=1.0000:bh=-1.0000']
  );
  // junk knobs neutralise silently (slider precedent)
  assert.deepEqual(C.buildColorFilters(colorOf({ colorBalance: { rs: 'abc', gs: {} } })).filters, []);
  // a non-object value warns + skips the stage
  const junk = C.buildColorFilters(colorOf({ colorBalance: 'nope' }));
  assert.deepEqual(junk.filters, []);
  assert.ok(junk.warnings.some(m => /not an object/.test(m)));
});

test('S72-A: channelMixer fragment shapes (empirical; alpha never emitted)', () => {
  // only non-default knobs (diagonal 1, off-diagonal 0), fixed rr..bb order
  assert.deepEqual(
    C.buildColorFilters(colorOf({ channelMixer: { gg: 0.5, rg: 0.1, rr: 1 } })).filters,
    ['colorchannelmixer=rg=0.1000:gg=0.5000']
  );
  // identity diagonal -> no filter
  assert.deepEqual(C.buildColorFilters(colorOf({ channelMixer: { rr: 1, gg: 1, bb: 1 } })).filters, []);
  assert.deepEqual(C.buildColorFilters(colorOf({ channelMixer: {} })).filters, []);
  // clamping is REQUIRED (probed: rr=3.0 fails the graph)
  assert.deepEqual(
    C.buildColorFilters(colorOf({ channelMixer: { rr: 9, bb: -12 } })).filters,
    ['colorchannelmixer=rr=2.0000:bb=-2.0000']
  );
  // ALPHA keys are not model keys: aa/ra junk can never reach the graph
  // (the exporter's opacity stage owns colorchannelmixer=aa)
  const alpha = C.buildColorFilters(colorOf({ channelMixer: { aa: 0.5, ra: 0.2, rr: 1.1 } }));
  assert.deepEqual(alpha.filters, ['colorchannelmixer=rr=1.1000']);
  assert.ok(!/aa=|ra=/.test(alpha.filters[0]), 'alpha options must never be emitted');
  // junk knobs fall back to the filter defaults (neutral)
  assert.deepEqual(C.buildColorFilters(colorOf({ channelMixer: { rg: 'abc' } })).filters, []);
  // a non-object value warns + skips the stage
  const junk = C.buildColorFilters(colorOf({ channelMixer: 42 }));
  assert.deepEqual(junk.filters, []);
  assert.ok(junk.warnings.some(m => /not an object/.test(m)));
});

test('S72-A: injection safety - user text never reaches the advanced fragments', () => {
  const evil = "0/0':eq=bogus=x:y";
  // point coordinates / knobs that are not finite numbers neutralise instead
  // of interpolating (toNum + clamp + r4/toFixed - validated literals only)
  const r = C.buildColorFilters(colorOf({
    curves: { master: [[0, evil], [1, 1]] },
    colorBalance: { rs: evil },
    channelMixer: { rr: evil }
  }));
  assert.deepEqual(r.filters, [], `evil input must emit nothing, got ${JSON.stringify(r.filters)}`);
  for (const e of ["1,eq=bogus=x", "0.5);destroy=1", {}, [], true, null, NaN, Infinity]) {
    const rr = C.buildColorFilters(colorOf({
      colorBalance: { rs: e }, channelMixer: { rr: e }, curves: { master: e }
    }));
    assert.deepEqual(rr.filters, [], `evil ${String(e)} must emit nothing`);
    for (const f of rr.filters) assert.ok(!/destroy|bogus/.test(f));
  }
  // the emitted literal shapes are exactly the probed ones
  const ok = C.buildColorFilters(colorOf({
    curves: { master: [[0, 0], [0.3333333, 0.6666667], [1, 1]] },
    colorBalance: { rs: 0.123456789 },
    channelMixer: { rg: -0.987654321 }
  }));
  assert.equal(ok.filters[0], "curves=master='0/0 0.3333/0.6667 1/1'");
  assert.equal(ok.filters[1], 'colorbalance=rs=0.1235');
  assert.equal(ok.filters[2], 'colorchannelmixer=rg=-0.9877');
});

test('S72-A: determinism + frozen-input purity', () => {
  const state = Object.freeze({
    on: true, exposure: 0.25, contrast: 0, saturation: 0, temperature: 0, lut: 'none',
    curves: Object.freeze({ master: Object.freeze([[0, 0], [0.5, 0.75], [1, 1]]) }),
    colorBalance: Object.freeze({ rs: 0.5, bm: -0.5 }),
    channelMixer: Object.freeze({ rr: 1.5, gb: 0.25 })
  });
  // repeated builds are identical; the frozen input is never touched
  const a = C.buildColorFilters(state);
  const b = C.buildColorFilters(state);
  assert.deepEqual(a, b, 'repeated builds must be identical');
  assert.equal(a.filters.length, 4, 'eq + curves + colorbalance + colorchannelmixer');
  const n1 = C.normalizeClipColor(state);
  const n2 = C.normalizeClipColor(state);
  assert.deepEqual(n1, n2);
  assert.equal(JSON.stringify(n1), JSON.stringify(n2));
  assert.deepEqual(state.curves.master, [[0, 0], [0.5, 0.75], [1, 1]], 'frozen input untouched');
  // normalizeCurves returns fresh arrays, never aliases the input
  const pts = Object.freeze([[0, 0], [0.5, 0.6], [1, 1]]);
  const out = C.normalizeCurves(Object.freeze({ master: Object.freeze(pts) }));
  assert.notEqual(out.master, pts);
  assert.notEqual(out.master[0], pts[0]);
  assert.deepEqual(out.master, [[0, 0], [0.5, 0.6], [1, 1]]);
  // buildAdvancedColorFilters standalone: off gate + empty shapes
  assert.deepEqual(C.buildAdvancedColorFilters({ on: false, curves: { master: [[0, 0], [1, 1]] } }).filters, []);
  assert.deepEqual(C.buildAdvancedColorFilters(undefined).filters, []);
  assert.deepEqual(C.buildAdvancedColorFilters('junk').filters, []);
});

// ---------------------------------------------------------------------------
// 12. S72-A real-ffmpeg smoke (bundled 6.1.1): the builder's advanced
// fragments render through the exporter's yuva444p chain shape, move pixels
// the probed way (curves lift, the S71-A colorbalance mask, mixer gains),
// PRESERVE alpha through the RGB-only auto-conversions, and the probed
// curves x-gap boundary is pinned (0.002 fails, 0.005 passes).
// ---------------------------------------------------------------------------

const s72aSmoke = { skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false };
const S72A_TMP = nodePath.join(ROOT, 'tests', '.tmp', 'color-s72a');
fs.mkdirSync(S72A_TMP, { recursive: true });
let s72aSeq = 0;

// Renders through -vf to rawvideo and returns per-channel means (rgb24) or
// the [r,g,b,a] means (rgba). { fail } on a non-zero exit.
function s72aRender(srcSpec, filter, pixFmt) {
  const out = nodePath.join(S72A_TMP, `f${++s72aSeq}.raw`);
  const args = ['-hide_banner', '-f', 'lavfi', '-i', srcSpec];
  if (filter) args.push('-vf', filter);
  args.push('-f', 'rawvideo', '-pix_fmt', pixFmt, out, '-y');
  const r = spawnSync(FFMPEG, args, { encoding: 'utf8' });
  if (r.status !== 0) return { fail: (r.stderr || '').slice(-600) };
  const buf = fs.readFileSync(out);
  fs.rmSync(out, { force: true });
  const bpp = pixFmt === 'rgba' ? 4 : 3;
  const n = buf.length / bpp;
  const sums = new Array(bpp).fill(0);
  for (let i = 0; i < buf.length; i += bpp) for (let j = 0; j < bpp; j++) sums[j] += buf[i + j];
  return sums.map(s => s / n);
}

test('real ffmpeg: S72-A builder fragments render through the exporter chain shape', s72aSmoke, () => {
  const state = {
    on: true, exposure: 0.5, contrast: 0, saturation: 0, temperature: 0, lut: 'none',
    curves: { master: [[0, 0], [0.5, 1], [1, 1]], red: [[0, 0], [1, 1]] },
    colorBalance: { rs: 0.5, rh: -0.25 },
    channelMixer: { rr: 1.2, gg: 0.9 }
  };
  const cf = C.buildColorFilters(state);
  assert.deepEqual(cf.warnings, []);
  assert.equal(cf.filters.length, 4, 'eq + the three advanced stages');
  assert.equal(cf.filters[0], 'eq=brightness=0.2500');
  assert.equal(cf.filters[1], "curves=master='0/0 0.5/1 1/1':red='0/0 1/1'");
  assert.equal(cf.filters[2], 'colorbalance=rs=0.5000:rh=-0.2500');
  assert.equal(cf.filters[3], 'colorchannelmixer=rr=1.2000:gg=0.9000');
  // the exporter shape: filter_complex_script file, yuva444p in / yuva420p out
  const script = `[0:v]format=yuva444p,${cf.filters.join(',')},format=yuva420p,settb=AVTB[v]`;
  const scriptPath = nodePath.join(S72A_TMP, 'chain.txt');
  fs.writeFileSync(scriptPath, script, 'utf8');
  const r = spawnSync(FFMPEG, [
    '-hide_banner', '-f', 'lavfi', '-i', 'color=0x808080:s=64x64:d=0.2:r=10',
    '-filter_complex_script', scriptPath, '-map', '[v]', '-f', 'null', '-'
  ], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exporter-shape render failed:\n${(r.stderr || '').slice(-1200)}`);
});

test('real ffmpeg: S72-A stage behavior matches the probed mappings', s72aSmoke, () => {
  const GRAY = 'color=0x808080:s=64x64:d=0.1:r=10';
  const RED = 'color=0xff0000:s=64x64:d=0.1:r=10';
  // curves: master 0.5->1.0 lifts mid gray to white (probed: 255)
  const curvesFrag = C.buildColorFilters(colorOf({ curves: { master: [[0, 0], [0.5, 1], [1, 1]] } })).filters[0];
  assert.equal(curvesFrag, "curves=master='0/0 0.5/1 1/1'");
  const lifted = s72aRender(GRAY, curvesFrag, 'rgb24');
  assert.ok(!lifted.fail, lifted.fail);
  assert.ok(lifted[0] > 200 && lifted[1] > 200 && lifted[2] > 200, `curves lift expected, got ${lifted}`);
  // colorbalance: mid gray rides the HIGHLIGHT mask (S71-A): rh warms, rm is a no-op
  const cbWarm = C.buildColorFilters(colorOf({ colorBalance: { rh: 0.5 } })).filters[0];
  assert.equal(cbWarm, 'colorbalance=rh=0.5000');
  const warm = s72aRender(GRAY, cbWarm, 'rgb24');
  assert.ok(!warm.fail, warm.fail);
  assert.ok(warm[0] > warm[1] + 40 && Math.abs(warm[1] - warm[2]) < 2, `rh must warm mid gray: ${warm}`);
  const cbMid = C.buildColorFilters(colorOf({ colorBalance: { rm: 0.5 } })).filters[0];
  const midNoop = s72aRender(GRAY, cbMid, 'rgb24');
  assert.ok(!midNoop.fail, midNoop.fail);
  assert.ok(Math.abs(midNoop[0] - 128) < 3, `rm must be a no-op on mid gray (S71-A mask): ${midNoop}`);
  // channelMixer: rr=0.5 halves red (probed: 253 -> ~126)
  const mixFrag = C.buildColorFilters(colorOf({ channelMixer: { rr: 0.5 } })).filters[0];
  assert.equal(mixFrag, 'colorchannelmixer=rr=0.5000');
  const halved = s72aRender(RED, mixFrag, 'rgb24');
  assert.ok(!halved.fail, halved.fail);
  assert.ok(halved[0] > 100 && halved[0] < 150 && halved[1] < 5, `rr=0.5 must halve red: ${halved}`);
});

test('real ffmpeg: S72-A stages preserve alpha through the yuva444p chain', s72aSmoke, () => {
  // The three filters are RGB-only (no YUV formats); the exporter's chain is
  // yuva444p, so ffmpeg auto-inserts conversions. Probed: an alpha plane of
  // 128 (made here with colorchannelmixer=aa=0.5 over an opaque source)
  // survives each advanced stage alone AND all three combined - the
  // chromakey/overlay alpha and the downstream fade alpha=1 stay intact.
  const frags = [
    C.buildColorFilters(colorOf({ curves: { master: [[0, 0], [0.5, 1], [1, 1]] } })).filters[0],
    C.buildColorFilters(colorOf({ colorBalance: { rs: 0.5, bm: -0.5 } })).filters[0],
    C.buildColorFilters(colorOf({ channelMixer: { rr: 1.2, bb: 0.8 } })).filters[0]
  ];
  const chain = `format=yuva444p,colorchannelmixer=aa=0.5,${frags.join(',')},format=rgba`;
  const res = s72aRender('color=0xff0000:s=64x64:d=0.1:r=10', chain, 'rgba');
  assert.ok(!res.fail, res.fail);
  const a = res[3];
  assert.ok(a >= 120 && a <= 136, `alpha must survive the advanced stages (probed 128), got ${a}`);
});

test('real ffmpeg: S72-A curves x-gap boundary (why CURVES_MIN_X_GAP = 0.005)', s72aSmoke, () => {
  // probed: ffmpeg requires (int)(x*255) to strictly increase - a 0.002 gap
  // fails ("too close ... not strictly increasing"), 0.005 renders. The
  // builder can never emit a gap below the constant by construction.
  const GRAY = 'color=0x808080:s=64x64:d=0.1:r=10';
  const runNull = (filter) => spawnSync(FFMPEG, [
    '-hide_banner', '-f', 'lavfi', '-i', GRAY, '-vf', filter, '-f', 'null', '-'
  ], { encoding: 'utf8' });
  assert.notEqual(runNull("curves=master='0/0 0.002/0.5 1/1'").status, 0, '0.002 gap must be rejected');
  assert.equal(runNull("curves=master='0/0 0.005/0.5 1/1'").status, 0, '0.005 gap must render');
  // builder output at the minimum gap renders
  const f = C.buildColorFilters(colorOf({
    curves: { master: [[0, 0], [0.005, 0.1], [0.01, 0.2], [1, 1]] }
  })).filters[0];
  assert.equal(f, "curves=master='0/0 0.005/0.1 0.01/0.2 1/1'");
  assert.equal(runNull(f).status, 0, `builder output must render: ${f}`);
});