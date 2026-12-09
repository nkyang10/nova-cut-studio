// tests/hctokens.test.mjs - Sprint 104-A (task-165): high-contrast theme
// engine suite (hermetic). hctokens.js is pure ESM whose SOLE import is
// ./accessibility.js - every function is tested directly - no DOM, no ffmpeg,
// no Electron. The TWO composition sources are READ-ONLY: renderer/css/
// style.css (the drift-pin source + the S19-B block extraction) - the test
// side does the fs read (the engine stays hermetic), the S43/S46/S51
// drift-pin precedent.
//
// Calibration: the HC palette is pinned against the S19-B block's own
// measured stances (HC_REFERENCE_MEASURES: 17.8/12.9/9.8/7.7/5.7, the
// ">= 3" borders + ">= 7" status-chip stances), the S103-A census baseline
// (22/5 on the default table), and the engine's own gate (the HC palette
// passes its floors with zero fails).
//
// NODE.TEST TRAP: test(name, fn) takes EXACTLY two args - the four-arg form
// passes vacuously. Every test below has exactly two.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const H = await core('hctokens');
const A = await core('accessibility');

// The REAL style.css (test-side read - the engine never touches disk).
const CSS_PATH = nodePath.join(ROOT, 'renderer', 'css', 'style.css');
const cssText = fs.readFileSync(CSS_PATH, 'utf8');
const fullTable = A.parseTokenTable(cssText);

// The engine's own source (the import-purity pin).
const ENGINE_PATH = nodePath.join(ROOT, 'renderer', 'js', 'hctokens.js');
const engineSrc = fs.readFileSync(ENGINE_PATH, 'utf8');

// Deep-freeze check (the accessibility.test.mjs pattern).
const deepFrozen = (o) => {
  if (o === null || typeof o !== 'object') return true;
  if (!Object.isFrozen(o)) return false;
  return Object.values(o).every(deepFrozen);
};

// Hue of a '#rrggbb' hex (the hue-lock calibration check).
const hue = (hex) => {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  if (mx === mn) return 0;
  let h;
  if (mx === r) h = ((g - b) / (mx - mn)) % 6;
  else if (mx === g) h = 2 + (b - r) / (mx - mn);
  else h = 4 + (r - g) / (mx - mn);
  return (h * 60 + 360) % 360;
};

// The census pair specs a token rides (recomputed from the frozen census -
// the derivation-completeness pin).
const pairsForToken = (token) =>
  A.TOKEN_PAIRS.filter((p) => p.fg === token || p.bg === token).map((p) => `${p.fg} on ${p.bg}`);
const rolesForToken = (token) =>
  A.PALETTE_ROLES.filter((r) => r.fg === token || r.grounds.includes(token)).map((r) => r.role);

// The S19-B block's :root declarations (source-regex extraction - the
// drift-pin precedent), from the REAL style.css.
const s19bMatch = /@media \(prefers-contrast: more\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/.exec(cssText);
const s19bDecls = s19bMatch
  ? [...s19bMatch[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])
  : [];

// ---------------------------------------------------------------------------
// 1. the frozen theme definition shape
// ---------------------------------------------------------------------------

test('THEME_IDS: frozen, exactly [default, high-contrast] (the paletteTargets pair)', () => {
  assert.ok(Array.isArray(H.THEME_IDS));
  assert.deepEqual([...H.THEME_IDS], ['default', 'high-contrast']);
  assert.ok(Object.isFrozen(H.THEME_IDS), 'THEME_IDS is frozen data');
  // The dependency knows exactly these two names (the sets are pinned equal).
  assert.equal(A.paletteTargets('default').theme, 'default');
  assert.equal(A.paletteTargets('high-contrast').theme, 'high-contrast');
  assert.equal(A.paletteTargets('default').bar, 'AA');
  assert.equal(A.paletteTargets('high-contrast').bar, 'AAA');
  assert.throws(() => A.paletteTargets('neon'), RangeError);
});

test('THEMES: the shape { id, labelKey, tokenOverrides } - default empty, HC = the 15-token map', () => {
  assert.ok(deepFrozen(H.THEMES), 'THEMES is deep-frozen');
  assert.deepEqual(Object.keys(H.THEMES), ['default', 'high-contrast']);
  for (const id of H.THEME_IDS) {
    const t = H.THEMES[id];
    assert.equal(t.id, id, `theme ${id} carries its own id`);
    assert.equal(typeof t.labelKey, 'string');
    assert.ok(t.labelKey.length > 0);
    assert.ok(t.tokenOverrides !== null && typeof t.tokenOverrides === 'object');
    assert.ok(deepFrozen(t), `theme ${id} is deep-frozen`);
  }
  // The default theme's tokens are UNTOUCHED (the S59 trade-off stands).
  assert.deepEqual({ ...H.THEMES['default'].tokenOverrides }, {});
  // The HC theme rides the frozen override map (same object, frozen).
  assert.equal(H.THEMES['high-contrast'].tokenOverrides, H.HC_TOKEN_OVERRIDES);
  // The label key refs: provisional house-convention refs (S105-B registers
  // the catalog entries - the engine carries the ref, not the string).
  assert.equal(H.THEMES['default'].labelKey, 'theme.default');
  assert.equal(H.THEMES['high-contrast'].labelKey, 'theme.highContrast');
  assert.deepEqual({ ...H.THEME_LABEL_KEYS }, { 'default': 'theme.default', 'high-contrast': 'theme.highContrast' });
});

test('the HC palette: the 15 frozen hex values, all plain #rrggbb', () => {
  const ov = H.HC_TOKEN_OVERRIDES;
  assert.ok(Object.isFrozen(ov));
  assert.deepEqual(Object.keys(ov), [
    '--nc-bg', '--nc-surface', '--nc-panel',
    '--nc-text', '--nc-text-soft', '--nc-text-muted',
    '--nc-accent', '--nc-accent-deep', '--nc-on-accent',
    '--nc-border', '--nc-border-strong',
    '--nc-accent-ink',
    '--nc-status-ok', '--nc-status-warn', '--nc-status-fail'
  ]);
  assert.deepEqual({ ...ov }, {
    '--nc-bg': '#FFFFFF',
    '--nc-surface': '#FFFFFF',
    '--nc-panel': '#FFFFFF',
    '--nc-text': '#1F1423',
    '--nc-text-soft': '#3A2D42',
    '--nc-text-muted': '#4A3B52',
    '--nc-accent': '#C2255C',
    '--nc-accent-deep': '#A01B47',
    '--nc-on-accent': '#FFFFFF',
    '--nc-border': '#6B5A75',
    '--nc-border-strong': '#4A3B52',
    '--nc-accent-ink': '#A01B47',
    '--nc-status-ok': '#1B5245',
    '--nc-status-warn': '#6B4700',
    '--nc-status-fail': '#8E1B1B'
  });
  for (const [name, value] of Object.entries(ov)) {
    assert.match(value, /^#[0-9A-F]{6}$/, `${name} rides a plain uppercase #rrggbb hex`);
  }
});

test('DEFAULT_THEME_TOKENS: the 27-entry snapshot drift-pinned raw-for-raw against style.css', () => {
  const snap = H.DEFAULT_THEME_TOKENS;
  assert.ok(Object.isFrozen(snap));
  assert.equal(Object.keys(snap).length, 27, '15 census-scope --nc-* + 8 var()-ridden palette tokens + 4 census grounds');
  // The drift pin (the S43/S46/S51 precedent): every snapshot entry must
  // raw-equal the shipped CSS first-wins parse (the S19-B media block sits
  // LATER in the file, so first-wins yields the :root baseline). A mismatch
  // means style.css moved - re-read it and consciously re-pin the snapshot.
  for (const [name, value] of Object.entries(snap)) {
    assert.equal(fullTable[name], value, `snapshot drift on ${name}: style.css now says ${fullTable[name]}`);
  }
  // The snapshot covers exactly what the gate measures: every census fg/bg
  // token name is present (the raw literal #FFE3E3 rides the pair spec, not
  // the table).
  for (const p of A.TOKEN_PAIRS) {
    for (const side of [p.fg, p.bg]) {
      if (side.startsWith('--')) {
        assert.ok(Object.prototype.hasOwnProperty.call(snap, side) || !side.startsWith('--nc-'),
          `census side ${side} is not in the snapshot`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 2. the palette derivation (every override serves a pair or a role)
// ---------------------------------------------------------------------------

test('derivation completeness A: every overridden token carries a derivation entry with non-empty serves', () => {
  assert.ok(deepFrozen(H.HC_TOKEN_DERIVATION));
  const derivTokens = H.HC_TOKEN_DERIVATION.map((d) => d.token);
  // Set-equality: the derivation table and the override map cover exactly
  // the same 15 tokens.
  assert.deepEqual([...derivTokens].sort(), [...Object.keys(H.HC_TOKEN_OVERRIDES)].sort());
  for (const d of H.HC_TOKEN_DERIVATION) {
    assert.ok(deepFrozen(d), `derivation entry ${d.token} is frozen`);
    assert.equal(typeof d.source, 'string');
    assert.ok(d.source.length > 0);
    assert.ok(typeof d.note === 'string' && d.note.length > 0, `${d.token} carries its adjudication note`);
    assert.ok(Array.isArray(d.serves.pairs) && d.serves.pairs.length > 0, `${d.token} serves >= 1 census pair`);
    assert.ok(Array.isArray(d.serves.roles) && d.serves.roles.length > 0, `${d.token} serves >= 1 palette role`);
  }
});

test('derivation completeness B: the serves lists recompute set-for-set from the frozen census + roles', () => {
  for (const d of H.HC_TOKEN_DERIVATION) {
    const expectedPairs = pairsForToken(d.token);
    const expectedRoles = rolesForToken(d.token);
    assert.deepEqual([...d.serves.pairs].sort(), [...expectedPairs].sort(),
      `${d.token}: the derivation pair list must equal the census-recomputed list`);
    assert.deepEqual([...d.serves.roles].sort(), [...expectedRoles].sort(),
      `${d.token}: the derivation role list must equal the role-recomputed list`);
  }
});

test('derivation completeness C: the override set is exactly the --nc-* names the census + roles consume', () => {
  // Every --nc-* side/ground the frozen census + palette roles ride MUST be
  // overridden (nothing in scope left behind).
  const consumed = new Set();
  for (const p of A.TOKEN_PAIRS) {
    for (const side of [p.fg, p.bg]) if (side.startsWith('--nc-')) consumed.add(side);
  }
  for (const r of A.PALETTE_ROLES) {
    if (r.fg.startsWith('--nc-')) consumed.add(r.fg);
    for (const g of r.grounds) if (g.startsWith('--nc-')) consumed.add(g);
  }
  assert.deepEqual([...consumed].sort(), [...Object.keys(H.HC_TOKEN_OVERRIDES)].sort(),
    'the census+role --nc-* scope equals the override set (derivation, not guessing)');
  // The documented exclusions: the non---nc-* census grounds stay pastels
  // (the S19-B stance) and the uncensused --nc-* names stay the S19-B
  // block's domain.
  const nonNc = new Set();
  for (const p of A.TOKEN_PAIRS) {
    for (const side of [p.fg, p.bg]) if (!side.startsWith('--nc-')) nonNc.add(side);
  }
  for (const r of A.PALETTE_ROLES) {
    for (const g of r.grounds) if (!g.startsWith('--nc-')) nonNc.add(g);
  }
  assert.deepEqual([...nonNc].sort(), [...H.HC_DERIVATION_EXCLUSIONS.nonNcGrounds.tokens].sort(),
    'the non---nc-* census grounds are exactly the documented exclusions');
  const excluded = H.HC_DERIVATION_EXCLUSIONS.uncensusedNcTokens.tokens;
  for (const name of excluded) {
    assert.ok(!consumed.has(name), `${name} must NOT be census-consumed (it is excluded from the override set)`);
    assert.ok(fullTable[name] !== undefined, `${name} exists in the shipped CSS (the S19-B block re-points it)`);
  }
});

// ---------------------------------------------------------------------------
// 3. the verification gate - the HC palette passes its own gate
// ---------------------------------------------------------------------------

test("verifyTheme('high-contrast'): ok true, zero floor fails, 27/27 at the floors", () => {
  const r = H.verifyTheme('high-contrast');
  assert.ok(deepFrozen(r), 'the verifyTheme result is deep-frozen');
  assert.equal(r.themeId, 'high-contrast');
  assert.equal(r.ok, true, 'the HC palette passes its own gate');
  assert.equal(r.summary.total, 27);
  assert.equal(r.summary.passed, 27);
  assert.equal(r.summary.failed, 0);
  assert.equal(r.summary.floorFails, 0);
  assert.deepEqual([...r.fails], []);
  assert.equal(r.bar, 'AAA', 'the HC bar rides paletteTargets(high-contrast)');
  assert.deepEqual([...r.warnings], [], 'a clean table produces zero warnings');
  // The role mapping covers every census pair (the fallback path never fires).
  for (const res of r.results) {
    assert.ok(res.role !== null, `pair ${res.fg} on ${res.bg} maps to a palette role`);
    assert.ok(res.floorMet, `${res.fg} on ${res.bg} = ${res.ratio?.toFixed(3)} clears its floor ${res.floor}`);
  }
});

test('the HC gate: exactly 3 documented target misses - the brand trade-off pairs, floors all clear', () => {
  const r = H.verifyTheme('high-contrast');
  assert.equal(r.summary.targetMisses, 3);
  const misses = r.results.filter((x) => !x.targetMet).map((x) => `${x.fg} on ${x.bg}`);
  assert.deepEqual(misses.sort(), [
    '--nc-accent-ink on --blush-100',
    '--nc-accent-ink on --blush-50',
    '--nc-on-accent on --nc-accent'
  ]);
  for (const m of r.results.filter((x) => !x.targetMet)) {
    assert.ok(m.floorMet, `${m.fg} on ${m.bg}: the target miss still clears the FLOOR (${m.ratio?.toFixed(3)} >= ${m.floor})`);
    assert.ok(m.ratio >= 4.5, `${m.fg} on ${m.bg} = ${m.ratio?.toFixed(3)} - the documented brand trade-off pairs stay >= the 4.5 hard bar`);
  }
  // The 24 target-met pairs include every AAA text/status pair + the borders.
  const met = r.results.filter((x) => x.targetMet);
  assert.equal(met.length, 24);
  for (const m of met.filter((x) => x.category === 'text-on-page')) assert.ok(m.ratio >= 7.0, `text pair ${m.fg} rides AAA`);
  for (const m of met.filter((x) => x.category === 'status-chip')) assert.ok(m.ratio >= 7.0, `status pair ${m.fg} rides the >= 7 stance`);
  for (const m of met.filter((x) => x.nonText)) assert.ok(m.ratio >= 3.0, `border pair ${m.fg} clears 3.0 (floor = target)`);
});

test('the HC gate per role: every PALETTE_ROLES role measures at/above its floor on the effective table', () => {
  const r = H.verifyTheme('high-contrast');
  for (const role of A.PALETTE_ROLES) {
    const rides = r.results.filter((x) => x.role === role.role);
    assert.ok(rides.length > 0, `role ${role.role} has census pairs`);
    for (const x of rides) {
      assert.ok(x.ratio >= role.floor, `${role.role}: ${x.fg} on ${x.bg} = ${x.ratio?.toFixed(3)} < floor ${role.floor}`);
    }
  }
  // The S19-B "status chips >= 7:1" stance holds at the TOKEN level (the
  // S104 closure): the tightest status pair is the fail ink on the #FFE3E3
  // literal ground at 7.469.
  const statusPairs = r.results.filter((x) => x.category === 'status-chip');
  assert.equal(statusPairs.length, 9);
  for (const x of statusPairs) assert.ok(x.ratio >= 7.0, `status ${x.fg} on ${x.bg} = ${x.ratio?.toFixed(3)} >= 7`);
  const min = Math.min(...statusPairs.map((x) => x.ratio));
  assert.ok(Math.abs(min - 7.469) < 0.01, `the tightest status pair = ${min.toFixed(3)} (~7.47)`);
});

test("verifyTheme('high-contrast') over the REAL style.css table: same gate result (the GUI's real-table path)", () => {
  const r = H.verifyTheme('high-contrast', { baseTokens: fullTable });
  assert.equal(r.ok, true);
  assert.equal(r.summary.passed, 27);
  assert.deepEqual([...r.warnings], []);
});

test("verifyTheme('default'): the honest 22/5 census baseline (the S103-B seeds, not defects)", () => {
  const r = H.verifyTheme('default');
  assert.equal(r.ok, false, 'the default gate is the honest census - NOT a fake pass');
  assert.equal(r.summary.total, 27);
  assert.equal(r.summary.passed, 22);
  assert.equal(r.summary.failed, 5);
  assert.equal(r.summary.floorFails, 5);
  assert.equal(r.bar, 'AA');
  // The 5 fails are exactly the documented seeds: the 2 on-accent pairs
  // (the S59 brand-pink trade-off) + the 3 border pairs (the 1.4.11
  // "required to identify" adjudication seed).
  const failKeys = r.fails.map((x) => `${x.fg} on ${x.bg}`).sort();
  assert.deepEqual(failKeys, [
    '--nc-border on --nc-bg',
    '--nc-border on --nc-surface',
    '--nc-border-strong on --nc-surface',
    '--nc-on-accent on --nc-accent',
    '--nc-on-accent on --nc-accent-deep'
  ].sort());
  const ratioOf = (fg, bg) => r.fails.find((x) => x.fg === fg && x.bg === bg).ratio;
  assert.ok(Math.abs(ratioOf('--nc-on-accent', '--nc-accent') - 2.915) < 0.01, 'white on the brand pink = 2.91 (the S103-A seed)');
  assert.ok(Math.abs(ratioOf('--nc-on-accent', '--nc-accent-deep') - 3.670) < 0.01);
  assert.ok(Math.abs(ratioOf('--nc-border', '--nc-surface') - 1.216) < 0.01);
  assert.ok(Math.abs(ratioOf('--nc-border', '--nc-bg') - 1.155) < 0.01);
  assert.ok(Math.abs(ratioOf('--nc-border-strong', '--nc-surface') - 1.432) < 0.01);
  for (const f of r.fails) {
    assert.ok(f.category === 'on-accent' || f.category === 'border', `fail category ${f.category} is a documented seed`);
  }
});

test("verifyTheme('default') over the REAL style.css table: the same 22/5 (the snapshot equals the shipped baseline)", () => {
  const r = H.verifyTheme('default', { baseTokens: fullTable });
  assert.equal(r.summary.passed, 22);
  assert.equal(r.summary.failed, 5);
  assert.equal(r.ok, false);
  // The default theme's tokens are UNTOUCHED: the gate reads the base table
  // verbatim (no overrides applied) - the S59 trade-off stands in default mode.
  assert.deepEqual({ ...H.THEMES['default'].tokenOverrides }, {});
});

// ---------------------------------------------------------------------------
// 4. the CSS generation contract (themeCssBlock) for S105-B
// ---------------------------------------------------------------------------

test('themeCssBlock(high-contrast): root-class scoped, 15 declarations, comment-balanced, no stray */ inside', () => {
  const block = H.themeCssBlock('high-contrast');
  assert.equal(typeof block, 'string');
  assert.ok(block.includes('.theme-high-contrast {'), 'the block is root-class scoped');
  for (const [name, value] of Object.entries(H.HC_TOKEN_OVERRIDES)) {
    assert.ok(block.includes(`  ${name}: ${value};`), `declaration ${name}: ${value}; present`);
  }
  // The declaration count is exactly 15 (no extra/missing lines).
  const declLines = block.split('\n').filter((l) => /^\s+--[\w-]+:\s/.test(l));
  assert.equal(declLines.length, 15);
  // Comment hygiene: balanced '/*' ... '*/' pairs and NO '*/' sequence
  // inside any comment body (the round-trip contract).
  const opens = (block.match(/\/\*/g) || []).length;
  const closes = (block.match(/\*\//g) || []).length;
  assert.equal(opens, closes, 'comment openers equal closers');
  assert.ok(opens >= 1, 'the block carries its house comment');
  const stripped = block.replace(/\/\*[\s\S]*?\*\//g, ' ');
  assert.ok(!stripped.includes('/*') && !stripped.includes('*/'), 'the declaration body is comment-free');
});

test('themeCssBlock round-trip: the block feeds back through parseTokenTable and the overrides land', () => {
  const block = H.themeCssBlock('high-contrast');
  const parsed = A.parseTokenTable(block);
  assert.deepEqual({ ...parsed }, { ...H.HC_TOKEN_OVERRIDES }, 'the parsed block equals the override map (first-wins, no collisions)');
  // And the parsed block rides the gate as an OVERRIDE LAYER (the CSS cascade
  // semantics the GUI applies: the block lands ON TOP of the shipped :root
  // baseline - it does not replace it): verifying over baseline + parsed
  // reproduces the HC gate.
  const r = H.verifyTheme('high-contrast', { baseTokens: { ...fullTable, ...parsed } });
  assert.equal(r.ok, true);
  assert.equal(r.summary.passed, 27);
});

test("themeCssBlock(default): the zero-declaration no-op marker (the :root baseline IS the default theme)", () => {
  const block = H.themeCssBlock('default');
  assert.ok(block.includes('.theme-default {'));
  const parsed = A.parseTokenTable(block);
  assert.deepEqual({ ...parsed }, {}, 'the default block carries ZERO declarations');
  assert.ok(/no-op marker|baseline/i.test(block), 'the comment documents the no-op stance');
});

test('themeCssClassName + unknown-theme refusals + determinism', () => {
  assert.equal(H.themeCssClassName('high-contrast'), 'theme-high-contrast');
  assert.equal(H.themeCssClassName('default'), 'theme-default');
  assert.throws(() => H.themeCssClassName('neon'), RangeError);
  assert.throws(() => H.themeCssBlock('neon'), RangeError);
  assert.throws(() => H.verifyTheme('neon'), RangeError);
  // Determinism: identical inputs -> identical strings.
  assert.equal(H.themeCssBlock('high-contrast'), H.themeCssBlock('high-contrast'));
  assert.equal(H.themeCssBlock('default'), H.themeCssBlock('default'));
});

// ---------------------------------------------------------------------------
// 5. the prefers-contrast decision model
// ---------------------------------------------------------------------------

test('the decision model: the user explicit choice wins over the media query (both directions)', () => {
  const a = H.resolveEffectiveTheme({ mediaQueryMatches: false, userPreference: 'high-contrast' });
  assert.equal(a.themeId, 'high-contrast');
  assert.equal(a.source, H.THEME_DECISION.sources.user);
  assert.deepEqual([...a.warnings], []);
  const b = H.resolveEffectiveTheme({ mediaQueryMatches: true, userPreference: 'default' });
  assert.equal(b.themeId, 'default', 'an explicit default pick beats the OS more-contrast query');
  assert.equal(b.source, H.THEME_DECISION.sources.user);
});

test('the decision model: first run (userPreference null/absent) the media stance decides', () => {
  const a = H.resolveEffectiveTheme({ mediaQueryMatches: true, userPreference: null });
  assert.equal(a.themeId, 'high-contrast');
  assert.equal(a.source, H.THEME_DECISION.sources.firstRunMedia);
  const b = H.resolveEffectiveTheme({ mediaQueryMatches: false, userPreference: null });
  assert.equal(b.themeId, 'default');
  // undefined === absent === null (the ui-prefs "absent stays absent" stance).
  const c = H.resolveEffectiveTheme({ mediaQueryMatches: true });
  assert.equal(c.themeId, 'high-contrast');
  assert.deepEqual([...c.warnings], [], 'an absent userPreference is NOT junk - no warning');
});

test('the decision model: junk fields degrade through the warnings channel (never throw)', () => {
  const cb = [];
  // Junk userPreference -> treated as null, the media stance applies.
  const a = H.resolveEffectiveTheme({ mediaQueryMatches: true, userPreference: 'neon' });
  assert.equal(a.themeId, 'high-contrast', 'the junk choice falls back to the media stance');
  assert.equal(a.warnings.length, 1);
  assert.match(a.warnings[0], /unknown userPreference/);
  // Junk mediaQueryMatches -> fail-safe false (no automatic HC without an
  // affirmative query) + a warning.
  const b = H.resolveEffectiveTheme({ mediaQueryMatches: 'yes', userPreference: null });
  assert.equal(b.themeId, 'default');
  assert.equal(b.warnings.length, 1);
  assert.match(b.warnings[0], /mediaQueryMatches/);
  // Both junk -> both warnings, still default.
  const c = H.resolveEffectiveTheme({ mediaQueryMatches: 42, userPreference: {} });
  assert.equal(c.themeId, 'default');
  assert.equal(c.warnings.length, 2);
  // The opts.warn callback shape is NOT part of this contract (the input is
  // the prefs object) - the warnings ride result.warnings only.
});

test('the decision model: non-object input is a LOUD refusal; outputs frozen + deterministic', () => {
  assert.throws(() => H.resolveEffectiveTheme(null), TypeError);
  assert.throws(() => H.resolveEffectiveTheme('default'), TypeError);
  assert.throws(() => H.resolveEffectiveTheme(42), TypeError);
  const a = H.resolveEffectiveTheme({ mediaQueryMatches: true, userPreference: null });
  assert.ok(deepFrozen(a), 'the decision result is deep-frozen');
  const b = H.resolveEffectiveTheme({ mediaQueryMatches: true, userPreference: null });
  assert.deepEqual(a, b, 'same input -> deep-equal output');
  // The stance data composes PREFERS_CONTRAST + carries the prefs shape.
  assert.equal(H.THEME_DECISION.query, A.PREFERS_CONTRAST.query);
  assert.equal(H.THEME_DECISION.uiPrefsShape.store, 'ui-prefs');
  assert.equal(H.THEME_DECISION.uiPrefsShape.key, 'theme');
  assert.deepEqual([...H.THEME_DECISION.uiPrefsShape.values], ['default', 'high-contrast']);
});

// ---------------------------------------------------------------------------
// 6. the S19-B reference reconciliation
// ---------------------------------------------------------------------------

test('hcReferenceReconciliation: all 7 reference keys reported, frozen, zero warnings', () => {
  const r = H.hcReferenceReconciliation();
  assert.ok(deepFrozen(r));
  assert.deepEqual([...r.warnings], []);
  const keys = r.entries.map((e) => e.key);
  assert.deepEqual(keys.sort(), [
    'accentTextOnWhite', 'borders', 'statusChips', 'text', 'textMuted', 'textSoft', 'whiteOnAccentDeep'
  ]);
  assert.equal(r.summary.total, 7);
  assert.equal(r.referenceSource, A.HC_REFERENCE_MEASURES.source);
  assert.equal(r.palette, 'high-contrast');
  assert.ok(r.stance.length > 0);
});

test('the numeric anchors reproduce: text 17.8 / soft 12.9 / white-on-deep 7.7 agree within the 0.15 tolerance', () => {
  const r = H.hcReferenceReconciliation();
  const byKey = Object.fromEntries(r.entries.map((e) => [e.key, e]));
  assert.equal(byKey.text.agrees, true);
  assert.ok(Math.abs(byKey.text.measured - 17.8) <= 0.15, `text measured ${byKey.text.measured}`);
  assert.equal(byKey.textSoft.agrees, true);
  assert.ok(Math.abs(byKey.textSoft.measured - 12.9) <= 0.15, `soft measured ${byKey.textSoft.measured}`);
  assert.equal(byKey.whiteOnAccentDeep.agrees, true);
  assert.ok(Math.abs(byKey.whiteOnAccentDeep.measured - 7.7) <= 0.15, `deep measured ${byKey.whiteOnAccentDeep.measured}`);
  // The raw measurements (unrounded): the S19-B comment's own numbers.
  assert.ok(Math.abs(A.contrastRatio('#1F1423', '#FFFFFF') - 17.758) < 0.01);
  assert.ok(Math.abs(A.contrastRatio('#3A2D42', '#FFFFFF') - 12.852) < 0.01);
  assert.ok(Math.abs(A.contrastRatio('#FFFFFF', '#A01B47') - 7.657) < 0.01);
});

test('the documented divergences: accentTextOnWhite (the comment understates the shipped value) + the muted ground note', () => {
  const r = H.hcReferenceReconciliation();
  const byKey = Object.fromEntries(r.entries.map((e) => [e.key, e]));
  // accentTextOnWhite: the 5.7 reference corresponds to #C2255C (the S59
  // value); the shipped #A01B47 measures 7.657 - an honest DIVERGENCE.
  assert.equal(byKey.accentTextOnWhite.agrees, false);
  assert.ok(byKey.accentTextOnWhite.measured > 7.6, `the shipped ink measures ${byKey.accentTextOnWhite.measured}`);
  assert.match(byKey.accentTextOnWhite.note, /DIVERGENCE/i);
  // The 5.7 reproduces on #C2255C (the reference's true subject).
  assert.ok(Math.abs(A.contrastRatio('#C2255C', '#FFFFFF') - 5.7) < 0.05);
  // textMuted: the 9.8 reference reproduces on its own cream ground; the HC
  // white ground raises it - the stance holds either way.
  assert.equal(byKey.textMuted.agrees, true);
  assert.ok(Math.abs(A.contrastRatio('#4A3B52', '#FFF7FB') - 9.786) < 0.01, 'the 9.8 reference reproduces on cream');
  assert.ok(Math.abs(A.contrastRatio('#4A3B52', '#FFFFFF') - 10.301) < 0.01, 'the HC white ground measures 10.3');
  assert.match(byKey.textMuted.note, /cream/i);
  // The summary counts: 1 divergent (accentTextOnWhite), 6 agreed.
  assert.equal(r.summary.divergent, 1);
  assert.equal(r.summary.agreed, 6);
});

test('the stance-level references: borders >= 3 and status chips >= 7 agree on the HC palette', () => {
  const r = H.hcReferenceReconciliation();
  const byKey = Object.fromEntries(r.entries.map((e) => [e.key, e]));
  assert.equal(byKey.borders.agrees, true);
  assert.ok(byKey.borders.measured.base >= 3.0 && byKey.borders.measured.strong >= 3.0);
  assert.equal(byKey.statusChips.agrees, true);
  assert.ok(byKey.statusChips.measured.min >= 7.0);
  assert.match(byKey.statusChips.note, /S19-B/);
});

test('the S19-B supersession: all 12 census-scope S19-B token values AGREE with the HC palette; the 4 non-census names are excluded', () => {
  assert.ok(s19bMatch, 'the S19-B @media (prefers-contrast: more) block exists in style.css');
  assert.equal(s19bDecls.length, 16, 'the S19-B block re-points 16 tokens');
  let agreeCount = 0;
  for (const [name, value] of s19bDecls) {
    if (Object.prototype.hasOwnProperty.call(H.HC_TOKEN_OVERRIDES, name)) {
      assert.equal(H.HC_TOKEN_OVERRIDES[name], value,
        `${name}: the S104 palette must agree with the S19-B block's shipped value (conflict-free composition)`);
      agreeCount += 1;
    } else {
      // The documented exclusion: outside the census + role scope.
      assert.ok(H.HC_DERIVATION_EXCLUSIONS.uncensusedNcTokens.tokens.includes(name),
        `${name} is an out-of-scope exclusion`);
    }
  }
  assert.equal(agreeCount, 12, '12 census-scope tokens agree 1:1 with the S19-B block');
  // The S19-B block's selector-darkened chip values are TOKENIZED by S104.
  assert.ok(cssText.includes('.dk-chip.missing, .dk-total.missing b { color: #8E1B1B; }'));
  assert.ok(cssText.includes('.dk-chip.orphan, .dk-total.orphan b { color: #6B4700; }'));
  assert.equal(H.HC_TOKEN_OVERRIDES['--nc-status-fail'], '#8E1B1B');
  assert.equal(H.HC_TOKEN_OVERRIDES['--nc-status-warn'], '#6B4700');
});

// ---------------------------------------------------------------------------
// 7. the hue-lock calibration (the status-ink stance)
// ---------------------------------------------------------------------------

test('the status-ink darkening is hue-locked (the S46/S51/S59 lightness-only stance)', () => {
  // ok: the S104-calibrated value holds the S51 hue within 1 degree.
  assert.ok(Math.abs(hue('#2B7665') - 166.4) < 0.5);
  assert.ok(Math.abs(hue('#1B5245') - hue('#2B7665')) < 1.0, 'ok hue lock 166.4 -> 165.8');
  // warn: the S19-B selector value holds within 2.5 degrees (the house rounds).
  assert.ok(Math.abs(hue('#6B4700') - hue('#906400')) < 2.5, 'warn hue 41.7 -> 39.8');
  // fail: the S19-B selector value rides the house red stance (hue 0.0 - the
  // S19-B comment's own "hue-locked: 0.0" for the reds).
  assert.equal(hue('#8E1B1B'), 0);
  // The brand system holds its pink (the S19-B comment: 340.2 for the deep).
  assert.ok(Math.abs(hue('#FF5C93') - 339.8) < 0.5);
  assert.ok(Math.abs(hue('#C2255C') - 339.0) < 0.5);
  assert.ok(Math.abs(hue('#A01B47') - 340.2) < 0.5);
});

// ---------------------------------------------------------------------------
// 8. junk tolerance + loud refusals + purity + determinism
// ---------------------------------------------------------------------------

test('verifyTheme junk tolerance: junk baseTokens degrades through warnings (never throws)', () => {
  // A junk token value (on the DEFAULT theme - the HC overrides would
  // re-point the ink anyway): the pairs that ride it degrade to ratio null +
  // floorMet false (an unmeasured pair is NOT a passing pair) + warnings.
  const r = H.verifyTheme('default', { baseTokens: { ...H.DEFAULT_THEME_TOKENS, '--nc-text': 'not-a-color' } });
  assert.equal(r.ok, false);
  assert.ok(r.warnings.length > 0, 'the warnings channel carries the junk');
  const textPairs = r.results.filter((x) => x.fg === '--nc-text');
  assert.equal(textPairs.length, 3);
  for (const x of textPairs) {
    assert.equal(x.ratio, null);
    assert.equal(x.floorMet, false);
    assert.equal(x.pass, false);
  }
  // An incomplete table (the overrides alone, no base): the 15 overridden
  // tokens still resolve, but the 4 non---nc-* pastel grounds are missing -
  // the 7 pairs riding them degrade to ratio null (an unmeasured pair is NOT
  // a passing pair). 20 pass / 7 fail, still no throw.
  const e = H.verifyTheme('high-contrast', { baseTokens: {} });
  assert.equal(e.summary.passed, 20);
  assert.equal(e.summary.failed, 7);
  assert.equal(e.ok, false);
  assert.ok(e.warnings.length > 0);
  // The base table is never mutated (frozen-input purity).
  assert.equal(H.DEFAULT_THEME_TOKENS['--nc-text'], 'var(--ink)');
});

test('verifyTheme type contracts: non-object opts/baseTokens are LOUD refusals', () => {
  assert.throws(() => H.verifyTheme('default', 'nope'), TypeError);
  assert.throws(() => H.verifyTheme('default', { baseTokens: 'nope' }), TypeError);
  assert.throws(() => H.verifyTheme('default', { baseTokens: null }), TypeError);
  // The warn callback rides the channel (the house shape). The junk rides a
  // token the HC overrides do NOT re-point (the census grounds - junk there
  // degrades the status pairs; the override map would shadow an overridden
  // name, the documented merge stance).
  const seen = [];
  const r = H.verifyTheme('high-contrast', { baseTokens: { '--mint-100': 'junk' }, warn: (m) => seen.push(m) });
  assert.ok(seen.length > 0, 'the opts.warn callback receives the warnings');
  assert.equal(r.ok, false);
});

test('the import-purity pin: the SOLE import is ./accessibility.js - no DOM, no node built-ins', () => {
  const froms = [...engineSrc.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(froms, ['./accessibility.js'], 'exactly one import source, pinned');
  assert.ok(!/import\s*\(/.test(engineSrc), 'no dynamic imports');
  assert.ok(!/\brequire\s*\(/.test(engineSrc), 'no require()');
  assert.ok(!/\bprocess\./.test(engineSrc), 'no node process');
  assert.ok(!/\bdocument\s*\./.test(engineSrc), 'no DOM document access');
  assert.ok(!/\bwindow\s*\./.test(engineSrc), 'no DOM window access');
  assert.ok(!/from\s+'(fs|path|node:)/.test(engineSrc), 'no node built-in imports');
  // The imported bindings all exist in the dependency (the contract holds).
  const importBlock = /import\s+\{([\s\S]*?)\}\s+from\s+'\.\/accessibility\.js'/.exec(engineSrc);
  assert.ok(importBlock, 'the single import is a named import from accessibility.js');
  const bindings = importBlock[1].split(',').map((s) => s.trim()).filter(Boolean);
  assert.ok(bindings.length >= 8, 'the engine consumes the census + roles + harness + stances');
  for (const b of bindings) {
    assert.ok(A[b] !== undefined, `accessibility.js exports ${b}`);
  }
});

test('frozen outputs everywhere: THEMES, the snapshot, the gate results, the reconciliation, the decision', () => {
  assert.ok(deepFrozen(H.THEMES));
  assert.ok(deepFrozen(H.HC_TOKEN_OVERRIDES));
  assert.ok(deepFrozen(H.HC_TOKEN_DERIVATION));
  assert.ok(deepFrozen(H.HC_DERIVATION_EXCLUSIONS));
  assert.ok(deepFrozen(H.DEFAULT_THEME_TOKENS));
  assert.ok(deepFrozen(H.verifyTheme('high-contrast')));
  assert.ok(deepFrozen(H.verifyTheme('default')));
  assert.ok(deepFrozen(H.hcReferenceReconciliation()));
  assert.ok(deepFrozen(H.resolveEffectiveTheme({ mediaQueryMatches: true, userPreference: null })));
  assert.ok(deepFrozen(H.THEME_DECISION));
  assert.ok(deepFrozen(H.S105_CONTRACT));
  // Determinism: repeated calls are deep-equal (frozen-input purity).
  assert.deepEqual(H.verifyTheme('high-contrast'), H.verifyTheme('high-contrast'));
  assert.deepEqual(H.verifyTheme('default'), H.verifyTheme('default'));
  assert.deepEqual(H.hcReferenceReconciliation(), H.hcReferenceReconciliation());
});

test('the snapshot survives the gates untouched (no mutation through the merge stance)', () => {
  const before = JSON.stringify(H.DEFAULT_THEME_TOKENS);
  H.verifyTheme('default');
  H.verifyTheme('high-contrast');
  H.verifyTheme('high-contrast', { baseTokens: fullTable });
  H.hcReferenceReconciliation();
  assert.equal(JSON.stringify(H.DEFAULT_THEME_TOKENS), before, 'the frozen snapshot is never mutated');
});

test('the S105_CONTRACT: the apply flow + the prefs shape + the known composition edge, as data', () => {
  assert.ok(Array.isArray(H.S105_CONTRACT.applyFlow));
  assert.equal(H.S105_CONTRACT.applyFlow.length, 4);
  assert.match(H.S105_CONTRACT.applyFlow[0], /resolveEffectiveTheme/);
  assert.match(H.S105_CONTRACT.applyFlow[1], /themeCssClassName/);
  assert.match(H.S105_CONTRACT.applyFlow[2], /themeCssBlock/);
  assert.match(H.S105_CONTRACT.applyFlow[3], /verifyTheme/, 'the roadmap acceptance: contrast re-verified post-switch');
  assert.deepEqual(H.S105_CONTRACT.prefsShape, H.THEME_DECISION.uiPrefsShape);
  assert.match(H.S105_CONTRACT.cssShape, /root-class scoped/);
  assert.match(H.S105_CONTRACT.knownEdge, /S105-B adjudicates/);
});