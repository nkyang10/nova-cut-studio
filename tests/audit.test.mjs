// tests/audit.test.mjs - Sprint 35 (task-71) AUDIT surface: the import
// robustness probe path. Genuinely new hermetic ground (registered in
// package.json): main.js is CJS + Electron-bound and not importable from
// node --test, so the S35 probeFrameRateInfo mirror (marked block, the
// proxyCacheName precedent in tests/proxy.test.mjs) is extracted from source
// and executed, then pinned against synthetic odd-fps/VFR/10-bit stream
// vectors + store.snapImportFps. The last test generates a REAL odd-fps
// fixture with the bundled ffmpeg-static and runs it through the real
// ffprobe-static binary (tolerant: skips when the binaries are missing).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { ROOT, core, FFMPEG, FFPROBE } from './helpers.mjs';

const S = await core('store');
const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');

// ---------- the marked mirror block, extracted + executed ----------
const start = main.indexOf('// >>> probeFrameRateMirror >>>');
const end = main.indexOf('// <<< probeFrameRateMirror <<<');

test('S35: main.js carries the marked probeFrameRateInfo mirror', () => {
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked probeFrameRateMirror block');
});

const parseFps = start >= 0 && end > start
  ? new Function(`${main.slice(start, end)}\nreturn probeFrameRateInfo;`)()
  : null;

// ---------- synthetic odd-fps fixture vectors (the task-71 measurement) ----------
test('S35: probe parse snaps an odd-fps stream through store.snapImportFps', () => {
  assert.ok(parseFps, 'mirror missing');
  // a 27.5 fps phone/OBS export: avg_frame_rate '55/2'
  const odd = parseFps({ codec_type: 'video', avg_frame_rate: '55/2', r_frame_rate: '55/2', width: 1920, height: 1080 });
  assert.equal(odd.fps, 27.5, 'the probe keeps the historical rounding contract');
  const snapped = S.snapImportFps(odd.fps, { vfr: odd.vfr });
  assert.equal(snapped.snapped, true, 'the odd rate must not ride into timeline math');
  assert.equal(snapped.fps, 29.97, 'nearest nominal by relative distance (documented rule)');

  // a VFR screen capture: base rate 30, average 126126/5005 = 25.2
  const vfr = parseFps({ codec_type: 'video', avg_frame_rate: '126126/5005', r_frame_rate: '30/1' });
  assert.equal(vfr.vfr, true, 'r vs avg divergence > 2% flags VFR');
  const vfrSnap = S.snapImportFps(vfr.fps, { vfr: vfr.vfr });
  assert.equal(vfrSnap.fps, 25, 'the VFR average snaps to its nominal neighbour');

  // CFR 30: no flag, no snap
  const cfr = parseFps({ codec_type: 'video', avg_frame_rate: '30/1', r_frame_rate: '30/1' });
  assert.equal(cfr.vfr, false);
  assert.equal(cfr.fps, 30);
  assert.equal(S.snapImportFps(cfr.fps).snapped, false);

  // NTSC pull-down: 30000/1001 rounds to the 29.97 nominal, stays untouched
  const ntsc = parseFps({ codec_type: 'video', avg_frame_rate: '30000/1001', r_frame_rate: '30000/1001' });
  assert.equal(ntsc.fps, 29.97);
  assert.equal(S.snapImportFps(ntsc.fps).snapped, false, '29.97 passes through');

  // 10-bit: bits_per_raw_name wins, pixels_format is the fallback
  assert.equal(parseFps({ avg_frame_rate: '30/1', bits_per_raw_name: '10', pixels_format: 'yuv420p' }).bitDepth, 10);
  assert.equal(parseFps({ avg_frame_rate: '30/1', pixels_format: 'yuv420p10le' }).bitDepth, 10);
  assert.equal(parseFps({ avg_frame_rate: '30/1', pixels_format: 'yuv420p' }).bitDepth, 0);
  assert.equal(parseFps({ avg_frame_rate: '30/1' }).bitDepth, 0);

  // junk streams: total, never throws
  for (const v of [undefined, null, {}, { avg_frame_rate: '0/0' }, { avg_frame_rate: 'abc' }, { avg_frame_rate: '30/0' }]) {
    const r = parseFps(v);
    assert.equal(r.fps, 30, `${JSON.stringify(v)} -> 30`);
    assert.equal(r.vfr, false);
    assert.ok(Number.isFinite(r.bitDepth));
  }
});

// ---------- real-machine odd-fps fixture (tolerant) ----------
test('S35: real odd-fps fixture - ffmpeg generates 27.5 fps, ffprobe + mirror parse it', { timeout: 120000 }, async (t) => {
  if (!fs.existsSync(FFMPEG) || !fs.existsSync(FFPROBE)) {
    t.skip('ffmpeg-static / ffprobe-static binaries not present');
    return;
  }
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'nc-audit-'));
  const fixture = nodePath.join(dir, 'odd-27p5.mp4');
  try {
    // a 2-second 27.5 fps fixture (the synthetic odd-fps source the task asks
    // to measure with): lavfi testsrc at a fractional rate, x264 yuv420p
    await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=27.5', '-t', '2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', fixture]);
    const { stdout } = await run(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_streams', fixture]);
    const info = JSON.parse(stdout);
    const v = info.streams.find(s => s.codec_type === 'video');
    assert.ok(v, 'the fixture must have a video stream');
    const parsed = parseFps(v);
    assert.ok(Math.abs(parsed.fps - 27.5) < 0.05, `ffprobe must report ~27.5 fps (got ${parsed.fps})`);
    // and the S35 chain snaps it to a nominal rate for timeline math
    const snapped = S.snapImportFps(parsed.fps, { vfr: parsed.vfr });
    assert.equal(snapped.snapped, true, 'the real odd fixture snaps');
    assert.ok(S.NOMINAL_FPS.includes(snapped.fps), 'the snapped rate is nominal');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  }
});

// ---------- HTTP range parser (the media route's suffix-range fix) ----------
const rangeStart = main.indexOf('// >>> parseRangeHeader >>>');
const rangeEnd = main.indexOf('// <<< parseRangeHeader <<<');
const parseRange = rangeStart >= 0 && rangeEnd > rangeStart
  ? new Function(`${main.slice(rangeStart, rangeEnd)}\nreturn parseRangeHeader;`)()
  : null;

test('the media server range parser handles suffix/closed/open ranges', () => {
  assert.ok(parseRange, 'main.js must carry the marked parseRangeHeader block');
  assert.deepEqual(parseRange('bytes=-500', 10000), { start: 9500, end: 9999 }, 'suffix = the LAST n bytes');
  assert.deepEqual(parseRange('bytes=-1', 10000), { start: 9999, end: 9999 }, 'a one-byte tail');
  assert.deepEqual(parseRange('bytes=0-', 10000), { start: 0, end: 9999 }, 'open-ended');
  assert.deepEqual(parseRange('bytes=100-199', 10000), { start: 100, end: 199 }, 'closed');
  assert.deepEqual(parseRange('bytes=9999-12000', 10000), { start: 9999, end: 9999 }, 'clamped to EOF');
  assert.deepEqual(parseRange('bytes=-20000', 10000), { start: 0, end: 9999 }, 'an over-long suffix serves the whole file');
  assert.deepEqual(parseRange('bytes=0-1,5-9', 10000), { start: 0, end: 1 }, 'multi-range = the first range');
  assert.deepEqual(parseRange('bytes=200-100', 10000), { unsatisfiable: true });
  assert.equal(parseRange('items=0-1', 10000), null, 'non-bytes units fall back to a full response');
  assert.equal(parseRange('bytes=-0', 10000), null, 'zero-length suffix is malformed');
  assert.equal(parseRange('bytes=abc', 10000), null, 'junk is malformed');
});

test('packaging config keeps only schema-valid target keys (npm run dist)', () => {
  const pkg = JSON.parse(fs.readFileSync(nodePath.join(ROOT, 'package.json'), 'utf8'));
  const targets = pkg.build && pkg.build.win && pkg.build.win.target;
  assert.ok(Array.isArray(targets) && targets.length >= 2, 'win targets present');
  for (const target of targets) {
    assert.deepEqual(Object.keys(target).filter(k => !['target', 'arch'].includes(k)), [],
      `target ${target.target} carries only the schema's target/arch keys`);
  }
  assert.equal(pkg.build.portable && pkg.build.portable.artifactName,
    'NovaCut-Studio-${version}-win-${arch}-portable.${ext}',
    'portable artifactName lives in the portable block (where electron-builder accepts it)');
});

test('shell robustness pins: bounded child processes, unique temps, archive failure cleanup', () => {
  assert.ok(main.includes('const MAX_PROCESS_MS = 10 * 60 * 1000'), 'a process budget exists');
  assert.match(main, /function runProcess\(bin, args, timeoutMs = MAX_PROCESS_MS\)/);
  assert.ok(main.includes("p.kill('SIGKILL')"), 'the timeout kills the child');
  assert.ok(main.includes("export-${Date.now()}-${crypto.randomBytes(4).toString('hex')}"),
    'concurrent text staging dirs never collide');
  assert.ok(main.includes("voice-${Date.now()}-${crypto.randomBytes(3).toString('hex')}"),
    'same-millisecond recordings never overwrite each other');
  assert.ok(main.includes("${safe}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}"),
    'same-millisecond cards never overwrite each other');
  assert.ok(main.includes('fs.rmSync(destDir, { recursive: true, force: true })'),
    'a failed unzip removes its half-extracted destDir');
});