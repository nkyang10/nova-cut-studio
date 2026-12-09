// tests/highlights.test.mjs - unit tests for the Shorts Factory engine
// (renderer/js/highlights.js). Fully hermetic: small synthetic projects built
// inline, no ffmpeg, no DOM, no files touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const H = await core('highlights');
const {
  HIGHLIGHT_DEFAULTS, collectSignals, scoreSegments, planShorts, shortsSummary
} = H;

// ---------- inline fixtures ----------

const clip = (id, mediaId, start, duration, extra = {}) =>
  ({ id, mediaId, start, duration, inPoint: 0, speed: 1, ...extra });
const marker = (id, time, label = '') => ({ id, time, label });
const project = (clips, extra = {}) => ({
  name: 't', width: 1920, height: 1080, fps: 30,
  tracks: [{ id: 't1', kind: 'video', name: 'V1', clips }],
  media: [], markers: [], ...extra
});

// ---------- HIGHLIGHT_DEFAULTS ----------

test('HIGHLIGHT_DEFAULTS matches the frozen contract', () => {
  assert.equal(HIGHLIGHT_DEFAULTS.targetSec, 50);
  assert.equal(HIGHLIGHT_DEFAULTS.minSec, 15);
  assert.equal(HIGHLIGHT_DEFAULTS.maxSec, 90);
  assert.equal(HIGHLIGHT_DEFAULTS.padSec, 2);
  assert.equal(HIGHLIGHT_DEFAULTS.markerWeight, 10);
  assert.equal(HIGHLIGHT_DEFAULTS.sceneDensityWeight, 1.5);
  assert.equal(HIGHLIGHT_DEFAULTS.beatAlignWeight, 2);
  assert.deepEqual(HIGHLIGHT_DEFAULTS.hookLabelWeights, { hook: 3, gold: 3, funny: 2, best: 2, wow: 2 });
});

// ---------- collectSignals ----------

test('collectSignals: empty / garbage project yields empty signals', () => {
  const expected = { markers: [], beats: [], scenesByMedia: {}, videoClips: [], silencesByMedia: {} };
  assert.deepEqual(collectSignals(null), expected);
  assert.deepEqual(collectSignals(undefined), expected);
  assert.deepEqual(collectSignals({}), expected);
  assert.deepEqual(collectSignals({ tracks: [null, { id: 't', kind: 'video' }] }), expected);
});

test('collectSignals: defensive extraction from a dirty project', () => {
  const dirty = {
    tracks: [
      null,
      { id: 't1', kind: 'video', name: 'V', clips: [
        null,
        { id: '', mediaId: 'm1', start: 0, duration: 10 },            // no id -> dropped
        { id: 'c1', mediaId: 'm1', start: 0, duration: NaN },         // NaN duration -> dropped
        { id: 'c2', mediaId: 'm1', start: 5, duration: 10, speed: 0 } // bad speed -> normalized to 1
      ] },
      { id: 't2', kind: 'audio', name: 'A', clips: [ { id: 'a1', mediaId: 'music', start: 0, duration: 100 } ] }
    ],
    markers: [
      { id: 'mk1', time: 5, label: 'x' },
      { id: 'bad', time: NaN },
      { id: 'neg', time: -3, label: 'neg' },
      null,
      { id: 'nolabel', time: 8 }
    ],
    beats: { mediaId: 'music', times: [3, 1, '2', NaN, 2] },
    shortsScenes: { m1: [ { time: '7', score: 0.4 }, { time: NaN }, null ] }
  };
  const sig = collectSignals(dirty);
  assert.deepEqual(sig.videoClips, [
    { id: 'c2', trackId: 't1', mediaId: 'm1', start: 5, duration: 10, inPoint: 0, speed: 1 }
  ]);
  assert.deepEqual(sig.markers, [
    { id: 'mk1', time: 5, label: 'x' },
    { id: 'nolabel', time: 8, label: '' }
  ]);
  assert.deepEqual(sig.beats, [1, 2, 3]); // sorted, numeric-coerced, deduped
  assert.deepEqual(sig.scenesByMedia, { m1: [ { time: 7, score: 0.4 } ] });
  assert.deepEqual(sig.silencesByMedia, {});
});

test('collectSignals: opts.scenesByMedia overrides project.shortsScenes; silences pass through', () => {
  const p = project([clip('c1', 'm1', 0, 60)], { shortsScenes: { m1: [{ time: 1 }] } });
  const sig = collectSignals(p, { scenesByMedia: { m2: [{ time: 2 }] }, silencesByMedia: { m1: [{ start: 3, end: 5 }] } });
  assert.deepEqual(sig.scenesByMedia, { m2: [ { time: 2, score: null } ] });
  assert.deepEqual(sig.silencesByMedia, { m1: [ { start: 3, end: 5, duration: 2 } ] });
});

// ---------- scoreSegments: candidate construction ----------

test('scoreSegments: marker windows beat empty fallbacks in score', () => {
  const longClip = clip('c1', 'm1', 0, 120);
  // (a) marker project: one marker-anchored window
  const withMarker = scoreSegments(collectSignals(project([longClip], { markers: [marker('mk1', 60, 'HOOK')] })));
  assert.equal(withMarker.length, 1);
  assert.equal(withMarker[0].anchor.type, 'marker');
  assert.equal(withMarker[0].start, 33); // 60 - (25 + 2)
  assert.equal(withMarker[0].end, 87);
  assert.equal(withMarker[0].score, 13); // markerWeight 10 + hook 3
  // (c) fallback project: no markers/scenes -> evenly spaced windows over the long clip
  const fallback = scoreSegments(collectSignals(project([longClip])));
  assert.equal(fallback.length, 2); // k = floor(120 / 50) = 2, centres 30 and 90, half 25
  assert.deepEqual(fallback.map(s => [s.start, s.end]), [[5, 55], [65, 115]]);
  assert.ok(fallback.every(s => s.anchor.type === 'window'));
  assert.ok(fallback.every(s => s.score === 0));
  // the marker window outscores the empty fallbacks
  assert.ok(withMarker[0].score > fallback[0].score);
});

test('scoreSegments: fallback only when (a)/(b) yield nothing; short clips get no fallback', () => {
  // marker exists -> no fallback windows even though the clip is long
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 120)], { markers: [marker('mk1', 60)] }
  )));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].anchor.type, 'marker');
  // clip shorter than fallbackMinClipSec (60) with no markers -> no candidates
  assert.deepEqual(scoreSegments(collectSignals(project([clip('c1', 'm1', 0, 30)]))), []);
});

test('scoreSegments: label weights apply case-insensitively', () => {
  const clips = [clip('c1', 'm1', 0, 200)];
  // markers far apart so their windows (half 27) never overlap: 23-77, 83-137, 143-197
  const segs = scoreSegments(collectSignals(project(clips, {
    markers: [marker('a', 50, 'HOOK'), marker('b', 110, 'hOoK the drop'), marker('c', 170, 'meh')]
  })));
  assert.equal(segs.length, 3);
  const byStart = segs.slice().sort((x, y) => x.start - y.start);
  assert.equal(byStart[0].score, 13); // 10 + hook 3
  assert.equal(byStart[1].score, 13); // substring 'hook' inside 'hOoK the drop'
  assert.equal(byStart[2].score, 10); // no match
  assert.ok(byStart[0].reasons[0].includes('hook +3'));
  assert.ok(!byStart[2].reasons[0].includes('(')); // no match detail for 'meh'
});

test('scoreSegments: multiple label matches sum; custom hookLabelWeights via opts', () => {
  const clips = [clip('c1', 'm1', 0, 200)];
  const segs = scoreSegments(collectSignals(project(clips, {
    markers: [marker('a', 50, 'GOLD best moment'), marker('b', 120, 'wow')]
  })));
  const byStart = segs.slice().sort((x, y) => x.start - y.start);
  assert.equal(byStart[0].score, 15); // 10 + gold 3 + best 2
  assert.equal(byStart[1].score, 12); // 10 + wow 2
  const custom = scoreSegments(collectSignals(project(clips, {
    markers: [marker('a', 50, 'Spicy take')]
  })), { hookLabelWeights: { spicy: 7 } });
  assert.equal(custom[0].score, 17); // 10 + 7
});

test('scoreSegments: beat alignment near start/center adds points', () => {
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('mk1', 100)],           // window [73, 127], centre 100
    beats: { bpm: 120, times: [73.2, 100, 118] }
  });
  const segs = scoreSegments(collectSignals(p));
  assert.equal(segs.length, 1);
  // 73.2 near start (0.2 <= 0.5), 100 near centre, 118 counts for neither -> 2 beats
  assert.equal(segs[0].score, 14); // 10 + 2*2
  assert.ok(segs[0].reasons.some(r => r.includes('beat align: 2 near start/center +4')));
});

test('scoreSegments: scene density inside the window adds points', () => {
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('mk1', 100)], // window [73, 127]
    shortsScenes: { m1: [{ time: 80 }, { time: 100 }, { time: 130 }] } // sparse: gaps 20 > clusterGapSec 5
  });
  const segs = scoreSegments(collectSignals(p));
  assert.equal(segs.length, 1); // no cluster formed
  assert.equal(segs[0].score, 13); // 10 + 1.5 * 2 changes inside [73, 127]
  assert.ok(segs[0].reasons.some(r => r.includes('scene density: 2 changes +3')));
});

test('scoreSegments: dense scene cluster becomes a scene-anchored window (speed-mapped)', () => {
  // clip [0,40] timeline, speed 2, inPoint 5 -> used source [5, 85]
  // source scenes 15, 17, 19 -> timeline (t - 5) / 2 = 5, 6, 7; gaps 1 <= 5, count 3
  const p = project([clip('c1', 'm1', 0, 40, { speed: 2, inPoint: 5 })], {
    shortsScenes: { m1: [{ time: 15 }, { time: 17 }, { time: 19 }] }
  });
  const segs = scoreSegments(collectSignals(p));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].anchor.type, 'scene');
  assert.equal(segs[0].anchor.center, 6);
  assert.equal(segs[0].anchor.count, 3);
  assert.equal(segs[0].start, 0); // 6 - 27 clamped to the clip span [0, 40]
  assert.equal(segs[0].end, 33);
  assert.equal(segs[0].score, 4.5); // 1.5 * 3 changes
});

test('scoreSegments: sparse scene runs do NOT form clusters', () => {
  // clip shorter than fallbackMinClipSec (60) -> no fallback; scene gaps 7/13 > 5
  // -> no cluster either
  const p = project([clip('c1', 'm1', 0, 30)], {
    shortsScenes: { m1: [{ time: 5 }, { time: 12 }, { time: 25 }] }
  });
  const segs = scoreSegments(collectSignals(p));
  assert.deepEqual(segs, []); // no markers, no clusters, no fallback
});

test('scoreSegments: heavy silence overlap penalises; small overlap does not', () => {
  const base = {
    markers: [marker('mk1', 100)], // window [73, 127], duration 54
    clips: [clip('c1', 'm1', 0, 200)]
  };
  const heavy = scoreSegments({ ...base, silencesByMedia: { m1: [{ start: 80, end: 120 }] } });
  assert.equal(heavy[0].score, -5); // 10 - 15; overlap 40/54 = 74% >= 35%
  assert.ok(heavy[0].reasons.some(r => r.includes('heavy silence overlap 74% -15')));
  const light = scoreSegments({ ...base, silencesByMedia: { m1: [{ start: 73, end: 76 }] } });
  assert.equal(light[0].score, 10); // 3/54 = 5.5% < 35% -> no penalty
  assert.ok(!light[0].reasons.some(r => r.includes('silence')));
});

// ---------- scoreSegments: clamping + merge ----------

test('scoreSegments: windows clamp to the clip span', () => {
  // marker at 2 on [0,100]: raw [-25, 29] -> clamped [0, 29]
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 100)], { markers: [marker('mk1', 2)] }
  )));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].start, 0);
  assert.equal(segs[0].end, 29);
  assert.equal(segs[0].duration, 29);
  assert.equal(segs[0].score, 10); // marker still inside the clamped window
});

test('scoreSegments: maxSec caps the window, pivot on the anchor', () => {
  // marker at 50 on [0,100], targetSec 200: raw [-52,152] -> clamp [0,100] (100 > 90)
  // -> shrink around the anchor: [5, 95]
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 100)], { markers: [marker('mk1', 50)] }
  )), { targetSec: 200 });
  assert.equal(segs.length, 1);
  assert.equal(segs[0].start, 5);
  assert.equal(segs[0].end, 95);
  assert.equal(segs[0].duration, 90);
});

test('scoreSegments: minSec growth attempt + shortPenalty when the span is too small', () => {
  // clip [0,8], marker at 4: raw window clamps to [0,8] (8s < minSec 15); growth
  // around the anchor cannot help -> kept, penalised by shortPenalty 8
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 8)], { markers: [marker('mk1', 4)] }
  )));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].start, 0);
  assert.equal(segs[0].end, 8);
  assert.equal(segs[0].score, 2); // 10 - 8
  assert.ok(segs[0].reasons.some(r => r.includes('shorter than minSec (8s < 15s) -8')));
});

test('scoreSegments: overlapping candidates merge (keep higher score, merge reasons)', () => {
  // markers at 60 (plain, 10) and 95 ('GOLD', 13) on [0,200]: windows [33,87]
  // and [68,122] overlap -> union [33,122] (89s <= maxSec), score kept at the
  // max (13). Each window contains only its own marker (60 < 68, 95 > 87).
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 200)],
    { markers: [marker('a', 60), marker('b', 95, 'GOLD')] }
  )));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].start, 33);
  assert.equal(segs[0].end, 122);
  assert.equal(segs[0].score, 13);
  assert.equal(segs[0].anchor.time, 95); // anchor of the higher-score candidate
  assert.equal(segs[0].reasons.length, 2); // both markers' reasons merged
  assert.ok(segs[0].reasons.some(r => r.includes('"GOLD"')));
  assert.ok(segs[0].reasons.some(r => r.includes('marker @ 1:00 +10')));
});

test('scoreSegments: identical windows dedupe to one candidate', () => {
  // two markers at the same time -> identical windows -> one merged candidate;
  // the window holds both markers (score 20) but the identical reason strings
  // collapse to one
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 200)],
    { markers: [marker('a', 60), marker('b', 60)] }
  )));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].score, 20);
  assert.equal(segs[0].reasons.length, 1); // identical reason strings collapse
});

test('scoreSegments: merged union wider than maxSec shrinks around its centre', () => {
  // markers 55 and 100 on [0,200]: windows [28,82] and [73,127] -> union [28,127]
  // (99s > maxSec 90) -> centre 77.5 -> [32.5, 122.5]
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 200)],
    { markers: [marker('a', 55), marker('b', 100)] }
  )));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].start, 32.5);
  assert.equal(segs[0].end, 122.5);
  assert.equal(segs[0].duration, 90);
});

test('scoreSegments: output sorted by score desc with stable tie-break by start', () => {
  // marker at 150 ('HOOK', 13) and marker at 50 (plain, 10) on [0,200]
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 200)],
    { markers: [marker('a', 50), marker('b', 150, 'HOOK')] }
  )));
  assert.equal(segs.length, 2);
  assert.equal(segs[0].score, 13);
  assert.equal(segs[0].start, 123);
  assert.equal(segs[1].score, 10);
  assert.equal(segs[1].start, 23);
});

test('scoreSegments: opts override window sizing', () => {
  const sig = collectSignals(project([clip('c1', 'm1', 0, 200)], { markers: [marker('mk1', 50)] }));
  const segs = scoreSegments(sig, { targetSec: 20, padSec: 0 }); // half = 10
  assert.equal(segs[0].start, 40);
  assert.equal(segs[0].end, 60);
});

// ---------- planShorts ----------

test('planShorts: clip sub-ranges with correct inPoint math (speed != 1)', () => {
  // clip [0,100] timeline, speed 2, inPoint 10 -> used source [10, 210]
  // marker at 50 -> window [23, 77]; snapToClips false keeps the raw window
  const p = project([clip('c1', 'm1', 0, 100, { speed: 2, inPoint: 10 })], {
    markers: [marker('mk1', 50, 'GOAL')]
  });
  const plan = planShorts(p, { snapToClips: false, count: 1 });
  assert.equal(plan.shorts.length, 1);
  const s = plan.shorts[0];
  assert.equal(s.start, 23);
  assert.equal(s.end, 77);
  assert.equal(s.duration, 54);
  assert.equal(s.suggestedTitle, 'GOAL');
  assert.deepEqual(s.clips, [
    { clipId: 'c1', mediaId: 'm1', start: 23, end: 77, inPoint: 56 } // 10 + 23 * 2
  ]);
});

test('planShorts: multi-clip segment lists both sub-ranges (snapToClips false)', () => {
  // A [0,100], B [100,200]; markers 80 (in A) and 105 (in B):
  // windows [53,100] and [100,132] touch -> merge -> union [53,132]
  const p = project(
    [clip('c1', 'm1', 0, 100), clip('c2', 'm2', 100, 100)],
    { markers: [marker('a', 80), marker('b', 105)] }
  );
  const plan = planShorts(p, { snapToClips: false, count: 1 });
  assert.equal(plan.shorts.length, 1);
  const s = plan.shorts[0];
  assert.equal(s.start, 53);
  assert.equal(s.end, 132);
  assert.equal(s.duration, 79);
  assert.deepEqual(s.clips, [
    { clipId: 'c1', mediaId: 'm1', start: 53, end: 100, inPoint: 53 },
    { clipId: 'c2', mediaId: 'm2', start: 100, end: 132, inPoint: 0 }
  ]);
  assert.equal(s.suggestedTitle, 'Highlight @ 0:53');
});

test('planShorts: snapToClips trims segment ends inward to clip boundaries', () => {
  const p = project(
    [clip('c1', 'm1', 0, 100), clip('c2', 'm2', 100, 100)],
    { markers: [marker('a', 80), marker('b', 105)] }
  );
  // default snapping: [53,132] -> start trims forward to boundary 100 (132-100=32 >= minSec)
  const plan = planShorts(p, { count: 1 });
  assert.equal(plan.shorts.length, 1);
  const s = plan.shorts[0];
  assert.equal(s.start, 100);
  assert.equal(s.end, 132);
  assert.equal(s.duration, 32);
  assert.deepEqual(s.clips, [
    { clipId: 'c2', mediaId: 'm2', start: 100, end: 132, inPoint: 0 }
  ]);
  assert.equal(s.suggestedTitle, 'Highlight @ 1:40');
  // a segment fully inside one clip cannot trim without collapsing -> unchanged
  const p2 = project([clip('c1', 'm1', 0, 60)], { markers: [marker('a', 30)] });
  const plan2 = planShorts(p2, { count: 1 });
  assert.equal(plan2.shorts[0].start, 3);  // 30 - 27
  assert.equal(plan2.shorts[0].end, 57);   // 30 + 27
});

test('planShorts: suggestedTitle rules', () => {
  // marker-anchored with label -> the label
  const p1 = project([clip('c1', 'm1', 0, 200)], { markers: [marker('a', 50, 'My GOLDEN Moment')] });
  assert.equal(planShorts(p1, { count: 1 }).shorts[0].suggestedTitle, 'My GOLDEN Moment');
  // marker-anchored WITHOUT label -> Highlight @ mm:ss
  const p2 = project([clip('c1', 'm1', 0, 200)], { markers: [marker('a', 50)] });
  assert.equal(planShorts(p2, { count: 1 }).shorts[0].suggestedTitle, 'Highlight @ 0:23');
  // scene-anchored -> Highlight @ mm:ss (cluster centre 6 -> window [0,33], start 0)
  const p3 = project([clip('c1', 'm1', 0, 40, { speed: 2, inPoint: 5 })], {
    shortsScenes: { m1: [{ time: 15 }, { time: 17 }, { time: 19 }] }
  });
  const s3 = planShorts(p3, { snapToClips: false, count: 1 }).shorts[0];
  assert.equal(s3.anchor === undefined, true); // shorts carry no anchor field
  assert.equal(s3.suggestedTitle, 'Highlight @ 0:00');
  // fallback-window anchored -> Highlight @ mm:ss
  const p4 = project([clip('c1', 'm1', 0, 120)]);
  assert.equal(planShorts(p4, { count: 1 }).shorts[0].suggestedTitle, 'Highlight @ 0:05');
});

test('planShorts: top-N non-overlapping selection honours count', () => {
  // markers 20, 100, 180 on [0,200]: windows [0,47], [73,127], [153,200] (all score 10)
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('a', 20), marker('b', 100), marker('c', 180)]
  });
  const two = planShorts(p, { count: 2 });
  assert.equal(two.shorts.length, 2);
  assert.deepEqual(two.shorts.map(s => s.start), [0, 73]); // ties broken by start asc
  const three = planShorts(p, { count: 3 });
  assert.equal(three.shorts.length, 3);
  // pairwise non-overlap
  for (let i = 1; i < three.shorts.length; i++) {
    assert.ok(three.shorts[i].start >= three.shorts[i - 1].end);
  }
  // count 0 -> nothing
  assert.deepEqual(planShorts(p, { count: 0 }).shorts, []);
  // default count is 3
  assert.equal(planShorts(p).shorts.length, 3);
});

test('planShorts: warnings for orphan markers and empty projects', () => {
  const empty = planShorts({});
  assert.deepEqual(empty.shorts, []);
  assert.ok(empty.warnings.some(w => /no video clips/.test(w)));
  // marker at 80 sits outside the only clip [0,50]
  const p = project([clip('c1', 'm1', 0, 50)], { markers: [marker('mk1', 80, 'x')] });
  const plan = planShorts(p, { count: 1 });
  assert.deepEqual(plan.shorts, []);
  assert.ok(plan.warnings.some(w => /marker\(s\) ignored/.test(w)));
  // graceful garbage
  const nullPlan = planShorts(null);
  assert.deepEqual(nullPlan.shorts, []);
  assert.ok(nullPlan.warnings.length >= 1);
});

test('planShorts: passes scenes/silences opts through to scoring', () => {
  const p = project([clip('c1', 'm1', 0, 200)], { markers: [marker('mk1', 100)] });
  const withScenes = planShorts(p, { scenesByMedia: { m1: [{ time: 80 }, { time: 100 }, { time: 130 }] } });
  assert.equal(withScenes.shorts[0].score, 13); // 10 + 1.5 * 2
  const withSilence = planShorts(p, { silencesByMedia: { m1: [{ start: 80, end: 120 }] } });
  assert.equal(withSilence.shorts[0].score, -5); // 10 - 15
});

// ---------- shortsSummary ----------

test('shortsSummary: count / totalSec / avgScore math', () => {
  // markers 20 and 90 on [0,120]: windows [0,47] (47s) and [63,117] (54s), score 10 each
  const p = project([clip('c1', 'm1', 0, 120)], {
    markers: [marker('a', 20, 'HOOK'), marker('b', 90)]
  });
  const plan = planShorts(p, { count: 2 });
  assert.equal(plan.shorts.length, 2);
  const sum = shortsSummary(plan);
  assert.equal(sum.count, 2);
  assert.equal(sum.totalSec, 101); // 47 + 54
  assert.equal(sum.avgScore, 11.5); // (13 + 10) / 2
  // empty plans
  assert.deepEqual(shortsSummary({ shorts: [] }), { count: 0, totalSec: 0, avgScore: 0 });
  assert.deepEqual(shortsSummary(null), { count: 0, totalSec: 0, avgScore: 0 });
  assert.deepEqual(shortsSummary({}), { count: 0, totalSec: 0, avgScore: 0 });
});

// ---------- determinism + purity ----------

const richProject = () => ({
  name: 'rich', width: 1920, height: 1080, fps: 30,
  tracks: [
    { id: 'tv', kind: 'video', name: 'V', clips: [
      clip('c1', 'm1', 0, 120),
      clip('c2', 'm2', 120, 80, { speed: 2, inPoint: 30 })
    ] },
    { id: 'ta', kind: 'audio', name: 'A', clips: [ { id: 'a1', mediaId: 'music', start: 0, duration: 200 } ] }
  ],
  media: [],
  markers: [marker('mk1', 30, 'HOOK'), marker('mk2', 100, 'best take'), marker('mk3', 250, 'wow')],
  beats: { mediaId: 'music', bpm: 120, times: [10, 10.5, 30.2, 60, 100.3, 150, 199] },
  shortsScenes: { m1: [{ time: 40, score: 0.5 }, { time: 41, score: null }, { time: 80, score: 0.6 }] }
});

test('determinism: same input -> deep-equal results', () => {
  const p = richProject();
  const sig1 = collectSignals(p);
  const sig2 = collectSignals(p);
  assert.deepEqual(sig1, sig2);
  const seg1 = scoreSegments(sig1);
  const seg2 = scoreSegments(sig2);
  assert.deepEqual(seg1, seg2);
  const plan1 = planShorts(p);
  const plan2 = planShorts(p);
  assert.deepEqual(plan1, plan2);
  assert.deepEqual(shortsSummary(plan1), shortsSummary(plan2));
});

test('purity: inputs are never mutated', () => {
  const p = richProject();
  const before = JSON.stringify(p);
  collectSignals(p, { silencesByMedia: { m1: [{ start: 10, end: 20 }] } });
  scoreSegments(collectSignals(p));
  planShorts(p, { silencesByMedia: { m2: [{ start: 40, end: 60 }] } });
  shortsSummary(planShorts(p));
  assert.equal(JSON.stringify(p), before);
  // scoreSegments on collectSignals output also leaves the signals untouched
  const sig = collectSignals(p);
  const sigBefore = JSON.stringify(sig);
  scoreSegments(sig);
  assert.equal(JSON.stringify(sig), sigBefore);
});

// ============================================================================
// SPRINT 32A (task-65) - Shorts Factory v2 engine additions: score breakdown
// ledger, reframe bias geometry (reframeCropX), per-short cover/title model.
// Same hermetic contract: inline fixtures, no DOM, no files, no ffmpeg.
// ============================================================================

const { reframeCropX, normalizeCoverSource, REFRAME_BIAS_IDS, COVER_SOURCE_TYPES } = H;

// The ledger invariant: every field is a SIGNED contribution and they sum to
// total exactly (up to the engine's r6 / 1e-6 numeric contract).
const sumBreakdown = (bd) => bd.base + bd.markerWeight + bd.sceneDensity
  + bd.beatAlignment + bd.silencePenalty + bd.shortPenalty;
const assertLedger = (bd, expectedScore) => {
  assert.equal(typeof bd, 'object');
  assert.equal(bd.total, expectedScore);
  assert.ok(Math.abs(sumBreakdown(bd) - bd.total) <= 1e-9,
    `ledger must sum to total: ${JSON.stringify(bd)}`);
};

// ---------- score breakdown ----------

test('S32A breakdown: every component + both penalties, ledger sums to total', () => {
  // marker 'GOLD best' at 100 on [0,200] -> window [73,127]:
  //   markerWeight 10 + 3 + 2 = 15; scenes 80/100 inside -> 1.5 * 2 = 3;
  //   beats 73 (start) + 100 (centre) -> 2 * 2 = 4; silence 80-120 covers
  //   40/54 = 74% >= 35% -> -15. Total 7.
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('mk1', 100, 'GOLD best')],
    beats: { bpm: 120, times: [73, 100] },
    shortsScenes: { m1: [{ time: 80 }, { time: 100 }, { time: 130 }] }
  });
  const segs = scoreSegments(collectSignals(p, { silencesByMedia: { m1: [{ start: 80, end: 120 }] } }));
  assert.equal(segs.length, 1);
  const bd = segs[0].breakdown;
  assert.deepEqual(bd, {
    base: 0, markerWeight: 15, sceneDensity: 3, beatAlignment: 4,
    silencePenalty: -15, shortPenalty: 0, total: 7
  });
  assert.equal(segs[0].score, 7);
  assertLedger(bd, 7);
  // reasons[] stays (display compat) and still describes the same signals
  assert.equal(segs[0].reasons.length, 4);
});

test('S32A breakdown: shortPenalty fires on windows shorter than minSec', () => {
  // clip [0,8], marker at 4 'HOOK': window [0,8] (8s < minSec 15) -> 13 - 8 = 5
  const segs = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 8)], { markers: [marker('mk1', 4, 'HOOK')] }
  )));
  const bd = segs[0].breakdown;
  assert.deepEqual(bd, {
    base: 0, markerWeight: 13, sceneDensity: 0, beatAlignment: 0,
    silencePenalty: 0, shortPenalty: -8, total: 5
  });
  assert.equal(segs[0].score, 5);
  assertLedger(bd, 5);
});

test('S32A breakdown: every segment carries one; merged union keeps the best ledger', () => {
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('a', 50, 'HOOK'), marker('b', 110, 'meh')]
  });
  const segs = scoreSegments(collectSignals(p));
  assert.equal(segs.length, 2);
  for (const s of segs) assertLedger(s.breakdown, s.score);
  // markers at 60 (plain, 10) and 95 ('GOLD', 13) merge into [33,122]; the
  // union keeps the 13-score candidate's score AND its breakdown
  const merged = scoreSegments(collectSignals(project(
    [clip('c1', 'm1', 0, 200)], { markers: [marker('a', 60), marker('b', 95, 'GOLD')] }
  )));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].score, 13);
  assert.deepEqual(merged[0].breakdown, {
    base: 0, markerWeight: 13, sceneDensity: 0, beatAlignment: 0,
    silencePenalty: 0, shortPenalty: 0, total: 13
  });
  assertLedger(merged[0].breakdown, 13);
});

test('S32A breakdown: planShorts shorts carry the ledger; total === score', () => {
  const p = richProject();
  const plan = planShorts(p, { silencesByMedia: { m1: [{ start: 10, end: 40 }] } });
  assert.ok(plan.shorts.length >= 1);
  for (const s of plan.shorts) {
    assert.ok(s.breakdown, 'short must carry a breakdown');
    assertLedger(s.breakdown, s.score);
  }
});

// ---------- reframeCropX: bias geometry ----------

test('S32A reframeCropX: 16:9 -> 9:16 geometry for L/C/R', () => {
  // window width = min(1920, 1080 * 9/16) = 607.5; maxX = 1920 - 607.5 = 1312.5
  const geo = { sourceW: 1920, sourceH: 1080, targetW: 1080, targetH: 1920 };
  assert.equal(reframeCropX({ ...geo, bias: 'left' }), 0);
  assert.equal(reframeCropX({ ...geo, bias: 'center' }), 656.25); // maxX / 2
  assert.equal(reframeCropX({ ...geo, bias: 'right' }), 1312.5);  // maxX
  // a narrower source: window still 607.5, maxX = 1000 - 607.5 = 392.5
  const narrow = { sourceW: 1000, sourceH: 1080, targetW: 1080, targetH: 1920 };
  assert.equal(reframeCropX({ ...narrow, bias: 'left' }), 0);
  assert.equal(reframeCropX({ ...narrow, bias: 'center' }), 196.25);
  assert.equal(reframeCropX({ ...narrow, bias: 'right' }), 392.5);
  // the window can never exceed the source: already-vertical source -> maxX 0
  const vert = { sourceW: 1080, sourceH: 1920, targetW: 1080, targetH: 1920 };
  for (const bias of REFRAME_BIAS_IDS) assert.equal(reframeCropX({ ...vert, bias }), 0);
  // matching aspects -> no horizontal travel either
  const same = { sourceW: 1920, sourceH: 1080, targetW: 1920, targetH: 1080 };
  for (const bias of REFRAME_BIAS_IDS) assert.equal(reframeCropX({ ...same, bias }), 0);
});

test('S32A reframeCropX: clamping keeps the window inside the source', () => {
  // window width (500) > source width is impossible by min(), but a tiny
  // source must still clamp: maxX floors at 0, never negative.
  const tiny = { sourceW: 100, sourceH: 2000, targetW: 1080, targetH: 1920 };
  // window = min(100, 2000 * 9/16 = 1125) = 100 -> maxX 0
  for (const bias of REFRAME_BIAS_IDS) assert.equal(reframeCropX({ ...tiny, bias }), 0);
  const geo = { sourceW: 1920, sourceH: 1080, targetW: 1080, targetH: 1920 };
  const x = reframeCropX({ ...geo, bias: 'right' });
  assert.ok(x >= 0 && x <= 1920 - 607.5 + 1e-9, 'crop x stays within [0, maxX]');
  assert.equal(typeof x, 'number');
});

test('S32A reframeCropX: junk bias -> center + warning; case/whitespace tolerated', () => {
  const geo = { sourceW: 1920, sourceH: 1080, targetW: 1080, targetH: 1920 };
  for (const junk of ['up', 42, {}, 'leftish', true]) {
    const warnings = [];
    const x = reframeCropX({ ...geo, bias: junk }, warnings);
    assert.equal(x, 656.25, `junk bias ${JSON.stringify(junk)} must resolve to center`);
    assert.ok(warnings.some(w => w.includes('invalid reframe bias')), JSON.stringify(warnings));
  }
  // absent bias: plain center default, no warning (house convention)
  const w2 = [];
  assert.equal(reframeCropX(geo, w2), 656.25);
  assert.deepEqual(w2, []);
  // case-insensitive / padded valid biases do not warn
  const w3 = [];
  assert.equal(reframeCropX({ ...geo, bias: '  RIGHT ' }, w3), 1312.5);
  assert.deepEqual(w3, []);
});

test('S32A reframeCropX: junk/absent dims fall back to 1920x1080 -> 9:16', () => {
  // all dims absent -> the Shorts Factory target shape, no warnings
  const w0 = [];
  assert.equal(reframeCropX({ bias: 'right' }, w0), 1312.5);
  assert.deepEqual(w0, []);
  // junk supplied dims -> defaults + one warning each
  const w = [];
  const x = reframeCropX({ sourceW: 'x', sourceH: -2, targetW: 0, targetH: 1920, bias: 'right' }, w);
  assert.equal(x, 1312.5);
  assert.equal(w.length, 3, JSON.stringify(w));
  // fully junk input object degrades without throwing
  for (const junk of [null, undefined, {}, 'x', 42]) {
    assert.equal(reframeCropX(junk), 656.25);
  }
});

test('S32A reframeCropX: motionHint is reserved (ignored), deterministic + pure', () => {
  const geo = { sourceW: 1920, sourceH: 1080, targetW: 1080, targetH: 1920, bias: 'center' };
  const withHint = { ...geo, motionHint: { centroidX: 0.2 } };
  assert.equal(reframeCropX(withHint), reframeCropX(geo));
  // purity: the input object is never touched; repeated calls agree
  const input = { ...geo, motionHint: [1, 2, 3] };
  const before = JSON.stringify(input);
  const a = reframeCropX(input);
  const b = reframeCropX(input);
  assert.equal(a, b);
  assert.equal(JSON.stringify(input), before);
});

// ---------- normalizeCoverSource ----------

test('S32A normalizeCoverSource: defaults, valid shapes, junk fallbacks', () => {
  // absent -> the default frame cover, no warning
  const w0 = [];
  assert.deepEqual(normalizeCoverSource(undefined, w0), { type: 'frame' });
  assert.deepEqual(normalizeCoverSource(null, w0), { type: 'frame' });
  assert.deepEqual(w0, []);
  // frame with a valid time (r6-rounded); junk time dropped
  assert.deepEqual(normalizeCoverSource({ type: 'frame', time: 12.3456789 }), { type: 'frame', time: 12.345679 });
  assert.deepEqual(normalizeCoverSource({ type: 'frame', time: 'x' }), { type: 'frame' });
  assert.deepEqual(normalizeCoverSource({ type: 'frame', time: -1 }), { type: 'frame' });
  // card style + plan planId ride when present (planId String-coerced)
  assert.deepEqual(normalizeCoverSource({ type: 'card', style: 'neon' }), { type: 'card', style: 'neon' });
  assert.deepEqual(normalizeCoverSource({ type: 'plan', planId: 42 }), { type: 'plan', planId: '42' });
  // junk -> default + warning
  const w = [];
  assert.deepEqual(normalizeCoverSource({ type: 'bogus' }, w), { type: 'frame' });
  assert.ok(w.some(x => x.includes('unknown coverSource type')), JSON.stringify(w));
  assert.deepEqual(normalizeCoverSource('card', w), { type: 'frame' });
  assert.ok(w.some(x => x.includes('invalid coverSource')), JSON.stringify(w));
  assert.deepEqual(COVER_SOURCE_TYPES, ['frame', 'card', 'plan']);
  // purity: the input object is untouched
  const src = { type: 'frame', time: 5 };
  const before = JSON.stringify(src);
  normalizeCoverSource(src);
  assert.equal(JSON.stringify(src), before);
});

// ---------- per-short cover/title pass-through ----------

test('S32A planShorts: coverSource/titleText defaults on every short', () => {
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('a', 50, 'HOOK'), marker('b', 150)]
  });
  const plan = planShorts(p, { count: 2 });
  assert.equal(plan.shorts.length, 2);
  for (const s of plan.shorts) {
    assert.deepEqual(s.coverSource, { type: 'frame' });
    assert.equal(s.titleText, s.suggestedTitle);
  }
  // each short gets its OWN coverSource object (no aliasing)
  assert.notStrictEqual(plan.shorts[0].coverSource, plan.shorts[1].coverSource);
});

test('S32A planShorts: opts.coverSource/titleText overrides apply to every short', () => {
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('a', 50, 'HOOK'), marker('b', 150)]
  });
  const plan = planShorts(p, {
    count: 2,
    titleText: 'My Custom Title',
    coverSource: { type: 'plan', planId: 'p9' }
  });
  for (const s of plan.shorts) {
    assert.equal(s.titleText, 'My Custom Title');
    assert.notEqual(s.suggestedTitle, s.titleText, 'suggestedTitle stays untouched');
    assert.deepEqual(s.coverSource, { type: 'plan', planId: 'p9' });
  }
  // suggestedTitle keeps its own rules: label for the marker-anchored short,
  // mm:ss for the plain one (windows [23,77] and [123,177])
  assert.equal(plan.shorts[0].suggestedTitle, 'HOOK');
  assert.equal(plan.shorts[1].suggestedTitle, 'Highlight @ 2:03');
  assert.notStrictEqual(plan.shorts[0].coverSource, plan.shorts[1].coverSource);
  assert.deepEqual(plan.warnings, []);
});

test('S32A planShorts: junk cover/title opts fall back with warnings', () => {
  const p = project([clip('c1', 'm1', 0, 200)], { markers: [marker('a', 50, 'HOOK')] });
  const plan = planShorts(p, { count: 1, titleText: 42, coverSource: { type: 'nope' } });
  const s = plan.shorts[0];
  assert.equal(s.titleText, s.suggestedTitle);
  assert.deepEqual(s.coverSource, { type: 'frame' });
  assert.ok(plan.warnings.some(w => w.includes('invalid titleText')), JSON.stringify(plan.warnings));
  assert.ok(plan.warnings.some(w => w.includes('unknown coverSource type')), JSON.stringify(plan.warnings));
});

test('S32A determinism: identical inputs produce identical ledgers/plans', () => {
  const p = richProject();
  const opts = { silencesByMedia: { m1: [{ start: 10, end: 40 }] }, titleText: 'T', coverSource: { type: 'card', style: 'neon' } };
  assert.deepEqual(planShorts(p, opts), planShorts(p, opts));
  const geo = { sourceW: 1920, sourceH: 1080, targetW: 1080, targetH: 1920 };
  for (const bias of REFRAME_BIAS_IDS) {
    assert.equal(reframeCropX({ ...geo, bias }), reframeCropX({ ...geo, bias }));
  }
});

// ============================================================================
// SPRINT 32B (task-68) - Shorts Factory v2 GUI support helpers: the ordered
// breakdown component list (BREAKDOWN_COMPONENT_KEYS + breakdownComponents)
// the GUI's "why this score" panel renders from the S32-A ledger. Same
// hermetic contract: inline fixtures, no DOM, no files, no ffmpeg.
// ============================================================================

const { BREAKDOWN_COMPONENT_KEYS, breakdownComponents } = H;

test('S32B breakdownComponents: ordered six-component list, total never included', () => {
  assert.deepEqual(BREAKDOWN_COMPONENT_KEYS,
    ['base', 'markerWeight', 'sceneDensity', 'beatAlignment', 'silencePenalty', 'shortPenalty']);
  const bd = {
    base: 0, markerWeight: 15, sceneDensity: 3, beatAlignment: 4,
    silencePenalty: -15, shortPenalty: 0, total: 7
  };
  const comps = breakdownComponents(bd);
  assert.deepEqual(comps.map(c => c.key), BREAKDOWN_COMPONENT_KEYS);
  assert.deepEqual(comps.map(c => c.value), [0, 15, 3, 4, -15, 0]);
  assert.ok(!comps.some(c => c.key === 'total'), 'total is emphasised separately, never a component row');
});

test('S32B breakdownComponents: junk/partial ledgers skip missing entries, never throw', () => {
  // partial ledger (fields missing) -> only the finite entries, key order kept
  assert.deepEqual(breakdownComponents({ markerWeight: 13, total: 13 }),
    [{ key: 'markerWeight', value: 13 }]);
  // non-finite / junk values are skipped
  assert.deepEqual(
    breakdownComponents({ base: 'x', markerWeight: NaN, sceneDensity: Infinity, beatAlignment: 2 }),
    [{ key: 'beatAlignment', value: 2 }]);
  // numeric strings coerce (the engine emits numbers, but JSON round-trips may not)
  assert.deepEqual(breakdownComponents({ base: '1.5', markerWeight: 2 }),
    [{ key: 'base', value: 1.5 }, { key: 'markerWeight', value: 2 }]);
  // junk inputs -> empty list, no throw
  for (const junk of [null, undefined, {}, 'x', 42, [], { markerWeight: {} }]) {
    assert.deepEqual(breakdownComponents(junk), [], `junk ${JSON.stringify(junk)}`);
  }
});

test('S32B breakdownComponents: purity + determinism', () => {
  const bd = {
    base: 0, markerWeight: 15, sceneDensity: 3, beatAlignment: 4,
    silencePenalty: -15, shortPenalty: 0, total: 7
  };
  const before = JSON.stringify(bd);
  const a = breakdownComponents(bd);
  const b = breakdownComponents(bd);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(bd), before, 'input must never mutate');
  a[0].value = 99; // the returned array is fresh: mutating it cannot reach the ledger
  assert.equal(bd.base, 0);
});

test('S32B breakdownComponents: a real plan ledger renders completely and sums to total', () => {
  // the S32-A scoring fixture: marker 'GOLD best' + scenes + beats + silence
  const p = project([clip('c1', 'm1', 0, 200)], {
    markers: [marker('mk1', 100, 'GOLD best')],
    beats: { bpm: 120, times: [73, 100] },
    shortsScenes: { m1: [{ time: 80 }, { time: 100 }, { time: 130 }] }
  });
  const plan = planShorts(p, { silencesByMedia: { m1: [{ start: 80, end: 120 }] } });
  assert.ok(plan.shorts.length >= 1);
  for (const s of plan.shorts) {
    const comps = breakdownComponents(s.breakdown);
    assert.equal(comps.length, 6, 'every ledger field renders a row');
    assert.deepEqual(comps.map(c => c.key), BREAKDOWN_COMPONENT_KEYS);
    const sum = comps.reduce((acc, c) => acc + c.value, 0);
    assert.ok(Math.abs(sum - s.breakdown.total) <= 1e-9,
      `components must sum to total: ${JSON.stringify(comps)} vs ${s.breakdown.total}`);
  }
});