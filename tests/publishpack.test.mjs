// tests/publishpack.test.mjs - Sprint 31A publish pack engine: target
// registry shape, plan ordering (masters -> verticals -> subs), collision-safe
// naming, junk tolerance, determinism, purity (frozen inputs), default packs
// on a synthetic + an empty project, and composition with the S8 queue / S24
// exportSpec shapes. Hermetic: no DOM, no ffmpeg, no file side effects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, project as mkProject, media, track, clip } from './helpers.mjs';

const pp = await core('publishpack');
const subs = await core('subtitles');

// A synthetic project with one clip + a subtitle cue, for the pack runs.
function synthProject() {
  const m = media('m1', 'a.mp4', 'video', 60);
  const c = clip('c1', 'm1', 0, 60);
  return mkProject([track('v1', 'video', [c])], [m], {
    name: 'My Weekly Show',
    subtitleCues: [{ id: 's1', start: 1, end: 3, text: 'hello world' }]
  });
}

const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

const ALL_IDS = ['master4k', 'master1080', 'vertical916', 'vertical1080', 'subsSrt', 'subsVtt', 'subsBurned'];

// ---------------------------------------------------------------- registry

test('PACK_TARGETS holds exactly the seven spec targets', () => {
  assert.deepEqual(Object.keys(pp.PACK_TARGETS).sort(), [...ALL_IDS].sort());
  assert.deepEqual([...pp.PACK_TARGET_IDS].sort(), [...ALL_IDS].sort());
});

test('registry shapes match the task-63 spec exactly', () => {
  const t = pp.PACK_TARGETS;
  // masters
  assert.equal(t.master4k.width, 3840);
  assert.equal(t.master4k.height, 2160);
  assert.equal(t.master4k.quality, 'high');
  assert.equal(t.master1080.width, 1920);
  assert.equal(t.master1080.height, 1080);
  assert.equal(t.master1080.quality, 'high');
  // masters carry no fit (timeline aspect is the source of truth)
  assert.equal(t.master4k.fit, undefined);
  assert.equal(t.master1080.fit, undefined);
  // verticals: S24 blur-fit reframe
  assert.equal(t.vertical916.width, 1080);
  assert.equal(t.vertical916.height, 1920);
  assert.equal(t.vertical916.fit, 'blur');
  assert.equal(t.vertical1080.width, 1080);
  assert.equal(t.vertical1080.height, 1080);
  assert.equal(t.vertical1080.fit, 'blur');
  // subs
  assert.equal(t.subsSrt.kind, 'subs');
  assert.equal(t.subsSrt.format, 'srt');
  assert.equal(t.subsVtt.kind, 'subs');
  assert.equal(t.subsVtt.format, 'vtt');
  assert.equal(t.subsBurned.kind, 'subs');
  assert.equal(t.subsBurned.format, 'ass');
  assert.equal(t.subsBurned.burnIn, true);
  // every entry documents itself and is video/subs kinded
  for (const id of ALL_IDS) {
    assert.ok(typeof t[id].name === 'string' && t[id].name.length, `${id}: name`);
    assert.ok(typeof t[id].doc === 'string' && t[id].doc.length, `${id}: doc`);
    assert.ok(['video', 'subs'].includes(t[id].kind), `${id}: kind`);
    assert.equal(t[id].id, id, `${id}: id round-trips`);
  }
  // vertical fit ids are real reframe modes (S24 subset of util FIT_IDS)
  assert.ok(['blur', 'cover'].includes(t.vertical916.fit));
});

// ---------------------------------------------------------------- ordering

test('plan ordering: masters -> verticals -> subs regardless of input order', () => {
  const { jobs, warnings } = pp.publishPackPlan(synthProject(), {
    targets: ['subsSrt', 'vertical916', 'master1080', 'master4k', 'vertical1080', 'subsVtt', 'subsBurned']
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual(jobs.map(j => j.targetId), [
    'master4k', 'master1080',          // masters (registry order)
    'vertical916', 'vertical1080',     // verticals
    'subsSrt', 'subsVtt', 'subsBurned' // subs
  ]);
  jobs.forEach((j, i) => assert.equal(j.order, i, 'order is the 0-based index'));
});

test('ordering within a category follows registry order (canonical), not input order', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['subsBurned', 'subsSrt', 'master1080', 'master4k']
  });
  assert.deepEqual(jobs.map(j => j.targetId), ['master4k', 'master1080', 'subsSrt', 'subsBurned']);
});

test('video job specs carry width/height/quality (+fit only on verticals)', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['master4k', 'master1080', 'vertical916', 'vertical1080']
  });
  const byId = Object.fromEntries(jobs.map(j => [j.targetId, j]));
  assert.deepEqual(byId.master4k.spec, { width: 3840, height: 2160, quality: 'high' });
  assert.deepEqual(byId.master1080.spec, { width: 1920, height: 1080, quality: 'high' });
  assert.deepEqual(byId.vertical916.spec, { width: 1080, height: 1920, quality: 'high', fit: 'blur' });
  assert.deepEqual(byId.vertical1080.spec, { width: 1080, height: 1080, quality: 'high', fit: 'blur' });
});

test('subs job specs carry format + profile; burned carries burnIn', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['subsSrt', 'subsVtt', 'subsBurned'],
    subtitleProfile: 'youtubeSrt'
  });
  const byId = Object.fromEntries(jobs.map(j => [j.targetId, j]));
  assert.deepEqual(byId.subsSrt.spec, { format: 'srt', profile: 'youtubeSrt' });
  assert.deepEqual(byId.subsVtt.spec, { format: 'vtt', profile: 'youtubeSrt' });
  assert.deepEqual(byId.subsBurned.spec, { format: 'ass', profile: 'youtubeSrt', burnIn: true });
  // profile ids must be real SUBTITLE_PROFILES ids so the GUI can feed
  // cuesToSrtProfiled safely
  for (const j of jobs) {
    assert.ok(subs.SUBTITLE_PROFILE_IDS.includes(j.spec.profile), `${j.targetId}: profile id`);
  }
});

test('no subtitleProfile -> subs specs omit the profile key (GUI default)', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), { targets: ['subsSrt'] });
  assert.deepEqual(jobs[0].spec, { format: 'srt' });
});

// ---------------------------------------------------------------- naming

test('naming: default prefix from the project name, separator and date slug', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['master4k', 'subsSrt'],
    naming: { date: '2026-12-09' }
  });
  assert.deepEqual(jobs.map(j => j.name), ['my-weekly-show-master4k-2026-12-09', 'my-weekly-show-subsSrt-2026-12-09']);
});

test('naming: custom prefix + separator', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['master4k'],
    naming: { prefix: 'Launch V2', separator: '_' }
  });
  assert.equal(jobs[0].name, 'launch-v2_master4k');
});

test('naming: junk separator falls back to "-", junk project warns not throws', () => {
  const { jobs, warnings } = pp.publishPackPlan(null, {
    targets: ['master4k'],
    naming: { separator: '///', prefix: 42 }
  });
  assert.equal(jobs[0].name, 'project-master4k'); // junk prefix/sep sanitized
  assert.ok(warnings.some(w => /project missing or junk/.test(w)));
});

test('naming is collision-safe: same prefix+target twice -> distinct names', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['master4k', 'master4k', 'master4k'],
    naming: { prefix: 'drop' }
  });
  const names = jobs.map(j => j.name);
  assert.deepEqual(names, ['drop-master4k', 'drop-master4k-2', 'drop-master4k-3']);
  assert.equal(new Set(names).size, 3, 'names are unique');
});

test('naming: illegal characters in prefix/date are sanitized', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['subsSrt'],
    naming: { prefix: 'a<b>:c|d', date: '2026/12/09' }
  });
  assert.match(jobs[0].name, /^[A-Za-z0-9._-]+$/);
  assert.ok(!/[\\/:*?"<>|]/.test(jobs[0].name));
});

// ---------------------------------------------------------------- junk tolerance

test('junk tolerance: unknown + non-string targets warn and skip', () => {
  const { jobs, warnings } = pp.publishPackPlan(synthProject(), {
    targets: ['master4k', 'nopeTarget', 42, null, '', 'master1080']
  });
  assert.deepEqual(jobs.map(j => j.targetId), ['master4k', 'master1080']);
  assert.ok(warnings.some(w => /unknown pack target "nopeTarget"/.test(w)));
  assert.ok(warnings.some(w => /unknown pack target ""/.test(w)));
  assert.ok(warnings.some(w => /unknown pack target/.test(w) && /42/.test(w)));
});

test('junk tolerance: empty / absent / non-array targets -> empty jobs', () => {
  const a = pp.publishPackPlan(synthProject(), { targets: [] });
  assert.deepEqual(a.jobs, []);
  assert.deepEqual(a.warnings, []); // empty is clean, not junk
  const b = pp.publishPackPlan(synthProject(), {});
  assert.deepEqual(b.jobs, []);
  const c = pp.publishPackPlan(synthProject(), { targets: 'master4k' });
  assert.deepEqual(c.jobs, []);
  assert.ok(c.warnings.some(w => /not an array/.test(w)));
});

test('junk tolerance: junk opts and junk project never throw', () => {
  for (const proj of [null, undefined, 'junk', 42, [], {}]) {
    for (const opts of [null, undefined, 'junk', 42, [], { targets: null }, { naming: 'x' }]) {
      const r = pp.publishPackPlan(proj, opts);
      assert.ok(Array.isArray(r.jobs) && Array.isArray(r.warnings));
    }
  }
});

test('junk tolerance: unknown subtitleProfile warns + resolves to genericSrt', () => {
  const { jobs, warnings } = pp.publishPackPlan(synthProject(), {
    targets: ['subsSrt'],
    subtitleProfile: 'definitely-not-a-profile'
  });
  assert.equal(jobs[0].spec.profile, 'genericSrt');
  assert.ok(warnings.some(w => /subtitle profile .* is unknown - using genericSrt/.test(w)));
});

test('junk tolerance: blank/absent subtitleProfile stays silent', () => {
  const a = pp.publishPackPlan(synthProject(), { targets: ['subsSrt'], subtitleProfile: '' });
  assert.deepEqual(a.warnings, []);
  assert.equal('profile' in a.jobs[0].spec, false);
  const b = pp.publishPackPlan(synthProject(), { targets: ['subsSrt'], subtitleProfile: null });
  assert.deepEqual(b.warnings, []);
});

// ---------------------------------------------------------------- determinism + purity

test('determinism: identical inputs produce deep-equal plans', () => {
  const proj = synthProject();
  const opts = {
    targets: ['subsVtt', 'master4k', 'vertical1080', 'subsSrt', 'master1080'],
    naming: { prefix: 'Show', separator: '-', date: '2026-12-09' },
    subtitleProfile: 'reelsBurned'
  };
  const a = pp.publishPackPlan(proj, opts);
  const b = pp.publishPackPlan(proj, opts);
  assert.deepEqual(a, b);
});

test('purity: frozen (deep) inputs run clean and come back unchanged', () => {
  const proj = deepFreeze(synthProject());
  const opts = deepFreeze({
    targets: ['master4k', 'vertical916', 'subsBurned'],
    naming: { prefix: 'Frozen', date: '2026-12-09' },
    subtitleProfile: 'youtubeSrt'
  });
  const before = JSON.stringify({ proj, opts });
  const r = pp.publishPackPlan(proj, opts); // must not throw on frozen input
  assert.equal(JSON.stringify({ proj, opts }), before, 'inputs unchanged');
  assert.equal(r.jobs.length, 3);
  // returned objects are fresh (mutating them cannot hurt the registry)
  r.jobs[0].spec.width = 1;
  assert.equal(pp.PACK_TARGETS.master4k.width, 3840);
});

// ---------------------------------------------------------------- default packs

test('DEFAULT_PACKS shape + contents', () => {
  assert.deepEqual(Object.keys(pp.DEFAULT_PACKS), ['weeklyBundle', 'socialPack']);
  assert.deepEqual([...pp.PACK_IDS], ['weeklyBundle', 'socialPack']);
  assert.deepEqual(pp.DEFAULT_PACKS.weeklyBundle.targets,
    ['master4k', 'master1080', 'vertical916', 'subsSrt']);
  assert.deepEqual(pp.DEFAULT_PACKS.socialPack.targets, ['vertical916', 'subsBurned']);
  for (const id of pp.PACK_IDS) {
    const pack = pp.DEFAULT_PACKS[id];
    assert.ok(typeof pack.name === 'string' && pack.name.length, `${id}: name`);
    assert.ok(typeof pack.notes === 'string' && pack.notes.length, `${id}: notes`);
    for (const t of pack.targets) assert.ok(pp.PACK_TARGETS[t], `${id}: ${t} is a real target`);
  }
});

test('default packs run clean on a synthetic project', () => {
  const proj = synthProject();
  for (const id of pp.PACK_IDS) {
    const { jobs, warnings } = pp.publishPackPlan(proj, { targets: pp.DEFAULT_PACKS[id].targets });
    assert.deepEqual(warnings, [], `${id}: no warnings on a valid project`);
    assert.equal(jobs.length, pp.DEFAULT_PACKS[id].targets.length, `${id}: one job per target`);
    jobs.forEach((j, i) => assert.equal(j.order, i));
  }
  // weeklyBundle ordering: masters -> vertical -> subs
  const wb = pp.publishPackPlan(proj, { targets: pp.DEFAULT_PACKS.weeklyBundle.targets });
  assert.deepEqual(wb.jobs.map(j => j.targetId), ['master4k', 'master1080', 'vertical916', 'subsSrt']);
  // socialPack: the vertical comes before the burned subs
  const sp = pp.publishPackPlan(proj, { targets: pp.DEFAULT_PACKS.socialPack.targets });
  assert.deepEqual(sp.jobs.map(j => j.targetId), ['vertical916', 'subsBurned']);
});

test('default packs run clean on an empty project', () => {
  const empty = mkProject([], []);
  for (const id of pp.PACK_IDS) {
    const { jobs, warnings } = pp.publishPackPlan(empty, { targets: pp.DEFAULT_PACKS[id].targets });
    assert.deepEqual(warnings, [], `${id}: an empty project is valid, not junk`);
    assert.equal(jobs.length, pp.DEFAULT_PACKS[id].targets.length);
  }
});

// ---------------------------------------------------------------- composition

test('video specs compose with the S8 queue settings shape (exporter/app conventions)', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['master1080', 'vertical916'],
    naming: { prefix: 'ep12' }
  });
  for (const j of jobs) {
    // The S31-B GUI maps spec -> enqueueExports settings exactly like
    // shortJobToQueueSpec: quality 'high' default, width/height, fit ->
    // fitOverride. Assert the pieces the queue needs are present and typed.
    assert.equal(typeof j.spec.width, 'number');
    assert.equal(typeof j.spec.height, 'number');
    assert.equal(j.spec.quality, 'high');
    const settings = {
      format: 'mp4',
      quality: j.spec.quality,
      loudnorm: false,
      ducking: false,
      width: j.spec.width,
      height: j.spec.height,
      fitOverride: j.spec.fit || null
    };
    assert.ok(Number.isFinite(settings.width) && settings.width > 0);
    assert.ok(Number.isFinite(settings.height) && settings.height > 0);
  }
  // job.name is a filesystem-safe slug (the S24 targetName convention)
  for (const j of jobs) assert.match(j.name, /^[A-Za-z0-9._-]+$/);
});

// =====================================================================
// Sprint 31B (task-69) - the GUI-side pure helpers appended to
// publishpack.js. Same hermetic contract as everything above: no DOM, no
// ffmpeg, no file side effects, deterministic, inputs never mutated.
// =====================================================================

// ---------------------------------------------------------------- groups

test('S31-B: packTargetGroups buckets every target exactly once, canonically', () => {
  const g = pp.packTargetGroups();
  assert.deepEqual(Object.keys(g), ['masters', 'verticals', 'subs']);
  assert.deepEqual(g.masters, ['master4k', 'master1080']);
  assert.deepEqual(g.verticals, ['vertical916', 'vertical1080']);
  assert.deepEqual(g.subs, ['subsSrt', 'subsVtt', 'subsBurned']);
  const all = [...g.masters, ...g.verticals, ...g.subs];
  assert.equal(new Set(all).size, ALL_IDS.length, 'every target appears exactly once');
  for (const id of all) assert.ok(pp.PACK_TARGETS[id], `${id} is a registry id`);
  // determinism: repeated calls are deep-equal (fresh objects, same shape)
  assert.deepEqual(pp.packTargetGroups(), g);
});

// ---------------------------------------------------------------- prefix

test('S31-B: packDefaultPrefix slugifies the project name (engine rules)', () => {
  assert.equal(pp.packDefaultPrefix({ name: 'My Weekly Show' }), 'my-weekly-show');
  assert.equal(pp.packDefaultPrefix({ name: 'a<b>:c|d' }), 'a-b-c-d', 'illegal chars become "-"');
  assert.equal(pp.packDefaultPrefix({ name: '   ' }), 'project', 'blank falls back');
  assert.equal(pp.packDefaultPrefix({}), 'project', 'nameless falls back');
  assert.equal(pp.packDefaultPrefix(null), 'project', 'junk project falls back');
  assert.equal(pp.packDefaultPrefix('junk'), 'project');
  // the GUI default and the engine default agree: feeding the prefix back
  // through publishPackPlan reproduces the same slug
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['master4k'],
    naming: { prefix: pp.packDefaultPrefix(synthProject()) }
  });
  assert.equal(jobs[0].name, 'my-weekly-show-master4k');
});

// ---------------------------------------------------------------- target lists

test('S31-B: packSanitizeTargetList filters junk, dedupes, keeps order', () => {
  assert.deepEqual(
    pp.packSanitizeTargetList(['subsSrt', 'nope', 'master4k', 'subsSrt', 42, null, ' vertical916 ', '']),
    ['subsSrt', 'master4k', 'vertical916'], // trim + registry filter + dedupe
  );
  assert.deepEqual(pp.packSanitizeTargetList('master4k'), [], 'non-array -> []');
  assert.deepEqual(pp.packSanitizeTargetList(null), []);
  assert.deepEqual(pp.packSanitizeTargetList([]), []);
});

test('S31-B: packCustomPresetNormalize normalizes or rejects persisted presets', () => {
  const ok = pp.packCustomPresetNormalize({ name: '  My Drop  ', targets: ['master4k', 'subsSrt', 'master4k'] });
  assert.deepEqual(ok, { name: 'My Drop', targets: ['master4k', 'subsSrt'] });
  // unnamed is allowed (the GUI labels it 'Custom') but junk targets are not
  const unnamed = pp.packCustomPresetNormalize({ targets: ['vertical916'] });
  assert.deepEqual(unnamed, { name: '', targets: ['vertical916'] });
  assert.equal(pp.packCustomPresetNormalize({ name: 'x', targets: ['nope', 42] }), null, 'no valid target -> null');
  assert.equal(pp.packCustomPresetNormalize({ targets: [] }), null);
  assert.equal(pp.packCustomPresetNormalize(null), null);
  assert.equal(pp.packCustomPresetNormalize('junk'), null);
  // long names are capped, the list survives a round trip through prefs JSON
  const long = pp.packCustomPresetNormalize({ name: 'n'.repeat(80), targets: ['subsSrt'] });
  assert.equal(long.name.length, 40);
  assert.deepEqual(JSON.parse(JSON.stringify(long)), long);
});

// ---------------------------------------------------------------- queue settings

test('S31-B: packVideoQueueSettings maps the S31-A composition contract exactly', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), {
    targets: ['master4k', 'master1080', 'vertical916'],
    naming: { prefix: 'ep12' }
  });
  const byId = Object.fromEntries(jobs.map(j => [j.targetId, j]));
  const opts = { fps: 30, loudnorm: true, ducking: false, format: 'mp4', encoder: 'h264_nvenc', encoderPreset: 'p4' };
  const v4k = pp.packVideoQueueSettings(byId.master4k, opts);
  assert.deepEqual(v4k, {
    format: 'mp4', quality: 'high', loudnorm: true, ducking: false,
    fps: 30, encoder: 'h264_nvenc', encoderPreset: 'p4',
    width: 3840, height: 2160, fitOverride: null // masters carry no fit
  });
  const v916 = pp.packVideoQueueSettings(byId.vertical916, opts);
  assert.equal(v916.width, 1080);
  assert.equal(v916.height, 1920);
  assert.equal(v916.fitOverride, 'blur', 'spec.fit rides as fitOverride');
  // quality 'high' is the CRF 18 default the exporter's crfMap resolves
  assert.equal(v916.quality, 'high');
  // fps/encoder are OPTIONAL queue-time supplies: absent -> keys omitted
  const lean = pp.packVideoQueueSettings(byId.master1080, { loudnorm: false });
  assert.equal('fps' in lean, false);
  assert.equal('encoder' in lean, false);
  assert.equal(lean.fitOverride, null);
  assert.equal(lean.quality, 'high');
  // defaults: junk opts still produce a valid settings object
  const junk = pp.packVideoQueueSettings(byId.master1080, 'junk');
  assert.equal(junk.format, 'mp4');
  assert.equal(junk.loudnorm, false);
  assert.equal(junk.ducking, false);
});

test('S31-B: packVideoQueueSettings rejects subs/burn-in jobs and junk', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), { targets: ['subsSrt', 'subsVtt', 'subsBurned'] });
  const byId = Object.fromEntries(jobs.map(j => [j.targetId, j]));
  assert.equal(pp.packVideoQueueSettings(byId.subsSrt, {}), null, 'subs file job -> null');
  assert.equal(pp.packVideoQueueSettings(byId.subsBurned, {}), null, 'burn-in job -> null');
  assert.equal(pp.packVideoQueueSettings(null, {}), null);
  assert.equal(pp.packVideoQueueSettings({ name: 'x' }, {}), null, 'no spec -> null');
  assert.equal(pp.packVideoQueueSettings({ spec: { width: 'big' } }, {}), null, 'non-finite geometry -> null');
});

test('S31-B: packBurnInQueueSettings maps the burn-in render (no geometry keys)', () => {
  const { jobs } = pp.publishPackPlan(synthProject(), { targets: ['subsBurned'], subtitleProfile: 'reelsBurned' });
  const burn = jobs[0];
  const s = pp.packBurnInQueueSettings(burn, { fps: 24, loudnorm: true });
  // The burn-in job is a QUEUE video render of the project's own frame: the
  // engine's subsBurned spec carries no geometry, so width/height/fitOverride
  // must NOT appear (the exporter falls back to the project frame).
  assert.equal('width' in s, false);
  assert.equal('height' in s, false);
  assert.equal('fitOverride' in s, false);
  assert.equal(s.quality, 'high', 'burn-in renders ride the CRF 18 default');
  assert.equal(s.fps, 24);
  assert.equal(s.loudnorm, true);
  assert.equal(s.ducking, false);
  assert.equal(s.format, 'mp4');
  // every other job kind is rejected
  const { jobs: vjobs } = pp.publishPackPlan(synthProject(), { targets: ['master1080', 'subsSrt'] });
  assert.equal(pp.packBurnInQueueSettings(vjobs[0], {}), null, 'video job -> null');
  assert.equal(pp.packBurnInQueueSettings(vjobs[1], {}), null, 'plain subs job -> null');
  assert.equal(pp.packBurnInQueueSettings(null, {}), null);
});

test('S31-B: queue settings compose with the enqueueExports job shape', () => {
  // The S8 queue accepts { label, path, settings }; assert the full spec the
  // GUI builds carries every key enqueueExports/buildExportArgs consume.
  const { jobs } = pp.publishPackPlan(synthProject(), { targets: ['master1080', 'vertical916', 'subsBurned'] });
  const video = jobs.filter(j => pp.PACK_TARGETS[j.targetId].kind === 'video');
  const burn = jobs.find(j => j.spec.burnIn === true);
  for (const j of video) {
    const settings = pp.packVideoQueueSettings(j, { fps: 30, format: 'mp4' });
    assert.ok(Number.isFinite(settings.width) && settings.width > 0);
    assert.ok(Number.isFinite(settings.height) && settings.height > 0);
    assert.ok(Number.isFinite(settings.fps) && settings.fps > 0);
    assert.equal(typeof settings.quality, 'string');
    assert.ok(settings.fitOverride === null || typeof settings.fitOverride === 'string');
  }
  const burnSettings = pp.packBurnInQueueSettings(burn, { fps: 30, format: 'mp4' });
  assert.ok(Number.isFinite(burnSettings.fps));
});

// ---------------------------------------------------------------- batch paths

test('S31-B: packBatchPaths composes dir + name + ext per job', () => {
  const jobs = [
    { name: 'show-master4k' }, { name: 'show-master1080' }, { name: 'show-vertical916' }
  ];
  assert.deepEqual(
    pp.packBatchPaths(jobs, { dir: 'C:\\out', ext: 'mp4' }),
    ['C:\\out\\show-master4k.mp4', 'C:\\out\\show-master1080.mp4', 'C:\\out\\show-vertical916.mp4']
  );
  // sep defaults from the dir shape; explicit sep wins
  assert.equal(pp.packBatchPaths(jobs.slice(0, 1), { dir: '/tmp/pack' })[0], '/tmp/pack/show-master4k.mp4');
  assert.equal(pp.packBatchPaths(jobs.slice(0, 1), { dir: 'C:\\x', sep: '/' })[0], 'C:\\x/show-master4k.mp4');
  // no dir -> bare relative name; leading dots stripped from ext; junk jobs
  assert.equal(pp.packBatchPaths(jobs.slice(0, 1), {})[0], 'show-master4k.mp4');
  assert.equal(pp.packBatchPaths(jobs.slice(0, 1), { ext: '.mov' })[0], 'show-master4k.mov');
  assert.equal(pp.packBatchPaths([{ name: '' }, null, 42], { dir: 'd', ext: 'mp4' }).join('|'),
    'd/pack-job.mp4|d/pack-job.mp4|d/pack-job.mp4');
  assert.deepEqual(pp.packBatchPaths(null, { dir: 'd' }), []);
});

// ---------------------------------------------------------------- determinism + purity

test('S31-B: the appended helpers are deterministic and pure over frozen inputs', () => {
  const jobs = pp.publishPackPlan(synthProject(), { targets: ['master4k', 'subsBurned'] }).jobs;
  const frozenJobs = deepFreeze(jobs);
  const before = JSON.stringify(frozenJobs);
  const a = pp.packVideoQueueSettings(frozenJobs[0], deepFreeze({ fps: 30 }));
  const b = pp.packVideoQueueSettings(frozenJobs[0], { fps: 30 });
  assert.deepEqual(a, b, 'deterministic');
  assert.equal(JSON.stringify(frozenJobs), before, 'inputs unchanged');
  a.width = 1; // returned objects are fresh
  assert.equal(pp.packVideoQueueSettings(frozenJobs[0], { fps: 30 }).width, 3840);
  // groups/prefix/sanitize are stable across calls
  assert.deepEqual(pp.packTargetGroups(), pp.packTargetGroups());
  assert.equal(pp.packDefaultPrefix({ name: 'Show' }), 'show');
});