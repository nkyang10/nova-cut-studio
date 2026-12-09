// tests/lanemodel.test.mjs - Sprint 90-A (task-147): lanemodel engine
// (hermetic suite). lanemodel.js is pure ESM (its only import is the
// dependency-free scalemodel.js chain), so every function is tested directly
// - no DOM, no disk, no ffmpeg, no Electron. The READ-ONLY composition
// sources are pinned the house way:
//   * timeline.js LOD constants + lodClipDetail: the marked pure-block
//     extraction pattern of tests/timeline-lod.test.mjs (the module body
//     binds browser globals and cannot be imported), compared against the
//     LANE_LOD mirror + a laneClipDetail parity matrix (the scalemodel.js
//     predictLodTier parity-matrix pattern).
//   * timeline.js view constants (HEADER_W/RULER_H/TRACK_GAP, the zoom clamp
//     band, the +20 s content pad): source-regex pins.
//   * scalemodel.js BUDGETS: imported by the engine itself (single source of
//     truth); the dense counts are regression-pinned here.
// NODE.TEST TRAP: test(name, fn) takes EXACTLY two args - the four-arg form
// passes vacuously. Every test below has exactly two.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const LM = await core('lanemodel');
const SM = await core('scalemodel');

// ---------------------------------------------------------------------------
// Shared fixtures: the timeline.js LOD extraction + deterministic builders.
// ---------------------------------------------------------------------------

const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'timeline.js'), 'utf8');
const lanemodelSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'lanemodel.js'), 'utf8');
const LOD_START = '// >>> LOD pure helpers';
const LOD_END = '// <<< LOD pure helpers <<<';
function extractLodBlock() {
  const s = src.indexOf(LOD_START);
  const e = src.indexOf(LOD_END);
  assert.ok(s >= 0 && e > s, 'timeline.js must carry the marked LOD pure block');
  return src.slice(s, e);
}
// eslint-disable-next-line no-new-func - test-side extraction, timeline-lod.test.mjs pattern
const LOD_API = new Function(`${extractLodBlock()}\nreturn { LOD, lodClipDetail };`)();
const { LOD: LIVE_LOD, lodClipDetail: liveLodClipDetail } = LOD_API;

// Deterministic LCG (test-side only; the engine has no randomness).
const lcg = (seed) => {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
};

// Packed track: n clips of the given duration, starts 0, d, 2d, ...
const packedTrack = (n, d, extra = {}) => ({
  id: 't', kind: 'video', height: 64,
  clips: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, start: i * d, duration: d, mediaId: 'm', ...extra })),
  ...extra
});
const tracksOf = (...specs) => specs;

// Deep-freeze check (scalemodel.test.mjs pattern).
const deepFrozen = (o) => {
  if (o === null || typeof o !== 'object') return true;
  if (!Object.isFrozen(o)) return false;
  return Object.values(o).every(deepFrozen);
};

// A linear (O(n)) reference implementation of the visible-window predicate -
// timeline.js drawClip's cull semantics: visible iff end >= tLeft AND
// start <= tRight. Used to prove the binary-search windows exact.
function linearWindow(starts, ends, tLeft, tRight) {
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    if (ends[i] >= tLeft && starts[i] <= tRight) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 0. Purity contract + export surface + constant pins
// ---------------------------------------------------------------------------

test('module is pure: no DOM, no node built-ins, no nondeterminism, scalemodel-only import', () => {
  for (const forbidden of [
    /Math\.random\s*\(/, /Date\.now\s*\(/, /\brequire\s*\(/,
    /from\s+'node:/, /from\s+"node:/, /\bdocument\s*\./, /\bwindow\s*\./,
    /\bprocess\./, /\bsetTimeout\s*\(/, /\bfetch\s*\(/
  ]) {
    assert.ok(!forbidden.test(lanemodelSrc), `lanemodel.js must not contain ${forbidden}`);
  }
  const imports = [...lanemodelSrc.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports, ['./scalemodel.js'], 'the only import is the dependency-safe scalemodel.js');
});

test('export surface is complete and the constant tables are frozen', () => {
  for (const name of ['LANE_LOD', 'VIRTUALIZE_THRESHOLD', 'CULL_MARGIN_PX', 'NAV_PAD_PX',
    'pixelsPerSecond', 'timeToContentX', 'contentXToTime', 'computeVisibleRange',
    'laneLodMetrics', 'laneClipDetail', 'cullWindows', 'miniMapGeometry',
    'miniMapXToTime', 'timeToMiniMapX', 'miniMapDragTarget', 'locateClipAtTime',
    'clipScrollTarget', 'nextClipTarget', 'shouldVirtualize', 'laneDrawPlan']) {
    assert.ok(LM[name] !== undefined, `missing export: ${name}`);
  }
  for (const frozen of [LM.LANE_LOD]) {
    assert.ok(Object.isFrozen(frozen), 'constant tables must be frozen');
  }
  assert.equal(LM.VIRTUALIZE_THRESHOLD, 2000);
  assert.equal(LM.CULL_MARGIN_PX, 96);
  assert.equal(LM.NAV_PAD_PX, 8);
});

test('LANE_LOD equals the live timeline.js LOD constants (marked-block pin)', () => {
  assert.equal(LM.LANE_LOD.TITLE_MIN_W, LIVE_LOD.TITLE_MIN_W);
  assert.equal(LM.LANE_LOD.THUMB_MIN_W, LIVE_LOD.THUMB_MIN_W);
  assert.equal(LM.LANE_LOD.FLAT_MIN_W, LIVE_LOD.FLAT_MIN_W);
  assert.equal(LM.LANE_LOD.KF_KEEP_W, LIVE_LOD.KF_KEEP_W);
  assert.equal(LM.LANE_LOD.DETAIL_ZOOM, LIVE_LOD.DETAIL_ZOOM);
  // The density counts ride the scalemodel/mediaorg chain - the mirror of
  // mirror must still equal the live constants.
  assert.equal(LM.LANE_LOD.DENSE_TIER1_COUNT, LIVE_LOD.DENSE_TIER1_COUNT);
  assert.equal(LM.LANE_LOD.DENSE_TIER2_COUNT, LIVE_LOD.DENSE_TIER2_COUNT);
  assert.equal(LM.LANE_LOD.DENSE_TIER1_COUNT, SM.BUDGETS.TIER1_COUNT);
  assert.equal(LM.LANE_LOD.DENSE_TIER2_COUNT, SM.BUDGETS.TIER2_COUNT);
});

test('view constants are pinned against the timeline.js source', () => {
  assert.equal(LM.LANE_LOD.HEADER_W, 186);
  assert.equal(LM.LANE_LOD.RULER_H, 34);
  assert.equal(LM.LANE_LOD.TRACK_GAP, 6);
  assert.equal(LM.LANE_LOD.PPS_PER_ZOOM, 50);
  assert.equal(LM.LANE_LOD.TRAIL_PAD_SEC, 20);
  assert.match(src, /const HEADER_W = 186;/);
  assert.match(src, /const RULER_H = 34;/);
  assert.match(src, /const TRACK_GAP = 6;/);
  assert.match(src, /function pxPerSec\(\) \{ return 50 \* state\.zoom; \}/);
  // The zoom clamp band the model mirrors (wheel + fit-zoom handlers).
  assert.match(src, /clamp\(state\.zoom \* factor, 0\.2, 8\)/);
  // The +20 s trailing content pad resize() adds.
  assert.match(src, /HEADER_W \+ \(dur \+ 20\) \* pxPerSec\(\)/);
});

// ---------------------------------------------------------------------------
// 1. Geometry mirrors
// ---------------------------------------------------------------------------

test('pixelsPerSecond: 50 * zoom, junk/zero -> 1, band clamp [0.2, 8] with warnings', () => {
  assert.equal(LM.pixelsPerSecond(1), 50);
  assert.equal(LM.pixelsPerSecond(2), 100);
  assert.equal(LM.pixelsPerSecond(0.2), 10);
  assert.equal(LM.pixelsPerSecond(8), 400);
  const warns = [];
  assert.equal(LM.pixelsPerSecond('x', { warn: (m) => warns.push(m) }), 50, 'junk zoom -> 1');
  assert.ok(warns.length === 1);
  assert.equal(LM.pixelsPerSecond(0, { warn: () => {} }), 50, 'zero zoom normalizes to 1');
  assert.equal(LM.pixelsPerSecond(-3, { warn: () => {} }), 50);
  const w2 = [];
  assert.equal(LM.pixelsPerSecond(100, { warn: (m) => w2.push(m) }), 400, 'zoom 100 clamps to 8');
  assert.ok(w2.some((m) => m.includes('clamped')), 'the clamp must warn');
  const w3 = [];
  assert.equal(LM.pixelsPerSecond(0.05, { warn: (m) => w3.push(m) }), 10, 'zoom 0.05 clamps to 0.2');
  assert.ok(w3.length === 1);
});

test('timeToContentX/contentXToTime mirror timeline.js (HEADER_W offset + round trip)', () => {
  assert.equal(LM.timeToContentX(0, 50), 186);
  assert.equal(LM.timeToContentX(10, 50), 686);
  assert.equal(LM.contentXToTime(186, 50), 0);
  assert.equal(LM.contentXToTime(686, 50), 10);
  // Round trip across the band.
  for (const t of [0, 1.5, 100, 9999.25]) {
    for (const z of [0.2, 1, 8]) {
      const pps = LM.pixelsPerSecond(z);
      assert.ok(Math.abs(LM.contentXToTime(LM.timeToContentX(t, pps), pps) - t) < 1e-9);
    }
  }
  // Degenerate pps: no time axis.
  assert.equal(LM.contentXToTime(500, 0), 0);
});

// ---------------------------------------------------------------------------
// 2. computeVisibleRange - correctness at scroll/zoom extremes
// ---------------------------------------------------------------------------

// 100 one-second clips (duration 100 s), zoom 1 (pps 50), viewport 1000 px.
const HUNDRED = () => tracksOf(packedTrack(100, 1));
const VIEW_1000 = { scrollX: 0, zoom: 1, viewportWidth: 1000 };

test('computeVisibleRange: exact time range + index windows at rest (scroll 0)', () => {
  const r = LM.computeVisibleRange(HUNDRED(), VIEW_1000);
  // Visible content region [0 + 186, 0 + 1000] -> time [0, (1000-186)/50] = [0, 16.28].
  assert.equal(r.timeStart, 0);
  assert.equal(r.timeEnd, 814 / 50);
  assert.ok(Math.abs(r.timeEnd - 16.28) < 1e-12);
  assert.equal(r.pps, 50);
  assert.equal(r.durationSec, 100);
  // Margin band 96px = 1.92 s: window covers time [0, 18.2] -> clips 0..18.
  const w = r.tracks[0];
  assert.equal(w.startIdx, 0);
  assert.equal(w.endIdx, 19);
  assert.equal(w.count, 19);
  // The window matches the linear predicate at the margin bounds.
  const lin = linearWindow(
    Array.from({ length: 100 }, (_, i) => i),
    Array.from({ length: 100 }, (_, i) => i + 1),
    r.marginTimeStart, r.marginTimeEnd);
  assert.deepEqual(lin, Array.from({ length: 19 }, (_, i) => i));
  assert.ok(deepFrozen(r));
});

test('computeVisibleRange: scrolled mid-timeline window matches the linear predicate', () => {
  const r = LM.computeVisibleRange(HUNDRED(), { scrollX: 500, zoom: 1, viewportWidth: 1000 });
  // Time [10, 26.28]; margin [8.08, 28.2] -> clips 8..28 (21 clips).
  assert.ok(Math.abs(r.timeStart - 10) < 1e-12);
  assert.ok(Math.abs(r.timeEnd - 26.28) < 1e-12);
  const w = r.tracks[0];
  assert.equal(w.startIdx, 8);
  assert.equal(w.endIdx, 29);
  assert.equal(w.count, 21);
  const starts = Array.from({ length: 100 }, (_, i) => i);
  const ends = Array.from({ length: 100 }, (_, i) => i + 1);
  const lin = linearWindow(starts, ends, r.marginTimeStart, r.marginTimeEnd);
  assert.deepEqual(lin, Array.from({ length: 21 }, (_, i) => 8 + i));
});

test('computeVisibleRange: scroll extremes - 0, max, past-max clamp, negative clamp', () => {
  const layout = HUNDRED();
  // maxScrollX = 186 + (100 + 20) * 50 - 1000 = 5186.
  const atMax = LM.computeVisibleRange(layout, { scrollX: 5186, zoom: 1, viewportWidth: 1000 });
  assert.equal(atMax.scrollX, 5186);
  assert.ok(atMax.timeStart <= 100);
  // Past the content end: clamped to maxScrollX with a warning.
  const w = [];
  const past = LM.computeVisibleRange(layout, { scrollX: 99999, zoom: 1, viewportWidth: 1000 }, { warn: (m) => w.push(m) });
  assert.equal(past.scrollX, 5186);
  assert.ok(w.some((m) => m.includes('clamped')), 'past-max scroll must warn');
  // Negative scroll: clamped to 0 with a warning.
  const w2 = [];
  const neg = LM.computeVisibleRange(layout, { scrollX: -50, zoom: 1, viewportWidth: 1000 }, { warn: (m) => w2.push(m) });
  assert.equal(neg.scrollX, 0);
  assert.ok(w2.some((m) => m.includes('negative')));
  // Junk scrollX: 0 + warning.
  const w3 = [];
  const junk = LM.computeVisibleRange(layout, { scrollX: 'x', zoom: 1, viewportWidth: 1000 }, { warn: (m) => w3.push(m) });
  assert.equal(junk.scrollX, 0);
  assert.ok(w3.length >= 1);
});

test('computeVisibleRange: zoom extremes - min/max band, junk/zero normalize to 1', () => {
  const layout = tracksOf(packedTrack(10000, 1)); // 10000 s timeline
  const min = LM.computeVisibleRange(layout, { scrollX: 0, zoom: 0.2, viewportWidth: 1000 });
  assert.equal(min.pps, 10); // 50 * 0.2
  const max = LM.computeVisibleRange(layout, { scrollX: 0, zoom: 8, viewportWidth: 1000 });
  assert.equal(max.pps, 400); // 50 * 8
  const w = [];
  const junk = LM.computeVisibleRange(layout, { scrollX: 0, zoom: 'x', viewportWidth: 1000 }, { warn: (m) => w.push(m) });
  assert.equal(junk.pps, 50, 'junk zoom normalizes to 1 (the lodTier precedent)');
  assert.ok(w.length >= 1);
  const w2 = [];
  const zero = LM.computeVisibleRange(layout, { scrollX: 0, zoom: 0, viewportWidth: 1000 }, { warn: (m) => w2.push(m) });
  assert.equal(zero.pps, 50, 'zero zoom normalizes to 1');
  assert.ok(w2.length >= 1);
  const w3 = [];
  const over = LM.computeVisibleRange(layout, { scrollX: 0, zoom: 100, viewportWidth: 1000 }, { warn: (m) => w3.push(m) });
  assert.equal(over.pps, 400, 'zoom past the band clamps to 8');
  assert.ok(w3.some((m) => m.includes('clamped')));
});

test('computeVisibleRange: empty tracks, zero tracks, junk layout degrade with warnings', () => {
  const empty = LM.computeVisibleRange(tracksOf(packedTrack(0, 1)), VIEW_1000);
  assert.equal(empty.tracks[0].count, 0);
  assert.equal(empty.durationSec, 0);
  assert.equal(empty.timeStart, 0);
  assert.equal(empty.timeEnd, 0);
  const none = LM.computeVisibleRange([], VIEW_1000);
  assert.equal(none.tracks.length, 0);
  const w = [];
  const junk = LM.computeVisibleRange('nope', VIEW_1000, { warn: (m) => w.push(m) });
  assert.equal(junk.tracks.length, 0);
  assert.ok(w.length >= 1);
  // Junk clips inside a track are skipped (aggregated warning), never thrown.
  const w2 = [];
  const mixed = LM.computeVisibleRange(
    tracksOf({ id: 't', clips: [{ start: 0, duration: 2 }, { start: 'x', duration: 1 }, null, { start: 2, duration: -1 }] }),
    VIEW_1000, { warn: (m) => w2.push(m) });
  assert.equal(mixed.durationSec, 2);
  assert.ok(w2.some((m) => m.includes('skipped')));
});

test('computeVisibleRange: 10k-clip track - binary-search windows equal the linear scan at 200 positions', () => {
  const n = 10000;
  const layout = tracksOf(packedTrack(n, 1));
  const starts = Array.from({ length: n }, (_, i) => i);
  const ends = Array.from({ length: n }, (_, i) => i + 1);
  const rand = lcg(1234);
  for (let k = 0; k < 200; k++) {
    const scrollX = Math.floor(rand() * 500000);
    const r = LM.computeVisibleRange(layout, { scrollX, zoom: 1, viewportWidth: 1000 }, { marginPx: 0 });
    const w = r.tracks[0];
    const lin = linearWindow(starts, ends, r.marginTimeStart, r.marginTimeEnd);
    assert.equal(w.count, lin.length, `count mismatch at scrollX ${scrollX}`);
    if (lin.length) {
      assert.equal(w.startIdx, lin[0]);
      assert.equal(w.endIdx, lin[lin.length - 1] + 1);
    }
    // The window is always a small slice of the 10k (virtualization's point).
    assert.ok(w.count < 100, 'a 1000px viewport never shows 100 one-second clips');
  }
});

test('computeVisibleRange: margin band widens the window; margin 0 is the tight cull', () => {
  const layout = HUNDRED();
  const tight = LM.computeVisibleRange(layout, VIEW_1000, { marginPx: 0 });
  // Tight window = the drawClip predicate exactly: clips 0..16 (start <= 16.28).
  assert.equal(tight.tracks[0].startIdx, 0);
  assert.equal(tight.tracks[0].endIdx, 17);
  assert.equal(tight.tracks[0].count, 17);
  const wide = LM.computeVisibleRange(layout, VIEW_1000, { marginPx: 500 });
  assert.ok(wide.tracks[0].count > tight.tracks[0].count, 'a wider margin band visits more clips');
  // Junk margin -> default + warning; negative -> clamp to 0 + warning.
  const w = [];
  LM.computeVisibleRange(layout, VIEW_1000, { marginPx: 'x', warn: (m) => w.push(m) });
  assert.ok(w.some((m) => m.includes('marginPx')));
  const w2 = [];
  const neg = LM.computeVisibleRange(layout, VIEW_1000, { marginPx: -10, warn: (m) => w2.push(m) });
  assert.ok(w2.some((m) => m.includes('negative')));
  assert.equal(neg.tracks[0].count, tight.tracks[0].count, 'negative margin clamps to the tight window');
});

test('computeVisibleRange: viewportWidth 0 is legit-empty; junk width falls back to 1551', () => {
  const zero = LM.computeVisibleRange(HUNDRED(), { scrollX: 0, zoom: 1, viewportWidth: 0 });
  assert.equal(zero.tracks[0].count, 0, 'a zero-width viewport shows nothing');
  const w = [];
  const junk = LM.computeVisibleRange(HUNDRED(), { scrollX: 0, zoom: 1, viewportWidth: 'x' }, { warn: (m) => w.push(m) });
  assert.equal(junk.viewportWidth, 1551, 'junk width -> the measured probe default');
  assert.ok(w.length >= 1);
});

// ---------------------------------------------------------------------------
// 3. Culling windows + the LOD tier ladder
// ---------------------------------------------------------------------------

// Linear reference of timeline.js computeLodMetrics' arithmetic (tight window,
// on-screen widths). Same expression order as the engine -> exact floats.
function linearLodMetrics(layout, scrollX, viewportWidth, pps) {
  const viewLeft = scrollX + 186;
  const viewRight = scrollX + viewportWidth;
  let count = 0, sumW = 0;
  for (const tr of layout) {
    for (const c of tr.clips) {
      const x = 186 + c.start * pps;
      const x1 = x + c.duration * pps;
      if (x1 < viewLeft || x > viewRight) continue;
      count += 1;
      sumW += Math.min(x1, viewRight) - Math.max(x, viewLeft);
    }
  }
  return { count, pxPerClip: count > 0 ? sumW / count : 0 };
}

test('laneLodMetrics matches the linear computeLodMetrics mirror exactly', () => {
  const rand = lcg(77);
  for (let trial = 0; trial < 12; trial++) {
    const layout = tracksOf(
      packedTrack(50 + Math.floor(rand() * 200), 0.5 + rand()),
      packedTrack(0, 1), // an empty track
      packedTrack(30 + Math.floor(rand() * 100), 1 + rand() * 3)
    );
    const scrollX = Math.floor(rand() * 8000);
    const viewportWidth = [400, 1000, 3000][Math.floor(rand() * 3)];
    const view = { scrollX, zoom: 1, viewportWidth };
    const m = LM.laneLodMetrics(layout, view, { marginPx: 96 });
    const ref = linearLodMetrics(layout, scrollX, viewportWidth, 50);
    assert.equal(m.visibleClipCount, ref.count, `count mismatch trial ${trial}`);
    assert.ok(Math.abs(m.pxPerClip - ref.pxPerClip) < 1e-9, `pxPerClip mismatch trial ${trial}`);
    assert.ok(deepFrozen(m));
  }
});

test('laneClipDetail parity with the live lodClipDetail across the tier x width matrix', () => {
  const tiers = [0, 1, 2];
  const widths = [0, 3, 3.99, 4, 7, 8, 9, 15, 15.99, 16, 16.01, 23, 24, 100];
  let compared = 0;
  for (const t of tiers) {
    for (const w of widths) {
      assert.deepEqual(LM.laneClipDetail(t, w), liveLodClipDetail(t, w), `detail mismatch at tier ${t} width ${w}`);
      compared++;
    }
  }
  // Junk tiers clamp like the live function.
  assert.deepEqual(LM.laneClipDetail(5, 100), liveLodClipDetail(5, 100));
  assert.deepEqual(LM.laneClipDetail(-1, 100), liveLodClipDetail(-1, 100));
  assert.deepEqual(LM.laneClipDetail(NaN, 100), liveLodClipDetail(NaN, 100));
  assert.deepEqual(LM.laneClipDetail(2, NaN), liveLodClipDetail(2, NaN));
  assert.ok(compared >= 40, 'the matrix is wide enough to matter');
});

test('decoration ladder: labels drop at tier >= 1, stripes at tier 2, diamonds only when generous', () => {
  const d0 = LM.laneClipDetail(0, 100);
  assert.equal(d0.title, true, 'tier 0 paints labels');
  assert.equal(d0.stripes, true);
  assert.equal(d0.diamonds, true);
  const d1 = LM.laneClipDetail(1, 100);
  assert.equal(d1.title, false, 'tier 1 drops label text + badges');
  assert.equal(d1.thumb, false);
  assert.equal(d1.stripes, true, 'tier 1 keeps stripes');
  assert.equal(d1.sceneTicks, true);
  const d2 = LM.laneClipDetail(2, 5);
  assert.equal(d2.stripes, false, 'tier 2 drops stripes');
  assert.equal(d2.sceneTicks, false);
  assert.equal(d2.badge, false, 'tier 2 stingy drops badges');
  assert.equal(d2.diamonds, false, 'tier 2 stingy drops diamonds');
  assert.equal(d2.handles, false);
  // The KF_KEEP_W generosity boundary (15 vs 16).
  assert.equal(LM.laneClipDetail(2, 15).diamonds, false);
  assert.equal(LM.laneClipDetail(2, 16).diamonds, true);
  assert.equal(LM.laneClipDetail(2, 16).badge, true);
});

test('cullWindows: dense visible counts escalate the tier through the mirrored constants', () => {
  // 0.9 s clips at pps 50 -> 45 px wide (>= TITLE_MIN_W, width tier 0); a
  // 20000px viewport shows ~441 of them -> density tier 1 (>= 400).
  const layout441 = tracksOf(packedTrack(500, 0.9));
  const r441 = LM.cullWindows(layout441, { scrollX: 0, zoom: 1, viewportWidth: 20000 });
  assert.equal(r441.tier, 1, '441 visible clips at generous width -> tier 1 via DENSE_TIER1_COUNT');
  assert.ok(r441.visibleClipCount >= 400 && r441.visibleClipCount < 1500);
  // 0.75 s clips (37.5 px) at a 60000px viewport -> ~1596 visible -> tier 2.
  const layout1600 = tracksOf(packedTrack(1600, 0.75));
  const r1600 = LM.cullWindows(layout1600, { scrollX: 0, zoom: 1, viewportWidth: 60000 });
  assert.equal(r1600.tier, 2, '1596 visible clips -> tier 2 via DENSE_TIER2_COUNT');
  assert.ok(r1600.visibleClipCount >= 1500);
  // At tier 2 with generous width the editing aids return (detail.diamonds).
  assert.equal(r1600.detail.diamonds, true);
  assert.equal(r1600.detail.title, false);
  // Windows are present per track.
  assert.equal(r441.windows.length, 1);
  assert.ok(r441.windows[0].count > 0);
  assert.ok(deepFrozen(r441));
});

test('cullWindows + laneDrawPlan junk inputs degrade with warnings, never throw', () => {
  const w = [];
  const cw = LM.cullWindows(null, 42, { warn: (m) => w.push(m) });
  assert.ok(w.length >= 2, 'both junk inputs warn');
  assert.equal(cw.tier, 0);
  assert.ok(deepFrozen(cw));
  const plan = LM.laneDrawPlan(undefined, undefined, { warn: () => {} });
  assert.equal(plan.virtualize, false);
  assert.equal(plan.nClips, 0);
  assert.ok(deepFrozen(plan));
});

// ---------------------------------------------------------------------------
// 4. Mini-map viewport model
// ---------------------------------------------------------------------------

test('miniMapGeometry: duration -> width mapping + viewport rectangle', () => {
  const g = LM.miniMapGeometry({ durationSec: 100, miniMapWidthPx: 500, viewportWidthPx: 1000, zoom: 1, scrollX: 250 });
  assert.equal(g.scale, 5); // 500 px / 100 s
  assert.equal(g.timelinePx, 500);
  // Visible span = (1000 - 186) / 50 = 16.28 s -> 81.4 mini-map px.
  assert.ok(Math.abs(g.viewportPx - 81.4) < 1e-9);
  // scrollX 250 -> time 5 s -> mini-map x 25.
  assert.equal(g.viewportX, 25);
  assert.ok(Math.abs(g.viewportRatio - 0.1628) < 1e-9);
  assert.ok(deepFrozen(g));
});

test('miniMapXToTime / timeToMiniMapX: endpoints exact, out-of-range clamped', () => {
  const g = LM.miniMapGeometry({ durationSec: 100, miniMapWidthPx: 500 });
  assert.equal(LM.miniMapXToTime(0, g), 0);
  assert.equal(LM.miniMapXToTime(500, g), 100);
  assert.equal(LM.miniMapXToTime(600, g), 100, 'past the strip end clamps to the duration');
  assert.equal(LM.miniMapXToTime(-10, g), 0, 'before the strip start clamps to 0');
  assert.equal(LM.timeToMiniMapX(0, g), 0);
  assert.equal(LM.timeToMiniMapX(100, g), 500);
  assert.equal(LM.timeToMiniMapX(150, g), 500, 'past the duration clamps to the strip end');
  assert.equal(LM.timeToMiniMapX(-5, g), 0);
});

test('miniMapGeometry degenerate cases: zero duration, zero width, junk inputs', () => {
  const zeroDur = LM.miniMapGeometry({ durationSec: 0, miniMapWidthPx: 500 });
  assert.equal(zeroDur.scale, 0);
  assert.equal(LM.miniMapXToTime(250, zeroDur), 0, 'an empty timeline collapses to x = 0');
  const zeroWidth = LM.miniMapGeometry({ durationSec: 100, miniMapWidthPx: 0 });
  assert.equal(zeroWidth.scale, 0);
  assert.equal(LM.timeToMiniMapX(50, zeroWidth), 0);
  const w = [];
  const junk = LM.miniMapGeometry({ durationSec: 'x', miniMapWidthPx: null, zoom: 'z', scrollX: -5, warn: (m) => w.push(m) });
  assert.equal(junk.durationSec, 0);
  assert.equal(junk.scale, 0);
  assert.ok(w.length >= 2, 'every junk field warns');
  assert.ok(deepFrozen(junk));
});

test('mini-map drag target round-trips the time axis; viewportX stays inside the strip', () => {
  const g = LM.miniMapGeometry({ durationSec: 1000, miniMapWidthPx: 800, viewportWidthPx: 1200, zoom: 1, scrollX: 0 });
  const rand = lcg(9);
  for (let i = 0; i < 50; i++) {
    const t = rand() * 1000;
    const x = LM.timeToMiniMapX(t, g);
    assert.ok(Math.abs(LM.miniMapDragTarget(x, g) - t) < 1e-9, 'drag target must invert timeToMiniMapX');
  }
  // Far-scrolled viewport: the rectangle clamps to the strip end.
  const g2 = LM.miniMapGeometry({ durationSec: 1000, miniMapWidthPx: 800, viewportWidthPx: 1200, zoom: 1, scrollX: 40000 });
  assert.ok(g2.viewportX + g2.viewportPx <= g2.timelinePx + 1e-9, 'the viewport rectangle stays inside the mini-map');
  assert.equal(LM.miniMapDragTarget(800, g2), 1000, 'dragging to the strip end targets the timeline end');
});

// ---------------------------------------------------------------------------
// 5. Keyboard hit-testing at extreme N
// ---------------------------------------------------------------------------

const TEN_K = () => tracksOf(packedTrack(10000, 1));
const VIEW_10K = { scrollX: 0, zoom: 1, viewportWidth: 1000 };

test('clipScrollTarget: first/mid/last clip of a 10k track align + clamp correctly', () => {
  const layout = TEN_K();
  // maxScrollX = 186 + 10020 * 50 - 1000 = 500186.
  const first = LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 0 }, VIEW_10K, { mode: 'align' });
  assert.equal(first.found, true);
  assert.equal(first.scrollX, 0, 'clip 0 aligns to 0 - 8 -> clamped');
  assert.equal(first.fullyVisible, true);
  const mid = LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 5000 }, VIEW_10K, { mode: 'align' });
  assert.equal(mid.scrollX, 5000 * 50 - 8, 'mid clip aligns left edge at viewLeft - pad');
  assert.equal(mid.fullyVisible, true);
  const last = LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 9999 }, VIEW_10K, { mode: 'align' });
  assert.equal(last.scrollX, 9999 * 50 - 8);
  assert.ok(last.scrollX <= 500186);
  // A clip past the reachable scroll end cannot be fully brought in: the
  // target clamps to maxScrollX and fullyVisible tells the truth.
  const layout2 = tracksOf(packedTrack(10, 100)); // 10 x 100 s clips - each wider than the viewport
  const wide = LM.clipScrollTarget(layout2, { trackIndex: 0, clipIndex: 9 },
    { scrollX: 0, zoom: 1, viewportWidth: 1000 }, { mode: 'align' });
  assert.ok(wide.scrollX <= Math.max(0, 186 + 1020 * 50 - 1000));
});

test('clipScrollTarget: auto mode keeps the scroll when the clip is already visible', () => {
  const layout = HUNDRED();
  // Clip 10 spans [10, 11) s -> content [686, 736]. Visible at scrollX 450:
  // view [636, 1450] content coords. (viewLeftTime 9, viewRightTime 25.28.)
  const view = { scrollX: 450, zoom: 1, viewportWidth: 1000 };
  const r = LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 10 }, view); // default mode auto
  assert.equal(r.scrollX, 450, 'already visible -> no jump');
  assert.equal(r.found, true);
  // Off-screen clip -> the align target.
  const off = LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 50 }, view);
  assert.equal(off.scrollX, 50 * 50 - 8);
});

test('clipScrollTarget: junk/out-of-range positions degrade to found false', () => {
  const layout = HUNDRED();
  const w = [];
  const oob = LM.clipScrollTarget(layout, { trackIndex: 5, clipIndex: 0 }, VIEW_1000, { warn: (m) => w.push(m) });
  assert.equal(oob.found, false);
  assert.equal(oob.scrollX, 0);
  assert.ok(w.length >= 1);
  const oob2 = LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 100 }, VIEW_1000, { warn: () => {} });
  assert.equal(oob2.found, false);
  const junk = LM.clipScrollTarget(layout, 'nope', VIEW_1000, { warn: () => {} });
  assert.equal(junk.found, false);
  // Junk padPx -> default + warning.
  const w2 = [];
  const pad = LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 50 }, VIEW_1000, { mode: 'align', padPx: 'x', warn: (m) => w2.push(m) });
  assert.equal(pad.scrollX, 50 * 50 - 8, 'junk pad falls back to NAV_PAD_PX');
  assert.ok(w2.some((m) => m.includes('padPx')));
});

test('nextClipTarget: within-track steps are O(1) index arithmetic', () => {
  const layout = TEN_K();
  const next = LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 5000 }, 1, VIEW_10K);
  assert.equal(next.found, true);
  assert.equal(next.trackIndex, 0);
  assert.equal(next.clipIndex, 5001);
  assert.equal(next.scrollX, 5001 * 50 - 8);
  const prev = LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 5000 }, -1, VIEW_10K);
  assert.equal(prev.clipIndex, 4999);
  // Junk dir -> +1 + warning.
  const w = [];
  const junk = LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 10 }, 'x', VIEW_10K, { warn: (m) => w.push(m) });
  assert.equal(junk.clipIndex, 11);
  assert.ok(w.length >= 1);
});

test('nextClipTarget: boundary hops cross tracks; empty tracks are skipped; ends report found false', () => {
  // Track 0: 3 clips, track 1: empty, track 2: 5 clips.
  const layout = tracksOf(packedTrack(3, 1), packedTrack(0, 1), packedTrack(5, 2));
  const view = { scrollX: 0, zoom: 1, viewportWidth: 1000 };
  const fwd = LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 2 }, 1, view);
  assert.equal(fwd.found, true);
  assert.equal(fwd.trackIndex, 2, 'the empty middle track is skipped forward');
  assert.equal(fwd.clipIndex, 0);
  const back = LM.nextClipTarget(layout, { trackIndex: 2, clipIndex: 0 }, -1, view);
  assert.equal(back.trackIndex, 0, 'the empty middle track is skipped backward');
  assert.equal(back.clipIndex, 2);
  // Global ends.
  const endFwd = LM.nextClipTarget(layout, { trackIndex: 2, clipIndex: 4 }, 1, view);
  assert.equal(endFwd.found, false);
  const endBack = LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 0 }, -1, view);
  assert.equal(endBack.found, false);
  // Junk start position.
  const junk = LM.nextClipTarget(layout, { trackIndex: 9, clipIndex: 0 }, 1, view, { warn: () => {} });
  assert.equal(junk.found, false);
});

test('nextClipTarget at 10k: the last clip hop reports the end; targets stay clamped', () => {
  const layout = TEN_K();
  const end = LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 9999 }, 1, VIEW_10K);
  assert.equal(end.found, false, 'no clip after the 10k last one');
  const nearEnd = LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 9998 }, 1, VIEW_10K);
  assert.equal(nearEnd.clipIndex, 9999);
  assert.ok(nearEnd.scrollX <= 500186, 'the scroll target never passes maxScrollX');
});

test('locateClipAtTime: binary search equals the linear scan; gaps return -1', () => {
  // A gapped track: clips [5,6), [7,11), [12,15).
  const track = { starts: [5, 7, 12], ends: [6, 11, 15] };
  assert.equal(LM.locateClipAtTime(track, 2), -1, 'before the first clip');
  assert.equal(LM.locateClipAtTime(track, 5), 0);
  assert.equal(LM.locateClipAtTime(track, 5.999), 0);
  assert.equal(LM.locateClipAtTime(track, 6), -1, 'in the gap');
  assert.equal(LM.locateClipAtTime(track, 6.5), -1);
  assert.equal(LM.locateClipAtTime(track, 7), 1);
  assert.equal(LM.locateClipAtTime(track, 14.9), 2);
  assert.equal(LM.locateClipAtTime(track, 15), -1, 'at/past the last end');
  // Parity against the linear scan on a packed 10k layout.
  const n = 10000;
  const packed = { starts: Array.from({ length: n }, (_, i) => i), ends: Array.from({ length: n }, (_, i) => i + 1) };
  const rand = lcg(31337);
  for (let k = 0; k < 300; k++) {
    const t = rand() * (n + 2) - 1;
    let linear = -1;
    for (let i = 0; i < n; i++) {
      if (packed.starts[i] <= t && t < packed.ends[i]) { linear = i; break; }
    }
    assert.equal(LM.locateClipAtTime(packed, t), linear, `locate mismatch at t ${t}`);
  }
  // Junk tracks/times.
  assert.equal(LM.locateClipAtTime(null, 1), -1);
  assert.equal(LM.locateClipAtTime(track, 'x'), -1);
});

// ---------------------------------------------------------------------------
// 6. Virtualization threshold
// ---------------------------------------------------------------------------

test('shouldVirtualize: the >= boundary at 1999/2000/2001 (the S90-B byte-stability edge)', () => {
  assert.equal(LM.shouldVirtualize(1999).virtualize, false, 'threshold - 1 keeps the full-render path');
  assert.equal(LM.shouldVirtualize(2000).virtualize, true, 'threshold engages virtualization');
  assert.equal(LM.shouldVirtualize(2001).virtualize, true);
  assert.equal(LM.shouldVirtualize(0).virtualize, false);
  // The threshold is derived from the mirrored dense counts (header doc).
  assert.equal(LM.VIRTUALIZE_THRESHOLD, LM.LANE_LOD.DENSE_TIER2_COUNT + 500);
});

test('shouldVirtualize: threshold override + junk inputs degrade with warnings', () => {
  assert.equal(LM.shouldVirtualize(10, { threshold: 10 }).virtualize, true);
  assert.equal(LM.shouldVirtualize(9, { threshold: 10 }).virtualize, false);
  const w = [];
  const junkT = LM.shouldVirtualize(5, { threshold: 'x', warn: (m) => w.push(m) });
  assert.equal(junkT.threshold, 2000, 'junk threshold falls back to the default');
  assert.ok(w.length >= 1);
  const w2 = [];
  const junkN = LM.shouldVirtualize('x', { warn: (m) => w2.push(m) });
  assert.equal(junkN.nClips, 0);
  assert.equal(junkN.virtualize, false);
  assert.ok(w2.length >= 1);
  assert.ok(deepFrozen(junkN));
});

test('laneDrawPlan: below the threshold full-render, at/above it windowed', () => {
  const small = LM.laneDrawPlan(tracksOf(packedTrack(1500, 1)), VIEW_1000);
  assert.equal(small.virtualize, false);
  assert.equal(small.nClips, 1500);
  assert.equal(small.threshold, 2000);
  assert.ok(Array.isArray(small.windows));
  const big = LM.laneDrawPlan(tracksOf(packedTrack(2500, 1)), VIEW_1000);
  assert.equal(big.virtualize, true);
  assert.equal(big.nClips, 2500);
  assert.ok(big.range.tracks.length === 1);
  assert.ok(deepFrozen(big));
  // The plan's tier/detail ride the mirrored ladder.
  assert.ok(big.tier >= 0 && big.tier <= 2);
  assert.equal(typeof big.detail.title, 'boolean');
});

// ---------------------------------------------------------------------------
// 7. Hygiene: determinism, frozen outputs, warnings channel
// ---------------------------------------------------------------------------

test('determinism: every entry point returns deep-equal results across runs', () => {
  const layout = tracksOf(packedTrack(60, 1.5), packedTrack(20, 3), packedTrack(0, 1));
  const view = { scrollX: 300, zoom: 2, viewportWidth: 1200 };
  const run = () => [
    LM.computeVisibleRange(layout, view),
    LM.cullWindows(layout, view),
    LM.laneLodMetrics(layout, view),
    LM.miniMapGeometry({ durationSec: 90, miniMapWidthPx: 450, viewportWidthPx: 1200, zoom: 2, scrollX: 300 }),
    LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 30 }, view),
    LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 30 }, 1, view),
    LM.shouldVirtualize(2500),
    LM.laneDrawPlan(layout, view)
  ];
  const a = JSON.stringify(run());
  const b = JSON.stringify(run());
  assert.equal(a, b, 'identical inputs must yield byte-identical outputs');
});

test('inputs are never mutated; every structured output is deep-frozen', () => {
  const layout = tracksOf(packedTrack(10, 2));
  const snapshot = JSON.stringify(layout);
  const view = { scrollX: 100, zoom: 1, viewportWidth: 1000 };
  const results = [
    LM.computeVisibleRange(layout, view),
    LM.cullWindows(layout, view),
    LM.laneLodMetrics(layout, view),
    LM.miniMapGeometry({ durationSec: 20, miniMapWidthPx: 200 }),
    LM.clipScrollTarget(layout, { trackIndex: 0, clipIndex: 3 }, view),
    LM.nextClipTarget(layout, { trackIndex: 0, clipIndex: 3 }, -1, view),
    LM.shouldVirtualize(100),
    LM.laneDrawPlan(layout, view)
  ];
  for (const r of results) assert.ok(deepFrozen(r), 'every structured output must be deep-frozen');
  assert.equal(JSON.stringify(layout), snapshot, 'the layout input must never be mutated');
});

test('warnings ride both channels: result.warnings arrays and the opts.warn callback', () => {
  const seen = [];
  const r = LM.computeVisibleRange(HUNDRED(), { scrollX: -1, zoom: 'x', viewportWidth: -5 }, { warn: (m) => seen.push(m) });
  assert.deepEqual(r.warnings, seen, 'result.warnings and the callback carry the same messages');
  assert.ok(seen.length >= 3, 'negative scroll + junk zoom + junk width each warn');
  // No warnings on clean input.
  const clean = LM.computeVisibleRange(HUNDRED(), VIEW_1000);
  assert.deepEqual(clean.warnings, []);
});