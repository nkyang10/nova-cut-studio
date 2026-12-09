// tests/presetio.test.mjs - Sprint 97A preset interchange engine contract
// (task-157). Hermetic: everything runs in-process against the pure ESM
// modules (presetio.js composing the nine library engines READ-ONLY). No
// ffmpeg, no disk writes, no DOM. UNREGISTERED - the lead registers it after
// the wave; run directly: node --test tests/presetio.test.mjs.
//
// NODE.TEST TRAP: always test(name, fn) - never the four-arg form (vacuous).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { core, ROOT } from './helpers.mjs';

const C = await core('color');
const LM = await core('lutmanager');
const LK = await core('looks');
const PIO = await core('presetio');
const TP = await core('textpresets');
const CH = await core('chain');
const RC = await core('recipes');
const TT = await core('texttemplates');
const PR = await core('presets');
const TM = await core('templates');

const deepFreeze = (v) => {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

// ---------------------------------------------------------------------------
// fixtures - one entry (or pair) per library, in the engines' own shapes
// ---------------------------------------------------------------------------

const goodLooks = [
  { id: 'sunset', name: 'Sunset Drive', category: 'cinematic', patch: { exposure: 0.06, lut: 'warm-golden' } },
  { id: 'noir', patch: { contrast: 2 } } // repaired: name -> id, contrast clamped to 1
];
const goodLuts = [
  { id: 'teal-orange', name: 'Teal & Orange', kind: 'pack', path: '' }
];
const goodTextTemplates = [
  { id: 'myLt', name: 'My Lower Third', category: 'lowerThird', patch: { x: 160, y: 880, size: 52 } }
];
const goodTextPresets = [
  { id: 'myPreset', name: 'My Preset', title: { size: 44 } }
];
const goodGradeRecipes = [
  { id: 'g1', recipe: { version: 1, kind: 'look', lookId: 'tealOrange' } },
  { id: 'g2', recipe: { version: 1, kind: 'patch', patch: { exposure: 0.2 } } }
];
const goodChains = [
  { name: 'reelPass', chain: { format: 'novacut-chain', version: 1, name: 'reelPass', steps: [{ presetId: 'shorts' }] } }
];
const goodRecipes = [
  { format: 'novacut-recipe', version: 1, name: 'My Pack', steps: [{ op: 'preset', args: { name: 'shorts' } }] }
];
const goodTemplates = [ { id: 'intro', name: 'Intro' }, { id: 'hook' } ];
const goodPresets = [ { id: 'classic', label: 'Classic' } ];

const ALL_LIBS = () => ({
  looks: goodLooks,
  luts: goodLuts,
  textTemplates: goodTextTemplates,
  textPresets: goodTextPresets,
  gradeRecipes: goodGradeRecipes,
  chains: goodChains,
  recipes: goodRecipes,
  templates: goodTemplates,
  presets: goodPresets
});

// A mutable document object from a clean build (for tamper tests).
const docOf = (libs, manifest) => {
  const b = PIO.buildBundleFromLibraries(libs, manifest ? { manifest } : {});
  return JSON.parse(PIO.serializePresetBundle(b.bundle));
};
const looksOnlyDoc = () => docOf({ looks: goodLooks });

// A tiny VALID .cube (size 2 -> 8 data lines) for the custom-text pins.
const TINY_CUBE = [
  'TITLE "Tiny"',
  'LUT_3D_SIZE 2',
  '0.000000 0.000000 0.000000',
  '1.000000 0.000000 0.000000',
  '0.000000 1.000000 0.000000',
  '1.000000 1.000000 0.000000',
  '0.000000 0.000000 1.000000',
  '1.000000 0.000000 1.000000',
  '0.000000 1.000000 1.000000',
  '1.000000 1.000000 1.000000',
  ''
].join('\n');

const PACK_IDS = C.LUT_PACK.map((l) => l.id).filter((id) => id !== 'none');

// ---------------------------------------------------------------------------
// 1. constants + limits
// ---------------------------------------------------------------------------

test('constants: format, version and the nine-engine order are frozen', () => {
  assert.equal(PIO.BUNDLE_FORMAT, 'novacut-preset-bundle');
  assert.equal(PIO.BUNDLE_VERSION, 1);
  assert.ok(Object.isFrozen(PIO.ENGINE_ORDER));
  assert.equal(PIO.ENGINE_ORDER.length, 9, 'the nine library engines');
  assert.deepEqual([...PIO.ENGINE_ORDER], [
    'looks', 'luts', 'textTemplates', 'textPresets', 'gradeRecipes',
    'chains', 'recipes', 'templates', 'presets'
  ]);
  assert.equal(PIO.APP_LABEL, 'NovaCut Studio');
  assert.ok(Object.isFrozen(PIO.PRESETIO_LIMITS));
  assert.ok(PIO.PRESETIO_LIMITS.entriesPerLibrary > 0);
  assert.ok(PIO.PRESETIO_LIMITS.id > 0 && PIO.PRESETIO_LIMITS.label > 0);
});

// ---------------------------------------------------------------------------
// 2. bundle round-trips (the all-or-nothing library precedent)
// ---------------------------------------------------------------------------

test('round-trip: a nine-library bundle survives serialize -> deserialize deep-equal', () => {
  const built = PIO.buildBundleFromLibraries(ALL_LIBS(), { manifest: { creator: 'Nova Team' } });
  assert.equal(built.ok, true, `no rejections expected: ${JSON.stringify(built.report.rejected)}`);
  const text = PIO.serializePresetBundle(built.bundle);
  const doc = PIO.deserializePresetBundle(text);
  assert.equal(doc.format, PIO.BUNDLE_FORMAT);
  assert.equal(doc.version, PIO.BUNDLE_VERSION);
  assert.equal(doc.manifest.creator, 'Nova Team');
  assert.deepEqual([...Object.keys(doc.libraries)], [...PIO.ENGINE_ORDER]);
  // every library rides back exactly what went out
  assert.deepEqual(JSON.parse(JSON.stringify(doc.libraries.looks.entries)), JSON.parse(JSON.stringify(built.bundle.libraries.looks.entries)));
  assert.deepEqual(JSON.parse(JSON.stringify(doc.libraries.chains.entries)), JSON.parse(JSON.stringify(built.bundle.libraries.chains.entries)));
  assert.deepEqual(JSON.parse(JSON.stringify(doc.libraries.recipes.entries)), JSON.parse(JSON.stringify(built.bundle.libraries.recipes.entries)));
  // re-serializing the loaded bundle yields identical bytes (canonical form)
  assert.equal(PIO.serializePresetBundle(doc), text);
});

test('serialize is deterministic: the same bundle yields identical bytes', () => {
  const b1 = PIO.buildBundleFromLibraries(ALL_LIBS()).bundle;
  const b2 = PIO.buildBundleFromLibraries(ALL_LIBS()).bundle;
  assert.equal(PIO.serializePresetBundle(b1), PIO.serializePresetBundle(b2));
  assert.equal(PIO.serializePresetBundle(b1), PIO.serializePresetBundle(b1));
});

test('entries are canonicalised to sorted identity order (input-order independent)', () => {
  const forward = PIO.buildBundleFromLibraries({ looks: goodLooks }).bundle;
  const reversed = PIO.buildBundleFromLibraries({ looks: [...goodLooks].reverse() }).bundle;
  assert.deepEqual(forward.libraries.looks.entries.map((e) => e.id), ['noir', 'sunset']);
  assert.equal(PIO.serializePresetBundle(forward), PIO.serializePresetBundle(reversed));
});

test('deserialize tolerates a BOM prefix', () => {
  const text = PIO.serializePresetBundle(PIO.buildBundleFromLibraries(ALL_LIBS()).bundle);
  const doc = PIO.deserializePresetBundle('\ufeff' + text);
  assert.ok(doc.libraries.looks.entries.length === 2);
});

test('looks entries ride the looks engine normalizer (clamped knobs + repaired name)', () => {
  const doc = PIO.deserializePresetBundle(
    PIO.serializePresetBundle(PIO.buildBundleFromLibraries({ looks: goodLooks }).bundle)
  );
  const noir = doc.libraries.looks.entries.find((e) => e.id === 'noir');
  assert.equal(noir.name, 'noir', 'missing name repairs to the id');
  assert.equal(noir.patch.contrast, 1, 'out-of-range knob clamps to 1');
  assert.ok(Object.isFrozen(noir));
});

test('grade-recipe entries canonicalise (look + patch kinds) through parseGradeRecipe', () => {
  const doc = PIO.deserializePresetBundle(
    PIO.serializePresetBundle(PIO.buildBundleFromLibraries({ gradeRecipes: goodGradeRecipes }).bundle)
  );
  const byId = Object.fromEntries(doc.libraries.gradeRecipes.entries.map((e) => [e.id, e]));
  assert.deepEqual(byId.g1.recipe, { version: 1, kind: 'look', lookId: 'tealOrange' });
  assert.deepEqual(byId.g2.recipe, { version: 1, kind: 'patch', patch: { exposure: 0.2 } });
});

test('chains entries carry {name, chain} and recipes entries ride verbatim', () => {
  const doc = PIO.deserializePresetBundle(
    PIO.serializePresetBundle(PIO.buildBundleFromLibraries({ chains: goodChains, recipes: goodRecipes }).bundle)
  );
  assert.equal(doc.libraries.chains.entries[0].name, 'reelPass');
  assert.equal(doc.libraries.chains.entries[0].chain.steps[0].presetId, 'shorts');
  assert.equal(doc.libraries.recipes.entries[0].name, 'My Pack');
  assert.equal(doc.libraries.recipes.entries[0].format, 'novacut-recipe');
});

test('only provided libraries get a key; empty arrays are real (count 0)', () => {
  const built = PIO.buildBundleFromLibraries({ looks: [] });
  assert.equal(built.ok, true);
  assert.deepEqual(built.bundle.manifest.engines, ['looks']);
  assert.deepEqual(built.bundle.manifest.counts, { looks: 0 });
  const text = PIO.serializePresetBundle(built.bundle);
  const doc = PIO.deserializePresetBundle(text);
  assert.deepEqual(doc.libraries.looks.entries, []);
  assert.equal(PIO.serializePresetBundle(doc), text);
});

// ---------------------------------------------------------------------------
// 3. all-or-nothing refusals (the loud class)
// ---------------------------------------------------------------------------

test('refuses invalid JSON loudly (throw) and reports it (validatePresetBundle)', () => {
  assert.throws(() => PIO.deserializePresetBundle('not json at all'), /not valid JSON/);
  const rep = PIO.validatePresetBundle('not json at all');
  assert.equal(rep.ok, false);
  assert.ok(rep.errors.length > 0);
});

test('refuses a wrong format string', () => {
  const doc = looksOnlyDoc();
  doc.format = 'novacut-some-other-format';
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /format must be/);
  assert.equal(PIO.validatePresetBundle(JSON.stringify(doc)).ok, false);
});

test('refuses an unsupported version', () => {
  const doc = looksOnlyDoc();
  doc.version = 2;
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /version/);
});

test('refuses a non-object document', () => {
  assert.throws(() => PIO.deserializePresetBundle('[]'), /bundle object/);
  assert.throws(() => PIO.deserializePresetBundle('42'), /bundle object/);
});

test('refuses an unknown library engine id', () => {
  const doc = looksOnlyDoc();
  doc.libraries.bogusEngine = { entries: [] };
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /unknown library engine id/);
  // and on the way out, too
  assert.throws(() => PIO.buildBundleFromLibraries({ bogusEngine: [] }), /unknown library engine id/);
});

test('refuses a library that is not { entries: [...] }', () => {
  const doc = looksOnlyDoc();
  doc.libraries.looks = { entries: 'nope' };
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /must be \{ entries/);
  const doc2 = looksOnlyDoc();
  doc2.libraries.looks = [goodLooks[0]]; // bare array, not wrapped
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc2)), /must be \{ entries/);
});

test('one invalid entry refuses the WHOLE bundle (never half-loaded); the report shows both sides', () => {
  const doc = looksOnlyDoc();
  doc.libraries.looks.entries.push({ id: '' }); // junk among the good
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /all-or-nothing/);
  const rep = PIO.validatePresetBundle(JSON.stringify(doc));
  assert.equal(rep.ok, false);
  assert.equal(rep.accepted.length, 2, 'the good entries are PREVIEWED as accepted');
  assert.equal(rep.rejected.length, 1);
  assert.equal(rep.rejected[0].engineId, 'looks');
  assert.ok(typeof rep.rejected[0].reason === 'string' && rep.rejected[0].reason.length > 0);
});

// ---------------------------------------------------------------------------
// 4. manifest honesty (counts match entries; no telemetry)
// ---------------------------------------------------------------------------

test('manifest counts must match the entries (a mismatch is refused)', () => {
  const doc = looksOnlyDoc();
  doc.manifest.counts.looks = 99;
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /counts\.looks/);
  const doc2 = looksOnlyDoc();
  doc2.manifest.counts.missing = 1;
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc2)), /counts/);
});

test('manifest engines must match the library keys', () => {
  const doc = looksOnlyDoc();
  doc.manifest.engines = ['looks', 'luts']; // luts is not in the bundle
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /manifest.engines/);
});

test('unknown manifest keys are refused (no telemetry, no side channels)', () => {
  const doc = looksOnlyDoc();
  doc.manifest.note = 'hello';
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /unknown manifest key/);
});

test('the app label is fixed; creator is optional but validated', () => {
  const doc = looksOnlyDoc();
  doc.manifest.app = 'Some Other App';
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /manifest.app/);
  // missing creator is fine
  const noCreator = looksOnlyDoc();
  delete noCreator.manifest.creator;
  assert.ok(PIO.deserializePresetBundle(JSON.stringify(noCreator)).manifest.creator === undefined);
  // junk creator is refused on the way out AND in
  const junk = PIO.buildBundleFromLibraries({ looks: goodLooks }, { manifest: { creator: 42 } });
  assert.equal(junk.ok, true, 'a junk creator label degrades, it does not kill the build');
  assert.equal(junk.bundle.manifest.creator, undefined);
  assert.ok(junk.report.warnings.some((m) => /creator/.test(m)));
  const doc2 = looksOnlyDoc();
  doc2.manifest.creator = '   ';
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc2)), /creator/);
});

// ---------------------------------------------------------------------------
// 5. per-engine rejection reports (each engine's junk class)
// ---------------------------------------------------------------------------

const buildWith = (engine, entries) =>
  PIO.buildBundleFromLibraries({ [engine]: entries });

test('looks junk entry is rejected with a reason; the good entries still ride', () => {
  const b = buildWith('looks', [{ nope: true }, goodLooks[0]]);
  assert.equal(b.ok, false);
  assert.equal(b.report.rejected.length, 1);
  assert.equal(b.report.rejected[0].index, 0);
  assert.match(b.report.rejected[0].reason, /looks engine refused/);
  assert.equal(b.bundle.libraries.looks.entries.length, 1);
});

test('luts junk entry is rejected (no usable id)', () => {
  const b = buildWith('luts', [{ name: 'no id' }]);
  assert.equal(b.ok, false);
  assert.match(b.report.rejected[0].reason, /luts engine refused/);
});

test('luts entry with a local file path is rejected on the way out (S56 lesson)', () => {
  const b = buildWith('luts', [{ id: 'mine', name: 'Mine', kind: 'custom', path: 'C:\\looks\\mine.cube' }]);
  assert.equal(b.ok, false);
  assert.match(b.report.rejected[0].reason, /machine-local path/);
});

test('textTemplates junk entry is rejected', () => {
  const b = buildWith('textTemplates', ['junk']);
  assert.equal(b.ok, false);
  assert.match(b.report.rejected[0].reason, /texttemplates engine refused/);
});

test('textPresets junk entry is rejected', () => {
  const b = buildWith('textPresets', [{ id: '' }]);
  assert.equal(b.ok, false);
  assert.match(b.report.rejected[0].reason, /textpresets engine refused/);
});

test('gradeRecipes junk recipe is rejected (the recipe carries the refusal)', () => {
  const b = buildWith('gradeRecipes', [
    { id: 'ok', recipe: { version: 1, kind: 'look', lookId: 'x' } },
    { id: 'bad', recipe: { version: 1, kind: 'bogus' } },
    { id: 'noRecipe' }
  ]);
  assert.equal(b.ok, false);
  assert.equal(b.report.rejected.length, 2);
  assert.match(b.report.rejected[0].reason, /recipe was refused/);
  assert.match(b.report.rejected[1].reason, /\{ id, recipe \}/);
  assert.equal(b.bundle.libraries.gradeRecipes.entries.length, 1);
});

test('chains junk is rejected (step without recipeId/presetId; bad name)', () => {
  const b = buildWith('chains', [
    { name: 'bad', chain: { format: 'novacut-chain', version: 1, steps: [{ nope: 1 }] } },
    { chain: { format: 'novacut-chain', version: 1, steps: [{ presetId: 'shorts' }] } },
    { name: 'ok', chain: { format: 'novacut-chain', version: 1, steps: [{ presetId: 'shorts' }] } }
  ]);
  assert.equal(b.ok, false);
  assert.equal(b.report.rejected.length, 2);
  assert.match(b.report.rejected[0].reason, /chain was refused/);
  assert.match(b.report.rejected[1].reason, /usable name/);
  assert.equal(b.bundle.libraries.chains.entries.length, 1);
});

test('recipes junk is rejected (no name; wrong format)', () => {
  const b = buildWith('recipes', [
    { format: 'novacut-recipe', version: 1, steps: [] },
    { format: 'novacut-recipe', version: 1, name: 'Bad', steps: [{ op: 'nope-op', args: {} }] },
    goodRecipes[0]
  ]);
  assert.equal(b.ok, false);
  assert.equal(b.report.rejected.length, 2);
  assert.match(b.report.rejected[0].reason, /name/);
  assert.equal(b.bundle.libraries.recipes.entries.length, 1);
});

test('templates entries are catalog REFERENCES (unknown id refused, known id rides)', () => {
  const b = buildWith('templates', [
    { id: 'not-in-catalog' },
    { id: 'intro', name: 'Intro' },
    { id: 'hook' }
  ]);
  assert.equal(b.ok, false);
  assert.equal(b.report.rejected.length, 1);
  assert.match(b.report.rejected[0].reason, /not in the templates.js catalog/);
  assert.deepEqual(b.bundle.libraries.templates.entries.map((e) => e.id), ['hook', 'intro']);
});

test('presets entries are CAPTION_STYLE references (unknown id refused, known id rides)', () => {
  const b = buildWith('presets', [
    { id: 'not-a-style' },
    { id: 'classic', label: 'Classic' },
    { id: 'bubble' }
  ]);
  assert.equal(b.ok, false);
  assert.equal(b.report.rejected.length, 1);
  assert.match(b.report.rejected[0].reason, /not in presets.js CAPTION_STYLES/);
  assert.deepEqual(b.bundle.libraries.presets.entries.map((e) => e.id), ['bubble', 'classic']);
});

test('chain registry pass-through: opts.recipes validates a user-recipe reference', () => {
  const userRecipe = { format: 'novacut-recipe', version: 1, name: 'U', steps: [{ op: 'preset', args: { name: 'square' } }] };
  const libs = { chains: [{ name: 'u', chain: { format: 'novacut-chain', version: 1, steps: [{ recipeId: 'my-user-recipe' }] } }] };
  const without = PIO.buildBundleFromLibraries(libs);
  assert.equal(without.ok, false, 'without the registry the user-recipe reference fails (the chain engine policy)');
  const withReg = PIO.buildBundleFromLibraries(libs, { recipes: { 'my-user-recipe': userRecipe } });
  assert.equal(withReg.ok, true, `registry pass-through: ${JSON.stringify(withReg.report.rejected)}`);
});

// ---------------------------------------------------------------------------
// 6. duplicate + cap policy within a bundle
// ---------------------------------------------------------------------------

test('duplicate identity within a library is rejected (the second occurrence)', () => {
  const b = buildWith('looks', [
    { id: 'dupe', name: 'First' },
    { id: 'dupe', name: 'Second' }
  ]);
  assert.equal(b.ok, false);
  assert.equal(b.report.accepted.length, 1);
  assert.match(b.report.rejected[0].reason, /duplicate identity "dupe"/);
});

test('duplicate identity in an input document refuses the whole bundle', () => {
  const doc = looksOnlyDoc();
  doc.libraries.looks.entries.push({ id: 'sunset', name: 'Impostor' }); // 'sunset' already rides
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /duplicate identity/);
});

test('entries beyond the per-library cap are rejected with a reason', () => {
  const many = [];
  for (let i = 0; i <= PIO.PRESETIO_LIMITS.entriesPerLibrary; i++) many.push({ id: `cap-${i}`, name: `Cap ${i}` });
  const b = buildWith('looks', many);
  assert.equal(b.ok, false);
  assert.equal(b.bundle.libraries.looks.entries.length, PIO.PRESETIO_LIMITS.entriesPerLibrary);
  assert.equal(b.report.rejected.length, 1);
  assert.match(b.report.rejected[0].reason, /cap/);
});

// ---------------------------------------------------------------------------
// 7. the no-local-paths rule (S56 placeholder-path lesson)
// ---------------------------------------------------------------------------

test('a look patch.lut {custom: path} is rejected on the way out', () => {
  const b = buildWith('looks', [{ id: 'x', patch: { lut: { custom: 'C:\\looks\\x.cube' } } }]);
  assert.equal(b.ok, false);
  assert.match(b.report.rejected[0].reason, /machine-local path/);
  // pack ids and library-entry references are NOT paths - they ride
  const ok = buildWith('looks', [
    { id: 'a', patch: { lut: 'warm-golden' } },
    { id: 'b', patch: { lut: { libraryEntry: 'rec601' } } }
  ]);
  assert.equal(ok.ok, true);
});

test('deserialize refuses a bundle carrying a path buried in an entry', () => {
  const doc = looksOnlyDoc();
  doc.libraries.looks.entries[0].patch.lut = { custom: '/home/someone/x.cube' };
  assert.throws(() => PIO.deserializePresetBundle(JSON.stringify(doc)), /machine-local path/);
});

test('the serialized bundle text carries no absolute-path strings', () => {
  const text = PIO.serializePresetBundle(PIO.buildBundleFromLibraries(ALL_LIBS()).bundle);
  // text-level: no Windows drive / UNC / scheme patterns in the document
  assert.doesNotMatch(text, /[A-Za-z]:[\\/]/);
  assert.doesNotMatch(text, /\\\\[^\\]+[\\/]/);
  assert.doesNotMatch(text, /file:\/\//i);
  // structure-level: no string VALUE anywhere looks like a path
  const walk = (v) => {
    if (typeof v === 'string') {
      assert.ok(!/^[A-Za-z]:[\\/]/.test(v), `drive path in value: ${v}`);
      assert.ok(!/^\/\//.test(v), `network path in value: ${v}`);
      return;
    }
    if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(JSON.parse(text));
});

// ---------------------------------------------------------------------------
// 8. purity: frozen outputs, frozen inputs, determinism, report safety
// ---------------------------------------------------------------------------

test('outputs are deep-frozen (bundle, manifest, entries, report)', () => {
  const built = PIO.buildBundleFromLibraries(ALL_LIBS());
  assert.ok(Object.isFrozen(built));
  assert.ok(Object.isFrozen(built.bundle));
  assert.ok(Object.isFrozen(built.bundle.manifest));
  assert.ok(Object.isFrozen(built.bundle.libraries.looks.entries[0]));
  assert.ok(Object.isFrozen(built.report));
  assert.ok(Object.isFrozen(built.report.accepted[0]));
  assert.ok(Object.isFrozen(built.report.accepted[0].entry));
  const doc = PIO.deserializePresetBundle(PIO.serializePresetBundle(built.bundle));
  assert.ok(Object.isFrozen(doc));
  assert.ok(Object.isFrozen(doc.libraries));
  assert.ok(Object.isFrozen(doc.libraries.recipes.entries[0]));
});

test('frozen inputs are never mutated (deep-equal before/after)', () => {
  const libs = deepFreeze(ALL_LIBS());
  const before = JSON.stringify(libs);
  PIO.buildBundleFromLibraries(libs);
  assert.equal(JSON.stringify(libs), before, 'the build must not touch its input');
  const doc = PIO.deserializePresetBundle(
    PIO.serializePresetBundle(PIO.buildBundleFromLibraries(libs).bundle)
  );
  assert.ok(doc.libraries.looks.entries.length === 2);
  assert.ok(doc.libraries.presets.entries[0].id === 'classic');
});

test('validatePresetBundle never throws on junk (the report surface)', () => {
  const junks = [undefined, null, 42, [], '{}', '{', '{"format":1}', '{"format":"novacut-preset-bundle","version":1}',
    '{"format":"novacut-preset-bundle","version":1,"manifest":null,"libraries":null}'];
  for (const j of junks) {
    const rep = PIO.validatePresetBundle(j);
    assert.equal(rep.ok, false);
    assert.ok(Array.isArray(rep.errors) && rep.errors.length > 0, `expected structural errors for ${show(j)}`);
    assert.ok(Array.isArray(rep.rejected));
    assert.ok(Array.isArray(rep.accepted));
  }
});

const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

// ---------------------------------------------------------------------------
// 9. cross-editor .cube export (byte-stable vs validateCubeLut)
// ---------------------------------------------------------------------------

test('every pack LUT exports a .cube that validateCubeLut accepts (size 16, zero errors)', () => {
  assert.deepEqual(PACK_IDS, ['teal-orange', 'vintage-fade', 'bw-classic', 'warm-golden', 'cool-movie']);
  for (const id of PACK_IDS) {
    const out = PIO.exportCubeLut(id);
    assert.equal(out.ok, true, `${id}: ${JSON.stringify(out.errors)}`);
    assert.ok(out.text.startsWith('TITLE "'), `${id}: TITLE header first`);
    const v = LM.validateCubeLut(out.text);
    assert.equal(v.ok, true, `${id}: ${JSON.stringify(v.errors)}`);
    assert.equal(v.size, C.LUT_SIZE, `${id}: grid size round-trips`);
    assert.equal(v.errors.length, 0, `${id}: zero parser errors`);
  }
});

test('.cube export is byte-stable: the same ref yields identical text', () => {
  for (const id of PACK_IDS) {
    assert.equal(PIO.exportCubeLut(id).text, PIO.exportCubeLut(id).text, `${id}: bytes stable`);
  }
  // the look route is byte-stable too
  const look = { id: 'l', name: 'L', category: 'creative', patch: { lut: 'warm-golden' } };
  assert.equal(PIO.exportCubeForLook(look).text, PIO.exportCubeForLook(look).text);
});

test('the none pack and unknown ids are refused with reasons', () => {
  const none = PIO.exportCubeLut('none');
  assert.equal(none.ok, false);
  assert.match(none.errors[0], /no LUT data/);
  const unknown = PIO.exportCubeLut('no-such-lut');
  assert.equal(unknown.ok, false);
  assert.match(unknown.errors[0], /not a known pack LUT/);
  const junk = PIO.exportCubeLut(42);
  assert.equal(junk.ok, false);
});

test('custom .cube text is validated pass-through (byte-identical, parser-clean)', () => {
  const out = PIO.exportCubeLut({ id: 'tiny', kind: 'custom', path: 'C:\\x\\tiny.cube' }, { cubeText: TINY_CUBE });
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  assert.equal(out.text, TINY_CUBE, 'pass-through preserves the other editor\u2019s bytes');
  const v = LM.validateCubeLut(out.text);
  assert.equal(v.ok, true);
  assert.equal(v.size, 2);
});

test('custom .cube text that fails validateCubeLut is refused with the parser errors', () => {
  const broken = 'TITLE "Broken"\nLUT_3D_SIZE 2\n0.5 0.5\n'; // truncated grid
  const out = PIO.exportCubeLut({ custom: 'C:\\x\\broken.cube' }, { cubeText: broken });
  assert.equal(out.ok, false);
  assert.ok(out.errors.length > 0);
  assert.match(out.errors.join(' '), /truncated/);
});

test('custom .cube without an injected source is refused (the engine never reads disks)', () => {
  const out = PIO.exportCubeLut({ custom: 'C:\\x\\mine.cube' });
  assert.equal(out.ok, false);
  assert.match(out.errors[0], /never reads disks/);
});

test('opts.readText injects the .cube text (the GUI reader seam)', () => {
  const out = PIO.exportCubeLut({ custom: 'C:\\x\\tiny.cube' }, { readText: (p) => (p.endsWith('.cube') ? TINY_CUBE : null) });
  assert.equal(out.ok, true);
  assert.equal(out.text, TINY_CUBE);
  const throwing = PIO.exportCubeLut({ custom: 'C:\\x\\tiny.cube' }, { readText: () => { throw new Error('disk on fire'); } });
  assert.equal(throwing.ok, false);
  assert.match(throwing.errors[0], /disk on fire/);
});

test('exportCubeForLook: a pack-LUT look exports; a knobs-only look refuses', () => {
  const packLook = { id: 'l1', name: 'Look One', category: 'creative', patch: { lut: 'warm-golden', contrast: 0.1 } };
  const out = PIO.exportCubeForLook(packLook);
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  assert.equal(out.name, 'Look One');
  assert.equal(LM.validateCubeLut(out.text).ok, true);
  const knobsOnly = PIO.exportCubeForLook({ id: 'l2', patch: { contrast: 0.1 } });
  assert.equal(knobsOnly.ok, false);
  assert.match(knobsOnly.errors[0], /no LUT/);
  const noneLut = PIO.exportCubeForLook({ id: 'l3', patch: { lut: 'none' } });
  assert.equal(noneLut.ok, false);
});

test('exportCubeForLook resolves a libraryEntry reference via opts.library', () => {
  const library = [{ id: 'teal-orange', name: 'Teal & Orange', kind: 'pack', path: '' }];
  const look = { id: 'l4', name: 'Ref Look', category: 'cinematic', patch: { lut: { libraryEntry: 'teal-orange' } } };
  const out = PIO.exportCubeForLook(look, { library });
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  assert.equal(LM.validateCubeLut(out.text).ok, true);
  const missing = PIO.exportCubeForLook({ id: 'l5', patch: { lut: { libraryEntry: 'ghost' } } }, { library });
  assert.equal(missing.ok, false);
  assert.match(missing.errors[0], /not found/);
  // a custom-kind library entry needs the injected text (the bytes are the GUI's)
  const customLook = { id: 'l6', patch: { lut: 'mine' } };
  const customLib = [{ id: 'mine', name: 'Mine', kind: 'custom', path: 'C:\\x\\mine.cube' }];
  const noText = PIO.exportCubeForLook(customLook, { library: customLib });
  assert.equal(noText.ok, false);
  assert.match(noText.errors[0], /never reads disks/);
  const withText = PIO.exportCubeForLook(customLook, { library: customLib, cubeText: TINY_CUBE });
  assert.equal(withText.ok, true);
});

// ---------------------------------------------------------------------------
// 10. mirror pins (templates.js / presets.js have NO entry normalizer - the
// bundle mirrors their registries; pin the mirror against the engine source)
// ---------------------------------------------------------------------------

test('mirror pin: templates.js catalog carries build() functions; presets.js owns CAPTION_STYLES', () => {
  const tsrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'templates.js'), 'utf8');
  assert.match(tsrc, /export const TEMPLATE_CATALOG/, 'the catalog export must stay');
  assert.match(tsrc, /build\(opts/, 'catalog entries carry build() functions - not data, hence the MIRROR decision');
  const psrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'presets.js'), 'utf8');
  assert.match(psrc, /export const CAPTION_STYLES/, 'the caption-style registry must stay');
  // the registry lookups the mirror rides still resolve
  assert.ok(TM.templateById('intro'));
  assert.ok(PR.captionStyle('classic'));
});

test('composition: bundle entries ride each engine\u2019s own library serializer', () => {
  const doc = PIO.deserializePresetBundle(
    PIO.serializePresetBundle(PIO.buildBundleFromLibraries(ALL_LIBS()).bundle)
  );
  // looks/luts/textTemplates/textPresets entries feed their engines' library
  // serializers unchanged (the composition contract: engines stay authorities)
  assert.equal(LK.serializeLookLibrary(doc.libraries.looks.entries).includes('novacut-look-library'), true);
  assert.equal(LM.serializeLutLibrary(doc.libraries.luts.entries).includes('novacut-lut-library'), true);
  assert.equal(TT.serializeTextTemplateLibrary(doc.libraries.textTemplates.entries).includes('novacut-text-template-library'), true);
  assert.equal(TP.serializeTextPresetLibrary(doc.libraries.textPresets.entries).includes('novacut-text-preset-library'), true);
  // chains feed the chain-library serializer (name -> chain map)
  const chainMap = Object.fromEntries(doc.libraries.chains.entries.map((e) => [e.name, e.chain]));
  assert.equal(CH.serializeChainLibrary(chainMap).includes('novacut-chain-library'), true);
});