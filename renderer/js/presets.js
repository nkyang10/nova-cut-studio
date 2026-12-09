// presets.js - creator-facing presets: project formats, export targets,
// caption styles, title-card styles and safe-zone guides.
// Pure data + helpers (no DOM, no imports) so the CLI and tests can reuse it.

export const PROJECT_PRESETS = [
  {
    id: 'youtube',
    label: 'YouTube',
    emoji: '▶️',
    aspect: '16:9',
    width: 1920, height: 1080, fps: 30,
    blurb: 'Long-form videos, vlogs, tutorials',
    tag: 'YouTube · 1080p',
    safe: 'youtube'
  },
  {
    id: 'shorts',
    label: 'Shorts & Reels',
    emoji: '📱',
    aspect: '9:16',
    width: 1080, height: 1920, fps: 30,
    blurb: 'TikTok, Reels, YouTube Shorts',
    tag: 'Vertical · 1080×1920',
    safe: 'vertical'
  },
  {
    id: 'square',
    label: 'IG Feed',
    emoji: '🖼️',
    aspect: '1:1',
    width: 1080, height: 1080, fps: 30,
    blurb: 'Square grid posts & carousels',
    tag: 'Square · 1080×1080',
    safe: 'square'
  },
  {
    id: 'portrait',
    label: 'IG Portrait',
    emoji: '💗',
    aspect: '4:5',
    width: 1080, height: 1350, fps: 30,
    blurb: 'Tall feed posts that fill the phone',
    tag: 'Portrait · 1080×1350',
    safe: 'portrait'
  },
  {
    id: 'landscape720',
    label: 'Quick HD',
    emoji: '✨',
    aspect: '16:9',
    width: 1280, height: 720, fps: 30,
    blurb: 'Fast drafts and previews',
    tag: 'HD · 1280×720',
    safe: 'youtube'
  }
];

export const PRESET_IDS = PROJECT_PRESETS.map(p => p.id);

export function getPreset(id) {
  return PROJECT_PRESETS.find(p => p.id === id) || null;
}

// Closest preset for an arbitrary frame size (used when loading old projects).
export function presetIdFor(width, height) {
  const w = Number(width) || 0, h = Number(height) || 0;
  if (!(w > 0 && h > 0)) return 'custom';
  let best = 'custom', bestErr = Infinity;
  for (const p of PROJECT_PRESETS) {
    const err = Math.abs(Math.log((w / h) / (p.width / p.height)));
    if (err < bestErr) { bestErr = err; best = p.id; }
  }
  return bestErr <= 0.02 ? best : 'custom';
}

export function aspectLabel(width, height) {
  const w = Number(width) || 0, h = Number(height) || 0;
  if (!(w > 0 && h > 0)) return '—';
  const g = gcd(Math.round(w), Math.round(h)) || 1;
  const aw = Math.round(w / g), ah = Math.round(h / g);
  // collapse to the usual broadcast ratios when close enough
  const ratio = w / h;
  const known = [[16, 9], [9, 16], [4, 3], [3, 4], [1, 1], [4, 5], [5, 4], [21, 9], [2, 1]];
  for (const [kw, kh] of known) {
    if (Math.abs(ratio - kw / kh) < 0.012) return `${kw}:${kh}`;
  }
  return aw > 40 || ah > 40 ? ratio.toFixed(2) + ':1' : `${aw}:${ah}`;
}

function gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { const t = b; b = a % b; a = t; } return a; }

// Where the same edit can be delivered in one batch export.
export const EXPORT_TARGETS = [
  { id: 'youtube', label: 'YouTube 1080p', emoji: '▶️', width: 1920, height: 1080, fps: 30, ext: '' },
  { id: 'shorts', label: 'Shorts / Reels 9:16', emoji: '📱', width: 1080, height: 1920, fps: 30, ext: '_shorts' },
  { id: 'square', label: 'IG Feed 1:1', emoji: '🖼️', width: 1080, height: 1080, fps: 30, ext: '_square' },
  { id: 'portrait', label: 'IG Portrait 4:5', emoji: '💗', width: 1080, height: 1350, fps: 30, ext: '_portrait' },
  { id: 'hd720', label: 'HD 720p', emoji: '✨', width: 1280, height: 720, fps: 30, ext: '_720p' }
];

// Caption looks. `patch` is applied to project.subtitleStyle.
// `highlightColor` tints *emphasis* markup in the cue text (see
// subtitles.js parseEmphasis); it defaults to the pink app accent when a
// style or project predates the field.
export const CAPTION_STYLES = [
  {
    id: 'classic', label: 'Classic', swatch: ['#FFFFFF', '#4A3B52'],
    patch: { size: 48, color: '#ffffff', outline: true, bg: false, bgColor: '#4A3B52', bgOpacity: 0.75, animation: 'fade', uppercase: false, highlightColor: '#FF5C93' }
  },
  {
    id: 'bubble', label: 'Bubble', swatch: ['#FF8FC7', '#FFFFFF'],
    patch: { size: 44, color: '#ffffff', outline: false, bg: true, bgColor: '#FF8FC7', bgOpacity: 0.92, animation: 'pop', uppercase: false, highlightColor: '#FFE9A8' }
  },
  {
    id: 'bold', label: 'Bold Pop', swatch: ['#FFE9A8', '#4A3B52'],
    patch: { size: 58, color: '#ffffff', outline: true, bg: false, bgColor: '#4A3B52', bgOpacity: 0.7, animation: 'pop', uppercase: true, highlightColor: '#FF5C93' }
  },
  {
    id: 'punchy', label: 'Punchy', swatch: ['#FF5C93', '#FFFFFF'],
    patch: { size: 60, color: '#ffffff', outline: true, bg: true, bgColor: '#4A3B52', bgOpacity: 0.92, animation: 'pop', uppercase: true, bold: true, highlightColor: '#FF5C93' }
  },
  {
    id: 'highlight', label: 'Highlight', swatch: ['#FFE9A8', '#4A3B52'],
    patch: { size: 50, color: '#4A3B52', outline: false, bg: true, bgColor: '#FFE9A8', bgOpacity: 0.95, animation: 'slideup', uppercase: false, highlightColor: '#FF5C93' }
  },
  {
    id: 'candy', label: 'Candy', swatch: ['#FF5C93', '#FFFFFF'],
    patch: { size: 52, color: '#ffffff', outline: true, bg: true, bgColor: '#FF5C93', bgOpacity: 0.85, animation: 'pop', uppercase: false, highlightColor: '#FFE9A8' }
  },
  {
    id: 'clean', label: 'Clean', swatch: ['#FFFFFF', '#8A7B93'],
    patch: { size: 46, color: '#ffffff', outline: false, bg: false, bgColor: '#4A3B52', bgOpacity: 0.7, animation: 'fade', uppercase: false, highlightColor: '#FF5C93' }
  }
];

export const CAPTION_STYLE_IDS = CAPTION_STYLES.map(s => s.id);

export function captionStyle(id) {
  return CAPTION_STYLES.find(s => s.id === id) || null;
}

// Title-card / end-card looks for the in-app card generator (canvas drawing).
export const CARD_STYLES = [
  { id: 'blush', label: 'Blush', from: '#FFE1EF', to: '#FFB3D9', ink: '#4A3B52', accent: '#FF5C93' },
  { id: 'mint', label: 'Mint', from: '#D7F7EE', to: '#9FE8D2', ink: '#3F5B53', accent: '#2FA98A' },
  { id: 'lavender', label: 'Lavender', from: '#E9DDFF', to: '#CDB4FF', ink: '#443A63', accent: '#8B6BFF' },
  { id: 'butter', label: 'Butter', from: '#FFF4D1', to: '#FFE9A8', ink: '#5A4A2E', accent: '#E0A63A' },
  { id: 'sky', label: 'Sky', from: '#DDEEFF', to: '#A9D4FF', ink: '#33465E', accent: '#3D8BE0' }
];

// Brand kit: creator-friendly colour palettes (Sprint 6). Each palette mirrors
// the CARD_STYLES shape (from/to gradient stops, accent, ink text colour) so
// drawCard, template plans and the GUI can all consume the same objects.
export const BRAND_PALETTES = [
  { id: 'candy', name: 'Candy Pop', from: '#FFE1EF', to: '#FFB3D9', accent: '#FF5C93', ink: '#4A3B52' },
  { id: 'mint', name: 'Fresh Mint', from: '#D7F7EE', to: '#9FE8D2', accent: '#2FA98A', ink: '#3F5B53' },
  { id: 'sunset', name: 'Sunset Glow', from: '#FFE8D1', to: '#FFB59C', accent: '#FF7A59', ink: '#5A3A2E' },
  { id: 'ocean', name: 'Ocean Breeze', from: '#DDEEFF', to: '#A9D4FF', accent: '#3D8BE0', ink: '#33465E' },
  { id: 'grape', name: 'Grape Soda', from: '#E9DDFF', to: '#CDB4FF', accent: '#8B6BFF', ink: '#443A63' },
  { id: 'midnight', name: 'Midnight Neon', from: '#2B2440', to: '#4A3B63', accent: '#FFD3E4', ink: '#FFFFFF' }
];

export const BRAND_PALETTE_IDS = BRAND_PALETTES.map(p => p.id);

// Palette lookup. Unknown ids fall back to the first palette so a stale saved
// project never renders without colours (same philosophy as styleFor in cards.js).
export function paletteById(id) {
  return BRAND_PALETTES.find(p => p.id === id) || BRAND_PALETTES[0];
}

// Font presets for titles and cards. `family` is the binary choice the export
// path understands ('rounded' | 'ui', see titleFontFamily in exporter.js);
// `canvas` is the CSS font stack used when drawing cards in the renderer.
export const BRAND_FONT_PRESETS = [
  { id: 'rounded', name: 'Rounded', family: 'rounded', weight: 700, canvas: "Fredoka, Nunito, 'Segoe UI', sans-serif", hint: 'Cute display face (bundled Fredoka)' },
  { id: 'ui', name: 'Clean Sans', family: 'ui', weight: 700, canvas: "Nunito, 'Segoe UI', sans-serif", hint: 'Neutral sans for dense text' }
];

export const BRAND_FONT_IDS = BRAND_FONT_PRESETS.map(f => f.id);

export function brandFontById(id) {
  return BRAND_FONT_PRESETS.find(f => f.id === id) || BRAND_FONT_PRESETS[0];
}

// Sprint 19A (task-43): CJK caption font stack - the family the export path
// burns captions with when cue text contains CJK code points (subtitles.js
// hasCjk). EMPIRICALLY verified on the reference Windows machine:
//   - the face exists: C:\Windows\Fonts\msyh.ttc (Microsoft YaHei), and
//   - libass resolves the NAME: the bundled ffmpeg's libass uses the
//     DirectWrite (with GDI) font provider on Windows, which maps
//     "Microsoft YaHei" -> MicrosoftYaHei; the Latin default (Arial) + CJK
//     glyphs instead fall back to MicrosoftJhengHeiUI - a TRADITIONAL
//     Chinese face, wrong for zh-CN content.
//   - the drawtext side already routes CJK text to the same face by FILE
//     (util.js fontFor -> C:/Windows/Fonts/msyh.ttc), so both burn-in paths
//     land on one consistent family. SimHei/Noto Sans CJK SC are NOT
//     installed here (verified by registry enumeration), so YaHei is the
//     stack; a machine without it degrades through libass's per-glyph
//     fallback rather than rendering blanks.
// Non-CJK projects are untouched: exporter.js only swaps this family in when
// a burned event actually contains CJK (byte-identical Arial output otherwise).
export const CJK_FONT_FAMILY = 'Microsoft YaHei';

// Ready-to-use card copy for promos.
export const CARD_TEMPLATES = [
  { id: 'hook', label: 'Hook', title: 'wait for it…', subtitle: 'stay till the end 💗' },
  { id: 'new', label: 'New video', title: 'NEW VIDEO!', subtitle: 'link in bio' },
  { id: 'follow', label: 'Follow me', title: 'follow for more', subtitle: '@yourhandle' },
  { id: 'outro', label: 'Outro', title: 'thanks for watching', subtitle: 'see you next time ✨' },
  { id: 'sale', label: 'Promo', title: 'SALE 20% OFF', subtitle: 'use code CUTE20' }
];

// Safe-zone guides, as fractions of the frame. Each zone is a band where the
// platform UI covers the video, so creators keep text out of it.
export const SAFE_ZONES = {
  youtube: [
    { x: 0, y: 0.9, w: 1, h: 0.1, label: 'player controls' }
  ],
  vertical: [
    { x: 0, y: 0, w: 1, h: 0.09, label: 'top UI' },
    { x: 0, y: 0.78, w: 1, h: 0.22, label: 'caption + actions' },
    { x: 0.78, y: 0.45, w: 0.22, h: 0.33, label: 'side buttons' }
  ],
  square: [
    { x: 0, y: 0.85, w: 1, h: 0.15, label: 'caption area' }
  ],
  portrait: [
    { x: 0, y: 0.85, w: 1, h: 0.15, label: 'caption area' }
  ],
  custom: []
};

export function safeZonesFor(width, height) {
  const id = presetIdFor(width, height);
  const p = getPreset(id);
  const key = p ? p.safe : (width >= height ? 'youtube' : 'vertical');
  return SAFE_ZONES[key] || [];
}

// Default export settings that match a project format (used by the export
// dialog and the batch exporter).
export function exportDefaultsFor(width, height, fps) {
  return {
    width: Math.round(Number(width) || 1920),
    height: Math.round(Number(height) || 1080),
    fps: Math.round(Number(fps) || 30)
  };
}
