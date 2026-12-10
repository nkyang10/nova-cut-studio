// tests/kinetictext.test.mjs - Sprint 77A (task-129) Kinetic Typography engine.
// Hermetic core: registry, normalize, drawtext/canvas generators, typewriter/
// stagger step builders, determinism, purity, junk tolerance, legacy
// byte-stability vs a local mirror of exporter.js animationExprs (lines
// 614-641), and a tiny ffmpeg-expression evaluator that cross-checks the
// GENERATED expressions against kineticStateAt() numerically (the same
// discipline as keyframes.test.mjs). The bottom section runs REAL renders
// against the bundled ffmpeg-static 6.1.1 (skip-guarded like chroma/color/
// scenes): every generated expression must actually render, and the
// measured behavior must match the spec. UNREGISTERED - run via
// `node --test tests/kinetictext.test.mjs`; the lead registers after the wave.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { core, FFMPEG } from './helpers.mjs';

const K = await core('kinetictext');
const U = await core('util');

// ---------------------------------------------------------------------------
// A tiny ffmpeg-expression evaluator for the SUBSET kinetictext.js emits
// (numbers, `t`, + - * / unary-, parens, min/max/pow/sin/cos/if/lt/gt/gte/
// between). Placeholders (CENTER_X/CENTER_Y) resolve through `vars`. pow()
// with a negative base THROWS here: the engine must keep every pow base >= 0
// (the Q = max(0,1-p) form) so no expression depends on C-pow quirks.
// ---------------------------------------------------------------------------
const FN_ARITY = { min: 2, max: 2, pow: 2, sin: 1, cos: 1, if: 3, lt: 2, gt: 2, gte: 2, lte: 2, eq: 2, between: 3 };
function evalExpr(src, tValue, vars = {}) {
  let i = 0;
  const n = src.length;
  const ws = () => { while (i < n && (src[i] === ' ' || src[i] === '\t')) i++; };
  function applyFn(name, args) {
    const need = FN_ARITY[name];
    if (need === undefined) throw new Error(`unknown function ${name}`);
    if (args.length !== need) throw new Error(`${name}() with ${args.length} args (needs ${need})`);
    switch (name) {
      case 'min': return Math.min(args[0], args[1]);
      case 'max': return Math.max(args[0], args[1]);
      case 'pow':
        if (args[0] < 0) throw new Error(`pow() base ${args[0]} < 0 - engine must keep bases >= 0`);
        return Math.pow(args[0], args[1]);
      case 'sin': return Math.sin(args[0]);
      case 'cos': return Math.cos(args[0]);
      case 'if': return args[0] ? args[1] : args[2];
      case 'lt': return args[0] < args[1] ? 1 : 0;
      case 'gt': return args[0] > args[1] ? 1 : 0;
      case 'gte': return args[0] >= args[1] ? 1 : 0;
      case 'lte': return args[0] <= args[1] ? 1 : 0;
      case 'eq': return args[0] === args[1] ? 1 : 0;
      case 'between': return (args[1] <= args[0] && args[0] <= args[2]) ? 1 : 0;
      default: throw new Error(`unreachable ${name}`);
    }
  }
  function primary() {
    ws();
    if (src[i] === '(') { i++; const v = parseExpr(); ws(); if (src[i] !== ')') throw new Error(`expected ) at ${i}`); i++; return v; }
    if (src[i] === '-') { i++; return -primary(); }
    if (src[i] === '+') { i++; return primary(); }
    const fnm = /^([A-Za-z_][A-Za-z0-9_]*)\(/.exec(src.slice(i));
    if (fnm) {
      const name = fnm[1];
      i += fnm[0].length;
      const args = [parseExpr()];
      ws();
      while (src[i] === ',') { i++; args.push(parseExpr()); ws(); }
      if (src[i] !== ')') throw new Error(`expected ) after args at ${i}`);
      i++;
      return applyFn(name, args);
    }
    const varm = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (varm) {
      const name = varm[0];
      if (name === 't') { i += name.length; return tValue; }
      if (Object.prototype.hasOwnProperty.call(vars, name)) { i += name.length; return vars[name]; }
      throw new Error(`unknown variable ${name} at ${i}`);
    }
    const num = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (!num) throw new Error(`unexpected token at ${i}: ${src.slice(i, i + 16)}`);
    i += num[0].length;
    return parseFloat(num[0]);
  }
  function term() {
    let v = primary();
    ws();
    while (src[i] === '*' || src[i] === '/') {
      const op = src[i++]; ws();
      const r = primary();
      v = op === '*' ? v * r : v / r;
      ws();
    }
    return v;
  }
  function parseExpr() {
    let v = term();
    ws();
    while (src[i] === '+' || src[i] === '-') {
      const op = src[i++]; ws();
      const r = term();
      v = op === '+' ? v + r : v - r;
      ws();
    }
    return v;
  }
  const v = parseExpr();
  ws();
  if (i !== n) throw new Error(`trailing input at ${i}: ${src.slice(i, i + 16)}`);
  return v;
}

// Local mirror of exporter.js animationExprs() (lines 614-641, READ-ONLY
// substrate) - the legacy byte-stability reference. Kept verbatim so the
// comparison below is against the shipped expression strings, not a
// re-derivation.
const round3 = (n) => Math.round(n * 1000) / 1000;
function legacyAnimationExprs(anim, entrance, dur) {
  const e = Math.max(0.16, Math.min(1.2, Number(entrance) || 0.4));
  const d = Math.max(0.2, Number(dur) || 1);
  const fadeOut = Math.min(e, d / 2);
  const alphaIn = `max(0,t/${round3(e)})`;
  const alphaOut = `max(0,(${round3(d)}-t)/${round3(fadeOut)})`;
  const alphaAll = `min(1,min(${alphaIn},${alphaOut}))`;
  if (anim === 'pop') {
    return { alpha: alphaAll, y: `CENTER_Y+46*pow(max(0,1-min(1,t/${round3(e)})),2)` };
  }
  if (anim === 'slideup') {
    return { alpha: alphaAll, y: `CENTER_Y+70*max(0,1-min(1,t/${round3(e)}))` };
  }
  if (anim === 'none') return { alpha: null, y: null };
  return { alpha: alphaAll, y: null }; // fade
}

const IDS = K.KINETIC_ANIMATIONS.map(a => a.id);
const LEGACY = ['none', 'fade', 'pop', 'slideup'];
const SAMPLE_T = [0, 0.05, 0.13, 0.28, 0.42, 0.56, 0.8, 1.1, 1.5, 1.71, 1.95, 1.999];
const VARS = { CENTER_X: 960, CENTER_Y: 540 };

// ---------------------------------------------------------------------------
// 1. registry
// ---------------------------------------------------------------------------

test('registry: extended beyond the legacy set, ids+labels unique, frozen', () => {
  assert.ok(IDS.length >= 16, `expected an extended registry, got ${IDS.length}`);
  for (const id of LEGACY) assert.ok(IDS.includes(id), `legacy id ${id} must survive`);
  assert.equal(new Set(IDS).size, IDS.length, 'ids unique');
  const labels = K.KINETIC_ANIMATIONS.map(a => a.label);
  assert.equal(new Set(labels).size, labels.length, 'labels unique');
  // every id has a family + kind, and kind matches the entry table
  for (const a of K.KINETIC_ANIMATIONS) {
    assert.ok(typeof a.id === 'string' && typeof a.label === 'string');
    assert.ok(['legacy', 'move', 'hard', 'osc', 'scale', 'exit', 'steps'].includes(a.family), `family ${a.family}`);
    assert.ok(a.kind === 'single' || a.kind === 'steps');
  }
  // deep-frozen: mutation throws in strict mode (ESM)
  assert.throws(() => { K.KINETIC_ANIMATIONS.push({ id: 'x' }); }, TypeError);
  assert.throws(() => { K.KINETIC_ANIMATIONS[0].id = 'y'; }, TypeError);
  assert.throws(() => { K.KINETIC_DEFAULTS.entrance = 9; }, TypeError);
  assert.throws(() => { K.KINETIC_LEGACY_IDS.push('x'); }, TypeError);
});

test('kineticAnimIds(): fresh array each call, superset of util TITLE_ANIM_IDS', async () => {
  const U2 = await core('util');
  const a = K.kineticAnimIds();
  const b = K.kineticAnimIds();
  assert.notEqual(a, b, 'fresh array each call');
  assert.deepEqual(a, IDS);
  for (const id of U2.TITLE_ANIM_IDS) assert.ok(a.includes(id), `legacy ${id} present`);
});

test('engine module is dependency-free (no node:, no require, no DOM)', () => {
  const src = fs.readFileSync(new URL('../renderer/js/kinetictext.js', import.meta.url), 'utf8');
  assert.ok(!/child_process|from 'node:|require\(|document\.|globalThis|window\.(requestAnimationFrame|addEventListener|devicePixelRatio)/.test(src),
    'kinetictext.js must stay pure');
  assert.ok(!/^\s*import\s/m.test(src), 'kinetictext.js must not import anything (self-contained)');
});

// ---------------------------------------------------------------------------
// 2. normalizeKineticSpec
// ---------------------------------------------------------------------------

test('normalizeKineticSpec: bare id string + object specs, fresh objects', () => {
  const a = K.normalizeKineticSpec('slideleft');
  assert.equal(a.id, 'slideleft');
  assert.equal(a.entrance, Math.min(0.8, Math.max(0.22, 1 * 0.28)), 'default entrance derives from default duration');
  assert.equal(a.duration, 1);
  assert.equal(a.exit, 'fade');
  const b = K.normalizeKineticSpec({ animation: 'typewriter', duration: 3, entrance: 0.5, exit: 'hold', stagger: 0.2, typeDuration: 1.4 });
  assert.deepEqual(
    [b.id, b.duration, b.entrance, b.exit, b.stagger, b.typeDuration],
    ['typewriter', 3, 0.5, 'hold', 0.2, 1.4]
  );
  // id alias
  assert.equal(K.normalizeKineticSpec({ id: 'bounce' }).id, 'bounce');
});

test('normalizeKineticSpec: default entrance mirrors titleFilter (dur*0.28 clamped)', () => {
  assert.equal(K.normalizeKineticSpec({ animation: 'fade', duration: 2 }).entrance, 0.56);
  assert.equal(K.normalizeKineticSpec({ animation: 'fade', duration: 0.5 }).entrance, 0.22);
  assert.equal(K.normalizeKineticSpec({ animation: 'fade', duration: 10 }).entrance, 0.8);
});

test('normalizeKineticSpec: clamps + repairs junk with warnings, never throws', () => {
  const warns = [];
  const w = (m) => warns.push(m);
  const a = K.normalizeKineticSpec({ animation: 'fade', entrance: 5, duration: 0.01, exit: 'whoosh', stagger: 'x', typeDuration: -2 }, w);
  assert.equal(a.entrance, 1.2, 'entrance clamped to animationExprs ceiling');
  assert.equal(a.duration, 0.2, 'duration floored');
  assert.equal(a.exit, 'fade');
  assert.equal(a.stagger, 0.12, 'junk stagger -> default');
  assert.equal(a.typeDuration, null);
  assert.ok(warns.length >= 4, `expected warnings, got ${JSON.stringify(warns)}`);
  // unknown id -> fade + warning
  const w2 = [];
  const b = K.normalizeKineticSpec({ animation: 'definitely-not-kinetic' }, (m) => w2.push(m));
  assert.equal(b.id, 'fade');
  assert.ok(w2.some(m => /unknown kinetic animation/.test(m)));
  // junk scalars
  for (const junk of [null, undefined, 42, true, [], () => {}]) {
    const w3 = [];
    const r = K.normalizeKineticSpec(junk, (m) => w3.push(m));
    assert.equal(r.id, 'fade', `junk ${String(junk)} -> fade`);
    assert.ok(w3.length >= 1, `junk ${String(junk)} warns`);
  }
  // empty string id warns (unknown), not silently
  const w4 = [];
  assert.equal(K.normalizeKineticSpec('', (m) => w4.push(m)).id, 'fade');
  assert.ok(w4.length >= 1);
});

test('normalizeKineticSpec: frozen input purity (never mutates, never throws)', () => {
  const frozen = Object.freeze({ animation: 'scalebounce', entrance: 0.5, duration: 2, exit: 'hold', stagger: 0.1, typeDuration: null });
  const before = JSON.stringify(frozen);
  const r = K.normalizeKineticSpec(frozen);
  assert.equal(JSON.stringify(frozen), before, 'input untouched');
  assert.notEqual(r, frozen);
  assert.equal(r.id, 'scalebounce');
});

// ---------------------------------------------------------------------------
// 3. legacy byte-stability (none/fade/pop/slideup unchanged)
// ---------------------------------------------------------------------------

test('legacy byte-stability: generated alpha/y strings equal exporter animationExprs verbatim', () => {
  const pairs = [[0.4, 2], [0.56, 2], [0.22, 0.5], [0.8, 4], [0.373, 1.7], [0.16, 0.2], [1.2, 3], [0.3, 0.9]];
  for (const [entrance, duration] of pairs) {
    for (const id of LEGACY) {
      const gen = K.animationSpecToDrawtext({ animation: id, entrance, duration }, { width: 320, height: 180, fontSize: 40 });
      const legacy = legacyAnimationExprs(id, entrance, duration);
      assert.equal(gen.alpha, legacy.alpha, `${id} @ e=${entrance} d=${duration} alpha`);
      assert.equal(gen.y, legacy.y, `${id} @ e=${entrance} d=${duration} y`);
      assert.equal(gen.x, null, `${id} keeps the exporter's static numeric x`);
      assert.equal(gen.fontsize, null, `${id} keeps the exporter's static fontsize`);
      assert.deepEqual(gen.warnings, []);
    }
  }
  // default-entrance path too: normalize -> generator must match the exporter
  // titleFilter pipeline (entrance = min(0.8, max(0.22, dur*0.28)))
  for (const id of LEGACY) {
    const spec = { animation: id, duration: 2.5 };
    const norm = K.normalizeKineticSpec(spec);
    const gen = K.animationSpecToDrawtext(spec);
    const legacy = legacyAnimationExprs(id, norm.entrance, 2.5);
    assert.equal(gen.alpha, legacy.alpha, `${id} default-entrance alpha`);
    assert.equal(gen.y, legacy.y, `${id} default-entrance y`);
  }
});

// ---------------------------------------------------------------------------
// 4. animationSpecToDrawtext shapes
// ---------------------------------------------------------------------------

test('drawtext shapes: every id yields parseable expressions (or nulls) + correct fields', () => {
  for (const id of IDS) {
    const gen = K.animationSpecToDrawtext({ animation: id, entrance: 0.56, duration: 2 }, { width: 1920, height: 1080, fontSize: 64 });
    assert.equal(gen.id, id);
    assert.ok(Array.isArray(gen.warnings));
    const entry = K.KINETIC_ANIMATIONS.find(a => a.id === id);
    assert.equal(gen.kind, entry.kind, `${id} kind`);
    if (entry.kind === 'single') {
      for (const key of ['alpha', 'x', 'y', 'fontsize']) {
        const v = gen[key];
        if (v == null) continue;
        assert.equal(typeof v, 'string', `${id}.${key}`);
        // parseable at every sample time, pow bases >= 0 enforced by evaluator
        for (const t of SAMPLE_T) evalExpr(v, t, VARS);
      }
      // at least one animated channel (none is the static exception)
      if (id !== 'none') {
        assert.ok(gen.alpha != null || gen.x != null || gen.y != null || gen.fontsize != null, `${id} animates something`);
      }
      // horizontal moves carry CENTER_X, vertical carry CENTER_Y
      if (['slideleft', 'slideright', 'wipeleft', 'wiperight'].includes(id)) {
        assert.ok(gen.x && gen.x.includes('CENTER_X'), `${id} x placeholder`);
      }
      if (['pop', 'slideup', 'slidown', 'wipeup', 'wipedown', 'bounce'].includes(id)) {
        assert.ok(gen.y && gen.y.includes('CENTER_Y'), `${id} y placeholder`);
      }
      if (['scalebounce', 'zoomin'].includes(id)) {
        assert.ok(gen.fontsize && gen.fontsize.startsWith('max(2,'), `${id} fontsize expr with floor`);
      }
    } else {
      assert.ok(gen.steps, `${id} carries steps metadata`);
      if (id === 'typewriter') {
        assert.ok(gen.steps.typeDuration >= 0.2 && gen.steps.typeDuration <= 8);
        assert.equal(gen.steps.maxSteps, 80);
      } else {
        assert.ok(gen.steps.delay >= 0.02 && gen.steps.delay <= 0.5);
      }
      assert.equal(gen.alpha, null);
      assert.equal(gen.x, null);
      assert.equal(gen.y, null);
    }
  }
});

test('drawtext shapes: exit hold drops the exit ramp; fadeout is exit-only', () => {
  const hold = K.animationSpecToDrawtext({ animation: 'slidown', entrance: 0.5, duration: 2, exit: 'hold' });
  assert.ok(hold.alpha.startsWith('min(1,max(0,t/0.5))'), `hold alpha has no exit ramp: ${hold.alpha}`);
  const fade = K.animationSpecToDrawtext({ animation: 'slidown', entrance: 0.5, duration: 2 });
  assert.ok(fade.alpha.includes('2-t'), 'fade exit ramp present');
  // fadeOut = min(entrance, duration/2) = min(0.5, 1) = 0.5 (exporter form)
  const out = K.animationSpecToDrawtext({ animation: 'fadeout', entrance: 0.5, duration: 2 });
  assert.equal(out.alpha, 'min(1,max(0,(2-t)/0.5))', `fadeout alpha: ${out.alpha}`);
  assert.equal(out.x, null);
  assert.equal(out.y, null);
});

test('drawtext shapes: junk spec falls back to fade with warnings, never throws', () => {
  for (const junk of [null, undefined, 42, '', { animation: 'nope' }, { animation: 'fade', entrance: 'x', duration: -5 }]) {
    const gen = K.animationSpecToDrawtext(junk);
    assert.equal(gen.id, 'fade');
    assert.ok(gen.warnings.length >= 1, `junk ${String(junk)} warns`);
    assert.ok(typeof gen.alpha === 'string' && gen.alpha.includes('min(1,min('));
  }
  // junk opts fall back to defaults
  const gen = K.animationSpecToDrawtext('slideleft', { width: 'abc', height: null, fontSize: -3 });
  assert.ok(gen.x.includes('CENTER_X+1920*'), `width fallback: ${gen.x}`);
});

// ---------------------------------------------------------------------------
// 5. typewriterSteps / staggerSteps
// ---------------------------------------------------------------------------

test('typewriterSteps: prefixes grow, windows are contiguous, last step holds', () => {
  const tw = K.typewriterSteps('HEY', { animation: 'typewriter', duration: 2, typeDuration: 1.2 });
  assert.equal(tw.steps.length, 3);
  assert.deepEqual(tw.steps.map(s => s.text), ['H', 'HE', 'HEY']);
  assert.equal(tw.stepDuration, 0.4);
  for (const t of SAMPLE_T) {
    evalExpr(tw.steps[0].alpha, t);
    evalExpr(tw.steps[0].enable, t);
  }
  // windows tile [0, 0.4), [0.4, 0.8), [0.8, inf)
  assert.equal(evalExpr(tw.steps[0].enable, 0.2), 1);
  assert.equal(evalExpr(tw.steps[0].enable, 0.5), 0);
  assert.equal(evalExpr(tw.steps[1].enable, 0.5), 1);
  assert.equal(evalExpr(tw.steps[2].enable, 1.5), 1);
  assert.equal(evalExpr(tw.steps[2].enable, 0.5), 0);
  // alpha is the exit ramp only (entrance IS the typing)
  assert.equal(evalExpr(tw.steps[0].alpha, 0.1), 1);
  assert.ok(evalExpr(tw.steps[0].alpha, 1.95) < 0.5);
  // static base passthrough
  const tw2 = K.typewriterSteps('AB', { animation: 'typewriter' }, { x: '10-text_w/2', y: '90-text_h/2', fontSize: 32 });
  assert.equal(tw2.steps[0].x, '10-text_w/2');
  assert.equal(tw2.steps[0].y, '90-text_h/2');
  assert.equal(tw2.steps[0].fontSize, 32);
});

test('typewriterSteps: long text chunks to <= 80 steps with a warning; junk text safe', () => {
  const long = 'x'.repeat(200);
  const tw = K.typewriterSteps(long, { animation: 'typewriter', duration: 4, typeDuration: 4 });
  assert.ok(tw.steps.length <= 80, `capped steps: ${tw.steps.length}`);
  assert.equal(tw.steps[tw.steps.length - 1].text, long, 'last step reveals everything');
  assert.ok(tw.warnings.some(m => /exceed 80 steps/.test(m)));
  assert.equal(tw.steps[0].text.length, 3, `200/80 -> ceil 3 per step: ${tw.steps[0].text.length}`);
  // empty + junk text
  const empty = K.typewriterSteps('', 'typewriter');
  assert.deepEqual(empty.steps, []);
  assert.ok(empty.warnings.some(m => /empty text/.test(m)));
  const junk = K.typewriterSteps(null, { animation: 'nope' });
  assert.deepEqual(junk.steps, []);
  assert.ok(junk.warnings.length >= 2, 'empty text + unknown id warn');
});

test('staggerSteps: per-unit delayed alpha ramps + monotonic heuristic dx', () => {
  const st = K.staggerSteps(['Alpha', 'beta', 'gamma!'], { animation: 'wordstagger', duration: 3, stagger: 0.25 }, { fontSize: 32 });
  assert.equal(st.delay, 0.25);
  assert.equal(st.steps.length, 3);
  assert.deepEqual(st.steps.map(s => s.text), ['Alpha', 'beta', 'gamma!']);
  for (let i = 0; i < 3; i++) {
    assert.ok(st.steps[i].dx >= 0);
    if (i > 0) assert.ok(st.steps[i].dx > st.steps[i - 1].dx, 'dx monotonic');
    for (const t of SAMPLE_T) evalExpr(st.steps[i].alpha, t);
    // unit i is invisible just before its own delay and visible late
    assert.equal(evalExpr(st.steps[i].alpha, i * 0.25 - 0.05), 0, `unit ${i} dark before its delay`);
    assert.ok(evalExpr(st.steps[i].alpha, 2.0) > 0.9, `unit ${i} visible late`);
  }
  // dx heuristic: 0.55*32/char advance + 0.3*32 gap ('Alpha' = 5 chars)
  assert.ok(Math.abs(st.steps[1].dx - (5 * 0.55 * 32 + 0.3 * 32)) < 1e-9, `dx1: ${st.steps[1].dx}`);
  // junk units dropped with warning; empty list warns
  const junk = K.staggerSteps(['ok', 42, null, 'fine'], 'wordstagger', {});
  assert.equal(junk.steps.length, 2);
  assert.ok(junk.warnings.some(m => /non-string units/.test(m)));
  const empty = K.staggerSteps('not an array', 'wordstagger');
  assert.deepEqual(empty.steps, []);
  assert.ok(empty.warnings.some(m => /no units/.test(m)));
  // outlasting stagger warns
  const slow = K.staggerSteps(['a', 'b', 'c', 'd', 'e'], { animation: 'linestagger', duration: 1, stagger: 0.5 });
  assert.ok(slow.warnings.some(m => /outlasts/.test(m)));
});

// ---------------------------------------------------------------------------
// 6. canvas mirror + kineticStateAt
// ---------------------------------------------------------------------------

test('animationSpecToCanvas: descriptor mirrors the drawtext families', () => {
  const c1 = K.animationSpecToCanvas('none');
  assert.equal(c1.type, 'static');
  const c2 = K.animationSpecToCanvas({ animation: 'slideleft', duration: 2 }, { width: 1280 });
  assert.equal(c2.dx, 1280, 'edge distance uses opts.width');
  assert.equal(c2.kind, 'single');
  const c3 = K.animationSpecToCanvas('scalebounce');
  assert.deepEqual(c3.scale, { ease: 'outBack', c1: 1.70158, c3: 2.70158 });
  const c4 = K.animationSpecToCanvas({ animation: 'wordstagger', stagger: 0.3 });
  assert.equal(c4.type, 'stagger');
  assert.equal(c4.delay, 0.3);
  const c5 = K.animationSpecToCanvas('typewriter');
  assert.equal(c5.type, 'typewriter');
  const c6 = K.animationSpecToCanvas({ animation: 'wipeup' });
  assert.equal(c6.type, 'hard');
  assert.equal(c6.dy, 1080);
  // junk tolerant
  const c7 = K.animationSpecToCanvas(42);
  assert.equal(c7.id, 'fade');
  assert.ok(c7.warnings.length >= 1);
});

test('kineticStateAt: legacy mirrors preview entranceProgress math (46/70 offsets)', () => {
  // preview.js entranceProgress(): p = clamp((t-start)/entrance,0,1),
  // alpha = min(1,min(p,out)), pop dy = 46*(1-p)^2, slideup dy = 70*(1-p).
  const spec = { animation: 'pop', entrance: 0.56, duration: 2 };
  const e = 0.56, d = 2, fo = Math.min(e, d / 2);
  for (const t of SAMPLE_T) {
    const p = Math.max(0, Math.min(1, t / e));
    const out = Math.max(0, Math.min(1, (d - t) / fo));
    const st = K.kineticStateAt(spec, t);
    assert.ok(Math.abs(st.alpha - Math.min(1, Math.min(p, out))) < 1e-12, `pop alpha @${t}`);
    assert.ok(Math.abs(st.dy - 46 * Math.pow(Math.max(0, 1 - p), 2)) < 1e-12, `pop dy @${t}`);
  }
  const su = K.kineticStateAt({ animation: 'slideup', entrance: 0.56, duration: 2 }, 0.28);
  assert.ok(Math.abs(su.dy - 35) < 1e-12, `slideup half-way dy: ${su.dy}`);
  // exit hold: no out ramp
  const hold = K.kineticStateAt({ animation: 'fade', entrance: 0.5, duration: 2, exit: 'hold' }, 1.9);
  assert.equal(hold.alpha, 1);
});

test('kineticStateAt: deterministic, pure, junk-tolerant', () => {
  const spec = Object.freeze({ animation: 'bounce', entrance: 0.5, duration: 2 });
  const a = K.kineticStateAt(spec, 0.37);
  const b = K.kineticStateAt(spec, 0.37);
  assert.deepEqual(a, b, 'deterministic');
  assert.deepEqual(K.kineticStateAt(spec, NaN), K.kineticStateAt(spec, 0), 'NaN t -> 0');
  const junkState = K.kineticStateAt(null, 0.2);
  assert.ok(junkState.alpha > 0 && junkState.alpha < 1, `junk spec -> fade envelope: ${junkState.alpha}`);
  // fade at t=1 with d=1: envelope min(1, 1/0.28, (1-1)/0.14)=0
  assert.equal(K.kineticStateAt('fade', 1).alpha, 0);
  assert.equal(K.kineticStateAt('none', 5).alpha, 1);
});

// ---------------------------------------------------------------------------
// 7. cross-consistency: generated expressions == kineticStateAt (numeric)
// ---------------------------------------------------------------------------

test('cross-consistency: every single-filter expression equals the canvas mirror at sampled times', () => {
  const spec = { animation: null, entrance: 0.56, duration: 2 };
  for (const id of IDS) {
    const entry = K.KINETIC_ANIMATIONS.find(a => a.id === id);
    if (entry.kind !== 'single') continue;
    spec.animation = id;
    const gen = K.animationSpecToDrawtext(spec, { width: 1920, height: 1080, fontSize: 64 });
    for (const t of SAMPLE_T) {
      const st = K.kineticStateAt(spec, t, { fontSize: 64 });
      if (gen.alpha != null) {
        assert.ok(Math.abs(evalExpr(gen.alpha, t, VARS) - st.alpha) < 1e-9, `${id} alpha @${t}: expr vs mirror`);
      } else {
        assert.equal(st.alpha, 1, `${id} no alpha expr -> mirror alpha 1`);
      }
      if (gen.x != null) {
        assert.ok(Math.abs(evalExpr(gen.x, t, VARS) - (960 + st.dx)) < 1e-9, `${id} x @${t}`);
      } else assert.equal(st.dx, 0, `${id} no x -> dx 0`);
      if (gen.y != null) {
        assert.ok(Math.abs(evalExpr(gen.y, t, VARS) - (540 + st.dy)) < 1e-9, `${id} y @${t}`);
      } else assert.equal(st.dy, 0, `${id} no y -> dy 0`);
      if (gen.fontsize != null) {
        assert.ok(Math.abs(evalExpr(gen.fontsize, t, VARS) - 64 * st.scale) < 1e-9, `${id} fontsize @${t}`);
      } else assert.equal(st.scale, 1, `${id} no fontsize -> scale 1`);
    }
  }
});

test('cross-consistency: typewriter enable windows match kineticStateAt charCount', () => {
  const text = 'HELLO';
  const spec = { animation: 'typewriter', duration: 2, typeDuration: 1.25 };
  const tw = K.typewriterSteps(text, spec);
  for (const t of [0, 0.24, 0.25, 0.3, 0.6, 1.0, 1.24, 1.5, 2.0]) {
    const st = K.kineticStateAt(spec, t, { charCount: text.length });
    let visibleLen = 0;
    for (const s of tw.steps) {
      if (evalExpr(s.enable, t) === 1) visibleLen = Math.max(visibleLen, s.text.length);
    }
    assert.equal(st.charCount, visibleLen, `charCount @${t}: mirror ${st.charCount} vs steps ${visibleLen}`);
  }
});

test('cross-consistency: stagger unit alphas match kineticStateAt unitAlphas', () => {
  const spec = { animation: 'linestagger', entrance: 0.5, duration: 3, stagger: 0.4 };
  const st = K.staggerSteps(['one', 'two', 'three'], spec);
  for (const t of [0, 0.2, 0.5, 0.9, 1.3, 2.0, 2.9]) {
    const mirror = K.kineticStateAt(spec, t, { unitCount: 3 });
    st.steps.forEach((s, i) => {
      assert.ok(Math.abs(evalExpr(s.alpha, t) - mirror.unitAlphas[i]) < 1e-9, `unit ${i} alpha @${t}`);
    });
  }
});

// ---------------------------------------------------------------------------
// 8. determinism of the generators
// ---------------------------------------------------------------------------

test('determinism: repeated generator calls are deep-equal (no hidden state)', () => {
  const spec = { animation: 'scalebounce', entrance: 0.5, duration: 2 };
  assert.deepEqual(K.animationSpecToDrawtext(spec), K.animationSpecToDrawtext(spec));
  assert.deepEqual(K.animationSpecToCanvas(spec), K.animationSpecToCanvas(spec));
  assert.deepEqual(K.typewriterSteps('ABC', spec), K.typewriterSteps('ABC', spec));
  assert.deepEqual(K.staggerSteps(['a', 'b'], spec), K.staggerSteps(['a', 'b'], spec));
  // frozen inputs stay frozen through every generator
  const frozen = Object.freeze({ animation: 'typewriter', duration: 2, typeDuration: 1 });
  K.animationSpecToDrawtext(frozen);
  K.animationSpecToCanvas(frozen);
  K.typewriterSteps('HI', frozen);
  assert.equal(frozen.animation, 'typewriter');
});

// ---------------------------------------------------------------------------
// 9. REAL ffmpeg smoke (bundled 6.1.1) - every generated shape must render
// ---------------------------------------------------------------------------

const smoke = { skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false };
const SMOKE_DIR = nodePath.join(nodePath.resolve('.'), 'tests', '.tmp', 'kinetictext');
fs.mkdirSync(SMOKE_DIR, { recursive: true });
const FONT_OPT = "fontfile='C\\:/Windows/Fonts/arial.ttf'";

function runFF(args) {
  return spawnSync(FFMPEG, ['-hide_banner', '-y', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
}
function renderTitle(name, filterChain) {
  const out = nodePath.join(SMOKE_DIR, name + '.mp4');
  const r = runFF([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=2',
    '-vf', filterChain, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out
  ]);
  return { r, out };
}
function brightAt(out, frame, tag, thresh = 60) {
  const raw = nodePath.join(SMOKE_DIR, `${tag}-f${frame}.raw`);
  const r = runFF(['-i', out, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
  if (r.status !== 0) return null;
  const buf = fs.readFileSync(raw);
  let c = 0;
  for (let i = 0; i < buf.length; i += 3) if (buf[i] > thresh || buf[i + 1] > thresh || buf[i + 2] > thresh) c++;
  return c;
}
// Build one drawtext filter from a generated single-filter payload. The 320x180
// smoke frame uses CENTER_X=160 / CENTER_Y=90 substitutions (the exporter's
// additive wiring does the same with its real bases).
function singleFilter(gen, { fontSize = 40 } = {}) {
  const parts = [FONT_OPT, 'expansion=none', 'fontcolor=white', "text='HI'"];
  parts.push(gen.fontsize != null ? `fontsize='${gen.fontsize}'` : `fontsize=${fontSize}`);
  if (gen.x != null) parts.push(`x='${gen.x.split('CENTER_X').join('160')}'`);
  if (gen.y != null) parts.push(`y='${gen.y.split('CENTER_Y').join('90')}'`);
  if (gen.alpha != null) parts.push(`alpha='${gen.alpha}'`);
  return 'drawtext=' + parts.join(':');
}
const SMOKE_OPTS = { width: 320, height: 180, fontSize: 40 };
const SMOKE_SPEC = { entrance: 0.56, duration: 2 };
function renderSingle(id) {
  const gen = K.animationSpecToDrawtext({ animation: id, ...SMOKE_SPEC }, SMOKE_OPTS);
  return renderTitle(`single-${id}`, singleFilter(gen));
}

test('real ffmpeg: drawtext help exposes alpha/enable/fontsize (build sanity)', smoke, () => {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-h', 'filter=drawtext'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  for (const opt of ['alpha', 'enable', 'fontsize', 'text_align']) {
    assert.ok(r.stdout.includes(opt), `drawtext help mentions ${opt}`);
  }
});

test('real ffmpeg: EVERY single-filter generated expression renders (exit 0)', { ...smoke, timeout: 300000 }, () => {
  const failures = [];
  for (const entry of K.KINETIC_ANIMATIONS) {
    if (entry.kind !== 'single') continue;
    const { r } = renderSingle(entry.id);
    if (r.status !== 0) failures.push(`${entry.id}: exit ${r.status} ${String(r.stderr).slice(-200)}`);
  }
  assert.deepEqual(failures, [], `generated expressions must render: ${failures.join(' | ')}`);
});

test('real ffmpeg: fadeout is bright early / dark late', { ...smoke, timeout: 120000 }, () => {
  const { r, out } = renderSingle('fadeout');
  assert.equal(r.status, 0);
  // fadeOut = min(0.56, 1) = 0.56: f3 (t=0.1) alpha ~1; f58 (t=1.93)
  // alpha ~0.12 -> below the bright threshold.
  const early = brightAt(out, 3, 'fo');
  const late = brightAt(out, 58, 'fo');
  assert.ok(early !== null && late !== null && early > 100 && late < 10, `fadeout envelope: early=${early} late=${late}`);
});

test('real ffmpeg: flicker oscillates (sine trough vs peak)', { ...smoke, timeout: 120000 }, () => {
  const { r, out } = renderSingle('flicker');
  assert.equal(r.status, 0);
  // 0.55+0.45*sin(30t): trough near t=1.0 (sin 30 ~ -0.99 -> alpha ~0.1),
  // peak near t=1.1 (sin 33 ~ +1.0 -> alpha ~1.0).
  const trough = brightAt(out, 30, 'fl-trough');
  const peak = brightAt(out, 33, 'fl-peak');
  assert.ok(trough !== null && peak !== null && peak > 100 && trough < 10, `flicker oscillation: trough=${trough} peak=${peak}`);
});

test('real ffmpeg: slideleft actually moves (off-frame early, visible late)', { ...smoke, timeout: 120000 }, () => {
  const { r, out } = renderSingle('slideleft');
  assert.equal(r.status, 0);
  const early = brightAt(out, 1, 'sl');   // t=0.03: x = 160+320*0.94 -> off-frame right
  const late = brightAt(out, 40, 'sl');   // t=1.33: settled at CENTER_X
  assert.ok(early !== null && late !== null && late > 100 && early < 20, `slide motion: early=${early} late=${late}`);
});

test('real ffmpeg: typewriter chain renders growing prefixes', { ...smoke, timeout: 120000 }, () => {
  const tw = K.typewriterSteps('HEY', { animation: 'typewriter', duration: 2, typeDuration: 1.2 }, {});
  assert.equal(tw.steps.length, 3);
  const parts = tw.steps.map(s => {
    const p = [FONT_OPT, 'expansion=none', 'fontcolor=white', 'fontsize=40',
      `text='${U.escapeDrawtext(s.text)}'`, 'x=20', 'y=90', `enable='${s.enable}'`, `alpha='${s.alpha}'`];
    return 'drawtext=' + p.join(':');
  });
  const { r, out } = renderTitle('typewriter', parts.join(','));
  assert.equal(r.status, 0, String(r.stderr).slice(-300));
  const a = brightAt(out, 5, 'tw');    // "H"
  const b = brightAt(out, 15, 'tw');   // "HE"
  const c = brightAt(out, 30, 'tw');   // "HEY"
  assert.ok(a !== null && b !== null && c !== null && b > a * 1.3 && c > b * 1.3, `prefix growth: H=${a} HE=${b} HEY=${c}`);
});

test('real ffmpeg: stagger chain renders delayed units', { ...smoke, timeout: 120000 }, () => {
  const st = K.staggerSteps(['A', 'BB', 'CCC'], { animation: 'wordstagger', duration: 2, stagger: 0.3 }, { fontSize: 24 });
  const parts = st.steps.map(s => {
    const p = [FONT_OPT, 'expansion=none', 'fontcolor=white', 'fontsize=24',
      `text='${U.escapeDrawtext(s.text)}'`, `x=${20 + s.dx}`, 'y=90', `alpha='${s.alpha}'`];
    // the heuristic dx is approximate on the exporter side by design; at
    // fontsize 24 it still spreads A/BB/CCC wide enough to not overlap.
    return 'drawtext=' + p.join(':');
  });
  const { r, out } = renderTitle('stagger', parts.join(','));
  assert.equal(r.status, 0, String(r.stderr).slice(-300));
  // thresh 30: unit 0 at t=0.17 has alpha ~0.3 (white ~76/255) and counts.
  const early = brightAt(out, 5, 'st', 30);   // only unit 0 ramping
  const late = brightAt(out, 50, 'st', 30);   // all units full
  assert.ok(early !== null && late !== null && late > early * 2, `stagger ramps: early=${early} late=${late}`);
});

test('animationSpecToDrawtext scales the fixed pop/slide offsets with pixelScale', () => {
  const slide = K.animationSpecToDrawtext({ animation: 'slideup', duration: 2 }, { width: 640, height: 360, fontSize: 24, pixelScale: 1 / 3 });
  assert.match(slide.y, /CENTER_Y\+23\.333\*/);
  const pop = K.animationSpecToDrawtext({ animation: 'pop', duration: 2 }, { width: 640, height: 360, fontSize: 24, pixelScale: 0.5 });
  assert.match(pop.y, /CENTER_Y\+23\*pow/);
  const unchanged = K.animationSpecToDrawtext({ animation: 'slideup', duration: 2 }, { width: 640, height: 360, fontSize: 24 });
  assert.match(unchanged.y, /CENTER_Y\+70\*/);
});