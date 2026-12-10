// projectTemplate.js - pure project template engine (Sprint 56A, task-93).
//
// The Project Template Library turns a live NovaCut project into a shareable
// TEMPLATE: the project STRUCTURE (track layout, format preset, effect
// defaults - mix / brand / subtitle style / chroma / titles / transitions /
// keyframes - the intro/title sequence and the media-bin organization) with
// every media FILE reference replaced by a placeholder. Templates never carry
// media bytes and never carry file paths: a bin entry is a
// { placeholder: 'media', kind, name, ... } metadata record the user relinks
// after applying (the S56-B GUI feeds placeholder media - empty path - to the
// existing batch-relink flow; this module never touches app.js or the store).
//
// Template structure (format 'novacut-template', version 1):
//   {
//     format, version, id, name, description,
//     project: {
//       name, width, height, fps, preset,
//       subtitleStyle, mix,
//       brand: { on, mediaRef|null, corner, margin, scale, opacity },
//       markers: [ { time, label } ],
//       tracks: [ { key, kind, name, height, role?, muted, locked, visible,
//                   clips: [ clipTpl ] } ]
//     },
//     mediaBin: { entries: [ { key, placeholder: 'media', kind, name,
//                              duration, width, height, fps, hasVideo,
//                              hasAudio, tags?, rating?, keywords? } ] }
//   }
//   clipTpl = { ref, mediaRef, start, inPoint, duration, speed, volume,
//               opacity, muted, fit, transform, fadeIn, fadeOut, chroma,
//               title, transition, keyframes? }
//   chroma.bg.mediaRef and brand.mediaRef replace media ids; keyframes ride
//   verbatim (pure geometry data). Per-clip color grading (clip.color) is
//   deliberately NOT captured: custom LUTs are user FILE paths and paths
//   never cross the template boundary (same policy as media paths). Subtitle
//   CUES (project.subtitles) are content, not structure: the style is
//   captured, the cues are not.
//
// extractTemplate opts: { name?, description?, includeBins?, includeIntro? }
//   includeBins (default true): full bin entries (relink metadata +
//     organization tags/rating/keywords, ABSENT stays absent). false -> LEAN
//     entries ({ key, placeholder, kind, name, duration }) so a shared
//     template drops the creator's media-inventory metadata. The bin section
//     itself is ALWAYS present: every clip mediaRef resolves, so a template
//     can never half-apply.
//   includeIntro (default true): capture the intro/title sequence. The
//     sequence = clips with an active title overlay (title.on === true) OR
//     starting inside [0, INTRO_WINDOW_SEC) - the branded intro zone
//     mirroring templates.js INTRO_DEFAULTS.duration (3s). false -> those
//     clips are stripped from the template tracks (one summary warning).
//     Documented caveat: a full-length clip starting at t=0 also falls in
//     the window, so includeIntro:false strips it too - the user asked for
//     a scaffold without the opening treatment.
//
// House contract (the queueModel.js / templates.js register):
//   - pure ESM: no DOM, no node:, no module-level mutable state. The imports
//     are the pure util.js enums, presets.js ids and mediaorg.js org repair
//     helpers - all dependency-free or data-only, so no cycle is possible.
//   - deterministic: no Date, no uid(), no Math.random anywhere; ids are
//     sequential ('t1'/'c1'/'m1'/'mk1'); identical input -> byte-identical
//     JSON (canonical key order, first-reference bin key order, stable
//     marker sort).
//   - junk-tolerant: repairs and drops ride one human-readable warning each
//     (the validate.js register); structural breakage is REFUSED instead.
//   - non-mutating: frozen inputs are safe (ESM strict mode throws on any
//     accidental write); every output object/array is fresh.
//
// Refusal vs repair (the "never half-apply" policy):
//   REFUSE (validateTemplate ok:false -> applyTemplate ok:false, project
//   null, NOTHING applied): non-object template, unknown format, missing or
//   unsupported version, project block missing, tracks missing/not an array,
//   a track kind outside video|audio, mediaBin.entries present but not an
//   array, duplicate bin keys.
//   REPAIR (warnings, never throws): junk fields defaulted/clamped,
//   uninterpretable clips dropped, dangling mediaRefs drop the referencing
//   clip, unknown extra keys ignored - exactly the normalizeProject split
//   between per-item repair and structural refusal. A successfully applied
//   project is always COMPLETE with respect to the validated template.
//
// API:
//   extractTemplate(project, opts) -> { template|null, warnings }
//   validateTemplate(raw)          -> { ok, template|null, errors, warnings }
//   applyTemplate(template, opts)  -> { ok, project|null, errors, warnings }
//                                     opts: { name? } project-name override
//   serializeTemplate(template)    -> { ok, json|null, errors }
//   parseTemplate(text)            -> { ok, template|null, errors, warnings }
//   createLibrary(templates)       -> { ok, library|null, errors }  (strict write)
//   serializeLibrary(library)      -> { ok, json|null, errors }     (strict)
//   parseLibrary(text)             -> { ok, library|null, warnings } (lenient read)
//   listLibrary(library)           -> { ok, items, warnings }
// The library file SHAPE is
//   { format: 'novacut-template-library', version: 1, templates: [template...] }.
// Write is strict (one corrupt entry refuses the whole save); read is lenient
// (a corrupt entry is skipped with a warning so one bad file never eats the
// rest of the library). Persistent unique ids across saves are S56-B's job
// (userData wiring); this engine only guarantees the shape + determinism.

import { TRANSITION_LIST, FIT_IDS, TITLE_ANIM_IDS } from './util.js';
import { PRESET_IDS, CAPTION_STYLE_IDS, presetIdFor } from './presets.js';
import { normalizeMediaTags, normalizeMediaKeywords, clampMediaRating } from './mediaorg.js';

export const TEMPLATE_FORMAT = 'novacut-template';
export const TEMPLATE_VERSION = 1;
export const TEMPLATE_LIBRARY_FORMAT = 'novacut-template-library';
export const TEMPLATE_LIBRARY_VERSION = 1;
// The branded intro zone mirrors templates.js INTRO_DEFAULTS.duration (3s).
export const INTRO_WINDOW_SEC = 3;
export const MAX_WARNINGS = 100;

// ---- mirrors of the engine constants (validate.js / presets.js own the
// originals; tests pin the mirror, the SPONSOR_VOICE_PRESETS precedent) ----
export const TEMPLATE_TRACK_ROLES = Object.freeze(['music', 'voice', 'sfx']);
export const TEMPLATE_BRAND_CORNERS = Object.freeze(['tl', 'tc', 'tr', 'ml', 'mr', 'bl', 'bc', 'br']);
export const TEMPLATE_CAPTION_ANIMATIONS = Object.freeze(['none', 'fade', 'pop', 'slideup']);
export const TEMPLATE_CHROMA_BG_TYPES = Object.freeze(['none', 'color', 'image']);
export const TEMPLATE_VOICE_PRESETS = Object.freeze(['podcast', 'punchy', 'asmr']);
export const TEMPLATE_MEDIA_KINDS = Object.freeze(['video', 'audio', 'image']);
export const TEMPLATE_SUBTITLE_STYLE_DEFAULTS = Object.freeze({
  on: true, size: 48, color: '#ffffff', bottom: 60, outline: true,
  bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
  animation: 'fade', uppercase: false, style: 'classic'
});
export const TEMPLATE_MIX_DEFAULTS = Object.freeze({
  ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1,
  noiseRemove: false, voicePreset: null
});
export const TEMPLATE_BRAND_DEFAULTS = Object.freeze({
  on: false, mediaRef: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9
});
export const TEMPLATE_CHROMA_DEFAULTS = Object.freeze({
  on: false, color: '#00ff00', similarity: 0.3, blend: 0.1,
  bg: Object.freeze({ type: 'none', color: '#000000', mediaRef: null })
});
export const TEMPLATE_CLIP_TITLE_DEFAULTS = Object.freeze({
  on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
  animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
  uppercase: false, font: 'rounded'
});
// Caps mirrored from validate.js LIMITS / MAX_TIME (the project load path).
const LIMITS = Object.freeze({ tracks: 64, clips: 5000, media: 5000, markers: 500 });
const MAX_TIME = 1e7;
const MEDIA_MAX_DURATION = 86400;
const MIN_TRANSITION_DUR = 0.1;
const MARKER_LABEL_MAX = 120;
const ID_SLUG_MAX = 48;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 32;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Warnings sink with the validate.js cap + dedupe register. Optional seed
// array (applyTemplate merges the validation warnings into the result).
function makeWarn(seed = []) {
  const warnings = [...seed];
  return {
    warnings,
    warn(msg) {
      if (warnings.length >= MAX_WARNINGS) {
        if (warnings.length === MAX_WARNINGS) warnings.push('Further warnings suppressed.');
        return;
      }
      if (!warnings.includes(msg)) warnings.push(msg);
    }
  };
}

// Template-shape ref tolerance: the canonical field is mediaRef (extract +
// validate write it), but a hand-edited template may still carry the project
// shape's mediaId. Both are accepted; mediaRef wins.
function resolveRefField(src) {
  if (typeof src.mediaRef === 'string' && src.mediaRef.trim()) return src.mediaRef.trim();
  if (typeof src.mediaId === 'string' && src.mediaId.trim()) return src.mediaId.trim();
  return null;
}

// JSON-safe deep copy that drops forbidden (prototype-pollution) keys with a
// warning. Every output object is built field-by-field from whitelisted
// sources; this copy is the one path that rides unknown-but-plain data
// (clip.keyframes) verbatim, so it gets the guard too.
function deepCopySafe(value, label, warn, depth = 0) {
  if (depth > MAX_DEPTH) { warn(`${label}: nesting too deep; value dropped.`); return undefined; }
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    return (typeof value === 'string' || typeof value === 'boolean') ? value : undefined;
  }
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < value.length; i++) {
      const v = deepCopySafe(value[i], `${label}[${i}]`, warn, depth + 1);
      if (v !== undefined) out.push(v);
    }
    return out;
  }
  const out = {};
  for (const k of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(k)) { warn(`${label}: forbidden key "${k}" dropped.`); continue; }
    const v = deepCopySafe(value[k], `${label}.${k}`, warn, depth + 1);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// Deterministic id slug: unicode letters/digits kept, everything else a '-',
// trimmed, capped. CJK names survive (the app is i18n'd); an empty slug falls
// back to 'template'.
function slugifyTemplateId(name) {
  const s = String(name == null ? '' : name)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+/, '')
    .slice(0, ID_SLUG_MAX)
    .replace(/-+$/, '');
  return s || 'template';
}

const finitePos = (v) => { const n = toNum(v); return Number.isFinite(n) && n > 0 ? n : null; };
const finiteNonNeg = (v) => { const n = toNum(v); return Number.isFinite(n) && n >= 0 ? n : null; };

// ---------- shared field repairers (extract + validate use the same rules) ----------

function repairHeader(src, warn) {
  let width = finitePos(src.width);
  if (width === null) { if (src.width !== undefined && src.width !== null) warn(`project width "${String(src.width).slice(0, 24)}" is not a positive number; using 1920.`); width = 1920; }
  let height = finitePos(src.height);
  if (height === null) { if (src.height !== undefined && src.height !== null) warn(`project height "${String(src.height).slice(0, 24)}" is not a positive number; using 1080.`); height = 1080; }
  const wClamped = Math.round(clampNum(width, 2, 16384));
  const hClamped = Math.round(clampNum(height, 2, 16384));
  if (wClamped !== width) warn(`Project width ${width} clamped to ${wClamped}.`);
  if (hClamped !== height) warn(`Project height ${height} clamped to ${hClamped}.`);
  width = wClamped;
  height = hClamped;
  let fps = toNum(src.fps);
  if (!Number.isFinite(fps) || fps <= 0 || fps > 1000) {
    if (src.fps !== undefined && src.fps !== null) warn(`project fps "${String(src.fps).slice(0, 24)}" is out of range; using 30.`);
    fps = 30;
  }
  let preset = src.preset;
  if (typeof preset !== 'string' || !PRESET_IDS.includes(preset)) {
    if (preset !== undefined && preset !== null && preset !== 'custom') {
      warn(`Unknown project preset "${String(preset).slice(0, 40)}"; using "${presetIdFor(width, height)}".`);
    }
    preset = presetIdFor(width, height);
  } else if (preset !== 'custom') {
    const derived = presetIdFor(width, height);
    if (derived !== 'custom' && derived !== preset) preset = derived; // frame edited by hand: keep in sync (validate.js policy)
  }
  return { name: typeof src.name === 'string' && src.name.trim() ? src.name.trim() : 'Untitled Project', width, height, fps, preset };
}

function repairTransform(raw, warn) {
  const t = isObj(raw) ? raw : {};
  if (raw !== undefined && raw !== null && !isObj(raw)) warn(`transform is not an object; using defaults.`);
  return {
    x: Number.isFinite(toNum(t.x)) ? toNum(t.x) : 0,
    y: Number.isFinite(toNum(t.y)) ? toNum(t.y) : 0,
    scale: Number.isFinite(toNum(t.scale)) ? toNum(t.scale) : 1,
    rotation: Number.isFinite(toNum(t.rotation)) ? toNum(t.rotation) : 0
  };
}

function repairTitle(raw, warn) {
  const d = TEMPLATE_CLIP_TITLE_DEFAULTS;
  const t = isObj(raw) ? raw : {};
  if (raw !== undefined && raw !== null && !isObj(raw)) warn(`clip title is not an object; using defaults.`);
  return {
    on: typeof t.on === 'boolean' ? t.on : d.on,
    text: typeof t.text === 'string' ? t.text : (t.text == null ? '' : String(t.text)),
    x: Number.isFinite(toNum(t.x)) ? toNum(t.x) : d.x,
    y: Number.isFinite(toNum(t.y)) ? toNum(t.y) : d.y,
    size: Number.isFinite(toNum(t.size)) ? toNum(t.size) : d.size,
    color: typeof t.color === 'string' && t.color ? t.color : d.color,
    animation: TITLE_ANIM_IDS.includes(t.animation) ? t.animation : d.animation,
    bg: typeof t.bg === 'boolean' ? t.bg : d.bg,
    bgColor: typeof t.bgColor === 'string' && t.bgColor ? t.bgColor : d.bgColor,
    bgOpacity: Number.isFinite(toNum(t.bgOpacity)) ? clampNum(toNum(t.bgOpacity), 0, 1) : d.bgOpacity,
    uppercase: typeof t.uppercase === 'boolean' ? t.uppercase : d.uppercase,
    font: typeof t.font === 'string' && t.font ? t.font : d.font
  };
}

// resolveMediaRef maps a source media id to its bin key. Dangling refs
// become null (the caller warns). Shared by clips' chroma bg + brand.
function repairChroma(raw, resolveMediaRef, label, warn) {
  const d = TEMPLATE_CHROMA_DEFAULTS;
  const c = isObj(raw) ? raw : {};
  const bgSrc = isObj(c.bg) ? c.bg : {};
  if (c.bg !== undefined && c.bg !== null && !isObj(c.bg)) warn(`${label}: chroma background is not an object; using defaults.`);
  let bgType = bgSrc.type;
  if (!TEMPLATE_CHROMA_BG_TYPES.includes(bgType)) {
    if (bgType !== undefined && bgType !== null) warn(`${label}: chroma background type "${String(bgType).slice(0, 20)}" is unknown; using "none".`);
    bgType = d.bg.type;
  }
  let bgRef = null;
  const bgRawRef = resolveRefField(bgSrc);
  if (bgRawRef !== null) {
    bgRef = resolveMediaRef(bgRawRef);
    if (bgRef === null) warn(`${label}: chroma background image is not in the template media bin; background image cleared.`);
  }
  return {
    on: typeof c.on === 'boolean' ? c.on : d.on,
    color: typeof c.color === 'string' && c.color ? c.color : d.color,
    similarity: Number.isFinite(toNum(c.similarity)) ? clampNum(toNum(c.similarity), 0, 1) : d.similarity,
    blend: Number.isFinite(toNum(c.blend)) ? clampNum(toNum(c.blend), 0, 1) : d.blend,
    bg: { type: bgType, color: typeof bgSrc.color === 'string' && bgSrc.color ? bgSrc.color : d.bg.color, mediaRef: bgRef }
  };
}

function repairTransition(raw, warn) {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) { warn(`invalid transition removed.`); return null; }
  let type = raw.type;
  if (!TRANSITION_LIST.includes(type)) {
    if (type !== undefined && type !== null) warn(`unknown transition type "${String(type).slice(0, 20)}" replaced with "fade".`);
    type = 'fade';
  }
  const d = toNum(raw.duration);
  return { type, duration: Number.isFinite(d) && d > 0 ? d : MIN_TRANSITION_DUR };
}

function repairSubtitleStyle(raw, warn) {
  const d = TEMPLATE_SUBTITLE_STYLE_DEFAULTS;
  if (!isObj(raw)) {
    if (raw !== undefined && raw !== null) warn('subtitleStyle is not an object; using defaults.');
    return { ...d };
  }
  const st = { ...raw };
  for (const [key, def] of Object.entries(d)) if (!(key in st)) st[key] = def;
  st.on = typeof st.on === 'boolean' ? st.on : true;
  st.outline = typeof st.outline === 'boolean' ? st.outline : true;
  st.bg = typeof st.bg === 'boolean' ? st.bg : false;
  st.uppercase = typeof st.uppercase === 'boolean' ? st.uppercase : false;
  st.size = Math.round(clampNum(Number.isFinite(toNum(st.size)) ? toNum(st.size) : 48, 8, 400));
  st.bottom = Math.round(clampNum(Number.isFinite(toNum(st.bottom)) ? toNum(st.bottom) : 60, 0, 4000));
  st.color = typeof st.color === 'string' && st.color ? st.color : '#ffffff';
  st.bgColor = typeof st.bgColor === 'string' && st.bgColor ? st.bgColor : '#FF8FC7';
  st.bgOpacity = Number.isFinite(toNum(st.bgOpacity)) ? clampNum(toNum(st.bgOpacity), 0, 1) : 0.9;
  if (!TEMPLATE_CAPTION_ANIMATIONS.includes(st.animation)) st.animation = 'fade';
  if (!CAPTION_STYLE_IDS.includes(st.style)) st.style = 'classic';
  return st;
}

function repairMix(raw, warn) {
  const d = TEMPLATE_MIX_DEFAULTS;
  if (!isObj(raw)) {
    if (raw !== undefined && raw !== null) warn('mix is not an object; using defaults.');
    return { ...d };
  }
  const out = { ...raw };
  for (const [key, def] of Object.entries(d)) if (!(key in out)) out[key] = def;
  out.ducking = typeof out.ducking === 'boolean' ? out.ducking : d.ducking;
  out.loudnorm = typeof out.loudnorm === 'boolean' ? out.loudnorm : d.loudnorm;
  out.noiseRemove = typeof out.noiseRemove === 'boolean' ? out.noiseRemove : d.noiseRemove;
  out.musicVolume = Number.isFinite(toNum(out.musicVolume)) ? Math.max(0, toNum(out.musicVolume)) : d.musicVolume;
  out.voiceVolume = Number.isFinite(toNum(out.voiceVolume)) ? Math.max(0, toNum(out.voiceVolume)) : d.voiceVolume;
  if (out.voicePreset !== undefined && out.voicePreset !== null) {
    if (typeof out.voicePreset !== 'string' || !TEMPLATE_VOICE_PRESETS.includes(out.voicePreset)) {
      warn(`mix voice preset "${String(out.voicePreset).slice(0, 20)}" is unknown; using none.`);
      out.voicePreset = null;
    }
  } else {
    out.voicePreset = null;
  }
  return out;
}

function repairBrand(raw, resolveMediaRef, warn) {
  const d = TEMPLATE_BRAND_DEFAULTS;
  if (!isObj(raw)) {
    if (raw !== undefined && raw !== null) warn('brand watermark is not an object; using defaults.');
    return { ...d };
  }
  let mediaRef = null;
  const brandRawRef = resolveRefField(raw);
  if (brandRawRef !== null) {
    mediaRef = resolveMediaRef(brandRawRef);
    if (mediaRef === null) warn('brand watermark logo is not in the template media bin; logo cleared.');
  }
  let corner = raw.corner;
  if (!TEMPLATE_BRAND_CORNERS.includes(corner)) {
    if (corner !== undefined && corner !== null) warn(`brand corner "${String(corner).slice(0, 20)}" is unknown; using "br".`);
    corner = d.corner;
  }
  return {
    on: typeof raw.on === 'boolean' ? raw.on : d.on,
    mediaRef,
    corner,
    margin: Number.isFinite(toNum(raw.margin)) ? Math.max(0, toNum(raw.margin)) : d.margin,
    scale: Number.isFinite(toNum(raw.scale)) ? clampNum(toNum(raw.scale), 0, 1) : d.scale,
    opacity: Number.isFinite(toNum(raw.opacity)) ? clampNum(toNum(raw.opacity), 0, 1) : d.opacity
  };
}

// One media bin entry. FULL mode adds width/height/fps/hasVideo/hasAudio +
// the organization keys (absent stays absent); LEAN mode keeps only the
// relink minimum. `orgAllowed` is false for lean extraction.
function buildBinEntry(src, key, orgAllowed, warn) {
  let kind = src.kind;
  if (!TEMPLATE_MEDIA_KINDS.includes(kind)) {
    if (kind !== undefined && kind !== null) warn(`media bin entry "${key}": kind "${String(kind).slice(0, 20)}" is unknown; treating it as video.`);
    kind = 'video';
  }
  let name = typeof src.name === 'string' ? src.name.trim() : '';
  if (!name) { warn(`media bin entry "${key}": no usable name; using "unnamed media".`); name = 'unnamed media'; }
  let duration = toNum(src.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    warn(`media bin entry "${key}": invalid duration; using 1s.`);
    duration = 1;
  } else if (duration > MEDIA_MAX_DURATION) {
    duration = MEDIA_MAX_DURATION;
    warn(`media bin entry "${key}": duration clamped to ${MEDIA_MAX_DURATION}s.`);
  }
  const entry = { key, placeholder: 'media', kind, name, duration };
  if (orgAllowed) {
    // ABSENT STAYS ABSENT for the optional relink keys too: a LEAN entry
    // (extractTemplate includeBins:false) omits them and validation must not
    // re-seed them (idempotence), while applyTemplate fills the gaps at
    // instantiation. Full entries always carry every key.
    if ('width' in src) { const w = finitePos(src.width); entry.width = w === null ? null : Math.round(w); }
    if ('height' in src) { const h = finitePos(src.height); entry.height = h === null ? null : Math.round(h); }
    if ('fps' in src) entry.fps = finitePos(src.fps);
    if ('hasVideo' in src) entry.hasVideo = typeof src.hasVideo === 'boolean' ? src.hasVideo : kind !== 'audio';
    if ('hasAudio' in src) entry.hasAudio = typeof src.hasAudio === 'boolean' ? src.hasAudio : kind !== 'image';
    // organization: ABSENT stays absent (the mediaorg.js / validate.js precedent).
    if ('tags' in src) {
      if (src.tags !== null && src.tags !== undefined) {
        if (!Array.isArray(src.tags)) warn(`media bin entry "${key}": tags is not an array; ignored.`);
        else {
          const res = normalizeMediaTags(src.tags);
          for (const msg of res.warnings) warn(`media bin entry "${key}": ${msg}`);
          entry.tags = res.tags;
        }
      }
    }
    if ('rating' in src) {
      if (src.rating !== undefined) {
        if (src.rating === null) entry.rating = null; // canonical unrated value
        else {
          const next = clampMediaRating(src.rating);
          if (next === null) warn(`media bin entry "${key}": rating "${String(src.rating).slice(0, 20)}" is not a number; removed.`);
          else if (next !== src.rating) warn(`media bin entry "${key}": rating ${src.rating} normalized to ${next}.`);
          entry.rating = next;
        }
      }
    }
    if ('keywords' in src) {
      if (src.keywords !== null && src.keywords !== undefined) {
        if (!Array.isArray(src.keywords)) warn(`media bin entry "${key}": keywords is not an array; ignored.`);
        else {
          const res = normalizeMediaKeywords(src.keywords);
          for (const msg of res.warnings) warn(`media bin entry "${key}": ${msg}`);
          entry.keywords = res.keywords;
        }
      }
    }
  }
  return entry;
}

// ---------- extractTemplate ----------

/**
 * extractTemplate(project, opts) -> { template|null, warnings }
 * Captures the project STRUCTURE into a serializable template. Never throws;
 * never mutates the project (frozen inputs are safe). template is null only
 * when the project itself is not an object.
 */
export function extractTemplate(project, opts = {}) {
  const { warn, warnings } = makeWarn();
  const o = isObj(opts) ? opts : {};
  if (opts !== undefined && opts !== null && !isObj(opts)) warn('extractTemplate: opts is not an object; using defaults.');
  const includeBins = o.includeBins === undefined ? true : !!o.includeBins;
  const includeIntro = o.includeIntro === undefined ? true : !!o.includeIntro;

  let nameOpt = null;
  if (o.name !== undefined && o.name !== null) {
    if (typeof o.name === 'string' && o.name.trim()) nameOpt = o.name.trim();
    else warn(`extractTemplate: opts.name "${String(o.name).slice(0, 40)}" is not a usable name; ignoring.`);
  }
  let description = '';
  if (o.description !== undefined && o.description !== null) {
    if (typeof o.description === 'string') description = o.description.trim();
    else warn('extractTemplate: opts.description is not a string; ignoring.');
  }

  if (!isObj(project)) {
    warn('project is not an object; nothing to extract.');
    return { template: null, warnings };
  }

  const header = repairHeader(project, warn);

  // ---- media bin: keys assigned in FIRST-REFERENCE order (deterministic) ----
  const mediaList = Array.isArray(project.media) ? project.media : [];
  if (!Array.isArray(project.media) && project.media !== undefined && project.media !== null) {
    warn('project media is not an array; the template media bin will only hold what tracks reference (none).');
  }
  const mediaById = new Map();
  for (const m of mediaList) {
    if (!isObj(m)) continue; // junk media is invisible to the bin; a clip referencing it drops below
    if (typeof m.id === 'string' && m.id && !mediaById.has(m.id)) mediaById.set(m.id, m);
  }
  const keyByMediaId = new Map(); // source media id -> bin key
  const entries = [];             // bin entries in key order
  const entryByKey = new Map();   // bin key -> entry (timing repair lookups)
  let mediaSeq = 0;
  // Bin keys are assigned LAZILY on first reference from ANY site (clip
  // mediaId, chroma bg, brand logo) in traversal order - deterministic, and
  // order-independent for correctness: a chroma bg referencing media that a
  // LATER clip uses still resolves (the key is created on the spot).
  const binKeyFor = (mediaId) => {
    let key = keyByMediaId.get(mediaId);
    if (key !== undefined) return key;
    const src = mediaById.get(mediaId);
    if (!src) return null; // dangling
    if (entries.length >= LIMITS.media) { warn(`media bin is full (${LIMITS.media} entries); "${mediaId}" was not added.`); return null; }
    key = `m${++mediaSeq}`;
    const entry = buildBinEntry(src, key, includeBins, warn);
    keyByMediaId.set(mediaId, key);
    entries.push(entry);
    entryByKey.set(key, entry);
    return key;
  };
  const resolveMediaRef = binKeyFor;

  // ---- tracks + clips ----
  const tracksIn = Array.isArray(project.tracks) ? project.tracks : [];
  if (!Array.isArray(project.tracks)) {
    if (project.tracks !== undefined && project.tracks !== null) warn('project tracks is not an array; the template has no tracks.');
  }
  const tracks = [];
  let clipCount = 0;
  let introStripped = 0;
  let clipsOverflow = false;
  for (const track of tracksIn) {
    if (tracks.length >= LIMITS.tracks) { warn(`track cap reached (${LIMITS.tracks}); remaining tracks were not extracted.`); break; }
    if (!isObj(track)) { warn('Dropped a track that is not an object.'); continue; }
    if (track.kind !== 'video' && track.kind !== 'audio') {
      warn(`Dropped track "${track.name || '(unnamed)'}": invalid kind "${String(track.kind).slice(0, 20)}" (expected video|audio).`);
      continue;
    }
    const key = `t${tracks.length + 1}`;
    let tName = typeof track.name === 'string' ? track.name.trim() : '';
    if (!tName) tName = track.kind === 'video' ? 'Video' : 'Audio';
    const h = toNum(track.height);
    const height = Math.round(clampNum(Number.isFinite(h) ? h : (track.kind === 'video' ? 64 : 48), 24, 240));
    let role;
    if (track.kind === 'audio') {
      if (track.role !== undefined && track.role !== null) {
        if (TEMPLATE_TRACK_ROLES.includes(track.role)) role = track.role;
        else { warn(`Track "${tName}": unknown role "${String(track.role).slice(0, 20)}"; using "music".`); role = 'music'; }
      }
      // absent role stays absent (the validate.js byte-stability precedent)
    }
    const clipsIn = Array.isArray(track.clips) ? track.clips : [];
    if (!Array.isArray(track.clips) && track.clips !== undefined && track.clips !== null) {
      warn(`Track "${tName}": clips is not an array; using an empty one.`);
    }
    const clipTpl = [];
    for (const clip of clipsIn) {
      if (clipsOverflow) break;
      if (!isObj(clip)) { warn(`Dropped a clip on track "${tName}" that is not an object.`); continue; }
      if (clipCount >= LIMITS.clips) { warn(`clip cap reached (${LIMITS.clips}); remaining clips were not extracted.`); clipsOverflow = true; break; }
      const start = toNum(clip.start);
      const duration = toNum(clip.duration);
      const speed = toNum(clip.speed);
      const inPoint = toNum(clip.inPoint);
      if (!Number.isFinite(start) || !Number.isFinite(duration) || !Number.isFinite(speed) || !Number.isFinite(inPoint)) {
        warn(`Dropped clip ${clip.id || '(no id)'} on track "${tName}": non-numeric timing.`);
        continue;
      }
      if (!(duration > 0)) { warn(`Dropped clip ${clip.id || '(no id)'} on track "${tName}": duration ${duration} must be > 0.`); continue; }
      if (!(speed > 0)) { warn(`Dropped clip ${clip.id || '(no id)'} on track "${tName}": speed ${speed} must be > 0.`); continue; }
      // intro/title sequence filter (includeIntro:false strips the opening treatment)
      const titleOn = isObj(clip.title) && clip.title.on === true;
      if (!includeIntro && (titleOn || start < INTRO_WINDOW_SEC)) { introStripped++; continue; }
      // media reference -> bin key
      const mediaId = typeof clip.mediaId === 'string' ? clip.mediaId : null;
      const mediaRef = mediaId === null ? null : binKeyFor(mediaId);
      if (mediaRef === null) {
        warn(`Dropped clip ${clip.id || '(no id)'} on track "${tName}": unknown media id "${mediaId === null ? '(missing)' : String(mediaId).slice(0, 40)}".`);
        continue;
      }
      // timing repair (the validate.js clamp/drop register)
      const s = clampNum(start, 0, MAX_TIME);
      const ip = clampNum(inPoint, 0, MAX_TIME);
      let dur = Math.min(duration, MAX_TIME);
      const entry = entryByKey.get(mediaRef);
      const remaining = ((entry ? entry.duration : 1) - ip) / speed;
      if (!(remaining > 0)) {
        warn(`Dropped clip ${clip.id || '(no id)'}: inPoint ${ip}s is at or past the end of the source media.`);
        continue;
      }
      if (dur > remaining) {
        warn(`Clip ${clip.id || '(no id)'}: duration ${dur}s clamped to ${remaining}s (source media at ${speed}x).`);
        dur = remaining;
      }
      const fadeDur = dur;
      const fadeIn = clampNum(Number.isFinite(toNum(clip.fadeIn)) ? toNum(clip.fadeIn) : 0, 0, fadeDur);
      const fadeOut = clampNum(Number.isFinite(toNum(clip.fadeOut)) ? toNum(clip.fadeOut) : 0, 0, fadeDur);
      let fit = clip.fit;
      if (!FIT_IDS.includes(fit)) {
        if (fit !== undefined && fit !== null) warn(`Clip ${clip.id || '(no id)'}: unknown fit mode "${String(fit).slice(0, 20)}"; using "contain".`);
        fit = 'contain';
      }
      // keyframes: verbatim pure-geometry copy, ABSENT stays absent
      let keyframes;
      if ('keyframes' in clip && clip.keyframes !== undefined) {
        if (!Array.isArray(clip.keyframes)) warn(`Clip ${clip.id || '(no id)'}: keyframes is not an array; ignored.`);
        else {
          const copy = deepCopySafe(clip.keyframes, `clip ${clip.id || '(no id)'}`, warn);
          if (copy !== undefined) keyframes = copy;
        }
      }
      // chroma: the project shape carries chroma.bg.mediaId; repairChroma
      // accepts mediaRef OR mediaId (resolveRefField) and the template it
      // writes always uses mediaRef.
      const chroma = repairChroma(clip.chroma, resolveMediaRef, `Clip ${clip.id || '(no id)'}`, warn);
      clipCount++;
      const out = {
        ref: `c${clipCount}`,
        mediaRef,
        start: s,
        inPoint: ip,
        duration: dur,
        speed,
        volume: Number.isFinite(toNum(clip.volume)) ? toNum(clip.volume) : 1,
        opacity: Number.isFinite(toNum(clip.opacity)) ? toNum(clip.opacity) : 1,
        muted: typeof clip.muted === 'boolean' ? clip.muted : false,
        fit,
        transform: repairTransform(clip.transform, warn),
        fadeIn,
        fadeOut,
        chroma,
        title: repairTitle(clip.title, warn),
        transition: repairTransition(clip.transition, warn)
      };
      if (keyframes !== undefined) out.keyframes = keyframes;
      clipTpl.push(out);
    }
    const t = { key, kind: track.kind, name: tName, height, muted: typeof track.muted === 'boolean' ? track.muted : false, locked: typeof track.locked === 'boolean' ? track.locked : false, visible: typeof track.visible === 'boolean' ? track.visible : true, clips: clipTpl };
    if (role !== undefined) t.role = role;
    tracks.push(t);
  }
  if (introStripped) warn(`includeIntro:false stripped ${introStripped} intro/title clip(s) from the template.`);

  // ---- markers (no ids: apply regenerates them deterministically) ----
  const markers = [];
  const markersIn = Array.isArray(project.markers) ? project.markers : [];
  if (!Array.isArray(project.markers) && project.markers !== undefined && project.markers !== null) {
    warn('project markers is not an array; using none.');
  }
  for (const marker of markersIn) {
    if (markers.length >= LIMITS.markers) { warn(`marker cap reached (${LIMITS.markers}); remaining markers were not extracted.`); break; }
    if (!isObj(marker)) { warn('Dropped a marker that is not an object.'); continue; }
    const t = toNum(marker.time);
    if (!Number.isFinite(t)) { warn(`Dropped marker ${marker.id || '(no id)'}: non-numeric time.`); continue; }
    let label = typeof marker.label === 'string' ? marker.label : (marker.label == null ? '' : String(marker.label));
    label = label.slice(0, MARKER_LABEL_MAX);
    markers.push({ time: clampNum(t, 0, MAX_TIME), label });
  }
  markers.sort((a, b) => a.time - b.time);

  // ---- brand / mix / subtitle style (effect defaults) ----
  // repairBrand accepts brand.mediaRef OR the project shape's brand.mediaId.
  const brand = repairBrand(project.brand, resolveMediaRef, warn);
  const mix = repairMix(project.mix, warn);
  const subtitleStyle = repairSubtitleStyle(project.subtitleStyle, warn);

  const templateName = nameOpt || (typeof project.name === 'string' && project.name.trim() ? project.name.trim() : 'Untitled Template');
  const template = {
    format: TEMPLATE_FORMAT,
    version: TEMPLATE_VERSION,
    id: slugifyTemplateId(templateName),
    name: templateName,
    description,
    project: {
      name: header.name,
      width: header.width,
      height: header.height,
      fps: header.fps,
      preset: header.preset,
      subtitleStyle,
      mix,
      brand,
      markers,
      tracks
    },
    mediaBin: { entries }
  };
  return { template, warnings };
}

// ---------- validateTemplate ----------

/**
 * validateTemplate(raw) -> { ok, template|null, errors, warnings }
 * The single validation gate. ok:false (template null, errors listed) means
 * the template is REFUSED - applyTemplate will not half-apply it. Everything
 * else is repaired with warnings (the normalizeProject register). The
 * returned template is normalized: validate(extract output) is a no-op
 * (idempotent, deep-equal), which keeps serialize/determinism stable.
 */
export function validateTemplate(raw) {
  const { warn, warnings } = makeWarn();
  const errors = [];
  if (!isObj(raw)) {
    errors.push(`template is not an object${raw === null ? '' : ` (got ${Array.isArray(raw) ? 'array' : typeof raw})`}`);
    return { ok: false, template: null, errors, warnings };
  }
  if (raw.format !== TEMPLATE_FORMAT) {
    errors.push(`unknown template format "${String(raw.format).slice(0, 40)}" (expected "${TEMPLATE_FORMAT}")`);
  }
  if (!Number.isInteger(raw.version) || raw.version !== TEMPLATE_VERSION) {
    errors.push(`template version "${String(raw.version).slice(0, 20)}" is not supported (this engine reads version ${TEMPLATE_VERSION})`);
  }
  if (errors.length) return { ok: false, template: null, errors, warnings };

  // ---- name / description / id ----
  let name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) {
    if (raw.name !== undefined && raw.name !== null) warn('template name is not a usable string; using "Untitled Template".');
    name = 'Untitled Template';
  }
  let description = '';
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description === 'string') description = raw.description.trim();
    else warn('template description is not a string; using none.');
  }
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : slugifyTemplateId(name);

  // ---- project block ----
  if (!isObj(raw.project)) {
    errors.push('template has no project block (project must be an object)');
    return { ok: false, template: null, errors, warnings };
  }
  const proj = raw.project;
  const header = repairHeader(proj, warn);
  if (!Array.isArray(proj.tracks)) {
    errors.push('template project tracks must be an array');
    return { ok: false, template: null, errors, warnings };
  }

  // ---- media bin ----
  let entries = [];
  if (raw.mediaBin === undefined || raw.mediaBin === null) {
    warn('template has no mediaBin section; using an empty one (clip references will not resolve).');
  } else if (!isObj(raw.mediaBin) || !Array.isArray(raw.mediaBin.entries)) {
    errors.push('template mediaBin.entries must be an array');
    return { ok: false, template: null, errors, warnings };
  } else {
    const seenKeys = new Set();
    for (let i = 0; i < raw.mediaBin.entries.length; i++) {
      const e = raw.mediaBin.entries[i];
      if (!isObj(e)) { warn(`media bin entry ${i} is not an object; dropped.`); continue; }
      const key = typeof e.key === 'string' ? e.key.trim() : '';
      if (!key) { warn(`media bin entry ${i} has no usable key; dropped.`); continue; }
      if (seenKeys.has(key)) {
        errors.push(`duplicate media bin key "${key}" (entries ${[...seenKeys].indexOf(key) + 1} and ${i}); a template must be unambiguous`);
        continue;
      }
      seenKeys.add(key);
      entries.push(buildBinEntry(e, key, true, warn));
    }
  }
  const entryByKey = new Map(entries.map(e => [e.key, e]));
  const resolveMediaRef = (mediaId) => (entryByKey.has(mediaId) ? mediaId : null);

  // ---- tracks + clips ----
  const tracks = [];
  let clipCount = 0;
  let clipsOverflow = false;
  for (let ti = 0; ti < proj.tracks.length; ti++) {
    const track = proj.tracks[ti];
    if (tracks.length >= LIMITS.tracks) { warn(`track cap reached (${LIMITS.tracks}); remaining tracks were dropped.`); break; }
    if (!isObj(track)) { warn(`Dropped track ${ti}: not an object.`); continue; }
    if (track.kind !== 'video' && track.kind !== 'audio') {
      errors.push(`track ${ti} has invalid kind "${String(track.kind).slice(0, 20)}" (expected video|audio)`);
      continue;
    }
    const key = `t${tracks.length + 1}`;
    let tName = typeof track.name === 'string' ? track.name.trim() : '';
    if (!tName) tName = track.kind === 'video' ? 'Video' : 'Audio';
    const h = toNum(track.height);
    const height = Math.round(clampNum(Number.isFinite(h) ? h : (track.kind === 'video' ? 64 : 48), 24, 240));
    let role;
    if (track.kind === 'audio' && track.role !== undefined && track.role !== null) {
      if (TEMPLATE_TRACK_ROLES.includes(track.role)) role = track.role;
      else { warn(`Track "${tName}": unknown role "${String(track.role).slice(0, 20)}"; using "music".`); role = 'music'; }
    }
    if (!Array.isArray(track.clips)) {
      errors.push(`track "${tName}" clips must be an array`);
      continue;
    }
    const clipTpl = [];
    for (let ci = 0; ci < track.clips.length; ci++) {
      const clip = track.clips[ci];
      if (clipsOverflow) break;
      if (!isObj(clip)) { warn(`Dropped a clip on track "${tName}" that is not an object.`); continue; }
      if (clipCount >= LIMITS.clips) { warn(`clip cap reached (${LIMITS.clips}); remaining clips were dropped.`); clipsOverflow = true; break; }
      const start = toNum(clip.start);
      const duration = toNum(clip.duration);
      const speed = toNum(clip.speed);
      const inPoint = toNum(clip.inPoint);
      if (!Number.isFinite(start) || !Number.isFinite(duration) || !Number.isFinite(speed) || !Number.isFinite(inPoint)) {
        warn(`Dropped clip ${clip.ref || `(no ref) #${ci}`} on track "${tName}": non-numeric timing.`);
        continue;
      }
      if (!(duration > 0)) { warn(`Dropped clip ${clip.ref || `(no ref) #${ci}`} on track "${tName}": duration ${duration} must be > 0.`); continue; }
      if (!(speed > 0)) { warn(`Dropped clip ${clip.ref || `(no ref) #${ci}`} on track "${tName}": speed ${speed} must be > 0.`); continue; }
      const mediaRef = typeof clip.mediaRef === 'string' && clip.mediaRef.trim() ? clip.mediaRef.trim() : null;
      if (mediaRef === null || !entryByKey.has(mediaRef)) {
        warn(`Dropped clip ${clip.ref || `(no ref) #${ci}`} on track "${tName}": unknown media ref "${mediaRef === null ? '(missing)' : mediaRef.slice(0, 40)}".`);
        continue;
      }
      const s = clampNum(start, 0, MAX_TIME);
      const ip = clampNum(inPoint, 0, MAX_TIME);
      let dur = Math.min(duration, MAX_TIME);
      const entry = entryByKey.get(mediaRef);
      const remaining = (entry.duration - ip) / speed;
      if (!(remaining > 0)) {
        warn(`Dropped clip ${clip.ref || `(no ref) #${ci}`}: inPoint ${ip}s is at or past the end of the placeholder media.`);
        continue;
      }
      if (dur > remaining) {
        warn(`Clip ${clip.ref || `#${ci}`}: duration ${dur}s clamped to ${remaining}s (placeholder media at ${speed}x).`);
        dur = remaining;
      }
      let fit = clip.fit;
      if (!FIT_IDS.includes(fit)) {
        if (fit !== undefined && fit !== null) warn(`Clip ${clip.ref || `#${ci}`}: unknown fit mode "${String(fit).slice(0, 20)}"; using "contain".`);
        fit = 'contain';
      }
      const chroma = repairChroma(clip.chroma, resolveMediaRef, `Clip ${clip.ref || `#${ci}`}`, warn);
      let keyframes;
      if ('keyframes' in clip && clip.keyframes !== undefined) {
        if (!Array.isArray(clip.keyframes)) warn(`Clip ${clip.ref || `#${ci}`}: keyframes is not an array; ignored.`);
        else {
          const copy = deepCopySafe(clip.keyframes, `clip ${clip.ref || `#${ci}`}`, warn);
          if (copy !== undefined) keyframes = copy;
        }
      }
      clipCount++;
      const out = {
        ref: `c${clipCount}`,
        mediaRef,
        start: s,
        inPoint: ip,
        duration: dur,
        speed,
        volume: Number.isFinite(toNum(clip.volume)) ? toNum(clip.volume) : 1,
        opacity: Number.isFinite(toNum(clip.opacity)) ? toNum(clip.opacity) : 1,
        muted: typeof clip.muted === 'boolean' ? clip.muted : false,
        fit,
        transform: repairTransform(clip.transform, warn),
        fadeIn: clampNum(Number.isFinite(toNum(clip.fadeIn)) ? toNum(clip.fadeIn) : 0, 0, dur),
        fadeOut: clampNum(Number.isFinite(toNum(clip.fadeOut)) ? toNum(clip.fadeOut) : 0, 0, dur),
        chroma,
        title: repairTitle(clip.title, warn),
        transition: repairTransition(clip.transition, warn)
      };
      if (keyframes !== undefined) out.keyframes = keyframes;
      clipTpl.push(out);
    }
    const t = { key, kind: track.kind, name: tName, height, muted: typeof track.muted === 'boolean' ? track.muted : false, locked: typeof track.locked === 'boolean' ? track.locked : false, visible: typeof track.visible === 'boolean' ? track.visible : true, clips: clipTpl };
    if (role !== undefined) t.role = role;
    tracks.push(t);
  }

  // ---- markers ----
  const markers = [];
  const markersIn = Array.isArray(proj.markers) ? proj.markers : [];
  if (!Array.isArray(proj.markers) && proj.markers !== undefined && proj.markers !== null) {
    warn('template markers is not an array; using none.');
  }
  for (const marker of markersIn) {
    if (markers.length >= LIMITS.markers) { warn(`marker cap reached (${LIMITS.markers}); remaining markers were dropped.`); break; }
    if (!isObj(marker)) { warn('Dropped a marker that is not an object.'); continue; }
    const t = toNum(marker.time);
    if (!Number.isFinite(t)) { warn(`Dropped marker ${marker.id || '(no id)'}: non-numeric time.`); continue; }
    let label = typeof marker.label === 'string' ? marker.label : (marker.label == null ? '' : String(marker.label));
    markers.push({ time: clampNum(t, 0, MAX_TIME), label: label.slice(0, MARKER_LABEL_MAX) });
  }
  markers.sort((a, b) => a.time - b.time);

  const brand = repairBrand(proj.brand, resolveMediaRef, warn);
  const mix = repairMix(proj.mix, warn);
  const subtitleStyle = repairSubtitleStyle(proj.subtitleStyle, warn);

  const template = {
    format: TEMPLATE_FORMAT,
    version: TEMPLATE_VERSION,
    id,
    name,
    description,
    project: {
      name: header.name,
      width: header.width,
      height: header.height,
      fps: header.fps,
      preset: header.preset,
      subtitleStyle,
      mix,
      brand,
      markers,
      tracks
    },
    mediaBin: { entries }
  };
  return { ok: errors.length === 0, template: errors.length === 0 ? template : null, errors, warnings };
}

// ---------- applyTemplate ----------

/**
 * applyTemplate(template, opts) -> { ok, project|null, errors, warnings }
 * Instantiates a FRESH project structure from the template. The template is
 * validated first (validateTemplate); a refused template yields ok:false and
 * NOTHING is applied (never half-applies). Placeholder media are created with
 * an EMPTY path - the relink marker the S56-B GUI feeds to the batch-relink
 * flow. ids are deterministic sequential ('t1'/'c1'/'m1'/'mk1', reused from
 * the template keys); a GUI that merges a template into an existing project
 * must re-id through store.ensureId (S56-B's job). opts: { name? }.
 */
export function applyTemplate(template, opts = {}) {
  const v = validateTemplate(template);
  if (!v.ok) return { ok: false, project: null, errors: v.errors, warnings: v.warnings };
  const t = v.template;
  // instantiation warnings merge the validation warnings (seeded sink).
  const { warn, warnings } = makeWarn(v.warnings);
  const o = isObj(opts) ? opts : {};

  let projectName = t.project.name;
  if (o.name !== undefined && o.name !== null) {
    if (typeof o.name === 'string' && o.name.trim()) projectName = o.name.trim();
    else warn(`applyTemplate: opts.name "${String(o.name).slice(0, 40)}" is not a usable name; ignoring.`);
  }

  // ---- placeholder media (empty path = "relink me") ----
  const media = t.mediaBin.entries.map(e => {
    const m = {
      id: e.key,
      path: '',
      name: e.name,
      kind: e.kind,
      duration: e.duration,
      width: e.width === undefined ? null : e.width,
      height: e.height === undefined ? null : e.height,
      fps: e.fps === undefined ? null : e.fps,
      hasVideo: typeof e.hasVideo === 'boolean' ? e.hasVideo : e.kind !== 'audio',
      hasAudio: typeof e.hasAudio === 'boolean' ? e.hasAudio : e.kind !== 'image',
      thumbUrl: null
    };
    if ('tags' in e) m.tags = e.tags;
    if ('rating' in e) m.rating = e.rating;
    if ('keywords' in e) m.keywords = e.keywords;
    return m;
  });

  // ---- tracks + clips ----
  const entryByKey = new Map(t.mediaBin.entries.map(e => [e.key, e]));
  const tracks = t.project.tracks.map(track => {
    // newProject key order: { id, kind, name, role?, height, muted, locked, visible, clips }
    const out = { id: track.key, kind: track.kind, name: track.name };
    if (track.role !== undefined) out.role = track.role;
    out.height = track.height;
    out.muted = track.muted;
    out.locked = track.locked;
    out.visible = track.visible;
    out.clips = track.clips.map(clip => {
      const entry = entryByKey.get(clip.mediaRef);
      const remaining = entry ? (entry.duration - clip.inPoint) / clip.speed : clip.duration;
      let dur = clip.duration;
      if (dur > remaining) {
        warn(`Clip ${clip.ref}: duration ${dur}s clamped to ${remaining}s (placeholder media source).`);
        dur = remaining;
      }
      const c = {
        id: clip.ref,
        mediaId: clip.mediaRef,
        start: clip.start,
        inPoint: clip.inPoint,
        duration: dur,
        speed: clip.speed,
        volume: clip.volume,
        opacity: clip.opacity,
        muted: clip.muted,
        fit: clip.fit,
        transform: { ...clip.transform },
        fadeIn: Math.min(clip.fadeIn, dur),
        fadeOut: Math.min(clip.fadeOut, dur),
        chroma: {
          on: clip.chroma.on,
          color: clip.chroma.color,
          similarity: clip.chroma.similarity,
          blend: clip.chroma.blend,
          bg: { type: clip.chroma.bg.type, color: clip.chroma.bg.color, mediaId: clip.chroma.bg.mediaRef }
        },
        title: { ...clip.title },
        transition: clip.transition
          ? { type: clip.transition.type, duration: Math.min(clip.transition.duration, dur) }
          : null
      };
      if (clip.keyframes !== undefined) c.keyframes = deepCopySafe(clip.keyframes, `clip ${clip.ref}`, warn);
      return c;
    });
    return out;
  });

  // ---- markers (fresh deterministic ids) ----
  const markers = t.project.markers.map((m, i) => ({ id: `mk${i + 1}`, time: m.time, label: m.label }));

  // ---- brand (mediaRef -> mediaId) ----
  const brand = {
    on: t.project.brand.on,
    mediaId: t.project.brand.mediaRef,
    corner: t.project.brand.corner,
    margin: t.project.brand.margin,
    scale: t.project.brand.scale,
    opacity: t.project.brand.opacity
  };

  // ---- the fresh project: newProject key order (store.js contract) ----
  const project = {
    name: projectName,
    width: t.project.width,
    height: t.project.height,
    fps: t.project.fps,
    preset: t.project.preset,
    tracks,
    media,
    subtitles: [],
    markers,
    comments: [],
    multicamGroups: [],
    brand,
    mix: { ...t.project.mix },
    audioChains: {},
    coverPlans: {},
    beats: null,
    subtitleStyle: { ...t.project.subtitleStyle }
  };
  return { ok: true, project, errors: [], warnings };
}

// ---------- persistence shape (serialize / parse; S56-B wires userData) ----------

/**
 * serializeTemplate(template) -> { ok, json|null, errors }
 * Validates first (a refused template never serializes), then stringifies the
 * NORMALIZED template: the json is canonical (fixed key order, deterministic
 * ids), so byte-identical templates produce byte-identical files.
 */
export function serializeTemplate(template) {
  const v = validateTemplate(template);
  if (!v.ok) return { ok: false, json: null, errors: v.errors };
  try {
    return { ok: true, json: JSON.stringify(v.template), errors: [] };
  } catch (e) {
    return { ok: false, json: null, errors: [`template could not be serialized: ${e.message}`] };
  }
}

/**
 * parseTemplate(text) -> { ok, template|null, errors, warnings }
 * JSON.parse (BOM tolerated) + validateTemplate. Bad JSON is a refusal.
 */
export function parseTemplate(text) {
  if (typeof text !== 'string') {
    return { ok: false, template: null, errors: [`template text is not a string (got ${text === null ? 'null' : typeof text})`], warnings: [] };
  }
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let raw;
  try {
    raw = JSON.parse(s);
  } catch (e) {
    return { ok: false, template: null, errors: [`invalid template JSON: ${e.message}`], warnings: [] };
  }
  return validateTemplate(raw);
}

// ---------- library file shape ----------

/**
 * createLibrary(templates) -> { ok, library|null, errors }
 * STRICT write: every entry must validate, or the whole library is refused
 * (errors name the offending index). Persistent unique ids across saves are
 * S56-B's job; duplicates by name are allowed (the GUI may namespace them).
 */
export function createLibrary(templates) {
  if (!Array.isArray(templates)) {
    return { ok: false, library: null, errors: ['templates must be an array'] };
  }
  const validated = [];
  const errors = [];
  for (let i = 0; i < templates.length; i++) {
    const v = validateTemplate(templates[i]);
    if (!v.ok) errors.push(`templates[${i}]: ${v.errors.join(' ')}`);
    else validated.push(v.template);
  }
  if (errors.length) return { ok: false, library: null, errors };
  return {
    ok: true,
    library: { format: TEMPLATE_LIBRARY_FORMAT, version: TEMPLATE_LIBRARY_VERSION, templates: validated },
    errors: []
  };
}

/**
 * serializeLibrary(library) -> { ok, json|null, errors }
 * STRICT: shape + every template must validate.
 */
export function serializeLibrary(library) {
  if (!isObj(library)) return { ok: false, json: null, errors: ['library is not an object'] };
  if (library.format !== TEMPLATE_LIBRARY_FORMAT) {
    return { ok: false, json: null, errors: [`unknown library format "${String(library.format).slice(0, 40)}" (expected "${TEMPLATE_LIBRARY_FORMAT}")`] };
  }
  if (!Number.isInteger(library.version) || library.version !== TEMPLATE_LIBRARY_VERSION) {
    return { ok: false, json: null, errors: [`library version "${String(library.version).slice(0, 20)}" is not supported (expected ${TEMPLATE_LIBRARY_VERSION})`] };
  }
  if (!Array.isArray(library.templates)) {
    return { ok: false, json: null, errors: ['library templates must be an array'] };
  }
  const templates = [];
  const errors = [];
  for (let i = 0; i < library.templates.length; i++) {
    const v = validateTemplate(library.templates[i]);
    if (!v.ok) errors.push(`templates[${i}]: ${v.errors.join(' ')}`);
    else templates.push(v.template);
  }
  if (errors.length) return { ok: false, json: null, errors };
  try {
    return {
      ok: true,
      json: JSON.stringify({ format: TEMPLATE_LIBRARY_FORMAT, version: TEMPLATE_LIBRARY_VERSION, templates }),
      errors: []
    };
  } catch (e) {
    return { ok: false, json: null, errors: [`library could not be serialized: ${e.message}`] };
  }
}

/**
 * parseLibrary(text) -> { ok, library|null, warnings }
 * LENIENT read: bad JSON / bad shape is a refusal (ok:false), but a corrupt
 * ENTRY inside an otherwise valid library is skipped with one warning - one
 * bad file never eats the rest of the library (the documented write-strict /
 * read-lenient split).
 */
export function parseLibrary(text) {
  if (typeof text !== 'string') {
    return { ok: false, library: null, errors: [`library text is not a string (got ${text === null ? 'null' : typeof text})`], warnings: [] };
  }
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let raw;
  try {
    raw = JSON.parse(s);
  } catch (e) {
    return { ok: false, library: null, errors: [`invalid library JSON: ${e.message}`], warnings: [] };
  }
  if (!isObj(raw)) {
    return { ok: false, library: null, errors: [`library is not an object (got ${Array.isArray(raw) ? 'array' : typeof raw})`], warnings: [] };
  }
  if (raw.format !== TEMPLATE_LIBRARY_FORMAT) {
    return { ok: false, library: null, errors: [`unknown library format "${String(raw.format).slice(0, 40)}" (expected "${TEMPLATE_LIBRARY_FORMAT}")`], warnings: [] };
  }
  if (!Number.isInteger(raw.version) || raw.version !== TEMPLATE_LIBRARY_VERSION) {
    return { ok: false, library: null, errors: [`library version "${String(raw.version).slice(0, 20)}" is not supported (expected ${TEMPLATE_LIBRARY_VERSION})`], warnings: [] };
  }
  if (!Array.isArray(raw.templates)) {
    return { ok: false, library: null, errors: ['library templates must be an array'], warnings: [] };
  }
  const { warn, warnings } = makeWarn();
  const templates = [];
  for (let i = 0; i < raw.templates.length; i++) {
    const v = validateTemplate(raw.templates[i]);
    if (!v.ok) {
      warn(`library entry ${i} ("${v.errors[0].slice(0, 80)}") was skipped.`);
      continue;
    }
    templates.push(v.template);
  }
  return { ok: true, library: { format: TEMPLATE_LIBRARY_FORMAT, version: TEMPLATE_LIBRARY_VERSION, templates }, errors: [], warnings };
}

/**
 * listLibrary(library) -> { ok, items, warnings }
 * The GUI list projection: [{ id, name, description, version }] per entry.
 * Junk-tolerant: a non-object entry is skipped with a warning; missing
 * fields fall back to defaults (the entry still lists).
 */
export function listLibrary(library) {
  const { warn, warnings } = makeWarn();
  if (!isObj(library) || !Array.isArray(library.templates)) {
    return { ok: false, items: [], warnings: ['library is not a library object (templates must be an array)'] };
  }
  const items = [];
  for (let i = 0; i < library.templates.length; i++) {
    const t = library.templates[i];
    if (!isObj(t)) { warn(`library entry ${i} is not an object; skipped.`); continue; }
    const name = typeof t.name === 'string' && t.name.trim() ? t.name.trim() : 'Untitled Template';
    items.push({
      id: typeof t.id === 'string' && t.id.trim() ? t.id.trim() : slugifyTemplateId(name),
      name,
      description: typeof t.description === 'string' ? t.description : '',
      version: Number.isInteger(t.version) ? t.version : TEMPLATE_VERSION
    });
  }
  return { ok: true, items, warnings };
}