// texteffects.js - Sprint 81A (task-134): Text Effects engine.
// Pure ESM, no DOM, no FFmpeg, no I/O: a text-effects model (shadow / gradient
// fill / stroke / background shape) that composes with the existing title &
// subtitle styles, plus the generators that turn an effect spec into
//   (a) drawtext option fragments the exporter burns in (effectToDrawtext),
//   (b) the gradient-text filtergraph composite (gradientTextGraph), and
//   (c) ASS override tags + the vector-drawing text for rounded backgrounds
//       (effectToAssOverrides).
//
// ---------- empirical basis (bundled FFmpeg 6.1.1-essentials, gyan.dev,
// libass 0.17.0-63 - probed 2026-12-10 with real 320x180 renders and pixel
// measurement, the same discipline S63/S64/S70/S77 used) ----------
//   * `ffmpeg -h filter=drawtext` (6.1.1) exposes exactly the options used
//     here: shadowx/shadowy <int>, shadowcolor <color>, borderw <int>,
//     bordercolor <color>, box <boolean>, boxcolor <color>, boxborderw
//     <string>.
//   * SHADOW offsets are exact: a white-glyph render bbox (103,70)-(136,98)
//     vs the same glyph drawn black with shadowx=6:shadowy=6:shadowcolor=white
//     on black (bbox 109,76)-(142,104) -> bright-pixel delta exactly (6,6).
//     shadowcolor accepts a name, #RRGGBB, and @alpha suffixes (black,
//     black@0.5, #FF0000 all exit 0); @alpha blends (shadow band avg red
//     123.0 at black@0.5 vs 102.2 opaque, on a 0x808080 background).
//     HONESTY: a drawtext shadow is a hard-offset copy - there is NO blur.
//   * STROKE: borderw=4:bordercolor=yellow@0.8 rendered 898 stroke pixels
//     around the glyphs; @alpha suffixes parse on bordercolor too.
//   * BOX: box=1:boxcolor=red:boxborderw=8 rendered 1966 box pixels;
//     boxcolor=#FF8FC7@0.9 parses; boxcolor=red@0.5 blends (4003 blended-red
//     pixels, 0 pure-red - the alpha is honoured). The box is RECTANGULAR -
//     drawtext cannot round it (see the ass rounded path below).
//   * GRADIENT SOURCE: gradients=c0/c1 + nb_colors=2 + x0/y0/x1/y1 +
//     speed=0.00001 + seed=1 + type=linear is STATIC and deterministic:
//     frame 0 vs frame 59 pixel-diff 0, and two separate runs are
//     byte-identical (rawvideo diff 0). Horizontal red->blue measured:
//     left (248,0,4), right (0,0,254). x0/y0/x1/y1 have a -1..INT_MAX range,
//     so gradientTextGraph() clamps the gradient line to the frame (the
//     angle line through the frame centre, clipped at the edges).
//   * GRADIENT TEXT COMPOSITE (the only honest gradient-fill path):
//     [gradients]format=rgb24 + a white-on-black drawtext MASK format=gray,
//     joined by alphamerge (luma -> alpha), overlaid on the video with
//     overlay=0:0:format=auto. Exit 0; glyph pixels carry the gradient hue
//     (left-half avg r-b +39.9) with ZERO white leftovers - drawtext's
//     fontcolor alone can never gradient-fill one string (it takes a single
//     colour), and libass has no gradient-fill tag either (only solid
//     \c/\1c), so the ass path is a documented BOUNDARY, not a feature.
//   * ASS ROUNDED BACKGROUND (\p1 vector drawing, libass 0.17.0-63):
//     - CRITICAL: the path commands must live OUTSIDE the {} override
//     braces. With the commands inside the braces this build drops the
//     ENTIRE event (verified: even trailing glyphs after the block vanish).
//     - Cubic-bezier (`b`) corners work: a 120x60 rect with r=15 measured
//     7018 fill px vs 7200 for the square (corners cut exactly as predicted
//     ~7007); corner pixels are background, interior pixels are fill.
//     - The fill is the style PrimaryColour, overridable per-event with
//     \1c&HAABBGGRR& (green \1c rendered 7024 px).
//     - \alpha&HHHHHH& is TRANSPARENCY on the fill (H80 -> ~50%: blended
//     (62,190,63) vs expected (64,191,64) over gray 128). An alpha byte
//     inside \1c does NOT blend (renders white) - the engine always uses
//     the separate \alpha tag.
//     - Verified single-block shape: {\1c&H..&[\alpha&H..&]\p1\an7\pos(0,0)}
//     + the path text after the closing brace.
//     - BOUNDARY: \an7\pos(0,0) with ABSOLUTE coordinates is the only
//     reliable anchor in this build - \an5 with relative coordinates put
//     the drawing in the wrong quadrant (bbox (0,0)-(99,49) for pos 100,50).
//     The engine therefore always emits absolute coordinates.
//
// ---------- additive exporter wiring (S81-B or follow-up; NOT done here) --
// This engine only GENERATES option/fragment strings; rendering the effects
// needs mechanical additive cases (like S77-A -> S77-B):
//   1. The effects slot is clip.title.effects (new, additive; absent on old
//      projects). normalizeTextEffects({}) -> every effect off, so
//      effectToDrawtext() returns parts: [] and a title without effects
//      exports BYTE-IDENTICALLY to today's graph.
//   2. titleFilter(): push effectToDrawtext(clip.title.effects, { fontSize:
//      size }).parts into the existing option list. The exporter's hardcoded
//      borderw=2/bordercolor=black@0.45 baseline stays untouched unless
//      S81-B explicitly decides a stroke effect replaces it (this engine
//      never emits "remove" - additions only).
//   3. Rounded background (radius > 0): drawtext box=1 is rectangular, so
//      S81-B renders effectToAssOverrides().drawing as its own ass= pass (or
//      one extra Dialogue in the existing burn-in ASS document) BELOW the
//      text - it needs the text box geometry (measure text_w/text_h the way
//      preview.js does) for opts.width/height.
//   4. Gradient: add the gradients source as an extra lavfi input
//      (gradientTextGraph().input), build the mask stream (a frame-sized
//      black color source + a white drawtext MIRRORING the title's
//      text/x/y/fontsize), then wire .fragments: TE_GRAD = the gradients
//      source output, TE_MASK = the mask stream, TE_BASE = the main video,
//      tout = the gradient-text result overlaid in place of the plain title
//      (the title drawtext itself is replaced by the composite).
//   5. Unknown/junk effect specs must degrade to "off" with a warning (the
//      warnings channel below), never to a broken filter string.
//
// ---------- composition with the existing styles ----------
//   * normalizeTextEffects() also accepts a clip.title-shaped object
//     (store.js makeClip title: {on,text,x,y,size,color,animation,bg,
//     bgColor,bgOpacity,...}) and maps the legacy bg/bgColor/bgOpacity trio
//     onto the background effect when no explicit `background` key is
//     present - so a title's existing background box can be upgraded to the
//     effects model without touching store.js.
//   * ASS colour bytes reuse subtitlestyle.js hexToAssColor() (the
//     &HAABBGGRR convention the exporter's ass path already emits).
//   * Stroke defaults mirror exporter.js titleFilter's baseline border
//     (width 2, black@0.45); background defaults mirror DEFAULT_TITLE's
//     bgColor/bgOpacity (#FF8FC7 @ 0.9); the box pad mirrors the exporter's
//     max(4, round(size*0.35)) formula.

import { clamp, normalizeColor } from './util.js';
import { hexToAssColor } from './subtitlestyle.js';

// ---------- model ----------
export const TEXT_EFFECT_DEFAULTS = Object.freeze({
  shadow: Object.freeze({ on: false, x: 4, y: 4, color: '#000000', opacity: 0.6 }),
  gradient: Object.freeze({ on: false, from: '#FF5C93', to: '#5CC8FF', angle: 0 }),
  stroke: Object.freeze({ on: false, width: 2, color: '#000000', opacity: 0.45 }),
  background: Object.freeze({ on: false, color: '#FF8FC7', opacity: 0.9, radius: 0 })
});
export const TEXT_EFFECT_IDS = Object.freeze(['shadow', 'gradient', 'stroke', 'background']);

const r2 = (n) => Math.round(n * 100) / 100;
const numOpt = (v, dflt) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : dflt);
const p2hex = (n) => {
  const v = Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
  return v.toString(16).padStart(2, '0').toUpperCase();
};

// Colour channel mirroring util.js normalizeColor + subtitlestyle.js
// colorField: empty -> default; valid -> normalised; invalid non-empty ->
// default + warning (the codebase's established warning channel).
function colorField(raw, fallback, label, warn) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return fallback;
  if (/^#[0-9a-fA-F]{3}$/.test(s) || /^#[0-9a-fA-F]{6}$/.test(s) ||
      /^#[0-9a-fA-F]{8}$/.test(s) || /^[a-zA-Z]{3,20}$/.test(s)) {
    return normalizeColor(s, fallback);
  }
  warn(`${label}: ignoring invalid colour ${JSON.stringify(String(raw))}`);
  return fallback;
}

// Numeric field: absent/null/'' -> default; junk -> default + warning;
// out-of-range -> clamped (+ warning when the clamp actually moved it).
function numField(raw, lo, hi, dflt, label, warn, isInt) {
  if (raw == null || raw === '') return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    warn(`text effects: ${label} ${JSON.stringify(String(raw).slice(0, 30))} is not a number - using ${dflt}`);
    return dflt;
  }
  const c = clamp(n, lo, hi);
  if (c !== n) warn(`text effects: ${label} ${n} clamped to ${c}`);
  return isInt ? Math.round(c) : c;
}

// One effect slot: true -> on with defaults; object -> on, merged over the
// defaults; falsy -> off; other truthy junk -> off + warning.
function slot(raw, label, warn) {
  if (raw === true) return { on: true };
  if (raw === false || raw == null) return { on: false };
  if (typeof raw === 'object' && !Array.isArray(raw)) return { on: true, merge: raw };
  warn(`text effects: ${label} ${JSON.stringify(String(raw).slice(0, 30))} is not a boolean/object - treating as off`);
  return { on: false };
}

// ---------------------------------------------------------------------------
// normalizeTextEffects(input, warnings) - junk-tolerant spec model.
// `input` is either { effects: {...} } or a bare shape carrying the effect
// keys directly (shadow/gradient/stroke/background). A clip.title-shaped
// object without a `background` key maps its legacy bg/bgColor/bgOpacity trio
// onto the background effect (composition point - see header). PURE: returns
// fresh objects, never mutates the input; deterministic; junk lands on the
// optional `warnings` array (house channel, cf. normalizeSubtitleStyle).
// ---------------------------------------------------------------------------
export function normalizeTextEffects(input, warnings) {
  const warnArr = Array.isArray(warnings) ? warnings : [];
  const warn = (m) => { warnArr.push(m); };
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) {
    warn(`text effects: ignoring non-object spec ${JSON.stringify(String(input).slice(0, 40))}`);
  }
  const eff = src.effects && typeof src.effects === 'object' && !Array.isArray(src.effects)
    ? src.effects
    : src;
  const bare = eff === src; // legacy title keys only compose on a bare shape

  const out = {};
  for (const id of TEXT_EFFECT_IDS) {
    const d = TEXT_EFFECT_DEFAULTS[id];
    const s = slot(eff[id], id, warn);
    const m = s.merge || {};
    const rec = { on: s.on };
    if (id === 'shadow') {
      rec.x = numField(m.x, -64, 64, d.x, 'shadow.x', warn, true);
      rec.y = numField(m.y, -64, 64, d.y, 'shadow.y', warn, true);
      rec.color = colorField(m.color, d.color, 'shadow.color', warn);
      rec.opacity = Math.round(clamp(numField(m.opacity, 0, 1, d.opacity, 'shadow.opacity', warn, false), 0, 1) * 1000) / 1000;
    } else if (id === 'gradient') {
      rec.from = colorField(m.from, d.from, 'gradient.from', warn);
      rec.to = colorField(m.to, d.to, 'gradient.to', warn);
      // angle wraps into 0..359 (mod BEFORE any clamp: 400 -> 40, -90 -> 270)
      let angle = d.angle;
      if (m.angle != null && m.angle !== '') {
        const a = Number(m.angle);
        if (!Number.isFinite(a)) {
          warn(`text effects: gradient.angle ${JSON.stringify(String(m.angle).slice(0, 30))} is not a number - using ${d.angle}`);
        } else {
          angle = ((Math.round(a) % 360) + 360) % 360;
        }
      }
      rec.angle = angle;
    } else if (id === 'stroke') {
      rec.width = numField(m.width, 0, 64, d.width, 'stroke.width', warn, true);
      rec.color = colorField(m.color, d.color, 'stroke.color', warn);
      rec.opacity = Math.round(clamp(numField(m.opacity, 0, 1, d.opacity, 'stroke.opacity', warn, false), 0, 1) * 1000) / 1000;
    } else { // background
      rec.color = colorField(m.color, d.color, 'background.color', warn);
      rec.opacity = Math.round(clamp(numField(m.opacity, 0, 1, d.opacity, 'background.opacity', warn, false), 0, 1) * 1000) / 1000;
      rec.radius = numField(m.radius, 0, 256, d.radius, 'background.radius', warn, true);
      // legacy title composition: bg/bgColor/bgOpacity map onto this effect
      // when no explicit background key exists (store.js makeClip title shape).
      if (bare && eff.background == null && (src.bg != null || src.bgColor != null || src.bgOpacity != null)) {
        rec.on = src.bg === true;
        if (src.bgColor != null) rec.color = colorField(src.bgColor, d.color, 'background.color', warn);
        if (src.bgOpacity != null) {
          rec.opacity = Math.round(clamp(numField(src.bgOpacity, 0, 1, d.opacity, 'background.opacity', warn, false), 0, 1) * 1000) / 1000;
        }
      }
    }
    out[id] = rec;
  }
  return out;
}

// drawtext colour value: normalised colour + @opacity suffix when the
// opacity is below 1 (the exact shapes the 6.1.1 probes parsed: name,
// #rrggbb, and both with @alpha). An #rrggbbaa alpha byte is dropped - the
// effect's own opacity field is the alpha channel.
function drawtextColor(color, opacity) {
  let c = normalizeColor(color, '#000000');
  if (c.charAt(0) === '#' && c.length === 9) c = c.slice(0, 7);
  const a = clamp(Number(opacity), 0, 1);
  return a < 1 ? `${c}@${r2(a)}` : c;
}

// ---------------------------------------------------------------------------
// roundedRectPath(x, y, w, h, radius) - the ASS \p1 vector-drawing text for a
// rounded rectangle: absolute coordinates, cubic-bezier corners (kappa
// 0.5523), integer output. Radius clamps to min(w,h)/2; radius 0 degrades to
// the plain square path. Empirically verified shape (header): libass 0.17.0-
// 63 renders `b` cubics and cuts the corners exactly as predicted.
// ---------------------------------------------------------------------------
export function roundedRectPath(x, y, w, h, radius) {
  const X = Math.round(Number(x) || 0), Y = Math.round(Number(y) || 0);
  const W = Math.max(1, Math.round(Number(w) || 1)), H = Math.max(1, Math.round(Number(h) || 1));
  const r = clamp(Math.round(Number(radius) || 0), 0, Math.floor(Math.min(W, H) / 2));
  if (r <= 0) {
    return `m ${X} ${Y} l ${X + W} ${Y} l ${X + W} ${Y + H} l ${X} ${Y + H} l ${X} ${Y}`;
  }
  const k = 0.5523 * r;
  const x1 = X + W, y1 = Y + H;
  const R = (n) => Math.round(n);
  return [
    `m ${R(X + r)} ${Y}`,
    `l ${R(x1 - r)} ${Y}`,
    `b ${R(x1 - r + k)} ${Y} ${x1} ${R(Y + r - k)} ${x1} ${R(Y + r)}`,
    `l ${x1} ${R(y1 - r)}`,
    `b ${x1} ${R(y1 - r + k)} ${R(x1 - r + k)} ${y1} ${R(x1 - r)} ${y1}`,
    `l ${R(X + r)} ${y1}`,
    `b ${R(X + r - k)} ${y1} ${X} ${R(y1 - r + k)} ${X} ${R(y1 - r)}`,
    `l ${X} ${R(Y + r)}`,
    `b ${X} ${R(Y + r - k)} ${R(X + r - k)} ${Y} ${R(X + r)} ${Y}`
  ].join(' ');
}

// ---------------------------------------------------------------------------
// gradientTextGraph(gradient, opts) - the gradient-text filtergraph composite
// (drawtext CANNOT gradient-fill one string and libass has NO gradient tag -
// header). opts: { width = 1920, height = 1080, fps = 30 }. Returns a fresh
// object:
//   { kind, input, fragments, labels, notes, warnings }
// `input` is the extra lavfi source string (gradients=...); `fragments` are
// the filter_complex chains that consume it. Placeholders (house pattern, cf.
// kinetictext CENTER_X/CENTER_Y): TE_GRAD = the gradients source output,
// TE_MASK = the white-on-black text mask stream (a frame-sized black color
// source + a drawtext MIRRORING the title's text/x/y/fontsize), TE_BASE =
// the main video, and the composite output label is `tout`.
// The gradient line runs through the frame centre at the effect's angle
// (0 deg = left->right, 90 deg = top->bottom, screen y-down), clipped to the
// frame because gradients' x0/y0/x1/y1 accept -1..INT_MAX only. The source
// is STATIC/deterministic by construction (speed=0.00001, seed=1 - probed:
// frame-invariant, byte-identical across runs).
// ---------------------------------------------------------------------------
export function gradientTextGraph(gradient, opts = {}) {
  const warnings = [];
  const norm = normalizeTextEffects({ gradient }, warnings).gradient;
  const W = Math.round(numOpt(opts.width, 1920));
  const H = Math.round(numOpt(opts.height, 1080));
  const fps = Math.round(numOpt(opts.fps, 30));
  const rad = (norm.angle * Math.PI) / 180;
  const dx = Math.cos(rad), dy = Math.sin(rad);
  const cx = W / 2, cy = H / 2;
  // clip the centre line to the frame rectangle (slab method)
  let t = Infinity;
  if (dx > 1e-9) t = Math.min(t, (W - cx) / dx);
  else if (dx < -1e-9) t = Math.min(t, -cx / dx);
  if (dy > 1e-9) t = Math.min(t, (H - cy) / dy);
  else if (dy < -1e-9) t = Math.min(t, -cy / dy);
  if (!Number.isFinite(t) || t <= 0) t = Math.max(W, H) / 2;
  const x0 = Math.round(cx - dx * t), y0 = Math.round(cy - dy * t);
  const x1 = Math.round(cx + dx * t), y1 = Math.round(cy + dy * t);
  return {
    kind: 'gradient-composite',
    input: `gradients=s=${W}x${H}:r=${fps}:c0=${norm.from}:c1=${norm.to}:nb_colors=2:` +
      `x0=${x0}:y0=${y0}:x1=${x1}:y1=${y1}:speed=0.00001:seed=1:type=linear`,
    fragments: [
      '[TE_GRAD]format=rgb24[tgrad]',
      '[TE_MASK]format=gray[tmask]',
      '[tgrad][tmask]alphamerge[tgt]',
      '[TE_BASE][tgt]overlay=0:0:format=auto[tout]'
    ],
    labels: Object.freeze({ grad: 'TE_GRAD', mask: 'TE_MASK', base: 'TE_BASE', out: 'tout' }),
    geometry: Object.freeze({ x0, y0, x1, y1, angle: norm.angle, width: W, height: H, fps }),
    notes: Object.freeze([
      'drawtext fontcolor takes a single colour - one string can never be gradient-filled directly; libass has no gradient-fill tag either (probed). This composite (gradients source + white-on-black drawtext mask + alphamerge + overlay) is the verified path.',
      'the mask drawtext must mirror the title text/x/y/fontsize with fontcolor=white on a frame-sized black color source; alphamerge turns its luma into the fill alpha.',
      'speed=0.00001 + seed=1 keep the source static and deterministic (probed frame-invariant, byte-identical across runs); gradients x0/y0/x1/y1 refuse values below -1, so the angle line is clipped to the frame.'
    ]),
    warnings
  };
}

// ---------------------------------------------------------------------------
// effectToDrawtext(effect, opts) - the drawtext option payload.
// opts: { fontSize = 64, width = 1920, height = 1080, fps = 30, warnings }.
// Returns a fresh object:
//   { parts, options, gradient, roundedBg, warnings }
// `parts` = ordered drawtext option fragments (shadow -> stroke -> box), the
// exact shapes the 6.1.1 probes rendered. `options` mirrors the emitted
// values by name (null when an option is not emitted). `gradient` carries
// the composite payload when the gradient effect is on (it is NOT a drawtext
// option - see gradientTextGraph). `roundedBg` describes the ass detour when
// background.radius > 0 (drawtext box=1 is rectangular - header). Effects
// that are off (or invisible: zero shadow offset, zero stroke width) emit
// nothing, so a no-effect spec yields parts: [] = byte-identical legacy
// output.
// ---------------------------------------------------------------------------
export function effectToDrawtext(effect, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const warnings = [];
  const sink = Array.isArray(o.warnings) ? o.warnings : null;
  const warn = (m) => { warnings.push(m); if (sink) sink.push(m); };
  const norm = normalizeTextEffects(effect, (m) => warn(m));
  const fontSize = Math.max(1, Math.round(numOpt(o.fontSize, 64)));
  const parts = [];
  const options = {
    shadowx: null, shadowy: null, shadowcolor: null,
    borderw: null, bordercolor: null,
    box: null, boxcolor: null, boxborderw: null
  };

  // shadow: hard-offset copy (no blur exists in drawtext - header)
  const sh = norm.shadow;
  if (sh.on && (sh.x !== 0 || sh.y !== 0)) {
    options.shadowx = sh.x;
    options.shadowy = sh.y;
    options.shadowcolor = drawtextColor(sh.color, sh.opacity);
    parts.push(`shadowx=${sh.x}`, `shadowy=${sh.y}`, `shadowcolor=${options.shadowcolor}`);
  } else if (sh.on) {
    warn('text effects: shadow on with x=0 and y=0 is invisible - no shadow options emitted');
  }

  // stroke / outline
  const st = norm.stroke;
  if (st.on && st.width > 0) {
    options.borderw = st.width;
    options.bordercolor = drawtextColor(st.color, st.opacity);
    parts.push(`borderw=${st.width}`, `bordercolor=${options.bordercolor}`);
  } else if (st.on) {
    warn('text effects: stroke on with width=0 paints no border - no border options emitted');
  }

  // background shape
  const bg = norm.background;
  let roundedBg = null;
  if (bg.on) {
    if (bg.radius > 0) {
      // drawtext's box is rectangular; the rounded shape is an ass vector
      // drawing (verified) - the caller renders effectToAssOverrides().drawing
      // as its own pass with the text-box geometry.
      roundedBg = {
        via: 'ass', radius: bg.radius, color: bg.color, opacity: bg.opacity,
        note: 'drawtext box=1 cannot round corners - render effectToAssOverrides().drawing (ass \\p1 path) as a separate pass below the text'
      };
      warn(`text effects: background radius ${bg.radius} - the drawtext box is rectangular; use the ass rounded-path shape (effectToAssOverrides)`);
    } else {
      // the exporter titleFilter box formula: max(4, round(size*0.35))
      const pad = Math.max(4, Math.round(fontSize * 0.35));
      options.box = true;
      options.boxcolor = drawtextColor(bg.color, bg.opacity);
      options.boxborderw = pad;
      parts.push('box=1', `boxcolor=${options.boxcolor}`, `boxborderw=${pad}`);
    }
  }

  // gradient fill: composite payload, not a drawtext option
  const gradient = norm.gradient.on
    ? gradientTextGraph(norm.gradient, { width: o.width, height: o.height, fps: o.fps })
    : null;

  return { parts, options, gradient, roundedBg, warnings };
}

// ---------------------------------------------------------------------------
// effectToAssOverrides(effect, opts) - the ASS override payload.
// opts: { x = 0, y = 0, width, height, warnings }. Returns a fresh object:
//   { tags, drawing, gradientBoundary, warnings }
// `tags` = override tag blocks (composable with other ASS tags); `drawing` =
// the COMPLETE Dialogue text for the rounded-background event: one tag block
// followed by the \p1 path OUTSIDE the braces - the only shape libass
// 0.17.0-63 renders (header). Requires opts.width/height (the text box the
// background wraps); without them a warning lands and drawing stays null.
// The gradient effect has NO ass representation (libass has no gradient
// tag - probed): `gradientBoundary` explains and points at gradientTextGraph.
// ---------------------------------------------------------------------------
export function effectToAssOverrides(effect, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const warnings = [];
  const sink = Array.isArray(o.warnings) ? o.warnings : null;
  const warn = (m) => { warnings.push(m); if (sink) sink.push(m); };
  const norm = normalizeTextEffects(effect, (m) => warn(m));
  const tags = [];
  let drawing = null;
  let gradientBoundary = null;

  if (norm.gradient.on) {
    gradientBoundary = 'libass has no gradient-fill override tag (probed on 6.1.1 / libass 0.17.0-63: only solid \\c/\\1c) - the verified gradient path is the drawtext-side composite from gradientTextGraph()';
    warn('text effects: gradient fill is not expressible as an ass override tag - use gradientTextGraph()');
  }

  const bg = norm.background;
  if (bg.on && bg.radius > 0) {
    const x = Math.round(Number(o.x) || 0);
    const y = Math.round(Number(o.y) || 0);
    const w = Number(o.width), h = Number(o.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      warn('text effects: rounded background needs opts.width/opts.height (the text box) - no drawing built');
    } else {
      const maxR = Math.floor(Math.min(w, h) / 2);
      let rad = bg.radius;
      if (rad > maxR) {
        warn(`text effects: background radius ${rad} clamped to ${maxR} (min(box)/2)`);
        rad = maxR;
      }
      // ONE tag block: \1c fill + optional \alpha transparency + \p1 mode +
      // \an7\pos(0,0) absolute anchor - the exact verified shape (header).
      // \alpha&HH& is transparency (probed); an alpha byte inside \1c is NOT
      // (it renders white), so the opacity always rides the \alpha tag.
      const fill = hexToAssColor(bg.color, 0); // alpha byte 00 = opaque
      let tag = `{\\1c${fill}&`;
      if (bg.opacity < 1) {
        const alpha = p2hex(Math.round(clamp(1 - bg.opacity, 0, 1) * 255));
        tag += `\\alpha&H${alpha}&`;
      }
      tag += '\\p1\\an7\\pos(0,0)}';
      tags.push(tag);
      drawing = tag + roundedRectPath(x, y, w, h, rad);
    }
  }

  return { tags, drawing, gradientBoundary, warnings };
}