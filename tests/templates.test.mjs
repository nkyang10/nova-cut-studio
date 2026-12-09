// tests/templates.test.mjs - Sprint 6 template engine: catalog validity,
// plan determinism + clamping, overlay titlePatch shape vs store.makeClip,
// card layout geometry (pure helpers), brand-kit presets and module purity.
// Hermetic: no DOM, no ffmpeg, no file side effects.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const templates = await core('templates');
const presets = await core('presets');
const cards = await core('cards');
const store = await core('store');
const util = await core('util');

const round3 = n => Math.round(n * 1000) / 1000;

// A spread of opts every template must survive: defaults, rich, absurd,
// invalid types, custom palette, negative start.
const OPTS_SETS = [
  {},
  { text: 'Hello creator', subtitle: 'tips & tricks', duration: 2 },
  { text: 'x'.repeat(300), duration: 999, palette: 'definitely-not-a-palette' },
  { duration: -5, width: 10, height: 'abc' },
  { text: '  spaced   out  ', handle: '@me', palette: { from: '#111111', to: '#222222', accent: '#333333', ink: '#eeeeee' } },
  { start: -3 }
];

// ---------- catalog validity ----------
test('catalog covers the four templates with unique ids and required fields', () => {
  const ids = templates.templateIds();
  assert.ok(ids.length >= 4, 'at least four templates');
  for (const required of ['intro', 'outro', 'lowerthird', 'hook']) {
    assert.ok(ids.includes(required), `missing template ${required}`);
  }
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const t of templates.TEMPLATE_CATALOG) {
    assert.ok(t.id && t.name && t.description, `${t.id}: name + description`);
    assert.ok(['card', 'overlay'].includes(t.kind), `${t.id}: kind`);
    assert.equal(typeof t.build, 'function', `${t.id}: build`);
    assert.ok(t.defaults && typeof t.defaults === 'object', `${t.id}: defaults`);
    assert.equal(templates.templateById(t.id), t);
  }
  assert.equal(templates.templateById('nope'), null);
  assert.equal(templates.buildTemplate('nope'), null);
});

// ---------- plan shape for every template x opts ----------
test('build() returns consistent placement plans for every template and opts set', () => {
  for (const t of templates.TEMPLATE_CATALOG) {
    for (const opts of OPTS_SETS) {
      const plan = t.build(opts);
      assert.ok(Array.isArray(plan.clips) && plan.clips.length >= 1, `${t.id}: clips`);
      assert.ok(Array.isArray(plan.warnings), `${t.id}: warnings array`);
      for (const w of plan.warnings) assert.equal(typeof w, 'string', `${t.id}: warning strings`);
      let maxEnd = 0;
      for (const c of plan.clips) {
        assert.ok(c.start >= 0, `${t.id}: start >= 0`);
        assert.ok(c.duration >= templates.MIN_DURATION - 1e-9, `${t.id}: duration >= ${templates.MIN_DURATION}`);
        assert.ok(c.duration <= templates.MAX_DURATION + 1e-9, `${t.id}: duration <= ${templates.MAX_DURATION}`);
        maxEnd = Math.max(maxEnd, c.start + c.duration);
        if (c.mediaKind === 'card') {
          assert.ok(c.cardOpts && typeof c.cardOpts === 'object', `${t.id}: cardOpts`);
          assert.ok(['intro', 'outro', 'hook'].includes(c.cardOpts.layout), `${t.id}: card layout`);
          assert.ok(c.cardOpts.title.length > 0, `${t.id}: card title non-empty`);
          assert.ok([...c.cardOpts.title].length <= templates.MAX_TITLE_CHARS, `${t.id}: title cap`);
          assert.ok(c.cardOpts.width >= templates.MIN_FRAME && c.cardOpts.width <= templates.MAX_FRAME, `${t.id}: width sane`);
          assert.ok(c.cardOpts.height >= templates.MIN_FRAME && c.cardOpts.height <= templates.MAX_FRAME, `${t.id}: height sane`);
          // cardOpts must stay inside what drawCard actually consumes
          const DRAW_CARD_KEYS = new Set(['width', 'height', 'styleId', 'title', 'subtitle', 'layout', 'palette', 'handle', 'confetti', 'sparkles']);
          for (const k of Object.keys(c.cardOpts)) assert.ok(DRAW_CARD_KEYS.has(k), `${t.id}: unknown cardOpts key ${k}`);
        } else if (c.mediaKind === 'overlay') {
          assert.ok(c.titlePatch && typeof c.titlePatch === 'object', `${t.id}: titlePatch`);
        } else {
          assert.fail(`${t.id}: bad mediaKind ${c.mediaKind}`);
        }
      }
      assert.ok(Math.abs(plan.total - maxEnd) < 1e-6, `${t.id}: total = max(start+duration)`);
    }
  }
});

test('plans are deterministic (same opts -> deep-equal plan, no shared state)', () => {
  for (const t of templates.TEMPLATE_CATALOG) {
    for (const opts of OPTS_SETS) {
      assert.deepStrictEqual(t.build(opts), t.build(opts), `${t.id}: deterministic`);
    }
    // mutating one plan must not leak into the next build
    const first = t.build({ text: 'alpha' });
    first.clips.push('junk');
    first.warnings.push('junk');
    const second = t.build({ text: 'alpha' });
    assert.notEqual(second.clips.includes('junk'), true, `${t.id}: plans are detached`);
    assert.ok(second.warnings.length >= 0);
  }
});

// ---------- clamping / fallbacks ----------
test('durations, text and palettes are clamped with warnings', () => {
  const intro = templates.templateById('intro');
  const neg = intro.build({ duration: -10 });
  assert.equal(neg.clips[0].duration, 0.5);
  assert.ok(neg.warnings.some(w => /clamp/i.test(w)), 'negative duration warns');
  const huge = intro.build({ duration: 500 });
  assert.equal(huge.clips[0].duration, 30);
  assert.ok(huge.warnings.some(w => /clamp/i.test(w)), 'absurd duration warns');
  const bogus = intro.build({ duration: 'soon' });
  assert.equal(bogus.clips[0].duration, 3, 'invalid duration falls back to the template default');
  assert.ok(bogus.warnings.length, 'invalid duration warns');

  const long = intro.build({ text: 'y'.repeat(500) });
  assert.ok([...long.clips[0].cardOpts.title].length <= templates.MAX_TITLE_CHARS);
  assert.ok(long.warnings.some(w => /truncat/i.test(w)), 'oversized text warns');
  const whitespace = intro.build({ text: '   ' });
  assert.ok(whitespace.clips[0].cardOpts.title.length > 0, 'blank text falls back to the default');

  const unknownPalette = intro.build({ palette: 'no-such-palette' });
  assert.equal(unknownPalette.clips[0].cardOpts.palette.id, presets.BRAND_PALETTES[0].id);
  assert.ok(unknownPalette.warnings.some(w => /unknown/i.test(w)), 'unknown palette warns');
  const badPalette = intro.build({ palette: { from: 'nope' } });
  assert.equal(badPalette.clips[0].cardOpts.palette.id, presets.BRAND_PALETTES[0].id);
  assert.ok(badPalette.warnings.length, 'invalid palette object warns');
  const goodPalette = intro.build({ palette: 'mint' });
  assert.equal(goodPalette.clips[0].cardOpts.palette.id, 'mint');
  const brandAlias = intro.build({ brand: 'ocean' });
  assert.equal(brandAlias.clips[0].cardOpts.palette.id, 'ocean');

  const late = intro.build({ start: -3 });
  assert.equal(late.clips[0].start, 0, 'negative start clamps to 0');
  const offset = intro.build({ start: 12 });
  assert.equal(offset.clips[0].start, 12);
  assert.equal(offset.total, round3(12 + offset.clips[0].duration));
});

test('outro keeps the handle chip text and lowerthird enforces phase floors', () => {
  const outro = templates.templateById('outro').build({ text: 'follow me', handle: 'nova.cut' });
  assert.equal(outro.clips[0].cardOpts.handle, 'nova.cut');
  const noHandle = templates.templateById('outro').build({});
  assert.equal(noHandle.clips[0].cardOpts.handle, undefined);

  const lt = templates.templateById('lowerthird');
  const tiny = lt.build({ duration: 0.5 });
  assert.ok(tiny.warnings.some(w => /1\.2/.test(w)), 'tiny lowerthird extends with a warning');
  for (const c of tiny.clips) assert.ok(c.duration >= 0.5, 'every phase stays >= 0.5s');
  assert.ok(tiny.total >= 1.2 - 1e-9);
});

// ---------- overlay plan shape vs store.makeClip ----------
test('lowerthird titlePatch matches the clip.title contract of store.makeClip', () => {
  const lt = templates.templateById('lowerthird');
  const plan = lt.build({ text: 'Ada', subtitle: 'engineer', duration: 4 });
  assert.ok(plan.clips.every(c => c.mediaKind === 'overlay'), 'all-overlay plan');
  const baseTitle = store.makeClip({ id: 'm1', duration: 10 }, 0).title;
  for (const c of plan.clips) {
    const patch = c.titlePatch;
    for (const k of Object.keys(baseTitle)) {
      assert.ok(k in patch, `titlePatch missing key ${k}`);
    }
    for (const k of Object.keys(patch)) {
      assert.ok(k in baseTitle, `titlePatch has unknown key ${k}`);
    }
    assert.equal(patch.on, true);
    assert.ok(patch.text.length > 0);
    assert.ok(util.TITLE_ANIM_IDS.includes(patch.animation), `animation ${patch.animation}`);
    assert.ok(presets.BRAND_FONT_IDS.includes(patch.font), `font ${patch.font}`);
    assert.ok(patch.size >= 8 && patch.size <= 300, 'size within the inspector range');
  }
  // two contiguous phases: name alone, then name + role
  assert.equal(plan.clips.length, 2);
  assert.equal(plan.clips[0].titlePatch.text, 'Ada');
  assert.equal(plan.clips[1].start, round3(plan.clips[0].start + plan.clips[0].duration));
  assert.ok(plan.clips[1].titlePatch.text.includes('Ada'));
  assert.ok(plan.clips[1].titlePatch.text.includes('engineer'));
  assert.equal(plan.total, 4);
  const defaulted = lt.build({});
  assert.ok(defaulted.clips[0].titlePatch.text.length > 0);
  assert.ok(defaulted.clips[1].titlePatch.text.includes('Your role'));
});

// ---------- card layout geometry (pure helpers) ----------
test('intro/outro/hook layout helpers place blocks inside the frame, in order', () => {
  const W = 1080, H = 1920;
  const fits = (b, w, h) => {
    assert.ok(b.size > 0 && b.lines.length >= 1);
    assert.ok(b.x >= 0 && b.x <= w && b.y >= 0 && b.y <= h, 'block centre inside frame');
    const maxLen = Math.max(...b.lines.map(l => [...l].length));
    const halfW = (b.size * 0.62 * maxLen) / 2;
    assert.ok(b.x - halfW >= -1 && b.x + halfW <= w + 1, 'block width fits the frame');
  };

  const intro = cards.introLayout({ title: 'Hello there friend', subtitle: 'a lovely subtitle', confetti: 'high' }, W, H);
  assert.ok(intro.title && intro.subtitle);
  fits(intro.title, W, H);
  fits(intro.subtitle, W, H);
  assert.ok(intro.title.y < intro.subtitle.y, 'title sits above the subtitle');
  assert.ok(intro.underline && intro.underline.y > intro.title.y, 'underline below the title');
  assert.ok(intro.underline.x - intro.underline.w / 2 >= 0 && intro.underline.x + intro.underline.w / 2 <= W);
  assert.ok(intro.confetti > 0);
  assert.deepStrictEqual(cards.introLayout({ title: 'Hello there friend', subtitle: 'a lovely subtitle', confetti: 'high' }, W, H), intro, 'layout helpers are deterministic');

  const outro = cards.outroLayout({ prompt: 'Thanks for watching', subtitle: 'see you next time', handle: 'me' }, W, H);
  assert.ok(outro.prompt && outro.chip);
  assert.equal(outro.chip.text, '@me', 'handle gains the @ prefix');
  fits(outro.prompt, W, H);
  assert.ok(outro.prompt.y < outro.chip.y, 'chip sits below the prompt');
  assert.ok(outro.chip.x - outro.chip.w / 2 >= 0 && outro.chip.x + outro.chip.w / 2 <= W, 'chip inside frame');
  assert.ok(outro.chip.y - outro.chip.h / 2 >= 0 && outro.chip.y + outro.chip.h / 2 <= H, 'chip inside frame');
  assert.equal(cards.outroLayout({ prompt: 'bye' }, W, H).chip, null, 'no handle -> no chip');

  const hook = cards.hookLayout({ title: 'WAIT FOR IT', confetti: 'low' }, W, H);
  assert.ok(hook.text);
  fits(hook.text, W, H);
  assert.ok(hook.bar.y > hook.text.y, 'accent bar below the text');
  assert.ok(hook.bar.x - hook.bar.w / 2 >= 0 && hook.bar.x + hook.bar.w / 2 <= W);
  assert.ok(hook.bar.y + hook.bar.h / 2 <= H);

  // landscape frame + degenerate tiny frame stay sane
  const land = cards.introLayout({ title: 'Wide title here', subtitle: 'sub' }, 1920, 1080);
  assert.ok(land.title.y >= 0 && land.title.y <= 1080);
  const tiny = cards.hookLayout({ title: 'go' }, 64, 64);
  assert.ok(tiny.text && tiny.bar && tiny.bar.y <= 64);

  // confetti density knob
  assert.ok(cards.confettiCount(W, 'high') > cards.confettiCount(W, 'normal'));
  assert.ok(cards.confettiCount(W, 'normal') > cards.confettiCount(W, 'low'));
  assert.equal(cards.confettiCount(W, 0), 0);
});

test('cards module exposes the brand layouts additively', () => {
  assert.deepEqual(cards.CARD_LAYOUTS, ['classic', 'intro', 'outro', 'hook']);
  assert.equal(typeof cards.drawCard, 'function');
  assert.equal(typeof cards.cardFileName, 'function');
  assert.equal(typeof cards.introLayout, 'function');
  assert.equal(typeof cards.outroLayout, 'function');
  assert.equal(typeof cards.hookLayout, 'function');
});

// ---------- brand kit ----------
test('brand palettes and font presets are valid pure data with fallbacks', () => {
  assert.ok(presets.BRAND_PALETTES.length >= 5, 'at least five palettes');
  const palIds = presets.BRAND_PALETTES.map(p => p.id);
  assert.equal(new Set(palIds).size, palIds.length, 'palette ids unique');
  for (const p of presets.BRAND_PALETTES) {
    assert.ok(p.name, `${p.id}: name`);
    for (const key of ['from', 'to', 'accent', 'ink']) {
      assert.match(p[key], /^#[0-9a-f]{6}$/i, `${p.id}.${key}`);
    }
  }
  assert.deepEqual(presets.BRAND_PALETTE_IDS, palIds);
  assert.equal(presets.paletteById('candy').id, 'candy');
  assert.equal(presets.paletteById('nope').id, presets.BRAND_PALETTES[0].id, 'unknown palette falls back');
  assert.equal(presets.paletteById(undefined).id, presets.BRAND_PALETTES[0].id, 'missing palette falls back');

  assert.ok(presets.BRAND_FONT_PRESETS.length >= 1);
  for (const f of presets.BRAND_FONT_PRESETS) {
    assert.ok(f.id && f.name && f.canvas, `${f.id}: fields`);
    assert.ok(['rounded', 'ui'].includes(f.family), `${f.id}: family understood by the exporter`);
  }
  assert.deepEqual(presets.BRAND_FONT_IDS, presets.BRAND_FONT_PRESETS.map(f => f.id));
  assert.equal(presets.brandFontById('rounded').family, 'rounded');
  assert.equal(presets.brandFontById('nope'), presets.BRAND_FONT_PRESETS[0], 'unknown font falls back');
});

// ---------- module purity ----------
test('templates.js is pure: no DOM, no node: imports, only relative presets', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'templates.js'), 'utf8');
  // strip comments first: the glue notes in the header legitimately mention
  // window.api / drawCard names for the GUI engineer.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\bdocument\b/.test(code), 'no document references');
  assert.ok(!/\bwindow\b/.test(code), 'no window references');
  assert.ok(!/\brequire\s*\(/.test(code), 'no require()');
  assert.ok(!/node:/.test(code), 'no node: builtins');
  const imports = [...src.matchAll(/import\s[^;]*?from\s*'([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(imports, ['./presets.js'], 'templates.js imports only the pure preset data');
});

// ---------- GUI glue helpers (S6-B, pure) ----------
test('defaultTemplateOpts pre-fills the Templates form per template id', () => {
  for (const t of templates.TEMPLATE_CATALOG) {
    const o = templates.defaultTemplateOpts(t.id);
    assert.ok(o, `${t.id}: opts object`);
    assert.equal(typeof o.text, 'string');
    assert.equal(o.text, String(t.defaults.title || ''), `${t.id}: text = default title`);
    assert.equal(o.subtitle, String(t.defaults.subtitle || ''), `${t.id}: subtitle = default subtitle`);
    assert.equal(o.handle, '', `${t.id}: handle starts empty (the outro layout adds the @ prefix)`);
    assert.equal(o.duration, Number(t.defaults.duration), `${t.id}: duration = default`);
    assert.ok(Number.isFinite(o.duration) && o.duration >= templates.MIN_DURATION, `${t.id}: usable duration`);
  }
  assert.equal(templates.defaultTemplateOpts('nope'), null, 'unknown id -> null');
  // the pre-fill must round-trip through build() without any warnings
  for (const t of templates.TEMPLATE_CATALOG) {
    const plan = t.build(templates.defaultTemplateOpts(t.id));
    assert.deepEqual(plan.warnings, [], `${t.id}: defaults produce no warnings`);
    assert.ok(plan.clips.length >= 1);
  }
});

test('overlayPhaseBoundary finds the lower-third split point, null elsewhere', () => {
  const lt = templates.buildTemplate('lowerthird', { duration: 4, start: 2 });
  const boundary = templates.overlayPhaseBoundary(lt);
  assert.equal(boundary, lt.clips[1].start, 'boundary = second phase start');
  assert.ok(boundary > lt.clips[0].start, 'boundary is after the first phase start');
  assert.equal(boundary, round3(2 + lt.clips[0].duration), 'boundary matches the phase timing');
  assert.equal(templates.overlayPhaseBoundary(templates.buildTemplate('intro')), null, 'card plans have no phase boundary');
  assert.equal(templates.overlayPhaseBoundary(templates.buildTemplate('outro')), null);
  assert.equal(templates.overlayPhaseBoundary(templates.buildTemplate('hook')), null);
  assert.equal(templates.overlayPhaseBoundary(null), null);
  assert.equal(templates.overlayPhaseBoundary({ clips: [] }), null);
  assert.equal(templates.overlayPhaseBoundary({ clips: [{ mediaKind: 'overlay', start: 0, duration: 1 }] }), null, 'single phase -> null');
});

// =====================================================================
// Sprint 34 (task-70) - the sponsor-block plan fragment. The bundle is
// deliberately NOT a TEMPLATE_CATALOG entry (the catalog keeps its pure
// card|overlay contract and every test above stays byte-stable); the tests
// below pin the fragment's determinism, brand-awareness, timing split,
// loudness mixPatch and the VOICE_PRESETS mirror.
// =====================================================================
const validate34 = await core('validate');

test('the sponsor bundle stays outside the catalog (the catalog is byte-stable)', () => {
  assert.deepEqual(templates.templateIds(), ['intro', 'outro', 'lowerthird', 'hook'], 'catalog ids unchanged');
  assert.equal(templates.templateById('sponsor'), null, 'sponsor is not a catalog entry');
  assert.equal(templates.buildTemplate('sponsor'), null);
  assert.equal(templates.defaultTemplateOpts('sponsor'), null, 'the form pre-fill only knows catalog ids');
  assert.equal(templates.SPONSOR_TEMPLATE.id, 'sponsor');
  assert.equal(templates.SPONSOR_TEMPLATE.kind, 'bundle');
  assert.equal(templates.SPONSOR_TEMPLATE.defaults, templates.SPONSOR_DEFAULTS);
});

test('buildSponsorBlock returns a deterministic card + lower-third bundle', () => {
  // the house round-trip: the bundle's own defaults pre-filled must produce
  // no warnings (build({}) alone warns on missing fields, like every template)
  const full = {
    text: templates.SPONSOR_DEFAULTS.title,
    subtitle: templates.SPONSOR_DEFAULTS.subtitle,
    handle: '',
    duration: templates.SPONSOR_DEFAULTS.duration
  };
  const plan = templates.buildSponsorBlock(full);
  assert.deepEqual(plan.warnings, [], 'defaults produce no warnings');
  assert.equal(plan.clips.length, 2);
  const [card, lt] = plan.clips;
  // 1) the disclaimer card: the hook layout, brand defaults, half the duration
  assert.equal(card.mediaKind, 'card');
  assert.equal(card.cardOpts.layout, 'hook');
  assert.equal(card.cardOpts.title, 'Paid promotion');
  assert.equal(card.cardOpts.subtitle, 'Thanks to my sponsor for supporting this video');
  assert.equal(card.start, 0);
  // 2) the brand-safe lower third: one overlay over the footage that follows
  assert.equal(lt.mediaKind, 'overlay');
  assert.equal(lt.start, round3(card.duration));
  assert.equal(round3(lt.start + lt.duration), plan.total);
  assert.equal(lt.titlePatch.text, 'Sponsor', 'no handle -> the generic label');
  // the titlePatch stays inside the store.makeClip clip.title contract
  const baseTitle = store.makeClip({ id: 'm1', duration: 10 }, 0).title;
  for (const k of Object.keys(baseTitle)) assert.ok(k in lt.titlePatch, `titlePatch missing key ${k}`);
  for (const k of Object.keys(lt.titlePatch)) assert.ok(k in baseTitle, `titlePatch has unknown key ${k}`);
  assert.ok(util.TITLE_ANIM_IDS.includes(lt.titlePatch.animation));
  assert.ok(presets.BRAND_FONT_IDS.includes(lt.titlePatch.font));
  // total = max(start + duration), ms-rounded (the standard plan contract)
  const maxEnd = Math.max(...plan.clips.map(c => c.start + c.duration));
  assert.ok(Math.abs(plan.total - maxEnd) < 1e-6);
  // determinism + detachment
  assert.deepStrictEqual(templates.buildSponsorBlock({ text: 'x', handle: 'nova' }), templates.buildSponsorBlock({ text: 'x', handle: 'nova' }));
  const first = templates.buildSponsorBlock(full);
  first.clips.push('junk'); first.warnings.push('junk'); first.mixPatch.voicePreset = 'hacked';
  const second = templates.buildSponsorBlock(full);
  assert.equal(second.clips.includes('junk'), false, 'plans are detached');
  assert.equal(second.mixPatch.voicePreset, 'podcast', 'mutating one plan must not leak');
});

test('the sponsor bundle is brand-aware (palette rides card + lower third)', () => {
  const pal = presets.paletteById('mint');
  const plan = templates.buildSponsorBlock({ palette: 'mint', handle: 'nova' });
  assert.equal(plan.clips[0].cardOpts.palette.id, 'mint');
  assert.equal(plan.clips[1].titlePatch.bgColor, pal.accent, 'the lower third tints with the brand accent');
  assert.equal(plan.clips[1].titlePatch.text, '@nova', 'the handle gains the @ prefix on the lower third');
  // unknown palettes fall back with a warning (the house resolvePalette rule)
  const bad = templates.buildSponsorBlock({ palette: 'no-such-palette' });
  assert.equal(bad.clips[0].cardOpts.palette.id, presets.BRAND_PALETTES[0].id);
  assert.ok(bad.warnings.some(w => /unknown/i.test(w)));
  // no palette -> the lower third keeps the classic pink accent, no card palette key
  const bare = templates.buildSponsorBlock({});
  assert.equal(bare.clips[1].titlePatch.bgColor, '#FF8FC7');
  assert.equal('palette' in bare.clips[0].cardOpts, false);
});

test('the sponsor bundle carries the loudness mixPatch and validates the voice preset', () => {
  const def = templates.buildSponsorBlock({});
  assert.deepEqual(def.mixPatch, { loudnorm: true, voicePreset: 'podcast' }, 'the default finishing patch');
  const punchy = templates.buildSponsorBlock({ voicePreset: 'punchy' });
  assert.deepEqual(punchy.mixPatch, { loudnorm: true, voicePreset: 'punchy' });
  const bogus = templates.buildSponsorBlock({ voicePreset: 'kaboom' });
  assert.deepEqual(bogus.mixPatch, { loudnorm: true, voicePreset: 'podcast' }, 'unknown presets fall back');
  assert.ok(bogus.warnings.some(w => /unknown/i.test(w)), 'and warn');
  // 'none' is accepted as "leave the voice preset alone"? No - the bundle
  // always ships a finishing preset; 'none' just falls back to the default.
  const none = templates.buildSponsorBlock({ voicePreset: 'none' });
  assert.deepEqual(none.mixPatch, { loudnorm: true, voicePreset: 'podcast' });
  // the mirror: SPONSOR_VOICE_PRESETS must equal validate.js VOICE_PRESETS
  assert.deepEqual(templates.SPONSOR_VOICE_PRESETS, [...validate34.VOICE_PRESETS], 'templates.js mirrors validate.js');
});

test('the sponsor bundle clamps junk like every other template', () => {
  const OPTS_JUNK = [
    { duration: -5 },
    { duration: 999 },
    { duration: 'soon' },
    { duration: 0.5 },                       // below the 2.4s bundle floor
    { text: 'x'.repeat(300), subtitle: 'y'.repeat(200), handle: '@'.repeat(90) },
    { start: -3, width: 10, height: 'abc' },
    { text: '   ' }
  ];
  for (const opts of OPTS_JUNK) {
    const plan = templates.buildSponsorBlock(opts);
    assert.ok(Array.isArray(plan.warnings));
    for (const w of plan.warnings) assert.equal(typeof w, 'string');
    assert.equal(plan.clips.length, 2);
    for (const c of plan.clips) {
      assert.ok(c.start >= 0);
      assert.ok(c.duration >= templates.MIN_DURATION - 1e-9 && c.duration <= templates.MAX_DURATION + 1e-9);
    }
    assert.ok(plan.clips[1].start >= plan.clips[0].start);
    assert.ok(plan.total > 0);
    assert.ok(plan.mixPatch && plan.mixPatch.loudnorm === true);
  }
  // the floor: a tiny duration extends to 2.4s with a warning, both halves >= 1.2s
  const tiny = templates.buildSponsorBlock({ duration: 0.5 });
  assert.ok(tiny.warnings.some(w => /2\.4/.test(w)), 'the bundle floor warns');
  assert.ok(round3(tiny.total) >= 2.4 - 1e-9);
  assert.ok(tiny.clips[0].duration >= 1.2 - 1e-9 && tiny.clips[1].duration >= 1.2 - 1e-9);
  // absurd durations clamp to MAX like the rest of the engine
  const huge = templates.buildSponsorBlock({ duration: 500 });
  assert.ok(huge.warnings.some(w => /clamp/i.test(w)));
  // text caps
  const long = templates.buildSponsorBlock({ text: 'y'.repeat(500) });
  assert.ok([...long.clips[0].cardOpts.title].length <= templates.MAX_TITLE_CHARS);
  // negative start clamps to 0
  assert.equal(templates.buildSponsorBlock({ start: -3 }).clips[0].start, 0);
  // blank text falls back to the default headline
  assert.equal(templates.buildSponsorBlock({ text: '   ' }).clips[0].cardOpts.title, 'Paid promotion');
});