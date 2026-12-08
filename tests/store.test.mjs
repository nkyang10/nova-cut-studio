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
