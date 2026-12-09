// renderer/js/textpresets.js - Sprint 82A (task-135): Text Presets engine.
// Pure ESM, no DOM, no FFmpeg, no I/O. The ONLY imports are the five
// committed phase-10 text engines (ALL READ-ONLY - this module composes with
// them, never modifies them) plus util.js (TITLE_ANIM_IDS - the stable
// DOM-free surface, texttemplates.js precedent):
//   * kinetictext.js   (S77-A) - animation registry + normalizeKineticSpec;
//   * texttemplates.js (S78-A) - title patch knobs + normalizeTextTemplate /
//                                normalizeTitleState + the reference frame;
//   * subtitlestyle.js (S79-A) - subtitle style model + normalizeSubtitleStyle;
//   * textlayout.js    (S80-A) - layout model + normalizeTextLayout;
//   * texteffects.js   (S81-A) - effects model + normalizeTextEffects.
// A TEXT PRESET is a named combination of the five text surfaces - the unit a
// creator applies in one click where before they had to touch five panels:
//   { id, name, description?, animation?, title?, subtitleStyle?, layout?,
//     effects? }
//     animation     - a kinetic animation spec (a bare kinetictext id string
//                     or { animation|id, entrance, duration, exit, stagger,
//                     typeDuration }); canonicalised through
//                     normalizeKineticSpec.
//     title         - a clip.title patch, ANY subset of the S78-A knobs
//                     { x?, y?, size?, color?, animation?, bg?, bgColor?,
//                     bgOpacity?, uppercase?, font? } (templates never carry
//                     `text` or `on` - the same contract as texttemplates.js).
//                     Canonicalised through normalizeTextTemplate.
//     subtitleStyle - a subtitle style patch: any subset of the S79-A model
//                     keys EXCEPT the `on` gate (a preset restyles captions,
//                     it does not switch them off). Canonicalised through
//                     normalizeSubtitleStyle, then projected back onto the
//                     carried keys so absent keys still keep the base
//                     (patch semantics).
//     layout        - a text layout model (any subset of the S80-A keys);
//                     canonicalised through normalizeTextLayout (the FULL
//                     model rides out - a layout is one unit, not a patch).
//     effects       - a text effects spec (any subset of the S81-A slots
//                     shadow/gradient/stroke/background, bare or wrapped in
//                     { effects: {...} }). The entry stores the VALIDATED
//                     AUTHORING bare form; presetToPatches composes the FULL
//                     canonical model through normalizeTextEffects (the
//                     engine's normalizer reads every object slot as on, so
//                     the full model is deliberately not stored on the entry
//                     - a stored model would flip its off slots back on on
//                     the next pass and break the library round-trip).
//
// POSITION CONTRACT: title x/y/size are authored in the 1920x1080 reference
// frame (TEXT_PRESET_FRAME === texttemplates.js TEXT_TEMPLATE_FRAME).
// presetToPatches/applyTextPresetsToGroup accept opts.frame {width,height}
// and scale x/y/size exactly the way templateToTitlePatch does
// (x*sx, y*sy, size*min(sx,sy), integer-rounded), so one preset serves every
// project format.
//
// CROSS-SURFACE COMPOSITION RULES (the only places surfaces talk to each
// other - everything else is per-surface normalisation):
//   1. LEGACY ANIMATION MIRROR: when a preset carries an animation surface
//      whose kinetic id is one of the four legacy TITLE_ANIM_IDS
//      (none/fade/pop/slideup) AND its title patch does NOT carry its own
//      `animation` knob, the composed title patch gets animation = the
//      kinetic id. The legacy title render path only consumes the four
//      legacy ids, so the mirror keeps a preset visibly animated before the
//      S77-B kinetic wiring lands; kinetic-only ids (scalebounce,
//      typewriter, ...) never touch the legacy knob - they ride the
//      animation surface. An explicit title.animation knob always wins.
//   2. FORCED ON (batch only): applying a preset to title clips forces
//      title.on = true - the applyTextTemplatesToGroup / applyLooksToGroup
//      precedent ("applying a template means the title is on").
//
// NULL SURFACES: a surface that is `undefined` is ABSENT (the key is simply
// not on the canonical entry); an explicit `null` is the author's
// "leave this surface untouched" marker - also absent, no warning. Junk
// (any other wrong-typed value) drops the surface with a warning; per-knob
// junk inside a surface follows the engine's own vocabulary (title knobs
// DROP - the base value survives; subtitleStyle/layout/effects/animation
// values are REPAIRED by the engine normalizer with a warning).
//
// LIBRARY ENVELOPE: { format: 'novacut-text-preset-library', version: 1,
//   presets: [entry, ...] } - the looks.js S73 / texttemplates.js S78 shape,
// ALL-OR-NOTHING: one bad entry or duplicate id refuses the WHOLE library.
// Built-in registry: TEXT_PRESETS (the eight engine presets below). Library
// presets are user data: at lookup time the BUILT-IN registry wins over a
// same-id library entry (the library stays portable across engine versions).
//
// THE BUILT-IN CATALOG (house palette: pink #ff5c93/#ff8fc7, butter #ffe9a8,
// plum #4a3b52):
//   socialCaption   - all five surfaces: pop title in a pink bar + matching
//                     pink caption + bottom-centre layout + soft shadow.
//   cinematicTitle  - slow zoom-in centred title, letterspaced, soft shadow.
//   lowerThirdBold  - uppercase butter-on-plum name bar, slideup.
//   quoteElegant    - quiet fade quote card, italic caption, wrapped lines.
//   neonPop         - scalebounce card + gradient fill (kinetic-only id:
//                     no legacy mirror).
//   typewriterIntro - typewriter entrance with a hold exit + hairline stroke.
//   captionKaraoke  - caption-only preset: bold karaoke-ready styling, no
//                     title/animation/effects surfaces.
//   cleanMinimal    - plain fade title + quiet caption, no boxes.
//
// BATCH APPLICATION (S82 workflow): applyTextPresetsToGroup(presetId,
// targets, opts) shapes a group of clips/cues into ONE undo step's worth of
// data - { presetId, name, patches, titleStates, cues, counts, warnings } -
// the GUI applies it in a single pushHistory (the S74 group-grading
// precedent: the engine shapes the per-target patches, the GUI performs the
// writes). titleStates are full canonical clip.title states (patch merged
// over the clip's own state, on forced true, text NEVER touched); cues are
// { index, start, end, text, stylePatch } descriptors carrying the preset's
// subtitleStyle patch (null when the preset has no subtitle surface).
// layout/effects/animation ride in `patches` for the GUI's render wiring
// (layoutToDrawtext / clip.title.effects / S77-B kinetic wiring).
//
// PURITY: no fs, no Date.now(), no Math.random(), no uid(); frozen inputs
// are never mutated; results are deep-frozen; the same input always yields
// a deep-equal result (texttemplates.js/lutmanager.js precedent). The
// canonical object is BUILT key by key, so a __proto__ key can never leak.
//
// ERROR POLICY (texttemplates.js precedent): normalizeTextPreset/
// presetToPatches/resolveTextPreset NEVER throw on junk data (they report via
// the opts.warn callback or degrade: unknown preset -> null patches); the
// PERSISTENCE surface serializeTextPresetLibrary/
// deserializeTextPresetLibrary THROW on junk (ALL-OR-NOTHING), and
// applyTextPresetsToGroup throws when the preset is unknown, the targets are
// malformed, or the target group is empty (a group operation either applies
// to the whole group or refuses - nothing half-applies). Individual junk
// CLIPS/CUES never throw - they degrade with a prefixed warning.

import { TITLE_ANIM_IDS } from './util.js';
import {
  TEXT_TEMPLATE_FRAME, normalizeTextTemplate, normalizeTitleState
} from './texttemplates.js';
import { normalizeKineticSpec } from './kinetictext.js';
import { SUBTITLE_STYLE_DEFAULTS, normalizeSubtitleStyle } from './subtitlestyle.js';
import { normalizeTextLayout } from './textlayout.js';
import { normalizeTextEffects, TEXT_EFFECT_IDS } from './texteffects.js';

export const TEXT_PRESET_LIBRARY_FORMAT = 'novacut-text-preset-library';
export const TEXT_PRESET_LIBRARY_VERSION = 1;

// Hard caps (untrusted input) - mirrors texttemplates.js TEXT_TEMPLATE_LIMITS
// plus the optional description line.
export const TEXT_PRESET_LIMITS = Object.freeze({
  id: 80,
  name: 120,
  description: 240
});

// The five composed surfaces, canonical order.
export const TEXT_PRESET_SURFACES = Object.freeze(['animation', 'title', 'subtitleStyle', 'layout', 'effects']);

// The reference frame preset positions are authored against (the
// texttemplates.js reference frame - one source of truth, never re-derived).
export const TEXT_PRESET_FRAME = TEXT_TEMPLATE_FRAME;

// The title patch knobs (S78-A vocabulary) and the subtitle style patch keys
// (the S79-A model minus the `on` gate - derived from the engine's own
// defaults object, never re-listed by hand).
const TITLE_PATCH_KEYS = Object.freeze(['x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor', 'bgOpacity', 'uppercase', 'font']);
const SUBTITLE_STYLE_PATCH_KEYS = Object.freeze(
  Object.keys(SUBTITLE_STYLE_DEFAULTS).filter((k) => k !== 'on')
);

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasControlChars = (v) => /[\u0000-\u001f\u007f]/.test(v);
// Short, safe rendering of an arbitrary value for messages (texttemplates.js style).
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

// Optional frame scaling: { width, height } -> scale factors, or null when
// the frame is absent/invalid (positions stay in the reference frame). The
// templateToTitlePatch convention verbatim.
function frameScale(opts) {
  const f = isObj(opts.frame) ? opts.frame : null;
  if (!f) return null;
  const w = Number(f.width), h = Number(f.height);
  if (!(Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)) return null;
  return { sx: w / TEXT_PRESET_FRAME.width, sy: h / TEXT_PRESET_FRAME.height };
}

// ---------------------------------------------------------------------------
// 1. the built-in registry
// ---------------------------------------------------------------------------

const TEXT_PRESET_DEFS = [
  { id: 'socialCaption', name: 'Social Caption',
    description: 'Punchy pop title in a pink bar with a matching caption strip.',
    animation: { animation: 'pop', entrance: 0.3, duration: 0.7 },
    title: { x: 960, y: 180, size: 52, color: '#ffffff', bg: true, bgColor: '#FF5C93', bgOpacity: 0.9, uppercase: true, font: 'rounded' },
    subtitleStyle: { size: 44, color: '#ffffff', bottom: 80, outline: true, bg: true, bgColor: '#FF5C93', bgOpacity: 0.85, animation: 'pop' },
    layout: { hAlign: 'center', vAlign: 'top', margin: { top: 96, right: 64, bottom: 96, left: 64 } },
    effects: { shadow: { on: true, x: 0, y: 4, color: '#000000', opacity: 0.45 } } },
  { id: 'cinematicTitle', name: 'Cinematic Title',
    description: 'Slow zoom-in centred title with letterspacing and a soft shadow.',
    animation: { animation: 'zoomin', entrance: 0.9, duration: 2.4 },
    title: { x: 960, y: 540, size: 110, color: '#ffffff', bg: false, uppercase: true, font: 'ui' },
    layout: { hAlign: 'center', vAlign: 'middle', safeZone: 'title', lineHeight: 1.1, letterSpacing: 6 },
    effects: { shadow: { on: true, x: 0, y: 6, color: '#000000', opacity: 0.5 } } },
  { id: 'lowerThirdBold', name: 'Bold Lower Third',
    description: 'Uppercase butter-yellow name bar sliding up bottom-left.',
    animation: { animation: 'slideup', entrance: 0.35, duration: 0.8 },
    title: { x: 120, y: 880, size: 52, color: '#FFE9A8', bg: true, bgColor: '#4A3B52', bgOpacity: 0.9, uppercase: true, font: 'rounded' } },
  { id: 'quoteElegant', name: 'Elegant Quote',
    description: 'Quiet fade-in quote card with an italic caption underneath.',
    animation: 'fade',
    title: { x: 960, y: 500, size: 64, color: '#ffffff', bg: true, bgColor: '#4A3B52', bgOpacity: 0.88, font: 'ui' },
    subtitleStyle: { size: 42, italic: true, bottom: 80 },
    layout: { vAlign: 'middle', maxCharsPerLine: 34, lineHeight: 1.4 },
    effects: { shadow: { on: true, x: 3, y: 3, color: '#000000', opacity: 0.4 } } },
  { id: 'neonPop', name: 'Neon Pop Title',
    description: 'Scale-bounce neon card with a gradient fill.',
    animation: { animation: 'scalebounce', entrance: 0.5, duration: 1.2 },
    title: { x: 960, y: 540, size: 88, color: '#ffffff', bg: true, bgColor: '#FF8FC7', bgOpacity: 0.92, uppercase: true, font: 'rounded' },
    layout: { safeZone: 'action' },
    effects: { gradient: { on: true, from: '#FF5C93', to: '#5CC8FF', angle: 0 } } },
  { id: 'typewriterIntro', name: 'Typewriter Intro',
    description: 'Letters type in on a clean centred card, then hold.',
    animation: { animation: 'typewriter', typeDuration: 1.6, exit: 'hold' },
    title: { x: 960, y: 540, size: 72, color: '#ffffff', font: 'ui' },
    effects: { stroke: { on: true, width: 1, color: '#000000', opacity: 0.3 } } },
  { id: 'captionKaraoke', name: 'Karaoke Caption',
    description: 'Bold karaoke-ready caption styling - no title touch.',
    subtitleStyle: { size: 52, bold: true, color: '#ffffff', highlightColor: '#FFE9A8', karaoke: 'auto', bottom: 90 },
    layout: { hAlign: 'center', vAlign: 'bottom', margin: { bottom: 90 } } },
  { id: 'cleanMinimal', name: 'Clean Minimal',
    description: 'Plain fade title, quiet caption, no boxes.',
    animation: 'fade',
    title: { size: 48, color: '#ffffff', bg: false, font: 'ui' },
    subtitleStyle: { size: 40, color: '#ffffff', bg: false } }
];

// Every built-in is canonicalised through normalizeTextPreset AT MODULE LOAD:
// the registry is junk-free by construction and every entry is a fixed point
// of its own normalizer (pinned by tests).
export const TEXT_PRESETS = Object.freeze(
  TEXT_PRESET_DEFS.map((def) => normalizeTextPreset(def))
);
export const TEXT_PRESET_IDS = Object.freeze(TEXT_PRESETS.map((p) => p.id));

// Registry lookup: the frozen entry with that id, or null (a lookup miss is
// null, never a throw - texttemplates.js textTemplateById precedent).
export function textPresetById(id) {
  if (typeof id !== 'string') return null;
  return TEXT_PRESETS.find((p) => p.id === id.trim()) || null;
}

// ---------------------------------------------------------------------------
// 2. preset entry normalization (the library entry shape)
// ---------------------------------------------------------------------------

// normalizeTextPreset(value, warn) -> deep-frozen canonical entry, or null
// (refused) with a warning. Repairs with warnings where safe (missing name ->
// id, truncated id/name/description, dropped junk surfaces); refuses the
// ENTRY when the id is unusable. Unknown keys (including __proto__ /
// constructor) are dropped silently - never spread. Each surface is
// canonicalised through its engine's normalizer:
//   animation     -> normalizeKineticSpec   (total: junk repairs to fade)
//   title         -> normalizeTextTemplate  (per-knob: junk DROPS, the base
//                   value survives - patch semantics)
//   subtitleStyle -> normalizeSubtitleStyle (full model, then projected onto
//                   the carried keys)
//   layout        -> normalizeTextLayout    (full model)
//   effects       -> per-slot validation; object slots canonicalised through
//                   single-slot normalizeTextEffects passes (the authoring
//                   bare form is stored - see the header for why)
export function normalizeTextPreset(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(value)) {
    w(`text preset entry is not an object (got ${show(value)}); refused.`);
    return null;
  }
  let id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!id || hasControlChars(id)) {
    w('text preset entry has no usable id; refused.');
    return null;
  }
  if (id.length > TEXT_PRESET_LIMITS.id) {
    w(`text preset entry id truncated to ${TEXT_PRESET_LIMITS.id} chars.`);
    id = id.slice(0, TEXT_PRESET_LIMITS.id);
  }
  let name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name) {
    w(`text preset entry "${id.slice(0, 30)}" has no name; using the id.`);
    name = id;
  }
  if (name.length > TEXT_PRESET_LIMITS.name) {
    w(`text preset entry "${id.slice(0, 30)}" name truncated to ${TEXT_PRESET_LIMITS.name} chars.`);
    name = name.slice(0, TEXT_PRESET_LIMITS.name);
  }
  // Built key by key in the canonical surface order - a __proto__ key in the
  // input can never leak.
  const out = { id, name };
  if (value.description !== undefined && value.description !== null) {
    if (typeof value.description === 'string') {
      const d = value.description.trim();
      if (d.length > TEXT_PRESET_LIMITS.description) {
        w(`text preset "${id.slice(0, 30)}" description truncated to ${TEXT_PRESET_LIMITS.description} chars.`);
      }
      out.description = d.slice(0, TEXT_PRESET_LIMITS.description);
    } else {
      w(`text preset "${id.slice(0, 30)}" description ${show(value.description)} is not a string; dropped.`);
    }
  }
  // animation: undefined/null -> absent; everything else goes through the
  // S77-A normalizer (total - junk repairs to the fade default + warning).
  if (value.animation !== undefined && value.animation !== null) {
    const kineticWarns = [];
    const spec = normalizeKineticSpec(value.animation, (m) => kineticWarns.push(m));
    for (const m of kineticWarns) w(m);
    out.animation = deepFreeze(spec);
  }
  // title: a clip.title patch, canonicalised through the S78-A entry
  // normalizer (synthetic entry - only its .patch is read; the synthetic
  // category 'titleCard' is throwaway). Junk drops the whole surface.
  if (value.title !== undefined && value.title !== null) {
    if (!isObj(value.title)) {
      w(`text preset "${id.slice(0, 30)}" title is not an object (got ${show(value.title)}); the title surface is dropped.`);
    } else {
      const synth = { id, name, category: 'titleCard', patch: value.title };
      const norm = normalizeTextTemplate(synth, w);
      if (!norm) {
        w(`text preset "${id.slice(0, 30)}" title patch is not usable; the title surface is dropped.`);
      } else {
        const patch = {};
        for (const key of TITLE_PATCH_KEYS) {
          if (norm.patch[key] !== undefined) patch[key] = norm.patch[key];
        }
        out.title = deepFreeze(patch);
      }
    }
  }
  // subtitleStyle: a style patch. The full model is canonicalised through the
  // S79-A normalizer, then projected onto the CARRIED keys so the patch
  // semantics hold (absent keys keep the project's base style).
  if (value.subtitleStyle !== undefined && value.subtitleStyle !== null) {
    if (!isObj(value.subtitleStyle)) {
      w(`text preset "${id.slice(0, 30)}" subtitleStyle is not an object (got ${show(value.subtitleStyle)}); the subtitleStyle surface is dropped.`);
    } else {
      const styleWarns = [];
      const full = normalizeSubtitleStyle(value.subtitleStyle, styleWarns);
      for (const m of styleWarns) w(m);
      const patch = {};
      for (const key of SUBTITLE_STYLE_PATCH_KEYS) {
        if (value.subtitleStyle[key] !== undefined) patch[key] = full[key];
      }
      for (const key of Object.keys(value.subtitleStyle)) {
        if (!SUBTITLE_STYLE_PATCH_KEYS.includes(key)) {
          w(`text preset "${id.slice(0, 30)}" subtitleStyle.${key} is not a subtitle style knob; dropped.`);
        }
      }
      out.subtitleStyle = deepFreeze(patch);
    }
  }
  // layout: the full canonical S80-A model (one unit, not a patch).
  if (value.layout !== undefined && value.layout !== null) {
    if (!isObj(value.layout)) {
      w(`text preset "${id.slice(0, 30)}" layout is not an object (got ${show(value.layout)}); the layout surface is dropped.`);
    } else {
      const layoutWarns = [];
      out.layout = deepFreeze(normalizeTextLayout(value.layout, layoutWarns));
      for (const m of layoutWarns) w(m);
    }
  }
  // effects: the AUTHORING bare form is stored on the entry (only the slots
  // the author carried, each validated). The FULL canonical model is composed
  // at presetToPatches time through normalizeTextEffects - the engine's own
  // normalizer is deliberately NOT idempotent on its full output (any object
  // slot reads as on: an `on:false` inside a slot object is ignored), so
  // storing the full model would flip every off slot back on on the next
  // pass and break the library round-trip. Slot semantics mirror the engine:
  // true stays true; false/null stay false (explicit off); an object is
  // canonicalised through a single-slot normalizeTextEffects pass (its
  // canonical fields are stable fixed points of the next pass).
  if (value.effects !== undefined && value.effects !== null) {
    if (!isObj(value.effects)) {
      w(`text preset "${id.slice(0, 30)}" effects is not an object (got ${show(value.effects)}); the effects surface is dropped.`);
    } else {
      // engine-compatible wrapper: { effects: {...} } wins over the bare keys
      const bare = isObj(value.effects.effects) ? value.effects.effects : value.effects;
      const slots = {};
      for (const effId of TEXT_EFFECT_IDS) {
        const v = bare[effId];
        if (v === undefined) continue;
        if (v === true) { slots[effId] = true; continue; }
        if (v === false || v === null) { slots[effId] = false; continue; }
        if (isObj(v)) {
          if (v.on === false) {
            w(`text preset "${id.slice(0, 30)}" effects.${effId}: on:false inside an object slot is ignored (the S81-A engine reads every object slot as on) - use ${effId}: false to switch the slot off.`);
          }
          const slotWarns = [];
          // TWO passes to a fixed point: the engine's colorField returns the
          // raw uppercase defaults (#FF5C93/#5CC8FF/#FF8FC7) for fields the
          // author did NOT carry, while an explicitly-carried value comes back
          // normalised (lowercase) - a single pass is therefore not stable
          // across a library round-trip. The second pass normalises the
          // defaulted fields; after it every field is a fixed point.
          const first = normalizeTextEffects({ [effId]: v }, slotWarns)[effId];
          slots[effId] = normalizeTextEffects({ [effId]: first }, slotWarns)[effId];
          for (const m of slotWarns) w(m);
        } else {
          w(`text preset "${id.slice(0, 30)}" effects.${effId} ${show(v)} is not a boolean/object - the slot is off.`);
          slots[effId] = false;
        }
      }
      for (const key of Object.keys(bare)) {
        if (!TEXT_EFFECT_IDS.includes(key)) {
          w(`text preset "${id.slice(0, 30)}" effects.${key} is not a known effect slot; dropped.`);
        }
      }
      out.effects = deepFreeze(slots);
    }
  }
  return deepFreeze(out);
}

// Resolve a preset entry: built-in registry FIRST, then opts.presets
// (library entries, texttemplates.js resolveTemplate precedent); junk
// candidates are dropped with a warning; a built-in id always wins over a
// library entry. Returns the frozen entry or null.
export function resolveTextPreset(presetId, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const w = typeof o.warn === 'function' ? o.warn : () => {};
  const id = typeof presetId === 'string' ? presetId.trim() : '';
  if (!id) {
    w(`text preset id ${show(presetId)} is not a non-empty string; no resolution.`);
    return null;
  }
  let entry = textPresetById(id);
  if (!entry && Array.isArray(o.presets)) {
    for (const candidate of o.presets) {
      const norm = normalizeTextPreset(candidate, w);
      if (norm && norm.id === id) { entry = norm; break; }
    }
  }
  if (!entry) {
    w(`text preset "${id.slice(0, 40)}" is not a known preset; no patches produced.`);
  }
  return entry;
}

// ---------------------------------------------------------------------------
// 3. presetToPatches - a preset id -> the composed per-surface patches
// ---------------------------------------------------------------------------

// presetToPatches(presetId, opts) -> a deep-frozen patches object, or null
// when the preset is unknown (a lookup miss - texttemplates.js
// templateToTitlePatch precedent; a warning is reported via opts.warn).
// Canonical key order: { title?, subtitleStyle?, layout?, effects?,
// animation? } - a key is ABSENT when the preset carries no such surface
// (patch semantics: the GUI keeps the base value for absent surfaces).
//   title         - clip.title patch (S78-A knobs only, never text/on),
//                   with the LEGACY ANIMATION MIRROR applied (composition
//                   rule 1 in the header);
//   subtitleStyle - subtitle style patch (carried keys only, canonical
//                   values);
//   layout        - the full canonical layout model;
//   effects       - the full canonical effects model;
//   animation     - the full canonical kinetic spec.
// opts (all optional):
//   presets - extra preset entries to search AFTER the built-in registry
//             (e.g. deserializeTextPresetLibrary output).
//   frame   - { width, height }: scale title x/y/size from the 1920x1080
//             reference frame to this frame (the templateToTitlePatch
//             convention).
//   warn    - warning callback (one per repair/miss).
export function presetToPatches(presetId, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const outerWarn = typeof o.warn === 'function' ? o.warn : () => {};
  const entry = resolveTextPreset(presetId, { presets: o.presets, warn: outerWarn });
  if (!entry) return null;
  const patches = {};
  // title first (canonical output order), with the legacy animation mirror.
  if (entry.title !== undefined) {
    const src = {};
    for (const key of TITLE_PATCH_KEYS) {
      if (entry.title[key] !== undefined) src[key] = entry.title[key];
    }
    if (entry.animation !== undefined && src.animation === undefined
        && TITLE_ANIM_IDS.includes(entry.animation.id)) {
      src.animation = entry.animation.id; // mirror rule 1
    }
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
    patches.title = deepFreeze(patch);
  }
  if (entry.subtitleStyle !== undefined) patches.subtitleStyle = entry.subtitleStyle;
  if (entry.layout !== undefined) patches.layout = entry.layout;
  if (entry.effects !== undefined) {
    // the entry carries the validated authoring bare form; the patch carries
    // the FULL canonical model (clip.title.effects is one additive slot -
    // the S81-B wiring consumes the whole object).
    const effectWarns = [];
    patches.effects = deepFreeze(normalizeTextEffects(entry.effects, effectWarns));
    for (const m of effectWarns) outerWarn(m);
  }
  if (entry.animation !== undefined) patches.animation = entry.animation;
  return deepFreeze(patches);
}

// ---------------------------------------------------------------------------
// 4. library shape: serialize/deserialize named presets (S78 envelope shape)
// ---------------------------------------------------------------------------

// serializeTextPresetLibrary(library) -> JSON text of the
// { format, version, presets: [...] } envelope. `library` is an array of
// preset entries (or { presets: [...] } / { entries: [...] }).
// ALL-OR-NOTHING (looks.js/lutmanager.js/texttemplates.js precedent): one
// unusable entry or one duplicate id THROWS - nothing is serialised. Entries
// are canonicalised first (repairs happen silently; refusals throw).
export function serializeTextPresetLibrary(library) {
  const entries = Array.isArray(library)
    ? library
    : isObj(library) && Array.isArray(library.presets) ? library.presets
    : isObj(library) && Array.isArray(library.entries) ? library.entries
    : null;
  if (!entries) {
    throw new Error('textpresets: serializeTextPresetLibrary expects an array of preset entries (or { presets: [...] } / { entries: [...] })');
  }
  const presets = [];
  const seen = new Set();
  for (let i = 0; i < entries.length; i++) {
    const canonical = normalizeTextPreset(entries[i]);
    if (!canonical) {
      throw new Error(`textpresets: library entry ${i} is not a valid preset - the whole library is refused (all-or-nothing, looks.js precedent)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`textpresets: duplicate preset id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    presets.push(canonical);
  }
  return JSON.stringify({ format: TEXT_PRESET_LIBRARY_FORMAT, version: TEXT_PRESET_LIBRARY_VERSION, presets });
}

// deserializeTextPresetLibrary(json) -> deep-frozen array of canonical
// preset entries. BOM tolerated. Throws on junk / invalid JSON / wrong
// format / unknown version / one bad entry / duplicate id - ALL-OR-NOTHING
// (never half-loaded).
export function deserializeTextPresetLibrary(json) {
  let doc;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('textpresets: library is not valid JSON');
  }
  if (!isObj(doc)) throw new Error('textpresets: expected a library object');
  if (doc.format !== TEXT_PRESET_LIBRARY_FORMAT) {
    throw new Error(`textpresets: library format must be "${TEXT_PRESET_LIBRARY_FORMAT}" (got ${show(doc.format)})`);
  }
  if (doc.version !== TEXT_PRESET_LIBRARY_VERSION) {
    throw new Error(`textpresets: unsupported library version ${show(doc.version)} (engine writes ${TEXT_PRESET_LIBRARY_VERSION})`);
  }
  if (!Array.isArray(doc.presets)) throw new Error('textpresets: library presets must be an array');
  const out = [];
  const seen = new Set();
  for (let i = 0; i < doc.presets.length; i++) {
    const canonical = normalizeTextPreset(doc.presets[i]);
    if (!canonical) {
      throw new Error(`textpresets: library entry ${i} is not a valid preset - the whole library is refused (never half-loaded)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`textpresets: duplicate preset id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    out.push(canonical);
  }
  return deepFreeze(out);
}

// ---------------------------------------------------------------------------
// 5. batch group application (for the S82 workflow - ONE undo step's data)
// ---------------------------------------------------------------------------

// applyTextPresetsToGroup(presetId, targets, opts) -> a deep-frozen batch
// result the GUI applies in ONE pushHistory (the S74 group-grading precedent:
// the engine shapes the per-target patches, the GUI performs the writes):
//   { presetId, name, patches, titleStates, cues, counts, warnings }
//   patches     - the presetToPatches composition (group-level);
//   titleStates - one full canonical clip.title state per clips entry:
//                 normalizeTitleState's repair of the clip's own title, the
//                 preset title patch merged OVER it (patch keys override,
//                 absent keys keep the base), on forced true (composition
//                 rule 2), text NEVER touched;
//   cues        - one descriptor per cues entry: { index, start, end, text,
//                 stylePatch } - start/end are junk-repaired (parser parity:
//                 start >= 0, end > start), stylePatch is the preset's
//                 subtitleStyle patch (the SAME frozen patch for every cue;
//                 null when the preset has no subtitle surface);
//   counts      - { clips, cues };
//   warnings    - every repair/miss, deterministically ordered (also
//                 forwarded to opts.warn when it is a function).
// targets: { clips?: [...], cues?: [...] } - clips are clip objects (the
// engine reads clip.title); cues are subtitle cue objects ({ start, end,
// text, words? }). At least one side must be a non-empty-present array.
// THROWS (refuses loudly - a group operation never half-applies):
//   - an unknown presetId (resolveTextPreset would return null),
//   - targets that is not an object,
//   - targets.clips / targets.cues that are not arrays,
//   - a target group with neither clips nor cues.
// Individual junk CLIPS/CUES never throw - they degrade to defaults/empty
// with a warning prefixed "clips[i]: " / "cues[j]: ".
// NOTE: layout/effects/animation ride in `patches` for the GUI's render
// wiring (layoutToDrawtext, clip.title.effects per the S81-B additive note,
// the S77-B kinetic wiring) - the batch result never smuggles them into the
// title states, whose shape is fixed by normalizeTitleState.
export function applyTextPresetsToGroup(presetId, targets, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const outerWarn = typeof o.warn === 'function' ? o.warn : () => {};
  const warnings = [];
  const w = (m) => { warnings.push(m); outerWarn(m); };
  const entry = resolveTextPreset(presetId, { presets: o.presets, warn: w });
  if (!entry) {
    throw new Error(`textpresets: applyTextPresetsToGroup refuses preset "${String(presetId).slice(0, 40)}" - the preset is not known; nothing was applied (all-or-nothing)`);
  }
  if (!isObj(targets)) {
    throw new Error('textpresets: applyTextPresetsToGroup expects a targets object { clips?: [...], cues?: [...] }');
  }
  const clips = targets.clips === undefined ? [] : targets.clips;
  const cues = targets.cues === undefined ? [] : targets.cues;
  if (!Array.isArray(clips)) throw new Error('textpresets: targets.clips must be an array');
  if (!Array.isArray(cues)) throw new Error('textpresets: targets.cues must be an array');
  if (!clips.length && !cues.length) {
    throw new Error('textpresets: applyTextPresetsToGroup needs at least one target (targets.clips or targets.cues) - nothing was applied (all-or-nothing)');
  }
  const patches = presetToPatches(entry.id, { presets: o.presets, frame: o.frame, warn: w });
  const titleStates = clips.map((clip, i) => {
    const cw = (m) => w(`clips[${i}]: ${m}`);
    if (!isObj(clip)) cw('clip is not an object; using a default title state.');
    const base = normalizeTitleState(isObj(clip) ? clip.title : null, cw);
    const merged = { ...base }; // base is the engine's own trusted canonical state
    if (patches.title !== undefined) {
      for (const key of Object.keys(patches.title)) merged[key] = patches.title[key];
    }
    merged.on = true; // composition rule 2 (applyTextTemplatesToGroup precedent)
    return normalizeTitleState(merged, cw);
  });
  const cueOut = cues.map((cue, j) => {
    const qw = (m) => w(`cues[${j}]: ${m}`);
    const c = isObj(cue) ? cue : {};
    if (!isObj(cue)) qw('cue is not an object; using an empty cue descriptor.');
    let start = Number(c.start);
    if (!Number.isFinite(start) || start < 0) {
      if (c.start !== undefined && c.start !== null) {
        qw(`cue.start ${show(c.start)} is not a usable time - using 0`);
      }
      start = 0;
    }
    let end = Number(c.end);
    if (!Number.isFinite(end) || end <= start) {
      if (c.end !== undefined && c.end !== null) {
        qw(`cue.end ${show(c.end)} is not a usable time - using start + 0.5`);
      }
      end = start + 0.5;
    }
    let text = '';
    if (c.text === undefined || c.text === null) {
      text = '';
    } else if (typeof c.text === 'string') {
      text = c.text;
    } else {
      qw(`cue.text ${show(c.text)} is not a string; coerced.`);
      text = String(c.text);
    }
    return deepFreeze({
      index: j,
      start,
      end,
      text,
      stylePatch: patches.subtitleStyle !== undefined ? patches.subtitleStyle : null
    });
  });
  return deepFreeze({
    presetId: entry.id,
    name: entry.name,
    patches,
    titleStates,
    cues: cueOut,
    counts: { clips: clips.length, cues: cues.length },
    warnings
  });
}