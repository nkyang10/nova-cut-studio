// store.js - central project state, mutations, undo/redo
import { uid, clamp } from './util.js';

export const MIN_TRANSITION = 0.1;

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
  dirty: false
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
  history.length = 0; future.length = 0;
  emit('change'); emit('selection'); emit('playhead');
}

// ---------- history ----------
const history = [];
const future = [];
const HISTORY_MAX = 60;

export function pushHistory() {
  history.push(JSON.stringify(state.project));
  if (history.length > HISTORY_MAX) history.shift();
  future.length = 0;
  state.dirty = true;
}

export function undo() {
  if (!history.length) return false;
  future.push(JSON.stringify(state.project));
  state.project = JSON.parse(history.pop());
  sanitizeSelection();
  emit('change'); emit('selection');
  return true;
}

export function redo() {
  if (!future.length) return false;
  history.push(JSON.stringify(state.project));
  state.project = JSON.parse(future.pop());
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
  return [...track.clips].sort((a, b) => a.start - b.start);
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
export function reconcileTrack(track) {
  const clips = clipsSorted(track);
  for (let i = 0; i < clips.length - 1; i++) {
    const a = clips[i], b = clips[i + 1];
    const overlap = clipEnd(a) - b.start;
    if (overlap >= MIN_TRANSITION) {
      if (!a.transition) a.transition = { type: 'fade', duration: overlap };
      a.transition.duration = Math.min(a.transition.duration || overlap, overlap);
    } else {
      if (overlap > 0) {
        // tiny overlap: push b forward, no transition
        b.start = clipEnd(a);
      }
      a.transition = null;
    }
  }
  if (clips.length) {
    const last = clips[clips.length - 1];
    last.transition = null;
  }
}

export function setTransition(clipId, patch) {
  const clip = getClip(clipId);
  if (!clip) return;
  pushHistory();
  clip.transition = clip.transition || { type: 'fade', duration: MIN_TRANSITION };
  Object.assign(clip.transition, patch);
  const track = findClipTrack(clipId);
  // if duration changed, re-space the next clip so overlap == duration
  if (patch.duration != null) {
    const clips = clipsSorted(track);
    const idx = clips.indexOf(clip);
    const next = clips[idx + 1];
    if (next) {
      next.start = Math.max(clip.start + MIN_TRANSITION, clipEnd(clip) - clip.transition.duration);
    }
  }
  reconcileTrack(track);
  emit('change');
}

// ---------- mutations ----------
export function moveClip(clipId, newStart, newTrackId = null) {
  const clip = getClip(clipId);
  if (!clip) return;
  const fromTrack = findClipTrack(clipId);
  let toTrack = fromTrack;
  if (newTrackId && newTrackId !== fromTrack.id) {
    const t = getTrack(newTrackId);
    const media = getMedia(clip.mediaId);
    if (t && media && compatible(t, media)) toTrack = t;
  }
  if (toTrack.locked) return;
  pushHistory();
  if (toTrack !== fromTrack) {
    fromTrack.clips = fromTrack.clips.filter(c => c.id !== clipId);
    clip.start = Math.max(0, newStart);
    toTrack.clips.push(clip);
  } else {
    clip.start = Math.max(0, newStart);
  }
  reconcileTrack(fromTrack);
  if (toTrack !== fromTrack) reconcileTrack(toTrack);
  emit('change');
}

export function compatible(track, media) {
  if (track.kind === 'video') return media.kind !== 'audio';
  return media.kind !== 'video' || !media.hasVideo;
}

export function setClipDuration(clipId, newDur) {
  const clip = getClip(clipId);
  if (!clip) return;
  const media = getMedia(clip.mediaId);
  const maxDur = media ? (media.duration - clip.inPoint) / clip.speed : 1e9;
  pushHistory();
  clip.duration = clamp(newDur, 0.1, maxDur);
  const track = findClipTrack(clipId);
  reconcileTrack(track);
  emit('change');
}

export function setClipInPoint(clipId, newIn) {
  const clip = getClip(clipId);
  if (!clip) return;
  const media = getMedia(clip.mediaId);
  pushHistory();
  clip.inPoint = Math.max(0, newIn);
  const maxDur = media ? (media.duration - clip.inPoint) / clip.speed : 1e9;
  clip.duration = Math.min(clip.duration, maxDur);
  const track = findClipTrack(clipId);
  reconcileTrack(track);
  emit('change');
}

export function setClipProp(clipId, key, value, commit = true) {
  const clip = getClip(clipId);
  if (!clip) return;
  if (commit) pushHistory();
  if (key.startsWith('transform.')) {
    clip.transform[key.slice(10)] = value;
  } else if (key === 'title') {
    Object.assign(clip.title, value);
  } else {
    clip[key] = value;
  }
  if (key === 'speed') {
    // keep source range valid
    const media = getMedia(clip.mediaId);
    if (media) {
      const maxDur = (media.duration - clip.inPoint) / clip.speed;
      clip.duration = Math.min(clip.duration, maxDur);
    }
    const track = findClipTrack(clipId);
    reconcileTrack(track);
  }
  if (commit) emit('change');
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
  pushHistory();
  const touchedTracks = new Set();
  for (const id of state.selection) {
    const t = findClipTrack(id);
    if (t && !t.locked) {
      t.clips = t.clips.filter(c => c.id !== id);
      touchedTracks.add(t);
    }
  }
  if (state.selectedTransition) {
    const clip = getClip(state.selectedTransition);
    if (clip) {
      clip.transition = null;
      const t = findClipTrack(clip.id);
      if (t) { reconcileTrack(t); touchedTracks.add(t); }
    }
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
  pushHistory();
  for (const t of state.project.tracks) {
    t.clips = t.clips.filter(c => c.mediaId !== mediaId);
    reconcileTrack(t);
  }
  state.project.media = state.project.media.filter(m => m.id !== mediaId);
  state.selection.clear();
  emit('change'); emit('media');
  return true;
}

export function mergeSelected() {
  // merge adjacent clips of same media on same track into one
  if (state.selection.size !== 2) return false;
  const ids = [...state.selection];
  const a = getClip(ids[0]), b = getClip(ids[1]);
  if (!a || !b) return false;
  const ta = findClipTrack(a.id), tb = findClipTrack(b.id);
  if (!ta || ta !== tb) return false;
  const first = a.start <= b.start ? a : b;
  const second = a.start <= b.start ? b : a;
  if (first.mediaId !== second.mediaId) return false;
  if (Math.abs(clipEnd(first) - second.start) > 0.05) return false;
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
  if (!track || !track.clips.length) return false;
  pushHistory();
  state.project.tracks = state.project.tracks.filter(t => t.id !== trackId);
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
  const data = JSON.parse(json);
  if (!data.project) throw new Error('Invalid project file');
  state.project = data.project;
  // ensure clips arrays exist
  for (const t of state.project.tracks) t.clips ||= [];
  state.project.subtitles ||= [];
  state.project.subtitleStyle ||= { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true };
  state.selection.clear();
  state.selectedTransition = null;
  state.playhead = 0;
  history.length = 0; future.length = 0;
  state.dirty = false;
  emit('change'); emit('selection'); emit('playhead'); emit('media');
}