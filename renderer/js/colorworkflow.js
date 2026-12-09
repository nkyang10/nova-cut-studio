// renderer/js/colorworkflow.js - color workflow engine (Sprint 74A: Color
// Workflow / Group Grading, phase 9 deep color; research N43: Premiere's Color
// workspace grades at three levels - sequence, group, clip - and matches B-roll
// shots to an A-roll reference).
//
// Pure ESM. The ONLY imports are stable, pre-existing exports (all read-only
// compositions - none of these modules is modified here):
//   color.js      - normalizeClipColor / normalizeLut / lutById (the S10 model
//                   of record; a concurrent agent S72-A appends new keys to
//                   color.js and this engine deliberately depends on NONE of
//                   them - only the four stable knobs + on + lut).
//   colormatch.js - frameStats / matchCorrection / matchClipColor (the S71-A
//                   engine, composed WITH for B-roll auto-match).
//   looks.js      - applyLooksToGroup (the S73-A engine, composed WITH for
//                   look-id grades; it landed during S74-A).
//
// WHAT THIS IS
//   The pure model of a group-grading workflow. The engine shapes per-clip
//   color updates as DATA; the GUI (S74-B) owns the history stack:
//
//     groupGrade(clipIds, grade, project, opts?)
//       -> { updates: [{ clipId, color }], warnings: [string] }
//
//     autoMatchBRoll(bridgeIds, refClipId, project, opts?)
//       -> { updates: [{ clipId, color }],
//            corrections: [{ clipId, correction }],
//            warnings: [string] }
//
//   ONE UNDO STEP CONTRACT: one call grades/matches ONE group; the GUI applies
//   ALL of updates in ONE pushHistory (setClipProp('color', color) per entry,
//   then a single history commit). updates are plain JSON-serializable records
//   - no functions, no DOM, no store references - so undo/redo replays them
//   byte-identically. The engine never mutates its inputs and never touches
//   FFmpeg, the DOM or the store.
//
// GROUP-GRADE MODEL (groupGrade)
//   grade is EITHER a color-model patch object OR a look-id string:
//
//   Patch (overlay semantics, mirroring store.setClipProp('color') merge):
//     - Keys present in the patch override the clip's normalized color; keys
//       absent are kept (a clip's lut survives an exposure-only patch).
//     - Stable keys only: on (boolean), exposure/contrast/saturation/
//       temperature (-1..1; color.js toNum coercion + clamp, junk warned),
//       lut (normalizeLut). Unknown keys are ignored WITH a warning; junk
//       values are ignored/clamped WITH a warning (never fatal).
//     - on-resolution: an explicit patch.on wins; otherwise the result is on
//       when the base was on OR the overlaid grade is non-neutral (any knob
//       != 0 or lut != 'none') - group grading "just works" on off clips.
//     - A patch with no usable knob warns and yields NO updates.
//
//   Look id (string), in priority order:
//     - opts.looksResolver(lookId, normalizedCurrentColor, clip) - a GUI hook
//       (S74-B); a junk or throwing resolver degrades just its clip.
//     - looks.js applyLooksToGroup: the built-in registry + opts.looks library
//       entries; the look patch overlays each clip's normalized color (patch
//       keys override, absent keys keep the base) and forces on:true - the
//       S73-A group semantics. Per-state warnings are re-prefixed with the
//       clip id. applyLooksToGroup refuses unknown looks loudly
//       (all-or-nothing); that refusal falls through to the next step.
//     - The stable LUT pack fallback: an id looks.js does not know may still
//       be a LUT_PACK id -> the clip gets lut: id, on: true, knobs kept.
//     - An id that is neither warns ONCE per call and yields no updates.
//     opts.library (LUT library entries) passes through to the looks engine
//     for library-entry LUT references.
//
//   clipIds: a group is selected clip ids, a track's clips, or the whole
//   sequence - the GUI resolves those to ids (resolveGroup() dedupes and
//   validates them against the project); the engine grades exactly the ids it
//   is given, in order, duplicates collapsed first-occurrence. Unknown ids
//   warn and are skipped; non-string/junk entries warn and are skipped. Clips
//   on ANY track (video or audio) resolve the same way.
//
// B-ROLL AUTO-MATCH (autoMatchBRoll)
//   Matching aligns each B-roll (bridge) clip to an A-roll reference clip via
//   colormatch. The caller samples the frames (the S71-B workflow) and passes
//   them in - the engine never decodes pixels itself:
//     opts.frames - { [clipId]: frame } in the colormatch pixels shape
//                   (frameStats measures them; its warnings pass through).
//     opts.stats  - { [clipId]: frameStats-result } pre-computed; takes
//                   priority over frames for the same clip.
//     opts.match  - match constants override passed straight to
//                   colormatch.matchCorrection.
//   Per bridge clip: correction = matchCorrection(src, ref), color =
//   matchClipColor(clip.color, correction) (the S71-A compose: existing lut
//   kept, on forced true, knobs overlaid). The reference clip must exist and
//   have data; it is skipped (warned) if listed among the bridges. Clips
//   without data warn and are skipped - the rest still match. corrections[]
//   mirrors updates[] (same order) with the raw knob deltas so the GUI can
//   explain/preview the move; updates[] is what ONE pushHistory applies.
//
// GRADE RECIPES (the group-grade library shape)
//   serializeGrade(grade)     -> { ok, recipe, warnings }
//     recipe = { version: 1, kind: 'patch', patch: {clean knobs} }
//            | { version: 1, kind: 'look', lookId: '...' }
//     Plain JSON data (round-trip stable) serializing the group-grade INTENT,
//     so a library entry can be stored/shared and replayed on any project.
//     The look id is NOT validated against today's registry - it may name a
//     library look that is not loaded at serialize time; validation happens
//     at apply time.
//   parseGradeRecipe(recipe)  -> { ok, grade, warnings }
//     The inverse: validates the recipe and returns the grade for groupGrade.
//     Junk recipes fail with ok:false + warnings, never throw.
//
// PURITY: every function is deterministic; frozen inputs are never mutated;
// results are fresh objects on every call; junk degrades with warnings and
// never throws.

import { normalizeClipColor, normalizeLut, lutById } from './color.js';
import { frameStats, matchCorrection, matchClipColor } from './colormatch.js';
import { applyLooksToGroup } from './looks.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// color.js toNum semantics: numbers pass, non-empty strings coerce, everything
// else (null/bool/objects/blank) is NaN -> "unavailable".
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const KNOBS = ['exposure', 'contrast', 'saturation', 'temperature'];
const GRADE_KEYS = new Set([...KNOBS, 'on', 'lut']);
const describe = (v) => JSON.stringify(String(v)).slice(0, 30);

// ---------- project clip index ----------
// clipId -> clip, first occurrence wins across tracks. A junk project (no
// tracks array) returns null with one warning. Unreferenceable junk clips (no
// string id) are skipped silently - they can never be named by a group.
function clipIndex(project, w) {
  if (!isObj(project) || !Array.isArray(project.tracks)) {
    w('project has no tracks array; no clip can be resolved.');
    return null;
  }
  const index = new Map();
  for (const t of project.tracks) {
    if (!isObj(t) || !Array.isArray(t.clips)) {
      w('a project track is not a usable track object; skipped.');
      continue;
    }
    for (const c of t.clips) {
      if (!isObj(c) || typeof c.id !== 'string' || !c.id) continue;
      if (index.has(c.id)) {
        w(`duplicate clip id "${c.id}" in the project; the first occurrence wins.`);
        continue;
      }
      index.set(c.id, c);
    }
  }
  return index;
}

// Validated + deduped group ids, first-occurrence order. Junk entries warn and
// are skipped. Returns null when clipIds itself is not an array.
function resolveIds(clipIds, w) {
  if (!Array.isArray(clipIds)) {
    w('clip ids are not an array; nothing to do.');
    return null;
  }
  const ids = [];
  const seen = new Set();
  for (const raw of clipIds) {
    if (typeof raw !== 'string' || !raw) {
      w(`clip id ${describe(raw)} is not a non-empty string; skipped.`);
      continue;
    }
    if (seen.has(raw)) continue; // duplicates collapse silently: a group is a set
    seen.add(raw);
    ids.push(raw);
  }
  return ids;
}

// A color state is non-neutral when any knob departs from 0 or a LUT is set.
const isNonNeutral = (color) =>
  KNOBS.some(k => color[k] !== 0) || color.lut !== 'none';

// ---------- grade patch extraction ----------
// Pulls the STABLE color-model keys out of an untrusted grade patch: values
// validated/clamped with color.js semantics (warnings via w), unknown keys
// ignored with a warning, absent keys stay absent (overlay semantics need the
// key set). -0 normalises to 0 (house JSON cleanliness, r3 precedent).
function extractPatch(grade, w) {
  const patch = {};
  for (const key of Object.keys(grade)) {
    if (!GRADE_KEYS.has(key)) {
      w(`grade patch key "${key.slice(0, 20)}" is not a color knob; ignored.`);
      continue;
    }
    if (key === 'on') {
      if (typeof grade.on === 'boolean') patch.on = grade.on;
      else w('grade patch "on" is not a boolean; ignored.');
      continue;
    }
    const raw = grade[key];
    if (raw === undefined) continue; // an explicit-undefined key stays absent
    if (key === 'lut') {
      patch.lut = normalizeLut(raw, w);
      continue;
    }
    const n = toNum(raw);
    if (!Number.isFinite(n)) {
      w(`grade patch ${key} ${describe(raw)} is not a finite number; ignored.`);
      continue;
    }
    const clamped = clamp1(n);
    if (clamped !== n) w(`grade patch ${key} ${n} clamped to ${clamped}.`);
    patch[key] = clamped === 0 ? 0 : clamped;
  }
  return patch;
}

const patchHasUsableKeys = (patch) =>
  typeof patch.on === 'boolean'
  || KNOBS.some(k => patch[k] !== undefined)
  || patch.lut !== undefined;

// Overlay one extracted patch onto a clip's normalized color. Explicit patch.on
// wins; otherwise the grade auto-enables when the RESULT is non-neutral.
function patchColor(clip, patch, w) {
  const base = normalizeClipColor(clip.color, w);
  const out = { ...base };
  for (const k of KNOBS) if (patch[k] !== undefined) out[k] = patch[k];
  if (patch.lut !== undefined) out.lut = patch.lut;
  out.on = typeof patch.on === 'boolean' ? patch.on : (base.on || isNonNeutral(out));
  return out;
}

// ---------- (1) group grade ----------
export function groupGrade(clipIds, grade, project, opts = {}) {
  const warnings = [];
  const w = (m) => warnings.push(m);
  const updates = [];
  const o = isObj(opts) ? opts : {};

  // ---- resolve the grade FIRST: a grade that cannot resolve means no work
  let kind = null;        // 'patch' | 'look'
  let patch = null;       // the extracted clean patch
  let lookId = null;      // the trimmed look id
  if (typeof grade === 'string') {
    lookId = grade.trim();
    if (!lookId) {
      w('look id is empty; nothing to grade.');
      return { updates, warnings };
    }
    kind = 'look';
  } else if (isObj(grade)) {
    patch = extractPatch(grade, w);
    if (!patchHasUsableKeys(patch)) {
      w('the grade patch carries no usable color knobs; nothing to grade.');
      return { updates, warnings };
    }
    kind = 'patch';
  } else {
    w('grade is not a color patch object or a look id; nothing to grade.');
    return { updates, warnings };
  }

  // ---- resolve the group
  const ids = resolveIds(clipIds, w);
  if (ids === null) return { updates, warnings };
  if (!ids.length) {
    if (clipIds.length) w('no valid clip ids in the group; nothing to grade.');
    return { updates, warnings };
  }
  const index = clipIndex(project, w);
  if (!index) return { updates, warnings };

  // ---- resolve the clips FIRST (the looks engine batches whole groups)
  const known = []; // { id, clip } in group order
  for (const id of ids) {
    const clip = index.get(id);
    if (!clip) {
      w(`clip "${id}" is not in the project; skipped.`);
      continue;
    }
    known.push({ id, clip });
  }
  if (!known.length) return { updates, warnings };

  // ---- patch: per-clip overlay
  if (kind === 'patch') {
    for (const { id, clip } of known) {
      updates.push({ clipId: id, color: patchColor(clip, patch, w) });
    }
    return { updates, warnings };
  }

  // ---- look id: the GUI override hook wins when wired
  if (typeof o.looksResolver === 'function') {
    for (const { id, clip } of known) {
      const base = normalizeClipColor(clip.color, w);
      let out = null;
      try {
        out = o.looksResolver(lookId, base, clip);
      } catch (e) {
        w(`the looks resolver threw for "${lookId}": ${e && e.message ? e.message : String(e)}; clip skipped.`);
        continue;
      }
      if (!isObj(out)) {
        w(`the looks resolver returned no color state for "${lookId}"; clip skipped.`);
        continue;
      }
      updates.push({ clipId: id, color: normalizeClipColor(out, w) });
    }
    return { updates, warnings };
  }

  // ---- looks.js compose (the S73-A engine): applyLooksToGroup batches the
  // whole group - the look patch overlays each normalized state and on is
  // forced true. It refuses unknown looks loudly (all-or-nothing); that
  // refusal falls through to the stable LUT-pack fallback below.
  if (o.looks !== undefined && !Array.isArray(o.looks)) {
    w('opts.looks is not a looks entry array; ignored (use opts.looksResolver for a GUI hook).');
  }
  const idOf = known.map(k => k.id);
  // applyLooksToGroup prefixes per-state warnings with "colorStates[i]: ";
  // map the index back to the clip id so the GUI sees WHERE the repair landed.
  const remap = (m) => {
    const hit = /^colorStates\[(\d+)\]: /.exec(m);
    if (!hit) return m;
    const clipId = idOf[Number(hit[1])];
    return clipId ? `clip "${clipId}": ${m.slice(hit[0].length)}` : m;
  };
  let frozen = null;
  try {
    frozen = applyLooksToGroup(lookId, known.map(k => k.clip.color), {
      looks: Array.isArray(o.looks) ? o.looks : undefined,
      library: o.library,
      warn: (m) => w(remap(m)),
    });
  } catch {
    frozen = null; // an unknown-look refusal -> LUT-pack fallback
  }
  if (Array.isArray(frozen) && frozen.length === known.length) {
    known.forEach(({ id }, i) => updates.push({ clipId: id, color: frozen[i] }));
    return { updates, warnings };
  }
  if (lutById(lookId)) {
    // stable-model fallback: the id is a LUT pack entry - set it, force on,
    // keep the clip's knobs.
    for (const { id, clip } of known) {
      updates.push({ clipId: id, color: { ...normalizeClipColor(clip.color, w), on: true, lut: lookId } });
    }
    return { updates, warnings };
  }
  w(`look "${lookId}" is not a known look or LUT pack id; nothing to grade (pass opts.looks/opts.library for library looks, or wire opts.looksResolver).`);
  return { updates, warnings };
}

// ---------- group resolution helper ----------
// The GUI's bridge from "a track's clips / the whole sequence / the selection"
// to validated group ids: dedupes (first occurrence), splits found ids from
// missing ones, warns on junk entries. Pure; never throws.
export function resolveGroup(clipIds, project) {
  const warnings = [];
  const w = (m) => warnings.push(m);
  const ids = [];
  const missing = [];
  const seen = new Set();
  if (!Array.isArray(clipIds)) {
    w('clip ids are not an array; nothing to resolve.');
    return { ids, missing, warnings };
  }
  const index = clipIndex(project, w);
  const known = index ? (id) => index.has(id) : () => false;
  for (const raw of clipIds) {
    if (typeof raw !== 'string' || !raw) {
      w(`clip id ${describe(raw)} is not a non-empty string; skipped.`);
      continue;
    }
    if (seen.has(raw)) continue;
    seen.add(raw);
    if (known(raw)) ids.push(raw);
    else missing.push(raw);
  }
  return { ids, missing, warnings };
}

// ---------- (2) B-roll auto-match ----------
export function autoMatchBRoll(bridgeIds, refClipId, project, opts = {}) {
  const warnings = [];
  const w = (m) => warnings.push(m);
  const updates = [];
  const corrections = [];
  const o = isObj(opts) ? opts : {};

  if (!Array.isArray(bridgeIds)) {
    w('bridge ids are not an array; nothing to match.');
    return { updates, corrections, warnings };
  }
  if (typeof refClipId !== 'string' || !refClipId) {
    w(`reference clip id ${describe(refClipId)} is not a non-empty string; nothing to match.`);
    return { updates, corrections, warnings };
  }
  if (o.frames !== undefined && !isObj(o.frames)) w('opts.frames is not an object; ignored.');
  if (o.stats !== undefined && !isObj(o.stats)) w('opts.stats is not an object; ignored.');
  let matchOpts = {};
  if (o.match !== undefined) {
    if (isObj(o.match)) matchOpts = o.match;
    else w('opts.match is not an object; using the default match constants.');
  }

  const index = clipIndex(project, w);
  if (!index) return { updates, corrections, warnings };
  const refClip = index.get(refClipId);
  if (!refClip) {
    w(`reference clip "${refClipId}" is not in the project; nothing to match.`);
    return { updates, corrections, warnings };
  }

  // ---- the frame/stats channel (the caller samples pixels; the engine never
  // decodes). stats wins over frames for the same clip. Returns
  // {stats} | {err} (already warned) | {absent}.
  const readStats = (clipId) => {
    const statsMap = isObj(o.stats) ? o.stats : null;
    if (statsMap && statsMap[clipId] !== undefined && statsMap[clipId] !== null) {
      if (isObj(statsMap[clipId])) return { stats: statsMap[clipId] };
      w(`pre-computed stats for clip "${clipId}" are not an object; treated as unavailable.`);
      return { err: true };
    }
    const frames = isObj(o.frames) ? o.frames : null;
    if (frames && frames[clipId] !== undefined && frames[clipId] !== null) {
      const s = frameStats(frames[clipId], w);
      return s ? { stats: s } : { err: true };
    }
    return { absent: true };
  };

  const ref = readStats(refClipId);
  if (!ref.stats) {
    if (ref.absent) {
      w(`reference clip "${refClipId}" has no sampled frame or pre-computed stats (pass opts.frames / opts.stats); nothing to match.`);
    }
    return { updates, corrections, warnings };
  }

  // ---- bridge list: validate, dedupe, drop the reference itself
  const ids = [];
  const seen = new Set();
  let refListed = false;
  for (const raw of bridgeIds) {
    if (typeof raw !== 'string' || !raw) {
      w(`bridge clip id ${describe(raw)} is not a non-empty string; skipped.`);
      continue;
    }
    if (raw === refClipId) { refListed = true; continue; }
    if (seen.has(raw)) continue;
    seen.add(raw);
    ids.push(raw);
  }
  if (refListed) {
    w(`reference clip "${refClipId}" is in the bridge list; it cannot match itself and was skipped.`);
  }
  if (!ids.length) {
    if (bridgeIds.length && !refListed) w('no valid bridge clip ids; nothing to match.');
    return { updates, corrections, warnings };
  }

  // ---- per-clip match (the S71-A compose)
  for (const id of ids) {
    const clip = index.get(id);
    if (!clip) {
      w(`clip "${id}" is not in the project; skipped.`);
      continue;
    }
    const got = readStats(id);
    if (!got.stats) {
      if (got.absent) {
        w(`clip "${id}" has no sampled frame or pre-computed stats; skipped.`);
      }
      continue;
    }
    const correction = matchCorrection(got.stats, ref.stats, matchOpts, w);
    const color = matchClipColor(clip.color, correction, w);
    updates.push({ clipId: id, color });
    corrections.push({ clipId: id, correction });
  }
  return { updates, corrections, warnings };
}

// ---------- (3) grade recipes (the group-grade library shape) ----------
export const GRADE_RECIPE_VERSION = 1;

// Serializes a group-grade INTENT (patch or look id) as plain JSON data. The
// look id is NOT validated against today's registry (it may name a library
// look that is not loaded at serialize time); apply-time validation lives in
// groupGrade.
export function serializeGrade(grade) {
  const warnings = [];
  const w = (m) => warnings.push(m);
  if (typeof grade === 'string') {
    const id = grade.trim();
    if (!id) {
      w('look id is empty; nothing to serialize.');
      return { ok: false, recipe: null, warnings };
    }
    return { ok: true, recipe: { version: GRADE_RECIPE_VERSION, kind: 'look', lookId: id }, warnings };
  }
  if (isObj(grade)) {
    const patch = extractPatch(grade, w);
    if (!patchHasUsableKeys(patch)) {
      w('the grade patch carries no usable color knobs; nothing to serialize.');
      return { ok: false, recipe: null, warnings };
    }
    // clean recipe: only the known, validated keys
    const clean = {};
    if (typeof patch.on === 'boolean') clean.on = patch.on;
    for (const k of KNOBS) if (patch[k] !== undefined) clean[k] = patch[k];
    if (patch.lut !== undefined) clean.lut = patch.lut;
    return { ok: true, recipe: { version: GRADE_RECIPE_VERSION, kind: 'patch', patch: clean }, warnings };
  }
  w('grade is not a color patch object or a look id; nothing to serialize.');
  return { ok: false, recipe: null, warnings };
}

// The inverse of serializeGrade: validates a stored recipe and returns the
// grade for groupGrade. Junk fails with ok:false + warnings, never throws.
export function parseGradeRecipe(recipe) {
  const warnings = [];
  const w = (m) => warnings.push(m);
  const fail = (msg) => { w(msg); return { ok: false, grade: null, warnings }; };
  if (!isObj(recipe)) return fail('recipe is not an object.');
  if (recipe.version !== GRADE_RECIPE_VERSION) {
    return fail(`recipe version ${describe(recipe.version)} is not supported (expected ${GRADE_RECIPE_VERSION}).`);
  }
  if (recipe.kind === 'look') {
    const id = typeof recipe.lookId === 'string' ? recipe.lookId.trim() : '';
    if (!id) return fail('look recipe has no valid look id.');
    return { ok: true, grade: id, warnings };
  }
  if (recipe.kind === 'patch') {
    if (!isObj(recipe.patch)) return fail('patch recipe has no patch object.');
    const patch = extractPatch(recipe.patch, w);
    if (!patchHasUsableKeys(patch)) return fail('patch recipe carries no usable color knobs.');
    return { ok: true, grade: patch, warnings };
  }
  return fail(`recipe kind ${describe(recipe.kind)} is not "look" or "patch".`);
}