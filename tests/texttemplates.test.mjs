// tests/texttemplates.test.mjs - hermetic tests for the S78A text templates
// engine (renderer/js/texttemplates.js, task-130). Runs via node --test
// directly (UNREGISTERED - the lead registers it after the wave).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TEXT_TEMPLATES, TEXT_TEMPLATE_IDS, TEXT_TEMPLATE_CATEGORIES, TEXT_TEMPLATE_LIMITS,
  TEXT_TEMPLATE_FRAME, TEXT_TEMPLATE_LIBRARY_FORMAT, TEXT_TEMPLATE_LIBRARY_VERSION,
  textTemplateById, normalizeTextTemplate, templateToTitlePatch, templateToCaptionPatch,
  serializeTextTemplateLibrary, deserializeTextTemplateLibrary,
  normalizeTitleState, applyTextTemplatesToGroup
} from '../renderer/js/texttemplates.js';
import { TITLE_ANIM_IDS, normalizeColor } from '../renderer/js/util.js';

const TITLE_KEYS = ['on', 'text', 'x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor', 'bgOpacity', 'uppercase', 'font'];
const PATCH_KEYS = ['x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor', 'bgOpacity', 'uppercase', 'font'];
const CAPTION_KEYS = ['size', 'color', 'bottom', 'outline', 'bg', 'bgColor', 'bgOpacity', 'animation', 'uppercase'];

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

test('registry: frozen, unique ids, every category populated', () => {
  assert.ok(Object.isFrozen(TEXT_TEMPLATES));
  assert.ok(Object.isFrozen(TEXT_TEMPLATE_IDS));
  assert.ok(Object.isFrozen(TEXT_TEMPLATE_CATEGORIES));
  assert.deepEqual([...TEXT_TEMPLATE_CATEGORIES], ['lowerThird', 'titleCard', 'quote', 'socialOverlay']);
  const ids = TEXT_TEMPLATES.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.deepEqual([...TEXT_TEMPLATE_IDS].sort(), [...ids].sort());
  for (const cat of TEXT_TEMPLATE_CATEGORIES) {
    assert.ok(TEXT_TEMPLATES.some((t) => t.category === cat), `category ${cat} has entries`);
  }
  for (const t of TEXT_TEMPLATES) {
    assert.ok(Object.isFrozen(t), 'entries are frozen');
    assert.ok(Object.isFrozen(t.patch), 'patches are frozen');
    assert.ok(typeof t.id === 'string' && t.id.length > 0);
    assert.ok(typeof t.name === 'string' && t.name.length > 0 && t.name.length <= TEXT_TEMPLATE_LIMITS.name);
    assert.ok(TEXT_TEMPLATE_CATEGORIES.includes(t.category));
  }
});

test('registry: every patch value is valid for the title render path', () => {
  for (const t of TEXT_TEMPLATES) {
    for (const key of Object.keys(t.patch)) {
      assert.ok(PATCH_KEYS.includes(key), `${t.id}: unknown patch key ${key}`);
    }
    const p = t.patch;
    if (p.x !== undefined) assert.ok(Number.isInteger(p.x) && p.x >= 0, `${t.id}.x`);
    if (p.y !== undefined) assert.ok(Number.isInteger(p.y) && p.y >= 0, `${t.id}.y`);
    if (p.size !== undefined) assert.ok(p.size >= 8 && p.size <= 400, `${t.id}.size`);
    if (p.animation !== undefined) assert.ok(TITLE_ANIM_IDS.includes(p.animation), `${t.id}.animation`);
    if (p.bg !== undefined) assert.equal(typeof p.bg, 'boolean');
    if (p.uppercase !== undefined) assert.equal(typeof p.uppercase, 'boolean');
    if (p.bgOpacity !== undefined) assert.ok(p.bgOpacity >= 0 && p.bgOpacity <= 1);
    for (const ck of ['color', 'bgColor']) {
      if (p[ck] !== undefined) assert.notEqual(normalizeColor(p[ck], null), null, `${t.id}.${ck}`);
    }
    if (p.font !== undefined) assert.ok(typeof p.font === 'string' && p.font.trim());
    // templates never carry content or the on/off switch
    assert.equal(p.text, undefined, `${t.id}: patch must not carry text`);
    assert.equal(p.on, undefined, `${t.id}: patch must not carry on`);
    if (t.captionPatch !== undefined) {
      for (const key of Object.keys(t.captionPatch)) assert.ok(CAPTION_KEYS.includes(key), `${t.id}: unknown captionPatch key ${key}`);
    }
  }
  // at least one template exercises the caption path
  assert.ok(TEXT_TEMPLATES.some((t) => t.captionPatch !== undefined), 'a template carries a captionPatch');
});

test('registry: textTemplateById lookups', () => {
  assert.equal(textTemplateById('ltClassic').id, 'ltClassic');
  assert.equal(textTemplateById('  ltClassic  ').id, 'ltClassic');
  assert.equal(textTemplateById('nope'), null);
  assert.equal(textTemplateById(''), null);
  assert.equal(textTemplateById(null), null);
  assert.equal(textTemplateById(42), null);
});

// ---------------------------------------------------------------------------
// 2. templateToTitlePatch
// ---------------------------------------------------------------------------

test('templateToTitlePatch: known template -> frozen patch, no content keys', () => {
  const patch = templateToTitlePatch('ltClassic');
  assert.ok(Object.isFrozen(patch));
  assert.deepEqual(Object.keys(patch), Object.keys(TEXT_TEMPLATES.find((t) => t.id === 'ltClassic').patch));
  assert.equal(patch.text, undefined);
  assert.equal(patch.on, undefined);
  // composing with the store's default title yields a valid full title state
  const base = { on: false, text: 'Jane Doe', x: 960, y: 540, size: 64, color: '#ffffff', animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded' };
  const composed = normalizeTitleState({ ...base, ...patch });
  for (const key of TITLE_KEYS) assert.ok(key in composed);
  assert.equal(composed.text, 'Jane Doe');
  assert.equal(composed.size, patch.size);
  assert.equal(composed.x, patch.x);
});

test('templateToTitlePatch: absent keys keep the base (patch semantics)', () => {
  // ltMinimal carries bg:false but no bgColor -> a base bgColor survives.
  const patch = templateToTitlePatch('ltMinimal');
  assert.equal(patch.bg, false);
  assert.equal('bgColor' in patch, false);
  const base = { on: false, text: 'host', x: 10, y: 10, size: 30, color: '#000000', animation: 'none', bg: true, bgColor: '#123456', bgOpacity: 0.3, uppercase: true, font: 'ui' };
  const composed = normalizeTitleState({ ...base, ...patch });
  assert.equal(composed.bgColor, '#123456');
  assert.equal(composed.bgOpacity, 0.3);
});

test('templateToTitlePatch: unknown/junk ids -> null + warning', () => {
  const { list, warn } = collectWarn();
  assert.equal(templateToTitlePatch('nope', { warn }), null);
  assert.equal(list.length, 1);
  assert.match(list[0], /not a known template/);
  list.length = 0;
  assert.equal(templateToTitlePatch('', { warn }), null);
  assert.equal(list.length, 1);
  list.length = 0;
  assert.equal(templateToTitlePatch(null, { warn }), null);
  assert.equal(templateToTitlePatch({}, { warn }), null);
});

test('templateToTitlePatch: library lookup, junk dropped, built-in wins', () => {
  const { list, warn } = collectWarn();
  const lib = [
    { id: 'myLower', name: 'My Lower', category: 'lowerThird', patch: { x: 200, y: 900, size: 48, animation: 'pop' } },
    { id: 'ltClassic', name: 'Hijack attempt', patch: { size: 10 } }, // same id as built-in
    'junk', { noId: true }
  ];
  const p1 = templateToTitlePatch('myLower', { templates: lib, warn });
  assert.equal(p1.x, 200);
  assert.equal(p1.size, 48);
  assert.equal(list.length, 0, 'a hit stops the search - untouched junk stays silent');
  const p2 = templateToTitlePatch('ltClassic', { templates: lib, warn });
  assert.equal(p2.size, TEXT_TEMPLATES.find((t) => t.id === 'ltClassic').patch.size, 'built-in wins over a same-id library entry');
  // a MISS examines the whole library: every junk entry warns
  list.length = 0;
  assert.equal(templateToTitlePatch('ghost', { templates: lib, warn }), null);
  assert.ok(list.some((m) => /not an object/.test(m)), 'junk string entry warns');
  assert.ok(list.some((m) => /no usable id/.test(m)), 'id-less entry warns');
});

test('templateToTitlePatch: frame scaling follows the rescale convention', () => {
  const base = templateToTitlePatch('ltClassic');
  const half = templateToTitlePatch('ltClassic', { frame: { width: 960, height: 540 } });
  assert.equal(half.x, Math.round(base.x * 0.5));
  assert.equal(half.y, Math.round(base.y * 0.5));
  assert.equal(half.size, Math.max(8, Math.round(base.size * 0.5)));
  // non-uniform frame: size scales by min(sx, sy)
  const tall = templateToTitlePatch('tcCentered', { frame: { width: 1080, height: 1920 } });
  assert.equal(tall.x, Math.round(960 * (1080 / 1920)));
  assert.equal(tall.y, Math.round(540 * (1920 / 1080)));
  assert.equal(tall.size, Math.round(96 * Math.min(1080 / 1920, 1920 / 1080)));
  // invalid frame -> no scaling (reference frame kept)
  assert.deepEqual(templateToTitlePatch('ltClassic', { frame: { width: 0, height: 10 } }), base);
  assert.deepEqual(templateToTitlePatch('ltClassic', { frame: 'nope' }), base);
});

test('templateToCaptionPatch: caption templates carry a subtitle patch', () => {
  const patch = templateToCaptionPatch('quoteHighlight');
  assert.ok(Object.isFrozen(patch));
  assert.equal(patch.outline, false);
  assert.equal(patch.bgColor.toLowerCase(), '#ffe9a8');
  assert.equal(templateToCaptionPatch('ltClassic'), null, 'a title-only template has no caption patch');
  const { list, warn } = collectWarn();
  assert.equal(templateToCaptionPatch('nope', { warn }), null);
  assert.match(list[0], /not a known template/);
});

// ---------------------------------------------------------------------------
// 3. normalizeTextTemplate
// ---------------------------------------------------------------------------

test('normalizeTextTemplate: repairs (name, category, clamps, drops)', () => {
  const { list, warn } = collectWarn();
  const entry = normalizeTextTemplate({
    id: ' myCustom ',
    category: 'wat',
    patch: { x: 'abc', y: -5, size: 9999, animation: 'zoom', bg: 'yes', bgOpacity: 4, color: 'not a color', font: 'rounded' }
  }, warn);
  assert.ok(entry);
  assert.equal(entry.id, 'myCustom');
  assert.equal(entry.name, 'myCustom', 'missing name -> id');
  assert.equal(entry.category, 'titleCard', 'junk category -> titleCard');
  assert.equal('x' in entry.patch, false, 'junk x dropped');
  assert.equal(entry.patch.y, 0, 'negative y clamped to 0');
  assert.equal(entry.patch.size, 400, 'size clamped to 400');
  assert.equal('animation' in entry.patch, false, 'junk animation dropped');
  assert.equal('bg' in entry.patch, false, 'junk bg dropped');
  assert.equal(entry.patch.bgOpacity, 1, 'bgOpacity clamped to 1');
  assert.equal('color' in entry.patch, false, 'junk color dropped');
  assert.equal(entry.patch.font, 'rounded');
  assert.ok(list.length >= 6, `every repair warns (got ${list.length})`);
});

test('normalizeTextTemplate: refusals and truncation', () => {
  const { list, warn } = collectWarn();
  assert.equal(normalizeTextTemplate(null, warn), null);
  assert.equal(normalizeTextTemplate('nope', warn), null);
  assert.equal(normalizeTextTemplate({ name: 'x' }, warn), null, 'no id -> refused');
  assert.equal(normalizeTextTemplate({ id: '   ' }, warn), null);
  const longId = normalizeTextTemplate({ id: 'a'.repeat(200) }, warn);
  assert.equal(longId.id.length, TEXT_TEMPLATE_LIMITS.id);
  const longName = normalizeTextTemplate({ id: 'ok', name: 'b'.repeat(300) }, warn);
  assert.equal(longName.name.length, TEXT_TEMPLATE_LIMITS.name);
});

test('normalizeTextTemplate: junk patch/captionPatch degrade, unknown keys never leak', () => {
  const { list, warn } = collectWarn();
  const a = normalizeTextTemplate({ id: 'a', patch: 'junk' }, warn);
  assert.deepEqual(a.patch, {});
  assert.ok(list.some((m) => /patch is not an object/.test(m)));
  const b = normalizeTextTemplate({ id: 'b', patch: {}, captionPatch: 42 }, warn);
  assert.equal('captionPatch' in b, false, 'junk captionPatch dropped');
  assert.ok(list.some((m) => /captionPatch is not an object/.test(m)));
  const c = normalizeTextTemplate({ id: 'c', patch: { toString: 'x', constructor: 'y', __proto__: 'z', size: 50 }, captionPatch: { outline: true, bogus: 1 } }, warn);
  assert.deepEqual(Object.keys(c.patch), ['size']);
  assert.deepEqual(Object.keys(c.captionPatch), ['outline']);
  assert.equal(Object.getPrototypeOf(c.patch), Object.prototype);
});

test('normalizeTextTemplate: frozen input is never mutated; results deep-frozen', () => {
  const input = deepFreezeAll({ id: 'frozen', name: 'F', category: 'quote', patch: { size: 60, bgOpacity: '0.5' }, captionPatch: { outline: true } });
  const before = JSON.stringify(input);
  const out = normalizeTextTemplate(input);
  assert.equal(JSON.stringify(input), before, 'frozen input untouched');
  assert.ok(Object.isFrozen(out));
  assert.ok(Object.isFrozen(out.patch));
  assert.equal(out.patch.bgOpacity, 0.5, 'numeric-string bgOpacity accepted');
});

test('normalizeTextTemplate: determinism (same input -> deep-equal output)', () => {
  const input = { id: 'det', name: 'Det', category: 'socialOverlay', patch: { x: 100.6, size: 50.4, bgOpacity: 0.123456, animation: 'pop' } };
  const a = normalizeTextTemplate(input);
  const b = normalizeTextTemplate(deepClone(input));
  assert.deepEqual(deepClone(a), deepClone(b));
  assert.equal(a.patch.x, 101, 'rounded');
  assert.equal(a.patch.size, 50);
  assert.equal(a.patch.bgOpacity, 0.123);
});

// ---------------------------------------------------------------------------
// 4. library serialize/deserialize (all-or-nothing)
// ---------------------------------------------------------------------------

const SAMPLE_LIB = [
  { id: 'mine1', name: 'Mine One', category: 'lowerThird', patch: { x: 100, y: 800, size: 48, animation: 'slideup', bg: true, bgColor: '#FF5C93', bgOpacity: 0.8 } },
  { id: 'mine2', name: 'Mine Two', category: 'quote', patch: { x: 960, y: 540, size: 64, font: 'ui' }, captionPatch: { size: 46, outline: false } }
];

test('library: serialize -> deserialize round-trip is lossless', () => {
  const json = serializeTextTemplateLibrary(SAMPLE_LIB);
  const doc = JSON.parse(json);
  assert.equal(doc.format, TEXT_TEMPLATE_LIBRARY_FORMAT);
  assert.equal(doc.version, TEXT_TEMPLATE_LIBRARY_VERSION);
  assert.equal(doc.templates.length, 2);
  const back = deserializeTextTemplateLibrary(json);
  assert.ok(Array.isArray(back));
  assert.deepEqual(deepClone(back), deepClone(SAMPLE_LIB.map((e) => normalizeTextTemplate(e))));
  // double round-trip is stable
  assert.equal(serializeTextTemplateLibrary(back), json);
  // result frozen
  assert.ok(Object.isFrozen(back));
  assert.ok(Object.isFrozen(back[0].patch));
});

test('library: accepts array / {templates} / {entries} wrappers; empty library ok', () => {
  const fromArr = serializeTextTemplateLibrary(SAMPLE_LIB);
  const fromTpl = serializeTextTemplateLibrary({ templates: SAMPLE_LIB });
  const fromEnt = serializeTextTemplateLibrary({ entries: SAMPLE_LIB });
  assert.equal(fromArr, fromTpl);
  assert.equal(fromArr, fromEnt);
  const empty = serializeTextTemplateLibrary([]);
  assert.deepEqual(deserializeTextTemplateLibrary(empty), []);
});

test('library: BOM tolerated', () => {
  const json = serializeTextTemplateLibrary(SAMPLE_LIB);
  assert.deepEqual(deepClone(deserializeTextTemplateLibrary('\ufeff' + json)), deepClone(deserializeTextTemplateLibrary(json)));
});

test('library: ALL-OR-NOTHING refusals (serialize)', () => {
  assert.throws(() => serializeTextTemplateLibrary(null), /expects an array/);
  assert.throws(() => serializeTextTemplateLibrary('nope'), /expects an array/);
  assert.throws(() => serializeTextTemplateLibrary([{ id: 'ok' }, { noId: 1 }]), /entry 1/);
  assert.throws(() => serializeTextTemplateLibrary([{ id: 'dup' }, { id: 'dup' }]), /duplicate template id/);
});

test('library: ALL-OR-NOTHING refusals (deserialize)', () => {
  assert.throws(() => deserializeTextTemplateLibrary('{not json'), /not valid JSON/);
  assert.throws(() => deserializeTextTemplateLibrary('[1,2,3]'), /expected a library object/);
  assert.throws(() => deserializeTextTemplateLibrary(JSON.stringify({ format: 'wrong', version: 1, templates: [] })), /format/);
  assert.throws(() => deserializeTextTemplateLibrary(JSON.stringify({ format: TEXT_TEMPLATE_LIBRARY_FORMAT, version: 99, templates: [] })), /version/);
  assert.throws(() => deserializeTextTemplateLibrary(JSON.stringify({ format: TEXT_TEMPLATE_LIBRARY_FORMAT, version: TEXT_TEMPLATE_LIBRARY_VERSION, templates: 'nope' })), /must be an array/);
  const oneBad = JSON.stringify({ format: TEXT_TEMPLATE_LIBRARY_FORMAT, version: TEXT_TEMPLATE_LIBRARY_VERSION, templates: [{ id: 'ok' }, { id: '  ' }] });
  assert.throws(() => deserializeTextTemplateLibrary(oneBad), /entry 1/);
  const dup = JSON.stringify({ format: TEXT_TEMPLATE_LIBRARY_FORMAT, version: TEXT_TEMPLATE_LIBRARY_VERSION, templates: [{ id: 'd' }, { id: 'd' }] });
  assert.throws(() => deserializeTextTemplateLibrary(dup), /duplicate/);
});

test('library: serialize is pure (frozen entries, no mutation)', () => {
  const frozen = deepClone(SAMPLE_LIB);
  deepFreezeAll(frozen);
  const before = JSON.stringify(frozen);
  const json = serializeTextTemplateLibrary(frozen);
  assert.equal(JSON.stringify(frozen), before);
  assert.equal(json, serializeTextTemplateLibrary(deepClone(SAMPLE_LIB)));
});

// ---------------------------------------------------------------------------
// 5. applyTextTemplatesToGroup (S82 batch surface)
// ---------------------------------------------------------------------------

const GROUP = [
  { on: false, text: 'Jane Doe', x: 960, y: 540, size: 64, color: '#ffffff', animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded' },
  { on: true, text: 'Host', x: 100, y: 100, size: 40, color: '#00ff00', animation: 'pop', bg: true, bgColor: '#000000', bgOpacity: 0.5, uppercase: true, font: 'ui' }
];

test('applyTextTemplatesToGroup: patches every state, forces on, keeps text and unmentioned keys', () => {
  const out = applyTextTemplatesToGroup('ltClassic', GROUP);
  assert.ok(Array.isArray(out));
  assert.equal(out.length, 2);
  for (const state of out) {
    assert.ok(Object.isFrozen(state));
    assert.equal(state.on, true, 'applying a template forces the title on');
    assert.equal(state.animation, 'slideup');
    assert.equal(state.size, 56);
    assert.equal(state.x, 160);
    assert.equal(state.y, 880);
    assert.equal(state.bgColor.toLowerCase(), '#ff5c93');
    assert.ok(['Jane Doe', 'Host'].includes(state.text), 'text is never touched');
  }
  // ltClassic carries font, so both states get it; a template without bgColor
  // would keep the base - ltMinimal check:
  const out2 = applyTextTemplatesToGroup('ltMinimal', [GROUP[0]]);
  assert.equal(out2[0].bgColor, '#FF8FC7', 'absent patch key keeps the base');
  assert.equal(out2[0].bgOpacity, 0.9);
});

test('applyTextTemplatesToGroup: junk states degrade with warnings, never throw', () => {
  const { list, warn } = collectWarn();
  const out = applyTextTemplatesToGroup('ltClassic', [null, 'junk', {}, GROUP[0]], { warn });
  assert.equal(out.length, 4);
  assert.equal(out[0].text, '', 'null state -> defaults (silent, projectTemplate precedent)');
  assert.equal(out[0].on, true);
  assert.equal(out[1].text, '', 'junk state -> defaults');
  assert.ok(list.some((m) => m.startsWith('titleStates[1]:')), 'per-state warnings are prefixed');
});

test('applyTextTemplatesToGroup: refuses loudly (unknown template / bad list)', () => {
  assert.throws(() => applyTextTemplatesToGroup('nope', GROUP), /not known/);
  assert.throws(() => applyTextTemplatesToGroup('', GROUP), /not known/);
  assert.throws(() => applyTextTemplatesToGroup('ltClassic', null), /expects an array/);
  assert.throws(() => applyTextTemplatesToGroup('ltClassic', 'nope'), /expects an array/);
});

test('applyTextTemplatesToGroup: library templates + frame scaling work', () => {
  const lib = [{ id: 'batchLower', name: 'Batch', category: 'lowerThird', patch: { x: 320, y: 1600, size: 96, animation: 'pop' } }];
  const out = applyTextTemplatesToGroup('batchLower', GROUP, { templates: lib });
  assert.equal(out[0].x, 320);
  assert.equal(out[1].size, 96);
  const scaled = applyTextTemplatesToGroup('ltClassic', [GROUP[0]], { frame: { width: 1920, height: 540 } });
  assert.equal(scaled[0].y, 440, 'y scales by sy (540/1080)');
  assert.equal(scaled[0].x, 160, 'x scales by sx (1920/1920)');
});

test('applyTextTemplatesToGroup: purity - frozen inputs untouched, deterministic', () => {
  const frozen = deepFreezeAll(deepClone(GROUP));
  const before = JSON.stringify(frozen);
  const a = applyTextTemplatesToGroup('tcNeon', frozen);
  assert.equal(JSON.stringify(frozen), before, 'frozen states never mutated');
  const b = applyTextTemplatesToGroup('tcNeon', deepClone(GROUP));
  assert.deepEqual(deepClone(a), deepClone(b), 'same input -> deep-equal result');
  assert.ok(Object.isFrozen(a));
});

// ---------------------------------------------------------------------------
// 6. normalizeTitleState (the S82 repair vocabulary)
// ---------------------------------------------------------------------------

test('normalizeTitleState: junk degrades to the store defaults, never throws', () => {
  const { list, warn } = collectWarn();
  const d = normalizeTitleState(null, warn);
  assert.deepEqual({ ...d }, { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff', animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded' });
  assert.equal(list.length, 0, 'null is "absent" -> silent defaults (projectTemplate precedent)');
  normalizeTitleState('junk', warn);
  assert.ok(list.length >= 1, 'a non-object junk state warns');
  const partial = normalizeTitleState({ text: 'hi', size: 'x', animation: 'zoom', bgOpacity: 2 });
  assert.equal(partial.text, 'hi');
  assert.equal(partial.size, 64);
  assert.equal(partial.animation, 'fade');
  assert.equal(partial.bgOpacity, 1);
  assert.ok(Object.isFrozen(partial));
});