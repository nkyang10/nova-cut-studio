// renderer/js/footageSearch.js - Sprint 37A: Spoken-Word Footage Search engine
// (research signal N22: "searching footage by spoken words" is the recognized
// killer workflow - Resolve IntelliSearch, Reelback, ClipCatalog). Pure ESM:
// the only imports are wordtiming.js (tokenizeCue + estimateWordTimings),
// util.js (clamp) and mediaorg.js (tag/keyword normalization + rating), all
// dependency-free, so the module runs in the renderer, the headless CLI
// (cli.mjs loads it as footageLib) and the hermetic test suite alike. No DOM,
// no node:, no files - every function is pure (inputs are never mutated) and
// junk inputs never throw (they warn and degrade, the mediaorg.js policy).
//
// FEATURE MAP
//   buildSearchIndex(project, opts?)   project -> { byMedia: Map, warnings }:
//                                      one word list per media that has cues.
//   querySearch(index, project, query, opts?)
//                                      ranked cue-level hits for a text query.
//   suggestBrollFromQuery(index, mediaList, query, opts?)
//                                      tag/keyword media suggestions for a query.
//
// ---------------------------------------------------------------------------
// 1. buildSearchIndex(project, opts = {})
//   -> { byMedia: Map<mediaId, { words, timed, estimated }>, warnings }
//
//   - Cues are processed in timeline order (sorted by start, then id, then
//     original index - the transcript.js convention); cueIndex is the position
//     in that sorted list. Each cue's words are attributed to the media of the
//     clip containing the CUE MIDPOINT (first match in clip sort order - the
//     transcript.js midpoint rule). Cues whose midpoint falls outside every
//     clip are orphans: they are NOT indexed (one summary warning).
//   - Word source per cue, in priority order:
//       a. cue.words verbatim (whisper-imported word timings, validate.js
//          shape {word, start, end}): invalid entries are skipped; at least
//          one valid entry makes the cue TIMED (times r3-rounded).
//       b. else tokenizeCue(cue.text) + estimateWordTimings(): the cue is
//          ESTIMATED. When opts.samplesByMedia supplies the media's PCM
//          (Map/object mediaId -> { samples, sampleRate }, FULL-FILE samples),
//          the clip's source window for the cue is sliced and the envelope
//          estimator runs on it (speed-aware: sample i maps to cueStart +
//          i / (sampleRate * speed), so sampleRate is passed scaled). Without
//          PCM the estimator's documented no-samples fallback distributes the
//          words EVENLY across [cue.start, cue.end]. Either way the cue is
//          marked estimated (the GUI can offer "import word timings" for
//          better hits).
//   - words entries: { i, word, start, end, cueIndex }. `i` is the GLOBAL word
//     index across the whole index (timeline cue order), `word` is kept
//     VERBATIM (emphasis markup like *hi* survives - matching strips it).
//   - timed/estimated are per-MEDIA booleans: timed = at least one cue used
//     cue.words; estimated = at least one cue used estimation. A mixed media
//     carries both flags (true/true).
//   - Media without cues (or whose cues are all orphans) get NO index entry -
//     the GUI shows guidance there (audio-for-asr + transcript-import).
//   - opts.samplesByMedia is OPTIONAL and never mutated; a junk entry for a
//     media just means "no PCM" (even distribution) with a warning.
// ---------------------------------------------------------------------------
// 2. querySearch(index, project, query, opts = { caseSensitive, wholeWord, maxResults })
//   -> { hits: [{ mediaId, clipId, time, text, context, score }], warnings }
//
//   - Query parsing: whitespace-split into terms, each normalized (emphasis
//     markup stripped, NFD diacritics folded away, trimmed; lowercased unless
//     opts.caseSensitive). Empty/duplicate terms drop; more than
//     MAX_QUERY_TERMS terms truncate with a warning. Junk queries (null,
//     numbers, objects, symbols-only, empty) yield { hits: [], warnings } -
//     never a throw.
//   - Matching per term inside a cue's word run:
//       whole-word  - the word's normalized CORE (letters+digits only, so
//                     punctuation like "world!" and markup never interfere)
//                     equals the term;
//       substring   - the term is contained in the word's normalized text.
//     CJK has no spaces, so one atom can carry a whole clause: substring
//     matching inside the atom IS the zh path (whole-word equality only fires
//     when the atom is exactly the term). Diacritics fold both ways ("café"
//     ~ "cafe") unless caseSensitive is set (case folding off; diacritic
//     folding still applies - the two tolerances are independent).
//   - Multi-term AND: every term must match within the SAME cue. A hit is one
//     such cue. termScore = 2 for a whole-word match, 1 for substring-only;
//     the hit score = SUM of term scores (whole-word hits outrank substring
//     hits, the documented ranking).
//   - Ranking (deterministic chain): score DESC, then anchor time ASC (the
//     "earlier match wins" tiebreak - the anchor is the earliest matched word
//     of the cue), then mediaId ASC, cueIndex ASC, anchor position ASC.
//   - Hit fields: mediaId; clipId = the clip containing the anchor word's
//     midpoint (transcript.js rule, resolved from `project`; null when no
//     clip covers it); time = the anchor word's start (timeline seconds, r3);
//     text = the cue's caption text (project subtitles, same sort as the
//     index; falls back to the joined words); context = a ~12-word snippet
//     around the anchor with every term-matching word wrapped in *asterisks*
//     (plain display text - markup stripped); score as above.
//   - maxResults: default 50, positive integer else default + warning; capped
//     at MAX_RESULTS (500) with a warning. When NO hit survives but every term
//     matched somewhere, one guidance warning explains that the terms live in
//     separate cues (AND is per-cue); terms that matched nothing anywhere get
//     their own warning.
//   - `project` is only read (clip geometry for clipId + cue text). Junk
//     projects degrade safely: clipId null, text from the words.
// ---------------------------------------------------------------------------
// 3. suggestBrollFromQuery(index, mediaList, query, opts = { kinds, limit, indexedOnly })
//   -> { suggestions: [{ id, name, kind, score, matched, indexed }], warnings }
//
//   - store.findMedia-style matching, query-driven: every query term is tested
//     against the media's tags + keywords as WHOLE tokens (case-insensitive -
//     the mediaorg lowercase policy; junk lists normalize to empty). A media
//     matches when it carries AT LEAST ONE term (any-match); score = the count
//     of distinct matched terms.
//   - `index` is informational: `indexed` marks media that already carry a
//     searchable transcript (buildSearchIndex entry), and opts.indexedOnly
//     keeps only those. Junk index -> indexed false everywhere (one warning).
//   - opts.kinds (array, case-insensitive) filters media.kind; junk kinds
//     warn + are ignored. opts.limit (default 10, positive integer, capped at
//     100) truncates the ranked list.
//   - Ranking: score DESC, then KIND PREFERENCE for b-roll (video first, then
//     image, then audio, then anything else), then rating DESC (unrated sinks,
//     the mediaorg convention), then name ASC (case-insensitive), then id ASC.
//   - mediaList is never mutated; the suggestion rows are fresh objects.

import { tokenizeCue, estimateWordTimings } from './wordtiming.js';
import { clamp } from './util.js';
import { normalizeMediaTags, normalizeMediaKeywords, clampMediaRating } from './mediaorg.js';

const EPS = 1e-9;
const MAX_WARNINGS = 100;      // same ceiling as validate.js / mediaorg.js
const MAX_QUERY_TERMS = 8;     // junk-query guard: terms beyond this truncate
const MAX_RESULTS = 500;       // hard cap on querySearch hits
const CONTEXT_WORDS = 12;      // ~12-word context snippet
const CONTEXT_BEFORE = 5;      // words kept before the anchor when the window slides
const MAX_BROLL_LIMIT = 100;   // hard cap on suggestBrollFromQuery rows
const BROLL_DEFAULT_LIMIT = 10;

// Word scores: a whole-word term match outranks a substring-only match; the
// hit score is the sum over the query's terms (documented ranking).
const SCORE_WHOLE_WORD = 2;
const SCORE_SUBSTRING = 1;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };

function makeWarnBag() {
  const warnings = [];
  return {
    warnings,
    warn(msg) {
      if (warnings.length < MAX_WARNINGS) warnings.push(msg);
      else if (warnings.length === MAX_WARNINGS) warnings.push('Further warnings suppressed.');
    }
  };
}

// ---------- text normalization (matching keys) ----------
// Display text never carries emphasis markup into a match: asterisks are
// stripped first (tokenizeCue keeps *hi* as ONE atom with markup).
function plainOf(word) {
  return String(word == null ? '' : word).replace(/\*/g, '');
}

// The matching key: markup stripped, diacritics folded (NFD + drop combining
// marks - a no-op for CJK, which is why zh matching stays exact-substring),
// trimmed, and lowercased unless the caller asked for case sensitivity.
function normMatch(s, caseSensitive = false) {
  let t = plainOf(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  if (!caseSensitive) t = t.toLowerCase();
  return t;
}

// The whole-word comparison core: letters + digits only. Punctuation ("world!"
// -> "world"), CJK punctuation and stray symbols never block a whole-word hit.
function coreOf(s) {
  return String(s == null ? '' : s).replace(/[^\p{L}\p{N}]/gu, '');
}

// ---------- shared project readers (identical for index + query) ----------

// Clips in sort order (start, trackIndex, order) with the fields the midpoint
// rule + source-window math need - the transcript.js clip normalization.
function clipRecords(project, warn) {
  const p = isObj(project) ? project : {};
  const tracks = Array.isArray(p.tracks) ? p.tracks : [];
  const out = [];
  const seen = new Set();
  tracks.forEach((t, trackIndex) => {
    if (!isObj(t)) { if (warn) warn(`track #${trackIndex} is not an object; its clips were skipped.`); return; }
    const tClips = Array.isArray(t.clips) ? t.clips : [];
    tClips.forEach((c, order) => {
      if (!isObj(c)) { if (warn) warn(`track "${t.id || trackIndex}" has a clip that is not an object; skipped.`); return; }
      const id = typeof c.id === 'string' ? c.id : '';
      if (!id) { if (warn) warn(`track "${t.id || trackIndex}" has a clip without an id; skipped.`); return; }
      if (seen.has(id)) { if (warn) warn(`duplicate clip id "${id}"; first entry kept.`); return; }
      const start = Number(c.start);
      const duration = Number(c.duration);
      if (!Number.isFinite(start) || !Number.isFinite(duration) || !(duration > 0)) {
        if (warn) warn(`clip ${id}: invalid timing; skipped.`);
        return;
      }
      const speedRaw = Number(c.speed);
      const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
      const inPointRaw = Number(c.inPoint);
      const inPoint = Number.isFinite(inPointRaw) && inPointRaw >= 0 ? inPointRaw : 0;
      seen.add(id);
      out.push({
        clipId: id,
        trackIndex,
        order,
        start,
        duration,
        speed,
        inPoint,
        mediaId: typeof c.mediaId === 'string' ? c.mediaId : null
      });
    });
  });
  out.sort((a, b) => (a.start - b.start) || (a.trackIndex - b.trackIndex) || (a.order - b.order));
  return out;
}

// First clip (in sort order) whose timeline span contains `mid`.
function clipAtMid(records, mid) {
  for (const c of records) {
    if (c.start > mid + EPS) break; // sorted by start
    if (mid >= c.start - EPS && mid <= c.start + c.duration + EPS) return c;
  }
  return null;
}

// ---------- 1. buildSearchIndex ----------
export function buildSearchIndex(project, opts = {}) {
  const bag = makeWarnBag();
  const { warnings, warn } = bag;
  const byMedia = new Map();
  const p = isObj(project) ? project : {};
  if (!isObj(project)) warn('project is not an object; the search index is empty.');

  // optional PCM provider: mediaId -> { samples, sampleRate } (FULL-FILE PCM).
  const samplesByMedia = new Map();
  const sbm = isObj(opts) ? opts.samplesByMedia : undefined;
  if (sbm !== undefined && sbm !== null) {
    if (sbm instanceof Map) {
      for (const [k, v] of sbm) samplesByMedia.set(String(k), v);
    } else if (isObj(sbm)) {
      for (const k of Object.keys(sbm)) samplesByMedia.set(String(k), sbm[k]);
    } else {
      warn('opts.samplesByMedia is neither a Map nor an object; envelope estimation is unavailable (words distribute evenly).');
    }
  }

  const cues = sortedCuesWithOrder(p, warn);
  const clips = clipRecords(p, warn);

  let wordCounter = 0;
  let orphanCues = 0;
  let wordlessCues = 0;

  cues.forEach((entry, cueIndex) => {
    const { cue, start, end } = entry;
    // ---- media attribution: the clip containing the cue midpoint ----
    const mid = (start + end) / 2;
    const clip = clipAtMid(clips, mid);
    if (!clip || !clip.mediaId) {
      orphanCues++;
      return; // orphans are not indexed (documented); warned once in aggregate
    }
    const mediaId = clip.mediaId;

    // ---- word source: cue.words verbatim (timed) else estimation ----
    let spans = null; // [{ word, start, end }]
    let timed = false;
    if (Array.isArray(cue.words) && cue.words.length) {
      const given = [];
      for (const w of cue.words) {
        if (!isObj(w)) continue;
        const word = typeof w.word === 'string' ? w.word : '';
        const ws = Number(w.start);
        const we = Number(w.end);
        if (!word || !Number.isFinite(ws) || !Number.isFinite(we) || !(we > ws)) continue;
        given.push({ word, start: r3(ws), end: r3(we) });
      }
      if (given.length) { spans = given; timed = true; }
    }
    if (!spans) {
      const toks = tokenizeCue(cue.text);
      if (!toks.length) { wordlessCues++; return; }
      const estimated = estimateCueWords(toks, start, end, mediaId, clip, samplesByMedia, warn);
      if (!estimated.length) { wordlessCues++; return; } // defensive: estimator returned nothing
      spans = estimated;
    }

    let mediaEntry = byMedia.get(mediaId);
    if (!mediaEntry) {
      mediaEntry = { words: [], timed: false, estimated: false };
      byMedia.set(mediaId, mediaEntry);
    }
    mediaEntry.timed = mediaEntry.timed || timed;
    mediaEntry.estimated = mediaEntry.estimated || !timed;
    for (const sp of spans) {
      mediaEntry.words.push({ i: wordCounter++, word: sp.word, start: sp.start, end: sp.end, cueIndex });
    }
  });

  if (orphanCues) {
    warn(orphanCues === 1
      ? '1 cue falls outside every clip on the timeline and was not indexed.'
      : `${orphanCues} cues fall outside every clip on the timeline and were not indexed.`);
  }
  if (wordlessCues) {
    warn(wordlessCues === 1
      ? '1 cue carries no searchable words (empty text); transcript-search cannot find it.'
      : `${wordlessCues} cues carry no searchable words (empty text); transcript-search cannot find them.`);
  }
  if (!byMedia.size) {
    const mediaCount = Array.isArray(p.media) ? p.media.length : 0;
    if (mediaCount > 0) {
      warn('no media could be indexed: cues must fall inside clips on the timeline (add clips or import word timings).');
    }
  }
  return { byMedia, warnings };
}

// Cues in timeline order: sorted by (start, String(id), original index), junk
// cues skipped with a warning - the transcript.js convention. This is the ONE
// reader buildSearchIndex and querySearch share, so cueIndex means the same
// thing in both phases.
function sortedCuesWithOrder(project, warn) {
  const p = isObj(project) ? project : {};
  const rawCues = Array.isArray(p.subtitles) ? p.subtitles : null;
  if (!rawCues) {
    if (warn) warn('project has no subtitles array; nothing can be indexed.');
    return [];
  }
  const cues = [];
  for (let idx = 0; idx < rawCues.length; idx++) {
    const cue = rawCues[idx];
    if (!isObj(cue)) { if (warn) warn(`subtitle cue #${idx} is not an object; skipped.`); continue; }
    const start = Number(cue.start);
    const end = Number(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
      if (warn) warn(`subtitle cue ${cue.id || `#${idx}`}: invalid window; skipped.`);
      continue;
    }
    cues.push({ cue, idx, start, end });
  }
  cues.sort((a, b) => (a.start - b.start)
    || (String(a.cue.id) < String(b.cue.id) ? -1 : String(a.cue.id) > String(b.cue.id) ? 1 : 0)
    || (a.idx - b.idx));
  return cues;
}

// Estimate one cue's word spans. With PCM for the media, slice the clip's
// source window for the cue and run the envelope estimator on it (speed-aware:
// timeline t <-> source inPoint + (t - clip.start) * speed, so buffer sample i
// maps to cueStart + i / (sampleRate * speed) -> sampleRate is passed scaled).
// The slice is sample-quantized (floor/ceil), an offset of at most one sample -
// negligible against the estimator's own 1024-sample frame quantization.
// Without PCM the estimator's documented no-samples fallback distributes the
// words evenly across [cueStart, cueEnd]. Never throws.
function estimateCueWords(toks, cueStart, cueEnd, mediaId, clip, samplesByMedia, warn) {
  const base = { words: toks, cueStart, cueEnd };
  const rec = samplesByMedia.get(String(mediaId));
  if (!isObj(rec)) return estimateWordTimings(base);
  const sr = Number(rec.sampleRate);
  const samples = rec.samples instanceof Float32Array ? rec.samples
    : (Array.isArray(rec.samples) ? new Float32Array(rec.samples) : null);
  if (!Number.isFinite(sr) || !(sr > 0) || !samples || !samples.length) {
    warn(`samplesByMedia entry for media "${mediaId}" is unusable; its estimated words distribute evenly.`);
    return estimateWordTimings(base);
  }
  const speed = clip && Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
  const inPoint = clip && Number.isFinite(clip.inPoint) ? clip.inPoint : 0;
  const clipStart = clip && Number.isFinite(clip.start) ? clip.start : cueStart;
  const srcStart = Math.max(0, inPoint + (cueStart - clipStart) * speed);
  const srcEnd = Math.max(srcStart, inPoint + (cueEnd - clipStart) * speed);
  const fileDur = samples.length / sr;
  const from = clamp(Math.floor(srcStart * sr), 0, samples.length);
  const to = clamp(Math.ceil(Math.min(srcEnd, fileDur) * sr), from, samples.length);
  if (!(to > from)) {
    // the cue window lies outside the available PCM: even distribution beats silence
    warn(`samplesByMedia for media "${mediaId}" does not cover the cue window; its estimated words distribute evenly.`);
    return estimateWordTimings(base);
  }
  return estimateWordTimings({ ...base, samples: samples.slice(from, to), sampleRate: sr * speed });
}

// ---------- 2. querySearch ----------
// Query terms: whitespace-split, normalized, deduped (first wins), capped.
// Junk in, empty term list out (with a warning), never a throw.
function parseQueryTerms(query, caseSensitive, warn) {
  if (query === null || query === undefined) {
    warn('the query is empty; nothing was searched.');
    return [];
  }
  if (typeof query !== 'string') {
    warn(`the query is not a string (${typeof query}); nothing was searched.`);
    return [];
  }
  if (!query.trim()) {
    warn('the query is empty; nothing was searched.');
    return [];
  }
  const rawTerms = query.split(/\s+/).filter(Boolean);
  const terms = [];
  const seen = new Set();
  for (const t of rawTerms) {
    const key = normMatch(t, caseSensitive);
    if (!key) continue; // markup/symbols-only fragments carry no search text
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(key);
  }
  if (!terms.length) {
    warn('the query carries no searchable terms (markup, symbols or whitespace only); nothing was searched.');
    return [];
  }
  if (terms.length > MAX_QUERY_TERMS) {
    warn(`the query has more than ${MAX_QUERY_TERMS} terms; only the first ${MAX_QUERY_TERMS} were searched.`);
    terms.length = MAX_QUERY_TERMS;
  }
  return terms;
}

// ~12-word context snippet around `anchorPos`; the words the matcher actually
// hit (matchFlags) are wrapped in *asterisks* (plain display text - emphasis
// markup never leaks into it). Reusing the match flags keeps the snippet exact
// under wholeWord/caseSensitive queries and avoids a second matching pass.
function buildContext(words, anchorPos, matchFlags) {
  const n = words.length;
  const size = Math.min(CONTEXT_WORDS, n);
  const from = n <= CONTEXT_WORDS ? 0 : clamp(anchorPos - CONTEXT_BEFORE, 0, n - CONTEXT_WORDS);
  const out = [];
  for (let k = from; k < from + size; k++) {
    const plain = plainOf(words[k].word);
    out.push(matchFlags[k] ? `*${plain}*` : plain);
  }
  return out.join(' ');
}

export function querySearch(index, project, query, opts = {}) {
  const bag = makeWarnBag();
  const { warnings, warn } = bag;
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; defaults were used.');

  // ---- options ----
  const caseSensitive = o.caseSensitive === true;
  const wholeWord = o.wholeWord === true;
  let maxResults = 50;
  if (o.maxResults !== undefined) {
    // booleans/objects/arrays are junk (Number(true) = 1 must NOT sneak through)
    const raw = o.maxResults;
    const n = (typeof raw === 'number' || typeof raw === 'string') ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n <= 0) {
      warn(`maxResults ${String(raw).slice(0, 20)} is not a positive integer; using 50.`);
    } else {
      maxResults = n;
    }
  }
  if (maxResults > MAX_RESULTS) {
    warn(`maxResults capped at ${MAX_RESULTS}.`);
    maxResults = MAX_RESULTS;
  }

  // ---- index sanity ----
  let entries = null; // [ [mediaId, entry], ... ] in Map insertion order
  if (isObj(index) && index.byMedia instanceof Map) {
    entries = [...index.byMedia.entries()];
  } else if (isObj(index) && isObj(index.byMedia)) {
    entries = Object.entries(index.byMedia); // tolerate a plain-object map
  } else {
    warn('the index is not a search index (buildSearchIndex output expected); nothing was searched.');
    return { hits: [], warnings };
  }

  const terms = parseQueryTerms(query, caseSensitive, warn);
  if (!terms.length) return { hits: [], warnings };

  // ---- project readers (clipId + cue text); junk projects degrade safely ----
  const clips = clipRecords(project, null);
  const cues = sortedCuesWithOrder(isObj(project) ? project : {}, null);

  // Per-query normalization caches: spoken transcripts repeat words heavily
  // ('the', 'common', CJK particles), and normMatch/coreOf are the expensive
  // ops (NFD + unicode regex). Caching by the raw word makes the hot
  // terms x words loop mostly string compares. Keyed per query so a
  // caseSensitive query never sees stale folded keys.
  const normCache = new Map();
  const coreCache = new Map();
  const normCached = (word) => {
    let v = normCache.get(word);
    if (v === undefined) { v = normMatch(word, caseSensitive); normCache.set(word, v); }
    return v;
  };
  const coreCached = (norm) => {
    let v = coreCache.get(norm);
    if (v === undefined) { v = coreOf(norm); coreCache.set(norm, v); }
    return v;
  };

  const candidates = [];
  const termSeenAnywhere = new Set();
  let skippedEntries = 0;

  for (const [mediaId, entry] of entries) {
    if (!isObj(entry) || !Array.isArray(entry.words) || !entry.words.length) {
      skippedEntries++;
      continue;
    }
    // group the entry's words by cue (attribution is per-cue, so each cue is
    // one contiguous run; group anyway - robust to hand-built indexes)
    const groups = [];
    const groupByCue = new Map();
    for (const w of entry.words) {
      if (!isObj(w) || typeof w.word !== 'string' || !Number.isInteger(w.cueIndex)) continue;
      let g = groupByCue.get(w.cueIndex);
      if (!g) {
        g = { cueIndex: w.cueIndex, words: [] };
        groupByCue.set(w.cueIndex, g);
        groups.push(g);
      }
      g.words.push(w);
    }
    for (const g of groups) {
      const words = g.words;
      if (!words.length) continue;
      // precompute the match keys ONCE per word (the term loop below is the
      // hot path on large indexes: terms x words, not terms x words x norm)
      const norms = words.map(w => normCached(w.word));
      const cores = norms.map(coreCached);
      // per-term matching inside this cue. NOTE: every term is scanned even
      // after one fails (no early break) - the AND short-circuit would starve
      // the termSeenAnywhere coverage tracking that drives the guidance
      // warnings below (a term living only in this cue would go unreported).
      let score = 0;
      let allMatched = true;
      const matchFlags = new Array(words.length).fill(false);
      for (const term of terms) {
        let whole = false;
        let substr = false;
        for (let k = 0; k < words.length; k++) {
          const core = cores[k];
          if (core && core === term) { whole = true; matchFlags[k] = true; termSeenAnywhere.add(term); }
          else if (!wholeWord && norms[k].includes(term)) { substr = true; matchFlags[k] = true; termSeenAnywhere.add(term); }
        }
        if (whole || substr) score += whole ? SCORE_WHOLE_WORD : SCORE_SUBSTRING;
        else allMatched = false;
      }
      if (!allMatched) continue;
      // anchor = the earliest matched word of the cue
      let anchorPos = -1;
      for (let k = 0; k < words.length; k++) {
        if (matchFlags[k]) { anchorPos = k; break; }
      }
      if (anchorPos < 0) continue; // defensive: allMatched implies a match
      const anchor = words[anchorPos];
      const mid = (Number(anchor.start) + Number(anchor.end)) / 2;
      const clip = clipAtMid(clips, mid);
      const cue = Number.isInteger(g.cueIndex) ? cues[g.cueIndex] : null;
      let text = cue && typeof cue.cue.text === 'string' ? cue.cue.text : null;
      if (text == null) text = words.map(w => plainOf(w.word)).join(' ');
      candidates.push({
        mediaId: String(mediaId),
        clipId: clip ? clip.clipId : null,
        time: r3(Number(anchor.start)),
        text,
        context: buildContext(words, anchorPos, matchFlags),
        score,
        // internal tiebreak keys (stripped before the public shape)
        _cueIndex: g.cueIndex,
        _anchorPos: anchorPos
      });
    }
  }
  if (skippedEntries) warn(`skipped ${skippedEntries} junk index entr${skippedEntries === 1 ? 'y' : 'ies'}.`);

  // ---- ranking: score DESC, anchor time ASC, mediaId ASC, cueIndex ASC, anchorPos ASC ----
  candidates.sort((a, b) => (b.score - a.score)
    || (a.time - b.time)
    || (a.mediaId < b.mediaId ? -1 : a.mediaId > b.mediaId ? 1 : 0)
    || (a._cueIndex - b._cueIndex)
    || (a._anchorPos - b._anchorPos));

  // ---- guidance when nothing survives ----
  if (!candidates.length) {
    for (const term of terms) {
      if (!termSeenAnywhere.has(term)) {
        warn(`no indexed word matches "${term}".`);
      }
    }
    if (terms.every(t => termSeenAnywhere.has(t))) {
      warn('every query term matched somewhere, but no single cue contains all of them (multi-term queries require all terms within one cue).');
    }
  }

  const hits = candidates.slice(0, maxResults).map(h => ({
    mediaId: h.mediaId,
    clipId: h.clipId,
    time: h.time,
    text: h.text,
    context: h.context,
    score: h.score
  }));
  return { hits, warnings };
}

// ---------- 3. suggestBrollFromQuery ----------
// Kind preference for b-roll: video first, then image, then audio, anything
// else last (documented ranking tiebreak).
function brollKindRank(kind) {
  const k = typeof kind === 'string' ? kind.trim().toLowerCase() : '';
  if (k === 'video') return 0;
  if (k === 'image') return 1;
  if (k === 'audio') return 2;
  return 3;
}

export function suggestBrollFromQuery(index, mediaList, query, opts = {}) {
  const bag = makeWarnBag();
  const { warnings, warn } = bag;
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; defaults were used.');

  // ---- options ----
  let kinds = null;
  if (o.kinds !== undefined && o.kinds !== null) {
    if (!Array.isArray(o.kinds)) warn('opts.kinds is not an array; ignored.');
    else {
      kinds = o.kinds.map(k => (typeof k === 'string' ? k.trim().toLowerCase() : '')).filter(Boolean);
      if (!kinds.length) kinds = null;
    }
  }
  let limit = BROLL_DEFAULT_LIMIT;
  if (o.limit !== undefined) {
    const raw = o.limit;
    const n = (typeof raw === 'number' || typeof raw === 'string') ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n <= 0) warn(`opts.limit ${String(raw).slice(0, 20)} is not a positive integer; using ${BROLL_DEFAULT_LIMIT}.`);
    else limit = n;
  }
  if (limit > MAX_BROLL_LIMIT) {
    warn(`opts.limit capped at ${MAX_BROLL_LIMIT}.`);
    limit = MAX_BROLL_LIMIT;
  }
  const indexedOnly = o.indexedOnly === true;

  // ---- index (informational: transcript coverage) ----
  let indexedIds = null;
  if (isObj(index) && index.byMedia instanceof Map) indexedIds = new Set([...index.byMedia.keys()].map(String));
  else if (isObj(index) && isObj(index.byMedia)) indexedIds = new Set(Object.keys(index.byMedia));
  else {
    warn('the index is not a search index; suggestions lose their transcript-coverage flag.');
    indexedIds = new Set();
  }

  const terms = parseQueryTerms(query, false, warn);
  if (!terms.length) return { suggestions: [], warnings };

  if (!Array.isArray(mediaList)) {
    warn('mediaList is not an array; nothing to suggest.');
    return { suggestions: [], warnings };
  }

  const rows = [];
  let skipped = 0;
  for (const m of mediaList) {
    if (!isObj(m)) { skipped++; continue; }
    // tags + keywords as whole tokens (the mediaorg lowercase policy; junk
    // lists normalize to empty, so hand-built media degrade safely)
    const tokens = new Set([
      ...normalizeMediaTags(m.tags).tags,
      ...normalizeMediaKeywords(m.keywords).keywords
    ]);
    const matched = [];
    for (const term of terms) {
      if (tokens.has(term)) matched.push(term);
    }
    if (!matched.length) continue; // any-match: no term carried -> no suggestion
    const id = typeof m.id === 'string' ? m.id : (m.id == null ? '' : String(m.id));
    if (indexedOnly && !indexedIds.has(id)) continue;
    if (kinds) {
      const kind = typeof m.kind === 'string' ? m.kind.trim().toLowerCase() : '';
      if (!kinds.includes(kind)) continue;
    }
    rows.push({
      id,
      name: typeof m.name === 'string' ? m.name : '',
      kind: typeof m.kind === 'string' ? m.kind : '',
      score: matched.length,
      matched,
      indexed: indexedIds.has(id),
      _rating: clampMediaRating(m.rating)
    });
  }
  if (skipped) warn(`skipped ${skipped} non-object media entr${skipped === 1 ? 'y' : 'ies'}.`);

  // ranking: score DESC, kind preference ASC, rating DESC (unrated sinks),
  // name ASC (case-insensitive), id ASC - deterministic (mediaorg convention)
  rows.sort((a, b) => (b.score - a.score)
    || (brollKindRank(a.kind) - brollKindRank(b.kind))
    || ((b._rating == null ? -1 : b._rating) - (a._rating == null ? -1 : a._rating))
    || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const suggestions = rows.slice(0, limit).map(r => ({
    id: r.id, name: r.name, kind: r.kind, score: r.score, matched: r.matched, indexed: r.indexed
  }));
  return { suggestions, warnings };
}