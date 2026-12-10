// tests/deliveryspecs.test.mjs - Sprint 109-A delivery-spec engine: registry
// validity (every entry against the exported shape validator), the platform
// geometry/data pins, conformance matrices per platform (pass/warn/fail
// edges: fps range boundaries, resolution tier hit/off-tier/miss, aspect
// mismatch + near-miss reframe, quality-tier vs bitrate-band guidance,
// container + audio format judgement), detailKey shape (all keys delivery.*),
// applySpecToSettings purity + the export-modal vocabulary mapping, the
// packTargetSpecId legacy null-stability + an untouched legacy plan pin,
// determinism, deep-freeze and junk tolerance (forbidden keys refused).
// Hermetic: no DOM, no ffmpeg, no file side effects.
//
// node:test TRAP GUARD: every test() call below is the TWO-argument form
// test(name, fn) - never test(name, opts, fn) (four args pass vacuously).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, project as mkProject, media, track, clip } from './helpers.mjs';

const ds = await core('deliveryspecs');
const pp = await core('publishpack');

const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

const ALL_SPEC_IDS = [
  'youtube', 'youtube_shorts', 'instagram_reels', 'instagram_stories',
  'instagram_feed', 'tiktok', 'twitter_x', 'facebook_feed'
];
const N63_SOURCES = new Set([
  'https://www.revid.ai/blog/what-is-youtube-video-format',
  'https://defencebytestudio.com/guides/youtube-video-size/',
  'https://reap.video/blog/instagram-reels-size',
  'https://www.renderforest.com/blog/tiktok-video-specs-dimensions',
  'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
]);
const DIMENSIONS = ['resolution', 'aspect', 'fps', 'quality', 'container', 'audio'];

// A conforming baseline: 1080p30 high-quality MP4 (the house default frame).
const proj = (extra = {}) => ({
  name: 'spec-test', width: 1920, height: 1080, fps: 30,
  mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
  ...extra
});
const set = (extra = {}) => ({
  width: 1920, height: 1080, fps: 30, quality: 'high', format: 'mp4', ...extra
});
const dims = (result) => result.checks.map((c) => c.dimension);
const verdictOf = (result, dimension) => result.checks.find((c) => c.dimension === dimension).verdict;

// ---------------------------------------------------------------- registry

test('PLATFORM_SPECS holds exactly the eight roadmap platforms', () => {
  assert.deepEqual(Object.keys(ds.PLATFORM_SPECS).sort(), [...ALL_SPEC_IDS].sort());
  assert.deepEqual([...ds.PLATFORM_SPEC_IDS].sort(), [...ALL_SPEC_IDS].sort());
});

test('every registry entry passes the exported shape validator', () => {
  for (const id of ALL_SPEC_IDS) {
    const entry = ds.PLATFORM_SPECS[id];
    assert.deepEqual(ds.validatePlatformSpec(entry), [], `entry ${id} must be valid`);
    assert.equal(entry.id, id);
  }
});

test('the registry is deeply frozen and mutation attempts throw', () => {
  assert.equal(Object.isFrozen(ds.PLATFORM_SPECS), true);
  assert.equal(Object.isFrozen(ds.PLATFORM_SPEC_IDS), true);
  for (const id of ALL_SPEC_IDS) {
    const e = ds.PLATFORM_SPECS[id];
    assert.equal(Object.isFrozen(e), true);
    assert.equal(Object.isFrozen(e.aspect), true);
    assert.equal(Object.isFrozen(e.resolutionTiers), true);
    for (const t of e.resolutionTiers) assert.equal(Object.isFrozen(t), true);
    assert.equal(Object.isFrozen(e.fpsRange), true);
    assert.equal(Object.isFrozen(e.bitrateGuidance), true);
    assert.equal(Object.isFrozen(e.baseline), true);
    assert.equal(Object.isFrozen(e.sources), true);
  }
  assert.throws(() => { ds.PLATFORM_SPECS.tiktok.id = 'nope'; }, TypeError);
  assert.throws(() => { ds.PLATFORM_SPECS.tiktok.resolutionTiers.push({ width: 1, height: 1 }); }, TypeError);
  assert.throws(() => { ds.PLATFORM_SPECS.youtube.sources.push('http://evil'); }, TypeError);
});

test('labelKeys are unique delivery.* catalog-style keys, never English text', () => {
  const seen = new Set();
  for (const id of ALL_SPEC_IDS) {
    const key = ds.PLATFORM_SPECS[id].labelKey;
    assert.match(key, /^delivery\.platform\.[a-z0-9_]+$/);
    assert.equal(seen.has(key), false, `labelKey ${key} duplicated`);
    seen.add(key);
  }
});

test('sources are the roadmap N63 research URLs and cover all five refs', () => {
  const union = new Set();
  for (const id of ALL_SPEC_IDS) {
    for (const url of ds.PLATFORM_SPECS[id].sources) {
      assert.equal(N63_SOURCES.has(url), true, `source ${url} is not an N63 ref`);
      union.add(url);
    }
  }
  for (const url of N63_SOURCES) assert.equal(union.has(url), true, `N63 source ${url} unused`);
});

test('platform geometry pins: aspects, tiers, tiktok fps band, youtube bitrate band', () => {
  const t = ds.PLATFORM_SPECS;
  assert.deepEqual(t.youtube.aspect, { w: 16, h: 9 });
  assert.deepEqual(
    t.youtube.resolutionTiers.map((x) => `${x.width}x${x.height}`),
    ['3840x2160', '2560x1440', '1920x1080']
  );
  assert.deepEqual(t.youtube.bitrateGuidance, { minMbps: 8, maxMbps: 12 }); // the roadmap 8-12 Mbps @1080p60 band
  for (const id of ['youtube_shorts', 'instagram_reels', 'instagram_stories', 'tiktok']) {
    assert.deepEqual(t[id].aspect, { w: 9, h: 16 }, `${id} must be 9:16`);
    assert.ok(t[id].resolutionTiers.some((x) => x.width === 1080 && x.height === 1920), `${id} must carry 1080x1920`);
  }
  assert.deepEqual(t.instagram_feed.aspect, { w: 1, h: 1 }); // 1:1 primary
  assert.ok(t.instagram_feed.resolutionTiers.some((x) => x.width === 1080 && x.height === 1080), 'feed 1:1 tier');
  assert.ok(t.instagram_feed.resolutionTiers.some((x) => x.width === 1080 && x.height === 1350), 'feed 4:5 note tier');
  assert.deepEqual(t.tiktok.fpsRange, { min: 23, max: 60 }); // the roadmap-pinned 23-60 range
  assert.deepEqual(t.twitter_x.aspect, { w: 16, h: 9 });
  assert.deepEqual(t.facebook_feed.aspect, { w: 16, h: 9 });
});

test('validatePlatformSpec refuses junk entries', () => {
  const good = ds.PLATFORM_SPECS.youtube;
  assert.deepEqual(ds.validatePlatformSpec(null), ['entry is not an object']);
  assert.deepEqual(ds.validatePlatformSpec('youtube'), ['entry is not an object']);
  const mutate = (fn) => {
    const copy = JSON.parse(JSON.stringify(good));
    fn(copy);
    return ds.validatePlatformSpec(copy);
  };
  assert.ok(mutate((c) => { c.id = 'Not An Id'; }).length >= 1);
  assert.ok(mutate((c) => { c.labelKey = 'Some English Label'; }).length >= 1);
  assert.ok(mutate((c) => { c.aspect = { w: 0, h: 9 }; }).length >= 1);
  assert.ok(mutate((c) => { c.resolutionTiers = []; }).length >= 1);
  assert.ok(mutate((c) => { c.fpsRange = { min: 60, max: 24 }; }).length >= 1);
  assert.ok(mutate((c) => { c.bitrateGuidance = { minMbps: 12, maxMbps: 8 }; }).length >= 1);
  assert.ok(mutate((c) => { delete c.baseline.audio; }).length >= 1);
  assert.ok(mutate((c) => { c.codecNotes = '   '; }).length >= 1);
  assert.ok(mutate((c) => { c.sources = ['ftp://nope']; }).length >= 1);
  assert.ok(mutate((c) => { c.sources = []; }).length >= 1);
});

// ------------------------------------------------- conformance: pass matrices

test('a conforming 1080p30 MP4 passes every youtube dimension', () => {
  const r = ds.checkConformance({ project: proj(), settings: set() }, 'youtube');
  assert.equal(r.specId, 'youtube');
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(dims(r), DIMENSIONS); // fixed deterministic order
  for (const c of r.checks) assert.equal(c.verdict, 'pass');
  assert.deepEqual(r.warnings, []);
});

test('the conformance result shape is exactly the contract', () => {
  const r = ds.checkConformance({ project: proj(), settings: set() }, 'tiktok');
  assert.deepEqual(Object.keys(r).sort(), ['checks', 'specId', 'verdict', 'warnings']);
  for (const c of r.checks) {
    assert.deepEqual(Object.keys(c).sort(), ['detailKey', 'dimension', 'params', 'verdict']);
    assert.equal(typeof c.detailKey, 'string');
    assert.equal(typeof c.params, 'object');
  }
});

test('vertical platforms pass on their 1080x1920 delivery shape', () => {
  for (const id of ['youtube_shorts', 'instagram_reels', 'instagram_stories', 'tiktok']) {
    const r = ds.checkConformance(
      { project: proj({ width: 1080, height: 1920 }), settings: set({ width: 1080, height: 1920 }) },
      id
    );
    assert.equal(r.verdict, 'pass', `${id} must pass`);
  }
});

test('youtube_shorts accepts the 1440x2560 sharpness tier', () => {
  const r = ds.checkConformance(
    { project: proj({ width: 1440, height: 2560 }), settings: set({ width: 1440, height: 2560 }) },
    'youtube_shorts'
  );
  assert.equal(verdictOf(r, 'resolution'), 'pass');
  assert.equal(verdictOf(r, 'aspect'), 'pass');
  assert.equal(r.verdict, 'pass');
});

test('instagram_feed accepts both the 1:1 and the 4:5 tier', () => {
  for (const [w, h] of [[1080, 1080], [1080, 1350]]) {
    const r = ds.checkConformance(
      { project: proj({ width: w, height: h }), settings: set({ width: w, height: h }) },
      'instagram_feed'
    );
    assert.equal(verdictOf(r, 'resolution'), 'pass', `${w}x${h} must hit a tier`);
    assert.equal(verdictOf(r, 'aspect'), 'pass', `${w}x${h} aspect must be accepted`);
  }
});

// ------------------------------------------------- conformance: edge matrices

test('fps range bounds are inclusive on both ends (tiktok 23-60)', () => {
  const run = (fps) => ds.checkConformance(
    { project: proj({ width: 1080, height: 1920, fps }), settings: set({ width: 1080, height: 1920, fps }) },
    'tiktok'
  );
  assert.equal(verdictOf(run(23), 'fps'), 'pass'); // lower bound
  assert.equal(verdictOf(run(60), 'fps'), 'pass'); // upper bound
  assert.equal(verdictOf(run(22), 'fps'), 'fail'); // below
  assert.equal(verdictOf(run(61), 'fps'), 'fail'); // above
  assert.equal(run(22).verdict, 'fail'); // overall = worst dimension
  const failCheck = run(22).checks.find((c) => c.dimension === 'fps');
  assert.equal(failCheck.detailKey, 'delivery.conform.fps.fail');
  assert.deepEqual(failCheck.params, { fps: 22, min: 23, max: 60 });
});

test('youtube fps floor is 24 (23 fails, 24 passes)', () => {
  const run = (fps) => ds.checkConformance(
    { project: proj({ fps }), settings: set({ fps }) }, 'youtube'
  );
  assert.equal(verdictOf(run(24), 'fps'), 'pass');
  assert.equal(verdictOf(run(23), 'fps'), 'fail');
});

test('resolution: tier hit passes, off-tier same-aspect warns, wrong aspect fails', () => {
  // tier hit
  const hit = ds.checkConformance({ project: proj(), settings: set({ width: 2560, height: 1440 }) }, 'youtube');
  assert.equal(verdictOf(hit, 'resolution'), 'pass');
  // off-tier: 960x540 is exactly 16:9 but not a recommended tier -> warn, aspect still passes
  const off = ds.checkConformance({ project: proj(), settings: set({ width: 960, height: 540 }) }, 'youtube');
  assert.equal(verdictOf(off, 'resolution'), 'warn');
  assert.equal(off.checks.find((c) => c.dimension === 'resolution').detailKey, 'delivery.conform.resolution.offtier');
  assert.equal(verdictOf(off, 'aspect'), 'pass');
  assert.equal(off.verdict, 'warn');
  // wrong aspect entirely -> fail
  const wrong = ds.checkConformance(
    { project: proj({ width: 1080, height: 1920 }), settings: set({ width: 1080, height: 1920 }) },
    'youtube'
  );
  assert.equal(verdictOf(wrong, 'resolution'), 'fail');
  assert.equal(verdictOf(wrong, 'aspect'), 'fail');
  assert.equal(wrong.verdict, 'fail');
});

test('aspect: near-miss within tolerance warns with the fit hint, gross mismatch fails', () => {
  // 1920x1079 is ~0.09% off 16:9 -> reframe warn (publish-pack fit vocabulary)
  const near = ds.checkConformance({ project: proj(), settings: set({ height: 1079 }) }, 'youtube');
  const nearCheck = near.checks.find((c) => c.dimension === 'aspect');
  assert.equal(nearCheck.verdict, 'warn');
  assert.equal(nearCheck.detailKey, 'delivery.conform.aspect.reframe');
  assert.equal(nearCheck.params.fitHint, 'blur'); // the publishpack/app.js reframe fit
  assert.ok(nearCheck.params.deviationPct > 0 && nearCheck.params.deviationPct <= 2);
  // orthogonal mismatch -> fail
  const gross = ds.checkConformance(
    { project: proj({ width: 1080, height: 1920 }), settings: set({ width: 1080, height: 1920 }) },
    'youtube'
  );
  const grossCheck = gross.checks.find((c) => c.dimension === 'aspect');
  assert.equal(grossCheck.verdict, 'fail');
  assert.ok(grossCheck.params.closestDeviationPct > 2);
});

test('quality: the CRF tiers judge against the guidance floor', () => {
  const run = (quality) => ds.checkConformance({ project: proj(), settings: set({ quality }) }, 'youtube');
  assert.equal(verdictOf(run('high'), 'quality'), 'pass'); // CRF 18 clears the 8-12 Mbps band
  assert.equal(verdictOf(run('medium'), 'quality'), 'warn'); // CRF 21 one step under
  assert.equal(verdictOf(run('low'), 'quality'), 'fail'); // CRF 26 two steps under
  assert.equal(verdictOf(run('ultra'), 'quality'), 'warn'); // unknown tier -> warn, not fabricate
  assert.equal(run('ultra').checks.find((c) => c.dimension === 'quality').detailKey, 'delivery.conform.quality.unknown');
  // case-insensitive vocabulary match
  assert.equal(verdictOf(run('HIGH'), 'quality'), 'pass');
});

test('quality: an explicit Mbps carrier beats the tier heuristic', () => {
  const run = (bitrateMbps) => ds.checkConformance(
    { project: proj(), settings: set({ bitrateMbps }) }, 'youtube'
  );
  assert.equal(verdictOf(run(10), 'quality'), 'pass'); // inside 8-12
  assert.equal(run(10).checks.find((c) => c.dimension === 'quality').detailKey, 'delivery.conform.quality.bitrate.inband');
  assert.equal(verdictOf(run(20), 'quality'), 'warn'); // above the band: wasted weight
  assert.equal(run(20).checks.find((c) => c.dimension === 'quality').detailKey, 'delivery.conform.quality.bitrate.above');
  assert.equal(verdictOf(run(2), 'quality'), 'fail'); // below the band
  assert.equal(run(2).checks.find((c) => c.dimension === 'quality').detailKey, 'delivery.conform.quality.bitrate.below');
});

test('container + audio dimensions judge the export format honestly', () => {
  const run = (format) => ds.checkConformance({ project: proj(), settings: set({ format }) }, 'youtube');
  assert.equal(verdictOf(run('mp4'), 'container'), 'pass');
  assert.equal(verdictOf(run('mp4'), 'audio'), 'pass'); // exporter pins -c:a aac -b:a 192k
  assert.equal(verdictOf(run('mov'), 'container'), 'warn'); // accepted, MP4 is the baseline
  assert.equal(verdictOf(run('mov'), 'audio'), 'pass');
  assert.equal(verdictOf(run('webm'), 'container'), 'fail'); // VP9/Opus off-baseline
  assert.equal(verdictOf(run('webm'), 'audio'), 'fail');
  assert.equal(run('webm').checks.find((c) => c.dimension === 'audio').detailKey, 'delivery.conform.audio.opus');
  assert.equal(verdictOf(run('mp3'), 'container'), 'fail'); // audio-only
  assert.equal(verdictOf(run('mp3'), 'audio'), 'fail');
  assert.equal(run('mp3').checks.find((c) => c.dimension === 'container').detailKey, 'delivery.conform.container.audioonly');
  assert.equal(verdictOf(run('wav'), 'audio'), 'fail');
  // no usable format -> both degrade to warnings (the mix shape carries no codec)
  const none = ds.checkConformance({ project: proj(), settings: set({ format: undefined }) }, 'youtube');
  assert.equal(verdictOf(none, 'container'), 'warn');
  assert.equal(verdictOf(none, 'audio'), 'warn');
  assert.equal(none.checks.find((c) => c.dimension === 'audio').detailKey, 'delivery.conform.audio.unknown');
  assert.equal(none.verdict, 'warn');
});

test('overall verdict is the worst dimension verdict', () => {
  const allPass = ds.checkConformance({ project: proj(), settings: set() }, 'youtube');
  assert.equal(allPass.verdict, 'pass');
  const oneWarn = ds.checkConformance({ project: proj(), settings: set({ format: 'mov' }) }, 'youtube');
  assert.equal(oneWarn.verdict, 'warn');
  const oneFail = ds.checkConformance({ project: proj(), settings: set({ fps: 120 }) }, 'youtube');
  assert.equal(oneFail.verdict, 'fail');
  const mix = ds.checkConformance(
    { project: proj(), settings: set({ quality: 'low', format: 'webm', fps: 200 }) }, 'youtube'
  );
  assert.equal(mix.verdict, 'fail');
});

test('unknown spec id fails with a warning and no checks', () => {
  const r = ds.checkConformance({ project: proj(), settings: set() }, 'vimeo');
  assert.equal(r.verdict, 'fail');
  assert.equal(r.specId, null);
  assert.deepEqual(r.checks, []);
  assert.equal(r.warnings.length >= 1, true);
  assert.match(r.warnings.join(' '), /unknown delivery spec id/);
  // non-string spec ids degrade the same way
  const j = ds.checkConformance({ project: proj(), settings: set() }, 42);
  assert.equal(j.verdict, 'fail');
  assert.deepEqual(j.checks, []);
});

// ------------------------------------------------------- junk tolerance

test('junk input degrades with warnings and never throws', () => {
  const cases = [
    undefined, null, 42, 'youtube', [],
    { project: null, settings: null },
    { project: proj({ width: 'x', height: NaN, fps: -5 }), settings: set({ quality: 7, format: 123 }) },
    { project: proj({ width: 1e9, height: 1e9 }), settings: set({ width: -3, height: 'abc' }) }
  ];
  for (const input of cases) {
    const r = ds.checkConformance(input, 'youtube');
    assert.equal(typeof r, 'object');
    assert.equal(['pass', 'warn', 'fail'].includes(r.verdict), true);
    assert.equal(Array.isArray(r.checks), true);
    for (const w of r.warnings) assert.equal(typeof w, 'string');
    for (const c of r.checks) assert.match(c.detailKey, /^delivery\./);
  }
  // fully junk project+settings -> every inspectable dimension degrades to warn
  const r = ds.checkConformance({ project: null, settings: null }, 'youtube');
  assert.equal(r.verdict, 'warn');
  assert.equal(r.warnings.length >= 2, true);
});

test('forbidden __proto__/constructor keys are refused anywhere in the tree', () => {
  const poisoned = JSON.parse('{"__proto__":{"polluted":true},"project":{"width":1920,"height":1080},"settings":{"width":1920,"height":1080,"fps":30,"quality":"high","format":"mp4"}}');
  const r = ds.checkConformance(poisoned, 'youtube');
  assert.equal(r.verdict, 'warn'); // refused input degrades, never conforms
  assert.match(r.warnings.join(' '), /forbidden key/);
  assert.equal(Object.prototype.polluted, undefined); // no prototype pollution
  const deep = JSON.parse('{"project":{"mix":{"__proto__":{"x":1}}},"settings":{"width":1920,"height":1080}}');
  const r2 = ds.checkConformance(deep, 'youtube');
  assert.match(r2.warnings.join(' '), /forbidden key/);
  assert.equal(Object.prototype.polluted, undefined);
});

test('checkConformance outputs are deep-frozen and mutation attempts throw', () => {
  const r = ds.checkConformance({ project: proj(), settings: set() }, 'youtube');
  assert.equal(Object.isFrozen(r), true);
  assert.equal(Object.isFrozen(r.checks), true);
  for (const c of r.checks) {
    assert.equal(Object.isFrozen(c), true);
    assert.equal(Object.isFrozen(c.params), true);
  }
  assert.throws(() => { r.verdict = 'pass'; }, TypeError);
  assert.throws(() => { r.checks.push({}); }, TypeError);
  assert.throws(() => { r.checks[0].detailKey = 'x'; }, TypeError);
});

test('checkConformance is deterministic and never mutates its inputs', () => {
  const input = { project: proj(), settings: set({ quality: 'medium', format: 'mov' }) };
  const snapshot = JSON.stringify(input);
  deepFreeze(input);
  const a = ds.checkConformance(input, 'instagram_reels');
  const b = ds.checkConformance(input, 'instagram_reels');
  assert.deepEqual(a, b); // identical inputs -> deep-equal output
  assert.equal(JSON.stringify(input), snapshot); // inputs untouched
});

// ------------------------------------------------- applySpecToSettings

test('applySpecToSettings picks the best-fitting tier for the project aspect', () => {
  // 1080p project -> the 1080p tier (closest pixel area among the 16:9 tiers)
  const a = ds.applySpecToSettings(set(), 'youtube', { project: proj({ width: 1920, height: 1080 }) });
  assert.equal(a.width, 1920);
  assert.equal(a.height, 1080);
  assert.equal(a.resolution, '1920x1080'); // a real modal select value
  // 4K project -> the 4K tier
  const b = ds.applySpecToSettings(set(), 'youtube', { project: proj({ width: 3840, height: 2160 }) });
  assert.equal(`${b.width}x${b.height}`, '3840x2160');
  assert.equal(b.resolution, '3840x2160');
  // 1440p project -> the 1440p tier; NOT a modal select value -> 'custom'
  const c = ds.applySpecToSettings(set(), 'youtube', { project: proj({ width: 2560, height: 1440 }) });
  assert.equal(`${c.width}x${c.height}`, '2560x1440');
  assert.equal(c.resolution, 'custom');
  // no aspect-matching tier -> the spec's primary (first) tier
  const d = ds.applySpecToSettings(set(), 'youtube', { project: proj({ width: 1080, height: 1920 }) });
  assert.equal(`${d.width}x${d.height}`, '3840x2160');
});

test('applySpecToSettings clamps fps into the platform range', () => {
  // settings fps leads (project fps is the fallback), then the clamp applies
  assert.equal(ds.applySpecToSettings(set({ width: 1080, height: 1920, fps: 120 }), 'tiktok').fps, 60);
  assert.equal(ds.applySpecToSettings(set({ width: 1080, height: 1920, fps: 10 }), 'tiktok').fps, 23);
  assert.equal(ds.applySpecToSettings(set({ width: 1080, height: 1920, fps: 30 }), 'tiktok').fps, 30);
  // no fps anywhere -> the 30 default, then clamped
  assert.equal(ds.applySpecToSettings(set({ fps: undefined }), 'tiktok').fps, 30);
  // junk settings fps falls back to the project fps, then clamps
  assert.equal(
    ds.applySpecToSettings(set({ fps: 'abc', width: 1080, height: 1920 }), 'tiktok', { project: proj({ fps: 120 }) }).fps,
    60
  );
  assert.equal(
    ds.applySpecToSettings(set({ fps: 'abc', width: 1080, height: 1920 }), 'tiktok', { project: proj({ fps: 25 }) }).fps,
    25
  );
});

test('applySpecToSettings maps quality onto the export-modal vocabulary', () => {
  for (const id of ALL_SPEC_IDS) {
    const s = ds.applySpecToSettings(set(), id, { project: proj() });
    assert.equal(ds.QUALITY_TIERS.includes(s.quality), true, `${id} quality must ride the modal vocabulary`);
    assert.equal(s.quality, 'high'); // every current guidance band starts >= 8 Mbps -> CRF 18
  }
  // the resolution key rides the modal vocabulary or 'custom'
  for (const id of ALL_SPEC_IDS) {
    const s = ds.applySpecToSettings(set(), id, { project: proj() });
    assert.equal(ds.EXPORT_MODAL_RESOLUTIONS.includes(s.resolution), true);
  }
});

test('applySpecToSettings fallbacks, purity and null-on-unknown-spec', () => {
  // settings aspect drives tier selection when no opts.project
  const a = ds.applySpecToSettings(set({ width: 1080, height: 1920 }), 'tiktok');
  assert.equal(`${a.width}x${a.height}`, '1080x1920');
  // unknown spec -> null
  assert.equal(ds.applySpecToSettings(set(), 'vimeo'), null);
  assert.equal(ds.applySpecToSettings(set(), 42), null);
  assert.equal(ds.applySpecToSettings(set(), undefined), null);
  // junk settings -> the suggestion still returns on an empty base
  const b = ds.applySpecToSettings(42, 'youtube');
  assert.deepEqual(Object.keys(b).sort(), ['fps', 'height', 'quality', 'resolution', 'width']);
  // forbidden keys refuse the base copy but the suggestion still returns
  const poisoned = JSON.parse('{"__proto__":{"polluted":true},"width":1080,"height":1920,"fps":30}');
  const c = ds.applySpecToSettings(poisoned, 'tiktok');
  assert.equal(c.width, 1080);
  assert.equal(Object.prototype.polluted, undefined);
  // unknown settings keys survive the round-trip (the suggestion is a patch)
  const d = ds.applySpecToSettings(set({ loudnorm: true, ducking: false }), 'youtube');
  assert.equal(d.loudnorm, true);
  assert.equal(d.ducking, false);
  // determinism + purity: frozen input, deep-equal output, input untouched
  const input = deepFreeze(set());
  const x = ds.applySpecToSettings(input, 'youtube', { project: deepFreeze(proj()) });
  const y = ds.applySpecToSettings(input, 'youtube', { project: deepFreeze(proj()) });
  assert.deepEqual(x, y);
  assert.notEqual(x, input); // a NEW object, never the input
  assert.equal(Object.isFrozen(x), true);
  assert.throws(() => { x.width = 1; }, TypeError);
});

// ------------------------------------------------- packTargetSpecId bridge

test('packTargetSpecId maps the clearly-existing legacy target', () => {
  assert.equal(ds.packTargetSpecId('vertical1080'), 'instagram_feed'); // its doc names the IG feed
  assert.equal(ds.packTargetSpecId({ id: 'vertical1080' }), 'instagram_feed');
  assert.equal(ds.packTargetSpecId({ targetId: 'vertical1080', spec: {} }), 'instagram_feed');
  assert.equal(ds.PLATFORM_SPEC_IDS.includes(ds.packTargetSpecId('vertical1080')), true);
});

test('packTargetSpecId legacy null-stability: ambiguous + subs targets stay null', () => {
  // vertical916's doc names THREE platforms (Shorts/Reels/TikTok) -> ambiguous
  assert.equal(ds.packTargetSpecId('vertical916'), null);
  // platform-agnostic masters
  assert.equal(ds.packTargetSpecId('master4k'), null);
  assert.equal(ds.packTargetSpecId('master1080'), null);
  // subtitle deliverables carry no video geometry
  assert.equal(ds.packTargetSpecId('subsSrt'), null);
  assert.equal(ds.packTargetSpecId('subsVtt'), null);
  assert.equal(ds.packTargetSpecId('subsBurned'), null);
  // unknown/custom ids
  assert.equal(ds.packTargetSpecId('myCustomTarget'), null);
  // junk
  for (const junk of [null, undefined, 42, {}, { id: 5 }, { targetId: null }, '', '   ']) {
    assert.equal(ds.packTargetSpecId(junk), null);
  }
});

test('legacy publish-pack plans are unaffected by the bridge (pinned)', () => {
  // The S31-A plan for the full legacy target set keeps its shape, order and
  // specs byte-for-byte; the bridge only READS the plan afterwards.
  const m = media('m1', 'a.mp4', 'video', 60);
  const c = clip('c1', 'm1', 0, 60);
  const p = mkProject([track('v1', 'video', [c])], [m], { name: 'Legacy' });
  const legacyIds = ['master4k', 'master1080', 'vertical916', 'vertical1080', 'subsSrt', 'subsVtt', 'subsBurned'];
  const plan = pp.publishPackPlan(p, { targets: legacyIds });
  assert.deepEqual(plan.warnings, []);
  assert.equal(plan.jobs.length, 7);
  assert.deepEqual(plan.jobs.map((j) => j.targetId), legacyIds); // masters -> verticals -> subs
  assert.deepEqual(plan.jobs[0].spec, { width: 3840, height: 2160, quality: 'high' });
  assert.deepEqual(plan.jobs[2].spec, { width: 1080, height: 1920, quality: 'high', fit: 'blur' });
  assert.deepEqual(plan.jobs[3].spec, { width: 1080, height: 1080, quality: 'high', fit: 'blur' });
  assert.equal(plan.jobs[4].spec.format, 'srt');
  assert.equal(plan.jobs[6].spec.burnIn, true);
  // the bridge reads the plan without touching it
  const before = JSON.stringify(plan);
  const mapped = plan.jobs.map((j) => ds.packTargetSpecId(j.targetId));
  assert.deepEqual(mapped, [null, null, null, 'instagram_feed', null, null, null]);
  assert.equal(JSON.stringify(plan), before); // plan bytes unchanged
});

// ------------------------------------------------------- detailKey sweep

test('every detailKey across the whole matrix is a delivery.* catalog key', () => {
  const geometries = [
    { width: 1920, height: 1080 }, { width: 1080, height: 1920 },
    { width: 1080, height: 1080 }, { width: 1080, height: 1350 },
    { width: 3840, height: 2160 }, { width: 960, height: 540 },
    { width: 1920, height: 1079 }, undefined
  ];
  const qualities = ['high', 'medium', 'low', 'ultra', undefined];
  const formats = ['mp4', 'mov', 'webm', 'mp3', 'wav', undefined];
  const fpsValues = [23, 24, 30, 60, 61, 120, undefined];
  const seenKeys = new Set();
  for (const specId of ALL_SPEC_IDS) {
    for (const geo of geometries) {
      for (const quality of qualities) {
        for (const format of formats) {
          for (const fps of fpsValues) {
            const settings = set({ ...geo, quality, format, fps });
            const project = proj({ width: geo ? geo.width : 1920, height: geo ? geo.height : 1080, fps: 30 });
            const r = ds.checkConformance({ project, settings }, specId);
            for (const c of r.checks) {
              assert.match(c.detailKey, /^delivery\./);
              assert.equal(DIMENSIONS.includes(c.dimension), true);
              assert.equal(['pass', 'warn', 'fail'].includes(c.verdict), true);
              // params stay JSON-safe: numbers, booleans, null or small vocabulary strings
              for (const v of Object.values(c.params)) {
                const ok = typeof v === 'number' || typeof v === 'boolean' || v === null ||
                  (typeof v === 'string' && v.length <= 12);
                assert.equal(ok, true, `param value ${JSON.stringify(v)} must be JSON-safe`);
              }
              seenKeys.add(c.detailKey);
            }
          }
        }
      }
    }
  }
  // the sweep must have exercised a meaningful spread of keys
  assert.ok(seenKeys.size >= 15, `expected a wide key spread, got ${seenKeys.size}`);
  for (const id of ALL_SPEC_IDS) {
    assert.equal(ds.validatePlatformSpec(ds.PLATFORM_SPECS[id]).length, 0);
  }
});