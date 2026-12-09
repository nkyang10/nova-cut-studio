// renderer/js/memoryguard.js - Sprint 87A (task-144): the MEMORY HYGIENE model
// for long editing sessions (ROADMAP-S85-92.md Sprint 87, phase 11).
// Pure ESM engine: NO DOM, no node built-ins, no I/O, no Date.now(), no
// Math.random(), no uid(). Deterministic (the same input always yields a
// deep-equal result), frozen-input pure (inputs are never mutated; results are
// deep-frozen), junk-tolerant through a warnings channel (the mediaorg.js
// projectHealthReport precedent). The engine NEVER trims anything - every
// recommendation it produces is DATA; the S87-B GUI owns user actions
// (clearing undo history is an explicit user action with an in-app confirm).
//
// ------------------------------ WHAT IT OWNS -------------------------------
//   1. History snapshot budget analysis: per-entry bytes estimated from a
//      project object, total vs HISTORY_MAX_BYTES, pressure ratio + headroom.
//   2. Retention guidance: undo depth vs project size curves - given
//      (projectBytes, cap) the safe depth and the depth at which the cap
//      bites; given a target depth, the project-size ceiling.
//   3. Long-session pressure signals: autosave payload size, library file
//      sizes (text-templates / looks / luts / chains / templates /
//      grade-recipes / text-presets - their caps are read from the engines),
//      word-timings volume (the S51 inflation path), macro/batch artifacts.
//      Every signal carries the honest "estimated, not measured" label.
//   4. Recommendation predicates (data only) + one composed report with a
//      warnings channel and severity levels ok/watch/warn/critical tied to
//      the documented threshold table below.
//
// ------------------------- THE S51 PRECEDENT (REAL NUMBERS) ----------------
// store.js snapshots the WHOLE project per history step: snapshot() =
// JSON.stringify(state.project), bytes = json.length * 2 (UTF-16 code units,
// the byte unit every number in this file's lineage lives in). The stack is
// capped by COUNT (HISTORY_MAX = 60) AND BYTES (HISTORY_MAX_BYTES).
//   - Sprint 35 (task-71): a 1h+ transcript-heavy project (240 clips + 3000
//     cues) serializes ~0.9 MB/snapshot; the 48 MB cap lost the byte race at
//     53 of the promised 60 undo steps. Raised 48 -> 96 MB.
//   - Sprint 51 (the pinned incident): phase-5 word-level timings (S42
//     trEstimateAllTimings patches cue.words onto every cue) + S47 overdub
//     clips inflate the SAME fixture to ~4.75 MB/snapshot. The 96 MB byte cap
//     bound at ~20 steps - eroding the S35 "60 steps on 1h+" promise on
//     exactly the transcript-heavy sessions phase 5 created. 60 x 4.75 MB =
//     285 MB > 96 MB.
//   - Sprint 51 follow-up (commit 8ddef23, lead decision): HISTORY_MAX_BYTES
//     raised 96 MB -> 288 MB. 60 x 4.75 = 285 <= 288 restores the full
//     60-step depth on the post-phase-5 reference fixture. The mechanism
//     stays cap-agnostic: depth = min(60, floor(CAP / snapshotBytes)).
// This engine reproduces both sides of that incident as regression scenarios
// (tests/memoryguard.test.mjs builds the S51 fixture shape and pins: ~4.75
// MB/snapshot, depth ~20 at the 96 MB cap [critical], depth 60 at 288 MB
// [ok], full stack ~285 MB = 0.99 of the cap).
//
// --------------------------- COMPOSITION POINTS ----------------------------
//   store.js (READ-ONLY): HISTORY_MAX = 60 and HISTORY_MAX_BYTES = 288 MB are
//     module-PRIVATE there, so this engine MIRRORS them (HISTORY_COUNT_CAP /
//     HISTORY_BYTE_CAP below) - the house mirror pattern (mediaorg.js mirrors
//     the timeline.js LOD counts the same way). tests/memoryguard.test.mjs
//     pins the mirror BEHAVIORALLY (live store: 200 pushes -> exactly 60 undo
//     steps) and via a source-text pin of the 288 MB literal, so a future cap
//     change is again a visible, deliberate edit (the S51-follow discipline).
//     The snapshot byte unit (JSON.stringify().length * 2) mirrors
//     store.snapshot() exactly - estimateSnapshotBytes IS that formula.
//   timeline.js serializeProject() (READ-ONLY): the save/autosave payload is
//     pretty-printed { format: 'novacut-project', version: 2, project } with
//     the _thumbImg/_thumbPending/_thumbFailed scratch keys stripped by a
//     replacer; app.js autosaveTick writes it (userData\autosave\last.ncproj)
//     every 20 s while dirty. estimateSavePayloadBytes mirrors BOTH the
//     replacer and the indent, so it is the exact autosave-time predictor.
//   app.js (READ-ONLY, GUI): library entry-count caps (TEXT_TEMPLATE_MAX /
//     LOOK_MAX / LUT_MAX / CHAINS_MAX / TEMPLATES_MAX / TP_LIBRARY_MAX = 64,
//     GG_RECIPE_MAX = 32, MACROS_MAX = 64, QUEUE_PREFS_MAX_BYTES = 256 KB)
//     live in app.js, not in importable engines - mirrored here as literals
//     (LIBRARY_ENTRY_CAPS / MACROS_MAX_MIRROR / QUEUE_PREFS_MAX_BYTES_MIRROR)
//     and source-text pinned in the tests.
//   Imported engine caps (READ-ONLY, all pure/dependency-free, probed
//   importable in bare node): mediaorg.js HEALTH_THRESHOLDS (the save-size
//     structural bars - reused as the autosave/library file bars so both
//     surfaces share one source of truth), subtitles.js MAX_WORDS_PER_CUE
//     (the per-cue word-atom cap), texttemplates/looks/lutmanager/chain
//     LIMITS (id/name/path cap checks on library docs), batch.js
//     BATCH_LIMITS.rows (the CSV row cap). recipes.js RECIPE_LIMITS and
//     colorworkflow grade-recipe shapes are referenced in the calibration
//     comments below (no runtime need - grade recipes are GUI-owned).
//
// ------------------------ BYTE UNITS + ERROR BOUNDS ------------------------
// Two units, each EXACT for its own domain and labeled per signal:
//   - 'utf16-code-units-x2': JSON.stringify(x).length * 2 - the store's own
//     snapshot() unit, the unit the S51 numbers live in. Used for everything
//     that rides the project JSON (history snapshots, word-timings volume).
//     estimateSnapshotBytes has error bound ZERO against store.snapshot()
//     (identical formula on the identical object); caveat: key insertion
//     order changes serialization, so estimate what the store will serialize,
//     i.e. pass the live project (or a clone in the same key order).
//   - 'utf8' (TextEncoder): the on-disk file unit for save/autosave/library/
//     artifact payloads (writeProject persists UTF-8). The autosave/library
//     estimates mirror the serializers' exact JSON.stringify shape, so the
//     EXACT paths have error bound zero against the file bytes; the COUNT
//     paths (caller knows only an entry count) use the calibrated constants
//     below and are documented approximations: +/-15% on the S51 fixture
//     (pinned in the tests), worse on unusual text mixes (the word-timings
//     structural model assumes ~4.5-char English word atoms; CJK text runs
//     longer per atom).
//   - These signals predict JSON/FILE-scale cost (history strings, autosave
//     files, library files). They are NOT process-heap measurements: a
//     parsed project costs several times its JSON text in heap. Every signal
//     output says so (measurement: 'estimated' | 'caller-provided',
//     measured: false unless the caller supplied its own number).
//
// ------------------------ CALIBRATION (S51 fixture, measured) --------------
// The S51 fixture (240 clips + 3000 cues x ~14 word atoms + 12 overdub clips,
// tests/memoryguard.test.mjs reproduces the store.test.mjs shape):
//   - snapshot 4.753 MB utf16x2; S35 baseline (no words/overdubs) 0.893 MB;
//     inflation 5.32x - LINEAR in entry size (the honest curve model: total
//     = depth x entryBytes; 5.32x entry -> 5.32x total at fixed depth).
//   - word-timings layer: 42,000 atoms, 3.846 MB utf16x2 = 96.0 B/atom
//     all-in; the structural model below (88 B fixed + 2 B per word char +
//     18 B per-cue key overhead) lands at 3.94 MB = +2.4% on the fixture.
//   - save/autosave payload: 5.25 MB utf8 (pretty-print +2 indent roughly
//     doubles the compact snapshot in utf16x2 terms: 10.5 MB).
//   - depth: floor(96 MB / 4.753 MB) = 20 (the incident); floor(288 MB /
//     4.753 MB) = 60 (the restore); full stack 60 x 4.753 = 285.2 MB =
//     0.9901 of the 288 MB cap.
// Library per-entry constants are typical-shape estimates derived from the
// engines' own caps (e.g. textTemplates: id <= 80 + name <= 120 + the five
// surface knob sets + JSON overhead ~ 800 B/entry); they are FLOORS of the
// cap-bounded worst case (chain entries can reach ~15 KB at the 100-step
// cap) - pass the library DOC for the exact number (the exact path).
//
// --------------------- SEVERITY THRESHOLDS (MEMORYGUARD_THRESHOLDS) --------
// Closed enum: 'ok' < 'watch' < 'warn' < 'critical' (all comparisons are >=,
// so a value exactly on a bar takes the higher band). Documented judgments:
//   - History depth erosion: safeDepth < 60 means the BYTE cap binds and the
//     S35 promise erodes - the S51 incident shape. Bands: >= 80% of the
//     promise (48/60) watch, >= 50% (30/60) warn, below critical (the S51
//     incident: 20/60 -> critical). A single entry over the cap forces depth
//     1 (the store keeps >= 1 entry) -> critical.
//   - Actual stack fill (only when the caller reports current bytes): the
//     store trims while bytes > cap, so ratio >= 1.0 is ACTIVE trimming ->
//     critical; >= 0.9 warn (the next push of a current-size entry erodes
//     depth - the 285/288 S51-follow state is exactly this); >= 0.75 watch.
//     Projection-only reports (no current bytes) never escalate on ratio.
//   - Autosave payload (utf8): watch >= 5 MB / warn >= 25 MB (the mediaorg
//     HEALTH_THRESHOLDS save-size bars - same payload shape, same bar) /
//     critical >= 96 MB (judgment: one autosave file as large as the entire
//     PRE-S51 history budget; recovery parses it into the heap alongside
//     history).
//   - Library files (utf8, per file): watch >= 512 KB (judgment: ~64 entries
//     x ~8 KB - the cap-bounded heavy-library scale; normal libraries are an
//     order of magnitude below) / warn >= 5 MB / critical >= 25 MB (the same
//     structural bars; library files load whole at launch and rewrite whole
//     on every library save).
//   - Word-timings layer (utf16x2, the S51 inflation path): absolute bands
//     watch >= 1 MB / warn >= 4 MB (S51 anchor: the 3.85 MB words layer was
//     the inflation that eroded depth at the 96 MB cap) / critical >= 16 MB
//     (judgment: 4x the S51 reference - the words layer alone would be
//     ~1 GB at full depth); share bands (only once absolute >= watch): the
//     words layer >= 50% of the snapshot watch, >= 75% warn (the S51 fixture
//     ran at 81%).
//   - Session artifacts / ui-prefs (utf8, whole file): watch >= 512 KB
//     (judgment: the exportQueue key alone is capped at 256 KB - the whole
//     file at 2x that means the other keys pay similar rent) / warn >= 2 MB /
//     critical >= 8 MB. ui-prefs is read-modify-WHOLE-file on every prefs
//     write (app.js), so its size taxes every unrelated save.
//
// ------------------------------ ERROR POLICY -------------------------------
// memoryGuardReport and the signal functions NEVER throw on junk input -
// every bad field degrades to a warnings-channel note + a "not measured"
// section (the mediaorg.js precedent). LOUD refusals (throw) are reserved
// for structurally meaningless arguments to the curve helpers:
// safeUndoDepth / projectSizeCeiling / retentionCurvePoints throw on
// negative/non-finite entry bytes, non-positive caps, and depths < 1.
// estimateSnapshotBytes / estimateSavePayloadBytes throw TypeError on
// non-object project input (a snapshot of null is a caller bug, not junk to
// degrade), and JSON.stringify's own TypeError (cycles/BigInt) propagates -
// the report path catches both into the warnings channel.

import { HEALTH_THRESHOLDS } from './mediaorg.js';
import { MAX_WORDS_PER_CUE } from './subtitles.js';
import { TEXT_TEMPLATE_LIMITS } from './texttemplates.js';
import { LOOK_LIMITS } from './looks.js';
import { LUT_LIMITS } from './lutmanager.js';
import { CHAIN_LIMITS } from './chain.js';
import { BATCH_LIMITS } from './batch.js';

export const MEMORYGUARD_VERSION = 1;

// ---------------------------------------------------------------------------
// mirrors (store.js / app.js are READ-ONLY; their constants are private or
// GUI-owned - pinned behaviorally + via source text in the tests)
// ---------------------------------------------------------------------------
export const HISTORY_COUNT_CAP = 60;                    // store.js HISTORY_MAX
export const HISTORY_BYTE_CAP = 288 * 1024 * 1024;      // store.js HISTORY_MAX_BYTES (S51 follow-up)
export const LIBRARY_ENTRY_CAPS = Object.freeze({
  textTemplates: 64,   // app.js TEXT_TEMPLATE_MAX
  looks: 64,           // app.js LOOK_MAX
  luts: 64,            // app.js LUT_MAX
  chains: 64,          // app.js CHAINS_MAX
  templates: 64,       // app.js TEMPLATES_MAX
  gradeRecipes: 32,    // app.js GG_RECIPE_MAX (the recipe cap family is smaller)
  textPresets: 64      // app.js TP_LIBRARY_MAX
});
const MACROS_MAX_MIRROR = 64;                            // app.js MACROS_MAX (ui-prefs 'macros' key)
const QUEUE_PREFS_MAX_BYTES_MIRROR = 256 * 1024;         // app.js QUEUE_PREFS_MAX_BYTES (ui-prefs 'exportQueue' key)

// ---------------------------------------------------------------------------
// thresholds (the single source of truth for every decision - see the header)
// ---------------------------------------------------------------------------
export const MEMORYGUARD_THRESHOLDS = Object.freeze({
  // --- history depth erosion (fraction of the count-cap promise) ---
  DEPTH_WATCH_FRACTION: 0.8,   // safeDepth >= 48/60 -> watch
  DEPTH_WARN_FRACTION: 0.5,    // safeDepth >= 30/60 -> warn; below -> critical
  // --- actual stack fill ratio (only when the caller reports current bytes) ---
  FILL_WATCH_RATIO: 0.75,
  FILL_WARN_RATIO: 0.9,
  FILL_CRITICAL_RATIO: 1.0,    // the byte cap is actively trimming RIGHT NOW
  // --- autosave payload (utf8; the mediaorg save-size bars reused) ---
  AUTOSAVE_WATCH_BYTES: HEALTH_THRESHOLDS.SAVE_WARN_BYTES,   // 5 MB
  AUTOSAVE_WARN_BYTES: HEALTH_THRESHOLDS.SAVE_FAIL_BYTES,    // 25 MB
  AUTOSAVE_CRITICAL_BYTES: 96 * 1024 * 1024,                 // the S35-era cap anchor
  // --- library files (utf8, per file) ---
  LIBRARY_WATCH_BYTES: 512 * 1024,
  LIBRARY_WARN_BYTES: HEALTH_THRESHOLDS.SAVE_WARN_BYTES,     // 5 MB
  LIBRARY_CRITICAL_BYTES: HEALTH_THRESHOLDS.SAVE_FAIL_BYTES, // 25 MB
  // --- word-timings layer (utf16x2, the store snapshot unit) ---
  WORDS_WATCH_BYTES: 1 * 1024 * 1024,
  WORDS_WARN_BYTES: 4 * 1024 * 1024,     // the S51 anchor
  WORDS_CRITICAL_BYTES: 16 * 1024 * 1024,
  WORDS_SHARE_WATCH: 0.5,                // words layer >= 50% of the snapshot
  WORDS_SHARE_WARN: 0.75,                // ...>= 75% (the S51 fixture ran 81%)
  // --- session artifacts / ui-prefs whole file (utf8) ---
  ARTIFACTS_WATCH_BYTES: 512 * 1024,
  ARTIFACTS_WARN_BYTES: 2 * 1024 * 1024,
  ARTIFACTS_CRITICAL_BYTES: 8 * 1024 * 1024
});

// ---------------------------------------------------------------------------
// calibration constants (derived in the header; the S51 fixture pins them)
// ---------------------------------------------------------------------------
export const MEMORYGUARD_CALIBRATION = Object.freeze({
  // Word-timings structural model (utf16x2 unit). A word atom serializes as
  // {"word":"<text>","start":<s>,"end":<e>}: the 29-char skeleton + ~14 digits
  // for two 3-decimal timestamps (1h+ projects) + the array comma = 44 chars
  // = 88 bytes fixed; + 2 bytes per word-text char (utf16). Each cue that
  // carries words also pays the ,"words": key = 9 chars = 18 bytes.
  // DEFAULT_AVG_WORD_CHARS: the S51 fixture measured 4.54 (English prose);
  // the structural estimate lands +2.4% on the fixture with 4.5.
  WORD_ATOM_FIXED_BYTES: 88,
  WORDS_KEY_OVERHEAD_BYTES: 18,
  DEFAULT_AVG_WORD_CHARS: 4.5,
  // Library count-path per-entry typical bytes (utf8; derivations in the
  // header - floors of the cap-bounded worst case).
  LIBRARY_ENVELOPE_BYTES: 60,   // { format, version, <key> } chrome
  LIBRARY_BYTES_PER_ENTRY: Object.freeze({
    textTemplates: 800,   // id<=80 + name<=120 + five surface knob sets + overhead
    looks: 400,           // id<=80 + name<=120 + numeric knobs + overhead
    luts: 400,            // id<=80 + name<=120 + typical path (~80; cap 1024) + overhead
    chains: 1500,         // name<=120 + description<=500 + ~5 steps x ~150 + overhead
    templates: 1000,      // clip patches + title states (projectTemplate shape)
    gradeRecipes: 300,    // { version, kind: look|patch, lookId | 4 knobs }
    textPresets: 1100     // id<=80 + name<=120 + description<=240 + five surfaces
  }),
  // Macro/batch artifact constants (utf8). A macro = { version, name <= 120,
  // ops: [{ op, params, created? }] } - typical ~15 ops x ~80 B + chrome.
  // A batch queue spec is ~200 B/row (BATCH_LIMITS.rows caps the CSV at 5000).
  MACRO_BYTES_PER_ENTRY: 1300,
  MACRO_ENVELOPE_BYTES: 40,
  BATCH_ROW_BYTES: 200,
  MACROS_MAX_MIRROR,
  QUEUE_PREFS_MAX_BYTES_MIRROR
});

export const MEMORYGUARD_SEVERITIES = Object.freeze(['ok', 'watch', 'warn', 'critical']);

const SEVERITY_RANK = Object.freeze({ ok: 0, watch: 1, warn: 2, critical: 3 });

// The library kinds this engine knows (the app.js library family + grade
// recipes + text presets). The envelope key maps to each engine's own
// serialize shape (READ-ONLY reference for the exact path + cap checks).
export const LIBRARY_KINDS = Object.freeze([
  'textTemplates', 'looks', 'luts', 'chains', 'templates', 'gradeRecipes', 'textPresets'
]);
const LIBRARY_ENVELOPE_KEY = Object.freeze({
  textTemplates: 'templates', looks: 'looks', luts: 'luts', chains: 'chains',
  templates: 'templates', gradeRecipes: 'recipes', textPresets: 'presets'
});
// Per-kind id/name cap checks on library docs (the engines' own LIMITS).
const LIBRARY_FIELD_LIMITS = Object.freeze({
  textTemplates: TEXT_TEMPLATE_LIMITS,
  looks: LOOK_LIMITS,
  luts: LUT_LIMITS,
  chains: CHAIN_LIMITS   // name/description caps (the chain entry shape)
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepFreeze(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

// Strict finite-number coercion (the mediaorg.js healthNum pattern): junk ->
// null. Numeric strings coerce (the house read-path leniency); arrays/objects/
// booleans never sneak through.
function num(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function intAtLeast(value, min) {
  const n = num(value);
  if (n === null || n < min) return null;
  return Math.floor(n);
}

// The utf8 file unit (TextEncoder is a WHATWG global in both Electron's
// renderer and bare node - never a node built-in import).
function utf8Bytes(s) {
  return new TextEncoder().encode(s).length;
}

function worstSeverity(...sevs) {
  let worst = 'ok';
  for (const s of sevs) {
    if (s && (SEVERITY_RANK[s] ?? -1) > SEVERITY_RANK[worst]) worst = s;
  }
  return worst;
}

// The house warnings register: capped at 100 with the suppressed-summary line
// (the mediaorg.js/validate.js MAX_WARNINGS pattern).
const MAX_WARNINGS = 100;
function makeWarnings() {
  const warnings = [];
  const warn = (msg) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(String(msg));
    else if (warnings.length === MAX_WARNINGS) warnings.push('Further warnings suppressed.');
  };
  return { warnings, warn };
}

function bandSeverity(bytes, watch, warnBar, critical) {
  if (bytes === null) return 'ok'; // not measured never alarms
  if (bytes >= critical) return 'critical';
  if (bytes >= warnBar) return 'warn';
  if (bytes >= watch) return 'watch';
  return 'ok';
}

// ---------------------------------------------------------------------------
// 1. snapshot budget analysis - the estimators
// ---------------------------------------------------------------------------

// The EXACT store.snapshot() formula: JSON.stringify(project) in UTF-16 code
// units x2. Error bound zero against the store mechanism (identical algorithm
// on the identical object). Throws TypeError on non-object input (a loud
// refusal - a snapshot of null is a caller bug); JSON.stringify's own
// TypeError (cycles/BigInt) propagates.
export function estimateSnapshotBytes(project) {
  if (!isObj(project)) throw new TypeError('estimateSnapshotBytes: project must be a plain object (got ' + (project === null ? 'null' : typeof project) + ')');
  return JSON.stringify(project).length * 2;
}

// The EXACT autosave/save payload predictor: mirrors timeline.js
// serializeProject() - pretty-printed { format: 'novacut-project', version: 2,
// project } with the _thumb* scratch keys stripped by the replacer - and
// returns the UTF-8 file bytes (the unit writeProject persists). Error bound
// zero against app.js autosaveTick's write (same stringify, same encoding).
const SAVE_FORMAT = 'novacut-project';
const SAVE_VERSION = 2;
const STRIP_KEYS = new Set(['_thumbImg', '_thumbPending', '_thumbFailed']);
function saveReplacer(key, value) {
  return STRIP_KEYS.has(key) ? undefined : value;
}
export function estimateSavePayloadBytes(project) {
  if (!isObj(project)) throw new TypeError('estimateSavePayloadBytes: project must be a plain object');
  const json = JSON.stringify({ format: SAVE_FORMAT, version: SAVE_VERSION, project }, saveReplacer, 2);
  return utf8Bytes(json);
}

// ---------------------------------------------------------------------------
// 2. retention guidance - the curves (pure; loud refusals on junk)
// ---------------------------------------------------------------------------

function requirePositiveFiniteInt(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || !Number.isInteger(value)) {
    throw new Error(`memoryguard: ${name} must be a positive integer (got ${String(value)})`);
  }
  return value;
}

// The safe undo depth at a given per-entry byte size. Mirrors store.trimHistory:
// the store shifts the oldest entry while length > 60 OR (bytes > cap AND
// length > 1), so the depth the caps allow is min(60, floor(cap/entryBytes)),
// floored at 1 (the length > 1 guard keeps at least one entry even when a
// single entry exceeds the cap). Curve shape (documented): total bytes grow
// LINEARLY in entry size at fixed depth (the S51 data proves it: 5.32x entry
// -> 5.32x total); depth(entryBytes) = min(countCap, floor(cap/entryBytes)) -
// a hyperbola with integer steps, piecewise constant.
export function safeUndoDepth(entryBytes, opts = {}) {
  if (typeof entryBytes !== 'number' || !Number.isFinite(entryBytes) || entryBytes < 0) {
    throw new Error('memoryguard: safeUndoDepth entryBytes must be a non-negative finite number');
  }
  const o = isObj(opts) ? opts : {};
  const capBytes = o.capBytes === undefined ? HISTORY_BYTE_CAP : o.capBytes;
  const countCap = o.countCap === undefined ? HISTORY_COUNT_CAP : o.countCap;
  if (typeof capBytes !== 'number' || !Number.isFinite(capBytes) || capBytes <= 0) {
    throw new Error('memoryguard: capBytes must be a positive finite number');
  }
  requirePositiveFiniteInt(countCap, 'countCap');
  const singleExceeds = entryBytes > capBytes;
  const depth = singleExceeds ? 1 : Math.max(1, Math.min(countCap, Math.floor(capBytes / entryBytes)));
  const bindingCap = singleExceeds ? 'single-entry-exceeds-cap' : (entryBytes * countCap <= capBytes ? 'count' : 'bytes');
  return deepFreeze({
    depth,
    bindingCap,
    countCap,
    capBytes,
    entryBytes,
    depthLoss: countCap - depth,
    headroomBytes: capBytes - depth * entryBytes
  });
}

// The project-size ceiling for a target undo depth: the largest per-entry byte
// size at which the target depth survives both caps. floor(cap/targetDepth):
// depth d survives iff d * entryBytes <= cap, i.e. entryBytes <= floor(cap/d)
// (integers). A targetDepth beyond the count cap is CLAMPED (the store cannot
// hold more than countCap entries - the count cap binds regardless of size)
// with clamped: true; that is guidance, not junk. Depth < 1 is a loud refusal.
export function projectSizeCeiling(targetDepth, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const capBytes = o.capBytes === undefined ? HISTORY_BYTE_CAP : o.capBytes;
  const countCap = o.countCap === undefined ? HISTORY_COUNT_CAP : o.countCap;
  if (typeof capBytes !== 'number' || !Number.isFinite(capBytes) || capBytes <= 0) {
    throw new Error('memoryguard: capBytes must be a positive finite number');
  }
  requirePositiveFiniteInt(countCap, 'countCap');
  if (typeof targetDepth !== 'number' || !Number.isFinite(targetDepth) || targetDepth < 1 || !Number.isInteger(targetDepth)) {
    throw new Error(`memoryguard: projectSizeCeiling targetDepth must be a positive integer (got ${String(targetDepth)})`);
  }
  const clamped = targetDepth > countCap;
  const effectiveDepth = clamped ? countCap : targetDepth;
  const maxEntryBytes = Math.floor(capBytes / effectiveDepth);
  return deepFreeze({
    targetDepth,
    effectiveDepth,
    clamped,
    maxEntryBytes,
    countCap,
    capBytes,
    note: clamped
      ? `targetDepth ${targetDepth} exceeds the count cap (${countCap}): the count cap binds at any project size, so the ceiling is computed at depth ${countCap}`
      : undefined
  });
}

// Sample points of the retention curve: for each depth, the largest per-entry
// byte size that still keeps that depth. depths defaults to the documented
// ladder [1, 2, 5, 10, 15, 20, 30, 40, 50, 60] (clamped into [1, countCap]);
// a custom ascending list is accepted. maxEntryBytes is monotonically
// non-increasing in depth (the hyperbolic shape, integer-stepped).
const CURVE_DEFAULT_DEPTHS = Object.freeze([1, 2, 5, 10, 15, 20, 30, 40, 50, 60]);
export function retentionCurvePoints(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const capBytes = o.capBytes === undefined ? HISTORY_BYTE_CAP : o.capBytes;
  const countCap = o.countCap === undefined ? HISTORY_COUNT_CAP : o.countCap;
  if (typeof capBytes !== 'number' || !Number.isFinite(capBytes) || capBytes <= 0) {
    throw new Error('memoryguard: capBytes must be a positive finite number');
  }
  requirePositiveFiniteInt(countCap, 'countCap');
  let depths = o.depths;
  if (depths !== undefined && depths !== null) {
    if (!Array.isArray(depths)) throw new Error('memoryguard: retentionCurvePoints depths must be an array');
    for (const d of depths) requirePositiveFiniteInt(d, 'depths[] entry');
  } else {
    depths = CURVE_DEFAULT_DEPTHS;
  }
  const points = depths.map((d) => {
    const eff = Math.min(d, countCap);
    return { depth: d, effectiveDepth: eff, maxEntryBytes: Math.floor(capBytes / eff) };
  });
  return deepFreeze(points);
}

// ---------------------------------------------------------------------------
// 3. long-session pressure signals (each: pure estimator + threshold
//    predicate; every output carries the honest "estimated, not measured"
//    label - these predict JSON/file-scale cost, never process heap)
// ---------------------------------------------------------------------------

const SIGNAL_UNITS = Object.freeze({ utf16: 'utf16-code-units-x2', utf8: 'utf8' });

function signalShell(id, unit, extra) {
  return {
    id,
    measurement: 'estimated',   // honest label: engine-estimated, NOT measured
    measured: false,
    unit,
    ...extra
  };
}

// --- autosave payload (app.js autosaveTick: serializeProject() -> disk every
// 20 s while dirty). Input { project?, autosaveBytes? }: caller-measured bytes
// win (labeled caller-provided); otherwise the exact save-payload mirror.
export function autosaveSignal(input, opts = {}) {
  const { warnings, warn } = makeWarnings();
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; defaults used');
  const T = MEMORYGUARD_THRESHOLDS;
  let bytes = null;
  let measurement = 'estimated';
  const i = isObj(input) ? input : {};
  if (!isObj(input)) warn('autosaveSignal: input is not an object; reporting not measured');
  const callerBytes = num(i.autosaveBytes);
  if (i.autosaveBytes !== undefined && i.autosaveBytes !== null && callerBytes === null) {
    warn('autosaveBytes is not a finite number; falling back to the project estimate');
  } else if (callerBytes !== null && callerBytes < 0) {
    warn('autosaveBytes is negative; falling back to the project estimate');
  }
  if (callerBytes !== null && callerBytes >= 0) {
    bytes = Math.floor(callerBytes);
    measurement = 'caller-provided';
  } else if (isObj(i.project)) {
    try {
      bytes = estimateSavePayloadBytes(i.project);
    } catch (e) {
      warn(`autosave payload estimate failed (${e instanceof Error ? e.message : String(e)}); reporting not measured`);
    }
  } else if (i.project !== undefined && i.project !== null) {
    warn('project is not an object; reporting not measured');
  }
  const severity = bandSeverity(bytes, T.AUTOSAVE_WATCH_BYTES, T.AUTOSAVE_WARN_BYTES, T.AUTOSAVE_CRITICAL_BYTES);
  const signal = deepFreeze(signalShell('autosave', SIGNAL_UNITS.utf8, {
    bytes,
    measurement,
    measured: measurement === 'caller-provided',
    severity,
    thresholds: Object.freeze({
      watch: T.AUTOSAVE_WATCH_BYTES, warn: T.AUTOSAVE_WARN_BYTES, critical: T.AUTOSAVE_CRITICAL_BYTES
    }),
    detail: bytes === null
      ? 'not measured (no project and no caller-provided payload bytes)'
      : `estimated, not measured: the 20 s autosave tick writes this payload whole (userData\\autosave\\last.ncproj); every tick pays it again while the project stays dirty`,
    warnings
  }));
  return signal;
}

// --- library file sizes. Input: { <kind>: libraryDoc | entryCount }. A doc
// takes the EXACT path (utf8 of JSON.stringify(doc) - the libraries serialize
// with no indent, so this is the exact file bytes); a count takes the
// calibrated count path (documented approximation, +/-15% on the S51 pin).
// Entry counts beyond the mirrored app.js caps and doc entries violating the
// engines' own id/name caps surface as warnings (junk tolerance - the estimate
// measures what is on disk; the engines truncate/repair at normalize time).
function libraryEntriesOf(kind, doc) {
  const key = LIBRARY_ENVELOPE_KEY[kind];
  const entries = doc[key];
  if (Array.isArray(entries)) return entries;
  if (isObj(entries)) return Object.values(entries); // chains: { name: chain }
  return null;
}
export function librarySignal(libraries, opts = {}) {
  const { warnings, warn } = makeWarnings();
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; defaults used');
  const T = MEMORYGUARD_THRESHOLDS;
  const C = MEMORYGUARD_CALIBRATION;
  const perLibrary = [];
  if (!isObj(libraries)) {
    if (libraries !== undefined && libraries !== null) warn('libraries is not an object; reporting not measured');
    return deepFreeze(signalShell('libraries', SIGNAL_UNITS.utf8, {
      perLibrary: [], totalBytes: null, severity: 'ok',
      detail: 'not measured (no library data)', warnings
    }));
  }
  for (const kind of Object.keys(libraries)) {
    if (!LIBRARY_KINDS.includes(kind)) warn(`unknown library kind "${kind}" ignored (known: ${LIBRARY_KINDS.join(', ')})`);
  }
  for (const kind of LIBRARY_KINDS) {
    const value = libraries[kind];
    if (value === undefined || value === null) continue;
    const cap = LIBRARY_ENTRY_CAPS[kind];
    if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) {
      const count = intAtLeast(value, 0);
      if (count === null) { warn(`library "${kind}" count is not a finite non-negative number; skipped`); continue; }
      if (count > cap) warn(`library "${kind}" count ${count} exceeds the mirrored entry cap (${cap}) - the estimate measures what is on disk`);
      const bytes = C.LIBRARY_ENVELOPE_BYTES + count * C.LIBRARY_BYTES_PER_ENTRY[kind];
      const severity = bandSeverity(bytes, T.LIBRARY_WATCH_BYTES, T.LIBRARY_WARN_BYTES, T.LIBRARY_CRITICAL_BYTES);
      perLibrary.push({
        kind, basis: 'estimated', measurement: 'estimated', measured: false,
        bytes, count, severity,
        detail: `estimated, not measured: ${count} entries x ${C.LIBRARY_BYTES_PER_ENTRY[kind]} B typical (cap-bounded floors; pass the library doc for the exact number)`
      });
      continue;
    }
    if (isObj(value)) {
      // EXACT path: the doc IS the serialized envelope shape.
      let bytes;
      try {
        bytes = utf8Bytes(JSON.stringify(value));
      } catch (e) {
        warn(`library "${kind}" could not be serialized (${e instanceof Error ? e.message : String(e)}); skipped`);
        continue;
      }
      const entries = libraryEntriesOf(kind, value);
      const count = entries === null ? null : entries.length;
      if (count !== null && count > cap) {
        warn(`library "${kind}" carries ${count} entries - beyond the mirrored cap (${cap})`);
      }
      // id/name cap violations (the engines truncate at normalize time; the
      // estimate measures the raw doc - surface the mismatch, never refuse).
      const limits = LIBRARY_FIELD_LIMITS[kind];
      if (limits && entries) {
        for (const entry of entries) {
          if (!isObj(entry)) continue;
          if (typeof entry.id === 'string' && limits.id !== undefined && entry.id.length > limits.id) {
            warn(`library "${kind}": an entry id exceeds ${limits.id} chars (the engine truncates at normalize; the estimate measures the raw doc)`);
            break; // one warning per library, not per entry
          }
          if (typeof entry.name === 'string' && limits.name !== undefined && entry.name.length > limits.name) {
            warn(`library "${kind}": an entry name exceeds ${limits.name} chars (the engine truncates at normalize; the estimate measures the raw doc)`);
            break;
          }
        }
      }
      const severity = bandSeverity(bytes, T.LIBRARY_WATCH_BYTES, T.LIBRARY_WARN_BYTES, T.LIBRARY_CRITICAL_BYTES);
      perLibrary.push({
        kind, basis: 'exact', measurement: 'estimated', measured: false,
        bytes, count, severity,
        detail: `exact serialization of the doc (utf8 file bytes), not a process-memory measurement`
      });
      continue;
    }
    warn(`library "${kind}" is neither a doc object nor an entry count; skipped`);
  }
  const totalBytes = perLibrary.length ? perLibrary.reduce((s, l) => s + l.bytes, 0) : null;
  const severity = worstSeverity(...perLibrary.map((l) => l.severity));
  return deepFreeze(signalShell('libraries', SIGNAL_UNITS.utf8, {
    perLibrary,
    totalBytes,
    severity,
    thresholds: Object.freeze({
      watch: T.LIBRARY_WATCH_BYTES, warn: T.LIBRARY_WARN_BYTES, critical: T.LIBRARY_CRITICAL_BYTES
    }),
    detail: perLibrary.length
      ? 'estimated, not measured: library files load whole at launch and rewrite whole on every library save'
      : 'not measured (no library data)',
    warnings
  }));
}

// --- word-timings volume (the S51 inflation path). EXACT path from the cues
// (utf16x2 - words ride the project JSON exactly like the snapshot counts
// them): per cue with a words array, JSON.stringify(cue.words).length * 2 plus
// the ,"words": key overhead. STRUCTURAL path from counts:
// cueCount * wordsPerCue * (88 + 2 * avgWordChars) + cueCount * 18 - calibrated
// on the S51 fixture (+2.4%, pinned +/-15%). Severity: absolute bands on the
// utf16x2 bytes (1/4/16 MB - the 4 MB band is the S51 anchor) plus share
// bands once the absolute floor is met (the words layer >= 50%/75% of the
// snapshot; the S51 fixture ran 81%). Share needs opts.snapshotBytes.
export function estimateWordTimingsBytes(cues) {
  if (!Array.isArray(cues)) throw new TypeError('estimateWordTimingsBytes: cues must be an array');
  let bytes = 0;
  for (const cue of cues) {
    if (!isObj(cue) || !Array.isArray(cue.words) || !cue.words.length) continue;
    bytes += JSON.stringify(cue.words).length * 2 + MEMORYGUARD_CALIBRATION.WORDS_KEY_OVERHEAD_BYTES;
  }
  return bytes;
}
export function wordTimingsSignal(input, opts = {}) {
  const { warnings, warn } = makeWarnings();
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; defaults used');
  const T = MEMORYGUARD_THRESHOLDS;
  const C = MEMORYGUARD_CALIBRATION;
  const i = isObj(input) ? input : {};
  if (!isObj(input)) warn('wordTimingsSignal: input is not an object; reporting not measured');

  let bytes = null;
  let basis = 'estimated';
  let cueCount = null;
  let wordCount = null;
  let heaviestCues = null;
  let detail;

  if (Array.isArray(i.cues)) {
    // EXACT path.
    cueCount = i.cues.length;
    wordCount = 0;
    let total = 0;
    const heavy = [];
    let overCapWarned = false;
    for (let idx = 0; idx < i.cues.length; idx++) {
      const cue = i.cues[idx];
      if (!isObj(cue)) continue; // junk cue: skipped (validate.js repairs on load)
      const words = Array.isArray(cue.words) ? cue.words : null;
      if (!words || !words.length) continue;
      const cueBytes = JSON.stringify(words).length * 2 + C.WORDS_KEY_OVERHEAD_BYTES;
      total += cueBytes;
      wordCount += words.length;
      if (words.length > MAX_WORDS_PER_CUE && !overCapWarned) {
        overCapWarned = true; // ONE warning, but the estimate still counts every atom
        warn(`a cue carries ${words.length} word atoms (> MAX_WORDS_PER_CUE ${MAX_WORDS_PER_CUE} - validate.js truncates on load; the estimate measures what is on disk)`);
      }
      heavy.push({ id: typeof cue.id === 'string' ? cue.id : null, bytes: cueBytes, index: idx });
    }
    bytes = total;
    basis = 'exact';
    // Deterministic heaviest-cue ranking (stable sort + index tie-break): the
    // S87-B GUI's "reduce word timings on X cues" data seam. Top 10.
    heavy.sort((a, b) => (b.bytes - a.bytes) || (a.index - b.index));
    heaviestCues = deepFreeze(heavy.slice(0, 10).map((h) => ({ id: h.id, bytes: h.bytes })));
    detail = 'estimated, not measured (exact serialization of the words layer in the store snapshot unit): the S51 inflation path - word atoms ride every history snapshot and every save';
  } else if (isObj(i.wordTimings)) {
    // STRUCTURAL path from counts.
    const wt = i.wordTimings;
    const cc = intAtLeast(wt.cueCount, 0);
    const wpc = intAtLeast(wt.wordsPerCue, 0);
    if (cc === null || wpc === null) {
      warn('wordTimings.cueCount/wordsPerCue must be finite non-negative integers; reporting not measured');
    } else {
      let avg = num(wt.avgWordChars);
      if (wt.avgWordChars !== undefined && wt.avgWordChars !== null && avg === null) {
        warn('wordTimings.avgWordChars is not a finite number; using the S51-calibrated default 4.5');
        avg = null;
      }
      const avgChars = avg === null ? C.DEFAULT_AVG_WORD_CHARS : avg;
      bytes = cc * wpc * (C.WORD_ATOM_FIXED_BYTES + 2 * avgChars) + cc * C.WORDS_KEY_OVERHEAD_BYTES;
      cueCount = cc;
      wordCount = cc * wpc;
      basis = 'estimated-structural';
      detail = `estimated, not measured: structural model (cueCount x wordsPerCue x ${C.WORD_ATOM_FIXED_BYTES + 2 * avgChars} B/atom + ${C.WORDS_KEY_OVERHEAD_BYTES} B/cue key overhead; +/-15% on the S51 pin - worse on unusual text mixes)`;
    }
  } else if (i.cues !== undefined && i.cues !== null) {
    warn('cues is not an array; reporting not measured');
  }

  // Severity: absolute bands, then share bands (only past the absolute floor).
  let severity = bandSeverity(bytes, T.WORDS_WATCH_BYTES, T.WORDS_WARN_BYTES, T.WORDS_CRITICAL_BYTES);
  let share = null;
  const snapshotBytes = num(o.snapshotBytes);
  if (bytes !== null && snapshotBytes !== null && snapshotBytes > 0) {
    share = bytes / snapshotBytes;
    if (bytes >= T.WORDS_WATCH_BYTES) {
      if (share >= T.WORDS_SHARE_WARN) severity = worstSeverity(severity, 'warn');
      else if (share >= T.WORDS_SHARE_WATCH) severity = worstSeverity(severity, 'watch');
    }
  }
  return deepFreeze(signalShell('word-timings', SIGNAL_UNITS.utf16, {
    bytes, basis, cueCount, wordCount,
    shareOfSnapshot: share === null ? null : share,
    heaviestCues,
    severity,
    thresholds: Object.freeze({
      watch: T.WORDS_WATCH_BYTES, warn: T.WORDS_WARN_BYTES, critical: T.WORDS_CRITICAL_BYTES,
      shareWatch: T.WORDS_SHARE_WATCH, shareWarn: T.WORDS_SHARE_WARN
    }),
    detail: bytes === null ? (detail || 'not measured (no cue data)') : detail,
    warnings
  }));
}

// --- macro/batch artifacts (the ui-prefs whole-file pressure: app.js rewrites
// userData/ui-prefs.json read-modify-WHOLE on every prefs write). Input:
// { macros?: doc|count, batchRows?: number, exportQueueBytes?: number }.
export function artifactsSignal(artifacts, opts = {}) {
  const { warnings, warn } = makeWarnings();
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; defaults used');
  const T = MEMORYGUARD_THRESHOLDS;
  const C = MEMORYGUARD_CALIBRATION;
  const i = isObj(artifacts) ? artifacts : {};
  if (!isObj(artifacts)) warn('artifactsSignal: artifacts is not an object; reporting not measured');

  let macrosBytes = null;
  let macrosCount = null;
  if (i.macros !== undefined && i.macros !== null) {
    if (isObj(i.macros)) {
      try {
        macrosBytes = utf8Bytes(JSON.stringify(i.macros));
        const list = Array.isArray(i.macros.macros) ? i.macros.macros : null;
        macrosCount = list === null ? null : list.length;
        if (macrosCount !== null && macrosCount > C.MACROS_MAX_MIRROR) {
          warn(`macro library carries ${macrosCount} macros - beyond the mirrored cap (${C.MACROS_MAX_MIRROR})`);
        }
      } catch (e) {
        warn(`macros could not be serialized (${e instanceof Error ? e.message : String(e)}); macros report not measured`);
      }
    } else {
      const count = intAtLeast(i.macros, 0);
      if (count === null) warn('macros is neither a doc object nor a finite non-negative count; macros report not measured');
      else {
        macrosCount = count;
        if (count > C.MACROS_MAX_MIRROR) warn(`macro count ${count} exceeds the mirrored cap (${C.MACROS_MAX_MIRROR}) - the estimate measures what is on disk`);
        macrosBytes = C.MACRO_ENVELOPE_BYTES + count * C.MACRO_BYTES_PER_ENTRY;
      }
    }
  }

  let batchBytes = null;
  if (i.batchRows !== undefined && i.batchRows !== null) {
    const rows = intAtLeast(i.batchRows, 0);
    if (rows === null) warn('batchRows is not a finite non-negative integer; batch reports not measured');
    else {
      if (rows > BATCH_LIMITS.rows) warn(`batch rows ${rows} exceeds BATCH_LIMITS.rows (${BATCH_LIMITS.rows}) - batch.js truncates; the estimate measures what is on disk`);
      batchBytes = rows * C.BATCH_ROW_BYTES;
    }
  }

  let queueBytes = null;
  if (i.exportQueueBytes !== undefined && i.exportQueueBytes !== null) {
    const qb = num(i.exportQueueBytes);
    if (qb === null || qb < 0) warn('exportQueueBytes is not a finite non-negative number; queue reports not measured');
    else {
      queueBytes = Math.floor(qb);
      if (queueBytes > C.QUEUE_PREFS_MAX_BYTES_MIRROR) {
        warn(`exportQueue bytes ${queueBytes} exceed the mirrored key cap (${C.QUEUE_PREFS_MAX_BYTES_MIRROR}) - app.js truncates the queue key; the estimate measures what is on disk`);
      }
    }
  }

  const parts = [macrosBytes, batchBytes, queueBytes].filter((b) => b !== null);
  const bytes = parts.length ? parts.reduce((s, b) => s + b, 0) : null;
  const severity = bandSeverity(bytes, T.ARTIFACTS_WATCH_BYTES, T.ARTIFACTS_WARN_BYTES, T.ARTIFACTS_CRITICAL_BYTES);
  return deepFreeze(signalShell('artifacts', SIGNAL_UNITS.utf8, {
    bytes,
    macrosBytes, macrosCount, batchBytes, exportQueueBytes: queueBytes,
    severity,
    thresholds: Object.freeze({
      watch: T.ARTIFACTS_WATCH_BYTES, warn: T.ARTIFACTS_WARN_BYTES, critical: T.ARTIFACTS_CRITICAL_BYTES
    }),
    detail: bytes === null
      ? 'not measured (no macro/batch data)'
      : 'estimated, not measured: ui-prefs is read-modify-WHOLE-file on every prefs write, so this payload taxes every unrelated save',
    warnings
  }));
}

// ---------------------------------------------------------------------------
// 4. the history budget analysis (composes the estimator + the curves)
// ---------------------------------------------------------------------------

export function historyBudget(input, opts = {}) {
  const { warnings, warn } = makeWarnings();
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('historyBudget: opts is not an object; mirror caps used');
  const capBytes = (num(o.capBytes) !== null && num(o.capBytes) > 0) ? num(o.capBytes) : HISTORY_BYTE_CAP;
  if (o.capBytes !== undefined && o.capBytes !== null && (num(o.capBytes) === null || num(o.capBytes) <= 0)) {
    warn(`historyBudget: capBytes ${String(o.capBytes)} is not a positive finite number; the ${HISTORY_BYTE_CAP} mirror is used`);
  }
  const countCap = (intAtLeast(o.countCap, 1) !== null) ? intAtLeast(o.countCap, 1) : HISTORY_COUNT_CAP;
  if (o.countCap !== undefined && o.countCap !== null && intAtLeast(o.countCap, 1) === null) {
    warn(`historyBudget: countCap ${String(o.countCap)} is not a positive integer; the ${HISTORY_COUNT_CAP} mirror is used`);
  }
  const i = isObj(input) ? input : {};
  if (!isObj(input)) warn('historyBudget: input is not an object; reporting not measured');

  // Per-entry bytes: caller-measured snapshotBytes wins; otherwise the exact
  // store-mechanism estimate from the project.
  let entryBytes = null;
  let basis = 'estimated';
  const callerSnapshot = num(i.snapshotBytes);
  if (i.snapshotBytes !== undefined && i.snapshotBytes !== null && callerSnapshot === null) {
    warn(`snapshotBytes ${String(i.snapshotBytes)} is not a finite number; falling back to the project estimate`);
  } else if (callerSnapshot !== null && callerSnapshot <= 0) {
    warn(`snapshotBytes ${String(i.snapshotBytes)} is not positive; falling back to the project estimate`);
  }
  if (callerSnapshot !== null && callerSnapshot > 0) {
    entryBytes = Math.floor(callerSnapshot);
    basis = 'caller-provided';
  } else if (isObj(i.project)) {
    try {
      entryBytes = estimateSnapshotBytes(i.project);
    } catch (e) {
      warn(`snapshot estimate failed (${e instanceof Error ? e.message : String(e)}); reporting not measured`);
    }
  } else if (i.project !== undefined && i.project !== null) {
    warn('project is not an object; reporting not measured');
  }

  if (entryBytes === null) {
    return deepFreeze({
      measured: false, entryBytes: null, capBytes, countCap,
      fullStackBytes: null, safeDepth: null, depthLoss: null, countBinds: null, bindingCap: null,
      actual: null, fillRatio: null, headroomBytes: null, severity: 'ok', basis,
      detail: 'not measured (no project and no caller-provided snapshot bytes)',
      warnings
    });
  }

  // The curves (inline - safeUndoDepth's math, kept total so the not-measured
  // path above stays cheap).
  const singleExceeds = entryBytes > capBytes;
  const safeDepth = singleExceeds ? 1 : Math.max(1, Math.min(countCap, Math.floor(capBytes / entryBytes)));
  const countBinds = !singleExceeds && entryBytes * countCap <= capBytes;
  const bindingCap = singleExceeds ? 'single-entry-exceeds-cap' : (countBinds ? 'count' : 'bytes');
  const fullStackBytes = entryBytes * countCap;

  // Current stack state (the caller's knowledge - store.js keeps historyBytes
  // module-private, so S87-B passes what it has: its own push counter x
  // observed entry size, or entrySizes). total = SUM of entries when given.
  let actual = null;
  const h = isObj(i.history) ? i.history : null;
  if (i.history !== undefined && i.history !== null && !h) warn('history is not an object; projection-only report');
  if (h) {
    let aBytes = null;
    let aCount = null;
    if (Array.isArray(h.entrySizes)) {
      let sum = 0;
      let junk = 0;
      for (const s of h.entrySizes) {
        const n = num(s);
        if (n === null || n < 0) junk++;
        else sum += n;
      }
      if (junk) warn(`history.entrySizes carries ${junk} junk entr${junk === 1 ? 'y' : 'ies'} (skipped; the sum covers the finite non-negative ones)`);
      aBytes = Math.floor(sum);
      aCount = h.entrySizes.length - junk;
    } else {
      const b = num(h.bytes);
      const c = intAtLeast(h.count, 1);
      if (h.bytes !== undefined && h.bytes !== null && b === null) warn('history.bytes is not a finite number; ignored');
      if (h.count !== undefined && h.count !== null && c === null) warn('history.count is not a positive integer; ignored');
      if (b !== null && b >= 0) aBytes = Math.floor(b);
      if (c !== null) aCount = c;
    }
    if (aBytes !== null || aCount !== null) {
      actual = { count: aCount, bytes: aBytes };
    }
  }

  const stackBytes = actual && actual.bytes !== null ? actual.bytes : fullStackBytes;
  const fillRatio = stackBytes / capBytes;
  const headroomBytes = capBytes - stackBytes;

  // Severity (documented bands - see the header):
  //  - a single entry over the cap -> critical (depth forced to 1);
  //  - depth erosion (safeDepth < countCap): fraction bands 0.8 watch /
  //    0.5 warn / below critical (the S51 incident: 20/60 -> critical);
  //  - actual fill ratio (only when the caller reports current bytes):
  //    >= 1.0 critical (active trimming) / >= 0.9 warn (the next push erodes) /
  //    >= 0.75 watch. Projection-only reports never escalate on ratio.
  let severity = 'ok';
  const depthFraction = safeDepth / countCap;
  if (singleExceeds) severity = 'critical';
  else if (depthFraction < MEMORYGUARD_THRESHOLDS.DEPTH_WATCH_FRACTION) {
    severity = depthFraction >= MEMORYGUARD_THRESHOLDS.DEPTH_WARN_FRACTION ? 'warn' : 'critical';
  }
  if (actual && actual.bytes !== null) {
    if (fillRatio >= MEMORYGUARD_THRESHOLDS.FILL_CRITICAL_RATIO) severity = worstSeverity(severity, 'critical');
    else if (fillRatio >= MEMORYGUARD_THRESHOLDS.FILL_WARN_RATIO) severity = worstSeverity(severity, 'warn');
    else if (fillRatio >= MEMORYGUARD_THRESHOLDS.FILL_WATCH_RATIO) severity = worstSeverity(severity, 'watch');
  }

  const mb = (n) => (n / (1024 * 1024)).toFixed(2);
  const detail = singleExceeds
    ? `a single snapshot (${mb(entryBytes)} MB) exceeds the ${mb(capBytes)} MB cap: the store keeps exactly 1 entry (the length > 1 guard)`
    : countBinds
      ? `the count cap binds: ${countCap} x ${mb(entryBytes)} MB = ${mb(fullStackBytes)} MB <= the ${mb(capBytes)} MB cap (the S35 promise is intact)`
      : `the byte cap binds: depth erodes to ${safeDepth} of ${countCap} steps (floor(${mb(capBytes)} MB / ${mb(entryBytes)} MB)) - the S51 incident shape`;

  return deepFreeze({
    measured: true,
    entryBytes, basis, capBytes, countCap,
    fullStackBytes, safeDepth, depthLoss: countCap - safeDepth, countBinds, bindingCap,
    actual, fillRatio, headroomBytes,
    severity, detail, warnings
  });
}

// ---------------------------------------------------------------------------
// 5. recommendation predicates (DATA ONLY - the engine never trims anything;
//    the S87-B GUI owns user actions, e.g. clear-undo-history with an in-app
//    confirm). Closed id set; every item carries severity + the honest basis.
// ---------------------------------------------------------------------------

export const MEMORYGUARD_RECOMMENDATION_IDS = Object.freeze([
  'undo-depth-eroded',      // the byte cap erodes the undo promise -> clear undo history (user-confirmed) / accept the reduced depth
  'history-cap-binding',    // the byte cap is trimming RIGHT NOW -> trim history depth
  'word-timings-heavy',     // reduce word-timings on the heaviest cues
  'autosave-payload-large', // review project size (saves/autosaves/snapshots all scale with it)
  'library-files-large',    // trim the named library files
  'session-prefs-large'     // review session prefs (macros/batch artifacts)
]);

export function memoryGuardRecommendations(history, signals) {
  const recs = [];
  const h = isObj(history) ? history : {};
  if (h.measured) {
    if (h.depthLoss > 0) {
      recs.push({
        id: 'undo-depth-eroded',
        severity: h.severity,
        action: 'clear-undo-history',
        suggestedDepth: h.safeDepth,
        basis: 'estimated',
        detail: `the ${((h.capBytes ?? HISTORY_BYTE_CAP) / (1024 * 1024)).toFixed(0)} MB byte cap binds at ${h.safeDepth} of ${h.countCap} steps - clearing undo history frees the stack (the GUI owns the confirm; the engine never trims silently)`
      });
    } else if (h.actual && h.actual.bytes !== null && h.fillRatio >= MEMORYGUARD_THRESHOLDS.FILL_CRITICAL_RATIO) {
      recs.push({
        id: 'history-cap-binding',
        severity: 'critical',
        action: 'trim-history-depth',
        suggestedDepth: h.entryBytes > 0 ? Math.max(1, Math.floor(h.capBytes / h.entryBytes)) : h.countCap,
        basis: 'estimated',
        detail: 'the byte cap is actively trimming: the current stack is over the cap and every new edit shifts the oldest step out'
      });
    }
  }
  for (const s of Array.isArray(signals) ? signals : []) {
    if (!isObj(s) || s.severity === 'ok') continue;
    if (s.id === 'word-timings') {
      recs.push({
        id: 'word-timings-heavy',
        severity: s.severity,
        action: 'reduce-word-timings',
        cueIds: Array.isArray(s.heaviestCues) ? s.heaviestCues.map((c) => c.id).filter((id) => id !== null) : [],
        basis: 'estimated',
        detail: `the word-timings layer is ${s.severity === 'critical' ? 'critical' : s.severity === 'warn' ? 'heavy' : 'growing'} (${((s.bytes ?? 0) / (1024 * 1024)).toFixed(2)} MB in the snapshot unit) - the S51 inflation path: word atoms ride every history snapshot`
      });
    } else if (s.id === 'autosave' && SEVERITY_RANK[s.severity] >= SEVERITY_RANK.warn) {
      recs.push({
        id: 'autosave-payload-large',
        severity: s.severity,
        action: 'review-project-size',
        basis: 'estimated',
        detail: `the autosave payload is ${((s.bytes ?? 0) / (1024 * 1024)).toFixed(2)} MB - saves, autosaves and history snapshots all scale with the project`
      });
    } else if (s.id === 'libraries' && SEVERITY_RANK[s.severity] >= SEVERITY_RANK.warn) {
      const hot = (Array.isArray(s.perLibrary) ? s.perLibrary : []).filter((l) => SEVERITY_RANK[l.severity] >= SEVERITY_RANK.warn).map((l) => l.kind);
      recs.push({
        id: 'library-files-large',
        severity: s.severity,
        action: 'trim-library',
        libraryKinds: hot,
        basis: 'estimated',
        detail: `library file(s) ${hot.join(', ') || '(see per-library rows)'} are past the structural bar - they load whole at launch and rewrite whole on every save`
      });
    } else if (s.id === 'artifacts' && SEVERITY_RANK[s.severity] >= SEVERITY_RANK.warn) {
      recs.push({
        id: 'session-prefs-large',
        severity: s.severity,
        action: 'review-session-prefs',
        basis: 'estimated',
        detail: `session artifacts total ${((s.bytes ?? 0) / 1024).toFixed(0)} KB - ui-prefs rewrites whole on every prefs write`
      });
    }
  }
  return deepFreeze(recs);
}

// ---------------------------------------------------------------------------
// 6. the composed report
// ---------------------------------------------------------------------------

// memoryGuardReport(input, opts) -> the one pure composition:
//   input  { project?, snapshotBytes?, history?: {count?, bytes?, entrySizes?},
//            autosaveBytes?, libraries?, cues?, wordTimings?: {cueCount,
//            wordsPerCue?, avgWordChars?}, artifacts?: {macros?, batchRows?,
//            exportQueueBytes?}, targetDepth? }
//   opts   { capBytes?, countCap? }   (junk degrades to the mirrors + warning)
// Never throws on junk (every bad field -> warnings channel + not-measured).
// Output sections in a FIXED order so the S87-B render is deterministic.
export function memoryGuardReport(input, opts = {}) {
  const { warnings, warn } = makeWarnings();
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; mirror caps used');
  const capBytes = (num(o.capBytes) !== null && num(o.capBytes) > 0) ? num(o.capBytes) : HISTORY_BYTE_CAP;
  const countCap = (intAtLeast(o.countCap, 1) !== null) ? intAtLeast(o.countCap, 1) : HISTORY_COUNT_CAP;
  const i = isObj(input) ? input : {};
  if (!isObj(input)) warn('input is not an object; every section reports not measured');

  // Each section resolves its own inputs from the SAME input object (the
  // history budget reads project/snapshotBytes/history; autosaveSignal reads
  // project/autosaveBytes; ...), so the sections stay independently callable.
  const history = historyBudget(i, { capBytes, countCap });
  // historyBudget pushes its own warnings; hoist them into the report register.
  for (const w of history.warnings) warn(w);

  const autosave = autosaveSignal(i, o);
  const libraries = librarySignal(i.libraries, o);
  // Word-timings read the cue list: the caller's explicit input.cues wins;
  // otherwise the project's OWN subtitle list is the source (the S51
  // inflation path rides the project JSON, so the report derives it rather
  // than making S87-B hand the same data twice).
  let wtInput = i;
  if (!Array.isArray(i.cues) && isObj(i.project) && Array.isArray(i.project.subtitles)) {
    wtInput = { ...i, cues: i.project.subtitles };
  }
  const wordTimings = wordTimingsSignal(wtInput, { ...o, snapshotBytes: history.measured ? history.entryBytes : num(i.snapshotBytes) });
  const artifacts = artifactsSignal(i.artifacts, o);
  for (const s of [autosave, libraries, wordTimings, artifacts]) {
    for (const w of s.warnings) warn(w);
  }

  const retentionCeiling = (i.targetDepth !== undefined && i.targetDepth !== null)
    ? (() => {
        try {
          return projectSizeCeiling(i.targetDepth, { capBytes, countCap });
        } catch (e) {
          warn(`retention ceiling refused (${e instanceof Error ? e.message : String(e)})`);
          return null;
        }
      })()
    : null;
  let curve = null;
  try {
    curve = retentionCurvePoints({ capBytes, countCap });
  } catch (e) {
    warn(`retention curve refused (${e instanceof Error ? e.message : String(e)})`);
  }

  const signals = deepFreeze([autosave, libraries, wordTimings, artifacts]); // FIXED order
  const recommendations = memoryGuardRecommendations(history, signals);
  const severity = worstSeverity(
    history.measured ? history.severity : 'ok',
    ...signals.map((s) => s.severity)
  );

  return deepFreeze({
    version: MEMORYGUARD_VERSION,
    severity,
    caps: Object.freeze({ countCap, capBytes }),
    history: (() => { const { warnings: _w, ...rest } = history; return rest; })(),
    retention: Object.freeze({
      safeDepth: history.measured ? history.safeDepth : null,
      ceiling: retentionCeiling,
      curve,
      note: 'curve shape: total = depth x entryBytes is LINEAR in entry size (the S51 data: 5.32x entry -> 5.32x total); depth(entryBytes) = min(countCap, floor(cap/entryBytes))'
    }),
    signals,
    recommendations,
    warnings
  });
}