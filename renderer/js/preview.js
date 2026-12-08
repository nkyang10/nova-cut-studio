// preview.js - canvas playback compositor
import { state, getMedia, clipEnd, timelineDuration, setPlayhead } from './store.js';
import { clamp } from './util.js';

const canvas = document.getElementById('preview-canvas');
const ctx = canvas.getContext('2d');
const els = new Map(); // mediaId -> element

let lastTs = 0;

// ---------- authenticated media URLs (token fetched once) ----------
let mediaToken = '';
let mediaTokenReady = false;
let mediaTokenPromise = null;
function loadMediaToken() {
  if (!mediaTokenPromise) {
    const supported = !!(window.api && typeof window.api.mediaToken === 'function');
    const p = supported ? Promise.resolve(window.api.mediaToken()) : Promise.resolve('');
    mediaTokenPromise = p
      .then(t => { mediaToken = t || ''; })
      .catch(() => { mediaToken = ''; })
      .finally(() => { mediaTokenReady = true; });
  }
  return mediaTokenPromise;
}
loadMediaToken();

function mediaUrl(m) {
  const base = '/__media/' + encodeURIComponent(m.path);
  return mediaToken ? base + '?t=' + encodeURIComponent(mediaToken) : base;
}

function getEl(media) {
  if (els.has(media.id)) return els.get(media.id);
  let el;
  if (media.kind === 'image') {
    el = new Image();
  } else {
    el = document.createElement(media.kind === 'audio' ? 'audio' : 'video');
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
  }
  const assignSrc = () => {
    if (!el.src) el.src = mediaUrl(media);
  };
  if (mediaTokenReady) assignSrc();
  else loadMediaToken().then(assignSrc);
  els.set(media.id, el);
  return el;
}

export function resizeCanvas() {
  const p = state.project;
  if (canvas.width !== p.width || canvas.height !== p.height) {
    canvas.width = p.width;
    canvas.height = p.height;
  }
}

// ---------- transport ----------
export function play() {
  if (state.playing) return;
  const dur = timelineDuration();
  if (state.playhead >= dur - 0.01) state.playhead = 0;
  state.playing = true;
  lastTs = performance.now();
  updateUI();
}
export function pause() {
  state.playing = false;
  pauseAllMedia();
  updateUI();
}
export function togglePlay() { state.playing ? pause() : play(); }
export function stop() {
  pause();
  setPlayhead(0);
}
export function seek(t) {
  setPlayhead(clamp(t, 0, Math.max(0, timelineDuration())));
  pauseAllMedia();
}
export function stepFrame(dir) {
  pause();
  seek(state.playhead + dir / state.project.fps);
}
function pauseAllMedia() {
  for (const el of els.values()) {
    if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') {
      try { el.pause(); } catch (e) {}
    }
  }
}
function updateUI() {
  const btn = document.getElementById('tp-play');
  if (btn) btn.textContent = state.playing ? '⏸' : '▶';
}

// ---------- alpha / transition helpers ----------
// Returns { role:'out'|'in', p, type, other } when `clip` is inside an overlap
// transition at time t. The earlier clip of the pair is the outgoing one.
function transitionProgress(track, clip, t) {
  const clips = [...track.clips].sort((a, b) => a.start - b.start);
  const idx = clips.indexOf(clip);
  if (idx < 0) return null;

  // outgoing half: this clip overlaps the next clip and owns the transition
  const next = clips[idx + 1];
  if (next && clip.transition) {
    const endA = clipEnd(clip);
    const dur = endA - next.start;
    if (dur > 0 && t >= next.start - 1e-6 && t < endA - 1e-6) {
      return { role: 'out', p: clamp((t - next.start) / dur, 0, 1), type: clip.transition.type, other: next };
    }
  }

  // incoming half: the previous clip overlaps this one
  const prev = clips[idx - 1];
  if (prev && prev.transition) {
    const endA = clipEnd(prev);
    const dur = endA - clip.start;
    if (dur > 0 && t >= clip.start - 1e-6 && t < endA - 1e-6) {
      return { role: 'in', p: clamp((t - clip.start) / dur, 0, 1), type: prev.transition.type, other: prev };
    }
  }
  return null;
}

function alphaFor(role, p, type) {
  // wipe/slide transitions are spatial, not a fade
  if (type.startsWith('wipe') || type.startsWith('slide')) return 1;
  switch (type) {
    case 'fadeblack':
      return role === 'out' ? clamp(1 - 2 * p, 0, 1) : clamp(2 * p - 1, 0, 1);
    default:
      return role === 'out' ? 1 - p : p;
  }
}

// ---------- main render ----------
function render(t) {
  const p = state.project;
  resizeCanvas();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!p) return;

  const videoTracks = p.tracks.filter(tr => tr.kind === 'video');
  // draw bottom-most track first (array order: index 0 = top)
  for (let i = videoTracks.length - 1; i >= 0; i--) {
    const track = videoTracks[i];
    if (!track.visible) continue;
    const actives = track.clips.filter(c => t >= c.start - 1e-6 && t < clipEnd(c) - 1e-6);
    for (const clip of actives) {
      const tr = transitionProgress(track, clip, t);
      let alpha = 1, wipe = null;
      if (tr) {
        const role = tr.role; // 'out' for the earlier clip, 'in' for the later one
        alpha = alphaFor(role, tr.p, tr.type);
        if (role === 'in' && (tr.type.startsWith('wipe') || tr.type.startsWith('slide'))) {
          wipe = { type: tr.type, p: tr.p };
        } else if (role === 'out' && tr.type.startsWith('wipe')) {
          wipe = { type: tr.type, p: tr.p, invert: true };
        } else if (role === 'out' && tr.type.startsWith('slide')) {
          wipe = { type: tr.type, p: tr.p, slideOut: true };
        }
      }
      // video fade in/out
      const media = getMedia(clip.mediaId);
      if (!media) continue;
      if (clip.fadeIn > 0) alpha *= clamp((t - clip.start) / clip.fadeIn, 0, 1);
      if (clip.fadeOut > 0) alpha *= clamp((clipEnd(clip) - t) / clip.fadeOut, 0, 1);
      if (alpha <= 0.003) continue;
      drawClip(clip, media, t, alpha, wipe);
    }
  }
  syncAudio(t);
  drawTitles(t);
  drawSubtitles(t);
}

function drawSubtitles(t) {
  const p = state.project;
  const st = p.subtitleStyle;
  if (!st || !st.on || !p.subtitles || !p.subtitles.length) return;
  for (const cue of p.subtitles) {
    if (t < cue.start || t >= cue.end) continue;
    const lines = String(cue.text).split('\n');
    const lh = st.size * 1.25;
    ctx.save();
    ctx.font = `600 ${st.size}px 'Segoe UI', sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const yBottom = canvas.height - st.bottom;
    lines.forEach((ln, i) => {
      const y = yBottom - (lines.length - 1 - i) * lh;
      if (st.outline) {
        ctx.lineWidth = Math.max(2, st.size / 12);
        ctx.strokeStyle = 'rgba(0,0,0,.85)';
        ctx.strokeText(ln, canvas.width / 2, y);
      }
      ctx.fillStyle = st.color;
      ctx.fillText(ln, canvas.width / 2, y);
    });
    ctx.restore();
  }
}

function wipeRect(type, p, W, H) {
  if (type === 'wipeleft') ctx.rect(W * (1 - p), 0, W * p + 1, H);
  else if (type === 'wiperight') ctx.rect(0, 0, W * p + 1, H);
  else if (type === 'wipeup') ctx.rect(0, H * (1 - p), W, H * p + 1);
  else if (type === 'wipedown') ctx.rect(0, 0, W, H * p + 1);
  else if (type === 'slideleft') ctx.rect((1 - p) * W, 0, W, H);
  else if (type === 'slideright') ctx.rect(0, 0, W, H);
  else ctx.rect(0, 0, W, H);
}

function drawClip(clip, media, t, alpha, wipe) {
  if (media.kind === 'audio' || !media.hasVideo) return;
  const el = getEl(media);
  const srcT = clip.inPoint + (t - clip.start) * clip.speed;

  if (el.tagName === 'VIDEO') {
    if (state.playing) {
      if (el.paused) el.play().catch(() => {});
      if (Math.abs(el.currentTime - srcT) > 0.35) {
        try { el.currentTime = srcT; } catch (e) {}
      }
      if (el.readyState < 2) return; // frame not decoded yet
    } else {
      if (Math.abs(el.currentTime - srcT) > 0.03) {
        try { el.currentTime = srcT; } catch (e) {}
        // frame may not be ready this pass; next rAF will draw it
        if (el.readyState < 2) return;
      }
    }
  } else {
    if (!el.complete) return;
  }

  const vw = el.videoWidth || media.width || 16;
  const vh = el.videoHeight || media.height || 9;
  const fit = Math.min(canvas.width / vw, canvas.height / vh);
  const scale = fit * clip.transform.scale;

  ctx.save();
  if (wipe) {
    const W = canvas.width, H = canvas.height;
    if (wipe.invert) {
      // outgoing clip keeps the complement of the incoming wipe region
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      wipeRect(wipe.type, wipe.p, W, H);
      ctx.clip('evenodd');
    } else if (wipe.slideOut) {
      // earlier clip slides out
      const dx = -wipe.p * W * (wipe.type === 'slideright' ? -1 : 1);
      ctx.beginPath();
      ctx.rect(dx, 0, W, H);
      ctx.clip();
    } else {
      ctx.beginPath();
      wipeRect(wipe.type, wipe.p, W, H);
      ctx.clip();
    }
  }
  ctx.globalAlpha = clamp(alpha * clip.opacity, 0, 1);
  ctx.translate(canvas.width / 2 + clip.transform.x, canvas.height / 2 + clip.transform.y);
  if (clip.transform.rotation) ctx.rotate(clip.transform.rotation * Math.PI / 180);
  if (wipe && !wipe.slideOut && (wipe.type === 'slideleft' || wipe.type === 'slideright')) {
    ctx.translate((wipe.type === 'slideleft' ? (1 - wipe.p) : -(1 - wipe.p)) * canvas.width * 0.5, 0);
  }
  ctx.scale(scale, scale);
  try {
    ctx.drawImage(el, -vw / 2, -vh / 2, vw, vh);
  } catch (e) { /* not drawable yet */ }
  ctx.restore();
}

function syncAudio(t) {
  const p = state.project;
  for (const track of p.tracks) {
    const actives = track.clips.filter(c => t >= c.start - 1e-6 && t < clipEnd(c) - 1e-6);
    if (!track.visible) {
      // hidden tracks must not play; skip media that a visible track is using
      for (const clip of actives) {
        const media = getMedia(clip.mediaId);
        if (!media) continue;
        const usedByVisible = p.tracks.some(tr => tr.visible !== false &&
          tr.clips.some(c => c.mediaId === media.id && t >= c.start && t < clipEnd(c)));
        if (usedByVisible) continue;
        const el = els.get(media.id);
        if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO')) continue;
        el.muted = true;
        el.volume = 0;
        if (!el.paused) { try { el.pause(); } catch (e) {} }
      }
      continue;
    }
    for (const clip of actives) {
      const media = getMedia(clip.mediaId);
      if (!media || !media.hasAudio || media.kind === 'image') continue;
      const el = getEl(media);
      if (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO') continue;
      const srcT = clip.inPoint + (t - clip.start) * clip.speed;
      el.playbackRate = clamp(clip.speed, 0.25, 4);
      let vol = clip.volume * state.masterVolume;
      if (track.muted || clip.muted) vol = 0;
      // transition audio crossfade: outgoing clip fades out, incoming fades in
      const tr = transitionProgress(track, clip, t);
      if (tr) vol *= alphaFor(tr.role, tr.p, tr.type);
      el.volume = clamp(vol, 0, 1);
      el.muted = vol <= 0.001;
      if (state.playing) {
        if (el.paused) el.play().catch(() => {});
        if (Math.abs(el.currentTime - srcT) > 0.35) {
          try { el.currentTime = srcT; } catch (e) {}
        }
      } else {
        if (Math.abs(el.currentTime - srcT) > 0.05) {
          try { el.currentTime = srcT; } catch (e) {}
        }
      }
    }
  }
  // mute everything not active
  for (const [id, el] of els) {
    if (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO') continue;
    const media = state.project.media.find(m => m.id === id);
    if (!media) continue;
    const active = state.project.tracks.some(tr => tr.visible !== false &&
      tr.clips.some(c => c.mediaId === id && t >= c.start && t < clipEnd(c)));
    if (!active && !el.paused) el.pause();
  }
}

function drawTitles(t) {
  const p = state.project;
  for (const track of p.tracks) {
    if (track.kind !== 'video' || !track.visible) continue; // titles belong to visible video tracks
    for (const clip of track.clips) {
      if (!clip.title || !clip.title.on || !clip.title.text) continue;
      if (t < clip.start || t >= clipEnd(clip)) continue;
      ctx.save();
      ctx.font = `600 ${clip.title.size}px 'Segoe UI', sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = clip.title.color;
      ctx.shadowColor = 'rgba(0,0,0,.6)';
      ctx.shadowBlur = 6;
      const lines = String(clip.title.text).split('\n');
      const lh = clip.title.size * 1.2;
      lines.forEach((ln, i) => {
        ctx.fillText(ln, clip.title.x, clip.title.y + (i - (lines.length - 1) / 2) * lh);
      });
      ctx.restore();
    }
  }
}

// ---------- rAF loop ----------
function tick(ts) {
  if (state.playing) {
    const dt = Math.min(0.1, (ts - lastTs) / 1000);
    lastTs = ts;
    let t = state.playhead + dt;
    const dur = timelineDuration();
    if (t >= dur) {
      if (state.loop) t = 0;
      else { t = dur; pause(); }
    }
    setPlayhead(t);
  } else {
    lastTs = ts;
  }
  render(state.playhead);
  requestAnimationFrame(tick);
}

export async function initPreview() {
  await loadMediaToken(); // media element URLs need the token on the very first frame
  requestAnimationFrame(tick);
}