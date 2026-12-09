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

// ===========================================================================
// Sprint 30A (task-61): CJK/Bilingual Subtitle Pipeline - engine half.
// Panel pain #3: "EN audio + zh-CN subs is my standard deliverable;
// line-breaking, fonts, per-platform specs are all manual."
//
// Everything in this section is PURE and DETERMINISTIC: same input -> same
// output (no clocks, no randomness, no input mutation). The historical
// helpers above (wrapSubText/wrapSubRuns/cuesToSrt/cuesToVtt) are untouched
// so Latin/non-CJK flows stay byte-identical (golden-pinned in the tests).
// ===========================================================================

// Per-code-point CJK test - the ranges mirror CJK_RE above on purpose (both
// cover Han, kana, hangul, CJK compatibility ideographs, CJK symbols and
// fullwidth forms). Used by the breaking code below and by exporter.js for
// the ASS inter-word gap rule.
export function isCjkChar(ch) {
  if (ch == null) return false;
  const s = String(ch);
  if (!s) return false;
  return /[\u2E80-\u9FFF\u3040-\u30FF\u3000-\u303F\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u.test(s);
}

// ---------- kinsoku shori (禁則処理) tables ----------
// Characters a line must NEVER start with (closing/terminal punctuation) and
// must NEVER end with (opening brackets). Scope decision: CJK + fullwidth
// forms ONLY - Latin closing punctuation (.,!?;:)]}) and curly quotes are
// deliberately absent so pure-Latin wrapping keeps the historical
// wrapSubText semantics exactly ("Latin unaffected", golden-pinned).
//   no-start: 。 、 ， ． ！ ： ； ？ 」 』 ） 】 〉 》 〕 〗 〙 … ‥ ・ 〜 ～ ］ ｝
//   no-end:   「 『 （ 【 〈 《 〔 〖 〘 〚 ［ ｛
export const KINSOKU_NO_START = '。、，．！：；？」』）】〉》〕〗〙…‥・〜～］｝';
export const KINSOKU_NO_END = '「『（【〈《〔〖〘〚［｛';

// Tokenize emphasis runs into break items: { text, emphasized, wsBefore,
// brBefore }. Rules:
//   - whitespace becomes a wsBefore GAP on the next item (never item text),
//     so emitted lines collapse whitespace runs to single spaces;
//   - explicit newlines become brBefore on the next item (a forced break);
//   - inside a non-whitespace part, CJK characters become single-char items
//     (breakable between any two CJK chars) while non-CJK runs stay atomic
//     (a Latin word / emoji ZWJ sequence is NEVER split mid-word);
//   - emphasized runs keep their flag per item so the ASS dialogue builder
//     can paint them and the SRT generator can re-wrap asterisks around
//     contiguous emphasized items.
function tokenizeRuns(runs) {
  const items = [];
  let pendingWs = false;
  let pendingBr = false;
  const push = (text, emphasized) => {
    if (!text) return;
    items.push({ text, emphasized: !!emphasized, wsBefore: pendingWs, brBefore: pendingBr });
    pendingWs = false;
    pendingBr = false;
  };
  const pushAtoms = (t, emphasized) => {
    let latin = '';
    const flush = () => { if (latin) { push(latin, emphasized); latin = ''; } };
    for (const ch of t) {
      if (isCjkChar(ch)) { flush(); push(ch, emphasized); }
      else latin += ch;
    }
    flush();
  };
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run.text !== 'string') continue;
    const lines = run.text.split('\n');
    for (let li = 0; li < lines.length; li++) {
      if (li > 0) pendingBr = true;
      for (const part of lines[li].split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          if (part.includes('\n')) pendingBr = true; // defensive (\n is split out above)
          else pendingWs = true;
          continue;
        }
        pushAtoms(part, run.emphasized);
      }
    }
  }
  return items;
}

// Greedily pack items into lines of at most `limit` code points. A whitespace
// gap costs 1 (limits include spaces, per platform guidance); a gap at the
// START of a line is free (and dropped at emit). An item that cannot fit on a
// non-empty line starts a new one; an item longer than the limit (an atomic
// Latin word, or a CJK kinsoku pull-down) stays whole and overflows - it is
// never torn apart.
function packItems(items, limit) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (it.brBefore) { cur = null; continue; }
    const textLen = [...it.text].length;
    if (!cur) {
      cur = { items: [], len: 0 };
      lines.push(cur);
    } else if (cur.items.length) {
      const lead = it.wsBefore ? 1 : 0;
      if (cur.len + lead + textLen > limit) {
        cur = { items: [], len: 0 };
        lines.push(cur);
      }
    }
    cur.items.push(it);
    cur.len += cur.items.length === 1 ? textLen : (it.wsBefore ? 1 + textLen : textLen);
  }
  return lines;
}

// Emit one packed line. withMarkup re-wraps contiguous emphasized items in
// asterisks (the SRT side needs the markup verbatim; the ASS side consumes
// tokens directly and never calls this). The inter-item gap follows the CJK
// rule: a source whitespace gap is kept UNLESS both neighbours are CJK
// atoms - CJK scripts carry no inter-word spaces.
function joinItems(line, withMarkup) {
  let s = '';
  let inEmph = false;
  let lastText = '';
  for (const it of line.items) {
    const t = it.text;
    if (s && it.wsBefore && lastText) {
      const prevCh = [...lastText].pop();
      const nextCh = [...t][0];
      const cjkPair = prevCh != null && nextCh != null && isCjkChar(prevCh) && isCjkChar(nextCh);
      s += cjkPair ? '' : ' ';
    }
    if (withMarkup) {
      if (it.emphasized && !inEmph) { s += '*'; inEmph = true; }
      else if (!it.emphasized && inEmph) { s += '*'; inEmph = false; }
    }
    s += t;
    lastText = t;
  }
  if (withMarkup && inEmph) s += '*';
  return s;
}

// Kinsoku repair over packed lines (per forced segment - a user newline is
// intent and is never crossed):
//   A) the next line would START with closing punctuation -> that item is
//      pulled back onto the end of the previous line (the standard kinsoku
//      trade: a small overflow beats a line-initial closing mark);
//   B) the current line would END with opening punctuation -> that item is
//      pushed down to the start of the next line.
// Both rules only fire at a boundary that has a non-empty line on both sides
// (a segment-final opening bracket has nowhere to go and stays); lines
// emptied by a move are spliced out during the scan so boundaries stay real.
// Termination: the rule sets are DISJOINT (A moves closing items backwards,
// B moves opening items forwards), so no item can oscillate between two
// lines - every item relocates at most once and every line is spliced at
// most once; the guard (2*items + lines + 4) is therefore never hit on real
// input. Known trade-off on pathological input (long runs of punctuation):
// cascading rule-A pulls stack onto the previous line, overflowing it far
// past the limit - kinsoku compliance wins over the limit there.
function kinsokuFix(lines, withMarkup) {
  let guardMax = lines.length + 4;
  for (const l of lines) guardMax += l.items.length * 2;
  for (let guard = 0; guard < guardMax; guard++) {
    let moved = false;
    for (let i = 0; i + 1 < lines.length; i++) {
      const A = lines[i];
      const B = lines[i + 1];
      if (!A.items.length || !B.items.length) {
        lines.splice(A.items.length ? i + 1 : i, 1); // splice the emptied line out
        moved = true;
        break;
      }
      const bFirst = [...B.items[0].text][0];
      if (bFirst != null && KINSOKU_NO_START.includes(bFirst)) {
        A.items.push(B.items.shift()); // rule A
        moved = true;
        break;
      }
      const aLast = [...A.items[A.items.length - 1].text].pop();
      if (aLast != null && KINSOKU_NO_END.includes(aLast)) {
        B.items.unshift(A.items.pop()); // rule B
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  return lines.filter(l => l.items.length > 0).map(l => joinItems(l, withMarkup));
}

// CJK-aware line breaking (the engine half of the panel pain fix). Returns
// an array of lines (string[]):
//   - breaks are allowed between any two CJK characters;
//   - Latin words stay atomic (a word longer than the limit overflows rather
//     than splitting);
//   - kinsoku rules are enforced (see kinsokuFix above);
//   - explicit newlines force line breaks (segments are broken independently);
//   - *emphasis* markup round-trips: contiguous emphasized items are
//     re-wrapped in asterisks, so a span that fits on one line stays intact.
//     Known limit: a marked span long enough to cross a break renders with
//     its asterisks around the pieces (the marked text itself is preserved);
//   - maxChars counts code points including spaces; invalid values fall back
//     to 42 (floor 4, mirroring wrapSubRuns).
export function breakCjkLine(text, maxChars = 42) {
  const limit = Math.max(4, Math.floor(Number(maxChars) || 42));
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const out = [];
  for (const forced of src.split('\n')) {
    out.push(...kinsokuFix(packItems(tokenizeRuns(parseEmphasis(forced)), limit), true));
  }
  return out;
}

// CJK-aware sibling of wrapSubRuns for the ASS token path: the same output
// shape (lines of { text, emphasized, wsBefore, brBefore } tokens) but CJK
// characters become single-char tokens (wrapSubRuns cannot split them - CJK
// runs carry no whitespace) and tokens carry wsBefore so the dialogue
// builder can drop the gap between two CJK atoms. Latin input tokenizes
// exactly like wrapSubRuns (plus the wsBefore field), so Latin ASS documents
// are unaffected. Pure + total.
export function wrapSubRunsCjk(runs, maxChars = 42) {
  const limit = Math.max(4, Math.floor(Number(maxChars) || 42));
  const lines = [[]];
  let len = 0;
  for (const it of tokenizeRuns(runs)) {
    if (it.brBefore) { lines.push([]); len = 0; }
    const textLen = [...it.text].length;
    const cur = lines[lines.length - 1];
    const lead = cur.length && it.wsBefore ? 1 : 0;
    if (cur.length && len + lead + textLen > limit) { lines.push([]); len = 0; }
    const line = lines[lines.length - 1];
    line.push({ text: it.text, emphasized: it.emphasized, wsBefore: it.wsBefore, brBefore: it.brBefore });
    len += line.length === 1 ? textLen : lead + textLen;
  }
  return lines;
}

// ---------- export profiles (per-platform specs) ----------
// Research-calibrated line limits (sources consulted 2026-12):
//   - broadcast/OTT standard: 42 chars per line for Latin scripts, with CJK
//     windows of 13 (ja) / 16 (zh, ko) up to ~21 for the pure 2:1 glyph-width
//     equivalence (CJK glyphs are roughly twice the width of Latin ones);
//   - vertical short-form (9:16) guidance puts Latin lines at 30-40 chars -
//     shorter than the 42 desktop standard - to stay clear of platform UI
//     zones on phones.
// cjkMaxLineChars is the per-script limit: the breaker picks it for any line
// carrying CJK code points (hasCjk), Latin lines keep maxLineChars.
export const SUBTITLE_PROFILES = {
  youtubeSrt: {
    id: 'youtubeSrt',
    name: 'YouTube SRT',
    format: 'srt',
    maxLineChars: 42,
    cjkMaxLineChars: 20,
    notes: '42 = the widely cited per-line cap for Latin-script captions (YouTube/Netflix guidance, ~21 CPS reading pace). CJK 20 sits mid-window in the 16-21 zh range: the pure width equivalence is 42/2 = 21, pulled down one for readability headroom.'
  },
  reelsBurned: {
    id: 'reelsBurned',
    name: 'Reels / Shorts burned-in',
    format: 'ass',
    maxLineChars: 32,
    cjkMaxLineChars: 16,
    burnIn: true,
    notes: 'Vertical 9:16 safe zones are tighter than 16:9: short-form guidance puts Latin lines at 30-40 chars (below the 42 desktop standard). 32/16 keeps two-line captions in the middle third, clear of platform UI zones.'
  },
  genericSrt: {
    id: 'genericSrt',
    name: 'Generic SRT',
    format: 'srt',
    maxLineChars: 42,
    cjkMaxLineChars: 21,
    notes: 'Fallback for unknown profile ids: the broadcast-standard 42 Latin / 21 CJK caps (the pure 2:1 glyph-width equivalence), safe for any platform.'
  }
};

export const SUBTITLE_PROFILE_IDS = Object.keys(SUBTITLE_PROFILES);

// Profile lookup: known id -> registry entry; blank/absent -> genericSrt
// silently (the default); unknown non-empty id -> genericSrt + a warning
// pushed onto the optional `warnings` array (the codebase's established
// warning-channel pattern, cf. exporter.js colorOf).
export function profileById(id, warnings) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return SUBTITLE_PROFILES.genericSrt;
  const p = SUBTITLE_PROFILES[key];
  if (p) return p;
  if (Array.isArray(warnings)) {
    warnings.push(`subtitle profile "${key.slice(0, 40)}" is unknown - using genericSrt`);
  }
  return SUBTITLE_PROFILES.genericSrt;
}

// Per-script line limit for a profile: the CJK limit for text carrying CJK
// code points, the Latin limit otherwise. Junk values fall back sanely
// (genericSrt / 42).
export function profileMaxLineChars(profile, text) {
  const p = profile && typeof profile === 'object' ? profile : SUBTITLE_PROFILES.genericSrt;
  const cjk = Math.floor(Number(p.cjkMaxLineChars));
  if (hasCjk(text) && cjk > 0) return cjk;
  return Math.max(4, Math.floor(Number(p.maxLineChars) || 42));
}

// ---------- profile-aware SRT text generator (Sprint 30A) ----------
// The GUI's existing download path (app.js) calls cuesToSrt/cuesToVtt and is
// OUT of this sprint's write scope, so the profile-aware generator lands here
// as a PURE function the GUI will call once the panel wiring task runs:
//
//   import { cuesToSrtProfiled } from './subtitles.js';
//   const srt = cuesToSrtProfiled(cues, profileId, warnings);
//
// Same sanitizing/sorting/clamping contract as cuesToSrt (shared helpers),
// but every cue line is re-wrapped with breakCjkLine at the profile's
// per-script limit (profileMaxLineChars) with kinsoku enforced. *emphasis*
// markup round-trips. cuesToSrt itself stays byte-identical (golden-pinned).
export function cuesToSrtProfiled(cues, profileId, warnings) {
  const profile = profileById(profileId, warnings);
  const list = (Array.isArray(cues) ? cues : [])
    .map((c) => {
      const text = sanitizeCueText(c && c.text).trim();
      if (!text) return null; // empty / whitespace-only cues are skipped
      const [start, end] = cueWindow(c);
      // per forced line: pick the limit by script, then CJK-wrap
      const wrapped = text.split('\n').flatMap(line => breakCjkLine(line, profileMaxLineChars(profile, line)));
      return { start, end, text: wrapped.join('\n') };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);
  const blocks = list.map((c, i) =>
    `${i + 1}\n${fmtSubTime(c.start, ',')} --> ${fmtSubTime(c.end, ',')}\n${c.text}`);
  if (!blocks.length) return '';
  return blocks.join('\n\n') + '\n';
}

// ---------- profile-aware VTT text generator (Sprint 41, task-80 item 4) ----------
// The VTT twin of cuesToSrtProfiled above (the S41 backlog item: "no profiled
// VTT variant" is now closed). Same contract as BOTH of its plain twins:
// identical sanitizing/sorting/clamping (shared helpers: sanitizeCueText /
// cueWindow / fmtSubTime), every cue line re-wrapped with breakCjkLine at the
// profile's per-script limit (profileMaxLineChars) with kinsoku enforced,
// *emphasis* markup round-trips, and engine warnings (unknown profile id ->
// genericSrt) pushed onto the optional `warnings` array. Only the block shape
// follows the plain generators (cuesToSrt/cuesToVtt): no cue index, '.'
// timestamp separator, WEBVTT header. Empty cue list -> 'WEBVTT\n\n' (the
// cuesToVtt contract), NOT the SRT twin's ''. cuesToVtt itself stays
// byte-identical (golden-pinned in creator.test.mjs). Pure + deterministic.
export function cuesToVttProfiled(cues, profileId, warnings) {
  const profile = profileById(profileId, warnings);
  const list = (Array.isArray(cues) ? cues : [])
    .map((c) => {
      const text = sanitizeCueText(c && c.text).trim();
      if (!text) return null; // empty / whitespace-only cues are skipped
      const [start, end] = cueWindow(c);
      // per forced line: pick the limit by script, then CJK-wrap
      const wrapped = text.split('\n').flatMap(line => breakCjkLine(line, profileMaxLineChars(profile, line)));
      return { start, end, text: wrapped.join('\n') };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);
  const blocks = list.map((c) =>
    `${fmtSubTime(c.start, '.')} --> ${fmtSubTime(c.end, '.')}\n${c.text}`);
  if (!blocks.length) return 'WEBVTT\n\n';
  return 'WEBVTT\n\n' + blocks.join('\n\n') + '\n';
}

// ---------- CJK font fallback stack ----------
// Canonical CJK caption font stack. NO font bundling: shipping a CJK face
// costs megabytes under OFL/proprietary licenses - parked for a later sprint.
// System-detection strategy (documented; detection itself lives outside this
// module):
//   1. ASS burn-in: exporter.js burns CJK events with presets.CJK_FONT_FAMILY
//      (= this stack's first entry, empirically verified: installed as
//      C:\Windows\Fonts\msyh.ttc on the reference Windows machine and
//      resolvable by name through libass's DirectWrite font provider). libass
//      degrades per glyph when the named face is missing, so a machine
//      without YaHei still renders through its own fallback chain.
//   2. drawtext: util.js fontFor routes CJK text to the YaHei font FILE.
//   3. A future font-enumeration pass (main process, out of this sprint's
//      scope) can walk this stack and pick the first INSTALLED face, feeding
//      it to both paths; 'sans-serif' is the CSS/canvas last resort.
export const CJK_FONT_FALLBACK = ['Microsoft YaHei', 'Noto Sans CJK SC', 'SimSun', 'sans-serif'];