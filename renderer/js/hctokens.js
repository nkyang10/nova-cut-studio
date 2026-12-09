// renderer/js/hctokens.js - Sprint 104-A (task-165): HIGH-CONTRAST THEME
// ENGINE - the palette model + verification gate the S105-B theme-picker GUI
// applies (phase 13 "Global & Accessible", sprints 101-108 -> v2.11.0).
// Pure ESM, no DOM, no node built-ins, no I/O: text-in/math-out, deterministic,
// frozen-input purity (same inputs -> deep-equal outputs, outputs deep-frozen,
// inputs never mutated). Same house discipline as accessibility.js /
// scalemodel.js. The SOLE import is ./accessibility.js (pinned in
// tests/hctokens.test.mjs): the S103-A engine's thresholds, census, roles and
// harness are the verifier - "a palette that fails its own thresholds is
// rejected" (the roadmap S104-A gate stance).
//
// ---------- house discipline ----------
//   * junk tolerance through the warnings channel: malformed values degrade
//     with a warning (opts.warn callback + result.warnings array), never a
//     throw. The documented LOUD-REFUSAL exceptions (type-contract
//     violations, NOT value junk): verifyTheme on an unknown theme id or a
//     non-object opts/baseTokens, themeCssBlock on an unknown theme id,
//     resolveEffectiveTheme on a non-object input. Value junk NEVER throws.
//   * the CSS file is READ-ONLY input and the engine never touches disk: the
//     default table arrives as a parseTokenTable output (opts.baseTokens, the
//     test/GUI side does the fs read) OR the engine's frozen DEFAULT_THEME_
//     TOKENS snapshot - a verbatim copy of the style.css :root entries the
//     census consumes (the S43/S46/S51 drift-pin precedent: the test re-reads
//     style.css and re-pins the snapshot raw-for-raw).
//
// ---------- what the engine owns ----------
//   1. the theme definition shape: frozen THEME_IDS ['default',
//      'high-contrast']; a theme = { id, labelKey (a provisional i18n key ref
//      in the house 'area.element' convention - S105-B registers the catalog
//      entries), tokenOverrides: { <tokenName>: <hex> } }.
//   2. the high-contrast palette (HC_TOKEN_OVERRIDES) - 15 --nc-* re-maps.
//   3. verifyTheme(themeId): the contrast verification gate over the theme's
//      EFFECTIVE token table (base + overrides merged - see the merge stance
//      below) through TOKEN_PAIRS + the paletteTargets floors.
//   4. themeCssBlock(themeId): the CSS text the S105-B GUI applies (the
//      root-class scoped .theme-<id> { --nc-*: hex; } block - text-out only).
//   5. resolveEffectiveTheme({ mediaQueryMatches, userPreference }): the
//      prefers-contrast decision model composing PREFERS_CONTRAST.
//   6. hcReferenceReconciliation(): the HC palette's measured pairs vs the
//      S19-B block's HC_REFERENCE_MEASURES stances - honest agreement/
//      divergence report.
//
// ---------- palette derivation (the override set is DERIVED, not guessed) ----------
//   Every overridden token serves a TOKEN_PAIRS census entry or a
//   PALETTE_ROLES role; HC_TOKEN_DERIVATION carries the per-token mapping
//   (token -> the census pairs it rides as fg or bg + the roles it serves as
//   fg or ground) and the test recomputes the mapping from the frozen census
//   + role data and pins it set-for-set (derivation completeness). The
//   override set is exactly the --nc-* names the census + roles consume -
//   set-equality pinned in the test:
//     --nc-text / --nc-text-soft / --nc-text-muted   (the text roles x 3 grounds = 9 pairs)
//     --nc-bg / --nc-surface / --nc-panel            (the page-level grounds; panel rides the translucent-flattening stance)
//     --nc-accent / --nc-accent-deep                 (the on-accent grounds - the fill-side adjudication)
//     --nc-on-accent                                 (the button ink - 2 pairs; the adjudication is fill-side, the ink stays white)
//     --nc-accent-ink                                (the accent-ink role x 4 light grounds)
//     --nc-status-ok / --nc-status-warn / --nc-status-fail (the status-chip role x 3 grounds each = 9 pairs)
//     --nc-border / --nc-border-strong               (the 1.4.11 border roles = 3 pairs)
//   NOT overridden (documented exclusions): the census's non---nc-* grounds
//   (--mint-100, --butter-100, --blush-50, --blush-100, the #FFE3E3 literal -
//   decorative Sugar Studio pastels + the S91-documented app.js hex; the
//   S19-B stance "the pastels stay for decorative surfaces", the inks ride
//   the contrast instead) and the --nc-* names the census does NOT consume
//   (--nc-danger, --nc-focus, --nc-focus-ring, --nc-scrim - the S19-B block
//   re-points them but no census pair or palette role reads them; they stay
//   the S19-B block's domain).
//
// ---------- the HC adjudication stance ----------
//   * text tiers / grounds: the S19-B block's own shipped values (the
//     calibration anchors - HC_REFERENCE_MEASURES): white grounds (#FFFFFF),
//     ink #1F1423 (17.8 on white), soft #3A2D42 (12.9), muted #4A3B52 (9.8
//     as measured on the default cream ground; 10.3 on the HC white ground).
//   * the brand accent (the S103-A honest seed: white on #FF5C93 = 2.91,
//     under AA) is adjudicated HIGH-CONTRAST-FIRST on the FILL side: --nc-
//     accent re-maps to #C2255C (white ink = 5.66, clears the 4.5 floor) and
//     --nc-accent-deep to #A01B47 (white ink = 7.66 ~ the S19-B 7.7, AAA);
//     --nc-on-accent STAYS #FFFFFF - the ink never darkens, the grounds do.
//     The rendered HC buttons ride accent-deep (the S19-B solid-fill rule),
//     so the rendered on-accent pair is the 7.7 AAA one; the token-level
//     pair on --nc-accent clears the floor with the documented brand trade-off
//     note ("brand pink cannot reach 7:1 without going near-black" - the
//     S59/S19-B stance).
//   * --nc-accent-ink (the accent TEXT ink) steps one notch further to
//     #A01B47 (the S19-B value): 7.66 on white/blush-50~7.0, 6.30 on the
//     tightest blush-100 ground - the 4.5 floor is the hard bar (the role
//     note: the 7.0 target is NOT achievable on the decorative pastel
//     grounds - documented), and the white/cream grounds DO reach 7.0.
//   * borders: the S103-B adjudication seed ("decorative separator vs
//     component boundary") becomes the HC answer - in HC mode EVERY border
//     tier is 1.4.11-compliant: --nc-border #6B5A75 (6.28 on white) and
//     --nc-border-strong #4A3B52 (10.30) clear the 3.0 floor = target with
//     headroom (the S19-B "borders >= 3:1 graphics" stance).
//   * status chips: the S19-B comment claims "status chips >= 7:1" but the
//     S19-B block tokenizes NOTHING (it darkened only the .dk-chip.missing /
//     .dk-chip.orphan selectors; .org-chip.kw kept the S51 4.75 ink under the
//     S19-B table). The S104 palette closes the gap AT THE TOKEN level: the
//     two selector values are tokenized (#8E1B1B fail, #6B4700 warn) and ok
//     is calibrated hue-locked (#1B5245, hue 166.4 -> 165.8) - every status
//     pair measures >= 7.47, so the comment's stance holds on every chip
//     ground (mint-100 / butter-100 / #FFE3E3 / blush-50 / white).
//   * the DEFAULT theme is UNTOUCHED: DEFAULT_THEME_TOKENS mirrors the
//     style.css :root baseline verbatim (drift-pinned) and the default gate
//     output is the honest S103-A census - 22/5 (the 5 fails: the 2 on-accent
//     pairs at 2.91/3.67 + the 3 border pairs at 1.22/1.16/1.43 - the S59
//     brand-pink trade-off + the S103-B "required to identify" adjudication
//     seeds, NOT engine defects).
//
// ---------- merge stance (how the effective table is built) ----------
//   verifyTheme merges the override map directly over the base table
//   ({ ...base, ...overrides } - overrides win). The alternative (synthesized
//   cssText through parseTokenTable) would fight the extractor's FIRST-WINS
//   stance (the overrides would have to be emitted BEFORE the base lines);
//   the direct merge is unambiguous and keeps the effective table as plain
//   data. The cssText path is still proven - independently - by the test's
//   themeCssBlock round-trip (the block feeds back through parseTokenTable
//   and the overrides land first-wins).
//
// ---------- S19-B reconciliation stance ----------
//   The S19-B block is MEDIA-QUERY-SCOPED legacy (@media (prefers-contrast:
//   more) :root re-pointing). The S105-B class-scoped block (.theme-high-
//   contrast) SUPERSEDES it when the user explicitly picks high contrast and
//   COMPOSES with it when the OS query alone fires - and the composition is
//   conflict-free by construction: all 12 census-scope tokens AGREE with the
//   S19-B block's own values (pinned in the test by extracting the block's
//   declarations from style.css). The S104 block adds the status-token
//   closure the S19-B block lacks. The 4 non-census --nc-* re-points
//   (--nc-danger/focus/focus-ring/scrim) stay the S19-B block's domain.
//   KNOWN composition edge for S105-B (documented, the GUI wave adjudicates):
//   when the OS queries prefers-contrast: more AND the user explicitly
//   picked 'default', the legacy :root media block still re-points - the
//   roadmap stance is the user's explicit choice wins, so S105-B owns
//   neutralizing the legacy block (a re-point-back .theme-default block or a
//   style.css edit); the engine's default block stays a zero-declaration
//   no-op marker because the task's stance is the default tokens UNTOUCHED.
//   The measured-vs-referenced numbers are reported honestly by
//   hcReferenceReconciliation() - including the S19-B comment's own internal
//   drift (its "accent text on white 5.7:1" note corresponds to #C2255C,
//   the S59 value; the block's shipped #A01B47 measures 7.66 - the comment
//   understates the shipped value because the "one notch further" bump
//   postdated the measurement note).
//
// ---------- S105-B consumer contracts ----------
//   * themeCssBlock(themeId) -> the CSS text to apply: a root-class scoped
//     block '.theme-<id> { --nc-*: <hex>; }' in the house comment conventions
//     (no '*/' sequences inside the comment bodies). The engine is TEXT-OUT
//     ONLY - the GUI owns the DOM: add themeCssClassName(themeId) to the app
//     root, inject the block into a <style> element, re-verify with
//     verifyTheme(themeId) (the roadmap acceptance: "contrast re-verified
//     post-switch - the harness reads the active theme's pairs").
//   * the decision model: resolveEffectiveTheme({ mediaQueryMatches,
//     userPreference }) -> { themeId, source, warnings }. userPreference is
//     the S105-B-persisted ui-prefs value ('default' | 'high-contrast' |
//     null); absent/null = FIRST RUN - the prefers-contrast media stance
//     applies; an explicit choice always wins (the roadmap S105-B stance).
//     The GUI reads matchMedia(PREFERS_CONTRAST.query) for mediaQueryMatches
//     and persists userPreference in ui-prefs (S105_CONTRACT carries the
//     shape as data).
// ============================================================================

import {
  WCAG_THRESHOLDS,
  HC_REFERENCE_MEASURES,
  PALETTE_ROLES,
  PREFERS_CONTRAST,
  TOKEN_PAIRS,
  auditTokenPairs,
  contrastRatio,
  meets,
  paletteTargets
} from './accessibility.js';

// ---------------------------------------------------------------------------
// helpers (house shapes: the accessibility.js deepFreeze/makeWarns/desc)
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Safe description for warning messages: JSON.stringify OMITS functions and
// throws on circular structures, so the junk path falls back to String().
const desc = (v) => {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  if (s === undefined) s = String(v);
  return s.slice(0, 40);
};

// The warnings channel: collect into an array AND forward to opts.warn when
// the caller supplied one (the accessibility.js precedent).
function makeWarns(opts) {
  const list = [];
  const cb = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : null;
  const push = (msg) => { list.push(msg); if (cb) cb(msg); };
  return { list, push };
}

// ---------------------------------------------------------------------------
// 1. the frozen theme definition shape
// ---------------------------------------------------------------------------

// The theme ids (frozen). 'default' = the style.css :root baseline (the
// Sugar Studio pastels, S59 untouched); 'high-contrast' = the HC_TOKEN_
// OVERRIDES re-map below. paletteTargets (the dependency) knows exactly these
// two names - the sets are pinned equal in the test.
export const THEME_IDS = deepFreeze(['default', 'high-contrast']);

// The label key refs (provisional 'area.element' house convention - S105-B
// registers the catalog entries; the engine carries the REF, not the string).
export const THEME_LABEL_KEYS = deepFreeze({
  'default': 'theme.default',
  'high-contrast': 'theme.highContrast'
});

// The high-contrast override set - the 15 --nc-* re-maps derived from the
// census + role data (the derivation table below + the header). Values are
// plain '#rrggbb' hex (no var() indirection - the block is self-contained).
// Order = the :root familiarity order (grounds, text tiers, accent system,
// borders, accent ink, status inks); themeCssBlock emits in this order.
export const HC_TOKEN_OVERRIDES = deepFreeze({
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

// The themes as frozen DATA: { id, labelKey, tokenOverrides }. The default
// theme's tokenOverrides is EMPTY - its tokens are UNTOUCHED (the S59
// brand-pink trade-off stands in default mode; the gate output is the honest
// 22/5 census). The high-contrast overrides: 12 tokens are the S19-B block's
// own shipped values (source 'S19-B'), 2 tokenize the S19-B block's darkened
// chip SELECTORS (#8E1B1B/.dk-chip.missing, #6B4700/.dk-chip.orphan - the
// selector->token move is the S104 generalization), 1 is S104-calibrated
// (status-ok, hue-locked lightness-only - no S19-B token value existed).
export const THEMES = deepFreeze({
  'default': {
    id: 'default',
    labelKey: THEME_LABEL_KEYS['default'],
    tokenOverrides: deepFreeze({})
  },
  'high-contrast': {
    id: 'high-contrast',
    labelKey: THEME_LABEL_KEYS['high-contrast'],
    tokenOverrides: HC_TOKEN_OVERRIDES
  }
});

// The derivation table: every overridden token -> the census pairs it rides
// (as fg or bg) + the palette roles it serves (as fg or ground) + the value
// source + the adjudication note. The TEST recomputes the pair/role mapping
// from the frozen TOKEN_PAIRS + PALETTE_ROLES and pins it set-for-set - the
// derivation is machine-checked, not trusted prose.
export const HC_TOKEN_DERIVATION = deepFreeze([
  { token: '--nc-bg', serves: { pairs: ['--nc-text on --nc-bg', '--nc-text-soft on --nc-bg', '--nc-text-muted on --nc-bg', '--nc-accent-ink on --nc-bg', '--nc-border on --nc-bg'], roles: ['text', 'text-soft', 'text-muted', 'accent-ink', 'border', 'border-strong'] }, source: 'S19-B', note: 'the page ground re-points cream -> white (the S19-B stance: the decorative pastels stay for decorative surfaces; the page itself goes maximum-contrast)' },
  { token: '--nc-surface', serves: { pairs: ['--nc-text on --nc-surface', '--nc-text-soft on --nc-surface', '--nc-text-muted on --nc-surface', '--nc-status-ok on --nc-surface', '--nc-status-warn on --nc-surface', '--nc-status-fail on --nc-surface', '--nc-accent-ink on --nc-surface', '--nc-border on --nc-surface', '--nc-border-strong on --nc-surface'], roles: ['text', 'text-soft', 'text-muted', 'status-ok', 'status-warn', 'status-fail', 'accent-ink', 'border', 'border-strong'] }, source: 'S19-B', note: 'white stays white (explicit re-declaration - the S19-B block declares it; the override set mirrors the S19-B token set 1:1 on the census-scope names)' },
  { token: '--nc-panel', serves: { pairs: ['--nc-text on --nc-panel', '--nc-text-soft on --nc-panel', '--nc-text-muted on --nc-panel'], roles: ['text', 'text-soft', 'text-muted'] }, source: 'S19-B', note: 'the translucent panel becomes opaque white - the flattening variable leaves the equation (the S19-B value)' },
  { token: '--nc-text', serves: { pairs: ['--nc-text on --nc-bg', '--nc-text on --nc-surface', '--nc-text on --nc-panel'], roles: ['text'] }, source: 'S19-B', note: '#1F1423 - 17.8:1 on white (the HC_REFERENCE_MEASURES.text anchor, AAA)' },
  { token: '--nc-text-soft', serves: { pairs: ['--nc-text-soft on --nc-bg', '--nc-text-soft on --nc-surface', '--nc-text-soft on --nc-panel'], roles: ['text-soft'] }, source: 'S19-B', note: '#3A2D42 - 12.9:1 (the HC_REFERENCE_MEASURES.textSoft anchor)' },
  { token: '--nc-text-muted', serves: { pairs: ['--nc-text-muted on --nc-bg', '--nc-text-muted on --nc-surface', '--nc-text-muted on --nc-panel'], roles: ['text-muted'] }, source: 'S19-B', note: '#4A3B52 - 9.8:1 as measured on the default cream ground; 10.3:1 on the HC white ground (the reconciliation entry carries both)' },
  { token: '--nc-accent', serves: { pairs: ['--nc-on-accent on --nc-accent'], roles: ['on-accent'] }, source: 'S19-B', note: 'the fill-side adjudication: #C2255C (white ink = 5.66, clears the 4.5 floor); the rendered HC buttons ride accent-deep (the S19-B solid-fill rule) - the 7.0 target lands on the accent-deep ground (7.66 AAA)' },
  { token: '--nc-accent-deep', serves: { pairs: ['--nc-on-accent on --nc-accent-deep'], roles: ['on-accent'] }, source: 'S19-B', note: '#A01B47 - white ink 7.66 ~ the S19-B 7.7 anchor (AAA); the HIGH-CONTRAST-FIRST answer to the S103-A on-accent seed (white on #FF5C93 = 2.91)' },
  { token: '--nc-on-accent', serves: { pairs: ['--nc-on-accent on --nc-accent', '--nc-on-accent on --nc-accent-deep'], roles: ['on-accent'] }, source: 'S19-B', note: 'STAYS #FFFFFF - the adjudication is fill-side: the ink never darkens, the grounds re-map so the white clears (the S19-B value equals the default - the explicit re-declaration documents the stance)' },
  { token: '--nc-border', serves: { pairs: ['--nc-border on --nc-surface', '--nc-border on --nc-bg'], roles: ['border'] }, source: 'S19-B', note: '#6B5A75 - 6.28 on white, clears the 3.0 floor = target with headroom (the 1.4.11 "required to identify" adjudication seed becomes the HC answer: every border tier is compliant in HC mode)' },
  { token: '--nc-border-strong', serves: { pairs: ['--nc-border-strong on --nc-surface'], roles: ['border-strong'] }, source: 'S19-B', note: '#4A3B52 - 10.30 on white (the strong tier outruns the base tier, as in the default theme)' },
  { token: '--nc-accent-ink', serves: { pairs: ['--nc-accent-ink on --nc-surface', '--nc-accent-ink on --nc-bg', '--nc-accent-ink on --blush-50', '--nc-accent-ink on --blush-100'], roles: ['accent-ink'] }, source: 'S19-B', note: '#A01B47 - the "one notch further" step: 7.66 on white/cream (the 7.0 target MET), 6.95 blush-50 / 6.30 blush-100 (the floor 4.5 clears; the pastel-ground target miss is the documented brand trade-off - the role note says so)' },
  { token: '--nc-status-ok', serves: { pairs: ['--nc-status-ok on --mint-100', '--nc-status-ok on --blush-50', '--nc-status-ok on --nc-surface'], roles: ['status-ok'] }, source: 'S104-calibrated', note: '#1B5245 - hue-locked lightness-only darkening of the S51 #2B7665 (hue 166.4 -> 165.8): the S19-B block darkened NO ok chip (the gap the comment\'s ">= 7:1" claim left open); the calibrated value measures 7.88 mint-100 / 8.15 blush-50 / 8.98 white' },
  { token: '--nc-status-warn', serves: { pairs: ['--nc-status-warn on --butter-100', '--nc-status-warn on --blush-50', '--nc-status-warn on --nc-surface'], roles: ['status-warn'] }, source: 'S19-B-selector', note: '#6B4700 - the S19-B block\'s .dk-chip.orphan selector value, TOKENIZED (the selector->token move generalizes it to every warn-chip ground): 7.57 butter-100 / 7.54 blush-50 / 8.31 white; hue 41.7 -> 39.8 (the house rounds the amber)' },
  { token: '--nc-status-fail', serves: { pairs: ['--nc-status-fail on #FFE3E3', '--nc-status-fail on --blush-50', '--nc-status-fail on --nc-surface'], roles: ['status-fail'] }, source: 'S19-B-selector', note: '#8E1B1B - the S19-B block\'s .dk-chip.missing selector value, TOKENIZED: 7.47 on the #FFE3E3 literal ground / 8.21 blush-50 / 9.04 white; hue 5.5 -> 0.0 (the house red stance - the S19-B comment\'s own "hue-locked: 0.0" for the reds)' }
]);

// The override set's derivation completeness, stated as data (the test pins
// the set-equality against the census + roles): every --nc-* name the
// TOKEN_PAIRS census or the PALETTE_ROLES consume is overridden, and every
// overridden token serves >= 1 pair or role. The exclusions are documented.
export const HC_DERIVATION_EXCLUSIONS = deepFreeze({
  nonNcGrounds: {
    tokens: ['#FFE3E3', '--mint-100', '--butter-100', '--blush-50', '--blush-100'],
    why: 'the census grounds that are NOT --nc-* names: the decorative Sugar Studio pastels + the S91-documented app.js literal. The S19-B stance keeps them ("the Sugar Studio pastels stay for decorative surfaces"); the HC inks ride the contrast instead.'
  },
  uncensusedNcTokens: {
    tokens: ['--nc-danger', '--nc-focus', '--nc-focus-ring', '--nc-scrim'],
    why: '--nc-* names the S19-B block re-points but NO census pair or palette role consumes - out of the S104 override scope; they stay the S19-B block\'s domain.'
  }
});

// ---------------------------------------------------------------------------
// 2. the default-theme token snapshot (the hermetic baseline table)
// ---------------------------------------------------------------------------

// The frozen snapshot of the style.css :root entries the gate measures: the
// 15 census-scope --nc-* names (RAW values - the var() indirection preserved,
// exactly as the CSS states them) + the 8 palette tokens they ride via var()
// (--cream/--ink/--ink-soft/--muted/--pink/--pink-deep/--line/--line-strong)
// + the 4 non---nc-* census grounds. 27 entries. NOT included: the --nc-*
// names outside the census scope (--nc-danger/--nc-focus/--nc-focus-ring/
// --nc-scrim - the gate never reads them) and the decorative pastels beyond
// the 4 census grounds. The test drift-pins the snapshot raw-for-raw against
// a fresh parseTokenTable read of style.css (first-definition-wins yields the
// :root baseline - the S19-B media block sits LATER in the file).
export const DEFAULT_THEME_TOKENS = deepFreeze({
  '--nc-bg': 'var(--cream)',
  '--nc-surface': '#FFFFFF',
  '--nc-panel': 'rgba(255, 255, 255, .96)',
  '--nc-text': 'var(--ink)',
  '--nc-text-soft': 'var(--ink-soft)',
  '--nc-text-muted': 'var(--muted)',
  '--nc-accent': 'var(--pink)',
  '--nc-accent-deep': 'var(--pink-deep)',
  '--nc-on-accent': '#FFFFFF',
  '--nc-border': 'var(--line)',
  '--nc-border-strong': 'var(--line-strong)',
  '--nc-accent-ink': '#C2255C',
  '--nc-status-ok': '#2B7665',
  '--nc-status-warn': '#906400',
  '--nc-status-fail': '#B9372A',
  '--cream': '#FFF7FB',
  '--ink': '#4A3B52',
  '--ink-soft': '#6B5A75',
  '--muted': '#74667C',
  '--pink': '#FF5C93',
  '--pink-deep': '#E84A80',
  '--line': '#FFE1EF',
  '--line-strong': '#FFC9DE',
  '--mint-100': '#D7F7EE',
  '--butter-100': '#FFF4D1',
  '--blush-50': '#FFF0F7',
  '--blush-100': '#FFE1EF'
});

// ---------------------------------------------------------------------------
// 3. the verification gate (verifyTheme)
// ---------------------------------------------------------------------------

// The role a census pair rides: the role whose fg token matches the pair's fg
// AND whose grounds carry the pair's bg (the grounds lists ride the exact
// census specs, the '#FFE3E3' literal included). Frozen-data lookup - the
// test pins 27/27 coverage.
function roleForPair(pair) {
  if (!isObj(pair) || typeof pair.fg !== 'string' || typeof pair.bg !== 'string') return null;
  for (const role of PALETTE_ROLES) {
    if (role.fg === pair.fg && role.grounds.includes(pair.bg)) return role;
  }
  return null;
}

// verifyTheme(themeId, opts): the contrast verification gate. Runs the S103
// harness (auditTokenPairs) over the theme's EFFECTIVE token table (the base
// table + the theme's overrides merged - the merge stance in the header) and
// checks every census pair against its role's FLOOR (the hard bar) + TARGET
// (the aspiration - paletteTargets('high-contrast') carries the AAA targets
// where achievable).
//   themeId: 'default' | 'high-contrast' (else LOUD REFUSAL, RangeError - the
//     paletteTargets precedent).
//   opts.baseTokens: an optional parseTokenTable output (a non-object is a
//     LOUD REFUSAL, TypeError); absent -> the DEFAULT_THEME_TOKENS snapshot.
//   opts.warn: the warnings-channel callback.
// Result (frozen): { themeId, ok, bar, results, summary, fails, warnings }.
//   * results: one entry per census pair - the audit entry + { role, floor,
//     target, floorMet, targetMet }. ratio null (a junk token) -> floorMet
//     false: an unmeasured pair is NOT a passing pair (the house stance).
//   * fails: the entries below their FLOOR. ok === fails.length === 0.
//   * summary: { total, passed, failed, floorFails, targetMisses, bar,
//     byCategory, byRole }. passed/failed ride the FLOOR stance (for the
//     frozen census the floors ARE the WCAG AA thresholds - text roles floor
//     4.5 = AA_NORMAL, border roles floor 3.0 = NON_TEXT - so the floor count
//     and the audit's AA count coincide; the gate states the floor stance
//     explicitly regardless).
//   * the DEFAULT theme's output is the honest S103-A census (22/5 - pinned
//     as the baseline): the 5 fails are the S103-B adjudication seeds, not
//     defects. The HIGH-CONTRAST palette passes its own gate (ok true, zero
//     floor fails - pinned).
// A census pair that maps to no role degrades to the WCAG AA threshold + a
// warning (documented fail-safe; the test pins ZERO fallbacks on the frozen
// data - a mismatch would be a derivation drift the test catches).
export function verifyTheme(themeId, opts = {}) {
  if (!THEME_IDS.includes(themeId)) {
    throw new RangeError(`verifyTheme: unknown theme ${desc(themeId)} - known themes: ${THEME_IDS.map((t) => `'${t}'`).join(', ')}`);
  }
  if (!isObj(opts)) throw new TypeError(`verifyTheme: opts must be an object, got ${desc(opts)}`);
  const warns = makeWarns(opts);
  if (opts.baseTokens !== undefined && !isObj(opts.baseTokens)) {
    throw new TypeError(`verifyTheme: opts.baseTokens must be an object (a parseTokenTable output), got ${desc(opts.baseTokens)}`);
  }
  const theme = THEMES[themeId];
  const base = opts.baseTokens !== undefined ? opts.baseTokens : DEFAULT_THEME_TOKENS;
  // The merge stance: the override map applied directly over the base table
  // (overrides win). The base is deep-frozen; the spread copies - no mutation.
  const effective = { ...base, ...theme.tokenOverrides };
  const bar = paletteTargets(themeId).bar;

  const audit = auditTokenPairs(effective, TOKEN_PAIRS, { warn: (m) => warns.push(`verifyTheme: ${m}`) });
  const results = [];
  const fails = [];
  const byCategory = {};
  const byRole = {};
  let passed = 0;
  let targetMisses = 0;
  audit.results.forEach((entry, i) => {
    const pair = TOKEN_PAIRS[i];
    const role = roleForPair(pair);
    let floor;
    let target;
    let roleName;
    if (role) {
      floor = role.floor;
      target = role.target;
      roleName = role.role;
    } else {
      // The documented fail-safe: no role match -> the WCAG AA threshold +
      // a warning (the frozen-data test pins this path never fires).
      floor = entry.nonText ? WCAG_THRESHOLDS.NON_TEXT : WCAG_THRESHOLDS.AA_NORMAL;
      target = floor;
      roleName = null;
      warns.push(`verifyTheme: census pair ${entry.fg} on ${entry.bg} maps to no palette role - fell back to the WCAG AA threshold`);
    }
    const floorMet = meets(entry.ratio, floor);
    const targetMet = meets(entry.ratio, target);
    if (floorMet) passed += 1; else fails.push(entry);
    if (!targetMet) targetMisses += 1;
    const cat = entry.category === null ? '(none)' : entry.category;
    if (!byCategory[cat]) byCategory[cat] = { total: 0, passed: 0, failed: 0 };
    byCategory[cat].total += 1;
    if (floorMet) byCategory[cat].passed += 1; else byCategory[cat].failed += 1;
    const rk = roleName === null ? '(no-role)' : roleName;
    if (!byRole[rk]) byRole[rk] = { total: 0, passed: 0, failed: 0 };
    byRole[rk].total += 1;
    if (floorMet) byRole[rk].passed += 1; else byRole[rk].failed += 1;
    results.push(deepFreeze({ ...entry, role: roleName, floor, target, floorMet, targetMet }));
  });

  const summary = deepFreeze({
    total: audit.results.length,
    passed,
    failed: audit.results.length - passed,
    floorFails: fails.length,
    targetMisses,
    bar,
    byCategory: deepFreeze(byCategory),
    byRole: deepFreeze(byRole)
  });
  return deepFreeze({
    themeId,
    ok: fails.length === 0,
    bar,
    results: deepFreeze(results),
    summary,
    fails: deepFreeze(fails),
    warnings: deepFreeze(warns.list)
  });
}

// ---------------------------------------------------------------------------
// 4. the CSS generation contract (themeCssBlock) for S105-B
// ---------------------------------------------------------------------------

// The root-class name a theme rides: 'theme-<id>' ('theme-high-contrast' /
// 'theme-default'). The S105-B GUI puts it on the app root; the custom
// properties cascade from the classed element over the :root baseline.
export function themeCssClassName(themeId) {
  if (!THEME_IDS.includes(themeId)) {
    throw new RangeError(`themeCssClassName: unknown theme ${desc(themeId)} - known themes: ${THEME_IDS.map((t) => `'${t}'`).join(', ')}`);
  }
  return `theme-${themeId}`;
}

// themeCssBlock(themeId): the CSS text the GUI applies - text-out only.
// Shape: the house banner comment + a root-class scoped '.theme-<id> { ... }'
// block carrying the theme's tokenOverrides as plain '#rrggbb' declarations
// (the :root familiarity order). The comment bodies carry NO '*/' sequences
// (the block round-trips through parseTokenTable - pinned in the test). The
// default theme's block is a ZERO-DECLARATION no-op marker (the :root
// baseline IS the default theme - the tokens stay UNTOUCHED; the S19-B media
// block's composition edge when the user explicitly picks default under an
// OS more query is documented in the header for S105-B to adjudicate).
// Unknown theme id -> LOUD REFUSAL (RangeError).
export function themeCssBlock(themeId) {
  if (!THEME_IDS.includes(themeId)) {
    throw new RangeError(`themeCssBlock: unknown theme ${desc(themeId)} - known themes: ${THEME_IDS.map((t) => `'${t}'`).join(', ')}`);
  }
  const theme = THEMES[themeId];
  const className = `theme-${themeId}`;
  const banner = '/* ---------------------------------------------------------------- S104 themes */';
  if (themeId === 'default') {
    const comment = [
      '/* Default theme (id \'default\'): the :root baseline IS the default theme -',
      '   zero token re-maps (the S59 brand-pink trade-off stands in default mode;',
      '   the gate output is the honest 22/5 census - the S103-B adjudication',
      '   seeds, not engine defects). The class is a no-op marker so the S105-B',
      '   picker applies theme classes uniformly. */'
    ].join('\n');
    return `${banner}\n${comment}\n.${className} {\n}\n`;
  }
  const comment = [
    '/* High-contrast theme (id \'high-contrast\'): the S19-B measured palette as',
    '   a root-class scoped token block. Derivation: every --nc-* override',
    '   serves a TOKEN_PAIRS census entry or a PALETTE_ROLES role (the',
    '   HC_TOKEN_DERIVATION table); 12 tokens are the S19-B block\'s own',
    '   values, 2 tokenize the S19-B darkened chip selectors, 1 is',
    '   S104-calibrated (status-ok, hue-locked) closing the gap the S19-B',
    '   "status chips >= 7:1" comment left open. The brand accent is',
    '   adjudicated HIGH-CONTRAST-FIRST on the fill side (accent-deep',
    '   7.7:1 AAA under the white ink); every border tier rides a 1.4.11-',
    '   compliant 3.0+ value (6.3/10.3 on white). The default theme stays',
    '   untouched - the S59 trade-off stands in default mode.',
    '   The S105-B picker applies this block by adding the class',
    '   \'theme-high-contrast\' to the app root - the custom properties cascade',
    '   over the :root baseline. Text-out only: the GUI owns the DOM. */'
  ].join('\n');
  const decls = Object.entries(theme.tokenOverrides)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n');
  return `${banner}\n${comment}\n.${className} {\n${decls}\n}\n`;
}

// ---------------------------------------------------------------------------
// 5. the prefers-contrast decision model (resolveEffectiveTheme)
// ---------------------------------------------------------------------------

// The decision stance as data (composing PREFERS_CONTRAST): the user's
// explicit choice always wins; on FIRST RUN (userPreference null/absent) the
// OS prefers-contrast query decides. The S105-B GUI persists userPreference
// in ui-prefs (absent stays absent = first run) and reads
// matchMedia(PREFERS_CONTRAST.query) for mediaQueryMatches.
export const THEME_DECISION = deepFreeze({
  stance: 'the user\'s explicit choice wins; first run (userPreference null) the prefers-contrast media stance applies (the roadmap S105-B stance + the PREFERS_CONTRAST model)',
  query: PREFERS_CONTRAST.query,
  sources: {
    user: 'the persisted ui-prefs value decided the theme',
    firstRunMedia: 'no persisted choice - the OS prefers-contrast query decided (mediaQueryMatches true -> high-contrast, false -> default)',
  },
  uiPrefsShape: {
    store: 'ui-prefs',
    key: 'theme',
    values: [...THEME_IDS],
    absent: 'first run - resolveEffectiveTheme applies the media stance; absent stays absent until the user picks'
  }
});

// resolveEffectiveTheme(input): the pure decision model.
//   input: { mediaQueryMatches: boolean, userPreference: 'default' |
//   'high-contrast' | null }. A NON-OBJECT input is a LOUD REFUSAL (TypeError
//   - the wcagLevel opts precedent); the FIELDS are junk-tolerant: an
//   unknown userPreference degrades to null + warning (the media stance),
//   a non-boolean mediaQueryMatches degrades to false + warning (fail-safe:
//   no automatic high contrast without an affirmative query). Junk values
//   NEVER throw. Result (frozen): { themeId, source, warnings }.
export function resolveEffectiveTheme(input) {
  if (!isObj(input)) throw new TypeError(`resolveEffectiveTheme: input must be an object { mediaQueryMatches, userPreference }, got ${desc(input)}`);
  const warns = makeWarns(null);
  let userPreference = input.userPreference;
  if (userPreference === undefined) userPreference = null;
  if (userPreference !== null && !THEME_IDS.includes(userPreference)) {
    warns.push(`resolveEffectiveTheme: unknown userPreference ${desc(userPreference)} - treated as null (the media stance applies)`);
    userPreference = null;
  }
  let mediaQueryMatches = input.mediaQueryMatches;
  if (typeof mediaQueryMatches !== 'boolean') {
    warns.push(`resolveEffectiveTheme: mediaQueryMatches must be a boolean, got ${desc(mediaQueryMatches)} - treated as false (fail-safe)`);
    mediaQueryMatches = false;
  }
  if (userPreference !== null) {
    return deepFreeze({ themeId: userPreference, source: THEME_DECISION.sources.user, warnings: deepFreeze(warns.list) });
  }
  const themeId = mediaQueryMatches ? 'high-contrast' : 'default';
  return deepFreeze({ themeId, source: THEME_DECISION.sources.firstRunMedia, warnings: deepFreeze(warns.list) });
}

// ---------------------------------------------------------------------------
// 6. the S19-B reference reconciliation (hcReferenceReconciliation)
// ---------------------------------------------------------------------------

// The numeric agreement tolerance: the HC_REFERENCE_MEASURES numbers are
// 1-decimal roundings of the S19-B comment's measurements - a delta within
// 0.15 counts as agreement (17.8 vs 17.758 = 0.042 etc.).
const REF_TOLERANCE = 0.15;

// hcReferenceReconciliation(): the HC palette's measured pairs vs the
// S19-B block's HC_REFERENCE_MEASURES stances - the honest agreement/
// divergence report (the task's reconciliation contract). Entries carry
// refValue, the measured ratio (over the HC effective table's grounds), the
// agrees stance + the divergence note. The known divergences are DOCUMENTED,
// not hidden:
//   * textMuted: the 9.8 reference reproduces on its own ground (cream,
//     9.786); the HC white ground measures 10.301 - the stance holds either
//     way (>= the 7.0 target).
//   * accentTextOnWhite: the comment's 5.7 corresponds to #C2255C (the S59
//     value, 5.656); the block's shipped --nc-accent-ink #A01B47 measures
//     7.657 - the comment understates the shipped value ("one notch further"
//     bump postdated the note). The palette keeps the shipped anchor.
//   * statusChips: the '>= 7' stance AGREES at the S104 token level (min
//     7.469); the S19-B block's own table would diverge on mint-100/butter-
//     100 (its selector-darkened chips only) - the S104 closure is the
//     documented improvement.
// Junk-tolerant: opts.warn rides the warnings channel (no junk path expected
// on the frozen data - the test pins zero warnings).
export function hcReferenceReconciliation(opts = {}) {
  if (!isObj(opts)) throw new TypeError(`hcReferenceReconciliation: opts must be an object, got ${desc(opts)}`);
  const warns = makeWarns(opts);
  const table = { ...DEFAULT_THEME_TOKENS, ...HC_TOKEN_OVERRIDES };
  const measure = (fg, bg) => {
    const r = contrastRatio(fg, bg);
    if (r === null) {
      warns.push(`hcReferenceReconciliation: unmeasurable pair ${fg} on ${bg}`);
    }
    return r;
  };
  const ref = HC_REFERENCE_MEASURES;
  const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);

  const textMutedOnWhite = measure(HC_TOKEN_OVERRIDES['--nc-text-muted'], '#FFFFFF');
  const textMutedOnCream = measure(HC_TOKEN_OVERRIDES['--nc-text-muted'], '#FFF7FB');
  const accentInkOnWhite = measure(HC_TOKEN_OVERRIDES['--nc-accent-ink'], '#FFFFFF');
  const s59AccentOnWhite = measure('#C2255C', '#FFFFFF');
  const statusPairs = [
    measure('#1B5245', '#D7F7EE'), measure('#1B5245', '#FFF0F7'), measure('#1B5245', '#FFFFFF'),
    measure('#6B4700', '#FFF4D1'), measure('#6B4700', '#FFF0F7'), measure('#6B4700', '#FFFFFF'),
    measure('#8E1B1B', '#FFE3E3'), measure('#8E1B1B', '#FFF0F7'), measure('#8E1B1B', '#FFFFFF')
  ];
  const statusMin = statusPairs.every((v) => v !== null) ? Math.min(...statusPairs) : null;
  const borderBase = measure('#6B5A75', '#FFFFFF');
  const borderStrong = measure('#4A3B52', '#FFFFFF');

  const entries = [];
  const addNumeric = (key, refValue, measured, ground, note) => {
    const delta = measured === null ? null : Math.abs(measured - refValue);
    const agrees = delta !== null && delta <= REF_TOLERANCE;
    entries.push(deepFreeze({
      key, refValue, measured: round1(measured), ground, delta: delta === null ? null : Math.round(delta * 1000) / 1000,
      agrees, note
    }));
  };
  addNumeric('text', ref.text, measure('#1F1423', '#FFFFFF'), '#FFFFFF',
    'the S19-B comment\'s own number reproduces (17.758 rounds to 17.8)');
  addNumeric('textSoft', ref.textSoft, measure('#3A2D42', '#FFFFFF'), '#FFFFFF',
    'the S19-B comment\'s own number reproduces (12.852 rounds to 12.9)');
  addNumeric('textMuted', ref.textMuted, textMutedOnCream, '#FFF7FB (cream - the reference ground; the S19-B comment measured on the default --nc-bg)',
    `the 9.8 reference reproduces on its own ground (${round1(textMutedOnCream)} on cream); the HC bg re-map to white RAISES the ratio to ${round1(textMutedOnWhite)} on #FFFFFF - the stance (>= 7.0 target) holds on either ground`);
  addNumeric('whiteOnAccentDeep', ref.whiteOnAccentDeep, measure('#FFFFFF', '#A01B47'), '#FFFFFF',
    'contrast is symmetric - the same pair the accentTextOnWhite entry measures from the ink side');

  const bordersAgree = borderBase !== null && borderStrong !== null && borderBase >= 3.0 && borderStrong >= 3.0;
  entries.push(deepFreeze({
    key: 'borders', refValue: ref.borders, measured: { base: round1(borderBase), strong: round1(borderStrong) }, ground: '#FFFFFF',
    agrees: bordersAgree,
    note: 'the ">= 3" stance (the S19-B "borders >= 3:1 graphics" comment): both tiers clear 3.0 with headroom - the stance-level reference AGREES (the measured values exceed it, as a ">= " stance permits)'
  }));

  const accentDiverges = accentInkOnWhite !== null && Math.abs(accentInkOnWhite - ref.accentTextOnWhite) > REF_TOLERANCE;
  entries.push(deepFreeze({
    key: 'accentTextOnWhite', refValue: ref.accentTextOnWhite, measured: round1(accentInkOnWhite), ground: '#FFFFFF',
    delta: accentInkOnWhite === null ? null : Math.round((accentInkOnWhite - ref.accentTextOnWhite) * 1000) / 1000,
    agrees: !accentDiverges,
    note: `DOCUMENTED DIVERGENCE: the comment's 5.7 corresponds to #C2255C (the S59 value - ${round1(s59AccentOnWhite)} on white, within tolerance); the block's SHIPPED --nc-accent-ink #A01B47 measures ${round1(accentInkOnWhite)} - the "one notch further" bump postdated the measurement note, so the comment UNDERSTATES the shipped value. The palette keeps the shipped anchor (#A01B47).`
  }));

  const statusAgree = statusMin !== null && statusMin >= 7.0;
  entries.push(deepFreeze({
    key: 'statusChips', refValue: ref.statusChips, measured: { min: round1(statusMin) }, ground: 'mint-100 / butter-100 / #FFE3E3 / blush-50 / white',
    agrees: statusAgree,
    note: 'the ">= 7" stance AGREES at the S104 token level (every status pair >= 7.47). The S19-B block\'s own table would DIVERGE on mint-100/butter-100 (its selector-darkened chips cover only 2 surfaces; .org-chip.kw kept the S51 4.75 ink) - the S104 status-token overrides close the gap: the documented improvement.'
  }));

  const agreed = entries.filter((e) => e.agrees).length;
  return deepFreeze({
    palette: 'high-contrast',
    referenceSource: ref.source,
    tolerance: REF_TOLERANCE,
    entries: deepFreeze(entries),
    summary: deepFreeze({ total: entries.length, agreed, divergent: entries.length - agreed }),
    stance: 'the S19-B block is media-query-scoped legacy; the S105-B class-scoped block supersedes it on an explicit high-contrast pick and composes with it on the OS query alone - conflict-free by construction (all 12 census-scope tokens agree; pinned in the test). The S104 block adds the status-token closure the S19-B block lacks.',
    warnings: deepFreeze(warns.list)
  });
}

// ---------------------------------------------------------------------------
// 7. the S105-B consumer contract (apply flow + prefs shape, as data)
// ---------------------------------------------------------------------------

export const S105_CONTRACT = deepFreeze({
  applyFlow: [
    'decide: resolveEffectiveTheme({ mediaQueryMatches: matchMedia(PREFERS_CONTRAST.query).matches, userPreference: the ui-prefs value }) - or the picker\'s explicit choice',
    'class: remove the previous theme-* class from the app root, add themeCssClassName(themeId)',
    'style: inject/replace the themeCssBlock(themeId) text in a <style> element (the GUI owns the DOM; the engine is text-out only)',
    're-verify: verifyTheme(themeId) - the harness reads the active theme\'s pairs (the roadmap acceptance: "contrast re-verified post-switch")'
  ],
  prefsShape: THEME_DECISION.uiPrefsShape,
  cssShape: 'root-class scoped \'.theme-<id> { --nc-*: <hex>; }\' block - house comment conventions, no \'*/\' sequences inside the comment bodies',
  knownEdge: 'the S19-B :root media block still re-points when the OS queries prefers-contrast: more and the user explicitly picked \'default\' - S105-B adjudicates (the roadmap stance: the user\'s explicit choice wins); the engine\'s default block stays a zero-declaration no-op marker'
});