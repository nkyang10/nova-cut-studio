// store.js - central project state, mutations, undo/redo
import { uid, clamp, TRANSITION_LIST, FIT_IDS } from './util.js';
import { getPreset, presetIdFor } from './presets.js';
import { normalizeProject, reconcileClips, MIN_TRANSITION, CHROMA_DEFAULTS, CHROMA_BG_TYPES, VOICE_PRESETS } from './validate.js';
import { normalizeKeyframes } from './keyframes.js';
import { normalizeLut, COLOR_DEFAULTS } from './color.js';
import {
  MULTICAM_MAX_GROUPS, MULTICAM_MAX_ANGLES, MULTICAM_MAX_SWITCHES,
  MULTICAM_MAX_OFFSET_SEC, MULTICAM_NAME_MAX
} from './multicam.js';
// Sprint 17B: review comments share the feedback.js pin/annotation repair
// helpers + dedupe key with the load path (validate.js) and the review-file
// round-trip. feedback.js imports nothing, so this cannot create a cycle.
import {
  normalizeFeedbackPin, normalizeCommentOps, attachAnnotationsToComments,
  commentDedupeKey, FEEDBACK_LIMITS,
  COMMENT_STATUSES // S112-B (task-172): the status vocabulary - ONE source shared with the engine + the GUI
} from './feedback.js';
// Sprint 18A: media organization (tags/ratings/keywords) shares the pure
// token/rating repair helpers with the load path (validate.js) and the smart
// album engine. mediaorg.js imports nothing (dependency-free by contract), so
// this import cannot create a cycle.
import {
  normalizeMediaTags, normalizeMediaKeywords, clampMediaRating,
  MEDIA_KEYWORD_MAX
} from './mediaorg.js';
// Sprint 29A: protected pauses (Auto Cut Review Flow) share the pure region
// repair helpers + cap with the load path (validate.js). autocut.js imports
// nothing (dependency-free by contract, node: imports are lazy inside
// detectSilences only), so this import cannot create a cycle.
import { normalizeProtectedPause, PROTECTED_PAUSE_MAX } from './autocut.js';
// Sprint 30B (task-66): subtitle export profiles (project.subtitleProfile)
// share the pure profile registry with the load path (validate.js) and the
// export generators, so setSubtitleProfile only ever writes a known id.
// subtitles.js imports nothing (dependency-free by contract), so this import
// cannot create a cycle.
import { SUBTITLE_PROFILE_IDS } from './subtitles.js';
// Sprint 40A (task-74): per-track audio chains (project.audioChains) share the
// pure chain model + normalizer with the load path (validate.js), so a chain
// loaded from disk is exactly what setTrackAudioChain writes. audiochain.js
// imports nothing (dependency-free by contract), so this import cannot create
// a cycle.
import { normalizeChain, CHAIN_PRESETS, presetChain } from './audiochain.js';
// Sprint 41 (task-80 item 3): the Cover Studio plan-cover registry
// (project.coverPlans) shares the pure record normalizer + id cap with the
// load path (validate.js) and the Cover Studio UI, so a plan loaded from disk
// is exactly what saveCoverPlan writes. covers.js imports only presets.js
// (pure data), so this import cannot create a cycle.
import { normalizeCoverPlanRecord, normalizeCoverPlanId } from './covers.js';

export { MIN_TRANSITION };
export { normalizeProject, validateProject, VOICE_PRESETS } from './validate.js';

const listeners = {};
export function on(evt, fn) { (listeners[evt] ||= []).push(fn); }
export function emit(evt, data) { (listeners[evt] || []).forEach(fn => fn(data)); }

export const state = {
  project: null,
  selection: new Set(),       // clip ids
  selectedTransition: null,   // clip id whose outgoing transition is selected
  playhead: 0,
  playing: false,
  loop: false,
  masterVolume: 1,
  tool: 'select',             // 'select' | 'razor'
  snap: true,
  zoom: 1,                    // px per sec multiplier
  currentFile: null,          // loaded .ncproj path
  dirty: false,
  lastWarnings: [],           // repairs/warnings produced by the last deserialize()
  beats: null,                // { bpm, beats:[], onsets:[], duration } for the analysed music
  beatSource: null,           // media id the beat grid came from
  showBeats: false,           // beat grid overlay on the timeline
  safeZones: false,           // platform safe-zone guides in the preview
  autoCut: {                  // session-only silence analysis cache for Auto Cut
    byMedia: {},              // mediaId -> [{start, end, duration}] in source seconds
    thresholdDb: -35,
    minSilenceSec: 0.6,
    padSec: 0.1,
    maxCutSec: 10
  },
  welcomeOpen: true,          // start screen visibility
  lastAutosave: 0
};

export function newProject(preset = null) {
  const spec = typeof preset === 'string' ? getPreset(preset) : preset;
  const base = spec && spec.width > 0
    ? { width: Math.round(spec.width), height: Math.round(spec.height), fps: Number(spec.fps) || 30 }
    : { width: 1920, height: 1080, fps: 30 };
  state.project = {
    name: 'Untitled Project',
    width: base.width, height: base.height, fps: base.fps,
    preset: spec && spec.id ? spec.id : (base.width === 1920 && base.height === 1080 ? 'youtube' : 'custom'),
    tracks: [
      { id: uid(), kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true, clips: [] },
      { id: uid(), kind: 'audio', name: 'Music', role: 'music', height: 48, muted: false, locked: false, visible: true, clips: [] }
    ],
    media: [],
    subtitles: [],
    markers: [],
    // Sprint 17B: 💬 review comments ({id, time, author, label, text,
    // annotations?}). Seeded like the other array fields; legacy projects
    // keep the key ABSENT until first use (validate.js never seeds it, so
    // their round-trips stay byte-stable) - the write APIs below seed it on
    // demand (the multicamGroups precedent).
    comments: [],
    // Sprint 13: multicam angle groups. Seeded like the other array fields;
    // legacy projects keep the key ABSENT until first use (validate.js never
    // seeds it, so their round-trips stay byte-stable) - the write APIs below
    // seed it on demand.
    multicamGroups: [],
    brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
    mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
    // Sprint 40A: per-track audio chains ({trackId: chain}, audiochain.js).
    // Seeded like the other container fields; legacy projects keep the key
    // ABSENT until first use (validate.js never seeds it, so their round-trips
    // stay byte-stable) - the write APIs below seed it on demand (the
    // multicamGroups/comments precedent).
    audioChains: {},
    // Sprint 41 (task-80 item 3): the Cover Studio plan-cover registry
    // ({planId: record}, covers.js normalizeCoverPlanRecord). Seeded like the
    // other container fields; legacy projects keep the key ABSENT until first
    // use (validate.js never seeds it, so their round-trips stay byte-stable)
    // - the write APIs below seed it on demand (the audioChains precedent).
    coverPlans: {},
    beats: null,
    subtitleStyle: {
      on: true, size: 48, color: '#ffffff', bottom: 60, outline: true,
      bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
      animation: 'fade', uppercase: false, style: 'classic'
    }
  };
  state.selection.clear();
  state.selectedTransition = null;
  state.playhead = 0;
  state.currentFile = null;
  state.dirty = false;
  state.lastWarnings = [];
  state.beats = null;
  state.beatSource = null;
  clearProxies(); // session-only proxy registry never crosses projects
  history.length = 0; future.length = 0;
  historyBytes = 0; futureBytes = 0;
  emit('change'); emit('selection'); emit('playhead'); emit('preset');
}

// ---------- history ----------
// Snapshots are full-project JSON strings (simple and lossless). To keep memory
// bounded for very large projects the stack is capped by entry count AND bytes.
const history = [];
const future = [];
const HISTORY_MAX = 60;
// Sprint 35 (task-71 item 2): audited at 48 MB and raised to 96 MB. Measured
// before: a 1h+ transcript-heavy project (240 clips + 3000 cues ~ 0.9 MB per
// full-project snapshot) lost the byte race at 53 of the 60 promised undo
// steps, and a 2 MB project bottomed out near 24. 96 MB restores the full 60
// -step depth for 1h+ projects (and 48 steps at 2 MB/snapshot) while keeping
// the worst-case renderer memory bounded (~96 MB of snapshot strings, well
// inside an Electron renderer heap). The count cap still binds for small
// projects, so the small-project contract (tests/store.test.mjs) is unchanged.
// Sprint 51 follow-up (audit item 4, lead decision): phase 5's word-level
// timings (S42 trEstimateAllTimings patches cue.words onto every cue) + S47
// overdub clips inflate the same 1h+ fixture to ~4.75 MB/snapshot, so the 96 MB
// byte cap bound at ~20 steps — eroding the S35 "60 steps on 1h+" promise on
// exactly the transcript-heavy sessions phase 5 created. Raised to 288 MB:
// 60 x 4.75 MB = 285 MB <= 288 MB restores the full 60-step depth on the
// post-phase-5 reference fixture; worst-case renderer memory (~288 MB of
// snapshot strings) stays well inside the heap, and the 60-entry COUNT cap
// still binds for small/typical projects (unchanged memory for them). Delta
// snapshots remain the longer-term fix if heavy projects grow past this.
const HISTORY_MAX_BYTES = 288 * 1024 * 1024; // ~288 MB of JSON text (S51 follow-up)
let historyBytes = 0;
let futureBytes = 0;

function snapshot() {
  const json = JSON.stringify(state.project);
  return { json, bytes: json.length * 2 }; // UTF-16 code units
}
function trimHistory() {
  while (history.length > HISTORY_MAX || (historyBytes > HISTORY_MAX_BYTES && history.length > 1)) {
    historyBytes -= history.shift().bytes;
  }
}

export function pushHistory() {
  const snap = snapshot();
  history.push(snap);
  historyBytes += snap.bytes;
  trimHistory();
  future.length = 0;
  futureBytes = 0;
  state.dirty = true;
}

export function undo() {
  if (!history.length) return false;
  const snap = snapshot();
  future.push(snap);
  futureBytes += snap.bytes;
  const entry = history.pop();
  historyBytes -= entry.bytes;
  state.project = JSON.parse(entry.json);
  sanitizeSelection();
  emit('change'); emit('selection');
  return true;
}

export function redo() {
  if (!future.length) return false;
  const snap = snapshot();
  history.push(snap);
  historyBytes += snap.bytes;
  trimHistory();
  const entry = future.pop();
  futureBytes -= entry.bytes;
  state.project = JSON.parse(entry.json);
  sanitizeSelection();
  emit('change'); emit('selection');
  return true;
}

function sanitizeSelection() {
  const ids = new Set(allClips().map(c => c.id));
  state.selection = new Set([...state.selection].filter(id => ids.has(id)));
  if (state.selectedTransition && !ids.has(state.selectedTransition)) state.selectedTransition = null;
}

// ---------- queries ----------
export function getMedia(id) { return state.project.media.find(m => m.id === id); }
export function getTrack(id) { return state.project.tracks.find(t => t.id === id); }
export function getClip(id) {
  for (const t of state.project.tracks) {
    const c = t.clips.find(c => c.id === id);
    if (c) return c;
  }
  return null;
}
export function allClips() {
  const out = [];
  for (const t of state.project.tracks) for (const c of t.clips) out.push(c);
  return out;
}
export function findClipTrack(clipId) {
  for (const t of state.project.tracks) {
    if (t.clips.some(c => c.id === clipId)) return t;
  }
  return null;
}
export function clipsSorted(track) {
  // deterministic for equal starts (same tie-break as reconcileClips in validate.js)
  return [...track.clips].sort((a, b) => (a.start - b.start)
    || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
}
export function clipEnd(clip) { return clip.start + clip.duration; }
export function clipSourceDuration(clip) { return clip.duration * clip.speed; }
export function timelineDuration() {
  let end = 0;
  for (const c of allClips()) end = Math.max(end, clipEnd(c));
  return end;
}
export function getClipAt(track, time) {
  return track.clips.find(c => time >= c.start - 1e-6 && time < clipEnd(c) - 1e-6) || null;
}

// ---------- media ----------
// Sprint 35 (task-71 item 1): import robustness - mixed frame rates / VFR
// screen captures were absorbed silently (probeMedia just rounded avg_frame_rate
// to 3 decimals, so a 27.5 or 126126/5005 rate rode straight into timeline
// math). snapImportFps is the pure fix: every imported rate snaps to the
// NEAREST nominal rate by RELATIVE distance (e.g. 27.5 -> 29.97: 8.24% away
// vs 8.33% for 30), and junk/absent/>480 rates fall back to 30. Pull-down
// rates (23.976 / 29.97 / 59.94) sit exactly on their nominal entry and are
// kept untouched. The snapped rate only ever replaces media.fps at
// IMPORT/RELINK time - loaded projects stay byte-stable (validate.js never
// rewrites a media fps).
export const NOMINAL_FPS = Object.freeze([
  12, 15, 23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 120, 144, 240
]);
export const FPS_INVALID_DEFAULT = 30; // junk/absent rates normalize to 30 (the house default)

// Pure + total: { fps, snapped, nominal, reason }. reason is null when the
// rate passed through untouched (it sits exactly on a nominal rate), 'snap'
// when it moved to the nearest nominal rate, 'invalid' when it fell back to
// FPS_INVALID_DEFAULT. opts.vfr marks a variable-frame-rate source (the
// main.js probe compares r_frame_rate against avg_frame_rate): the fps still
// snaps to the average's nominal neighbour, but the caller can warn that the
// source is VFR.
export function snapImportFps(fps, opts = {}) {
  const vfr = !!(opts && opts.vfr);
  const n = Number(fps);
  if (!Number.isFinite(n) || n <= 0 || n > 480) {
    return { fps: FPS_INVALID_DEFAULT, snapped: true, nominal: FPS_INVALID_DEFAULT, reason: 'invalid', vfr };
  }
  // Nearest nominal rate by RELATIVE distance (so 27.5 prefers 30 over 25:
  // 8.3% vs 10%). Strict < on an exact tie keeps the LOWER rate (the list is
  // ascending); pull-down rates sit exactly on their entry and pass through.
  let best = NOMINAL_FPS[0];
  let bestD = Infinity;
  for (const cand of NOMINAL_FPS) {
    const d = Math.abs(n - cand) / cand;
    if (d < bestD) { bestD = d; best = cand; }
  }
  if (best === n) return { fps: n, snapped: false, nominal: n, reason: null, vfr };
  return { fps: best, snapped: true, nominal: best, reason: 'snap', vfr };
}

export function addMediaInfo(info) {
  // S35 (task-71 item 1): odd/VFR rates snap to a nominal fps at import so
  // timeline math stays sane; the media shape itself is unchanged (fps is
  // already a media key - no new keys are seeded, byte stability holds).
  const snap = snapImportFps(info.fps, { vfr: info && info.vfr });
  const m = {
    id: uid(), path: info.path, name: info.name, kind: info.kind,
    duration: info.duration, width: info.width, height: info.height,
    fps: snap.fps, hasVideo: info.hasVideo, hasAudio: info.hasAudio,
    thumbUrl: null
  };
  // Sprint 18A: organization metadata (tags/rating/keywords) is deliberately
  // NOT seeded here - media entries stay in the legacy shape until the first
  // write (the multicamGroups/comments precedent keeps projects that never
  // tag anything byte-stable). The write APIs below seed on demand.
  state.project.media.push(m);
  state.dirty = true;
  emit('media');
  return m;
}

// ---------- media organization (Sprint 18A: tags / ratings / keywords) ----------
// Optional keys on media entries (caps + repair helpers live in mediaorg.js,
// shared with validate.js so a loaded entry and a freshly written one have
// exactly the same shape):
//   media.tags     = [string]  <= MEDIA_TAG_MAX (12) tags, <= MEDIA_TAG_CHAR_MAX (24) chars
//   media.rating   = integer 0..MEDIA_RATING_MAX (5) or null (unrated)
//   media.keywords = [string]  <= MEDIA_KEYWORD_MAX (24) search tokens, <= 24 chars
// CASE POLICY (documented): tags AND keywords are stored LOWERCASE and
// compared case-insensitively - every write and load goes through
// mediaorg.js normalizeMediaTags/normalizeMediaKeywords, so "Beach" and
// "beach" are one token. findMedia() lowercases its query terms the same way.
// LEGACY BYTE STABILITY (multicamGroups/comments precedent): none of the keys
// is seeded by addMediaInfo or by validate.js; the write APIs below seed on
// demand, so projects that never touch media organization serialize
// byte-identically. Every successful mutation is ONE history step and emits
// 'change'; a no-op (unknown id, same value, junk input) returns false
// WITHOUT pushing history (applyAutoCutPlan's "nothing to do" policy).
function sameStringList(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Replace the whole tag list. Junk entries are repaired silently here (the
// load path in validate.js is where warnings live - same split as keyframes).
export function setMediaTags(mediaId, tags) {
  const media = getMedia(mediaId);
  if (!media) return false;
  const next = normalizeMediaTags(tags).tags;
  const cur = Array.isArray(media.tags) ? media.tags : [];
  if (sameStringList(cur, next)) return false; // no-op: no history step, no seeding
  pushHistory();
  media.tags = next; // seeds the key on the first real write
  emit('change');
  return true;
}

// Set (or clear) the star rating. null/undefined/junk -> null (unrated);
// finite numbers round half-up and clamp into 0..MEDIA_RATING_MAX. Clearing
// writes an explicit null - the canonical unrated shape - while a media that
// was never rated keeps the key ABSENT (byte stability).
export function setMediaRating(mediaId, rating) {
  const media = getMedia(mediaId);
  if (!media) return false;
  const next = clampMediaRatingLocal(rating);
  const cur = 'rating' in media ? media.rating : null;
  if (cur === next) return false;
  pushHistory();
  media.rating = next;
  emit('change');
  return true;
}

// Local rating clamp: mediaorg.clampMediaRating covers the junk rules, but
// the store API treats an explicit undefined exactly like null (unrated).
function clampMediaRatingLocal(rating) {
  if (rating === undefined) return null;
  return clampMediaRating(rating);
}

// Add one search token (normalized through the shared keyword rules: control
// chars stripped, trimmed, lowercased, 24-char cap). False when the token is
// junk, already present, or the list is at MEDIA_KEYWORD_MAX.
export function addMediaKeyword(mediaId, kw) {
  const media = getMedia(mediaId);
  if (!media) return false;
  const { keywords } = normalizeMediaKeywords([kw]);
  if (!keywords.length) return false; // junk / empty token
  const token = keywords[0];
  const cur = Array.isArray(media.keywords) ? media.keywords : [];
  if (cur.includes(token)) return false;
  if (cur.length >= MEDIA_KEYWORD_MAX) return false;
  pushHistory();
  media.keywords = [...cur, token];
  emit('change');
  return true;
}

// Remove one token (case-insensitive). READ path: a media without keywords
// never grows the key (false, no history).
export function removeMediaKeyword(mediaId, kw) {
  const media = getMedia(mediaId);
  if (!media) return false;
  const cur = Array.isArray(media.keywords) ? media.keywords : [];
  if (!cur.length) return false;
  const token = String(kw == null ? '' : kw).trim().toLowerCase();
  if (!token) return false;
  const idx = cur.indexOf(token);
  if (idx < 0) return false;
  pushHistory();
  media.keywords = cur.filter((_, i) => i !== idx);
  emit('change');
  return true;
}

// Pure-ish query over the media library (read-only: never seeds, never emits,
// never pushes history - reusable by smart albums and the S18-B GUI).
// Criteria compose with AND; within `tags` the match is ANY (the media
// carries at least one requested tag). Junk criteria are ignored; tag/
// keyword/kind matching is case-insensitive (the lowercase policy), the
// keyword is a whole-token match. ratingMin excludes UNRATED media (a media
// without a finite rating never satisfies it). Junk entries are skipped.
export function findMedia(query = {}) {
  const list = state.project && Array.isArray(state.project.media) ? state.project.media : [];
  const q = query && typeof query === 'object' && !Array.isArray(query) ? query : {};
  let tagSet = null;
  if (Array.isArray(q.tags)) {
    const tags = normalizeMediaTags(q.tags).tags;
    if (tags.length) tagSet = new Set(tags);
  }
  let ratingMin = null;
  if (q.ratingMin !== undefined && q.ratingMin !== null) {
    const n = typeof q.ratingMin === 'string' && !q.ratingMin.trim() ? NaN : Number(q.ratingMin);
    if (typeof q.ratingMin !== 'boolean' && Number.isFinite(n)) ratingMin = n;
  }
  let keyword = null;
  if (typeof q.keyword === 'string') {
    const k = normalizeMediaKeywords([q.keyword]).keywords[0];
    if (k) keyword = k;
  }
  const kind = typeof q.kind === 'string' && q.kind.trim() ? q.kind.trim().toLowerCase() : null;
  return list.filter(m => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
    if (tagSet) {
      const tags = Array.isArray(m.tags) ? m.tags : [];
      let hit = false;
      for (const t of tags) {
        if (typeof t === 'string' && tagSet.has(t.toLowerCase())) { hit = true; break; }
      }
      if (!hit) return false;
    }
    if (ratingMin !== null) {
      const r = typeof m.rating === 'string' && !m.rating.trim() ? NaN : Number(m.rating);
      if (typeof m.rating === 'boolean' || !Number.isFinite(r) || r < ratingMin) return false;
    }
    if (keyword) {
      const keywords = Array.isArray(m.keywords) ? m.keywords : [];
      let hit = false;
      for (const k of keywords) {
        if (typeof k === 'string' && k.toLowerCase() === keyword) { hit = true; break; }
      }
      if (!hit) return false;
    }
    if (kind) {
      const mk = typeof m.kind === 'string' ? m.kind.trim().toLowerCase() : '';
      if (mk !== kind) return false;
    }
    return true;
  });
}

// ---------- protected pauses (Sprint 29A: Auto Cut Review Flow) ----------
// media.protectedPauses = [{id, start, end}] - SOURCE-second regions of the
// media file that Auto Cut must NEVER cut through (planAutoCut expands each by
// padSec on both sides and skips overlapping silences with a warning).
//
// STORAGE DECISION (documented): PER MEDIA, not a project-level map. The
// regions are properties of one media file - they mirror the silencesByMedia
// source-second contract in autocut.js - and media entries already carry
// optional model keys under the S18A/S13 precedent (tags/rating/keywords,
// multicamGroups): the key is NEVER seeded by addMediaInfo or validate.js
// (legacy projects round-trip byte-stable), the write APIs below seed it on
// demand, and an explicit null is treated as missing. Caps + repair helpers
// live in autocut.js (normalizeProtectedPause / PROTECTED_PAUSE_MAX), shared
// with the validate.js load path so a loaded entry and a written one match.
//
// Every successful mutation is ONE history step and emits 'change'; a no-op
// (unknown mediaId, junk region, exact duplicate, cap reached) returns false
// WITHOUT pushing history (the media-org "nothing to do" policy).
export function protectedPausesFor(mediaId) {
  const media = getMedia(mediaId);
  const cur = media && Array.isArray(media.protectedPauses) ? media.protectedPauses : [];
  return cur.map(p => ({ ...p })); // defensive copy: callers never mutate state
}

export function addProtectedPause(mediaId, region) {
  const media = getMedia(mediaId);
  if (!media) return false; // unknown id: no-op, no history step
  const pause = normalizeProtectedPause(region, {
    duration: Number.isFinite(media.duration) ? media.duration : undefined
  });
  if (!pause) return false; // junk / empty / fully-outside region
  const cur = Array.isArray(media.protectedPauses) ? media.protectedPauses : [];
  if (cur.length >= PROTECTED_PAUSE_MAX) return false; // cap per media
  if (cur.some(p => p.start === pause.start && p.end === pause.end)) return false; // exact duplicate
  pushHistory();
  media.protectedPauses = [...cur, { id: uid(), start: pause.start, end: pause.end }];
  emit('change');
  return true;
}

// Remove one pause by id (string) or by index (integer, 0-based). The id form
// is the stable contract (ids survive sorting/insertion); the index form is a
// convenience for GUI list rows. READ path: a media that never had pauses
// never grows the key (false, no history). Emptying the list keeps the key as
// [] (the removeMediaKeyword precedent).
export function removeProtectedPause(mediaId, pauseRef) {
  const media = getMedia(mediaId);
  if (!media) return false;
  const cur = Array.isArray(media.protectedPauses) ? media.protectedPauses : [];
  if (!cur.length) return false;
  let idx = -1;
  if (typeof pauseRef === 'number' && Number.isFinite(pauseRef) && Number.isInteger(pauseRef) && pauseRef >= 0) {
    if (pauseRef < cur.length) idx = pauseRef;
  } else if (pauseRef !== undefined && pauseRef !== null) {
    const key = String(pauseRef);
    idx = cur.findIndex(p => p && p.id === key);
  }
  if (idx < 0) return false;
  pushHistory();
  media.protectedPauses = cur.filter((_, i) => i !== idx);
  emit('change');
  return true;
}

// ---------- relink (Sprint 26C task-58: batch relink wizard) ----------
// The S18-B disk report relinks ONE missing media inline (app.js relinkMedia:
// pushHistory + direct patch + emit - the renameMulticamGroup precedent)
// because the store had NO path-replacement API. This section is that API,
// generalised to a batch (the S18-B note deferred exactly this):
//
//   setMediaPath(mediaId, newPath, meta?)   one relink
//   relinkMediaBatch(entries)              N relinks in ONE history step
//
// CONTRACTS (documented):
//  - The store stays DOM/node-free: it NEVER touches the filesystem. The
//    "path exists + is probeable" check is the CALLER's job via the main.js
//    'media:probe' IPC (preload mediaProbe) - the store validates shape only.
//  - Kind validation: newPath's extension must match the media's kind per
//    MEDIA_KIND_EXTS below. The map mirrors main.js's probeMedia kind
//    classification (CJS mirror precedent - proxyCacheName): .gif counts as
//    video because main.js's IMAGE_EXTS excludes it, and subtitle extensions
//    (.srt/.vtt/.ass/.ssa) are absent because ffprobe cannot probe them (they
//    never become media). A media whose kind is NOT one of the three (junk /
//    legacy) accepts any extension - validate.js repairs kinds on load, so
//    this only guards hand-built state.
//  - No-op policy (S18-A media-org precedent): unknown mediaId, junk path,
//    kind mismatch or a path equal to the current one (Windows case- and
//    separator-insensitive - the importMedia normPath precedent) return false
//    WITHOUT pushing history.
//  - meta (optional): probe-derived fields {duration, width, height, fps,
//    hasVideo, hasAudio} merged onto the entry (finite numbers / booleans
//    only, junk ignored). When meta applies, thumbUrl is nulled (the old thumb
//    is stale - the caller regenerates it, the relinkMedia precedent).
//  - Every successful mutation is ONE history step (relinkMediaBatch: ONE
//    step for the whole batch - applyTranscriptPlan's bulk shape) and emits
//    'change' + 'media' (removeMedia's event pair: the bin listens to 'media').
export const MEDIA_KIND_EXTS = Object.freeze({
  video: ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mpg', '.mpeg', '.wmv', '.flv', '.ts', '.m2ts', '.3gp', '.gif'],
  image: ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tiff', '.tif'],
  audio: ['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus']
});

// Extension of a path (lowercased, leading dot) without node:path - the store
// is renderer/CLI shared pure ESM. '' when the path carries no extension.
function relinkExtname(p) {
  const s = String(p);
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  const base = i >= 0 ? s.slice(i + 1) : s;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

// Windows case/separator-insensitive path key (importMedia normPath precedent).
function normRelinkPath(p) { return String(p).replace(/[\\/]+/g, '/').toLowerCase(); }

// Validate a relink target against a media entry; null when the entry accepts
// the path, else a short English reason (the GUI maps reasons to its own i18n
// strings - the store never imports i18n; applyTranscriptPlan's warnings
// precedent).
function relinkRejectReason(media, newPath) {
  if (typeof newPath !== 'string' || !newPath) return 'empty path';
  const exts = MEDIA_KIND_EXTS[typeof media.kind === 'string' ? media.kind : ''];
  if (exts) {
    const ext = relinkExtname(newPath);
    if (!ext || !exts.includes(ext)) return `extension does not match ${media.kind} media`;
  }
  if (normRelinkPath(newPath) === normRelinkPath(media.path)) return 'path unchanged';
  return null;
}

// Merge probe-derived metadata onto a media entry (finite numbers / booleans
// only; junk ignored). Returns true when anything applied - the stale-thumb
// null rides along with a real meta application.
function applyRelinkMeta(media, meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
  let applied = false;
  for (const k of ['duration', 'width', 'height', 'fps']) {
    if (meta[k] === undefined || meta[k] === null) continue;
    const v = Number(meta[k]);
    if (!Number.isFinite(v)) continue;
    // S35 (task-71 item 1): a relinked replacement file gets the same
    // import-time fps normalization as addMediaInfo (odd/VFR rates snap to
    // the nearest nominal rate - the relinked file is new source material).
    media[k] = k === 'fps' ? snapImportFps(v).fps : v;
    applied = true;
  }
  for (const k of ['hasVideo', 'hasAudio']) {
    if (typeof meta[k] === 'boolean') { media[k] = meta[k]; applied = true; }
  }
  if (applied) media.thumbUrl = null;
  return applied;
}

// Point one media entry at a replacement file. ONE history step + emit.
// Returns true on apply, false on unknown id / junk path / kind mismatch /
// no-op (all without history - the no-op policy above). The caller must have
// probed the path first (media:probe IPC): the store never stats the fs.
export function setMediaPath(mediaId, newPath, meta = null) {
  const media = getMedia(mediaId);
  if (!media) return false;
  if (relinkRejectReason(media, newPath)) return false;
  pushHistory(); // ONE undo step per relink (house bulk pattern)
  media.path = newPath;
  applyRelinkMeta(media, meta);
  emit('change'); emit('media');
  return true;
}

// Bulk variant: entries = [{ mediaId, path, meta? }] in application order.
// ONE history step for the whole batch (applyTranscriptPlan's bulk shape).
// Invalid entries are SKIPPED - the pre-pass validates everything first, so a
// batch never half-applies; each skip carries a warning. A repeated mediaId
// applies in order (the second entry validates against the first entry's
// result, so an identical repeat reads as a no-op skip).
// Returns { applied, skipped, warnings }; an empty batch (or one where every
// entry skips) pushes NO history and emits nothing (the applyTranscriptPlan
// "nothing to do" policy).
export function relinkMediaBatch(entries) {
  const result = { applied: 0, skipped: 0, warnings: [] };
  if (!Array.isArray(entries) || !entries.length) return result;
  const ok = [];
  for (const e of entries) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      result.skipped++;
      result.warnings.push('batch relink: entry is not an object.');
      continue;
    }
    const media = getMedia(e.mediaId);
    if (!media) {
      result.skipped++;
      result.warnings.push(`batch relink: unknown media id "${typeof e.mediaId === 'string' ? e.mediaId : String(e.mediaId)}".`);
      continue;
    }
    const reason = relinkRejectReason(media, e.path);
    if (reason) {
      result.skipped++;
      result.warnings.push(`batch relink: "${media.name}" skipped (${reason}).`);
      continue;
    }
    ok.push({ media, path: e.path, meta: e.meta });
  }
  if (!ok.length) return result; // no-op: no history step, no emit
  pushHistory(); // ONE history step for the whole batch
  for (const item of ok) {
    item.media.path = item.path;
    applyRelinkMeta(item.media, item.meta);
    result.applied++;
  }
  emit('change'); emit('media');
  return result;
}

// ---------- proxy media registry (Sprint 8A, session-only) ----------
// Low-res 480p proxies live in userData/proxies (main.js 'media:proxy'); the
// preview/thumbs decode them while the export always uses the originals.
//
// The registry is a session Map, deliberately NOT a media field: validate.js
// keeps unknown media keys through normalizeProject, so a media.proxyPath
// would be serialized into saved .ncproj files and leak machine-local paths
// into shared projects. Proxy paths are dropped on newProject/deserialize/
// removeMedia; the cache files themselves persist in userData and are reused
// across sessions via the source hash below.
//
// proxyCacheName() is the reference implementation of the cache-file naming;
// main.js carries a CJS mirror (it cannot import renderer ESM) that
// tests/proxy.test.mjs pins against this export on live vectors.
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;
function fnv1a64(str) {
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i));
    h = (h * FNV_PRIME) & FNV_MASK;
  }
  return h;
}
// Deterministic cache file name: FNV-1a 64 over "src|size|mtimeMs" (separators
// normalized so C:\a\b and C:/a/b share one entry; a missing stat falls back
// to -1 placeholders). Same untouched source -> same name; different sources
// (or a changed file) -> different names.
export function proxyCacheName(src, stat) {
  const p = String(src == null ? '' : src).replace(/\\/g, '/');
  const size = stat && Number.isFinite(Number(stat.size)) ? Number(stat.size) : -1;
  const mtime = stat && Number.isFinite(Number(stat.mtimeMs)) ? Number(stat.mtimeMs) : -1;
  return fnv1a64(`${p}|${size}|${mtime}`).toString(16).padStart(16, '0') + '.mp4';
}

const proxyPaths = new Map();    // mediaId -> proxy file path (session-only)
const proxyInflight = new Map(); // mediaId -> in-flight Promise<string|null>

export function getProxyPath(mediaId) {
  return (mediaId && proxyPaths.get(mediaId)) || null;
}
export function setProxyPath(mediaId, p) {
  if (!mediaId || typeof p !== 'string' || !p) return false;
  proxyPaths.set(mediaId, p);
  return true;
}
export function clearProxies() {
  proxyPaths.clear();
}

// Sprint 35 (task-71 item 7): "don't make me think about proxies". The
// registry above is lazy - a proxy is only generated when the preview first
// needs it, so a big project pays decode cost on every scrub until then.
// shouldAutoProxy is the pure threshold that turns the lazy registry into an
// eager one: a project with AT LEAST PROXY_AUTO_MIN_CLIPS clips, or ANY 4K+
// video media (width >= 3840 OR height >= 2160 - portrait 4K counts), should
// pre-generate proxies. The app.js auto-proxy pass owns the toggle (ui-prefs
// 'autoProxies', default on) and the status feedback; this helper stays pure
// so tests can pin the threshold without a DOM. Junk input is false.
export const PROXY_AUTO_MIN_CLIPS = 24;
export const PROXY_4K_MIN_DIM = 2160;

export function shouldAutoProxy(mediaList, clipCount) {
  const n = Number(clipCount);
  if (Number.isFinite(n) && n >= PROXY_AUTO_MIN_CLIPS) return true;
  if (!Array.isArray(mediaList)) return false;
  for (const m of mediaList) {
    if (!m || typeof m !== 'object') continue;
    if (!m.hasVideo || m.kind === 'image') continue; // ensureProxy's own rule
    const w = Number(m.width), h = Number(m.height);
    if ((Number.isFinite(w) && w >= 3840) || (Number.isFinite(h) && h >= PROXY_4K_MIN_DIM)) return true;
  }
  return false;
}

// Resolve the proxy path for a video media item, generating it on first use.
// Concurrent calls for one mediaId share a single in-flight IPC request.
// Resolves to the proxy path, or null when unavailable (audio/image media,
// no window.api, IPC failure) - callers degrade to the original file
// silently. An in-flight render that settles after clearProxies() may re-add
// its (stale) entry; harmless because the media id is gone from the project.
export function ensureProxy(media) {
  if (!media || typeof media.id !== 'string' || !media.id) return Promise.resolve(null);
  if (!media.hasVideo || media.kind === 'image') return Promise.resolve(null);
  if (typeof media.path !== 'string' || !media.path) return Promise.resolve(null);
  const known = proxyPaths.get(media.id);
  if (known) return Promise.resolve(known);
  const pending = proxyInflight.get(media.id);
  if (pending) return pending;
  if (typeof window === 'undefined' || !window.api || typeof window.api.proxy !== 'function') {
    return Promise.resolve(null);
  }
  const job = (async () => {
    try {
      const res = await window.api.proxy(media.path, media.id);
      const outPath = res && typeof res.outPath === 'string' && res.outPath ? res.outPath : null;
      if (outPath) proxyPaths.set(media.id, outPath);
      return outPath;
    } catch (e) {
      return null; // preview/thumbs keep using the original; no toast by design
    } finally {
      proxyInflight.delete(media.id);
    }
  })();
  proxyInflight.set(media.id, job);
  return job;
}

// Fresh chroma-key default for a clip (deep enough that merging a patch can
// never mutate the shared CHROMA_DEFAULTS object).
function chromaDefaults() {
  return { ...CHROMA_DEFAULTS, bg: { ...CHROMA_DEFAULTS.bg } };
}
// Detached copy of a clip's chroma for split/duplicate paths: the bg object is
// nested, so a shallow {...clip} would share it between the copies.
function chromaCopy(chroma) {
  return chroma && typeof chroma === 'object'
    ? { ...chroma, bg: { ...(chroma.bg || {}) } }
    : null;
}
// Detached copy of a clip's color (Sprint 10): the {custom} lut object is
// nested, so a shallow {...clip} would share it between the copies. Returns
// null for absent/invalid color so callers can keep "missing stays missing".
function colorCopy(color) {
  if (!color || typeof color !== 'object' || Array.isArray(color)) return null;
  const out = { ...color };
  if (out.lut && typeof out.lut === 'object' && !Array.isArray(out.lut)) out.lut = { ...out.lut };
  // S72-A advanced grading keys are nested (curves = object of [x,y] arrays,
  // colorBalance/channelMixer = objects of knobs) — deep-copy them so
  // split/duplicate never share mutable grading state between clips.
  if (out.curves && typeof out.curves === 'object' && !Array.isArray(out.curves)) {
    const c = {};
    for (const k of Object.keys(out.curves)) {
      const v = out.curves[k];
      c[k] = Array.isArray(v) ? v.map((pt) => (Array.isArray(pt) ? [...pt] : pt)) : v;
    }
    out.curves = c;
  }
  if (out.colorBalance && typeof out.colorBalance === 'object' && !Array.isArray(out.colorBalance)) out.colorBalance = { ...out.colorBalance };
  if (out.channelMixer && typeof out.channelMixer === 'object' && !Array.isArray(out.channelMixer)) out.channelMixer = { ...out.channelMixer };
  return out;
}

export function makeClip(media, start, inPoint = 0) {
  const maxDur = Math.max(0.1, media.duration - inPoint);
  return {
    id: uid(), mediaId: media.id,
    start: Math.max(0, start),
    inPoint,
    duration: maxDur,
    speed: 1, volume: 1, opacity: 1, muted: false,
    fit: 'contain',
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    fadeIn: 0, fadeOut: 0,
    chroma: chromaDefaults(),
    title: {
      on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
      animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded'
    },
    transition: null
  };
}

export function addClipToTrack(trackId, mediaId, start) {
  const track = getTrack(trackId);
  const media = getMedia(mediaId);
  if (!track || !media) return null;
  if (!compatible(track, media)) return null;
  pushHistory();
  const clip = makeClip(media, start);
  track.clips.push(clip);
  reconcileTrack(track);
  selectClip(clip.id);
  emit('change');
  return clip;
}

// ---------- transitions / overlap reconciliation ----------
// Overlapping clips on the same track form a transition stored on the earlier clip.
// The multi-pass helper lives in validate.js so loaded projects and live edits obey
// exactly the same invariants (no stale sorted snapshot, L-07).
export function reconcileTrack(track) {
  if (!track || !Array.isArray(track.clips)) return;
  reconcileClips(track.clips, MIN_TRANSITION);
}

export function setTransition(clipId, patch) {
  const clip = getClip(clipId);
  if (!clip) return false;
  const track = findClipTrack(clipId);
  if (!track || track.locked) return false;
  const clips = clipsSorted(track);
  const idx = clips.findIndex(c => c.id === clipId);
  const next = idx >= 0 ? clips[idx + 1] : null;
  if (!next) {
    // last clip on the track: an outgoing transition is meaningless
    if (clip.transition) { pushHistory(); clip.transition = null; emit('change'); }
    return false;
  }
  const type = patch && patch.type != null
    ? String(patch.type)
    : (clip.transition && clip.transition.type) || 'fade';
  if (!TRANSITION_LIST.includes(type)) return false;
  let requested = patch && patch.duration != null
    ? Number(patch.duration)
    : (clip.transition && Number(clip.transition.duration)) || MIN_TRANSITION;
  if (!Number.isFinite(requested) || requested <= 0) requested = MIN_TRANSITION;
  pushHistory();
  // re-space the following clip so the geometric overlap matches the request
  if (patch && patch.duration != null) {
    next.start = Math.max(0, Math.max(clip.start, clipEnd(clip) - requested));
  }
  const overlap = clipEnd(clip) - next.start;
  const maxDur = Math.min(overlap, clip.duration, next.duration);
  if (!(maxDur > 0)) {
    clip.transition = null;
    reconcileTrack(track);
    emit('change');
    return false;
  }
  clip.transition = { type, duration: Math.min(requested, maxDur) };
  reconcileTrack(track);
  emit('change');
  return !!clip.transition;
}

// ---------- mutations ----------
export function moveClip(clipId, newStart, newTrackId = null) {
  const clip = getClip(clipId);
  if (!clip) return false;
  const fromTrack = findClipTrack(clipId);
  if (!fromTrack) return false;
  const v = Number(newStart);
  if (!Number.isFinite(v)) return false;
  let toTrack = fromTrack;
  if (newTrackId && newTrackId !== fromTrack.id) {
    const t = getTrack(newTrackId);
    const media = getMedia(clip.mediaId);
    if (!t || !media || !compatible(t, media)) return false; // L-20: no silent no-op
    toTrack = t;
  }
  if (toTrack.locked || fromTrack.locked) return false;
  pushHistory();
  const media = getMedia(clip.mediaId);
  const start = clamp(v, 0, media ? media.duration : Infinity);
  if (toTrack !== fromTrack) {
    fromTrack.clips = fromTrack.clips.filter(c => c.id !== clipId);
    clip.start = start;
    toTrack.clips.push(clip);
  } else {
    clip.start = start;
  }
  reconcileTrack(fromTrack);
  if (toTrack !== fromTrack) reconcileTrack(toTrack);
  emit('change');
  return true;
}

export function compatible(track, media) {
  if (track.kind === 'video') return media.kind !== 'audio';
  return media.kind !== 'video' || !media.hasVideo;
}

export function setClipDuration(clipId, newDur) {
  const clip = getClip(clipId);
  if (!clip) return false;
  const media = getMedia(clip.mediaId);
  const maxDur = media ? (media.duration - clip.inPoint) / clip.speed : Infinity;
  if (!Number.isFinite(maxDur) || maxDur <= 0) return false;
  const v = Number(newDur);
  if (!Number.isFinite(v)) return false;
  pushHistory();
  clip.duration = clamp(v, Math.min(0.1, maxDur), maxDur);
  const track = findClipTrack(clipId);
  reconcileTrack(track);
  emit('change');
  return true;
}

export function setClipInPoint(clipId, newIn) {
  const clip = getClip(clipId);
  if (!clip) return false;
  const media = getMedia(clip.mediaId);
  const v = Number(newIn);
  if (!Number.isFinite(v)) return false;
  const maxIn = media ? Math.max(0, media.duration - 0.1) : Infinity;
  pushHistory();
  clip.inPoint = clamp(Math.max(0, v), 0, maxIn);
  const maxDur = media ? (media.duration - clip.inPoint) / clip.speed : Infinity;
  clip.duration = Number.isFinite(maxDur) && maxDur > 0
    ? Math.min(clip.duration, maxDur)
    : clip.duration;
  const track = findClipTrack(clipId);
  reconcileTrack(track);
  emit('change');
  return true;
}

export function setClipProp(clipId, key, value, commit = true) {
  const clip = getClip(clipId);
  if (!clip) return false;

  // ---- validation: never let non-finite / non-positive values into the model ----
  if (key === 'speed') {
    const v = Number(value);
    if (!Number.isFinite(v) || v <= 0) return false; // R10: 0/negative/NaN hangs the exporter
    value = v;
  } else if (key === 'start') {
    const v = Number(value);
    if (!Number.isFinite(v)) return false;
    value = v;
  } else if (key === 'duration' || key === 'inPoint') {
    const v = Number(value);
    if (!Number.isFinite(v)) return false;
    value = v;
  } else if (key.startsWith('transform.')) {
    const v = Number(value);
    if (!Number.isFinite(v)) return false;
    value = v;
  } else if (key === 'keyframes') {
    // Sprint 9: whole-list replacement for clip.keyframes (clip-relative
    // motion animation). Normalise before it reaches the model: repair/drop
    // invalid entries, clamp times, cap the list, stable-sort by t. A
    // non-array patch is rejected outright; an explicit [] clears the list.
    if (!Array.isArray(value)) return false;
    value = normalizeKeyframes(value);
  } else if (key === 'volume' || key === 'opacity' || key === 'fadeIn' || key === 'fadeOut') {
    const v = Number(value);
    if (!Number.isFinite(v)) return false;
    value = v;
  } else if (key === 'title') {
    // cleared inspector fields parse to NaN; sanitise the patch so non-finite
    // numbers never reach the model (preview draws nothing at NaN coords while
    // the export silently falls back). Non-finite x/y are ignored, size clamped.
    if (value && typeof value === 'object') {
      const clean = {};
      for (const [k, v] of Object.entries(value)) {
        if (k === 'size') {
          const n = Number(v);
          if (Number.isFinite(n)) clean.size = clamp(n, 1, 1000);
        } else if (k === 'x' || k === 'y') {
          const n = Number(v);
          if (Number.isFinite(n)) clean[k] = n;
        } else {
          clean[k] = v;
        }
      }
      value = clean;
    }
  } else if (key === 'chroma') {
    // Partial patches merge (see the mutation branch below): sanitise like the
    // title patch so a cleared slider (NaN) never reaches the model, clamp the
    // 0..1 knobs, and keep bg.type inside the known set.
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const clean = {};
      for (const [k, v] of Object.entries(value)) {
        if (k === 'similarity' || k === 'blend') {
          const n = Number(v);
          if (Number.isFinite(n)) clean[k] = clamp(n, 0, 1);
        } else if (k === 'on') {
          clean[k] = !!v;
        } else if (k === 'bg') {
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            const bgClean = {};
            for (const [bk, bv] of Object.entries(v)) {
              if (bk === 'type') bgClean.type = CHROMA_BG_TYPES.includes(bv) ? bv : 'none';
              else if (bk === 'mediaId') bgClean.mediaId = typeof bv === 'string' && bv.trim() ? bv.trim() : null;
              else bgClean[bk] = bv;
            }
            clean.bg = bgClean;
          }
        } else {
          clean[k] = v;
        }
      }
      value = clean;
    }
  } else if (key === 'color') {
    // Sprint 10 (Color Studio): partial patches merge (see the mutation
    // branch below): sanitise like the chroma patch so a cleared slider (NaN)
    // never reaches the model, clamp the -1..1 knobs, and keep lut a known
    // pack id or a {custom} object (normalizeLut drops anything else to
    // 'none' silently - the load path in validate.js is where warnings live).
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const clean = {};
      for (const [k, v] of Object.entries(value)) {
        if (k === 'exposure' || k === 'contrast' || k === 'saturation' || k === 'temperature') {
          const n = Number(v);
          if (Number.isFinite(n)) clean[k] = clamp(n, -1, 1);
        } else if (k === 'on') {
          clean[k] = !!v;
        } else if (k === 'lut') {
          clean[k] = normalizeLut(v);
        } else {
          clean[k] = v;
        }
      }
      value = clean;
    }
  }

  if (key === 'duration') return setClipDuration(clipId, value);
  if (key === 'inPoint') return setClipInPoint(clipId, value);

  if (commit) pushHistory();
  if (key.startsWith('transform.')) {
    if (!clip.transform) clip.transform = { x: 0, y: 0, scale: 1, rotation: 0 };
    clip.transform[key.slice(10)] = value;
  } else if (key === 'title') {
    if (!clip.title) clip.title = { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' };
    Object.assign(clip.title, value);
  } else if (key === 'chroma') {
    // Merge semantics like the title patch, one level deeper: top-level keys
    // assign, bg merges into the existing bg object. A patch of
    // { chroma: { on: true } } therefore keeps colour/similarity/blend/bg.
    if (!clip.chroma || typeof clip.chroma !== 'object' || Array.isArray(clip.chroma)) {
      clip.chroma = chromaDefaults();
    }
    if (!clip.chroma.bg || typeof clip.chroma.bg !== 'object' || Array.isArray(clip.chroma.bg)) {
      clip.chroma.bg = { ...CHROMA_DEFAULTS.bg };
    }
    const patch = (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'bg' && v && typeof v === 'object' && !Array.isArray(v)) {
        clip.chroma.bg = Object.assign({}, clip.chroma.bg, v);
      } else {
        clip.chroma[k] = v;
      }
    }
  } else if (key === 'color') {
    // Merge semantics like chroma (Sprint 10): top-level keys assign onto the
    // existing color object, created from COLOR_DEFAULTS when absent/invalid.
    // A patch of { color: { exposure: 0.2 } } therefore keeps on/lut/etc.
    // untouched. COLOR_DEFAULTS.lut is the string 'none', so the spread can
    // never alias a shared mutable object (unlike chroma's nested bg).
    if (!clip.color || typeof clip.color !== 'object' || Array.isArray(clip.color)) {
      clip.color = { ...COLOR_DEFAULTS };
    }
    const patch = (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
    for (const [k, v] of Object.entries(patch)) clip.color[k] = v;
  } else if (key === 'start') {
    // R11/M-02: the Properties "Start" field must clamp and reconcile like a drag
    const media = getMedia(clip.mediaId);
    const maxStart = media ? media.duration : Infinity;
    clip.start = clamp(value, 0, maxStart);
    reconcileTrack(findClipTrack(clipId));
  } else {
    clip[key] = value;
  }
  if (key === 'speed') {
    // keep the source range valid
    const media = getMedia(clip.mediaId);
    if (media) {
      const maxDur = (media.duration - clip.inPoint) / clip.speed;
      if (!Number.isFinite(maxDur) || maxDur <= 0) {
        clip.speed = 1;
      } else {
        clip.duration = Math.min(clip.duration, maxDur);
      }
    }
    reconcileTrack(findClipTrack(clipId));
  }
  if (commit) emit('change');
  return true;
}

export function splitClipAt(clip, t) {
  // t is timeline time; must be strictly inside clip
  const media = getMedia(clip.mediaId);
  if (!media) return null;
  const track = findClipTrack(clip.id);
  if (!track || track.locked) return null;
  const local = (t - clip.start) * clip.speed; // source offset into used range
  if (local <= 0.05 || local >= clip.duration * clip.speed - 0.05) return null;
  pushHistory();
  const a = { ...clip, transform: { ...clip.transform }, title: { ...clip.title } };
  const b = {
    ...clip, id: uid(),
    start: t,
    inPoint: clip.inPoint + local,
    duration: clip.duration - (t - clip.start),
    transform: { ...clip.transform }, title: { ...clip.title },
    // the outgoing transition belongs to the RIGHT half (it owns the clip's
    // end); the new a->b boundary is a hard cut. Deep-copied so the halves
    // never share the transition object.
    transition: clip.transition ? { ...clip.transition } : null
  };
  // chroma carries over to both halves (detached so the bg is not shared)
  const chromaA = chromaCopy(clip.chroma);
  const chromaB = chromaCopy(clip.chroma);
  if (chromaA) a.chroma = chromaA;
  if (chromaB) b.chroma = chromaB;
  // color (Sprint 10) carries over to both halves, detached like chroma so
  // the {custom} lut object is never shared. Absent stays absent.
  const colorA = colorCopy(clip.color);
  const colorB = colorCopy(clip.color);
  if (colorA) a.color = colorA;
  if (colorB) b.color = colorB;
  // keyframes (Sprint 9; time remap fixed by task-24): times are CLIP-RELATIVE,
  // so copying the list verbatim into both halves left the right half's keys
  // anchored to the ORIGINAL start - they no longer sat at their original
  // timeline positions. Remap at the boundary instead (splitLocal = the cut's
  // offset inside the clip; note this is timeline-relative, NOT the speed-
  // adjusted source offset `local` above - key t lives on the clip's playback
  // timeline, the same base the exporter's setpts-reset filter chain sees):
  //   - keys with t <  splitLocal stay on the left half, times unchanged;
  //   - keys with t >= splitLocal move to the right half shifted by
  //     -splitLocal. BOUNDARY CHOICE (documented): a key exactly at the split
  //     point goes to the RIGHT half at t=0 - the right half owns the split
  //     instant, so its first key reproduces the value the animation had at
  //     the cut. (Leaving it on the left would make the right half clamp to
  //     its NEXT key's value from t=0 on, jumping away from the cut value.)
  //   - EMPTY-LIST CHOICE (documented): a half whose keys all moved keeps an
  //     explicit [] instead of deleting the field - validate.js keeps explicit
  //     empty lists ("An explicit empty list is kept as []") and
  //     setClipProp('keyframes', []) clears to [], so [] is the established
  //     static shape, and hasKeyframes([]) is false either way. A clip that
  //     never had the field never grows one (byte-identical static path).
  //   - every entry is copied ({...k}), so the halves never share array or
  //     entry identity. Partitioning a t-sorted list keeps both halves sorted.
  // NOTE: an interpolation segment straddling the boundary keeps its two
  // endpoint keys on either side, but each half clamps beyond its own last/
  // first key - the segment's interior is not reproduced across the cut. That
  // is inherent to the per-clip keyframe contract (the same limitation
  // applyAutoCutPlan documents for generated fragments).
  if (Array.isArray(clip.keyframes)) {
    const splitLocal = t - clip.start;
    const left = [];
    const right = [];
    for (const k of clip.keyframes) {
      const kt = Number(k && k.t);
      if (k && Number.isFinite(kt) && kt >= splitLocal) {
        right.push({ ...k, t: kt - splitLocal });
      } else {
        left.push({ ...k });
      }
    }
    a.keyframes = left;
    b.keyframes = right;
  }
  a.duration = t - clip.start;
  a.transition = null;
  const idx = track.clips.indexOf(clip);
  track.clips.splice(idx, 1, a, b);
  reconcileTrack(track);
  selectClip(b.id);
  emit('change');
  return b;
}

export function splitAtPlayhead() {
  const split = [];
  for (const sel of [...state.selection]) {
    const clip = getClip(sel);
    if (!clip) continue;
    const t = state.playhead;
    if (t > clip.start + 0.05 && t < clipEnd(clip) - 0.05) {
      const b = splitClipAt(clip, t);
      if (b) split.push(b);
    }
  }
  return split;
}

export function deleteSelection() {
  if (!state.selection.size && !state.selectedTransition) return false;
  const removable = [];
  for (const id of state.selection) {
    const t = findClipTrack(id);
    if (t && !t.locked) removable.push(id);
  }
  let transitionClip = null;
  if (state.selectedTransition) {
    const c = getClip(state.selectedTransition);
    const t = c ? findClipTrack(c.id) : null;
    if (c && c.transition && t && !t.locked) transitionClip = c;
  }
  if (!removable.length && !transitionClip) {
    // M-09: nothing was deleted (locked track) -> report failure, do not claim success
    state.selection.clear();
    state.selectedTransition = null;
    emit('selection');
    return false;
  }
  pushHistory();
  const touchedTracks = new Set();
  for (const id of removable) {
    const t = findClipTrack(id);
    if (!t || t.locked) continue;
    t.clips = t.clips.filter(c => c.id !== id);
    touchedTracks.add(t);
  }
  if (transitionClip) {
    transitionClip.transition = null;
    const t = findClipTrack(transitionClip.id);
    if (t) { reconcileTrack(t); touchedTracks.add(t); }
  }
  state.selection.clear();
  state.selectedTransition = null;
  touchedTracks.forEach(reconcileTrack);
  emit('change'); emit('selection');
  return true;
}

export function duplicateClip(clipId) {
  const clip = getClip(clipId);
  if (!clip) return null;
  const track = findClipTrack(clipId);
  if (!track || track.locked) return null;
  pushHistory();
  const copy = {
    ...clip, id: uid(),
    start: clipEnd(clip),
    transform: { ...clip.transform },
    title: { ...clip.title },
    transition: null
  };
  const copyChroma = chromaCopy(clip.chroma);
  if (copyChroma) copy.chroma = copyChroma;
  // color (Sprint 10): detached like chroma/transform/title.
  const copyColor = colorCopy(clip.color);
  if (copyColor) copy.color = copyColor;
  // keyframes (Sprint 9; audited by task-24 - verified correct, no change
  // needed): the copy keeps the FULL unshifted list, which is right because
  // times are clip-relative and the duplicate animates from its own start.
  // Keyframe entries are flat {t, prop, value, ease} objects, so the {...k}
  // spread deep-copies them: the two clips never share array or entry
  // identity and neither path's mutations can reach the other.
  if (Array.isArray(clip.keyframes)) copy.keyframes = clip.keyframes.map(k => ({ ...k }));
  track.clips.push(copy);
  reconcileTrack(track);
  selectClip(copy.id);
  emit('change');
  return copy;
}

export function clearTrack(trackId) {
  const track = getTrack(trackId);
  if (!track || !track.clips.length || track.locked) return false;
  pushHistory();
  track.clips = [];
  emit('change');
  return true;
}

// ---------- subtitles ----------
export function addSubtitleCue(cue) {
  pushHistory();
  state.project.subtitles.push({ id: uid(), start: cue.start || 0, end: cue.end || (cue.start || 0) + 3, text: cue.text || '' });
  emit('change');
}
export function importSubtitleCues(cues) {
  pushHistory();
  for (const c of cues) state.project.subtitles.push({ id: uid(), start: c.start, end: c.end, text: c.text });
  state.project.subtitles.sort((a, b) => a.start - b.start);
  emit('change');
}
export function updateSubtitleCue(id, patch) {
  const cue = state.project.subtitles.find(c => c.id === id);
  if (!cue) return;
  pushHistory();
  Object.assign(cue, patch);
  emit('change');
}
export function removeSubtitleCue(id) {
  pushHistory();
  state.project.subtitles = state.project.subtitles.filter(c => c.id !== id);
  emit('change');
}
export function setSubtitleStyle(patch) {
  pushHistory();
  Object.assign(state.project.subtitleStyle, patch);
  emit('change');
}

// Sprint 30B (task-66): subtitle export profile (project.subtitleProfile) - the
// per-platform line-limit spec that drives BOTH the ⬇ Export SRT path
// (cuesToSrtProfiled re-wraps every cue line at the profile's per-script
// limit) and burned-in captions (exporter.js wraps per project.subtitleProfile).
// ONE history step + 'change' emit on success.
//
// Documented choice (task-66): an unknown profile id is REJECTED here - the
// house write-API pattern for bad input is a no-op without a history step (the
// setTransition "unknown id: no-op, no history step" precedent), and the store
// has no warning channel, so a silent genericSrt fallback would hide a bug.
// The GUI picker only offers SUBTITLE_PROFILE_IDS, so rejection is unreachable
// from the UI. The genericSrt fallback lives on the READ/repair side instead:
// validate.js rewrites a loaded unknown id to genericSrt WITH a warning (the
// engine profileById contract), and profileById defaults a blank/absent id to
// genericSrt silently - the two layers compose so an unknown id never persists.
// Returns false (no history, no emit) for an unknown/blank id, for non-strings,
// and when the profile already equals the argument (the no-op policy above).
export function setSubtitleProfile(profileId) {
  const id = typeof profileId === 'string' ? profileId.trim() : '';
  if (!SUBTITLE_PROFILE_IDS.includes(id)) return false; // unknown id: reject, no history step
  if (state.project.subtitleProfile === id) return false; // same id: no-op, no history step
  pushHistory();
  state.project.subtitleProfile = id;
  emit('change');
  return true;
}

// Replace the whole cue list in one history step (used by "split long cues").
export function replaceSubtitleCues(cues) {
  const list = (Array.isArray(cues) ? cues : [])
    .filter(c => c && Number.isFinite(Number(c.start)) && Number.isFinite(Number(c.end)))
    .map(c => ({
      id: c.id || uid(),
      start: Math.max(0, Number(c.start)),
      end: Math.max(Number(c.start) + 0.05, Number(c.end)),
      text: String(c.text == null ? '' : c.text)
    }))
    .sort((a, b) => a.start - b.start);
  pushHistory();
  state.project.subtitles = list;
  emit('change');
  return list.length;
}

export function removeMedia(mediaId) {
  const media = getMedia(mediaId);
  if (!media) return false;
  // L-08: never strip footage from a locked track
  if (state.project.tracks.some(t => t.locked && t.clips.some(c => c.mediaId === mediaId))) return false;
  pushHistory();
  for (const t of state.project.tracks) {
    if (t.locked) continue;
    t.clips = t.clips.filter(c => c.mediaId !== mediaId);
    reconcileTrack(t);
  }
  state.project.media = state.project.media.filter(m => m.id !== mediaId);
  proxyPaths.delete(mediaId); // session-only registry follows the library
  state.selection.clear();
  state.selectedTransition = null;
  emit('change'); emit('media');
  return true;
}

export function mergeSelected() {
  // merge two adjacent clips of the same media, same speed and a contiguous source range
  // KEYFRAMES AUDIT (task-24): no aliasing / un-offset issue here - the merged
  // clip keeps `first`'s list untouched and `first.start` does not move, so
  // clip-relative times stay valid; `second` is deleted, never copied. NOTE:
  // the pre-existing behaviour of DROPPING `second`'s keyframes on merge is
  // data loss rather than an offset bug, and stitching them onto `first`
  // (shifted by first.duration, with its own boundary/ease decisions) is out
  // of this task's scope - flagged for a future sprint.
  if (state.selection.size !== 2) return false;
  const ids = [...state.selection];
  const a = getClip(ids[0]), b = getClip(ids[1]);
  if (!a || !b || a.id === b.id) return false;
  const ta = findClipTrack(a.id), tb = findClipTrack(b.id);
  if (!ta || ta !== tb || ta.locked) return false;
  const first = a.start <= b.start ? a : b;
  const second = first === a ? b : a;
  if (first.mediaId !== second.mediaId) return false;
  // R9: different speeds or non-contiguous source ranges would silently replace footage
  if (Math.abs(Number(first.speed) - Number(second.speed)) > 1e-9) return false;
  if (Math.abs(clipEnd(first) - second.start) > 0.05) return false;
  const expectedIn = first.inPoint + first.duration * first.speed;
  if (Math.abs(second.inPoint - expectedIn) > 0.05) return false;
  pushHistory();
  first.duration = clipEnd(second) - first.start;
  first.transition = null;
  ta.clips = ta.clips.filter(c => c.id !== second.id);
  state.selection.clear();
  selectClip(first.id);
  reconcileTrack(ta);
  emit('change');
  return true;
}

// ---------- tracks ----------
export function addTrack(kind) {
  pushHistory();
  const n = state.project.tracks.filter(t => t.kind === kind).length + 1;
  const track = {
    id: uid(), kind, name: `${kind === 'video' ? 'Video' : 'Audio'} ${n}`,
    height: kind === 'video' ? 64 : 48, muted: false, locked: false, visible: true,
    clips: []
  };
  if (kind === 'audio') track.role = 'music';
  if (kind === 'video') state.project.tracks.splice(1, 0, track);
  else state.project.tracks.push(track);
  emit('change');
  return track;
}

export function removeTrack(trackId) {
  const track = getTrack(trackId);
  if (!track) return false;
  // empty tracks are deletable (M-08); a locked track with clips is protected
  if (track.locked && track.clips.length) return false;
  pushHistory();
  state.project.tracks = state.project.tracks.filter(t => t.id !== trackId);
  // Sprint 40A: track-scoped audio chain state must not outlive its track.
  // No seeding: a legacy project without the key stays byte-identical, and
  // the entry removal rides this ONE history step.
  const chains = state.project.audioChains;
  if (chains && typeof chains === 'object' && !Array.isArray(chains) && Object.hasOwn(chains, trackId)) {
    delete chains[trackId];
  }
  sanitizeSelection();
  emit('change');
  return true;
}

export function setTrackProp(trackId, key, value) {
  const track = getTrack(trackId);
  if (!track) return;
  pushHistory();
  track[key] = value;
  emit('change');
}

// ---------- selection ----------
export function selectClip(id, additive = false) {
  if (!additive) { state.selection.clear(); state.selectedTransition = null; }
  if (additive && state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  emit('selection');
}
export function clearSelection() {
  state.selection.clear(); state.selectedTransition = null;
  emit('selection');
}
export function selectTransition(clipId) {
  state.selection.clear();
  state.selectedTransition = clipId;
  emit('selection');
}
export function selectedClip() {
  if (state.selection.size === 1) return getClip([...state.selection][0]);
  return null;
}

// ---------- playhead ----------
export function setPlayhead(t, emitEvent = true) {
  state.playhead = Math.max(0, t);
  if (emitEvent) emit('playhead');
}

// ---------- serialize ----------
export function serialize() {
  // version 2 matches timeline.js serializeProject(): both serializers must
  // stamp the same project format version
  return JSON.stringify({ format: 'novacut-project', version: 2, project: state.project }, null, 2);
}

export function deserialize(json) {
  // M-06: validate + normalize before the model ever sees the project
  const project = normalizeProject(json);
  state.project = project;
  state.lastWarnings = Array.isArray(project.warnings) ? project.warnings.slice() : [];
  state.selection.clear();
  state.selectedTransition = null;
  state.playhead = 0;
  state.beats = null;
  state.beatSource = null;
  clearProxies(); // session-only proxy registry never crosses projects
  history.length = 0; future.length = 0;
  historyBytes = 0; futureBytes = 0;
  state.dirty = false;
  emit('change'); emit('selection'); emit('playhead'); emit('media'); emit('preset');
  if (state.lastWarnings.length) emit('warnings', state.lastWarnings);
  return state.lastWarnings;
}

// ---------- project format / creator presets ----------
// When the frame changes, text anchors and caption metrics are re-scaled so a
// title that sat centred (or a caption 60px from the bottom) stays where the
// creator put it instead of jumping off-screen.
function rescaleProjectElements(oldW, oldH, newW, newH) {
  const ow = Number(oldW), oh = Number(oldH), nw = Number(newW), nh = Number(newH);
  if (!(ow > 0 && oh > 0 && nw > 0 && nh > 0)) return;
  const sx = nw / ow, sy = nh / oh, s = Math.min(sx, sy);
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) return;
  for (const track of state.project.tracks || []) {
    for (const clip of track.clips || []) {
      const title = clip.title;
      if (title && title.on) {
        title.x = Math.round((Number(title.x) || 0) * sx);
        title.y = Math.round((Number(title.y) || 0) * sy);
        title.size = Math.max(8, Math.round((Number(title.size) || 64) * s));
      }
      if (clip.transform && (clip.transform.x || clip.transform.y)) {
        clip.transform.x = Math.round((Number(clip.transform.x) || 0) * sx);
        clip.transform.y = Math.round((Number(clip.transform.y) || 0) * sy);
      }
      // Keyframed pan values are project pixels too; a format switch must
      // preserve the motion path's relative geometry, not just the static pan.
      if (Array.isArray(clip.keyframes)) {
        for (const k of clip.keyframes) {
          if (!k || typeof k !== 'object') continue;
          const v = Number(k.value);
          if (!Number.isFinite(v)) continue;
          if (k.prop === 'x') k.value = Math.round(v * sx);
          else if (k.prop === 'y') k.value = Math.round(v * sy);
        }
      }
      // Text-effects pixel values (shadow offsets ±64, stroke 0..64, rounded
      // background radius 0..256) keep their proportion to the text size.
      const fx = title && title.effects;
      if (fx && typeof fx === 'object' && !Array.isArray(fx)) {
        for (const slot of ['shadow', 'stroke', 'background']) {
          const v = fx[slot];
          if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
          if (slot === 'shadow') {
            if (Number.isFinite(Number(v.x))) v.x = Math.max(-64, Math.min(64, Math.round(Number(v.x) * s)));
            if (Number.isFinite(Number(v.y))) v.y = Math.max(-64, Math.min(64, Math.round(Number(v.y) * s)));
          } else if (slot === 'stroke') {
            if (Number.isFinite(Number(v.width))) v.width = Math.max(0, Math.min(64, Math.round(Number(v.width) * s)));
          } else if (Number.isFinite(Number(v.radius))) {
            v.radius = Math.max(0, Math.min(256, Math.round(Number(v.radius) * s)));
          }
        }
      }
    }
  }
  const st = state.project.subtitleStyle;
  if (st) {
    st.size = Math.max(8, Math.round((Number(st.size) || 48) * s));
    st.bottom = Math.max(0, Math.round((Number(st.bottom) || 0) * sy));
  }
  const br = state.project.brand;
  if (br) br.margin = Math.max(0, Math.round((Number(br.margin) || 0) * s));
}

export function setProjectPreset(preset) {
  const p = typeof preset === 'string' ? getPreset(preset) : preset;
  if (!p || !(p.width > 0) || !(p.height > 0)) return false;
  pushHistory();
  rescaleProjectElements(state.project.width, state.project.height, p.width, p.height);
  state.project.width = Math.round(p.width);
  state.project.height = Math.round(p.height);
  if (p.fps > 0) state.project.fps = Number(p.fps);
  state.project.preset = p.id;
  emit('change'); emit('preset');
  return true;
}

export function setProjectFormat(width, height, fps) {
  const w = Number(width), h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 2 || h < 2) return false;
  const nextW = Math.round(clamp(w, 2, 16384));
  const nextH = Math.round(clamp(h, 2, 16384));
  pushHistory();
  rescaleProjectElements(state.project.width, state.project.height, nextW, nextH);
  state.project.width = nextW;
  state.project.height = nextH;
  if (Number.isFinite(Number(fps)) && Number(fps) > 0) state.project.fps = clamp(Number(fps), 1, 240);
  state.project.preset = presetIdFor(state.project.width, state.project.height);
  emit('change'); emit('preset');
  return true;
}

export function setProjectName(name) {
  const n = String(name == null ? '' : name).trim().slice(0, 120);
  if (!n || n === state.project.name) return false;
  pushHistory();
  state.project.name = n;
  emit('change');
  return true;
}

// ---------- markers ----------
export function addMarker(time, label = '') {
  const t = Math.max(0, Number(time) || 0);
  pushHistory();
  const marker = { id: uid(), time: Math.round(t * 1000) / 1000, label: String(label || '').slice(0, 120) };
  state.project.markers.push(marker);
  state.project.markers.sort((a, b) => a.time - b.time);
  emit('change');
  return marker;
}

export function updateMarker(id, patch) {
  const marker = (state.project.markers || []).find(m => m.id === id);
  if (!marker) return false;
  pushHistory();
  if (patch && Number.isFinite(Number(patch.time))) marker.time = Math.max(0, Math.round(Number(patch.time) * 1000) / 1000);
  if (patch && typeof patch.label === 'string') marker.label = patch.label.slice(0, 120);
  state.project.markers.sort((a, b) => a.time - b.time);
  emit('change');
  return true;
}

export function removeMarker(id) {
  const before = state.project.markers.length;
  if (!before) return false;
  pushHistory();
  state.project.markers = state.project.markers.filter(m => m.id !== id);
  emit('change');
  return state.project.markers.length !== before;
}

export function clearMarkers() {
  if (!state.project.markers.length) return false;
  pushHistory();
  state.project.markers = [];
  emit('change');
  return true;
}

// ---------- review comments (Sprint 17B Review & Feedback Lite) ----------
// project.comments = [{ id, time, author, label, text, annotations? }] - the
// richer home for 💬 review feedback that the S17-A marker ride-along could
// not be: marker labels truncate at 120 chars (reviewMarkerLabel), the comment
// store holds the full 500-char text, persists annotations (geometry builders
// from feedback.js) and dedupes review-file imports. Lifecycle rules:
//   - fields + caps come from normalizeFeedbackPin (feedback.js): emoji-safe
//     code-point caps, control chars stripped, times r3-rounded and clamped;
//   - annotations ride the comment as a flat ops list (two annotations matched
//     to one comment merge - ops are independent geometry, nothing is lost);
//   - the legacy-absent array is seeded on first write, so projects that never
//     touch review comments serialize byte-identically (validate.js keeps
//     absent absent - the multicamGroups precedent);
//   - every successful mutation is ONE history step and emits 'change';
//   - stored comments use the canonical key order {id, time, author, label,
//     text, annotations?, status?} - the same order validate.js writes on
//     load. S110-F: the additive status key (N62/N65) rides the engine's
//     normalizeStatus rule and sits LAST, ABSENT for the default 'open'.
// RELATIONSHIP TO 💬 MARKERS: the CLI feedback-import still writes 💬 markers
// (labels via reviewMarkerLabel, click-to-seek) until the deferred CLI
// comment-attachment upgrade - markers stay jump-compat, the comment store is
// the full-fidelity surface. The GUI never writes markers for comments.
function getComments() {
  if (!Array.isArray(state.project.comments)) state.project.comments = [];
  return state.project.comments;
}

// Same deterministic comparator as normalizeFeedbackPins / validate.js load.
function sortComments(list) {
  list.sort((a, b) =>
    (a.time - b.time) ||
    (a.author < b.author ? -1 : a.author > b.author ? 1 : 0) ||
    (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}

export function addComment(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  // S110-F: an optional status rides the SAME normalizeFeedbackPin rule the
  // engine owns (feedback.js normalizeStatus): a valid non-default status
  // keeps, junk or the 'open' default rides NO key. addComment surfaces no
  // warnings (its existing pattern), so junk silently lands as the default.
  const pinInput = { time: src.time, author: src.author, label: src.label, text: src.text };
  if (src.status !== undefined) pinInput.status = src.status;
  const { pin } = normalizeFeedbackPin(pinInput);
  let annotations = null;
  if (Array.isArray(src.annotations) && src.annotations.length) {
    const { ops } = normalizeCommentOps(src.annotations);
    if (ops.length) annotations = ops;
  }
  const comments = getComments(); // seeds the legacy-absent array only when we write
  if (comments.length >= FEEDBACK_LIMITS.pins) return null; // cap, like multicam groups
  pushHistory();
  const comment = { id: uid(), time: pin.time, author: pin.author, label: pin.label, text: pin.text };
  if (annotations) comment.annotations = annotations;
  if (pin.status !== undefined) comment.status = pin.status; // S110-F: status LAST, default 'open' rides no key
  comments.push(comment);
  sortComments(comments);
  emit('change');
  return comment;
}

export function removeComment(id) {
  // no seeding on the read path: a legacy project stays byte-stable when the
  // id simply is not there
  const comments = Array.isArray(state.project.comments) ? state.project.comments : [];
  const idx = comments.findIndex(c => c && c.id === id);
  if (idx < 0) return false;
  pushHistory();
  comments.splice(idx, 1);
  emit('change');
  return true;
}

// S112-B (task-172): the per-pin status WRITE path (N62: resolution states
// close the loop). The GUI half of the engine's pure setPinStatus - the
// store owns the persistence shape, the engine owns the vocabulary:
//   - the id is matched trimmed (the house convention, like removeComment);
//   - the status rides the engine's ONE normalizeStatus rule (the same
//     vocabulary COMMENT_STATUSES - trimmed, case-sensitive; a padded valid
//     status keeps, exactly like addComment's);
//   - the stored shape keeps the S110-F discipline: status sits LAST and the
//     'open' default rides NO key (setting 'open' DELETES the key, the
//     engine's setPinStatus shape - a resolved/approved comment returns to
//     the byte-identical v1 shape);
//   - ONE history step + ONE 'change' emit per successful write;
//   - junk id / junk status / an UNCHANGED write are silent no-ops returning
//     false (the removeComment pattern - the store never warns on the write
//     path; the GUI owns the vocabulary: its buttons only offer the engine's
//     three statuses, so a junk status here is a programming error). An
//     unchanged write (setting the status a comment already carries) is a
//     no-op too - no junk undo step for a write that changes nothing;
//   - the read path never seeds: a legacy project with no comments array
//     stays byte-stable when the id simply is not there.
export function setCommentStatus(id, status) {
  const comments = Array.isArray(state.project.comments) ? state.project.comments : [];
  const want = typeof id === 'string' ? id.trim() : '';
  const idx = comments.findIndex(c => c && c.id === want);
  if (idx < 0) return false; // unknown id: no-op (the removeComment pattern)
  const s = typeof status === 'string' ? status.trim() : '';
  if (!COMMENT_STATUSES.includes(s)) return false; // junk status: no-op
  const c = comments[idx];
  const current = (c.status === 'resolved' || c.status === 'approved') ? c.status : 'open';
  if (current === s) return false; // unchanged write: no history step
  pushHistory();
  if (s === 'open') {
    delete c.status; // the default rides no key (the S110-F lean shape)
  } else {
    c.status = s; // a present key keeps its LAST position; a fresh one appends
  }
  emit('change');
  return true;
}

// Comments near `time` (|c.time - time| <= tolerance), nearest first. Default
// tolerance 0.5s; junk tolerance falls back to the default. Read-only query -
// never seeds, never emits, never pushes history. The 💬 dialog highlights the
// pin nearest the playhead with it.
export function getCommentsAt(time, toleranceSec = 0.5) {
  const t = Number(time);
  if (!Number.isFinite(t)) return [];
  let tol = Number(toleranceSec);
  if (!Number.isFinite(tol) || tol < 0) tol = 0.5;
  const list = Array.isArray(state.project.comments) ? state.project.comments : [];
  return list
    .filter(c => c && Number.isFinite(Number(c.time)) && Math.abs(Number(c.time) - t) <= tol)
    .sort((a, b) => Math.abs(Number(a.time) - t) - Math.abs(Number(b.time) - t));
}

// importReviewComments(doc, opts) -> { imported, skipped, warnings }
// Appends a parseReviewDocument()-shaped doc to the comment store in ONE
// history step. doc = { comments: [{time, author, label, text, id?, status?}],
// annotations: [{id?, pinId?, time, ops}] } (already hardened by the parser;
// re-normalized here defensively). S110-F: a non-default status on an imported
// comment RIDES through to the stored entry (the silent-strip regression
// guard: an imported 'approved' comment lands WITH status, key LAST, the
// default 'open' rides no key). opts:
//   - projectDuration: clamp incoming times into [0, duration] (the
//     mapReviewCommentsToPins convention); invalid/absent = no upper bound;
//   - annotationToleranceSec: nearest-comment matching window (default 2s).
// DEDUPE (closes the S17-A re-import gap): an incoming comment whose
// r3-time + author + text key (commentDedupeKey) already exists in the store
// OR earlier in the same batch is skipped with a warning - re-importing the
// same review file is a no-op, not a duplicate pile. Doc comment ids survive
// when they do not collide (pinId annotation matching relies on them), else a
// fresh uid is generated. Annotations are attached via
// attachAnnotationsToComments and validated per comment. Nothing is written
// (no history, no seeding) when every incoming comment was skipped.
export function importReviewComments(doc, opts = {}) {
  const warnings = [];
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.comments)) {
    return { imported: 0, skipped: 0, warnings: ['review doc has no comments array; nothing imported'] };
  }
  const rawDur = opts && opts.projectDuration !== undefined ? Number(opts.projectDuration) : NaN;
  const duration = Number.isFinite(rawDur) && rawDur >= 0 ? rawDur : null;

  const existing = Array.isArray(state.project.comments) ? state.project.comments : [];
  const seen = new Set(existing.map(commentDedupeKey));
  const accepted = [];
  for (let i = 0; i < doc.comments.length; i++) {
    const { pin, warnings: w } = normalizeFeedbackPin(doc.comments[i]);
    for (const msg of w) warnings.push(`comment ${i}: ${msg}`);
    if (duration !== null && pin.time > duration) {
      warnings.push(`comment ${i}: time ${pin.time} clamped to the project duration ${Math.round(duration * 1000) / 1000}`);
      pin.time = Math.round(duration * 1000) / 1000;
    }
    const key = commentDedupeKey(pin);
    if (seen.has(key)) {
      warnings.push(`duplicate comment (time ${pin.time} + author "${pin.author}" + text); skipped`);
      continue;
    }
    seen.add(key);
    accepted.push(pin);
  }

  // ids: keep a doc id when it does not collide, else a fresh uid (pinId
  // annotation matching below relies on the store ids being unique).
  const usedIds = new Set();
  for (const c of existing) if (c && typeof c.id === 'string' && c.id) usedIds.add(c.id);
  for (const pin of accepted) {
    if (typeof pin.id === 'string' && pin.id && !usedIds.has(pin.id)) usedIds.add(pin.id);
    else { pin.id = uid(); usedIds.add(pin.id); }
  }

  // annotations -> per-comment ops (raw), validated below per comment
  const { assignments, warnings: aw } = attachAnnotationsToComments(
    accepted,
    Array.isArray(doc.annotations) ? doc.annotations : [],
    { annotationToleranceSec: opts && opts.annotationToleranceSec }
  );
  for (const msg of aw) warnings.push(msg);
  for (let i = 0; i < accepted.length; i++) {
    if (!assignments[i].length) continue;
    const { ops, warnings: ow } = normalizeCommentOps(assignments[i]);
    for (const msg of ow) warnings.push(`comment ${i}: ${msg}`);
    if (ops.length) accepted[i].annotations = ops;
  }

  // cap: the store never exceeds FEEDBACK_LIMITS.pins comments in total
  let batch = accepted;
  const remaining = FEEDBACK_LIMITS.pins - existing.length;
  if (batch.length > remaining) {
    warnings.push(`too many comments (${existing.length + batch.length} > ${FEEDBACK_LIMITS.pins}); kept the first ${Math.max(0, remaining)}`);
    batch = batch.slice(0, Math.max(0, remaining));
  }

  const skipped = doc.comments.length - batch.length;
  if (!batch.length) return { imported: 0, skipped, warnings };

  pushHistory(); // ONE history step for the whole batch
  const target = getComments(); // the legacy-absent array is seeded only now
  for (const pin of batch) {
    const comment = {
      id: pin.id, time: pin.time, author: pin.author, label: pin.label, text: pin.text
    };
    if (pin.annotations) comment.annotations = pin.annotations;
    // S110-F: status LAST (the silent-strip guard - the doc comment already
    // rides the pin from normalizeFeedbackPin above; the default rides no key)
    if (pin.status !== undefined) comment.status = pin.status;
    target.push(comment);
  }
  sortComments(target);
  emit('change');
  return { imported: batch.length, skipped, warnings };
}

// ---------- multicam groups (Sprint 13 Multicam & Sync) ----------
// project.multicamGroups = [{ id, name, angles: [{ clipId, offsetSec }],
//                              switches: [{ start, end, angleIndex }] }]
// Lifecycle rules (validate.js mirrors them on load):
//   - every angle clipId must exist in the project and belong to AT MOST ONE
//     group (create/add reject conflicts outright - no silent partial edits);
//   - caps come from multicam.js (groups/angles/switches/offset);
//   - the legacy-absent array is seeded on first write, so projects that never
//     touch multicam serialize byte-identically;
//   - every successful mutation is ONE history step and emits 'change'.
// NOTE: removeMedia prunes clips but does NOT prune group angles (out of
// Sprint 13A scope); dangling refs are cleaned by validate.js on the next load
// and surfaced by flattenMulticamPlan warnings. S13-B's GUI owns the UX.
function getMulticamGroups() {
  if (!Array.isArray(state.project.multicamGroups)) state.project.multicamGroups = [];
  return state.project.multicamGroups;
}
function getMulticamGroup(id) {
  return getMulticamGroups().find(g => g && g.id === id) || null;
}
function clipBelongsToOtherGroup(clipId, exceptGroup) {
  return getMulticamGroups().some(g => g !== exceptGroup
    && Array.isArray(g.angles) && g.angles.some(a => a && a.clipId === clipId));
}

export function createMulticamGroup(name, angleClipIds) {
  const groups = getMulticamGroups();
  if (groups.length >= MULTICAM_MAX_GROUPS) return null;
  const ids = (Array.isArray(angleClipIds) ? angleClipIds : [])
    .map(id => String(id == null ? '' : id).trim())
    .filter(Boolean);
  const unique = [...new Set(ids)];
  if (!unique.length || unique.length > MULTICAM_MAX_ANGLES) return null;
  const angles = [];
  for (const clipId of unique) {
    if (!getClip(clipId)) return null;                       // clip must exist
    if (clipBelongsToOtherGroup(clipId, null)) return null;  // unique across groups
    angles.push({ clipId, offsetSec: 0 });
  }
  pushHistory();
  const group = {
    id: uid(),
    name: String(name == null ? '' : name).trim().slice(0, MULTICAM_NAME_MAX) || `Multicam ${groups.length + 1}`,
    angles,
    switches: []
  };
  groups.push(group);
  emit('change');
  return group;
}

export function removeMulticamGroup(id) {
  const groups = getMulticamGroups();
  const idx = groups.findIndex(g => g && g.id === id);
  if (idx < 0) return false;
  pushHistory();
  groups.splice(idx, 1);
  emit('change');
  return true;
}

export function addAngleToGroup(id, clipId, offsetSec = 0) {
  const group = getMulticamGroup(id);
  const cid = String(clipId == null ? '' : clipId).trim();
  if (!group || !cid || !getClip(cid)) return false;
  if (group.angles.some(a => a && a.clipId === cid)) return false;       // already an angle here
  if (clipBelongsToOtherGroup(cid, group)) return false;                 // claimed elsewhere
  if (group.angles.length >= MULTICAM_MAX_ANGLES) return false;
  let off = Number(offsetSec);
  if (!Number.isFinite(off)) off = 0;
  off = clamp(off, -MULTICAM_MAX_OFFSET_SEC, MULTICAM_MAX_OFFSET_SEC);
  pushHistory();
  group.angles.push({ clipId: cid, offsetSec: off });
  emit('change');
  return true;
}

export function removeAngleFromGroup(id, clipId) {
  const group = getMulticamGroup(id);
  if (!group) return false;
  const idx = group.angles.findIndex(a => a && a.clipId === clipId);
  if (idx < 0) return false;
  pushHistory();
  group.angles.splice(idx, 1);
  // switch angleIndex values are positional: references to the removed angle
  // drop, later indices shift down by one (same policy as validate.js load)
  const kept = [];
  for (const s of group.switches) {
    if (s.angleIndex === idx) continue;
    const ni = s.angleIndex > idx ? s.angleIndex - 1 : s.angleIndex;
    kept.push(ni === s.angleIndex ? s : { ...s, angleIndex: ni });
  }
  group.switches = kept;
  emit('change');
  return true;
}

export function setGroupSwitches(id, switches) {
  const group = getMulticamGroup(id);
  if (!group || !Array.isArray(switches)) return false;
  const clean = [];
  for (const s of switches) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
    const start = Number(s.start), end = Number(s.end), idx = Number(s.angleIndex);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) continue;
    if (!Number.isInteger(idx) || idx < 0 || idx >= group.angles.length) continue;
    clean.push({
      start: Math.max(0, Math.round(start * 1000) / 1000),
      end: Math.round(end * 1000) / 1000,
      angleIndex: idx
    });
  }
  clean.sort((a, b) => a.start - b.start); // stable
  if (clean.length > MULTICAM_MAX_SWITCHES) clean.length = MULTICAM_MAX_SWITCHES;
  pushHistory();
  group.switches = clean;
  emit('change');
  return true;
}

export function getGroupForClip(clipId) {
  for (const g of getMulticamGroups()) {
    if (g && Array.isArray(g.angles) && g.angles.some(a => a && a.clipId === clipId)) return g;
  }
  return null;
}

// ---------- brand watermark ----------
export function setBrand(patch, commit = true) {
  if (!patch || typeof patch !== 'object') return false;
  if (commit) pushHistory();
  const br = state.project.brand || (state.project.brand = {});
  Object.assign(br, patch);
  if (br.mediaId) {
    const media = getMedia(br.mediaId);
    if (!media) { br.mediaId = null; br.on = false; }
    else if ('on' in patch && patch.on) br.on = true;
  }
  if (commit) emit('change');
  return true;
}

// ---------- audio mix ----------
export function setMix(patch, commit = true) {
  if (!patch || typeof patch !== 'object') return false;
  if (commit) pushHistory();
  const mix = state.project.mix || (state.project.mix = {});
  // Sprint 5 keys go through the same validated contract normalizeProject
  // enforces (validate.js MIX_DEFAULTS / VOICE_PRESETS): noiseRemove is a
  // boolean, voicePreset is a known preset id or null ('none' clears it).
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'noiseRemove') {
      mix.noiseRemove = !!value;
    } else if (key === 'voicePreset') {
      mix.voicePreset = (value == null || value === 'none')
        ? null
        : (VOICE_PRESETS.includes(value) ? value : null);
    } else {
      mix[key] = value;
    }
  }
  if (commit) emit('change');
  return true;
}

export function setTrackRole(trackId, role) {
  const track = getTrack(trackId);
  if (!track || track.kind !== 'audio') return false;
  if (!['music', 'voice', 'sfx'].includes(role)) return false;
  pushHistory();
  track.role = role;
  emit('change');
  return true;
}

// ---------- per-track audio chains (Sprint 40A Audio Chain Builder) ----------
// project.audioChains: { trackId: chain } - the per-track processing chains
// built from the audiochain.js stage registry (gate / noiseRemove / eq /
// compressor / loudnorm / volume). Legacy byte-stability follows the
// multicamGroups/comments/subtitleProfile precedents:
//   - newProject seeds {} for fresh projects; legacy projects keep the key
//     ABSENT until the first write (validate.js never seeds it, so their
//     round-trips stay byte-stable) - getAudioChains() below seeds on demand;
//   - getTrackAudioChain is a READ path: it never seeds, never emits, never
//     pushes history (the getCommentsAt/removeMediaKeyword precedent);
//   - every successful mutation is ONE history step and emits 'change';
//   - no-ops push no history: an unknown track id, an identical chain
//     re-write, or clearing an absent entry all return false untouched (the
//     setSubtitleProfile/setMediaTags no-op policy);
//   - chains are normalized through audiochain.normalizeChain on write - the
//     SAME stage whitelist + param clamp/repair + one-stage-per-type dedupe
//     the load path applies (house split: warnings live in validate.js, the
//     write path repairs silently). A chain that normalizes to zero stages
//     CLEARS the entry instead of storing an empty list (clearTrackAudioChain
//     deletes the entry; an empty list is never stored).
// Both track kinds accept chains: the mix treats a video track's embedded
// audio as music, and the exporter's per-track audio path (where the S5
// noiseRemove filter runs) covers every audio label uniformly - so a chain on
// a video track processes its embedded audio exactly like an audio-track
// chain (S40-B owns where the exporter splices chainToFilters in).
function getAudioChains() {
  const ac = state.project.audioChains;
  if (!ac || typeof ac !== 'object' || Array.isArray(ac)) state.project.audioChains = {};
  return state.project.audioChains;
}

// chain: an array of { id, params } stages OR a CHAIN_PRESETS id string
// (parity with setMix's voicePreset accepting preset id strings). Returns
// true when the entry was written or cleared (ONE history step + emit).
export function setTrackAudioChain(trackId, chain) {
  const track = getTrack(trackId);
  if (!track) return false; // unknown track: reject, no history step
  let src = chain;
  if (typeof chain === 'string') {
    const id = chain.trim();
    if (!Object.hasOwn(CHAIN_PRESETS, id)) return false; // unknown preset id: reject, no history step
    src = presetChain(id);
  }
  const { chain: normalized } = normalizeChain(src);
  const ac = state.project.audioChains;
  const has = !!ac && typeof ac === 'object' && !Array.isArray(ac) && Object.hasOwn(ac, trackId);
  const cur = has ? ac[trackId] : null;
  if (!normalized.length) {
    if (!has) return false; // nothing to clear: no history, no seeding (removeComment precedent)
    pushHistory();
    delete ac[trackId];
    emit('change');
    return true;
  }
  // identical normalized chain: no-op, no history step (setSubtitleProfile policy).
  // normalizeChain emits canonical key/param order, so the stored (already
  // normalized) entry compares byte-identically; a hand-edited entry with
  // junk key order rewrites canonical - correct, not a no-op miss.
  if (has && JSON.stringify(cur) === JSON.stringify(normalized)) return false;
  pushHistory();
  getAudioChains()[trackId] = normalized; // seeds the legacy-absent map on the first real write
  emit('change');
  return true;
}

// Read-only query: a normalized deep copy of the track's chain, or null when
// the track has no (usable) chain. Junk entries from hand-edited files come
// back repaired; an entry that normalizes to zero stages reads back as null
// (clearTrackAudioChain removes it). Never seeds, never emits.
export function getTrackAudioChain(trackId) {
  const ac = state.project.audioChains;
  if (!ac || typeof ac !== 'object' || Array.isArray(ac)) return null;
  if (!Object.hasOwn(ac, trackId)) return null;
  const { chain } = normalizeChain(ac[trackId]);
  return chain.length ? chain : null;
}

export function clearTrackAudioChain(trackId) {
  const ac = state.project.audioChains;
  if (!ac || typeof ac !== 'object' || Array.isArray(ac)) return false;
  if (!Object.hasOwn(ac, trackId)) return false; // absent: no history, no seeding
  pushHistory();
  delete ac[trackId];
  emit('change');
  return true;
}

// ---------- cover plans (Sprint 41 plan-cover registry) ----------
// project.coverPlans: { planId: record } - the Cover Studio's named-plan
// registry. covers.js normalizeCoverPlanRecord is the shared normalizer:
// these write APIs, the validate.js load path, the Cover Studio save/load UI
// and the Shorts coverSource 'plan' resolution all see ONE shape. Legacy
// byte-stability follows the audioChains precedent:
//   - newProject seeds {} for fresh projects; legacy projects keep the key
//     ABSENT until the first write (validate.js never seeds it, so their
//     round-trips stay byte-stable) - getCoverPlans() below seeds on demand;
//   - getCoverPlan/listCoverPlanIds are READ paths: they never seed, never
//     emit, never push history (the getTrackAudioChain/getCommentsAt
//     precedent);
//   - every successful mutation is ONE history step and emits 'change';
//   - no-ops push no history: a blank plan id, an identical record re-write,
//     or removing an absent plan all return false untouched (the
//     setTrackAudioChain no-op policy).
function getCoverPlans() {
  const cp = state.project.coverPlans;
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) state.project.coverPlans = {};
  return state.project.coverPlans;
}

// fields: the Cover Studio field snapshot (the cvOpts shape - covers.js
// normalizeCoverPlanRecord caps/repairs it). Returns true when the entry was
// written (ONE history step + emit); false on a blank id or an identical
// re-write (the no-op policy - the caller treats false as "nothing changed",
// the plan is simply already in the registry in this exact form).
export function saveCoverPlan(planId, fields) {
  const id = normalizeCoverPlanId(planId);
  if (!id) return false; // blank id: reject, no history step
  const { record } = normalizeCoverPlanRecord(fields);
  const cp = state.project.coverPlans;
  const has = !!cp && typeof cp === 'object' && !Array.isArray(cp) && Object.hasOwn(cp, id);
  const cur = has ? cp[id] : null;
  // identical record: no-op, no history step (setTrackAudioChain policy).
  // The normalizer emits canonical key order, so a stored (already
  // normalized) record compares byte-identically; a hand-edited record with
  // junk key order rewrites canonical - correct, not a no-op miss.
  if (has && JSON.stringify(cur) === JSON.stringify(record)) return false;
  pushHistory();
  getCoverPlans()[id] = record; // seeds the legacy-absent map on the first real write
  emit('change');
  return true;
}

// Read-only query: a normalized copy of the plan record, or null when the
// plan is absent/unusable. Junk entries from hand-edited files come back
// repaired (the getTrackAudioChain precedent). Never seeds, never emits.
export function getCoverPlan(planId) {
  const cp = state.project.coverPlans;
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return null;
  const id = normalizeCoverPlanId(planId);
  if (!id || !Object.hasOwn(cp, id)) return null;
  const { record } = normalizeCoverPlanRecord(cp[id]);
  return record;
}

// Read-only: the registry's plan ids in canonical (ascending) order. Never
// seeds, never emits. Junk registries read [].
export function listCoverPlanIds() {
  const cp = state.project.coverPlans;
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return [];
  return Object.keys(cp).sort();
}

export function removeCoverPlan(planId) {
  const cp = state.project.coverPlans;
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return false;
  const id = normalizeCoverPlanId(planId);
  if (!id || !Object.hasOwn(cp, id)) return false; // absent: no history, no seeding
  pushHistory();
  delete cp[id];
  emit('change');
  return true;
}

// ---------- clip fit mode (aspect handling) ----------
export function setClipFit(clipId, fit) {
  if (!FIT_IDS.includes(fit)) return false;
  const clip = getClip(clipId);
  if (!clip) return false;
  pushHistory();
  clip.fit = fit;
  emit('change');
  return true;
}

// ---------- captions ----------
export function applyCaptionStyle(patch, styleId = null) {
  if (!patch || typeof patch !== 'object') return false;
  pushHistory();
  Object.assign(state.project.subtitleStyle, patch);
  if (styleId) state.project.subtitleStyle.style = styleId;
  emit('change');
  return true;
}

// ---------- beat grid ----------
export function setBeats(analysis, mediaId = null) {
  state.beats = analysis && Array.isArray(analysis.beats) ? analysis : null;
  state.beatSource = mediaId;
  if (state.beats) {
    state.project.beats = {
      mediaId,
      bpm: Math.round((Number(analysis.bpm) || 0) * 10) / 10,
      times: state.beats.beats.slice(0, 20000)
    };
  }
  emit('beats');
  emit('change');
  return state.beats;
}

export function toggleBeatGrid(on = null) {
  state.showBeats = on == null ? !state.showBeats : !!on;
  emit('beats');
  return state.showBeats;
}

// ---------- ripple delete / close gap ----------
// Delete the selection and pull the rest of each track left by the removed span.
export function rippleDelete() {
  if (!state.selection.size) return false;
  const byTrack = new Map();
  for (const id of state.selection) {
    const track = findClipTrack(id);
    const clip = getClip(id);
    if (!track || !clip || track.locked) continue;
    if (!byTrack.has(track.id)) byTrack.set(track.id, []);
    byTrack.get(track.id).push(clip);
  }
  if (!byTrack.size) return false;
  pushHistory();
  for (const [trackId, removed] of byTrack) {
    const track = getTrack(trackId);
    const removedIds = new Set(removed.map(c => c.id));
    track.clips = track.clips.filter(c => !removedIds.has(c.id));
    // shift later clips left by the total removed span that ends before them
    for (const clip of track.clips) {
      let shift = 0;
      for (const r of removed) {
        const rEnd = clipEnd(r);
        if (r.start >= clip.start - 1e-9) continue; // only spans before this clip matter
        shift += Math.min(rEnd, clip.start) - r.start;
      }
      if (shift > 0) clip.start = Math.max(0, Math.round((clip.start - shift) * 1000) / 1000);
    }
    reconcileTrack(track);
  }
  state.selection.clear();
  state.selectedTransition = null;
  emit('change'); emit('selection');
  return true;
}

// Close the empty gap nearest to `time` on a track (or every track).
export function closeGap(trackId, time = state.playhead) {
  const tracks = trackId ? [getTrack(trackId)].filter(Boolean) : state.project.tracks.slice();
  let changed = false;
  for (const track of tracks) {
    if (!track || track.locked) continue;
    const clips = clipsSorted(track);
    if (clips.length < 2) continue;
    // find the gap that contains (or is nearest to) the playhead
    let best = null, bestD = Infinity;
    let cursor = 0;
    for (const clip of clips) {
      const gap = clip.start - cursor;
      if (gap > 0.02) {
        const mid = cursor + gap / 2;
        const d = Math.abs(mid - time);
        if (d < bestD) { bestD = d; best = { from: cursor, to: clip.start, gap }; }
      }
      cursor = Math.max(cursor, clipEnd(clip));
    }
    if (!best) continue;
    if (!changed) pushHistory();
    for (const clip of clips) {
      if (clip.start >= best.to - 1e-6) clip.start = Math.max(0, Math.round((clip.start - best.gap) * 1000) / 1000);
    }
    reconcileTrack(track);
    changed = true;
  }
  if (changed) emit('change');
  return changed;
}

// ---------- montage / template insertion ----------
// plan.clips comes from montage.js: { mediaId, start, inPoint, duration, transition }
export function applyMontage(trackId, plan, opts = {}) {
  const track = getTrack(trackId);
  if (!track || track.locked || !plan || !Array.isArray(plan.clips) || !plan.clips.length) return null;
  pushHistory();
  const created = [];
  const createdFrom = []; // { clip, planIndex } pairs: skipped items shift indices
  for (const [planIndex, item] of plan.clips.entries()) {
    const media = getMedia(item.mediaId);
    if (!media || !compatible(track, media)) continue;
    const clip = makeClip(media, Math.max(0, Number(item.start) || 0), Math.max(0, Number(item.inPoint) || 0));
    const maxDur = media.kind === 'image' ? Infinity : Math.max(0.1, media.duration - clip.inPoint);
    clip.duration = Math.min(Math.max(0.1, Number(item.duration) || 1), maxDur);
    if (item.fit && FIT_IDS.includes(item.fit)) clip.fit = item.fit;
    if (item.title && typeof item.title === 'object') Object.assign(clip.title, item.title);
    clip.transition = null;
    track.clips.push(clip);
    created.push(clip);
    createdFrom.push({ clip, planIndex });
  }
  if (!created.length) return null;
  // apply outgoing transitions after every clip exists. Pair each transition with
  // the clip actually created from its plan item: indexing created[] by plan
  // position lands transitions on the wrong clips once any item is skipped.
  // The last CREATED clip still carries no outgoing transition.
  for (let k = 0; k < createdFrom.length; k++) {
    if (k === createdFrom.length - 1) continue; // last created clip: no transition
    const { clip, planIndex } = createdFrom[k];
    const item = plan.clips[planIndex];
    if (item.transition) clip.transition = { ...item.transition };
  }
  reconcileTrack(track);
  state.selection.clear();
  for (const c of created) state.selection.add(c.id);
  emit('change'); emit('selection');
  return created;
}

// Insert a generated title card (already imported as image media) on a video track.
export function insertCard(mediaId, at = state.playhead, duration = 3, opts = {}) {
  const media = getMedia(mediaId);
  if (!media) return null;
  const track = state.project.tracks.find(t => t.kind === 'video' && !t.locked) || null;
  if (!track) return null;
  pushHistory();
  const clip = makeClip(media, Math.max(0, Number(at) || 0));
  clip.duration = Math.max(0.5, Number(duration) || 3);
  if (opts.fit && FIT_IDS.includes(opts.fit)) clip.fit = opts.fit;
  clip.fadeIn = opts.fadeIn != null ? Math.max(0, Number(opts.fadeIn)) : 0;
  clip.fadeOut = opts.fadeOut != null ? Math.max(0, Number(opts.fadeOut)) : 0;
  track.clips.push(clip);
  reconcileTrack(track);
  state.selection.clear();
  state.selection.add(clip.id);
  emit('change'); emit('selection');
  return clip;
}

// ---------- auto cut (silence removal) ----------
// The silence cache lives on state (session-only, like beats): timeline.js reads
// state.autoCut.byMedia to stripe detected silences on clips.
export function setAutoCutSilences(mediaId, silences) {
  if (!mediaId) return;
  state.autoCut.byMedia[mediaId] = Array.isArray(silences) ? silences : [];
  emit('change');
}

export function clearAutoCutSilences() {
  state.autoCut.byMedia = {};
  emit('change');
}

export function setAutoCutOpts(patch = {}) {
  const a = state.autoCut;
  if (Number.isFinite(patch.thresholdDb)) a.thresholdDb = clamp(patch.thresholdDb, -60, -20);
  if (Number.isFinite(patch.minSilenceSec)) a.minSilenceSec = clamp(patch.minSilenceSec, 0.2, 3);
  if (Number.isFinite(patch.padSec)) a.padSec = clamp(patch.padSec, 0, 1);
  if (Number.isFinite(patch.maxCutSec)) a.maxCutSec = clamp(patch.maxCutSec, 1, 60);
  emit('change');
}

// Apply a plan produced by autocut.js planAutoCut(). Contract recap:
//  - ops: one entry per KEPT fragment, source order within a clip; a clip with
//    N cuts yields N+1 ops sharing its clipId (identity op when unchanged).
//  - shifts: new absolute timeline start for clips that begin after a cut.
// Application: each source clip is rebuilt as a run of contiguous fragment
// clips (first fragment keeps the original clip id and its outgoing transition;
// inner cut boundaries are hard cuts). One undo step.
export function applyAutoCutPlan(plan) {
  if (!plan || !Array.isArray(plan.ops) || !Array.isArray(plan.shifts)) return 0;
  const EPS = 1e-6;
  const opsByClip = new Map();
  for (const op of plan.ops) {
    if (!op || op.clipId == null) continue;
    const entry = {
      inPoint: Math.max(0, Number(op.inPoint) || 0),
      duration: Math.max(0.05, Number(op.duration) || 0)
    };
    const list = opsByClip.get(op.clipId);
    if (list) list.push(entry); else opsByClip.set(op.clipId, [entry]);
  }
  const shiftByClip = new Map();
  for (const sh of plan.shifts) {
    if (sh && sh.clipId != null && Number.isFinite(Number(sh.start))) {
      shiftByClip.set(sh.clipId, Math.max(0, Number(sh.start)));
    }
  }
  // Nothing to do? Don't even push a history entry.
  const isIdentity = (frags, clip) => !!(frags && frags.length === 1
    && Math.abs(frags[0].inPoint - (Number(clip.inPoint) || 0)) < EPS
    && Math.abs(frags[0].duration - (Number(clip.duration) || 0)) < EPS);
  // Locked tracks are never touched (the L-08/M-09 lock policy every other
  // mutator follows); they are excluded from the work test so a plan that only
  // targets locked footage reports 0 and pushes no history entry.
  const editableTracks = state.project.tracks.filter(t => t && !t.locked);
  const needsWork = editableTracks.some(track => clipsSorted(track).some(c => {
    if (shiftByClip.has(c.id)) return true;
    const frags = opsByClip.get(c.id);
    return !!frags && frags.length !== 0 && !isIdentity(frags, c);
  }));
  if (!needsWork) return 0;
  pushHistory();
  let applied = 0;
  for (const track of editableTracks) {
    const oldClips = clipsSorted(track);
    if (!oldClips.some(c => opsByClip.has(c.id) || shiftByClip.has(c.id))) continue;
    const newClips = [];
    for (const clip of oldClips) {
      const frags = opsByClip.get(clip.id);
      const shifted = shiftByClip.has(clip.id);
      const identity = isIdentity(frags, clip);
      if (!frags || !frags.length || identity) {
        // unchanged (or unplanned) clip: only the ripple shift may apply
        if (shifted) { clip.start = shiftByClip.get(clip.id); applied++; }
        newClips.push(clip);
        continue;
      }
      applied++;
      let cursor = shifted ? shiftByClip.get(clip.id) : clip.start;
      for (let i = 0; i < frags.length; i++) {
        const f = frags[i];
        let c = clip;
        if (i > 0) {
          // NOTE: generated fragments deliberately do NOT carry clip.keyframes
          // (Sprint 9): the times are clip-relative and would need remapping
          // per fragment; the first fragment reuses the original clip object
          // and keeps its list. Remapping is a later sprint's concern.
          const fragChroma = chromaCopy(clip.chroma);
          // color (Sprint 10): grading is static per clip, so it carries over
          // to every fragment (detached, like the first fragment's owner).
          const fragColor = colorCopy(clip.color);
          c = {
            id: uid(), mediaId: clip.mediaId, start: 0, inPoint: 0, duration: 1,
            speed: clip.speed, volume: clip.volume, opacity: clip.opacity, muted: clip.muted,
            fit: clip.fit || 'contain',
            transform: { ...(clip.transform || { x: 0, y: 0, scale: 1, rotation: 0 }) },
            fadeIn: clip.fadeIn || 0, fadeOut: clip.fadeOut || 0,
            title: clip.title ? { ...clip.title } : {
              on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
              animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded'
            },
            ...(fragChroma ? { chroma: fragChroma } : {}),
            ...(fragColor ? { color: fragColor } : {}),
            transition: null
          };
        }
        c.start = cursor;
        c.inPoint = f.inPoint;
        c.duration = f.duration;
        // the outgoing transition survives on the last fragment only; inner
        // cut boundaries are hard cuts
        c.transition = (i === frags.length - 1) ? (clip.transition || null) : null;
        newClips.push(c);
        cursor += f.duration;
      }
    }
    track.clips = newClips;
    reconcileTrack(track);
  }
  state.selection.clear();
  emit('change');
  return applied;
}

// Apply a plan produced by the transcript engine (renderer/js/transcript.js:
// deleteWordRange / planFillerCuts). This is the S22 generalization of the
// applyAutoCutPlan bulk pattern - the S18-B backlog note ("bulk multi-fragment
// edits need ONE history step") - with the application semantics of the CLI's
// transcript-clean applier (cli/cli.mjs applyTranscriptPlan), so GUI and CLI
// produce the SAME timeline from the same plan:
//  - ops: one entry per KEPT fragment, source order within a clip. The planner
//    emits an identity op for every untouched clip, so a clip with ops is
//    rebuilt as a run of contiguous fragments: the FIRST op reshapes the
//    original clip (an identity first op leaves it byte-identical), later ops
//    become fresh-id fragment clips (deep clone of the clip - the CLI parity -
//    minus the outgoing transition). The clip's OUTGOING transition rides the
//    LAST fragment; inner cut boundaries are hard cuts.
//  - shifts: new absolute timeline start for clips that begin after a cut.
//    Clips WITH ops take their cursor from the shift; clips WITHOUT ops are
//    ripple-shifted in place.
//  - removedClipIds: optional list of clip ids fully consumed by the plan (the
//    transcript planner emits NO ops for them; the CLI applier deletes exactly
//    those). Those clips are deleted from their tracks.
// Contract notes vs applyAutoCutPlan:
//  - ONE pushHistory + emit('change') for the whole batch (house bulk pattern).
//  - "Nothing to do" policy: an identity-only / empty plan returns 0 WITHOUT
//    pushing history (applyAutoCutPlan precedent).
//  - Invalid plan numbers (inPoint/duration/start) THROW before any mutation -
//    the CLI parity (CliError) made safe here: the pre-pass validates everything
//    so a rejected plan never leaves a half-applied timeline. The GUI catches
//    the Error and toasts it.
//  - Fragment durations are clamped to the media's remaining source (store
//    invariant, CLI parity); an inPoint past the media end throws in the
//    pre-pass.
//  - Fragment caveat shared with the CLI applier: a deep clone copies
//    clip.keyframes verbatim; their times are clip-relative and are NOT
//    remapped per fragment (the Sprint 9 stance documented in applyAutoCutPlan;
//    validate.js repairs out-of-range keyframes on load).
// Returns 0 when nothing was applied, else { applied, created, removed,
// warnings } (applied = clips reshaped or ripple-shifted, created = fragment
// clips spawned, removed = clips deleted; warnings carry the CLI-style
// created/removed notices).
export function applyTranscriptPlan(plan) {
  if (!plan || !Array.isArray(plan.ops) || !Array.isArray(plan.shifts)) return 0;
  const EPS = 1e-6;

  // ---- pre-pass 1: parse + validate the numbers (throw = no mutation) ----
  const opsByClip = new Map();
  for (const op of plan.ops) {
    if (!op || op.clipId == null) continue;
    const key = String(op.clipId);
    if (op.start !== undefined && op.start !== null && !Number.isFinite(Number(op.start))) {
      throw new Error(`transcript plan produced an invalid start ${op.start} for clip ${key}`);
    }
    const inPoint = Number(op.inPoint);
    const duration = Number(op.duration);
    if (!Number.isFinite(inPoint) || inPoint < 0) {
      throw new Error(`transcript plan produced an invalid inPoint ${op.inPoint} for clip ${key}`);
    }
    if (!Number.isFinite(duration) || !(duration > 0)) {
      throw new Error(`transcript plan produced an invalid duration ${op.duration} for clip ${key}`);
    }
    const list = opsByClip.get(key);
    if (list) list.push({ inPoint, duration }); else opsByClip.set(key, [{ inPoint, duration }]);
  }
  const shiftByClip = new Map();
  for (const sh of plan.shifts) {
    if (!sh || sh.clipId == null) continue;
    const start = Number(sh.start);
    if (!Number.isFinite(start) || start < 0) {
      throw new Error(`transcript plan produced an invalid shift start ${sh.start} for clip ${sh.clipId}`);
    }
    shiftByClip.set(String(sh.clipId), start);
  }
  const removedIds = (Array.isArray(plan.removedClipIds) ? plan.removedClipIds : [])
    .filter(id => typeof id === 'string' && id);

  // ---- pre-pass 2: resolve clips, clamp durations to the media's source ----
  for (const [key, frags] of opsByClip) {
    const clip = getClip(key);
    if (!clip) throw new Error(`clip not found: ${key}`); // CLI parity
    const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
    const media = getMedia(clip.mediaId);
    for (const f of frags) {
      if (media && Number.isFinite(media.duration)) {
        const maxSource = media.duration - f.inPoint;
        if (maxSource <= 0) {
          throw new Error(`transcript inPoint ${f.inPoint}s is past the end of "${media.name}" (${media.duration}s)`);
        }
        if (f.duration * speed > maxSource + EPS) f.duration = Math.max(0, maxSource) / speed;
      }
    }
  }

  // ---- needsWork: the applyAutoCutPlan "don't push a no-op step" policy ----
  const isIdentity = (frags, clip) => !!(frags && frags.length === 1
    && Math.abs(frags[0].inPoint - (Number(clip.inPoint) || 0)) < EPS
    && Math.abs(frags[0].duration - (Number(clip.duration) || 0)) < EPS);
  let needsWork = removedIds.some(id => !!getClip(id));
  if (!needsWork) {
    outer:
    for (const track of state.project.tracks) {
      for (const c of clipsSorted(track)) {
        if (shiftByClip.has(c.id)) { needsWork = true; break outer; }
        const frags = opsByClip.get(c.id);
        if (frags && frags.length && !isIdentity(frags, c)) { needsWork = true; break outer; }
      }
    }
  }
  if (!needsWork) return 0;

  // ---- mutate: ONE history step for the whole batch ----
  pushHistory();
  const touched = new Set();
  let applied = 0;
  let created = 0;
  let removed = 0;

  // 1. fully-consumed clips: delete them from their tracks (CLI parity)
  for (const id of removedIds) {
    const clip = getClip(id);
    if (!clip) continue; // already gone (defensive)
    const track = findClipTrack(id);
    if (!track) continue;
    track.clips = track.clips.filter(c => c.id !== id);
    touched.add(track);
    removed++;
  }

  // 2. fragments: reshape the original clip + spawn fresh-id fragments
  for (const [clipId, frags] of opsByClip) {
    const clip = getClip(clipId);
    if (!clip) continue; // pre-pass threw on these; defensive only
    const track = findClipTrack(clipId);
    if (!track) continue;
    touched.add(track);
    const shifted = shiftByClip.has(clipId);
    const originalTransition = clip.transition || null;
    // an identity first op leaves the clip byte-identical (CLI parity)
    if (!shifted && isIdentity(frags, clip)) { applied++; continue; }
    applied++;
    let cursor = shifted ? shiftByClip.get(clipId) : clip.start;
    let isFirst = true;
    let lastFrag = null;
    for (const f of frags) {
      if (isFirst) {
        isFirst = false;
        clip.start = cursor;
        clip.inPoint = f.inPoint;
        clip.duration = f.duration;
        cursor += f.duration;
        continue;
      }
      // later fragment: deep clone under a fresh id (CLI parity; the keyframes
      // caveat above applies)
      const frag = JSON.parse(JSON.stringify(clip));
      frag.id = uid();
      frag.start = cursor;
      frag.inPoint = f.inPoint;
      frag.duration = f.duration;
      frag.transition = null;
      track.clips.push(frag);
      lastFrag = frag;
      created++;
      cursor += f.duration;
    }
    if (frags.length > 1) {
      // the outgoing transition survives on the LAST fragment only; inner cut
      // boundaries are hard cuts (applyAutoCutPlan parity)
      clip.transition = null;
      if (lastFrag) lastFrag.transition = originalTransition;
    }
  }

  // 3. shifts for clips without ops (removed clips carry no shift; CLI parity)
  for (const [clipId, start] of shiftByClip) {
    if (opsByClip.has(clipId)) continue;
    const clip = getClip(clipId);
    if (!clip) continue;
    clip.start = start;
    applied++;
    const t = findClipTrack(clipId);
    if (t) touched.add(t);
  }

  for (const t of touched) reconcileTrack(t);
  state.selection.clear();
  emit('change');

  const warnings = [];
  if (created) warnings.push(`transcript edit created ${created} fragment clip(s) from the cut.`);
  if (removed) warnings.push(`transcript edit removed ${removed} clip(s) consumed entirely by the cut.`);
  return { applied, created, removed, warnings };
}

// ---------- destructive overdub replacement (Sprint 47, task-85) ----------
// replaceSegmentWithAudio(clipId, segStart, segEnd, mediaId, opts) - the
// IN-PLACE counterpart of the S42 overlay voice replace: instead of dropping
// the synthesized wav on a dedicated Overdub track above untouched speech, it
// removes (or silences) the selected speech window inside the clip and places
// the replacement media aligned to it, in ONE history step. This is the S42
// deferral ("in-place source swap (trim the spoken span, ripple the track,
// drop the wav at the same timeline position as ONE step) would need new
// store surface") - the surface this section adds.
//
// ARGUMENTS:
//   clipId   - the target clip (the transcript word's clip; the GUI resolves
//              the selection to ONE clip and refuses multi-clip ranges).
//   segStart / segEnd - the replacement window in TIMELINE seconds (the
//              transcript word range's [first.start, last.end]). Clamped to
//              the clip's timeline span; a window that does not intersect the
//              clip is a no-op (null, no history).
//   mediaId  - the replacement media ALREADY IN THE LIBRARY. The store never
//              touches the file system (house split: main.js probes/imports,
//              the store mutates the model); the GUI imports the TTS wav via
//              importMedia first - the S42 overlay flow's exact precedent. The
//              task brief sketched an `audioPath` argument; mediaId is the
//              store-shaped equivalent (addClipToTrack takes a mediaId).
//   opts     - { overdubTrackName } - the stable name used to find/create the
//              voice track in MUTE mode (the GUI passes its OVERDUB_TRACK_NAME
//              token; the fallback below matches it).
//
// TWO MODES, chosen by the track's media compatibility (compatible()):
//   - TRIM (the target track can host the media - e.g. an audio track with a
//     wav): the window is cut out of the clip's SOURCE. The clip splits into
//     a head [clip.start, segStart) + a tail (segEnd, clipEnd] (applyAutoCutPlan/
//     applyTranscriptPlan fragment pattern: the FIRST piece reshapes the
//     original clip, later pieces are fresh-id deep clones; generated fragments
//     carry clip.keyframes verbatim - the Sprint 9 remapping caveat applies).
//     The replacement clip is placed at the window start, and every clip on
//     the track that started at/after the clip's original end RIPPLES by
//     delta = placedSec - removedSec (a same-length swap ripples by 0).
//     Neighbours that overlap the surgery region keep their start - the final
//     reconcileTrack re-resolves any residual overlap (push or transition).
//   - MUTE (the target track cannot host the media - the common case: speech
//     embedded in a VIDEO clip): the window becomes a muted fragment (the
//     picture stays, the embedded audio goes silent - exporter.js mutes a
//     clip.muted fragment exactly like any other), geometry is preserved (NO
//     ripple), and the replacement clip is placed aligned to the window start
//     on the Overdub voice track (found by name, created once with the S42
//     creation shape - role 'voice' so ducking + voice presets apply). A wav
//     longer than the window overhangs it (overhangSec in the result + a
//     warning): the overdub clip trims like any clip.
//
// TRANSITION RULE (applyTranscriptPlan precedent): the original clip's
// outgoing transition rides the RIGHTMOST original-content piece - the tail
// when one exists, else the middle/head piece that IS the original; interior
// boundaries are hard cuts. When the piece that inherits it is a fresh clone,
// the original's transition moves to it; reconcileTrack then re-resolves
// whatever overlap survives (a transition with no overlap is dropped there).
// A full-clip TRIM swap deletes the original clip outright (transition with
// it).
//
// CONTRACT NOTES:
//   - ONE pushHistory + ONE emit('change') for the whole surgery (the house
//     bulk pattern; the S18-B backlog note applyTranscriptPlan cites). The
//     selection is cleared (applyTranscriptPlan precedent - the post-surgery
//     selection would be stale).
//   - Hard errors THROW before any mutation (the applyTranscriptPlan pre-pass
//     policy - a rejected call never leaves a half-applied timeline): unknown
//     clip/track/media, locked target track, non-finite or inverted segment
//     bounds, a media without a usable duration, a replacement the voice track
//     cannot host. The GUI catches and toasts.
//   - A valid call whose window does not intersect the clip returns null with
//     NO history step and NO mutation (the "nothing to do" policy).
//   - Legacy byte-stability: the API writes tracks/clips only - it never seeds
//     project-level registries (audioChains/coverPlans/comments stay absent on
//     legacy projects), so a legacy round-trip is untouched; undo restores the
//     pre-surgery project byte-identically.
// Returns null when nothing was replaced, else:
//   { mode: 'trim'|'mute', trackId, clipId (null when a full-clip swap deleted
//   it), fragmentIds, placedClipId, placedTrackId, placedStart, removedSec,
//   placedSec, deltaSec, overhangSec, overdubCreated, warnings }.
export function replaceSegmentWithAudio(clipId, segStart, segEnd, mediaId, opts = {}) {
  const EPS = 1e-6;
  const o = (opts && typeof opts === 'object') ? opts : {};
  const ovdName = (typeof o.overdubTrackName === 'string' && o.overdubTrackName.trim())
    ? o.overdubTrackName.trim() : 'Overdub';

  // ---- pre-pass: resolve + validate everything (throw = no mutation) ----
  if (typeof clipId !== 'string' || !clipId) {
    throw new Error('replaceSegmentWithAudio: clipId must be a non-empty string');
  }
  const clip = getClip(clipId);
  if (!clip) throw new Error(`replaceSegmentWithAudio: clip not found: ${clipId}`);
  const track = findClipTrack(clipId);
  if (!track) throw new Error(`replaceSegmentWithAudio: clip ${clipId} is not on any track`);
  if (track.locked) throw new Error(`replaceSegmentWithAudio: the track of clip ${clipId} is locked`);
  const s0 = Number(segStart);
  const e0 = Number(segEnd);
  if (!Number.isFinite(s0) || !Number.isFinite(e0)) {
    throw new Error(`replaceSegmentWithAudio: the segment bounds must be finite numbers (got ${String(segStart).slice(0, 12)} / ${String(segEnd).slice(0, 12)})`);
  }
  if (!(e0 > s0)) {
    throw new Error('replaceSegmentWithAudio: segEnd must be after segStart');
  }
  const media = getMedia(mediaId);
  if (!media) throw new Error(`replaceSegmentWithAudio: replacement media not found: ${String(mediaId).slice(0, 24)}`);
  const placedSec = Number(media.duration);
  if (!Number.isFinite(placedSec) || !(placedSec > 0)) {
    throw new Error('replaceSegmentWithAudio: the replacement media has no usable duration');
  }

  const s = Number(clip.start) || 0;
  const e = clipEnd(clip);
  const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
  const inPoint0 = Number(clip.inPoint) || 0;
  // clamp the window into the clip's timeline span
  const a = clamp(s0, s, e);
  const b = clamp(e0, s, e);
  if (!(b > a + EPS)) return null; // no intersection: nothing to replace (no history)
  const warnings = [];
  if (s0 < s - EPS || e0 > e + EPS) {
    warnings.push(`the replacement window was clamped to the clip (${s.toFixed(3)}s - ${e.toFixed(3)}s).`);
  }
  const removedSec = b - a;
  const hd = a - s;   // head length (0: the window starts at the clip start)
  const td = e - b;   // tail length (0: the window ends at the clip end)

  // mode decision: can the target track host the replacement media?
  const trimMode = compatible(track, media);

  // MUTE-mode pre-pass: resolve the voice track (read-only; creation happens
  // under the history step below). A found track must host the media; the
  // track we would create is a plain audio track (the S42 creation shape).
  let ovdTrack = null;
  if (!trimMode) {
    const key = ovdName.toLowerCase();
    ovdTrack = state.project.tracks.find(tr => tr && tr.kind === 'audio' && !tr.locked
      && String(tr.name || '').toLowerCase().startsWith(key)) || null;
    const host = ovdTrack || { kind: 'audio' }; // the created track's compatibility probe
    if (!compatible(host, media)) {
      throw new Error(`replaceSegmentWithAudio: the replacement media cannot live on the "${ovdName}" voice track`);
    }
  }

  // ---- mutate: ONE history step for the whole surgery ----
  pushHistory();
  const origTransition = clip.transition || null;
  const fragIds = [];
  const cloneFrag = () => {
    // deep clone under a fresh id (the applyTranscriptPlan fragment pattern;
    // the keyframes-verbatim caveat documented at the top of this section)
    const c = JSON.parse(JSON.stringify(clip));
    c.id = uid();
    c.transition = null;
    return c;
  };
  let placedTrack = track;
  let placedClipId = null;
  let placedStart = a;
  let deltaSec = 0;
  let overhangSec = 0;
  let overdubCreated = false;
  let deletedOriginal = false;

  if (trimMode) {
    deltaSec = placedSec - removedSec;
    if (hd > EPS && td > EPS) {
      // head + tail: the original reshapes into the head, the tail is a fresh
      // fragment placed after the replacement clip
      const tail = cloneFrag();
      tail.start = a + placedSec;
      tail.inPoint = inPoint0 + (b - s) * speed;
      tail.duration = td;
      track.clips.push(tail);
      fragIds.push(tail.id);
      clip.duration = hd;
      // the outgoing transition rides the rightmost original-content piece
      if (origTransition) tail.transition = origTransition;
      clip.transition = null;
    } else if (hd > EPS) {
      // tail empty: the original stays the head; the replacement follows it
      clip.duration = hd;
      // the replacement insert changes the neighbour relationship: the
      // outgoing transition drops here; reconcileTrack re-resolves any
      // overlap the rippled neighbour leaves with the placed clip
      clip.transition = null;
    } else if (td > EPS) {
      // head empty: the original reshapes into the tail - the only
      // original-content piece, so it keeps its outgoing transition
      clip.start = a + placedSec;
      clip.inPoint = inPoint0 + (b - s) * speed;
      clip.duration = td;
    } else {
      // full-clip swap: the window covers the whole clip - the original is
      // deleted and the replacement takes its place (transition with it)
      track.clips = track.clips.filter(c => c.id !== clip.id);
      deletedOriginal = true;
    }
    // the replacement clip, aligned to the window start on the SAME track
    const placed = makeClip(media, a);
    track.clips.push(placed);
    placedClipId = placed.id;
    // ripple: clips that started at/after the clip's original end shift by
    // delta so the track stays contiguous around the new assembly. Clips
    // overlapping the surgery region keep their start (reconcileTrack below
    // re-resolves them - documented above).
    const touchedIds = new Set([clip.id, ...fragIds, placed.id]);
    for (const c of track.clips) {
      if (touchedIds.has(c.id)) continue;
      if (c.start >= e - EPS) c.start = Math.max(0, c.start + deltaSec);
    }
  } else {
    // MUTE: geometry preserved (no ripple), the window becomes a muted piece
    const middleDur = removedSec;
    const origIsHead = hd > EPS;
    // rightmost original-content piece (the transition rule above)
    let rightmost = clip;
    if (origIsHead) {
      // the original keeps its place as the head; the muted middle ALWAYS
      // follows it (the window cannot be the whole clip when hd > 0)
      clip.duration = hd;
      const mid = cloneFrag();
      mid.start = a;
      mid.inPoint = inPoint0 + (a - s) * speed;
      mid.duration = middleDur;
      mid.muted = true;
      track.clips.push(mid);
      fragIds.push(mid.id);
      rightmost = mid;
    } else {
      // the original IS the muted middle (a == s within EPS: the middle starts
      // where the clip starts). When td <= EPS the window is the whole clip.
      clip.duration = middleDur;
      clip.muted = true;
    }
    if (td > EPS) {
      // tail: a fresh fragment at the ORIGINAL geometry (no ripple in mute mode)
      const tail = cloneFrag();
      tail.start = b;
      tail.inPoint = inPoint0 + (b - s) * speed;
      tail.duration = td;
      track.clips.push(tail);
      fragIds.push(tail.id);
      rightmost = tail;
    }
    if (rightmost !== clip) {
      clip.transition = null;
      if (origTransition) rightmost.transition = origTransition;
    }
    // the replacement clip lands on the Overdub voice track, aligned to the
    // window start (the S42 placement, created once under this history step)
    if (!ovdTrack) {
      ovdTrack = {
        id: uid(), kind: 'audio', name: ovdName,
        height: 48, muted: false, locked: false, visible: true, clips: [],
        role: 'voice' // spoken replacement: ducking + voice presets apply (the S42 creation shape)
      };
      state.project.tracks.push(ovdTrack);
      overdubCreated = true;
    }
    const placed = makeClip(media, a);
    ovdTrack.clips.push(placed);
    placedTrack = ovdTrack;
    placedClipId = placed.id;
    if (placedSec > middleDur + EPS) {
      overhangSec = placedSec - middleDur;
      warnings.push(`the replacement voice overhangs the muted window by ${overhangSec.toFixed(3)}s - trim the "${ovdName}" clip if needed.`);
    }
  }

  reconcileTrack(track);
  if (placedTrack !== track) reconcileTrack(placedTrack);
  state.selection.clear();
  // a full-clip swap deletes the target clip: a transition selection that
  // pointed at it must not dangle (the sanitizeSelection policy, applied here)
  if (state.selectedTransition && !getClip(state.selectedTransition)) state.selectedTransition = null;
  emit('change');

  return {
    mode: trimMode ? 'trim' : 'mute',
    trackId: track.id,
    clipId: deletedOriginal ? null : clip.id,
    fragmentIds: fragIds,
    placedClipId,
    placedTrackId: placedTrack.id,
    placedStart,
    removedSec,
    placedSec,
    deltaSec,
    overhangSec,
    overdubCreated,
    warnings
  };
}

// ---------- Sprint 87B (task-150): memory hygiene surface (ADDITIVE) ----------
// The S87-A memory-hygiene engine (renderer/js/memoryguard.js) mirrors the
// module-private HISTORY_MAX / HISTORY_MAX_BYTES above behaviorally, and the
// S87-B GUI (app.js's 🧠 memory-hygiene section inside the project-health
// dialog) COMPOSES that engine - but the engine can only project: it NEVER
// trims anything (its recommendations are DATA). The GUI therefore needs two
// reads the store never exposed before - the live stack state - and one
// explicit user-action write path, the confirmed undo-history trim:
//
//   getHistoryStats()      { count, bytes } - the REAL current stack state
//                          (history.length / historyBytes). The engine's
//                          history.actual fill-ratio path consumes bytes, so
//                          the GUI's budget readout carries MEASURED stack
//                          bytes next to the per-entry projection (the
//                          estimateSnapshotBytes x depth figure stays an
//                          estimate - documented in the GUI section).
//   trimHistoryTo(depth)   keep the NEWEST `depth` entries (depth = 0 clears
//                          the stack - the engine's clear-undo-history
//                          recommendation shape). The trim rides trimHistory's
//                          OWN shift discipline: the OLDEST entries leave
//                          first, so the undo stack stays coherent (undo()
//                          keeps popping the newest entry). NO project
//                          mutation, NO history step, NO emit - freeing
//                          snapshot memory is not an edit; the future stack,
//                          state.project, state.dirty and the redo chain are
//                          untouched. House "nothing to do" policy: a junk
//                          depth or a depth >= the current count returns
//                          false WITHOUT touching anything.
//
// ADDITIVE DISCIPLINE (the task-150 store constraint): the two exports append
// to this file in the section style above; every pre-existing export and
// behavior is byte-stable. The S51 cap pins in tests/store.test.mjs and the
// behavioral mirror pin in tests/memoryguard.test.mjs (200 pushes -> exactly
// 60 undo steps) ride the same trimHistory path and stay green.
export function getHistoryStats() {
  return { count: history.length, bytes: historyBytes };
}

export function trimHistoryTo(depth) {
  const n = Number(depth);
  if (!Number.isInteger(n) || n < 0) return false; // junk: no-op, no side effects
  if (n >= history.length) return false;          // nothing to trim: no-op
  while (history.length > n) historyBytes -= history.shift().bytes;
  return true;
}