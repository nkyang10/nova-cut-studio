// renderer/js/texttemplates.js - Text Templates / Lower Thirds engine
// (Sprint 78A, task-130; research N47: lower-thirds / text templates are
// table-stakes for a creator editor). Pure ESM; the only import is util.js
// (TITLE_ANIM_IDS / normalizeColor - the STABLE DOM-free surface). Safe in
// the browser renderer AND the headless CLI, unit-testable via node --test.
// The engine never touches the file system and never builds filter strings -
// it produces clip.title / subtitleStyle PATCHES that the existing title and
// caption render paths (preview.js drawClipTitle, exporter.js title burn,
// store.js makeClip title shape) already consume. TEMPLATES ARE DATA - NO
// exporter surgery (the S6 templates.js overlay contract is the precedent).
//
// DATA MODEL
//   A text template is a named text-style preset (canonical key order):
//     { id, name, category, patch, captionPatch? }
//       id           - unique non-empty key (<= TEXT_TEMPLATE_LIMITS.id chars)
//       name         - display name (<= TEXT_TEMPLATE_LIMITS.name chars;
//                      defaults to id)
//       category     - 'lowerThird' | 'titleCard' | 'quote' | 'socialOverlay'
//       patch        - a clip.title patch, ANY subset of the title style knobs:
//                      { x?, y?, size?, color?, animation?, bg?, bgColor?,
//                        bgOpacity?, uppercase?, font? }
//                      (store.makeClip's clip.title minus the content keys:
//                      templates never carry `text` - that is the creator's
//                      content - and never `on`: applying a template forces
//                      the title on, looks.js applyLooksToGroup precedent.)
//       captionPatch - OPTIONAL subtitle-style patch for the caption render
//                      path, ANY subset of { size?, color?, bottom?,
//                      outline?, bg?, bgColor?, bgOpacity?, animation?,
//                      uppercase? } (store's project.subtitleStyle shape;
//                      outline lives HERE - clip.title has no outline knob,
//                      the title preview hardcodes outline:true, see
//                      preview.js drawClipTitle).
//   POSITIONS are absolute pixels in the 1920x1080 REFERENCE frame
//   (TEXT_TEMPLATE_FRAME - store's default title anchor 960/540 is its
//   centre). templateToTitlePatch/applyTextTemplatesToGroup accept
//   opts.frame {width,height} and scale x/y/size to that frame exactly the
//   way store.js rescaleProjectElements does (x*sx, y*sy, size*min(sx,sy),
//   integer-rounded), so one template serves every project format.
//
// PATCH SEMANTICS (the whole contract - looks.js PATCH SEMANTICS verbatim):
//   a patch key PRESENT in the patch OVERRIDES that key in the base state;
//   a key ABSENT from the patch KEEPS the base value. Applying a template
//   therefore never silently resets knobs the template does not mention.
//   Junk knob values are DROPPED (with a warning) rather than forced - the
//   base value survives.
//
// LIBRARY ENVELOPE: { format: 'novacut-text-template-library', version: 1,
//   templates: [entry, ...] } - the looks.js S73 shape. Built-in registry:
//   TEXT_TEMPLATES - the eleven engine templates below. Library templates are
//   user data: at lookup time the BUILT-IN registry wins over a same-id
//   library entry (the library stays portable across engine versions).
//
// THE BUILT-IN CATALOG (reference frame 1920x1080; lower thirds anchor
// bottom-left, title cards centre, social overlays hug the corners the
// platform UI does NOT cover - presets.js SAFE_ZONES aware):
//   lowerThird
//     ltClassic    - the house lower third: white text on the app-pink bar,
//                    slideup, bottom-left.
//     ltMinimal    - no bar, thin white type, slideup, further into the corner.
//     ltBold       - uppercase butter-yellow on the dark plum bar, slideup.
//   titleCard
//     tcCentered   - big rounded centred title, fade, no bar.
//     tcNeon       - uppercase pop card, white on the app-pink bar.
//     tcElegant    - smaller clean-sans centred title, fade, no bar.
//   quote
//     quoteCard    - centred quote on a dark plum card, fade.
//     quoteHighlight- butter-yellow highlight card lower in the frame, slideup
//                    (+ a matching captionPatch for the caption path).
//   socialOverlay
//     socialHandle - bottom-right @handle pill, pop, pink bar.
//     socialCallout- top-centre uppercase callout, pop, pink bar
//                    (+ a matching captionPatch).
//     socialBadge  - small top-left badge, fade, butter bar.
//
// PURITY: no fs, no Date.now(), no Math.random(), no uid(); frozen inputs are
// never mutated (patches/states are rebuilt, never spread from untrusted
// input - the canonical object is BUILT key by key, so a __proto__ key can
// never leak); results are deep-frozen; the same input always yields a
// deep-equal result (looks.js/lutmanager.js precedent).
//
// ERROR POLICY (looks.js precedent): normalizeTextTemplate/templateToTitlePatch/
// templateToCaptionPatch's per-entry repair NEVER throw on junk data (they
// report via the opts.warn callback or degrade: unknown template -> null
// patch); the PERSISTENCE surface serializeTextTemplateLibrary/
// deserializeTextTemplateLibrary THROW on junk (ALL-OR-NOTHING: one bad entry
// or duplicate id refuses the WHOLE library - never half-loaded), and
// applyTextTemplatesToGroup throws when the template is unknown or the state
// list is not an array (a group operation either applies to the whole group
// or refuses - nothing half-applies).

import { TITLE_ANIM_IDS, normalizeColor } from './util.js';

export const TEXT_TEMPLATE_LIBRARY_FORMAT = 'novacut-text-template-library';
export const TEXT_TEMPLATE_LIBRARY_VERSION = 1;

// The four template categories (task-130): lower-third name/role bars,
// centred title cards, quote cards and social overlays (handles/callouts).
export const TEXT_TEMPLATE_CATEGORIES = Object.freeze(['lowerThird', 'titleCard', 'quote', 'socialOverlay']);

// Hard caps (untrusted input) - mirrors looks.js LOOK_LIMITS.
export const TEXT_TEMPLATE_LIMITS = Object.freeze({
  id: 80,
  name: 120
});

// The reference frame template positions/sizes are authored against.
export const TEXT_TEMPLATE_FRAME = Object.freeze({ width: 1920, height: 1080 });

// Mirrors projectTemplate.js TEMPLATE_CLIP_TITLE_DEFAULTS (store.makeClip's
// title shape - READ-ONLY source of truth; the mirror is pinned by tests, the
// TEMPLATE_SUBTITLE_STYLE_DEFAULTS precedent).
const TITLE_DEFAULTS = Object.freeze({
  on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
  animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
  uppercase: false, font: 'rounded'
});

// The subtitleStyle keys a captionPatch may carry (store.js project
// .subtitleStyle shape; `style`/`highlightColor`/`bold` are NOT template
// knobs - a template restyles layout/colour/motion, it does not rename the
// active caption style).
const CAPTION_PATCH_KEYS = Object.freeze(['size', 'color', 'bottom', 'outline', 'bg', 'bgColor', 'bgOpacity', 'animation', 'uppercase']);

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hasControlChars = (v) => /[\u0000-\u001f\u007f]/.test(v);
// 3-decimal rounding; -0 normalises to 0 (looks.js r3 / color.js precedent).
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };
// Short, safe rendering of an arbitrary value for messages (looks.js style).
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 60);
  } catch {
    return String(v);
  }
};

function deepFreeze(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

// Colour knob: keep ONLY what util.js normalizeColor actually accepts
// (#rgb/#rrggbb/#rrggbbaa/CSS name); junk DROPS the key (base survives -
// patch semantics), it is never silently replaced with the fallback.
function colorKnob(value, label, key, w) {
  const c = normalizeColor(value, null);
  if (c === null) {
    w(`text template "${label}" patch.${key} ${show(value)} is not a usable colour; the knob is dropped (the base value survives).`);
    return undefined;
  }
  return c;
}

// ---------------------------------------------------------------------------
// 1. the built-in registry
// ---------------------------------------------------------------------------

const TEXT_TEMPLATE_DEFS = [
  // lowerThird
  { id: 'ltClassic', name: 'Classic Lower Third', category: 'lowerThird',
    patch: { x: 160, y: 880, size: 56, color: '#ffffff', animation: 'slideup', bg: true, bgColor: '#FF5C93', bgOpacity: 0.85, uppercase: false, font: 'rounded' } },
  { id: 'ltMinimal', name: 'Minimal Lower Third', category: 'lowerThird',
    patch: { x: 120, y: 920, size: 44, color: '#ffffff', animation: 'slideup', bg: false, uppercase: false, font: 'ui' } },
  { id: 'ltBold', name: 'Bold Bar Lower Third', category: 'lowerThird',
    patch: { x: 120, y: 880, size: 52, color: '#FFE9A8', animation: 'slideup', bg: true, bgColor: '#4A3B52', bgOpacity: 0.9, uppercase: true, font: 'rounded' } },
  // titleCard
  { id: 'tcCentered', name: 'Centered Title Card', category: 'titleCard',
    patch: { x: 960, y: 540, size: 96, color: '#ffffff', animation: 'fade', bg: false, uppercase: false, font: 'rounded' } },
  { id: 'tcNeon', name: 'Neon Pop Card', category: 'titleCard',
    patch: { x: 960, y: 540, size: 88, color: '#ffffff', animation: 'pop', bg: true, bgColor: '#FF5C93', bgOpacity: 0.92, uppercase: true, font: 'rounded' } },
  { id: 'tcElegant', name: 'Elegant Title Card', category: 'titleCard',
    patch: { x: 960, y: 540, size: 72, color: '#ffffff', animation: 'fade', bg: false, uppercase: false, font: 'ui' } },
  // quote
  { id: 'quoteCard', name: 'Quote Card', category: 'quote',
    patch: { x: 960, y: 540, size: 64, color: '#ffffff', animation: 'fade', bg: true, bgColor: '#4A3B52', bgOpacity: 0.88, uppercase: false, font: 'ui' } },
  { id: 'quoteHighlight', name: 'Highlight Quote', category: 'quote',
    patch: { x: 960, y: 820, size: 56, color: '#4A3B52', animation: 'slideup', bg: true, bgColor: '#FFE9A8', bgOpacity: 0.95, uppercase: false, font: 'rounded' },
    captionPatch: { size: 50, color: '#4A3B52', outline: false, bg: true, bgColor: '#FFE9A8', bgOpacity: 0.95, animation: 'slideup', uppercase: false } },
  // socialOverlay
  { id: 'socialHandle', name: 'Social Handle Pill', category: 'socialOverlay',
    patch: { x: 1600, y: 1000, size: 44, color: '#ffffff', animation: 'pop', bg: true, bgColor: '#FF8FC7', bgOpacity: 0.85, uppercase: false, font: 'ui' } },
  { id: 'socialCallout', name: 'Social Callout', category: 'socialOverlay',
    patch: { x: 960, y: 160, size: 60, color: '#ffffff', animation: 'pop', bg: true, bgColor: '#FF5C93', bgOpacity: 0.9, uppercase: true, font: 'rounded' },
    captionPatch: { size: 52, color: '#ffffff', outline: true, bg: true, bgColor: '#FF5C93', bgOpacity: 0.9, animation: 'pop', uppercase: true } },
  { id: 'socialBadge', name: 'Social Badge', category: 'socialOverlay',
    patch: { x: 240, y: 120, size: 40, color: '#4A3B52', animation: 'fade', bg: true, bgColor: '#FFE9A8', bgOpacity: 0.92, uppercase: false, font: 'ui' } }
];

// Deep-frozen at module load; entries and their patches are shared read-only
// (templateToTitlePatch builds a NEW patch object per call - the registry is
// never handed out as a mutable patch).
export const TEXT_TEMPLATES = deepFreeze(TEXT_TEMPLATE_DEFS);
export const TEXT_TEMPLATE_IDS = Object.freeze(TEXT_TEMPLATES.map((t) => t.id));

// Registry lookup: the frozen entry with that id, or null (presets.js
// getPreset() precedent - a lookup miss is null, never a throw).
export function textTemplateById(id) {
  if (typeof id !== 'string') return null;
  return TEXT_TEMPLATES.find((t) => t.id === id.trim()) || null;
}

// ---------------------------------------------------------------------------
// 2. template entry normalization (the library entry shape)
// ---------------------------------------------------------------------------

// Canonicalize one title patch knob. Returns the canonical value, or
// undefined when the knob must be DROPPED (junk - the base value survives;
// patch semantics). Unknown keys never reach here (the canonical patch is
// built key by key).
function normalizeTitlePatchKey(key, value, label, w) {
  switch (key) {
    case 'x':
    case 'y': {
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        w(`text template "${label}" patch.${key} ${show(value)} is not a finite number; the knob is dropped (the base value survives).`);
        return undefined;
      }
      const c = Math.round(clampNum(n, 0, 16384));
      if (c !== n) w(`text template "${label}" patch.${key} ${n} clamped to ${c}.`);
      return c;
    }
    case 'size': {
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        w(`text template "${label}" patch.size ${show(value)} is not a finite number; the knob is dropped (the base value survives).`);
        return undefined;
      }
      const c = Math.round(clampNum(n, 8, 400));
      if (c !== n) w(`text template "${label}" patch.size ${n} clamped to ${c}.`);
      return c;
    }
    case 'color':
    case 'bgColor':
      return colorKnob(value, label, key, w);
    case 'animation': {
      const a = typeof value === 'string' ? value.trim() : '';
      if (!TITLE_ANIM_IDS.includes(a)) {
        w(`text template "${label}" patch.animation ${show(value)} is not one of ${TITLE_ANIM_IDS.join('/')}; the knob is dropped (the base animation survives).`);
        return undefined;
      }
      return a;
    }
    case 'bg':
    case 'uppercase': {
      if (typeof value !== 'boolean') {
        w(`text template "${label}" patch.${key} ${show(value)} is not a boolean; the knob is dropped (the base value survives).`);
        return undefined;
      }
      return value;
    }
    case 'bgOpacity': {
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        w(`text template "${label}" patch.bgOpacity ${show(value)} is not a finite number; the knob is dropped (the base value survives).`);
        return undefined;
      }
      return r3(clampNum(n, 0, 1));
    }
    case 'font': {
      if (typeof value !== 'string' || !value.trim() || hasControlChars(value) || value.length > 20) {
        w(`text template "${label}" patch.font ${show(value)} is not a usable font name; the knob is dropped (the base font survives).`);
        return undefined;
      }
      return value.trim();
    }
    default:
      return undefined; // unreachable: callers pass known keys only
  }
}

// Canonicalize one captionPatch knob (same drop-not-force policy).
function normalizeCaptionPatchKey(key, value, label, w) {
  switch (key) {
    case 'size': {
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        w(`text template "${label}" captionPatch.size ${show(value)} is not a finite number; the knob is dropped.`);
        return undefined;
      }
      return Math.round(clampNum(n, 8, 400));
    }
    case 'bottom': {
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        w(`text template "${label}" captionPatch.bottom ${show(value)} is not a finite number; the knob is dropped.`);
        return undefined;
      }
      return Math.round(clampNum(n, 0, 4000));
    }
    case 'color':
    case 'bgColor':
      return colorKnob(value, label, `captionPatch.${key}`, w);
    case 'animation': {
      const a = typeof value === 'string' ? value.trim() : '';
      if (!TITLE_ANIM_IDS.includes(a)) {
        w(`text template "${label}" captionPatch.animation ${show(value)} is not one of ${TITLE_ANIM_IDS.join('/')}; the knob is dropped.`);
        return undefined;
      }
      return a;
    }
    case 'outline':
    case 'bg':
    case 'uppercase': {
      if (typeof value !== 'boolean') {
        w(`text template "${label}" captionPatch.${key} ${show(value)} is not a boolean; the knob is dropped.`);
        return undefined;
      }
      return value;
    }
    case 'bgOpacity': {
      const n = toNum(value);
      if (!Number.isFinite(n)) {
        w(`text template "${label}" captionPatch.bgOpacity ${show(value)} is not a finite number; the knob is dropped.`);
        return undefined;
      }
      return r3(clampNum(n, 0, 1));
    }
    default:
      return undefined;
  }
}

function buildPatch(source, keys, normalize, label, w) {
  const patch = {};
  for (const key of keys) {
    if (source[key] === undefined) continue;
    const v = normalize(key, source[key], label, w);
    if (v !== undefined) patch[key] = v;
  }
  return patch;
}

const TITLE_PATCH_KEYS = ['x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor', 'bgOpacity', 'uppercase', 'font'];

// normalizeTextTemplate(value, warn) -> deep-frozen canonical entry, or null
// (refused) with a warning. Repairs with warnings where safe (missing name
// -> id, junk category -> 'titleCard', dropped junk knobs); refuses the
// ENTRY when id is unusable. Unknown keys (including __proto__ /
// constructor) are dropped silently - never spread.
export function normalizeTextTemplate(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(value)) {
    w(`text template entry is not an object (got ${show(value)}); refused.`);
    return null;
  }
  let id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!id || hasControlChars(id)) {
    w('text template entry has no usable id; refused.');
    return null;
  }
  if (id.length > TEXT_TEMPLATE_LIMITS.id) {
    w(`text template entry id truncated to ${TEXT_TEMPLATE_LIMITS.id} chars.`);
    id = id.slice(0, TEXT_TEMPLATE_LIMITS.id);
  }
  let name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name) {
    w(`text template entry "${id.slice(0, 30)}" has no name; using the id.`);
    name = id;
  }
  if (name.length > TEXT_TEMPLATE_LIMITS.name) {
    w(`text template entry "${id.slice(0, 30)}" name truncated to ${TEXT_TEMPLATE_LIMITS.name} chars.`);
    name = name.slice(0, TEXT_TEMPLATE_LIMITS.name);
  }
  let category = typeof value.category === 'string' ? value.category.trim() : '';
  if (!TEXT_TEMPLATE_CATEGORIES.includes(category)) {
    w(`text template entry "${id.slice(0, 30)}" category ${show(value.category)} is not one of ${TEXT_TEMPLATE_CATEGORIES.join('/')}; using 'titleCard'.`);
    category = 'titleCard';
  }
  const patch = buildPatch(isObj(value.patch) ? value.patch : {}, TITLE_PATCH_KEYS, normalizeTitlePatchKey, id, w);
  if (!isObj(value.patch) && value.patch !== undefined && value.patch !== null) {
    w(`text template "${id.slice(0, 30)}" patch is not an object (got ${show(value.patch)}); using an empty patch.`);
  }
  const out = { id, name, category, patch };
  // captionPatch is optional: present -> canonicalised (possibly empty);
  // absent -> the key is ABSENT (the caption path is untouched).
  if (value.captionPatch !== undefined) {
    if (!isObj(value.captionPatch)) {
      w(`text template "${id.slice(0, 30)}" captionPatch is not an object (got ${show(value.captionPatch)}); the caption patch is dropped.`);
    } else {
      out.captionPatch = buildPatch(value.captionPatch, CAPTION_PATCH_KEYS, normalizeCaptionPatchKey, id, w);
    }
  }
  return deepFreeze(out);
}

// ---------------------------------------------------------------------------
// 3. templateToTitlePatch / templateToCaptionPatch - a template id -> a patch
// ---------------------------------------------------------------------------

// Resolve a template entry: built-in registry FIRST, then opts.templates
// (library entries, looks.js looks option precedent); junk entries are
// dropped with a warning; a built-in id always wins over a library entry.
function resolveTemplate(templateId, o, w) {
  const id = typeof templateId === 'string' ? templateId.trim() : '';
  if (!id) {
    w(`text template id ${show(templateId)} is not a non-empty string; no patch produced.`);
    return null;
  }
  let entry = textTemplateById(id);
  if (!entry && Array.isArray(o.templates)) {
    for (const candidate of o.templates) {
      const norm = normalizeTextTemplate(candidate, w);
      if (norm && norm.id === id) { entry = norm; break; }
    }
  }
  if (!entry) {
    w(`text template "${id.slice(0, 40)}" is not a known template; no patch produced.`);
    return null;
  }
  return entry;
}

// Optional frame scaling: { width, height } -> scale factors, or null when
// the frame is absent/invalid (positions stay in the reference frame).
function frameScale(opts) {
  const f = isObj(opts.frame) ? opts.frame : null;
  if (!f) return null;
  const w = Number(f.width), h = Number(f.height);
  if (!(Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)) return null;
  return { sx: w / TEXT_TEMPLATE_FRAME.width, sy: h / TEXT_TEMPLATE_FRAME.height };
}

// templateToTitlePatch(templateId, opts) -> a deep-frozen clip.title patch
// (canonical key order, ONLY the keys the template carries - patch
// semantics: absent keys keep the base title value), or null when the
// template is unknown (a lookup miss - presets.js getPreset precedent; a
// warning is reported via opts.warn). The patch composes with the existing
// title render: Object.assign(clip.title, templateToTitlePatch(id)) is
// exactly the S6 templates.js overlay contract - NO exporter surgery.
// opts (all optional):
//   templates - extra template entries to search AFTER the built-in registry
//               (e.g. deserializeTextTemplateLibrary output).
//   frame     - { width, height }: scale x/y/size from the 1920x1080
//               reference frame to this frame (store.js rescaleProjectElements
//               convention: x*sx, y*sy, size*min(sx,sy), integer-rounded).
//   warn      - warning callback (one per repair/miss).
export function templateToTitlePatch(templateId, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const w = typeof o.warn === 'function' ? o.warn : () => {};
  const entry = resolveTemplate(templateId, o, w);
  if (!entry) return null;
  const src = isObj(entry.patch) ? entry.patch : {};
  const scale = frameScale(o);
  const patch = {};
  for (const key of TITLE_PATCH_KEYS) {
    if (src[key] === undefined) continue;
    let v = src[key];
    if (scale) {
      if (key === 'x') v = Math.round(v * scale.sx);
      else if (key === 'y') v = Math.round(v * scale.sy);
      else if (key === 'size') v = Math.max(8, Math.round(v * Math.min(scale.sx, scale.sy)));
    }
    patch[key] = v;
  }
  return deepFreeze(patch);
}

// templateToCaptionPatch(templateId, opts) -> a deep-frozen subtitleStyle
// patch (the caption render path's knobs), or null when the template is
// unknown OR carries no captionPatch (the caption path is untouched -
// absence is a decision, not a miss). Same opts as templateToTitlePatch.
export function templateToCaptionPatch(templateId, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const w = typeof o.warn === 'function' ? o.warn : () => {};
  const entry = resolveTemplate(templateId, o, w);
  if (!entry) return null;
  if (!isObj(entry.captionPatch)) return null;
  const patch = {};
  for (const key of CAPTION_PATCH_KEYS) {
    if (entry.captionPatch[key] !== undefined) patch[key] = entry.captionPatch[key];
  }
  return deepFreeze(patch);
}

// ---------------------------------------------------------------------------
// 4. library shape: serialize/deserialize named templates (looks S73 shape)
// ---------------------------------------------------------------------------

// serializeTextTemplateLibrary(library) -> JSON text of the
// { format, version, templates: [...] } envelope. `library` is an array of
// template entries (or { templates: [...] } / { entries: [...] }).
// ALL-OR-NOTHING (looks/lutmanager library precedent): one unusable entry or
// one duplicate id THROWS - nothing is serialised. Entries are canonicalised
// first (repairs happen silently; refusals throw).
export function serializeTextTemplateLibrary(library) {
  const entries = Array.isArray(library)
    ? library
    : isObj(library) && Array.isArray(library.templates) ? library.templates
    : isObj(library) && Array.isArray(library.entries) ? library.entries
    : null;
  if (!entries) {
    throw new Error('texttemplates: serializeTextTemplateLibrary expects an array of template entries (or { templates: [...] } / { entries: [...] })');
  }
  const templates = [];
  const seen = new Set();
  for (let i = 0; i < entries.length; i++) {
    const canonical = normalizeTextTemplate(entries[i]);
    if (!canonical) {
      throw new Error(`texttemplates: library entry ${i} is not a valid template - the whole library is refused (all-or-nothing, looks.js precedent)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`texttemplates: duplicate template id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    templates.push(canonical);
  }
  return JSON.stringify({ format: TEXT_TEMPLATE_LIBRARY_FORMAT, version: TEXT_TEMPLATE_LIBRARY_VERSION, templates });
}

// deserializeTextTemplateLibrary(json) -> deep-frozen array of canonical
// template entries. BOM tolerated. Throws on junk / invalid JSON / wrong
// format / unknown version / one bad entry / duplicate id - ALL-OR-NOTHING
// (never half-loaded).
export function deserializeTextTemplateLibrary(json) {
  let doc;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('texttemplates: library is not valid JSON');
  }
  if (!isObj(doc)) throw new Error('texttemplates: expected a library object');
  if (doc.format !== TEXT_TEMPLATE_LIBRARY_FORMAT) {
    throw new Error(`texttemplates: library format must be "${TEXT_TEMPLATE_LIBRARY_FORMAT}" (got ${show(doc.format)})`);
  }
  if (doc.version !== TEXT_TEMPLATE_LIBRARY_VERSION) {
    throw new Error(`texttemplates: unsupported library version ${show(doc.version)} (engine writes ${TEXT_TEMPLATE_LIBRARY_VERSION})`);
  }
  if (!Array.isArray(doc.templates)) throw new Error('texttemplates: library templates must be an array');
  const out = [];
  const seen = new Set();
  for (let i = 0; i < doc.templates.length; i++) {
    const canonical = normalizeTextTemplate(doc.templates[i]);
    if (!canonical) {
      throw new Error(`texttemplates: library entry ${i} is not a valid template - the whole library is refused (never half-loaded)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`texttemplates: duplicate template id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    out.push(canonical);
  }
  return deepFreeze(out);
}

// ---------------------------------------------------------------------------
// 5. title state normalization + group application (for the S82 batch)
// ---------------------------------------------------------------------------

// normalizeTitleState(raw, warn) -> deep-frozen canonical clip.title state
// (store.makeClip's shape - the mirror of projectTemplate.js repairTitle):
// junk NEVER throws, it degrades to the defaults with a warning. Exported
// because the S82 batch apply path and any title-consuming module need the
// same repair vocabulary (store.js itself stays READ-ONLY).
export function normalizeTitleState(raw, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  const t = isObj(raw) ? raw : {};
  if (raw !== undefined && raw !== null && !isObj(raw)) w('clip title is not an object; using defaults.');
  const d = TITLE_DEFAULTS;
  return deepFreeze({
    on: typeof t.on === 'boolean' ? t.on : d.on,
    text: typeof t.text === 'string' ? t.text : (t.text == null ? '' : String(t.text)),
    x: Number.isFinite(toNum(t.x)) ? toNum(t.x) : d.x,
    y: Number.isFinite(toNum(t.y)) ? toNum(t.y) : d.y,
    size: Number.isFinite(toNum(t.size)) ? toNum(t.size) : d.size,
    color: typeof t.color === 'string' && t.color ? t.color : d.color,
    animation: TITLE_ANIM_IDS.includes(t.animation) ? t.animation : d.animation,
    bg: typeof t.bg === 'boolean' ? t.bg : d.bg,
    bgColor: typeof t.bgColor === 'string' && t.bgColor ? t.bgColor : d.bgColor,
    bgOpacity: Number.isFinite(toNum(t.bgOpacity)) ? r3(clampNum(toNum(t.bgOpacity), 0, 1)) : d.bgOpacity,
    uppercase: typeof t.uppercase === 'boolean' ? t.uppercase : d.uppercase,
    font: typeof t.font === 'string' && t.font ? t.font : d.font
  });
}

// applyTextTemplatesToGroup(templateId, titleStates, opts) -> a deep-frozen
// array of patched title states: for EACH state, normalizeTitleState's
// repair, the template patch merged OVER it (patch keys override, absent
// keys keep the base - see the PATCH SEMANTICS header), and on forced true
// (applying a template means the title is on - looks.js applyLooksToGroup
// precedent). Text is NEVER touched - templates carry no content.
// opts: the same templates/frame/warn options as templateToTitlePatch
// (per-state warnings are prefixed with "titleStates[i]: ").
// THROWS (refuses loudly - a group operation never half-applies):
//   - an unknown templateId (templateToTitlePatch would return null),
//   - titleStates that is not an array.
// Individual junk STATES are fine - they normalize to the defaults with a
// warning, like every title consumer treats them.
export function applyTextTemplatesToGroup(templateId, titleStates, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const patch = templateToTitlePatch(templateId, { templates: o.templates, frame: o.frame, warn: null });
  if (!patch) {
    throw new Error(`texttemplates: applyTextTemplatesToGroup refuses template "${String(templateId).slice(0, 40)}" - the template is not known; nothing was applied (all-or-nothing)`);
  }
  if (!Array.isArray(titleStates)) {
    throw new Error('texttemplates: applyTextTemplatesToGroup expects an array of clip.title states');
  }
  const outerWarn = typeof o.warn === 'function' ? o.warn : () => {};
  const out = titleStates.map((state, i) => {
    const w = (m) => outerWarn(`titleStates[${i}]: ${m}`);
    const base = normalizeTitleState(state, w);
    const merged = { ...base };
    for (const key of Object.keys(patch)) merged[key] = patch[key];
    merged.on = true;
    return normalizeTitleState(merged, w);
  });
  return deepFreeze(out);
}