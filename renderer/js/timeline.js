// timeline.js - canvas timeline: ruler, tracks, clips, transitions, interactions
import {
  state, on, emit, getMedia, getClip, getTrack, findClipTrack, clipsSorted,
  clipEnd, timelineDuration, selectClip, clearSelection, selectTransition,
  setPlayhead, splitClipAt, reconcileTrack, pushHistory, setClipProp,
  setTrackProp, compatible, deleteSelection, removeTrack, mergeSelected,
  addClipToTrack, duplicateClip, clearTrack, addTrack, MIN_TRANSITION
} from './store.js';
import { clamp, snapValue, fmtTC } from './util.js';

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

function showTooltip(html, x, y) {
  tooltip.innerHTML = html;
  tooltip.classList.remove('hidden');
  const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
  tooltip.style.left = Math.min(x + 14, window.innerWidth - w - 6) + 'px';
  tooltip.style.top = Math.min(y + 16, window.innerHeight - h - 6) + 'px';
}
function hideTooltip() { tooltip.classList.add('hidden'); }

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
function draw() {
  resize();
  const p = state.project;
  if (!p) return;
  const sl = scrollEl.scrollLeft, st = scrollEl.scrollTop;
  const pps = pxPerSec();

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
      drawClip(clip, track, ty, sl, st);
    }
    // transitions
    const clips = clipsSorted(track);
    for (let i = 0; i < clips.length - 1; i++) {
      const a = clips[i], b = clips[i + 1];
      if (a.transition && clipEnd(a) > b.start + 0.02) {
        drawTransition(a, b, ty, sl, st);
      }
    }
  }

  // snap guides during drags
  for (const g of snapGuides) {
    const gx = timeToX(g) - sl;
    if (gx < HEADER_W) continue;
    ctx.save();
    ctx.strokeStyle = '#4dd0e1';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(gx + 0.5, RULER_H - st);
    ctx.lineTo(gx + 0.5, canvas.height);
    ctx.stroke();
    ctx.restore();
  }

  // marquee rubber band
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
      const x = timeToX(dropHint.time) - sl;
      ctx.strokeRect(x + 0.5, ty - st + 0.5, 3, track.height - 1);
      ctx.restore();
    }
  }

  // ruler (pinned vertically)
  drawRuler(sl, st);
  // headers (pinned horizontally)
  drawHeaders(sl, st);
  // playhead line (full height)
  const phx = timeToX(state.playhead) - sl;
  if (phx >= HEADER_W - 1) {
    ctx.strokeStyle = COLORS.playhead;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(phx, RULER_H - st > 0 ? RULER_H - st : 0);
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

function drawClip(clip, track, ty, sl, st) {
  const x = timeToX(clip.start) - sl;
  const w = clip.duration * pxPerSec();
  const h = track.height - 6;
  const y = ty - st + 3;
  if (x + w < HEADER_W || x > canvas.width) return;

  const selected = state.selection.has(clip.id);
  const [c1, c2] = clipColors(clip);
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, c1);
  grad.addColorStop(1, c2);

  ctx.save();
  roundRect(Math.max(x, HEADER_W + 1), y, w, h, 4);
  ctx.fillStyle = grad;
  ctx.fill();

  // thumbnails
  const media = getMedia(clip.mediaId);
  if (media && media.thumbUrl && media.hasVideo && !clip._thumbImg) {
    const img = new Image();
    img.src = media.thumbUrl;
    img.onload = () => { clip._thumbImg = img; draw(); };
    img.onerror = () => { clip._thumbImg = null; };
    clip._thumbPending = true;
  }
  const thumb = clip._thumbImg;
  if (thumb && thumb.complete && x + w > HEADER_W) {
    ctx.save();
    roundRect(Math.max(x, HEADER_W + 1), y, w, h, 4);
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
  ctx.rect(Math.max(x, HEADER_W + 1), y, w, h);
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
  roundRect(Math.max(x, HEADER_W + 1) + 0.5, y + 0.5, w - 1, h - 1, 4);
  ctx.stroke();

  // trim handles
  if (selected || hover && hover.id === clip.id && (hover.type === 'edge-l' || hover.type === 'edge-r')) {
    ctx.fillStyle = COLORS.selBorder;
    ctx.fillRect(x + 1, y + 2, 4, h - 4);
    ctx.fillRect(x + w - 5, y + 2, 4, h - 4);
  }
  ctx.restore();
}

function drawTransition(a, b, ty, sl, st) {
  const x0 = timeToX(b.start) - sl;
  const x1 = timeToX(clipEnd(a)) - sl;
  const track = findClipTrack(a.id);
  const h = track.height - 6;
  const y = ty - st + 3;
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
    const x = timeToX(t) - sl;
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
      const mx = timeToX(t + m * minor) - sl;
      ctx.beginPath();
      ctx.moveTo(mx + 0.5, st + RULER_H - 4);
      ctx.lineTo(mx + 0.5, st + RULER_H);
      ctx.stroke();
    }
  }
  // playhead handle in ruler
  const phx = timeToX(state.playhead) - sl;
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
  ctx.fillStyle = COLORS.headerBg;
  ctx.fillRect(0, st, HEADER_W, canvas.height);
  ctx.strokeStyle = COLORS.headerBorder;
  ctx.beginPath();
  ctx.moveTo(HEADER_W - 0.5, st);
  ctx.lineTo(HEADER_W - 0.5, canvas.height);
  ctx.stroke();

  // ruler corner
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, st, HEADER_W, RULER_H);
  ctx.strokeStyle = COLORS.rulerLine;
  ctx.beginPath();
  ctx.moveTo(0, RULER_H + st - 0.5);
  ctx.lineTo(HEADER_W, RULER_H + st - 0.5);
  ctx.stroke();
  ctx.fillStyle = COLORS.rulerText;
  ctx.font = '10px Segoe UI';
  ctx.fillText('TRACKS', 10, st + 19);

  for (const track of state.project.tracks) {
    const y = trackY(track) - st;
    const h = track.height;
    ctx.fillStyle = COLORS.headerBg;
    ctx.fillRect(0, y, HEADER_W, h);
    ctx.strokeStyle = COLORS.headerBorder;
    ctx.beginPath();
    ctx.moveTo(0, y + h - 0.5);
    ctx.lineTo(HEADER_W, y + h - 0.5);
    ctx.stroke();

    // kind icon + name
    ctx.fillStyle = track.kind === 'video' ? '#2f6feb' : '#1f9d55';
    ctx.fillRect(8, y + 8, 4, h - 16);
    ctx.fillStyle = '#d7dae0';
    ctx.font = '600 12px Segoe UI';
    ctx.fillText(track.name, 18, y + h / 2 + 4);

    // buttons: M L 👁
    const btnY = y + h / 2 - 9;
    const zones = [
      { label: 'M', action: 'mute', on: track.muted },
      { label: 'L', action: 'lock', on: track.locked },
      { label: '👁', action: 'visible', on: track.visible }
    ];
    zones.forEach((z, i) => {
      const bx = HEADER_W - 74 + i * 24;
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
}

function updateInfo() {
  const info = document.getElementById('tl-info');
  if (!info) return;
  const n = state.project.tracks.reduce((s, t) => s + t.clips.length, 0);
  info.textContent = `${n} clips · ${fmtTC(timelineDuration(), state.project.fps)}`;
}

// ---------- hit testing ----------
function hitTest(mx, my) {
  const p = state.project;
  // header zones (screen coords)
  for (const z of headerHitZones) {
    if (mx >= z.x && mx <= z.x + z.w && my >= z.y && my <= z.y + z.h) {
      return { type: 'header', ...z };
    }
  }
  if (mx < HEADER_W) {
    // header body (right-click menu target) - find track under pointer
    const ty = my + scrollEl.scrollTop;
    for (const track of state.project.tracks) {
      const y0 = trackY(track);
      if (ty >= y0 && ty <= y0 + track.height) return { type: 'header', trackId: track.id, action: null };
    }
    return null;
  }
  const t = xToTime(mx + scrollEl.scrollLeft);
  // ruler
  if (my + scrollEl.scrollTop < RULER_H) return { type: 'ruler' };
  // tracks top-to-bottom
  for (const track of p.tracks) {
    const ty = trackY(track);
    const yTop = ty - scrollEl.scrollTop;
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
        const pxEdge = 8 / pxPerSec();
        if (t < clip.start + pxEdge) return { type: 'clip', id: clip.id, track, edge: 'l', clip };
        if (t > clipEnd(clip) - pxEdge) return { type: 'clip', id: clip.id, track, edge: 'r', clip };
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

  const time = xToTime(mx + scrollEl.scrollLeft);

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
        origStart: clip.start, moved: false,
        ids: [...state.selection]
      };
      pushHistory();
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
          showTooltip(`<b>Transition</b><br>${c.transition.type} · ${c.transition.duration.toFixed(2)}s<br>Right-click to change or delete`, e.clientX, e.clientY);
        }
      }
      else if (hit.type === 'clip') {
        hover = { id: hit.clip.id, type: hit.edge || 'clip' };
        cursor = state.tool === 'razor' ? 'crosshair' : (hit.edge ? 'col-resize' : 'grab');
        const media = getMedia(hit.clip.mediaId);
        if (media) {
          const c = hit.clip;
          showTooltip(
            `<b>${media.name}</b><br>` +
            `Timeline: ${fmtTC(c.start, state.project.fps)} → ${fmtTC(clipEnd(c), state.project.fps)}<br>` +
            `Source: ${fmtTC(c.inPoint, state.project.fps)} → ${fmtTC(c.inPoint + c.duration * c.speed, state.project.fps)}` +
            (c.speed !== 1 ? `<br>Speed: ×${c.speed}` : '') +
            `<br><i>Drag to move · edges to trim · right-click for actions</i>`,
            e.clientX, e.clientY);
        }
      }
    }
    if (!hover) hideTooltip();
    canvas.style.cursor = cursor;
    draw();
    return;
  }

  const time = xToTime(mx + scrollEl.scrollLeft);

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
    drag.moved = true;
    const dt = (mx - drag.startX) / pxPerSec();
    // move all selected clips on same track(s)
    const byTrack = {};
    for (const id of drag.ids) {
      const c = getClip(id);
      if (!c) continue;
      const tr = findClipTrack(id);
      (byTrack[tr.id] ||= { track: tr, clips: [] }).clips.push({ clip: c, orig: c.start });
    }
    for (const key in byTrack) {
      const { track, clips } = byTrack[key];
      for (const { clip, orig } of clips) {
        let ns = applySnap(orig + dt, clip.id);
        clip.start = Math.max(0, ns);
      }
      // vertical track change: find track under pointer
      if (e.buttons) {
        const hitT = trackAtY(my + scrollEl.scrollTop);
        const media = getMedia(clips[0].clip.mediaId);
        if (hitT && hitT.id !== track.id && media && compatible(hitT, media) && !hitT.locked) {
          for (const { clip } of clips) {
            track.clips = track.clips.filter(c => c.id !== clip.id);
            hitT.clips.push(clip);
          }
          reconcileTrack(track);
          reconcileTrack(hitT);
        }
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
      const t0 = xToTime(x0 + scrollEl.scrollLeft), t1 = xToTime(x1 + scrollEl.scrollLeft);
      const picked = [];
      for (const track of state.project.tracks) {
        const ty = trackY(track) - scrollEl.scrollTop;
        if (ty + track.height < y0 || ty > y1) continue;
        for (const clip of track.clips) {
          const cx0 = timeToX(clip.start) - scrollEl.scrollLeft;
          const cx1 = timeToX(clipEnd(clip)) - scrollEl.scrollLeft;
          if (cx1 >= x0 && cx0 <= x1 && clipEnd(clip) >= t0 && clip.start <= t1) picked.push(clip.id);
        }
      }
      if (!marquee.additive) clearSelection();
      for (const id of picked) selectClip(id, true);
      window.__lastMarquee = { picked: picked.length, x0, x1, y0, y1 };
      setStatus(`${picked.length} clip(s) selected`);
    } else if (!marquee.additive) {
      clearSelection();
    }
    marquee = null;
    draw();
    return;
  }
  if (drag) {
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
  const mx = e.clientX - rect.left;
  const timeAtCursor = xToTime(mx + scrollEl.scrollLeft);
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
  state.zoom = clamp(state.zoom * factor, 0.2, 8);
  document.getElementById('tl-zoom').value = state.zoom;
  draw();
  // keep cursor time anchored
  scrollEl.scrollLeft = Math.max(0, timeToX(timeAtCursor) - mx);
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

scrollEl.addEventListener('scroll', () => draw());

function seekFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  setPlayhead(Math.max(0, xToTime(mx + scrollEl.scrollLeft)));
}

// ---------- drag & drop from media bin ----------
canvas.addEventListener('dragover', (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const track = trackAtY(my + scrollEl.scrollTop);
  if (track && track.kind === 'video' || (track && track.kind === 'audio')) {
    const t = Math.max(0, applySnap(xToTime(mx + scrollEl.scrollLeft), null));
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
  const track = trackAtY(my + scrollEl.scrollTop);
  if (!track) return;
  const t = Math.max(0, applySnap(xToTime(e.clientX - rect.left + scrollEl.scrollLeft), null));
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
    for (const t of ['fade', 'fadeblack', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'circleopen', 'dissolve']) {
      const name = { fade: 'Cross Dissolve', fadeblack: 'Fade to Black', wipeleft: 'Wipe Left', wiperight: 'Wipe Right', slideleft: 'Slide Left', slideright: 'Slide Right', circleopen: 'Circle Open', dissolve: 'Dissolve' }[t];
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
      if (name && name.trim()) { track.name = name.trim(); pushHistory(); emit('change'); }
    });
    push(track.muted ? 'Unmute Track' : 'Mute Track', () => setTrackProp(track.id, 'muted', !track.muted));
    push(track.locked ? 'Unlock Track' : 'Lock Track', () => setTrackProp(track.id, 'locked', !track.locked));
    push(track.visible ? 'Hide Track' : 'Show Track', () => setTrackProp(track.id, 'visible', !track.visible));
    sep();
    push('Clear Track (remove clips)', () => { if (clearTrack(track.id)) setStatus(`Cleared ${track.name}`); else setStatus('Track is already empty'); });
    push('Delete Track', () => { if (track.clips.length) removeTrackSafe(track.id); else setStatus('Track is not empty - clear it first'); }, { danger: true });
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

function removeTrackSafe(id) {
  removeTrack(id);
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
window.__ncTL = { timeToX, trackY, xToTime, HEADER_W, RULER_H, pxPerSec, zoomFit, scrollEl, canvas, hitTest, getMarquee: () => marquee };

export function initTimeline() {
  on('change', draw);
  on('selection', draw);
  on('playhead', draw);
  on('media', draw);
  window.addEventListener('resize', draw);
  scrollEl.addEventListener('scroll', () => hideTooltip());
  canvas.addEventListener('pointerleave', () => hideTooltip());

  const fitBtn = document.getElementById('tl-fit');
  if (fitBtn) fitBtn.addEventListener('click', () => zoomFit());

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); zoomFit(); }
  });
  draw();
}