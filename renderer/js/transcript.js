// renderer/js/transcript.js - Sprint 21A: Transcript Editing engine (the
// text-based-editing core, research signals N14/N15). Pure ESM: the only
// imports are wordtiming.js (tokenizeCue) and util.js (clamp), both
// dependency-free, so the module runs in the renderer, the headless CLI
// (cli/cli.mjs loads it as transcriptLib) and the hermetic test suite alike.
// No DOM, no node:, no files - every function is pure (inputs never mutated).
//
// FEATURE MAP
//   buildTranscriptModel()   project -> { words, clips, warnings }: the editable
//                            transcript document. Cue words come from cue.words
//                            when present, else tokenizeCue + even distribution
//                            across the cue window (wordtiming.js patterns).
//   deleteWordRange()        inclusive word-index range -> autocut-style clip
//                            cut ops + ripple shifts (speed-aware inPoint math,
//                            min-fragment merge rule). Pure.
//   FILLER_WORDS             built-in en/zh filler lists.
//   normalizeFillerList()    case-insensitive en / exact zh, dedupe, caps.
//   findFillerWords()        transcript match (en = consecutive atoms, zh =
//                            atom substring / single-atom) + PAUSE fallback
//                            (same-cue inter-word silence >= minPauseSec ->
//                            'pause' candidate, confidence 0).
//   planFillerCuts()         fillers -> merged/padded cut regions -> the same
//                            op/shift planner as deleteWordRange.
//   summarizeTranscript()    model counters.
//   S22 GUI session helpers (task-50, appended below): planRemovedClipIds()
//   (model clips the plan carries no ops for = fully consumed -> the store
//   applier deletes them), clampSelectionRange() (drag/shift-click selection
//   normalization) and computeChipWindow() (the virtualized chip-flow window
//   math - N20: 10k-word transcripts scroll without lag).
//   S42 Round-2 session helpers (task-81, appended at the bottom):
//   bulkTimingTargets() (the cues lacking word timings -> the bulk auto-
//   timing target list), runBulkEstimation() (the injected-estimator batch
//   driver: one result object, per-cue failure isolation, cancel, progress)
//   and hitsToCueIndexes() (footageSearch hits -> the highlighted cue
//   positions of the transcript search box).
//
// Clip semantics mirror store.js / autocut.js / multicam.js:
//   clip.start / clip.duration  -> TIMELINE seconds
//   clip.inPoint                -> SOURCE seconds into the media file
//   used source range           -> [inPoint, inPoint + duration * speed]
//   a word at timeline t inside a clip sits at source
//     inPoint + (t - clip.start) * speed   (speed-aware)
//
// ROUNDING: word times are r3 (milliseconds, the wordtiming.js convention);
// plan math rounds to r6 (the autocut.js precedent).
//
// DELETE/PLAN SEMANTICS (documented because they drive every number):
//   - The word range [from, to] inclusive maps to the timeline span
//     [words[from].start, words[to].end]. The span intersects every clip it
//     touches; each intersection is a candidate cut region inside that clip.
//   - min-fragment rule: a kept fragment shorter than minClipSec (default
//     0.35s timeline) is NEVER left behind - the adjacent cut region is
//     extended to swallow it ("merge into the neighbour"). If the extensions
//     consume the whole clip, the clip is REMOVED (it emits no ops; the CLI
//     applier deletes it). autocut's min-fragment rule only ever skips a cut;
//     transcript deletes may legitimately consume a clip entirely.
//   - Ripple: per track, clips that begin after a cut shift left by the
//     timeline seconds removed before them on that track (autocut pattern).
//     Fragments of a cut clip are placed contiguously after the shift; ops
//     carry an explicit start (the multicam fragment convention) so the plan
//     describes the full new geometry. Identity ops cover untouched clips.
//   - Orphan words (clipId null: their midpoint lies outside every clip's
//     timeline span) are still selectable, but deleting them is a no-op with
//     a warning.

import { tokenizeCue } from './wordtiming.js';
import { clamp } from './util.js';

const EPS = 1e-9;
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };
const r6 = (x) => { const r = Math.round(x * 1e6) / 1e6; return r === 0 ? 0 : r; };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function optNum(v, fallback, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, lo, hi);
}

// Default word cap for one transcript document (over-cap truncates + warns).
export const MAX_TRANSCRIPT_WORDS = 20000;

// ---------- built-in filler lists ----------
// The zh list rides BOTH scripts on purpose: filler matching is CONTENT
// matching (the same script-agnostic stance as hasCjk / the CJK caption
// font stack), so a traditional OR a simplified transcript matches the
// built-ins - the UI language itself ships traditional only (zh-TW);
// this list is data, not UI copy.
export const FILLER_WORDS = Object.freeze({
  en: Object.freeze(['um', 'uh', 'er', 'ah', 'like', 'you know', 'i mean', 'sort of']),
  zh: Object.freeze(['嗯', '那個', '那个', '就是', '然後', '然后', '其實', '其实', '所以說', '所以说'])
});

const FILLER_MAX_ENTRIES = 100; // normalized-list cap (untrusted-input policy)
const FILLER_MAX_LEN = 40;      // per-entry cap in code points
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/;

// Language of one normalized filler entry: CJK code points -> zh, else en.
function fillerLang(filler) {
  return CJK_RE.test(String(filler)) ? 'zh' : 'en';
}

// Normalize a raw filler list into matching keys. Accepts an array of strings
// or a comma-separated string. Rules: trim + collapse inner whitespace;
// LOWERCASE (en matching is case-insensitive; a no-op for zh, whose matching
// stays exact - CJK has no case); dedupe (first wins, silent); entries longer
// than FILLER_MAX_LEN code points are dropped with a warning; the list is
// capped at FILLER_MAX_ENTRIES with a warning. Returns { fillers, warnings }.
export function normalizeFillerList(list) {
  const warnings = [];
  const raw = typeof list === 'string' ? list.split(',') : (Array.isArray(list) ? list : []);
  const out = [];
  const seen = new Set();
  let droppedLong = 0;
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const s = entry.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!s) continue;
    if ([...s].length > FILLER_MAX_LEN) { droppedLong++; continue; }
    if (seen.has(s)) continue;
    if (out.length >= FILLER_MAX_ENTRIES) {
      warnings.push(`filler list truncated to ${FILLER_MAX_ENTRIES} entries.`);
      break;
    }
    seen.add(s);
    out.push(s);
  }
  if (droppedLong) {
    warnings.push(`dropped ${droppedLong} filler entr${droppedLong === 1 ? 'y' : 'ies'} longer than ${FILLER_MAX_LEN} characters.`);
  }
  return { fillers: out, warnings };
}

// The match key of one transcript word: emphasis markup stripped (*...*),
// whitespace collapsed, lowercased (en matching is case-insensitive; zh is
// unaffected by case folding and matches exactly on this key).
function fillerKey(word) {
  return String(word == null ? '' : word).replace(/\*/g, '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// ---------- 1. transcript model ----------
// Build the editable transcript document from a project. PURE: the project is
// never mutated and every returned object is fresh.
//
//   buildTranscriptModel(project, opts = { maxWords: 20000 })
//   -> { words: [{ i, word, start, end, cueIndex, clipId, sourceInPoint }],
//      clips: [{ clipId, trackId, trackIndex, start, duration, speed, inPoint,
//                mediaId, wordRange: [first, last] | null }],
//      warnings: [...] }
//
//   - Cues are processed in timeline order (sorted by start, then id, then
//     original index); cueIndex is the position in that sorted list.
//   - A cue with usable cue.words entries (finite times, end > start) uses
//     them verbatim (r3-rounded); a cue without them falls back to
//     tokenizeCue() atoms distributed EVENLY across [cue.start, cue.end] (the
//     last word ends exactly at cue.end). No min-span guard here: these are
//     document positions, not acoustic estimates.
//   - Word -> clip mapping: the word's MIDPOINT must fall inside the clip's
//     timeline span [start, start + duration] (first match wins in clip sort
//     order, so overlapping clips resolve deterministically). sourceInPoint
//     is the speed-aware source position of the word start, clamped to the
//     clip inPoint. Words whose midpoint lies outside every clip get
//     clipId: null / sourceInPoint: null (ORPHAN - still selectable; deleting
//     them is a no-op with a warning).
//   - clip.wordRange = [first, last] inclusive word indices owned by the
//     clip, null when it owns none. trackIndex is the clip's track position in
//     project.tracks (ripple grouping key; trackId may be null on raw input).
//   - Clips are sorted by (start, trackIndex, clip order). The maxWords cap
//     (default MAX_TRANSCRIPT_WORDS) truncates the timeline-ordered word list
//     with a warning. Junk cues/clips are skipped with warnings; nothing ever
//     throws.
export function buildTranscriptModel(project, opts = {}) {
  const warnings = [];
  const p = isObj(project) ? project : {};
  let maxWords = MAX_TRANSCRIPT_WORDS;
  if (opts.maxWords !== undefined) {
    const mw = Number(opts.maxWords);
    if (Number.isInteger(mw) && mw > 0) maxWords = mw;
    else warnings.push(`maxWords ${String(opts.maxWords).slice(0, 20)} is not a positive integer; using ${MAX_TRANSCRIPT_WORDS}.`);
  }

  // ---- cues in timeline order ----
  const cues = [];
  const rawCues = Array.isArray(p.subtitles) ? p.subtitles : null;
  if (!rawCues) warnings.push('project has no subtitles array; the transcript is empty.');
  for (let idx = 0; idx < (rawCues || []).length; idx++) {
    const cue = rawCues[idx];
    if (!isObj(cue)) { warnings.push(`subtitle cue #${idx} is not an object; skipped.`); continue; }
    const start = Number(cue.start);
    const end = Number(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
      warnings.push(`subtitle cue ${cue.id || `#${idx}`}: invalid window; skipped.`);
      continue;
    }
    cues.push({ cue, idx, start, end });
  }
  cues.sort((a, b) => (a.start - b.start)
    || (String(a.cue.id) < String(b.cue.id) ? -1 : String(a.cue.id) > String(b.cue.id) ? 1 : 0)
    || (a.idx - b.idx));

  // ---- words (cue.words when present, else tokenizeCue + even distribution) ----
  const flat = []; // { word, start, end, cueIndex } in timeline order
  cues.forEach((c, cueIndex) => {
    const { cue, start, end } = c;
    const spans = [];
    let usedGiven = false;
    if (Array.isArray(cue.words) && cue.words.length) {
      for (const w of cue.words) {
        if (!isObj(w)) continue;
        const word = typeof w.word === 'string' ? w.word : '';
        const ws = Number(w.start);
        const we = Number(w.end);
        if (!word || !Number.isFinite(ws) || !Number.isFinite(we) || !(we > ws)) continue;
        spans.push({ word, start: r3(ws), end: r3(we) });
        usedGiven = true;
      }
    }
    if (!usedGiven) {
      // even distribution across the cue window (wordtiming.js distributeEven
      // pattern, without the acoustic min-span guard)
      const toks = tokenizeCue(cue.text);
      const n = toks.length;
      if (!n) return; // empty cue: contributes nothing (documented pause-fallback note)
      const span = end - start;
      for (let i = 0; i < n; i++) {
        spans.push({
          word: toks[i].word,
          start: r3(start + (i * span) / n),
          end: r3(i === n - 1 ? end : start + ((i + 1) * span) / n)
        });
      }
    }
    for (const sp of spans) flat.push({ ...sp, cueIndex });
  });

  // ---- cap ----
  if (flat.length > maxWords) {
    warnings.push(`transcript truncated to ${maxWords} words (maxWords cap); ${flat.length - maxWords} dropped.`);
    flat.length = maxWords;
  }
  const words = flat.map((w, i) => ({ i, word: w.word, start: w.start, end: w.end, cueIndex: w.cueIndex, clipId: null, sourceInPoint: null }));

  // ---- clips ----
  const clipList = [];
  const tracks = Array.isArray(p.tracks) ? p.tracks : [];
  const seenClipIds = new Set();
  tracks.forEach((t, trackIndex) => {
    if (!isObj(t)) { warnings.push(`track #${trackIndex} is not an object; its clips were skipped.`); return; }
    const tClips = Array.isArray(t.clips) ? t.clips : [];
    tClips.forEach((c, order) => {
      if (!isObj(c)) { warnings.push(`track "${t.id || trackIndex}" has a clip that is not an object; skipped.`); return; }
      const id = typeof c.id === 'string' ? c.id : '';
      if (!id) { warnings.push(`track "${t.id || trackIndex}" has a clip without an id; skipped.`); return; }
      if (seenClipIds.has(id)) { warnings.push(`duplicate clip id "${id}"; first entry kept.`); return; }
      const start = Number(c.start);
      const duration = Number(c.duration);
      if (!Number.isFinite(start) || !Number.isFinite(duration) || !(duration > 0)) {
        warnings.push(`clip ${id}: invalid timing; skipped.`);
        return;
      }
      const speedRaw = Number(c.speed);
      const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
      const inPointRaw = Number(c.inPoint);
      const inPoint = Number.isFinite(inPointRaw) && inPointRaw >= 0 ? inPointRaw : 0;
      seenClipIds.add(id);
      clipList.push({
        clipId: id,
        trackId: typeof t.id === 'string' ? t.id : null,
        trackIndex,
        order,
        start, duration, speed, inPoint,
        mediaId: typeof c.mediaId === 'string' ? c.mediaId : null
      });
    });
  });
  clipList.sort((a, b) => (a.start - b.start) || (a.trackIndex - b.trackIndex) || (a.order - b.order));

  // ---- word -> clip mapping (midpoint rule, first match in sort order) ----
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    for (const c of clipList) {
      if (c.start > mid + EPS) break; // clips sorted by start
      if (mid >= c.start - EPS && mid <= c.start + c.duration + EPS) {
        w.clipId = c.clipId;
        const src = c.inPoint + (w.start - c.start) * c.speed;
        w.sourceInPoint = r3(Math.max(c.inPoint, src));
        break;
      }
    }
    // no match: stays clipId null / sourceInPoint null (orphan)
  }

  // ---- clip wordRange + public shape ----
  const rangeByClip = new Map();
  for (const w of words) {
    if (w.clipId === null) continue;
    if (!rangeByClip.has(w.clipId)) rangeByClip.set(w.clipId, [w.i, w.i]);
    else {
      const r = rangeByClip.get(w.clipId);
      if (w.i < r[0]) r[0] = w.i;
      if (w.i > r[1]) r[1] = w.i;
    }
  }
  const clips = clipList.map(c => ({
    clipId: c.clipId,
    trackId: c.trackId,
    trackIndex: c.trackIndex,
    start: c.start,
    duration: c.duration,
    speed: c.speed,
    inPoint: c.inPoint,
    mediaId: c.mediaId,
    wordRange: rangeByClip.has(c.clipId) ? [rangeByClip.get(c.clipId)[0], rangeByClip.get(c.clipId)[1]] : null
  }));
  return { words, clips, warnings };
}

// ---------- 2. the span planner (shared by deleteWordRange + planFillerCuts) ----------
// Normalize model clips into safe records, grouped per track. Returns null-ish
// (empty list) for junk clips (warned when asked).
function clipRecords(modelClips, warnings) {
  const out = [];
  for (const c of Array.isArray(modelClips) ? modelClips : []) {
    if (!isObj(c) || typeof c.clipId !== 'string' || !c.clipId) continue;
    const start = Number(c.start);
    const duration = Number(c.duration);
    if (!Number.isFinite(start) || !Number.isFinite(duration) || !(duration > 0)) {
      if (warnings) warnings.push(`clip ${c.clipId}: invalid timing; skipped.`);
      continue;
    }
    const speedRaw = Number(c.speed);
    const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
    const inPointRaw = Number(c.inPoint);
    const inPoint = Number.isFinite(inPointRaw) && inPointRaw >= 0 ? inPointRaw : 0;
    out.push({
      clipId: c.clipId,
      trackKey: Number.isInteger(c.trackIndex) ? `ti:${c.trackIndex}` : `id:${c.trackId == null ? '' : c.trackId}`,
      start, duration, speed, inPoint
    });
  }
  return out;
}

// Plan cut regions over a set of DISJOINT timeline spans. This is the shared
// core of deleteWordRange (one span from the word range) and planFillerCuts
// (merged + padded filler regions). autocut/flatten semantics per clip:
// intersect the spans with the clip's timeline span, apply the min-fragment
// merge rule (extend a cut to swallow a too-small kept fragment; a fully
// consumed clip is REMOVED and emits no ops), emit kept fragments as ops with
// explicit starts (contiguous after the track ripple), and shift clips that
// begin after a cut on their track. PURE.
function planSpansCuts(model, spans, opts = {}) {
  const warnings = [];
  const minClipSec = optNum(opts.minClipSec, 0.35, 0, 1e6);
  const records = clipRecords(model && model.clips, warnings);
  const ops = [];
  const shifts = [];
  let removedSec = 0;
  let cutCount = 0;

  // valid spans only, sorted + merged (overlap/touching)
  const valid = (Array.isArray(spans) ? spans : [])
    .filter(s => isObj(s) && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)) && Number(s.end) > Number(s.start))
    .map(s => ({ start: Number(s.start), end: Number(s.end) }))
    .sort((a, b) => (a.start - b.start) || (a.end - b.end));
  const merged = [];
  for (const s of valid) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end + EPS) last.end = Math.max(last.end, s.end);
    else merged.push({ ...s });
  }

  // "covers no clip" warnings (per merged region, before any cutting)
  for (const s of merged) {
    const covered = records.some(c => c.start < s.end - EPS && c.start + c.duration > s.start + EPS);
    if (!covered) warnings.push(`cut region [${r3(s.start)}, ${r3(s.end)}]s covers no clip; skipped.`);
  }

  const byTrack = new Map();
  for (const c of records) {
    if (!byTrack.has(c.trackKey)) byTrack.set(c.trackKey, []);
    byTrack.get(c.trackKey).push(c);
  }

  for (const trackClips of byTrack.values()) {
    trackClips.sort((a, b) => (a.start - b.start) || (String(a.clipId) < String(b.clipId) ? -1 : String(a.clipId) > String(b.clipId) ? 1 : 0));
    let removedBefore = 0; // timeline seconds removed by earlier clips on this track
    for (const c of trackClips) {
      const cs = c.start;
      const ce = cs + c.duration;
      // intersect the spans with this clip's timeline span
      const inter = [];
      for (const s of merged) {
        if (s.end <= cs + EPS || s.start >= ce - EPS) continue;
        inter.push({ start: Math.max(s.start, cs), end: Math.min(s.end, ce) });
      }
      if (!inter.length) {
        // untouched clip: identity op at its (possibly rippled) placement;
        // a clip that begins after earlier cuts on its track also shifts
        if (removedBefore > EPS) shifts.push({ clipId: c.clipId, start: r6(cs - removedBefore) });
        ops.push({ clipId: c.clipId, start: r6(cs - removedBefore), inPoint: r6(c.inPoint), duration: r6(c.duration) });
        continue;
      }
      // min-fragment merge rule: a kept fragment shorter than minClipSec is
      // never left behind - extend the adjacent cut region to swallow it.
      const cuts = [];
      let cursor = cs;
      for (const cnd of inter) {
        let s = cnd.start;
        if (s - cursor < minClipSec - EPS) {
          // a REAL (non-degenerate) fragment is being swallowed - surface it
          if (cnd.start > cursor + EPS) {
            warnings.push(`clip ${c.clipId}: fragment [${r3(cursor)}, ${r3(cnd.start)}]s is shorter than minClipSec ${minClipSec}s; merged into the cut region.`);
          }
          s = cursor;
        }
        cuts.push({ start: s, end: cnd.end });
        cursor = cnd.end;
      }
      if (ce - cursor < minClipSec - EPS) {
        if (cursor < ce - EPS) {
          warnings.push(`clip ${c.clipId}: tail fragment [${r3(cursor)}, ${r3(ce)}]s is shorter than minClipSec ${minClipSec}s; merged into the cut region.`);
        }
        cuts[cuts.length - 1].end = ce;
      }

      // kept fragments in SOURCE seconds; timeline values via /speed
      const srcEnd = c.inPoint + c.duration * c.speed;
      const fragments = [];
      let srcCursor = c.inPoint;
      let removedTimeline = 0;
      for (const cut of cuts) {
        const cutSrc = c.inPoint + (cut.start - cs) * c.speed;
        const cutEndSrc = c.inPoint + (cut.end - cs) * c.speed;
        if (cutSrc > srcCursor + EPS) fragments.push({ start: srcCursor, end: cutSrc });
        removedTimeline += cut.end - cut.start;
        srcCursor = cutEndSrc;
      }
      if (srcEnd > srcCursor + EPS) fragments.push({ start: srcCursor, end: srcEnd });

      if (!fragments.length) {
        // fully consumed by the cuts: the clip is REMOVED (no ops; the CLI
        // applier deletes it). Its whole duration ripples the track.
        warnings.push(`clip ${c.clipId}: the cut covers the whole clip; it will be removed from the timeline.`);
        cutCount += cuts.length;
        removedSec += removedTimeline;
        removedBefore += c.duration;
        continue;
      }

      // ops: fragments placed contiguously after the track ripple
      let placed = cs - removedBefore;
      for (const f of fragments) {
        const d = (f.end - f.start) / c.speed;
        ops.push({ clipId: c.clipId, start: r6(placed), inPoint: r6(f.start), duration: r6(d) });
        placed += d;
      }
      // ripple: this clip begins after earlier cuts on its track
      if (removedBefore > EPS) shifts.push({ clipId: c.clipId, start: r6(cs - removedBefore) });
      cutCount += cuts.length;
      removedSec += removedTimeline;
      removedBefore += removedTimeline;
    }
  }

  return { ops, shifts, removedSec: r6(removedSec), cutCount, warnings };
}

// ---------- 3. deleteWordRange ----------
// Inclusive word-index range [from, to] -> timeline span -> the shared span
// planner. from/to are indices into model.words (0-based). Junk/out-of-range
// indices warn and clamp; a range covering only orphan words (clipId null) is
// a documented no-op with a warning. PURE: the model is never mutated.
//
//   deleteWordRange(model, { from, to }, opts = { minClipSec: 0.35 })
//   -> { ops: [{ clipId, start, inPoint, duration }], shifts: [{ clipId, start }],
//      cutCount, removedSec, warnings }
export function deleteWordRange(model, range, opts = {}) {
  const warnings = [];
  const words = model && Array.isArray(model.words) ? model.words : [];
  const empty = { ops: [], shifts: [], cutCount: 0, removedSec: 0, warnings };
  if (!words.length) {
    warnings.push('deleteWordRange: the transcript model has no words; nothing deleted.');
    return empty;
  }
  if (!isObj(range) || !Number.isInteger(range.from) || !Number.isInteger(range.to)) {
    warnings.push(`deleteWordRange: from/to must be integers (got ${range && String(range.from).slice(0, 12)} / ${range && String(range.to).slice(0, 12)}); nothing deleted.`);
    return empty;
  }
  let from = range.from;
  let to = range.to;
  if (from > to) {
    warnings.push(`deleteWordRange: from (${from}) is after to (${to}); swapped.`);
    const t = from; from = to; to = t;
  }
  const last = words.length - 1;
  if (from < 0 || to > last) {
    const cf = clamp(from, 0, last);
    const ct = clamp(to, 0, last);
    warnings.push(`deleteWordRange: range [${from}, ${to}] clamped to [${cf}, ${ct}].`);
    from = cf; to = ct;
  }
  if (from > to) {
    warnings.push('deleteWordRange: the range is empty after clamping; nothing deleted.');
    return empty;
  }
  const orphanOnly = words.slice(from, to + 1).every(w => w.clipId === null || w.clipId === undefined);
  if (orphanOnly) {
    warnings.push(`deleteWordRange: word range [${from}, ${to}] covers only orphan words (outside every clip); deletion is a no-op.`);
  }
  const spanStart = words[from].start;
  const spanEnd = words[to].end;
  if (!(Number(spanEnd) > Number(spanStart))) {
    warnings.push(`deleteWordRange: word range [${from}, ${to}] covers no timeline span; nothing deleted.`);
    return empty;
  }
  const plan = planSpansCuts(model, [{ start: Number(spanStart), end: Number(spanEnd) }], opts);
  return { ops: plan.ops, shifts: plan.shifts, cutCount: plan.cutCount, removedSec: plan.removedSec, warnings: [...warnings, ...plan.warnings] };
}

// ---------- 4. filler detection ----------
// Match fillers against the transcript words. PURE.
//
//   findFillerWords(model, { fillers, langs, opts = { minPauseSec: 0.4 } })
//   -> [{ from, to, filler, start, end, confidence }]
//
//   - fillers: raw or normalized list (normalizeFillerList is applied
//     internally, so duplicates/case/over-length entries are repaired first).
//   - langs: optional language filter, e.g. ['en'] or ['zh'] (fillers of the
//     other language are ignored). Default: both.
//   - en matching: a single-atom filler matches one word atom (key equality,
//     case-insensitive); a multi-word filler matches a CONSECUTIVE atom run
//     (an emphasized atom whose plain text equals the whole phrase also
//     matches). Greedy left-to-right, first filler in list order wins,
//     matches never overlap. confidence 1.
//   - zh matching: EXACT atom match or substring WITHIN one atom (CJK text
//     often has no spaces, so one atom can carry a whole clause; the cut
//     removes the whole atom - documented aggressive rule). confidence 1.
//   - PAUSE fallback: a gap between two CONSECUTIVE words of the SAME cue
//     (words[i+1].start - words[i].end >= minPauseSec) is a 'pause' candidate
//     spanning the gap, confidence 0 (timing-based, not lexical). This is the
//     fallback signal for cues whose words carry no lexical filler - including
//     cues without real word timings (even-distribution fallback). Cues that
//     contribute no words at all produce no candidates (there is no internal
//     structure to measure); from/to BRACKET the gap (the cut region comes
//     from start/end).
//   - Results are sorted by (start, end, from, to): deterministic.
export function findFillerWords(model, args = {}) {
  const words = model && Array.isArray(model.words) ? model.words : [];
  const norm = normalizeFillerList(args.fillers);
  let fillers = norm.fillers;
  const langs = Array.isArray(args.langs) ? args.langs.map(l => String(l).toLowerCase()) : null;
  if (langs) fillers = fillers.filter(f => langs.includes(fillerLang(f)));
  const minPauseSec = optNum(isObj(args.opts) ? args.opts.minPauseSec : undefined, 0.4, 0, 1e6);

  const out = [];
  // lexical matching (greedy left-to-right, non-overlapping)
  const keys = words.map(w => fillerKey(w.word));
  let i = 0;
  while (i < words.length) {
    let matched = null;
    for (const f of fillers) {
      if (fillerLang(f) === 'en') {
        const atoms = f.split(' ');
        if (atoms.length === 1) {
          if (keys[i] === f) { matched = { from: i, to: i, filler: f }; break; }
        } else {
          // one atom carrying the whole phrase (emphasized markup, e.g. *you know*)
          if (keys[i] === f) { matched = { from: i, to: i, filler: f }; break; }
          // consecutive-atom run
          if (i + atoms.length <= words.length) {
            let ok = true;
            for (let k = 0; k < atoms.length; k++) {
              if (keys[i + k] !== atoms[k]) { ok = false; break; }
            }
            if (ok) { matched = { from: i, to: i + atoms.length - 1, filler: f }; break; }
          }
        }
      } else {
        const k = keys[i];
        if (k && (k === f || k.includes(f))) { matched = { from: i, to: i, filler: f }; break; }
      }
    }
    if (matched) {
      out.push({
        from: matched.from, to: matched.to, filler: matched.filler,
        start: words[matched.from].start, end: words[matched.to].end, confidence: 1
      });
      i = matched.to + 1;
    } else {
      i++;
    }
  }
  // pause fallback: same-cue inter-word gaps >= minPauseSec
  for (let j = 0; j + 1 < words.length; j++) {
    const a = words[j];
    const b = words[j + 1];
    if (!isObj(a) || !isObj(b)) continue;
    if (a.cueIndex !== b.cueIndex) continue; // gaps are measured INSIDE a cue
    const gap = Number(b.start) - Number(a.end);
    if (gap >= minPauseSec - EPS) {
      out.push({ from: j, to: j + 1, filler: 'pause', start: a.end, end: b.start, confidence: 0 });
    }
  }
  out.sort((x, y) => (x.start - y.start) || (x.end - y.end) || (x.from - y.from) || (x.to - y.to));
  return out;
}

// ---------- 5. filler cut planning ----------
// Fillers -> cut regions -> the shared span planner. PURE.
//
//   planFillerCuts(model, fillers, opts = { minGapSec: 0.15, padSec: 0.05,
//                                           minClipSec: 0.35, minPauseSec: 0.4 })
//   -> { ops, shifts, removedSec, cutCount, warnings }
//
//   - findFillerWords runs first (minPauseSec passes through so the CLI's
//     --min-pause reaches both detection and planning).
//   - Adjacent filler regions closer than minGapSec (or overlapping) MERGE
//     into one region.
//   - Each region is then padded by padSec on both sides, clamped to its
//     neighbours (padded regions never reach into each other) and to 0.
//     Regions the clamping makes touch merge again.
//   - The merged+padded regions go through the shared planner: min-fragment
//     merge rule (extend a cut to swallow a too-small fragment), whole-clip
//     removal with a warning, ripple shifts. A region that covers no clip is
//     skipped with a warning. Deterministic.
export function planFillerCuts(model, fillers, opts = {}) {
  const minGapSec = optNum(opts.minGapSec, 0.15, 0, 1e6);
  const padSec = optNum(opts.padSec, 0.05, 0, 1e6);
  const minPauseSec = optNum(opts.minPauseSec, 0.4, 0, 1e6);
  const found = findFillerWords(model, { fillers, opts: { minPauseSec } });

  // regions from the detections, merged when closer than minGapSec
  const regions = found.map(f => ({ start: Number(f.start), end: Number(f.end) }))
    .filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => (a.start - b.start) || (a.end - b.end));
  const merged = [];
  for (const r of regions) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < minGapSec - EPS) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  // pad each region, clamped to neighbours and 0
  const padded = merged.map(r => ({ start: Math.max(0, r.start - padSec), end: r.end + padSec }));
  for (let i = 0; i < padded.length; i++) {
    const next = padded[i + 1];
    if (next) padded[i].end = Math.min(padded[i].end, next.start);
    const prev = padded[i - 1];
    if (prev) padded[i].start = Math.max(padded[i].start, prev.end);
  }
  // clamping can make regions touch (gap <= 2 * padSec): merge them again
  const finalRegions = [];
  for (const r of padded) {
    if (!(r.end > r.start)) continue;
    const last = finalRegions[finalRegions.length - 1];
    if (last && r.start <= last.end + EPS) last.end = Math.max(last.end, r.end);
    else finalRegions.push({ ...r });
  }

  const plan = planSpansCuts(model, finalRegions, opts);
  return { ops: plan.ops, shifts: plan.shifts, removedSec: plan.removedSec, cutCount: plan.cutCount, warnings: plan.warnings };
}

// ---------- 6. summary ----------
// { wordCount, cueCount, clipCount } - cueCount counts the cues that
// contributed words (distinct cueIndex values); a cue with no words is not
// counted. fillerCount is included ONLY when fillers are passed (array ->
// its length; anything else -> 0). PURE.
export function summarizeTranscript(model, fillers) {
  const words = model && Array.isArray(model.words) ? model.words : [];
  const clips = model && Array.isArray(model.clips) ? model.clips : [];
  const cueIdx = new Set();
  for (const w of words) {
    if (isObj(w) && Number.isInteger(w.cueIndex)) cueIdx.add(w.cueIndex);
  }
  const out = { wordCount: words.length, cueCount: cueIdx.size, clipCount: clips.length };
  if (fillers !== undefined && fillers !== null) {
    out.fillerCount = Array.isArray(fillers) ? fillers.length : 0;
  }
  return out;
}

// =====================================================================
// Sprint 22 (task-50): Transcript Editing GUI session helpers. PURE, DOM-free
// and dependency-free - the panel in app.js drives them, and the hermetic
// test suite pins them. The store applier (store.js applyTranscriptPlan) and
// the virtualized chip renderer consume these; nothing here touches the DOM.
// =====================================================================

// ---------- 7. planRemovedClipIds ----------
// The transcript planner emits an identity op for EVERY clip it knows about
// except the ones the cut regions consume entirely (those emit no ops - see
// planSpansCuts). The CLI applier deletes exactly those clips; the GUI store
// applier takes them as an explicit removedClipIds list. This helper derives
// it: the clipIds of model.clips that the plan carries NO ops for.
//
//   planRemovedClipIds(model, plan) -> [clipId, ...] (model order, deduped)
//
// A plan with ops for every clip yields []. Junk models/plans yield []. PURE.
export function planRemovedClipIds(model, plan) {
  const out = [];
  const seen = new Set();
  const opIds = new Set();
  for (const op of (plan && Array.isArray(plan.ops) ? plan.ops : [])) {
    if (op && typeof op.clipId === 'string' && op.clipId) opIds.add(op.clipId);
  }
  for (const c of (model && Array.isArray(model.clips) ? model.clips : [])) {
    if (!c || typeof c.clipId !== 'string' || !c.clipId) continue;
    if (opIds.has(c.clipId) || seen.has(c.clipId)) continue;
    seen.add(c.clipId);
    out.push(c.clipId);
  }
  return out;
}

// ---------- 8. clampSelectionRange ----------
// Normalize a word-selection range (drag or shift-click) into an inclusive,
// ordered, in-bounds pair. from > to swaps (dragging right-to-left); junk
// inputs fall back to null; bounds are [0, total - 1]. PURE.
//
//   clampSelectionRange(from, to, total) -> { from, to } | null
export function clampSelectionRange(from, to, total) {
  const n = Number(total);
  if (!Number.isInteger(n) || n <= 0) return null;
  let a = Number.isInteger(from) ? from : 0;
  let b = Number.isInteger(to) ? to : a;
  if (a > b) { const t = a; a = b; b = t; }
  a = clamp(a, 0, n - 1);
  b = clamp(b, 0, n - 1);
  return a <= b ? { from: a, to: b } : null;
}

// ---------- 9. computeChipWindow ----------
// Virtualization math for the transcript chip flow (N20: a 10k-word document
// must scroll without lag). The flow renders word chips in a flex-wrap block
// whose height is ESTIMATED as words * pxPerWord, where pxPerWord (average
// chip footprint in px, including wrapping share) is measured from the last
// rendered window by the app and fed back in. This helper turns the scroll
// state into the inclusive word-index window to render plus the geometry the
// app applies:
//
//   computeChipWindow(totalWords, metrics = {
//     pxPerWord,        // measured average px per word (>0); default below
//     viewportHeight,   // scroll viewport height in px (>0); default below
//     scrollTop,        // current scroll offset (clamped >= 0)
//     overscanWords     // extra words rendered above/below (>=0 integer)
//   })
//   -> { from, to, offsetTop, totalHeight }
//
//   - from/to: inclusive word indices to render (0/-1 when the document is
//     empty); always a valid, non-inverted window when totalWords > 0.
//   - offsetTop: the window's top offset inside the full-height canvas
//     (= from * pxPerWord), so the rendered chips stay under the cursor.
//   - totalHeight: the canvas height (the scrollable extent).
//   Junk metrics fall back to CHIP_WINDOW_DEFAULTS; nothing ever throws. PURE.
export const CHIP_WINDOW_DEFAULTS = Object.freeze({
  pxPerWord: 44,
  viewportHeight: 320,
  overscanWords: 120
});

export function computeChipWindow(totalWords, metrics = {}) {
  const total = Number.isInteger(totalWords) && totalWords > 0 ? totalWords : 0;
  if (!total) return { from: 0, to: -1, offsetTop: 0, totalHeight: 0 };
  const m = isObj(metrics) ? metrics : {};
  const pxPerWord = Number.isFinite(Number(m.pxPerWord)) && Number(m.pxPerWord) > 0
    ? Number(m.pxPerWord) : CHIP_WINDOW_DEFAULTS.pxPerWord;
  const viewportHeight = Number.isFinite(Number(m.viewportHeight)) && Number(m.viewportHeight) > 0
    ? Number(m.viewportHeight) : CHIP_WINDOW_DEFAULTS.viewportHeight;
  const overscan = Number.isInteger(m.overscanWords) && m.overscanWords >= 0
    ? m.overscanWords : CHIP_WINDOW_DEFAULTS.overscanWords;
  const scrollTop = Number.isFinite(Number(m.scrollTop)) && Number(m.scrollTop) > 0
    ? Number(m.scrollTop) : 0;
  const totalHeight = total * pxPerWord;
  const visibleStart = scrollTop / pxPerWord;
  const visibleEnd = (scrollTop + viewportHeight) / pxPerWord;
  let from = Math.floor(visibleStart) - overscan;
  let to = Math.ceil(visibleEnd) + overscan;
  from = clamp(from, 0, total - 1);
  to = clamp(to, 0, total - 1);
  if (to < from) to = from; // never invert (overscan 0 + edge scroll positions)
  return { from, to, offsetTop: from * pxPerWord, totalHeight };
}

// =====================================================================
// Sprint 42 (task-81): Transcript Round 2 - pure GUI session helpers,
// appended below. Same policy as the S22 block: PURE, DOM-free, the panel
// in app.js drives them and the hermetic test suite pins them. Nothing here
// touches the DOM, files or the store - the async bulk driver takes the PCM
// estimation step as an INJECTED callback (the getWordAudio path lives in
// app.js), so the batch semantics (shape, failure isolation, cancel, one
// result object) are testable without a decoder.
// =====================================================================

// ---------- 10. bulkTimingTargets ----------
// The S42 bulk auto-timing target list: every cue that LACKS usable word
// timings and carries speakable text. A cue is a target when
//   - it is a valid cue (object, finite window with end > start - the
//     buildTranscriptModel reader rules; junk is skipped with a warning), AND
//   - tokenizeCue(cue.text) yields at least one atom (a wordless cue has
//     nothing to time and is NOT a target - it stays wordless), AND
//   - it carries no usable cue.words entry (absent, empty, or every entry
//     invalid: non-object / empty word / non-finite or inverted times - the
//     same validity rule buildTranscriptModel applies). A cue with at least
//     one valid word entry is LEFT ALONE (the bulk pass never re-times).
// Targets come back in TIMELINE order - the same sort buildTranscriptModel
// and footageSearch.buildSearchIndex share (start, String(id), original
// index) - so the GUI's progress counter and the applied patches follow the
// document order. PURE: the project is never mutated; targets carry the
// tokenizeCue() atoms so the caller estimates without re-tokenizing.
//
//   bulkTimingTargets(project)
//   -> { targets: [{ id, index, text, start, end, tokens }], warnings }
//
//   id    = cue.id verbatim (the patch applier looks cues up by it),
//   index = the cue's position in project.subtitles (original order).
export function bulkTimingTargets(project) {
  const warnings = [];
  const p = isObj(project) ? project : {};
  const rawCues = Array.isArray(p.subtitles) ? p.subtitles : null;
  if (!rawCues) {
    warnings.push('project has no subtitles array; nothing to estimate.');
    return { targets: [], warnings };
  }
  const valid = [];
  for (let idx = 0; idx < rawCues.length; idx++) {
    const cue = rawCues[idx];
    if (!isObj(cue)) { warnings.push(`subtitle cue #${idx} is not an object; skipped.`); continue; }
    const start = Number(cue.start);
    const end = Number(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
      warnings.push(`subtitle cue ${cue.id || `#${idx}`}: invalid window; skipped.`);
      continue;
    }
    const tokens = tokenizeCue(cue.text);
    if (!tokens.length) continue; // wordless cue: nothing to time (documented)
    let hasUsableWords = false;
    if (Array.isArray(cue.words) && cue.words.length) {
      for (const w of cue.words) {
        if (!isObj(w)) continue;
        const word = typeof w.word === 'string' ? w.word : '';
        const ws = Number(w.start);
        const we = Number(w.end);
        if (word && Number.isFinite(ws) && Number.isFinite(we) && we > ws) { hasUsableWords = true; break; }
      }
    }
    if (hasUsableWords) continue; // already timed: the bulk pass never re-times
    valid.push({ cue, idx, start, end, tokens });
  }
  valid.sort((a, b) => (a.start - b.start)
    || (String(a.cue.id) < String(b.cue.id) ? -1 : String(a.cue.id) > String(b.cue.id) ? 1 : 0)
    || (a.idx - b.idx));
  const targets = valid.map(v => ({
    id: v.cue.id,
    index: v.idx,
    text: typeof v.cue.text === 'string' ? v.cue.text : '',
    start: v.start,
    end: v.end,
    tokens: v.tokens
  }));
  return { targets, warnings };
}

// ---------- 11. runBulkEstimation ----------
// The S42 batch driver: runs the injected per-cue estimator over the target
// list and collects ONE result object. The GUI applies result.patches under
// a SINGLE pushHistory (the timeAllCues bulk precedent), so the whole batch
// is one undo step by construction - this driver never touches the store.
//
//   runBulkEstimation(targets, estimateOne, hooks = { onProgress, isCancelled })
//   -> Promise<{ patches, timed, failed, failedIds, cancelled, done, total, warnings }>
//
//   - estimateOne(target) -> the word spans for the cue: a non-empty array
//     of { word, start, end } is a TIMED cue; null/undefined/empty/throwing
//     is a FAILURE (warned, skipped - a single bad cue NEVER aborts the
//     batch; the estimator may be async).
//   - hooks.onProgress(done, total, target): called once up front with
//     done = 0, then after EVERY target (success or failure) with the
//     completed count - the GUI paints "n/m" and yields to the event loop
//     after each call so the progress UI stays live between decodes.
//   - hooks.isCancelled() -> true: checked BEFORE each target; the batch
//     stops at the next boundary and result.cancelled flips. Patches
//     collected so far are KEPT (the GUI decides: partial results still
//     apply as the one history step).
//   - Warnings use the house cue-id wording; the result is deterministic
//     (target order in, patch order out). Junk targets (non-objects) are
//     skipped without counting.
export async function runBulkEstimation(targets, estimateOne, hooks = {}) {
  const list = (Array.isArray(targets) ? targets : []).filter(isObj);
  const h = isObj(hooks) ? hooks : {};
  const total = list.length;
  const patches = [];
  const failedIds = [];
  const warnings = [];
  let failed = 0;
  let cancelled = false;
  if (typeof h.onProgress === 'function') {
    try { h.onProgress(0, total, null); } catch (e) { /* progress is cosmetic */ }
  }
  for (let i = 0; i < total; i++) {
    if (typeof h.isCancelled === 'function' && h.isCancelled() === true) {
      cancelled = true;
      break;
    }
    const target = list[i];
    let words = null;
    try {
      const out = typeof estimateOne === 'function' ? await estimateOne(target) : null;
      if (Array.isArray(out) && out.length) words = out;
    } catch (e) {
      words = null; // a throwing cue is a failure, never a batch abort
    }
    if (words) patches.push({ id: target.id, words });
    else {
      failed++;
      failedIds.push(target.id);
      const label = target.id == null || target.id === '' ? `#${target.index}` : target.id;
      warnings.push(`cue ${label}: estimation failed; skipped.`);
    }
    if (typeof h.onProgress === 'function') {
      try { h.onProgress(i + 1, total, target); } catch (e) { /* cosmetic */ }
      // yield between cues so the progress UI can paint (and a cancel click
      // can land) - tests pass no onProgress and never pay the tick
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  return {
    patches,
    timed: patches.length,
    failed,
    failedIds,
    cancelled,
    done: patches.length + failed,
    total,
    warnings
  };
}

// ---------- 12. hitsToCueIndexes ----------
// The S42 transcript-search bridge: footageSearch.querySearch hits -> the
// sorted cue positions (cueIndex values) the Transcript panel highlights.
// The sort is the ONE convention buildTranscriptModel, buildSearchIndex and
// querySearch share (start, String(id), original index), so the returned
// positions line up with model.words[].cueIndex AND the search index's own
// cueIndex semantics.
//
// Mapping per hit: the cue whose timeline window [start, end] contains
// hit.time (the anchor word's START - estimated and given words both live
// inside the cue window in practice). Junk hits (non-objects, non-finite
// time) are skipped; a hit that lands in NO window falls back to a TEXT
// match (hit.text === cue.text) - given cue.words can in theory carry times
// outside the cue window - and an unmatchable hit counts as unmatched.
//
//   hitsToCueIndexes(hits, project)
//   -> { cueIndexes: number[] (sorted, deduped), unmatched: number }
//
// PURE; a project without a subtitles array matches nothing. Junk hits and
// a junk project degrade safely (never throws).
export function hitsToCueIndexes(hits, project) {
  const p = isObj(project) ? project : {};
  const rawCues = Array.isArray(p.subtitles) ? p.subtitles : [];
  const cues = [];
  for (let idx = 0; idx < rawCues.length; idx++) {
    const cue = rawCues[idx];
    if (!isObj(cue)) continue;
    const start = Number(cue.start);
    const end = Number(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) continue;
    cues.push({ cue, idx, start, end });
  }
  cues.sort((a, b) => (a.start - b.start)
    || (String(a.cue.id) < String(b.cue.id) ? -1 : String(a.cue.id) > String(b.cue.id) ? 1 : 0)
    || (a.idx - b.idx));
  const seen = new Set();
  let unmatched = 0;
  for (const hit of (Array.isArray(hits) ? hits : [])) {
    if (!isObj(hit)) { unmatched++; continue; }
    const time = Number(hit.time);
    if (!Number.isFinite(time)) { unmatched++; continue; }
    let position = -1;
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (time >= c.start - EPS && time <= c.end + EPS) { position = i; break; }
    }
    if (position < 0 && typeof hit.text === 'string') {
      // text fallback: the anchor time landed outside every window (given
      // words with out-of-window times) - match the cue by its caption text
      for (let i = 0; i < cues.length; i++) {
        if (cues[i].cue.text === hit.text) { position = i; break; }
      }
    }
    if (position < 0) { unmatched++; continue; }
    seen.add(position);
  }
  return { cueIndexes: [...seen].sort((a, b) => a - b), unmatched };
}