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