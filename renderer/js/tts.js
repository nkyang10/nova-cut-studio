// renderer/js/tts.js - Voice Kit text preparation (Sprint 12A, task-28).
// Pure ESM with ZERO imports: it sanitizes/validates voiceover text before it
// reaches the Windows SAPI engine (the tts:voices / tts:speak handlers in
// main.js). Two kept-in-sync contracts:
//   - main.js is CommonJS and never loads renderer modules (packaged builds
//     keep renderer/js inside app.asar), so it duplicates the minimal rules
//     inline; keep regexes, bounds and warning wording identical.
//   - the *emphasis* pairing rule mirrors renderer/js/subtitles.js
//     parseEmphasis (a local copy on purpose: this module must stay
//     import-free, and speech has no use for the markup layer anyway).
// Nothing here ever throws: junk in, sane shape out.

export const TTS_DEFAULTS = { rate: 0, pitch: 0 };
export const TTS_MAX_CHARS = 5000; // spoken-text cap (truncate + warning)

// SAPI SpeechSynthesizer.Rate is an integer -10..10 (0 = voice default).
// Junk coerces to the default; fractions round (Math.round, house style).
export function clampRate(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return TTS_DEFAULTS.rate;
  return Math.min(10, Math.max(-10, n));
}

// Pitch: integer -10..10, 0 = no change. The .NET Framework SpeechSynthesizer
// has NO Pitch property (verified by reflection on Windows 11 24H2), and SAPI
// SSML prosody is rejected on TTS-only stacks, so main.js applies pitch as an
// FFmpeg post-pass with frequency multiplier k = 2^(pitch/20): +10 is ~+6
// semitones, -10 is ~-6 semitones, and 0 is an exact no-op (pass skipped).
export function clampPitch(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return TTS_DEFAULTS.pitch;
  return Math.min(10, Math.max(-10, n));
}

// *emphasis* pairing rule - mirrors renderer/js/subtitles.js parseEmphasis:
// a span counts when the opening `*` is not preceded by a word character and
// is followed by a non-space, the closing `*` is preceded by a non-space and
// is not followed by a word character, and the content holds no other `*`
// and no newline. So "2*3*4" and "unclosed *word" are NOT emphasis spans.
// Speech has no markup layer, though: sanitizeTtsText drops well-formed
// spans first, then removes ANY remaining (stray/unbalanced) asterisk too -
// a spoken voiceover never benefits from a literal '*'.
const EMPHASIS_SPAN_RE = /(?<![\p{L}\p{N}])\*(?!\s)((?:[^\s*]|[^*\n]*[^\s*]))\*(?![\p{L}\p{N}])/gu;

// Clean raw voiceover text into something SAPI can speak:
//   - control characters (incl. \n \r \t) become spaces (one spoken breath),
//   - *emphasis* markup asterisks are removed (paired rule first, strays after),
//   - whitespace collapses to single spaces and the string is trimmed,
//   - the result is capped at TTS_MAX_CHARS code points (emoji-safe slice).
// Returns { text, warnings }; never throws (unusable inputs coerce to '').
export function sanitizeTtsText(text) {
  const warnings = [];
  let s;
  try {
    s = String(text == null ? '' : text);
  } catch (e) {
    return { text: '', warnings: ['unusable text input'] };
  }
  const hadInput = s.length > 0;
  s = s.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = s.replace(EMPHASIS_SPAN_RE, '$1');
  s = s.replace(/\*/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  const cps = [...s];
  if (cps.length > TTS_MAX_CHARS) {
    s = cps.slice(0, TTS_MAX_CHARS).join('');
    warnings.push(`text truncated to ${TTS_MAX_CHARS} characters`);
  }
  if (!s && hadInput) warnings.push('no speakable text left after sanitization');
  return { text: s, warnings };
}

// Validate a voiceover opts bag: { rate, pitch, voice } ->
// { rate: int -10..10, pitch: int -10..10, voice: string|null, warnings }.
// Absent/undefined/null fields fall back to defaults silently; junk values
// (non-numeric rate/pitch, non-string voice, ...) fall back WITH a warning
// (the warnings array is why this returns one extra field beyond the three
// validated values). A voice string is control-char-stripped, trimmed and
// capped at 120 chars; ''/whitespace-only means "no voice" (null, silent).
export function normalizeTtsOpts(opts) {
  const o = (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
  const warnings = [];
  const pickInt = (raw, fallback, name) => {
    if (raw === undefined || raw === null) return fallback;
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) {
      warnings.push(`invalid ${name} - using ${fallback}`);
      return fallback;
    }
    return Math.min(10, Math.max(-10, n));
  };
  const rate = pickInt(o.rate, TTS_DEFAULTS.rate, 'rate');
  const pitch = pickInt(o.pitch, TTS_DEFAULTS.pitch, 'pitch');
  let voice = null;
  if (typeof o.voice === 'string') {
    const v = o.voice.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120);
    if (v) voice = v;
  } else if (o.voice !== undefined && o.voice !== null) {
    warnings.push('invalid voice - using the default voice');
  }
  return { rate, pitch, voice, warnings };
}