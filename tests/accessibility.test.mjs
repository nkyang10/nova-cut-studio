// tests/accessibility.test.mjs - Sprint 103-A (task-164): accessibility
// engine suite (hermetic). accessibility.js is pure ESM (zero imports), so
// every function is tested directly - no DOM, no ffmpeg, no Electron. The
// ONE composition source is READ-ONLY: renderer/css/style.css (the token
// table source) - the test side does the fs read (the engine stays
// hermetic, text-in/math-out), the S43/S46/S51 drift-pin precedent.
//
// Calibration: the contrast math is pinned against the WCAG spec's own
// worked values (#000/#fff = 21, #767676/#fff = 4.54 the classic AA
// boundary) AND the nine audit rounds' documented measurements (the S46
// muted tiers 5.34/4.84/5.07, the S51 chip inks 4.75/4.77/4.76, the S59
// accent/danger inks 5.66/5.62 - the style.css :root comments + the
// ui-wiring contrast pins).
//
// NODE.TEST TRAP: test(name, fn) takes EXACTLY two args - the four-arg form
// passes vacuously. Every test below has exactly two.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const A = await core('accessibility');

// The REAL style.css (test-side read - the engine never touches disk).
const CSS_PATH = nodePath.join(ROOT, 'renderer', 'css', 'style.css');
const cssText = fs.readFileSync(CSS_PATH, 'utf8');
const tokens = A.parseTokenTable(cssText);

// Deep-freeze check (the scalemodel.test.mjs pattern).
const deepFrozen = (o) => {
  if (o === null || typeof o !== 'object') return true;
  if (!Object.isFrozen(o)) return false;
  return Object.values(o).every(deepFrozen);
};

// ---------------------------------------------------------------------------
// 1. contrast math - the WCAG spec's own worked values + boundaries
// ---------------------------------------------------------------------------

test('relativeLuminance: white = 1, black = 0, the WCAG linearization (0.2126/0.7152/0.0722)', () => {
  assert.equal(A.relativeLuminance('#FFFFFF'), 1);
  assert.equal(A.relativeLuminance('#000000'), 0);
  assert.equal(A.relativeLuminance({ r: 255, g: 255, b: 255 }), 1);
  // A pure green rides the 0.7152 weight - sanity on the channel weights.
  const greenLum = A.relativeLuminance('#00FF00');
  assert.ok(greenLum > 0.7 && greenLum < 0.72, `green luminance ${greenLum} outside the 0.7152 band`);
});

test('contrastRatio: #000/#fff = 21 (the spec maximum), identical colors = 1, symmetric', () => {
  assert.equal(A.contrastRatio('#000000', '#FFFFFF'), 21);
  assert.equal(A.contrastRatio('#FFFFFF', '#000000'), 21);
  assert.equal(A.contrastRatio('#767676', '#767676'), 1);
  const a = A.contrastRatio('#2B7665', '#D7F7EE');
  const b = A.contrastRatio('#D7F7EE', '#2B7665');
  assert.ok(Math.abs(a - b) < 1e-12, 'contrast must be symmetric');
});

test('contrastRatio: #767676/#fff = 4.54 (the classic AA boundary) passes; #777777 fails by a hair', () => {
  const classic = A.contrastRatio('#767676', '#FFFFFF');
  assert.ok(Math.abs(classic - 4.54) < 0.01, `#767676/white = ${classic.toFixed(4)} - the classic AA boundary`);
  assert.ok(classic >= 4.5, 'the classic boundary pair must PASS AA_NORMAL');
  const justUnder = A.contrastRatio('#777777', '#FFFFFF');
  assert.ok(justUnder < 4.5, `#777777/white = ${justUnder.toFixed(4)} must fall under 4.5`);
  assert.ok(justUnder > 4.4, `#777777/white = ${justUnder.toFixed(4)} - the near-boundary sanity`);
});

test('contrastRatio: junk degrades to null (never throws); relativeLuminance refuses loudly', () => {
  assert.equal(A.contrastRatio('#GGGGGG', '#FFFFFF'), null);
  assert.equal(A.contrastRatio('#FFFFFF', 'not-a-color'), null);
  assert.equal(A.contrastRatio(null, undefined), null);
  // The documented loud-refusal exception: the math core demands a color.
  assert.throws(() => A.relativeLuminance('#GGGGGG'), TypeError);
  assert.throws(() => A.relativeLuminance('nope'), TypeError);
});

test('WCAG_THRESHOLDS: the frozen threshold data (4.5/3.0/7.0/4.5/3.0)', () => {
  assert.deepEqual(
    [A.WCAG_THRESHOLDS.AA_NORMAL, A.WCAG_THRESHOLDS.AA_LARGE, A.WCAG_THRESHOLDS.AAA_NORMAL, A.WCAG_THRESHOLDS.AAA_LARGE, A.WCAG_THRESHOLDS.NON_TEXT],
    [4.5, 3.0, 7.0, 4.5, 3.0]
  );
  assert.ok(Object.isFrozen(A.WCAG_THRESHOLDS), 'the thresholds are frozen data');
});

test('meets: the >= stance pinned at exact equality (4.5 passes AA_NORMAL)', () => {
  assert.equal(A.meets(4.5, 4.5), true);   // exact equality PASSES - the >= stance
  assert.equal(A.meets(3.0, 3.0), true);
  assert.equal(A.meets(7.0, 7.0), true);
  assert.equal(A.meets(4.4999999, 4.5), false);
  assert.equal(A.meets(4.5000001, 4.5), true);
  assert.equal(A.meets(2.9999, 3.0), false);
  // Junk ratio degrades fail-safe.
  assert.equal(A.meets(null, 4.5), false);
  assert.equal(A.meets(NaN, 4.5), false);
});

test('large-text boundary: #595959/black = 2.998 fails 3.0 by a hair; #5A5A5A passes', () => {
  const under = A.contrastRatio('#595959', '#000000');
  const over = A.contrastRatio('#5A5A5A', '#000000');
  assert.ok(under < 3.0 && under > 2.99, `#595959/black = ${under.toFixed(4)} - just under 3.0`);
  assert.ok(over >= 3.0 && over < 3.05, `#5A5A5A/black = ${over.toFixed(4)} - just over 3.0`);
});

test('house calibration S46: the --muted tiers reproduce the documented 5.34/4.84/5.07', () => {
  // style.css :root comment: "After: blush-50 4.84, white+panel 5.34, cream 5.07"
  const white = A.contrastRatio('#74667C', '#FFFFFF');
  const blush = A.contrastRatio('#74667C', '#FFF0F7');
  const cream = A.contrastRatio('#74667C', '#FFF7FB');
  assert.ok(Math.abs(white - 5.34) < 0.01, `muted/white = ${white.toFixed(4)} (S46: 5.34)`);
  assert.ok(Math.abs(blush - 4.84) < 0.01, `muted/blush-50 = ${blush.toFixed(4)} (S46: 4.84)`);
  assert.ok(Math.abs(cream - 5.07) < 0.01, `muted/cream = ${cream.toFixed(4)} (S46: 5.07)`);
  // And the S46 claim the PRE-fix inks failed: the old #8A7B93 measured 3.94 on white.
  const old = A.contrastRatio('#8A7B93', '#FFFFFF');
  assert.ok(old < 4.5, `the pre-S46 muted ink = ${old.toFixed(4)} - under AA, as documented`);
});

test('house calibration S51: the chip inks reproduce 4.75/4.77/4.76 on their declared grounds', () => {
  // style.css :root comment: "After: ok 4.75 on mint-100, warn 4.77 on butter-100, fail 4.76 on #FFE3E3"
  const ok = A.contrastRatio('#2B7665', '#D7F7EE');
  const warn = A.contrastRatio('#906400', '#FFF4D1');
  const fail = A.contrastRatio('#B9372A', '#FFE3E3');
  assert.ok(Math.abs(ok - 4.75) < 0.01, `ok/mint-100 = ${ok.toFixed(4)} (S51: 4.75)`);
  assert.ok(Math.abs(warn - 4.77) < 0.01, `warn/butter-100 = ${warn.toFixed(4)} (S51: 4.77)`);
  assert.ok(Math.abs(fail - 4.76) < 0.01, `fail/#FFE3E3 = ${fail.toFixed(4)} (S51: 4.76)`);
  // The S51 claim: every ink also clears 4.5 on blush-50 + white.
  for (const ink of ['#2B7665', '#906400', '#B9372A']) {
    assert.ok(A.contrastRatio(ink, '#FFF0F7') >= 4.5, `${ink} must clear blush-50`);
    assert.ok(A.contrastRatio(ink, '#FFFFFF') >= 4.5, `${ink} must clear white`);
  }
});

test('house calibration S59: the accent-ink/danger inks reproduce 5.66/5.62 on white', () => {
  // style.css S59 comment: "#C2255C ... 5.66 white" + "#C62828: 5.62 white"
  const accentInk = A.contrastRatio('#C2255C', '#FFFFFF');
  const danger = A.contrastRatio('#C62828', '#FFFFFF');
  assert.ok(Math.abs(accentInk - 5.66) < 0.01, `accent-ink/white = ${accentInk.toFixed(4)} (S59: 5.66)`);
  assert.ok(Math.abs(danger - 5.62) < 0.01, `danger/white = ${danger.toFixed(4)} (S59: 5.62)`);
  // The S59 claim the brand pink failed as TEXT: #FF5C93 measured 2.40-2.91 on light grounds.
  assert.ok(A.contrastRatio('#FF5C93', '#FFFFFF') < 3.0, 'the brand pink as text fails even 3.0 on white (S59 stance)');
});

// ---------------------------------------------------------------------------
// 2. wcagLevel variants + parseColor/composite/flatten
// ---------------------------------------------------------------------------

test('wcagLevel: normal text - #767676/white is AA but not AAA; black/white is AAA', () => {
  const classic = A.wcagLevel('#767676', '#FFFFFF');
  assert.equal(classic.ratio >= 4.5, true);
  assert.equal(classic.aa, true);
  assert.equal(classic.aaa, false);
  assert.equal(classic.pass, true); // the product bar is AA: pass === aa
  assert.equal(classic.level, 'AA');
  assert.equal(classic.warning, null);
  const max = A.wcagLevel('#000000', '#FFFFFF');
  assert.equal(max.aaa, true);
  assert.equal(max.level, 'AAA');
  assert.equal(max.pass, true);
});

test('wcagLevel: large-text variant rides the 3.0 threshold', () => {
  const large = A.wcagLevel('#5A5A5A', '#000000', { large: true });
  assert.equal(large.aa, true); // 3.04 >= 3.0
  assert.equal(large.large, true);
  const notLarge = A.wcagLevel('#5A5A5A', '#000000');
  assert.equal(notLarge.aa, false); // 3.04 < 4.5 as normal text
  // AAA large = 4.5 (1.4.6): a 4.6 pair is AAA as large text.
  const aaaLarge = A.wcagLevel('#767676', '#FFFFFF', { large: true });
  assert.equal(aaaLarge.aaa, true);
  assert.equal(aaaLarge.level, 'AAA');
});

test('wcagLevel: non-text rides 3.0 and NEVER reports aaa (WCAG has no AAA non-text criterion)', () => {
  const nt = A.wcagLevel('#5A5A5A', '#000000', { nonText: true });
  assert.equal(nt.nonText, true);
  assert.equal(nt.aa, true); // 3.04 >= 3.0 (1.4.11)
  assert.equal(nt.aaa, false); // documented: no AAA non-text counterpart
  const ntFail = A.wcagLevel('#FFE1EF', '#FFFFFF', { nonText: true });
  assert.equal(ntFail.aa, false); // 1.22 < 3.0
  assert.equal(ntFail.level, 'fail');
});

test('wcagLevel: junk colors degrade to { ratio: null, pass: false, warning } - never throw', () => {
  const r = A.wcagLevel('#GGGGGG', '#FFFFFF');
  assert.equal(r.ratio, null);
  assert.equal(r.pass, false);
  assert.equal(r.level, null);
  assert.ok(typeof r.warning === 'string' && r.warning.length > 0);
  // opts type-contract violation is a loud refusal.
  assert.throws(() => A.wcagLevel('#000', '#fff', 42), TypeError);
});

test('parseColor: hex3/4/6/8 + rgb()/rgba() + percentages + transparent + case/whitespace', () => {
  assert.deepEqual(A.parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(A.parseColor('#FFF'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(A.parseColor('  #4a3b52  '), { r: 74, g: 59, b: 82, a: 1 });
  assert.deepEqual(A.parseColor('#ffffff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(A.parseColor('#2b7665'), { r: 43, g: 118, b: 101, a: 1 });
  assert.deepEqual(A.parseColor('rgb(255, 128, 0)'), { r: 255, g: 128, b: 0, a: 1 });
  assert.deepEqual(A.parseColor('rgba(255, 92, 147, .40)'), { r: 255, g: 92, b: 147, a: 0.4 });
  assert.deepEqual(A.parseColor('rgba(255, 255, 255, 0.96)'), { r: 255, g: 255, b: 255, a: 0.96 });
  assert.deepEqual(A.parseColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });
  assert.deepEqual(A.parseColor('rgb(100%, 0%, 0%)'), { r: 255, g: 0, b: 0, a: 1 });
  // 4/8-digit hex alpha ('8' doubles to '88' = 136; '80' = 128).
  assert.deepEqual(A.parseColor('#fff8'), { r: 255, g: 255, b: 255, a: 136 / 255 });
  assert.deepEqual(A.parseColor('#ffffff80'), { r: 255, g: 255, b: 255, a: 128 / 255 });
  // Parsed-object pass-through.
  assert.deepEqual(A.parseColor({ r: 10, g: 20, b: 30 }), { r: 10, g: 20, b: 30, a: 1 });
});

test('parseColor: junk -> null (never throws)', () => {
  for (const junk of ['#GGG', '#12345', 'nope', '', '   ', 42, null, undefined, {}, [], 'rgb(1,2)', 'rgb(1,2,3,4,5)']) {
    assert.equal(A.parseColor(junk), null, `parseColor(${JSON.stringify(junk)}) must be null`);
  }
});

test('composite/flattenColor: alpha-over math + the panel-over-cream stance', () => {
  // rgba(255,255,255,.96) over cream #FFF7FB - the panel rides the page.
  const flat = A.flattenColor('rgba(255, 255, 255, .96)', '#FFF7FB');
  assert.ok(flat.r > 254.5 && flat.g > 254 && flat.b > 254.5, `panel flat = ${JSON.stringify(flat)} - effectively white`);
  // Opaque pass-through; translucent-over-translucent is refused (the cascade resolves it first).
  assert.deepEqual(A.flattenColor('#FF0000', '#00FF00'), { r: 255, g: 0, b: 0, a: 1 });
  assert.equal(A.flattenColor('rgba(0, 0, 0, .5)', 'rgba(0, 0, 0, .5)'), null);
  assert.equal(A.flattenColor('#GGG', '#FFF'), null);
  // composite: half black over white = mid gray.
  const comp = A.composite('rgba(0, 0, 0, .5)', '#FFFFFF');
  assert.ok(Math.abs(comp.r - 127.5) < 0.01 && Math.abs(comp.g - 127.5) < 0.01, `composite = ${JSON.stringify(comp)}`);
});

// ---------------------------------------------------------------------------
// 3. parseTokenTable + resolveToken over the REAL style.css
// ---------------------------------------------------------------------------

test('parseTokenTable over the REAL style.css: non-empty + the known tokens ride', () => {
  assert.ok(Object.keys(tokens).length >= 30, `token table has ${Object.keys(tokens).length} entries`);
  // The :root semantic roles (var() indirection kept raw - resolution is resolveToken's job).
  assert.equal(tokens['--nc-bg'], 'var(--cream)');
  assert.equal(tokens['--nc-text'], 'var(--ink)');
  assert.equal(tokens['--nc-text-soft'], 'var(--ink-soft)');
  assert.equal(tokens['--nc-text-muted'], 'var(--muted)');
  assert.equal(tokens['--nc-surface'], '#FFFFFF');
  assert.equal(tokens['--nc-on-accent'], '#FFFFFF');
  assert.equal(tokens['--nc-panel'], 'rgba(255, 255, 255, .96)');
  assert.equal(tokens['--nc-accent-ink'], '#C2255C');
  assert.equal(tokens['--nc-danger'], '#C62828');
  assert.equal(tokens['--nc-status-ok'], '#2B7665');
  assert.equal(tokens['--nc-status-warn'], '#906400');
  assert.equal(tokens['--nc-status-fail'], '#B9372A');
  // The palette tokens the roles ride.
  assert.equal(tokens['--cream'], '#FFF7FB');
  assert.equal(tokens['--ink'], '#4A3B52');
  assert.equal(tokens['--ink-soft'], '#6B5A75');
  assert.equal(tokens['--muted'], '#74667C');
  assert.equal(tokens['--pink'], '#FF5C93');
  assert.equal(tokens['--pink-deep'], '#E84A80');
  assert.equal(tokens['--line'], '#FFE1EF');
  assert.equal(tokens['--line-strong'], '#FFC9DE');
  assert.equal(tokens['--mint-100'], '#D7F7EE');
  assert.equal(tokens['--butter-100'], '#FFF4D1');
  assert.equal(tokens['--blush-50'], '#FFF0F7');
  assert.equal(tokens['--blush-100'], '#FFE1EF');
});

test('parseTokenTable: FIRST definition in file order wins (the default theme, the S43/S46/S51 stance)', () => {
  // The prefers-contrast: more block re-points --nc-bg LATER in the file
  // (#FFFFFF); first-wins must yield the DEFAULT theme's var(--cream).
  assert.equal(tokens['--nc-bg'], 'var(--cream)');
  assert.equal(tokens['--nc-text'], 'var(--ink)'); // HC re-point is #1F1423
  // The HC block's re-pointed values must NOT have won.
  assert.notEqual(tokens['--nc-accent'], '#C2255C'); // default rides var(--pink)
});

test('parseTokenTable: comments are stripped first (the S91/S99 census stance)', () => {
  // The :root audit prose mentions "--nc-accent:" inside comments - those
  // must NOT parse as tokens. A synthetic probe: a fake token in a comment.
  const probe = A.parseTokenTable('/* --fake-token: #123456; */ --real: #fff;');
  assert.equal(probe['--fake-token'], undefined);
  assert.equal(probe['--real'], '#fff');
  // The real file's comment prose ("--nc-accent-ink is the text-ink
  // counterpart ... clears all of them: 5.66 white") must not leak values.
  assert.equal(tokens['--nc-accent-ink'], '#C2255C'); // the real declaration, not prose
});

test('parseTokenTable: junk tolerance + the loud refusals', () => {
  // Empty value degrades (skipped, warned via opts.warn), never throws.
  const warns = [];
  const t = A.parseTokenTable('--x:; --y: #fff;', { warn: (m) => warns.push(m) });
  assert.equal(t['--x'], undefined);
  assert.equal(t['--y'], '#fff');
  assert.equal(warns.length, 1);
  // Type-contract violations ARE loud refusals.
  assert.throws(() => A.parseTokenTable(42), TypeError);
  assert.throws(() => A.parseTokenTable(null), TypeError);
  // Determinism: same input -> deep-equal output.
  assert.deepEqual(A.parseTokenTable(cssText), tokens);
  assert.ok(deepFrozen(tokens), 'the token table is deep-frozen');
});

test('resolveToken: var() chains resolve to raw values; missing/cyclic/fallback paths warn', () => {
  assert.equal(A.resolveToken('--nc-bg', tokens), '#FFF7FB'); // via --cream
  assert.equal(A.resolveToken('--nc-text', tokens), '#4A3B52'); // via --ink
  assert.equal(A.resolveToken('--nc-text-muted', tokens), '#74667C'); // via --muted
  assert.equal(A.resolveToken('--nc-accent', tokens), '#FF5C93'); // via --pink
  assert.equal(A.resolveToken('--nc-status-ok', tokens), '#2B7665'); // raw hex
  // Missing token -> null + warning.
  const warns = [];
  assert.equal(A.resolveToken('--nc-nope', tokens, { warn: (m) => warns.push(m) }), null);
  assert.equal(warns.length, 1);
  // Cycle -> null + warning.
  const cyc = { '--a': 'var(--b)', '--b': 'var(--a)' };
  const cycWarns = [];
  assert.equal(A.resolveToken('--a', cyc, { warn: (m) => cycWarns.push(m) }), null);
  assert.equal(cycWarns.length, 1);
  // Single-level fallback rides.
  const fb = { '--x': 'var(--missing, #123456)' };
  assert.equal(A.resolveToken('--x', fb), '#123456');
});

// ---------------------------------------------------------------------------
// 4. auditTokenPairs over the REAL table + the frozen census
// ---------------------------------------------------------------------------

test('TOKEN_PAIRS census: frozen data, 27 pairs, 5 categories, token/raw specs', () => {
  assert.equal(A.TOKEN_PAIRS.length, 27);
  const cats = new Set(A.TOKEN_PAIRS.map((p) => p.category));
  assert.deepEqual([...cats].sort(), ['accent-ink', 'border', 'on-accent', 'status-chip', 'text-on-page']);
  for (const p of A.TOKEN_PAIRS) {
    assert.ok(p.fg.startsWith('--') || p.fg.startsWith('#'), `fg spec ${p.fg}`);
    assert.ok(p.bg.startsWith('--') || p.bg.startsWith('#'), `bg spec ${p.bg}`);
    assert.ok(typeof p.note === 'string' && p.note.length > 0, `pair ${p.fg}/${p.bg} carries its source note`);
  }
  // The border category rides the nonText flag; the text/chip categories don't.
  assert.ok(A.TOKEN_PAIRS.filter((p) => p.nonText === true).every((p) => p.category === 'border'));
  assert.ok(deepFrozen(A.TOKEN_PAIRS), 'the census is frozen data');
});

test('auditTokenPairs over the REAL table: summary honesty + deterministic + frozen', () => {
  const run1 = A.auditTokenPairs(tokens);
  const run2 = A.auditTokenPairs(tokens);
  assert.deepEqual(run1, run2, 'the harness is deterministic');
  assert.equal(run1.summary.total, 27);
  assert.equal(run1.summary.passed + run1.summary.failed, 27);
  assert.equal(run1.summary.fails.length, run1.summary.failed);
  for (const r of run1.results) {
    assert.ok(r.ratio === null || (typeof r.ratio === 'number' && r.ratio >= 1), `ratio ${r.ratio} for ${r.fg}/${r.bg}`);
    assert.equal(r.pass, r.aa, 'pass === aa (the product bar is AA)');
    assert.ok(['AAA', 'AA', 'large-only', 'fail', null].includes(r.level), `level ${r.level}`);
  }
  assert.ok(deepFrozen(run1) && deepFrozen(run1.results) && deepFrozen(run1.summary), 'outputs deep-frozen');
  // Inputs never mutated (frozen-input purity).
  assert.deepEqual(A.auditTokenPairs(tokens).summary, run1.summary);
});

test('auditTokenPairs: the S46/S51/S59-audited pairs all PASS AA (the nine rounds hold)', () => {
  const { results } = A.auditTokenPairs(tokens);
  const byKey = new Map(results.map((r) => [`${r.fg}|${r.bg}`, r]));
  const passing = [
    '--nc-text|--nc-bg', '--nc-text|--nc-surface', '--nc-text|--nc-panel',
    '--nc-text-soft|--nc-bg', '--nc-text-soft|--nc-surface', '--nc-text-soft|--nc-panel',
    '--nc-text-muted|--nc-bg', '--nc-text-muted|--nc-surface', '--nc-text-muted|--nc-panel',
    '--nc-status-ok|--mint-100', '--nc-status-warn|--butter-100', '--nc-status-fail|#FFE3E3',
    '--nc-status-ok|--blush-50', '--nc-status-warn|--blush-50', '--nc-status-fail|--blush-50',
    '--nc-status-ok|--nc-surface', '--nc-status-warn|--nc-surface', '--nc-status-fail|--nc-surface',
    '--nc-accent-ink|--nc-surface', '--nc-accent-ink|--nc-bg', '--nc-accent-ink|--blush-50', '--nc-accent-ink|--blush-100'
  ];
  for (const key of passing) {
    const r = byKey.get(key);
    assert.ok(r, `pair ${key} must be in the census`);
    assert.equal(r.pass, true, `${key} ratio ${r.ratio?.toFixed(2)} must pass AA (the S46/S51/S59 stance)`);
  }
});

test('auditTokenPairs: the on-accent button pairs FAIL AA on the default theme (the honest S103-B seed)', () => {
  const { results } = A.auditTokenPairs(tokens);
  const byKey = new Map(results.map((r) => [`${r.fg}|${r.bg}`, r]));
  const onPink = byKey.get('--nc-on-accent|--nc-accent');
  const onDeep = byKey.get('--nc-on-accent|--nc-accent-deep');
  // White on the brand pink: 2.92 - under even the 3.0 large-text floor.
  assert.equal(onPink.pass, false);
  assert.ok(onPink.ratio < 3.0, `on-accent/--nc-accent = ${onPink.ratio.toFixed(2)} (the S59 brand-pink trade-off)`);
  assert.equal(onPink.level, 'fail');
  // White on the deep accent: 3.67 - AA-large/non-text only, under 4.5.
  assert.equal(onDeep.pass, false);
  assert.ok(onDeep.ratio >= 3.0 && onDeep.ratio < 4.5, `on-accent/--nc-accent-deep = ${onDeep.ratio.toFixed(2)}`);
  assert.equal(onDeep.level, 'large-only');
  // The summary lists them honestly (they seed the S103-B adjudication).
  const failKeys = new Set(A.auditTokenPairs(tokens).summary.fails.map((r) => `${r.fg}|${r.bg}`));
  assert.ok(failKeys.has('--nc-on-accent|--nc-accent'));
  assert.ok(failKeys.has('--nc-on-accent|--nc-accent-deep'));
});

test('auditTokenPairs: the border pairs fail the 1.4.11 3.0 threshold honestly (the adjudication is S103-B)', () => {
  const { results } = A.auditTokenPairs(tokens);
  const byKey = new Map(results.map((r) => [`${r.fg}|${r.bg}`, r]));
  const border = byKey.get('--nc-border|--nc-surface');
  assert.equal(border.nonText, true);
  assert.ok(border.ratio < 3.0, `border/white = ${border.ratio.toFixed(2)} - the pastel border tier is under 3.0`);
  assert.equal(border.pass, false);
  assert.equal(border.level, 'fail');
});

test('auditTokenPairs: a deliberately failing pair fails; junk pairs degrade with warnings, never throw', () => {
  // White on white: ratio 1, fails everything.
  const r1 = A.auditTokenPairs(tokens, [{ fg: '#FFFFFF', bg: '#FFFFFF', category: 'probe' }]);
  assert.equal(r1.results[0].ratio, 1);
  assert.equal(r1.results[0].pass, false);
  assert.equal(r1.results[0].level, 'fail');
  assert.equal(r1.summary.failed, 1);
  // A junk value in the table degrades with a warning (never throws).
  const junkTokens = A.parseTokenTable('--nc-text: not-a-color; --nc-surface: #FFFFFF;');
  const warns = [];
  const r2 = A.auditTokenPairs(junkTokens, [{ fg: '--nc-text', bg: '--nc-surface', category: 'probe' }], { warn: (m) => warns.push(m) });
  assert.equal(r2.results[0].ratio, null);
  assert.equal(r2.results[0].pass, false); // a junk pair is NOT a pass
  assert.ok(typeof r2.results[0].warning === 'string' && r2.results[0].warning.length > 0);
  assert.equal(r2.warnings.length, 1);
  assert.equal(warns.length, 1);
  // A missing token degrades too.
  const r3 = A.auditTokenPairs(tokens, [{ fg: '--nc-does-not-exist', bg: '--nc-surface', category: 'probe' }]);
  assert.equal(r3.results[0].ratio, null);
  assert.equal(r3.results[0].pass, false);
  assert.ok(r3.results[0].warning.includes('--nc-does-not-exist'));
});

test('auditTokenPairs: the panel flattening stance (the S46 "white+panel" measurement)', () => {
  // The translucent panel rides the page: text on --nc-panel must measure
  // ~the same as text on white (the S46 note measured white+panel 5.34).
  const { results } = A.auditTokenPairs(tokens);
  const byKey = new Map(results.map((r) => [`${r.fg}|${r.bg}`, r]));
  const onPanel = byKey.get('--nc-text-muted|--nc-panel');
  const onWhite = byKey.get('--nc-text-muted|--nc-surface');
  assert.ok(Math.abs(onPanel.ratio - onWhite.ratio) < 0.05, `panel ${onPanel.ratio.toFixed(2)} vs white ${onWhite.ratio.toFixed(2)} - the flattening stance holds`);
  // And the panel pair passes AA (the S46 muted pass).
  assert.equal(onPanel.pass, true);
});

test('auditTokenPairs: type-contract violations are loud refusals', () => {
  assert.throws(() => A.auditTokenPairs('not-a-table'), TypeError);
  assert.throws(() => A.auditTokenPairs(tokens, 'not-an-array'), TypeError);
  // Default pairs = the frozen census.
  assert.equal(A.auditTokenPairs(tokens).summary.total, A.TOKEN_PAIRS.length);
});

// ---------------------------------------------------------------------------
// 5. the WCAG 2.2 AA checklist spine
// ---------------------------------------------------------------------------

const CHECKLIST_IDS = [
  '1.1.1', '1.2.1', '1.2.2', '1.2.3', '1.3.1', '1.3.2', '1.3.3', '1.4.1', '1.4.2',
  '2.1.1', '2.1.2', '2.1.4', '2.2.1', '2.2.2', '2.3.1', '2.4.1', '2.4.2', '2.4.3', '2.4.4',
  '2.5.1', '2.5.2', '2.5.3', '2.5.4', '3.1.1', '3.2.1', '3.2.2', '3.2.6', '3.3.1', '3.3.2', '3.3.7', '4.1.2',
  '1.2.4', '1.2.5', '1.3.4', '1.3.5', '1.4.3', '1.4.4', '1.4.5', '1.4.10', '1.4.11', '1.4.12', '1.4.13',
  '2.4.5', '2.4.6', '2.4.7', '2.4.11', '2.5.7', '2.5.8',
  '3.1.2', '3.2.3', '3.2.4', '3.3.3', '3.3.4', '3.3.8', '4.1.3'
];

test('WCAG_CHECKLIST: the 55-criterion spine (31 A + 24 AA, the exact WCAG 2.2 roster)', () => {
  assert.equal(A.WCAG_CHECKLIST.length, 55);
  assert.deepEqual(A.WCAG_CHECKLIST.map((i) => i.id), CHECKLIST_IDS, 'the criterion roster matches the WCAG 2.2 A+AA list');
  const aCount = A.WCAG_CHECKLIST.filter((i) => i.level === 'A').length;
  const aaCount = A.WCAG_CHECKLIST.filter((i) => i.level === 'AA').length;
  assert.equal(aCount, 31);
  assert.equal(aaCount, 24);
  // 4.1.1 Parsing was REMOVED in 2.2 - it must not be in the spine.
  assert.ok(!A.WCAG_CHECKLIST.some((i) => i.id === '4.1.1'), '4.1.1 removed in 2.2');
  // The six A/AA criteria new in 2.2 carry the flag; the AAA ones are out of scope.
  const newFlags = A.WCAG_CHECKLIST.filter((i) => i.newIn22).map((i) => i.id).sort();
  assert.deepEqual(newFlags, ['2.4.11', '2.5.7', '2.5.8', '3.2.6', '3.3.7', '3.3.8']);
  assert.ok(deepFrozen(A.WCAG_CHECKLIST), 'the checklist is frozen data');
});

test('WCAG_CHECKLIST: every item carries the stance grammar + source + verify hook', () => {
  const stanceRe = /^(pass|deferred:.+|n\/a:.+)$/;
  for (const item of A.WCAG_CHECKLIST) {
    assert.ok(typeof item.id === 'string' && /^\d+\.\d+\.\d+$/.test(item.id), `id ${item.id}`);
    assert.ok(typeof item.name === 'string' && item.name.length > 0, `${item.id} name`);
    assert.ok(item.level === 'A' || item.level === 'AA', `${item.id} level`);
    assert.ok(stanceRe.test(item.stance), `${item.id} stance "${item.stance.slice(0, 40)}..." violates the grammar`);
    assert.ok(typeof item.stanceSource === 'string' && item.stanceSource.length > 0, `${item.id} stanceSource`);
    assert.ok(typeof item.verify === 'string' && item.verify.length > 0, `${item.id} verify hook (the S103-B auditor's mirror)`);
  }
});

test('WCAG_CHECKLIST: the seeded stances match the audit docs (S83/S91/S99 + the product facts)', () => {
  const byId = new Map(A.WCAG_CHECKLIST.map((i) => [i.id, i]));
  // 2.1.1: the S91 timeline.js mini-map deferral (READ-ONLY stance).
  const kb = byId.get('2.1.1');
  assert.ok(kb.stance.startsWith('deferred:'), '2.1.1 rides the documented deferral');
  assert.ok(kb.stance.includes('mini-map') && kb.stance.includes('S91'), '2.1.1 cites the S91 mini-map deferral');
  // 1.4.3: the S46/S51/S59 token work = pass (the ui-wiring pins stand).
  assert.equal(byId.get('1.4.3').stance, 'pass');
  assert.ok(byId.get('1.4.3').verify.includes('auditTokenPairs'), '1.4.3 verify rides the harness');
  // 4.1.3: the house aria-live stance = pass (the deliberate-silence notes ride).
  assert.equal(byId.get('4.1.3').stance, 'pass');
  // 3.3.1/3.3.3: the S91/S99 dim8 error-path walks = pass.
  assert.equal(byId.get('3.3.1').stance, 'pass');
  assert.equal(byId.get('3.3.3').stance, 'pass');
  // 2.5.8: new in 2.2, deferred - the engine ships the 24x24 gate.
  const ts = byId.get('2.5.8');
  assert.ok(ts.stance.startsWith('deferred:') && ts.newIn22 === true);
  assert.ok(ts.stance.includes('24x24'), '2.5.8 cites the 24x24 gate');
  // The no-media / no-auth product facts.
  assert.ok(byId.get('1.2.1').stance.startsWith('n/a:'), '1.2.1 n/a (no app-owned media)');
  assert.ok(byId.get('3.3.8').stance.startsWith('n/a:'), '3.3.8 n/a (no authentication)');
  assert.ok(byId.get('2.2.1').stance.startsWith('n/a:'), '2.2.1 n/a (no time limits)');
  // 3.1.1: the static lang attribute deferral (the i18n machinery shape).
  assert.ok(byId.get('3.1.1').stance.startsWith('deferred:') && byId.get('3.1.1').stance.includes('lang'), '3.1.1 rides the lang deferral');
  // Untouched criteria are honestly deferred - never a fake pass.
  assert.ok(byId.get('1.3.2').stance.startsWith('deferred:'), 'untouched 1.3.2 stays deferred');
});

test('WCAG_22_FACTS: the 86/31/24/31 fact table + the nine new + the removal', () => {
  const f = A.WCAG_22_FACTS;
  assert.equal(f.version, '2.2');
  assert.equal(f.total, 86);
  assert.equal(f.levelA, 31);
  assert.equal(f.levelAA, 24);
  assert.equal(f.levelAAA, 31);
  assert.equal(f.aaConformanceScope, 55);
  assert.equal(f.newIn22.length, 9);
  assert.deepEqual(f.newIn22, ['2.4.11', '2.4.12', '2.4.13', '2.5.7', '2.5.8', '3.2.6', '3.3.7', '3.3.8', '3.3.9']);
  assert.deepEqual(f.removedIn22, ['4.1.1']);
  // The facts match the checklist spine.
  assert.equal(f.levelA, A.WCAG_CHECKLIST.filter((i) => i.level === 'A').length);
  assert.equal(f.levelAA, A.WCAG_CHECKLIST.filter((i) => i.level === 'AA').length);
  assert.ok(deepFrozen(f));
});

// ---------------------------------------------------------------------------
// 6. the S104 target model + the prefers-contrast stance + 2.5.8 target size
// ---------------------------------------------------------------------------

test('paletteTargets("default"): the AA bar - target === floor per role', () => {
  const t = A.paletteTargets('default');
  assert.equal(t.theme, 'default');
  assert.equal(t.bar, 'AA');
  assert.equal(t.roles.length, 10);
  for (const role of t.roles) {
    assert.equal(role.target, role.floor, `role ${role.role}: the default bar is the floor`);
    assert.ok(Array.isArray(role.grounds) && role.grounds.length > 0, `role ${role.role} grounds`);
    assert.ok(typeof role.note === 'string' && role.note.length > 0, `role ${role.role} note`);
  }
  assert.equal(t.referenceMeasures, null);
  assert.ok(deepFrozen(t) && deepFrozen(t.roles), 'frozen outputs');
});

test('paletteTargets("high-contrast"): the AAA bar - 7.0 text targets, the documented exceptions ride', () => {
  const t = A.paletteTargets('high-contrast');
  assert.equal(t.bar, 'AAA');
  const byRole = new Map(t.roles.map((r) => [r.role, r]));
  assert.equal(byRole.get('text').target, 7.0);
  assert.equal(byRole.get('text-soft').target, 7.0);
  assert.equal(byRole.get('text-muted').target, 7.0);
  assert.equal(byRole.get('text').floor, 4.5); // the floor stays the hard bar
  // The accent-ink brand trade-off: documented NOT-achievable note.
  assert.ok(byRole.get('accent-ink').note.includes('NOT achievable'), 'the accent-ink trade-off is documented');
  // The borders: 3.0 is BOTH floor and target (no AAA non-text criterion).
  assert.equal(byRole.get('border').floor, 3.0);
  assert.equal(byRole.get('border').target, 3.0);
  assert.equal(byRole.get('border').nonText, true);
  // Every role: floor <= target.
  for (const role of t.roles) {
    assert.ok(role.floor <= role.target, `role ${role.role}: floor <= target`);
  }
  // The S19-B reference measures ride (the S104 verification baseline).
  assert.equal(t.referenceMeasures.text, 17.8);
  assert.equal(t.referenceMeasures.whiteOnAccentDeep, 7.7);
  assert.ok(t.referenceMeasures.source.includes('prefers-contrast'), 'the reference rides the S19-B block');
});

test('paletteTargets: unknown theme is a loud refusal (RangeError)', () => {
  assert.throws(() => A.paletteTargets('dark'), RangeError);
  assert.throws(() => A.paletteTargets(null), RangeError);
  assert.throws(() => A.paletteTargets(), RangeError);
});

test('PREFERS_CONTRAST: the media-query stance model as data', () => {
  const pc = A.PREFERS_CONTRAST;
  assert.equal(pc.query, '(prefers-contrast: more)');
  assert.ok(pc.detection.includes('matchMedia'), 'the GUI-side detection shape rides');
  assert.ok(pc.stance.includes('S105-B') && pc.stance.includes('FIRST RUN'), 'the first-run stance (the user choice wins) rides');
  assert.ok(pc.darkMode.includes('S19-B'), 'the dark-mode stance rides (the documented no-inversion position)');
  assert.ok(deepFrozen(pc));
});

test('TARGET_SIZE + meetsTargetSize: the 2.5.8 24x24 gate with boundaries 23/24/25', () => {
  assert.equal(A.TARGET_SIZE.criterion, '2.5.8');
  assert.equal(A.TARGET_SIZE.minWidth, 24);
  assert.equal(A.TARGET_SIZE.minHeight, 24);
  assert.equal(A.TARGET_SIZE.newIn22, true);
  assert.equal(A.TARGET_SIZE.exceptions.length, 5); // Spacing/Equivalent/Inline/UA/Essential
  // The boundaries (the >= stance).
  assert.equal(A.meetsTargetSize(24, 24), true);
  assert.equal(A.meetsTargetSize(23, 24), false);
  assert.equal(A.meetsTargetSize(24, 23), false);
  assert.equal(A.meetsTargetSize(25, 25), true);
  assert.equal(A.meetsTargetSize(23.999, 24), false);
  assert.equal(A.meetsTargetSize(24.001, 24), true);
  // Junk degrades fail-safe (an unmeasured target is not a passing target).
  assert.equal(A.meetsTargetSize(NaN, 24), false);
  assert.equal(A.meetsTargetSize('24', 24), false);
  assert.equal(A.meetsTargetSize(null, 24), false);
  assert.equal(A.meetsTargetSize(-1, 24), false);
  assert.equal(A.meetsTargetSize(24, Infinity), false);
  assert.ok(deepFrozen(A.TARGET_SIZE));
});

// ---------------------------------------------------------------------------
// 7. engine discipline (the house contract)
// ---------------------------------------------------------------------------

test('engine discipline: pure ESM - zero imports, no DOM, no node built-ins (source scan)', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'accessibility.js'), 'utf8');
  // Scan the CODE, not the prose: strip /* */ comments + // line comments
  // (the header carries the contract words - "import-safe" etc. - as prose).
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
  // Statement-shaped scans (the checklist stance strings legitimately carry
  // the WORDS "import"/"window" - e.g. "pxio import report", "single-window
  // desktop app" - so the scan matches USAGE shapes, not prose tokens).
  assert.ok(!/(^|\n)\s*import[\s{'"]/.test(code), 'the engine imports nothing (dependency-free, import-safe)');
  assert.ok(!/\brequire\s*\(/.test(code), 'no require()');
  assert.ok(!/\b(document|window|navigator)\s*\./.test(code), 'no DOM global access');
  assert.ok(!/['"]node:/.test(code), 'no node built-in specifiers');
  assert.ok(!/Math\.random|Date\.now|performance\.now/.test(code), 'no randomness/time - deterministic');
  // The header carries the contract (the house engine-header discipline).
  assert.ok(src.includes('WCAG'), 'the header references WCAG');
  assert.ok(src.includes('parseTokenTable'), 'the header documents the token-extraction contract');
  assert.ok(src.includes('AUDIT-S83') && src.includes('AUDIT-S91') && src.includes('AUDIT-S99'), 'the checklist seeding sources ride');
});

test('engine discipline: every frozen export is deep-frozen + outputs survive mutation attempts', () => {
  for (const data of [A.WCAG_THRESHOLDS, A.WCAG_22_FACTS, A.TOKEN_PAIRS, A.WCAG_CHECKLIST, A.PALETTE_ROLES, A.HC_REFERENCE_MEASURES, A.PREFERS_CONTRAST, A.TARGET_SIZE]) {
    assert.ok(deepFrozen(data), `${Object.keys(data)[0]} is deep-frozen`);
  }
  // Mutation attempts on frozen outputs fail silently (non-strict) / loudly (strict) -
  // the engine's outputs never carry mutable state.
  const { results } = A.auditTokenPairs(tokens);
  assert.ok(results.every(deepFrozen));
  // Determinism across separate module-level calls.
  assert.deepEqual(A.auditTokenPairs(tokens).summary, A.auditTokenPairs(tokens).summary);
});