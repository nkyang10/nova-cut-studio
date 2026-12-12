// tests/transcript.test.mjs - unit tests for the Transcript Editing engine
// (renderer/js/transcript.js, Sprint 21A). Pure + fast: no ffmpeg is ever
// spawned, no files are touched - every fixture is a plain in-memory project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const T = await core('transcript');
const {
  MAX_TRANSCRIPT_WORDS, FILLER_WORDS, buildTranscriptModel, deleteWordRange,
  normalizeFillerList, findFillerWords, planFillerCuts, summarizeTranscript
} = T;

// Shared fixture project: clip c1 [0,6] speed 1 inPoint 0; clip c2 [6,10]
// speed 2 inPoint 4 (source [4,12]). Media long enough for every case.
const mkProject = (extra = {}) => ({
  name: 't', width: 1920, height: 1080, fps: 30,
  media: [{ id: 'm1', path: 'C:\\x\\a.mp4', name: 'a.mp4', kind: 'video', duration: 60 }],
  tracks: [{
    id: 'tr1', kind: 'video', name: 'V1',
    clips: [
      { id: 'c1', mediaId: 'm1', start: 0, duration: 6, speed: 1, inPoint: 0 },
      { id: 'c2', mediaId: 'm1', start: 6, duration: 4, speed: 2, inPoint: 4 }
    ]
  }],
  subtitles: [],
  ...extra
});
const wordsCue = (id, start, end, words) => ({ id, start, end, text: 'x', words });

// ---------- frozen contracts ----------

test('MAX_TRANSCRIPT_WORDS + FILLER_WORDS match the frozen contract', () => {
  assert.equal(MAX_TRANSCRIPT_WORDS, 20000);
  assert.deepEqual(FILLER_WORDS.en, ['um', 'uh', 'er', 'ah', 'like', 'you know', 'i mean', 'sort of']);
  // the zh list rides BOTH scripts (content matching is script-agnostic -
  // the traditional-script directive governs the UI language, not this data)
  assert.deepEqual(FILLER_WORDS.zh, ['嗯', '那個', '那个', '就是', '然後', '然后', '其實', '其实', '所以說', '所以说']);
});

// ---------- buildTranscriptModel ----------

test('buildTranscriptModel: cue.words are used verbatim (r3) + clip wordRange mapping', () => {
  const p = mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'hello', start: 0.2, end: 0.6 },
    { word: 'world', start: 1.0, end: 1.4 }
  ])] });
  const m = buildTranscriptModel(p);
  assert.deepEqual(m.words, [
    { i: 0, word: 'hello', start: 0.2, end: 0.6, cueIndex: 0, clipId: 'c1', sourceInPoint: 0.2 },
    { i: 1, word: 'world', start: 1.0, end: 1.4, cueIndex: 0, clipId: 'c1', sourceInPoint: 1.0 }
  ]);
  assert.deepEqual(m.warnings, []);
  assert.equal(m.clips[0].clipId, 'c1');
  assert.deepEqual(m.clips[0].wordRange, [0, 1]);
  assert.equal(m.clips[1].clipId, 'c2');
  assert.equal(m.clips[1].wordRange, null, 'a clip owning no words gets wordRange null');
  // clip entry shape (trackId/trackIndex are the ripple grouping additions)
  assert.equal(m.clips[0].trackId, 'tr1');
  assert.equal(m.clips[0].trackIndex, 0);
  assert.equal(m.clips[0].mediaId, 'm1');
});

test('buildTranscriptModel: cues without words fall back to tokenizeCue + even distribution', () => {
  const p = mkProject({ subtitles: [{ id: 'q1', start: 0, end: 2, text: 'alpha beta gamma' }] });
  const m = buildTranscriptModel(p);
  assert.equal(m.words.length, 3);
  assert.deepEqual(m.words.map(w => [w.start, w.end]), [[0, 0.667], [0.667, 1.333], [1.333, 2]]);
  assert.deepEqual(m.words.map(w => w.word), ['alpha', 'beta', 'gamma']);
});

test('buildTranscriptModel: emphasis markup stays one atom (tokenizeCue pattern)', () => {
  const p = mkProject({ subtitles: [{ id: 'q1', start: 0, end: 3, text: 'say *hi* there' }] });
  const m = buildTranscriptModel(p);
  assert.deepEqual(m.words.map(w => w.word), ['say', '*hi*', 'there']);
});

test('buildTranscriptModel: cues are processed in timeline order (cueIndex = sorted position)', () => {
  const p = mkProject({ subtitles: [
    { id: 'qLate', start: 4, end: 5, text: 'late' },
    { id: 'qEarly', start: 0, end: 1, text: 'early' }
  ] });
  const m = buildTranscriptModel(p);
  assert.deepEqual(m.words.map(w => w.word), ['early', 'late']);
  assert.deepEqual(m.words.map(w => w.cueIndex), [0, 1]);
});

test('buildTranscriptModel: orphan words get clipId null; sourceInPoint is speed-aware', () => {
  const p = mkProject({ subtitles: [
    { id: 'q1', start: 6, end: 8, text: 'a b' },      // even -> [6,7], [7,8] inside c2 (speed 2, inPoint 4)
    { id: 'q2', start: 12, end: 13, text: 'orphan cue here' } // past every clip's end (10)
  ] });
  const m = buildTranscriptModel(p);
  assert.equal(m.words[0].clipId, 'c2');
  assert.equal(m.words[0].sourceInPoint, 4);  // 4 + (6 - 6) * 2
  assert.equal(m.words[1].clipId, 'c2');
  assert.equal(m.words[1].sourceInPoint, 6);  // 4 + (7 - 6) * 2
  assert.equal(m.words[2].clipId, null, 'orphan word stays selectable');
  assert.equal(m.words[2].sourceInPoint, null);
});

test('buildTranscriptModel: maxWords cap truncates with a warning; junk maxWords falls back', () => {
  const p = mkProject({ subtitles: [{ id: 'q1', start: 0, end: 4, text: 'one two three four' }] });
  const m = buildTranscriptModel(p, { maxWords: 2 });
  assert.equal(m.words.length, 2);
  assert.ok(m.warnings.some(w => /truncated to 2 words/.test(w)), JSON.stringify(m.warnings));
  const def = buildTranscriptModel(p);
  assert.equal(def.words.length, 4);
  const junk = buildTranscriptModel(p, { maxWords: 'lots' });
  assert.equal(junk.words.length, 4);
  assert.ok(junk.warnings.some(w => /not a positive integer/.test(w)));
});

test('buildTranscriptModel: empty/absent cues yield an empty transcript (warning only when absent)', () => {
  const absent = buildTranscriptModel(mkProject({ subtitles: undefined }));
  assert.deepEqual(absent.words, []);
  assert.equal(absent.clips.length, 2);
  assert.ok(absent.warnings.some(w => /no subtitles array/.test(w)), JSON.stringify(absent.warnings));
  const empty = buildTranscriptModel(mkProject({ subtitles: [] }));
  assert.deepEqual(empty.words, []);
  assert.deepEqual(empty.warnings, []);
});

test('buildTranscriptModel: deterministic + pure', () => {
  const p = mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 0.2, end: 0.6 }, { word: 'so', start: 1.0, end: 1.4 }
  ])] });
  const snapshot = JSON.stringify(p);
  const m1 = buildTranscriptModel(p);
  const m2 = buildTranscriptModel(p);
  assert.equal(JSON.stringify(m1), JSON.stringify(m2), 'two builds must agree byte-for-byte');
  assert.equal(JSON.stringify(p), snapshot, 'the project must never be mutated');
});

// ---------- deleteWordRange ----------

test('deleteWordRange: middle word -> two contiguous fragments (ripple within the clip)', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 0.5, end: 1.0 },
    { word: 'so', start: 1.5, end: 2.0 },
    { word: 'today', start: 2.5, end: 3.0 }
  ])] }));
  const r = deleteWordRange(m, { from: 1, to: 1 }); // span [1.5, 2.0] inside c1 [0,6]
  assert.deepEqual(r.ops, [
    { clipId: 'c1', start: 0, inPoint: 0, duration: 1.5 },
    { clipId: 'c1', start: 1.5, inPoint: 2, duration: 4 },  // kept fragment shifts left over the cut
    { clipId: 'c2', start: 5.5, inPoint: 4, duration: 4 }   // identity op, rippled by c1's 0.5s cut
  ]);
  assert.deepEqual(r.shifts, [{ clipId: 'c2', start: 5.5 }]);
  assert.equal(r.cutCount, 1);
  assert.equal(r.removedSec, 0.5);
  assert.deepEqual(r.warnings, []);
});

test('deleteWordRange: speed != 1 uses the speed-aware inPoint math', () => {
  // c2: timeline [6,10], speed 2, inPoint 4 -> source [4,12]. Delete span [7.5, 8.0]
  // -> source cut [7, 8]; kept: source [4,7] (timeline dur 1.5) + source [8,12] (dur 2).
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 6, 9, [
    { word: 'a', start: 6.5, end: 7.0 },
    { word: 'b', start: 7.5, end: 8.0 },
    { word: 'c', start: 8.5, end: 9.0 }
  ])] }));
  const r = deleteWordRange(m, { from: 1, to: 1 });
  assert.deepEqual(r.ops, [
    { clipId: 'c1', start: 0, inPoint: 0, duration: 6 },   // identity
    { clipId: 'c2', start: 6, inPoint: 4, duration: 1.5 },
    { clipId: 'c2', start: 7.5, inPoint: 8, duration: 2 }
  ]);
  assert.equal(r.removedSec, 0.5); // timeline seconds, not source seconds
});

test('deleteWordRange: ripple shifts following clips on the track', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 0.5, end: 1.0 },
    { word: 'so', start: 1.5, end: 2.0 }
  ])] }));
  const r = deleteWordRange(m, { from: 0, to: 0 }); // span [0.5, 1.0] in c1 -> 0.5s removed
  assert.deepEqual(r.shifts, [{ clipId: 'c2', start: 5.5 }]);
  assert.equal(r.removedSec, 0.5);
  const c2op = r.ops.find(o => o.clipId === 'c2');
  assert.equal(c2op.start, 5.5, 'identity ops carry the rippled placement');
});

test('deleteWordRange: fragments < minClipSec merge into the cut region', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 1, [
    { word: 'um', start: 0.1, end: 0.2 }
  ])] }));
  const r = deleteWordRange(m, { from: 0, to: 0 }, { minClipSec: 0.35 });
  // head fragment [0, 0.1] < 0.35 -> the cut extends to [0, 0.2]; kept [0.2, 6];
  // c2 ripples left by the 0.2s removed
  assert.deepEqual(r.ops, [
    { clipId: 'c1', start: 0, inPoint: 0.2, duration: 5.8 },
    { clipId: 'c2', start: 5.8, inPoint: 4, duration: 4 }
  ]);
  assert.deepEqual(r.shifts, [{ clipId: 'c2', start: 5.8 }]);
  assert.equal(r.removedSec, 0.2);
  assert.ok(r.warnings.some(w => /shorter than minClipSec/.test(w)), JSON.stringify(r.warnings));
});

test('deleteWordRange: a span covering a whole clip removes it (no ops for it)', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 6, [
    { word: 'a', start: 0, end: 3 },
    { word: 'b', start: 3, end: 6 }
  ])] }));
  const r = deleteWordRange(m, { from: 0, to: 1 }); // span [0, 6] = all of c1
  assert.deepEqual(r.ops, [{ clipId: 'c2', start: 0, inPoint: 4, duration: 4 }]); // c1 gone; c2 ripples to 0
  assert.deepEqual(r.shifts, [{ clipId: 'c2', start: 0 }]);
  assert.equal(r.removedSec, 6);
  assert.ok(r.warnings.some(w => /whole clip/.test(w)), JSON.stringify(r.warnings));
});

test('deleteWordRange: orphan-only range is a documented no-op with a warning', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [
    { id: 'q1', start: 12, end: 13, text: 'orphan word' }
  ] }));
  const r = deleteWordRange(m, { from: 0, to: 0 });
  assert.ok(r.warnings.some(w => /orphan words/.test(w)), JSON.stringify(r.warnings));
  assert.ok(r.warnings.some(w => /covers no clip/.test(w)));
  assert.equal(r.cutCount, 0);
  assert.equal(r.removedSec, 0);
});

test('deleteWordRange: junk/out-of-range indices warn (and clamp), never throw', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'a', start: 0.5, end: 1.0 }, { word: 'b', start: 1.5, end: 2.0 }
  ])] }));
  const junk = deleteWordRange(m, { from: 'x', to: 1 });
  assert.deepEqual(junk.ops, []);
  assert.ok(junk.warnings.some(w => /must be integers/.test(w)), JSON.stringify(junk.warnings));
  const clamped = deleteWordRange(m, { from: -2, to: 5 });
  assert.ok(clamped.warnings.some(w => /clamped/.test(w)));
  assert.equal(clamped.cutCount, 1, 'the clamped range still deletes');
  const swapped = deleteWordRange(m, { from: 1, to: 0 });
  assert.ok(swapped.warnings.some(w => /swapped/.test(w)));
  assert.equal(swapped.cutCount, 1);
  const empty = deleteWordRange(buildTranscriptModel(mkProject()), { from: 0, to: 0 });
  assert.deepEqual(empty.ops, []);
  assert.ok(empty.warnings.some(w => /no words/.test(w)));
});

test('deleteWordRange: pure (model never mutated) + deterministic', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 0.5, end: 1.0 }, { word: 'so', start: 1.5, end: 2.0 }
  ])] }));
  const snapshot = JSON.stringify(m);
  const r1 = deleteWordRange(m, { from: 0, to: 0 });
  const r2 = deleteWordRange(m, { from: 0, to: 0 });
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));
  assert.equal(JSON.stringify(m), snapshot, 'the model must never be mutated');
});

// ---------- normalizeFillerList ----------

test('normalizeFillerList: case-insensitive en, exact zh, dedupe, whitespace collapse', () => {
  const r = normalizeFillerList(['Um', 'um', ' UM ', 'you  know', '嗯', '嗯', '', '   ']);
  assert.deepEqual(r.fillers, ['um', 'you know', '嗯']);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(normalizeFillerList('um,uh').fillers, ['um', 'uh']);
  assert.deepEqual(normalizeFillerList(null).fillers, []);
  assert.deepEqual(normalizeFillerList([42, {}, 'ok']).fillers, ['ok']);
});

test('normalizeFillerList: entry length + list caps warn', () => {
  const long = normalizeFillerList(['x'.repeat(41)]);
  assert.deepEqual(long.fillers, []);
  assert.ok(long.warnings.some(w => /longer than 40/.test(w)), JSON.stringify(long.warnings));
  const many = normalizeFillerList(Array.from({ length: 120 }, (_, i) => `f${i}`));
  assert.equal(many.fillers.length, 100);
  assert.ok(many.warnings.some(w => /truncated to 100/.test(w)));
});

// ---------- findFillerWords ----------

test('findFillerWords: en single atoms, case-insensitive (markup stripped)', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'UM', start: 0.1, end: 0.5 },
    { word: 'so', start: 0.6, end: 0.8 },
    { word: '*uh*', start: 1.0, end: 1.3 }
  ])] }));
  const f = findFillerWords(m, { fillers: FILLER_WORDS.en });
  assert.deepEqual(f, [
    { from: 0, to: 0, filler: 'um', start: 0.1, end: 0.5, confidence: 1 },
    { from: 2, to: 2, filler: 'uh', start: 1.0, end: 1.3, confidence: 1 }
  ]);
});

test('findFillerWords: en phrases match consecutive atoms; emphasized atoms match too', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [
    wordsCue('q1', 0, 4, [
      { word: 'so', start: 0.2, end: 0.4 },
      { word: 'you', start: 0.5, end: 0.8 },
      { word: 'know', start: 0.9, end: 1.2 },
      { word: 'that', start: 1.3, end: 1.6 }
    ]),
    wordsCue('q2', 5, 7, [
      { word: '*you know*', start: 5.2, end: 5.9 } // one atom carrying the whole phrase
    ])
  ] }));
  const f = findFillerWords(m, { fillers: ['you know'] });
  assert.deepEqual(f, [
    { from: 1, to: 2, filler: 'you know', start: 0.5, end: 1.2, confidence: 1 },
    { from: 4, to: 4, filler: 'you know', start: 5.2, end: 5.9, confidence: 1 }
  ]);
});

test('findFillerWords: zh = exact atom match or substring within one atom', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 6, [
    { word: '嗯', start: 0.2, end: 0.8 },
    { word: '其实我不知道', start: 0.9, end: 2.5 }, // no spaces: one atom carries a clause
    { word: '那个东西', start: 2.6, end: 4.0 }
  ])] }));
  const f = findFillerWords(m, { fillers: FILLER_WORDS.zh });
  assert.deepEqual(f.map(x => [x.from, x.to, x.filler, x.confidence]), [
    [0, 0, '嗯', 1],
    [1, 1, '其实', 1],
    [2, 2, '那个', 1]
  ]);
});

test('findFillerWords: langs filter restricts filler languages', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 4, [
    { word: 'um', start: 0.2, end: 0.6 },
    { word: '嗯', start: 0.8, end: 1.2 } // gap 0.2 < minPauseSec: no pause candidate
  ])] }));
  const all = [...FILLER_WORDS.en, ...FILLER_WORDS.zh];
  const enOnly = findFillerWords(m, { fillers: all, langs: ['en'] });
  assert.deepEqual(enOnly.map(x => x.filler), ['um']);
  const zhOnly = findFillerWords(m, { fillers: all, langs: ['zh'] });
  assert.deepEqual(zhOnly.map(x => x.filler), ['嗯']);
});

test('findFillerWords: pause fallback - same-cue gaps >= minPauseSec, confidence 0', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [
    wordsCue('q1', 0, 5, [
      { word: 'hello', start: 0.2, end: 0.6 },
      { word: 'world', start: 1.8, end: 2.2 }  // gap 1.2 >= 0.4 -> candidate
    ]),
    wordsCue('q2', 5, 8, [
      { word: 'aaa', start: 5.2, end: 5.5 },
      { word: 'bbb', start: 5.7, end: 6.0 }    // gap 0.2 < 0.4 -> nothing
    ]),
    wordsCue('q3', 8, 12, [
      { word: 'ccc', start: 8.2, end: 8.5 }    // cross-cue "gaps" never count
    ])
  ] }));
  const f = findFillerWords(m, { fillers: ['zzz'], opts: { minPauseSec: 0.4 } });
  assert.deepEqual(f, [
    { from: 0, to: 1, filler: 'pause', start: 0.6, end: 1.8, confidence: 0 }
  ]);
  // a tighter minPauseSec surfaces the smaller gap too
  const f2 = findFillerWords(m, { fillers: ['zzz'], opts: { minPauseSec: 0.15 } });
  assert.equal(f2.length, 2);
});

test('findFillerWords: matches never overlap (greedy left-to-right)', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 0.2, end: 0.6 },
    { word: 'um', start: 0.8, end: 1.2 },
    { word: 'um', start: 1.4, end: 1.8 }
  ])] }));
  const f = findFillerWords(m, { fillers: ['um'] });
  assert.deepEqual(f.map(x => [x.from, x.to]), [[0, 0], [1, 1], [2, 2]]);
});

// ---------- planFillerCuts ----------

test('planFillerCuts: adjacent fillers closer than minGapSec merge into one region', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 1.0, end: 1.4 },
    { word: 'uh', start: 1.5, end: 1.9 } // gap 0.1 < 0.15 -> merge
  ])] }));
  const r = planFillerCuts(m, ['um', 'uh']);
  // merged [1.0, 1.9] -> padded [0.95, 1.95] -> one cut inside c1 [0,6];
  // fragments stay contiguous on the new timeline; c2 ripples left by 1.0s
  assert.equal(r.cutCount, 1);
  assert.deepEqual(r.ops, [
    { clipId: 'c1', start: 0, inPoint: 0, duration: 0.95 },
    { clipId: 'c1', start: 0.95, inPoint: 1.95, duration: 4.05 },
    { clipId: 'c2', start: 5, inPoint: 4, duration: 4 }
  ]);
  assert.deepEqual(r.shifts, [{ clipId: 'c2', start: 5 }]);
  assert.equal(r.removedSec, 1);
});

test('planFillerCuts: padding is clamped to neighbours (touching regions merge again)', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 4, [
    { word: 'um', start: 1.0, end: 1.3 },
    { word: 'uh', start: 1.38, end: 1.6 } // gap 0.08 = minGapSec -> no pre-merge
  ])] }));
  const r = planFillerCuts(m, ['um', 'uh'], { minGapSec: 0.08, padSec: 0.05 });
  // padded [0.95, 1.35] + [1.33, 1.65] -> clamped -> touch at 1.33 -> merged [0.95, 1.65];
  // fragments contiguous; c2 ripples left by the 0.7s removed
  assert.equal(r.cutCount, 1);
  assert.deepEqual(r.ops, [
    { clipId: 'c1', start: 0, inPoint: 0, duration: 0.95 },
    { clipId: 'c1', start: 0.95, inPoint: 1.65, duration: 4.35 },
    { clipId: 'c2', start: 5.3, inPoint: 4, duration: 4 }
  ]);
  assert.deepEqual(r.shifts, [{ clipId: 'c2', start: 5.3 }]);
  assert.equal(r.removedSec, 0.7);
});

test('planFillerCuts: a region covering no clip is skipped with a warning', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 12, 13, [
    { word: 'um', start: 12.2, end: 12.6 } // past every clip's end
  ])] }));
  const r = planFillerCuts(m, ['um']);
  assert.equal(r.cutCount, 0);
  assert.equal(r.removedSec, 0);
  assert.ok(r.warnings.some(w => /covers no clip/.test(w)), JSON.stringify(r.warnings));
});

test('planFillerCuts: the min-fragment rule merges small fragments into the cut', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 2, [
    { word: 'um', start: 0.1, end: 0.2 } // near the clip head
  ])] }));
  const r = planFillerCuts(m, ['um']);
  // region [0.05, 0.25]; head fragment [0, 0.05] < 0.35 -> cut extends to [0, 0.25];
  // c2 ripples left by the 0.25s removed from c1
  assert.deepEqual(r.ops, [
    { clipId: 'c1', start: 0, inPoint: 0.25, duration: 5.75 },
    { clipId: 'c2', start: 5.75, inPoint: 4, duration: 4 }
  ]);
  assert.deepEqual(r.shifts, [{ clipId: 'c2', start: 5.75 }]);
  assert.ok(r.warnings.some(w => /shorter than minClipSec/.test(w)), JSON.stringify(r.warnings));
});

test('planFillerCuts: deterministic + pure', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 1.0, end: 1.4 }, { word: 'uh', start: 1.5, end: 1.9 }
  ])] }));
  const snapshot = JSON.stringify(m);
  const r1 = planFillerCuts(m, ['um', 'uh']);
  const r2 = planFillerCuts(m, ['um', 'uh']);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));
  assert.equal(JSON.stringify(m), snapshot, 'the model must never be mutated');
});

// ---------- summarizeTranscript ----------

test('summarizeTranscript: counts; fillerCount only when fillers are passed', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [
    { id: 'q1', start: 0, end: 2, text: 'um so' },
    { id: 'q2', start: 3, end: 4, text: 'today' }
  ] }));
  assert.deepEqual(summarizeTranscript(m), { wordCount: 3, cueCount: 2, clipCount: 2 });
  assert.deepEqual(summarizeTranscript(m, [{ filler: 'um' }]),
    { wordCount: 3, cueCount: 2, clipCount: 2, fillerCount: 1 });
  assert.deepEqual(summarizeTranscript(m, []),
    { wordCount: 3, cueCount: 2, clipCount: 2, fillerCount: 0 });
});
// =====================================================================
// Sprint 22 (task-50): the GUI session helpers appended to transcript.js -
// planRemovedClipIds (the fully-consumed clips a plan deletes),
// clampSelectionRange (drag/shift-click selection math) and
// computeChipWindow (the virtualized chip-flow window math, N20). Pure +
// hermetic like everything above; the DOM lives in app.js.
// =====================================================================
const { planRemovedClipIds, clampSelectionRange, computeChipWindow, CHIP_WINDOW_DEFAULTS } = T;

test('planRemovedClipIds: the clips a plan carries no ops for are the removals', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 3, [
    { word: 'um', start: 0.2, end: 0.6 }, { word: 'hello', start: 1, end: 1.4 }
  ])] }));
  // a plan that consumed c1 entirely and kept c2 (identity op)
  assert.deepEqual(planRemovedClipIds(m, {
    ops: [{ clipId: 'c2', start: 0, inPoint: 4, duration: 4 }],
    shifts: []
  }), ['c1']);
  // a full-identity plan removes nothing
  assert.deepEqual(planRemovedClipIds(m, {
    ops: [
      { clipId: 'c1', start: 0, inPoint: 0, duration: 6 },
      { clipId: 'c2', start: 6, inPoint: 4, duration: 4 }
    ],
    shifts: []
  }), []);
  // dedupe + junk tolerance: never throws
  assert.deepEqual(planRemovedClipIds(null, null), []);
  assert.deepEqual(planRemovedClipIds(m, {}), ['c1', 'c2']);
  assert.deepEqual(planRemovedClipIds(m, { ops: [{ clipId: 'c1' }, { clipId: 'c1' }] }), ['c2']);
});

test('planRemovedClipIds + deleteWordRange: a fully-consumed clip is reported for removal', () => {
  const m = buildTranscriptModel(mkProject({ subtitles: [wordsCue('q1', 0, 6, [
    { word: 'um', start: 0.2, end: 0.6 },
    { word: 'so', start: 1, end: 1.4 },
    { word: 'hello', start: 5.5, end: 5.9 }
  ])] }));
  // the span [0.2, 5.9] leaves fragments < minClipSec on both sides of c1 ->
  // both are swallowed -> c1 is consumed entirely and c2 ripples to 0
  const plan = deleteWordRange(m, { from: 0, to: 2 });
  assert.equal(plan.cutCount, 1);
  assert.equal(plan.removedSec, 6);
  assert.deepEqual(planRemovedClipIds(m, plan), ['c1']);
  assert.deepEqual(plan.ops, [{ clipId: 'c2', start: 0, inPoint: 4, duration: 4 }]);
  assert.deepEqual(plan.shifts, [{ clipId: 'c2', start: 0 }]);
});

test('clampSelectionRange: swaps drags, clamps bounds, rejects junk totals', () => {
  assert.deepEqual(clampSelectionRange(5, 2, 10), { from: 2, to: 5 });   // right-to-left drag swaps
  assert.deepEqual(clampSelectionRange(-3, 99, 10), { from: 0, to: 9 }); // bounds clamp
  assert.deepEqual(clampSelectionRange(4, 4, 10), { from: 4, to: 4 });   // single word
  assert.equal(clampSelectionRange(1, 2, 0), null);  // empty document
  assert.equal(clampSelectionRange(1, 2, -5), null); // junk total
  assert.deepEqual(clampSelectionRange(1, 'x', 10), { from: 1, to: 1 }); // junk to falls back to from
  assert.deepEqual(clampSelectionRange('x', 2, 10), { from: 0, to: 2 });
});

test('computeChipWindow: windows the viewport + overscan (N20 virtualization math)', () => {
  // empty document
  assert.deepEqual(computeChipWindow(0), { from: 0, to: -1, offsetTop: 0, totalHeight: 0 });
  // 10k words @ 40px/word, 400px viewport, scrolled to word 100, overscan 50:
  // visible words 100..110 -> window 50..160 (111 chips for 10000 words)
  const w = computeChipWindow(10000, { pxPerWord: 40, viewportHeight: 400, scrollTop: 4000, overscanWords: 50 });
  assert.deepEqual(w, { from: 50, to: 160, offsetTop: 50 * 40, totalHeight: 400000 });
  assert.ok(w.to - w.from + 1 <= 200, 'the rendered window stays a tiny fraction of the document');
  // far-end clamping: never inverts, stays in bounds
  const end = computeChipWindow(100, { pxPerWord: 40, viewportHeight: 400, scrollTop: 1e6, overscanWords: 0 });
  assert.equal(end.from, 99);
  assert.equal(end.to, 99);
  // junk metrics fall back to the documented defaults without throwing
  const junk = computeChipWindow(500, { pxPerWord: -3, viewportHeight: 0, scrollTop: -100, overscanWords: 'x' });
  assert.equal(junk.totalHeight, 500 * CHIP_WINDOW_DEFAULTS.pxPerWord);
  assert.equal(junk.offsetTop, junk.from * CHIP_WINDOW_DEFAULTS.pxPerWord);
  assert.ok(junk.from >= 0 && junk.to >= junk.from && junk.to <= 499);
  // the window always covers the visible band (no blank scroll gaps)
  const cover = computeChipWindow(1000, { pxPerWord: 40, viewportHeight: 400, scrollTop: 8000, overscanWords: 0 });
  assert.ok(cover.from <= 200 && cover.to >= 210, JSON.stringify(cover));
});

// =====================================================================
// Sprint 42 (task-81) - Transcript Round 2 session helpers: bulk auto-
// timing target selection + the injected-estimator batch driver + the
// transcript-search hit->cue bridge. Same hermetic pattern as the blocks
// above: plain in-memory projects, no DOM, no files, no ffmpeg.
// =====================================================================
const { bulkTimingTargets, runBulkEstimation, hitsToCueIndexes } = T;

// ---------- 10. bulkTimingTargets ----------

test('S42 bulkTimingTargets: only cues lacking usable words, in timeline order', () => {
  const p = mkProject({ subtitles: [
    { id: 'qLate', start: 4, end: 5, text: 'late cue here' },        // no words -> target
    { id: 'qTimed', start: 0, end: 2, text: 'timed cue', words: [
      { word: 'timed', start: 0.1, end: 0.5 }, { word: 'cue', start: 0.6, end: 1 }
    ] },                                                              // has words -> NOT a target
    { id: 'qEarly', start: 0, end: 1, text: 'early cue here' }        // no words -> target (first in timeline order)
  ] });
  const { targets, warnings } = bulkTimingTargets(p);
  assert.deepEqual(warnings, []);
  assert.deepEqual(targets.map(t => t.id), ['qEarly', 'qLate'], 'timeline order (start, id, index)');
  assert.deepEqual(targets.map(t => t.index), [2, 0], 'index = position in project.subtitles');
  assert.deepEqual(targets.map(t => [t.start, t.end]), [[0, 1], [4, 5]]);
  assert.deepEqual(targets[0].tokens.map(w => w.word), ['early', 'cue', 'here'], 'tokens ride the target');
  // the project is never mutated
  assert.equal(p.subtitles[0].id, 'qLate');
});

test('S42 bulkTimingTargets: invalid-words cues are targets; wordless cues are not; junk warns', () => {
  const p = mkProject({ subtitles: [
    { id: 'qJunkWords', start: 0, end: 1, text: 'alpha beta', words: [
      { word: '', start: 0, end: 1 },          // empty word
      { word: 'inverted', start: 2, end: 1 },  // end <= start
      'not-an-object'
    ] },                                        // no USABLE entry -> target
    { id: 'qEmpty', start: 1, end: 2, text: '   ' }, // wordless -> not a target (nothing to time)
    'not-a-cue',                                 // junk -> warning, skipped
    { id: 'qBadWin', start: 5, end: 5, text: 'zero window' } // invalid window -> warning, skipped
  ] });
  const { targets, warnings } = bulkTimingTargets(p);
  assert.deepEqual(targets.map(t => t.id), ['qJunkWords']);
  assert.ok(warnings.some(w => /not an object; skipped/.test(w)), JSON.stringify(warnings));
  assert.ok(warnings.some(w => /invalid window; skipped/.test(w)), JSON.stringify(warnings));
  // junk project degrades safely
  const none = bulkTimingTargets({});
  assert.deepEqual(none.targets, []);
  assert.ok(none.warnings.some(w => /no subtitles array/.test(w)));
  assert.deepEqual(bulkTimingTargets(null).targets, []);
});

// ---------- 11. runBulkEstimation ----------

const estTargets = [
  { id: 'q1', index: 0, text: 'one two', start: 0, end: 2, tokens: [] },
  { id: 'q2', index: 1, text: 'three', start: 2, end: 4, tokens: [] },
  { id: 'q3', index: 2, text: 'four', start: 4, end: 6, tokens: [] }
];
const spansFor = (t) => [{ word: 'x', start: t.start, end: t.end }];

test('S42 runBulkEstimation: ONE result object carries every patch (the batch shape)', async () => {
  const res = await runBulkEstimation(estTargets, async (t) => spansFor(t));
  assert.equal(res.timed, 3);
  assert.equal(res.total, 3);
  assert.equal(res.done, 3);
  assert.equal(res.failed, 0);
  assert.equal(res.cancelled, false);
  assert.deepEqual(res.warnings, []);
  // patches follow target order and carry { id, words }
  assert.deepEqual(res.patches.map(p => p.id), ['q1', 'q2', 'q3']);
  assert.deepEqual(res.patches[0].words, [{ word: 'x', start: 0, end: 2 }]);
  // the GUI applies these under a SINGLE pushHistory - the driver itself
  // never touches the store, so one result object = one undo step
});

test('S42 runBulkEstimation: per-cue failures warn and skip, never abort', async () => {
  const res = await runBulkEstimation(estTargets, async (t) => {
    if (t.id === 'q2') throw new Error('decode exploded'); // throwing cue
    if (t.id === 'q3') return null;                        // null = failure
    return spansFor(t);
  });
  assert.equal(res.timed, 1);
  assert.equal(res.failed, 2);
  assert.deepEqual(res.failedIds, ['q2', 'q3'], 'target order');
  assert.equal(res.done, 3, 'the batch ran to completion');
  assert.deepEqual(res.patches.map(p => p.id), ['q1']);
  assert.equal(res.warnings.length, 2);
  assert.ok(res.warnings.every(w => /estimation failed; skipped/.test(w)), JSON.stringify(res.warnings));
  assert.ok(res.warnings.some(w => /q2/.test(w)) && res.warnings.some(w => /q3/.test(w)));
  // an empty-array result is a failure too; a non-function estimator fails every cue
  const empty = await runBulkEstimation(estTargets, async () => []);
  assert.equal(empty.timed, 0);
  assert.equal(empty.failed, 3);
  const noFn = await runBulkEstimation(estTargets, null);
  assert.equal(noFn.failed, 3);
});

test('S42 runBulkEstimation: cancel stops at the next boundary, keeps collected patches', async () => {
  let checks = 0;
  const res = await runBulkEstimation(estTargets, async (t) => spansFor(t), {
    isCancelled: () => ++checks > 2 // cancel lands before the 3rd target
  });
  assert.equal(res.cancelled, true);
  assert.deepEqual(res.patches.map(p => p.id), ['q1', 'q2'], 'partial patches are KEPT');
  assert.equal(res.done, 2);
  assert.equal(res.total, 3);
  assert.equal(checks, 3, 'cancel is checked before every target');
  // cancel before the first target: nothing runs at all
  const pre = await runBulkEstimation(estTargets, async (t) => spansFor(t), { isCancelled: () => true });
  assert.equal(pre.cancelled, true);
  assert.deepEqual(pre.patches, []);
  assert.equal(pre.done, 0);
});

test('S42 runBulkEstimation: onProgress reports 0 up front then n/m per cue', async () => {
  const seen = [];
  const res = await runBulkEstimation(estTargets, async (t) => (t.id === 'q2' ? null : spansFor(t)), {
    onProgress: (done, total, target) => seen.push([done, total, target ? target.id : null])
  });
  // (0, total) first, then one report per processed target - including failures
  assert.deepEqual(seen, [
    [0, 3, null],
    [1, 3, 'q1'],
    [2, 3, 'q2'],
    [3, 3, 'q3']
  ]);
  assert.equal(res.failed, 1);
  // a throwing onProgress hook is cosmetic, never fatal
  const ok = await runBulkEstimation(estTargets.slice(0, 1), async (t) => spansFor(t), {
    onProgress: () => { throw new Error('UI exploded'); }
  });
  assert.equal(ok.timed, 1);
  // junk targets are filtered without counting
  const junk = await runBulkEstimation([null, 'x', estTargets[0]], async (t) => spansFor(t));
  assert.equal(junk.total, 1);
  assert.equal(junk.timed, 1);
});

// ---------- 12. hitsToCueIndexes ----------

test('S42 hitsToCueIndexes: hit times map onto sorted cue positions (deduped)', () => {
  const p = mkProject({ subtitles: [
    { id: 'qLate', start: 4, end: 6, text: 'late words' },
    { id: 'qEarly', start: 0, end: 2, text: 'early words' },
    { id: 'qMid', start: 2, end: 4, text: 'mid words' }
  ] });
  // sorted positions: qEarly=0, qMid=1, qLate=2
  const res = hitsToCueIndexes([
    { time: 4.5, text: 'late words' },  // -> position 2
    { time: 0.5, text: 'early words' }, // -> position 0
    { time: 1.0, text: 'early words' }  // -> position 0 again (dedupe)
  ], p);
  assert.deepEqual(res.cueIndexes, [0, 2]);
  assert.equal(res.unmatched, 0);
});

test('S42 hitsToCueIndexes: text fallback + junk tolerance', () => {
  const p = mkProject({ subtitles: [
    { id: 'q1', start: 0, end: 2, text: 'alpha beta' }
  ] });
  // anchor time outside every window (given words with out-of-window times):
  // the text match still lands the cue
  const fb = hitsToCueIndexes([{ time: 99, text: 'alpha beta' }], p);
  assert.deepEqual(fb.cueIndexes, [0]);
  assert.equal(fb.unmatched, 0);
  // junk hits + a project without cues degrade safely
  const junk = hitsToCueIndexes([null, 'x', { time: NaN }, { time: 99, text: 'nope' }], p);
  assert.deepEqual(junk.cueIndexes, []);
  assert.equal(junk.unmatched, 4, 'null/string/NaN-time hits and the unmatchable hit count');
  const noCues = hitsToCueIndexes([{ time: 0.5, text: 'x' }], {});
  assert.deepEqual(noCues.cueIndexes, []);
  assert.equal(noCues.unmatched, 1);
  assert.deepEqual(hitsToCueIndexes(null, p).cueIndexes, []);
});
