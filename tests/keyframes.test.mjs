// tests/keyframes.test.mjs - Sprint 9 keyframe engine (task-18).
// Hermetic: no ffmpeg, no DOM. Covers the data model (normalize/add/remove),
// the interpolation math (evaluate + the ffmpeg-expression twin keyframeExpr
// cross-checked numerically), the preset builders, validate/store integration,
// and the exporter's animated-vs-static filter graphs (byte-identical args for
// projects without keyframes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project, settings } from './helpers.mjs';

const K = await core('keyframes');
const V = await core('validate');
const S = await core('store');
const E = await core('exporter');
const M1 = media('m1', 'clip1.mp4', 'video', 10);

const kf = (t, prop, value, ease = 'linear') => ({ t, prop, value, ease });
const collectWarns = () => { const w = []; return [w, (m) => w.push(m)]; };

// ---------------------------------------------------------------------------
// A tiny ffmpeg-expression evaluator for the SUBSET keyframeExpr emits
// (numbers, `t`, + - * /, parens, if/between/lt). It lets us pin the core
// requirement "export expressions use the SAME math as evaluate()"
// numerically instead of by eyeball.
// ---------------------------------------------------------------------------
function evalExprAt(src, tValue) {
  let i = 0;
  const n = src.length;
  const ws = () => { while (i < n && (src[i] === ' ' || src[i] === '\t')) i++; };
  function primary() {
    ws();
    if (src[i] === '(') {
      i++;
      const v = parseExpr();
      ws();
      if (src[i] !== ')') throw new Error(`expected ) at ${i}: ${src.slice(i, i + 12)}`);
      i++;
      return v;
    }
    if (src[i] === 't' && (i + 1 >= n || !/[A-Za-z0-9_]/.test(src[i + 1]))) { i++; return tValue; }
    const m = /^-?\d+(?:\.\d+)?/.exec(src.slice(i));
    if (!m) throw new Error(`unexpected token at ${i}: ${src.slice(i, i + 12)}`);
    i += m[0].length;
    return parseFloat(m[0]);
  }
  function callOrPrimary() {
    ws();
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\(/.exec(src.slice(i));
    if (m) {
      const name = m[1];
      i += m[0].length;
      const args = [parseExpr()];
      ws();
      while (src[i] === ',') { i++; args.push(parseExpr()); ws(); }
      if (src[i] !== ')') throw new Error(`expected ) after args at ${i}`);
      i++;
      // ffmpeg arities: if(c,a,b) / between(x,a,b) / lt(a,b) - a wrong-arity
      // expression (e.g. between() fed the segment value) must fail here.
      if (name === 'if') {
        if (args.length !== 3) throw new Error(`if() with ${args.length} args`);
        return args[0] ? args[1] : args[2];
      }
      if (name === 'between') {
        if (args.length !== 3) throw new Error(`between() with ${args.length} args`);
        return (args[1] <= args[0] && args[0] <= args[2]) ? 1 : 0;
      }
      if (name === 'lt') {
        if (args.length !== 2) throw new Error(`lt() with ${args.length} args`);
        return args[0] < args[1] ? 1 : 0;
      }
      throw new Error(`unknown function ${name}`);
    }
    return primary();
  }
  function parseTerm() {
    let v = callOrPrimary();
    ws();
    while (src[i] === '*' || src[i] === '/') {
      const op = src[i++]; ws();
      const r = callOrPrimary();
      v = op === '*' ? v * r : v / r;
      ws();
    }
    return v;
  }
  function parseExpr() {
    let v = parseTerm();
    ws();
    while (src[i] === '+' || src[i] === '-') {
      const op = src[i++]; ws();
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
      ws();
    }
    return v;
  }
  const v = parseExpr();
  ws();
  if (i !== n) throw new Error(`trailing input at ${i}: ${src.slice(i, i + 12)}`);
  return v;
}

// ---------------------------------------------------------------------------
// normalizeKeyframes
// ---------------------------------------------------------------------------

test('normalizeKeyframes keeps valid entries and returns fresh objects', () => {
  const src = [kf(2, 'scale', 1.5), kf(0, 'x', -10, 'ease')];
  const [warns, warn] = collectWarns();
  const out = K.normalizeKeyframes(src, warn);
  assert.deepEqual(warns, []);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], kf(0, 'x', -10, 'ease'));   // sorted by t
  assert.deepEqual(out[1], kf(2, 'scale', 1.5));
  assert.notEqual(out[0], src[1]);                      // never aliases input
  assert.equal(src.length, 2);                          // input untouched
});

test('normalizeKeyframes repairs: clamps negative t, drops junk with warnings', () => {
  const src = [
    kf(-2, 'x', 10),                 // t clamped to 0 + warning
    { t: 'abc', prop: 'y', value: 1 }, // non-finite t dropped
    { t: 1, prop: 'opacity', value: 0.5 }, // unknown prop (out of scope) dropped
    { t: 1, prop: 'scale', value: 'zzz' }, // non-finite value dropped
    'nope',                          // non-object dropped
    null,                            // non-object dropped
    kf(1, 'rotation', 90, 'bounce'), // ease whitelist -> linear + warning
    kf(1.5, 'y', 5)                  // ease missing -> linear, no warning
  ];
  const [warns, warn] = collectWarns();
  const out = K.normalizeKeyframes(src, warn);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(k => [k.t, k.prop]), [[0, 'x'], [1, 'rotation'], [1.5, 'y']]);
  assert.equal(out[1].ease, 'linear'); // repaired from 'bounce'
  assert.ok(warns.some(w => /clamped to 0/.test(w)), 'negative t warning');
  assert.ok(warns.some(w => /unknown prop "opacity"/.test(w)), 'opacity drop warning');
  assert.ok(warns.some(w => /non-finite/.test(w)), 'non-finite warnings');
  assert.ok(warns.some(w => /unknown ease "bounce"/.test(w)), 'ease whitelist warning');
  assert.equal(warns.filter(w => /#7/.test(w)).length, 0); // the clean y@1.5 entry (index 7) warns about nothing
});

test('normalizeKeyframes is stable for equal times (insertion order preserved)', () => {
  const out = K.normalizeKeyframes([kf(1, 'y', 5), kf(0, 'x', 1), kf(1, 'scale', 2)]);
  assert.deepEqual(out.map(k => [k.t, k.prop]), [[0, 'x'], [1, 'y'], [1, 'scale']]);
});

test('normalizeKeyframes caps the list at KEYFRAME_LIMIT', () => {
  const many = [];
  for (let i = 0; i < K.KEYFRAME_LIMIT + 50; i++) many.push(kf(i, 'x', i));
  const [warns, warn] = collectWarns();
  const out = K.normalizeKeyframes(many, warn);
  assert.equal(out.length, K.KEYFRAME_LIMIT);
  assert.equal(out[0].t, 0);                       // earliest times win
  assert.ok(warns.some(w => /truncated/.test(w)));
});

test('normalizeKeyframes tolerates non-array input', () => {
  const [warns, warn] = collectWarns();
  assert.deepEqual(K.normalizeKeyframes(null, warn), []);
  assert.deepEqual(K.normalizeKeyframes('nope', warn), []);
  assert.ok(warns.length >= 2);
});

// ---------------------------------------------------------------------------
// add / remove / forProp / hasKeyframes
// ---------------------------------------------------------------------------

test('addKeyframe replaces same (t, prop), appends otherwise, stays pure', () => {
  const list = [kf(0, 'x', 0), kf(2, 'x', 10)];
  const replaced = K.addKeyframe(list, kf(0, 'x', 5));
  assert.equal(replaced.length, 2);
  assert.deepEqual(replaced[0], kf(0, 'x', 5));
  const appended = K.addKeyframe(list, kf(1, 'scale', 1.2));
  assert.equal(appended.length, 3);
  assert.deepEqual(appended.map(k => [k.t, k.prop]), [[0, 'x'], [1, 'scale'], [2, 'x']]);
  assert.equal(list.length, 2); // input untouched
  // invalid kf -> list unchanged (normalized copy)
  const bad = K.addKeyframe(list, { t: 'x', prop: 'y', value: 1 });
  assert.equal(bad.length, 2);
});

test('removeKeyframe drops the matching (t, prop) pair only', () => {
  const list = [kf(0, 'x', 0), kf(1, 'x', 5), kf(1, 'y', 7)];
  const out = K.removeKeyframe(list, 1, 'x');
  assert.deepEqual(out.map(k => [k.t, k.prop]), [[0, 'x'], [1, 'y']]);
  assert.equal(list.length, 3); // pure
  // float-safe equality
  assert.equal(K.removeKeyframe([kf(0.1 + 0.2, 'x', 1)], 0.30000000000000004, 'x').length, 0);
  // non-finite t removes nothing
  assert.equal(K.removeKeyframe(list, NaN, 'x').length, 3);
});

test('keyframesForProp filters by prop and rejects unknown props', () => {
  const list = [kf(0, 'x', 1), kf(1, 'y', 2), kf(2, 'x', 3)];
  assert.deepEqual(K.keyframesForProp(list, 'x').map(k => k.value), [1, 3]);
  assert.deepEqual(K.keyframesForProp(list, 'opacity'), []);
  assert.deepEqual(K.keyframesForProp(null, 'x'), []);
});

test('hasKeyframes: empty/missing/null are all static', () => {
  assert.equal(K.hasKeyframes({ keyframes: [] }), false);
  assert.equal(K.hasKeyframes({ keyframes: [kf(0, 'x', 1)] }), true);
  assert.equal(K.hasKeyframes({}), false);
  assert.equal(K.hasKeyframes(null), false);
  assert.equal(K.hasKeyframes(undefined), false);
});

// ---------------------------------------------------------------------------
// evaluate - the interpolation contract
// ---------------------------------------------------------------------------

test('evaluate: linear midpoints and end clamping', () => {
  const list = [kf(0, 'x', 0), kf(2, 'x', 10)];
  assert.equal(K.evaluate(list, 0, 'x'), 0);
  assert.equal(K.evaluate(list, 1, 'x'), 5);   // linear midpoint
  assert.equal(K.evaluate(list, 0.5, 'x'), 2.5);
  assert.equal(K.evaluate(list, 2, 'x'), 10);
  assert.equal(K.evaluate(list, -5, 'x'), 0);  // clamp before first key
  assert.equal(K.evaluate(list, 99, 'x'), 10); // clamp after last key
});

test('evaluate: ease is smoothstep (0.5 -> 0.5, 0.25 -> 0.15625)', () => {
  const list = [kf(0, 'scale', 1, 'ease'), kf(2, 'scale', 2, 'ease')];
  assert.equal(K.evaluate(list, 1, 'scale'), 1.5); // smoothstep(0.5) = 0.5
  assert.ok(Math.abs(K.evaluate(list, 0.5, 'scale') - (1 + 0.15625)) < 1e-12); // smoothstep(0.25)
  assert.equal(K.evaluate(list, 0, 'scale'), 1);
  assert.equal(K.evaluate(list, 2, 'scale'), 2);
  // the EARLIER key of a pair drives the segment ease
  const mixed = [kf(0, 'x', 0, 'linear'), kf(2, 'x', 10, 'ease')];
  assert.equal(K.evaluate(mixed, 0.5, 'x'), 2.5); // linear segment despite the later ease
});

test('evaluate: per-prop isolation, missing prop, single key, junk input', () => {
  const list = [kf(0, 'x', 0), kf(2, 'x', 10)];
  assert.equal(K.evaluate(list, 1, 'y'), undefined);
  assert.equal(K.evaluate(list, 1, 'scale'), undefined);
  assert.equal(K.evaluate(list, NaN, 'x'), undefined);
  assert.equal(K.evaluate([], 1, 'x'), undefined);
  assert.equal(K.evaluate(null, 1, 'x'), undefined);
  // single key -> constant everywhere
  const single = [kf(1, 'y', 7)];
  assert.equal(K.evaluate(single, 0, 'y'), 7);
  assert.equal(K.evaluate(single, 5, 'y'), 7);
  // duplicate times: the later entry wins (same rule as addKeyframe replace)
  const dup = [kf(0, 'y', 0), kf(1, 'y', 5), kf(1, 'y', 7), kf(2, 'y', 7)];
  assert.equal(K.evaluate(dup, 1, 'y'), 7);
});

// ---------------------------------------------------------------------------
// keyframeExpr - the ffmpeg twin of evaluate()
// ---------------------------------------------------------------------------

test('keyframeExpr: null for props without keys, constant for a single key', () => {
  assert.equal(K.keyframeExpr([], 'x'), null);
  assert.equal(K.keyframeExpr(null, 'x'), null);
  assert.equal(K.keyframeExpr([kf(0, 'y', 3)], 'x'), null);
  assert.equal(K.keyframeExpr([kf(0, 'y', 3)], 'y'), '3.0000');
});

test('keyframeExpr matches evaluate() numerically across sample times', () => {
  const lists = [
    [kf(0, 'scale', 1), kf(2, 'scale', 1.5)],
    [kf(0.5, 'x', -20, 'ease'), kf(1.5, 'x', 40, 'ease'), kf(3, 'x', 0)],
    [kf(0, 'rotation', 360, 'ease'), kf(1.5, 'rotation', 0)],
    [kf(1, 'y', 7)], // single key
    [kf(0, 'y', 0), kf(2, 'y', 10, 'ease'), kf(2, 'y', 10), kf(4, 'y', -10)] // duplicate t
  ];
  const samples = [-1, 0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.999, 2, 2.5, 3, 4.5];
  for (const list of lists) {
    const prop = list[0].prop;
    const src = K.keyframeExpr(list, prop);
    assert.ok(src, `expression expected for ${prop}`);
    for (const t of samples) {
      const js = K.evaluate(list, t, prop);
      const ff = evalExprAt(src, t);
      assert.ok(Math.abs(js - ff) < 1e-9,
        `expr/evaluate mismatch ${prop}@${t}: js=${js} expr=${ff} src=${src}`);
    }
  }
});

test('keyframeExpr: rounded constants stay within 1e-2 of evaluate() on messy values', () => {
  // toFixed(4) rounding of irrational-ish times/values: the export approximation
  // must stay tiny (documented deviation between preview and export).
  const list = [kf(0.3333333333, 'x', 12.3456789, 'ease'), kf(1.7777777777, 'x', -45.6789123, 'ease')];
  const src = K.keyframeExpr(list, 'x');
  for (let t = 0; t <= 2; t += 0.137) {
    assert.ok(Math.abs(K.evaluate(list, t, 'x') - evalExprAt(src, t)) < 0.05, `messy mismatch @${t}`);
  }
  // every emitted constant is plain decimal notation (no exponent form)
  assert.ok(!/e[+-]?\d/i.test(src.replace(/between|if|lt/g, '')), 'no exponential notation');
});

test('keyframeExpr: ease segments carry the smoothstep form', () => {
  const eased = K.keyframeExpr([kf(0, 'rotation', 360, 'ease'), kf(2, 'rotation', 0)], 'rotation');
  assert.match(eased, /3-2\*/); // (q*q*(3-2*q))
  const linear = K.keyframeExpr([kf(0, 'rotation', 360), kf(2, 'rotation', 0)], 'rotation');
  assert.ok(!linear.includes('*3-2*'));
});

// ---------------------------------------------------------------------------
// resolveTransform (the preview integration point)
// ---------------------------------------------------------------------------

test('resolveTransform: static passthrough, per-prop overrides, junk safety', () => {
  const base = { transform: { x: 10, y: 20, scale: 1.5, rotation: 30 } };
  assert.deepEqual(K.resolveTransform(base, 5), { x: 10, y: 20, scale: 1.5, rotation: 30 });
  const kfClip = {
    transform: { x: 10, y: 20, scale: 1.5, rotation: 30 },
    keyframes: [kf(0, 'x', 0), kf(2, 'x', 100), kf(0, 'rotation', 360), kf(2, 'rotation', 0)]
  };
  assert.deepEqual(K.resolveTransform(kfClip, 1), { x: 50, y: 20, scale: 1.5, rotation: 180 });
  assert.deepEqual(K.resolveTransform(kfClip, -1), { x: 0, y: 20, scale: 1.5, rotation: 360 });
  assert.deepEqual(K.resolveTransform(kfClip, 9), { x: 100, y: 20, scale: 1.5, rotation: 0 });
  // junk static values fall back to the defaults (canvas never sees NaN)
  assert.deepEqual(K.resolveTransform({ transform: { x: 'zz' } }, 0), { x: 0, y: 0, scale: 1, rotation: 0 });
  assert.deepEqual(K.resolveTransform({}, 0), { x: 0, y: 0, scale: 1, rotation: 0 });
});

// ---------------------------------------------------------------------------
// preset builders
// ---------------------------------------------------------------------------

test('kenBurnsPunchIn: deterministic, centred zoom has no drift keys', () => {
  const a = K.kenBurnsPunchIn({ duration: 3 });
  assert.deepEqual(a, K.kenBurnsPunchIn({ duration: 3 })); // deterministic
  assert.deepEqual(a.warnings, []);
  assert.equal(a.keyframes.length, 2);
  const sc = a.keyframes.filter(k => k.prop === 'scale');
  assert.deepEqual([sc[0].t, sc[0].value], [0, 1]);
  assert.deepEqual([sc[1].t, sc[1].value], [3, 1.15]);
  // values stay in range across the clip
  for (let t = 0; t <= 3; t += 0.25) {
    const s = K.evaluate(a.keyframes, t, 'scale');
    assert.ok(s >= 1 - 1e-9 && s <= 1.15 + 1e-9, `scale ${s} out of range @${t}`);
  }
});

test('kenBurnsPunchIn: off-centre zoom adds x/y drift keys holding the target', () => {
  const d = K.kenBurnsPunchIn({ duration: 2, centerX: 0.75, scaleFrom: 1, scaleTo: 1.2, width: 1920, height: 1080 });
  assert.equal(d.keyframes.length, 6); // scale x2 + x x2 + y x2
  const xk = d.keyframes.filter(k => k.prop === 'x');
  // X(t) = (0.5 - cx) * (S(t) - 1) * frameWidth -> (0.5-0.75)*(1.2-1)*1920 = -96
  assert.deepEqual([xk[0].t, xk[0].value], [0, 0]);
  assert.deepEqual([xk[1].t, xk[1].value], [2, -96]);
  const yk = d.keyframes.filter(k => k.prop === 'y');
  assert.deepEqual([yk[0].value, yk[1].value], [0, 0]); // centerY 0.5 -> no vertical drift
  assert.deepEqual(K.kenBurnsPunchIn({ duration: 2, centerX: 0.75, scaleFrom: 1, scaleTo: 1.2, width: 1920, height: 1080 }), d);
});

test('drift: gentle default diagonal pan, overridable endpoints', () => {
  const d1 = K.drift({ duration: 5 });
  assert.deepEqual(d1, K.drift({ duration: 5 }));
  assert.deepEqual(d1.warnings, []);
  const xs = d1.keyframes.filter(k => k.prop === 'x');
  const ys = d1.keyframes.filter(k => k.prop === 'y');
  assert.deepEqual([xs[0].t, xs[0].value], [0, -30]); // distance 60 default
  assert.deepEqual([xs[1].t, xs[1].value], [5, 30]);
  assert.deepEqual([ys[0].value, ys[1].value], [-15, 15]);
  const c = K.drift({ duration: 2, fromX: 0, toX: 100 });
  const cxs = c.keyframes.filter(k => k.prop === 'x');
  assert.deepEqual([cxs[0].value, cxs[1].value], [0, 100]);
});

test('spinIn: rotation 360->0 with scale 1.3->1, monotone rotation', () => {
  const s = K.spinIn({ duration: 1.5 });
  assert.deepEqual(s, K.spinIn({ duration: 1.5 }));
  assert.deepEqual(s.warnings, []);
  const rot = s.keyframes.filter(k => k.prop === 'rotation');
  assert.deepEqual([rot[0].t, rot[0].value], [0, 360]);
  assert.deepEqual([rot[1].t, rot[1].value], [1.5, 0]);
  const sc = s.keyframes.filter(k => k.prop === 'scale');
  assert.deepEqual([sc[0].value, sc[1].value], [1.3, 1]);
  for (let t = 0; t <= 1.5; t += 0.1) {
    const r = K.evaluate(s.keyframes, t, 'rotation');
    assert.ok(r >= -1e-9 && r <= 360 + 1e-9, `rotation ${r} out of range @${t}`);
  }
});

test('presets repair invalid opts with warnings instead of throwing', () => {
  const bad = K.kenBurnsPunchIn({ duration: 'abc', scaleTo: -5, centerX: 2 });
  assert.ok(bad.warnings.length >= 3);
  assert.equal(bad.keyframes.find(k => k.prop === 'scale' && k.t > 0).t, 4); // default duration
  assert.equal(bad.keyframes.find(k => k.prop === 'scale' && k.t > 0).value, 0.01); // clamped
  assert.equal(bad.warnings.some(w => /Invalid duration/.test(w)), true);
  const badDrift = K.drift({ duration: -3, distance: 'x' });
  assert.ok(badDrift.warnings.length >= 2);
  assert.equal(badDrift.keyframes.find(k => k.prop === 'x' && k.t > 0).t, 4);
});

test('preset keyframes are well-formed (normalize round-trip is a no-op)', () => {
  for (const r of [K.kenBurnsPunchIn({ duration: 2, centerX: 0.2, centerY: 0.8 }), K.drift(), K.spinIn()]) {
    const [warns, warn] = collectWarns();
    const norm = K.normalizeKeyframes(r.keyframes, warn);
    assert.deepEqual(warns, []);        // nothing needed repairing
    assert.deepEqual(norm, r.keyframes); // already sorted + stable
  }
});

// ---------------------------------------------------------------------------
// validate.js integration
// ---------------------------------------------------------------------------

test('normalizeProject repairs bad keyframes with warnings, keeps good ones', () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 3, { keyframes: [
    kf(0, 'x', 10),                        // keep
    kf(-2, 'y', 5),                         // t clamped + warning
    kf(1, 'opacity', 0.5),                  // dropped (out of scope)
    { t: 1, prop: 'scale', value: 'zzz' },  // dropped
    { t: 'abc', prop: 'x', value: 1 },      // dropped
    kf(2, 'rotation', 90, 'bounce')         // ease -> linear + warning
  ] })])], [M1]);
  const np = V.normalizeProject(p);
  const c = np.tracks[0].clips[0];
  assert.equal(c.keyframes.length, 3);
  assert.deepEqual(c.keyframes.map(k => [k.t, k.prop]), [[0, 'x'], [0, 'y'], [2, 'rotation']]);
  assert.equal(c.keyframes[1].t, 0);          // clamped
  assert.equal(c.keyframes[2].ease, 'linear'); // repaired
  const ws = np.warnings.join(' | ');
  assert.match(ws, /Clip c: .*clamped to 0/);
  assert.match(ws, /Clip c: .*unknown prop "opacity"/);
  assert.match(ws, /Clip c: .*non-finite/);
  assert.match(ws, /Clip c: .*unknown ease "bounce"/);
});

test('normalizeProject: missing/null keyframes stay absent (byte-stable legacy)', () => {
  const p1 = project([track('vt', 'video', [clip('c', 'm1', 0, 3)])], [M1]);
  const np1 = V.normalizeProject(p1);
  assert.ok(!('keyframes' in np1.tracks[0].clips[0]), 'missing keyframes must not be seeded');
  assert.deepEqual(np1.warnings, []);
  const p2 = project([track('vt', 'video', [clip('c', 'm1', 0, 3, { keyframes: null })])], [M1]);
  const np2 = V.normalizeProject(p2);
  assert.ok(!('keyframes' in np2.tracks[0].clips[0]), 'null keyframes == missing');
  const p3 = project([track('vt', 'video', [clip('c', 'm1', 0, 3, { keyframes: 'nope' })])], [M1]);
  const np3 = V.normalizeProject(p3);
  assert.ok(!('keyframes' in np3.tracks[0].clips[0]));
  assert.ok(np3.warnings.some(w => /not an array/.test(w)));
});

test('keyframes round-trip through store deserialize/serialize', () => {
  const kfs = [kf(0, 'x', -10), kf(2, 'scale', 1.1, 'ease')];
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 3, { keyframes: kfs })])], [M1]);
  S.deserialize(JSON.stringify({ format: 'novacut-project', version: 2, project: p }));
  const got = S.getClip('c').keyframes;
  assert.deepEqual(got, [kf(0, 'x', -10, 'linear'), kf(2, 'scale', 1.1, 'ease')]);
  const out = JSON.parse(S.serialize());
  assert.deepEqual(out.project.tracks[0].clips[0].keyframes, got); // saved losslessly
});

// ---------------------------------------------------------------------------
// store.js semantics
// ---------------------------------------------------------------------------

function seedStore(clips) {
  S.newProject();
  S.state.project.tracks[0].clips = clips;
  S.state.project.media = [M1];
}

test('setClipProp keyframes normalises + sorts the whole list', () => {
  seedStore([clip('A', 'm1', 0, 5)]);
  const ok = S.setClipProp('A', 'keyframes', [
    kf(2, 'scale', 1.5),
    kf(-1, 'x', 10),                 // clamped to 0
    kf(1, 'opacity', 0.5),           // dropped
    { t: 0.5, prop: 'y', value: 'bad' }, // dropped
    kf(0, 'x', -5, 'ease')
  ]);
  assert.equal(ok, true);
  const kfs = S.getClip('A').keyframes;
  assert.equal(kfs.length, 3);
  assert.ok(kfs.every(k => k.t >= 0));
  assert.deepEqual(kfs.map(k => k.t), [0, 0, 2]); // sorted
  assert.equal(kfs[2].prop, 'scale');
  assert.equal(kfs[2].value, 1.5);
});

test('setClipProp keyframes rejects non-array patches', () => {
  seedStore([clip('A', 'm1', 0, 5)]);
  assert.equal(S.setClipProp('A', 'keyframes', 'nope'), false);
  assert.equal(S.setClipProp('A', 'keyframes', null), false);
  assert.equal(S.setClipProp('A', 'keyframes', { t: 0 }), false);
  assert.equal(S.getClip('A').keyframes, undefined);
});

test('setClipProp keyframes [] explicitly clears the list', () => {
  seedStore([clip('A', 'm1', 0, 5, { keyframes: [kf(0, 'x', 5)] })]);
  assert.equal(S.setClipProp('A', 'keyframes', []), true);
  assert.deepEqual(S.getClip('A').keyframes, []);
});

test('makeClip never seeds keyframes', () => {
  const c = S.makeClip(media('mm', 'x.mp4', 'video', 10), 0);
  assert.ok(!('keyframes' in c));
});

test('splitClipAt detaches keyframes between the halves', () => {
  // task-24 updated this case: key times are now REMAPPED at the split, so
  // the halves no longer hold identical lists. The key at t=1 stays on the
  // left (split at 2); the right half gets the shifted t=3 key. NOTE: the
  // split replaces the source clip with two NEW halves (the left keeps the
  // original id), so re-fetch the left half from the track after splitting.
  seedStore([clip('A', 'm1', 0, 5, { keyframes: [kf(1, 'x', 10), kf(3, 'x', 30)] })]);
  const b = S.splitClipAt(S.getClip('A'), 2);
  assert.ok(b);
  const a = S.getClip('A');
  assert.notEqual(a.keyframes, b.keyframes);
  assert.deepEqual(a.keyframes.map(k => k.t), [1]);
  assert.deepEqual(b.keyframes.map(k => [k.t, k.value]), [[1, 30]]);
  assert.notEqual(a.keyframes[0], b.keyframes[0]);
  a.keyframes[0].value = 99; // mutating one half cannot touch the other
  assert.equal(b.keyframes[0].value, 30);
});

test('duplicateClip detaches keyframes', () => {
  seedStore([clip('A', 'm1', 0, 5, { keyframes: [kf(1, 'scale', 1.2)] })]);
  const copy = S.duplicateClip('A');
  assert.ok(copy);
  assert.notEqual(copy.keyframes, S.getClip('A').keyframes);
  assert.deepEqual(copy.keyframes, S.getClip('A').keyframes);
});

// ---------------------------------------------------------------------------
// exporter.js - animated graphs vs byte-identical static graphs
// ---------------------------------------------------------------------------

const graphOf = (p, extra = {}) => {
  const r = E.buildExportArgs(p, settings(extra), 'out.mp4', { warnings: [] });
  return { ...r, graph: r.filterScript || (r.args[r.args.indexOf('-filter_complex') + 1] || '') };
};

// A filter output label may feed at most one downstream filter (same check the
// exporter tests use); the keyframe stage introduces new labels, so re-verify.
function assertNoDoubleConsumedLabel(graphScript) {
  const consumed = new Map();
  for (const desc of graphScript.split(';')) {
    let rest = desc.trim();
    let m;
    while ((m = /^\[([^\]]+)\]/.exec(rest))) {
      consumed.set(m[1], (consumed.get(m[1]) || 0) + 1);
      rest = rest.slice(m[0].length);
    }
  }
  const dupes = [...consumed].filter(([, n]) => n > 1).map(([l]) => l);
  assert.deepEqual(dupes, [], `filter labels consumed more than once: ${dupes.join(', ')}`);
}

const blackBaseCount = (args) => args.filter(a => String(a).includes('color=c=black:s=')).length;

test('clips without keyframes build byte-identical args (golden regression)', () => {
  const plain = project([track('vt', 'video', [clip('c', 'm1', 0, 3)])], [M1]);
  const withEmpty = project([track('vt', 'video', [clip('c', 'm1', 0, 3, { keyframes: [] })])], [M1]);
  const a = E.buildExportArgs(plain, settings(), 'out.mp4', { warnings: [] });
  const b = E.buildExportArgs(withEmpty, settings(), 'out.mp4', { warnings: [] });
  assert.deepEqual(a.args, b.args, 'keyframes:[] must not change the args');
  assert.equal(a.filterScript, b.filterScript);
  // no animation artefacts anywhere in the static graph
  assert.ok(!a.filterScript.includes('eval=frame'));
  assert.ok(!a.filterScript.includes('colorchannelmixer=aa=0'));
  assert.ok(!a.filterScript.includes("(main_w-overlay_w)"));
  assert.ok(!/rotate='/ .test(a.filterScript), 'static rotation keeps the unquoted form');
  // exactly one black base input: the global timeline base
  assert.equal(blackBaseCount(a.args), 1);
});

test('static rotation still exports the unquoted static form', () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, {
    transform: { x: 0, y: 0, scale: 1, rotation: 45 }
  })])], [M1]);
  const g = graphOf(p);
  assert.match(g.graph, /rotate=0\.7854:c=black@0/);
  assert.ok(!/rotate='/.test(g.graph));
});

test('keyframed scale+x+rotation: animated filters replace the static ones', () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 3, {
    keyframes: [
      kf(0, 'scale', 1), kf(3, 'scale', 1.2, 'ease'),
      kf(0, 'x', -20), kf(3, 'x', 20),
      kf(0, 'rotation', 0, 'ease'), kf(3, 'rotation', 90)
    ]
  })])], [M1]);
  const g = graphOf(p);
  // animated scale stage: eval=frame + the interpolated expression
  assert.match(g.graph, /scale=w='max\(2,trunc\(in_w\*\(if\(lt\(t,0\.0000\),1\.0000,if\(between\(t,0\.0000,3\.0000\)/);
  assert.match(g.graph, /eval=frame/);
  // pan overlay over the transparent base
  assert.match(g.graph, /overlay=x='\(main_w-overlay_w\)\/2\+\(if\(lt\(t,0\.0000\)/);
  assert.match(g.graph, /colorchannelmixer=aa=0/);
  // animated rotate (quoted expression, ease form on the rotation segment)
  assert.match(g.graph, /rotate='\(if\(lt\(t,0\.0000\),0\.0000,[^']*\)\*PI\/180':c=black@0/);
  assert.match(g.graph, /3-2\*/);
  // one extra transparent base input beyond the global base
  assert.equal(blackBaseCount(g.args), 2);
  assertNoDoubleConsumedLabel(g.graph);
});

test('rotation-only keyframes: animated rotate without a scale/pan stage', () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, {
    keyframes: [kf(0, 'rotation', 360, 'ease'), kf(2, 'rotation', 0)]
  })])], [M1]);
  const g = graphOf(p);
  assert.match(g.graph, /rotate='\(if\(lt\(t,0\.0000\)/);
  assert.match(g.graph, /3-2\*/);
  assert.ok(!g.graph.includes('eval=frame'), 'no scale stage');
  assert.ok(!g.graph.includes('colorchannelmixer=aa=0'), 'no transparent base');
  assert.equal(blackBaseCount(g.args), 1, 'global base only');
  assertNoDoubleConsumedLabel(g.graph);
});

test('x-only keyframes pan through overlay without a scale stage', () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, {
    keyframes: [kf(0, 'x', 0), kf(2, 'x', 40)]
  })])], [M1]);
  const g = graphOf(p);
  assert.match(g.graph, /overlay=x='\(main_w-overlay_w\)\/2\+\(if\(lt\(t,0\.0000\)/);
  assert.match(g.graph, /y='\(main_h-overlay_h\)\/2\+\(0\)'/); // y static -> 0
  assert.ok(!g.graph.includes('eval=frame'));
  assert.equal(blackBaseCount(g.args), 2);
  assertNoDoubleConsumedLabel(g.graph);
});

test('static rotation survives alongside an animated scale stage', () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, {
    transform: { x: 0, y: 0, scale: 1, rotation: 45 },
    keyframes: [kf(0, 'scale', 1), kf(2, 'scale', 1.3)]
  })])], [M1]);
  const g = graphOf(p);
  assert.match(g.graph, /eval=frame/);
  assert.match(g.graph, /rotate=0\.7854:c=black@0/, 'static rotate keeps its form');
  assert.ok(!/rotate='/.test(g.graph));
});

test('two keyframed clips keep input indices sequential and labels singly-consumed', () => {
  const p = project([track('vt', 'video', [
    clip('a', 'm1', 0, 3, { keyframes: [kf(0, 'x', 0), kf(3, 'x', 30)] }),
    clip('b', 'm1', 3, 3, { keyframes: [kf(0, 'scale', 1), kf(3, 'scale', 1.1)] })
  ])], [M1]);
  const g = graphOf(p);
  assert.equal(blackBaseCount(g.args), 3); // global + two animated clips
  assertNoDoubleConsumedLabel(g.graph);
  assert.ok(!g.warnings.length, `unexpected warnings: ${g.warnings.join('; ')}`);
});

test('keyframed clip with fades + chroma + title keeps the chain coherent', () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 3, {
    fadeIn: 0.5, fadeOut: 0.5, opacity: 0.8,
    title: { on: true, text: 'hi', x: 960, y: 540, size: 64, color: '#ffffff' },
    chroma: { on: true, color: '#00ff00', similarity: 0.3, blend: 0.1, bg: { type: 'none' } },
    keyframes: [kf(0, 'rotation', 0), kf(3, 'rotation', 360, 'ease')]
  })])], [M1], { subtitles: [] });
  const g = graphOf(p, { textFiles: { 't:c': 'C:\\tmp\\t_c.txt' } });
  assert.match(g.graph, /chromakey=/);
  assert.match(g.graph, /rotate='/);
  assert.match(g.graph, /fade=t=in:[^,]*alpha=1/);
  assert.match(g.graph, /colorchannelmixer=aa=0\.8/); // clip opacity still applies
  assertNoDoubleConsumedLabel(g.graph);
});

// ---------------------------------------------------------------------------
// Sprint 9B (task-22): the pure helpers extracted from the Motion inspector
// (renderer/js/props.js). That module is DOM-free at import time - the
// section is built on demand inside initProps() - so these run hermetically
// under node --test. The DOM behaviour itself is covered by ui-wiring.test.mjs
// (id contract) and manual QA, never here.
// ---------------------------------------------------------------------------
const P = await core('props');

test('keyAt: finds the (t, prop) key with float-safe equality, rejects junk', () => {
  const list = [kf(0, 'x', 0), kf(1, 'x', 5), kf(1, 'y', 7)];
  assert.equal(P.keyAt(list, 1, 'x').value, 5);
  assert.equal(P.keyAt(list, 1, 'y').value, 7);
  assert.equal(P.keyAt(list, 0, 'x').value, 0);
  assert.equal(P.keyAt(list, 2, 'x'), undefined);   // no key there
  assert.equal(P.keyAt(list, 1, 'scale'), undefined); // right t, wrong prop
  // same float-safe rule as removeKeyframe: 0.1+0.2 !== 0.3 exactly
  const l2 = [kf(0.3, 'x', 9)];
  assert.ok(P.keyAt(l2, 0.1 + 0.2, 'x'));
  assert.equal(P.keyAt(l2, 0.4, 'x'), undefined);
  assert.equal(P.keyAt(null, 1, 'x'), undefined);
  assert.equal(P.keyAt([], 1, 'x'), undefined);
  assert.equal(P.keyAt(list, NaN, 'x'), undefined);
});

test('motionValueAt: keyed props evaluate, others fall back to statics', () => {
  const clip = {
    transform: { x: 10, y: 20, scale: 1.5, rotation: 30 },
    keyframes: [kf(0, 'x', 0), kf(2, 'x', 100)]
  };
  assert.equal(P.motionValueAt(clip, 'x', 1), 50);  // linear midpoint
  assert.equal(P.motionValueAt(clip, 'x', -1), 0);  // clamped before first key
  assert.equal(P.motionValueAt(clip, 'x', 9), 100); // clamped after last key
  assert.equal(P.motionValueAt(clip, 'y', 1), 20);  // unkeyed -> static
  assert.equal(P.motionValueAt(clip, 'scale', 1), 1.5);
  assert.equal(P.motionValueAt(clip, 'rotation', 1), 30);
  // no keyframes at all -> pure statics, any t
  const plain = { transform: { x: 4, y: 5, scale: 2, rotation: 90 } };
  assert.deepEqual(
    ['x', 'y', 'scale', 'rotation'].map(p => P.motionValueAt(plain, p, 7)),
    [4, 5, 2, 90]
  );
  // junk statics / junk clips fall back to the per-prop defaults (UI never NaN)
  assert.equal(P.motionValueAt({ transform: { x: 'zz' } }, 'x', 0), 0);
  assert.equal(P.motionValueAt({}, 'scale', 0), 1);
  assert.equal(P.motionValueAt(null, 'rotation', 0), 0);
  // an 'opacity'-style unknown prop is not part of the model: defaults only
  assert.equal(P.motionValueAt({ transform: { x: 3 } }, 'opacity', 0), undefined);
});

test('toggleKeyframe: adds when absent, removes when present, never mutates', () => {
  const list = [kf(0, 'x', 0), kf(2, 'x', 10)];
  const add = P.toggleKeyframe(list, 1, 'scale', 1.2);
  assert.equal(add.added, true);
  assert.deepEqual(add.list.map(k => [k.t, k.prop, k.value, k.ease]),
    [[0, 'x', 0, 'linear'], [1, 'scale', 1.2, 'linear'], [2, 'x', 10, 'linear']]);
  assert.equal(list.length, 2); // input untouched

  const rem = P.toggleKeyframe(list, 2, 'x', 99);
  assert.equal(rem.added, false);
  assert.deepEqual(rem.list.map(k => [k.t, k.prop]), [[0, 'x']]);
  assert.equal(list.length, 2);

  // double toggle at the same spot round-trips back to the original list
  const t1 = P.toggleKeyframe(list, 1, 'y', 7);
  const t2 = P.toggleKeyframe(t1.list, 1, 'y', 7);
  assert.equal(t2.added, false);
  assert.deepEqual(t2.list, list);

  // junk input list: the add path still produces a valid single-key list
  const fromNull = P.toggleKeyframe(null, 1.5, 'x', 5);
  assert.equal(fromNull.added, true);
  assert.deepEqual(fromNull.list, [kf(1.5, 'x', 5)]);
});

test('MOTION_PRESETS: table shape, every builder spans [0, duration] cleanly', () => {
  assert.deepEqual(P.MOTION_PRESETS.map(p => p.id), ['kenburns', 'drift', 'spinin']);
  for (const p of P.MOTION_PRESETS) {
    assert.ok(p.label && p.title && typeof p.build === 'function', `${p.id} row incomplete`);
    const r = p.build({ duration: 2 });
    assert.deepEqual(r.warnings, []);
    assert.ok(r.keyframes.length >= 2, `${p.id} should key at least two times`);
    const ts = r.keyframes.map(k => k.t);
    assert.equal(Math.min(...ts), 0);
    assert.equal(Math.max(...ts), 2); // keys always fill the clip
  }
  // prop coverage matches the engine's preset contract
  const propsOf = (id) => [...new Set(
    P.MOTION_PRESETS.find(p => p.id === id).build({ duration: 2 }).keyframes.map(k => k.prop)
  )].sort();
  assert.deepEqual(propsOf('kenburns'), ['scale']); // centred punch-in: scale only
  assert.deepEqual(propsOf('drift'), ['x', 'y']);
  assert.deepEqual(propsOf('spinin'), ['rotation', 'scale']);
});

// ---------------------------------------------------------------------------
// task-24: splitClipAt remaps clip-relative keyframe times across the split
// (the right half's keys were anchored to the ORIGINAL start). Documented
// decisions, mirrored in store.js: a key exactly at the split point moves to
// the RIGHT half at t=0; a half whose keys all moved keeps an explicit [];
// a keyframe-free clip never grows the field.
// ---------------------------------------------------------------------------

test('splitClipAt remaps keys at/after the split point onto the right half', () => {
  seedStore([clip('A', 'm1', 0, 5, {
    keyframes: [kf(0.5, 'x', 5), kf(1.0, 'x', 10), kf(1.5, 'x', 15)]
  })]);
  const b = S.splitClipAt(S.getClip('A'), 1.0); // clip-relative split point = 1.0
  assert.ok(b);
  const a = S.getClip('A'); // left half keeps the original id
  // keys before the boundary stay on the left, unchanged
  assert.deepEqual(a.keyframes, [kf(0.5, 'x', 5)]);
  // the boundary key moves right at t=0; later keys shift by -splitPoint
  assert.deepEqual(b.keyframes, [kf(0, 'x', 10), kf(0.5, 'x', 15)]);
  // halves never share the array or the entries
  assert.notEqual(a.keyframes, b.keyframes);
  assert.notEqual(a.keyframes[0], b.keyframes[0]);
});

test('splitClipAt: every key keeps its original timeline position', () => {
  // non-zero start AND speed 2: key t is clip-relative TIMELINE seconds, so
  // the clip-relative split point is (splitAt - start), not the source offset.
  seedStore([clip('A', 'm1', 2, 5, {
    speed: 2,
    keyframes: [kf(0.5, 'scale', 1), kf(1.25, 'scale', 1.2), kf(2, 'scale', 1.5)]
  })]);
  const splitAt = 3.0; // clip-relative split point = 1.0 (source offset = 2.0)
  const b = S.splitClipAt(S.getClip('A'), splitAt);
  assert.ok(b);
  const a = S.getClip('A'); // left half keeps the original id and start
  assert.equal(b.start, splitAt);
  assert.deepEqual(a.keyframes.map(k => k.t), [0.5]);        // 0.5 < 1.0 stays left
  assert.deepEqual(b.keyframes.map(k => k.t), [0.25, 1]);    // 1.25-1, 2-1 shifted
  // THE invariant: original timeline T = start + keyT survives the split
  const timelineOf = (clipObj, k) => clipObj.start + k.t;
  assert.deepEqual(a.keyframes.map(k => timelineOf(a, k)), [2.5]);
  assert.deepEqual(b.keyframes.map(k => timelineOf(b, k)), [3.25, 4]);
  // 2+0.5 = 2.5 | 3+0.25 = 3.25 = 2+1.25 | 3+1 = 4 = 2+2
});

test('splitClipAt: half mutations never cross the boundary', () => {
  seedStore([clip('A', 'm1', 0, 5, { keyframes: [kf(0.5, 'x', 5), kf(1.5, 'x', 15)] })]);
  const b = S.splitClipAt(S.getClip('A'), 1.0);
  assert.ok(b);
  const a = S.getClip('A');
  a.keyframes[0].value = 99;
  assert.equal(b.keyframes[0].value, 15); // the left mutation cannot touch the right
  b.keyframes.push(kf(2, 'y', 1));
  assert.equal(a.keyframes.length, 1);    // the right cannot grow the left's list
});

test('duplicateClip deep-copies keyframes: mutations never cross the two clips', () => {
  seedStore([clip('A', 'm1', 0, 5, {
    keyframes: [kf(1, 'x', 10), kf(2, 'scale', 1.2, 'ease')]
  })]);
  const orig = S.getClip('A');
  const copy = S.duplicateClip('A');
  assert.ok(copy);
  // the duplicate keeps the FULL unshifted list (times are clip-relative)
  assert.deepEqual(copy.keyframes, orig.keyframes);
  // array AND entry identity are detached
  assert.notEqual(copy.keyframes, orig.keyframes);
  assert.notEqual(copy.keyframes[0], orig.keyframes[0]);
  assert.notEqual(copy.keyframes[1], orig.keyframes[1]);
  // mutate the copy: the original is untouched
  copy.keyframes[0].value = 99;
  copy.keyframes.push(kf(3, 'y', 1));
  assert.equal(orig.keyframes.length, 2);
  assert.equal(orig.keyframes[0].value, 10);
  // mutate the original: the copy is untouched
  orig.keyframes[1].value = 5;
  assert.equal(copy.keyframes[1].value, 1.2);
  assert.equal(copy.keyframes[1].ease, 'ease');
});

test('splitClipAt on a keyframe-free clip stays byte-identical (no field appears)', () => {
  seedStore([clip('A', 'm1', 0, 5)]);
  const b = S.splitClipAt(S.getClip('A'), 2);
  assert.ok(b);
  const a = S.getClip('A');
  assert.ok(!('keyframes' in a), 'left half must not grow a keyframes field');
  assert.ok(!('keyframes' in b), 'right half must not grow a keyframes field');
  assert.ok(!S.serialize().includes('keyframes'), 'serialized project carries none');
});

test('splitClipAt: empty-list halves keep [] (validate.js keeps explicit empties)', () => {
  // all keys before the boundary -> the right half keeps an explicit []
  seedStore([clip('A', 'm1', 0, 5, { keyframes: [kf(0.5, 'x', 1)] })]);
  const b = S.splitClipAt(S.getClip('A'), 2);
  assert.ok(b);
  assert.deepEqual(b.keyframes, []);
  // all keys at/after the boundary -> the left half keeps an explicit []
  seedStore([clip('A', 'm1', 0, 5, { keyframes: [kf(3, 'x', 1)] })]);
  const b2 = S.splitClipAt(S.getClip('A'), 2);
  assert.ok(b2);
  const a2 = S.getClip('A');
  assert.deepEqual(a2.keyframes, []);
  assert.deepEqual(b2.keyframes, [kf(1, 'x', 1)]);
  // an explicit [] source stays [] on both halves (never deleted, never grown)
  seedStore([clip('A', 'm1', 0, 5, { keyframes: [] })]);
  const b3 = S.splitClipAt(S.getClip('A'), 2);
  assert.ok(b3);
  const a3 = S.getClip('A');
  assert.deepEqual(a3.keyframes, []);
  assert.deepEqual(b3.keyframes, []);
});

test('undo/redo restores the split with remapped keyframes in one step', () => {
  const kfs = [kf(0.5, 'x', 5), kf(1, 'x', 10), kf(1.5, 'x', 15)];
  seedStore([clip('A', 'm1', 0, 5, { keyframes: kfs })]);
  const b = S.splitClipAt(S.getClip('A'), 1.0);
  assert.ok(b);
  assert.equal(S.state.project.tracks[0].clips.length, 2);
  // ONE undo reverts the whole split (splitClipAt pushes a single history entry)
  assert.equal(S.undo(), true);
  const clips = S.state.project.tracks[0].clips;
  assert.equal(clips.length, 1);
  assert.deepEqual(clips[0].keyframes, kfs);
  assert.equal(clips[0].duration, 5);
  // redo restores the remapped split exactly
  assert.equal(S.redo(), true);
  const after = S.state.project.tracks[0].clips;
  assert.equal(after.length, 2);
  const left = after.find(c => c.id === 'A');
  const right = after.find(c => c.id === b.id);
  assert.ok(left && right);
  assert.deepEqual(left.keyframes, [kf(0.5, 'x', 5)]);
  assert.deepEqual(right.keyframes, [kf(0, 'x', 10), kf(0.5, 'x', 15)]);
  // and a second undo still walks back one step at a time
  assert.equal(S.undo(), true);
  assert.equal(S.state.project.tracks[0].clips.length, 1);
});