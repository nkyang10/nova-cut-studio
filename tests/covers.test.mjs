// tests/covers.test.mjs - Sprint 14A cover engine: size registry, template
// catalogue, per-template x per-size geometry (blocks in-frame, painter
// order, safe-zone respect, no NaN/negative dims), determinism, clamps and
// fallbacks, A/B variant sets, filename slugs and module purity.
// Hermetic: no DOM, no ffmpeg, no file side effects.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const covers = await core('covers');
const presets = await core('presets');

const SIZE_IDS = ['youtube', 'shorts', 'igSquare', 'igPortrait'];
const TEMPLATE_IDS = ['bold-banner', 'face-circle', 'arrow-callout', 'split-compare', 'big-number'];
const TEXT_ROLES = new Set(['headline', 'subtext', 'caption', 'label']);
const HEX6 = /^#[0-9a-fA-F]{6}$/;

// A spread of opts every template must survive: defaults, rich, absurd,
// emoji-heavy, junk types, mirrored variants.
const OPTS_SETS = [
  {},
  { headline: 'My Big Video Title', subtext: 'with details inside', number: '7' },
  { headline: 'x'.repeat(300), subtext: 'y'.repeat(200) },
  { template: 'big-number', headline: '🎉✨🔥💖🌈'.repeat(15), number: 42 },
  { template: 'nope', size: 'nope', palette: 'definitely-not-a-palette', headline: 123, subtext: {}, variant: 'x' },
  { template: 'face-circle', size: 'igPortrait', variant: 1 },
  { template: 'split-compare', size: 'igSquare', before: 'BEFORE 😱', after: 'AFTER ✨' },
  { template: 'big-number', size: 'shorts', number: Number.NaN, caption: 'reasons to watch' },
  { template: 'arrow-callout', size: 'shorts', variant: 3, headline: 'THIS ONE TRICK 🔥' }
];

const sizes = () => SIZE_IDS.map(id => covers.COVER_SIZES[id]);

function assertBlockSane(b, W, H, where) {
  assert.ok(['text', 'rect', 'circle', 'arrow'].includes(b.kind), `${where}: kind`);
  for (const k of ['x', 'y', 'w', 'h']) {
    assert.equal(typeof b[k], 'number', `${where}: ${k} is a number`);
    assert.ok(Number.isFinite(b[k]), `${where}: ${k} finite`);
    assert.ok(b[k] > 0 || (k === 'x' || k === 'y'), `${where}: ${k} positive`);
  }
  assert.ok(b.w > 0 && b.h > 0, `${where}: w/h positive`);
  // inside the frame (rounding slack of 1px)
  assert.ok(b.x - b.w / 2 >= -1, `${where}: left edge in frame`);
  assert.ok(b.x + b.w / 2 <= W + 1, `${where}: right edge in frame`);
  assert.ok(b.y - b.h / 2 >= -1, `${where}: top edge in frame`);
  assert.ok(b.y + b.h / 2 <= H + 1, `${where}: bottom edge in frame`);
  if (b.kind === 'text') {
    assert.ok(typeof b.text === 'string' && b.text.length > 0, `${where}: text non-empty`);
    assert.ok(!b.text.includes('\n'), `${where}: text is a single line`);
    assert.ok(b.fontSize > 0, `${where}: fontSize positive`);
    assert.ok(HEX6.test(b.color), `${where}: color hex`);
    assert.ok(['left', 'center', 'right'].includes(b.align), `${where}: align`);
  } else {
    assert.ok(HEX6.test(b.color), `${where}: color hex`);
  }
  if (b.kind === 'arrow') assert.ok([0, 90, 180, 270].includes(b.rotate), `${where}: arrow rotate`);
}

// ---------- size registry ----------
test('COVER_SIZES registry has the four platform sizes with the right shapes', () => {
  assert.deepEqual(Object.keys(covers.COVER_SIZES).sort(), [...SIZE_IDS].sort());
  const expected = {
    youtube: { width: 1280, height: 720 },
    shorts: { width: 1080, height: 1920 },
    igSquare: { width: 1080, height: 1080 },
    igPortrait: { width: 1080, height: 1350 }
  };
  for (const [id, dims] of Object.entries(expected)) {
    const s = covers.COVER_SIZES[id];
    assert.equal(s.id, id, `${id}: id matches key`);
    assert.equal(typeof s.name, 'string');
    assert.ok(s.name.length > 0, `${id}: name`);
    assert.equal(s.width, dims.width, `${id}: width`);
    assert.equal(s.height, dims.height, `${id}: height`);
  }
  assert.equal(new Set(sizes().map(s => s.id)).size, SIZE_IDS.length, 'ids unique');
});

test('coverSizeById returns clean entries and flags unknown ids', () => {
  for (const id of SIZE_IDS) {
    const r = covers.coverSizeById(id);
    assert.equal(r.unknown, false, `${id}: not unknown`);
    assert.deepEqual(r.size, covers.COVER_SIZES[id], `${id}: registry entry`);
  }
  for (const junk of ['nope', '', null, undefined, 42, 'constructor', '__proto__', {}]) {
    const r = covers.coverSizeById(junk);
    assert.equal(r.unknown, true, `${String(junk)}: flagged unknown`);
    assert.equal(r.size.id, 'youtube', `${String(junk)}: youtube fallback`);
  }
});

// ---------- template catalogue ----------
test('COVER_TEMPLATES lists the five covers with required fields', () => {
  assert.deepEqual(covers.COVER_TEMPLATE_IDS, TEMPLATE_IDS);
  assert.equal(new Set(TEMPLATE_IDS).size, TEMPLATE_IDS.length);
  for (const t of covers.COVER_TEMPLATES) {
    assert.ok(t.id && t.name && t.description, `${t.id}: name + description`);
    assert.equal(typeof t.layout, 'function', `${t.id}: layout`);
    assert.equal(typeof t.zone, 'function', `${t.id}: zone`);
    assert.ok(t.defaults && typeof t.defaults === 'object', `${t.id}: defaults`);
  }
});

// ---------- geometry: every template x every size x opts ----------
test('every template x size builds valid, in-frame, ordered, zoned plans', () => {
  for (const t of covers.COVER_TEMPLATES) {
    for (const size of sizes()) {
      for (const opts of OPTS_SETS) {
        const where = `${t.id}/${size.id}/${JSON.stringify(opts).slice(0, 40)}`;
        const plan = covers.buildCoverPlan({ ...opts, size: size.id, template: t.id });
        assert.equal(plan.template, t.id, `${where}: template honoured`);
        assert.equal(plan.size.id, size.id, `${where}: size honoured`);
        assert.ok(Array.isArray(plan.blocks) && plan.blocks.length >= 1, `${where}: blocks`);
        assert.ok(Array.isArray(plan.warnings), `${where}: warnings array`);
        for (const w of plan.warnings) assert.equal(typeof w, 'string', `${where}: warning strings`);

        const W = size.width, H = size.height;
        // painter order: background rect first, decoration next, text last
        const first = plan.blocks[0];
        assert.equal(first.kind, 'rect', `${where}: first block is the backdrop`);
        assert.equal(first.role, 'background', `${where}: backdrop role`);
        assert.equal(first.w, W, `${where}: backdrop width`);
        assert.equal(first.h, H, `${where}: backdrop height`);
        const firstText = plan.blocks.findIndex(b => b.kind === 'text');
        if (firstText >= 0) {
          const lastShape = plan.blocks.reduce((acc, b, i) => (b.kind !== 'text' ? i : acc), -1);
          assert.ok(firstText > lastShape, `${where}: all text after all shapes`);
        }

        // zone: sane fractions, inner margins, px rect inside the frame
        const zf = t.zone(W, H, { mirror: false });
        assert.ok(zf.x >= 0.05 && zf.y >= 0.05 && zf.x + zf.w <= 0.95 && zf.y + zf.h <= 0.95,
          `${where}: zone keeps >=5% margins`);
        const Z = plan.zone;
        assert.ok(Z.x >= 0 && Z.y >= 0 && Z.x + Z.w <= W && Z.y + Z.h <= H, `${where}: zone px in frame`);

        for (const b of plan.blocks) {
          assertBlockSane(b, W, H, where);
          if (b.kind === 'text') {
            // every text block stays inside the declared safe zone (1px slack)
            assert.ok(b.x - b.w / 2 >= Z.x - 1, `${where}: ${b.role} text left of zone`);
            assert.ok(b.x + b.w / 2 <= Z.x + Z.w + 1, `${where}: ${b.role} text right of zone`);
            assert.ok(b.y - b.h / 2 >= Z.y - 1, `${where}: ${b.role} text above zone`);
            assert.ok(b.y + b.h / 2 <= Z.y + Z.h + 1, `${where}: ${b.role} text below zone`);
          }
        }
        // headline present exactly when the plan carries one (big-number's
        // numeral always plays the headline role)
        const hasHeadline = plan.blocks.some(b => b.kind === 'text' && b.role === 'headline');
        if (t.id === 'big-number') assert.ok(hasHeadline, `${where}: numeral is the headline block`);
        else assert.equal(hasHeadline, plan.headline !== '', `${where}: headline block <=> plan.headline`);
      }
    }
  }
});

test('layout() works standalone with junk frame dims', () => {
  for (const t of covers.COVER_TEMPLATES) {
    const blocks = t.layout({ headline: 'HELLO', subtext: 'there', palette: presets.BRAND_PALETTES[0] }, 'abc', null);
    assert.ok(Array.isArray(blocks) && blocks.length >= 1, `${t.id}: junk dims still lay out`);
    for (const b of blocks) assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && b.w > 0 && b.h > 0, `${t.id}: sane block`);
  }
});

// ---------- determinism ----------
test('buildCoverPlan is deterministic (same opts -> deep-equal plan)', () => {
  for (const t of covers.COVER_TEMPLATES) {
    for (const size of SIZE_IDS) {
      const opts = { template: t.id, size, headline: 'Deterministic Cover 🎬', subtext: 'same same', variant: 1 };
      assert.deepStrictEqual(covers.buildCoverPlan(opts), covers.buildCoverPlan(opts), `${t.id}/${size}`);
    }
  }
});

// ---------- clamps and fallbacks ----------
test('headline is capped at 60 code points (emoji counted as one)', () => {
  const long = covers.buildCoverPlan({ headline: 'a'.repeat(300) });
  assert.ok([...long.headline].length <= covers.MAX_HEADLINE_CHARS, 'cap applied');
  assert.ok(long.warnings.some(w => w.includes('truncated')), 'truncation warning');
  const emoji = covers.buildCoverPlan({ headline: '🎉'.repeat(70) });
  assert.equal([...emoji.headline].length, 60, '70 emoji -> 60 code points');
  assert.ok(emoji.warnings.some(w => w.includes('truncated')), 'emoji truncation warning');
});

test('junk palette falls back to the first brand palette with a warning', () => {
  const plan = covers.buildCoverPlan({ headline: 'x', palette: 'definitely-not-a-palette' });
  assert.ok(plan.warnings.some(w => w.includes('falling back')), 'fallback warning');
  const first = presets.BRAND_PALETTES[0];
  assert.equal(plan.blocks[0].color, first.from, 'backdrop uses default palette');
  assert.ok(plan.blocks.some(b => b.kind === 'text' && b.color === first.ink), 'text uses default ink');
  // custom valid object palette is honoured
  const custom = covers.buildCoverPlan({ headline: 'x', palette: { from: '#111111', to: '#222222', accent: '#333333', ink: '#eeeeee' } });
  assert.equal(custom.warnings.length, 0, 'valid custom palette: no warnings');
  assert.equal(custom.blocks[0].color, '#111111');
  // junk object falls back
  const junkPal = covers.buildCoverPlan({ headline: 'x', palette: { from: 'nope' } });
  assert.ok(junkPal.warnings.some(w => w.includes('falling back')), 'junk object warning');
  assert.equal(junkPal.blocks[0].color, presets.BRAND_PALETTES[0].from);
});

test('unknown template falls back to the first template with a warning', () => {
  const plan = covers.buildCoverPlan({ template: 'nope', headline: 'x' });
  assert.equal(plan.template, TEMPLATE_IDS[0]);
  assert.ok(plan.warnings.some(w => w.includes('nope') && w.includes('unknown')), 'unknown-template warning');
});

test('unknown size falls back to youtube with a warning flag', () => {
  const plan = covers.buildCoverPlan({ template: 'face-circle', size: 'mySpace', headline: 'x' });
  assert.equal(plan.size.id, 'youtube');
  assert.ok(plan.warnings.some(w => w.includes('mySpace') && w.includes('youtube')), 'size fallback warning');
  for (const b of plan.blocks) {
    assert.ok(b.x + b.w / 2 <= 1281 && b.y + b.h / 2 <= 721, 'blocks fit the 1280x720 frame');
  }
});

test('missing headline uses the template default (or skips for optional templates)', () => {
  for (const t of covers.COVER_TEMPLATES) {
    const plan = covers.buildCoverPlan({ template: t.id, size: 'youtube' });
    if (t.defaults.optionalHeadline) {
      assert.equal(plan.headline, '', `${t.id}: optional headline stays empty`);
      assert.ok(!plan.warnings.some(w => w.includes('headline missing')), `${t.id}: no default warning`);
    } else {
      assert.equal(plan.headline, t.defaults.headline, `${t.id}: default headline`);
      assert.ok(plan.warnings.some(w => w.includes('headline missing')), `${t.id}: default warning`);
    }
    assert.ok(plan.blocks.some(b => b.kind === 'text'), `${t.id}: still has text`);
  }
});

test('big-number numerals are repaired, never thrown', () => {
  const cases = [
    [{ number: 42 }, '42', false],
    [{ number: 3.7 }, '3', false],
    [{ number: '100%' }, '100%', false],
    [{ number: Number.NaN }, '10', true],
    [{ number: 'junk!!' }, '10', true],
    [{ number: {} }, '10', true],
    [{ number: 'x'.repeat(50) }, '10', true],
    [{}, '10', false]
  ];
  for (const [opts, expected, wantsWarning] of cases) {
    const plan = covers.buildCoverPlan({ template: 'big-number', size: 'youtube', ...opts });
    const numBlock = plan.blocks.find(b => b.kind === 'text' && b.role === 'headline');
    assert.ok(numBlock, 'numeral block exists');
    assert.equal(numBlock.text, expected, `number ${JSON.stringify(opts)} -> ${expected}`);
    assert.equal(plan.warnings.some(w => w.includes('number')), wantsWarning, `warning for ${JSON.stringify(opts)}`);
  }
});

test('junk inputs never throw and still produce a plan', () => {
  for (const junk of [undefined, null, 'nope', 42, [1, 2, 3], true]) {
    const plan = covers.buildCoverPlan(junk);
    assert.ok(plan && Array.isArray(plan.blocks) && plan.blocks.length >= 1, `junk ${String(junk)}`);
    assert.ok(Array.isArray(plan.warnings));
  }
  const weird = covers.buildCoverPlan({ headline: 123, subtext: {}, number: [], palette: 7, size: 5, template: 9, variant: 'x' });
  assert.equal(weird.template, TEMPLATE_IDS[0]);
  assert.equal(weird.size.id, 'youtube');
  assert.equal(weird.variant, null, 'junk variant ignored');
  assert.ok(weird.warnings.length >= 4, 'warnings for every repair');
});

// ---------- variant sets ----------
test('buildVariantSet: names, count clamping and fully built plans', () => {
  const base = { template: 'face-circle', headline: 'hello world', size: 'youtube', palette: 'candy' };
  const set = covers.buildVariantSet(3, base);
  assert.equal(set.length, 3);
  assert.deepEqual(set.map(v => v.name), ['Cover A', 'Cover B', 'Cover C']);
  for (const v of set) {
    assert.ok(v.plan && Array.isArray(v.plan.blocks) && v.plan.blocks.length >= 1, `${v.name}: plan built`);
    for (const b of v.plan.blocks) assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && b.w > 0 && b.h > 0, `${v.name}: sane block`);
  }
  // clamping
  assert.equal(covers.buildVariantSet(0, base).length, 1, '0 -> 1');
  assert.equal(covers.buildVariantSet(-4, base).length, 1, 'negative -> 1');
  assert.equal(covers.buildVariantSet(9, base).length, 5, '9 -> 5');
  assert.equal(covers.buildVariantSet('abc', base).length, 3, 'junk -> default 3');
  assert.equal(covers.buildVariantSet().length, 3, 'default count 3');
  assert.equal(covers.buildVariantSet(5, base).length, 5);
  assert.deepEqual(covers.buildVariantSet(5, base).map(v => v.name), ['Cover A', 'Cover B', 'Cover C', 'Cover D', 'Cover E']);
});

test('buildVariantSet: distinct, deterministic, rotating palettes and cases', () => {
  const base = { template: 'bold-banner', headline: 'my big idea', size: 'youtube', palette: 'mint' };
  const set = covers.buildVariantSet(5, base);
  // every plan distinct
  for (let i = 0; i < set.length; i++) {
    for (let j = i + 1; j < set.length; j++) {
      assert.notDeepStrictEqual(set[i].plan, set[j].plan, `${set[i].name} != ${set[j].name}`);
    }
  }
  // deterministic
  assert.deepStrictEqual(covers.buildVariantSet(5, base), set);
  // palette rotation from the base palette (mint = index 1)
  const mint = presets.BRAND_PALETTES.findIndex(p => p.id === 'mint');
  set.forEach((v, i) => {
    const want = presets.BRAND_PALETTES[(mint + i) % presets.BRAND_PALETTES.length];
    assert.ok(JSON.stringify(v.plan.blocks).includes(want.from), `${v.name}: palette ${want.id} rotated in`);
  });
  // headline case alternation: even as-is, odd UPPERCASE
  assert.equal(set[0].plan.headline, 'my big idea');
  assert.equal(set[1].plan.headline, 'MY BIG IDEA');
  assert.equal(set[2].plan.headline, 'my big idea');
  // junk base palette still yields a set
  const junkSet = covers.buildVariantSet(2, { template: 'big-number', palette: 'nope' });
  assert.equal(junkSet.length, 2);
  assert.notDeepStrictEqual(junkSet[0].plan, junkSet[1].plan);
});

test('variant index drives mirror side and accent bar position', () => {
  // face-circle: variant 0 face right, variant 1 face left (16:9)
  const a = covers.buildCoverPlan({ template: 'face-circle', size: 'youtube', variant: 0, headline: 'x' });
  const b = covers.buildCoverPlan({ template: 'face-circle', size: 'youtube', variant: 1, headline: 'x' });
  const faceA = a.blocks.find(bl => bl.role === 'face');
  const faceB = b.blocks.find(bl => bl.role === 'face');
  assert.ok(faceA.x > 1280 / 2, 'variant 0: face on the right');
  assert.ok(faceB.x < 1280 / 2, 'variant 1: face mirrored left');
  // bold-banner: variant 0 bar below the headline, variant 1 above
  const c = covers.buildCoverPlan({ template: 'bold-banner', size: 'youtube', variant: 0, headline: 'x' });
  const d = covers.buildCoverPlan({ template: 'bold-banner', size: 'youtube', variant: 1, headline: 'x' });
  const barC = c.blocks.find(bl => bl.role === 'accent');
  const hlC = c.blocks.find(bl => bl.role === 'headline');
  const barD = d.blocks.find(bl => bl.role === 'accent');
  const hlD = d.blocks.find(bl => bl.role === 'headline');
  assert.ok(barC.y > hlC.y, 'variant 0: bar below');
  assert.ok(barD.y < hlD.y, 'variant 1: bar above');
});

// ---------- filename slugs ----------
test('coverFileName slugs safely like cardFileName', () => {
  const plan = covers.buildCoverPlan({ headline: 'My Great Cover! 🎉', size: 'youtube' });
  const name = covers.coverFileName(plan, 'youtube');
  assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/, 'slug-safe');
  assert.ok(name.includes('cover-youtube'), `size suffix: ${name}`);
  assert.ok(name.length <= 60, 'bounded length');
  // emoji-only headline -> 'cover' fallback base
  const emojiPlan = covers.buildCoverPlan({ headline: '🎉🎉🎉', size: 'shorts' });
  assert.match(covers.coverFileName(emojiPlan, 'shorts'), /^[a-z0-9]+(-[a-z0-9]+)*$/);
  // junk size id -> slug fallback, still safe
  assert.match(covers.coverFileName(plan, 'My Space!!'), /^[a-z0-9]+(-[a-z0-9]+)*$/);
  // missing sizeId falls back to the plan's size
  assert.ok(covers.coverFileName(plan).endsWith('-youtube'));
  // no path separators / uppercase / whitespace ever
  for (const junk of ['a b/c\\d', 'UPPER', 'tab\tname', '##$$']) {
    const p = covers.buildCoverPlan({ headline: junk, size: 'igSquare' });
    assert.match(covers.coverFileName(p, 'igSquare'), /^[a-z0-9]+(-[a-z0-9]+)*$/);
  }
});

// ---------- module purity ----------
test('covers.js is pure: imports presets.js only, no DOM globals', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'covers.js'), 'utf8');
  const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(imports, ['./presets.js'], 'only presets.js imported');
  assert.ok(!/\bdocument\b|\bwindow\b|\brequire\(/.test(src), 'no DOM/require usage');
});

// ---------- Sprint 14B GUI helpers (appended to covers.js, still pure) ----------

test('coverFieldsForTemplate maps every template to the fields its layout reads', () => {
  const want = {
    'bold-banner': { headline: true, subtext: true, number: false, beforeAfter: false, caption: false },
    'face-circle': { headline: true, subtext: true, number: false, beforeAfter: false, caption: false },
    'arrow-callout': { headline: true, subtext: true, number: false, beforeAfter: false, caption: false },
    'split-compare': { headline: true, subtext: false, number: false, beforeAfter: true, caption: false },
    'big-number': { headline: false, subtext: false, number: true, beforeAfter: false, caption: true }
  };
  for (const id of TEMPLATE_IDS) {
    assert.deepStrictEqual(covers.coverFieldsForTemplate(id), want[id], id);
  }
  // fresh object every call (callers may mutate the result)
  const f = covers.coverFieldsForTemplate('bold-banner');
  f.headline = false;
  assert.equal(covers.coverFieldsForTemplate('bold-banner').headline, true);
  // junk ids degrade to all-false, same shape
  const junk = covers.coverFieldsForTemplate('nope');
  assert.deepEqual(Object.keys(junk).sort(), ['beforeAfter', 'caption', 'headline', 'number', 'subtext']);
  for (const v of Object.values(junk)) assert.equal(v, false);
  assert.deepStrictEqual(covers.coverFieldsForTemplate(null), junk);
  assert.deepStrictEqual(covers.coverFieldsForTemplate(42), junk);
  assert.deepStrictEqual(covers.coverFieldsForTemplate(undefined), junk);
});

test('field visibility agrees with what buildCoverPlan actually renders', () => {
  // big-number: the number field renders the giant numeral, the caption field
  // renders its caption line - and the fields the map hides stay out
  const bn = covers.buildCoverPlan({ template: 'big-number', number: '7', caption: 'reasons' });
  const bnTexts = bn.blocks.filter(b => b.kind === 'text').map(b => b.text);
  assert.ok(bnTexts.includes('7'), 'numeral block present');
  assert.ok(bnTexts.includes('reasons'), 'caption block present');
  // split-compare: before/after labels render as label blocks
  const sc = covers.buildCoverPlan({ template: 'split-compare', before: 'RAW', after: 'graded' });
  const scTexts = sc.blocks.filter(b => b.kind === 'text').map(b => b.text);
  assert.ok(scTexts.includes('RAW') && scTexts.includes('graded'), 'panel labels present');
  // headline-bearing templates render a headline block from the field
  for (const id of ['bold-banner', 'face-circle', 'arrow-callout']) {
    const plan = covers.buildCoverPlan({ template: id, headline: 'XYZ', subtext: 'sub' });
    const roles = new Set(plan.blocks.filter(b => b.kind === 'text').map(b => b.role));
    assert.ok(roles.has('headline') && roles.has('subtext'), `${id}: headline + subtext blocks`);
  }
});

test('coverPreviewFit letterboxes a plan into a canvas box', () => {
  // 1280x720 into 800x380 (box wider than the plan): height-bound, x-centred
  const f1 = covers.coverPreviewFit(1280, 720, 800, 380);
  assert.ok(Math.abs(f1.scale - 380 / 720) < 1e-9, 'height-bound scale');
  assert.ok(Math.abs(f1.dx - (800 - 1280 * f1.scale) / 2) < 1e-9, 'x centred');
  assert.ok(f1.dx > 0, 'side margins exist');
  assert.ok(Math.abs(f1.dy) < 1e-9, 'no y offset');
  // 1080x1920 into 60x380 (box narrower than the plan): width-bound, y-centred
  const f2 = covers.coverPreviewFit(1080, 1920, 60, 380);
  assert.ok(Math.abs(f2.scale - 60 / 1080) < 1e-9, 'width-bound scale');
  assert.ok(Math.abs(f2.dy - (380 - 1920 * f2.scale) / 2) < 1e-9, 'y centred');
  assert.ok(f2.dy > 0, 'top/bottom margins exist');
  assert.ok(Math.abs(f2.dx) < 1e-9, 'no x offset');
  // uniform fit -> scale = both ratios, no offsets
  const f3 = covers.coverPreviewFit(100, 50, 300, 150);
  assert.equal(f3.scale, 3);
  assert.equal(f3.dx, 0);
  assert.equal(f3.dy, 0);
  // junk -> scale 0 (callers skip painting), never throws
  for (const args of [[0, 10, 100, 100], [10, NaN, 100, 100], ['x', 10, 100, 100],
                      [10, 10, -5, 100], [10, 10, 100, Infinity], [null, 10, 100, 100]]) {
    const f = covers.coverPreviewFit(...args);
    assert.deepStrictEqual(f, { scale: 0, dx: 0, dy: 0 }, `junk args ${JSON.stringify(args)}`);
  }
  // deterministic
  assert.deepStrictEqual(covers.coverPreviewFit(1280, 720, 800, 380), f1);
});

test('coverImageCrop cover-crops a source into a dest box', () => {
  // 16:9 source into a square dest: crop the sides, keep full height
  const c1 = covers.coverImageCrop(1600, 900, 100, 100);
  assert.ok(Math.abs(c1.sw - 900) < 1e-9 && Math.abs(c1.sh - 900) < 1e-9, 'square crop');
  assert.ok(Math.abs(c1.sx - 350) < 1e-9, 'x centred');
  assert.equal(c1.sy, 0, 'no y crop');
  // 9:16 source into a square dest: crop top/bottom, keep full width
  const c2 = covers.coverImageCrop(1080, 1920, 100, 100);
  assert.equal(c2.sw, 1080, 'full width kept');
  assert.ok(Math.abs(c2.sh - 1080) < 1e-9, 'uniform scale');
  assert.ok(Math.abs(c2.sy - (1920 - 1080) / 2) < 1e-9, 'y centred');
  assert.equal(c2.sx, 0);
  // exact aspect -> the full source, no crop
  const c3 = covers.coverImageCrop(800, 450, 160, 90);
  assert.equal(c3.sx, 0); assert.equal(c3.sy, 0);
  assert.equal(c3.sw, 800); assert.equal(c3.sh, 450);
  // junk -> zero rect (callers skip the draw), never throws
  for (const args of [[0, 100, 50, 50], [100, NaN, 50, 50], ['a', 100, 50, 50],
                      [100, 100, -1, 50], [100, 100, 50, 0]]) {
    assert.deepStrictEqual(covers.coverImageCrop(...args), { sx: 0, sy: 0, sw: 0, sh: 0 },
      `junk args ${JSON.stringify(args)}`);
  }
});

test('coverWithFrame: face templates get a circular face image, others a background', () => {
  const src = 'data:image/png;base64,AAAA';
  // face-circle: image fills the face circle, inserted after the placeholder
  // rings and before the text; every other block survives unchanged
  const face = covers.buildCoverPlan({ template: 'face-circle', size: 'youtube', headline: 'ME' });
  const out = covers.coverWithFrame(face, src);
  assert.notStrictEqual(out, face, 'returns a new plan');
  assert.notStrictEqual(out.blocks, face.blocks, 'with fresh blocks');
  assert.deepStrictEqual(face.blocks, covers.buildCoverPlan({ template: 'face-circle', size: 'youtube', headline: 'ME' }).blocks,
    'input plan untouched');
  const imgs = out.blocks.filter(b => b.kind === 'image');
  assert.equal(imgs.length, 1, 'exactly one image block');
  const img = imgs[0];
  assert.equal(img.role, 'face');
  assert.equal(img.clip, 'circle');
  assert.equal(img.src, src);
  const faceCircle = face.blocks.find(b => b.kind === 'circle' && b.role === 'face');
  assert.equal(img.x, faceCircle.x);
  assert.equal(img.y, faceCircle.y);
  assert.equal(img.w, faceCircle.w);
  assert.equal(img.h, faceCircle.h);
  const imgIdx = out.blocks.indexOf(img);
  assert.ok(imgIdx > out.blocks.findIndex(b => b.kind === 'circle' && b.role === 'face'),
    'image paints over the face ring');
  assert.ok(imgIdx < out.blocks.findIndex(b => b.kind === 'text'), 'image stays under the text');
  assert.deepStrictEqual(out.blocks.filter(b => b.kind !== 'image'), face.blocks,
    'non-image blocks unchanged');
  // arrow-callout behaves the same (it shares the face geometry)
  const arrow = covers.buildCoverPlan({ template: 'arrow-callout', size: 'igPortrait', headline: 'HEY' });
  const arrowOut = covers.coverWithFrame(arrow, src);
  assert.equal(arrowOut.blocks.filter(b => b.kind === 'image').length, 1);
  assert.equal(arrowOut.blocks.find(b => b.kind === 'image').clip, 'circle');
  // no-face templates (bold-banner): the frame replaces the palette backdrop
  const bb = covers.buildCoverPlan({ template: 'bold-banner', size: 'youtube', headline: 'HI' });
  const out2 = covers.coverWithFrame(bb, src);
  assert.equal(out2.blocks[0].kind, 'image', 'image first in painter order');
  assert.equal(out2.blocks[0].role, 'background');
  assert.equal(out2.blocks[0].clip, 'rect');
  assert.equal(out2.blocks[0].w, 1280);
  assert.equal(out2.blocks[0].h, 720);
  assert.ok(!out2.blocks.some(b => b.role === 'background' && b.kind === 'rect'),
    'palette background rect dropped');
  assert.deepStrictEqual(out2.blocks.slice(1), bb.blocks.filter(b => b.role !== 'background'),
    'everything else kept in order');
  // junk dataUrl -> the plan comes back deep-equal, no image layer
  for (const junk of [null, '', 123, {}, 'http://nope', 'data:text/plain,hi', 'file:///x.png']) {
    assert.deepStrictEqual(covers.coverWithFrame(bb, junk), bb, `junk dataUrl ${String(junk)}`);
  }
  // junk plans -> returned as-is, never thrown
  assert.equal(covers.coverWithFrame(null, src), null);
  assert.equal(covers.coverWithFrame(undefined, src), undefined);
  assert.deepStrictEqual(covers.coverWithFrame({ foo: 1 }, src), { foo: 1 });
  assert.deepStrictEqual(covers.coverWithFrame({ blocks: 'nope' }, src), { blocks: 'nope' });
  // face template without a usable size still gets the face image (geometry
  // comes from the circle block, not the size) - and never throws
  const noSize = covers.coverWithFrame({ blocks: [{ kind: 'circle', role: 'face', x: 10, y: 10, w: 8, h: 8 }] }, src);
  assert.equal(noSize.blocks.filter(b => b.kind === 'image').length, 1);
});

test('coverVariantFileName gives collision-free slug-safe export names', () => {
  const base = { template: 'bold-banner', size: 'youtube', headline: 'My Big Idea' };
  const set = covers.buildVariantSet(3, base);
  const names = set.map(v => covers.coverVariantFileName(v, 'youtube'));
  assert.deepEqual(names, ['my-big-idea-cover-youtube-a', 'my-big-idea-cover-youtube-b', 'my-big-idea-cover-youtube-c']);
  for (const n of names) assert.match(n, /^[a-z0-9]+(-[a-z0-9]+)*$/, 'slug-safe');
  // explicit sizeId wins over the plan size
  assert.ok(covers.coverVariantFileName(set[0], 'igSquare').endsWith('-cover-igsquare-a'));
  // junk entry / letterless name -> the plain coverFileName fallback, still safe
  assert.equal(covers.coverVariantFileName(null, null), 'cover-cover-youtube');
  assert.equal(covers.coverVariantFileName(null, null), covers.coverFileName(null, null),
    'junk degrades to the plain coverFileName');
  assert.equal(covers.coverVariantFileName({ name: 'no letter', plan: set[0].plan }, 'youtube'),
    'my-big-idea-cover-youtube');
  assert.match(covers.coverVariantFileName({ name: '??', plan: null }, 'shorts'), /^[a-z0-9]+(-[a-z0-9]+)*$/);
});

// ---------- Sprint 23A context previews (appended to covers.js, still pure) ----------

const CONTEXT_IDS = ['youtubeFeed', 'youtubeSidebar', 'youtubeSearch', 'igGrid', 'reelsGrid'];
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function assertRectSane(r, where) {
  for (const k of ['x', 'y', 'w', 'h']) {
    assert.equal(typeof r[k], 'number', `${where}: ${k} is a number`);
    assert.ok(Number.isFinite(r[k]), `${where}: ${k} finite`);
    assert.ok(r[k] >= 0, `${where}: ${k} non-negative`);
  }
  assert.ok(r.w > 0 && r.h > 0, `${where}: w/h positive`);
  assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y) && Number.isInteger(r.w) && Number.isInteger(r.h),
    `${where}: whole canvas px`);
}

// ---------- registry ----------
test('COVER_CONTEXTS registry: five contexts with pure geometry', () => {
  assert.deepEqual(covers.COVER_CONTEXT_IDS, CONTEXT_IDS);
  for (const id of CONTEXT_IDS) {
    const c = covers.COVER_CONTEXTS[id];
    assert.equal(c.id, id, `${id}: id matches key`);
    assert.equal(typeof c.name, 'string');
    assert.ok(c.name.length > 0, `${id}: name`);
    assert.ok(c.width > 0 && c.height > 0, `${id}: logical canvas`);
    assertRectSane(c.thumb, `${id}: thumb`);
    assert.ok(c.thumb.x + c.thumb.w <= c.width && c.thumb.y + c.thumb.h <= c.height,
      `${id}: thumb inside the logical frame`);
    for (const t of c.textLines) {
      assertRectSane(t, `${id}: textLine`);
      assert.ok(t.x + t.w <= c.width && t.y + t.h <= c.height, `${id}: textLine inside frame`);
    }
    // text lines are ordered top-to-bottom in one column
    for (let i = 1; i < c.textLines.length; i++) {
      assert.ok(c.textLines[i].y >= c.textLines[i - 1].y, `${id}: textLines ordered`);
    }
    assert.ok(['full', 'square-center', 'portrait-9-16-center'].includes(c.crop), `${id}: crop rule`);
    if (id === 'igGrid' || id === 'reelsGrid') {
      assert.ok(c.grid && c.grid.cols > 0 && c.grid.rows > 0, `${id}: grid info`);
    } else {
      assert.equal(c.grid, null, `${id}: no grid`);
    }
  }
  // 16:9 thumb aspects for the three YouTube contexts, 9:16 for Reels cells
  for (const id of ['youtubeFeed', 'youtubeSidebar', 'youtubeSearch']) {
    const t = covers.COVER_CONTEXTS[id].thumb;
    assert.ok(Math.abs(t.w / t.h - 16 / 9) < 0.01, `${id}: 16:9 thumb`);
  }
  const rc = covers.COVER_CONTEXTS.reelsGrid.grid.cell;
  assert.ok(Math.abs(rc.w / rc.h - 9 / 16) < 1e-9, 'reelsGrid cell is 9:16');
  const ig = covers.COVER_CONTEXTS.igGrid.grid.cell;
  assert.equal(ig.w, ig.h, 'igGrid cell is square');
});

// ---------- coverContextFrame ----------
test('coverContextFrame scales the registry geometry (2x default convention)', () => {
  for (const id of CONTEXT_IDS) {
    const c = covers.COVER_CONTEXTS[id];
    const f = covers.coverContextFrame(id);
    assert.equal(f.context, id, `${id}: resolved id`);
    assert.deepEqual(f.warnings, [], `${id}: no warnings for known contexts`);
    assert.deepEqual(f.frame, { w: c.width * 2, h: c.height * 2 }, `${id}: 2x frame`);
    assert.deepEqual(f.thumb, {
      x: c.thumb.x * 2, y: c.thumb.y * 2, w: c.thumb.w * 2, h: c.thumb.h * 2
    }, `${id}: 2x thumb`);
    assert.equal(f.textLines.length, c.textLines.length, `${id}: textLines carried`);
    f.textLines.forEach((t, i) => assert.deepEqual(t, {
      x: c.textLines[i].x * 2, y: c.textLines[i].y * 2, w: c.textLines[i].w * 2, h: c.textLines[i].h * 2
    }, `${id}: textLine ${i} scaled`));
    // scale 1 == logical geometry
    const f1 = covers.coverContextFrame(id, 1);
    assert.deepEqual(f1.frame, { w: c.width, h: c.height }, `${id}: scale 1 frame`);
    assert.deepEqual(f1.thumb, c.thumb, `${id}: scale 1 thumb`);
  }
});

test('coverContextFrame geometry stays sane at every scale', () => {
  for (const id of CONTEXT_IDS) {
    for (const scale of [0.25, 0.5, 1, 2, 3, 4, 8]) {
      const f = covers.coverContextFrame(id, scale);
      const where = `${id}@${scale}`;
      assert.ok(f.frame.w > 0 && f.frame.h > 0, `${where}: frame`);
      assertRectSane(f.thumb, `${where}: thumb`);
      assert.ok(f.thumb.x >= 0 && f.thumb.y >= 0
        && f.thumb.x + f.thumb.w <= f.frame.w
        && f.thumb.y + f.thumb.h <= f.frame.h, `${where}: thumb in frame`);
      let prevY = -1;
      for (const t of f.textLines) {
        assertRectSane(t, `${where}: textLine`);
        assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= f.frame.w && t.y + t.h <= f.frame.h,
          `${where}: textLine in frame`);
        assert.ok(t.y >= prevY, `${where}: textLines ordered`);
        prevY = t.y;
      }
    }
  }
});

test('coverContextFrame repairs junk scales and clamps the range', () => {
  const def = covers.coverContextFrame('youtubeFeed');
  for (const junk of [NaN, Infinity, -3, 0, 'abc', {}, [], true, null, undefined, '']) {
    const f = covers.coverContextFrame('youtubeFeed', junk);
    assert.deepEqual(f.frame, def.frame, `junk scale ${String(junk)} -> default 2x`);
  }
  // null/''/absent are silent repairs; visible junk warns
  assert.deepEqual(covers.coverContextFrame('youtubeFeed', null).warnings, []);
  assert.deepEqual(covers.coverContextFrame('youtubeFeed').warnings, []);
  assert.ok(covers.coverContextFrame('youtubeFeed', 'abc').warnings.some(w => w.includes('scale')));
  assert.ok(covers.coverContextFrame('youtubeFeed', -3).warnings.some(w => w.includes('scale')));
  // out-of-range clamping (with a warning)
  const big = covers.coverContextFrame('youtubeFeed', 100);
  assert.ok(big.warnings.some(w => w.includes('clamped')), 'clamp warning');
  assert.deepEqual(big.frame, { w: covers.COVER_CONTEXTS.youtubeFeed.width * 8, h: covers.COVER_CONTEXTS.youtubeFeed.height * 8 });
  const small = covers.coverContextFrame('youtubeFeed', 0.01);
  assert.ok(small.warnings.some(w => w.includes('clamped')), 'low clamp warning');
  assert.deepEqual(small.frame, { w: covers.COVER_CONTEXTS.youtubeFeed.width * 0.25, h: covers.COVER_CONTEXTS.youtubeFeed.height * 0.25 });
  // valid in-range scales are honoured silently
  assert.deepEqual(covers.coverContextFrame('youtubeFeed', 3).warnings, []);
});

test('coverContextFrame falls back to youtubeFeed for unknown contexts', () => {
  const feed = covers.coverContextFrame('youtubeFeed');
  for (const junk of ['nope', 'igGridy', 42, {}, 'constructor', '__proto__', true]) {
    const f = covers.coverContextFrame(junk);
    assert.equal(f.context, 'youtubeFeed', `${String(junk)}: fallback id`);
    assert.deepEqual(f.frame, feed.frame, `${String(junk)}: fallback geometry`);
    assert.ok(f.warnings.some(w => w.includes('unknown') && w.includes('youtubeFeed')),
      `${String(junk)}: warning`);
  }
  // absent / empty ids fall back silently (buildCoverPlan convention)
  assert.equal(covers.coverContextFrame().context, 'youtubeFeed');
  assert.deepEqual(covers.coverContextFrame().warnings, []);
  assert.deepEqual(covers.coverContextFrame('').warnings, []);
});

// ---------- coverThumbRect (crop rules) ----------
test('coverThumbRect: 16:9 contexts sample the full plan', () => {
  const plan = covers.buildCoverPlan({ size: 'youtube', headline: 'x' });
  for (const id of ['youtubeFeed', 'youtubeSidebar', 'youtubeSearch']) {
    const r = covers.coverThumbRect(plan, id);
    assert.equal(r.context, id);
    assert.equal(r.crop, 'full');
    assert.deepEqual(r.source, { x: 0, y: 0, w: 1280, h: 720 }, `${id}: full 1280x720`);
    assert.deepEqual(r.warnings, []);
  }
});

test('coverThumbRect: igGrid square-crops, reelsGrid 9:16-crops (centre)', () => {
  // 16:9 plan -> igGrid: centred square 720x720 (sides cropped)
  const yt = covers.buildCoverPlan({ size: 'youtube', headline: 'x' });
  const sq = covers.coverThumbRect(yt, 'igGrid');
  assert.equal(sq.crop, 'square-center');
  assert.ok(Math.abs(sq.source.w - 720) < 1e-9 && Math.abs(sq.source.h - 720) < 1e-9, 'square side = min(W,H)');
  assert.ok(Math.abs(sq.source.x - 280) < 1e-9, 'x centred');
  assert.equal(sq.source.y, 0, 'no y crop');
  // 16:9 plan -> reelsGrid: centred 9:16 strip 405x720
  const rl = covers.coverThumbRect(yt, 'reelsGrid');
  assert.equal(rl.crop, 'portrait-9-16-center');
  assert.ok(Math.abs(rl.source.w - 405) < 1e-9, 'w = H * 9/16');
  assert.equal(rl.source.h, 720, 'full height');
  assert.ok(Math.abs(rl.source.x - 437.5) < 1e-9, 'x centred');
  assert.equal(rl.source.y, 0);
  // 9:16 plan -> igGrid: centred 1080 square (top/bottom cropped)
  const shorts = covers.buildCoverPlan({ size: 'shorts', headline: 'x' });
  const sq2 = covers.coverThumbRect(shorts, 'igGrid');
  assert.ok(Math.abs(sq2.source.w - 1080) < 1e-9 && Math.abs(sq2.source.h - 1080) < 1e-9);
  assert.equal(sq2.source.x, 0);
  assert.ok(Math.abs(sq2.source.y - 420) < 1e-9, 'y centred');
  // 9:16 plan -> reelsGrid: exact aspect -> no crop
  const rl2 = covers.coverThumbRect(shorts, 'reelsGrid');
  assert.deepEqual(rl2.source, { x: 0, y: 0, w: 1080, h: 1920 }, 'exact 9:16 -> full');
  // square plan -> reelsGrid: 607.5-wide centred strip
  const square = covers.buildCoverPlan({ size: 'igSquare', headline: 'x' });
  const rl3 = covers.coverThumbRect(square, 'reelsGrid');
  assert.ok(Math.abs(rl3.source.w - 607.5) < 1e-9 && Math.abs(rl3.source.x - 236.25) < 1e-9);
  assert.equal(rl3.source.h, 1080, 'full height of the square');
  // square plan -> igGrid: exact aspect -> full
  assert.deepEqual(covers.coverThumbRect(square, 'igGrid').source, { x: 0, y: 0, w: 1080, h: 1080 });
});

test('coverThumbRect accepts built plans OR buildCoverPlan opts', () => {
  const built = covers.buildCoverPlan({ size: 'shorts', headline: 'x' });
  const fromOpts = covers.coverThumbRect({ size: 'shorts' }, 'igGrid');
  assert.deepEqual(fromOpts.source, covers.coverThumbRect(built, 'igGrid').source, 'same math');
  // junk plan -> youtube dims, silent
  for (const junk of [null, undefined, 42, 'nope', {}]) {
    const r = covers.coverThumbRect(junk, 'youtubeFeed');
    assert.deepEqual(r.source, { x: 0, y: 0, w: 1280, h: 720 }, `junk ${String(junk)}`);
  }
  // junk size id in opts -> youtube fallback + warning (buildCoverPlan convention)
  const junkSize = covers.coverThumbRect({ size: 'mySpace' }, 'youtubeFeed');
  assert.deepEqual(junkSize.source, { x: 0, y: 0, w: 1280, h: 720 });
  assert.ok(junkSize.warnings.some(w => w.includes('mySpace') && w.includes('youtube')));
  // unknown context -> youtubeFeed behaviour + warning
  const unk = covers.coverThumbRect(built, 'nope');
  assert.equal(unk.context, 'youtubeFeed');
  assert.equal(unk.crop, 'full');
  assert.ok(unk.warnings.some(w => w.includes('unknown')));
});

// ---------- contextPackNames ----------
test('contextPackNames: "{slug}-cover-{variant}-{context}" slug-safe per context', () => {
  const base = { template: 'bold-banner', size: 'youtube', headline: 'My Big Idea!' };
  const set = covers.buildVariantSet(3, base);
  for (const id of CONTEXT_IDS) {
    const names = covers.contextPackNames(set, id);
    assert.equal(names.length, 3, `${id}: one name per variant`);
    const ctxSlug = id.toLowerCase();
    assert.deepEqual(names, [
      `my-big-idea-cover-a-${ctxSlug}`,
      `my-big-idea-cover-b-${ctxSlug}`,
      `my-big-idea-cover-c-${ctxSlug}`
    ], `${id}: format`);
    for (const n of names) assert.match(n, SLUG_RE, `${id}: slug-safe`);
  }
  // deterministic
  assert.deepEqual(covers.contextPackNames(set, 'youtubeFeed'), covers.contextPackNames(set, 'youtubeFeed'));
});

test('contextPackNames: letter fallbacks, junk sets and emoji bases', () => {
  const set = covers.buildVariantSet(3, { headline: 'My Big Idea' });
  // single entry object is accepted
  assert.deepEqual(covers.contextPackNames(set[1], 'igGrid'), ['my-big-idea-cover-b-iggrid']);
  // letterless entry name -> positional letter (A..E convention)
  assert.deepEqual(
    covers.contextPackNames([{ name: 'no letter', plan: set[0].plan }], 'youtubeSearch'),
    ['my-big-idea-cover-a-youtubesearch']);
  // emoji-only headline -> 'cover' base (coverFileName convention)
  const emojiSet = covers.buildVariantSet(2, { headline: '🎉🎉' });
  assert.deepEqual(covers.contextPackNames(emojiSet, 'reelsGrid'),
    ['cover-cover-a-reelsgrid', 'cover-cover-b-reelsgrid']);
  // unknown context -> youtubeFeed suffix
  assert.deepEqual(covers.contextPackNames(set, 'nope'), covers.contextPackNames(set, 'youtubeFeed'));
  // junk sets degrade to an empty array, never thrown
  for (const junk of [null, undefined, 'Cover Set', 42, true, {}]) {
    assert.deepEqual(covers.contextPackNames(junk, 'youtubeFeed'), [], `junk ${String(junk)}`);
  }
  assert.deepEqual(covers.contextPackNames(), []);
  // junk entries inside an array still yield safe names
  const junkEntries = covers.contextPackNames([null, {}, { plan: null, name: 'Cover C' }], 'youtubeFeed');
  assert.equal(junkEntries.length, 3);
  for (const n of junkEntries) assert.match(n, SLUG_RE);
  assert.deepEqual(junkEntries, ['cover-cover-a-youtubefeed', 'cover-cover-b-youtubefeed', 'cover-cover-c-youtubefeed']);
});

// ---------- determinism + purity re-check ----------
test('context helpers are deterministic and never mutate their inputs', () => {
  const plan = covers.buildCoverPlan({ size: 'youtube', headline: 'Deterministic Cover 🎬', variant: 1 });
  const planCopy = JSON.parse(JSON.stringify(plan));
  const set = covers.buildVariantSet(3, { headline: 'Deterministic Cover' });
  const setCopy = JSON.parse(JSON.stringify(set));
  for (const id of CONTEXT_IDS) {
    assert.deepStrictEqual(covers.coverContextFrame(id, 2), covers.coverContextFrame(id, 2), `${id}: frame`);
    assert.deepStrictEqual(covers.coverThumbRect(plan, id), covers.coverThumbRect(plan, id), `${id}: thumbRect`);
    assert.deepStrictEqual(covers.contextPackNames(set, id), covers.contextPackNames(set, id), `${id}: packNames`);
  }
  assert.deepStrictEqual(plan, planCopy, 'plan untouched');
  assert.deepStrictEqual(set, setCopy, 'variant set untouched');
  // fresh objects every call (callers may mutate the result)
  const f = covers.coverContextFrame('youtubeFeed');
  f.thumb.w = 1;
  assert.notEqual(covers.coverContextFrame('youtubeFeed').thumb.w, 1);
});

test('covers.js stays pure after the Sprint 23A append', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'covers.js'), 'utf8');
  const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(imports, ['./presets.js'], 'only presets.js imported');
  assert.ok(!/\bdocument\b|\bwindow\b|\brequire\(/.test(src), 'no DOM/require usage');
  assert.ok(!/from\s+['"]node:/.test(src), 'no node: imports');
  // the new surface is exported
  for (const name of ['COVER_CONTEXTS', 'COVER_CONTEXT_IDS', 'coverContextFrame', 'coverThumbRect', 'contextPackNames']) {
    assert.ok(name in covers, `export ${name}`);
  }
});

// ---------- Sprint 23B context-preview GUI helpers (appended to covers.js, still pure) ----------

const MOCKUP_STEP_VOCAB = new Set(['backdrop', 'grid-neighbors', 'cover', 'thumb-outline', 'text-bars']);

test('coverGridCells tiles the grid contexts from the thumb anchor (highlight cell == thumb)', () => {
  // every scale that keeps the registry geometry whole-px
  for (const scale of [0.5, 1, 2, 3, 4]) {
    // igGrid: 3x3, centre highlighted
    const ig = covers.coverGridCells('igGrid', scale);
    assert.equal(ig.context, 'igGrid');
    assert.deepEqual(ig.warnings, [], `igGrid@${scale}: no warnings`);
    assert.equal(ig.cells.length, 9, `igGrid@${scale}: 3x3 cells`);
    const igThumb = covers.coverContextFrame('igGrid', scale).thumb;
    assert.deepEqual(ig.cells[4], { ...igThumb, highlight: true }, `igGrid@${scale}: centre cell == thumb`);
    assert.equal(ig.cells.filter(c => c.highlight).length, 1, 'exactly one highlight');
    // row-major tiling: uniform stride (cell 96 + gap 4), first cell up-left of the thumb
    const stride = 100 * scale;
    assert.equal(ig.cells[0].x, igThumb.x - stride, `igGrid@${scale}: origin x`);
    assert.equal(ig.cells[0].y, igThumb.y - stride, `igGrid@${scale}: origin y`);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cell = ig.cells[r * 3 + c];
        assert.equal(cell.w, 96 * scale, `igGrid@${scale}: cell ${r},${c} w`);
        assert.equal(cell.h, 96 * scale, `igGrid@${scale}: cell ${r},${c} h`);
        if (c > 0) assert.equal(cell.x - ig.cells[r * 3 + c - 1].x, stride, `igGrid@${scale}: x stride`);
        if (r > 0) assert.equal(cell.y - ig.cells[(r - 1) * 3 + c].y, stride, `igGrid@${scale}: y stride`);
      }
    }
    // reelsGrid: 2x2, first (top-left) highlighted
    const rl = covers.coverGridCells('reelsGrid', scale);
    assert.equal(rl.context, 'reelsGrid');
    assert.equal(rl.cells.length, 4, `reelsGrid@${scale}: 2x2 cells`);
    const rlThumb = covers.coverContextFrame('reelsGrid', scale).thumb;
    assert.deepEqual(rl.cells[0], { ...rlThumb, highlight: true }, `reelsGrid@${scale}: first cell == thumb`);
    assert.equal(rl.cells.filter(c => c.highlight).length, 1);
    // cell 90x160 + gap 4 -> strides 94 / 164
    assert.equal(rl.cells[1].x - rl.cells[0].x, 94 * scale, `reelsGrid@${scale}: x stride`);
    assert.equal(rl.cells[2].y - rl.cells[0].y, 164 * scale, `reelsGrid@${scale}: y stride`);
    assert.equal(rl.cells[3].x - rl.cells[2].x, 94 * scale);
    assert.equal(rl.cells[3].y - rl.cells[1].y, 164 * scale);
    // non-grid contexts carry no cells
    for (const id of ['youtubeFeed', 'youtubeSidebar', 'youtubeSearch']) {
      const r = covers.coverGridCells(id, scale);
      assert.equal(r.context, id);
      assert.deepEqual(r.cells, [], `${id}: no grid cells`);
    }
  }
});

test('coverGridCells repairs junk scales and unknown contexts like coverContextFrame', () => {
  const def = covers.coverGridCells('igGrid');
  for (const junk of [NaN, Infinity, -3, 0, 'abc', {}, [], true, null, undefined, '']) {
    const g = covers.coverGridCells('igGrid', junk);
    assert.deepEqual(g.cells, def.cells, `junk scale ${String(junk)} -> default 2x`);
  }
  // null/''/absent are silent repairs; visible junk warns
  assert.deepEqual(covers.coverGridCells('igGrid', null).warnings, []);
  assert.deepEqual(covers.coverGridCells('igGrid').warnings, []);
  assert.ok(covers.coverGridCells('igGrid', 'abc').warnings.some(w => w.includes('scale')));
  assert.ok(covers.coverGridCells('igGrid', -3).warnings.some(w => w.includes('scale')));
  // out-of-range clamping (with a warning)
  const big = covers.coverGridCells('igGrid', 100);
  assert.ok(big.warnings.some(w => w.includes('clamped')), 'clamp warning');
  assert.equal(big.cells[0].w, 96 * 8, 'clamped to the 8x max');
  // unknown context -> youtubeFeed fallback (no grid -> empty) + warning
  for (const junk of ['nope', 42, 'constructor', '__proto__', true]) {
    const g = covers.coverGridCells(junk);
    assert.equal(g.context, 'youtubeFeed', `${String(junk)}: fallback id`);
    assert.deepEqual(g.cells, [], `${String(junk)}: fallback geometry`);
    assert.ok(g.warnings.some(w => w.includes('unknown') && w.includes('youtubeFeed')), `${String(junk)}: warning`);
  }
  // absent / empty ids fall back silently (engine convention)
  assert.equal(covers.coverGridCells().context, 'youtubeFeed');
  assert.deepEqual(covers.coverGridCells().warnings, []);
  assert.deepEqual(covers.coverGridCells('').warnings, []);
});

test('coverMockupSteps maps each context to its painter order', () => {
  const rows = ['backdrop', 'cover', 'thumb-outline', 'text-bars'];
  const grids = ['backdrop', 'grid-neighbors', 'cover', 'thumb-outline'];
  for (const id of ['youtubeFeed', 'youtubeSidebar', 'youtubeSearch']) {
    const r = covers.coverMockupSteps(id);
    assert.equal(r.context, id);
    assert.deepEqual(r.steps, rows, `${id}: row order`);
    assert.deepEqual(r.warnings, [], `${id}: no warnings`);
  }
  for (const id of ['igGrid', 'reelsGrid']) {
    const r = covers.coverMockupSteps(id);
    assert.equal(r.context, id);
    assert.deepEqual(r.steps, grids, `${id}: grid order`);
    assert.deepEqual(r.warnings, []);
  }
  // vocabulary pin: only documented step names ever come out
  for (const id of CONTEXT_IDS) {
    for (const s of covers.coverMockupSteps(id).steps) assert.ok(MOCKUP_STEP_VOCAB.has(s), `${id}: step ${s}`);
  }
  // fresh array every call (callers may mutate the result)
  const r = covers.coverMockupSteps('youtubeFeed');
  r.steps.push('nope');
  assert.deepEqual(covers.coverMockupSteps('youtubeFeed').steps, rows);
  // unknown context -> youtubeFeed order + warning; absent/'' silent
  const unk = covers.coverMockupSteps('nope');
  assert.equal(unk.context, 'youtubeFeed');
  assert.deepEqual(unk.steps, rows);
  assert.ok(unk.warnings.some(w => w.includes('unknown')));
  assert.deepEqual(covers.coverMockupSteps().warnings, []);
  assert.deepEqual(covers.coverMockupSteps('').warnings, []);
});

test('S23B: every context chip label resolves in both i18n catalogs', async () => {
  // the chips are built with the DYNAMIC key 'covers.ctx.<id>' in app.js, so
  // the static i18n extractors cannot see them - pin them here instead.
  const i18n = await core('i18n');
  for (const id of CONTEXT_IDS) {
    for (const loc of ['en', 'zh-TW']) {
      const v = i18n.CATALOGS[loc][`covers.ctx.${id}`];
      assert.equal(typeof v, 'string', `${loc}: covers.ctx.${id}`);
      assert.ok(v.length > 0, `${loc}: covers.ctx.${id} non-empty`);
    }
  }
});

test('covers.js stays pure after the Sprint 23B append', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'covers.js'), 'utf8');
  const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(imports, ['./presets.js'], 'only presets.js imported');
  assert.ok(!/\bdocument\b|\bwindow\b|\brequire\(/.test(src), 'no DOM/require usage');
  assert.ok(!/from\s+['"]node:/.test(src), 'no node: imports');
  // the new surface is exported
  for (const name of ['coverGridCells', 'coverMockupSteps']) {
    assert.ok(name in covers, `export ${name}`);
  }
});
// =====================================================================
// Sprint 35 (task-71 item 8): THUMBNAIL A/B PACK - the covers.js appends.
// Exact-spec export pack (1280x720 anchor, <2 MB target, quality ladder,
// per-channel filename conventions, dataURL byte counter) + phone-scale
// legibility preview metrics. Same hermetic contract as the rest of the file.
// =====================================================================

test('S35: COVER_EXPORT_SPECS mirror the size registry with the YouTube anchor spec', () => {
  for (const id of SIZE_IDS) {
    const spec = covers.COVER_EXPORT_SPECS[id];
    assert.ok(spec, id);
    assert.equal(spec.width, covers.COVER_SIZES[id].width, `${id}: dimensions must not drift`);
    assert.equal(spec.height, covers.COVER_SIZES[id].height);
    assert.equal(spec.mime, 'image/jpeg');
    assert.equal(spec.ext, 'jpg');
    assert.equal(spec.targetBytes, 2 * 1024 * 1024, `${id}: the 2 MB budget is the anchor`);
    assert.deepEqual([...spec.qualityLadder], [...covers.COVER_EXPORT_QUALITY_LADDER]);
    // the ladder descends and stays inside JPEG's sane range
    for (let i = 1; i < spec.qualityLadder.length; i++) {
      assert.ok(spec.qualityLadder[i] < spec.qualityLadder[i - 1], 'ladder descends');
    }
    assert.ok(spec.qualityLadder[0] <= 0.92 && spec.qualityLadder.at(-1) >= 0.4);
  }
  // the youtube anchor is the documented panel-Q4 spec
  assert.equal(covers.COVER_EXPORT_SPECS.youtube.width, 1280);
  assert.equal(covers.COVER_EXPORT_SPECS.youtube.height, 720);
});

test('S35: coverExportSpec falls back to youtube with the unknown flag (junk-tolerant)', () => {
  const known = covers.coverExportSpec('shorts');
  assert.equal(known.unknown, false);
  assert.equal(known.spec.id, 'shorts');
  for (const junk of ['nope', '', null, undefined, 42, {}, 'constructor', '__proto__']) {
    const r = covers.coverExportSpec(junk);
    assert.equal(r.unknown, true, `${JSON.stringify(junk)} must be unknown`);
    assert.equal(r.spec.id, 'youtube', `${JSON.stringify(junk)} falls back to youtube`);
  }
});

test('S35: coverPackFileName - per-channel slug conventions + variant letter', () => {
  assert.equal(covers.coverPackFileName('10 Tips Tonight', 'youtube', 'A'), '10-tips-tonight-cover-youtube-A.jpg');
  assert.equal(covers.coverPackFileName('My Video!', 'shorts'), 'my-video-cover-shorts.jpg');
  // slugify lowercases first, so camelCase ids slug flat (the coverFileName
  // precedent) and an empty name rides the 'cover' fallback (doubling and all)
  assert.equal(covers.coverPackFileName('', 'igSquare', 'b'), 'cover-cover-igsquare-B.jpg');
  assert.equal(covers.coverPackFileName('🎉🎉', 'youtube', 'C'), 'cover-cover-youtube-C.jpg', 'emoji-only slugs to cover');
  // junk sizes/names never throw and always produce a .jpg slug-safe name
  // (the variant letter stays upper-case A-Z by design)
  for (const [name, size] of [[null, null], [42, 42], [{}, []], ['x'.repeat(500), 'nope']]) {
    const f = covers.coverPackFileName(name, size, 'A');
    assert.match(f, /^[a-z0-9A-Z-]+\.jpg$/, f);
  }
  // the 40-char headline cap rides the slug
  assert.ok(covers.coverPackFileName('a'.repeat(200), 'youtube').startsWith('a'.repeat(40)));
});

test('S35: buildCoverExportPack - one exact-spec entry per variant', () => {
  const pack = covers.buildCoverExportPack([
    { label: 'Cover A', name: '10 tips tonight' },
    { label: 'Cover B' },
    'Cover C'
  ], 'youtube');
  assert.equal(pack.length, 3);
  assert.deepEqual(pack.map(p => p.fileName), [
    '10-tips-tonight-cover-youtube-A.jpg',
    'cover-b-cover-youtube-B.jpg', // no name: the label slugs as the name
    'cover-c-cover-youtube-C.jpg'
  ]);
  // The convention is pinned explicitly so a future refactor cannot silently
  // change it: "<name-slug>-cover-<channel-slug>[-<variant letter>].jpg",
  // with the name falling back to the label and the letter taken from a
  // trailing A-Z (or the variant-set position).
  for (const p of pack) {
    assert.equal(p.width, 1280);
    assert.equal(p.height, 720);
    assert.equal(p.mime, 'image/jpeg');
    assert.equal(p.targetBytes, 2 * 1024 * 1024);
    assert.equal(p.quality, covers.COVER_EXPORT_QUALITY_LADDER[0]);
  }
  // junk entries are skipped, never thrown; an unknown size falls back
  const junk = covers.buildCoverExportPack([null, 42, {}, { label: 'Cover A' }], 'nope');
  assert.equal(junk.length, 1);
  assert.equal(junk[0].fileName, 'cover-a-cover-youtube-A.jpg');
  assert.equal(junk[0].width, 1280, 'unknown size -> youtube spec');
  assert.deepEqual(covers.buildCoverExportPack(null, 'youtube'), []);
  assert.deepEqual(covers.buildCoverExportPack([], undefined), []);
});

test('S35: coverDataUrlBytes counts base64 payloads (padding-aware, junk -> 0)', () => {
  // base64 decoding: 'QQ==' -> 1 byte, 'AAA=' -> 2 bytes, 'AAAA' -> 3 bytes
  assert.equal(covers.coverDataUrlBytes('data:image/jpeg;base64,AAA='), 2);
  assert.equal(covers.coverDataUrlBytes('data:image/jpeg;base64,QQ=='), 1);
  assert.equal(covers.coverDataUrlBytes('data:image/png;base64,QA=='), 1);
  assert.equal(covers.coverDataUrlBytes('data:image/jpeg;base64,AAAA'), 3);
  for (const junk of ['', 'data:image/jpeg;base64,', 'no-comma', null, undefined, 42, {}]) {
    assert.equal(covers.coverDataUrlBytes(junk), 0, `${JSON.stringify(junk)} -> 0`);
  }
  // a realistic dataURL length round-trips: 300000 payload chars -> 225000 bytes
  assert.equal(covers.coverDataUrlBytes('data:image/jpeg;base64,' + 'A'.repeat(300000)), 225000);
});

test('S35: nextCoverExportQuality walks the ladder under the 2 MB budget', () => {
  // under budget at index 0: ship it
  assert.deepEqual(covers.nextCoverExportQuality(1_500_000, 'youtube', 0), { quality: null, fits: true, index: 0 });
  // over budget: step down one rung
  assert.deepEqual(covers.nextCoverExportQuality(2_500_000, 'youtube', 0), { quality: covers.COVER_EXPORT_QUALITY_LADDER[1], fits: false, index: 1 });
  // the walk terminates: at the bottom rung without fitting -> exhausted
  const bottom = covers.COVER_EXPORT_QUALITY_LADDER.length - 1;
  const end = covers.nextCoverExportQuality(9_999_999, 'youtube', bottom);
  assert.equal(end.fits, false);
  assert.equal(end.exhausted, true);
  assert.equal(end.index, bottom);
  // junk measured bytes: never "fits" (0 is not a render), walks normally
  assert.equal(covers.nextCoverExportQuality(0, 'youtube', 0).fits, false);
  assert.equal(covers.nextCoverExportQuality(NaN, 'youtube', 0).fits, false);
  // junk index repairs into range
  assert.equal(covers.nextCoverExportQuality(9_999_999, 'youtube', -3).index, 1);
  assert.equal(covers.nextCoverExportQuality(9_999_999, 'youtube', 99).index, bottom);
  // unknown size -> youtube ladder
  assert.equal(covers.nextCoverExportQuality(2_500_000, 'nope', 0).quality, covers.COVER_EXPORT_QUALITY_LADDER[1]);
});

test('S35: phonePreviewMetrics - 320px scale + legibility verdict', () => {
  const plan = covers.buildCoverPlan({ headline: '10 TIPS TONIGHT', size: 'youtube' });
  const m = covers.phonePreviewMetrics(plan);
  assert.equal(m.width, 320);
  assert.equal(m.height, 180);
  assert.ok(Math.abs(m.scale - 0.25) < 1e-6);
  // the bold-banner headline is large: legible at phone scale
  assert.equal(m.legible, true);
  assert.ok(m.minHeadlinePx >= covers.PHONE_LEGIBLE_MIN_PX);
  assert.ok(m.texts.length >= 1);
  for (const t of m.texts) assert.ok(t.fontSizePx > 0);

  // a tiny headline flips the verdict: build a plan, then shrink its headline
  // fontSize under the threshold at 320px (eff px = fontSize * scale)
  const tiny = covers.buildCoverPlan({ headline: 'x', size: 'youtube' });
  const scaled = { ...tiny, blocks: tiny.blocks.map(b => b.role === 'headline' ? { ...b, fontSize: 20 } : b) };
  const tm = covers.phonePreviewMetrics(scaled);
  assert.equal(tm.legible, false, '20px * 0.25 = 5px effective must flag illegible');
  assert.ok(tm.minHeadlinePx < covers.PHONE_LEGIBLE_MIN_PX);

  // plans without headline blocks: legible null (nothing to judge)
  const noHead = { ...tiny, blocks: tiny.blocks.filter(b => b.role !== 'headline') };
  assert.equal(covers.phonePreviewMetrics(noHead).legible, null);

  // junk width repairs to 320 with a warning; junk plan falls back to youtube geometry
  const jw = covers.phonePreviewMetrics(plan, 'abc');
  assert.equal(jw.width, 320);
  assert.ok(jw.warnings.length >= 1);
  const jp = covers.phonePreviewMetrics(null);
  assert.equal(jp.width, 320);
  assert.equal(jp.height, 180);
  // determinism
  assert.deepEqual(covers.phonePreviewMetrics(plan), covers.phonePreviewMetrics(plan));
});

// ============================================================================
// Sprint 41 (task-80 item 3): PLAN-COVER REGISTRY normalizers - the pure
// record/id repair shared by store.js saveCoverPlan, validate.js load
// repair, the Cover Studio save/load UI and the Shorts 'plan' resolution.
// ============================================================================

test('S41 normalizeCoverPlanRecord: canonical shape + key order + field caps', () => {
  const fields = {
    template: 'bold-banner', size: 'shorts', palette: presets.BRAND_PALETTES[0].id,
    headline: 'Big Idea', subtext: 'details inside', number: '7',
    before: 'BEFORE', after: 'AFTER', caption: 'reasons to watch',
    junk: 'dropped' // unknown keys never ride the record
  };
  const { record, warnings } = covers.normalizeCoverPlanRecord(fields);
  assert.deepEqual(warnings, [], 'valid fields never warn');
  assert.deepEqual(Object.keys(record), [...covers.COVER_PLAN_FIELDS],
    'the canonical key order is byte-stable');
  assert.equal(record.template, 'bold-banner');
  assert.equal(record.size, 'shorts');
  assert.equal(record.number, '7');
  assert.ok(!('junk' in record), 'unknown keys are dropped');
  // caps mirror the modal maxlengths (code-point safe)
  const capped = covers.normalizeCoverPlanRecord({
    headline: 'x'.repeat(300), subtext: 'y'.repeat(200), number: '1234567',
    before: 'b'.repeat(50), after: 'a'.repeat(50), caption: 'c'.repeat(200)
  });
  assert.equal([...capped.record.headline].length, covers.MAX_HEADLINE_CHARS);
  assert.equal([...capped.record.subtext].length, covers.MAX_SUBTEXT_CHARS);
  assert.equal([...capped.record.number].length, covers.MAX_NUMBER_CHARS);
  assert.equal([...capped.record.before].length, covers.MAX_LABEL_CHARS);
  assert.equal([...capped.record.after].length, covers.MAX_LABEL_CHARS);
  assert.equal([...capped.record.caption].length, covers.MAX_SUBTEXT_CHARS);
  assert.ok(capped.warnings.length >= 5, 'every truncation is announced');
  // emoji count as one character (code-point safe)
  const emoji = covers.normalizeCoverPlanRecord({ headline: '🎉✨🔥💖🌈'.repeat(15) });
  assert.equal([...emoji.record.headline].length, covers.MAX_HEADLINE_CHARS);
});

test('S41 normalizeCoverPlanRecord: registry ids + junk repair (house fallbacks)', () => {
  // unknown size -> youtube (coverSizeById's fallback) + warning
  const size = covers.normalizeCoverPlanRecord({ size: 'not-a-size' });
  assert.equal(size.record.size, 'youtube');
  assert.ok(size.warnings.some(w => w.includes('size') && w.includes('unknown')));
  // unknown template / palette -> '' (buildCoverPlan's silent default form) + warning
  const tpl = covers.normalizeCoverPlanRecord({ template: 'nope', palette: 'definitely-not-a-palette' });
  assert.equal(tpl.record.template, '');
  assert.equal(tpl.record.palette, '');
  assert.ok(tpl.warnings.some(w => w.includes('template')));
  assert.ok(tpl.warnings.some(w => w.includes('palette')));
  // absent fields stay silent '' (the "not given" form)
  const empty = covers.normalizeCoverPlanRecord({});
  assert.equal(empty.record.template, '');
  assert.equal(empty.record.size, '');
  assert.deepEqual(empty.warnings, [], 'absent fields are plain defaults, no warning');
  // junk raw -> all-default record + warning (never thrown)
  for (const junk of [null, 42, 'plan', [], true]) {
    const r = covers.normalizeCoverPlanRecord(junk);
    assert.equal(r.record.size, '');
    assert.equal(r.record.headline, '');
    assert.ok(r.warnings.length >= 1, `junk ${JSON.stringify(junk)} must announce`);
  }
  // undefined is the ABSENT form: silent all-defaults (the keyframes precedent)
  const absent = covers.normalizeCoverPlanRecord(undefined);
  assert.equal(absent.record.headline, '');
  assert.deepEqual(absent.warnings, [], 'undefined must stay silent');
  // control chars (NUL, 0x1F, DEL, tab) become spaces + whitespace runs
  // collapse; fromCharCode keeps the probe escape-free and unambiguous
  const NUL = String.fromCharCode(0);
  const US = String.fromCharCode(31);  // 0x1F: the top of the stripped range
  const DEL = String.fromCharCode(127); // 0x7F: also stripped
  const TAB = String.fromCharCode(9);
  const messy = covers.normalizeCoverPlanRecord({ headline: 'a' + NUL + 'b' + US + 'c' + DEL + '   d' + TAB + 'e' });
  assert.equal(messy.record.headline, 'a b c d e');
  // purity: the input is never mutated
  const input = { headline: 'x'.repeat(300), size: 'shorts' };
  const before = JSON.stringify(input);
  covers.normalizeCoverPlanRecord(input);
  assert.equal(JSON.stringify(input), before, 'the input record was mutated');
  // determinism
  assert.deepEqual(covers.normalizeCoverPlanRecord(input), covers.normalizeCoverPlanRecord(input));
});

test('S41 normalizeCoverPlanRecord: the record feeds buildCoverPlan round-trip', () => {
  // a saved plan record rebuilds a valid plan (the Shorts 'plan' cover path)
  const { record } = covers.normalizeCoverPlanRecord({
    template: 'bold-banner', size: 'youtube', palette: presets.BRAND_PALETTES[1].id,
    headline: 'Round Trip', subtext: 'works'
  });
  const plan = covers.buildCoverPlan(record);
  assert.equal(plan.template, 'bold-banner');
  assert.equal(plan.size.id, 'youtube');
  assert.ok(plan.blocks.some(b => b.kind === 'text' && b.text === 'Round Trip'));
  // the normalizer is idempotent: normalize(normalize(x)) === normalize(x)
  const once = covers.normalizeCoverPlanRecord({ headline: 'x'.repeat(100), size: 'nope' });
  const twice = covers.normalizeCoverPlanRecord(once.record);
  assert.deepEqual(twice.record, once.record);
  assert.deepEqual(twice.warnings, [], 'the second pass is clean');
});

test('S41 normalizeCoverPlanId: trim + collapse + cap, never throws', () => {
  assert.equal(covers.normalizeCoverPlanId('  my-plan  '), 'my-plan');
  assert.equal(covers.normalizeCoverPlanId('a\tb\nc'), 'a b c');
  assert.equal(covers.normalizeCoverPlanId('x'.repeat(200)), 'x'.repeat(covers.COVER_PLAN_NAME_MAX));
  assert.equal(covers.normalizeCoverPlanId(null), '');
  assert.equal(covers.normalizeCoverPlanId(undefined), '');
  assert.equal(covers.normalizeCoverPlanId(42), '42');
  assert.equal(covers.normalizeCoverPlanId('   '), '');
  // the constants
  assert.equal(covers.COVER_PLAN_NAME_MAX, 60);
  assert.ok(covers.COVER_PLAN_LIMIT > 0);
});

// =====================================================================
// Sprint 48 (task-86 item 1): coverPlanSaveVerdict - the pure cap decision
// the Cover Studio save button mirrors (disable + explain at cap; an
// EXISTING name always overwrites). Hermetic, no DOM.
// =====================================================================

test('S48 coverPlanSaveVerdict: save / overwrite / cap / noname', () => {
  const full = Array.from({ length: covers.COVER_PLAN_LIMIT }, (_, i) => `plan-${i}`);
  // room for a new entry
  assert.equal(covers.coverPlanSaveVerdict('fresh', []), 'save');
  assert.equal(covers.coverPlanSaveVerdict('fresh', ['other']), 'save');
  assert.equal(covers.coverPlanSaveVerdict('fresh', Array.from({ length: covers.COVER_PLAN_LIMIT - 1 }, (_, i) => `p${i}`)), 'save',
    'one slot short of the cap still saves');
  // an EXISTING name always overwrites - the cap never blocks a replace
  assert.equal(covers.coverPlanSaveVerdict('plan-0', full), 'overwrite');
  assert.equal(covers.coverPlanSaveVerdict('plan-63', full), 'overwrite');
  // at cap, a NEW name cannot be added
  assert.equal(covers.coverPlanSaveVerdict('fresh', full), 'cap');
  // the id side rides normalizeCoverPlanId (trim/collapse/cap)
  assert.equal(covers.coverPlanSaveVerdict('  plan-0  ', full), 'overwrite');
  assert.equal(covers.coverPlanSaveVerdict('   ', full), 'noname');
  assert.equal(covers.coverPlanSaveVerdict(null, full), 'noname');
  assert.equal(covers.coverPlanSaveVerdict(undefined, []), 'noname');
  // junk registries read as empty (the verdict never throws)
  assert.equal(covers.coverPlanSaveVerdict('fresh', null), 'save');
  assert.equal(covers.coverPlanSaveVerdict('fresh', 'plan-0'), 'save');
  assert.equal(covers.coverPlanSaveVerdict('fresh', undefined), 'save');
  // the cap rides the single-source constant
  assert.equal(covers.coverPlanSaveVerdict('fresh', Array.from({ length: covers.COVER_PLAN_LIMIT }, (_, i) => `p${i}`)), 'cap');
});
