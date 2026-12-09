// tests/i18n.test.mjs - Sprint 19A (task-43): hermetic tests for the i18n
// infrastructure. i18n.js is pure ESM (no DOM at import), so these run in
// plain node --test. Every test starts from resetLocale() so module state
// (active locale, injected store, subscribers, warn dedupe) never leaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT } from './helpers.mjs';

const I = await import('../renderer/js/i18n.js');

// ---------- helpers ----------
function withNavigator(value, fn) {
  // Node 21+ exposes a global navigator (without .language); swap it for the
  // duration of fn and restore whatever was there before (or delete it).
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const had = desc !== undefined;
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  try { return fn(); } finally {
    if (had) Object.defineProperty(globalThis, 'navigator', desc);
    else delete globalThis.navigator;
  }
}

function captureWarns(fn) {
  const orig = console.warn;
  const calls = [];
  console.warn = (...args) => { calls.push(args.join(' ')); };
  try { return { result: fn(), calls }; } finally { console.warn = orig; }
}

// Node 21+ exposes a global navigator whose .language mirrors the OS locale -
// on this reference machine that is zh-TW, so environment resolution is NOT
// deterministic in a bare Node process. Every test gets a fixed en-US stub;
// the resolution tests below override it with their own junk/values.
const REAL_NAV_DESC = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

test.beforeEach(() => {
  I.resetLocale();
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US' }, configurable: true, writable: true });
});

test.afterEach(() => {
  if (REAL_NAV_DESC) Object.defineProperty(globalThis, 'navigator', REAL_NAV_DESC);
  else delete globalThis.navigator;
});

// ---------- t() basics ----------
test('t() serves the en catalog when the environment locale is English', () => {
  assert.equal(I.getLocale(), 'en');
  assert.equal(I.t('toolbar.new'), 'New');
  assert.equal(I.t('toolbar.autocut'), '✂ Auto Cut');
});

test('t() interpolates {param} values', () => {
  assert.equal(I.t('bulk.count', { n: 3 }), '3 selected');
  I.setLocale('zh-CN');
  assert.equal(I.t('bulk.count', { n: 3 }), '已选 3 项');
  // single pass: a param value can never introduce further placeholders
  assert.equal(I.t('bulk.count', { n: '{n}' }), '已选 {n} 项');
  // an unknown/missing param leaves its placeholder visible (debuggable gap)
  assert.equal(I.t('status.marker', {}), '标记位于 {tc}');
  assert.equal(I.t('bulk.count', { other: 1 }), '已选 {n} 项');
});

test('t() falls back to the key itself and warns (deduped) on a full miss', () => {
  const { result, calls } = captureWarns(() => {
    assert.equal(I.t('nope.missing'), 'nope.missing');
    assert.equal(I.t('nope.missing'), 'nope.missing');
  });
  assert.equal(calls.length, 1, `expected exactly one deduped warn, got ${calls.length}`);
  assert.match(calls[0], /nope\.missing/);
});

test('zh-CN missing key falls through to en before the key itself', () => {
  const zh = I.CATALOGS['zh-CN'];
  const had = Object.prototype.hasOwnProperty.call(zh, 'toolbar.new');
  const saved = zh['toolbar.new'];
  try {
    delete zh['toolbar.new'];
    I.setLocale('zh-CN');
    assert.equal(I.t('toolbar.new'), 'New', 'must fall back to the en catalog');
    assert.equal(I.t('nope.missing'), 'nope.missing');
  } finally {
    if (had) zh['toolbar.new'] = saved;
    I.resetLocale();
  }
});

// ---------- locale resolution ----------
test('navigator.language zh* resolves to zh-CN; everything else to en', () => {
  assert.equal(withNavigator({ language: 'zh-CN' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-CN');
  assert.equal(withNavigator({ language: 'zh-TW' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-CN');
  assert.equal(withNavigator({ language: 'ZH' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-CN');
  assert.equal(withNavigator({ language: 'zh' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-CN');
  assert.equal(withNavigator({ language: 'en-US' }, () => { I.resetLocale(); return I.getLocale(); }), 'en');
  assert.equal(withNavigator({ language: 'fr-FR' }, () => { I.resetLocale(); return I.getLocale(); }), 'en');
  assert.equal(withNavigator(undefined, () => { I.resetLocale(); return I.getLocale(); }), 'en');
});

test('junk navigator values never throw and fall through to en', () => {
  const junks = [
    ['number', { language: 42 }],
    ['null language', { language: null }],
    ['object language', { language: {} }],
    ['no language', {}],
    ['undefined navigator', undefined],
    // NB: the throwing getter must never be serialized - the message label
    // below keeps JSON.stringify away from it.
    ['throwing getter', { get language() { throw new Error('boom'); } }]
  ];
  for (const [label, junk] of junks) {
    assert.equal(
      withNavigator(junk, () => { I.resetLocale(); return I.getLocale(); }),
      'en',
      `junk ${label} must resolve to en`
    );
  }
});

test('explicit setLocale wins over the navigator and is reported back', () => {
  withNavigator({ language: 'en-US' }, () => {
    I.resetLocale();
    assert.equal(I.getLocale(), 'en');
    assert.equal(I.setLocale('zh-CN'), 'zh-CN');
    assert.equal(I.getLocale(), 'zh-CN');
    assert.equal(I.t('toolbar.new'), '新建');
  });
});

test('setLocale rejects unsupported locales without changing state', () => {
  const { result, calls } = captureWarns(() => {
    assert.equal(I.setLocale('fr'), 'en');
    assert.equal(I.getLocale(), 'en');
    assert.equal(I.setLocale(null), 'en');
  });
  assert.equal(calls.length, 2, 'each rejected setLocale warns');
});

// ---------- persistence (house ui-prefs pattern) ----------
test('initLocale prefers a persisted supported locale; setLocale persists', async () => {
  const saved = [];
  I.setLocaleStore({ load: async () => 'zh-CN', save: (loc) => saved.push(loc) });
  assert.equal(await I.initLocale(), 'zh-CN');
  assert.equal(I.getLocale(), 'zh-CN');
  I.setLocale('en');
  assert.deepEqual(saved, ['en']);
});

test('junk or throwing persisted locale falls back to the environment', async () => {
  I.setLocaleStore({ load: async () => 'klingon', save: () => {} });
  assert.equal(await I.initLocale(), 'en');
  I.setLocaleStore({ load: async () => { throw new Error('unreadable prefs'); }, save: () => {} });
  assert.equal(await I.initLocale(), 'en');
  // no store at all: the environment decides (stub zh-CN directly; the
  // beforeEach/afterEach pair restores the real navigator around the test)
  I.setLocaleStore(null);
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true });
  assert.equal(await I.initLocale(), 'zh-CN');
});

// ---------- subscribers ----------
test('onLocaleChange notifies (next, prev) and unsubscribes', () => {
  const seen = [];
  const off = I.onLocaleChange((next, prev) => seen.push([next, prev]));
  I.setLocale('zh-CN');
  I.setLocale('en');
  off();
  I.setLocale('zh-CN');
  assert.deepEqual(seen, [['zh-CN', 'en'], ['en', 'zh-CN']]);
});

test('a throwing subscriber never breaks the switch or other subscribers', () => {
  const seen = [];
  I.onLocaleChange(() => { throw new Error('broken subscriber'); });
  I.onLocaleChange((next) => seen.push(next));
  assert.equal(I.setLocale('zh-CN'), 'zh-CN');
  assert.deepEqual(seen, ['zh-CN']);
});

// ---------- coverage audit ----------
test('coverageReport audits the catalogs: every en key is translated (baseline)', () => {
  const rep = I.coverageReport();
  assert.equal(rep.total, Object.keys(I.CATALOGS.en).length);
  assert.equal(rep.translated + rep.missing.length, rep.total);
  assert.deepEqual(rep.missing, [], 'the S19-A baseline extracts fully translated surfaces - gaps are backlog strings, not catalog holes');
  assert.equal(rep.pct, 100);
  assert.ok(rep.total > 200, `expected a substantial extracted catalog, got ${rep.total}`);
});

// ---------- static consistency (ui-wiring style) ----------
test('every data-i18n key in index.html exists in both catalogs', () => {
  const html = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'index.html'), 'utf8');
  const keys = new Set();
  for (const m of html.matchAll(/data-i18n(?:-html|-title|-aria|-ph)?="([^"]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size > 150, `expected a substantial extraction, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof I.CATALOGS.en[k] !== 'string') missing.push(`en:${k}`);
    if (typeof I.CATALOGS['zh-CN'][k] !== 'string') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'markup keys missing from the catalogs');
});

test('every t() key in app.js exists in both catalogs', () => {
  const app = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'app.js'), 'utf8');
  const keys = new Set();
  // \b guards against split('/get('/... style false positives
  for (const m of app.matchAll(/\bt\(\s*'([^']+)'/g)) keys.add(m[1]);
  assert.ok(keys.size >= 30, `expected extracted JS surfaces, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof I.CATALOGS.en[k] !== 'string') missing.push(`en:${k}`);
    if (typeof I.CATALOGS['zh-CN'][k] !== 'string') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'app.js t() keys missing from the catalogs');
});

test('zh-CN translations are natural product Chinese, not transliterations', () => {
  // spot-check the headline creator terms the sprint brief calls out
  assert.equal(I.CATALOGS['zh-CN']['toolbar.autocut'], '✂ 自动剪辑');
  assert.equal(I.CATALOGS['zh-CN']['toolbar.export'], '⬆ 导出');
  assert.equal(I.CATALOGS['zh-CN']['toolbar.shorts'], '⚡ 短视频');
  assert.equal(I.CATALOGS['zh-CN']['toolbar.multicam'], '🎥 多机位');
  // no catalog value may be empty
  for (const [loc, cat] of Object.entries(I.CATALOGS)) {
    for (const [k, v] of Object.entries(cat)) {
      assert.equal(typeof v, 'string', `${loc}.${k} must be a string`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
});