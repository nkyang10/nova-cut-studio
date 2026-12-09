// tests/timeline-lod.test.mjs - Sprint 15C timeline LOD (task-35).
//
// timeline.js touches `document`/canvas at import time, so it cannot be loaded
// in Node. Following the marked-block extraction pattern established by
// tests/tts.test.mjs and tests/proxy.test.mjs, we slice the PURE LOD helper
// block out of renderer/js/timeline.js (between its >>> / <<< markers),
// evaluate it, and test the whole policy hermetically:
//   - the tier decision (lodTier) across the threshold matrix,
//   - the per-clip decoration gates (lodClipDetail),
//   - the perf-guard hysteresis state machine (createLodGuard/advanceLodGuard),
//   - purity/determinism of every pure entry point.
//
// DOCUMENTED LIMITATION - paint integration testability: drawClip/drawRuler and
// the timed draw() wrapper need a real 2D canvas + rAF, which Node lacks. The
// paint layer is deliberately thin: it computes one lodTier() decision per
// paint and gates decoration blocks on lodClipDetail() results, so the policy
// lives entirely in the functions tested here. Source-level pins at the bottom
// assert the wiring exists (timed entry, per-paint decision, gates consulted).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT } from './helpers.mjs';

const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'timeline.js'), 'utf8');

const START = '// >>> LOD pure helpers';
const END = '// <<< LOD pure helpers <<<';

function extractLodBlock() {
  const s = src.indexOf(START);
  const e = src.indexOf(END);
  assert.ok(s >= 0, 'timeline.js must carry the marked LOD pure block');
  assert.ok(e > s, 'timeline.js LOD block end marker must follow the start marker');
  assert.strictEqual(src.indexOf(START, s + START.length), -1, 'LOD start marker must be unique');
  assert.strictEqual(src.indexOf(END, e + END.length), -1, 'LOD end marker must be unique');
  return src.slice(s, e);
}

const block = extractLodBlock();
// eslint-disable-next-line no-new-func - test-side extraction, same pattern as tts.test.mjs / proxy.test.mjs
const API = new Function(`${block}\nreturn { LOD, lodTier, lodClipDetail, createLodGuard, advanceLodGuard, lodEffectiveTier };`)();
const { LOD, lodTier, lodClipDetail, createLodGuard, advanceLodGuard, lodEffectiveTier } = API;

// Fast guard opts for the state-machine tests (defaults are pinned separately).
const GOPTS = { budgetMs: 12, degradeAfter: 2, recoverFrames: 5 };
const feed = (samples, start = createLodGuard(), opts = GOPTS) =>
  samples.reduce((g, ms) => advanceLodGuard(g, ms, opts), start);

// ---------------------------------------------------------------------------
// 0. The contract itself: markers, purity of the block, export surface,
//    and the documented threshold table.
// ---------------------------------------------------------------------------

test('LOD pure block exists, is unique, and is DOM-free', () => {
  assert.ok(block.includes('function lodTier'));
  assert.ok(block.includes('function lodClipDetail'));
  assert.ok(block.includes('function createLodGuard'));
  assert.ok(block.includes('function advanceLodGuard'));
  assert.ok(block.includes('function lodEffectiveTier'));
  // The block must stay evaluable without a browser: no DOM, no timers, no IO.
  for (const forbidden of [/\bdocument\b/, /\bwindow\b/, /\bperformance\b/, /\brequestAnimationFrame\b/,
    /\bsetTimeout\b/, /\bfetch\s*\(/, /^\s*import\s/m, /\brequire\s*\(/]) {
    assert.ok(!forbidden.test(block), `LOD pure block must not reference ${forbidden}`);
  }
});

test('timeline.js exports the pure LOD surface', () => {
  const m = /export\s*{([^}]*)}/.exec(src);
  assert.ok(m, 'timeline.js must export the LOD helpers');
  for (const name of ['LOD', 'lodTier', 'lodClipDetail', 'createLodGuard', 'advanceLodGuard', 'lodEffectiveTier']) {
    assert.ok(m[1].includes(name), `export list must include ${name}`);
  }
});

test('threshold constants match the documented table', () => {
  assert.equal(LOD.TITLE_MIN_W, 24);    // < 24px avg width -> no title text (tier 1)
  assert.equal(LOD.THUMB_MIN_W, 8);     // < 8px  avg width -> thumb tiles are slivers (tier 1)
  assert.equal(LOD.FLAT_MIN_W, 4);      // < 4px  avg width -> flat rect (tier 2)
  assert.equal(LOD.KF_KEEP_W, 16);      // tier 2 keeps editing-aid badges when avg width >= 16
  assert.equal(LOD.DENSE_TIER1_COUNT, 400);
  assert.equal(LOD.DENSE_TIER2_COUNT, 1500);
  assert.equal(LOD.DETAIL_ZOOM, 4);
  assert.equal(LOD.PAINT_BUDGET_MS, 12);
  assert.equal(LOD.DEGRADE_AFTER, 2);
  assert.equal(LOD.RECOVER_FRAMES, 90);
  assert.ok(Object.isFrozen(LOD), 'LOD table must be frozen');
});

// ---------------------------------------------------------------------------
// 1. lodTier - the threshold matrix.
// ---------------------------------------------------------------------------

const tier = (visibleClipCount, pxPerClip, extra = {}) =>
  lodTier({ visibleClipCount, pxPerClip, zoom: 1, decorationFlags: {}, ...extra });

test('lodTier: width ladder boundaries +/-1px (low clip count)', () => {
  // FLAT_MIN_W = 4: < 4 -> tier 2, >= 4 -> tier 1
  assert.equal(tier(10, 3), 2);
  assert.equal(tier(10, 4), 1);
  assert.equal(tier(10, 5), 1);
  // THUMB_MIN_W = 8: the 8px cutoff sits INSIDE tier 1 (tier 1 drops thumb
  // tiles outright); it is documented as the physical sliver floor, not a tier
  // boundary - both sides resolve to tier 1.
  assert.equal(tier(10, 7), 1);
  assert.equal(tier(10, 8), 1);
  assert.equal(tier(10, 9), 1);
  // TITLE_MIN_W = 24: < 24 -> tier 1, >= 24 -> tier 0
  assert.equal(tier(10, 23), 1);
  assert.equal(tier(10, 24), 0);
  assert.equal(tier(10, 25), 0);
  // fractional widths behave like their floor side of the boundary
  assert.equal(tier(10, 3.99), 2);
  assert.equal(tier(10, 23.99), 1);
});

test('lodTier: density count boundaries +/-1 (generous widths)', () => {
  // DENSE_TIER1_COUNT = 400 (>= semantics)
  assert.equal(tier(399, 100), 0);
  assert.equal(tier(400, 100), 1);
  assert.equal(tier(401, 100), 1);
  // DENSE_TIER2_COUNT = 1500
  assert.equal(tier(1499, 100), 1);
  assert.equal(tier(1500, 100), 2);
  assert.equal(tier(1501, 100), 2);
});

test('lodTier: required clip counts 0/1/50/500/2000 at generous width', () => {
  assert.equal(tier(0, 500), 0);   // empty viewport: nothing painted, nothing to degrade
  assert.equal(tier(1, 500), 0);
  assert.equal(tier(50, 500), 0);
  assert.equal(tier(500, 500), 1); // >= DENSE_TIER1_COUNT
  assert.equal(tier(2000, 500), 2);// >= DENSE_TIER2_COUNT
});

test('lodTier: width and density drivers combine with max semantics', () => {
  assert.equal(tier(2000, 3), 2);   // both force 2
  assert.equal(tier(500, 5), 1);    // width forces 1, density forces 1
  assert.equal(tier(50, 3), 2);     // width alone
  assert.equal(tier(500, 100), 1);  // density alone
  assert.equal(tier(0, 0), 0);      // empty viewport wins over everything
});

test('lodTier: junk / missing inputs normalize instead of throwing', () => {
  assert.equal(lodTier(), 0);
  assert.equal(lodTier({}), 0);
  assert.equal(tier(NaN, 100), 0);        // NaN count -> 0
  assert.equal(tier(-5, 100), 0);         // negative count -> 0
  assert.equal(tier(1.9, 100), 0);        // fractional count floors
  assert.equal(tier(10, NaN), 2);         // NaN width -> 0 -> flat tier
  assert.equal(tier(10, -3), 2);          // negative width -> 0 -> flat tier
  // NaN zoom normalizes to 1: density escalation stays active (worst case)...
  assert.equal(tier(10, 100, { zoom: NaN }), 0);
  // ...so at count 500 the density tier still applies:
  assert.equal(tier(500, 100, { zoom: NaN }), 1);
});

test('lodTier: zoom >= DETAIL_ZOOM suppresses density-only escalation', () => {
  // At zoom >= 4 the user inspects detail; width tiers still apply.
  assert.equal(tier(2000, 100, { zoom: 3.99 }), 2);
  assert.equal(tier(2000, 100, { zoom: 4 }), 0);
  assert.equal(tier(2000, 100, { zoom: 8 }), 0);
  assert.equal(tier(2000, 3, { zoom: 8 }), 2);   // width tier 2 is NOT suppressed
  assert.equal(tier(500, 100, { zoom: 4 }), 0);
  assert.equal(tier(500, 20, { zoom: 4 }), 1);   // width tier 1 survives
});

test('lodTier: decorationFlags stand the density escalation down on bare views', () => {
  const bare = { titles: false, thumbs: false, keyframes: false, transitions: false };
  assert.equal(tier(2000, 100, { decorationFlags: bare }), 0);  // all off -> no costly decoration
  assert.equal(tier(2000, 100), 2);                              // default (assume present) -> escalate
  assert.equal(tier(2000, 100, { decorationFlags: {} }), 2);     // empty flags = worst case
  // One costly layer present keeps the escalation active.
  assert.equal(tier(2000, 100, { decorationFlags: { ...bare, keyframes: true } }), 2);
  assert.equal(tier(2000, 100, { decorationFlags: { ...bare, titles: false, thumbs: false, keyframes: false, transitions: true } }), 2);
  // Junk flags object normalizes to worst case.
  assert.equal(tier(2000, 100, { decorationFlags: 'nope' }), 2);
  assert.equal(tier(2000, 100, { decorationFlags: null }), 2);
});

test('lodTier: pure + deterministic + never mutates its inputs', () => {
  const flags = { titles: true, thumbs: false, keyframes: true, transitions: false };
  const flagsSnapshot = JSON.stringify(flags);
  const a = lodTier({ visibleClipCount: 500, pxPerClip: 12.5, zoom: 1, decorationFlags: flags });
  const b = lodTier({ visibleClipCount: 500, pxPerClip: 12.5, zoom: 1, decorationFlags: flags });
  assert.equal(a, b);
  assert.equal(JSON.stringify(flags), flagsSnapshot, 'decorationFlags must not be mutated');
  // Full-matrix determinism: run the whole grid twice, compare trajectories.
  const counts = [0, 1, 50, 220, 399, 400, 401, 500, 1499, 1500, 2000];
  const widths = [0, 3, 4, 5, 7, 8, 9, 23, 24, 25, 100, 1600];
  const zooms = [0.2, 1, 3.99, 4, 8];
  const run = () => {
    const out = [];
    for (const c of counts) for (const w of widths) for (const z of zooms) {
      out.push(lodTier({ visibleClipCount: c, pxPerClip: w, zoom: z, decorationFlags: {} }));
    }
    return out;
  };
  const r1 = run();
  const r2 = run();
  assert.deepEqual(r1, r2, 'lodTier must be deterministic across the full matrix');
  assert.ok(r1.every(t => t === 0 || t === 1 || t === 2), 'tier must be 0, 1 or 2');
});

// ---------------------------------------------------------------------------
// 2. lodClipDetail - per-clip decoration gates.
// ---------------------------------------------------------------------------

test('lodClipDetail: tier 0 is the golden full-decoration set', () => {
  const d = lodClipDetail(0, 100);
  assert.deepEqual(d, {
    flat: false, shadow: true, thumb: true, title: true, stripes: true,
    sceneTicks: true, badge: true, diamonds: true, handles: true
  });
  // Generosity is irrelevant at tier 0/1 - everything is allowed.
  assert.deepEqual(lodClipDetail(0, 0), d);
  assert.deepEqual(lodClipDetail(1, 0), lodClipDetail(1, 5000));
});

test('lodClipDetail: tier 1 drops title text + thumb tiles, keeps the rest', () => {
  const d = lodClipDetail(1, 12);
  assert.equal(d.title, false);
  assert.equal(d.thumb, false);
  assert.equal(d.flat, false);      // gradient rects stay at tier 1
  assert.equal(d.shadow, true);
  assert.equal(d.stripes, true);
  assert.equal(d.sceneTicks, true);
  assert.equal(d.badge, true);
  assert.equal(d.diamonds, true);
  assert.equal(d.handles, true);
});

test('lodClipDetail: tier 2 is flat + thin border; editing aids only when generous', () => {
  const stingy = lodClipDetail(2, 5);   // avg width below KF_KEEP_W
  assert.equal(stingy.flat, true);
  assert.equal(stingy.shadow, false);
  assert.equal(stingy.thumb, false);
  assert.equal(stingy.title, false);
  assert.equal(stingy.stripes, false);
  assert.equal(stingy.sceneTicks, false);
  assert.equal(stingy.badge, false);
  assert.equal(stingy.diamonds, false);
  assert.equal(stingy.handles, false);

  const generous = lodClipDetail(2, LOD.KF_KEEP_W);   // exactly 16 -> generous
  assert.equal(generous.flat, true);
  assert.equal(generous.badge, true);
  assert.equal(generous.diamonds, true);
  assert.equal(generous.thumb, false);
  assert.equal(generous.title, false);

  assert.equal(lodClipDetail(2, LOD.KF_KEEP_W - 1).diamonds, false); // 15 -> not generous
  assert.equal(lodClipDetail(2, 1600).diamonds, true);
});

test('lodClipDetail: junk tiers clamp, junk widths are not generous', () => {
  assert.deepEqual(lodClipDetail(5, 100), lodClipDetail(2, 100));  // clamp high
  assert.deepEqual(lodClipDetail(-1, 100), lodClipDetail(0, 100)); // clamp low
  assert.deepEqual(lodClipDetail(NaN, 100), lodClipDetail(0, 100));
  assert.deepEqual(lodClipDetail(2, NaN), lodClipDetail(2, 0));
  assert.deepEqual(lodClipDetail(2), lodClipDetail(2, 0)); // default width 0
  // Purity: repeated calls return fresh, equal objects.
  const a = lodClipDetail(1, 30);
  const b = lodClipDetail(1, 30);
  assert.notEqual(a, b);
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------------------------
// 3. Perf guard hysteresis state machine.
// ---------------------------------------------------------------------------

test('guard: initial state is idle', () => {
  assert.deepEqual(createLodGuard(), { penalty: 0, over: 0, clean: 0 });
});

test('guard: a single overrun never degrades; two consecutive do', () => {
  let g = feed([13]);
  assert.equal(g.penalty, 0, 'one overrun must not degrade');
  assert.equal(g.over, 1);
  g = feed([13, 13]);
  assert.equal(g.penalty, 1, 'two consecutive overruns degrade one tier');
  assert.equal(g.over, 0, 'overrun counter resets after degrading');
  // an overrun between cleans never accumulates
  g = feed([13, 5, 13, 5, 13, 5]);
  assert.equal(g.penalty, 0);
});

test('guard: the budget is strict - exactly budget is clean', () => {
  let g = feed([12]);
  assert.equal(g.over, 0, 'paint == budget is not an overrun');
  assert.equal(g.clean, 1);
  g = feed([12, 12.0001]);
  assert.equal(g.over, 1, 'paint just over budget is an overrun');
});

test('guard: degradation caps at tier +2 and keeps counting', () => {
  // 6 consecutive overruns with degradeAfter=2: degrade at samples 2 and 4 -> penalty 2
  const g = feed([13, 13, 13, 13, 13, 13]);
  assert.equal(g.penalty, 2);
  // further overruns cannot exceed the cap
  const g2 = feed([13, 13, 13, 13, 13, 13, 13, 13, 13, 13], createLodGuard());
  assert.equal(g2.penalty, 2);
});

test('guard: recovery is slow - one tier per RECOVER_FRAMES clean paints', () => {
  // Degrade to penalty 1 (two overruns), then recoverFrames-1 cleans: still 1.
  let g = feed([13, 13]);
  assert.equal(g.penalty, 1);
  for (let i = 0; i < GOPTS.recoverFrames - 1; i++) g = advanceLodGuard(g, 4, GOPTS);
  assert.equal(g.penalty, 1, 'recovery must wait the full clean window');
  g = advanceLodGuard(g, 4, GOPTS); // the recoverFrames-th clean paint
  assert.equal(g.penalty, 0);
  assert.equal(g.clean, 0, 'clean counter resets after recovering');
});

test('guard: recovery never jumps more than one tier per window', () => {
  // Degrade to penalty 2 (four overruns), then ONE clean window: 2 -> 1 only.
  let g = feed([13, 13, 13, 13]);
  assert.equal(g.penalty, 2);
  for (let i = 0; i < GOPTS.recoverFrames; i++) g = advanceLodGuard(g, 4, GOPTS);
  assert.equal(g.penalty, 1, 'one window recovers exactly one tier');
  for (let i = 0; i < GOPTS.recoverFrames - 1; i++) g = advanceLodGuard(g, 4, GOPTS);
  assert.equal(g.penalty, 1);
  g = advanceLodGuard(g, 4, GOPTS);
  assert.equal(g.penalty, 0, 'second window recovers the last tier');
});

test('guard: an overrun interrupts recovery (clean counter resets)', () => {
  let g = feed([13, 13]);                       // penalty 1
  for (let i = 0; i < GOPTS.recoverFrames - 1; i++) g = advanceLodGuard(g, 4, GOPTS);
  g = advanceLodGuard(g, 13, GOPTS);            // overrun near the end of the window
  assert.equal(g.penalty, 1, 'no recovery on interruption');
  assert.equal(g.clean, 0, 'clean streak reset');
  assert.equal(g.over, 1);
  // the full window is required again
  for (let i = 0; i < GOPTS.recoverFrames - 1; i++) g = advanceLodGuard(g, 4, GOPTS);
  assert.equal(g.penalty, 1);
  g = advanceLodGuard(g, 4, GOPTS);
  assert.equal(g.penalty, 0);
});

test('guard: no oscillation under alternating load', () => {
  // over/clean alternation from idle: never two consecutive overruns -> stays 0
  const alt = [];
  for (let i = 0; i < 40; i++) { alt.push(13); alt.push(5); }
  assert.equal(feed(alt).penalty, 0);
  // clean/over alternation while degraded: clean streak never completes -> stays 1
  let g = feed([13, 13]);
  assert.equal(g.penalty, 1);
  for (let i = 0; i < 40; i++) { g = advanceLodGuard(g, 4, GOPTS); g = advanceLodGuard(g, 13, GOPTS); }
  assert.equal(g.penalty, 1, 'interrupted recovery must not creep up or down');
});

test('guard: the guard keeps working after a full recovery', () => {
  let g = feed([13, 13]);                                  // penalty 1
  for (let i = 0; i < GOPTS.recoverFrames; i++) g = advanceLodGuard(g, 4, GOPTS);
  assert.equal(g.penalty, 0);
  g = feed([13, 13], g);                                   // degrade again
  assert.equal(g.penalty, 1);
});

test('guard: custom budget/degradeAfter/recoverFrames opts are honored', () => {
  const opts = { budgetMs: 5, degradeAfter: 3, recoverFrames: 2 };
  let g = feed([6, 6], createLodGuard(), opts);
  assert.equal(g.penalty, 0, 'degradeAfter=3 needs three overruns');
  g = advanceLodGuard(g, 6, opts);
  assert.equal(g.penalty, 1);
  g = advanceLodGuard(g, 1, opts);
  g = advanceLodGuard(g, 1, opts);
  assert.equal(g.penalty, 0, 'recoverFrames=2 recovers in two cleans');
});

test('guard: junk paint samples are treated as clean, never throw', () => {
  let g = feed([13, 13]);                       // penalty 1
  g = advanceLodGuard(g, NaN, GOPTS);
  g = advanceLodGuard(g, -5, GOPTS);
  g = advanceLodGuard(g, Infinity, GOPTS);      // non-finite: defensive-clean (paint deltas are always finite)
  assert.equal(g.penalty, 1, 'junk samples must not degrade or recover');
  assert.equal(g.clean, 3);
  assert.equal(g.over, 0);
});

test('guard: pure reducer - input state never mutated, output is a new object', () => {
  const input = { penalty: 1, over: 1, clean: 3 };
  const snapshot = { ...input };
  const out = advanceLodGuard(input, 13, GOPTS);
  assert.deepEqual(input, snapshot, 'advanceLodGuard must not mutate its state argument');
  assert.notEqual(out, input);
  assert.deepEqual(out, { penalty: 2, over: 0, clean: 0 });
});

test('guard: deterministic - identical sample sequences yield identical trajectories', () => {
  const samples = [4, 13, 13, 4, 4, 5, 13, 4, 4, 4, 4, 4, 12, 13, 13, 4, 4, 4, 4, 4];
  const trace = (start) => {
    const seen = [];
    let g = start;
    for (const ms of samples) { g = advanceLodGuard(g, ms, GOPTS); seen.push({ ...g }); }
    return seen;
  };
  assert.deepEqual(trace(createLodGuard()), trace(createLodGuard()));
});

// ---------------------------------------------------------------------------
// 4. lodEffectiveTier - geometry base + guard penalty.
// ---------------------------------------------------------------------------

test('lodEffectiveTier: base + penalty, clamped to [0, 2]', () => {
  assert.equal(lodEffectiveTier(0, { penalty: 0 }), 0);
  assert.equal(lodEffectiveTier(0, { penalty: 1 }), 1);
  assert.equal(lodEffectiveTier(0, { penalty: 2 }), 2);
  assert.equal(lodEffectiveTier(1, { penalty: 1 }), 2);
  assert.equal(lodEffectiveTier(2, { penalty: 2 }), 2, 'flat is the floor');
  assert.equal(lodEffectiveTier(5, { penalty: 0 }), 2, 'junk base clamps');
  assert.equal(lodEffectiveTier(0, null), 0, 'missing guard = no penalty');
  assert.equal(lodEffectiveTier(0, {}), 0, 'guard without penalty = no penalty');
  assert.equal(lodEffectiveTier(0, { penalty: NaN }), 0);
});

// ---------------------------------------------------------------------------
// 5. Source-level wiring pins (the canvas paint itself is not hermetically
//    testable - see the header note - so we pin that the thin paint layer
//    actually consults the pure policy).
// ---------------------------------------------------------------------------

test('wiring: draw() is the timed paint entry feeding the session guard', () => {
  assert.match(src, /function draw\(\)\s*{\s*const t0 = performance\.now\(\);\s*paintTimeline\(\);\s*lodGuardState = advanceLodGuard\(lodGuardState, performance\.now\(\) - t0\);\s*}/);
  assert.match(src, /let lodGuardState = createLodGuard\(\);/);
});

test('wiring: every paint decides its tier from geometry + guard before painting', () => {
  assert.match(src, /function paintTimeline\(\)/);
  assert.match(src, /const lodMetrics = computeLodMetrics\(sl\);/);
  assert.match(src, /lodTierNow = lodEffectiveTier\(lodTier\(\{/);
  assert.match(src, /visibleClipCount: lodMetrics\.visibleClipCount/);
  assert.match(src, /pxPerClip: lodMetrics\.pxPerClip/);
  assert.match(src, /zoom: state\.zoom/);
  assert.match(src, /decorationFlags: lodMetrics\.decorationFlags/);
});

test('wiring: drawClip and drawRuler consult the tier; base chrome stays unconditional', () => {
  assert.match(src, /const detail = lodClipDetail\(lodTierNow, lodPxPerClip\);/);
  // decoration gates
  assert.match(src, /if \(detail\.thumb\) \{/);
  assert.match(src, /if \(detail\.title\) \{/);
  assert.match(src, /detail\.stripes && state\.autoCut/);
  assert.match(src, /detail\.sceneTicks && media/);
  assert.match(src, /mcColor && w >= 24 && detail\.badge/);
  assert.match(src, /detail\.diamonds \? kfDiamondLayout/);
  assert.match(src, /detail\.handles && \(selected/);
  assert.match(src, /if \(lodTierNow === 0\) \{\s*const minor = step \/ 5;/); // ruler minor ticks
  assert.match(src, /marker\.label && lodTierNow <= 1/);                      // marker label chips
  assert.match(src, /lodTierNow <= 1 \? sceneRulerTicks\(\) : \[\]/);         // ruler scene ticks
  assert.match(src, /if \(lodTierNow <= 1\) \{\s*ctx\.strokeStyle = 'rgba\(224,166,58,\.55\)';/); // transition hatch
  // base chrome: the clip border is drawn without any tier condition
  assert.match(src, /ctx\.lineWidth = selected \? 2\.5 : 1\.5;/);
});

test('wiring: LOD state is session-only (no persistence hooks added)', () => {
  // serializeProject strips transient renderer fields; LOD state must not leak
  // into the project model. Pin that no lod* field is written onto clips/state.
  assert.ok(!/clip\._lod|state\.lod|project\.lod/.test(src), 'LOD state must stay module-local');
  const ser = /export function serializeProject\(\)/.exec(src);
  assert.ok(ser, 'serializeProject still present');
});