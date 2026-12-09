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
    for (const loc of ['en', 'zh-CN']) {
      const v = I.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S26-B sink/toast keys missing from the catalogs');
  // the zh side must actually differ where the English is translatable copy
  assert.notEqual(I.CATALOGS['zh-CN']['inspector.sec.clip'], 'Clip');
  assert.notEqual(I.CATALOGS['zh-CN']['trans.name.fade'], 'Cross dissolve');
  assert.notEqual(I.CATALOGS['zh-CN']['export.quality.high'], 'High (CRF 18)');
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
    for (const loc of ['en', 'zh-CN']) {
      const v = I.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'data-label keys missing from the catalogs');
  assert.ok(need.length >= 60, `expected a substantial data-label map, got ${need.length} keys`);
});

test('S26-B: dataLabel() resolves per locale and falls back to the data field', () => {
  I.setLocale('zh-CN');
  assert.equal(I.dataLabel('preset', 'shorts', 'label'), 'Shorts 与 Reels');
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
  for (const loc of ['en', 'zh-CN']) {
    const v = I.CATALOGS[loc]['chain.params.key.aria'];
    assert.equal(typeof v, 'string', `${loc} must carry chain.params.key.aria`);
    assert.ok(v.length > 0);
  }
  // the en side names the control; the zh side rides the house （） parens
  assert.equal(I.CATALOGS.en['chain.params.key.aria'], 'Argument name (row {n})');
  assert.equal(I.CATALOGS['zh-CN']['chain.params.key.aria'], '参数名（第 {n} 行）');
  // the coverage bar stands with the new key (the S19-A baseline pin)
  assert.equal(I.coverageReport().pct, 100);
});

test('S59: the phase-7 zh strings ride the house 「」 quote style', () => {
  // S58-B shipped its chain toasts/titles with “” while S53-S57 rode 「」;
  // the S59 pass normalized the drift (the S43 house stance). No phase-7
  // family may carry the curly English quotes again - the ASCII-quote ban
  // is the S43 pin in ui-wiring.test.mjs; this extends it to the families.
  const zh = I.CATALOGS['zh-CN'];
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
  const zh = I.CATALOGS['zh-CN'];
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
  const banned = ['度量货币', '携带意图', '完整门类', '缩小采样'];
  const offenders = keys.filter(k => banned.some(w => zh[k].includes(w)));
  assert.deepEqual(offenders, [], 'phase-9 zh strings must not ride the S75-banned machine-translation markers');
  // the coverage bar stands (the naturalness pass re-worded values only -
  // the S19-A baseline pin over the phase-9 catalog)
  const rep = I.coverageReport();
  assert.equal(rep.pct, 100);
  assert.equal(rep.translated + rep.missing.length, rep.total);
  assert.ok(rep.total >= 2878, `the phase-9 catalog stands at ${rep.total} keys`);
});