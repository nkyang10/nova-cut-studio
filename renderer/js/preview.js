// preview.js - canvas playback compositor (WYSIWYG with the exporter)
import { state, on, getMedia, clipEnd, timelineDuration, setPlayhead } from './store.js';
import { clamp, easeOutCubic, rgba, FIT_IDS } from './util.js';
import { safeZonesFor } from './presets.js';
import { wrapSubText } from './subtitles.js';

const canvas = document.getElementById('preview-canvas');
const ctx = canvas.getContext('2d');
const els = new Map(); // mediaId -> element

let lastTs = 0;
// Some hosts (remote desktops, VMs, CI) have no audio output device: Chromium
// then fails the whole media pipeline with "AUDIO_RENDERER_ERROR" and the
// preview goes black. Elements therefore start muted and are unmuted only for
// audible playback; if that fails we fall back to a silent preview for good.
let audioBlocked = false;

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

// Recover from media pipeline failures instead of leaving a black frame.
function handleMediaError(el, media) {
  const err = el.error;
  if (!err) return;
  const message = String(err.message || '');
  if (err.code === 3 && /AUDIO_RENDERER/i.test(message) && !audioBlocked) {
    audioBlocked = true;
    for (const [, other] of els) {
      if (other.tagName !== 'VIDEO' && other.tagName !== 'AUDIO') continue;
      other.muted = true;
      try { other.load(); } catch (e) {}
    }
    try { emit('notice', 'No audio output on this device — previewing silently.'); } catch (e) {}
    return;
  }
  // one automatic retry for a transient stream error
  const key = media && media.id ? media.id : null;
  const attempts = (el.dataset && Number(el.dataset.retries)) || 0;
  if (key && attempts < 1 && err.code === 3) {
    el.dataset.retries = String(attempts + 1);
    el.muted = true;
    try { el.load(); } catch (e) {}
  }
}

function getEl(media) {
  if (els.has(media.id)) return els.get(media.id);
  let el;
  if (media.kind === 'image') {
    el = new Image();
    // a still that finishes loading after the first paint needs one more pass
    el.addEventListener('load', repaintSoon);
  } else {
    el = document.createElement(media.kind === 'audio' ? 'audio' : 'video');
    el.preload = 'auto';
    // muted until playback actually needs sound (see audioBlocked above)
    el.muted = true;
    // NOTE: no crossOrigin here. The media route is same-origin, and requesting
    // CORS mode makes Chromium reject the stream after metadata (MEDIA_ERR_DECODE).
    // <video>/<audio> elements must live in the document to decode, so they are
    // parked in an off-screen pool BEFORE the src is set: moving an element that
    // is already loading makes Chromium abort and fail the stream.
    let pool = document.getElementById('media-pool');
    if (!pool) {
      pool = document.createElement('div');
      pool.id = 'media-pool';
      document.body.appendChild(pool);
    }
    pool.appendChild(el);
    el.addEventListener('error', () => handleMediaError(el, media));
  }
  const assignSrc = () => {
    if (!el.src) el.src = mediaUrl(media);
  };
  if (mediaTokenReady) assignSrc();
  else loadMediaToken().then(assignSrc);
  els.set(media.id, el);
  return el;
}

// Drop cached elements for media that left the library.
export function releaseMedia(mediaId) {
  const el = els.get(mediaId);
  if (!el) return;
  if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') { try { el.pause(); } catch (e) {} }
  els.delete(mediaId);
}

export function resizeCanvas() {
  const p = state.project;
  if (!p) return;
  if (canvas.width !== p.width || canvas.height !== p.height) {
    canvas.width = p.width;
    canvas.height = p.height;
  }
}

// ---------- fonts ----------
// Fredoka (titles / captions) and Nunito (UI) ship with the app; canvas needs
// them loaded before the first measureText, otherwise text jumps on load.
const FONT_TITLE = "Fredoka";
const FONT_UI = "Nunito";
let fontsReady = false;
function loadFonts() {
  if (fontsReady || !document.fonts) { fontsReady = true; return Promise.resolve(); }
  const jobs = [
    document.fonts.load('600 64px Fredoka'),
    document.fonts.load('700 64px Fredoka'),
    document.fonts.load('600 16px Nunito')
  ];
  return Promise.all(jobs).catch(() => []).then(() => { fontsReady = true; });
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
  if (btn) btn.textContent = state.playing ? '❚❚' : '▶';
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
// A paused seek needs a follow-up paint once the decoder delivers the frame;
// requestAnimationFrame alone can be throttled on occluded windows.
let repaintQueued = false;
function repaintSoon() {
  if (repaintQueued) return;
  repaintQueued = true;
  const run = () => {
    repaintQueued = false;
    if (state.playing) return;
    try { render(state.playhead); } catch (e) {}
  };
  requestAnimationFrame(run);
  setTimeout(run, 90);
  setTimeout(run, 280);
}

function render(t) {
  const p = state.project;
  if (!p) return;
  resizeCanvas();
  const W = canvas.width, H = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.fillStyle = '#17141C';
  ctx.fillRect(0, 0, W, H);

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
      paintClip(clip, media, t, alpha, wipe);
    }
  }
  syncAudio(t);
  drawTitles(t);
  drawSubtitles(t);
  drawBrand(t);
  if (state.safeZones) drawSafeZones();
}

function roundedRect(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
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

// Draw one clip with the same fit rules the exporter uses.
function paintClip(clip, media, t, alpha, wipe) {
  if (media.kind === 'audio' || !media.hasVideo) return;
  const el = getEl(media);
  const srcT = clip.inPoint + (t - clip.start) * clip.speed;

  if (el.tagName === 'VIDEO') {
    // Seeking before metadata is loaded makes Chromium fail the whole stream
    // (MEDIA_ERR_DECODE), so wait for HAVE_METADATA first.
    if (el.readyState < 1) return;
    if (state.playing) {
      if (el.paused) el.play().catch(() => {});
      if (Math.abs(el.currentTime - srcT) > 0.35) {
        try { el.currentTime = srcT; } catch (e) {}
        el.addEventListener('seeked', repaintSoon, { once: true });
      }
      if (el.readyState < 2) return; // frame not decoded yet
    } else {
      if (Math.abs(el.currentTime - srcT) > 0.03) {
        try { el.currentTime = srcT; } catch (e) {}
        el.addEventListener('seeked', repaintSoon, { once: true });
        repaintSoon();
        // frame may not be ready this pass; the follow-up paint draws it
        if (el.readyState < 2) return;
      }
    }
  } else {
    if (!el.complete) return;
  }

  const W = canvas.width, H = canvas.height;
  const vw = el.videoWidth || media.width || 16;
  const vh = el.videoHeight || media.height || 9;
  const fit = FIT_IDS.includes(clip.fit) ? clip.fit : 'contain';
  const tf = clip.transform || { x: 0, y: 0, scale: 1, rotation: 0 };
  const scale = clamp(Number(tf.scale) || 1, 0.01, 20);

  ctx.save();
  if (wipe) {
    if (wipe.invert) {
      // outgoing clip keeps the complement of the incoming wipe region
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      wipeRect(wipe.type, wipe.p, W, H);
      ctx.clip('evenodd');
    } else if (wipe.slideOut) {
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

  // blurred background fill (vertical crops of landscape footage)
  if (fit === 'blur') {
    const fill = Math.max(W / vw, H / vh);
    const bw = vw * fill, bh = vh * fill;
    ctx.save();
    ctx.filter = 'blur(26px) brightness(.9) saturate(.9)';
    ctx.drawImage(el, (W - bw) / 2 + tf.x * 0.5, (H - bh) / 2 + tf.y * 0.5, bw, bh);
    ctx.restore();
    ctx.filter = 'none';
  }

  let dw, dh;
  if (fit === 'cover') {
    const fill = Math.max(W / vw, H / vh) * scale;
    dw = vw * fill; dh = vh * fill;
  } else if (fit === 'stretch') {
    dw = W; dh = H;
  } else {
    const s = Math.min(W / vw, H / vh) * scale;
    dw = vw * s; dh = vh * s;
  }

  ctx.translate(W / 2 + tf.x, H / 2 + tf.y);
  if (tf.rotation) ctx.rotate((tf.rotation * Math.PI) / 180);
  if (wipe && !wipe.slideOut && (wipe.type === 'slideleft' || wipe.type === 'slideright')) {
    ctx.translate((wipe.type === 'slideleft' ? (1 - wipe.p) : -(1 - wipe.p)) * W * 0.5, 0);
  }
  try {
    ctx.drawImage(el, -dw / 2, -dh / 2, dw, dh);
  } catch (e) { /* not drawable yet */ }
  ctx.restore();
}

// ---------- text helpers (mirror exporter wrap + styling) ----------
function fontString(size, family, weight = 700) {
  const face = family === 'rounded' ? `${FONT_TITLE}, ${FONT_UI}, 'Segoe UI', sans-serif` : `${FONT_UI}, 'Segoe UI', sans-serif`;
  return `${weight} ${Math.max(1, Math.round(size))}px ${face}`;
}

function charsPerLine(W, size) {
  return clamp(Math.floor(W / (Math.max(8, size) * 0.55)), 14, 72);
}

function entranceProgress(anim, t, start, duration) {
  const entrance = Math.min(0.8, Math.max(0.22, duration * 0.28));
  const p = clamp((t - start) / entrance, 0, 1);
  const out = clamp((start + duration - t) / Math.min(entrance, duration / 2), 0, 1);
  let alpha = Math.min(1, Math.min(p * (anim === 'pop' ? 1.6 : 1), out));
  let dy = 0;
  if (anim === 'pop') dy = 46 * Math.pow(1 - easeOutCubic(p), 2);
  else if (anim === 'slideup') dy = 70 * (1 - easeOutCubic(p));
  return { alpha: anim === 'none' ? 1 : alpha, dy };
}

function drawTextBlock(opts) {
  const { text, x, y, size, color, family, weight, uppercase, align } = opts;
  const raw = uppercase ? String(text).toUpperCase() : String(text);
  const lines = wrapSubText(raw, charsPerLine(canvas.width, size)).split('\n');
  const lh = size * 1.22;
  ctx.save();
  ctx.font = fontString(size, family, weight);
  ctx.textAlign = align === 'left' ? 'left' : 'center';
  ctx.textBaseline = 'middle';
  // background sticker
  if (opts.bg) {
    let maxW = 0;
    for (const ln of lines) maxW = Math.max(maxW, ctx.measureText(ln).width);
    const padX = size * 0.42, padY = size * 0.28;
    const bx = align === 'left' ? x - padX : x - maxW / 2 - padX;
    const by = y - (lines.length * lh) / 2 - padY;
    ctx.globalAlpha *= 1;
    ctx.fillStyle = rgba(opts.bgColor || '#FF8FC7', opts.bgOpacity == null ? 0.9 : opts.bgOpacity);
    roundedRect(bx, by, maxW + padX * 2, lines.length * lh + padY * 2, Math.min(size * 0.5, 26));
    ctx.fill();
  }
  lines.forEach((ln, i) => {
    const ly = y + (i - (lines.length - 1) / 2) * lh;
    if (opts.outline) {
      ctx.lineWidth = Math.max(2, size / 16);
      ctx.strokeStyle = 'rgba(0,0,0,.55)';
      ctx.lineJoin = 'round';
      ctx.strokeText(ln, x, ly);
    }
    ctx.fillStyle = color;
    ctx.fillText(ln, x, ly);
  });
  ctx.restore();
}

function drawTitles(t) {
  const p = state.project;
  for (const track of p.tracks) {
    if (track.kind !== 'video' || !track.visible) continue;
    for (const clip of track.clips) {
      const title = clip.title;
      if (!title || !title.on || !title.text) continue;
      if (t < clip.start || t >= clipEnd(clip)) continue;
      const anim = title.animation || 'fade';
      const dur = clipEnd(clip) - clip.start;
      const { alpha, dy } = entranceProgress(anim, t, clip.start, dur);
      if (alpha <= 0.004) continue;
      ctx.globalAlpha = clamp(alpha, 0, 1);
      drawTextBlock({
        text: title.text,
        x: title.x,
        y: title.y + dy,
        size: title.size,
        color: title.color,
        family: title.font === 'ui' ? 'ui' : 'rounded',
        weight: 700,
        uppercase: !!title.uppercase,
        bg: !!title.bg,
        bgColor: title.bgColor,
        bgOpacity: title.bgOpacity,
        outline: true
      });
      ctx.globalAlpha = 1;
    }
  }
}

function drawSubtitles(t) {
  const p = state.project;
  const st = p.subtitleStyle;
  if (!st || !st.on || !p.subtitles || !p.subtitles.length) return;
  const size = Math.max(8, Math.round(st.size || 48));
  for (const cue of p.subtitles) {
    if (t < cue.start || t >= cue.end) continue;
    const dur = Math.max(0.05, cue.end - cue.start);
    const entrance = Math.min(0.5, Math.max(0.12, dur * 0.25));
    const anim = st.animation || 'fade';
    const prog = clamp((t - cue.start) / entrance, 0, 1);
    const out = clamp((cue.end - t) / Math.min(entrance, dur / 2), 0, 1);
    let alpha = anim === 'none' ? 1 : Math.min(1, Math.min(prog * (anim === 'pop' ? 1.6 : 1), out));
    if (alpha <= 0.004) continue;
    let dy = 0;
    if (anim === 'slideup') dy = 48 * (1 - easeOutCubic(prog));
    else if (anim === 'pop') dy = 26 * Math.pow(1 - easeOutCubic(prog), 2);
    ctx.globalAlpha = clamp(alpha, 0, 1);
    drawTextBlock({
      text: cue.text,
      x: canvas.width / 2,
      y: canvas.height - (st.bottom || 60) - size * 0.62 + dy,
      size,
      color: st.color || '#ffffff',
      family: st.font === 'ui' ? 'ui' : 'rounded',
      weight: 700,
      uppercase: !!st.uppercase,
      bg: !!st.bg,
      bgColor: st.bgColor,
      bgOpacity: st.bgOpacity,
      outline: st.outline !== false
    });
    ctx.globalAlpha = 1;
  }
}

// ---------- brand watermark ----------
function drawBrand() {
  const p = state.project;
  const brand = p.brand;
  if (!brand || !brand.on || !brand.mediaId) return;
  const media = getMedia(brand.mediaId);
  if (!media) return;
  const el = getEl(media);
  if (media.kind === 'image' && !el.complete) return;
  const W = canvas.width, H = canvas.height;
  const iw = el.naturalWidth || el.videoWidth || media.width || 1;
  const ih = el.naturalHeight || el.videoHeight || media.height || 1;
  const bw = Math.max(8, W * clamp(Number(brand.scale) || 0.16, 0.02, 1));
  const bh = Math.max(8, bw * (ih / iw));
  const margin = Math.round(clamp(Number(brand.margin) || 48, 0, Math.min(W, H) / 2));
  const corner = brand.corner || 'br';
  let x = W - bw - margin, y = H - bh - margin;
  if (corner === 'tl') { x = margin; y = margin; }
  else if (corner === 'tc') { x = (W - bw) / 2; y = margin; }
  else if (corner === 'tr') { x = W - bw - margin; y = margin; }
  else if (corner === 'ml') { x = margin; y = (H - bh) / 2; }
  else if (corner === 'mr') { x = W - bw - margin; y = (H - bh) / 2; }
  else if (corner === 'bl') { x = margin; y = H - bh - margin; }
  else if (corner === 'bc') { x = (W - bw) / 2; y = H - bh - margin; }
  ctx.save();
  ctx.globalAlpha = clamp(Number(brand.opacity) || 0.9, 0, 1);
  try { ctx.drawImage(el, x, y, bw, bh); } catch (e) { /* not ready */ }
  ctx.restore();
}

// ---------- safe zones ----------
function drawSafeZones() {
  const W = canvas.width, H = canvas.height;
  const zones = safeZonesFor(W, H);
  if (!zones.length) return;
  ctx.save();
  ctx.lineWidth = Math.max(2, Math.round(W / 480));
  ctx.setLineDash([Math.max(8, W / 90), Math.max(6, W / 140)]);
  ctx.strokeStyle = 'rgba(255,92,147,.85)';
  ctx.fillStyle = 'rgba(255,92,147,.10)';
  ctx.font = fontString(Math.max(14, W / 55), 'ui', 700);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const z of zones) {
    const x = z.x * W, y = z.y * H, w = z.w * W, h = z.h * H;
    roundedRect(x + 2, y + 2, w - 4, h - 4, Math.min(w, h) * 0.06);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,92,147,.95)';
    ctx.fillText(z.label, x + w / 2, y + h / 2);
    ctx.fillStyle = 'rgba(255,92,147,.10)';
  }
  ctx.restore();
}

// ---------- audio ----------
function syncAudio(t) {
  const p = state.project;
  const mix = p.mix || {};
  const voiceActive = p.tracks.some(tr => tr.kind === 'audio' && tr.role === 'voice' && tr.visible !== false &&
    tr.clips.some(c => !c.muted && t >= c.start && t < clipEnd(c)));
  const duck = !!mix.ducking && voiceActive;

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
      if (el.readyState < 1) continue; // never seek before metadata
      const srcT = clip.inPoint + (t - clip.start) * clip.speed;
      el.playbackRate = clamp(clip.speed, 0.25, 4);
      let vol = clip.volume * state.masterVolume;
      if (track.muted || clip.muted) vol = 0;
      // role-based gain mirrors the export mix
      if (track.kind === 'audio') {
        if (track.role === 'voice') vol *= clamp(Number(mix.voiceVolume) || 1, 0, 2);
        else if (track.role !== 'sfx') vol *= clamp(Number(mix.musicVolume) || 1, 0, 2);
        if (duck && track.role !== 'voice' && track.role !== 'sfx') vol *= 0.42;
      }
      // transition audio crossfade: outgoing clip fades out, incoming fades in
      const tr = transitionProgress(track, clip, t);
      if (tr) vol *= alphaFor(tr.role, tr.p, tr.type);
      el.volume = clamp(vol, 0, 1);
      // sound only while actually playing; muted otherwise so a host without an
      // audio device can still decode video frames for the preview
      el.muted = audioBlocked || !state.playing || vol <= 0.001;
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
  await loadFonts();
  // paint once immediately: a paused project must look right even before the
  // first animation frame (and rAF can be throttled on occluded windows)
  try { render(state.playhead); } catch (e) { console.warn('[preview] first paint failed', e); }
  // repaint on every edit so the canvas stays WYSIWYG while paused
  const repaint = () => { if (!state.playing) { try { render(state.playhead); } catch (e) {} } };
  on('change', repaint);
  on('playhead', repaint);
  on('preset', repaint);
  on('beats', repaint);
  on('selection', repaint);
  requestAnimationFrame(tick);
}

// Render the current frame to a data URL at full project resolution
// (used for thumbnails / cover art).
export function frameDataUrl(type = 'image/png', quality = 0.92) {
  render(state.playhead);
  try {
    return canvas.toDataURL(type, quality);
  } catch (e) {
    return null;
  }
}

export { canvas as previewCanvas };

// diagnostics for automated UI checks (?dev=1)
export function debugEls() {
  const out = [];
  for (const [id, el] of els) {
    out.push({
      id,
      tag: el.tagName,
      readyState: el.readyState,
      videoWidth: el.videoWidth,
      videoHeight: el.videoHeight,
      currentTime: Math.round((el.currentTime || 0) * 100) / 100,
      paused: el.paused,
      error: el.error ? el.error.code : null,
      src: String(el.currentSrc || el.src || '').slice(-48)
    });
  }
  return out;
}
