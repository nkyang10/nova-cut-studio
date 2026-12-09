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