// tests/scalemodel.test.mjs - Sprint 85-A (task-142): scalemodel engine
// (hermetic suite). scalemodel.js is pure ESM (its only import is the
// dependency-free mediaorg.js), so every function is tested directly - no
// DOM, no disk, no ffmpeg, no Electron. The three READ-ONLY composition
// sources are pinned the house way:
//   * timeline.js LOD constants: the marked pure-block extraction pattern of
//     tests/timeline-lod.test.mjs (the module body binds browser globals and
//     cannot be imported), compared against the LOD_MIRROR export + a full
//     predictLodTier parity matrix.
//   * mediaorg.js HEALTH_THRESHOLDS: imported by the engine itself (single
//     source of truth); the values are regression-pinned here.
//   * validate.js LIMITS: source-regex pin (the engine mirrors, not imports -
//     validate.js drags in the whole pure-module graph).
// NODE.TEST TRAP: test(name, fn) takes EXACTLY two args - the four-arg form
// passes vacuously. Every test below has exactly two.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const SM = await core('scalemodel');
const MO = await core('mediaorg');

// ---------------------------------------------------------------------------
// Shared fixtures: the measured anchor shape (docs/PERF.md 2026-12-09) and
// the timeline.js LOD extraction (tests/timeline-lod.test.mjs pattern).
// ---------------------------------------------------------------------------

// A2/A4 anchor: 1160 clips / 5 tracks / 560 s, 2 s avg clips, probe viewport.
const ANCHOR_SHAPE = Object.freeze({ clips: 1160, tracks: 5, cues: 0, media: 4, durationSec: 560, avgClipSec: 2 });
const ANCHOR_VIEWPORT = Object.freeze({ width: 1551, height: 267, zoom: 1 });
// A4 sweep points (visible, pxPerClip, tier, p50 paint) at that viewport.
const SWEEP = [
  { zoom: 0.2, visible: 316, pxPerClip: 19.8, tier: 1, p50: 1.7 },
  { zoom: 0.5, visible: 140, pxPerClip: 48.8, tier: 0, p50: 2 },
  { zoom: 1, visible: 70, pxPerClip: 97.5, tier: 0, p50: 2.1 },
  { zoom: 2, visible: 35, pxPerClip: 195, tier: 0, p50: 2.2 }
];

const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'timeline.js'), 'utf8');
const LOD_START = '// >>> LOD pure helpers';
const LOD_END = '// <<< LOD pure helpers <<<';
function extractLodBlock() {
  const s = src.indexOf(LOD_START);
  const e = src.indexOf(LOD_END);
  assert.ok(s >= 0 && e > s, 'timeline.js must carry the marked LOD pure block');
  return src.slice(s, e);
}
// eslint-disable-next-line no-new-func - test-side extraction, timeline-lod.test.mjs pattern
const LOD_API = new Function(`${extractLodBlock()}\nreturn { LOD, lodTier };`)();
const { LOD: LIVE_LOD, lodTier: liveLodTier } = LOD_API;

const validateSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'validate.js'), 'utf8');
const scalemodelSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'scalemodel.js'), 'utf8');

// Deep-freeze check: primitives and null are immutable by definition (the
// house deepFreeze never touches them); objects/arrays must be frozen all
// the way down.
const deepFrozen = (o) => {
  if (o === null || typeof o !== 'object') return true;
  if (!Object.isFrozen(o)) return false;
  return Object.values(o).every(deepFrozen);
};

// ---------------------------------------------------------------------------
// 0. Purity contract + export surface
// ---------------------------------------------------------------------------

test('module is pure: no DOM, no node built-ins, no nondeterminism, mediaorg-only import', () => {
  // Call-syntax patterns (comments legitimately DOCUMENT the bans, e.g.
  // "NO Math.random" - the call forms below never appear in prose).
  for (const forbidden of [
    /Math\.random\s*\(/, /Date\.now\s*\(/, /\brequire\s*\(/,
    /from\s+'node:/, /from\s+"node:/, /\bdocument\s*\./, /\bwindow\s*\./,
    /\bprocess\./, /\bsetTimeout\s*\(/, /\bfetch\s*\(/
  ]) {
    assert.ok(!forbidden.test(scalemodelSrc), `scalemodel.js must not contain ${forbidden}`);
  }
  const imports = [...scalemodelSrc.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports, ['./mediaorg.js'], 'the only import is the dependency-free mediaorg.js');
});

test('export surface is complete and the constant tables are frozen', () => {
  for (const name of ['LOD_MIRROR', 'VIEWPORT_MIRROR', 'SCALE_LIMITS', 'BUDGETS', 'DEFAULT_VIEWPORT',
    'AVG_CLIP_SEC', 'COSTS', 'CALIBRATION', 'SCALE_OPS', 'SCALE_DEFAULT_SEED',
    'seedFromString', 'createScalePrng', 'prngFloats', 'estimateViewport', 'predictLodTier',
    'paintEstimateMs', 'maxVisibleWithinPaintBudget', 'estimateSaveBytes', 'estimateDeserializeMs',
    'estimateSerializeMs', 'estimateStartupMs', 'healthScanCostMs', 'insertCostMs', 'selectCostMs',
    'lodTransitionCostMs', 'estimateOperationCost', 'tierBoundaryWarnings', 'staysWithinBudgets',
    'shapeFromProject', 'generateSyntheticProjectSpec', 'generateSyntheticProject']) {
    assert.ok(SM[name] !== undefined, `missing export: ${name}`);
  }
  for (const frozen of [SM.LOD_MIRROR, SM.VIEWPORT_MIRROR, SM.SCALE_LIMITS, SM.BUDGETS,
    SM.DEFAULT_VIEWPORT, SM.COSTS, SM.COSTS.PER_CLIP_PAINT_MS, SM.CALIBRATION, SM.SCALE_OPS]) {
    assert.ok(Object.isFrozen(frozen), 'constant tables must be frozen');
  }
  assert.deepEqual([...SM.SCALE_OPS], ['insert', 'select', 'lod-transition', 'health-scan', 'serialize', 'deserialize']);
});

test('BUDGETS carry the mediaorg HEALTH_THRESHOLDS stance (import parity + regression pin)', () => {
  // Structural parity: the engine imports the registry, so these are the
  // same numbers by construction - pinned anyway as a regression guard.
  assert.equal(SM.BUDGETS.TIER1_COUNT, MO.HEALTH_THRESHOLDS.TIMELINE_TIER1_COUNT);
  assert.equal(SM.BUDGETS.TIER2_COUNT, MO.HEALTH_THRESHOLDS.TIMELINE_TIER2_COUNT);
  assert.equal(SM.BUDGETS.SAVE_WARN_BYTES, MO.HEALTH_THRESHOLDS.SAVE_WARN_BYTES);
  assert.equal(SM.BUDGETS.SAVE_FAIL_BYTES, MO.HEALTH_THRESHOLDS.SAVE_FAIL_BYTES);
  // The values themselves (tests/timeline-lod.test.mjs pins 400/1500 live).
  assert.equal(SM.BUDGETS.TIER1_COUNT, 400);
  assert.equal(SM.BUDGETS.TIER2_COUNT, 1500);
  assert.equal(SM.BUDGETS.SAVE_WARN_BYTES, 5 * 1024 * 1024);
  assert.equal(SM.BUDGETS.SAVE_FAIL_BYTES, 25 * 1024 * 1024);
  assert.equal(SM.BUDGETS.PAINT_MS, 12);
  assert.equal(SM.BUDGETS.STARTUP_MS, 2500);
  assert.ok(Math.abs(SM.BUDGETS.FRAME_MS - 1000 / 60) < 1e-12);
});

test('LOD_MIRROR equals the live timeline.js LOD constants (marked-block pin)', () => {
  assert.equal(SM.LOD_MIRROR.TITLE_MIN_W, LIVE_LOD.TITLE_MIN_W);
  assert.equal(SM.LOD_MIRROR.THUMB_MIN_W, LIVE_LOD.THUMB_MIN_W);
  assert.equal(SM.LOD_MIRROR.FLAT_MIN_W, LIVE_LOD.FLAT_MIN_W);
  assert.equal(SM.LOD_MIRROR.DETAIL_ZOOM, LIVE_LOD.DETAIL_ZOOM);
  assert.equal(SM.LOD_MIRROR.PAINT_BUDGET_MS, LIVE_LOD.PAINT_BUDGET_MS);
  assert.equal(SM.LOD_MIRROR.DEGRADE_AFTER, LIVE_LOD.DEGRADE_AFTER);
  assert.equal(SM.LOD_MIRROR.RECOVER_FRAMES, LIVE_LOD.RECOVER_FRAMES);
  // The density counts arrive via the mediaorg import - they must still
  // equal the live timeline.js constants (the mirror-of-mirror chain).
  assert.equal(SM.BUDGETS.TIER1_COUNT, LIVE_LOD.DENSE_TIER1_COUNT);
  assert.equal(SM.BUDGETS.TIER2_COUNT, LIVE_LOD.DENSE_TIER2_COUNT);
});

test('SCALE_LIMITS mirror validate.js LIMITS (source-regex pin)', () => {
  assert.match(validateSrc, /clips:\s*5000/);
  assert.match(validateSrc, /tracks:\s*64/);
  assert.match(validateSrc, /subtitles:\s*5000/);
  assert.match(validateSrc, /media:\s*5000/);
  assert.equal(SM.SCALE_LIMITS.clips, 5000);
  assert.equal(SM.SCALE_LIMITS.tracks, 64);
  assert.equal(SM.SCALE_LIMITS.cues, 5000);
  assert.equal(SM.SCALE_LIMITS.media, 5000);
});

// ---------------------------------------------------------------------------
// 1. PRNG determinism (the byte-identical contract)
// ---------------------------------------------------------------------------

test('seedFromString is deterministic, nonzero, and string-stable', () => {
  const a = SM.seedFromString('ladder-10k');
  const b = SM.seedFromString('ladder-10k');
  assert.equal(a, b);
  assert.ok(Number.isInteger(a) && a > 0 && a <= 0xffffffff);
  assert.notEqual(SM.seedFromString('ladder-10k'), SM.seedFromString('ladder-100k'));
  assert.ok(SM.seedFromString('') > 0, 'even the empty string maps to a nonzero uint32');
  assert.equal(a, 1552040682, 'djb2 vector pin');
});

test('prngFloats pins literal vectors (cross-platform determinism by construction)', () => {
  // xorshift32 advances via 32-bit integer ops only and nextFloat divides by
  // 2^32 - IEEE 754 + ECMAScript make these literals stable across runs,
  // Node versions, and platforms. Pinned so ANY arithmetic drift fails here.
  assert.deepEqual([...SM.prngFloats(SM.SCALE_DEFAULT_SEED, 5)],
    [0.31659353361465037, 0.8757069851271808, 0.4833001629449427, 0.005915207089856267, 0.899222202366218]);
  assert.deepEqual([...SM.prngFloats(42, 5)],
    [0.002643892541527748, 0.660311977379024, 0.11095708678476512, 0.8493769019842148, 0.8754393914714456]);
  assert.deepEqual([...SM.prngFloats(SM.seedFromString('ladder-10k'), 3)],
    [0.5595412340480834, 0.7945762407034636, 0.9122778770979494]);
  assert.equal(SM.SCALE_DEFAULT_SEED, 0x9e3779b9);
});

test('prngFloats purity: frozen, repeatable, seed-divergent, junk count clamps', () => {
  const a = SM.prngFloats(7, 10);
  const b = SM.prngFloats(7, 10);
  assert.ok(Object.isFrozen(a));
  assert.deepEqual([...a], [...b]);
  assert.notDeepEqual([...SM.prngFloats(7, 10)], [...SM.prngFloats(8, 10)]);
  assert.deepEqual([...SM.prngFloats(7, 'junk')], [], 'junk count -> empty stream');
  assert.deepEqual([...SM.prngFloats(7, -5)], [], 'negative count -> empty stream');
  for (const f of a) assert.ok(f >= 0 && f < 1, 'floats live in [0, 1)');
});

test('createScalePrng handle: advances, ranges, pick, zero-seed remap, frozen', () => {
  const p = SM.createScalePrng(123);
  assert.ok(Object.isFrozen(p), 'the handle object is frozen (methods mutate only internal state)');
  const s0 = p.state();
  assert.notEqual(s0, 0);
  const u = p.nextU32();
  assert.ok(Number.isInteger(u) && u > 0 && u <= 0xffffffff);
  assert.notEqual(p.state(), s0, 'state advances');
  for (let i = 0; i < 50; i++) {
    const f = p.nextFloat();
    assert.ok(f >= 0 && f < 1);
    const n = p.nextInt(3, 8);
    assert.ok(Number.isInteger(n) && n >= 3 && n < 8);
  }
  const arr = ['a', 'b', 'c'];
  for (let i = 0; i < 20; i++) assert.ok(arr.includes(p.pick(arr)));
  assert.equal(p.pick([]), undefined, 'empty pick -> undefined');
  // The zero-seed fixed point: xorshift32 at 0 stays 0 - documented remap.
  const z = SM.createScalePrng(0);
  assert.notEqual(z.state(), 0);
  assert.notEqual(z.nextU32(), 0);
  // Same seed -> same stream from the handle too.
  const h1 = SM.createScalePrng(99), h2 = SM.createScalePrng(99);
  assert.equal(h1.state(), h2.state());
  assert.equal(h1.nextU32(), h2.nextU32());
});

// ---------------------------------------------------------------------------
// 2. Deterministic synthetic-project generator
// ---------------------------------------------------------------------------

test('generator determinism: byte-identical JSON across two calls', () => {
  const opts = { seed: 42, clips: 300, tracks: 5, cues: 12 };
  const a = JSON.stringify(SM.generateSyntheticProject(opts));
  const b = JSON.stringify(SM.generateSyntheticProject(opts));
  assert.equal(a, b, 'same seed -> byte-identical output');
  assert.deepEqual(SM.generateSyntheticProjectSpec(opts).project, SM.generateSyntheticProjectSpec(opts).project);
  // Different seed -> different content (the stream actually depends on it).
  assert.notEqual(a, JSON.stringify(SM.generateSyntheticProject({ ...opts, seed: 43 })));
});

test('generator purity: frozen opts unmutated, result deep-frozen, repeatable', () => {
  const opts = Object.freeze({ seed: 'pin', clips: 100, tracks: 3, cues: 4, titleShare: 0.2 });
  const p1 = SM.generateSyntheticProject(opts); // throws here if the engine mutates opts
  const p2 = SM.generateSyntheticProject(opts);
  assert.equal(JSON.stringify(p1), JSON.stringify(p2));
  assert.ok(deepFrozen(p1), 'the whole project tree is deep-frozen');
  assert.ok(deepFrozen(p1.tracks[0].clips[0].title));
  assert.ok(deepFrozen(p1.media[0]));
  const spec = SM.generateSyntheticProjectSpec(opts);
  assert.ok(deepFrozen(spec) && deepFrozen(spec.requested));
});

test('generator shape: clip/track/media/cue/project keys match the store/probe model', () => {
  const p = SM.generateSyntheticProject({ seed: 42, clips: 120, tracks: 5, cues: 3 });
  // makeClip (store.js) key order, verbatim.
  const CLIP_KEYS = ['id', 'mediaId', 'start', 'inPoint', 'duration', 'speed', 'volume', 'opacity',
    'muted', 'fit', 'transform', 'fadeIn', 'fadeOut', 'chroma', 'title', 'transition'];
  const TITLE_KEYS = ['on', 'text', 'x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor',
    'bgOpacity', 'uppercase', 'font'];
  const TRACK_KEYS = ['id', 'kind', 'name', 'height', 'muted', 'locked', 'visible', 'clips'];
  const MEDIA_KEYS = ['id', 'path', 'name', 'kind', 'duration', 'width', 'height', 'fps',
    'hasVideo', 'hasAudio', 'thumbUrl'];
  const CUE_KEYS = ['id', 'start', 'end', 'text'];
  const PROJECT_KEYS = ['name', 'width', 'height', 'fps', 'preset', 'tracks', 'media', 'subtitles',
    'markers', 'brand', 'mix', 'subtitleStyle'];
  for (const track of p.tracks) {
    assert.deepEqual(Object.keys(track), track.kind === 'audio' ? [...TRACK_KEYS, 'role'] : TRACK_KEYS);
    assert.ok(track.height === (track.kind === 'video' ? 64 : 48));
    assert.equal(track.muted, false);
    assert.equal(track.locked, false);
    assert.equal(track.visible, true);
    for (const clip of track.clips) {
      assert.deepEqual(Object.keys(clip), CLIP_KEYS, 'clip keys === makeClip shape');
      assert.deepEqual(Object.keys(clip.transform), ['x', 'y', 'scale', 'rotation']);
      assert.deepEqual(Object.keys(clip.title), TITLE_KEYS);
      assert.deepEqual(Object.keys(clip.chroma), ['on', 'color', 'similarity', 'blend', 'bg']);
      assert.deepEqual(Object.keys(clip.chroma.bg), ['type', 'color', 'mediaId']);
      assert.equal(clip.speed, 1);
      assert.equal(clip.fit, 'contain');
      assert.equal(clip.transition, null);
    }
  }
  for (const m of p.media) assert.deepEqual(Object.keys(m), MEDIA_KEYS);
  for (const cue of p.subtitles) assert.deepEqual(Object.keys(cue), CUE_KEYS);
  assert.deepEqual(Object.keys(p), PROJECT_KEYS, 'inner project keys === the perf-probe envelope order');
  assert.equal(p.width, 1920);
  assert.equal(p.height, 1080);
  assert.equal(p.fps, 30);
  assert.equal(p.preset, 'youtube');
  assert.deepEqual(p.markers, []);
});

test('generator geometry: exact counts, unique ids, packed sequential starts, media clamps', () => {
  const p = SM.generateSyntheticProject({ seed: 42, clips: 1160, tracks: 5 });
  const all = p.tracks.flatMap((t) => t.clips);
  assert.equal(all.length, 1160, 'clip count is EXACT');
  assert.equal(p.tracks.length, 5);
  const ids = new Set();
  for (const track of p.tracks) {
    let cursor = 0;
    for (const clip of track.clips) {
      assert.ok(!ids.has(clip.id), `duplicate clip id ${clip.id}`);
      ids.add(clip.id);
      assert.equal(clip.start, cursor, 'packed sequential starts (no gaps, no overlaps)');
      cursor += clip.duration;
      const media = p.media.find((m) => m.id === clip.mediaId);
      assert.ok(media, 'every clip references a generated media row');
      assert.ok(clip.duration > 0);
      assert.ok(clip.inPoint + clip.duration <= media.duration + 1e-9,
        'clip stays inside its media duration (the probe clamp rule)');
      if (track.kind === 'video') {
        assert.ok(Number.isInteger(clip.duration) && clip.duration >= 1 && clip.duration <= 5,
          'video durations: uniform-integer 1-5 s');
        assert.equal(clip.inPoint, 0);
      } else {
        assert.equal(clip.duration, 2, 'audio bed: the probe fixed CLIP_SEC');
      }
    }
  }
  // Audio inPoint cycling stays inside the music media (the probe mirror).
  const audioTrack = p.tracks.find((t) => t.kind === 'audio');
  const music = audioTrack.clips[0] && p.media.find((m) => m.id === audioTrack.clips[0].mediaId);
  for (const clip of audioTrack.clips) {
    assert.ok(clip.inPoint >= 0 && clip.inPoint < music.duration);
  }
  // Video-heavy distribution (weights 8 video / 1 audio): the audio bed is small.
  assert.ok(audioTrack.clips.length < 1160 / 10, 'audio bed stays a small share (probe-like)');
});

test('generator largest-remainder distribution sums EXACTLY at awkward N', () => {
  for (const clips of [1, 7, 997, 1001]) {
    const p = SM.generateSyntheticProject({ seed: 5, clips, tracks: 5 });
    const total = p.tracks.reduce((n, t) => n + t.clips.length, 0);
    assert.equal(total, clips, `N=${clips} must distribute exactly`);
  }
});

test('generator title density tracks titleShare (PRNG-driven, probe-like 10%)', () => {
  const p = SM.generateSyntheticProject({ seed: 42, clips: 1160, tracks: 5 });
  const all = p.tracks.flatMap((t) => t.clips);
  const titled = all.filter((c) => c.title.on).length;
  const share = titled / all.length;
  assert.ok(share > 0.05 && share < 0.16, `title share ${share} near the 0.10 default`);
  for (const c of all.filter((x) => x.title.on)) {
    assert.match(c.title.text, /^synthetic title \d+$/);
  }
  const zero = SM.generateSyntheticProject({ seed: 42, clips: 200, tracks: 2, titleShare: 0 });
  assert.ok(zero.tracks.every((t) => t.clips.every((c) => !c.title.on)), 'titleShare 0 -> no titles');
});

test('generator junk tolerance: warnings via opts.warn, clamped values, never throws', () => {
  const warns = [];
  const spec = SM.generateSyntheticProjectSpec({
    clips: 'abc', tracks: -3, cues: 99999, seed: {}, mediaCount: 'x', titleShare: 7,
    warn: (m) => warns.push(m)
  });
  assert.ok(warns.length >= 5, `expected a warning per junk field, got ${warns.length}`);
  assert.equal(spec.requested.clips, 1160, 'junk clips -> the measured-anchor default');
  assert.equal(spec.requested.tracks, 5, 'negative tracks are junk -> the default (the mediaorg healthInt stance: negatives never sneak through)');
  assert.equal(spec.requested.cues, 5000, 'cues clamped to the loader limit');
  assert.equal(spec.seedUsed, SM.SCALE_DEFAULT_SEED, 'junk seed -> the documented default');
  assert.equal(spec.requested.titleShare, 0.1, 'junk titleShare -> the default');
  assert.ok(spec.project.tracks.length >= 1);
});

test('generator caps: clips/tracks/mediaCount clamp to the loader LIMITS with warnings', () => {
  const warns = [];
  const spec = SM.generateSyntheticProjectSpec({ seed: 1, clips: 99999, tracks: 999, warn: (m) => warns.push(m) });
  assert.equal(spec.requested.clips, 5000);
  assert.equal(spec.requested.tracks, 64);
  assert.ok(warns.some((w) => w.includes('clamped')), 'clamping is loud');
  const spec2 = SM.generateSyntheticProjectSpec({ seed: 1, clips: 10, mediaCount: 99999, warn: () => {} });
  assert.equal(spec2.requested.mediaCount, 5000);
  assert.equal(spec2.project.media.length, 5000);
});

test('generator wrap envelope matches the .ncproj writer shape', () => {
  const wrapped = SM.generateSyntheticProject({ seed: 42, clips: 50, tracks: 2, wrap: true });
  assert.deepEqual(Object.keys(wrapped), ['format', 'version', 'project']);
  assert.equal(wrapped.format, 'novacut-project');
  assert.equal(wrapped.version, 2);
  const inner = SM.generateSyntheticProject({ seed: 42, clips: 50, tracks: 2 });
  assert.deepEqual(wrapped.project, inner, 'the envelope wraps the identical inner project');
});

test('generator media paths satisfy the loader absolute-path rule (F5 SSRF guard)', () => {
  // validate.js DROPS media rows with relative paths (and every clip
  // referencing them) - the generator's paths must be absolute local paths.
  const def = SM.generateSyntheticProject({ seed: 42, clips: 10, tracks: 2 });
  for (const m of def.media) {
    assert.ok(m.path.startsWith('/nova-synthetic/'), `default path must be the POSIX placeholder: ${m.path}`);
    assert.equal(m.name, m.path.slice(m.path.lastIndexOf('/') + 1));
  }
  // opts.mediaPaths: verbatim cycle, names derived from the path.
  const real = SM.generateSyntheticProject({ seed: 1, clips: 10, tracks: 2,
    mediaPaths: ['C:/proj/testmedia/clip1.mp4', '/tmp/still.png'] });
  assert.equal(real.media[0].path, 'C:/proj/testmedia/clip1.mp4');
  assert.equal(real.media[0].name, 'clip1.mp4');
  assert.equal(real.media[1].path, '/tmp/still.png');
  assert.equal(real.media[1].name, 'still.png');
  // opts.mediaDir: joined onto the synthetic names; backslashes fold, trailing
  // separators strip.
  const dir = SM.generateSyntheticProject({ seed: 1, clips: 10, tracks: 2, mediaDir: 'C:\\proj\\media\\\\' });
  assert.ok(dir.media.every((m) => m.path.startsWith('C:/proj/media/')), dir.media[0].path);
  // Junk path sources degrade with warnings to the default directory.
  const warns = [];
  const junk = SM.generateSyntheticProjectSpec({ seed: 1, clips: 10, tracks: 2,
    mediaPaths: 'nope', mediaDir: 42, warn: (m) => warns.push(m) });
  assert.ok(warns.length >= 2);
  assert.ok(junk.project.media.every((m) => m.path.startsWith('/nova-synthetic/')));
});

test('generator string seeds and defaults work end to end', () => {
  const a = SM.generateSyntheticProject({ seed: 'ladder-10k', clips: 100 });
  const b = SM.generateSyntheticProject({ seed: SM.seedFromString('ladder-10k'), clips: 100 });
  assert.equal(JSON.stringify(a), JSON.stringify(b), 'string seed === its djb2 uint32');
  const d = SM.generateSyntheticProject();
  assert.equal(d.tracks.length, 5, 'default track count is the measured anchor');
  assert.equal(d.tracks.reduce((n, t) => n + t.clips.length, 0), 1160, 'default clip count is the measured anchor');
  assert.equal(d.subtitles.length, 0, 'default cues: the measured project had none');
});

// ---------------------------------------------------------------------------
// 3. Viewport geometry + LOD tier prediction (parity with the live helpers)
// ---------------------------------------------------------------------------

test('estimateViewport fits the measured A4 sweep (pxPerClip <= 3%, visible <= 10%)', () => {
  for (const row of SWEEP) {
    const vp = SM.estimateViewport(ANCHOR_SHAPE, { width: 1551, height: 267, zoom: row.zoom });
    const pxErr = Math.abs(vp.pxPerClip - row.pxPerClip) / row.pxPerClip;
    const visErr = Math.abs(vp.visibleClips - row.visible) / row.visible;
    assert.ok(pxErr <= 0.03, `zoom ${row.zoom}: pxPerClip ${vp.pxPerClip} vs measured ${row.pxPerClip}`);
    assert.ok(visErr <= 0.1, `zoom ${row.zoom}: visible ${vp.visibleClips} vs measured ${row.visible}`);
    assert.equal(vp.pps, 50 * row.zoom);
  }
});

test('estimateViewport junk degrades with warnings; results frozen', () => {
  const warns = [];
  const vp = SM.estimateViewport(null, 42, { warn: (m) => warns.push(m) });
  assert.ok(warns.length >= 2, 'both junk inputs warn');
  assert.equal(vp.visibleClips, 0, 'junk shape -> zeros');
  assert.equal(vp.width, undefined, 'the result carries model fields, not the junk viewport');
  assert.ok(deepFrozen(vp));
  const vp2 = SM.estimateViewport({ clips: 100, zoomJunk: 1 }, { width: 800, zoom: 'x' }, { warn: () => {} });
  assert.equal(vp2.pps, 50, 'junk zoom normalizes to 1 (the lodTier precedent)');
  const vp3 = SM.estimateViewport(250, undefined); // bare-number convenience + default viewport
  // Derived geometry: durationSec = 250 * 2 s = 500 s -> timeline 25000 px at
  // pps 50; the 1551 px default viewport shows 1551/25000 of it -> 16 clips.
  assert.equal(vp3.timelineWidthPx, 25000);
  assert.equal(vp3.visibleClips, 16);
});

test('predictLodTier parity with the live timeline.js lodTier across the matrix', () => {
  const counts = [0, 1, 50, 220, 399, 400, 401, 500, 1499, 1500, 2000];
  const widths = [3, 6, 20, 30, 100];
  const zooms = [0.2, 1, 4];
  const flagSets = [undefined, { titles: true, thumbs: false, keyframes: false, transitions: false },
    { titles: false, thumbs: false, keyframes: false, transitions: false }];
  let compared = 0;
  for (const visibleClipCount of counts) {
    for (const pxPerClip of widths) {
      for (const zoom of zooms) {
        for (const decorationFlags of flagSets) {
          const state = { visibleClipCount, pxPerClip, zoom };
          if (decorationFlags !== undefined) state.decorationFlags = decorationFlags;
          const mine = SM.predictLodTier(state).tier;
          const live = liveLodTier(state);
          assert.equal(mine, live, `tier mismatch at ${JSON.stringify(state)}`);
          compared++;
        }
      }
    }
  }
  assert.ok(compared >= 400, 'the matrix is wide enough to matter');
  // The density thresholds at work (the timeline-lod pins, through my mirror).
  assert.equal(SM.predictLodTier({ visibleClipCount: 399, pxPerClip: 100, zoom: 1 }).tier, 0);
  assert.equal(SM.predictLodTier({ visibleClipCount: 400, pxPerClip: 100, zoom: 1 }).tier, 1);
  assert.equal(SM.predictLodTier({ visibleClipCount: 1499, pxPerClip: 100, zoom: 1 }).tier, 1);
  assert.equal(SM.predictLodTier({ visibleClipCount: 1500, pxPerClip: 100, zoom: 1 }).tier, 2);
  // DETAIL_ZOOM suppresses density-only escalation (width tiers still apply).
  assert.equal(SM.predictLodTier({ visibleClipCount: 2000, pxPerClip: 100, zoom: 4 }).tier, 0);
  assert.equal(SM.predictLodTier({ visibleClipCount: 2000, pxPerClip: 3, zoom: 4 }).tier, 2);
});

test('predictLodTier junk degrades with warnings, never throws', () => {
  const warns = [];
  const r = SM.predictLodTier(42, { warn: (m) => warns.push(m) });
  assert.equal(r.tier, 0);
  assert.ok(warns.length >= 1);
  const r2 = SM.predictLodTier({ visibleClipCount: 'x', pxPerClip: 'y', zoom: 'z' }, { warn: () => {} });
  assert.equal(r2.tier, 0, 'junk count -> 0 -> the free-decoration tier');
  assert.ok(deepFrozen(r2));
});

// ---------------------------------------------------------------------------
// 4. Cost estimates (monotonicity + calibration anchors)
// ---------------------------------------------------------------------------

test('paint estimate brackets the measured anchor and crosses budgets at the documented N', () => {
  // A4 anchor: 316 visible @ tier 1 -> 1.8 + 316*0.005 = 3.38 ms, bracketing
  // the measured p50 1.7 / p90 3.8 / p95 3.9.
  const anchor = SM.paintEstimateMs(316, 1);
  assert.ok(Math.abs(anchor - 3.38) < 1e-9);
  assert.ok(anchor >= 1.7 && anchor <= 3.9, 'the estimate brackets the measured band');
  // 12 ms crossings (first-over / max-within): 850/849, 2040/2039, 5100/5099.
  assert.equal(SM.maxVisibleWithinPaintBudget(12, 0), 849);
  assert.equal(SM.maxVisibleWithinPaintBudget(12, 1), 2039);
  assert.equal(SM.maxVisibleWithinPaintBudget(12, 2), 5099);
  assert.ok(SM.paintEstimateMs(850, 0) >= 12);
  assert.ok(SM.paintEstimateMs(849, 0) < 12);
  // Frame-budget (1000/60) first-over: 1239 / 2974 / 7434.
  assert.equal(SM.maxVisibleWithinPaintBudget(1000 / 60, 0), 1238);
  assert.equal(SM.maxVisibleWithinPaintBudget(1000 / 60, 1), 2973);
  assert.equal(SM.maxVisibleWithinPaintBudget(1000 / 60, 2), 7433);
  assert.ok(SM.paintEstimateMs(1239, 0) >= 1000 / 60);
  assert.ok(SM.paintEstimateMs(2974, 1) >= 1000 / 60);
  assert.ok(SM.paintEstimateMs(7434, 2) >= 1000 / 60);
  // Junk visible/tier degrade without throwing.
  const warns = [];
  assert.equal(SM.paintEstimateMs('x', 'y', { warn: (m) => warns.push(m) }), 1.8);
  assert.ok(warns.length >= 1);
});

test('cost monotonicity: every N-scaling operation grows with clips (and bytes with cues/tracks/media)', () => {
  const ns = [0, 100, 1000, 5000];
  const series = (fn) => ns.map((n) => fn(n).ms);
  const insert = series((n) => SM.insertCostMs({ clips: n }));
  const health = series((n) => SM.healthScanCostMs({ clips: n }));
  const deser = series((n) => SM.estimateDeserializeMs({ clips: n }));
  const ser = series((n) => SM.estimateSerializeMs({ clips: n }));
  for (const [name, s] of [['insert', insert], ['health-scan', health], ['deserialize', deser], ['serialize', ser]]) {
    for (let i = 1; i < s.length; i++) {
      assert.ok(s[i] > s[i - 1], `${name} cost must grow: ${s.join(' -> ')}`);
    }
    assert.ok(s.every((x) => Number.isFinite(x) && x >= 0));
  }
  // The byte model scales with cues/tracks/media too.
  const base = SM.estimateSaveBytes({ clips: 100, tracks: 2, cues: 0, media: 2 }).bytes;
  assert.ok(SM.estimateSaveBytes({ clips: 100, tracks: 2, cues: 50, media: 2 }).bytes > base);
  assert.ok(SM.estimateSaveBytes({ clips: 100, tracks: 8, cues: 0, media: 2 }).bytes > base);
  assert.ok(SM.estimateSaveBytes({ clips: 100, tracks: 2, cues: 0, media: 20 }).bytes > base);
});

test('estimateOperationCost: all six ops at the anchor; unknown/junk ops degrade', () => {
  for (const op of SM.SCALE_OPS) {
    const r = SM.estimateOperationCost(op, ANCHOR_SHAPE, ANCHOR_VIEWPORT);
    assert.equal(r.op, op);
    assert.ok(Number.isFinite(r.ms) && r.ms >= 0, `${op}: ${r.ms}`);
    assert.ok(r.breakdown && typeof r.breakdown === 'object', `${op}: breakdown present`);
    assert.ok(deepFrozen(r));
    assert.deepEqual(r.warnings, []);
  }
  // insert > select at the same shape: the history-clone term (pushHistory on
  // addClipToTrack) is what select does NOT pay (store.js verified).
  const ins = SM.estimateOperationCost('insert', ANCHOR_SHAPE, ANCHOR_VIEWPORT);
  const sel = SM.estimateOperationCost('select', ANCHOR_SHAPE, ANCHOR_VIEWPORT);
  assert.ok(ins.ms > sel.ms);
  assert.equal(ins.breakdown.history, ANCHOR_SHAPE.clips * SM.COSTS.INSERT_PER_CLIP_MS);
  assert.equal(sel.breakdown.history, undefined, 'select charges no history term');
  // Unknown op: degrade (ms null + warning), never throw (textpresets stance).
  const warns = [];
  const bad = SM.estimateOperationCost('TELEPORT', ANCHOR_SHAPE, null, { warn: (m) => warns.push(m) });
  assert.equal(bad.ms, null);
  assert.equal(bad.breakdown, null);
  assert.ok(warns.some((w) => w.includes('unknown operation')));
  for (const junkOp of [null, 42, {}, []]) {
    const r = SM.estimateOperationCost(junkOp, ANCHOR_SHAPE, ANCHOR_VIEWPORT, { warn: () => {} });
    assert.equal(r.ms, null);
  }
  // Prototype-chain op ids must not resolve through Object.prototype.
  assert.equal(SM.estimateOperationCost('constructor', ANCHOR_SHAPE, ANCHOR_VIEWPORT, { warn: () => {} }).ms, null);
});

test('lod-transition cost: marginal delta semantics + explicit tier opts', () => {
  const shape = { clips: 1000, durationSec: 100, avgClipSec: 2 }; // zoom 1: all-ish visible, wide rects
  const up = SM.lodTransitionCostMs(shape, ANCHOR_VIEWPORT, { fromTier: 0, toTier: 1 });
  const down = SM.lodTransitionCostMs(shape, ANCHOR_VIEWPORT, { fromTier: 1, toTier: 2 });
  // |rate1 - rate0| > |rate2 - rate1| per clip -> the 0->1 flip is dearer.
  assert.ok(up.ms > down.ms);
  assert.equal(up.breakdown.fromTier, 0);
  assert.equal(up.breakdown.toTier, 1);
  assert.ok(Math.abs(up.breakdown.delta - Math.abs(0.005 - 0.012) * up.breakdown.visibleClips) < 1e-9);
  assert.ok(up.breakdown.repaintAtNewTier >= 0);
  // Defaults derive from the predicted tier (from = to - 1).
  const auto = SM.lodTransitionCostMs(shape, ANCHOR_VIEWPORT);
  assert.equal(auto.breakdown.fromTier, Math.max(0, auto.breakdown.toTier - 1));
  // Junk tiers clamp into [0, 2].
  const junk = SM.lodTransitionCostMs(shape, ANCHOR_VIEWPORT, { fromTier: 'x', toTier: 99 });
  assert.ok(junk.breakdown.toTier <= 2 && junk.breakdown.fromTier >= 0);
});

test('startup estimate: measured base + linear load term; the 2500 ms crossing N', () => {
  // A1: the base IS the measured 576 ms real-path figure.
  const base = SM.estimateStartupMs(0, { load: false });
  assert.equal(base.ms, 576);
  assert.equal(base.breakdown.base, 576);
  // The crossing: 576 + 20 + 0.14n + 20 >= 2500 first at n = 13458
  // (13457 -> 2499.98, 13458 -> 2500.12; linear extrapolation past the
  // measured 1160-clip anchor - documented).
  assert.ok(SM.estimateStartupMs({ clips: 13457 }).ms < 2500);
  assert.ok(SM.estimateStartupMs({ clips: 13458 }).ms >= 2500);
  // Within the loader LIMITS the startup budget can never breach by clips
  // alone: 5000 clips -> ~1316 ms.
  assert.ok(SM.estimateStartupMs({ clips: 5000 }).ms < 2500);
  // Anchor joint check: the A2 184.9 ms load+repaint figure brackets the
  // deserialize-only estimate (182.4 ms at 1160) + residual (20).
  const anchor = SM.estimateDeserializeMs({ clips: 1160 }).ms;
  assert.ok(Math.abs(anchor - 182.4) < 1e-9);
  assert.ok(anchor + 20 > 184.9 * 0.9, 'conservative against the joint anchor');
});

test('serialize/deserialize/health estimates are frozen, warned, and shape-driven', () => {
  const ser = SM.estimateSerializeMs(ANCHOR_SHAPE);
  assert.ok(ser.bytes !== undefined || ser.breakdown.bytes > 0);
  assert.ok(ser.breakdown.bytes > 400 * 1024 && ser.breakdown.bytes < 700 * 1024,
    'the 1160-clip anchor lands in the right KB order (~489 KB)');
  assert.ok(deepFrozen(ser));
  const junkWarns = [];
  const junk = SM.estimateSerializeMs('nonsense', { warn: (m) => junkWarns.push(m) });
  assert.ok(junkWarns.length >= 1);
  assert.ok(Number.isFinite(junk.ms));
  const health = SM.healthScanCostMs(ANCHOR_SHAPE);
  assert.ok(health.ms > 1 && health.ms < 50, 'the 1160-clip scan lands in single-digit ms');
  assert.ok(deepFrozen(health));
});

// ---------------------------------------------------------------------------
// 5. Tier-boundary warnings + budget predicates
// ---------------------------------------------------------------------------

test('tierBoundaryWarnings: the anchor is clear; dense counts flip info/warn at 400/1500', () => {
  const anchor = SM.tierBoundaryWarnings(ANCHOR_SHAPE, ANCHOR_VIEWPORT);
  assert.ok(anchor.ok, 'the measured project crosses no fail boundary');
  assert.equal(anchor.crossings.length, 7, 'tier1/tier2/paint/frame/startup/saveWarn/saveFail');
  assert.equal(anchor.crossings.find((c) => c.id === 'tier1').severity, 'clear');
  assert.equal(anchor.crossings.find((c) => c.id === 'tier2').severity, 'clear');
  // Force the dense counts: zoom 0.2 (pps 10) with a 150 s timeline fits the
  // whole viewport -> visible === clips.
  const wide = { clips: 400, durationSec: 150, avgClipSec: 3 }; // pxPerClip 30 -> width tier 0
  const t1 = SM.tierBoundaryWarnings(wide, { width: 1551, height: 267, zoom: 0.2 });
  assert.equal(t1.visibleClips, 400);
  assert.equal(t1.tier, 1, 'density escalates to tier 1 at exactly 400');
  assert.equal(t1.crossings.find((c) => c.id === 'tier1').severity, 'info');
  assert.equal(t1.crossings.find((c) => c.id === 'tier2').severity, 'clear');
  const t2 = SM.tierBoundaryWarnings({ clips: 1500, durationSec: 150, avgClipSec: 3 },
    { width: 1551, height: 267, zoom: 0.2 });
  assert.equal(t2.visibleClips, 1500);
  assert.equal(t2.tier, 2);
  assert.equal(t2.crossings.find((c) => c.id === 'tier2').severity, 'warn');
  assert.match(t2.crossings.find((c) => c.id === 'tier2').message, /by design/);
});

test('tierBoundaryWarnings nAtCrossing figures are self-consistent with the geometry', () => {
  const vp = SM.estimateViewport(ANCHOR_SHAPE, ANCHOR_VIEWPORT);
  const r = SM.tierBoundaryWarnings(ANCHOR_SHAPE, ANCHOR_VIEWPORT);
  const tier1 = r.crossings.find((c) => c.id === 'tier1');
  assert.equal(tier1.nAtCrossing, Math.ceil(400 / vp.visibleFraction), 'tier1 crossing N inverts the visible fraction');
  const startup = r.crossings.find((c) => c.id === 'startup');
  assert.equal(startup.nAtCrossing, 13458, 'the startup crossing N matches the linear model');
  // Save crossings for a clips-only shape: bytes = 450 + 420n.
  const save = SM.tierBoundaryWarnings({ clips: 10, tracks: 0, cues: 0, media: 0 });
  const sw = save.crossings.find((c) => c.id === 'saveWarn');
  const sf = save.crossings.find((c) => c.id === 'saveFail');
  assert.equal(sw.nAtCrossing, Math.ceil((5 * 1024 * 1024 - 450) / 420));
  assert.equal(sf.nAtCrossing, Math.ceil((25 * 1024 * 1024 - 450) / 420));
  assert.ok(sw.nAtCrossing > 12000 && sw.nAtCrossing < 13000);
});

test('staysWithinBudgets: the measured project passes at every sweep zoom', () => {
  for (const row of SWEEP) {
    const v = SM.staysWithinBudgets(ANCHOR_SHAPE, { width: 1551, height: 267, zoom: row.zoom });
    assert.ok(v.ok, `zoom ${row.zoom} must stay within budgets`);
    assert.deepEqual(v.breaches, []);
    assert.equal(v.estimates.tier, row.tier, `predicted tier at zoom ${row.zoom}`);
    assert.ok(v.estimates.paintMs < 12);
  }
});

test('staysWithinBudgets breaches at the documented extreme (detail zoom defeats density escalation)', () => {
  // zoom 4 >= DETAIL_ZOOM suppresses density escalation: 2000 wide clips all
  // visible paint at the TIER 0 rate -> 1.8 + 2000*0.012 = 25.8 ms: over both
  // the 12 ms LOD budget (warn: the guard degrades - by design) AND the
  // 16.7 ms frame ceiling (fail).
  const shape = { clips: 2000, durationSec: 7, avgClipSec: 0.5 }; // pxPerClip 100 -> width tier 0
  const v = SM.staysWithinBudgets(shape, { width: 1551, height: 267, zoom: 4 });
  assert.equal(v.ok, false);
  assert.equal(v.estimates.visibleClips, 2000);
  assert.equal(v.estimates.tier, 0);
  const paint = v.breaches.find((b) => b.id === 'paint');
  const frame = v.breaches.find((b) => b.id === 'frame');
  assert.ok(paint && paint.severity === 'warn');
  assert.ok(frame && frame.severity === 'fail');
  assert.ok(Math.abs(paint.estimate - 25.8) < 1e-9);
});

test('staysWithinBudgets: bare-number convenience, startup + save opt-ins', () => {
  // Bare number (the spec's staysWithinBudgets(n) shape): derived geometry.
  const bare = SM.staysWithinBudgets(1160, ANCHOR_VIEWPORT);
  assert.ok(bare.ok);
  const derived = SM.estimateViewport({ clips: 1160 }, ANCHOR_VIEWPORT);
  assert.equal(bare.estimates.visibleClips, derived.visibleClips);
  // Startup opt-in: 5000 clips (the loader cap) stays under 2500 ms.
  const okStartup = SM.staysWithinBudgets({ clips: 5000 }, ANCHOR_VIEWPORT, { startup: true });
  assert.ok(okStartup.ok);
  assert.ok(okStartup.estimates.startupMs < 2500);
  // ...but the linear extrapolation past the cap breaches.
  const badStartup = SM.staysWithinBudgets({ clips: 13458 }, ANCHOR_VIEWPORT, { startup: true });
  assert.equal(badStartup.ok, false);
  assert.ok(badStartup.breaches.some((b) => b.id === 'startup' && b.severity === 'warn'));
  // Save opt-in: the warn band reports WITHOUT blocking ok (mediaorg stance);
  // the fail band blocks. Clips-only shape: bytes = 450 + 420n, so the warn
  // band first trips at n = ceil((5 MB - 450) / 420) = 12482.
  const nWarn = Math.ceil((5 * 1024 * 1024 - 450) / 420);
  assert.equal(nWarn, 12482);
  const warnBand = SM.staysWithinBudgets({ clips: nWarn, tracks: 0, cues: 0, media: 0 }, ANCHOR_VIEWPORT, { save: true });
  assert.ok(warnBand.ok, 'the save warn band does not flip ok');
  assert.ok(warnBand.breaches.some((b) => b.id === 'saveWarn' && b.severity === 'warn'));
  const failBand = SM.staysWithinBudgets({ clips: 63000, tracks: 0, cues: 0, media: 0 }, ANCHOR_VIEWPORT, { save: true });
  assert.equal(failBand.ok, false);
  assert.ok(failBand.breaches.some((b) => b.id === 'saveFail' && b.severity === 'fail'));
});

test('staysWithinBudgets budget overrides (the advanceLodGuard opts precedent)', () => {
  const v = SM.staysWithinBudgets(ANCHOR_SHAPE, ANCHOR_VIEWPORT, { budgets: { paintMs: 1, frameMs: 2 } });
  assert.equal(v.ok, false, 'an absurdly tight budget must breach');
  assert.equal(v.budgets.paintMs, 1);
  const loose = SM.staysWithinBudgets(ANCHOR_SHAPE, ANCHOR_VIEWPORT, { budgets: { paintMs: 1000, frameMs: 2000 } });
  assert.ok(loose.ok);
});

// ---------------------------------------------------------------------------
// 6. Junk tolerance sweep + frozen-input purity + the project bridge
// ---------------------------------------------------------------------------

test('junk tolerance: every entry point degrades through warnings, never throws', () => {
  const junkInputs = [null, undefined, 42, 'str', [], true, () => {}];
  const calls = [
    (j) => SM.estimateOperationCost('insert', j, j, { warn: () => {} }),
    (j) => SM.estimateViewport(j, j, { warn: () => {} }),
    (j) => SM.predictLodTier(j, { warn: () => {} }),
    (j) => SM.tierBoundaryWarnings(j, j, { warn: () => {} }),
    (j) => SM.staysWithinBudgets(j, j, { warn: () => {} }),
    (j) => SM.insertCostMs(j, j, { warn: () => {} }),
    (j) => SM.selectCostMs(j, j, { warn: () => {} }),
    (j) => SM.lodTransitionCostMs(j, j, { warn: () => {} }),
    (j) => SM.healthScanCostMs(j, { warn: () => {} }),
    (j) => SM.estimateSerializeMs(j, { warn: () => {} }),
    (j) => SM.estimateDeserializeMs(j, { warn: () => {} }),
    (j) => SM.estimateStartupMs(j, { warn: () => {} }),
    (j) => SM.estimateSaveBytes(j, { warn: () => {} }),
    (j) => SM.shapeFromProject(j, { warn: () => {} }),
    (j) => SM.paintEstimateMs(j, j, { warn: () => {} })
  ];
  for (const j of junkInputs) {
    for (const call of calls) {
      const r = call(j); // must not throw
      assert.ok(r !== undefined);
    }
  }
  // A junk shape through the verdict path still produces a frozen verdict.
  const v = SM.staysWithinBudgets('nonsense', 'viewport', { warn: () => {} });
  assert.ok(deepFrozen(v));
  assert.ok(v.warnings.length >= 2);
  assert.equal(v.ok, true, 'a zero-clip shape stays within every budget');
});

test('frozen-input purity: deep-frozen inputs are never mutated; outputs deep-equal across calls', () => {
  const freezeDeep = (o) => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.values(o).forEach(freezeDeep);
    }
    return o;
  };
  const shape = freezeDeep({ ...ANCHOR_SHAPE });
  const viewport = freezeDeep({ ...ANCHOR_VIEWPORT });
  const run = () => [
    SM.estimateOperationCost('insert', shape, viewport),
    SM.estimateOperationCost('health-scan', shape, viewport),
    SM.estimateViewport(shape, viewport),
    SM.tierBoundaryWarnings(shape, viewport),
    SM.staysWithinBudgets(shape, viewport)
  ];
  const a = run(); // would throw on any frozen-input mutation
  const b = run();
  assert.equal(JSON.stringify(a), JSON.stringify(b), 'frozen inputs -> deep-equal outputs');
  for (const r of a) assert.ok(deepFrozen(r), 'every result is deep-frozen');
});

test('shapeFromProject counts a generated project exactly (the consumer bridge)', () => {
  const project = SM.generateSyntheticProject({ seed: 42, clips: 300, tracks: 5, cues: 12 });
  const { shape, warnings } = SM.shapeFromProject(project);
  assert.deepEqual(warnings, []);
  assert.equal(shape.clips, 300);
  assert.equal(shape.tracks, 5);
  assert.equal(shape.cues, 12);
  assert.equal(shape.media, project.media.length);
  assert.ok(shape.durationSec > 0);
  assert.ok(shape.avgClipSec >= 1 && shape.avgClipSec <= 3.5,
    `mean clip duration ${shape.avgClipSec} inside the 1-5 s video / 2 s audio band`);
  // The bridge feeds the cost model: the generated project's own geometry
  // must stay within budgets at the probe viewport.
  const v = SM.staysWithinBudgets(shape, ANCHOR_VIEWPORT);
  assert.ok(v.ok);
  // Junk projects degrade (the mediaorg projectClips stance).
  const jw = [];
  const j = SM.shapeFromProject(null, { warn: (m) => jw.push(m) });
  assert.ok(jw.length >= 1);
  assert.equal(j.shape.clips, 0);
  const j2 = SM.shapeFromProject({ tracks: 'x', media: 5, subtitles: null }, { warn: () => {} });
  assert.equal(j2.shape.clips, 0);
  assert.equal(j2.shape.tracks, 0);
});

test('CALIBRATION documents the measured anchors the constants trace to', () => {
  const c = SM.CALIBRATION.anchors;
  assert.equal(c.startupMs, 576);
  assert.equal(c.loadRepaintJointMs, 184.9);
  assert.equal(c.project.clips, 1160);
  assert.equal(c.project.tracks, 5);
  assert.equal(c.project.durationSec, 560);
  assert.equal(c.paint.p95, 3.9);
  assert.equal(c.sweep.length, 4);
  assert.ok(deepFrozen(SM.CALIBRATION));
  // The cost constants referenced by the pins above.
  assert.equal(SM.COSTS.PAINT_FIXED_MS, 1.8);
  assert.deepEqual([...SM.COSTS.PER_CLIP_PAINT_MS], [0.012, 0.005, 0.002]);
  assert.equal(SM.COSTS.STARTUP_BASE_MS, 576);
  assert.equal(SM.COSTS.DESER_PER_CLIP_MS, 0.14);
  assert.equal(SM.VIEWPORT_MIRROR.PPS_PER_ZOOM, 50);
  assert.equal(SM.DEFAULT_VIEWPORT.width, 1551);
  assert.equal(SM.DEFAULT_VIEWPORT.height, 267);
});