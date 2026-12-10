// timeline.js - canvas timeline: ruler, tracks, clips, transitions, markers,
// waveforms, beat grid and every pointer interaction.
import {
  state, on, emit, getMedia, getClip, getTrack, findClipTrack, clipsSorted,
  clipEnd, timelineDuration, selectClip, clearSelection, selectTransition,
  setPlayhead, splitClipAt, reconcileTrack, pushHistory, setClipProp,
  setTrackProp, compatible, deleteSelection, removeTrack, mergeSelected,
  addClipToTrack, duplicateClip, clearTrack, addTrack, MIN_TRANSITION,
  setClipFit, setTrackRole, addMarker, removeMarker, rippleDelete, closeGap,
  getProxyPath, getGroupForClip, removeComment
} from './store.js';
import { clamp, snapValue, fmtTC, TRANSITION_LIST, TRANSITION_NAMES, FIT_MODES, FIT_IDS } from './util.js';
import { getSceneData, allSceneData, planSceneMarkers } from './scenes.js';
import { angleBadgeLabel, groupColor, allSwitchPreviews } from './multicam.js';
import { hasKeyframes } from './keyframes.js';
// Sprint 90B (task-153): the S90-A virtual-lane window engine (renderer/js/
// lanemodel.js, commit c6947e3, READ-ONLY - pure ESM, imports scalemodel.js
// only). This file stays the EXECUTOR: below the engine's VIRTUALIZE_THRESHOLD
// the legacy full-render path in paintTimeline() runs byte-identical; at/above
// it the paint consults the engine's laneDrawPlan windows instead of iterating
// every clip. The engine never touches the canvas - decoration stays under
// this file's own LOD ladder (laneClipDetail is parity-pinned against
// lodClipDetail in tests/lanemodel.test.mjs), and the mini-map strip paints
// the engine's pure viewport model.
import {
  laneDrawPlan, shouldVirtualize, miniMapGeometry, miniMapDragTarget,
  timeToMiniMapX
} from './lanemodel.js';

const HEADER_W = 186;
const RULER_H = 34;
const TRACK_GAP = 6;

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
  bg: '#FFF9FC',
  lane: '#FFF7FB',
  laneAlt: '#FFF1F7',
  rulerBg: '#FFFFFF',
  rulerLine: '#FFD3E4',
  // S115 (round 11, absorbs the S43 deferral #1 remainder): was #8A7B93 -
  // the pre-S46 --muted value (3.94:1 on white, below the 4.5:1 text tier the
  // ruler timecodes (10px) + the TRACKS header (9.5px) carry). Rides the S46
  // house pair EXACTLY (#8A7B93 -> #74667C, hue-locked lightness-only, the
  // canvas twin of --nc-text-muted): 5.34:1 on the white ruler band + 4.94:1
  // on the #FFF3F8 zone-glyph buttons. Ratio pin: tests/ui-wiring.test.mjs
  // (S115, the S43/S45/S46 recompute pattern).
  rulerText: '#74667C',
  headerBg: '#FFFFFF',
  headerBorder: '#FFE1EF',
  clipVideo: ['#FFC2E0', '#FF9ACB'],
  clipAudio: ['#B8F0E0', '#7FDCBE'],
  clipImage: ['#DCCBFF', '#BCA2FF'],
  clipText: '#4A3B52',
  // S122 (ink sprint, the S115 ledger residual): was rgba(74,59,82,.72) - the
  // clip badge row (9.5px) measured 3.65:1 on the video light stop (the S115
  // ticket's ground; the real worst ground is the image dark stop #BCA2FF at
  // 2.93:1) - below the 4.5:1 text tier. Hue-locked LIGHTNESS-ONLY variant
  // (the S46/S115 rulerText method): the base rides rgb(74,59,82) ->
  // rgb(19,15,21) - hue 279.1 -> 280.0 (0.9deg, the S46/S51 +/-3deg family
  // lock), saturation 16.3% -> 16.7%, lightness 27.6% -> 7.1% - and the ALPHA
  // stays .72 EXACTLY (the S115 deferral's concern: an alpha change shifts the
  // badge's visual weight - the weight rides, only the lightness moves).
  // Measured on EVERY real ground the badge row paints on (all six clip-
  // gradient stops raw + the pastel-wash composites): worst 5.03:1 on the
  // image dark stop. Ratio pin: tests/ui-wiring.test.mjs (S122, the
  // S43/S45/S46 recompute pattern).
  clipSub: 'rgba(19,15,21,.72)',
  clipBorder: 'rgba(255,255,255,.9)',
  selBorder: '#FF3D7F',
  playhead: '#FF5C93',
  // S122 (ink sprint, the S115 ledger residual): was rgba(142,102,214,.6) - the
  // scene tick measured 2.21:1 on the white ruler band (the S115 ticket's
  // ground; the in-clip tick's real worst ground is the image dark stop
  // #BCA2FF at 1.47:1) - below the WCAG 1.4.11 non-text >= 3:1 tier. Hue-
  // locked LIGHTNESS-ONLY variant (the S46/S115 rulerText method): the base
  // rides rgb(142,102,214) -> rgb(31,15,56) - hue 261.4 -> 263.4 (2.0deg, the
  // S46/S51 +/-3deg family lock), saturation 57.7% EXACT, lightness 62.0% ->
  // 13.9% - and the ALPHA stays .6 exactly (the S45 beat-tick precedent: the
  // same violet family darkened for AA, #CDB4FF -> #3107a3). Measured on the
  // white ruler band + all six clip-gradient stops raw + the wash
  // composites: worst 3.48:1 on the image dark stop. Ratio pin:
  // tests/ui-wiring.test.mjs (S122, the S43/S45/S46 recompute pattern).
  sceneTick: 'rgba(31,15,56,.6)',
  protectedZone: 'rgba(38,166,154,.55)', // S29B: protected-pause stripes (teal - distinct from the dark silence stripes)
  transition: '#FFC94D',
  transitionStroke: '#E0A63A',
  gridLine: '#FFE9F2',
  // S45 (task-83): was #CDB4FF (1.2-1.8:1). The lane-wide grid paints at
  // globalAlpha .5 over the near-white lanes - pure black there still caps at
  // ~3.9:1, so the grid's AA class is WCAG 1.4.11 non-text (>=3:1); #3107a3
  // holds it at every painted surface (same violet family, 256deg vs 260deg).
  // Ratio pins: tests/timeline-lod.test.mjs (S45).
  beat: '#3107a3',
  // S122 (ink sprint, the S115 ledger residual): the marker flag measured
  // 2.23:1 on the white ruler band - below the WCAG 1.4.11 non-text >= 3:1
  // tier. DISPOSITION: DOCUMENTED BRAND DECISION (the roadmap sanctions the
  // design call): #6FB3F2 is the S8 brand sky (multicam.js rides the same
  // value at its sky swatch) - the flag keeps the brand ink rather than
  // drifting the canvas palette. The measured decision rides the code: the
  // flag is a POSITION carrier whose CONTENT rides the label chip (>= 4.5:1
  // after the S122 chip-ink fix, tiers 0-1) + the click target; at tier 2
  // (the flat view) the chip drops by LOD design and the flag is the
  // position carrier alone. The S115 audit classified this as a brand-ink
  // design decision, not polish. Ratio pin: tests/ui-wiring.test.mjs (S122).
  marker: '#6FB3F2',
  comment: '#B06FE0',
  commentInk: '#7C3FB8',
  // S122 (ink sprint, the S115 ledger residual): was rgba(74,59,82,.5) - the
  // keyframe diamond fill measured 2.59:1 on the lane (the S115 ticket's
  // ground; the real worst ground is the video clip top #FFC2E0 at 2.30:1) -
  // below the WCAG 1.4.11 non-text >= 3:1 tier. Rides the SAME derived base as
  // clipSub above (ONE darkened family, two alphas): hue 279.1 -> 280.0
  // (0.9deg lock), lightness-only, and the ALPHA stays .5 exactly. Measured
  // on the lane + laneAlt + every clip-top ground raw + the wash composites:
  // worst 3.23:1 on the image clip top #DCCBFF. Ratio pin:
  // tests/ui-wiring.test.mjs (S122, the S43/S45/S46 recompute pattern).
  kfDim: 'rgba(19,15,21,.5)',
  drop: '#FF5C93',
  // Sprint 39B (task-78): pacing palette - hold shading + one hue per
  // pattern-interrupt suggestion type (the DOM badges in style.css carry the
  // same hues, so the ruler diamonds and the panel chips read as one family).
  // S45 (task-83): the ruler diamond fills measured 2.35-4.18:1 on the white
  // ruler; they now ride the S43 badge inks exactly - one family, AA-safe.
  holdShade: 'rgba(129,140,248,.32)', // soft indigo - distinct from the teal protected / dark silence stripes
  suggZoomIn: '#a0510c',  // = .pacing-badge-zoom-in ink (was #FF8A3D, 2.35:1)
  suggCutIn: '#2f5fc0',   // = .pacing-badge-cut-in ink  (was #5B8DEF, 3.23:1)
  suggBroll: '#1a6b46',   // = .pacing-badge-broll ink   (was #3BA776, 3.01:1)
  suggGraphic: '#6a3fc0'  // = .pacing-badge-graphic ink (was #8E66D6, 4.18:1)
};

// Sprint 39B (task-78): suggestion type -> ruler diamond colour.
const PACING_SUGG_COLORS = {
  'zoom-in': COLORS.suggZoomIn,
  'cut-in': COLORS.suggCutIn,
  'broll': COLORS.suggBroll,
  'graphic': COLORS.suggGraphic
};

function pxPerSec() { return 50 * state.zoom; }
function timeToX(t) { return HEADER_W + t * pxPerSec(); }
function xToTime(x) { return (x - HEADER_W) / pxPerSec(); }

// >>> LOD pure helpers (Sprint 15C / task-35) >>>
// Level-of-detail decisions for painting 1000+ clip timelines. Everything
// between the markers is a PURE function of its inputs - no browser globals,
// no module state, no timers, no module loader calls - so
// tests/timeline-lod.test.mjs can slice this block out, evaluate it, and
// unit-test the threshold matrix and the perf-guard hysteresis hermetically
// (the rest of timeline.js binds browser globals at import time and cannot be
// loaded in Node). Keep the block browser-global-free.

// Threshold constants. Widths are AVERAGE pixels available per visible clip
// rect (pxPerClip); counts are visible clip counts. Every threshold documented.
const LOD = Object.freeze({
  // --- width tiers (avg px per visible clip rect) ---
  TITLE_MIN_W: 24,   // avg width < 24px -> tier 1: title text + fit/speed badges dropped
  THUMB_MIN_W: 8,    // avg width < 8px  -> a thumb tile is a sub-8px sliver; tier 1 drops tiles
  FLAT_MIN_W: 4,     // avg width < 4px  -> tier 2: flat colored rect + thin border only
  KF_KEEP_W: 16,     // tier 2 keeps editing-aid badges (keyframe diamonds, multicam angle
                     // badge) only when avg width >= 16px ("generous")
  // --- aggregate-density escalation (paint cost scales with clip COUNT even when
  //     each rect is wide enough to decorate) ---
  DENSE_TIER1_COUNT: 400,   // visible clips >= 400  -> at least tier 1
  DENSE_TIER2_COUNT: 1500,  // visible clips >= 1500 -> at least tier 2
  DETAIL_ZOOM: 4,           // zoom >= 4: the user is inspecting fine detail; density-only
                            // escalation is suppressed there (width tiers still apply)
  // --- perf guard (paint-time budget, milliseconds) ---
  PAINT_BUDGET_MS: 12,      // a paint slower than this is an "overrun" (~half a 60fps frame)
  DEGRADE_AFTER: 2,         // DEGRADE_AFTER consecutive overruns degrade the tier by one
  RECOVER_FRAMES: 90        // RECOVER_FRAMES consecutive clean paints recover one tier.
                            // Hysteresis: fast to degrade (2 frames), slow to recover (90),
                            // and at most ONE tier per recovery interval - the clean counter
                            // resets on every step, so the tier cannot oscillate.
});

// Base tier from geometry alone (no perf-guard history). Deterministic + pure:
// the same viewport state always yields the same tier, whichever way it was
// reached (zoom, scroll, track layout).
function lodTier({ visibleClipCount = 0, pxPerClip = 0, zoom = 1, decorationFlags = {} } = {}) {
  const count = Number.isFinite(visibleClipCount) ? Math.max(0, Math.floor(visibleClipCount)) : 0;
  if (count === 0) return 0; // nothing painted -> decoration is free
  const avgW = Number.isFinite(pxPerClip) ? Math.max(0, pxPerClip) : 0;
  const z = Number.isFinite(zoom) ? zoom : 1; // junk zoom normalizes to 1: density stays active
  const flags = decorationFlags && typeof decorationFlags === 'object' ? decorationFlags : {};
  // Assume decoration is present unless explicitly flagged off (worst case).
  // decorationFlags is advisory: it tells the decision which decoration layers
  // the view actually carries, so aggregate-density escalation (which exists to
  // bound per-clip decoration cost) can stand down on a bare view.
  const costly = flags.titles !== false || flags.thumbs !== false
    || flags.keyframes !== false || flags.transitions !== false;

  // Width-driven tier. Both the <24px (no title) and <8px (no thumb tiles)
  // cutoffs land in tier 1, which drops title text AND thumbnail tiles; <4px
  // is tier 2 (flat rects). The three cutoffs are the legibility ladder.
  let widthTier = 0;
  if (avgW < LOD.FLAT_MIN_W) widthTier = 2;
  else if (avgW < LOD.THUMB_MIN_W) widthTier = 1;
  else if (avgW < LOD.TITLE_MIN_W) widthTier = 1;

  // Aggregate-density escalation, suppressed on a view with no costly
  // decoration layers or when zoomed in hard (detail viewing).
  let tier = widthTier;
  const densityActive = costly && z < LOD.DETAIL_ZOOM;
  if (densityActive) {
    if (count >= LOD.DENSE_TIER2_COUNT) tier = Math.max(tier, 2);
    else if (count >= LOD.DENSE_TIER1_COUNT) tier = Math.max(tier, 1);
  }
  return tier;
}

// Per-clip decoration allowances for a tier. drawClip consults this; every
// field is transparently true at tier 0, so a small project paints the exact
// same calls as before LOD existed.
function lodClipDetail(tier, pxPerClip = 0) {
  const t = Math.max(0, Math.min(2, Number.isFinite(tier) ? tier | 0 : 0));
  const generous = (Number.isFinite(pxPerClip) ? pxPerClip : 0) >= LOD.KF_KEEP_W;
  return {
    flat: t >= 2,                  // flat fill instead of gradient
    shadow: t <= 1,                // selection drop-shadow only below tier 2
    thumb: t === 0,                // thumbnail / waveform tiles
    title: t === 0,                // title text + fit/speed/mute badges
    stripes: t <= 1,               // Auto Cut silence stripes
    sceneTicks: t <= 1,            // per-clip scene-change ticks
    badge: t <= 1 || generous,     // multicam angle badge (drawClip also needs w >= 24)
    diamonds: t <= 1 || generous,  // keyframe diamonds (tier 2 only when generous)
    handles: t <= 1                // trim handles
  };
}

// Perf-guard initial state. Session-only (module state), never persisted.
function createLodGuard() {
  return { penalty: 0, over: 0, clean: 0 };
}

// Advance the perf-guard hysteresis state machine by one paint sample.
// Fast to degrade: DEGRADE_AFTER consecutive over-budget paints add +1 penalty
// (capped at 2). Slow to recover: RECOVER_FRAMES consecutive clean paints remove
// -1 penalty, at most one step per interval (the clean counter resets on every
// step), and any overrun resets the clean counter - so the effective tier can
// never oscillate. Pure reducer: returns a NEW state, never mutates the input.
function advanceLodGuard(state, paintMs, opts = {}) {
  const s = state && typeof state === 'object' ? state : createLodGuard();
  const budget = Number.isFinite(opts.budgetMs) && opts.budgetMs > 0 ? opts.budgetMs : LOD.PAINT_BUDGET_MS;
  const degradeAfter = Number.isFinite(opts.degradeAfter) && opts.degradeAfter > 0
    ? Math.floor(opts.degradeAfter) : LOD.DEGRADE_AFTER;
  const recoverFrames = Number.isFinite(opts.recoverFrames) && opts.recoverFrames > 0
    ? Math.floor(opts.recoverFrames) : LOD.RECOVER_FRAMES;
  let penalty = Math.max(0, Math.min(2, s.penalty | 0));
  let over = Math.max(0, s.over | 0);
  let clean = Math.max(0, s.clean | 0);

  if (Number.isFinite(paintMs) && paintMs > budget) {
    over += 1;
    clean = 0;
    if (over >= degradeAfter) {
      if (penalty < 2) penalty += 1; // flat (tier 2) is the floor - keep counting, stay capped
      over = 0;
    }
  } else {
    clean += 1;
    over = 0;
    if (penalty > 0 && clean >= recoverFrames) {
      penalty -= 1;
      clean = 0;
    }
  }
  return { penalty, over, clean };
}

// Effective tier = geometry base + guard penalty, clamped to [0, 2].
function lodEffectiveTier(baseTier, guard) {
  const base = Math.max(0, Math.min(2, Number.isFinite(baseTier) ? baseTier | 0 : 0));
  const penalty = guard && Number.isFinite(guard.penalty)
    ? Math.max(0, Math.min(2, guard.penalty | 0)) : 0;
  return Math.max(0, Math.min(2, base + penalty));
}
// <<< LOD pure helpers <<<

export { LOD, lodTier, lodClipDetail, createLodGuard, advanceLodGuard, lodEffectiveTier };

// --- LOD runtime (Sprint 15C) ---
// Session-only perf-guard state + the per-paint LOD snapshot that drawClip and
// drawRuler read. Both are recomputed at the top of every paint; nothing here
// is persisted with the project.
let lodGuardState = createLodGuard();
let lodTierNow = 0;    // effective tier for the paint in progress
let lodPxPerClip = 0;  // avg visible clip-rect width for the paint in progress

// Visible-clip metrics for the current viewport, in content coordinates.
// "Visible" = the clip rect intersects the on-screen timeline region
// [sl + HEADER_W, sl + clientWidth]: the sticky header covers the leftmost
// HEADER_W px of the scroll viewport. pxPerClip is the average ON-SCREEN width
// of the visible clip rects (the "available pixel width" the LOD ladder reads).
// The decoration flags say which layers the view actually carries; they are
// advisory to lodTier (see the pure block). One cheap arithmetic pass per paint;
// getMedia/hasKeyframes only run for clips that survive the viewport cull.
function computeLodMetrics(sl) {
  const viewLeft = sl + HEADER_W;
  const viewRight = sl + scrollEl.clientWidth;
  let count = 0;
  let sumW = 0;
  let thumbs = false, keyframes = false, transitions = false;
  const pps = pxPerSec();
  for (const track of state.project.tracks) {
    for (const clip of track.clips) {
      const x = HEADER_W + clip.start * pps;
      const x1 = x + clip.duration * pps;
      if (x1 < viewLeft || x > viewRight) continue; // fully off-screen: cheapest cull first
      count += 1;
      sumW += Math.min(x1, viewRight) - Math.max(x, viewLeft);
      const media = getMedia(clip.mediaId);
      if (media && ((media.hasVideo && media.thumbUrl) || media.kind === 'audio')) thumbs = true;
      if (hasKeyframes(clip)) keyframes = true;
      if (clip.transition) transitions = true;
    }
  }
  return {
    visibleClipCount: count,
    pxPerClip: count > 0 ? sumW / count : 0,
    decorationFlags: { titles: count > 0, thumbs, keyframes, transitions }
  };
}

// ---------- Sprint 90B (task-153): lane virtualization (ADDITIVE) ----------
// The S90-A engine's consumer side. THE GATE IS THE ENGINE'S PREDICATE:
// shouldVirtualize's >= VIRTUALIZE_THRESHOLD edge is the engine's
// byte-stability boundary (threshold-1 clips keep the untouched full-render
// path below; threshold clips may go windowed) - this file never re-implements
// it. The layout cache keeps the per-paint cost to the engine's own windows:
// the cache builds the engine's layout ONCE per change (sorted refs in the
// store's reconcileTrack order - the same order clipsSorted yields under the
// invariant, same tie-break), and ANY junk clip anywhere drops the whole paint
// back to the legacy full-render path (the engine's documented degradation
// stance: never throw, never window a layout the binary search cannot trust).
// The legacy path below (computeLodMetrics + the full iterate) is what runs
// when the gate says no - byte-identical, pin for pin.
let laneLayoutCache = null; // { project, tracks: [{ sorted }], nClips, layout }
on('change', () => { laneLayoutCache = null; }); // the store's change path invalidates

function laneClipsValid(track) {
  // the engine's normalizeLayout validity rule (finite start >= 0, finite
  // duration > 0, object clips) - checked STRICTER here (numbers only, no
  // numeric strings) so a mismatch can never window a layout the engine
  // would have silently shrunk
  if (!track || !Array.isArray(track.clips)) return false;
  for (const c of track.clips) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
    const s = Number(c.start), d = Number(c.duration);
    if (!Number.isFinite(s) || s < 0 || !Number.isFinite(d) || d <= 0) return false;
  }
  return true;
}

function laneBuildCache(p) {
  if (!p || !Array.isArray(p.tracks)) return null;
  const tracks = [];
  let nClips = 0;
  for (const track of p.tracks) {
    if (!laneClipsValid(track)) return null; // junk anywhere -> legacy path (documented)
    const sorted = [...track.clips].sort((a, b) => (a.start - b.start)
      || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0)); // the clipsSorted tie-break
    nClips += sorted.length;
    tracks.push({ sorted });
  }
  // the engine reads start/duration off the live clip refs (read-only); the
  // layout itself is O(tracks) objects - the per-track refs ride the cache
  const layout = p.tracks.map((track, i) => ({
    id: track.id, kind: track.kind, height: track.height, clips: tracks[i].sorted
  }));
  return { project: p, tracks, nClips, layout };
}

// lanePlanForPaint(p, sl) -> the engine's frozen draw plan, or null (the
// legacy full-render path runs). One engine call per paint (laneDrawPlan is
// the documented seam: windows + tier + detail + metrics). decorationFlags
// ride the engine's worst-case default - at extreme N the conservative
// density escalation is the documented stance (the executor passes the real
// flags when it has them; the legacy path keeps its own real-flag metrics).
function lanePlanForPaint(p, sl) {
  if (!laneLayoutCache || laneLayoutCache.project !== p) laneLayoutCache = laneBuildCache(p);
  const cache = laneLayoutCache;
  if (!cache) return null;
  if (!shouldVirtualize(cache.nClips).virtualize) return null; // below the pinned threshold: legacy path
  return laneDrawPlan(cache.layout, {
    scrollX: sl, zoom: state.zoom, viewportWidth: scrollEl.clientWidth
  });
}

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
  return h + 34;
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
// Paint entry point (Sprint 15C): times the paint and feeds the session perf
// guard. The guard degrades the LOD tier by one when paints keep exceeding the
// budget and recovers slowly (hysteresis - see advanceLodGuard in the pure
// block). Every repaint path (event hooks, scheduleDraw, redrawTimeline) goes
// through here, so app.js needs no timing wiring.
function draw() {
  const t0 = performance.now();
  paintTimeline();
  lodGuardState = advanceLodGuard(lodGuardState, performance.now() - t0);
}

function paintTimeline() {
  resize();
  const p = state.project;
  if (!p) return;
  const sl = scrollEl.scrollLeft, st = scrollEl.scrollTop;

  // Sprint 90B (task-153): the virtualization decision (ADDITIVE around the
  // legacy path - lanePlanForPaint's gate is the engine's predicate; null =
  // the legacy full-render path runs byte-identical).
  const lanePlan = lanePlanForPaint(p, sl);

  // LOD decision (Sprint 15C): pick this paint's detail tier from the visible
  // clip geometry, folded with the session perf-guard penalty. drawClip and
  // drawRuler read lodTierNow/lodPxPerClip below.
  if (lanePlan) {
    // Sprint 90B: the engine's window metrics (O(log n + visible), not the
    // O(n) scan) folded with the SAME session guard - the hysteresis is
    // shared, the tier decision rides the engine's mirror of this ladder.
    lodPxPerClip = lanePlan.metrics.pxPerClip;
    lodTierNow = lodEffectiveTier(lanePlan.tier, lodGuardState);
  } else {
    const lodMetrics = computeLodMetrics(sl);
    lodPxPerClip = lodMetrics.pxPerClip;
    lodTierNow = lodEffectiveTier(lodTier({
      visibleClipCount: lodMetrics.visibleClipCount,
      pxPerClip: lodMetrics.pxPerClip,
      zoom: state.zoom,
      decorationFlags: lodMetrics.decorationFlags
    }), lodGuardState);
  }

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // track lanes
  let y = RULER_H;
  p.tracks.forEach((track, i) => {
    ctx.fillStyle = i % 2 ? COLORS.laneAlt : COLORS.lane;
    ctx.fillRect(HEADER_W, y, canvas.width - HEADER_W, track.height);
    ctx.strokeStyle = COLORS.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(HEADER_W, y + track.height + 0.5);
    ctx.lineTo(canvas.width, y + track.height + 0.5);
    ctx.stroke();
    y += track.height + TRACK_GAP;
  });

  // beat grid
  if (state.showBeats && state.beats && state.beats.beats && state.beats.beats.length) {
    ctx.save();
    ctx.strokeStyle = COLORS.beat;
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([2, 5]);
    ctx.lineWidth = 1;
    const beats = state.beats.beats;
    const t0 = xToTime(sl + HEADER_W), t1 = xToTime(sl + canvas.width);
    for (const b of beats) {
      if (b < t0 - 1 || b > t1 + 1) continue;
      const bx = timeToX(b);
      ctx.beginPath();
      ctx.moveTo(bx + 0.5, st + RULER_H);
      ctx.lineTo(bx + 0.5, canvas.height);
      ctx.stroke();
    }
    ctx.restore();
  }

  // clips
  if (lanePlan) {
    // Sprint 90B (task-153): the windowed visit - the engine's per-track
    // index windows replace the full iterate (O(log n + visible) per track).
    // Window indices ride the cache's sorted refs (the store's reconcileTrack
    // order - the same order clipsSorted yields under the invariant), and
    // drawClip's own viewport cull stays the safety net. Transitions ride the
    // windowed adjacent pairs (the legacy pair pass, window-bounded; the
    // engine's CULL_MARGIN_PX band covers the window edges - the documented
    // degradation stance, never a throw).
    for (const w of lanePlan.windows) {
      const track = p.tracks[w.trackIndex];
      if (!track || !laneLayoutCache) continue;
      const ty = trackY(track);
      const sorted = laneLayoutCache.tracks[w.trackIndex].sorted;
      for (let ci = w.startIdx; ci < w.endIdx; ci++) {
        drawClip(sorted[ci], track, ty, sl);
      }
      for (let ci = w.startIdx; ci < w.endIdx; ci++) {
        const a = sorted[ci], b = sorted[ci + 1];
        if (b && a.transition && clipEnd(a) > b.start + 0.02) {
          drawTransition(a, b, ty);
        }
      }
    }
  } else {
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
  }

  // markers (vertical guides)
  for (const marker of state.project.markers || []) {
    const mx = timeToX(marker.time);
    if (mx < sl + HEADER_W - 1 || mx > sl + canvas.width) continue;
    ctx.save();
    ctx.strokeStyle = COLORS.marker;
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([4, 6]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(mx + 0.5, st + RULER_H);
    ctx.lineTo(mx + 0.5, canvas.height);
    ctx.stroke();
    ctx.restore();
  }

  // snap guides during drags (cyan, matching the README)
  for (const g of snapGuides) {
    const gx = timeToX(g);
    if (gx < sl + HEADER_W) continue;
    ctx.save();
    ctx.strokeStyle = '#2FC7D9';
    ctx.globalAlpha = 0.85;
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
    const x = Math.min(marquee.x0, marquee.x1), y0 = Math.min(marquee.y0, marquee.y1);
    const w = Math.abs(marquee.x1 - marquee.x0), h = Math.abs(marquee.y1 - marquee.y0);
    ctx.save();
    ctx.fillStyle = 'rgba(255,143,199,.16)';
    ctx.strokeStyle = COLORS.playhead;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.fillRect(x, y0, w, h);
    ctx.strokeRect(x + 0.5, y0 + 0.5, w, h);
    ctx.restore();
  }

  // drop hint
  if (dropHint) {
    const track = getTrack(dropHint.trackId);
    if (track) {
      const ty = trackY(track);
      ctx.save();
      ctx.strokeStyle = COLORS.drop;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2.5;
      const x = timeToX(dropHint.time);
      ctx.strokeRect(x + 0.5, ty + 2.5, 3, track.height - 5);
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
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(phx, st + RULER_H);
    ctx.lineTo(phx, canvas.height);
    ctx.stroke();
  }
  updateInfo();
  // Sprint 90B (task-153): the mini-map strip rides the same paint (the house
  // cadence - rAF-throttled scroll repaints + state-change repaints; never
  // its own loop).
  drawMiniMap(sl);
}

function roundRect(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function clipColors(clip) {
  const media = getMedia(clip.mediaId);
  if (!media) return COLORS.clipVideo;
  if (media.kind === 'image') return COLORS.clipImage;
  if (media.kind === 'audio') return COLORS.clipAudio;
  return COLORS.clipVideo;
}

// ---------- thumbnails & waveforms (capped retries, cache never in the model) ----------
const THUMB_MAX_ATTEMPTS = 3;
const thumbImgs = new Map();      // mediaId -> HTMLImageElement
const thumbAttempts = new Map();  // mediaId -> attempts made
const thumbFailed = new Set();    // mediaId permanently failed
const waveImgs = new Map();       // mediaId -> HTMLImageElement
const waveRequested = new Set();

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

// ffmpeg renders a waveform picture once per audio media; it is cached in
// userData/waves and served through the same token-protected media route.
function ensureWaveform(media) {
  if (waveImgs.has(media.id) || waveRequested.has(media.id)) return;
  if (!window.api || typeof window.api.waveform !== 'function') return;
  waveRequested.add(media.id);
  window.api.waveform(media.path, media.id)
    .then((outPath) => {
      if (!outPath) return;
      const img = new Image();
      img.onload = () => { waveImgs.set(media.id, img); draw(); };
      img.src = withToken('/__media/' + encodeURIComponent(outPath));
    })
    .catch(() => {});
}

// Proxy thumbs (Sprint 8A): video media that never got an import-time
// thumbnail (app.js generateThumb failed, or the thumbs file was cleaned) get
// one from their 480p proxy once the proxy exists - a much cheaper decode
// than the original. The media:thumb IPC confines only outPath (userData), so
// the proxy (which lives inside userData/proxies) is an accepted src; nothing
// about the confinement or the src policy changes. Tried once per media;
// skipped entirely until the proxy registry has a path for it.
const proxyThumbTried = new Set();
function ensureProxyThumb(media) {
  if (!media || !media.hasVideo || media.kind === 'image') return;
  if (media.thumbUrl || thumbFailed.has(media.id) || proxyThumbTried.has(media.id)) return;
  if (!window.api || typeof window.api.thumb !== 'function' || typeof window.api.userData !== 'function') return;
  const proxyPath = getProxyPath(media.id);
  if (!proxyPath) return; // not ready yet; the draw loop retries on later frames
  proxyThumbTried.add(media.id);
  (async () => {
    try {
      const ud = String(await window.api.userData()).replace(/[\\/]+$/, '');
      // sanitize like main.js media:waveform: the id may come from a crafted
      // project file; only [A-Za-z0-9_-] ever reaches the filename
      const safeId = String(media.id).replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 80) || 'media';
      const outPath = ud + '/thumbs/' + safeId + '-proxy.jpg';
      const t = Math.min(1, (Number(media.duration) || 1) * 0.25);
      const ok = await window.api.thumb(proxyPath, t, outPath);
      if (ok) {
        media.thumbUrl = '/__media/' + encodeURIComponent(outPath);
        emit('media');
        draw();
      }
    } catch (e) { /* thumbnails are optional */ }
  })();
}

// Keyframe diamond geometry (Sprint 9B), shared by drawClip and hitTest so
// the painted diamond and its click target can never drift apart. One diamond
// per UNIQUE time (presets emit keys of several props at the same t - stacked
// diamonds would just read as one); times closer than 3px merge too. Tiny
// clips get a smaller diamond and every centre clamps inside the clip rect so
// the edge stays usable. Empty pos = the clip has no keyframes (zero
// regression: nothing is drawn or hit-tested).
function kfDiamondLayout(clip, x, w, y) {
  const half = w < 26 ? 3 : 4;
  const cy = y + half + 3;
  const pos = [];
  if (!hasKeyframes(clip)) return { half, cy, pos };
  for (const k of clip.keyframes) {
    if (!k || !Number.isFinite(Number(k.t))) continue;
    const dx = timeToX(clip.start + Number(k.t)); // clip-relative t -> timeline x
    if (pos.some(p => Math.abs(p.x - dx) < 3)) continue;
    pos.push({ x: dx, cx: clamp(dx, x + half + 1, x + w - half - 1), t: Number(k.t) });
  }
  return { half, cy, pos };
}

function drawClip(clip, track, ty, sl) {
  const x = timeToX(clip.start);
  const w = clip.duration * pxPerSec();
  const h = track.height - 8;
  const y = ty + 4;
  const headerRight = sl + HEADER_W;
  if (x + w < headerRight || x > sl + canvas.width) return;

  const selected = state.selection.has(clip.id);
  const [c1, c2] = clipColors(clip);
  const media = getMedia(clip.mediaId);
  // Multicam (S13-B): this clip is an angle of a multicam group -> it gets a
  // group-colored edge and an A/B/C angle badge (passive indicator - no
  // hit-test, same policy as the Auto Cut stripes).
  const mcGroup = getGroupForClip(clip.id);
  const mcAngleIndex = mcGroup && Array.isArray(mcGroup.angles)
    ? mcGroup.angles.findIndex(a => a && a.clipId === clip.id) : -1;
  const mcColor = mcAngleIndex >= 0
    ? groupColor(Math.max(0, (state.project.multicamGroups || []).indexOf(mcGroup)))
    : null;

  // LOD (Sprint 15C): this paint's decoration allowances. At tier 0 every
  // field is true, so the blocks below run exactly as they did pre-LOD.
  const detail = lodClipDetail(lodTierNow, lodPxPerClip);

  ctx.save();
  // soft sticker shadow under selected clips (skipped at tier 2: the selection
  // border color carries the selection there, and shadows are costly in bulk)
  if (selected && detail.shadow) {
    ctx.shadowColor = 'rgba(255,61,127,.35)';
    ctx.shadowBlur = 10;
  }
  roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
  if (detail.flat) {
    // tier 2: flat colored rect (first gradient stop), no per-clip gradient
    ctx.fillStyle = c1;
  } else {
    const grad = ctx.createLinearGradient(0, y, 0, y + h);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
  }
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.restore();

  // thumbnails / waveforms (tier >= 1: skipped entirely - including the lazy
  // load requests, so a degraded paint never triggers thumb/waveform IPC)
  if (detail.thumb) {
    if (media) {
      if (media.hasVideo && media.thumbUrl) ensureThumb(media, clip);
      else if (media.hasVideo && media.kind !== 'image') ensureProxyThumb(media);
      if (media.kind === 'audio') ensureWaveform(media);
    }
  }
  if (detail.thumb) {
    const thumb = media ? thumbImgs.get(media.id) : null;
    const wave = media ? waveImgs.get(media.id) : null;
    ctx.save();
    roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
    ctx.clip();
    if (thumb && thumb.complete && x + w > headerRight) {
      const startAt = Math.max(x, headerRight + 1);
      ctx.globalAlpha = 0.55;
      if (media.kind === 'image') {
        // a still fills the whole clip, cover-cropped so it never stretches
        const scale = Math.max(w / thumb.width, h / thumb.height);
        const dw = thumb.width * scale, dh = thumb.height * scale;
        ctx.drawImage(thumb, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      } else {
        // filmstrip: tiles are offset by the clip's in-point so the strip really
        // shows the footage at that part of the clip
        const th = h;
        const tw = Math.max(8, th * (thumb.width / Math.max(1, thumb.height)));
        const srcDur = Math.max(0.001, media.duration || 1);
        const offset = ((clip.inPoint || 0) / srcDur) * tw;
        for (let tx = startAt - (offset % tw); tx < x + w; tx += tw) {
          ctx.drawImage(thumb, tx, y, tw, th);
        }
      }
      ctx.globalAlpha = 1;
      // pastel wash keeps the name/badges readable over busy footage
      const wash = ctx.createLinearGradient(0, y, 0, y + h);
      wash.addColorStop(0, 'rgba(255,255,255,.22)');
      wash.addColorStop(1, 'rgba(255,255,255,.06)');
      ctx.fillStyle = wash;
      ctx.fillRect(startAt, y, w, h);
    } else if (wave && wave.complete && media.kind !== 'image') {
      ctx.globalAlpha = 0.75;
      const wh = h - 8;
      const dw = Math.max(4, w);
      // The waveform picture spans the whole file, but the clip only shows its
      // source window [inPoint, inPoint + duration*speed]: crop that slice of
      // the image instead of squeezing the full envelope into the clip's width.
      const srcDur = media.duration || 0;
      if (srcDur > 0) {
        const sx = clamp(((clip.inPoint || 0) / srcDur) * wave.width, 0, wave.width);
        const sw = Math.min(((clip.duration * (clip.speed || 1)) / srcDur) * wave.width, wave.width - sx);
        if (sw > 0) ctx.drawImage(wave, sx, 0, sw, wave.height, x, y + 4, dw, wh);
      } else {
        ctx.drawImage(wave, x, y + 4, dw, wh); // no usable duration: whole picture
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  // Auto Cut: stripe the parts of this clip that hold detected silence,
  // so the creator sees exactly what "Apply cuts" would remove.
  // (LOD: tier 2 drops the stripes - the per-silence fillRects scale with the
  // analyzed-media count and are the first thing to go in a flat view.)
  const acSilences = detail.stripes && state.autoCut && state.autoCut.byMedia
    ? state.autoCut.byMedia[clip.mediaId] : null;
  if (acSilences && acSilences.length && media && media.kind !== 'image') {
    ctx.save();
    roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
    ctx.clip();
    ctx.fillStyle = 'rgba(24,12,38,.5)';
    const speed = clip.speed || 1;
    const inPoint = clip.inPoint || 0;
    for (const s of acSilences) {
      const t0 = clip.start + (s.start - inPoint) / speed;
      const t1 = clip.start + (s.end - inPoint) / speed;
      const x0 = timeToX(Math.max(t0, clip.start));
      const x1 = timeToX(Math.min(t1, clip.start + clip.duration));
      if (x1 - x0 > 0.5) ctx.fillRect(x0, y, x1 - x0, h);
    }
    ctx.restore();
  }

  // Protected pauses (Sprint 29B, task-64): stripe the regions of this clip's
  // media that Auto Cut must never cut through (media.protectedPauses -
  // SOURCE seconds, the store's per-media shape). Same source->timeline
  // conversion as the silence stripes above, in a distinct teal so a protected
  // pause reads as "keep this" against the dark "would be removed" stripes.
  // (LOD: rides the stripes gate - tier 2 drops it together with the silence
  // stripes; protection is an Auto Cut decoration, not clip chrome.)
  const acProtected = detail.stripes && media && Array.isArray(media.protectedPauses)
    ? media.protectedPauses : null;
  if (acProtected && acProtected.length && media.kind !== 'image') {
    ctx.save();
    roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
    ctx.clip();
    ctx.fillStyle = COLORS.protectedZone;
    const speed = clip.speed || 1;
    const inPoint = clip.inPoint || 0;
    for (const p of acProtected) {
      const t0 = clip.start + (p.start - inPoint) / speed;
      const t1 = clip.start + (p.end - inPoint) / speed;
      const x0 = timeToX(Math.max(t0, clip.start));
      const x1 = timeToX(Math.min(t1, clip.start + clip.duration));
      if (x1 - x0 > 0.5) ctx.fillRect(x0, y, x1 - x0, h);
    }
    ctx.restore();
  }

  // Static holds (Sprint 39B, task-78): shade this clip's hold regions - the
  // S39-A engine's holdAnalysis output, cached session-wide by app.js in
  // state.pacing.holds (the state.beatGrids/state.autoCut.byMedia precedent,
  // cleared on project change). Holds carry TIMELINE start/end already (the
  // engine's time base), so no source conversion is needed - the interval is
  // clamped to the clip span and painted like the stripes above. Long
  // cut-free stretches read as "attention here" against the dark silence
  // stripes; the soft indigo keeps the three stripe languages apart.
  // (LOD: rides the stripes gate - per-hold fillRects scale with the analysed
  // hold count and are decoration, like the silence stripes; the whole pacing
  // paint also rides the overlay checkbox, state.pacing.show.)
  const pcHolds = detail.stripes && state.pacing && state.pacing.show && Array.isArray(state.pacing.holds)
    ? state.pacing.holds.filter(h => h && h.clipId === clip.id) : null;
  if (pcHolds && pcHolds.length) {
    ctx.save();
    roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
    ctx.clip();
    ctx.fillStyle = COLORS.holdShade;
    const pcEnd = clip.start + clip.duration;
    for (const hd of pcHolds) {
      const hs = Number(hd.start);
      const he = Number(hd.end);
      if (!Number.isFinite(hs) || !Number.isFinite(he)) continue;
      const x0 = timeToX(Math.max(hs, clip.start));
      const x1 = timeToX(Math.min(he, pcEnd));
      if (x1 - x0 > 0.5) ctx.fillRect(x0, y, x1 - x0, h);
    }
    ctx.restore();
  }

  // Beat-grid lane (Sprint 38B, task-77): music clips carry the detected
  // beat grid - ticks along the clip's bottom edge + a bpm/confidence chip.
  // The grid itself is filled lazily by app.js (the S33-B getWordAudio PCM
  // path -> beat.js beatGrid) into state.beatGrids (mediaId -> grid), a
  // session-only cache that follows the state.autoCut.byMedia precedent and
  // is cleared on project change. The source->timeline conversion is the
  // SAME one the stripes/scene-ticks above use: t = clip.start +
  // (src - inPoint) / speed. COLORS.beat is the existing global beat-grid
  // colour, so the lane reads as the same language as the ruler beat grid.
  // (LOD: the ticks ride the stripes gate - per-beat strokes scale with the
  // analysed-music count and are the first thing to go in a flat view; the
  // chip rides detail.badge like the multicam angle badge, and only on clips
  // wide enough to carry it.)
  const bsGrid = state.beatGrids && media && media.kind === 'audio'
    ? state.beatGrids[clip.mediaId] : null;
  if (bsGrid && Array.isArray(bsGrid.beats) && bsGrid.beats.length) {
    if (detail.stripes) {
      ctx.save();
      roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
      ctx.clip();
      ctx.strokeStyle = COLORS.beat;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 1.5;
      const bsSpeed = clip.speed || 1;
      const bsIn = clip.inPoint || 0;
      const bsEnd = clip.start + clip.duration;
      let lastTickX = -Infinity;
      for (const bRaw of bsGrid.beats) {
        const b = Number(bRaw);
        if (!Number.isFinite(b)) continue;
        const t = clip.start + (b - bsIn) / bsSpeed;
        if (t <= clip.start + 0.005 || t >= bsEnd - 0.005) continue; // at the very edge
        const tx = timeToX(t);
        if (tx - lastTickX < 3) continue; // density guard: sub-3px ticks merge anyway
        lastTickX = tx;
        ctx.beginPath();
        ctx.moveTo(tx + 0.5, y + h - 9);
        ctx.lineTo(tx + 0.5, y + h - 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (detail.badge && w >= 72) {
      ctx.save();
      roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
      ctx.clip();
      const bsConf = Math.round((Number(bsGrid.confidence) || 0) * 100);
      // numbers + symbols only - no i18n strings inside the canvas paint
      const bsLabel = Number(bsGrid.bpm) > 0
        ? `${Math.round(Number(bsGrid.bpm))} BPM · ${bsConf}%`
        : `${bsConf}%`; // no stable tempo: confidence alone
      ctx.font = "800 9.5px Nunito, 'Segoe UI', sans-serif";
      const bsTw = ctx.measureText(bsLabel).width;
      const bsChipW = bsTw + 10;
      const bsChipX = x + w - bsChipW - 5;
      const bsChipY = y + 4;
      ctx.fillStyle = 'rgba(74,59,82,.78)'; // clipText ink: readable over the waveform
      roundRect(bsChipX, bsChipY, bsChipW, 14, 7);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.fillText(bsLabel, bsChipX + 5, bsChipY + 7.5);
      ctx.textBaseline = 'alphabetic';
      ctx.restore();
    }
  }

  // Scene cuts (S3): subtle vertical ticks where this clip changes shots, so the
  // creator sees the scene map without opening the dialog. Source scene times are
  // converted with the clip's inPoint/speed exactly like the Auto Cut stripes.
  // (LOD: tier >= 1 skips getSceneData entirely - the cache copy + per-scene
  // strokes scale with clips x scenes; the ruler keeps scene ticks down to tier 1.)
  const clipScenes = detail.sceneTicks && media && media.kind !== 'image' ? getSceneData(clip.mediaId) : null;
  if (clipScenes && clipScenes.length) {
    ctx.save();
    roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
    ctx.clip();
    ctx.strokeStyle = COLORS.sceneTick;
    ctx.lineWidth = 1.5;
    const speed = clip.speed || 1;
    const inPoint = clip.inPoint || 0;
    const clipEndT = clip.start + clip.duration;
    for (const s of clipScenes) {
      const t = clip.start + (s.time - inPoint) / speed;
      if (t <= clip.start + 0.02 || t >= clipEndT - 0.02) continue; // at the very edge
      const tx = timeToX(t);
      ctx.beginPath();
      ctx.moveTo(tx + 0.5, y + 3);
      ctx.lineTo(tx + 0.5, y + h - 3);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Multicam angle badge (S13-B): a small group-colored disc with the angle
  // letter (A/B/C...) in the clip's top-right corner - the same paint
  // convention as the keyframe diamonds (clipped to the clip rect, own
  // save/restore). Skipped on clips too narrow to carry it. LOD: an editing
  // aid - kept at tier 2 only when the average clip width is generous.
  if (mcColor && w >= 24 && detail.badge) {
    ctx.save();
    roundRect(Math.max(x, headerRight + 1), y, w, h, 9);
    ctx.clip();
    const bx = x + w - 13;
    const by = y + 12;
    ctx.beginPath();
    ctx.arc(bx, by, 8, 0, Math.PI * 2);
    ctx.fillStyle = mcColor;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.95)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = "800 9.5px Nunito, 'Segoe UI', sans-serif";
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(angleBadgeLabel(mcAngleIndex), bx, by + 0.5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.restore();
  }

  // Keyframe diamonds (Sprint 9B): one per unique key time along the clip's
  // top edge. The selected clip's keys accent pink, the others stay muted.
  // No keyframes -> nothing drawn (byte-identical to before Sprint 9B).
  // LOD: an editing aid - kept at tier 2 only when the average clip width is
  // generous (lodClipDetail.diamonds); the layout is not even computed then.
  const kfLayout = detail.diamonds ? kfDiamondLayout(clip, x, w, y) : null;
  if (kfLayout && kfLayout.pos.length) {
    ctx.save();
    for (const d of kfLayout.pos) {
      ctx.save();
      ctx.translate(d.cx, kfLayout.cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = selected ? COLORS.selBorder : COLORS.kfDim;
      ctx.strokeStyle = 'rgba(255,255,255,.95)';
      ctx.lineWidth = 1.2;
      ctx.fillRect(-kfLayout.half, -kfLayout.half, kfLayout.half * 2, kfLayout.half * 2);
      ctx.strokeRect(-kfLayout.half, -kfLayout.half, kfLayout.half * 2, kfLayout.half * 2);
      ctx.restore();
    }
    ctx.restore();
  }

  // label chip (LOD: tier >= 1 drops the title text + badge row - fillText and
  // the badges array are the per-clip text cost this tier exists to remove)
  if (detail.title) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(Math.max(x, headerRight + 1), y, w, h);
    ctx.clip();
    const label = media ? media.name : 'clip';
    ctx.font = "600 11.5px Fredoka, Nunito, 'Segoe UI', sans-serif";
    ctx.fillStyle = COLORS.clipText;
    ctx.fillText(label, x + 9, y + 15);

    const badges = [];
    if (clip.speed !== 1) badges.push(`×${clip.speed}`);
    if (clip.title && clip.title.on) badges.push('T');
    if (clip.fit && clip.fit !== 'contain') badges.push(clip.fit === 'blur' ? 'BLUR' : clip.fit === 'cover' ? 'FILL' : 'STRETCH');
    if (clip.muted) badges.push('🔇');
    if (badges.length) {
      ctx.font = "700 9.5px Nunito, 'Segoe UI', sans-serif";
      ctx.fillStyle = COLORS.clipSub;
      ctx.fillText(badges.join(' · '), x + 9, y + h - 7);
    }
    ctx.restore();
  }

  // border (multicam angles wear their group color while unselected; the
  // selection border always wins). LOD: the border is base chrome - drawn at
  // EVERY tier (tier 2 is "flat rect + thin border"; selection stays visible).
  ctx.lineWidth = selected ? 2.5 : 1.5;
  ctx.strokeStyle = selected ? COLORS.selBorder : (mcColor || COLORS.clipBorder);
  roundRect(Math.max(x, headerRight + 1) + 0.75, y + 0.75, w - 1.5, h - 1.5, 9);
  ctx.stroke();

  // trim handles (LOD: dropped at tier 2 - selection is carried by the border
  // color there; handles only ever paint for selected/hovered clips anyway)
  if (detail.handles && (selected || (hover && hover.id === clip.id && (hover.type === 'edge-l' || hover.type === 'edge-r')))) {
    ctx.fillStyle = COLORS.selBorder;
    roundRect(x + 2, y + 4, 4, h - 8, 2);
    ctx.fill();
    roundRect(x + w - 6, y + 4, 4, h - 8, 2);
    ctx.fill();
  }
}

function drawTransition(a, b, ty) {
  const x0 = timeToX(b.start);
  const x1 = timeToX(clipEnd(a));
  const track = findClipTrack(a.id);
  const h = track.height - 8;
  const y = ty + 4;
  const selected = state.selectedTransition === a.id;
  ctx.save();
  ctx.beginPath();
  roundRect(x0, y, Math.max(2, x1 - x0), h, 8);
  ctx.clip();
  ctx.fillStyle = selected ? 'rgba(255,201,77,.55)' : 'rgba(255,201,77,.34)';
  ctx.fillRect(x0, y, x1 - x0, h);
  // LOD: the diagonal hatch is a per-9px stroke loop - tier 2 keeps the flat
  // fill + the diamond icon (the transition stays identifiable) and drops it.
  if (lodTierNow <= 1) {
    ctx.strokeStyle = 'rgba(224,166,58,.55)';
    ctx.lineWidth = 1.5;
    for (let x = x0 - h; x < x1; x += 9) {
      ctx.beginPath();
      ctx.moveTo(x, y + h);
      ctx.lineTo(x + h, y);
      ctx.stroke();
    }
  }
  ctx.restore();
  // diamond icon
  const cx = (x0 + x1) / 2, cy = y + h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = selected ? '#fff' : COLORS.transition;
  ctx.strokeStyle = COLORS.transitionStroke;
  ctx.lineWidth = 1.5;
  ctx.fillRect(-5.5, -5.5, 11, 11);
  ctx.strokeRect(-5.5, -5.5, 11, 11);
  ctx.restore();
}

// Timeline positions of every scene change inside video clips that have cached
// scene data (scenes.js cache). Empty array when nothing is cached, so the ruler
// stays pixel-identical to before until an analysis runs.
function sceneRulerTicks() {
  const data = allSceneData();
  const ids = Object.keys(data);
  if (!ids.length) return [];
  const clips = [];
  for (const t of state.project.tracks) {
    if (t.kind !== 'video') continue;
    for (const c of t.clips) clips.push(c);
  }
  return planSceneMarkers({ clips, scenesByMedia: data });
}

function drawRuler(sl, st) {
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, st, canvas.width, RULER_H);
  ctx.strokeStyle = COLORS.rulerLine;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, RULER_H + st - 0.5);
  ctx.lineTo(canvas.width, RULER_H + st - 0.5);
  ctx.stroke();

  const pps = pxPerSec();
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  let step = steps.find(s => s * pps >= 70) || 3600;
  const t0 = Math.floor(xToTime(sl + HEADER_W) / step) * step;
  const t1 = xToTime(sl + canvas.width);
  ctx.font = "700 10px Nunito, 'Segoe UI', sans-serif";
  for (let t = t0; t <= t1; t += step) {
    const x = timeToX(t);
    ctx.strokeStyle = COLORS.rulerLine;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, st + RULER_H - 9);
    ctx.lineTo(x + 0.5, st + RULER_H);
    ctx.stroke();
    ctx.fillStyle = COLORS.rulerText;
    ctx.fillText(fmtTC(t, state.project.fps).slice(3), x + 4, st + 13);
    // minor ticks (LOD: decorative - tier >= 1 keeps the labeled major ticks
    // only; 4 extra strokes per major tick add up in dense views)
    if (lodTierNow === 0) {
      const minor = step / 5;
      ctx.strokeStyle = '#FFECF4';
      ctx.lineWidth = 1;
      for (let m = 1; m < 5; m++) {
        const mx = timeToX(t + m * minor);
        ctx.beginPath();
        ctx.moveTo(mx + 0.5, st + RULER_H - 4);
        ctx.lineTo(mx + 0.5, st + RULER_H);
        ctx.stroke();
      }
    }
  }

  // markers on the ruler
  for (const marker of state.project.markers || []) {
    const mx = timeToX(marker.time);
    if (mx < sl + HEADER_W - 40 || mx > sl + canvas.width) continue;
    ctx.save();
    ctx.fillStyle = COLORS.marker;
    ctx.beginPath();
    ctx.moveTo(mx - 5, st + RULER_H - 16);
    ctx.lineTo(mx + 5, st + RULER_H - 16);
    ctx.lineTo(mx + 5, st + RULER_H - 6);
    ctx.lineTo(mx, st + RULER_H - 1);
    ctx.lineTo(mx - 5, st + RULER_H - 6);
    ctx.closePath();
    ctx.fill();
    // LOD: the label chip (measureText + rounded chip + text) is decoration -
    // tier 2 keeps the flag shape only.
    if (marker.label && lodTierNow <= 1) {
      ctx.font = "700 9.5px Nunito, 'Segoe UI', sans-serif";
      const tw = ctx.measureText(marker.label).width;
      ctx.fillStyle = 'rgba(111,179,242,.16)';
      roundRect(mx + 7, st + 3, Math.min(150, tw + 12), 15, 7);
      ctx.fill();
      // S122 (ink sprint, the S115 ledger residual): was #3E7BB8 - the label
      // chip ink (9.5px) measured 3.94:1 on the rgba(111,179,242,.16) chip
      // ground over the white ruler band - below the 4.5:1 text tier. Hue-
      // locked LIGHTNESS-ONLY variant (the S46/S115 rulerText method): L
      // 48.2% -> 43.3%, hue 210.0 -> 210.3 (0.3deg, the S46/S51 +/-3deg
      // family lock), saturation 49.6% -> 49.3% -> 4.73:1 on the chip ground.
      // Ratio pin: tests/ui-wiring.test.mjs (S122, the S43/S45/S46 recompute
      // pattern).
      ctx.fillStyle = '#386EA5';
      ctx.fillText(marker.label.slice(0, 24), mx + 13, st + 14);
    }
    ctx.restore();
  }

  // Review comment pins (Sprint 17B): a 💬 speech-bubble chip per comment on
  // the ruler - the GUI home of project.comments (the CLI feedback-import's
  // 💬 markers keep their own blue flags above; both are click-to-seek).
  // LOD DECISION: comment pins are decoration and denser than markers (a
  // review file may carry up to FEEDBACK_LIMITS.pins of them), so they follow
  // the scene-tick gate - tier 0/1 keep the chip, tier 2 (flat view) drops it
  // entirely - and the label chip is ONE TIER STRICTER than marker labels
  // (tier 0 only): the chip alone still marks the position. No full-height
  // guide line like markers: with dozens of comments the tracks would turn
  // into a picket fence - the 💬 dialog list is the readable surface. The
  // label chip also skips when the previous painted chip sits closer than
  // 40px (overlapping chips are unreadable; the flags still show).
  if (lodTierNow <= 1) {
    let lastChipX = -Infinity;
    for (const c of state.project.comments || []) {
      if (!c || !Number.isFinite(Number(c.time))) continue;
      const cx = timeToX(c.time);
      if (cx < sl + HEADER_W - 40 || cx > sl + canvas.width) continue;
      ctx.save();
      const by = st + RULER_H - 16;
      ctx.fillStyle = COLORS.comment;
      roundRect(cx - 5.5, by, 11, 8.5, 3.5);
      ctx.fill();
      ctx.beginPath(); // tail
      ctx.moveTo(cx - 2, by + 8);
      ctx.lineTo(cx + 1.5, by + 8);
      ctx.lineTo(cx - 2.5, by + 12.5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.9)';
      ctx.lineWidth = 1;
      roundRect(cx - 5.5, by, 11, 8.5, 3.5);
      ctx.stroke();
      if (lodTierNow === 0 && cx - lastChipX >= 40) {
        const label = [c.author, c.label]
          .filter(s => typeof s === 'string' && s.trim())
          .join(' · ') || 'comment';
        ctx.font = "700 9.5px Nunito, 'Segoe UI', sans-serif";
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(176,111,224,.16)';
        roundRect(cx + 8, st + 3, Math.min(150, tw + 12), 15, 7);
        ctx.fill();
        ctx.fillStyle = COLORS.commentInk;
        ctx.fillText(label.slice(0, 24), cx + 14, st + 14);
        lastChipX = cx;
      }
      ctx.restore();
    }
  }

  // scene-change ticks (S3): small purple marks under the ruler labels
  // (LOD: tier 2 skips sceneRulerTicks() entirely - it copies the scene cache
  // and strokes one mark per scene change; tier 0/1 keep them)
  const sceneTicks = lodTierNow <= 1 ? sceneRulerTicks() : [];
  if (sceneTicks.length) {
    ctx.save();
    ctx.strokeStyle = COLORS.sceneTick;
    ctx.lineWidth = 1.5;
    for (const s of sceneTicks) {
      const sx = timeToX(s.time);
      if (sx < sl + HEADER_W - 4 || sx > sl + canvas.width) continue;
      ctx.beginPath();
      ctx.moveTo(sx + 0.5, st + RULER_H - 8);
      ctx.lineTo(sx + 0.5, st + RULER_H - 1);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Multicam switch-plan preview ticks (S13-B): group-colored marks at the
  // planned window boundaries, from the multicam.js session cache (written
  // by the dialog's Preview plan button, cleared on apply/delete). Interior
  // window ends only - the plan's first start / last end are program
  // bounds, not switches. Groups deleted while a preview was cached are
  // skipped (defensive: the dialog clears the entry on delete).
  const previews = allSwitchPreviews();
  const previewIds = Object.keys(previews);
  if (previewIds.length) {
    ctx.save();
    ctx.lineWidth = 2;
    for (const gid of previewIds) {
      const gi = (state.project.multicamGroups || []).findIndex(g => g && g.id === gid);
      if (gi < 0) continue;
      const sw = previews[gid];
      if (!Array.isArray(sw) || sw.length < 2) continue;
      ctx.strokeStyle = groupColor(gi);
      for (let i = 0; i < sw.length - 1; i++) {
        const sx = timeToX(sw[i].end);
        if (sx < sl + HEADER_W - 4 || sx > sl + canvas.width) continue;
        ctx.beginPath();
        ctx.moveTo(sx + 0.5, st + RULER_H - 12);
        ctx.lineTo(sx + 0.5, st + RULER_H - 1);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // Pacing suggestion markers (Sprint 39B, task-78): type-coloured diamonds in
  // the ruler's bottom band, one per pattern-interrupt suggestion from the
  // session pacing analysis (state.pacing, filled by app.js - the
  // state.beatGrids precedent). Clicking one is handled in app.js (the canvas
  // click listener opens the detail popover), so timeline.js stays paint-only.
  // LOD DECISION: the diamonds ride the comment-pin gate (tier <= 1) - they
  // are decoration AND click targets, and an invisible click target at tier 2
  // would be a lie (the comment-pin precedent: the hit-test drops them too).
  // The overlay checkbox (state.pacing.show) gates the whole pacing paint.
  if (lodTierNow <= 1 && state.pacing && state.pacing.show && Array.isArray(state.pacing.suggestions)) {
    for (const s of state.pacing.suggestions) {
      if (!s || !Number.isFinite(Number(s.time))) continue;
      const sx = timeToX(Number(s.time));
      if (sx < sl + HEADER_W - 8 || sx > sl + canvas.width) continue;
      const dcy = st + RULER_H - 5;
      ctx.save();
      ctx.fillStyle = PACING_SUGG_COLORS[s.type] || COLORS.suggGraphic;
      ctx.beginPath();
      ctx.moveTo(sx, dcy - 4.5);
      ctx.lineTo(sx + 4.5, dcy);
      ctx.lineTo(sx, dcy + 4.5);
      ctx.lineTo(sx - 4.5, dcy);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.9)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  // playhead handle in ruler
  const phx = timeToX(state.playhead);
  ctx.fillStyle = COLORS.playhead;
  ctx.beginPath();
  ctx.moveTo(phx - 7, st + 2);
  ctx.lineTo(phx + 7, st + 2);
  ctx.lineTo(phx + 7, st + 13);
  ctx.lineTo(phx, st + 20);
  ctx.lineTo(phx - 7, st + 13);
  ctx.closePath();
  ctx.fill();
}

const headerHitZones = []; // {x,y,w,h,action,trackId}
const ROLE_LABEL = { music: '🎵', voice: '🎤', sfx: '✨' };

function drawHeaders(sl, st) {
  headerHitZones.length = 0;
  const hx = sl;                 // header column lives at the current content x = sl
  const hright = sl + HEADER_W;  // its right edge, also the pinned hit boundary
  ctx.fillStyle = COLORS.headerBg;
  ctx.fillRect(hx, st, HEADER_W, canvas.height);

  for (const track of state.project.tracks) {
    const y = trackY(track);
    const h = track.height;
    ctx.fillStyle = COLORS.headerBg;
    ctx.fillRect(hx, y, HEADER_W, h);
    ctx.strokeStyle = COLORS.headerBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, y + h - 0.5);
    ctx.lineTo(hright, y + h - 0.5);
    ctx.stroke();

    // kind chip
    const chipColor = track.kind === 'video' ? COLORS.clipVideo[1] : COLORS.clipAudio[1];
    ctx.fillStyle = chipColor;
    roundRect(hx + 9, y + h / 2 - 13, 26, 26, 9);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = "700 12px Nunito, 'Segoe UI', sans-serif";
    ctx.textAlign = 'center';
    ctx.fillText(track.kind === 'video' ? '🎬' : '🎧', hx + 22, y + h / 2 + 4);
    ctx.textAlign = 'left';

    // name
    ctx.fillStyle = COLORS.clipText;
    ctx.font = "600 12.5px Fredoka, Nunito, 'Segoe UI', sans-serif";
    const name = track.name.length > 13 ? track.name.slice(0, 12) + '…' : track.name;
    ctx.fillText(name, hx + 42, y + h / 2 + 4);

    // buttons: mute / lock / eye (+ role for audio)
    const btnY = y + h / 2 - 9;
    const zones = [
      { label: 'M', action: 'mute', on: track.muted },
      { label: 'L', action: 'lock', on: track.locked },
      { label: '👁', action: 'visible', on: track.visible !== false }
    ];
    zones.forEach((z, i) => {
      const bx = hright - 78 + i * 24;
      ctx.fillStyle = z.on ? COLORS.selBorder : '#FFF3F8';
      roundRect(bx, btnY, 20, 18, 6);
      ctx.fill();
      ctx.strokeStyle = z.on ? COLORS.selBorder : COLORS.headerBorder;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = z.on ? '#fff' : COLORS.rulerText;
      ctx.font = "700 10px Nunito, 'Segoe UI', sans-serif";
      ctx.textAlign = 'center';
      ctx.fillText(z.label, bx + 10, btnY + 13);
      ctx.textAlign = 'left';
      headerHitZones.push({ x: bx, y: btnY, w: 20, h: 18, action: z.action, trackId: track.id });
    });

    if (track.kind === 'audio') {
      const bx = hright - 78 + 3 * 24;
      const role = track.role || 'music';
      ctx.fillStyle = '#F4EEFF';
      roundRect(bx, btnY, 20, 18, 6);
      ctx.fill();
      ctx.strokeStyle = '#E4D6FF';
      ctx.stroke();
      ctx.font = "700 10px Nunito, 'Segoe UI', sans-serif";
      ctx.textAlign = 'center';
      ctx.fillText(ROLE_LABEL[role] || '🎵', bx + 10, btnY + 13);
      ctx.textAlign = 'left';
      headerHitZones.push({ x: bx, y: btnY, w: 20, h: 18, action: 'role', trackId: track.id });
    }
  }

  // pinned ruler corner drawn last so vertically scrolled track rows cannot cover it
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(hx, st, HEADER_W, RULER_H);
  ctx.strokeStyle = COLORS.rulerLine;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(hx, RULER_H + st - 0.5);
  ctx.lineTo(hright, RULER_H + st - 0.5);
  ctx.stroke();
  ctx.fillStyle = COLORS.rulerText;
  ctx.font = "800 9.5px Nunito, 'Segoe UI', sans-serif";
  ctx.fillText('TRACKS', hx + 12, st + 21);

  // pinned right edge of the header column
  ctx.strokeStyle = COLORS.headerBorder;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(hright - 0.5, st);
  ctx.lineTo(hright - 0.5, canvas.height);
  ctx.stroke();
}

function updateInfo() {
  const info = document.getElementById('tl-info');
  if (!info) return;
  const n = state.project.tracks.reduce((s, t) => s + t.clips.length, 0);
  const markers = (state.project.markers || []).length;
  info.textContent = `${n} clips · ${markers} marker${markers === 1 ? '' : 's'} · ${fmtTC(timelineDuration(), state.project.fps)}`;
}

// ---------- Sprint 90B (task-153): the lane mini-map strip ----------
// The S90-A engine's mini-map viewport model (miniMapGeometry / miniMapDragTarget /
// timeToMiniMapX - pure, the engine owns the math; the strip never re-implements
// it) painted as a strip on the timeline panel's bottom edge: the full-timeline
// overview bands + the viewport rectangle + the playhead tick. The strip paints
// at the END of paintTimeline - the house paint cadence the timeline already
// runs (rAF-throttled scroll repaints + state-change repaints), never its own
// rAF loop. Gestures: drag = direct manipulation of the viewport rect (the
// scroll tracks the pointer); a click without movement = seek to the engine's
// drag-target time under the pointer.
const MINIMAP_H = 22;
const minimapCanvas = document.getElementById('lane-minimap-canvas');
const minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;
let miniDrag = null; // { startX, sl0, moved }

function laneMiniMapGeo(w) {
  return miniMapGeometry({
    durationSec: timelineDuration(),
    miniMapWidthPx: w,
    zoom: state.zoom,
    viewportWidthPx: scrollEl.clientWidth,
    scrollX: scrollEl.scrollLeft
  });
}

function drawMiniMap(sl) {
  if (!minimapCtx || !minimapCanvas || !state.project) return;
  const w = Math.max(1, Math.floor(minimapCanvas.clientWidth || 0));
  const h = MINIMAP_H;
  if (minimapCanvas.width !== w || minimapCanvas.height !== h) {
    minimapCanvas.width = w;
    minimapCanvas.height = h;
  }
  const geo = laneMiniMapGeo(w);
  // base + one overview band per track (<= LIMITS.tracks bands - cheap; the
  // strip is the navigation overview, the lane itself is the density surface)
  minimapCtx.fillStyle = COLORS.lane;
  minimapCtx.fillRect(0, 0, w, h);
  const mmTracks = state.project.tracks || [];
  const totalH = mmTracks.reduce((s, t) => s + (Number(t.height) || 0), 0);
  if (totalH > 0) {
    let by = 1;
    for (const t of mmTracks) {
      const th = Math.max(1, Math.round(((Number(t.height) || 0) / totalH) * (h - 2)));
      minimapCtx.fillStyle = COLORS.laneAlt;
      minimapCtx.fillRect(1, by, w - 2, th);
      by += th + 1;
    }
  }
  // the viewport rectangle (the engine's model: scrollX -> x, visible span -> px)
  if (geo.viewportPx > 0) {
    const vx = Math.max(1, geo.viewportX);
    const vw = Math.max(2, Math.min(geo.viewportPx, w - vx));
    minimapCtx.fillStyle = 'rgba(255,61,127,.18)';
    minimapCtx.fillRect(vx, 0, vw, h);
    minimapCtx.strokeStyle = COLORS.selBorder;
    minimapCtx.lineWidth = 1;
    minimapCtx.strokeRect(vx + 0.5, 0.5, vw - 1, h - 1);
  }
  // the playhead tick (the engine's time -> x mapping)
  const mmPhx = timeToMiniMapX(state.playhead, geo);
  minimapCtx.strokeStyle = COLORS.playhead;
  minimapCtx.lineWidth = 1.5;
  minimapCtx.beginPath();
  minimapCtx.moveTo(mmPhx + 0.5, 0);
  minimapCtx.lineTo(mmPhx + 0.5, h);
  minimapCtx.stroke();
}

if (minimapCanvas) {
  minimapCanvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    miniDrag = { startX: e.clientX, sl0: scrollEl.scrollLeft, moved: false };
    try { minimapCanvas.setPointerCapture(e.pointerId); } catch (err) { /* capture is best-effort */ }
  });
  minimapCanvas.addEventListener('pointermove', (e) => {
    if (!miniDrag) return;
    const dx = e.clientX - miniDrag.startX;
    if (!miniDrag.moved && Math.abs(dx) < 3) return; // a click until it moves
    miniDrag.moved = true;
    // direct manipulation: the strip's scale maps mini-map px -> seconds; the
    // timeline maps seconds -> content px at pps, so a pointer move of dx
    // scrolls (dx / scale) * pps of content (the viewport rect tracks the pointer)
    const geo = laneMiniMapGeo(minimapCanvas.clientWidth || 1);
    if (geo.scale > 0) scrollEl.scrollLeft = miniDrag.sl0 + (dx / geo.scale) * pxPerSec();
  });
  minimapCanvas.addEventListener('pointerup', (e) => {
    if (!miniDrag) return;
    const moved = miniDrag.moved;
    miniDrag = null;
    if (moved) return;
    // click-to-seek: the engine's drag-target time under the pointer
    const rect = minimapCanvas.getBoundingClientRect();
    const geo = laneMiniMapGeo(minimapCanvas.clientWidth || 1);
    setPlayhead(miniMapDragTarget(e.clientX - rect.left, geo));
  });
  minimapCanvas.addEventListener('pointercancel', () => { miniDrag = null; });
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
    const ty = my;
    for (const track of state.project.tracks) {
      const y0 = trackY(track);
      if (ty >= y0 && ty <= y0 + track.height) return { type: 'header', trackId: track.id, action: null };
    }
    return null;
  }
  const t = xToTime(mx);
  // ruler (sticky at the viewport top: content y = st)
  if (my < st + RULER_H) {
    // comment pins first (Sprint 17B): the 💬 chip is the more specific
    // target; marker flags keep their own band hit below (same |dx| <= 7
    // geometry - cheap loop, only ruler-band points pay for it). Gated by the
    // same LOD tier as the paint (lodTierNow is this viewport's last tier):
    // tier 2 drops the chips, so it must not keep invisible click targets.
    if (lodTierNow <= 1) {
      for (const c of p.comments || []) {
        if (!c || !Number.isFinite(Number(c.time))) continue;
        const cx = timeToX(c.time);
        if (Math.abs(mx - cx) <= 7 && my >= st + RULER_H - 18) {
          return { type: 'comment', id: c.id, comment: c };
        }
      }
    }
    // marker flags
    for (const marker of p.markers || []) {
      const mxx = timeToX(marker.time);
      if (Math.abs(mx - mxx) <= 7 && my >= st + RULER_H - 18) {
        return { type: 'marker', id: marker.id, marker };
      }
    }
    return { type: 'ruler' };
  }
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
        // Keyframe diamonds live in the clip's top-edge band: a pointer within
        // ~5px of one hits the key (click-to-seek). Select tool only - the
        // razor keeps splitting. Cheap: only clips that actually carry keys
        // pay for the geometry.
        if (state.tool !== 'razor' && hasKeyframes(clip)) {
          const lay = kfDiamondLayout(clip, x0, x1 - x0, ty + 4);
          if (my >= lay.cy - lay.half - 2 && my <= lay.cy + lay.half + 2) {
            for (const d of lay.pos) {
              if (Math.abs(mx - d.cx) <= 5) return { type: 'keyframe', time: clip.start + d.t, clipId: clip.id };
            }
          }
        }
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
  for (const m of state.project.markers || []) targets.push(m.time);
  if (state.showBeats && state.beats && state.beats.beats) {
    for (const b of state.beats.beats) targets.push(b);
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

const ROLE_CYCLE = { music: 'voice', voice: 'sfx', sfx: 'music' };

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
    if (!track) return;
    if (hit.action === 'mute') setTrackProp(track.id, 'muted', !track.muted);
    if (hit.action === 'lock') setTrackProp(track.id, 'locked', !track.locked);
    if (hit.action === 'visible') setTrackProp(track.id, 'visible', !track.visible);
    if (hit.action === 'role') setTrackRole(track.id, ROLE_CYCLE[track.role || 'music']);
    return;
  }

  if (hit.type === 'marker') {
    setPlayhead(hit.marker.time);
    return;
  }

  if (hit.type === 'comment') {
    // click a 💬 pin: seek the playhead to the comment time (the
    // keyframe-diamond precedent - the pin is a jump target)
    setPlayhead(hit.comment.time);
    return;
  }

  if (hit.type === 'keyframe') {
    // click a keyframe diamond: seek the playhead to that key's time
    setPlayhead(hit.time);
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
        origins: captureOrigins([...state.selection]),
        moved: false
      };
    }
    return;
  }

  if (hit.type === 'empty') {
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
      else if (hit.type === 'marker') { cursor = 'pointer'; hover = { type: 'marker', id: hit.id }; }
      else if (hit.type === 'comment') {
        // 💬 review pin (Sprint 17B): tooltip via DOM nodes + textContent only
        // (comment strings are untrusted data), same policy as the clip tip.
        cursor = 'pointer'; hover = { type: 'comment', id: hit.id };
        const c = hit.comment;
        const frag = document.createDocumentFragment();
        const b = document.createElement('b');
        b.textContent = '💬 ' + ([c.author, c.label].filter(s => typeof s === 'string' && s.trim()).join(' · ') || 'comment');
        frag.appendChild(b);
        tipLine(frag, `${fmtTC(c.time, state.project.fps)} · click to jump`);
        if (typeof c.text === 'string' && c.text) {
          tipLine(frag, c.text.length > 160 ? c.text.slice(0, 160) + '…' : c.text);
        }
        if (Array.isArray(c.annotations) && c.annotations.length) {
          tipLine(frag, `${c.annotations.length} annotation${c.annotations.length === 1 ? '' : 's'} — export the annotated frame in the 💬 Review dialog`);
        }
        showTooltip(frag, e.clientX, e.clientY);
      }
      else if (hit.type === 'keyframe') { cursor = 'pointer'; hover = { type: 'keyframe', id: hit.clipId }; }
      else if (hit.type === 'header') cursor = 'pointer';
      else if (hit.type === 'transition') {
        cursor = 'pointer'; hover = { id: hit.id, type: 'transition' };
        const c = getClip(hit.id);
        if (c && c.transition) {
          const frag = document.createDocumentFragment();
          const b = document.createElement('b');
          b.textContent = TRANSITION_NAMES[c.transition.type] || c.transition.type;
          frag.appendChild(b);
          const dur = Number(c.transition.duration);
          tipLine(frag, `${Number.isFinite(dur) ? dur.toFixed(2) : '0.00'}s · right-click to change`);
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
          const bits = [];
          if (c.speed !== 1) bits.push(`Speed ×${c.speed}`);
          if (c.fit && c.fit !== 'contain') bits.push(`Fit: ${FIT_MODES.find(f => f.id === c.fit)?.label || c.fit}`);
          if (c.title && c.title.on) bits.push('Title overlay');
          if (bits.length) tipLine(frag, bits.join(' · '));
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
      // additive marquee (Shift/Ctrl) must only ADD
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
  if (hit && hit.type === 'clip') selectClip(hit.clip.id);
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
  if (track && (track.kind === 'video' || track.kind === 'audio')) {
    const t = Math.max(0, applySnap(xToTime(mx), null));
    dropHint = { trackId: track.id, time: t };
    draw();
  }
});
// Snap guides must not outlive the drag that produced them: dragleave (drag no
// longer over the canvas) and drop (drag ended) both clear them.
canvas.addEventListener('dragleave', () => { dropHint = null; snapGuides = []; draw(); });
canvas.addEventListener('drop', (e) => {
  e.preventDefault();
  const mediaId = e.dataTransfer.getData('text/novacut-media');
  dropHint = null;
  snapGuides = [];
  if (!mediaId) return;
  const rect = canvas.getBoundingClientRect();
  const my = e.clientY - rect.top;
  const track = trackAtY(my);
  if (!track) return;
  const t = Math.max(0, applySnap(xToTime(e.clientX - rect.left), null));
  // applySnap above may have pushed one last guide; importDrop repaints
  // synchronously, so clear before it paints rather than after
  snapGuides = [];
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
    push(`Ripple delete ${selCount} clips`, () => { if (rippleDelete()) setStatus('Ripple deleted'); }, { danger: true });
    push('Clear selection', () => clearSelection());
    sep();
  }

  if (hit && hit.type === 'clip') {
    const clip = hit.clip;
    push('Split at Playhead', () => { splitClipAt(clip, state.playhead); }, { accel: 'Ctrl+K' });
    push('Merge with Next', () => tryMerge(clip));
    push('Auto Cut silences…', () => emit('autocut-open'), { accel: 'Ctrl+Shift+X' });
    const ctxMedia = getMedia(clip.mediaId);
    if (!ctxMedia || ctxMedia.kind !== 'audio') {
      push('Scene cuts…', () => emit('scenes-open'), { accel: 'Ctrl+Shift+D' });
    }
    push('Duplicate', () => { const c = duplicateClip(clip.id); if (c) setStatus('Clip duplicated'); });
    sep();
    push('Fit mode', null, { labelOnly: true });
    for (const f of FIT_MODES) {
      push(`  ${f.icon} ${f.label}${clip.fit === f.id ? ' ✓' : ''}`, () => { if (setClipFit(clip.id, f.id)) setStatus(`Fit: ${f.label}`); });
    }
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
      setClipProp(clip.id, 'title', {
        on: true,
        text: clip.title.text || 'Your title',
        x: Math.round(state.project.width / 2),
        y: Math.round(state.project.height / 2)
      });
      setStatus('Title added — edit it in the Inspector');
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
    push('Ripple Delete', () => { selectClip(clip.id); if (rippleDelete()) setStatus('Ripple deleted'); }, { danger: true });
    push('Delete', () => { selectClip(clip.id); deleteSelected(); }, { danger: true, accel: 'Del' });
  }

  if (hit && hit.type === 'transition') {
    const c = getClip(hit.id);
    push('Delete Transition', () => { selectTransition(hit.id); deleteSelected(); }, { danger: true });
    sep();
    push('Transition type', null, { labelOnly: true });
    for (const t of TRANSITION_LIST) {
      const name = TRANSITION_NAMES[t] || t;
      push(`  ${name}${c && c.transition && c.transition.type === t ? ' ✓' : ''}`, () => setTransition(hit.id, { type: t }));
    }
    sep();
    push('Edit Duration & Type in Inspector →', () => { selectTransition(hit.id); });
  }

  if (hit && hit.type === 'marker') {
    push('Rename Marker…', () => {
      // Electron does not support window.prompt() (it throws "prompt() is not
      // supported" on this build), so the old prompt() flow was dead code.
      // The rename now runs in the house modal app.js builds for it - the
      // 'review-open' emit below is the same ctx-menu -> dialog route.
      emit('rename-marker', { id: hit.marker.id, label: hit.marker.label || '' });
    });
    push('Delete Marker', () => { removeMarker(hit.id); setStatus('Marker removed'); }, { danger: true });
    sep();
  }

  // 💬 review comment pin (Sprint 17B)
  if (hit && hit.type === 'comment') {
    push('Open 💬 Review dialog…', () => emit('review-open'));
    push('Delete Comment', () => { if (removeComment(hit.id)) setStatus('Review comment removed'); }, { danger: true });
    sep();
  }

  if (hit && hit.type === 'empty') {
    push('Add Marker at Playhead', () => { addMarker(state.playhead, 'marker'); setStatus('Marker added'); });
    push('Close Gap on This Track', () => { if (closeGap(hit.track.id)) setStatus('Gap closed'); else setStatus('No gap to close'); });
    sep();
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
    push('Add Marker at Playhead', () => { addMarker(state.playhead, 'marker'); setStatus('Marker added'); });
    push('Add 💬 Comment at Playhead…', () => emit('review-open'));
    sep();
    push('Go to Start', () => setPlayhead(0), { accel: 'Home' });
    push('Go to End', () => setPlayhead(timelineDuration()), { accel: 'End' });
    sep();
    push('Zoom to Fit', () => zoomFit(), { accel: 'Ctrl+0' });
  }

  if (hit && hit.type === 'header') {
    const track = getTrack(hit.trackId);
    push('Rename Track…', () => {
      // Same Electron constraint as the marker rename above: no window.prompt().
      // The app.js rename dialog applies the new name with the house pattern
      // (pushHistory + direct patch + emit - the store has no track rename API).
      emit('rename-track', { id: track.id, name: track.name });
    });
    if (track.kind === 'audio') {
      push('Track role', null, { labelOnly: true });
      for (const [role, label] of [['music', '🎵 Music bed'], ['voice', '🎤 Voiceover'], ['sfx', '✨ Sound effects']]) {
        push(`  ${label}${(track.role || 'music') === role ? ' ✓' : ''}`, () => setTrackRole(track.id, role));
      }
    }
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
    if (!confirm(`Delete track "${name}" and its ${track.clips.length} clip(s)?`)) return;
    if (removeTrack(track.id)) setStatus(`Deleted track "${name}"`);
    else setStatus(`Could not delete track "${name}"`);
    return;
  }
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
    version: 2,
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
  on('beats', draw);
  on('preset', draw);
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
