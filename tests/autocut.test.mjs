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

// ---------------------------------------------------------------------------
// Sprint 29A (Auto Cut Review Flow): protected pauses, review-list model,
// sensitivity presets. APPENDED section - the S1/S1.5 tests above are frozen.
// Still pure + fast: no ffmpeg is ever spawned. The store/validate sections
// import the real modules headlessly (they are dependency-free) because the
// protected-pause feature spans engine + store + validate and this file owns
// the feature's test coverage.
// ---------------------------------------------------------------------------
const {
  normalizeProtectedPause, normalizeProtectedPauseList, PROTECTED_PAUSE_MAX,
  AUTOCUT_PRESETS, presetById, reviewAutoCutPlan, acceptAll, rejectAll, toggleItem
} = A;
const S = await core('store');
const V = await core('validate');
const { media: mkMedia, clip: mkClip, track: mkTrack, project: mkProject } = await import('./helpers.mjs');

// ---------- planAutoCut: protected pauses (skip math + pad) ----------

test('planAutoCut: a silence fully inside a protected region is never cut', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  // protected [3.9, 5.1] ± pad 0.1 -> [3.8, 5.2]; silence [4, 5] overlaps -> skip
  const plan = planAutoCut(
    { clips, silencesByMedia: { m1: [{ start: 4, end: 5 }] } },
    { protectedPauses: { m1: [{ start: 3.9, end: 5.1 }] } }
  );
  assert.equal(plan.cutCount, 0);
  assert.equal(plan.removedSec, 0);
  assert.deepEqual(plan.ops, [{ clipId: 'c1', inPoint: 0, duration: 10 }]); // identity
  assert.deepEqual(plan.cuts, []);
  assert.equal(plan.warnings.length, 1);
  assert.match(plan.warnings[0], /c1/);
  assert.match(plan.warnings[0], /protected pause/);
});

test('planAutoCut: protected regions are expanded by padSec on both sides', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const silencesByMedia = { m1: [{ start: 3.7, end: 3.85 }] };
  const pauses = [{ start: 3.9, end: 5.1 }];
  // WITHOUT protection the silence cuts fine (pad 0 comparison isolates the pad):
  const noPad = planAutoCut({ clips, silencesByMedia }, { padSec: 0 });
  assert.equal(noPad.cutCount, 1);
  // pad 0 + protection: [3.9, 5.1] does NOT reach [3.7, 3.85] -> still cut
  const pad0 = planAutoCut({ clips, silencesByMedia }, { padSec: 0, protectedPauses: { m1: pauses } });
  assert.equal(pad0.cutCount, 1);
  // default pad 0.1: the region expands to [3.8, 5.2] and catches the silence
  const padded = planAutoCut({ clips, silencesByMedia }, { protectedPauses: { m1: pauses } });
  assert.equal(padded.cutCount, 0);
  assert.equal(padded.warnings.length, 1);
  assert.match(padded.warnings[0], /protected pause/);
});

test('planAutoCut: trailing silences are protected too', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 6)];
  // silence [4, 6] is the S1.5 tail trim; protected [5, 6] ± pad -> [4.9, 6.1]
  const plan = planAutoCut(
    { clips, silencesByMedia: { m1: [{ start: 4, end: 6 }] } },
    { protectedPauses: { m1: [{ start: 5, end: 6 }] } }
  );
  assert.equal(plan.cutCount, 0);
  assert.equal(plan.warnings.length, 1);
  assert.match(plan.warnings[0], /protected pause/);
});

test('planAutoCut: protection takes precedence over maxCutSec', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 15)];
  // 12s silence > maxCutSec AND overlapping a protected region: the protected
  // skip wins, so exactly ONE warning (the protection one) is emitted
  const plan = planAutoCut(
    { clips, silencesByMedia: { m1: [{ start: 1, end: 13 }] } },
    { protectedPauses: { m1: [{ start: 5, end: 6 }] } }
  );
  assert.equal(plan.cutCount, 0);
  assert.equal(plan.warnings.length, 1);
  assert.match(plan.warnings[0], /protected pause/);
});

test('planAutoCut: protected pauses are per-media (byMedia isolation)', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10), clip('c2', 't2', 'm2', 0, 10)];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }], m2: [{ start: 4, end: 5 }] };
  const plan = planAutoCut(
    { clips, silencesByMedia },
    { protectedPauses: { m1: [{ start: 3.9, end: 5.1 }] } } // m2 unprotected
  );
  assert.equal(plan.cutCount, 1); // only m2's silence is cut
  assert.equal(plan.warnings.length, 1);
  assert.match(plan.warnings[0], /protected pause/);
});

test('planAutoCut: junk protected-pause entries are filtered silently', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  // write/load paths normalize on the way in; the planner stays tolerant
  const plan = planAutoCut(
    { clips, silencesByMedia: { m1: [{ start: 4, end: 5 }] } },
    { protectedPauses: { m1: [null, { start: 'x', end: 2 }, { start: 6, end: 7 }] } }
  );
  assert.equal(plan.cutCount, 1); // junk ignored; [6,7] does not overlap [4,5]
  assert.deepEqual(plan.warnings, []); // silent filtering
});

test('planAutoCut: protectedPauses input is never mutated', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }] };
  const protectedPauses = { m1: [{ start: 3.9, end: 5.1 }, { start: 7, end: 8 }] };
  const snap = JSON.stringify(protectedPauses);
  planAutoCut({ clips, silencesByMedia }, { protectedPauses });
  assert.equal(JSON.stringify(protectedPauses), snap);
});

// ---------- planAutoCut: cuts output (review-list input) ----------

test('planAutoCut cuts: source/timeline conversion honours speed', () => {
  // speed 2, start 0, dur 5 -> used src [0, 10]; silence [4, 5.6] -> cut src [4.1, 5.5]
  const clips = [clip('c1', 't1', 'm1', 0, 5, { speed: 2 })];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 5.6 }] } });
  assert.deepEqual(plan.cuts, [{
    clipId: 'c1', inPoint: 4.1, duration: 0.7, start: 2.05, end: 2.75, removedSec: 0.7, trailing: false
  }]);
});

test('planAutoCut cuts: inPoint offsets shift the timeline bounds', () => {
  // start 2, dur 5, inPoint 5 -> used src [5, 10]; silence [8, 9] -> cut src [8.1, 8.9]
  const clips = [clip('c1', 't1', 'm1', 2, 5, { inPoint: 5 })];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 8, end: 9 }] } });
  assert.deepEqual(plan.cuts, [{
    clipId: 'c1', inPoint: 8.1, duration: 0.8, start: 5.1, end: 5.9, removedSec: 0.8, trailing: false
  }]);
});

test('planAutoCut cuts: timeline bounds are pre-ripple (where the cut sits today)', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10), clip('c2', 't1', 'm2', 10, 5)];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }], m2: [{ start: 2, end: 3 }] };
  const plan = planAutoCut({ clips, silencesByMedia });
  // c2's cut sits at tl 12.1-12.9 TODAY even though the ripple shifts c2 to 9.2
  assert.deepEqual(plan.cuts.map(c => [c.clipId, c.start, c.end]), [['c1', 4.1, 4.9], ['c2', 12.1, 12.9]]);
  assert.deepEqual(plan.shifts, [{ clipId: 'c2', start: 9.2 }]); // the applier's view is unchanged
  assert.equal(plan.cutCount, plan.cuts.length);
});

test('planAutoCut: multiple cuts on one clip get per-clip source order', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 4, end: 5 }, { start: 1, end: 2 }] } });
  // sorted by source position regardless of input order
  assert.deepEqual(plan.cuts.map(c => c.inPoint), [1.1, 4.1]);
  assert.equal(plan.cutCount, 2);
  assert.equal(plan.removedSec, 1.6);
});

test('planAutoCut: determinism - identical inputs produce identical plans', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10), clip('c2', 't1', 'm2', 10, 5)];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }], m2: [{ start: 2, end: 3 }] };
  const protectedPauses = { m1: [{ start: 8, end: 9 }] };
  const a = planAutoCut({ clips, silencesByMedia }, { protectedPauses });
  const b = planAutoCut({ clips, silencesByMedia }, { protectedPauses });
  assert.equal(JSON.stringify(b), JSON.stringify(a));
});

// ---------- review-list model ----------

test('reviewAutoCutPlan: items mirror the plan cuts, pre-accepted, with summary', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10), clip('c2', 't1', 'm2', 10, 5)];
  const silencesByMedia = { m1: [{ start: 4, end: 5 }], m2: [{ start: 2, end: 3 }] };
  const plan = planAutoCut({ clips, silencesByMedia });
  const rev = reviewAutoCutPlan(plan);
  assert.deepEqual(rev.items, [
    { id: 'cut-c1-0', clipId: 'c1', inPoint: 4.1, duration: 0.8, start: 4.1, end: 4.9, removedSec: 0.8, accepted: true },
    { id: 'cut-c2-0', clipId: 'c2', inPoint: 2.1, duration: 0.8, start: 12.1, end: 12.9, removedSec: 0.8, accepted: true }
  ]);
  assert.deepEqual(rev.summary, {
    count: 2, accepted: 2, rejected: 0, clips: 2, removedSec: 1.6, removedSecAccepted: 1.6
  });
});

test('reviewAutoCutPlan: per-clip item ids are deterministic and unique', () => {
  const clips = [clip('c1', 't1', 'm1', 0, 10)];
  const plan = planAutoCut({ clips, silencesByMedia: { m1: [{ start: 1, end: 2 }, { start: 4, end: 5 }, { start: 7, end: 8 }] } });
  const rev = reviewAutoCutPlan(plan);
  assert.deepEqual(rev.items.map(i => i.id), ['cut-c1-0', 'cut-c1-1', 'cut-c1-2']);
  assert.equal(new Set(rev.items.map(i => i.id)).size, 3);
});

test('reviewAutoCutPlan: pure - the plan is never mutated; garbage plans give an empty state', () => {
  const plan = planAutoCut({ clips: [clip('c1', 't1', 'm1', 0, 10)], silencesByMedia: { m1: [{ start: 4, end: 5 }] } });
  const snap = JSON.stringify(plan);
  reviewAutoCutPlan(plan);
  assert.equal(JSON.stringify(plan), snap);
  const empty = reviewAutoCutPlan({});
  assert.deepEqual(empty, { items: [], summary: { count: 0, accepted: 0, rejected: 0, clips: 0, removedSec: 0, removedSecAccepted: 0 } });
  const nil = reviewAutoCutPlan(null);
  assert.equal(nil.items.length, 0);
});

test('review batch helpers: acceptAll/rejectAll/toggleItem are pure and recompute the summary', () => {
  const plan = planAutoCut({ clips: [clip('c1', 't1', 'm1', 0, 10)], silencesByMedia: { m1: [{ start: 1, end: 2 }, { start: 4, end: 5 }] } });
  const rev = reviewAutoCutPlan(plan);
  const snap = JSON.stringify(rev);

  const rejected = rejectAll(rev);
  assert.equal(JSON.stringify(rev), snap, 'rejectAll must not touch the input state');
  assert.notEqual(rejected, rev);
  assert.ok(rejected.items.every(i => i.accepted === false));
  assert.deepEqual(rejected.summary, { count: 2, accepted: 0, rejected: 2, clips: 1, removedSec: 1.6, removedSecAccepted: 0 });

  const toggled = toggleItem(rejected, 'cut-c1-0');
  assert.equal(toggled.items[0].accepted, true);
  assert.equal(toggled.items[1].accepted, false);
  assert.notEqual(toggled.items[0], rejected.items[0], 'toggled items are fresh objects');
  assert.deepEqual(toggled.summary, { count: 2, accepted: 1, rejected: 1, clips: 1, removedSec: 1.6, removedSecAccepted: 0.8 });
  assert.equal(JSON.stringify(rejected), JSON.stringify(rejectAll(rev)), 'toggleItem must not touch its input either');

  const all = acceptAll(rev);
  assert.ok(all.items.every(i => i.accepted === true));
  assert.equal(all.summary.accepted, 2);
  assert.notEqual(all, rev);
  assert.equal(JSON.stringify(rev), snap);

  // unknown / missing ids are documented no-ops (same reference)
  assert.equal(toggleItem(rev, 'cut-nope-9'), rev);
  assert.equal(toggleItem(rev, null), rev);
  assert.equal(toggleItem(rev, undefined), rev);
});

// ---------- sensitivity presets ----------

test('AUTOCUT_PRESETS: three calibrated sensitivities + presetById', () => {
  assert.deepEqual(Object.keys(AUTOCUT_PRESETS).sort(), ['podcast', 'talkinghead', 'vlog']);
  for (const p of Object.values(AUTOCUT_PRESETS)) {
    assert.ok(Number.isFinite(p.thresholdDb) && Number.isFinite(p.minSilenceSec));
    // inside the store.setAutoCutOpts clamps (-60..-20 dB / 0.2..3 s)
    assert.ok(p.thresholdDb >= -60 && p.thresholdDb <= -20);
    assert.ok(p.minSilenceSec >= 0.2 && p.minSilenceSec <= 3);
  }
  // aggression ordering: talkinghead most aggressive -> podcast most conservative
  assert.ok(AUTOCUT_PRESETS.talkinghead.minSilenceSec < AUTOCUT_PRESETS.vlog.minSilenceSec);
  assert.ok(AUTOCUT_PRESETS.vlog.minSilenceSec < AUTOCUT_PRESETS.podcast.minSilenceSec);
  assert.ok(AUTOCUT_PRESETS.talkinghead.thresholdDb > AUTOCUT_PRESETS.vlog.thresholdDb);
  assert.ok(AUTOCUT_PRESETS.vlog.thresholdDb > AUTOCUT_PRESETS.podcast.thresholdDb);
  // vlog IS the engine default pair
  assert.equal(AUTOCUT_PRESETS.vlog.thresholdDb, AUTO_CUT_DEFAULTS.thresholdDb);
  assert.equal(AUTOCUT_PRESETS.vlog.minSilenceSec, AUTO_CUT_DEFAULTS.minSilenceSec);
  // lookup: exact, trimmed, case-insensitive; anything else is null
  assert.deepEqual(presetById('vlog'), AUTOCUT_PRESETS.vlog);
  assert.deepEqual(presetById(' Podcast '), AUTOCUT_PRESETS.podcast);
  assert.equal(presetById('nope'), null);
  assert.equal(presetById(''), null);
  assert.equal(presetById(undefined), null);
  assert.equal(presetById(42), null);
});

// ---------- normalizeProtectedPause / normalizeProtectedPauseList ----------

test('normalizeProtectedPause: junk in -> null; clamping, numeric strings, r6', () => {
  assert.deepEqual(normalizeProtectedPause({ start: 2, end: 3 }), { start: 2, end: 3 });
  assert.equal(normalizeProtectedPause(null), null);
  assert.equal(normalizeProtectedPause([]), null);
  assert.equal(normalizeProtectedPause({ start: 'x', end: 3 }), null);
  assert.equal(normalizeProtectedPause({ start: '', end: 3 }), null);
  assert.equal(normalizeProtectedPause({ start: true, end: 3 }), null);
  assert.equal(normalizeProtectedPause({ start: 3, end: 3 }), null);  // empty
  assert.equal(normalizeProtectedPause({ start: 5, end: 3 }), null);  // inverted
  assert.deepEqual(normalizeProtectedPause({ start: -5, end: 100 }, { duration: 10 }), { start: 0, end: 10 });
  assert.equal(normalizeProtectedPause({ start: 12, end: 20 }, { duration: 10 }), null); // fully outside
  assert.deepEqual(normalizeProtectedPause({ start: '2.5', end: '3.25' }), { start: 2.5, end: 3.25 });
  assert.deepEqual(normalizeProtectedPause({ start: 1.23456789, end: 2.9999999 }), { start: 1.234568, end: 3 });
  // purity
  const raw = { start: -5, end: 100 };
  normalizeProtectedPause(raw, { duration: 10 });
  assert.deepEqual(raw, { start: -5, end: 100 });
});

test('normalizeProtectedPauseList: sort, cap, id passthrough, warnings, idempotence', () => {
  const res = normalizeProtectedPauseList([
    { start: 5, end: 6 }, { start: 1, end: 2 }, { id: 'p', start: 3, end: 4 }
  ]);
  assert.deepEqual(res.pauses, [ // sorted by start; raw ids pass through, else null
    { id: null, start: 1, end: 2 },
    { id: 'p', start: 3, end: 4 },
    { id: null, start: 5, end: 6 }
  ]);
  assert.deepEqual(res.warnings, []);
  // idempotence: normalized input round-trips unchanged (byte stability)
  assert.deepEqual(normalizeProtectedPauseList(res.pauses).pauses, res.pauses);
  // cap: the EARLIEST regions win
  const many = [];
  for (let i = 0; i < PROTECTED_PAUSE_MAX + 5; i++) many.push({ start: i * 10, end: i * 10 + 1 });
  const capped = normalizeProtectedPauseList(many);
  assert.equal(capped.pauses.length, PROTECTED_PAUSE_MAX);
  assert.equal(capped.pauses[0].start, 0);
  assert.ok(capped.warnings.some(w => /Too many protected pauses/.test(w)));
  // junk + non-array tolerance
  const junky = normalizeProtectedPauseList([null, 'x', { start: 1, end: 1 }, { start: 4, end: 5 }]);
  assert.equal(junky.pauses.length, 1);
  assert.equal(junky.warnings.length, 3);
  assert.deepEqual(normalizeProtectedPauseList('nope').pauses, []);
  assert.equal(normalizeProtectedPauseList('nope').warnings.length, 1);
  assert.deepEqual(normalizeProtectedPauseList(undefined).pauses, []);
  assert.deepEqual(normalizeProtectedPauseList(undefined).warnings, []);
  // duration clamping warns on change
  const clamped = normalizeProtectedPauseList([{ start: -1, end: 50 }], { duration: 10 });
  assert.deepEqual(clamped.pauses, [{ id: null, start: 0, end: 10 }]);
  assert.ok(clamped.warnings.some(w => /clamped/.test(w)));
});

// ---------- store.js protected-pause APIs ----------

let changeCount = 0;
S.on('change', () => changeCount++);

function seedMedia(duration = 10) {
  S.newProject(); // also clears history
  return S.addMediaInfo({
    path: 'C:\\fixtures\\clip.mp4', name: 'clip.mp4', kind: 'video', duration,
    width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true
  });
}

test('store protected pauses: add seeds on demand, one history step each, undo restores', () => {
  const m = seedMedia(10);
  assert.ok(!('protectedPauses' in m), 'the key must NOT be seeded before the first write');
  const base = changeCount;
  assert.equal(S.addProtectedPause(m.id, { start: 2, end: 3 }), true);
  assert.equal(changeCount, base + 1, 'one emit per successful write');
  assert.equal(S.addProtectedPause(m.id, { start: 5, end: 6 }), true);
  assert.equal(S.getMedia(m.id).protectedPauses.length, 2);
  assert.ok(S.getMedia(m.id).protectedPauses.every(p => typeof p.id === 'string' && p.id));
  assert.equal(S.undo(), true); // one undo step per add -> back to one pause
  assert.equal(S.getMedia(m.id).protectedPauses.length, 1);
  assert.equal(S.undo(), true); // -> back to the absent key
  assert.ok(!('protectedPauses' in S.getMedia(m.id)));
  assert.equal(S.undo(), false, 'no history left to pop');
});

test('store protected pauses: no-ops never push history or seed the key', () => {
  const m = seedMedia(10);
  const base = changeCount;
  assert.equal(S.addProtectedPause('nope', { start: 1, end: 2 }), false); // unknown media
  assert.equal(S.addProtectedPause(m.id, { start: 5, end: 5 }), false);   // empty region
  assert.equal(S.addProtectedPause(m.id, { start: 'x', end: 2 }), false); // junk
  assert.equal(S.addProtectedPause(m.id, { start: 12, end: 20 }), false); // past media duration
  assert.equal(S.addProtectedPause(m.id, null), false);
  assert.equal(S.removeProtectedPause(m.id, 'anything'), false);
  assert.equal(S.removeProtectedPause('nope', 0), false);
  assert.ok(!('protectedPauses' in S.getMedia(m.id)), 'no-op paths never seed');
  assert.equal(changeCount, base, 'no-op paths never emit');
});

test('store protected pauses: clamp to media duration, exact-duplicate dedupe, cap', () => {
  const m = seedMedia(10);
  assert.equal(S.addProtectedPause(m.id, { start: -5, end: 100 }), true);
  const first = S.getMedia(m.id).protectedPauses[0];
  assert.equal(first.start, 0);
  assert.equal(first.end, 10);
  // an exact duplicate AFTER clamping is a no-op
  assert.equal(S.addProtectedPause(m.id, { start: -20, end: 50 }), false);
  assert.equal(S.getMedia(m.id).protectedPauses.length, 1);
  // a different region is fine
  assert.equal(S.addProtectedPause(m.id, { start: 4, end: 5 }), true);
  // cap per media
  const big = seedMedia(10000);
  for (let i = 0; i < PROTECTED_PAUSE_MAX; i++) {
    assert.equal(S.addProtectedPause(big.id, { start: i * 100, end: i * 100 + 1 }), true);
  }
  assert.equal(S.protectedPausesFor(big.id).length, PROTECTED_PAUSE_MAX);
  assert.equal(S.addProtectedPause(big.id, { start: 7000, end: 7001 }), false); // cap reached
});

test('store protected pauses: remove by id and by index; emptying keeps []', () => {
  const m = seedMedia(10);
  S.addProtectedPause(m.id, { start: 2, end: 3 });
  S.addProtectedPause(m.id, { start: 5, end: 6 });
  const firstId = S.getMedia(m.id).protectedPauses[0].id;
  assert.equal(S.removeProtectedPause(m.id, 'no-such-id'), false);
  assert.equal(S.removeProtectedPause(m.id, 99), false); // index out of range
  assert.equal(S.removeProtectedPause(m.id, -1), false); // negative
  assert.equal(S.removeProtectedPause(m.id, firstId), true); // id form
  assert.equal(S.getMedia(m.id).protectedPauses.length, 1);
  assert.equal(S.removeProtectedPause(m.id, 0), true); // index form
  assert.deepEqual(S.getMedia(m.id).protectedPauses, [], 'the key persists as [] (keyword precedent)');
  assert.equal(S.removeProtectedPause(m.id, 0), false); // empty -> no-op
});

test('store protected pauses: protectedPausesFor is a read-only defensive copy', () => {
  const m = seedMedia(10);
  assert.deepEqual(S.protectedPausesFor(m.id), []);
  assert.deepEqual(S.protectedPausesFor('nope'), []);
  assert.ok(!('protectedPauses' in S.getMedia(m.id)), 'the read path never seeds');
  S.addProtectedPause(m.id, { start: 2, end: 3 });
  const list = S.protectedPausesFor(m.id);
  list.push({ id: 'x', start: 0, end: 1 });
  list[0].start = 999;
  assert.equal(S.getMedia(m.id).protectedPauses.length, 1);
  assert.equal(S.getMedia(m.id).protectedPauses[0].start, 2);
});

test('store protected pauses: serialize/deserialize round-trip is stable', () => {
  const m = seedMedia(10);
  S.addProtectedPause(m.id, { start: 2, end: 3.5 });
  S.deserialize(S.serialize());
  const m2 = S.getMedia(m.id);
  assert.equal(m2.protectedPauses.length, 1);
  assert.equal(m2.protectedPauses[0].start, 2);
  assert.equal(m2.protectedPauses[0].end, 3.5);
  const json = S.serialize();
  S.deserialize(json);
  assert.equal(S.serialize(), json, 'load-then-save stays byte-stable');
});

// ---------- validate.js normalization ----------

test('validate: protectedPauses absent stays absent (legacy byte stability)', () => {
  const proj = mkProject(
    [mkTrack('t1', 'video', [mkClip('c1', 'm1', 0, 5)])],
    [mkMedia('m1', 'clip1.mp4', 'video', 10)]
  );
  const norm = V.normalizeProject(proj);
  assert.ok(!('protectedPauses' in norm.media[0]), 'the load path never seeds the key');
});

test('validate: protectedPauses present is clamped, sorted, id-ensured + idempotent', () => {
  const proj = mkProject(
    [mkTrack('t1', 'video', [mkClip('c1', 'm1', 0, 5)])],
    [mkMedia('m1', 'clip1.mp4', 'video', 10, {
      protectedPauses: [
        { id: 'pp1', start: 5, end: 6 },
        { start: -5, end: 100 }, // clamped to [0, 10] -> sorts first, id generated
        { start: 2, end: 2 },    // junk: end <= start -> dropped
        null,                    // junk -> dropped
        'junk'                   // junk -> dropped
      ]
    })]
  );
  const norm = V.normalizeProject(proj);
  const pauses = norm.media[0].protectedPauses;
  assert.equal(pauses.length, 2);
  assert.equal(pauses[0].start, 0); // clamped [0,10] sorts first
  assert.equal(pauses[0].end, 10);
  assert.ok(typeof pauses[0].id === 'string' && pauses[0].id.length > 0, 'a missing id is generated');
  assert.equal(pauses[1].id, 'pp1');
  assert.equal(pauses[1].start, 5);
  assert.equal(pauses[1].end, 6);
  assert.ok(Array.isArray(norm.warnings));
  assert.ok(norm.warnings.some(w => /protected pause/i.test(w)), 'repairs warn');
  // Byte stability from the second pass on: normalizing the normalized project
  // changes nothing. (The FIRST pass can still canonicalize fixture quirks
  // unrelated to protected pauses - e.g. a title without an explicit bgColor
  // gets the uppercase '#FF8FC7' fallback literal on pass 1 and is lowercased
  // on pass 2 - so convergence, not pass-1 equality, is the property under
  // test: load->save->load is stable for what the app itself writes.)
  const twice = V.normalizeProject(JSON.parse(JSON.stringify(norm)));
  const thrice = V.normalizeProject(JSON.parse(JSON.stringify(twice)));
  assert.equal(JSON.stringify(thrice), JSON.stringify(twice));
  assert.deepEqual(twice.media[0].protectedPauses, pauses);
});

test('validate: non-array / null protectedPauses are dropped with a warning', () => {
  const mk = (value) => V.normalizeProject(mkProject(
    [mkTrack('t1', 'video', [mkClip('c1', 'm1', 0, 5)])],
    [mkMedia('m1', 'clip1.mp4', 'video', 10, { protectedPauses: value })]
  ));
  const notArray = mk('nope');
  assert.ok(!('protectedPauses' in notArray.media[0]));
  assert.ok(notArray.warnings.some(w => /protectedPauses/i.test(w)));
  const nullish = mk(null);
  assert.ok(!('protectedPauses' in nullish.media[0]));
  const empty = mk([]);
  assert.deepEqual(empty.media[0].protectedPauses, [], 'an explicit empty list is KEPT (keyframes precedent)');
});