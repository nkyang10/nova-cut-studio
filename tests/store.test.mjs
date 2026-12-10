// tests/store.test.mjs - data-model invariants that must hold after the fixes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project } from './helpers.mjs';

const S = await core('store');
const state = S.state;

function seed(clips, mediaList = [media('m1', 'clip1.mp4', 'video', 10), media('m2', 'clip2.mp4', 'video', 10)]) {
  S.newProject();
  state.project.tracks[0].clips = clips;
  state.project.media = mediaList;
  return state.project;
}
const violations = (p) => {
  const bad = [];
  for (const t of p.tracks) {
    const clips = S.clipsSorted(t);
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      if (!(c.start >= -1e-9)) bad.push(`negative start ${c.id}`);
      if (!(c.duration > 0) || !Number.isFinite(c.duration)) bad.push(`bad duration ${c.id}=${c.duration}`);
      if (i < clips.length - 1) {
        const n = clips[i + 1];
        const overlap = S.clipEnd(c) - n.start;
        if (overlap >= S.MIN_TRANSITION - 1e-9 && !c.transition) bad.push(`overlap without transition ${c.id}`);
        if (overlap > 1e-6 && overlap < S.MIN_TRANSITION - 1e-9) bad.push(`tiny overlap ${overlap.toFixed(4)}`);
      }
    }
    const last = clips[clips.length - 1];
    if (last && last.transition) bad.push(`last clip has transition ${last.id}`);
  }
  return bad;
};

test('deserialize rejects structurally invalid projects', () => {
  assert.throws(() => S.deserialize('{"project":{"tracks":null}}'));
  assert.throws(() => S.deserialize('{"project":null}'));
  assert.throws(() => S.deserialize('not json'));
});

test('deserialize repairs a missing transform/title instead of crashing later', () => {
  S.deserialize(JSON.stringify({ format: 'novacut-project', version: 1, project: {
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [{ id: 'c', mediaId: 'ghost', start: 0, duration: 1, speed: 1 }] }],
    media: [], subtitles: [], subtitleStyle: {},
  } }));
  // clip references unknown media -> dropped with a warning; project stays usable
  assert.equal(S.allClips().length, 0);
  assert.ok(Array.isArray(state.lastWarnings));
});

test('speed 0 / NaN / negative are rejected', () => {
  seed([clip('A', 'm1', 0, 5)]);
  for (const bad of [0, -1, NaN, Infinity]) {
    S.setClipProp('A', 'speed', bad);
    const c = S.getClip('A');
    assert.ok(Number.isFinite(c.speed) && c.speed > 0, `speed ${bad} must not stick, got ${c.speed}`);
    assert.ok(Number.isFinite(c.duration) && c.duration > 0);
  }
});

test('editing start reconciles overlaps', () => {
  seed([clip('A', 'm1', 0, 5), clip('B', 'm2', 5, 5)]);
  S.setClipProp('B', 'start', 2);
  assert.deepEqual(violations(state.project), []);
});

test('mergeSelected refuses non-contiguous source ranges and speed mismatches', () => {
  seed([clip('A', 'm1', 0, 5, { inPoint: 0 }), clip('B', 'm1', 5, 5, { inPoint: 10 })]);
  S.selectClip('A'); S.selectClip('B', true);
  assert.equal(S.mergeSelected(), false);
  assert.equal(state.project.tracks[0].clips.length, 2);
  seed([clip('A', 'm1', 0, 5), clip('B', 'm1', 5, 2, { speed: 0.5 })]);
  S.selectClip('A'); S.selectClip('B', true);
  assert.equal(S.mergeSelected(), false);
});

test('mergeSelected still merges a genuinely contiguous pair', () => {
  seed([clip('A', 'm1', 0, 5, { inPoint: 0 }), clip('B', 'm1', 5, 5, { inPoint: 5 })]);
  S.selectClip('A'); S.selectClip('B', true);
  assert.equal(S.mergeSelected(), true);
  assert.equal(state.project.tracks[0].clips.length, 1);
  assert.equal(S.getClip('A').duration, 10);
});

test('empty tracks can be deleted', () => {
  seed([]);
  const t = S.addTrack('video');
  assert.equal(S.removeTrack(t.id), true);
  assert.ok(!S.getTrack(t.id));
});

test('deleteSelection on a locked track reports failure', () => {
  seed([clip('A', 'm1', 0, 5)]);
  S.setTrackProp(state.project.tracks[0].id, 'locked', true);
  S.selectClip('A');
  assert.equal(S.deleteSelection(), false);
  assert.ok(S.getClip('A'));
});

test('setTransition clamps duration and keeps invariants', () => {
  seed([clip('A', 'm1', 0, 5), clip('B', 'm2', 5, 5)]);
  S.setTransition('A', { duration: 99 });
  const a = S.getClip('A'), b = S.getClip('B');
  assert.ok(a.transition.duration <= a.duration + 1e-9);
  assert.ok(a.transition.duration <= b.duration + 1e-9);
  assert.deepEqual(violations(state.project), []);
});

test('undo/redo round-trip and history cap', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const before = JSON.stringify(state.project);
  S.setClipProp('A', 'volume', 0.4);
  assert.equal(S.undo(), true);
  assert.equal(JSON.stringify(state.project), before);
  assert.equal(S.redo(), true);
  assert.equal(S.getClip('A').volume, 0.4);
  for (let i = 0; i < 100; i++) S.setClipProp('A', 'opacity', 0.5);
  let n = 0; while (S.undo()) n++;
  assert.equal(n, 60);
});

test('split preserves total duration and contiguous source range', () => {
  seed([clip('A', 'm1', 0, 10, { inPoint: 0, speed: 1 })]);
  const b = S.splitClipAt(S.getClip('A'), 4);
  const a = S.getClip('A');
  assert.ok(a && b);
  assert.equal(a.duration, 4);
  assert.equal(b.duration, 6);
  assert.equal(b.inPoint, 4);
});

test('split deep-copies nested advanced-grading color keys (S72-A colorCopy fix)', () => {
  const color = {
    on: true, exposure: 0.2, lut: { custom: '/a.cube' },
    curves: { master: [[0, 0], [0.5, 0.6], [1, 1]], red: [[0, 0], [1, 1]] },
    colorBalance: { rs: 0.5, bm: -0.3 }, channelMixer: { rr: 1.5, gb: 0.2 }
  };
  seed([clip('A', 'm1', 0, 10, { inPoint: 0, speed: 1, color })]);
  const b = S.splitClipAt(S.getClip('A'), 4);
  const a = S.getClip('A');
  assert.ok(a && b);
  // The two halves must NOT share mutable grading state (the S72-A fix:
  // curves arrays, colorBalance/channelMixer objects, and the lut were
  // shared by the old shallow colorCopy before the advanced keys existed).
  assert.notEqual(a.color, b.color);
  assert.notEqual(a.color.curves, b.color.curves);
  assert.notEqual(a.color.curves.master, b.color.curves.master);
  assert.notEqual(a.color.curves.master[0], b.color.curves.master[0]);
  assert.notEqual(a.color.colorBalance, b.color.colorBalance);
  assert.notEqual(a.color.channelMixer, b.color.channelMixer);
  assert.notEqual(a.color.lut, b.color.lut);
  // Mutating one half's grading must not touch the other.
  a.color.curves.master[0] = [0.1, 0.1];
  a.color.colorBalance.rs = 0.9;
  assert.deepEqual(b.color.curves.master[0], [0, 0]);
  assert.equal(b.color.colorBalance.rs, 0.5);
  // Values are preserved on the mutated half.
  assert.deepEqual(a.color.curves.master, [[0.1, 0.1], [0.5, 0.6], [1, 1]]);
  assert.equal(a.color.colorBalance.rs, 0.9);
});

test('applyAutoCutPlan trims clips, ripple-shifts the track and undoes in one step', () => {
  seed([clip('A', 'm1', 0, 6, { inPoint: 0 }), clip('B', 'm2', 6, 4, { inPoint: 0 })]);
  // plan: remove 2s of silence from A (inPoint 0→2, duration 6→4), shift B left by 2s
  const applied = S.applyAutoCutPlan({
    ops: [{ clipId: 'A', inPoint: 2, duration: 4 }],
    shifts: [{ clipId: 'B', start: 4 }]
  });
  assert.equal(applied, 2); // A trimmed + B ripple-shifted
  const a = S.getClip('A'), b = S.getClip('B');
  assert.equal(a.inPoint, 2);
  assert.equal(a.duration, 4);
  assert.equal(b.start, 4);
  assert.deepEqual(violations(state.project), []);
  assert.equal(S.undo(), true);
  assert.equal(S.getClip('A').inPoint, 0);
  assert.equal(S.getClip('A').duration, 6);
  assert.equal(S.getClip('B').start, 6);
  assert.equal(S.redo(), true);
  assert.equal(S.getClip('B').start, 4);
});

test('applyAutoCutPlan ignores malformed plans and unknown clip ids', () => {
  seed([clip('A', 'm1', 0, 5)]);
  assert.equal(S.applyAutoCutPlan(null), 0);
  assert.equal(S.applyAutoCutPlan({ ops: 'nope', shifts: [] }), 0);
  assert.equal(S.applyAutoCutPlan({ ops: [{ clipId: 'ghost', inPoint: 1, duration: 1 }], shifts: [] }), 0);
  assert.equal(S.getClip('A').inPoint, 0);
});

test('applyAutoCutPlan splits a twice-cut clip into contiguous fragments and ripples the track', () => {
  seed([clip('A', 'm1', 0, 10, { inPoint: 0 }), clip('B', 'm2', 10, 5, { inPoint: 0 })]);
  // engine plan for silences at source [2,4] and [6,8] of m1 (speed 1):
  // A keeps fragments [0,2] [4,6] [8,10]; B shifts left by the 4 removed seconds.
  const plan = {
    ops: [
      { clipId: 'A', inPoint: 0, duration: 2 },
      { clipId: 'A', inPoint: 4, duration: 2 },
      { clipId: 'A', inPoint: 8, duration: 2 },
      { clipId: 'B', inPoint: 0, duration: 5 } // identity op
    ],
    shifts: [{ clipId: 'B', start: 6 }],
    removedSec: 4, cutCount: 2, warnings: []
  };
  const applied = S.applyAutoCutPlan(plan);
  assert.equal(applied, 2); // A rebuilt + B shifted
  const clips = S.clipsSorted(S.getTrack(state.project.tracks[0].id));
  assert.equal(clips.length, 4);
  assert.deepEqual(clips.map(c => [c.start, c.duration, c.inPoint]), [
    [0, 2, 0], [2, 2, 4], [4, 2, 8], [6, 5, 0]
  ]);
  // the original clip id survives as the first fragment
  assert.equal(clips[0].id, 'A');
  assert.ok(clips[1].id && clips[1].id !== 'A');
  assert.deepEqual(violations(state.project), []);
  // one undo restores the whole edit
  assert.equal(S.undo(), true);
  const back = S.clipsSorted(S.getTrack(state.project.tracks[0].id));
  assert.equal(back.length, 2);
  assert.equal(back[0].duration, 10);
  assert.equal(back[1].start, 10);
});

test('applyAutoCutPlan leaves identity-only plans untouched', () => {
  seed([clip('A', 'm1', 0, 5), clip('B', 'm2', 5, 5)]);
  const before = JSON.stringify(state.project);
  const applied = S.applyAutoCutPlan({
    ops: [
      { clipId: 'A', inPoint: 0, duration: 5 },
      { clipId: 'B', inPoint: 0, duration: 5 }
    ],
    shifts: [], removedSec: 0, cutCount: 0, warnings: []
  });
  assert.equal(applied, 0);
  assert.equal(JSON.stringify(state.project), before);
});

test('auto cut cache and options setters behave', () => {
  S.newProject();
  S.setAutoCutSilences('m1', [{ start: 1, end: 2, duration: 1 }]);
  assert.deepEqual(state.autoCut.byMedia.m1, [{ start: 1, end: 2, duration: 1 }]);
  S.setAutoCutSilences('m2', 'garbage');
  assert.deepEqual(state.autoCut.byMedia.m2, []);
  S.setAutoCutOpts({ thresholdDb: -999, minSilenceSec: 99, padSec: -1, maxCutSec: 1e9 });
  assert.equal(state.autoCut.thresholdDb, -60);
  assert.equal(state.autoCut.minSilenceSec, 3);
  assert.equal(state.autoCut.padSec, 0);
  assert.equal(state.autoCut.maxCutSec, 60);
  S.clearAutoCutSilences();
  assert.deepEqual(state.autoCut.byMedia, {});
});

// ---------- Sprint 18A: media organization (tags / ratings / keywords) ----------
// CASE POLICY under test: tags AND keywords are stored lowercase, compared
// case-insensitively. LEGACY BYTE STABILITY under test: addMediaInfo does not
// seed the metadata keys (absent stays absent until the first write).

const s18 = (name = 'clip1.mp4') => S.addMediaInfo({
  path: `C:/m/${name}`, name, kind: 'video', duration: 10,
  width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true
});

test('setMediaTags round-trips with lowercase, dedupe, char cap and count cap', () => {
  S.newProject();
  const m = s18();
  assert.equal(S.setMediaTags(m.id, ['Beach', 'beach', '  Drone ', 'sunset']), true);
  assert.deepEqual(S.getMedia(m.id).tags, ['beach', 'drone', 'sunset']);
  // char cap: 24 code points
  assert.equal(S.setMediaTags(m.id, ['x'.repeat(40)]), true);
  assert.equal(S.getMedia(m.id).tags[0].length, 24);
  // count cap: 12
  assert.equal(S.setMediaTags(m.id, Array.from({ length: 20 }, (_, i) => 'tag' + i)), true);
  assert.equal(S.getMedia(m.id).tags.length, 12);
  assert.equal(S.getMedia(m.id).tags[0], 'tag0');
  // empty list clears (the key stays present as [])
  assert.equal(S.setMediaTags(m.id, []), true);
  assert.deepEqual(S.getMedia(m.id).tags, []);
  // unknown media / junk input
  assert.equal(S.setMediaTags('ghost', ['a']), false);
  assert.equal(S.setMediaTags(m.id, 'not an array'), false);
  assert.deepEqual(S.getMedia(m.id).tags, []);
});

test('setMediaRating clamps, rounds, and clears to explicit null', () => {
  S.newProject();
  const m = s18();
  assert.equal('rating' in S.getMedia(m.id), false, 'unrated media keeps the key absent');
  assert.equal(S.setMediaRating(m.id, 3), true);
  assert.equal(S.getMedia(m.id).rating, 3);
  assert.equal(S.setMediaRating(m.id, 9), true);
  assert.equal(S.getMedia(m.id).rating, 5);
  assert.equal(S.setMediaRating(m.id, -2), true);
  assert.equal(S.getMedia(m.id).rating, 0);
  assert.equal(S.setMediaRating(m.id, 3.4), true);
  assert.equal(S.getMedia(m.id).rating, 3);
  assert.equal(S.setMediaRating(m.id, 3.6), true);
  assert.equal(S.getMedia(m.id).rating, 4);
  assert.equal(S.setMediaRating(m.id, 'abc'), true); // junk degrades to unrated
  assert.equal(S.getMedia(m.id).rating, null);
  assert.equal(S.setMediaRating(m.id, null), false); // already unrated: no-op
  assert.equal(S.setMediaRating(m.id, 0), true); // 0 is a rating, not unrated
  assert.equal(S.getMedia(m.id).rating, 0);
  assert.equal(S.setMediaRating('ghost', 3), false);
});

test('addMediaKeyword / removeMediaKeyword round-trip with caps', () => {
  S.newProject();
  const m = s18();
  assert.equal('keywords' in S.getMedia(m.id), false, 'no seeding on the read path');
  assert.equal(S.addMediaKeyword(m.id, 'Sunset'), true);
  assert.deepEqual(S.getMedia(m.id).keywords, ['sunset']);
  assert.equal(S.addMediaKeyword(m.id, 'SUNSET'), false); // duplicate (case-insensitive)
  assert.equal(S.addMediaKeyword(m.id, '  beach  '), true);
  assert.deepEqual(S.getMedia(m.id).keywords, ['sunset', 'beach']);
  // char cap: 24 code points
  assert.equal(S.addMediaKeyword(m.id, 'k'.repeat(25)), true);
  assert.equal(S.getMedia(m.id).keywords[2].length, 24);
  // count cap: 24 tokens
  for (let i = 3; i < 24; i++) assert.equal(S.addMediaKeyword(m.id, 'kw' + i), true);
  assert.equal(S.getMedia(m.id).keywords.length, 24);
  assert.equal(S.addMediaKeyword(m.id, 'overflow'), false); // at cap
  // removal is case-insensitive
  assert.equal(S.removeMediaKeyword(m.id, 'SUNSET'), true);
  assert.equal(S.getMedia(m.id).keywords.includes('sunset'), false);
  assert.equal(S.removeMediaKeyword(m.id, 'sunset'), false); // already gone
  assert.equal(S.removeMediaKeyword(m.id, 'ghost'), false);
  // junk
  assert.equal(S.addMediaKeyword(m.id, '   '), false);
  assert.equal(S.addMediaKeyword(m.id, ''), false);
  assert.equal(S.addMediaKeyword('ghost', 'x'), false);
  assert.equal(S.removeMediaKeyword('ghost', 'x'), false);
  // a media without keywords never grows the key on a failed removal
  const m2 = s18('clip2.mp4');
  assert.equal(S.removeMediaKeyword(m2.id, 'anything'), false);
  assert.equal('keywords' in S.getMedia(m2.id), false);
});

test('each media metadata mutation is exactly one undo step and emits change', () => {
  S.newProject();
  const m = s18();
  let changes = 0;
  S.on('change', () => changes++);
  assert.equal(S.setMediaTags(m.id, ['beach']), true);
  assert.equal(changes, 1, 'setMediaTags emitted change once');
  assert.equal(S.undo(), true);
  assert.equal(S.getMedia(m.id).tags, undefined, 'undo removes the seeded key again');
  assert.equal(S.redo(), true);
  assert.deepEqual(S.getMedia(m.id).tags, ['beach']);
  // a second mutation: ONE undo reverts just that mutation (undo/redo emit too,
  // so measure the delta around each mutation window)
  const beforeRating = changes;
  assert.equal(S.setMediaRating(m.id, 4), true);
  assert.equal(changes, beforeRating + 1, 'setMediaRating emitted change exactly once');
  assert.equal(S.undo(), true);
  assert.deepEqual(S.getMedia(m.id).tags, ['beach'], 'tags survive the rating undo');
  assert.equal('rating' in S.getMedia(m.id), false);
  assert.equal(S.redo(), true);
  assert.equal(S.getMedia(m.id).rating, 4);
});

test('no-op media metadata calls return false WITHOUT a history step', () => {
  S.newProject();
  const m = s18();
  // clearing an absent list / unrated rating is a no-op: no seeding, no history
  assert.equal(S.setMediaTags(m.id, []), false);
  assert.equal('tags' in S.getMedia(m.id), false);
  assert.equal(S.setMediaRating(m.id, null), false);
  assert.equal('rating' in S.getMedia(m.id), false);
  // two real mutations interleaved with no-ops: exactly TWO undos revert all
  assert.equal(S.setMediaTags(m.id, ['beach']), true);
  assert.equal(S.setMediaTags(m.id, ['beach']), false); // same list: no-op
  assert.equal(S.setMediaRating(m.id, 4), true);
  assert.equal(S.setMediaRating(m.id, 4), false); // same rating: no-op
  assert.equal(S.undo(), true); // rating gone
  assert.equal('rating' in S.getMedia(m.id), false);
  assert.equal(S.undo(), true); // tags gone
  assert.equal('tags' in S.getMedia(m.id), false);
  assert.equal(S.undo(), false); // addMediaInfo pushes no history: nothing left
});

test('findMedia: any-match tags, AND across criteria, junk tolerant', () => {
  S.newProject();
  const a = s18('drone-beach.mp4');
  S.setMediaTags(a.id, ['beach', 'drone']);
  S.setMediaRating(a.id, 4);
  S.addMediaKeyword(a.id, 'sunset');
  const b = s18('city.mp4');
  S.setMediaTags(b.id, ['city']);
  S.setMediaRating(b.id, 2);
  const c = s18('music.mp3');
  state.project.media[2].kind = 'audio';
  S.setMediaRating(c.id, 5);
  S.addMediaKeyword(c.id, 'sunset');
  const d = s18('untagged.mp4'); // no metadata at all

  // any-match within tags (library order preserved)
  assert.deepEqual(S.findMedia({ tags: ['beach', 'city'] }).map(m => m.id), [a.id, b.id]);
  // case-insensitive query terms
  assert.deepEqual(S.findMedia({ tags: ['BEACH'] }).map(m => m.id), [a.id]);
  // ratingMin excludes unrated media (d)
  assert.deepEqual(S.findMedia({ ratingMin: 3 }).map(m => m.id), [a.id, c.id]);
  assert.deepEqual(S.findMedia({ ratingMin: 0 }).map(m => m.id), [a.id, b.id, c.id]);
  // AND composition
  assert.deepEqual(S.findMedia({ tags: ['beach'], ratingMin: 3 }).map(m => m.id), [a.id]);
  assert.deepEqual(S.findMedia({ tags: ['city'], ratingMin: 3 }).map(m => m.id), []);
  // keyword: whole-token match, case-insensitive
  assert.deepEqual(S.findMedia({ keyword: 'SUNSET' }).map(m => m.id), [a.id, c.id]);
  assert.deepEqual(S.findMedia({ keyword: 'sun' }).map(m => m.id), []); // not a substring
  // kind
  assert.deepEqual(S.findMedia({ kind: 'audio' }).map(m => m.id), [c.id]);
  assert.deepEqual(S.findMedia({ kind: 'VIDEO' }).map(m => m.id), [a.id, b.id, d.id]);
  // full AND composition
  assert.deepEqual(S.findMedia({ kind: 'video', tags: ['beach'], ratingMin: 4, keyword: 'sunset' }).map(m => m.id), [a.id]);
  // junk criteria are ignored; junk query objects tolerated
  assert.equal(S.findMedia({ tags: 'nope', ratingMin: 'abc', keyword: 42, kind: '' }).length, 4);
  assert.equal(S.findMedia(null).length, 4);
  assert.equal(S.findMedia().length, 4);
  // read-only: findMedia never mutates the library
  const before = JSON.stringify(state.project.media);
  S.findMedia({ tags: ['beach'], ratingMin: 9 });
  assert.equal(JSON.stringify(state.project.media), before);
  // empty library
  S.newProject();
  assert.deepEqual(S.findMedia({ tags: ['x'] }), []);
});

test('addMediaInfo does not seed metadata; serialize + deserialize stay legacy-clean', () => {
  S.newProject();
  const m = s18();
  assert.equal('tags' in m, false);
  assert.equal('rating' in m, false);
  assert.equal('keywords' in m, false);
  const json = S.serialize();
  assert.ok(!json.includes('"tags"'), 'serialize() must not leak seeded metadata');
  assert.ok(!json.includes('"rating"'));
  assert.ok(!json.includes('"keywords"'));
  // a legacy project on disk: the keys stay ABSENT through deserialize
  S.deserialize(JSON.stringify({ format: 'novacut-project', version: 2, project: {
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [] }],
    media: [{ id: 'm1', path: 'C:/m/clip1.mp4', name: 'clip1.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null }],
    subtitles: [], subtitleStyle: {},
  } }));
  const lm = S.getMedia('m1');
  assert.equal('tags' in lm, false);
  assert.equal('rating' in lm, false);
  assert.equal('keywords' in lm, false);
  // metadata written by the APIs survives a serialize/deserialize round-trip
  S.newProject();
  const m2 = s18();
  S.setMediaTags(m2.id, ['Beach']);
  S.setMediaRating(m2.id, 4);
  S.addMediaKeyword(m2.id, 'Sunset');
  S.deserialize(S.serialize());
  const rt = S.getMedia(m2.id);
  assert.deepEqual(rt.tags, ['beach']);
  assert.equal(rt.rating, 4);
  assert.deepEqual(rt.keywords, ['sunset']);
});

// =====================================================================
// Sprint 22 (task-50): applyTranscriptPlan - the bulk-mutation store API
// (the S18-B backlog note). Hermetic contract tests: ONE history step for a
// multi-fragment edit, ripple correctness, fresh fragment ids, the outgoing
// transition riding the last fragment, removedClipIds deletion, media-source
// clamping and the "nothing to do pushes no history" policy. Semantics parity
// with the CLI transcript-clean applier (cli/cli.mjs applyTranscriptPlan).
// =====================================================================

test('applyTranscriptPlan: fragment edits land in ONE history step with ripple + fresh fragment ids', () => {
  seed([clip('A', 'm1', 0, 6, { inPoint: 0 }), clip('B', 'm2', 6, 4, { inPoint: 0 })]);
  // deleteWordRange-style plan for a word span mid-A: A keeps fragments
  // [0,2]+[3,6] (source), B ripples left by the 1 removed second.
  const res = S.applyTranscriptPlan({
    ops: [
      { clipId: 'A', start: 0, inPoint: 0, duration: 2 },
      { clipId: 'A', start: 2, inPoint: 3, duration: 3 },
      { clipId: 'B', start: 5, inPoint: 0, duration: 4 } // identity op
    ],
    shifts: [{ clipId: 'B', start: 5 }],
    removedClipIds: []
  });
  assert.ok(res && res.applied >= 2, 'applied count');
  assert.equal(res.created, 1); // one fresh fragment clip spawned
  const clips = S.clipsSorted(S.getTrack(state.project.tracks[0].id));
  assert.deepEqual(clips.map(c => [c.start, c.duration, c.inPoint]), [
    [0, 2, 0], [2, 3, 3], [5, 4, 0]
  ]);
  assert.equal(clips[0].id, 'A');      // the first fragment keeps the original id
  assert.ok(clips[1].id && clips[1].id !== 'A'); // later fragments get fresh ids
  assert.deepEqual(violations(state.project), []);
  // ONE undo restores the whole edit (the bulk-contract core)
  assert.equal(S.undo(), true);
  const back = S.clipsSorted(S.getTrack(state.project.tracks[0].id));
  assert.equal(back.length, 2);
  assert.equal(back[0].duration, 6);
  assert.equal(back[1].start, 6);
  assert.equal(S.redo(), true);
  assert.equal(S.clipsSorted(S.getTrack(state.project.tracks[0].id)).length, 3);
});

test('applyTranscriptPlan: the outgoing transition rides the LAST fragment', () => {
  // A [0,6] carries an outgoing transition; B overlaps its tail so the
  // transition survives reconcile (a transition needs >= MIN_TRANSITION of
  // overlap). Cutting A's source [2,3] splits it into [0,2]+[2,5]; B ripples
  // left by the removed 1s to [3.5,7.5], still overlapping the last fragment.
  seed([clip('A', 'm1', 0, 6, { inPoint: 0 }), clip('B', 'm2', 4.5, 4, { inPoint: 0 })]);
  S.getClip('A').transition = { type: 'fade', duration: 0.4 };
  const res = S.applyTranscriptPlan({
    ops: [
      { clipId: 'A', start: 0, inPoint: 0, duration: 2 },
      { clipId: 'A', start: 2, inPoint: 3, duration: 3 },
      { clipId: 'B', start: 3.5, inPoint: 0, duration: 4 }
    ],
    shifts: [{ clipId: 'B', start: 3.5 }],
    removedClipIds: []
  });
  assert.ok(res && res.created === 1);
  const clips = S.clipsSorted(S.getTrack(state.project.tracks[0].id));
  assert.equal(clips[0].transition, null, 'inner cut boundaries are hard cuts');
  assert.deepEqual(clips[1].transition, { type: 'fade', duration: 0.4 },
    'the clip transition survives on the last fragment');
  assert.deepEqual(violations(state.project), []);
  assert.equal(S.undo(), true);
  assert.deepEqual(S.getClip('A').transition, { type: 'fade', duration: 0.4 });
});

test('applyTranscriptPlan: removedClipIds delete fully-consumed clips and ripple', () => {
  seed([
    clip('A', 'm1', 0, 6, { inPoint: 0 }),
    clip('B', 'm2', 6, 4, { inPoint: 0 }),
    clip('C', 'm1', 10, 4, { inPoint: 0 })
  ]);
  // a filler plan consumed B entirely; A cut 1s; C ripples left by 1s
  const res = S.applyTranscriptPlan({
    ops: [
      { clipId: 'A', start: 0, inPoint: 1, duration: 5 },
      { clipId: 'C', start: 9, inPoint: 0, duration: 4 } // identity, rippled
    ],
    shifts: [{ clipId: 'C', start: 9 }],
    removedClipIds: ['B', 'ghost'] // unknown ids are skipped defensively
  });
  assert.ok(res);
  assert.equal(res.removed, 1);
  assert.ok(!S.getClip('B'), 'the consumed clip is gone');
  const clips = S.clipsSorted(S.getTrack(state.project.tracks[0].id));
  assert.deepEqual(clips.map(c => c.id), ['A', 'C']);
  assert.equal(S.getClip('C').start, 9);
  assert.equal(S.getClip('A').duration, 5);
  assert.deepEqual(violations(state.project), []);
  assert.equal(S.undo(), true);
  assert.ok(S.getClip('B'), 'one undo brings the clip back');
});

test('applyTranscriptPlan: clips without ops still ripple-shift', () => {
  seed([clip('A', 'm1', 0, 6, { inPoint: 0 }), clip('B', 'm2', 6, 4, { inPoint: 0 })]);
  const res = S.applyTranscriptPlan({
    ops: [{ clipId: 'A', start: 0, inPoint: 1, duration: 5 }],
    shifts: [{ clipId: 'B', start: 5 }],
    removedClipIds: []
  });
  assert.ok(res);
  assert.equal(S.getClip('A').duration, 5);
  assert.equal(S.getClip('B').start, 5);
  assert.deepEqual(violations(state.project), []);
});

test('applyTranscriptPlan: identity-only plans change nothing and push no history', () => {
  seed([clip('A', 'm1', 0, 5), clip('B', 'm2', 5, 5)]);
  const before = JSON.stringify(state.project);
  const res = S.applyTranscriptPlan({
    ops: [
      { clipId: 'A', start: 0, inPoint: 0, duration: 5 },
      { clipId: 'B', start: 5, inPoint: 0, duration: 5 }
    ],
    shifts: [], removedClipIds: []
  });
  assert.equal(res, 0);
  assert.equal(JSON.stringify(state.project), before);
});

test('applyTranscriptPlan: fragments deep-clone the clip properties (CLI parity)', () => {
  seed([clip('A', 'm1', 0, 6, { inPoint: 0, volume: 0.4 })]);
  const res = S.applyTranscriptPlan({
    ops: [
      { clipId: 'A', start: 0, inPoint: 0, duration: 2 },
      { clipId: 'A', start: 2, inPoint: 3, duration: 3 }
    ],
    shifts: [], removedClipIds: []
  });
  assert.ok(res && res.created === 1);
  const frags = S.clipsSorted(S.getTrack(state.project.tracks[0].id));
  assert.equal(frags.length, 2);
  assert.equal(frags[1].volume, 0.4, 'the clone carries the clip properties');
  assert.equal(frags[1].mediaId, 'm1');
  assert.equal(frags[1].speed, 1);
  assert.notEqual(frags[1].id, frags[0].id);
});

test('applyTranscriptPlan: fragment durations clamp to the media source', () => {
  seed([clip('A', 'm1', 0, 10, { inPoint: 0 })], [media('m1', 'clip1.mp4', 'video', 10)]);
  // op 2 asks for source [8,12] of a 10s media -> duration clamps to 2s
  const res = S.applyTranscriptPlan({
    ops: [
      { clipId: 'A', start: 0, inPoint: 0, duration: 8 },
      { clipId: 'A', start: 8, inPoint: 8, duration: 4 }
    ],
    shifts: [], removedClipIds: []
  });
  assert.ok(res);
  const frag = S.clipsSorted(S.getTrack(state.project.tracks[0].id))[1];
  assert.equal(frag.inPoint, 8);
  assert.equal(frag.duration, 2);
  assert.deepEqual(violations(state.project), []);
});

test('applyTranscriptPlan: malformed plans return 0; invalid numbers throw BEFORE mutating', () => {
  seed([clip('A', 'm1', 0, 5)]);
  assert.equal(S.applyTranscriptPlan(null), 0);
  assert.equal(S.applyTranscriptPlan({ ops: 'nope', shifts: [] }), 0);
  assert.equal(S.applyTranscriptPlan({ ops: [], shifts: [] }), 0);
  const before = JSON.stringify(state.project);
  // unknown clip id -> CLI parity: throw, project untouched
  assert.throws(() => S.applyTranscriptPlan({
    ops: [{ clipId: 'ghost', inPoint: 0, duration: 1 }], shifts: []
  }), /clip not found/);
  assert.throws(() => S.applyTranscriptPlan({
    ops: [{ clipId: 'A', inPoint: -1, duration: 1 }], shifts: []
  }), /invalid inPoint/);
  assert.throws(() => S.applyTranscriptPlan({
    ops: [{ clipId: 'A', inPoint: 0, duration: 0 }], shifts: []
  }), /invalid duration/);
  assert.throws(() => S.applyTranscriptPlan({
    ops: [{ clipId: 'A', start: 'x', inPoint: 0, duration: 1 }], shifts: []
  }), /invalid start/);
  assert.throws(() => S.applyTranscriptPlan({
    ops: [], shifts: [{ clipId: 'A', start: -2 }]
  }), /invalid shift start/);
  // inPoint past the media end -> throw (CLI parity), nothing applied
  assert.throws(() => S.applyTranscriptPlan({
    ops: [{ clipId: 'A', inPoint: 99, duration: 1 }], shifts: []
  }), /past the end/);
  assert.equal(JSON.stringify(state.project), before, 'a rejected plan never mutates');
});

// =====================================================================
// Sprint 26C (task-58): setMediaPath + relinkMediaBatch - the store API
// behind the batch relink wizard. The store stays DOM/node-free: the
// path-EXISTS/probe check is the CALLER's job via the main.js 'media:probe'
// IPC (preload mediaProbe), so these hermetic tests pin the STORE contract
// only - extension/kind validation, one-history-step bulk semantics, the
// no-op policy and the emit pair. The IPC itself is Electron-bound and has
// no hermetic surface here (documented in the task report; the store side is
// what a bad probe feeds into).
// =====================================================================

// Count emits for the assertions below (listeners are module-global; each
// test counts its own closure so earlier registrations never interfere).
function countS26Events(...evts) {
  const counts = {};
  for (const e of evts) {
    counts[e] = 0;
    S.on(e, () => { counts[e]++; });
  }
  return counts;
}

test('S26-C: setMediaPath applies a valid relink with ONE history step + change/media emits', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const before = S.getMedia('m1').path;
  const counts = countS26Events('change', 'media');
  assert.equal(S.setMediaPath('m1', 'C:\\b-roll\\beach-sunrise.mp4'), true);
  assert.equal(S.getMedia('m1').path, 'C:\\b-roll\\beach-sunrise.mp4');
  assert.ok(counts.change >= 1 && counts.media >= 1, 'the relink emits change + media');
  // ONE step: undo restores the original path, redo re-applies (seed() cleared
  // the history stack, so nothing else sits between the two assertions).
  assert.equal(S.undo(), true);
  assert.equal(S.getMedia('m1').path, before);
  assert.equal(S.redo(), true);
  assert.equal(S.getMedia('m1').path, 'C:\\b-roll\\beach-sunrise.mp4');
});

test('S26-C: setMediaPath rejects a wrong-kind extension without touching history', () => {
  seed([clip('A', 'm1', 0, 5), clip('B', 'm2', 0, 5)]);
  const before = JSON.stringify(state.project);
  assert.equal(S.setMediaPath('m1', 'C:\\pics\\photo.png'), false, 'video media rejects an image extension');
  assert.equal(S.setMediaPath('m2', 'C:\\music\\song.txt'), false, 'a non-media extension rejects');
  assert.equal(S.setMediaPath('m2', 'C:\\music\\'), false, 'a path with no extension rejects');
  assert.equal(JSON.stringify(state.project), before, 'a rejected relink never mutates');
  assert.equal(S.undo(), false, 'no history step was pushed');
});

test('S26-C: setMediaPath rejects unknown mediaId and junk paths', () => {
  seed([clip('A', 'm1', 0, 5)]);
  assert.equal(S.setMediaPath('nope', 'C:\\x\\clip1.mp4'), false);
  assert.equal(S.setMediaPath('m1', ''), false);
  assert.equal(S.setMediaPath('m1', null), false);
  assert.equal(S.setMediaPath('m1', 42), false);
  assert.equal(S.undo(), false);
});

test('S26-C: setMediaPath no-op (same path, case/separator-insensitive) pushes nothing', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const p = S.getMedia('m1').path; // <ROOT>/testmedia/clip1.mp4 (forward slashes)
  // Windows case-insensitivity + separator mix (the importMedia normPath rule)
  assert.equal(S.setMediaPath('m1', p.replace(/\//g, '\\').toUpperCase()), false);
  assert.equal(S.getMedia('m1').path, p, 'the recorded path stays byte-identical');
  assert.equal(S.undo(), false, 'a no-op pushes no history step');
});

test('S26-C: setMediaPath meta merges probe fields and nulls the stale thumb', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const m = S.getMedia('m1');
  m.thumbUrl = '/__media/old-thumb.jpg';
  assert.equal(S.setMediaPath('m1', 'D:\\media\\clip1.mp4', {
    duration: 12.5, width: 1280, height: 720, fps: 29.97, hasVideo: true, hasAudio: false, junk: 'x'
  }), true);
  assert.equal(m.duration, 12.5);
  assert.equal(m.width, 1280);
  assert.equal(m.height, 720);
  assert.equal(m.fps, 29.97);
  assert.equal(m.hasVideo, true);
  assert.equal(m.hasAudio, false);
  assert.equal(m.thumbUrl, null, 'the stale thumb is dropped with the metadata');
  assert.equal('junk' in m, false, 'unknown meta keys are ignored');
});

test('S26-C: relinkMediaBatch rides N relinks in ONE history step', () => {
  seed([clip('A', 'm1', 0, 5), clip('B', 'm2', 5, 5)],
    [media('m1', 'clip1.mp4', 'video', 10), media('m2', 'clip2.mp4', 'video', 10)]);
  const before1 = S.getMedia('m1').path, before2 = S.getMedia('m2').path;
  const counts = countS26Events('change', 'media');
  const res = S.relinkMediaBatch([
    { mediaId: 'm1', path: 'E:\\relinked\\one.mp4', meta: { duration: 8 } },
    { mediaId: 'm2', path: 'E:\\relinked\\two.mov' }
  ]);
  assert.deepEqual(res, { applied: 2, skipped: 0, warnings: [] });
  assert.equal(S.getMedia('m1').path, 'E:\\relinked\\one.mp4');
  assert.equal(S.getMedia('m1').duration, 8, 'per-entry meta rides along');
  assert.equal(S.getMedia('m2').path, 'E:\\relinked\\two.mov');
  assert.ok(counts.change >= 1 && counts.media >= 1, 'the batch emits once (change + media)');
  // ONE step: a single undo restores BOTH paths, redo re-applies both
  assert.equal(S.undo(), true);
  assert.equal(S.getMedia('m1').path, before1);
  assert.equal(S.getMedia('m2').path, before2);
  assert.equal(S.redo(), true);
  assert.equal(S.getMedia('m1').path, 'E:\\relinked\\one.mp4');
  assert.equal(S.getMedia('m2').path, 'E:\\relinked\\two.mov');
});

test('S26-C: relinkMediaBatch mixed valid/invalid -> applied/skipped counts + warnings', () => {
  seed([clip('A', 'm1', 0, 5), clip('B', 'm2', 0, 5)],
    [media('m1', 'clip1.mp4', 'video', 10), media('m2', 'music.mp3', 'audio', 10)]);
  const m2Before = S.getMedia('m2').path;
  const res = S.relinkMediaBatch([
    { mediaId: 'm1', path: 'F:\\ok\\clip1.mp4' },       // valid
    { mediaId: 'ghost', path: 'F:\\ok\\x.mp4' },         // unknown media id
    { mediaId: 'm2', path: 'F:\\wrong\\clip2.mp4' },     // kind mismatch (audio media, video ext)
    { mediaId: 'm1', path: '' },                          // junk path
    null                                                   // junk entry
  ]);
  assert.equal(res.applied, 1);
  assert.equal(res.skipped, 4);
  assert.equal(res.warnings.length, 4, 'every skip carries a warning');
  assert.ok(res.warnings.every(w => typeof w === 'string' && w.length > 0));
  assert.equal(S.getMedia('m1').path, 'F:\\ok\\clip1.mp4');
  assert.equal(S.getMedia('m2').path, m2Before, 'the kind-mismatched pick never sticks');
  // ONE step for the single applied entry: undo restores it
  assert.equal(S.undo(), true);
  assert.notEqual(S.getMedia('m1').path, 'F:\\ok\\clip1.mp4');
});

test('S26-C: relinkMediaBatch empty / all-skipped batch is a no-op without history', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const before = JSON.stringify(state.project);
  const counts = countS26Events('change', 'media');
  assert.deepEqual(S.relinkMediaBatch([]), { applied: 0, skipped: 0, warnings: [] });
  assert.deepEqual(S.relinkMediaBatch(null), { applied: 0, skipped: 0, warnings: [] });
  const res = S.relinkMediaBatch([{ mediaId: 'ghost', path: 'x.mp4' }]);
  assert.equal(res.applied, 0);
  assert.equal(res.skipped, 1);
  assert.equal(JSON.stringify(state.project), before, 'nothing mutates');
  assert.equal(counts.change, 0, 'nothing emits');
  assert.equal(S.undo(), false, 'no history step was pushed');
});

test('S26-C: MEDIA_KIND_EXTS mirrors the main.js probeMedia classification', () => {
  // main.js: kind = isImage ? image : isAudio ? audio : video over MEDIA_EXTS
  // (.gif stays video because IMAGE_EXTS excludes it; subtitle extensions are
  // absent because ffprobe cannot probe them). The store map is the mirror.
  assert.ok(S.MEDIA_KIND_EXTS.video.includes('.mp4'));
  assert.ok(S.MEDIA_KIND_EXTS.video.includes('.mkv'));
  assert.ok(S.MEDIA_KIND_EXTS.video.includes('.gif'), '.gif rides the video set (main.js IMAGE_EXTS excludes it)');
  assert.ok(S.MEDIA_KIND_EXTS.image.includes('.png'));
  assert.ok(S.MEDIA_KIND_EXTS.image.includes('.jpeg'));
  assert.ok(!S.MEDIA_KIND_EXTS.image.includes('.gif'));
  assert.ok(S.MEDIA_KIND_EXTS.audio.includes('.mp3'));
  assert.ok(S.MEDIA_KIND_EXTS.audio.includes('.flac'));
  assert.ok(!S.MEDIA_KIND_EXTS.video.includes('.png'));
  assert.ok(!S.MEDIA_KIND_EXTS.audio.includes('.mp4'));
});

// =====================================================================
// Sprint 30B (task-66): setSubtitleProfile - the CJK/bilingual subtitle
// pipeline's write API (project.subtitleProfile drives the profiled .srt
// export + burned-in caption wrapping). Contract: a known id is ONE history
// step + 'change' emit; an unknown/blank id is REJECTED (no history, no
// emit - the house no-op policy; the genericSrt fallback lives on the read
// side: validate.js normalization + subtitles.js profileById); re-setting
// the same id is a no-op.
// =====================================================================

test('S30-B: setSubtitleProfile writes a known profile in ONE history step', () => {
  seed([]);
  assert.equal('subtitleProfile' in state.project, false, 'legacy: absent stays absent until the first write');
  const counts = countS26Events('change');
  assert.equal(S.setSubtitleProfile('youtubeSrt'), true);
  assert.equal(state.project.subtitleProfile, 'youtubeSrt');
  assert.equal(counts.change, 1, 'one emit per successful write');
  // ONE step: undo removes the key again (the legacy absent state), redo re-applies
  assert.equal(S.undo(), true);
  assert.equal('subtitleProfile' in state.project, false, 'undo restores the absent state byte-for-byte');
  assert.equal(S.redo(), true);
  assert.equal(state.project.subtitleProfile, 'youtubeSrt');
});

test('S30-B: setSubtitleProfile rejects unknown/blank ids without touching history', () => {
  seed([]);
  const before = JSON.stringify(state.project);
  const counts = countS26Events('change');
  for (const bad of ['definitely-not-a-profile', '', '   ', null, undefined, 42, {}, []]) {
    assert.equal(S.setSubtitleProfile(bad), false, `${JSON.stringify(bad)} must be rejected`);
  }
  assert.equal(JSON.stringify(state.project), before, 'nothing mutates');
  assert.equal(counts.change, 0, 'nothing emits');
  assert.equal(S.undo(), false, 'no history step was pushed');
  // the known ids still work after the rejections
  assert.equal(S.setSubtitleProfile('genericSrt'), true);
  assert.equal(state.project.subtitleProfile, 'genericSrt');
});

test('S30-B: setSubtitleProfile is a no-op when the profile already matches', () => {
  seed([]);
  assert.equal(S.setSubtitleProfile('reelsBurned'), true);
  const snap = JSON.stringify(state.project);
  const counts = countS26Events('change');
  assert.equal(S.setSubtitleProfile('reelsBurned'), false, 'same id: no-op');
  assert.equal(JSON.stringify(state.project), snap, 'a no-op never mutates');
  assert.equal(counts.change, 0, 'a no-op never emits');
  assert.equal(S.undo(), true, 'the history stack holds exactly the ONE successful write');
  assert.equal('subtitleProfile' in state.project, false);
});

// =====================================================================
// Sprint 35 (task-71): import robustness (fps snapping), undo depth on
// 1h+ projects (the 96 MB history byte cap), and the auto-proxy threshold.
// =====================================================================

test('S35: snapImportFps snaps odd/VFR rates and keeps pull-down nominals', () => {
  // odd rate -> nearest nominal by RELATIVE distance. For 27.5 that is 29.97:
  // |27.5-29.97|/29.97 = 8.24% beats |27.5-30|/30 = 8.33% (and |27.5-25|/25 = 10%).
  // The rule is deterministic + documented, not a judgement call per rate.
  const odd = S.snapImportFps(27.5);
  assert.equal(odd.fps, 29.97);
  assert.equal(odd.snapped, true);
  assert.equal(odd.reason, 'snap');
  // a VFR screen-capture average (126126/5005 = 25.2) -> 25, flag rides along
  const vfr = S.snapImportFps(126126 / 5005, { vfr: true });
  assert.equal(vfr.fps, 25);
  assert.equal(vfr.snapped, true);
  assert.equal(vfr.vfr, true);
  // pull-down / standard nominals sit exactly on their entry: untouched
  for (const f of [12, 15, 23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 120, 144, 240]) {
    const r = S.snapImportFps(f);
    assert.equal(r.fps, f, `${f} must pass through`);
    assert.equal(r.snapped, false, `${f} must not report a snap`);
    assert.equal(r.reason, null);
  }
  // junk / out-of-range -> the house default 30 with reason 'invalid'
  for (const bad of [0, -5, NaN, Infinity, null, undefined, 'abc', {}, [], 1000, 481]) {
    const r = S.snapImportFps(bad);
    assert.equal(r.fps, 30, `${JSON.stringify(bad)} -> 30`);
    assert.equal(r.reason, 'invalid');
    assert.equal(r.snapped, true);
  }
  // near-miss rounding noise snaps onto the exact nominal (24.006 -> 24)
  assert.equal(S.snapImportFps(24.006).fps, 24);
  assert.equal(S.snapImportFps(29.9705).fps, 29.97);
  // determinism + totality: never throws, same input -> same output
  assert.deepEqual(S.snapImportFps(31.7), S.snapImportFps(31.7));
  assert.equal(S.snapImportFps(31.7).fps, 30, '31.7 is nearer 30 (5.7%) than 29.97 (5.8%)');
});

test('S35: addMediaInfo stores the snapped fps and seeds no extra keys', () => {
  S.newProject();
  const m = S.addMediaInfo({
    path: 'C:/v/odd.mp4', name: 'odd.mp4', kind: 'video', duration: 10,
    width: 1920, height: 1080, fps: 27.5, hasVideo: true, hasAudio: true,
    vfr: true, bitDepth: 10 // probe hints ride the RESULT, not the media entry
  });
  assert.equal(m.fps, 29.97, 'the odd rate snapped at import (27.5 -> nearest nominal 29.97)');
  // the media shape is the legacy shape: no vfr/bitDepth keys seeded
  // (byte stability - the S18A "never seed" policy)
  assert.equal('vfr' in m, false);
  assert.equal('bitDepth' in m, false);
  assert.deepEqual(Object.keys(m).sort(), [
    'duration', 'fps', 'hasAudio', 'hasVideo', 'height', 'id', 'kind', 'name', 'path', 'thumbUrl', 'width'
  ].sort());
  S.removeMedia(m.id);
  assert.ok(!S.getMedia(m.id), 'cleanup: the test media is gone');
});

test('S35: relinkMediaBatch snaps the replacement fps like an import', () => {
  S.newProject();
  S.addMediaInfo({ path: 'C:/v/a.mp4', name: 'a.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true });
  const m = state.project.media[0];
  const res = S.relinkMediaBatch([{
    mediaId: m.id, path: 'C:/v/replace.mp4',
    meta: { duration: 12, width: 3840, height: 2160, fps: 59.99, hasVideo: true, hasAudio: true }
  }]);
  assert.equal(res.applied, 1);
  // 59.99 -> nearest nominal is 60 (0.017% away) vs 59.94 (0.083%)
  assert.equal(S.getMedia(m.id).fps, 60);
  assert.equal(S.getMedia(m.id).width, 3840);
});

test('S35: undo depth survives a 1h+ transcript-heavy project (count cap binds)', () => {
  // Measured before (48 MB byte cap): this project's ~0.9 MB snapshots cut
  // the undo depth to 53 of the promised 60. With the S35 96 MB cap the
  // COUNT cap must bind again.
  S.newProject();
  const clips = Array.from({ length: 240 }, (_, i) => clip('big' + i, 'm1', i * 15, 15));
  state.project.tracks[0].clips = clips;
  state.project.media = [media('m1', 'long.mp4', 'video', 3600)];
  state.project.subtitles = Array.from({ length: 3000 }, (_, i) => ({
    id: 's' + i, start: i * 1.2, end: i * 1.2 + 1,
    text: 'cue number ' + i + ' with a reasonably long line of subtitle text to measure bytes'
  }));
  const snapMb = JSON.stringify(state.project).length * 2 / 1024 / 1024;
  assert.ok(snapMb > 0.5, `fixture must be transcript-heavy (got ${snapMb.toFixed(2)} MB/snapshot)`);
  for (let i = 0; i < 200; i++) S.setClipProp('big0', 'volume', 0.4 + i / 10000);
  let n = 0;
  while (S.undo()) n++;
  assert.equal(n, 60, 'the 60-step count cap must bind on a 1h+ project');
});

test('S35: shouldAutoProxy threshold (clip count / 4K media)', () => {
  assert.equal(S.shouldAutoProxy([], 24), true, '24 clips trips the threshold');
  assert.equal(S.shouldAutoProxy([], 23), false);
  assert.equal(S.shouldAutoProxy([], 0), false);
  assert.equal(S.shouldAutoProxy([media('m1', 'a.mp4', 'video', 10, { width: 3840, height: 2160 })], 1), true, '4K trips it');
  assert.equal(S.shouldAutoProxy([media('m1', 'a.mp4', 'video', 10, { width: 2160, height: 3840 })], 0), true, 'portrait 4K counts');
  assert.equal(S.shouldAutoProxy([media('m1', 'a.mp4', 'video', 10)], 0), false, '1080p does not');
  assert.equal(S.shouldAutoProxy([media('m1', 'a.mp4', 'audio', 10)], 0), false, 'audio has no video stream');
  assert.equal(S.shouldAutoProxy([media('m1', 'still.png', 'image', 5)], 0), false, 'images are excluded (ensureProxy rule)');
  assert.equal(S.shouldAutoProxy(null, 'abc'), false, 'junk -> false');
  assert.equal(S.shouldAutoProxy(undefined, null), false);
});

// =====================================================================
// Sprint 40A (task-74): per-track audio chains (project.audioChains) -
// the STORE side of the Audio Chain Builder. The engine contract lives in
// tests/audiochain.test.mjs and the load path in tests/validate.test.mjs;
// these tests pin the store mechanics: silent junk repair (the house split -
// warnings live in validate.js), the no-op matrix, canonical no-op
// comparison across param key orders, and multi-step history behaviour.
// =====================================================================

const V40 = await core('validate');

test('S40-A: setTrackAudioChain repairs junk params silently (warnings live in validate.js)', () => {
  S.newProject();
  const t = state.project.tracks[0].id;
  // junk gain + duplicate stage + unknown stage: the write path repairs
  // through audiochain.normalizeChain and surfaces nothing
  assert.equal(S.setTrackAudioChain(t, [
    { id: 'volume', params: { gain: 'abc' } },
    { id: 'volume', params: { gain: 3 } },
    { id: 'definitely-not-a-stage' }
  ]), true);
  const chain = S.getTrackAudioChain(t);
  assert.equal(chain.length, 1, 'duplicate + unknown stage dropped');
  assert.equal(chain[0].id, 'volume');
  assert.equal(chain[0].params.gain, 1, 'junk gain -> schema default');
  // the SAME junk through the load path warns - the house split
  const loaded = V40.normalizeProject({
    name: 'test', width: 1920, height: 1080, fps: 30,
    tracks: [{ id: t, kind: 'video', name: 'V', clips: [] }],
    media: [], subtitles: [], subtitleStyle: {},
    audioChains: { [t]: [{ id: 'volume', params: { gain: 'abc' } }] }
  });
  assert.ok(loaded.warnings.some(w => /Audio chain for track/.test(w) && /gain/.test(w)),
    'the load path warns for the same junk: ' + JSON.stringify(loaded.warnings));
});

test('S40-A: setTrackAudioChain junk chain inputs normalize to a clear/no-op', () => {
  S.newProject();
  const t = state.project.tracks[0].id;
  // every junk input normalizes to zero stages: with no entry there is
  // nothing to clear -> false, no history, no mutation
  for (const junk of [null, undefined, 42, 'volume', {}, true, [1, 2]]) {
    assert.equal(S.setTrackAudioChain(t, junk), false, `${JSON.stringify(junk)} -> no-op`);
  }
  assert.deepEqual(state.project.audioChains, {});
  assert.equal(S.undo(), false, 'no history step was pushed');
});

test('S40-A: re-writing an equivalent chain in another param key order is a no-op', () => {
  S.newProject();
  const t = state.project.tracks[0].id;
  S.setTrackAudioChain(t, [{ id: 'compressor', params: { thresholdDb: -20, ratio: 4, attackMs: 10, releaseMs: 200, makeup: 3 } }]);
  const snap = JSON.stringify(state.project);
  const counts = countS26Events('change');
  assert.equal(S.setTrackAudioChain(t, [
    { id: 'compressor', params: { makeup: 3, releaseMs: 200, attackMs: 10, ratio: 4, thresholdDb: -20 } }
  ]), false, 'normalizeChain canonicalizes param order, so this is identical');
  assert.equal(JSON.stringify(state.project), snap, 'a no-op never mutates');
  assert.equal(counts.change, 0, 'a no-op never emits');
  assert.equal(S.undo(), true, 'the history stack holds exactly the ONE original write');
});

test('S40-A: chain edits stack as separate history steps and undo cleanly', () => {
  S.newProject();
  const t = state.project.tracks[0].id;
  S.setTrackAudioChain(t, [{ id: 'volume', params: { gain: 1.5 } }]); // step 1
  S.setTrackAudioChain(t, [{ id: 'volume', params: { gain: 2 } }]);   // step 2
  S.setTrackAudioChain(t, [{ id: 'gate' }]);                          // step 3
  assert.equal(S.getTrackAudioChain(t)[0].id, 'gate');
  assert.equal(S.undo(), true);
  assert.equal(S.getTrackAudioChain(t)[0].id, 'volume');
  assert.equal(S.getTrackAudioChain(t)[0].params.gain, 2);
  assert.equal(S.undo(), true);
  assert.equal(S.getTrackAudioChain(t)[0].params.gain, 1.5);
  assert.equal(S.undo(), true);
  assert.deepEqual(state.project.audioChains, {});
  assert.equal(S.undo(), false, 'the stack is empty');
});

test('S40-A: newProject resets the chain map (session isolation)', () => {
  S.newProject();
  const t = state.project.tracks[0].id;
  S.setTrackAudioChain(t, [{ id: 'volume', params: { gain: 2 } }]);
  S.newProject();
  assert.deepEqual(state.project.audioChains, {}, 'a fresh project starts with the empty seeded map');
  assert.equal(S.undo(), false, 'newProject cleared the history');
});

// ---------- Sprint 41 (task-80 item 3): cover plan registry ----------
// project.coverPlans: { planId: record } - the Cover Studio named-plan
// registry. Contract: the audioChains precedent (seeded {} for fresh
// projects, legacy-absent until first write, ONE history step per successful
// mutation, no-ops push no history, read paths never seed).

test('S41 coverPlans: newProject seeds the empty registry', () => {
  S.newProject();
  assert.deepEqual(state.project.coverPlans, {}, 'a fresh project starts with the empty seeded map');
});

test('S41 coverPlans: saveCoverPlan writes ONE history step with the canonical record', () => {
  seed([]);
  const fields = {
    template: 'bold-banner', size: 'youtube', palette: 'candy',
    headline: 'Big Idea', subtext: 'details inside'
  };
  assert.equal(S.saveCoverPlan('my-plan', fields), true);
  assert.deepEqual(Object.keys(state.project.coverPlans), ['my-plan']);
  const rec = state.project.coverPlans['my-plan'];
  assert.deepEqual(Object.keys(rec),
    ['template', 'size', 'palette', 'headline', 'subtext', 'number', 'before', 'after', 'caption'],
    'the covers.js normalizer emits the canonical key order');
  assert.equal(rec.headline, 'Big Idea');
  // ONE history step: undo restores the pre-write state, then the stack is empty
  assert.equal(S.undo(), true);
  assert.deepEqual(state.project.coverPlans, {}, 'the write is undone');
  assert.equal(S.undo(), false, 'the stack holds exactly the ONE successful write');
});

test('S41 coverPlans: no-op policy - blank id / identical re-write push no history', () => {
  seed([]);
  assert.equal(S.saveCoverPlan('   ', { headline: 'x' }), false, 'a blank id is rejected');
  assert.equal(S.undo(), false, 'no history step was pushed');
  const fields = { template: 'bold-banner', size: 'youtube', headline: 'Same' };
  assert.equal(S.saveCoverPlan('p1', fields), true); // history: [write]
  assert.equal(S.saveCoverPlan('p1', fields), false, 'an identical re-write is a no-op');
  assert.equal(S.undo(), true, 'the ONE real write pops');
  assert.equal(S.undo(), false, 'the no-op pushed no history step');
});

test('S41 coverPlans: the read path never seeds a legacy-absent registry', () => {
  S.newProject();
  delete state.project.coverPlans; // the legacy-absent state
  assert.equal(S.getCoverPlan('nope'), null);
  assert.deepEqual(S.listCoverPlanIds(), []);
  assert.equal(S.removeCoverPlan('nope'), false);
  assert.equal('coverPlans' in state.project, false, 'reads never seed the key');
  assert.equal(S.undo(), false, 'reads and rejected removes push no history');
});

test('S41 coverPlans: getCoverPlan repairs hand-edited junk; list sorts canonically', () => {
  S.newProject();
  state.project.coverPlans = {
    zed: { size: 'not-a-size', headline: 'x'.repeat(300), template: 'nope' },
    alpha: { headline: 'A' }
  };
  const z = S.getCoverPlan('zed');
  assert.equal(z.size, 'youtube', 'unknown size repairs to the registry fallback');
  assert.equal([...z.headline].length, 60, 'text caps ride the normalizer');
  assert.equal(z.template, '', 'unknown template repairs to the silent default form');
  assert.deepEqual(S.listCoverPlanIds(), ['alpha', 'zed'], 'ids list in canonical ascending order');
  assert.equal(S.getCoverPlan('alpha').headline, 'A');
  assert.equal(S.getCoverPlan('missing'), null);
  assert.equal(S.undo(), false, 'the read path pushed no history');
});

test('S41 coverPlans: removeCoverPlan deletes with ONE history step; absent is a no-op', () => {
  seed([]);
  // absent remove: no history, no seeding (the clearTrackAudioChain precedent)
  assert.equal(S.removeCoverPlan('ghost'), false);
  assert.equal(S.undo(), false, 'the absent remove pushed no history');
  S.saveCoverPlan('p1', { headline: 'one' });
  assert.equal(S.removeCoverPlan('p1'), true);
  assert.deepEqual(S.listCoverPlanIds(), []);
  // ONE history step for the save + ONE for the remove: two undos restore
  assert.equal(S.undo(), true, 'the remove undone -> p1 back');
  assert.deepEqual(S.listCoverPlanIds(), ['p1']);
  assert.equal(S.undo(), true, 'the save undone -> the registry empty again');
  assert.deepEqual(S.listCoverPlanIds(), []);
  assert.equal(S.undo(), false, 'the stack held exactly the two successful mutations');
});

// =====================================================================
// Sprint 47 (task-85) - destructive overdub replacement: the one-history-
// step segment-swap API (store.replaceSegmentWithAudio). Contract: the S42
// deferral paid down - trim/mute the selected speech window inside the clip,
// place the replacement media aligned to it, reconcile neighbours, ONE undo
// step, legacy byte-stability preserved.
// =====================================================================

// seed an AUDIO-track project (the trim branch's home: an audio track hosts
// the wav) with the given clips + media list.
function seedS47Audio(clips, mediaList) {
  S.newProject();
  state.project.tracks[0] = { id: 't0', kind: 'audio', name: 'VO', height: 48, muted: false, locked: false, visible: true, clips };
  state.project.media = mediaList;
  return state.project;
}
const s47Media = () => [media('mvo', 'vo.wav', 'audio', 20), media('mtts', 'tts.wav', 'audio', 2)];

test('S47 trim: the speech window is cut out, the voice lands aligned, neighbors ripple by delta', () => {
  seedS47Audio([clip('A', 'mvo', 0, 10), clip('N', 'mvo', 10, 5)], s47Media());
  const r = S.replaceSegmentWithAudio('A', 2, 5, 'mtts');
  assert.equal(r.mode, 'trim');
  assert.equal(r.removedSec, 3);
  assert.equal(r.placedSec, 2);
  assert.equal(r.deltaSec, -1, 'delta = placedSec - removedSec');
  const A = S.getClip('A');
  // head: the original reshaped into [0, 2) (the applyTranscriptPlan first-op rule)
  assert.equal(A.duration, 2);
  assert.equal(A.inPoint, 0);
  assert.equal(A.start, 0);
  // placed voice [2, 4): aligned to the window start, full wav duration
  const placed = S.getClip(r.placedClipId);
  assert.equal(placed.mediaId, 'mtts');
  assert.equal(placed.start, 2);
  assert.equal(placed.duration, 2);
  // tail: fresh fragment [4, 9) carrying source [5, 10)
  const tail = S.getClip(r.fragmentIds[0]);
  assert.notEqual(tail.id, 'A', 'the tail is a fresh-id fragment');
  assert.equal(tail.start, 4, 'a + placedSec');
  assert.equal(tail.inPoint, 5, 'speed-aware source offset');
  assert.equal(tail.duration, 5);
  // the neighbor rippled by delta: 10 -> 9, contiguous with the assembly end
  assert.equal(S.getClip('N').start, 9);
  assert.deepEqual(violations(state.project), []);
});

test('S47: ONE history step - undo restores the pre-surgery project byte-identically', () => {
  seedS47Audio([clip('A', 'mvo', 0, 10), clip('N', 'mvo', 10, 5)], s47Media());
  const before = JSON.stringify(state.project);
  const counts = countS26Events('change');
  S.replaceSegmentWithAudio('A', 2, 5, 'mtts');
  assert.equal(counts.change, 1, 'exactly one emit for the whole surgery');
  assert.equal(S.undo(), true);
  assert.equal(JSON.stringify(state.project), before, 'byte-identical restore');
  assert.equal(S.undo(), false, 'the stack holds exactly the ONE successful surgery');
  // the selection was cleared (the applyTranscriptPlan bulk precedent)
  seedS47Audio([clip('A', 'mvo', 0, 10)], s47Media());
  S.selectClip('A');
  S.replaceSegmentWithAudio('A', 2, 5, 'mtts');
  assert.equal(state.selection.size, 0);
});

test('S47 mute: the window is muted in place (picture stays) and the voice lands on a created Overdub track', () => {
  S.newProject();
  state.project.tracks[0].clips = [clip('A', 'mv', 0, 10), clip('N', 'mv', 10, 5)];
  state.project.media = [media('mv', 'clip1.mp4', 'video', 30), media('mtts', 'tts.wav', 'audio', 2)];
  const r = S.replaceSegmentWithAudio('A', 3, 6, 'mtts', { overdubTrackName: 'Overdub' });
  assert.equal(r.mode, 'mute', 'a video track cannot host the wav');
  assert.equal(r.deltaSec, 0, 'mute mode never ripples');
  assert.equal(r.overdubCreated, true);
  // geometry preserved: head [0,3), muted middle [3,6), tail [6,10)
  const A = S.getClip('A');
  assert.equal(A.duration, 3);
  assert.equal(A.muted, false, 'the head keeps its audio');
  const mid = S.getClip(r.fragmentIds[0]);
  assert.equal(mid.muted, true, 'the middle fragment is the silent window');
  assert.equal(mid.start, 3);
  assert.equal(mid.inPoint, 3);
  assert.equal(mid.duration, 3);
  const tail = S.getClip(r.fragmentIds[1]);
  assert.equal(tail.start, 6);
  assert.equal(tail.inPoint, 6);
  assert.equal(tail.duration, 4);
  assert.equal(S.getClip('N').start, 10, 'no ripple in mute mode');
  // the Overdub track: created once, role voice (the S42 creation shape),
  // clip aligned to the window start
  const ovd = state.project.tracks.find(t => t.name === 'Overdub');
  assert.ok(ovd, 'the Overdub track was created');
  assert.equal(ovd.kind, 'audio');
  assert.equal(ovd.role, 'voice');
  assert.equal(ovd.clips.length, 1);
  assert.equal(ovd.clips[0].start, 3);
  assert.equal(ovd.clips[0].mediaId, 'mtts');
  assert.equal(r.placedTrackId, ovd.id);
  assert.deepEqual(violations(state.project), []);
  // ONE history step: undo restores everything (fragments + track) byte-identically
  assert.equal(S.undo(), true);
  assert.equal(state.project.tracks.find(t => t.name === 'Overdub'), undefined, 'the created track is gone');
  assert.equal(S.getClip('A').duration, 10);
});

test('S47 mute: the Overdub track is reused by name across runs (created once)', () => {
  S.newProject();
  state.project.tracks[0].clips = [clip('A', 'mv', 0, 10), clip('N', 'mv', 10, 5)];
  state.project.media = [media('mv', 'clip1.mp4', 'video', 30), media('mtts', 'tts.wav', 'audio', 2)];
  S.replaceSegmentWithAudio('A', 3, 6, 'mtts', { overdubTrackName: 'Overdub' });
  const r2 = S.replaceSegmentWithAudio('N', 11, 12, 'mtts', { overdubTrackName: 'Overdub' });
  assert.equal(r2.overdubCreated, false, 'the existing track is reused');
  const ovdTracks = state.project.tracks.filter(t => t.name === 'Overdub');
  assert.equal(ovdTracks.length, 1);
  assert.equal(ovdTracks[0].clips.length, 2);
  assert.deepEqual(violations(state.project), []);
});

test('S47: a window outside the clip is a silent no-op; an overhanging window clamps with a warning', () => {
  seedS47Audio([clip('A', 'mvo', 0, 10)], s47Media());
  // no intersection: null, no history, no mutation (the "nothing to do" policy)
  assert.equal(S.replaceSegmentWithAudio('A', 12, 15, 'mtts'), null);
  assert.equal(S.undo(), false, 'the no-op pushed no history');
  assert.equal(state.project.tracks[0].clips.length, 1);
  // overhanging window [6, 15] clamps to [6, 10): head-only trim + warning
  const r = S.replaceSegmentWithAudio('A', 6, 15, 'mtts');
  assert.ok(r);
  assert.equal(r.removedSec, 4, 'clamped to the clip span');
  assert.ok(r.warnings.some(w => /clamped/.test(w)), JSON.stringify(r.warnings));
  assert.equal(S.getClip('A').duration, 6);
  assert.equal(S.getClip(r.placedClipId).start, 6);
  assert.deepEqual(violations(state.project), []);
});

test('S47 trim: a full-clip window deletes the original and ripples the neighbors', () => {
  seedS47Audio([clip('A', 'mvo', 0, 6), clip('N', 'mvo', 6, 4)], s47Media());
  const r = S.replaceSegmentWithAudio('A', 0, 6, 'mtts');
  assert.equal(r.clipId, null, 'the original clip is gone');
  assert.equal(S.getClip('A'), null);
  assert.equal(r.deltaSec, -4, '6s removed, 2s placed');
  assert.equal(S.getClip(r.placedClipId).start, 0);
  assert.equal(S.getClip('N').start, 2, 'the neighbor rippled onto the replacement');
  assert.deepEqual(violations(state.project), []);
});

test('S47 trim: the source math is speed-aware (inPoint + timeline offset * speed)', () => {
  // clip [0,6] speed 2 inPoint 4 -> source [4,16]; window [2,4] -> source [8,12]
  seedS47Audio([clip('A', 'mvo', 0, 6, { speed: 2, inPoint: 4 })],
    [media('mvo', 'vo.wav', 'audio', 60), media('mtts', 'tts.wav', 'audio', 2)]);
  const r = S.replaceSegmentWithAudio('A', 2, 4, 'mtts');
  assert.equal(S.getClip('A').duration, 2, 'head [0,2) keeps source [4,8)');
  const tail = S.getClip(r.fragmentIds[0]);
  assert.equal(tail.inPoint, 12, 'inPoint + (b - s) * speed');
  assert.equal(tail.duration, 2);
  assert.equal(tail.start, 4, 'a + placedSec');
  assert.deepEqual(violations(state.project), []);
});

test('S47: the outgoing transition rides the rightmost original-content piece', () => {
  seedS47Audio([clip('A', 'mvo', 0, 10), clip('N', 'mvo', 10, 5)], s47Media());
  // state.project.media tweak: a 3s replacement wav
  state.project.media.push(media('mtts3', 'tts3.wav', 'audio', 3));
  S.setTransition('A', { duration: 0.4 }); // re-spaces N to 9.6, fade on A
  const r = S.replaceSegmentWithAudio('A', 2, 5, 'mtts3');
  // head [0,2) + placed [2,5) + tail [5,10): the fade moves to the tail
  assert.equal(S.getClip('A').transition, null, 'the head no longer carries it');
  const tail = S.getClip(r.fragmentIds[0]);
  assert.ok(tail.transition, 'the fade rides the tail fragment');
  assert.deepEqual(violations(state.project), []);
});

test('S47: hard errors throw before any mutation (no half-applied timeline)', () => {
  seedS47Audio([clip('A', 'mvo', 0, 10)], s47Media());
  const before = JSON.stringify(state.project);
  const cases = [
    ['unknown clip', () => S.replaceSegmentWithAudio('ghost', 1, 2, 'mtts')],
    ['blank clipId', () => S.replaceSegmentWithAudio('', 1, 2, 'mtts')],
    ['locked track', () => {
      state.project.tracks[0].locked = true; // direct: setTrackProp would push history
      try { return S.replaceSegmentWithAudio('A', 1, 2, 'mtts'); }
      finally { state.project.tracks[0].locked = false; }
    }],
    ['unknown media', () => S.replaceSegmentWithAudio('A', 1, 2, 'ghost')],
    ['NaN bound', () => S.replaceSegmentWithAudio('A', NaN, 2, 'mtts')],
    ['inverted bounds', () => S.replaceSegmentWithAudio('A', 5, 4, 'mtts')]
  ];
  for (const [label, fn] of cases) {
    assert.throws(fn, undefined, label + ' must throw');
  }
  assert.equal(JSON.stringify(state.project), before, 'a rejected call never mutates');
  assert.equal(S.undo(), false, 'nor pushes history');
  // mute mode with media the voice track cannot host: throws in the pre-pass
  // (an audio track forces mute for video media; the Overdub track cannot
  // host a video clip either)
  S.newProject();
  state.project.tracks[0] = { id: 't0', kind: 'audio', name: 'VO', height: 48, muted: false, locked: false, visible: true, clips: [clip('A', 'mv', 0, 10)] };
  state.project.media = [media('mv', 'c.mp4', 'video', 30), media('mv2', 'c2.mp4', 'video', 30)];
  assert.throws(() => S.replaceSegmentWithAudio('A', 1, 2, 'mv2'), undefined,
    'a video replacement cannot live on the voice track');
  assert.equal(S.undo(), false);
});

test('S47 mute: a wav longer than the window reports the overhang', () => {
  S.newProject();
  state.project.tracks[0].clips = [clip('A', 'mv', 0, 10)];
  state.project.media = [media('mv', 'clip1.mp4', 'video', 30), media('m5', 'long.wav', 'audio', 5)];
  const r = S.replaceSegmentWithAudio('A', 3, 5, 'm5'); // 5s wav over a 2s window
  assert.equal(r.mode, 'mute');
  assert.equal(r.overhangSec, 3);
  assert.ok(r.warnings.some(w => /overhangs/.test(w)), JSON.stringify(r.warnings));
  // trim mode never overhangs (it ripples instead)
  seedS47Audio([clip('A', 'mvo', 0, 10)], [media('mvo', 'vo.wav', 'audio', 20), media('m5', 'long.wav', 'audio', 5)]);
  const r2 = S.replaceSegmentWithAudio('A', 3, 5, 'm5');
  assert.equal(r2.overhangSec, 0);
  assert.equal(r2.deltaSec, 3, 'the track ripples by the length difference');
});

test('S47: legacy byte-stability - the surgery never seeds a registry key', () => {
  S.newProject();
  delete state.project.audioChains; // the legacy-absent state
  delete state.project.coverPlans;
  state.project.tracks[0] = { id: 't0', kind: 'audio', name: 'VO', height: 48, muted: false, locked: false, visible: true, clips: [clip('A', 'mvo', 0, 10)] };
  state.project.media = s47Media();
  const before = JSON.stringify(state.project);
  S.replaceSegmentWithAudio('A', 2, 5, 'mtts');
  assert.equal('audioChains' in state.project, false, 'the surgery never seeds audioChains');
  assert.equal('coverPlans' in state.project, false, 'nor coverPlans');
  assert.equal(S.undo(), true);
  assert.equal(JSON.stringify(state.project), before, 'byte-identical restore');
});

test('S47: the result carries the documented shape', () => {
  seedS47Audio([clip('A', 'mvo', 0, 10), clip('N', 'mvo', 10, 5)], s47Media());
  const r = S.replaceSegmentWithAudio('A', 2, 5, 'mtts');
  assert.deepEqual(Object.keys(r).sort(), [
    'clipId', 'deltaSec', 'fragmentIds', 'mode', 'overhangSec', 'overdubCreated',
    'placedClipId', 'placedSec', 'placedStart', 'placedTrackId', 'removedSec',
    'trackId', 'warnings'
  ].sort());
  assert.equal(r.placedStart, 2);
  assert.equal(r.trackId, 't0');
  assert.equal(r.placedTrackId, 't0');
  assert.deepEqual(r.fragmentIds, [r.fragmentIds[0]], 'one fresh tail fragment');
});

// =====================================================================
// Sprint 48 (task-86 item 1): the cap stance - store.js stays cap-free.
// The 64-cap is a GUI + load-time stance (the Cover Studio verdict
// coverPlanSaveVerdict disables + explains at cap; validate.js trims
// overlong registries on load), so the write API keeps the S41 no-op
// policy untouched: it never rejects on count.
// =====================================================================

test('S48 coverPlans: the store never caps - 65 distinct plans all write (the GUI is the cap surface)', () => {
  S.newProject();
  const ids = Array.from({ length: 65 }, (_, i) => `plan-${String(i).padStart(2, '0')}`);
  for (const id of ids) assert.equal(S.saveCoverPlan(id, { headline: id }), true);
  assert.equal(S.listCoverPlanIds().length, 65, 'the store write path is cap-free by contract');
  // the overwrite escape at cap: replacing an existing id is ONE history step
  assert.equal(S.saveCoverPlan(ids[0], { headline: 'replaced' }), true);
  assert.equal(S.listCoverPlanIds().length, 65);
  assert.equal(S.undo(), true);
  assert.equal(state.project.coverPlans[ids[0]].headline, ids[0],
    'one undo step restores the pre-overwrite record');
});

// =====================================================================
// Sprint 51 (task-89) - item 4: undo depth on transcript-heavy sessions.
// MEASURED (S35 96 MB cap re-run post-phase-5):
//   - the S35 fixture (240 clips + 3000 cues, ~0.89 MB/snapshot) still
//     returns the full 60 steps - the COUNT cap binds, the S35 promise holds.
//   - the SAME logical project as it looks post-phase-5 (S42's
//     trEstimateAllTimings patched cue.words onto every cue - app.js
//     `p.cue.words = p.words` - plus S47 overdub audio clips) serializes
//     ~4.75 MB/snapshot, so the 96 MB BYTE cap bound at ~20 steps - eroding
//     the S35 "60 steps on 1h+" headline on exactly the transcript-heavy
//     sessions phase 5 created.
// RESOLVED (S51 follow-up, lead decision): HISTORY_MAX_BYTES raised 96 MB ->
//   288 MB (store.js). 60 x 4.75 MB = 285 MB <= 288 MB restores the full
//   60-step depth on the post-phase-5 reference fixture; worst-case renderer
//   memory stays well inside the heap and the 60-entry COUNT cap still binds
//   for small/typical projects (unchanged for them). The tests below now pin
//   the RESTORED promise + the cap-agnostic mechanism, so a future cap change
//   is again a visible, deliberate edit. Delta snapshots remain the
//   longer-term fix if heavy projects grow past 288 MB.
// =====================================================================

function s51WordTimedFixture() {
  S.newProject();
  const clips = Array.from({ length: 240 }, (_, i) => clip('big' + i, 'm1', i * 15, 15));
  state.project.tracks[0].clips = clips;
  state.project.media = [media('m1', 'long.mp4', 'video', 3600)];
  state.project.subtitles = Array.from({ length: 3000 }, (_, i) => ({
    id: 's' + i, start: i * 1.2, end: i * 1.2 + 1,
    text: 'cue number ' + i + ' with a reasonably long line of subtitle text to measure bytes'
  }));
  // S42 shape: word-level timings on every cue ({ word, start, end }, one
  // entry per text token - the trEstimateAllTimings patch shape)
  for (const cue of state.project.subtitles) {
    const tokens = cue.text.split(/\s+/);
    cue.words = tokens.map((w, k) => ({
      word: w,
      start: Math.round((cue.start + ((cue.end - cue.start) * k) / tokens.length) * 1000) / 1000,
      end: Math.round((cue.start + ((cue.end - cue.start) * (k + 1)) / tokens.length) * 1000) / 1000
    }));
  }
  // S47 shape: a realistic overdub session - TTS replacement clips on an
  // Overdub track (replaceSegmentWithAudio's placement model)
  state.project.tracks.push(track('ovd', 'audio',
    Array.from({ length: 12 }, (_, i) => clip('ovd' + i, 'tts' + i, i * 300 + 30, 24))));
  state.project.media.push(...Array.from({ length: 12 }, (_, i) => media('tts' + i, `ovd${i}.wav`, 'audio', 24)));
  return state.project;
}

test('S51: undo depth - the S35 fixture still holds 60 steps (count cap binds)', () => {
  // the exact S35 task-71 shape, WITHOUT the phase-5 word timings: the
  // promised 60-step depth must survive (this is the S35 contract).
  s51WordTimedFixture(); // build, then strip the word timings back to S35
  for (const cue of state.project.subtitles) delete cue.words;
  state.project.tracks = state.project.tracks.filter(t => t.id !== 'ovd');
  state.project.media = state.project.media.filter(m => m.id !== 'ovd' && !m.id.startsWith('tts'));
  const snapMb = JSON.stringify(state.project).length * 2 / 1024 / 1024;
  assert.ok(snapMb > 0.5 && snapMb < 1.5, `the S35 fixture must stay ~0.9 MB/snapshot (got ${snapMb.toFixed(2)})`);
  for (let i = 0; i < 200; i++) S.setClipProp('big0', 'volume', 0.4 + i / 10000);
  let n = 0;
  while (S.undo()) n++;
  assert.equal(n, 60, 'the 60-step count cap must bind on the S35-shaped project');
});

test('S51-follow: the raised 288 MB cap restores undo depth on word-timed projects', () => {
  // the same project with S42 cue.words + S47 overdubs: ~4.75 MB/snapshot.
  // With the S51-follow cap raise (96 MB -> 288 MB) the COUNT cap binds again
  // (60 x 4.75 = 285 <= 288), so the S35 "60 steps" promise is restored on the
  // post-phase-5 word-timed sessions. The mechanism stays cap-agnostic:
  // depth = min(60, floor(CAP / snapshot MB)).
  s51WordTimedFixture();
  const snapMb = JSON.stringify(state.project).length * 2 / 1024 / 1024;
  assert.ok(snapMb > 3, `the word-timed fixture must be multi-MB (got ${snapMb.toFixed(2)} MB/snapshot)`);
  for (let i = 0; i < 60; i++) S.setClipProp('big0', 'volume', 0.4 + i / 10000);
  let n = 0;
  while (S.undo()) n++;
  assert.equal(n, Math.min(60, Math.floor(288 / snapMb)),
    `depth must equal min(60, floor(288/${snapMb.toFixed(2)}))`);
  assert.equal(n, 60, 'the raised cap must restore the full 60-step promise on word-timed projects');
  // If a future phase inflates snapshots past ~4.8 MB, the byte cap binds
  // again and the assert above fails - a visible, deliberate signal to revisit
  // the cap (or move to delta snapshots) rather than a silent depth erosion.
});

// =====================================================================
// Sprint 87B (task-150) - the memory-hygiene surface's ADDITIVE store API:
// getHistoryStats (the real stack state the S87-B GUI reports as MEASURED)
// + trimHistoryTo (the confirmed user-action trim; depth 0 = clear).
// ADDITIVE DISCIPLINE: every pre-existing export and behavior is untouched;
// the S51 cap pins above and the behavioral mirror pin in
// tests/memoryguard.test.mjs (200 pushes -> exactly 60 undo steps) ride the
// same trimHistory path and stay green. Every test is two-arg (the four-arg
// VACUOUS trap).
// =====================================================================

test('S87B store API: getHistoryStats reports the real stack state', () => {
  seed([clip('A', 'm1', 0, 5)]);
  assert.deepEqual(S.getHistoryStats(), { count: 0, bytes: 0 });
  // each push snapshots the project BEFORE the edit - capture the unit each time
  const b1 = JSON.stringify(state.project).length * 2; // the store's own snapshot unit
  S.setClipProp('A', 'volume', 0.4);
  assert.deepEqual(S.getHistoryStats(), { count: 1, bytes: b1 });
  const b2 = JSON.stringify(state.project).length * 2;
  S.setClipProp('A', 'opacity', 0.5);
  assert.deepEqual(S.getHistoryStats(), { count: 2, bytes: b1 + b2 });
  // undo decrements the reported bytes by the popped entry (the stack stays coherent)
  assert.equal(S.undo(), true);
  assert.deepEqual(S.getHistoryStats(), { count: 1, bytes: b1 });
});

test('S87B store API: trimHistoryTo keeps the NEWEST depth entries and the undo stack stays sane', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const entryBytes = [];
  for (let i = 1; i <= 20; i++) {
    entryBytes.push(JSON.stringify(state.project).length * 2);
    S.setClipProp('A', 'volume', i / 100); // 20 distinct edits -> 20 snapshots
  }
  assert.equal(S.getHistoryStats().count, 20);
  assert.equal(S.trimHistoryTo(5), true);
  assert.equal(S.getHistoryStats().count, 5);
  // the kept bytes are the NEWEST five entries (the oldest fifteen left first -
  // trimHistory's own shift discipline)
  assert.equal(S.getHistoryStats().bytes, entryBytes.slice(15).reduce((s, b) => s + b, 0));
  // exactly five undo steps remain, and they restore the newest edits: after
  // the last undo the volume is the 15th edit's value (edits 16..20 were
  // popped back one by one)
  let n = 0;
  while (S.undo()) n++;
  assert.equal(n, 5);
  assert.ok(Math.abs(S.getClip('A').volume - 0.15) < 1e-9, 'the kept steps are the newest five');
});

test('S87B store API: trimHistoryTo(0) clears the stack; junk depths and no-ops are inert', () => {
  seed([clip('A', 'm1', 0, 5)]);
  S.setClipProp('A', 'volume', 0.4);
  S.setClipProp('A', 'opacity', 0.5);
  S.setClipProp('A', 'speed', 1.1);
  assert.equal(S.trimHistoryTo(1), true);
  assert.equal(S.getHistoryStats().count, 1);
  assert.equal(S.trimHistoryTo(0), true); // depth 0 = the clear shape
  assert.deepEqual(S.getHistoryStats(), { count: 0, bytes: 0 });
  assert.equal(S.undo(), false); // an empty stack undoes nothing
  assert.equal(S.trimHistoryTo(0), false); // already empty: no-op
  // junk depths are inert no matter what (the house "nothing to do" policy)
  for (const bad of [-1, 1.5, NaN, Infinity, 'x', null, undefined, {}, []]) {
    assert.equal(S.trimHistoryTo(bad), false, `trimHistoryTo(${String(bad)}) must refuse`);
  }
  assert.equal(S.getHistoryStats().count, 0);
  // a depth >= the current count trims nothing (the GUI toasts instead)
  S.setClipProp('A', 'volume', 0.6);
  S.setClipProp('A', 'volume', 0.7);
  assert.equal(S.trimHistoryTo(5), false);
  assert.equal(S.getHistoryStats().count, 2);
});

test('S87B store API: the trim never touches the project, the redo stack, or the emit chain', () => {
  seed([clip('A', 'm1', 0, 5)]);
  S.setClipProp('A', 'volume', 0.4);
  S.setClipProp('A', 'opacity', 0.5);
  S.setClipProp('A', 'speed', 1.1);
  S.undo(); // future now holds one entry; history holds two
  const before = JSON.stringify(state.project);
  let changes = 0;
  S.on('change', () => { changes++; }); // a fresh subscriber for this test only
  assert.equal(S.trimHistoryTo(1), true);
  assert.equal(changes, 0, 'the trim emits nothing (freeing snapshot memory is not an edit)');
  assert.equal(JSON.stringify(state.project), before, 'the project is untouched');
  assert.equal(S.getHistoryStats().count, 1);
  // the redo stack is untouched: the redo still lands the undone edit
  assert.equal(S.redo(), true);
  assert.equal(S.getClip('A').speed, 1.1);
});

test('S87B store API: the count-cap discipline is untouched by the additive API (200 pushes -> 60 undos)', () => {
  // the behavioral mirror pin tests/memoryguard.test.mjs carries, re-pinned
  // here on a tiny project so a future edit to the trim discipline cannot
  // slip through silently: the stack still caps at exactly 60 entries and
  // the reported bytes stay the sum of the kept snapshots.
  seed([clip('A', 'm1', 0, 5)]);
  const kept = [];
  for (let i = 0; i < 200; i++) {
    kept.push(JSON.stringify(state.project).length * 2);
    S.setClipProp('A', 'volume', 0.4 + i / 10000);
  }
  assert.equal(S.getHistoryStats().count, 60, 'the count cap must bind at 60');
  assert.equal(S.getHistoryStats().bytes, kept.slice(-60).reduce((s, b) => s + b, 0));
  let n = 0;
  while (S.undo()) n++;
  assert.equal(n, 60);
});

// =====================================================================
// Sprint 110-F (task-177): comment-STATUS persistence wiring - the store
// write path. addComment takes an optional status and importReviewComments
// carries it from imported review docs (the S110-A silent-strip regression
// guard: an imported 'approved' comment must land WITH status). The rule is
// the engine's ONE normalizeStatus (feedback.js): a valid non-default status
// keeps, the 'open' default and junk ride NO key, status sits LAST in the
// stored shape {id, time, author, label, text, annotations?, status?}.
// APPEND-ONLY: every pre-existing pin rides untouched (they carry no
// status). Two-arg tests only (the four-arg VACUOUS trap).
// =====================================================================

test('S110-F: addComment rides an optional status (key LAST, default/junk ride no key)', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const plain = S.addComment({ time: 1, author: 'A', text: 'plain' });
  const resolved = S.addComment({ time: 2, author: 'B', text: 'done', status: 'resolved' });
  const approved = S.addComment({ time: 3, author: 'C', text: 'shipped', status: 'approved' });
  const explicitOpen = S.addComment({ time: 4, author: 'D', text: 'default', status: 'open' });
  const junk = S.addComment({ time: 5, author: 'E', text: 'bogus', status: 'bogus' });
  const padded = S.addComment({ time: 6, author: 'F', text: 'trimmed', status: ' resolved ' });
  assert.ok(!('status' in plain), 'no status -> no key (the v1 shape)');
  assert.deepEqual(Object.keys(plain), ['id', 'time', 'author', 'label', 'text']);
  assert.equal(resolved.status, 'resolved');
  assert.deepEqual(Object.keys(resolved), ['id', 'time', 'author', 'label', 'text', 'status'],
    'status sits LAST in the stored shape');
  assert.equal(approved.status, 'approved');
  assert.ok(!('status' in explicitOpen), "the default 'open' rides no key");
  assert.ok(!('status' in junk), 'junk status rides no key (the default)');
  assert.equal(padded.status, 'resolved', 'a padded valid status keeps (the engine trims)');
  // the serialized store keeps the same lean shape: exactly the three
  // non-default statuses (resolved, approved, padded resolved) ride a key
  const ser = JSON.stringify(S.state.project.comments);
  assert.equal((ser.match(/"status"/g) || []).length, 3,
    'only the non-default statuses serialize a key');
});

test('S110-F: importReviewComments carries status through (the silent-strip guard)', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const res = S.importReviewComments({ comments: [
    { id: 'r1', time: 1, author: 'A', text: 'approved one', status: 'approved' },
    { id: 'r2', time: 2, author: 'B', text: 'resolved two', status: 'resolved' },
    { id: 'r3', time: 3, author: 'C', text: 'explicit open', status: 'open' },
    { id: 'r4', time: 4, author: 'D', text: 'junk status', status: 'bogus' }
  ], annotations: [
    { pinId: 'r2', time: 9, ops: [{ kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] }
  ] });
  assert.equal(res.imported, 4, 'every comment lands - status never changes the import counts');
  const byId = Object.fromEntries(S.state.project.comments.map(c => [c.id, c]));
  assert.equal(byId.r1.status, 'approved', 'an imported approved comment lands WITH status');
  assert.equal(byId.r2.status, 'resolved');
  assert.ok(!('status' in byId.r3), "the default 'open' rides no key");
  assert.ok(!('status' in byId.r4), 'junk status repairs to the default (no key)');
  assert.deepEqual(Object.keys(byId.r1), ['id', 'time', 'author', 'label', 'text', 'status']);
  // annotations + status: status sits LAST, after annotations
  assert.deepEqual(Object.keys(byId.r2), ['id', 'time', 'author', 'label', 'text', 'annotations', 'status']);
  // the store round-trips: deserialize(serialize()) keeps status + key order
  S.deserialize(S.serialize());
  const reloaded = Object.fromEntries(S.state.project.comments.map(c => [c.id, c]));
  assert.equal(reloaded.r1.status, 'approved');
  assert.equal(reloaded.r2.status, 'resolved');
  assert.deepEqual(Object.keys(reloaded.r1), ['id', 'time', 'author', 'label', 'text', 'status']);
});

test('S110-F: status-bearing comment ops still take ONE history step', () => {
  seed([clip('A', 'm1', 0, 5)]);
  S.addComment({ time: 1, author: 'A', text: 'done', status: 'resolved' });
  assert.equal(S.state.project.comments.length, 1);
  assert.equal(S.undo(), true, 'ONE step removes the add');
  assert.equal(S.state.project.comments.length, 0);
  assert.equal(S.redo(), true);
  assert.equal(S.state.project.comments[0].status, 'resolved', 'the undo step restores the status');
  // a status-bearing import batch is ONE step too
  S.importReviewComments({ comments: [
    { time: 5, author: 'B', text: 'batch one', status: 'approved' },
    { time: 6, author: 'C', text: 'batch two', status: 'resolved' }
  ] });
  assert.equal(S.state.project.comments.length, 3);
  assert.equal(S.undo(), true, 'ONE step removes the whole batch');
  assert.equal(S.state.project.comments.length, 1);
});

// =====================================================================
// Sprint 112B (task-172): the per-pin status WRITE path -
// store.setCommentStatus (the GUI half of the engine's pure setPinStatus).
// ONE history step per successful write, the S110-F shape (status LAST, the
// 'open' default rides NO key - an open-write DELETES the key), junk id /
// junk status / unchanged-write no-ops (the removeComment pattern - the
// store never warns on the write path; the GUI owns the vocabulary).
// APPEND-ONLY: every pre-existing pin rides untouched. Two-arg tests only
// (the four-arg VACUOUS trap).
// =====================================================================

test('S112-B: setCommentStatus writes key-LAST + the default rides no key', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const c = S.addComment({ time: 1, author: 'A', text: 'status me' });
  assert.ok(!('status' in c), 'the fresh comment rides the v1 shape');
  // resolved: the key rides LAST (after every existing key)
  assert.equal(S.setCommentStatus(c.id, 'resolved'), true);
  assert.equal(c.status, 'resolved');
  assert.deepEqual(Object.keys(c), ['id', 'time', 'author', 'label', 'text', 'status']);
  // approved over resolved: the key keeps its LAST position
  assert.equal(S.setCommentStatus(c.id, 'approved'), true);
  assert.equal(c.status, 'approved');
  assert.deepEqual(Object.keys(c), ['id', 'time', 'author', 'label', 'text', 'status']);
  // back to open: the key is DELETED (the default rides no key - the engine's
  // setPinStatus shape), so the comment returns to the byte-identical v1 shape
  assert.equal(S.setCommentStatus(c.id, 'open'), true);
  assert.ok(!('status' in c), "the 'open' default rides NO key");
  assert.deepEqual(Object.keys(c), ['id', 'time', 'author', 'label', 'text']);
  // annotations + status: status sits LAST, after annotations
  const c2 = S.addComment({ time: 2, author: 'B', text: 'with ops', annotations: [{ kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] });
  assert.equal(S.setCommentStatus(c2.id, 'resolved'), true);
  assert.deepEqual(Object.keys(c2), ['id', 'time', 'author', 'label', 'text', 'annotations', 'status']);
  // the serialized store keeps the same lean shape
  const ser = JSON.stringify(S.state.project.comments);
  assert.equal((ser.match(/"status"/g) || []).length, 1, 'only the non-default status serializes a key');
});

test('S112-B: setCommentStatus junk id / junk status / unchanged write are no-ops', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const c = S.addComment({ time: 1, author: 'A', text: 'no-op probe' });
  const stepsBefore = S.getHistoryStats().count;
  // unknown id -> false, nothing touched (the removeComment pattern)
  assert.equal(S.setCommentStatus('nope', 'resolved'), false);
  // junk status -> false (the GUI owns the vocabulary; the store refuses)
  assert.equal(S.setCommentStatus(c.id, 'bogus'), false);
  assert.equal(S.setCommentStatus(c.id, ''), false);
  assert.equal(S.setCommentStatus(c.id, null), false);
  assert.equal(S.setCommentStatus(c.id, 42), false);
  // the unchanged write -> false (no junk undo step for no visible change)
  assert.equal(S.setCommentStatus(c.id, 'open'), false, 'open over the default is unchanged');
  assert.equal(S.setCommentStatus(c.id, 'resolved'), true);
  assert.equal(S.setCommentStatus(c.id, 'resolved'), false, 'resolved over resolved is unchanged');
  // a padded valid status keeps (the engine trims - the addComment rule)
  assert.equal(S.setCommentStatus(c.id, ' approved '), true);
  assert.equal(c.status, 'approved');
  assert.equal(S.getHistoryStats().count, stepsBefore + 2, 'exactly TWO history steps landed (the two real writes)');
  // the read path never seeds: a legacy project with no comments array stays
  // byte-stable when the id simply is not there
  S.newProject();
  const hadComments = Array.isArray(S.state.project.comments);
  assert.equal(S.setCommentStatus('ghost', 'resolved'), false);
  assert.equal(Array.isArray(S.state.project.comments), hadComments, 'the read path never seeds');
});

test('S112-B: setCommentStatus is ONE history step (undo restores, redo re-applies)', () => {
  seed([clip('A', 'm1', 0, 5)]);
  const c = S.addComment({ time: 1, author: 'A', text: 'undo me', status: 'resolved' });
  assert.equal(S.undo(), true, 'ONE step removes the add');
  assert.equal(S.state.project.comments.length, 0);
  S.redo();
  assert.equal(S.state.project.comments[0].status, 'resolved');
  // the status WRITE itself is ONE step: undo restores the previous status,
  // redo re-applies it; the open-write deletes the key and undo restores it
  assert.equal(S.setCommentStatus(c.id, 'approved'), true);
  assert.equal(S.state.project.comments[0].status, 'approved');
  assert.equal(S.undo(), true);
  assert.equal(S.state.project.comments[0].status, 'resolved', 'the undo step restores the previous status');
  assert.equal(S.redo(), true);
  assert.equal(S.state.project.comments[0].status, 'approved');
  assert.equal(S.setCommentStatus(c.id, 'open'), true);
  assert.ok(!('status' in S.state.project.comments[0]), 'the open-write deletes the key');
  assert.equal(S.undo(), true);
  assert.equal(S.state.project.comments[0].status, 'approved', 'undo restores the deleted key');
});

test('split carries the original outgoing transition onto the right half', () => {
  seed([
    clip('A', 'm1', 0, 8, { transition: { type: 'wipeleft', duration: 1 } }),
    clip('B', 'm2', 7.5, 2)
  ]);
  const originalTransition = S.getClip('A').transition;
  const b = S.splitClipAt(S.getClip('A'), 3);
  const a = S.getClip('A');
  assert.ok(a && b);
  assert.equal(a.transition, null, 'the new a->b cut is hard');
  assert.equal(b.transition && b.transition.type, 'wipeleft', 'the clip end keeps the user transition type');
  assert.ok(Math.abs(b.transition.duration - 0.5) < 1e-9, 'duration clamps to the surviving overlap');
  assert.notEqual(b.transition, originalTransition, 'the transition is a detached copy');
});

test('locked tracks refuse split and clear (the L-08/M-09 lock policy)', () => {
  seed([clip('A', 'm1', 0, 8)]);
  const track = S.state.project.tracks[0];
  track.locked = true;
  assert.equal(S.splitClipAt(S.getClip('A'), 3), null, 'splitClipAt honours the lock');
  assert.equal(S.clearTrack(track.id), false, 'clearTrack honours the lock');
  S.selectClip('A');
  S.setPlayhead(3);
  assert.equal(S.splitAtPlayhead().length, 0, 'splitAtPlayhead honours the lock');
  assert.equal(track.clips.length, 1, 'locked footage is untouched');
});

test('applyAutoCutPlan skips locked tracks and reports nothing applied', () => {
  seed([clip('A', 'm1', 0, 6, { inPoint: 0 }), clip('B', 'm2', 6, 4, { inPoint: 0 })]);
  const track = S.state.project.tracks[0];
  track.locked = true;
  const applied = S.applyAutoCutPlan({
    ops: [{ clipId: 'A', inPoint: 2, duration: 4 }],
    shifts: [{ clipId: 'B', start: 4 }]
  });
  assert.equal(applied, 0, 'nothing applies to a locked track');
  assert.equal(track.clips.length, 2);
  assert.equal(S.getClip('A').inPoint, 0, 'locked clip is untouched');
});
