// util.js - shared helpers (DOM-free: also loaded by the headless CLI)
export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
export function lerp(a, b, t) { return a + (b - a) * t; }
export function easeOutCubic(t) { const p = clamp(t, 0, 1); return 1 - Math.pow(1 - p, 3); }
export function easeOutBack(t) {
  const p = clamp(t, 0, 1), c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
}

export function fmtTC(sec, fps = 30) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  // Timecode uses a nominal integer base (30 for 29.97, 24 for 23.976) so the
  // frame field never contains a fraction; the fractional rate only affects
  // the frame count.
  const rate = isFinite(fps) && fps > 0 ? fps : 30;
  const base = Math.max(1, Math.round(rate));
  const total = Math.round(sec * rate);
  const ff = ((total % base) + base) % base;
  const s = Math.floor(total / base);
  const ss = s % 60, mm = Math.floor(s / 60) % 60, hh = Math.floor(s / 3600);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(hh)}:${p(mm)}:${p(ss)}:${p(ff)}`;
}

export function fmtDur(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec) % 60, m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600);
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

// short "0:07" style duration used on stickers and cards
export function fmtShort(sec) {
  if (!isFinite(sec) || sec <= 0) return '0:00';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function snapValue(v, targets, threshold) {
  let best = v, bestD = threshold;
  for (const t of targets) {
    const d = Math.abs(v - t);
    if (d < bestD) { bestD = d; best = t; }
  }
  return best;
}

// ---------- colours (canvas + filter graphs) ----------
// Accepts #rgb, #rrggbb, #rrggbbaa, #rrggbb@0.5 or a plain CSS name.
export function normalizeColor(value, fallback = '#ffffff') {
  const s = String(value == null ? '' : value).trim();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(s) || /^#[0-9a-fA-F]{8}$/.test(s)) return s.toLowerCase();
  if (/^[a-zA-Z]{3,20}$/.test(s)) return s;
  return fallback;
}

export function hexToRgb(hex) {
  const s = normalizeColor(hex, '#ffffff').replace('#', '');
  const h = s.length === 3 ? s.split('').map(c => c + c).join('') : s.slice(0, 6);
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return { r: 255, g: 255, b: 255 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgba(hex, alpha = 1) {
  const { r, g, b } = hexToRgb(hex);
  const a = clamp(Number(alpha), 0, 1);
  return `rgba(${r},${g},${b},${Math.round(a * 1000) / 1000})`;
}

// Path for ffmpeg filter options (fontfile=/textfile=):
// forward slashes, drive colon escaped. Absolute paths only in practice.
export function escapeFilterPath(p) {
  return String(p == null ? '' : p)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:');
}

const FONT_ARIAL = 'C\\:/Windows/Fonts/arial.ttf';
const FONT_CJK = 'C\\:/Windows/Fonts/msyh.ttc';
const FONT_EMOJI = 'C\\:/Windows/Fonts/seguiemj.ttf';
// Bundled OFL display face (see renderer/assets/fonts). Only usable when the
// caller supplies the on-disk font directory (the renderer gets it from main).
const FONT_ROUNDED_NAME = 'Fredoka.ttf';

// Pick a font that can actually draw the text (CJK / emoji / latin).
// opts.fontDir  -> absolute directory holding the bundled fonts (optional)
// opts.family   -> 'rounded' (cute titles/captions) | 'ui' (default sans)
export function fontFor(text, opts = {}) {
  const t = String(text == null ? '' : text);
  if (/[\u2E80-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/.test(t)) return FONT_CJK;
  if (/\p{Extended_Pictographic}/u.test(t)) return FONT_EMOJI;
  const dir = opts && typeof opts.fontDir === 'string' ? opts.fontDir.replace(/[\\/]+$/, '') : '';
  const family = opts && opts.family === 'rounded' ? 'rounded' : 'ui';
  if (dir && family === 'rounded') return escapeFilterPath(dir + '/' + FONT_ROUNDED_NAME);
  return FONT_ARIAL;
}

// FALLBACK ONLY. drawtext text= cannot express an apostrophe at all
// (text='it\'s' drops it, '\'' renders nothing), so real exports must use
// textfile= (see collectTexts/prepareTexts). This keeps text= usable for
// probes: escape everything drawtext treats specially and map ' to U+2019
// so the value can never terminate the quoted option. Real newlines are kept.
export function escapeDrawtext(t) {
  return String(t == null ? '' : t)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, '\u2019')
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/%/g, '\\%')
    .replace(/=/g, '\\=');
}

export function download(filename, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ffmpeg xfade transition identifiers supported by the model/exporter.
export const TRANSITION_LIST = [
  'fade', 'fadeblack', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'smoothleft', 'smoothright',
  'circleopen', 'radial', 'pixelize', 'dissolve', 'distance', 'zoomin'
];

// Friendly names shared by the timeline menu, properties panel and dialogs.
export const TRANSITION_NAMES = {
  fade: 'Cross Dissolve', fadeblack: 'Fade to Black',
  wipeleft: 'Wipe Left', wiperight: 'Wipe Right', wipeup: 'Wipe Up', wipedown: 'Wipe Down',
  slideleft: 'Slide Left', slideright: 'Slide Right',
  smoothleft: 'Smooth Left', smoothright: 'Smooth Right',
  circleopen: 'Circle Open', radial: 'Radial', pixelize: 'Pixelize',
  dissolve: 'Dissolve', distance: 'Distance', zoomin: 'Zoom In'
};

// Clip fit modes: how footage is placed inside a project frame whose aspect
// ratio differs from the source.
export const FIT_MODES = [
  { id: 'contain', label: 'Fit', icon: '▣', hint: 'Whole frame visible, soft bars' },
  { id: 'cover', label: 'Fill', icon: '⬛', hint: 'Fill the frame, crop the edges' },
  { id: 'blur', label: 'Blur Fill', icon: '💗', hint: 'Blurred background, full video' },
  { id: 'stretch', label: 'Stretch', icon: '↔', hint: 'Stretch to the frame (may distort)' }
];
export const FIT_IDS = FIT_MODES.map(f => f.id);

// Display-box fit: how big a w x h frame paints inside an availW x availH
// box. Shrink-only and ratio-exact: which is what the preview canvas needs,
// because a <canvas> is a replaced element and with BOTH max-width and
// max-height violated Chromium clamps each axis INDEPENDENTLY (CSS 2.1
// replaced-element sizing), stretching the frame to the stage's ratio
// instead of the project's. Pure math (no DOM) so the preview wires it and
// the suite exercises the shipped function directly.
export function fitCanvasDisplay(pw, ph, availW, availH) {
  const w = Number(pw), h = Number(ph);
  const aw = Number(availW), ah = Number(availH);
  if (!(w > 0 && h > 0 && aw > 0 && ah > 0)) return null;
  const scale = Math.min(1, aw / w, ah / h); // shrink-only, ratio-preserving
  return { w: w * scale, h: h * scale };
}

// Title / caption entrance animations (all safe to express with drawtext
// alpha / x / y expressions, mirrored in the canvas preview).
export const TITLE_ANIMATIONS = [
  { id: 'none', label: 'None' },
  { id: 'fade', label: 'Fade in' },
  { id: 'pop', label: 'Pop' },
  { id: 'slideup', label: 'Slide up' }
];
export const TITLE_ANIM_IDS = TITLE_ANIMATIONS.map(a => a.id);
