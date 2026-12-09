// tests/textpresets.test.mjs - Sprint 82A (task-135) Text Presets engine.
// Hermetic tests for renderer/js/textpresets.js: the preset registry,
// presetToPatches composition through the five phase-10 text engines, the
// library serialize round-trip, applyTextPresetsToGroup batch shape,
// determinism, frozen-input purity and junk tolerance. Runs via
// `node --test tests/textpresets.test.mjs` directly (UNREGISTERED - the lead
// registers it after the wave).
//
// NODE.TEST TRAP (from S77-A): test(name, opts, opts2, fn) with FOUR args
// silently discards the body and passes vacuously - every test() below takes
// exactly TWO args (name, fn).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TEXT_PRESETS, TEXT_PRESET_IDS, TEXT_PRESET_LIBRARY_FORMAT, TEXT_PRESET_LIBRARY_VERSION,
  TEXT_PRESET_LIMITS, TEXT_PRESET_SURFACES, TEXT_PRESET_FRAME,
  textPresetById, normalizeTextPreset, resolveTextPreset, presetToPatches,
  serializeTextPresetLibrary, deserializeTextPresetLibrary, applyTextPresetsToGroup
} from '../renderer/js/textpresets.js';
// The five engines (READ-ONLY) - cross-checks compose against them.
import { kineticAnimIds, normalizeKineticSpec, animationSpecToDrawtext } from '../renderer/js/kinetictext.js';
import { normalizeTextTemplate, normalizeTitleState } from '../renderer/js/texttemplates.js';
import { normalizeSubtitleStyle, SUBTITLE_STYLE_DEFAULTS } from '../renderer/js/subtitlestyle.js';
import { normalizeTextLayout } from '../renderer/js/textlayout.js';
import { normalizeTextEffects, effectToDrawtext, TEXT_EFFECT_IDS } from '../renderer/js/texteffects.js';
import { TITLE_ANIM_IDS } from '../renderer/js/util.js';

const TITLE_KEYS = ['on', 'text', 'x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor', 'bgOpacity', 'uppercase', 'font'];
const TITLE_PATCH_KEYS = ['x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor', 'bgOpacity', 'uppercase', 'font'];
const SUBTITLE_PATCH_KEYS = Object.keys(SUBTITLE_STYLE_DEFAULTS).filter((k) => k !== 'on');
const KINETIC_IDS = kineticAnimIds();

const collectWarn = () => { const list = []; return { list, warn: (m) => list.push(String(m)) }; };
const deepClone = (v) => JSON.parse(JSON.stringify(v));
function deepFreezeAll(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreezeAll(v[k]);
  }
  return v;
}

// ---------------------------------------------------------------------------
// 1. the built-in registry
// ---------------------------------------------------------------------------

test('registry: frozen, unique ids, task examples present, limits respected', () => {
  assert.ok(Object.isFrozen(TEXT_PRESETS));
  assert.ok(Object.isFrozen(TEXT_PRESET_IDS));
  assert.deepEqual([...TEXT_PRESET_SURFACES], ['animation', 'title', 'subtitleStyle', 'layout', 'effects']);
  const ids = TEXT_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.deepEqual([...TEXT_PRESET_IDS].sort(), [...ids].sort());
  assert.ok(TEXT_PRESETS.length >= 8, 'a useful starter catalog');
  for (const required of ['socialCaption', 'cinematicTitle', 'lowerThirdBold', 'quoteElegant']) {
    assert.ok(ids.includes(required), `the task-named preset ${required} exists`);
  }
  for (const p of TEXT_PRESETS) {
    assert.ok(Object.isFrozen(p), 'entries are frozen');
    assert.ok(typeof p.id === 'string' && p.id.length > 0 && p.id.length <= TEXT_PRESET_LIMITS.id);
    assert.ok(typeof p.name === 'string' && p.name.length > 0 && p.name.length <= TEXT_PRESET_LIMITS.name);
    if (p.description !== undefined) {
      assert.ok(typeof p.description === 'string' && p.description.length <= TEXT_PRESET_LIMITS.description);
    }
  }
  // at least one preset exercises all five surfaces at once
  const allFive = TEXT_PRESETS.filter((p) =>
    p.animation !== undefined && p.title !== undefined && p.subtitleStyle !== undefined
    && p.layout !== undefined && p.effects !== undefined);
  assert.ok(allFive.length >= 1, 'a preset carries all five surfaces');
  // at least one caption-only preset (no title surface) and one title-only
  assert.ok(TEXT_PRESETS.some((p) => p.title === undefined && p.subtitleStyle !== undefined), 'a caption-only preset exists');
});

test('registry: every surface value is valid for its engine', () => {
  for (const p of TEXT_PRESETS) {
    // animation: a valid kinetic spec (fixed point of its own normalizer)
    if (p.animation !== undefined) {
      assert.deepEqual(deepClone(normalizeKineticSpec(p.animation)), deepClone(p.animation), `${p.id}.animation`);
      assert.ok(KINETIC_IDS.includes(p.animation.id), `${p.id}.animation.id`);
    }
    // title: S78-A patch knobs only, valid values, never text/on
    if (p.title !== undefined) {
      assert.ok(Object.isFrozen(p.title));
      for (const key of Object.keys(p.title)) {
        assert.ok(TITLE_PATCH_KEYS.includes(key), `${p.id}: unknown title patch key ${key}`);
      }
      assert.equal(p.title.text, undefined, `${p.id}: title patch must not carry text`);
      assert.equal(p.title.on, undefined, `${p.id}: title patch must not carry on`);
      if (p.title.x !== undefined) assert.ok(Number.isInteger(p.title.x) && p.title.x >= 0);
      if (p.title.y !== undefined) assert.ok(Number.isInteger(p.title.y) && p.title.y >= 0);
      if (p.title.size !== undefined) assert.ok(p.title.size >= 8 && p.title.size <= 400);
      if (p.title.color !== undefined) assert.match(p.title.color, /^#[0-9a-f]{6}$/);
      if (p.title.bgColor !== undefined) assert.match(p.title.bgColor, /^#[0-9a-f]{6}$/);
      if (p.title.animation !== undefined) assert.ok(TITLE_ANIM_IDS.includes(p.title.animation));
      if (p.title.bg !== undefined) assert.equal(typeof p.title.bg, 'boolean');
      if (p.title.uppercase !== undefined) assert.equal(typeof p.title.uppercase, 'boolean');
      if (p.title.bgOpacity !== undefined) assert.ok(p.title.bgOpacity >= 0 && p.title.bgOpacity <= 1);
      if (p.title.font !== undefined) assert.ok(['rounded', 'ui'].includes(p.title.font));
    }
    // subtitleStyle: S79-A model knobs only (never the on gate)
    if (p.subtitleStyle !== undefined) {
      assert.ok(Object.isFrozen(p.subtitleStyle));
      for (const key of Object.keys(p.subtitleStyle)) {
        assert.ok(SUBTITLE_PATCH_KEYS.includes(key), `${p.id}: unknown subtitleStyle key ${key}`);
      }
      assert.equal(p.subtitleStyle.on, undefined, `${p.id}: subtitleStyle must not carry on`);
    }
    // layout: fixed point of its own normalizer
    if (p.layout !== undefined) {
      assert.deepEqual(deepClone(normalizeTextLayout(p.layout)), deepClone(p.layout), `${p.id}.layout`);
    }
    // effects: the validated authoring bare form - valid slot ids, slot
    // values true/false/canonical object (the S81-A engine reads every
    // object slot as on, so the entry never stores the full model)
    if (p.effects !== undefined) {
      for (const key of Object.keys(p.effects)) {
        assert.ok(TEXT_EFFECT_IDS.includes(key), `${p.id}: unknown effect ${key}`);
        const v = p.effects[key];
        if (v === true || v === false) continue;
        assert.ok(v !== null && typeof v === 'object' && v.on === true,
          `${p.id}.effects.${key}: object slots read as on`);
      }
      // composing the entry through the engine yields the full model
      const full = normalizeTextEffects(p.effects);
      for (const id of TEXT_EFFECT_IDS) {
        assert.ok(full[id] !== null && typeof full[id] === 'object', `${p.id}: composed ${id} slot`);
      }
    }
  }
  // at least one kinetic-only animation id (no legacy mirror possible)
  assert.ok(TEXT_PRESETS.some((p) => p.animation !== undefined && !TITLE_ANIM_IDS.includes(p.animation.id)),
    'a preset carries a kinetic-only animation id');
  // at least one bare-id animation authoring form reached the registry as a spec
  assert.ok(TEXT_PRESETS.some((p) => p.animation !== undefined && typeof p.animation === 'object'));
});

test('registry: every built-in is a fixed point of normalizeTextPreset', () => {
  for (const p of TEXT_PRESETS) {
    const again = normalizeTextPreset(p);
    assert.deepEqual(deepClone(again), deepClone(p), `${p.id} normalizes to itself`);
  }
  // the synthetic-template path through normalizeTextTemplate is stable too
  for (const p of TEXT_PRESETS) {
    if (p.title === undefined) continue;
    const viaTemplate = normalizeTextTemplate({ id: p.id, name: p.name, category: 'titleCard', patch: p.title });
    assert.deepEqual(deepClone(viaTemplate.patch), deepClone(p.title), `${p.id} title patch survives normalizeTextTemplate`);
  }
});

test('registry: textPresetById lookups', () => {
  assert.equal(textPresetById('socialCaption').id, 'socialCaption');
  assert.equal(textPresetById('  socialCaption  ').id, 'socialCaption');
  assert.equal(textPresetById('nope'), null);
  assert.equal(textPresetById(''), null);
  assert.equal(textPresetById(null), null);
  assert.equal(textPresetById(42), null);
});

// ---------------------------------------------------------------------------
// 2. normalizeTextPreset
// ---------------------------------------------------------------------------

test('normalizeTextPreset: canonical minimal entry (name defaults to id)', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextPreset({ id: 'myPreset' }, warn);
  assert.ok(Object.isFrozen(entry));
  assert.deepEqual(Object.keys(entry), ['id', 'name']);
  assert.equal(entry.id, 'myPreset');
  assert.equal(entry.name, 'myPreset');
  assert.ok(list.some((m) => m.includes('no name')), 'the name fallback warns');
});

test('normalizeTextPreset: refuses unusable ids', () => {
  for (const junk of [null, undefined, 42, {}, '   ', 'bad\u0000id', []]) {
    const { list, warn } = collectWarn();
    assert.equal(normalizeTextPreset(junk, warn), null, `${JSON.stringify(junk)} refuses`);
    assert.ok(list.length > 0, 'a warning is reported');
  }
});

test('normalizeTextPreset: truncates id/name/description', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextPreset({
    id: 'x'.repeat(120),
    name: 'n'.repeat(200),
    description: 'd'.repeat(400)
  }, warn);
  assert.equal(entry.id.length, TEXT_PRESET_LIMITS.id);
  assert.equal(entry.name.length, TEXT_PRESET_LIMITS.name);
  assert.equal(entry.description.length, TEXT_PRESET_LIMITS.description);
  assert.ok(list.length >= 3, 'each truncation warns');
});

test('normalizeTextPreset: junk description drops, unknown keys never leak', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextPreset({ id: 'p', description: 42, foo: 'bar', constructor: 'x' }, warn);
  assert.equal(entry.description, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(entry, 'foo'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(entry, 'constructor'), false);
  assert.ok(list.some((m) => m.includes('description')), 'junk description warns');
  // __proto__ via JSON.parse is an own property - it must never spread
  const parsed = JSON.parse('{"id":"p2","__proto__":{"polluted":true},"title":{"size":40}}');
  const entry2 = normalizeTextPreset(parsed);
  assert.equal(entry2.polluted, undefined);
  assert.equal(Object.getPrototypeOf(entry2), Object.prototype);
  assert.deepEqual(Object.keys(entry2), ['id', 'name', 'title']);
  assert.equal(entry2.title.size, 40);
});

test('normalizeTextPreset: null surfaces are absent, junk surfaces drop with warnings', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextPreset({
    id: 'p', name: 'P', animation: null, title: null, subtitleStyle: null, layout: null, effects: null
  }, warn);
  assert.deepEqual(Object.keys(entry), ['id', 'name'], 'null surfaces leave no keys');
  assert.equal(list.length, 0, 'null is an explicit untouched marker - no warnings');

  const junk = collectWarn();
  const entry2 = normalizeTextPreset({
    id: 'p', name: 'P', title: 42, subtitleStyle: [], layout: 'nope', effects: 7
  }, junk.warn);
  assert.equal(entry2.title, undefined);
  assert.equal(entry2.subtitleStyle, undefined);
  assert.equal(entry2.layout, undefined);
  assert.equal(entry2.effects, undefined);
  assert.equal(junk.list.length, 4, 'each junk surface warns once');
});

test('normalizeTextPreset: junk animation repairs through normalizeKineticSpec', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextPreset({ id: 'p', animation: 42 }, warn);
  // the S77-A normalizer is total: junk repairs to the fade default + warning
  assert.deepEqual(deepClone(entry.animation), deepClone(normalizeKineticSpec(42)));
  assert.ok(list.some((m) => m.includes('kinetic')), 'the engine warning is forwarded');
});

test('normalizeTextPreset: junk title knobs drop, junk subtitle knobs are repaired/dropped', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextPreset({
    id: 'p',
    title: { size: 'huge', color: 'not a color!!', bg: 'yes', x: 100 },
    subtitleStyle: { size: 'big', bogusKnob: 1, bottom: 70 }
  }, warn);
  // title: junk knobs DROP (patch semantics - the base value survives)
  assert.equal(entry.title.size, undefined);
  assert.equal(entry.title.color, undefined);
  assert.equal(entry.title.bg, undefined);
  assert.equal(entry.title.x, 100);
  // subtitleStyle: carried keys only, canonical values via the engine
  assert.equal(entry.subtitleStyle.bogusKnob, undefined);
  assert.equal(entry.subtitleStyle.bottom, 70);
  assert.ok(list.length >= 4, 'the drops/repairs warn');
});

test('normalizeTextPreset: effects slots mirror the engine (objects read as on)', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextPreset({
    id: 'p',
    effects: {
      shadow: true,
      gradient: { on: false, from: '#FF0000' }, // on:false is IGNORED by the S81-A slot() - it warns
      stroke: false,
      background: { on: true, color: '#00FF00', radius: 8 },
      bogus: 1
    }
  }, warn);
  assert.equal(entry.effects.shadow, true);
  assert.equal(entry.effects.gradient.on, true, 'the engine reads every object slot as on');
  assert.equal(entry.effects.gradient.from, '#ff0000');
  assert.equal(entry.effects.stroke, false);
  assert.equal(entry.effects.background.radius, 8);
  assert.equal(entry.effects.background.opacity, 0.9);
  assert.equal(entry.effects.bogus, undefined);
  assert.ok(list.some((m) => m.includes('on:false')), 'the ignored on:false warns');
  assert.ok(list.some((m) => m.includes('bogus')), 'the unknown slot warns');
  // the authoring bare form is a fixed point of its own normalizer
  const again = normalizeTextPreset(entry);
  assert.deepEqual(deepClone(again.effects), deepClone(entry.effects));
  // the composed patch is the FULL canonical model (all four slots)
  const patches = presetToPatches('p', { presets: [entry] });
  for (const id of TEXT_EFFECT_IDS) {
    assert.ok(patches.effects[id] !== null && typeof patches.effects[id] === 'object', `composed ${id}`);
  }
});

// ---------------------------------------------------------------------------
// 3. presetToPatches - composition through the five engines
// ---------------------------------------------------------------------------

test('presetToPatches: unknown preset -> null + warning (never throws)', () => {
  const { list, warn } = collectWarn();
  assert.equal(presetToPatches('doesNotExist', { warn }), null);
  assert.ok(list.some((m) => m.includes('doesNotExist')));
  assert.equal(presetToPatches(42, { warn }), null);
  assert.equal(presetToPatches('', { warn }), null);
});

test('presetToPatches: socialCaption composes all five surfaces, normalized', () => {
  const patches = presetToPatches('socialCaption');
  assert.ok(Object.isFrozen(patches));
  assert.deepEqual(Object.keys(patches), ['title', 'subtitleStyle', 'layout', 'effects', 'animation']);
  const src = textPresetById('socialCaption');
  // animation: exactly normalizeKineticSpec of the source surface
  assert.deepEqual(deepClone(patches.animation), deepClone(normalizeKineticSpec(src.animation)));
  // title: S78-A knobs only, colors canonicalized lowercase by normalizeColor
  for (const key of Object.keys(patches.title)) assert.ok(TITLE_PATCH_KEYS.includes(key));
  assert.equal(patches.title.text, undefined);
  assert.match(patches.title.bgColor, /^#[0-9a-f]{6}$/);
  // subtitleStyle: carried keys only, values equal the engine projection
  const full = normalizeSubtitleStyle(src.subtitleStyle);
  for (const key of Object.keys(patches.subtitleStyle)) {
    assert.ok(SUBTITLE_PATCH_KEYS.includes(key));
    assert.deepEqual(patches.subtitleStyle[key], full[key], `subtitleStyle.${key}`);
  }
  // layout/effects: full canonical models
  assert.deepEqual(deepClone(patches.layout), deepClone(normalizeTextLayout(src.layout)));
  assert.deepEqual(deepClone(patches.effects), deepClone(normalizeTextEffects(src.effects)));
});

test('presetToPatches: legacy animation mirror rule', () => {
  // legacy kinetic ids mirror into the title patch (no explicit knob)
  assert.equal(presetToPatches('socialCaption').title.animation, 'pop');
  assert.equal(presetToPatches('lowerThirdBold').title.animation, 'slideup');
  assert.equal(presetToPatches('cleanMinimal').title.animation, 'fade');
  // kinetic-only ids never touch the legacy knob
  assert.equal(presetToPatches('cinematicTitle').title.animation, undefined);
  assert.equal(presetToPatches('neonPop').title.animation, undefined);
  assert.equal(presetToPatches('typewriterIntro').title.animation, undefined);
  // an explicit title.animation knob always wins over the mirror
  const { warn } = collectWarn();
  const explicit = presetToPatches('mirrorTest', {
    presets: [{ id: 'mirrorTest', animation: 'pop', title: { animation: 'fade', size: 40 } }],
    warn
  });
  assert.equal(explicit.title.animation, 'fade');
  assert.equal(explicit.title.size, 40);
  assert.equal(explicit.animation.id, 'pop'); // the animation surface still rides
});

test('presetToPatches: absent surfaces stay absent (patch semantics)', () => {
  const lowerThird = presetToPatches('lowerThirdBold');
  assert.deepEqual(Object.keys(lowerThird), ['title', 'animation']);
  const karaoke = presetToPatches('captionKaraoke');
  assert.deepEqual(Object.keys(karaoke), ['subtitleStyle', 'layout']);
  assert.equal('title' in karaoke, false);
});

test('presetToPatches: frame scaling follows the templateToTitlePatch convention', () => {
  const full = presetToPatches('socialCaption');
  const half = presetToPatches('socialCaption', { frame: { width: 960, height: 540 } });
  assert.equal(half.title.x, Math.round(full.title.x * 0.5));
  assert.equal(half.title.y, Math.round(full.title.y * 0.5));
  assert.equal(half.title.size, Math.max(8, Math.round(full.title.size * 0.5)));
  // non-title surfaces are untouched by frame scaling
  assert.deepEqual(deepClone(half.subtitleStyle), deepClone(full.subtitleStyle));
  // junk frame -> no scaling, no throw
  const junkFrame = presetToPatches('socialCaption', { frame: { width: 'nope', height: 0 } });
  assert.deepEqual(deepClone(junkFrame.title), deepClone(full.title));
});

test('presetToPatches: built-in registry wins over a same-id library entry', () => {
  const { list, warn } = collectWarn();
  const patches = presetToPatches('socialCaption', {
    presets: [{ id: 'socialCaption', title: { size: 9 } }],
    warn
  });
  assert.equal(patches.title.size, textPresetById('socialCaption').title.size, 'the built-in wins');
  assert.equal(list.length, 0, 'a built-in hit does not even search the library');
});

test('presetToPatches: library presets compose through the engines too', () => {
  const library = deserializeTextPresetLibrary(serializeTextPresetLibrary([{
    id: 'libPreset',
    name: 'Lib Preset',
    animation: { animation: 'wipeleft', entrance: 0.4 },
    title: { size: 60, color: '#ABCDEF', bg: true, bgColor: '#123456' },
    subtitleStyle: { size: 30, alignment: 8 },
    layout: { hAlign: 'left', vAlign: 'top', margin: { left: 80 } },
    effects: { background: { on: true, color: '#ff0000', radius: 12 } }
  }]));
  const patches = presetToPatches('libPreset', { presets: library });
  assert.equal(patches.title.size, 60);
  assert.equal(patches.title.color, '#abcdef', 'colors canonicalize lowercase');
  // wipeleft is a kinetic-only id (not in TITLE_ANIM_IDS) - no legacy mirror
  assert.equal(patches.title.animation, undefined);
  assert.equal(patches.animation.id, 'wipeleft');
  assert.equal(patches.subtitleStyle.alignment, 8);
  assert.equal(patches.layout.margin.left, 80);
  assert.equal(patches.effects.background.radius, 12);
});

test('presetToPatches: compositions feed the sibling engines without warnings', () => {
  // the kinetic spec drives the S77-A drawtext generator
  const kinetic = presetToPatches('socialCaption').animation;
  const drawtext = animationSpecToDrawtext(kinetic);
  assert.deepEqual(drawtext.warnings, []);
  assert.equal(drawtext.id, 'pop');
  // the effects model drives the S81-A drawtext payload
  const fx = effectToDrawtext(presetToPatches('socialCaption').effects, { fontSize: 52 });
  assert.deepEqual(fx.warnings, []);
  assert.equal(fx.options.shadowy, 4);
  // the neonPop gradient rides the composite payload, not drawtext options
  const neon = presetToPatches('neonPop');
  const neonFx = effectToDrawtext(neon.effects, { fontSize: 88 });
  assert.ok(neonFx.gradient, 'gradient produces the composite payload');
  assert.equal(neonFx.gradient.geometry.angle, 0);
  // the subtitleStyle patch feeds normalizeSubtitleStyle unchanged (idempotent)
  const cap = presetToPatches('captionKaraoke').subtitleStyle;
  const full = normalizeSubtitleStyle(cap);
  for (const key of Object.keys(cap)) assert.deepEqual(full[key], cap[key], `style.${key}`);
});

test('presetToPatches: determinism + registry purity', () => {
  const before = JSON.stringify(TEXT_PRESETS);
  const a = presetToPatches('quoteElegant');
  const b = presetToPatches('quoteElegant');
  assert.deepEqual(deepClone(a), deepClone(b));
  assert.equal(JSON.stringify(TEXT_PRESETS), before, 'the frozen registry is never mutated');
});

// ---------------------------------------------------------------------------
// 4. library shape (all-or-nothing, S78 envelope precedent)
// ---------------------------------------------------------------------------

test('library: serialize/deserialize round-trip', () => {
  const library = [
    { id: 'alpha', animation: 'fade', title: { size: 50 } },
    { id: 'beta', name: 'Beta Preset', subtitleStyle: { size: 36, bold: true } }
  ];
  const json = serializeTextPresetLibrary(library);
  const doc = JSON.parse(json);
  assert.equal(doc.format, TEXT_PRESET_LIBRARY_FORMAT);
  assert.equal(doc.version, TEXT_PRESET_LIBRARY_VERSION);
  assert.equal(doc.presets.length, 2);
  const back = deserializeTextPresetLibrary(json);
  assert.ok(Object.isFrozen(back));
  assert.deepEqual(deepClone(back), library.map((e) => deepClone(normalizeTextPreset(e))));
  assert.equal(back[0].name, 'alpha', 'the name fallback is canonical');
  assert.equal(back[1].subtitleStyle.bold, true);
  // serialize accepts { presets } and { entries } wrappers too
  assert.equal(JSON.parse(serializeTextPresetLibrary({ presets: library })).presets.length, 2);
  assert.equal(JSON.parse(serializeTextPresetLibrary({ entries: library })).presets.length, 2);
});

test('library: serialize refuses junk entries and duplicate ids (all-or-nothing)', () => {
  assert.throws(() => serializeTextPresetLibrary([{ id: 'ok' }, { id: 'ok' }]), /duplicate/);
  assert.throws(() => serializeTextPresetLibrary([{ id: 'ok' }, 42]), /whole library is refused/);
  assert.throws(() => serializeTextPresetLibrary('nope'), /expects an array/);
  assert.throws(() => serializeTextPresetLibrary(null), /expects an array/);
});

test('library: deserialize refuses junk / wrong format / wrong version (never half-loaded)', () => {
  const good = serializeTextPresetLibrary([{ id: 'ok', title: { size: 40 } }]);
  assert.throws(() => deserializeTextPresetLibrary('{not json'), /not valid JSON/);
  assert.throws(() => deserializeTextPresetLibrary(JSON.stringify({ format: 'other', version: 1, presets: [] })), /format/);
  assert.throws(() => deserializeTextPresetLibrary(JSON.stringify({ format: TEXT_PRESET_LIBRARY_FORMAT, version: 99, presets: [] })), /version/);
  assert.throws(() => deserializeTextPresetLibrary(JSON.stringify({ format: TEXT_PRESET_LIBRARY_FORMAT, version: 1, presets: 'nope' })), /must be an array/);
  assert.throws(() => deserializeTextPresetLibrary(JSON.stringify({ format: TEXT_PRESET_LIBRARY_FORMAT, version: 1, presets: [{ id: 'a' }, { id: 'a' }] })), /duplicate/);
  assert.throws(() => deserializeTextPresetLibrary(JSON.stringify({ format: TEXT_PRESET_LIBRARY_FORMAT, version: 1, presets: [{ id: 'a' }, 'junk'] })), /whole library is refused/);
  // BOM tolerated
  const bommed = '\uFEFF' + good;
  assert.equal(deserializeTextPresetLibrary(bommed).length, 1);
  // object input is accepted without parsing
  assert.equal(deserializeTextPresetLibrary(JSON.parse(good)).length, 1);
});

test('library: resolveTextPreset finds library entries, built-in wins', () => {
  const library = deserializeTextPresetLibrary(serializeTextPresetLibrary([{ id: 'libOnly', title: { size: 33 } }]));
  const hit = resolveTextPreset('libOnly', { presets: library });
  assert.equal(hit.id, 'libOnly');
  assert.equal(hit.title.size, 33);
  const builtin = resolveTextPreset('socialCaption', { presets: [{ id: 'socialCaption', title: { size: 9 } }] });
  assert.equal(builtin.title.size, textPresetById('socialCaption').title.size);
  const miss = collectWarn();
  assert.equal(resolveTextPreset('nobody', { presets: library, warn: miss.warn }), null);
  assert.ok(miss.list.length > 0);
});

// ---------------------------------------------------------------------------
// 5. applyTextPresetsToGroup - the batch (ONE undo step's data)
// ---------------------------------------------------------------------------

test('batch: shapes clips + cues into one undo step of data', () => {
  const targets = {
    clips: [
      { id: 'c1', title: { on: false, text: 'First title', x: 100, y: 200, size: 30 } },
      { id: 'c2', title: { on: true, text: 'Second title' } }
    ],
    cues: [
      { start: 1.5, end: 3.5, text: 'first cue' },
      { start: 4, end: 6, text: 'second cue' }
    ]
  };
  const result = applyTextPresetsToGroup('socialCaption', targets);
  assert.ok(Object.isFrozen(result));
  assert.equal(result.presetId, 'socialCaption');
  assert.equal(result.name, 'Social Caption');
  assert.deepEqual(Object.keys(result), ['presetId', 'name', 'patches', 'titleStates', 'cues', 'counts', 'warnings']);
  assert.deepEqual(result.counts, { clips: 2, cues: 2 });
  assert.deepEqual(result.warnings, []);
  // the group-level patches ride along (the GUI applies them in one pushHistory)
  assert.deepEqual(deepClone(result.patches), deepClone(presetToPatches('socialCaption')));
  // titleStates: full canonical states, patch merged over each clip's own state
  assert.equal(result.titleStates.length, 2);
  for (const state of result.titleStates) {
    for (const key of TITLE_KEYS) assert.ok(key in state, `title state carries ${key}`);
    assert.equal(state.on, true, 'applying a preset forces the title on');
  }
  assert.equal(result.titleStates[0].text, 'First title', 'text is NEVER touched');
  assert.equal(result.titleStates[1].text, 'Second title');
  // the clip's own x/y are overridden by the patch; the patch's keys win
  assert.equal(result.titleStates[0].x, 960);
  assert.equal(result.titleStates[0].size, 52);
  assert.equal(result.titleStates[0].uppercase, true);
  assert.equal(result.titleStates[0].animation, 'pop');
  // absent patch keys keep the base: no title knob absent here except... verify
  // against the source patch that every patch key landed on both states
  for (const key of Object.keys(presetToPatches('socialCaption').title)) {
    assert.deepEqual(result.titleStates[0][key], result.titleStates[1][key], `patch key ${key} applies to all clips`);
  }
  // cue descriptors
  assert.equal(result.cues.length, 2);
  assert.deepEqual(result.cues[0], {
    index: 0, start: 1.5, end: 3.5, text: 'first cue',
    stylePatch: result.patches.subtitleStyle
  });
  assert.equal(result.cues[1].start, 4);
  assert.ok(Object.isFrozen(result.cues[0]));
});

test('batch: presets without a subtitle surface leave stylePatch null', () => {
  const result = applyTextPresetsToGroup('lowerThirdBold', { cues: [{ start: 0, end: 2, text: 'x' }] });
  assert.equal(result.cues[0].stylePatch, null);
  assert.equal(result.patches.subtitleStyle, undefined);
});

test('batch: a title-less preset still forces clips on (defaults + on=true)', () => {
  const result = applyTextPresetsToGroup('captionKaraoke', { clips: [{ id: 'c', title: { text: 'keep me' } }] });
  assert.equal(result.titleStates.length, 1);
  assert.equal(result.titleStates[0].on, true);
  assert.equal(result.titleStates[0].text, 'keep me');
  assert.equal(result.titleStates[0].size, 64, 'the store default size survives');
});

test('batch: junk clips/cues degrade with prefixed warnings (never throw)', () => {
  const { list, warn } = collectWarn();
  const result = applyTextPresetsToGroup('socialCaption', {
    clips: [42, { id: 'ok', title: { text: 'fine' } }],
    cues: ['junk', { start: 'abc', end: 2, text: 77 }]
  }, { warn });
  assert.equal(result.titleStates.length, 2);
  assert.equal(result.titleStates[0].on, true, 'even a junk clip gets a canonical on-state');
  assert.equal(result.titleStates[1].text, 'fine');
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].start, 0);
  assert.equal(result.cues[0].end, 0.5, 'end <= start degrades to start + 0.5');
  assert.equal(result.cues[1].start, 0, 'junk start degrades to 0');
  assert.equal(result.cues[1].text, '77', 'non-string text is coerced');
  assert.ok(list.some((m) => m.startsWith('clips[0]:')), 'clip warnings are prefixed');
  assert.ok(list.some((m) => m.startsWith('cues[0]:')), 'cue warnings are prefixed');
  assert.equal(result.warnings.length, list.length, 'the returned warnings mirror the callback');
});

test('batch: refuses loudly (all-or-nothing - nothing half-applies)', () => {
  assert.throws(() => applyTextPresetsToGroup('nope', { clips: [{ title: {} }] }), /not known/);
  assert.throws(() => applyTextPresetsToGroup('socialCaption', 'nope'), /targets object/);
  assert.throws(() => applyTextPresetsToGroup('socialCaption', null), /targets object/);
  assert.throws(() => applyTextPresetsToGroup('socialCaption', { clips: 'nope' }), /clips must be an array/);
  assert.throws(() => applyTextPresetsToGroup('socialCaption', { cues: 'nope' }), /cues must be an array/);
  assert.throws(() => applyTextPresetsToGroup('socialCaption', {}), /at least one target/);
  assert.throws(() => applyTextPresetsToGroup('socialCaption', { clips: [], cues: [] }), /at least one target/);
});

test('batch: one-sided groups are legal (clips-only or cues-only)', () => {
  const clipsOnly = applyTextPresetsToGroup('socialCaption', { clips: [{ title: { text: 'a' } }] });
  assert.equal(clipsOnly.cues.length, 0);
  assert.deepEqual(clipsOnly.counts, { clips: 1, cues: 0 });
  const cuesOnly = applyTextPresetsToGroup('socialCaption', { cues: [{ start: 0, end: 1, text: 'b' }] });
  assert.equal(cuesOnly.titleStates.length, 0);
  assert.deepEqual(cuesOnly.counts, { clips: 0, cues: 1 });
});

test('batch: frame scaling + library presets flow through', () => {
  const full = applyTextPresetsToGroup('socialCaption', { clips: [{ title: { text: 'a' } }] });
  const scaled = applyTextPresetsToGroup('socialCaption', { clips: [{ title: { text: 'a' } }], }, { frame: { width: 1920, height: 540 } });
  assert.equal(scaled.titleStates[0].y, Math.round(full.patches.title.y * 0.5));
  assert.equal(scaled.titleStates[0].x, full.patches.title.x);
  const library = deserializeTextPresetLibrary(serializeTextPresetLibrary([{ id: 'batchLib', title: { size: 45, uppercase: true } }]));
  const viaLib = applyTextPresetsToGroup('batchLib', { clips: [{ title: { text: 'z' } }], cues: [{ start: 0, end: 1, text: 'z' }] }, { presets: library });
  assert.equal(viaLib.titleStates[0].size, 45);
  assert.equal(viaLib.titleStates[0].uppercase, true);
  assert.equal(viaLib.cues[0].stylePatch, null, 'the library preset has no subtitle surface');
});

test('batch: determinism + frozen-input purity', () => {
  const targets = deepFreezeAll({
    clips: [{ id: 'c1', title: { on: false, text: 'Frozen', size: 22 } }],
    cues: [{ start: 2, end: 4, text: 'frozen cue' }]
  });
  const snapshot = JSON.stringify(targets);
  const opts = deepFreezeAll({ frame: { width: 1920, height: 1080 } });
  const a = applyTextPresetsToGroup('cinematicTitle', targets, opts);
  const b = applyTextPresetsToGroup('cinematicTitle', targets, opts);
  assert.equal(JSON.stringify(targets), snapshot, 'frozen inputs are never mutated');
  assert.deepEqual(deepClone(a), deepClone(b), 'same input -> deep-equal output');
  // every nested piece is frozen
  assert.ok(Object.isFrozen(a.titleStates));
  assert.ok(Object.isFrozen(a.titleStates[0]));
  assert.ok(Object.isFrozen(a.cues));
  assert.ok(Object.isFrozen(a.cues[0]));
  assert.ok(Object.isFrozen(a.patches));
  assert.ok(Object.isFrozen(a.counts));
});

// ---------------------------------------------------------------------------
// 6. whole-module purity sweep
// ---------------------------------------------------------------------------

test('module: repeated calls across every preset are deterministic and pure', () => {
  const registryBefore = JSON.stringify(TEXT_PRESETS);
  for (const id of TEXT_PRESET_IDS) {
    const p1 = presetToPatches(id);
    const p2 = presetToPatches(id);
    assert.deepEqual(deepClone(p1), deepClone(p2), `${id} patches are deterministic`);
    const batch = applyTextPresetsToGroup(id, {
      clips: [{ title: { text: `t-${id}` } }],
      cues: [{ start: 0, end: 1, text: `c-${id}` }]
    });
    assert.equal(batch.presetId, id);
    assert.equal(batch.titleStates[0].text, `t-${id}`);
    assert.equal(batch.cues[0].text, `c-${id}`);
  }
  assert.equal(JSON.stringify(TEXT_PRESETS), registryBefore, 'the registry survives every call');
  // library serialization of the whole built-in catalog round-trips
  const lib = serializeTextPresetLibrary(TEXT_PRESETS);
  const back = deserializeTextPresetLibrary(lib);
  assert.deepEqual(deepClone(back), deepClone(TEXT_PRESETS));
});