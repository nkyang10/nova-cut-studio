// renderer/js/scenes.js - scene-change detection engine + timeline marker planning.
// Pure ESM, import-safe from BOTH the renderer (DOM) and the headless CLI (cli.mjs
// loads it via NOVACUT_CORE). No DOM access, no top-level node: imports - the only
// node: dependency (child_process, inside detectScenes) is loaded lazily so the
// module can be parsed/imported in a browser bundle without breaking.
//
// Clip semantics mirror renderer/js/autocut.js:
//   clip.start / clip.duration  -> TIMELINE seconds
//   clip.inPoint                -> SOURCE seconds into the media file
//   clip.speed                  -> playback rate; used source duration = duration * speed
//   used source range           -> [inPoint, inPoint + duration * speed]
// scenesByMedia entries are SOURCE seconds of the corresponding media file.

export const SCENE_DEFAULTS = {
  threshold: 0.35    // select='gt(scene,T)' scene-score threshold (0..1)
};

// Scenes within this many SOURCE seconds of either end of a clip's used range are
// dropped: a "cut" that close to the clip head/tail is an artifact of the clip
// boundary, not a shot change the creator would want to mark.
const EDGE_SEC = 0.05;

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const num = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);

// ---------- showinfo stderr parsing ----------

// Parse FFmpeg select='gt(scene,T)',showinfo stderr output. Understands lines such
// as
//   [Parsed_showinfo_1 @ 00000222ac26f1c0] n:   0 pts:  12800 pts_time:1  duration: ...
// and, on newer builds that attach the select filter's scene score to the frame
// metadata, a trailing
//   scene_score:0.87        (also tolerates lavfi.scene.score: / lavfi.scd.score:)
// The score is absent on many builds (e.g. the bundled FFmpeg 6.1) -> score null;
// that is normal, not a failure. Tolerant of banner/progress/blank/unknown lines.
// Returns [{ time, score }] sorted by time.
export function parseSceneShowinfo(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const timeM = line.match(/pts_time:\s*(-?\d+(?:\.\d+)?)/);
    if (!timeM) continue;
    const time = parseFloat(timeM[1]);
    if (!Number.isFinite(time)) continue;
    const scoreM = line.match(/(?:lavfi\.(?:scene|scd)\.score|scene_score):\s*(-?\d+(?:\.\d+)?)/);
    const scoreRaw = scoreM ? parseFloat(scoreM[1]) : NaN;
    out.push({ time: r6(time), score: Number.isFinite(scoreRaw) ? r6(scoreRaw) : null });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

// ---------- detection (node/CLI side only; lazily imports child_process) ----------

function runCollect(spawn, bin, args) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(bin, args, { windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stderr: String(err) });
      return;
    }
    let stderr = '';
    p.stderr.on('data', d => { stderr += d; });
    if (p.stdout) p.stdout.on('data', () => { /* discard */ });
    p.on('close', code => resolve({ code, stderr }));
    p.on('error', err => resolve({ code: -1, stderr: String(err) }));
  });
}

// Run ffmpeg select='gt(scene,T)',showinfo over a media file and return the
// detected scene changes (SOURCE seconds). Rejects with the stderr tail on
// nonzero exit / spawn failure. mediaDuration is informational only (scene
// detection needs no trailing-case closure); it is accepted for API symmetry
// with detectSilences.
export async function detectScenes({
  ffmpegPath, mediaPath,
  threshold = SCENE_DEFAULTS.threshold,
  mediaDuration // informational only
} = {}) {
  if (!ffmpegPath || !mediaPath) throw new Error('detectScenes: ffmpegPath and mediaPath are required');
  const { spawn } = await import('node:child_process');
  // The comma inside gt(scene,T) separates filter arguments, so it must be
  // backslash-escaped in the filtergraph (the outer commas separate select from
  // showinfo). Passed as a single argv element - no shell is involved.
  const args = [
    '-hide_banner', '-i', String(mediaPath),
    '-vf', `select='gt(scene\\,${num(threshold, SCENE_DEFAULTS.threshold)})',showinfo`,
    '-f', 'null', '-'
  ];
  const { code, stderr } = await runCollect(spawn, ffmpegPath, args);
  if (code !== 0) {
    throw new Error(`scene detection failed (exit ${code}): ${String(stderr).slice(-400)}`);
  }
  return parseSceneShowinfo(stderr);
}

// ---------- planning (pure) ----------

// Build timeline scene markers from timeline clips + per-media scene maps.
// Pure: inputs are never mutated.
//
// For each scene time strictly inside a clip's used source range - excluding the
// first/last EDGE_SEC seconds at the range boundaries - emit
//   { clipId, time, score }
// where time is the clip's TIMELINE position of the scene:
//   start + (sceneTime - inPoint) / speed
// score is passed through (r6-rounded) or null when the detector reported none.
// Clips without scenes for their media are skipped. Output is sorted by timeline
// time, then clip id, so markers can be placed along the timeline in order.
export function planSceneMarkers({ clips, scenesByMedia }) {
  const out = [];
  for (const clip of Array.isArray(clips) ? clips : []) {
    if (!clip || !clip.id) continue;
    const scenes = scenesByMedia?.[clip.mediaId];
    if (!Array.isArray(scenes) || !scenes.length) continue;
    const start = Number(clip.start) || 0;
    const speedRaw = Number(clip.speed);
    const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
    const duration = Math.max(0, Number(clip.duration) || 0);
    const inPoint = Math.max(0, Number(clip.inPoint) || 0);
    const usedStart = inPoint;
    const usedEnd = inPoint + duration * speed;
    for (const s of scenes) {
      if (!s || !Number.isFinite(Number(s.time))) continue;
      const t = Number(s.time);
      if (t <= usedStart + EDGE_SEC) continue;   // at/inside the clip head
      if (t >= usedEnd - EDGE_SEC) continue;     // at/inside the clip tail
      const scoreRaw = s.score;
      const scoreNum = Number(scoreRaw);
      out.push({
        clipId: clip.id,
        time: r6(start + (t - inPoint) / speed),
        // Number(null) is 0, so null/undefined must be excluded explicitly
        score: scoreRaw !== null && scoreRaw !== undefined && Number.isFinite(scoreNum) ? r6(scoreNum) : null
      });
    }
  }
  out.sort((a, b) => (a.time - b.time) || String(a.clipId).localeCompare(String(b.clipId)));
  return out;
}

// ---------- source -> timeline range mapping (pure) ----------

// Intersect a SOURCE-second range [from, to] of a clip's media with the clip's
// used source range [inPoint, inPoint + duration * speed] and return the part
// that is actually on screen, in TIMELINE seconds:
//   { from, to, duration }  where from/to use start + (t - inPoint) / speed.
// Returns null when the ranges do not overlap (or the clip is unusable).
// Pure: the clip is never mutated.
export function mapSourceRange(clip, from, to) {
  if (!clip) return null;
  const a = Number(from), b = Number(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !(b > a)) return null;
  const start = Number(clip.start) || 0;
  const speedRaw = Number(clip.speed);
  const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
  const duration = Math.max(0, Number(clip.duration) || 0);
  const inPoint = Math.max(0, Number(clip.inPoint) || 0);
  const usedStart = inPoint;
  const usedEnd = inPoint + duration * speed;
  const lo = Math.max(a, usedStart);
  const hi = Math.min(b, usedEnd);
  if (!(hi > lo)) return null;
  return {
    from: r6(start + (lo - inPoint) / speed),
    to: r6(start + (hi - inPoint) / speed),
    duration: r6((hi - lo) / speed)
  };
}

// ---------- B-roll candidates (pure) ----------

// Long shots worth covering with B-roll. The scene-change times split the media
// into shots: [0, first scene), [scene i, scene i+1), and — when opts.mediaDuration
// is known — [last scene, mediaDuration). Every shot at least minGapSec long is a
// candidate { from, to, duration } in SOURCE seconds, ordered by from.
//
//   scenes        [{ time, score }] — only .time matters; garbage entries, NaN and
//                 negative times are dropped and the rest is sorted.
//   opts.minGapSec  minimum shot length to keep (default 8; inclusive: >=).
//   opts.mediaDuration  optional end of the media; bounds the post-last-scene shot
//                 and clamps segment ends. Without it the post-last range cannot be
//                 sized and is omitted (the pre-first range [0, first] is always
//                 computable).
//
// Pure: inputs are never mutated; a media with no scenes yields one candidate for
// the whole file only when mediaDuration is known.
export function sceneCandidates(scenes, opts = {}) {
  const minGapRaw = Number(opts && opts.minGapSec);
  const minGapSec = Number.isFinite(minGapRaw) ? Math.max(0, minGapRaw) : 8;
  const endRaw = Number(opts && opts.mediaDuration);
  const mediaEnd = Number.isFinite(endRaw) && endRaw > 0 ? endRaw : null;
  const times = (Array.isArray(scenes) ? scenes : [])
    .map(s => (s && Number.isFinite(Number(s.time)) ? Number(s.time) : NaN))
    .filter(t => Number.isFinite(t) && t >= 0)
    .map(t => (mediaEnd !== null ? Math.min(t, mediaEnd) : t))
    .sort((a, b) => a - b);
  const out = [];
  const push = (from, to) => {
    const hi = mediaEnd !== null ? Math.min(to, mediaEnd) : to;
    if (!(hi > from)) return;
    const duration = r6(hi - from);
    if (duration >= minGapSec) out.push({ from: r6(from), to: r6(hi), duration });
  };
  if (!times.length) {
    push(0, mediaEnd !== null ? mediaEnd : 0); // no scenes: whole file, if sized
    return out;
  }
  push(0, times[0]);                                  // pre-first-scene shot
  for (let i = 1; i < times.length; i++) push(times[i - 1], times[i]); // between scenes
  if (mediaEnd !== null) push(times[times.length - 1], mediaEnd);      // post-last shot
  return out;
}

// ---------- session scene cache (GUI-side, module-local) ----------
// Mirrors the store.autoCut silence cache pattern but lives here so store.js
// stays untouched: mediaId -> cleaned [{ time, score }] in SOURCE seconds.
// Session-only (never serialized); the CLI import path simply never uses it.

const sceneCache = new Map();

const cleanScenes = (scenes) => (Array.isArray(scenes) ? scenes : [])
  .filter(s => s && Number.isFinite(Number(s.time)))
  .map(s => {
    const scoreRaw = s.score;
    const scoreNum = Number(scoreRaw);
    return {
      time: r6(Number(s.time)),
      // Number(null) is 0, so null/undefined must be excluded explicitly
      score: scoreRaw !== null && scoreRaw !== undefined && Number.isFinite(scoreNum) ? r6(scoreNum) : null
    };
  })
  .sort((a, b) => a.time - b.time);

// Cache the scene changes for one media. Empty/invalid input clears the entry.
export function setSceneData(mediaId, scenes) {
  const key = String(mediaId ?? '');
  if (!key) return;
  const clean = cleanScenes(scenes);
  if (clean.length) sceneCache.set(key, clean);
  else sceneCache.delete(key);
}

// Cached scenes for one media (fresh copies — callers must not mutate the
// cache), or null when nothing is cached.
export function getSceneData(mediaId) {
  const hit = sceneCache.get(String(mediaId ?? ''));
  return hit ? hit.map(s => ({ ...s })) : null;
}

// Snapshot of the whole cache: { mediaId: [{time, score}, ...] } (fresh copies).
export function allSceneData() {
  const out = {};
  for (const [id, scenes] of sceneCache) out[id] = scenes.map(s => ({ ...s }));
  return out;
}

// Drop cached scene data: clearSceneData() empties the cache,
// clearSceneData(mediaId) removes just that media's entry.
export function clearSceneData(mediaId) {
  if (mediaId === undefined) sceneCache.clear();
  else sceneCache.delete(String(mediaId));
}