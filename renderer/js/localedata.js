// renderer/js/localedata.js - Sprint 101-A (task-163): the LOCALE FOUNDATION
// engine for NovaCut Studio's i18n expansion (Phase 13 "Global & Accessible",
// sprints 101-108 -> v2.11.0). Same house discipline as lanemodel.js /
// textpresets.js / scalemodel.js: pure ESM (NO DOM, NO node built-ins at top
// level - Intl/Date/Math are JS language-level globals and are allowed),
// frozen-input purity (same inputs -> deep-equal outputs, outputs deep-frozen,
// inputs never mutated), junk tolerance through a warnings channel (an optional
// opts.warn callback + internal lists), and NO throws anywhere - every junk
// input degrades with a warning (documented loud-refusal exception: this
// engine has none).
//
// ---------- what this engine owns ----------
//   1. LOCALE REGISTRY (LOCALES): the shipped locales (en, zh-TW, zh-HK + the
//      S102 major-5 promotion: es, pt-BR, hi - the EXACT ids i18n.js keys its
//      catalogs with, see the composition stance below) plus the remaining
//      N58 research candidates (id, ar) registered as status:'candidate'
//      entries, rule-ready. Every entry carries
//      { id, label (native name), pluralRules, dir, fallback, status }:
//      S102 picks/promotes locales purely as DATA - validateLocaleEntry() is
//      the shape gate - and no engine logic ever changes for a new locale.
//   2. PLURALIZATION RULES (PLURAL_RULES): CLDR-style cardinal plural
//      categories per locale as frozen DATA (a minimal rule-AST: var-equality
//      { var, eq|neq }, inclusive ranges { var, range }, modulus forms
//      { var, mod, eq|neq|range }, and { all }/{ any } combinators) plus a
//      pure evaluator: pluralCategory(locale, n) and pickPlural(locale, n,
//      forms) - forms is an object keyed by category, falling back to
//      'other' per the CLDR other rule.
//   3. FORMATTING HELPERS: pure Intl-wrapped formatNumber / formatDate /
//      formatRelativeTime with fixed-input determinism. They COMPOSE with the
//      app's current formatting stance (app.js formats with bare
//      toLocaleDateString()/toLocaleTimeString()/toLocaleString() under the
//      SYSTEM locale today); these helpers take the locale explicitly so the
//      S101-B surface can format under the ACTIVE locale. They do not replace
//      the existing call sites.
//   4. DIRECTION MODEL: dir per locale ('ltr' | 'rtl'; the N61 RTL
//      groundwork). directionFor(locale) is the root-plumbing contract S106-B
//      consumes (documented below).
//   5. FALLBACK-CHAIN RESOLVER: fallbackChain(locale) -> [locale, ...declared
//      parents, 'en'] and resolveKey(catalogs, key, locale) - the runtime twin
//      of the coverage machinery. The shipped data mirrors i18n.js's actual
//      stance (documented below: NO intermediate 'zh' step).
//   6. CATALOG-SHAPE VALIDATOR: validateCatalogShape(reference, candidate) ->
//      { missing, extra, ok } - the headless twin of i18n.js's
//      coverageReport/coverage machinery. S102 runs it over every new catalog
//      at 100%.
//   7. LOCALE-SWITCH EVENT CONTRACT: localeSwitchState(locale) -> the frozen
//      pure-data shape (active locale + label + dir + chain + shipped +
//      categories) a GUI locale-switch needs. The actual switching (i18n.js
//      setLocale + onLocaleChange + the picker) stays S101-B's GUI.
//
// ---------- i18n.js composition stance (READ-ONLY) ----------
//   i18n.js is the app's translation machinery (~3625 keys x 2 catalogs, the
//   t() interpolation, the coverageReport audit, the data-i18n walker, the
//   locale switcher state). This engine is its DATA FOUNDATION and does NOT
//   import it: i18n.js stays byte-stable (the roadmap's S102 acceptance
//   "zh/en byte-stable") and this engine stays hermetic (lanemodel.js
//   precedent: mirror the constants, PIN the agreement in tests instead of
//   importing). tests/localedata.test.mjs pins shippedLocales()/DEFAULT_LOCALE
//   against i18n.js's SUPPORTED_LOCALES/DEFAULT_LOCALE and validates the REAL
//   CATALOGS key sets through validateCatalogShape.
//   Findings from the 2026-12-10 reading of i18n.js (the pins above are the
//   drift protection for them; updated for the traditional-script pass and the
//   zh-HK addition):
//     * locale ids: SUPPORTED_LOCALES = ['en', 'zh-TW', 'zh-HK', 'es', 'pt-BR',
//       'hi'] (the S102 major-5 promotion, owner decision 2026-12-10; the zh id
//       was RENAMED zh-CN -> zh-TW and a zh-HK sibling appended by the owner's
//       traditional-script directive - the house ships no simplified catalog),
//       DEFAULT_LOCALE = 'en', LOCALE_LABELS = { en: 'EN', 'zh-TW': '中文（臺）',
//       'zh-HK': '中文（港）', es: 'ES', pt-BR: 'PT', hi: 'हिं' } - the
//       registry's shipped entries mirror these ids exactly (statuses flipped
//       candidate -> shipped, DATA-only); the labels are the app's SHORT
//       switcher forms (the registry keeps the native names; the two zh labels
//       carry region markers so the button + menu tell the variants apart).
//     * zh stance: environment detection maps /^zh/i navigator.language to a
//       TRADITIONAL catalog - an HK/MO region tag (zh-HK / zh-MO / zh-Hant-HK)
//       resolves to 'zh-HK', every other zh tag (zh / zh-TW / zh-CN / zh-Hans;
//       bare 'zh' is never a locale of the app) to 'zh-TW' - and t() falls back
//       active locale -> en -> the key itself. There is NO intermediate 'zh'
//       step and no 'zh' catalog exists - so fallbackChain('zh-TW') is
//       ['zh-TW', 'en'] and fallbackChain('zh-HK') is ['zh-HK', 'en'],
//       mirroring the app's actual behavior (exact match, not parent). A
//       pre-rename persisted 'zh-CN' preference is migrated to 'zh-TW' by
//       i18n.js's initLocale() legacy map.
//     * catalog shape: CATALOGS = { en: {...}, 'zh-TW': {...}, 'zh-HK': {...} }
//       - flat key->string maps, dot-namespaced keys; the two zh catalogs share
//       one key set (~239/3874 values differ by TW-vs-HK glyph); coverageReport
//       counts an empty-string value as MISSING - resolveKey/validateCatalogShape
//       mirror that value-aware stance.
//
// ---------- CLDR rule sources + versions ----------
//   Rule text: unicode-org/cldr common/supplemental/plurals.xml (main
//   branch, fetched 2026-12-10; CLDR 48/49 era). The exact source group is
//   documented inline at every rule table. Category sets:
//     en            - group "ast de en et fi fy ia ie io ji lij nl sc sv sw
//                     ur yi" (2: one,other):  one: i = 1 and v = 0
//     zh-TW         - root group (1: other):  other-only. Chinese has NO
//                     grammatical number marking; the house catalogs carry no
//                     plural forms today - the table is the future-proof
//                     shape S102+ plural strings ride.
//     es            - locales="es" (3: one,many,other): one: n = 1; many and
//                     other per CLDR (the 'many' e-operand quirk below).
//     pt-BR         - locales="fr pt" (3: one,many,other) - pt-BR inherits
//                     pt (plurals.xml carries no separate pt_BR entry):
//                     one: i = 0..1; many per the shared e-operand rule.
//     hi            - group "am as bn doi fa gu hi kn kok kok_Latn pcm tg vi
//                     zu" (2: one,other): one: i = 0 or n = 1.
//     id            - root group (1: other): other-only (Indonesian has no
//                     grammatical number marking).
//     ar            - locales="ar ars" (6: zero,one,two,few,many,other):
//                     zero: n = 0; one: n = 1; two: n = 2; few: n % 100 =
//                     3..10; many: n % 100 = 11..99; other.
//   Runtime pin: ICU 78.3 (Node 24.22.3's ICU version) = CLDR 48
//   data (ICU 78 <-> CLDR 48 per unicode-org/icu docs/download/78.md). The
//   tests pin pluralCategory against Intl.PluralRules across the locale x
//   number matrix - that agreement IS the drift protection (the tables are
//   DATA; Intl is the reference implementation).
//   Documented ICU quirks (all probed 2026-12-10; the engine stance per
//   quirk is documented here so a future reviewer never has to re-derive):
//     * ABSOLUTE value: ICU applies the rules to |n| (probed:
//       Intl.PluralRules('en').select(-1) === 'one',
//       ('ar').select(-11) === 'many'). The engine's operands are likewise
//       derived from |n| (n' = |n|, i = floor(|n|)).
//     * OPERAND PRECISION: ICU normalizes programmatic number input by
//       rounding to 3 decimal places before operand extraction (probed:
//       en 1.00049 -> 'one' but 1.0005 -> 'other'; es 1000000.0004 -> 'many'
//       but 1000000.0006 -> 'other'; ar 2.0004 -> 'two' but 2.0006 ->
//       'other'). The engine uses EXACT decimal semantics (the CLDR rules
//       themselves are exact); the pinned agreement matrix is exact values,
//       where the two stances coincide by construction. Beyond 3 decimal
//       places, near a category boundary, the engine may differ from ICU -
//       a documented edge, not a drift.
//     * es/pt 'many' e-operand: CLDR v38+ plural-rule syntax (the 'e' operand
//       is the scientific-notation exponent - see the ruby-cldr#63 /
//       icu4x#1091 records). For programmatic number input (this engine and
//       Intl.PluralRules.select alike take plain numbers) the exponent is
//       always 0, so CLDR's "e = 0 and i != 0 and i % 1000000 = 0 and v = 0
//       or e != 0..5" reduces to the effective form the tables carry:
//       many: i != 0 and i % 1000000 = 0 and v = 0. Probed against ICU 78.3
//       (1000000/2000000/10000000/-1000000 -> many; 1500000/2500000/0 ->
//       not many for es).
//
// ---------- consumer contracts ----------
//   S101-B (locale surface GUI): localeSwitchState(locale) is the pure-data
//     shape the picker/switch consumes:
//       { locale, known, label, dir, chain, shipped, status, categories }
//     The GUI owns the actual switching: i18n.js setLocale() + onLocaleChange()
//     stay the app's machinery; the engine never holds locale state.
//   S102 (locale content): registry additivity - a new locale is a DATA entry
//     (validateLocaleEntry is the gate; the shipped LOCALES table proves the
//     shape), plural forms ride pickPlural, and validateCatalogShape runs
//     over every new catalog against the en reference at 100% (missing must
//     be empty; extra is reported too - the shape contract is strict on both
//     sides, a documented step beyond coverageReport's missing-only pct).
//   S106-B (RTL readiness): the root-plumbing contract - directionFor(locale)
//     (and localeSwitchState().dir) is what the GUI sets on the app root
//     element when an RTL locale is active. Today only 'ar' is rtl (a candidate, not
//     shipped - the honest scoping the roadmap asks for); any future rtl
//     registry entry rides the same path with zero code changes. The logical-
//     property CSS audit is S106-B's; the engine only supplies the model.
//
// ---------- purity + determinism ----------
//   No fs, no Date.now(), no Math.random(), no uid(); Intl formatters are
//   built per call (no caches - frozen-input purity over micro-perf); every
//   returned object/array is deep-frozen; the same input always yields a
//   deep-equal result. Warning messages are prefixed "[localedata]".
// ============================================================================

// ---------------------------------------------------------------------------
// helpers (house shapes: lanemodel.js deepFreeze/makeWarns/desc, scalemodel.js
// numeric coercion)
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Finite-number coercion (lanemodel.js lmNum stance: numbers + non-blank
// numeric strings; arrays/objects/booleans/NaN/Infinity never sneak through).
function ldNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Safe description for warning messages (scalemodel.js desc stance:
// JSON.stringify omits functions and throws on cycles, so the junk path falls
// back to String).
const desc = (v) => {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  if (s === undefined) s = String(v);
  return s.slice(0, 40);
};

// The warnings channel: collect into a list AND forward to opts.warn when the
// caller supplied one (lanemodel.js makeWarns precedent). No console: the
// engine is headless-pure; the caller decides what a warning means.
function makeWarns(opts) {
  const list = [];
  const cb = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : null;
  const push = (msg) => { list.push(msg); if (cb) cb(msg); };
  return { list, push };
}

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ---------------------------------------------------------------------------
// 1. PLURALIZATION RULES - CLDR-style cardinal categories as frozen DATA
// ---------------------------------------------------------------------------
// Rule-AST vocabulary (the minimal subset the shipped + candidate tables
// need; S102 extends by adding DATA, never by touching the evaluator):
//   { var: 'n'|'i'|'v', eq: k }        operand equals k
//   { var: ..., neq: k }               operand not-equals k
//   { var: ..., range: [lo, hi] }      lo <= operand <= hi (CLDR "a..b")
//   { var: ..., mod: m, eq|neq|range } (operand % m) then the predicate
//   { all: [...] }                     every child matches (CLDR "and")
//   { any: [...] }                     some child matches (CLDR "or")
// Operands (documented ICU-agreeing stance): n' = |n|, i = floor(|n|),
// v = fraction-digit count of |n|'s shortest decimal representation
// (exponential-notation values: v = 0 - a documented edge; the pinned
// matrix avoids it). 'other' is the implicit CLDR fallback: every table's
// categories end with 'other' (validateLocaleEntry enforces it for new
// entries; the tests pin the shipped tables). Exported frozen so S102/tests
// can read the rule tables without re-deriving them.
export const PLURAL_RULES = deepFreeze({
  en: {
    id: 'en',
    categories: ['one', 'other'],
    // CLDR cardinal, group "ast de en et fi fy ia ie io ji lij nl sc sv sw
    // ur yi": one: i = 1 and v = 0; other: fallback.
    rules: [
      { category: 'one', when: { all: [{ var: 'i', eq: 1 }, { var: 'v', eq: 0 }] } }
    ]
  },
  'zh-TW': {
    id: 'zh-TW',
    categories: ['other'],
    // CLDR cardinal, root group ("... zh"): other-only. Chinese has no
    // grammatical number marking - the house catalogs carry no plural forms
    // today; this table is the future-proof shape (S102+ plural strings ride
    // pickPlural without any rule-table edit).
    rules: []
  },
  'zh-HK': {
    id: 'zh-HK',
    categories: ['other'],
    // CLDR cardinal, root group ("... zh"): other-only - identical stance to
    // zh-TW (Chinese has no grammatical number marking); the HK traditional
    // catalog shares the zh plural shape.
    rules: []
  },
  es: {
    id: 'es',
    categories: ['one', 'many', 'other'],
    // CLDR cardinal, locales="es": one: n = 1; many: "e = 0 and i != 0 and
    // i % 1000000 = 0 and v = 0 or e != 0..5"; other: fallback. The 'e'
    // operand (scientific-notation exponent, CLDR v38+ syntax) is always 0
    // for programmatic number input, so the effective form carried here is
    // many: i != 0 and i % 1000000 = 0 and v = 0 (header: the quirk record;
    // pinned against ICU 78.3).
    rules: [
      { category: 'one', when: { var: 'n', eq: 1 } },
      { category: 'many', when: { all: [
        { var: 'i', neq: 0 },
        { var: 'i', mod: 1000000, eq: 0 },
        { var: 'v', eq: 0 }
      ] } }
    ]
  },
  'pt-BR': {
    id: 'pt-BR',
    categories: ['one', 'many', 'other'],
    // CLDR cardinal, locales="fr pt" (pt-BR inherits pt - plurals.xml carries
    // no separate pt_BR entry): one: i = 0..1; many: the shared e-operand
    // rule (effective form below, same record as es); other: fallback.
    // Probed: 0/0.5/1/1.5 -> one, 1000000 -> many, 2/100 -> other.
    rules: [
      { category: 'one', when: { var: 'i', range: [0, 1] } },
      { category: 'many', when: { all: [
        { var: 'i', neq: 0 },
        { var: 'i', mod: 1000000, eq: 0 },
        { var: 'v', eq: 0 }
      ] } }
    ]
  },
  hi: {
    id: 'hi',
    categories: ['one', 'other'],
    // CLDR cardinal, group "am as bn doi fa gu hi kn kok kok_Latn pcm tg vi
    // zu": one: i = 0 or n = 1; other: fallback. (Note: "i = 0 or n = 1" is
    // extensionally n in [0, 1] for the absolute-value operands this engine
    // derives - probed: 0/0.5/0.999/1 -> one, 1.5/2/100 -> other.)
    rules: [
      { category: 'one', when: { any: [{ var: 'i', eq: 0 }, { var: 'n', eq: 1 }] } }
    ]
  },
  id: {
    id: 'id',
    categories: ['other'],
    // CLDR cardinal, root group ("... id ..."): other-only (Indonesian has
    // no grammatical number marking - same stance as zh-TW).
    rules: []
  },
  ar: {
    id: 'ar',
    categories: ['zero', 'one', 'two', 'few', 'many', 'other'],
    // CLDR cardinal, locales="ar ars": zero: n = 0; one: n = 1; two: n = 2;
    // few: n % 100 = 3..10; many: n % 100 = 11..99; other: fallback. The
    // full Arabic cardinal set (probed against ICU 78.3 incl. the negative
    // absolute-value stance: -1 -> one, -3 -> few, -11 -> many, -110 -> few).
    rules: [
      { category: 'zero', when: { var: 'n', eq: 0 } },
      { category: 'one', when: { var: 'n', eq: 1 } },
      { category: 'two', when: { var: 'n', eq: 2 } },
      { category: 'few', when: { var: 'n', mod: 100, range: [3, 10] } },
      { category: 'many', when: { var: 'n', mod: 100, range: [11, 99] } }
    ]
  }
});

// Operand extraction (the documented ICU-agreeing stance - header quirk 1):
// rules apply to the ABSOLUTE value; i = integer part; v = fraction digits of
// the shortest decimal representation (exponential values: v = 0).
function pluralOperands(n) {
  const abs = Math.abs(n);
  const s = String(abs);
  let v = 0;
  const dot = s.indexOf('.');
  if (dot >= 0 && s.indexOf('e') < 0 && s.indexOf('E') < 0) v = s.length - dot - 1;
  return { n: abs, i: Math.floor(abs), v };
}

// Rule-AST evaluator (pure; the vocabulary is the table's own data - an
// unknown node shape simply matches nothing, degrading to 'other').
function evalLeaf(node, ops) {
  if (!isObj(node)) return false;
  const varName = node.var;
  if (varName !== 'n' && varName !== 'i' && varName !== 'v') return false;
  let value = ops[varName];
  if ('mod' in node) {
    const m = node.mod;
    if (typeof m !== 'number' || !Number.isFinite(m) || m === 0) return false;
    value = value % m;
  }
  if ('eq' in node) return value === node.eq;
  if ('neq' in node) return value !== node.neq;
  if ('range' in node && Array.isArray(node.range) && node.range.length === 2) {
    const lo = node.range[0];
    const hi = node.range[1];
    if (typeof lo !== 'number' || typeof hi !== 'number') return false;
    return value >= lo && value <= hi;
  }
  return false;
}

function evalWhen(node, ops) {
  if (!isObj(node)) return false;
  if ('all' in node && Array.isArray(node.all)) return node.all.every((c) => evalWhen(c, ops));
  if ('any' in node && Array.isArray(node.any)) return node.any.some((c) => evalWhen(c, ops));
  return evalLeaf(node, ops);
}

// ---------------------------------------------------------------------------
// 2. LOCALE REGISTRY - the shipped locales + the N58 candidates as data
// ---------------------------------------------------------------------------
// Entry shape (the S102 additivity contract): { id, label, pluralRules, dir,
// fallback, status }. status: 'shipped' = in i18n.js's SUPPORTED_LOCALES with
// a catalog; 'candidate' = rule-ready, no catalog yet (S102's research picks
// 2-3 by promoting status + appending the catalog - data-only). fallback:
// the declared parent locale id; 'en' for every shipped entry (mirroring
// i18n.js's t() stance - there are no intermediate parent steps in the app
// today; a future entry MAY declare a real parent, e.g. fallback: 'pt', and
// fallbackChain walks it generically). Labels are the native names; the two
// traditional Chinese entries mirror i18n.js LOCALE_LABELS' region-marked
// switcher forms ('中文（臺）' / '中文（港）') so the button + menu agree.
const LOCALES = deepFreeze([
  { id: 'en', label: 'English', dir: 'ltr', fallback: 'en', status: 'shipped', pluralRules: PLURAL_RULES.en },
  { id: 'zh-TW', label: '中文（臺）', dir: 'ltr', fallback: 'en', status: 'shipped', pluralRules: PLURAL_RULES['zh-TW'] },
  { id: 'zh-HK', label: '中文（港）', dir: 'ltr', fallback: 'en', status: 'shipped', pluralRules: PLURAL_RULES['zh-HK'] },
  { id: 'es', label: 'español', dir: 'ltr', fallback: 'en', status: 'shipped', pluralRules: PLURAL_RULES.es },
  { id: 'pt-BR', label: 'português (Brasil)', dir: 'ltr', fallback: 'en', status: 'shipped', pluralRules: PLURAL_RULES['pt-BR'] },
  { id: 'hi', label: 'हिन्दी', dir: 'ltr', fallback: 'en', status: 'shipped', pluralRules: PLURAL_RULES.hi },
  { id: 'id', label: 'Indonesia', dir: 'ltr', fallback: 'en', status: 'candidate', pluralRules: PLURAL_RULES.id },
  { id: 'ar', label: 'العربية', dir: 'rtl', fallback: 'en', status: 'candidate', pluralRules: PLURAL_RULES.ar }
]);

// The default locale id (mirrors i18n.js DEFAULT_LOCALE - pinned in tests).
export const DEFAULT_LOCALE = 'en';

/** The shipped locale ids, in registry order (mirrors i18n.js
 *  SUPPORTED_LOCALES - pinned in tests). Frozen. */
export function shippedLocales() {
  return deepFreeze(LOCALES.filter((e) => e.status === 'shipped').map((e) => e.id));
}

/** The whole registry (frozen data - S102 reads it additively). */
export function locales() {
  return LOCALES;
}

/** The registry entry for a locale id, or null. */
export function localeById(id) {
  if (typeof id !== 'string') return null;
  for (const e of LOCALES) if (e.id === id) return e;
  return null;
}

/** True when the id is a registered locale. */
export function isKnownLocale(id) {
  return localeById(id) !== null;
}

// ---------------------------------------------------------------------------
// 3. validateLocaleEntry - the S102 additivity gate (shape only, never throws)
// ---------------------------------------------------------------------------

// A valid rule-AST node (recursive; the vocabulary the evaluator speaks).
function isValidWhen(node, depth) {
  if (depth > 8) return false;
  if (!isObj(node)) return false;
  if ('all' in node || 'any' in node) {
    const key = 'all' in node ? 'all' : 'any';
    const arr = node[key];
    if (!Array.isArray(arr) || arr.length === 0) return false;
    return arr.every((c) => isValidWhen(c, depth + 1));
  }
  const varName = node.var;
  if (varName !== 'n' && varName !== 'i' && varName !== 'v') return false;
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  if ('mod' in node && (!isNum(node.mod) || node.mod === 0)) return false;
  const preds = ['eq', 'neq', 'range'].filter((k) => k in node);
  if (preds.length === 0) return false;
  for (const k of preds) {
    if (k === 'range') {
      if (!Array.isArray(node.range) || node.range.length !== 2) return false;
      if (!isNum(node.range[0]) || !isNum(node.range[1])) return false;
      if (node.range[0] > node.range[1]) return false;
    } else if (!isNum(node[k])) return false;
  }
  return true;
}

/**
 * Shape-gate for a registry entry (the S102 additivity contract): checks the
 * full entry shape WITHOUT consulting the registry, so a synthetic candidate
 * validates with zero code changes. Returns a frozen
 * { ok, problems } - problems is a human-readable list (empty when ok).
 */
export function validateLocaleEntry(entry, opts) {
  const warns = makeWarns(opts);
  const problems = [];
  if (!isObj(entry)) {
    warns.push(`[localedata] validateLocaleEntry: entry is not a plain object (${desc(entry)})`);
    return deepFreeze({ ok: false, problems: ['entry: not a plain object'] });
  }
  if (typeof entry.id !== 'string' || entry.id.trim() === '') problems.push('id: missing or not a non-empty string');
  if (typeof entry.label !== 'string' || entry.label === '') problems.push('label: missing or not a string');
  if (entry.dir !== 'ltr' && entry.dir !== 'rtl') problems.push('dir: must be "ltr" or "rtl"');
  if (typeof entry.fallback !== 'string' || entry.fallback.trim() === '') problems.push('fallback: missing or not a non-empty string');
  if (entry.status !== 'shipped' && entry.status !== 'candidate') problems.push('status: must be "shipped" or "candidate"');
  const pr = entry.pluralRules;
  if (!isObj(pr)) {
    problems.push('pluralRules: missing or not a plain object');
  } else {
    if (!Array.isArray(pr.categories) || pr.categories.length === 0) {
      problems.push('pluralRules.categories: must be a non-empty array');
    } else {
      if (!pr.categories.every((c) => typeof c === 'string' && c !== '')) {
        problems.push('pluralRules.categories: every category must be a non-empty string');
      }
      if (pr.categories[pr.categories.length - 1] !== 'other') {
        problems.push('pluralRules.categories: the last category must be "other" (the CLDR fallback rule)');
      }
    }
    if (!Array.isArray(pr.rules)) {
      problems.push('pluralRules.rules: must be an array');
    } else {
      pr.rules.forEach((rule, idx) => {
        if (!isObj(rule) || typeof rule.category !== 'string') {
          problems.push(`rules[${idx}]: not a { category, when } record`);
          return;
        }
        if (Array.isArray(pr.categories) && !pr.categories.includes(rule.category)) {
          problems.push(`rules[${idx}]: category "${rule.category}" is not declared in categories`);
        }
        if (!('when' in rule)) problems.push(`rules[${idx}] (${rule.category}): missing "when"`);
        else if (!isValidWhen(rule.when, 0)) problems.push(`rules[${idx}] (${rule.category}): "when" is not a valid rule node`);
      });
    }
  }
  const result = deepFreeze({ ok: problems.length === 0, problems });
  if (!result.ok) warns.push(`[localedata] validateLocaleEntry: ${desc(entry.id)} rejected (${problems.length} problem(s))`);
  return result;
}

// ---------------------------------------------------------------------------
// 4. plural queries
// ---------------------------------------------------------------------------

/**
 * The CLDR cardinal plural category for n under locale ('one', 'other',
 * ...). Unknown locale / junk n -> null + warning. Accepts a finite number
 * or a non-blank numeric string (the house lmNum coercion stance).
 */
export function pluralCategory(locale, n, opts) {
  const warns = makeWarns(opts);
  const entry = localeById(locale);
  if (!entry) {
    warns.push(`[localedata] pluralCategory: unknown locale ${desc(locale)}`);
    return null;
  }
  const num = ldNum(n);
  if (num == null) {
    warns.push(`[localedata] pluralCategory: junk n ${desc(n)} for locale ${entry.id}`);
    return null;
  }
  const ops = pluralOperands(num);
  for (const rule of entry.pluralRules.rules) {
    if (evalWhen(rule.when, ops)) return rule.category;
  }
  return 'other'; // the CLDR fallback rule (every table ends with 'other')
}

/** The declared plural categories for locale (frozen), or null + warning. */
export function pluralCategories(locale, opts) {
  const warns = makeWarns(opts);
  const entry = localeById(locale);
  if (!entry) {
    warns.push(`[localedata] pluralCategories: unknown locale ${desc(locale)}`);
    return null;
  }
  return entry.pluralRules.categories;
}

/**
 * Pick the plural form for n: forms is an object keyed by category
 * ({ one: '...', other: '...' } etc.); the category from pluralCategory wins,
 * falling back to forms.other per the CLDR other rule (an empty-string form
 * counts as missing - the house catalog stance). Junk locale/n/forms or a
 * missing category+other -> null + warning.
 */
export function pickPlural(locale, n, forms, opts) {
  const warns = makeWarns(opts);
  const cat = pluralCategory(locale, n, { warn: warns.push });
  if (cat == null) return null;
  if (!isObj(forms)) {
    warns.push(`[localedata] pickPlural: forms is not a plain object (${desc(forms)})`);
    return null;
  }
  const usable = (k) => hasOwn(forms, k) && typeof forms[k] === 'string' && forms[k] !== '';
  if (usable(cat)) return forms[cat];
  if (usable('other')) return forms.other;
  warns.push(`[localedata] pickPlural: no form for category "${cat}" (or "other") for locale ${locale}`);
  return null;
}

// ---------------------------------------------------------------------------
// 5. direction model (the N61 / S106-B root-plumbing contract)
// ---------------------------------------------------------------------------

/**
 * 'ltr' | 'rtl' for locale. An unknown locale degrades to 'ltr' (the safe
 * default) + warning - the GUI may still plumb it, but the registry decides
 * what is rtl. The S106-B contract: the root dir comes from here (or
 * localeSwitchState().dir) when an RTL locale is active.
 */
export function directionFor(locale, opts) {
  const warns = makeWarns(opts);
  const entry = localeById(locale);
  if (!entry) {
    warns.push(`[localedata] directionFor: unknown locale ${desc(locale)} - defaulting to 'ltr'`);
    return 'ltr';
  }
  return entry.dir;
}

// ---------------------------------------------------------------------------
// 6. fallback-chain resolver (the coverage machinery's runtime twin)
// ---------------------------------------------------------------------------

/**
 * The fallback chain for locale: [locale, ...declared parents, 'en'] (frozen).
 * Shipped data mirrors i18n.js's actual stance: every entry declares
 * fallback 'en', so the chains are ['en'] and ['zh-TW', 'en'] - there is NO
 * intermediate 'zh' step (i18n.js normalizes any zh* navigator.language to
 * the exact id 'zh-TW' and its t() falls back straight to en; the 'zh'
 * catalog never existed). A future entry MAY declare a real parent (e.g.
 * fallback: 'pt') and the walk handles it generically (an unregistered
 * parent id is listed but terminates the walk, which always ends at 'en';
 * self-reference and cycles are guarded). Unknown locale -> null + warning.
 */
export function fallbackChain(locale, opts) {
  const warns = makeWarns(opts);
  if (!isKnownLocale(locale)) {
    warns.push(`[localedata] fallbackChain: unknown locale ${desc(locale)}`);
    return null;
  }
  const chain = [];
  const seen = new Set();
  let cur = localeById(locale);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur.id);
    const fb = cur.fallback;
    if (fb === DEFAULT_LOCALE || fb === cur.id) break;
    const next = isKnownLocale(fb) ? localeById(fb) : null;
    if (!next) { chain.push(fb); break; } // declared-but-unregistered parent: list it, terminate
    cur = next;
  }
  if (chain[chain.length - 1] !== DEFAULT_LOCALE) chain.push(DEFAULT_LOCALE);
  return deepFreeze(chain);
}

/**
 * Resolve key through the fallback chain - the runtime twin of the coverage
 * machinery (i18n.js t()'s lookup half): walk fallbackChain(locale); the
 * first catalog carrying a NON-EMPTY string value for key wins ('' counts as
 * missing - the coverageReport stance). An unregistered locale degrades to
 * walking [locale, 'en'] (mirroring t()'s active -> default shape). Junk
 * catalogs -> null + warning. Returns the raw string or null (the key-echo +
 * {param} interpolation + missing-key warnings stay i18n.js t()'s job - the
 * engine is the data foundation, not the renderer).
 */
export function resolveKey(catalogs, key, locale, opts) {
  const warns = makeWarns(opts);
  if (!isObj(catalogs)) {
    warns.push(`[localedata] resolveKey: catalogs is not a plain object (${desc(catalogs)})`);
    return null;
  }
  const k = String(key == null ? '' : key);
  const chain = isKnownLocale(locale)
    ? fallbackChain(locale, { warn: warns.push })
    : [String(locale == null ? '' : locale), DEFAULT_LOCALE];
  for (const id of chain) {
    const cat = catalogs[id];
    if (!isObj(cat)) continue;
    if (hasOwn(cat, k) && typeof cat[k] === 'string' && cat[k] !== '') return cat[k];
  }
  return null;
}

// ---------------------------------------------------------------------------
// 7. catalog-shape validator (the headless twin of the coverage machinery)
// ---------------------------------------------------------------------------

/**
 * Key-set diff of candidate against reference (the en catalog is the
 * reference - i18n.js coverageReport's source of truth):
 *   missing - reference keys the candidate lacks, or carries as a non-string
 *             /empty value (value-aware, the coverageReport stance);
 *   extra   - candidate keys absent from the reference (pure key-set;
 *             prototype-inherited names never count);
 *   ok      - BOTH lists empty (a documented step stricter than
 *             coverageReport's missing-only pct: the shape contract is
 *             two-sided, S102 runs it at 100%).
 * Order is deterministic (reference order for missing, candidate order for
 * extra). Junk catalogs degrade to { missing: [], extra: [], ok: false } +
 * warning. Returns a frozen result.
 */
export function validateCatalogShape(reference, candidate, opts) {
  const warns = makeWarns(opts);
  let bad = false;
  if (!isObj(reference)) { warns.push(`[localedata] validateCatalogShape: reference is not a plain object (${desc(reference)})`); bad = true; }
  if (!isObj(candidate)) { warns.push(`[localedata] validateCatalogShape: candidate is not a plain object (${desc(candidate)})`); bad = true; }
  if (bad) return deepFreeze({ missing: [], extra: [], ok: false });
  const refKeys = Object.keys(reference);
  const missing = refKeys.filter((k) => !(hasOwn(candidate, k) && typeof candidate[k] === 'string' && candidate[k] !== ''));
  const extra = Object.keys(candidate).filter((k) => !hasOwn(reference, k));
  return deepFreeze({
    missing,
    extra,
    ok: missing.length === 0 && extra.length === 0
  });
}

// ---------------------------------------------------------------------------
// 8. formatting helpers (pure Intl wrappers; they COMPOSE with the app's
//    current toLocale* stance - the helpers take the locale explicitly)
// ---------------------------------------------------------------------------

// The house default date parts (close to the app's current bare
// toLocaleDateString() medium-date stance, but with explicit parts so the
// output is locale-shape predictable). opts, when given, REPLACE the default
// wholesale (merge explicitly when both are wanted). Callers that need
// hermetic output pass timeZone via opts (the tests pin 'UTC').
const DEFAULT_DATE_OPTS = deepFreeze({ year: 'numeric', month: 'short', day: 'numeric' });

// Intl-relative-time units this engine recognizes (the RelativeTimeFormat
// vocabulary; frozen).
export const RELATIVE_UNITS = deepFreeze(['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second']);

// Split caller opts into { warn } + the Intl options bag (warn never reaches
// Intl; the rest passes through verbatim - Intl ignores unknown keys).
function splitOpts(opts) {
  const bag = isObj(opts) ? opts : {};
  const intl = {};
  for (const k of Object.keys(bag)) if (k !== 'warn') intl[k] = bag[k];
  return intl;
}

/**
 * Intl.NumberFormat wrapper: formatNumber(value, locale, opts?) -> string.
 * value: finite number or non-blank numeric string (the house coercion);
 * locale: ANY non-empty BCP-47 string (the registry governs app-visible
 * locales; the helper governs formatting - the app passes its active locale).
 * opts: Intl.NumberFormatOptions (+ the optional warn channel). Junk value /
 * locale / an Intl refusal -> null + warning (never throws). Deterministic:
 * the same inputs yield the same string on the same ICU.
 */
export function formatNumber(value, locale, opts) {
  const warns = makeWarns(opts);
  const num = ldNum(value);
  if (num == null) {
    warns.push(`[localedata] formatNumber: junk value ${desc(value)}`);
    return null;
  }
  if (typeof locale !== 'string' || locale.trim() === '') {
    warns.push(`[localedata] formatNumber: junk locale ${desc(locale)}`);
    return null;
  }
  try {
    return new Intl.NumberFormat(locale.trim(), splitOpts(opts)).format(num);
  } catch (e) {
    warns.push(`[localedata] formatNumber: Intl refused (${desc(e && e.message)})`);
    return null;
  }
}

/**
 * Intl.DateTimeFormat wrapper: formatDate(value, locale, opts?) -> string.
 * value: a finite epoch-ms number (or numeric string), a Date instance, or a
 * parseable date string. opts: Intl.DateTimeFormatOptions (+ warn); absent ->
 * the house DEFAULT_DATE_OPTS. Timezone determinism: pass timeZone in opts
 * for hermetic output (the tests pin 'UTC'). Junk -> null + warning.
 */
export function formatDate(value, locale, opts) {
  const warns = makeWarns(opts);
  let date = null;
  if (value instanceof Date) date = new Date(value.getTime()); // copy: never alias the caller's Date
  else {
    const num = ldNum(value);
    if (num != null) date = new Date(num);
    else if (typeof value === 'string' && value.trim() !== '') date = new Date(value);
  }
  if (!date || Number.isNaN(date.getTime())) {
    warns.push(`[localedata] formatDate: junk value ${desc(value)}`);
    return null;
  }
  if (typeof locale !== 'string' || locale.trim() === '') {
    warns.push(`[localedata] formatDate: junk locale ${desc(locale)}`);
    return null;
  }
  try {
    const intl = splitOpts(opts);
    const finalOpts = Object.keys(intl).length > 0 ? intl : DEFAULT_DATE_OPTS;
    return new Intl.DateTimeFormat(locale.trim(), finalOpts).format(date);
  } catch (e) {
    warns.push(`[localedata] formatDate: Intl refused (${desc(e && e.message)})`);
    return null;
  }
}

/**
 * Intl.RelativeTimeFormat wrapper: formatRelativeTime(value, locale, unit,
 * opts?) -> string. value: finite number (negative = past, positive =
 * future); unit: one of RELATIVE_UNITS; opts: RelativeTimeFormat options
 * (+ warn). Junk -> null + warning. Deterministic on fixed inputs.
 */
export function formatRelativeTime(value, locale, unit, opts) {
  const warns = makeWarns(opts);
  const num = ldNum(value);
  if (num == null) {
    warns.push(`[localedata] formatRelativeTime: junk value ${desc(value)}`);
    return null;
  }
  if (typeof locale !== 'string' || locale.trim() === '') {
    warns.push(`[localedata] formatRelativeTime: junk locale ${desc(locale)}`);
    return null;
  }
  if (typeof unit !== 'string' || !RELATIVE_UNITS.includes(unit)) {
    warns.push(`[localedata] formatRelativeTime: unknown unit ${desc(unit)} - valid: ${RELATIVE_UNITS.join(', ')}`);
    return null;
  }
  try {
    return new Intl.RelativeTimeFormat(locale.trim(), splitOpts(opts)).format(num, unit);
  } catch (e) {
    warns.push(`[localedata] formatRelativeTime: Intl refused (${desc(e && e.message)})`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// 9. the locale-switch event contract (S101-B's pure-data input)
// ---------------------------------------------------------------------------

/**
 * The frozen pure-data shape a GUI locale-switch needs (S101-B owns the
 * actual switching - i18n.js setLocale/onLocaleChange stay the app's
 * machinery; this engine never holds locale state):
 *   { locale, known, label, dir, chain, shipped, status, categories }
 * known:false degrades to a safe-default state (dir 'ltr', chain null,
 * label null) + warning - the picker never renders a locale it cannot
 * describe. chain/categories are frozen; shipped marks the ids i18n.js
 * actually carries catalogs for (S102 promotes candidates by flipping
 * status + appending the catalog - data-only).
 */
export function localeSwitchState(locale, opts) {
  const warns = makeWarns(opts);
  if (!isKnownLocale(locale)) {
    warns.push(`[localedata] localeSwitchState: unknown locale ${desc(locale)} - safe-default state`);
    return deepFreeze({
      locale: typeof locale === 'string' ? locale : String(locale),
      known: false,
      label: null,
      dir: 'ltr',
      chain: null,
      shipped: false,
      status: null,
      categories: null
    });
  }
  const entry = localeById(locale);
  return deepFreeze({
    locale: entry.id,
    known: true,
    label: entry.label,
    dir: entry.dir,
    chain: fallbackChain(entry.id, { warn: warns.push }),
    shipped: entry.status === 'shipped',
    status: entry.status,
    categories: entry.pluralRules.categories
  });
}