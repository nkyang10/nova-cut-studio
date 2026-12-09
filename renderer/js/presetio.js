// renderer/js/presetio.js - Preset Interchange engine (Sprint 97A, task-157;
// research N57: preset/LUT interchange across editors is table-stakes - .cube
// export/import guides, multi-editor LUT sharing). Phase 12 (Extensibility).
//
// WHAT THIS ENGINE OWNS (and only this)
//   The unified PRESET INTERCHANGE model over the nine NovaCut library
//   engines, READ-ONLY - every engine stays the single authority on its own
//   entry shape; this module composes with them, never duplicates them:
//   1. the bundle format: a versioned JSON interchange bundle covering the
//      library engines' entries (serializePresetBundle /
//      deserializePresetBundle / validatePresetBundle),
//   2. per-entry import validation: EVERY entry rides ITS OWN engine's
//      normalizer/validator (the per-engine validation map below), and the
//      import surface produces a REPORT ({ accepted, rejected: [{ entry,
//      reason }] }) - never half-loaded, never silent drops,
//   3. cross-editor .cube export (exportCubeLut / exportCubeForLook) -
//      BYTE-STABLE against lutmanager.js's validateCubeLut (round-trip pinned
//      by tests/presetio.test.mjs),
//   4. the share manifest (bundle metadata: creator label, app, engine
//      coverage list, per-library entry counts - honest, no telemetry),
//   5. the export helper buildBundleFromLibraries (validates each entry on
//      the WAY OUT too - an invalid entry is rejected with a reason, never
//      bundled silently).
//   File I/O is the GUI's job: this engine is text-in/text-out (the house
//   split - main.js/GUI reads and writes files, engines validate shapes).
//
// THE BUNDLE SHAPE (the exact document serializePresetBundle writes)
//   { format: 'novacut-preset-bundle', version: 1,
//     manifest: { creator?, app: 'NovaCut Studio', engines: [...], counts: {...} },
//     libraries: { <engineId>: { entries: [...] } } }
//   - format/version: the library precedent (looks.js/lutmanager.js S70
//     envelopes): deserialize REFUSES a wrong format or an unknown version.
//   - manifest.engines: the engine ids the bundle covers, in ENGINE_ORDER;
//     manifest.counts[engineId]: the entry count per covered library. The
//     manifest is HONEST: counts must match the entries and engines must
//     match the library keys, at BOTH ends (a mismatched manifest is a loud
//     refusal, the S78-B/S82-B honesty precedent). No telemetry, no local
//     paths, no timestamps (determinism - the same input always yields the
//     same bytes).
//   - libraries: only the engines whose array the caller provided get a key
//     (an empty array is a real, serializable state: count 0). Keys are
//     emitted in ENGINE_ORDER and entries inside each library are sorted by
//     their identity key (code-unit order) - the bundle is input-order
//     independent, so two callers with the same content produce IDENTICAL
//     bytes (strong determinism).
//   - ENTRY SHAPES (identity key in brackets):
//       looks:         { id, name, category, patch }            [id]
//       luts:          { id, name, path, kind, intensity? }     [id]
//                      (path is ALWAYS '' inside a bundle - see below)
//       textTemplates: { id, name, category, patch, captionPatch? } [id]
//       textPresets:   { id, name, description?, ...surfaces }   [id]
//       gradeRecipes:  { id, recipe: { version, kind, ... } }   [id]
//                      (the wrapper gives the recipe an identity - the
//                      recipe itself is the colorworkflow.js shape,
//                      canonicalised through parseGradeRecipe)
//       chains:        { name, chain: { format, version, steps } } [name]
//                      (the chain-library precedent: a name -> chain pair)
//       recipes:       the recipe object itself                  [name]
//                      (recipes.js entries are self-naming; they ride
//                      verbatim - validateRecipe is the authority)
//       templates:     { id, name?, description? }              [id]
//       presets:       { id, label? }                            [id]
//     Duplicate identity WITHIN one library is refused (the library
//     precedent); ids may collide ACROSS libraries (separate namespaces).
//
// PER-ENGINE VALIDATION MAP (engine -> validator -> IMPORT vs MIRROR + why)
//   looks         -> looks.js normalizeLook          IMPORT (dep-safe:
//                    color.js + lutmanager.js are pure ESM)
//   luts          -> lutmanager.js normalizeLutEntry IMPORT (dep-safe)
//   textTemplates -> texttemplates.js normalizeTextTemplate IMPORT (dep-safe)
//   textPresets   -> textpresets.js normalizeTextPreset   IMPORT (dep-safe:
//                    the five S77-S81 text engines are pure)
//   gradeRecipes  -> colorworkflow.js parseGradeRecipe    IMPORT (dep-safe)
//   chains        -> chain.js validateChain           IMPORT (dep-safe;
//                    opts.recipes is passed through as the chain registry -
//                    a user-recipe reference validates when the GUI injects
//                    the registry, exactly like the chain engine's own opts)
//   recipes       -> recipes.js validateRecipe        IMPORT (dep-safe)
//   templates     -> templates.js TEMPLATE_CATALOG    MIRROR (templates.js
//                    exports NO entry normalizer - its catalog entries carry
//                    build() FUNCTIONS, which are not data; a bundle entry
//                    is therefore a catalog REFERENCE: the id must resolve
//                    via templateById, optional creator annotations
//                    name/description are capped strings. The mirror is
//                    pinned by source-regex tests.)
//   presets       -> presets.js CAPTION_STYLES        MIRROR (presets.js is
//                    static engine-owned data with no normalizer export; a
//                    bundle entry is a caption-style REFERENCE: the id must
//                    resolve via captionStyle, optional label. PROJECT_PRESETS
//                    are engine format constants, not shareable library data
//                    - documented judgment call. Mirror source-regex-pinned.)
//   Every imported validator is TOTAL by its own contract (junk-tolerant
//   repair with warnings, or null/ok:false on refusal); this engine turns
//   each refusal into a report entry with a reason.
//
// THE NO-LOCAL-PATHS RULE (the S56 placeholder-path lesson)
//   A shareable bundle NEVER carries machine-specific filesystem paths.
//   Every accepted entry is deep-scanned (depth-capped, cycle-tolerant) for
//   string values that look like absolute paths - Windows drive (C:\), UNC
//   (\\server\share), a URL scheme (file://, http://, ...) or a POSIX
//   absolute/network path - and such an entry is REJECTED with a reason, at
//   BOTH ends (export refuses to bundle it; import refuses to load it; the
//   refusal is symmetric so a bundle is always portable). Consequences:
//   - a luts entry with a non-empty path is refused (pack entries - path '' -
//     ride; a custom .cube's BYTES are not bundle material),
//   - a look whose patch.lut is { custom: path } is refused (pack ids and
//     library-entry references are NOT paths - they ride),
//   - recipe/chain content carrying a path-shaped string is refused (the
//     creator re-enters local content on the receiving machine).
//   The serialized bundle text is scan-asserted in the tests: no
//   absolute-path strings anywhere.
//
// .CUBE COMPATIBILITY STANCE (the N57 interchange + the round-trip pin)
//   exportCubeLut(ref, opts) / exportCubeForLook(look, opts) produce .cube
//   TEXT documents. The accepted shape is lutmanager.js validateCubeLut's
//   (probed ffmpeg 6.1.1 parse_cube): TITLE/LOOK_NAME/DOMAIN_* lines before
//   LUT_3D_SIZE are skipped by ffmpeg, LOOK_NAME AFTER the size line aborts
//   parsing, data lines are "r g b" output values for the implicit input grid
//   (blue slowest / green middle / RED fastest), size 2..128. Stance:
//   - PACK looks export BYTE-IDENTICAL to color.js's LUT_PACK cubeText()
//     generator (TITLE + LOOK_NAME + LUT_3D_SIZE 16 + 4096 six-decimal data
//     lines - the single source of truth; COMPOSE, never re-emit). The
//     generator's header order is exactly what validateCubeLut accepts; the
//     round-trip export -> validateCubeLut (ok, size 16, zero errors) and
//     byte-stability (same ref -> identical text) are pinned by tests.
//   - CUSTOM .cube text is PASS-THROUGH bytes: the engine never reads disks
//     (opts.cubeText or opts.readText injects the text); the injected text
//     is validated with validateCubeLut and refused with the parser's errors
//     when it fails - a file that does not parse is never exported. Other
//     editors' conventions inside the file are preserved verbatim (.cube 1.0
//     files commonly carry DOMAIN_MIN/DOMAIN_MAX, which ffmpeg and
//     validateCubeLut both skip - compatibility without rewriting).
//   - 'none' carries no LUT data and is refused; a knobs-only look (no LUT
//     reference) has no .cube representation and is refused with that reason.
//   The bundle never carries .cube BYTES (size + the no-local-paths rule);
//   pack .cube is deterministically regenerable from its id - the GUI's
//   cross-editor export writes the .cube file directly from these helpers.
//
// REPORT vs ALL-OR-NOTHING (the two import surfaces, one core)
//   deserializePresetBundle(json) is the LOUD class (the library precedent):
//   one bad entry / duplicate / manifest dishonesty / local path THROWS -
//   nothing is half-loaded. validatePresetBundle(json) is the JUNK-TOLERANT
//   report class (never throws): { ok, errors, warnings, accepted, rejected }
//   - the S98-B GUI's import-preview surface ("a preview of what will land").
//   buildBundleFromLibraries is the export report surface: per-entry
//   accept/reject+reason; the bundle carries the accepted entries only.
//
// PURITY: pure ESM - no DOM, no node built-ins at top level, no fs (I/O is
//   the GUI's job); no Date.now(), no Math.random(), no uid(); frozen inputs
//   are never mutated (entries are rebuilt/cloned, never spread from
//   untrusted input); results are deep-frozen; the same input always yields
//   a deep-equal result (the looks.js/lutmanager.js precedent).
//
// ERROR POLICY: serializePresetBundle / deserializePresetBundle /
//   buildBundleFromLibraries (non-object input) / exportCube* refuse LOUDLY
//   where documented (the all-or-nothing parse refusals are the loud class);
//   the report surfaces (validatePresetBundle, the build report, exportCube*)
//   never throw on junk - they report with reasons.

import { normalizeLook } from './looks.js';
import { normalizeLutEntry, lutEntryById, validateCubeLut } from './lutmanager.js';
import { normalizeTextTemplate } from './texttemplates.js';
import { normalizeTextPreset } from './textpresets.js';
import { parseGradeRecipe, GRADE_RECIPE_VERSION } from './colorworkflow.js';
import { validateChain } from './chain.js';
import { validateRecipe } from './recipes.js';
import { templateById } from './templates.js';
import { captionStyle } from './presets.js';
import { lutById } from './color.js';

export const BUNDLE_FORMAT = 'novacut-preset-bundle';
export const BUNDLE_VERSION = 1;

// The nine library engines in canonical bundle order (libraries keys and
// manifest.engines are emitted in this order - determinism).
export const ENGINE_ORDER = Object.freeze([
  'looks', 'luts', 'textTemplates', 'textPresets', 'gradeRecipes',
  'chains', 'recipes', 'templates', 'presets'
]);

// The app label the manifest always carries (honesty: the bundle says what
// produced it; no telemetry, no user/machine identity beyond the optional
// creator label).
export const APP_LABEL = 'NovaCut Studio';

// Hard caps (untrusted input). entriesPerLibrary bounds one library's entry
// count; scanDepth caps the local-path deep scan; label/description bound
// the wrapper fields this engine owns (template/preset annotations, creator).
export const PRESETIO_LIMITS = Object.freeze({
  id: 80,
  label: 120,
  description: 240,
  entriesPerLibrary: 500,
  scanDepth: 32
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasControlChars = (v) => /[\u0000-\u001f\u007f]/.test(v);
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

// JSON deep-clone; null on non-serializable input (cycles/BigInt) - the
// caller refuses the entry with a reason (chain.js jsonClone precedent).
function jsonClone(v) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    return null;
  }
}

// The no-local-paths detector (the S56 lesson): a string value that looks
// like a machine-specific filesystem path or a remote URL. Windows drive
// absolute, UNC share, URL scheme (file://, http://, ...), POSIX absolute
// and network-style //host paths. Keys are NOT scanned (only values) - a
// key named "path" is fine, the VALUE is what must not look local.
const PATH_PATTERNS = Object.freeze([
  /^[A-Za-z]:[\\/]/,             // Windows drive absolute (C:\..., C:/...)
  /^\\\\[^\\]+[\\/]/,            // UNC \\server\share
  /^[a-z][a-z0-9+.-]*:\/\//i,    // URL scheme (file://, http://, ...)
  /^\/\//,                       // network-style //host/share
  /^\/[^/]/                      // POSIX absolute /...
]);
const looksLocalPath = (s) => PATH_PATTERNS.some((re) => re.test(s));

// Deep scan for local-path strings. Returns the offending string (first hit
// in key order) or null. Depth-capped (PRESETIO_LIMITS.scanDepth) and
// cycle-tolerant (a seen set).
function scanLocalPaths(value, depth = 0, seen = new Set()) {
  if (typeof value === 'string') return looksLocalPath(value) ? value : null;
  if (value === null || typeof value !== 'object') return null;
  if (depth > PRESETIO_LIMITS.scanDepth) return 'nesting deeper than the scan cap';
  if (seen.has(value)) return null;
  seen.add(value);
  for (const key of Object.keys(value)) {
    const hit = scanLocalPaths(value[key], depth + 1, seen);
    if (hit !== null) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. per-engine entry validators (the validation map - see the header)
// ---------------------------------------------------------------------------
// Each returns { ok: true, entry, warnings } (entry canonical, deep-frozen
// where it is a clone) or { ok: false, reason }. The engine normalizers are
// total by their own contracts; a refusal here is a loud report entry.

function validateLooksEntry(raw) {
  const warnings = [];
  const entry = normalizeLook(raw, (m) => warnings.push(m));
  if (!entry) {
    return { ok: false, reason: 'the looks engine refused the entry (not an object, or no usable id)' };
  }
  return { ok: true, entry, warnings };
}

function validateLutsEntry(raw) {
  const warnings = [];
  const entry = normalizeLutEntry(raw, (m) => warnings.push(m));
  if (!entry) {
    return { ok: false, reason: 'the luts engine refused the entry (no usable id, or a non-pack path failed the .cube path rules)' };
  }
  return { ok: true, entry, warnings };
}

function validateTextTemplatesEntry(raw) {
  const warnings = [];
  const entry = normalizeTextTemplate(raw, (m) => warnings.push(m));
  if (!entry) {
    return { ok: false, reason: 'the texttemplates engine refused the entry (not an object, or no usable id)' };
  }
  return { ok: true, entry, warnings };
}

function validateTextPresetsEntry(raw) {
  const warnings = [];
  const entry = normalizeTextPreset(raw, (m) => warnings.push(m));
  if (!entry) {
    return { ok: false, reason: 'the textpresets engine refused the entry (not an object, or no usable id)' };
  }
  return { ok: true, entry, warnings };
}

// The grade-recipe wrapper: { id, recipe }. The recipe rides
// parseGradeRecipe; the ACCEPTED entry stores the canonical recipe rebuilt
// from the parsed grade ({ version, kind, lookId } | { version, kind,
// patch }) - the stored recipe is exactly the engine's shape, so a bundle
// round-trip is deep-equal.
function validateGradeRecipesEntry(raw) {
  if (!isObj(raw)) {
    return { ok: false, reason: 'a grade-recipe entry must be an object { id, recipe }' };
  }
  if (raw.recipe === undefined) {
    return { ok: false, reason: 'a grade-recipe entry must be an object { id, recipe } - the recipe key is missing' };
  }
  let id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || hasControlChars(id)) {
    return { ok: false, reason: 'a grade-recipe entry needs a usable id (non-empty, no control characters)' };
  }
  if (id.length > PRESETIO_LIMITS.id) id = id.slice(0, PRESETIO_LIMITS.id);
  const parsed = parseGradeRecipe(raw.recipe);
  if (!parsed.ok) {
    return { ok: false, reason: `the grade recipe was refused: ${parsed.warnings.join(' ')}` };
  }
  const recipe = typeof parsed.grade === 'string'
    ? { version: GRADE_RECIPE_VERSION, kind: 'look', lookId: parsed.grade }
    : { version: GRADE_RECIPE_VERSION, kind: 'patch', patch: parsed.grade };
  return { ok: true, entry: deepFreeze({ id, recipe }), warnings: parsed.warnings };
}

// The chain wrapper: { name, chain } (the chain-library precedent: a name ->
// chain pair). validateChain is the authority; opts.recipes (ctx) is the
// registry pass-through (a user-recipe reference validates when injected).
function validateChainsEntry(raw, ctx) {
  if (!isObj(raw)) {
    return { ok: false, reason: 'a chains entry must be an object { name, chain }' };
  }
  const name = raw.name;
  if (typeof name !== 'string' || !name.trim() || name.length > PRESETIO_LIMITS.label || hasControlChars(name)) {
    return { ok: false, reason: 'a chains entry needs a usable name (non-empty, <= 120 chars, no control characters)' };
  }
  const v = validateChain(raw.chain, { recipes: ctx.recipes });
  if (!v.valid) {
    return { ok: false, reason: `the chain was refused: ${v.errors.join('; ')}` };
  }
  const clone = jsonClone(raw.chain);
  if (clone === null) {
    return { ok: false, reason: 'the chain is not JSON-serializable (cycles/BigInt values are refused)' };
  }
  return { ok: true, entry: { name, chain: deepFreeze(clone) }, warnings: v.warnings };
}

// Recipes ride VERBATIM (the recipe object is its own entry; identity =
// recipe.name). validateRecipe is the authority (it warns on unknown
// top-level keys rather than refusing them - the engine's policy, kept).
function validateRecipesEntry(raw) {
  if (!isObj(raw)) {
    return { ok: false, reason: 'a recipes entry must be the recipe object { format, version, name, steps }' };
  }
  const v = validateRecipe(raw);
  if (!v.valid) {
    return { ok: false, reason: `the recipe was refused: ${v.errors.join('; ')}` };
  }
  const clone = jsonClone(raw);
  if (clone === null) {
    return { ok: false, reason: 'the recipe is not JSON-serializable (cycles/BigInt values are refused)' };
  }
  return { ok: true, entry: deepFreeze(clone), warnings: v.warnings };
}

// MIRROR (templates.js): the catalog entries carry build() functions - not
// data - so a bundle entry is a catalog REFERENCE. The id must resolve via
// templateById; name/description are optional capped creator annotations.
function validateTemplatesEntry(raw) {
  if (!isObj(raw)) {
    return { ok: false, reason: 'a templates entry must be an object { id, name?, description? }' };
  }
  let id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || hasControlChars(id)) {
    return { ok: false, reason: 'a templates entry needs a usable id (non-empty, no control characters)' };
  }
  if (id.length > PRESETIO_LIMITS.id) id = id.slice(0, PRESETIO_LIMITS.id);
  if (!templateById(id)) {
    return { ok: false, reason: `template id "${id.slice(0, 40)}" is not in the templates.js catalog (catalog entries are engine-owned; a bundle entry is a reference)` };
  }
  const out = { id };
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > PRESETIO_LIMITS.label || hasControlChars(raw.name)) {
      return { ok: false, reason: `templates entry "${id.slice(0, 40)}" name must be a non-empty string (<= ${PRESETIO_LIMITS.label} chars, no control characters)` };
    }
    out.name = raw.name.trim();
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string' || !raw.description.trim() || raw.description.length > PRESETIO_LIMITS.description || hasControlChars(raw.description)) {
      return { ok: false, reason: `templates entry "${id.slice(0, 40)}" description must be a non-empty string (<= ${PRESETIO_LIMITS.description} chars, no control characters)` };
    }
    out.description = raw.description.trim();
  }
  return { ok: true, entry: deepFreeze(out), warnings: [] };
}

// MIRROR (presets.js): caption styles are static engine-owned data with no
// normalizer export - a bundle entry is a CAPTION_STYLE reference (the id
// must resolve via captionStyle); label is an optional creator annotation.
// PROJECT_PRESETS are engine format constants, deliberately NOT shareable
// library data (documented judgment call).
function validatePresetsEntry(raw) {
  if (!isObj(raw)) {
    return { ok: false, reason: 'a presets entry must be an object { id, label? }' };
  }
  let id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || hasControlChars(id)) {
    return { ok: false, reason: 'a presets entry needs a usable id (non-empty, no control characters)' };
  }
  if (id.length > PRESETIO_LIMITS.id) id = id.slice(0, PRESETIO_LIMITS.id);
  if (!captionStyle(id)) {
    return { ok: false, reason: `caption style id "${id.slice(0, 40)}" is not in presets.js CAPTION_STYLES (a bundle entry is a caption-style reference)` };
  }
  const out = { id };
  if (raw.label !== undefined) {
    if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.length > PRESETIO_LIMITS.label || hasControlChars(raw.label)) {
      return { ok: false, reason: `presets entry "${id.slice(0, 40)}" label must be a non-empty string (<= ${PRESETIO_LIMITS.label} chars, no control characters)` };
    }
    out.label = raw.label.trim();
  }
  return { ok: true, entry: deepFreeze(out), warnings: [] };
}

// The frozen spec table: engineId -> { identity, validate }. identity is the
// library-unique key (duplicate policy + sort order); validate is the entry
// validator (see the per-engine validation map).
const ENGINE_SPECS = Object.freeze({
  looks: Object.freeze({ identity: (e) => e.id, validate: validateLooksEntry }),
  luts: Object.freeze({ identity: (e) => e.id, validate: validateLutsEntry }),
  textTemplates: Object.freeze({ identity: (e) => e.id, validate: validateTextTemplatesEntry }),
  textPresets: Object.freeze({ identity: (e) => e.id, validate: validateTextPresetsEntry }),
  gradeRecipes: Object.freeze({ identity: (e) => e.id, validate: validateGradeRecipesEntry }),
  chains: Object.freeze({ identity: (e) => e.name, validate: validateChainsEntry }),
  recipes: Object.freeze({ identity: (e) => e.name, validate: validateRecipesEntry }),
  templates: Object.freeze({ identity: (e) => e.id, validate: validateTemplatesEntry }),
  presets: Object.freeze({ identity: (e) => e.id, validate: validatePresetsEntry })
});

// ---------------------------------------------------------------------------
// 2. library analysis (the shared core: report mode + throw mode)
// ---------------------------------------------------------------------------

// analyzeLibrary(engineId, rawList, ctx, mode, label) -> { accepted,
// rejected, warnings }. accepted/rejected items: { engineId, index, entry }
// (+ reason on rejected; index -1 = the library itself was junk). mode
// 'throw' refuses LOUDLY on the first problem (all-or-nothing - the library
// precedent); mode 'report' collects every problem (never throws).
// Pipeline per entry: cap -> engine validator -> local-path scan ->
// duplicate identity. Accepted entries are sorted by identity key (the
// canonical, input-order-independent bundle order).
function analyzeLibrary(engineId, rawList, ctx, mode, label) {
  const spec = ENGINE_SPECS[engineId];
  const accepted = [];
  const rejected = [];
  const warnings = [];
  const seen = new Set();
  const refuse = (index, entry, reason) => {
    if (mode === 'throw') {
      throw new Error(`presetio: library "${engineId}" ${index >= 0 ? `entry ${index} ` : ''}is invalid: ${reason} - ${label} (all-or-nothing, never half-loaded)`);
    }
    rejected.push({ engineId, index, entry, reason });
  };
  if (!Array.isArray(rawList)) {
    refuse(-1, rawList, 'the library is not an array');
    return { accepted, rejected, warnings };
  }
  for (let i = 0; i < rawList.length; i++) {
    const raw = rawList[i];
    if (accepted.length >= PRESETIO_LIMITS.entriesPerLibrary) {
      refuse(i, raw, `library "${engineId}" exceeds the ${PRESETIO_LIMITS.entriesPerLibrary}-entry cap`);
      continue;
    }
    const res = spec.validate(raw, ctx);
    if (!res.ok) {
      refuse(i, raw, res.reason);
      continue;
    }
    for (const m of res.warnings) warnings.push(`${engineId}[${i}]: ${m}`);
    const hit = scanLocalPaths(res.entry);
    if (hit !== null) {
      refuse(i, raw, `carries a machine-local path (${show(hit)}) - share bundles never carry filesystem paths (the S56 placeholder-path lesson)`);
      continue;
    }
    const key = spec.identity(res.entry);
    if (typeof key !== 'string' || !key) {
      refuse(i, raw, 'the validated entry has no usable identity key');
      continue;
    }
    if (seen.has(key)) {
      refuse(i, raw, `duplicate identity "${key.slice(0, 40)}" within library "${engineId}" - the library precedent refuses duplicates`);
      continue;
    }
    seen.add(key);
    accepted.push({ engineId, index: i, entry: res.entry, key });
  }
  // Canonical ordering: sorted by identity key (code-unit order - deterministic).
  accepted.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { accepted, rejected, warnings };
}

// Manifest creator-label validation (the honest share manifest: an optional
// label, nothing more - no machine/user identity is collected).
function validateCreator(v) {
  if (typeof v !== 'string') return { ok: false, reason: 'manifest.creator must be a string' };
  const t = v.trim();
  if (!t) return { ok: false, reason: 'manifest.creator must be a non-empty string' };
  if (t.length > PRESETIO_LIMITS.label) return { ok: false, reason: `manifest.creator is longer than ${PRESETIO_LIMITS.label} characters` };
  if (hasControlChars(v)) return { ok: false, reason: 'manifest.creator contains control characters' };
  return { ok: true, value: t };
}

// Manifest honesty check (BOTH ends): known keys only, app label fixed,
// engines == the library keys in ENGINE_ORDER, counts == the real entry
// counts. Returns an errors array (empty = honest).
function checkManifest(manifestRaw, expectedEngines, actualCounts) {
  const errors = [];
  if (!isObj(manifestRaw)) {
    errors.push('manifest must be an object');
    return errors;
  }
  for (const key of Object.keys(manifestRaw)) {
    if (!['creator', 'app', 'engines', 'counts'].includes(key)) {
      errors.push(`unknown manifest key "${key.slice(0, 40)}" (the manifest carries creator?/app/engines/counts only - no telemetry)`);
    }
  }
  if (manifestRaw.creator !== undefined) {
    const c = validateCreator(manifestRaw.creator);
    if (!c.ok) errors.push(c.reason);
  }
  if (manifestRaw.app !== APP_LABEL) {
    errors.push(`manifest.app must be "${APP_LABEL}" (got ${show(manifestRaw.app)})`);
  }
  if (!Array.isArray(manifestRaw.engines) || manifestRaw.engines.length !== expectedEngines.length
      || manifestRaw.engines.some((e, i) => e !== expectedEngines[i])) {
    errors.push(`manifest.engines must be [${expectedEngines.join(', ')}] (got ${show(manifestRaw.engines)})`);
  }
  if (!isObj(manifestRaw.counts)) {
    errors.push('manifest.counts must be an object');
  } else {
    const countKeys = Object.keys(manifestRaw.counts);
    if (countKeys.length !== expectedEngines.length || expectedEngines.some((e) => !countKeys.includes(e))) {
      errors.push('manifest.counts keys must match the covered engines');
    } else {
      for (const e of expectedEngines) {
        const want = actualCounts[e] !== undefined ? actualCounts[e] : 0;
        if (manifestRaw.counts[e] !== want) {
          errors.push(`manifest.counts.${e} is ${show(manifestRaw.counts[e])} but the library carries ${want} entries (the manifest must be honest)`);
        }
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// 3. buildBundleFromLibraries - the export helper (validates on the way out)
// ---------------------------------------------------------------------------

// buildBundleFromLibraries(libraries, opts) -> frozen { ok, bundle, report }.
// `libraries` is the GUI's current library arrays keyed by engine id (only
// the keys provided get a bundle library; a provided non-array is reported
// as a library-level rejection, never thrown). EVERY entry is validated on
// the way out (the per-engine validators + the no-local-paths scan + the
// duplicate/cap policies): an invalid entry is REJECTED WITH A REASON, never
// bundled silently. opts: { manifest?: { creator? }, recipes? } - recipes is
// the chain registry pass-through (validateChain's opts.recipes).
// `bundle` is the canonical frozen bundle object (libraries in ENGINE_ORDER,
// entries sorted by identity); `report` = { accepted, rejected, warnings }.
// ok = no rejections. Throws ONLY on a non-object libraries argument or an
// unknown engine id (programming errors, the constructor precedent).
export function buildBundleFromLibraries(libraries, opts = {}) {
  if (!isObj(libraries)) {
    throw new Error('presetio: buildBundleFromLibraries expects a libraries object { <engineId>: [entries] }');
  }
  for (const key of Object.keys(libraries)) {
    if (!ENGINE_SPECS[key]) {
      throw new Error(`presetio: unknown library engine id "${key.slice(0, 40)}" (known engines: ${ENGINE_ORDER.join(', ')})`);
    }
  }
  const o = isObj(opts) ? opts : {};
  const ctx = { recipes: o.recipes };
  const warnings = [];
  let creator;
  if (isObj(o.manifest) && o.manifest.creator !== undefined) {
    const c = validateCreator(o.manifest.creator);
    if (c.ok) creator = c.value;
    else warnings.push(`creator label dropped: ${c.reason}`);
  } else if (o.manifest !== undefined && !isObj(o.manifest)) {
    warnings.push('opts.manifest is not an object; ignored.');
  }
  const accepted = [];
  const rejected = [];
  const librariesOut = {};
  const counts = {};
  const ordered = ENGINE_ORDER.filter((e) => libraries[e] !== undefined);
  for (const engineId of ordered) {
    const res = analyzeLibrary(engineId, libraries[engineId], ctx, 'report', 'the export refuses the entry');
    accepted.push(...res.accepted);
    rejected.push(...res.rejected);
    warnings.push(...res.warnings);
    librariesOut[engineId] = { entries: res.accepted.map((a) => a.entry) };
    counts[engineId] = res.accepted.length;
  }
  const manifest = {};
  if (creator !== undefined) manifest.creator = creator;
  manifest.app = APP_LABEL;
  manifest.engines = ordered;
  manifest.counts = counts;
  const bundle = deepFreeze({
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    manifest,
    libraries: librariesOut
  });
  return deepFreeze({
    ok: rejected.length === 0,
    bundle,
    report: {
      accepted: accepted.map((a) => ({ engineId: a.engineId, index: a.index, entry: a.entry })),
      rejected,
      warnings
    }
  });
}

// ---------------------------------------------------------------------------
// 4. serialize / deserialize / validate - the bundle surface
// ---------------------------------------------------------------------------

// Shared document core: parse (BOM-tolerant) + structural checks + analyze
// every library. mode 'throw' (serialize/deserialize: the loud all-or-nothing
// class) or 'report' (validatePresetBundle: never throws). Returns
// { errors, ordered, libraries, counts, warnings, manifest, accepted,
// rejected } - errors non-empty means the document itself is broken.
function readBundleDocument(json, opts, mode) {
  const errors = [];
  const warnings = [];
  let doc = null;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    errors.push('bundle is not valid JSON');
    return { errors, warnings };
  }
  if (!isObj(doc)) {
    errors.push('expected a bundle object');
    return { errors, warnings };
  }
  if (doc.format !== BUNDLE_FORMAT) {
    errors.push(`bundle format must be "${BUNDLE_FORMAT}" (got ${show(doc.format)})`);
  }
  if (doc.version !== BUNDLE_VERSION) {
    errors.push(`unsupported bundle version ${show(doc.version)} (engine writes ${BUNDLE_VERSION})`);
  }
  if (errors.length) return { errors, warnings };
  if (!isObj(doc.libraries)) {
    errors.push('bundle libraries must be an object');
    return { errors, warnings };
  }
  const libKeys = Object.keys(doc.libraries);
  for (const key of libKeys) {
    if (!ENGINE_SPECS[key]) {
      errors.push(`unknown library engine id "${key.slice(0, 40)}" (known engines: ${ENGINE_ORDER.join(', ')})`);
    }
  }
  if (errors.length) return { errors, warnings };
  const ordered = ENGINE_ORDER.filter((e) => libKeys.includes(e));
  for (const engineId of ordered) {
    const holder = doc.libraries[engineId];
    if (!isObj(holder) || !Array.isArray(holder.entries)) {
      errors.push(`library "${engineId}" must be { entries: [...] }`);
      return { errors, warnings };
    }
  }
  const ctx = { recipes: isObj(opts) ? opts.recipes : undefined };
  const accepted = [];
  const rejected = [];
  const librariesOut = {};
  const counts = {};
  for (const engineId of ordered) {
    const res = analyzeLibrary(engineId, doc.libraries[engineId].entries, ctx, mode,
      mode === 'throw' ? 'the whole bundle is refused' : 'nothing is loaded');
    accepted.push(...res.accepted);
    rejected.push(...res.rejected);
    warnings.push(...res.warnings);
    librariesOut[engineId] = { entries: res.accepted.map((a) => a.entry) };
    counts[engineId] = res.accepted.length;
  }
  const manifestErrors = checkManifest(doc.manifest, ordered, counts);
  for (const e of manifestErrors) errors.push(`manifest: ${e}`);
  if (errors.length) return { errors, warnings, ordered };
  // The honest manifest (canonical key order, creator trimmed).
  const manifest = {};
  if (doc.manifest.creator !== undefined) manifest.creator = doc.manifest.creator.trim();
  manifest.app = APP_LABEL;
  manifest.engines = ordered;
  manifest.counts = counts;
  return { errors, warnings, ordered, libraries: librariesOut, counts, manifest, accepted, rejected };
}

// serializePresetBundle(bundle, opts) -> JSON text of the bundle document.
// `bundle` is { format?, version?, manifest, libraries } (format/version may
// be absent - they are filled in; when present they must match). ALL-OR-
// NOTHING (the library precedent): one invalid entry / duplicate / local
// path / dishonest manifest THROWS - nothing is serialized. Entries are
// re-analyzed on the way out (build output is already clean; external
// callers are held to the same standard). opts.recipes is the chain registry
// pass-through. Deterministic: libraries in ENGINE_ORDER, entries sorted by
// identity - the same content always yields identical bytes.
export function serializePresetBundle(bundle, opts = {}) {
  if (!isObj(bundle)) {
    throw new Error('presetio: serializePresetBundle expects a bundle object { format?, version?, manifest, libraries }');
  }
  const res = readBundleDocument(bundle, opts, 'throw');
  if (res.errors.length) {
    throw new Error(`presetio: the bundle is refused - ${res.errors.join('; ')} (all-or-nothing, nothing is serialized)`);
  }
  const doc = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    manifest: res.manifest,
    libraries: res.libraries
  };
  return JSON.stringify(doc);
}

// deserializePresetBundle(json, opts) -> deep-frozen
// { format, version, manifest, libraries: { <engineId>: { entries } } }.
// BOM tolerated. THROWS on junk / invalid JSON / wrong format / unknown
// version / a non-array library / one bad entry / a duplicate identity / a
// local path / a dishonest manifest - ALL-OR-NOTHING (never half-loaded).
// Every entry rides its own engine's normalizer (the validation map).
// opts.recipes is the chain registry pass-through.
export function deserializePresetBundle(json, opts = {}) {
  const res = readBundleDocument(json, opts, 'throw');
  if (res.errors.length) {
    throw new Error(`presetio: the bundle is refused - ${res.errors.join('; ')} (all-or-nothing, never half-loaded)`);
  }
  return deepFreeze({
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    manifest: res.manifest,
    libraries: res.libraries
  });
}

// validatePresetBundle(json, opts) -> the IMPORT-REPORT surface (the S98-B
// preview: "what will land"). NEVER throws: structural breakage lands in
// errors[], per-entry problems in rejected[] with reasons. Shape:
// { ok, errors, warnings, accepted: [{ engineId, index, entry }],
//   rejected: [{ engineId, index, entry, reason }], manifest|null }.
// ok = no structural errors AND no rejected entries (the GUI's "preview of
// what will land" counts). The actual LOAD is deserializePresetBundle's
// all-or-nothing job - a report is a preview, never a half-import.
export function validatePresetBundle(json, opts = {}) {
  let res;
  try {
    res = readBundleDocument(json, opts, 'report');
  } catch (e) {
    return deepFreeze({
      ok: false,
      errors: [(e && e.message) || String(e)],
      warnings: [], accepted: [], rejected: [], manifest: null
    });
  }
  return deepFreeze({
    ok: res.errors.length === 0 && res.rejected.length === 0,
    errors: res.errors,
    warnings: res.warnings,
    accepted: (res.accepted || []).map((a) => ({ engineId: a.engineId, index: a.index, entry: a.entry })),
    rejected: res.rejected || [],
    manifest: res.manifest || null
  });
}

// ---------------------------------------------------------------------------
// 5. cross-editor .cube export (byte-stable vs validateCubeLut)
// ---------------------------------------------------------------------------
// The stance is in the header: pack looks export color.js's generator bytes
// verbatim; custom .cube text is validated pass-through bytes; the engine
// never reads disks (opts.cubeText / opts.readText inject the text).

// Internal: resolve a pack reference to its generated .cube text.
// Returns { text, name } or { error }.
function packCubeText(packId) {
  const pack = lutById(packId);
  if (!pack) return { error: `LUT "${packId.slice(0, 40)}" is not a known pack LUT` };
  if (pack.id === 'none') return { error: 'the none pack carries no LUT data - nothing to export' };
  const text = pack.cubeText();
  if (typeof text !== 'string' || !text.trim()) {
    return { error: `the pack "${pack.id}" produced no .cube text` };
  }
  return { text, name: pack.name };
}

// exportCubeLut(ref, opts) -> frozen { ok: true, name, text, size, warnings }
// | { ok: false, errors: [...] }. NEVER throws (the report class). `ref` is:
//   - a pack LUT id string (color.js LUT_PACK; 'none' is refused),
//   - a LUT library entry { id, name?, kind: 'pack' | ..., path?, custom? }
//     (pack kind -> the generated text; custom/file kinds -> the injected
//     text below),
//   - { custom: path } / { path: str } - the TEXT is injected, never read:
//     opts.cubeText (a string) or opts.readText(path) (the GUI's reader);
//     without either the export is refused (the engine never touches disks),
//   - a LOOK object ({ id, patch, ... }) - delegates to exportCubeForLook.
// The produced text is always passed through lutmanager.js validateCubeLut:
// a file that does not parse is refused with the parser's errors (byte-
// stability: the round-trip export -> validateCubeLut is pinned by tests).
// opts: { cubeText?, readText?, library? } (library resolves bare library-
// entry-id strings inside looks).
export function exportCubeLut(ref, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const fail = (errors) => deepFreeze({ ok: false, name: null, text: null, size: undefined, errors });
  if (ref !== null && typeof ref === 'object' && ref.patch !== undefined) {
    return exportCubeForLook(ref, o);
  }
  let resolved = null; // { text, name }
  if (typeof ref === 'string') {
    const id = ref.trim();
    if (!id) return fail(['the LUT reference is not a usable string']);
    resolved = packCubeText(id);
  } else if (isObj(ref)) {
    const kind = typeof ref.kind === 'string' ? ref.kind.trim() : '';
    if (kind === 'pack') {
      const id = typeof ref.id === 'string' ? ref.id.trim() : '';
      resolved = id ? packCubeText(id) : { error: 'a pack LUT entry needs a usable id' };
    } else {
      const p = typeof ref.custom === 'string' ? ref.custom
        : typeof ref.path === 'string' ? ref.path : null;
      if (p === null) return fail(['the LUT reference is not a pack id, a library entry or a {custom|path} reference']);
      const name = typeof ref.name === 'string' && ref.name.trim() ? ref.name.trim()
        : typeof ref.id === 'string' && ref.id.trim() ? ref.id.trim() : 'custom';
      let text = null;
      if (typeof o.cubeText === 'string') text = o.cubeText;
      else if (typeof o.readText === 'function') {
        try {
          text = o.readText(p.trim());
        } catch (e) {
          return fail([`cannot read the .cube text: ${(e && e.message) || String(e)}`]);
        }
      }
      if (typeof text !== 'string') {
        return fail([`no .cube text available for "${p.trim().slice(-40)}" - the engine never reads disks (pass opts.cubeText or opts.readText)`]);
      }
      resolved = { text, name };
    }
  } else {
    return fail(['the LUT reference is not a string or object']);
  }
  if (resolved.error) return fail([resolved.error]);
  const v = validateCubeLut(resolved.text);
  if (!v.ok) return fail(v.errors);
  return deepFreeze({
    ok: true, name: resolved.name, text: resolved.text, size: v.size, warnings: v.warnings
  });
}

// exportCubeForLook(look, opts) -> the same frozen shape. A look is a
// patch, not a grid: the .cube export is the LUT the look REFERENCES.
// Resolves look.patch.lut: a pack id / a bare library-entry id (opts.library)
// / { libraryEntry } (opts.library) / { custom: path } (injected text via
// opts.cubeText / opts.readText). 'none' or an absent LUT: refused - a
// knobs-only look has no .cube representation. The look entry itself rides
// looks.js normalizeLook (the import validator).
export function exportCubeForLook(look, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const fail = (errors) => deepFreeze({ ok: false, name: null, text: null, size: undefined, errors });
  const warnings = [];
  const entry = normalizeLook(look, (m) => warnings.push(m));
  if (!entry) return fail(['the look entry is not a valid look (not an object, or no usable id)']);
  const lut = entry.patch.lut;
  if (lut === undefined || lut === 'none') {
    return fail([`look "${entry.id.slice(0, 40)}" carries no LUT - a knobs-only look has no .cube representation`]);
  }
  const name = entry.name;
  if (typeof lut === 'string') {
    if (lutById(lut)) {
      const r = packCubeText(lut);
      if (r.error) return fail([r.error]);
      return finishCube(r.text, name, warnings);
    }
    const libEntry = lutEntryById(o.library, lut);
    if (!libEntry) {
      return fail([`look "${entry.id.slice(0, 40)}" references LUT "${lut.slice(0, 40)}" which is not a known pack LUT or library entry (pass opts.library)`]);
    }
    return exportCubeLut(libEntry, o);
  }
  if (isObj(lut)) {
    if (typeof lut.libraryEntry === 'string' && lut.libraryEntry.trim()) {
      const libEntry = lutEntryById(o.library, lut.libraryEntry.trim());
      if (!libEntry) {
        return fail([`look "${entry.id.slice(0, 40)}" references library entry "${lut.libraryEntry.slice(0, 40)}" which was not found (pass opts.library)`]);
      }
      return exportCubeLut(libEntry, o);
    }
    if (typeof lut.custom === 'string' && lut.custom.trim()) {
      return exportCubeLut({ custom: lut.custom.trim(), name }, o);
    }
  }
  return fail([`look "${entry.id.slice(0, 40)}" patch.lut ${show(lut)} is not a usable LUT reference`]);
}

// Internal: validate + freeze a produced .cube text (look-repair warnings
// ride ahead of the parser warnings).
function finishCube(text, name, lookWarnings = []) {
  const v = validateCubeLut(text);
  if (!v.ok) return deepFreeze({ ok: false, name: null, text: null, size: undefined, errors: v.errors });
  return deepFreeze({ ok: true, name, text, size: v.size, warnings: [...lookWarnings, ...v.warnings] });
}