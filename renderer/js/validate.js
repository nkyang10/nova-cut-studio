// validate.js - project schema normalization + validation shared by the GUI and the CLI.
// Dependency-free (no node: imports) so it runs in the browser renderer and in Node.
// normalizeProject(data)  -> normalized deep clone, throws Error on unrepairable input.
// validateProject(project) -> { valid, errors, warnings } (never throws).
import { uid, TRANSITION_LIST } from './util.js';

export const MIN_TRANSITION = 0.1;
export const LIMITS = { tracks: 64, media: 5000, clips: 5000, subtitles: 5000 };
// Seconds. Guards absurd values (1e308) that would otherwise poison timeline math.
export const MAX_TIME = 1e7;
export const MEDIA_MAX_DURATION = 86400;
export const MAX_WARNINGS = 100;
export const SUBTITLE_STYLE_DEFAULTS = { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true };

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
      const remaining = media.duration - clip.inPoint;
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
      if (!isObj(clip.title)) clip.title = { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' };
      else {
        if (typeof clip.title.on !== 'boolean') clip.title.on = false;
        if (typeof clip.title.text !== 'string') clip.title.text = clip.title.text == null ? '' : String(clip.title.text);
        clip.title.x = finiteOr(clip.title.x, 960, null, '');
        clip.title.y = finiteOr(clip.title.y, 540, null, '');
        clip.title.size = finiteOr(clip.title.size, 64, null, '');
        if (typeof clip.title.color !== 'string' || !clip.title.color) clip.title.color = '#ffffff';
      }
      clip.volume = finiteOr(clip.volume, 1, null, '');
      clip.opacity = finiteOr(clip.opacity, 1, null, '');
      if (typeof clip.muted !== 'boolean') clip.muted = false;
      clip.fadeIn = clampNum(finiteOr(clip.fadeIn, 0, null, ''), 0, clip.duration);
      clip.fadeOut = clampNum(finiteOr(clip.fadeOut, 0, null, ''), 0, clip.duration);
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
    st.size = finiteOr(st.size, 48, null, '');
    st.bottom = finiteOr(st.bottom, 60, null, '');
    if (typeof st.color !== 'string' || !st.color) st.color = '#ffffff';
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
  return { valid: errors.length === 0, errors, warnings };
}
