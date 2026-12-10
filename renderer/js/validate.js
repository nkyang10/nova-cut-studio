// validate.js - project schema normalization + validation shared by the GUI and the CLI.
// Dependency-free (no node: imports) so it runs in the browser renderer and in Node.
// normalizeProject(data)  -> normalized deep clone, throws Error on unrepairable input.
// validateProject(project) -> { valid, errors, warnings } (never throws).
import { uid, TRANSITION_LIST, FIT_IDS, TITLE_ANIM_IDS, normalizeColor } from './util.js';
import { presetIdFor, PRESET_IDS, CAPTION_STYLE_IDS } from './presets.js';
import { normalizeKeyframes } from './keyframes.js';
import { normalizeClipColor } from './color.js';
// Sprint 13A: multicam groups share the pure repair helpers with the rest of
// the model. multicam.js only imports beat.js/util.js (dependency-free), so
// this import cannot create a cycle.
import { normalizeMulticamGroup, MULTICAM_MAX_GROUPS } from './multicam.js';
// Sprint 11A: cue.words (word-level caption timings) share the pure shape
// helpers with the rest of the caption pipeline. Sprint 30B (task-66): the
// subtitle export profile registry (SUBTITLE_PROFILE_IDS) rides the same
// import so the load path repairs project.subtitleProfile with exactly the ids
// the store write API accepts. subtitles.js is dependency-free, so this
// import cannot create a cycle.
import { sanitizeWordTimings, MAX_WORDS_PER_CUE, SUBTITLE_PROFILE_IDS } from './subtitles.js';
// Sprint 17B: review comments (project.comments) share the feedback.js pin +
// annotation repair helpers, so a comment loaded from disk is exactly what the
// 💬 dialog / review-file parser would have written. feedback.js imports
// nothing (dependency-free by contract), so this import cannot create a cycle.
import { normalizeFeedbackPin, normalizeCommentOps, FEEDBACK_LIMITS } from './feedback.js';
// Sprint 18A: media organization metadata (media.tags/rating/keywords) shares
// the pure token/rating repair helpers with the store write APIs, so a media
// entry loaded from disk has exactly the shape setMediaTags et al. write.
// mediaorg.js imports nothing (dependency-free by contract), so this import
// cannot create a cycle.
import { normalizeMediaTags, normalizeMediaKeywords, clampMediaRating } from './mediaorg.js';
// Sprint 29A: protected pauses (media.protectedPauses, Auto Cut Review Flow)
// share the pure region repair helpers + cap with the store write APIs, so a
// media entry loaded from disk has exactly the shape addProtectedPause writes.
// autocut.js imports nothing (dependency-free by contract), so this import
// cannot create a cycle.
import { normalizeProtectedPauseList } from './autocut.js';
// Sprint 40A (task-74): per-track audio chains (project.audioChains) share the
// pure chain normalizer with the store write APIs, so a chain loaded from
// disk has exactly the shape setTrackAudioChain writes (stage whitelist,
// param clamp/repair, one-stage-per-type dedupe, canonical key order).
// audiochain.js imports nothing (dependency-free by contract), so this import
// cannot create a cycle.
import { normalizeChain } from './audiochain.js';
// Sprint 41 (task-80 item 3): the Cover Studio plan-cover registry
// (project.coverPlans) shares the pure record/id normalizers with the store
// write APIs, so a plan loaded from disk has exactly the shape saveCoverPlan
// writes (canonical key order, caps, registry fallbacks). covers.js imports
// only presets.js (pure data), so this import cannot create a cycle.
import { normalizeCoverPlanRecord, normalizeCoverPlanId, COVER_PLAN_LIMIT } from './covers.js';

export const MIN_TRANSITION = 0.1;
// S35 (task-71 item 9): normalizeColor (util.js) returns the fallback VERBATIM
// and expands #rgb WITHOUT lowercasing ('#F0A' -> '#FF00AA'), so hex values
// could change case between normalizeProject passes (pass 1 wrote '#FF8FC7',
// pass 2 lowercased it - flagged by S21-A + S26-C). This wrapper keeps the
// util contract but forces every hex result to the canonical lowercase form,
// making normalizeProject pass-1-idempotent for any input. CSS names pass
// through untouched, exactly as before.
function normalizeColorHex(value, fallback) {
  const out = normalizeColor(value, fallback);
  return typeof out === 'string' && out.charCodeAt(0) === 35 /* # */ ? out.toLowerCase() : out;
}
export const LIMITS = { tracks: 64, media: 5000, clips: 5000, subtitles: 5000, markers: 500, comments: FEEDBACK_LIMITS.pins, audioChains: 64, coverPlans: COVER_PLAN_LIMIT }; // audioChains mirrors tracks: at most one chain per track; coverPlans rides covers.js COVER_PLAN_LIMIT (single source of truth)
// Seconds. Guards absurd values (1e308) that would otherwise poison timeline math.
export const MAX_TIME = 1e7;
export const MEDIA_MAX_DURATION = 86400;
export const MAX_WARNINGS = 100;
export const SUBTITLE_STYLE_DEFAULTS = {
  on: true, size: 48, color: '#ffffff', bottom: 60, outline: true,
  bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
  animation: 'fade', uppercase: false, style: 'classic'
};
export const BRAND_DEFAULTS = {
  on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9
};
export const MIX_DEFAULTS = {
  ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1,
  // Sprint 5 (Audio Polish Kit): noise removal + voice finishing presets.
  noiseRemove: false, voicePreset: null
};
export const TRACK_ROLES = ['music', 'voice', 'sfx'];
// Fixed voice finishing chains in exporter.js (VOICE_PRESET_FILTERS); 'none'
// on the CLI maps to null (no chain).
export const VOICE_PRESETS = ['podcast', 'punchy', 'asmr'];
export const BRAND_CORNERS = ['tl', 'tc', 'tr', 'ml', 'mr', 'bl', 'bc', 'br'];
export const CAPTION_ANIMATIONS = ['none', 'fade', 'pop', 'slideup'];
// Per-clip chroma key (green screen). bg.type 'video' is deliberately NOT a
// valid background in v1 - video backgrounds are out of scope.
export const CHROMA_BG_TYPES = ['none', 'color', 'image'];
export const CHROMA_DEFAULTS = {
  on: false, color: '#00ff00', similarity: 0.3, blend: 0.1,
  bg: { type: 'none', color: '#000000', mediaId: null }
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 32;
const EPS = 1e-9;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function assertSafe(value, path = 'project', depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new Error(`Invalid project: nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`Invalid project: forbidden key "${key}" at ${path}`);
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

function parseInput(input) {
  let raw = input;
  if (typeof raw === 'string') {
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`Invalid project file: ${e.message}`);
    }
  }
  if (!isObj(raw)) throw new Error('Invalid project: expected a project object');
  assertSafe(raw);
  let src = raw;
  if ('project' in raw) {
    if (!isObj(raw.project)) throw new Error('Invalid project file: "project" must be an object');
    src = raw.project;
  }
  try {
    return JSON.parse(JSON.stringify(src)); // deep clone (also drops undefined values)
  } catch (e) {
    throw new Error(`Invalid project: ${e.message}`);
  }
}

function ensureId(value, prefix, used, warn) {
  let id = typeof value === 'string' ? value.trim() : '';
  if (!id) {
    id = `${prefix}_${uid()}`;
    warn(`Generated a missing ${prefix} id (${id}).`);
  } else if (used.has(id)) {
    const next = `${prefix}_${uid()}`;
    warn(`Duplicate ${prefix} id "${id}" regenerated as "${next}".`);
    id = next;
  }
  used.add(id);
  return id;
}

function finiteOr(value, fallback, warn, label) {
  const n = toNum(value);
  if (!Number.isFinite(n)) {
    if (warn && label) warn(`Invalid ${label}; using ${fallback}.`);
    return fallback;
  }
  return n;
}

function baseName(p) {
  const s = String(p).replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1) || 'Media';
}

// Media paths are handed to ffmpeg -i, so only local absolute paths are allowed:
// C:\dir\file, C:/dir/file, \\server\share\file or /posix/path. Remote schemes
// (http/https/ftp/rtmp/...), control characters and relative paths are rejected (SSRF, F5).
export function mediaPathProblem(p) {
  if (typeof p !== 'string' || !p.trim()) return 'empty path';
  if (/[\u0000-\u001f\u007f]/.test(p)) return 'control characters in path';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return 'remote media path';
  if (/^[a-z]:[\\/]/i.test(p)) return null;                   // Windows drive absolute
  if (/^\\\\[^\\/]+[\\/]/.test(p)) return null;               // UNC \\server\share
  if (p.startsWith('/') && !p.startsWith('//')) return null;  // POSIX absolute
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return 'unsupported path scheme';
  return 'not an absolute local path';
}

export function isLocalAbsolutePath(p) {
  return mediaPathProblem(p) === null;
}

// Enforce the track invariants on a list of clips (mutates clip objects in place).
// - overlap >= MIN_TRANSITION: the earlier clip carries a transition clamped to
//   min(overlap, earlier.duration, later.duration)
// - 0 < overlap < MIN_TRANSITION: the later clip is pushed to the earlier clip's end
// - the last clip never carries an outgoing transition
// Multi-pass + re-sort so ties / cascading pushes cannot leave stale state (L-07).
export function reconcileClips(clips, minTransition = MIN_TRANSITION) {
  const list = (Array.isArray(clips) ? clips : []).filter((c) => isObj(c));
  const byStart = (a, b) => (a.start - b.start) || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
  for (let pass = 0; pass <= list.length + 1; pass++) {
    list.sort(byStart);
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const b = list[i + 1];
      if (!b) {
        if (a.transition) { a.transition = null; changed = true; }
        continue;
      }
      const overlap = a.start + a.duration - b.start;
      if (overlap >= minTransition - EPS) {
        const maxDur = Math.min(overlap, a.duration, b.duration);
        if (!isObj(a.transition)) {
          a.transition = { type: 'fade', duration: maxDur };
          changed = true;
        } else {
          const prev = toNum(a.transition.duration);
          const dur = Math.min(Number.isFinite(prev) && prev > 0 ? prev : maxDur, maxDur);
          if (a.transition.duration !== dur) { a.transition.duration = dur; changed = true; }
          if (typeof a.transition.type !== 'string' || !TRANSITION_LIST.includes(a.transition.type)) {
            a.transition.type = 'fade';
            changed = true;
          }
        }
      } else if (overlap > EPS) {
        b.start = a.start + a.duration;
        if (a.transition) { a.transition = null; changed = true; }
        changed = true;
      } else if (a.transition) {
        a.transition = null;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return list;
}

// Repair one clip's chroma-key settings from untrusted input. Numbers are
// clamped to 0..1, colours must normalise to a hex literal (normalizeColor),
// unknown bg types drop to "none", and an image bg whose media left the library
// is cleared (same repair-with-warning policy as the brand watermark). Always
// returns a fresh object so nothing aliases CHROMA_DEFAULTS.
function normalizeChromaColor(v, fallback, clipId, what, warn) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return fallback;
  const n = normalizeColor(s, '').toLowerCase();
  // 3/6-digit hex normalises; 8-digit keeps its alpha bytes we do not want;
  // CSS names pass normalizeColor too but cannot reach the filter graph as a
  // deterministic 0xRRGGBB value, so they fall back with a warning.
  const hex = /^#[0-9a-f]{6}$/.test(n) ? n : /^#[0-9a-f]{8}$/.test(n) ? n.slice(0, 7) : '';
  if (hex) return hex;
  warn(`Clip ${clipId}: chroma ${what} "${s.slice(0, 24)}" is not a hex colour; using ${fallback}.`);
  return fallback;
}

function normalizeChroma(raw, clipId, mediaById, warn) {
  const d = CHROMA_DEFAULTS;
  const src = isObj(raw) ? raw : {};
  const out = {
    on: typeof src.on === 'boolean' ? src.on : d.on,
    color: normalizeChromaColor(src.color, d.color, clipId, 'key colour', warn),
    similarity: clampNum(finiteOr(src.similarity, d.similarity, null, ''), 0, 1),
    blend: clampNum(finiteOr(src.blend, d.blend, null, ''), 0, 1),
    bg: { type: d.bg.type, color: d.bg.color, mediaId: null }
  };
  const bgSrc = isObj(src.bg) ? src.bg : {};
  if (bgSrc.type !== undefined && bgSrc.type !== null) {
    if (CHROMA_BG_TYPES.includes(bgSrc.type)) out.bg.type = bgSrc.type;
    else warn(`Clip ${clipId}: chroma background type "${String(bgSrc.type).slice(0, 20)}" is unknown; using "none".`);
  }
  out.bg.color = normalizeChromaColor(bgSrc.color, d.bg.color, clipId, 'background colour', warn);
  if (typeof bgSrc.mediaId === 'string' && bgSrc.mediaId.trim()) {
    const mId = bgSrc.mediaId.trim();
    if (mediaById && !mediaById.has(mId)) {
      warn(`Clip ${clipId}: chroma background image "${mId.slice(0, 40)}" is not in the media library; background image cleared.`);
    } else {
      out.bg.mediaId = mId;
    }
  }
  return out;
}

export function normalizeProject(input) {
  const project = parseInput(input);
  const warnings = [];
  const warn = (msg) => {
    if (warnings.length < MAX_WARNINGS && !warnings.includes(msg)) warnings.push(msg);
    else if (warnings.length === MAX_WARNINGS) warnings.push('Further warnings suppressed.');
  };

  // ---- project header ----
  if (typeof project.name !== 'string' || !project.name.trim()) project.name = 'Untitled Project';
  const width = finiteOr(project.width, 1920, warn, 'project width');
  project.width = Math.round(clampNum(width, 2, 16384));
  if (project.width !== width) warn(`Project width ${width} clamped to ${project.width}.`);
  const height = finiteOr(project.height, 1080, warn, 'project height');
  project.height = Math.round(clampNum(height, 2, 16384));
  if (project.height !== height) warn(`Project height ${height} clamped to ${project.height}.`);
  const fps = finiteOr(project.fps, 30, warn, 'project fps');
  project.fps = fps > 0 && fps <= 1000 ? fps : 30;
  if (project.fps !== fps) warn(`Project fps ${fps} is out of range; using ${project.fps}.`);

  // ---- creator format preset (display metadata; width/height stay authoritative) ----
  const derivedPreset = presetIdFor(project.width, project.height);
  if (typeof project.preset !== 'string' || !PRESET_IDS.includes(project.preset)) {
    if (project.preset !== undefined && project.preset !== null && project.preset !== 'custom') {
      warn(`Unknown project preset "${String(project.preset).slice(0, 40)}"; using "${derivedPreset}".`);
    }
    project.preset = derivedPreset;
  } else if (project.preset !== 'custom' && derivedPreset !== 'custom' && project.preset !== derivedPreset) {
    // width/height were edited by hand: keep the preset in sync with the frame
    project.preset = derivedPreset;
  }

  // ---- media library ----
  if (project.media === undefined || project.media === null) {
    project.media = [];
    warn('Project had no media library; using an empty one.');
  } else if (!Array.isArray(project.media)) {
    throw new Error('Invalid project: "media" must be an array');
  }
  if (project.media.length > LIMITS.media) {
    throw new Error(`Invalid project: too many media items (${project.media.length} > ${LIMITS.media})`);
  }
  const mediaById = new Map();
  const usedMediaIds = new Set();
  const keptMedia = [];
  for (let i = 0; i < project.media.length; i++) {
    const m = project.media[i];
    if (!isObj(m)) throw new Error(`Invalid project: media entry ${i} is not an object`);
    m.id = ensureId(m.id, 'media', usedMediaIds, warn);
    if (typeof m.path !== 'string') m.path = '';
    if (!isLocalAbsolutePath(m.path)) {
      warn(`Dropped media "${m.name || m.id}": ${mediaPathProblem(m.path)} ("${String(m.path).slice(0, 120)}").`);
      continue;
    }
    if (typeof m.name !== 'string' || !m.name.trim()) m.name = baseName(m.path);
    if (m.kind !== 'video' && m.kind !== 'audio' && m.kind !== 'image') {
      warn(`Media "${m.name}" has an unknown kind; treating it as video.`);
      m.kind = 'video';
    }
    const dur = toNum(m.duration);
    if (!Number.isFinite(dur) || dur <= 0) {
      warn(`Media "${m.name}" has an invalid duration; using 1s.`);
      m.duration = 1;
    } else if (dur > MEDIA_MAX_DURATION) {
      m.duration = MEDIA_MAX_DURATION;
      warn(`Media "${m.name}" duration clamped to ${MEDIA_MAX_DURATION}s.`);
    } else {
      m.duration = dur;
    }
    if ('width' in m) m.width = Number.isFinite(toNum(m.width)) && toNum(m.width) > 0 ? Math.round(toNum(m.width)) : null;
    if ('height' in m) m.height = Number.isFinite(toNum(m.height)) && toNum(m.height) > 0 ? Math.round(toNum(m.height)) : null;
    if ('fps' in m) m.fps = Number.isFinite(toNum(m.fps)) && toNum(m.fps) > 0 ? toNum(m.fps) : null;
    if (typeof m.hasVideo !== 'boolean') m.hasVideo = m.kind !== 'audio';
    if (typeof m.hasAudio !== 'boolean') m.hasAudio = m.kind !== 'image';
    if (m.thumbUrl === undefined) m.thumbUrl = null;
    // ---- media organization metadata (Sprint 18A: tags / rating / keywords) ----
    // ABSENT STAYS ABSENT (the multicamGroups/comments/keyframes precedent):
    // legacy media entries never carry these keys and seeding them here would
    // break the byte-stable round-trip - addMediaInfo (store.js) does not
    // seed them either, and the store write APIs seed on demand. An explicit
    // null/undefined is treated as missing (deleted, like keyframes); a
    // non-array is dropped with a warning. A present array is repaired
    // through mediaorg.js normalizeMediaTags/normalizeMediaKeywords - the SAME
    // lowercase + dedupe + cap policy the write APIs apply (CASE POLICY:
    // tokens stored lowercase, compared case-insensitive) - and an explicit
    // empty list is KEPT as [] (the keyframes precedent). rating: null is the
    // canonical unrated value and stays as-is; a present number/numeric
    // string rounds half-up and clamps into 0..5; junk deletes the key with
    // a warning (a value that normalizes to something else warns too).
    if ('tags' in m) {
      if (m.tags === null || m.tags === undefined) {
        delete m.tags; // explicit null == missing
      } else if (!Array.isArray(m.tags)) {
        warn(`Media "${m.name}": tags is not an array; ignored.`);
        delete m.tags;
      } else {
        const res = normalizeMediaTags(m.tags);
        for (const msg of res.warnings) warn(`Media "${m.name}": ${msg}`);
        m.tags = res.tags;
      }
    }
    if ('rating' in m) {
      if (m.rating === undefined) {
        delete m.rating; // explicit undefined == missing
      } else if (m.rating !== null) {
        const next = clampMediaRating(m.rating);
        if (next === null) {
          warn(`Media "${m.name}": rating "${String(m.rating).slice(0, 20)}" is not a number; removed.`);
          delete m.rating;
        } else if (next !== m.rating) {
          warn(`Media "${m.name}": rating ${m.rating} normalized to ${next}.`);
          m.rating = next;
        }
        // next === m.rating: already canonical (0..5 integer, or numeric-string
        // that normalized to itself) - left untouched, no warning
      }
      // null stays: the canonical unrated value
    }
    if ('keywords' in m) {
      if (m.keywords === null || m.keywords === undefined) {
        delete m.keywords; // explicit null == missing
      } else if (!Array.isArray(m.keywords)) {
        warn(`Media "${m.name}": keywords is not an array; ignored.`);
        delete m.keywords;
      } else {
        const res = normalizeMediaKeywords(m.keywords);
        for (const msg of res.warnings) warn(`Media "${m.name}": ${msg}`);
        m.keywords = res.keywords;
      }
    }
    // ---- protected pauses (Sprint 29A: Auto Cut Review Flow) ----
    // ABSENT STAYS ABSENT (the tags/keywords/multicamGroups precedent): legacy
    // media never carry the key and seeding it here would break the byte-stable
    // round-trip - addMediaInfo does not seed it either, and the store write
    // APIs seed on demand. An explicit null/undefined is treated as missing
    // (deleted); a non-array is dropped with a warning. A present array is
    // repaired through autocut.js normalizeProtectedPauseList - the SAME
    // clamp (to the media duration) + sort + cap policy the write APIs apply -
    // and ids are ensured unique per media via ensureId (a missing/duplicate id
    // is regenerated with a warning). An explicit empty list is KEPT as []
    // (the keyframes precedent).
    if ('protectedPauses' in m) {
      if (m.protectedPauses === null || m.protectedPauses === undefined) {
        delete m.protectedPauses; // explicit null == missing
      } else if (!Array.isArray(m.protectedPauses)) {
        warn(`Media "${m.name}": protectedPauses is not an array; ignored.`);
        delete m.protectedPauses;
      } else {
        const res = normalizeProtectedPauseList(m.protectedPauses, { duration: m.duration });
        for (const msg of res.warnings) warn(`Media "${m.name}": ${msg}`);
        const usedPauseIds = new Set();
        m.protectedPauses = res.pauses.map(p => ({
          id: ensureId(p.id, 'protectedPause', usedPauseIds, warn),
          start: p.start,
          end: p.end
        }));
      }
    }
    keptMedia.push(m);
    if (!mediaById.has(m.id)) mediaById.set(m.id, m);
  }
  if (keptMedia.length !== project.media.length) project.media = keptMedia;

  // ---- tracks + clips ----
  if (!Array.isArray(project.tracks)) throw new Error('Invalid project: "tracks" must be an array');
  if (project.tracks.length > LIMITS.tracks) {
    throw new Error(`Invalid project: too many tracks (${project.tracks.length} > ${LIMITS.tracks})`);
  }
  if (!project.tracks.length) {
    project.tracks.push({
      id: `track_${uid()}`, kind: 'video', name: 'Video 1', height: 64,
      muted: false, locked: false, visible: true, clips: []
    });
    warn('Project had no tracks; added an empty video track.');
  }
  const usedTrackIds = new Set();
  const usedClipIds = new Set();
  let clipCount = 0;
  for (let ti = 0; ti < project.tracks.length; ti++) {
    const track = project.tracks[ti];
    if (!isObj(track)) throw new Error(`Invalid project: track ${ti} is not an object`);
    if (track.kind !== 'video' && track.kind !== 'audio') {
      throw new Error(`Invalid project: track ${ti} has invalid kind "${track.kind}" (expected video|audio)`);
    }
    track.id = ensureId(track.id, 'track', usedTrackIds, warn);
    if (typeof track.name !== 'string' || !track.name.trim()) track.name = track.kind === 'video' ? 'Video' : 'Audio';
    const h = finiteOr(track.height, track.kind === 'video' ? 64 : 48, null, '');
    track.height = Math.round(clampNum(h, 24, 240));
    for (const key of ['muted', 'locked', 'visible']) {
      if (typeof track[key] !== 'boolean') track[key] = key === 'visible';
    }
    // audio track role drives auto-ducking (music bed vs. voiceover vs. sfx)
    if (track.kind === 'audio') {
      if (!TRACK_ROLES.includes(track.role)) {
        if (track.role !== undefined && track.role !== null) {
          warn(`Track "${track.name}" has unknown role "${String(track.role).slice(0, 20)}"; using "music".`);
        }
        track.role = 'music';
      }
    } else if ('role' in track) {
      delete track.role;
    }
    if (track.clips === undefined || track.clips === null) {
      track.clips = [];
      warn(`Track "${track.name}" had no clips array; using an empty one.`);
    } else if (!Array.isArray(track.clips)) {
      throw new Error(`Invalid project: track "${track.name}" clips must be an array`);
    }
    clipCount += track.clips.length;
    if (clipCount > LIMITS.clips) {
      throw new Error(`Invalid project: too many clips (> ${LIMITS.clips})`);
    }
    const kept = [];
    for (const clip of track.clips) {
      if (!isObj(clip)) {
        warn(`Dropped a clip on track "${track.name}" that is not an object.`);
        continue;
      }
      const start = toNum(clip.start);
      const duration = toNum(clip.duration);
      const speed = toNum(clip.speed);
      const inPoint = toNum(clip.inPoint);
      // Numeric junk never crashes the load: drop the clip with a warning (repair-with-warning).
      if (!Number.isFinite(start) || !Number.isFinite(duration) || !Number.isFinite(speed) || !Number.isFinite(inPoint)) {
        warn(`Dropped clip ${clip.id || '(no id)'} on track "${track.name}": non-numeric timing.`);
        continue;
      }
      if (!(duration > 0)) {
        warn(`Dropped clip ${clip.id || '(no id)'} on track "${track.name}": duration ${duration} must be > 0.`);
        continue;
      }
      if (!(speed > 0)) {
        warn(`Dropped clip ${clip.id || '(no id)'} on track "${track.name}": speed ${speed} must be > 0.`);
        continue;
      }
      clip.id = ensureId(clip.id, 'clip', usedClipIds, warn);
      const s = clampNum(start, 0, MAX_TIME);
      if (s !== start) warn(`Clip ${clip.id} start ${start} clamped to ${s}.`);
      clip.start = s;
      const ip = clampNum(inPoint, 0, MAX_TIME);
      if (ip !== inPoint) warn(`Clip ${clip.id} inPoint ${inPoint} clamped to ${ip}.`);
      clip.inPoint = ip;
      clip.speed = speed;
      let dur = Math.min(duration, MAX_TIME);
      if (dur !== duration) warn(`Clip ${clip.id} duration ${duration} clamped to ${MAX_TIME}s.`);

      const media = mediaById.get(clip.mediaId);
      if (!media) {
        warn(`Dropped clip ${clip.id}: unknown media id "${clip.mediaId}".`);
        continue;
      }
      const remaining = (media.duration - clip.inPoint) / speed;
      if (!(remaining > 0)) {
        warn(`Dropped clip ${clip.id}: inPoint ${clip.inPoint}s is at or past the end of "${media.name}" (${media.duration}s).`);
        continue;
      }
      if (dur > remaining + EPS) {
        warn(`Clip ${clip.id} duration ${dur}s clamped to ${remaining}s (remaining source of "${media.name}").`);
        dur = remaining;
      }
      clip.duration = dur;

      // defaults, only for missing / invalid values (keeps JSON round-trips byte-stable)
      if (!isObj(clip.transform)) clip.transform = { x: 0, y: 0, scale: 1, rotation: 0 };
      else {
        clip.transform.x = finiteOr(clip.transform.x, 0, null, '');
        clip.transform.y = finiteOr(clip.transform.y, 0, null, '');
        clip.transform.scale = finiteOr(clip.transform.scale, 1, null, '');
        clip.transform.rotation = finiteOr(clip.transform.rotation, 0, null, '');
      }
      // ---- keyframe motion (Sprint 9): x/y/scale/rotation animation ----
      // Untrusted input goes through keyframes.js normalization (cap, numeric
      // and range checks, unknown props dropped with a warning, ease
      // whitelist; opacity keyframes are out of scope). MISSING stays
      // missing: the key is never seeded, so old projects round-trip
      // byte-stable. An explicit empty list is kept as [].
      if ('keyframes' in clip && clip.keyframes !== undefined) {
        if (clip.keyframes === null) {
          delete clip.keyframes; // explicit null == missing
        } else if (!Array.isArray(clip.keyframes)) {
          warn(`Clip ${clip.id}: keyframes is not an array; ignored.`);
          delete clip.keyframes;
        } else {
          clip.keyframes = normalizeKeyframes(clip.keyframes, (msg) => warn(`Clip ${clip.id}: ${msg}`));
        }
      }
      if (!isObj(clip.title)) clip.title = { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' };
      else {
        if (typeof clip.title.on !== 'boolean') clip.title.on = false;
        if (typeof clip.title.text !== 'string') clip.title.text = clip.title.text == null ? '' : String(clip.title.text);
        clip.title.x = finiteOr(clip.title.x, 960, null, '');
        clip.title.y = finiteOr(clip.title.y, 540, null, '');
        clip.title.size = finiteOr(clip.title.size, 64, null, '');
        if (typeof clip.title.color !== 'string' || !clip.title.color) clip.title.color = '#ffffff';
      }
      // ---- creator styling added in 1.1 (all optional, defaulted when missing) ----
      if (!TITLE_ANIM_IDS.includes(clip.title.animation)) clip.title.animation = 'fade';
      if (typeof clip.title.bg !== 'boolean') clip.title.bg = false;
      // S35 (task-71 item 9): lowercase fallback + hex-lowercasing wrapper so
      // pass 1 and pass 2 agree ('#FF8FC7' on both). SUBTITLE_STYLE_DEFAULTS.bgColor
      // keeps its uppercase spelling for UI display, but every value that
      // reaches a clip/style is normalized here.
      clip.title.bgColor = normalizeColorHex(clip.title.bgColor, '#ff8fc7');
      clip.title.bgOpacity = clampNum(finiteOr(clip.title.bgOpacity, 0.9, null, ''), 0, 1);
      if (typeof clip.title.uppercase !== 'boolean') clip.title.uppercase = false;
      if (typeof clip.title.font !== 'string' || !clip.title.font) clip.title.font = 'rounded';
      if (!FIT_IDS.includes(clip.fit)) {
        if (clip.fit !== undefined && clip.fit !== null) {
          warn(`Clip ${clip.id}: unknown fit mode "${String(clip.fit).slice(0, 20)}"; using "contain".`);
        }
        clip.fit = 'contain';
      }
      clip.volume = finiteOr(clip.volume, 1, null, '');
      clip.opacity = finiteOr(clip.opacity, 1, null, '');
      if (typeof clip.muted !== 'boolean') clip.muted = false;
      clip.fadeIn = clampNum(finiteOr(clip.fadeIn, 0, null, ''), 0, clip.duration);
      clip.fadeOut = clampNum(finiteOr(clip.fadeOut, 0, null, ''), 0, clip.duration);
      // ---- chroma key (per-clip green screen, Sprint 4) ----
      clip.chroma = normalizeChroma(clip.chroma, clip.id, mediaById, warn);
      // ---- per-clip color grading (Sprint 10 Color Studio) ----
      // MISSING stays missing: the key is never seeded, so legacy projects
      // round-trip byte-stable (same policy as keyframes). An explicit color
      // object is repaired through color.js normalizeClipColor (sliders clamp
      // to -1..1, LUT values whitelist); a custom .cube LUT path must be an
      // absolute LOCAL path like media paths (mediaPathProblem, SSRF policy
      // F5) - color.js already enforces the .cube extension structurally.
      if ('color' in clip && clip.color !== undefined) {
        if (clip.color === null) {
          delete clip.color; // explicit null == missing
        } else if (!isObj(clip.color)) {
          warn(`Clip ${clip.id}: color is not an object; ignored.`);
          delete clip.color;
        } else {
          clip.color = normalizeClipColor(clip.color, (msg) => warn(`Clip ${clip.id}: ${msg}`));
          const lut = clip.color.lut;
          if (lut && typeof lut === 'object' && typeof lut.custom === 'string') {
            const problem = mediaPathProblem(lut.custom);
            if (problem) {
              warn(`Clip ${clip.id}: custom LUT path rejected (${problem}); using no LUT.`);
              clip.color.lut = 'none';
            }
          }
        }
      }
      if (clip.transition === undefined) clip.transition = null;
      if (clip.transition !== null && clip.transition !== undefined) {
        if (!isObj(clip.transition)) {
          clip.transition = null;
          warn(`Clip ${clip.id}: invalid transition removed.`);
        } else {
          if (typeof clip.transition.type !== 'string' || !TRANSITION_LIST.includes(clip.transition.type)) {
            warn(`Clip ${clip.id}: unknown transition type "${clip.transition.type}" replaced with "fade".`);
            clip.transition.type = 'fade';
          }
          const td = toNum(clip.transition.duration);
          clip.transition.duration = Number.isFinite(td) && td > 0 ? Math.min(td, clip.duration) : Math.min(MIN_TRANSITION, clip.duration);
        }
      }
      kept.push(clip);
    }
    if (kept.length !== track.clips.length) track.clips = kept;
  }

  // ---- subtitles ----
  if (project.subtitles === undefined || project.subtitles === null) {
    project.subtitles = [];
    warn('Project had no subtitles array; using an empty one.');
  } else if (!Array.isArray(project.subtitles)) {
    throw new Error('Invalid project: "subtitles" must be an array');
  }
  if (project.subtitles.length > LIMITS.subtitles) {
    throw new Error(`Invalid project: too many subtitle cues (${project.subtitles.length} > ${LIMITS.subtitles})`);
  }
  const usedCueIds = new Set();
  const keptCues = [];
  for (const cue of project.subtitles) {
    if (!isObj(cue)) { warn('Dropped a subtitle cue that is not an object.'); continue; }
    cue.id = ensureId(cue.id, 'cue', usedCueIds, warn);
    const start = toNum(cue.start);
    const end = toNum(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      warn(`Dropped subtitle cue ${cue.id}: non-numeric times.`);
      continue;
    }
    cue.start = clampNum(start, 0, MAX_TIME);
    cue.end = clampNum(end, 0, MAX_TIME);
    if (!(cue.end > cue.start)) {
      cue.end = cue.start + 3;
      warn(`Repaired subtitle cue ${cue.id}: end was not after start (now ${cue.start} -> ${cue.end}).`);
    }
    if (typeof cue.text !== 'string') cue.text = cue.text == null ? '' : String(cue.text);
    // ---- word timings (Sprint 11A) ----
    // cue.words = [{ word, start, end }] timeline seconds. ABSENT STAYS
    // ABSENT (the key is never seeded, so legacy projects round-trip
    // byte-stable); a present field is cleaned through the shared
    // sanitizeWordTimings shape helper, clamped to the project time ceiling
    // like cue times, and invalid entries are dropped with one warning.
    if ('words' in cue) {
      if (!Array.isArray(cue.words)) {
        warn(`Subtitle cue ${cue.id}: words is not an array; ignored.`);
        delete cue.words;
      } else {
        const rawCount = cue.words.length;
        const cleaned = sanitizeWordTimings(cue.words)
          .map((w) => ({
            word: w.word,
            start: clampNum(w.start, 0, MAX_TIME),
            end: clampNum(w.end, 0, MAX_TIME)
          }))
          .filter((w) => w.end > w.start);
        if (cleaned.length) cue.words = cleaned;
        else delete cue.words;
        if (cleaned.length !== rawCount) {
          warn(`Subtitle cue ${cue.id}: dropped ${rawCount - cleaned.length} of ${rawCount} word-timing entries (invalid or beyond the ${MAX_WORDS_PER_CUE}-per-cue cap).`);
        }
      }
    }
    keptCues.push(cue);
  }
  if (keptCues.length !== project.subtitles.length) project.subtitles = keptCues;

  // ---- subtitle style ----
  if (!isObj(project.subtitleStyle)) {
    project.subtitleStyle = { ...SUBTITLE_STYLE_DEFAULTS };
    warn('Project had no subtitleStyle; using defaults.');
  } else {
    const st = project.subtitleStyle;
    for (const [key, def] of Object.entries(SUBTITLE_STYLE_DEFAULTS)) {
      if (!(key in st)) st[key] = def;
    }
    st.on = typeof st.on === 'boolean' ? st.on : true;
    st.outline = typeof st.outline === 'boolean' ? st.outline : true;
    st.bg = typeof st.bg === 'boolean' ? st.bg : false;
    st.uppercase = typeof st.uppercase === 'boolean' ? st.uppercase : false;
    st.size = Math.round(clampNum(finiteOr(st.size, 48, null, ''), 8, 400));
    st.bottom = Math.round(clampNum(finiteOr(st.bottom, 60, null, ''), 0, 4000));
    if (typeof st.color !== 'string' || !st.color) st.color = '#ffffff';
    st.color = normalizeColorHex(st.color, '#ffffff'); // S35: 3-digit hex case-stable too (task-71 item 9)
    st.bgColor = normalizeColorHex(st.bgColor, '#ff8fc7'); // S35: pass-1 idempotent (task-71 item 9)
    st.bgOpacity = clampNum(finiteOr(st.bgOpacity, 0.9, null, ''), 0, 1);
    if (!CAPTION_ANIMATIONS.includes(st.animation)) st.animation = 'fade';
    if (!CAPTION_STYLE_IDS.includes(st.style)) st.style = 'custom';
  }

  // ---- subtitle export profile (Sprint 30B, task-66) ----
  // ABSENT STAYS ABSENT (the multicamGroups/comments/keyframes precedent):
  // legacy projects never carry project.subtitleProfile, and seeding it here
  // would break the byte-stable round-trip - absence is a working state (the
  // exporter defaults it to genericSrt via subtitles.js profileById), not a
  // defect. Present values, in the engine's own terms (profileById):
  //   - explicit null/undefined == missing (deleted, the keyframes precedent);
  //   - a non-string is dropped with a warning (the multicamGroups "not an
  //     array; ignored" precedent);
  //   - a blank/whitespace string is dropped silently (profileById treats a
  //     blank id as the genericSrt default);
  //   - a known id (SUBTITLE_PROFILE_IDS) rides the round-trip in its
  //     canonical trimmed form - exactly what store.setSubtitleProfile writes;
  //   - an unknown non-empty id is repaired to genericSrt WITH a warning -
  //     the SAME fallback profileById applies at export time, so the exporter
  //     never sees an unknown id from a normalized project, and the repair is
  //     idempotent (the second pass finds a known id and stays byte-stable).
  // Complement: store.setSubtitleProfile REJECTS unknown ids on the write
  // path, so this branch only fires on hand-edited or foreign files.
  if ('subtitleProfile' in project) {
    const raw = project.subtitleProfile;
    if (raw === null || raw === undefined) {
      delete project.subtitleProfile; // explicit null/undefined == missing
    } else if (typeof raw !== 'string') {
      warn('Project subtitleProfile is not a string; ignored.');
      delete project.subtitleProfile;
    } else {
      const key = raw.trim();
      if (!key) {
        delete project.subtitleProfile; // blank == absent (profileById silent default)
      } else if (SUBTITLE_PROFILE_IDS.includes(key)) {
        project.subtitleProfile = key; // canonical trimmed known id
      } else {
        warn(`Subtitle profile "${key.slice(0, 40)}" is unknown - using genericSrt.`);
        project.subtitleProfile = 'genericSrt';
      }
    }
  }

  // ---- markers (ruler flags used to time hooks / chapters) ----
  if (project.markers === undefined || project.markers === null) {
    project.markers = [];
  } else if (!Array.isArray(project.markers)) {
    throw new Error('Invalid project: "markers" must be an array');
  }
  if (project.markers.length > LIMITS.markers) {
    throw new Error(`Invalid project: too many markers (${project.markers.length} > ${LIMITS.markers})`);
  }
  const usedMarkerIds = new Set();
  const keptMarkers = [];
  for (const marker of project.markers) {
    if (!isObj(marker)) { warn('Dropped a marker that is not an object.'); continue; }
    marker.id = ensureId(marker.id, 'marker', usedMarkerIds, warn);
    const t = toNum(marker.time);
    if (!Number.isFinite(t)) { warn(`Dropped marker ${marker.id}: non-numeric time.`); continue; }
    marker.time = clampNum(t, 0, MAX_TIME);
    if (typeof marker.label !== 'string') marker.label = marker.label == null ? '' : String(marker.label);
    marker.label = marker.label.slice(0, 120);
    keptMarkers.push(marker);
  }
  if (keptMarkers.length !== project.markers.length) project.markers = keptMarkers;
  project.markers.sort((a, b) => a.time - b.time);

  // ---- review comments (Sprint 17B Review & Feedback Lite) ----
  // ABSENT STAYS ABSENT (the keyframes/color/multicamGroups precedent): legacy
  // projects never carry the key, and seeding it here would break the
  // byte-stable round-trip - newProject seeds [] for fresh ones and the store
  // write APIs seed it on demand. An explicit null is treated as missing
  // (deleted, like keyframes); a non-array is dropped with a warning.
  // A present array is repaired through feedback.js: pin fields (time/author/
  // label/text/id) via normalizeFeedbackPin - the SAME emoji-safe code-point
  // caps and control-char stripping the review-file parser applies - ids via
  // ensureId (regenerated when missing/duplicated, the marker precedent), and
  // annotations via normalizeCommentOps (geometry builders; an explicit empty
  // list is dropped, the cue.words precedent). Entries over the cap are
  // trimmed with a warning (the multicamGroups precedent - review files are
  // already capped at FEEDBACK_LIMITS.pins by the parser). Stored comments
  // use the canonical key order {id, time, author, label, text,
  // annotations?, status?} - the same order store.js addComment/
  // importReviewComments write - so load-then-save stays byte-stable for
  // comment-carrying projects too. S110-F: the additive status key (N62/
  // N65) rides the SAME feedback.js rule the engine owns and sits LAST,
  // ABSENT for the default 'open' (the engine's lean shape).
  if ('comments' in project) {
    if (project.comments === null || project.comments === undefined) {
      delete project.comments; // explicit null/undefined == missing
    } else if (!Array.isArray(project.comments)) {
      warn('Project comments is not an array; ignored.');
      delete project.comments;
    } else {
      if (project.comments.length > LIMITS.comments) {
        warn(`Too many review comments (${project.comments.length}); kept the first ${LIMITS.comments}.`);
        project.comments = project.comments.slice(0, LIMITS.comments);
      }
      const usedCommentIds = new Set();
      const keptComments = [];
      for (const raw of project.comments) {
        if (!isObj(raw)) { warn('Dropped a review comment that is not an object.'); continue; }
        const input = { time: raw.time, author: raw.author, label: raw.label, text: raw.text };
        if (typeof raw.id === 'string' && raw.id.trim()) input.id = raw.id;
        // S110-F: status rides additively through the SAME rule feedback.js
        // owns (normalizeFeedbackPin -> normalizeStatus): a valid status in
        // COMMENT_STATUSES keeps, junk repairs to the 'open' default + warning
        // through this loop's existing warn() channel, and the default itself
        // rides NO key. validate.js already imports feedback.js, so the load
        // path cannot drift from the engine's single status rule.
        if (raw.status !== undefined) input.status = raw.status;
        const { pin, warnings: pw } = normalizeFeedbackPin(input);
        for (const msg of pw) warn(`Review comment: ${msg}`);
        pin.id = ensureId(pin.id, 'comment', usedCommentIds, warn);
        const comment = {
          id: pin.id, time: pin.time, author: pin.author, label: pin.label, text: pin.text
        };
        if ('annotations' in raw && raw.annotations !== undefined && raw.annotations !== null) {
          if (!Array.isArray(raw.annotations)) {
            warn(`Review comment ${pin.id}: annotations is not an array; ignored.`);
          } else {
            const { ops, warnings: ow } = normalizeCommentOps(raw.annotations);
            for (const msg of ow) warn(`Review comment ${pin.id}: ${msg}`);
            if (ops.length) comment.annotations = ops; // empty stays absent (cue.words precedent)
          }
        }
        // S110-F: status sits LAST in the stored shape {id, time, author,
        // label, text, annotations?, status?} and is ABSENT for the default
        // 'open' (the engine's lean shape), so a status-less comment keeps its
        // exact v1 JSON bytes and a status-bearing one round-trips save->load.
        if (pin.status !== undefined) comment.status = pin.status;
        keptComments.push(comment);
      }
      project.comments = keptComments;
      // deterministic order: time, then author, then text (normalizeFeedbackPins comparator)
      project.comments.sort((a, b) =>
        (a.time - b.time) ||
        (a.author < b.author ? -1 : a.author > b.author ? 1 : 0) ||
        (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
    }
  }

  // ---- brand watermark (logo overlay) ----
  if (!isObj(project.brand)) {
    project.brand = { ...BRAND_DEFAULTS };
  } else {
    const br = project.brand;
    for (const [key, def] of Object.entries(BRAND_DEFAULTS)) {
      if (!(key in br)) br[key] = def;
    }
    br.on = typeof br.on === 'boolean' ? br.on : false;
    if (!BRAND_CORNERS.includes(br.corner)) br.corner = 'br';
    br.margin = Math.round(clampNum(finiteOr(br.margin, 48, null, ''), 0, 2000));
    br.scale = clampNum(finiteOr(br.scale, 0.16, null, ''), 0.02, 1);
    br.opacity = clampNum(finiteOr(br.opacity, 0.9, null, ''), 0, 1);
    if (typeof br.mediaId !== 'string' || !br.mediaId) br.mediaId = null;
    else {
      const logo = mediaById.get(br.mediaId);
      if (!logo) {
        warn('Brand watermark: the chosen logo is not in the media library; watermark disabled.');
        br.mediaId = null;
        br.on = false;
      }
    }
    if (!br.mediaId) br.on = false;
  }

  // ---- audio mix defaults (ducking / loudness normalisation) ----
  if (!isObj(project.mix)) {
    project.mix = { ...MIX_DEFAULTS };
  } else {
    const mx = project.mix;
    for (const [key, def] of Object.entries(MIX_DEFAULTS)) {
      if (!(key in mx)) mx[key] = def;
    }
    mx.ducking = typeof mx.ducking === 'boolean' ? mx.ducking : false;
    mx.loudnorm = typeof mx.loudnorm === 'boolean' ? mx.loudnorm : false;
    mx.musicVolume = clampNum(finiteOr(mx.musicVolume, 1, null, ''), 0, 2);
    mx.voiceVolume = clampNum(finiteOr(mx.voiceVolume, 1, null, ''), 0, 2);
    // Sprint 5: noise removal flag + voice preset (repair-with-warning).
    mx.noiseRemove = typeof mx.noiseRemove === 'boolean' ? mx.noiseRemove : false;
    if (mx.voicePreset === undefined || mx.voicePreset === null || mx.voicePreset === 'none') {
      mx.voicePreset = null;
    } else if (typeof mx.voicePreset !== 'string' || !VOICE_PRESETS.includes(mx.voicePreset)) {
      warn(`Unknown voice preset "${String(mx.voicePreset).slice(0, 30)}"; using none.`);
      mx.voicePreset = null;
    }
  }

  // ---- per-track audio chains (Sprint 40A Audio Chain Builder) ----
  // ABSENT STAYS ABSENT (the multicamGroups/comments/subtitleProfile
  // precedent): legacy projects never carry project.audioChains, and seeding
  // it here would break the byte-stable round-trip - newProject seeds {} for
  // fresh ones and the store write APIs seed on demand. An explicit null is
  // treated as missing (deleted, the keyframes precedent); a non-object is
  // dropped with a warning (the multicamGroups "not an array; ignored"
  // precedent). A present object is repaired entry by entry through
  // audiochain.js normalizeChain - the SAME stage whitelist + param
  // clamp/repair + one-stage-per-type dedupe setTrackAudioChain applies -
  // with entries capped at LIMITS.audioChains (the multicamGroups cap
  // precedent - "kept the first N" on the raw insertion order) and
  // canonicalized into ascending trackId order (the comments.sort precedent)
  // so load-then-save is byte-stable for chain-carrying projects. Entries
  // whose track no longer exists are dropped with a warning (the
  // brand.mediaId dangling-ref precedent); a chain that normalizes to zero
  // stages is dropped silently (the store never stores empty lists -
  // clearTrackAudioChain deletes the entry instead, so "no chain" is the one
  // canonical absent form).
  if ('audioChains' in project) {
    if (project.audioChains === null || project.audioChains === undefined) {
      delete project.audioChains; // explicit null/undefined == missing
    } else if (!isObj(project.audioChains)) {
      warn('Project audioChains is not an object; ignored.');
      delete project.audioChains;
    } else {
      const knownTrackIds = new Set(project.tracks.map(t => t.id));
      let entries = Object.entries(project.audioChains);
      if (entries.length > LIMITS.audioChains) {
        warn(`Too many audio chains (${entries.length}); kept the first ${LIMITS.audioChains}.`);
        entries = entries.slice(0, LIMITS.audioChains);
      }
      entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const kept = {};
      for (const [rawId, rawChain] of entries) {
        const trackId = typeof rawId === 'string' ? rawId.trim() : '';
        if (!trackId || !knownTrackIds.has(trackId)) {
          warn(`Audio chain for track "${String(rawId).slice(0, 40)}" dropped: the track does not exist.`);
          continue;
        }
        if (!Array.isArray(rawChain)) {
          warn(`Audio chain for track "${trackId}" is not an array; ignored.`);
          continue;
        }
        const { chain, warnings } = normalizeChain(rawChain);
        for (const msg of warnings) warn(`Audio chain for track "${trackId}": ${msg}`);
        if (chain.length) kept[trackId] = chain;
      }
      project.audioChains = kept;
    }
  }

  // ---- cover plans (Sprint 41 plan-cover registry) ----
  // ABSENT STAYS ABSENT (the audioChains/multicamGroups/subtitleProfile
  // precedent): legacy projects never carry project.coverPlans, and seeding
  // it here would break the byte-stable round-trip - newProject seeds {} for
  // fresh ones and the store write APIs seed on demand. An explicit null is
  // treated as missing (deleted, the keyframes precedent); a non-object is
  // dropped with a warning (the multicamGroups "not an object; ignored"
  // precedent). A present object is repaired entry by entry through covers.js
  // normalizeCoverPlanRecord - the SAME canonical shape + caps + registry
  // fallbacks saveCoverPlan writes - with entries capped at LIMITS.coverPlans
  // (the audioChains cap precedent - "kept the first N" on the raw insertion
  // order) and canonicalized into ascending plan-id order (the audioChains
  // sort precedent) so load-then-save is byte-stable for plan-carrying
  // projects. Blank/unusable ids are dropped with a warning.
  if ('coverPlans' in project) {
    if (project.coverPlans === null || project.coverPlans === undefined) {
      delete project.coverPlans; // explicit null/undefined == missing
    } else if (!isObj(project.coverPlans)) {
      warn('Project coverPlans is not an object; ignored.');
      delete project.coverPlans;
    } else {
      let entries = Object.entries(project.coverPlans);
      if (entries.length > LIMITS.coverPlans) {
        warn(`Too many cover plans (${entries.length}); kept the first ${LIMITS.coverPlans}.`);
        entries = entries.slice(0, LIMITS.coverPlans);
      }
      entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const kept = {};
      for (const [rawId, rawRecord] of entries) {
        const id = normalizeCoverPlanId(rawId);
        if (!id) {
          warn(`Cover plan "${String(rawId).slice(0, 40)}" dropped: the plan id is blank.`);
          continue;
        }
        // a non-object record is DROPPED with a warning (the multicamGroups/
        // audioChains entry precedent - "not an object; ignored"), never
        // repaired into an all-defaults plan the user never saved.
        if (!isObj(rawRecord)) {
          warn(`Cover plan "${id}" record is not an object; ignored.`);
          continue;
        }
        const { record, warnings: rw } = normalizeCoverPlanRecord(rawRecord);
        for (const msg of rw) warn(`Cover plan "${id}": ${msg}`);
        kept[id] = record;
      }
      project.coverPlans = kept;
    }
  }

  // ---- beat analysis cache (music tempo for beat-synced cuts) ----
  if (!isObj(project.beats)) {
    project.beats = null;
  } else {
    const bt = project.beats;
    const times = Array.isArray(bt.times) ? bt.times.map(toNum).filter(Number.isFinite) : [];
    bt.times = times.slice(0, 20000).map(t => clampNum(t, 0, MAX_TIME));
    bt.bpm = clampNum(finiteOr(bt.bpm, 0, null, ''), 0, 400);
    if (typeof bt.mediaId !== 'string' || !bt.mediaId) bt.mediaId = null;
    if (!bt.times.length) project.beats = null;
  }

  // ---- multicam groups (Sprint 13 Multicam & Sync) ----
  // ABSENT STAYS ABSENT: legacy projects never carry the key (newProject seeds
  // [] for fresh ones), and seeding it here would break the byte-stable
  // round-trip - the keyframes/color precedent. An explicit null is treated as
  // missing (deleted, like keyframes); a non-array is dropped with a warning.
  // A present array is repaired through multicam.js normalizeMulticamGroup:
  // id/name caps, unique angle clipIds (also UNIQUE ACROSS groups - a clip
  // belongs to at most one group), dangling clip refs dropped with warnings,
  // offsets finite within +-MULTICAM_MAX_OFFSET_SEC, switches validated in
  // planAngleSwitches shape with angleIndex remapped after angle drops.
  // Single-angle groups are KEPT with a warning (the GUI may be mid-setup);
  // groups left without angles are dropped.
  if ('multicamGroups' in project) {
    if (project.multicamGroups === null || project.multicamGroups === undefined) {
      delete project.multicamGroups; // explicit null/undefined == missing
    } else if (!Array.isArray(project.multicamGroups)) {
      warn('Project multicamGroups is not an array; ignored.');
      delete project.multicamGroups;
    } else {
      if (project.multicamGroups.length > MULTICAM_MAX_GROUPS) {
        warn(`Too many multicam groups (${project.multicamGroups.length}); kept the first ${MULTICAM_MAX_GROUPS}.`);
        project.multicamGroups = project.multicamGroups.slice(0, MULTICAM_MAX_GROUPS);
      }
      const keptGroups = [];
      const claimedClips = new Set(); // a clip may belong to at most one group
      // Dangling-angle check against the clips that SURVIVED normalization
      // (usedClipIds also holds ids of clips dropped for unknown media).
      const liveClipIds = new Set();
      for (const t of project.tracks) for (const c of t.clips) liveClipIds.add(c.id);
      for (const raw of project.multicamGroups) {
        if (!isObj(raw)) { warn('Dropped a multicam group that is not an object.'); continue; }
        const res = normalizeMulticamGroup(raw, { knownClipIds: liveClipIds });
        for (const msg of res.warnings) warn(`Multicam group: ${msg}`);
        let g = res.group;
        // cross-group uniqueness: drop angles another group already claimed and
        // remap (or drop) the switch references to the removed angles.
        const keptAngles = [];
        const indexMap = new Map();
        for (let i = 0; i < g.angles.length; i++) {
          if (claimedClips.has(g.angles[i].clipId)) {
            warn(`Multicam group "${g.name}": angle clip ${g.angles[i].clipId} already belongs to another group; dropped.`);
            continue;
          }
          claimedClips.add(g.angles[i].clipId);
          indexMap.set(i, keptAngles.length);
          keptAngles.push(g.angles[i]);
        }
        if (keptAngles.length !== g.angles.length) {
          const remapped = [];
          for (const s of g.switches) {
            const ni = indexMap.get(s.angleIndex);
            if (ni === undefined) {
              warn(`Multicam group "${g.name}": switch at ${s.start}s referenced a removed angle; dropped.`);
              continue;
            }
            remapped.push(ni === s.angleIndex ? s : { ...s, angleIndex: ni });
          }
          g = { ...g, angles: keptAngles, switches: remapped };
        }
        if (!g.angles.length) { warn(`Dropped multicam group "${g.name}": no valid angles left.`); continue; }
        if (g.angles.length === 1) warn(`Multicam group "${g.name}" has a single angle; a switch plan needs at least two.`);
        keptGroups.push(g);
      }
      project.multicamGroups = keptGroups;
    }
  }

  // ---- track reconciliation (repairs crafted / hand-edited overlaps) ----
  for (const track of project.tracks) {
    const sorted = [...track.clips].sort((a, b) => (a.start - b.start) || (String(a.id) < String(b.id) ? -1 : 1));
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i], b = sorted[i + 1];
      const overlap = a.start + a.duration - b.start;
      if (overlap >= MIN_TRANSITION - EPS && !a.transition) {
        warn(`Track "${track.name}": clips ${a.id} and ${b.id} overlap by ${overlap.toFixed(2)}s without a transition; added a fade.`);
      } else if (overlap > EPS && overlap < MIN_TRANSITION - EPS) {
        warn(`Track "${track.name}": clips ${a.id} and ${b.id} overlap by ${overlap.toFixed(3)}s (below ${MIN_TRANSITION}s); the later clip was moved.`);
      }
    }
    const last = sorted[sorted.length - 1];
    if (last && last.transition) warn(`Track "${track.name}": last clip ${last.id} cannot have an outgoing transition; it was removed.`);
    reconcileClips(track.clips, MIN_TRANSITION);
  }

  Object.defineProperty(project, 'warnings', {
    value: warnings, enumerable: false, writable: true, configurable: true
  });
  return project;
}

export function validateProject(input) {
  const errors = [];
  const warnings = [];
  let project;
  try {
    project = normalizeProject(input);
    if (Array.isArray(project.warnings)) warnings.push(...project.warnings);
  } catch (e) {
    errors.push(e && e.message ? e.message : String(e));
    return { valid: false, errors, warnings };
  }

  for (const track of project.tracks) {
    const clips = [...track.clips].sort((a, b) => (a.start - b.start) || (String(a.id) < String(b.id) ? -1 : 1));
    for (let i = 0; i < clips.length - 1; i++) {
      const a = clips[i], b = clips[i + 1];
      const overlap = a.start + a.duration - b.start;
      if (overlap > 0.05 && !a.transition) {
        errors.push(`Track "${track.name}": clips ${a.id} and ${b.id} overlap by ${overlap.toFixed(2)}s without a transition.`);
      }
      if (a.transition) {
        const maxDur = Math.min(Math.max(overlap, 0), a.duration, b.duration);
        if (toNum(a.transition.duration) > maxDur + 1e-6) {
          errors.push(`Track "${track.name}": transition on clip ${a.id} (${a.transition.duration}s) is longer than the available ${maxDur.toFixed(3)}s.`);
        }
      }
    }
    const last = clips[clips.length - 1];
    if (last && last.transition) errors.push(`Track "${track.name}": last clip ${last.id} has an outgoing transition.`);
  }
  for (const m of project.media) {
    if (!isLocalAbsolutePath(m.path)) warnings.push(`Media "${m.name || m.id}" does not use a local absolute path.`);
    if (!(m.duration > 0) || m.duration > MEDIA_MAX_DURATION) warnings.push(`Media "${m.name || m.id}" duration ${m.duration}s is outside (0, ${MEDIA_MAX_DURATION}].`);
  }
  // creator extras
  const end = (() => {
    let e = 0;
    for (const t of project.tracks) for (const c of t.clips) e = Math.max(e, c.start + c.duration);
    return e;
  })();
  if (project.brand && project.brand.on) {
    if (!project.brand.mediaId) errors.push('Brand watermark is enabled but no logo is selected.');
    else if (!project.media.some(m => m.id === project.brand.mediaId)) errors.push('Brand watermark points at media that is not in the library.');
  }
  for (const marker of project.markers || []) {
    if (!Number.isFinite(marker.time) || marker.time < 0) errors.push(`Marker ${marker.id} has an invalid time.`);
    else if (end > 0 && marker.time > end + 0.5) warnings.push(`Marker ${marker.id} sits after the end of the timeline.`);
  }
  for (const cue of project.subtitles) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end)) errors.push(`Subtitle cue ${cue.id} has non-numeric times.`);
    else if (!(cue.end > cue.start)) errors.push(`Subtitle cue ${cue.id} ends before it starts.`);
  }
  if (project.subtitleStyle) {
    const st = project.subtitleStyle;
    if (!(st.size >= 8 && st.size <= 400)) warnings.push(`Subtitle size ${st.size} is outside 8..400.`);
    if (!(st.bottom >= 0)) warnings.push(`Subtitle bottom margin ${st.bottom} is negative.`);
  }
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (!FIT_IDS.includes(clip.fit)) errors.push(`Clip ${clip.id} has an unknown fit mode "${clip.fit}".`);
      if (clip.title && !TITLE_ANIM_IDS.includes(clip.title.animation)) errors.push(`Clip ${clip.id} has an unknown title animation "${clip.title.animation}".`);
    }
  }
  return { valid: errors.length === 0, errors, warnings };
}
