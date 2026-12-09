// tests/colorworkflow.test.mjs - Sprint 74A color workflow engine contract
// (task-122). Hermetic: pure ESM only, no FFmpeg, no DOM. Covers the
// group-grade model (patch overlay + look-id resolution + the looks resolver
// injection point), B-roll auto-match through colormatch, the one-undo-step
// updates contract, grade recipes, resolveGroup, determinism, frozen-input
// purity and junk tolerance.
// UNREGISTERED: run via `node --test tests/colorworkflow.test.mjs`; the lead
// registers it after the wave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, clip, track, project } from './helpers.mjs';

const M = await core('colorworkflow');
const C = await core('color');
const CM = await core('colormatch');

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

// A small three-track project: an A-roll reference, B-roll clips with
// pre-graded color and with NO color key (legacy-absent), an on-clip, and an
// audio clip (clips on any track resolve the same way).
const makeProject = () => project(
  [
    track('v1', 'video', [
      clip('c-ref', 'm-a', 0, 6),
      clip('c-b1', 'm-b', 6, 4),
      clip('c-b2', 'm-c', 10, 5, {
        color: { on: false, exposure: -0.2, contrast: 0.1, saturation: 0, temperature: 0.3, lut: 'teal-orange' },
      }),
    ]),
    track('v2', 'video', [
      clip('c-b3', 'm-b', 0, 3, {
        color: { on: true, exposure: 0, contrast: 0, saturation: 0, temperature: 0, lut: 'none' },
      }),
    ]),
    track('a1', 'audio', [clip('c-a1', 'm-a', 0, 12)]),
  ],
  [],
);

const findClip = (P, id) => P.tracks.flatMap(t => t.clips).find(c => c.id === id);

const deepFreeze = (o) => {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
};

// 2x2-equivalent bare RGB frames (frameStats reads them as 4x1) with clear,
// opposite biases: a bright warm reference, a dark cool B-roll, a neutral gray
// B-roll. Hand-checked luma means: ref ~173.54, b1 ~37.93, b2 107.5.
const FRAMES = {
  'c-ref': [200, 150, 100, 220, 160, 110, 210, 170, 105, 230, 180, 120],
  'c-b1': [20, 30, 60, 30, 40, 70, 25, 35, 65, 35, 45, 75],
  'c-b2': [100, 100, 100, 110, 110, 110, 105, 105, 105, 115, 115, 115],
};

// ---------------------------------------------------------------------------
// 1. groupGrade - patch overlay semantics
// ---------------------------------------------------------------------------

test('groupGrade: patch overlays the normalized color, keeps absent keys', () => {
  const r = M.groupGrade(['c-b2'], { exposure: 0.5, saturation: -0.1 }, makeProject());
  assert.deepEqual(r.warnings, []);
  assert.equal(r.updates.length, 1);
  assert.deepEqual(r.updates[0], {
    clipId: 'c-b2',
    // exposure/saturation from the patch; contrast/temperature/lut kept;
    // the non-neutral result auto-enables the off clip
    color: { on: true, exposure: 0.5, contrast: 0.1, saturation: -0.1, temperature: 0.3, lut: 'teal-orange' },
  });
});

test('groupGrade: patch on a legacy clip (no color key) starts from COLOR_DEFAULTS', () => {
  const r = M.groupGrade(['c-b1'], { temperature: -0.4 }, makeProject());
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.updates[0].color, { ...C.COLOR_DEFAULTS, on: true, temperature: -0.4 });
});

test('groupGrade: explicit patch.on:false wins over auto-enable', () => {
  const r = M.groupGrade(['c-b2'], { on: false, exposure: 0.5 }, makeProject());
  assert.equal(r.updates[0].color.on, false, 'explicit off beats the non-neutral auto-enable');
  assert.equal(r.updates[0].color.exposure, 0.5, 'the knobs still apply');
});

test('groupGrade: a neutral-only patch keeps the clip on-state either way', () => {
  const zero = { exposure: 0, contrast: 0, saturation: 0, temperature: 0 };
  // c-b1 is on:false with no lut -> stays off
  const off = M.groupGrade(['c-b1'], zero, makeProject());
  assert.equal(off.updates[0].color.on, false);
  // c-b3 is on:true -> stays on (knobs zeroed, nothing else touched)
  const on = M.groupGrade(['c-b3'], zero, makeProject());
  assert.equal(on.updates[0].color.on, true);
  assert.deepEqual(
    { exposure: on.updates[0].color.exposure, contrast: on.updates[0].color.contrast },
    { exposure: 0, contrast: 0 }
  );
  // c-b2 keeps its lut through the overlay -> the RESULT stays non-neutral,
  // so auto-enable applies even though every patched knob is zero
  const lut = M.groupGrade(['c-b2'], zero, makeProject());
  assert.equal(lut.updates[0].color.lut, 'teal-orange');
  assert.equal(lut.updates[0].color.on, true, 'the surviving lut keeps the grade non-neutral');
});

test('groupGrade: junk patch values are clamped/ignored with warnings', () => {
  const r = M.groupGrade(['c-b1'], { exposure: 'abc', contrast: 5, temperature: '0.25', bogus: 1, on: 'yes' }, makeProject());
  assert.deepEqual(r.updates[0].color, { ...C.COLOR_DEFAULTS, on: true, contrast: 1, temperature: 0.25 });
  assert.ok(r.warnings.some(x => /exposure/.test(x) && /not a finite number/.test(x)));
  assert.ok(r.warnings.some(x => /contrast 5 clamped to 1/.test(x)));
  assert.ok(r.warnings.some(x => /bogus/.test(x) && /not a color knob/.test(x)));
  assert.ok(r.warnings.some(x => /"on" is not a boolean/.test(x)));
});

test('groupGrade: an unusable patch warns and yields no updates', () => {
  for (const grade of [{}, { bogus: 1 }, { exposure: 'x' }, { on: 'x' }]) {
    const r = M.groupGrade(['c-b1'], grade, makeProject());
    assert.deepEqual(r.updates, [], JSON.stringify(grade));
    assert.ok(r.warnings.length >= 1, JSON.stringify(grade));
  }
});

test('groupGrade: a junk clip.color is repaired with the color.js warnings passing through', () => {
  const P = makeProject();
  P.tracks[0].clips[2].color = 'junk-color'; // c-b2
  const r = M.groupGrade(['c-b2'], { exposure: 0.2 }, P);
  assert.equal(r.updates[0].color.on, true);
  assert.equal(r.updates[0].color.exposure, 0.2);
  assert.equal(r.updates[0].color.lut, 'none', 'junk color degrades to the defaults');
  assert.ok(r.warnings.some(x => /color field is not an object/.test(x)));
});

// ---------------------------------------------------------------------------
// 2. groupGrade - look ids (looks.js compose + LUT-pack fallback + GUI hook)
// ---------------------------------------------------------------------------

test('groupGrade: a looks.js built-in look applies via applyLooksToGroup', () => {
  // tealOrange patch: { contrast: 0.08, saturation: 0.05, lut: 'teal-orange' }
  const r = M.groupGrade(['c-b1'], 'tealOrange', makeProject());
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.updates[0].color, { on: true, exposure: 0, contrast: 0.08, saturation: 0.05, temperature: 0, lut: 'teal-orange' });
  // the patch overlays the pre-graded clip: contrast/saturation overridden,
  // exposure/temperature kept, on forced true (the S73-A group semantics)
  const r2 = M.groupGrade(['c-b2'], 'tealOrange', makeProject());
  assert.deepEqual(r2.updates[0].color, { on: true, exposure: -0.2, contrast: 0.08, saturation: 0.05, temperature: 0.3, lut: 'teal-orange' });
});

test('groupGrade: library look entries + LUT library refs pass through (opts.looks / opts.library)', () => {
  const looks = [{ id: 'mySunset', name: 'My Sunset', category: 'creative', patch: { exposure: 0.2, lut: { libraryEntry: 'sunset-cube' } } }];
  const library = [{ id: 'sunset-cube', name: 'Sunset Cube', path: 'C:\\luts\\sunset.cube', kind: 'custom' }];
  const r = M.groupGrade(['c-b1'], 'mySunset', makeProject(), { looks, library });
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.updates[0].color, { on: true, exposure: 0.2, contrast: 0, saturation: 0, temperature: 0, lut: { custom: 'C:\\luts\\sunset.cube' } });
});

test('groupGrade: per-state looks.js warnings are re-prefixed with the clip id', () => {
  const P = makeProject();
  P.tracks[0].clips[1].color = 'junk-color'; // c-b1
  const r = M.groupGrade(['c-b1'], 'bwClassic', P);
  assert.ok(r.warnings.some(x => /^clip "c-b1": color field is not an object/.test(x)),
    `the colorStates[i] prefix is mapped to the clip id; got ${JSON.stringify(r.warnings)}`);
  assert.equal(r.updates[0].color.on, true, 'the junk state still grades (defaults + patch)');
});

test('groupGrade: a LUT-pack id looks.js does not know falls back to the stable LUT pack', () => {
  const r = M.groupGrade(['c-b2'], 'teal-orange', makeProject());
  assert.deepEqual(r.updates[0].color, { on: true, exposure: -0.2, contrast: 0.1, saturation: 0, temperature: 0.3, lut: 'teal-orange' });
  const r2 = M.groupGrade(['c-b1'], 'cool-movie', makeProject());
  assert.deepEqual(r2.updates[0].color, { ...C.COLOR_DEFAULTS, on: true, lut: 'cool-movie' });
});

test('groupGrade: an id that is neither a look nor a LUT warns once and yields no updates', () => {
  const r = M.groupGrade(['c-b1', 'c-b2'], 'not-a-look', makeProject());
  assert.deepEqual(r.updates, []);
  assert.equal(r.warnings.filter(x => /not a known look or LUT/.test(x)).length, 1, 'warn once per call, not per clip');
});

test('groupGrade: opts.looksResolver is the GUI override hook', () => {
  const looksResolver = (lookId, current, c) =>
    lookId === 'sunset' ? { ...current, on: true, lut: 'none', exposure: 0.6 } : null;
  const r = M.groupGrade(['c-b1', 'c-b2'], 'sunset', makeProject(), { looksResolver });
  assert.equal(r.warnings.length, 0);
  assert.equal(r.updates.length, 2);
  assert.equal(r.updates[0].color.exposure, 0.6);
  assert.equal(r.updates[0].color.on, true);
  assert.equal(r.updates[1].color.lut, 'none');
});

test('groupGrade: a throwing or junk looksResolver degrades just its clip', () => {
  const throwing = { looksResolver: () => { throw new Error('boom'); } };
  const r = M.groupGrade(['c-b1'], 'x', makeProject(), throwing);
  assert.deepEqual(r.updates, []);
  assert.ok(r.warnings.some(x => /threw/.test(x) && /boom/.test(x)));

  const junk = { looksResolver: () => 'not-a-color' };
  const r2 = M.groupGrade(['c-b1', 'c-b2'], 'x', makeProject(), junk);
  assert.deepEqual(r2.updates, []);
  assert.equal(r2.warnings.filter(x => /returned no color/.test(x)).length, 2, 'once per clip');
});

test('groupGrade: junk opts.looks warns; the LUT-pack fallback still applies', () => {
  const r = M.groupGrade(['c-b1'], 'teal-orange', makeProject(), { looks: { resolve: 'nope' } });
  assert.equal(r.updates.length, 1, 'the LUT fallback still applies');
  assert.equal(r.updates[0].color.lut, 'teal-orange');
  assert.ok(r.warnings.some(x => /opts\.looks is not a looks entry array/.test(x)));
});

// ---------------------------------------------------------------------------
// 3. groupGrade - groups, junk tolerance
// ---------------------------------------------------------------------------

test('groupGrade: a multi-clip group is ONE updates array, in order, deduped', () => {
  const r = M.groupGrade(['c-b2', 'c-b1', 'c-b2', 'c-b3'], { exposure: 0.1 }, makeProject());
  assert.deepEqual(r.updates.map(u => u.clipId), ['c-b2', 'c-b1', 'c-b3']);
  assert.equal(r.warnings.length, 0, 'duplicate ids collapse silently');
});

test('groupGrade: unknown and junk ids warn and are skipped', () => {
  const r = M.groupGrade(['c-b1', 'ghost', 42, null, 'c-b1'], { exposure: 0.2 }, makeProject());
  assert.deepEqual(r.updates.map(u => u.clipId), ['c-b1']);
  assert.ok(r.warnings.some(x => /"ghost" is not in the project/.test(x)));
  assert.ok(r.warnings.some(x => /"42" is not a non-empty string/.test(x)));
  assert.ok(r.warnings.some(x => /"null" is not a non-empty string/.test(x)));
});

test('groupGrade: junk clipIds / grade / project degrade with warnings, never throw', () => {
  for (const junk of [null, 'x', 42, {}, true]) {
    const r = M.groupGrade(junk, { exposure: 0.1 }, makeProject());
    assert.deepEqual(r.updates, [], `clipIds ${String(junk)}`);
    assert.ok(r.warnings.length >= 1, `clipIds ${String(junk)}`);
  }
  for (const junk of [null, undefined, 42, true, [], '']) {
    const r = M.groupGrade(['c-b1'], junk, makeProject());
    assert.deepEqual(r.updates, [], `grade ${String(junk)}`);
    assert.ok(r.warnings.length >= 1, `grade ${String(junk)}`);
  }
  for (const junk of [null, 'x', 42, true, { tracks: 'no' }]) {
    const r = M.groupGrade(['c-b1'], { exposure: 0.1 }, junk);
    assert.deepEqual(r.updates, [], `project ${String(junk)}`);
    assert.ok(r.warnings.length >= 1, `project ${String(junk)}`);
  }
});

test('groupGrade: clips on ANY track resolve (an audio clip grades like video)', () => {
  const r = M.groupGrade(['c-a1'], { exposure: 0.3 }, makeProject());
  assert.equal(r.updates.length, 1);
  assert.equal(r.updates[0].color.exposure, 0.3);
});

// ---------------------------------------------------------------------------
// 4. the one-undo-step contract (updates are data)
// ---------------------------------------------------------------------------

test('one-undo contract: updates are plain JSON records ready for ONE pushHistory', () => {
  const r = M.groupGrade(['c-b1', 'c-b2', 'c-a1'], { exposure: 0.2, lut: 'warm-golden' }, makeProject());
  // ONE array for the WHOLE group: the GUI applies every update, then commits
  // history exactly once (setClipProp('color', ...) per entry + ONE undo step).
  assert.ok(Array.isArray(r.updates));
  assert.equal(r.updates.length, 3);
  for (const u of r.updates) {
    assert.deepEqual(Object.keys(u).sort(), ['clipId', 'color'], 'only data keys');
    assert.equal(typeof u.clipId, 'string');
    assert.equal(typeof u.color, 'object');
    assert.deepEqual(JSON.parse(JSON.stringify(u)), u, 'JSON round-trip stable');
    assert.deepEqual(C.normalizeClipColor(u.color), u.color, 'color states are normalized (idempotent)');
  }
});

// ---------------------------------------------------------------------------
// 5. determinism + frozen-input purity
// ---------------------------------------------------------------------------

test('groupGrade: deterministic and frozen-input pure', () => {
  const P = deepFreeze(makeProject());
  const ids = Object.freeze(['c-b1', 'c-b2']);
  const grade = Object.freeze({ exposure: 0.25, lut: 'cool-movie' });
  const before = JSON.stringify(P);
  const a = M.groupGrade(ids, grade, P);
  const b = M.groupGrade(ids, grade, P);
  assert.deepEqual(a, b, 'same input, same result');
  assert.equal(JSON.stringify(P), before, 'the project is never mutated');
  assert.deepEqual(grade, { exposure: 0.25, lut: 'cool-movie' }, 'the grade is never mutated');
  assert.notEqual(a.updates[0], b.updates[0], 'fresh objects every call');
  for (const u of a.updates) {
    const clip = findClip(P, u.clipId);
    assert.notEqual(u.color, clip ? clip.color : null, 'update colors are fresh objects');
  }
});

test('autoMatchBRoll: deterministic and frozen-input pure', () => {
  const P = deepFreeze(makeProject());
  const frames = deepFreeze({
    'c-ref': Object.freeze(FRAMES['c-ref'].slice()),
    'c-b1': Object.freeze(FRAMES['c-b1'].slice()),
  });
  const ids = Object.freeze(['c-b1']);
  const before = JSON.stringify(P);
  const a = M.autoMatchBRoll(ids, 'c-ref', P, { frames });
  const b = M.autoMatchBRoll(ids, 'c-ref', P, { frames });
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(P), before);
  assert.notEqual(a.updates[0], b.updates[0]);
});

test('groupGrade looks path: deterministic, frozen-input pure, frozen output is still plain data', () => {
  const P = deepFreeze(makeProject());
  const ids = Object.freeze(['c-b1', 'c-b2']);
  const before = JSON.stringify(P);
  const a = M.groupGrade(ids, 'tealOrange', P);
  const b = M.groupGrade(ids, 'tealOrange', P);
  assert.deepEqual(a, b, 'applyLooksToGroup is deterministic');
  assert.equal(JSON.stringify(P), before, 'the project is never mutated');
  assert.notEqual(a.updates[0], b.updates[0], 'fresh objects every call');
  // the looks engine deep-freezes its states - updates stay JSON-plain data
  for (const u of a.updates) {
    assert.ok(Object.isFrozen(u.color), 'the looks output is frozen');
    assert.deepEqual(JSON.parse(JSON.stringify(u)), u, 'JSON round-trip stable');
  }
});

// ---------------------------------------------------------------------------
// 6. autoMatchBRoll - B-roll matching through colormatch
// ---------------------------------------------------------------------------

test('autoMatchBRoll: matches bridges to the reference via the colormatch compose', () => {
  const P = makeProject();
  const r = M.autoMatchBRoll(['c-b1', 'c-b2'], 'c-ref', P, { frames: FRAMES });
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.updates.map(u => u.clipId), ['c-b1', 'c-b2'], 'bridge order is preserved');
  assert.deepEqual(r.corrections.map(c => c.clipId), ['c-b1', 'c-b2']);

  // exact compose: color = matchClipColor(clip.color, matchCorrection(src, ref))
  const refStats = CM.frameStats(FRAMES['c-ref']);
  for (const id of ['c-b1', 'c-b2']) {
    const expected = CM.matchClipColor(
      findClip(P, id).color,
      CM.matchCorrection(CM.frameStats(FRAMES[id]), refStats)
    );
    assert.deepEqual(r.updates.find(u => u.clipId === id).color, expected);
  }
});

test('autoMatchBRoll: correction direction (dark cool B-roll -> bright warm reference)', () => {
  const r = M.autoMatchBRoll(['c-b1'], 'c-ref', makeProject(), { frames: FRAMES });
  const c = r.corrections[0].correction;
  assert.ok(c.exposure > 0, 'the reference is brighter -> lift');
  assert.ok(c.temperature > 0, 'the reference is warmer (R>B) -> warm up');
  assert.equal(r.updates[0].color.on, true);
  assert.equal(r.updates[0].color.lut, 'none', 'a legacy-absent clip matches onto the defaults');
  // the graded clip keeps its existing LUT
  const r2 = M.autoMatchBRoll(['c-b2'], 'c-ref', makeProject(), { frames: FRAMES });
  assert.equal(r2.updates[0].color.lut, 'teal-orange');
});

test('autoMatchBRoll: pre-computed stats match the frames path and take priority', () => {
  const P = makeProject();
  const stats = { 'c-ref': CM.frameStats(FRAMES['c-ref']), 'c-b1': CM.frameStats(FRAMES['c-b1']) };
  const viaStats = M.autoMatchBRoll(['c-b1'], 'c-ref', P, { stats });
  const viaFrames = M.autoMatchBRoll(['c-b1'], 'c-ref', P, { frames: FRAMES });
  assert.deepEqual(viaStats, viaFrames, 'the same stats, the same result');
  // stats win over frames for the same clip
  const mixed = M.autoMatchBRoll(['c-b1'], 'c-ref', P, {
    stats,
    frames: { ...FRAMES, 'c-b1': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  });
  assert.deepEqual(mixed, viaStats);
});

test('autoMatchBRoll: missing or junk per-clip data degrades just that clip', () => {
  const P = makeProject();
  // c-b2 has no frame -> skipped with a warning; c-b1 still matches
  const r = M.autoMatchBRoll(['c-b1', 'c-b2'], 'c-ref', P, {
    frames: { 'c-ref': FRAMES['c-ref'], 'c-b1': FRAMES['c-b1'] },
  });
  assert.deepEqual(r.updates.map(u => u.clipId), ['c-b1']);
  assert.ok(r.warnings.some(x => /"c-b2" has no sampled frame/.test(x)));
  // a junk frame entry: the colormatch warning passes through, the clip is skipped
  const r2 = M.autoMatchBRoll(['c-b1'], 'c-ref', P, { frames: { 'c-ref': FRAMES['c-ref'], 'c-b1': 'not-a-frame' } });
  assert.deepEqual(r2.updates, []);
  assert.ok(r2.warnings.length >= 1);
});

test('autoMatchBRoll: reference problems abort the whole match with warnings', () => {
  for (const junk of [null, 42, '']) {
    const r = M.autoMatchBRoll(['c-b1'], junk, makeProject(), { frames: FRAMES });
    assert.deepEqual(r.updates, [], `refClipId ${String(junk)}`);
    assert.ok(r.warnings.length >= 1);
  }
  const unknown = M.autoMatchBRoll(['c-b1'], 'ghost', makeProject(), { frames: FRAMES });
  assert.deepEqual(unknown.updates, []);
  assert.ok(unknown.warnings.some(x => /"ghost" is not in the project/.test(x)));
  const noData = M.autoMatchBRoll(['c-b1'], 'c-ref', makeProject(), { frames: { 'c-b1': FRAMES['c-b1'] } });
  assert.deepEqual(noData.updates, []);
  assert.ok(noData.warnings.some(x => /"c-ref" has no sampled frame or pre-computed stats/.test(x)));
});

test('autoMatchBRoll: the reference listed among the bridges is skipped with a warning', () => {
  const r = M.autoMatchBRoll(['c-ref', 'c-b1'], 'c-ref', makeProject(), { frames: FRAMES });
  assert.deepEqual(r.updates.map(u => u.clipId), ['c-b1']);
  assert.ok(r.warnings.some(x => /cannot match itself/.test(x)));
});

test('autoMatchBRoll: junk bridge ids warn and are skipped', () => {
  const r = M.autoMatchBRoll(['c-b1', 'ghost', 7], 'c-ref', makeProject(), { frames: FRAMES });
  assert.deepEqual(r.updates.map(u => u.clipId), ['c-b1']);
  assert.ok(r.warnings.some(x => /"ghost" is not in the project/.test(x)));
  assert.ok(r.warnings.some(x => /"7" is not a non-empty string/.test(x)));
});

test('autoMatchBRoll: junk arguments never throw; an empty bridge list is a clean no-op', () => {
  for (const junk of [null, 'x', 42]) {
    const r = M.autoMatchBRoll(junk, 'c-ref', makeProject(), { frames: FRAMES });
    assert.deepEqual(r.updates, [], `bridgeIds ${String(junk)}`);
    assert.ok(r.warnings.length >= 1);
  }
  const junkProject = M.autoMatchBRoll(['c-b1'], 'c-ref', null, { frames: FRAMES });
  assert.deepEqual(junkProject.updates, []);
  assert.ok(junkProject.warnings.length >= 1);
  const empty = M.autoMatchBRoll([], 'c-ref', makeProject(), { frames: FRAMES });
  assert.deepEqual(empty.updates, []);
  assert.deepEqual(empty.warnings, [], 'empty in, empty out, no noise');
});

test('autoMatchBRoll: opts.match constants pass through to colormatch', () => {
  const base = M.autoMatchBRoll(['c-b2'], 'c-ref', makeProject(), { frames: FRAMES });
  // luma delta ~66 over the default span 64 saturates the exposure knob
  assert.equal(base.corrections[0].correction.exposure, 1);
  // span 128 halves it: 66.0375 / 128 = 0.516
  const wide = M.autoMatchBRoll(['c-b2'], 'c-ref', makeProject(), { frames: FRAMES, match: { exposureSpan: 128 } });
  assert.ok(Math.abs(wide.corrections[0].correction.exposure - 0.516) < 0.001);
  // junk match opts warn; the defaults still produce the base result
  const junk = M.autoMatchBRoll(['c-b2'], 'c-ref', makeProject(), { frames: FRAMES, match: 'x' });
  assert.ok(junk.warnings.some(x => /opts\.match/.test(x)));
  assert.deepEqual(junk.corrections, base.corrections);
});

// ---------------------------------------------------------------------------
// 7. grade recipes (the group-grade library shape)
// ---------------------------------------------------------------------------

test('serializeGrade: patch recipes are clean JSON, round-trip stable', () => {
  const s = M.serializeGrade({ exposure: 0.3, bogus: 9, contrast: '0.2' });
  assert.equal(s.ok, true);
  assert.deepEqual(s.recipe, { version: 1, kind: 'patch', patch: { exposure: 0.3, contrast: 0.2 } });
  assert.deepEqual(JSON.parse(JSON.stringify(s.recipe)), s.recipe, 'JSON round-trip stable');
  assert.ok(s.warnings.some(x => /bogus/.test(x)), 'the junk key warned during extraction');
});

test('serializeGrade: look recipes serialize the intent as-is', () => {
  const s = M.serializeGrade('teal-orange');
  assert.equal(s.ok, true);
  assert.deepEqual(s.recipe, { version: 1, kind: 'look', lookId: 'teal-orange' });
  // an unknown-to-today id still serializes: it may name a future looks.js look
  const s2 = M.serializeGrade('future-look');
  assert.equal(s2.ok, true);
  assert.equal(s2.recipe.lookId, 'future-look');
});

test('serializeGrade: junk grades fail with warnings', () => {
  for (const junk of [null, 42, true, [], {}, { bogus: 1 }, { exposure: 'x' }, '']) {
    const s = M.serializeGrade(junk);
    assert.equal(s.ok, false, `grade ${String(junk)}`);
    assert.equal(s.recipe, null);
    assert.ok(s.warnings.length >= 1, `grade ${String(junk)}`);
  }
});

test('parseGradeRecipe: round-trips through groupGrade identically', () => {
  const grade = { exposure: 0.35, saturation: -0.2, lut: 'warm-golden' };
  const s = M.serializeGrade(grade);
  const p = M.parseGradeRecipe(s.recipe);
  assert.equal(p.ok, true);
  assert.deepEqual(p.grade, grade);
  const P = makeProject();
  assert.deepEqual(
    M.groupGrade(['c-b1', 'c-b2'], p.grade, P),
    M.groupGrade(['c-b1', 'c-b2'], grade, P),
    'the recipe replays the same group grade'
  );
  const sl = M.serializeGrade('cool-movie');
  const pl = M.parseGradeRecipe(sl.recipe);
  assert.equal(pl.grade, 'cool-movie');
  assert.deepEqual(
    M.groupGrade(['c-b1'], pl.grade, makeProject()),
    M.groupGrade(['c-b1'], 'cool-movie', makeProject())
  );
});

test('parseGradeRecipe: junk recipes fail with warnings, never throw', () => {
  for (const junk of [null, 'x', 42, {},
    { version: 2, kind: 'look', lookId: 'x' },
    { version: 1, kind: 'bogus' },
    { version: 1, kind: 'look', lookId: 42 },
    { version: 1, kind: 'look', lookId: '  ' },
    { version: 1, kind: 'patch' },
    { version: 1, kind: 'patch', patch: 'x' },
    { version: 1, kind: 'patch', patch: { bogus: 1 } }]) {
    const r = M.parseGradeRecipe(junk);
    assert.equal(r.ok, false, JSON.stringify(junk));
    assert.equal(r.grade, null);
    assert.ok(r.warnings.length >= 1, JSON.stringify(junk));
  }
  // a valid recipe with junk knobs still parses: the junk degrades, the rest lives
  const r = M.parseGradeRecipe({ version: 1, kind: 'patch', patch: { exposure: 'x', contrast: 2 } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.grade, { contrast: 1 });
  assert.ok(r.warnings.length >= 2, 'the junk knob warns, the clamp warns');
});

// ---------------------------------------------------------------------------
// 8. resolveGroup
// ---------------------------------------------------------------------------

test('resolveGroup: dedupes, validates and reports missing ids', () => {
  const r = M.resolveGroup(['c-b1', 'c-b1', 'ghost', 42, 'c-a1'], makeProject());
  assert.deepEqual(r.ids, ['c-b1', 'c-a1'], 'first-occurrence order, duplicates collapsed');
  assert.deepEqual(r.missing, ['ghost'], 'missing ids are reported, not errored');
  assert.equal(r.warnings.filter(x => /not a non-empty string/.test(x)).length, 1, 'only 42 is junk');
});

test('resolveGroup: junk clipIds / project degrade safely', () => {
  const r = M.resolveGroup('x', makeProject());
  assert.deepEqual(r.ids, []);
  assert.deepEqual(r.missing, []);
  assert.ok(r.warnings.length >= 1);
  const r2 = M.resolveGroup(['c-b1'], null);
  assert.deepEqual(r2.ids, [], 'a junk project resolves nothing');
  assert.deepEqual(r2.missing, ['c-b1']);
  assert.ok(r2.warnings.length >= 1);
});