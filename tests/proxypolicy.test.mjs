// tests/proxypolicy.test.mjs - Sprint 89-A proxy policy engine (S89-A, task-145).
// UNREGISTERED suite (the lead registers it after the wave): run directly via
// `node --test tests/proxypolicy.test.mjs`.
// NODE.TEST TRAP honored: every case is test(name, fn) - never the 4-arg form.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, core } from './helpers.mjs';

const P = await core('proxypolicy');
const Q = await core('queueModel');
const E = await core('encoders');

// ---------- fixtures ----------

const MB = 1000 * 1000;
const mk = (over = {}) => ({
  id: 'm1', path: 'C:/media/clip.mp4', name: 'clip.mp4', kind: 'video',
  width: 3840, height: 2160, duration: 60, fps: 30, filesize: 800 * MB,
  codec: 'hevc', hasVideo: true, ...over
});
const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

// ---------- constants ----------

test('PROXY_LADDER is frozen, even, descending', () => {
  assert.ok(Object.isFrozen(P.PROXY_LADDER));
  assert.deepEqual([...P.PROXY_LADDER], [2160, 1080, 720, 480]);
  for (const h of P.PROXY_LADDER) assert.equal(h % 2, 0, 'scale=-2 needs even heights');
});

test('documented threshold constants are pinned', () => {
  assert.equal(P.PROXY_AUTO_4K_MIN_DIM, 2160); // mirrors store.js PROXY_4K_MIN_DIM
  assert.equal(P.PROXY_AUTO_MIN_FILESIZE_BYTES, 500 * MB);
  assert.equal(P.PROXY_AUTO_MIN_PIXEL_SECONDS, 300e6);
  assert.equal(P.PROXY_AUTO_MIN_DURATION_SECONDS, 600);
  assert.equal(P.PROXY_LONG_SOURCE_SECONDS, 600);
  assert.equal(P.PROXY_HEAVY_SOURCE_BYTES, 2 * 1000 * MB);
  assert.equal(P.PROXY_DEFAULT_TARGET_HEIGHT, 1080);
});

// ---------- recommendation table endpoints (N51) ----------

test('4K source -> 1080p proxy with full shape', () => {
  const r = P.recommendProxy(mk());
  assert.equal(r.recommended, true);
  assert.equal(r.skipReason, null);
  assert.deepEqual(r.proxy, {
    height: 1080, width: 1920, bitrateKbps: 4000,
    container: 'mp4', encoder: 'libx264', quality: 'low'
  });
});

test('8K source -> 1080p proxy (uhd tier covers 8K)', () => {
  const r = P.recommendProxy(mk({ width: 7680, height: 4320, filesize: 4 * 1000 * MB }));
  // heavy (>= 2GB) -> 720p per the N51 long/heavy rule
  assert.equal(r.recommended, true);
  assert.equal(r.proxy.height, 720);
  const light = P.recommendProxy(mk({ width: 7680, height: 4320, filesize: 10 * MB }));
  assert.equal(light.proxy.height, 1080);
});

test('1440p source -> 1080p proxy (qhd tier)', () => {
  const r = P.recommendProxy(mk({ width: 2560, height: 1440, duration: 700 }));
  // long (>= 600s) -> 720p; short -> 1080p
  assert.equal(r.proxy.height, 720);
  const short = P.recommendProxy(mk({ width: 2560, height: 1440, duration: 60 }));
  assert.equal(short.proxy.height, 1080);
});

test('1080p source -> no proxy by default; 720p option via smallProxyAllowed', () => {
  const base = mk({ width: 1920, height: 1080, filesize: 60 * MB });
  const r = P.recommendProxy(base);
  assert.equal(r.recommended, false);
  assert.equal(r.skipReason, 'below-thresholds');
  assert.equal(r.proxy, null);
  const opt = P.recommendProxy(base, { smallProxyAllowed: true });
  assert.equal(opt.recommended, true);
  assert.equal(opt.proxy.height, 720);
  assert.equal(opt.proxy.width, 1280);
});

test('720p source -> no proxy (a proxy of 720p is not a downscale)', () => {
  const r = P.recommendProxy(mk({ width: 1280, height: 720, filesize: 40 * MB }), { smallProxyAllowed: true });
  assert.equal(r.recommended, false);
});

test('720p-class source that fires an auto predicate gets 480p (never an upscale)', () => {
  // huge file on a 720p frame: qualifies via 'large file', but the only
  // true downscale rung below 720p is 480p
  const r = P.recommendProxy(mk({ width: 1280, height: 720, filesize: 600 * MB, duration: 10 }));
  assert.equal(r.recommended, true);
  assert.equal(r.proxy.height, 480);
  assert.equal(r.proxy.width, 854); // 480 * (1280/720) = 853.3 -> even 854
  assert.equal(r.proxy.width % 2, 0);
});

test('sub-1280 source with a huge file is skipped (misreported-data judgment call)', () => {
  const r = P.recommendProxy(mk({ width: 640, height: 360, filesize: 600 * MB, duration: 10 }));
  assert.equal(r.recommended, false);
  assert.equal(r.skipReason, 'below-thresholds');
});

test('very long 4K source -> 720p; heavy 4K source -> 720p', () => {
  const long = P.recommendProxy(mk({ duration: 600 }));
  assert.equal(long.proxy.height, 720);
  const heavy = P.recommendProxy(mk({ duration: 10, filesize: 2 * 1000 * MB }));
  assert.equal(heavy.proxy.height, 720);
  const justBelow = P.recommendProxy(mk({ duration: 599, filesize: 2 * 1000 * MB - 1 }));
  assert.equal(justBelow.proxy.height, 1080);
});

test('portrait 4K (2160x3840) classifies as 4K and keeps aspect on an even width', () => {
  const r = P.recommendProxy(mk({ width: 2160, height: 3840, filesize: 10 * MB }));
  assert.equal(r.recommended, true, '4K rule fires regardless of orientation');
  assert.equal(r.proxy.height, 1080);
  assert.equal(r.proxy.width % 2, 0);
  assert.equal(r.proxy.width, 608); // 1080 * (2160/3840) = 607.5 -> even 608
});

test('targetHeight override matches the offline editing resolution', () => {
  const src = mk({ filesize: 10 * MB });
  assert.equal(P.recommendProxy(src, { targetHeight: 2160 }).proxy.height, 2160);
  assert.equal(P.recommendProxy(src, { targetHeight: 720 }).proxy.height, 720);
  assert.equal(P.recommendProxy(src, { targetHeight: 1500 }).proxy.height, 1080, 'snaps DOWN the ladder');
});

test('targetHeight at/above the source dimension -> target-at-or-above-source skip', () => {
  const r = P.recommendProxy(mk({ filesize: 10 * MB }), { targetHeight: 3840 });
  assert.equal(r.recommended, false);
  assert.equal(r.skipReason, 'target-at-or-above-source');
});

test('encoder choice rides the encoders.js registry only', () => {
  const hw = P.recommendProxy(mk({ filesize: 10 * MB }), { availableEncoders: ['h264_nvenc', 'libx264'] });
  assert.equal(hw.proxy.encoder, 'h264_nvenc', 'frozen HW_PREFERENCE order wins');
  const junk = P.recommendProxy(mk({ filesize: 10 * MB }), { availableEncoders: ['nope', 42, null] });
  assert.equal(junk.proxy.encoder, 'libx264', 'ENCODER_FALLBACK when nothing matches');
  const none = P.recommendProxy(mk({ filesize: 10 * MB }), { availableEncoders: [] });
  assert.equal(none.proxy.encoder, 'libx264');
  // every recommended encoder must be a shape encoderArgs knows
  for (const enc of ['libx264', 'h264_nvenc', 'hevc_qsv', 'av1_amf', 'libaom-av1']) {
    assert.doesNotThrow(() => E.encoderArgs(enc, 'low'));
  }
});

test('bitrate guidance scales linearly with fps', () => {
  const r30 = P.recommendProxy(mk({ filesize: 10 * MB }));
  const r60 = P.recommendProxy(mk({ filesize: 10 * MB, fps: 60 }));
  assert.equal(r30.proxy.bitrateKbps, 4000);
  assert.equal(r60.proxy.bitrateKbps, 8000);
  const junkFps = P.recommendProxy(mk({ filesize: 10 * MB, fps: 'junk' }));
  assert.equal(junkFps.proxy.bitrateKbps, 4000, 'unusable fps falls back to 30');
});

// ---------- auto-proxy threshold boundaries ----------

test('4K+ fires the auto rule regardless of size (tiny 4K clip)', () => {
  const r = P.recommendProxy(mk({ duration: 5, filesize: 10 * MB }));
  assert.equal(r.recommended, true);
  assert.match(r.reason, /4K\+ source/);
});

test('pixel-seconds boundary at 300e6 (1080p source)', () => {
  const px = 1920 * 1080; // 2073600 per second
  const below = P.recommendProxy(mk({ width: 1920, height: 1080, duration: 144, filesize: 10 * MB }));
  assert.equal(below.skipReason, 'below-thresholds', `${px * 144} < 300e6`);
  const above = P.recommendProxy(mk({ width: 1920, height: 1080, duration: 145, filesize: 10 * MB }));
  assert.equal(above.recommended, true);
  assert.match(above.reason, /pixel-seconds/);
});

test('filesize boundary at 500 MB (720p-class source)', () => {
  const base = { width: 1280, height: 720, duration: 10 };
  const below = P.recommendProxy(mk({ ...base, filesize: 500 * MB - 1 }));
  assert.equal(below.skipReason, 'below-thresholds');
  const above = P.recommendProxy(mk({ ...base, filesize: 500 * MB }));
  assert.equal(above.recommended, true);
  assert.match(above.reason, /large file/);
});

test('duration boundary at 600 s (720p-class source)', () => {
  const base = { width: 1280, height: 720, filesize: 5 * MB };
  // 300 s: pixel-seconds 276M < 300M, nothing fires -> below-thresholds
  const below = P.recommendProxy(mk({ ...base, duration: 300 }));
  assert.equal(below.skipReason, 'below-thresholds');
  // 601 s: the long-duration predicate fires -> 480p proxy (hd tier)
  const above = P.recommendProxy(mk({ ...base, duration: 601 }));
  assert.equal(above.recommended, true);
  assert.match(above.reason, /long duration/);
  assert.equal(above.proxy.height, 480);
});

// ---------- skip list ----------

test('already-proxied source is skipped (proxyPath or opts.hasProxy)', () => {
  const a = P.recommendProxy(mk({ proxyPath: 'C:/ud/proxies/abc.mp4' }));
  assert.equal(a.skipReason, 'already-proxied');
  const b = P.recommendProxy(mk(), { hasProxy: true });
  assert.equal(b.skipReason, 'already-proxied');
});

test('non-video media is skipped (ensureProxy rule)', () => {
  assert.equal(P.recommendProxy(mk({ kind: 'image', hasVideo: false })).skipReason, 'not-video');
  assert.equal(P.recommendProxy(mk({ kind: 'audio', hasVideo: false })).skipReason, 'not-video');
  assert.equal(P.recommendProxy(mk({ hasVideo: false })).skipReason, 'not-video');
});

test('tiny source is skipped', () => {
  const r = P.recommendProxy(mk({ width: 640, height: 360, duration: 5, filesize: MB }));
  assert.equal(r.skipReason, 'tiny-source');
});

test('unknown dimensions -> unknown-dimensions skip, not a guess', () => {
  const r = P.recommendProxy(mk({ width: undefined, height: 'junk' }));
  assert.equal(r.skipReason, 'unknown-dimensions');
});

test('invalid source (no path / non-object) -> invalid-source, never throws', () => {
  assert.equal(P.recommendProxy(mk({ path: '' })).skipReason, 'invalid-source');
  assert.equal(P.recommendProxy(null).skipReason, 'invalid-source');
  assert.equal(P.recommendProxy(42).skipReason, 'invalid-source');
  assert.equal(P.recommendProxy(undefined).skipReason, 'invalid-source');
});

// ---------- batch plan: shape + queue composition ----------

const JOB_KEYS = ['id', 'label', 'path', 'settings', 'status', 'pct', 'error', 'priority', 'dependsOn'];

test('plan shape: { jobs, skipped, warnings } arrays, deep-frozen', () => {
  const plan = P.planProxyBatch([mk(), mk({ id: 'm2', width: 1280, height: 720, filesize: 20 * MB })]);
  assert.ok(Array.isArray(plan.jobs) && Array.isArray(plan.skipped) && Array.isArray(plan.warnings));
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.jobs));
  assert.ok(Object.isFrozen(plan.jobs[0]));
  assert.ok(Object.isFrozen(plan.jobs[0].settings));
  assert.ok(Object.isFrozen(plan.jobs[0].settings.proxy));
  assert.throws(() => { plan.jobs.push(1); }, TypeError, 'frozen outputs refuse mutation');
});

test('job descriptors deep-pin the queueModel-compatible key contract', () => {
  const plan = P.planProxyBatch([mk()]);
  const job = plan.jobs[0];
  assert.deepEqual(Object.keys(job).sort(), [...JOB_KEYS].sort());
  assert.equal(job.status, 'queued'); // exporter.js queueJobs vocabulary
  assert.equal(job.pct, 0);
  assert.equal(job.error, null);
  assert.equal(job.priority, 'normal');
  assert.deepEqual(job.dependsOn, []);
  assert.equal(job.label, 'Proxy: clip.mp4');
  assert.equal(job.path, 'C:/media/clip.mp4');
  assert.equal(job.settings.mediaId, 'm1');
  assert.equal(typeof job.settings.proxy.encoder, 'string');
});

test('job ids: proxy-<mediaId> when usable, synthesized proxy-item-<i> otherwise', () => {
  const plan = P.planProxyBatch([
    mk({ id: 'abc' }),
    mk({ id: null, path: 'C:/media/other.mp4', name: 'other.mp4', filesize: 10 * MB })
  ]);
  assert.equal(plan.jobs[0].id, 'proxy-abc');
  assert.equal(plan.jobs[1].id, 'proxy-item-1');
});

test('duplicate source ids: first wins, second skipped with reason (queueModel rule)', () => {
  const plan = P.planProxyBatch([mk({ id: 'dup' }), mk({ id: 'dup', name: 'two.mp4' })]);
  assert.equal(plan.jobs.length, 1);
  assert.equal(plan.jobs[0].id, 'proxy-dup');
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].reason, 'duplicate-id');
  assert.ok(plan.warnings.some(w => /duplicate/.test(w)));
});

test('planned jobs flow through queueModel.orderJobs/resolveDependencies clean', () => {
  const plan = P.planProxyBatch([
    mk({ id: 'a', filesize: 10 * MB }),
    mk({ id: 'b', width: 2560, height: 1440, duration: 700 }),
    mk({ id: 'c', width: 640, height: 360, duration: 3, filesize: MB }) // tiny -> skipped
  ]);
  const warnings = [];
  const ordered = Q.orderJobs(plan.jobs, { warnings });
  assert.equal(ordered.length, 2, 'both proxy jobs survive queue sanitization');
  assert.deepEqual(warnings, [], 'queueModel must not warn about policy jobs');
  const dep = Q.resolveDependencies(plan.jobs);
  assert.equal(dep.ok, true);
  assert.equal(dep.order.length, 2);
});

test('priority opt normalizes through queueModel.normalizePriority', () => {
  const plan = P.planProxyBatch([mk()], { priority: 'high' });
  assert.equal(plan.jobs[0].priority, 'high');
  const junk = P.planProxyBatch([mk()], { priority: 'urgent' });
  assert.equal(junk.jobs[0].priority, 'normal');
  assert.ok(junk.warnings.some(w => /priority/.test(w)));
});

test('non-absolute source path warns but still plans (GUI resolves before enqueue)', () => {
  const plan = P.planProxyBatch([mk({ path: 'media/clip.mp4', name: 'clip.mp4' })]);
  assert.equal(plan.jobs.length, 1);
  assert.ok(plan.warnings.some(w => /absolute/.test(w)));
});

test('junk plan inputs degrade to an empty plan with warnings, never throw', () => {
  for (const bad of [null, undefined, 42, 'nope', {}]) {
    const plan = P.planProxyBatch(bad);
    assert.deepEqual(plan.jobs, []);
    assert.deepEqual(plan.skipped, []);
    assert.ok(plan.warnings.length >= 1);
  }
  const plan = P.planProxyBatch([null, 42, 'x', mk({ path: '  ' }), mk()]);
  assert.equal(plan.jobs.length, 1);
  assert.equal(plan.skipped.length, 4);
  assert.ok(plan.skipped.every(s => typeof s.reason === 'string' && typeof s.message === 'string'));
});

// ---------- estimates ----------

test('estimates are monotonic in duration (longer -> slower AND bigger)', () => {
  const short = P.estimateProxy(mk({ duration: 60 }));
  const long = P.estimateProxy(mk({ duration: 600 }));
  assert.equal(short.isEstimated, true);
  assert.ok(long.encodeSeconds > short.encodeSeconds, `${long.encodeSeconds} > ${short.encodeSeconds}`);
  assert.ok(long.diskBytes > short.diskBytes);
  assert.match(short.calibration, /estimated/i);
});

test('estimates are monotonic in proxy resolution (taller -> slower AND bigger)', () => {
  const h1080 = P.estimateProxy(mk({ filesize: 10 * MB }), { height: 1080 });
  const h2160 = P.estimateProxy(mk({ filesize: 10 * MB }), { height: 2160 });
  assert.ok(h2160.encodeSeconds > h1080.encodeSeconds);
  assert.ok(h2160.diskBytes > h1080.diskBytes);
});

test('hardware encoder class encodes faster than libx264 for the same source', () => {
  const x264 = P.estimateProxy(mk({ filesize: 10 * MB }), { encoder: 'libx264', height: 1080 });
  const hw = P.estimateProxy(mk({ filesize: 10 * MB }), { encoder: 'h264_nvenc', height: 1080 });
  assert.ok(hw.encodeSeconds < x264.encodeSeconds);
  const slow = P.estimateProxy(mk({ filesize: 10 * MB }), { encoder: 'libaom-av1', height: 1080 });
  assert.ok(slow.encodeSeconds > x264.encodeSeconds);
});

test('estimateProxy degrades to null on unusable duration', () => {
  assert.equal(P.estimateProxy(mk({ duration: 0 })), null);
  assert.equal(P.estimateProxy(mk({ duration: 'junk' })), null);
  assert.equal(P.estimateProxy(null), null);
});

test('planned jobs carry the labeled estimate in settings', () => {
  const plan = P.planProxyBatch([mk({ filesize: 10 * MB })]);
  const est = plan.jobs[0].settings.estimate;
  assert.ok(est, 'estimate rides settings');
  assert.equal(est.isEstimated, true);
  assert.ok(est.encodeSeconds > 0);
  assert.ok(est.diskBytes > 0);
});

// ---------- storage guidance (honesty contract) ----------

test('storageGuidance is static guidance, honest about what cannot be measured', () => {
  const g = P.storageGuidance();
  assert.ok(Object.isFrozen(g));
  assert.ok(Array.isArray(g.keys) && g.keys.length >= 3);
  assert.ok(g.keys.every(k => typeof k === 'string' && k.startsWith('proxy.storage.')));
  assert.equal(g.isMeasured, false, 'the engine must not claim measurements');
  const joined = g.notes.join(' ');
  assert.match(joined, /cannot measure network latency or bandwidth/i);
  assert.match(joined, /userData|proxies/i);
});

test('storageGuidance echoes paths when given and never throws on junk', () => {
  const g = P.storageGuidance({ proxiesDir: 'D:/fast/proxies', mediaPath: '\\\\nas\\share\\clip.mp4' });
  assert.equal(g.echoed.proxiesDir, 'D:/fast/proxies');
  assert.equal(g.echoed.mediaPathLooksAbsolute, true);
  const junk = P.storageGuidance(null);
  assert.ok(Array.isArray(junk.keys));
  assert.deepEqual(junk.echoed, {});
});

// ---------- purity / determinism / frozen inputs ----------

test('determinism: identical input -> byte-identical plan', () => {
  const sources = [mk({ id: 'a' }), mk({ id: 'b', width: 2560, height: 1440 }), mk({ width: 640, height: 480, duration: 700 })];
  const a = JSON.stringify(P.planProxyBatch(sources));
  const b = JSON.stringify(P.planProxyBatch(sources));
  assert.equal(a, b);
  const r1 = JSON.stringify(P.recommendProxy(mk()));
  const r2 = JSON.stringify(P.recommendProxy(mk()));
  assert.equal(r1, r2);
});

test('frozen-input safety: deep-frozen sources plan without mutation', () => {
  const sources = deepFreeze([mk({ id: 'f1' }), mk({ id: 'f2', width: 1920, height: 1080, duration: 200, filesize: 100 * MB })]);
  const plan = P.planProxyBatch(sources, { smallProxyAllowed: true });
  assert.equal(plan.jobs.length, 2);
  assert.ok(Object.isFrozen(sources[0])); // still frozen, untouched
  assert.equal(sources[0].id, 'f1');
});

test('warnings sink receives messages alongside the returned warnings', () => {
  const sink = [];
  const plan = P.planProxyBatch([null, mk()], { warnings: sink });
  assert.ok(sink.length >= 1);
  assert.deepEqual(sink, plan.warnings);
  // recommendProxy honors the same sink
  const rSink = [];
  P.recommendProxy(null, { warnings: rSink });
  assert.equal(rSink.length, 1);
});

test('recommended widths are always even (scale=-2 compatibility) across the ladder', () => {
  const cases = [
    mk({ filesize: 10 * MB }),                                   // 16:9 -> 1080
    mk({ width: 2160, height: 3840, filesize: 10 * MB }),        // portrait
    mk({ width: 4096, height: 2160, filesize: 10 * MB }),        // DCI
    mk({ width: 1000, height: 1, filesize: 10 * MB }),           // extreme aspect
  ];
  for (const src of cases) {
    const r = P.recommendProxy(src);
    if (r.recommended) assert.equal(r.proxy.width % 2, 0, `width ${r.proxy.width} for ${src.width}x${src.height}`);
  }
});