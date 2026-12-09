// tests/texteffects.test.mjs - Sprint 81A (task-134) Text Effects engine.
// Hermetic core: defaults/registry, normalize (incl. the legacy clip.title
// bg/bgColor/bgOpacity composition), effectToDrawtext option shapes,
// gradientTextGraph geometry, roundedRectPath, effectToAssOverrides tag +
// drawing shapes, determinism, purity (frozen inputs), junk tolerance, and
// legacy byte-stability (no effects -> empty parts = byte-identical graphs).
// The bottom section runs REAL renders against the bundled ffmpeg-static
// 6.1.1 (skip-guarded like kinetictext/chroma/color): the generated shadow
// offsets, stroke/box options, @alpha blending, the gradient-text composite
// and the ass rounded-background drawing must all actually render, and the
// measured behaviour must match the spec. UNREGISTERED - run via
// `node --test tests/texteffects.test.mjs`; the lead registers after the wave.
// NOTE (S77-A trap): test() options are ALWAYS merged into one object -
// test(name, opts, fn), never test(name, opts, opts2, fn).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { core, FFMPEG } from './helpers.mjs';

const T = await core('texteffects');
const U = await core('util');

// ---------------------------------------------------------------------------
// 1. defaults + registry
// ---------------------------------------------------------------------------

test('defaults: frozen nested model, exporter-parity values', () => {
  const d = T.TEXT_EFFECT_DEFAULTS;
  assert.ok(Object.isFrozen(d));
  assert.deepEqual(T.TEXT_EFFECT_IDS, ['shadow', 'gradient', 'stroke', 'background']);
  assert.deepEqual({ ...d.shadow }, { on: false, x: 4, y: 4, color: '#000000', opacity: 0.6 });
  assert.deepEqual({ ...d.gradient }, { on: false, from: '#FF5C93', to: '#5CC8FF', angle: 0 });
  // stroke mirrors exporter.js titleFilter's baseline border (2 / black@0.45)
  assert.deepEqual({ ...d.stroke }, { on: false, width: 2, color: '#000000', opacity: 0.45 });
  // background mirrors DEFAULT_TITLE's bgColor/bgOpacity (#FF8FC7 @ 0.9)
  assert.deepEqual({ ...d.background }, { on: false, color: '#FF8FC7', opacity: 0.9, radius: 0 });
  for (const id of T.TEXT_EFFECT_IDS) assert.ok(Object.isFrozen(d[id]), `${id} defaults frozen`);
});

// ---------------------------------------------------------------------------
// 2. normalizeTextEffects
// ---------------------------------------------------------------------------

test('normalize: empty/junk input -> everything off, defaults kept', () => {
  const w = [];
  const n = T.normalizeTextEffects({}, w);
  for (const id of T.TEXT_EFFECT_IDS) {
    assert.equal(n[id].on, false, `${id} off`);
  }
  assert.deepEqual(n.shadow, T.TEXT_EFFECT_DEFAULTS.shadow);
  assert.deepEqual(n.background, T.TEXT_EFFECT_DEFAULTS.background);
  assert.deepEqual(w, []);
  // null is legitimate absence: no warning
  const n2 = T.normalizeTextEffects(null, w);
  assert.equal(n2.shadow.on, false);
  assert.deepEqual(w, []);
  // junk specs warn and stay off
  for (const junk of [42, 'shadow', ['shadow'], true]) {
    const wj = [];
    const nj = T.normalizeTextEffects(junk, wj);
    assert.ok(wj.length >= 1, `junk ${JSON.stringify(junk)} warns`);
    for (const id of T.TEXT_EFFECT_IDS) assert.equal(nj[id].on, false);
  }
});

test('normalize: true/object slots, field defaults, clamps, colour validation', () => {
  const w = [];
  const n = T.normalizeTextEffects({ shadow: true, stroke: { width: 5 } }, w);
  assert.equal(n.shadow.on, true);
  // true -> every field lands on the default
  assert.deepEqual({ ...n.shadow, on: false }, T.TEXT_EFFECT_DEFAULTS.shadow);
  assert.equal(n.stroke.on, true);
  assert.equal(n.stroke.width, 5);
  assert.deepEqual(w, []);
  // clamps + junk warnings
  const w2 = [];
  const n2 = T.normalizeTextEffects({
    shadow: { x: 'abc', y: 200, color: 'not a color!!', opacity: 5 },
    gradient: { angle: 400, from: '#f00', to: 12 },
    stroke: { width: -3, opacity: 'x' },
    background: { radius: 999 }
  }, w2);
  assert.equal(n2.shadow.x, 4);   // junk -> default
  assert.equal(n2.shadow.y, 64);  // clamped
  assert.equal(n2.shadow.color, '#000000'); // invalid -> default
  assert.equal(n2.shadow.opacity, 1);       // clamped
  assert.equal(n2.gradient.angle, 40);      // 400 % 360
  assert.equal(n2.gradient.from, '#ff0000'); // #rgb expanded + lowercased
  assert.equal(n2.gradient.to, '#5CC8FF');   // junk -> default
  assert.equal(n2.stroke.width, 0);          // clamped
  assert.equal(n2.stroke.opacity, 0.45);     // junk -> default
  assert.equal(n2.background.radius, 256);   // clamped
  assert.ok(w2.length >= 7, `clamp/junk warnings present: ${w2.length}`);
  // an effects-wrapper shape is accepted too
  const n3 = T.normalizeTextEffects({ effects: { stroke: true } });
  assert.equal(n3.stroke.on, true);
  assert.equal(n3.shadow.on, false);
});

test('normalize: legacy clip.title bg/bgColor/bgOpacity composes onto background', () => {
  // store.js makeClip title shape (READ-ONLY substrate)
  const title = {
    on: true, text: 'HI', x: 960, y: 540, size: 64, color: '#ffffff',
    animation: 'fade', bg: true, bgColor: '#00ff00', bgOpacity: 0.5,
    uppercase: false, font: 'rounded'
  };
  const n = T.normalizeTextEffects(title);
  assert.equal(n.background.on, true);
  assert.equal(n.background.color, '#00ff00');
  assert.equal(n.background.opacity, 0.5);
  assert.equal(n.background.radius, 0);
  // bg:false -> off; explicit `background` key wins over the legacy trio
  assert.equal(T.normalizeTextEffects({ ...title, bg: false }).background.on, false);
  const n2 = T.normalizeTextEffects({ ...title, background: { radius: 8 } });
  assert.equal(n2.background.radius, 8);
  assert.equal(n2.background.color, T.TEXT_EFFECT_DEFAULTS.background.color);
  // the legacy mapping only fires on a bare shape, never through a wrapper
  const n3 = T.normalizeTextEffects({ effects: { stroke: true }, bg: true });
  assert.equal(n3.background.on, false);
});

test('normalize: pure, deterministic, frozen-input safe', () => {
  const frozen = Object.freeze({
    shadow: Object.freeze({ on: true, x: 6, color: Object.freeze('#00ff00') }),
    background: Object.freeze({ on: true, radius: 10 })
  });
  const snap = JSON.parse(JSON.stringify(frozen));
  const a = T.normalizeTextEffects(frozen);
  const b = T.normalizeTextEffects(frozen);
  assert.deepEqual(a, b, 'deterministic');
  assert.deepEqual(JSON.parse(JSON.stringify(frozen)), snap, 'input never mutated');
  assert.notEqual(a.shadow, T.TEXT_EFFECT_DEFAULTS.shadow, 'fresh objects');
  // #rrggbbaa alpha byte survives normalisation (drawtextColor drops it later)
  const n = T.normalizeTextEffects({ shadow: { on: true, color: '#ff000080' } });
  assert.equal(n.shadow.color, '#ff000080');
});

// ---------------------------------------------------------------------------
// 3. effectToDrawtext
// ---------------------------------------------------------------------------

test('effectToDrawtext: no effects -> empty parts (legacy byte parity)', () => {
  for (const junk of [{}, null, 42, { shadow: false, gradient: false, stroke: false, background: false }]) {
    const r = T.effectToDrawtext(junk);
    assert.deepEqual(r.parts, [], `parts empty for ${JSON.stringify(junk)}`);
    assert.equal(r.gradient, null);
    assert.equal(r.roundedBg, null);
    assert.ok(Object.values(r.options).every(v => v === null));
  }
});

test('effectToDrawtext: shadow/stroke/box option shapes + order + @alpha rules', () => {
  const r = T.effectToDrawtext({
    shadow: { on: true, x: 3, y: 6, color: '#000000', opacity: 0.5 },
    stroke: { on: true, width: 2, color: '#ffffff', opacity: 1 },
    background: { on: true, color: '#FF8FC7', opacity: 0.9 }
  }, { fontSize: 64 });
  // deterministic order: shadow -> stroke -> box
  assert.deepEqual(r.parts, [
    'shadowx=3', 'shadowy=6', 'shadowcolor=#000000@0.5',
    'borderw=2', 'bordercolor=#ffffff',
    'box=1', 'boxcolor=#ff8fc7@0.9', 'boxborderw=22' // exporter pad formula max(4, round(64*0.35))
  ]);
  assert.equal(r.options.shadowx, 3);
  assert.equal(r.options.box, true);
  assert.equal(r.options.boxborderw, 22);
  // opacity 1 -> no @ suffix; #rrggbbaa alpha byte dropped in favour of opacity
  const r2 = T.effectToDrawtext({
    shadow: { on: true, color: '#ff000080', opacity: 1 },
    stroke: { on: true, width: 1, color: '#000', opacity: 0 }
  });
  assert.deepEqual(r2.parts, ['shadowx=4', 'shadowy=4', 'shadowcolor=#ff0000', 'borderw=1', 'bordercolor=#000000@0']);
  // invisible effects emit nothing but warn
  const w = [];
  const r3 = T.effectToDrawtext({ shadow: { on: true, x: 0, y: 0 }, stroke: { on: true, width: 0 } }, { warnings: w });
  assert.deepEqual(r3.parts, []);
  assert.equal(w.length, 2);
  assert.ok(r3.warnings.length >= 2);
});

test('effectToDrawtext: rounded background detours to ass, gradient rides the composite', () => {
  const r = T.effectToDrawtext({ background: { on: true, radius: 12 } });
  assert.deepEqual(r.parts, []); // box=1 is rectangular - never emitted for radius > 0
  assert.equal(r.roundedBg.via, 'ass');
  assert.equal(r.roundedBg.radius, 12);
  assert.ok(r.warnings.some(m => m.includes('rectangular')));
  const g = T.effectToDrawtext({ gradient: { on: true, from: '#ff0000', to: '#0000ff' } }, { width: 320, height: 180, fps: 30 });
  assert.ok(g.gradient, 'gradient payload present');
  assert.equal(g.gradient.kind, 'gradient-composite');
  assert.ok(g.gradient.input.startsWith('gradients=s=320x180:r=30:c0=#ff0000:c1=#0000ff'));
  assert.equal(g.gradient.fragments.length, 4);
  // gradient off -> no payload
  assert.equal(T.effectToDrawtext({ gradient: false }).gradient, null);
});

test('effectToDrawtext: deterministic + pure over frozen input', () => {
  const frozen = Object.freeze({ shadow: Object.freeze({ on: true, x: 5 }) });
  const snap = JSON.stringify(frozen);
  const a = T.effectToDrawtext(frozen);
  const b = T.effectToDrawtext(frozen);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(frozen), snap);
});

// ---------------------------------------------------------------------------
// 4. gradientTextGraph geometry
// ---------------------------------------------------------------------------

test('gradientTextGraph: angle line through frame centre, clipped to the frame', () => {
  const base = { on: true, from: '#ff0000', to: '#0000ff' };
  const g0 = T.gradientTextGraph({ ...base, angle: 0 }, { width: 1920, height: 1080, fps: 30 });
  assert.deepEqual({ ...g0.geometry }, { x0: 0, y0: 540, x1: 1920, y1: 540, angle: 0, width: 1920, height: 1080, fps: 30 });
  const g90 = T.gradientTextGraph({ ...base, angle: 90 }, { width: 1920, height: 1080 });
  assert.deepEqual([g90.geometry.x0, g90.geometry.y0, g90.geometry.x1, g90.geometry.y1], [960, 0, 960, 1080]);
  const g180 = T.gradientTextGraph({ ...base, angle: 180 }, { width: 1920, height: 1080 });
  assert.deepEqual([g180.geometry.x0, g180.geometry.x1], [1920, 0]);
  const g270 = T.gradientTextGraph({ ...base, angle: 270 }, { width: 1920, height: 1080 });
  assert.deepEqual([g270.geometry.y0, g270.geometry.y1], [1080, 0]);
  // every endpoint stays inside the gradients x0/y0/x1/y1 range (>= -1)
  for (let angle = 0; angle < 360; angle += 15) {
    const g = T.gradientTextGraph({ ...base, angle }, { width: 640, height: 360 });
    const { x0, y0, x1, y1 } = g.geometry;
    assert.ok(x0 >= -1 && x1 >= -1 && y0 >= -1 && y1 >= -1, `angle ${angle} endpoints >= -1`);
    assert.ok(x0 <= 640 && x1 <= 640 && y0 <= 360 && y1 <= 360, `angle ${angle} endpoints within frame`);
  }
  // determinism + junk tolerance
  assert.deepEqual(T.gradientTextGraph(base), T.gradientTextGraph(base));
  const w = [];
  const gj = T.gradientTextGraph(42);
  assert.ok(gj.input.includes('c0=#FF5C93') && gj.input.includes('c1=#5CC8FF'), 'junk -> defaults');
  assert.ok(gj.warnings.length >= 1);
  // static + deterministic source options are always present
  assert.ok(g0.input.includes('speed=0.00001') && g0.input.includes('seed=1') && g0.input.includes('nb_colors=2'));
});

// ---------------------------------------------------------------------------
// 5. roundedRectPath
// ---------------------------------------------------------------------------

test('roundedRectPath: bezier structure, corner clamping, integer coords', () => {
  const p = T.roundedRectPath(40, 40, 120, 60, 15);
  assert.ok(p.startsWith('m 55 40 '));
  assert.equal(p.split(' b ').length - 1, 4, 'four cubic corners');
  assert.equal((p.match(/ l /g) || []).length, 4, 'four straight edges');
  // no fractional or negative coordinates anywhere
  assert.ok(!p.includes('.'), `integer coords: ${p}`);
  for (const m of p.matchAll(/-?\d+/g)) assert.ok(Number(m[0]) >= 0, `non-negative coord ${m[0]}`);
  // radius clamps to min(w,h)/2: a 40x20 box with r=50 keeps the rect intact
  const small = T.roundedRectPath(0, 0, 40, 20, 50);
  assert.ok(small.includes('m 10 0'), `clamped radius 10: ${small}`);
  assert.ok(!small.includes('.'), `integer coords: ${small}`);
  for (const m of small.matchAll(/-?\d+/g)) assert.ok(Number(m[0]) <= 40 && Number(m[0]) >= 0);
  // radius 0 -> plain square path
  const sq = T.roundedRectPath(10, 10, 30, 20, 0);
  assert.equal(sq, 'm 10 10 l 40 10 l 40 30 l 10 30 l 10 10');
  assert.equal(sq.split(' b ').length - 1, 0);
});

// ---------------------------------------------------------------------------
// 6. effectToAssOverrides
// ---------------------------------------------------------------------------

test('effectToAssOverrides: rounded-bg tag block + outside-brace drawing', () => {
  const r = T.effectToAssOverrides(
    { background: { on: true, color: '#ff0000', opacity: 0.75, radius: 12 } },
    { x: 40, y: 40, width: 120, height: 60 }
  );
  assert.equal(r.tags.length, 1);
  // \1c opaque fill + \alpha transparency + \p1 mode + \an7\pos(0,0) anchor
  assert.match(r.tags[0], /^\{\\1c&H[0-9A-F]{8}&\\alpha&H[0-9A-F]{2}&\\p1\\an7\\pos\(0,0\)\}$/);
  // &HAABBGGRR for #ff0000 (opaque): AA=00 BB=00 GG=00 RR=FF
  assert.ok(r.tags[0].includes('{\\1c&H000000FF&'), `fill bytes: ${r.tags[0]}`);
  // opacity 0.75 -> transparency 0x40 (64/255)
  assert.ok(r.tags[0].includes('\\alpha&H40&'), `alpha tag: ${r.tags[0]}`);
  // the drawing = tag block + path OUTSIDE the braces (the verified shape)
  assert.ok(r.drawing.startsWith(r.tags[0]));
  const pathPart = r.drawing.slice(r.tags[0].length);
  assert.ok(pathPart.startsWith('m '), `path starts the drawing text: ${pathPart.slice(0, 24)}`);
  assert.ok(r.drawing.lastIndexOf('}') < r.drawing.indexOf('m '), 'path lives outside every brace');
  // opacity 1 -> no \alpha tag at all
  const r2 = T.effectToAssOverrides({ background: { on: true, opacity: 1, radius: 5 } }, { width: 100, height: 40 });
  assert.ok(!r2.drawing.includes('\\alpha'), `no alpha tag at opacity 1: ${r2.drawing}`);
  assert.match(r2.tags[0], /^\{\\1c&H[0-9A-F]{8}&\\p1\\an7\\pos\(0,0\)\}$/);
});

test('effectToAssOverrides: geometry/radius guards, gradient boundary', () => {
  // missing geometry -> warning, no drawing
  const w = [];
  const r = T.effectToAssOverrides({ background: { on: true, radius: 8 } }, { warnings: w });
  assert.equal(r.drawing, null);
  assert.deepEqual(r.tags, []);
  assert.ok(w.some(m => m.includes('opts.width/opts.height')), `geometry warning: ${JSON.stringify(w)}`);
  // radius clamps to min(w,h)/2 with a warning
  const r2 = T.effectToAssOverrides({ background: { on: true, radius: 50 } }, { width: 40, height: 20 });
  assert.ok(r2.warnings.some(m => m.includes('clamped to 10')));
  assert.ok(r2.drawing.includes('m 10 0'), `clamped path: ${r2.drawing.slice(0, 40)}`);
  // gradient: no ass representation - documented boundary, no tags
  const r3 = T.effectToAssOverrides({ gradient: { on: true } });
  assert.deepEqual(r3.tags, []);
  assert.equal(r3.drawing, null);
  assert.ok(r3.gradientBoundary && r3.gradientBoundary.includes('gradientTextGraph'));
  assert.ok(r3.warnings.some(m => m.includes('gradientTextGraph')));
  // effects off -> nothing at all
  const r4 = T.effectToAssOverrides({});
  assert.deepEqual(r4.tags, []);
  assert.equal(r4.drawing, null);
  assert.equal(r4.gradientBoundary, null);
});

// ---------------------------------------------------------------------------
// 7. legacy byte-stability (the additive contract)
// ---------------------------------------------------------------------------

test('legacy byte-stability: a pre-S81 title produces empty effect parts', () => {
  // exporter.js DEFAULT_TITLE shape exactly as store.js makeClip writes it
  const title = {
    on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
    animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
    uppercase: false, font: 'rounded'
  };
  const r = T.effectToDrawtext(title, { fontSize: title.size });
  assert.deepEqual(r.parts, []);
  assert.equal(r.gradient, null);
  assert.equal(r.roundedBg, null);
  // and the ass side is silent too
  const a = T.effectToAssOverrides(title);
  assert.deepEqual(a.tags, []);
  assert.equal(a.drawing, null);
});

// ---------------------------------------------------------------------------
// 8. REAL ffmpeg smoke (bundled 6.1.1) - generated shapes must render
// ---------------------------------------------------------------------------

const smoke = { skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false };
const SMOKE_DIR = nodePath.join(nodePath.resolve('.'), 'tests', '.tmp', 'texteffects');
fs.mkdirSync(SMOKE_DIR, { recursive: true });
const FONT_OPT = "fontfile='C\\:/Windows/Fonts/arial.ttf'";

function runFF(args) {
  return spawnSync(FFMPEG, ['-hide_banner', '-y', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
}
function rawFrame(out, tag, frame = 0) {
  const rawf = nodePath.join(SMOKE_DIR, `${tag}-f${frame}.raw`);
  const r = runFF(['-i', out, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', rawf]);
  if (r.status !== 0) return null;
  return fs.readFileSync(rawf);
}
const px = (buf, w, x, y) => { const i = (y * w + x) * 3; return [buf[i], buf[i + 1], buf[i + 2]]; };
function countPred(buf, w, h, pred) {
  let c = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b] = px(buf, w, x, y);
    if (pred(r, g, b)) c++;
  }
  return c;
}
function bboxOfBright(buf, w, h, thresh = 60) {
  let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r] = px(buf, w, x, y);
    if (r > thresh) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  return [minX, minY, maxX, maxY];
}
function renderDrawtext(name, extraParts, { bg = '0x808080', fontcolor = 'white' } = {}) {
  const out = nodePath.join(SMOKE_DIR, name + '.mp4');
  const vf = `drawtext=${FONT_OPT}:text='HI':fontsize=40:fontcolor=${fontcolor}:x=100:y=70` +
    (extraParts.length ? ':' + extraParts.join(':') : '');
  const r = runFF(['-f', 'lavfi', '-i', `color=c=${bg}:s=320x180:r=30:d=1`, '-vf', vf, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
  return { r, out };
}
function renderAss(name, dialogueText) {
  const ass = '[Script Info]\nScriptType: v4.00+\nPlayResX: 320\nPlayResY: 180\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: def,Arial,40,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Text\nDialogue: 0,0:00:00.00,0:00:01.00,def,,0,0,0,' + dialogueText + '\n';
  const assFile = nodePath.join(SMOKE_DIR, name + '.ass');
  fs.writeFileSync(assFile, ass);
  const out = nodePath.join(SMOKE_DIR, name + '.mp4');
  const esc = assFile.replace(/\\/g, '/').replace(/:/g, '\\:');
  const r = runFF(['-f', 'lavfi', '-i', 'color=c=0x808080:s=320x180:r=30:d=1', '-vf', `ass='${esc}'`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
  return { r, out };
}

test('real ffmpeg: drawtext help exposes every option the engine emits', smoke, () => {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-h', 'filter=drawtext'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  for (const opt of ['shadowx', 'shadowy', 'shadowcolor', 'borderw', 'bordercolor', 'box ', 'boxcolor', 'boxborderw']) {
    assert.ok(r.stdout.includes(opt.trim()), `drawtext help mentions ${opt.trim()}`);
  }
});

test('real ffmpeg: generated shadow offsets land exactly (x,y) down-right', { ...smoke, timeout: 120000 }, () => {
  // white glyph bbox vs the SAME glyph drawn black with a white shadow: the
  // bright-pixel bbox delta must equal the generated shadowx/shadowy.
  const gen = T.effectToDrawtext({ shadow: { on: true, x: 7, y: 5, color: '#ffffff', opacity: 1 } });
  assert.deepEqual(gen.parts, ['shadowx=7', 'shadowy=5', 'shadowcolor=#ffffff']);
  const base = renderDrawtext('te-shadow-base', [], { bg: 'black' });
  // fontcolor black keeps the glyph invisible; the white shadow is measured
  const out2 = nodePath.join(SMOKE_DIR, 'te-shadow2.mp4');
  const r2 = runFF(['-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=1', '-vf',
    `drawtext=${FONT_OPT}:text='HI':fontsize=40:fontcolor=black:x=100:y=70:${gen.parts.join(':')}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out2]);
  assert.equal(base.r.status, 0);
  assert.equal(r2.status, 0, String(r2.stderr).slice(-200));
  const bbBase = bboxOfBright(rawFrame(base.out, 'te-sb'), 320, 180);
  const bbShad = bboxOfBright(rawFrame(out2, 'te-s2'), 320, 180);
  assert.deepEqual([bbShad[0] - bbBase[0], bbShad[1] - bbBase[1]], [7, 5],
    `shadow offset delta: base ${bbBase} shadow ${bbShad}`);
});

test('real ffmpeg: shadow @alpha blends, stroke + box render from generated parts', { ...smoke, timeout: 180000 }, () => {
  const full = T.effectToDrawtext({
    shadow: { on: true, x: 4, y: 4, color: '#000000', opacity: 0.5 },
    stroke: { on: true, width: 3, color: '#ffff00', opacity: 1 },
    background: { on: true, color: '#ff0000', opacity: 1 }
  }, { fontSize: 40 });
  // pad = max(4, round(40*0.35)) = 14
  assert.ok(full.parts.includes('boxborderw=14'));
  const { r, out } = renderDrawtext('te-full', full.parts);
  assert.equal(r.status, 0, String(r.stderr).slice(-300));
  const buf = rawFrame(out, 'te-full');
  // yellow stroke pixels around the white glyph on gray
  const yellow = countPred(buf, 320, 180, (rr, g, b) => rr > 150 && g > 120 && b < 120);
  // red box pixels
  const red = countPred(buf, 320, 180, (rr, g, b) => rr > 150 && g < 80 && b < 80);
  assert.ok(yellow > 100, `stroke rendered: ${yellow}`);
  assert.ok(red > 500, `box rendered: ${red}`);
  // @alpha shadow blends: a SHADOW-ONLY render (no box to paint over the
  // band) must darken the glyph's down-right band vs a no-shadow baseline.
  const shadOnly = T.effectToDrawtext({ shadow: { on: true, x: 4, y: 4, color: '#000000', opacity: 0.5 } });
  const so = renderDrawtext('te-shadowonly', shadOnly.parts);
  const base = renderDrawtext('te-noshadow', []);
  assert.equal(so.r.status, 0);
  assert.equal(base.r.status, 0);
  const soBuf = rawFrame(so.out, 'te-so');
  const bb = rawFrame(base.out, 'te-ns');
  const avgShadow = (buf2) => {
    let sum = 0, n = 0;
    for (let y = 78; y < 118; y++) for (let x = 104; x < 140; x++) { sum += px(buf2, 320, x, y)[0]; n++; }
    return sum / n;
  };
  const aShad = avgShadow(soBuf);
  const aBase = avgShadow(bb);
  assert.ok(aShad < aBase - 5, `shadow darkens the band: shadow ${aShad.toFixed(1)} < base ${aBase.toFixed(1)}`);
});

test('real ffmpeg: box @alpha from generated parts blends (not opaque)', { ...smoke, timeout: 120000 }, () => {
  const gen = T.effectToDrawtext({ background: { on: true, color: '#ff0000', opacity: 0.5 } }, { fontSize: 60 });
  assert.ok(gen.parts.includes('boxcolor=#ff0000@0.5'));
  const { r, out } = renderDrawtext('te-boxalpha', gen.parts);
  assert.equal(r.status, 0, String(r.stderr).slice(-200));
  const buf = rawFrame(out, 'te-ba');
  const blended = countPred(buf, 320, 180, (rr, g, b) => rr > 150 && g < 110 && b < 110);
  const pure = countPred(buf, 320, 180, (rr, g, b) => rr > 230 && g < 40 && b < 40);
  assert.ok(blended > 500 && pure === 0, `box alpha honoured: blended=${blended} pure=${pure}`);
});

test('real ffmpeg: gradient composite renders gradient-filled text, no white', { ...smoke, timeout: 300000 }, () => {
  const gen = T.effectToDrawtext({ gradient: { on: true, from: '#ff0000', to: '#0000ff', angle: 0 } },
    { width: 320, height: 180, fps: 30 });
  assert.ok(gen.gradient);
  const g = gen.gradient;
  const out = nodePath.join(SMOKE_DIR, 'te-grad.mp4');
  const fc = [
    '[1:v]null[TE_GRAD]',
    '[0:v]null[TE_BASE]',
    '[2:v]null[TE_MASK]',
    ...g.fragments
  ].join(';');
  const r = runFF([
    '-f', 'lavfi', '-i', 'color=c=0x404040:s=320x180:r=30:d=1',           // 0: base
    '-f', 'lavfi', '-i', g.input,                                          // 1: gradients source
    '-f', 'lavfi', '-i', `color=c=black:s=320x180:r=30:d=1,drawtext=${FONT_OPT}:text='NOVA':fontsize=60:fontcolor=white:x=80:y=60`, // 2: mask
    '-filter_complex', fc, '-map', '[tout]', '-frames:v', '30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out
  ]);
  assert.equal(r.status, 0, String(r.stderr).slice(-400));
  const buf = rawFrame(out, 'te-grad');
  // glyph pixels = non-background; 'NOVA' at x=80 spans the frame centre
  let leftRB = 0, leftN = 0, rightRB = 0, rightN = 0, white = 0;
  for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
    const [rr, gg, bb] = px(buf, 320, x, y);
    if (Math.abs(rr - 64) > 24 || Math.abs(gg - 64) > 24 || Math.abs(bb - 64) > 24) {
      if (rr > 200 && gg > 200 && bb > 200) white++;
      if (x < 160) { leftRB += rr - bb; leftN++; } else { rightRB += rr - bb; rightN++; }
    }
  }
  assert.ok(leftN > 400 && rightN > 400, `glyphs span both halves: left=${leftN} right=${rightN}`);
  assert.equal(white, 0, 'no white leftovers - the gradient replaced the mask fill');
  assert.ok(leftRB / leftN > 15, `left half reddish: ${(leftRB / leftN).toFixed(1)}`);
  assert.ok(rightRB / rightN < -15, `right half blueish: ${(rightRB / rightN).toFixed(1)}`);
});

test('real ffmpeg: gradients source is static + deterministic across runs', { ...smoke, timeout: 120000 }, () => {
  const g = T.gradientTextGraph({ on: true, from: '#ff0000', to: '#0000ff', angle: 0 }, { width: 320, height: 180, fps: 30 });
  const a = nodePath.join(SMOKE_DIR, 'te-ga.rgb');
  const b = nodePath.join(SMOKE_DIR, 'te-gb.rgb');
  const ra = runFF(['-f', 'lavfi', '-i', g.input, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', a]);
  const rb = runFF(['-f', 'lavfi', '-i', g.input, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', b]);
  assert.equal(ra.status, 0);
  assert.equal(rb.status, 0);
  const ba = fs.readFileSync(a), bb = fs.readFileSync(b);
  assert.equal(ba.length, bb.length);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) if (ba[i] !== bb[i]) diff++;
  assert.equal(diff, 0, `cross-run byte diff ${diff} - source must be deterministic`);
  // frame-invariance inside one render (static speed)
  const out = nodePath.join(SMOKE_DIR, 'te-gstatic.mp4');
  const rr = runFF(['-f', 'lavfi', '-i', g.input, '-frames:v', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
  assert.equal(rr.status, 0);
  const f0 = rawFrame(out, 'te-gs', 0), f59 = rawFrame(out, 'te-gs', 59);
  assert.ok(f0 && f59);
  let fdiff = 0;
  for (let i = 0; i < f0.length; i += 3) {
    if (Math.abs(f0[i] - f59[i]) > 8 || Math.abs(f0[i + 1] - f59[i + 1]) > 8 || Math.abs(f0[i + 2] - f59[i + 2]) > 8) fdiff++;
  }
  assert.equal(fdiff, 0, `frame 0 vs 59 diff ${fdiff} - gradient must be static`);
});

test('real ffmpeg: generated ass rounded background renders with blended fill', { ...smoke, timeout: 180000 }, () => {
  const r = T.effectToAssOverrides(
    { background: { on: true, color: '#ff0000', opacity: 0.75, radius: 12 } },
    { x: 40, y: 40, width: 120, height: 60 }
  );
  assert.ok(r.drawing);
  const { r: rr, out } = renderAss('te-round', r.drawing);
  assert.equal(rr.status, 0, String(rr.stderr).slice(-300));
  const buf = rawFrame(out, 'te-round');
  // 75% red over gray 128 -> ~(223,32,32)
  const fill = countPred(buf, 320, 180, (rr2, g, b) => rr2 > 180 && g < 80 && b < 80);
  // square would be 7200; r=12 corners cut ~4*(144-3.14*144/4) ~ 113 px
  assert.ok(fill > 6000 && fill < 7150, `rounded fill px: ${fill}`);
  // corner (40,40) is OUTSIDE the r=12 arc (centre 52,52; the 45-degree arc
  // point is ~(43.5,43.5), so (40,40) sits ~3.5px clear of it) -> bg gray
  const [cr, cg, cb] = px(buf, 320, 40, 40);
  assert.ok(Math.abs(cr - 128) < 25 && Math.abs(cg - 128) < 25 && Math.abs(cb - 128) < 25,
    `rounded corner is background: ${cr},${cg},${cb}`);
  // deep interior is fill
  const [ir, ig, ib] = px(buf, 320, 100, 70);
  assert.ok(ir > 180 && ig < 80 && ib < 80, `interior filled: ${ir},${ig},${ib}`);
});

test('real ffmpeg: BOUNDARY - \\p1 commands INSIDE braces render nothing (why the engine emits them outside)', { ...smoke, timeout: 120000 }, () => {
  // documented libass 0.17.0-63 behaviour: inside-brace path commands drop
  // the whole event. The engine's outside-brace shape (verified above) is
  // the only renderable form - this pin keeps the boundary honest.
  const { r, out } = renderAss('te-inside', '{\\p1 m 40 40 l 160 40 l 160 100 l 40 100 l 40 40}');
  assert.equal(r.status, 0);
  const buf = rawFrame(out, 'te-inside');
  const nonbg = countPred(buf, 320, 180, (rr, g, b) => Math.abs(rr - 128) > 20 || Math.abs(g - 128) > 20 || Math.abs(b - 128) > 20);
  assert.equal(nonbg, 0, `inside-brace drawing must render nothing, got ${nonbg} px`);
});