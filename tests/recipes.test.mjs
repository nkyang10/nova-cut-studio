// tests/recipes.test.mjs - Sprint 25 (task-54): the new recipe ops
// (filler-clean / shorts-materialize / cover-generate / broll-suggest), the
// shorts-repurpose-pack built-in, and the documented talking-head example
// pack. Unit-level validation runs against renderer/js/recipes.js directly
// (the hardened spec patterns: op whitelist, arg ranges, proto-poison safety);
// execution runs through the CLI's `recipe --run` on synthetic fixtures - the
// same spawn-driven pattern tests/cli.test.mjs uses for the S16 recipe tests.
//
// NOTE: this file is NOT yet registered in package.json's "test" script -
// registration is deferred to the lead (run directly:
//   node --test tests/recipes.test.mjs
// ). Everything here is FFmpeg-free except where noted (none: the transcript
// fixtures never touch media files, and covers/mediaorg are pure engines).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, CLI, MEDIA, core } from './helpers.mjs';

const TMP = nodePath.join(ROOT, 'tests', '.tmp');
fs.mkdirSync(TMP, { recursive: true });
const run = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
};

// ---------- shared fixture builders (mirroring tests/cli.test.mjs shapes) ----------

const mediaEntry = (id, name, kind, duration, extra = {}) => ({
  id, path: `${MEDIA}/${name}`, name, kind, duration,
  width: kind === 'audio' ? 0 : 1920, height: kind === 'audio' ? 0 : 1080,
  fps: 30, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', thumbUrl: null, ...extra
});

const clipShape = (id, mediaId, start, inPoint, duration) => ({
  id, mediaId, start, inPoint, duration, speed: 1,
  volume: 1, opacity: 1, muted: false,
  transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
  title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
});

const baseProject = (name, extra = {}) => ({
  format: 'novacut-project', version: 2,
  project: {
    name, width: 1920, height: 1080, fps: 30, preset: 'youtube',
    tracks: [], media: [], subtitles: [],
    subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
    markers: [],
    brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
    mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
    beats: null,
    ...extra
  }
});

// Transcript fixture: the cli.test.mjs transcriptCleanFixture shape - two clips
// on one media + two cues carrying word timings ("um ..." / "you know ...").
const transcriptFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const proj = baseProject('transcript-fixture', {
    tracks: [{
      id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
      clips: [clipShape('clip_a', 'media_1', 0, 0, 6), clipShape('clip_b', 'media_1', 6, 10, 6)]
    }],
    media: [mediaEntry('media_1', 'clip1.mp4', 'video', 30)],
    subtitles: [
      { id: 'cue_1', start: 0, end: 3, text: 'um so today we talk about editing', words: [
        { word: 'um', start: 0.1, end: 0.5 },
        { word: 'so', start: 0.6, end: 0.8 },
        { word: 'today', start: 0.9, end: 1.2 },
        { word: 'we', start: 1.3, end: 1.5 },
        { word: 'talk', start: 1.6, end: 1.9 },
        { word: 'about', start: 2.0, end: 2.3 },
        { word: 'editing', start: 2.4, end: 2.9 }
      ] },
      { id: 'cue_2', start: 6, end: 9, text: 'you know it is quite long', words: [
        { word: 'you', start: 6.1, end: 6.3 },
        { word: 'know', start: 6.3, end: 6.6 },
        { word: 'it', start: 6.8, end: 7.0 },
        { word: 'is', start: 7.1, end: 7.3 },
        { word: 'quite', start: 7.4, end: 7.7 },
        { word: 'long', start: 7.8, end: 8.4 }
      ] }
    ]
  });
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

// Shorts fixture: clip1 (10s) + clip2 (8s) on the timeline + a "hook" marker -
// the signals the Shorts Factory scores (built directly; the CLI fixture in
// cli.test.mjs builds the same project through import/add/marker).
const shortsFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const proj = baseProject('shorts-fixture', {
    tracks: [{
      id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
      clips: [clipShape('clip_a', 'media_1', 0, 0, 10), clipShape('clip_b', 'media_2', 10, 0, 8)]
    }],
    media: [mediaEntry('media_1', 'clip1.mp4', 'video', 10), mediaEntry('media_2', 'clip2.mp4', 'video', 8)],
    markers: [{ id: 'marker_1', time: 5, label: 'hook' }]
  });
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

// Rated-media fixture for broll-suggest: one well-rated video, one poorly
// rated video, one unrated image (no clips needed - the op reads media only).
const ratedFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const proj = baseProject('rated-fixture', {
    tracks: [{
      id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
      clips: []
    }],
    media: [
      mediaEntry('media_hi', 'intro.mp4', 'video', 12, { rating: 5, tags: ['intro', 'hook'] }),
      mediaEntry('media_lo', 'bloop.mp4', 'video', 9, { rating: 1 }),
      mediaEntry('media_unrated', 'still.png', 'image', 5)
    ]
  });
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

const writeRecipe = (name, recipe) => {
  const p = nodePath.join(TMP, name);
  fs.writeFileSync(p, typeof recipe === 'string' ? recipe : JSON.stringify(recipe));
  return p;
};

// The documented talking-head example pack (docs/AGENT-MCP.md): the content-
// dependent counterpart of the shorts-repurpose-pack built-in. It is NOT a
// BUILTIN_RECIPES entry on purpose - built-ins must run on ANY project
// (empty included), and filler-clean needs real transcript words. The
// "word-timing check" half of the workflow is the --dry-run preview the docs
// teach: the step result carries the model summary (words) + detection list
// (fillers) before anything is cut.
const TALKING_HEAD_PACK = () => ({
  format: 'novacut-recipe', version: 1, name: 'Talking Head Cleanup Pack',
  description: 'Detects filler words and long pauses in the caption transcript and cuts them out of the timeline (ripple). Preview first with --dry-run: the step result reports the word model + every detected filler before a single byte is written.',
  steps: [
    { op: 'filler-clean', args: { fillers: 'en', 'min-pause': 0.4, pad: 0.05 } }
  ]
});

// ---------------------------------------------------------------------------
// unit: hardened validation of the new op specs
// ---------------------------------------------------------------------------

test('new ops validate against the hardened specs (ranges, enums, whitelist)', async () => {
  const lib = await core('recipes');
  const base = { format: lib.RECIPE_FORMAT, version: lib.RECIPE_VERSION, name: 'ops' };
  const ok = (steps) => lib.validateRecipe({ ...base, steps });
  // every new op accepts its documented args (and no-args forms)
  assert.equal(ok([{ op: 'filler-clean', args: { fillers: 'en', 'min-pause': 0.5, pad: 0.1 } }]).valid, true);
  assert.equal(ok([{ op: 'filler-clean', args: {} }]).valid, true);
  assert.equal(ok([{ op: 'shorts-materialize', args: { count: 2, 'target-sec': 30, 'min-sec': 10, 'max-sec': 60, fit: 'cover' } }]).valid, true);
  assert.equal(ok([{ op: 'shorts-materialize', args: {} }]).valid, true);
  assert.equal(ok([{ op: 'cover-generate', args: { template: 'bold-banner', size: 'shorts', headline: 'Hi', palette: 'ocean', variants: 3 } }]).valid, true);
  assert.equal(ok([{ op: 'cover-generate', args: {} }]).valid, true);
  assert.equal(ok([{ op: 'broll-suggest', args: { 'rating-min': 4, limit: 3, kinds: ['video'], 'exclude-media-ids': ['m1'] } }]).valid, true);
  assert.equal(ok([{ op: 'broll-suggest', args: {} }]).valid, true);
  // arg ranges + enums are enforced
  assert.equal(ok([{ op: 'shorts-materialize', args: { count: 0 } }]).valid, false, 'count 0 must fail');
  assert.equal(ok([{ op: 'shorts-materialize', args: { count: 65 } }]).valid, false, 'count 65 must fail');
  assert.equal(ok([{ op: 'shorts-materialize', args: { count: 1.5 } }]).valid, false, 'count must be whole');
  assert.equal(ok([{ op: 'shorts-materialize', args: { fit: 'stretch' } }]).valid, false, 'fit must be blur|cover');
  assert.equal(ok([{ op: 'shorts-materialize', args: { 'target-sec': -1 } }]).valid, false);
  assert.equal(ok([{ op: 'filler-clean', args: { 'min-pause': -1 } }]).valid, false);
  assert.equal(ok([{ op: 'filler-clean', args: { pad: -0.5 } }]).valid, false);
  assert.equal(ok([{ op: 'cover-generate', args: { template: 'nope' } }]).valid, false, 'template enum must hold');
  assert.equal(ok([{ op: 'cover-generate', args: { size: 'tiktok' } }]).valid, false, 'size enum must hold');
  assert.equal(ok([{ op: 'cover-generate', args: { palette: 'neon' } }]).valid, false, 'palette enum must hold');
  assert.equal(ok([{ op: 'cover-generate', args: { variants: 0 } }]).valid, false);
  assert.equal(ok([{ op: 'cover-generate', args: { variants: 6 } }]).valid, false);
  assert.equal(ok([{ op: 'cover-generate', args: { variant: -1 } }]).valid, false);
  assert.equal(ok([{ op: 'cover-generate', args: { headline: 'x'.repeat(4097) } }]).valid, false, 'over-cap headline must fail');
  assert.equal(ok([{ op: 'broll-suggest', args: { 'rating-min': 7 } }]).valid, false, 'rating-min must be 0..5');
  assert.equal(ok([{ op: 'broll-suggest', args: { limit: 0 } }]).valid, false);
  assert.equal(ok([{ op: 'broll-suggest', args: { kinds: ['audio'] } }]).valid, false, 'the B-roll lane is visual');
  assert.equal(ok([{ op: 'broll-suggest', args: { bogus: 1 } }]).valid, false, 'unknown args must fail');
  // the op whitelist + machine-readable schema doc carry the new ops
  const schemaOps = lib.recipeSchemaDoc().map((o) => o.op);
  for (const op of ['filler-clean', 'shorts-materialize', 'cover-generate', 'broll-suggest']) {
    assert.ok(schemaOps.includes(op), `schema doc must list ${op}`);
  }
  assert.equal(ok([{ op: 'teleport', args: {} }]).valid, false, 'the op whitelist still holds');
});

test('proto-poison in the new ops is refused (no pollution)', async () => {
  const lib = await core('recipes');
  const evil = [
    '{"format":"novacut-recipe","version":1,"name":"evil","steps":[{"op":"cover-generate","args":{"__proto__":{"polluted":true}}}]}',
    '{"format":"novacut-recipe","version":1,"name":"evil","steps":[{"op":"filler-clean","args":{"constructor":{"prototype":{"polluted":true}}}}]}',
    '{"format":"novacut-recipe","version":1,"name":"evil","steps":[{"op":"broll-suggest","args":{"exclude-media-ids":{"__proto__":"x"}}}]}'
  ];
  for (const raw of evil) {
    const v = lib.validateRecipe(raw);
    assert.equal(v.valid, false, 'forbidden keys must invalidate the recipe');
    assert.ok(v.errors.some((e) => /forbidden/i.test(e)), `error must name the forbidden key: ${v.errors.join('; ')}`);
  }
  assert.equal(Object.prototype.polluted, undefined, 'no prototype pollution');
  assert.equal({}.polluted, undefined);
});

// ---------------------------------------------------------------------------
// execution: the new ops through `recipe --run` on synthetic fixtures
// ---------------------------------------------------------------------------

test('filler-clean step: cuts the fixture transcript and saves', () => {
  const p = transcriptFixture('t-recipes-tc.ncproj');
  const rec = writeRecipe('t-recipes-tc.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'tc',
    steps: [{ op: 'filler-clean', args: {} }]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const step = r.json.data.results[0];
  assert.equal(step.op, 'filler-clean');
  assert.equal(step.ok, true);
  assert.equal(step.data.cutCount, 2, '"um" + "you know" must be found');
  assert.equal(step.data.removedSec, 1.2);
  assert.deepEqual(step.data.words, { wordCount: 13, cueCount: 2, clipCount: 2, fillerCount: 2 });
  assert.equal(r.json.data.saved, true);
  // the saved project carries the cut geometry (pad 0.05 + min-fragment merges)
  const clips = JSON.parse(fs.readFileSync(p, 'utf8')).project.tracks[0].clips
    .map((c) => ({ start: c.start, inPoint: c.inPoint, duration: c.duration }));
  assert.deepEqual(clips, [
    { start: 0, inPoint: 0.55, duration: 5.45 },
    { start: 5.45, inPoint: 10.65, duration: 5.35 }
  ]);
});

test('filler-clean on a cue-less project fails the step (fail-fast, exit 2)', () => {
  const p = nodePath.join(TMP, 't-recipes-tc-nocues.ncproj');
  run(['new', '--out', p]);
  const before = fs.readFileSync(p, 'utf8');
  const rec = writeRecipe('t-recipes-tc-nocues.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'tc-nc',
    steps: [{ op: 'filler-clean', args: {} }]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /failed at step 1\/1 "filler-clean"/);
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'a failed step must not write');
});

test('shorts-materialize step: applies the hook short as a reframe track', () => {
  const p = shortsFixture('t-recipes-shorts.ncproj');
  const rec = writeRecipe('t-recipes-shorts.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'sh',
    steps: [{ op: 'shorts-materialize', args: { count: 1, 'target-sec': 8, 'min-sec': 4, 'max-sec': 20 } }]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const step = r.json.data.results[0];
  assert.equal(step.op, 'shorts-materialize');
  assert.equal(step.ok, true);
  assert.equal(step.data.materialized.applied, true);
  assert.equal(step.data.materialized.tracks, 1);
  assert.deepEqual(step.data.materialized.names, ['hook']);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const track = saved.project.tracks.find((t) => t.name === 'hook');
  assert.ok(track, 'the short track must exist, named after the suggested title');
  assert.equal(track.kind, 'video');
  assert.ok(track.clips.length >= 1);
  // GUI semantics: first clip at 0, subsequent clips contiguous; 1920x1080
  // project -> 1080x1920 target differs -> the blur reframe fit
  let cursor = 0;
  for (const c of track.clips) {
    assert.ok(Math.abs(c.start - cursor) < 1e-3, `clip start ${c.start} must equal cursor ${cursor}`);
    assert.equal(c.fit, 'blur');
    cursor += c.duration;
  }
  // the source edit is untouched
  const original = saved.project.tracks.filter((t) => t.name !== 'hook');
  assert.equal(original.reduce((n, t) => n + t.clips.length, 0), 2);
});

test('shorts-materialize --fit cover rides through the op', () => {
  const p = shortsFixture('t-recipes-shorts-cover.ncproj');
  const rec = writeRecipe('t-recipes-shorts-cover.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'sh-cover',
    steps: [{ op: 'shorts-materialize', args: { count: 1, 'target-sec': 8, 'min-sec': 4, 'max-sec': 20, fit: 'cover' } }]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const track = saved.project.tracks.find((t) => t.name === 'hook');
  assert.ok(track);
  for (const c of track.clips) assert.equal(c.fit, 'cover');
});

test('cover-generate + broll-suggest steps are read-only (project bytes unchanged)', () => {
  const p = ratedFixture('t-recipes-ro.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const rec = writeRecipe('t-recipes-ro.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'ro',
    steps: [
      { op: 'cover-generate', args: { template: 'face-circle', headline: 'B-roll Tips', variants: 2 } },
      { op: 'broll-suggest', args: { 'rating-min': 2, limit: 3 } }
    ]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const [cover, broll] = r.json.data.results;
  // cover-generate: the plan rides in the STEP RESULT (deliverable, not state)
  assert.equal(cover.ok, true);
  assert.equal(cover.data.mode, 'variants');
  assert.equal(cover.data.count, 2);
  assert.deepEqual(cover.data.variants.map((v) => v.name), ['Cover A', 'Cover B']);
  assert.equal(cover.data.variants[0].plan.template, 'face-circle');
  // broll-suggest: rated visual media only, sorted rating desc
  assert.equal(broll.ok, true);
  assert.equal(broll.data.count, 1, 'only the rating-5 video qualifies');
  assert.equal(broll.data.candidates[0].id, 'media_hi');
  assert.equal(broll.data.candidates[0].rating, 5);
  assert.ok(Array.isArray(broll.data.candidates[0].tags));
  // neither op may write the project
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'read-only ops must not write the project');
});

test('broll-suggest respects limit + exclude-media-ids', () => {
  const p = ratedFixture('t-recipes-broll2.ncproj');
  const rec = writeRecipe('t-recipes-broll2.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'broll2',
    steps: [
      { op: 'broll-suggest', args: { 'rating-min': 0, limit: 10 } },
      { op: 'broll-suggest', args: { 'rating-min': 0, limit: 10, 'exclude-media-ids': ['media_hi', 'media_lo'] } }
    ]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  // rating-min 0: any RATED media matches - the unrated image never does
  const first = r.json.data.results[0].data.candidates.map((c) => c.id);
  assert.deepEqual(first, ['media_hi', 'media_lo'], 'rating desc, then name asc');
  // excluding both rated videos leaves nothing (the unrated image cannot match)
  assert.equal(r.json.data.results[1].data.count, 0);
});

test('cover-generate is deterministic across runs (deep-equal plan data)', () => {
  const a = ratedFixture('t-recipes-det-a.ncproj');
  const b = ratedFixture('t-recipes-det-b.ncproj');
  const rec = writeRecipe('t-recipes-det.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'det',
    steps: [{ op: 'cover-generate', args: { template: 'bold-banner', headline: 'Determinism', palette: 'ocean' } }]
  });
  const r1 = run(['recipe', '--run', rec, '--project', a]);
  const r2 = run(['recipe', '--run', rec, '--project', b]);
  assert.equal(r1.code, 0, r1.json && r1.json.error);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.deepEqual(r1.json.data.results[0].data, r2.json.data.results[0].data);
});

// ---------------------------------------------------------------------------
// built-in + documented packs
// ---------------------------------------------------------------------------

test('shorts-repurpose-pack built-in: validates and runs on any project (empty included)', async () => {
  const lib = await core('recipes');
  const rec = lib.BUILTIN_RECIPES['shorts-repurpose-pack'];
  assert.ok(rec, 'the pack must be registered');
  const v = lib.validateRecipe(rec);
  assert.equal(v.valid, true, v.errors.join('; '));
  assert.deepEqual(rec.steps.map((s) => s.op), ['shorts-materialize']);
  // empty project: 0 shorts planned -> materialize is a no-op -> exit 0
  const empty = nodePath.join(TMP, 't-recipes-pack-empty.ncproj');
  run(['new', '--out', empty]);
  const file = writeRecipe('t-recipes-pack-empty.ncrecipe', rec);
  const r = run(['recipe', '--run', file, '--project', empty]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.results[0].ok, true);
  assert.equal(r.json.data.results[0].data.materialized.tracks, 0);
  // content project: still exit 0 (planning may or may not find a short)
  const p = shortsFixture('t-recipes-pack-shorts.ncproj');
  const file2 = writeRecipe('t-recipes-pack-shorts.ncrecipe', rec);
  const r2 = run(['recipe', '--run', file2, '--project', p]);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.equal(r2.json.data.results[0].ok, true);
});

test('talking-head-cleanup-pack (documented example): dry-run check then apply', () => {
  // the documented workflow: --dry-run previews the word model + every
  // detected filler WITHOUT writing, then the same pack commits the cuts.
  const p = transcriptFixture('t-recipes-th.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const rec = writeRecipe('t-recipes-th.ncrecipe', TALKING_HEAD_PACK());
  const dry = run(['recipe', '--run', rec, '--project', p, '--dry-run']);
  assert.equal(dry.code, 0, dry.json && dry.json.error);
  const dryStep = dry.json.data.results[0];
  assert.equal(dryStep.ok, true);
  assert.equal(dryStep.data.cutCount, 2, 'the dry-run preview reports the plan');
  assert.equal(dryStep.data.words.fillerCount, 2, 'the word-timing check: model summary + fillers ride in the result');
  assert.deepEqual(dryStep.data.fillers.map((f) => f.filler), ['um', 'you know']);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write');
  // commit
  const applied = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(applied.code, 0, applied.json && applied.json.error);
  assert.equal(applied.json.data.results[0].data.cutCount, 2);
  const clips = JSON.parse(fs.readFileSync(p, 'utf8')).project.tracks[0].clips;
  assert.equal(clips.length, 2, 'the cut geometry lands on the saved project');
  assert.ok(clips.every((c) => c.duration > 0 && c.duration < 6));
});