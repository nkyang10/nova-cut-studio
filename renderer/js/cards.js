// cards.js - cute title / end-card generator (intro hooks, "link in bio",
// outro cards). Cards are drawn on a canvas and saved as PNG media, so they
// become ordinary clips that export exactly like any other image.
import { CARD_STYLES } from './presets.js';
import { rgba, clamp } from './util.js';
import { wrapSubText } from './subtitles.js';

function styleFor(id) {
  return CARD_STYLES.find(s => s.id === id) || CARD_STYLES[0];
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
 * @param {string} [opts.styleId='blush']
 * @param {number} [opts.width=1080]
 * @param {number} [opts.height=1920]
 * @param {boolean} [opts.sparkles=true]
 */
export function drawCard(opts = {}) {
  const width = Math.max(64, Math.round(Number(opts.width) || 1080));
  const height = Math.max(64, Math.round(Number(opts.height) || 1920));
  const style = styleFor(opts.styleId);
  const title = String(opts.title == null ? '' : opts.title).trim();
  const subtitle = String(opts.subtitle == null ? '' : opts.subtitle).trim();
  const rnd = seededRandom(title + '|' + subtitle + '|' + style.id);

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

  // confetti: hearts, stars, dots
  if (opts.sparkles !== false) {
    const shapes = Math.round(clamp(unit / 26, 14, 46));
    for (let i = 0; i < shapes; i++) {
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
