// renderer/js/textlayout.js - Sprint 80A (task-133): Text Layout & Positioning
// engine. Pure ESM, no DOM, no FFmpeg, no I/O. The only imports are util.js
// (normalizeColor - the STABLE DOM-free surface, texttemplates.js precedent)
// and subtitlestyle.js (the S79-A alignment model - layoutToSubtitlePosition
// COMPOSES with SUBTITLE_ALIGNMENT_IDS / styleToAssOverrides instead of
// re-deriving them). Safe in the browser renderer AND the headless CLI,
// unit-testable via node --test.
//
// ---------- what this engine owns ----------
// A text LAYOUT model that sits BESIDE the existing clip.title anchor:
//   - alignment: horizontal (left/center/right) + vertical (top/middle/bottom);
//   - margins (top/right/bottom/left, px);
//   - safe-zone guide specs (title-safe / action-safe as frame RATIOS - the
//     SMPTE-style convention: action-safe 0.9 = 90% of the frame, title-safe
//     0.8 = 80%; presets.js SAFE_ZONES is the platform-UI overlay registry,
//     this is the classic broadcast safe-area inset);
//   - line spacing (lineHeight multiplier of the font size);
//   - letter spacing / word spacing (px, baked into the width estimate);
//   - multi-line box layout (maxCharsPerLine + wrapText greedy word wrap).
//
// ---------- composition points (READ-ONLY sources of truth) ----------
//   * store.js makeClip's clip.title { x, y, size, bg, bgColor, bgOpacity }
//     is the ANCHOR the layout maps onto the frame: title.x/y is the
//     alignment reference point (see ANCHOR SEMANTICS below). store.js
//     rescaleProjectElements re-scales title x/y/size on frame change; this
//     engine is frame-RELATIVE by construction - every position is derived
//     from the frame handed in, so a layout survives any project format
//     without rescaling (the S78-A texttemplates.js frame-scaling precedent
//     solves the same problem for absolute template pixels).
//   * exporter.js titleFilter: drawtext anchor convention `x=<x>-text_w/2`,
//     `y=<y>-text_h/2`, box formula max(4, size*0.35) - mirrored here.
//   * exporter.js subtitleFilters: subtitles center horizontally
//     (`x=(w-text_w)/2`) and sit `bottom` px above the floor; subtitlestyle.js
//     S79-A generalises that to \an1..\an9 + marginLeft/marginRight/bottom.
//     layoutToSubtitlePosition produces exactly that vocabulary.
//
// ---------- baked numeric widths (S77-A determinism) ----------
// kinetictext.js (S77-A) bakes numeric widths into generated expressions
// instead of relying on ffmpeg frame-size variables (text_w/text_h/w/h). This
// engine does the same: estimateTextWidth uses the preview.js/kinetictext.js
// 0.55*size-per-char advance heuristic (+ letterSpacing per char, +
// wordSpacing per space), and layoutToDrawtext returns NUMERIC x/y plus
// numeric per-line widths/positions - the caller can emit `x=<x>:y=<y>`
// directly with no text_w/text_h dependency. The width estimate is
// approximate by design (same honesty note as kinetictext.js: the canvas
// preview measures real text; the baked numbers are deterministic mirrors).
//
// ---------- ANCHOR SEMANTICS ----------
// title.x/y is the reference point the alignment anchors to:
//   hAlign left   -> the text block's LEFT EDGE sits on title.x
//   hAlign center -> the block is CENTERED on title.x
//   hAlign right  -> the block's RIGHT EDGE sits on title.x
//   vAlign top    -> the block's TOP EDGE sits on title.y
//   vAlign middle -> the block is CENTERED on title.y
//   vAlign bottom -> the block's BOTTOM EDGE sits on title.y
// The block is then CLAMPED inside the content rect (safe-zone rect minus
// margins), so an anchor near an edge can never push text off-frame - the
// margins/safe zone win over the anchor. A default title (store's 960/540 on
// a 1920x1080 frame) with the default center/middle layout lands dead centre.
//
// ---------- PURITY ----------
// No fs, no Date.now(), no Math.random(), no uid(); frozen inputs are never
// mutated; results are deep-frozen; the same input always yields a
// deep-equal result (looks.js/texttemplates.js precedent). The canonical
// object is BUILT key by key, so a __proto__ key in untrusted input can never
// leak. Junk NEVER throws: every repair degrades to a default and reports on
// the optional `warnings` array (the codebase's established warning channel -
// subtitlestyle.js normalizeSubtitleStyle precedent).

import { normalizeColor } from './util.js';
import { SUBTITLE_ALIGNMENTS, SUBTITLE_ALIGNMENT_IDS } from './subtitlestyle.js';

// ---------------------------------------------------------------------------
// 1. the layout model
// ---------------------------------------------------------------------------

export const TEXT_LAYOUT_H_ALIGN_IDS = Object.freeze(['left', 'center', 'right']);
export const TEXT_LAYOUT_V_ALIGN_IDS = Object.freeze(['top', 'middle', 'bottom']);
export const TEXT_LAYOUT_SAFE_ZONE_IDS = Object.freeze(['none', 'action', 'title']);

// Safe-zone guide specs as frame ratios (classic broadcast safe areas):
// 'none' = the full frame; 'action' = 90% (5% inset each side); 'title' = 80%
// (10% inset each side). Insets are symmetric, like the SMPTE convention.
export const SAFE_ZONE_RATIOS = Object.freeze({
  none: 1,
  action: 0.9,
  title: 0.8
});

// Hard caps / clamps for untrusted input.
export const TEXT_LAYOUT_LIMITS = Object.freeze({
  marginMax: 100000,
  lineHeight: Object.freeze([0.5, 4]),
  letterSpacing: Object.freeze([0, 100]),
  wordSpacing: Object.freeze([0, 200]),
  maxCharsPerLine: 500,
  boxWidthMax: 100000
});

// Default margins: 48px all round - a round number well clear of the
// exporter's subtitle floor (60) and the title box padding.
export const TEXT_LAYOUT_DEFAULTS = Object.freeze({
  hAlign: 'center',
  vAlign: 'middle',
  margin: Object.freeze({ top: 48, right: 48, bottom: 48, left: 48 }),
  safeZone: 'none',
  lineHeight: 1.2,
  letterSpacing: 0,
  wordSpacing: 0,
  maxCharsPerLine: 0,   // 0 = no wrapping (hard \n breaks only)
  boxWidth: null        // null = auto (frame width - margins); number = px
});

// The reference frame every default is authored against (store's default
// title anchor 960/540 is its centre - the TEXT_TEMPLATE_FRAME precedent).
export const TEXT_LAYOUT_FRAME = Object.freeze({ width: 1920, height: 1080 });

// The preview.js / kinetictext.js advance heuristic (0.55*size per char).
export const CHAR_ADVANCE = 0.55;

// layout -> ASS \an1..\an9 grid (the subtitlestyle.js S79-A alignment model:
// 1=bottom-left .. 9=top-right, 3x3). Row by vAlign, column by hAlign.
export const SUBTITLE_AN_MAP = Object.freeze({
  top: Object.freeze({ left: 7, center: 8, right: 9 }),
  middle: Object.freeze({ left: 4, center: 5, right: 6 }),
  bottom: Object.freeze({ left: 1, center: 2, right: 3 })
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r2 = (n) => Math.round(n * 100) / 100;
const rint = (n) => Math.round(n);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Finite-number coercion with a junk flag (subtitlestyle.js clampNum parity).
const toNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------------------
// 2. normalizeTextLayout
// ---------------------------------------------------------------------------

// normalizeTextLayout(raw, warnings) -> a deep-frozen canonical layout model.
// PURE: returns a NEW object, never mutates the input. Junk degrades to the
// defaults and pushes onto the optional `warnings` array (subtitlestyle.js
// normalizeSubtitleStyle precedent). Deterministic: same input -> same output.
export function normalizeTextLayout(raw, warnings) {
  const warn = Array.isArray(warnings) ? warnings : [];
  const src = isObj(raw) ? raw : {};
  if (raw != null && !isObj(raw)) {
    warn.push(`text layout: ignoring non-object layout ${JSON.stringify(String(raw))}`);
  }
  const d = TEXT_LAYOUT_DEFAULTS;

  const hAlign = TEXT_LAYOUT_H_ALIGN_IDS.includes(src.hAlign)
    ? src.hAlign
    : (src.hAlign == null || src.hAlign === '' ? d.hAlign : (warn.push(`text layout: hAlign "${String(src.hAlign).slice(0, 40)}" is unknown - using center`), d.hAlign));
  const vAlign = TEXT_LAYOUT_V_ALIGN_IDS.includes(src.vAlign)
    ? src.vAlign
    : (src.vAlign == null || src.vAlign === '' ? d.vAlign : (warn.push(`text layout: vAlign "${String(src.vAlign).slice(0, 40)}" is unknown - using middle`), d.vAlign));

  // margins: each side independently; junk/negative -> default + warning.
  const marginIn = isObj(src.margin) ? src.margin : {};
  if (src.margin != null && !isObj(src.margin)) {
    warn.push(`text layout: margin is not an object - using defaults`);
  }
  const marginField = (key) => {
    const v = marginIn[key];
    if (v == null || v === '') return d.margin[key];
    const n = toNum(v);
    if (n == null || n < 0) {
      warn.push(`text layout: margin.${key} ${JSON.stringify(String(v))} is invalid - using ${d.margin[key]}`);
      return d.margin[key];
    }
    if (n > TEXT_LAYOUT_LIMITS.marginMax) {
      warn.push(`text layout: margin.${key} ${JSON.stringify(String(v))} out of range - clamping to ${TEXT_LAYOUT_LIMITS.marginMax}`);
    }
    return rint(clamp(n, 0, TEXT_LAYOUT_LIMITS.marginMax));
  };

  let safeZone = d.safeZone;
  if (src.safeZone != null && src.safeZone !== '') {
    if (TEXT_LAYOUT_SAFE_ZONE_IDS.includes(src.safeZone)) safeZone = src.safeZone;
    else warn.push(`text layout: safeZone "${String(src.safeZone).slice(0, 40)}" is unknown - using none`);
  }

  const lineHeightR = toNum(src.lineHeight);
  let lineHeight = d.lineHeight;
  if (src.lineHeight != null && src.lineHeight !== '') {
    if (lineHeightR == null) warn.push(`text layout: lineHeight ${JSON.stringify(String(src.lineHeight))} is not a number - using ${d.lineHeight}`);
    else {
      if (lineHeightR < TEXT_LAYOUT_LIMITS.lineHeight[0] || lineHeightR > TEXT_LAYOUT_LIMITS.lineHeight[1]) {
        warn.push(`text layout: lineHeight ${JSON.stringify(String(src.lineHeight))} out of range - clamping to ${TEXT_LAYOUT_LIMITS.lineHeight.join('..')}`);
      }
      lineHeight = r2(clamp(lineHeightR, TEXT_LAYOUT_LIMITS.lineHeight[0], TEXT_LAYOUT_LIMITS.lineHeight[1]));
    }
  }

  const spacedField = (key, range, fallback) => {
    const v = src[key];
    if (v == null || v === '') return fallback;
    const n = toNum(v);
    if (n == null || n < 0) {
      warn.push(`text layout: ${key} ${JSON.stringify(String(v))} is invalid - using ${fallback}`);
      return fallback;
    }
    if (n > range[1]) {
      warn.push(`text layout: ${key} ${JSON.stringify(String(v))} out of range - clamping to ${range[1]}`);
    }
    return r2(clamp(n, range[0], range[1]));
  };

  let maxCharsPerLine = d.maxCharsPerLine;
  if (src.maxCharsPerLine != null && src.maxCharsPerLine !== '') {
    const n = toNum(src.maxCharsPerLine);
    if (n == null || n < 0) warn.push(`text layout: maxCharsPerLine ${JSON.stringify(String(src.maxCharsPerLine))} is invalid - using 0 (no wrap)`);
    else {
      if (n > TEXT_LAYOUT_LIMITS.maxCharsPerLine) {
        warn.push(`text layout: maxCharsPerLine ${JSON.stringify(String(src.maxCharsPerLine))} out of range - clamping to ${TEXT_LAYOUT_LIMITS.maxCharsPerLine}`);
      }
      maxCharsPerLine = Math.floor(clamp(n, 0, TEXT_LAYOUT_LIMITS.maxCharsPerLine));
    }
  }

  let boxWidth = d.boxWidth;
  if (src.boxWidth != null && src.boxWidth !== '') {
    const n = toNum(src.boxWidth);
    if (n == null || n <= 0) {
      warn.push(`text layout: boxWidth ${JSON.stringify(String(src.boxWidth))} is invalid - using auto`);
    } else {
      if (n > TEXT_LAYOUT_LIMITS.boxWidthMax) {
        warn.push(`text layout: boxWidth ${JSON.stringify(String(src.boxWidth))} out of range - clamping to ${TEXT_LAYOUT_LIMITS.boxWidthMax}`);
      }
      boxWidth = rint(clamp(n, 1, TEXT_LAYOUT_LIMITS.boxWidthMax));
    }
  }

  // Built key by key - a __proto__ key in the input can never leak.
  return deepFreeze({
    hAlign,
    vAlign,
    margin: deepFreeze({
      top: marginField('top'),
      right: marginField('right'),
      bottom: marginField('bottom'),
      left: marginField('left')
    }),
    safeZone,
    lineHeight,
    letterSpacing: spacedField('letterSpacing', TEXT_LAYOUT_LIMITS.letterSpacing, d.letterSpacing),
    wordSpacing: spacedField('wordSpacing', TEXT_LAYOUT_LIMITS.wordSpacing, d.wordSpacing),
    maxCharsPerLine,
    boxWidth
  });
}

// ---------------------------------------------------------------------------
// 3. safe-zone geometry
// ---------------------------------------------------------------------------

// safeZoneRect(frame, spec) -> the safe-zone rectangle in px { x, y, w, h }.
// `spec` is a SAFE_ZONE_RATIOS id ('none'|'action'|'title'); a numeric ratio
// in (0, 1] is also accepted. Junk spec/ratio -> the full frame (a guide
// never hides content). Insets are symmetric: (1 - ratio) / 2 per side.
export function safeZoneRect(frame, spec) {
  const f = isObj(frame) ? frame : TEXT_LAYOUT_FRAME;
  const W = Math.max(1, toNum(f.width) ?? TEXT_LAYOUT_FRAME.width);
  const H = Math.max(1, toNum(f.height) ?? TEXT_LAYOUT_FRAME.height);
  let ratio = 1;
  if (typeof spec === 'number' && Number.isFinite(spec) && spec > 0 && spec <= 1) ratio = spec;
  else if (Object.prototype.hasOwnProperty.call(SAFE_ZONE_RATIOS, String(spec))) ratio = SAFE_ZONE_RATIOS[String(spec)];
  const ix = (1 - ratio) / 2, iy = (1 - ratio) / 2;
  return {
    x: rint(W * ix),
    y: rint(H * iy),
    w: rint(W * ratio),
    h: rint(H * ratio)
  };
}

// The content rect: the safe-zone rect shrunk by the layout margins.
// Degenerate rects (margins wider than the safe zone) collapse to a centre
// point - the clamp in layoutToDrawtext then centres the block in the safe
// rect rather than producing negative geometry.
function contentRect(safe, margin) {
  const w = Math.max(0, safe.w - margin.left - margin.right);
  const h = Math.max(0, safe.h - margin.top - margin.bottom);
  return {
    x: safe.x + margin.left,
    y: safe.y + margin.top,
    right: safe.x + Math.max(safe.w, margin.left + margin.right),
    bottom: safe.y + Math.max(safe.h, margin.top + margin.bottom),
    w,
    h
  };
}

// ---------------------------------------------------------------------------
// 4. multi-line box layout (wrap + width estimate)
// ---------------------------------------------------------------------------

// wrapText(text, maxChars) -> an array of lines. Greedy word wrap: words are
// packed until maxChars would be exceeded; a single word longer than
// maxChars is hard-split; existing \n hard breaks are preserved as paragraph
// boundaries (each paragraph wraps independently). maxChars <= 0 means no
// wrapping (hard breaks only). Pure + total: junk text -> [''].
export function wrapText(text, maxChars) {
  const s = String(text == null ? '' : text);
  const mc = Math.floor(Number(maxChars) || 0);
  const paragraphs = s.split('\n');
  if (mc <= 0) return paragraphs;
  const lines = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { lines.push(''); continue; }
    let cur = '';
    for (let word of words) {
      // hard-split over-long words into maxChars chunks
      while ([...word].length > mc) {
        const cps = [...word];
        if (cur) { lines.push(cur); cur = ''; }
        lines.push(cps.slice(0, mc).join(''));
        word = cps.slice(mc).join('');
      }
      if (!cur) { cur = word; continue; }
      if ([...cur].length + 1 + [...word].length <= mc) cur += ' ' + word;
      else { lines.push(cur); cur = word; }
    }
    if (cur) lines.push(cur);
  }
  return lines.length ? lines : [''];
}

// estimateTextWidth(text, size, letterSpacing, wordSpacing) -> the baked
// numeric width in px. The 0.55*size-per-char advance heuristic (preview.js
// charsPerLine / kinetictext.js parity) plus letterSpacing per character and
// wordSpacing per space character. Approximate by design (the honesty note
// above); deterministic: same inputs -> same integer.
export function estimateTextWidth(text, size, letterSpacing = 0, wordSpacing = 0) {
  const fs = Math.max(1, toNum(size) ?? 64); // store.makeClip default title size
  const ls = Math.max(0, toNum(letterSpacing) ?? 0);
  const ws = Math.max(0, toNum(wordSpacing) ?? 0);
  const cps = [...String(text == null ? '' : text)];
  let w = 0;
  for (const ch of cps) {
    w += CHAR_ADVANCE * fs + ls;
    if (ch === ' ' || ch === '\u3000') w += ws;
  }
  return rint(w);
}

// ---------------------------------------------------------------------------
// 5. layoutToDrawtext - title positioning
// ---------------------------------------------------------------------------

// layoutToDrawtext(layout, frame, opts) -> a deep-frozen positioning result
// for a title (clip.title) rendered with this layout. COMPOSES with the
// existing title x/y: opts.title carries { x, y, size, bg, bgColor,
// bgOpacity } (store.makeClip's clip.title shape - junk/absent degrades to
// the store defaults 960/540/64), opts.text is the title text for the
// multi-line box layout (falls back to opts.title.text, then '').
//
// The result carries:
//   x, y        - the NUMERIC block-centre anchor (integer-rounded; emit
//                 `x=<x>` / `y=<y>` directly - widths are baked S77-A style,
//                 no text_w/text_h dependency);
//   xExpr, yExpr - the same numbers as strings (drawtext option values);
//   anchorX, anchorY, anchorClamped - the title anchor and whether the
//                 margins/safe zone moved it;
//   content     - the content rect { x, y, right, bottom, w, h } in px;
//   safeZone    - the safe-zone rect { x, y, w, h } in px;
//   block       - { lines, widths, lineYs, width, height }: the baked
//                 multi-line layout (per-line numeric widths + per-line
//                 centre Y);
//   fontSize, lineHeightPx, textWidth, textHeight - the baked metrics;
//   box         - { enabled, color, opacity, borderw } box parameters
//                 (exporter.js titleFilter parity: max(4, size*0.35));
//   layout      - the normalized layout model.
// opts (all optional): { title, text, warnings }. Junk NEVER throws.
export function layoutToDrawtext(layout, frame, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : [];
  const L = normalizeTextLayout(layout, warnings);

  const f = isObj(frame) ? frame : null;
  if (frame != null && !isObj(frame)) {
    warnings.push(`text layout: frame is not an object - using ${TEXT_LAYOUT_FRAME.width}x${TEXT_LAYOUT_FRAME.height}`);
  }
  let W = f ? toNum(f.width) : null;
  let H = f ? toNum(f.height) : null;
  if (W == null || W <= 0) {
    if (f) warnings.push(`text layout: frame.width ${JSON.stringify(String(f.width))} is invalid - using ${TEXT_LAYOUT_FRAME.width}`);
    W = TEXT_LAYOUT_FRAME.width;
  }
  if (H == null || H <= 0) {
    if (f) warnings.push(`text layout: frame.height ${JSON.stringify(String(f.height))} is invalid - using ${TEXT_LAYOUT_FRAME.height}`);
    H = TEXT_LAYOUT_FRAME.height;
  }

  // The existing title anchor + metrics (store.makeClip shape; junk -> defaults).
  const t = isObj(o.title) ? o.title : {};
  if (o.title != null && !isObj(o.title)) warnings.push('text layout: title is not an object - using store defaults');
  const size = Math.max(1, rint(toNum(t.size) ?? 64));
  const anchorX = rint(toNum(t.x) ?? W / 2);
  const anchorY = rint(toNum(t.y) ?? H / 2);

  // Multi-line box layout + baked widths.
  const text = typeof o.text === 'string' ? o.text
    : (typeof t.text === 'string' ? t.text : '');
  const lines = wrapText(text, L.maxCharsPerLine);
  const widths = lines.map(ln => estimateTextWidth(ln, size, L.letterSpacing, L.wordSpacing));
  const blockWidth = Math.max(1, ...widths);
  const lineHeightPx = Math.max(1, rint(size * L.lineHeight));
  const blockHeight = Math.max(1, lines.length * lineHeightPx);

  // Geometry: safe zone -> content rect -> anchored block, clamped inside.
  const safe = safeZoneRect({ width: W, height: H }, L.safeZone);
  const content = contentRect(safe, L.margin);

  // Horizontal: the anchor is the alignment reference point.
  let cx;
  if (L.hAlign === 'left') cx = anchorX + blockWidth / 2;
  else if (L.hAlign === 'right') cx = anchorX - blockWidth / 2;
  else cx = anchorX;
  // Vertical: same convention.
  let cy;
  if (L.vAlign === 'top') cy = anchorY + blockHeight / 2;
  else if (L.vAlign === 'bottom') cy = anchorY - blockHeight / 2;
  else cy = anchorY;

  // Clamp the block inside the content rect (margins/safe zone win over the
  // anchor). A block wider/taller than the content rect centres in it.
  const clampCenter = (c, lo, hi, size) => {
    if (size >= hi - lo) return (lo + hi) / 2;
    return clamp(c, lo + size / 2, hi - size / 2);
  };
  const contentW = content.right - content.x;
  const contentH = content.bottom - content.y;
  const rawCx = cx, rawCy = cy;
  cx = clampCenter(cx, content.x, content.right, blockWidth);
  cy = clampCenter(cy, content.y, content.bottom, blockHeight);
  // Degenerate content rect (collapsed margins): centre in the safe rect.
  if (contentW <= 0) cx = safe.x + safe.w / 2;
  if (contentH <= 0) cy = safe.y + safe.h / 2;

  const x = rint(cx);
  const y = rint(cy);
  const anchorClamped = x !== rint(rawCx) || y !== rint(rawCy);

  // Per-line centre Y (top of the block + half a line, stepping by lineHeight).
  const top = y - blockHeight / 2;
  const lineYs = lines.map((_, i) => rint(top + lineHeightPx * (i + 0.5)));

  // Box parameters (exporter.js titleFilter parity).
  const bg = t.bg === true;
  const boxColor = normalizeColor(
    typeof t.bgColor === 'string' && t.bgColor ? t.bgColor : '#FF8FC7',
    '#FF8FC7'
  );
  const opacityRaw = toNum(t.bgOpacity);
  const boxOpacity = r2(opacityRaw == null ? 0.9 : clamp(opacityRaw, 0, 1));

  return deepFreeze({
    x,
    y,
    xExpr: String(x),
    yExpr: String(y),
    anchorX,
    anchorY,
    anchorClamped,
    safeZone: safe,
    content: { x: content.x, y: content.y, right: content.right, bottom: content.bottom, w: contentW, h: contentH },
    block: {
      lines,
      widths,
      lineYs,
      width: blockWidth,
      height: blockHeight
    },
    fontSize: size,
    lineHeightPx,
    textWidth: blockWidth,
    textHeight: blockHeight,
    box: {
      enabled: bg,
      color: boxColor,
      opacity: boxOpacity,
      borderw: Math.max(4, rint(size * 0.35))
    },
    layout: L
  });
}

// ---------------------------------------------------------------------------
// 6. layoutToSubtitlePosition - subtitle positioning
// ---------------------------------------------------------------------------

// layoutToSubtitlePosition(layout, frame, opts) -> the subtitle positioning
// derived from the layout, COMPOSING with subtitlestyle.js's S79-A alignment
// model (the \an1..\an9 grid - SUBTITLE_ALIGNMENTS/SUBTITLE_ALIGNMENT_IDS
// are imported and validated against, never re-derived). Result:
//   alignment      - the \an code (1..9) for this hAlign/vAlign pair;
//   alignmentLabel - the SUBTITLE_ALIGNMENTS label ('Bottom center' etc.);
//   margins        - { left, right, vertical, fromTop }: horizontal margins
//                    and the vertical margin. libass measures \margin's third
//                    value from the ALIGNED edge: for top alignments it is a
//                    top margin (fromTop: true), for bottom/middle a bottom
//                    margin (the subtitlestyle.js `bottom` vocabulary).
//   marginTag      - the exact `{\\margin(l,r,v)}` override tag shape
//                    subtitlestyle.js styleToAssOverrides emits;
//   stylePatch     - a subtitleStyle patch { alignment, marginLeft,
//                    marginRight, bottom } consumable by subtitlestyle.js
//                    normalizeSubtitleStyle / styleToAssOverrides /
//                    styleToForceStyle unchanged. NOTE: for top alignments
//                    `bottom` carries the TOP margin number (libass reads it
//                    from the top edge via \an7-9); the field name is the
//                    historical subtitlestyle vocabulary.
// opts (all optional): { warnings }. frame is used to sanity-clamp the
// vertical margin into the frame (junk frame -> the reference frame).
export function layoutToSubtitlePosition(layout, frame, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : [];
  const L = normalizeTextLayout(layout, warnings);

  const f = isObj(frame) ? frame : null;
  let H = f ? toNum(f.height) : null;
  if (H == null || H <= 0) H = TEXT_LAYOUT_FRAME.height;

  const an = SUBTITLE_AN_MAP[L.vAlign][L.hAlign];
  // The S79-A registry is the source of truth - every mapped code must exist.
  if (!SUBTITLE_ALIGNMENT_IDS.includes(an)) {
    warnings.push(`text layout: internal alignment map produced \\an${an} (not in the S79-A registry) - using 2`);
  }
  const safeAn = SUBTITLE_ALIGNMENT_IDS.includes(an) ? an : 2;
  const entry = SUBTITLE_ALIGNMENTS.find(a => a.n === safeAn);

  const fromTop = L.vAlign === 'top';
  const left = L.margin.left;
  const right = L.margin.right;
  // Vertical margin: top alignments measure from the top edge, everything
  // else from the floor (the subtitlestyle.js `bottom` vocabulary). Clamped
  // into the frame so a junk margin can never exceed it.
  const vertical = rint(clamp(fromTop ? L.margin.top : L.margin.bottom, 0, Math.max(0, H)));

  return deepFreeze({
    alignment: safeAn,
    alignmentLabel: entry ? entry.label : 'Bottom center',
    margins: { left, right, vertical, fromTop },
    marginTag: `{\\margin(${left},${right},${vertical})}`,
    stylePatch: deepFreeze({
      alignment: safeAn,
      marginLeft: left,
      marginRight: right,
      bottom: vertical
    })
  });
}