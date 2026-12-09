// tests/shortspipeline.test.mjs - unit tests for the Repurposing Pipeline 2.0
// engine (renderer/js/shortspipeline.js, Sprint 24A / task-51). Fully hermetic:
// small synthetic projects built inline, no ffmpeg, no DOM, no files touched.
// NEW file (documented choice): the engine is a new module, so its tests are
// new too; tests/highlights.test.mjs stays pinned to the frozen S7 contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const SP = await core('shortspipeline');
const {
  SHORT_PIPELINE_DEFAULTS, SHORT_REFIT_IDS, buildShortExportPlan, planShortsBatch
} = SP;

// ---------- inline fixtures ----------

const srcClip = (id, extra = {}) => ({
  id, mediaId: 'm1', start: 0, duration: 10, inPoint: 0, speed: 1,
  volume: 1, opacity: 1, muted: false, fit: 'contain',
  transform: { x: 0, y: 0, scale: 1, rotation: 0 }, ...extra
});

const proj = (clips, extra = {}) => ({
  name: 't', width: 1920, height: 1080, fps: 30,
  tracks: [{ id: 't1', kind: 'video', name: 'V1', clips }],
  media: [], ...extra
});

const shortOf = (over = {}) => ({
  start: 2, end: 8, duration: 6, score: 12, reasons: [], suggestedTitle: 'Hook Time',
  clips: [
    { clipId: 'c1', mediaId: 'm1', start: 2, end: 8, inPoint: 2 }
  ],
  ...over
});

const deep = (x) => JSON.parse(JSON.stringify(x));

// ---------- defaults contract ----------

test('SHORT_PIPELINE_DEFAULTS + SHORT_REFIT_IDS match the frozen contract', () => {
  assert.equal(SHORT_PIPELINE_DEFAULTS.width, 1080);
  assert.equal(SHORT_PIPELINE_DEFAULTS.height, 1920);
  assert.equal(SHORT_PIPELINE_DEFAULTS.fps, 30);
  assert.equal(SHORT_PIPELINE_DEFAULTS.style, 'punchy');
  assert.equal(SHORT_PIPELINE_DEFAULTS.fit, 'blur');
  assert.deepEqual(SHORT_REFIT_IDS, ['blur', 'cover']);
});

// ---------- buildShortExportPlan: fit modes ----------

test('fit defaults to blur when the project aspect differs from the target', () => {
  // 16:9 project -> 9:16 target: reframe needed, no-crop blur is the default
  const p = proj([srcClip('c1')]);
  const r = buildShortExportPlan(shortOf(), p);
  assert.equal(r.clips.length, 1);
  assert.equal(r.clips[0].fit, 'blur');
  assert.deepEqual(r.warnings, []);
});

test('opts.fit cover overrides the default; invalid fit warns and falls back', () => {
  const p = proj([srcClip('c1')]);
  const cover = buildShortExportPlan(shortOf(), p, { fit: 'cover' });
  assert.equal(cover.clips[0].fit, 'cover');
  assert.deepEqual(cover.warnings, []);
  const bad = buildShortExportPlan(shortOf(), p, { fit: 'stretch' });
  assert.equal(bad.clips[0].fit, 'blur', 'invalid fit falls back to the default reframe mode');
  assert.ok(bad.warnings.some(w => w.includes('invalid fit')), `warning expected, got ${JSON.stringify(bad.warnings)}`);
});

test('matching aspects keep the source clip fit (no reframe)', () => {
  // 9:16 project -> 9:16 target: nothing to reframe; source fit rides along
  const p = proj([srcClip('c1', { fit: 'cover' })], { width: 1080, height: 1920 });
  const r = buildShortExportPlan(shortOf(), p);
  assert.equal(r.clips[0].fit, 'cover');
  // an opts.fit override still wins even when aspects match
  const r2 = buildShortExportPlan(shortOf(), p, { fit: 'blur' });
  assert.equal(r2.clips[0].fit, 'blur');
});

test('unknown project aspect is treated as differing (conservative blur)', () => {
  const p = { tracks: [{ id: 't1', kind: 'video', clips: [srcClip('c1')] }] }; // no width/height
  const r = buildShortExportPlan(shortOf(), p);
  assert.equal(r.clips[0].fit, 'blur');
});

// ---------- buildShortExportPlan: clip math + transform ----------

test('clip entries pass start/duration/inPoint through and copy the source transform', () => {
  const p = proj([srcClip('c1', { transform: { x: 5, y: 6, scale: 1.2, rotation: 0 } })]);
  const r = buildShortExportPlan(shortOf(), p);
  const c = r.clips[0];
  assert.equal(c.clipId, 'c1');
  assert.equal(c.start, 2);
  assert.equal(c.duration, 6); // end - start
  assert.equal(c.inPoint, 2);
  assert.deepEqual(c.transform, { x: 5, y: 6, scale: 1.2, rotation: 0 });
});

test('missing source clip still yields the entry with a warning, no transform', () => {
  const p = proj([]);
  const r = buildShortExportPlan(shortOf(), p);
  assert.equal(r.clips.length, 1);
  assert.equal(r.clips[0].fit, 'blur');
  assert.ok(!('transform' in r.clips[0]), 'no transform to copy when the source clip is missing');
  assert.ok(r.warnings.some(w => w.includes('not found')), `warning expected, got ${JSON.stringify(r.warnings)}`);
});

test('multiple sub-ranges map 1:1 in order', () => {
  const p = proj([srcClip('c1'), srcClip('c2', { start: 10 })]);
  const s = shortOf({
    clips: [
      { clipId: 'c1', mediaId: 'm1', start: 2, end: 5, inPoint: 2 },
      { clipId: 'c2', mediaId: 'm1', start: 5, end: 9, inPoint: 0 }
    ]
  });
  const r = buildShortExportPlan(s, p);
  assert.equal(r.clips.length, 2);
  assert.equal(r.clips[0].clipId, 'c1');
  assert.equal(r.clips[0].duration, 3);
  assert.equal(r.clips[1].clipId, 'c2');
  assert.equal(r.clips[1].duration, 4);
  assert.equal(r.clips[1].inPoint, 0);
});

// ---------- buildShortExportPlan: caption style + export spec ----------

test('captionStyle is a punchy style-id reference by default', () => {
  const r = buildShortExportPlan(shortOf(), proj([srcClip('c1')]));
  assert.equal(r.captionStyle, 'punchy');
});

test('unknown caption style falls back to punchy with a warning; known styles pass', () => {
  const p = proj([srcClip('c1')]);
  const bad = buildShortExportPlan(shortOf(), p, { style: 'neon' });
  assert.equal(bad.captionStyle, 'punchy');
  assert.ok(bad.warnings.some(w => w.includes('unknown caption style')), JSON.stringify(bad.warnings));
  const ok = buildShortExportPlan(shortOf(), p, { style: 'bubble' });
  assert.equal(ok.captionStyle, 'bubble');
  assert.deepEqual(ok.warnings, []);
});

test('exportSpec shape: slug target name, dimensions, fps, codec auto', () => {
  const r = buildShortExportPlan(shortOf(), proj([srcClip('c1')]));
  assert.deepEqual(r.exportSpec, {
    targetName: 'hook-time', width: 1080, height: 1920, fps: 30, codec: 'auto'
  });
});

test('targetName slug rules: punctuation collapse, caps, empty/CJK degenerate', () => {
  const p = proj([srcClip('c1')]);
  const cases = [
    ['Hook! Wait for it → post', 'hook-wait-for-it-post'],
    ['  SPaced   out  ', 'spaced-out'],
    ['a'.repeat(80), 'a'.repeat(48)],
    ['', 'short'],
    [null, 'short'],
    ['高光时刻', 'short'] // CJK-only titles have no ascii slug; deterministic fallback
  ];
  for (const [title, expected] of cases) {
    const r = buildShortExportPlan(shortOf({ suggestedTitle: title }), p);
    assert.equal(r.exportSpec.targetName, expected, `title ${JSON.stringify(title)}`);
  }
});

test('junk dimensions fall back to defaults with warnings', () => {
  const r = buildShortExportPlan(shortOf(), proj([srcClip('c1')]), { width: 0, height: -5, fps: 'fast' });
  assert.equal(r.exportSpec.width, 1080);
  assert.equal(r.exportSpec.height, 1920);
  assert.equal(r.exportSpec.fps, 30);
  assert.equal(r.warnings.length, 3);
});

// ---------- buildShortExportPlan: junk tolerance + purity ----------

test('junk shorts and projects degrade to empty plans with warnings, never throw', () => {
  const p = proj([srcClip('c1')]);
  for (const junk of [null, undefined, {}, { clips: null }, { clips: [null, 5, 'x'] }, shortOf({ clips: [] })]) {
    const r = buildShortExportPlan(junk, p);
    assert.ok(Array.isArray(r.clips), `clips must stay an array for ${JSON.stringify(junk)}`);
    assert.ok(Array.isArray(r.warnings));
    assert.equal(typeof r.captionStyle, 'string');
    assert.equal(typeof r.exportSpec.targetName, 'string');
  }
  // project junk: no throw, blur default, no transform inheritance
  const r = buildShortExportPlan(shortOf(), null);
  assert.equal(r.clips[0].fit, 'blur');
  assert.ok(!('transform' in r.clips[0]));
});

test('invalid sub-range spans are skipped with a warning', () => {
  const p = proj([srcClip('c1')]);
  const s = shortOf({
    clips: [
      { clipId: 'c1', start: 5, end: 5, inPoint: 0 },  // zero span -> skipped
      { clipId: 'c1', start: 'x', end: 8, inPoint: 0 }, // NaN start -> skipped
      { clipId: '', start: 1, end: 2, inPoint: 0 },    // no clipId -> skipped
      { clipId: 'c1', start: 1, end: 4, inPoint: 1 }   // valid
    ]
  });
  const r = buildShortExportPlan(s, p);
  assert.equal(r.clips.length, 1);
  assert.equal(r.clips[0].start, 1);
  assert.equal(r.clips[0].duration, 3);
  assert.equal(r.warnings.length, 3);
});

test('purity: inputs are never mutated', () => {
  const p = proj([srcClip('c1', { transform: { x: 1, y: 2, scale: 1, rotation: 0 } })]);
  const s = shortOf();
  const pBefore = deep(p);
  const sBefore = deep(s);
  buildShortExportPlan(s, p, { fit: 'cover' });
  assert.deepEqual(p, pBefore, 'project mutated');
  assert.deepEqual(s, sBefore, 'short mutated');
  // the returned transform must be a copy, not the source object
  const r = buildShortExportPlan(s, p);
  r.clips[0].transform.x = 99;
  assert.equal(p.tracks[0].clips[0].transform.x, 1, 'returned transform aliases the source clip');
});

test('determinism: identical inputs produce identical output', () => {
  const p = proj([srcClip('c1'), srcClip('c2', { start: 10, fit: 'cover' })]);
  const s = shortOf({
    clips: [
      { clipId: 'c1', mediaId: 'm1', start: 2, end: 8, inPoint: 2 },
      { clipId: 'c2', mediaId: 'm1', start: 9, end: 12, inPoint: 1 }
    ]
  });
  const a = buildShortExportPlan(s, p, { style: 'bold' });
  const b = buildShortExportPlan(s, p, { style: 'bold' });
  assert.deepEqual(a, b);
});

// ---------- planShortsBatch ----------

const batchPlan = () => ({
  shorts: [
    { start: 20, end: 30, duration: 10, score: 9, suggestedTitle: 'Second', clips: [{ clipId: 'c1', mediaId: 'm1', start: 20, end: 30, inPoint: 0 }] },
    { start: 0, end: 10, duration: 10, score: 15, suggestedTitle: 'First', clips: [{ clipId: 'c1', mediaId: 'm1', start: 0, end: 10, inPoint: 0 }] },
    { start: 10, end: 20, duration: 10, score: 15, suggestedTitle: 'Third', clips: [{ clipId: 'c1', mediaId: 'm1', start: 10, end: 20, inPoint: 0 }] }
  ],
  warnings: []
});

test('planShortsBatch: default order is score desc, ties by start asc (plan order preserved)', () => {
  const p = proj([srcClip('c1')]);
  const r = planShortsBatch(batchPlan(), { project: p });
  assert.equal(r.jobs.length, 3);
  // scores: 15 (start 0), 15 (start 10), 9 (start 20)
  assert.deepEqual(r.jobs.map(j => j.suggestedTitle), ['First', 'Third', 'Second']);
  assert.deepEqual(r.jobs.map(j => j.order), [0, 1, 2]);
  assert.deepEqual(r.jobs.map(j => j.planIndex), [1, 2, 0]); // original plan positions
  assert.deepEqual(r.warnings, []);
});

test('planShortsBatch: order start sorts chronologically', () => {
  const p = proj([srcClip('c1')]);
  const r = planShortsBatch(batchPlan(), { project: p, order: 'start' });
  assert.deepEqual(r.jobs.map(j => j.start), [0, 10, 20]);
  assert.deepEqual(r.jobs.map(j => j.order), [0, 1, 2]);
});

test('planShortsBatch: job shape carries the full export plan', () => {
  const p = proj([srcClip('c1')]);
  const r = planShortsBatch(batchPlan(), { project: p });
  const j = r.jobs[0];
  assert.equal(j.targetName, 'first');
  assert.equal(j.score, 15);
  assert.equal(j.duration, 10);
  assert.equal(j.captionStyle, 'punchy');
  assert.deepEqual(j.exportSpec, { targetName: 'first', width: 1080, height: 1920, fps: 30, codec: 'auto' });
  assert.equal(j.clips.length, 1);
  assert.equal(j.clips[0].fit, 'blur'); // 16:9 project -> 9:16 target
  assert.ok(Array.isArray(j.warnings));
});

test('planShortsBatch: empty / junk plans yield empty job lists with a warning', () => {
  for (const junk of [null, undefined, {}, { shorts: null }, { shorts: [] }]) {
    const r = planShortsBatch(junk);
    assert.deepEqual(r.jobs, []);
    assert.ok(r.warnings.some(w => w.includes('empty')), JSON.stringify(r.warnings));
  }
  // junk shorts inside a plan still produce jobs (degenerate but shaped)
  const r = planShortsBatch({ shorts: [null, { score: 'x', clips: [] }] });
  assert.equal(r.jobs.length, 2);
  assert.equal(r.jobs[0].score, 0); // NaN score normalizes to 0
});

test('planShortsBatch: purity + determinism', () => {
  const p = proj([srcClip('c1')]);
  const plan = batchPlan();
  const planBefore = deep(plan);
  const pBefore = deep(p);
  const a = planShortsBatch(plan, { project: p, order: 'start' });
  const b = planShortsBatch(plan, { project: p, order: 'start' });
  assert.deepEqual(plan, planBefore, 'plan mutated');
  assert.deepEqual(p, pBefore, 'project mutated');
  assert.deepEqual(a, b);
});

test('planShortsBatch: opts flow through to buildShortExportPlan', () => {
  const p = proj([srcClip('c1')]);
  const r = planShortsBatch(batchPlan(), { project: p, fit: 'cover', style: 'bubble', width: 720, height: 1280, fps: 60 });
  for (const j of r.jobs) {
    assert.equal(j.clips[0].fit, 'cover');
    assert.equal(j.captionStyle, 'bubble');
    assert.deepEqual(j.exportSpec, { targetName: j.targetName, width: 720, height: 1280, fps: 60, codec: 'auto' });
  }
});