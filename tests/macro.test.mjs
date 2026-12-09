// tests/macro.test.mjs - Sprint 54A (task-91): hermetic tests for the Macro
// Recorder engine (renderer/js/macro.js). UNREGISTERED - the lead registers
// this file after the wave; run directly: node --test tests/macro.test.mjs.
//
// Coverage (roadmap acceptance): record->replay round-trip reproduces the
// same store state; batch-apply adjusts the documented params; malformed/junk
// op-lists are refused and NEVER half-apply; determinism; purity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip } from './helpers.mjs';

const S = await core('store');
const M = await core('macro');

// ------------------------------- fixtures ----------------------------------
// uid() is random (Date.now + Math.random), so two runs of the same op
// sequence produce structurally identical projects that differ ONLY in the
// generated uid strings. canon() maps every uid-like string (>= 8 base36
// chars) to an occurrence-ordinal token; fixture ids (c1/m1/T1...) and known
// short strings ('fade', 'cover', 'VO') pass through. Both runs traverse in
// the same structural order, so the ordinals line up.
const canon = (project) => {
  const ords = new Map();
  let n = 0;
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) out[k] = walk(val);
      return out;
    }
    if (typeof v === 'string' && /^[0-9a-z]{8,}$/.test(v)) {
      if (!ords.has(v)) ords.set(v, `#uid${n++}`);
      return ords.get(v);
    }
    return v;
  };
  return walk(JSON.parse(JSON.stringify(project)));
};

// Fresh project: 30s video media + 8s audio media, video track holding
// c1 [0..5] + c2 [6..11] (no overlaps, unique starts).
const seed = () => {
  S.newProject();
  const p = S.state.project;
  p.media = [media('m1', 'a.mp4', 'video', 30), media('maud', 'vo.wav', 'audio', 8)];
  p.tracks[0].clips = [clip('c1', 'm1', 0, 5), clip('c2', 'm1', 6, 5)];
  return { T1: p.tracks[0].id, T2: p.tracks[1].id };
};

// ------------------------- the flagship round-trip --------------------------
test('record -> literal replay reproduces the same project state (round-trip)', () => {
  const first = seed();
  M.startRecording('roundtrip', { anchorClipId: 'c1' });
  // 11 mutating ops spanning creating/splitting/duplicating/moving/deleting
  // + the S47 surgery. Every call must mutate (the recorder only captures
  // ops that changed the project).
  const c3 = M.addClipToTrack(first.T1, 'm1', 12);          // [12..42]
  assert.ok(c3);
  assert.equal(M.setClipDuration(c3.id, 6), true);          // [12..18]
  assert.equal(M.setClipProp(c3.id, 'volume', 0.5), true);
  assert.equal(M.setClipProp(c3.id, 'speed', 2), true);     // dur stays 6
  const c4 = M.splitClip(c3.id, 15);                        // c3 [12..15], c4 [15..18]
  assert.ok(c4);
  assert.equal(M.setClipProp(c4.id, 'fadeIn', 0.3), true);
  const c5 = M.duplicateClip(c4.id);                        // [18..21]
  assert.ok(c5);
  assert.equal(M.moveClip(c5.id, 22), true);                // [22..25]
  assert.equal(M.setClipFit(c4.id, 'cover'), true);
  assert.equal(M.deleteClip('c2'), true);
  const rep = M.replaceSegmentWithAudio('c1', 1, 3, 'maud', { overdubTrackName: 'VO' });
  assert.ok(rep);
  assert.equal(rep.mode, 'mute'); // video track cannot host the audio media
  const macro = M.stopRecording();
  assert.equal(macro.name, 'roundtrip');
  assert.equal(macro.version, 1);
  assert.equal(macro.ops.length, 11); // no dead ops: every call mutated
  const before = canon(S.state.project);

  // Identical fresh fixture (new uids, same fixed ids/geometry): the video
  // track lives under a new uid, so it crosses through opts.idMap; the
  // created-clip ids bind through the replay's in-list bind table.
  const second = seed();
  const result = M.replay(macro, { idMap: { [first.T1]: second.T1 } });
  assert.equal(result.applied, 11);
  assert.deepEqual(canon(S.state.project), before);
});

// ------------------------------- batch-apply --------------------------------
// Anchor a [0..10]; targets b [20..30] + c [40..50] on the same 30s media.
const seedABC = () => {
  const ids = seed();
  S.state.project.tracks[0].clips = [
    clip('a', 'm1', 0, 10), clip('b', 'm1', 20, 10), clip('c', 'm1', 40, 10)
  ];
  return ids;
};

test('batch-apply retargets the anchor and shifts absolute time params per target', () => {
  seedABC();
  M.startRecording('pattern', { anchorClipId: 'a' });
  assert.equal(M.setClipProp('a', 'volume', 0.5), true);   // value param: as-is
  const h = M.splitClip('a', 4);                           // time param: shifted
  assert.ok(h);
  assert.equal(M.setClipProp(h.id, 'speed', 2), true);     // bound created clip
  assert.equal(M.setClipProp(h.id, 'fadeIn', 0.3), true);
  const macro = M.stopRecording();
  assert.ok(macro.anchor);
  assert.equal(macro.anchor.clipId, 'a');
  assert.equal(macro.anchor.startAtRecord, 0);

  seedABC(); // fresh identical fixture (recording mutated the first one live)
  const rep = M.replay(macro, { mode: 'batch', targets: ['b', 'c'] });
  assert.equal(rep.applied, 8); // 4 per-target ops x 2 targets
  const clips = S.state.project.tracks[0].clips;
  const byId = (id) => clips.find((c) => c.id === id);
  const byStart = (start) => clips.find((c) => Math.abs(c.start - start) < 1e-9);
  // The anchor itself is NOT edited by a batch run - only the targets.
  assert.equal(byId('a').volume, 1);
  assert.equal(byId('a').duration, 10);
  // Target b: delta = 20 - 0 -> split at 4+20 = 24; values unchanged.
  assert.equal(byId('b').volume, 0.5);
  assert.equal(byId('b').duration, 4); // [20..24]
  const hb = byStart(24);
  assert.ok(hb);
  assert.equal(hb.speed, 2);
  assert.equal(hb.fadeIn, 0.3);
  assert.equal(hb.duration, 6);
  // Target c: delta = 40 - 0 -> split at 44.
  assert.equal(byId('c').volume, 0.5);
  assert.equal(byId('c').duration, 4); // [40..44]
  const hc = byStart(44);
  assert.ok(hc);
  assert.equal(hc.speed, 2);
  assert.equal(hc.fadeIn, 0.3);
  assert.equal(hc.duration, 6);
});

test('batch runs non-clip ops once and third-party clip edits once (documented boundary)', () => {
  seed();
  M.startRecording('mixed', { anchorClipId: 'c1' });
  assert.ok(M.addTrack('audio'));                        // once-op (no clip ref)
  assert.equal(M.setClipProp('c1', 'volume', 0.5), true); // per-target (anchor)
  assert.equal(M.setClipProp('c2', 'opacity', 0.8), true); // once-op (third-party clip)
  const macro = M.stopRecording();

  seed(); // fresh identical fixture
  const rep = M.replay(macro, { mode: 'batch', targets: ['c2'] });
  assert.equal(rep.applied, 3); // 2 once-ops + 1 per-target op x 1 target
  assert.equal(S.state.project.tracks.length, 3); // the addTrack once-op ran once
  const c2 = S.getClip('c2');
  assert.equal(c2.volume, 0.5);  // anchor op retargeted onto c2
  assert.equal(c2.opacity, 0.8); // third-party op ran once, unadjusted
  assert.equal(S.getClip('c1').volume, 1); // the anchor clip itself untouched
});

test('batch mode refuses: missing anchor / unknown target / empty targets / targets in literal mode', () => {
  seed();
  const plain = M.defineMacro('plain', [
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.5 } }
  ]);
  assert.throws(() => M.replay(plain, { mode: 'batch', targets: ['c1'] }), /anchor/);
  assert.throws(() => M.replay(plain, { mode: 'batch' }), /non-empty array/);

  M.startRecording('anchored', { anchorClipId: 'c1' });
  assert.equal(M.setClipProp('c1', 'volume', 0.5), true);
  const macro = M.stopRecording();
  // Snapshot AFTER recording (recorded ops execute live by design).
  const afterRecord = JSON.stringify(S.state.project);
  assert.throws(() => M.replay(macro, { mode: 'batch', targets: ['ghost'] }), /target clip not found/);
  assert.throws(() => M.replay(macro, { targets: ['c1'] }), /only valid in batch/);
  assert.equal(JSON.stringify(S.state.project), afterRecord); // refusals mutate nothing
});

// ------------------------------ junk refusal --------------------------------
test('junk op-lists are refused wholesale - nothing half-applies', () => {
  seed();
  const before = JSON.stringify(S.state.project);
  // Non-array / unknown op / missing param / unknown param / bad type / NaN.
  assert.throws(() => M.replay('nope'), /expected a macro object/);
  assert.throws(() => M.replay([{ op: 'flyToTheMoon', params: {} }]), /unknown op/);
  assert.throws(() => M.replay([{ op: 'setClipProp', params: { clipId: 'c1' } }]), /missing required param/);
  assert.throws(() => M.replay([{ op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.5, extra: 1 } }]), /unknown param/);
  assert.throws(() => M.replay([{ op: 'setClipProp', params: { clipId: 42, key: 'volume', value: 0.5 } }]), /clipId must be/);
  assert.throws(() => M.replay([{ op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: NaN } }]), /finite number/);
  // The store's generic clip[key]=value fallback must NOT leak into macros.
  assert.throws(() => M.replay([{ op: 'setClipProp', params: { clipId: 'c1', key: 'bogus', value: 1 } }]), /not recordable/);
  // Bad enums.
  assert.throws(() => M.replay([{ op: 'setTransition', params: { clipId: 'c1', patch: { type: 'bogus' } } }]), /not a known transition/);
  assert.throws(() => M.replay([{ op: 'setClipFit', params: { clipId: 'c1', fit: 'bogus' } }]), /not a known fit/);
  assert.throws(() => M.replay([{ op: 'addTrack', params: { kind: 'subtitle' } }]), /kind must be/);
  // Unresolvable reference (no creator earlier in the list).
  assert.throws(() => M.replay([{ op: 'deleteClip', params: { clipId: 'ghost' } }]), /resolves to no clip/);
  // Mixed list: the FIRST op is valid, the second is junk -> the pre-pass
  // refuses the whole list; the valid op must NOT have run.
  assert.throws(() => M.replay([
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.9 } },
    { op: 'splitClip', params: { clipId: 'c1', t: 'noon' } }
  ]), /t must be a finite number/);
  assert.equal(JSON.stringify(S.state.project), before);
  assert.equal(S.getClip('c1').volume, 1);
});

test('validateOpList + op-object strictness are exported for the GUI', () => {
  assert.equal(M.OP_NAMES.length, 15);
  M.validateOpList([{ op: 'deleteClip', params: { clipId: 'c1' } }]); // valid: no throw
  assert.throws(() => M.validateOpList('nope'), /must be an array/);
  assert.throws(() => M.validateOpList([{ op: 'deleteClip', params: { clipId: 'c1' }, extra: 1 }]), /unknown key/);
  assert.throws(() => M.validateOpList([{ op: 'deleteClip', params: { clipId: 'c1' }, created: 'nope' }]), /created must be an array/);
});

// --------------------------- atomicity / rollback ---------------------------
test('mid-replay divergence rolls back exactly (state + selection + history)', () => {
  seed();
  S.selectClip('c1');
  const before = JSON.stringify(S.state.project);
  // op1 deletes c1; op2 then targets c1, which the macro itself removed ->
  // the mutator no-ops -> the whole replay must abort and restore.
  assert.throws(() => M.replay([
    { op: 'deleteClip', params: { clipId: 'c1' } },
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.9 } }
  ]), /aborted/);
  assert.equal(JSON.stringify(S.state.project), before);
  assert.deepEqual([...S.state.selection], ['c1']); // selection restored too
  assert.equal(S.undo(), false); // the aborted op's history step was rolled back
});

test('a locked-track delete fails the replay and rolls back the earlier op', () => {
  const { T1 } = seed();
  S.setTrackProp(T1, 'locked', true);
  const before = JSON.stringify(S.state.project);
  assert.throws(() => M.replay([
    { op: 'setClipProp', params: { clipId: 'c2', key: 'volume', value: 0.4 } },
    { op: 'deleteClip', params: { clipId: 'c2' } }
  ]), /aborted/);
  assert.equal(JSON.stringify(S.state.project), before);
  assert.equal(S.getClip('c2').volume, 1); // the successful op was undone
  S.setTrackProp(T1, 'locked', false);
});

test('a throwing store op (S47 hard error) aborts + rolls back', () => {
  seed();
  S.state.project.media.push(media('mzero', 'zero.mp4', 'video', 0));
  const before = JSON.stringify(S.state.project);
  // The shape pre-pass passes (mzero exists); the STORE's own S47 pre-pass
  // throws on the zero-duration media -> replay aborts + restores.
  assert.throws(() => M.replay([
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.4 } },
    { op: 'replaceSegmentWithAudio', params: { clipId: 'c1', segStart: 0, segEnd: 2, mediaId: 'mzero' } }
  ]), /aborted/);
  assert.equal(JSON.stringify(S.state.project), before);
});

test('a well-formed but state-impossible op aborts + rolls back (split outside the clip)', () => {
  seed();
  const before = JSON.stringify(S.state.project);
  assert.throws(() => M.replay([
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.4 } },
    { op: 'splitClip', params: { clipId: 'c1', t: 100 } }
  ]), /aborted/);
  assert.equal(JSON.stringify(S.state.project), before);
});

// ---------------------------- determinism + purity --------------------------
test('replay is deterministic: same macro + same fixture -> same state', () => {
  const macro = M.defineMacro('det', [
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.4 } },
    { op: 'setClipProp', params: { clipId: 'c1', key: 'opacity', value: 0.7 } },
    { op: 'duplicateClip', params: { clipId: 'c1' } }
  ]);
  seed();
  M.replay(macro);
  const run1 = canon(S.state.project);
  seed();
  M.replay(macro);
  const run2 = canon(S.state.project);
  assert.deepEqual(run2, run1);
});

test('replay never writes to the caller op list; recorded params are deep-cloned', () => {
  seed();
  const ops = [
    { op: 'setClipProp', params: { clipId: 'c1', key: 'title', value: { text: 'hi' } } },
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.4 } }
  ];
  const frozen = JSON.stringify(ops);
  M.replay(ops);
  assert.equal(JSON.stringify(ops), frozen); // the input list is untouched

  // Record-time clone: mutating the caller's params object afterwards cannot
  // corrupt the macro.
  seed();
  M.startRecording('clone');
  const patch = { text: 'before' };
  assert.equal(M.setClipProp('c1', 'title', patch), true);
  patch.text = 'MUTATED';
  const macro = M.stopRecording();
  assert.equal(macro.ops[0].params.value.text, 'before');
});

test('session guards: replay while recording / double start / stop without start', () => {
  seed();
  M.startRecording('g');
  assert.throws(() => M.replay([{ op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.5 } }]), /recording session is active/);
  assert.throws(() => M.startRecording('g2'), /already active/);
  assert.equal(M.resetRecording(), true);
  assert.equal(M.isRecording(), false);
  assert.throws(() => M.stopRecording(), /no recording session/);
  assert.equal(M.resetRecording(), false);
});

// ------------------------------- wrappers -----------------------------------
test('wrappers pass through outside a session and refuse junk before mutating', () => {
  seed();
  assert.equal(M.isRecording(), false);
  assert.equal(M.setClipProp('c1', 'volume', 0.4), true); // store return values
  assert.equal(S.getClip('c1').volume, 0.4);
  assert.throws(() => M.setClipProp('c1', 'speed', 0), /> 0/); // strict surface
  assert.equal(S.getClip('c1').speed, 1); // junk refused, nothing mutated
  assert.equal(M.splitClip('ghost', 1), null); // store-shaped null, no mutation
  assert.equal(S.allClips().length, 2);
});

test('deleteClip removes exactly the target clip and clears selection', () => {
  seed();
  S.selectClip('c1');
  assert.equal(M.deleteClip('c2'), true);
  assert.equal(S.getClip('c2'), null);
  assert.ok(S.getClip('c1'));
  assert.equal(S.state.selection.size, 0); // the delete clears selection, as manual
});

test('setTransition mutate-but-false edge is detected and recorded', () => {
  seed();
  // Single clip carrying an outgoing transition: the store's last-clip branch
  // clears it, pushes history, and returns false.
  S.state.project.tracks[0].clips = [clip('c1', 'm1', 0, 5, { transition: { type: 'fade', duration: 1 } })];
  M.startRecording('st');
  const raw = M.setTransition('c1', { type: 'fade' });
  assert.equal(raw, false); // the store's raw return value passes through
  assert.equal(S.getClip('c1').transition, null);
  const macro = M.stopRecording();
  assert.equal(macro.ops.length, 1); // captured despite the false return

  seed();
  S.state.project.tracks[0].clips = [clip('c1', 'm1', 0, 5, { transition: { type: 'fade', duration: 1 } })];
  const rep = M.replay(macro);
  assert.equal(rep.applied, 1);
  assert.equal(S.getClip('c1').transition, null);
});

// --------------------------- macro construction -----------------------------
test('recordOp captures hand-built ops without executing them', () => {
  seed();
  assert.throws(() => M.recordOp('setClipProp', { clipId: 'c1', key: 'volume', value: 0.6 }), /no recording session/);
  M.startRecording('hand');
  M.recordOp('setClipProp', { clipId: 'c1', key: 'volume', value: 0.6 });
  assert.throws(() => M.recordOp('setClipProp', { clipId: 'c1', key: 'bogus', value: 1 }), /not recordable/);
  assert.throws(() => M.recordOp('nope', {}), /unknown op/);
  assert.equal(M.recordingOps().length, 1); // junk recordOp left the session clean
  const macro = M.stopRecording();
  assert.equal(macro.ops.length, 1);
  assert.equal(macro.ops[0].params.value, 0.6);
  assert.equal(S.getClip('c1').volume, 1); // hand-recorded ops do NOT execute
  M.replay(macro);
  assert.equal(S.getClip('c1').volume, 0.6); // ...but they replay
});

test('macro JSON round-trips through serialize/parse; junk + wrong version refuse', () => {
  seed();
  M.startRecording('persist');
  assert.equal(M.setClipProp('c1', 'volume', 0.5), true);
  const macro = M.stopRecording();
  const json = M.serializeMacro(macro);
  const parsed = M.parseMacro(json);
  assert.equal(parsed.name, 'persist');
  assert.deepEqual(parsed.ops, macro.ops);
  assert.throws(() => M.parseMacro('not json'), /not valid JSON/);
  assert.throws(() => M.parseMacro('{"name":"x","version":99,"ops":[]}'), /unsupported macro version/);
  assert.throws(() => M.parseMacro('{"name":"","version":1,"ops":[]}'), /name must be/);
  assert.throws(() => M.parseMacro('{"name":"x","version":1,"ops":[{"op":"bogus","params":{}}]}'), /unknown op/);
  assert.throws(() => M.parseMacro('{"name":"x","version":1}'), /must be an array/);
  seed();
  M.replay(parsed);
  assert.equal(S.getClip('c1').volume, 0.5);
});

test('empty macro replays as a no-op', () => {
  seed();
  const before = JSON.stringify(S.state.project);
  const rep = M.replay(M.defineMacro('empty', []));
  assert.equal(rep.applied, 0);
  assert.equal(JSON.stringify(S.state.project), before);
});

// -------------------------------- id mapping --------------------------------
test('literal replay remaps pre-existing ids through opts.idMap (cross-project)', () => {
  const first = seed();
  M.startRecording('remap');
  const nc = M.addClipToTrack(first.T1, 'm1', 12);
  assert.ok(nc);
  const macro = M.stopRecording();

  // A fresh project keeps the fixture ids but the track lives under a new
  // uid: without idMap the track reference is unresolvable -> refused.
  seed();
  assert.throws(() => M.replay(macro), /resolves to no track/);
  const second = seed();
  const rep = M.replay(macro, { idMap: { [first.T1]: second.T1 } });
  assert.equal(rep.applied, 1);
  const track = S.state.project.tracks.find((t) => t.id === second.T1);
  assert.equal(track.clips.length, 3); // c1, c2, the new clip
  assert.equal(track.clips[2].mediaId, 'm1');
  assert.equal(track.clips[2].start, 12);
});

test('op registry covers the sprint surface', () => {
  for (const name of [
    'addTrack', 'removeTrack', 'addClipToTrack', 'setClipProp', 'setClipDuration',
    'setClipInPoint', 'setTransition', 'moveClip', 'splitClip', 'deleteClip',
    'duplicateClip', 'clearTrack', 'setTrackProp', 'setClipFit', 'replaceSegmentWithAudio'
  ]) {
    assert.ok(M.OP_NAMES.includes(name), `missing op: ${name}`);
  }
});