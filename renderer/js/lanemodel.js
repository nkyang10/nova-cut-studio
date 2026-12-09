// renderer/js/lanemodel.js - Sprint 90-A (task-147): VIRTUAL-LANE WINDOW MATH
// engine for extreme-scale timelines (10k+ clips). Phase 11 "Performance &
// Scale" (sprints 85-92 -> v2.9.0). Same house discipline as scalemodel.js /
// textpresets.js: pure ESM (NO DOM, NO node built-ins), frozen-input purity
// (same inputs -> deep-equal outputs, outputs deep-frozen, inputs never
// mutated), junk tolerance through a warnings channel (opts.warn callback +
// result.warnings arrays), and NO throws anywhere - every junk input degrades
// with a warning (documented loud-refusal exception: this engine has none).
//
// ---------- what this engine owns ----------
//   1. VISIBLE-RANGE COMPUTATION: from (scrollX, zoom, viewportWidthPx) +
//      the track/clip layout -> the visible time-range and the visible clip
//      index windows per track. Binary-search windows (O(log n) per track)
//      over the sorted-clip invariant; handles empty tracks, zero/negative/
//      junk zoom and scroll clamps, and extreme N (10k+) without scanning.
//   2. CULLING WINDOWS: the draw-decision model - which clip index windows
//      to visit per track at a given viewport (visible + a documented margin
//      band), the lane-level LOD tier for the paint, and the per-tier
//      decoration ladder (at which tier labels/stripes/diamonds drop - the
//      laneClipDetail mirror riding the mirrored lodTier constants).
//   3. MINI-MAP VIEWPORT MODEL: the full-timeline overview mapping
//      (timeline duration -> mini-map width; the viewport rectangle within
//      it; drag-target time from a mini-map x) - pure, clamped functions.
//   4. KEYBOARD HIT-TESTING AT EXTREME N: the scroll target that brings a
//      clip at (trackIndex, clipIndex) into view (clamped), next/previous
//      clip navigation targets (O(1) within a track; the track hop at a
//      boundary is O(tracks) - documented linear-bounded by validate.js
//      LIMITS.tracks = 64), and clip-index-at-time binary search.
//   5. VIRTUALIZATION THRESHOLD: shouldVirtualize(nClips, opts) - the pure
//      predicate engaging virtualization at/above VIRTUALIZE_THRESHOLD
//      (2000, derived below). Below the threshold the full-render path stays
//      byte-stable: that boundary IS the S90-B contract.
//
// ---------- executor seam (timeline.js draw() contract for S90-B) ----------
//   timeline.js stays the EXECUTOR; this engine is the MODEL. paintTimeline()
//   currently (a) iterates EVERY clip of EVERY track per paint (computeLod-
//   Metrics + the drawClip loop, each clip viewport-culled individually) and
//   (b) paints everything. The S90-B wiring is ADDITIVE and threshold-gated:
//     * nClips < VIRTUALIZE_THRESHOLD -> the existing full-render path runs
//       UNCHANGED (byte-stability below the pinned threshold - the roadmap
//       S90 acceptance "full-render byte-stability below threshold").
//     * nClips >= VIRTUALIZE_THRESHOLD -> draw() may consult laneDrawPlan()
//       and visit only the per-track index windows it returns (the O(n) scan
//       becomes O(log n + visible)). The model never touches the canvas; the
//       executor keeps owning decoration painting under the tier/detail the
//       model reports.
//
// ---------- LOD mirror + parity stance ----------
//   timeline.js module-binds browser globals at import time and CANNOT be
//   imported (tests/timeline-lod.test.mjs pattern). Following scalemodel.js,
//   the LOD constants are MIRRORED in LANE_LOD below and pinned BEHAVIORALLY
//   in tests/lanemodel.test.mjs: the marked pure-block extraction pattern of
//   tests/timeline-lod.test.mjs compares every mirrored constant against the
//   live timeline.js LOD table, and laneClipDetail is parity-checked against
//   the live lodClipDetail across a tier x width matrix (the scalemodel.js
//   495-combination predictLodTier parity-matrix pattern, scaled to this
//   engine's surface). The density counts (400/1500) arrive through the
//   scalemodel.js BUDGETS import (the mediaorg HEALTH_THRESHOLDS single
//   source of truth), so the mirror-of-mirror chain is pinned too.
//
// ---------- composition with the sibling viewport model (IMPORT decision) ----------
//   scalemodel.js landed this wave with the viewport model (pps = 50 * zoom,
//   VIEWPORT_MIRROR), the lodTier mirror (predictLodTier), and the budget
//   registry. scalemodel.js is dependency-safe to import: its ONLY import is
//   the dependency-free, DOM-free mediaorg.js. DECISION: IMPORT (not mirror) -
//   one registry of viewport/LOD decisions, zero re-derivation:
//     * VIEWPORT_MIRROR.PPS_PER_ZOOM (50) and .HEADER_W (186) - the probe-
//       mirrored timeline geometry;
//     * predictLodTier - the exact behavioral mirror of timeline.js lodTier
//       (width ladder + density escalation + DETAIL_ZOOM suppression);
//     * BUDGETS.TIER1_COUNT/TIER2_COUNT - the mediaorg-mirrored dense counts.
//   What scalemodel does NOT carry (mirrored here, pinned in tests):
//     * LOD.KF_KEEP_W (16) - the tier-2 "generous width" editing-aid gate;
//     * the timeline.js view constants HEADER_W (186), RULER_H (34),
//       TRACK_GAP (6), the zoom clamp band [0.2, 8] (timeline.js wheel/
//       fit-zoom handlers), the +20 s trailing content pad (resize()), and
//       the sticky-header cull convention (visible content region
//       [scrollX + HEADER_W, scrollX + clientWidth] - computeLodMetrics).
//   laneClipDetail is a PURE MIRROR of timeline.js lodClipDetail (copied
//   logic, pinned by parity matrix - it reads only mirrored constants).
//
// ---------- threshold constants (all documented; every value traces) ----------
//   VIRTUALIZE_THRESHOLD = 2000 clips. Derivation: the dense-LOD tier-2
//   boundary DENSE_TIER2_COUNT = 1500 (mediaorg HEALTH_THRESHOLDS, mirrored
//   from timeline.js LOD) is where a full view is already flat-rect painting;
//   virtualization engages 500 clips (one third) ABOVE it - a round headroom
//   band so a timeline oscillating around the tier-2 density boundary never
//   flickers the render-path boundary, and 2000 clips is where the full-
//   render per-paint O(n) scan is unambiguously past the point the calibrated
//   paint model (scalemodel COSTS: 1.8 ms fixed + 0.002 ms/clip at tier 2)
//   models as budget-relevant. Semantics: virtualize at nClips >= threshold
//   (the >= boundary is the S90-B byte-stability edge: threshold-1 clips take
//   the untouched full-render path, threshold clips may go windowed).
//   CULL_MARGIN_PX = 96: the margin band around the visible window (the
//   executor may paint slightly off-screen clips - selection halos, border
//   strokes, fast-scroll overshoot). 96 px ~ 2 s of timeline at zoom 1
//   (pps 50) - generous enough for inertial scroll, small enough that at
//   extreme zoom-out the band adds few clips (band time = 96/pps).
//   NAV_PAD_PX = 8: the breathing room clipScrollTarget leaves between the
//   viewport edge and the aligned clip edge (0 = hard edge-align).
//   ZOOM band [0.2, 8]: mirrors the timeline.js clamp(state.zoom * factor,
//   0.2, 8) wheel/fit handlers - the model never computes a window the
//   executor cannot reach. Junk/zero/negative zoom normalizes to 1 FIRST
//   (the scalemodel.js/timeline.js lodTier precedent), then clamps.
// ============================================================================

import {
  LOD_MIRROR, VIEWPORT_MIRROR, BUDGETS, predictLodTier
} from './scalemodel.js';

// ---------------------------------------------------------------------------
// helpers (house shapes: scalemodel.js deepFreeze/coercion, textpresets.js
// warnings channel)
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Finite-number coercion (scalemodel.js smNum stance: numbers + non-blank
// numeric strings; arrays/objects/booleans/NaN/Infinity never sneak through).
function lmNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Safe description for warning messages (scalemodel.js desc stance: JSON.stringify
// omits functions and throws on cycles, so the junk path falls back to String).
const desc = (v) => {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  if (s === undefined) s = String(v);
  return s.slice(0, 40);
};

// The warnings channel: collect into an array AND forward to opts.warn when
// the caller supplied one (scalemodel.js makeWarns precedent).
function makeWarns(opts) {
  const list = [];
  const cb = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : null;
  const push = (msg) => { list.push(msg); if (cb) cb(msg); };
  return { list, push };
}

// ---------------------------------------------------------------------------
// 1. Mirrored constants (single source of truth where possible)
// ---------------------------------------------------------------------------

// The lane LOD/geometry registry. The LOD constants ride the scalemodel.js
// imports (LOD_MIRROR width ladder + DETAIL_ZOOM, BUDGETS dense counts - the
// mediaorg HEALTH_THRESHOLDS chain); KF_KEEP_W and the view constants are
// mirrored from timeline.js (READ-ONLY source - see header). Every value is
// pinned against the live timeline.js marked LOD block + source regexes in
// tests/lanemodel.test.mjs.
export const LANE_LOD = Object.freeze({
  TITLE_MIN_W: LOD_MIRROR.TITLE_MIN_W,        // 24  - < 24px avg width -> tier 1
  THUMB_MIN_W: LOD_MIRROR.THUMB_MIN_W,        // 8   - < 8px  avg width -> tier 1
  FLAT_MIN_W: LOD_MIRROR.FLAT_MIN_W,          // 4   - < 4px  avg width -> tier 2
  KF_KEEP_W: 16,                              // 16  - tier 2 keeps editing aids when avg width >= 16
  DENSE_TIER1_COUNT: BUDGETS.TIER1_COUNT,     // 400 - >= -> at least tier 1 (mediaorg mirror)
  DENSE_TIER2_COUNT: BUDGETS.TIER2_COUNT,     // 1500- >= -> at least tier 2 (mediaorg mirror)
  DETAIL_ZOOM: LOD_MIRROR.DETAIL_ZOOM,        // 4   - zoom >= 4: density escalation suppressed
  ZOOM_MIN: 0.2,                              // timeline.js clamp(state.zoom * factor, 0.2, 8)
  ZOOM_MAX: 8,                                 // ditto - the wheel/fit-zoom handlers
  HEADER_W: VIEWPORT_MIRROR.HEADER_W,         // 186 - sticky track-header gutter (content x offset)
  RULER_H: 34,                                // timeline.js RULER_H (vertical chrome; layout info only)
  TRACK_GAP: 6,                               // timeline.js TRACK_GAP (ditto)
  PPS_PER_ZOOM: VIEWPORT_MIRROR.PPS_PER_ZOOM, // 50  - pps = 50 * zoom (the probe mirror)
  TRAIL_PAD_SEC: 20                           // timeline.js resize(): content width adds (dur + 20) * pps
});

// The virtualization threshold (header §threshold constants - full derivation).
export const VIRTUALIZE_THRESHOLD = 2000;

// The cull margin band (px) around the visible window + the keyboard-nav pad.
export const CULL_MARGIN_PX = 96;
export const NAV_PAD_PX = 8;

// ---------------------------------------------------------------------------
// 2. Geometry mirrors (timeline.js pxPerSec/timeToX/xToTime, pure forms)
// ---------------------------------------------------------------------------

// pps = 50 * zoom (timeline.js pxPerSec). Junk zoom normalizes to 1 FIRST
// (the lodTier precedent), then clamps into the reachable band [0.2, 8].
export function pixelsPerSecond(zoom, opts) {
  const push = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : () => {};
  let z = lmNum(zoom);
  if (zoom !== undefined && zoom !== null && z === null) {
    push(`lanemodel: zoom "${desc(zoom)}" is junk; using 1`);
    z = 1;
  } else if (z === null) z = 1;
  if (z <= 0) {
    push(`lanemodel: zoom ${z} is non-positive; normalizing to 1`);
    z = 1;
  }
  const clamped = clampNum(z, LANE_LOD.ZOOM_MIN, LANE_LOD.ZOOM_MAX);
  if (clamped !== z) push(`lanemodel: zoom ${z} outside the reachable band [${LANE_LOD.ZOOM_MIN}, ${LANE_LOD.ZOOM_MAX}]; clamped`);
  return LANE_LOD.PPS_PER_ZOOM * clamped;
}

// Content-space time <-> x mirrors (timeline.js timeToX/xToTime).
export function timeToContentX(t, pps) {
  const time = lmNum(t) ?? 0;
  const pixels = lmNum(pps) ?? 0;
  return LANE_LOD.HEADER_W + time * Math.max(0, pixels);
}

export function contentXToTime(x, pps) {
  const px = lmNum(x) ?? 0;
  const pixels = lmNum(pps);
  if (pixels === null || pixels <= 0) return 0; // degenerate: no time axis
  return (px - LANE_LOD.HEADER_W) / pixels;
}

// ---------------------------------------------------------------------------
// 3. Layout normalization (the frozen internal shape every entry reads)
// ---------------------------------------------------------------------------

// normalizeLayout(layout, push) -> frozen
//   { tracks: [{ id, kind, height, starts: number[], ends: number[] }],
//     durationSec }
// INVARIANT (documented, load-bearing): each track's clips are sorted by
// start and non-overlapping - the store's reconcileTrack invariant (timeline
// geometry re-spaces following clips). The binary-search windows PRESUME it;
// a layout that violates it gets a best-effort window (documented degradation,
// never a throw). Junk clips (non-object, non-finite start/duration) are
// SKIPPED with one aggregated warning per track; non-array track lists are
// skipped (the mediaorg projectClips stance).
function normalizeLayout(layout, push) {
  const raw = Array.isArray(layout) ? layout : [];
  if (!Array.isArray(layout)) {
    if (layout !== undefined && layout !== null) {
      push(`lanemodel: layout is not an array (${desc(layout)}); using zero tracks`);
    }
  }
  const tracks = [];
  let skipped = 0;
  let durationSec = 0;
  for (let ti = 0; ti < raw.length; ti++) {
    const tr = raw[ti];
    if (!isObj(tr) || !Array.isArray(tr.clips)) { skipped += 1; continue; }
    const starts = [];
    const ends = [];
    for (const c of tr.clips) {
      if (!isObj(c)) { skipped += 1; continue; }
      const s = lmNum(c.start);
      const d = lmNum(c.duration);
      if (s === null || d === null || s < 0 || d <= 0) { skipped += 1; continue; }
      starts.push(s);
      ends.push(s + d);
      if (s + d > durationSec) durationSec = s + d;
    }
    tracks.push(deepFreeze({
      id: typeof tr.id === 'string' ? tr.id : `track-${ti}`,
      kind: typeof tr.kind === 'string' ? tr.kind : 'video',
      height: lmNum(tr.height) ?? 64,
      starts: deepFreeze(starts),
      ends: deepFreeze(ends)
    }));
  }
  if (skipped > 0) push(`lanemodel: ${skipped} junk clip(s)/track(s) skipped in layout normalization`);
  return deepFreeze({ tracks, durationSec });
}

// Per-track clip count accessor.
const clipCount = (t) => t.starts.length;

// ---------------------------------------------------------------------------
// 4. View normalization (scroll/zoom/viewport coercion, all documented)
// ---------------------------------------------------------------------------

// normalizeView(view, layout, push) -> frozen
//   { scrollX, zoom, pps, viewportWidth, maxScrollX, viewLeftTime, viewRightTime }
// Rules:
//   * zoom: junk/zero/negative -> 1 + warning, then clamp [0.2, 8] + warning
//     (pixelsPerSecond does the work).
//   * scrollX: junk -> 0 + warning; negative -> clamp to 0 + warning (the
//     browser cannot scroll left of the origin).
//   * viewportWidth: 0 is LEGITIMATE (hidden panel) -> empty window, no
//     warning; junk/negative -> the measured probe default 1551 + warning
//     (the scalemodel.js DEFAULT_VIEWPORT stance).
//   * maxScrollX mirrors timeline.js resize(): content width is
//     HEADER_W + (durationSec + TRAIL_PAD_SEC) * pps; the scroll range is
//     [0, max(0, contentWidth - viewportWidth)].
function normalizeView(view, layout, push) {
  const v = isObj(view) ? view : {};
  if (view !== undefined && view !== null && !isObj(view)) {
    push(`lanemodel: view is not an object (${desc(view)}); using defaults`);
  }
  const pps = pixelsPerSecond(v.zoom, { warn: push }); // already 50 * clamped zoom
  const zoom = pps / LANE_LOD.PPS_PER_ZOOM; // the effective (clamped) zoom the tier sees
  let scrollX = lmNum(v.scrollX);
  if (v.scrollX !== undefined && scrollX === null) {
    push(`lanemodel: scrollX "${desc(v.scrollX)}" is junk; using 0`);
    scrollX = 0;
  }
  if (scrollX === null) scrollX = 0;
  if (scrollX < 0) {
    push(`lanemodel: scrollX ${scrollX} is negative; clamped to 0`);
    scrollX = 0;
  }
  let viewportWidth;
  if (v.viewportWidth === undefined || v.viewportWidth === null) {
    viewportWidth = 1551; // the measured probe viewport width (scalemodel DEFAULT_VIEWPORT)
  } else {
    const w = lmNum(v.viewportWidth);
    if (w === null || w < 0) {
      push(`lanemodel: viewportWidth "${desc(v.viewportWidth)}" is junk; using 1551`);
      viewportWidth = 1551;
    } else viewportWidth = w;
  }
  const contentWidth = LANE_LOD.HEADER_W + (layout.durationSec + LANE_LOD.TRAIL_PAD_SEC) * pps;
  const maxScrollX = Math.max(0, contentWidth - viewportWidth);
  const scrollClamped = Math.min(scrollX, maxScrollX);
  if (scrollClamped < scrollX) {
    push(`lanemodel: scrollX ${scrollX} past the content end; clamped to ${scrollClamped}`);
  }
  // Visible content region (the computeLodMetrics convention): the sticky
  // header covers the leftmost HEADER_W px of the scroll viewport, so the
  // visible timeline content is [scrollX + HEADER_W, scrollX + viewportWidth]
  // in content coordinates. In TIME: [scrollX / pps,
  // (scrollX + viewportWidth - HEADER_W) / pps].
  const viewLeftTime = scrollClamped / pps;
  const viewRightTime = (scrollClamped + viewportWidth - LANE_LOD.HEADER_W) / pps;
  return deepFreeze({
    scrollX: scrollClamped, zoom, pps, viewportWidth, maxScrollX,
    viewLeftTime, viewRightTime
  });
}

// ---------------------------------------------------------------------------
// 5. Binary-search windows (the O(log n) core)
// ---------------------------------------------------------------------------

// First index i with ends[i] >= t (ends are non-decreasing under the layout
// invariant). Junk t -> 0.
function lowerBoundEnds(ends, t) {
  let lo = 0, hi = ends.length;
  const target = lmNum(t) ?? -Infinity;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] >= target) hi = mid; else lo = mid + 1;
  }
  return lo;
}

// First index i with starts[i] > t (starts non-decreasing under the invariant).
// Junk t -> length (everything intersects).
function upperBoundStarts(starts, t) {
  let lo = 0, hi = starts.length;
  const target = lmNum(t) ?? Infinity;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] > target) hi = mid; else lo = mid + 1;
  }
  return lo;
}

// The visible clip window [startIdx, endIdx) of one track for the time range
// [tLeft, tRight] (intersect semantics, mirroring timeline.js drawClip's cull
// predicate `x1 < viewLeft || x > viewRight -> skip`, i.e. visible iff
// end >= tLeft AND start <= tRight). Clamped to [0, n]; empty when lo >= hi.
// DOCUMENTED DEGRADATION: binary search presumes the sorted/non-overlapping
// invariant; a violating layout may yield a window that misses clips - the
// executor's own per-clip cull (if any) is the safety net, never a throw.
function trackWindow(track, tLeft, tRight) {
  const n = track.starts.length;
  if (n === 0) return { startIdx: 0, endIdx: 0, count: 0 };
  const lo = clampNum(lowerBoundEnds(track.ends, tLeft), 0, n);
  const hi = clampNum(upperBoundStarts(track.starts, tRight), 0, n);
  const startIdx = Math.min(lo, hi);
  return { startIdx, endIdx: hi, count: Math.max(0, hi - startIdx) };
}

// ---------------------------------------------------------------------------
// 6. Visible-range computation (spec item 1)
// ---------------------------------------------------------------------------

// computeVisibleRange(layout, view, opts) -> frozen
//   { timeStart, timeEnd, marginTimeStart, marginTimeEnd, pps, zoom,
//     scrollX, viewportWidth, durationSec, tracks: [{ trackIndex, id,
//     startIdx, endIdx, count }], virtualizeHint, warnings }
// timeStart/timeEnd are the RAW visible time range clamped to
// [0, durationSec] (0/0 when nothing is visible); margin* are the window
// bounds after the CULL_MARGIN_PX band (opts.marginPx override; junk ->
// default + warning; negative -> clamp to 0 + warning). tracks[] carries the
// per-track index windows computed at the MARGIN bounds (the draw windows the
// executor visits). virtualizeHint is shouldVirtualize(totalClips).virtualize
// (convenience - the executor reads one number).
export function computeVisibleRange(layout, view, opts) {
  const { list, push } = makeWarns(opts);
  const L = normalizeLayout(layout, push);
  const V = normalizeView(view, L, push);

  let marginPx = CULL_MARGIN_PX;
  if (isObj(opts) && opts.marginPx !== undefined && opts.marginPx !== null) {
    const m = lmNum(opts.marginPx);
    if (m === null) { push(`lanemodel: marginPx "${desc(opts.marginPx)}" is junk; using ${CULL_MARGIN_PX}`); }
    else if (m < 0) { push(`lanemodel: marginPx ${m} is negative; clamped to 0`); marginPx = 0; }
    else marginPx = m;
  }
  const marginTime = marginPx / V.pps;
  const rawLeft = V.viewLeftTime;
  const rawRight = V.viewRightTime;
  // Raw range clamped to the timeline; degenerate (viewport narrower than the
  // header or scrolled past the end) -> empty range [0, 0].
  const nothingVisible = rawRight < 0 || rawLeft > L.durationSec;
  const timeStart = nothingVisible ? 0 : clampNum(rawLeft, 0, L.durationSec);
  const timeEnd = nothingVisible ? 0 : clampNum(Math.max(rawRight, timeStart), 0, L.durationSec);
  const marginTimeStart = Math.max(0, rawLeft - marginTime);
  const marginTimeEnd = rawRight + marginTime;

  const tracks = [];
  let totalClips = 0;
  for (let ti = 0; ti < L.tracks.length; ti++) {
    const tr = L.tracks[ti];
    const w = nothingVisible
      ? { startIdx: 0, endIdx: 0, count: 0 }
      : trackWindow(tr, marginTimeStart, marginTimeEnd);
    totalClips += clipCount(tr);
    tracks.push(deepFreeze({
      trackIndex: ti, id: tr.id,
      startIdx: w.startIdx, endIdx: w.endIdx, count: w.count
    }));
  }

  const virtualizeHint = shouldVirtualize(totalClips, { warn: push }).virtualize;
  return deepFreeze({
    timeStart, timeEnd, marginTimeStart, marginTimeEnd,
    pps: V.pps, zoom: V.zoom, scrollX: V.scrollX,
    viewportWidth: V.viewportWidth, durationSec: L.durationSec,
    tracks, virtualizeHint, warnings: list
  });
}

// ---------------------------------------------------------------------------
// 7. LOD metrics + the decoration ladder (spec item 2)
// ---------------------------------------------------------------------------

// laneLodMetrics(rangeLayout, view, opts) -> frozen
//   { visibleClipCount, pxPerClip, decorationFlags }
// The pure mirror of timeline.js computeLodMetrics' ARITHMETIC over the
// window: count + average on-screen width. The live function reads media/
// keyframe state from the store (impossible here); decorationFlags therefore
// default to WORST CASE (every costly layer present - the lodTier precedent
// "assume decoration unless explicitly flagged off") and opts.decorationFlags
// lets the executor pass the real view's flags.
export function laneLodMetrics(layout, view, opts) {
  const { list, push } = makeWarns(opts);
  const L = normalizeLayout(layout, push);
  const V = normalizeView(view, L, push);
  let marginPx = CULL_MARGIN_PX;
  if (isObj(opts) && opts.marginPx !== undefined && opts.marginPx !== null) {
    const m = lmNum(opts.marginPx);
    if (m === null) { push(`lanemodel: marginPx "${desc(opts.marginPx)}" is junk; using ${CULL_MARGIN_PX}`); }
    else if (m < 0) { push(`lanemodel: marginPx ${m} is negative; clamped to 0`); marginPx = 0; }
    else marginPx = m;
  }
  const marginTime = marginPx / V.pps;
  const tLeft = Math.max(0, V.viewLeftTime - marginTime);
  const tRight = V.viewRightTime + marginTime;

  let count = 0;
  let sumW = 0;
  const viewLeftPx = V.scrollX + LANE_LOD.HEADER_W;
  const viewRightPx = V.scrollX + V.viewportWidth;
  for (const tr of L.tracks) {
    const w = trackWindow(tr, tLeft, tRight);
    for (let i = w.startIdx; i < w.endIdx; i++) {
      const x = LANE_LOD.HEADER_W + tr.starts[i] * V.pps;
      const x1 = x + (tr.ends[i] - tr.starts[i]) * V.pps;
      if (x1 < viewLeftPx || x > viewRightPx) continue; // fully off-screen (margin band)
      count += 1;
      sumW += Math.min(x1, viewRightPx) - Math.max(x, viewLeftPx);
    }
  }
  const flags = isObj(opts) && isObj(opts.decorationFlags) ? opts.decorationFlags : {};
  const decorationFlags = deepFreeze({
    titles: count > 0,
    thumbs: flags.thumbs !== false,
    keyframes: flags.keyframes !== false,
    transitions: flags.transitions !== false
  });
  return deepFreeze({ visibleClipCount: count, pxPerClip: count > 0 ? sumW / count : 0, decorationFlags });
}

// laneClipDetail(tier, pxPerClip) - PURE MIRROR of timeline.js lodClipDetail
// (the per-tier decoration ladder). Every field is transparently true at
// tier 0, so a small project paints the exact same calls as before LOD
// existed. Pinned against the live lodClipDetail across a tier x width matrix
// in tests/lanemodel.test.mjs (the scalemodel parity-matrix pattern).
export function laneClipDetail(tier, pxPerClip = 0) {
  const t = Math.max(0, Math.min(2, Number.isFinite(tier) ? tier | 0 : 0));
  const generous = (Number.isFinite(pxPerClip) ? pxPerClip : 0) >= LANE_LOD.KF_KEEP_W;
  return {
    flat: t >= 2,                  // flat fill instead of gradient
    shadow: t <= 1,                // selection drop-shadow only below tier 2
    thumb: t === 0,                // thumbnail / waveform tiles
    title: t === 0,                // title text + fit/speed/mute badges (LABELS drop at tier >= 1)
    stripes: t <= 1,               // Auto Cut silence stripes (drop at tier 2)
    sceneTicks: t <= 1,            // per-clip scene-change ticks (drop at tier 2)
    badge: t <= 1 || generous,     // multicam angle badge (tier 2 only when generous)
    diamonds: t <= 1 || generous,  // keyframe diamonds (tier 2 only when generous)
    handles: t <= 1                // trim handles (drop at tier 2)
  };
}

// The lane LOD tier for a viewport state: predictLodTier (the imported
// scalemodel mirror of timeline.js lodTier) over laneLodMetrics. The zoom
// handed to the tier is the EFFECTIVE (clamped) zoom, so the tier decision
// and the window math can never disagree about the zoom they see. Frozen
// result { tier, metrics }.
function laneTierFor(layout, view, opts) {
  const metrics = laneLodMetrics(layout, view, opts);
  const effectiveZoom = pixelsPerSecond(isObj(view) ? view.zoom : undefined,
    { warn: opts && typeof opts.warn === 'function' ? opts.warn : undefined }) / LANE_LOD.PPS_PER_ZOOM;
  const tier = predictLodTier({
    visibleClipCount: metrics.visibleClipCount,
    pxPerClip: metrics.pxPerClip,
    zoom: effectiveZoom,
    decorationFlags: metrics.decorationFlags
  }, { warn: opts && typeof opts.warn === 'function' ? opts.warn : undefined }).tier;
  return { tier, metrics };
}

// cullWindows(layout, view, opts) -> frozen
//   { tier, detail, windows: [{ trackIndex, id, startIdx, endIdx, count }],
//     visibleClipCount, pxPerClip, warnings }
// The draw-decision model: per-track index windows (margin band) + the paint's
// tier + the per-tier decoration ladder. "At which tier do labels/stripes/
// diamond-details drop" is answered by `detail` (the laneClipDetail mirror):
//   tier 0: everything (titles/labels, thumbs, stripes, scene ticks, badges,
//          keyframe diamonds, handles, gradient + shadow);
//   tier 1: LABELS (title text + badge row) and thumb tiles drop; stripes,
//          scene ticks, badges, diamonds, handles stay;
//   tier 2: flat rects only - stripes/scene-ticks/badges/diamonds/handles/
//          shadow all drop; badges + diamonds RETURN only when the average
//          clip width is generous (>= KF_KEEP_W = 16px).
export function cullWindows(layout, view, opts) {
  const { list, push } = makeWarns(opts);
  const range = computeVisibleRange(layout, view, { ...opts, warn: push });
  const { tier, metrics } = laneTierFor(layout, view, { ...opts, warn: push });
  const detail = deepFreeze(laneClipDetail(tier, metrics.pxPerClip));
  return deepFreeze({
    tier, detail,
    windows: range.tracks,
    visibleClipCount: metrics.visibleClipCount,
    pxPerClip: metrics.pxPerClip,
    warnings: list
  });
}

// ---------------------------------------------------------------------------
// 8. Mini-map viewport model (spec item 3)
// ---------------------------------------------------------------------------

// miniMapGeometry(opts) -> frozen
//   { durationSec, miniMapWidthPx, scale, timelinePx, viewportPx, viewportX,
//     viewportRatio, warnings }
// The full-timeline overview mapping: timeline duration -> mini-map width
// (scale = miniMapWidthPx / durationSec px per second), the viewport
// rectangle within it (viewportPx = the visible time span * scale;
// viewportX = the scrolled-to time * scale, clamped so the rectangle stays
// inside the strip), and the viewport's fraction of the timeline.
// Degenerate (documented): durationSec <= 0 -> scale 0, the whole (empty)
// timeline collapses to x = 0, viewportPx 0; miniMapWidthPx <= 0 -> scale 0,
// every x maps to time 0. Junk inputs warn + degrade; nothing throws.
export function miniMapGeometry(opts) {
  const { list, push } = makeWarns(opts);
  const o = isObj(opts) ? opts : {};
  if (opts !== undefined && opts !== null && !isObj(opts)) {
    push(`lanemodel: miniMap opts is not an object (${desc(opts)}); using zeros`);
  }
  let durationSec = lmNum(o.durationSec);
  if (o.durationSec !== undefined && durationSec === null) {
    push(`lanemodel: durationSec "${desc(o.durationSec)}" is junk; using 0`);
    durationSec = 0;
  }
  if (durationSec === null || durationSec < 0) durationSec = 0;
  let miniMapWidthPx = lmNum(o.miniMapWidthPx);
  if (o.miniMapWidthPx !== undefined && miniMapWidthPx === null) {
    push(`lanemodel: miniMapWidthPx "${desc(o.miniMapWidthPx)}" is junk; using 0`);
    miniMapWidthPx = 0;
  }
  if (miniMapWidthPx === null || miniMapWidthPx < 0) miniMapWidthPx = 0;

  const scale = miniMapWidthPx > 0 && durationSec > 0 ? miniMapWidthPx / durationSec : 0;
  const timelinePx = miniMapWidthPx; // the full timeline spans the whole strip by construction

  // The viewport rectangle: the visible time span (view opts: zoom +
  // viewportWidth, the same normalization as the lane windows) mapped through
  // the mini-map scale.
  const zoom = pixelsPerSecond(o.zoom, { warn: push });
  let viewportWidthPx = lmNum(o.viewportWidthPx);
  if (o.viewportWidthPx !== undefined && viewportWidthPx === null) {
    push(`lanemodel: viewportWidthPx "${desc(o.viewportWidthPx)}" is junk; using 0`);
    viewportWidthPx = 0;
  }
  if (viewportWidthPx === null || viewportWidthPx < 0) viewportWidthPx = 0;
  // Visible time span = (viewportWidthPx - HEADER_W) / pps, floored at 0
  // (a viewport narrower than the sticky header shows no timeline at all).
  const spanSec = Math.max(0, (viewportWidthPx - LANE_LOD.HEADER_W)) / zoom;
  const viewportPx = scale > 0 ? Math.min(timelinePx, spanSec * scale) : 0;
  let scrollX = lmNum(o.scrollX);
  if (o.scrollX !== undefined && scrollX === null) {
    push(`lanemodel: scrollX "${desc(o.scrollX)}" is junk; using 0`);
    scrollX = 0;
  }
  if (scrollX === null || scrollX < 0) scrollX = 0;
  const viewportX = scale > 0 ? clampNum((scrollX / zoom) * scale, 0, Math.max(0, timelinePx - viewportPx)) : 0;
  const viewportRatio = durationSec > 0
    ? Math.min(1, spanSec / durationSec)
    : 0;
  return deepFreeze({
    durationSec, miniMapWidthPx, scale, timelinePx,
    viewportPx, viewportX, viewportRatio, warnings: list
  });
}

// miniMapXToTime(x, geo) -> number: the timeline time at a mini-map x.
// Junk x -> 0. Clamped to [0, durationSec].
export function miniMapXToTime(x, geo) {
  const g = isObj(geo) ? geo : {};
  const px = lmNum(x) ?? 0;
  const scale = lmNum(g.scale);
  if (scale === null || scale <= 0) return 0;
  const timelinePx = lmNum(g.timelinePx) ?? 0;
  const clamped = clampNum(px, 0, Math.max(0, timelinePx));
  return clamped / scale;
}

// timeToMiniMapX(t, geo) -> number: the mini-map x at a timeline time.
// Junk t -> 0. Clamped to [0, timelinePx].
export function timeToMiniMapX(t, geo) {
  const g = isObj(geo) ? geo : {};
  const time = lmNum(t) ?? 0;
  const scale = lmNum(g.scale);
  if (scale === null || scale <= 0) return 0;
  const durationSec = lmNum(g.durationSec) ?? 0;
  const timelinePx = lmNum(g.timelinePx) ?? 0;
  const clamped = clampNum(time, 0, Math.max(0, durationSec));
  return clamped * scale;
}

// miniMapDragTarget(x, geo) -> number: the drag-target time for a pointer at
// mini-map x (the strip's click/drag handler consumes this). Pure alias of
// miniMapXToTime with the same clamps - a named seam for the S90-B GUI so the
// drag path reads as intent, not arithmetic.
export function miniMapDragTarget(x, geo) {
  return miniMapXToTime(x, geo);
}

// ---------------------------------------------------------------------------
// 9. Keyboard hit-testing at extreme N (spec item 4)
// ---------------------------------------------------------------------------

// locateClipAtTime(track, t) -> integer index: the clip whose span contains
// timeline time t (start <= t < end), else -1. Binary search on starts
// (O(log n)) + the documented O(1) walk-back under the sorted invariant.
export function locateClipAtTime(track, t) {
  if (!isObj(track) || !Array.isArray(track.starts)) return -1;
  const time = lmNum(t);
  if (time === null) return -1;
  const starts = track.starts;
  const ends = Array.isArray(track.ends) ? track.ends : null;
  const n = starts.length;
  if (n === 0) return -1;
  // First index with start > t; the candidate is just before it.
  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] > time) hi = mid; else lo = mid + 1;
  }
  const i = lo - 1;
  if (i < 0) return -1;
  if (ends && !(time < ends[i])) return -1; // past this clip's end (gaps / invariant break)
  return i;
}

// Internal: the alignment target + fully-visible verdict for the clip at
// (ti, ci) of the NORMALIZED layout under the normalized view V. Left-edge
// alignment: scrollX = start * pps - pad puts the clip's content x0
// (HEADER_W + start * pps) at the visible-window left edge (scrollX +
// HEADER_W). 'auto' keeps the current scroll when the clip already intersects
// the tight visible window; fullyVisible compares content coordinates:
// x0 >= viewLeft AND x1 <= viewRight AND the clip fits the visible span.
function alignClipTarget(L, V, ti, ci, pad, mode) {
  const track = L.tracks[ti];
  const start = track.starts[ci];
  const end = track.ends[ci];
  const visible = end >= V.viewLeftTime && start <= V.viewRightTime;
  let target = V.scrollX;
  if (mode === 'align' || !visible) {
    target = clampNum(start * V.pps - pad, 0, V.maxScrollX);
  }
  const fullyVisible = (end - start) * V.pps <= Math.max(0, V.viewportWidth - LANE_LOD.HEADER_W)
    && start * V.pps >= target
    && end * V.pps + LANE_LOD.HEADER_W <= target + V.viewportWidth;
  return { target, fullyVisible, visible };
}

// clipScrollTarget(layout, pos, view, opts) -> frozen
//   { found, trackIndex, clipIndex, scrollX, fullyVisible, warnings }
// The scroll target that brings the clip at pos = { trackIndex, clipIndex }
// into view, clamped to [0, maxScrollX]. Policy (documented):
//   * mode 'auto' (default): if the clip is ALREADY visible in the current
//     view, keep scrollX unchanged (no jump); otherwise align the clip's LEFT
//     edge to the visible-window left edge minus NAV_PAD_PX (opts.padPx).
//   * mode 'align': always compute the left-edge alignment target.
//   * Junk/out-of-range pos -> found false + warning; scrollX falls back to
//     the current clamped scrollX.
// O(1) given the position (index arithmetic + the tight visibility check).
export function clipScrollTarget(layout, pos, view, opts) {
  const { list, push } = makeWarns(opts);
  const L = normalizeLayout(layout, push);
  const V = normalizeView(view, L, push);
  const ti = isObj(pos) && Number.isInteger(pos.trackIndex) ? pos.trackIndex : lmNum(isObj(pos) ? pos.trackIndex : null);
  const ci = isObj(pos) && Number.isInteger(pos.clipIndex) ? pos.clipIndex : lmNum(isObj(pos) ? pos.clipIndex : null);
  const track = ti !== null && ti >= 0 && ti < L.tracks.length ? L.tracks[ti] : null;
  if (!track || ci === null || ci < 0 || ci >= clipCount(track)) {
    push(`lanemodel: clip position ${desc(pos)} is out of range; found false`);
    return deepFreeze({
      found: false, trackIndex: -1, clipIndex: -1,
      scrollX: V.scrollX, fullyVisible: false, warnings: list
    });
  }
  let pad = NAV_PAD_PX;
  if (isObj(opts) && opts.padPx !== undefined) {
    const p = lmNum(opts.padPx);
    if (p === null) push(`lanemodel: padPx "${desc(opts.padPx)}" is junk; using ${NAV_PAD_PX}`);
    else pad = Math.max(0, p);
  }
  const mode = isObj(opts) && opts.mode === 'align' ? 'align' : 'auto';
  const { target, fullyVisible } = alignClipTarget(L, V, ti, ci, pad, mode);
  return deepFreeze({
    found: true, trackIndex: ti, clipIndex: ci,
    scrollX: target, fullyVisible, warnings: list
  });
}

// nextClipTarget(layout, pos, dir, view, opts) -> frozen
//   { found, trackIndex, clipIndex, scrollX, warnings }
// The next (+1) / previous (-1) clip navigation target from pos (the same
// shape clipScrollTarget takes). Complexity (documented): O(1) within a
// track (index arithmetic); at a track boundary the hop scans adjacent tracks
// for a non-empty one - O(tracks), LINEAR-BOUNDED by validate.js
// LIMITS.tracks = 64 (never O(n) in clips). dir junk -> +1 + warning.
// The returned scrollX is the clipScrollTarget 'align' target (navigation
// always brings the target into view).
export function nextClipTarget(layout, pos, dir, view, opts) {
  const { list, push } = makeWarns(opts);
  const L = normalizeLayout(layout, push);
  const V = normalizeView(view, L, push);
  let d = 1;
  if (dir !== undefined && dir !== null) {
    const dn = lmNum(dir);
    if (dn === null || dn === 0) { push(`lanemodel: dir "${desc(dir)}" is junk; using +1`); }
    else d = dn > 0 ? 1 : -1;
  }
  const ti = isObj(pos) && lmNum(pos.trackIndex) !== null ? Math.floor(lmNum(pos.trackIndex)) : null;
  const ci = isObj(pos) && lmNum(pos.clipIndex) !== null ? Math.floor(lmNum(pos.clipIndex)) : null;
  if (ti === null || ti < 0 || ti >= L.tracks.length) {
    push(`lanemodel: navigation start ${desc(pos)} is out of range; found false`);
    return deepFreeze({ found: false, trackIndex: -1, clipIndex: -1, scrollX: V.scrollX, warnings: list });
  }
  const track = L.tracks[ti];
  const n = clipCount(track);
  if (n === 0) {
    push(`lanemodel: navigation start track has no clips; found false`);
    return deepFreeze({ found: false, trackIndex: -1, clipIndex: -1, scrollX: V.scrollX, warnings: list });
  }
  let nti = ti;
  let nci = ci === null || ci < 0 || ci >= n ? (d > 0 ? 0 : n - 1) : ci + d;
  if (nci < 0 || nci >= n) {
    // Boundary hop: scan adjacent tracks for a non-empty one (O(tracks) <= 64,
    // documented linear-bounded).
    let stepped = false;
    for (let k = ti + d; k >= 0 && k < L.tracks.length; k += d) {
      if (clipCount(L.tracks[k]) > 0) {
        nti = k;
        nci = d > 0 ? 0 : clipCount(L.tracks[k]) - 1;
        stepped = true;
        break;
      }
    }
    if (!stepped) {
      return deepFreeze({ found: false, trackIndex: -1, clipIndex: -1, scrollX: V.scrollX, warnings: list });
    }
  }
  // The navigation target always brings the clip into view ('align'). The
  // target math runs on the ALREADY-normalized layout/view (no re-normalize,
  // no shape mismatch - alignClipTarget is the single seam with
  // clipScrollTarget).
  let pad = NAV_PAD_PX;
  if (isObj(opts) && opts.padPx !== undefined) {
    const p = lmNum(opts.padPx);
    if (p === null) push(`lanemodel: padPx "${desc(opts.padPx)}" is junk; using ${NAV_PAD_PX}`);
    else pad = Math.max(0, p);
  }
  const { target } = alignClipTarget(L, V, nti, nci, pad, 'align');
  return deepFreeze({
    found: true, trackIndex: nti, clipIndex: nci,
    scrollX: target, warnings: list
  });
}

// ---------------------------------------------------------------------------
// 10. Virtualization threshold (spec item 5)
// ---------------------------------------------------------------------------

// shouldVirtualize(nClips, opts) -> frozen { virtualize, threshold, nClips,
// warnings }
// The pure predicate: virtualize at nClips >= threshold (the >= boundary is
// the S90-B byte-stability edge - see header §threshold constants). opts.
// threshold overrides VIRTUALIZE_THRESHOLD (junk/<= 0 -> default + warning);
// junk nClips -> 0 + warning (false: an empty timeline never virtualizes).
export function shouldVirtualize(nClips, opts) {
  const { list, push } = makeWarns(opts);
  let threshold = VIRTUALIZE_THRESHOLD;
  if (isObj(opts) && opts.threshold !== undefined && opts.threshold !== null) {
    const t = lmNum(opts.threshold);
    if (t === null || t <= 0) {
      push(`lanemodel: threshold "${desc(opts.threshold)}" is junk; using ${VIRTUALIZE_THRESHOLD}`);
    } else threshold = Math.floor(t);
  }
  let n = lmNum(nClips);
  if (nClips !== undefined && nClips !== null && n === null) {
    push(`lanemodel: nClips "${desc(nClips)}" is junk; using 0`);
    n = 0;
  }
  if (n === null || n < 0) n = 0;
  n = Math.floor(n);
  return deepFreeze({ virtualize: n >= threshold, threshold, nClips: n, warnings: list });
}

// ---------------------------------------------------------------------------
// 11. The executor seam composer: laneDrawPlan
// ---------------------------------------------------------------------------

// laneDrawPlan(layout, view, opts) -> frozen - the ONE call S90-B's draw()
// consults per paint (the seam contract in the header):
//   { virtualize, threshold, nClips, range, metrics, tier, detail, windows,
//     warnings }
// Below the threshold the executor MUST keep the untouched full-render path
// (byte-stability); at/above it may visit `windows` and paint under `detail`.
// Everything here is the same pure math as the individual entry points,
// composed into one frozen result for the paint.
export function laneDrawPlan(layout, view, opts) {
  const { list, push } = makeWarns(opts);
  const L = normalizeLayout(layout, push);
  const V = normalizeView(view, L, push);
  let nClips = 0;
  for (const tr of L.tracks) nClips += clipCount(tr);
  const sv = shouldVirtualize(nClips, { warn: push });
  const range = computeVisibleRange(layout, view, { ...opts, warn: push });
  const { tier, metrics } = laneTierFor(layout, view, { ...opts, warn: push });
  const detail = deepFreeze(laneClipDetail(tier, metrics.pxPerClip));
  return deepFreeze({
    virtualize: sv.virtualize,
    threshold: sv.threshold,
    nClips,
    range,
    metrics,
    tier,
    detail,
    windows: range.tracks,
    warnings: list
  });
}