// tests/textlayout.test.mjs - Sprint 80A (task-133): Text Layout &
// Positioning engine contract. UNREGISTERED (the lead registers after the
// wave): run directly with `node --test tests/textlayout.test.mjs`.
// Hermetic: no ffmpeg, no DOM, no I/O. Covers: the layout model +
// normalizeTextLayout (clamps, junk tolerance, __proto__ safety), the
// safe-zone ratio geometry, wrapText/estimateTextWidth (baked numeric
// widths, S77-A determinism), layoutToDrawtext positioning (frame-relative,
// anchor semantics, margin/safe-zone clamping, box params),
// layoutToSubtitlePosition (composes the subtitlestyle.js S79-A \an model),
// determinism, frozen-input purity, junk tolerance.
//
// NODE.TEST TRAP (S77-A lesson): test(name, opts, opts2, fn) with FOUR args
// silently discards the body - every test below uses TWO args.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const M = await core('textlayout');
const SUBSTYLE = await core('subtitlestyle');

// deep-freeze helper for the purity tests
function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}
const snap = (o) => JSON.stringify(o);

// =====================================================================
// 1. Constants + registries
// =====================================================================

test('S80-A: defaults + registries are frozen and coherent', () => {
  const d = M.TEXT_LAYOUT_DEFAULTS;
  assert.equal(d.hAlign, 'center');
  assert.equal(d.vAlign, 'middle');
  assert.deepEqual({ ...d.margin }, { top: 48, right: 48, bottom: 48, left: 48 });
  assert.equal(d.safeZone, 'none');
  assert.equal(d.lineHeight, 1.2);
  assert.equal(d.letterSpacing, 0);
  assert.equal(d.wordSpacing, 0);
  assert.equal(d.maxCharsPerLine, 0);
  assert.equal(d.boxWidth, null);
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.margin), 'defaults are deep-frozen');
  assert.deepEqual([...M.TEXT_LAYOUT_H_ALIGN_IDS], ['left', 'center', 'right']);
  assert.deepEqual([...M.TEXT_LAYOUT_V_ALIGN_IDS], ['top', 'middle', 'bottom']);
  assert.deepEqual([...M.TEXT_LAYOUT_SAFE_ZONE_IDS], ['none', 'action', 'title']);
  // safe-zone guide specs as ratios (SMPTE-style convention)
  assert.equal(M.SAFE_ZONE_RATIOS.none, 1);
  assert.equal(M.SAFE_ZONE_RATIOS.action, 0.9);
  assert.equal(M.SAFE_ZONE_RATIOS.title, 0.8);
  assert.equal(M.CHAR_ADVANCE, 0.55, 'preview.js/kinetictext.js advance parity');
  assert.deepEqual({ ...M.TEXT_LAYOUT_FRAME }, { width: 1920, height: 1080 });
  // the \an map must only produce codes the S79-A registry knows
  for (const v of M.TEXT_LAYOUT_V_ALIGN_IDS) {
    for (const h of M.TEXT_LAYOUT_H_ALIGN_IDS) {
      assert.ok(SUBSTYLE.SUBTITLE_ALIGNMENT_IDS.includes(M.SUBTITLE_AN_MAP[v][h]),
        `\\an for ${v}/${h} must exist in the S79-A registry`);
    }
  }
});

// =====================================================================
// 2. normalizeTextLayout - model, clamps, junk tolerance
// =====================================================================

test('S80-A: normalize fills every field from a partial layout', () => {
  const L = M.normalizeTextLayout({ hAlign: 'right', vAlign: 'bottom', lineHeight: 1.5 });
  assert.equal(L.hAlign, 'right');
  assert.equal(L.vAlign, 'bottom');
  assert.equal(L.lineHeight, 1.5);
  // untouched fields land on the defaults
  assert.deepEqual({ ...L.margin }, { top: 48, right: 48, bottom: 48, left: 48 });
  assert.equal(L.safeZone, 'none');
  assert.equal(L.maxCharsPerLine, 0);
  assert.equal(L.boxWidth, null);
  assert.ok(Object.isFrozen(L) && Object.isFrozen(L.margin), 'result is deep-frozen');
});

test('S80-A: normalize clamps + rounds numeric fields', () => {
  const warns = [];
  const L = M.normalizeTextLayout({
    margin: { top: -5, right: 1234567, bottom: 30.6, left: 10 },
    lineHeight: 99,
    letterSpacing: -3,
    wordSpacing: 500,
    maxCharsPerLine: 12.9,
    boxWidth: 640.4
  }, warns);
  assert.equal(L.margin.top, M.TEXT_LAYOUT_DEFAULTS.margin.top, 'invalid margin degrades to the default');
  assert.equal(L.margin.right, M.TEXT_LAYOUT_LIMITS.marginMax);
  assert.equal(L.margin.bottom, 31, 'fractional margin rounds');
  assert.equal(L.lineHeight, M.TEXT_LAYOUT_LIMITS.lineHeight[1], 'lineHeight clamps to 4');
  assert.equal(L.letterSpacing, 0, 'negative letterSpacing clamps to 0');
  assert.equal(L.wordSpacing, M.TEXT_LAYOUT_LIMITS.wordSpacing[1]);
  assert.equal(L.maxCharsPerLine, 12, 'floored');
  assert.equal(L.boxWidth, 640);
  assert.ok(warns.length >= 4, 'clamps/repairs warn');
});

test('S80-A: normalize junk tolerance - never throws, warns, degrades', () => {
  const warns = [];
  const L = M.normalizeTextLayout({
    hAlign: 'sideways', vAlign: 42, safeZone: 'broadcast',
    margin: 'nope', lineHeight: 'tall', maxCharsPerLine: 'lots', boxWidth: -1
  }, warns);
  assert.equal(L.hAlign, 'center');
  assert.equal(L.vAlign, 'middle');
  assert.equal(L.safeZone, 'none');
  assert.deepEqual({ ...L.margin }, { top: 48, right: 48, bottom: 48, left: 48 });
  assert.equal(L.lineHeight, 1.2);
  assert.equal(L.maxCharsPerLine, 0);
  assert.equal(L.boxWidth, null);
  assert.ok(warns.length >= 6, `expected >=6 warnings, got ${warns.length}`);
  // non-object layouts degrade to defaults
  const w2 = [];
  const D = M.normalizeTextLayout('junk', w2);
  assert.equal(D.hAlign, 'center');
  assert.ok(w2.length >= 1);
  // null/undefined are the "absent" case - defaults, no warning storm
  const w3 = [];
  const N = M.normalizeTextLayout(null, w3);
  assert.deepEqual({ ...N.margin }, { ...M.TEXT_LAYOUT_DEFAULTS.margin });
});

test('S80-A: normalize is __proto__-safe (canonical object built key by key)', () => {
  const polluted = JSON.parse('{"hAlign":"left","__proto__":{"vAlign":"top"}}');
  const L = M.normalizeTextLayout(polluted);
  assert.equal(L.hAlign, 'left');
  assert.equal(L.vAlign, 'middle', '__proto__ payload must not leak');
  assert.equal(Object.getPrototypeOf(L), Object.prototype);
});

// =====================================================================
// 3. safe-zone geometry
// =====================================================================

test('S80-A: safeZoneRect - ratios, numeric ratios, junk', () => {
  const frame = { width: 1920, height: 1080 };
  assert.deepEqual(M.safeZoneRect(frame, 'none'), { x: 0, y: 0, w: 1920, h: 1080 });
  assert.deepEqual(M.safeZoneRect(frame, 'action'), { x: 96, y: 54, w: 1728, h: 972 });
  assert.deepEqual(M.safeZoneRect(frame, 'title'), { x: 192, y: 108, w: 1536, h: 864 });
  // numeric ratio in (0,1]
  assert.deepEqual(M.safeZoneRect(frame, 0.5), { x: 480, y: 270, w: 960, h: 540 });
  // junk spec / junk frame -> the full reference frame (a guide never hides content)
  assert.deepEqual(M.safeZoneRect(frame, 'broadcast'), { x: 0, y: 0, w: 1920, h: 1080 });
  assert.deepEqual(M.safeZoneRect('nope', 'title'), { x: 192, y: 108, w: 1536, h: 864 });
});

// =====================================================================
// 4. wrapText + estimateTextWidth (baked widths)
// =====================================================================

test('S80-A: wrapText greedy-wraps, hard-splits long words, keeps \\n', () => {
  assert.deepEqual(M.wrapText('alpha beta gamma delta', 10), ['alpha beta', 'gamma', 'delta']);
  assert.deepEqual(M.wrapText('alpha beta gamma', 11), ['alpha beta', 'gamma']);
  // a word longer than maxChars is hard-split
  assert.deepEqual(M.wrapText('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  // \n hard breaks are paragraph boundaries
  assert.deepEqual(M.wrapText('one two\nthree four', 7), ['one two', 'three', 'four']);
  // maxChars <= 0 -> hard breaks only
  assert.deepEqual(M.wrapText('a b\nc d', 0), ['a b', 'c d']);
  // junk text -> ['']
  assert.deepEqual(M.wrapText(null, 5), ['']);
  assert.deepEqual(M.wrapText(42, 5), ['42']);
});

test('S80-A: estimateTextWidth - deterministic baked numbers', () => {
  // 0.55*size per char (preview.js/kinetictext.js heuristic)
  assert.equal(M.estimateTextWidth('HELLO', 64), Math.round(5 * 0.55 * 64));
  // letterSpacing adds per character, wordSpacing per space
  const base = M.estimateTextWidth('a b', 48);
  assert.ok(M.estimateTextWidth('a b', 48, 4) > base, 'letterSpacing widens');
  assert.ok(M.estimateTextWidth('a b', 48, 0, 10) > base, 'wordSpacing widens');
  assert.equal(M.estimateTextWidth('', 64), 0);
  // determinism: same inputs -> same integer
  assert.equal(M.estimateTextWidth('hello world', 64, 2, 3), M.estimateTextWidth('hello world', 64, 2, 3));
  assert.ok(Number.isInteger(M.estimateTextWidth('hello world', 64, 2, 3)));
});

// =====================================================================
// 5. layoutToDrawtext - title positioning (frame-relative)
// =====================================================================

test('S80-A: layoutToDrawtext - default title center/middle lands dead centre', () => {
  const r = M.layoutToDrawtext({}, { width: 1920, height: 1080 });
  // store.makeClip's default title anchor is 960/540 on a 1920x1080 frame
  assert.equal(r.x, 960);
  assert.equal(r.y, 540);
  assert.equal(r.anchorX, 960);
  assert.equal(r.anchorY, 540);
  assert.equal(r.anchorClamped, false);
  assert.equal(r.fontSize, 64, 'store default title size');
  assert.equal(r.lineHeightPx, Math.round(64 * 1.2));
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.block) && Object.isFrozen(r.layout));
});

test('S80-A: layoutToDrawtext - horizontal anchor semantics (left/center/right)', () => {
  const frame = { width: 1920, height: 1080 };
  const text = 'HELLO'; // 5 chars * 0.55 * 64 = 176 baked width
  const w = M.estimateTextWidth(text, 64);
  assert.equal(w, 176);
  const left = M.layoutToDrawtext({ hAlign: 'left', vAlign: 'middle' }, frame, { text, title: { x: 960, y: 540, size: 64 } });
  assert.equal(left.x, 960 + w / 2, 'left: block LEFT EDGE sits on the anchor');
  const center = M.layoutToDrawtext({ hAlign: 'center' }, frame, { text, title: { x: 960, y: 540, size: 64 } });
  assert.equal(center.x, 960, 'center: block centred on the anchor');
  const right = M.layoutToDrawtext({ hAlign: 'right' }, frame, { text, title: { x: 960, y: 540, size: 64 } });
  assert.equal(right.x, 960 - w / 2, 'right: block RIGHT EDGE sits on the anchor');
});

test('S80-A: layoutToDrawtext - vertical anchor semantics (top/middle/bottom)', () => {
  const frame = { width: 1920, height: 1080 };
  const title = { x: 960, y: 540, size: 64 };
  const h = M.layoutToDrawtext({}, frame, { title }).block.height; // one line
  const top = M.layoutToDrawtext({ vAlign: 'top' }, frame, { title });
  assert.equal(top.y, Math.round(540 + h / 2), 'top: block TOP EDGE sits on the anchor');
  const mid = M.layoutToDrawtext({ vAlign: 'middle' }, frame, { title });
  assert.equal(mid.y, 540);
  const bot = M.layoutToDrawtext({ vAlign: 'bottom' }, frame, { title });
  assert.equal(bot.y, Math.round(540 - h / 2), 'bottom: block BOTTOM EDGE sits on the anchor');
});

test('S80-A: layoutToDrawtext - margins clamp the block inside the content rect', () => {
  const frame = { width: 1920, height: 1080 };
  const text = 'HELLO';
  const w = M.estimateTextWidth(text, 64);
  // anchor hugging the left edge with a 100px left margin: the margin wins
  const r = M.layoutToDrawtext(
    { hAlign: 'left', margin: { top: 0, right: 0, bottom: 0, left: 100 } },
    frame,
    { text, title: { x: 10, y: 540, size: 64 } }
  );
  assert.equal(r.content.x, 100, 'content rect starts after the left margin');
  assert.equal(r.x, 100 + w / 2, 'block clamped inside the content rect');
  assert.equal(r.anchorClamped, true, 'clamping is reported');
});

test('S80-A: layoutToDrawtext - safe zone insets the content rect', () => {
  const frame = { width: 1920, height: 1080 };
  const text = 'HELLO';
  const w = M.estimateTextWidth(text, 64);
  const r = M.layoutToDrawtext(
    { hAlign: 'left', vAlign: 'top', safeZone: 'title', margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    frame,
    { text, title: { x: 100, y: 100, size: 64 } } // anchor outside title-safe
  );
  assert.deepEqual(r.safeZone, { x: 192, y: 108, w: 1536, h: 864 });
  assert.equal(r.content.x, 192);
  assert.equal(r.content.y, 108);
  assert.equal(r.x, 192 + w / 2, 'clamped to the title-safe rect');
  assert.ok(r.y >= 108, 'vertical also clamped');
  assert.equal(r.anchorClamped, true);
});

test('S80-A: layoutToDrawtext - frame-relative (portrait frame)', () => {
  const r = M.layoutToDrawtext({}, { width: 1080, height: 1920 });
  // default anchor = frame centre; alignment mapping follows the frame
  assert.equal(r.x, 540);
  assert.equal(r.y, 960);
});

test('S80-A: layoutToDrawtext - multi-line box layout bakes per-line geometry', () => {
  const frame = { width: 1920, height: 1080 };
  const r = M.layoutToDrawtext(
    { maxCharsPerLine: 10, lineHeight: 1.2 },
    frame,
    { text: 'alpha beta gamma', title: { x: 960, y: 540, size: 64 } }
  );
  assert.deepEqual(r.block.lines, ['alpha beta', 'gamma']);
  assert.equal(r.block.width, Math.max(...r.block.widths));
  assert.equal(r.block.height, 2 * r.lineHeightPx, 'block height = lines * lineHeightPx');
  assert.equal(r.block.lineYs.length, 2);
  assert.ok(r.block.lineYs[1] > r.block.lineYs[0], 'lines step downward');
  // per-line widths are baked numbers (S77-A determinism)
  assert.ok(r.block.widths.every(n => Number.isInteger(n) && n >= 0));
  // x/y/xExpr/yExpr are numeric - no text_w/text_h dependency
  assert.match(r.xExpr, /^\d+$/);
  assert.match(r.yExpr, /^\d+$/);
  assert.ok(!r.xExpr.includes('text_w') && !r.yExpr.includes('text_h'));
});

test('S80-A: layoutToDrawtext - box parameters mirror exporter titleFilter', () => {
  const r = M.layoutToDrawtext({}, { width: 1920, height: 1080 }, {
    title: { x: 960, y: 540, size: 64, bg: true, bgColor: '#FF8FC7', bgOpacity: 0.9 }
  });
  assert.equal(r.box.enabled, true);
  assert.equal(r.box.borderw, Math.max(4, Math.round(64 * 0.35)), 'exporter box formula');
  assert.equal(r.box.color, '#ff8fc7', 'normalizeColor lower-cases (exporter colorOf parity)');
  assert.equal(r.box.opacity, 0.9);
  // no bg -> disabled
  const off = M.layoutToDrawtext({}, { width: 1920, height: 1080 }, { title: { bg: false } });
  assert.equal(off.box.enabled, false);
});

test('S80-A: layoutToDrawtext - junk tolerance (never throws)', () => {
  const warns = [];
  const r = M.layoutToDrawtext(null, 'junk', { warnings: warns, title: 'nope', text: 42 });
  assert.equal(r.x, 960, 'junk frame -> reference frame centre');
  assert.equal(r.y, 540);
  assert.ok(warns.length >= 2, 'junk frame + junk title warn');
  // missing frame entirely still works
  const r2 = M.layoutToDrawtext({}, undefined, { text: 'hi' });
  assert.equal(r2.x, 960);
  // empty text still positions (zero-width block)
  const r3 = M.layoutToDrawtext({}, { width: 1920, height: 1080 }, { title: { x: 100, y: 100 } });
  assert.equal(r3.block.lines.length, 1);
});

// =====================================================================
// 6. layoutToSubtitlePosition - composes the S79-A alignment model
// =====================================================================

test('S80-A: layoutToSubtitlePosition - every h/v pair maps to its \\an code', () => {
  const expected = {
    'top:left': 7, 'top:center': 8, 'top:right': 9,
    'middle:left': 4, 'middle:center': 5, 'middle:right': 6,
    'bottom:left': 1, 'bottom:center': 2, 'bottom:right': 3
  };
  for (const v of M.TEXT_LAYOUT_V_ALIGN_IDS) {
    for (const h of M.TEXT_LAYOUT_H_ALIGN_IDS) {
      const r = M.layoutToSubtitlePosition({ hAlign: h, vAlign: v });
      assert.equal(r.alignment, expected[`${v}:${h}`]);
      assert.ok(SUBSTYLE.SUBTITLE_ALIGNMENT_IDS.includes(r.alignment), '\\an exists in the S79-A registry');
      assert.equal(r.alignmentLabel,
        SUBSTYLE.SUBTITLE_ALIGNMENTS.find(a => a.n === r.alignment).label);
    }
  }
  // the map itself agrees with the 3x3 grid convention
  assert.equal(M.SUBTITLE_AN_MAP.bottom.center, 2, 'default subtitle alignment');
});

test('S80-A: layoutToSubtitlePosition - margins compose (bottom vs top vocabulary)', () => {
  const frame = { width: 1920, height: 1080 };
  const bottom = M.layoutToSubtitlePosition(
    { margin: { top: 10, right: 20, bottom: 60, left: 30 } }, frame);
  assert.deepEqual(bottom.margins, { left: 30, right: 20, vertical: 60, fromTop: false });
  assert.equal(bottom.marginTag, '{\\margin(30,20,60)}', 'styleToAssOverrides tag shape');
  const top = M.layoutToSubtitlePosition(
    { vAlign: 'top', margin: { top: 10, right: 20, bottom: 60, left: 30 } }, frame);
  assert.equal(top.margins.vertical, 10, 'top alignment measures from the top edge');
  assert.equal(top.margins.fromTop, true);
  assert.equal(top.marginTag, '{\\margin(30,20,10)}');
});

test('S80-A: layoutToSubtitlePosition - stylePatch flows through normalizeSubtitleStyle', () => {
  const layout = { hAlign: 'right', vAlign: 'bottom', margin: { top: 0, right: 40, bottom: 80, left: 0 } };
  const pos = M.layoutToSubtitlePosition(layout, { width: 1920, height: 1080 });
  // the patch is consumable by subtitlestyle.js unchanged (S79-A composition)
  const st = SUBSTYLE.normalizeSubtitleStyle(pos.stylePatch);
  assert.equal(st.alignment, 3, 'bottom-right');
  assert.equal(st.bottom, 80);
  assert.equal(st.marginLeft, 0);
  assert.equal(st.marginRight, 40);
  // and the emitted override tags carry the same margins
  const tags = SUBSTYLE.styleToAssOverrides(st).join('');
  assert.ok(tags.includes(pos.marginTag), `styleToAssOverrides must emit ${pos.marginTag}, got ${tags}`);
  assert.ok(tags.includes('{\\an3}'));
});

test('S80-A: layoutToSubtitlePosition - junk tolerance', () => {
  const warns = [];
  const r = M.layoutToSubtitlePosition(42, 'junk', { warnings: warns });
  assert.equal(r.alignment, 5, 'junk layout -> center/middle default');
  assert.ok(warns.length >= 1);
  // vertical margin clamps into the frame
  const big = M.layoutToSubtitlePosition({ margin: { bottom: 99999 } }, { width: 1920, height: 1080 });
  assert.ok(big.margins.vertical <= 1080);
});

// =====================================================================
// 7. determinism + frozen-input purity
// =====================================================================

test('S80-A: determinism - same input, deep-equal output', () => {
  const layout = { hAlign: 'left', vAlign: 'top', margin: { top: 10, right: 20, bottom: 30, left: 40 }, safeZone: 'action', lineHeight: 1.3, maxCharsPerLine: 8 };
  const frame = { width: 1280, height: 720 };
  const opts = { text: 'hello world again', title: { x: 100, y: 80, size: 48, bg: true } };
  const a = snap(M.layoutToDrawtext(layout, frame, opts));
  const b = snap(M.layoutToDrawtext(layout, frame, opts));
  assert.equal(a, b);
  const s1 = snap(M.layoutToSubtitlePosition(layout, frame));
  const s2 = snap(M.layoutToSubtitlePosition(layout, frame));
  assert.equal(s1, s2);
  const n1 = snap(M.normalizeTextLayout(layout));
  const n2 = snap(M.normalizeTextLayout(layout));
  assert.equal(n1, n2);
});

test('S80-A: frozen-input purity - inputs never mutated, results frozen', () => {
  const layout = deepFreeze({ hAlign: 'right', vAlign: 'bottom', margin: deepFreeze({ top: 1, right: 2, bottom: 3, left: 4 }), maxCharsPerLine: 6 });
  const frame = deepFreeze({ width: 1920, height: 1080 });
  const title = deepFreeze({ x: 960, y: 540, size: 64, bg: true, bgColor: '#FF8FC7', bgOpacity: 0.9 });
  const before = snap({ layout, frame, title });
  const r1 = M.layoutToDrawtext(layout, frame, { text: 'wrap this text please', title });
  const r2 = M.layoutToSubtitlePosition(layout, frame);
  const r3 = M.normalizeTextLayout(layout);
  assert.equal(snap({ layout, frame, title }), before, 'frozen inputs are untouched');
  assert.ok(Object.isFrozen(r1) && Object.isFrozen(r1.box) && Object.isFrozen(r1.block.lines));
  assert.ok(Object.isFrozen(r2) && Object.isFrozen(r2.margins) && Object.isFrozen(r2.stylePatch));
  assert.ok(Object.isFrozen(r3) && Object.isFrozen(r3.margin));
});