// macro.js - Sprint 54A (task-91): the Macro Recorder engine.
// Deterministic store-operation record + replay (research N33: the explicitly
// requested Photoshop-"Actions"-style NLE feature; ROADMAP-S53-60.md Sprint 54,
// FLAGSHIP + RISK ITEM). NO ML, NO UI-event replay: every recorded op is one
// call into the store's mutator surface with explicit params, so a macro is a
// JSON op-list that replays hermetically.
//
// ---------------------------- RECORDING APPROACH ----------------------------
// Chosen: (b) a WRAPPER/PROXY layer over the store mutators (this module),
// NOT (a) append-only recorder hooks inside store.js and NOT (c) action-level
// recording:
//  - (a) would mean editing ~15 mutators in a 2,900-line core file that every
//    sprint (and concurrent agents) depends on; the record flag + op-log would
//    leak macro concerns into the store's no-op/history policies for zero
//    functional gain. store.js is NOT touched by this sprint.
//  - (c) action-level recording needs UI-event knowledge the engine layer must
//    not have (S54-B owns the GUI wiring); store-op recording stays
//    deterministic + testable without any DOM surface.
//  - (b) keeps 100% of the recording logic here, is zero-overhead when no
//    recording session is active (pure pass-through), and gives the GUI one
//    strict surface to wire through (S54-B). The wrappers validate params and
//    THROW on malformed input (the S47 hard-error pattern: nothing mutates),
//    which is intentionally stricter than the store's lenient return-false
//    no-op policy - the macro surface must refuse junk loudly.
//
// ------------------------------ THE OP MODEL --------------------------------
// An op = { op: <registry name>, params: {...}, created?: [ids] }.
//  - `params` are the EXACT literal values the caller passed (deep-cloned to
//    JSON at record time, so later caller mutations can't corrupt the macro).
//  - `created` holds the uid()s the store GENERATED during that op at record
//    time (addClipToTrack/duplicateClip/splitClip/addTrack/replaceSegment's
//    placed+fragment clips). Replay keeps a bind table (recorded id -> actual
//    new id), seeded by opts.idMap for pre-existing entities that live under
//    different ids in the replay project (re-imported media, other tracks).
//    A later op referencing a recorded created id is substituted through the
//    bind table, so id-dependent sequences replay correctly.
//  - LIMITATION (documented boundary): replaceSegmentWithAudio's auto-created
//    Overdub track id is NOT returned by the store API, so it cannot be
//    captured/bound; a macro whose LATER ops reference that track by id will
//    fail its pre-pass on a project where it does not exist (refused, not
//    half-applied). Ops referencing it on the SAME project still work.
//
// ------------------------------ REPLAY MODES --------------------------------
// replay(macroOrOpList, opts) -> { mode, name, applied, bindings, targets? }
//  - LITERAL (default): re-apply the op list as recorded against the current
//    project state. Ids resolve through opts.idMap + the in-replay bind table.
//    Every id reference must resolve BEFORE the first mutation (pre-pass), or
//    the whole list is refused.
//  - BATCH (opts.mode='batch', opts.targets=[clipId,...]): apply the macro
//    once per target clip. The macro must carry an anchor (recorded via
//    startRecording(name, {anchorClipId})). Per target T:
//      * params referencing the anchor clip are retargeted to T;
//      * absolute timeline time params (addClip start, moveClip newStart,
//        splitClip t, setClipProp 'start' value, replaceSegment seg bounds)
//        are shifted by delta = T.start - anchor.startAtRecord (rigid-body
//        translation of the recorded sequence, re-anchored to T's CURRENT
//        start);
//      * value params (volume/speed/opacity/fades/title/chroma/color/...) are
//        applied UNCHANGED;
//      * ops that reference NO clip (track/media-level ops, e.g. addTrack,
//        clearTrack, addClipToTrack) run ONCE, before the per-target passes,
//        in list order, unshifted;
//      * ops referencing a clip created by an earlier ONCE-op run once; ops
//        referencing a clip created by an earlier PER-TARGET op run per
//        target (bound within the pass).
//    THIRD-PARTY clip references (neither the anchor nor created-in-macro)
//    run once, unadjusted - batch is for "this edit pattern on many clips",
//    not for macros that edit a fixed second clip.
//
// --------------------------- ATOMICITY (NEVER HALF-APPLIES) ------------------
//  1. Pre-pass: the whole op list is shape-validated AND every clip/track/
//     media reference must resolve (current project, opts.idMap, or a created
//     id of a STRICTLY EARLIER op) before the first mutation. Junk refuses.
//  2. Mid-replay divergence (a well-formed op that no longer matches state,
//     e.g. the macro deletes a clip an earlier op already deleted, or a
//     locked-track delete): the mutator returns false/null or throws -> the
//     replay rolls back EXACTLY: the aborted ops' pushHistory steps are
//     undone (undo x applied), then project JSON + selection +
//     selectedTransition + dirty are restored from the pre-replay snapshot
//     and 'change'/'selection' are re-emitted. Residue: the redo (future)
//     stack keeps the aborted intermediate states (harmless; the next user
//     edit clears it - pushHistory empties the future stack).
//
// ------------------------- EXCLUDED OPS (THE BOUNDARY) -----------------------
// Deliberately NOT recordable (semantic risk - the roadmap scope guard):
// playhead/selection-dependent ops (splitAtPlayhead, deleteSelection,
// rippleDelete, closeGap, mergeSelected, insertCard, setPlayhead, selection
// APIs), plan/analysis bulk ops (applyAutoCutPlan, applyTranscriptPlan,
// applyMontage, applyCaptionStyle), media lifecycle (addMediaInfo/removeMedia/
// relink - path-dependent, not deterministic across projects), and the
// project-level APIs (presets/format/name, subtitles, markers, comments,
// multicam, brand, mix, audioChains, coverPlans, beats). The registry below
// is the v1 timeline-clip/track surface; extending it = one REG entry + one
// wrapper + validation. NOTE: the roadmap's illustrative "applyPreset" has no
// store-level counterpart in this codebase (presets.js is pure data; preset
// application flows through setClipProp/setClipFit/etc., which ARE recorded).
//
// History model: each successful op is ONE undo step (the store's own
// pushHistory-per-mutator contract) - a replay of N ops is N undo steps,
// exactly as if the user had done them by hand.
//
// ESM, DOM-free at import time (imports only store.js + util.js constants);
// headless-testable via tests/helpers.mjs core() loader.

import * as store from './store.js';
import { TRANSITION_LIST, FIT_IDS } from './util.js';

export const MACRO_VERSION = 1;
const MACRO_NAME_MAX = 120;

// ---------------------------- validation helpers ----------------------------
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isBool = (v) => typeof v === 'boolean';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Strict key-set check: every required param present, no unknown params.
function keyError(p, opName, required, optional = []) {
  for (const r of required) {
    if (!Object.hasOwn(p, r)) return `${opName}: missing required param "${r}"`;
  }
  const allowed = new Set([...required, ...optional]);
  for (const k of Object.keys(p)) {
    if (!allowed.has(k)) {
      return `${opName}: unknown param "${k}" (allowed: ${[...allowed].join(', ')})`;
    }
  }
  return null;
}

// setClipProp's recordable key surface (the store also accepts arbitrary keys
// via its generic clip[key]=value fallback - the macro registry must NOT, or a
// macro could inject junk properties; whitelist only).
const CLIP_PROP_NUMERIC = {
  speed: (v) => v > 0,          // R10: 0/negative hangs the exporter
  start: (v) => v >= 0,         // store clamps negative to 0 anyway
  duration: (v) => v > 0,       // store clamps to >= 0.1 anyway
  inPoint: (v) => v >= 0,
  volume: () => true,
  opacity: () => true,
  fadeIn: () => true,
  fadeOut: () => true
};
const CLIP_PROP_TRANSFORM = ['transform.x', 'transform.y', 'transform.scale', 'transform.rotation'];
const CLIP_PROP_OBJECT = ['title', 'chroma', 'color'];
const TRACK_PROP_BOOL = ['muted', 'locked', 'visible'];

function validateSetClipProp(p) {
  let err = keyError(p, 'setClipProp', ['clipId', 'key', 'value']);
  if (err) return err;
  if (!isStr(p.clipId)) return 'setClipProp: clipId must be a non-empty string';
  const k = p.key;
  if (typeof k !== 'string') return 'setClipProp: key must be a string';
  if (Object.hasOwn(CLIP_PROP_NUMERIC, k)) {
    if (!isNum(p.value)) return `setClipProp: value for "${k}" must be a finite number`;
    if (!CLIP_PROP_NUMERIC[k](p.value)) {
      return `setClipProp: value for "${k}" must satisfy ${k === 'speed' ? '> 0' : (k === 'duration' ? '> 0' : '>= 0')}`;
    }
    return null;
  }
  if (CLIP_PROP_TRANSFORM.includes(k)) {
    return isNum(p.value) ? null : `setClipProp: value for "${k}" must be a finite number`;
  }
  if (k === 'muted') return isBool(p.value) ? null : 'setClipProp: value for "muted" must be a boolean';
  if (k === 'keyframes') return Array.isArray(p.value) ? null : 'setClipProp: value for "keyframes" must be an array';
  if (CLIP_PROP_OBJECT.includes(k)) {
    return isObj(p.value) ? null : `setClipProp: value for "${k}" must be a plain object`;
  }
  return `setClipProp: key "${k.slice(0, 40)}" is not recordable (allowed: ${Object.keys(CLIP_PROP_NUMERIC).join(', ')}, ${CLIP_PROP_TRANSFORM.join(', ')}, muted, keyframes, ${CLIP_PROP_OBJECT.join(', ')})`;
}

function validateSetTransition(p) {
  let err = keyError(p, 'setTransition', ['clipId', 'patch']);
  if (err) return err;
  if (!isStr(p.clipId)) return 'setTransition: clipId must be a non-empty string';
  if (!isObj(p.patch)) return 'setTransition: patch must be a plain object';
  for (const k of Object.keys(p.patch)) {
    if (k !== 'type' && k !== 'duration') return `setTransition: unknown patch key "${k}" (allowed: type, duration)`;
  }
  if (p.patch.type !== undefined && !TRANSITION_LIST.includes(p.patch.type)) {
    return `setTransition: patch.type "${String(p.patch.type).slice(0, 40)}" is not a known transition`;
  }
  if (p.patch.duration !== undefined && (!isNum(p.patch.duration) || p.patch.duration <= 0)) {
    return 'setTransition: patch.duration must be a finite number > 0';
  }
  return null;
}

function validateMoveClip(p) {
  let err = keyError(p, 'moveClip', ['clipId', 'newStart'], ['trackId']);
  if (err) return err;
  if (!isStr(p.clipId)) return 'moveClip: clipId must be a non-empty string';
  if (!isNum(p.newStart) || p.newStart < 0) return 'moveClip: newStart must be a finite number >= 0';
  if (p.trackId !== undefined && !isStr(p.trackId)) return 'moveClip: trackId must be a non-empty string when present';
  return null;
}

function validateSetTrackProp(p) {
  let err = keyError(p, 'setTrackProp', ['trackId', 'key', 'value']);
  if (err) return err;
  if (!isStr(p.trackId)) return 'setTrackProp: trackId must be a non-empty string';
  const k = p.key;
  if (TRACK_PROP_BOOL.includes(k)) return isBool(p.value) ? null : `setTrackProp: value for "${k}" must be a boolean`;
  if (k === 'name') {
    if (typeof p.value !== 'string' || !p.value.length || p.value.length > MACRO_NAME_MAX) {
      return `setTrackProp: value for "name" must be a string of 1..${MACRO_NAME_MAX} chars`;
    }
    return null;
  }
  if (k === 'height') return isNum(p.value) && p.value > 0 ? null : 'setTrackProp: value for "height" must be a finite number > 0';
  return `setTrackProp: key "${String(k).slice(0, 40)}" is not recordable (allowed: ${TRACK_PROP_BOOL.join(', ')}, name, height)`;
}

function validateReplaceSegment(p) {
  let err = keyError(p, 'replaceSegmentWithAudio', ['clipId', 'segStart', 'segEnd', 'mediaId'], ['opts']);
  if (err) return err;
  if (!isStr(p.clipId)) return 'replaceSegmentWithAudio: clipId must be a non-empty string';
  if (!isNum(p.segStart) || p.segStart < 0) return 'replaceSegmentWithAudio: segStart must be a finite number >= 0';
  if (!isNum(p.segEnd) || p.segEnd <= p.segStart) return 'replaceSegmentWithAudio: segEnd must be a finite number > segStart';
  if (!isStr(p.mediaId)) return 'replaceSegmentWithAudio: mediaId must be a non-empty string';
  if (p.opts !== undefined) {
    if (!isObj(p.opts)) return 'replaceSegmentWithAudio: opts must be a plain object';
    for (const k of Object.keys(p.opts)) {
      if (k !== 'overdubTrackName') return `replaceSegmentWithAudio: unknown opts key "${k}" (allowed: overdubTrackName)`;
      if (typeof p.opts[k] !== 'string') return 'replaceSegmentWithAudio: opts.overdubTrackName must be a string';
    }
  }
  return null;
}

// ------------------------------ the op registry -----------------------------
// Each entry: { clipParam, idParams, times, validate(params)->err|null,
//               run(params)->{ ok, raw, created? } }.
//  - clipParam: the param holding the clip reference (batch retargeting), or
//    null for ops with no clip reference.
//  - idParams: id-valued params subject to bind-table substitution.
//  - times: absolute-timeline-time params shifted by the batch delta
//    (static list, or a function of the params - setClipProp 'start').
//  - run() returns ok=true ONLY when the store mutator actually mutated (the
//    falsy-return audit: every other registry mutator returns false/null
//    BEFORE its pushHistory, so falsy => no mutation => no history step).
//    setTransition is the documented exception (it can push history, clear a
//    transition / re-space the next clip, and still return false) - its run()
//    detects that with a targeted before/after diff instead of the return
//    value.
const boolRun = (fn) => (p) => {
  const raw = fn(p);
  return { ok: raw === true, raw };
};

const REG = {
  addTrack: {
    clipParam: null, idParams: [], times: [],
    validate(p) {
      let err = keyError(p, 'addTrack', ['kind']);
      if (err) return err;
      if (p.kind !== 'video' && p.kind !== 'audio') {
        return `addTrack: kind must be "video" or "audio" (got "${String(p.kind).slice(0, 24)}")`;
      }
      return null;
    },
    run(p) {
      const t = store.addTrack(p.kind);
      return { ok: !!t, raw: t, created: t ? [t.id] : [] };
    }
  },
  removeTrack: {
    clipParam: null, idParams: ['trackId'], times: [],
    validate(p) {
      let err = keyError(p, 'removeTrack', ['trackId']);
      if (err) return err;
      return isStr(p.trackId) ? null : 'removeTrack: trackId must be a non-empty string';
    },
    run: boolRun((p) => store.removeTrack(p.trackId))
  },
  addClipToTrack: {
    clipParam: null, idParams: ['trackId', 'mediaId'],
    times: ['start'], // absolute, but this op runs ONCE in batch (no clip ref)
    validate(p) {
      let err = keyError(p, 'addClipToTrack', ['trackId', 'mediaId', 'start']);
      if (err) return err;
      if (!isStr(p.trackId)) return 'addClipToTrack: trackId must be a non-empty string';
      if (!isStr(p.mediaId)) return 'addClipToTrack: mediaId must be a non-empty string';
      if (!isNum(p.start) || p.start < 0) return 'addClipToTrack: start must be a finite number >= 0';
      return null;
    },
    run(p) {
      const c = store.addClipToTrack(p.trackId, p.mediaId, p.start);
      return { ok: !!c, raw: c, created: c ? [c.id] : [] };
    }
  },
  setClipProp: {
    clipParam: 'clipId', idParams: ['clipId'],
    times: (p) => (p.key === 'start' ? ['value'] : []),
    validate: validateSetClipProp,
    run: boolRun((p) => store.setClipProp(p.clipId, p.key, p.value))
  },
  setClipDuration: {
    clipParam: 'clipId', idParams: ['clipId'], times: [],
    validate(p) {
      let err = keyError(p, 'setClipDuration', ['clipId', 'duration']);
      if (err) return err;
      if (!isStr(p.clipId)) return 'setClipDuration: clipId must be a non-empty string';
      if (!isNum(p.duration) || p.duration <= 0) return 'setClipDuration: duration must be a finite number > 0';
      return null;
    },
    run: boolRun((p) => store.setClipDuration(p.clipId, p.duration))
  },
  setClipInPoint: {
    clipParam: 'clipId', idParams: ['clipId'], times: [],
    validate(p) {
      let err = keyError(p, 'setClipInPoint', ['clipId', 'inPoint']);
      if (err) return err;
      if (!isStr(p.clipId)) return 'setClipInPoint: clipId must be a non-empty string';
      if (!isNum(p.inPoint) || p.inPoint < 0) return 'setClipInPoint: inPoint must be a finite number >= 0';
      return null;
    },
    run: boolRun((p) => store.setClipInPoint(p.clipId, p.inPoint))
  },
  setTransition: {
    clipParam: 'clipId', idParams: ['clipId'], times: [],
    validate: validateSetTransition,
    run(p) {
      // Targeted mutation detection for the store's two mutate-but-return-
      // false edges (last-clip transition clear; maxDur<=0 re-space branch -
      // both pushHistory first). Everything else falsy => untouched.
      const clip = store.getClip(p.clipId);
      const hadTransition = !!(clip && clip.transition);
      const track = store.findClipTrack(p.clipId);
      const clips = track ? store.clipsSorted(track) : [];
      const idx = track ? clips.findIndex((c) => c.id === p.clipId) : -1;
      const next = idx >= 0 ? clips[idx + 1] : null;
      const nextStartBefore = next ? next.start : null;
      const raw = store.setTransition(p.clipId, p.patch);
      if (raw === true) return { ok: true, raw };
      const after = store.getClip(p.clipId);
      const cleared = hadTransition && !(after && after.transition);
      const nextMoved = nextStartBefore !== null && next && next.start !== nextStartBefore;
      return { ok: cleared || nextMoved, raw };
    }
  },
  moveClip: {
    clipParam: 'clipId', idParams: ['clipId', 'trackId'], times: ['newStart'],
    validate: validateMoveClip,
    run(p) {
      const raw = store.moveClip(p.clipId, p.newStart, p.trackId !== undefined ? p.trackId : null);
      return { ok: raw === true, raw };
    }
  },
  splitClip: {
    clipParam: 'clipId', idParams: ['clipId'], times: ['t'],
    validate(p) {
      let err = keyError(p, 'splitClip', ['clipId', 't']);
      if (err) return err;
      if (!isStr(p.clipId)) return 'splitClip: clipId must be a non-empty string';
      if (!isNum(p.t) || p.t < 0) return 'splitClip: t must be a finite number >= 0';
      return null;
    },
    run(p) {
      const clip = store.getClip(p.clipId);
      if (!clip) return { ok: false, raw: null };
      const b = store.splitClipAt(clip, p.t);
      return { ok: !!b, raw: b, created: b ? [b.id] : [] };
    }
  },
  deleteClip: {
    clipParam: 'clipId', idParams: ['clipId'], times: [],
    validate(p) {
      let err = keyError(p, 'deleteClip', ['clipId']);
      if (err) return err;
      return isStr(p.clipId) ? null : 'deleteClip: clipId must be a non-empty string';
    },
    run(p) {
      // Deterministic single-clip delete composed from store ops: the store
      // only deletes via deleteSelection(), which is selection-driven. Select
      // exactly this clip (non-additive: also clears any selectedTransition)
      // then delete. Locked track -> deleteSelection false (M-09) -> replay
      // aborts + rolls back. Side effect (documented): selection is cleared
      // by the delete itself, exactly as a manual delete.
      store.clearSelection();
      store.selectClip(p.clipId);
      const raw = store.deleteSelection();
      return { ok: raw === true, raw };
    }
  },
  duplicateClip: {
    clipParam: 'clipId', idParams: ['clipId'], times: [],
    validate(p) {
      let err = keyError(p, 'duplicateClip', ['clipId']);
      if (err) return err;
      return isStr(p.clipId) ? null : 'duplicateClip: clipId must be a non-empty string';
    },
    run(p) {
      const c = store.duplicateClip(p.clipId);
      return { ok: !!c, raw: c, created: c ? [c.id] : [] };
    }
  },
  clearTrack: {
    clipParam: null, idParams: ['trackId'], times: [],
    validate(p) {
      let err = keyError(p, 'clearTrack', ['trackId']);
      if (err) return err;
      return isStr(p.trackId) ? null : 'clearTrack: trackId must be a non-empty string';
    },
    run: boolRun((p) => store.clearTrack(p.trackId))
  },
  setTrackProp: {
    clipParam: null, idParams: ['trackId'], times: [],
    validate: validateSetTrackProp,
    run(p) {
      // store.setTrackProp returns undefined whether or not the track exists;
      // resolve first so a missing track is a clean op failure.
      if (!store.getTrack(p.trackId)) return { ok: false, raw: undefined };
      store.setTrackProp(p.trackId, p.key, p.value);
      return { ok: true, raw: undefined };
    }
  },
  setClipFit: {
    clipParam: 'clipId', idParams: ['clipId'], times: [],
    validate(p) {
      let err = keyError(p, 'setClipFit', ['clipId', 'fit']);
      if (err) return err;
      if (!isStr(p.clipId)) return 'setClipFit: clipId must be a non-empty string';
      if (!FIT_IDS.includes(p.fit)) {
        return `setClipFit: fit "${String(p.fit).slice(0, 24)}" is not a known fit mode`;
      }
      return null;
    },
    run: boolRun((p) => store.setClipFit(p.clipId, p.fit))
  },
  replaceSegmentWithAudio: {
    clipParam: 'clipId', idParams: ['clipId', 'mediaId'],
    times: ['segStart', 'segEnd'],
    validate: validateReplaceSegment,
    run(p) {
      // The store's own S47 pre-pass throws on bad state (nothing mutates);
      // the null return is the no-intersection case (before pushHistory).
      const r = store.replaceSegmentWithAudio(p.clipId, p.segStart, p.segEnd, p.mediaId, p.opts || {});
      return { ok: !!r, raw: r, created: r ? [r.placedClipId, ...r.fragmentIds] : [] };
    }
  }
};

export const OP_NAMES = Object.freeze(Object.keys(REG));

// --------------------------- recording session ------------------------------
let session = null; // { name, anchor: {clipId, startAtRecord} | null, ops: [] }

export function isRecording() { return !!session; }

export function startRecording(name, opts = {}) {
  if (session) throw new Error('macro: a recording session is already active (stop or reset it first)');
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('macro: recording name must be a non-empty string');
  }
  if (name.trim().length > MACRO_NAME_MAX) {
    throw new Error(`macro: recording name must be <= ${MACRO_NAME_MAX} chars`);
  }
  const o = isObj(opts) ? opts : (() => { throw new Error('macro: startRecording opts must be a plain object'); })();
  let anchor = null;
  if (o.anchorClipId !== undefined) {
    if (!isStr(o.anchorClipId)) throw new Error('macro: anchorClipId must be a non-empty string');
    const clip = store.getClip(o.anchorClipId);
    if (!clip) throw new Error(`macro: anchor clip not found: "${o.anchorClipId.slice(0, 40)}"`);
    anchor = { clipId: o.anchorClipId, startAtRecord: clip.start };
  }
  session = { name: name.trim(), anchor, ops: [] };
}

export function stopRecording() {
  if (!session) throw new Error('macro: no recording session is active');
  const s = session;
  session = null;
  const macro = { name: s.name, version: MACRO_VERSION, ops: jsonClone(s.ops, 'recording') };
  if (s.anchor) macro.anchor = s.anchor;
  return Object.freeze(macro);
}

export function resetRecording() {
  const had = !!session;
  session = null;
  return had;
}

// Live view of the active session's op list (deep-cloned; the GUI may render
// it without risking session state). null when no session is active.
export function recordingOps() {
  return session ? jsonClone(session.ops, 'recording') : null;
}

// Programmatic single-op capture (the task's record(opName, params)): appends
// a validated op to the ACTIVE session WITHOUT executing it. Hand-recorded
// creator ops cannot capture generated ids (nothing ran), so later ops that
// reference them will fail their bind at replay time (refused, not applied).
export function recordOp(opName, params) {
  if (!session) throw new Error('macro.recordOp: no recording session is active');
  if (!Object.hasOwn(REG, opName)) {
    throw new Error(`macro.recordOp: unknown op "${String(opName).slice(0, 40)}" (known: ${OP_NAMES.join(', ')})`);
  }
  if (!isObj(params)) throw new Error(`macro.${opName}: params must be a plain object`);
  const err = REG[opName].validate(params);
  if (err) throw new Error(err);
  session.ops.push({ op: opName, params: jsonClone(params, opName) });
}

// ------------------------------ wrappers ------------------------------------
// The strict GUI-facing surface (S54-B wires the editing UI through these).
// Contract per wrapper: validate params (throw on junk - nothing mutates),
// delegate to the store, and - ONLY while a recording session is active and
// the op actually mutated - append { op, params (JSON-cloned), created? }.
// Outside a session: pure pass-through with the store's own return values.

function capture(opName, p, r) {
  if (session && r.ok) {
    const op = { op: opName, params: jsonClone(p, opName) };
    if (r.created && r.created.length) op.created = r.created;
    session.ops.push(op);
  }
  return r.raw;
}

function jsonClone(v, what) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    throw new Error(`macro ${what}: params are not JSON-serializable (undefined/circular/BigInt values cannot be recorded)`);
  }
}

export function addTrack(kind) {
  const p = { kind };
  const err = REG.addTrack.validate(p);
  if (err) throw new Error(err);
  return capture('addTrack', p, REG.addTrack.run(p));
}

export function removeTrack(trackId) {
  const p = { trackId };
  const err = REG.removeTrack.validate(p);
  if (err) throw new Error(err);
  return capture('removeTrack', p, REG.removeTrack.run(p));
}

export function addClipToTrack(trackId, mediaId, start) {
  const p = { trackId, mediaId, start };
  const err = REG.addClipToTrack.validate(p);
  if (err) throw new Error(err);
  return capture('addClipToTrack', p, REG.addClipToTrack.run(p));
}

export function setClipProp(clipId, key, value) {
  const p = { clipId, key, value };
  const err = REG.setClipProp.validate(p);
  if (err) throw new Error(err);
  return capture('setClipProp', p, REG.setClipProp.run(p));
}

export function setClipDuration(clipId, duration) {
  const p = { clipId, duration };
  const err = REG.setClipDuration.validate(p);
  if (err) throw new Error(err);
  return capture('setClipDuration', p, REG.setClipDuration.run(p));
}

export function setClipInPoint(clipId, inPoint) {
  const p = { clipId, inPoint };
  const err = REG.setClipInPoint.validate(p);
  if (err) throw new Error(err);
  return capture('setClipInPoint', p, REG.setClipInPoint.run(p));
}

export function setTransition(clipId, patch) {
  const p = { clipId, patch };
  const err = REG.setTransition.validate(p);
  if (err) throw new Error(err);
  return capture('setTransition', p, REG.setTransition.run(p));
}

export function moveClip(clipId, newStart, newTrackId = null) {
  const p = { clipId, newStart };
  if (newTrackId !== null && newTrackId !== undefined) p.trackId = newTrackId;
  const err = REG.moveClip.validate(p);
  if (err) throw new Error(err);
  return capture('moveClip', p, REG.moveClip.run(p));
}

export function splitClip(clipId, t) {
  const p = { clipId, t };
  const err = REG.splitClip.validate(p);
  if (err) throw new Error(err);
  return capture('splitClip', p, REG.splitClip.run(p));
}

export function deleteClip(clipId) {
  const p = { clipId };
  const err = REG.deleteClip.validate(p);
  if (err) throw new Error(err);
  return capture('deleteClip', p, REG.deleteClip.run(p));
}

export function duplicateClip(clipId) {
  const p = { clipId };
  const err = REG.duplicateClip.validate(p);
  if (err) throw new Error(err);
  return capture('duplicateClip', p, REG.duplicateClip.run(p));
}

export function clearTrack(trackId) {
  const p = { trackId };
  const err = REG.clearTrack.validate(p);
  if (err) throw new Error(err);
  return capture('clearTrack', p, REG.clearTrack.run(p));
}

export function setTrackProp(trackId, key, value) {
  const p = { trackId, key, value };
  const err = REG.setTrackProp.validate(p);
  if (err) throw new Error(err);
  return capture('setTrackProp', p, REG.setTrackProp.run(p));
}

export function setClipFit(clipId, fit) {
  const p = { clipId, fit };
  const err = REG.setClipFit.validate(p);
  if (err) throw new Error(err);
  return capture('setClipFit', p, REG.setClipFit.run(p));
}

export function replaceSegmentWithAudio(clipId, segStart, segEnd, mediaId, opts = {}) {
  const p = { clipId, segStart, segEnd, mediaId };
  if (opts !== undefined && opts !== null) p.opts = opts;
  const err = REG.replaceSegmentWithAudio.validate(p);
  if (err) throw new Error(err);
  return capture('replaceSegmentWithAudio', p, REG.replaceSegmentWithAudio.run(p));
}

// ------------------------- macro construction -------------------------------
// A macro = { name, version, ops[, anchor] } - pure JSON. Unknown envelope
// keys are tolerated (forward-compat metadata for the GUI/persistence); op
// objects and params are strict (junk refuses).

function validateOpObject(op, i) {
  if (!isObj(op)) throw new Error(`macro: op[${i}] must be an object`);
  for (const k of Object.keys(op)) {
    if (k !== 'op' && k !== 'params' && k !== 'created') {
      throw new Error(`macro: op[${i}] has unknown key "${k}" (allowed: op, params, created)`);
    }
  }
  if (typeof op.op !== 'string' || !Object.hasOwn(REG, op.op)) {
    throw new Error(`macro: op[${i}] has unknown op "${String(op.op).slice(0, 40)}" (known: ${OP_NAMES.join(', ')})`);
  }
  if (!isObj(op.params)) throw new Error(`macro: op[${i}] (${op.op}) params must be a plain object`);
  const err = REG[op.op].validate(op.params);
  if (err) throw new Error(err);
  if (op.created !== undefined) {
    if (!Array.isArray(op.created) || !op.created.every(isStr)) {
      throw new Error(`macro: op[${i}] (${op.op}) created must be an array of non-empty strings`);
    }
  }
}

// Validate a raw op-list (array). Throws on the first junk entry; returns
// nothing. Exported for the GUI (list preview / import validation) and tests.
export function validateOpList(ops) {
  if (!Array.isArray(ops)) throw new Error('macro: op-list must be an array');
  ops.forEach(validateOpObject);
}

function validateAnchor(anchor, where) {
  if (!isObj(anchor)) throw new Error(`macro: ${where}anchor must be an object`);
  for (const k of Object.keys(anchor)) {
    if (k !== 'clipId' && k !== 'startAtRecord') {
      throw new Error(`macro: ${where}anchor has unknown key "${k}" (allowed: clipId, startAtRecord)`);
    }
  }
  if (!isStr(anchor.clipId)) throw new Error(`macro: ${where}anchor.clipId must be a non-empty string`);
  if (!isNum(anchor.startAtRecord) || anchor.startAtRecord < 0) {
    throw new Error(`macro: ${where}anchor.startAtRecord must be a finite number >= 0`);
  }
}

// defineMacro(name, ops): programmatic construction (tests, GUI import).
// No anchor - batch-apply requires a macro recorded with an anchor clip.
export function defineMacro(name, ops) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('macro: name must be a non-empty string');
  if (name.trim().length > MACRO_NAME_MAX) throw new Error(`macro: name must be <= ${MACRO_NAME_MAX} chars`);
  validateOpList(ops);
  return Object.freeze({ name: name.trim(), version: MACRO_VERSION, ops: jsonClone(ops, 'defineMacro') });
}

export function serializeMacro(macro) {
  const m = isObj(macro) ? macro : (() => { throw new Error('macro: serializeMacro expects a macro object'); })();
  if (typeof m.name !== 'string' || !m.name.trim()) throw new Error('macro: name must be a non-empty string');
  if (m.version !== MACRO_VERSION) throw new Error(`macro: version must be ${MACRO_VERSION}`);
  if (m.anchor !== undefined) validateAnchor(m.anchor, 'serialize: ');
  validateOpList(m.ops);
  return JSON.stringify(m);
}

export function parseMacro(json) {
  let doc;
  try {
    doc = typeof json === 'string' ? JSON.parse(json) : json;
  } catch {
    throw new Error('macro: not valid JSON');
  }
  if (!isObj(doc)) throw new Error('macro: expected a macro object');
  if (typeof doc.name !== 'string' || !doc.name.trim()) throw new Error('macro: name must be a non-empty string');
  if (doc.name.trim().length > MACRO_NAME_MAX) throw new Error(`macro: name must be <= ${MACRO_NAME_MAX} chars`);
  if (doc.version !== MACRO_VERSION) {
    throw new Error(`macro: unsupported macro version ${JSON.stringify(doc.version)} (engine writes ${MACRO_VERSION})`);
  }
  if (doc.anchor !== undefined) validateAnchor(doc.anchor, 'parse: ');
  validateOpList(doc.ops);
  const macro = { name: doc.name.trim(), version: MACRO_VERSION, ops: jsonClone(doc.ops, 'parseMacro') };
  if (doc.anchor !== undefined) macro.anchor = { clipId: doc.anchor.clipId, startAtRecord: doc.anchor.startAtRecord };
  return Object.freeze(macro);
}

// ------------------------------- replay -------------------------------------
function refNow(kind, id) {
  if (kind === 'clip') return !!store.getClip(id);
  if (kind === 'track') return !!store.getTrack(id);
  return !!store.getMedia(id); // media
}
const kindOf = (param) => (param === 'trackId' ? 'track' : param === 'mediaId' ? 'media' : 'clip');

function extractIdMap(im) {
  if (im === undefined || im === null) return {};
  if (!isObj(im)) throw new Error('macro: opts.idMap must be a plain object');
  for (const [k, v] of Object.entries(im)) {
    if (!isStr(k) || !isStr(v)) throw new Error('macro: opts.idMap must map non-empty strings to non-empty strings');
  }
  return { ...im };
}

// Normalize the replay input to { name, anchor?, ops } with the op list
// deep-cloned (replay NEVER writes to the caller's array/objects).
function normalizeReplayInput(input) {
  if (Array.isArray(input)) {
    validateOpList(input);
    return { name: '(op list)', anchor: null, ops: jsonClone(input, 'replay') };
  }
  if (!isObj(input)) {
    throw new Error('macro replay: expected a macro object { name, version, ops } or a raw op-list array');
  }
  if (typeof input.name !== 'string' || !input.name.trim()) throw new Error('macro replay: macro name must be a non-empty string');
  if (input.version !== MACRO_VERSION) {
    throw new Error(`macro replay: unsupported macro version ${JSON.stringify(input.version)} (engine writes ${MACRO_VERSION})`);
  }
  if (input.anchor !== undefined) validateAnchor(input.anchor, 'replay: ');
  validateOpList(input.ops);
  const macro = { name: input.name.trim(), anchor: input.anchor ? { ...input.anchor } : null, ops: jsonClone(input.ops, 'replay') };
  return macro;
}

// Build the params actually executed for one op: deep clone (input purity),
// anchor->target retarget, bind-table id substitution, batch time shift.
function substitute(params, spec, ctx) {
  const p = JSON.parse(JSON.stringify(params));
  if (ctx.targetId && spec.clipParam && p[spec.clipParam] === ctx.anchorId) {
    p[spec.clipParam] = ctx.targetId;
  }
  for (const k of spec.idParams) {
    const v = p[k];
    if (typeof v === 'string' && Object.hasOwn(ctx.bind, v)) p[k] = ctx.bind[v];
  }
  if (ctx.delta) {
    const times = typeof spec.times === 'function' ? spec.times(p) : spec.times;
    for (const k of times || []) {
      if (typeof p[k] === 'number') p[k] = p[k] + ctx.delta;
    }
  }
  return p;
}

function takeSnapshot() {
  return {
    json: JSON.stringify(store.state.project),
    selection: [...store.state.selection],
    selectedTransition: store.state.selectedTransition,
    dirty: store.state.dirty
  };
}

// Exact rollback: walk the aborted ops' history steps back off the undo
// stack, then restore project/selection/selectedTransition/dirty from the
// snapshot and re-emit. (Each successful op pushed exactly one history step -
// the registry's falsy-return audit guarantees it.)
function rollback(snap, applied) {
  for (let i = 0; i < applied; i++) {
    if (!store.undo()) break;
  }
  store.state.project = JSON.parse(snap.json);
  store.state.selection = new Set(snap.selection);
  store.state.selectedTransition = snap.selectedTransition;
  store.state.dirty = snap.dirty;
  store.emit('change');
  store.emit('selection');
}

// Batch classification: which ops run once (before the passes) and which run
// per target. Deterministic single walk in list order: an op's class depends
// only on the anchor and the classes/created-ids of STRICTLY EARLIER ops.
function classifyBatch(ops, anchorClipId) {
  const onceCreated = new Set();
  const passCreated = new Set();
  const onceOps = [];
  const passOps = [];
  for (const op of ops) {
    const spec = REG[op.op];
    let isPass;
    if (!spec.clipParam) {
      isPass = false; // no clip reference at all
    } else {
      const v = op.params[spec.clipParam];
      if (v === anchorClipId) isPass = true;
      else if (onceCreated.has(v)) isPass = false;
      else if (passCreated.has(v)) isPass = true;
      else isPass = false; // third-party existing clip: runs once, unadjusted
    }
    (isPass ? passOps : onceOps).push(op);
    if (op.created) {
      for (const c of op.created) (isPass ? passCreated : onceCreated).add(c);
    }
  }
  return { onceOps, passOps };
}

export function replay(macroOrOps, opts = {}) {
  if (isRecording()) {
    throw new Error('macro replay: a recording session is active - stop or reset it before replaying');
  }
  const o = isObj(opts) ? opts : (() => { throw new Error('macro replay: opts must be a plain object'); })();
  const mode = o.mode === undefined ? 'literal' : o.mode;
  if (mode !== 'literal' && mode !== 'batch') {
    throw new Error(`macro replay: opts.mode must be "literal" or "batch" (got ${JSON.stringify(mode)})`);
  }
  const idMap = extractIdMap(o.idMap);
  let targets = null;
  if (mode === 'batch') {
    if (!Array.isArray(o.targets) || !o.targets.length || !o.targets.every(isStr)) {
      throw new Error('macro batch: opts.targets must be a non-empty array of clip ids');
    }
    targets = o.targets;
  } else if (o.targets !== undefined) {
    throw new Error('macro replay: opts.targets is only valid in batch mode');
  }
  const macro = normalizeReplayInput(macroOrOps);
  const ops = macro.ops;

  // ------------------------- pre-pass (refuse junk) -------------------------
  // Every id reference must resolve BEFORE the first mutation: current
  // project, opts.idMap, or a created id of a strictly earlier op. Batch
  // additionally exempts the anchor clip (it is retargeted, never resolved)
  // and requires the anchor metadata + existing targets.
  if (mode === 'batch') {
    if (!macro.anchor) {
      throw new Error('macro batch: this macro has no anchor clip - record it with startRecording(name, {anchorClipId}) to enable batch-apply');
    }
    for (const t of targets) {
      if (!refNow('clip', t)) {
        throw new Error(`macro batch: target clip not found: "${t.slice(0, 40)}" (nothing has been applied)`);
      }
    }
  }
  const createdSeen = new Set();
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const spec = REG[op.op];
    for (const k of spec.idParams) {
      const v = op.params[k];
      if (typeof v !== 'string') continue; // schema already type-checked
      if (mode === 'batch' && spec.clipParam === k && v === macro.anchor.clipId) continue;
      if (refNow(kindOf(k), v)) continue;
      const mapped = idMap[v];
      if (mapped && refNow(kindOf(k), mapped)) continue;
      if (createdSeen.has(v)) continue;
      throw new Error(`macro replay pre-pass: op ${i} (${op.op}): ${k} "${v.slice(0, 40)}" resolves to no ${kindOf(k)} in the project, in opts.idMap, or among earlier ops' created ids - refusing to replay (nothing has been applied)`);
    }
    for (const c of op.created || []) createdSeen.add(c);
  }

  if (!ops.length) {
    return { mode, name: macro.name, applied: 0, bindings: { ...idMap }, targets: mode === 'batch' ? targets.slice() : undefined };
  }

  // ------------------------------ execution ---------------------------------
  const snap = takeSnapshot();
  const B0 = { ...idMap };
  let applied = 0;
  const exec = (op, ctx) => {
    const p = substitute(op.params, REG[op.op], ctx);
    let r;
    try {
      r = REG[op.op].run(p);
    } catch (e) {
      throw new Error(`op "${op.op}" threw during replay: ${e && e.message ? e.message : e}`);
    }
    if (!r.ok) {
      throw new Error(`op "${op.op}" did not mutate the project (the macro no longer matches the project state)`);
    }
    applied++;
    if (r.created && r.created.length && op.created) {
      // Positional correspondence: the store builds placed/fragment ids in a
      // fixed order, identical at record time and replay time.
      const n = Math.min(r.created.length, op.created.length);
      for (let i = 0; i < n; i++) ctx.bind[op.created[i]] = r.created[i];
    }
  };

  try {
    if (mode === 'literal') {
      const ctx = { bind: B0, delta: 0, targetId: null, anchorId: null };
      for (const op of ops) exec(op, ctx);
    } else {
      const { onceOps, passOps } = classifyBatch(ops, macro.anchor.clipId);
      const onceCtx = { bind: B0, delta: 0, targetId: null, anchorId: null };
      for (const op of onceOps) exec(op, onceCtx);
      for (const t of targets) {
        const T = store.getClip(t); // pre-pass guaranteed existence
        const delta = T.start - macro.anchor.startAtRecord;
        const passBind = { ...B0 };
        const passCtx = { bind: passBind, delta, targetId: T.id, anchorId: macro.anchor.clipId };
        for (const op of passOps) exec(op, passCtx);
      }
    }
  } catch (e) {
    rollback(snap, applied);
    throw new Error(`macro replay aborted: ${e.message} - the project was restored to its pre-replay state (the aborted ops' undo steps were rolled back; the redo stack may retain the aborted intermediates)`);
  }

  return {
    mode,
    name: macro.name,
    applied,
    bindings: B0,
    targets: mode === 'batch' ? targets.slice() : undefined
  };
}