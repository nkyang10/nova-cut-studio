// renderer/js/lutmanager.js - LUT Management engine (Sprint 70A, task-117).
// Pure ESM; the only imports are util.js (escapeFilterPath) and color.js
// (normalizeClipColor / normalizeLut / lutById - COMPOSE, never duplicate).
// Safe in the browser renderer AND the headless CLI, unit-testable via
// node --test. The engine NEVER touches the file system (house split:
// main.js probes/imports, engines validate shapes); validateLutFile takes
// injected file text (opts.readText) instead of doing IO.
//
// DATA MODEL
//   Library entry (canonical key order):
//     { id, name, path, kind, intensity? }
//       id        - unique non-empty key (<= LUT_LIMITS.id chars)
//       name      - display name (<= LUT_LIMITS.name chars; defaults to id)
//       path      - absolute local .cube path; '' is legal ONLY for kind
//                   'pack' (pack looks are generated in-engine by color.js)
//       kind      - 'pack' | 'custom' | 'conversion' | 'creative'
//       intensity - optional 0..1 blend strength (OMITTED when 1 = full LUT)
//   Library envelope: { format: 'novacut-lut-library', version: 1,
//                       luts: [entry, ...] }
//   clip.color.lut stays color.js's field ('none' | pack id | {custom: path});
//   entryToColorLut()/composeClipColor() are the bridge (library feeds the
//   clip field - color.js remains the authority on what a lut value means).
//
// EMPIRICAL VERIFICATION (house pattern; bundled FFmpeg 6.1.1-essentials,
// render probes on a flat color source + the color.js teal-orange pack LUT,
// rawvideo rgb24 byte comparisons - tests/.tmp probe scripts, Dec 2026):
//
//   .cube parsing (mirrors vf_lut3d.c parse_cube + the color.js header):
//   - EVERY line before LUT_3D_SIZE is ignored by the outer scan (a stray
//     data-looking line before the size line is a WARNING here, not an error).
//   - Between data lines ffmpeg skips blank / '#' / TITLE / DOMAIN_* lines
//     (probed: title-after + domain-after cubes render clean), but a
//     LOOK_NAME AFTER LUT_3D_SIZE ABORTS parsing (probed: render fails) -
//     ERROR here.
//   - BOM + CRLF are accepted (probed) - stripped/normalized, no warning.
//   - A data line with fewer than 3 values FAILS (probed: two-values cube
//     errors); a line with MORE than 3 tokens renders clean (ffmpeg reads the
//     first 3) - WARNING here (the first 3 are what applies).
//   - Out-of-range values are CLAMPED to 0..1 by ffmpeg, proven bit-exact:
//     a cube with R=1.5 renders IDENTICAL to R=1.0 (mean|diff| 0.0000) and
//     R=-0.2 clamps to 0 - so out-of-range values are WARNINGS ("ffmpeg
//     clamps"), never hard errors; the file still applies deterministically.
//   - Extra data lines beyond size^3 are IGNORED (probed: render clean) -
//     WARNING; truncated files (fewer than size^3 lines) FAIL (probed) -
//     ERROR. This is the "never half-applies" rule: a truncated .cube cannot
//     render at all, so it is refused with a reason before export.
//   - LUT_3D_SIZE 1 FAILS (probed: invalid argument) - size must be an
//     integer in 2..LUT_LIMITS.sizeMax (128 covers every published 3D LUT;
//     the common max is 65; 128^3 grid points ~ 25 MB of LUT data in ffmpeg).
//   - Line ordering is IMPLICIT (blue slowest / green middle / RED fastest,
//     each line the OUTPUT "r g b" - color.js header + parse_cube); a .cube
//     carries no ordering marker, so the validator enforces the grid-point
//     COUNT and per-line shape under that documented ordering.
//
//   Intensity blend shape (THIS IS WHAT SHIPS - probed, not guessed):
//   - SHAPE (winner): split the stream, run lut3d on one branch, then
//       [lutBranch][origBranch]mix=weights='<i> <1-i>'
//     PROVEN bit-exact on the bundled build: i=0 renders IDENTICAL to the
//     un-graded source (mean|diff| 0.0000), i=1 renders IDENTICAL to the
//     plain single-filter lut3d chain (0.0000), and mid values interpolate
//     EXACTLY linearly (flat-source R means: i=0.15/0.3/0.45/0.6/0.85 ->
//     62.00/60.00/58.00/57.00/55.00 between base 63.00 and full 53.00).
//     mix normalizes the weights (they sum to 1 here) and accepts 0 weights
//     (probed at i=0/i=1). The shape also survives a longer chain (probed:
//     eq before the split renders clean).
//   - SHAPE (rejected): blend=all_opacity=<i> - direction is right
//     ([lut][orig] with i=0 -> orig, i=1 -> lut) BUT the blend branch forces
//     yuv444p negotiation on this build, adding a uniform +1/channel offset:
//     i=0 was NOT identical to the source and i=1 NOT identical to the plain
//     lut3d output (mean|diff| 1.0000 at both endpoints). Rejected in favor
//     of the bit-exact mix shape.
//   - Shortcuts (both proven exact): i<=0 emits NO filters at all (a
//     zero-strength LUT is a no-op - the i=0 mix render is byte-identical to
//     the source), and i>=1 emits the plain single `lut3d=file='...'` filter
//     (byte-identical to buildColorFilters' LUT filter, and proven to render
//     identical to the mix shape at i=1). Keeping both shortcuts means a
//     full-strength or absent LUT stays byte-identical to the S10 output.
//
// INJECTION SAFETY: every number emitted goes through clamp + toFixed
// (validated literals only); LUT paths travel through escapeFilterPath() and
// carry the color.js single-quote ban + absolute-local-path rules
// (lutPathProblem mirrors color.js customLutPathProblem); filter label
// prefixes are sanitized to [A-Za-z][A-Za-z0-9_]* and the input pad label is
// screened for control characters / graph separators.
//
// PURITY: no fs, no Date.now(), no Math.random(), no uid(); frozen inputs
// are never mutated (entries are rebuilt, never spread - a __proto__ key in
// untrusted JSON can never leak); results are deep-frozen; the same input
// always yields a deep-equal result (chain.js precedent).
//
// ERROR POLICY (chain.js precedent): validateCubeLut/validateLutFile/
// normalizeLutEntry/lutIntensityArgs/composeClipColor never throw on junk
// (they report via errors/warnings); serializeLutLibrary/
// deserializeLutLibrary THROW on junk (the persistence surface refuses
// loudly, ALL-OR-NOTHING: one bad entry or duplicate id refuses the WHOLE
// library - never half-loaded).

import { escapeFilterPath } from './util.js';
import { normalizeClipColor, normalizeLut, lutById } from './color.js';

export const LUT_LIBRARY_FORMAT = 'novacut-lut-library';
export const LUT_LIBRARY_VERSION = 1;

// The four library kinds (task-117): pack = color.js generated looks,
// custom = user-picked .cube files, conversion = technical transforms
// (e.g. rec709->rec601), creative = look-dev .cube files.
export const LUT_KINDS = Object.freeze(['pack', 'custom', 'conversion', 'creative']);

// Hard caps (untrusted input). sizeMin/sizeMax bound LUT_3D_SIZE (1 is
// rejected by ffmpeg - probed; 128 is the practical ceiling, see header).
export const LUT_LIMITS = Object.freeze({
  id: 80,
  name: 120,
  path: 1024,
  sizeMin: 2,
  sizeMax: 128,
  maxErrors: 20,   // per validateCubeLut result (a summary line replaces the rest)
  maxWarnings: 50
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
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const hasControlChars = (v) => /[\u0000-\u001f\u007f]/.test(v);
// 3-decimal rounding; -0 normalises to 0 (color.js r6 / keyframes.js precedent).
const r3 = (x) => { const r = Math.round(x * 1000) / 1000; return r === 0 ? 0 : r; };
// Short, safe rendering of an arbitrary value for messages (recipes.js style).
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

// Mirror of color.js customLutPathProblem() (private there - composed, not
// duplicated: same rules, same message vocabulary). '' is the ONLY allowed
// empty path (pack entries); everything else must be an absolute local
// .cube path without control characters or single quotes (filtergraph-safe).
function lutPathProblem(p) {
  if (typeof p !== 'string' || !p.trim()) return 'empty path';
  if (hasControlChars(p)) return 'control characters in path';
  if (p.includes("'")) return 'single quote in path';
  if (p.length > LUT_LIMITS.path) return `path longer than ${LUT_LIMITS.path} chars`;
  if (!/\.cube$/i.test(p.trim())) return 'not a .cube file';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return 'remote path';
  if (/^[a-z]:[\\/]/i.test(p)) return null;                   // Windows drive absolute
  if (/^\\\\[^\\/]+[\\/]/.test(p)) return null;               // UNC \\server\share
  if (p.startsWith('/') && !p.startsWith('//')) return null;  // POSIX absolute
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return 'unsupported path scheme';
  return 'not an absolute local path';
}

// ---------------------------------------------------------------------------
// 1. .cube validation
// ---------------------------------------------------------------------------

// validateCubeLut(text) -> deep-frozen { ok, size?, errors, warnings }.
// Mirrors the PROBED ffmpeg 6.1.1 parse_cube behaviour (header at the top):
//   ERRORS   = the bundled ffmpeg would fail to render the file (missing /
//              duplicate / malformed LUT_3D_SIZE, LOOK_NAME after the size
//              line, short or non-numeric data lines, truncated grid,
//              empty file, not-a-string input). A malformed .cube is refused
//              with a reason - it never half-applies.
//   WARNINGS = the file renders but deviates from the .cube shape (values
//              outside 0..1 - ffmpeg clamps them; extra tokens on a data
//              line - only the first 3 apply; extra data lines beyond
//              size^3 - ffmpeg ignores them; unexpected content before
//              LUT_3D_SIZE - the outer scan ignores it).
// Error/warning lists are capped (LUT_LIMITS) with a "... and N more" line.
export function validateCubeLut(text) {
  const errors = [];
  const warnings = [];
  let errorCount = 0;
  let warnCount = 0;
  const fail = (m) => { errorCount++; if (errors.length < LUT_LIMITS.maxErrors) errors.push(m); };
  const warn = (m) => { warnCount++; if (warnings.length < LUT_LIMITS.maxWarnings) warnings.push(m); };
  const done = (size) => {
    if (errorCount > errors.length) errors.push(`... and ${errorCount - errors.length} more error(s)`);
    if (warnCount > warnings.length) warnings.push(`... and ${warnCount - warnings.length} more warning(s)`);
    return deepFreeze({ ok: errors.length === 0, size, errors, warnings });
  };

  if (typeof text !== 'string') {
    fail(`.cube content is not a string (got ${show(text)})`);
    return done(undefined);
  }
  // BOM strip + CRLF normalize - both are accepted by ffmpeg (probed), so
  // they are NOT deviations worth a warning.
  let body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  body = body.replace(/\r\n/g, '\n');
  if (!body.trim()) {
    fail('empty file - no LUT_3D_SIZE header');
    return done(undefined);
  }

  const lines = body.split('\n');
  let size = null;
  let dataCount = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const trimmed = lines[idx].trim();
    if (size === null) {
      // Pre-size scan: ffmpeg ignores EVERY line until LUT_3D_SIZE (color.js
      // header + probed). Only the header itself is actionable here.
      if (!trimmed || trimmed.startsWith('#') || /^TITLE\b/i.test(trimmed) ||
          /^LOOK_NAME\b/i.test(trimmed) || /^DOMAIN_/i.test(trimmed)) continue;
      if (/^LUT_3D_SIZE\b/i.test(trimmed)) {
        const tokens = trimmed.split(/\s+/);
        if (tokens.length < 2 || !/^[+-]?\d+$/.test(tokens[1])) {
          fail(`line ${lineNo}: LUT_3D_SIZE needs an integer value (got ${show(tokens[1])})`);
          return done(undefined);
        }
        if (tokens.length > 2) warn(`line ${lineNo}: extra tokens after LUT_3D_SIZE (ignored by ffmpeg)`);
        const n = Number(tokens[1]);
        if (n < LUT_LIMITS.sizeMin) {
          fail(`line ${lineNo}: LUT_3D_SIZE ${n} is below the minimum ${LUT_LIMITS.sizeMin} (ffmpeg rejects size ${n} - probed)`);
          return done(undefined);
        }
        if (n > LUT_LIMITS.sizeMax) {
          fail(`line ${lineNo}: LUT_3D_SIZE ${n} exceeds the supported maximum ${LUT_LIMITS.sizeMax}`);
          return done(undefined);
        }
        size = n;
        continue;
      }
      warn(`line ${lineNo}: unexpected content before LUT_3D_SIZE (ignored by ffmpeg)`);
      continue;
    }
    // Post-size: blank / '#' / TITLE / DOMAIN_* lines are skipped by ffmpeg
    // (probed); LOOK_NAME after the size line ABORTS parsing (probed); a
    // second LUT_3D_SIZE makes the grid size ambiguous (refused).
    if (!trimmed || trimmed.startsWith('#') || /^TITLE\b/i.test(trimmed) || /^DOMAIN_/i.test(trimmed)) continue;
    if (/^LOOK_NAME\b/i.test(trimmed)) {
      fail(`line ${lineNo}: LOOK_NAME after LUT_3D_SIZE aborts parsing in ffmpeg (color.js header; probed)`);
      continue;
    }
    if (/^LUT_3D_SIZE\b/i.test(trimmed)) {
      fail(`line ${lineNo}: duplicate LUT_3D_SIZE (the grid size is ambiguous)`);
      continue;
    }
    // Data line: "r g b" output values (0..1) for the implicit input grid
    // point (blue slowest / green middle / RED fastest - color.js header).
    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 3) {
      fail(`line ${lineNo}: data line has ${tokens.length} value(s), expected 3 ("r g b")`);
      continue;
    }
    if (tokens.length > 3) warn(`line ${lineNo}: data line has ${tokens.length} tokens; ffmpeg reads only the first 3`);
    for (let t = 0; t < 3; t++) {
      const v = Number(tokens[t]);
      if (!Number.isFinite(v)) {
        fail(`line ${lineNo}: value ${show(tokens[t])} is not a finite number`);
      } else if (v < 0 || v > 1) {
        warn(`line ${lineNo}: value ${show(tokens[t])} is outside 0..1 (ffmpeg clamps it - probed)`);
      }
    }
    dataCount++;
  }

  if (size === null) {
    fail('no LUT_3D_SIZE header line found');
    return done(undefined);
  }
  const expected = size * size * size;
  if (dataCount < expected) {
    fail(`truncated file: ${dataCount} data line(s) but LUT_3D_SIZE ${size} needs ${expected} grid points (size^3)`);
  } else if (dataCount > expected) {
    warn(`${dataCount - expected} extra data line(s) beyond the ${expected} grid points of size ${size} (ffmpeg ignores them - probed)`);
  }
  return done(size);
}

// Is a single-line string a FILE PATH rather than cube content? Rule: no
// newline and it ends in a known LUT/text extension. Deterministic; cube
// content always carries newlines in practice (a header + grid data).
function looksLikeLutPath(s) {
  const t = s.trim();
  return !t.includes('\n') && /^[^\n]*\.(cube|dat|3dl|m3d|csp|txt)$/i.test(t);
}

// validateLutFile(source, opts) -> the same frozen { ok, size?, errors,
// warnings } shape as validateCubeLut. `source` is ONE of:
//   - a .cube text string (multi-line, or a single line that is not a path),
//   - a path string (single line ending in a LUT/text extension): the engine
//     never reads disks - opts.readText(path) (injected, e.g. main.js's
//     reader or the test fixture) supplies the text; a missing reader is an
//     error result, never a throw. Only .cube paths are accepted (color.js
//     rule: the product wires lut3d with .cube exclusively),
//   - { path, text }: text is validated; path (when a non-empty string)
//     additionally gets the .cube extension gate.
export function validateLutFile(source, opts = {}) {
  const o = isObj(opts) ? opts : {};
  let path = null;
  let text = null;
  const extGate = (p) => {
    if (!/\.cube$/i.test(p.trim())) {
      return deepFreeze({
        ok: false, size: undefined,
        errors: [`LUT file "${show(p.trim().slice(-40))}" is not a .cube file - NovaCut wires lut3d with .cube exclusively (color.js header; ffmpeg also parses .dat/.3dl/.m3d/.csp, the product does not)`],
        warnings: []
      });
    }
    return null;
  };
  if (typeof source === 'string') {
    if (looksLikeLutPath(source)) {
      path = source.trim();
      const gated = extGate(path);
      if (gated) return gated;
      if (typeof o.readText !== 'function') {
        return deepFreeze({
          ok: false, size: undefined,
          errors: [`validateLutFile: path input requires opts.readText(path) - the engine never touches the file system (house split: main.js probes/imports)`],
          warnings: []
        });
      }
      try {
        text = o.readText(path);
      } catch (e) {
        return deepFreeze({
          ok: false, size: undefined,
          errors: [`cannot read LUT file "${show(path.slice(-40))}": ${(e && e.message) || String(e)}`],
          warnings: []
        });
      }
    } else {
      text = source;
    }
  } else if (isObj(source) && typeof source.text === 'string') {
    text = source.text;
    if (typeof source.path === 'string' && source.path.trim()) {
      path = source.path.trim();
      const gated = extGate(path);
      if (gated) return gated;
    }
  } else {
    return deepFreeze({
      ok: false, size: undefined,
      errors: [`validateLutFile expects a .cube text string, a path string, or {path, text} (got ${show(source)})`],
      warnings: []
    });
  }
  return validateCubeLut(text);
}

// ---------------------------------------------------------------------------
// 2. library entry shape + serialize/deserialize
// ---------------------------------------------------------------------------

// normalizeLutEntry(value, warn) -> deep-frozen canonical entry, or null
// (refused) with a warning. Repairs with warnings where safe (missing name
// -> id, junk kind -> 'custom', junk intensity -> default 1, clamped
// intensity); refuses the ENTRY when id is unusable or a non-pack path
// fails the color.js path rules. Unknown keys (including __proto__ /
// constructor - the canonical object is BUILT key by key, never spread) are
// dropped silently: they can never leak into the entry or the prototype.
export function normalizeLutEntry(value, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  if (!isObj(value)) {
    w(`LUT entry is not an object (got ${show(value)}); refused.`);
    return null;
  }
  let id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!id || hasControlChars(id)) {
    w('LUT entry has no usable id; refused.');
    return null;
  }
  if (id.length > LUT_LIMITS.id) {
    w(`LUT entry id truncated to ${LUT_LIMITS.id} chars.`);
    id = id.slice(0, LUT_LIMITS.id);
  }
  let name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name) {
    w(`LUT entry "${id.slice(0, 30)}" has no name; using the id.`);
    name = id;
  }
  if (name.length > LUT_LIMITS.name) {
    w(`LUT entry "${id.slice(0, 30)}" name truncated to ${LUT_LIMITS.name} chars.`);
    name = name.slice(0, LUT_LIMITS.name);
  }
  let kind = typeof value.kind === 'string' ? value.kind.trim() : '';
  if (!LUT_KINDS.includes(kind)) {
    w(`LUT entry "${id.slice(0, 30)}" kind ${show(value.kind)} is not one of ${LUT_KINDS.join('/')}; using 'custom'.`);
    kind = 'custom';
  }
  let path = typeof value.path === 'string' ? value.path.trim() : '';
  const problem = path ? lutPathProblem(path) : (kind === 'pack' ? null : 'empty path');
  if (problem) {
    if (kind === 'pack') {
      w(`LUT entry "${id.slice(0, 30)}" pack path ${show(path.slice(-30))} rejected (${problem}); dropped (pack looks are generated in-engine).`);
      path = '';
    } else {
      w(`LUT entry "${id.slice(0, 30)}" path rejected (${problem}); refused.`);
      return null;
    }
  }
  let intensity;
  if (value.intensity !== undefined) {
    const n = toNum(value.intensity);
    if (!Number.isFinite(n)) {
      w(`LUT entry "${id.slice(0, 30)}" intensity ${show(value.intensity)} is not a finite number; defaulting to 1.`);
    } else {
      const c = clamp01(n);
      if (c !== n) w(`LUT entry "${id.slice(0, 30)}" intensity ${n} clamped to ${c}.`);
      intensity = r3(c);
    }
  }
  const out = { id, name, path, kind };
  // intensity is OPTIONAL: omitted when 1 (the full-LUT default), kept for
  // every partial strength (round-trips exactly through serialize).
  if (intensity !== undefined && intensity < 1) out.intensity = intensity;
  return deepFreeze(out);
}

// lutEntryById(library, id) -> the frozen entry with that id, or null.
// `library` is a plain array, or { entries: [...] } / { luts: [...] }.
export function lutEntryById(library, id) {
  const list = Array.isArray(library)
    ? library
    : isObj(library)
      ? (Array.isArray(library.entries) ? library.entries : Array.isArray(library.luts) ? library.luts : [])
      : [];
  return list.find((e) => isObj(e) && e.id === id) || null;
}

// serializeLutLibrary(library) -> JSON text of the
// { format, version, luts: [...] } envelope. `library` is an array of
// entries (or { entries: [...] }). ALL-OR-NOTHING (chain library precedent):
// one unusable entry or one duplicate id THROWS - nothing is serialised.
// Entries are canonicalised first (repairs happen silently; refusals throw).
export function serializeLutLibrary(library) {
  const entries = Array.isArray(library)
    ? library
    : isObj(library) && Array.isArray(library.entries) ? library.entries : null;
  if (!entries) {
    throw new Error('lutmanager: serializeLutLibrary expects an array of LUT entries (or { entries: [...] })');
  }
  const luts = [];
  const seen = new Set();
  for (let i = 0; i < entries.length; i++) {
    const canonical = normalizeLutEntry(entries[i]);
    if (!canonical) {
      throw new Error(`lutmanager: library entry ${i} is not a valid LUT entry - the whole library is refused (all-or-nothing, chain library precedent)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`lutmanager: duplicate LUT id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    luts.push(canonical);
  }
  return JSON.stringify({ format: LUT_LIBRARY_FORMAT, version: LUT_LIBRARY_VERSION, luts });
}

// deserializeLutLibrary(json) -> deep-frozen array of canonical entries.
// BOM tolerated. Throws on junk / invalid JSON / wrong format / unknown
// version / one bad entry / duplicate id - ALL-OR-NOTHING (never half-loaded).
export function deserializeLutLibrary(json) {
  let doc;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('lutmanager: library is not valid JSON');
  }
  if (!isObj(doc)) throw new Error('lutmanager: expected a library object');
  if (doc.format !== LUT_LIBRARY_FORMAT) {
    throw new Error(`lutmanager: library format must be "${LUT_LIBRARY_FORMAT}" (got ${show(doc.format)})`);
  }
  if (doc.version !== LUT_LIBRARY_VERSION) {
    throw new Error(`lutmanager: unsupported library version ${show(doc.version)} (engine writes ${LUT_LIBRARY_VERSION})`);
  }
  if (!Array.isArray(doc.luts)) throw new Error('lutmanager: library luts must be an array');
  const out = [];
  const seen = new Set();
  for (let i = 0; i < doc.luts.length; i++) {
    const canonical = normalizeLutEntry(doc.luts[i]);
    if (!canonical) {
      throw new Error(`lutmanager: library entry ${i} is not a valid LUT entry - the whole library is refused (never half-loaded)`);
    }
    if (seen.has(canonical.id)) {
      throw new Error(`lutmanager: duplicate LUT id "${canonical.id.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(canonical.id);
    out.push(canonical);
  }
  return deepFreeze(out);
}

// ---------------------------------------------------------------------------
// 3. intensity blend args (the empirically verified mix shape - see header)
// ---------------------------------------------------------------------------

// Resolve a LUT reference to an absolute .cube path, or null (with a
// warning) when it cannot be wired. Accepts the same shapes color.js's
// buildColorFilters accepts plus library-entry objects:
//   'none' / undefined / null   -> null, silently (a legit no-LUT value)
//   pack id string              -> opts.textFiles['lut:<id>'] (must end .cube)
//   { custom: path }            -> color.js customLutPathProblem rules
//   { kind: 'pack', id }        -> pack branch via id
//   { kind: other, path }       -> lutPathProblem rules
//   anything else               -> warning + null
function resolveLutPath(lut, opts, warn) {
  const o = isObj(opts) ? opts : {};
  if (lut === undefined || lut === null || lut === 'none') return null;
  if (typeof lut === 'string') {
    if (!lutById(lut)) {
      warn(`LUT "${lut.slice(0, 30)}" is unknown; skipped`);
      return null;
    }
    const textFiles = isObj(o.textFiles) ? o.textFiles : null;
    const prepared = textFiles ? textFiles['lut:' + lut] : null;
    if (typeof prepared === 'string' && prepared && /\.cube$/i.test(prepared)) return prepared;
    warn(`LUT "${lut}": no prepared .cube file available - LUT skipped`);
    return null;
  }
  if (isObj(lut)) {
    if (typeof lut.custom === 'string') {
      const p = lut.custom.trim();
      const problem = lutPathProblem(p);
      if (problem) {
        warn(`custom LUT path rejected (${problem}); LUT skipped`);
        return null;
      }
      return p;
    }
    if (typeof lut.path === 'string' && lut.kind === 'pack') {
      // library pack entry -> the pack branch on its id
      return resolveLutPath(typeof lut.id === 'string' ? lut.id : 'none', o, warn);
    }
    if (typeof lut.path === 'string') {
      const p = lut.path.trim();
      const problem = lutPathProblem(p);
      if (problem) {
        warn(`LUT path rejected (${problem}); LUT skipped`);
        return null;
      }
      return p;
    }
  }
  warn(`LUT value is not a LUT id, {custom} path or library entry (got ${show(lut)}); skipped`);
  return null;
}

// Filter label prefix: [A-Za-z][A-Za-z0-9_]* only (filtergraph-safe).
function sanitizeLabelPrefix(p, warn) {
  if (typeof p === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(p)) return p;
  if (p !== undefined) warn(`label prefix ${show(p)} is not filtergraph-safe; using "lutmix"`);
  return 'lutmix';
}

// Input pad label: a non-empty string free of control characters, ';' and
// ']' (graph separators). Anything else falls back to '0:v' with a warning.
function sanitizeInputLabel(p, warn) {
  if (typeof p === 'string' && p.trim() && !hasControlChars(p) && !/[;\]']/.test(p)) return p.trim();
  if (p !== undefined) warn(`input label ${show(p)} is not filtergraph-safe; using "0:v"`);
  return '0:v';
}

// lutIntensityArgs(lut, intensity, opts) -> deep-frozen { filters, warnings }.
//   lut        - a LUT reference (resolveLutPath above)
//   intensity  - 0..1 blend strength (1 = full LUT, 0 = no LUT); junk
//                degrades to 0 with a warning, out-of-range clamps with one
//   opts       - { textFiles, inputLabel, labelPrefix } (see above)
// Returns:
//   intensity <= 0        -> filters []      (probed: a zero-strength LUT is
//                                             a bit-exact no-op)
//   intensity >= 1        -> [`lut3d=file='<escaped>'`]  (byte-identical to
//                                             buildColorFilters' LUT filter;
//                                             probed bit-exact == the mix
//                                             shape at i=1)
//   0 < intensity < 1     -> ONE filtergraph segment (the caller maps
//                                             [lm_out] or its own prefix):
//   "[0:v]split=2[PRE src][PRE work];[PRE work]lut3d=file='<esc>'[PRE lut];
//    [PRE lut][PRE src]mix=weights='<i> <1-i>'[PRE out]"
//   - the PROVEN shape (header): split, lut3d on one branch, mix-merge with
//     weights (i, 1-i). Bit-exact endpoints + exact linear interpolation.
export function lutIntensityArgs(lut, intensity, opts = {}) {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  let strength;
  const raw = toNum(intensity);
  if (!Number.isFinite(raw)) {
    warn(`intensity ${show(intensity)} is not a finite number; LUT skipped (intensity 0)`);
    strength = 0;
  } else {
    strength = clamp01(raw);
    if (strength !== raw) warn(`intensity ${raw} clamped to ${strength}`);
  }
  const resolved = resolveLutPath(lut, opts, warn);
  if (!resolved || strength <= 0) {
    return deepFreeze({ filters: [], warnings });
  }
  const esc = escapeFilterPath(resolved);
  if (strength >= 1) {
    return deepFreeze({ filters: [`lut3d=file='${esc}'`], warnings });
  }
  const pre = sanitizeLabelPrefix(opts && opts.labelPrefix, warn);
  const input = sanitizeInputLabel(opts && opts.inputLabel, warn);
  const a = strength.toFixed(4);
  const b = (1 - strength).toFixed(4);
  const segment =
    `[${input}]split=2[${pre}src][${pre}work];` +
    `[${pre}work]lut3d=file='${esc}'[${pre}lut];` +
    `[${pre}lut][${pre}src]mix=weights='${a} ${b}'[${pre}out]`;
  return deepFreeze({ filters: [segment], warnings });
}

// ---------------------------------------------------------------------------
// 4. compose with color.js's lut field (the library feeds clip.color.lut)
// ---------------------------------------------------------------------------

// entryToColorLut(entry) -> a color.js lut value: 'none' | pack id |
// { custom: path }. Pack entries map to their id (the LUT_PACK id); file
// kinds map to { custom: path }; anything unusable maps to 'none'. color.js
// stays the authority - normalizeLut() re-checks the value at load time.
export function entryToColorLut(entry) {
  if (!isObj(entry)) return 'none';
  const kind = LUT_KINDS.includes(entry.kind) ? entry.kind : 'custom';
  if (kind === 'pack') {
    return typeof entry.id === 'string' && entry.id && entry.id !== 'none' ? entry.id : 'none';
  }
  const p = typeof entry.path === 'string' ? entry.path.trim() : '';
  if (!p || lutPathProblem(p)) return 'none';
  return { custom: p };
}

// composeClipColor(colorState, lutRef, opts) -> a NEW deep-frozen color
// object (colorState is never mutated): normalizeClipColor's repair of the
// existing state, ON forced true (applying a LUT means grading is on), and
// lut replaced by the resolved library reference. `lutRef` is one of:
//   'none' | a LUT_PACK id | a library entry id (opts.library) |
//   a library entry object | { custom: path } | junk (-> 'none' + warning).
// opts.warn is the color.js-style warning callback (one per repair). The
// final value passes color.js's normalizeLut() so the result is exactly what
// validate.js would accept at project load.
export function composeClipColor(colorState, lutRef, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const w = typeof o.warn === 'function' ? o.warn : () => {};
  const base = normalizeClipColor(colorState, w);
  const library = Array.isArray(o.library) ? o.library : null;
  let candidate = 'none';
  if (typeof lutRef === 'string') {
    if (lutRef === 'none') {
      candidate = 'none';
    } else if (lutById(lutRef)) {
      candidate = lutRef;
    } else if (library) {
      const entry = lutEntryById(library, lutRef);
      if (entry) candidate = entryToColorLut(entry);
      else {
        w(`LUT "${lutRef.slice(0, 30)}" is not a known LUT or library entry; using none.`);
        candidate = 'none';
      }
    } else {
      w(`LUT "${lutRef.slice(0, 30)}" is not a known LUT; using none.`);
      candidate = 'none';
    }
  } else if (isObj(lutRef)) {
    candidate = typeof lutRef.custom === 'string'
      ? { custom: lutRef.custom.trim() }
      : entryToColorLut(lutRef);
  } else if (lutRef !== undefined && lutRef !== null) {
    w(`LUT reference is not a string or object (got ${show(lutRef)}); using none.`);
  }
  const lut = normalizeLut(candidate, w);
  return deepFreeze({ ...base, on: true, lut });
}