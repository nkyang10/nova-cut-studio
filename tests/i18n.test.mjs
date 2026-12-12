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
  I.setLocale('zh-TW');
  assert.equal(I.t('bulk.count', { n: 3 }), '已選 3 項');
  // single pass: a param value can never introduce further placeholders
  assert.equal(I.t('bulk.count', { n: '{n}' }), '已選 {n} 項');
  // an unknown/missing param leaves its placeholder visible (debuggable gap)
  assert.equal(I.t('status.marker', {}), '標記位於 {tc}');
  assert.equal(I.t('bulk.count', { other: 1 }), '已選 {n} 項');
});

test('t() falls back to the key itself and warns (deduped) on a full miss', () => {
  const { result, calls } = captureWarns(() => {
    assert.equal(I.t('nope.missing'), 'nope.missing');
    assert.equal(I.t('nope.missing'), 'nope.missing');
  });
  assert.equal(calls.length, 1, `expected exactly one deduped warn, got ${calls.length}`);
  assert.match(calls[0], /nope\.missing/);
});

test('zh-TW missing key falls through to en before the key itself', () => {
  const zh = I.CATALOGS['zh-TW'];
  const had = Object.prototype.hasOwnProperty.call(zh, 'toolbar.new');
  const saved = zh['toolbar.new'];
  try {
    delete zh['toolbar.new'];
    I.setLocale('zh-TW');
    assert.equal(I.t('toolbar.new'), 'New', 'must fall back to the en catalog');
    assert.equal(I.t('nope.missing'), 'nope.missing');
  } finally {
    if (had) zh['toolbar.new'] = saved;
    I.resetLocale();
  }
});

// ---------- locale resolution ----------
test('navigator.language zh* resolves to zh-TW; everything else to en', () => {
  assert.equal(withNavigator({ language: 'zh-CN' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-TW');
  assert.equal(withNavigator({ language: 'zh-TW' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-TW');
  assert.equal(withNavigator({ language: 'ZH' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-TW');
  assert.equal(withNavigator({ language: 'zh' }, () => { I.resetLocale(); return I.getLocale(); }), 'zh-TW');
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
    assert.equal(I.setLocale('zh-TW'), 'zh-TW');
    assert.equal(I.getLocale(), 'zh-TW');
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
  I.setLocaleStore({ load: async () => 'zh-TW', save: (loc) => saved.push(loc) });
  assert.equal(await I.initLocale(), 'zh-TW');
  assert.equal(I.getLocale(), 'zh-TW');
  I.setLocale('en');
  assert.deepEqual(saved, ['en']);
});

test('initLocale migrates a legacy persisted zh-CN choice to zh-TW', async () => {
  // the pre-rename id persisted by an older build rides onto the single
  // traditional catalog - the choice survives the rename (never a silent en)
  I.setLocaleStore({ load: async () => 'zh-CN', save: () => {} });
  assert.equal(await I.initLocale(), 'zh-TW');
  assert.equal(I.getLocale(), 'zh-TW');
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
  assert.equal(await I.initLocale(), 'zh-TW');
});

// ---------- subscribers ----------
test('onLocaleChange notifies (next, prev) and unsubscribes', () => {
  const seen = [];
  const off = I.onLocaleChange((next, prev) => seen.push([next, prev]));
  I.setLocale('zh-TW');
  I.setLocale('en');
  off();
  I.setLocale('zh-TW');
  assert.deepEqual(seen, [['zh-TW', 'en'], ['en', 'zh-TW']]);
});

test('a throwing subscriber never breaks the switch or other subscribers', () => {
  const seen = [];
  I.onLocaleChange(() => { throw new Error('broken subscriber'); });
  I.onLocaleChange((next) => seen.push(next));
  assert.equal(I.setLocale('zh-TW'), 'zh-TW');
  assert.deepEqual(seen, ['zh-TW']);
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
    if (typeof I.CATALOGS['zh-TW'][k] !== 'string') missing.push(`zh-TW:${k}`);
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
    if (typeof I.CATALOGS['zh-TW'][k] !== 'string') missing.push(`zh-TW:${k}`);
  }
  assert.deepEqual(missing, [], 'app.js t() keys missing from the catalogs');
});

test('zh-TW translations are natural product Traditional Chinese, not transliterations', () => {
  // spot-check the headline creator terms the sprint brief calls out
  assert.equal(I.CATALOGS['zh-TW']['toolbar.autocut'], '✂ 自動剪輯');
  assert.equal(I.CATALOGS['zh-TW']['toolbar.export'], '⬆ 導出');
  assert.equal(I.CATALOGS['zh-TW']['toolbar.shorts'], '⚡ 短視頻');
  assert.equal(I.CATALOGS['zh-TW']['toolbar.multicam'], '🎥 多機位');
  // no catalog value may be empty
  for (const [loc, cat] of Object.entries(I.CATALOGS)) {
    for (const [k, v] of Object.entries(cat)) {
      assert.equal(typeof v, 'string', `${loc}.${k} must be a string`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
});

// =====================================================================
// Sprint 26B (task-56) - extraction completion. The S19-A backlog is now
// extracted (dynamic toasts/status, sink literals, select options,
// data-driven labels). Same hermetic static-assert pattern as the blocks
// above: every new key family must resolve in BOTH catalogs, and the
// data-label key map must cover every translatable record field of the
// pure data modules (presets/templates/covers/sfx stay i18n-free - the
// labels resolve at render time through dataLabel()).
// =====================================================================

test('S26-B: the extracted sink/toast key families resolve in both catalogs', () => {
  const families = [
    // media bin organization + bulk organize (BULK_ORG_COPY is key-driven)
    'status.media.removed', 'media.stars.title', 'media.tag.remove', 'media.kw.remove',
    'media.org.addtag', 'media.org.addkw', 'media.org.addtag.title', 'media.org.addkw.title',
    'media.org.tag.ph', 'media.org.kw.ph', 'media.org.dup.tag', 'media.org.dup.kw',
    'bulk.org.tag.title', 'bulk.org.tag.hint', 'bulk.org.tag.ph',
    'bulk.org.rate.title', 'bulk.org.rate.hint',
    'bulk.org.kw.title', 'bulk.org.kw.hint', 'bulk.org.kw.ph',
    'bulk.selfirst', 'bulk.ph.default', 'bulk.typetag',
    'bulk.tag.done', 'bulk.tag.none', 'bulk.tag.status',
    'bulk.rate.cleared', 'bulk.rate.rated', 'bulk.rate.none', 'bulk.rate.status',
    'bulk.typekw', 'bulk.kw.done', 'bulk.kw.none', 'bulk.kw.status',
    // import / placement / captions
    'toast.notrack', 'status.media.added', 'status.media.added.transition',
    'status.media.addedend', 'status.imported',
    'subs.imported.cues', 'subs.readfail', 'subs.nofile', 'subs.readfailpath',
    'subs.style.toast', 'subs.wordtimings.attached', 'subs.startsec', 'subs.endsec',
    'subs.autotime.cue.title', 'subs.autotime.cue.aria', 'subs.delcue',
    // inspector static markup + select options (index.html data-i18n)
    'inspector.sec.clip', 'inspector.name', 'inspector.start', 'inspector.duration',
    'inspector.sec.frame', 'inspector.fit', 'inspector.fit.contain', 'inspector.fit.cover',
    'inspector.fit.blur', 'inspector.fit.stretch', 'inspector.speed', 'inspector.opacity',
    'inspector.scale', 'inspector.rotation', 'inspector.posx', 'inspector.posy',
    'inspector.sec.audio', 'inspector.volume', 'inspector.mute', 'inspector.fadein',
    'inspector.fadeout', 'inspector.sec.title', 'inspector.show', 'inspector.title.ph',
    'inspector.size', 'inspector.colour', 'inspector.anim', 'inspector.titleanim.fade',
    'inspector.titleanim.pop', 'inspector.titleanim.slideup', 'inspector.titleanim.none',
    'inspector.sticker', 'inspector.stickercolour', 'inspector.caps',
    'inspector.sec.transition', 'inspector.trans.type', 'inspector.trans.duration',
    'inspector.trans.hint',
    'studio.brand.corner.tl', 'studio.brand.corner.tc', 'studio.brand.corner.tr',
    'studio.brand.corner.ml', 'studio.brand.corner.mr', 'studio.brand.corner.bl',
    'studio.brand.corner.bc', 'studio.brand.corner.br',
    'trans.name.fade', 'trans.name.fadeblack', 'trans.name.wipeleft', 'trans.name.wiperight',
    'trans.name.wipeup', 'trans.name.wipedown', 'trans.name.slideleft', 'trans.name.slideright',
    'trans.name.smoothleft', 'trans.name.smoothright', 'trans.name.circleopen',
    'trans.name.radial', 'trans.name.pixelize', 'trans.name.dissolve', 'trans.name.distance',
    'trans.name.zoomin',
    'export.fmt.mp4', 'export.fmt.mov', 'export.fmt.webm', 'export.fmt.mp3', 'export.fmt.wav',
    'export.res.4k', 'export.res.fullhd', 'export.res.hd', 'export.res.sd',
    'export.res.vertical', 'export.res.square', 'export.res.portrait',
    'export.quality.high', 'export.quality.medium', 'export.quality.low',
    'albums.rating.up1', 'albums.rating.up2', 'albums.rating.up3', 'albums.rating.up4',
    'albums.rating.only5'
  ];
  const missing = [];
  for (const k of families) {
    for (const loc of ['en', 'zh-TW']) {
      const v = I.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S26-B sink/toast keys missing from the catalogs');
  // the zh side must actually differ where the English is translatable copy
  assert.notEqual(I.CATALOGS['zh-TW']['inspector.sec.clip'], 'Clip');
  assert.notEqual(I.CATALOGS['zh-TW']['trans.name.fade'], 'Cross dissolve');
  assert.notEqual(I.CATALOGS['zh-TW']['export.quality.high'], 'High (CRF 18)');
});

test('S26-B: every data module record carries a resolvable data-label key', async () => {
  // the data modules stay PURE (no i18n import); the key map in the catalogs
  // must cover every translatable field of every record, or the render-time
  // dataLabel() calls silently degrade to English.
  const P = await import('../renderer/js/presets.js');
  const T = await import('../renderer/js/templates.js');
  const C = await import('../renderer/js/covers.js');
  const S = await import('../renderer/js/sfx.js');
  const need = [];
  for (const p of P.PROJECT_PRESETS) need.push(`data.preset.${p.id}.label`, `data.preset.${p.id}.blurb`);
  for (const s of P.CAPTION_STYLES) need.push(`data.capstyle.${s.id}`);
  for (const s of P.CARD_STYLES) need.push(`data.cardstyle.${s.id}`);
  for (const p of P.BRAND_PALETTES) need.push(`data.palette.${p.id}`);
  for (const f of P.BRAND_FONT_PRESETS) need.push(`data.font.${f.id}.name`, `data.font.${f.id}.hint`);
  for (const t of P.CARD_TEMPLATES) need.push(`data.cardtpl.${t.id}.label`, `data.cardtpl.${t.id}.title`, `data.cardtpl.${t.id}.subtitle`);
  for (const t of T.TEMPLATE_CATALOG) need.push(`data.template.${t.id}.name`, `data.template.${t.id}.description`);
  for (const t of C.COVER_TEMPLATES) need.push(`data.cvtpl.${t.id}.name`, `data.cvtpl.${t.id}.description`);
  for (const e of S.listSfx()) need.push(`data.sfx.${e.id}`);
  const missing = [];
  for (const k of need) {
    for (const loc of ['en', 'zh-TW']) {
      const v = I.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'data-label keys missing from the catalogs');
  assert.ok(need.length >= 60, `expected a substantial data-label map, got ${need.length} keys`);
});

test('S26-B: dataLabel() resolves per locale and falls back to the data field', () => {
  I.setLocale('zh-TW');
  assert.equal(I.dataLabel('preset', 'shorts', 'label'), 'Shorts 與 Reels');
  assert.equal(I.dataLabel('sfx', 'ding'), '叮');
  // unknown id -> the caller's fallback (the record's own English field),
  // never the key string and never a console warn
  assert.equal(I.dataLabel('preset', 'klingon', 'label', 'Klingon'), 'Klingon');
  assert.equal(I.dataLabel('sfx', 'klingon', null, 'Klingon SFX'), 'Klingon SFX');
  I.setLocale('en');
  assert.equal(I.dataLabel('preset', 'shorts', 'label'), 'Shorts & Reels');
  assert.equal(I.dataLabel('template', 'intro', 'name'), 'Branded intro');
  // the S24-B lesson: a dataLabel miss must NOT leave t()'s warn machinery
  // noisy - data labels are optional garnish, the fallback is silent
});

// =====================================================================
// Sprint 59 (task-102) - Phase-7 Polish + Audit: the pre-gate pass added
// one key family (the chain param editor's key-input accessible name -
// the a11y round-4 fix) and normalized the phase-7 zh quote style. Same
// hermetic static-assert pattern as the S26-B block above.
// =====================================================================

test('S59: the chain.params.key.aria family resolves in both catalogs', () => {
  for (const loc of ['en', 'zh-TW']) {
    const v = I.CATALOGS[loc]['chain.params.key.aria'];
    assert.equal(typeof v, 'string', `${loc} must carry chain.params.key.aria`);
    assert.ok(v.length > 0);
  }
  // the en side names the control; the zh side rides the house （） parens
  assert.equal(I.CATALOGS.en['chain.params.key.aria'], 'Argument name (row {n})');
  assert.equal(I.CATALOGS['zh-TW']['chain.params.key.aria'], '參數名（第 {n} 行）');
  // the coverage bar stands with the new key (the S19-A baseline pin)
  assert.equal(I.coverageReport().pct, 100);
});

test('S59: the phase-7 zh strings ride the house 「」 quote style', () => {
  // S58-B shipped its chain toasts/titles with “” while S53-S57 rode 「」;
  // the S59 pass normalized the drift (the S43 house stance). No phase-7
  // family may carry the curly English quotes again - the ASCII-quote ban
  // is the S43 pin in ui-wiring.test.mjs; this extends it to the families.
  const zh = I.CATALOGS['zh-TW'];
  const phase7 = /^(chain|queue|macro|batchrender|batch|template)\./;
  const offenders = Object.keys(zh).filter(k => phase7.test(k) && /[“”]/.test(zh[k]));
  assert.deepEqual(offenders, [], 'phase-7 zh strings must ride the house 「」 style');
});

// =====================================================================
// Sprint 75 (task-128) - Phase-9 Polish + Audit: the round-6 pre-gate pass
// over the phase-9 color-cluster families (S69-B scopes / S70-B LUT /
// S71-B match / S72-B advanced / S73-B looks / S74-B group grading) rode
// the S59 precedent: the family stance gates live here in the i18n test,
// the re-wording pins live in ui-wiring.test.mjs. No key was added or
// dropped by the pass - the coverage bar stands with the same catalog.
// =====================================================================

test('S75: the phase-9 zh families ride the house stance (quotes, tokens, de-machine-translation)', () => {
  const zh = I.CATALOGS['zh-TW'];
  const en = I.CATALOGS.en;
  const phase9 = /^(csc|lut|cm|ag|lk|gg)\.|^help\.row\.(scopes|lut|match|advgraded|looks|gg)(\.keys)?$/;
  const keys = Object.keys(zh).filter(k => phase9.test(k));
  assert.ok(keys.length >= 250, `expected a substantial phase-9 family, got ${keys.length} keys`);
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  const straight = [], curly = [], tokens = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) straight.push(k);
    if (/[“”]/.test(zh[k])) curly.push(k); // the house rides 「」/（）/——
    if (tokenRe.test(zh[k])) tokens.push(k);
    if (tokenRe.test(en[k])) tokens.push('en:' + k);
  }
  assert.deepEqual(straight, [], 'phase-9 zh strings must not carry ASCII straight quotes');
  assert.deepEqual(curly, [], 'phase-9 zh strings must ride the house 「」 style');
  assert.deepEqual(tokens, [], 'phase-9 strings must not carry internal sprint tokens');
  // the S75 de-machine-translation markers stay OUT of the families (the
  // S67 契约/手艺 precedent: the fixed words are the product vocabulary)
  const banned = ['度量貨幣', '攜帶意圖', '完整門類', '縮小採樣'];
  const offenders = keys.filter(k => banned.some(w => zh[k].includes(w)));
  assert.deepEqual(offenders, [], 'phase-9 zh strings must not ride the S75-banned machine-translation markers');
  // the coverage bar stands (the naturalness pass re-worded values only -
  // the S19-A baseline pin over the phase-9 catalog)
  const rep = I.coverageReport();
  assert.equal(rep.pct, 100);
  assert.equal(rep.translated + rep.missing.length, rep.total);
  assert.ok(rep.total >= 2878, `the phase-9 catalog stands at ${rep.total} keys`);
});
// =====================================================================
// Sprint 102 (task-166) - Phase 13 locale content: the N58 trio ships
// (es / pt-BR / hi). The trio are promoted in SUPPORTED_LOCALES (order
// en, zh-TW, es, pt-BR, hi), LOCALE_LABELS gains the compact switcher
// labels (es 'ES', pt-BR 'PT', hi the short Devanagari 'हिं'), env
// detection is extended (es* / pt* / hi*), and coverageReport() takes an
// optional locale argument defaulting to 'zh-TW'. The catalogs are flat:
// S102 ships no plural keys (the engine's plural tables are the
// future-proof shape). Same hermetic static-assert pattern as the
// S26-B / S59 / S75 blocks above.
// =====================================================================

const S102_NEW = ['es', 'pt-BR', 'hi'];

test('S102: SUPPORTED_LOCALES ships the documented locale order (zh-HK appended after zh-TW)', () => {
  assert.deepEqual([...I.SUPPORTED_LOCALES], ['en', 'zh-TW', 'zh-HK', 'es', 'pt-BR', 'hi']);
});

test("S102: LOCALE_LABELS carries the compact switcher labels (hi rides short Devanagari)", () => {
  // S102 documented choice: the switcher shows SHORT labels, not the engine
  // registry's native names (español / português (Brasil) / हिन्दी). hi uses
  // the short Devanagari 'हिं' so all six buttons stay compact.
  assert.deepEqual({ ...I.LOCALE_LABELS },
    { en: 'EN', 'zh-TW': '中文（臺）', 'zh-HK': '中文（港）', es: 'ES', 'pt-BR': 'PT', hi: 'हिं' });
  for (const loc of S102_NEW) {
    assert.ok(I.LOCALE_LABELS[loc].length <= 3,
      `${loc}: the switcher label must stay button-short`);
  }
});

test('S102: each new catalog validates at 100% against en (0 missing, 0 extra, same order)', async () => {
  const L = await import('../renderer/js/localedata.js');
  const en = I.CATALOGS.en;
  const enKeys = Object.keys(en);
  // S113-B (task-173) documented content expansion: the 55-key delivery-spec
  // family (delivery.* + the publishpack conformance trio + the help pair)
  // appended to all five catalogs - 3625 -> 3680. S112-B (task-172)
  // documented content expansion: the 19-key review-walkthrough family
  // (review.status.* + review.walk.* + the frame anchor + the progress pill +
  // the sheet-chips pair + the help pair) appended to all five catalogs in
  // one identical key order - 3680 -> 3699. S114-B (task-174) documented
  // content expansion: the 57-key archive family (archive.* preview/create/
  // list/restore/report keys + the help pair) appended to all five catalogs
  // in one identical key order - 3699 -> 3756. S119-B (task-180) documented
  // content expansion: the 67-key sample-gallery family (the engine's per-
  // recipe label/blurb/card/caption/marker/name keys + the gallery GUI chrome
  // + the toolbar trio + the help pair) appended to all five catalogs in one
  // identical key order - 3756 -> 3823. S120-B (task-181) documented
  // content expansion: the 41-key onboarding family (the engine's per-goal
  // label + per-step label/hint/target keys + the checklist GUI chrome +
  // the help pair + the tour archive pair + the rotating welcome tips)
  // appended to all five catalogs in one identical key order - 3823 ->
  // 3864. S122-B (task-183) documented content expansion: the 10-key
  // archive-delete family (the S114 deferral, closed - button label/title +
  // close pair + confirm head/body/ok/cancel + done/failed toasts) appended
  // to all five catalogs in one identical key order - 3864 -> 3874.
  // Coverage stays 100% x5.
  assert.equal(enKeys.length, 3874, 'the en reference catalog stands at 3874 keys');
  for (const loc of [...S102_NEW, 'zh-HK']) {
    const cat = I.CATALOGS[loc];
    assert.ok(cat, `${loc} catalog must exist`);
    const v = L.validateCatalogShape(en, cat);
    assert.deepEqual([...v.missing], [], `${loc}: 0 missing vs the en reference`);
    assert.deepEqual([...v.extra], [], `${loc}: 0 extra vs the en reference`);
    assert.equal(v.ok, true, `${loc}: catalog shape must validate`);
    assert.deepEqual(Object.keys(cat), enKeys,
      `${loc}: keys must ride the en catalog order exactly`);
  }
});

test("S102: placeholder integrity - every param'd key keeps en's param set", () => {
  const en = I.CATALOGS.en;
  const re = /\{(\w+)\}/g;
  for (const loc of [...S102_NEW, 'zh-HK']) {
    const cat = I.CATALOGS[loc];
    const bad = [];
    let paramd = 0;
    for (const k of Object.keys(en)) {
      const a = [...String(en[k]).matchAll(re)].map(m => m[1]).sort().join(',');
      const b = [...String(cat[k]).matchAll(re)].map(m => m[1]).sort().join(',');
      if (a) paramd++;
      if (a !== b) bad.push(`${k}: en{${a}} != ${loc}{${b}}`);
    }
    assert.deepEqual(bad, [], `${loc}: placeholder-set drift`);
    assert.ok(paramd > 700, `${loc}: expected the param'd family to be substantial, got ${paramd}`);
  }
});

test('S102: env detection maps es* / pt* / hi* / zh* to the shipped locales', () => {
  const map = [
    ['es', 'es'], ['es-ES', 'es'], ['es-419', 'es'], ['es-MX', 'es'],
    ['pt', 'pt-BR'], ['pt-BR', 'pt-BR'], ['pt-PT', 'pt-BR'],
    ['hi', 'hi'], ['hi-IN', 'hi'],
    ['zh-CN', 'zh-TW'], ['zh-TW', 'zh-TW'], ['zh-HK', 'zh-HK'], ['zh-MO', 'zh-HK'], ['zh-Hant-HK', 'zh-HK'],
    ['en-US', 'en'], ['fr-FR', 'en']
  ];
  for (const [tag, want] of map) {
    assert.equal(
      withNavigator({ language: tag }, () => { I.resetLocale(); return I.getLocale(); }),
      want,
      `navigator.language ${tag} must resolve to ${want}`
    );
  }
});

test('S102: the engine registry agrees - the trio are registered ltr entries with en fallbacks', async () => {
  const L = await import('../renderer/js/localedata.js');
  for (const loc of S102_NEW) {
    const e = L.localeById(loc);
    assert.ok(e, `${loc} must be registered in localedata.js`);
    assert.equal(e.id, loc);
    assert.equal(e.dir, 'ltr', `${loc} must be ltr`);
    assert.equal(e.fallback, 'en', `${loc} fallback chain must ride en`);
    assert.ok(I.SUPPORTED_LOCALES.includes(loc), `${loc} must be promoted in SUPPORTED_LOCALES`);
    // the switcher label is the SHORT form (documented above), deliberately
    // not the registry's native label (S102 flipped the entry's status to
    // 'shipped' - DATA-only; the label comparison is the point of this pin).
    assert.notEqual(I.LOCALE_LABELS[loc], e.label,
      `${loc}: the switcher label must stay the short form, not the native name`);
  }
});

test('S102: t() serves the trio, interpolates params, and setLocale accepts the promotion', () => {
  for (const loc of [...S102_NEW, 'zh-HK']) {
    assert.equal(I.setLocale(loc), loc, `setLocale must accept ${loc}`);
    assert.equal(I.getLocale(), loc);
    const v = I.t('toolbar.new');
    assert.equal(typeof v, 'string');
    assert.ok(v.length > 0, `${loc}: toolbar.new must carry a value`);
    const c = I.t('bulk.count', { n: 3 });
    assert.ok(c.includes('3'), `${loc}: bulk.count must interpolate {n}`);
    assert.ok(!c.includes('{n}'), `${loc}: bulk.count must not leak the placeholder`);
  }
  // the fallback chain rides the house stance: a missing key falls to en
  const es = I.CATALOGS['es'];
  const had = Object.prototype.hasOwnProperty.call(es, 'toolbar.new');
  const saved = es['toolbar.new'];
  try {
    delete es['toolbar.new'];
    I.setLocale('es');
    assert.equal(I.t('toolbar.new'), 'New', 'es must fall through to en');
  } finally {
    if (had) es['toolbar.new'] = saved;
    I.resetLocale();
  }
});

test('S102: coverageReport() audits every locale at 100% and defaults to zh-TW', () => {
  for (const loc of ['en', 'zh-TW', 'zh-HK', ...S102_NEW]) {
    const r = I.coverageReport(loc);
    // S113-B refresh: 3625 -> 3680 (the documented 55-key delivery family);
    // S112-B refresh: 3680 -> 3699 (the documented 19-key review-walkthrough family);
    // S114-B refresh: 3699 -> 3756 (the documented 57-key archive family);
    // S119-B refresh: 3756 -> 3823 (the documented 67-key sample-gallery family);
    // S120-B refresh: 3823 -> 3864 (the documented 41-key onboarding family);
    // S122-B refresh: 3864 -> 3874 (the documented 10-key archive-delete family)
    assert.equal(r.total, 3874, `${loc}: total must count the en catalog`);
    assert.equal(r.translated, 3874, `${loc}: every en key must carry a non-empty ${loc} value`);
    assert.equal(r.pct, 100, `${loc}: coverage must be 100%`);
    assert.deepEqual([...r.missing], [], `${loc}: 0 missing`);
  }
  // no-arg calls keep the historical zh audit (the ui-wiring pins ride it)
  const r0 = I.coverageReport();
  assert.equal(r0.pct, 100);
  assert.deepEqual([...r0.missing], []);
  // an unknown locale audits as an empty catalog - never a crash
  const rx = I.coverageReport('klingon');
  assert.equal(rx.translated, 0);
  assert.equal(rx.missing.length, 3874); // S122-B refresh: the 10-key archive-delete family
});

test('S102: the en/zh catalogs are byte-identical to the S102 baseline (anti-regression)', async () => {
  // sha256 over JSON.stringify of the catalogs in file order (hashes.mjs
  // output). BASELINE NOTE: pinned at the S102 assembly, then re-baselined
  // ONCE for the tour.locale copy pass (the "Two languages" -> "Five
  // languages" major-5 wording update - 2 values per catalog; keys and key
  // order untouched, the key-order hashes below are unchanged), then
  // RE-BASELINED for the S113-B (task-173) documented content expansion -
  // the 55-key delivery-spec family (delivery.* platform labels + dimension
  // labels + verdict words + the 28 conformance detail keys + the
  // publishpack conformance trio + the help pair) appended to ALL FIVE
  // catalogs in one identical key order (3625 -> 3680 keys), and RE-
  // BASELINED AGAIN for the S112-B (task-172) documented content expansion
  // - the 19-key review-walkthrough family (review.status.* + review.walk.*
  // + the frame anchor + the progress pill + the sheet-chips pair + the help
  // pair) appended to ALL FIVE catalogs in one identical key order
  // (3680 -> 3699 keys; coverage stays 100% x5 - the S102 contract tools
  // validate it in the tests above), and RE-BASELINED AGAIN for the S114-B
  // (task-174) documented content expansion - the 57-key archive family
  // (archive.* preview/create/list/restore/report keys + the help pair)
  // appended to ALL FIVE catalogs in one identical key order (3699 -> 3756
  // keys; coverage stays 100% x5 - the S102 contract tools validate it in
  // the tests above), and RE-BASELINED AGAIN for the S119-B (task-180)
  // documented content expansion - the 67-key sample-gallery family (the
  // engine's per-recipe label/blurb/card/caption/marker/name keys + the
  // gallery GUI chrome + the toolbar trio + the help pair) appended to ALL
  // FIVE catalogs in one identical key order (3756 -> 3823 keys; coverage
  // stays 100% x5 - the S102 contract tools validate it in the tests
  // above), and RE-BASELINED AGAIN (the SIXTH documented re-baseline) for
  // the S120-B (task-181) documented content expansion - the 41-key
  // onboarding family (the S118-A engine's per-goal label + per-step
  // label/hint/target keys + the checklist GUI chrome + the help pair +
  // the tour archive pair + the rotating welcome tips) appended to ALL
  // FIVE catalogs in one identical key order (3823 -> 3864 keys), and
  // RE-BASELINED AGAIN (the SEVENTH documented re-baseline) for the S122-B
  // (task-183) documented content expansion - the 10-key archive-delete
  // family (the S114 deferral, closed: button label/title + close pair +
  // confirm head/body/ok/cancel + done/failed toasts) appended to ALL FIVE
  // catalogs in one identical key order (3864 -> 3874 keys; coverage
  // stays 100% x5 - the S102 contract tools validate it in the tests
  // above), and RE-BASELINED AGAIN (the EIGHTH documented re-baseline)
  // for the S123 (task-184) help-roster coherence pass - the archive-delete
  // stance closure (archive.intro + help.row.archive: the S122 delete now
  // rides the roster + the README bullet): VALUE-LEVEL edits in all five
  // catalogs, no keys added or dropped (3874 stands; every key order
  // untouched - the value pass moves the en + zh-CN content hashes ONLY).
  // The appended family moves BOTH content
  // hashes AND the key-order hashes (new keys ride at the end of every
  // catalog); the anti-regression stance is unchanged - any drift in the two
  // legacy catalogs beyond the documented passes is a regression, not an
  // improvement. NOTE: the catalogs are read from a FRESH module instance
  // (cache-busting query) - earlier tests in this file mutate catalog key
  // ORDER in place (delete + restore moves a key to the end), which would
  // perturb JSON.stringify order without any real content drift.
  // NINTH documented re-baseline (D12 monitor-volume clarification): the
  // transport volume label changed from "Master volume"/主音量 to the
  // preview-only monitor wording in all five catalogs. Values only — no key
  // added or dropped, so the key-order hashes stand.
  // TENTH documented re-baseline (the traditional-script directive): the zh
  // catalog was renamed zh-CN -> zh-TW and every zh value converted
  // Simplified -> Traditional (OpenCC s2tw - the house ships no simplified
  // catalog); the en catalog's four simplified sample-copy values (the
  // toolbar locale title, the transcript filler placeholder, the two
  // preview samples) converted with them (the same title/placeholder
  // strings ride the es/pt-BR/hi catalogs). Values only - no keys added or
  // dropped, no key order moved (3874 x5 stands; the key-order hashes
  // below are unchanged). A pre-rename persisted 'zh-CN' preference
  // migrates to 'zh-TW' through initLocale()'s legacy map (pinned in the
  // persistence test above). ELEVENTH documented re-baseline (the dual
  // traditional catalogs): a second traditional catalog zh-HK was appended
  // after zh-TW - an OpenCC cn->hk pass over the same original simplified
  // source (the house ships BOTH the TW and HK traditional scripts and no
  // simplified catalog). zh-HK rides the identical key order (3874 x6
  // stands; the key-order hashes below are unchanged), so this only ADDS
  // the zh-HK content-hash pin below. TWELFTH documented re-baseline (the
  // six-locale tour copy pass): the first-run tour's locale step still said
  // "Five languages"/五種語言 while six locale buttons ship, so the
  // tour.locale title+text pair was corrected to the six-locale count in ALL
  // SIX catalogs (en/zh-TW/zh-HK/es/pt-BR/hi - value-level only, no key
  // added or dropped, every key order untouched, so all three pinned
  // CONTENT hashes below moved and the key-order hashes stand).
  const { default: crypto } = await import('node:crypto');
  const fresh = await import('../renderer/js/i18n.js?s102-baseline=' + Date.now());
  const h = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
  assert.equal(h(fresh.CATALOGS.en),
    'e1faf7b29a3d08b1e1e82c367a38a11522457db7496fac36a77fe1218f039bf4',
    'the en catalog must match the traditional-script re-baseline');
  assert.equal(h(Object.keys(fresh.CATALOGS.en)),
    'fde3fba8f8ba4897b5178dcf3ccf7980c1f510e3396b40570abf83ab4d47d496',
    'the en key order must match the S122-B re-baseline (the appended family rides at the end)');
  assert.equal(h(fresh.CATALOGS['zh-TW']),
    'b375ec56aed6262adfe16233dc26a6d3624bd56228890a456ed56c0e9c67e061',
    'the zh-TW catalog must match the traditional-script re-baseline');
  assert.equal(h(Object.keys(fresh.CATALOGS['zh-TW'])),
    'fde3fba8f8ba4897b5178dcf3ccf7980c1f510e3396b40570abf83ab4d47d496',
    'the zh-TW key order must match the S122-B re-baseline (the appended family rides at the end)');
  assert.equal(h(fresh.CATALOGS['zh-HK']),
    '00eae1ac6e04d56d5fbb9e25b4191abaec3e492d050fbf2d43c4c1a145d49fd5',
    'the zh-HK catalog must match the traditional-script re-baseline');
  assert.equal(h(Object.keys(fresh.CATALOGS['zh-HK'])),
    'fde3fba8f8ba4897b5178dcf3ccf7980c1f510e3396b40570abf83ab4d47d496',
    'the zh-HK key order must match the S122-B re-baseline (the appended family rides at the end)');
});