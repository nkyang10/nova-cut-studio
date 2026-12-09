// tests/autocut.test.mjs - unit tests for the auto-cut engine (renderer/js/autocut.js).
// Pure + fast: no ffmpeg is ever spawned (detectSilences is only checked for its
// guard clause, never invoked with a real binary).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const A = await core('autocut');
const { AUTO_CUT_DEFAULTS, parseSilenceDetect, detectSilences, planAutoCut, summarizePlan } = A;

const clip = (id, trackId, mediaId, start, duration, extra = {}) =>
  ({ id, trackId, mediaId, start, duration, speed: 1, inPoint: 0, ...extra });

// ---------- AUTO_CUT_DEFAULTS ----------

test('AUTO_CUT_DEFAULTS matches the frozen contract', () => {
  assert.deepEqual(AUTO_CUT_DEFAULTS, {
    thresholdDb: -35, minSilenceSec: 0.5, padSec: 0.1, maxCutSec: 10, minClipSec: 0.35
  });
});

// ---------- parseSilenceDetect ----------

test('parseSilenceDetect: normal silencedetect stderr', () => {
  const text = [
    'ffmpeg version n6.1 Copyright (c) 2023',
    '  Stream #0:0: Audio: aac, 44100 Hz',
    '[silencedetect @ 000001f2499ae000] silence_start: 1.234',
    '[silencedetect @ 000001f2499ae000] silence_end: 5.678 | silence_duration: 4.444',
    'frame=  100 fps= 30 q=-0.0 size=N/A time=00:00:03.33',
    '[silencedetect @ 000001f2499ae000] silence_start: 10.5',
    '[silencedetect @ 000001f2499ae000] silence_end: 12 | silence_duration: 1.5'
  ].join('\n');
  const out = parseSilenceDetect(text);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { start: 1.234, end: 5.678, duration: 4.444 });
  assert.deepEqual(out[1], { start: 10.5, end: 12, duration: 1.5 });
});

test('parseSilenceDetect: trailing silence closed at mediaDuration, else dropped', () => {
  const text = '[silencedetect @ 0x1] silence_start: 8.75';
  const closed = parseSilenceDetect(text, { mediaDuration: 10 });
  assert.deepEqual(closed, [{ start: 8.75, end: 10, duration: 1.25 }]);
  assert.deepEqual(parseSilenceDetect(text), []);
  assert.deepEqual(parseSilenceDetect(text, { mediaDuration: 8 }), []); // not > start
});

test('parseSilenceDetect: tolerant of garbage, blanks and end-without-start', () => {
  assert.deepEqual(parseSilenceDetect(''), []);
  assert.deepEqual(parseSilenceDetect('\n\n   \n'), []);
  assert.deepEqual(parseSilenceDetect('total duration: 12.345\nhello world\n'), []);
  assert.deepEqual(parseSilenceDetect('[silencedetect @ 0x1] silence_end: 5 | silence_duration: 5'), []);
  // end before start is nonsense -> dropped
  assert.deepEqual(parseSilenceDetect('silence_start: 5\nsilence_end: 2'), []);
});

// ---------- detectSilences guard (no spawn) ----------

test('detectSilences: rejects missing args without spawning', async () => {
  await assert.rejects(() => detectSilences({}), /ffmpegPath and mediaPath are required/);
  await assert.rejects(() => detectSilences({ ffmpegPath: 'x' }), /ffmpegPath and mediaPath are required/);
});

// ---------- planAutoCut: single trim ----------

test('planAutoCut: single middle silence -> two kept fragments (source inPoint, timeline duration)', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }] };
  const plan = planAutoCut({ clips, silencesByMedia });
  // default padSec 0.1 -> cut [4.1, 4.9]
  assert.deepEqual(plan.ops, [
    { clipId: 'c1', inPoint: 0, duration: 4.1 },
    { clipId: 'c1', inPoint: 4.9, duration: 5.1 }
  ]);
  assert.deepEqual(plan.shifts, []);
  assert.equal(plan.cutCount, 1);
  assert.equal(plan.removedSec, 0.8);
  assert.deepEqual(plan.warnings, []);
});

// ---------- planAutoCut: ripple shifts ----------

test('planAutoCut: clips after a cut on the same track ripple left', () => {
  const clips = [
    clip('c1', 't1', 'm1', 0, 10),
    clip('c2', 't1', 'm2', 10, 5),
    clip('c3', 't1', 'm2', 15, 4)
  ];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }] }; // removes 0.8 timeline sec
  const plan = planAutoCut({ clips, silencesByMedia });
  assert.deepEqual(plan.shifts, [
    { clipId: 'c2', start: 9.2 },
    { clipId: 'c3', start: 14.2 }
  ]);
  assert.equal(plan.removedSec, 0.8);
});

test('planAutoCut: different speed on the cutting clip converts removed source seconds', () => {
  // c1 runs at speed 2: a 1.6s source cut removes 0.8 timeline seconds for c2.
  const clips = [
    clip('c1', 't1', 'm1', 0, 5, { speed: 2 }),
    clip('c2', 't1', 'm2', 5, 5)
  ];
  const silencesByMedia = { m1: [{ start: 4, end: 5.6 }] };
  const plan = planAutoCut({ clips, silencesByMedia });
  // cut = [4+0.1, 5.6-0.1] = [4.1, 5.5] source -> 1.4 src / speed 2 = 0.7 timeline
  assert.equal(plan.cutCount, 1);
  assert.equal(plan.removedSec, 0.7);
  assert.deepEqual(plan.shifts, [{ clipId: 'c2', start: 4.3 }]);
});

test('planAutoCut: no cross-track ripple', () => {
  const clips = [
    clip('c1', 't1', 'm1', 0, 10),
    clip('c2', 't2', 'm2', 10, 5)
  ];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }] };
  const plan = planAutoCut({ clips, silencesByMedia });
  assert.deepEqual(plan.shifts, []);
});

// ---------- planAutoCut: minClipSec guard ----------

test('planAutoCut: silence near the clip start is skipped when left fragment < minClipSec', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  // silence [0.2, 2] -> padded cut [0.3, 1.9]; left fragment 0.3 < 0.35 -> skipped
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 0.2, end: 2 }] } });
  assert.equal(plan.cutCount, 0);
  assert.equal(plan.removedSec, 0);
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 0, duration: 10 }]); // identity op
});

test('planAutoCut: silence starting exactly at the clip head is never cut', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 0, end: 1 }] } });
  assert.equal(plan.cutCount, 0);
});

test('planAutoCut: minClipSec is configurable', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const silencesByMedia = { m1: [{ start: 0.2, end: 2 }] };
  // left fragment 0.3 with minClipSec 0.2 -> cut allowed
  const plan = planAutoCut({ clips, silencesByMedia }, { minClipSec: 0.2 });
  assert.equal(plan.cutCount, 1);
});

// ---------- planAutoCut: maxCutSec ----------

test('planAutoCut: silence longer than maxCutSec is skipped with a warning', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 15)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 1, end: 13 }] } }); // 12s > 10
  assert.equal(plan.cutCount, 0);
  assert.equal(plan.warnings.length, 1);
  assert.match(plan.warnings[0], /c1/);
  assert.match(plan.warnings[0], /maxCutSec/);
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 0, duration: 15 }]);
});

// ---------- planAutoCut: padSec behaviour ----------

test('planAutoCut: padSec 0 cuts exactly the silence', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 5 }] } }, { padSec: 0 });
  assert.deepEqual(plan.ops, [
    { clipId: 'c1', inPoint: 0, duration: 4 },
    { clipId: 'c1', inPoint: 5, duration: 5 }
  ]);
  assert.equal(plan.removedSec, 1);
});

test('planAutoCut: silence shorter than 2*padSec leaves no cut', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 4.15 }] } });
  assert.equal(plan.cutCount, 0);
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 0, duration: 10 }]);
});

// ---------- planAutoCut: multi-media isolation ----------

test('planAutoCut: each clip only sees its own media silences', () => {
  const clips = [
    clip('c1', 't1', 'm1', 0, 10),
    clip('c2', 't2', 'm2', 0, 10)
  ];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }], m2: [{ start: 2, end: 3 }] };
  const plan = planAutoCut({ clips, silencesByMedia });
  assert.equal(plan.cutCount, 2);
  assert.equal(plan.removedSec, 1.6); // 0.8 + 0.8
  const c1 = plan.ops.filter(o => o.clipId === 'c1');
  const c2 = plan.ops.filter(o => o.clipId === 'c2');
  assert.deepEqual(c1, [{ clipId: 'c1', inPoint: 0, duration: 4.1 }, { clipId: 'c1', inPoint: 4.9, duration: 5.1 }]);
  assert.deepEqual(c2, [{ clipId: 'c2', inPoint: 0, duration: 2.1 }, { clipId: 'c2', inPoint: 2.9, duration: 7.1 }]);
});

// ---------- planAutoCut: speed conversion + inPoint offset ----------

test('planAutoCut: source-time deltas convert to timeline via /speed', () => {
  // speed 2, duration 5 timeline -> used source range [0, 10]
  const clips = [clip('c1', 't1', 'm1', 0, 5, { speed: 2 })];
  const silencesByMedia = { m1: [{ start: 4, end: 6 }] }; // cut [4.1, 5.9] src = 1.8 -> 0.9 timeline
  const plan = planAutoCut({ clips, silencesByMedia });
  assert.deepEqual(plan.ops, [
    { clipId: 'c1', inPoint: 0, duration: 2.05 },
    { clipId: 'c1', inPoint: 5.9, duration: 2.05 }
  ]);
  assert.equal(plan.removedSec, 0.9);
});

test('planAutoCut: silences outside the used source range are ignored; inPoint offsets', () => {
  // inPoint 5, duration 5, speed 1 -> used source range [5, 10]
  const clips = [clip('c1', 't1', 'm1', 2, 5, { inPoint: 5 })];
  const silencesByMedia = { m1: [{ start: 1, end: 2 }, { start: 8, end: 9 }] };
  const plan = planAutoCut({ clips, silencesByMedia });
  assert.equal(plan.cutCount, 1); // only [8,9] applies
  assert.deepEqual(plan.ops, [
    { clipId: 'c1', inPoint: 5, duration: 3.1 },
    { clipId: 'c1', inPoint: 8.9, duration: 1.1 }
  ]);
  assert.equal(plan.removedSec, 0.8);
});

// ---------- planAutoCut: merging ----------

test('planAutoCut: overlapping and adjacent silences are merged before cutting', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const overlapping = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 1, end: 3 }, { start: 2.5, end: 5 }] } });
  assert.equal(overlapping.cutCount, 1); // merged to [1,5] -> one cut [1.1,4.9]
  assert.equal(overlapping.removedSec, 3.8);
  const adjacent = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 1, end: 3 }, { start: 3, end: 5 }] } });
  assert.equal(adjacent.cutCount, 1);
  assert.equal(adjacent.removedSec, 3.8);
});

// ---------- planAutoCut: trailing dead air (S1.5) ----------

test('planAutoCut: trailing silence is trimmed to the end of the clip', () => {
  // 6s clip, silence [4,6] reaches the used-range end -> tail trim, no right pad
  const clips = [clip('c1', 't1', 'm1', 0, 6)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 6 }] } });
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 0, duration: 4.1 }]); // cut [4.1, 6]
  assert.equal(plan.cutCount, 1);
  assert.equal(plan.removedSec, 1.9); // 6 - 4.1
  assert.deepEqual(plan.shifts, []);
  assert.deepEqual(plan.warnings, []);
});

test('planAutoCut: trailing cut ripples later clips on the same track', () => {
  const clips = [
    clip('c1', 't1', 'm1', 0, 6),
    clip('c2', 't1', 'm2', 6, 5)
  ];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 6 }] } });
  assert.deepEqual(plan.shifts, [{ clipId: 'c2', start: 4.1 }]);
  assert.equal(plan.removedSec, 1.9);
});

test('planAutoCut: trailing silence with too-short left fragment is still skipped', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 6)];
  // silence [0.1, 6] is trailing, but the left fragment (0.2 after pad) < 0.35
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 0.1, end: 6 }] } });
  assert.equal(plan.cutCount, 0);
  assert.equal(plan.removedSec, 0);
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 0, duration: 6 }]);
});

test('planAutoCut: trailing silence shorter than padSec is not cut', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 6)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 5.95, end: 6 }] } });
  assert.equal(plan.cutCount, 0);
});

test('planAutoCut: silence ending just before the clip end keeps the both-sides guard', () => {
  // non-trailing (ce 5.9 < usedEnd 6): right fragment 6 - 5.8 = 0.2 < 0.35 -> skipped
  const clips = [clip('c1', 't1', 'm1', 0, 6)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 5, end: 5.9 }] } });
  assert.equal(plan.cutCount, 0);
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 0, duration: 6 }]);
});

test('planAutoCut: trailing trim honours speed and inPoint offsets', () => {
  // speed 2, duration 3 timeline -> used source [2, 8]; silence [6, 8] is trailing
  const clips = [clip('c1', 't1', 'm1', 0, 3, { speed: 2, inPoint: 2 })];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 6, end: 8 }] } });
  // cut [6.1, 8] source = 1.9 -> 0.95 timeline; kept fragment [2, 6.1] = 4.1 src -> 2.05 tl
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 2, duration: 2.05 }]);
  assert.equal(plan.removedSec, 0.95);
});

// ---------- planAutoCut: purity ----------

test('planAutoCut: does not mutate its inputs', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10), clip('c2', 't1', 'm2', 10, 5)];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }, { start: 4.5, end: 6 }] };
  const clipsSnapshot = JSON.stringify(clips);
  const silencesSnapshot = JSON.stringify(silencesByMedia);
  planAutoCut({ clips, silencesByMedia });
  assert.equal(JSON.stringify(clips), clipsSnapshot);
  assert.equal(JSON.stringify(silencesByMedia), silencesSnapshot);
});

// ---------- summarizePlan ----------

test('summarizePlan: cuts, removedSec, keptSec and derived new duration', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 5 }] } });
  const s = summarizePlan(plan, { durationBefore: 15 });
  assert.deepEqual(s, { cuts: 1, removedSec: 0.8, keptSec: 9.2, newDurationSec: 14.2 });
});

test('summarizePlan: falls back to plan.endBefore when durationBefore is absent', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 5 }] } });
  const s = summarizePlan(plan);
  assert.equal(s.newDurationSec, 9.2); // endBefore 10 - removed 0.8
});

test('summarizePlan: newDurationSec is null when no base duration is available', () => {
  const plan = { ops: [{ clipId: 'c1', inPoint: 0, duration: 9.2 }], shifts: [], removedSec: 0.8, cutCount: 1, warnings: [] };
  const s = summarizePlan(plan);
  assert.equal(s.newDurationSec, null);
  assert.equal(s.keptSec, 9.2);
});

test('summarizePlan: tolerates empty/garbage plans', () => {
  const s = summarizePlan({});
  assert.deepEqual(s, { cuts: 0, removedSec: 0, keptSec: 0, newDurationSec: null });
});