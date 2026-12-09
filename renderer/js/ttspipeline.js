// renderer/js/ttspipeline.js - Voice Kit pipeline helpers (Sprint 12B, task-29).
// Pure ESM with ZERO imports: the Windows SAPI (PowerShell) script builders,
// output parsers and the pitch-shift math used by the headless CLI
// (cli/cli.mjs `tts`) and by any tooling that wants to reproduce main.js's
// tts:voices / tts:speak behaviour without Electron.
//
// KEPT-IN-SYNC CONTRACT: main.js is CommonJS and never loads renderer modules
// (packaged builds keep renderer/js inside app.asar, where ESM dynamic import
// is unreliable), so it carries its own inline mirror of these functions in
// its marked "Voice Kit" blocks. The two implementations are pinned by
// tests/tts.test.mjs, which extracts main.js's marked blocks and compares
// outputs on identical inputs - change one side and the suite goes red.
//
// Quoting rule: every value embedded in a PowerShell script goes through
// psQuote (single-quoted literal, internal quotes doubled), so user text and
// voice names can never break out of the script.

// PowerShell single-quoted literal: the only escape is a doubled quote.
export function psQuote(v) {
  return "'" + String(v == null ? '' : v).replace(/'/g, "''") + "'";
}

// Enumerate installed voices from the SAPI registry tokens. Each token key
// carries an Attributes subkey: Name/Gender/Age/Language/Vendor/Version.
// Roots are scanned 64-bit first, then the 32-bit hive, then per-user; token
// key names dedupe across roots. Language is an LCID in one of two formats:
// decimal (legacy SAPI tokens, e.g. 1033) or the hex LCID digits read as a
// plain number (Windows 11 voices store 0x404/0x409 as "404"/"409"); both
// readings are tried as candidates and the culture name comes from .NET
// CultureInfo, falling back to the raw attribute value.
export function buildVoicesScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}",
    "$roots = @(",
    "  'HKLM:\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens',",
    "  'HKLM:\\SOFTWARE\\Wow6432Node\\Microsoft\\Speech\\Voices\\Tokens',",
    "  'HKCU:\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens'",
    ")",
    "$seen = @{}",
    "$voices = @()",
    "foreach ($root in $roots) {",
    "  if (-not (Test-Path $root)) { continue }",
    "  foreach ($tok in @(Get-ChildItem $root -ErrorAction SilentlyContinue)) {",
    "    $tokName = [string]$tok.PSChildName",
    "    if (-not $tokName -or $seen.ContainsKey($tokName)) { continue }",
    "    $seen[$tokName] = $true",
    "    $attr = $null",
    "    try { $attr = Get-ItemProperty (Join-Path $tok.PSPath 'Attributes') -ErrorAction Stop } catch { $attr = $null }",
    "    $name = ''; $gender = ''; $age = ''; $culture = $null",
    "    if ($attr) {",
    "      $name = [string]$attr.Name",
    "      $gender = [string]$attr.Gender",
    "      $age = [string]$attr.Age",
    "      $lraw = [string]$attr.Language",
    "      if ($lraw) {",
    "        $cands = @()",
    "        $d = 0",
    "        if ([int]::TryParse($lraw, [ref]$d)) { $cands += $d }",
    "        $h = 0",
    "        if ([int]::TryParse($lraw, [System.Globalization.NumberStyles]::HexNumber, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$h)) { $cands += $h }",
    "        foreach ($cand in $cands) {",
    "          if ($cand -le 0) { continue }",
    "          try { $culture = [System.Globalization.CultureInfo]::GetCultureInfo($cand).Name; break } catch { }",
    "        }",
    "        if (-not $culture) { $culture = $lraw }",
    "      }",
    "    }",
    "    if (-not $name) { $name = $tokName }",
    "    $voices += [PSCustomObject]@{ name = $name; gender = $gender; age = $age; culture = $culture }",
    "  }",
    "}",
    "$sorted = @($voices | Sort-Object -Property name)",
    "Write-Output (ConvertTo-Json -InputObject $sorted -Compress)"
  ].join('\n');
}

// Synthesize text to a WAV with System.Speech. The voice name (when given) is
// selected via SelectVoice - exact match against the registry Names above; a
// missing/invalid name falls back to the default voice and is reported in the
// NOVACUT_TTS marker line. try/finally guarantees Dispose even when Speak
// throws, so a failed run does not leave the WAV file locked.
// `rate` is embedded as an integer: it is rounded and clamped to -10..10
// (SpeechSynthesizer.Rate's valid band); junk coerces to 0.
export function buildSpeakScript({ outPath, text, voice, rate }) {
  const rNum = Math.round(Number(rate));
  const r = Number.isFinite(rNum) ? Math.min(10, Math.max(-10, rNum)) : 0;
  return [
    "$ErrorActionPreference = 'Stop'",
    "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}",
    "Add-Type -AssemblyName System.Speech",
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$fellBack = $false",
    "try {",
    `  $voiceName = ${psQuote(voice)}`,
    "  if ($voiceName) {",
    "    try { $synth.SelectVoice($voiceName) } catch { $fellBack = $true }",
    "  }",
    `  $synth.Rate = ${r}`,
    `  $synth.SetOutputToWaveFile(${psQuote(outPath)})`,
    `  $synth.Speak(${psQuote(text)})`,
    "} finally {",
    "  $used = ''",
    "  try { $used = [string]$synth.Voice.Name } catch { $used = '' }",
    "  $synth.Dispose()",
    "  $info = [PSCustomObject]@{ usedVoice = $used; fellBack = $fellBack }",
    "  Write-Output ('NOVACUT_TTS ' + (ConvertTo-Json -InputObject $info -Compress))",
    "}"
  ].join('\n');
}

// Full powershell.exe argv for a synthesis run (the shape main.js and the CLI
// spawn: -NoProfile -NonInteractive -Command <script>).
export function buildSpeakCommand({ outPath, text, voice, rate }) {
  return ['-NoProfile', '-NonInteractive', '-Command', buildSpeakScript({ outPath, text, voice, rate })];
}

// Parse the NOVACUT_TTS marker line out of the speak script's stdout. One
// line in, { usedVoice, fellBack } out - or null when the line is not a
// marker line at all. A marker line whose JSON is unusable reports the
// neutral shape ({ usedVoice: null, fellBack: false }), matching what the
// whole-stdout scan in main.js yields for the same input. An empty or
// whitespace-only usedVoice normalizes to null.
export function parseSpeakMarker(line) {
  const s = String(line == null ? '' : line);
  if (!s.startsWith('NOVACUT_TTS ')) return null;
  try {
    const info = JSON.parse(s.slice('NOVACUT_TTS '.length).trim());
    if (info && typeof info === 'object') {
      const used = typeof info.usedVoice === 'string' && info.usedVoice.trim() ? info.usedVoice.trim() : null;
      return { usedVoice: used, fellBack: info.fellBack === true };
    }
  } catch (e) { /* unusable marker JSON: neutral shape, never throws */ }
  return { usedVoice: null, fellBack: false };
}

// Parse the ConvertTo-Json voice array (a bare object for a single voice is
// tolerated; empty output means no voices installed). Names are trimmed,
// capped and de-duplicated; empty metadata fields become null. Throws on
// unparsable output (the caller turns that into a friendly error).
export function parseVoicesOutput(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!s) return [];
  let data;
  try {
    data = JSON.parse(s);
  } catch (e) {
    throw new Error('tts:voices could not parse the voice list: ' + String((e && e.message) || e).slice(0, 120));
  }
  const list = Array.isArray(data) ? data : [data];
  const out = [];
  const seen = new Set();
  for (const v of list) {
    if (!v || typeof v !== 'object') continue;
    const name = typeof v.name === 'string' ? v.name.trim().slice(0, 120) : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      gender: typeof v.gender === 'string' && v.gender ? v.gender : null,
      age: typeof v.age === 'string' && v.age ? v.age : null,
      culture: typeof v.culture === 'string' && v.culture ? v.culture : null
    });
  }
  return out;
}

// Read the sample rate from a PCM WAV header. SAPI writes 22050 Hz/16-bit/
// mono by default, but the pitch pass must never assume: chunks are scanned
// for 'fmt ' (word-aligned, odd sizes carry a pad byte) and the rate read
// from the first bytes. Accepts a Node Buffer, a TypedArray or an
// ArrayBuffer; returns null when the header is missing/malformed.
export function wavSampleRate(buf) {
  let view;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(buf)) {
    view = buf;
  } else if (ArrayBuffer.isView(buf)) {
    view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else if (buf instanceof ArrayBuffer) {
    view = new Uint8Array(buf);
  } else {
    return null;
  }
  if (view.length < 12) return null;
  const ascii = (off, len) => {
    let s = '';
    for (let i = off; i < off + len; i++) s += String.fromCharCode(view[i]);
    return s;
  };
  const u32 = (off) => view[off] | (view[off + 1] << 8) | (view[off + 2] << 16) | (view[off + 3] << 24);
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') return null;
  let off = 12;
  while (off + 8 <= view.length) {
    const id = ascii(off, 4);
    const size = u32(off + 4);
    if (id === 'fmt ') {
      if (size < 16 || off + 8 + size > view.length) return null;
      return u32(off + 8 + 4); // audioFormat(2) + channels(2), then sampleRate
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

// Frequency multiplier for a pitch step: k = 2^(pitch/20). +10 is ~+6
// semitones, -10 is ~-6 semitones, 0 is exactly 1 (no shift).
export function pitchFactor(pitch) {
  return Math.pow(2, Number(pitch) / 20);
}

// FFmpeg filter-graph fragments for the pitch post-pass: the chain
// asetrate(sr*k) -> aresample(sr) -> atempo(1/k) keeps the ORIGINAL duration
// while shifting pitch by k (mirrors main.js applyTtsPitchShift). Join with
// ',' for the -af value. `k` normally comes from pitchFactor(pitch).
export function buildPitchChainArgs(sr, k) {
  const rate = Number(sr);
  const mult = Number(k);
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(mult) || mult <= 0) return null;
  return [
    `asetrate=${Math.round(rate * mult)}`,
    `aresample=${rate}`,
    `atempo=${(1 / mult).toFixed(6)}`
  ];
}
