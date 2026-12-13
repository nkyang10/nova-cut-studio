// preview.js - canvas playback compositor (WYSIWYG with the exporter)
import { state, on, emit, getMedia, clipEnd, timelineDuration, setPlayhead, getProxyPath, ensureProxy } from './store.js';
import { clamp, rgba, normalizeColor, hexToRgb, FIT_IDS, fitCanvasDisplay, TITLE_ANIM_IDS, fontFor } from './util.js';
// The exporter owns the geometry/font decisions; the preview must resolve
// through the same helpers or WYSIWYG drifts (fitRect = clamped placement).
import { fitRect, captionFontFamily, titleFontFamily } from './exporter.js';
import { safeZonesFor } from './presets.js';
import { wrapSubText, parseEmphasis, hasEmphasis, wrapSubRuns, stripEmphasis, hasWordTimings, sanitizeWordTimings } from './subtitles.js';
// Sprint 9: keyframe motion. resolveTransform() applies the keyframes of a
// clip at the current clip-relative time on top of the static transform;
// without keyframes it returns the static values unchanged.
import { resolveTransform } from './keyframes.js';
// Sprint 10: per-clip color grading preview. previewFilterString() maps
// clip.color onto CSS filter functions for ctx.filter; an empty string means
// "no grading" and callers must not touch ctx.filter. Pack/custom LUTs are
// export-only (canvas cannot load .cube files) - documented in color.js.
import { previewFilterString } from './color.js';
// Sprint 77B (task-132): the S77-A kinetic-typography engine (kinetictext.js
// - READ-ONLY, pure ESM, imports nothing). The ADDITIVE drawClipTitle mirror
// routes KNOWN non-legacy kinetic ids (title.kinetic - the same carrier key
// the exporter's titleFilter routes on) through kineticStateAt(); legacy ids
// + unknown values keep entranceProgress() byte-identically. kinetictext.js
// is the mirror authority: the test suite cross-evaluates its generated
// drawtext expressions against kineticStateAt.
import { KINETIC_ANIMATIONS, KINETIC_LEGACY_IDS, kineticStateAt } from './kinetictext.js';
// Sprint 86B (task-149): the S86-A incremental preview-rendering engine
// (renderer/js/previewcache.js - commit 18a9f5f, READ-ONLY, pure ESM,
// imports NOTHING). preview.js is the EXECUTOR this sprint wires: the engine
// owns the POLICY (cache keys, byte-budgeted LRU, per-edit-kind invalidation,
// stats); the S86B block below is the only preview.js surface it touches.
// The engine's seam contract (its header): time domain = SOURCE time
// (srcT = clip.inPoint + (t - clip.start) * clip.speed), the CLOSED
// COMPOSITE_INPUTS list read off the clip, and the blit contract - a cached
// entry is the UN-ALPHA'D clip layer; time-varying alpha stays per-frame
// blit math and is NEVER baked into a layer.
import { createFrameCache, buildFrameKey } from './previewcache.js';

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

function urlForPath(p) {
  const base = '/__media/' + encodeURIComponent(p);
  return mediaToken ? base + '?t=' + encodeURIComponent(mediaToken) : base;
}
function mediaUrl(m) {
  return urlForPath(m.path);
}

// Sprint 8A (proxy media): video elements may decode a 480p proxy instead of
// the original file. The proxy registry lives in store.js (session-only);
// this module only chooses element sources - the export pipeline never sees
// a proxy path (exporter.js keeps using media.path).

// Recover from media pipeline failures instead of leaving a black frame.
function handleMediaError(el, media) {
  const err = el.error;
  if (!err) return;
  // Sprint 8A: a proxy source that fails to load (stale/deleted cache file)
  // falls back to the original once; the generic handling below covers the
  // original too.
  if (el.dataset && el.dataset.proxySrc && !el.dataset.proxyFallback && media) {
    el.dataset.proxyFallback = '1';
    delete el.dataset.proxySrc;
    try {
      el.src = mediaUrl(media);
    } catch (e) { /* fall through to the generic retry */ }
    return;
  }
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
    if (el.src) return;
    // Sprint 8A: play video media from its 480p proxy when one is already
    // known; the original stays the fallback. ensureProxy() is kicked off on
    // the FIRST preview of the clip (element creation happens on the first
    // frame the clip is active - playing or seeked - so heavy footage starts
    // decoding from the original immediately and swaps to the proxy as soon
    // as it renders; the render loop re-seeks on the following frames).
    const wantsProxy = el.tagName === 'VIDEO' && media.hasVideo && media.kind !== 'image';
    const proxyPath = wantsProxy ? getProxyPath(media.id) : null;
    el.src = proxyPath ? urlForPath(proxyPath) : mediaUrl(media);
    if (proxyPath) el.dataset.proxySrc = proxyPath;
    if (wantsProxy && !proxyPath) {
      ensureProxy(media).then((p) => {
        // only swap the still-cached element, never a regenerated one
        if (p && els.get(media.id) === el && el.dataset.proxySrc !== p && !el.dataset.proxyFallback) {
          el.dataset.proxySrc = p;
          try { el.src = urlForPath(p); } catch (e) { /* keep the original */ }
        }
      });
    }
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
  // Detach from #media-pool and release the decoded buffer: an element left
  // in the DOM keeps its src (and memory) pinned even after the map entry is
  // gone. removeAttribute+load drops the source and frees the decoder.
  try {
    if (el.parentNode) el.parentNode.removeChild(el);
    if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') {
      el.removeAttribute('src');
      el.load();
    }
  } catch (e) {}
}

export function resizeCanvas() {
  const p = state.project;
  if (!p) return;
  if (canvas.width !== p.width || canvas.height !== p.height) {
    canvas.width = p.width;
    canvas.height = p.height;
    fitCanvasBox(); // the bitmap ratio moved -> refit the CSS display box
  }
}

// ---------- display-box fit (aspect-ratio honesty, no stretching) ----------
// The canvas BITMAP rides the project frame 1:1 (resizeCanvas), but the CSS
// box alone cannot be trusted with the ratio: a canvas is a replaced element,
// and when BOTH max-width and max-height are violated - the standing case
// here, the stage being far wider than every project ratio once the 322px
// timeline panel takes its share of the window - Chromium clamps each axis
// INDEPENDENTLY (CSS 2.1 replaced-element sizing) and stretches the frame
// (measured: a 16:9 project displayed at the stage's ~4.5:1 box; every
// portrait format - 9:16 / 1:1 / 4:5 - stretched the same way).
// fitCanvasBox() sets an explicit style width/height from util.js
// fitCanvasDisplay (the pure shrink-only ratio math the suite exercises),
// keeping the max-width/max-height rules as the defensive fallback.
// #preview-stage shrinks to the canvas box and the safe-zone overlay rides
// inset:0, so the whole stack stays aligned at the project ratio. Frame grabs
// (scopesGrabFrame / saveFrame / covers) read the BITMAP (canvas.width/height
// + drawImage source), never this display box, and the exporter never sees
// it: preview-only concern.
function fitCanvasBox() {
  const p = state.project;
  if (!p || !(p.width > 0) || !(p.height > 0)) return;
  const wrap = document.getElementById('preview-wrap');
  if (!wrap) return;
  const cs = getComputedStyle(wrap);
  const num = (v) => parseFloat(v) || 0;
  // The exact fractional content box the max-* rules resolve against: the
  // rect spans border + padding + content (clientWidth is integer-rounded -
  // its slack could feed a sub-pixel distortion back through the clamps).
  const r = wrap.getBoundingClientRect();
  const availW = r.width - num(cs.borderLeftWidth) - num(cs.borderRightWidth) - num(cs.paddingLeft) - num(cs.paddingRight);
  const availH = r.height - num(cs.borderTopWidth) - num(cs.borderBottomWidth) - num(cs.paddingTop) - num(cs.paddingBottom);
  const fit = fitCanvasDisplay(p.width, p.height, availW, availH);
  if (!fit) return;
  canvas.style.width = fit.w + 'px';
  canvas.style.height = fit.h + 'px';
}

// Refit whenever the stage's available box moves. The ResizeObserver on
// #preview-wrap covers window resizes, zoom and any layout-driven change;
// the wrap's own size never depends on the canvas box (flex:1 + overflow
// hidden), so the style write cannot feed back into another observation.
// The window listener is the no-RO fallback.
const wrapForFit = document.getElementById('preview-wrap');
if (typeof ResizeObserver !== 'undefined' && wrapForFit) {
  new ResizeObserver(() => fitCanvasBox()).observe(wrapForFit);
} else {
  window.addEventListener('resize', fitCanvasBox);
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

  // The exporter clamps a transition to the shorter neighbour minus 1 ms and
  // degrades sub-50 ms overlaps to a hard cut; mirror that here so preview
  // alpha and the rendered xfade always agree on overflow/short clips.
  const exportedDur = (a, b) => {
    const maxDur = Math.min(Number(a.duration) || 0, Number(b.duration) || 0) - 0.001;
    const dur = clamp((Number(a.start) || 0) + (Number(a.duration) || 0) - (Number(b.start) || 0), 0, maxDur);
    return dur >= 0.05 ? dur : 0;
  };

  // outgoing half: this clip overlaps the next clip and owns the transition
  const next = clips[idx + 1];
  if (next && clip.transition) {
    const dur = exportedDur(clip, next);
    if (dur > 0 && t >= next.start - 1e-6 && t < clipEnd(clip) - 1e-6) {
      return { role: 'out', p: clamp((t - next.start) / dur, 0, 1), type: clip.transition.type, other: next };
    }
  }

  // incoming half: the previous clip overlaps this one
  const prev = clips[idx - 1];
  if (prev && prev.transition) {
    const dur = exportedDur(prev, clip);
    if (dur > 0 && t >= clip.start - 1e-6 && t < clipEnd(prev) - 1e-6) {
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
      // Chroma key: the clip's background (if any) is painted first, inside the
      // same bottom-up order, so keyed footage lands on top of it exactly like
      // the export's per-clip overlay does.
      paintChromaBackground(clip, alpha);
      paintClip(clip, media, t, alpha, wipe);
      // The export burns drawtext into the clip's own chain before the
      // track-level xfade, so a title belongs to its clip: it composites
      // bottom-track-first, wiped and faded together with the clip.
      drawClipTitle(clip, t, alpha, wipe);
    }
  }
  syncAudio(t);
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

// Wipe/slide clip region for one clip. Shared by paintClip and the clip's
// title so the title wipes with its clip, exactly like the export (the title
// is part of the clip stream before the track-level xfade runs).
function applyWipeClip(wipe, W, H) {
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

// ---------- chroma key preview (Sprint 4) ----------
// The export runs ffmpeg's chromakey at full resolution; the preview
// approximates it here with downsampled offscreen-canvas pixel keying.
// Approach (a) from the sprint brief: key on a shared buffer capped at
// CHROMA_KEY_MAX px on the longest side (1/4 of a 1920px-wide preview), scale
// the keyed frame back up for the destination draw. Benchmarked (pixel-loop
// benchmark, tests/.tmp/chroma-bench.mjs): 0.38ms/frame at 480x270 vs a
// 16.7ms frame budget (1.1ms at 960x540, 4.2ms at full 1920x1080), so the
// quarter-res buffer keeps playback smooth with huge headroom.
// Perf guard: when the previous keying pass exceeded CHROMA_BUDGET_MS the next
// frame is drawn UNKEYED (the guard halves the remembered cost so keying
// retries on the following frame instead of starving forever).
// Known approximations (documented, export stays the reference):
//  - keying runs on the source frame, not the fitted W x H frame; for
//    contain/cover/stretch this is visually identical (fit is a pure scale/
//    crop of the same pixels) and for 'blur' only the foreground is keyed.
//  - the background is painted at the clip's transition/fade alpha, while the
//    export keeps the background opaque under clip opacity/fades.
//  - wipe transitions clip the keyed footage but not the background.
const CHROMA_KEY_MAX = 480;    // longest side of the keying buffer
const CHROMA_BUDGET_MS = 10;   // skip keying when the last pass cost more
let chromaCanvas = null;
let chromaCtx = null;
let chromaLastMs = 0;

function chromaBuffer(w, h) {
  if (!chromaCanvas) {
    chromaCanvas = document.createElement('canvas');
    // willReadFrequently: we getImageData every keyed frame
    chromaCtx = chromaCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!chromaCtx) return null;
  if (chromaCanvas.width !== w || chromaCanvas.height !== h) {
    chromaCanvas.width = w;
    chromaCanvas.height = h;
  }
  return chromaCtx;
}

// Validated view of clip.chroma for the preview, or null when not keyed.
// hexToRgb normalises + falls back to white, so junk can never crash the loop.
function chromaSpecOf(clip) {
  const ch = clip && clip.chroma;
  if (!ch || typeof ch !== 'object' || !ch.on) return null;
  const { r, g, b } = hexToRgb(ch.color);
  const sim = Number.isFinite(Number(ch.similarity)) ? clamp(Number(ch.similarity), 0, 1) : 0.3;
  const blend = Number.isFinite(Number(ch.blend)) ? clamp(Number(ch.blend), 0, 1) : 0.1;
  return { r, g, b, similarity: sim, blend };
}

// ffmpeg-chromakey-flavoured alpha on a raw RGBA buffer: hard key within
// `similarity` (Chebyshev channel distance), soft ramp across `blend`, never
// brightening a pixel's existing alpha.
function keyPixels(data, spec) {
  const { r: kr, g: kg, b: kb, similarity, blend } = spec;
  const sd = similarity * 255;
  const bd = Math.max(1, blend * 255);
  const ramp = sd + bd;
  for (let i = 0; i < data.length; i += 4) {
    const dr = Math.abs(data[i] - kr);
    const dg = Math.abs(data[i + 1] - kg);
    const db = Math.abs(data[i + 2] - kb);
    const d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
    if (d <= sd) {
      data[i + 3] = 0;
    } else if (d < ramp) {
      const a = data[i + 3];
      const na = Math.round(a * (1 - (d - sd) / bd));
      if (na < a) data[i + 3] = na;
    }
  }
}

// Key one video frame into the shared buffer. Returns the keyed canvas, or
// null when keying was skipped (perf guard) or failed (draw the raw frame).
function keyClipFrame(el, vw, vh, spec) {
  if (chromaLastMs > CHROMA_BUDGET_MS) {
    chromaLastMs *= 0.5; // back off, but keep retrying on later frames
    return null;
  }
  const kScale = Math.min(1, CHROMA_KEY_MAX / Math.max(vw, vh, 1));
  const kw = Math.max(2, Math.round(vw * kScale));
  const kh = Math.max(2, Math.round(vh * kScale));
  const cctx = chromaBuffer(kw, kh);
  if (!cctx) return null;
  const t0 = performance.now();
  try {
    cctx.clearRect(0, 0, kw, kh);
    cctx.drawImage(el, 0, 0, kw, kh);
    const img = cctx.getImageData(0, 0, kw, kh);
    keyPixels(img.data, spec);
    cctx.putImageData(img, 0, 0);
  } catch (e) {
    chromaLastMs = CHROMA_BUDGET_MS + 1; // not drawable yet / tainted: back off
    return null;
  }
  chromaLastMs = performance.now() - t0;
  return chromaCanvas;
}

// Paint a keyed clip's background (solid color / image from the library) full
// frame, just under the clip. Mirrors the export's per-clip background input;
// image backgrounds use the clip's fit through the shared fitRect helper
// ('blur' is a foreground treatment, so it degrades to cover here).
function paintChromaBackground(clip, alpha) {
  const ch = clip && clip.chroma;
  if (!ch || typeof ch !== 'object' || !ch.on || !ch.bg || typeof ch.bg !== 'object') return;
  const W = canvas.width, H = canvas.height;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  try {
    if (ch.bg.type === 'color') {
      ctx.fillStyle = normalizeColor(ch.bg.color, '#000000');
      ctx.fillRect(0, 0, W, H);
    } else if (ch.bg.type === 'image' && ch.bg.mediaId) {
      const media = getMedia(ch.bg.mediaId);
      if (media && media.kind === 'image') {
        const el = getEl(media);
        if (el.complete) {
          const iw = el.naturalWidth || media.width || 16;
          const ih = el.naturalHeight || media.height || 9;
          const fit = FIT_IDS.includes(clip.fit) ? clip.fit : 'contain';
          const g = fitRect({ W, H, mw: iw, mh: ih, fit: fit === 'blur' ? 'cover' : fit, scale: 1, tx: 0, ty: 0 });
          ctx.drawImage(el, g.x, g.y, g.dw, g.dh);
        }
      }
    }
  } catch (e) { /* not drawable yet */ }
  ctx.restore();
}

// Draw one clip with the same fit rules the exporter uses.
function paintClip(clip, media, t, alpha, wipe) {
  if (media.kind === 'audio' || !media.hasVideo) return;
  // Sprint 86B (task-149): ADDITIVE preview frame-cache gate - consult the
  // cache BEFORE any decode work; a hit blits the cached offscreen layer and
  // returns. Cache off (only an explicit enabled === false disables - the
  // engine's strict stance) / no session configured / ineligible clip ->
  // false: the flow below is then byte-identical to the pre-S86-B paint
  // path (the byte-stability contract, pinned in tests/ui-wiring).
  if (cachePaintGate(clip, media, t, alpha, wipe)) return;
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
  // Sprint 86B (task-149): the cache-eligible MISS - the gate above armed
  // cacheMissPending for THIS clip; draw the clip layer offscreen (the same
  // draw ops as the legacy path below, minus the per-frame alpha, the wipe
  // region and the blur fill), put it into the engine and blit it. A null
  // layer (chroma perf guard / not drawable) falls through to the legacy
  // draw - the cache never turns a frame into a blank hole, never puts an
  // unkeyed layer as keyed.
  if (cacheMissPending && cacheMissPending.clipId === clip.id) {
    cacheMissPending = null;
    const cacheLayer = cacheBuildLayer(clip, media, el, vw, vh, W, H, t);
    if (cacheLayer) {
      cachePutAndBlit(cacheLayer, clip, media, t, alpha, wipe, W, H);
      return;
    }
  }
  // Sprint 9: keyframed clips animate x/y/scale/rotation - resolve them at
  // the clip-relative time and let the resolved values drive the SAME static
  // placement code below. No keyframes -> the static transform values, i.e.
  // behaviour identical to before Sprint 9. (The blurred fill above stays
  // static by design, mirroring the exporter's blur background.)
  const tf = resolveTransform(clip, t - clip.start);

  ctx.save();
  if (wipe) applyWipeClip(wipe, W, H);
  ctx.globalAlpha = clamp(alpha * clip.opacity, 0, 1);

  // blurred background fill (vertical crops of landscape footage). The
  // exporter's blur background is a plain centred cover crop with no
  // transform, so mirror that exactly (no pan offset here).
  if (fit === 'blur') {
    const fill = Math.max(W / vw, H / vh);
    const bw = vw * fill, bh = vh * fill;
    ctx.save();
    ctx.filter = 'blur(26px) brightness(.9) saturate(.9)';
    ctx.drawImage(el, (W - bw) / 2, (H - bh) / 2, bw, bh);
    ctx.restore();
    ctx.filter = 'none';
  }

  // Same clamped placement the exporter's fitGeometry produces (shared
  // fitRect): cover never letterboxes below the frame and pan offsets are
  // clamped into the visible overflow, so preview cannot drift from export.
  const g = fitRect({ W, H, mw: vw, mh: vh, fit, scale: tf.scale, tx: tf.x, ty: tf.y });

  const px = W / 2 + tf.x, py = H / 2 + tf.y; // rotation pivot (unchanged)
  ctx.translate(px, py);
  if (tf.rotation) ctx.rotate((tf.rotation * Math.PI) / 180);
  if (wipe && !wipe.slideOut && (wipe.type === 'slideleft' || wipe.type === 'slideright')) {
    ctx.translate((wipe.type === 'slideleft' ? (1 - wipe.p) : -(1 - wipe.p)) * W * 0.5, 0);
  }
  // Chroma key: swap the raw frame for the keyed buffer when the clip is keyed
  // (stills are never keyed - the export skips them too). keyClipFrame returns
  // null on the perf guard / failure, which simply draws the raw frame.
  let drawSrc = el;
  const spec = media.kind !== 'image' ? chromaSpecOf(clip) : null;
  if (spec) {
    const keyed = keyClipFrame(el, vw, vh, spec);
    if (keyed) drawSrc = keyed;
  }
  // Sprint 10 (Color Studio): grade the clip draw through ctx.filter. The
  // export runs the color stage on the clip stream AFTER the keyframe/overlay
  // stage and BEFORE title/opacity, so the preview wraps exactly this draw -
  // feature-guarded (ctx.filter is a string on Chromium/Electron canvases)
  // and scoped by the save/restore around it. It does not interact with the
  // keyframe resolve above (the filter rides the resolved placement).
  const colorFilter = typeof ctx.filter === 'string' ? previewFilterString(clip.color) : '';
  if (colorFilter) ctx.filter = colorFilter;
  try {
    ctx.drawImage(drawSrc, g.x - px, g.y - py, g.dw, g.dh);
  } catch (e) { /* not drawable yet */ }
  if (colorFilter) ctx.filter = 'none';
  ctx.restore();
}

// ---------- Sprint 86B (task-149): preview frame cache (the S86-A engine's executor) ----------
// The S86-A engine (previewcache.js - READ-ONLY, pure ESM, imports nothing)
// owns the POLICY: cache keys over (mediaId, source-time slot, frame,
// composite hash), the byte-budgeted deterministic LRU, the per-edit-kind
// invalidation rules and the stats. This block is the EXECUTOR wiring:
//
//   * the clip-paint consults the cache BEFORE the decode work (the gate in
//     paintClip): a HIT blits the cached offscreen layer - no element seek,
//     no keying, no filter work - and returns. A MISS runs the untouched
//     legacy seek path, then draws the clip layer into an offscreen canvas
//     (cacheBuildLayer: the same draw ops as the legacy path, MINUS the
//     per-frame alpha and the wipe region), puts it into the engine and
//     blits it (cachePutAndBlit).
//   * BYTE STABILITY when off: only an explicit enabled === false disables
//     (the engine's strict stance - no fuzzy truthiness). With the cache off
//     (or before the GUI configures the session) cachePaintGate returns
//     false immediately and every clip paints through the untouched legacy
//     path - the pre-S86-B flow, byte for byte (pinned).
//   * THE BLIT CONTRACT (the engine's documented boundary): a cached layer
//     is the UN-ALPHA'D clip layer. Time-varying alpha (fadeIn/fadeOut
//     ramps, transition fades/wipes - alphaFor/transitionProgress) stays
//     per-frame blit math and is NEVER baked into a layer; the fade/
//     transition PARAMETERS still ride the composite hash so editing them
//     invalidates conservatively.
//   * ELIGIBILITY (documented boundaries): keyframed clips stay on the
//     legacy path - resolveTransform() varies with clip-local time and the
//     key cannot disambiguate the keyframe phase (two clips can legitimately
//     share (media, slot, composite) at different local times). Blur-fill
//     clips stay on the legacy path too - their full-frame fill composites
//     at the blit alpha, which layer caching would change. While the chroma
//     perf guard skips keying (keyClipFrame null), the miss does not put -
//     an unkeyed layer is never cached as keyed.
//   * the pixel mirror (cacheLayers) tracks every engine transition: puts
//     store, evictions/invalidations/clears drop (the engine lastResult
//     mirrors the keys); a policy hit whose canvas is missing self-heals
//     through the miss path (the stats may double-count that defensive
//     path - the only honest option without an engine uncount op).
//   * session-only by design (the proxy-registry precedent): the cached
//     pixels never persist; the enabled/budget preferences ride ui-prefs
//     (app.js's S86B section configures the session at boot).

const cacheLayerFormat = 'rgba'; // the size estimator's conservative default
let cacheSession = null;         // createFrameCache(...) - null until the GUI configures
let cacheMissPending = null;     // { clipId } - the gate arms it, the draw path consumes it
const cacheLayers = new Map();   // cache key -> HTMLCanvasElement (the pixel mirror)
const cacheWatches = new Map();  // cache key -> { composite, timing } put-time snapshots
                                 // (the invalidation feed's previousComposite/timing
                                 //  contexts - deep-cloned: the store mutates in place)

// The engine's CLOSED top-level composite list read off the clip verbatim
// (seam item 2): carriers canonicalize open, so new sub-keys ride the hash
// automatically. The alpha inputs (opacity/fadeIn/fadeOut/transition) ride
// the hash for conservative invalidation but NEVER touch the layer pixels.
export function previewCacheCompositeOf(clip) {
  return {
    fit: clip.fit, opacity: clip.opacity, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut,
    speed: clip.speed, transform: clip.transform, keyframes: clip.keyframes,
    color: clip.color, chroma: clip.chroma, title: clip.title, transition: clip.transition
  };
}

// The project fps for the per-call frame override (the key's @fps and the
// slot grid can never drift apart - the engine's buildFrameKey rule). Junk /
// out-of-range -> 0: the gate refuses and the legacy path paints.
function cacheFps() {
  const p = state.project;
  const n = Number(p && p.fps);
  return Number.isFinite(n) && n >= 1 && n <= 240 ? n : 0;
}

// The documented eligibility boundaries (see the block header): time-
// invariant layers only - no keyframes (the transform varies with clip-local
// time), no blur fill (its alpha compositing is blit-time work).
function cacheEligible(clip) {
  if (Array.isArray(clip.keyframes) && clip.keyframes.length > 0) return false;
  const fit = FIT_IDS.includes(clip.fit) ? clip.fit : 'contain';
  return fit !== 'blur';
}

// Blit one cached (or freshly built) layer: the per-frame alpha (fades +
// transitions + clip opacity - the SAME expression the legacy path applies)
// and the wipe region stay blit-time math; the layer itself is alpha-free.
function cacheBlitLayer(layer, alphaTimesOpacity, wipe) {
  const W = canvas.width, H = canvas.height;
  ctx.save();
  if (wipe) applyWipeClip(wipe, W, H);
  ctx.globalAlpha = alphaTimesOpacity;
  try { ctx.drawImage(layer, 0, 0); } catch (e) { /* not drawable yet */ }
  ctx.restore();
}

// The gate: BEFORE any decode work. Returns true when the cached layer was
// blitted (the caller returns), false when the legacy path must paint (the
// gate arms cacheMissPending on an eligible miss). The off path (first
// check) is the byte-stability contract: no session / disabled -> the
// untouched legacy flow, zero engine traffic.
function cachePaintGate(clip, media, t, alpha, wipe) {
  cacheMissPending = null;
  if (!cacheSession || !cacheSession.config.enabled) return false;
  if (!cacheEligible(clip)) return false;
  const W = canvas.width, H = canvas.height;
  if (!W || !H) return false;
  const fps = cacheFps();
  if (!fps) return false;
  const srcT = clip.inPoint + (t - clip.start) * clip.speed;
  const built = buildFrameKey({
    mediaId: media.id, sourceTimeSec: srcT,
    frame: { width: W, height: H, fps },
    composite: previewCacheCompositeOf(clip),
    config: cacheSession.config
  });
  if (!built.key) return false; // junk source time: the legacy path, no stats noise
  const res = cacheSession.get(built.key);
  if (res.hit && res.entry) {
    const layer = cacheLayers.get(res.entry.key);
    if (layer) {
      cacheBlitLayer(layer, clamp(alpha * clip.opacity, 0, 1), wipe);
      return true;
    }
    // policy hit, pixel mirror lost the canvas (defensive self-heal): fall
    // through to the miss path - the re-put restores both mirrors.
  }
  cacheMissPending = { clipId: clip.id };
  return false;
}

// Build the cached layer: the SAME draw ops as the legacy path in paintClip
// above, minus the per-frame alpha, the wipe region, the slide offsets and
// the blur fill (blur-fit clips never reach here - cacheEligible refuses
// them). NO alpha, NO wipe is ever baked in (the engine's blit contract).
// Keep in sync when the legacy draw changes (the S86-B documented duty).
// Returns null when the layer cannot be built (perf guard / not drawable) -
// the caller then falls through to the legacy draw.
function cacheBuildLayer(clip, media, el, vw, vh, W, H, t) {
  const layer = document.createElement('canvas');
  layer.width = W;
  layer.height = H;
  const lctx = layer.getContext('2d');
  if (!lctx) return null;
  const tf = resolveTransform(clip, t - clip.start);
  const fit = FIT_IDS.includes(clip.fit) ? clip.fit : 'contain';
  const g = fitRect({ W, H, mw: vw, mh: vh, fit, scale: tf.scale, tx: tf.x, ty: tf.y });
  const px = W / 2 + tf.x, py = H / 2 + tf.y; // rotation pivot (unchanged)
  // Chroma key: swap the raw frame for the keyed buffer when the clip is keyed
  // (the same shared buffer the legacy path uses). The perf guard's null is
  // a refusal here too: never cache an unkeyed layer as keyed.
  let drawSrc = el;
  const spec = media.kind !== 'image' ? chromaSpecOf(clip) : null;
  if (spec) {
    const keyed = keyClipFrame(el, vw, vh, spec);
    if (!keyed) return null;
    drawSrc = keyed;
  }
  // The color grade wraps exactly this draw (the S10 stance), scoped to the
  // layer context; the filter rides the resolved placement.
  const colorFilter = typeof lctx.filter === 'string' ? previewFilterString(clip.color) : '';
  if (colorFilter) lctx.filter = colorFilter;
  try {
    lctx.save();
    lctx.translate(px, py);
    if (tf.rotation) lctx.rotate((tf.rotation * Math.PI) / 180);
    lctx.drawImage(drawSrc, g.x - px, g.y - py, g.dw, g.dh);
    lctx.restore();
  } catch (e) {
    return null; // not drawable yet -> the legacy path
  }
  if (colorFilter) lctx.filter = 'none';
  return layer;
}

// Put the built layer into the engine + mirror the pixel store + blit. The
// put input carries the SAME key inputs the gate's get built (same frame /
// composite / source time -> same key, the engine's determinism note).
function cachePutAndBlit(layer, clip, media, t, alpha, wipe, W, H) {
  if (!cacheSession || !cacheSession.config.enabled) {
    // defensive: the gate armed this paint while the session was on; a
    // concurrent toggle off mid-paint just shows the layer, no write.
    cacheBlitLayer(layer, clamp(alpha * clip.opacity, 0, 1), wipe);
    return;
  }
  const fps = cacheFps();
  const srcT = clip.inPoint + (t - clip.start) * clip.speed;
  const composite = previewCacheCompositeOf(clip);
  const put = cacheSession.put({
    mediaId: media.id, sourceTimeSec: srcT,
    frame: { width: W, height: H, fps },
    composite, clipId: clip.id, format: cacheLayerFormat
  });
  const lr = cacheSession.state.lastResult;
  if (put.stored && lr && lr.op === 'put') {
    cacheLayers.set(put.key, layer);
    cacheWatches.set(put.key, cacheSnapshotOf(composite, clip));
    if (Array.isArray(lr.evicted)) cacheDropKeys(lr.evicted);
  }
  cacheBlitLayer(layer, clamp(alpha * clip.opacity, 0, 1), wipe);
}

// The put-time watch snapshot for the invalidation feed (app.js's S86B
// section): the composite clone (the previousComposite context) + the timing
// fields the composite list cannot see (start / duration / inPoint - speed
// rides the composite). The store mutates clips IN PLACE, so the snapshot
// must be a clone; junk falls back to null (the feed rides the engine's
// whole-clip fallback - documented).
function cacheSnapshotOf(composite, clip) {
  let clone = null;
  try { clone = structuredClone(composite); } catch (e) {
    try { clone = JSON.parse(JSON.stringify(composite)); } catch (e2) { clone = null; }
  }
  if (clone === null) return null;
  return {
    composite: clone,
    timing: { start: clip.start, duration: clip.duration, inPoint: clip.inPoint, speed: clip.speed }
  };
}

// Drop pixel-mirror + watch entries together (the engine state is the
// authority; the mirrors follow every transition that drops a key).
function cacheDropKeys(keys) {
  for (const k of keys) {
    cacheLayers.delete(k);
    cacheWatches.delete(k);
  }
}

// ---------- the GUI / automation seams (app.js's S86B section drives these) ----------

// (Re)build the session with a fresh normalized config. The engine's stance:
// ONLY an explicit enabled === false disables. A rebuild is a fresh baseline:
// the policy stats restart at zero and the previous layers are released (the
// GUI toggle rides here; budget changes ride previewCacheSetBudgetNow - no
// reset). Returns the engine's own initial warnings.
export function previewCacheConfigure(rawConfig) {
  cacheSession = createFrameCache(rawConfig);
  cacheMissPending = null;
  cacheLayers.clear();
  cacheWatches.clear();
  return { ok: true, warnings: cacheSession.initialWarnings.slice() };
}

export function previewCacheSetBudgetNow(bytes) {
  if (!cacheSession) {
    return { ok: false, budgetBytes: null, evicted: [], warnings: ['No cache session configured yet.'] };
  }
  const r = cacheSession.setBudget(bytes);
  if (r.ok && Array.isArray(r.evicted) && r.evicted.length) cacheDropKeys(r.evicted);
  return { ok: r.ok, budgetBytes: r.budgetBytes, evicted: r.evicted.slice(), warnings: r.warnings.slice() };
}

export function previewCacheClearNow() {
  if (!cacheSession) {
    return { cleared: false, dropped: 0, warnings: ['No cache session configured yet.'] };
  }
  const r = cacheSession.clear();
  if (r.cleared) { cacheLayers.clear(); cacheWatches.clear(); }
  return { cleared: r.cleared, dropped: r.dropped, warnings: r.warnings.slice() };
}

// The invalidation feed's apply seam: plan + apply one editEvent (the engine
// owns the rules) + mirror the pixel drops. An OFF session plans (pure) but
// drops nothing - the mirror stays untouched (byte stability).
export function previewCacheInvalidate(event) {
  if (!cacheSession) {
    return { ok: false, directives: [], dropped: 0, warnings: ['No cache session configured yet.'] };
  }
  const r = cacheSession.invalidate(event);
  if (cacheSession.config.enabled) {
    const lr = cacheSession.state.lastResult;
    if (lr && lr.op === 'invalidate' && Array.isArray(lr.droppedKeys)) cacheDropKeys(lr.droppedKeys);
  }
  return { ok: true, directives: r.directives.slice(), dropped: r.dropped, warnings: r.warnings.slice() };
}

export function previewCacheStats() {
  return cacheSession ? cacheSession.stats() : null;
}

// The config view for the card + the getCacheSession hook (plain, JSON-safe).
export function previewCacheConfigView() {
  if (!cacheSession) return null;
  const c = cacheSession.config;
  return {
    enabled: c.enabled, budgetBytes: c.budgetBytes,
    frame: { width: c.frame.width, height: c.frame.height, fps: c.frame.fps },
    quantumMode: c.quantumMode, quantum: c.quantum
  };
}

// The entry list for the invalidation feed (plain, JSON-safe): the engine
// state IS the last-known-good record of what was cached.
export function previewCacheEntrySnapshot() {
  if (!cacheSession) return [];
  return cacheSession.state.entries.map(e => ({
    key: e.key, clipId: e.clipId, mediaId: e.mediaId, compositeHash: e.compositeHash
  }));
}

// The put-time watch for one key (the feed's previousComposite/timing
// contexts), or null when the watch was dropped with the entry.
export function previewCacheWatchSnapshot(key) {
  const w = cacheWatches.get(key);
  return w ? { composite: w.composite, timing: w.timing } : null;
}

// ---------- text helpers (mirror exporter wrap + styling) ----------
// S77-B (task-132): the additive kinetic mirror gate - the SAME id set the
// exporter's titleFilter() kinetic path routes on (known non-legacy ids;
// legacy ids + unknown values keep entranceProgress() byte-identically).
const KINETIC_MIRROR_IDS = new Set(
  KINETIC_ANIMATIONS.filter(a => !KINETIC_LEGACY_IDS.includes(a.id)).map(a => a.id)
);

// Canvas counterparts of util.js fontFor()'s picks (msyh.ttc / seguiemj.ttf):
// CJK and emoji text must draw with the same faces in preview and export.
const FONT_CJK_FACE = 'Microsoft YaHei';
const FONT_EMOJI_FACE = 'Segoe UI Emoji';
function textFace(text, family) {
  const picked = fontFor(text, { family });
  if (picked.indexOf('msyh') !== -1) return FONT_CJK_FACE;
  if (picked.indexOf('seguiemj') !== -1) return FONT_EMOJI_FACE;
  return family; // 'rounded' | 'ui' - fontString knows the stacks
}

function fontString(size, family, weight = 700) {
  // family is 'rounded'/'ui' or a resolved CJK/emoji face from textFace()
  const face = family === 'rounded' ? `${FONT_TITLE}, ${FONT_UI}, 'Segoe UI', sans-serif`
    : family === 'ui' ? `${FONT_UI}, 'Segoe UI', sans-serif`
    : `${family}, 'Segoe UI', sans-serif`;
  return `${weight} ${Math.max(1, Math.round(size))}px ${face}`;
}

function charsPerLine(W, size) {
  return clamp(Math.floor(W / (Math.max(8, size) * 0.55)), 14, 72);
}

function entranceProgress(anim, t, start, duration) {
  // Mirrors the exporter's animationExprs(): linear ramps (46/70px offsets),
  // plain alpha min(t/e, (d-t)/fadeOut) and no pop alpha boost, so title
  // motion matches the burned-in drawtext expressions exactly.
  const entrance = Math.min(0.8, Math.max(0.22, duration * 0.28));
  const p = clamp((t - start) / entrance, 0, 1);
  const out = clamp((start + duration - t) / Math.min(entrance, duration / 2), 0, 1);
  const alpha = anim === 'none' ? 1 : Math.min(1, Math.min(p, out));
  let dy = 0;
  if (anim === 'pop') dy = 46 * Math.pow(Math.max(0, 1 - p), 2);
  else if (anim === 'slideup') dy = 70 * Math.max(0, 1 - p);
  return { alpha, dy };
}

function drawTextBlock(opts) {
  const { text, x, y, size, color, family, weight, uppercase, align, lines: pre } = opts;
  const raw = uppercase ? String(text).toUpperCase() : String(text);
  // Callers that need the block's metrics (caption bottom anchor) pass lines.
  const lines = Array.isArray(pre) ? pre : wrapSubText(raw, charsPerLine(canvas.width, size)).split('\n');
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

// Word-by-word caption layout for *emphasis* markup. Each line is an array of
// word tokens { text, emphasized } (from subtitles.js wrapSubRuns); tokens are
// measured with ctx.measureText and centred exactly like drawTextBlock, but
// emphasized words paint in the style's highlight colour while normal words
// keep the cue colour - the canvas mirror of the exporter's ASS {\c} overrides.
// Sprint 11A: word-timed cues reuse this layout too - drawSubtitles flags the
// tokens whose karaoke fill has progressed (emphasized: t >= word.start) so
// the active-word highlight rides the same colour path.
// Emoji are ordinary glyphs here: measureText/fillText handle them and the
// wrap counts code points, so nothing can crash the layout.
function drawCaptionRuns(lines, opts) {
  const { x, y, size, color, highlight, family, weight, bg, bgColor, bgOpacity, outline } = opts;
  const lh = size * 1.22;
  ctx.save();
  ctx.font = fontString(size, family, weight);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const spaceW = ctx.measureText(' ').width;
  const widths = lines.map(line => {
    let total = 0;
    for (const tk of line) total += ctx.measureText(tk.text).width;
    return total + spaceW * Math.max(0, line.length - 1);
  });
  // background sticker (same padding as drawTextBlock)
  if (bg) {
    let maxW = 0;
    for (const w of widths) maxW = Math.max(maxW, w);
    const padX = size * 0.42, padY = size * 0.28;
    const bx = x - maxW / 2 - padX;
    const by = y - (lines.length * lh) / 2 - padY;
    ctx.fillStyle = rgba(bgColor || '#FF8FC7', bgOpacity == null ? 0.9 : bgOpacity);
    roundedRect(bx, by, maxW + padX * 2, lines.length * lh + padY * 2, Math.min(size * 0.5, 26));
    ctx.fill();
  }
  lines.forEach((line, i) => {
    const ly = y + (i - (lines.length - 1) / 2) * lh;
    let pen = x - widths[i] / 2;
    for (const tk of line) {
      const w = ctx.measureText(tk.text).width;
      if (outline) {
        ctx.lineWidth = Math.max(2, size / 16);
        ctx.strokeStyle = 'rgba(0,0,0,.55)';
        ctx.lineJoin = 'round';
        ctx.strokeText(tk.text, pen, ly);
      }
      ctx.fillStyle = tk.emphasized ? highlight : color;
      ctx.fillText(tk.text, pen, ly);
      pen += w + spaceW;
    }
  });
  ctx.restore();
}

// Draws one clip's title as part of that clip (called from the bottom-first
// track loop): the export burns drawtext into the clip chain, so the title
// sits above its own clip, below upper tracks, and fades with the clip's
// opacity/transitions.
function drawClipTitle(clip, t, alpha, wipe) {
  const title = clip.title;
  if (!title || !title.on || !title.text) return;
  // S77-B (task-132): ADDITIVE kinetic mirror - a KNOWN non-legacy kinetic id
  // on the title.kinetic carrier key drives kineticStateAt() instead of
  // entranceProgress(); everything else (no field, legacy id, unknown id)
  // keeps the pre-S77-B path byte-identically.
  const kin = typeof title.kinetic === 'string' && KINETIC_MIRROR_IDS.has(title.kinetic)
    ? title.kinetic : null;
  if (kin) {
    drawKineticTitle(clip, title, kin, t, alpha, wipe);
    return;
  }
  const anim = TITLE_ANIM_IDS.includes(title.animation) ? title.animation : 'fade';
  const dur = clipEnd(clip) - clip.start;
  const { alpha: enter, dy } = entranceProgress(anim, t, clip.start, dur);
  const op = Number.isFinite(Number(clip.opacity)) ? clamp(Number(clip.opacity), 0, 1) : 1;
  const total = clamp(enter * alpha * op, 0, 1);
  if (total <= 0.004) return;
  const W = canvas.width;
  ctx.save();
  if (wipe) {
    applyWipeClip(wipe, W, canvas.height);
    if (!wipe.slideOut && (wipe.type === 'slideleft' || wipe.type === 'slideright')) {
      // same slide offset paintClip applies, so the title rides with the clip
      ctx.translate((wipe.type === 'slideleft' ? (1 - wipe.p) : -(1 - wipe.p)) * W * 0.5, 0);
    }
  }
  ctx.globalAlpha = total;
  drawTextBlock({
    text: title.text,
    x: title.x,
    y: title.y + dy,
    size: title.size,
    color: title.color,
    family: textFace(title.text, titleFontFamily(title)),
    weight: 700,
    uppercase: !!title.uppercase,
    bg: !!title.bg,
    bgColor: title.bgColor,
    bgOpacity: title.bgOpacity,
    outline: true
  });
  ctx.restore();
}

// S77-B (task-132): the canvas mirror of the exporter's kinetic title path.
// Every state comes from the engine's kineticStateAt() - the mirror the
// engine guarantees agrees with the generated drawtext expressions (the
// S77-A suite cross-evaluates both). Unit derivation mirrors the exporter's
// kineticTitleFilter(): typewriter reveals a prefix of the WRAPPED text with
// newlines collapsed to spaces (the exporter's literal emit - a 1:1
// character map, so the char counts stay exact), wordstagger lays one
// measured row of words out left-to-right centred, linestagger stacks the
// wrapped lines on the house 1.22 line height. The canvas measures REAL
// text (the engine's honesty note: the exporter side's advance heuristic is
// the documented approximation - the alpha ramps are exact).
function drawKineticTitle(clip, title, kinId, t, alpha, wipe) {
  const dur = clipEnd(clip) - clip.start;
  const local = t - clip.start;
  const spec = { animation: kinId, duration: dur };
  const sizeRaw = Number(title.size);
  const size = Math.max(1, Math.round(Number.isFinite(sizeRaw) && sizeRaw > 0 ? sizeRaw : 64));
  const raw = title.uppercase ? String(title.text).toUpperCase() : String(title.text);
  const op = Number.isFinite(Number(clip.opacity)) ? clamp(Number(clip.opacity), 0, 1) : 1;
  const W = canvas.width, H = canvas.height;
  const family = textFace(raw, titleFontFamily(title));
  const base = {
    color: title.color, family, weight: 700, uppercase: false,
    bg: !!title.bg, bgColor: title.bgColor, bgOpacity: title.bgOpacity, outline: true
  };
  const stateOpts = { fontSize: size, width: W, height: H };
  ctx.save();
  if (wipe) {
    applyWipeClip(wipe, W, H);
    if (!wipe.slideOut && (wipe.type === 'slideleft' || wipe.type === 'slideright')) {
      // same slide offset paintClip applies, so the title rides with the clip
      ctx.translate((wipe.type === 'slideleft' ? (1 - wipe.p) : -(1 - wipe.p)) * W * 0.5, 0);
    }
  }
  if (kinId === 'typewriter') {
    const wrapped = wrapSubText(raw, charsPerLine(W, size));
    const flat = wrapped.replace(/\r/g, '').replace(/\n/g, ' ');
    const st = kineticStateAt(spec, local, { ...stateOpts, charCount: Array.from(flat).length });
    if (st.charCount > 0) {
      ctx.globalAlpha = clamp(st.alpha * alpha * op, 0, 1);
      // lines: pre-split so the reveal is NOT re-wrapped (the export's
      // literal emit is one collapsed line too)
      drawTextBlock({ text: '', lines: [flat.slice(0, st.charCount)], x: title.x, y: title.y, size, ...base });
    }
    ctx.restore();
    return;
  }
  if (kinId === 'wordstagger' || kinId === 'linestagger') {
    const wrapped = wrapSubText(raw, charsPerLine(W, size));
    const units = kinId === 'linestagger'
      ? wrapped.split('\n').filter(l => l.trim())
      : wrapped.split(/\s+/).filter(Boolean);
    const st = kineticStateAt(spec, local, { ...stateOpts, unitCount: units.length });
    const alphas = Array.isArray(st.unitAlphas) ? st.unitAlphas : [];
    if (kinId === 'linestagger') {
      const lh = size * 1.22; // the house line height (drawTextBlock/drawCaptionRuns)
      units.forEach((ln, i) => {
        const a = alphas[i] == null ? 1 : alphas[i];
        if (a * alpha * op <= 0.004) return;
        ctx.globalAlpha = clamp(a * alpha * op, 0, 1);
        drawTextBlock({
          text: ln, x: title.x,
          y: title.y + (i - (units.length - 1) / 2) * lh,
          size, ...base
        });
      });
    } else {
      // one staggered row: measured words + one space gap, centred as a line
      ctx.save();
      ctx.font = fontString(size, family, 700);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const spaceW = ctx.measureText(' ').width;
      const widths = units.map(u => ctx.measureText(u).width);
      const total = widths.reduce((s, w) => s + w, 0) + spaceW * Math.max(0, units.length - 1);
      let pen = title.x - total / 2;
      units.forEach((u, i) => {
        const a = alphas[i] == null ? 1 : alphas[i];
        if (a * alpha * op > 0.004) {
          ctx.globalAlpha = clamp(a * alpha * op, 0, 1);
          drawTextBlock({ text: u, x: pen + widths[i] / 2, y: title.y, size, ...base });
        }
        pen += widths[i] + spaceW;
      });
      ctx.restore();
    }
    ctx.restore();
    return;
  }
  // single kinds: one block, the state's alpha/dx/dy/scale (the motion
  // descriptor's type - alpha/hard/osc - is already baked into the state)
  const st = kineticStateAt(spec, local, stateOpts);
  const total = clamp(st.alpha * alpha * op, 0, 1);
  if (total > 0.004) {
    ctx.globalAlpha = total;
    drawTextBlock({
      text: raw,
      x: title.x + st.dx,
      y: title.y + st.dy,
      size: size * st.scale,
      ...base
    });
  }
  ctx.restore();
}

function drawSubtitles(t) {
  const p = state.project;
  const st = p.subtitleStyle;
  if (!st || !st.on || !p.subtitles || !p.subtitles.length) return;
  const size = Math.max(8, Math.round(st.size || 48));
  // Exporter: Math.max(0, Math.round(num(st.bottom, 60))) - bottom=0 is valid.
  const bn = Number(st.bottom);
  const bottom = Math.max(0, Math.round(Number.isFinite(bn) ? bn : 60));
  const family = captionFontFamily(st);
  const anim = TITLE_ANIM_IDS.includes(st.animation) ? st.animation : 'fade';
  const highlight = normalizeColor(st.highlightColor, '#FF5C93');
  for (const cue of p.subtitles) {
    if (t < cue.start || t >= cue.end) continue;
    const dur = Math.max(0.05, cue.end - cue.start);
    const entrance = Math.min(0.5, Math.max(0.12, dur * 0.25));
    // Linear ramps mirroring the exporter's drawtext alpha/y expressions
    // (48px slideup / 26px pop, no easing, no pop alpha boost).
    const prog = clamp((t - cue.start) / entrance, 0, 1);
    const out = clamp((cue.end - t) / Math.min(entrance, dur / 2), 0, 1);
    const alpha = anim === 'none' ? 1 : Math.min(1, Math.min(prog, out));
    if (alpha <= 0.004) continue;
    let dy = 0;
    if (anim === 'slideup') dy = 48 * Math.max(0, 1 - prog);
    else if (anim === 'pop') dy = 26 * Math.pow(Math.max(0, 1 - prog), 2);
    const upper = !!st.uppercase;
    const raw = upper ? String(cue.text).toUpperCase() : String(cue.text);
    const face = textFace(raw, family);
    const cpl = charsPerLine(canvas.width, size);
    ctx.globalAlpha = clamp(alpha, 0, 1);
    // Sprint 11A: word-timed cues render through the word-run path.
    // PRECEDENCE (documented): the timing highlight WINS over *markup*
    // emphasis - on a cue with valid cue.words the markup colouring is
    // suppressed entirely (word texts are drawn markup-stripped) and each
    // word paints in highlightColor from its start time onward. That is
    // karaoke fill progress at word granularity: it mirrors the ASS \kf
    // export (unfilled = cue colour -> filled = highlight) exactly, so the
    // preview stays WYSIWYG. Before the first word starts every word keeps
    // the cue colour; after the last word the line stays fully filled until
    // the cue ends. Cues WITHOUT words keep the untouched markup/plain
    // paths below.
    const words = hasWordTimings(cue) ? sanitizeWordTimings(cue.words) : null;
    if (words) {
      const runs = words.map(w => {
        const text = stripEmphasis(w.word);
        return { text: upper ? text.toUpperCase() : text, emphasized: t >= w.start };
      });
      const lines = wrapSubRuns(runs, cpl);
      // Same bottom anchor as the emphasis path (H - bottom - block/2).
      const y = canvas.height - bottom - (lines.length * size * 1.22) / 2 + dy;
      drawCaptionRuns(lines, {
        x: canvas.width / 2,
        y,
        size,
        color: st.color || '#ffffff',
        highlight,
        family: face,
        weight: 700,
        bg: !!st.bg,
        bgColor: st.bgColor,
        bgOpacity: st.bgOpacity,
        outline: st.outline !== false
      });
    } else if (hasEmphasis(raw)) {
      // Word-by-word layout: emphasized words keep the style's highlight
      // colour, normal words keep the cue colour (WYSIWYG with the ASS
      // burn-in the exporter produces for marked cues).
      const lines = wrapSubRuns(parseEmphasis(raw), cpl);
      // Anchor the block's BOTTOM at H - bottom like the exporter's
      // baseY = h-bottom-text_h, so 2-3 line captions sit where the export
      // puts them (the old middle anchor floated multi-line text upward).
      const y = canvas.height - bottom - (lines.length * size * 1.22) / 2 + dy;
      drawCaptionRuns(lines, {
        x: canvas.width / 2,
        y,
        size,
        color: st.color || '#ffffff',
        highlight,
        family: face,
        weight: 700,
        bg: !!st.bg,
        bgColor: st.bgColor,
        bgOpacity: st.bgOpacity,
        outline: st.outline !== false
      });
    } else {
      // Plain cue: the classic whole-line block path, unchanged.
      const lines = wrapSubText(raw, cpl).split('\n');
      const y = canvas.height - bottom - (lines.length * size * 1.22) / 2 + dy;
      drawTextBlock({
        text: cue.text,
        lines,
        x: canvas.width / 2,
        y,
        size,
        color: st.color || '#ffffff',
        family: face,
        weight: 700,
        uppercase: upper,
        bg: !!st.bg,
        bgColor: st.bgColor,
        bgOpacity: st.bgOpacity,
        outline: st.outline !== false
      });
    }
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
  const numOr = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
  const bw = Math.max(8, W * clamp(numOr(brand.scale, 0.16), 0.02, 1));
  const bh = Math.max(8, bw * (ih / iw));
  const margin = Math.round(clamp(numOr(brand.margin, 48), 0, Math.min(W, H) / 2));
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
  ctx.globalAlpha = clamp(numOr(brand.opacity, 0.9), 0, 1);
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
  // fit the display box before the first paint: a project that happens to
  // match the canvas attributes (1280x720) never trips the bitmap-change
  // refit in resizeCanvas, and the RO's first callback is async.
  fitCanvasBox();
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
