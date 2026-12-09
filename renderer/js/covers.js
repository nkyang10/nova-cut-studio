// covers.js - thumbnail & cover studio engine (Sprint 14A, engine half).
// The pure brain of the cover modal: platform size registry, five cover
// templates as PURE geometry layouts (cards.js introLayout/outroLayout style),
// deterministic A/B variant sets (YouTube "Test & Compare" parity, N10
// research) and slug-safe filenames. No DOM, no node: the only import is the
// pure brand-kit data in presets.js.
//
// Block contract (consumed by the GUI renderer glue, not by this module):
//   every layout returns an ordered list of positioned primitives, in PAINTER
//   order - background first, decoration next, all text blocks last:
//   { kind: 'text'|'rect'|'circle'|'arrow',
//     role: 'background'|'panel'|'accent'|'face'|'badge'|'decoration'
//           |'headline'|'subtext'|'caption'|'label',
//     x, y,          // block CENTRE, px
//     w, h,          // axis-aligned bounding box, px (arrow: w/h are the
//                    //   in-frame box; `rotate` says which way the tip points)
//     text?,         // text blocks only: ONE line (layouts emit one block
//                    //   per wrapped line, so no \n ever appears in text)
//     fontSize?, color: '#rrggbb', align: 'center', rotate? }
//
// Safe zones (N10 research): YouTube/Reels/Square UI covers the outer margins
// of a frame, so every template declares an inner zone (fractions of W/H via
// template.zone(W, H, opts)) and keeps ALL text inside it. buildCoverPlan
// exposes the zone in px as plan.zone so tests and the GUI guide overlay can
// draw it. Geometry is deterministic: same opts -> deep-equal plan, no
// Math.random, no Date, junk opts are repaired (with warnings), never thrown.
import { BRAND_PALETTES, paletteById } from './presets.js';

// ---------- platform sizes ----------
export const COVER_SIZES = {
  youtube: { id: 'youtube', name: 'YouTube 16:9', width: 1280, height: 720 },
  shorts: { id: 'shorts', name: 'Shorts / Reels 9:16', width: 1080, height: 1920 },
  igSquare: { id: 'igSquare', name: 'IG Square 1:1', width: 1080, height: 1080 },
  igPortrait: { id: 'igPortrait', name: 'IG Portrait 4:5', width: 1080, height: 1350 }
};

export const COVER_SIZE_IDS = Object.keys(COVER_SIZES);

// Lookup with a youtube fallback. Returns { size, unknown } so buildCoverPlan
// can raise the warning flag while the returned size stays a clean registry
// entry (unknown ids also cover prototype-ish keys like 'constructor').
export function coverSizeById(id) {
  const known = typeof id === 'string' && Object.prototype.hasOwnProperty.call(COVER_SIZES, id);
  const size = known ? { ...COVER_SIZES[id] } : { ...COVER_SIZES.youtube };
  return { size, unknown: !known };
}

// ---------- text caps (code-point safe, emoji ok) ----------
export const MAX_HEADLINE_CHARS = 60;
export const MAX_SUBTEXT_CHARS = 48;
export const MAX_LABEL_CHARS = 24;
export const MAX_NUMBER_CHARS = 6;

// Geometry constants shared by every layout. Text block width is estimated
// from the character count (CHAR_W * fontSize per character), the same
// trick cards.js uses when it sizes title blocks - no canvas measuring here.
const CHAR_W = 0.58;
const LINE_H = 1.22;

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

function fitSize(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.round(clamp(n, lo, hi));
}

// Sanitise a frame dimension; junk falls back to the 16:9 cover default.
function safeDim(v, fallback) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 64 ? n : fallback;
}

// Word wrap with code-point counting, mirroring wrapSubText in subtitles.js
// but hardened: a single token longer than maxChars is hard-split so no line
// (and therefore no text block) can ever exceed the zone width.
function wrapLines(text, maxChars) {
  const m = Math.max(4, Math.floor(maxChars));
  const toks = [];
  for (const t of String(text == null ? '' : text).split(/\s+/).filter(Boolean)) {
    const chars = [...t];
    if (chars.length <= m) toks.push(t);
    else for (let i = 0; i < chars.length; i += m) toks.push(chars.slice(i, i + m).join(''));
  }
  const lines = [];
  let cur = '';
  for (const t of toks) {
    if (!cur) cur = t;
    else if ([...(cur + ' ' + t)].length <= m) cur += ' ' + t;
    else { lines.push(cur); cur = t; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

// Shrink the font until the wrapped block fits maxH (character-count
// estimates only - deterministic, never throws).
function fitTextLines(text, size, maxW, maxH, minSize) {
  const t = String(text == null ? '' : text);
  const wrap = sz => wrapLines(t, maxW / (sz * CHAR_W));
  let s = Math.max(minSize, Math.round(size));
  let lines = wrap(s);
  let guard = 0;
  while (lines.length * s * LINE_H > maxH && s > minSize && guard++ < 60) {
    s = Math.max(minSize, Math.round(s * 0.88));
    lines = wrap(s);
  }
  return { lines, size: s };
}

// One text block per line, centred on (cx, topY + i*lh + lh/2).
function stackTextBlocks(lines, size, cx, topY, color, role, opts = {}) {
  const lh = size * (opts.lh || LINE_H);
  const out = [];
  lines.forEach((ln, i) => {
    if (!ln) return;
    out.push({
      kind: 'text', role,
      x: Math.round(cx),
      y: Math.round(topY + lh * i + lh / 2),
      w: Math.max(1, Math.round([...ln].length * size * CHAR_W)),
      h: Math.max(1, Math.round(lh)),
      text: ln,
      fontSize: Math.max(1, Math.round(size)),
      color,
      align: 'center'
    });
  });
  return out;
}

function rectBlock(cx, cy, w, h, color, role) {
  return {
    kind: 'rect', role,
    x: Math.round(cx), y: Math.round(cy),
    w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)),
    color
  };
}

function circleBlock(cx, cy, d, color, role) {
  return {
    kind: 'circle', role,
    x: Math.round(cx), y: Math.round(cy),
    w: Math.max(1, Math.round(d)), h: Math.max(1, Math.round(d)),
    color
  };
}

// rotate: degrees, 0 = tip points right, 90 = down, 180 = left, 270 = up.
// w/h stay the axis-aligned in-frame bounding box whatever the rotation.
function arrowBlock(cx, cy, len, thickness, rotate, color) {
  const horizontal = rotate === 0 || rotate === 180;
  return {
    kind: 'arrow', role: 'decoration',
    x: Math.round(cx), y: Math.round(cy),
    w: Math.max(1, Math.round(horizontal ? len : thickness)),
    h: Math.max(1, Math.round(horizontal ? thickness : len)),
    rotate,
    color
  };
}

function bgRect(w, h, palette) {
  return {
    kind: 'rect', role: 'background',
    x: Math.round(w / 2), y: Math.round(h / 2), w, h,
    color: palette.from
  };
}

// Keep text blocks inside the declared safe zone (and, transitively, the
// frame); shapes only need to stay in-frame.
function clampIntoZone(b, Z) {
  const loX = Z.x + b.w / 2, hiX = Z.x + Z.w - b.w / 2;
  b.x = Math.round(hiX >= loX ? clamp(b.x, loX, hiX) : Z.x + Z.w / 2);
  const loY = Z.y + b.h / 2, hiY = Z.y + Z.h - b.h / 2;
  b.y = Math.round(hiY >= loY ? clamp(b.y, loY, hiY) : Z.y + Z.h / 2);
}

function clampIntoFrame(b, w, h) {
  b.x = Math.round(clamp(b.x, b.w / 2, w - b.w / 2));
  b.y = Math.round(clamp(b.y, b.h / 2, h - b.h / 2));
}

function sealBlocks(blocks, Z, w, h) {
  for (const b of blocks) {
    if (b.kind === 'text') clampIntoZone(b, Z);
    else if (b.role !== 'background') clampIntoFrame(b, w, h);
  }
  return blocks;
}

function zonePx(f, w, h) {
  return {
    x: Math.round(f.x * w), y: Math.round(f.y * h),
    w: Math.round(f.w * w), h: Math.round(f.h * h)
  };
}

// Palette a layout draws with (buildCoverPlan always passes a resolved one;
// direct layout() callers may not, so fall back to the first brand palette).
function pal(opts) {
  return opts && opts.palette && typeof opts.palette === 'object' ? opts.palette : BRAND_PALETTES[0];
}

// ---------- shared face-side geometry (face-circle + arrow-callout) ----------
// The text zone is the inner safe rectangle on the side OPPOSITE the face:
// 16:9/square -> face right, text left (mirrored: face left, text right);
// vertical -> face top, text below (mirrored: face bottom, text above).
function sideZoneFrac(vertical, mirror) {
  if (!vertical) {
    return mirror ? { x: 0.50, y: 0.12, w: 0.44, h: 0.76 } : { x: 0.06, y: 0.12, w: 0.44, h: 0.76 };
  }
  return mirror ? { x: 0.08, y: 0.10, w: 0.84, h: 0.30 } : { x: 0.08, y: 0.50, w: 0.84, h: 0.26 };
}

function faceCore(opts, w, h) {
  const vertical = h > w;
  const mirror = !!(opts && opts.mirror);
  const unit = Math.min(w, h);
  const d = Math.round(unit * (vertical ? 0.48 : 0.38));
  const m = Math.round(unit * 0.06);
  let fcx, fcy;
  if (!vertical) {
    fcx = mirror ? m + d / 2 : w - m - d / 2;
    fcy = h / 2;
  } else {
    fcx = w / 2;
    fcy = mirror ? h - m - d / 2 : m + d / 2;
  }
  return { vertical, mirror, unit, d, fcx: clamp(fcx, d / 2, w - d / 2), fcy: clamp(fcy, d / 2, h - d / 2) };
}

// Text stack (headline + optional subtext) centred inside the zone.
function sideText(opts, Z, w, headlineFactor, minSize) {
  const gap = Math.max(8, Math.round(Math.min(w, Z.h) * 0.03));
  const hasSub = typeof opts.subtext === 'string' && opts.subtext.trim() !== '';
  const subSize = hasSub ? fitSize(w * 0.04, 14, 72) : 0;
  const subLines = hasSub ? wrapLines(opts.subtext, Z.w / (subSize * CHAR_W)) : [];
  const subH = subLines.length * subSize * 1.35;
  const availH = Math.max(24, Z.h - (hasSub ? subH + gap : 0));
  const hl = fitTextLines(opts.headline, w * headlineFactor, Z.w, availH, minSize);
  const hlH = hl.lines.length * hl.size * LINE_H;
  const totalH = hlH + (hasSub ? gap + subH : 0);
  const stackTop = totalH <= Z.h ? Z.y + (Z.h - totalH) / 2 : Z.y;
  const cx = Z.x + Z.w / 2;
  const blocks = stackTextBlocks(hl.lines, hl.size, cx, stackTop, opts.palette ? opts.palette.ink : BRAND_PALETTES[0].ink, 'headline');
  let cursor = stackTop + hlH;
  if (hasSub) {
    cursor += gap;
    blocks.push(...stackTextBlocks(subLines, subSize, cx, cursor, opts.palette ? opts.palette.ink : BRAND_PALETTES[0].ink, 'subtext'));
  }
  return blocks;
}

// ---------- layouts ----------
// bold-banner: giant headline lower-third + accent bar + optional subtext.
// The whole stack is bottom-aligned inside the zone; the accent bar sits
// below it (default) or above it (variant alternation via opts.accentPos).
function boldBannerLayout(opts, W, H) {
  const w = safeDim(W, 1280), h = safeDim(H, 720);
  const p = pal(opts);
  const unit = Math.min(w, h);
  const Z = zonePx({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 }, w, h);
  const gap = Math.max(8, Math.round(unit * 0.035));
  const barH = Math.max(6, Math.round(unit * 0.024));
  const barW = Math.round(Math.min(Z.w * 0.52, w * 0.44));
  const above = opts.accentPos === 'above';
  const hasSub = typeof opts.subtext === 'string' && opts.subtext.trim() !== '';
  const subSize = hasSub ? fitSize(w * 0.042, 14, 84) : 0;
  const subLines = hasSub ? wrapLines(opts.subtext, Z.w / (subSize * CHAR_W)) : [];
  const subH = subLines.length * subSize * 1.35;
  const barSlot = barH + gap;
  const subSlot = hasSub ? subH + gap : 0;
  const availH = Math.max(24, Z.h - (above ? 0 : barSlot) - subSlot);
  const hl = fitTextLines(opts.headline, w * ([...String(opts.headline == null ? '' : opts.headline)].length > 16 ? 0.08 : 0.108), Z.w, availH, 20);
  const hlH = hl.lines.length * hl.size * LINE_H;
  const totalH = hlH + subSlot + (above ? 0 : barSlot);
  const stackTop = totalH <= Z.h ? Z.y + Z.h - totalH : Z.y; // lower third
  const cx = Z.x + Z.w / 2;
  const texts = [];
  let cursor = stackTop;
  texts.push(...stackTextBlocks(hl.lines, hl.size, cx, cursor, p.ink, 'headline'));
  cursor += hlH;
  if (hasSub) {
    cursor += gap;
    texts.push(...stackTextBlocks(subLines, subSize, cx, cursor, p.ink, 'subtext'));
  }
  // shapes before text (painter order): the bar sits above or below the stack
  const blocks = [bgRect(w, h, p)];
  blocks.push(above
    ? rectBlock(cx, Z.y + barH / 2, barW, barH, p.accent, 'accent')
    : rectBlock(cx, Z.y + Z.h - barH / 2, barW, barH, p.accent, 'accent'));
  blocks.push(...texts);
  return sealBlocks(blocks, Z, w, h);
}

// face-circle: circular face frame (right side for 16:9/square, top for
// vertical; mirrored variants flip the side) + headline left/below.
function faceCircleLayout(opts, W, H) {
  const w = safeDim(W, 1280), h = safeDim(H, 720);
  const p = pal(opts);
  const core = faceCore(opts, w, h);
  const Z = zonePx(sideZoneFrac(core.vertical, core.mirror), w, h);
  const innerD = Math.round(core.d * 0.5);
  const blocks = [
    bgRect(w, h, p),
    circleBlock(core.fcx, core.fcy, core.d, p.accent, 'face'),
    circleBlock(core.fcx, core.fcy, innerD, p.to, 'decoration'),
    ...sideText(opts, Z, w, core.vertical ? 0.085 : 0.075, 16)
  ];
  return sealBlocks(blocks, Z, w, h);
}

// arrow-callout: arrow shape pointing at the face circle + bold text in the
// zone on the opposite side. Mirror flips the whole composition.
function arrowCalloutLayout(opts, W, H) {
  const w = safeDim(W, 1280), h = safeDim(H, 720);
  const p = pal(opts);
  const core = faceCore(opts, w, h);
  const Z = zonePx(sideZoneFrac(core.vertical, core.mirror), w, h);
  const innerD = Math.round(core.d * 0.5);
  const minLen = Math.max(12, Math.round(core.unit * 0.06));
  const maxLen = Math.round(core.unit * 0.45);
  const thickness = Math.max(8, Math.round(core.unit * 0.045));
  let arrow;
  if (!core.vertical) {
    // horizontal: tip points at the face (right by default, left mirrored)
    const from = core.mirror ? core.fcx + core.d / 2 : Z.x + Z.w;
    const to = core.mirror ? Z.x : core.fcx - core.d / 2;
    const len = clamp(to - from, minLen, maxLen);
    arrow = arrowBlock((from + to) / 2, core.fcy, len, thickness, core.mirror ? 180 : 0, p.accent);
  } else {
    // vertical: tip points up at a top face (default) or down at a bottom one
    const from = core.mirror ? Z.y + Z.h : core.fcy + core.d / 2;
    const to = core.mirror ? core.fcy - core.d / 2 : Z.y;
    const len = clamp(to - from, minLen, maxLen);
    arrow = arrowBlock(core.fcx, (from + to) / 2, len, thickness, core.mirror ? 90 : 270, p.accent);
  }
  const blocks = [
    bgRect(w, h, p),
    circleBlock(core.fcx, core.fcy, core.d, p.accent, 'face'),
    circleBlock(core.fcx, core.fcy, innerD, p.to, 'decoration'),
    arrow,
    ...sideText(opts, Z, w, core.vertical ? 0.085 : 0.075, 16)
  ];
  return sealBlocks(blocks, Z, w, h);
}

// split-compare: two panels (before/after labels) + a central VS badge, with
// an optional headline strip on top. Panels sit side by side on 16:9/square,
// stacked on vertical sizes.
function splitCompareLayout(opts, W, H) {
  const w = safeDim(W, 1280), h = safeDim(H, 720);
  const p = pal(opts);
  const unit = Math.min(w, h);
  const vertical = h > w;
  const Z = zonePx({ x: 0.08, y: 0.10, w: 0.84, h: 0.72 }, w, h);
  const gap = Math.max(8, Math.round(unit * 0.03));
  const before = String(opts.before == null || opts.before === '' ? 'BEFORE' : opts.before);
  const after = String(opts.after == null || opts.after === '' ? 'AFTER' : opts.after);
  // optional headline strip at the top of the zone
  const hl = opts.headline ? fitTextLines(opts.headline, w * 0.05, Z.w, Z.h * 0.22, 14) : null;
  const hlH = hl ? hl.lines.length * hl.size * LINE_H : 0;
  const panelTop = Z.y + (hl ? hlH + gap : 0);
  const panelAreaH = Math.max(48, Z.y + Z.h - panelTop);
  let panels;
  if (!vertical) {
    const pw = Math.round((Z.w - gap) / 2);
    const ph = Math.round(panelAreaH);
    panels = [
      { cx: Z.x + pw / 2, cy: panelTop + ph / 2, w: pw, h: ph },
      { cx: Z.x + Z.w - pw / 2, cy: panelTop + ph / 2, w: pw, h: ph }
    ];
  } else {
    const ph = Math.round((panelAreaH - gap) / 2);
    panels = [
      { cx: Z.x + Z.w / 2, cy: panelTop + ph / 2, w: Math.round(Z.w), h: ph },
      { cx: Z.x + Z.w / 2, cy: panelTop + panelAreaH - ph / 2, w: Math.round(Z.w), h: ph }
    ];
  }
  // labels hug the top of each panel
  const labelSize = fitSize(Math.min(panels[0].w * 0.14, panels[0].h * 0.2), 14, 76);
  const labelChars = panels[0].w * 0.84 / (labelSize * CHAR_W);
  const labelLines = [wrapLines(before, labelChars), wrapLines(after, labelChars)];
  // VS badge at the centre of the panel area
  const badgeD = Math.max(Math.round(unit * 0.14), Math.round(Math.min(Z.w, panelAreaH) * 0.24));
  const badgeCx = Z.x + Z.w / 2;
  const badgeCy = Math.round(panelTop + panelAreaH / 2);
  const vsSize = Math.max(12, Math.round(badgeD * 0.4));
  const blocks = [
    bgRect(w, h, p),
    rectBlock(panels[0].cx, panels[0].cy, panels[0].w, panels[0].h, p.to, 'panel'),
    rectBlock(panels[1].cx, panels[1].cy, panels[1].w, panels[1].h, p.accent, 'panel'),
    circleBlock(badgeCx, badgeCy, badgeD, p.ink, 'badge')
  ];
  if (hl) blocks.push(...stackTextBlocks(hl.lines, hl.size, badgeCx, Z.y, p.ink, 'headline'));
  panels.forEach((panel, i) => {
    const topY = panel.cy - panel.h / 2 + Math.round(unit * 0.04);
    blocks.push(...stackTextBlocks(labelLines[i], labelSize, panel.cx, topY, p.ink, 'label', { lh: 1.3 }));
  });
  blocks.push(...stackTextBlocks(['VS'], vsSize, badgeCx, badgeCy - (vsSize * LINE_H) / 2, p.from, 'label'));
  return sealBlocks(blocks, Z, w, h);
}

// big-number: giant numeral (opts.number) + accent bar + caption line, the
// whole stack centred in the zone.
function bigNumberLayout(opts, W, H) {
  const w = safeDim(W, 1280), h = safeDim(H, 720);
  const p = pal(opts);
  const unit = Math.min(w, h);
  const Z = zonePx({ x: 0.08, y: 0.10, w: 0.84, h: 0.72 }, w, h);
  const gap = Math.max(8, Math.round(unit * 0.035));
  const barH = Math.max(6, Math.round(unit * 0.022));
  const barW = Math.round(Math.min(Z.w * 0.4, w * 0.36));
  const num = String(opts.number == null || opts.number === '' ? '10' : opts.number);
  let size = fitSize(Math.min(Z.w * 0.45, Z.h * 0.55), 40, Math.round(h * 0.42));
  let guard = 0;
  while ([...num].length * size * 0.6 > Z.w && size > 40 && guard++ < 40) {
    size = Math.max(40, Math.round(size * 0.9));
  }
  const numH = Math.round(size * 1.15);
  const hasCap = typeof opts.caption === 'string' && opts.caption.trim() !== '';
  const capSize = hasCap ? fitSize(w * 0.045, 16, 84) : 0;
  const capLines = hasCap ? wrapLines(opts.caption, Z.w / (capSize * CHAR_W)) : [];
  const capH = capLines.length * capSize * 1.35;
  const totalH = numH + gap + barH + (hasCap ? gap + capH : 0);
  const stackTop = totalH <= Z.h ? Z.y + (Z.h - totalH) / 2 : Z.y;
  const cx = Z.x + Z.w / 2;
  const barCy = stackTop + numH + gap + barH / 2;
  const capTop = stackTop + numH + gap + barH + gap;
  // shapes before text (painter order)
  const blocks = [bgRect(w, h, p), rectBlock(cx, barCy, barW, barH, p.accent, 'accent')];
  blocks.push(...stackTextBlocks([num], size, cx, stackTop, p.ink, 'headline', { lh: 1.15 }));
  if (hasCap) blocks.push(...stackTextBlocks(capLines, capSize, cx, capTop, p.ink, 'caption'));
  return sealBlocks(blocks, Z, w, h);
}

// ---------- template catalogue ----------
// Each template is { id, name, description, defaults, zone(W,H,opts),
// layout(opts, W, H) -> blocks }. `defaults.headline` is the fallback used
// when no headline is given; `optionalHeadline` templates simply skip the
// headline block instead of warning.
export const COVER_TEMPLATES = [
  {
    id: 'bold-banner',
    name: 'Bold banner',
    description: 'Giant lower-third headline with an accent bar and optional subtext - the classic clicky cover.',
    defaults: { headline: 'BOLD IDEA HERE' },
    zone: () => ({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 }),
    layout: boldBannerLayout
  },
  {
    id: 'face-circle',
    name: 'Face circle',
    description: 'Circular face frame on the side (16:9) or top (vertical) with the headline beside/below it.',
    defaults: { headline: 'MEET ME' },
    zone: (W, H, opts) => sideZoneFrac(H > W, !!(opts && opts.mirror)),
    layout: faceCircleLayout
  },
  {
    id: 'arrow-callout',
    name: 'Arrow callout',
    description: 'Bold arrow pointing at the face circle with punchy text on the opposite side.',
    defaults: { headline: 'LOOK HERE' },
    zone: (W, H, opts) => sideZoneFrac(H > W, !!(opts && opts.mirror)),
    layout: arrowCalloutLayout
  },
  {
    id: 'split-compare',
    name: 'Split compare',
    description: 'Two before/after panels with a central VS badge - optional headline strip on top.',
    defaults: { headline: '', optionalHeadline: true },
    zone: () => ({ x: 0.08, y: 0.10, w: 0.84, h: 0.72 }),
    layout: splitCompareLayout
  },
  {
    id: 'big-number',
    name: 'Big number',
    description: 'Giant numeral with an accent bar and a caption line - listicles and countdowns.',
    defaults: { headline: '', optionalHeadline: true, caption: 'reasons you need this' },
    zone: () => ({ x: 0.08, y: 0.10, w: 0.84, h: 0.72 }),
    layout: bigNumberLayout
  }
];

export const COVER_TEMPLATE_IDS = COVER_TEMPLATES.map(t => t.id);

function templateByIdLocal(id) {
  return COVER_TEMPLATES.find(t => t.id === id) || null;
}

// ---------- option repair helpers ----------
// Code-point-safe cap (emoji count as one character), whitespace-normalised,
// same philosophy as capText in templates.js.
function capCodepoints(v, max, label, warnings) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const chars = [...s];
  if (chars.length > max) {
    warnings.push(`${label}: text truncated from ${chars.length} to ${max} characters`);
    return chars.slice(0, max).join('');
  }
  return s;
}

// Palette resolution via paletteById: unknown ids fall back to the first
// brand palette (with a warning); custom {from,to,accent,ink} objects are
// accepted when all four stops are valid #rrggbb.
function resolveCoverPalette(v, warnings) {
  if (v == null || v === '') return { ...paletteById() };
  if (typeof v === 'string') {
    if (!BRAND_PALETTES.some(p => p.id === v)) {
      warnings.push(`palette "${v}" is unknown - falling back to "${BRAND_PALETTES[0].id}"`);
    }
    return { ...paletteById(v) };
  }
  if (typeof v === 'object') {
    const hex = s => typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.trim());
    if (hex(v.from) && hex(v.to) && hex(v.accent) && hex(v.ink)) {
      return {
        id: typeof v.id === 'string' && v.id ? v.id : 'custom',
        from: v.from.trim(), to: v.to.trim(), accent: v.accent.trim(), ink: v.ink.trim()
      };
    }
    warnings.push(`palette object needs valid #rrggbb from/to/accent/ink - falling back to "${BRAND_PALETTES[0].id}"`);
    return { ...paletteById() };
  }
  warnings.push('palette must be a palette id or object - falling back to the default palette');
  return { ...paletteById() };
}

// Numeral sanitiser for big-number: keeps digits/%/./+ and short latin
// tokens, caps length, and repairs junk to the default with a warning.
function sanitizeNumber(v, warnings) {
  if (v == null || v === '') return '10';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) {
      warnings.push('number: value is not finite - using "10"');
      return '10';
    }
    return String(Math.trunc(v));
  }
  const s = String(v).trim();
  const cleaned = [...s].filter(ch => /[0-9%+.a-zA-Z]/.test(ch)).slice(0, MAX_NUMBER_CHARS).join('');
  if (!cleaned || !/[0-9]/.test(cleaned)) {
    warnings.push('number: value is junk - using "10"');
    return '10';
  }
  return cleaned;
}

// ---------- plan builder ----------
/**
 * Build a cover plan. Pure + deterministic: same input -> deep-equal plan.
 * @param {object} [input]
 * @param {string} [input.template]  one of COVER_TEMPLATE_IDS (unknown -> first + warning)
 * @param {string} [input.size]      one of COVER_SIZE_IDS (unknown -> youtube + warning)
 * @param {string} [input.headline]  capped at MAX_HEADLINE_CHARS code points (emoji ok)
 * @param {string} [input.subtext]   optional supporting line
 * @param {number|string} [input.number]  big-number numeral
 * @param {string|object} [input.palette] brand palette id or {from,to,accent,ink}
 * @param {number|string} [input.variant] variant index: odd -> mirrored layout
 *   (face-circle / arrow-callout) and accent bar above the headline
 *   (bold-banner); even -> defaults.
 * @param {string} [input.before] [input.after]  split-compare panel labels
 * @param {string} [input.caption]  big-number caption (headline is used when absent)
 * @returns {{template: string, size: object, blocks: object[], zone: object,
 *   warnings: string[], headline: string, variant: (number|null)}}
 */
export function buildCoverPlan(input = {}) {
  const opts = input && typeof input === 'object' ? input : {};
  const warnings = [];

  // template (unknown -> first, with a warning unless nothing was given)
  let template = templateByIdLocal(opts.template);
  if (!template) {
    if (opts.template != null && opts.template !== '') {
      warnings.push(`template "${String(opts.template)}" is unknown - using "${COVER_TEMPLATES[0].id}"`);
    }
    template = COVER_TEMPLATES[0];
  }

  // size (absent -> youtube silently; unknown -> youtube with a warning flag)
  const sizeRes = coverSizeById(opts.size);
  if (sizeRes.unknown && opts.size != null && opts.size !== '') {
    warnings.push(`size "${String(opts.size)}" is unknown - using "youtube"`);
  }
  const W = sizeRes.size.width, H = sizeRes.size.height;

  // variant index (junk -> ignored)
  let variant = null;
  if (opts.variant != null && opts.variant !== '') {
    const v = Number(opts.variant);
    if (Number.isFinite(v)) variant = Math.max(0, Math.round(v));
    else warnings.push(`variant "${String(opts.variant)}" is not a number - ignoring`);
  }
  const mirror = variant != null && variant % 2 === 1;

  // palette
  const palette = resolveCoverPalette(opts.palette, warnings);

  // texts (code-point capped, repaired not thrown)
  let headline = capCodepoints(opts.headline, MAX_HEADLINE_CHARS, 'headline', warnings);
  if (!headline && !template.defaults.optionalHeadline) {
    headline = template.defaults.headline || '';
    warnings.push(`headline missing - using default "${headline}"`);
  }
  const subtext = capCodepoints(opts.subtext, MAX_SUBTEXT_CHARS, 'subtext', warnings);
  const before = capCodepoints(opts.before, MAX_LABEL_CHARS, 'before label', warnings) || 'BEFORE';
  const after = capCodepoints(opts.after, MAX_LABEL_CHARS, 'after label', warnings) || 'AFTER';
  let caption = capCodepoints(opts.caption, MAX_SUBTEXT_CHARS, 'caption', warnings);
  if (!caption) caption = headline || template.defaults.caption || '';

  const layoutOpts = {
    headline, subtext, palette,
    number: template.id === 'big-number' ? sanitizeNumber(opts.number, warnings) : undefined,
    mirror,
    accentPos: variant != null && variant % 2 === 1 ? 'above' : 'below',
    before, after,
    caption: template.id === 'big-number' ? caption : undefined
  };

  const blocks = template.layout(layoutOpts, W, H);
  const zone = zonePx(template.zone(W, H, layoutOpts), W, H);
  return {
    template: template.id,
    size: { ...sizeRes.size },
    blocks,
    zone,
    warnings,
    headline,
    variant
  };
}

// ---------- A/B variant sets ----------
const VARIANT_LETTERS = 'ABCDE';

/**
 * Deterministic A/B variant set for Test & Compare style export. Variants
 * alternate (index-driven, never random):
 *   - palette rotation: the next palettes in BRAND_PALETTES from the base
 *     palette (base palette id wins; unknown/absent starts at the first),
 *   - headline case: as-is on even indices, UPPERCASE on odd ones,
 *   - layout mirror: odd indices mirror face-circle / arrow-callout,
 *   - accent bar position: odd indices move the bold-banner bar above.
 * @param {number} [count=3]  clamped to 1..5
 * @param {object} [base]     buildCoverPlan opts (minus variant)
 * @returns {{name: string, plan: object}[]} names like "Cover A"
 */
export function buildVariantSet(count = 3, base = {}) {
  let n = Math.floor(Number(count));
  if (!Number.isFinite(n)) n = 3;
  n = clamp(n, 1, 5);
  const b = base && typeof base === 'object' ? base : {};
  let idx = 0;
  if (typeof b.palette === 'string') {
    const i = BRAND_PALETTES.findIndex(p => p.id === b.palette);
    if (i >= 0) idx = i;
  } else if (b.palette && typeof b.palette === 'object') {
    const i = BRAND_PALETTES.findIndex(p => p.id === b.palette.id);
    if (i >= 0) idx = i;
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const palette = BRAND_PALETTES[(idx + i) % BRAND_PALETTES.length];
    const headline = i % 2 === 1 && typeof b.headline === 'string' ? b.headline.toUpperCase() : b.headline;
    const plan = buildCoverPlan({ ...b, variant: i, palette: palette.id, headline });
    out.push({ name: `Cover ${VARIANT_LETTERS[i]}`, plan });
  }
  return out;
}

// ---------- filename slug (mirrors cardFileName in cards.js) ----------
function slugify(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Slug-safe filename for a cover plan, e.g. "10-tips-tonight-cover-youtube".
 * Falls back to "cover" when the headline slugs to nothing (emoji-only etc).
 */
export function coverFileName(plan, sizeId) {
  let headline = plan && plan.headline != null ? String(plan.headline) : '';
  if (!headline && plan && Array.isArray(plan.blocks)) {
    const first = plan.blocks.find(b => b && b.kind === 'text' && b.text);
    if (first) headline = String(first.text);
  }
  const base = slugify(headline).slice(0, 40) || 'cover';
  const sizeRaw = sizeId != null && sizeId !== '' ? sizeId : (plan && plan.size && plan.size.id) || 'youtube';
  const size = slugify(sizeRaw) || 'cover';
  return `${base}-cover-${size}`;
}

// ---------- GUI helpers (appended in Sprint 14B - still pure, no canvas/DOM) ----------
// The Cover Studio renderer glue in app.js asks these questions instead of
// duplicating engine knowledge. All of them are total + deterministic and
// never throw, mirroring the repair philosophy above.

// Which text fields the Cover Studio form should show for a template.
// Derived from what each layout actually reads: bold-banner / face-circle /
// arrow-callout take headline + subtext, split-compare takes an optional
// headline strip + the two panel labels, big-number takes the numeral +
// caption. Unknown ids get all-false (buildCoverPlan repairs the template
// anyway). Returns a fresh object every call.
export function coverFieldsForTemplate(templateId) {
  const id = typeof templateId === 'string' ? templateId : '';
  switch (id) {
    case 'bold-banner':
    case 'face-circle':
    case 'arrow-callout':
      return { headline: true, subtext: true, number: false, beforeAfter: false, caption: false };
    case 'split-compare':
      return { headline: true, subtext: false, number: false, beforeAfter: true, caption: false };
    case 'big-number':
      return { headline: false, subtext: false, number: true, beforeAfter: false, caption: true };
    default:
      return { headline: false, subtext: false, number: false, beforeAfter: false, caption: false };
  }
}

// Letterbox-fit geometry for previewing a cover inside a fixed-size canvas
// (template mini thumbnails, the variant strip, the modal preview): uniform
// scale + centring offsets in canvas px. Any non-finite or non-positive
// dimension yields { scale: 0, dx: 0, dy: 0 } so the caller skips painting
// instead of drawing NaN.
export function coverPreviewFit(planW, planH, canvasW, canvasH) {
  const pw = Number(planW), ph = Number(planH);
  const cw = Number(canvasW), ch = Number(canvasH);
  if (![pw, ph, cw, ch].every(v => Number.isFinite(v) && v > 0)) {
    return { scale: 0, dx: 0, dy: 0 };
  }
  const scale = Math.min(cw / pw, ch / ph);
  return { scale, dx: (cw - pw * scale) / 2, dy: (ch - ph * scale) / 2 };
}

// Cover-crop source rectangle for drawing an image of iw x ih into a dest box
// of dw x dh without distortion: the source is centred and cropped on the
// overflowing axis (the classic object-fit: cover math). Any non-finite or
// non-positive dimension yields the zero rect { sx: 0, sy: 0, sw: 0, sh: 0 }
// so the caller skips the draw.
export function coverImageCrop(iw, ih, dw, dh) {
  const a = Number(iw), b = Number(ih), c = Number(dw), d = Number(dh);
  if (![a, b, c, d].every(v => Number.isFinite(v) && v > 0)) {
    return { sx: 0, sy: 0, sw: 0, sh: 0 };
  }
  const scale = Math.max(c / a, d / b);
  const sw = c / scale, sh = d / scale;
  return { sx: (a - sw) / 2, sy: (b - sh) / 2, sw, sh };
}

// ---------- frame image layer (Sprint 14B decision (a)) ----------
// The engine stays vector-first: the layouts above never emit images. The
// Cover Studio "Use current frame" button captures the preview canvas as a
// dataURL and hands it to coverWithFrame, which returns a NEW plan carrying
// one minimal 'image' block - the only extension to the block contract,
// documented here so the shipped layouts stay untouched:
//   { kind: 'image', role: 'face' | 'background', x, y, w, h, src, clip }
//   - role 'face', clip 'circle': the captured frame fills the template's
//     face circle (face-circle / arrow-callout). It is inserted in painter
//     order right after the face circle AND any inner decoration circles
//     sharing its centre (the placeholder rings), so it covers the rings but
//     never the headline text.
//   - role 'background', clip 'rect': templates without a face circle use the
//     frame as the full-bleed backdrop - the palette background rect is
//     dropped so the image is what shows through.
// The renderer glue draws the image (circular clip + cover-crop via
// coverImageCrop); this module only computes geometry. Junk dataUrl or junk
// plan -> the input plan is returned as-is (deep-equal), nothing is thrown.
export function coverWithFrame(plan, dataUrl) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.blocks)) return plan;
  const src = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (!src.startsWith('data:image/')) return plan;
  const blocks = plan.blocks.map(b => (b && typeof b === 'object') ? { ...b } : b);
  const faceIdx = blocks.findIndex(b => b && b.kind === 'circle' && b.role === 'face');
  if (faceIdx >= 0) {
    const face = blocks[faceIdx];
    let insertAt = faceIdx + 1;
    while (insertAt < blocks.length && blocks[insertAt] && blocks[insertAt].kind === 'circle'
      && blocks[insertAt].x === face.x && blocks[insertAt].y === face.y) insertAt++;
    blocks.splice(insertAt, 0, {
      kind: 'image', role: 'face', clip: 'circle',
      x: face.x, y: face.y, w: face.w, h: face.h, src
    });
  } else {
    const w = plan.size && Number(plan.size.width);
    const h = plan.size && Number(plan.size.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return plan;
    // no face circle: the frame replaces the palette backdrop
    const kept = blocks.filter(b => !(b && b.role === 'background'));
    kept.unshift({
      kind: 'image', role: 'background', clip: 'rect',
      x: Math.round(w / 2), y: Math.round(h / 2), w: Math.round(w), h: Math.round(h), src
    });
    return {
      ...plan,
      blocks: kept,
      warnings: Array.isArray(plan.warnings) ? [...plan.warnings] : []
    };
  }
  return {
    ...plan,
    blocks,
    warnings: Array.isArray(plan.warnings) ? [...plan.warnings] : []
  };
}

// Collision-free export filename for one entry of an A/B variant set: the
// plan slug plus the variant letter ("...-cover-youtube-a"). Junk entries
// degrade to the plain coverFileName fallback.
export function coverVariantFileName(entry, sizeId) {
  const plan = entry && typeof entry === 'object' && entry.plan ? entry.plan : null;
  const name = entry && entry.name != null ? String(entry.name) : '';
  const m = name.match(/([A-Z])\s*$/);
  const base = coverFileName(plan, sizeId);
  return m ? `${base}-${m[1].toLowerCase()}` : base;
}

// ---------- context previews (appended in Sprint 23A - still pure) ----------
// Thumbnail Context Previews (N16 research: TubeBuddy-style A/B testing +
// context preview workflows). Each COVER_CONTEXTS entry is PURE geometry
// describing where a cover thumb sits inside a platform-UI mockup frame:
// a feed row, a sidebar tile, a search results row, the IG profile grid and
// the Reels grid. Everything below is total, deterministic and junk-tolerant,
// mirroring the repair philosophy above.
//
// SCALE CONVENTION: registry geometry is stored in LOGICAL px (platform
// proportions); coverContextFrame multiplies every rect by `scale`
// (default 2 - a 2x/retina mockup) and rounds to whole canvas px. Callers
// paint the mockup at frame.w x frame.h and draw the sampled cover (see
// coverThumbRect) into the thumb rect, then fill the textLines with their
// own placeholder text.
//
// CROP RULES (coverThumbRect's `source`, in cover-plan px):
//   - 'full'                (16:9 contexts): sample the ENTIRE plan - the
//                           plan already carries the 16:9 (or chosen) frame,
//                           no crop at all.
//   - 'square-center'       (igGrid): centred square crop, side = min(W, H);
//                           the sides (or top/bottom) overflow and are cut.
//   - 'portrait-9-16-center' (reelsGrid): centred 9:16 crop -
//                           w = min(W, H * 9/16), h = min(H, W * 16/9),
//                           centred on both axes.
export const COVER_CONTEXT_DEFAULT_SCALE = 2;
export const COVER_CONTEXT_SCALE_RANGE = { min: 0.25, max: 8 };

export const COVER_CONTEXTS = {
  youtubeFeed: {
    id: 'youtubeFeed',
    name: 'YouTube feed row',
    // logical mockup canvas (a wide feed row on a 1280-ish desktop)
    width: 480, height: 140,
    // 16:9 thumb on the left: 224/126 = 16:9
    thumb: { x: 10, y: 8, w: 224, h: 126 },
    // ordered top-to-bottom: two title lines + one channel/stats line
    textLines: [
      { x: 244, y: 14, w: 226, h: 16 },
      { x: 244, y: 36, w: 180, h: 16 },
      { x: 244, y: 62, w: 150, h: 12 }
    ],
    grid: null,
    crop: 'full'
  },
  youtubeSidebar: {
    id: 'youtubeSidebar',
    name: 'YouTube sidebar tile',
    // logical mockup canvas (the small "Up next" sidebar tile)
    width: 240, height: 80,
    // small 16:9 thumb: 96/54 = 16:9
    thumb: { x: 8, y: 12, w: 96, h: 54 },
    textLines: [
      { x: 112, y: 16, w: 120, h: 14 },
      { x: 112, y: 38, w: 96, h: 12 },
      { x: 112, y: 56, w: 72, h: 10 }
    ],
    grid: null,
    crop: 'full'
  },
  youtubeSearch: {
    id: 'youtubeSearch',
    name: 'YouTube search results row',
    // logical mockup canvas (one results-list row)
    width: 560, height: 110,
    // 16:9 thumb: 160/90 = 16:9
    thumb: { x: 8, y: 10, w: 160, h: 90 },
    // ordered top-to-bottom: title line + two meta lines
    textLines: [
      { x: 176, y: 14, w: 370, h: 16 },
      { x: 176, y: 42, w: 300, h: 12 },
      { x: 176, y: 62, w: 240, h: 12 }
    ],
    grid: null,
    crop: 'full'
  },
  igGrid: {
    id: 'igGrid',
    name: 'Instagram profile grid',
    // logical mockup canvas: 3x3 square cells (96) with 4px gaps/margins
    width: 296, height: 296,
    // the centre cell is the highlighted one (the cover under review)
    thumb: { x: 104, y: 104, w: 96, h: 96 },
    // a grid tile carries no text placeholders
    textLines: [],
    grid: { cols: 3, rows: 3, cell: { w: 96, h: 96 }, gap: 4, highlight: 'center' },
    crop: 'square-center'
  },
  reelsGrid: {
    id: 'reelsGrid',
    name: 'Instagram Reels grid',
    // logical mockup canvas: 2x2 cells (90x160 = 9:16) with 4px gaps/margins
    width: 192, height: 332,
    // the first (top-left) cell carries the cover under review
    thumb: { x: 4, y: 4, w: 90, h: 160 },
    textLines: [],
    grid: { cols: 2, rows: 2, cell: { w: 90, h: 160 }, gap: 4, highlight: 'first' },
    crop: 'portrait-9-16-center'
  }
};

export const COVER_CONTEXT_IDS = Object.keys(COVER_CONTEXTS);

// Lookup with a youtubeFeed fallback, mirroring coverSizeById: unknown ids
// (including prototype-ish keys like 'constructor') resolve to the first
// context while the returned flag lets callers raise the warning.
function coverContextById(id) {
  const known = typeof id === 'string' && Object.prototype.hasOwnProperty.call(COVER_CONTEXTS, id);
  const context = known ? { ...COVER_CONTEXTS[id] } : { ...COVER_CONTEXTS.youtubeFeed };
  return { context, unknown: !known };
}

// Scale one logical rect into canvas px.
function scaleRect(r, scale) {
  return {
    x: Math.round(r.x * scale),
    y: Math.round(r.y * scale),
    w: Math.max(1, Math.round(r.w * scale)),
    h: Math.max(1, Math.round(r.h * scale))
  };
}

// Safety net: keep a rect fully inside the frame even if rounding at odd
// scales nudged an edge out by a pixel (registry geometry is in-frame by
// design, so this rarely fires).
function clampRectInFrame(r, fw, fh) {
  const w = Math.min(r.w, fw);
  const h = Math.min(r.h, fh);
  return {
    x: clamp(r.x, 0, Math.max(0, fw - w)),
    y: clamp(r.y, 0, Math.max(0, fh - h)),
    w, h
  };
}

/**
 * Mockup-frame geometry for one preview context. Pure + deterministic.
 * @param {string} [contextId] one of COVER_CONTEXT_IDS (unknown -> youtubeFeed + warning)
 * @param {number} [scale=COVER_CONTEXT_DEFAULT_SCALE] mockup scale multiplier;
 *   junk repaired to the default (warning), out-of-range values clamped to
 *   COVER_CONTEXT_SCALE_RANGE (warning)
 * @returns {{context: string, frame: {w: number, h: number},
 *   thumb: {x: number, y: number, w: number, h: number},
 *   textLines: {x: number, y: number, w: number, h: number}[],
 *   warnings: string[]}}
 */
export function coverContextFrame(contextId, scale) {
  const warnings = [];
  const res = coverContextById(contextId);
  if (res.unknown && contextId != null && contextId !== '') {
    warnings.push(`context "${String(contextId)}" is unknown - using "youtubeFeed"`);
  }
  // scale repair: junk (incl. booleans - Number(true) === 1 must not sneak
  // through as a valid scale) -> default; out of range -> clamped
  let s = Number(scale);
  if (scale == null || scale === '' || typeof scale === 'boolean' || !Number.isFinite(s) || s <= 0) {
    if (scale != null && scale !== '') {
      warnings.push(`scale "${String(scale)}" is not a positive number - using ${COVER_CONTEXT_DEFAULT_SCALE}`);
    }
    s = COVER_CONTEXT_DEFAULT_SCALE;
  } else {
    const { min, max } = COVER_CONTEXT_SCALE_RANGE;
    const c = clamp(s, min, max);
    if (c !== s) {
      warnings.push(`scale ${s} clamped to ${c}`);
      s = c;
    }
  }
  const ctx = res.context;
  const frame = { w: Math.round(ctx.width * s), h: Math.round(ctx.height * s) };
  const thumb = clampRectInFrame(scaleRect(ctx.thumb, s), frame.w, frame.h);
  const textLines = ctx.textLines.map(t => clampRectInFrame(scaleRect(t, s), frame.w, frame.h));
  return { context: ctx.id, frame, thumb, textLines, warnings };
}

// Resolve the source dimensions of a cover plan, accepting BOTH input
// conventions buildCoverPlan understands: a built plan (plan.size carries the
// resolved registry entry) or raw opts ({ size: '<size id>' }). Junk size
// ids fall back to youtube with a warning, exactly like buildCoverPlan;
// absent size falls back silently.
function coverPlanDims(plan, warnings) {
  if (plan && typeof plan === 'object') {
    const s = plan.size;
    if (s && typeof s === 'object') {
      const w = Number(s.width), h = Number(s.height);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { w, h };
    }
    const r = coverSizeById(s);
    if (r.unknown && s != null && s !== '') {
      warnings.push(`size "${String(s)}" is unknown - using "youtube"`);
    }
    return { w: r.size.width, h: r.size.height };
  }
  return { w: COVER_SIZES.youtube.width, h: COVER_SIZES.youtube.height };
}

/**
 * The source rect of a cover plan to sample for a context (px in the plan's
 * own coordinate space; the crop rules are documented on COVER_CONTEXTS).
 * @param {object} [plan] built cover plan OR buildCoverPlan opts (junk -> youtube dims)
 * @param {string} [contextId] one of COVER_CONTEXT_IDS (unknown -> youtubeFeed + warning)
 * @returns {{context: string, crop: string, source: {x: number, y: number, w: number, h: number},
 *   warnings: string[]}}
 */
export function coverThumbRect(plan, contextId) {
  const warnings = [];
  const res = coverContextById(contextId);
  if (res.unknown && contextId != null && contextId !== '') {
    warnings.push(`context "${String(contextId)}" is unknown - using "youtubeFeed"`);
  }
  const { w, h } = coverPlanDims(plan, warnings);
  const crop = res.context.crop;
  let source;
  if (crop === 'square-center') {
    const side = Math.min(w, h);
    source = { x: (w - side) / 2, y: (h - side) / 2, w: side, h: side };
  } else if (crop === 'portrait-9-16-center') {
    const sw = Math.min(w, (h * 9) / 16);
    const sh = Math.min(h, (w * 16) / 9);
    source = { x: (w - sw) / 2, y: (h - sh) / 2, w: sw, h: sh };
  } else {
    // 'full': the 16:9 plan IS the thumb source - no crop
    source = { x: 0, y: 0, w, h };
  }
  return { context: res.context.id, crop, source, warnings };
}

// Base slug for a plan, mirroring coverFileName's base rules (headline or
// first text block -> slugify -> cap 40 -> 'cover' fallback), plus a
// trailing-hyphen trim so a 40-char slice can never end the name with '-'.
function coverBaseSlug(plan) {
  let headline = plan && plan.headline != null ? String(plan.headline) : '';
  if (!headline && plan && Array.isArray(plan.blocks)) {
    const first = plan.blocks.find(b => b && b.kind === 'text' && b.text);
    if (first) headline = String(first.text);
  }
  const base = slugify(headline).slice(0, 40).replace(/-+$/, '');
  return base || 'cover';
}

/**
 * Slug-safe export names for one context of an A/B variant set, aligned to
 * TubeBuddy-style "test this cover in context" workflows: one name per
 * variant in the form "{slug}-cover-{variant}-{context}" (e.g.
 * "my-big-idea-cover-a-youtubefeed"). The variant letter mirrors
 * coverVariantFileName's convention (trailing capital of the entry name,
 * falling back to the set position A..E); the slug rules mirror
 * coverFileName. Unknown context ids fall back to "youtubeFeed" (so the
 * suffix is "youtubefeed"); junk sets degrade to an empty array.
 * @param {object[]|object} [variantSetName] buildVariantSet() entries (or a single entry)
 * @param {string} [contextId] one of COVER_CONTEXT_IDS
 * @returns {string[]}
 */
export function contextPackNames(variantSetName, contextId) {
  let entries;
  if (Array.isArray(variantSetName)) entries = variantSetName;
  else if (variantSetName && typeof variantSetName === 'object'
    && (variantSetName.plan || variantSetName.name != null)) entries = [variantSetName];
  else entries = [];
  const ctx = coverContextById(contextId).context;
  const ctxSlug = slugify(ctx.id) || 'youtubefeed';
  return entries.map((entry, i) => {
    const e = entry && typeof entry === 'object' ? entry : {};
    const plan = e.plan && typeof e.plan === 'object' ? e.plan : null;
    const base = coverBaseSlug(plan);
    const m = e.name != null ? String(e.name).match(/([A-Z])\s*$/) : null;
    const letter = (m ? m[1] : VARIANT_LETTERS[i % VARIANT_LETTERS.length]).toLowerCase();
    return `${base}-cover-${letter}-${ctxSlug}`;
  });
}

// ---------- context-preview GUI helpers (appended in Sprint 23B - still pure) ----------
// The Cover Studio "Context preview" row in app.js paints platform mockups
// from the registry above instead of re-deriving its geometry. Both helpers
// below mirror the coverContextFrame repair conventions exactly: unknown
// context -> youtubeFeed fallback + warning; junk scale -> default + warning;
// out-of-range scale -> clamped + warning. Total, deterministic, no throwing.

/**
 * Cell rects of a grid context in canvas px at `scale`, row-major. The
 * highlight cell (grid.highlight: 'first' -> top-left, 'center' -> middle)
 * deep-equals coverContextFrame()'s thumb at the same scale - the GUI paints
 * the cover into it and dims every neighbour cell around it. Non-grid
 * contexts (the three YouTube rows) carry an empty cell list.
 * Note: igGrid's logical canvas is 4px narrower than a full 3-column tile
 * layout with 4px gaps/margins, so its right/bottom neighbour cells may
 * extend past the frame edge - the mockup canvas clips them naturally (the
 * registry thumb/textLines stay in-frame by construction).
 * @param {string} [contextId] one of COVER_CONTEXT_IDS (unknown -> youtubeFeed + warning)
 * @param {number} [scale=COVER_CONTEXT_DEFAULT_SCALE] mockup scale multiplier
 * @returns {{context: string, cells: {x: number, y: number, w: number, h: number, highlight: boolean}[], warnings: string[]}}
 */
export function coverGridCells(contextId, scale) {
  const warnings = [];
  const res = coverContextById(contextId);
  if (res.unknown && contextId != null && contextId !== '') {
    warnings.push(`context "${String(contextId)}" is unknown - using "youtubeFeed"`);
  }
  // scale repair: mirrors coverContextFrame (booleans are not scales here)
  let s = Number(scale);
  if (scale == null || scale === '' || typeof scale === 'boolean' || !Number.isFinite(s) || s <= 0) {
    if (scale != null && scale !== '') {
      warnings.push(`scale "${String(scale)}" is not a positive number - using ${COVER_CONTEXT_DEFAULT_SCALE}`);
    }
    s = COVER_CONTEXT_DEFAULT_SCALE;
  } else {
    const { min, max } = COVER_CONTEXT_SCALE_RANGE;
    const c = clamp(s, min, max);
    if (c !== s) {
      warnings.push(`scale ${s} clamped to ${c}`);
      s = c;
    }
  }
  const ctx = res.context;
  if (!ctx.grid || typeof ctx.grid !== 'object') return { context: ctx.id, cells: [], warnings };
  const grid = ctx.grid;
  const cols = Math.max(1, Math.floor(Number(grid.cols) || 1));
  const rows = Math.max(1, Math.floor(Number(grid.rows) || 1));
  const cellW = Math.max(1, Number(grid.cell && grid.cell.w) || 1);
  const cellH = Math.max(1, Number(grid.cell && grid.cell.h) || 1);
  const gap = Math.max(0, Number(grid.gap) || 0);
  // Anchor the tiling so the highlight cell lands exactly on ctx.thumb: the
  // registry keeps the two in sync, and deriving the origin from the thumb
  // makes that invariant explicit (scaleRect rounding below keeps it exact).
  const hCol = grid.highlight === 'first' ? 0 : Math.floor((cols - 1) / 2);
  const hRow = grid.highlight === 'first' ? 0 : Math.floor((rows - 1) / 2);
  const originX = ctx.thumb.x - hCol * (cellW + gap);
  const originY = ctx.thumb.y - hRow * (cellH + gap);
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push({
        ...scaleRect({ x: originX + c * (cellW + gap), y: originY + r * (cellH + gap), w: cellW, h: cellH }, s),
        highlight: r === hRow && c === hCol
      });
    }
  }
  return { context: ctx.id, cells, warnings };
}

/**
 * Paint order for one context's mockup canvas: the ordered list of layers
 * the app.js painter walks. Row contexts paint backdrop -> cover -> thumb
 * outline -> grey text placeholder bars; grid contexts paint the dimmed
 * neighbour cells under the highlighted cover cell and carry no text bars
 * (grid tiles have no textLines). Unknown contexts fall back to the
 * youtubeFeed order (+ warning). Fresh array every call.
 * @param {string} [contextId] one of COVER_CONTEXT_IDS
 * @returns {{context: string, steps: string[], warnings: string[]}}
 */
export function coverMockupSteps(contextId) {
  const warnings = [];
  const res = coverContextById(contextId);
  if (res.unknown && contextId != null && contextId !== '') {
    warnings.push(`context "${String(contextId)}" is unknown - using "youtubeFeed"`);
  }
  const steps = res.context.grid
    ? ['backdrop', 'grid-neighbors', 'cover', 'thumb-outline']
    : ['backdrop', 'cover', 'thumb-outline', 'text-bars'];
  return { context: res.context.id, steps, warnings };
}
// =====================================================================
// Sprint 35 (task-71 item 8): THUMBNAIL A/B PACK - exact-spec export pack +
// phone-scale legibility preview. Still pure (no canvas/DOM): the GUI wiring
// in app.js asks these questions instead of duplicating spec knowledge.
//
// Export pack (panel Q4): platform thumbnail specs with the YouTube hard cap
// (1280x720, <2 MB) as the anchor, a JPEG quality ladder for the budget walk,
// slug-safe per-channel/variant filename conventions, and a base64 dataURL ->
// byte counter so the renderer can measure a canvas render against the
// target. Phone preview: the plan rescaled to ~320 px wide (a phone feed
// thumbnail) with the effective headline size in px and a legibility verdict
// (headline blocks under PHONE_LEGIBLE_MIN_PX effective px are flagged).
// =====================================================================

// YouTube's documented thumbnail ceiling. Every spec targets it (flat-color
// covers land far below; photo-backdrop covers walk the ladder).
export const COVER_EXPORT_TARGET_BYTES = 2 * 1024 * 1024;
// High -> low. The renderer renders at ladder[0], measures, and walks down
// via nextCoverExportQuality() until the render fits (or the ladder ends).
export const COVER_EXPORT_QUALITY_LADDER = Object.freeze([0.9, 0.82, 0.74, 0.66, 0.58, 0.5]);

// Exact export spec per platform size, derived from the COVER_SIZES registry
// (single source of truth - dimensions never drift between the two). JPEG is
// the export format: PNG at 1280x720 cannot guarantee the 2 MB budget on
// photo-backdrop covers.
export const COVER_EXPORT_SPECS = Object.freeze(Object.fromEntries(
  COVER_SIZE_IDS.map(id => [id, Object.freeze({
    id,
    width: COVER_SIZES[id].width,
    height: COVER_SIZES[id].height,
    mime: 'image/jpeg',
    ext: 'jpg',
    targetBytes: COVER_EXPORT_TARGET_BYTES,
    qualityLadder: Object.freeze([...COVER_EXPORT_QUALITY_LADDER])
  })])
));

// Lookup with a youtube fallback, mirroring coverSizeById's { spec, unknown }
// contract (unknown ids also cover prototype-ish keys like 'constructor').
export function coverExportSpec(sizeId) {
  const known = typeof sizeId === 'string' && Object.prototype.hasOwnProperty.call(COVER_EXPORT_SPECS, sizeId);
  const spec = known ? COVER_EXPORT_SPECS[sizeId] : COVER_EXPORT_SPECS.youtube;
  return { spec, unknown: !known };
}

// Per-channel filename convention: "<headline-slug>-cover-<channel-slug>[-<variant letter>].jpg"
// (the coverFileName base + the A/B letter + the spec extension). Junk names
// slug to 'cover'; the letter is a single A-Z when given.
export function coverPackFileName(name, sizeId, letter = '') {
  const base = slugify(name).slice(0, 40) || 'cover';
  const size = slugify(typeof sizeId === 'string' && sizeId ? sizeId : 'youtube') || 'youtube';
  const L = typeof letter === 'string' && letter.trim() ? letter.trim()[0].toUpperCase() : '';
  return `${base}-cover-${size}${L ? '-' + L : ''}.jpg`;
}

// The export pack for a variant set (or any labelled list): one entry per
// item with the exact filename + spec the renderer should hit. The letter is
// taken from a trailing A-Z in the label ("Cover A" -> "A"), else the
// VARIANT_LETTERS position, else ''. Junk entries are skipped, never thrown.
export function buildCoverExportPack(entries, sizeId) {
  const { spec } = coverExportSpec(sizeId);
  const list = Array.isArray(entries) ? entries : [];
  const out = [];
  list.forEach((e, i) => {
    let label = '';
    let name = '';
    if (typeof e === 'string') { label = e; name = e; }
    else if (e && typeof e === 'object' && !Array.isArray(e)) {
      if (typeof e.label === 'string') label = e.label;
      if (typeof e.name === 'string' && e.name) name = e.name;
      else if (typeof e.label === 'string') name = e.label;
    }
    if (!label && !name) return; // junk entry (null/42/{}/empty): skipped, never thrown
    const letterMatch = label.match(/([A-Za-z])\s*$/);
    const letter = letterMatch ? letterMatch[1] : (VARIANT_LETTERS[i] || '');
    out.push({
      fileName: coverPackFileName(name || label || 'cover', spec.id, letter),
      width: spec.width,
      height: spec.height,
      mime: spec.mime,
      ext: spec.ext,
      targetBytes: spec.targetBytes,
      quality: spec.qualityLadder[0]
    });
  });
  return out;
}

// JPEG byte count of a canvas dataURL (base64 payload -> bytes). The header
// prefix length is measured, not assumed; padding is accounted for. Junk in
// -> 0 out (the caller then treats the render as unusable, never as fitting).
export function coverDataUrlBytes(dataUrl) {
  const s = String(dataUrl == null ? '' : dataUrl);
  const comma = s.indexOf(',');
  if (comma < 0) return 0;
  const payload = s.slice(comma + 1);
  if (!payload) return 0;
  let pad = 0;
  if (payload.endsWith('==')) pad = 2;
  else if (payload.endsWith('=')) pad = 1;
  const bytes = (payload.length / 4) * 3 - pad;
  return Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
}

// The budget walk: given the bytes measured at ladder[currentIndex], return
// { quality, fits, index, exhausted? }. fits:true means the measured render
// is already under targetBytes (quality null - ship it). Otherwise the next
// lower quality to try; when the ladder bottom is reached without fitting,
// exhausted:true (the renderer ships the smallest render + warns).
export function nextCoverExportQuality(measuredBytes, sizeId, currentIndex = 0) {
  const { spec } = coverExportSpec(sizeId);
  const ladder = spec.qualityLadder;
  let idx = Math.floor(Number(currentIndex));
  if (!Number.isFinite(idx) || idx < 0) idx = 0;
  if (idx >= ladder.length) idx = ladder.length - 1;
  const b = Number(measuredBytes);
  if (Number.isFinite(b) && b > 0 && b <= spec.targetBytes) {
    return { quality: null, fits: true, index: idx };
  }
  if (idx + 1 < ladder.length) {
    return { quality: ladder[idx + 1], fits: false, index: idx + 1 };
  }
  return { quality: null, fits: false, index: idx, exhausted: true };
}

// ---------- phone-scale legibility preview ----------
// A phone feed shows a 16:9 cover at roughly 320 px wide; a headline that is
// crisp at 1280 px can be mud at that scale. phonePreviewMetrics rescales the
// plan and reports the effective text sizes + a verdict. Threshold: a headline
// block under PHONE_LEGIBLE_MIN_PX effective px is flagged illegible (9 px is
// the practical floor for bold sans caps on a phone screen - documented
// judgement, tunable). Plans without headline blocks: legible null (nothing
// to judge - e.g. big-number templates carry a caption role instead).
export const PHONE_PREVIEW_WIDTH = 320;
export const PHONE_LEGIBLE_MIN_PX = 9;

export function phonePreviewMetrics(plan, widthPx = PHONE_PREVIEW_WIDTH) {
  const warnings = [];
  let w = Number(widthPx);
  if (!Number.isFinite(w) || w <= 0) {
    if (widthPx != null && widthPx !== '') warnings.push(`width "${String(widthPx)}" is not a positive number - using ${PHONE_PREVIEW_WIDTH}`);
    w = PHONE_PREVIEW_WIDTH;
  }
  w = clamp(Math.round(w), 64, 1920);
  const size = plan && plan.size && Number(plan.size.width) > 0 && Number(plan.size.height) > 0
    ? plan.size : COVER_SIZES.youtube;
  const scale = w / Number(size.width);
  const height = Math.max(1, Math.round(Number(size.height) * scale));
  const blocks = Array.isArray(plan && plan.blocks) ? plan.blocks : [];
  const texts = [];
  let headlineMin = Infinity;
  let headlineCount = 0;
  for (const b of blocks) {
    if (!b || b.kind !== 'text' || !b.text) continue;
    const fs = Number(b.fontSize);
    if (!Number.isFinite(fs) || fs <= 0) continue;
    const eff = Math.round(fs * scale * 10) / 10;
    texts.push({ role: typeof b.role === 'string' ? b.role : '', fontSizePx: eff });
    if (b.role === 'headline') {
      headlineCount++;
      if (fs * scale < headlineMin) headlineMin = fs * scale;
    }
  }
  const minHeadlinePx = headlineCount ? Math.round(headlineMin * 10) / 10 : null;
  const legible = headlineCount ? minHeadlinePx >= PHONE_LEGIBLE_MIN_PX : null;
  return { width: w, height, scale: Math.round(scale * 10000) / 10000, texts, minHeadlinePx, legible, warnings };
}

// =====================================================================
// Sprint 41 (task-80 item 3): PLAN-COVER REGISTRY - the pure normalizers for
// project.coverPlans entries. store.js saveCoverPlan writes, validate.js
// load-repairs, and the Cover Studio save/load UI + the Shorts coverSource
// 'plan' resolution all consume them, so a plan is one shape everywhere.
//
// A record is the Cover Studio field snapshot a plan needs to recreate its
// cover: the buildCoverPlan opts MINUS the session frame layer (a captured
// frame is a dataURL - it never rides project JSON). The consumer
// (buildCoverPlan) repairs junk ids with its own warnings, so the normalizer's
// job is the canonical SHAPE + caps + control-char stripping (byte-stable
// round-trips), plus registry membership for the three id fields with the
// house fallbacks: size -> 'youtube' (coverSizeById's fallback), template /
// palette -> '' (buildCoverPlan's silent "not given" form, which resolves to
// the first template / default palette). Every repair is announced in the
// warnings array (the house warning-channel convention).
// =====================================================================

// Plan-name cap (the coverPlans map key; the modal input mirrors it) + the
// per-project entry cap (validate.js LIMITS.coverPlans mirrors COVER_PLAN_LIMIT).
export const COVER_PLAN_NAME_MAX = 60;
export const COVER_PLAN_LIMIT = 64;

// The canonical record key order (byte-stable round-trips: every writer goes
// through normalizeCoverPlanRecord, so load-then-save keeps the stored order).
export const COVER_PLAN_FIELDS = Object.freeze([
  'template', 'size', 'palette', 'headline', 'subtext', 'number', 'before', 'after', 'caption'
]);

// normalizeCoverPlanRecord(raw) -> { record, warnings }
// Junk raw (null/array/string/number/boolean) repairs to the all-default
// record with a warning (the buildCoverPlan repair philosophy, never thrown);
// undefined is the ABSENT form and stays silent (the keyframes precedent).
// Text fields
// strip control chars, collapse whitespace and cap at the modal's own
// maxlengths (code-point safe - emoji count as one). Returns a FRESH record;
// the input is never mutated. Pure + total.
export function normalizeCoverPlanRecord(raw) {
  const warnings = [];
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : null;
  if (raw !== undefined && !src) {
    warnings.push(`cover plan record ${JSON.stringify(raw)} is not an object - using defaults`);
  }
  const s = src || {};
  const text = (v, max, label) => {
    const str = String(v == null ? '' : v)
      .replace(/[\x00-\x1F\x7F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const chars = [...str];
    if (chars.length > max) {
      warnings.push(`${label}: text truncated from ${chars.length} to ${max} characters`);
      return chars.slice(0, max).join('');
    }
    return str;
  };
  const idField = (v, known, fallback, label) => {
    if (v === undefined || v === null || v === '') return ''; // not given: silent default
    const str = String(v).trim();
    if (!known.includes(str)) {
      warnings.push(`${label} "${str.slice(0, 40)}" is unknown - using the default`);
      return fallback;
    }
    return str;
  };
  const record = {
    template: idField(s.template, COVER_TEMPLATE_IDS, '', 'template'),
    size: idField(s.size, COVER_SIZE_IDS, 'youtube', 'size'),
    palette: idField(s.palette, BRAND_PALETTES.map(p => p.id), '', 'palette'),
    headline: text(s.headline, MAX_HEADLINE_CHARS, 'headline'),
    subtext: text(s.subtext, MAX_SUBTEXT_CHARS, 'subtext'),
    number: text(s.number, MAX_NUMBER_CHARS, 'number'),
    before: text(s.before, MAX_LABEL_CHARS, 'before label'),
    after: text(s.after, MAX_LABEL_CHARS, 'after label'),
    caption: text(s.caption, MAX_SUBTEXT_CHARS, 'caption')
  };
  return { record, warnings };
}

// normalizeCoverPlanId(raw) -> string ('' when unusable). The map KEY side:
// control chars stripped, whitespace collapsed, trimmed, capped at
// COVER_PLAN_NAME_MAX. The store write API and the load path share it, so a
// saved name and a loaded name are the same string. Pure + total.
export function normalizeCoverPlanId(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, COVER_PLAN_NAME_MAX);
}

// =====================================================================
// Sprint 48 (task-86 item 1): COVER-PLANS CAP DECISION - the verdict the
// Cover Studio "Save as plan" button mirrors. The S41 registry caps at
// COVER_PLAN_LIMIT entries (validate.js LIMITS.coverPlans trims overlong
// registries on load), but the cap was SILENT: a 65th distinct plan saved in
// session only surfaced as a trimmed load much later. The GUI now surfaces
// it (count chip + disable + explain at cap; overwriting an EXISTING name
// always stays allowed - the cap counts entries, not saves). The store write
// API stays cap-free by contract (the S41 no-op policy is untouched; the
// data-side stance remains the validate.js load trim). Pure + total: junk
// registries read as empty, the id side rides normalizeCoverPlanId.
// =====================================================================

// coverPlanSaveVerdict(planId, existingIds) -> 'noname' | 'overwrite' | 'cap' | 'save'
//   noname    - the normalized id is blank (the modal's own toast fires)
//   overwrite - the id already exists: saving REPLACES it, the cap never blocks
//   cap       - the registry is at COVER_PLAN_LIMIT: a NEW name cannot be added
//   save      - room for a new entry
export function coverPlanSaveVerdict(planId, existingIds) {
  const name = normalizeCoverPlanId(planId);
  if (!name) return 'noname';
  const ids = Array.isArray(existingIds) ? existingIds : [];
  if (ids.includes(name)) return 'overwrite';
  if (ids.length >= COVER_PLAN_LIMIT) return 'cap';
  return 'save';
}
