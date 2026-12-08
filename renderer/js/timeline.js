// timeline.js - canvas timeline: ruler, tracks, clips, transitions, interactions
import {
  state, on, emit, getMedia, getClip, getTrack, findClipTrack, clipsSorted,
  clipEnd, timelineDuration, selectClip, clearSelection, selectTransition,
  setPlayhead, splitClipAt, reconcileTrack, pushHistory, setClipProp,
  setTrackProp, compatible, deleteSelection, removeTrack, mergeSelected,
  addClipToTrack, duplicateClip, clearTrack, addTrack, MIN_TRANSITION
} from './store.js';
import { clamp, snapValue, fmtTC, TRANSITION_LIST } from './util.js';

const HEADER_W = 176;
const RULER_H = 30;
const TRACK_GAP = 4;

const scrollEl = document.getElementById('timeline-scroll');
const canvas = document.getElementById('timeline-canvas');
const ctx = canvas.getContext('2d');

// view state
let hover = null;          // {type:'clip'|'edge-l'|'edge-r'|'transition'|'header-mute'|... , id}
let drag = null;           // active drag operation
let dropHint = null;       // {trackId, time} while dragging media from bin
let pan = null;            // middle-button pan {startX, startY, sl, st}
let marquee = null;        // rubber-band selection {x0,y0,x1,y1}
let snapGuides = [];       // times where snapping engaged during a drag
let lastSnap = null;

// hover tooltip
const tooltip = document.createElement('div');
tooltip.id = 'tl-tooltip';
tooltip.classList.add('hidden');
document.body.appendChild(tooltip);

// Tooltips are built with DOM nodes + textContent only: project/media strings are
// untrusted data and must never be parsed as HTML.
function showTooltip(content, x, y) {
  tooltip.replaceChildren(content);
  tooltip.classList.remove('hidden');
  const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
  tooltip.style.left = Math.min(x + 14, window.innerWidth - w - 6) + 'px';
  tooltip.style.top = Math.min(y + 16, window.innerHeight - h - 6) + 'px';
}
function hideTooltip() { tooltip.classList.add('hidden'); }

function tipLine(frag, ...parts) {
  if (frag.childNodes.length) frag.appendChild(document.createElement('br'));
  for (const p of parts) frag.appendChild(typeof p === 'string' ? document.createTextNode(p) : p);
  return frag;
}

// ---------- media token (cached once) ----------
let mediaToken = '';
let mediaTokenRequired = false;
let mediaTokenReady = false;
let mediaTokenPromise = null;
function loadMediaToken() {
  if (!mediaTokenPromise) {
    mediaTokenRequired = !!(window.api && typeof window.api.mediaToken === 'function');
    const p = mediaTokenRequired ? Promise.resolve(window.api.mediaToken()) : Promise.resolve('');
    mediaTokenPromise = p
      .then(t => { mediaToken = t || ''; })
      .catch(() => { mediaToken = ''; })
      .finally(() => { mediaTokenReady = true; });
  }
  return mediaTokenPromise;
}
loadMediaToken();

function withToken(url) {
  if (!url) return url;
  let base = url, params = [];
  const qi = url.indexOf('?');
  if (qi >= 0) {
    base = url.slice(0, qi);
    params = url.slice(qi + 1).split('&').filter(p => p && !/^t=/.test(p));
  }
  if (mediaToken) params.push('t=' + encodeURIComponent(mediaToken));
  return params.length ? base + '?' + params.join('&') : base;
}

const COLORS = {
  bg: '#17181d',
  rulerBg: '#1e1f26',
  rulerLine: '#3a3b44',
  rulerText: '#8a8d96',
  headerBg: '#22232b',
  headerBorder: '#0c0d10',
  trackBg: '#1b1c22',
  trackAlt: '#1e1f26',
  clipVideo: ['#2f6feb', '#2456b8'],
  clipAudio: ['#1f9d55', '#177a41'],
  clipImage: ['#8b5cf6', '#6d43d4'],
  clipBorder: '#0c0d10',
  selBorder: '#ffd166',
  playhead: '#ff4d4f',
  transition: '#ffd166',
  gridLine: '#26272e'
};

// Display names for every transition the exporter/model supports (L-17).
const TRANSITION_NAMES = {
  fade: 'Cross Dissolve', fadeblack: 'Fade to Black',
  wipeleft: 'Wipe Left', wiperight: 'Wipe Right', wipeup: 'Wipe Up', wipedown: 'Wipe Down',
  slideleft: 'Slide Left', slideright: 'Slide Right',
  smoothleft: 'Smooth Left', smoothright: 'Smooth Right',
  circleopen: 'Circle Open', radial: 'Radial', pixelize: 'Pixelize',
  dissolve: 'Dissolve', distance: 'Distance', zoomin: 'Zoom In'
};

function pxPerSec() { return 50 * state.zoom; }
function timeToX(t) { return HEADER_W + t * pxPerSec(); }
function xToTime(x) { return (x - HEADER_W) / pxPerSec(); }

function trackY(track) {
  let y = RULER_H;
  for (const t of state.project.tracks) {
    if (t.id === track.id) return y;
    y += t.height + TRACK_GAP;
  }
  return y;
}
function totalHeight() {
  let h = RULER_H;
  for (const t of state.project.tracks) h += t.height + TRACK_GAP;
  return h + 30;
}

// ---------- sizing ----------
function resize() {
  const dur = Math.max(timelineDuration(), 30);
  const w = Math.max(scrollEl.clientWidth, HEADER_W + (dur + 20) * pxPerSec());
  const h = Math.max(scrollEl.clientHeight, totalHeight());
  if (canvas.width !== Math.ceil(w) || canvas.height !== Math.ceil(h)) {
    canvas.width = Math.ceil(w);
    canvas.height = Math.ceil(h);
  }
}

// ---------- drawing ----------
// Coordinate model: one content/canvas space. The canvas is full-size inside
// #timeline-scroll, so the browser already translates it by -scrollLeft/-scrollTop.
// Content is therefore drawn at absolute coordinates; only the sticky chrome
// (headers at x = sl, ruler at y = st) is positioned from the scroll offsets and
// repainted on scroll.
function draw() {
  resize();
  const p = state.project;
  if (!p) return;
  const sl = scrollEl.scrollLeft, st = scrollEl.scrollTop;

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // track lanes
  let y = RULER_H;
  p.tracks.forEach((track, i) => {
    ctx.fillStyle = i % 2 ? COLORS.trackAlt : COLORS.trackBg;
    ctx.fillRect(HEADER_W, y, canvas.width - HEADER_W, track.height);
    // lane border
    ctx.strokeStyle = '#0c0d10';
    ctx.beginPath();
    ctx.moveTo(HEADER_W, y + track.height + 0.5);
    ctx.lineTo(canvas.width, y + track.height + 0.5);
    ctx.stroke();
    y += track.height + TRACK_GAP;
  });

  // clips
  for (const track of p.tracks) {
    const ty = trackY(track);
    for (const clip of clipsSorted(track)) {
      drawClip(clip, track, ty, sl);
    }
    // transitions
    const clips = clipsSorted(track);
    for (let i = 0; i < clips.length - 1; i++) {
      const a = clips[i], b = clips[i + 1];
      if (a.transition && clipEnd(a) > b.start + 0.02) {
        drawTransition(a, b, ty);
      }
    }
  }

  // snap guides during drags
  for (const g of snapGuides) {
    const gx = timeToX(g);
    if (gx < sl + HEADER_W) continue;
    ctx.save();
    ctx.strokeStyle = '#4dd0e1';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(gx + 0.5, st + RULER_H);
    ctx.lineTo(gx + 0.5, canvas.height);
    ctx.stroke();
    ctx.restore();
  }

  // marquee rubber band (pointer coords are already canvas/content coords)
  if (marquee) {
    const x = Math.min(marquee.x0, marquee.x1), y = Math.min(marquee.y0, marquee.y1);
    const w = Math.abs(marquee.x1 - marquee.x0), h = Math.abs(marquee.y1 - marquee.y0);
    ctx.save();
    ctx.fillStyle = 'rgba(79,140,255,.22)';
    ctx.strokeStyle = '#4f8cff';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    ctx.restore();
  }

  // drop hint
  if (dropHint) {
    const track = getTrack(dropHint.trackId);
    if (track) {
      const ty = trackY(track);
      ctx.save();
      ctx.strokeStyle = '#8ab4ff';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2;
      const x = timeToX(dropHint.time);
      ctx.strokeRect(x + 0.5, ty + 0.5, 3, track.height - 1);
      ctx.restore();
    }
  }

  // ruler (sticky vertically: content-space y = st renders at the viewport top)
  drawRuler(sl, st);
  // headers (sticky horizontally: content-space x = sl renders at viewport x = 0)
  drawHeaders(sl, st);
  // playhead line (full height, below the pinned ruler)
  const phx = timeToX(state.playhead);
  if (phx >= sl + HEADER_W - 1) {
    ctx.strokeStyle = COLORS.playhead;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(phx, st + RULER_H);
    ctx.lineTo(phx, canvas.height);
    ctx.stroke();
  }
  updateInfo();
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function clipColors(clip) {
  const media = getMedia(clip.mediaId);
  if (!media) return [COLORS.clipVideo[0], COLORS.clipVideo[1]];
  if (media.kind === 'image') return COLORS.clipImage;
  if (media.kind === 'audio') return COLORS.clipAudio;
  return COLORS.clipVideo;
}

// ---------- thumbnails (retry capped, transient state kept out of the model) ----------
const THUMB_MAX_ATTEMPTS = 3;
const thumbImgs = new Map();      // mediaId -> HTMLImageElement
const thumbAttempts = new Map();  // mediaId -> attempts made
const thumbFailed = new Set();    // mediaId permanently failed

function ensureThumb(media, clip) {
  if (thumbImgs.has(media.id) || thumbFailed.has(media.id)) return;
  if (mediaTokenRequired && !mediaTokenReady) { loadMediaToken().then(() => draw()); return; }
  const attempts = thumbAttempts.get(media.id) || 0;
  if (attempts >= THUMB_MAX_ATTEMPTS) {
    thumbFailed.add(media.id);
    clip._thumbFailed = true; // transient marker; stripped by serializeProject()
    return;
  }
  thumbAttempts.set(media.id, attempts + 1);
  const img = new Image();
  img.onload = () => { thumbImgs.set(media.id, img); draw(); };
  img.onerror = () => {
    if ((thumbAttempts.get(media.id) || 0) >= THUMB_MAX_ATTEMPTS) {
      thumbFailed.add(media.id);
      clip._thumbFailed = true;
    }
  };
  img.src = withToken(media.thumbUrl);
}

function drawClip(clip, track, ty, sl) {
  const x = timeToX(clip.start);
  const w = clip.duration * pxPerSec();
  const h = track.height - 6;
  const y = ty + 3;
  const headerRight = sl + HEADER_W;
  if (x + w < headerRight || x > sl + canvas.width) return;

  const selected = state.selection.has(clip.id);
  const [c1, c2] = clipColors(clip);
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, c1);
  grad.addColorStop(1, c2);

  ctx.save();
  roundRect(Math.max(x, headerRight + 1), y, w, h, 4);
  ctx.fillStyle = grad;
  ctx.fill();

  // thumbnails: Image objects live in a module cache, never on the clip, so they
  // can never leak into undo snapshots or serialized projects.
  const media = getMedia(clip.mediaId);
  if (media && media.thumbUrl && media.hasVideo) ensureThumb(media, clip);
  const thumb = media ? thumbImgs.get(media.id) : null;
  if (thumb && thumb.complete && x + w > headerRight) {
    ctx.save();
    roundRect(Math.max(x, headerRight + 1), y, w, h, 4);
    ctx.clip();
    const th = Math.min(h, 40);
    const tw = th * (thumb.width / thumb.height);
    for (let tx = x; tx < x + w; tx += tw) {
      ctx.globalAlpha = 0.55;
      ctx.drawImage(thumb, tx, y + (h - th) / 2, tw, th);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  // label
  ctx.fillStyle = '#fff';
  ctx.font = '11px Segoe UI';
  ctx.save();
  ctx.beginPath();
  ctx.rect(Math.max(x, headerRight + 1), y, w, h);
  ctx.clip();
  const label = media ? media.name : 'clip';
  ctx.fillText(label, x + 6, y + 13);
  if (clip.speed !== 1) {
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillText(`×${clip.speed}`, x + 6, y + h - 6);
  }
  if (clip.muted) {
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillText('🔇', x + w - 20, y + 13);
  }
  ctx.restore();

  // border
  ctx.lineWidth = selected ? 2 : 1;
  ctx.strokeStyle = selected ? COLORS.selBorder : COLORS.clipBorder;
  roundRect(Math.max(x, headerRight + 1) + 0.5, y + 0.5, w - 1, h - 1, 4);
  ctx.stroke();

  // trim handles
  if (selected || hover && hover.id === clip.id && (hover.type === 'edge-l' || hover.type === 'edge-r')) {
    ctx.fillStyle = COLORS.selBorder;
    ctx.fillRect(x + 1, y + 2, 4, h - 4);
    ctx.fillRect(x + w - 5, y + 2, 4, h - 4);
  }
  ctx.restore();
}

function drawTransition(a, b, ty) {
  const x0 = timeToX(b.start);
  const x1 = timeToX(clipEnd(a));
  const track = findClipTrack(a.id);
  const h = track.height - 6;
  const y = ty + 3;
  const selected = state.selectedTransition === a.id;
  ctx.save();
  // hatch the overlap zone
  ctx.beginPath();
  ctx.rect(x0, y, x1 - x0, h);
  ctx.clip();
  ctx.fillStyle = selected ? 'rgba(255,209,102,.35)' : 'rgba(255,209,102,.18)';
  ctx.fillRect(x0, y, x1 - x0, h);
  ctx.strokeStyle = 'rgba(255,209,102,.5)';
  ctx.lineWidth = 1;
  for (let x = x0 - h; x < x1; x += 8) {
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + h, y);
    ctx.stroke();
  }
  ctx.restore();
  // diamond icon
  const cx = (x0 + x1) / 2, cy = y + h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = selected ? '#fff' : COLORS.transition;
  ctx.strokeStyle = '#0c0d10';
  ctx.fillRect(-5, -5, 10, 10);
  ctx.strokeRect(-5, -5, 10, 10);
  ctx.restore();
}

function drawRuler(sl, st) {
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, st, canvas.width, RULER_H);
  ctx.strokeStyle = COLORS.headerBorder;
  ctx.beginPath();
  ctx.moveTo(0, RULER_H + st - 0.5);
  ctx.lineTo(canvas.width, RULER_H + st - 0.5);
  ctx.stroke();

  const pps = pxPerSec();
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  let step = steps.find(s => s * pps >= 70) || 3600;
  const t0 = Math.floor(xToTime(sl + HEADER_W) / step) * step;
  const t1 = xToTime(sl + canvas.width);
  ctx.font = '10px Segoe UI';
  for (let t = t0; t <= t1; t += step) {
    const x = timeToX(t);
    ctx.strokeStyle = COLORS.rulerLine;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, st + RULER_H - 8);
    ctx.lineTo(x + 0.5, st + RULER_H);
    ctx.stroke();
    ctx.fillStyle = COLORS.rulerText;
    ctx.fillText(fmtTC(t, state.project.fps).slice(3), x + 3, st + 12);
    // minor ticks
    const minor = step / 5;
    for (let m = 1; m < 5; m++) {
      const mx = timeToX(t + m * minor);
      ctx.beginPath();
      ctx.moveTo(mx + 0.5, st + RULER_H - 4);
      ctx.lineTo(mx + 0.5, st + RULER_H);
      ctx.stroke();
    }
  }
  // playhead handle in ruler
  const phx = timeToX(state.playhead);
  ctx.fillStyle = COLORS.playhead;
  ctx.beginPath();
  ctx.moveTo(phx - 6, st + 2);
  ctx.lineTo(phx + 6, st + 2);
  ctx.lineTo(phx, st + 12);
  ctx.closePath();
  ctx.fill();
}

const headerHitZones = []; // {x,y,w,h,action,trackId}

function drawHeaders(sl, st) {
  headerHitZones.length = 0;
  const hx = sl;                 // header column lives at the current content x = sl
  const hright = sl + HEADER_W;  // its right edge, also the pinned hit boundary
  // column background behind the per-track rows and the gaps between them
  ctx.fillStyle = COLORS.headerBg;
  ctx.fillRect(hx, st, HEADER_W, canvas.height);

  for (const track of state.project.tracks) {
    // absolute content y: the browser's vertical scroll puts it at the right place
    const y = trackY(track);
    const h = track.height;
    ctx.fillStyle = COLORS.headerBg;
    ctx.fillRect(hx, y, HEADER_W, h);
    ctx.strokeStyle = COLORS.headerBorder;
    ctx.beginPath();
    ctx.moveTo(hx, y + h - 0.5);
    ctx.lineTo(hright, y + h - 0.5);
    ctx.stroke();

    // kind icon + name
    ctx.fillStyle = track.kind === 'video' ? '#2f6feb' : '#1f9d55';
    ctx.fillRect(hx + 8, y + 8, 4, h - 16);
    ctx.fillStyle = '#d7dae0';
    ctx.font = '600 12px Segoe UI';
    ctx.fillText(track.name, hx + 18, y + h / 2 + 4);

    // buttons: M L 👁
    const btnY = y + h / 2 - 9;
    const zones = [
      { label: 'M', action: 'mute', on: track.muted },
      { label: 'L', action: 'lock', on: track.locked },
      { label: '👁', action: 'visible', on: track.visible }
    ];
    zones.forEach((z, i) => {
      const bx = hright - 74 + i * 24;
      ctx.fillStyle = z.on ? '#2f6feb' : '#2e303a';
      roundRect(bx, btnY, 20, 18, 3);
      ctx.fill();
      ctx.strokeStyle = '#3a3b44';
      ctx.stroke();
      ctx.fillStyle = z.on ? '#fff' : '#8a8d96';
      ctx.font = '10px Segoe UI';
      ctx.textAlign = 'center';
      ctx.fillText(z.label, bx + 10, btnY + 13);
      ctx.textAlign = 'left';
      headerHitZones.push({ x: bx, y: btnY, w: 20, h: 18, action: z.action, trackId: track.id });
    });
  }

  // pinned ruler corner drawn last so vertically scrolled track rows cannot cover it
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(hx, st, HEADER_W, RULER_H);
  ctx.strokeStyle = COLORS.rulerLine;
  ctx.beginPath();
  ctx.moveTo(hx, RULER_H + st - 0.5);
  ctx.lineTo(hright, RULER_H + st - 0.5);
  ctx.stroke();
  ctx.fillStyle = COLORS.rulerText;
  ctx.font = '10px Segoe UI';
  ctx.fillText('TRACKS', hx + 10, st + 19);

  // pinned right edge of the header column
  ctx.strokeStyle = COLORS.headerBorder;
  ctx.beginPath();
  ctx.moveTo(hright - 0.5, st);
  ctx.lineTo(hright - 0.5, canvas.height);
  ctx.stroke();
}

function updateInfo() {
  const info = document.getElementById('tl-info');
  if (!info) return;
  const n = state.project.tracks.reduce((s, t) => s + t.clips.length, 0);
  info.textContent = `${n} clips · ${fmtTC(timelineDuration(), state.project.fps)}`;
}

// ---------- hit testing ----------
// mx/my are canvas/content coordinates (canvas.getBoundingClientRect() already
// accounts for the browser's scroll translation), so no scroll offset is added here.
function hitTest(mx, my) {
  const p = state.project;
  const sl = scrollEl.scrollLeft, st = scrollEl.scrollTop;
  const headerRight = sl + HEADER_W;
  // header zones (content coords)
  for (const z of headerHitZones) {
    if (mx >= z.x && mx <= z.x + z.w && my >= z.y && my <= z.y + z.h) {
      return { type: 'header', ...z };
    }
  }
  if (mx < headerRight) {
    // header body (right-click menu target) - find track under pointer
    const ty = my;
    for (const track of state.project.tracks) {
      const y0 = trackY(track);
      if (ty >= y0 && ty <= y0 + track.height) return { type: 'header', trackId: track.id, action: null };
    }
    return null;
  }
  const t = xToTime(mx);
  // ruler (sticky at the viewport top: content y = st)
  if (my < st + RULER_H) return { type: 'ruler' };
  // tracks top-to-bottom
  for (const track of p.tracks) {
    const ty = trackY(track);
    const yTop = ty;
    if (my < yTop || my > yTop + track.height) continue;
    // transition zones first
    const clips = clipsSorted(track);
    for (let i = 0; i < clips.length - 1; i++) {
      const a = clips[i], b = clips[i + 1];
      if (a.transition && clipEnd(a) > b.start + 0.02 && t >= b.start && t <= clipEnd(a)) {
        return { type: 'transition', id: a.id, track };
      }
    }
    for (const clip of clips) {
      const x0 = timeToX(clip.start), x1 = timeToX(clipEnd(clip));
      if (t >= xToTime(x0) - 0.001 && t <= xToTime(x1) + 0.001) {
        // L-16: the edge grab zone is min(8px, 25% of the clip width) in time
        // units, so a clip shorter than 16px still has a usable middle body.
        const edgeTime = Math.min(8 / pxPerSec(), clip.duration * 0.25);
        if (t < clip.start + edgeTime) return { type: 'clip', id: clip.id, track, edge: 'l', clip };
        if (t > clipEnd(clip) - edgeTime) return { type: 'clip', id: clip.id, track, edge: 'r', clip };
        return { type: 'clip', id: clip.id, track, edge: null, clip };
      }
    }
    return { type: 'empty', track };
  }
  return null;
}

// ---------- snapping ----------
function snapTargets(excludeClipId) {
  const targets = [0, state.playhead];
  for (const tr of state.project.tracks) {
    for (const c of tr.clips) {
      if (c.id === excludeClipId) continue;
      targets.push(c.start, clipEnd(c));
    }
  }
  return targets;
}
function applySnap(time, excludeClipId) {
  lastSnap = null;
  if (!state.snap) return time;
  const thr = 8 / pxPerSec();
  const snapped = snapValue(time, snapTargets(excludeClipId), thr);
  if (Math.abs(snapped - time) > 1e-6) {
    lastSnap = snapped;
    if (!snapGuides.includes(snapped)) snapGuides.push(snapped);
  }
  return snapped;
}

// ---------- interactions ----------
function captureOrigins(ids) {
  const origins = new Map();
  for (const id of ids) {
    const c = getClip(id);
    if (c) origins.set(id, c.start);
  }
  return origins;
}

canvas.addEventListener('pointerdown', (e) => {
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;

  // middle button: pan the timeline
  if (e.button === 1) {
    e.preventDefault();
    pan = { startX: e.clientX, startY: e.clientY, sl: scrollEl.scrollLeft, st: scrollEl.scrollTop };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (e.button !== 0) return;

  const hit = hitTest(mx, my);
  if (!hit) return;
  canvas.setPointerCapture(e.pointerId);

  if (hit.type === 'header') {
    const track = getTrack(hit.trackId);
    if (hit.action === 'mute') setTrackProp(track.id, 'muted', !track.muted);
    if (hit.action === 'lock') setTrackProp(track.id, 'locked', !track.locked);
    if (hit.action === 'visible') setTrackProp(track.id, 'visible', !track.visible);
    return;
  }

  if (hit.type === 'ruler') {
    drag = { mode: 'scrub' };
    seekFromEvent(e);
    return;
  }

  const time = xToTime(mx);

  if (state.tool === 'razor') {
    if (hit.type === 'clip') {
      const b = splitClipAt(hit.clip, time);
      if (b) setStatus('Clip split');
    } else if (hit.type === 'transition') {
      selectTransition(hit.id);
    }
    return;
  }

  if (hit.type === 'transition') {
    selectTransition(hit.id);
    return;
  }

  if (hit.type === 'clip') {
    const clip = hit.clip;
    if (hit.edge) {
      // trim
      drag = { mode: 'trim', edge: hit.edge, clip, startX: mx, origStart: clip.start, origDur: clip.duration, origIn: clip.inPoint };
      pushHistory();
    } else {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        selectClip(clip.id, true);
      } else if (!state.selection.has(clip.id)) {
        selectClip(clip.id);
      }
      drag = {
        mode: 'move', clip, startX: mx, startY: my,
        // snapshot starts ONCE; every move computes orig + cumulative dt from these
        origins: captureOrigins([...state.selection]),
        moved: false
      };
    }
    return;
  }

  if (hit.type === 'empty') {
    // start rubber-band marquee; a click without movement clears selection
    marquee = { x0: mx, y0: my, x1: mx, y1: my, moved: false, additive: e.shiftKey || e.ctrlKey || e.metaKey };
  }
});

canvas.addEventListener('pointermove', (e) => {
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;

  if (pan) {
    scrollEl.scrollLeft = pan.sl - (e.clientX - pan.startX);
    scrollEl.scrollTop = pan.st - (e.clientY - pan.startY);
    return;
  }

  if (marquee) {
    marquee.x1 = mx; marquee.y1 = my;
    if (Math.abs(mx - marquee.x0) > 4 || Math.abs(my - marquee.y0) > 4) marquee.moved = true;
    draw();
    return;
  }

  if (!drag) {
    // hover cursor + tooltip
    const hit = hitTest(mx, my);
    let cursor = 'default';
    hover = null;
    if (hit) {
      if (hit.type === 'ruler') cursor = 'col-resize';
      else if (hit.type === 'header') cursor = 'pointer';
      else if (hit.type === 'transition') {
        cursor = 'pointer'; hover = { id: hit.id, type: 'transition' };
        const c = getClip(hit.id);
        if (c && c.transition) {
          const frag = document.createDocumentFragment();
          const b = document.createElement('b');
          b.textContent = 'Transition';
          frag.appendChild(b);
          const dur = Number(c.transition.duration);
          tipLine(frag, `${String(c.transition.type)} · ${Number.isFinite(dur) ? dur.toFixed(2) : '0.00'}s`);
          tipLine(frag, 'Right-click to change or delete');
          showTooltip(frag, e.clientX, e.clientY);
        }
      }
      else if (hit.type === 'clip') {
        hover = { id: hit.clip.id, type: hit.edge || 'clip' };
        cursor = state.tool === 'razor' ? 'crosshair' : (hit.edge ? 'col-resize' : 'grab');
        const media = getMedia(hit.clip.mediaId);
        if (media) {
          const c = hit.clip;
          const frag = document.createDocumentFragment();
          const b = document.createElement('b');
          b.textContent = media.name;
          frag.appendChild(b);
          tipLine(frag, `Timeline: ${fmtTC(c.start, state.project.fps)} → ${fmtTC(clipEnd(c), state.project.fps)}`);
          tipLine(frag, `Source: ${fmtTC(c.inPoint, state.project.fps)} → ${fmtTC(c.inPoint + c.duration * c.speed, state.project.fps)}`);
          if (c.speed !== 1) tipLine(frag, `Speed: ×${c.speed}`);
          const hint = document.createElement('i');
          hint.textContent = 'Drag to move · edges to trim · right-click for actions';
          tipLine(frag, hint);
          showTooltip(frag, e.clientX, e.clientY);
        }
      }
    }
    if (!hover) hideTooltip();
    canvas.style.cursor = cursor;
    draw();
    return;
  }

  const time = xToTime(mx);

  if (drag.mode === 'scrub') {
    seekFromEvent(e);
    return;
  }

  if (drag.mode === 'trim') {
    const clip = drag.clip;
    const media = getMedia(clip.mediaId);
    if (drag.edge === 'l') {
      const ns = applySnap(time, clip.id);
      const delta = ns - drag.origStart;
      const maxBack = drag.origDur - 0.1;
      const dd = clamp(delta, -Math.min(drag.origIn, maxBack), maxBack);
      clip.start = drag.origStart + dd;
      clip.duration = drag.origDur - dd;
      clip.inPoint = Math.max(0, drag.origIn + dd * clip.speed);
      if (media) clip.duration = Math.min(clip.duration, (media.duration - clip.inPoint) / clip.speed);
    } else {
      let ne = applySnap(time, clip.id);
      let nd = ne - clip.start;
      if (media) nd = Math.min(nd, (media.duration - clip.inPoint) / clip.speed);
      clip.duration = clamp(nd, 0.1, 1e9);
    }
    const track = findClipTrack(clip.id);
    reconcileTrack(track);
    if (lastSnap == null) snapGuides = [];
    state.dirty = true;
    emit('change');
    return;
  }

  if (drag.mode === 'move') {
    const dx = mx - drag.startX, dy = my - drag.startY;
    if (!drag.moved) {
      // a plain click must not create history or mark the project dirty
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      drag.moved = true;
      pushHistory(); // one entry per gesture, taken before any start changes
    }
    const dt = dx / pxPerSec();
    // horizontal move: always derive from the pointerdown snapshot (never re-read
    // the already-moved clip.start, which compounded the delta before)
    for (const id of drag.origins.keys()) {
      const clip = getClip(id);
      if (!clip) continue;
      const orig = drag.origins.get(id);
      clip.start = Math.max(0, applySnap(orig + dt, clip.id));
    }
    // vertical track move: reuse the same snapshot; the clip object keeps its start
    const hitT = trackAtY(my);
    if (hitT && e.buttons) {
      for (const id of drag.origins.keys()) {
        const clip = getClip(id);
        if (!clip) continue;
        const from = findClipTrack(id);
        if (!from || from.id === hitT.id) continue;
        const media = getMedia(clip.mediaId);
        if (!media || !compatible(hitT, media) || hitT.locked) continue;
        from.clips = from.clips.filter(c => c.id !== id);
        hitT.clips.push(clip);
        reconcileTrack(from);
        reconcileTrack(hitT);
      }
    }
    if (lastSnap == null) snapGuides = [];
    emit('change');
  }
});

function trackAtY(y) {
  let yy = RULER_H;
  for (const t of state.project.tracks) {
    if (y >= yy && y <= yy + t.height) return t;
    yy += t.height + TRACK_GAP;
  }
  return null;
}

canvas.addEventListener('pointerup', (e) => {
  if (pan) {
    pan = null;
    canvas.style.cursor = 'default';
    return;
  }
  if (marquee) {
    if (marquee.moved) {
      // select all clips intersecting the marquee rectangle
      const x0 = Math.min(marquee.x0, marquee.x1), x1 = Math.max(marquee.x0, marquee.x1);
      const y0 = Math.min(marquee.y0, marquee.y1), y1 = Math.max(marquee.y0, marquee.y1);
      const t0 = xToTime(x0), t1 = xToTime(x1);
      const picked = [];
      for (const track of state.project.tracks) {
        const ty = trackY(track);
        if (ty + track.height < y0 || ty > y1) continue;
        for (const clip of track.clips) {
          const cx0 = timeToX(clip.start);
          const cx1 = timeToX(clipEnd(clip));
          if (cx1 >= x0 && cx0 <= x1 && clipEnd(clip) >= t0 && clip.start <= t1) picked.push(clip.id);
        }
      }
      if (!marquee.additive) clearSelection();
      // additive marquee (Shift/Ctrl) must only ADD: selectClip(id, true) toggles,
      // which used to deselect clips that were already selected (M-18).
      for (const id of picked) {
        if (!state.selection.has(id)) selectClip(id, true);
      }
      window.__lastMarquee = { picked: picked.length, x0, x1, y0, y1 };
      setStatus(`${state.selection.size} clip(s) selected`);
    } else if (!marquee.additive) {
      clearSelection();
    }
    marquee = null;
    draw();
    return;
  }
  if (drag) {
    if (drag.mode === 'move' && !drag.moved) {
      // plain click: nothing moved, so no reconcile/history/dirty change
      drag = null;
      snapGuides = [];
      return;
    }
    const tracks = new Set();
    for (const id of [...state.selection]) {
      const t = findClipTrack(id);
      if (t) tracks.add(t);
    }
    tracks.forEach(t => reconcileTrack(t));
    drag = null;
    snapGuides = [];
    emit('change');
  }
});

canvas.addEventListener('dblclick', (e) => {
  const rect = canvas.getBoundingClientRect();
  const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
  if (hit && hit.type === 'transition') selectTransition(hit.id);
});

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
  showTimelineContextMenu(e.clientX, e.clientY, hit);
});

// zoom with ctrl/alt+wheel, horizontal scroll with shift+wheel
scrollEl.addEventListener('wheel', (e) => {
  if (e.shiftKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    scrollEl.scrollLeft += (e.deltaY || e.deltaX);
    return;
  }
  if (!e.ctrlKey && !e.altKey) return;
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const sl0 = scrollEl.scrollLeft;
  const mx = e.clientX - rect.left;       // content coord (already includes sl0)
  const viewportX = mx - sl0;             // pointer x inside the scroll viewport
  const timeAtCursor = xToTime(mx);
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
  state.zoom = clamp(state.zoom * factor, 0.2, 8);
  document.getElementById('tl-zoom').value = state.zoom;
  // keep the cursor time anchored: content under the pointer after the zoom must
  // be timeToX(timeAtCursor), i.e. scrollLeft + viewportX == timeToX(timeAtCursor)
  scrollEl.scrollLeft = Math.max(0, timeToX(timeAtCursor) - viewportX);
  draw();
}, { passive: false });

// ---------- zoom to fit ----------
export function zoomFit() {
  const dur = Math.max(timelineDuration(), 1);
  const avail = scrollEl.clientWidth - HEADER_W - 40;
  state.zoom = clamp(avail / (dur * 50), 0.2, 8);
  document.getElementById('tl-zoom').value = state.zoom;
  scrollEl.scrollLeft = 0;
  draw();
  setStatus('Zoom to fit');
}

// L-10: zoom controls live in app.js but the canvas is owned here.
export function redrawTimeline() { draw(); }

// UI-02: sticky chrome is positioned from scrollLeft/scrollTop, so every scroll
// needs a repaint (rAF-throttled: one paint per frame, not one per event).
let scrollRaf = 0;
function scheduleDraw() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; draw(); });
}

scrollEl.addEventListener('scroll', scheduleDraw);

function seekFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  setPlayhead(Math.max(0, xToTime(mx)));
}

// ---------- drag & drop from media bin ----------
canvas.addEventListener('dragover', (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const track = trackAtY(my);
  if (track && track.kind === 'video' || (track && track.kind === 'audio')) {
    const t = Math.max(0, applySnap(xToTime(mx), null));
    dropHint = { trackId: track.id, time: t };
    draw();
  }
});
canvas.addEventListener('dragleave', () => { dropHint = null; draw(); });
canvas.addEventListener('drop', (e) => {
  e.preventDefault();
  const mediaId = e.dataTransfer.getData('text/novacut-media');
  dropHint = null;
  if (!mediaId) return;
  const rect = canvas.getBoundingClientRect();
  const my = e.clientY - rect.top;
  const track = trackAtY(my);
  if (!track) return;
  const t = Math.max(0, applySnap(xToTime(e.clientX - rect.left), null));
  importDrop(track, mediaId, t);
});

export function importDrop(track, mediaId, time) {
  const media = getMedia(mediaId);
  if (!media) return;
  if (!compatible(track, media)) { setStatus(`Cannot place ${media.kind} on ${track.kind} track`); return; }
  addClipToTrack(track.id, mediaId, time);
  setStatus(`Added "${media.name}" to ${track.name}`);
}

// ---------- context menu ----------
function showTimelineContextMenu(x, y, hit) {
  const menu = document.getElementById('ctxmenu');
  const items = [];
  const selCount = state.selection.size;

  const push = (label, fn, opts = {}) => items.push({ label, fn, ...opts });
  const sep = () => items.push({ sep: true });

  // --- multi-selection actions take priority ---
  if (selCount > 1 && hit && (hit.type === 'clip' || hit.type === 'empty')) {
    push(`Delete ${selCount} clips`, () => deleteSelected(), { danger: true, accel: 'Del' });
    push('Clear selection', () => clearSelection());
    sep();
  }

  if (hit && hit.type === 'clip') {
    const clip = hit.clip;
    push('Split at Playhead', () => { splitClipAt(clip, state.playhead); }, { accel: 'Ctrl+K' });
    push('Merge with Next', () => tryMerge(clip));
    push('Duplicate', () => { const c = duplicateClip(clip.id); if (c) setStatus('Clip duplicated'); });
    sep();
    push('Speed', null, { labelOnly: true });
    push('  Speed ×0.5', () => setClipProp(clip.id, 'speed', 0.5));
    push('  Speed ×1', () => setClipProp(clip.id, 'speed', 1));
    push('  Speed ×2', () => setClipProp(clip.id, 'speed', 2));
    push('  Speed ×4', () => setClipProp(clip.id, 'speed', 4));
    sep();
    push('Add Fade In (1s)', () => setClipProp(clip.id, 'fadeIn', 1));
    push('Add Fade Out (1s)', () => setClipProp(clip.id, 'fadeOut', 1));
    push('Add Title Overlay', () => {
      setClipProp(clip.id, 'title', { on: true, text: clip.title.text || 'Your title', x: state.project.width / 2, y: state.project.height / 2 });
      setStatus('Title added - edit it in the Properties panel');
    });
    sep();
    push(clip.muted ? 'Unmute Clip' : 'Mute Clip', () => setClipProp(clip.id, 'muted', !clip.muted));
    push('Select All on This Track', () => {
      const track = findClipTrack(clip.id);
      clearSelection();
      for (const c of track.clips) selectClip(c.id, true);
    });
    push('Go to Clip Start', () => setPlayhead(clip.start));
    push('Go to Clip End', () => setPlayhead(clipEnd(clip)));
    sep();
    push('Delete', () => { selectClip(clip.id); deleteSelected(); }, { danger: true, accel: 'Del' });
  }

  if (hit && hit.type === 'transition') {
    const c = getClip(hit.id);
    push('Delete Transition', () => { selectTransition(hit.id); deleteSelected(); }, { danger: true });
    sep();
    push('Transition type', null, { labelOnly: true });
    // offer every type the model/exporter supports (L-17), not a hand-picked 8
    for (const t of TRANSITION_LIST) {
      const name = TRANSITION_NAMES[t] || t;
      push(`  ${name}${c && c.transition && c.transition.type === t ? ' ✓' : ''}`, () => setTransition(hit.id, { type: t }));
    }
    sep();
    push('Edit Duration & Type in Properties →', () => { selectTransition(hit.id); });
  }

  if (hit && hit.type === 'empty') {
    push('Select All Clips', () => {
      clearSelection();
      for (const t of state.project.tracks) for (const c of t.clips) selectClip(c.id, true);
    });
    push('Clear Selection', () => clearSelection());
    sep();
    push('Add Video Track', () => addTrackSafe('video'));
    push('Add Audio Track', () => addTrackSafe('audio'));
    sep();
    push('Zoom to Fit', () => zoomFit(), { accel: 'Ctrl+0' });
    push('Go to Start', () => setPlayhead(0), { accel: 'Home' });
    push('Go to End', () => setPlayhead(timelineDuration()), { accel: 'End' });
  }

  if (hit && hit.type === 'ruler') {
    push('Go to Start', () => setPlayhead(0), { accel: 'Home' });
    push('Go to End', () => setPlayhead(timelineDuration()), { accel: 'End' });
    sep();
    push('Zoom to Fit', () => zoomFit(), { accel: 'Ctrl+0' });
  }

  if (hit && hit.type === 'header') {
    const track = getTrack(hit.trackId);
    push('Rename Track…', () => {
      const name = prompt('Track name:', track.name);
      const trimmed = name == null ? '' : name.trim();
      if (!trimmed || trimmed === track.name) return;
      pushHistory();          // snapshot BEFORE the name changes
      track.name = trimmed;
      emit('change');
    });
    push(track.muted ? 'Unmute Track' : 'Mute Track', () => setTrackProp(track.id, 'muted', !track.muted));
    push(track.locked ? 'Unlock Track' : 'Lock Track', () => setTrackProp(track.id, 'locked', !track.locked));
    push(track.visible ? 'Hide Track' : 'Show Track', () => setTrackProp(track.id, 'visible', !track.visible));
    sep();
    push('Clear Track (remove clips)', () => { if (clearTrack(track.id)) setStatus(`Cleared ${track.name}`); else setStatus('Track is already empty'); });
    push('Delete Track', () => deleteTrack(track), { danger: true });
  }

  if (!items.length) { menu.classList.add('hidden'); return; }
  renderCtxMenu(menu, x, y, items);
}

function addTrackSafe(kind) {
  addTrack(kind);
  setStatus(`${kind === 'video' ? 'Video' : 'Audio'} track added`);
}

function tryMerge(clip) {
  const track = findClipTrack(clip.id);
  const clips = clipsSorted(track);
  const idx = clips.indexOf(clip);
  const next = clips[idx + 1];
  if (!next) { setStatus('No clip to the right to merge with'); return; }
  selectClip(clip.id);
  selectClip(next.id, true);
  if (!mergeSelected()) setStatus('Cannot merge: clips must be same media and adjacent');
}

function deleteTrack(track) {
  const name = track.name;
  if (track.clips.length) {
    // deleting a non-empty track also discards its clips: ask first
    if (!confirm(`Delete track "${name}" and its ${track.clips.length} clip(s)?`)) return;
    if (removeTrack(track.id)) setStatus(`Deleted track "${name}"`);
    else setStatus(`Could not delete track "${name}"`);
    return;
  }
  // empty tracks are deletable; fall back to the same history path for store
  // versions that still refuse them
  if (!removeTrack(track.id)) {
    pushHistory();
    state.project.tracks = state.project.tracks.filter(t => t.id !== track.id);
    emit('change');
  }
  setStatus(`Deleted empty track "${name}"`);
}

function deleteSelected() {
  deleteSelection();
}

export function renderCtxMenu(menu, x, y, items) {
  menu.innerHTML = '';
  for (const it of items) {
    if (it.sep) {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      menu.appendChild(s);
      continue;
    }
    if (it.labelOnly) {
      const s = document.createElement('div');
      s.className = 'ctx-label';
      s.textContent = it.label;
      menu.appendChild(s);
      continue;
    }
    const d = document.createElement('div');
    d.className = 'ctx-item' + (it.danger ? ' danger' : '');
    d.innerHTML = `<span>${it.label}</span>${it.accel ? `<span class="accel">${it.accel}</span>` : ''}`;
    d.addEventListener('click', () => { menu.classList.add('hidden'); it.fn(); });
    menu.appendChild(d);
  }
  menu.classList.remove('hidden');
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = Math.min(x, window.innerWidth - mw - 4) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - mh - 4) + 'px';
}

export function hideCtxMenu() {
  document.getElementById('ctxmenu').classList.add('hidden');
}

function setStatus(msg) {
  const el = document.getElementById('status-msg');
  if (el) el.textContent = msg;
}

// ---------- redraw hooks ----------
window.__ncTL = {
  timeToX, trackY, xToTime, HEADER_W, RULER_H, pxPerSec, zoomFit, scrollEl, canvas, hitTest,
  redraw: redrawTimeline,
  getMarquee: () => marquee,
  thumbDebug: () => ({
    tokenReady: mediaTokenReady, tokenRequired: mediaTokenRequired, hasToken: !!mediaToken,
    attempts: [...thumbAttempts], failed: [...thumbFailed], loaded: [...thumbImgs.keys()]
  })
};

// Project serialization with transient renderer-only fields stripped. Thumbnail
// Images are never attached to clips, but the failure marker is; never persist it.
export function serializeProject() {
  return JSON.stringify({
    format: 'novacut-project',
    version: 1,
    project: state.project
  }, (key, value) => (
    key === '_thumbImg' || key === '_thumbPending' || key === '_thumbFailed' ? undefined : value
  ), 2);
}

export function initTimeline() {
  on('change', draw);
  on('selection', draw);
  on('playhead', draw);
  on('media', draw);
  window.addEventListener('resize', draw);
  scrollEl.addEventListener('scroll', () => hideTooltip());
  canvas.addEventListener('pointerleave', () => hideTooltip());
  loadMediaToken().then(() => draw());

  const fitBtn = document.getElementById('tl-fit');
  if (fitBtn) fitBtn.addEventListener('click', () => zoomFit());

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); zoomFit(); }
  });
  draw();
}