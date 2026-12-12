// tests/localedata.test.mjs - Sprint 101-A (task-163): hermetic tests for
// the locale foundation engine (renderer/js/localedata.js). UNREGISTERED -
// the lead registers it after the wave; run directly:
//   node --test tests/localedata.test.mjs
// NODE.TEST TRAP: the four-arg test(name, opts, fn) form passes VACUOUSLY -
// every test below uses the two-arg test(name, fn) form only.
//
// The engine imports NOTHING (pure ESM, no DOM/node built-ins), so these run
// in plain node --test. i18n.js is import-safe (its own test suite does the
// same), so the REAL catalogs + SUPPORTED_LOCALES are pinned here too - the
// mirror-vs-app drift protection the engine header promises.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT } from './helpers.mjs';

const L = await import('../renderer/js/localedata.js');
const I = await import('../renderer/js/i18n.js');

// ---------- helpers ----------
function captureWarns(fn) {
  // The engine routes warnings through opts.warn (no console), but tests
  // also exercise the no-opts degrade path - collect both channels.
  const calls = [];
  const result = fn((msg) => calls.push(msg));
  return { result, calls };
}

// The Intl reference for the agreement pins (ICU 78.3 / Node 24.22.3 at
// authoring time; the pins are the drift alarm by design).
const intlCat = (locale, n) => new Intl.PluralRules(locale).select(n);

// The task-mandated agreement matrix: every locale x the pinned numbers.
const ALL_LOCALES = ['en', 'zh-TW', 'zh-HK', 'es', 'pt-BR', 'hi', 'id', 'ar'];
const PIN_MATRIX = [0, 1, 2, 5, 10, 100, 1000, 1.5, 1000000];
const EXTENDED_MATRIX = [0.5, 3, 11, 101, 110, 2000000, -1, -3];

// ===========================================================================
// 1. registry: completeness + additivity
// ===========================================================================

test('LOCALES is a frozen 8-entry registry with the full entry contract', () => {
  assert.ok(Array.isArray(L.locales()));
  assert.ok(Object.isFrozen(L.locales()), 'LOCALES must be frozen');
  assert.equal(L.locales().length, 8);
  const ids = L.locales().map((e) => e.id);
  assert.deepEqual(ids, ['en', 'zh-TW', 'zh-HK', 'es', 'pt-BR', 'hi', 'id', 'ar']);
  for (const e of L.locales()) {
    assert.equal(typeof e.id, 'string');
    assert.equal(typeof e.label, 'string');
    assert.ok(e.label !== '', `label of ${e.id} must be non-empty`);
    assert.ok(e.dir === 'ltr' || e.dir === 'rtl', `dir of ${e.id}`);
    assert.equal(typeof e.fallback, 'string');
    assert.ok(e.status === 'shipped' || e.status === 'candidate', `status of ${e.id}`);
    assert.ok(e.pluralRules && Array.isArray(e.pluralRules.categories));
    assert.ok(Object.isFrozen(e), `entry ${e.id} must be frozen`);
    assert.ok(Object.isFrozen(e.pluralRules.rules), `rules of ${e.id} must be frozen`);
  }
});

test('shipped locales mirror i18n.js SUPPORTED_LOCALES exactly', () => {
  const shipped = L.shippedLocales();
  assert.ok(Object.isFrozen(shipped));
  assert.deepEqual(shipped, ['en', 'zh-TW', 'zh-HK', 'es', 'pt-BR', 'hi']);
  // S102 owner decision (lead, 2026-12-10, task-166): the major-5 promotion
  // flipped the registry statuses es/pt-BR/hi -> 'shipped' (DATA-only, the
  // engine's documented promotion path) together with i18n.js's SUPPORTED_LOCALES
  // landing - the exact-equality drift pin STANDS, both sides carry the six
  assert.deepEqual([...shipped], [...I.SUPPORTED_LOCALES], 'registry/i18n.js drift');
  assert.equal(L.DEFAULT_LOCALE, I.DEFAULT_LOCALE);
  // the zh native labels mirror the app's switcher labels (zh-TW + zh-HK)
  assert.equal(L.localeById('zh-TW').label, I.LOCALE_LABELS['zh-TW']);
  assert.equal(L.localeById('zh-HK').label, I.LOCALE_LABELS['zh-HK']);
});

test('the N58 candidate set carries native labels (S102: es/pt-BR/hi promoted; id/ar remain candidates)', () => {
  const labels = {
    es: 'español', 'pt-BR': 'português (Brasil)', hi: 'हिन्दी', id: 'Indonesia', ar: 'العربية'
  };
  const promoted = { es: true, 'pt-BR': true, hi: true };
  for (const [id, label] of Object.entries(labels)) {
    const e = L.localeById(id);
    assert.ok(e, `${id} must be registered`);
    assert.equal(e.status, promoted[id] ? 'shipped' : 'candidate');
    assert.equal(e.label, label);
    assert.ok(e.pluralRules.rules.length > 0 || e.pluralRules.categories.length === 1,
      `${id} must carry rule-ready data`);
  }
  assert.equal(L.localeById('en').status, 'shipped');
  assert.equal(L.localeById('zh-TW').status, 'shipped');
  assert.equal(L.localeById('zh-HK').status, 'shipped');
});

test('every registry entry passes validateLocaleEntry (self-validation)', () => {
  for (const e of L.locales()) {
    const v = L.validateLocaleEntry(e);
    assert.equal(v.ok, true, `${e.id} rejected: ${JSON.stringify(v.problems)}`);
    assert.deepEqual([...v.problems], []);
    assert.ok(Object.isFrozen(v));
  }
});

test('a synthetic new-locale entry validates with zero code changes (S102 additivity)', () => {
  // The S102 shape: a new locale is DATA - an entry of the registry shape
  // validates through the gate without the engine knowing the locale.
  const fr = {
    id: 'fr', label: 'français', dir: 'ltr', fallback: 'en', status: 'candidate',
    pluralRules: {
      id: 'fr', categories: ['one', 'many', 'other'],
      rules: [
        { category: 'one', when: { var: 'i', range: [0, 1] } },
        { category: 'many', when: { all: [{ var: 'i', neq: 0 }, { var: 'i', mod: 1000000, eq: 0 }, { var: 'v', eq: 0 }] } }
      ]
    }
  };
  const v = L.validateLocaleEntry(fr);
  assert.equal(v.ok, true, `fr rejected: ${JSON.stringify(v.problems)}`);
  // an rtl synthetic (the S106 path) validates too
  const arLike = { ...L.localeById('ar'), id: 'fa', label: 'فارسی', dir: 'rtl' };
  assert.equal(L.validateLocaleEntry(arLike).ok, true);
});

test('validateLocaleEntry rejects malformed entries with readable problems', () => {
  const base = L.localeById('en');
  const cases = [
    [{ ...base, id: '' }, /id/],
    [{ ...base, dir: 'sideways' }, /dir/],
    [{ ...base, status: 'alpha' }, /status/],
    [{ ...base, fallback: '' }, /fallback/],
    [{ ...base, pluralRules: null }, /pluralRules/],
    [{ ...base, pluralRules: { id: 'en', categories: ['one'], rules: [] } }, /other/],
    [{ ...base, pluralRules: { id: 'en', categories: ['one', 'other'], rules: [{ category: 'zero', when: { var: 'n', eq: 0 } }] } }, /not declared/],
    [{ ...base, pluralRules: { id: 'en', categories: ['one', 'other'], rules: [{ category: 'one', when: { var: 'x', eq: 1 } }] } }, /valid rule node/],
    [{ ...base, pluralRules: { id: 'en', categories: ['one', 'other'], rules: [{ category: 'one' }] } }, /missing "when"/],
    [null, /not a plain object/]
  ];
  for (const [entry, re] of cases) {
    const v = L.validateLocaleEntry(entry);
    assert.equal(v.ok, false, `expected rejection for ${JSON.stringify(entry && entry.id)}`);
    assert.ok(v.problems.some((p) => re.test(p)), `problem ${JSON.stringify(v.problems)} must match ${re}`);
  }
});

test('localeById / isKnownLocale: known ids, unknown ids, junk', () => {
  assert.equal(L.isKnownLocale('en'), true);
  assert.equal(L.isKnownLocale('zh-TW'), true);
  assert.equal(L.isKnownLocale('ar'), true);
  assert.equal(L.isKnownLocale('fr'), false, 'fr is NOT registered (S102 decides)');
  assert.equal(L.isKnownLocale(''), false);
  assert.equal(L.isKnownLocale(null), false);
  assert.equal(L.isKnownLocale(42), false);
  assert.equal(L.localeById('fr'), null);
  assert.equal(L.localeById(undefined), null);
  assert.equal(L.localeById('en'), L.locales()[0]);
});

// ===========================================================================
// 2. pluralization: per-locale behavior + the Intl agreement pins
// ===========================================================================

test('en: one at n=1, other everywhere else on the matrix', () => {
  assert.equal(L.pluralCategory('en', 1), 'one');
  for (const n of [0, 2, 5, 10, 100, 1000, 1.5, 1000000]) {
    assert.equal(L.pluralCategory('en', n), 'other', `en ${n}`);
  }
  assert.deepEqual([...L.pluralCategories('en')], ['one', 'other']);
});

test('zh-TW/zh-HK: other-only across the matrix (Chinese has no grammatical number marking)', () => {
  for (const n of PIN_MATRIX) {
    assert.equal(L.pluralCategory('zh-TW', n), 'other', `zh-TW ${n}`);
    assert.equal(L.pluralCategory('zh-HK', n), 'other', `zh-HK ${n}`);
  }
  assert.deepEqual([...L.pluralCategories('zh-TW')], ['other']);
  assert.deepEqual([...L.pluralCategories('zh-HK')], ['other']);
  assert.deepEqual([...L.PLURAL_RULES['zh-TW'].rules], [], 'the zh table carries no rules - the shape is the future-proofing');
  assert.deepEqual([...L.PLURAL_RULES['zh-HK'].rules], [], 'the zh-HK table shares the zh other-only shape');
});

test('es: one at n=1, many at nonzero multiples of 1000000, other elsewhere', () => {
  assert.equal(L.pluralCategory('es', 1), 'one');
  assert.equal(L.pluralCategory('es', 1000000), 'many');
  assert.equal(L.pluralCategory('es', 2000000), 'many');
  assert.equal(L.pluralCategory('es', 10000000), 'many');
  assert.equal(L.pluralCategory('es', 0), 'other', 'es 0 is other (the many rule excludes i=0)');
  assert.equal(L.pluralCategory('es', 1500000), 'other');
  assert.equal(L.pluralCategory('es', 2500000), 'other');
  for (const n of [2, 5, 10, 100, 1000, 1.5]) {
    assert.equal(L.pluralCategory('es', n), 'other', `es ${n}`);
  }
  assert.deepEqual([...L.pluralCategories('es')], ['one', 'many', 'other']);
});

test('pt-BR: one at i in 0..1 (incl. fractions), many at nonzero million-multiples', () => {
  assert.equal(L.pluralCategory('pt-BR', 0), 'one');
  assert.equal(L.pluralCategory('pt-BR', 0.5), 'one');
  assert.equal(L.pluralCategory('pt-BR', 1), 'one');
  assert.equal(L.pluralCategory('pt-BR', 1.5), 'one');
  assert.equal(L.pluralCategory('pt-BR', 1000000), 'many');
  assert.equal(L.pluralCategory('pt-BR', 2), 'other');
  assert.equal(L.pluralCategory('pt-BR', 100), 'other');
  assert.deepEqual([...L.pluralCategories('pt-BR')], ['one', 'many', 'other']);
});

test('hi: one at i=0 or n=1 (0, 0.5, 1 -> one; 1.5, 2 -> other)', () => {
  assert.equal(L.pluralCategory('hi', 0), 'one');
  assert.equal(L.pluralCategory('hi', 0.5), 'one');
  assert.equal(L.pluralCategory('hi', 1), 'one');
  assert.equal(L.pluralCategory('hi', 1.5), 'other');
  assert.equal(L.pluralCategory('hi', 2), 'other');
  assert.equal(L.pluralCategory('hi', 100), 'other');
  assert.deepEqual([...L.pluralCategories('hi')], ['one', 'other']);
});

test('id: other-only (Indonesian has no grammatical number marking)', () => {
  for (const n of PIN_MATRIX) {
    assert.equal(L.pluralCategory('id', n), 'other', `id ${n}`);
  }
  assert.deepEqual([...L.pluralCategories('id')], ['other']);
});

test('ar: the full CLDR cardinal set (zero/one/two/few/many/other)', () => {
  assert.equal(L.pluralCategory('ar', 0), 'zero');
  assert.equal(L.pluralCategory('ar', 1), 'one');
  assert.equal(L.pluralCategory('ar', 2), 'two');
  for (const n of [3, 4, 5, 10, 103, 110]) assert.equal(L.pluralCategory('ar', n), 'few', `ar ${n}`);
  for (const n of [11, 20, 99, 111]) assert.equal(L.pluralCategory('ar', n), 'many', `ar ${n}`);
  for (const n of [100, 101, 1000, 1000000, 1.5]) assert.equal(L.pluralCategory('ar', n), 'other', `ar ${n}`);
  assert.deepEqual([...L.pluralCategories('ar')], ['zero', 'one', 'two', 'few', 'many', 'other']);
});

test('Intl agreement: every locale x the pinned matrix (72 pins - the drift protection)', () => {
  let pins = 0;
  for (const locale of ALL_LOCALES) {
    for (const n of PIN_MATRIX) {
      assert.equal(L.pluralCategory(locale, n), intlCat(locale, n),
        `DIVERGENCE ${locale} x ${n}: engine vs Intl.PluralRules`);
      pins++;
    }
  }
  assert.equal(pins, 72);
});

test('Intl agreement: extended exact-value matrix (64 more pins)', () => {
  let pins = 0;
  for (const locale of ALL_LOCALES) {
    for (const n of EXTENDED_MATRIX) {
      assert.equal(L.pluralCategory(locale, n), intlCat(locale, n),
        `DIVERGENCE ${locale} x ${n}: engine vs Intl.PluralRules`);
      pins++;
    }
  }
  assert.equal(pins, 64);
});

test('pluralCategories: frozen arrays for known locales, null + warn for unknown', () => {
  const cats = L.pluralCategories('ar');
  assert.ok(Object.isFrozen(cats));
  assert.equal(cats.length, 6);
  const { result, calls } = captureWarns((push) => L.pluralCategories('fr', { warn: push }));
  assert.equal(result, null);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\[localedata\]/);
  assert.equal(L.pluralCategories(null), null);
});

test('pickPlural: category forms win, the CLDR other rule is the fallback', () => {
  const enForms = { one: '{n} item', other: '{n} items' };
  assert.equal(L.pickPlural('en', 1, enForms), '{n} item');
  assert.equal(L.pickPlural('en', 5, enForms), '{n} items');
  // zh-TW + zh-HK: every n rides 'other' (the shared zh other-only shape)
  const zhForms = { other: '{n} 個項目' };
  assert.equal(L.pickPlural('zh-TW', 1, zhForms), '{n} 個項目');
  assert.equal(L.pickPlural('zh-TW', 100, zhForms), '{n} 個項目');
  assert.equal(L.pickPlural('zh-HK', 1, zhForms), '{n} 個項目');
  assert.equal(L.pickPlural('zh-HK', 100, zhForms), '{n} 個項目');
  // ar: the full six-form set
  const arForms = {
    zero: 'لا شيء', one: 'واحد', two: 'اثنان', few: 'بضعة', many: 'كثير', other: 'متعدد'
  };
  assert.equal(L.pickPlural('ar', 0, arForms), 'لا شيء');
  assert.equal(L.pickPlural('ar', 1, arForms), 'واحد');
  assert.equal(L.pickPlural('ar', 2, arForms), 'اثنان');
  assert.equal(L.pickPlural('ar', 5, arForms), 'بضعة');
  assert.equal(L.pickPlural('ar', 11, arForms), 'كثير');
  assert.equal(L.pickPlural('ar', 100, arForms), 'متعدد');
});

test('pickPlural: missing category falls back to other; missing both degrades to null', () => {
  // a locale whose selected category is absent from forms -> other
  assert.equal(L.pickPlural('es', 1000000, { one: 'uno', other: 'otros' }), 'otros');
  // an empty-string form counts as missing (the house catalog stance)
  assert.equal(L.pickPlural('en', 1, { one: '', other: 'items' }), 'items');
  // no category AND no other -> null + warn (n=1 selects 'one'; forms carry
  // neither 'one' nor 'other')
  const { result, calls } = captureWarns((push) => L.pickPlural('en', 1, { two: 'x' }, { warn: push }));
  assert.equal(result, null);
  assert.equal(calls.length, 1);
  // junk forms -> null + warn
  const junk = captureWarns((push) => L.pickPlural('en', 1, 'nope', { warn: push }));
  assert.equal(junk.result, null);
  assert.equal(junk.calls.length, 1);
});

test('pluralCategory: junk degrades to null + warn; numeric strings coerce (house stance)', () => {
  for (const junk of [NaN, Infinity, -Infinity, 'abc', '', null, undefined, [], {}, true]) {
    const { result, calls } = captureWarns((push) => L.pluralCategory('en', junk, { warn: push }));
    assert.equal(result, null, `junk ${String(junk)} must degrade to null`);
    assert.ok(calls.length >= 1);
  }
  // unknown locale -> null + warn
  const unk = captureWarns((push) => L.pluralCategory('fr', 1, { warn: push }));
  assert.equal(unk.result, null);
  assert.equal(unk.calls.length, 1);
  // numeric strings coerce (the lmNum precedent)
  assert.equal(L.pluralCategory('en', '1'), 'one');
  assert.equal(L.pluralCategory('en', '5'), 'other');
  // the no-opts path never throws (warnings are optional)
  assert.equal(L.pluralCategory('xx', NaN), null);
});

test('the rule tables are deep-frozen (mutation attempts throw)', () => {
  assert.ok(Object.isFrozen(L.PLURAL_RULES));
  for (const pr of Object.values(L.PLURAL_RULES)) {
    assert.ok(Object.isFrozen(pr), 'rule record frozen');
    assert.ok(Object.isFrozen(pr.categories), 'categories frozen');
    assert.ok(Object.isFrozen(pr.rules), 'rules frozen');
    for (const r of pr.rules) {
      assert.ok(Object.isFrozen(r.when), 'rule AST frozen');
    }
  }
  assert.throws(() => { L.PLURAL_RULES.en.categories.push('two'); }, TypeError);
  assert.throws(() => { L.locales().push({ id: 'xx' }); }, TypeError);
  // every shipped table ends with 'other' (the CLDR fallback invariant)
  for (const pr of Object.values(L.PLURAL_RULES)) {
    assert.equal(pr.categories[pr.categories.length - 1], 'other', `${pr.id} categories must end with other`);
  }
});

// ===========================================================================
// 3. direction model
// ===========================================================================

test('directionFor: ltr for en/zh-TW/zh-HK/es/pt-BR/hi/id, rtl for ar', () => {
  for (const id of ['en', 'zh-TW', 'zh-HK', 'es', 'pt-BR', 'hi', 'id']) {
    assert.equal(L.directionFor(id), 'ltr', `${id} must be ltr`);
  }
  assert.equal(L.directionFor('ar'), 'rtl', 'ar is the rtl locale (the N61 groundwork)');
});

test('directionFor: unknown locale degrades to ltr + warn (the safe default)', () => {
  const { result, calls } = captureWarns((push) => L.directionFor('fr', { warn: push }));
  assert.equal(result, 'ltr');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /ltr/);
  assert.equal(L.directionFor(null), 'ltr');
  assert.equal(L.directionFor(42), 'ltr');
});

// ===========================================================================
// 4. fallback chains (the app's stance: NO intermediate 'zh' step)
// ===========================================================================

test('fallbackChain mirrors i18n.js: zh-TW/zh-HK -> en (exact match, no zh parent)', () => {
  // i18n.js findings (source reading): env detection normalizes /^zh/i to
  // the EXACT id 'zh-TW' (or 'zh-HK' for an HK/MO region tag); t() falls
  // back active -> en -> key; no 'zh' catalog exists. The chain mirrors
  // that: no 'zh' intermediate.
  const chain = L.fallbackChain('zh-TW');
  assert.ok(Object.isFrozen(chain));
  assert.deepEqual([...chain], ['zh-TW', 'en']);
  assert.ok(!chain.includes('zh'), 'the app has no zh parent step');
  const chainHK = L.fallbackChain('zh-HK');
  assert.deepEqual([...chainHK], ['zh-HK', 'en']);
  assert.ok(!chainHK.includes('zh'), 'the app has no zh parent step');
});

test('fallbackChain: en is its own terminus; candidates chain to en; frozen', () => {
  assert.deepEqual([...L.fallbackChain('en')], ['en']);
  for (const id of ['es', 'pt-BR', 'hi', 'id', 'ar']) {
    assert.deepEqual([...L.fallbackChain(id)], [id, 'en'], `chain of ${id}`);
  }
});

test('fallbackChain: unknown locale -> null + warn', () => {
  const { result, calls } = captureWarns((push) => L.fallbackChain('fr', { warn: push }));
  assert.equal(result, null);
  assert.equal(calls.length, 1);
  assert.equal(L.fallbackChain(null), null);
  assert.equal(L.fallbackChain(''), null);
});

test('resolveKey: chain semantics - locale hit, en fallback, miss -> null', () => {
  const catalogs = {
    en: { 'a.b': 'EN value', 'only.en': 'en only', 'empty': '' },
    'zh-TW': { 'a.b': '中文值', 'zh.empty': '' }
  };
  // locale hit wins over en
  assert.equal(L.resolveKey(catalogs, 'a.b', 'zh-TW'), '中文值');
  assert.equal(L.resolveKey(catalogs, 'a.b', 'en'), 'EN value');
  // en fallback for a locale-missing key
  assert.equal(L.resolveKey(catalogs, 'only.en', 'zh-TW'), 'en only');
  // '' counts as missing (the coverageReport stance) -> falls through -> null
  assert.equal(L.resolveKey(catalogs, 'empty', 'en'), null);
  assert.equal(L.resolveKey(catalogs, 'zh.empty', 'zh-TW'), null);
  // a full miss -> null (the key-echo stays i18n.js t()'s job)
  assert.equal(L.resolveKey(catalogs, 'nope.missing', 'en'), null);
  assert.equal(L.resolveKey(catalogs, 'nope.missing', 'zh-TW'), null);
});

test('resolveKey: unregistered locale walks [locale, en]; junk catalogs degrade', () => {
  const catalogs = { fr: { 'a.b': 'FR value' }, en: { 'a.b': 'EN value' } };
  // fr is NOT registered, but its catalog is walked first (t()'s shape)
  assert.equal(L.resolveKey(catalogs, 'a.b', 'fr'), 'FR value');
  assert.equal(L.resolveKey({ en: { 'a.b': 'EN' } }, 'a.b', 'fr'), 'EN');
  // prototype-inherited names never count as hits
  assert.equal(L.resolveKey({ en: {} }, 'toString', 'en'), null);
  // junk catalogs -> null + warn
  const { result, calls } = captureWarns((push) => L.resolveKey('nope', 'a.b', 'en', { warn: push }));
  assert.equal(result, null);
  assert.equal(calls.length, 1);
  assert.equal(L.resolveKey(null, 'a', 'en'), null);
});

// ===========================================================================
// 5. catalog-shape validator (the headless twin of the coverage machinery)
// ===========================================================================

test('validateCatalogShape: missing keys are reported (reference order)', () => {
  const ref = { 'a.b': '1', 'c.d': '2', 'e.f': '3' };
  const cand = { 'a.b': '1', 'c.d': '2' };
  const v = L.validateCatalogShape(ref, cand);
  assert.deepEqual([...v.missing], ['e.f']);
  assert.deepEqual([...v.extra], []);
  assert.equal(v.ok, false);
  assert.ok(Object.isFrozen(v));
});

test('validateCatalogShape: extra keys are reported (candidate order)', () => {
  const ref = { 'a.b': '1' };
  const cand = { 'a.b': '1', 'x.y': '2', 'z.w': '3' };
  const v = L.validateCatalogShape(ref, cand);
  assert.deepEqual([...v.missing], []);
  assert.deepEqual([...v.extra], ['x.y', 'z.w']);
  assert.equal(v.ok, false);
});

test('validateCatalogShape: identical key sets -> ok, both lists empty', () => {
  const ref = { 'a.b': '1', 'c.d': '2' };
  const cand = { 'c.d': '2', 'a.b': '1' }; // same keys, different order
  const v = L.validateCatalogShape(ref, cand);
  assert.deepEqual([...v.missing], []);
  assert.deepEqual([...v.extra], []);
  assert.equal(v.ok, true);
});

test('validateCatalogShape: value-aware missing ("" and non-strings count as missing)', () => {
  const ref = { 'a.b': '1', 'c.d': '2', 'e.f': '3' };
  const cand = { 'a.b': '', 'c.d': 42, 'e.f': '3' };
  const v = L.validateCatalogShape(ref, cand);
  // '' and 42 are missing per the coverageReport stance; '3' is present
  assert.deepEqual([...v.missing], ['a.b', 'c.d']);
  assert.equal(v.ok, false);
  // prototype-inherited names never count as present
  const v2 = L.validateCatalogShape({ toString: 'x' }, {});
  assert.deepEqual([...v2.missing], ['toString']);
  assert.equal(v2.ok, false);
});

test('validateCatalogShape: the REAL en/zh-TW/zh-HK catalogs validate at 100% (roadmap acceptance)', () => {
  const en = I.CATALOGS.en;
  const zh = I.CATALOGS['zh-TW'];
  const zhHK = I.CATALOGS['zh-HK'];
  // S113-B (task-173) documented content expansion: the 55-key delivery-spec
  // family appended to ALL FIVE catalogs in one identical key order -
  // 3625 -> 3680. S112-B (task-172) documented content expansion: the
  // 19-key review-walkthrough family appended to ALL FIVE catalogs in one
  // identical key order - 3680 -> 3699. S114-B (task-174) documented content
  // expansion: the 57-key archive family appended to ALL FIVE catalogs in one
  // identical key order - 3699 -> 3756. S119-B (task-180) documented content
  // expansion: the 67-key sample-gallery family appended to ALL FIVE catalogs
  // in one identical key order - 3756 -> 3823. S120-B (task-181) documented
  // content expansion: the 41-key onboarding family appended to ALL FIVE
  // catalogs in one identical key order - 3823 -> 3864 (the same refresh
  // tests/i18n.test.mjs carries; coverage stays 100% x5, validated there).
  // S122-B (task-183) documented content expansion: the 10-key archive-delete
  // family (the S114 deferral, closed: button label/title + close pair +
  // confirm head/body/ok/cancel + done/failed toasts) appended to ALL FIVE
  // catalogs in one identical key order - 3864 -> 3874 (the same refresh
  // tests/i18n.test.mjs carries; coverage stays 100% x5, validated there).
  // Count literals only - semantics intact.
  assert.equal(Object.keys(en).length, 3874, 'en catalog key count (the roadmap pin; S122-B refresh 3864 -> 3874)');
  assert.equal(Object.keys(zh).length, 3874, 'zh-TW catalog key count (S122-B refresh 3864 -> 3874)');
  const v = L.validateCatalogShape(en, zh);
  assert.deepEqual([...v.missing], [], '0 missing - the S101 acceptance "catalog-shape validation runs over the real catalogs (0 missing)"');
  assert.deepEqual([...v.extra], []);
  assert.equal(v.ok, true);
  // the reverse direction is clean too (both catalogs are key-identical)
  const rev = L.validateCatalogShape(zh, en);
  assert.equal(rev.ok, true);
  // the zh-HK sibling validates against en the same way (the dual
  // traditional catalogs share en's key set + order; 3874 x6 stands)
  assert.equal(Object.keys(zhHK).length, 3874, 'zh-HK catalog key count');
  const vHK = L.validateCatalogShape(en, zhHK);
  assert.deepEqual([...vHK.missing], [], 'zh-HK: 0 missing vs en');
  assert.deepEqual([...vHK.extra], [], 'zh-HK: 0 extra vs en');
  assert.equal(vHK.ok, true);
  assert.deepEqual(Object.keys(zhHK), Object.keys(en), 'zh-HK: keys ride en order exactly');
  // cross-check against the app's own coverage machinery (the twin's twin)
  const rep = I.coverageReport();
  assert.equal(rep.total, 3874); // S122-B refresh: the documented 10-key archive-delete family
  assert.equal(rep.missing.length, 0);
  assert.equal(rep.pct, 100);
});

test('validateCatalogShape: junk catalogs degrade to ok:false + warns', () => {
  const { result, calls } = captureWarns((push) => L.validateCatalogShape(null, {}, { warn: push }));
  assert.deepEqual([...result.missing], []);
  assert.deepEqual([...result.extra], []);
  assert.equal(result.ok, false);
  assert.equal(calls.length, 1);
  const both = captureWarns((push) => L.validateCatalogShape([], 'nope', { warn: push }));
  assert.equal(both.result.ok, false);
  assert.equal(both.calls.length, 2); // one per side
});

// ===========================================================================
// 6. formatting helpers (fixed-input determinism)
// ===========================================================================

test('formatNumber: fixed pins across the shipped + candidate locales', () => {
  assert.equal(L.formatNumber(1234.5, 'en'), '1,234.5');
  assert.equal(L.formatNumber(1234.5, 'zh-TW'), '1,234.5');
  assert.equal(L.formatNumber(1234.5, 'zh-HK'), '1,234.5');
  assert.equal(L.formatNumber(1234.5, 'es'), '1234,5');
  assert.equal(L.formatNumber(1234.5, 'pt-BR'), '1.234,5');
  assert.equal(L.formatNumber(1234.5, 'hi'), '1,234.5');
  assert.equal(L.formatNumber(1234567.5, 'hi'), '12,34,567.5', 'hindi lakh grouping');
  assert.equal(L.formatNumber(1234.5, 'id'), '1.234,5');
  assert.equal(L.formatNumber(1234.5, 'ar'), '1,234.5', 'ICU 78 ar default numbering (pinned - drift alarm by design)');
});

test('formatNumber: opts pass through + determinism (same inputs -> same string)', () => {
  assert.equal(L.formatNumber(1234.5678, 'en', { maximumFractionDigits: 1 }), '1,234.6');
  const a = L.formatNumber(1234.5, 'zh-TW');
  const b = L.formatNumber(1234.5, 'zh-TW');
  assert.equal(a, b);
  // the helper is locale-agnostic (any BCP-47 rides; the registry governs
  // app-visible locales, the helper governs formatting)
  assert.equal(L.formatNumber(1234.5, 'de'), '1.234,5');
  // numeric strings coerce (house stance)
  assert.equal(L.formatNumber('1234.5', 'en'), '1,234.5');
});

test('formatNumber: junk degrades to null + warn; Intl refusals never throw', () => {
  const junk = captureWarns((push) => L.formatNumber('abc', 'en', { warn: push }));
  assert.equal(junk.result, null);
  assert.equal(junk.calls.length, 1);
  const junkLoc = captureWarns((push) => L.formatNumber(1, '', { warn: push }));
  assert.equal(junkLoc.result, null);
  assert.equal(junkLoc.calls.length, 1);
  // a bad Intl option must not throw (the no-throws promise)
  const refused = captureWarns((push) => L.formatNumber(1, 'en', { style: 'junk', warn: push }));
  assert.equal(refused.result, null);
  assert.ok(refused.calls.length >= 1);
  assert.equal(L.formatNumber(NaN, 'en'), null);
  assert.equal(L.formatNumber(1, null), null);
});

test('formatDate: fixed pins (timezone-pinned hermetic output) + house default opts', () => {
  const ts = Date.UTC(2026, 11, 10, 8, 30, 0);
  const opts = { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' };
  assert.equal(L.formatDate(ts, 'en', opts), 'Dec 10, 2026');
  assert.equal(L.formatDate(ts, 'zh-TW', opts), '2026年12月10日');
  assert.equal(L.formatDate(ts, 'zh-HK', opts), '2026年12月10日');
  // Date instances + ISO strings ride too (copies - never aliased)
  assert.equal(L.formatDate(new Date(ts), 'en', opts), 'Dec 10, 2026');
  assert.equal(L.formatDate('2026-12-10T08:30:00Z', 'en', opts), 'Dec 10, 2026');
  // default opts (absent opts -> the house DEFAULT_DATE_OPTS): non-empty +
  // deterministic (the exact default string is locale-style territory)
  const d1 = L.formatDate(ts, 'en');
  const d2 = L.formatDate(ts, 'en');
  assert.equal(typeof d1, 'string');
  assert.ok(d1.length > 0);
  assert.equal(d1, d2);
  // opts replace the default wholesale: timeZone-only gives the locale default style
  assert.equal(typeof L.formatDate(ts, 'en', { timeZone: 'UTC' }), 'string');
});

test('formatDate: junk values degrade to null + warn', () => {
  for (const junk of [NaN, null, undefined, 'abc', {}, [], true]) {
    const { result, calls } = captureWarns((push) => L.formatDate(junk, 'en', { warn: push }));
    assert.equal(result, null, `junk ${String(junk)} must degrade`);
    assert.ok(calls.length >= 1);
  }
  const junkLoc = captureWarns((push) => L.formatDate(Date.UTC(2026, 0, 1), 42, { warn: push }));
  assert.equal(junkLoc.result, null);
  assert.equal(junkLoc.calls.length, 1);
});

test('formatRelativeTime: fixed pins across all eight locales', () => {
  assert.equal(L.formatRelativeTime(-2, 'en', 'hour'), '2 hours ago');
  assert.equal(L.formatRelativeTime(3, 'en', 'day'), 'in 3 days');
  assert.equal(L.formatRelativeTime(-2, 'zh-TW', 'hour'), '2 小時前');
  assert.equal(L.formatRelativeTime(-2, 'zh-HK', 'hour'), '2 小時前');
  assert.equal(L.formatRelativeTime(3, 'zh-HK', 'day'), '3 日後');
  assert.equal(L.formatRelativeTime(-2, 'es', 'hour'), 'hace 2 horas');
  assert.equal(L.formatRelativeTime(-2, 'pt-BR', 'hour'), 'há 2 horas');
  assert.equal(L.formatRelativeTime(-2, 'hi', 'hour'), '2 घंटे पहले');
  assert.equal(L.formatRelativeTime(-2, 'id', 'hour'), '2 jam yang lalu');
  assert.equal(L.formatRelativeTime(-2, 'ar', 'hour'), 'قبل ساعتين');
});

test('formatRelativeTime: junk unit/value degrade to null + warn; units frozen', () => {
  assert.ok(Object.isFrozen(L.RELATIVE_UNITS));
  assert.ok(L.RELATIVE_UNITS.includes('hour'));
  const junkUnit = captureWarns((push) => L.formatRelativeTime(-2, 'en', 'decade', { warn: push }));
  assert.equal(junkUnit.result, null);
  assert.equal(junkUnit.calls.length, 1);
  assert.match(junkUnit.calls[0], /valid:/);
  const junkVal = captureWarns((push) => L.formatRelativeTime(NaN, 'en', 'hour', { warn: push }));
  assert.equal(junkVal.result, null);
  assert.equal(junkVal.calls.length, 1);
  assert.equal(L.formatRelativeTime(-2, 'en', null), null);
});

// ===========================================================================
// 7. the locale-switch event contract (S101-B's pure-data input)
// ===========================================================================

test('localeSwitchState: the full frozen switch shape for a shipped locale', () => {
  const s = L.localeSwitchState('zh-TW');
  assert.ok(Object.isFrozen(s));
  assert.deepEqual({ ...s }, {
    locale: 'zh-TW', known: true, label: '中文（臺）', dir: 'ltr',
    chain: ['zh-TW', 'en'], shipped: true, status: 'shipped', categories: ['other']
  });
  assert.ok(Object.isFrozen(s.chain));
  const hk = L.localeSwitchState('zh-HK');
  assert.deepEqual({ ...hk }, {
    locale: 'zh-HK', known: true, label: '中文（港）', dir: 'ltr',
    chain: ['zh-HK', 'en'], shipped: true, status: 'shipped', categories: ['other']
  });
});

test('localeSwitchState: candidates carry dir + categories; ar is the rtl case', () => {
  const ar = L.localeSwitchState('ar');
  assert.equal(ar.dir, 'rtl');
  assert.equal(ar.shipped, false);
  assert.equal(ar.status, 'candidate');
  assert.equal(ar.categories.length, 6);
  assert.deepEqual([...ar.chain], ['ar', 'en']);
  const es = L.localeSwitchState('es');
  assert.equal(es.dir, 'ltr');
  assert.equal(es.label, 'español');
});

test('localeSwitchState: unknown locale -> safe-default state + warn', () => {
  const { result, calls } = captureWarns((push) => L.localeSwitchState('fr', { warn: push }));
  assert.equal(result.known, false);
  assert.equal(result.dir, 'ltr');
  assert.equal(result.chain, null);
  assert.equal(result.label, null);
  assert.equal(result.shipped, false);
  assert.equal(calls.length, 1);
  const junk = L.localeSwitchState(null);
  assert.equal(junk.known, false);
  assert.equal(junk.dir, 'ltr');
});

// ===========================================================================
// 8. purity + hermeticity
// ===========================================================================

test('purity: repeated calls yield deep-equal results (frozen-input purity)', () => {
  const chain1 = L.fallbackChain('zh-TW');
  const chain2 = L.fallbackChain('zh-TW');
  assert.deepStrictEqual(chain1, chain2);
  const s1 = L.localeSwitchState('ar');
  const s2 = L.localeSwitchState('ar');
  assert.deepStrictEqual({ ...s1 }, { ...s2 });
  assert.equal(L.pluralCategory('ar', 11), L.pluralCategory('ar', 11));
  assert.equal(L.formatNumber(1234.5, 'en'), L.formatNumber(1234.5, 'en'));
  // frozen inputs are never mutated: the catalogs survive resolveKey intact
  const ref = { 'a.b': '1' };
  const snapshot = JSON.stringify(ref);
  L.resolveKey({ en: ref }, 'a.b', 'en');
  L.validateCatalogShape(ref, ref);
  assert.equal(JSON.stringify(ref), snapshot);
});

test('hermeticity: the engine source carries no imports and no node built-ins', () => {
  // The engine is pure ESM with ZERO imports - the strongest hermeticity
  // pin (lanemodel.js precedent: parse + behavior pins). Intl/Date/Math are
  // JS language-level globals and are allowed.
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'localedata.js'), 'utf8');
  assert.ok(!/^\s*import\b/m.test(src), 'localedata.js must not import anything');
  assert.ok(!/from\s+['"]node:/.test(src), 'no node built-in imports');
  assert.ok(!/\brequire\s*\(/.test(src), 'no require()');
  assert.ok(!/\bprocess\./.test(src), 'no process access');
  assert.ok(!/\bdocument\b/.test(src), 'no DOM document access');
  // the module loaded in bare node (every test above proves it) - one more
  // explicit check: the export surface is complete
  for (const name of [
    'DEFAULT_LOCALE', 'PLURAL_RULES', 'RELATIVE_UNITS',
    'shippedLocales', 'locales', 'localeById', 'isKnownLocale', 'validateLocaleEntry',
    'pluralCategory', 'pluralCategories', 'pickPlural', 'directionFor',
    'fallbackChain', 'resolveKey', 'validateCatalogShape',
    'formatNumber', 'formatDate', 'formatRelativeTime', 'localeSwitchState'
  ]) {
    assert.equal(typeof L[name] !== 'undefined', true, `export ${name} must exist`);
  }
});