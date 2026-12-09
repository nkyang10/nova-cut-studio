// renderer/js/pacing.js - Retention & Pacing Toolkit engine (Sprint 39A, task-75).
// Deterministic pacing analysis over the project model: cut-density mapping,
// static-hold detection, pattern-interrupt suggestions and a pacing-mode verdict,
// built on the N23 research signal (2027 retention-editing craft): fast
// explanation micro-cuts every 10-15s vs slow-focus holds up to 40s, plus
// pattern interrupts and dynamic cutting.
//
// Pure ESM: no DOM access, no node: imports, ZERO dependencies - importable from
// the renderer, the headless CLI (NOVACUT_CORE) and node --test alike. Inputs are
// never mutated; every function is deterministic (sorted iterations, stable
// tie-breaks). Junk-tolerance policy (house convention): malformed pieces are
// skipped silently; when the caller supplies opts.warnings (an array), the
// notable fallbacks/repairs are announced there (the normalizeCoverSource /
// planShorts precedent).
//
// Time bases (mirroring renderer/js/autocut.js + renderer/js/highlights.js):
//   clip.start / clip.duration      -> TIMELINE seconds
//   clip.inPoint                    -> SOURCE seconds into the media file
//   clip.speed                      -> playback rate; used source duration = duration * speed
//   used source range               -> [inPoint, inPoint + duration * speed]
//   marker.time                     -> TIMELINE seconds
//   clip.keyframes[].t              -> CLIP-RELATIVE timeline seconds (0 = clip start;
//                                      keyframes.js data model) -> timeline = clip.start + t
//   silencesByMedia entries         -> SOURCE seconds of the corresponding media file
//
// ROUNDING (house convention): internal math carries full float precision;
// OUTPUT times are r3-rounded (milliseconds, the feedback/multicam/wordtiming
// convention), durations r6-rounded. -0 normalises to 0 in both helpers so
// deepEqual comparisons and JSON output stay clean.
//
// ---------------------------------------------------------------------------
// SILENCE INPUT CONTRACT (cutDensityMap):
//   opts.silencesByMedia = { [mediaId]: [{ start, end, duration? }] } in SOURCE
//   seconds of the media file - the exact shape produced by autocut.js
//   parseSilenceDetect()/detectSilences(), cached session-wide by the store in
//   state.autoCut.byMedia, and forwarded by highlights.js as its
//   opts.silencesByMedia. This module NEVER runs ffmpeg: it takes the
//   precomputed data exactly as given (fresh detection or cache is the CALLER's
//   choice) and maps each silence into timeline seconds through every clip that
//   uses that media:
//       timeline = clip.start + (sourceTime - clip.inPoint) / clip.speed
//   Mapped intervals are clamped to the clip's used timeline span; `silences`
//   per window = the number of mapped silence intervals overlapping the window
//   (half-open windows, so a silence touching a window edge exactly counts once;
//   a silence spanning several windows counts in each). Absent/junk entries are
//   skipped; with no silence data every window's silences is 0.
//
// ---------------------------------------------------------------------------
// BAND MATH (pacingVerdict), defined precisely from the cited guidance
// ("fast explanation micro-cuts every 10-15s vs slow-focus holds up to 40s"):
//   Inputs: a cutDensityMap result (uniform windows of windowSec each).
//     coveredSec      = sum of the window lengths in the map
//     totalCuts       = sum of the per-window cut counts
//     avgIntervalSec  = coveredSec / totalCuts (Infinity when totalCuts = 0)
//                       - the average seconds between cuts over the mapped span
//     maxRunSec       = the longest run of consecutive zero-cut windows (the
//                       cut-density proxy for the longest static hold)
//   fastBand = [lo, hi] (default [10, 15]) is the ACCEPTED micro-cut interval
//   band in seconds; slowBandMax (default 40) is the slow-focus hold ceiling.
//     mode 'fast'  : avgIntervalSec <= hi            (a cut lands, on average,
//                   at least every hi seconds - the 10-15s explanation cadence;
//                   a sub-band hint fires when avgIntervalSec < lo)
//     mode 'slow'  : avgIntervalSec > hi AND maxRunSec <= slowBandMax
//                   (no micro-cut cadence, but every cut-free run stays within
//                   the 40s slow-focus ceiling)
//     mode 'mixed' : everything else (average cadence outside the fast band AND
//                   at least one cut-free run longer than slowBandMax)
//     no data      : an empty/junk map yields mode 'mixed' with an explicit
//                   no-data verdict and hint (the mode enum stays closed).
//   Boundary inclusivity: avgIntervalSec === hi is FAST (<=), maxRunSec ===
//   slowBandMax is SLOW (<=).
//
// ---------------------------------------------------------------------------
// HOLD SEMANTICS (holdAnalysis): a hold is a maximal contiguous timeline
// sub-interval of ONE clip that carries no static-breaking activity:
//   - cut boundaries (the clip's own start/end edges; holds never cross tracks)
//   - transitions: clip.transition (outgoing, {type, duration}) occupies the
//     clip's last `duration` seconds - the hold cannot extend into it
//   - markers: project.markers with time strictly inside the clip span
//   - keyframes: clip.keyframes[].t (clip-relative) mapped to clip.start + t,
//     strictly inside the clip span
// Reported holds are the segments whose durationSec >= holdThresholdSec
// (inclusive). `hasMotionMarker` flags editor intent AT the hold: true when any
// project marker lies within opts.nearbySec (default 1s) of the hold interval
// (inclusive of its edges - interior markers would have split the hold, so
// nearby markers sit at the edges or just outside). patternInterruptSuggestions
// consumes exactly this flag for its "no nearby marker" rule.
//
// ---------------------------------------------------------------------------
// SUGGESTION RULES (patternInterruptSuggestions), deterministic:
//   candidates = holds with hasMotionMarker !== true and durationSec >=
//   minSuggestSec (default 8s), sorted by start (tie: clipId).
//   - durationSec >= longHoldSec (default 25s) -> type 'broll' (insert footage)
//   - otherwise alternate BY POSITION among the candidates: even index ->
//     'zoom-in', odd index -> 'cut-in'
//   - hook-class spacing check: markers whose label contains a HOOK_LABEL_WORDS
//     token (case-insensitive substring - the highlights.js hookLabelWeights
//     convention, hook/gold) closer together than hookMinGapSec (default 10s)
//     produce a 'graphic' suggestion at their midpoint + a warnings entry.
//   Output sorted by time (tie: type); times r3.
// ---------------------------------------------------------------------------

export const PACING_DEFAULTS = Object.freeze({
  windowSec: 10,        // cutDensityMap: window length (seconds)
  holdThresholdSec: 8,  // holdAnalysis: minimum reported hold length (seconds)
  nearbySec: 1,         // holdAnalysis: marker proximity for hasMotionMarker (seconds)
  minSuggestSec: 8,     // suggestions: minimum hold length considered (seconds)
  longHoldSec: 25,      // suggestions: holds at least this long get B-roll (seconds)
  hookMinGapSec: 10,    // suggestions: minimum spacing between hook-class markers (seconds)
  fastBand: Object.freeze([10, 15]), // verdict: micro-cut interval band [lo, hi] (seconds)
  slowBandMax: 40       // verdict: slow-focus hold ceiling (seconds)
});

// Marker label tokens that mark a marker as hook-class (open loop). Case-
// insensitive substring match, mirroring highlights.js HIGHLIGHT_DEFAULTS
// .hookLabelWeights keys (hook/gold are the open-loop conventions there).
export const HOOK_LABEL_WORDS = Object.freeze(['hook', 'gold']);

const EPS = 1e-9;

const r6 = (x) => { const r = Math.round(x * 1e6) / 1e6; return r === 0 ? 0 : r; };
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };
const num = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
const fmt = (x) => String(r6(x));

// "0:45" / "1:02:03" style, matching the highlights.js mmss convention (used in
// verdict hints so long timelines stay readable).
function mmss(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p2(m)}:${p2(ss)}` : `${m}:${p2(ss)}`;
}

// ---------- defensive normalisation (inputs are never mutated) ----------

// Clip normaliser for the pacing model: keeps everything the engine reads -
// timing, media binding, transition and keyframes. Junk clips (no id, non-finite
// or non-positive duration) return null; junk speed falls back to 1, junk
// inPoint to 0 (the highlights.js normClip policy).
function normClip(clip) {
  if (!clip || typeof clip !== 'object' || Array.isArray(clip)) return null;
  if (clip.id === undefined || clip.id === null || clip.id === '') return null;
  const startRaw = Number(clip.start);
  const durationRaw = Number(clip.duration);
  if (!Number.isFinite(startRaw) || !Number.isFinite(durationRaw) || !(durationRaw > 0)) return null;
  const speedRaw = Number(clip.speed);
  const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
  const inPointRaw = Number(clip.inPoint);
  return {
    id: clip.id,
    mediaId: clip.mediaId === undefined || clip.mediaId === null ? '' : String(clip.mediaId),
    start: Math.max(0, startRaw),
    duration: durationRaw,
    inPoint: Number.isFinite(inPointRaw) ? Math.max(0, inPointRaw) : 0,
    speed,
    transition: (clip.transition && typeof clip.transition === 'object' && !Array.isArray(clip.transition))
      ? clip.transition : null,
    keyframes: Array.isArray(clip.keyframes) ? clip.keyframes : []
  };
}

// Every usable clip of every video/audio track, in track order (the spec counts
// cut boundaries from ALL video/audio tracks; junk tracks/clips are skipped).
function collectClips(projectLike) {
  const p = (projectLike && typeof projectLike === 'object') ? projectLike : {};
  const out = [];
  for (const track of Array.isArray(p.tracks) ? p.tracks : []) {
    if (!track || typeof track !== 'object') continue;
    if (track.kind !== 'video' && track.kind !== 'audio') continue;
    for (const clip of Array.isArray(track.clips) ? track.clips : []) {
      const c = normClip(clip);
      if (c) out.push(c);
    }
  }
  return out;
}

// Marker cleaner (highlights.js cleanMarkers convention): {id, time, label},
// timeline seconds, junk dropped, sorted by time with a stable id tie-break.
function cleanMarkers(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    if (!m || typeof m !== 'object') continue;
    const t = Number(m.time);
    if (!Number.isFinite(t) || t < 0) continue;
    out.push({
      id: m.id !== undefined && m.id !== null ? m.id : null,
      time: r6(t),
      label: m.label === undefined || m.label === null ? '' : String(m.label)
    });
  }
  out.sort((a, b) => (a.time - b.time) || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  return out;
}

// Silence cleaner (highlights.js cleanSilencesByMedia convention): SOURCE-second
// intervals {start, end, duration}, junk dropped, sorted by start.
function cleanSilencesByMedia(map) {
  const out = {};
  if (!map || typeof map !== 'object') return out;
  for (const [mediaId, list] of Object.entries(map)) {
    const clean = (Array.isArray(list) ? list : [])
      .filter(s => s && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)) && Number(s.end) > Number(s.start))
      .map(s => ({ start: r6(Number(s.start)), end: r6(Number(s.end)), duration: r6(Number(s.end) - Number(s.start)) }))
      .sort((a, b) => a.start - b.start);
    if (clean.length) out[String(mediaId)] = clean;
  }
  return out;
}

function isHookLabel(label) {
  const lower = String(label || '').toLowerCase();
  return HOOK_LABEL_WORDS.some(w => lower.includes(w));
}

// ============================================================================
// (1) cutDensityMap
// ============================================================================

// Cut-density map: windows of `windowSec` seconds (default 10, anchored at 0,
// half-open [start, end)) covering the timeline span of every video/audio clip.
// `cuts` = the number of DISTINCT clip-boundary times inside the window
// (a clip contributes its start and its end; coincident boundaries across
// tracks dedupe within EPS, so a multi-track switch at one moment counts once).
// `silences` = the number of precomputed silence intervals (see the module
// header SILENCE INPUT CONTRACT) overlapping the window; 0 without data.
// Junk projects yield []. Returns a fresh array; the input is never mutated.
export function cutDensityMap(project, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : null;
  const warn = (msg) => { if (warnings) warnings.push(msg); };
  const windowSec = Math.max(0.5, num(o.windowSec, PACING_DEFAULTS.windowSec));

  const clips = collectClips(project);
  if (!clips.length) {
    warn('cutDensityMap: no usable video/audio clips - empty map');
    return [];
  }

  // Boundary times (clip start + clip end), deduped within EPS.
  const bounds = [];
  let maxEnd = 0;
  for (const c of clips) {
    const end = c.start + c.duration;
    bounds.push(c.start, end);
    if (end > maxEnd) maxEnd = end;
  }
  bounds.sort((a, b) => a - b);
  const distinct = [];
  for (const t of bounds) {
    if (!distinct.length || t - distinct[distinct.length - 1] > EPS) distinct.push(t);
  }

  const nWindows = Math.max(1, Math.ceil(maxEnd / windowSec - EPS));
  const cuts = new Array(nWindows).fill(0);
  for (const t of distinct) {
    // Half-open windows: a boundary exactly at a window start belongs to it.
    const i = Math.floor(t / windowSec + EPS);
    if (i >= 0 && i < nWindows) cuts[i]++;
  }

  // Optional precomputed silence data (SOURCE seconds) mapped into timeline.
  const silences = new Array(nWindows).fill(0);
  const silByMedia = cleanSilencesByMedia(o.silencesByMedia);
  if (Object.keys(silByMedia).length) {
    for (const c of clips) {
      const list = c.mediaId ? silByMedia[c.mediaId] : null;
      if (!Array.isArray(list)) continue;
      for (const s of list) {
        const ta = c.start + (s.start - c.inPoint) / c.speed;
        const tb = c.start + (s.end - c.inPoint) / c.speed;
        // clamp to the clip's used timeline span; degenerate mappings skipped
        const lo = Math.max(c.start, Math.min(ta, tb));
        const hi = Math.min(c.start + c.duration, Math.max(ta, tb));
        if (!(hi - lo > EPS)) continue;
        const i0 = Math.max(0, Math.floor(lo / windowSec + EPS));
        // Half-open windows: an interval ending exactly at a window edge stops
        // at that edge (ceil(hi/w) - 1 is the last window it truly touches).
        const i1 = Math.min(nWindows - 1, Math.max(i0, Math.ceil(hi / windowSec) - 1));
        for (let i = i0; i <= i1; i++) silences[i]++;
      }
    }
  }

  const out = [];
  for (let i = 0; i < nWindows; i++) {
    out.push({
      start: r6(i * windowSec),
      end: r6((i + 1) * windowSec),
      cuts: cuts[i],
      silences: silences[i]
    });
  }
  return out;
}

// ============================================================================
// (2) holdAnalysis
// ============================================================================

// Static-hold intervals per the module header HOLD SEMANTICS: each clip's
// timeline span is split at its static-breaking activity points (interior
// markers, interior keyframes, the outgoing-transition start), and the
// resulting segments with durationSec >= holdThresholdSec (default 8,
// inclusive) are reported. `hasMotionMarker` = any project marker within
// opts.nearbySec (default 1s) of the hold interval. Junk clips are skipped;
// junk projects yield []. Returns a fresh array sorted by start (tie: clipId);
// the input is never mutated.
export function holdAnalysis(project, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const threshold = Math.max(0.1, num(o.holdThresholdSec, PACING_DEFAULTS.holdThresholdSec));
  const nearbySec = Math.max(0, num(o.nearbySec, PACING_DEFAULTS.nearbySec));

  const markers = cleanMarkers((project && typeof project === 'object') ? project.markers : null);
  const out = [];

  for (const c of collectClips(project)) {
    const clipStart = c.start;
    const clipEnd = c.start + c.duration;

    // Static-breaking activity points, strictly interior to the clip span.
    const pts = [];
    for (const m of markers) {
      if (m.time > clipStart + EPS && m.time < clipEnd - EPS) pts.push(m.time);
    }
    for (const k of c.keyframes) {
      if (!k || typeof k !== 'object') continue;
      const t = Number(k.t);
      if (!Number.isFinite(t) || t < 0) continue;
      const tl = clipStart + t; // keyframe t is clip-relative timeline seconds
      if (tl > clipStart + EPS && tl < clipEnd - EPS) pts.push(tl);
    }
    // Outgoing transition: activity over the clip's last `duration` seconds -
    // the hold cannot extend into it. A transition covering the whole clip
    // leaves no hold at all.
    let endLimit = clipEnd;
    if (c.transition) {
      const d = num(c.transition.duration, 0);
      if (d > 0) {
        const ts = clipEnd - Math.min(d, c.duration);
        if (ts > clipStart + EPS) pts.push(ts);
        else endLimit = clipStart; // degenerate: nothing left to hold
      }
    }
    pts.sort((a, b) => a - b);
    const dedup = [];
    for (const p of pts) {
      if (!dedup.length || p - dedup[dedup.length - 1] > EPS) dedup.push(p);
    }

    const emitSeg = (s, e) => {
      if (!(e - s >= threshold - EPS)) return;
      const hasMotionMarker = markers.some(m => m.time >= s - nearbySec - EPS && m.time <= e + nearbySec + EPS);
      out.push({
        clipId: c.id,
        start: r3(s),
        end: r3(e),
        durationSec: r6(e - s),
        hasMotionMarker
      });
    };

    let cursor = clipStart;
    for (const p of dedup) {
      emitSeg(cursor, p);
      cursor = p;
    }
    emitSeg(cursor, endLimit);
  }

  out.sort((a, b) => (a.start - b.start) || String(a.clipId).localeCompare(String(b.clipId)));
  return out;
}

// ============================================================================
// (3) patternInterruptSuggestions
// ============================================================================

// Pattern-interrupt suggestions per the module header SUGGESTION RULES. Pure:
// inputs never mutated; deterministic (sorted candidates, position-parity
// alternation, stable output sort). Junk holds/markers are skipped; junk
// inputs yield []. Returns a fresh array.
export function patternInterruptSuggestions(holds, markers, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : null;
  const warn = (msg) => { if (warnings) warnings.push(msg); };
  const minSuggestSec = Math.max(0.1, num(o.minSuggestSec, PACING_DEFAULTS.minSuggestSec));
  const longHoldSec = Math.max(minSuggestSec, num(o.longHoldSec, PACING_DEFAULTS.longHoldSec));
  const hookMinGapSec = Math.max(0, num(o.hookMinGapSec, PACING_DEFAULTS.hookMinGapSec));

  // Clean the hold list (accepts holdAnalysis output or bare shapes).
  const clean = [];
  for (const h of Array.isArray(holds) ? holds : []) {
    if (!h || typeof h !== 'object') continue;
    const s = Number(h.start);
    const e = Number(h.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || !(e > s)) continue;
    const durRaw = Number(h.durationSec);
    const durationSec = (Number.isFinite(durRaw) && durRaw > 0) ? durRaw : e - s;
    clean.push({
      clipId: h.clipId === undefined || h.clipId === null ? '' : String(h.clipId),
      start: s,
      end: e,
      durationSec,
      hasMotionMarker: h.hasMotionMarker === true // strictly true flags intent
    });
  }

  const candidates = clean
    .filter(h => !h.hasMotionMarker && h.durationSec >= minSuggestSec - EPS)
    .sort((a, b) => (a.start - b.start) || a.clipId.localeCompare(b.clipId));

  const out = [];
  candidates.forEach((h, i) => {
    const time = r3((h.start + h.end) / 2);
    let type;
    let reason;
    if (h.durationSec >= longHoldSec - EPS) {
      type = 'broll';
      reason = `very long static hold (${fmt(h.durationSec)}s >= ${fmt(longHoldSec)}s) - insert B-roll as a pattern interrupt`;
    } else {
      // Alternation by position among the candidates: even -> zoom-in, odd -> cut-in.
      type = i % 2 === 0 ? 'zoom-in' : 'cut-in';
      reason = `static hold (${fmt(h.durationSec)}s, no nearby marker) - ${type} pattern interrupt`;
    }
    out.push({ time, type, reason });
  });

  // Hook-class spacing check (open loops): two hook/gold-labelled markers
  // closer than hookMinGapSec -> a graphic suggestion at their midpoint plus a
  // warnings entry (house convention when the caller supplies the array).
  const hooks = cleanMarkers(markers).filter(m => isHookLabel(m.label));
  for (let i = 1; i < hooks.length; i++) {
    const a = hooks[i - 1];
    const b = hooks[i];
    const gap = b.time - a.time;
    if (gap < hookMinGapSec - EPS) {
      out.push({
        time: r3((a.time + b.time) / 2),
        type: 'graphic',
        reason: `hook-class markers ${fmt(gap)}s apart (< ${fmt(hookMinGapSec)}s minimum spacing) - space the open loops apart`
      });
      warn(`hook spacing: markers @ ${fmt(a.time)}s and @ ${fmt(b.time)}s are only ${fmt(gap)}s apart (minimum ${fmt(hookMinGapSec)}s).`);
    }
  }

  out.sort((a, b) => (a.time - b.time) || a.type.localeCompare(b.type));
  return out;
}

// ============================================================================
// (4) pacingVerdict
// ============================================================================

// fastBand normaliser: [lo, hi] with 0 < lo <= hi, both finite; junk/absent
// falls back to PACING_DEFAULTS.fastBand (announced via warnings when given).
function normalizeFastBand(raw, warn) {
  const d = PACING_DEFAULTS.fastBand;
  if (raw === undefined || raw === null) return [d[0], d[1]];
  if (!Array.isArray(raw) || raw.length < 2) {
    warn(`invalid fastBand ${JSON.stringify(raw)} - using [${d[0]}, ${d[1]}]`);
    return [d[0], d[1]];
  }
  const lo = Number(raw[0]);
  const hi = Number(raw[1]);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || hi < lo) {
    warn(`invalid fastBand ${JSON.stringify(raw)} - using [${d[0]}, ${d[1]}]`);
    return [d[0], d[1]];
  }
  return [lo, hi];
}

// Pacing verdict per the module header BAND MATH. Consumes a cutDensityMap
// result (uniform windows; the first window's length is taken as windowSec).
// Returns { mode: 'fast'|'slow'|'mixed', verdict: string, hints: [string] }.
// An empty/junk map yields mode 'mixed' with an explicit no-data verdict.
// Pure: inputs never mutated.
export function pacingVerdict(map, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : null;
  const warn = (msg) => { if (warnings) warnings.push(msg); };
  const fb = normalizeFastBand(o.fastBand, warn);
  const slowBandMax = Math.max(0.1, num(o.slowBandMax, PACING_DEFAULTS.slowBandMax));

  // Clean the map: finite windows with start < end and a non-negative integer
  // cut count; junk entries are skipped.
  const windows = [];
  for (const w of Array.isArray(map) ? map : []) {
    if (!w || typeof w !== 'object') continue;
    const start = Number(w.start);
    const end = Number(w.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) continue;
    const cutsRaw = Number(w.cuts);
    const cuts = Number.isFinite(cutsRaw) && cutsRaw > 0 ? Math.floor(cutsRaw) : 0;
    windows.push({ start, end, cuts });
  }

  if (!windows.length) {
    return {
      mode: 'mixed',
      verdict: 'no cut data - nothing to judge',
      hints: ['the cut-density map is empty or fully junk; populate it with cutDensityMap(project) first']
    };
  }

  const windowSec = r6(windows[0].end - windows[0].start);
  let totalCuts = 0;
  let coveredSec = 0;
  let maxRunSec = 0;
  let runStart = null;
  let runEnd = null;
  let curRun = 0;
  let curStart = null;
  for (const w of windows) {
    const len = w.end - w.start;
    coveredSec += len;
    totalCuts += w.cuts;
    if (w.cuts === 0) {
      if (curStart === null) { curStart = w.start; curRun = 0; }
      curRun += len;
      if (curRun > maxRunSec + EPS) { maxRunSec = curRun; runStart = curStart; runEnd = w.end; }
    } else {
      curStart = null;
    }
  }

  const avgInterval = totalCuts > 0 ? coveredSec / totalCuts : Infinity;
  let mode;
  if (totalCuts === 0) {
    // No cuts at all: the whole mapped span is one cut-free run.
    mode = maxRunSec <= slowBandMax + EPS ? 'slow' : 'mixed';
  } else if (avgInterval <= fb[1] + EPS) {
    mode = 'fast';
  } else {
    mode = maxRunSec <= slowBandMax + EPS ? 'slow' : 'mixed';
  }

  const hints = [];
  if (mode === 'fast') {
    hints.push(`fast explanation pace: ~${fmt(avgInterval)}s per cut across ${windows.length} window${windows.length === 1 ? '' : 's'} of ${fmt(windowSec)}s (band ${fmt(fb[0])}-${fmt(fb[1])}s)`);
    if (avgInterval < fb[0] - EPS) {
      hints.push(`micro-cut pace (~${fmt(avgInterval)}s per cut) is FASTER than the ${fmt(fb[0])}-${fmt(fb[1])}s explanation band - verify every cut earns its place`);
    }
  } else if (mode === 'slow') {
    const pacePart = totalCuts > 0
      ? `~${fmt(avgInterval)}s per cut`
      : 'no cuts at all';
    hints.push(`slow-focus pace: ${pacePart}; longest cut-free run ${fmt(maxRunSec)}s stays within the ${fmt(slowBandMax)}s ceiling`);
  } else {
    const pacePart = totalCuts > 0
      ? `~${fmt(avgInterval)}s per cut on average`
      : 'no cuts at all';
    hints.push(`pace straddles the bands: ${pacePart}, fastBand ${fmt(fb[0])}-${fmt(fb[1])}s`);
    if (runStart !== null && maxRunSec > slowBandMax + EPS) {
      hints.push(`cut-free run ${mmss(runStart)}-${mmss(runEnd)} (${fmt(maxRunSec)}s) exceeds the ${fmt(slowBandMax)}s slow-focus ceiling - add a pattern interrupt there`);
    }
  }

  const verdict = mode === 'fast'
    ? `Fast micro-cut pace (~${fmt(avgInterval)}s per cut; ${fmt(fb[0])}-${fmt(fb[1])}s band)`
    : mode === 'slow'
      ? `Slow-focus pace (longest hold ${fmt(maxRunSec)}s within the ${fmt(slowBandMax)}s ceiling)`
      : `Mixed pacing (average cadence outside the fast band, longest hold ${fmt(maxRunSec)}s${maxRunSec > slowBandMax + EPS ? ` over the ${fmt(slowBandMax)}s ceiling` : ''})`;

  return { mode, verdict, hints };
}

// ============================================================================
// SPRINT 39B (task-78) - Retention & Pacing Toolkit GUI: pure session helpers.
// Extracted from the GUI (renderer/js/app.js) so the analysis composition, the
// silence-target decision and the suggestion targeting are unit-tested
// hermetically (tests/pacing.test.mjs) without a DOM - the S38-B beat.js
// precedent (snapClipBoundaries/beatCoverage). Same contract family as the
// engine above: pure, deterministic, junk-tolerant (never throws), inputs are
// never mutated.
// ============================================================================

/**
 * analysePacing - the one-call GUI analysis composition.
 *
 * Runs the four engine calls over the same project/opts and returns the whole
 * session snapshot the GUI caches in state.pacing:
 *   cutDensityMap(project, opts) -> holdAnalysis(project, opts) ->
 *   patternInterruptSuggestions(holds, project.markers, opts) ->
 *   pacingVerdict(map, opts)
 * Every opts field forwards to the matching engine call (windowSec,
 * holdThresholdSec, nearbySec, minSuggestSec, longHoldSec, hookMinGapSec,
 * fastBand, slowBandMax, silencesByMedia). A warnings array is created when
 * the caller does not supply one and handed to every call, so the composition
 * reports the engines' fallbacks in one place. Junk projects degrade to the
 * engines' empty outputs (empty map -> mixed/no-data verdict) - never throw.
 *
 * @param {object} project  the project model (never mutated)
 * @param {object} [opts]   forwarded engine opts
 * @returns {{map:Array, holds:Array, suggestions:Array, verdict:object, warnings:string[]}}
 */
export function analysePacing(project, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : [];
  const merged = { ...o, warnings };
  const map = cutDensityMap(project, merged);
  const holds = holdAnalysis(project, o);
  const suggestions = patternInterruptSuggestions(
    holds,
    (project && typeof project === 'object') ? project.markers : [],
    merged
  );
  const verdict = pacingVerdict(map, merged);
  return { map, holds, suggestions, verdict, warnings };
}

/**
 * pacingSilenceTargets - the media ids the pacing analysis wants silence data
 * for, in the order the GUI walks them.
 *
 * One entry per UNIQUE media bound to a usable clip of a VIDEO track (the
 * autoCutTargets precedence - video tracks are where silence detection runs),
 * cross-checked against the project's media list: unknown ids drop (nothing
 * to detect) and image media drop (stills carry no detectable audio). Sorted
 * by id for determinism. Junk projects -> [].
 *
 * @param {object} projectLike  the project model (never mutated)
 * @returns {string[]}  unique media ids, sorted
 */
export function pacingSilenceTargets(projectLike) {
  const p = (projectLike && typeof projectLike === 'object') ? projectLike : {};
  const mediaById = {};
  for (const m of Array.isArray(p.media) ? p.media : []) {
    if (m && typeof m === 'object' && m.id !== undefined && m.id !== null && m.id !== '') {
      mediaById[String(m.id)] = m;
    }
  }
  const out = new Set();
  for (const track of Array.isArray(p.tracks) ? p.tracks : []) {
    if (!track || typeof track !== 'object' || track.kind !== 'video') continue;
    for (const clip of Array.isArray(track.clips) ? track.clips : []) {
      const c = normClip(clip);
      if (!c || !c.mediaId) continue;
      const m = mediaById[c.mediaId];
      if (!m) continue; // unknown media: there is no file to detect on
      if (m.kind === 'image') continue; // stills carry no audio
      out.add(c.mediaId);
    }
  }
  return [...out].sort();
}

/**
 * resolveSuggestionTarget - which clip (and hold) a suggestion points at.
 *
 * The clip is the one COVERING suggestion.time (start <= t < start + duration,
 * EPS-inclusive): VIDEO tracks first (B-roll/main footage lives there - the
 * clipAtPlayhead precedence), then any other track; on equal precedence the
 * first match wins. The hold is the entry whose clipId matches AND that
 * contains the time (inclusive edges) - suggestions are hold midpoints, so
 * this is how the zoom-in apply finds its punch-in window. Locked tracks are
 * REPORTED (locked: true), never filtered - the caller decides. The returned
 * clip is the normClip snapshot; the GUI re-fetches the live clip by id before
 * mutating anything. Junk inputs -> { clip: null, ... }, never throws.
 *
 * @param {{time:number}} suggestion  a patternInterruptSuggestions entry
 * @param {object} projectLike  the project model (never mutated)
 * @param {Array} [holds]  holdAnalysis output (entries without a finite span drop)
 * @returns {{clip:object|null, trackId:string|null, locked:boolean, hold:{start:number, end:number}|null}}
 */
export function resolveSuggestionTarget(suggestion, projectLike, holds = []) {
  const empty = { clip: null, trackId: null, locked: false, hold: null };
  const s = (suggestion && typeof suggestion === 'object') ? suggestion : {};
  const time = Number(s.time);
  if (!Number.isFinite(time)) return empty;
  const p = (projectLike && typeof projectLike === 'object') ? projectLike : {};

  let best = null; // { clip, track, pass } - pass 0 = video track, 1 = any other
  for (const track of Array.isArray(p.tracks) ? p.tracks : []) {
    if (!track || typeof track !== 'object') continue;
    const pass = track.kind === 'video' ? 0 : 1;
    for (const clipRaw of Array.isArray(track.clips) ? track.clips : []) {
      const c = normClip(clipRaw);
      if (!c) continue;
      if (!(time >= c.start - EPS && time < c.start + c.duration + EPS)) continue;
      if (!best || pass < best.pass) best = { clip: c, track, pass };
    }
  }
  if (!best) return empty;

  let hold = null;
  for (const h of Array.isArray(holds) ? holds : []) {
    if (!h || typeof h !== 'object') continue;
    if (String(h.clipId) !== String(best.clip.id)) continue;
    const hs = Number(h.start);
    const he = Number(h.end);
    if (!Number.isFinite(hs) || !Number.isFinite(he) || !(he > hs)) continue;
    if (time >= hs - EPS && time <= he + EPS) { hold = { start: r3(hs), end: r3(he) }; break; }
  }

  const trackId = best.track.id === undefined || best.track.id === null ? null : String(best.track.id);
  return { clip: best.clip, trackId, locked: best.track.locked === true, hold };
}