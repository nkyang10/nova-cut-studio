// subtitles.js - parse SRT / VTT / ASS subtitle files into cues
function tsToSec(ts) {
  // accepts HH:MM:SS,mmm | HH:MM:SS.mmm | MM:SS.mmm | SS.mmm
  ts = String(ts).trim().replace(',', '.');
  const parts = ts.split(':').map(p => p.trim());
  let h = 0, m = 0, s = 0;
  if (parts.length === 3) { h = +parts[0]; m = +parts[1]; s = +parts[2]; }
  else if (parts.length === 2) { m = +parts[0]; s = +parts[1]; }
  else { s = +parts[0]; }
  return h * 3600 + m * 60 + s;
}

function cleanText(t) {
  return t
    .replace(/\{[^}]*\}/g, '')            // strip ass override tags
    .replace(/<[^>]*>/g, '')              // strip html-ish tags
    .replace(/\\N/gi, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/\r/g, '')
    .trim();
}

export function parseSubtitles(text, ext) {
  const cues = [];
  ext = (ext || '').toLowerCase();

  if (ext === '.ass' || ext === '.ssa') {
    for (const line of text.split('\n')) {
      if (!line.startsWith('Dialogue:')) continue;
      // Format: Dialogue: Marked,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
      const m = line.match(/^Dialogue:\s*([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),(.*)$/);
      if (!m) continue;
      const start = tsToSec(m[2]);
      const end = tsToSec(m[3]);
      const txt = cleanText(m[10]);
      if (txt) cues.push({ start, end: Math.max(end, start + 0.5), text: txt });
    }
    return cues;
  }

  // SRT / VTT: blocks separated by blank lines
  const blocks = text.replace(/\r\n/g, '\n').split(/\n\s*\n/);
  const timeRe = /(\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3}/;
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(l => l.length);
    if (!lines.length) continue;
    let ti = lines.findIndex(l => timeRe.test(l));
    if (ti === -1) continue;
    const [start, end] = lines[ti].split('-->').map(s => tsToSec(s.trim()));
    const txt = cleanText(lines.slice(ti + 1).join('\n'));
    if (txt) cues.push({ start, end: Math.max(end, start + 0.5), text: txt });
  }
  return cues;
}

export function isSubtitleFile(p) {
  return /\.(srt|vtt|ass|ssa)$/i.test(p);
}

// ---------- CJK awareness (Sprint 19A, task-43) ----------
// True when the text carries at least one CJK code point. Range choice:
//   - \u2E80-\u9FFF   CJK radicals supplement .. unified ideographs (covers
//                    Simplified + Traditional Han, the zh-CN/zh-TW core)
//   - \u3040-\u30FF   Hiragana + Katakana
//   - \uAC00-\uD7AF   Hangul syllables
//   - \uF900-\uFAFF   CJK compatibility ideographs
//   - \u3000-\u303F   CJK symbols and punctuation (。、《》「」…) - broader
//                    than util.js fontFor's historical range on purpose: a
//                    punctuation-only cue still needs the CJK face
//   - \uFF00-\uFFEF   halfwidth/fullwidth forms (，！：…)
// The export paths consult this to pick a CJK-capable font (see exporter.js
// ASS routing + util.js fontFor for the drawtext side). Pure + total: never
// throws on junk input.
const CJK_RE = /[\u2E80-\u9FFF\u3040-\u30FF\u3000-\u303F\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;

export function hasCjk(text) {
  return CJK_RE.test(String(text == null ? '' : text));
}

// ---------- keyword emphasis markup ----------
// Caption cue text may carry *word* / *phrase* emphasis markup (asterisks
// around keywords). Parsing is pure and total: it never throws and malformed
// or unbalanced asterisks stay literal. A span counts as emphasis when:
//   - the opening `*` is not preceded by a word character (letter/digit) and
//     is followed by a non-space,
//   - the closing `*` is preceded by a non-space and is not followed by a
//     word character,
//   - the content between them holds no other `*` and no newline.
// So "2*3*4", "unclosed *word" and "a *b*c* d" render literally, while
// "a *huge* deal" and "*content creators* rock" emphasize cleanly.

function isWordChar(ch) {
  return ch != null && /[\p{L}\p{N}]/u.test(ch);
}

export function parseEmphasis(text) {
  const s = String(text == null ? '' : text);
  const runs = [];
  let plain = '';
  const flush = () => {
    if (plain) { runs.push({ text: plain, emphasized: false }); plain = ''; }
  };
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '*') { plain += s[i]; i++; continue; }
    const prev = i > 0 ? s[i - 1] : null;
    const next = i + 1 < s.length ? s[i + 1] : null;
    // opener candidate: not glued to a word character, followed by non-space
    if (!isWordChar(prev) && next != null && !/\s/.test(next)) {
      // first `*` or newline after the opener; content may hold neither
      let j = i + 1;
      while (j < s.length && s[j] !== '*' && s[j] !== '\n') j++;
      if (j < s.length && s[j] === '*' && j > i + 1) {
        const cNext = j + 1 < s.length ? s[j + 1] : null;
        const cPrev = s[j - 1];
        if (!/\s/.test(cPrev) && !isWordChar(cNext)) {
          // valid span: emit the plain text so far, then the emphasized run
          flush();
          runs.push({ text: s.slice(i + 1, j), emphasized: true });
          i = j + 1;
          continue;
        }
      }
    }
    plain += s[i];
    i++;
  }
  flush();
  return runs;
}

// Inverse of parseEmphasis: re-wraps emphasized runs in asterisks.
export function serializeEmphasis(runs) {
  if (!Array.isArray(runs)) return '';
  let out = '';
  for (const r of runs) {
    const t = r && typeof r.text === 'string' ? r.text : '';
    out += r && r.emphasized ? `*${t}*` : t;
  }
  return out;
}

// True when the cue text carries at least one emphasis span.
export function hasEmphasis(text) {
  const s = String(text == null ? '' : text);
  if (!s.includes('*')) return false;
  return parseEmphasis(s).some(r => r.emphasized);
}

// Plain text with the markup asterisks removed (literal stray asterisks that
// parsing rejected stay, since they are real characters the user typed).
export function stripEmphasis(text) {
  return parseEmphasis(text).map(r => r.text).join('');
}

// ---------- word timings (Sprint 11A: transcript-era captions) ----------
// A cue may carry per-word timings: cue.words = [{ word, start, end }] in
// TIMELINE seconds (word = display text, *emphasis* markup allowed - it is
// stripped at render time). The engine that produces them lives in
// wordtiming.js (tokenizeCue / estimateWordTimings / alignWordTimings /
// parseWordTimings); this module owns the cue-side SHAPE only, so it stays
// dependency-free and serialize-safe:
//   - words ride ordinary project JSON (store history + save files need no
//     changes - cues flow through addSubtitleCue/updateSubtitleCue/
//     replaceSubtitleCues like any other field),
//   - standard SRT/VTT export ignores words (the formats have no word layer),
//   - validate.js normalizes the field on load (see sanitizeWordTimings).
// The helpers below are PURE: they return new cue objects and never mutate
// their input, so UI code can hand the result to updateSubtitleCue(id, ...).

export const MAX_WORDS_PER_CUE = 200; // per-cue entry cap (validate + attach)
const WORD_MAX_LEN = 80; // code points per word atom (generous: phrase atoms)

// Word text sanitizer: control characters (including newlines - a word atom
// never spans lines) become spaces, whitespace collapses, the string is
// trimmed and capped. Markup asterisks are LEGITIMATE characters here (they
// round-trip the emphasis information); renderers strip them when drawing.
function sanitizeWordText(w) {
  let s = String(w == null ? '' : w)
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cps = [...s];
  if (cps.length > WORD_MAX_LEN) s = cps.slice(0, WORD_MAX_LEN).join('');
  return s;
}

// Clean a raw words list into [{ word, start, end }] (new objects, no extra
// keys). Drops non-object entries, empty words, non-finite/negative times and
// end <= start; caps at MAX_WORDS_PER_CUE. Never throws; returns [] for junk.
export function sanitizeWordTimings(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const w of list) {
    if (out.length >= MAX_WORDS_PER_CUE) break;
    if (!w || typeof w !== 'object' || Array.isArray(w)) continue;
    const word = sanitizeWordText(w.word);
    if (!word) continue;
    const start = Number(w.start);
    const end = Number(w.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (start < 0 || !(end > start)) continue;
    out.push({ word, start, end });
  }
  return out;
}

// True when the cue carries at least one usable word timing.
export function hasWordTimings(cue) {
  return !!(cue && Array.isArray(cue.words) && cue.words.length)
    && sanitizeWordTimings(cue.words).length > 0;
}

// Attach timings to a cue: returns a NEW cue with `words` set to the cleaned
// list (absent when nothing survives cleaning). Pure - the input cue is never
// mutated; wire it through the store like any other patch, e.g.
//   updateSubtitleCue(id, attachWords(cue, timings).words)  // or spread the cue
// `timings` may be any raw list (parseWordTimings/estimateWordTimings output);
// junk entries are dropped by sanitizeWordTimings.
export function attachWords(cue, timings) {
  const base = cue && typeof cue === 'object' ? { ...cue } : {};
  const words = sanitizeWordTimings(timings);
  if (words.length) base.words = words;
  else delete base.words;
  return base;
}

// Remove word timings: returns a NEW cue without the `words` key (absent
// stays absent - the key is never seeded with an empty array).
export function clearWords(cue) {
  const base = cue && typeof cue === 'object' ? { ...cue } : {};
  delete base.words;
  return base;
}

// Wrap parsed runs into lines of word tokens for canvas layout: each token is
// { text, emphasized }, whitespace becomes the gap between tokens (layout
// measures it) and explicit newlines force line breaks. Emphasis never spans
// a newline. Widths count code points, so emoji cannot break the wrap.
export function wrapSubRuns(runs, maxChars = 42) {
  const limit = Math.max(4, Math.floor(Number(maxChars) || 42));
  const words = []; // { text, emphasized, brBefore }
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run.text !== 'string') continue;
    const parts = run.text.split(/([\s]+)/);
    let brBefore = false;
    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        if (part.includes('\n')) brBefore = true;
        continue; // spaces between words are layout gaps, not tokens
      }
      words.push({ text: part, emphasized: !!run.emphasized, brBefore });
      brBefore = false;
    }
  }
  const lines = [[]];
  let len = 0;
  for (const w of words) {
    const wLen = [...w.text].length; // code points: emoji-safe
    if (w.brBefore) { lines.push([]); len = 0; }
    const cur = lines[lines.length - 1];
    if (!cur.length) { cur.push(w); len = wLen; }
    else if (len + 1 + wLen <= limit) { cur.push(w); len += 1 + wLen; }
    else { lines.push([w]); len = wLen; }
  }
  return lines;
}

// Convenience: parse + wrap in one step.
export function wrapEmphasis(text, maxChars = 42) {
  return wrapSubRuns(parseEmphasis(text), maxChars);
}

// wrap text to ~maxChars per line on word boundaries, preserving explicit newlines
export function wrapSubText(text, maxChars = 42) {
  return String(text).split('\n').flatMap(line => {
    const words = line.split(/\s+/).filter(Boolean);
    const out = [];
    let cur = '';
    for (const w of words) {
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
      else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  }).join('\n');
}

// ---------- punchy auto-split ----------
// splitCuePunchy breaks cue text into short, punchy fragments (default
// target: ≤5 words AND ≤32 characters each) for caption re-timing. Pure and
// deterministic, never throws on any input, and drops empty/whitespace
// fragments.
//
// Rules, in order of preference:
//   - *emphasis* spans are atomic: a marked phrase always stays inside ONE
//     fragment with its asterisks intact; unbalanced markup stays literal.
//   - explicit newlines force fragment breaks.
//   - fragments prefer to end on punctuation (.,!?;: and —/…) once they hold
//     at least two tokens or four characters, so a lone stub like "Mr." never
//     splits off on its own.
//   - conjunctions (and, or, but, so, because, then, nor, yet) prefer to
//     OPEN a new fragment instead of trailing the previous one off.
//   - otherwise fragments fill up to the word/char limits, breaking between
//     words. A single token or marked phrase longer than the limits cannot
//     be broken safely and stays whole in its own fragment.
// opts: { maxWords = 5, maxChars = 32 }; invalid values fall back to defaults.

const PUNCHY_CONJUNCTIONS = new Set(['and', 'or', 'but', 'so', 'because', 'then', 'nor', 'yet']);

function punchyLimit(v, fallback) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

export function splitCuePunchy(text, opts = {}) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return [];
  const maxWords = punchyLimit(opts && opts.maxWords, 5);
  const maxChars = punchyLimit(opts && opts.maxChars, 32);

  // 1. Markup-safe tokenization. parseEmphasis is total, and re-wrapping an
  //    emphasized run in asterisks rebuilds exactly the original span.
  const items = []; // { unit: { text, words } } | { br: true }
  for (const run of parseEmphasis(s)) {
    const t = typeof run.text === 'string' ? run.text : '';
    if (run.emphasized) {
      const words = Math.max(1, t.split(/\s+/).filter(Boolean).length);
      items.push({ unit: { text: `*${t}*`, words } });
      continue;
    }
    const lines = t.split('\n');
    for (let li = 0; li < lines.length; li++) {
      if (li > 0) items.push({ br: true });
      for (const tok of lines[li].split(/\s+/)) {
        if (tok) items.push({ unit: { text: tok, words: 1 } });
      }
    }
  }

  // 2. Greedily pack the units into fragments.
  const frags = [];
  let cur = { parts: [], words: 0, chars: 0 };
  const open = () => { cur = { parts: [], words: 0, chars: 0 }; };
  const close = () => {
    if (cur.parts.length) {
      const t = cur.parts.join(' ');
      if (t.trim()) frags.push(t);
    }
    cur.parts = []; cur.words = 0; cur.chars = 0;
  };
  const isConjunction = (u) => {
    if (u.words !== 1) return false;
    const bare = u.text.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[.,!?;:—…]+$/u, '');
    return PUNCHY_CONJUNCTIONS.has(bare.toLowerCase());
  };
  open();
  for (const item of items) {
    if (item.br) { close(); open(); continue; }
    const u = item.unit;
    const uLen = [...u.text].length; // code points: emoji-safe
    const empty = !cur.parts.length;
    const exceeds = !empty && (cur.words + u.words > maxWords || cur.chars + 1 + uLen > maxChars);
    const conjOpen = !empty && !exceeds && isConjunction(u) && cur.words >= 3;
    if (empty || exceeds || conjOpen) {
      if (!empty) close();
      open();
    }
    cur.parts.push(u.text);
    cur.words += u.words;
    cur.chars += cur.parts.length === 1 ? uLen : 1 + uLen;
    // punctuation preference: end the fragment on a terminal mark
    if (cur.parts.length && /[.,!?;:—…]$/u.test(u.text) &&
        (cur.parts.length >= 2 || cur.chars >= 4)) close();
  }
  close();
  return frags;
}

// ---------- subtitle file export (SRT / VTT) ----------
// Serialize a cue list back to standard subtitle files. Pure: cues are
// sorted by start time (ties keep input order), times are clamped to ≥0 with
// end > start, control characters are stripped, and *emphasis* markup is
// preserved verbatim so exported files round-trip through parseSubtitles.

const EXPORT_MIN_CUE = 0.05; // minimum cue length keeps end > start

function sanitizeCueText(t) {
  return String(t == null ? '' : t)
    .replace(/\r\n?/g, '\n')                    // normalize newlines
    .replace(/\t/g, ' ')                        // tabs become spaces
    .replace(/[\x00-\x08\x0B-\x1F\x7F]/g, '');  // strip remaining control chars
}

function cueWindow(cue) {
  let start = Number(cue && cue.start);
  let end = Number(cue && cue.end);
  if (!Number.isFinite(start) || start < 0) start = 0;
  if (!Number.isFinite(end) || end <= start) end = start + EXPORT_MIN_CUE;
  return [start, end];
}

function fmtSubTime(sec, sep) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}${sep}${String(ms % 1000).padStart(3, '0')}`;
}

function cuesToExport(cues, format) {
  const list = (Array.isArray(cues) ? cues : [])
    .map((c) => {
      const text = sanitizeCueText(c && c.text).trim();
      if (!text) return null; // empty / whitespace-only cues are skipped
      const [start, end] = cueWindow(c);
      return { start, end, text };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);
  const sep = format === 'vtt' ? '.' : ',';
  const blocks = list.map((c, i) => {
    const line = `${fmtSubTime(c.start, sep)} --> ${fmtSubTime(c.end, sep)}`;
    return format === 'vtt' ? `${line}\n${c.text}` : `${i + 1}\n${line}\n${c.text}`;
  });
  if (!blocks.length) return format === 'vtt' ? 'WEBVTT\n\n' : '';
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + blocks.join('\n\n') + '\n';
}

export function cuesToSrt(cues) {
  return cuesToExport(cues, 'srt');
}

export function cuesToVtt(cues) {
  return cuesToExport(cues, 'vtt');
}