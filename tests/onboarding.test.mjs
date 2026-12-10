// tests/onboarding.test.mjs - Sprint 118-A onboarding-model engine: the
// GOALS registry shape/freeze/key pins, per-step predicate matrices over
// synthetic projectLike/sessionLike states (import media count, the
// trim/split inPoint + speed-aware duration clause incl. the unresolvable-
// media skip, caption cue count, the strict exportCompleted session fact,
// the visited side-goal facts), checklistProgress math (counts, integer pct
// pins, the 0-goal stance, goal filtering + frozen ordering), the
// nextSuggestedStep resolver (order, filtering, all-done null), purity +
// determinism + deep-freeze, and hardened-schema junk tolerance (forbidden
// keys refused, depth cap, never throws). Hermetic: no DOM, no store, no
// prefs, no file side effects.
//
// node:test TRAP GUARD: every test() call below is the TWO-argument form
// test(name, fn) - never test(name, opts, fn) (four args pass vacuously).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const ob = await core('onboarding');

// ---------------------------------------------------------------- fixtures

const mediaA = {
  id: 'm-1', path: 'C:/t/a.mp4', name: 'a.mp4', kind: 'video', duration: 10,
  hasVideo: true, hasAudio: true, thumbUrl: null
};
// The makeClip-seeded clip shape (store.js): inPoint 0, duration = full
// source range, speed 1 - an UNTOUCHED clip.
const mkClip = (extra = {}) => ({
  id: 'c-1', mediaId: 'm-1', start: 0, inPoint: 0, duration: 10,
  speed: 1, volume: 1, opacity: 1, muted: false, transition: null, ...extra
});
const mkProject = (clips, extra = {}) => ({
  name: 'onb-test', width: 1920, height: 1080, fps: 30,
  tracks: [{ id: 't-1', kind: 'video', name: 'Video 1', clips }],
  media: [mediaA], subtitles: [], markers: [], ...extra
});
const stepOf = (goalId, stepId) => {
  const g = ob.GOALS.find((x) => x.id === goalId);
  return g.steps.find((s) => s.id === stepId);
};
const SPINE_IDS = ['import', 'trim-split', 'caption', 'export'];
const ALL_GOAL_IDS = ['first-export', 'multicam', 'covers', 'archive'];

// A fully-done spine project (every project-state signal present).
const doneProject = () => mkProject(
  [mkClip({ inPoint: 2, duration: 8 })], // head-trimmed (setClipInPoint shape)
  { subtitles: [{ id: 's-1', start: 0, end: 2, text: 'hi' }] }
);
const doneSession = () => ({ exportCompleted: true, visited: { multicam: true, covers: true, archive: true } });

// ---------------------------------------------------------------- registry

test('GOALS holds exactly the four roadmap goals in the frozen order', () => {
  assert.deepEqual(ob.GOAL_IDS, ALL_GOAL_IDS);
  assert.deepEqual(ob.GOALS.map((g) => g.id), ALL_GOAL_IDS);
  const kinds = ob.GOALS.map((g) => g.kind);
  assert.deepEqual(kinds, ['spine', 'side', 'side', 'side']); // the spine leads
});

test('the first-export spine carries the four steps in the pinned order', () => {
  const spine = ob.GOALS.find((g) => g.id === 'first-export');
  assert.equal(spine.kind, 'spine');
  assert.deepEqual(spine.steps.map((s) => s.id), SPINE_IDS); // import -> trim/split -> caption -> export
  for (const sideId of ['multicam', 'covers', 'archive']) {
    const side = ob.GOALS.find((g) => g.id === sideId);
    assert.equal(side.kind, 'side');
    assert.deepEqual(side.steps.map((s) => s.id), ['visit']); // single-step side goals
  }
});

test('the registry is deeply frozen and mutation attempts throw', () => {
  assert.equal(Object.isFrozen(ob.GOALS), true);
  assert.equal(Object.isFrozen(ob.GOAL_IDS), true);
  assert.equal(Object.isFrozen(ob.STEP_TARGETS), true);
  for (const g of ob.GOALS) {
    assert.equal(Object.isFrozen(g), true);
    assert.equal(Object.isFrozen(g.steps), true);
    for (const s of g.steps) assert.equal(Object.isFrozen(s), true);
  }
  assert.throws(() => { ob.GOALS.push({}); }, TypeError);
  assert.throws(() => { ob.GOALS[0].steps.push({}); }, TypeError);
  assert.throws(() => { ob.STEP_TARGETS['onboarding.target.first-export.import'] = '#evil'; }, TypeError);
});

test('every key is a unique onboarding.* catalog-style key, never English text', () => {
  const KEY_SHAPE = /^onboarding\.[a-z0-9_.-]+$/;
  const seen = new Set();
  for (const g of ob.GOALS) {
    assert.match(g.labelKey, KEY_SHAPE);
    assert.equal(g.labelKey, `onboarding.goal.${g.id}`);
    for (const s of g.steps) {
      for (const k of [s.labelKey, s.hintKey, s.targetKey]) {
        assert.match(k, KEY_SHAPE, `${k} must be onboarding.* shaped`);
        assert.equal(seen.has(k), false, `key ${k} duplicated`);
        seen.add(k);
      }
      assert.equal(s.labelKey, `onboarding.step.${g.id}.${s.id}`);
      assert.equal(s.hintKey, `onboarding.hint.${g.id}.${s.id}`);
      assert.equal(s.targetKey, `onboarding.target.${g.id}.${s.id}`);
    }
  }
});

test('STEP_TARGETS maps every targetKey to a documented UI selector', () => {
  assert.deepEqual(Object.keys(ob.STEP_TARGETS).sort(), [...seenTargetKeys()].sort());
  // The load-bearing selector pins (app.js TOUR_STEPS convention,
  // renderer/index.html-verified surfaces).
  assert.equal(ob.STEP_TARGETS['onboarding.target.first-export.import'], '#btn-import');
  assert.equal(ob.STEP_TARGETS['onboarding.target.first-export.trim-split'], '#timeline-panel');
  assert.equal(ob.STEP_TARGETS['onboarding.target.first-export.caption'], '#tab-subs');
  assert.equal(ob.STEP_TARGETS['onboarding.target.first-export.export'], '#btn-export');
  assert.equal(ob.STEP_TARGETS['onboarding.target.multicam.visit'], '#btn-multicam');
  assert.equal(ob.STEP_TARGETS['onboarding.target.covers.visit'], '#btn-covers');
  assert.equal(ob.STEP_TARGETS['onboarding.target.archive.visit'], '#btn-archive');
  function seenTargetKeys() {
    const out = [];
    for (const g of ob.GOALS) for (const s of g.steps) out.push(s.targetKey);
    return out;
  }
});

test('the exported shape validator passes the frozen registry', () => {
  assert.deepEqual(ob.validateOnboardingGoals(), []);
});

// ------------------------------------------------------------ import step

test('import: fires on a non-empty media library, degrades junk to false', () => {
  const done = stepOf('first-export', 'import').done;
  assert.equal(done(mkProject([], { media: [] })), false);        // empty library
  assert.equal(done(mkProject([], { media: [mediaA] })), true);   // one item
  assert.equal(done(mkProject([], { media: [mediaA, mediaA] })), true);
  // Literal length stance: junk entries still count (the shape gate is
  // validate.js's job) - pinned so the stance is deliberate.
  assert.equal(done(mkProject([], { media: ['junk', null] })), true);
  // Junk media shapes degrade to false, never throw.
  assert.equal(done(mkProject([], { media: 'nope' })), false);
  assert.equal(done(mkProject([], { media: null })), false);
  assert.equal(done(mkProject([], { media: undefined })), false);
  // Junk project shapes degrade to false.
  assert.equal(done(null), false);
  assert.equal(done(undefined), false);
  assert.equal(done('nope'), false);
  assert.equal(done({}), false);
  assert.equal(done(), false); // no args at all
});

// ---------------------------------------------------------- trim/split step

test('trim-split: an untouched clip (makeClip shape) is NOT trimmed', () => {
  const done = stepOf('first-export', 'trim-split').done;
  // makeClip seeds inPoint 0 + duration = media.duration: no signal.
  assert.equal(done(mkProject([mkClip()])), false);
  // Two untouched clips, same story.
  assert.equal(done(mkProject([mkClip(), mkClip({ id: 'c-2' })])), false);
  // Junk-only project: false, never throws.
  assert.equal(done(null), false);
  assert.equal(done({}), false);
  assert.equal(done(mkProject('nope')), false); // tracks clips junk
  assert.equal(done({ tracks: 'nope', media: [mediaA] }), false);
  assert.equal(done({ tracks: [{ clips: ['x', null, 5] }], media: [mediaA] }), false);
});

test('trim-split: inPoint > 0 fires (head trim + every split fragment)', () => {
  const done = stepOf('first-export', 'trim-split').done;
  // setClipInPoint semantics: inPoint moved forward (head trim).
  assert.equal(done(mkProject([mkClip({ inPoint: 2, duration: 8 })])), true);
  // splitClipAt semantics: the right half carries inPoint = clip.inPoint +
  // local with local > 0.05 - the smallest honest split fragment.
  assert.equal(done(mkProject([mkClip({ inPoint: 0.06, duration: 9.94 })])), true);
  // The inPoint clause is media-independent: it fires even when the media
  // library is junk.
  assert.equal(done(mkProject([mkClip({ inPoint: 1.5 })], { media: 'junk' })), true);
  // Junk inPoint values degrade the clause (not signal): 0 stays 0.
  assert.equal(done(mkProject([mkClip({ inPoint: 0, duration: 10 })])), false);
  assert.equal(done(mkProject([mkClip({ inPoint: '2', duration: 8 })])), false); // string = junk
  assert.equal(done(mkProject([mkClip({ inPoint: NaN, duration: 8 })])), false);
});

test('trim-split: the end-trim clause (duration * speed < source range)', () => {
  const done = stepOf('first-export', 'trim-split').done;
  // setClipDuration semantics: inPoint still 0, duration pulled below the
  // source range -> end-only trim fires.
  assert.equal(done(mkProject([mkClip({ duration: 9.5 })])), true);
  assert.equal(done(mkProject([mkClip({ duration: 5 })])), true);
  // duration == the full source range is NOT a trim; duration past it (an
  // extended image clip) is not either.
  assert.equal(done(mkProject([mkClip({ duration: 10 })])), false);
  assert.equal(done(mkProject([mkClip({ duration: 10.5 })])), false);
  // SPEED SAFETY: a fast untouched clip consumes the full source range
  // (duration = source / speed) and must NOT false-positive; a fast clip
  // trimmed below its source range must fire.
  assert.equal(done(mkProject([mkClip({ speed: 3, duration: 10 / 3 })])), false);
  assert.equal(done(mkProject([mkClip({ speed: 3, duration: 2 })])), true);
  // Junk speed degrades to 1 (the store seeds speed 1): 5 * 1 < 10 fires.
  assert.equal(done(mkProject([mkClip({ speed: 'x', duration: 5 })])), true);
  assert.equal(done(mkProject([mkClip({ speed: 0, duration: 5 })])), true);
  // Junk duration degrades the clause: no fabrication.
  assert.equal(done(mkProject([mkClip({ duration: '5' })])), false);
  assert.equal(done(mkProject([mkClip({ duration: 0 })])), false);
  assert.equal(done(mkProject([mkClip({ duration: NaN })])), false);
});

test('trim-split: an unresolvable mediaId skips the end-trim clause (never fabricated)', () => {
  const done = stepOf('first-export', 'trim-split').done;
  // mediaId not in the library + short duration: the clause cannot be
  // honest, so only the inPoint clause counts.
  assert.equal(done(mkProject([mkClip({ mediaId: 'm-x', duration: 1 })])), false);
  // ...but the inPoint clause still fires.
  assert.equal(done(mkProject([mkClip({ mediaId: 'm-x', inPoint: 3, duration: 1 })])), true);
  // Junk media durations stay out of the map: '10' is not a number.
  assert.equal(done(mkProject([mkClip({ duration: 5 })], { media: [{ id: 'm-1', duration: '10' }] })), false);
  // Junk media entries are skipped; a usable sibling still resolves.
  const proj = mkProject([mkClip({ duration: 5 })], { media: ['junk', null, { id: 'm-1', duration: 10 }] });
  assert.equal(done(proj), true);
  // A usable media with junk duration (0) never enters the map.
  assert.equal(done(mkProject([mkClip({ duration: 5 })], { media: [{ id: 'm-1', duration: 0 }] })), false);
  // Absent media library: the end-trim clause is skipped, inPoint still runs.
  assert.equal(done(mkProject([mkClip({ duration: 5 })], { media: undefined })), false);
  assert.equal(done(mkProject([mkClip({ inPoint: 2, duration: 5 })], { media: undefined })), true);
});

// ------------------------------------------------------------ caption step

test('caption: fires on a non-empty cue list (project.subtitles), junk degrades', () => {
  const done = stepOf('first-export', 'caption').done;
  // The store's cue list is project.subtitles (addSubtitleCue shape).
  assert.equal(done(mkProject([])), false);
  assert.equal(done(mkProject([], { subtitles: [{ id: 's-1', start: 0, end: 2, text: 'hi' }] })), true);
  assert.equal(done(mkProject([], { subtitles: ['junk'] })), true); // literal length stance
  assert.equal(done(mkProject([], { subtitles: 'nope' })), false);
  assert.equal(done(mkProject([], { subtitles: null })), false);
  assert.equal(done(mkProject([], { subtitles: undefined })), false);
  assert.equal(done(null), false);
  assert.equal(done({}), false);
});

// ------------------------------------------------------------- export step

test('export: STRICT sessionLike.exportCompleted === true (absent stays absent)', () => {
  const done = stepOf('first-export', 'export').done;
  assert.equal(done({}, { exportCompleted: true }), true);
  assert.equal(done({}, { exportCompleted: false }), false);
  assert.equal(done({}, {}), false);                       // absent fact = not done
  assert.equal(done({}, { exportCompleted: 'true' }), false); // junk never coerces
  assert.equal(done({}, { exportCompleted: 1 }), false);
  assert.equal(done({}, { exportCompleted: {} }), false);
  assert.equal(done(null, null), false);
  assert.equal(done('x', 'y'), false);
  // The session fact is project-independent: it fires over a junk project.
  assert.equal(done(null, { exportCompleted: true }), true);
});

// ------------------------------------------------------- side-goal visits

test('side goals: keyed STRICTLY on sessionLike.visited[goalId], session-only', () => {
  const mDone = stepOf('multicam', 'visit').done;
  const cDone = stepOf('covers', 'visit').done;
  const aDone = stepOf('archive', 'visit').done;
  assert.equal(mDone(null, { visited: { multicam: true } }), true);
  assert.equal(cDone(null, { visited: { multicam: true } }), false); // keyed per goal
  assert.equal(aDone(null, { visited: { multicam: true } }), false);
  assert.equal(mDone(null, { visited: { multicam: true, covers: true, archive: true } }), true);
  // Strict === true: junk values and absent keys degrade.
  assert.equal(mDone(null, { visited: { multicam: 'yes' } }), false);
  assert.equal(mDone(null, { visited: { multicam: 1 } }), false);
  assert.equal(mDone(null, { visited: {} }), false);
  assert.equal(mDone(null, {}), false);
  assert.equal(mDone(null, { visited: 'nope' }), false);
  assert.equal(mDone(null, { visited: null }), false);
  assert.equal(mDone(null, null), false);
  // A prototype-injected fact is refused (the hasOwnProperty read).
  const poisoned = { visited: Object.create({ multicam: true }) };
  assert.equal(mDone(null, poisoned), false);
  // Project junk never matters for a session-fact step.
  assert.equal(mDone('junk', { visited: { multicam: true } }), true);
});

// ------------------------------------------------- purity/determinism/freeze

test('predicates are pure: identical inputs, deep-equal outputs, no mutation', () => {
  const project = doneProject();
  const session = doneSession();
  const before = JSON.stringify(project);
  const r1 = ob.checklistProgress(ob.GOALS, project, session);
  assert.equal(JSON.stringify(project), before); // the input was never touched
  const r2 = ob.checklistProgress(ob.GOALS, project, session);
  assert.deepEqual(r1, r2);
  const n1 = ob.nextSuggestedStep(ob.GOALS, project, session);
  const n2 = ob.nextSuggestedStep(ob.GOALS, project, session);
  assert.deepEqual(n1, n2);
  // Predicates themselves: same inputs, same verdicts.
  for (const g of ob.GOALS) {
    for (const s of g.steps) {
      assert.equal(s.done(project, session), s.done(project, session));
    }
  }
});

test('resolver outputs are deep-frozen and assignment throws', () => {
  const r = ob.checklistProgress(ob.GOALS, doneProject(), doneSession());
  assert.equal(Object.isFrozen(r), true);
  assert.equal(Object.isFrozen(r.steps), true);
  for (const step of r.steps) assert.equal(Object.isFrozen(step), true);
  assert.throws(() => { r.total = 99; }, TypeError);
  assert.throws(() => { r.steps[0].done = true; }, TypeError);
  const n = ob.nextSuggestedStep(['first-export'], doneProject(), {});
  assert.equal(Object.isFrozen(n), true);
  assert.throws(() => { n.goalId = 'x'; }, TypeError);
});

// --------------------------------------------------- progress math + order

test('checklistProgress over the empty state: 7 steps, 0 done, pct 0', () => {
  const r = ob.checklistProgress(ob.GOALS, {}, {});
  assert.equal(r.total, 7); // 4 spine + 3 side
  assert.equal(r.done, 0);
  assert.equal(r.pct, 0);
  assert.equal(r.steps.length, 7);
  // Frozen order: the spine first, its steps in pinned order.
  assert.deepEqual(r.steps.map((s) => `${s.goalId}.${s.id}`), [
    'first-export.import', 'first-export.trim-split', 'first-export.caption', 'first-export.export',
    'multicam.visit', 'covers.visit', 'archive.visit'
  ]);
  // The step entry shape is pinned: exactly { id, goalId, done }.
  assert.deepEqual(r.steps[0], { id: 'import', goalId: 'first-export', done: false });
  assert.deepEqual(r.warnings, []); // clean inputs -> no diagnostics
});

test('checklistProgress math: counts + integer pct pins (round half-up)', () => {
  // 1 of 7 -> 14.28 -> 14.
  const r1 = ob.checklistProgress(ob.GOALS, mkProject([], { media: [mediaA] }), {});
  assert.equal(r1.done, 1);
  assert.equal(r1.pct, 14);
  // Spine subset (4 steps): 1/4 = 25, 3/4 = 75, 4/4 = 100.
  const only = (n) => ob.checklistProgress(['first-export'], doneProject(), n ? { exportCompleted: true } : {});
  assert.equal(only(0).total, 4);
  assert.equal(ob.checklistProgress(['first-export'], mkProject([], { media: [mediaA] }), {}).pct, 25);
  assert.equal(ob.checklistProgress(['first-export'], mkProject([mkClip({ inPoint: 2, duration: 8 })], { media: [mediaA] }), {}).pct, 50);
  const full = ob.checklistProgress(['first-export'], doneProject(), { exportCompleted: true });
  assert.equal(full.done, 4);
  assert.equal(full.pct, 100);
  // Everything done: 7/7 = 100.
  const all = ob.checklistProgress(ob.GOALS, doneProject(), doneSession());
  assert.equal(all.done, 7);
  assert.equal(all.pct, 100);
});

test('checklistProgress 0-goal stance: pct 0, empty steps, never NaN', () => {
  for (const junk of [[], null, 'nope', {}, undefined]) {
    const r = ob.checklistProgress(junk, doneProject(), doneSession());
    assert.equal(r.total, 0);
    assert.equal(r.done, 0);
    assert.equal(r.pct, 0); // documented: 0 goals -> pct 0, not NaN/100
    assert.deepEqual(r.steps, []);
    assert.ok(Array.isArray(r.warnings));
  }
  // An empty array is the clean 0-goal call: no diagnostics.
  assert.deepEqual(ob.checklistProgress([], {}, {}).warnings, []);
});

test('goal filtering: frozen order wins over caller order; goal objects ride by id', () => {
  // Caller order is irrelevant - the registry order is the output order
  // (4 spine steps + multicam + archive = 6, spine first).
  const r = ob.checklistProgress(['archive', 'multicam', 'first-export'], {}, {});
  assert.equal(r.total, 6);
  assert.deepEqual(r.steps.map((s) => s.goalId), [
    'first-export', 'first-export', 'first-export', 'first-export', 'multicam', 'archive'
  ]);
  // Goal OBJECTS resolve by id onto the registry.
  const r2 = ob.checklistProgress([ob.GOALS[0], ob.GOALS[3]], {}, {});
  assert.equal(r2.total, 5);
  // The registry's predicates are authoritative: a caller-supplied fake
  // step function is never executed (determinism).
  const fake = { id: 'first-export', steps: [{ id: 'import', done: () => true }] };
  const r3 = ob.checklistProgress([fake], mkProject([], { media: [] }), {}); // empty media
  assert.equal(r3.steps[0].done, false);
  // Unknown ids + duplicates are refused with warnings.
  const r4 = ob.checklistProgress(['first-export', 'nope', 'first-export'], {}, {});
  assert.equal(r4.total, 4);
  assert.ok(r4.warnings.some((w) => w.includes('unknown onboarding goal id "nope"')));
  assert.ok(r4.warnings.some((w) => w.includes('duplicate goal id "first-export"')));
  // Unusable entries are refused too.
  const r5 = ob.checklistProgress([null, 42, {}], {}, {});
  assert.equal(r5.total, 0);
  assert.equal(r5.warnings.length, 3);
});

// --------------------------------------------------- nextSuggestedStep flow

test('nextSuggestedStep walks the frozen spine, then the side goals', () => {
  // Fresh state -> the spine's first step.
  const n0 = ob.nextSuggestedStep(ob.GOALS, {}, {});
  assert.deepEqual(
    { goalId: n0.goalId, stepId: n0.stepId, labelKey: n0.labelKey, hintKey: n0.hintKey },
    {
      goalId: 'first-export', stepId: 'import',
      labelKey: 'onboarding.step.first-export.import',
      hintKey: 'onboarding.hint.first-export.import'
    }
  );
  assert.deepEqual(n0.warnings, []);
  // Import done -> trim-split.
  const n1 = ob.nextSuggestedStep(ob.GOALS, mkProject([], { media: [mediaA] }), {});
  assert.equal(n1.stepId, 'trim-split');
  // Trim done -> caption.
  const n2 = ob.nextSuggestedStep(ob.GOALS, mkProject([mkClip({ inPoint: 2, duration: 8 })], { media: [mediaA] }), {});
  assert.equal(n2.stepId, 'caption');
  // Caption done -> export.
  const n3 = ob.nextSuggestedStep(ob.GOALS, mkProject([mkClip({ inPoint: 2, duration: 8 })], { media: [mediaA], subtitles: [{ id: 's', start: 0, end: 1, text: 'x' }] }), {});
  assert.equal(n3.stepId, 'export');
  // Export done -> the spine is complete; the first side goal suggests.
  const n4 = ob.nextSuggestedStep(ob.GOALS, doneProject(), { exportCompleted: true });
  assert.equal(n4.goalId, 'multicam');
  assert.equal(n4.stepId, 'visit');
  // Everything done -> null.
  assert.equal(ob.nextSuggestedStep(ob.GOALS, doneProject(), doneSession()), null);
});

test('nextSuggestedStep goal filtering is independent of the spine state', () => {
  // A fresh project still suggests the filtered side goal...
  const n = ob.nextSuggestedStep(['multicam'], {}, {});
  assert.equal(n.goalId, 'multicam');
  assert.equal(n.stepId, 'visit');
  // ...and resolves to null once that fact alone is done.
  assert.equal(ob.nextSuggestedStep(['multicam'], {}, { visited: { multicam: true } }), null);
  // An all-done spine does not mask an unvisited side goal.
  const n2 = ob.nextSuggestedStep(ob.GOALS, doneProject(), { exportCompleted: true });
  assert.equal(n2.goalId, 'multicam');
  // No goals -> null.
  assert.equal(ob.nextSuggestedStep([], doneProject(), doneSession()), null);
});

// ------------------------------------------------------- junk degradation

test('junk projectLike/sessionLike degrade to not-done + warnings, never throw', () => {
  for (const junkProject of [null, undefined, 42, 'nope', [], true]) {
    const r = ob.checklistProgress(ob.GOALS, junkProject, {});
    assert.equal(r.total, 7);
    assert.equal(r.done, 0);
    assert.equal(r.pct, 0);
    assert.ok(r.warnings.length >= 1, 'a missing/junk projectLike must diagnose');
    // The resolver still suggests the first step (everything reads not-done).
    const n = ob.nextSuggestedStep(ob.GOALS, junkProject, {});
    assert.equal(n.stepId, 'import');
    assert.ok(n.warnings.length >= 1);
  }
  for (const junkSession of [null, undefined, 42, 'nope', []]) {
    const r = ob.checklistProgress(ob.GOALS, doneProject(), junkSession);
    // The project-state steps still fire; the session facts do not.
    assert.equal(r.done, 3); // import + trim + caption
    assert.equal(r.pct, 43); // Math.round(300/7) = 43
    const n = ob.nextSuggestedStep(ob.GOALS, doneProject(), junkSession);
    // A junk session cannot carry exportCompleted, so the spine halts at
    // export (the session-fact step) - not at the side goals.
    assert.equal(n.goalId, 'first-export');
    assert.equal(n.stepId, 'export');
  }
});

test('forbidden keys anywhere in the tree refuse the input (hardened schema)', () => {
  // JSON.parse builds a REAL own '__proto__' property (a literal would set
  // the prototype instead).
  const poisonedProject = JSON.parse('{"__proto__": {"polluted": true}, "media": [{"id": "m-1", "duration": 10}]}');
  const r = ob.checklistProgress(ob.GOALS, poisonedProject, {});
  assert.equal(r.done, 0); // the whole input is treated as junk
  assert.equal(r.pct, 0);
  assert.ok(r.warnings.some((w) => w.includes('forbidden key "__proto__"')));
  assert.equal(Object.prototype.polluted, undefined); // no prototype pollution
  // constructor/prototype keys are refused the same way.
  const poisonedSession = JSON.parse('{"exportCompleted": true, "visited": {"constructor": {"x": 1}}}');
  const r2 = ob.checklistProgress(ob.GOALS, doneProject(), poisonedSession);
  assert.equal(r2.done, 3); // session junk: only the project-state steps fire
  assert.ok(r2.warnings.some((w) => w.includes('forbidden key "constructor"')));
  // Deep nesting refuses too (the depth cap).
  let deep = { media: [mediaA] };
  for (let i = 0; i < 40; i += 1) deep = { nest: deep };
  const r3 = ob.checklistProgress(ob.GOALS, deep, {});
  assert.equal(r3.done, 0);
  assert.ok(r3.warnings.some((w) => w.includes('nesting too deep')));
  // Never throws on any of it.
  assert.doesNotThrow(() => ob.nextSuggestedStep(ob.GOALS, poisonedProject, poisonedSession));
});

test('the warnings channel dedupes, caps, and carries honest shape diagnostics', () => {
  // Clips present + unusable media -> the documented end-trim-clause skip.
  const r = ob.checklistProgress(['first-export'], mkProject([mkClip({ duration: 5 })], { media: 'junk' }), {});
  assert.ok(r.warnings.some((w) => w.includes('end-trim clause is skipped')));
  // Identical diagnostics collapse (dedupe).
  const r2 = ob.checklistProgress(['nope', 'nope', 'nope'], {}, {});
  assert.equal(r2.warnings.filter((w) => w.includes('unknown onboarding goal id "nope"')).length, 1);
  // The cap: 150 distinct junk entries -> 100 diagnostics + the suppression tail.
  const entries = [];
  for (let i = 0; i < 150; i += 1) entries.push(`junk-${i}`);
  const r3 = ob.checklistProgress(entries, {}, {});
  assert.equal(r3.total, 0);
  assert.equal(r3.warnings.length, 101);
  assert.equal(r3.warnings[100], 'Further onboarding warnings suppressed.');
});

test('the trim diagnostic only rides when it can matter (documented scope)', () => {
  // No trim step in scope -> no end-trim diagnostic.
  const r = ob.checklistProgress(['multicam'], mkProject([mkClip({ duration: 5 })], { media: 'junk' }), {});
  assert.deepEqual(r.warnings, []);
  // No clips -> no diagnostic (nothing to trim).
  const r2 = ob.checklistProgress(['first-export'], mkProject([], { media: 'junk' }), {});
  assert.deepEqual(r2.warnings, []);
  // Clean media -> no diagnostic.
  const r3 = ob.checklistProgress(['first-export'], mkProject([mkClip({ duration: 5 })]), {});
  assert.deepEqual(r3.warnings, []);
});