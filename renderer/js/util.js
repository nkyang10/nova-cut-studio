// util.js - shared helpers
export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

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

export function snapValue(v, targets, threshold) {
  let best = v, bestD = threshold;
  for (const t of targets) {
    const d = Math.abs(v - t);
    if (d < bestD) { bestD = d; best = t; }
  }
  return best;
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

// Pick a font that can actually draw the text (CJK / emoji / latin).
export function fontFor(text) {
  const t = String(text == null ? '' : text);
  if (/[\u2E80-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/.test(t)) return FONT_CJK;
  if (/\p{Extended_Pictographic}/u.test(t)) return FONT_EMOJI;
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

export const TRANSITION_LIST = [
  'fade', 'fadeblack', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'smoothleft', 'smoothright',
  'circleopen', 'radial', 'pixelize', 'dissolve', 'distance', 'zoomin'
];
