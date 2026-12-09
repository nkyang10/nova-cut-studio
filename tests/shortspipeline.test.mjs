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

// ============================================================================
// SPRINT 24B (task-53) - the pure GUI-support helpers appended to the engine.
// Same hermetic contract: inline fixtures, no DOM, no files, no ffmpeg.
// ============================================================================

const { shortReframeDefault, prepareShortItems, shortsBatchPaths, shortJobToQueueSpec } = SP;

// ---------- shortReframeDefault ----------

test('S24B shortReframeDefault: differing aspects default to blur (differs)', () => {
  const r = shortReframeDefault(proj([srcClip('c1')]), 1080, 1920); // 16:9 -> 9:16
  assert.equal(r.differs, true);
  assert.equal(r.fit, 'blur');
  assert.equal(r.reason, 'differs');
});

test('S24B shortReframeDefault: matching aspects keep the source fit (null)', () => {
  const p = proj([srcClip('c1')], { width: 1080, height: 1920 });
  const r = shortReframeDefault(p, 1080, 1920);
  assert.equal(r.differs, false);
  assert.equal(r.fit, null);
  assert.equal(r.reason, 'match');
});

test('S24B shortReframeDefault: unknown/junk project size is treated as differing', () => {
  for (const junk of [null, undefined, {}, { width: 0, height: 1080 }, { width: 'x', height: 'y' }]) {
    const r = shortReframeDefault(junk, 1080, 1920);
    assert.equal(r.differs, true, `junk ${JSON.stringify(junk)}`);
    assert.equal(r.fit, 'blur');
    assert.ok(r.reason === 'unknown' || r.reason === 'differs');
  }
  // junk target dims fall back to the defaults (1080x1920) without throwing
  const r = shortReframeDefault(proj([srcClip('c1')]), 0, -5);
  assert.equal(r.differs, true); // 16:9 vs the default 9:16
});

test('S24B shortReframeDefault: agrees with buildShortExportPlan on the fit', () => {
  const cases = [
    [proj([srcClip('c1')]), 1080, 1920],                       // differs
    [proj([srcClip('c1')], { width: 1080, height: 1920 }), 1080, 1920], // match
    [null, 1080, 1920]                                          // unknown
  ];
  for (const [p, w, h] of cases) {
    const rd = shortReframeDefault(p, w, h);
    const ep = buildShortExportPlan(shortOf(), p, { width: w, height: h });
    if (rd.reason === 'match') {
      // aspects match: the plan keeps the source clip fit ('contain' in the fixture)
      assert.equal(ep.clips[0].fit, 'contain');
    } else {
      assert.equal(ep.clips[0].fit, 'blur', `plan fit must be the blur default for ${JSON.stringify(rd)}`);
    }
  }
});

// ---------- prepareShortItems fixtures ----------

const mediaOf = (id, duration) => ({ id, path: `/m/${id}.mp4`, name: id, kind: 'video', duration, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true });

const prepFixture = () => {
  const clips = [
    // c1: normal video clip; c2: slow-mo; c3: fast + muted; c4: media id absent from the library
    { id: 'c1', mediaId: 'm1', speed: 1, volume: 0.8, opacity: 1, muted: false, fit: 'contain', transform: { x: 1, y: 2, scale: 1.1, rotation: 0 } },
    { id: 'c2', mediaId: 'm1', speed: 0.5, volume: 1, opacity: 1, muted: false, fit: 'contain', transform: { x: 0, y: 0, scale: 1, rotation: 0 } },
    { id: 'c3', mediaId: 'm2', speed: 2, volume: 1, opacity: 0.5, muted: true, fit: 'cover', transform: null },
    { id: 'c4', mediaId: 'gone', speed: 1, volume: 1, opacity: 1, muted: false, fit: 'contain', transform: { x: 0, y: 0, scale: 1, rotation: 0 } }
  ];
  const media = [mediaOf('m1', 100), mediaOf('m2', 10)]; // 'gone' media is absent
  return {
    getClip: (id) => clips.find(c => c.id === id) || null,
    getMedia: (id) => media.find(m => m.id === id) || null
  };
};

const prepPlan = (clips) => ({ clips });

test('S24B prepareShortItems: items carry media/src/inPoint/dur/speed/fit/transform', () => {
  const acc = prepFixture();
  const { items, warnings } = prepareShortItems(prepPlan([
    { clipId: 'c1', start: 2, duration: 6, inPoint: 2, fit: 'blur', transform: { x: 1, y: 2, scale: 1.1, rotation: 0 } }
  ]), acc);
  assert.deepEqual(warnings, []);
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.media.id, 'm1');
  assert.equal(it.src.id, 'c1');
  assert.equal(it.inPoint, 2);
  assert.equal(it.dur, 6);
  assert.equal(it.speed, 1);
  assert.equal(it.fit, 'blur');
  assert.deepEqual(it.transform, { x: 1, y: 2, scale: 1.1, rotation: 0 });
});

test('S24B prepareShortItems: duration clamps to the remaining source, speed-aware, floor 0.1', () => {
  const acc = prepFixture();
  const { items } = prepareShortItems(prepPlan([
    { clipId: 'c1', duration: 200, inPoint: 90, fit: 'blur' },   // maxDur = (100-90)/1 = 10
    { clipId: 'c2', duration: 200, inPoint: 0, fit: 'blur' },    // speed 0.5: maxDur = 100/0.5 = 200 (fits)
    { clipId: 'c3', duration: 200, inPoint: 8, fit: 'blur' }     // speed 2: maxDur = (10-8)/2 = 1 -> clamp to 1
  ]), acc);
  assert.equal(items[0].dur, 10);
  assert.equal(items[1].dur, 200);
  assert.equal(items[2].dur, 1);
  // the 0.1 floor: a source range that is effectively gone still yields a slot
  const tiny = prepareShortItems(prepPlan([
    { clipId: 'c3', duration: 5, inPoint: 9.99, fit: 'blur' } // maxDur = (10-9.99)/2 = 0.005 -> floor 0.1
  ]), acc);
  assert.equal(tiny.items[0].dur, 0.1);
});

test('S24B prepareShortItems: missing media/skip cases warn, never throw', () => {
  const acc = prepFixture();
  const { items, warnings } = prepareShortItems(prepPlan([
    { clipId: 'c4', duration: 5, inPoint: 0, fit: 'blur' },   // mediaId 'gone' -> no media
    { clipId: 'nope', duration: 5, inPoint: 0, fit: 'blur' }, // no such clip -> no mediaId
    { clipId: 'c1', duration: 0, inPoint: 0, fit: 'blur' },   // invalid span
    { clipId: 'c1', duration: 'x', inPoint: 0, fit: 'blur' }, // NaN duration
    null                                                       // junk entry
  ]), acc);
  assert.equal(items.length, 0);
  assert.ok(warnings.length >= 5, `expected a warning per skipped entry, got ${JSON.stringify(warnings)}`);
  // junk plans degrade to empty, never throw
  for (const junk of [null, undefined, {}, { clips: null }, { clips: 'x' }]) {
    const r = prepareShortItems(junk, acc);
    assert.deepEqual(r.items, []);
    assert.ok(Array.isArray(r.warnings));
  }
});

test('S24B prepareShortItems: fit falls back to the source fit; missing accessors skip safely', () => {
  const acc = prepFixture();
  const r = prepareShortItems(prepPlan([
    { clipId: 'c3', duration: 2, inPoint: 0 } // no fit on the entry -> source fit 'cover'
  ]), acc);
  assert.equal(r.items[0].fit, 'cover');
  // no accessors at all: every entry skips with a warning, nothing throws
  const bare = prepareShortItems(prepPlan([{ clipId: 'c1', duration: 2, inPoint: 0, fit: 'blur' }]));
  assert.equal(bare.items.length, 0);
  assert.equal(bare.warnings.length, 1);
});

test('S24B prepareShortItems: purity - inputs are never mutated', () => {
  const acc = prepFixture();
  const plan = prepPlan([
    { clipId: 'c1', duration: 6, inPoint: 2, fit: 'blur', transform: { x: 1, y: 2, scale: 1.1, rotation: 0 } }
  ]);
  const before = deep(plan);
  const srcBefore = deep(acc.getClip('c1'));
  prepareShortItems(plan, acc);
  assert.deepEqual(plan, before, 'plan mutated');
  assert.deepEqual(acc.getClip('c1'), srcBefore, 'source clip mutated');
});

// ---------- shortsBatchPaths ----------

test('S24B shortsBatchPaths: base.target.ext naming inside dir, 1:1 with jobs', () => {
  const jobs = [
    { targetName: 'hook-time' }, { targetName: 'first' }, { targetName: 'third' }
  ];
  const paths = shortsBatchPaths(jobs, { dir: 'C:\\out', base: 'show', ext: 'mp4', sep: '\\' });
  assert.deepEqual(paths, [
    'C:\\out\\show.hook-time.mp4',
    'C:\\out\\show.first.mp4',
    'C:\\out\\show.third.mp4'
  ]);
});

test('S24B shortsBatchPaths: slug collisions get -2/-3 suffixes (CJK titles all slug to short)', () => {
  const jobs = [{ targetName: 'short' }, { targetName: 'short' }, { targetName: 'short' }, { targetName: 'x' }];
  const paths = shortsBatchPaths(jobs, { dir: 'D:\\s', base: 'b', ext: 'mp4' });
  assert.deepEqual(paths, ['D:\\s\\b.short.mp4', 'D:\\s\\b.short-2.mp4', 'D:\\s\\b.short-3.mp4', 'D:\\s\\b.x.mp4']);
});

test('S24B shortsBatchPaths: junk tolerance, empty dir, forward-slash sep, base sanitising', () => {
  // junk jobs still get a slot ('short' fallback), keeping index alignment
  const paths = shortsBatchPaths([null, {}, { targetName: '' }, { targetName: 42 }], { dir: '', base: 's', ext: 'mp4' });
  assert.equal(paths.length, 4);
  assert.equal(paths[0], 's.short.mp4'); // empty dir -> bare file names
  assert.ok(paths.every(p => !p.startsWith('\\')));
  // forward-slash sep + unsafe base characters sanitised; targetName rides verbatim
  const p2 = shortsBatchPaths([{ targetName: 'a:b' }], { dir: '/tmp/o', base: 'bad*name', ext: '.mp4', sep: '/' });
  assert.equal(p2[0], '/tmp/o/bad-name.a:b.mp4');
});

// ---------- shortJobToQueueSpec ----------

test('S24B shortJobToQueueSpec: settings carry the exportSpec geometry + defaults', () => {
  const job = {
    targetName: 'hook-time', suggestedTitle: 'Hook Time',
    exportSpec: { targetName: 'hook-time', width: 1080, height: 1920, fps: 30, codec: 'auto' }
  };
  const spec = shortJobToQueueSpec(job, { path: 'C:\\o\\show.hook-time.mp4' });
  assert.equal(spec.label, 'Hook Time');
  assert.equal(spec.path, 'C:\\o\\show.hook-time.mp4');
  assert.deepEqual(spec.settings, {
    format: 'mp4', quality: 'high', loudnorm: false, ducking: false,
    width: 1080, height: 1920, fps: 30
    // codec 'auto' deliberately leaves settings.encoder unset (exporter default)
  });
});

test('S24B shortJobToQueueSpec: label falls back to targetName; encoder opts ride when passed', () => {
  const job = { targetName: 'fallback-name', exportSpec: { width: 720, height: 1280, fps: 60, codec: 'auto' } };
  const spec = shortJobToQueueSpec(job, { path: 'o.mp4', loudnorm: true, ducking: true, encoder: 'h264_nvenc', encoderPreset: 'p5' });
  assert.equal(spec.label, 'fallback-name');
  assert.equal(spec.settings.loudnorm, true);
  assert.equal(spec.settings.ducking, true);
  assert.equal(spec.settings.encoder, 'h264_nvenc');
  assert.equal(spec.settings.encoderPreset, 'p5');
  assert.equal(spec.settings.width, 720);
});

test('S24B shortJobToQueueSpec: null without a path or an exportSpec', () => {
  const job = { targetName: 'x', exportSpec: { width: 1, height: 2, fps: 3 } };
  assert.equal(shortJobToQueueSpec(job, {}), null);            // no path
  assert.equal(shortJobToQueueSpec(job, { path: '' }), null);  // empty path
  assert.equal(shortJobToQueueSpec({ targetName: 'x' }, { path: 'p' }), null); // no exportSpec
  assert.equal(shortJobToQueueSpec(null, { path: 'p' }), null);
});

// ---------- batch -> queue integration (pure mapping) ----------

test('S24B: planShortsBatch jobs map 1:1 onto unique queue specs (deterministic)', () => {
  const p = proj([srcClip('c1'), srcClip('c2', { start: 10 })]);
  const plan = {
    shorts: [
      { start: 0, end: 10, duration: 10, score: 15, suggestedTitle: 'First', clips: [{ clipId: 'c1', mediaId: 'm1', start: 0, end: 10, inPoint: 0 }] },
      { start: 10, end: 20, duration: 10, score: 9, suggestedTitle: '高光时刻', clips: [{ clipId: 'c2', mediaId: 'm1', start: 10, end: 20, inPoint: 0 }] }
    ],
    warnings: []
  };
  const batch = planShortsBatch(plan, { project: p });
  const paths = shortsBatchPaths(batch.jobs, { dir: 'O', base: 'show', ext: 'mp4' });
  const specs = batch.jobs.map((j, i) => shortJobToQueueSpec(j, { path: paths[i] }));
  assert.equal(specs.length, 2);
  // score order: 'First' (15) before '高光时刻' (9 -> slug 'short')
  assert.deepEqual(specs.map(s => s.label), ['First', '高光时刻']);
  assert.deepEqual(paths, ['O\\show.first.mp4', 'O\\show.short.mp4']);
  for (const s of specs) {
    assert.deepEqual([s.settings.width, s.settings.height, s.settings.fps], [1080, 1920, 30]);
    assert.equal(s.settings.format, 'mp4');
  }
  // determinism: identical inputs produce identical specs
  const paths2 = shortsBatchPaths(planShortsBatch(plan, { project: p }).jobs, { dir: 'O', base: 'show', ext: 'mp4' });
  assert.deepEqual(paths2, paths);
});

// ============================================================================
// SPRINT 32A (task-65) - Shorts Factory v2 pipeline additions: opts.reframeBias
// -> cropX per clip spec, and the per-short cover/title fields for the GUI
// export integration. Same hermetic contract: inline fixtures, no DOM, no
// files, no ffmpeg.
// ============================================================================

// ---------- buildShortExportPlan: reframe bias -> cropX ----------

test('S32A reframeBias: cropX per clip spec for L/C/R (16:9 project -> 9:16 target)', () => {
  // project 1920x1080, target 1080x1920: window = min(1920, 1080*9/16) = 607.5,
  // maxX = 1312.5
  const p = proj([srcClip('c1')]);
  const left = buildShortExportPlan(shortOf(), p, { reframeBias: 'left' });
  const center = buildShortExportPlan(shortOf(), p, { reframeBias: 'center' });
  const right = buildShortExportPlan(shortOf(), p, { reframeBias: 'right' });
  assert.equal(left.clips[0].cropX, 0);
  assert.equal(center.clips[0].cropX, 656.25);
  assert.equal(right.clips[0].cropX, 1312.5);
  assert.deepEqual(left.warnings, []);
  assert.deepEqual(center.warnings, []);
  assert.deepEqual(right.warnings, []);
  // every clip entry gets the cropX (one sub-range -> one entry here; two below)
  const two = buildShortExportPlan(shortOf({
    clips: [
      { clipId: 'c1', mediaId: 'm1', start: 2, end: 5, inPoint: 2 },
      { clipId: 'c1', mediaId: 'm1', start: 5, end: 8, inPoint: 5 }
    ]
  }), p, { reframeBias: 'right' });
  assert.equal(two.clips.length, 2);
  assert.ok(two.clips.every(c => c.cropX === 1312.5));
});

test('S32A reframeBias: absent -> no cropX field; case-insensitive valid bias', () => {
  const p = proj([srcClip('c1')]);
  const plain = buildShortExportPlan(shortOf(), p);
  assert.ok(!('cropX' in plain.clips[0]), 'frozen 24-A clip shape stays untouched without reframeBias');
  const upper = buildShortExportPlan(shortOf(), p, { reframeBias: '  RIGHT ' });
  assert.equal(upper.clips[0].cropX, 1312.5);
  assert.deepEqual(upper.warnings, []);
});

test('S32A reframeBias: junk bias warns and falls back to center', () => {
  const p = proj([srcClip('c1')]);
  for (const junk of ['up', 42, 'leftish']) {
    const r = buildShortExportPlan(shortOf(), p, { reframeBias: junk });
    assert.equal(r.clips[0].cropX, 656.25, `junk bias ${JSON.stringify(junk)} -> center`);
    assert.ok(r.warnings.some(w => w.includes('invalid reframe bias')), JSON.stringify(r.warnings));
  }
});

test('S32A reframeBias: honors project + target geometry (incl. unknown project size)', () => {
  // 1:1 target (1080x1080): window = min(1920, 1080) = 1080 -> maxX 840
  const p = proj([srcClip('c1')]);
  const sq = buildShortExportPlan(shortOf(), p, { reframeBias: 'right', width: 1080, height: 1080 });
  assert.equal(sq.clips[0].cropX, 840);
  // unknown project size -> reframeCropX default geometry (1920x1080 -> 9:16)
  const unknown = { tracks: [{ id: 't1', kind: 'video', clips: [srcClip('c1')] }] };
  const r = buildShortExportPlan(shortOf(), unknown, { reframeBias: 'right' });
  assert.equal(r.clips[0].cropX, 1312.5);
  // cropX is advisory geometry: it rides alongside fit/transform, no warnings
  assert.equal(r.clips[0].fit, 'blur');
  assert.deepEqual(r.warnings, []);
});

// ---------- buildShortExportPlan: cover/title fields ----------

test('S32A cover/title: defaults ride on the plan (frame cover, suggested title)', () => {
  const p = proj([srcClip('c1')]);
  const r = buildShortExportPlan(shortOf(), p);
  assert.deepEqual(r.cover, { type: 'frame' });
  assert.equal(r.title, 'Hook Time'); // short.suggestedTitle of the fixture
  // exportSpec keeps its frozen 5-key shape even with the new fields around
  assert.deepEqual(r.exportSpec, { targetName: 'hook-time', width: 1080, height: 1920, fps: 30, codec: 'auto' });
});

test('S32A cover/title: short.coverSource/titleText pass through; targetName keeps slugging suggestedTitle', () => {
  const p = proj([srcClip('c1')]);
  const s = shortOf({
    suggestedTitle: 'Hook Time',
    titleText: 'My Custom Title',
    coverSource: { type: 'plan', planId: 'p9' }
  });
  const r = buildShortExportPlan(s, p);
  assert.equal(r.title, 'My Custom Title');
  assert.deepEqual(r.cover, { type: 'plan', planId: 'p9' });
  assert.equal(r.exportSpec.targetName, 'hook-time', 'targetName still slugs the suggestedTitle (frozen behavior)');
});

test('S32A cover: junk short.coverSource falls back to frame with a warning', () => {
  const p = proj([srcClip('c1')]);
  const r = buildShortExportPlan(shortOf({ coverSource: { type: 'bogus' } }), p);
  assert.deepEqual(r.cover, { type: 'frame' });
  assert.ok(r.warnings.some(w => w.includes('coverSource')), JSON.stringify(r.warnings));
  // junk titleText (non-string) silently falls back to the suggestedTitle
  const r2 = buildShortExportPlan(shortOf({ titleText: 42 }), p);
  assert.equal(r2.title, 'Hook Time');
  // no titleText at all -> suggestedTitle
  const r3 = buildShortExportPlan(shortOf({ suggestedTitle: 'Plain' }), p);
  assert.equal(r3.title, 'Plain');
});

// ---------- planShortsBatch: new fields flow through ----------

test('S32A planShortsBatch: reframeBias + cover/title flow onto every job', () => {
  const p = proj([srcClip('c1')]);
  const plan = {
    shorts: [
      { start: 0, end: 10, duration: 10, score: 15, suggestedTitle: 'First', titleText: 'First!', coverSource: { type: 'card', style: 'neon' }, clips: [{ clipId: 'c1', mediaId: 'm1', start: 0, end: 10, inPoint: 0 }] },
      { start: 10, end: 20, duration: 10, score: 9, suggestedTitle: 'Second', clips: [{ clipId: 'c1', mediaId: 'm1', start: 10, end: 20, inPoint: 0 }] }
    ],
    warnings: []
  };
  const r = planShortsBatch(plan, { project: p, reframeBias: 'left' });
  assert.equal(r.jobs.length, 2);
  for (const j of r.jobs) {
    assert.equal(j.clips[0].cropX, 0); // left bias -> x 0
    assert.ok(Array.isArray(j.warnings));
  }
  assert.deepEqual(r.jobs[0].cover, { type: 'card', style: 'neon' });
  assert.equal(r.jobs[0].title, 'First!');
  // a short without cover/title fields still gets the defaults on its job
  assert.deepEqual(r.jobs[1].cover, { type: 'frame' });
  assert.equal(r.jobs[1].title, 'Second'); // falls back to suggestedTitle
  // exportSpec shapes stay frozen
  for (const j of r.jobs) {
    assert.deepEqual(Object.keys(j.exportSpec), ['targetName', 'width', 'height', 'fps', 'codec']);
  }
});

// ---------- determinism + purity for the S32-A additions ----------

test('S32A determinism + purity: reframeBias/cover inputs never mutate, outputs are stable', () => {
  const p = proj([srcClip('c1', { transform: { x: 1, y: 2, scale: 1, rotation: 0 } })]);
  const s = shortOf({
    titleText: 'Custom',
    coverSource: { type: 'frame', time: 3.5 },
    clips: [{ clipId: 'c1', mediaId: 'm1', start: 2, end: 8, inPoint: 2 }]
  });
  const sBefore = deep(s);
  const pBefore = deep(p);
  const a = buildShortExportPlan(s, p, { reframeBias: 'center' });
  const b = buildShortExportPlan(s, p, { reframeBias: 'center' });
  assert.deepEqual(a, b);
  assert.deepEqual(s, sBefore, 'short mutated');
  assert.deepEqual(p, pBefore, 'project mutated');
  // the returned cover is a fresh object: mutating it cannot reach the input
  a.cover.type = 'card';
  assert.equal(s.coverSource.type, 'frame');
});

// ============================================================================
// SPRINT 32B (task-68) - pure GUI-support helpers for the Shorts v2 GUI: the
// cover sidecar path naming (shortCoverSidecarPath) and the frame-cover
// default time (shortCoverFrameTime) the export-all sidecar flow uses. Same
// hermetic contract: inline fixtures, no DOM, no files, no ffmpeg.
// ============================================================================

const { shortCoverSidecarPath, shortCoverFrameTime } = SP;

// ---------- shortCoverSidecarPath ----------

test('S32B shortCoverSidecarPath: extension swap, dotted directories survive, junk -> null', () => {
  assert.equal(shortCoverSidecarPath('C:\\out\\shorts.hook-time.mp4'), 'C:\\out\\shorts.hook-time.cover.png');
  assert.equal(shortCoverSidecarPath('/tmp/out/shorts.hook-time.mp4'), '/tmp/out/shorts.hook-time.cover.png');
  // only the extension AFTER the last separator is touched
  assert.equal(shortCoverSidecarPath('C:\\cuts v1.2\\short.mp4'), 'C:\\cuts v1.2\\short.cover.png');
  assert.equal(shortCoverSidecarPath('dir.name\\file'), 'dir.name\\file.cover.png');
  // no extension: the whole name gains the sidecar suffix
  assert.equal(shortCoverSidecarPath('no-extension'), 'no-extension.cover.png');
  // the S24-B batch convention paths (shortsBatchPaths output) ride unchanged
  assert.equal(shortCoverSidecarPath('shorts.First.mp4'), 'shorts.First.cover.png');
  for (const junk of [null, undefined, '', 42, {}, []]) {
    assert.equal(shortCoverSidecarPath(junk), null, `junk ${JSON.stringify(junk)} must yield null`);
  }
});

// ---------- shortCoverFrameTime ----------

test('S32B shortCoverFrameTime: first clip inPoint (r6), junk falls to 0, purity', () => {
  const job = { clips: [{ clipId: 'c1', inPoint: 2.5 }, { clipId: 'c2', inPoint: 9 }] };
  assert.equal(shortCoverFrameTime(job), 2.5, 'the FIRST usable entry wins (the short\'s start)');
  // r6 rounding, matching the engine's numeric contract
  assert.equal(shortCoverFrameTime({ clips: [{ inPoint: 1.23456789 }] }), 1.234568);
  // negative / junk inPoint entries are skipped, later entries still work
  assert.equal(shortCoverFrameTime({ clips: [{ inPoint: -3 }, { inPoint: 4 }] }), 4);
  assert.equal(shortCoverFrameTime({ clips: [{ inPoint: 'x' }] }), 0);
  assert.equal(shortCoverFrameTime({ clips: [] }), 0);
  assert.equal(shortCoverFrameTime({}), 0);
  for (const junk of [null, undefined, 'x', 42]) {
    assert.equal(shortCoverFrameTime(junk), 0, `junk ${JSON.stringify(junk)} must yield 0`);
  }
  // purity: the job is never mutated
  const j = { clips: [{ clipId: 'c1', inPoint: 2 }] };
  const before = JSON.stringify(j);
  shortCoverFrameTime(j);
  assert.equal(JSON.stringify(j), before, 'job mutated');
});
// ============================================================================
// SPRINT 41 (task-80 item 5) - MOTION-AWARE cropX consumption: the motionHint
// S32-A reserved for a future deterministic motion analysis landed. The
// resolution order in buildShortExportPlan: user reframeBias ALWAYS wins;
// opts.motionBias (the highlights.js column-energy analysis hint) is the
// DEFAULT when no user bias is supplied; neither -> the frozen no-cropX
// shape. Additive result field: biasSource ('user' | 'motion' | null).
// ============================================================================

test('S41 motionBias: the analysis hint is the DEFAULT when no user bias is supplied', () => {
  const p = proj([srcClip('c1')]);
  const r = buildShortExportPlan(shortOf(), p, { motionBias: 'left' });
  assert.equal(r.biasSource, 'motion', 'the resolved origin rides the additive biasSource field');
  const user = buildShortExportPlan(shortOf(), p, { reframeBias: 'left' });
  assert.equal(r.clips[0].cropX, user.clips[0].cropX,
    'the hint resolves through the SAME reframeCropX geometry as the user bias');
  assert.equal(r.clips[0].cropX, 0, '1920x1080 -> 9:16: left = x 0');
});

test('S41 motionBias: user choice ALWAYS wins over the hint', () => {
  const p = proj([srcClip('c1')]);
  const r = buildShortExportPlan(shortOf(), p, { reframeBias: 'right', motionBias: 'left' });
  assert.equal(r.biasSource, 'user');
  const userOnly = buildShortExportPlan(shortOf(), p, { reframeBias: 'right' });
  assert.deepEqual(r.clips, userOnly.clips, 'the hint never alters a user-resolved plan');
  assert.ok(r.warnings.length === 0 || !r.warnings.some(w => w.includes('motion')),
    'a valid user bias + hint pair does not warn');
});

test('S41 motionBias: junk hint warns and fabricates no crop; absent/absent stays frozen', () => {
  const p = proj([srcClip('c1')]);
  const r = buildShortExportPlan(shortOf(), p, { motionBias: 'diagonal' });
  assert.equal(r.biasSource, null, 'a junk hint resolves to no bias');
  assert.ok(!('cropX' in r.clips[0]), 'a broken hint never fabricates a crop window');
  assert.ok(r.warnings.some(w => w.includes('invalid motion bias hint')), 'the junk hint is announced');
  // neither supplied: the frozen 24-A shape (the S32A absent-bias test keeps holding)
  const plain = buildShortExportPlan(shortOf(), p, {});
  assert.equal(plain.biasSource, null);
  assert.ok(!('cropX' in plain.clips[0]));
  assert.deepEqual(plain.warnings, []);
});

test('S41 motionBias: case-insensitive hint + batch flow + purity + determinism', () => {
  const p = proj([srcClip('c1')]);
  const upper = buildShortExportPlan(shortOf(), p, { motionBias: '  RIGHT ' });
  assert.equal(upper.biasSource, 'motion');
  const right = buildShortExportPlan(shortOf(), p, { reframeBias: 'right' });
  assert.equal(upper.clips[0].cropX, right.clips[0].cropX);
  // batch: the hint rides every job's clips (the S32A batch parity)
  const plan = { shorts: [shortOf(), shortOf({ start: 8, end: 14, clips: [{ clipId: 'c1', mediaId: 'm1', start: 8, end: 14, inPoint: 8 }] })], warnings: [] };
  const batch = planShortsBatch(plan, { project: p, motionBias: 'left' });
  assert.equal(batch.jobs.length, 2);
  for (const j of batch.jobs) assert.equal(j.clips[0].cropX, 0, 'every job carries the hinted cropX');
  // purity: inputs never mutated
  const s = shortOf();
  const before = JSON.stringify(s);
  buildShortExportPlan(s, p, { motionBias: 'center' });
  assert.equal(JSON.stringify(s), before, 'the short was mutated');
  // determinism
  const a = buildShortExportPlan(shortOf(), p, { motionBias: 'center' });
  const b = buildShortExportPlan(shortOf(), p, { motionBias: 'center' });
  assert.deepEqual(a, b);
});
