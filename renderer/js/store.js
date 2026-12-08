// store.js - central project state, mutations, undo/redo
import { uid, clamp, TRANSITION_LIST } from './util.js';
import { normalizeProject, reconcileClips, MIN_TRANSITION } from './validate.js';

export { MIN_TRANSITION };
export { normalizeProject, validateProject } from './validate.js';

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
  lastWarnings: []            // repairs/warnings produced by the last deserialize()
};

export function newProject() {
  state.project = {
    name: 'Untitled Project',
    width: 1920, height: 1080, fps: 30,
    tracks: [
      { id: uid(), kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true, clips: [] },
      { id: uid(), kind: 'audio', name: 'Audio 1', height: 48, muted: false, locked: false, visible: true, clips: [] }
    ],
    media: [],
    subtitles: [],
    subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true }
  };
  state.selection.clear();
  state.selectedTransition = null;
  state.playhead = 0;
  state.currentFile = null;
  state.dirty = false;
  state.lastWarnings = [];
  history.length = 0; future.length = 0;
  historyBytes = 0; futureBytes = 0;
  emit('change'); emit('selection'); emit('playhead');
}

// ---------- history ----------
// Snapshots are full-project JSON strings (simple and lossless). To keep memory
// bounded for very large projects the stack is capped by entry count AND bytes.
const history = [];
const future = [];
const HISTORY_MAX = 60;
const HISTORY_MAX_BYTES = 48 * 1024 * 1024; // ~48 MB of JSON text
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
export function addMediaInfo(info) {
  const m = {
    id: uid(), path: info.path, name: info.name, kind: info.kind,
    duration: info.duration, width: info.width, height: info.height,
    fps: info.fps, hasVideo: info.hasVideo, hasAudio: info.hasAudio,
    thumbUrl: null
  };
  state.project.media.push(m);
  state.dirty = true;
  emit('media');
  return m;
}
export function makeClip(media, start, inPoint = 0) {
  const maxDur = Math.max(0.1, media.duration - inPoint);
  return {
    id: uid(), mediaId: media.id,
    start: Math.max(0, start),
    inPoint,
    duration: maxDur,
    speed: 1, volume: 1, opacity: 1, muted: false,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    fadeIn: 0, fadeOut: 0,
    title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' },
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
  } else if (key === 'volume' || key === 'opacity' || key === 'fadeIn' || key === 'fadeOut') {
    const v = Number(value);
    if (!Number.isFinite(v)) return false;
    value = v;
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
  const local = (t - clip.start) * clip.speed; // source offset into used range
  if (local <= 0.05 || local >= clip.duration * clip.speed - 0.05) return null;
  pushHistory();
  const track = findClipTrack(clip.id);
  const a = { ...clip, transform: { ...clip.transform }, title: { ...clip.title } };
  const b = {
    ...clip, id: uid(),
    start: t,
    inPoint: clip.inPoint + local,
    duration: clip.duration - (t - clip.start),
    transform: { ...clip.transform }, title: { ...clip.title },
    transition: null
  };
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
  track.clips.push(copy);
  reconcileTrack(track);
  selectClip(copy.id);
  emit('change');
  return copy;
}

export function clearTrack(trackId) {
  const track = getTrack(trackId);
  if (!track || !track.clips.length) return false;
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
  state.selection.clear();
  state.selectedTransition = null;
  emit('change'); emit('media');
  return true;
}

export function mergeSelected() {
  // merge two adjacent clips of the same media, same speed and a contiguous source range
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
  return JSON.stringify({ format: 'novacut-project', version: 1, project: state.project }, null, 2);
}

export function deserialize(json) {
  // M-06: validate + normalize before the model ever sees the project
  const project = normalizeProject(json);
  state.project = project;
  state.lastWarnings = Array.isArray(project.warnings) ? project.warnings.slice() : [];
  state.selection.clear();
  state.selectedTransition = null;
  state.playhead = 0;
  history.length = 0; future.length = 0;
  historyBytes = 0; futureBytes = 0;
  state.dirty = false;
  emit('change'); emit('selection'); emit('playhead'); emit('media');
  if (state.lastWarnings.length) emit('warnings', state.lastWarnings);
  return state.lastWarnings;
}