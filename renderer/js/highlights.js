// renderer/js/highlights.js - Shorts Factory engine: deterministic highlight
// scoring + planning over data the app already produces (timeline clips, markers,
// beat grid, scene changes, detected silences).
//
// Pure ESM: no DOM access, no node: imports, no dependencies - importable from the
// renderer, the headless CLI (NOVACUT_CORE) and node --test alike. Inputs are never
// mutated; every function is deterministic (sorted iterations, stable tie-breaks).
//
// Time bases (mirroring renderer/js/autocut.js + renderer/js/scenes.js):
//   clip.start / clip.duration      -> TIMELINE seconds
//   clip.inPoint                    -> SOURCE seconds into the media file
//   clip.speed                      -> playback rate; used source duration = duration * speed
//   used source range               -> [inPoint, inPoint + duration * speed]
//   marker.time                     -> TIMELINE seconds
//   beats (project.beats.times)     -> TIMELINE seconds (as the GUI beat grid uses them)
//   scenesByMedia / silencesByMedia -> SOURCE seconds of the corresponding media file
//
// Signal shapes accepted by collectSignals / scoreSegments:
//   project.tracks[].clips[]  video-track clips (audio tracks are ignored)
//   project.markers[]         { id?, time, label? } - timeline seconds
//   project.beats?.times      number[] - timeline seconds
//   project.shortsScenes      optional scene cache { mediaId: [{ time, score }] } in
//                             SOURCE seconds (same shape as scenes.js allSceneData());
//                             overridable per call via opts.scenesByMedia
//   opts.silencesByMedia      optional { mediaId: [{ start, end, duration }] } in
//                             SOURCE seconds (same shape as the store's autoCut
//                             silence cache); forwarded to scoreSegments/planShorts
//
// Design notes (interpretations of the Shorts Factory spec):
//   - Candidate windows are confined to ONE video clip's timeline span (the clip
//     covering the anchor), so every window maps cleanly back to clip sub-ranges.
//   - padSec adds lead-in/out air around anchor-centred windows (marker / scene
//     cluster): the window half-width is targetSec/2 + padSec, clamped to the clip
//     span and capped at maxSec. Fallback windows use targetSec/2 (no anchor).
//   - Overlapping candidates are merged into their union; the merged candidate keeps
//     the HIGHEST score of the group (no re-scoring) and the union of reasons
//     (best candidate's reasons first, exact duplicates dropped). A union wider
//     than maxSec is shrunk around its centre.
//   - snapToClips trims each segment end INWARD to the nearest clip boundary
//     (start/end of any video clip); a trim is skipped when it would collapse the
//     segment or leave it shorter than minSec.
//   - Windows shorter than minSec are kept but penalised (shortPenalty), never
//     dropped; heavy-silence overlap (>= silenceShareMin of the window) is
//     penalised by silencePenalty.

export const HIGHLIGHT_DEFAULTS = {
  targetSec: 50,           // core window length around an anchor moment
  minSec: 15,              // a window shorter than this is penalised (not dropped)
  maxSec: 90,              // windows are never wider than this
  padSec: 2,               // lead-in/out air added around anchor-centred windows
  markerWeight: 10,        // base points for any marker inside the window
  sceneDensityWeight: 1.5, // points per scene change inside the window
  beatAlignWeight: 2,      // points per beat near the window start or centre
  hookLabelWeights: { hook: 3, gold: 3, funny: 2, best: 2, wow: 2 }, // case-insensitive substring match on the marker label
  // tuning extras:
  clusterGapSec: 5,        // consecutive scene changes at most this far apart form a cluster
  clusterMinChanges: 3,    // a run needs at least this many changes to become a cluster
  beatAlignTolSec: 0.5,    // a beat within this distance of the start/centre counts as aligned
  silencePenalty: 15,      // points subtracted when heavy silence covers the window
  silenceShareMin: 0.35,   // fraction of the window that must be silence to trigger the penalty
  shortPenalty: 8,         // points subtracted from windows shorter than minSec
  fallbackMinClipSec: 60,  // clips at least this long produce evenly spaced fallback windows
  count: 3                 // planShorts default number of shorts
};

const EPS = 1e-9;

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const num = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
const fmt = (x) => String(r6(x));

// "0:45" / "1:02:03" style, matching util.js fmtShort conventions (used by the
// suggestedTitle "Highlight @ mm:ss" fallback).
function mmss(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p2(m)}:${p2(ss)}` : `${m}:${p2(ss)}`;
}

// Mirrors scenes.js planSceneMarkers: scene changes this close to either end of a
// clip's used source range are boundary artefacts, not shot changes.
const EDGE_SEC = 0.05;

// ---------- defensive normalisation (inputs are never mutated) ----------

function normClip(clip, trackId) {
  if (!clip || typeof clip !== 'object') return null;
  if (clip.id === undefined || clip.id === null || clip.id === '') return null;
  if (clip.mediaId === undefined || clip.mediaId === null || clip.mediaId === '') return null;
  const startRaw = Number(clip.start);
  const durationRaw = Number(clip.duration);
  if (!Number.isFinite(startRaw) || !Number.isFinite(durationRaw) || !(durationRaw > 0)) return null;
  const speedRaw = Number(clip.speed);
  const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
  const inPointRaw = Number(clip.inPoint);
  return {
    id: clip.id,
    trackId: trackId ?? '',
    mediaId: clip.mediaId,
    start: Math.max(0, startRaw),
    duration: durationRaw,
    inPoint: Number.isFinite(inPointRaw) ? Math.max(0, inPointRaw) : 0,
    speed
  };
}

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

function cleanBeats(list) {
  const out = [];
  for (const b of Array.isArray(list) ? list : []) {
    const t = Number(b);
    if (Number.isFinite(t)) out.push(r6(t));
  }
  out.sort((a, b) => a - b);
  const dedup = []; // beat grids are strictly increasing in practice; drop exact repeats
  for (const t of out) {
    if (!dedup.length || t - dedup[dedup.length - 1] > EPS) dedup.push(t);
  }
  return dedup;
}

function cleanScenesByMedia(map) {
  const out = {};
  if (!map || typeof map !== 'object') return out;
  for (const [mediaId, scenes] of Object.entries(map)) {
    const clean = (Array.isArray(scenes) ? scenes : [])
      .filter(s => s && Number.isFinite(Number(s.time)) && Number(s.time) >= 0)
      .map(s => ({
        time: r6(Number(s.time)),
        // Number(null) is 0, so null/undefined must be excluded explicitly (scenes.js convention)
        score: s.score !== null && s.score !== undefined && Number.isFinite(Number(s.score)) ? r6(Number(s.score)) : null
      }))
      .sort((a, b) => a.time - b.time);
    if (clean.length) out[String(mediaId)] = clean;
  }
  return out;
}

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

function normalizeOpts(opts) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const d = HIGHLIGHT_DEFAULTS;
  const targetSec = Math.max(0.5, num(o.targetSec, d.targetSec));
  const minSec = Math.max(0, num(o.minSec, d.minSec));
  const maxSec = Math.max(minSec, num(o.maxSec, d.maxSec)); // maxSec < minSec is meaningless; lift maxSec
  const hookLabelWeights = {};
  const srcWeights = (o.hookLabelWeights && typeof o.hookLabelWeights === 'object') ? o.hookLabelWeights : d.hookLabelWeights;
  for (const [k, v] of Object.entries(srcWeights)) {
    const key = String(k).trim().toLowerCase();
    const w = Number(v);
    if (key && Number.isFinite(w) && w >= 0) hookLabelWeights[key] = w;
  }
  return {
    targetSec, minSec, maxSec,
    padSec: Math.max(0, num(o.padSec, d.padSec)),
    hookLabelWeights,
    markerWeight: Math.max(0, num(o.markerWeight, d.markerWeight)),
    sceneDensityWeight: Math.max(0, num(o.sceneDensityWeight, d.sceneDensityWeight)),
    beatAlignWeight: Math.max(0, num(o.beatAlignWeight, d.beatAlignWeight)),
    clusterGapSec: Math.max(EPS, num(o.clusterGapSec, d.clusterGapSec)),
    clusterMinChanges: Math.max(1, Math.floor(num(o.clusterMinChanges, d.clusterMinChanges))),
    beatAlignTolSec: Math.max(0, num(o.beatAlignTolSec, d.beatAlignTolSec)),
    silencePenalty: Math.max(0, num(o.silencePenalty, d.silencePenalty)),
    silenceShareMin: Math.min(1, Math.max(0, num(o.silenceShareMin, d.silenceShareMin))),
    shortPenalty: Math.max(0, num(o.shortPenalty, d.shortPenalty)),
    fallbackMinClipSec: Math.max(0, num(o.fallbackMinClipSec, d.fallbackMinClipSec))
  };
}

// ---------- geometry helpers ----------

// The video clip a timeline position sits on: the LATEST clip starting at or
// before t (ties: lowest id). Contiguous clips at an exact boundary belong to the
// later one. null when no video clip covers t.
function findCoveringClip(clips, t) {
  let best = null;
  for (const c of clips) {
    if (c.start - EPS <= t && t <= c.start + c.duration + EPS) {
      if (!best || c.start > best.start + EPS ||
          (Math.abs(c.start - best.start) <= EPS && String(c.id).localeCompare(String(best.id)) < 0)) {
        best = c;
      }
    }
  }
  return best;
}

// Scene-change times of a clip's media, mapped SOURCE -> TIMELINE seconds,
// excluding the EDGE_SEC bands at the used-range boundaries (scenes.js rule).
function clipSceneTimes(clip, scenesByMedia) {
  const scenes = scenesByMedia?.[clip.mediaId];
  if (!Array.isArray(scenes) || !scenes.length) return [];
  const usedStart = clip.inPoint;
  const usedEnd = clip.inPoint + clip.duration * clip.speed;
  const out = [];
  for (const s of scenes) {
    const t = Number(s && s.time);
    if (!Number.isFinite(t)) continue;
    if (t <= usedStart + EDGE_SEC || t >= usedEnd - EDGE_SEC) continue;
    out.push(clip.start + (t - clip.inPoint) / clip.speed);
  }
  out.sort((a, b) => a - b);
  return out;
}

// Overlap seconds between timeline range [start, end] and the clip's media
// silences (SOURCE seconds) mapped into timeline seconds.
function silenceOverlapSec(clip, silences, start, end) {
  let overlap = 0;
  for (const s of silences) {
    const ta = clip.start + (s.start - clip.inPoint) / clip.speed;
    const tb = clip.start + (s.end - clip.inPoint) / clip.speed;
    const lo = Math.max(start, ta);
    const hi = Math.min(end, tb);
    if (hi > lo) overlap += hi - lo;
  }
  return overlap;
}

// Window of half-width `half` around anchorT, clamped to [spanStart, spanEnd],
// capped at maxSec and grown towards minSec - all pivoting on the anchor so the
// anchor moment stays inside the window whenever the span allows it.
function clampWindow(anchorT, half, spanStart, spanEnd, o) {
  let lo = Math.max(spanStart, anchorT - half);
  let hi = Math.min(spanEnd, anchorT + half);
  if (hi - lo > o.maxSec + EPS) {
    lo = Math.max(spanStart, anchorT - o.maxSec / 2);
    hi = Math.min(spanEnd, anchorT + o.maxSec / 2);
  }
  if (hi - lo < o.minSec - EPS) {
    const lo2 = Math.max(spanStart, anchorT - o.minSec / 2);
    const hi2 = Math.min(spanEnd, anchorT + o.minSec / 2);
    if (hi2 - lo2 > hi - lo + EPS) { lo = lo2; hi = hi2; }
  }
  return [r6(lo), r6(hi)];
}

// ---------- signal extraction ----------

// Extract the scoring signals from a project-shaped object. Defensive: missing or
// malformed pieces become empty signals; audio tracks are ignored; nothing in the
// input is mutated. Returns fresh copies only.
export function collectSignals(projectLike, opts = {}) {
  const p = (projectLike && typeof projectLike === 'object') ? projectLike : {};
  const o = (opts && typeof opts === 'object') ? opts : {};
  const videoClips = [];
  for (const track of Array.isArray(p.tracks) ? p.tracks : []) {
    if (!track || typeof track !== 'object') continue;
    if (track.kind === 'audio') continue; // audio tracks never host short candidates
    for (const clip of Array.isArray(track.clips) ? track.clips : []) {
      const c = normClip(clip, track.id);
      if (c) videoClips.push(c);
    }
  }
  videoClips.sort((a, b) => (a.start - b.start) || String(a.id).localeCompare(String(b.id)));
  const scenesSource = (o.scenesByMedia && typeof o.scenesByMedia === 'object')
    ? o.scenesByMedia
    : (p.shortsScenes && typeof p.shortsScenes === 'object' ? p.shortsScenes : null);
  return {
    markers: cleanMarkers(p.markers),
    beats: cleanBeats(p.beats && p.beats.times),
    scenesByMedia: cleanScenesByMedia(scenesSource),
    videoClips,
    silencesByMedia: cleanSilencesByMedia(o.silencesByMedia)
  };
}

// ---------- scoring ----------

function scoreWindow(c, ctx) {
  const { o, markers, beats, silencesByMedia } = ctx;
  const { start, end } = c;
  const dur = end - start;
  let score = 0;
  const reasons = [];
  // S32-A (task-65): structured score breakdown - the ACTUAL signed contributions
  // to `score` (no re-scoring; the arithmetic below is byte-identical to the
  // frozen S7 one, the ledger just mirrors it). Invariant:
  //   base + markerWeight + sceneDensity + beatAlignment + silencePenalty
  //     + shortPenalty === total (up to the engine's r6 / 1e-6 numeric contract).
  const bd = { base: 0, markerWeight: 0, sceneDensity: 0, beatAlignment: 0, silencePenalty: 0, shortPenalty: 0 };

  // markers inside the window (the anchor marker is always one of them)
  for (const m of markers) {
    if (m.time < start - EPS || m.time > end + EPS) continue;
    const labelLower = m.label.toLowerCase();
    let extra = 0;
    const matched = [];
    for (const [key, w] of Object.entries(o.hookLabelWeights)) {
      if (key && labelLower.includes(key)) { extra += w; matched.push(`${key} +${fmt(w)}`); }
    }
    const total = o.markerWeight + extra;
    score += total;
    bd.markerWeight += total;
    const labelPart = m.label ? ` "${m.label}"` : '';
    const matchPart = matched.length ? ` (${matched.join(', ')})` : '';
    reasons.push(`marker @ ${mmss(m.time)}${labelPart}${matchPart} +${fmt(total)}`);
  }

  // scene-change density inside the window
  let sceneCount = 0;
  for (const t of ctx.getSceneTimes(c.clip)) {
    if (t >= start - EPS && t <= end + EPS) sceneCount++;
  }
  if (sceneCount > 0) {
    const pts = o.sceneDensityWeight * sceneCount;
    score += pts;
    bd.sceneDensity = pts;
    reasons.push(`scene density: ${sceneCount} change${sceneCount === 1 ? '' : 's'} +${fmt(pts)}`);
  }

  // beat alignment: beats near the window start or centre count once each
  const center = (start + end) / 2;
  let beatCount = 0;
  for (const b of beats) {
    if (Math.abs(b - start) <= o.beatAlignTolSec + EPS || Math.abs(b - center) <= o.beatAlignTolSec + EPS) beatCount++;
  }
  if (beatCount > 0) {
    const pts = o.beatAlignWeight * beatCount;
    score += pts;
    bd.beatAlignment = pts;
    reasons.push(`beat align: ${beatCount} near start/center +${fmt(pts)}`);
  }

  // penalty: heavy silence overlap
  const silences = silencesByMedia ? silencesByMedia[c.clip.mediaId] : null;
  if (Array.isArray(silences) && silences.length && dur > EPS) {
    const share = silenceOverlapSec(c.clip, silences, start, end) / dur;
    if (share >= o.silenceShareMin - EPS) {
      score -= o.silencePenalty;
      bd.silencePenalty = -o.silencePenalty;
      reasons.push(`heavy silence overlap ${Math.round(share * 100)}% -${fmt(o.silencePenalty)}`);
    }
  }

  // penalty: shorter than minSec (kept, not dropped)
  if (dur < o.minSec - EPS) {
    score -= o.shortPenalty;
    bd.shortPenalty = -o.shortPenalty;
    reasons.push(`shorter than minSec (${fmt(dur)}s < ${fmt(o.minSec)}s) -${fmt(o.shortPenalty)}`);
  }

  return {
    score: r6(score),
    reasons,
    breakdown: {
      base: r6(bd.base),                       // baseline slot: the S7 engine has no base term (always 0)
      markerWeight: r6(bd.markerWeight),       // sum of marker points in the window (base weight + hook-label extras)
      sceneDensity: r6(bd.sceneDensity),       // sceneDensityWeight * scene changes inside the window
      beatAlignment: r6(bd.beatAlignment),     // beatAlignWeight * beats near start/centre
      silencePenalty: r6(bd.silencePenalty),   // negative when heavy-silence fires, else 0
      shortPenalty: r6(bd.shortPenalty),       // negative when the window is shorter than minSec, else 0
      total: r6(score)
    }
  };
}

// Merge overlapping candidates: union span, highest score kept (no re-scoring),
// reasons unioned (best candidate's reasons first, exact duplicates dropped).
// Unions wider than maxSec shrink around their centre. Result sorted by score
// desc with a stable tie-break by start.
function mergeCandidates(list, o) {
  const sorted = list.slice().sort((a, b) =>
    (a.start - b.start) || (a.end - b.end) || (b.score - a.score));
  const groups = [];
  for (const c of sorted) {
    const g = groups[groups.length - 1];
    if (g && c.start <= g.end + EPS) {
      g.end = Math.max(g.end, c.end);
      if (c.score > g.best.score) g.best = c; // strictly greater: ties keep the earlier (start-ordered) candidate
      g.members.push(c);
    } else {
      groups.push({ start: c.start, end: c.end, best: c, members: [c] });
    }
  }
  const out = [];
  for (const g of groups) {
    let { start, end } = g;
    if (end - start > o.maxSec + EPS) {
      const center = (start + end) / 2;
      start = center - o.maxSec / 2;
      end = center + o.maxSec / 2;
    }
    // reasons: best candidate first, then the rest in encounter order, deduped
    const reasons = [];
    const seen = new Set();
    for (const r of g.best.reasons) {
      if (!seen.has(r)) { seen.add(r); reasons.push(r); }
    }
    for (const m of g.members) {
      if (m === g.best) continue;
      for (const r of m.reasons) {
        if (!seen.has(r)) { seen.add(r); reasons.push(r); }
      }
    }
    out.push({
      start: r6(start),
      end: r6(end),
      duration: r6(end - start),
      score: g.best.score,
      reasons,
      anchor: g.best.anchor,
      breakdown: g.best.breakdown // S32-A: the ledger of the candidate the score came from (no re-scoring)
    });
  }
  out.sort((a, b) => (b.score - a.score) || (a.start - b.start));
  return out;
}

// Score candidate segments over the given signals. Pure: inputs never mutated.
// The first argument accepts a collectSignals result (videoClips key) or a bare
// { clips, markers, beats, scenesByMedia, silencesByMedia? } object.
//
// Candidate windows:
//   (a) around each marker (marker +/- (targetSec/2 + padSec), clamped to the
//       covering clip's timeline span);
//   (b) around dense scene-change clusters (runs of >= clusterMinChanges scene
//       times with consecutive gaps <= clusterGapSec, mapped into timeline
//       seconds), when scene data exists;
//   (c) evenly spaced fallback windows over clips at least fallbackMinClipSec
//       long - only when (a) and (b) yield nothing.
//
// Returns [{ start, end, duration, score, reasons: [string], anchor,
//            breakdown }] sorted by score desc, ties broken by start asc.
// anchor is { type: 'marker', markerId, time, label, clipId } |
// { type: 'scene', clipId, center, count } | { type: 'window', clipId, index,
// count }. breakdown (S32-A, additive) is the signed-component ledger
// { base, markerWeight, sceneDensity, beatAlignment, silencePenalty,
// shortPenalty, total } whose fields sum to total (=== score); see scoreWindow.
export function scoreSegments(signals, opts = {}) {
  const o = normalizeOpts(opts);
  const raw = (signals && typeof signals === 'object') ? signals : {};
  // accepts both the collectSignals shape (videoClips) and a bare { clips, ... }
  const clipSource = Array.isArray(raw.clips) ? raw.clips
    : (Array.isArray(raw.videoClips) ? raw.videoClips : []);
  const clips = clipSource
    .map(c => normClip(c, c && c.trackId))
    .filter(Boolean);
  clips.sort((a, b) => (a.start - b.start) || String(a.id).localeCompare(String(b.id)));
  const markers = cleanMarkers(raw.markers);
  const beats = cleanBeats(raw.beats);
  const scenesByMedia = cleanScenesByMedia(raw.scenesByMedia);
  const silencesByMedia = cleanSilencesByMedia(raw.silencesByMedia);

  const sceneTimesByClip = new Map();
  const getSceneTimes = (clip) => {
    if (!sceneTimesByClip.has(clip.id)) sceneTimesByClip.set(clip.id, clipSceneTimes(clip, scenesByMedia));
    return sceneTimesByClip.get(clip.id);
  };
  const ctx = { o, markers, beats, silencesByMedia, getSceneTimes };

  const candidates = [];
  const half = o.targetSec / 2 + o.padSec;

  // (a) marker windows
  for (const m of markers) {
    const clip = findCoveringClip(clips, m.time);
    if (!clip) continue; // marker not on top of any video clip
    const [start, end] = clampWindow(m.time, half, clip.start, clip.start + clip.duration, o);
    candidates.push({
      start, end, clip,
      anchor: { type: 'marker', markerId: m.id, time: m.time, label: m.label, clipId: clip.id }
    });
  }

  // (b) dense scene-change clusters
  for (const clip of clips) {
    const times = getSceneTimes(clip);
    let i = 0;
    while (i < times.length) {
      let j = i;
      while (j + 1 < times.length && times[j + 1] - times[j] <= o.clusterGapSec + EPS) j++;
      const count = j - i + 1;
      if (count >= o.clusterMinChanges) {
        const center = (times[i] + times[j]) / 2;
        const [start, end] = clampWindow(center, half, clip.start, clip.start + clip.duration, o);
        candidates.push({
          start, end, clip,
          anchor: { type: 'scene', clipId: clip.id, center: r6(center), count }
        });
      }
      i = j + 1;
    }
  }

  // (c) evenly spaced fallback windows over long clips
  if (!candidates.length) {
    for (const clip of clips) {
      if (clip.duration < o.fallbackMinClipSec - EPS) continue;
      const k = Math.floor(clip.duration / o.targetSec);
      if (k < 1) continue;
      for (let idx = 0; idx < k; idx++) {
        const center = clip.start + (clip.duration * (idx + 0.5)) / k;
        const [start, end] = clampWindow(center, o.targetSec / 2, clip.start, clip.start + clip.duration, o);
        candidates.push({
          start, end, clip,
          anchor: { type: 'window', clipId: clip.id, index: idx, count: k }
        });
      }
    }
  }

  const scored = candidates.map(c => ({
    start: c.start,
    end: c.end,
    duration: r6(c.end - c.start),
    anchor: c.anchor,
    ...scoreWindow(c, ctx)
  }));
  return mergeCandidates(scored, o);
}

// ---------- planning ----------

// Trim a segment end INWARD to the nearest clip boundary (start/end of any video
// clip). A trim is skipped when it would collapse the segment or leave it shorter
// than minSec; a fully degenerate result keeps the original segment.
function snapSegment(start, end, boundaries, minSec) {
  let s = start;
  let e = end;
  let sb = null;
  for (const b of boundaries) { if (b >= start - EPS) { sb = b; break; } }
  if (sb !== null && sb < end - EPS && (end - sb) >= minSec - EPS) s = sb;
  let eb = null;
  for (const b of boundaries) { if (b <= end + EPS) eb = b; else break; }
  if (eb !== null && eb > s + EPS && (eb - s) >= minSec - EPS) e = eb;
  if (s >= e - EPS) return [start, end];
  return [r6(s), r6(e)];
}

// Plan the top non-overlapping shorts for a project. Pure: inputs never mutated.
//
// Returns { shorts: [{ start, end, duration, score, reasons, breakdown,
//            suggestedTitle, titleText, coverSource,
//            clips: [{ clipId, mediaId, start, end, inPoint }] }], warnings: [] }
//   - top opts.count (default 3) segments by score, greedily non-overlapping
//     (scoreSegments already merges overlaps, so selection order is by score desc)
//   - clips lists the timeline clips (sub-ranges of them) intersecting the short;
//     start/end are TIMELINE seconds, inPoint the SOURCE seconds into the media:
//       inPoint = clip.inPoint + (subStart - clip.start) * clip.speed
//   - suggestedTitle: the marker label when the segment is marker-anchored (and
//     the label is non-empty), else "Highlight @ mm:ss" of the segment start
//   - opts.snapToClips !== false trims segment ends inward to clip boundaries
//   - S32-A (additive): opts.coverSource (normalizeCoverSource-validated, applied
//     to every short; junk -> default { type: 'frame' } + warning) and
//     opts.titleText (non-empty string applied to every short; junk ->
//     suggestedTitle + warning) override the per-short defaults
export function planShorts(projectLike, rawOpts = {}) {
  const opts = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const o = normalizeOpts(opts);
  const warnings = [];
  const sig = collectSignals(projectLike, opts);
  const { videoClips, markers } = sig;

  if (!videoClips.length) warnings.push('no video clips found - nothing to plan');
  let orphan = 0;
  for (const m of markers) if (!findCoveringClip(videoClips, m.time)) orphan++;
  if (orphan > 0) warnings.push(`${orphan} marker(s) ignored: not inside any video clip`);

  const segments = scoreSegments(sig, opts);
  if (!segments.length && videoClips.length) warnings.push('no highlight candidates - clips may be too short');

  // S32-A (task-65): per-short cover/title overrides (ADDITIVE model fields).
  // opts.coverSource / opts.titleText apply to every planned short; junk values
  // fall back to the defaults ({ type: 'frame' } / suggestedTitle) with a
  // warning. Per-short variation is the GUI's job (it owns the plan objects).
  let coverOverride = null;
  if (opts.coverSource !== undefined && opts.coverSource !== null && opts.coverSource !== '') {
    coverOverride = normalizeCoverSource(opts.coverSource, warnings);
  }
  let titleOverride = null;
  if (opts.titleText !== undefined && opts.titleText !== null && opts.titleText !== '') {
    if (typeof opts.titleText === 'string' && opts.titleText.trim()) {
      titleOverride = String(opts.titleText);
    } else {
      warnings.push(`invalid titleText ${JSON.stringify(opts.titleText)} - using suggestedTitle`);
    }
  }

  const count = Math.max(0, Math.floor(num(opts.count, HIGHLIGHT_DEFAULTS.count)));
  const accepted = [];
  for (const seg of segments) {
    if (accepted.length >= count) break;
    if (accepted.some(a => seg.start < a.end - EPS && seg.end > a.start + EPS)) continue;
    accepted.push(seg);
  }

  if (opts.snapToClips !== false && accepted.length) {
    const bounds = [];
    for (const c of videoClips) bounds.push(c.start, c.start + c.duration);
    bounds.sort((a, b) => a - b);
    const dedup = [];
    for (const b of bounds) { if (!dedup.length || b - dedup[dedup.length - 1] > EPS) dedup.push(b); }
    for (let i = 0; i < accepted.length; i++) {
      const seg = accepted[i];
      const [ns, ne] = snapSegment(seg.start, seg.end, dedup, o.minSec);
      if (ns !== seg.start || ne !== seg.end) {
        accepted[i] = { ...seg, start: ns, end: ne, duration: r6(ne - ns) };
      }
    }
  }

  const shorts = accepted.map(seg => {
    const clips = [];
    for (const c of videoClips) {
      const is = Math.max(seg.start, c.start);
      const ie = Math.min(seg.end, c.start + c.duration);
      if (ie - is > EPS) {
        clips.push({
          clipId: c.id,
          mediaId: c.mediaId,
          start: r6(is),
          end: r6(ie),
          inPoint: r6(c.inPoint + (is - c.start) * c.speed)
        });
      }
    }
    const label = (seg.anchor && seg.anchor.type === 'marker' && seg.anchor.label)
      ? String(seg.anchor.label).trim() : '';
    const suggestedTitle = label || `Highlight @ ${mmss(seg.start)}`;
    return {
      start: r6(seg.start),
      end: r6(seg.end),
      duration: r6(seg.end - seg.start),
      score: seg.score,
      reasons: seg.reasons.slice(),
      breakdown: seg.breakdown ? { ...seg.breakdown } : undefined, // S32-A: score ledger (additive)
      suggestedTitle,
      titleText: titleOverride || suggestedTitle, // S32-A: on-screen title text (additive)
      coverSource: coverOverride ? { ...coverOverride } : { type: 'frame' }, // S32-A: cover source (additive, default frame)
      clips
    };
  });

  return { shorts, warnings };
}

// ============================================================================
// SPRINT 32A (task-65) - Shorts Factory v2 engine helpers, appended. Same pure
// contract as the module above (no DOM, no node:, no dependencies; inputs never
// mutated; deterministic). The S32-A additions:
//   - reframeCropX: deterministic 9:16 crop-window planner (reframe bias)
//   - normalizeCoverSource: per-short cover-source model normaliser
// ============================================================================

// The reframe bias ids reframeCropX / buildShortExportPlan accept.
export const REFRAME_BIAS_IDS = ['left', 'center', 'right'];

// The per-short cover-source types normalizeCoverSource accepts:
//   { type: 'frame', time? }  - grab a still frame (time: SOURCE seconds into
//                              the media; omitted -> the consumer's default,
//                              typically the short's start)
//   { type: 'card', style? }  - a generated title/branded card (style: opaque
//                              style reference, e.g. a preset id)
//   { type: 'plan', planId? } - reuse another saved plan's cover
export const COVER_SOURCE_TYPES = ['frame', 'card', 'plan'];

// S32-A (task-65): per-short cover-source normaliser. Junk/unknown input -> the
// default { type: 'frame' }; when a warnings array is supplied the fallback is
// announced there (house convention). Optional fields ride only when valid:
// time (finite number >= 0, r6-rounded), style / planId (non-empty, String-
// coerced). Returns a FRESH object; the input is never mutated.
export function normalizeCoverSource(raw, warnings) {
  const warn = (msg) => { if (Array.isArray(warnings)) warnings.push(msg); };
  const provided = raw !== undefined && raw !== null && raw !== '';
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : null;
  if (provided && !src) {
    warn(`invalid coverSource ${JSON.stringify(raw)} - using { type: "frame" }`);
    return { type: 'frame' };
  }
  const type = src ? String(src.type === undefined || src.type === null ? '' : src.type).trim().toLowerCase() : '';
  if (!COVER_SOURCE_TYPES.includes(type)) {
    if (provided) warn(`unknown coverSource type ${JSON.stringify(src.type)} - using { type: "frame" }`);
    return { type: 'frame' };
  }
  const out = { type };
  if (type === 'frame') {
    const t = Number(src.time);
    if (src.time !== undefined && src.time !== null && src.time !== '' && Number.isFinite(t) && t >= 0) out.time = r6(t);
  } else if (type === 'card') {
    if (src.style !== undefined && src.style !== null && src.style !== '') out.style = String(src.style);
  } else { // 'plan'
    if (src.planId !== undefined && src.planId !== null && src.planId !== '') out.planId = String(src.planId);
  }
  return out;
}

// S32-A (task-65): deterministic crop-window planner for vertical reframes.
//
// Geometry: the crop window keeps the TARGET aspect ratio. Its width is
//   windowWidth = min(sourceW, sourceH * (targetW / targetH))
// (for the canonical 16:9 -> 9:16 case: min(sourceW, sourceH * 9 / 16); e.g.
// 1920x1080 source -> a 607.5px-wide window). The bias picks where the window
// sits horizontally, over the range [0, maxX] with maxX = max(0, sourceW -
// windowWidth):
//   left   -> x = 0
//   center -> x = maxX / 2
//   right  -> x = maxX
// The result is clamped to [0, maxX] and r6-rounded. Junk bias (or no bias) ->
// center; junk dims fall back to 1920x1080 -> 1080x1920 (the Shorts Factory
// target shape). When a warnings array is supplied, junk provided dims / bias
// are announced there (absent values are plain defaults, no warning - house
// convention). Returns the crop x offset as a number. Pure + deterministic.
//
// motionHint (optional): RESERVED. True motion tracking is OUT OF SCOPE here -
// the bias IS the user control (left/center/right). A future deterministic
// motion analysis (e.g. a centroid trace over the detected scene changes) may
// feed motionHint in to nudge the window; it is accepted and ignored for now,
// and never affects the output.
export function reframeCropX(rawIn, warnings) {
  const warn = (msg) => { if (Array.isArray(warnings)) warnings.push(msg); };
  const inObj = (rawIn && typeof rawIn === 'object' && !Array.isArray(rawIn)) ? rawIn : {};
  const pos = (raw, dflt, key) => {
    if (raw === undefined || raw === null || raw === '') return dflt;
    const n = Number(raw);
    if (!Number.isFinite(n) || !(n > 0)) {
      warn(`invalid reframe ${key} ${JSON.stringify(raw)} - using ${dflt}`);
      return dflt;
    }
    return n;
  };
  const sourceW = pos(inObj.sourceW, 1920, 'sourceW');
  const sourceH = pos(inObj.sourceH, 1080, 'sourceH');
  const targetW = pos(inObj.targetW, 1080, 'targetW');
  const targetH = pos(inObj.targetH, 1920, 'targetH');

  const windowWidth = Math.min(sourceW, sourceH * (targetW / targetH));
  const maxX = Math.max(0, sourceW - windowWidth);

  const biasRaw = inObj.bias;
  let bias = (biasRaw === undefined || biasRaw === null || biasRaw === '')
    ? 'center' : String(biasRaw).trim().toLowerCase();
  if (!REFRAME_BIAS_IDS.includes(bias)) {
    warn(`invalid reframe bias ${JSON.stringify(biasRaw)} - using "center"`);
    bias = 'center';
  }

  // motionHint: reserved (see the note above) - deliberately unused.
  let x;
  if (bias === 'left') x = 0;
  else if (bias === 'right') x = maxX;
  else x = maxX / 2;
  x = Math.min(Math.max(x, 0), maxX); // defensive clamp (holds by construction)
  return r6(x);
}

// ---------- summary ----------

// { count, totalSec, avgScore } over a planShorts result.
export function shortsSummary(plan) {
  const shorts = (plan && Array.isArray(plan.shorts)) ? plan.shorts : [];
  const count = shorts.length;
  let totalSec = 0;
  let scoreSum = 0;
  for (const s of shorts) {
    totalSec += Number(s.duration) || 0;
    scoreSum += Number(s.score) || 0;
  }
  return { count, totalSec: r6(totalSec), avgScore: count ? r6(scoreSum / count) : 0 };
}

// ============================================================================
// SPRINT 32B (task-68) - Shorts Factory v2 GUI support helpers, appended.
// Same pure contract as the module above (no DOM, no node:, no dependencies;
// inputs never mutated; deterministic). The GUI's "why this score" panel
// (renderer/js/app.js) consumes these so the breakdown display shares one
// tested code path with the engine's ledger.
// ============================================================================

// The six signed breakdown components in DISPLAY order (base first, penalties
// last). `total` is deliberately absent: the consumer emphasises it separately
// (it equals `score` - see the scoreWindow ledger invariant).
export const BREAKDOWN_COMPONENT_KEYS = [
  'base', 'markerWeight', 'sceneDensity', 'beatAlignment', 'silencePenalty', 'shortPenalty'
];

// breakdownComponents(bd) -> [{ key, value }]
//
// The ordered component list for the score-breakdown display: one entry per
// BREAKDOWN_COMPONENT_KEYS member that carries a finite numeric value on `bd`,
// in that key order. Missing / non-finite / junk entries are SKIPPED (a
// partially-formed ledger still renders what it has); `total` is never
// included. Returns a fresh array; the input is never mutated. Pure.
export function breakdownComponents(bd) {
  const src = (bd && typeof bd === 'object' && !Array.isArray(bd)) ? bd : null;
  const out = [];
  if (!src) return out;
  for (const key of BREAKDOWN_COMPONENT_KEYS) {
    const v = Number(src[key]);
    if (Number.isFinite(v)) out.push({ key, value: v });
  }
  return out;
}

// ============================================================================
// SPRINT 41 (task-80 item 5) - MOTION-AWARE cropX consumption, appended. Same
// pure contract as the module above (no DOM, no node:, no dependencies; inputs
// never mutated; deterministic). This is the engine half of the deterministic
// column-energy motion analysis the S32-A reframeCropX header RESERVED
// motionHint for ("a centroid trace ... may feed motionHint in to nudge the
// window"). The analysis chain:
//
//   1. main.js 'motion:analyze' IPC runs ffmpeg ONCE per request: the source
//      decodes to N downscaled GRAYSCALE frames emitted as rawvideo (the cost
//      control - MOTION_ANALYSIS_DEFAULTS below; the bytes ride back base64).
//   2. columnEnergyFromGrayFrames: per-column temporal variance (the motion
//      signal - a column whose pixels change across frames has motion in it).
//   3. centroidFromColumnEnergy: the energy-weighted column centroid in [0,1].
//   4. motionBiasFromCentroid: the centroid maps to a reframe bias id
//      ('left' | 'center' | 'right') - the bias HINT buildShortExportPlan
//      consumes as its DEFAULT when no user bias was supplied (user choice
//      always wins; see shortspipeline.js S41 resolution order).
//
// Accuracy trade-off (documented per task-80): this is a coarse luminance-
// variance signal, not object tracking. It answers "where in the frame does
// picture change happen", NOT "where is the subject" - a busy background on
// one side drags the centroid that way. It is a DEFAULT nudge for the crop
// window, never a user-choice override, and the GUI says so in the bias note.
// ============================================================================

// The analysis geometry the GUI/IPC feed (cost contract): N downscaled
// grayscale frames. 32x18 gray = 576 bytes/frame; the 12-frame default is
// 6.75 KB of rawvideo regardless of source resolution - the ffmpeg decode is
// the real cost and it is bounded by the IPC's -ss/-t window + timeout.
// Bigger width = finer centroid resolution (linear in bytes); the default is
// the documented judgement point (32 columns keep the centroid meaningful
// without drowning it in per-pixel noise).
export const MOTION_ANALYSIS_DEFAULTS = Object.freeze({
  width: 32,
  height: 18,
  frames: 12,
  defaultWindowSec: 10 // when the caller supplies no range, sample this long
});

// columnEnergyFromGrayFrames(gray, width, height, frameCount) -> number[] | null
//
// Per-column temporal motion energy from raw grayscale frames: for every
// column x, the MEAN OVER ROWS of the per-pixel VARIANCE ACROSS FRAMES.
// (var_f of pixel (x,y) over the N frames, averaged over y) - a column earns
// energy where ANY row changes between frames, so motion in the top, middle
// or bottom of the frame all count. Returns one non-negative number per
// column (width entries), or null on unusable input: missing/short byte
// buffer, non-positive dims. Junk byte entries coerce to 0 (never throw).
// Inputs are never mutated. Pure + deterministic.
export function columnEnergyFromGrayFrames(gray, width, height, frameCount) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  const n = Math.floor(Number(frameCount));
  if (!(w > 0) || !(h > 0) || !(n > 0)) return null;
  const perFrame = w * h;
  const required = perFrame * n;
  if (!gray || typeof gray.length !== 'number' || gray.length < required) return null;
  const byte = (f, y, x) => {
    const v = Number(gray[f * perFrame + y * w + x]);
    return Number.isFinite(v) ? v : 0;
  };
  const out = [];
  for (let x = 0; x < w; x++) {
    let colEnergy = 0;
    for (let y = 0; y < h; y++) {
      // mean of the column-pixel across frames
      let mean = 0;
      for (let f = 0; f < n; f++) mean += byte(f, y, x);
      mean /= n;
      // variance across frames
      let varSum = 0;
      for (let f = 0; f < n; f++) {
        const d = byte(f, y, x) - mean;
        varSum += d * d;
      }
      colEnergy += varSum / n;
    }
    out.push(colEnergy / h); // mean over rows -> one energy per column
  }
  return out;
}

// centroidFromColumnEnergy(columnEnergy) -> number | null
//
// The energy-weighted centroid of a per-column energy list, normalized to
// [0, 1] (0 = leftmost column, 1 = rightmost column):
//   centroid = SUM(i * e_i) / (SUM(e_i) * (len - 1))
// Junk entries coerce to 0 (never throw). A non-positive total energy means
// "no motion signal anywhere" -> null (the caller falls back to the user
// bias - an all-static clip must NOT fabricate a center pull; null is the
// honest "the analysis has nothing to say"). A single-column list with
// signal reads 0.5 (no spatial spread to weigh). r6-rounded. Pure.
export function centroidFromColumnEnergy(columnEnergy) {
  const list = Array.isArray(columnEnergy) ? columnEnergy : [];
  const energies = list.map(v => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  });
  const len = energies.length;
  if (!len) return null;
  let total = 0;
  let weighted = 0;
  for (let i = 0; i < len; i++) {
    total += energies[i];
    weighted += i * energies[i];
  }
  if (!(total > 0)) return null; // no motion signal - null, not a fake center
  if (len === 1) return 0.5;
  return r6(weighted / (total * (len - 1)));
}

// motionBiasFromCentroid(centroid, warnings) -> 'left' | 'center' | 'right' | null
//
// Maps a [0,1] centroid to the reframe bias id (REFRAME_BIAS_IDS). Thresholds
// are documented judgement (task-80): the centroid below MOTION_BIAS_LEFT_MAX
// reads "motion lives on the left" -> 'left', above MOTION_BIAS_RIGHT_MIN
// -> 'right', between -> 'center'. A null centroid (no motion signal) reads
// null with NO warning (the absence is a legitimate result, the caller falls
// back to the user bias). A junk centroid warns (when the array is supplied)
// and reads null - a broken hint never fabricates a bias. Pure.
export const MOTION_BIAS_LEFT_MAX = 1 / 3;
export const MOTION_BIAS_RIGHT_MIN = 2 / 3;
export function motionBiasFromCentroid(centroid, warnings) {
  const warn = (msg) => { if (Array.isArray(warnings)) warnings.push(msg); };
  if (centroid === null || centroid === undefined) return null; // no signal: quiet null
  const c = Number(centroid);
  if (!Number.isFinite(c)) {
    warn(`motion centroid ${JSON.stringify(centroid)} is not a number - no bias hint`);
    return null;
  }
  if (c < 0 || c > 1) {
    warn(`motion centroid ${c} is outside [0, 1] - clamping`);
  }
  const clamped = Math.min(1, Math.max(0, c));
  if (clamped < MOTION_BIAS_LEFT_MAX) return 'left';
  if (clamped > MOTION_BIAS_RIGHT_MIN) return 'right';
  return 'center';
}