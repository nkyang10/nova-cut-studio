// chain.js - Sprint 58A (task-95): the Automation Chains engine.
// A chain is an ORDERED sequence of recipe/preset steps - like a macro
// (S54) but one level up: a macro records store-level ops, a chain composes
// recipe/preset-level workflows (ROADMAP-S53-60 Sprint 58: "clean-fillers ->
// auto-color -> caption-style" applied as ONE deterministic pass). The engine
// is PURE: it never touches store.js, never executes ops, and never mutates
// its inputs. It builds, validates, COMPOSES (chainToPatch -> an ordered op
// list the GUI applies as ONE undo step) and serializes named chains.
//
// ------------------------------ THE CHAIN MODEL ------------------------------
// A chain = { format: 'novacut-chain', version: 1, name?, description?,
//             steps: [ { recipeId?, presetId?, params? }, ... ] }
// Each step carries EXACTLY ONE of recipeId / presetId:
//  - { recipeId, params? }: expands the referenced recipe (default registry:
//    recipes.js BUILTIN_RECIPES; the GUI may inject user recipes via
//    opts.recipes) into its ordered op steps. `params` is a map
//    { [opName]: { [argKey]: value } }: for every recipe step whose `op`
//    matches a params key, the override object is SHALLOW-merged into that
//    step's args (override keys win; duplicate op names in one recipe all
//    receive the override). A params key that matches no op in the recipe is
//    a step failure. Merged args are re-validated by recipes.js validateRecipe,
//    so overrides get the full S16 arg/type/enum/range checking for free.
//  - { presetId, params? }: composes into ONE concrete 'preset' op
//    { name, width, height, fps } from presets.js PROJECT_PRESETS. `params`
//    may override width/height/fps only (integer 2..16384 / finite 1..240 -
//    the recipe 'preset' op contract).
// Steps apply IN ORDER; buildChain/validateChain/chainToPatch all preserve
// the list order exactly (the acceptance criterion "step order respected").
//
// ------------------------- FAILING-STEP POLICY: ABORT ------------------------
// Chosen: ALL-OR-NOTHING (exported as FAILING_STEP_POLICY = 'abort'). If ANY
// step fails - unknown recipeId/presetId, junk params, an override key that
// matches no op, a referenced recipe that is itself invalid, expanded args
// that fail validateRecipe, or an entity reference that does not resolve in
// the project - chainToPatch refuses the WHOLE chain: ok:false, patch:null,
// failedStep = the offending step index. NOTHING is partially composed and
// nothing is partially applied. Why abort, not skip:
//  1. Single-undo-step contract: the GUI applies the composed patch as ONE
//     undo step. A skip policy would make the applied edit silently diverge
//     from the authored workflow; abort keeps "what you built is what runs".
//  2. House atomicity pattern: the S47/S54 pre-pass ("never half-applies")
//     and macro.js replay (every reference resolves BEFORE the first
//     mutation, or the whole list is refused).
//  3. The engine never touches the store, so it cannot roll back a partial
//     application itself - the only safe composition is refuse-before-apply.
//  4. Contrast S57 batch render: batch jobs are INDEPENDENT deliverables, so
//     capture-and-continue fits there; chain steps are INTERDEPENDENT within
//     one edit pass (a later step may assume an earlier one's effect), so a
//     skipped step would poison everything after it.
//
// ------------------------- ENTITY PRE-PASS (the project arg) -----------------
// chainToPatch(chain, project) runs a READ-ONLY resolution pre-pass against
// the given project snapshot (the S54 pre-pass pattern, composition-time):
// every entity reference an expanded op carries must resolve, or the chain is
// refused:
//  - clip ids   -> project.tracks[].clips[].id (ops: split/trim/move/props/
//                  transition/delete; props scope:"all" carries no clip)
//  - track refs -> track id, track name, or the kind words 'video'/'audio'
//                  (ops: add/move/props/autocut)
//  - media refs -> media id or name (ops: add; props 'chroma-bg-media' and
//                  brand 'media' also accept the documented 'none' sentinel)
//  - marker ids -> project.markers[].id (ops: marker rename/remove)
// Plus one in-chain consistency rule: a clip deleted by an earlier step of
// the SAME chain cannot be referenced by a later one (refused, not applied).
// LIMITATION (documented boundary, same class as macro.js's): ids CREATED by
// an earlier chain step (e.g. an 'add' op's new clip) are NOT statically
// resolvable - chains are authored statically, so id references must exist in
// the target project at composition time. Create-then-reference workflows
// belong to the macro engine (bind table), not to chains.
//
// ------------------------------ THE PATCH (deliverable) ----------------------
// chainToPatch -> { ok, patch | null, errors, warnings, failedStep }.
// On success `patch` is a deep-frozen, deterministic, JSON-serialisable
// { format: 'novacut-chain-patch', version, chainName, chainVersion,
//    stepCount, policy, ops: [{ step, op, args }], plan: [...] }:
//  - `ops` is the composed ORDERED op list (step = the chain step index that
//    produced it); the GUI (S58-B) applies it through the existing recipe
//    execution path INSIDE ONE undo scope - the undo wrapping is the GUI's
//    job, the engine only computes the data.
//  - `plan` is the per-chain-step preview (roadmap: "previewable before
//    applying"): kind/ref/name/opNames/overrides per step.
// On failure `patch` is null (all-or-nothing) and `errors` name every failed
// step ("step N ..."). Junk input never throws: ok:false with errors.
//
// --------------------------- LIBRARY SHAPE (save/load) -----------------------
// serializeChain(chain) / deserializeChain(json): single named chain, JSON
// text (BOM tolerated on load). serializeChainLibrary(library) /
// deserializeChainLibrary(json): a { name: chain } map wrapped in a
// { format: 'novacut-chain-library', version, chains } envelope - the
// engine-side shape the GUI/persistence layer (userData) wires, like S56
// templates. ALL-OR-NOthing: one bad entry refuses the WHOLE library (never
// half-loaded). Persistence wiring is the GUI's job; the engine defines the
// serialise/deserialise + validation contract.
//
// ------------------------------- PURITY CONTRACT -----------------------------
// Pure ESM: imports only recipes.js + presets.js (both dependency-free).
//  - Frozen-input purity: every entry point deep-clones its input before use
//    (jsonClone); frozen chain/step/project inputs work and are never mutated
//    (proven in tests/chain.test.mjs with deeply frozen fixtures).
//  - Determinism: no Date.now(), no Math.random(), no uid() - the same input
//    always yields a deep-equal chain/patch/serialisation.
//  - Hardened like validate.js/recipes.js: forbidden __proto__/constructor/
//    prototype keys are refused anywhere in the tree, nesting is depth-capped,
//    and hard caps (CHAIN_LIMITS) bound untrusted input.
//  - Junk tolerance: validateChain/chainToPatch/chainSummary never throw on
//    malformed input (they report); buildChain/serialize*/deserialize* throw
//    on junk (the constructor/persistence surface - macro.js precedent).

import { BUILTIN_RECIPES, validateRecipe, RECIPE_FORMAT, RECIPE_VERSION, recipeSummary } from './recipes.js';
import { PRESET_IDS, getPreset } from './presets.js';

export const CHAIN_FORMAT = 'novacut-chain';
export const CHAIN_VERSION = 1;
export const CHAIN_LIBRARY_FORMAT = 'novacut-chain-library';
export const CHAIN_PATCH_FORMAT = 'novacut-chain-patch';

// The documented failing-step policy (see the header): 'abort' = all-or-nothing.
export const FAILING_STEP_POLICY = 'abort';

// Hard caps (untrusted input). Steps are chain-level; a recipe's own steps are
// capped by recipes.js (RECIPE_LIMITS.steps). expandedOps bounds the total
// composed op list (chain steps x recipe fan-out).
export const CHAIN_LIMITS = {
  steps: 100,
  expandedOps: 1000,
  name: 120,
  description: 500,
  maxDepth: 32
};

// Preset-step param surface (mirrors the recipe 'preset' op arg contract).
const PRESET_PARAM_KEYS = ['width', 'height', 'fps'];

// Which op args carry entity references, and what they must resolve against
// (the composition-time pre-pass; see the header). Ops absent from this map
// carry no project entity references.
const OP_REF_FIELDS = {
  add: { media: 'media', track: 'track' },
  split: { clip: 'clip' },
  trim: { clip: 'clip' },
  move: { clip: 'clip', track: 'track' },
  props: { clip: 'clip', track: 'track', 'chroma-bg-media': 'media' },
  transition: { clip: 'clip' },
  delete: { clip: 'clip' },
  marker: { rename: 'marker', remove: 'marker' },
  brand: { media: 'media' },
  autocut: { track: 'track' }
};

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const hasControlChars = (v) => /[\u0000-\u001f\u007f]/.test(v);

// Short, safe rendering of an arbitrary value for error messages (recipes.js).
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 60);
  } catch {
    return String(v);
  }
};

// JSON deep-clone; throws a clean error on non-serialisable input (cycles,
// BigInt, undefined-in-key-positions are the caller's junk to handle).
function jsonClone(v, what) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    throw new Error(`chain ${what}: value is not JSON-serializable (circular/BigInt values are refused)`);
  }
}

function deepFreeze(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

// Same forbidden-key set + depth cap + cycle tolerance as recipes.js assertSafe.
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafe(value, path = 'chain', depth = 0, seen = new Set()) {
  if (depth > CHAIN_LIMITS.maxDepth) throw new Error(`chain nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`forbidden key "${key}" at ${path}`);
    }
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

// opts.recipes: the recipe registry (default: the S16 built-ins; the GUI
// injects built-ins + user recipes for user chains). Throws on junk.
function resolveRegistry(opts) {
  const o = isObj(opts) ? opts : {};
  if (o.recipes === undefined) return BUILTIN_RECIPES;
  if (!isObj(o.recipes)) throw new Error('chain: opts.recipes must be a plain object registry');
  return o.recipes;
}

function registryIds(registry) {
  return Object.keys(registry).join('|') || '(none)';
}

// Name/description field checks (recipes.js patterns). Returns an error string
// or null. `where` labels the field in the message.
function checkTextField(where, v, limit) {
  if (typeof v !== 'string') return `${where} must be a string`;
  if (!v.trim()) return `${where} must be a non-empty string`;
  if (v.trim().length > limit) return `${where} is longer than ${limit} characters`;
  if (hasControlChars(v)) return `${where} contains control characters`;
  return null;
}

// Preset-step param value checks (the recipe 'preset' op contract).
function checkPresetParam(key, v) {
  if (!isNum(v)) return `preset params "${key}" must be a finite number`;
  if (key === 'fps') {
    return v >= 1 && v <= 240 ? null : `preset params "fps" must be 1..240 (got ${v})`;
  }
  // width / height
  if (!Number.isInteger(v)) return `preset params "${key}" must be a whole number (got ${v})`;
  return v >= 2 && v <= 16384 ? null : `preset params "${key}" must be 2..16384 (got ${v})`;
}

// ---------------------------------------------------------------------------
// buildChain(steps, opts?) - the strict constructor (macro.defineMacro precedent)
// ---------------------------------------------------------------------------
// Normalises a raw step array into a frozen chain. Steps keep their order;
// each step is deep-cloned (later caller mutations cannot corrupt the chain)
// and reduced to the canonical shape { recipeId?, presetId?, params? }.
// Throws on structural junk AND on unknown recipeId/presetId (the constructor
// validates against the known registries - opts.recipes ?? BUILTIN_RECIPES for
// recipes, PRESET_IDS for presets). opts: { name?, description?, recipes? }.
export function buildChain(steps, opts = {}) {
  if (!Array.isArray(steps)) {
    throw new Error('chain: buildChain expects an array of steps {recipeId|presetId, params?}');
  }
  const o = isObj(opts) ? opts : (() => { throw new Error('chain: buildChain opts must be a plain object'); })();
  assertSafe(steps, 'chain.steps');
  assertSafe(o.recipes === undefined ? {} : o.recipes, 'chain.opts');
  if (steps.length === 0) throw new Error('chain: a chain needs at least 1 step');
  if (steps.length > CHAIN_LIMITS.steps) {
    throw new Error(`chain: too many steps (${steps.length} > ${CHAIN_LIMITS.steps})`);
  }
  let name = null;
  if (o.name !== undefined) {
    const err = checkTextField('chain name', o.name, CHAIN_LIMITS.name);
    if (err) throw new Error(`chain: ${err}`);
    name = o.name.trim();
  }
  let description = null;
  if (o.description !== undefined) {
    const err = checkTextField('chain description', o.description, CHAIN_LIMITS.description);
    if (err) throw new Error(`chain: ${err}`);
    description = o.description.trim();
  }
  let registry;
  try {
    registry = resolveRegistry(o);
  } catch (e) {
    throw new Error((e && e.message) || String(e));
  }
  const normalized = steps.map((step, i) => {
    const label = `step ${i + 1}`;
    if (!isObj(step)) throw new Error(`chain: ${label} must be an object {recipeId|presetId, params?}`);
    for (const k of Object.keys(step)) {
      if (k !== 'recipeId' && k !== 'presetId' && k !== 'params') {
        throw new Error(`chain: ${label} has unknown key "${k}" (allowed: recipeId, presetId, params)`);
      }
    }
    const hasRecipe = step.recipeId !== undefined;
    const hasPreset = step.presetId !== undefined;
    if (hasRecipe === hasPreset) {
      throw new Error(`chain: ${label} must carry exactly one of recipeId or presetId`);
    }
    const out = {};
    if (hasRecipe) {
      if (!isStr(step.recipeId)) throw new Error(`chain: ${label} recipeId must be a non-empty string`);
      out.recipeId = step.recipeId;
      if (!Object.hasOwn(registry, step.recipeId)) {
        throw new Error(`chain: ${label} unknown recipeId "${step.recipeId.slice(0, 80)}" (known: ${registryIds(registry)})`);
      }
    } else {
      if (!isStr(step.presetId)) throw new Error(`chain: ${label} presetId must be a non-empty string`);
      out.presetId = step.presetId;
      if (!PRESET_IDS.includes(step.presetId)) {
        throw new Error(`chain: ${label} unknown presetId "${step.presetId.slice(0, 80)}" (known: ${PRESET_IDS.join('|')})`);
      }
    }
    if (step.params !== undefined) {
      if (!isObj(step.params)) throw new Error(`chain: ${label} params must be a plain object`);
      if (hasPreset) {
        for (const k of Object.keys(step.params)) {
          if (!PRESET_PARAM_KEYS.includes(k)) {
            throw new Error(`chain: ${label} preset params only allow width/height/fps (got "${k.slice(0, 40)}")`);
          }
          const err = checkPresetParam(k, step.params[k]);
          if (err) throw new Error(`chain: ${label} ${err}`);
        }
      } else {
        // op-keyed overrides: keys must match ops of the referenced recipe,
        // values must be plain arg-override objects (arg VALUES are checked
        // by recipes.js validateRecipe at composition time).
        const rec = registry[step.recipeId];
        const opNames = new Set(
          (isObj(rec) && Array.isArray(rec.steps) ? rec.steps : [])
            .filter(isObj).map((s) => s.op).filter((op) => typeof op === 'string')
        );
        for (const k of Object.keys(step.params)) {
          if (!opNames.has(k)) {
            const known = [...opNames].join('|') || '(recipe has no ops)';
            throw new Error(`chain: ${label} (${step.recipeId}) params key "${k.slice(0, 40)}" does not match any op in the recipe (ops: ${known})`);
          }
          if (!isObj(step.params[k])) {
            throw new Error(`chain: ${label} (${step.recipeId}) params.${k.slice(0, 40)} must be a plain object of arg overrides`);
          }
        }
      }
      out.params = jsonClone(step.params, `${label} params`);
    }
    return out;
  });
  const chain = { format: CHAIN_FORMAT, version: CHAIN_VERSION };
  if (name !== null) chain.name = name;
  if (description !== null) chain.description = description;
  chain.steps = normalized;
  return deepFreeze(chain);
}

// ---------------------------------------------------------------------------
// validateChain(input, opts?) - the pre-pass (validateRecipe precedent)
// ---------------------------------------------------------------------------
// -> { valid, errors, warnings }. Never throws. Accepts a chain object or a
// JSON string (BOM tolerated). Refuses malformed/junk chains so nothing
// downstream ever half-applies: envelope (format/version/name/description),
// step shape (exactly one of recipeId/presetId), registry existence
// (opts.recipes ?? BUILTIN_RECIPES / PRESET_IDS), params surface, the
// referenced recipe's own validity, and the composed op-count cap.
// opts: { recipes? }.
export function validateChain(input, opts = {}) {
  const errors = [];
  const warnings = [];
  let chain = input;
  try {
    if (typeof chain === 'string') {
      const text = chain.charCodeAt(0) === 0xfeff ? chain.slice(1) : chain;
      try {
        chain = JSON.parse(text);
      } catch (e) {
        errors.push(`chain is not valid JSON: ${e.message}`);
        return { valid: false, errors, warnings };
      }
    }
    if (!isObj(chain)) {
      errors.push('chain must be an object');
      return { valid: false, errors, warnings };
    }
    assertSafe(chain);
    if (chain.format !== CHAIN_FORMAT) {
      errors.push(`format must be "${CHAIN_FORMAT}" (got ${show(chain.format)})`);
    }
    if (chain.version !== CHAIN_VERSION) {
      errors.push(`version must be ${CHAIN_VERSION} (got ${show(chain.version)})`);
    }
    if (chain.name !== undefined) {
      const err = checkTextField('name', chain.name, CHAIN_LIMITS.name);
      if (err) errors.push(err);
    }
    if (chain.description !== undefined) {
      const err = checkTextField('description', chain.description, CHAIN_LIMITS.description);
      if (err) errors.push(err);
    }
    let registry;
    try {
      registry = resolveRegistry(opts);
    } catch (e) {
      errors.push((e && e.message) || String(e));
      return { valid: false, errors, warnings };
    }
    if (!Array.isArray(chain.steps)) {
      errors.push('steps must be an array');
    } else {
      if (chain.steps.length === 0) {
        errors.push('a chain needs at least 1 step');
      }
      if (chain.steps.length > CHAIN_LIMITS.steps) {
        errors.push(`too many steps (${chain.steps.length} > ${CHAIN_LIMITS.steps})`);
      }
      const shown = Math.min(chain.steps.length, CHAIN_LIMITS.steps);
      let expandedTotal = 0;
      for (let i = 0; i < shown; i++) {
        const before = errors.length;
        validateChainStep(chain.steps[i], i, registry, errors, warnings);
        if (errors.length === before) expandedTotal += expectedExpansion(chain.steps[i], registry);
      }
      if (errors.length === 0 && expandedTotal > CHAIN_LIMITS.expandedOps) {
        errors.push(`chain expands to ${expandedTotal} ops (more than ${CHAIN_LIMITS.expandedOps})`);
      }
      if (chain.steps.length > shown) warnings.push(`steps beyond ${CHAIN_LIMITS.steps} were not validated`);
    }
    for (const key of Object.keys(chain)) {
      if (!['format', 'version', 'name', 'description', 'steps'].includes(key)) {
        warnings.push(`unknown top-level key "${key}" ignored`);
      }
    }
  } catch (e) {
    errors.push((e && e.message) || String(e));
  }
  return { valid: errors.length === 0, errors, warnings };
}

// How many ops one step composes into (recipe fan-out / 1 for a preset).
// Only called for steps that already validated clean.
function expectedExpansion(step, registry) {
  if (isObj(step) && step.recipeId !== undefined) {
    const rec = registry[step.recipeId];
    if (isObj(rec) && Array.isArray(rec.steps)) return rec.steps.length;
  }
  return 1;
}

function validateChainStep(step, index, registry, errors, warnings) {
  const label = `step ${index + 1}`;
  if (!isObj(step)) {
    errors.push(`${label}: must be an object {recipeId|presetId, params?}`);
    return;
  }
  for (const key of Object.keys(step)) {
    if (key !== 'recipeId' && key !== 'presetId' && key !== 'params') {
      warnings.push(`${label}: unknown key "${key}" ignored`);
    }
  }
  const hasRecipe = step.recipeId !== undefined;
  const hasPreset = step.presetId !== undefined;
  if (hasRecipe === hasPreset) {
    errors.push(`${label}: must carry exactly one of recipeId or presetId`);
    return;
  }
  if (hasRecipe) {
    if (!isStr(step.recipeId)) {
      errors.push(`${label}: recipeId must be a non-empty string`);
      return;
    }
    if (!Object.hasOwn(registry, step.recipeId)) {
      errors.push(`${label}: unknown recipeId "${step.recipeId.slice(0, 80)}" (known: ${registryIds(registry)})`);
      return;
    }
    const rec = registry[step.recipeId];
    // The referenced recipe must itself be a valid recipe (user-injected
    // registries may carry junk; the built-ins always pass).
    const rv = validateRecipe(rec);
    if (!rv.valid) {
      errors.push(`${label} (${step.recipeId.slice(0, 80)}): the recipe itself is invalid: ${rv.errors.slice(0, 3).join('; ')}`);
      return;
    }
    const opNames = new Set(
      (Array.isArray(rec.steps) ? rec.steps : []).filter(isObj).map((s) => s.op)
    );
    if (step.params !== undefined) {
      if (!isObj(step.params)) {
        errors.push(`${label} (${step.recipeId.slice(0, 80)}): params must be a plain object`);
        return;
      }
      for (const key of Object.keys(step.params)) {
        if (!opNames.has(key)) {
          const known = [...opNames].join('|') || '(recipe has no ops)';
          errors.push(`${label} (${step.recipeId.slice(0, 80)}): params key "${key.slice(0, 40)}" does not match any op in the recipe (ops: ${known})`);
        } else if (!isObj(step.params[key])) {
          errors.push(`${label} (${step.recipeId.slice(0, 80)}): params.${key.slice(0, 40)} must be a plain object of arg overrides`);
        }
      }
    }
  } else {
    if (!isStr(step.presetId)) {
      errors.push(`${label}: presetId must be a non-empty string`);
      return;
    }
    if (!PRESET_IDS.includes(step.presetId)) {
      errors.push(`${label}: unknown presetId "${step.presetId.slice(0, 80)}" (known: ${PRESET_IDS.join('|')})`);
      return;
    }
    if (step.params !== undefined) {
      if (!isObj(step.params)) {
        errors.push(`${label} (${step.presetId}): params must be a plain object`);
        return;
      }
      for (const key of Object.keys(step.params)) {
        if (!PRESET_PARAM_KEYS.includes(key)) {
          errors.push(`${label} (${step.presetId}): preset params only allow width/height/fps (got "${key.slice(0, 40)}")`);
        } else {
          const err = checkPresetParam(key, step.params[key]);
          if (err) errors.push(`${label} (${step.presetId}): ${err}`);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// chainToPatch(chain, project, opts?) - the composed deterministic result
// ---------------------------------------------------------------------------
// Expands the chain's steps IN ORDER into the composed op list (the patch the
// GUI applies as ONE undo step - the engine never touches the store). Every
// step is composed, validated (recipes.js validateRecipe on each expanded
// step) and entity-pre-passed against the READ-ONLY project snapshot before
// the patch is returned; the FIRST failing step refuses the whole chain
// (FAILING_STEP_POLICY 'abort': patch null, no partial composition). Junk
// input never throws: { ok:false, errors }.
// opts: { recipes? }. Returns { ok, patch|null, errors, warnings, failedStep }.
export function chainToPatch(chain, project, opts = {}) {
  const warnings = [];
  // 0. Junk tolerance: accept a chain object or a JSON string (BOM tolerated,
  //    validateRecipe precedent); anything else falls through to validateChain
  //    and is reported, never thrown.
  let chainDoc = chain;
  if (typeof chainDoc === 'string') {
    const text = chainDoc.charCodeAt(0) === 0xfeff ? chainDoc.slice(1) : chainDoc;
    try {
      chainDoc = JSON.parse(text);
    } catch {
      return { ok: false, patch: null, errors: ['chain is not valid JSON'], warnings, failedStep: null };
    }
  }
  // 1. Pre-pass: the chain itself must be valid (never half-applies).
  const v = validateChain(chainDoc, opts);
  if (!v.valid) {
    return deepFreeze({ ok: false, patch: null, errors: v.errors, warnings: v.warnings, failedStep: null });
  }
  warnings.push(...v.warnings); // e.g. unknown-key warnings ride the result
  let registry;
  try {
    registry = resolveRegistry(opts);
  } catch (e) {
    return deepFreeze({ ok: false, patch: null, errors: [(e && e.message) || String(e)], warnings, failedStep: null });
  }
  // The chain is validated; work on a clone so frozen/caller inputs are safe
  // and the composed patch never aliases the input objects.
  const steps = jsonClone(chainDoc.steps, 'chainToPatch');
  const cols = projectCollections(project, warnings);
  const ops = [];
  const plan = [];
  const errors = [];
  const deletedClips = new Set();
  let failedStep = null;

  for (let i = 0; i < steps.length && failedStep === null; i++) {
    const step = steps[i];
    const label = `step ${i + 1}`;
    try {
      // 2. Expand the step into its concrete op list (in order).
      const { kind, ref, name, expanded } = expandStep(step, registry);
      // 3. Validate every expanded op through recipes.js (free full arg
      //    checking: types, enums, ranges, cross-field rules, forbidden keys).
      for (const entry of expanded) {
        const sub = validateRecipe({
          format: RECIPE_FORMAT,
          version: RECIPE_VERSION,
          name: 'chain-step',
          steps: [{ op: entry.op, args: entry.args }]
        });
        if (!sub.valid) {
          errors.push(`${label} (${ref}): ${sub.errors.join('; ')}`);
          failedStep = i;
          break;
        }
      }
      if (failedStep !== null) break;
      // 4. Entity pre-pass (read-only): references resolve in the project
      //    snapshot; clips deleted earlier in THIS chain stay refused.
      for (const entry of expanded) {
        const err = checkEntityRefs(entry.op, entry.args, cols, deletedClips, label, ref);
        if (err) {
          errors.push(err);
          failedStep = i;
          break;
        }
        if (entry.op === 'delete' && isStr(entry.args.clip)) deletedClips.add(entry.args.clip);
      }
      if (failedStep !== null) break;
      // 5. Composed-op cap.
      if (ops.length + expanded.length > CHAIN_LIMITS.expandedOps) {
        errors.push(`${label} (${ref}): the chain would expand to more than ${CHAIN_LIMITS.expandedOps} ops - refusing`);
        failedStep = i;
        break;
      }
      for (const entry of expanded) ops.push({ step: i, op: entry.op, args: entry.args });
      const overrides = isObj(step.params) ? Object.keys(step.params).length : 0;
      plan.push({
        index: i,
        kind,
        ref,
        name,
        opNames: expanded.map((e) => e.op),
        overrides
      });
    } catch (e) {
      errors.push(`${label}: ${(e && e.message) || String(e)}`);
      failedStep = i;
    }
  }

  if (failedStep !== null || errors.length > 0) {
    // ABORT policy: the whole chain refuses; no partial patch ever leaves here.
    return deepFreeze({ ok: false, patch: null, errors, warnings, failedStep });
  }

  // 6. The composed patch (deep-frozen data; the GUI clones what it applies).
  const chainName = typeof chainDoc.name === 'string' && chainDoc.name.trim() ? chainDoc.name.trim() : null;
  const patch = {
    format: CHAIN_PATCH_FORMAT,
    version: CHAIN_VERSION,
    chainName,
    chainVersion: CHAIN_VERSION,
    stepCount: steps.length,
    policy: FAILING_STEP_POLICY,
    ops,
    plan
  };
  deepFreeze(patch);
  return deepFreeze({ ok: true, patch, errors: [], warnings, failedStep: null });
}

// Expand one validated chain step into its concrete op list.
function expandStep(step, registry) {
  if (step.recipeId !== undefined) {
    const rec = registry[step.recipeId]; // pre-pass guaranteed existence
    const overrides = isObj(step.params) ? step.params : {};
    const expanded = [];
    for (const rs of rec.steps) {
      const op = typeof rs.op === 'string' ? rs.op : '';
      const args = isObj(rs.args) ? jsonClone(rs.args, `recipe "${step.recipeId}" args`) : {};
      // Shallow merge: override keys win (documented params semantics).
      if (Object.hasOwn(overrides, op)) Object.assign(args, jsonClone(overrides[op], `params.${op}`));
      expanded.push({ op, args });
    }
    return { kind: 'recipe', ref: step.recipeId, name: recipeSummary(rec).name, expanded };
  }
  const preset = getPreset(step.presetId); // pre-pass guaranteed existence
  const args = { name: step.presetId, width: preset.width, height: preset.height, fps: preset.fps };
  if (isObj(step.params)) {
    if (step.params.width !== undefined) args.width = step.params.width;
    if (step.params.height !== undefined) args.height = step.params.height;
    if (step.params.fps !== undefined) args.fps = step.params.fps;
  }
  return { kind: 'preset', ref: step.presetId, name: preset.label, expanded: [{ op: 'preset', args }] };
}

// Read-only project collections for the entity pre-pass. Junk projects are
// tolerated (warned about, treated as empty) - the GUI always passes a real
// project; a junk project must not crash the engine.
function projectCollections(project, warnings) {
  const clip = new Set();
  const track = new Set(['video', 'audio']); // kind words always resolve
  const media = new Set();
  const marker = new Set();
  if (!isObj(project)) {
    warnings.push('chainToPatch: project is not an object - the entity pre-pass ran against an empty project');
    return { clip, track, media, marker };
  }
  const tracks = Array.isArray(project.tracks) ? project.tracks : [];
  for (const t of tracks) {
    if (!isObj(t)) continue;
    if (isStr(t.id)) track.add(t.id);
    if (isStr(t.name)) track.add(t.name);
    const clips = Array.isArray(t.clips) ? t.clips : [];
    for (const c of clips) if (isObj(c) && isStr(c.id)) clip.add(c.id);
  }
  const mediaList = Array.isArray(project.media) ? project.media : [];
  for (const m of mediaList) {
    if (!isObj(m)) continue;
    if (isStr(m.id)) media.add(m.id);
    if (isStr(m.name)) media.add(m.name);
  }
  const markers = Array.isArray(project.markers) ? project.markers : [];
  for (const m of markers) if (isObj(m) && isStr(m.id)) marker.add(m.id);
  return { clip, track, media, marker };
}

// One expanded op's entity references vs the project collections. Returns an
// error string or null. Non-string/empty values are skipped (the recipe arg
// validation already refused wrong types).
function checkEntityRefs(op, args, cols, deletedClips, label, ref) {
  const fields = OP_REF_FIELDS[op];
  if (!fields) return null;
  for (const [argKey, kind] of Object.entries(fields)) {
    const v = args[argKey];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !v.trim()) continue;
    if (kind === 'media' && v === 'none') continue; // documented sentinel
    if (kind === 'clip' && deletedClips.has(v)) {
      return `${label} (${ref}): clip "${v.slice(0, 40)}" was deleted by an earlier step of this chain - refusing (nothing has been applied)`;
    }
    if (!cols[kind].has(v)) {
      return `${label} (${ref}): ${kind} reference "${v.slice(0, 40)}" does not resolve in the project (${kind} ids/names checked) - refusing (nothing has been applied)`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// summary (defensive, for the GUI chain list - never throws)
// ---------------------------------------------------------------------------

export function chainSummary(chain) {
  const c = isObj(chain) ? chain : {};
  const steps = Array.isArray(c.steps) ? c.steps : [];
  return {
    name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : '(unnamed)',
    description: typeof c.description === 'string' ? c.description : '',
    steps: steps.length,
    refs: steps.map((s) => {
      if (!isObj(s)) return '?';
      if (isStr(s.recipeId)) return s.recipeId;
      if (isStr(s.presetId)) return s.presetId;
      return '?';
    })
  };
}

// ---------------------------------------------------------------------------
// library shape: serialize/deserialize named chains (S56 templates precedent)
// ---------------------------------------------------------------------------

// Canonical, key-ordered chain object for serialisation (unknown top-level
// keys and unknown step keys are dropped - validateChain already warned about
// them; the serialised form is exactly the canonical shape).
function canonicalChain(chain, opts) {
  const v = validateChain(chain, opts);
  if (!v.valid) {
    throw new Error(`chain: not a valid chain: ${v.errors.join('; ')}`);
  }
  const out = { format: CHAIN_FORMAT, version: CHAIN_VERSION };
  if (typeof chain.name === 'string' && chain.name.trim()) out.name = chain.name.trim();
  if (typeof chain.description === 'string' && chain.description.trim()) out.description = chain.description.trim();
  out.steps = chain.steps.map((s) => {
    const step = {};
    if (s.recipeId !== undefined) step.recipeId = s.recipeId;
    else step.presetId = s.presetId;
    if (s.params !== undefined) step.params = jsonClone(s.params, 'serialize');
    return step;
  });
  return out;
}

// serializeChain(chain, opts?) -> JSON text. Throws on junk (the
// persistence surface refuses loudly; macro.serializeMacro precedent).
export function serializeChain(chain, opts = {}) {
  return JSON.stringify(canonicalChain(chain, opts));
}

// deserializeChain(json, opts?) -> frozen canonical chain. Throws on junk /
// invalid JSON / unknown version. BOM tolerated.
export function deserializeChain(json, opts = {}) {
  let doc;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('chain: not valid JSON');
  }
  if (!isObj(doc)) throw new Error('chain: expected a chain object');
  const canonical = canonicalChain(doc, opts);
  return deepFreeze(canonical);
}

// serializeChainLibrary(library, opts?) -> JSON text of the
// { format: 'novacut-chain-library', version, chains: { name: chain } }
// envelope. ALL-OR-NOTHING: one bad name or one invalid chain refuses the
// WHOLE library (nothing is serialised).
export function serializeChainLibrary(library, opts = {}) {
  if (!isObj(library)) {
    throw new Error('chain: serializeChainLibrary expects a { name: chain, ... } object');
  }
  const chains = {};
  for (const [name, chain] of Object.entries(library)) {
    const label = `library entry "${name.slice(0, 60)}"`;
    const err = checkTextField(label, name, CHAIN_LIMITS.name);
    if (err) throw new Error(`chain: ${err}`);
    try {
      chains[name] = canonicalChain(chain, opts);
    } catch (e) {
      throw new Error(`chain: ${label} is not a valid chain: ${(e && e.message) || String(e)}`);
    }
  }
  return JSON.stringify({ format: CHAIN_LIBRARY_FORMAT, version: CHAIN_VERSION, chains });
}

// deserializeChainLibrary(json, opts?) -> frozen { name: chain } map.
// ALL-OR-NOthing: one bad entry refuses the WHOLE library (never half-loaded).
export function deserializeChainLibrary(json, opts = {}) {
  let doc;
  try {
    const text = typeof json === 'string'
      ? (json.charCodeAt(0) === 0xfeff ? json.slice(1) : json)
      : json;
    doc = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('chain: library is not valid JSON');
  }
  if (!isObj(doc)) throw new Error('chain: expected a library object');
  if (doc.format !== CHAIN_LIBRARY_FORMAT) {
    throw new Error(`chain: library format must be "${CHAIN_LIBRARY_FORMAT}" (got ${show(doc.format)})`);
  }
  if (doc.version !== CHAIN_VERSION) {
    throw new Error(`chain: unsupported library version ${show(doc.version)} (engine writes ${CHAIN_VERSION})`);
  }
  if (!isObj(doc.chains)) throw new Error('chain: library chains must be an object');
  const out = {};
  for (const [name, chain] of Object.entries(doc.chains)) {
    try {
      out[name] = canonicalChain(chain, opts);
    } catch (e) {
      throw new Error(`chain: library entry "${name.slice(0, 60)}" is not a valid chain: ${(e && e.message) || String(e)} - the whole library is refused (never half-loaded)`);
    }
  }
  return deepFreeze(out);
}