// templates.js - pure template engine (Sprint 6). A catalogue of creator
// templates (intro / outro / lower-third / hook) whose build(opts) turns user
// options into a deterministic placement plan the GUI can feed to the
// EXISTING insertion machinery. No DOM, no node: imports - the only import is
// the pure brand-kit data in presets.js.
//
// Plan contract (consumed by the GUI glue, not by this module):
//   { clips: [
//       { mediaKind: 'card',    cardOpts: {...drawCard opts...}, start, duration, transition }
//     | { mediaKind: 'overlay', titlePatch: {...clip.title fields...}, start, duration }
//     ], total, warnings: [] }
//
//   total = max(start + duration) over all clips (ms-rounded).
//   warnings is always an array; human-readable strings describing every
//   clamp/fallback that happened. build() is pure: same opts -> deep-equal plan.
//
// GLUE the GUI engineer writes later (nothing in here touches the store):
//   card clips:    const dataUrl = drawCard(item.cardOpts);
//                  const p = await window.api.saveCard(dataUrl, cardFileName(item.cardOpts.title));
//                  const [media] = await importMedia([p]);
//                  then insertCard(media.id, item.start, item.duration, { fadeIn: 0.25, fadeOut: 0.25 })
//                  or fold item into an applyMontage plan (fill in mediaId).
//   overlay clips: patch clip.title of the timeline content under the time
//                  span [start, start + duration). For the two-phase lower
//                  third, split the underlying clip at the phase boundary
//                  first (store.splitClipAt) so each phase owns its own clip,
//                  then Object.assign(clip.title, item.titlePatch) - exactly
//                  the patch shape store.applyMontage already applies.
//
// Lower-third representation (documented choice): TWO contiguous overlay
// clips instead of one animated title. Phase 1 shows the name alone
// (animation 'slideup'); phase 2 shows "name · role" (animation 'pop') for
// the hold; the phase boundary is a hard cut and the overlay window simply
// ends ("out"). This is the simplest faithful representation because
// clip.title has no timeline of its own - one clip = one text + one
// animation - and it needs no new renderer/exporter features.
import { BRAND_PALETTES } from './presets.js';

export const MIN_DURATION = 0.5;
export const MAX_DURATION = 30;
export const MIN_FRAME = 64;
export const MAX_FRAME = 8192;
export const MAX_TITLE_CHARS = 60;
export const MAX_SUBTITLE_CHARS = 90;
export const MAX_HANDLE_CHARS = 40;
export const DEFAULT_WIDTH = 1080;
export const DEFAULT_HEIGHT = 1920;

function round3(n) { return Math.round(n * 1000) / 1000; }

function clampDuration(v, fallback, label, warnings) {
  let d = Number(v);
  if (!Number.isFinite(d)) {
    warnings.push(`${label}: duration "${v}" is not a number - using ${fallback}s`);
    d = fallback;
  }
  if (d < MIN_DURATION) {
    warnings.push(`${label}: duration clamped up to ${MIN_DURATION}s`);
    d = MIN_DURATION;
  } else if (d > MAX_DURATION) {
    warnings.push(`${label}: duration clamped down to ${MAX_DURATION}s`);
    d = MAX_DURATION;
  }
  return round3(d);
}

function capText(v, max, label, warnings) {
  let s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const chars = [...s]; // code points: emoji-safe
  if (chars.length > max) {
    warnings.push(`${label}: text truncated from ${chars.length} to ${max} characters`);
    s = chars.slice(0, max).join('');
  }
  return s;
}

function textOr(v, max, label, warnings, fallback) {
  const s = capText(v, max, label, warnings);
  if (!s) warnings.push(`${label}: no text given - using default`);
  return s || fallback;
}

function dim(v, fallback, label, warnings) {
  const n = Number(v);
  if (v != null && v !== '' && !Number.isFinite(n)) {
    warnings.push(`${label}: dimension "${v}" is not a number - using ${fallback}`);
  }
  return clampDim(Number.isFinite(n) ? n : fallback);
}

function clampDim(n) {
  return Math.min(MAX_FRAME, Math.max(MIN_FRAME, Math.round(n)));
}

// Resolve opts.palette (also accepted as opts.brand): a BRAND_PALETTES id, a
// custom {from,to,accent,ink} object, or nothing (null -> drawCard style
// lookup). Unknown ids fall back to the first brand palette with a warning.
function resolvePalette(v, label, warnings) {
  if (v == null || v === '') return null;
  if (typeof v === 'string') {
    const p = BRAND_PALETTES.find(x => x.id === v);
    if (!p) {
      warnings.push(`${label}: palette "${v}" is unknown - falling back to "${BRAND_PALETTES[0].id}"`);
      return { ...BRAND_PALETTES[0] };
    }
    return { ...p };
  }
  if (typeof v === 'object') {
    const hex = s => typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.trim());
    if (hex(v.from) && hex(v.to) && hex(v.accent) && hex(v.ink)) {
      return {
        id: typeof v.id === 'string' && v.id ? v.id : 'custom',
        from: v.from.trim(), to: v.to.trim(), accent: v.accent.trim(), ink: v.ink.trim()
      };
    }
    warnings.push(`${label}: palette object needs valid #rrggbb from/to/accent/ink - falling back to "${BRAND_PALETTES[0].id}"`);
    return { ...BRAND_PALETTES[0] };
  }
  warnings.push(`${label}: palette must be a palette id or object - ignoring`);
  return null;
}

function planStart(opts) {
  const s = Number(opts.start);
  return Number.isFinite(s) && s > 0 ? round3(s) : 0;
}

// Assemble the final plan: total = max(start + duration), ms-rounded.
function makePlan(clips, warnings) {
  const total = clips.length ? round3(Math.max(...clips.map(c => c.start + c.duration))) : 0;
  return { clips, total, warnings };
}

// Shared card-opts builder for the 'card' templates.
function cardClip(templateId, opts, layout, defaults, warnings) {
  const start = planStart(opts);
  const duration = clampDuration(opts.duration, defaults.duration, templateId, warnings);
  const title = textOr(opts.text, MAX_TITLE_CHARS, `${templateId} title`, warnings, defaults.title);
  const subtitle = opts.subtitle != null && String(opts.subtitle).trim()
    ? capText(opts.subtitle, MAX_SUBTITLE_CHARS, `${templateId} subtitle`, warnings)
    : (defaults.subtitle || '');
  const handle = opts.handle != null && String(opts.handle).trim()
    ? capText(opts.handle, MAX_HANDLE_CHARS, `${templateId} handle`, warnings)
    : '';
  const width = dim(opts.width, DEFAULT_WIDTH, templateId, warnings);
  const height = dim(opts.height, DEFAULT_HEIGHT, templateId, warnings);
  const palette = resolvePalette(opts.palette != null ? opts.palette : opts.brand, templateId, warnings);
  const cardOpts = {
    layout,
    title,
    subtitle,
    width,
    height,
    confetti: opts.confetti != null ? opts.confetti : defaults.confetti
  };
  if (handle) cardOpts.handle = handle;
  if (palette) cardOpts.palette = palette;
  if (opts.styleId != null && String(opts.styleId)) cardOpts.styleId = String(opts.styleId);
  return { mediaKind: 'card', cardOpts, start, duration, transition: null };
}

// Template defaults (kept beside the catalog so build() never depends on
// `this` and stays callable detached).
const INTRO_DEFAULTS = { title: 'Welcome to my channel', subtitle: '', duration: 3, confetti: 'normal' };
const OUTRO_DEFAULTS = { title: 'Thanks for watching', subtitle: 'subscribe for more', duration: 4, confetti: 'low' };
const LOWERTHIRD_DEFAULTS = { title: 'Your name', subtitle: 'Your role', duration: 4 };
const HOOK_DEFAULTS = { title: 'wait for it…', subtitle: '', duration: 2.5, confetti: 'low' };

/**
 * TEMPLATE_CATALOG - every template is
 * { id, name, description, kind: 'card'|'overlay', defaults, build(opts) }.
 * build(opts) accepts { text, subtitle?, handle?, duration?, start?, width,
 * height, palette?|brand?, styleId?, confetti? } and returns the plan shape
 * documented in the file header. Pure + deterministic.
 */
export const TEMPLATE_CATALOG = [
  {
    id: 'intro',
    name: 'Branded intro',
    description: 'Opening card with big title, subtitle and confetti - drop it at the start of a video.',
    kind: 'card',
    defaults: INTRO_DEFAULTS,
    build(opts = {}) {
      const warnings = [];
      const clip = cardClip('intro', opts, 'intro', INTRO_DEFAULTS, warnings);
      return makePlan([clip], warnings);
    }
  },
  {
    id: 'outro',
    name: 'Outro / subscribe',
    description: 'End card with a subscribe-or-follow prompt and an optional @handle chip.',
    kind: 'card',
    defaults: OUTRO_DEFAULTS,
    build(opts = {}) {
      const warnings = [];
      // subtitle stays as small supporting text; the handle (if given)
      // becomes the @chip drawn by the outro card layout.
      const clip = cardClip('outro', opts, 'outro', OUTRO_DEFAULTS, warnings);
      return makePlan([clip], warnings);
    }
  },
  {
    id: 'lowerthird',
    name: 'Lower third',
    description: 'Styled name/role bar as a two-phase clip.title overlay: name slides in, role joins, hold, end.',
    kind: 'overlay',
    defaults: LOWERTHIRD_DEFAULTS,
    build(opts = {}) {
      const warnings = [];
      const start = planStart(opts);
      let duration = clampDuration(opts.duration, LOWERTHIRD_DEFAULTS.duration, 'lowerthird', warnings);
      // both phases need room: enforce a 1.2s floor (0.5s minimum per phase).
      if (duration < 1.2) {
        warnings.push('lowerthird: duration extended to 1.2s so both phases stay readable');
        duration = 1.2;
      }
      duration = round3(duration);
      const name = textOr(opts.text, MAX_TITLE_CHARS, 'lowerthird name', warnings, LOWERTHIRD_DEFAULTS.title);
      const role = opts.subtitle != null && String(opts.subtitle).trim()
        ? capText(opts.subtitle, MAX_SUBTITLE_CHARS, 'lowerthird role', warnings)
        : (LOWERTHIRD_DEFAULTS.subtitle || '');
      const width = dim(opts.width, DEFAULT_WIDTH, 'lowerthird', warnings);
      const height = dim(opts.height, DEFAULT_HEIGHT, 'lowerthird', warnings);
      const palette = resolvePalette(opts.palette != null ? opts.palette : opts.brand, 'lowerthird', warnings);
      // clip.title x/y are CENTRE-anchored (see exporter titleFilter), so the
      // anchor sits left-of-centre and low: the classic lower-third corner.
      const x = Math.round(width * 0.34);
      const y = Math.round(height * 0.78);
      const size = Math.round(Math.min(96, Math.max(24, width * 0.034)));
      const patch = (text, animation) => ({
        on: true, text, x, y, size,
        color: '#ffffff',
        animation,
        bg: true,
        bgColor: palette ? palette.accent : '#FF8FC7',
        bgOpacity: 0.85,
        uppercase: false,
        font: 'rounded'
      });
      // Phase timing: name alone for ~40% (min 0.5s), then name + role hold.
      const nameDur = round3(Math.min(Math.max(duration * 0.4, 0.5), duration - 0.5));
      const holdDur = round3(duration - nameDur);
      const clips = [
        { mediaKind: 'overlay', titlePatch: patch(name, 'slideup'), start, duration: nameDur },
        {
          mediaKind: 'overlay',
          titlePatch: patch(role ? `${name} · ${role}` : name, 'pop'),
          start: round3(start + nameDur),
          duration: holdDur
        }
      ];
      return makePlan(clips, warnings);
    }
  },
  {
    id: 'hook',
    name: 'Hook card',
    description: 'Bold attention card for the first 2-3 seconds of a short: big text + accent bar.',
    kind: 'card',
    defaults: HOOK_DEFAULTS,
    build(opts = {}) {
      const warnings = [];
      const clip = cardClip('hook', opts, 'hook', HOOK_DEFAULTS, warnings);
      return makePlan([clip], warnings);
    }
  }
];

export function templateIds() {
  return TEMPLATE_CATALOG.map(t => t.id);
}

export function templateById(id) {
  return TEMPLATE_CATALOG.find(t => t.id === id) || null;
}

// Convenience for callers that only have an id string.
export function buildTemplate(id, opts = {}) {
  const t = templateById(id);
  return t ? t.build(opts) : null;
}

// ---------- GUI glue helpers (Sprint 6-B, pure) ----------
// The Templates modal pre-fills its form from these and uses the phase
// boundary to decide where to split the underlying clip. Both stay pure so
// the headless tests can cover them.

/**
 * Default form values for a template id: { text, subtitle, handle, duration }.
 * `handle` always starts empty (the outro layout adds the @ prefix itself);
 * feeding the result straight back into build() must produce no warnings.
 * Returns null for an unknown id.
 */
export function defaultTemplateOpts(id) {
  const t = templateById(id);
  if (!t) return null;
  const d = t.defaults || {};
  const duration = Number(d.duration);
  return {
    text: d.title != null ? String(d.title) : '',
    subtitle: d.subtitle != null ? String(d.subtitle) : '',
    handle: '',
    duration: Number.isFinite(duration) ? duration : 3
  };
}

/**
 * Timeline start of the SECOND phase of an overlay plan (the split point a
 * two-phase lower third needs), or null when the plan is a card plan or has
 * fewer than two overlay clips.
 */
export function overlayPhaseBoundary(plan) {
  if (!plan || !Array.isArray(plan.clips)) return null;
  const overlays = plan.clips.filter(c => c && c.mediaKind === 'overlay');
  if (overlays.length < 2) return null;
  return overlays[1].start;
}