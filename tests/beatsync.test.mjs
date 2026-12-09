// tests/beatsync.test.mjs - unit tests for the S38-A beat-sync engine
// (beatGrid + snapTimesToBeats in renderer/js/beat.js, montageToBeats in
// renderer/js/montage.js). Fully hermetic: synthetic metronome PCM built
// inline, no ffmpeg, no DOM, no files touched.
// NOTE: intentionally NOT registered in package.json (a concurrent agent
// owns that file; the lead registers this suite after S38-A completion) -
// run it directly:  node --test tests/beatsync.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const B = await core('beat');
const M = await core('montage');
const { beatGrid, snapTimesToBeats } = B;
const { montageToBeats } = M;

const SR = 48000;

// ---------- inline fixtures ----------

// Decaying tick train at a fixed tempo (metronome-like). The true onset
// time is the exact sample position round(t*SR)/SR, so detection can be
// scored against ground truth. Clicks are 4 ms decaying 880 Hz ticks -
// short enough that the ~8 ms RMS envelope plateau stays unambiguous.
function metronome({ bpm = 120, durationSec = 8, offsetSec = 0.25, amplitude = 0.6 } = {}) {
  const n = Math.round(durationSec * SR);
  const samples = new Float32Array(n);
  const period = 60 / bpm;
  const clickN = Math.max(16, Math.round(0.004 * SR)); // 192 samples
  const onsets = [];
  for (let t = offsetSec; t <= durationSec - 0.05; t += period) {
    const p = Math.round(t * SR);
    if (p + clickN >= n) break;
    onsets.push(p / SR);
    for (let i = 0; i < clickN; i++) {
      samples[p + i] += amplitude * Math.exp(-3 * i / clickN) * Math.cos(2 * Math.PI * 880 * i / SR);
    }
  }
  return { samples, onsets, period };
}

// Clicks at arbitrary (irregular) times - the tempo must NOT be stable.
function clicksAt(times, opts = {}) {
  const durationSec = opts.durationSec != null ? opts.durationSec : times[times.length - 1] + 1;
  const n = Math.round(durationSec * SR);
  const samples = new Float32Array(n);
  const clickN = Math.max(16, Math.round(0.004 * SR));
  const onsets = [];
  for (const t of times) {
    const p = Math.round(t * SR);
    if (p + clickN >= n) continue;
    onsets.push(p / SR);
    for (let i = 0; i < clickN; i++) {
      samples[p + i] += 0.6 * Math.exp(-3 * i / clickN) * Math.cos(2 * Math.PI * 880 * i / SR);
    }
  }
  return { samples, onsets };
}

const nearest = (list, x) => Math.min(...list.map(v => Math.abs(v - x)));

// ---------- 1. beatGrid accuracy on synthetic metronomes ----------

test('beatGrid: metronome onsets detected within +-20ms (90/120/140 bpm)', () => {
  for (const bpm of [90, 120, 140]) {
    const { samples, onsets } = metronome({ bpm, durationSec: 8 });
    const grid = beatGrid(samples, SR);
    assert.deepEqual(grid.warnings, [], `bpm ${bpm}: clean run must not warn`);
    assert.ok(Array.isArray(grid.beats) && grid.beats.length >= onsets.length - 1,
      `bpm ${bpm}: expected ~${onsets.length} beats, got ${grid.beats.length}`);
    for (const o of onsets) {
      const d = nearest(grid.beats, o);
      assert.ok(d <= 0.02, `bpm ${bpm}: onset ${o.toFixed(3)}s not matched within 20ms (got ${(d * 1000).toFixed(1)}ms)`);
    }
    for (const b of grid.beats) {
      const d = nearest(onsets, b);
      assert.ok(d <= 0.02, `bpm ${bpm}: beat ${b}s is ${(d * 1000).toFixed(1)}ms from any true onset`);
    }
    // strictly increasing, ms-rounded
    for (let i = 1; i < grid.beats.length; i++) {
      assert.ok(grid.beats[i] > grid.beats[i - 1], 'beats strictly increasing');
    }
  }
});

// ---------- 2. tempo stability + confidence ----------

test('beatGrid: bpm estimate is stable on a metronome', () => {
  const { samples } = metronome({ bpm: 120, durationSec: 8 });
  const grid = beatGrid(samples, SR);
  assert.ok(Math.abs(grid.bpm - 120) <= 1, `bpm ${grid.bpm} ~= 120`);
  assert.ok(grid.confidence > 0.8, `confidence ${grid.confidence} > 0.8`);
});

test('beatGrid: irregular onsets -> bpm 0, low confidence, warning', () => {
  const { samples, onsets } = clicksAt([0.3, 0.9, 1.4, 2.2, 2.5, 3.4, 4.0]);
  const grid = beatGrid(samples, SR);
  assert.equal(grid.bpm, 0, 'no stable tempo on irregular clicks');
  assert.ok(grid.confidence < 0.6, `confidence ${grid.confidence} < 0.6`);
  assert.equal(grid.beats.length, onsets.length, 'all irregular clicks still detected');
  assert.ok(grid.warnings.length >= 1, 'instability is surfaced as a warning');
});

// ---------- 3. min-interval enforcement ----------

test('beatGrid: default minIntervalSec (0.25s) is enforced on dense clicks', () => {
  // 400 bpm = 0.15s onsets, tighter than the 0.25s minimum
  const { samples } = metronome({ bpm: 400, durationSec: 6 });
  const grid = beatGrid(samples, SR);
  assert.ok(grid.beats.length >= 2, 'some beats survive the interval gate');
  for (let i = 1; i < grid.beats.length; i++) {
    const gap = grid.beats[i] - grid.beats[i - 1];
    assert.ok(gap >= 0.25 - 1e-6, `spacing ${gap}s >= minIntervalSec`);
  }
});

test('beatGrid: custom minIntervalSec is enforced', () => {
  const { samples, onsets } = metronome({ bpm: 120, durationSec: 8 }); // IOI 0.5s
  const grid = beatGrid(samples, SR, { minIntervalSec: 0.6 });
  assert.ok(grid.beats.length >= 2);
  assert.ok(grid.beats.length < onsets.length, 'tighter gate drops onsets');
  for (let i = 1; i < grid.beats.length; i++) {
    const gap = grid.beats[i] - grid.beats[i - 1];
    assert.ok(gap >= 0.6 - 1e-6, `spacing ${gap}s >= 0.6s`);
  }
});

// ---------- 4. snapTimesToBeats ----------

test('snapTimesToBeats: snaps within maxSnapSec with signed deltas, keeps beyond', () => {
  const grid = { beats: [0, 1, 2, 3] };
  const out = snapTimesToBeats([0.9, 1.15, 1.3, 2.6, 0.05], grid, { maxSnapSec: 0.25 });
  assert.deepEqual(out, [
    { time: 1, snapped: true, deltaSec: 0.1 },     // 0.9  -> 1.0   (+0.1)
    { time: 1, snapped: true, deltaSec: -0.15 },   // 1.15 -> 1.0   (-0.15)
    { time: 1.3, snapped: false, deltaSec: 0 },    // 0.3 from 1.0, 0.7 from 2.0 -> keep
    { time: 2.6, snapped: false, deltaSec: 0 },    // 0.4/0.6 away -> keep
    { time: 0, snapped: true, deltaSec: -0.05 }    // 0.05 -> 0     (-0.05)
  ]);
});

test('snapTimesToBeats: ties pick the earlier beat; bare-array and empty grids', () => {
  const out = snapTimesToBeats([0.5], [0, 1], { maxSnapSec: 0.6 });
  assert.deepEqual(out, [{ time: 0, snapped: true, deltaSec: -0.5 }], 'tie -> earlier beat');
  const kept = snapTimesToBeats([1.5, 2.5], { beats: [] });
  assert.deepEqual(kept, [
    { time: 1.5, snapped: false, deltaSec: 0 },
    { time: 2.5, snapped: false, deltaSec: 0 }
  ], 'empty grid keeps every time');
  const junkGrid = snapTimesToBeats([1.5], null);
  assert.deepEqual(junkGrid, [{ time: 1.5, snapped: false, deltaSec: 0 }], 'junk grid keeps every time');
});

test('snapTimesToBeats: works on real beatGrid output', () => {
  const { samples, onsets } = metronome({ bpm: 120, durationSec: 8 });
  const grid = beatGrid(samples, SR);
  const out = snapTimesToBeats([onsets[3] + 0.08], grid);
  assert.equal(out.length, 1);
  assert.equal(out[0].snapped, true);
  assert.ok(Math.abs(out[0].time - onsets[3]) <= 0.02,
    `snapped onto the detected beat near ${onsets[3]}s`);
});

// ---------- 5. montageToBeats plan shape + beat alignment ----------

test('montageToBeats: applier-compatible plan with cuts exactly on beats', () => {
  const beats = [0.5, 1, 1.5, 2, 2.5, 3];
  const plan = montageToBeats({
    beatTimes: beats, clipCount: 2, clipDurationSec: 0.5,
    opts: { mediaIds: ['a', 'b'], transitionDuration: 0.2 }
  });
  // plan shape = planMontage contract + warnings
  assert.deepEqual(Object.keys(plan).sort(), ['beatSynced', 'clips', 'shots', 'total', 'warnings']);
  assert.deepEqual(plan.warnings, [], 'clean input -> no warnings');
  assert.equal(plan.beatSynced, true);
  assert.equal(plan.shots, plan.clips.length);
  assert.equal(plan.clips.length, 6);
  assert.deepEqual(plan.clips.map(c => c.mediaId), ['a', 'b', 'a', 'b', 'a', 'b'], 'clips cycle');
  // every clip carries exactly the applier's clip fields
  assert.deepEqual(Object.keys(plan.clips[0]), ['mediaId', 'start', 'inPoint', 'duration', 'transition']);
  // visible cut of clip k (start + duration - transition) lands ON beat k
  for (let k = 0; k < 5; k++) {
    const c = plan.clips[k];
    assert.ok(c.transition, `clip ${k} carries an outgoing transition`);
    assert.equal(c.inPoint, 0);
    const cut = c.start + c.duration - c.transition.duration;
    assert.ok(Math.abs(cut - beats[k]) <= 0.002,
      `clip ${k} cut ${cut}s lands on beat ${beats[k]}s`);
  }
  assert.equal(plan.clips[5].transition, null, 'last clip carries no transition');
  assert.equal(plan.clips[5].start, 2.5);
  assert.equal(plan.total, 3, 'plan ends on the last beat');
});

test('montageToBeats: sparse beats -> cut every N beats; clipDurationSec 1.0 at 0.5s beats', () => {
  const beats = [0.5, 1, 1.5, 2, 2.5, 3];
  const plan = montageToBeats({
    beatTimes: beats, clipCount: 3, clipDurationSec: 1,
    opts: { mediaIds: ['a', 'b'] } // 2 ids for 3 slots -> cycle warning
  });
  assert.equal(plan.beatSynced, true);
  assert.equal(plan.clips.length, 3);
  assert.deepEqual(plan.clips.map(c => c.mediaId), ['a', 'b', 'a']);
  // minShot (0.55s) forces 2-beat shots: cuts land on beats[1] and beats[2]
  const cut0 = plan.clips[0].start + plan.clips[0].duration - plan.clips[0].transition.duration;
  const cut1 = plan.clips[1].start + plan.clips[1].duration - plan.clips[1].transition.duration;
  assert.ok(Math.abs(cut0 - 1) <= 0.002, `cut0 ${cut0} on beat 1.0`);
  assert.ok(Math.abs(cut1 - 2) <= 0.002, `cut1 ${cut1} on beat 2.0`);
  assert.equal(plan.total, 3);
  assert.ok(plan.warnings.some(w => w.includes('cycle')), 'mediaIds cycling is warned');
});

test('montageToBeats: sparse beat gaps raise the shot length (warning) but keep cuts on beats', () => {
  const plan = montageToBeats({
    beatTimes: [0, 2, 4, 6], clipCount: 1, clipDurationSec: 0.4,
    opts: { mediaIds: ['solo'] }
  });
  assert.ok(plan.warnings.some(w => w.includes('raised')), 'shot-length raise is warned');
  assert.equal(plan.clips.length, 3);
  const cut0 = plan.clips[0].start + plan.clips[0].duration - plan.clips[0].transition.duration;
  const cut1 = plan.clips[1].start + plan.clips[1].duration - plan.clips[1].transition.duration;
  assert.ok(Math.abs(cut0 - 2) <= 0.002, `cut0 ${cut0} on beat 2.0`);
  assert.ok(Math.abs(cut1 - 4) <= 0.002, `cut1 ${cut1} on beat 4.0`);
  assert.equal(plan.total, 6, 'plan ends on the last beat');
});

// ---------- 6. montageToBeats junk + loud failures ----------

test('montageToBeats: junk beats -> empty plan; invalid clipCount throws', () => {
  const empty = montageToBeats({ beatTimes: [], clipCount: 2 });
  assert.deepEqual(empty.clips, []);
  assert.equal(empty.beatSynced, false);
  assert.equal(empty.total, 0);
  assert.ok(empty.warnings.length >= 1);

  const single = montageToBeats({ beatTimes: [1], clipCount: 2 });
  assert.deepEqual(single.clips, [], 'one beat cannot beat-sync');

  assert.throws(() => montageToBeats({}), /clipCount/, 'missing clipCount throws (planner fails loudly)');
  const noBeats = montageToBeats({ clipCount: 2 });
  assert.deepEqual(noBeats.clips, [], 'missing beatTimes -> empty plan + warning');
  assert.ok(noBeats.warnings.length >= 1);

  for (const bad of [0, -1, 1.5, 'x', null, undefined, NaN]) {
    assert.throws(() => montageToBeats({ beatTimes: [0.5, 1, 1.5], clipCount: bad }),
      /clipCount/, `clipCount ${String(bad)} must throw`);
  }

  const dirty = montageToBeats({ beatTimes: [0.5, 'x', -1, 1, 1], clipCount: 1 });
  assert.ok(dirty.warnings.some(w => w.includes('dropped')), 'junk beat entries are dropped with a warning');
  assert.ok(dirty.clips.length >= 1, 'the surviving beats [0.5, 1] still plan');
});

// ---------- 7. determinism ----------

test('determinism: repeated calls deep-equal (all three functions)', () => {
  const { samples } = metronome({ bpm: 120, durationSec: 4 });
  assert.deepEqual(beatGrid(samples, SR), beatGrid(samples, SR), 'beatGrid');
  const beats = [0.5, 1, 1.5, 2];
  assert.deepEqual(
    montageToBeats({ beatTimes: beats, clipCount: 2 }),
    montageToBeats({ beatTimes: beats, clipCount: 2 }), 'montageToBeats');
  assert.deepEqual(
    snapTimesToBeats([0.6, 1.4], { beats }),
    snapTimesToBeats([0.6, 1.4], { beats }), 'snapTimesToBeats');
});

// ---------- 8. purity (frozen inputs + copy compare) ----------

test('purity: inputs are never mutated', () => {
  const { samples } = metronome({ bpm: 120, durationSec: 2 });
  const copy = new Float32Array(samples);
  const frozenOpts = Object.freeze({ minIntervalSec: 0.3 });
  // (V8 refuses Object.freeze on typed arrays with elements, so the frozen
  // plain-array form exercises the same no-mutation guarantee on the input)
  const frozenArr = Object.freeze(Array.from(samples));
  beatGrid(frozenArr, SR, frozenOpts);
  assert.deepEqual(new Float32Array(frozenArr), copy, 'samples untouched');
  assert.deepEqual(frozenOpts, { minIntervalSec: 0.3 }, 'opts untouched');

  const times = Object.freeze([0.6, 1.4]);
  snapTimesToBeats(times, { beats: [0.5, 1, 1.5] });
  assert.deepEqual(times, [0.6, 1.4], 'times untouched');

  const beats = Object.freeze([0.5, 1, 1.5, 2]);
  montageToBeats({ beatTimes: beats, clipCount: 2 });
  assert.deepEqual(beats, [0.5, 1, 1.5, 2], 'beatTimes untouched');
});

// ---------- 9. PCM contract: plain arrays like correlationSync ----------

test('beatGrid: accepts plain arrays with non-finite entries zeroed', () => {
  const { samples } = metronome({ bpm: 120, durationSec: 4 });
  const arr = Array.from(samples);
  arr[100] = NaN;      // silence region before the first click: no effect
  arr[101] = Infinity;
  const g1 = beatGrid(arr, SR);
  const g2 = beatGrid(samples, SR);
  assert.deepEqual(g1.beats, g2.beats, 'zeroed junk entries do not shift detection');
  assert.equal(g1.confidence, g2.confidence);
});

// ---------- 10. junk tolerance ----------

test('beatGrid: junk/empty/silent input -> empty grid + warnings, never throws', () => {
  const { samples } = metronome({ bpm: 120, durationSec: 1 });
  const zeros = new Float32Array(SR);
  const nans = new Float32Array(SR).fill(NaN);
  const cases = [
    [null, SR], [undefined, SR], [{}, SR], ['x', SR],
    [new Float32Array(0), SR], [samples.subarray(0, 100), SR],
    [zeros, SR], [nans, SR],
    [samples, 0], [samples, -44100], [samples, NaN], [samples, 'x']
  ];
  for (const [s, sr] of cases) {
    const g = beatGrid(s, sr);
    assert.deepEqual(g.beats, [], `beats empty for (${String(s)?.slice?.(0, 12) ?? String(s)}, ${sr})`);
    assert.equal(g.confidence, 0, 'confidence 0');
    assert.equal(g.bpm, 0, 'bpm 0');
    assert.ok(Array.isArray(g.warnings) && g.warnings.length >= 1, 'a warning explains the junk');
  }
});

test('snapTimesToBeats: junk times/grid degrade gracefully', () => {
  assert.deepEqual(snapTimesToBeats(null, { beats: [1] }), []);
  assert.deepEqual(snapTimesToBeats(undefined, null), []);
  const out = snapTimesToBeats([1, NaN, 'x', 2, Infinity], { beats: [1.9] });
  assert.deepEqual(out, [
    { time: 1, snapped: false, deltaSec: 0 },        // 0.9 from the only beat -> keep
    { time: 1.9, snapped: true, deltaSec: -0.1 }     // 2 -> 1.9
  ], 'non-finite entries dropped, the rest snap/keep normally');
});

// ---------- 11. runtime sanity on 60s-scale synthetics ----------

test('runtime sanity: 60s synthetic beat grid + montage stay fast (measured)', () => {
  const { samples, onsets } = metronome({ bpm: 120, durationSec: 60 });
  const t0 = performance.now();
  const grid = beatGrid(samples, SR);
  const msGrid = performance.now() - t0;
  console.log(`[beatsync] beatGrid 60s @48kHz (${onsets.length} true onsets, ${samples.length} samples): ` +
    `${msGrid.toFixed(1)} ms -> ${grid.beats.length} beats, bpm ${grid.bpm}, confidence ${grid.confidence}`);
  assert.ok(grid.beats.length >= onsets.length - 2, 'coverage on the 60s synthetic');
  for (let i = 1; i < grid.beats.length; i++) {
    assert.ok(grid.beats[i] - grid.beats[i - 1] >= 0.25 - 1e-6, 'min interval holds at scale');
  }
  assert.ok(Math.abs(grid.bpm - 120) <= 1, 'tempo estimate holds at scale');
  assert.ok(msGrid < 5000, `beatGrid runtime ${msGrid.toFixed(1)}ms within budget`);

  const t1 = performance.now();
  const plan = montageToBeats({ beatTimes: grid.beats, clipCount: 3 });
  const msPlan = performance.now() - t1;
  console.log(`[beatsync] montageToBeats on ${grid.beats.length} beats: ${msPlan.toFixed(1)} ms -> ${plan.shots} shots`);
  assert.ok(plan.shots > 0 && plan.shots <= 500, 'shot cap respected');
  assert.ok(msPlan < 2000, `montageToBeats runtime ${msPlan.toFixed(1)}ms within budget`);
});
// =====================================================================
// 12. S38-B (task-77) - GUI session helpers (pure): snapClipBoundaries
// (the 🥁 snap-preview row math) + beatCoverage (the ⚡ montage-preview
// beat-coverage math). Same hermetic style: inline fixtures, no DOM.
// =====================================================================

const { snapClipBoundaries, beatCoverage } = B;

test('snapClipBoundaries: one row per clip boundary, sorted by original start', () => {
  const clips = [
    { id: 'c2', start: 2.1 },
    { id: 'c0', start: 0.05 },
    { id: 'c1', start: 1.1 }
  ];
  const rows = snapClipBoundaries(clips, { beats: [0, 1, 2, 3] }, { maxSnapSec: 0.25 });
  assert.deepEqual(rows.map(r => r.clipId), ['c0', 'c1', 'c2'], 'rows follow start order');
  assert.deepEqual(rows[0], { clipId: 'c0', time: 0.05, newTime: 0, snapped: true, deltaSec: -0.05 });
  assert.deepEqual(rows[1], { clipId: 'c1', time: 1.1, newTime: 1, snapped: true, deltaSec: -0.1 });
  assert.deepEqual(rows[2], { clipId: 'c2', time: 2.1, newTime: 2, snapped: true, deltaSec: -0.1 });
  // newTime = time + deltaSec for every row
  for (const r of rows) {
    assert.equal(r.newTime, Math.round((r.time + r.deltaSec) * 1000) / 1000);
  }
});

test('snapClipBoundaries: beyond maxSnapSec -> kept row; junk clips dropped', () => {
  const rows = snapClipBoundaries(
    [{ id: 'a', start: 1.5 }, { id: 'b', start: 2.6 }, null, { id: '', start: 1 }, { start: 1 }, { id: 'c', start: 'x' }],
    { beats: [0, 1, 2, 3] }, { maxSnapSec: 0.25 }
  );
  // only a + b survive (string id + finite start); 1.5 is 0.5 from the
  // nearest beat -> kept; 2.6 is 0.4/0.6 away -> kept
  assert.deepEqual(rows, [
    { clipId: 'a', time: 1.5, newTime: 1.5, snapped: false, deltaSec: 0 },
    { clipId: 'b', time: 2.6, newTime: 2.6, snapped: false, deltaSec: 0 }
  ]);
  assert.deepEqual(snapClipBoundaries([], { beats: [1] }), [], 'empty input');
  assert.deepEqual(snapClipBoundaries(null, null), [], 'junk input');
});

test('snapClipBoundaries: bare-array grid + the maxSnapSec radius boundary', () => {
  const rows = snapClipBoundaries([{ id: 'a', start: 1.25 }], [1, 2], { maxSnapSec: 0.25 });
  // 1.25 is exactly 0.25 from beat 1 (and 0.75 from 2) -> snaps (<= radius)
  assert.deepEqual(rows[0], { clipId: 'a', time: 1.25, newTime: 1, snapped: true, deltaSec: -0.25 });
});

test('beatCoverage: a montageToBeats plan scores full coverage', () => {
  const beats = [0.5, 1, 1.5, 2, 2.5, 3];
  const plan = M.montageToBeats({
    beatTimes: beats, clipCount: 2, clipDurationSec: 0.5,
    opts: { mediaIds: ['a', 'b'], transitionDuration: 0.2 }
  });
  // 6 clips: cuts of clips 0..4 land ON beats[0..4] (section 5 contract),
  // the transition-less last clip ends on beat 3 -> every cut is on a beat
  assert.deepEqual(beatCoverage(plan, beats), { cuts: 6, onBeat: 6, beatCount: 6, coverage: 1 });
});

test('beatCoverage: broken plan / missing beats degrade, tolerance is exact', () => {
  const plan = { clips: [
    { start: 0, duration: 1, transition: { type: 'fade', duration: 0.2 } }, // cut 0.8
    { start: 1, duration: 1, transition: null }                              // cut 2 (no overlap)
  ] };
  const cov = beatCoverage(plan, [0, 0.5, 1.5, 2.5]);
  // cut 0.8 is 0.2/0.3 from its nearest beats, cut 2 is 0.5 away -> none on
  assert.deepEqual(cov, { cuts: 2, onBeat: 0, beatCount: 4, coverage: 0 });
  // a cut exactly on a beat counts
  const cov2 = beatCoverage({ clips: [{ start: 0, duration: 1.2, transition: { duration: 0.2 } }] }, [1]);
  assert.equal(cov2.onBeat, 1, 'cut 1.0 lands on beat 1');
  // junk degrades to zeros, never throws
  assert.deepEqual(beatCoverage(null, null), { cuts: 0, onBeat: 0, beatCount: 0, coverage: 0 });
  assert.deepEqual(beatCoverage({ clips: 'x' }, [1, 2]), { cuts: 0, onBeat: 0, beatCount: 2, coverage: 0 });
  // the default tolerance (0.01s) is exact: 11ms away is off, 20ms radius on
  assert.equal(beatCoverage({ clips: [{ start: 0, duration: 1.011, transition: null }] }, [1]).onBeat, 0);
  assert.equal(beatCoverage({ clips: [{ start: 0, duration: 1.011, transition: null }] }, [1], { toleranceSec: 0.02 }).onBeat, 1);
});

test('purity: S38-B helpers do not mutate their inputs', () => {
  const clips = Object.freeze([
    Object.freeze({ id: 'a', start: 1.1 }),
    Object.freeze({ id: 'b', start: 2.6 })
  ]);
  snapClipBoundaries(clips, Object.freeze([0, 1, 2]));
  assert.equal(clips[0].start, 1.1, 'clip starts untouched');
  const plan = { clips: [{ start: 0, duration: 1, transition: { duration: 0.2 } }] };
  const planCopy = JSON.parse(JSON.stringify(plan));
  beatCoverage(plan, [0.5, 1]);
  assert.deepEqual(plan, planCopy, 'plan untouched');
});