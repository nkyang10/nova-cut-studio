// tests/scenes.test.mjs - unit tests for the scene-change engine (renderer/js/scenes.js).
// Hermetic except ONE real-ffmpeg test at the bottom (mirrors the silence
// happy-path in tests/cli.test.mjs): everything else never spawns a binary.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { core, FFMPEG, ROOT } from './helpers.mjs';

const S = await core('scenes');
const {
  SCENE_DEFAULTS, parseSceneShowinfo, detectScenes, planSceneMarkers,
  sceneCandidates, mapSourceRange,
  setSceneData, getSceneData, allSceneData, clearSceneData
} = S;

const TMP = nodePath.join(ROOT, 'tests', '.tmp');
fs.mkdirSync(TMP, { recursive: true });

const clip = (id, mediaId, start, duration, extra = {}) =>
  ({ id, trackId: 't1', mediaId, start, duration, speed: 1, inPoint: 0, ...extra });

// ---------- SCENE_DEFAULTS ----------

test('SCENE_DEFAULTS matches the frozen contract', () => {
  assert.deepEqual(SCENE_DEFAULTS, { threshold: 0.35 });
});

// ---------- parseSceneShowinfo ----------

// Realistic FFmpeg 6.1 select='gt(scene,T)',showinfo stderr: banner, input info,
// showinfo lines (with duration_time decoys), progress line. No scene_score on
// this build -> every score is null.
const SHOWINFO_61 = [
  'ffmpeg version n6.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2023 the FFmpeg developers',
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'tests/.tmp/scene-probe.mp4':",
  '  Duration: 00:00:03.00, start: 0.000000, bitrate: 10 kb/s',
  '[Parsed_showinfo_1 @ 00000222ac26f1c0] n:   0 pts:  12800 pts_time:1       duration:    512 duration_time:0.04    fmt:yuv420p cl:left sar:1/1 s:320x240 i:P iskey:1 type:I checksum:7EEB9ECA plane_checksum:[699A0ED0 B1DB541A B1DB541A]',
  '[Parsed_showinfo_1 @ 00000222ac26f1c0] n:   1 pts:  25600 pts_time:2       duration:    512 duration_time:0.04    fmt:yuv420p cl:left sar:1/1 s:320x240 i:P iskey:0 type:B checksum:8936587F plane_checksum:[EFD7F182 6D07AA86 859CBC59]',
  'frame=    2 fps=0.0 q=-0.0 Lsize=N/A time=00:00:02.00 bitrate=N/A speed= 276x'
].join('\n');

test('parseSceneShowinfo: realistic 6.1 output, scores absent -> null', () => {
  const out = parseSceneShowinfo(SHOWINFO_61);
  assert.deepEqual(out, [
    { time: 1, score: null },
    { time: 2, score: null }
  ]);
});

// Newer builds attach the select filter's scene score to the frame metadata;
// tolerate scene_score: as well as the lavfi.* metadata key spellings.
test('parseSceneShowinfo: scene_score metadata on newer builds', () => {
  const text = [
    '[Parsed_showinfo_1 @ 0x1] n: 25 pts: 320000 pts_time:10.24   duration:    512 duration_time:0.04   fmt:yuv420p scene_score:0.87',
    '[Parsed_showinfo_1 @ 0x1] n: 50 pts: 640000 pts_time:20.48   duration:    512 duration_time:0.04   fmt:yuv420p lavfi.scene.score:0.42',
    '[Parsed_showinfo_1 @ 0x1] n: 75 pts: 960000 pts_time:30.72   duration:    512 duration_time:0.04   fmt:yuv420p lavfi.scd.score:0.9999999'
  ].join('\n');
  const out = parseSceneShowinfo(text);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { time: 10.24, score: 0.87 });
  assert.deepEqual(out[1], { time: 20.48, score: 0.42 });
  assert.deepEqual(out[2], { time: 30.72, score: 1 }); // r6 rounds 0.9999999
});

test('parseSceneShowinfo: sorts by time regardless of input order', () => {
  const text = [
    '[Parsed_showinfo_1 @ 0x1] n: 2 pts: 25600 pts_time:2',
    '[Parsed_showinfo_1 @ 0x1] n: 0 pts: 12800 pts_time:0.5',
    '[Parsed_showinfo_1 @ 0x1] n: 1 pts: 19200 pts_time:1.25'
  ].join('\n');
  const out = parseSceneShowinfo(text);
  assert.deepEqual(out.map(s => s.time), [0.5, 1.25, 2]);
});

test('parseSceneShowinfo: tolerant of garbage, blanks and non-numeric pts_time', () => {
  assert.deepEqual(parseSceneShowinfo(''), []);
  assert.deepEqual(parseSceneShowinfo(null), []);
  assert.deepEqual(parseSceneShowinfo('\n\n   \n'), []);
  assert.deepEqual(parseSceneShowinfo('total duration: 12.345\nhello world\n'), []);
  // banner/progress lines that merely mention times are not frame lines
  assert.deepEqual(parseSceneShowinfo('frame=  100 fps= 30 time=00:00:03.33 bitrate=N/A'), []);
  // pts_time without a usable number is skipped
  assert.deepEqual(parseSceneShowinfo('[Parsed_showinfo_1 @ 0x1] pts_time:N/A junk'), []);
  // duration_time must never be mistaken for pts_time
  assert.deepEqual(parseSceneShowinfo('[Parsed_showinfo_1 @ 0x1] n: 0 pts: 0 duration: 512 duration_time:0.04'), []);
  // a line with pts_time but no score still yields a null-score entry
  assert.deepEqual(parseSceneShowinfo('[Parsed_showinfo_1 @ 0x1] pts_time:3.5'), [{ time: 3.5, score: null }]);
});

// ---------- detectScenes guard (no spawn) ----------

test('detectScenes: rejects missing args without spawning', async () => {
  await assert.rejects(() => detectScenes({}), /ffmpegPath and mediaPath are required/);
  await assert.rejects(() => detectScenes({ ffmpegPath: 'x' }), /ffmpegPath and mediaPath are required/);
});

test('detectScenes: rejects a failing spawn with the stderr tail', async () => {
  // A binary that cannot exist: spawn emits an error, runCollect resolves
  // code -1, detectScenes rejects. No real process is ever started.
  await assert.rejects(
    () => detectScenes({ ffmpegPath: nodePath.join(TMP, 'no-such-ffmpeg-binary.exe'), mediaPath: 'whatever.mp4' }),
    /scene detection failed/
  );
});

// ---------- planSceneMarkers ----------

test('planSceneMarkers: scene inside the used range maps to timeline time', () => {
  const clips = [clip('c1', 'm1', 2, 4)]; // start 2, duration 4, speed 1, inPoint 0
  const scenesByMedia = { m1: [{ time: 1, score: null }, { time: 3.5, score: 0.9 }] };
  const out = planSceneMarkers({ clips, scenesByMedia });
  assert.deepEqual(out, [
    { clipId: 'c1', time: 3, score: null },     // 2 + (1 - 0) / 1
    { clipId: 'c1', time: 5.5, score: 0.9 }     // 2 + (3.5 - 0) / 1
  ]);
});

test('planSceneMarkers: inPoint offsets and speed convert source -> timeline', () => {
  // used source range [5, 5 + 2*2] = [5, 9]; timeline = start + (t - inPoint)/speed
  const clips = [clip('c2', 'm1', 0, 2, { speed: 2, inPoint: 5 })];
  const scenesByMedia = {
    m1: [
      { time: 4.9, score: null },   // before the used range -> dropped
      { time: 5.02, score: null },  // inside the first 0.05s -> dropped
      { time: 6, score: 0.8 },      // (6-5)/2 = 0.5
      { time: 7, score: null },     // (7-5)/2 = 1
      { time: 8.96, score: null },  // inside the last 0.05s -> dropped
      { time: 9.5, score: null }    // past the used range -> dropped
    ]
  };
  const out = planSceneMarkers({ clips, scenesByMedia });
  assert.deepEqual(out, [
    { clipId: 'c2', time: 0.5, score: 0.8 },
    { clipId: 'c2', time: 1, score: null }
  ]);
});

test('planSceneMarkers: edge exclusion is exactly 0.05s at both ends', () => {
  const clips = [clip('c3', 'm1', 10, 1)]; // used range [0, 1]
  const scenesByMedia = {
    m1: [
      { time: 0.05, score: null },  // exactly on the edge -> dropped
      { time: 0.06, score: null },  // kept -> 10.06
      { time: 0.94, score: null },  // kept -> 10.94
      { time: 0.95, score: null }   // exactly on the edge -> dropped
    ]
  };
  const out = planSceneMarkers({ clips, scenesByMedia });
  assert.deepEqual(out, [
    { clipId: 'c3', time: 10.06, score: null },
    { clipId: 'c3', time: 10.94, score: null }
  ]);
});

test('planSceneMarkers: clips without scenes are skipped; other media never leak', () => {
  const clips = [clip('a', 'm-no-scenes', 0, 5), clip('b', 'm1', 0, 5)];
  const scenesByMedia = { m1: [{ time: 2.5, score: null }], 'm-other': [{ time: 1, score: null }] };
  const out = planSceneMarkers({ clips, scenesByMedia });
  assert.deepEqual(out, [{ clipId: 'b', time: 2.5, score: null }]);
  // missing/empty scenesByMedia -> nothing
  assert.deepEqual(planSceneMarkers({ clips }), []);
  assert.deepEqual(planSceneMarkers({ clips, scenesByMedia: {} }), []);
  assert.deepEqual(planSceneMarkers({ clips: 'nope', scenesByMedia }), []);
});

test('planSceneMarkers: garbage clips/scenes are skipped, output sorted by time then id', () => {
  const clips = [
    null,
    { id: '', mediaId: 'm1', start: 0, duration: 5 },   // no id -> skipped
    clip('b', 'm1', 0, 5),
    clip('a', 'm1', 0, 5)
  ];
  const scenesByMedia = {
    m1: [null, { time: NaN, score: 1 }, { score: 0.5 }, { time: 3, score: 0.6 }, { time: 1, score: 0.4 }]
  };
  const out = planSceneMarkers({ clips, scenesByMedia });
  assert.deepEqual(out, [
    { clipId: 'a', time: 1, score: 0.4 },
    { clipId: 'b', time: 1, score: 0.4 },
    { clipId: 'a', time: 3, score: 0.6 },
    { clipId: 'b', time: 3, score: 0.6 }
  ]);
});

test('planSceneMarkers: does not mutate its inputs', () => {
  const clips = [clip('c1', 'm1', 2, 4, { speed: 2, inPoint: 1 })];
  const scenesByMedia = { m1: [{ time: 2, score: 0.7 }, { time: 6, score: null }] };
  const clipsBefore = JSON.stringify(clips);
  const scenesBefore = JSON.stringify(scenesByMedia);
  const out = planSceneMarkers({ clips, scenesByMedia });
  assert.equal(JSON.stringify(clips), clipsBefore, 'clips were mutated');
  assert.equal(JSON.stringify(scenesByMedia), scenesBefore, 'scenesByMedia was mutated');
  // used range [1, 9]: 2 + (2-1)/2 = 2.5 ; 2 + (6-1)/2 = 4.5
  assert.deepEqual(out, [
    { clipId: 'c1', time: 2.5, score: 0.7 },
    { clipId: 'c1', time: 4.5, score: null }
  ]);
  // markers are fresh objects, not aliases of the input scene entries
  const sceneSet = new Set(scenesByMedia.m1);
  for (const m of out) assert.ok(!sceneSet.has(m), 'marker aliases an input scene object');
});

// ---------- sceneCandidates (B-roll candidates, S3-B) ----------

test('sceneCandidates: pre-first, between and post-last shots, ordered', () => {
  const scenes = [{ time: 45, score: 0.5 }, { time: 2 }, { time: 20 }]; // unsorted input
  const out = sceneCandidates(scenes, { minGapSec: 8, mediaDuration: 60 });
  assert.deepEqual(out, [
    { from: 2, to: 20, duration: 18 },  // [0,2] dropped: shorter than minGapSec
    { from: 20, to: 45, duration: 25 },
    { from: 45, to: 60, duration: 15 }  // post-last range bounded by mediaDuration
  ]);
});

test('sceneCandidates: no scenes -> whole file only when mediaDuration is known', () => {
  assert.deepEqual(sceneCandidates([], { minGapSec: 8 }), []);
  assert.deepEqual(sceneCandidates(null, { minGapSec: 8 }), []);
  assert.deepEqual(sceneCandidates(undefined), []);
  assert.deepEqual(sceneCandidates([], { minGapSec: 8, mediaDuration: 12 }), [
    { from: 0, to: 12, duration: 12 }
  ]);
  // a too-short whole file is not a candidate
  assert.deepEqual(sceneCandidates([], { minGapSec: 8, mediaDuration: 3 }), []);
});

test('sceneCandidates: pre-first range is always computable; post-last is not', () => {
  // no mediaDuration: the [last scene, end) range cannot be sized -> omitted
  const out = sceneCandidates([{ time: 10 }, { time: 30 }], { minGapSec: 8 });
  assert.deepEqual(out, [
    { from: 0, to: 10, duration: 10 },
    { from: 10, to: 30, duration: 20 }
  ]);
});

test('sceneCandidates: minGapSec default is 8 and the cut is inclusive', () => {
  // default minGapSec = 8: exactly 8s kept, just under dropped
  assert.deepEqual(sceneCandidates([{ time: 0 }, { time: 8 }]), [
    { from: 0, to: 8, duration: 8 }
  ]);
  assert.deepEqual(sceneCandidates([{ time: 0 }, { time: 7.999 }]), []);
  // custom threshold
  assert.deepEqual(sceneCandidates([{ time: 0 }, { time: 3 }], { minGapSec: 3 }), [
    { from: 0, to: 3, duration: 3 }
  ]);
});

test('sceneCandidates: clamps segment ends to mediaDuration', () => {
  const scenes = [{ time: 2 }, { time: 50 }]; // 50 is past the end
  const out = sceneCandidates(scenes, { minGapSec: 5, mediaDuration: 30 });
  assert.deepEqual(out, [{ from: 2, to: 30, duration: 28 }]);
});

test('sceneCandidates: drops garbage, never mutates its input', () => {
  const scenes = [null, { time: NaN }, { time: -5 }, { score: 1 }, { time: 30, score: 0.5 }, { time: 10 }];
  const before = JSON.stringify(scenes);
  const out = sceneCandidates(scenes, { minGapSec: 5 });
  assert.equal(JSON.stringify(scenes), before, 'input was mutated');
  assert.deepEqual(out, [
    { from: 0, to: 10, duration: 10 },
    { from: 10, to: 30, duration: 20 }
  ]);
  // non-array scenes behave like empty
  assert.deepEqual(sceneCandidates('nope', { minGapSec: 5 }), []);
  // zero-length gaps (duplicate scene times) are never candidates
  assert.deepEqual(sceneCandidates([{ time: 5 }, { time: 5 }], { minGapSec: 0, mediaDuration: 5 }), [
    { from: 0, to: 5, duration: 5 }
  ]);
});

// ---------- mapSourceRange (source -> timeline conversion, S3-B) ----------

test('mapSourceRange: converts through inPoint/speed and clamps to the used range', () => {
  const c = clip('c1', 'm1', 4, 6, { speed: 2, inPoint: 10 }); // used source [10, 22]
  // [8, 25] intersects [10, 22]: timeline 4 + (10-10)/2 = 4 .. 4 + (22-10)/2 = 10
  assert.deepEqual(mapSourceRange(c, 8, 25), { from: 4, to: 10, duration: 6 });
  // fully inside: [14, 16] -> 4 + 2 = 6 .. 4 + 3 = 7
  assert.deepEqual(mapSourceRange(c, 14, 16), { from: 6, to: 7, duration: 1 });
  // no overlap either side -> null
  assert.equal(mapSourceRange(c, 0, 9.5), null);
  assert.equal(mapSourceRange(c, 22.5, 30), null);
});

test('mapSourceRange: defaults (speed 1, inPoint 0) and garbage guards', () => {
  const c = clip('c2', 'm1', 0, 5);
  assert.deepEqual(mapSourceRange(c, 1, 3), { from: 1, to: 3, duration: 2 });
  // speed 0 / NaN falls back to 1
  assert.deepEqual(mapSourceRange(clip('c3', 'm1', 0, 4, { speed: 0 }), 1, 3), { from: 1, to: 3, duration: 2 });
  assert.equal(mapSourceRange(null, 1, 3), null);
  assert.equal(mapSourceRange(c, 3, 3), null);   // empty range
  assert.equal(mapSourceRange(c, 5, 1), null);   // inverted range
  assert.equal(mapSourceRange(c, NaN, 3), null);
  // the clip is never mutated
  const before = JSON.stringify(c);
  mapSourceRange(c, 1, 99);
  assert.equal(JSON.stringify(c), before);
});

// ---------- session scene cache (S3-B) ----------

test('scene cache: set/get round-trip cleans, sorts and hands out copies', () => {
  clearSceneData();
  setSceneData('m1', [
    { time: 3, score: 0.5 },
    { time: 1, score: null },
    null,
    { time: NaN, score: 1 },
    { score: 0.9 }
  ]);
  assert.deepEqual(getSceneData('m1'), [
    { time: 1, score: null },
    { time: 3, score: 0.5 }
  ]);
  // the getter copies: mutating the result must not corrupt the cache
  const copy = getSceneData('m1');
  copy[0].time = 99;
  copy.push({ time: 100, score: null });
  assert.deepEqual(getSceneData('m1'), [
    { time: 1, score: null },
    { time: 3, score: 0.5 }
  ]);
  assert.equal(getSceneData('no-such-media'), null);
  assert.equal(getSceneData(undefined), null);
});

test('scene cache: score 0 survives, empty input clears the entry', () => {
  clearSceneData();
  setSceneData('m2', [{ time: 1, score: 0 }, { time: 2 }]);
  assert.deepEqual(getSceneData('m2'), [
    { time: 1, score: 0 },   // Number(null) is 0, but an explicit 0 must survive
    { time: 2, score: null }
  ]);
  setSceneData('m2', []);
  assert.equal(getSceneData('m2'), null);
  setSceneData('m2', [{ time: 1 }]);
  setSceneData('m2', 'garbage');
  assert.equal(getSceneData('m2'), null);
});

test('scene cache: allSceneData snapshots, clearSceneData per-media and global', () => {
  clearSceneData();
  setSceneData('a', [{ time: 1 }]);
  setSceneData('b', [{ time: 2 }, { time: 0.5 }]);
  const snap = allSceneData();
  assert.deepEqual(snap, {
    a: [{ time: 1, score: null }],
    b: [{ time: 0.5, score: null }, { time: 2, score: null }]
  });
  // the snapshot copies: mutating it leaves the cache alone
  snap.a[0].time = 42;
  assert.deepEqual(getSceneData('a'), [{ time: 1, score: null }]);
  // per-media clear
  clearSceneData('a');
  assert.equal(getSceneData('a'), null);
  assert.deepEqual(Object.keys(allSceneData()), ['b']);
  // global clear
  clearSceneData();
  assert.deepEqual(allSceneData(), {});
  assert.equal(getSceneData('b'), null);
});

// ---------- real ffmpeg (the one non-hermetic test) ----------

test('detectScenes: finds the two hard cuts of a generated color-concat clip (real ffmpeg)', async () => {
  const out = nodePath.join(TMP, 'scenes-cut-fixture.mp4');
  // red 1s | blue 1s | green 1s via lavfi + concat: hard cuts at 1s and 2s.
  const gen = spawnSync(FFMPEG, [
    '-hide_banner', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=25:d=1',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out
  ], { encoding: 'utf8' });
  assert.equal(gen.status, 0, `fixture generation failed: ${String(gen.stderr).slice(-300)}`);
  const scenes = await detectScenes({ ffmpegPath: FFMPEG, mediaPath: out, threshold: 0.35, mediaDuration: 3 });
  assert.ok(Array.isArray(scenes));
  // Detector thresholds vary between builds: stay tolerant (±0.3s).
  assert.ok(scenes.length >= 2, `expected >= 2 scene changes, got ${JSON.stringify(scenes)}`);
  const near = (t) => scenes.some(s => Math.abs(s.time - t) <= 0.3);
  assert.ok(near(1), `a scene near the 1s cut, got ${JSON.stringify(scenes)}`);
  assert.ok(near(2), `a scene near the 2s cut, got ${JSON.stringify(scenes)}`);
  for (const s of scenes) {
    assert.ok(Number.isFinite(s.time) && s.time >= 0, `bad scene time ${s.time}`);
    assert.ok(s.score === null || (Number.isFinite(s.score) && s.score >= 0 && s.score <= 1), `bad score ${s.score}`);
  }
});