// gallery.js - Sample-Gallery engine for NovaCut Studio (Sprint 117-A,
// task-178). Research signal N67 (ROADMAP-S117-124.md §1): one curated sample
// per use-case beats one generic sample - the sample flow becomes a GALLERY of
// curated starter recipes (podcast intro, Reels promo, tutorial intro, Shorts
// montage, product showcase) that are DETERMINISTIC DECLARATIVE STEP-PLANS
// executed through the EXISTING generated-content sample primitives. The
// welcome-screen "What are you making?" becomes the gallery (the S119 GUI).
//
// MODULE CONTRACT (house precedent: deliveryspecs.js / feedback.js headers):
// pure ESM, no DOM, no node: imports, NO dependencies at all (not even the
// sibling modules - the registry is self-contained DATA; the vocabulary ids
// below are hardcoded mirrors of presets.js/cards.js with the drift guard
// living in tests/gallery.test.mjs). Inputs are never mutated; every function
// is deterministic (no clocks, no randomness, no locale, no seeded prng -
// the recipes are hand-curated literal data) - identical inputs produce
// deep-equal output. Junk input degrades with warnings instead of throwing,
// with the same hardened-schema patterns as feedback.js/validate.js:
// forbidden __proto__/constructor/prototype keys are refused anywhere in the
// tree, nesting is depth-capped, every field is type- and range-checked.
// Outputs are deep-frozen (the house engines' stance).
//
// THE ENGINE NEVER CALLS ANYTHING. The steps are DATA; the S119 GUI executes
// them. Every kind below maps 1:1 onto an EXISTING primitive from the
// loadSampleProject vocabulary (renderer/js/app.js ~L3290 + renderer/js/
// store.js) - a kind that no existing primitive can express was DROPPED
// instead of inventing GUI work (see GALLERY_KIND_PRIMITIVES):
//   preset  -> doNew(getPreset(presetId))        (app.js L3303 / store.js newProject L87)
//   card    -> drawCard(spec) -> window.api.saveCard(spec, cardFileName(title))
//             -> importMedia([paths]) -> insertCard(mediaId, start, duration,
//             {fadeIn, fadeOut})                  (app.js L3307-3327 / store.js insertCard L2380)
//   caption -> addSubtitleCue({start, end, text}) (store.js L1336)
//   marker  -> addMarker(time, label)             (store.js L1628)
//   name    -> setProjectName(name)               (store.js L1618)
// DROPPED KIND - beat: beat grids come from analysing IMPORTED audio media
// (beat.js analyseBeats needs a mediaId); the gallery is generated-content-
// only (N67: zero imported media), so no primitive can express a beat step
// without new GUI/store work. The S119 GUI must be able to run every step
// without new store APIs - beats fail that test and stay out.
//
// I18N DISCIPLINE: user-facing strings are NEVER carried here. Every
// user-visible field is a catalog-key string (labelKey/blurbKey/titleKey/
// subtitleKey/handleKey/textKey/nameKey/marker labelKey); the GUI resolves
// them via t() at execution time and appends the values to all five catalogs
// at S119 (the S102/S113/S115 refresh protocols). The `warnings`/`problems`
// arrays carry ENGLISH DIAGNOSTIC strings exactly like feedback.js/
// deliveryspecs.js do (developer-facing diagnostics, not catalog strings).
//
// VOCABULARY SOURCES (read from the repo; hardcoded mirrors here because the
// engine stays dependency-free - tests/gallery.test.mjs pins each mirror
// against the real export so drift cannot pass silently):
// - renderer/js/presets.js CARD_STYLES ids: blush, mint, lavender, butter, sky.
// - renderer/js/cards.js CARD_LAYOUTS: classic, intro, outro, hook; the
//   confetti knob accepts 'low'|'normal'|'high' or a 0..4 multiplier
//   (confettiCount, cards.js L55).
// - renderer/js/presets.js PROJECT_PRESETS ids (= PRESET_IDS): youtube,
//   shorts, square, portrait, landscape720. validate.js normalizeProject
//   checks project.preset against PRESET_IDS and clamps width/height into
//   2..16384; presets.js PROJECT_PRESETS carries the aspect field ('9:16'
//   for the shorts preset, '16:9' for youtube).
// - The ROADMAP (Sprint 117) fixes the recipe aspect vocabulary to
//   'shorts' | 'landscape'; GALLERY_ASPECT_FORMATS maps each aspect onto its
//   project format: 'shorts' -> preset 'shorts' (1080x1920), 'landscape' ->
//   preset 'youtube' (1920x1080). The card dims mirror app.js cardDims()
//   (L17044: long side 1080, ratio from the project frame) computed over
//   each preset frame: shorts -> 608x1080, landscape -> 1080x608.

// ===========================================================================
// LIMITS + VOCABULARY CONSTANTS
// ===========================================================================

export const GALLERY_LIMITS = Object.freeze({
  maxStepsPerRecipe: 64,   // curated starters are far below this; the cap guards junk
  maxCardsPerRecipe: 12,   // generated cards per starter (the sample flow uses 2)
  maxCaptionsPerRecipe: 24,
  maxMarkersPerRecipe: 24,
  maxClipDuration: 600,    // seconds - insertCard clips in a starter stay short
  maxTimeline: 600,        // seconds - every step time/marker sits inside this band
  confettiMax: 4           // cards.js confettiCount clamps a numeric multiplier to 0..4
});

// The frozen step-kind vocabulary - each kind maps 1:1 onto an existing
// primitive (GALLERY_KIND_PRIMITIVES below documents the mapping; the
// kind-registry test in tests/gallery.test.mjs pins both lists together).
export const GALLERY_STEP_KINDS = Object.freeze(['preset', 'card', 'caption', 'marker', 'name']);

// kind -> the primitive that executes it (DATA documentation for the S119
// GUI; strings are developer-facing notes, not catalog keys). The full
// call sites are documented in the module header.
export const GALLERY_KIND_PRIMITIVES = Object.freeze({
  preset: 'doNew(getPreset(presetId)) - app.js sample flow L3303 / store.js newProject L87',
  card: 'drawCard(spec) -> the saveCard IPC -> importMedia([paths]) -> insertCard(mediaId, start, duration, {fadeIn, fadeOut}) - app.js L3307-3327 / store.js insertCard L2380',
  caption: 'addSubtitleCue({start, end, text}) - store.js L1336',
  marker: 'addMarker(time, label) - store.js L1628',
  name: 'setProjectName(name) - store.js L1618'
});

// The recipe aspect vocabulary (ROADMAP Sprint 117: 'shorts' | 'landscape').
export const GALLERY_ASPECTS = Object.freeze(['shorts', 'landscape']);

// aspect -> the project format it starts from. presetId is a PROJECT_PRESETS
// id; width/height are the card dims app.js cardDims() would derive from that
// preset frame (long side 1080). The GUI may call cardDims() live instead -
// both agree because the frames are pinned by presets.js.
export const GALLERY_ASPECT_FORMATS = Object.freeze({
  shorts: Object.freeze({ presetId: 'shorts', width: 608, height: 1080 }),
  landscape: Object.freeze({ presetId: 'youtube', width: 1080, height: 608 })
});

// Hardcoded mirrors of the real registries (source comments above; the drift
// guard lives in tests/gallery.test.mjs).
export const CARD_STYLE_IDS = Object.freeze(['blush', 'mint', 'lavender', 'butter', 'sky']);
export const CARD_LAYOUTS = Object.freeze(['classic', 'intro', 'outro', 'hook']);
export const PROJECT_FORMAT_IDS = Object.freeze(['youtube', 'shorts', 'square', 'portrait', 'landscape720']);

// Key shapes: label/blurb keys are strict per-recipe keys; every other
// user-visible field is a gallery.* catalog key (dot-namespaced lowercase
// slug segments - the house key convention, e.g. 'sample.card1.title' and
// 'data.cvtpl.bold-banner.name' in i18n.js).
const RECIPE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LABEL_KEY_RE = /^gallery\.label\.[a-z0-9-]+$/;
const BLURB_KEY_RE = /^gallery\.blurb\.[a-z0-9-]+$/;
const GALLERY_KEY_RE = /^gallery\.[a-z0-9]+(?:\.[a-z0-9-]+)+$/;

// ===========================================================================
// HARDENED-SCHEMA HELPERS (feedback.js precedent)
// ===========================================================================

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 32;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};

// Short, safe rendering of an arbitrary value for messages (recipes.js style).
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 60);
  } catch {
    return String(v);
  }
};

// Deep-freeze a plain object/array tree (the house engines' output stance).
function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

// Same forbidden-key walk as feedback.js/validate.js: THROWS on a forbidden
// key or excessive nesting; every public entry point catches into its
// problems/warnings (never throws at the caller).
function assertSafe(value, path = 'gallery', depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new Error(`gallery nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`forbidden key "${key}" at ${path}`);
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

// Harvest the optional warning channel from opts. Junk opts (non-object,
// forbidden keys anywhere in the tree, depth cap exceeded, or a non-function
// warn) degrade to NO channel - the plan still builds (the house store
// precedent: "the store has no warning channel"). Never throws.
function readWarnChannel(opts) {
  if (!isObj(opts)) return null;
  try {
    assertSafe(opts, 'opts');
  } catch {
    return null; // forbidden key or too deep: drop the channel, never throw
  }
  return typeof opts.warn === 'function' ? opts.warn : null;
}

// Key-shape check shared by every key field: must be a gallery.* catalog key.
function checkKey(value, re, what, problems) {
  if (typeof value !== 'string' || !re.test(value)) {
    problems.push(`${what} "${show(value)}" is not a gallery.* catalog key`);
    return false;
  }
  return true;
}

// ===========================================================================
// GALLERY_RECIPES - the frozen curated starters (DATA)
//
// Each recipe: { id, labelKey, blurbKey, aspect, steps }. Steps carry
// deterministic data only (durations, positions, style ids, key strings) -
// no clocks, no randomness. Card steps place contiguously on the video track
// (start[i+1] === start[i] + duration[i]) so insertCard/reconcileTrack never
// need transitions; every fade is <= its clip duration.
// ===========================================================================

const GALLERY_RECIPES_RAW = [
  {
    id: 'podcast-intro',
    labelKey: 'gallery.label.podcast-intro',
    blurbKey: 'gallery.blurb.podcast-intro',
    aspect: 'landscape',
    steps: [
      { kind: 'preset', presetId: 'youtube' },
      {
        kind: 'card', titleKey: 'gallery.card.podcast-intro.title',
        subtitleKey: 'gallery.card.podcast-intro.subtitle',
        styleId: 'lavender', layout: 'intro',
        start: 0, duration: 3.2, fadeIn: 0.25, fadeOut: 0.25
      },
      {
        kind: 'card', titleKey: 'gallery.card.podcast-intro.hook',
        styleId: 'sky', layout: 'hook',
        start: 3.2, duration: 2.8, fadeIn: 0.2, fadeOut: 0.2
      },
      { kind: 'caption', textKey: 'gallery.caption.podcast-intro.welcome', start: 0.4, end: 5.6 },
      { kind: 'marker', time: 3.2, labelKey: 'gallery.marker.podcast-intro.hook' },
      { kind: 'name', nameKey: 'gallery.name.podcast-intro' }
    ]
  },
  {
    id: 'reels-promo',
    labelKey: 'gallery.label.reels-promo',
    blurbKey: 'gallery.blurb.reels-promo',
    aspect: 'shorts',
    steps: [
      { kind: 'preset', presetId: 'shorts' },
      {
        kind: 'card', titleKey: 'gallery.card.reels-promo.hook',
        styleId: 'blush', layout: 'hook',
        start: 0, duration: 2.4, fadeIn: 0.2, fadeOut: 0.2
      },
      {
        kind: 'card', titleKey: 'gallery.card.reels-promo.title',
        subtitleKey: 'gallery.card.reels-promo.subtitle',
        styleId: 'mint', layout: 'intro',
        start: 2.4, duration: 3.0, fadeIn: 0.25, fadeOut: 0.25
      },
      {
        kind: 'card', titleKey: 'gallery.card.reels-promo.cta',
        styleId: 'butter', layout: 'outro', handleKey: 'gallery.card.reels-promo.handle',
        confetti: 'high',
        start: 5.4, duration: 2.6, fadeIn: 0.25, fadeOut: 0.3
      },
      { kind: 'caption', textKey: 'gallery.caption.reels-promo.hookline', start: 0.2, end: 2.2 },
      { kind: 'caption', textKey: 'gallery.caption.reels-promo.titleline', start: 2.6, end: 8.0 },
      { kind: 'marker', time: 5.4, labelKey: 'gallery.marker.reels-promo.cta' },
      { kind: 'name', nameKey: 'gallery.name.reels-promo' }
    ]
  },
  {
    id: 'tutorial-intro',
    labelKey: 'gallery.label.tutorial-intro',
    blurbKey: 'gallery.blurb.tutorial-intro',
    aspect: 'landscape',
    steps: [
      { kind: 'preset', presetId: 'youtube' },
      {
        kind: 'card', titleKey: 'gallery.card.tutorial-intro.title',
        subtitleKey: 'gallery.card.tutorial-intro.subtitle',
        styleId: 'sky', layout: 'intro',
        start: 0, duration: 3.5, fadeIn: 0.3, fadeOut: 0.3
      },
      {
        kind: 'card', titleKey: 'gallery.card.tutorial-intro.topic',
        styleId: 'butter', layout: 'classic',
        start: 3.5, duration: 3.0, fadeIn: 0.25, fadeOut: 0.25
      },
      { kind: 'caption', textKey: 'gallery.caption.tutorial-intro.welcome', start: 0.5, end: 3.3 },
      { kind: 'caption', textKey: 'gallery.caption.tutorial-intro.topic', start: 3.7, end: 6.3 },
      { kind: 'marker', time: 3.5, labelKey: 'gallery.marker.tutorial-intro.topic' },
      { kind: 'name', nameKey: 'gallery.name.tutorial-intro' }
    ]
  },
  {
    id: 'shorts-montage',
    labelKey: 'gallery.label.shorts-montage',
    blurbKey: 'gallery.blurb.shorts-montage',
    aspect: 'shorts',
    steps: [
      { kind: 'preset', presetId: 'shorts' },
      {
        kind: 'card', titleKey: 'gallery.card.shorts-montage.hook',
        styleId: 'blush', layout: 'hook',
        start: 0, duration: 2.0, fadeIn: 0.15, fadeOut: 0.15
      },
      {
        kind: 'card', titleKey: 'gallery.card.shorts-montage.beat1',
        styleId: 'mint', layout: 'classic',
        start: 2.0, duration: 2.0, fadeIn: 0.1, fadeOut: 0.1
      },
      {
        kind: 'card', titleKey: 'gallery.card.shorts-montage.beat2',
        styleId: 'lavender', layout: 'classic',
        start: 4.0, duration: 2.0, fadeIn: 0.1, fadeOut: 0.1
      },
      {
        kind: 'card', titleKey: 'gallery.card.shorts-montage.outro',
        styleId: 'sky', layout: 'outro', handleKey: 'gallery.card.shorts-montage.handle',
        start: 6.0, duration: 2.5, fadeIn: 0.2, fadeOut: 0.25
      },
      { kind: 'caption', textKey: 'gallery.caption.shorts-montage.line', start: 0.3, end: 5.8 },
      { kind: 'marker', time: 2.0, labelKey: 'gallery.marker.shorts-montage.drop' },
      { kind: 'marker', time: 6.0, labelKey: 'gallery.marker.shorts-montage.outro' },
      { kind: 'name', nameKey: 'gallery.name.shorts-montage' }
    ]
  },
  {
    id: 'product-showcase',
    labelKey: 'gallery.label.product-showcase',
    blurbKey: 'gallery.blurb.product-showcase',
    aspect: 'shorts',
    steps: [
      { kind: 'preset', presetId: 'shorts' },
      {
        kind: 'card', titleKey: 'gallery.card.product-showcase.hook',
        styleId: 'butter', layout: 'hook',
        start: 0, duration: 2.2, fadeIn: 0.2, fadeOut: 0.2
      },
      {
        kind: 'card', titleKey: 'gallery.card.product-showcase.feature1',
        subtitleKey: 'gallery.card.product-showcase.feature1.sub',
        styleId: 'mint', layout: 'intro',
        start: 2.2, duration: 3.0, fadeIn: 0.25, fadeOut: 0.25
      },
      {
        kind: 'card', titleKey: 'gallery.card.product-showcase.feature2',
        subtitleKey: 'gallery.card.product-showcase.feature2.sub',
        styleId: 'lavender', layout: 'intro',
        start: 5.2, duration: 3.0, fadeIn: 0.25, fadeOut: 0.25
      },
      {
        kind: 'card', titleKey: 'gallery.card.product-showcase.cta',
        styleId: 'blush', layout: 'outro', handleKey: 'gallery.card.product-showcase.handle',
        confetti: 'normal',
        start: 8.2, duration: 2.8, fadeIn: 0.25, fadeOut: 0.3
      },
      { kind: 'caption', textKey: 'gallery.caption.product-showcase.line1', start: 0.2, end: 2.0 },
      { kind: 'caption', textKey: 'gallery.caption.product-showcase.line2', start: 2.4, end: 8.0 },
      { kind: 'marker', time: 8.2, labelKey: 'gallery.marker.product-showcase.cta' },
      { kind: 'name', nameKey: 'gallery.name.product-showcase' }
    ]
  }
];

// The frozen registry (deep-frozen at module load; mutation attempts throw).
export const GALLERY_RECIPES = deepFreeze(GALLERY_RECIPES_RAW.map((r) => ({ ...r })));
export const GALLERY_RECIPE_IDS = deepFreeze(GALLERY_RECIPES.map((r) => r.id));

// ===========================================================================
// validateGalleryRecipe(recipe) - the single-recipe shape gate
//
// The deliveryspecs.js validatePlatformSpec precedent: the registry gate and
// the tests feed junk through the SAME exported checker. Returns
// { problems, warnings } and NEVER throws (a forbidden key or excessive
// nesting in the recipe tree becomes a fatal problem, not an exception).
// problems = fatal shape violations; warnings = non-fatal diagnostics
// (unknown keys - the feedback.js "unknown key ignored" precedent).
// ===========================================================================

const CARD_STEP_KEYS = ['kind', 'titleKey', 'subtitleKey', 'styleId', 'layout', 'start', 'duration', 'fadeIn', 'fadeOut', 'confetti', 'handleKey'];
const CAPTION_STEP_KEYS = ['kind', 'textKey', 'start', 'end'];
const MARKER_STEP_KEYS = ['kind', 'time', 'labelKey'];
const NAME_STEP_KEYS = ['kind', 'nameKey'];
const PRESET_STEP_KEYS = ['kind', 'presetId'];
const RECIPE_KEYS = ['id', 'labelKey', 'blurbKey', 'aspect', 'steps'];
const KIND_STEP_KEYS = {
  preset: PRESET_STEP_KEYS,
  card: CARD_STEP_KEYS,
  caption: CAPTION_STEP_KEYS,
  marker: MARKER_STEP_KEYS,
  name: NAME_STEP_KEYS
};

function checkFiniteTime(value, what, max, problems) {
  const n = toNum(value);
  if (!Number.isFinite(n) || n < 0 || n > max) {
    problems.push(`${what} ${show(value)} is outside [0, ${max}]`);
    return null;
  }
  return n;
}

export function validateGalleryRecipe(recipe) {
  const problems = [];
  const warnings = [];
  if (!isObj(recipe)) {
    return { problems: ['recipe is not an object'], warnings };
  }
  try {
    assertSafe(recipe, 'recipe');
  } catch (e) {
    return { problems: [e && e.message ? e.message : String(e)], warnings };
  }
  for (const key of Object.keys(recipe)) {
    if (!RECIPE_KEYS.includes(key)) warnings.push(`unknown key "${key}" ignored`);
  }
  // id
  if (typeof recipe.id !== 'string' || !RECIPE_ID_RE.test(recipe.id)) {
    problems.push(`id "${show(recipe.id)}" is not a lowercase slug`);
  }
  // label/blurb keys: strict per-recipe catalog shape
  if (typeof recipe.labelKey !== 'string' || !LABEL_KEY_RE.test(recipe.labelKey)) {
    problems.push(`labelKey "${show(recipe.labelKey)}" is not a gallery.label.* catalog key`);
  }
  if (typeof recipe.blurbKey !== 'string' || !BLURB_KEY_RE.test(recipe.blurbKey)) {
    problems.push(`blurbKey "${show(recipe.blurbKey)}" is not a gallery.blurb.* catalog key`);
  }
  // aspect
  if (!GALLERY_ASPECTS.includes(recipe.aspect)) {
    problems.push(`aspect "${show(recipe.aspect)}" is not one of ${GALLERY_ASPECTS.join('|')}`);
  }
  // steps
  if (!Array.isArray(recipe.steps) || recipe.steps.length < 1) {
    problems.push('steps must be a non-empty array');
    return { problems, warnings };
  }
  if (recipe.steps.length > GALLERY_LIMITS.maxStepsPerRecipe) {
    problems.push(`too many steps (${recipe.steps.length} > ${GALLERY_LIMITS.maxStepsPerRecipe})`);
  }
  const aspectFormat = GALLERY_ASPECT_FORMATS[recipe.aspect] || null;
  const counts = { preset: 0, card: 0, caption: 0, marker: 0, name: 0 };
  recipe.steps.forEach((step, i) => {
    const at = `step ${i}`;
    if (!isObj(step)) {
      problems.push(`${at} is not an object`);
      return;
    }
    if (!GALLERY_STEP_KINDS.includes(step.kind)) {
      problems.push(`${at} kind "${show(step.kind)}" is not one of ${GALLERY_STEP_KINDS.join('|')}`);
      return;
    }
    counts[step.kind] += 1;
    const known = KIND_STEP_KEYS[step.kind];
    for (const key of Object.keys(step)) {
      if (!known.includes(key)) warnings.push(`${at} (${step.kind}): unknown key "${key}" ignored`);
    }
    if (step.kind === 'preset') {
      if (!PROJECT_FORMAT_IDS.includes(step.presetId)) {
        problems.push(`${at} presetId "${show(step.presetId)}" is not a project format id`);
      } else if (aspectFormat && step.presetId !== aspectFormat.presetId) {
        problems.push(`${at} presetId "${step.presetId}" does not match aspect "${recipe.aspect}" (expected "${aspectFormat.presetId}")`);
      }
      return;
    }
    if (step.kind === 'card') {
      checkKey(step.titleKey, GALLERY_KEY_RE, `${at} titleKey`, problems);
      if (step.subtitleKey !== undefined) checkKey(step.subtitleKey, GALLERY_KEY_RE, `${at} subtitleKey`, problems);
      if (step.handleKey !== undefined) checkKey(step.handleKey, GALLERY_KEY_RE, `${at} handleKey`, problems);
      if (!CARD_STYLE_IDS.includes(step.styleId)) {
        problems.push(`${at} styleId "${show(step.styleId)}" is not a card style id`);
      }
      if (!CARD_LAYOUTS.includes(step.layout)) {
        problems.push(`${at} layout "${show(step.layout)}" is not a card layout`);
      }
      const start = checkFiniteTime(step.start, `${at} start`, GALLERY_LIMITS.maxTimeline, problems);
      const dur = toNum(step.duration);
      if (!Number.isFinite(dur) || dur <= 0 || dur > GALLERY_LIMITS.maxClipDuration) {
        problems.push(`${at} duration ${show(step.duration)} is outside (0, ${GALLERY_LIMITS.maxClipDuration}]`);
      }
      for (const fadeKey of ['fadeIn', 'fadeOut']) {
        if (step[fadeKey] === undefined) continue;
        const f = toNum(step[fadeKey]);
        if (!Number.isFinite(f) || f < 0 || (Number.isFinite(dur) && f > dur)) {
          problems.push(`${at} ${fadeKey} ${show(step[fadeKey])} is invalid (0..duration)`);
        }
      }
      if (step.confetti !== undefined) {
        const ok = step.confetti === 'low' || step.confetti === 'normal' || step.confetti === 'high'
          || (Number.isFinite(toNum(step.confetti)) && Math.abs(toNum(step.confetti)) <= GALLERY_LIMITS.confettiMax);
        if (!ok) problems.push(`${at} confetti "${show(step.confetti)}" is not low|normal|high or a 0..${GALLERY_LIMITS.confettiMax} number`);
      }
      return;
    }
    if (step.kind === 'caption') {
      checkKey(step.textKey, GALLERY_KEY_RE, `${at} textKey`, problems);
      const start = checkFiniteTime(step.start, `${at} start`, GALLERY_LIMITS.maxTimeline, problems);
      const end = checkFiniteTime(step.end, `${at} end`, GALLERY_LIMITS.maxTimeline, problems);
      if (start !== null && end !== null && !(end > start)) {
        problems.push(`${at} end ${end} must be after start ${start}`);
      }
      return;
    }
    if (step.kind === 'marker') {
      checkFiniteTime(step.time, `${at} time`, GALLERY_LIMITS.maxTimeline, problems);
      checkKey(step.labelKey, GALLERY_KEY_RE, `${at} labelKey`, problems);
      return;
    }
    if (step.kind === 'name') {
      checkKey(step.nameKey, GALLERY_KEY_RE, `${at} nameKey`, problems);
    }
  });
  // per-kind caps + the preset-first execution rule (the project frame must
  // exist before any step places content on it).
  if (counts.preset > 1) problems.push(`more than one preset step (${counts.preset})`);
  const firstStep = recipe.steps[0];
  if (counts.preset === 1 && (!isObj(firstStep) || firstStep.kind !== 'preset')) {
    problems.push('the preset step must be the first step (the project frame is established first)');
  }
  if (counts.card > GALLERY_LIMITS.maxCardsPerRecipe) problems.push(`too many card steps (${counts.card} > ${GALLERY_LIMITS.maxCardsPerRecipe})`);
  if (counts.caption > GALLERY_LIMITS.maxCaptionsPerRecipe) problems.push(`too many caption steps (${counts.caption} > ${GALLERY_LIMITS.maxCaptionsPerRecipe})`);
  if (counts.marker > GALLERY_LIMITS.maxMarkersPerRecipe) problems.push(`too many marker steps (${counts.marker} > ${GALLERY_LIMITS.maxMarkersPerRecipe})`);
  return { problems, warnings };
}

// ===========================================================================
// validateGalleryRecipes() - the registry gate
//
// Returns { ok, problems, warnings }; ok is true only with zero problems.
// Checks: exactly the five roadmap starters, unique ids/label/blurb keys,
// every recipe through validateGalleryRecipe (the same checker the tests
// feed junk through), aggregated diagnostics.
// ===========================================================================

const EXPECTED_RECIPE_IDS = ['podcast-intro', 'reels-promo', 'tutorial-intro', 'shorts-montage', 'product-showcase'];

export function validateGalleryRecipes() {
  const problems = [];
  const warnings = [];
  if (!Array.isArray(GALLERY_RECIPES) || GALLERY_RECIPES.length !== EXPECTED_RECIPE_IDS.length) {
    problems.push(`the registry holds ${Array.isArray(GALLERY_RECIPES) ? GALLERY_RECIPES.length : show(GALLERY_RECIPES)} recipes; expected ${EXPECTED_RECIPE_IDS.length}`);
  } else {
    const ids = GALLERY_RECIPES.map((r) => (isObj(r) ? r.id : null));
    for (const expected of EXPECTED_RECIPE_IDS) {
      if (!ids.includes(expected)) problems.push(`recipe "${expected}" is missing from the registry`);
    }
    for (const id of ids) {
      if (!EXPECTED_RECIPE_IDS.includes(id)) problems.push(`unexpected recipe id "${show(id)}" in the registry`);
    }
    if (new Set(ids).size !== ids.length) problems.push('duplicate recipe ids in the registry');
  }
  const seenLabelKeys = new Set();
  const seenBlurbKeys = new Set();
  for (const recipe of Array.isArray(GALLERY_RECIPES) ? GALLERY_RECIPES : []) {
    const tag = isObj(recipe) && typeof recipe.id === 'string' ? `recipe "${recipe.id}"` : 'recipe';
    if (isObj(recipe)) {
      if (typeof recipe.labelKey === 'string') {
        if (seenLabelKeys.has(recipe.labelKey)) problems.push(`${tag}: duplicate labelKey "${recipe.labelKey}"`);
        seenLabelKeys.add(recipe.labelKey);
      }
      if (typeof recipe.blurbKey === 'string') {
        if (seenBlurbKeys.has(recipe.blurbKey)) problems.push(`${tag}: duplicate blurbKey "${recipe.blurbKey}"`);
        seenBlurbKeys.add(recipe.blurbKey);
      }
    }
    const res = validateGalleryRecipe(recipe);
    for (const p of res.problems) problems.push(`${tag}: ${p}`);
    for (const w of res.warnings) warnings.push(`${tag}: ${w}`);
  }
  return { ok: problems.length === 0, problems, warnings };
}

// ===========================================================================
// buildGalleryPlan(recipeId, opts = {}) - the plan the GUI executes
//
// Returns a deep-frozen { recipe, steps, expected } plan, or null for an
// unknown/junk recipeId. Warnings ride the optional opts.warn channel (the
// house opts.warn pattern); a junk opts (forbidden keys, excessive depth,
// non-function warn) degrades to no channel and never throws. The plan is a
// pure function of the recipeId: same id -> deep-equal plan, always.
//
// expected = the shape the tests validate against the simulated project:
//   clips - timeline clips the plan produces (one per card step: every card
//           step places exactly one clip through insertCard)
//   cues  - subtitle cues (one per caption step)
//   cards - generated cards (one drawCard/saveCard/import per card step;
//           equal to clips under the current KINDS, tracked separately
//           because the GUI's media-generation and timeline concerns differ)
//   nameKey - the name step's catalog key (null when a recipe carries none)
//   aspect  - the recipe aspect ('shorts' | 'landscape')
// ===========================================================================

export function buildGalleryPlan(recipeId, opts = {}) {
  const channel = readWarnChannel(opts);
  const warn = (msg) => { if (channel) channel(msg); };
  if (typeof recipeId !== 'string') {
    warn(`gallery recipe id ${show(recipeId)} is not a string`);
    return null;
  }
  const id = recipeId.trim();
  if (!id) {
    warn('gallery recipe id is empty');
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(id)) {
    warn(`gallery recipe id contains control characters`);
    return null;
  }
  const recipe = GALLERY_RECIPES.find((r) => r.id === id);
  if (!recipe) {
    warn(`unknown gallery recipe id "${id}"`);
    return null;
  }
  // Belt-and-braces: the frozen registry is curated, but a plan never rides
  // a recipe that fails the shape gate (registry drift degrades to null).
  const gate = validateGalleryRecipe(recipe);
  if (gate.problems.length) {
    for (const p of gate.problems) warn(`recipe "${id}" failed the shape gate: ${p}`);
    return null;
  }
  let clips = 0;
  let cues = 0;
  let cards = 0;
  let nameKey = null;
  for (const step of recipe.steps) {
    if (step.kind === 'card') { clips += 1; cards += 1; }
    else if (step.kind === 'caption') cues += 1;
    else if (step.kind === 'name' && nameKey === null) nameKey = step.nameKey;
  }
  return deepFreeze({
    recipe,
    steps: recipe.steps,
    expected: { clips, cues, cards, nameKey, aspect: recipe.aspect }
  });
}