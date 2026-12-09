// tests/chain.test.mjs - Sprint 58A (task-95): hermetic tests for the
// Automation Chains engine (renderer/js/chain.js). UNREGISTERED - the lead
// registers this file after the wave; run directly:
//   node --test tests/chain.test.mjs
//
// Coverage (roadmap acceptance): chain build/validate; step-order composition
// (composes with recipes.js); the documented failing-step policy (ABORT: the
// whole chain refuses, no partial apply); serialize/deserialize round-trips
// (single chain + named library, all-or-nothing); determinism; frozen-input
// purity; junk tolerance (validateChain/chainToPatch never throw).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, project, track, clip, media } from './helpers.mjs';

const C = await core('chain');
const R = await core('recipes');

// ------------------------------- fixtures ----------------------------------

// Deep freeze for the purity tests (Object.freeze is shallow; the house
// "frozen-input purity" contract needs the whole tree frozen).
const freezeDeep = (v) => {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) freezeDeep(v[k]);
  }
  return v;
};

// Project fixture: one video track (c1 [0..5], c2 [5..10] on media m1), one
// audio track, one media entry, one marker.
const fixtureProject = () => project(
  [
    track('T1', 'video', [clip('c1', 'm1', 0, 5), clip('c2', 'm1', 5, 5)]),
    track('T2', 'audio', [])
  ],
  [media('m1', 'a.mp4', 'video', 10)],
  { markers: [{ id: 'mk1', time: 2, label: 'hook' }] }
);

// Custom registry recipes (registry injection via opts.recipes). opts.recipes
// REPLACES the default registry (single source), so the fixture merges the
// built-ins like the GUI does.
//  - props-clip: a clip-targeted props op (for the entity pre-pass tests)
//  - del-c1: deletes c1 (for the delete-then-reference rule)
//  - brand-none: a brand op exercising the 'none' media sentinel
//  - junk-recipe: an INVALID recipe (unknown op) for registry pre-pass tests
const customRegistry = (extra = {}) => ({
  ...R.BUILTIN_RECIPES,
  'props-clip': {
    format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'Props Clip',
    steps: [{ op: 'props', args: { clip: 'c1', volume: 1 } }]
  },
  'del-c1': {
    format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'Delete C1',
    steps: [{ op: 'delete', args: { clip: 'c1' } }]
  },
  'brand-none': {
    format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'Brand None',
    steps: [{ op: 'brand', args: { media: 'none', on: true } }]
  },
  'junk-recipe': {
    format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'Junk',
    steps: [{ op: 'teleport', args: {} }]
  },
  ...extra
});

// A big fan-out recipe for the expanded-ops cap test (steps are capped at 500
// by recipes.js; 400 x 3 chain steps = 1200 > CHAIN_LIMITS.expandedOps).
const bigRecipe = (steps) => ({
  format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'Big Fan-Out',
  steps: Array.from({ length: steps }, () => ({ op: 'props', args: { scope: 'all', fit: 'blur' } }))
});

// ---------------------------------------------------------------------------
// buildChain
// ---------------------------------------------------------------------------

test('buildChain: normalizes steps in order, freezes the chain, clones inputs', () => {
  const steps = [
    { presetId: 'shorts' },
    { recipeId: 'vertical-reframe-pack', params: { props: { fit: 'cover' } } },
    { recipeId: 'clean-audio-pack' }
  ];
  const chain = C.buildChain(steps, { name: 'My Chain', description: 'built in tests' });
  assert.equal(chain.format, C.CHAIN_FORMAT);
  assert.equal(chain.version, C.CHAIN_VERSION);
  assert.equal(chain.name, 'My Chain');
  assert.equal(chain.description, 'built in tests');
  assert.equal(chain.steps.length, 3, 'step order is preserved');
  assert.deepEqual(chain.steps.map((s) => s.presetId || s.recipeId), ['shorts', 'vertical-reframe-pack', 'clean-audio-pack']);
  assert.deepEqual(chain.steps[1].params, { props: { fit: 'cover' } });
  assert.equal(Object.isFrozen(chain), true, 'the built chain is frozen');
  assert.equal(Object.isFrozen(chain.steps), true);
  // Caller mutations after build must not corrupt the chain (deep clone).
  steps[1].params.props.fit = 'JUNK';
  steps.push({ recipeId: 'clean-audio-pack' });
  assert.equal(chain.steps[1].params.props.fit, 'cover');
  assert.equal(chain.steps.length, 3);
});

test('buildChain: refuses structural junk and unknown ids (throws)', () => {
  const ok = [{ recipeId: 'clean-audio-pack' }];
  const throws = (steps, opts, re) => assert.throws(() => C.buildChain(steps, opts), re);
  throws(null, {}, /array of steps/);
  throws('nope', {}, /array of steps/);
  throws([], {}, /at least 1 step/);
  throws([null], {}, /must be an object/);
  throws([{ recipeId: 'a', presetId: 'b' }], {}, /exactly one of recipeId or presetId/);
  throws([{}], {}, /exactly one of recipeId or presetId/);
  throws([{ recipeId: '' }], {}, /recipeId must be a non-empty string/);
  throws([{ recipeId: 42 }], {}, /recipeId must be a non-empty string/);
  throws([{ recipeId: 'no-such-recipe' }], {}, /unknown recipeId/);
  throws([{ presetId: 'no-such-preset' }], {}, /unknown presetId/);
  throws([{ recipeId: 'clean-audio-pack', params: 'loud' }], {}, /params must be a plain object/);
  throws([{ recipeId: 'clean-audio-pack', params: { bogus: {} } }], {}, /does not match any op/);
  throws([{ recipeId: 'clean-audio-pack', params: { mix: 'loud' } }], {}, /must be a plain object of arg overrides/);
  throws([{ presetId: 'youtube', params: { name: 'x' } }], {}, /only allow width\/height\/fps/);
  throws([{ presetId: 'youtube', params: { width: 1 } }], {}, /2\.\.16384/);
  throws([{ presetId: 'youtube', params: { width: 1.5 } }], {}, /whole number/);
  throws([{ presetId: 'youtube', params: { fps: 300 } }], {}, /1\.\.240/);
  throws(ok, { name: 'x'.repeat(121) }, /longer than/);
  throws(ok, { name: 'bad\u0000name' }, /control characters/);
  throws(ok, { description: 'x'.repeat(501) }, /longer than/);
  // proto-poison in the steps tree is refused (no pollution)
  throws([{ recipeId: 'clean-audio-pack', params: JSON.parse('{"mix":{"__proto__":{"polluted":true}}}') }], {}, /forbidden key/);
  assert.equal(Object.prototype.polluted, undefined, 'no prototype pollution');
  // too many steps
  throws(Array.from({ length: 101 }, () => ({ recipeId: 'clean-audio-pack' })), {}, /too many steps/);
});

// ---------------------------------------------------------------------------
// validateChain
// ---------------------------------------------------------------------------

test('validateChain: accepts valid chains (object, JSON string, BOM)', () => {
  const chain = C.buildChain([
    { presetId: 'youtube' },
    { recipeId: 'vertical-reframe-pack', params: { props: { fit: 'cover' } } }
  ], { name: 'ok' });
  const v = C.validateChain(chain);
  assert.equal(v.valid, true, v.errors.join('; '));
  assert.equal(C.validateChain(C.serializeChain(chain)).valid, true);
  assert.equal(C.validateChain('\ufeff' + C.serializeChain(chain)).valid, true, 'BOM tolerated');
});

test('validateChain: refuses malformed/junk chains (never half-applies)', () => {
  const base = { format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION };
  const bad = (chain, re) => {
    const v = C.validateChain(chain);
    assert.equal(v.valid, false, `must be invalid: ${JSON.stringify(chain).slice(0, 80)}`);
    if (re) assert.ok(v.errors.some((e) => re.test(e)), `errors must match ${re}: ${v.errors.join('; ')}`);
  };
  bad(null, /must be an object/);
  bad(42, /must be an object/);
  bad('not json', /not valid JSON/);
  bad([], /must be an object/);
  bad({ ...base, format: 'novacut-recipe' }, /format must be/);
  bad({ ...base, version: 2 }, /version must be 1/);
  bad({ ...base }, /steps must be an array/);
  bad({ ...base, steps: [] }, /at least 1 step/);
  bad({ ...base, steps: Array.from({ length: 101 }, () => ({ recipeId: 'clean-audio-pack' })) }, /too many steps/);
  bad({ ...base, steps: [null] }, /must be an object/);
  bad({ ...base, steps: [{ recipeId: 'a', presetId: 'b' }] }, /exactly one of/);
  bad({ ...base, steps: [{}] }, /exactly one of/);
  bad({ ...base, steps: [{ recipeId: 'nope' }] }, /unknown recipeId/);
  bad({ ...base, steps: [{ presetId: 'nope' }] }, /unknown presetId/);
  bad({ ...base, steps: [{ recipeId: 'clean-audio-pack', params: { bogus: {} } }] }, /does not match any op/);
  bad({ ...base, steps: [{ recipeId: 'clean-audio-pack', params: { mix: 5 } }] }, /plain object of arg overrides/);
  bad({ ...base, steps: [{ presetId: 'youtube', params: { zoom: 2 } }] }, /only allow width\/height\/fps/);
  bad({ ...base, steps: [{ presetId: 'youtube', params: { fps: 0 } }] }, /1\.\.240/);
  bad({ ...base, name: '', steps: [{ presetId: 'youtube' }] }, /non-empty/);
  bad({ ...base, name: 'x'.repeat(121), steps: [{ presetId: 'youtube' }] }, /longer than/);
  // an injected registry recipe that is itself invalid
  const reg = customRegistry();
  const v = C.validateChain({ ...base, steps: [{ recipeId: 'junk-recipe' }] }, { recipes: reg });
  assert.equal(v.valid, false);
  assert.ok(v.errors.some((e) => /the recipe itself is invalid/.test(e)), v.errors.join('; '));
  // proto-poison anywhere in the tree
  const evil = C.validateChain('{"format":"novacut-chain","version":1,"steps":[{"recipeId":"clean-audio-pack","params":{"__proto__":{"polluted":true}}}]}');
  assert.equal(evil.valid, false);
  assert.ok(evil.errors.some((e) => /forbidden key/i.test(e)), evil.errors.join('; '));
  assert.equal(Object.prototype.polluted, undefined, 'no prototype pollution');
});

test('validateChain: junk input never throws (fuzz)', () => {
  const junk = [undefined, null, 0, '', 'null', '[]', '{}', 'true', NaN, [], () => {}, Symbol('x'),
    { format: 'novacut-chain' }, { format: 'novacut-chain', version: 1, steps: 'x' },
    { format: 'novacut-chain', version: 1, steps: [{ recipeId: {} }] }];
  for (const j of junk) {
    let v;
    assert.doesNotThrow(() => { v = C.validateChain(j); }, `must not throw for ${String(j)}`);
    assert.equal(typeof v.valid, 'boolean');
    assert.ok(Array.isArray(v.errors) && Array.isArray(v.warnings));
  }
});

test('validateChain: warnings ride the result (unknown keys, unvalidated tail)', () => {
  const v = C.validateChain({
    format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION, extraKey: 1,
    steps: [{ recipeId: 'clean-audio-pack', typoKey: 2 }]
  });
  assert.equal(v.valid, true);
  assert.ok(v.warnings.some((w) => /unknown top-level key "extraKey"/.test(w)), v.warnings.join('; '));
  assert.ok(v.warnings.some((w) => /unknown key "typoKey"/.test(w)), v.warnings.join('; '));
});

// ---------------------------------------------------------------------------
// chainToPatch: composition + step order
// ---------------------------------------------------------------------------

test('chainToPatch: built-in recipe fan-out composes in order', () => {
  const chain = C.buildChain([{ recipeId: 'vertical-reframe-pack' }], { name: 'reframe' });
  const r = C.chainToPatch(chain, fixtureProject());
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.failedStep, null);
  const p = r.patch;
  assert.equal(p.format, C.CHAIN_PATCH_FORMAT);
  assert.equal(p.chainName, 'reframe');
  assert.equal(p.stepCount, 1);
  assert.equal(p.policy, C.FAILING_STEP_POLICY);
  assert.equal(p.policy, 'abort', 'the failing-step policy is documented as abort');
  // the recipe's two ops fan out in recipe order
  assert.deepEqual(p.ops, [
    { step: 0, op: 'preset', args: { name: 'shorts' } },
    { step: 0, op: 'props', args: { scope: 'all', fit: 'blur' } }
  ]);
  assert.equal(p.plan.length, 1);
  assert.deepEqual(p.plan[0], { index: 0, kind: 'recipe', ref: 'vertical-reframe-pack', name: 'Vertical Reframe Pack', opNames: ['preset', 'props'], overrides: 0 });
});

test('chainToPatch: step order is respected across recipe + preset steps', () => {
  const chain = C.buildChain([
    { presetId: 'square' },
    { recipeId: 'caption-punchy-pack' },
    { recipeId: 'clean-audio-pack' }
  ], { name: 'order' });
  const r = C.chainToPatch(chain, fixtureProject());
  assert.equal(r.ok, true, r.errors.join('; '));
  const ops = r.patch.ops;
  assert.deepEqual(ops.map((o) => `${o.step}:${o.op}`), ['0:preset', '1:subtitle-style', '2:mix']);
  assert.deepEqual(r.patch.plan.map((e) => e.index), [0, 1, 2]);
  // the preset step composes into a CONCRETE preset op (previewable)
  assert.deepEqual(ops[0].args, { name: 'square', width: 1080, height: 1080, fps: 30 });
});

test('chainToPatch: params overrides shallow-merge into the matching op args', () => {
  const chain = C.buildChain([
    { recipeId: 'vertical-reframe-pack', params: { props: { fit: 'cover' } } },
    { presetId: 'youtube', params: { fps: 60 } }
  ]);
  const r = C.chainToPatch(chain, fixtureProject());
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.deepEqual(r.patch.ops[1].args, { scope: 'all', fit: 'cover' }, 'override key wins, others kept');
  assert.deepEqual(r.patch.ops[2].args, { name: 'youtube', width: 1920, height: 1080, fps: 60 });
  assert.equal(r.patch.plan[0].overrides, 1);
});

test('chainToPatch: the composed ops re-validate as a recipe (composes with recipes.js)', () => {
  const chain = C.buildChain([
    { presetId: 'shorts' },
    { recipeId: 'caption-punchy-pack' },
    { recipeId: 'clean-audio-pack' }
  ]);
  const r = C.chainToPatch(chain, fixtureProject());
  assert.equal(r.ok, true, r.errors.join('; '));
  // re-assemble the patch ops into a recipe document: recipes.js must accept it
  const recipe = {
    format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'recomposed',
    steps: r.patch.ops.map((o) => ({ op: o.op, args: o.args }))
  };
  const v = R.validateRecipe(recipe);
  assert.equal(v.valid, true, v.errors.join('; '));
});

test('chainToPatch: registry injection (opts.recipes) - custom + junk registries', () => {
  const reg = customRegistry();
  const chain = C.buildChain([{ recipeId: 'props-clip' }], { recipes: reg });
  const r = C.chainToPatch(chain, fixtureProject(), { recipes: reg });
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.deepEqual(r.patch.ops[0].args, { clip: 'c1', volume: 1 });
  // the default registry does not know the custom recipe
  const v = C.validateChain({ format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION, steps: [{ recipeId: 'props-clip' }] });
  assert.equal(v.valid, false, 'default registry = BUILTIN_RECIPES only');
  // replacement semantics: an injected registry REPLACES the built-ins
  const r3 = C.chainToPatch(C.buildChain([{ recipeId: 'clean-audio-pack' }]), fixtureProject(), { recipes: { 'props-clip': reg['props-clip'] } });
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => /unknown recipeId/.test(e)), r3.errors.join('; '));
});

// ---------------------------------------------------------------------------
// chainToPatch: the failing-step policy (ABORT - all-or-nothing)
// ---------------------------------------------------------------------------

test('failing-step policy: a failing step aborts the WHOLE chain (no partial patch)', () => {
  const reg = customRegistry();
  // step 0 composes fine; step 1 references a clip that does not exist
  const chain = C.buildChain([
    { recipeId: 'clean-audio-pack' },
    { recipeId: 'props-clip', params: { props: { clip: 'c999' } } }
  ], { recipes: reg });
  const r = C.chainToPatch(chain, fixtureProject(), { recipes: reg });
  assert.equal(r.ok, false);
  assert.equal(r.patch, null, 'no partial patch ever leaves the engine');
  assert.equal(r.failedStep, 1, 'the offending step index is reported');
  assert.ok(r.errors.some((e) => /step 2 .*clip reference "c999" does not resolve/.test(e)), r.errors.join('; '));
  // step 0's ops are NOT in any patch
  assert.equal('ops' in r, false, 'the failed result carries no ops at all');
});

test('failing-step policy: every failure mode aborts with a named step', () => {
  const reg = customRegistry({
    'add-media': {
      format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'Add',
      steps: [{ op: 'add', args: { media: 'no-such-media', at: 0 } }]
    }
  });
  const base = { format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION };
  // [chain, error regex, expected failedStep] - validate-caught refusals
  // report failedStep null (the envelope pre-pass refuses first); compose-
  // time failures report the offending step index.
  const cases = [
    // unknown recipeId mid-chain (validate pre-pass)
    [{ ...base, steps: [{ presetId: 'youtube' }, { recipeId: 'ghost' }] }, /unknown recipeId/, null],
    // unknown presetId mid-chain (validate pre-pass)
    [{ ...base, steps: [{ presetId: 'youtube' }, { presetId: 'ghost' }] }, /unknown presetId/, null],
    // override key matches no op in the recipe (validate pre-pass)
    [{ ...base, steps: [{ recipeId: 'clean-audio-pack', params: { props: { fit: 'cover' } } }] }, /does not match any op/, null],
    // override value fails the recipe arg contract (compose: validateRecipe)
    [{ ...base, steps: [{ recipeId: 'clean-audio-pack', params: { mix: { music: 'loud' } } }] }, /must be a finite number/, 0],
    // entity pre-pass: clip does not resolve (compose)
    [{ ...base, steps: [{ recipeId: 'props-clip', params: { props: { clip: 'nope' } } }] }, /does not resolve/, 0],
    // entity pre-pass: media does not resolve (compose)
    [{ ...base, steps: [{ recipeId: 'add-media' }] }, /media reference/, 0],
    // in-chain rule: a clip deleted by an earlier step stays refused (compose)
    [{ ...base, steps: [{ recipeId: 'del-c1' }, { recipeId: 'props-clip' }] }, /deleted by an earlier step/, 1]
  ];
  for (const [chain, re, step] of cases) {
    const r = C.chainToPatch(chain, fixtureProject(), { recipes: reg });
    assert.equal(r.ok, false, `must abort: ${re}`);
    assert.equal(r.patch, null, 'no partial patch');
    assert.ok(r.errors.some((e) => re.test(e)), `errors must match ${re}: ${r.errors.join('; ')}`);
    assert.equal(r.failedStep, step, `failedStep for ${re}`);
    assert.ok(r.errors.some((e) => e.startsWith('step ')), 'errors name the step');
  }
});

test('failing-step policy: entity pre-pass accepts resolvable refs + sentinels', () => {
  const reg = customRegistry({
    'add-media': {
      format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'Add',
      steps: [{ op: 'add', args: { media: 'a.mp4', at: 0, track: 'video' } }]
    }
  });
  const chain = C.buildChain([
    { recipeId: 'props-clip' },                                        // clip c1 exists
    { recipeId: 'add-media' },                                         // media name + track kind
    { recipeId: 'brand-none' },                                        // 'none' sentinel
    { recipeId: 'del-c1' }                                             // delete an existing clip
  ], { recipes: reg });
  const r = C.chainToPatch(chain, fixtureProject(), { recipes: reg });
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.patch.ops.length, 4);
  // media by ID + track by NAME also resolve
  const reg2 = customRegistry({
    'by-id': {
      format: R.RECIPE_FORMAT, version: R.RECIPE_VERSION, name: 'ById',
      steps: [{ op: 'add', args: { media: 'm1', at: 2, track: 'T2' } }]
    }
  });
  const r2 = C.chainToPatch(C.buildChain([{ recipeId: 'by-id' }], { recipes: reg2 }), fixtureProject(), { recipes: reg2 });
  assert.equal(r2.ok, true, r2.errors.join('; '));
});

test('failing-step policy: junk projects are tolerated (warn, treat as empty)', () => {
  // a ref-free built-in chain still composes on a junk project (with a warning)
  const chain = C.buildChain([{ recipeId: 'clean-audio-pack' }]);
  const r = C.chainToPatch(chain, null);
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.ok(r.warnings.some((w) => /project is not an object/.test(w)), r.warnings.join('; '));
  // a ref-carrying chain refuses on the empty-project reading
  const reg = customRegistry();
  const r2 = C.chainToPatch(C.buildChain([{ recipeId: 'props-clip' }], { recipes: reg }), 'junk', { recipes: reg });
  assert.equal(r2.ok, false);
  assert.equal(r2.patch, null);
});

test('failing-step policy: junk chains never throw from chainToPatch', () => {
  const junk = [undefined, null, 42, 'not json', '[]', {}, { steps: [] },
    { format: C.CHAIN_FORMAT, version: 1, steps: [{ recipeId: 'ghost' }] }];
  for (const j of junk) {
    let r;
    assert.doesNotThrow(() => { r = C.chainToPatch(j, fixtureProject()); }, `must not throw for ${String(j)}`);
    assert.equal(r.ok, false);
    assert.equal(r.patch, null);
    assert.ok(Array.isArray(r.errors) && r.errors.length > 0);
  }
});

test('composition cap: over-expanding chains are refused (validate + compose)', () => {
  const reg = customRegistry({ big: bigRecipe(400) });
  const chain = { format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION, steps: Array.from({ length: 3 }, () => ({ recipeId: 'big' })) };
  const v = C.validateChain(chain, { recipes: reg });
  assert.equal(v.valid, false);
  assert.ok(v.errors.some((e) => /chain expands to 1200 ops/.test(e)), v.errors.join('; '));
  const r = C.chainToPatch(chain, fixtureProject(), { recipes: reg });
  assert.equal(r.ok, false);
  assert.equal(r.patch, null);
  // under the cap it composes fine
  const chain2 = { format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION, steps: Array.from({ length: 2 }, () => ({ recipeId: 'big' })) };
  const r2 = C.chainToPatch(chain2, fixtureProject(), { recipes: reg });
  assert.equal(r2.ok, true, r2.errors.join('; '));
  assert.equal(r2.patch.ops.length, 800);
});

// ---------------------------------------------------------------------------
// determinism + purity
// ---------------------------------------------------------------------------

test('determinism: the same chain + project always yield a deep-equal patch', () => {
  const chain = C.buildChain([
    { presetId: 'portrait' },
    { recipeId: 'vertical-reframe-pack', params: { props: { fit: 'cover' } } },
    { recipeId: 'clean-audio-pack' }
  ], { name: 'det' });
  const p = fixtureProject();
  const a = C.chainToPatch(chain, p);
  const b = C.chainToPatch(chain, p);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b), 'stringify-stable (canonical key order)');
  // fresh clones of the same input behave identically
  const c = C.chainToPatch(JSON.parse(JSON.stringify(chain)), JSON.parse(JSON.stringify(p)));
  assert.deepEqual(c.patch, a.patch);
});

test('purity: frozen inputs work, are never mutated, outputs are frozen', () => {
  const chain = freezeDeep(C.buildChain([
    { presetId: 'square' },
    { recipeId: 'clean-audio-pack' }
  ], { name: 'frozen' }));
  const proj = freezeDeep(fixtureProject());
  const chainJson = JSON.stringify(chain);
  const projJson = JSON.stringify(proj);
  const r = C.chainToPatch(chain, proj);
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(JSON.stringify(chain), chainJson, 'chain input untouched');
  assert.equal(JSON.stringify(proj), projJson, 'project input untouched');
  assert.equal(Object.isFrozen(r), true);
  assert.equal(Object.isFrozen(r.patch), true);
  assert.equal(Object.isFrozen(r.patch.ops), true);
  assert.equal(Object.isFrozen(r.patch.ops[0]), true);
  assert.equal(Object.isFrozen(r.patch.plan), true);
  assert.equal(Object.isFrozen(r.patch.plan[0]), true);
  // the patch never aliases the input chain objects (deep clone on the way out)
  const aliasChain = C.buildChain([{ recipeId: 'vertical-reframe-pack', params: { props: { fit: 'cover' } } }]);
  const r2 = C.chainToPatch(aliasChain, proj);
  assert.equal(r2.ok, true, r2.errors.join('; '));
  assert.notEqual(r2.patch.ops[1].args, aliasChain.steps[0].params.props, 'composed args never alias the input params');
  assert.deepEqual(r2.patch.ops[1].args, { scope: 'all', fit: 'cover' });
});

// ---------------------------------------------------------------------------
// library shape: serialize/deserialize named chains
// ---------------------------------------------------------------------------

test('serializeChain/deserializeChain: round-trip + canonical form + junk refusal', () => {
  const chain = C.buildChain([
    { presetId: 'youtube', params: { fps: 60 } },
    { recipeId: 'caption-punchy-pack' }
  ], { name: 'Round Trip', description: 'serialize me' });
  const json = C.serializeChain(chain);
  const back = C.deserializeChain(json);
  assert.deepEqual(back, chain, 'deep-equal round-trip');
  assert.equal(Object.isFrozen(back), true);
  // BOM tolerated
  assert.deepEqual(C.deserializeChain('\ufeff' + json), chain);
  // unknown top-level/step keys are dropped from the canonical form
  const dirty = JSON.parse(json);
  dirty.extra = 1;
  dirty.steps[1].typo = 2;
  const clean = JSON.parse(C.serializeChain(dirty));
  assert.equal(clean.extra, undefined);
  assert.equal(clean.steps[1].typo, undefined);
  // junk refusal (the persistence surface throws loudly)
  assert.throws(() => C.serializeChain(null), /not a valid chain/);
  assert.throws(() => C.serializeChain({ format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION, steps: [] }), /not a valid chain/);
  assert.throws(() => C.deserializeChain('not json'), /not valid JSON/);
  assert.throws(() => C.deserializeChain('42'), /expected a chain object/);
  assert.throws(() => C.deserializeChain(JSON.stringify({ format: C.CHAIN_FORMAT, version: 99, steps: [{ presetId: 'youtube' }] })), /not a valid chain/);
});

test('serializeChainLibrary/deserializeChainLibrary: named-chain round-trip, all-or-nothing', () => {
  const lib = {
    'morning-pass': C.buildChain([
      { presetId: 'youtube' },
      { recipeId: 'clean-audio-pack' }
    ], { name: 'morning-pass' }),
    'vertical-night': C.buildChain([
      { presetId: 'shorts' },
      { recipeId: 'caption-punchy-pack', params: { 'subtitle-style': { uppercase: false } } }
    ], { name: 'vertical-night', description: 'second entry' })
  };
  const json = C.serializeChainLibrary(lib);
  const back = C.deserializeChainLibrary(json);
  assert.deepEqual(Object.keys(back), ['morning-pass', 'vertical-night']);
  assert.deepEqual(back['morning-pass'], lib['morning-pass']);
  assert.deepEqual(back['vertical-night'], lib['vertical-night']);
  assert.equal(Object.isFrozen(back), true);
  assert.equal(Object.isFrozen(back['morning-pass']), true);
  // envelope checks
  assert.throws(() => C.deserializeChainLibrary('not json'), /not valid JSON/);
  assert.throws(() => C.deserializeChainLibrary(JSON.stringify({ format: 'other', version: 1, chains: {} })), /format must be/);
  assert.throws(() => C.deserializeChainLibrary(JSON.stringify({ format: C.CHAIN_LIBRARY_FORMAT, version: 2, chains: {} })), /unsupported library version/);
  assert.throws(() => C.deserializeChainLibrary(JSON.stringify({ format: C.CHAIN_LIBRARY_FORMAT, version: C.CHAIN_VERSION, chains: [] })), /chains must be an object/);
  // ALL-OR-NOTHING: one bad entry refuses the whole library
  const good = JSON.parse(json);
  good.chains['broken'] = { format: C.CHAIN_FORMAT, version: C.CHAIN_VERSION, steps: [{ recipeId: 'ghost' }] };
  assert.throws(() => C.deserializeChainLibrary(JSON.stringify(good)), /whole library is refused/);
  // junk library inputs
  assert.throws(() => C.serializeChainLibrary(null), /expects a \{ name: chain/);
  assert.throws(() => C.serializeChainLibrary({ 'bad\u0000name': lib['morning-pass'] }), /control characters/);
  assert.throws(() => C.serializeChainLibrary({ ok: lib['morning-pass'], junk: null }), /not a valid chain/);
});

// ---------------------------------------------------------------------------
// summary + constants
// ---------------------------------------------------------------------------

test('chainSummary: defensive list shape (never throws)', () => {
  const chain = C.buildChain([{ presetId: 'youtube' }, { recipeId: 'clean-audio-pack' }], { name: 'sum' });
  const s = C.chainSummary(chain);
  assert.deepEqual(s, { name: 'sum', description: '', steps: 2, refs: ['youtube', 'clean-audio-pack'] });
  const junk = C.chainSummary(null);
  assert.deepEqual(junk, { name: '(unnamed)', description: '', steps: 0, refs: [] });
  const half = C.chainSummary({ steps: [null, { recipeId: 'x' }, { presetId: 'y' }, {}] });
  assert.deepEqual(half.refs, ['?', 'x', 'y', '?']);
});

test('engine constants pin the documented contract', () => {
  assert.equal(C.CHAIN_FORMAT, 'novacut-chain');
  assert.equal(C.CHAIN_VERSION, 1);
  assert.equal(C.CHAIN_LIBRARY_FORMAT, 'novacut-chain-library');
  assert.equal(C.CHAIN_PATCH_FORMAT, 'novacut-chain-patch');
  assert.equal(C.FAILING_STEP_POLICY, 'abort');
  assert.ok(C.CHAIN_LIMITS.steps > 0 && C.CHAIN_LIMITS.expandedOps > 0);
});