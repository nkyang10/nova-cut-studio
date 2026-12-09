// tests/memoryguard.test.mjs - Sprint 87A (task-144) memory hygiene engine.
// Hermetic tests for renderer/js/memoryguard.js: the snapshot budget
// estimator against the store mechanism, the retention curves, the S51
// incident reproduced as a regression scenario (both sides: the 96 MB cap
// erosion AND the 288 MB S51-follow restore), the pressure-signal bands, the
// recommendation data, the composed report, determinism, frozen outputs and
// junk tolerance. Runs via `node --test tests/memoryguard.test.mjs` directly
// (UNREGISTERED - the lead registers it after the wave).
//
// NODE.TEST TRAP (from S77-A): test(name, opts, opts2, fn) with FOUR args
// silently discards the body and passes vacuously - every test() below takes
// exactly TWO args (name, fn).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';

import { core, media, clip, track, ROOT } from './helpers.mjs';
import {
  MEMORYGUARD_VERSION, HISTORY_COUNT_CAP, HISTORY_BYTE_CAP,
  LIBRARY_ENTRY_CAPS, LIBRARY_KINDS,
  MEMORYGUARD_THRESHOLDS as T, MEMORYGUARD_CALIBRATION as C,
  MEMORYGUARD_SEVERITIES, MEMORYGUARD_RECOMMENDATION_IDS,
  estimateSnapshotBytes, estimateSavePayloadBytes,
  safeUndoDepth, projectSizeCeiling, retentionCurvePoints,
  autosaveSignal, librarySignal, estimateWordTimingsBytes, wordTimingsSignal,
  artifactsSignal, historyBudget, memoryGuardRecommendations, memoryGuardReport
} from '../renderer/js/memoryguard.js';
// The imported engine caps (READ-ONLY) - the pins below keep the reuse honest.
import { HEALTH_THRESHOLDS } from '../renderer/js/mediaorg.js';
import { MAX_WORDS_PER_CUE } from '../renderer/js/subtitles.js';
import { BATCH_LIMITS } from '../renderer/js/batch.js';

const S = await core('store');
const state = S.state;
const MB = 1024 * 1024;

// ---------------------------------------------------------------------------
// fixtures + helpers
// ---------------------------------------------------------------------------

// The S51 fixture shape - a faithful reproduction of store.test.mjs's
// s51WordTimedFixture (240 clips + 3000 cues with S42 word timings + the S47
// overdub session), built through the live store exactly like the store tests.
function buildS51Fixture() {
  S.newProject();
  const clips = Array.from({ length: 240 }, (_, i) => clip('big' + i, 'm1', i * 15, 15));
  state.project.tracks[0].clips = clips;
  state.project.media = [media('m1', 'long.mp4', 'video', 3600)];
  state.project.subtitles = Array.from({ length: 3000 }, (_, i) => ({
    id: 's' + i, start: i * 1.2, end: i * 1.2 + 1,
    text: 'cue number ' + i + ' with a reasonably long line of subtitle text to measure bytes'
  }));
  for (const cue of state.project.subtitles) {
    const tokens = cue.text.split(/\s+/);
    cue.words = tokens.map((w, k) => ({
      word: w,
      start: Math.round((cue.start + ((cue.end - cue.start) * k) / tokens.length) * 1000) / 1000,
      end: Math.round((cue.start + ((cue.end - cue.start) * (k + 1)) / tokens.length) * 1000) / 1000
    }));
  }
  state.project.tracks.push(track('ovd', 'audio',
    Array.from({ length: 12 }, (_, i) => clip('ovd' + i, 'tts' + i, i * 300 + 30, 24))));
  state.project.media.push(...Array.from({ length: 12 }, (_, i) => media('tts' + i, `ovd${i}.wav`, 'audio', 24)));
  return state.project;
}

// The S35 baseline shape: the same fixture WITHOUT the phase-5 word timings
// and the S47 overdubs (store.test.mjs strips them the same way).
function stripToS35(p) {
  const q = JSON.parse(JSON.stringify(p));
  for (const cue of q.subtitles) delete cue.words;
  q.tracks = q.tracks.filter((t) => t.id !== 'ovd');
  q.media = q.media.filter((m) => m.id !== 'ovd' && !m.id.startsWith('tts'));
  return q;
}

const deepClone = (v) => JSON.parse(JSON.stringify(v));
function deepFreezeAll(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreezeAll(v[k]);
  }
}
function assertDeepFrozen(v, path = 'root') {
  assert.ok(Object.isFrozen(v), `${path} must be frozen`);
  if (v !== null && typeof v === 'object') {
    for (const k of Object.keys(v)) assertDeepFrozen(v[k], `${path}.${k}`);
  }
}
// Synthetic cue builder for the band tests: n cues, each with w word atoms of
// l chars ({ word, start, end } - the S42 atom shape).
function makeCues(n, w, l = 10) {
  const word = 'a'.repeat(l);
  return Array.from({ length: n }, (_, i) => ({
    id: 'c' + i, start: i, end: i + 1, text: word,
    words: Array.from({ length: w }, (_, k) => ({ word, start: k + 0.123, end: k + 1.234 }))
  }));
}
const readSource = (rel) => fs.readFileSync(nodePath.join(ROOT, rel), 'utf8');
const evalNumericExpr = (expr) => new Function(`return (${expr});`)();

// ---------------------------------------------------------------------------
// 1. mirrors + imported-cap pins
// ---------------------------------------------------------------------------

test('mirror pin: the store count cap binds at 60 live; the 288 MB byte-cap literal matches the mirror', () => {
  // Behavioral pin (the S51-test pattern): 200 pushes on a tiny project must
  // come back as exactly 60 undo steps - the mirror of store.js HISTORY_MAX.
  S.newProject();
  state.project.tracks[0].clips = [clip('x', 'm1', 0, 5)];
  state.project.media = [media('m1', 'c.mp4', 'video', 10)];
  for (let i = 0; i < 200; i++) S.setClipProp('x', 'volume', 0.4 + i / 10000);
  let n = 0;
  while (S.undo()) n++;
  assert.equal(n, HISTORY_COUNT_CAP, 'the count-cap mirror must match the live store');
  // Source-text pin: store.js keeps HISTORY_MAX_BYTES module-private, so the
  // mirror is pinned against the literal itself (the S51-follow discipline: a
  // future cap change must be a visible, deliberate edit here too).
  const src = readSource('renderer/js/store.js');
  const m = src.match(/const HISTORY_MAX_BYTES\s*=\s*([^;]+);/);
  assert.ok(m, 'store.js must carry the HISTORY_MAX_BYTES literal');
  assert.equal(evalNumericExpr(m[1]), HISTORY_BYTE_CAP, 'the 288 MB byte-cap mirror drifted from store.js');
  assert.equal(HISTORY_BYTE_CAP, 288 * MB);
});

test('pins: the reused engine caps are what the thresholds claim', () => {
  assert.equal(HEALTH_THRESHOLDS.SAVE_WARN_BYTES, 5 * MB);
  assert.equal(HEALTH_THRESHOLDS.SAVE_FAIL_BYTES, 25 * MB);
  assert.equal(MAX_WORDS_PER_CUE, 200);
  assert.equal(BATCH_LIMITS.rows, 5000);
  assert.equal(T.AUTOSAVE_WATCH_BYTES, HEALTH_THRESHOLDS.SAVE_WARN_BYTES);
  assert.equal(T.AUTOSAVE_WARN_BYTES, HEALTH_THRESHOLDS.SAVE_FAIL_BYTES);
  assert.equal(T.LIBRARY_WARN_BYTES, HEALTH_THRESHOLDS.SAVE_WARN_BYTES);
  assert.equal(T.LIBRARY_CRITICAL_BYTES, HEALTH_THRESHOLDS.SAVE_FAIL_BYTES);
});

test('pins: the library/macro/queue entry-cap mirrors match app.js source', () => {
  const src = readSource('renderer/js/app.js');
  const expect = [
    ['TEXT_TEMPLATE_MAX', LIBRARY_ENTRY_CAPS.textTemplates],
    ['LOOK_MAX', LIBRARY_ENTRY_CAPS.looks],
    ['LUT_MAX', LIBRARY_ENTRY_CAPS.luts],
    ['CHAINS_MAX', LIBRARY_ENTRY_CAPS.chains],
    ['TEMPLATES_MAX', LIBRARY_ENTRY_CAPS.templates],
    ['TP_LIBRARY_MAX', LIBRARY_ENTRY_CAPS.textPresets],
    ['GG_RECIPE_MAX', LIBRARY_ENTRY_CAPS.gradeRecipes],
    ['MACROS_MAX', C.MACROS_MAX_MIRROR],
    ['QUEUE_PREFS_MAX_BYTES', C.QUEUE_PREFS_MAX_BYTES_MIRROR]
  ];
  for (const [name, mirrored] of expect) {
    const m = src.match(new RegExp(`const ${name}\\s*=\\s*([^;]+);`));
    assert.ok(m, `app.js must carry const ${name}`);
    assert.equal(evalNumericExpr(m[1]), mirrored, `${name} mirror drifted from app.js`);
  }
  assert.equal(LIBRARY_ENTRY_CAPS.gradeRecipes, 32, 'the recipe cap family is smaller');
});

test('severity enum closed + threshold table frozen and ordered watch < warn < critical', () => {
  assert.deepEqual(MEMORYGUARD_SEVERITIES, ['ok', 'watch', 'warn', 'critical']);
  assert.ok(Object.isFrozen(T));
  const families = [
    ['AUTOSAVE', T.AUTOSAVE_WATCH_BYTES, T.AUTOSAVE_WARN_BYTES, T.AUTOSAVE_CRITICAL_BYTES],
    ['LIBRARY', T.LIBRARY_WATCH_BYTES, T.LIBRARY_WARN_BYTES, T.LIBRARY_CRITICAL_BYTES],
    ['WORDS', T.WORDS_WATCH_BYTES, T.WORDS_WARN_BYTES, T.WORDS_CRITICAL_BYTES],
    ['ARTIFACTS', T.ARTIFACTS_WATCH_BYTES, T.ARTIFACTS_WARN_BYTES, T.ARTIFACTS_CRITICAL_BYTES]
  ];
  for (const [name, watch, warn, critical] of families) {
    assert.ok(watch < warn && warn < critical, `${name} bands must be ordered`);
  }
  assert.ok(T.DEPTH_WATCH_FRACTION > T.DEPTH_WARN_FRACTION);
  assert.ok(T.FILL_WATCH_RATIO < T.FILL_WARN_RATIO && T.FILL_WARN_RATIO < T.FILL_CRITICAL_RATIO);
  assert.ok(T.WORDS_SHARE_WATCH < T.WORDS_SHARE_WARN);
});

test('calibration constants frozen, positive, and internally consistent', () => {
  assert.ok(Object.isFrozen(C));
  assert.ok(C.WORD_ATOM_FIXED_BYTES > 0 && C.WORDS_KEY_OVERHEAD_BYTES > 0);
  assert.ok(C.DEFAULT_AVG_WORD_CHARS > 0 && C.DEFAULT_AVG_WORD_CHARS < 12);
  for (const kind of LIBRARY_KINDS) {
    assert.ok(C.LIBRARY_BYTES_PER_ENTRY[kind] > 0, `${kind} needs a per-entry constant`);
  }
  assert.ok(C.MACRO_BYTES_PER_ENTRY > 0 && C.BATCH_ROW_BYTES > 0);
  assert.equal(C.LIBRARY_ENVELOPE_BYTES, 60);
});

// ---------------------------------------------------------------------------
// 2. the estimators
// ---------------------------------------------------------------------------

test('estimateSnapshotBytes IS the store mechanism (JSON.stringify().length * 2), deterministic', () => {
  const p = { name: 't', tracks: [{ id: 't1', clips: [{ id: 'c1', start: 0 }] }], media: [] };
  assert.equal(estimateSnapshotBytes(p), JSON.stringify(p).length * 2);
  assert.equal(estimateSnapshotBytes(p), estimateSnapshotBytes(p), 'deterministic');
  assert.ok(Number.isInteger(estimateSnapshotBytes(p)));
  // Against the live store project: identical formula on the identical object.
  S.newProject();
  assert.equal(estimateSnapshotBytes(state.project), JSON.stringify(state.project).length * 2);
});

test('estimateSnapshotBytes / estimateSavePayloadBytes refuse non-objects loudly', () => {
  for (const bad of [null, undefined, 'str', 42, true, []]) {
    assert.throws(() => estimateSnapshotBytes(bad), TypeError);
    assert.throws(() => estimateSavePayloadBytes(bad), TypeError);
  }
});

test('estimateSavePayloadBytes mirrors timeline.js serializeProject (replacer + indent + utf8)', () => {
  const p = { name: 't', tracks: [{ id: 't1', clips: [{ id: 'c1', _thumbFailed: true, start: 0 }] }] };
  // The manual mirror of serializeProject(): pretty-printed envelope, _thumb*
  // keys stripped by the replacer, utf8 file bytes.
  const strip = (key, value) => (key === '_thumbImg' || key === '_thumbPending' || key === '_thumbFailed' ? undefined : value);
  const expected = new TextEncoder().encode(
    JSON.stringify({ format: 'novacut-project', version: 2, project: p }, strip, 2)
  ).length;
  assert.equal(estimateSavePayloadBytes(p), expected);
  // The scratch keys are stripped: with and without _thumbFailed -> equal.
  const clean = { name: 't', tracks: [{ id: 't1', clips: [{ id: 'c1', start: 0 }] }] };
  assert.equal(estimateSavePayloadBytes({ name: 't', tracks: [{ id: 't1', clips: [{ id: 'c1', start: 0, _thumbFailed: true }] }] }),
    estimateSavePayloadBytes(clean));
  assert.equal(estimateSavePayloadBytes(p), estimateSavePayloadBytes(p), 'deterministic');
});

// ---------------------------------------------------------------------------
// 3. the retention curves
// ---------------------------------------------------------------------------

test('safeUndoDepth: endpoints + binding cap (the min(60, floor(cap/entry)) mechanism)', () => {
  const cap = HISTORY_BYTE_CAP;
  // entry = cap -> depth 1 (the byte cap binds hard).
  const atCap = safeUndoDepth(cap);
  assert.equal(atCap.depth, 1);
  assert.equal(atCap.bindingCap, 'bytes');
  // entry = floor(cap/60) -> the full 60-step promise (the boundary: 60 x b == cap survives).
  const atSixtieth = safeUndoDepth(Math.floor(cap / 60));
  assert.equal(atSixtieth.depth, 60);
  assert.equal(atSixtieth.bindingCap, 'count');
  assert.equal(atSixtieth.depthLoss, 0);
  // one byte over the sixtieth -> 59 steps (the byte cap bites).
  const overSixtieth = safeUndoDepth(Math.floor(cap / 60) + 1);
  assert.equal(overSixtieth.depth, 59);
  assert.equal(overSixtieth.bindingCap, 'bytes');
  // entry > cap -> depth 1 via the store's length > 1 guard, flagged.
  const huge = safeUndoDepth(cap + 1);
  assert.equal(huge.depth, 1);
  assert.equal(huge.bindingCap, 'single-entry-exceeds-cap');
  // headroom arithmetic.
  assert.equal(huge.headroomBytes, cap - huge.depth * huge.entryBytes);
  // opts overrides.
  assert.equal(safeUndoDepth(1000, { capBytes: 6000, countCap: 10 }).depth, 6);
});

test('the curve helpers refuse structurally meaningless arguments loudly', () => {
  for (const bad of [-1, NaN, Infinity, -Infinity]) {
    assert.throws(() => safeUndoDepth(bad), /non-negative finite number/);
  }
  assert.throws(() => safeUndoDepth(100, { capBytes: 0 }), /positive finite/);
  assert.throws(() => safeUndoDepth(100, { countCap: 0 }), /positive integer/);
  for (const bad of [0, -3, 1.5, NaN, '60']) {
    assert.throws(() => projectSizeCeiling(bad), /positive integer/);
  }
  assert.throws(() => retentionCurvePoints({ depths: [0] }), /positive integer/);
});

test('projectSizeCeiling: depth 60 -> floor(cap/60), depth 1 -> cap, beyond-cap clamps', () => {
  const c60 = projectSizeCeiling(60);
  assert.equal(c60.maxEntryBytes, Math.floor(HISTORY_BYTE_CAP / 60));
  assert.equal(c60.clamped, false);
  // The floor is exact: d x floor(cap/d) <= cap < d x (floor(cap/d) + 1).
  assert.ok(60 * c60.maxEntryBytes <= HISTORY_BYTE_CAP);
  assert.ok(60 * (c60.maxEntryBytes + 1) > HISTORY_BYTE_CAP);
  assert.equal(projectSizeCeiling(1).maxEntryBytes, HISTORY_BYTE_CAP);
  const clamp = projectSizeCeiling(200);
  assert.equal(clamp.clamped, true);
  assert.equal(clamp.effectiveDepth, HISTORY_COUNT_CAP);
  assert.equal(clamp.maxEntryBytes, c60.maxEntryBytes);
  assert.match(clamp.note, /count cap/);
});

test('retentionCurvePoints: monotone non-increasing, endpoints, custom ladder, frozen', () => {
  const pts = retentionCurvePoints();
  assert.equal(pts.length, 10);
  assert.equal(pts[0].depth, 1);
  assert.equal(pts[0].maxEntryBytes, HISTORY_BYTE_CAP);
  assert.equal(pts[pts.length - 1].maxEntryBytes, Math.floor(HISTORY_BYTE_CAP / 60));
  for (let i = 1; i < pts.length; i++) {
    assert.ok(pts[i].maxEntryBytes <= pts[i - 1].maxEntryBytes, 'curve must be monotone');
    assert.ok(pts[i].depth > pts[i - 1].depth);
  }
  const custom = retentionCurvePoints({ depths: [3, 7] });
  assert.equal(custom.length, 2);
  assert.equal(custom[0].maxEntryBytes, Math.floor(HISTORY_BYTE_CAP / 3));
  assertDeepFrozen(pts);
  assert.deepEqual(retentionCurvePoints(), pts, 'deterministic');
});

// ---------------------------------------------------------------------------
// 4. THE S51 REGRESSION SCENARIO (the pinned incident, both sides)
// ---------------------------------------------------------------------------

test('S51 fixture reproduces the incident scale: ~4.75 MB/snapshot, 5.3x the S35 baseline, LINEAR total', () => {
  const fixture = buildS51Fixture();
  const snapBytes = estimateSnapshotBytes(fixture);
  const snapMB = snapBytes / MB;
  // store.test.mjs pins > 3 MB and the incident says ~4.75 MB.
  assert.ok(snapMB > 4.3 && snapMB < 5.2, `the word-timed fixture must be ~4.75 MB/snapshot (got ${snapMB.toFixed(3)})`);
  // The S35 baseline (same fixture minus words/overdubs) was ~0.9 MB.
  const baseBytes = estimateSnapshotBytes(stripToS35(fixture));
  const baseMB = baseBytes / MB;
  assert.ok(baseMB > 0.7 && baseMB < 1.1, `the S35 baseline must stay ~0.9 MB (got ${baseMB.toFixed(3)})`);
  const inflation = snapBytes / baseBytes;
  assert.ok(inflation > 4.5 && inflation < 6.5, `the phase-5 inflation must be ~5.3x (got ${inflation.toFixed(2)})`);
  // THE HONEST CURVE MODEL: total = depth x entryBytes is LINEAR in entry
  // size - the S51 data proves it (5.3x entry -> 5.3x total at fixed depth).
  const totalBase = baseBytes * HISTORY_COUNT_CAP;
  const totalSnap = snapBytes * HISTORY_COUNT_CAP;
  assert.ok(Math.abs(totalSnap / totalBase - inflation) / inflation < 0.02, 'total must scale linearly with entry size');
});

test('S51 @ the 96 MB cap: depth erodes to ~20 steps (critical) + the eroded recommendation', () => {
  const fixture = buildS51Fixture();
  const entryBytes = estimateSnapshotBytes(fixture);
  const report = memoryGuardReport({ project: fixture }, { capBytes: 96 * MB });
  const h = report.history;
  assert.equal(h.measured, true);
  // The incident: "the 96 MB BYTE cap bound at ~20 steps".
  const expectedDepth = Math.floor((96 * MB) / entryBytes);
  assert.equal(h.safeDepth, expectedDepth, 'depth must equal floor(cap/entry) - the cap-agnostic mechanism');
  assert.ok(h.safeDepth >= 18 && h.safeDepth <= 22, `the incident depth is ~20 (got ${h.safeDepth})`);
  assert.equal(h.countBinds, false);
  assert.equal(h.bindingCap, 'bytes');
  assert.equal(h.severity, 'critical', 'depth 20/60 is below the 50% band -> critical');
  // The recommendation is DATA: the GUI owns the trim action.
  const rec = report.recommendations.find((r) => r.id === 'undo-depth-eroded');
  assert.ok(rec, 'an eroded depth must recommend something');
  assert.equal(rec.suggestedDepth, h.safeDepth);
  assert.equal(rec.action, 'clear-undo-history');
  assert.ok(MEMORYGUARD_RECOMMENDATION_IDS.includes(rec.id));
  assert.equal(report.severity, 'critical');
});

test('S51 @ the 288 MB cap: the S51-follow restore - depth 60, count binds, ok', () => {
  const fixture = buildS51Fixture();
  const entryBytes = estimateSnapshotBytes(fixture);
  const h = historyBudget({ project: fixture });
  assert.equal(h.safeDepth, 60, 'the raised cap must restore the full 60-step promise');
  assert.equal(h.countBinds, true);
  assert.equal(h.bindingCap, 'count');
  assert.equal(h.depthLoss, 0);
  assert.equal(h.severity, 'ok', 'the count-cap-binds state is the promised healthy state');
  // 60 x 4.75 MB = 285 MB <= 288 MB: the full stack sits just under the cap.
  const fullMB = h.fullStackBytes / MB;
  assert.ok(fullMB > 250 && fullMB < 300, `the full stack must be ~285 MB (got ${fullMB.toFixed(1)})`);
  assert.ok(h.fullStackBytes <= HISTORY_BYTE_CAP, '60 entries must fit the 288 MB cap');
  assert.ok(h.fillRatio > 0.95 && h.fillRatio <= 1.0, `the fill ratio must be ~0.99 (got ${h.fillRatio.toFixed(4)})`);
  assert.match(h.detail, /count cap binds/);
});

test('word-timings: the S51 inflation path - exact layer, structural model within +/-15%, share ~81% -> warn', () => {
  const fixture = buildS51Fixture();
  const snapBytes = estimateSnapshotBytes(fixture);
  const exact = estimateWordTimingsBytes(fixture.subtitles);
  // Manual re-computation (error bound zero against the serialization).
  let manual = 0;
  for (const cue of fixture.subtitles) manual += JSON.stringify(cue.words).length * 2 + 18;
  assert.equal(exact, manual);
  const wordsMB = exact / MB;
  assert.ok(wordsMB > 3.5 && wordsMB < 4.2, `the words layer must be ~3.85 MB (got ${wordsMB.toFixed(3)})`);
  // 42,000 atoms (3000 cues x 14 tokens).
  const sig = wordTimingsSignal({ cues: fixture.subtitles }, { snapshotBytes: snapBytes });
  assert.equal(sig.wordCount, 42000);
  assert.equal(sig.cueCount, 3000);
  assert.equal(sig.basis, 'exact');
  assert.equal(sig.measured, false, 'the honest label: estimated, not measured');
  assert.equal(sig.measurement, 'estimated');
  // The structural model (counts only) must land within +/-15% of the exact.
  const structural = wordTimingsSignal({ wordTimings: { cueCount: 3000, wordsPerCue: 14 } });
  const err = Math.abs(structural.bytes - exact) / exact;
  assert.ok(err < 0.15, `the structural estimate must be within +/-15% (got ${(err * 100).toFixed(1)}%)`);
  assert.equal(structural.basis, 'estimated-structural');
  // The share bands: the S51 fixture ran ~81% -> warn (>= 75% share).
  assert.ok(sig.shareOfSnapshot > 0.7 && sig.shareOfSnapshot < 0.9, `the words share must be ~0.81 (got ${sig.shareOfSnapshot.toFixed(3)})`);
  assert.equal(sig.severity, 'warn');
  // Heaviest-cue data seam for the S87-B GUI (top 10, deterministic).
  assert.equal(sig.heaviestCues.length, 10);
  assert.ok(sig.heaviestCues[0].bytes >= sig.heaviestCues[9].bytes);
  assert.deepEqual(wordTimingsSignal({ cues: fixture.subtitles }, { snapshotBytes: snapBytes }), sig, 'deterministic');
});

test('autosave signal: exact save-payload mirror on the fixture + band boundaries (>= semantics)', () => {
  const fixture = buildS51Fixture();
  const sig = autosaveSignal({ project: fixture });
  assert.equal(sig.bytes, estimateSavePayloadBytes(fixture), 'the signal must ride the exact save-payload mirror');
  assert.equal(sig.unit, 'utf8');
  assert.equal(sig.measurement, 'estimated');
  assert.equal(sig.measured, false);
  // The fixture's autosave file is ~5.2 MB utf8 -> watch (>= the 5 MB bar).
  assert.ok(sig.bytes > 4.5 * MB && sig.bytes < 6.5 * MB);
  assert.equal(sig.severity, 'watch');
  // Band boundaries: a value exactly on a bar takes the higher band.
  assert.equal(autosaveSignal({ autosaveBytes: T.AUTOSAVE_WATCH_BYTES - 1 }).severity, 'ok');
  assert.equal(autosaveSignal({ autosaveBytes: T.AUTOSAVE_WATCH_BYTES }).severity, 'watch');
  assert.equal(autosaveSignal({ autosaveBytes: T.AUTOSAVE_WARN_BYTES }).severity, 'warn');
  assert.equal(autosaveSignal({ autosaveBytes: T.AUTOSAVE_CRITICAL_BYTES }).severity, 'critical');
  // Caller-provided bytes are labeled as such.
  const caller = autosaveSignal({ autosaveBytes: 1234 });
  assert.equal(caller.measurement, 'caller-provided');
  assert.equal(caller.measured, true);
  assert.equal(caller.bytes, 1234);
});

// ---------------------------------------------------------------------------
// 5. the pressure-signal bands
// ---------------------------------------------------------------------------

test('word-timings severity bands: absolute ladder + the share gate', () => {
  // Exact atom arithmetic ({ word, start, end } atoms of 10 chars, 20/cue =
  // 1959 B/cue incl. the comma + key overhead): 600 cues = 1.13 MB (watch),
  // 2200 = 4.15 MB (warn), 9000 = 16.8 MB (critical).
  assert.equal(wordTimingsSignal({ cues: makeCues(10, 5) }).severity, 'ok');
  assert.equal(wordTimingsSignal({ cues: makeCues(600, 20) }).severity, 'watch');
  assert.equal(wordTimingsSignal({ cues: makeCues(2200, 20) }).severity, 'warn');
  assert.equal(wordTimingsSignal({ cues: makeCues(9000, 20) }).severity, 'critical');
  // The share bands only escalate PAST the absolute floor: a tiny project
  // with a huge words share stays ok.
  const tiny = wordTimingsSignal({ cues: makeCues(100, 20) }, { snapshotBytes: 200 * 1024 });
  assert.ok(tiny.shareOfSnapshot > 0.9);
  assert.equal(tiny.severity, 'ok', 'the absolute gate must hold share-only pressure down');
  // Past the floor, share >= 75% escalates to warn (1.13 MB / 1.5 MB = 0.78).
  const shared = wordTimingsSignal({ cues: makeCues(600, 20) }, { snapshotBytes: 1.5e6 });
  assert.ok(shared.shareOfSnapshot >= T.WORDS_SHARE_WARN);
  assert.equal(shared.severity, 'warn');
  // A structural estimate with junk counts degrades to not-measured + warning.
  const junk = wordTimingsSignal({ wordTimings: { cueCount: 'abc', wordsPerCue: 5 } });
  assert.equal(junk.bytes, null);
  assert.ok(junk.warnings.some((w) => w.includes('cueCount')));
});

test('word-timings: MAX_WORDS_PER_CUE violations surface as warnings (junk tolerance)', () => {
  const cues = makeCues(3, MAX_WORDS_PER_CUE + 50); // 250 atoms/cue
  const sig = wordTimingsSignal({ cues });
  assert.ok(sig.warnings.some((w) => w.includes('MAX_WORDS_PER_CUE')), 'over-cap cues must warn');
  assert.equal(sig.wordCount, 3 * (MAX_WORDS_PER_CUE + 50), 'the estimate measures what is on disk');
});

test('library signal: exact doc path, count path, cap + junk warnings', () => {
  const doc = {
    format: 'novacut-look-library', version: 1,
    looks: Array.from({ length: 10 }, (_, i) => ({ id: 'look' + i, name: 'Look ' + i }))
  };
  const exact = librarySignal({ looks: doc });
  assert.equal(exact.perLibrary[0].bytes, new TextEncoder().encode(JSON.stringify(doc)).length);
  assert.equal(exact.perLibrary[0].basis, 'exact');
  assert.equal(exact.perLibrary[0].measurement, 'estimated');
  assert.equal(exact.perLibrary[0].measured, false);
  // The count path: envelope + count x per-entry constant, labeled estimated.
  const counted = librarySignal({ looks: 64 });
  assert.equal(counted.perLibrary[0].bytes, C.LIBRARY_ENVELOPE_BYTES + 64 * C.LIBRARY_BYTES_PER_ENTRY.looks);
  assert.equal(counted.perLibrary[0].basis, 'estimated');
  // Count beyond the mirrored cap -> warning (the estimate still measures).
  const overCap = librarySignal({ textTemplates: 100 });
  assert.ok(overCap.warnings.some((w) => w.includes('exceeds the mirrored entry cap')));
  // Doc entry id beyond the engine cap -> warning (the engine truncates at normalize).
  const longId = { format: 'novacut-look-library', version: 1, looks: [{ id: 'x'.repeat(81), name: 'ok' }] };
  const idWarn = librarySignal({ looks: longId });
  assert.ok(idWarn.warnings.some((w) => w.includes('exceeds 80 chars')));
  // Unknown kind + junk values degrade with warnings, never throw.
  const junk = librarySignal({ bogus: 5, looks: 'nope', luts: null });
  assert.ok(junk.warnings.some((w) => w.includes('unknown library kind "bogus"')));
  assert.ok(junk.warnings.some((w) => w.includes('"looks"')));
  assert.equal(junk.perLibrary.length, 0);
  // Non-object input -> not measured.
  const none = librarySignal(null);
  assert.equal(none.totalBytes, null);
  assert.equal(none.severity, 'ok');
});

test('library signal severity bands (count path, >= semantics)', () => {
  const per = C.LIBRARY_BYTES_PER_ENTRY.textTemplates;
  // watch: >= 512 KB; warn: >= 5 MB; critical: >= 25 MB.
  const countFor = (bytes) => Math.ceil((bytes - C.LIBRARY_ENVELOPE_BYTES) / per);
  assert.equal(librarySignal({ textTemplates: countFor(T.LIBRARY_WATCH_BYTES) }).perLibrary[0].severity, 'watch');
  assert.equal(librarySignal({ textTemplates: countFor(T.LIBRARY_WARN_BYTES) }).perLibrary[0].severity, 'warn');
  assert.equal(librarySignal({ textTemplates: countFor(T.LIBRARY_CRITICAL_BYTES) }).perLibrary[0].severity, 'critical');
  assert.equal(librarySignal({ textTemplates: 64 }).severity, 'ok', 'a normal library is an order of magnitude below the watch bar');
});

test('artifacts signal: macros + batch rows + queue bytes compose with cap warnings', () => {
  const small = artifactsSignal({ macros: 8, batchRows: 100 });
  assert.equal(small.bytes, C.MACRO_ENVELOPE_BYTES + 8 * C.MACRO_BYTES_PER_ENTRY + 100 * C.BATCH_ROW_BYTES);
  assert.equal(small.severity, 'ok');
  // The queue key over its mirrored cap -> warning; the rows over BATCH_LIMITS
  // -> warning; both estimates still measure what is on disk.
  const over = artifactsSignal({ macros: 2000, batchRows: 6000, exportQueueBytes: 300 * 1024 });
  assert.ok(over.warnings.some((w) => w.includes('MACROS_MAX') || w.includes('mirrored cap')));
  assert.ok(over.warnings.some((w) => w.includes('BATCH_LIMITS.rows')));
  assert.ok(over.warnings.some((w) => w.includes('exportQueue')));
  assert.equal(over.macrosCount, 2000);
  // Bands: ~1.39 MB -> watch; a huge batch -> critical.
  const watch = artifactsSignal({ macros: 64, batchRows: 5000, exportQueueBytes: 256 * 1024 });
  assert.ok(watch.bytes > T.ARTIFACTS_WATCH_BYTES && watch.bytes < T.ARTIFACTS_WARN_BYTES);
  assert.equal(watch.severity, 'watch');
  assert.equal(artifactsSignal({ batchRows: 42000 }).severity, 'critical'); // 8.4 MB >= the 8 MiB bar
  // Doc path: exact serialization of the doc the caller hands in.
  const doc = { version: 1, macros: [{ name: 'm', ops: [] }] };
  const exact = artifactsSignal({ macros: doc });
  assert.equal(exact.macrosBytes, new TextEncoder().encode(JSON.stringify(doc)).length);
  assert.equal(exact.macrosCount, 1);
  // Junk -> not measured, never throws.
  const junk = artifactsSignal({ macros: 'x', batchRows: -1 });
  assert.equal(junk.bytes, null);
  assert.ok(junk.warnings.length >= 2);
});

// ---------------------------------------------------------------------------
// 6. the history budget (actual-stack paths + bands)
// ---------------------------------------------------------------------------

test('historyBudget: actual bytes path - fill-ratio bands (0.75 watch / 0.9 warn / 1.0 critical)', () => {
  const base = { snapshotBytes: 100 * 1024 }; // a small project: the count cap binds
  const watch = historyBudget({ ...base, history: { count: 60, bytes: Math.floor(0.8 * HISTORY_BYTE_CAP) } });
  assert.equal(watch.severity, 'watch');
  const warn = historyBudget({ ...base, history: { count: 60, bytes: Math.floor(0.95 * HISTORY_BYTE_CAP) } });
  assert.equal(warn.severity, 'warn');
  const crit = historyBudget({ ...base, history: { count: 60, bytes: HISTORY_BYTE_CAP } });
  assert.equal(crit.severity, 'critical', 'ratio >= 1.0 is ACTIVE trimming');
  // The recommended trim depth is floor(cap/entry) - data for the GUI.
  const rec = memoryGuardRecommendations(crit, []);
  assert.ok(rec.some((r) => r.id === 'history-cap-binding'));
  // Projection-only reports never escalate on ratio: the fill data rides, the
  // severity does not (the S51-follow healthy state must read ok).
  const proj = historyBudget(base);
  assert.equal(proj.severity, 'ok');
  assert.equal(proj.actual, null);
  // The projection rides the full-stack cost: 60 x 100 KB = ~2% of the cap.
  assert.ok(proj.fillRatio > 0.02 && proj.fillRatio < 0.03);
  assert.equal(proj.fullStackBytes, 60 * 100 * 1024);
});

test('historyBudget: entrySizes sum (total = SUM of entries) + junk entries skipped', () => {
  const sizes = Array.from({ length: 60 }, () => 5 * MB); // 300 MB total
  const h = historyBudget({ snapshotBytes: 100 * 1024, history: { entrySizes: sizes } });
  assert.equal(h.actual.bytes, 60 * 5 * MB);
  assert.equal(h.actual.count, 60);
  assert.equal(h.severity, 'critical');
  // Junk entries: skipped with a warning; the sum covers the finite ones.
  const junk = historyBudget({ snapshotBytes: 100 * 1024, history: { entrySizes: ['x', 1000, null, -5, 2000] } });
  assert.equal(junk.actual.bytes, 3000);
  assert.equal(junk.actual.count, 2);
  assert.ok(junk.warnings.some((w) => w.includes('junk')));
});

test('historyBudget: a single entry over the cap forces depth 1 + critical', () => {
  const h = historyBudget({ snapshotBytes: HISTORY_BYTE_CAP + 1 });
  assert.equal(h.safeDepth, 1);
  assert.equal(h.bindingCap, 'single-entry-exceeds-cap');
  assert.equal(h.severity, 'critical');
  assert.equal(h.depthLoss, HISTORY_COUNT_CAP - 1);
});

test('historyBudget junk tolerance: never throws, degrades to not-measured + warnings', () => {
  const cases = [
    'str',
    { project: 'str' },
    { snapshotBytes: -5 },
    { snapshotBytes: 'abc', project: null }
  ];
  for (const input of cases) {
    const h = historyBudget(input);
    assert.equal(h.measured, false);
    assert.equal(h.severity, 'ok');
    assert.ok(h.warnings.length > 0, 'every degradation must leave a trace in the warnings channel');
  }
  // A junk history field degrades the ACTUAL path but the projection still
  // measures (the project is fine) - with a warning.
  const hHistory = historyBudget({ project: { name: 'x' }, history: 'nope' });
  assert.equal(hHistory.measured, true);
  assert.equal(hHistory.actual, null);
  assert.ok(hHistory.warnings.some((w) => w.includes('history is not an object')));
  // Junk opts degrade to the mirrors with a warning (the report never throws).
  const h2 = historyBudget({ snapshotBytes: 1000 }, { capBytes: -1, countCap: 0 });
  assert.equal(h2.capBytes, HISTORY_BYTE_CAP);
  assert.equal(h2.countCap, HISTORY_COUNT_CAP);
  assert.ok(h2.warnings.length >= 2);
});

// ---------------------------------------------------------------------------
// 7. the composed report
// ---------------------------------------------------------------------------

test('report composition: fixed signal order, worst-severity rollup, ceiling + curve', () => {
  const fixture = buildS51Fixture();
  const report = memoryGuardReport({
    project: fixture,
    libraries: { looks: 64 },
    artifacts: { macros: 64, batchRows: 100 },
    targetDepth: 30
  });
  assert.equal(report.version, MEMORYGUARD_VERSION);
  assert.deepEqual(report.caps, { countCap: HISTORY_COUNT_CAP, capBytes: HISTORY_BYTE_CAP });
  assert.deepEqual(report.signals.map((s) => s.id), ['autosave', 'libraries', 'word-timings', 'artifacts'], 'FIXED order');
  // The fixture: autosave watch (~5.2 MB), word-timings warn (share ~0.81),
  // history ok (count binds), libraries/artifacts ok -> report severity warn.
  assert.equal(report.severity, 'warn');
  assert.equal(report.history.severity, 'ok');
  assert.equal(report.retention.safeDepth, 60);
  assert.equal(report.retention.ceiling.maxEntryBytes, Math.floor(HISTORY_BYTE_CAP / 30));
  assert.equal(report.retention.ceiling.targetDepth, 30);
  assert.equal(report.retention.curve.length, 10);
  // The word-timings recommendation carries the heaviest-cue data seam.
  const rec = report.recommendations.find((r) => r.id === 'word-timings-heavy');
  assert.ok(rec);
  assert.ok(rec.cueIds.length > 0 && rec.cueIds.length <= 10);
  assertDeepFrozen(report);
});

test('report determinism + frozen-input purity: same input -> deep-equal frozen output', () => {
  const fixture = buildS51Fixture();
  deepFreezeAll(fixture);
  const before = deepClone(fixture);
  const input = Object.freeze({ project: fixture, libraries: Object.freeze({ looks: Object.freeze(12) }) });
  const r1 = memoryGuardReport(input);
  const r2 = memoryGuardReport(input);
  assert.deepEqual(r1, r2, 'the same input must yield a deep-equal result');
  assert.deepEqual(fixture, before, 'a frozen input must never be mutated');
  assertDeepFrozen(r1);
});

test('report junk tolerance: never throws on junk input or junk opts', () => {
  for (const junk of [null, undefined, 42, 'str', [], true]) {
    const report = memoryGuardReport(junk);
    assert.equal(report.severity, 'ok');
    assert.equal(report.history.measured, false);
    for (const s of report.signals) assert.equal(s.severity, 'ok');
    assert.ok(report.warnings.length > 0, 'junk must leave a trace in the warnings channel');
  }
  const report = memoryGuardReport({ project: { name: 'x' } }, 'not an object');
  assert.equal(report.caps.capBytes, HISTORY_BYTE_CAP);
  assert.ok(report.warnings.some((w) => w.includes('opts')));
  // A junk targetDepth degrades to a warning, not a throw.
  const badDepth = memoryGuardReport({ project: { name: 'x' }, targetDepth: 0 });
  assert.equal(badDepth.retention.ceiling, null);
  assert.ok(badDepth.warnings.some((w) => w.includes('ceiling')));
});

test('warnings channel caps at 100 with the suppressed-summary line', () => {
  const libraries = {};
  for (let i = 0; i < 150; i++) libraries['bogus' + i] = 1; // 150 unknown-kind warnings
  const sig = librarySignal(libraries);
  assert.equal(sig.warnings.length, 101); // 100 + the suppression line
  assert.equal(sig.warnings[100], 'Further warnings suppressed.');
  assert.equal(sig.warnings[0].includes('bogus0'), true);
});

test('recommendations are closed-set data; the engine never trims anything', () => {
  const fixture = buildS51Fixture();
  const before = JSON.stringify(fixture);
  const report = memoryGuardReport({ project: fixture }, { capBytes: 96 * MB });
  for (const r of report.recommendations) {
    assert.ok(MEMORYGUARD_RECOMMENDATION_IDS.includes(r.id), `unknown recommendation id ${r.id}`);
    assert.ok(MEMORYGUARD_SEVERITIES.includes(r.severity));
    assert.ok(typeof r.action === 'string' && r.action.length > 0);
    assert.ok(typeof r.detail === 'string' && r.detail.length > 0);
    assert.equal(r.basis, 'estimated');
    assert.ok(Object.isFrozen(r));
  }
  // The engine owns NO trim action: the only history-ish actions are the
  // user-confirmed clear and the depth guidance.
  for (const r of report.recommendations) {
    assert.ok(['clear-undo-history', 'trim-history-depth', 'reduce-word-timings',
      'review-project-size', 'trim-library', 'review-session-prefs'].includes(r.action));
  }
  assert.equal(JSON.stringify(fixture), before, 'the engine must never mutate the project');
  // An ok-state report recommends nothing.
  const ok = memoryGuardReport({ project: { name: 'tiny', tracks: [], media: [], subtitles: [] } });
  assert.equal(ok.severity, 'ok');
  assert.deepEqual(ok.recommendations, []);
});