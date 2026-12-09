// wordtiming.js - Sprint 11A: word-level caption timing WITHOUT cloud ASR.
// Pure ESM (no DOM, no node: imports) so it runs in the renderer, the headless
// CLI and the hermetic test suite alike. Local-first strategy:
//   1. tokenizeCue()          - split cue text into word atoms that keep
//                               *emphasis* markup pairs intact;
//   2. estimateWordTimings()  - envelope-estimated timings from decoded PCM
//                               (beat.js energyEnvelope): active speech regions
//                               carry the words, character counts weight the
//                               split, silence between bursts is respected;
//   3. alignWordTimings()     - snap tokens onto an EXTERNAL word-timing list
//                               (e.g. an imported whisper-style JSON);
//   4. parseWordTimings()     - tolerant whisper-style JSON reader.
//
// Timing convention: cue.start / cue.end and every returned start/end are
// TIMELINE seconds (the same base the store, exporter and preview use).
// estimateWordTimings() expects `samples` to be the PCM window that covers
// exactly the cue window: sample i maps to cueStart + i / sampleRate. The
// caller slices/decodes that window; this module never touches files.

import { parseEmphasis } from './subtitles.js';
import { energyEnvelope } from './beat.js';
import { clamp } from './util.js';

// beat.js frame defaults, mirrored locally so region edges can be converted
// back to seconds (energyEnvelope reports frameRate = sampleRate / hop only).
const FRAME_SIZE = 1024;
const HOP_SIZE = 512;

// Output times are rounded to milliseconds (r3) like the rest of the engine
// (autocut.js plans at r6; caption timings only ever feed ms-precision UI/ASS).
const r3 = (x) => Math.round(x * 1000) / 1000;

function optNum(v, fallback, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, lo, hi);
}

// ---------- 1. tokenization ----------
// Word atoms for timing + layout. An emphasized span stays ONE atom even when
// it holds several words ("*content creators*" is a single spoken unit, exactly
// like splitCuePunchy's fragment rule), so markup pairs can never be torn
// apart by the splitter. weight = plain code-point count (min 1), the same
// emoji-safe measure wrapSubRuns uses.
//
//   tokenizeCue('say *hi* there 👋')
//   -> [{ word: 'say', plain: 'say', emphasized: false, weight: 3 },
//       { word: '*hi*', plain: 'hi', emphasized: true, weight: 2 },
//       { word: 'there', plain: 'there', emphasized: false, weight: 5 },
//       { word: '\u{1F44B}', plain: '\u{1F44B}', emphasized: false, weight: 1 }]
export function tokenizeCue(text) {
  const s = String(text == null ? '' : text);
  const out = [];
  for (const run of parseEmphasis(s)) {
    const t = typeof run.text === 'string' ? run.text : '';
    if (!t) continue;
    if (run.emphasized) {
      // markup pairs stay ONE atom: display text keeps the asterisks
      const plain = t;
      out.push({ word: `*${plain}*`, plain, emphasized: true, weight: Math.max(1, [...plain].length) });
      continue;
    }
    // plain run: whitespace (incl. explicit newlines) separates atoms
    for (const tok of t.split(/\s+/)) {
      if (!tok) continue;
      out.push({ word: tok, plain: tok, emphasized: false, weight: Math.max(1, [...tok].length) });
    }
  }
  return out;
}

// Normalize a "words" argument into { display, weight } atoms. Accepts:
//   - plain strings,
//   - tokenizeCue() atoms ({ word, plain }),
//   - { word } objects (external-timing shape).
// Junk entries are skipped; an empty result means "nothing to time".
function normalizeWordList(words) {
  if (!Array.isArray(words)) return [];
  const out = [];
  for (const w of words) {
    let display = null;
    let plain = null;
    if (typeof w === 'string') { display = w; plain = w; }
    else if (w && typeof w === 'object') {
      if (typeof w.word === 'string') display = w.word;
      if (typeof w.plain === 'string') plain = w.plain;
      if (plain == null) plain = display;
    }
    if (display == null || !display.trim()) continue;
    out.push({ display, plain: plain == null ? display : plain, weight: Math.max(1, [...plain].length) });
  }
  return out;
}

// ---------- 2. envelope segmentation ----------
// Active speech regions of the cue window, in seconds relative to winStart.
// Reuses beat.js energyEnvelope (RMS frames + onset flux; only `env` is used
// here). A frame is active when its RMS reaches `threshold` x the window peak;
// consecutive active frames merge into one region (frames overlap because
// hop < frame, so the union is contiguous). Regions shorter than minActiveSec
// are clicks, not speech, and are dropped. Returns [] for silence, an empty or
// unusable window - the caller then falls back to even distribution.
function activeRegions(samples, sampleRate, winStart, winEnd, threshold, minActiveSec) {
  const data = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  const sr = Number(sampleRate);
  if (!data.length || !Number.isFinite(sr) || sr <= 0) return [];
  const { env, frameRate } = energyEnvelope(data, sr, { frameSize: FRAME_SIZE, hopSize: HOP_SIZE });
  if (!Array.isArray(env) || !env.length) return [];
  let peak = 0;
  for (const v of env) if (Number.isFinite(v) && v > peak) peak = v;
  if (!(peak > 0)) return []; // pure silence -> no active region
  const cut = peak * threshold;
  const hopSec = HOP_SIZE / sr;
  const frameSec = FRAME_SIZE / sr;
  const regions = [];
  let runStart = -1;
  let runEnd = -1; // end time of the current active run (exclusive)
  for (let i = 0; i < env.length; i++) {
    const active = Number.isFinite(env[i]) && env[i] >= cut;
    if (active) {
      if (runStart < 0) runStart = i;
      runEnd = (i * hopSec) + frameSec; // frame i covers [i*hop, i*hop+frame)
    } else if (runStart >= 0) {
      regions.push([runStart * hopSec, runEnd]);
      runStart = -1;
      runEnd = -1;
    }
  }
  if (runStart >= 0) regions.push([runStart * hopSec, runEnd]);
  // clip to the cue window, drop click-short regions
  const out = [];
  for (const [a, b] of regions) {
    const s = clamp(a, 0, winEnd - winStart);
    const e = clamp(b, 0, winEnd - winStart);
    if (e - s >= minActiveSec && e > s) out.push({ start: winStart + s, end: winStart + e });
  }
  return out;
}

// Enforce minimum word spans, left to right. Non-overlap is restored by
// pushing starts right; short words are extended to the minimum - the
// extension eats the following pause FIRST, so words stay near their bursts
// and neighbours never shrink below the minimum. The last word is clamped to
// winEnd. When the window is too small for n * min the result is best-effort
// ("where possible"); monotonicity and non-overlap always hold. Deterministic.
function enforceMinSpans(spans, min, winEnd) {
  const n = spans.length;
  if (!(min > 0) || !n) return;
  let cursor = -Infinity;
  for (let i = 0; i < n; i++) {
    const sp = spans[i];
    if (sp.start < cursor) sp.start = cursor;
    if (sp.end - sp.start < min) sp.end = sp.start + min;
    if (sp.end > winEnd) sp.end = winEnd;
    if (sp.end < sp.start) sp.end = sp.start; // pathological floor: no inversion
    cursor = sp.end;
  }
}

// Even distribution fallback: words evenly spaced across [winStart, winEnd]
// (the last word always ends exactly at winEnd). Same min-span guard.
function distributeEven(list, winStart, winEnd, minWordSec) {
  const n = list.length;
  const span = winEnd - winStart;
  const spans = list.map((w, i) => ({
    word: w.display,
    start: winStart + (i * span) / n,
    end: winStart + ((i + 1) * span) / n
  }));
  spans[n - 1].end = winEnd; // exact anchor (float-sum drift)
  enforceMinSpans(spans, minWordSec, winEnd);
  return spans.map(s => ({ word: s.word, start: r3(s.start), end: r3(s.end) }));
}

// Distribute word spans across the active regions proportional to weight
// (plain character counts). Each word is assigned to the region holding its
// WEIGHT MIDPOINT (region weight capacity is proportional to duration), so a
// word never spans a pause and word boundaries land at proportional points
// inside a region or exactly on a region edge. Inside a region the words fill
// its time proportional to weight. Afterwards the LAST word alone is extended
// to winEnd so caption timing covers the cue (last word ends at the cue end,
// clamped). Deterministic; min-span guard afterwards.
function distributeAcrossRegions(list, regions, winEnd, minWordSec) {
  const n = list.length;
  let totalW = 0;
  for (const w of list) totalW += w.weight;
  let totalA = 0;
  for (const r of regions) totalA += r.end - r.start;
  if (!(totalW > 0) || !(totalA > 0)) return distributeEven(list, regions[0].start, winEnd, minWordSec);
  // cumulative word weights + region weight-space capacities
  const bw = [0];
  let acc = 0;
  for (const w of list) { acc += w.weight; bw.push(acc); }
  const capEnd = [];
  let cum = 0;
  for (const r of regions) {
    cum += ((r.end - r.start) / totalA) * totalW;
    capEnd.push(cum);
  }
  // group consecutive words by their region (midpoints increase, so groups
  // are contiguous runs of words)
  const groups = [];
  for (let i = 0; i < n; i++) {
    const mid = (bw[i] + bw[i + 1]) / 2;
    let r = regions.length - 1;
    for (let k = 0; k < regions.length; k++) {
      if (mid < capEnd[k]) { r = k; break; }
    }
    const g = groups.length ? groups[groups.length - 1] : null;
    if (g && g.region === r) g.words.push(i);
    else groups.push({ region: r, words: [i] });
  }
  // each group fills its region's time proportional to weight; afterwards the
  // LAST word alone is extended to winEnd (caption timing covers the cue)
  const spans = new Array(n);
  for (const g of groups) {
    const reg = regions[g.region];
    const t0 = reg.start;
    const t1 = reg.end;
    let gw = 0;
    for (const i of g.words) gw += list[i].weight;
    let cumW = 0;
    for (const i of g.words) {
      const s = t0 + (cumW / gw) * (t1 - t0);
      cumW += list[i].weight;
      const e = t0 + (cumW / gw) * (t1 - t0);
      spans[i] = { word: list[i].display, start: s, end: e };
    }
  }
  spans[n - 1].end = winEnd; // last word ends at the cue end (clamped)
  enforceMinSpans(spans, minWordSec, winEnd);
  return spans.map(s => ({ word: s.word, start: r3(s.start), end: r3(s.end) }));
}

// Estimate word timings from the cue window's PCM.
//
//   estimateWordTimings({
//     samples,     // Float32Array (or number[]) covering [cueStart, cueEnd]
//     sampleRate,  // Hz of `samples`
//     words,       // strings or tokenizeCue() atoms
//     cueStart, cueEnd,   // timeline seconds of the cue window
//     opts: {
//       activeThreshold, // peak-relative speech gate   (default 0.12)
//       minActiveSec,    // drop active runs shorter    (default 0.08)
//       minWordSec       // minimum word span           (default 0.08)
//     }
//   })
//
// -> [{ word, start, end }] timeline seconds, r3. Guaranteed: monotonic,
// non-overlapping (end[i] <= start[i+1]), inside [cueStart, cueEnd],
// deterministic. Words never span a pause unless the minWordSec guard needs
// the room. No active region (silence / sub-min clicks / no samples) ->
// even distribution across [cueStart, cueEnd]. Invalid window (cueEnd <=
// cueStart) or no usable words -> [] (the caller decides the fallback).
export function estimateWordTimings({ samples, sampleRate, words, cueStart, cueEnd, opts = {} } = {}) {
  const list = normalizeWordList(words);
  if (!list.length) return [];
  const s = Number(cueStart);
  const e = Number(cueEnd);
  if (!Number.isFinite(s) || !Number.isFinite(e) || !(e > s)) return [];
  const o = opts && typeof opts === 'object' ? opts : {};
  const threshold = optNum(o.activeThreshold, 0.12, 0, 1);
  const minActiveSec = optNum(o.minActiveSec, 0.08, 0, 1e6);
  const minWordSec = optNum(o.minWordSec, 0.08, 0, 1e6);
  const regions = activeRegions(samples, sampleRate, s, e, threshold, minActiveSec);
  if (!regions.length) return distributeEven(list, s, e, minWordSec);
  return distributeAcrossRegions(list, regions, e, minWordSec);
}

// ---------- 3. external alignment ----------
// Fill token .start/.end from an external word-timing list (e.g. the output of
// parseWordTimings()). Matching is greedy and IN ORDER: each token takes the
// next external entry whose word equals the token's PLAIN text, case- and
// whitespace-insensitively; external entries that match no token are skipped.
// Unmatched tokens keep undefined timing (the caller decides the fallback -
// e.g. estimateWordTimings or an even split). Tokens are never mutated: a
// shallow copy carrying the timings is returned. Adversarial reorderings can
// leave tokens unmatched by design (greedy, not full edit-distance DP).
export function alignWordTimings(tokens, external) {
  const ext = [];
  if (Array.isArray(external)) {
    for (const w of external) {
      if (!w || typeof w !== 'object') continue;
      const key = typeof w.word === 'string' ? w.word.trim().toLowerCase() : '';
      const start = Number(w.start);
      const end = Number(w.end);
      if (!key || !Number.isFinite(start) || start < 0 || !Number.isFinite(end) || !(end > start)) continue;
      ext.push({ key, start, end });
    }
  }
  const out = [];
  let j = 0;
  for (const tok of Array.isArray(tokens) ? tokens : []) {
    const copy = typeof tok === 'string'
      ? { word: tok, plain: tok }
      : (tok && typeof tok === 'object' ? { ...tok } : { word: String(tok == null ? '' : tok), plain: '' });
    if (typeof copy.plain !== 'string') copy.plain = typeof copy.word === 'string' ? copy.word : '';
    const key = String(copy.plain == null ? '' : copy.plain).trim().toLowerCase();
    // scan forward for the next matching external entry; do NOT consume on a
    // miss (a later token may still need this entry)
    let k = j;
    while (k < ext.length && ext[k].key !== key) k++;
    if (key && k < ext.length) {
      copy.start = ext[k].start;
      copy.end = ext[k].end;
      j = k + 1;
    }
    out.push(copy);
  }
  return out;
}

// ---------- 3b. segment bounds for destructive replacement (Sprint 47) ----------
// The transcript model hands the GUI word spans in TIMELINE seconds already
// (buildTranscriptModel maps cue words onto [cue.start, cue.end] or the cue's
// own word timings - the wordtiming convention documented at the top of this
// file). The destructive overdub flow (store.replaceSegmentWithAudio via the
// app.js transcript action) needs ONE number pair out of an inclusive word
// index range: the segment's [start, end]. This helper is that mapping, with
// the module's junk-tolerant contract:
//   - from/to are inclusive indices; a reversed pair is swapped, out-of-range
//     values clamp to the array (the transcript.js clampSelectionRange spirit);
//   - words without usable finite times (end >= start) are skipped - a range
//     holding some usable words still yields the bounds of those;
//   - the result is r3 (the module's millisecond rounding) and is null when
//     nothing usable remains (empty/junk range, no usable words, or a
//     degenerate end <= start) - the caller decides the fallback (a warn
//     toast; the destructive flow never guesses a window).
// Never mutates `words`. Deterministic.
//
//   wordRangeBounds([{ start: 1.005, end: 1.4 }, { start: 1.4, end: 2.004 }], 0, 1)
//   -> { start: 1.005, end: 2.004 }
export function wordRangeBounds(words, from, to) {
  const list = Array.isArray(words) ? words : [];
  if (!list.length) return null;
  let f = Number(from);
  let t = Number(to);
  if (!Number.isFinite(f) || !Number.isFinite(t)) return null;
  f = Math.round(f);
  t = Math.round(t);
  if (f > t) { const swap = f; f = t; t = swap; } // reversed pair: swap
  f = clamp(f, 0, list.length - 1);
  t = clamp(t, 0, list.length - 1);
  let start = Infinity;
  let end = -Infinity;
  for (let i = f; i <= t; i++) {
    const w = list[i];
    if (!w || typeof w !== 'object') continue;
    const ws = Number(w.start);
    const we = Number(w.end);
    if (!Number.isFinite(ws) || !Number.isFinite(we) || !(we >= ws) || ws < 0) continue;
    if (ws < start) start = ws;
    if (we > end) end = we;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null; // nothing usable
  const out = { start: r3(start), end: r3(end) };
  if (!(out.end > out.start)) return null; // degenerate: no spoken span
  return out;
}

// ---------- 4. whisper-style JSON import ----------
// Accepts the three common shapes:
//   - a bare array            [{ word, start, end }, ...]
//   - { words: [...] }
//   - { alignment: { words: [...] } }
// Entry rules: word must be a non-empty string (trimmed, kept verbatim -
// markup is NOT stripped here), start/end must be finite seconds with
// end > start >= 0. Invalid entries are dropped; if nothing valid survives
// (or the JSON is junk / the shape is unrecognized) the result is null.
// Never throws. Seconds are preserved exactly (no rounding).
export function parseWordTimings(text) {
  let data = text;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (e) { return null; }
  }
  if (data == null || typeof data !== 'object') return null;
  let entries = null;
  if (Array.isArray(data)) entries = data;
  else if (Array.isArray(data.words)) entries = data.words;
  else if (data.alignment && typeof data.alignment === 'object' && Array.isArray(data.alignment.words)) {
    entries = data.alignment.words;
  }
  if (!entries) return null;
  const out = [];
  for (const e of entries) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
    const word = typeof e.word === 'string' ? e.word.trim() : '';
    if (!word) continue;
    const start = Number(e.start);
    const end = Number(e.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (start < 0 || !(end > start)) continue;
    out.push({ word, start, end });
  }
  return out.length ? out : null;
}