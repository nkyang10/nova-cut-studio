// tests/encoders.test.mjs - unit tests for the encoder detection engine
// (renderer/js/encoders.js). Hermetic parsing/ranking/argv tests + ONE
// tolerant real-ffmpeg probe (asserts libx264 present; the hardware list may
// be empty on machines without a supported GPU - the test passes either way).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { core, FFMPEG, ROOT, media, clip, track, project, settings } from './helpers.mjs';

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

// ---------------------------------------------------------------------------
// Sprint 15D (task-38): HEVC/AV1 catalog expansion - libx265 (HEVC software),
// libsvtav1 (SVT-AV1 software) + the hardware HEVC/AV1 variants. The frozen
// S15-B contracts above (HW_PREFERENCE list, ENCODER_FALLBACK, bestEncoder
// ranking, libx264 argv) are re-asserted below to prove the extension is
// purely additive; the no-flag byte-identity is pinned against exporter.js.
// ---------------------------------------------------------------------------

const { HW_HEVC_PREFERENCE, HW_AV1_PREFERENCE, HW_PREFERENCE_ALL } = E;

// The ids the S15-D catalog adds on top of the frozen S15-B set.
const S15D_NEW_IDS = ['libx265', 'libsvtav1', ...HW_HEVC_PREFERENCE, ...HW_AV1_PREFERENCE];

test('S15-D: extended registry structures; frozen contracts unchanged', () => {
  // HW_PREFERENCE stays frozen at the H.264 list (the GUI dialog + main.js
  // mirror key off it); the extended families live beside it. Sprint 26A
  // (task-55): hevc_amf/av1_amf join the END of their family blocks (after
  // their H.264 AMF sibling, which sits in the frozen H.264 block).
  assert.deepEqual(HW_PREFERENCE, ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox']);
  assert.deepEqual(HW_HEVC_PREFERENCE, ['hevc_nvenc', 'hevc_qsv', 'hevc_amf']);
  assert.deepEqual(HW_AV1_PREFERENCE, ['av1_nvenc', 'av1_qsv', 'av1_amf']);
  assert.deepEqual(HW_PREFERENCE_ALL, [...HW_PREFERENCE, 'hevc_nvenc', 'hevc_qsv', 'hevc_amf', 'av1_nvenc', 'av1_qsv', 'av1_amf']);
  // ENCODER_FALLBACK is untouched by the expansion.
  assert.deepEqual(ENCODER_FALLBACK, { name: 'libx264', label: 'x264 (CPU)', isHardware: false });
  // every cataloged id builds argv (KNOWN_ENCODERS membership is observable
  // through encoderArgs - unknown names throw).
  for (const id of ['libx264', ...HW_PREFERENCE, ...S15D_NEW_IDS]) {
    assert.doesNotThrow(() => encoderArgs(id, 'medium'), `${id} must be in the catalog`);
  }
});

test('S15-D: parseEncoders handles the extended encoder names', () => {
  const ext = [
    'Encoders:',
    '  ------',
    '  V....D libx265              libx265 H.265 / HEVC (codec hevc)',
    '  V....D libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)',
    '  V....D hevc_nvenc           NVIDIA NVENC hevc encoder (codec hevc)',
    '  V....D av1_nvenc            NVIDIA NVENC av1 encoder (codec av1)',
    '  V..... hevc_qsv             HEVC (Intel Quick Sync Video acceleration) (codec hevc)',
    '  V..... av1_qsv              AV1 (Intel Quick Sync Video acceleration) (codec av1)',
    '  A..... aac                  AAC (Advanced Audio Coding)'
  ].join('\n');
  const out = parseEncoders(ext);
  const names = out.map(e => e.name);
  for (const n of ['libx265', 'libsvtav1', 'hevc_nvenc', 'av1_nvenc', 'hevc_qsv', 'av1_qsv']) {
    assert.ok(names.includes(n), `${n} missing`);
  }
  assert.ok(!names.includes('aac'), 'audio encoder must stay filtered');
  assert.equal(out.length, 6);
  const x265 = out.find(e => e.name === 'libx265');
  assert.equal(x265.description, 'libx265 H.265 / HEVC (codec hevc)');
});

test('S15-D: encoderArgs exact argv per new vendor (quality buckets)', () => {
  // libx265 mirrors the libx264 shape: preset pinned 'medium', CRF carries
  // the buckets (x264 anchors +5 - default-parity offset, see encoders.js).
  assert.deepEqual(encoderArgs('libx265', 'low'), ['-c:v', 'libx265', '-preset', 'medium', '-crf', '31']);
  assert.deepEqual(encoderArgs('libx265', 'medium'), ['-c:v', 'libx265', '-preset', 'medium', '-crf', '26']);
  assert.deepEqual(encoderArgs('libx265', 'high'), ['-c:v', 'libx265', '-preset', 'medium', '-crf', '23']);
  // libsvtav1: preset + crf both move. SVT-AV1 direction (official docs):
  // higher preset = faster; 8 is the SVT-AV1 app default, crf default 35.
  assert.deepEqual(encoderArgs('libsvtav1', 'low'), ['-c:v', 'libsvtav1', '-preset', '10', '-crf', '40']);
  assert.deepEqual(encoderArgs('libsvtav1', 'medium'), ['-c:v', 'libsvtav1', '-preset', '8', '-crf', '35']);
  assert.deepEqual(encoderArgs('libsvtav1', 'high'), ['-c:v', 'libsvtav1', '-preset', '5', '-crf', '30']);
  // NVENC HEVC/AV1: identical shape to h264_nvenc (same wrapper options).
  assert.deepEqual(encoderArgs('hevc_nvenc', 'low'), ['-c:v', 'hevc_nvenc', '-preset', 'p1', '-rc', 'vbr', '-cq', '28', '-b:v', '0']);
  assert.deepEqual(encoderArgs('hevc_nvenc', 'medium'), ['-c:v', 'hevc_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0']);
  assert.deepEqual(encoderArgs('hevc_nvenc', 'high'), ['-c:v', 'hevc_nvenc', '-preset', 'p7', '-rc', 'vbr', '-cq', '18', '-b:v', '0']);
  assert.deepEqual(encoderArgs('av1_nvenc', 'low'), ['-c:v', 'av1_nvenc', '-preset', 'p1', '-rc', 'vbr', '-cq', '28', '-b:v', '0']);
  assert.deepEqual(encoderArgs('av1_nvenc', 'medium'), ['-c:v', 'av1_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0']);
  assert.deepEqual(encoderArgs('av1_nvenc', 'high'), ['-c:v', 'av1_nvenc', '-preset', 'p7', '-rc', 'vbr', '-cq', '18', '-b:v', '0']);
  // QSV HEVC/AV1: identical shape to h264_qsv (same preset enum + -global_quality).
  assert.deepEqual(encoderArgs('hevc_qsv', 'low'), ['-c:v', 'hevc_qsv', '-preset', 'fast', '-global_quality', '32']);
  assert.deepEqual(encoderArgs('hevc_qsv', 'medium'), ['-c:v', 'hevc_qsv', '-preset', 'medium', '-global_quality', '26']);
  assert.deepEqual(encoderArgs('hevc_qsv', 'high'), ['-c:v', 'hevc_qsv', '-preset', 'slow', '-global_quality', '21']);
  assert.deepEqual(encoderArgs('av1_qsv', 'low'), ['-c:v', 'av1_qsv', '-preset', 'fast', '-global_quality', '32']);
  assert.deepEqual(encoderArgs('av1_qsv', 'medium'), ['-c:v', 'av1_qsv', '-preset', 'medium', '-global_quality', '26']);
  assert.deepEqual(encoderArgs('av1_qsv', 'high'), ['-c:v', 'av1_qsv', '-preset', 'slow', '-global_quality', '21']);
});

test('S15-D: quality monotonicity for the new families', () => {
  const num = (enc, q, flag) => Number(flagValue(encoderArgs(enc, q), flag));
  // quantizer flags run "higher number = lower quality" like the H.264 set
  for (const [enc, flag] of [
    ['libx265', '-crf'], ['libsvtav1', '-crf'],
    ['hevc_nvenc', '-cq'], ['av1_nvenc', '-cq'],
    ['hevc_qsv', '-global_quality'], ['av1_qsv', '-global_quality']
  ]) {
    const l = num(enc, 'low', flag), m = num(enc, 'medium', flag), h = num(enc, 'high', flag);
    assert.ok(l > m && m > h, `${enc} ${flag}: expected low > medium > high, got ${l}/${m}/${h}`);
  }
  // SVT-AV1 presets run the opposite way from NVENC/QSV numbers: higher
  // preset = FASTER = the low-quality bucket (official docs direction).
  const svtPreset = q => Number(flagValue(encoderArgs('libsvtav1', q), '-preset'));
  assert.ok(svtPreset('low') > svtPreset('medium') && svtPreset('medium') > svtPreset('high'),
    'svt preset: low > medium > high (higher = faster)');
  // preset ladders move with quality on the NVENC/QSV families too
  assert.deepEqual(['low', 'medium', 'high'].map(q => flagValue(encoderArgs('hevc_nvenc', q), '-preset')), ['p1', 'p5', 'p7']);
  assert.deepEqual(['low', 'medium', 'high'].map(q => flagValue(encoderArgs('av1_qsv', q), '-preset')), ['fast', 'medium', 'slow']);
  // libx265 keeps the preset pinned exactly like libx264
  assert.deepEqual(['low', 'medium', 'high'].map(q => flagValue(encoderArgs('libx265', q), '-preset')), ['medium', 'medium', 'medium']);
});

test('S15-D: numeric quality mode interpolates for the new families', () => {
  // libx265: crf anchors 31 (q=0) .. 23 (q=100), preset stays 'medium'
  assert.equal(flagValue(encoderArgs('libx265', 0), '-crf'), '31');
  assert.equal(flagValue(encoderArgs('libx265', 100), '-crf'), '23');
  assert.equal(flagValue(encoderArgs('libx265', 150), '-crf'), '23'); // clamp
  assert.equal(flagValue(encoderArgs('libx265', -20), '-crf'), '31');
  // libsvtav1: preset ladder '13' (fastest, q=0) .. '0' (slowest, q=100),
  // crf anchors 40 .. 30
  assert.equal(flagValue(encoderArgs('libsvtav1', 0), '-preset'), '13');
  assert.equal(flagValue(encoderArgs('libsvtav1', 100), '-preset'), '0');
  assert.equal(flagValue(encoderArgs('libsvtav1', 0), '-crf'), '40');
  assert.equal(flagValue(encoderArgs('libsvtav1', 100), '-crf'), '30');
  assert.ok(Number(flagValue(encoderArgs('libsvtav1', 90), '-preset')) < Number(flagValue(encoderArgs('libsvtav1', 10), '-preset')),
    'higher numeric quality -> slower (lower) svt preset');
  // NVENC/QSV families share the H.264 ladders + anchors
  assert.equal(flagValue(encoderArgs('hevc_nvenc', 0), '-preset'), 'p1');
  assert.equal(flagValue(encoderArgs('av1_nvenc', 100), '-preset'), 'p7');
  assert.equal(flagValue(encoderArgs('av1_nvenc', 100), '-cq'), '18');
  assert.equal(flagValue(encoderArgs('hevc_qsv', 0), '-preset'), 'veryfast');
  assert.equal(flagValue(encoderArgs('av1_qsv', 100), '-preset'), 'veryslow');
  assert.equal(flagValue(encoderArgs('hevc_qsv', 100), '-global_quality'), '21');
});

test('S15-D: ranking with the new encoders present/absent', () => {
  // extended view: H.264 block first (frozen order), then HEVC, then AV1
  const list = entries('av1_qsv', 'hevc_nvenc', 'h264_nvenc', 'libx265', 'h264_qsv');
  const ranked = rankHardwareEncoders(list, HW_PREFERENCE_ALL);
  assert.deepEqual(ranked.map(e => e.name), ['h264_nvenc', 'h264_qsv', 'hevc_nvenc', 'av1_qsv']);
  // libx265 is software: never ranked as hardware
  assert.ok(!ranked.some(e => e.name === 'libx265'));
  // custom prefs honoured for the extended families
  const custom = rankHardwareEncoders(entries('av1_nvenc', 'hevc_nvenc'), ['av1_nvenc', 'hevc_nvenc']);
  assert.deepEqual(custom.map(e => e.name), ['av1_nvenc', 'hevc_nvenc']);
  // DEFAULT ranking ignores the extended families (frozen H.264-only contract)
  assert.deepEqual(rankHardwareEncoders(entries('hevc_nvenc', 'av1_nvenc', 'h264_qsv')).map(e => e.name), ['h264_qsv']);
  assert.deepEqual(rankHardwareEncoders(entries('libx265', 'libsvtav1')), []);
  // bestEncoder still returns only frozen-contract names, even when the list
  // carries extended hardware: auto-selection must not change codec families.
  assert.deepEqual(bestEncoder(entries('libx264', 'hevc_nvenc')), ENCODER_FALLBACK);
  assert.deepEqual(bestEncoder(entries('h264_nvenc', 'hevc_nvenc')), { name: 'h264_nvenc', label: 'NVIDIA NVENC (GPU)', isHardware: true });
  assert.deepEqual(bestEncoder(entries('libx264', 'av1_qsv', 'libsvtav1')), ENCODER_FALLBACK);
  // ranking never mutates its input (extended lists too)
  const snap = JSON.stringify(list);
  rankHardwareEncoders(list, HW_PREFERENCE_ALL);
  assert.equal(JSON.stringify(list), snap);
});

test('S15-D: injection safety + strict ids for the new families', () => {
  const safe = /^[\w.:+-]+$/;
  for (const enc of ['libx265', 'libsvtav1', ...HW_HEVC_PREFERENCE, ...HW_AV1_PREFERENCE]) {
    for (const q of ['low', 'medium', 'high', 0, 37, 100]) {
      for (const frag of encoderArgs(enc, q)) {
        assert.match(frag, safe, `${enc} @ ${JSON.stringify(q)}: unsafe fragment ${JSON.stringify(frag)}`);
      }
    }
  }
  // encoders.js takes EXACT catalog ids only - the CLI alias layer (x265,
  // hevc, av1, svt-av1, ...) is not part of the argv engine.
  for (const bad of ['x265', 'hevc', 'av1', 'svt-av1', 'hevc-nvenc', 'libx265 ', 'libx265; rm -rf /', 'h265_nvenc']) {
    assert.throws(() => encoderArgs(bad, 'high'), /unsupported encoder/, `${JSON.stringify(bad)} must be rejected`);
  }
  // invalid quality values throw for the new families too (never interpolated)
  for (const enc of ['libx265', 'libsvtav1', 'hevc_nvenc', 'av1_qsv']) {
    assert.throws(() => encoderArgs(enc, 'banana'), /quality must be/);
    assert.throws(() => encoderArgs(enc, NaN), /finite number/);
  }
});

test('S15-D: no-flag exports stay byte-identical (legacy default segment)', {
  skip: X ? false : 'exporter.js not importable headlessly'
}, () => {
  // The no-encoder path must produce the exact pre-S15 argv: the legacy
  // default segment lives in exporter.js and the catalog never touches it.
  const legacy = q => ['-c:v', 'libx264', '-preset', 'medium', '-crf', String({ high: 18, medium: 21, low: 26 }[q])];
  for (const q of ['high', 'medium', 'low']) {
    const p = project([track('vt', 'video', [clip('a', 'm1', 0, 5)])], [media('m1', 'c.mp4', 'video', 10)]);
    const r = X.buildExportArgs(p, settings({ quality: q, format: 'mp4' }), 'out.mp4', { warnings: [] });
    const i = r.args.indexOf('-c:v');
    assert.deepEqual(r.args.slice(i, i + 6), legacy(q), `no-flag argv changed for ${q}`);
    // 'auto' also means "no selection reached the exporter" -> same segment
    const rAuto = X.buildExportArgs(p, settings({ quality: q, format: 'mp4', encoder: 'auto' }), 'out.mp4', { warnings: [] });
    assert.deepEqual(rAuto.args.slice(rAuto.args.indexOf('-c:v'), rAuto.args.indexOf('-c:v') + 6), legacy(q), `auto argv changed for ${q}`);
  }
});

test('S15-D: new ids flow through exporter.js argv + preset override', {
  skip: X ? false : 'exporter.js not importable headlessly'
}, () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 5)])], [media('m1', 'c.mp4', 'video', 10)]);
  const segOf = (settingsExtra, q) => {
    const r = X.buildExportArgs(p, settings({ quality: q, format: 'mp4', ...settingsExtra }), 'out.mp4', { warnings: [] });
    // 10-token window: the longest new-family segment (NVENC shape) is 10
    return r.args.slice(r.args.indexOf('-c:v'), r.args.indexOf('-c:v') + 10);
  };
  // medium-bucket segments match encoderArgs() exactly (container flags follow)
  assert.deepEqual(segOf({ encoder: 'libx265' }, 'medium').slice(0, 6), encoderArgs('libx265', 'medium'));
  assert.deepEqual(segOf({ encoder: 'libsvtav1' }, 'medium').slice(0, 6), encoderArgs('libsvtav1', 'medium'));
  assert.deepEqual(segOf({ encoder: 'hevc_nvenc' }, 'medium').slice(0, 10), encoderArgs('hevc_nvenc', 'medium'));
  // validated preset overrides replace the speed token (exporter ladder mirror)
  assert.equal(flagValue(segOf({ encoder: 'libx265', encoderPreset: 'placebo' }, 'medium'), '-preset'), 'placebo');
  assert.equal(flagValue(segOf({ encoder: 'libsvtav1', encoderPreset: '12' }, 'medium'), '-preset'), '12');
  assert.equal(flagValue(segOf({ encoder: 'hevc_nvenc', encoderPreset: 'p6' }, 'medium'), '-preset'), 'p6');
  assert.equal(flagValue(segOf({ encoder: 'av1_qsv', encoderPreset: 'slower' }, 'medium'), '-preset'), 'slower');
  // a preset outside the family ladder warns and keeps the builder value
  const warnings = [];
  const r = X.buildExportArgs(p, settings({ quality: 'medium', format: 'mp4', encoder: 'libsvtav1', encoderPreset: 'p5' }), 'out.mp4', { warnings });
  assert.ok(warnings.some(w => /not declared for libsvtav1/.test(w)), JSON.stringify(warnings));
  assert.equal(flagValue(r.args.slice(r.args.indexOf('-c:v')), '-preset'), '8');
  // an unknown encoder name still degrades to the legacy default with a warning
  const warnings2 = [];
  const r2 = X.buildExportArgs(p, settings({ quality: 'medium', format: 'mp4', encoder: 'libsvtav1x' }), 'out.mp4', { warnings: warnings2 });
  assert.ok(warnings2.some(w => /using default x264/.test(w)), JSON.stringify(warnings2));
  assert.deepEqual(r2.args.slice(r2.args.indexOf('-c:v'), r2.args.indexOf('-c:v') + 6), legacy264Medium());
});

function legacy264Medium() {
  return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '21'];
}

test('S15-D: real probe parses the extended ids gracefully (presence-dependent)', async () => {
  const list = await probeEncoders({ ffmpegPath: FFMPEG });
  const names = list.map(e => e.name);
  const found = S15D_NEW_IDS.filter(n => names.includes(n));
  console.log(`[encoders.test] S15-D extended ids compiled in: ${found.join(', ') || '(none)'}`);
  // whatever the build has, the extended ranking stays consistent with
  // HW_PREFERENCE_ALL order and only ever returns hardware names.
  const ranked = rankHardwareEncoders(list, HW_PREFERENCE_ALL);
  for (const e of ranked) {
    assert.ok(HW_PREFERENCE_ALL.includes(e.name), `${e.name} ranked outside HW_PREFERENCE_ALL`);
  }
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(HW_PREFERENCE_ALL.indexOf(ranked[i - 1].name) < HW_PREFERENCE_ALL.indexOf(ranked[i].name),
      'extended ranking must follow HW_PREFERENCE_ALL order');
  }
  // the frozen default ranking/bestEncoder contract holds on the real list too
  const best = bestEncoder(list);
  assert.ok(best.isHardware ? HW_PREFERENCE.includes(best.name) : best.name === 'libx264');
});

// ---------------------------------------------------------------------------
// Sprint 15D follow-up B (task-41): main.js media:encoders CJS mirror
// faithfulness pin. The marked mirror block is extracted from main.js source
// and executed (the vm/Function marked-block pattern used by
// tests/proxy.test.mjs, tests/tts.test.mjs and tests/mediaorg.test.mjs -
// main.js is Electron-bound CJS and not importable under node --test), then
// compared against the encoders.js reference (parseEncoders +
// rankHardwareEncoders with HW_PREFERENCE_ALL) on a sample `ffmpeg -encoders`
// fixture that includes the extended HEVC/AV1 families. Hermetic: no real
// ffmpeg, no spawn.
// ---------------------------------------------------------------------------

const MIRROR_FIXTURE = [
  'ffmpeg version 6.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2023 the FFmpeg developers',
  'built with gcc 12.2.0 (Rev10, Built by MSYS2 project)',
  'configuration: --toolchain=msvc --enable-libx264 --enable-gpl',
  'Encoders:',
  '  V..... = Video',
  '  A..... = Audio',
  '  ------',
  '  V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC (codec h264)',
  '  V....D libx264rgb           libx264 H.264 / AVC RGB (codec h264)',
  '  V....D libx265              libx265 H.265 / HEVC (codec hevc)',
  '  V....D libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)',
  '  V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)',
  '  V....D hevc_nvenc           NVIDIA NVENC hevc encoder (codec hevc)',
  '  V....D av1_nvenc            NVIDIA NVENC av1 encoder (codec av1)',
  '  V..... h264_qsv             H.264 (Intel Quick Sync Video acceleration) (codec h264)',
  '  V..... hevc_qsv             HEVC (Intel Quick Sync Video acceleration) (codec hevc)',
  '  V..... av1_qsv              AV1 (Intel Quick Sync Video acceleration) (codec av1)',
  '  V....D h264_amf             AMD AMF H.264 Encoder (codec h264)',
  '  V....D h264_vaapi           H.264/AVC (VAAPI) (codec h264)',
  '  V....D h264_videotoolbox    H.264/AVC (VideoToolbox) (codec h264)',
  '  A..... aac                  AAC (Advanced Audio Coding)',
  '  S..... subrip               SubViewer subtitle',
  '',
  '   ',
  'this line is garbage and has no flags column'
].join('\n');

test('main.js encoder mirror: marked block extracts and is pure', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  const start = main.indexOf('// >>> encoder probe mirror (kept in sync: renderer/js/encoders.js) >>>');
  const end = main.indexOf('// <<< encoder probe mirror <<<');
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked encoder probe mirror');
  const snippet = main.slice(start, end);
  // Pure block: no electron/fs/runProcess references may leak in (the proxy
  // mirror precedent). Executing it under new Function proves it binds
  // nothing from its module scope.
  assert.ok(!/require\(|electron|runProcess|__dirname|process\./.test(snippet), 'mirror block must stay pure');
  const M = new Function(`${snippet}\nreturn { parseEncodersMirror, buildEncoderListMirror, ENCODER_HW_PREFERENCE_ALL_MIRROR };`)();
  assert.equal(typeof M.parseEncodersMirror, 'function');
  assert.equal(typeof M.buildEncoderListMirror, 'function');
  // The mirror's extended hardware preference equals encoders.js
  // HW_PREFERENCE_ALL (frozen H.264 block first, then HEVC, then AV1).
  assert.deepEqual(M.ENCODER_HW_PREFERENCE_ALL_MIRROR, HW_PREFERENCE_ALL);
});

test('main.js encoder mirror: parse + extended rank match encoders.js on the fixture', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  const start = main.indexOf('// >>> encoder probe mirror (kept in sync: renderer/js/encoders.js) >>>');
  const end = main.indexOf('// <<< encoder probe mirror <<<');
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked encoder probe mirror');
  const M = new Function(
    `${main.slice(start, end)}\nreturn { parseEncodersMirror, buildEncoderListMirror };`
  )();

  const ref = parseEncoders(MIRROR_FIXTURE);           // encoders.js reference
  const mine = M.parseEncodersMirror(MIRROR_FIXTURE);  // main.js mirror

  // 1) parse faithfulness: same video-encoder names in the same order
  //    (banner/legend/separator/audio/subtitle/garbage dropped by both).
  assert.deepEqual(mine.map(e => e.name), ref.map(e => e.name));
  for (const e of mine) assert.ok(e.flags.includes('V'), `${e.name}: mirror flags lack V`);

  const list = M.buildEncoderListMirror(mine);

  // 2) HW membership + order follow HW_PREFERENCE_ALL semantics (NOT the
  //    frozen H.264-only HW_PREFERENCE): H.264 block first, then HEVC, AV1.
  const refHw = rankHardwareEncoders(ref, HW_PREFERENCE_ALL).map(e => e.name);
  const gotHw = list.filter(e => e.type === 'hw').map(e => e.id);
  assert.deepEqual(gotHw, refHw);
  assert.deepEqual(gotHw, [
    'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox',
    'hevc_nvenc', 'hevc_qsv', 'av1_nvenc', 'av1_qsv'
  ]);

  // 3) software entries: everything non-hardware keeps `ffmpeg -encoders`
  //    order (the pre-S15D contract), including the new software families;
  //    libx264rgb rides along as unfiltered video (app.js whitelists later).
  const refSw = ref.map(e => e.name).filter(n => !HW_PREFERENCE_ALL.includes(n));
  const gotSw = list.filter(e => e.type === 'sw').map(e => e.id);
  assert.deepEqual(gotSw, refSw);
  assert.ok(gotSw.includes('libx265') && gotSw.includes('libsvtav1'), 'software HEVC/AV1 ids must surface');

  // 4) list shape: unique ids, hw-first, every hw id carries its vendor tag.
  const ids = list.map(e => e.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids in mirror list');
  const firstSw = ids.indexOf(gotSw[0]);
  assert.equal(ids.slice(0, gotHw.length).filter(id => gotHw.includes(id)).length, gotHw.length, 'hw block must come first');
  assert.ok(firstSw === gotHw.length, 'software entries must follow the hardware block');
  for (const e of list) {
    assert.equal(e.name, e.id);
    assert.ok(Array.isArray(e.vendors));
    if (e.type === 'hw') assert.ok(e.vendors.length > 0, `${e.id} missing vendor tag`);
  }
  // spot-check the vendor tags of the extended hardware ids
  const vend = id => list.find(e => e.id === id).vendors;
  assert.deepEqual(vend('hevc_nvenc'), ['nvidia']);
  assert.deepEqual(vend('av1_nvenc'), ['nvidia']);
  assert.deepEqual(vend('hevc_qsv'), ['intel']);
  assert.deepEqual(vend('av1_qsv'), ['intel']);
});

test('main.js encoder mirror: tolerant of empty input like parseEncoders', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  const start = main.indexOf('// >>> encoder probe mirror (kept in sync: renderer/js/encoders.js) >>>');
  const end = main.indexOf('// <<< encoder probe mirror <<<');
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked encoder probe mirror');
  const M = new Function(
    `${main.slice(start, end)}\nreturn { parseEncodersMirror, buildEncoderListMirror };`
  )();
  for (const junk of ['', null, undefined, '\n\n   \n', 'Encoders:\n  ------\n']) {
    assert.deepEqual(M.parseEncodersMirror(junk), parseEncoders(junk), `parse drift for ${JSON.stringify(junk)}`);
  }
  assert.deepEqual(M.buildEncoderListMirror([]), []);
  assert.deepEqual(M.buildEncoderListMirror(null), []);
});

test('main.js media:encoders handler routes through the mirror', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  assert.ok(main.includes("handle('media:encoders'"), 'main.js must handle media:encoders');
  // the handler builds its response from the mirror functions (one place to
  // keep in sync) and never caches a failed probe
  assert.ok(main.includes('buildEncoderListMirror(parseEncodersMirror(stdout))'), 'handler must use the mirror');
  assert.ok(main.includes('// >>> encoder probe mirror (kept in sync: renderer/js/encoders.js) >>>'), 'kept-in-sync marker must survive');
  const handler = main.slice(main.indexOf("handle('media:encoders'"), main.indexOf('// ---------- proxy media'));
  assert.ok(!handler.includes('rank.has(e.name) ? '), 'ranking must live in the mirror block, not the handler');
});

// ---------------------------------------------------------------------------
// Sprint 26A (task-55): AMF HEVC/AV1 + libaom-av1 catalog expansion.
// Empirical basis (bundled FFmpeg 6.1.1-essentials on the dev machine):
//   - hevc_amf: compiled in; -h shows -quality <int> 0..10 (speed=10,
//     balanced=5, quality=0) but the AVOption layer accepts the NAME strings
//     exactly like h264_amf; a real `-quality balanced -rc cqp -qp_i/-qp_p 23`
//     encode exited 0. -qp_i/-qp_p are -1..51.
//   - av1_amf: compiled in; -h shows -quality <int> 0..100 INVERTED
//     (high_quality=0, quality=30, balanced=70, speed=100); named AND numeric
//     values parse (an out-of-range numeric is rejected with "out of range
//     [0 - 100]"). -qp_i/-qp_p are -1..255 (the AV1 QP scale). Runtime caveat:
//     pre-RDNA2 GPUs fail CreateComponent(AMFVideoEncoderHW_AV1) with error 30
//     (this dev machine) - a hardware-id runtime failure the established
//     runtime libx264 fallback covers.
//   - libaom-av1: CONTRARY to the task note it IS compiled into the bundled
//     essentials build here (the -encoders list carries it; probe encode with
//     -cpu-used 4 -row-mt 1 -crf 35 exited 0) - unlike libsvtav1. -h verified:
//     -cpu-used 0..8 (default 1, higher = faster), -row-mt boolean (default
//     auto), -crf -1..63 (default -1; empirical size probe: the default lands
//     between crf 30 and 35, so the SVT-style default +-5 anchors carry over).
//     The compiled-in fallback path stands exactly like libsvtav1's for builds
//     that lack it.
// ---------------------------------------------------------------------------

const { HW_HEVC_PREFERENCE: S26A_HEVC, HW_AV1_PREFERENCE: S26A_AV1 } = E;

test('S26-A: extended registry structures; frozen contracts unchanged', () => {
  // the frozen H.264 block + HW_PREFERENCE stay untouched; the AMF variants
  // join the END of their family blocks (after their H.264 AMF sibling).
  assert.deepEqual(HW_PREFERENCE, ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox']);
  assert.deepEqual(S26A_HEVC, ['hevc_nvenc', 'hevc_qsv', 'hevc_amf']);
  assert.deepEqual(S26A_AV1, ['av1_nvenc', 'av1_qsv', 'av1_amf']);
  assert.deepEqual(HW_PREFERENCE_ALL, [
    'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox',
    'hevc_nvenc', 'hevc_qsv', 'hevc_amf',
    'av1_nvenc', 'av1_qsv', 'av1_amf'
  ]);
  // ENCODER_FALLBACK is untouched by the expansion.
  assert.deepEqual(ENCODER_FALLBACK, { name: 'libx264', label: 'x264 (CPU)', isHardware: false });
  // every S26-A id builds argv (KNOWN_ENCODERS membership is observable
  // through encoderArgs - unknown names throw).
  for (const id of ['hevc_amf', 'av1_amf', 'libaom-av1']) {
    assert.doesNotThrow(() => encoderArgs(id, 'medium'), `${id} must be in the catalog`);
  }
  // bestEncoder labels cover the new hardware ids (explicit selections only -
  // bestEncoder never RETURNS them; the frozen ranking is H.264-only).
  assert.deepEqual(bestEncoder(entries('libx264', 'hevc_amf'), { preferHardware: false }), ENCODER_FALLBACK);
});

test('S26-A: encoderArgs exact argv per new vendor (quality buckets)', () => {
  // hevc_amf: the h264_amf shape unchanged (-h verified: the -quality names
  // parse on the 0..10 int option; qp anchors share AMF_QP, -1..51 range).
  assert.deepEqual(encoderArgs('hevc_amf', 'low'), ['-c:v', 'hevc_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '28', '-qp_p', '28']);
  assert.deepEqual(encoderArgs('hevc_amf', 'medium'), ['-c:v', 'hevc_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23']);
  assert.deepEqual(encoderArgs('hevc_amf', 'high'), ['-c:v', 'hevc_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '18']);
  // av1_amf: bucket mode reuses the AMF_QUALITY names (= 100/70/30 on the
  // native 0..100 inverted enum).
  assert.deepEqual(encoderArgs('av1_amf', 'low'), ['-c:v', 'av1_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '28', '-qp_p', '28']);
  assert.deepEqual(encoderArgs('av1_amf', 'medium'), ['-c:v', 'av1_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23']);
  assert.deepEqual(encoderArgs('av1_amf', 'high'), ['-c:v', 'av1_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '18']);
  // libaom-av1: cpu-used + row-mt + crf (SVT-AV1 curation pattern: higher
  // -cpu-used = faster; '1' = the FFmpeg/libaom default operating point).
  assert.deepEqual(encoderArgs('libaom-av1', 'low'), ['-c:v', 'libaom-av1', '-cpu-used', '6', '-row-mt', '1', '-crf', '40']);
  assert.deepEqual(encoderArgs('libaom-av1', 'medium'), ['-c:v', 'libaom-av1', '-cpu-used', '3', '-row-mt', '1', '-crf', '35']);
  assert.deepEqual(encoderArgs('libaom-av1', 'high'), ['-c:v', 'libaom-av1', '-cpu-used', '1', '-row-mt', '1', '-crf', '30']);
});

test('S26-A: quality monotonicity + numeric mode for the new families', () => {
  const num = (enc, q, flag) => Number(flagValue(encoderArgs(enc, q), flag));
  // quantizer flags run "higher number = lower quality" like the rest
  for (const [enc, flag] of [['hevc_amf', '-qp_i'], ['av1_amf', '-qp_i'], ['libaom-av1', '-crf']]) {
    const l = num(enc, 'low', flag), m = num(enc, 'medium', flag), h = num(enc, 'high', flag);
    assert.ok(l > m && m > h, `${enc} ${flag}: expected low > medium > high, got ${l}/${m}/${h}`);
  }
  // libaom -cpu-used runs the SVT-AV1 direction: higher = FASTER = the
  // low-quality bucket.
  const aomPreset = q => Number(flagValue(encoderArgs('libaom-av1', q), '-cpu-used'));
  assert.ok(aomPreset('low') > aomPreset('medium') && aomPreset('medium') > aomPreset('high'),
    'libaom cpu-used: low > medium > high (higher = faster)');
  // AMF named quality moves speed -> quality with the buckets
  assert.deepEqual(['low', 'medium', 'high'].map(q => flagValue(encoderArgs('hevc_amf', q), '-quality')), ['speed', 'balanced', 'quality']);
  assert.deepEqual(['low', 'medium', 'high'].map(q => flagValue(encoderArgs('av1_amf', q), '-quality')), ['speed', 'balanced', 'quality']);
  // hevc_amf numeric: the shared named ladder (h264_amf precedent)
  assert.equal(flagValue(encoderArgs('hevc_amf', 0), '-quality'), 'speed');
  assert.equal(flagValue(encoderArgs('hevc_amf', 100), '-quality'), 'quality');
  assert.equal(flagValue(encoderArgs('hevc_amf', 0), '-qp_i'), '28');
  assert.equal(flagValue(encoderArgs('hevc_amf', 100), '-qp_i'), '18');
  // av1_amf numeric: the native 0..100 scale INVERTED, continuous with the
  // named anchors (q=0 -> 100 'speed', q=100 -> 30 'quality')
  assert.equal(flagValue(encoderArgs('av1_amf', 0), '-quality'), '100');
  assert.equal(flagValue(encoderArgs('av1_amf', 100), '-quality'), '30');
  assert.equal(flagValue(encoderArgs('av1_amf', 50), '-quality'), '65');
  assert.ok(num('av1_amf', 0, '-quality') > num('av1_amf', 100, '-quality'),
    'higher numeric quality -> lower (better) AMF quality value');
  assert.equal(flagValue(encoderArgs('av1_amf', 150), '-quality'), '30'); // clamp
  assert.equal(flagValue(encoderArgs('av1_amf', -20), '-quality'), '100');
  // libaom-av1 numeric: ladder '8' (fastest, q=0) .. '0' (slowest, q=100),
  // crf anchors 40 .. 30
  assert.equal(flagValue(encoderArgs('libaom-av1', 0), '-cpu-used'), '8');
  assert.equal(flagValue(encoderArgs('libaom-av1', 100), '-cpu-used'), '0');
  assert.equal(flagValue(encoderArgs('libaom-av1', 0), '-crf'), '40');
  assert.equal(flagValue(encoderArgs('libaom-av1', 100), '-crf'), '30');
  assert.ok(Number(flagValue(encoderArgs('libaom-av1', 90), '-cpu-used')) < Number(flagValue(encoderArgs('libaom-av1', 10), '-cpu-used')),
    'higher numeric quality -> slower (lower) libaom cpu-used');
  // -row-mt is a fixed literal on every quality
  assert.deepEqual(['low', 'medium', 'high', 0, 100].map(q => flagValue(encoderArgs('libaom-av1', q), '-row-mt')), ['1', '1', '1', '1', '1']);
});

test('S26-A: ranking with the new HW ids; libaom-av1 stays software', () => {
  // extended view: H.264 block first (frozen order), then HEVC, then AV1;
  // hevc_amf ranks AFTER its H.264 AMF sibling and after hevc_nvenc/hevc_qsv.
  const list = entries('av1_amf', 'hevc_amf', 'h264_amf', 'h264_nvenc', 'hevc_nvenc');
  const ranked = rankHardwareEncoders(list, HW_PREFERENCE_ALL);
  assert.deepEqual(ranked.map(e => e.name), ['h264_nvenc', 'h264_amf', 'hevc_nvenc', 'hevc_amf', 'av1_amf']);
  // libaom-av1 is software: never ranked as hardware
  assert.ok(!rankHardwareEncoders(entries('libaom-av1', 'libx265', 'libsvtav1'), HW_PREFERENCE_ALL).length);
  // DEFAULT ranking still ignores every extended family (frozen H.264-only)
  assert.deepEqual(rankHardwareEncoders(entries('hevc_amf', 'av1_amf', 'h264_qsv')).map(e => e.name), ['h264_qsv']);
  // bestEncoder still returns only frozen-contract names even when the list
  // carries the new hardware: auto-selection must not change codec families.
  assert.deepEqual(bestEncoder(entries('libx264', 'hevc_amf', 'av1_amf')), ENCODER_FALLBACK);
  assert.deepEqual(bestEncoder(entries('h264_nvenc', 'hevc_amf')), { name: 'h264_nvenc', label: 'NVIDIA NVENC (GPU)', isHardware: true });
  // ranking never mutates its input
  const snap = JSON.stringify(list);
  rankHardwareEncoders(list, HW_PREFERENCE_ALL);
  assert.equal(JSON.stringify(list), snap);
});

test('S26-A: injection safety + strict ids for the new families', () => {
  const safe = /^[\w.:+-]+$/;
  for (const enc of ['hevc_amf', 'av1_amf', 'libaom-av1']) {
    for (const q of ['low', 'medium', 'high', 0, 37, 100]) {
      for (const frag of encoderArgs(enc, q)) {
        assert.match(frag, safe, `${enc} @ ${JSON.stringify(q)}: unsafe fragment ${JSON.stringify(frag)}`);
      }
    }
  }
  // encoders.js takes EXACT catalog ids only - the CLI alias layer (amf-hevc,
  // aom, ...) is not part of the argv engine.
  for (const bad of ['amf', 'amf-hevc', 'hevc-amf', 'av1-amf', 'aom', 'aom-av1', 'libaom', 'hevc_amf ', 'av1_amf; rm -rf /']) {
    assert.throws(() => encoderArgs(bad, 'high'), /unsupported encoder/, `${JSON.stringify(bad)} must be rejected`);
  }
  // invalid quality values throw for the new families too (never interpolated)
  for (const enc of ['hevc_amf', 'av1_amf', 'libaom-av1']) {
    assert.throws(() => encoderArgs(enc, 'banana'), /quality must be/);
    assert.throws(() => encoderArgs(enc, NaN), /finite number/);
    assert.throws(() => encoderArgs(enc, {}), /quality must be/);
  }
});

test('S26-A: new ids flow through exporter.js argv + preset override', {
  skip: X ? false : 'exporter.js not importable headlessly'
}, () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 5)])], [media('m1', 'c.mp4', 'video', 10)]);
  const segOf = (settingsExtra, q) => {
    const r = X.buildExportArgs(p, settings({ quality: q, format: 'mp4', ...settingsExtra }), 'out.mp4', { warnings: [] });
    // 10-token window covers the longest new-family segment (AMF shape)
    return r.args.slice(r.args.indexOf('-c:v'), r.args.indexOf('-c:v') + 10);
  };
  // medium-bucket segments match encoderArgs() exactly (container flags follow;
  // slice lengths = the full segment: AMF shape 10 tokens, libaom 8)
  assert.deepEqual(segOf({ encoder: 'hevc_amf' }, 'medium').slice(0, 10), encoderArgs('hevc_amf', 'medium'));
  assert.deepEqual(segOf({ encoder: 'av1_amf' }, 'medium').slice(0, 10), encoderArgs('av1_amf', 'medium'));
  assert.deepEqual(segOf({ encoder: 'libaom-av1' }, 'medium').slice(0, 8), encoderArgs('libaom-av1', 'medium'));
  // validated preset overrides replace the speed token (exporter ladder mirror:
  // AMF rides -quality, libaom-av1 rides -cpu-used)
  assert.equal(flagValue(segOf({ encoder: 'hevc_amf', encoderPreset: 'quality' }, 'medium'), '-quality'), 'quality');
  assert.equal(flagValue(segOf({ encoder: 'av1_amf', encoderPreset: 'speed' }, 'medium'), '-quality'), 'speed');
  assert.equal(flagValue(segOf({ encoder: 'libaom-av1', encoderPreset: '6' }, 'medium'), '-cpu-used'), '6');
  // a preset outside the family ladder warns and keeps the builder value
  const warnings = [];
  const r = X.buildExportArgs(p, settings({ quality: 'medium', format: 'mp4', encoder: 'libaom-av1', encoderPreset: 'p5' }), 'out.mp4', { warnings });
  assert.ok(warnings.some(w => /not declared for libaom-av1/.test(w)), JSON.stringify(warnings));
  assert.equal(flagValue(r.args.slice(r.args.indexOf('-c:v')), '-cpu-used'), '3');
  const warnings2 = [];
  X.buildExportArgs(p, settings({ quality: 'medium', format: 'mp4', encoder: 'hevc_amf', encoderPreset: 'p5' }), 'out.mp4', { warnings: warnings2 });
  assert.ok(warnings2.some(w => /not declared for hevc_amf/.test(w)), JSON.stringify(warnings2));
});

test('S26-A: main.js mirror carries hevc_amf/av1_amf (order + vendor tags)', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  const start = main.indexOf('// >>> encoder probe mirror (kept in sync: renderer/js/encoders.js) >>>');
  const end = main.indexOf('// <<< encoder probe mirror <<<');
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked encoder probe mirror');
  const snippet = main.slice(start, end);
  assert.ok(!/require\(|electron|runProcess|__dirname|process\./.test(snippet), 'mirror block must stay pure');
  const M = new Function(`${snippet}\nreturn { parseEncodersMirror, buildEncoderListMirror, ENCODER_HW_PREFERENCE_ALL_MIRROR, ENCODER_HW_HEVC_PREFERENCE_MIRROR, ENCODER_HW_AV1_PREFERENCE_MIRROR };`)();
  // the mirror preference lists equal the encoders.js ones (incl. S26-A ids)
  assert.deepEqual(M.ENCODER_HW_HEVC_PREFERENCE_MIRROR, HW_HEVC_PREFERENCE);
  assert.deepEqual(M.ENCODER_HW_AV1_PREFERENCE_MIRROR, HW_AV1_PREFERENCE);
  assert.deepEqual(M.ENCODER_HW_PREFERENCE_ALL_MIRROR, HW_PREFERENCE_ALL);
  // dialog list on an S26-A-shaped fixture: hw order follows HW_PREFERENCE_ALL
  // (hevc_amf after hevc_nvenc/hevc_qsv, av1_amf last), vendor tags amf -> amd,
  // libaom-av1 rides as untagged software.
  const fixture = [
    '  V....D libx264              libx264 H.264 / AVC (codec h264)',
    '  V....D h264_amf             AMD AMF H.264 Encoder (codec h264)',
    '  V....D hevc_nvenc           NVIDIA NVENC hevc encoder (codec hevc)',
    '  V....D hevc_qsv             HEVC (Intel Quick Sync Video acceleration) (codec hevc)',
    '  V....D hevc_amf             AMD AMF HEVC encoder (codec hevc)',
    '  V....D av1_amf              AMD AMF AV1 encoder (codec av1)',
    '  V....D libaom-av1           libaom AV1 (codec av1)',
    '  A..... aac                  AAC (Advanced Audio Coding)'
  ].join('\n');
  const list = M.buildEncoderListMirror(M.parseEncodersMirror(fixture));
  const gotHw = list.filter(e => e.type === 'hw').map(e => e.id);
  assert.deepEqual(gotHw, ['h264_amf', 'hevc_nvenc', 'hevc_qsv', 'hevc_amf', 'av1_amf']);
  const gotSw = list.filter(e => e.type === 'sw').map(e => e.id);
  assert.deepEqual(gotSw, ['libx264', 'libaom-av1']);
  const vend = id => list.find(e => e.id === id).vendors;
  assert.deepEqual(vend('hevc_amf'), ['amd']);
  assert.deepEqual(vend('av1_amf'), ['amd']);
  assert.deepEqual(vend('libaom-av1'), []);
});

test('S26-A: real probe parses the new ids gracefully (presence-dependent)', async () => {
  const list = await probeEncoders({ ffmpegPath: FFMPEG });
  const names = list.map(e => e.name);
  // machine reality on the dev machine (bundled 6.1.1-essentials): hevc_amf,
  // av1_amf AND libaom-av1 are all compiled in; other builds may differ, so
  // presence is logged, not asserted.
  console.log(`[encoders.test] S26-A ids compiled in: ${['hevc_amf', 'av1_amf', 'libaom-av1'].filter(n => names.includes(n)).join(', ') || '(none)'}`);
  // whatever the build has, the extended ranking stays consistent with
  // HW_PREFERENCE_ALL order and only ever returns hardware names.
  const ranked = rankHardwareEncoders(list, HW_PREFERENCE_ALL);
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(HW_PREFERENCE_ALL.indexOf(ranked[i - 1].name) < HW_PREFERENCE_ALL.indexOf(ranked[i].name),
      'extended ranking must follow HW_PREFERENCE_ALL order');
  }
  // the frozen default ranking/bestEncoder contract holds on the real list too
  const best = bestEncoder(list);
  assert.ok(best.isHardware ? HW_PREFERENCE.includes(best.name) : best.name === 'libx264');
});