// tests/encoders.test.mjs - unit tests for the encoder detection engine
// (renderer/js/encoders.js). Hermetic parsing/ranking/argv tests + ONE
// tolerant real-ffmpeg probe (asserts libx264 present; the hardware list may
// be empty on machines without a supported GPU - the test passes either way).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, FFMPEG, media, clip, track, project, settings } from './helpers.mjs';

const E = await core('encoders');
const {
  HW_PREFERENCE, ENCODER_FALLBACK,
  parseEncoders, probeEncoders, detectHardwareEncoders,
  rankHardwareEncoders, bestEncoder, bestEncoderFor, encoderArgs
} = E;

// Realistic `ffmpeg -encoders` fixture: banner + legend + separator + a
// mixture of video (incl. every vendor of interest), audio and subtitle
// encoders, blank lines and garbage.
const FIXTURE = [
  'ffmpeg version 6.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2023 the FFmpeg developers',
  'built with gcc 12.2.0 (Rev10, Built by MSYS2 project)',
  'configuration: --toolchain=msvc --enable-libx264 --enable-gpl',
  'Encoders:',
  '  V..... = Video',
  '  A..... = Audio',
  '  S..... = Subtitle',
  '  .F.... = Frame-level multithreading',
  '  ..S... = Slice-level multithreading',
  '  ...X.. = Codec is experimental',
  '  ....B. = Supports draw_horiz_band',
  '  .....D = Supports direct rendering method 1',
  '  ------',
  '  V....D a64multi             Multicolor charset for Commodore 64 (codec a64_multi)',
  '  V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)',
  '  V....D libx264rgb           libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 RGB (codec h264)',
  '  V....D h264_amf             AMD AMF H.264 Encoder (codec h264)',
  '  V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)',
  '  V..... h264_qsv             H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (Intel Quick Sync Video acceleration) (codec h264)',
  '  V....D h264_vaapi           H.264/AVC (VAAPI) (codec h264)',
  '  V....D h264_videotoolbox    H.264/AVC (VideoToolbox) (codec h264)',
  '  A..... aac                  AAC (Advanced Audio Coding)',
  '  A..... libmp3lame           MP3 (LAME) (codec mp3)',
  '  A..... pcm_s16le            PCM signed 16 bit little-endian',
  '  S..... subrip               SubViewer subtitle',
  '  V..... png                  PNG (RGBA)',
  '',
  '   ',
  'this line is garbage and has no flags column'
].join('\n');

const entries = (...names) => names.map(n => ({ name: n, description: '', flags: 'V....D' }));
const flagValue = (argv, flag) => argv[argv.indexOf(flag) + 1];

// ---------- frozen contracts ----------

test('HW_PREFERENCE and ENCODER_FALLBACK match the sprint contract', () => {
  assert.deepEqual(HW_PREFERENCE, ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox']);
  assert.deepEqual(ENCODER_FALLBACK, { name: 'libx264', label: 'x264 (CPU)', isHardware: false });
  assert.equal(typeof detectHardwareEncoders, 'function');
  assert.equal(typeof bestEncoderFor, 'function');
});

// ---------- parseEncoders ----------

test('parseEncoders: realistic fixture - video encoders kept, audio/subtitle/garbage dropped', () => {
  const out = parseEncoders(FIXTURE);
  const names = out.map(e => e.name);
  // video encoders present (incl. every vendor + libx264)
  for (const n of ['libx264', 'libx264rgb', 'h264_amf', 'h264_nvenc', 'h264_qsv', 'h264_vaapi', 'h264_videotoolbox', 'a64multi', 'png']) {
    assert.ok(names.includes(n), `${n} missing`);
  }
  // audio/subtitle encoders filtered out (flags lack 'V')
  for (const n of ['aac', 'libmp3lame', 'pcm_s16le', 'subrip']) {
    assert.ok(!names.includes(n), `${n} should have been filtered`);
  }
  // banner / legend / separator / garbage lines produced no entries
  // (9 video encoders: a64multi, libx264, libx264rgb, amf, nvenc, qsv, vaapi,
  //  videotoolbox, png)
  assert.equal(out.length, 9);
  // every entry is well-formed and video-flagged
  for (const e of out) {
    assert.equal(typeof e.name, 'string');
    assert.equal(typeof e.description, 'string');
    assert.equal(typeof e.flags, 'string');
    assert.ok(e.flags.includes('V'), `${e.name}: flags ${e.flags} lack V`);
  }
  // name + description captured correctly (5th-token layout: flags, name, rest)
  const x264 = out.find(e => e.name === 'libx264');
  assert.equal(x264.flags, 'V....D');
  assert.equal(x264.description, 'libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)');
  const nvenc = out.find(e => e.name === 'h264_nvenc');
  assert.equal(nvenc.description, 'NVIDIA NVENC H.264 encoder (codec h264)');
});

test('parseEncoders: tolerant of empty, null and header-only input', () => {
  assert.deepEqual(parseEncoders(''), []);
  assert.deepEqual(parseEncoders(null), []);
  assert.deepEqual(parseEncoders(undefined), []);
  assert.deepEqual(parseEncoders('\n\n   \n'), []);
  // legend + separator only: the '=' legend names must not become encoders
  assert.deepEqual(parseEncoders('Encoders:\n  V..... = Video\n  A..... = Audio\n  ------\n'), []);
});

// ---------- rankHardwareEncoders ----------

test('rankHardwareEncoders: preference order over the present subset', () => {
  const list = entries('h264_vaapi', 'libx264', 'h264_nvenc', 'aac', 'h264_qsv');
  const ranked = rankHardwareEncoders(list);
  assert.deepEqual(ranked.map(e => e.name), ['h264_nvenc', 'h264_qsv', 'h264_vaapi']);
});

test('rankHardwareEncoders: partial presence, none, non-array, plain strings', () => {
  assert.deepEqual(rankHardwareEncoders(entries('h264_qsv', 'h264_amf')).map(e => e.name), ['h264_qsv', 'h264_amf']);
  assert.deepEqual(rankHardwareEncoders(entries('libx264', 'aac')), []); // libx264 is not hardware
  assert.deepEqual(rankHardwareEncoders([]), []);
  assert.deepEqual(rankHardwareEncoders(null), []);
  assert.deepEqual(rankHardwareEncoders('nope'), []);
  // plain name strings are accepted and returned as-is
  assert.deepEqual(rankHardwareEncoders(['h264_amf', 'h264_nvenc']), ['h264_nvenc', 'h264_amf']);
  // custom preference order honoured
  const custom = rankHardwareEncoders(entries('h264_vaapi', 'h264_nvenc'), ['h264_vaapi', 'h264_nvenc']);
  assert.deepEqual(custom.map(e => e.name), ['h264_vaapi', 'h264_nvenc']);
});

test('rankHardwareEncoders: does not mutate its input', () => {
  const list = entries('h264_vaapi', 'h264_nvenc', 'h264_qsv');
  const snap = JSON.stringify(list);
  rankHardwareEncoders(list);
  assert.equal(JSON.stringify(list), snap);
});

// ---------- bestEncoder ----------

test('bestEncoder: top hardware preference when present', () => {
  const list = entries('libx264', 'h264_videotoolbox', 'h264_nvenc', 'h264_qsv');
  assert.deepEqual(bestEncoder(list), { name: 'h264_nvenc', label: 'NVIDIA NVENC (GPU)', isHardware: true });
  const qsvOnly = bestEncoder(entries('libx264', 'h264_qsv'));
  assert.deepEqual(qsvOnly, { name: 'h264_qsv', label: 'Intel Quick Sync (GPU)', isHardware: true });
});

test('bestEncoder: preferHardware false and no-hardware cases fall back to libx264', () => {
  const fb = { name: 'libx264', label: 'x264 (CPU)', isHardware: false };
  assert.deepEqual(bestEncoder(entries('h264_nvenc'), { preferHardware: false }), fb);
  assert.deepEqual(bestEncoder(entries('libx264', 'aac')), fb);
  assert.deepEqual(bestEncoder([]), fb);
  // garbage entries are tolerated, never selected
  assert.deepEqual(bestEncoder([null, 42, {}]), fb);
  // the fallback is handed out as a fresh copy: mutating it cannot poison the constant
  const b1 = bestEncoder([]);
  b1.name = 'hacked';
  assert.equal(bestEncoder([]).name, 'libx264');
  assert.equal(ENCODER_FALLBACK.name, 'libx264');
});

test('bestEncoderFor: board-compat alias adds argv for the selected encoder', () => {
  const r = bestEncoderFor(entries('h264_nvenc'), { quality: 'high' });
  assert.equal(r.name, 'h264_nvenc');
  assert.equal(r.isHardware, true);
  assert.deepEqual(r.args, encoderArgs('h264_nvenc', 'high'));
  const fb = bestEncoderFor([], {});
  assert.equal(fb.name, 'libx264');
  assert.deepEqual(fb.args, encoderArgs('libx264', 'medium')); // default quality
});

// ---------- encoderArgs: exact argv per vendor ----------

test('encoderArgs: libx264 mirrors the exporter crf/preset convention', () => {
  assert.deepEqual(encoderArgs('libx264', 'low'), ['-c:v', 'libx264', '-preset', 'medium', '-crf', '26']);
  assert.deepEqual(encoderArgs('libx264', 'medium'), ['-c:v', 'libx264', '-preset', 'medium', '-crf', '21']);
  assert.deepEqual(encoderArgs('libx264', 'high'), ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18']);
});

test('encoderArgs: h264_nvenc preset + cq mapping', () => {
  assert.deepEqual(encoderArgs('h264_nvenc', 'low'), ['-c:v', 'h264_nvenc', '-preset', 'p1', '-rc', 'vbr', '-cq', '28', '-b:v', '0']);
  assert.deepEqual(encoderArgs('h264_nvenc', 'medium'), ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0']);
  assert.deepEqual(encoderArgs('h264_nvenc', 'high'), ['-c:v', 'h264_nvenc', '-preset', 'p7', '-rc', 'vbr', '-cq', '18', '-b:v', '0']);
});

test('encoderArgs: h264_qsv preset + global_quality mapping', () => {
  assert.deepEqual(encoderArgs('h264_qsv', 'low'), ['-c:v', 'h264_qsv', '-preset', 'fast', '-global_quality', '32']);
  assert.deepEqual(encoderArgs('h264_qsv', 'medium'), ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '26']);
  assert.deepEqual(encoderArgs('h264_qsv', 'high'), ['-c:v', 'h264_qsv', '-preset', 'slow', '-global_quality', '21']);
});

test('encoderArgs: h264_amf quality + cqp quantizer mapping', () => {
  assert.deepEqual(encoderArgs('h264_amf', 'low'), ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '28', '-qp_p', '28']);
  assert.deepEqual(encoderArgs('h264_amf', 'medium'), ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23']);
  assert.deepEqual(encoderArgs('h264_amf', 'high'), ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '18']);
});

test('encoderArgs: h264_vaapi and h264_videotoolbox mappings', () => {
  assert.deepEqual(encoderArgs('h264_vaapi', 'low'), ['-c:v', 'h264_vaapi', '-qp', '28']);
  assert.deepEqual(encoderArgs('h264_vaapi', 'medium'), ['-c:v', 'h264_vaapi', '-qp', '23']);
  assert.deepEqual(encoderArgs('h264_vaapi', 'high'), ['-c:v', 'h264_vaapi', '-qp', '18']);
  assert.deepEqual(encoderArgs('h264_videotoolbox', 'low'), ['-c:v', 'h264_videotoolbox', '-q:v', '40']);
  assert.deepEqual(encoderArgs('h264_videotoolbox', 'medium'), ['-c:v', 'h264_videotoolbox', '-q:v', '60']);
  assert.deepEqual(encoderArgs('h264_videotoolbox', 'high'), ['-c:v', 'h264_videotoolbox', '-q:v', '80']);
});

// ---------- encoderArgs: quality monotonicity ----------

test('encoderArgs: quantizer quality is monotonic (high quality -> lower quantizer; vt -> higher)', () => {
  const lower = (argv, flag) => Number(flagValue(encoderArgs(argv[1], 'low'), flag));
  const mid = (argv, flag) => Number(flagValue(encoderArgs(argv[1], 'medium'), flag));
  const high = (argv, flag) => Number(flagValue(encoderArgs(argv[1], 'high'), flag));
  const cases = [
    [['-c:v', 'libx264'], '-crf'],
    [['-c:v', 'h264_nvenc'], '-cq'],
    [['-c:v', 'h264_qsv'], '-global_quality'],
    [['-c:v', 'h264_amf'], '-qp_i'],
    [['-c:v', 'h264_amf'], '-qp_p'],
    [['-c:v', 'h264_vaapi'], '-qp']
  ];
  for (const [argv, flag] of cases) {
    const l = lower(argv, flag), m = mid(argv, flag), h = high(argv, flag);
    assert.ok(l > m && m > h, `${argv[1]} ${flag}: expected low > medium > high, got ${l}/${m}/${h}`);
  }
  // videotoolbox runs the other way: higher -q:v is better
  const qv = q => Number(flagValue(encoderArgs('h264_videotoolbox', q), '-q:v'));
  assert.ok(qv('low') < qv('medium') && qv('medium') < qv('high'));
  // nvenc preset ladder moves with quality too
  const presets = ['low', 'medium', 'high'].map(q => flagValue(encoderArgs('h264_nvenc', q), '-preset'));
  assert.deepEqual(presets, ['p1', 'p5', 'p7']);
});

// ---------- encoderArgs: injection safety ----------

test('encoderArgs: unknown encoder names are rejected', () => {
  assert.throws(() => encoderArgs('h264_bogus', 'high'), /unsupported encoder/);
  assert.throws(() => encoderArgs('libx264; rm -rf /', 'high'), /unsupported encoder/);
  assert.throws(() => encoderArgs('libx264 -y', 'high'), /unsupported encoder/);
  assert.throws(() => encoderArgs(null, 'high'), /unsupported encoder/);
  assert.throws(() => encoderArgs('constructor', 'high'), /unsupported encoder/); // Set lookup, not property access
  assert.throws(() => encoderArgs({}, 'high'), /unsupported encoder/);
});

test('encoderArgs: invalid quality values are rejected, never interpolated', () => {
  for (const bad of ['banana', 'High', '23', '21 -c copy', '-crf 0', 'medium ', ' true']) {
    assert.throws(() => encoderArgs('libx264', bad), /quality must be/, `quality ${JSON.stringify(bad)} should throw`);
  }
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => encoderArgs('libx264', bad), /finite number/);
  }
  for (const bad of [{}, [], true, false, () => 'high', { toString: () => 'high' }]) {
    assert.throws(() => encoderArgs('libx264', bad), /quality must be/);
  }
});

test('encoderArgs: every fragment is a safe token (no whitespace or shell metacharacters)', () => {
  // colons are part of legitimate ffmpeg flag names (-c:v, -q:v, -b:v); argv
  // fragments are spawned without a shell, so the real risks are whitespace,
  // quotes and shell metacharacters - none of which may appear.
  const safe = /^[\w.:+-]+$/;
  for (const enc of ['libx264', ...HW_PREFERENCE]) {
    for (const q of ['low', 'medium', 'high', 0, 37, 100]) {
      for (const frag of encoderArgs(enc, q)) {
        assert.match(frag, safe, `${enc} @ ${JSON.stringify(q)}: unsafe fragment ${JSON.stringify(frag)}`);
      }
    }
  }
});

// ---------- encoderArgs: quality defaults + numeric mode ----------

test('encoderArgs: missing quality defaults to medium', () => {
  const med = encoderArgs('libx264', 'medium');
  assert.deepEqual(encoderArgs('libx264'), med);
  assert.deepEqual(encoderArgs('libx264', undefined), med);
  assert.deepEqual(encoderArgs('libx264', null), med);
  assert.deepEqual(encoderArgs('libx264', ''), med);
});

test('encoderArgs: numeric quality (0..100) interpolates, clamps and stays monotonic', () => {
  // libx264 crf anchors 26 (q=0) .. 18 (q=100)
  assert.equal(flagValue(encoderArgs('libx264', 0), '-crf'), '26');
  assert.equal(flagValue(encoderArgs('libx264', 100), '-crf'), '18');
  assert.equal(flagValue(encoderArgs('libx264', 50), '-crf'), '22');
  // out-of-range numbers clamp instead of throwing
  assert.equal(flagValue(encoderArgs('libx264', 150), '-crf'), '18');
  assert.equal(flagValue(encoderArgs('libx264', -20), '-crf'), '26');
  // monotonic across the scale
  assert.ok(Number(flagValue(encoderArgs('libx264', 90), '-crf')) < Number(flagValue(encoderArgs('libx264', 10), '-crf')));
  // nvenc: preset ladder + cq both move with quality
  assert.equal(flagValue(encoderArgs('h264_nvenc', 100), '-preset'), 'p7');
  assert.equal(flagValue(encoderArgs('h264_nvenc', 0), '-preset'), 'p1');
  assert.equal(flagValue(encoderArgs('h264_nvenc', 100), '-cq'), '18');
  // amf enum ladder
  assert.equal(flagValue(encoderArgs('h264_amf', 0), '-quality'), 'speed');
  assert.equal(flagValue(encoderArgs('h264_amf', 100), '-quality'), 'quality');
  // qsv mid-scale lands on 'medium'
  assert.equal(flagValue(encoderArgs('h264_qsv', 50), '-preset'), 'medium');
  // videotoolbox: higher numeric quality -> higher -q:v
  assert.ok(Number(flagValue(encoderArgs('h264_videotoolbox', 90), '-q:v')) > Number(flagValue(encoderArgs('h264_videotoolbox', 10), '-q:v')));
});

// ---------- mirror check vs exporter.js (behavioral, not constants) ----------
// exporter.js is plain ESM and import-safe headlessly (exporter.test.mjs does
// the same); if that ever stops being true the mirror test skips instead of
// failing the suite.
let X = null;
try { X = await core('exporter'); } catch { /* exporter pulled DOM-bound deps */ }

test('libx264 argv mirrors exporter.js crf/preset convention', {
  skip: X ? false : 'exporter.js not importable headlessly'
}, () => {
  const expected = { high: '18', medium: '21', low: '26' }; // exporter.js crfMap
  for (const q of ['high', 'medium', 'low']) {
    const p = project([track('vt', 'video', [clip('a', 'm1', 0, 5)])], [media('m1', 'c.mp4', 'video', 10)]);
    const r = X.buildExportArgs(p, settings({ quality: q, format: 'mp4' }), 'out.mp4', { warnings: [] });
    const expCrf = r.args[r.args.indexOf('-crf') + 1];
    const expPreset = r.args[r.args.indexOf('-preset') + 1];
    assert.equal(expCrf, expected[q], `exporter crf changed for ${q}`);
    assert.equal(expPreset, 'medium', 'exporter preset changed');
    const mine = encoderArgs('libx264', q);
    assert.equal(flagValue(mine, '-crf'), expCrf, `crf mismatch at ${q}`);
    assert.equal(flagValue(mine, '-preset'), expPreset, `preset mismatch at ${q}`);
  }
});

// ---------- real probe (tolerant) ----------

test('probeEncoders: rejects missing ffmpegPath without spawning', async () => {
  await assert.rejects(() => probeEncoders({}), /ffmpegPath is required/);
  await assert.rejects(() => probeEncoders(), /ffmpegPath is required/);
});

test('probeEncoders: rejects a nonexistent binary (spawn failure)', async () => {
  await assert.rejects(() => probeEncoders({ ffmpegPath: 'definitely-not-an-ffmpeg-binary' }), /probeEncoders failed/);
});

test('real probe: ffmpeg -encoders resolves; libx264 present; hardware may be empty', async () => {
  const list = await probeEncoders({ ffmpegPath: FFMPEG });
  assert.ok(Array.isArray(list) && list.length > 0, 'probe returned no encoders');
  for (const e of list) {
    assert.equal(typeof e.name, 'string');
    assert.equal(typeof e.description, 'string');
    assert.ok(e.flags.includes('V'));
  }
  const names = list.map(e => e.name);
  assert.ok(names.includes('libx264'), `libx264 missing from probe result (${names.length} video encoders)`);
  // Hardware presence depends on the machine/build: log what was found and
  // accept either outcome - the fallback keeps the pipeline renderable.
  const hw = rankHardwareEncoders(list);
  console.log(`[encoders.test] probed ${list.length} video encoders; hardware found: ${hw.map(e => e.name).join(', ') || '(none)'}`);
  const best = bestEncoder(list);
  assert.ok(best.isHardware ? HW_PREFERENCE.includes(best.name) : best.name === 'libx264');
  // ONE real probe per suite: detectHardwareEncoders is only existence-checked
  // (contract test above) - it is a one-line delegation to probeEncoders.
});