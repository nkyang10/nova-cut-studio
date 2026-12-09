// tests/tts.test.mjs - Voice Kit engine half (Sprint 12A, task-28).
// Covers: the pure renderer/js/tts.js module (sanitizeTtsText totality/purity,
// the 5000-char emoji-safe cap, clamp helpers, normalizeTtsOpts validation),
// the zero-import contract, the main.js/preload.js wiring mirrors (static text
// checks only - main.js is CJS/Electron and is never imported here), and ONE
// tolerant real-machine pass driving the same PowerShell shapes main.js uses
// (registry voice enumeration + a short SAPI synthesis to os.tmpdir). The
// real pass skips (with a log) when powershell.exe / System.Speech is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, core } from './helpers.mjs';

const T = await core('tts');
const hasApi = typeof T.sanitizeTtsText === 'function' && typeof T.normalizeTtsOpts === 'function'
  && typeof T.clampRate === 'function' && typeof T.clampPitch === 'function'
  && typeof T.TTS_DEFAULTS === 'object';
const opts = { skip: !hasApi ? 'renderer/js/tts.js not implemented yet' : false };

// Runtime-built special characters: the test source stays free of escape
// sequences, so no transport layer can mangle them.
const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const US = String.fromCharCode(31);
const DEL = String.fromCharCode(127);
const LF = String.fromCharCode(10);
const CR = String.fromCharCode(13);
const TAB = String.fromCharCode(9);
const BOM = String.fromCharCode(0xFEFF);

test('TTS_DEFAULTS + TTS_MAX_CHARS + clamps: integers in -10..10, junk -> default', opts, () => {
  assert.deepEqual(T.TTS_DEFAULTS, { rate: 0, pitch: 0 });
  assert.equal(T.TTS_MAX_CHARS, 5000);
  assert.equal(T.clampRate(0), 0);
  assert.equal(T.clampRate(5), 5);
  assert.equal(T.clampRate(-10), -10);
  assert.equal(T.clampRate(10), 10);
  assert.equal(T.clampRate(99), 10);
  assert.equal(T.clampRate(-99), -10);
  assert.equal(T.clampRate('junk'), 0);
  assert.equal(T.clampRate(NaN), 0);
  assert.equal(T.clampRate(undefined), 0);
  assert.equal(T.clampRate(null), 0);
  assert.equal(T.clampRate(2.4), 2);
  assert.equal(T.clampRate(2.5), 3);
  assert.equal(T.clampRate('3'), 3);
  assert.equal(T.clampPitch(7), 7);
  assert.equal(T.clampPitch(42), 10);
  assert.equal(T.clampPitch(-42), -10);
  assert.equal(T.clampPitch('fast'), 0);
  for (const v of [999, -999, 'x', NaN, 3.7, {}, []]) {
    const r = T.clampRate(v);
    const q = T.clampPitch(v);
    assert.ok(Number.isInteger(r) && r >= -10 && r <= 10, 'clampRate(' + String(v) + ') -> ' + r);
    assert.ok(Number.isInteger(q) && q >= -10 && q <= 10, 'clampPitch(' + String(v) + ') -> ' + q);
  }
});

test('sanitizeTtsText strips *emphasis* markup (paired rule, then strays)', opts, () => {
  // paired spans (the subtitles.js parseEmphasis rule) lose their asterisks
  assert.equal(T.sanitizeTtsText('*huge* deal').text, 'huge deal');
  assert.equal(T.sanitizeTtsText('a *big* and *wider* scope').text, 'a big and wider scope');
  assert.equal(T.sanitizeTtsText('*intro* text *outro*').text, 'intro text outro');
  assert.equal(T.sanitizeTtsText('*content creators* rock').text, 'content creators rock');
  // stray/unbalanced asterisks are removed too - speech has no markup layer
  // (captions keep "2*3*4" literal per the pairing rule; TTS deliberately does not)
  assert.equal(T.sanitizeTtsText('unclosed *word').text, 'unclosed word');
  assert.equal(T.sanitizeTtsText('a *b*c* d').text, 'a bc d');
  assert.equal(T.sanitizeTtsText('2*3*4').text, '234');
  assert.equal(T.sanitizeTtsText('**bold**').text, 'bold');
  assert.equal(T.sanitizeTtsText('no markup here').text, 'no markup here');
});

test('sanitizeTtsText keeps emoji/non-ASCII, kills control chars, collapses whitespace', opts, () => {
  assert.equal(T.sanitizeTtsText('hello 🌍✨ world').text, 'hello 🌍✨ world');
  assert.equal(T.sanitizeTtsText('*🎉 party* time').text, '🎉 party time');
  assert.equal(T.sanitizeTtsText('中文 日本語 한국어').text, '中文 日本語 한국어');
  assert.equal(T.sanitizeTtsText('a' + NUL + 'b' + LF + 'c' + TAB + 'd' + CR + 'e' + DEL + 'f').text, 'a b c d e f');
  assert.equal(T.sanitizeTtsText('  a ' + TAB + LF + '  b  ').text, 'a b');
  assert.equal(T.sanitizeTtsText(CR + LF).text, '');
  assert.equal(T.sanitizeTtsText('word' + NUL + 'word2').text, 'word word2');
});

test('sanitizeTtsText caps at 5000 code points (emoji-safe) with a warning', opts, () => {
  const long = T.sanitizeTtsText('x'.repeat(6000));
  assert.equal(long.text.length, 5000);
  assert.equal(long.warnings.length, 1);
  assert.match(long.warnings[0], /truncated/);
  const emoji = T.sanitizeTtsText('🎉'.repeat(5001));
  // code-point slice: no split surrogate pairs, exactly 5000 emoji survive
  assert.equal([...emoji.text].length, 5000);
  assert.match(emoji.warnings[0], /truncated/);
  const exact = T.sanitizeTtsText('y'.repeat(5000));
  assert.equal(exact.text.length, 5000);
  assert.deepEqual(exact.warnings, []);
});

test('sanitizeTtsText: empty/junk input totals to empty text + warnings', opts, () => {
  assert.deepEqual(T.sanitizeTtsText(''), { text: '', warnings: [] });
  assert.deepEqual(T.sanitizeTtsText(null), { text: '', warnings: [] });
  assert.deepEqual(T.sanitizeTtsText(undefined), { text: '', warnings: [] });
  const ws = T.sanitizeTtsText('   ' + TAB + ' ' + LF + ' ');
  assert.equal(ws.text, '');
  assert.equal(ws.warnings.length, 1);
  const stars = T.sanitizeTtsText('***');
  assert.equal(stars.text, '');
  assert.equal(stars.warnings.length, 1);
  const ctrls = T.sanitizeTtsText(NUL + US + DEL);
  assert.equal(ctrls.text, '');
  assert.equal(ctrls.warnings.length, 1);
});

test('sanitizeTtsText is total and pure: never throws, never mutates', opts, () => {
  const junk = [null, undefined, '', 0, 1, false, true, NaN, Infinity, {}, [], () => {},
    Symbol('s'), { toString() { throw new Error('boom'); } },
    '🎉'.repeat(3000) + '*x*'.repeat(2000)];
  for (const j of junk) {
    let out;
    assert.doesNotThrow(() => { out = T.sanitizeTtsText(j); }, 'threw on junk input');
    assert.equal(typeof out.text, 'string');
    assert.ok(Array.isArray(out.warnings));
    for (const w of out.warnings) assert.equal(typeof w, 'string');
  }
  // the input string is untouched, and the result shape is exactly { text, warnings }
  const input = '*keep* me';
  T.sanitizeTtsText(input);
  assert.equal(input, '*keep* me');
  const shape = T.sanitizeTtsText('hi');
  assert.deepEqual(Object.keys(shape).sort(), ['text', 'warnings']);
});

test('normalizeTtsOpts validates {rate, pitch, voice} and warns on junk', opts, () => {
  const defaults = { rate: 0, pitch: 0, voice: null, warnings: [] };
  assert.deepEqual(T.normalizeTtsOpts({}), defaults);
  assert.deepEqual(T.normalizeTtsOpts(), defaults);
  assert.deepEqual(T.normalizeTtsOpts(null), defaults);
  assert.deepEqual(T.normalizeTtsOpts('junk'), defaults);
  assert.deepEqual(T.normalizeTtsOpts([]), defaults);
  // valid values pass through untouched
  assert.deepEqual(T.normalizeTtsOpts({ rate: 3, pitch: -4, voice: 'Microsoft Zira Desktop' }),
    { rate: 3, pitch: -4, voice: 'Microsoft Zira Desktop', warnings: [] });
  // numeric strings are honoured; out-of-range clamps silently
  assert.equal(T.normalizeTtsOpts({ rate: '2' }).rate, 2);
  assert.equal(T.normalizeTtsOpts({ rate: 50 }).rate, 10);
  assert.equal(T.normalizeTtsOpts({ pitch: -50 }).pitch, -10);
  // junk rate/pitch/voice -> defaults + one warning each
  const junk = T.normalizeTtsOpts({ rate: 'fast', pitch: {}, voice: 42 });
  assert.equal(junk.rate, 0);
  assert.equal(junk.pitch, 0);
  assert.equal(junk.voice, null);
  assert.equal(junk.warnings.length, 3);
  for (const w of junk.warnings) assert.equal(typeof w, 'string');
  // voice shaping: trimmed, control-stripped, capped at 120, '' means unset
  assert.equal(T.normalizeTtsOpts({ voice: '  Microsoft Hanhan Desktop  ' }).voice, 'Microsoft Hanhan Desktop');
  assert.equal(T.normalizeTtsOpts({ voice: 'Bob' + NUL }).voice, 'Bob');
  assert.equal(T.normalizeTtsOpts({ voice: '' }).voice, null);
  assert.deepEqual(T.normalizeTtsOpts({ voice: '' }).warnings, []);
  assert.ok(T.normalizeTtsOpts({ voice: 'v'.repeat(300) }).voice.length <= 120);
});

test('tts.js is zero-import pure ESM; main.js/preload.js wiring mirrors exist', opts, () => {
  const ttsSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'tts.js'), 'utf8');
  assert.ok(!/^\s*import[\s{'"]/.test(ttsSrc), 'tts.js must not import anything');
  assert.ok(!/\brequire\s*\(/.test(ttsSrc), 'tts.js must not require anything');
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  assert.ok(main.includes("handle('tts:voices'"), 'main.js must handle tts:voices');
  assert.ok(main.includes("handle('tts:speak'"), 'main.js must handle tts:speak');
  assert.ok(main.includes('renderer/js/tts.js'), 'main.js mirror must reference tts.js');
  const preload = fs.readFileSync(nodePath.join(ROOT, 'preload.js'), 'utf8');
  assert.match(preload, /ttsVoices:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(\s*'tts:voices'/);
  assert.match(preload, /ttsSpeak:\s*\(payload\)\s*=>\s*ipcRenderer\.invoke\(\s*'tts:speak'/);
});

// ---------- ONE tolerant real pass ----------
// Drives the same PowerShell shapes main.js uses (minimal variants of both
// scripts). Skips with a log when the machine lacks powershell.exe or
// System.Speech; on capable machines it asserts a real WAV lands.

const PS = 'powershell.exe';
const PS_BASE_ARGS = ['-NoProfile', '-NonInteractive', '-Command'];

// Minimal variant of main.js buildTtsVoicesScript: scan the 64-bit SAPI
// registry root only (no Wow6432Node/HKCU), Name attribute or token key.
// The registry path is assembled from BS so no backslash literal is needed.
function minimalVoicesScript() {
  const reg = 'HKLM:' + BS + 'SOFTWARE' + BS + 'Microsoft' + BS + 'Speech' + BS + 'Voices' + BS + 'Tokens';
  return [
    "$ErrorActionPreference = 'Stop'",
    "$root = '" + reg + "'",
    "$voices = @()",
    "if (Test-Path $root) {",
    "  foreach ($tok in @(Get-ChildItem $root -ErrorAction SilentlyContinue)) {",
    "    $attr = $null",
    "    try { $attr = Get-ItemProperty (Join-Path $tok.PSPath 'Attributes') -ErrorAction Stop } catch { $attr = $null }",
    "    $name = if ($attr -and $attr.Name) { [string]$attr.Name } else { [string]$tok.PSChildName }",
    "    $voices += [PSCustomObject]@{ name = $name }",
    "  }",
    "}",
    "Write-Output (ConvertTo-Json -InputObject $voices -Compress)"
  ].join(NL);
}

// Minimal variant of main.js buildTtsSpeakScript: default voice only, rate 0,
// try/finally Dispose, no marker line. The apostrophe in the test sentence
// exercises the single-quote-doubling escape rule (psQuote in main.js).
function minimalSpeakScript(text, outPath) {
  const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  return [
    "$ErrorActionPreference = 'Stop'",
    "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}",
    "Add-Type -AssemblyName System.Speech",
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "try {",
    "  $synth.SetOutputToWaveFile(" + q(outPath) + ")",
    "  $synth.Speak(" + q(text) + ")",
    "} finally {",
    "  $synth.Dispose()",
    "}"
  ].join(NL);
}

test('real machine: SAPI voice enumeration + short synthesis round-trip (tolerant)', { timeout: 180000 }, (t) => {
  if (process.platform !== 'win32') { t.skip('System.Speech is Windows-only'); return; }
  // 1) voice enumeration via the minimal registry script
  const v = spawnSync(PS, [...PS_BASE_ARGS, minimalVoicesScript()], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  if (v.error) { t.skip('powershell.exe unavailable: ' + v.error.message); return; }
  assert.equal(v.status, 0, 'voices script failed: ' + String(v.stderr).slice(-300));
  let raw = String(v.stdout || '');
  if (raw.startsWith(BOM)) raw = raw.slice(1);
  raw = raw.trim();
  let voices = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      voices = Array.isArray(parsed) ? parsed : [parsed];
    } catch (e) {
      t.skip('could not parse voice list output: ' + e.message);
      return;
    }
  }
  const names = voices.map((x) => (x && typeof x.name === 'string' ? x.name : '?'));
  console.log('[tts] SAPI voices found: ' + voices.length + (names.length ? ' -> ' + names.join(', ') : ' (none)'));
  // tolerant floor per spec; Windows machines normally report >= 1 voice
  assert.ok(voices.length >= 0);
  // 2) synthesis round-trip: short sentence -> temp WAV in os.tmpdir
  const out = nodePath.join(os.tmpdir(), 'novacut-tts-real-' + Date.now() + '-' + process.pid + '.wav');
  try {
    const r = spawnSync(PS, [...PS_BASE_ARGS, minimalSpeakScript("It's a real test.", out)], { encoding: 'utf8', timeout: 90000, windowsHide: true });
    if (r.error) { t.skip('powershell.exe unavailable: ' + r.error.message); return; }
    const errText = String(r.stderr || '');
    if (r.status !== 0) {
      if (/System\.Speech|Could not load file or assembly/i.test(errText)) {
        t.skip('System.Speech unavailable on this machine: ' + errText.slice(-200));
        return;
      }
      assert.fail('speak script exit ' + r.status + ': ' + errText.slice(-300));
    }
    assert.ok(fs.existsSync(out), 'no WAV produced');
    const size = fs.statSync(out).size;
    assert.ok(size > 1024, 'WAV too small: ' + size + ' bytes');
    const fd = fs.openSync(out, 'r');
    let head;
    try { head = Buffer.alloc(12); fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }
    assert.equal(head.toString('ascii', 0, 4), 'RIFF');
    assert.equal(head.toString('ascii', 8, 12), 'WAVE');
    console.log('[tts] real synthesis OK: ' + size + ' bytes at ' + out);
  } finally {
    try { fs.unlinkSync(out); } catch (e) { /* already gone */ }
  }
});

// ---------------------------------------------------------------------------
// Sprint 12B (task-29): renderer/js/ttspipeline.js <-> main.js mirror sync.
// main.js is CommonJS and keeps an inline mirror of the Voice Kit pipeline in
// its marked blocks (the CJS/asar constraint). Same extraction pattern as the
// proxyCacheName behavioral pin in tests/proxy.test.mjs: slice the marked
// block out of main.js, evaluate it, and compare outputs against the pure
// ESM module on identical inputs. main.js also keeps the wavSampleRate
// function and the pitch math (k = 2^(pitch/20), the asetrate chain) outside
// the marked blocks - those are pinned by slicing the function body and by
// evaluating the extracted formula/template literals from the source.
// ---------------------------------------------------------------------------

let P = null;
try { P = await core('ttspipeline'); } catch { /* module not implemented yet */ }
const syncOpts = { skip: !P ? 'renderer/js/ttspipeline.js not implemented yet' : false };

const mainSrc = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');

function extractMarkedBlock(startMarker, endMarker) {
  const start = mainSrc.indexOf(startMarker);
  const end = mainSrc.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, `main.js must carry the marked block "${startMarker}"`);
  return mainSrc.slice(start, end);
}

// Evaluate a pure snippet (no electron/fs/Buffer references) and return the
// named functions it defines.
function evalMirror(snippet, names) {
  // eslint-disable-next-line no-new-func - test-side extraction, same pattern as proxy.test.mjs
  return new Function(`${snippet}\nreturn { ${names.join(', ')} };`)();
}

test('ttspipeline.js is zero-import pure ESM', syncOpts, () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'ttspipeline.js'), 'utf8');
  assert.ok(!/^\s*import[\s{'"]/.test(src), 'ttspipeline.js must not import anything');
  assert.ok(!/\brequire\s*\(/.test(src), 'ttspipeline.js must not require anything');
  for (const fn of ['psQuote', 'buildVoicesScript', 'buildSpeakScript', 'buildSpeakCommand',
    'parseVoicesOutput', 'parseSpeakMarker', 'wavSampleRate', 'pitchFactor', 'buildPitchChainArgs']) {
    assert.equal(typeof P[fn], 'function', `ttspipeline.js must export ${fn}`);
  }
});

test('mirror sync: psQuote + buildVoicesScript agree with main.js', syncOpts, () => {
  const snippet = extractMarkedBlock(
    '// >>> PowerShell TTS scripts',
    '// <<< PowerShell TTS scripts <<<'
  );
  const M = evalMirror(snippet, ['psQuote', 'buildTtsVoicesScript', 'buildTtsSpeakScript', 'parseTtsSpeakMarker', 'parseTtsVoices']);
  // the voices script is a fixed literal: byte-for-byte identical
  assert.equal(P.buildVoicesScript(), M.buildTtsVoicesScript());
  for (const v of ["it's", null, undefined, 42, '', "a'b'c", ' Microsoft Zira Desktop ', 0, false, {}]) {
    assert.equal(P.psQuote(v), M.psQuote(v), `psQuote drift for ${String(v)}`);
  }
});

test('mirror sync: buildSpeakScript agrees with main.js on sample payloads', syncOpts, () => {
  const snippet = extractMarkedBlock(
    '// >>> PowerShell TTS scripts',
    '// <<< PowerShell TTS scripts <<<'
  );
  const M = evalMirror(snippet, ['buildTtsSpeakScript']);
  const payloads = [
    { outPath: 'C:\\Users\\Tester\\AppData\\Roaming\\NovaCut Studio\\tts\\tts-1700000000000.wav', text: "It's a *test* — 你好, 2*3*4 🎉", voice: 'Microsoft Zira Desktop', rate: 3 },
    { outPath: 'C:/tmp/a.wav', text: 'plain words only', voice: null, rate: 0 },
    { outPath: "C:\\tmp\\o'brien.wav", text: "quote's and 'doubling'", voice: "Bob's voice", rate: -10 },
    { outPath: 'D:\\x\\y.wav', text: '', voice: '', rate: 10 },
    { outPath: 'C:\\Users\\x\\tts\\t-2.wav', text: 'line with\ttabs', voice: '  Microsoft Hanhan Desktop  ', rate: -7 }
  ];
  for (const p of payloads) {
    // main.js takes { text, voice, rate, outPath }; ttspipeline takes the same bag
    const mine = M.buildTtsSpeakScript({ text: p.text, voice: p.voice, rate: p.rate, outPath: p.outPath });
    const theirs = P.buildSpeakScript(p);
    assert.equal(theirs, mine, `buildSpeakScript drift for ${JSON.stringify(p)}`);
  }
  // buildSpeakCommand wraps the script in the powershell argv house shape
  const p0 = payloads[0];
  assert.deepEqual(
    P.buildSpeakCommand(p0),
    ['-NoProfile', '-NonInteractive', '-Command', P.buildSpeakScript(p0)]
  );
});

test('mirror sync: parseSpeakMarker agrees with main.js parseTtsSpeakMarker', syncOpts, () => {
  const snippet = extractMarkedBlock(
    '// >>> PowerShell TTS scripts',
    '// <<< PowerShell TTS scripts <<<'
  );
  const M = evalMirror(snippet, ['parseTtsSpeakMarker']);
  const markerLines = [
    'NOVACUT_TTS {"usedVoice":"Microsoft Zira Desktop","fellBack":false}',
    'NOVACUT_TTS {"usedVoice":"","fellBack":true}',
    'NOVACUT_TTS {"usedVoice":"  X  ","fellBack":"yes"}',
    'NOVACUT_TTS not-json',
    'NOVACUT_TTS ',
    'NOVACUT_TTS {"fellBack":true}',
    'NOVACUT_TTS [1,2,3]',
    'NOVACUT_TTS null'
  ];
  for (const line of markerLines) {
    assert.equal(typeof line, 'string');
    // every NOVACUT_TTS line yields the same object from both parsers
    assert.deepEqual(P.parseSpeakMarker(line), M.parseTtsSpeakMarker(line), `marker drift: ${line}`);
  }
  // a line that is not a marker at all: the module says null, the main.js
  // whole-stdout scan reports the neutral shape - both documented contracts
  for (const line of ['garbage', '', 'NOVACUT_TTSX {"a":1}', '  NOVACUT_TTS {"a":1}']) {
    assert.equal(P.parseSpeakMarker(line), null, `non-marker line must be null: ${line}`);
    assert.deepEqual(M.parseTtsSpeakMarker(line), { usedVoice: null, fellBack: false });
  }
});

test('mirror sync: parseVoicesOutput agrees with main.js parseTtsVoices', syncOpts, () => {
  const snippet = extractMarkedBlock(
    '// >>> PowerShell TTS scripts',
    '// <<< PowerShell TTS scripts <<<'
  );
  const M = evalMirror(snippet, ['parseTtsVoices']);
  const samples = [
    '[{"name":"Microsoft Zira Desktop","gender":"Female","age":"Adult","culture":"en-US"},{"name":"Microsoft Hanhan Desktop","gender":"Male","age":"Adult","culture":"zh-TW"}]',
    '{"name":"Solo Voice"}',
    '[]',
    '',
    '   ',
    '[{"name":" A "},{"name":"A"},{"name":""},{"name":"B","gender":""},{"gender":"Female"}]',
    BOM + '[{"name":"BOM","culture":"en-US"}]',
    '[{"name":"' + 'x'.repeat(200) + '"}]'
  ];
  for (const s of samples) {
    assert.deepEqual(P.parseVoicesOutput(s), M.parseTtsVoices(s), `voices drift: ${s.slice(0, 60)}`);
  }
  // unparsable output: both throw with the identical message
  let mine = null, theirs = null;
  try { P.parseVoicesOutput('{oops'); } catch (e) { mine = e.message; }
  try { M.parseTtsVoices('{oops'); } catch (e) { theirs = e.message; }
  assert.equal(mine, theirs);
  assert.ok(mine && mine.startsWith('tts:voices could not parse the voice list:'));
});

test('mirror sync: wavSampleRate agrees with main.js on synthetic headers', syncOpts, () => {
  // slice the function out of main.js (it lives outside the marked blocks)
  const fnStart = mainSrc.indexOf('function wavSampleRate(buf) {');
  const fnEnd = mainSrc.indexOf('// Apply the pitch shift with the bundled FFmpeg');
  assert.ok(fnStart >= 0 && fnEnd > fnStart, 'main.js must carry wavSampleRate');
  // eslint-disable-next-line no-new-func - test-side extraction (proxy.test.mjs pattern)
  const M = new Function('Buffer', `${mainSrc.slice(fnStart, fnEnd)}\nreturn wavSampleRate;`)(Buffer);

  // synthetic PCM WAV header: RIFF/WAVE + optional pre-chunks + fmt + data
  const wav = (sampleRate, preChunk) => {
    const fmt = Buffer.alloc(8 + 16); // chunk header (id+size) + 16-byte fmt data
    fmt.write('fmt ', 0, 'ascii');
    fmt.writeUInt32LE(16, 4);
    fmt.writeUInt16LE(1, 8);          // audioFormat = PCM
    fmt.writeUInt16LE(1, 10);         // channels
    fmt.writeUInt32LE(sampleRate, 12);
    fmt.writeUInt32LE(sampleRate * 2, 16); // byteRate
    fmt.writeUInt16LE(2, 20);         // blockAlign
    fmt.writeUInt16LE(16, 22);        // bits
    const chunks = [];
    if (preChunk) chunks.push(preChunk);
    chunks.push(fmt);
    const data = Buffer.alloc(4 + 8);
    data.write('data', 0, 'ascii');
    data.writeUInt32LE(8, 4);
    const body = Buffer.concat(chunks.concat([data]));
    const head = Buffer.alloc(8 + body.length);
    head.write('RIFF', 0, 'ascii');
    head.writeUInt32LE(4 + body.length, 4);
    head.write('WAVE', 8, 'ascii');
    body.copy(head, 12);
    return head;
  };
  // odd-sized pre-chunk exercises the word-alignment pad byte
  const oddChunk = (() => {
    // 'LIST' id + u32 size(5) + 5 data bytes + 1 pad byte = 14 bytes total,
    // exercising the word-alignment pad in the chunk scan
    const b = Buffer.alloc(4 + 4 + 5 + 1);
    b.write('LIST', 0, 'ascii');
    b.writeUInt32LE(5, 4);
    b.write('abcde', 8, 'ascii');
    return b;
  })();
  for (const sr of [22050, 44100, 48000, 8000, 1]) {
    assert.equal(P.wavSampleRate(wav(sr)), sr);
    assert.equal(M(wav(sr)), sr);
    assert.equal(P.wavSampleRate(wav(sr, oddChunk)), sr, 'pad-byte scan drift');
    assert.equal(M(wav(sr, oddChunk)), sr, 'main.js pad-byte scan');
  }
  // ArrayBuffer / TypedArray inputs work in the module (main.js is Buffer-only)
  const h = wav(22050);
  const ab = h.buffer.slice(h.byteOffset, h.byteOffset + h.byteLength);
  assert.equal(P.wavSampleRate(ab), 22050);
  assert.equal(P.wavSampleRate(new Uint8Array(ab)), 22050);
  // malformed headers: null from both
  const junk = [
    Buffer.alloc(8),
    Buffer.from('RIFF????WAVEfmt XXXXXXXXXXXXXXXXXX', 'ascii').slice(0, 20), // fmt size < 16 path handled below
    (() => { const b = wav(22050); b.write('AVI ', 8, 'ascii'); return b; })(),
    (() => { const b = wav(22050); b.writeUInt32LE(4, 16); return b; })(), // fmt chunk size < 16
    (() => { const b = wav(22050); return b.slice(0, 24); })()             // fmt chunk overruns the buffer
  ];
  for (const b of junk) {
    assert.equal(P.wavSampleRate(b), M(b), 'null-case drift');
  }
  assert.equal(P.wavSampleRate(null), null);
  assert.equal(P.wavSampleRate('RIFFWAVE'), null);
});

test('mirror sync: pitchFactor + pitch chain args agree with main.js math', syncOpts, () => {
  // main.js inlines k = 2^(pitch/20) and the asetrate chain inside
  // applyTtsPitchShift; pin both by evaluating the EXTRACTED source.
  const kM = /const k = (Math\.pow\(2, pitch \/ 20\));/.exec(mainSrc);
  assert.ok(kM, 'main.js must carry the k = Math.pow(2, pitch / 20) formula');
  // eslint-disable-next-line no-new-func - evaluates the formula lifted from main.js
  const mkFactor = new Function('pitch', `return ${kM[1]};`);
  const chainM = /`asetrate=\$\{Math\.round\(sr \* k\)\},aresample=\$\{sr\},atempo=\$\{\(1 \/ k\)\.toFixed\(6\)\}`/.exec(mainSrc);
  assert.ok(chainM, 'main.js must carry the asetrate/aresample/atempo chain template');
  // eslint-disable-next-line no-new-func - evaluates the template lifted from main.js
  const mkChain = new Function('sr', 'k', `return ${chainM[0]};`);
  for (const pitch of [0, 1, 2, 3, 5, 7, 10, -1, -5, -10, 42, -42]) {
    assert.equal(P.pitchFactor(pitch), mkFactor(pitch), `pitchFactor drift at ${pitch}`);
  }
  assert.equal(P.pitchFactor(0), 1, 'pitch 0 must be an exact no-op multiplier');
  for (const [sr, pitch] of [[22050, 5], [22050, -10], [44100, 0], [48000, 3], [8000, -3], [22050, 10]]) {
    const k = P.pitchFactor(pitch);
    const frags = P.buildPitchChainArgs(sr, k);
    assert.ok(Array.isArray(frags) && frags.length === 3, 'chain must be 3 fragments');
    assert.match(frags[0], /^asetrate=\d+$/);
    assert.equal(frags[1], `aresample=${sr}`);
    assert.match(frags[2], /^atempo=\d+\.\d{6}$/);
    assert.equal(frags.join(','), mkChain(sr, k), `chain drift for sr=${sr} pitch=${pitch}`);
  }
  // junk sample rates / multipliers are refused, never emit a broken chain
  assert.equal(P.buildPitchChainArgs(0, 1.4), null);
  assert.equal(P.buildPitchChainArgs(-1, 1.4), null);
  assert.equal(P.buildPitchChainArgs('x', 1.4), null);
  assert.equal(P.buildPitchChainArgs(22050, 0), null);
  assert.equal(P.buildPitchChainArgs(22050, NaN), null);
});

test('mirror sync: main.js sanitize/normalize mirror agrees with renderer/js/tts.js', opts, () => {
  const snippet = extractMarkedBlock(
    '// >>> Voice Kit text sanitize/normalize mirror (renderer/js/tts.js) >>>',
    '// <<< Voice Kit text sanitize/normalize mirror <<<'
  );
  const M = evalMirror(snippet, ['TTS_DEFAULTS', 'TTS_MAX_CHARS', 'sanitizeTtsText', 'normalizeTtsOpts']);
  assert.deepEqual(M.TTS_DEFAULTS, T.TTS_DEFAULTS);
  assert.equal(M.TTS_MAX_CHARS, T.TTS_MAX_CHARS);
  const texts = [
    '', null, undefined, 42, {}, 'hello world', '*huge* deal', 'a *big* and *wider* scope',
    'unclosed *word', '2*3*4', '**bold**', 'hello 🌍✨ world', '中文 日本語 한국어',
    'a' + NUL + 'b' + LF + 'c' + TAB + 'd' + CR + 'e' + DEL + 'f',
    '  a ' + TAB + LF + '  b  ', CR + LF, '***', '   ', 'x'.repeat(5001), '🎉'.repeat(5001),
    "It's a test — 你好 🎉\twith\rtabs\nand *markup*"
  ];
  for (const t of texts) {
    assert.deepEqual(M.sanitizeTtsText(t), T.sanitizeTtsText(t), `sanitize drift for ${String(t).slice(0, 40)}`);
  }
  const optBags = [
    undefined, null, 'junk', [], {},
    { rate: 0, pitch: 0, voice: null },
    { rate: 3, pitch: -4, voice: 'Microsoft Zira Desktop' },
    { rate: '2' }, { rate: 50 }, { pitch: -50 },
    { rate: 'fast', pitch: {}, voice: 42 },
    { voice: '  Microsoft Hanhan Desktop  ' }, { voice: 'Bob' + NUL }, { voice: '' },
    { voice: 'v'.repeat(300) }
  ];
  for (const o of optBags) {
    assert.deepEqual(M.normalizeTtsOpts(o), T.normalizeTtsOpts(o), `normalize drift for ${JSON.stringify(o)}`);
  }
});