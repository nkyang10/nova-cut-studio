// onboarding.js - Onboarding-Model engine for NovaCut Studio (Sprint 118-A,
// task-179). Research signal N66 (ROADMAP-S117-124.md §1): the first-run
// experience is a designed surface; task-anchored guidance beats feature
// tours and a written checklist converts recall into recognition. This module
// is the PURE checklist model the S120 GUI renders: a frozen GOALS registry
// (the 'first-export' spine import -> trim/split -> caption -> export, plus
// the optional multicam/covers/archive side goals), PURE per-step completion
// predicates over the project state + session facts, and the two resolvers
// the GUI consumes (checklistProgress + nextSuggestedStep).
//
// MODULE CONTRACT (house precedent: deliveryspecs.js / archivebundle.js):
// pure ESM, no DOM, no node: imports, NO dependencies at all (not even the
// sibling modules - the registry is self-contained DATA + closures). Inputs
// are never mutated; every function is deterministic (no clocks, no
// randomness, no locale) - identical inputs produce deep-equal output. Junk
// input degrades with warnings instead of throwing, with the same
// hardened-schema patterns as deliveryspecs.js/feedback.js: forbidden
// __proto__/constructor/prototype keys are refused anywhere in the tree,
// nesting is depth-capped. Outputs are deep-frozen (the house engines'
// stance). The engine NEVER touches the DOM, the store, or ui-prefs - it
// only computes over what the GUI hands it.
//
// I18N DISCIPLINE: user-facing strings are NEVER carried here. Every step
// carries labelKey / hintKey / targetKey - single-quoted catalog-style keys
// like 'onboarding.step.first-export.import' (the GUI translates via t() and
// appends the keys x5 across the five catalogs at S120, the S113/S115
// refresh protocols). Every goal carries labelKey 'onboarding.goal.<id>'.
// The static t()-key scanner sees literal keys only - no key is ever built
// dynamically here. The `warnings` arrays carry ENGLISH DIAGNOSTIC strings
// exactly like deliveryspecs.js does (developer-facing diagnostics, not
// catalog strings - the house engine precedent).
//
// SESSION-LIKE FACT SHAPE (documented; the GUI supplies it, the engine only
// COMPUTES over it - ui-prefs discipline 'absent stays absent'):
//   {
//     exportCompleted?: boolean,   // the GUI sets true when an export job
//                                  // completes; the flag rides the house
//                                  // readUiPrefs/writeUiPrefs file (app.js -
//                                  // the tourDone precedent, app.js
//                                  // maybeStartTour/endTour) and the GUI maps
//                                  // it onto this fact. An absent key = not
//                                  // completed (absent stays absent - the
//                                  // engine never reads or writes prefs).
//                                  // STRICT === true: any other value
//                                  // (false / 'true' / 1 / junk) is not-done.
//     visited?: {                  // surface-visit facts: the GUI sets the
//       multicam?: boolean,        // flag when the user opens that surface;
//       covers?: boolean,          // the side-goal steps are keyed on the
//       archive?: boolean          // GOAL id. Absent stays absent.
//     }
//   }
// A junk/missing sessionLike degrades every session-fact step to false (+
// the warnings channel); it never throws.
//
// PROJECT-LIKE SHAPE (duck-typed over the REAL store shape, READ not assumed
// - store.js newProject + validate.js normalizeProject):
//   media[]      the media library (addMediaInfo shape: id/path/name/kind/
//                duration/hasVideo/hasAudio...)
//   tracks[]     each { id, kind, clips[] } (the track shape)
//   subtitles[]  the cue list - the store's name for cues (validate.js's
//                vocabulary calls the entries 'subtitle cues';
//                addSubtitleCue pushes { id, start, end, text })
// Clip shape (store.js makeClip): { id, mediaId, start, inPoint, duration,
// speed, ... }. Junk members are skipped per field (the scalemodel.js
// shapeFromProject stance: non-object tracks and non-array clip lists are
// skipped), never fatal.
//
// THE TRIM/SPLIT SIGNAL (documented choice, store.js semantics):
// makeClip seeds a fresh clip with inPoint: 0 and duration: max(0.1,
// media.duration - inPoint) - an untouched clip consumes the FULL remaining
// source range at speed 1. setClipInPoint (head trim) moves inPoint forward;
// splitClipAt's right half carries inPoint: clip.inPoint + local with
// local > 0.05, so EVERY split leaves a fragment with inPoint > 0.
// setClipDuration clamps duration to (media.duration - inPoint) / speed, so
// an end-only trim (inPoint still 0) shows up as duration * speed <
// media.duration - inPoint. The predicate therefore fires on:
//   inPoint > 0                                        (head trim + split)
//   duration * speed < media.duration - inPoint - EPS  (end trim)
// EPS = 1e-6 (the store.js split-invariant tolerance) absorbs float
// round-trip, and the speed factor keeps a fast clip from a false positive
// (a speed-3 untouched clip has duration = source/3 but still consumes the
// full source range). The end-trim clause needs BOTH a usable inPoint and
// the clip's media to resolve (string mediaId + finite duration > 0); a
// junk inPoint or an unresolvable mediaId skips the clause for that clip
// (never fabricated) while the inPoint clause still runs. The clip shape
// carries NO 'trimmed' flag - these are the honest minimal signals the
// store actually writes.
//
// STEP TARGETS (documented, load-bearing): targetKey is the catalog-shaped
// key; the actual UI target string rides STEP_TARGETS (the same selector
// convention as app.js TOUR_STEPS, verified against renderer/index.html:
// #btn-import, #timeline-panel, #tab-subs, #btn-export, #btn-multicam,
// #btn-covers, #btn-archive). The S120 GUI highlights surfaces by these.
//
// RESOLVER STANCES (documented):
// - goalsOrIds accepts goal-id strings OR goal objects (resolved by id onto
//   the frozen registry - the registry's own step predicates are the
//   authoritative ones, so a caller-supplied object can never swap the
//   computed behavior; determinism). Unknown ids and duplicates are refused
//   with a warning. Caller order is irrelevant: the frozen GOALS order wins.
// - checklistProgress: 0 goals -> { total: 0, done: 0, pct: 0, steps: [] }
//   (pct 0, not NaN/100 - documented stance). pct is the integer
//   Math.round(done / total * 100) (half-up).
// - nextSuggestedStep: the first not-done step in frozen order ->
//   { goalId, stepId, labelKey, hintKey, warnings }; all-done (or no goals)
//   -> null. The resolver short-circuits at the first not-done step, so its
//   warnings only carry what ran before the hit (deterministic).
// - The step `done` predicates are PUBLIC and total: they never throw and
//   degrade junk to false SILENTLY (their signature is pinned at
//   done(projectLike, sessionLike)); the warnings channel lives on the two
//   resolvers, which gate the inputs once and push the diagnostics.

// ===========================================================================
// LIMITS + HARDENED-SCHEMA HELPERS (deliveryspecs.js precedent)
// ===========================================================================

export const ONBOARDING_LIMITS = Object.freeze({
  maxWarnings: 100, // same ceiling as validate.js / mediaorg.js
  maxDepth: 32      // same nesting cap as deliveryspecs.js
});

// The trim-clause float tolerance: store.js's own split/invariant tolerance
// (store.js reconcile/transcript blocks use EPS = 1e-6), large enough to
// absorb duration round-trips through speed, small enough that every real
// trim (the store clamps durations at 0.1s) still fires.
const TRIM_EPS = 1e-6;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Numeric read for project/clip fields: the store writes NUMBERS only
// (setClipProp/setClipDuration validate Number.isFinite), so a numeric
// string on a clip/media field is junk, not signal - it degrades the clause
// it appears in instead of fabricating a verdict.
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Short, safe rendering of an arbitrary value for diagnostic warnings
// (deliveryspecs.js/recipes.js style).
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 40);
  } catch {
    return String(v).slice(0, 40);
  }
};

// Same forbidden-key walk as deliveryspecs.js: throws internally, and every
// public entry point catches into its warnings (never throws at the caller).
function assertSafe(value, path, depth = 0, seen = new Set()) {
  if (depth > ONBOARDING_LIMITS.maxDepth) throw new Error(`onboarding nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`forbidden key "${key}" at ${path}`);
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

// Deep-freeze helper (the house engines' stance): recursive, idempotent,
// cycle-safe. Used on the registry and on every public output.
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

// The warnings channel: deduped (identical diagnostics collapse) and capped
// at ONBOARDING_LIMITS.maxWarnings with a house suppression tail (the
// validate.js MAX_WARNINGS pattern).
function makeWarns() {
  const list = [];
  const seen = new Set();
  const push = (msg) => {
    if (list.length >= ONBOARDING_LIMITS.maxWarnings) {
      if (list.length === ONBOARDING_LIMITS.maxWarnings) list.push('Further onboarding warnings suppressed.');
      return;
    }
    if (seen.has(msg)) return;
    seen.add(msg);
    list.push(msg);
  };
  return { list, push };
}

// ===========================================================================
// STEP PREDICATES - PURE, TOTAL (never throw), duck-typed over projectLike
// + sessionLike. Junk degrades to false SILENTLY here (see header); the
// resolvers own the warnings channel.
// ===========================================================================

// import: the media library is non-empty. Literal length stance (the shape
// gate is validate.js's job): any array rides, junk/non-array degrades.
function importDone(projectLike) {
  if (!isObj(projectLike)) return false;
  return Array.isArray(projectLike.media) && projectLike.media.length > 0;
}

// The media map for the trim end-trim clause: mediaId -> duration over usable
// media only (string id + finite duration > 0). null when project.media is
// unusable (the clause is then skipped for every clip - documented, never
// fabricated).
function mediaDurationMap(projectLike) {
  if (!isObj(projectLike) || !Array.isArray(projectLike.media)) return null;
  const map = new Map();
  for (const m of projectLike.media) {
    if (!isObj(m)) continue;
    if (typeof m.id !== 'string' || !m.id) continue;
    const d = num(m.duration);
    if (d !== null && d > 0) map.set(m.id, d);
  }
  return map;
}

// trim-split: the honest minimal signal the store writes (see header).
// inPoint > 0 covers head trims (setClipInPoint) and every split fragment
// (splitClipAt's right half); the speed-aware duration clause covers end-only
// trims (setClipDuration) when the clip's media resolves.
function trimSplitDone(projectLike) {
  if (!isObj(projectLike)) return false;
  if (!Array.isArray(projectLike.tracks)) return false;
  const mediaMap = mediaDurationMap(projectLike);
  for (const track of projectLike.tracks) {
    if (!isObj(track) || !Array.isArray(track.clips)) continue;
    for (const clip of track.clips) {
      if (!isObj(clip)) continue;
      const inPoint = num(clip.inPoint);
      if (inPoint !== null && inPoint > 0) return true;
      // The end-trim clause needs a usable inPoint too: the remaining source
      // range is media.duration - inPoint, so a junk inPoint makes the
      // comparison dishonest - the clause is skipped for that clip (the
      // never-fabricated stance, same as the unresolvable mediaId below).
      if (inPoint === null) continue;
      if (!mediaMap) continue; // end-trim clause needs a usable media library
      const dur = num(clip.duration);
      if (dur === null || dur <= 0) continue;
      if (typeof clip.mediaId !== 'string' || !clip.mediaId) continue;
      const md = mediaMap.get(clip.mediaId);
      if (md === undefined) continue; // unresolvable media: clause skipped, never fabricated
      const speed = num(clip.speed);
      const sp = speed !== null && speed > 0 ? speed : 1; // the store seeds speed 1
      if (dur * sp < md - inPoint - TRIM_EPS) return true;
    }
  }
  return false;
}

// caption: the cue list is non-empty. The store's cue list is
// project.subtitles (validate.js calls the entries 'subtitle cues');
// literal length stance like import.
function captionDone(projectLike) {
  if (!isObj(projectLike)) return false;
  return Array.isArray(projectLike.subtitles) && projectLike.subtitles.length > 0;
}

// export: the session fact, STRICT === true (the tourDone precedent, app.js
// maybeStartTour). Absent/junk/non-boolean-true all degrade to false.
function exportDone(projectLike, sessionLike) {
  if (!isObj(sessionLike)) return false;
  return sessionLike.exportCompleted === true;
}

// Side-goal visit factory: keyed on the GOAL id over sessionLike.visited
// (strict === true, hasOwnProperty read). Junk visited degrades to false.
function visitDone(goalId) {
  return (projectLike, sessionLike) => {
    if (!isObj(sessionLike)) return false;
    if (!isObj(sessionLike.visited)) return false;
    return Object.prototype.hasOwnProperty.call(sessionLike.visited, goalId)
      && sessionLike.visited[goalId] === true;
  };
}

// ===========================================================================
// GOALS - the frozen registry (DATA + the pure closures above)
//
// Entry fields: id, kind ('spine' | 'side'), labelKey ('onboarding.goal.<id>'),
// steps. Step fields (pinned contract): { id, labelKey, hintKey, targetKey,
// done(projectLike, sessionLike) }. Frozen order is load-bearing:
// first-export -> multicam -> covers -> archive (the spine first; the
// resolvers walk it in this order regardless of caller input).
// ===========================================================================

const GOALS_RAW = [
  {
    id: 'first-export',
    kind: 'spine',
    labelKey: 'onboarding.goal.first-export',
    steps: [
      {
        id: 'import',
        labelKey: 'onboarding.step.first-export.import',
        hintKey: 'onboarding.hint.first-export.import',
        targetKey: 'onboarding.target.first-export.import',
        done: importDone
      },
      {
        id: 'trim-split',
        labelKey: 'onboarding.step.first-export.trim-split',
        hintKey: 'onboarding.hint.first-export.trim-split',
        targetKey: 'onboarding.target.first-export.trim-split',
        done: trimSplitDone
      },
      {
        id: 'caption',
        labelKey: 'onboarding.step.first-export.caption',
        hintKey: 'onboarding.hint.first-export.caption',
        targetKey: 'onboarding.target.first-export.caption',
        done: captionDone
      },
      {
        id: 'export',
        labelKey: 'onboarding.step.first-export.export',
        hintKey: 'onboarding.hint.first-export.export',
        targetKey: 'onboarding.target.first-export.export',
        done: exportDone
      }
    ]
  },
  {
    id: 'multicam',
    kind: 'side',
    labelKey: 'onboarding.goal.multicam',
    steps: [
      {
        id: 'visit',
        labelKey: 'onboarding.step.multicam.visit',
        hintKey: 'onboarding.hint.multicam.visit',
        targetKey: 'onboarding.target.multicam.visit',
        done: visitDone('multicam')
      }
    ]
  },
  {
    id: 'covers',
    kind: 'side',
    labelKey: 'onboarding.goal.covers',
    steps: [
      {
        id: 'visit',
        labelKey: 'onboarding.step.covers.visit',
        hintKey: 'onboarding.hint.covers.visit',
        targetKey: 'onboarding.target.covers.visit',
        done: visitDone('covers')
      }
    ]
  },
  {
    id: 'archive',
    kind: 'side',
    labelKey: 'onboarding.goal.archive',
    steps: [
      {
        id: 'visit',
        labelKey: 'onboarding.step.archive.visit',
        hintKey: 'onboarding.hint.archive.visit',
        targetKey: 'onboarding.target.archive.visit',
        done: visitDone('archive')
      }
    ]
  }
];

export const GOALS = deepFreeze(GOALS_RAW);
export const GOAL_IDS = deepFreeze(GOALS_RAW.map((g) => g.id));

// The documented UI target strings (see header): targetKey -> selector, the
// app.js TOUR_STEPS convention, verified against renderer/index.html.
export const STEP_TARGETS = deepFreeze({
  'onboarding.target.first-export.import': '#btn-import',
  'onboarding.target.first-export.trim-split': '#timeline-panel',
  'onboarding.target.first-export.caption': '#tab-subs',
  'onboarding.target.first-export.export': '#btn-export',
  'onboarding.target.multicam.visit': '#btn-multicam',
  'onboarding.target.covers.visit': '#btn-covers',
  'onboarding.target.archive.visit': '#btn-archive'
});

// Internal own-property index (no prototype lookups).
const GOAL_INDEX = {};
for (const g of GOALS) GOAL_INDEX[g.id] = g;

// ===========================================================================
// RESOLVER INTERNALS
// ===========================================================================

// Resolve goalsOrIds (id strings or goal objects) onto the frozen registry.
// Caller order is irrelevant - the frozen GOALS order wins (determinism).
// Unknown ids / duplicate ids / unusable entries are refused with warnings.
function resolveGoals(rawGoalsOrIds, push) {
  if (!Array.isArray(rawGoalsOrIds)) {
    push('goalsOrIds is not an array - no goals to compute');
    return [];
  }
  const wanted = new Set();
  for (const entry of rawGoalsOrIds) {
    let id = null;
    if (typeof entry === 'string') id = entry.trim();
    else if (isObj(entry) && typeof entry.id === 'string') id = entry.id.trim();
    if (!id) {
      push(`goal entry ${show(entry)} carries no usable id - ignored`);
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(GOAL_INDEX, id)) {
      push(`unknown onboarding goal id "${id}" - ignored`);
      continue;
    }
    if (wanted.has(id)) {
      push(`duplicate goal id "${id}" - ignored`);
      continue;
    }
    wanted.add(id);
  }
  return GOALS.filter((g) => wanted.has(g.id));
}

// The hardened input gate: refuse forbidden keys / depth, normalize junk to
// null, push the diagnostics ONCE per input (not per step).
function normalizeInputs(rawProject, rawSession, push) {
  let p = null;
  let s = null;
  if (rawProject === undefined || rawProject === null) {
    push('projectLike is missing - project-state steps report not-done');
  } else if (!isObj(rawProject)) {
    push('projectLike is not an object - project-state steps report not-done');
  } else {
    try {
      assertSafe(rawProject, 'projectLike');
      p = rawProject;
    } catch (err) {
      push(`${err.message} - projectLike treated as junk`);
    }
  }
  if (rawSession === undefined || rawSession === null) {
    push('sessionLike is missing - session-fact steps report not-done');
  } else if (!isObj(rawSession)) {
    push('sessionLike is not an object - session-fact steps report not-done');
  } else {
    try {
      assertSafe(rawSession, 'sessionLike');
      s = rawSession;
    } catch (err) {
      push(`${err.message} - sessionLike treated as junk`);
    }
  }
  return { p, s };
}

// One honest shape diagnostic: clips present but the media library unusable
// -> the trim-split end-trim clause is skipped (the inPoint clause still
// runs). Pushed once per call, only when it can matter.
function mediaClauseDiagnostic(p, goals, push) {
  if (!p) return;
  const hasTrimStep = goals.some((g) => g.steps.some((st) => st.id === 'trim-split'));
  if (!hasTrimStep) return;
  let clipCount = 0;
  if (Array.isArray(p.tracks)) {
    for (const tr of p.tracks) {
      if (!isObj(tr) || !Array.isArray(tr.clips)) continue;
      for (const c of tr.clips) if (isObj(c)) clipCount += 1;
    }
  }
  if (clipCount > 0 && !Array.isArray(p.media)) {
    push('project.media is unusable - the trim-split end-trim clause is skipped (the inPoint clause still runs)');
  }
}

// Run one step's predicate under the never-throws guarantee (the predicates
// are total; the try/catch is the documented belt-and-braces - a throw would
// report not-done + a warning instead of escaping to the GUI).
function safeStepDone(step, goalId, p, s, push) {
  try {
    return step.done(p, s) === true;
  } catch (err) {
    push(`step ${goalId}.${step.id} predicate threw (${String((err && err.message) || err)}) - reported not-done`);
    return false;
  }
}

// ===========================================================================
// checklistProgress(goalsOrIds, projectLike, sessionLike)
// -> frozen { total, done, pct, steps: [{ id, goalId, done }], warnings }
//
// Deterministic ordering: frozen goal order (first-export -> multicam ->
// covers -> archive), frozen step order within each goal - caller order is
// irrelevant. 0 goals -> { total: 0, done: 0, pct: 0, steps: [] } (pct 0,
// documented stance). pct = integer Math.round(done / total * 100).
// ===========================================================================

export function checklistProgress(rawGoalsOrIds, rawProject, rawSession) {
  const { list, push } = makeWarns();
  const goals = resolveGoals(rawGoalsOrIds, push);
  const { p, s } = normalizeInputs(rawProject, rawSession, push);
  mediaClauseDiagnostic(p, goals, push);

  const steps = [];
  for (const goal of goals) {
    for (const step of goal.steps) {
      steps.push({ id: step.id, goalId: goal.id, done: safeStepDone(step, goal.id, p, s, push) });
    }
  }
  const total = steps.length;
  const done = steps.filter((x) => x.done).length;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return deepFreeze({ total, done, pct, steps, warnings: list });
}

// ===========================================================================
// nextSuggestedStep(goalsOrIds, projectLike, sessionLike)
// -> frozen { goalId, stepId, labelKey, hintKey, warnings } | null
//
// The "what's next" resolver: the FIRST not-done step in frozen order (the
// four pinned content keys + the additive house warnings array - the
// deliveryspecs precedent). All-done (or no goals resolved) -> null.
// Short-circuits at the first hit, so warnings only carry what ran before
// it (deterministic).
// ===========================================================================

export function nextSuggestedStep(rawGoalsOrIds, rawProject, rawSession) {
  const { list, push } = makeWarns();
  const goals = resolveGoals(rawGoalsOrIds, push);
  const { p, s } = normalizeInputs(rawProject, rawSession, push);
  mediaClauseDiagnostic(p, goals, push);

  for (const goal of goals) {
    for (const step of goal.steps) {
      if (!safeStepDone(step, goal.id, p, s, push)) {
        return deepFreeze({
          goalId: goal.id,
          stepId: step.id,
          labelKey: step.labelKey,
          hintKey: step.hintKey,
          warnings: list
        });
      }
    }
  }
  return null;
}

// ===========================================================================
// validateOnboardingGoals() - the exported shape gate (the deliveryspecs.js
// validatePlatformSpec pattern: the tests - and any future registry gate -
// validate the DATA against its own contract). Returns an array of error
// strings; empty means valid. Pure, never throws.
// ===========================================================================

const ID_SHAPE = /^[a-z][a-z0-9-]*$/;
const KEY_SHAPE = /^onboarding\.[a-z0-9_.-]+$/;
const KINDS = ['spine', 'side'];

export function validateOnboardingGoals() {
  const errors = [];
  const goalIds = new Set();
  if (!Array.isArray(GOALS) || GOALS.length === 0) return ['GOALS must be a non-empty array'];
  for (const goal of GOALS) {
    const tag = goal && typeof goal.id === 'string' ? goal.id : '<unknown goal>';
    if (!isObj(goal)) { errors.push(`${tag}: goal is not an object`); continue; }
    if (typeof goal.id !== 'string' || !ID_SHAPE.test(goal.id)) errors.push(`${tag}: id must be a kebab-case string`);
    if (goalIds.has(goal.id)) errors.push(`${tag}: duplicate goal id`);
    goalIds.add(goal.id);
    if (!KINDS.includes(goal.kind)) errors.push(`${tag}: kind must be spine|side`);
    if (typeof goal.labelKey !== 'string' || !KEY_SHAPE.test(goal.labelKey)) {
      errors.push(`${tag}: labelKey must be an onboarding.* catalog-style key`);
    }
    if (!Array.isArray(goal.steps) || goal.steps.length === 0) {
      errors.push(`${tag}: steps must be a non-empty array`);
      continue;
    }
    const stepIds = new Set();
    for (const step of goal.steps) {
      const stag = `${tag}.${step && typeof step.id === 'string' ? step.id : '<unknown step>'}`;
      if (!isObj(step)) { errors.push(`${stag}: step is not an object`); continue; }
      if (typeof step.id !== 'string' || !ID_SHAPE.test(step.id)) errors.push(`${stag}: id must be a kebab-case string`);
      if (stepIds.has(step.id)) errors.push(`${stag}: duplicate step id`);
      stepIds.add(step.id);
      for (const k of ['labelKey', 'hintKey', 'targetKey']) {
        if (typeof step[k] !== 'string' || !KEY_SHAPE.test(step[k])) {
          errors.push(`${stag}: ${k} must be an onboarding.* catalog-style key`);
        }
      }
      if (typeof step.targetKey !== 'string' ||
          !Object.prototype.hasOwnProperty.call(STEP_TARGETS, step.targetKey)) {
        errors.push(`${stag}: targetKey must resolve in STEP_TARGETS`);
      }
      if (typeof step.done !== 'function') errors.push(`${stag}: done must be a function`);
    }
  }
  return errors;
}