// scriptapi.js - Sprint 95-A (task-156): the declarative SCRIPT engine.
// Phase 12 "Extensibility" (docs/product/ROADMAP-S93-100.md §Sprint 95;
// research N55: scripting depth is the editor-power signal; N56: template +
// data batch is how creators scale - hundreds of videos from a reusable
// template + CSV).
//
// A SCRIPT is NovaCut's own scripting layer - the app's answer to a "scripting
// API" WITHOUT ever carrying code: a pure-JSON description of macro
// operations.
//   { name, version, steps: [ { op, params } ],
//     dataLoop?: { source: [rowObject, ...], perRow: [ { op, params } ] } }
//   - steps: op descriptors against the macro op registry; params are typed
//     literals per the op's param class, or - inside dataLoop.perRow only -
//     row-field markers { $row: "fieldName" } that bind at unroll time.
//   - dataLoop: the P7 batch-from-data spine (N56). source carries inline
//     row objects (the S96-B GUI also feeds externally parsed CSV rows at
//     unroll time - unrollLoop(script, rows) lets an explicit rows array win);
//     perRow is the per-row step template.
//
// ------------------------- WHAT THIS ENGINE OWNS -----------------------------
//   1. The script model + normalization (normalizeScript/validateScript):
//      canonical shape, junk-tolerant warnings channel, typed per-op param
//      checks with precise reasons, unknown ops refused.
//   2. Script library serialization (serializeScriptLibrary/
//      deserializeScriptLibrary): the { format, version, scripts } envelope,
//      ALL-OR-NOTHING, BOM-tolerant reads (the textpresets.js/texttemplates.js
//      library precedent).
//   3. dataLoop composition (unrollLoop): deterministic pure unrolling of
//      rows x perRow steps into a flat op list, bounded by documented caps
//      consistent with the P7 batch surface (batch.js BATCH_LIMITS).
//   4. Composition helpers (scriptFromRecording/mergeScripts/scriptSummary):
//      the recording->script bridge, script merging, and the GUI preview
//      summary.
// The engine NEVER executes anything: it shapes data. Execution stays in the
// existing macro runner/store paths (see the S96-B consumer contract below).
//
// ------------------- MACRO.JS COMPOSITION DECISION: MIRROR -------------------
// macro.js (READ-ONLY) is the op registry's home: REG (private) + OP_NAMES +
// the record/replay surface. DECISION: MIRROR the op names + typing table
// here; do NOT import macro.js. Why:
//   * macro.js's top-level imports are store.js (the central MUTABLE project
//     state module) + util.js. The headless import happens to work today
//     (store.js's global-object refs sit behind typeof guards inside functions), but
//     a declarative model engine must not transitively bind the app's state
//     graph (store.js + validate/presets/keyframes/color/multicam/feedback/
//     mediaorg/autocut/subtitles/audiochain...) - any future top-level DOM/state
//     binding anywhere in that graph would break the pure engine's import.
//   * The typing table has to be derived from REG's validate functions
//     ANYWAY: REG is not exported, so even an import would yield only
//     OP_NAMES - the param shapes are mirror-or-nothing.
//   * House precedent: batch.js MIRRORS the templates.js build() opts and the
//     recipes.js props patch fields ("templates.js is read-only and exports no
//     field list; templates.test.mjs-style byte-stability keeps the mirror
//     honest"), and lanemodel.js mirrors timeline.js constants with source
//     pins. Same stance here.
// DRIFT PROTECTION: tests/scriptapi.test.mjs pins the mirror with SOURCE
// REGEX against macro.js - the REG key list vs OP_NAMES, and every op's
// required/optional param list vs its keyError(...) call site (the
// timeline-lod.test.mjs source-pin precedent). The enum lists are NOT
// mirrored: TRANSITION_LIST + FIT_IDS are IMPORTED from util.js (the
// dependency-free leaf enum module - batch.js imports FIT_IDS from it the
// same way), so they cannot drift by construction.
//
// ------------------------ TYPING TABLE (SCRIPT_OP_SPECS) ---------------------
// Derived from macro.js's REG validate functions (READ-ONLY source of truth).
// Each op's accepted params, mirrored exactly (param names, types, ranges,
// enums; macro's reason strings are mirrored too):
//   addTrack                  kind: "video"|"audio"
//   removeTrack               trackId: string
//   addClipToTrack            trackId: string, mediaId: string, start: number >= 0
//   setClipProp               clipId: string, key: enum (below), value: typed by key:
//                             numeric  speed > 0, start >= 0, duration > 0, inPoint >= 0,
//                                      volume/opacity/fadeIn/fadeOut: finite number
//                             transform.x/y/scale/rotation: finite number
//                             muted: boolean, keyframes: array,
//                             title/chroma/color: plain object
//   setClipDuration           clipId: string, duration: number > 0
//   setClipInPoint            clipId: string, inPoint: number >= 0
//   setTransition             clipId: string, patch: partial object
//                             { type?: TRANSITION_LIST member, duration?: number > 0 }
//   moveClip                  clipId: string, newStart: number >= 0,
//                             trackId?: string
//   splitClip                 clipId: string, t: number >= 0
//   deleteClip                clipId: string
//   duplicateClip             clipId: string
//   clearTrack                trackId: string
//   setTrackProp              trackId: string, key: "muted"|"locked"|"visible" (boolean)
//                             | "name" (string 1..120) | "height" (number > 0), value
//   setClipFit                clipId: string, fit: FIT_IDS member
//   replaceSegmentWithAudio   clipId: string, segStart: number >= 0,
//                             segEnd: number > segStart, mediaId: string,
//                             opts?: { overdubTrackName?: string }
// The scripts layer is STRICTER than macro replay in two documented places
// (both safe-direction): undefined-valued params are refused (macro would
// silently tolerate some; undefined cannot survive the JSON library
// round-trip), and object-valued params must be JSON-plain (a nested function
// is CODE - the safe-subset policy below refuses it even where the macro
// validator's surface check would pass it).
//
// ------------------------- CAPS + P7 CONSISTENCY -----------------------------
// SCRIPT_LIMITS, against batch.js BATCH_LIMITS (the P7 precedent):
//   name: 120            - MACRO_NAME_MAX parity (macro.js recording-name cap)
//   steps: 2000          - per step list (top-level steps / dataLoop.perRow).
//                          JUDGMENT: no house per-list cap precedent (macro
//                          replay is uncapped); 2000 keeps authored scripts
//                          sane and the unroll arithmetic bounded.
//   rows: 5000           - MAX_LOOP_ROWS, batch.js BATCH_LIMITS.rows parity
//                          (truncation warning, batch.js pattern).
//   unrolled: 10000      - MAX_LOOP_STEPS, hard cap on the unrolled output.
//                          JUDGMENT: bounds replay work; truncation keeps
//                          COMPLETE row groups only (deterministic).
//   warnings: 100        - batch.js BATCH_LIMITS.warnings parity, the same
//                          keep-first-N-1 + suppressed-summary pattern.
//   libraryScripts: 500  - JUDGMENT: a library is a curated collection, not a
//                          data dump; scale belongs to dataLoop.
//
// ------------------------- SAFE-SUBSET POLICY --------------------------------
// Scripts DESCRIBE ops - they NEVER carry code, expressions, or remote
// references:
//   * No executable content anywhere: function/symbol values are refused at
//     every layer (type checks + the JSON-plain clone). There is no eval, no
//     Function construction, no dynamic import in this module (pinned in
//     tests). Strings are inert data - nothing is ever interpreted.
//   * Closed vocabularies: every param name is whitelisted per op and every
//     enum is closed (OP_NAMES mirror, TRANSITION_LIST, FIT_IDS, the setClipProp
//     /setTrackProp key whitelists), so NO op param can carry a URL or any
//     other remote/executable reference.
//   * Prototype-pollution stance: "__proto__"/"constructor"/"prototype" keys
//     are refused in params, object values, and row fields; canonical objects
//     are built key by key (the textpresets.js stance).
//   * Row-field markers { $row: "field" } bind DATA (row values are fully
//     type-checked at bind time) - they are not expressions.
// WHY: the S96-B GUI runs scripts through the EXISTING macro runner/store
// paths only (macro.replay / defineMacro / the recorder UI). The script layer
// adds no new execution surface - it can only ever produce the same JSON
// op-lists a recorded macro produces, validated by the same registry.
//
// ------------------------ S96-B CONSUMER CONTRACT ----------------------------
//   * Authoring from recording: scriptFromRecording(recordingOps() |
//     stopRecording().ops) -> { ok, steps, warnings }. Recorded ops
//     { op, params, created? } map to steps { op, params }; `created` is
//     STRIPPED by the bridge (it is record-time capture state, not authorable
//     content - replay re-binds via its bind table / opts.idMap).
//   * Running: unrollLoop(script, rows) -> { ok, steps, ... } - the flat step
//     list (preamble steps once, then rows x perRow steps with row fields
//     bound) is a macro op-list shape (minus `created`): the GUI feeds it to
//     the existing macro runner (defineMacro/replay literal mode) and the P7
//     batch surface's rows enter here (the documented seam: GUI glue converts
//     parseCsv output to row objects, or passes its own data; execution stays
//     in the existing batch machinery).
//   * Persistence: the GUI stores serializeScriptLibrary output at
//     <userData>/scripts.json (the library-file precedent); the engine only
//     produces/consumes the TEXT - no fs here.
//   * Preview: scriptSummary(script).summary is the pure human-readable
//     preview-row data (counts + text).
//
// ------------------------- ERROR POLICY + PURITY -----------------------------
//   * Model surface (normalizeScript/validateScript/unrollLoop/
//     scriptFromRecording/mergeScripts/scriptSummary) NEVER throws: junk
//     degrades through the warnings channel with precise, index-addressed
//     reasons; loud refusals (invalid script/library shape) come back as
//     { ok: false } with the reason in warnings.
//   * Persistence surface (serializeScriptLibrary/deserializeScriptLibrary)
//     THROWS on junk - ALL-OR-NOTHING (the textpresets.js precedent): one bad
//     entry, one repair-worthy entry, or one duplicate name refuses the WHOLE
//     library. Name is the library key (case-sensitive, trimmed) - scripts
//     carry no id (a pure engine cannot mint uids; the name IS the identity).
//   * Library entries must be library-CLEAN: an entry that normalizes with ANY
//     warning (a repair or a dropped step) is refused - the persistence
//     surface never launders dirty data (documented judgment; canonical
//     scripts normalize warning-free, so round-trips are clean).
//   * Pure ESM: no DOM, no node built-ins, no fs, no Date.now(), no
//     Math.random(), no uid(). Frozen inputs are never mutated; outputs are
//     deep-frozen; identical inputs yield deep-equal outputs. The only import
//     is util.js (TRANSITION_LIST + FIT_IDS - the batch.js precedent).

import { TRANSITION_LIST, FIT_IDS } from './util.js';

export const SCRIPT_VERSION = 1;
export const SCRIPT_NAME_MAX = 120; // MACRO_NAME_MAX parity (macro.js)
export const SCRIPT_LIBRARY_FORMAT = 'novacut-script-library';
export const SCRIPT_LIBRARY_VERSION = 1;

export const SCRIPT_LIMITS = Object.freeze({
  name: SCRIPT_NAME_MAX,
  steps: 2000,        // per step list (judgment - see header)
  rows: 5000,         // MAX_LOOP_ROWS - batch.js BATCH_LIMITS.rows parity
  unrolled: 10000,    // MAX_LOOP_STEPS - unrolled-output hard cap (judgment)
  warnings: 100,      // batch.js BATCH_LIMITS.warnings parity
  libraryScripts: 500 // judgment - curated collections, not data dumps
});

// Row-field marker: a plain object with EXACTLY one own key $row whose value
// is a non-empty string field name. Valid in ANY top-level param slot of a
// dataLoop.perRow step only; the row's value is fully type-checked at bind
// time. Markers nested inside object values (patch.type, title.*, ...) are
// NOT recognized - object internals are always literal data.
export const ROW_FIELD_MARKER = '$row';

// ------------------------------ helpers -------------------------------------
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isBool = (v) => typeof v === 'boolean';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const show = (v) => JSON.stringify(v);
const describe = (v) => (v === null ? 'null' : Array.isArray(v) ? 'an array' : typeof v);

const DANGEROUS_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);

function deepFreeze(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

// Warning cap (batch.js capWarnings pattern, SCRIPT_LIMITS.warnings parity):
// keep the first max-1, summarize the rest. Deterministic.
function capWarnings(warnings) {
  const max = SCRIPT_LIMITS.warnings;
  if (warnings.length <= max) return warnings;
  const suppressed = warnings.length - (max - 1);
  warnings.length = max - 1;
  warnings.push(`... and ${suppressed} more warning(s) suppressed (cap ${max})`);
  return warnings;
}

function isRowMarker(v) {
  return isObj(v) && Object.keys(v).length === 1
    && Object.hasOwn(v, ROW_FIELD_MARKER) && isStr(v[ROW_FIELD_MARKER]);
}

// JSON-plain clone (the safe-subset stance): strings, finite numbers,
// booleans, null, arrays, plain objects - and NOTHING else (functions are
// code; undefined/NaN/Infinity/Date/... are not serializable script data).
// Dangerous keys are refused, not preserved (prototype-pollution stance).
function cloneJsonSafe(v, path) {
  if (typeof v === 'string') return { ok: true, value: v };
  if (typeof v === 'boolean') return { ok: true, value: v };
  if (v === null) return { ok: true, value: null };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) {
      return { ok: false, err: `${path}: numbers must be finite (NaN/Infinity are not script data)` };
    }
    return { ok: true, value: v };
  }
  if (Array.isArray(v)) {
    const out = [];
    for (let i = 0; i < v.length; i++) {
      const c = cloneJsonSafe(v[i], `${path}[${i}]`);
      if (!c.ok) return c;
      out.push(c.value);
    }
    return { ok: true, value: out };
  }
  if (isObj(v)) {
    for (const k of Object.keys(v)) {
      if (DANGEROUS_KEYS.includes(k)) {
        return { ok: false, err: `${path}: key "${k}" is refused (prototype-pollution stance - scripts carry data, never prototypes)` };
      }
    }
    const out = {};
    for (const k of Object.keys(v)) {
      const c = cloneJsonSafe(v[k], `${path}.${k}`);
      if (!c.ok) return c;
      out[k] = c.value;
    }
    return { ok: true, value: out };
  }
  return {
    ok: false,
    err: `${path}: value is not JSON-plain data (strings, finite numbers, booleans, null, arrays, plain objects only - no code, ever)`
  };
}

// --------------------- the mirrored op-name list -----------------------------
// MIRROR of macro.js OP_NAMES (Object.keys(REG)) - see the header's
// composition-decision section; pinned by source regex in
// tests/scriptapi.test.mjs.
export const OP_NAMES = Object.freeze([
  'addTrack', 'removeTrack', 'addClipToTrack', 'setClipProp', 'setClipDuration',
  'setClipInPoint', 'setTransition', 'moveClip', 'splitClip', 'deleteClip',
  'duplicateClip', 'clearTrack', 'setTrackProp', 'setClipFit', 'replaceSegmentWithAudio'
]);

// ------------------------- the typing table ----------------------------------
// SCRIPT_OP_SPECS: per op, the required/optional param lists (pinned against
// macro.js keyError call sites) + the param type specs (the GUI's step-editor
// vocabulary + the documentation of each op's accepted params). The value
// validators below enforce the exact rules + macro-compatible reasons; this
// table is the data-shaped mirror of the same rules.
const strSpec = Object.freeze({ type: 'string' });
const boolSpec = Object.freeze({ type: 'boolean' });
const arrSpec = Object.freeze({ type: 'array' });
const objSpec = Object.freeze({ type: 'object' });
const numMin0 = Object.freeze({ type: 'number', min: 0 });
const numGt0 = Object.freeze({ type: 'number', exclusiveMin: 0 });

const CLIP_PROP_NUMERIC_KEYS = Object.freeze([
  'speed', 'start', 'duration', 'inPoint', 'volume', 'opacity', 'fadeIn', 'fadeOut'
]);
const CLIP_PROP_TRANSFORM_KEYS = Object.freeze([
  'transform.x', 'transform.y', 'transform.scale', 'transform.rotation'
]);
const CLIP_PROP_OBJECT_KEYS = Object.freeze(['title', 'chroma', 'color']);
const TRACK_PROP_BOOL_KEYS = Object.freeze(['muted', 'locked', 'visible']);

export const SCRIPT_OP_SPECS = Object.freeze({
  addTrack: {
    required: Object.freeze(['kind']), optional: Object.freeze([]),
    params: Object.freeze({ kind: Object.freeze({ type: 'enum', values: Object.freeze(['video', 'audio']) }) })
  },
  removeTrack: {
    required: Object.freeze(['trackId']), optional: Object.freeze([]),
    params: Object.freeze({ trackId: strSpec })
  },
  addClipToTrack: {
    required: Object.freeze(['trackId', 'mediaId', 'start']), optional: Object.freeze([]),
    params: Object.freeze({ trackId: strSpec, mediaId: strSpec, start: numMin0 })
  },
  setClipProp: {
    required: Object.freeze(['clipId', 'key', 'value']), optional: Object.freeze([]),
    params: Object.freeze({
      clipId: strSpec,
      key: Object.freeze({ type: 'enum', values: Object.freeze([...CLIP_PROP_NUMERIC_KEYS, ...CLIP_PROP_TRANSFORM_KEYS, 'muted', 'keyframes', ...CLIP_PROP_OBJECT_KEYS]) }),
      value: Object.freeze({ type: 'byKey', keyParam: 'key', cases: Object.freeze({
        speed: numGt0, start: numMin0, duration: numGt0, inPoint: numMin0,
        volume: Object.freeze({ type: 'number' }), opacity: Object.freeze({ type: 'number' }),
        fadeIn: Object.freeze({ type: 'number' }), fadeOut: Object.freeze({ type: 'number' }),
        'transform.x': Object.freeze({ type: 'number' }), 'transform.y': Object.freeze({ type: 'number' }),
        'transform.scale': Object.freeze({ type: 'number' }), 'transform.rotation': Object.freeze({ type: 'number' }),
        muted: boolSpec, keyframes: arrSpec, title: objSpec, chroma: objSpec, color: objSpec
      }) })
    })
  },
  setClipDuration: {
    required: Object.freeze(['clipId', 'duration']), optional: Object.freeze([]),
    params: Object.freeze({ clipId: strSpec, duration: numGt0 })
  },
  setClipInPoint: {
    required: Object.freeze(['clipId', 'inPoint']), optional: Object.freeze([]),
    params: Object.freeze({ clipId: strSpec, inPoint: numMin0 })
  },
  setTransition: {
    required: Object.freeze(['clipId', 'patch']), optional: Object.freeze([]),
    params: Object.freeze({
      clipId: strSpec,
      patch: Object.freeze({
        type: 'patch',
        slots: Object.freeze({
          type: Object.freeze({ type: 'enum', values: Object.freeze([...TRANSITION_LIST]) }),
          duration: numGt0
        })
      })
    })
  },
  moveClip: {
    required: Object.freeze(['clipId', 'newStart']), optional: Object.freeze(['trackId']),
    params: Object.freeze({ clipId: strSpec, newStart: numMin0, trackId: strSpec })
  },
  splitClip: {
    required: Object.freeze(['clipId', 't']), optional: Object.freeze([]),
    params: Object.freeze({ clipId: strSpec, t: numMin0 })
  },
  deleteClip: {
    required: Object.freeze(['clipId']), optional: Object.freeze([]),
    params: Object.freeze({ clipId: strSpec })
  },
  duplicateClip: {
    required: Object.freeze(['clipId']), optional: Object.freeze([]),
    params: Object.freeze({ clipId: strSpec })
  },
  clearTrack: {
    required: Object.freeze(['trackId']), optional: Object.freeze([]),
    params: Object.freeze({ trackId: strSpec })
  },
  setTrackProp: {
    required: Object.freeze(['trackId', 'key', 'value']), optional: Object.freeze([]),
    params: Object.freeze({
      trackId: strSpec,
      key: Object.freeze({ type: 'enum', values: Object.freeze([...TRACK_PROP_BOOL_KEYS, 'name', 'height']) }),
      value: Object.freeze({
        type: 'byKey', keyParam: 'key', cases: Object.freeze({
          muted: boolSpec, locked: boolSpec, visible: boolSpec,
          name: Object.freeze({ type: 'string', max: SCRIPT_NAME_MAX }),
          height: numGt0
        })
      })
    })
  },
  setClipFit: {
    required: Object.freeze(['clipId', 'fit']), optional: Object.freeze([]),
    params: Object.freeze({ clipId: strSpec, fit: Object.freeze({ type: 'enum', values: Object.freeze([...FIT_IDS]) }) })
  },
  replaceSegmentWithAudio: {
    required: Object.freeze(['clipId', 'segStart', 'segEnd', 'mediaId']),
    optional: Object.freeze(['opts']),
    params: Object.freeze({
      clipId: strSpec, segStart: numMin0,
      segEnd: Object.freeze({ type: 'number', gtParam: 'segStart' }),
      mediaId: strSpec,
      opts: Object.freeze({ type: 'patch', slots: Object.freeze({ overdubTrackName: Object.freeze({ type: 'string' }) }) })
    })
  }
});

// ------------------- value validators (macro.js mirror) ----------------------
// Hand-written mirrors of macro.js's REG validate functions - the reason
// strings match macro's vocabulary (the scripts layer prefixes the position).
// `allow` = row-field markers are deferred (dataLoop.perRow context).
// The setClipProp/setTrackProp key whitelists + numeric predicates mirror
// CLIP_PROP_NUMERIC / CLIP_PROP_TRANSFORM / CLIP_PROP_OBJECT / TRACK_PROP_BOOL.
const CLIP_PROP_NUMERIC = Object.freeze({
  speed: (v) => v > 0,          // R10: 0/negative hangs the exporter
  start: (v) => v >= 0,
  duration: (v) => v > 0,
  inPoint: (v) => v >= 0,
  volume: () => true,
  opacity: () => true,
  fadeIn: () => true,
  fadeOut: () => true
});
const mSkip = (v, allow) => allow && isRowMarker(v);

const VALUE_VALIDATORS = Object.freeze({
  addTrack(p, allow) {
    if (mSkip(p.kind, allow)) return null;
    if (p.kind !== 'video' && p.kind !== 'audio') {
      return `kind must be "video" or "audio" (got "${String(p.kind).slice(0, 24)}")`;
    }
    return null;
  },
  removeTrack(p, allow) {
    if (mSkip(p.trackId, allow)) return null;
    return isStr(p.trackId) ? null : 'trackId must be a non-empty string';
  },
  addClipToTrack(p, allow) {
    if (!mSkip(p.trackId, allow) && !isStr(p.trackId)) return 'trackId must be a non-empty string';
    if (!mSkip(p.mediaId, allow) && !isStr(p.mediaId)) return 'mediaId must be a non-empty string';
    if (!mSkip(p.start, allow) && (!isNum(p.start) || p.start < 0)) return 'start must be a finite number >= 0';
    return null;
  },
  setClipProp(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    if (mSkip(p.key, allow)) return null; // value typing deferred with the key
    if (typeof p.key !== 'string') return 'key must be a string';
    const k = p.key;
    if (Object.hasOwn(CLIP_PROP_NUMERIC, k)) {
      if (mSkip(p.value, allow)) return null;
      if (!isNum(p.value)) return `value for "${k}" must be a finite number`;
      if (!CLIP_PROP_NUMERIC[k](p.value)) {
        return `value for "${k}" must satisfy ${k === 'speed' ? '> 0' : (k === 'duration' ? '> 0' : '>= 0')}`;
      }
      return null;
    }
    if (CLIP_PROP_TRANSFORM_KEYS.includes(k)) {
      if (mSkip(p.value, allow)) return null;
      return isNum(p.value) ? null : `value for "${k}" must be a finite number`;
    }
    if (k === 'muted') {
      if (mSkip(p.value, allow)) return null;
      return isBool(p.value) ? null : 'value for "muted" must be a boolean';
    }
    if (k === 'keyframes') {
      if (mSkip(p.value, allow)) return null;
      return Array.isArray(p.value) ? null : 'value for "keyframes" must be an array';
    }
    if (CLIP_PROP_OBJECT_KEYS.includes(k)) {
      if (mSkip(p.value, allow)) return null;
      return isObj(p.value) ? null : `value for "${k}" must be a plain object`;
    }
    return `key "${String(k).slice(0, 40)}" is not recordable (allowed: ${CLIP_PROP_NUMERIC_KEYS.join(', ')}, ${CLIP_PROP_TRANSFORM_KEYS.join(', ')}, muted, keyframes, ${CLIP_PROP_OBJECT_KEYS.join(', ')})`;
  },
  setClipDuration(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    if (!mSkip(p.duration, allow) && (!isNum(p.duration) || p.duration <= 0)) return 'duration must be a finite number > 0';
    return null;
  },
  setClipInPoint(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    if (!mSkip(p.inPoint, allow) && (!isNum(p.inPoint) || p.inPoint < 0)) return 'inPoint must be a finite number >= 0';
    return null;
  },
  setTransition(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    if (mSkip(p.patch, allow)) return null;
    if (!isObj(p.patch)) return 'patch must be a plain object';
    for (const k of Object.keys(p.patch)) {
      if (k !== 'type' && k !== 'duration') return `unknown patch key "${k}" (allowed: type, duration)`;
    }
    if (p.patch.type !== undefined && !TRANSITION_LIST.includes(p.patch.type)) {
      return `patch.type "${String(p.patch.type).slice(0, 40)}" is not a known transition`;
    }
    if (p.patch.duration !== undefined && (!isNum(p.patch.duration) || p.patch.duration <= 0)) {
      return 'patch.duration must be a finite number > 0';
    }
    return null;
  },
  moveClip(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    if (!mSkip(p.newStart, allow) && (!isNum(p.newStart) || p.newStart < 0)) return 'newStart must be a finite number >= 0';
    if (Object.hasOwn(p, 'trackId') && !mSkip(p.trackId, allow) && !isStr(p.trackId)) {
      return 'trackId must be a non-empty string when present';
    }
    return null;
  },
  splitClip(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    if (!mSkip(p.t, allow) && (!isNum(p.t) || p.t < 0)) return 't must be a finite number >= 0';
    return null;
  },
  deleteClip(p, allow) {
    if (mSkip(p.clipId, allow)) return null;
    return isStr(p.clipId) ? null : 'clipId must be a non-empty string';
  },
  duplicateClip(p, allow) {
    if (mSkip(p.clipId, allow)) return null;
    return isStr(p.clipId) ? null : 'clipId must be a non-empty string';
  },
  clearTrack(p, allow) {
    if (mSkip(p.trackId, allow)) return null;
    return isStr(p.trackId) ? null : 'trackId must be a non-empty string';
  },
  setTrackProp(p, allow) {
    if (!mSkip(p.trackId, allow) && !isStr(p.trackId)) return 'trackId must be a non-empty string';
    if (mSkip(p.key, allow)) return null; // value typing deferred with the key
    const k = p.key;
    if (TRACK_PROP_BOOL_KEYS.includes(k)) {
      if (mSkip(p.value, allow)) return null;
      return isBool(p.value) ? null : `value for "${k}" must be a boolean`;
    }
    if (k === 'name') {
      if (mSkip(p.value, allow)) return null;
      if (typeof p.value !== 'string' || !p.value.length || p.value.length > SCRIPT_NAME_MAX) {
        return `value for "name" must be a string of 1..${SCRIPT_NAME_MAX} chars`;
      }
      return null;
    }
    if (k === 'height') {
      if (mSkip(p.value, allow)) return null;
      return isNum(p.value) && p.value > 0 ? null : 'value for "height" must be a finite number > 0';
    }
    return `key "${String(k).slice(0, 40)}" is not recordable (allowed: ${TRACK_PROP_BOOL_KEYS.join(', ')}, name, height)`;
  },
  setClipFit(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    if (mSkip(p.fit, allow)) return null;
    if (!FIT_IDS.includes(p.fit)) return `fit "${String(p.fit).slice(0, 24)}" is not a known fit mode`;
    return null;
  },
  replaceSegmentWithAudio(p, allow) {
    if (!mSkip(p.clipId, allow) && !isStr(p.clipId)) return 'clipId must be a non-empty string';
    const segStartDeferred = mSkip(p.segStart, allow);
    if (!segStartDeferred && (!isNum(p.segStart) || p.segStart < 0)) return 'segStart must be a finite number >= 0';
    const segEndDeferred = mSkip(p.segEnd, allow);
    if (!segEndDeferred) {
      if (!isNum(p.segEnd)) return 'segEnd must be a finite number > segStart';
      if (!segStartDeferred && p.segEnd <= p.segStart) return 'segEnd must be a finite number > segStart';
    }
    if (!mSkip(p.mediaId, allow) && !isStr(p.mediaId)) return 'mediaId must be a non-empty string';
    if (Object.hasOwn(p, 'opts') && !mSkip(p.opts, allow)) {
      if (!isObj(p.opts)) return 'opts must be a plain object';
      for (const k of Object.keys(p.opts)) {
        if (k !== 'overdubTrackName') return `unknown opts key "${k}" (allowed: overdubTrackName)`;
        if (typeof p.opts[k] !== 'string') return 'opts.overdubTrackName must be a string';
      }
    }
    return null;
  }
});

// Generic param gate: the key set (macro.js keyError mirror) + the row-marker
// policy + the op's value validators. Returns a reason string or null.
function validateParams(opName, p, allowRowMarkers) {
  const spec = SCRIPT_OP_SPECS[opName];
  for (const r of spec.required) {
    if (!Object.hasOwn(p, r)) return `missing required param "${r}"`;
  }
  const allowed = [...spec.required, ...spec.optional];
  for (const k of Object.keys(p)) {
    if (!allowed.includes(k)) return `unknown param "${k}" (allowed: ${allowed.join(', ')})`;
  }
  if (!allowRowMarkers) {
    for (const k of allowed) {
      if (Object.hasOwn(p, k) && isRowMarker(p[k])) {
        return `${k}: row-field references are only valid inside dataLoop.perRow steps`;
      }
    }
  }
  return VALUE_VALIDATORS[opName](p, allowRowMarkers);
}

// Step normalization: { op, params } only (macro's validateOpObject stance -
// `created` and any other key refuse the step). allowRowMarkers = perRow ctx.
function normalizeStep(raw, where, allowRowMarkers) {
  if (!isObj(raw)) return { err: `${where}: step must be an object { op, params }` };
  for (const k of Object.keys(raw)) {
    if (k === 'created') {
      return { err: `${where}: step carries "created" - a recording-time capture field, not script content (convert recorded ops with scriptFromRecording)` };
    }
    if (k !== 'op' && k !== 'params') {
      return { err: `${where}: unknown step key "${k.slice(0, 40)}" (allowed: op, params)` };
    }
  }
  if (typeof raw.op !== 'string' || !Object.hasOwn(SCRIPT_OP_SPECS, raw.op)) {
    return { err: `${where}: unknown op "${String(raw.op).slice(0, 40)}" (known: ${OP_NAMES.join(', ')})` };
  }
  if (!isObj(raw.params)) return { err: `${where} (${raw.op}): params must be a plain object` };
  const perr = validateParams(raw.op, raw.params, allowRowMarkers);
  if (perr) return { err: `${where} (${raw.op}): ${perr}` };
  const cloned = cloneJsonSafe(raw.params, `${where} (${raw.op}) params`);
  if (!cloned.ok) return { err: cloned.err };
  return { step: { op: raw.op, params: cloned.value } };
}

// Row canonicalization (dataLoop.source + unroll-time external rows): plain
// object of non-empty safe field names -> JSON-plain values.
function canonicalizeRow(raw, where) {
  if (!isObj(raw)) return { err: `${where}: row must be an object { field: value }` };
  const row = {};
  for (const k of Object.keys(raw)) {
    if (!k) return { err: `${where}: empty field name` };
    if (DANGEROUS_KEYS.includes(k)) {
      return { err: `${where}: field name "${k}" is refused (prototype-pollution stance)` };
    }
    const c = cloneJsonSafe(raw[k], `${where}.${k}`);
    if (!c.ok) return c;
    row[k] = c.value;
  }
  return { row };
}

// ------------------------------ 1) normalize ---------------------------------
const SCRIPT_TOP_KEYS = Object.freeze(['name', 'version', 'steps', 'dataLoop']);

// normalizeScript(input) -> { ok, script, warnings }. NEVER throws. The
// canonical script: { name, version: 1, steps: [ { op, params } ]
// [, dataLoop: { source: [row], perRow: [step] }] }, deep-frozen. Structural
// junk refuses the WHOLE script (ok: false); per-item junk (a bad step, a bad
// row) drops the item with a precise warning. A canonical script normalizes
// to ITSELF with zero warnings (fixed point).
export function normalizeScript(input) {
  const warnings = [];
  if (!isObj(input)) {
    return {
      ok: false, script: null,
      warnings: capWarnings([`script: expected a script object { name, version, steps[, dataLoop] } (got ${describe(input)})`])
    };
  }
  for (const k of Object.keys(input)) {
    if (!SCRIPT_TOP_KEYS.includes(k)) {
      warnings.push(`unknown top-level key "${k.slice(0, 40)}" stripped (scripts carry name/version/steps/dataLoop only)`);
    }
  }
  if (typeof input.name !== 'string' || !input.name.trim()) {
    warnings.push('name must be a non-empty string');
    return { ok: false, script: null, warnings: capWarnings(warnings) };
  }
  let name = input.name.trim();
  if (name.length > SCRIPT_NAME_MAX) {
    warnings.push(`name truncated from ${name.length} to ${SCRIPT_NAME_MAX} chars`);
    name = name.slice(0, SCRIPT_NAME_MAX);
  }
  if (input.version !== undefined && input.version !== SCRIPT_VERSION) {
    warnings.push(`unsupported script version ${show(input.version)} (engine writes ${SCRIPT_VERSION})`);
    return { ok: false, script: null, warnings: capWarnings(warnings) };
  }
  let steps = [];
  if (input.steps !== undefined) {
    if (!Array.isArray(input.steps)) {
      warnings.push('steps must be an array of { op, params } step descriptors');
      return { ok: false, script: null, warnings: capWarnings(warnings) };
    }
    for (let i = 0; i < input.steps.length; i++) {
      const r = normalizeStep(input.steps[i], `steps[${i}]`, false);
      if (r.err) warnings.push(`${r.err} - dropped`);
      else steps.push(r.step);
    }
    if (steps.length > SCRIPT_LIMITS.steps) {
      warnings.push(`steps: ${steps.length} steps exceed the ${SCRIPT_LIMITS.steps}-step cap - truncated to ${SCRIPT_LIMITS.steps}`);
      steps = steps.slice(0, SCRIPT_LIMITS.steps);
    }
  }
  let dataLoop = null;
  if (input.dataLoop !== undefined) {
    if (!isObj(input.dataLoop)) {
      warnings.push('dataLoop must be an object { source, perRow }');
      return { ok: false, script: null, warnings: capWarnings(warnings) };
    }
    for (const k of Object.keys(input.dataLoop)) {
      if (k !== 'source' && k !== 'perRow') {
        warnings.push(`unknown dataLoop key "${k.slice(0, 40)}" stripped`);
      }
    }
    if (!Array.isArray(input.dataLoop.perRow)) {
      warnings.push('dataLoop.perRow must be an array of step descriptors');
      return { ok: false, script: null, warnings: capWarnings(warnings) };
    }
    const perRow = [];
    for (let i = 0; i < input.dataLoop.perRow.length; i++) {
      const r = normalizeStep(input.dataLoop.perRow[i], `dataLoop.perRow[${i}]`, true);
      if (r.err) warnings.push(`${r.err} - dropped`);
      else perRow.push(r.step);
    }
    if (perRow.length > SCRIPT_LIMITS.steps) {
      warnings.push(`dataLoop.perRow: ${perRow.length} steps exceed the ${SCRIPT_LIMITS.steps}-step cap - truncated to ${SCRIPT_LIMITS.steps}`);
      perRow.length = SCRIPT_LIMITS.steps;
    }
    const source = [];
    if (input.dataLoop.source !== undefined) {
      if (!Array.isArray(input.dataLoop.source)) {
        warnings.push('dataLoop.source must be an array of row objects');
        return { ok: false, script: null, warnings: capWarnings(warnings) };
      }
      for (let i = 0; i < input.dataLoop.source.length; i++) {
        const r = canonicalizeRow(input.dataLoop.source[i], `dataLoop.source[${i}]`);
        if (r.err) warnings.push(`${r.err} - dropped`);
        else source.push(r.row);
      }
      if (source.length > SCRIPT_LIMITS.rows) {
        warnings.push(`dataLoop.source: ${source.length} rows exceed the ${SCRIPT_LIMITS.rows}-row cap (batch.js BATCH_LIMITS.rows parity) - truncated to ${SCRIPT_LIMITS.rows}`);
        source.length = SCRIPT_LIMITS.rows;
      }
    }
    // source absent is legal: rows may be fed at unroll time (unrollLoop).
    dataLoop = { source, perRow };
  }
  if (!steps.length && (!dataLoop || !dataLoop.perRow.length)) {
    warnings.push('script has no steps and no usable dataLoop.perRow - nothing to run');
    return { ok: false, script: null, warnings: capWarnings(warnings) };
  }
  const script = { name, version: SCRIPT_VERSION, steps };
  if (dataLoop) script.dataLoop = dataLoop;
  return { ok: true, script: deepFreeze(script), warnings: capWarnings(warnings) };
}

// validateScript(input) -> { ok, warnings }: the lightweight gate (the GUI's
// preview/authoring surfaces ask "is this a valid script?" without building
// the canonical output). Same never-throws contract as normalizeScript.
export function validateScript(input) {
  const n = normalizeScript(input);
  return { ok: n.ok, warnings: n.warnings };
}

// --------------------------- 2) library serialization ------------------------
// ALL-OR-NOTHING (the textpresets.js S82 envelope precedent): one invalid
// entry, one entry that normalizes with ANY warning (not library-clean), or
// one duplicate name THROWS - nothing is serialised / nothing is loaded.
// Name is the library key (case-sensitive, trimmed); scripts carry no id (a
// pure engine cannot mint uids - the name IS the identity, documented
// judgment). BOM tolerated on read.
export function serializeScriptLibrary(library) {
  const entries = Array.isArray(library)
    ? library
    : isObj(library) && Array.isArray(library.scripts) ? library.scripts
    : null;
  if (!entries) {
    throw new Error('scriptapi: serializeScriptLibrary expects an array of script entries (or { scripts: [...] })');
  }
  if (entries.length > SCRIPT_LIMITS.libraryScripts) {
    throw new Error(`scriptapi: library of ${entries.length} scripts exceeds the ${SCRIPT_LIMITS.libraryScripts}-script cap - the whole library is refused`);
  }
  const scripts = [];
  const seen = new Set();
  for (let i = 0; i < entries.length; i++) {
    const norm = normalizeScript(entries[i]);
    if (!norm.ok) {
      throw new Error(`scriptapi: library entry ${i} is not a valid script - the whole library is refused (all-or-nothing: ${norm.warnings[0] || 'no reason'})`);
    }
    if (norm.warnings.length) {
      throw new Error(`scriptapi: library entry ${i} is not library-clean ("${norm.warnings[0]}") - the whole library is refused (all-or-nothing: repair the entry first)`);
    }
    if (seen.has(norm.script.name)) {
      throw new Error(`scriptapi: duplicate script name "${norm.script.name.slice(0, 40)}" - the whole library is refused (name is the library key)`);
    }
    seen.add(norm.script.name);
    scripts.push(norm.script);
  }
  return JSON.stringify({ format: SCRIPT_LIBRARY_FORMAT, version: SCRIPT_LIBRARY_VERSION, scripts });
}

export function deserializeScriptLibrary(json) {
  let doc;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('scriptapi: library is not valid JSON');
  }
  if (!isObj(doc)) throw new Error('scriptapi: expected a library object');
  if (doc.format !== SCRIPT_LIBRARY_FORMAT) {
    throw new Error(`scriptapi: library format must be "${SCRIPT_LIBRARY_FORMAT}" (got ${show(doc.format)})`);
  }
  if (doc.version !== SCRIPT_LIBRARY_VERSION) {
    throw new Error(`scriptapi: unsupported library version ${show(doc.version)} (engine writes ${SCRIPT_LIBRARY_VERSION})`);
  }
  if (!Array.isArray(doc.scripts)) throw new Error('scriptapi: library scripts must be an array');
  if (doc.scripts.length > SCRIPT_LIMITS.libraryScripts) {
    throw new Error(`scriptapi: library of ${doc.scripts.length} scripts exceeds the ${SCRIPT_LIMITS.libraryScripts}-script cap - the whole library is refused`);
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < doc.scripts.length; i++) {
    const norm = normalizeScript(doc.scripts[i]);
    if (!norm.ok) {
      throw new Error(`scriptapi: library entry ${i} is not a valid script - the whole library is refused (never half-loaded)`);
    }
    if (norm.warnings.length) {
      throw new Error(`scriptapi: library entry ${i} is not library-clean ("${norm.warnings[0]}") - the whole library is refused (never half-loaded)`);
    }
    if (seen.has(norm.script.name)) {
      throw new Error(`scriptapi: duplicate script name "${norm.script.name.slice(0, 40)}" - the whole library is refused`);
    }
    seen.add(norm.script.name);
    out.push(norm.script);
  }
  return deepFreeze(out);
}

// ---------------------------- 3) dataLoop unrolling --------------------------
// bindStepParams: resolve the row-field markers of one perRow step against one
// canonicalized row, then re-validate the resolved params with markers OFF
// (the row's values are fully type-checked - junk rows degrade, they never
// leak). Frozen row values are shared into the bound params (deep-frozen +
// immutable, so sharing is pure).
function bindStepParams(step, row) {
  const params = {};
  for (const k of Object.keys(step.params)) {
    const v = step.params[k];
    if (isRowMarker(v)) {
      const field = v[ROW_FIELD_MARKER];
      if (!Object.hasOwn(row, field)) return { err: `row field "${field}" is not present in row` };
      params[k] = row[field];
    } else {
      params[k] = v;
    }
  }
  const err = validateParams(step.op, params, false);
  if (err) return { err };
  return { params };
}

// unrollLoop(script, rows) -> { ok, steps, rowCount, stepCount, warnings }.
// NEVER throws. Deterministic + pure: preamble (script.steps) once, then one
// copy of dataLoop.perRow per row with row fields bound. Rows resolution: an
// explicit rows array wins; otherwise the script's dataLoop.source is used
// (source may be absent - rows fed at run time is a legitimate composition).
// Caps: SCRIPT_LIMITS.rows (batch.js parity, truncation warning) and
// SCRIPT_LIMITS.unrolled (whole row groups only - a partial row group is never
// emitted). A script without a dataLoop unrolls to its own steps (pass-
// through; rows passed alongside are ignored with a warning).
export function unrollLoop(script, rows) {
  const warnings = [];
  const norm = normalizeScript(script);
  warnings.push(...norm.warnings);
  if (!norm.ok) {
    return { ok: false, steps: [], rowCount: 0, stepCount: 0, warnings: capWarnings(warnings) };
  }
  const s = norm.script;
  let dataRows = null;
  if (Array.isArray(rows)) dataRows = rows;
  else if (rows !== undefined && rows !== null) {
    warnings.push(`rows ignored: expected an array of row objects (got ${describe(rows)})`);
  }
  if (!dataRows && s.dataLoop) dataRows = s.dataLoop.source;
  if (!s.dataLoop) {
    if (dataRows) warnings.push(`script has no dataLoop - ${dataRows.length} row(s) ignored`);
    return { ok: true, steps: s.steps, rowCount: 0, stepCount: s.steps.length, warnings: capWarnings(warnings) };
  }
  const perRow = s.dataLoop.perRow;
  if (!perRow.length) {
    warnings.push('dataLoop.perRow is empty - unrolled to the preamble steps only');
    return { ok: true, steps: s.steps, rowCount: 0, stepCount: s.steps.length, warnings: capWarnings(warnings) };
  }
  let useRows = dataRows || [];
  if (!useRows.length) {
    warnings.push('no rows to unroll (pass rows or carry dataLoop.source) - unrolled to the preamble steps only');
  }
  if (useRows.length > SCRIPT_LIMITS.rows) {
    warnings.push(`${useRows.length} rows exceed the ${SCRIPT_LIMITS.rows}-row cap (batch.js BATCH_LIMITS.rows parity) - keeping the first ${SCRIPT_LIMITS.rows}`);
    useRows = useRows.slice(0, SCRIPT_LIMITS.rows);
  }
  const budget = Math.floor((SCRIPT_LIMITS.unrolled - s.steps.length) / perRow.length);
  if (useRows.length > budget) {
    warnings.push(`unrolled step budget exceeded: ${useRows.length} row(s) x ${perRow.length} step(s)/row exceeds the ${SCRIPT_LIMITS.unrolled}-step cap - keeping ${budget} complete row group(s)`);
    useRows = useRows.slice(0, budget);
  }
  const rowCount = useRows.length;
  const out = [...s.steps];
  for (let i = 0; i < useRows.length; i++) {
    const rc = canonicalizeRow(useRows[i], `row ${i}`);
    if (rc.err) {
      warnings.push(`${rc.err} - skipped`);
      continue;
    }
    for (let j = 0; j < perRow.length; j++) {
      const step = perRow[j];
      const bound = bindStepParams(step, rc.row);
      if (bound.err) {
        warnings.push(`row ${i} step ${j} (${step.op}): ${bound.err} - skipped`);
        continue;
      }
      out.push({ op: step.op, params: bound.params });
    }
  }
  return { ok: true, steps: deepFreeze(out), rowCount, stepCount: out.length, warnings: capWarnings(warnings) };
}

// --------------------------- 4) composition helpers --------------------------
// scriptFromRecording(ops) -> { ok, steps, warnings }. NEVER throws. The
// S96-B recording->script bridge: recorded ops { op, params, created? }
// (recordingOps() / stopRecording().ops) map to steps { op, params };
// `created` is STRIPPED as part of the bridge contract (record-time capture
// state is not authorable content - replay re-binds via its bind table /
// opts.idMap). Junk ops drop with precise warnings (the model-surface stance);
// the macro record path already validated at record time, so junk here means
// hand-edited or loaded data.
export function scriptFromRecording(ops) {
  const warnings = [];
  if (!Array.isArray(ops)) {
    return {
      ok: false, steps: [],
      warnings: capWarnings([`scriptFromRecording: expected an op-list array (recordingOps() / stopRecording().ops - got ${describe(ops)})`])
    };
  }
  const steps = [];
  let truncated = 0;
  for (let i = 0; i < ops.length; i++) {
    const raw = ops[i];
    const where = `ops[${i}]`;
    if (!isObj(raw)) {
      warnings.push(`${where}: not an object - dropped`);
      continue;
    }
    let badKey = false;
    for (const k of Object.keys(raw)) {
      if (k !== 'op' && k !== 'params' && k !== 'created') {
        warnings.push(`${where}: unknown key "${k.slice(0, 40)}" (recorded ops allow op, params, created) - dropped`);
        badKey = true;
        break;
      }
    }
    if (badKey) continue;
    if (typeof raw.op !== 'string' || !Object.hasOwn(SCRIPT_OP_SPECS, raw.op)) {
      warnings.push(`${where}: unknown op "${String(raw.op).slice(0, 40)}" (known: ${OP_NAMES.join(', ')}) - dropped`);
      continue;
    }
    if (!isObj(raw.params)) {
      warnings.push(`${where} (${raw.op}): params must be a plain object - dropped`);
      continue;
    }
    const perr = validateParams(raw.op, raw.params, false);
    if (perr) {
      warnings.push(`${where} (${raw.op}): ${perr} - dropped`);
      continue;
    }
    const cloned = cloneJsonSafe(raw.params, `${where} (${raw.op}) params`);
    if (!cloned.ok) {
      warnings.push(`${cloned.err} - dropped`);
      continue;
    }
    if (steps.length >= SCRIPT_LIMITS.steps) {
      truncated++;
      continue;
    }
    steps.push({ op: raw.op, params: cloned.value });
  }
  if (truncated) {
    warnings.push(`${truncated} op(s) dropped at the ${SCRIPT_LIMITS.steps}-step cap`);
  }
  return { ok: true, steps: deepFreeze(steps), warnings: capWarnings(warnings) };
}

// mergeScripts(a, b) -> { ok, script, warnings }. NEVER throws. Concatenates
// the step lists (name: equal -> kept; different -> "a + b", capped); the
// dataLoop is carried from the side that has it. BOTH sides carrying a
// dataLoop REFUSES (ok: false): merging two loop scripts is ambiguous - the
// lossless composition is unrollLoop(a) + unrollLoop(b) then merge the flat
// scripts. Documented judgment.
export function mergeScripts(a, b) {
  const warnings = [];
  const na = normalizeScript(a);
  const nb = normalizeScript(b);
  for (const w of na.warnings) warnings.push(`a: ${w}`);
  for (const w of nb.warnings) warnings.push(`b: ${w}`);
  if (!na.ok || !nb.ok) {
    if (!na.ok) warnings.push('merge: the first script is not valid');
    if (!nb.ok) warnings.push('merge: the second script is not valid');
    return { ok: false, script: null, warnings: capWarnings(warnings) };
  }
  const sa = na.script;
  const sb = nb.script;
  const loopA = !!sa.dataLoop;
  const loopB = !!sb.dataLoop;
  if (loopA && loopB) {
    warnings.push('merge: both scripts carry a dataLoop - merging two loop scripts is ambiguous; unroll each loop first (unrollLoop) and merge the flat scripts instead');
    return { ok: false, script: null, warnings: capWarnings(warnings) };
  }
  let name;
  if (sa.name === sb.name) {
    name = sa.name;
  } else {
    const joined = `${sa.name} + ${sb.name}`;
    if (joined.length <= SCRIPT_NAME_MAX) {
      name = joined;
    } else {
      name = sa.name;
      warnings.push(`merge: combined name "${joined.slice(0, 48)}..." exceeds ${SCRIPT_NAME_MAX} chars - kept the first script's name`);
    }
  }
  let steps = [...sa.steps, ...sb.steps];
  if (steps.length > SCRIPT_LIMITS.steps) {
    warnings.push(`merge: ${steps.length} combined steps exceed the ${SCRIPT_LIMITS.steps}-step cap - truncated to ${SCRIPT_LIMITS.steps}`);
    steps = steps.slice(0, SCRIPT_LIMITS.steps);
  }
  const script = { name, version: SCRIPT_VERSION, steps };
  if (loopA || loopB) script.dataLoop = loopA ? sa.dataLoop : sb.dataLoop;
  return { ok: true, script: deepFreeze(script), warnings: capWarnings(warnings) };
}

// scriptSummary(script) -> { ok, summary, warnings }. NEVER throws. The pure
// human-readable preview-row data for the GUI (S96-B): counts + text.
// Honesty contract: stepCount is the TOP-LEVEL step count; opCounts covers
// EVERY step the script carries (top-level + perRow, alphabetical);
// rowCount/perRowStepCount describe dataLoop.source/perRow (0 when absent).
export function scriptSummary(script) {
  const norm = normalizeScript(script);
  if (!norm.ok) return { ok: false, summary: null, warnings: norm.warnings };
  const s = norm.script;
  const counts = {};
  const count = (step) => { counts[step.op] = (counts[step.op] || 0) + 1; };
  for (const st of s.steps) count(st);
  if (s.dataLoop) for (const st of s.dataLoop.perRow) count(st);
  const opCounts = {};
  const sortedOps = Object.keys(counts).sort();
  for (const op of sortedOps) opCounts[op] = counts[op];
  const lines = [];
  const loopDesc = s.dataLoop
    ? `, dataLoop ${s.dataLoop.source.length} row(s) x ${s.dataLoop.perRow.length} step(s)/row`
    : '';
  lines.push(`${s.name} (v${s.version}) - ${s.steps.length} step(s)${loopDesc}`);
  for (const op of sortedOps) lines.push(`  ${op} x${opCounts[op]}`);
  const summary = {
    name: s.name,
    version: s.version,
    stepCount: s.steps.length,
    perRowStepCount: s.dataLoop ? s.dataLoop.perRow.length : 0,
    rowCount: s.dataLoop ? s.dataLoop.source.length : 0,
    hasDataLoop: !!s.dataLoop,
    opCounts,
    text: lines.join('\n')
  };
  return { ok: true, summary: deepFreeze(summary), warnings: norm.warnings };
}