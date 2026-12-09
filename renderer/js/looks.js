// renderer/js/looks.js - Grading Looks engine (Sprint 73A, task-121).
// Pure ESM; the only imports are color.js (normalizeClipColor / normalizeLut /
// lutById - the STABLE S10 surface) and lutmanager.js (lutEntryById /
// entryToColorLut - COMPOSE, never duplicate). Safe in the browser renderer
// AND the headless CLI, unit-testable via node --test. The engine never
// touches the file system and never builds filter strings - it produces
// clip.color PATCHES that color.js's normalizeClipColor()/buildColorFilters()
// consume (lutmanager.js's composeClipColor is the sibling precedent).
//
// DATA MODEL
//   A look is a named grading preset (canonical key order):
//     { id, name, category, patch }
//       id       - unique non-empty key (<= LOOK_LIMITS.id chars)
//       name     - display name (<= LOOK_LIMITS.name chars; defaults to id)
//       category - 'cinematic' | 'conversion' | 'creative'
//       patch    - a clip.color patch, ANY subset of the stable basic knobs:
//                    { exposure?, contrast?, saturation?, temperature?, lut? }
//   PATCH SEMANTICS (the whole contract): a patch key PRESENT in the patch
//   OVERRIDES that key in the base color state; a key ABSENT from the patch
//   KEEPS the base value. Applying a look therefore never silently resets
//   knobs the look does not mention. Junk knob/lut keys are DROPPED (with a
//   warning) rather than forced - the base value survives.
//   lut reference forms (all resolve to exactly what color.js's normalizeLut()
//   accepts - 'none' | a LUT_PACK id | { custom: absolutePath }):
//     'none'                     - explicit no-LUT
//     'teal-orange' etc.         - a color.js LUT_PACK id (lutById-checked)
//     'someEntryId'              - a LUT library entry id (resolved through
//                                  lutmanager.lutEntryById + entryToColorLut
//                                  against opts.library at APPLY time)
//     { libraryEntry: 'id' }     - the same, explicitly marked
//     { custom: 'C:\\x.cube' }   - a direct .cube path (validated with
//                                  color.js's normalizeLut)
//   Library envelope: { format: 'novacut-look-library', version: 1,
//                       looks: [entry, ...] } - the lutmanager.js S70 shape.
//   Built-in registry: LOOKS - the nine engine looks below. Library looks are
//   user data: at lookup time the BUILT-IN registry wins over a same-id
//   library entry (the library stays portable across engine versions).
//
// THE BUILT-IN CATALOG (every knob in -1..1; every pack LUT id verified
// against color.js's LUT_PACK - 'teal-orange' / 'vintage-fade' / 'bw-classic'
// / 'warm-golden' / 'cool-movie'):
//   cinematic
//     tealOrange     - blockbuster teal-shadow / warm-highlight curve: the
//                      teal-orange pack LUT plus a mild contrast + saturation
//                      lift.
//     coolMovie      - cool filmic: the cool-movie pack LUT, a slight exposure
//                      dip and a contrast lift.
//     warmGolden     - golden hour: the warm-golden pack LUT, a gentle warm
//                      temperature push and a small exposure lift.
//     coolDusk       - blue-hour dusk, no LUT: cool temperature, exposure dip,
//                      a touch of contrast and a light desaturation.
//   conversion
//     vintageFilm    - faded print: the vintage-fade pack LUT, slight exposure
//                      lift, contrast dip, desaturation and a warm push.
//     bwClassic      - Rec.601 luma B&W through the bw-classic pack LUT with a
//                      contrast lift.
//   creative
//     cleanCommercial- neutral punchy product/ad look: small lifts on all four
//                      knobs, no LUT (skies stay believable).
//     nightVision    - monochrome night approximation from the basic knobs
//                      alone: full desaturation, hard contrast, cool cast,
//                      exposure lift (no green-mono LUT exists in the pack).
//     bleachBypass   - high-contrast desaturated print look: hard contrast,
//                      heavy desaturation, small exposure lift, no LUT.
//
// COMPOSITION (house split - engines compose, they never own each other):
//   - color.js stays the authority on what a clip.color value MEANS: every
//     patch knob/lut emitted here passes color.js's normalizeLut()/
//     normalizeClipColor() downstream unchanged, and the emitted numbers are
//     the same -1..1 slider domain buildColorFilters() already maps onto
//     eq/colortemperature literals (EQ_BRIGHTNESS_GAIN etc.).
//   - lutmanager.js stays the authority on library ENTRIES: a library
//     reference resolves through lutmanager.lutEntryById + entryToColorLut
//     (pack entries -> their id, file kinds -> {custom: path}); color.js's
//     normalizeLut() then re-checks the resolved value, exactly like
//     composeClipColor does.
//
// PURITY: no fs, no Date.now(), no Math.random(), no uid(); frozen inputs are
// never mutated (entries/states are rebuilt, never spread from untrusted
// input - the canonical object is BUILT key by key, so a __proto__ key can
// never leak); results are deep-frozen; the same input always yields a
// deep-equal result (lutmanager.js/chain.js precedent).
//
// ERROR POLICY (lutmanager.js precedent): lookToColorModel/normalizeLook/
// applyLooksToGroup's per-state repair NEVER throw on junk data (they report
// via the opts.warn callback or degrade: unknown look -> null patch); the
// PERSISTENCE surface serializeLookLibrary/deserializeLookLibrary THROW on
// junk (ALL-OR-NOTHING: one bad entry or duplicate id refuses the WHOLE
// library - never half-loaded), and applyLooksToGroup throws when the look
// itself is unknown or the state list is not an array (a group operation
// either applies to the whole group or refuses - nothing half-applies).

import { normalizeClipColor, normalizeLut, lutById } from './color.js';
import { lutEntryById, entryToColorLut } from './lutmanager.js';

export const LOOK_LIBRARY_FORMAT = 'novacut-look-library';
export const LOOK_LIBRARY_VERSION = 1;

// The three look categories (task-121): cinematic = mood/genre grades,
// conversion = technical/format transforms, creative = stylized looks.
export const LOOK_CATEGORIES = Object.freeze(['cinematic', 'conversion', 'creative']);

// Hard caps (untrusted input) - mirrors LUT_LIMITS' id/name caps.
export const LOOK_LIMITS = Object.freeze({
  id: 80,
  name: 120
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const hasControlChars = (v) => /[\u0000-\u001f\u007f]/.test(v);
// 3-decimal rounding; -0 normalises to 0 (color.js r3 / lutmanager.js precedent).
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };
// Short, safe rendering of an arbitrary value for messages (lutmanager.js style).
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

// Mirror of lutmanager.js lutPathProblem() for { custom: path } look patches
// (same rules, same message vocabulary): non-empty absolute local .cube path
// without control characters or single quotes. '' is NOT allowed here (unlike
// pack library entries - a look patch with no usable LUT drops the key).
function lookLutPathProblem(p) {
  if (typeof p !== 'string' || !p.trim()) return 'empty path';
  if (hasControlChars(p)) return 'control characters in path';
  if (p.includes("'")) return 'single quote in path';
  if (p.length > 1024) return 'path longer than 1024 chars';
  if (!/\.cube$/i.test(p.trim())) return 'not a .cube file';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return 'remote path';
  if (/^[a-z]:[\\/]/i.test(p)) return null;                   // Windows drive absolute
  if (/^\\\\[^\\/]+[\\/]/.test(p)) return null;               // UNC \\server\share
  if (p.startsWith('/') && !p.startsWith('//')) return null;  // POSIX absolute
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return 'unsupported path scheme';
  return 'not an absolute local path';
}

// ---------------------------------------------------------------------------
// 1. the built-in registry
// ---------------------------------------------------------------------------

const LOOK_DEFS = [
  // cinematic
  { id: 'tealOrange', name: 'Teal & Orange', category: 'cinematic',
    patch: { contrast: 0.08, saturation: 0.05, lut: 'teal-orange' } },
  { id: 'coolMovie', name: 'Cool Movie', category: 'cinematic',
    patch: { exposure: -0.05, contrast: 0.1, lut: 'cool-movie' } },
  { id: 'warmGolden', name: 'Warm Golden', category: 'cinematic',
    patch: { exposure: 0.05, temperature: 0.15, lut: 'warm-golden' } },
  { id: 'coolDusk', name: 'Cool Dusk', category: 'cinematic',
    patch: { exposure: -0.1, contrast: 0.12, temperature: -0.3, saturation: -0.05 } },
  // conversion
  { id: 'vintageFilm', name: 'Vintage Film', category: 'conversion',
    patch: { exposure: 0.03, contrast: -0.08, saturation: -0.15, temperature: 0.1, lut: 'vintage-fade' } },
  { id: 'bwClassic', name: 'B & W Classic', category: 'conversion',
    patch: { contrast: 0.12, lut: 'bw-classic' } },
  // creative
  { id: 'cleanCommercial', name: 'Clean Commercial', category: 'creative',
    patch: { exposure: 0.05, contrast: 0.1, saturation: 0.08, temperature: 0.05 } },
  { id: 'nightVision', name: 'Night Vision', category: 'creative',
    patch: { exposure: 0.12, contrast: 0.3, saturation: -1, temperature: -0.25 } },
  { id: 'bleachBypass', name: 'Bleach Bypass', category: 'creative',
    patch: { exposure: 0.05, contrast: 0.25, saturation: -0.4 } }
];

// Deep-frozen at module load; entries and their patches are shared read-only
// (lookToColorModel builds a NEW patch object per call - the registry is
// never handed out as a mutable patch).
export const LOOKS = deepFreeze(LOOK_DEFS);
export const LOOK_IDS = Object.freeze(LOOKS.map((l) => l.id));

// Registry lookup: the frozen entry with that id, or null (presets.js
// getPreset() precedent - a lookup miss is null, never a throw).
export function lookById(id) {
  if (typeof id !== 'string') return null;
  return LOOKS.find((l) => l.id === id.trim()) || null;
}

// ---------------------------------------------------------------------------
// 2. look entry normalization (the library entry shape)
// ---------------------------------------------------------------------------

// Sentinel: normalizePatchLut() returns DROP when the lut key is unusable
// (the key is then ABSENT from the canonical patch - base value survives).
const DROP = Symbol('drop');

// Canonicalize one patch.lut reference for storage (NOT resolution - a bare
// string that is not a pack id is kept as a library-entry reference and
// resolved at apply time, when the library is actually available). Returns
// the canonical value or DROP.
function normalizePatchLut(lut, label, w) {
  if (lut === 'none') return 'none';
  if (typeof lut === 'string') {
    const t = lut.trim();
    if (!t || hasControlChars(t)) {
      w(`look "${label}" patch.lut ${show(lut)} is not a usable LUT reference; the LUT key is dropped (the base LUT survives).`);
      return DROP;
    }
    // A pack id (lutById) or a LUT library entry id - both resolve at apply
    // time. Kept verbatim: the library cannot be checked at storage time.
    return t;
  }
  if (isObj(lut)) {
    const entryRef = typeof lut.libraryEntry === 'string' ? lut.libraryEntry.trim() : '';
    if (entryRef && !hasControlChars(entryRef)) return { libraryEntry: entryRef };
    if (typeof lut.custom === 'string') {
      const p = lut.custom.trim();
      const problem = lookLutPathProblem(p);
      if (problem) {
        w(`look "${label}" custom LUT path rejected (${problem}); the LUT key is dropped.`);
        return DROP;
      }
      return { custom: p };
    }
    w(`look "${label}" patch.lut ${show(lut)} is not a LUT id, {libraryEntry} or {custom} reference; the LUT key is dropped.`);
    return DROP;
  }
  w(`look "${label}" patch.lut ${show(lut)} is not a LUT reference; the LUT key is dropped.`);
  return DROP;
}

// Canonicalize a patch object. Unknown keys are dropped silently (the
// canonical object is built key by key - lutmanager.js normalizeLutEntry
// precedent: they can never leak into the entry or the prototype). A knob is
// kept only when it is a finite number (clamped into -1..1, r3-rounded);
// junk knobs are DROPPED with a warning (patch semantics: the base survives).
function normalizePatch(value, label, w) {
  if (!isObj(value)) {
    w(`look "${label}" patch is not an object (got ${show(value)}); using an empty patch.`);
    return {};
  }
  const patch = {};
  for (const key of ['exposure', 'contrast', 'saturation', 'temperature']) {
    if (value[key] === undefined) continue;
    const raw = toNum(value[key]);
    if (!Number.isFinite(raw)) {
      w(`look "${label}" patch.${key} ${show(value[key])} is not a finite number; the knob is dropped (the base value survives).`);
      continue;
    }
    const c = clamp1(raw);
    if (c !== raw) w(`look "${label}" patch.${key} ${raw} clamped to ${c}.`);
    patch[key] = r3(c);
  }
  if (value.lut !== undefined) {
    const lut = normalizePatchLut(value.lut, label, w);
    if (lut !== DROP) patch.lut = lut;
  }
  return patch;
}

// normalizeLook(value, warn) -> deep-frozen canonical entry, or null
// (refused) with a warning. Repairs with warnings where safe (missing name
// -> id, junk category -> 'creative', clamped knobs, dropped junk keys);
// refuses the ENTRY when id is unusable. Unknown keys (including __proto__ /
// constructor) are dropped silently - never spread.
export function normalizeLook(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(value)) {
    w(`look entry is not an object (got ${show(value)}); refused.`);
    return null;
  }
  let id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!id || hasControlChars(id)) {
    w('look entry has no usable id; refused.');
    return null;
  }
  if (id.length > LOOK_LIMITS.id) {
    w(`look entry id truncated to ${LOOK_LIMITS.id} chars.`);
    id = id.slice(0, LOOK_LIMITS.id);
  }
  let name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name) {
    w(`look entry "${id.slice(0, 30)}" has no name; using the id.`);
    name = id;
  }
  if (name.length > LOOK_LIMITS.name) {
    w(`look entry "${id.slice(0, 30)}" name truncated to ${LOOK_LIMITS.name} chars.`);
    name = name.slice(0, LOOK_LIMITS.name);
  }
  let category = typeof value.category === 'string' ? value.category.trim() : '';
  if (!LOOK_CATEGORIES.includes(category)) {
    w(`look entry "${id.slice(0, 30)}" category ${show(value.category)} is not one of ${LOOK_CATEGORIES.join('/')}; using 'creative'.`);
    category = 'creative';
  }
  const patch = normalizePatch(value.patch, id, w);
  return deepFreeze({ id, name, category, patch });
}

// ---------------------------------------------------------------------------
// 3. lookToColorModel - a look id -> a clip.color patch
// ---------------------------------------------------------------------------

// Resolve a stored patch.lut reference into EXACTLY what color.js's
// normalizeLut() accepts ('none' | pack id | {custom}). opts.library is the
// LUT library entry list (lutmanager.js shape). Every miss degrades to 'none'
// with a warning (normalizeLut's unknown-LUT vocabulary).
function resolveLookLut(lutRef, o, w, label) {
  if (lutRef === 'none') return 'none';
  const library = Array.isArray(o.library) ? o.library : null;
  if (typeof lutRef === 'string') {
    if (lutById(lutRef)) return lutRef;                       // a LUT_PACK id
    if (library) {
      const entry = lutEntryById(library, lutRef);
      if (entry) return normalizeLut(entryToColorLut(entry), w);
    }
    w(`look "${label}" LUT "${lutRef.slice(0, 30)}" is not a known pack LUT or LUT library entry; using none.`);
    return 'none';
  }
  if (isObj(lutRef)) {
    if (typeof lutRef.libraryEntry === 'string' && lutRef.libraryEntry.trim()) {
      const ref = lutRef.libraryEntry.trim();
      if (!library) {
        w(`look "${label}" LUT references library entry "${ref.slice(0, 30)}" but no LUT library was provided; using none.`);
        return 'none';
      }
      const entry = lutEntryById(library, ref);
      if (!entry) {
        w(`look "${label}" LUT library entry "${ref.slice(0, 30)}" was not found; using none.`);
        return 'none';
      }
      return normalizeLut(entryToColorLut(entry), w);
    }
    if (typeof lutRef.custom === 'string') {
      return normalizeLut({ custom: lutRef.custom }, w);      // color.js validates the shape
    }
  }
  w(`look "${label}" LUT ${show(lutRef)} is not a pack id, library reference or {custom} path; using none.`);
  return 'none';
}

// lookToColorModel(lookId, opts) -> a deep-frozen clip.color patch
// { exposure?, contrast?, saturation?, temperature?, lut? } (canonical key
// order), or null when the look is unknown (a lookup miss - presets.js
// getPreset precedent; a warning is reported via opts.warn).
// opts (all optional):
//   looks   - extra look entries to search AFTER the built-in registry
//             (e.g. deserializeLookLibrary output); junk entries are dropped
//             with a warning; a built-in id always wins over a library entry.
//   library - LUT library entries (lutmanager.js shape) for resolving
//             library-entry LUT references.
//   warn    - warning callback (one per repair/miss).
// The patch feeds color.js directly: merge it over a base state, run
// normalizeClipColor(), then buildColorFilters() - every emitted value is
// already in the exact shape/color domain normalizeClipColor accepts.
export function lookToColorModel(lookId, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const w = typeof o.warn === 'function' ? o.warn : () => {};
  const id = typeof lookId === 'string' ? lookId.trim() : '';
  if (!id) {
    w(`look id ${show(lookId)} is not a non-empty string; no patch produced.`);
    return null;
  }
  let entry = lookById(id);
  if (!entry && Array.isArray(o.looks)) {
    for (const candidate of o.looks) {
      const norm = normalizeLook(candidate, w);
      if (norm && norm.id === id) { entry = norm; break; }
    }
  }
  if (!entry) {
    w(`look "${id.slice(0, 40)}" is not a known look; no patch produced.`);
    return null;
  }
  const patch = {};
  const src = isObj(entry.patch) ? entry.patch : {};
  for (const key of ['exposure', 'contrast', 'saturation', 'temperature']) {
    if (src[key] !== undefined) patch[key] = src[key];
  }
  if (src.lut !== undefined) patch.lut = resolveLookLut(src.lut, o, w, entry.id);
  return deepFreeze(patch);
}

// ---------------------------------------------------------------------------
// 4. library shape: serialize/deserialize named looks (lutmanager S70 shape)
// ---------------------------------------------------------------------------

// serializeLookLibrary(library) -> JSON text of the
// { format, version, looks: [...] } envelope. `library` is an array of look
// entries (or { entries: [...] } / { looks: [...] }). ALL-OR-NOTHING (chain/
// lutmanager library precedent): one unusable entry or one duplicate id
// THROWS - nothing is serialised. Entries are canonicalised first (repairs
// happen silently; refusals throw).
export function serializeLookLibrary(library) {
  const entries = Array.isArray(library)
    ? library
    : isObj(library) && Array.isArray(library.entries) ? library.entries
    : isObj(library) && Array.isArray(library.looks) ? library.looks
    : null;
  if (!entries) {
    throw new Error('looks: serializeLookLibrary expects an array of look entries (or { entries: [...] } / { looks: [...] })');
  }
  const looks = [];
  const seen = new Set();
  for (let i = 0; i < entries.length; i++) {
    const canonical = normalizeLook(entries[i]);
    if (!canonical) {
      throw new Error(`looks: library entry ${i} is not a valid look - the whole library is refused (all-or-nothing, lutmanager precedent)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`looks: duplicate look id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    looks.push(canonical);
  }
  return JSON.stringify({ format: LOOK_LIBRARY_FORMAT, version: LOOK_LIBRARY_VERSION, looks });
}

// deserializeLookLibrary(json) -> deep-frozen array of canonical look entries.
// BOM tolerated. Throws on junk / invalid JSON / wrong format / unknown
// version / one bad entry / duplicate id - ALL-OR-NOTHING (never half-loaded).
export function deserializeLookLibrary(json) {
  let doc;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('looks: library is not valid JSON');
  }
  if (!isObj(doc)) throw new Error('looks: expected a library object');
  if (doc.format !== LOOK_LIBRARY_FORMAT) {
    throw new Error(`looks: library format must be "${LOOK_LIBRARY_FORMAT}" (got ${show(doc.format)})`);
  }
  if (doc.version !== LOOK_LIBRARY_VERSION) {
    throw new Error(`looks: unsupported library version ${show(doc.version)} (engine writes ${LOOK_LIBRARY_VERSION})`);
  }
  if (!Array.isArray(doc.looks)) throw new Error('looks: library looks must be an array');
  const out = [];
  const seen = new Set();
  for (let i = 0; i < doc.looks.length; i++) {
    const canonical = normalizeLook(doc.looks[i]);
    if (!canonical) {
      throw new Error(`looks: library entry ${i} is not a valid look - the whole library is refused (never half-loaded)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`looks: duplicate look id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    out.push(canonical);
  }
  return deepFreeze(out);
}

// ---------------------------------------------------------------------------
// 5. group application (for S74 group grading)
// ---------------------------------------------------------------------------

const PATCH_KEYS = ['exposure', 'contrast', 'saturation', 'temperature', 'lut'];

// applyLooksToGroup(lookId, colorStates, opts) -> a deep-frozen array of
// patched color states: for EACH state, normalizeClipColor's repair, the
// look patch merged OVER it (patch keys override, absent keys keep the base -
// see the PATCH SEMANTICS header), and on forced true (applying a look means
// grading is on - lutmanager.js composeClipColor precedent). The result
// passes normalizeClipColor() once more so every state is exactly what
// validate.js would accept at project load. opts: the same looks/library/
// warn options as lookToColorModel (per-state warnings are prefixed with
// "colorStates[i]: ").
// THROWS (refuses loudly - a group operation never half-applies):
//   - an unknown lookId (lookToColorModel would return null),
//   - colorStates that is not an array.
// Individual junk STATES are fine - they normalize to the defaults with a
// warning, like every color.js consumer treats them.
export function applyLooksToGroup(lookId, colorStates, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const patch = lookToColorModel(lookId, { looks: o.looks, library: o.library, warn: null });
  if (!patch) {
    throw new Error(`looks: applyLooksToGroup refuses look "${String(lookId).slice(0, 40)}" - the look is not known; nothing was applied (all-or-nothing)`);
  }
  if (!Array.isArray(colorStates)) {
    throw new Error('looks: applyLooksToGroup expects an array of clip.color states');
  }
  const outerWarn = typeof o.warn === 'function' ? o.warn : () => {};
  const out = colorStates.map((state, i) => {
    const w = (m) => outerWarn(`colorStates[${i}]: ${m}`);
    const base = normalizeClipColor(state, w);
    const merged = { ...base };
    for (const key of PATCH_KEYS) {
      if (patch[key] !== undefined) merged[key] = patch[key];
    }
    merged.on = true;
    return deepFreeze(normalizeClipColor(merged, w));
  });
  return deepFreeze(out);
}