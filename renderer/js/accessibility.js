// renderer/js/accessibility.js - Sprint 103-A (task-164): ACCESSIBILITY
// engine - WCAG 2.2 contrast math + token-pair audit harness + the AA
// checklist spine + the S104 high-contrast target model (phase 13 "Global &
// Accessible", sprints 101-108 -> v2.11.0). Pure ESM, no DOM, no node
// built-ins, no I/O: text-in/math-out, deterministic, frozen-input purity
// (same inputs -> deep-equal outputs, outputs deep-frozen, inputs never
// mutated). Same house discipline as scalemodel.js / textpresets.js.
//
// ---------- house discipline (the scalemodel.js warnings line) ----------
//   * junk tolerance through the warnings channel: malformed values degrade
//     with a warning (opts.warn callback + result.warnings array where a
//     result object exists), never a throw. The documented LOUD-REFUSAL
//     exceptions (type-contract violations, NOT value junk):
//     parseTokenTable on a non-string, auditTokenPairs on a non-object
//     token table / non-array pair list, relativeLuminance on an
//     unparseable color (the math core demands a color - contrastRatio /
//     wcagLevel are the junk-tolerant paths), paletteTargets on an unknown
//     theme name. Value junk NEVER throws: it degrades to null + warning.
//   * the CSS file is READ-ONLY input: parseTokenTable is text-in (the
//     test/GUI side does the fs read - the engine stays hermetic). The
//     extraction follows the drift-pin precedent of the ui-wiring
//     S43/S46/S51 contrast pins (source-regex extraction, first definition
//     wins).
//
// ---------- WCAG formula references (WCAG 2.2, W3C Recommendation
// 2023-10-05; the numbers below are the spec's own) ----------
//   * relative luminance (the WCAG 2.x definition, referenced by
//     1.4.3/1.4.6/1.4.11): linearize each sRGB channel c in [0,255] -
//     cs = c/255; cs <= 0.03928 ? cs/12.92 : ((cs + 0.055)/1.055)^2.4 -
//     then L = 0.2126*R + 0.7152*G + 0.0722*B. The 0.03928 linearization
//     threshold is the WCAG 2.x spec text's own constant (the IEC sRGB
//     standard uses 0.04045; at 8-bit channel granularity NO integer
//     channel falls in the (10.02, 10.31) band where the two constants
//     diverge, so the choice is unobservable at this precision - the house
//     pins the spec text's value: the ui-wiring S51 lum helper uses
//     0.03928 and this engine matches it branch-for-branch).
//   * contrast ratio (1.4.3): (L1 + 0.05) / (L2 + 0.05), L1 = the lighter
//     luminance.
//   * thresholds (frozen DATA in WCAG_THRESHOLDS): 1.4.3 AA 4.5:1 normal
//     text / 3.0:1 large text (18pt+ or 14pt+ bold), 1.4.3 AAA 7.0:1 /
//     4.5:1; 1.4.11 AA non-text 3.0:1 (visual information required to
//     identify user interface components and states, and graphical
//     objects). WCAG has NO AAA non-text criterion (1.4.6 is text-only),
//     so nonText pairs never report aaa.
//   * 2.5.8 Target Size (Minimum) (new in 2.2): the 24x24 CSS px minimum
//     with the five documented exceptions (Spacing / Equivalent / Inline /
//     User agent control / Essential) - TARGET_SIZE carries the criterion
//     data + meetsTargetSize() is the pure size gate the GUI audits feed;
//     the exception adjudication is the audit's job, the gate is the
//     engine's.
//   * calibration reference: the S83/S91/S99 audits' "AA-audited inks"
//     stance (the S46/S51/S59 measurement notes in style.css :root + the
//     ui-wiring contrast pins). The engine's math reproduces every
//     documented house measurement - tests/accessibility.test.mjs pins
//     them (the 4.75/4.77/4.76 chip inks, the 5.34/4.84/5.07 muted tiers,
//     the 5.66/5.62 accent/danger inks).
//
// ---------- token-extraction contract (parseTokenTable) ----------
//   * expected CSS shape: plain custom-property declarations of the
//     style.css :root form - `--name: value;` (any `--*` name, any value
//     text up to the next ';' or '}'). The extractor strips /* */ comments
//     FIRST (the S91/S99 comment-stripped census stance - the :root blocks
//     carry long audit prose in comments that would otherwise parse as
//     junk values), then matches each declaration.
//   * FIRST DEFINITION IN FILE ORDER WINS (the S43/S46/S51 resolve
//     pattern, the drift-pin precedent): the prefers-contrast: more block
//     re-points the --nc-* tokens LATER in style.css, so a whole-file
//     first-wins parse yields the DEFAULT theme - exactly the S51 pin's
//     documented stance ("the first definition in file order wins = the
//     default theme"). S104's theme layer rides its own extraction of the
//     block it chooses (the roadmap's cross-sprint note: the S105-B theme
//     layer adds tokens; the harness re-runs at the S108 gate).
//   * var() indirection: the default theme's --nc-* roles ride palette
//     tokens (var(--cream), var(--ink), ...). resolveToken() walks the
//     chain (single-level var(--x, fallback) supported; nested-var
//     fallbacks degrade to a warning), cycle-guarded, depth-capped (64).
//
// ---------- checklist seeding sources (WCAG_CHECKLIST) ----------
//   * the item list = the 55 A+AA success criteria of WCAG 2.2 (31 A +
//     24 AA; 86 total - 31 A / 24 AA / 31 AAA - nine new in 2.2, 4.1.1
//     Parsing removed; research signal N59, ROADMAP-S101-108.md; per-item
//     levels per the W3C Understanding docs + the WCAG 2.2 spec).
//   * stances seeded from the nine audit rounds: AUDIT-S83.md (round 7),
//     AUDIT-S91.md (round 8 - incl. the timeline.js READ-ONLY deferrals),
//     AUDIT-S99.md (round 9) + the S46/S51/S59 contrast passes documented
//     in style.css. The nine rounds were SURFACE-scoped (per-phase
//     keyboard/SR/contrast/motion/i18n dimensions), not a full
//     per-criterion sweep - that is exactly what S103-B runs - so items
//     the audits did not touch are honestly seeded
//     'deferred:not yet swept per-criterion (S103-B)', never a fake pass.
//   * stance grammar (frozen convention): 'pass' | 'deferred:<reason>' |
//     'n/a:<reason>'. Each item carries stanceSource (the doc that seeds
//     it) + verify (the S103-B auditor's hook - the AUDIT-WCAG.md table
//     mirrors this item list).
//
// ---------- consumer contracts ----------
//   * S103-B (the full WCAG 2.2 AA audit): WCAG_CHECKLIST is the spine -
//     docs/product/AUDIT-WCAG.md mirrors the item list (criterion ->
//     surfaces -> status -> fixed/deferred+why); auditTokenPairs(tokens,
//     TOKEN_PAIRS) over the parsed :root table is the machine-checked
//     contrast sweep. The census's honest fails seed the fix list: the
//     on-accent button pairs measure under AA on the default theme (the
//     S59-documented brand-pink trade-off - "decorative accent stays
//     --nc-accent; only TEXT inks ride --nc-accent-ink") and S103-B
//     adjudicates them; the border pairs carry the 1.4.11 'required to
//     identify' adjudication.
//   * S104 (hctokens.js): WCAG_THRESHOLDS + paletteTargets('high-
//     contrast') are the verifier the high-contrast palette must pass (the
//     roadmap's gate stance: "a palette that fails its own thresholds is
//     rejected"); PREFERS_CONTRAST carries the media-query stance model;
//     the S19-B block's measured stances ride HC_REFERENCE_MEASURES.
//     hctokens.js may import this module (dependency-free, DOM-free,
//     import-safe - the scalemodel.js/mediaorg.js composition precedent)
//     or mirror it; either way tests/accessibility.test.mjs pins the
//     contract.
// ============================================================================

// ---------------------------------------------------------------------------
// helpers (house shapes: scalemodel.js deepFreeze/makeWarns/desc)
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
// throws on circular structures, so the junk path falls back to String() -
// a warning about junk must never crash on junk (the scalemodel.js desc).
const desc = (v) => {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  if (s === undefined) s = String(v);
  return s.slice(0, 40);
};

// The warnings channel: collect into an array AND forward to opts.warn when
// the caller supplied one (the textpresets.js/scalemodel.js precedent).
function makeWarns(opts) {
  const list = [];
  const cb = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : null;
  const push = (msg) => { list.push(msg); if (cb) cb(msg); };
  return { list, push };
}

const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// '#rrggbb' normalization of a parsed color (audit-table readability).
const hexOf = ({ r, g, b }) =>
  '#' + [r, g, b].map((c) => clampNum(Math.round(c), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();

// ---------------------------------------------------------------------------
// 1. frozen WCAG data (thresholds + the 2.2 fact table)
// ---------------------------------------------------------------------------

// The contrast thresholds as FROZEN DATA (the task's contract: 4.5/3.0/7.0/
// 4.5/3.0). Sourced from WCAG 2.2 SC 1.4.3 (AA/AAA text contrast) + SC
// 1.4.11 (AA non-text contrast). The >= stance is pinned in tests via
// meets() at exact equality.
export const WCAG_THRESHOLDS = deepFreeze({
  AA_NORMAL: 4.5,   // 1.4.3 AA, normal text
  AA_LARGE: 3.0,    // 1.4.3 AA, large text (18pt+ / 14pt+ bold)
  AAA_NORMAL: 7.0,  // 1.4.6 AAA, normal text
  AAA_LARGE: 4.5,   // 1.4.6 AAA, large text
  NON_TEXT: 3.0     // 1.4.11 AA, non-text (UI component boundaries, states, graphics)
});

// The WCAG 2.2 fact table (research signal N59 + the W3C pages): 86 success
// criteria (31 A / 24 AA / 31 AAA), nine new in 2.2, 4.1.1 Parsing removed.
// AA conformance scope = the 31 A + the 24 AA = 55 criteria.
export const WCAG_22_FACTS = deepFreeze({
  version: '2.2',
  published: '2023-10-05',
  total: 86,
  levelA: 31,
  levelAA: 24,
  levelAAA: 31,
  aaConformanceScope: 55,
  newIn22: ['2.4.11', '2.4.12', '2.4.13', '2.5.7', '2.5.8', '3.2.6', '3.3.7', '3.3.8', '3.3.9'],
  removedIn22: ['4.1.1'],
  sources: [
    'https://www.w3.org/TR/WCAG22/',
    'https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/',
    'https://accessibility.build/checklists/wcag-2-2 (N59 evidence)'
  ]
});

// The >= comparison the WCAG thresholds ride - exported so the exact-
// equality stance is machine-pinnable (tests pin meets(4.5, 4.5) === true).
// Junk ratio/threshold degrades to false (fail-safe), never throws.
export function meets(ratio, threshold) {
  return typeof ratio === 'number' && Number.isFinite(ratio)
    && typeof threshold === 'number' && Number.isFinite(threshold)
    && ratio >= threshold;
}

// ---------------------------------------------------------------------------
// 2. color parsing + the WCAG luminance/contrast math
// ---------------------------------------------------------------------------

// parseColor: the supported grammar (documented): '#rgb' / '#rgba' /
// '#rrggbb' / '#rrggbbaa' (case-insensitive, whitespace-tolerant);
// 'rgb(r, g, b)' / 'rgba(r, g, b, a)' with number or percentage components
// (rgb clamped to 0-255 per CSS, alpha to 0-1); 'transparent' (= 0,0,0,0).
// Named colors are NOT supported (style.css rides hex/rgba/var only - a
// named color degrades to null + the caller warns). Already-parsed
// { r, g, b, a? } objects pass through (validated). JUNK -> null, never a
// throw (the warnings-channel discipline).
export function parseColor(input) {
  if (typeof input === 'string') {
    const s = input.trim();
    if (s === '') return null;
    // hex forms
    const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
    if (hex) {
      const h = hex[1];
      let r, g, b, a = 1;
      if (h.length === 3 || h.length === 4) {
        r = parseInt(h[0] + h[0], 16);
        g = parseInt(h[1] + h[1], 16);
        b = parseInt(h[2] + h[2], 16);
        if (h.length === 4) a = parseInt(h[3] + h[3], 16) / 255;
      } else if (h.length === 6) {
        r = parseInt(h.slice(0, 2), 16);
        g = parseInt(h.slice(2, 4), 16);
        b = parseInt(h.slice(4, 6), 16);
      } else {
        r = parseInt(h.slice(0, 2), 16);
        g = parseInt(h.slice(2, 4), 16);
        b = parseInt(h.slice(4, 6), 16);
        a = parseInt(h.slice(6, 8), 16) / 255;
      }
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
      return { r: clampNum(r, 0, 255), g: clampNum(g, 0, 255), b: clampNum(b, 0, 255), a: clampNum(a, 0, 1) };
    }
    if (s.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    // rgb()/rgba()
    const fn = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(s);
    if (fn) {
      const parts = fn[1].split(',').map((p) => p.trim()).filter((p) => p !== '');
      if (parts.length !== 3 && parts.length !== 4) return null;
      const chan = (p, scale) => {
        if (p.endsWith('%')) {
          const n = Number(p.slice(0, -1));
          return Number.isFinite(n) ? clampNum((n / 100) * scale, 0, scale) : null;
        }
        const n = Number(p);
        return Number.isFinite(n) ? clampNum(n, 0, scale) : null;
      };
      const r = chan(parts[0], 255);
      const g = chan(parts[1], 255);
      const b = chan(parts[2], 255);
      if (r === null || g === null || b === null) return null;
      let a = 1;
      if (parts.length === 4) {
        const p = parts[3];
        a = p.endsWith('%') ? Number(p.slice(0, -1)) / 100 : Number(p);
        if (!Number.isFinite(a)) return null;
        a = clampNum(a, 0, 1);
      }
      return { r, g, b, a };
    }
    return null;
  }
  if (isObj(input)) {
    const { r, g, b } = input;
    if (typeof r !== 'number' || typeof g !== 'number' || typeof b !== 'number') return null;
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    const a = typeof input.a === 'number' && Number.isFinite(input.a) ? clampNum(input.a, 0, 1) : 1;
    return { r: clampNum(r, 0, 255), g: clampNum(g, 0, 255), b: clampNum(b, 0, 255), a };
  }
  return null;
}

// Alpha compositing (source-over): `over` laid on `under`. Both parsed
// colors (or parseable strings); an opaque `over` passes `under` through.
// Junk -> null (the caller warns).
export function composite(over, under) {
  const c = parseColor(over);
  const b = parseColor(under);
  if (!c || !b) return null;
  if (c.a >= 1) return { r: c.r, g: c.g, b: c.b, a: 1 };
  const blend = (o, u) => o * c.a + u * (1 - c.a);
  return { r: blend(c.r, b.r), g: blend(c.g, b.g), b: blend(c.b, b.b), a: 1 };
}

// flattenColor: the translucent-token stance - an alpha < 1 color composited
// over an opaque base (the audit flattens translucent grounds over the page
// background; the S46 note "white+panel 5.34" measured the panel as
// effectively white). Opaque colors pass through. Junk -> null.
export function flattenColor(color, base) {
  const c = parseColor(color);
  if (!c) return null;
  if (c.a >= 1) return { r: c.r, g: c.g, b: c.b, a: 1 };
  const b = parseColor(base);
  if (!b) return null;
  if (b.a < 1) return null; // base must be opaque (the cascade resolves it first)
  const blend = (o, u) => o * c.a + u * (1 - c.a);
  return { r: blend(c.r, b.r), g: blend(c.g, b.g), b: blend(c.b, b.b), a: 1 };
}

// relativeLuminance: the WCAG 2.x formula (header reference above). LOUD
// REFUSAL: an unparseable color throws TypeError (the math core demands a
// color - contrastRatio/wcagLevel are the junk-tolerant paths).
export function relativeLuminance(color) {
  const c = parseColor(color);
  if (!c) throw new TypeError(`relativeLuminance: unparseable color ${desc(color)} - use contrastRatio/wcagLevel for junk-tolerant paths`);
  const lin = (v) => {
    const cs = v / 255;
    return cs <= 0.03928 ? cs / 12.92 : Math.pow((cs + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

// contrastRatio: (L1 + 0.05) / (L2 + 0.05), L1 = lighter. Accepts strings or
// { r, g, b, a? } colors. JUNK-TOLERANT: either side unparseable -> null
// (the callers carry the warning; documented junk tolerance, not a throw).
export function contrastRatio(fg, bg) {
  const l1 = relativeLuminanceOrNull(fg);
  const l2 = relativeLuminanceOrNull(bg);
  if (l1 === null || l2 === null) return null;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function relativeLuminanceOrNull(color) {
  try {
    return relativeLuminance(color);
  } catch {
    return null;
  }
}

// The achieved-level label for a pair (audit-table readability):
//   text pairs:  'AAA' >= 7.0 | 'AA' >= 4.5 | 'large-only' >= 3.0 (passes
//                AA only when rendered as large text - an honest diagnostic)
//                | 'fail'; large-text pairs: 'AAA' >= 4.5 | 'AA' >= 3.0 |
//                'fail'; non-text pairs: 'AA' >= 3.0 | 'fail' (1.4.11 is an
//                AA criterion; WCAG has no AAA non-text counterpart).
//   null ratio -> null (the pair could not be measured).
function achievedLevel(ratio, large, nonText) {
  if (ratio === null) return null;
  if (nonText) return ratio >= WCAG_THRESHOLDS.NON_TEXT ? 'AA' : 'fail';
  if (large) {
    if (ratio >= WCAG_THRESHOLDS.AAA_LARGE) return 'AAA';
    if (ratio >= WCAG_THRESHOLDS.AA_LARGE) return 'AA';
    return 'fail';
  }
  if (ratio >= WCAG_THRESHOLDS.AAA_NORMAL) return 'AAA';
  if (ratio >= WCAG_THRESHOLDS.AA_NORMAL) return 'AA';
  if (ratio >= WCAG_THRESHOLDS.AA_LARGE) return 'large-only';
  return 'fail';
}

// wcagLevel(fg, bg, { large, nonText }) -> frozen { ratio, aa, aaa, pass,
// level, large, nonText, warning }. The product's compliance bar is AA:
// pass === aa. nonText pairs never report aaa (documented: no AAA non-text
// criterion exists). Junk colors degrade to { ratio: null, ..., warning } -
// never a throw. opts must be an object (loud refusal otherwise).
export function wcagLevel(fg, bg, opts = {}) {
  if (!isObj(opts)) throw new TypeError(`wcagLevel: opts must be an object, got ${desc(opts)}`);
  const large = opts.large === true;
  const nonText = opts.nonText === true;
  const cFg = parseColor(fg);
  const cBg = parseColor(bg);
  if (!cFg || !cBg) {
    return deepFreeze({
      ratio: null, aa: false, aaa: false, pass: false, level: null, large, nonText,
      warning: `wcagLevel: unparseable color pair fg=${desc(fg)} bg=${desc(bg)}`
    });
  }
  const ratio = contrastRatio(cFg, cBg);
  const thresholdAA = nonText ? WCAG_THRESHOLDS.NON_TEXT : (large ? WCAG_THRESHOLDS.AA_LARGE : WCAG_THRESHOLDS.AA_NORMAL);
  const aa = meets(ratio, thresholdAA);
  const aaa = !nonText && meets(ratio, large ? WCAG_THRESHOLDS.AAA_LARGE : WCAG_THRESHOLDS.AAA_NORMAL);
  return deepFreeze({
    ratio, aa, aaa, pass: aa,
    level: achievedLevel(ratio, large, nonText),
    large, nonText,
    warning: null
  });
}

// ---------------------------------------------------------------------------
// 3. token-table extraction (the drift-pin precedent) + var() resolution
// ---------------------------------------------------------------------------

// parseTokenTable(cssText): the PURE text-in extractor (contract in the
// header): strip /* */ comments, then match `--name: value` declarations up
// to the next ';' or '}'. FIRST DEFINITION IN FILE ORDER WINS (the S43/S46/
// S51 resolve pattern - the prefers-contrast re-point block sits LATER in
// style.css, so first-wins yields the default theme). Returns a frozen
// plain map { '--name': 'raw value string', ... } in file order. Value
// junk (empty values) degrades via opts.warn; a non-string cssText is a
// LOUD REFUSAL (TypeError). The fs read happens caller-side (the engine is
// hermetic - the test feeds it the real style.css text).
export function parseTokenTable(cssText, opts = {}) {
  if (typeof cssText !== 'string') throw new TypeError(`parseTokenTable: cssText must be a string, got ${desc(cssText)}`);
  const warns = makeWarns(opts);
  // Comment strip FIRST (the S91/S99 comment-stripped census stance): the
  // :root audit prose would otherwise parse as token values.
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const tokens = {};
  // * not + on the value: an EMPTY value (`--x:;`) still matches so the
  // documented empty-value warning fires (then it is skipped, never stored).
  const re = /(--[A-Za-z0-9_-]+)\s*:\s*([^;}]*)[;}]/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const name = m[1];
    const value = m[2].trim();
    if (Object.prototype.hasOwnProperty.call(tokens, name)) continue; // first wins
    if (value === '') {
      warns.push(`parseTokenTable: empty value for ${name} - skipped`);
      continue;
    }
    tokens[name] = value;
  }
  return deepFreeze(tokens);
}

// resolveToken(name, tokens, opts): walk the var() chain to a raw value.
// '--x' looked up in the table; 'var(--y)' recurses; 'var(--y, fallback)'
// uses the fallback when --y is missing (single-level only - nested-var
// fallbacks degrade). Cycle-guarded (visited set) + depth-capped (64).
// Unresolvable/missing/cyclic -> null + warning (opts.warn), never a throw.
export function resolveToken(name, tokens, opts = {}) {
  if (!isObj(tokens)) throw new TypeError(`resolveToken: tokens must be an object, got ${desc(tokens)}`);
  const warns = makeWarns(opts);
  if (typeof name !== 'string' || !name.startsWith('--')) {
    warns.push(`resolveToken: not a custom-property name: ${desc(name)}`);
    return null;
  }
  const visited = new Set();
  let current = name;
  for (let depth = 0; depth < 64; depth += 1) {
    if (visited.has(current)) {
      warns.push(`resolveToken: var() cycle at ${current} (${name})`);
      return null;
    }
    visited.add(current);
    if (!Object.prototype.hasOwnProperty.call(tokens, current)) {
      warns.push(`resolveToken: token ${current} is not defined in the table`);
      return null;
    }
    const value = String(tokens[current]).trim();
    const varM = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^()]+?)\s*)?\)$/.exec(value);
    if (!varM) return value; // a raw value (hex/rgba/...) - done
    const target = varM[1];
    const fallback = varM[2];
    if (Object.prototype.hasOwnProperty.call(tokens, target)) {
      current = target;
      continue;
    }
    if (fallback !== undefined) return fallback.trim();
    warns.push(`resolveToken: ${current} (via ${name}) is not defined and carries no fallback`);
    return null;
  }
  warns.push(`resolveToken: var() chain depth cap reached for ${name}`);
  return null;
}

// ---------------------------------------------------------------------------
// 4. the token-pair census (TOKEN_PAIRS) - frozen DATA
// ---------------------------------------------------------------------------

// The pairs the codebase ACTUALLY RENDERS (the S103-A census). Documented
// heuristic (the task's contract): grep the var(--nc-*) usage contexts over
// renderer/js/app.js + renderer/css/style.css + renderer/index.html (the
// S103-A census numbers: 922 uses in style.css, 12 in app.js -
// HEALTH_CHIP_STYLE + the inline status/note inks - 0 in index.html, which
// rides classes only) and derive the rendered text-on-bg / chip-ink /
// border pairs:
//   * text-on-page: every --nc-text-* tier on every page-level background
//     role (--nc-bg cream / --nc-surface white / --nc-panel translucent) -
//     the three text tiers render on all three grounds across the app (the
//     S46 muted pass measured exactly these: white 5.34 / blush-50 4.84 /
//     cream 5.07 after the lightness-only darkening).
//   * status-chip: the S51-declared grounds (ok x mint-100 via .org-chip.kw,
//     warn x butter-100 via .dk-chip.orphan, fail x the #FFE3E3 literal via
//     .dk-chip.missing + app.js HEALTH_CHIP_STYLE.fail.background - the ONE
//     hardcoded hex, the S91-documented deferral) + the shared grounds
//     every round measured (each ink x blush-50 health-detail rows, each x
//     white .dk-c-used): S51's "4.75 / 4.77 / 4.76 on their declared
//     grounds, and every one clears 4.5 on the blush-50 detail rows + white".
//   * accent-ink: --nc-accent-ink (the S59 text-ink counterpart of the
//     brand pink) on the four light grounds S59 measured ("5.66 white /
//     5.37 cream / 5.13 blush-50 / 4.65 blush-100").
//   * on-accent: --nc-on-accent (16 style.css uses - the button inks on
//     accent fills). INCLUDED HONESTLY: the default theme's pastel fills
//     measure UNDER AA (S59: "the brand pink cannot reach 7:1 without going
//     near-black - the documented trade-off"); S103-B adjudicates them (the
//     high-contrast theme's #C2255C/#A01B47 clears - the S19-B block
//     measured white-on-accent-deep 7.7:1). The harness reports them as
//     fails on the default theme; that is the honest seed, not a defect of
//     the harness.
//   * border: the border tiers at the 1.4.11 non-text threshold (3.0) - the
//     'required to identify' adjudication (decorative separator vs
//     component boundary) is S103-B's job; the harness ships the honest
//     ratios + the NON_TEXT threshold so the audit has the data.
// Pair specs: fg/bg are '--token' names (resolved through the table via
// resolveToken) or raw CSS color values ('#FFE3E3' - the app.js literal
// ground). large/nonText flags ride the pair (default false).
export const TOKEN_PAIRS = deepFreeze([
  // --- text-on-page: the three text tiers x the three page-level grounds ---
  { fg: '--nc-text', bg: '--nc-bg', category: 'text-on-page', note: 'body ink on the cream page' },
  { fg: '--nc-text', bg: '--nc-surface', category: 'text-on-page', note: 'body ink on white card surfaces' },
  { fg: '--nc-text', bg: '--nc-panel', category: 'text-on-page', note: 'body ink on the translucent panels (flattened over --nc-bg - the S46 "white+panel" stance)' },
  { fg: '--nc-text-soft', bg: '--nc-bg', category: 'text-on-page', note: 'soft ink on the cream page' },
  { fg: '--nc-text-soft', bg: '--nc-surface', category: 'text-on-page', note: 'soft ink on white card surfaces' },
  { fg: '--nc-text-soft', bg: '--nc-panel', category: 'text-on-page', note: 'soft ink on the translucent panels' },
  { fg: '--nc-text-muted', bg: '--nc-bg', category: 'text-on-page', note: 'the muted tier (hints/empty-states/durations/counts - S46 measured cream 5.07)' },
  { fg: '--nc-text-muted', bg: '--nc-surface', category: 'text-on-page', note: 'the muted tier on white (S46 measured white+panel 5.34)' },
  { fg: '--nc-text-muted', bg: '--nc-panel', category: 'text-on-page', note: 'the muted tier on the translucent panels' },
  // --- status-chip: S51-declared grounds + the shared grounds measured ---
  { fg: '--nc-status-ok', bg: '--mint-100', category: 'status-chip', note: 'the S51-declared chip ground (.org-chip.kw + HEALTH_CHIP_STYLE.ok)' },
  { fg: '--nc-status-warn', bg: '--butter-100', category: 'status-chip', note: 'the S51-declared chip ground (.dk-chip.orphan + HEALTH_CHIP_STYLE.warn)' },
  { fg: '--nc-status-fail', bg: '#FFE3E3', category: 'status-chip', note: 'the S51-declared literal ground (.dk-chip.missing + HEALTH_CHIP_STYLE.fail.background - the one hardcoded hex, S91-documented)' },
  { fg: '--nc-status-ok', bg: '--blush-50', category: 'status-chip', note: 'the blush-50 health-detail rows (S51: "clears 4.5 on the blush-50 detail rows")' },
  { fg: '--nc-status-warn', bg: '--blush-50', category: 'status-chip', note: 'the blush-50 health-detail rows' },
  { fg: '--nc-status-fail', bg: '--blush-50', category: 'status-chip', note: 'the blush-50 health-detail rows' },
  { fg: '--nc-status-ok', bg: '--nc-surface', category: 'status-chip', note: 'white (.dk-c-used)' },
  { fg: '--nc-status-warn', bg: '--nc-surface', category: 'status-chip', note: 'white (.dk-c-used)' },
  { fg: '--nc-status-fail', bg: '--nc-surface', category: 'status-chip', note: 'white (.dk-c-used)' },
  // --- accent-ink: the S59 text-ink counterpart on its four light grounds ---
  { fg: '--nc-accent-ink', bg: '--nc-surface', category: 'accent-ink', note: 'S59: 5.66 white' },
  { fg: '--nc-accent-ink', bg: '--nc-bg', category: 'accent-ink', note: 'S59: 5.37 cream' },
  { fg: '--nc-accent-ink', bg: '--blush-50', category: 'accent-ink', note: 'S59: 5.13 blush-50 (dep chips)' },
  { fg: '--nc-accent-ink', bg: '--blush-100', category: 'accent-ink', note: 'S59: 4.65 blush-100 (the tightest S59 ground)' },
  // --- on-accent: the button inks on accent fills (honest S103-B seed) ---
  { fg: '--nc-on-accent', bg: '--nc-accent', category: 'on-accent', note: 'white ink on the decorative brand pink - measures under AA on the default theme (the S59-documented brand-pink trade-off); S103-B adjudicates' },
  { fg: '--nc-on-accent', bg: '--nc-accent-deep', category: 'on-accent', note: 'white ink on the deep accent - the high-contrast theme clears (S19-B: 7.7:1 on #A01B47); the default #E84A80 measures under AA' },
  // --- border: the 1.4.11 non-text threshold (the adjudication is S103-B's) ---
  { fg: '--nc-border', bg: '--nc-surface', category: 'border', nonText: true, note: 'the base border tier on white - 1.4.11 "required to identify" adjudication is S103-B (the Sugar Studio borders are largely decorative separators)' },
  { fg: '--nc-border', bg: '--nc-bg', category: 'border', nonText: true, note: 'the base border tier on the cream page' },
  { fg: '--nc-border-strong', bg: '--nc-surface', category: 'border', nonText: true, note: 'the strong border tier on white' }
]);

// ---------------------------------------------------------------------------
// 5. the audit harness (auditTokenPairs)
// ---------------------------------------------------------------------------

// Resolve one side of a pair: '--token' names walk the table (resolveToken);
// anything else parses as a raw CSS color (the '#FFE3E3' literal ground).
// -> { color (parsed, possibly translucent), hex (normalized, opaque), warning }
function resolveSide(spec, tokens, warns, side) {
  if (typeof spec !== 'string' || spec === '') {
    warns.push(`auditTokenPairs: malformed ${side} spec ${desc(spec)}`);
    return { color: null, hex: null, warning: `malformed ${side}` };
  }
  if (spec.startsWith('--')) {
    const raw = resolveToken(spec, tokens, { warn: (m) => warns.push(`auditTokenPairs: ${m}`) });
    if (raw === null) return { color: null, hex: null, warning: `token ${spec} missing or unresolvable` };
    const color = parseColor(raw);
    if (!color) {
      warns.push(`auditTokenPairs: token ${spec} resolved to an unparseable value ${desc(raw)}`);
      return { color: null, hex: null, warning: `unparseable value for ${spec}` };
    }
    return { color, hex: color.a >= 1 ? hexOf(color) : null, warning: null };
  }
  const color = parseColor(spec);
  if (!color) {
    warns.push(`auditTokenPairs: unparseable ${side} color ${desc(spec)}`);
    return { color: null, hex: null, warning: `unparseable ${side}` };
  }
  return { color, hex: color.a >= 1 ? hexOf(color) : null, warning: null };
}

// auditTokenPairs(tokens, pairs, opts): the machine-checked token-pair
// sweep. tokens = a parseTokenTable output (loud refusal otherwise);
// pairs = an array of { fg, bg, category?, note?, large?, nonText? } specs
// (default: the frozen TOKEN_PAIRS census; loud refusal on a non-array);
// opts.warn rides the warnings channel.
//
// Translucent stance (documented): a translucent ground flattens over the
// page background --nc-bg (itself flattened, over opaque white when --nc-bg
// is missing/junk - warned once); a translucent ink then flattens over the
// (flattened) ground. That is what renders: the panels ride the page, the
// inks ride the panels (the S46 "white+panel" measurement stance).
//
// Result: frozen { results: [per-pair entries], summary, warnings }.
// Per-pair entry: { fg, bg, category, large, nonText, fgHex, bgHex, ratio,
// aa, aaa, pass, level, note, warning } - ratio null + pass false on junk
// (a junk pair is NOT a pass), warning carries the reason. pass === aa (the
// product bar is AA); level is the achieved-level label (see achievedLevel).
// Summary: { total, passed, failed, warned, byCategory: { cat: { total,
// passed, failed } }, fails: [the failing entries] } - fails listed honestly
// (the S103-B seed). Deterministic: input order, no randomness.
export function auditTokenPairs(tokens, pairs = TOKEN_PAIRS, opts = {}) {
  if (!isObj(tokens)) throw new TypeError(`auditTokenPairs: tokens must be an object (a parseTokenTable output), got ${desc(tokens)}`);
  if (!Array.isArray(pairs)) throw new TypeError(`auditTokenPairs: pairs must be an array, got ${desc(pairs)}`);
  const warns = makeWarns(opts);

  // The page background (the translucent-flattening base), resolved once.
  let pageBg = null;
  let pageBgWarned = false;
  const getPageBg = () => {
    if (pageBg !== null) return pageBg;
    const raw = resolveToken('--nc-bg', tokens, { warn: () => { /* warned below */ } });
    const color = raw === null ? null : parseColor(raw);
    const opaque = color && color.a >= 1 ? color
      : flattenColor(color, { r: 255, g: 255, b: 255 });
    if (!opaque && !pageBgWarned) {
      pageBgWarned = true;
      warns.push('auditTokenPairs: --nc-bg missing/junk - translucent grounds flattened over white');
    }
    pageBg = opaque || { r: 255, g: 255, b: 255 };
    return pageBg;
  };

  const results = [];
  pairs.forEach((pair, i) => {
    const base = {
      fg: isObj(pair) && typeof pair.fg === 'string' ? pair.fg : desc(isObj(pair) ? pair.fg : pair),
      bg: isObj(pair) && typeof pair.bg === 'string' ? pair.bg : desc(isObj(pair) ? pair.bg : pair),
      category: isObj(pair) && typeof pair.category === 'string' ? pair.category : null,
      large: isObj(pair) && pair.large === true,
      nonText: isObj(pair) && pair.nonText === true,
      note: isObj(pair) && typeof pair.note === 'string' ? pair.note : null
    };
    if (!isObj(pair)) {
      warns.push(`auditTokenPairs: pair #${i} is not an object - degraded with a warning`);
      results.push(deepFreeze({
        ...base, fgHex: null, bgHex: null, ratio: null, aa: false, aaa: false,
        pass: false, level: null, warning: 'malformed pair'
      }));
      return;
    }
    const fgSide = resolveSide(pair.fg, tokens, warns, 'fg');
    const bgSide = resolveSide(pair.bg, tokens, warns, 'bg');
    if (fgSide.color === null || bgSide.color === null) {
      const warning = [fgSide.warning, bgSide.warning].filter(Boolean).join('; ') || 'unmeasurable pair';
      results.push(deepFreeze({ ...base, fgHex: fgSide.hex, bgHex: bgSide.hex, ratio: null, aa: false, aaa: false, pass: false, level: null, warning }));
      return;
    }
    // Translucent cascade: ground over the page bg, then ink over the ground.
    let bg = bgSide.color;
    if (bg.a < 1) {
      const flat = flattenColor(bg, getPageBg());
      if (flat) bg = flat;
      else warns.push(`auditTokenPairs: ${pair.bg} could not be flattened - measured translucent`);
    }
    let fg = fgSide.color;
    if (fg.a < 1) {
      const flat = flattenColor(fg, bg);
      if (flat) fg = flat;
      else warns.push(`auditTokenPairs: ${pair.fg} could not be flattened - measured translucent`);
    }
    const ratio = contrastRatio(fg, bg);
    const thresholdAA = base.nonText ? WCAG_THRESHOLDS.NON_TEXT : (base.large ? WCAG_THRESHOLDS.AA_LARGE : WCAG_THRESHOLDS.AA_NORMAL);
    const aa = meets(ratio, thresholdAA);
    const aaa = !base.nonText && meets(ratio, base.large ? WCAG_THRESHOLDS.AAA_LARGE : WCAG_THRESHOLDS.AAA_NORMAL);
    results.push(deepFreeze({
      ...base,
      fgHex: fg.a >= 1 ? hexOf(fg) : hexOf(fgSide.color),
      bgHex: bg.a >= 1 ? hexOf(bg) : hexOf(bgSide.color),
      ratio, aa, aaa, pass: aa,
      level: achievedLevel(ratio, base.large, base.nonText),
      warning: null
    }));
  });

  const byCategory = {};
  let passed = 0;
  let failed = 0;
  let warned = 0;
  const fails = [];
  for (const r of results) {
    const cat = r.category === null ? '(none)' : r.category;
    if (!byCategory[cat]) byCategory[cat] = { total: 0, passed: 0, failed: 0 };
    byCategory[cat].total += 1;
    if (r.pass) { passed += 1; byCategory[cat].passed += 1; }
    else { failed += 1; byCategory[cat].failed += 1; fails.push(r); }
    if (r.warning !== null) warned += 1;
  }
  const summary = deepFreeze({ total: results.length, passed, failed, warned, byCategory: deepFreeze(byCategory), fails });
  return deepFreeze({ results: deepFreeze(results), summary, warnings: deepFreeze(warns.list) });
}

// ---------------------------------------------------------------------------
// 6. the WCAG 2.2 AA checklist spine (WCAG_CHECKLIST)
// ---------------------------------------------------------------------------

// The 55 A+AA success criteria of WCAG 2.2 (31 A + 24 AA) as auditable
// items - the S103-B auditor's spine (AUDIT-WCAG.md mirrors this list).
// Stance grammar (frozen): 'pass' | 'deferred:<reason>' | 'n/a:<reason>',
// seeded from the nine audit rounds (AUDIT-S83/S91/S99 + the S46/S51/S59
// contrast passes in style.css) + product facts. The nine rounds were
// SURFACE-scoped, so untouched criteria are honestly seeded
// 'deferred:not yet swept per-criterion (S103-B)' - never a fake pass.
// Item shape: { id, name, level, newIn22, stance, stanceSource, verify }.
export const WCAG_CHECKLIST = deepFreeze([
  // ----- Level A (31) -----
  { id: '1.1.1', name: 'Non-text Content', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'AUDIT-S83 dim2/dim3 (kt/tly canvas role=img + labels) + AUDIT-S91 dim2 (mini-map canvas role=img fix)',
    verify: 'canvas + img census: every canvas carries role=img + a translated label; S103-B sweeps the decorative-art stance (the S83 dim3 documented judgment: canvas paint mirrors the preview backdrop, out of the token system by design)' },
  { id: '1.2.1', name: 'Audio-only and Video-only (Prerecorded)', level: 'A', newIn22: false,
    stance: 'n/a: the app ships no prerecorded time-based media of its own - the preview pane renders user-imported footage (creator content)',
    stanceSource: 'product fact (a video EDITOR is a tool, not a media publisher)',
    verify: 'S103-B confirms the n/a stance holds (no app-owned media surfaces)' },
  { id: '1.2.2', name: 'Captions (Prerecorded)', level: 'A', newIn22: false,
    stance: 'n/a: no app-owned prerecorded synchronized media (user media is creator content)',
    stanceSource: 'product fact (the 1.2.x family)',
    verify: 'S103-B confirms the n/a stance' },
  { id: '1.2.3', name: 'Audio Description or Media Alternative (Prerecorded)', level: 'A', newIn22: false,
    stance: 'n/a: no app-owned prerecorded video (user media is creator content)',
    stanceSource: 'product fact (the 1.2.x family)',
    verify: 'S103-B confirms the n/a stance' },
  { id: '1.3.1', name: 'Info and Relationships', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'the house list stance - role=list/listitem row blocks across phases (S83 tt/tp; S91 pvc/ppx/stu fixes; S99 mcp/scr/pxio fixes)',
    verify: 'list/listitem census over app.js + index.html; S103-B sweeps the remaining div-grid rows' },
  { id: '1.3.2', name: 'Meaningful Sequence', level: 'A', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (DOM order = visual order is the house shape; S103-B verifies)',
    stanceSource: 'house shape (the nine rounds never flagged a sequence defect)',
    verify: 'S103-B per-surface DOM/visual sequence walk' },
  { id: '1.3.3', name: 'Sensory Characteristics', level: 'A', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: instructions do not rely on shape/location alone' },
  { id: '1.4.1', name: 'Use of Color', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'AUDIT-S91 dim3 (memChipInk: the LABELS distinguish the bands) + AUDIT-S99 dim2 (annotation chips ride TEXT - never colour alone)',
    verify: 'chip census: every color-coded state rides a text label; S103-B sweeps the remaining color carriers' },
  { id: '1.4.2', name: 'Audio Control', level: 'A', newIn22: false,
    stance: 'deferred:playback is user-initiated; the auto-play surface sweep is S103-B (the TTS/preview play paths)',
    stanceSource: 'house shape (playback rides explicit user actions)',
    verify: 'S103-B: any auto-playing audio has pause/stop/volume control' },
  { id: '2.1.1', name: 'Keyboard', level: 'A', newIn22: false,
    stance: 'deferred:the timeline.js mini-map strip is pointer-only (AUDIT-S91 timeline deferral #1 - timeline.js READ-ONLY; compensating route documented: [ ] clip stepping + the scroll host); every GUI-surface control is Tab-reachable (S83/S91/S99 dim1)',
    stanceSource: 'AUDIT-S91 dim1 + the timeline.js READ-ONLY deferrals section',
    verify: 'Tab-order walk per surface; the S91 deferrals stay documented until timeline.js gesture work lands' },
  { id: '2.1.2', name: 'No Keyboard Trap', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'the S19-B Tab trap + Escape + focus stack; "no surface adds an ad-hoc trap" (S91 dim1, S99 dim1)',
    verify: 'the modal census (S19-B skeleton ride) + the Escape sweep (wireKeys) intact' },
  { id: '2.1.4', name: 'Character Key Shortcuts', level: 'A', newIn22: false,
    stance: 'deferred:the [ ] lane-nav keys ride the wireKeys fallback switch (fixed, OUTSIDE the remappable roster, isTyping-guarded - S91 dim1); the full single-char-key enumeration is S103-B',
    stanceSource: 'AUDIT-S91 dim1 (lane nav keys)',
    verify: 'S103-B: enumerate every single-char shortcut; confirm remappable/off/when-focused per the criterion' },
  { id: '2.2.1', name: 'Timing Adjustable', level: 'A', newIn22: false,
    stance: 'n/a: the app sets no time limits (no session expiry, no auto-advance, no reading timers)',
    stanceSource: 'product fact (a desktop editor with no timed flows)',
    verify: 'S103-B confirms no timed flows exist' },
  { id: '2.2.2', name: 'Pause, Stop, Hide', level: 'A', newIn22: false,
    stance: 'deferred:the kt canvas preview loop is documented-essential (S83 dim4: "the loop IS the content"); the pvc 1s tick is text-only (S91 dim4); the per-surface sweep is S103-B',
    stanceSource: 'AUDIT-S83 dim4 + AUDIT-S91 dim4 (the reduced-motion rounds)',
    verify: 'S103-B: moving/blinking/auto-updating content > 5s can be paused/stopped/hidden' },
  { id: '2.3.1', name: 'Three Flashes or Below Threshold', level: 'A', newIn22: false,
    stance: 'deferred:no known flash sources (the confetti is JS-gated + not flashing; the canvas loops are previews, not flash); S103-B verifies',
    stanceSource: 'the motion stances (S83/S91 dim4) - no flash content surfaced',
    verify: 'S103-B: flash-threshold check over the canvas surfaces' },
  { id: '2.4.1', name: 'Bypass Blocks', level: 'A', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (single-window app - the repeated-block analysis is S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: repeated blocks (toolbar/panels) vs the skip mechanism' },
  { id: '2.4.2', name: 'Page Title', level: 'A', newIn22: false,
    stance: 'n/a: a single-window desktop app (no page set to title); the window title rides index.html <title> (data-i18n app.tagline)',
    stanceSource: 'product fact + index.html (the title element exists + translates)',
    verify: 'S103-B confirms the single-window stance' },
  { id: '2.4.3', name: 'Focus Order', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'Tab order = DOM order everywhere (S83/S91/S99 dim1); the focus-hand-back fixes preserve order across re-renders (S83 tt/tp; S91 mem-trim x2; S99 scr/pxio)',
    verify: 'the hand-back pins (S83/S91/S99) + the S19-B focus stack' },
  { id: '2.4.4', name: 'Link Purpose (In Context)', level: 'A', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: link/button purpose census' },
  { id: '2.5.1', name: 'Pointer Gestures', level: 'A', newIn22: false,
    stance: 'deferred:no known multipoint/path gestures; the drag surfaces ride the 2.5.7 stance; S103-B',
    stanceSource: 'house shape (single-pointer interactions only)',
    verify: 'S103-B: gesture census (the mini-map drag is single-pointer)' },
  { id: '2.5.2', name: 'Pointer Cancellation', level: 'A', newIn22: false,
    stance: 'deferred:native controls ride click semantics (up outside = cancel); the timeline drag surface is S103-B',
    stanceSource: 'house shape (native controls)',
    verify: 'S103-B: pointer-down/up vs click paths' },
  { id: '2.5.3', name: 'Label in Name', level: 'A', newIn22: false,
    stance: 'deferred:every button rides data-i18n-title/title or an aria-label (S91/S99 dim2); the name-contains-visible-label check on the icon buttons is S103-B',
    stanceSource: 'AUDIT-S91 dim2 + AUDIT-S99 dim1/dim2 (the accessible-names sweeps)',
    verify: 'S103-B: accessible name vs visible label per icon button' },
  { id: '2.5.4', name: 'Motion Actuation', level: 'A', newIn22: false,
    stance: 'n/a: the app uses no device-motion sensors (desktop Electron app)',
    stanceSource: 'product fact',
    verify: 'S103-B confirms no motion actuation' },
  { id: '3.1.1', name: 'Language of Page', level: 'A', newIn22: false,
    stance: 'deferred:<html lang="en"> is static in index.html - the locale switch (S101-B/S102) must update it; seeded from the current i18n machinery shape',
    stanceSource: 'index.html (the static lang attribute) + the S101 direction-model contract',
    verify: 'S101-B/S103-B: the lang attribute tracks the active catalog' },
  { id: '3.2.1', name: 'On Focus', level: 'A', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: focus does not initiate context changes' },
  { id: '3.2.2', name: 'On Input', level: 'A', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (the locale/theme switches are user-initiated context changes; S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: input changes do not auto-change context' },
  { id: '3.2.6', name: 'Consistent Help', level: 'A', newIn22: true,
    stance: 'pass',
    stanceSource: 'one help modal + per-surface help rows ride a fixed chronological roster (S83/S91/S99 dim7 consistency sweeps)',
    verify: 'the help-row roster order census (the S93/S95/S97 registration pins stand)' },
  { id: '3.3.1', name: 'Error Identification', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'AUDIT-S91 dim8 + AUDIT-S99 dim8: every error path toasts or rides inline status with the engine reason verbatim - "none silent, none half-acting"',
    verify: 'the error-path walks (S91/S99 dim8) + the aria-live status lines' },
  { id: '3.3.2', name: 'Labels or Instructions', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'every control rides a label.chk/label.fld wrapper or data-i18n-title (S91 dim2, S99 dim2); hints ride the house panel-hint/hint rows',
    verify: 'the label census per surface (S103-B sweep)' },
  { id: '3.3.7', name: 'Redundant Entry', level: 'A', newIn22: true,
    stance: 'deferred:not yet swept per-criterion (S103-B)',
    stanceSource: 'new in 2.2 - no audit round predates it',
    verify: 'S103-B: previously-entered info is auto-populated or selectable (the export/script/library forms)' },
  { id: '4.1.2', name: 'Name, Role, Value', level: 'A', newIn22: false,
    stance: 'pass',
    stanceSource: 'the accessible-names dimension passed every round (S83/S91/S99 dim2); native controls announce state natively; S99 fixed the step-editor param SR-naming; the timeline canvas clip-level SR gap is documented (S91 timeline deferral #3)',
    verify: 'role/aria census + the S91 timeline deferral stays documented' },
  // ----- Level AA (24) -----
  { id: '1.2.4', name: 'Captions (Live)', level: 'AA', newIn22: false,
    stance: 'n/a: no live media (the 1.2.x family stance)',
    stanceSource: 'product fact',
    verify: 'S103-B confirms' },
  { id: '1.2.5', name: 'Audio Description (Prerecorded)', level: 'AA', newIn22: false,
    stance: 'n/a: no app-owned prerecorded video (user media is creator content)',
    stanceSource: 'product fact (the 1.2.x family)',
    verify: 'S103-B confirms' },
  { id: '1.3.4', name: 'Orientation', level: 'AA', newIn22: false,
    stance: 'n/a: a desktop window app does not restrict display orientation (no orientation lock exists)',
    stanceSource: 'product fact (Electron window; no orientation constraint in the codebase)',
    verify: 'S103-B confirms no orientation restriction' },
  { id: '1.3.5', name: 'Identify Input Purpose', level: 'AA', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (autocomplete tokens on the input fields; S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: input-purpose tokens per field' },
  { id: '1.4.3', name: 'Contrast (Minimum)', level: 'AA', newIn22: false,
    stance: 'pass',
    stanceSource: 'the S46/S51/S59 lightness-only ink passes (style.css :root comments) + the ui-wiring contrast pins recompute from the shipped CSS; every token ink clears AA on every measured ground',
    verify: 'auditTokenPairs over the parsed :root table (the census harness); the ui-wiring S46/S51/S59 pins stand. NOTE: the census on-accent button pairs measure under 4.5 on the default theme (the S59-documented brand-pink trade-off: "decorative accent stays --nc-accent; only TEXT inks ride --nc-accent-ink") - S103-B adjudicates' },
  { id: '1.4.4', name: 'Resize Text', level: 'AA', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (Electron zoom + the rem/px ladders; S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: 200% text resize without loss' },
  { id: '1.4.5', name: 'Images of Text', level: 'AA', newIn22: false,
    stance: 'deferred:UI text rides real font files (Fredoka/Nunito/Sniglet); the canvas title previews are user content; S103-B',
    stanceSource: 'house shape (the @font-face stack in style.css)',
    verify: 'S103-B: no text rendered as image in the UI chrome' },
  { id: '1.4.10', name: 'Reflow', level: 'AA', newIn22: false,
    stance: 'deferred:the CSS carries two responsive breakpoints (max-width 1360/1180); the 320px-equivalent sweep is S103-B',
    stanceSource: 'style.css (the small-screen media queries)',
    verify: 'S103-B: reflow at narrow viewports (the desktop window resizes)' },
  { id: '1.4.11', name: 'Non-text Contrast', level: 'AA', newIn22: false,
    stance: 'deferred:the census border pairs measure under 3.0 on the pastel grounds (the Sugar Studio borders are largely decorative separators); the "required to identify" adjudication is S103-B (the engine exposes the NON_TEXT threshold + the nonText pair flag)',
    stanceSource: 'the S103-A census (border category) + the nine rounds (focus rings ride the S8 a11y block)',
    verify: 'S103-B: per-control boundary contrast (the focus ring --nc-focus + the input borders)' },
  { id: '1.4.12', name: 'Text Spacing', level: 'AA', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: the text-spacing override set does not clip content' },
  { id: '1.4.13', name: 'Content on Hover or Focus', level: 'AA', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (title tooltips; S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: hover/focus content is dismissible + non-interfering' },
  { id: '2.4.5', name: 'Multiple Ways', level: 'AA', newIn22: false,
    stance: 'deferred:not yet swept per-criterion (single-window panel nav; S103-B)',
    stanceSource: 'no audit doc seeds this item',
    verify: 'S103-B: locate-content routes (search/filter/nav)' },
  { id: '2.4.6', name: 'Headings and Labels', level: 'AA', newIn22: false,
    stance: 'deferred:labels ride the house machinery (S91/S99 dim2); the heading/label describes-topic sweep is S103-B',
    stanceSource: 'AUDIT-S91/S99 dim2 (labels) - headings not swept',
    verify: 'S103-B: card/section heads + control labels describe topic' },
  { id: '2.4.7', name: 'Focus Visible', level: 'AA', newIn22: false,
    stance: 'pass',
    stanceSource: 'the universal :where(button, select, input, textarea, [tabindex]):focus-visible 3px ring (style.css a11y S8 block) + the S19-B hover-style highlights',
    verify: 'the focus-ring rule intact + the S19-B highlight blocks; S103-B per-surface visibility' },
  { id: '2.4.11', name: 'Focus Not Obscured (Minimum)', level: 'AA', newIn22: true,
    stance: 'deferred:not yet swept per-criterion (modal/scrim + sticky-chrome occlusion; S103-B)',
    stanceSource: 'new in 2.2 - no audit round predates it',
    verify: 'S103-B: focused controls are at least partially visible (the modal scrim + the toolbars)' },
  { id: '2.5.7', name: 'Dragging Movements', level: 'AA', newIn22: true,
    stance: 'deferred:the timeline/mini-map drag surfaces (S90-B/S91) ride the keyboard compensating route ([ ] clip stepping + the scroll host - the S91 stance); the full single-pointer-alternative sweep is S103-B',
    stanceSource: 'AUDIT-S91 dim1 (the lane nav compensating route) + new in 2.2',
    verify: 'S103-B: every drag has a single-pointer alternative (or is essential - documented)' },
  { id: '2.5.8', name: 'Target Size (Minimum)', level: 'AA', newIn22: true,
    stance: 'deferred:the engine ships the 24x24 CSS px gate (TARGET_SIZE + meetsTargetSize); the GUI button census is S103-B',
    stanceSource: 'new in 2.2 (the 24x24 minimum + the five exceptions per the W3C Understanding doc)',
    verify: 'S103-B: meetsTargetSize over the button/target census; the Spacing/Inline exceptions adjudicated' },
  { id: '3.1.2', name: 'Language of Parts', level: 'AA', newIn22: false,
    stance: 'deferred:the verbatim engine-data stance is documented-correct (S99 phase-12 section #3: the contract an MCP client sees); the passage lang-marking sweep is S103-B',
    stanceSource: 'AUDIT-S99 phase-12-specific section #3',
    verify: 'S103-B: mixed-language passages marked (the engine-data verbatim zones stay)' },
  { id: '3.2.3', name: 'Consistent Navigation', level: 'AA', newIn22: false,
    stance: 'pass',
    stanceSource: 'the card stack + panel order is pin-verified consistent across rounds (S99 dim7 placement pins; S83 dim7)',
    verify: 'the placement pins (S93-B/S95-B/S97-B + the S99 stack walk) stand' },
  { id: '3.2.4', name: 'Consistent Identification', level: 'AA', newIn22: false,
    stance: 'pass',
    stanceSource: 'the chip/verdict geometry rides one convention (S91 dim7: the three health-dialog sections share the geometry; S99 dim7)',
    verify: 'the consistency sweeps (S91/S99 dim7) + the chip-language census' },
  { id: '3.3.3', name: 'Error Suggestion', level: 'AA', newIn22: false,
    stance: 'pass',
    stanceSource: 'errors ride the engine reason + guidance verbatim (S91/S99 dim8: budget junk snaps back with a message; no-selection paths toast the reason; never silent)',
    verify: 'the error-path walks (S91/S99 dim8)' },
  { id: '3.3.4', name: 'Error Prevention (Legal, Financial, Data)', level: 'AA', newIn22: false,
    stance: 'pass',
    stanceSource: 'destructive ops ride confirm modals + the undo contract + preview-before-landing (S91 trim confirm "states exactly what is lost"; S99 pxio import report; the house undo stack - S99 dim8)',
    verify: 'the confirm/undo census (trim, library deletes, export overwrites, bundle landing)' },
  { id: '3.3.8', name: 'Accessible Authentication (Minimum)', level: 'AA', newIn22: true,
    stance: 'n/a: the app has no authentication process (no login, no cognitive-function tests)',
    stanceSource: 'product fact (a desktop editor with no accounts)',
    verify: 'S103-B confirms no auth flows exist' },
  { id: '4.1.3', name: 'Status Messages', level: 'AA', newIn22: false,
    stance: 'pass',
    stanceSource: 'explicit-action feedback rides aria-live status lines/toasts (S83/S91/S99 dim2); the high-frequency repaint surfaces are deliberately non-live (cs-karaoke-warn 60Hz - S83 pin-locked; the pvc 1s tick; the global status bar never announces - S91 dim2)',
    verify: 'the aria-live census + the deliberate-silence stances stay documented' }
]);

// ---------------------------------------------------------------------------
// 7. the S104 high-contrast target model (paletteTargets)
// ---------------------------------------------------------------------------

// The per-role contrast model the S104 high-contrast palette must hit. The
// roles ride the --nc-* token names + the grounds they render on; `floor` is
// the hard compliance bar (the WCAG_THRESHOLDS stance), `target` is the
// aspiration (AAA where achievable). The documented exceptions ride the
// role notes (the S19-B HC block comment is the reference: "body text
// #1F1423 on #FFFFFF = 17.8:1 (AAA) ... white-on-accent-deep 7.7:1, accent
// text on white 5.7:1 (brand pink cannot reach 7:1 without going near-black
// - the documented trade-off), status chips >= 7:1").
export const PALETTE_ROLES = deepFreeze([
  { role: 'text', fg: '--nc-text', grounds: ['--nc-bg', '--nc-surface', '--nc-panel'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the S19-B HC block measures 17.8:1 on white - AAA headroom' },
  { role: 'text-soft', fg: '--nc-text-soft', grounds: ['--nc-bg', '--nc-surface', '--nc-panel'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the S19-B HC block measures 12.9:1' },
  { role: 'text-muted', fg: '--nc-text-muted', grounds: ['--nc-bg', '--nc-surface', '--nc-panel'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the S19-B HC block measures 9.8:1' },
  { role: 'accent-ink', fg: '--nc-accent-ink', grounds: ['--nc-bg', '--nc-surface', '--blush-50', '--blush-100'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the S19-B HC stance documents the brand trade-off: accent text on white 5.7:1 - 7:1 is unreachable without going near-black; the floor 4.5 is the hard bar (target NOT achievable - documented)' },
  { role: 'on-accent', fg: '--nc-on-accent', grounds: ['--nc-accent', '--nc-accent-deep'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the HC palette must remap the accent fills so the white ink clears (the S19-B block measures white-on-accent-deep 7.7:1)' },
  { role: 'status-ok', fg: '--nc-status-ok', grounds: ['--mint-100', '--blush-50', '--nc-surface'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the S19-B HC comment: "status chips >= 7:1"' },
  { role: 'status-warn', fg: '--nc-status-warn', grounds: ['--butter-100', '--blush-50', '--nc-surface'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the S19-B HC comment: "status chips >= 7:1"' },
  { role: 'status-fail', fg: '--nc-status-fail', grounds: ['#FFE3E3', '--blush-50', '--nc-surface'], floor: WCAG_THRESHOLDS.AA_NORMAL, target: WCAG_THRESHOLDS.AAA_NORMAL, nonText: false, note: 'the fail chip ground is a literal (#FFE3E3, app.js HEALTH_CHIP_STYLE) - the S91-documented deferral rides into S104' },
  { role: 'border', fg: '--nc-border', grounds: ['--nc-bg', '--nc-surface'], floor: WCAG_THRESHOLDS.NON_TEXT, target: WCAG_THRESHOLDS.NON_TEXT, nonText: true, note: '1.4.11 - WCAG has no AAA non-text criterion; 3:1 is BOTH the floor and the target (the S19-B HC comment: "borders >= 3:1 graphics")' },
  { role: 'border-strong', fg: '--nc-border-strong', grounds: ['--nc-bg', '--nc-surface'], floor: WCAG_THRESHOLDS.NON_TEXT, target: WCAG_THRESHOLDS.NON_TEXT, nonText: true, note: '1.4.11 - floor = target = 3.0 (no AAA non-text criterion)' }
]);

// The S19-B block's measured stances (style.css prefers-contrast: more
// comment) - the S104 verification reference baseline.
export const HC_REFERENCE_MEASURES = deepFreeze({
  text: 17.8,
  textSoft: 12.9,
  textMuted: 9.8,
  borders: '>= 3',
  whiteOnAccentDeep: 7.7,
  accentTextOnWhite: 5.7,
  statusChips: '>= 7',
  source: 'renderer/css/style.css - the @media (prefers-contrast: more) block comment (S19-B)'
});

// The prefers-contrast stance model (media-query detection shape as data -
// the task's contract). The default theme ALREADY honors the OS query via
// the token re-point (the S19-B block); S105-B's theme picker honors it on
// first run with the user's explicit choice winning (the roadmap stance).
export const PREFERS_CONTRAST = deepFreeze({
  query: '(prefers-contrast: more)',
  detection: 'CSS media query - the @media (prefers-contrast: more) :root token re-pointing in style.css (the S19-B block); the GUI side reads matchMedia("(prefers-contrast: more)") at runtime for the first-run stance',
  stance: 'the default theme honors prefers-contrast: more via the token re-point (shipped, S19-B); the S105-B theme picker honors the OS query on FIRST RUN - the user\'s explicit choice wins (the roadmap S105-B stance)',
  darkMode: 'the S19-B documented stance: color-scheme: light pins the light theme; no automatic dark inversion ("a half-shipped broken dark theme is worse than none" - style.css comment)',
  relatedStances: {
    reducedMotion: '@media (prefers-reduced-motion: reduce) - the universal collapse (style.css a11y S8 block + the S19-B/S43 audit rounds)'
  }
});

// paletteTargets(theme): the per-role contrast targets for a theme.
//   'default'       -> bar 'AA': target === floor (the nine rounds' measured
//                     stances; the product's compliance bar).
//   'high-contrast' -> bar 'AAA': target = the AAA values where achievable
//                     (7.0 normal / 4.5 large); the documented exceptions
//                     ride the role notes (the accent-ink brand trade-off:
//                     the floor is the hard bar; the borders: 3.0 is both
//                     floor and target). Carries HC_REFERENCE_MEASURES.
// Unknown theme -> LOUD REFUSAL (RangeError - a programmer error, not value
// junk).
export function paletteTargets(theme) {
  if (theme !== 'default' && theme !== 'high-contrast') {
    throw new RangeError(`paletteTargets: unknown theme ${desc(theme)} - known themes: 'default', 'high-contrast'`);
  }
  const roles = PALETTE_ROLES.map((r) => deepFreeze({
    role: r.role, fg: r.fg, grounds: [...r.grounds], floor: r.floor,
    target: theme === 'high-contrast' ? r.target : r.floor,
    nonText: r.nonText, note: r.note
  }));
  const stance = theme === 'high-contrast'
    ? 'the S104 palette must hit the AAA targets where achievable (7.0 normal text / 4.5 large); the documented exceptions ride the role notes; the harness is the gate - a palette that fails its own thresholds is rejected (the roadmap S104-A stance)'
    : 'the default theme bar is AA (4.5 normal / 3.0 large / 3.0 non-text) - the nine rounds\' measured stances; the S104 high-contrast theme targets AAA where achievable';
  return deepFreeze({
    theme,
    bar: theme === 'high-contrast' ? 'AAA' : 'AA',
    roles,
    stance,
    referenceMeasures: theme === 'high-contrast' ? HC_REFERENCE_MEASURES : null
  });
}

// ---------------------------------------------------------------------------
// 8. the 2.5.8 target-size model (new in WCAG 2.2)
// ---------------------------------------------------------------------------

// The minimum-target-size criterion as data (2.5.8): the 24x24 CSS px
// minimum + the five documented exceptions (Spacing / Equivalent / Inline /
// User agent control / Essential - the W3C Understanding doc's list).
export const TARGET_SIZE = deepFreeze({
  criterion: '2.5.8',
  name: 'Target Size (Minimum)',
  newIn22: true,
  minWidth: 24,
  minHeight: 24,
  unit: 'CSS px',
  exceptions: ['Spacing', 'Equivalent', 'Inline', 'User agent control', 'Essential'],
  source: 'WCAG 2.2 SC 2.5.8 (new in 2.2) - the W3C Understanding doc quotes the 24x24 CSS pixel minimum + the five exceptions'
});

// meetsTargetSize(w, h): the pure size gate the GUI audits feed. True only
// when both dimensions are finite numbers >= 24 (the >= stance). Junk
// (NaN/Infinity/non-number/negative) degrades to false - FAIL-SAFE, never a
// throw (an unmeasured target is not a passing target). The criterion's
// exceptions are the audit's adjudication - this gate is the raw size test.
export function meetsTargetSize(w, h) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v);
  return ok(w) && ok(h) && w >= TARGET_SIZE.minWidth && h >= TARGET_SIZE.minHeight;
}