// util.js - shared helpers
export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

export function fmtTC(sec, fps = 30) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const f = Math.round(sec * fps);
  const ff = f % fps;
  const s = Math.floor(f / fps);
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

// escape text for ffmpeg drawtext filter
export function escapeDrawtext(t) {
  return String(t)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\n/g, ' ');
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