// cards.js - cute title / end-card generator (intro hooks, "link in bio",
// outro cards). Cards are drawn on a canvas and saved as PNG media, so they
// become ordinary clips that export exactly like any other image.
import { CARD_STYLES, paletteById } from './presets.js';
import { rgba, clamp } from './util.js';
import { wrapSubText } from './subtitles.js';

function styleFor(id) {
  return CARD_STYLES.find(s => s.id === id) || CARD_STYLES[0];
}

// ---------- card layouts (Sprint 6 brand kit) ----------
// 'classic' is the original sticker-panel card. 'intro' / 'outro' / 'hook' are
// the full-bleed brand layouts consumed by templates.js. Every layout is
// driven by a PURE geometry helper (introLayout / outroLayout / hookLayout)
// that returns positioned text blocks as plain objects, so the template tests
// can assert on geometry headlessly and drawCard merely consumes them.
export const CARD_LAYOUTS = ['classic', 'intro', 'outro', 'hook'];

const FONT_DISPLAY = "Fredoka, Nunito, 'Segoe UI', sans-serif";
const FONT_UI = "Nunito, 'Segoe UI', sans-serif";

function normalizeLayout(v) {
  return CARD_LAYOUTS.includes(v) ? v : 'classic';
}

function isHex6(s) {
  return typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s.trim());
}

// Resolve the colour set a card is drawn with. An explicit palette object
// (with valid #rrggbb from/to/accent/ink) or a brand-palette id wins over the
// classic CARD_STYLES lookup; anything unusable falls back to styleFor.
function resolveCardStyle(opts) {
  const p = opts.palette;
  if (p && typeof p === 'object') {
    if (isHex6(p.from) && isHex6(p.to) && isHex6(p.accent) && isHex6(p.ink)) {
      return {
        id: typeof p.id === 'string' && p.id ? p.id : 'custom',
        from: p.from.trim(), to: p.to.trim(), accent: p.accent.trim(), ink: p.ink.trim()
      };
    }
    return null;
  }
  if (typeof p === 'string' && p) return paletteById(p);
  return null;
}

function fitSize(v, lo, hi) {
  return Math.round(clamp(v, lo, hi));
}

// Confetti density knob shared by the brand layouts: 'low' | 'normal' |
// 'high', or an explicit multiplier (clamped 0..4).
export function confettiCount(unit, density) {
  const base = Math.round(clamp(unit / 26, 14, 46));
  let mult = 1;
  if (density === 'low') mult = 0.5;
  else if (density === 'high') mult = 1.8;
  else if (typeof density === 'number' && Number.isFinite(density)) mult = clamp(density, 0, 4);
  return Math.max(0, Math.round(base * mult));
}

/**
 * Pure geometry for the intro layout: big centred title, subtitle below,
 * accent underline, confetti count. Text blocks use x/y = block centre and
 * carry their wrapped `lines`, so callers can measure without a canvas.
 * @param {{title?:string, subtitle?:string, confetti?:string|number}} opts
 */
export function introLayout(opts = {}, W = 1080, H = 1920) {
  const w = Math.max(64, Math.round(Number(W) || 1080));
  const h = Math.max(64, Math.round(Number(H) || 1920));
  const unit = Math.min(w, h);
  const margin = w * 0.08;
  const title = String(opts.title == null ? '' : opts.title).trim();
  const subtitle = String(opts.subtitle == null ? '' : opts.subtitle).trim();
  const titleSize = fitSize(w * (title.length > 16 ? 0.072 : 0.1), 24, Math.round(h * 0.22));
  const titleChars = Math.max(6, Math.floor((w - margin * 2) / (titleSize * 0.58)));
  const titleLines = title ? wrapSubText(title, titleChars).split('\n') : [];
  const subSize = fitSize(w * 0.044, 14, 90);
  const subChars = Math.max(8, Math.floor((w - margin * 2) / (subSize * 0.56)));
  const subLines = subtitle ? wrapSubText(subtitle, subChars).split('\n') : [];
  const titleLH = titleSize * 1.2;
  const subLH = subSize * 1.42;
  const gap = titleLines.length && subLines.length ? subSize * 1.05 : 0;
  const titleBlockH = titleLines.length * titleLH;
  const subBlockH = subLines.length * subLH;
  const blockH = titleBlockH + gap + subBlockH;
  const top = h * 0.44 - blockH / 2;
  return {
    W: w, H: h,
    title: titleLines.length ? {
      x: w / 2, y: top + titleBlockH / 2, size: titleSize, lineHeight: titleLH, lines: titleLines
    } : null,
    subtitle: subLines.length ? {
      x: w / 2, y: top + titleBlockH + gap + subBlockH / 2, size: subSize, lineHeight: subLH, lines: subLines
    } : null,
    underline: titleLines.length ? {
      x: w / 2,
      y: top + titleBlockH + (subLines.length ? gap * 0.5 : unit * 0.045),
      w: w * 0.34,
      h: Math.max(4, Math.round(unit * 0.016))
    } : null,
    confetti: confettiCount(unit, opts.confetti)
  };
}

/**
 * Pure geometry for the outro / subscribe layout: prompt text, optional small
 * subtitle and an optional @handle chip (rounded pill) below.
 */
export function outroLayout(opts = {}, W = 1080, H = 1920) {
  const w = Math.max(64, Math.round(Number(W) || 1080));
  const h = Math.max(64, Math.round(Number(H) || 1920));
  const unit = Math.min(w, h);
  const margin = w * 0.08;
  const raw = opts.prompt != null && String(opts.prompt).trim() ? opts.prompt
    : opts.title != null && String(opts.title).trim() ? opts.title
      : opts.text;
  const prompt = String(raw == null ? '' : raw).trim();
  const subtitle = String(opts.subtitle == null ? '' : opts.subtitle).trim();
  let handle = String(opts.handle == null ? '' : opts.handle).trim();
  if (handle && !handle.startsWith('@')) handle = '@' + handle;
  const promptSize = fitSize(w * 0.088, 26, 170);
  const promptChars = Math.max(6, Math.floor((w - margin * 2) / (promptSize * 0.58)));
  const promptLines = prompt ? wrapSubText(prompt, promptChars).split('\n') : [];
  const subSize = fitSize(w * 0.042, 14, 70);
  const subChars = Math.max(8, Math.floor((w - margin * 2) / (subSize * 0.56)));
  const subLines = subtitle ? wrapSubText(subtitle, subChars).split('\n') : [];
  const promptLH = promptSize * 1.2;
  const subLH = subSize * 1.42;
  const gap = promptLines.length && subLines.length ? subSize * 1.0 : 0;
  const promptBlockH = promptLines.length * promptLH;
  const subBlockH = subLines.length * subLH;
  const top = h * 0.36 - promptBlockH / 2;
  const promptBlock = promptLines.length ? {
    x: w / 2, y: top + promptBlockH / 2, size: promptSize, lineHeight: promptLH, lines: promptLines
  } : null;
  const subBlock = subLines.length ? {
    x: w / 2, y: top + promptBlockH + gap + subBlockH / 2, size: subSize, lineHeight: subLH, lines: subLines
  } : null;
  let chip = null;
  if (handle) {
    const chipSize = fitSize(w * 0.048, 16, 60);
    const chipW = Math.min(w * 0.9, handle.length * chipSize * 0.62 + chipSize * 1.7);
    const chipH = chipSize * 2.15;
    let chipY = subBlock ? subBlock.y + subBlockH / 2 + chipH / 2 + unit * 0.05 : h * 0.64;
    chipY = Math.min(chipY, h - chipH / 2 - Math.round(h * 0.06));
    chip = { x: w / 2, y: chipY, w: chipW, h: chipH, radius: chipH / 2, text: handle, size: chipSize };
  }
  return {
    W: w, H: h,
    prompt: promptBlock,
    subtitle: subBlock,
    chip,
    confetti: confettiCount(unit, opts.confetti)
  };
}

/**
 * Pure geometry for the hook layout: bold centred text with an accent bar
 * underneath, for the first 2-3s of a short.
 */
export function hookLayout(opts = {}, W = 1080, H = 1920) {
  const w = Math.max(64, Math.round(Number(W) || 1080));
  const h = Math.max(64, Math.round(Number(H) || 1920));
  const unit = Math.min(w, h);
  const margin = w * 0.08;
  const raw = opts.title != null && String(opts.title).trim() ? opts.title : opts.text;
  const text = String(raw == null ? '' : raw).trim();
  const size = fitSize(w * (text.length > 18 ? 0.085 : 0.115), 28, 280);
  const chars = Math.max(6, Math.floor((w - margin * 2) / (size * 0.55)));
  const lines = text ? wrapSubText(text, chars).split('\n') : [];
  const lh = size * 1.18;
  const blockH = lines.length * lh;
  const top = h * 0.44 - blockH / 2;
  return {
    W: w, H: h,
    text: lines.length ? { x: w / 2, y: top + blockH / 2, size, lineHeight: lh, lines } : null,
    bar: {
      x: w / 2,
      y: top + blockH + unit * 0.055,
      w: w * 0.4,
      h: Math.max(6, Math.round(unit * 0.02))
    },
    confetti: confettiCount(unit, opts.confetti == null ? 'low' : opts.confetti)
  };
}

// Shared canvas helpers for the brand layouts.
function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawConfetti(ctx, W, H, unit, rnd, style, count) {
  for (let i = 0; i < count; i++) {
    const x = rnd() * W, y = rnd() * H;
    const r = unit * (0.012 + rnd() * 0.028);
    const kind = rnd();
    const tone = rnd();
    const color = tone < 0.4 ? '#FFFFFF' : tone < 0.7 ? style.accent : '#FFD3E4';
    ctx.save();
    ctx.globalAlpha = 0.35 + rnd() * 0.4;
    ctx.fillStyle = color;
    if (kind < 0.45) { heartPath(ctx, x, y, r); ctx.fill(); }
    else if (kind < 0.8) { starPath(ctx, x, y, r); ctx.fill(); }
    else { ctx.beginPath(); ctx.arc(x, y, r * 0.55, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
  }
}

// Draw a text block (see the *Layout helpers): lines centred on block.y.
function drawBlock(ctx, block, color, fontStack, weight) {
  if (!block || !block.lines || !block.lines.length) return;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${weight} ${block.size}px ${fontStack}`;
  ctx.fillStyle = color;
  let y = block.y - ((block.lines.length - 1) * block.lineHeight) / 2;
  for (const ln of block.lines) {
    ctx.fillText(ln, block.x, y);
    y += block.lineHeight;
  }
  ctx.restore();
}

function drawIntroCard(ctx, opts, env) {
  const { W, H, unit, rnd, style, title, subtitle } = env;
  const L = introLayout({ title, subtitle, confetti: opts.confetti }, W, H);
  if (opts.sparkles !== false) drawConfetti(ctx, W, H, unit, rnd, style, L.confetti);
  if (L.underline) {
    ctx.save();
    ctx.fillStyle = style.accent;
    roundRectPath(ctx, L.underline.x - L.underline.w / 2, L.underline.y - L.underline.h / 2, L.underline.w, L.underline.h, L.underline.h / 2);
    ctx.fill();
    ctx.restore();
  }
  drawBlock(ctx, L.title, style.ink, FONT_DISPLAY, 800);
  drawBlock(ctx, L.subtitle, rgba(style.ink, 0.8), FONT_UI, 600);
  sparkle(ctx, W * 0.16, H * 0.16, unit * 0.03, '#FFFFFF', 0.9);
  sparkle(ctx, W * 0.85, H * 0.2, unit * 0.024, style.accent, 0.85);
  sparkle(ctx, W * 0.8, H * 0.86, unit * 0.02, '#FFFFFF', 0.8);
}

function drawOutroCard(ctx, opts, env) {
  const { W, H, unit, rnd, style, title, subtitle, handle } = env;
  const L = outroLayout({ prompt: title, subtitle, handle, confetti: opts.confetti }, W, H);
  if (opts.sparkles !== false) drawConfetti(ctx, W, H, unit, rnd, style, L.confetti);
  drawBlock(ctx, L.prompt, style.ink, FONT_DISPLAY, 800);
  drawBlock(ctx, L.subtitle, rgba(style.ink, 0.75), FONT_UI, 600);
  if (L.chip) {
    ctx.save();
    ctx.shadowColor = 'rgba(74,59,82,.25)';
    ctx.shadowBlur = Math.round(unit * 0.02);
    ctx.shadowOffsetY = Math.round(unit * 0.008);
    ctx.fillStyle = style.accent;
    roundRectPath(ctx, L.chip.x - L.chip.w / 2, L.chip.y - L.chip.h / 2, L.chip.w, L.chip.h, L.chip.radius);
    ctx.fill();
    ctx.restore();
    drawBlock(ctx, { x: L.chip.x, y: L.chip.y, size: L.chip.size, lineHeight: L.chip.size, lines: [L.chip.text] }, '#FFFFFF', FONT_UI, 700);
  }
  sparkle(ctx, W * 0.2, H * 0.14, unit * 0.028, '#FFFFFF', 0.9);
  sparkle(ctx, W * 0.82, H * 0.24, unit * 0.022, style.accent, 0.8);
}

function drawHookCard(ctx, opts, env) {
  const { W, H, unit, rnd, style, title } = env;
  const L = hookLayout({ title, confetti: opts.confetti }, W, H);
  if (opts.sparkles !== false) drawConfetti(ctx, W, H, unit, rnd, style, L.confetti);
  ctx.save();
  ctx.fillStyle = style.accent;
  roundRectPath(ctx, L.bar.x - L.bar.w / 2, L.bar.y - L.bar.h / 2, L.bar.w, L.bar.h, L.bar.h / 2);
  ctx.fill();
  ctx.restore();
  drawBlock(ctx, L.text, style.ink, FONT_DISPLAY, 800);
  sparkle(ctx, W * 0.14, H * 0.2, unit * 0.03, '#FFFFFF', 0.9);
  sparkle(ctx, W * 0.86, H * 0.78, unit * 0.026, style.accent, 0.85);
}

// deterministic pseudo-random so the same card always looks the same
function seededRandom(seed) {
  let s = 2166136261;
  const str = String(seed);
  for (let i = 0; i < str.length; i++) {
    s ^= str.charCodeAt(i);
    s = Math.imul(s, 16777619);
  }
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

function heartPath(ctx, cx, cy, size) {
  ctx.beginPath();
  ctx.moveTo(cx, cy + size * 0.35);
  ctx.bezierCurveTo(cx - size, cy - size * 0.35, cx - size * 0.5, cy - size, cx, cy - size * 0.45);
  ctx.bezierCurveTo(cx + size * 0.5, cy - size, cx + size, cy - size * 0.35, cx, cy + size * 0.35);
  ctx.closePath();
}

function starPath(ctx, cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rad = i % 2 === 0 ? r : r * 0.38;
    const a = (Math.PI / 4) * i - Math.PI / 2;
    const x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function sparkle(ctx, cx, cy, r, color, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  starPath(ctx, cx, cy, r);
  ctx.fill();
  ctx.restore();
}

function drawBow(ctx, cx, cy, size, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  // two loops
  ctx.beginPath();
  ctx.ellipse(-size * 0.55, 0, size * 0.55, size * 0.38, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(size * 0.55, 0, size * 0.55, size * 0.38, 0.35, 0, Math.PI * 2);
  ctx.fill();
  // knot
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.24, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draw a card and return a PNG data URL.
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.subtitle]
 * @param {string} [opts.styleId='blush']  classic card style (ignored when `palette` is set)
 * @param {number} [opts.width=1080]
 * @param {number} [opts.height=1920]
 * @param {boolean} [opts.sparkles=true]
 * @param {string} [opts.layout='classic']  'classic' | 'intro' | 'outro' | 'hook'
 * @param {string} [opts.handle]            outro layout: @handle chip text
 * @param {string|number} [opts.confetti]   brand layouts: 'low' | 'normal' | 'high' | multiplier
 * @param {object|string} [opts.palette]    brand palette object or BRAND_PALETTES id
 */
export function drawCard(opts = {}) {
  const width = Math.max(64, Math.round(Number(opts.width) || 1080));
  const height = Math.max(64, Math.round(Number(opts.height) || 1920));
  const layout = normalizeLayout(opts.layout);
  const paletteGiven = opts.palette != null && opts.palette !== '';
  const style = resolveCardStyle(opts) || styleFor(opts.styleId);
  const title = String(opts.title == null ? '' : opts.title).trim();
  const subtitle = String(opts.subtitle == null ? '' : opts.subtitle).trim();
  const handle = String(opts.handle == null ? '' : opts.handle).trim();
  // The classic seed stays byte-identical for existing callers (same confetti
  // positions as before Sprint 6); brand layouts mix layout/handle in so
  // different cards never collide.
  const rnd = seededRandom(!paletteGiven && layout === 'classic'
    ? title + '|' + subtitle + '|' + style.id
    : title + '|' + subtitle + '|' + style.id + '|' + layout + '|' + handle);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const W = width, H = height;
  const unit = Math.min(W, H);

  // pastel gradient backdrop
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, style.from);
  grad.addColorStop(1, style.to);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // soft glow blobs
  for (let i = 0; i < 3; i++) {
    const g = ctx.createRadialGradient(
      W * (0.2 + rnd() * 0.6), H * (0.15 + rnd() * 0.7), 0,
      W * 0.5, H * 0.5, unit * (0.45 + rnd() * 0.3)
    );
    g.addColorStop(0, rgba('#FFFFFF', 0.42));
    g.addColorStop(1, rgba('#FFFFFF', 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // Brand layouts (Sprint 6) are drawn by dedicated helpers; the classic
  // layout keeps its exact original pipeline below.
  if (layout !== 'classic') {
    const env = { W, H, unit, rnd, style, title, subtitle, handle };
    if (layout === 'intro') drawIntroCard(ctx, opts, env);
    else if (layout === 'outro') drawOutroCard(ctx, opts, env);
    else drawHookCard(ctx, opts, env);
    return canvas.toDataURL('image/png');
  }

  // confetti: hearts, stars, dots
  if (opts.sparkles !== false) {
    drawConfetti(ctx, W, H, unit, rnd, style, Math.round(clamp(unit / 26, 14, 46)));
  }

  // main sticker panel
  const panelW = Math.round(W * 0.82);
  const textSize = Math.round(panelW * (title.length > 16 ? 0.085 : 0.115));
  const subSize = Math.round(panelW * 0.048);
  ctx.font = `700 ${textSize}px Fredoka, Nunito, 'Segoe UI', sans-serif`;
  const titleLines = title ? wrapSubText(title, Math.max(10, Math.floor(panelW / (textSize * 0.58)))).split('\n') : [];
  ctx.font = `600 ${subSize}px Nunito, 'Segoe UI', sans-serif`;
  const subLines = subtitle ? wrapSubText(subtitle, Math.max(12, Math.floor(panelW / (subSize * 0.56)))).split('\n') : [];

  const titleLH = textSize * 1.18;
  const subLH = subSize * 1.35;
  const gap = subLines.length ? subSize * 0.85 : 0;
  const innerH = titleLines.length * titleLH + gap + subLines.length * subLH;
  const padX = Math.round(panelW * 0.09);
  const padY = Math.round(panelW * 0.1);
  const panelH = Math.round(innerH + padY * 2);
  const panelX = Math.round((W - panelW) / 2);
  const panelY = Math.round((H - panelH) / 2);
  const radius = Math.min(panelW, panelH) * 0.09;

  ctx.save();
  ctx.shadowColor = 'rgba(74,59,82,.22)';
  ctx.shadowBlur = Math.round(unit * 0.035);
  ctx.shadowOffsetY = Math.round(unit * 0.012);
  ctx.fillStyle = 'rgba(255,255,255,.92)';
  ctx.beginPath();
  ctx.moveTo(panelX + radius, panelY);
  ctx.arcTo(panelX + panelW, panelY, panelX + panelW, panelY + panelH, radius);
  ctx.arcTo(panelX + panelW, panelY + panelH, panelX, panelY + panelH, radius);
  ctx.arcTo(panelX, panelY + panelH, panelX, panelY, radius);
  ctx.arcTo(panelX, panelY, panelX + panelW, panelY, radius);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // dashed sticker border
  ctx.save();
  ctx.strokeStyle = rgba(style.accent, 0.55);
  ctx.lineWidth = Math.max(2, Math.round(unit * 0.005));
  ctx.setLineDash([Math.round(unit * 0.022), Math.round(unit * 0.016)]);
  ctx.beginPath();
  ctx.moveTo(panelX + radius, panelY);
  ctx.arcTo(panelX + panelW, panelY, panelX + panelW, panelY + panelH, radius);
  ctx.arcTo(panelX + panelW, panelY + panelH, panelX, panelY + panelH, radius);
  ctx.arcTo(panelX, panelY + panelH, panelX, panelY, radius);
  ctx.arcTo(panelX, panelY, panelX + panelW, panelY, radius);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  // bow on the top-left corner of the panel
  drawBow(ctx, panelX + padX * 0.7, panelY + padY * 0.55, unit * 0.045, rgba(style.accent, 0.85));

  // text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let cursorY = panelY + padY + titleLH / 2;
  ctx.fillStyle = style.ink;
  ctx.font = `700 ${textSize}px Fredoka, Nunito, 'Segoe UI', sans-serif`;
  for (const ln of titleLines) {
    ctx.fillText(ln, W / 2, cursorY);
    cursorY += titleLH;
  }
  if (subLines.length) {
    cursorY += gap;
    ctx.font = `600 ${subSize}px Nunito, 'Segoe UI', sans-serif`;
    ctx.fillStyle = rgba(style.ink, 0.78);
    for (const ln of subLines) {
      ctx.fillText(ln, W / 2, cursorY);
      cursorY += subLH;
    }
  }

  // accent sparkles around the panel
  sparkle(ctx, panelX - unit * 0.03, panelY + panelH * 0.18, unit * 0.028, '#FFFFFF', 0.95);
  sparkle(ctx, panelX + panelW + unit * 0.025, panelY + panelH * 0.3, unit * 0.022, style.accent, 0.8);
  sparkle(ctx, panelX + panelW * 0.86, panelY - unit * 0.02, unit * 0.018, '#FFFFFF', 0.9);

  return canvas.toDataURL('image/png');
}

export function cardFileName(title) {
  const base = String(title || 'card').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return (base || 'card') + '-card';
}
