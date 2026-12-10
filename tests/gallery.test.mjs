// tests/gallery.test.mjs - Sprint 117-A sample-gallery engine: the registry
// gate (the five curated recipes pass), the kind-registry coverage (every
// step kind maps 1:1 onto a documented loadSampleProject primitive, the
// hardcoded vocabularies match presets.js/cards.js), determinism (two plan
// builds deep-equal), purity (frozen registry/outputs, no mutation, no
// pollution), junk tolerance (unknown ids, forbidden keys, excessive depth -
// degrades with warnings, never throws), and the EXPECTED-SHAPE PROOF: every
// recipe is executed through the REAL store write primitives (newProject /
// addMediaInfo + insertCard / addSubtitleCue / addMarker / setProjectName -
// the same APIs the S119 GUI rides; the generated-card media record is the
// one fabricated piece, standing in for the probe result importMedia writes)
// and the result must pass renderer/js/validate.js normalizeProject with
// zero fatal problems and zero dropped/warning repairs. The card steps also
// prove their drawCard spec against the real cards.js contract (CARD_STYLES
// lookup + the pure layout geometry helpers - drawCard itself needs a canvas).
// The legacy single-sample flow in app.js is pinned untouched.
// Hermetic: no DOM, no ffmpeg, no file side effects.
//
// node:test TRAP GUARD: every test() call below is the TWO-argument form
// test(name, fn) - never test(name, opts, fn) (four args pass vacuously).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { core, ROOT } from './helpers.mjs';

const g = await core('gallery');
const presets = await core('presets');
const cards = await core('cards');
const S = await core('store');
const V = await core('validate');

const FIVE_IDS = ['podcast-intro', 'reels-promo', 'tutorial-intro', 'shorts-montage', 'product-showcase'];

// ---------------------------------------------------------------- registry

test('GALLERY_RECIPES holds exactly the five roadmap starters', () => {
  assert.deepEqual([...g.GALLERY_RECIPE_IDS].sort(), [...FIVE_IDS].sort());
  assert.deepEqual(g.GALLERY_RECIPES.map((r) => r.id).sort(), [...FIVE_IDS].sort());
  for (const recipe of g.GALLERY_RECIPES) {
    assert.ok(FIVE_IDS.includes(recipe.id), `unexpected recipe ${recipe.id}`);
  }
});

test('every recipe carries the frozen recipe shape + the curation pins', () => {
  for (const recipe of g.GALLERY_RECIPES) {
    assert.deepEqual(Object.keys(recipe).sort(), ['aspect', 'blurbKey', 'id', 'labelKey', 'steps']);
    assert.equal(recipe.labelKey, `gallery.label.${recipe.id}`);
    assert.equal(recipe.blurbKey, `gallery.blurb.${recipe.id}`);
    assert.ok(g.GALLERY_ASPECTS.includes(recipe.aspect), `${recipe.id}: aspect ${recipe.aspect}`);
    assert.ok(Array.isArray(recipe.steps) && recipe.steps.length >= 1);
    // the curation stance: the preset step opens every recipe (the project
    // frame is established first) and the name step closes it
    assert.equal(recipe.steps[0].kind, 'preset', `${recipe.id}: first step must be the preset`);
    assert.equal(recipe.steps[recipe.steps.length - 1].kind, 'name', `${recipe.id}: last step must be the name`);
  }
});

test('the registry is deeply frozen and mutation attempts throw', () => {
  assert.equal(Object.isFrozen(g.GALLERY_RECIPES), true);
  assert.equal(Object.isFrozen(g.GALLERY_RECIPE_IDS), true);
  assert.equal(Object.isFrozen(g.GALLERY_STEP_KINDS), true);
  assert.equal(Object.isFrozen(g.GALLERY_KIND_PRIMITIVES), true);
  assert.equal(Object.isFrozen(g.GALLERY_ASPECTS), true);
  assert.equal(Object.isFrozen(g.GALLERY_ASPECT_FORMATS), true);
  assert.equal(Object.isFrozen(g.GALLERY_LIMITS), true);
  assert.equal(Object.isFrozen(g.CARD_STYLE_IDS), true);
  assert.equal(Object.isFrozen(g.CARD_LAYOUTS), true);
  assert.equal(Object.isFrozen(g.PROJECT_FORMAT_IDS), true);
  for (const recipe of g.GALLERY_RECIPES) {
    assert.equal(Object.isFrozen(recipe), true);
    assert.equal(Object.isFrozen(recipe.steps), true);
    for (const step of recipe.steps) assert.equal(Object.isFrozen(step), true);
  }
  assert.throws(() => { g.GALLERY_RECIPES.push({}); }, TypeError);
  assert.throws(() => { g.GALLERY_RECIPES[0].steps[0].start = -1; }, TypeError);
  assert.throws(() => { g.GALLERY_STEP_KINDS.push('beat'); }, TypeError);
  assert.throws(() => { g.GALLERY_KIND_PRIMITIVES.beat = 'x'; }, TypeError);
});

test('gallery.js is pure ESM with zero imports (dependency-free stance)', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'gallery.js'), 'utf8');
  // strip comments so documentation mentions of GUI primitives cannot trip
  // the code-level stance check
  const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  assert.equal(/(^|\n)\s*import[\s{*'"]/.test(code), false, 'gallery.js must not import anything');
  assert.equal(code.includes('require('), false);
  assert.equal(code.includes('node:'), false);
  assert.equal(/\bdocument\b/.test(code), false);
  assert.equal(/\bwindow\b/.test(code), false);
  assert.equal(/\bnavigator\b/.test(code), false);
  assert.equal(code.includes('loadSampleProject'), false, 'the engine never calls the GUI flow');
});

// ------------------------------------------------------------- shape gate

test('validateGalleryRecipes passes the five curated recipes', () => {
  const res = g.validateGalleryRecipes();
  assert.equal(res.ok, true);
  assert.deepEqual(res.problems, []);
  assert.deepEqual(res.warnings, []);
});

test('validateGalleryRecipe catches junk without throwing', () => {
  const baseline = JSON.parse(JSON.stringify(g.GALLERY_RECIPES.find((r) => r.id === 'reels-promo')));
  // sanity: the baseline passes clean through the same checker
  assert.deepEqual(g.validateGalleryRecipe(baseline), { problems: [], warnings: [] });
  const mutate = (fn) => {
    const r = JSON.parse(JSON.stringify(baseline));
    fn(r);
    return r;
  };
  const cases = [
    ['non-object', null],
    ['number', 42],
    ['empty object', {}],
    ['unknown step kind (the dropped beat kind)', mutate((r) => { r.steps[1] = { kind: 'beat', time: 1 }; })],
    ['aspect outside the gallery vocabulary', mutate((r) => { r.aspect = 'portrait'; })],
    ['unknown styleId', mutate((r) => { r.steps[1].styleId = 'neon'; })],
    ['unknown layout', mutate((r) => { r.steps[1].layout = 'wobble'; })],
    ['zero duration', mutate((r) => { r.steps[1].duration = 0; })],
    ['negative duration', mutate((r) => { r.steps[1].duration = -2; })],
    ['absurd duration', mutate((r) => { r.steps[1].duration = 1e9; })],
    ['fade beyond the clip duration', mutate((r) => { r.steps[1].fadeIn = 9; })],
    ['non-key title', mutate((r) => { r.steps[1].titleKey = 'Hello world'; })],
    ['bad confetti value', mutate((r) => { r.steps[1].confetti = 'lots'; })],
    ['caption end before start', mutate((r) => { r.steps.push({ kind: 'caption', textKey: 'gallery.caption.x.line', start: 5, end: 2 }); })],
    ['negative caption start', mutate((r) => { r.steps.push({ kind: 'caption', textKey: 'gallery.caption.x.line', start: -1, end: 2 }); })],
    ['negative marker time', mutate((r) => { r.steps.push({ kind: 'marker', time: -1, labelKey: 'gallery.marker.x.hook' }); })],
    ['foreign preset id', mutate((r) => { r.steps[0].presetId = 'tiktok'; })],
    ['preset/aspect mismatch', mutate((r) => { r.steps[0].presetId = 'youtube'; })],
    ['two preset steps', mutate((r) => { r.steps.splice(1, 0, { kind: 'preset', presetId: 'shorts' }); })],
    ['preset not first', mutate((r) => { const [p] = r.steps.splice(0, 1); r.steps.push(p); })],
    ['bad labelKey shape', mutate((r) => { r.labelKey = 'Gallery.Label.x'; })],
    ['bad blurbKey shape', mutate((r) => { r.blurbKey = 'blurb.x'; })],
    ['empty steps', mutate((r) => { r.steps = []; })],
    ['steps not an array', mutate((r) => { r.steps = 'nope'; })],
    ['too many steps', mutate((r) => { r.steps = Array.from({ length: 65 }, () => ({ kind: 'name', nameKey: 'gallery.name.x' })); })],
    // forbidden keys + excessive nesting: the hardened-schema refusals
    ['forbidden key in a step', JSON.parse('{"id":"x","labelKey":"gallery.label.x","blurbKey":"gallery.blurb.x","aspect":"shorts","steps":[{"kind":"preset","presetId":"shorts"},{"__proto__":{"polluted":true}}]}')],
    ['excessive nesting', mutate((r) => {
      let deep = { kind: 'name', nameKey: 'gallery.name.x' };
      for (let i = 0; i < 40; i++) deep = { wrap: deep };
      r.steps.push(deep);
    })]
  ];
  for (const [what, junk] of cases) {
    const res = g.validateGalleryRecipe(junk); // must never throw
    assert.ok(Array.isArray(res.problems) && res.problems.length >= 1, `${what}: expected at least one problem`);
    assert.ok(Array.isArray(res.warnings));
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('unknown keys ride warnings, not problems', () => {
  const r = JSON.parse(JSON.stringify(g.GALLERY_RECIPES.find((x) => x.id === 'reels-promo')));
  r.steps[1].surprise = true;
  r.surpriseRecipe = true;
  const res = g.validateGalleryRecipe(r);
  assert.deepEqual(res.problems, []);
  assert.ok(res.warnings.length >= 2);
  assert.ok(res.warnings.some((w) => w.includes('surprise')));
});

test('every gallery key is a catalog-shaped string, never English text', () => {
  const KEY_RE = /^gallery\.[a-z0-9]+(?:\.[a-z0-9-]+)+$/;
  for (const recipe of g.GALLERY_RECIPES) {
    assert.match(recipe.labelKey, /^gallery\.label\.[a-z0-9-]+$/);
    assert.match(recipe.blurbKey, /^gallery\.blurb\.[a-z0-9-]+$/);
    for (const step of recipe.steps) {
      for (const key of ['titleKey', 'subtitleKey', 'handleKey', 'textKey', 'nameKey', 'labelKey']) {
        if (step[key] !== undefined) {
          assert.match(step[key], KEY_RE, `${recipe.id}: ${key} ${step[key]}`);
        }
      }
    }
  }
});

// --------------------------------------------------------- kind registry

test('GALLERY_STEP_KINDS is the frozen vocabulary mapped 1:1 onto primitives', () => {
  assert.deepEqual([...g.GALLERY_STEP_KINDS], ['preset', 'card', 'caption', 'marker', 'name']);
  assert.deepEqual(Object.keys(g.GALLERY_KIND_PRIMITIVES).sort(), [...g.GALLERY_STEP_KINDS].sort());
  // the primitive each kind rides (the loadSampleProject vocabulary)
  const primitiveTokens = {
    preset: ['doNew', 'getPreset'],
    card: ['drawCard', 'saveCard', 'importMedia', 'insertCard'],
    caption: ['addSubtitleCue'],
    marker: ['addMarker'],
    name: ['setProjectName']
  };
  for (const kind of g.GALLERY_STEP_KINDS) {
    const doc = g.GALLERY_KIND_PRIMITIVES[kind];
    assert.equal(typeof doc, 'string');
    for (const token of primitiveTokens[kind]) {
      assert.ok(doc.includes(token), `${kind} must document the ${token} primitive`);
    }
  }
  // the dropped beat kind stays out (no generated-content primitive exists)
  assert.equal(g.GALLERY_STEP_KINDS.includes('beat'), false);
});

test('every recipe step kind is used by at least one recipe (no dead kinds)', () => {
  const used = new Set();
  for (const recipe of g.GALLERY_RECIPES) {
    for (const step of recipe.steps) {
      assert.ok(g.GALLERY_STEP_KINDS.includes(step.kind), `${recipe.id}: unknown kind ${step.kind}`);
      used.add(step.kind);
    }
  }
  for (const kind of g.GALLERY_STEP_KINDS) {
    assert.ok(used.has(kind), `kind ${kind} is unused (dead kind)`);
  }
});

test('the hardcoded vocabularies match the real registries (drift guard)', () => {
  assert.deepEqual([...g.CARD_STYLE_IDS], presets.CARD_STYLES.map((s) => s.id));
  assert.deepEqual([...g.CARD_LAYOUTS], cards.CARD_LAYOUTS);
  assert.deepEqual([...g.PROJECT_FORMAT_IDS], presets.PRESET_IDS);
});

test('aspect formats pin the project preset + the cardDims-derived card size', () => {
  // app.js cardDims() (L17044): long side 1080, ratio from the project frame
  const cardDimsFor = (w, h) => {
    const ratio = w / h;
    return ratio >= 1
      ? { width: 1080, height: Math.round(1080 / ratio) }
      : { width: Math.round(1080 * ratio), height: 1080 };
  };
  assert.deepEqual([...g.GALLERY_ASPECTS], ['shorts', 'landscape']);
  for (const aspect of g.GALLERY_ASPECTS) {
    const fmt = g.GALLERY_ASPECT_FORMATS[aspect];
    const preset = presets.getPreset(fmt.presetId);
    assert.ok(preset, `preset ${fmt.presetId} must exist`);
    assert.deepEqual({ width: fmt.width, height: fmt.height }, cardDimsFor(preset.width, preset.height));
    // validate.js accepts the preset id and the frame round-trips to it
    assert.ok(presets.PRESET_IDS.includes(fmt.presetId));
    assert.equal(presets.presetIdFor(preset.width, preset.height), fmt.presetId);
  }
  // the roadmap vocabulary: shorts is the vertical (9:16) format, landscape the 16:9 one
  const shorts = presets.getPreset(g.GALLERY_ASPECT_FORMATS.shorts.presetId);
  const landscape = presets.getPreset(g.GALLERY_ASPECT_FORMATS.landscape.presetId);
  assert.ok(shorts.height > shorts.width);
  assert.ok(landscape.width > landscape.height);
});

// ------------------------------------------------------- buildGalleryPlan

test('buildGalleryPlan expected shape matches the step inventory', () => {
  for (const recipe of g.GALLERY_RECIPES) {
    const plan = g.buildGalleryPlan(recipe.id);
    const cardCount = recipe.steps.filter((s) => s.kind === 'card').length;
    const cueCount = recipe.steps.filter((s) => s.kind === 'caption').length;
    const nameStep = recipe.steps.find((s) => s.kind === 'name');
    assert.deepEqual(plan.expected, {
      clips: cardCount,
      cues: cueCount,
      cards: cardCount, // every card step places exactly one clip
      nameKey: nameStep ? nameStep.nameKey : null,
      aspect: recipe.aspect
    });
    assert.equal(plan.recipe, recipe, 'the plan carries the frozen registry recipe');
    assert.equal(plan.steps, recipe.steps, 'the plan carries the frozen step list');
    assert.deepEqual(Object.keys(plan).sort(), ['expected', 'recipe', 'steps']);
  }
});

test('two buildGalleryPlan calls are deep-equal (determinism)', () => {
  for (const id of FIVE_IDS) {
    const a = g.buildGalleryPlan(id);
    const b = g.buildGalleryPlan(id);
    assert.deepEqual(a, b);
    assert.equal(JSON.stringify(a), JSON.stringify(b));
  }
});

test('junk recipe ids resolve to null with warnings, never throw', () => {
  const msgs = [];
  const collect = { warn: (m) => msgs.push(m) };
  const junkIds = [
    null, undefined, 42, {}, [], true,
    'nope', 'PODCAST-INTRO', ' podcast-introX ', 'pod\x00cast-intro',
    '__proto__', 'constructor', 'prototype', 'gallery.label.podcast-intro'
  ];
  for (const junk of junkIds) {
    msgs.length = 0;
    const plan = g.buildGalleryPlan(junk, collect);
    assert.equal(plan, null, `junk id ${String(junk)} must not build a plan`);
    assert.ok(msgs.length >= 1, `junk id ${String(junk)} must warn`);
  }
  assert.equal(Object.prototype.polluted, undefined);
  // the trim stance: surrounding whitespace is trimmed, case is not folded
  assert.ok(g.buildGalleryPlan('  podcast-intro  ', collect));
});

test('junk opts degrade without throwing and never pollute', () => {
  // a non-function warn drops the channel; the plan still builds
  assert.ok(g.buildGalleryPlan('reels-promo', { warn: 'nope' }));
  assert.ok(g.buildGalleryPlan('reels-promo', { warn: null }));
  assert.ok(g.buildGalleryPlan('reels-promo', null));
  assert.ok(g.buildGalleryPlan('reels-promo', 42));
  // forbidden keys inside opts: the hardened walk refuses, the channel drops
  const evil = JSON.parse('{"warn":{"__proto__":{"polluted":true},"ok":true}}');
  assert.ok(g.buildGalleryPlan('reels-promo', evil));
  assert.equal({}.polluted, undefined);
  // excessive depth: same refusal, no throw
  let deep = { warn: () => {} };
  for (let i = 0; i < 40; i++) deep = { nest: deep };
  assert.ok(g.buildGalleryPlan('reels-promo', deep));
});

test('buildGalleryPlan never mutates the registry or global state', () => {
  const before = JSON.stringify(g.GALLERY_RECIPES);
  for (const id of FIVE_IDS) {
    g.buildGalleryPlan(id);
    g.buildGalleryPlan(id, { warn: () => {} });
  }
  g.buildGalleryPlan('nope', { warn: () => {} });
  assert.equal(JSON.stringify(g.GALLERY_RECIPES), before);
  assert.equal(Object.prototype.polluted, undefined);
  // frozen outputs: mutation attempts throw
  const plan = g.buildGalleryPlan('podcast-intro');
  assert.throws(() => { plan.expected.clips = 99; }, TypeError);
  assert.throws(() => { plan.steps.push({ kind: 'name' }); }, TypeError);
});

// ---------------------------------------------------- expected-shape proof

test('every card step matches the cards.js drawCard contract', () => {
  // drawCard's documented opts (cards.js JSDoc L348-361) - the spec the GUI
  // builds at runtime; title/subtitle/handle stand in for their t() values
  // with the deterministic catalog-key strings (geometry only).
  const DRAW_CARD_OPTS = new Set(['title', 'subtitle', 'styleId', 'width', 'height', 'sparkles', 'layout', 'handle', 'confetti', 'palette']);
  for (const recipe of g.GALLERY_RECIPES) {
    const fmt = g.GALLERY_ASPECT_FORMATS[recipe.aspect];
    for (const step of recipe.steps) {
      if (step.kind !== 'card') continue;
      const spec = {
        title: step.titleKey, styleId: step.styleId, layout: step.layout,
        width: fmt.width, height: fmt.height
      };
      if (step.subtitleKey !== undefined) spec.subtitle = step.subtitleKey;
      if (step.handleKey !== undefined) spec.handle = step.handleKey;
      if (step.confetti !== undefined) spec.confetti = step.confetti;
      for (const k of Object.keys(spec)) {
        assert.ok(DRAW_CARD_OPTS.has(k), `${recipe.id}: unexpected drawCard opt ${k}`);
      }
      // the style resolves through the REAL CARD_STYLES lookup (no fallback)
      const style = presets.CARD_STYLES.find((s) => s.id === spec.styleId);
      assert.ok(style, `${recipe.id}: styleId ${spec.styleId} missing from CARD_STYLES`);
      assert.ok(cards.CARD_LAYOUTS.includes(spec.layout), `${recipe.id}: layout ${spec.layout}`);
      // the pure layout geometry helpers consume the spec (drawCard itself
      // needs a canvas; classic has no pure geometry helper - drawCard draws
      // it inline, so vocabulary membership IS its contract)
      if (spec.layout === 'intro') {
        const L = cards.introLayout({ title: spec.title, subtitle: spec.subtitle, confetti: spec.confetti }, spec.width, spec.height);
        assert.ok(L.title && L.title.lines.length >= 1, `${recipe.id}: intro title block`);
        if (spec.subtitle) assert.ok(L.subtitle && L.subtitle.lines.length >= 1, `${recipe.id}: intro subtitle block`);
        assert.ok(L.underline, `${recipe.id}: intro underline`);
      } else if (spec.layout === 'hook') {
        const L = cards.hookLayout({ title: spec.title, confetti: spec.confetti }, spec.width, spec.height);
        assert.ok(L.text && L.text.lines.length >= 1, `${recipe.id}: hook text block`);
        assert.ok(L.bar, `${recipe.id}: hook bar`);
      } else if (spec.layout === 'outro') {
        const L = cards.outroLayout({ prompt: spec.title, subtitle: spec.subtitle, handle: spec.handle, confetti: spec.confetti }, spec.width, spec.height);
        assert.ok(L.prompt && L.prompt.lines.length >= 1, `${recipe.id}: outro prompt block`);
        if (spec.handle) assert.ok(L.chip, `${recipe.id}: outro handle chip`);
      }
    }
  }
});

test('every recipe executes through the real store primitives into a project validate.js accepts', () => {
  for (const recipe of g.GALLERY_RECIPES) {
    const plan = g.buildGalleryPlan(recipe.id);
    const fmt = g.GALLERY_ASPECT_FORMATS[recipe.aspect];
    // 1. the preset step: the REAL doNew primitive (store.newProject)
    S.newProject(fmt.presetId);
    assert.equal(S.state.project.preset, fmt.presetId);
    assert.equal(S.state.project.width, presets.getPreset(fmt.presetId).width);
    assert.equal(S.state.project.height, presets.getPreset(fmt.presetId).height);
    // 2. the card steps: the generated-card media record (the ONE fabricated
    // piece - standing in for the probe result importMedia writes for the
    // saveCard PNGs) + the REAL insertCard placement
    let cardIndex = 0;
    let prevCard = null;
    for (const step of recipe.steps) {
      if (step.kind !== 'card') continue;
      const media = S.addMediaInfo({
        path: `C:/Users/novacut-test/cards/${recipe.id}-${cardIndex}.png`,
        name: `${recipe.id}-${cardIndex}.png`,
        kind: 'image',
        duration: 30, // stands in for the generated-PNG probe duration
        width: fmt.width, height: fmt.height, fps: 30,
        hasVideo: true, hasAudio: false
      });
      const clip = S.insertCard(media.id, step.start, step.duration, {
        fadeIn: step.fadeIn !== undefined ? step.fadeIn : 0,
        fadeOut: step.fadeOut !== undefined ? step.fadeOut : 0
      });
      assert.ok(clip, `${recipe.id}: insertCard returned null for card ${cardIndex}`);
      assert.equal(clip.duration, Math.max(0.5, step.duration));
      assert.equal(clip.fadeIn, Math.max(0, step.fadeIn || 0));
      assert.equal(clip.fadeOut, Math.max(0, step.fadeOut || 0));
      // the curated data places cards contiguously (no transitions needed)
      // and every fade fits inside its clip
      if (prevCard !== null) {
        assert.ok(
          Math.abs(step.start - (prevCard.start + prevCard.duration)) < 1e-9,
          `${recipe.id}: card ${cardIndex} is not contiguous with the previous card`
        );
      }
      assert.ok((step.fadeIn || 0) <= step.duration && (step.fadeOut || 0) <= step.duration,
        `${recipe.id}: card ${cardIndex} fade exceeds its duration`);
      prevCard = clip;
      cardIndex += 1;
    }
    assert.equal(cardIndex, plan.expected.cards);
    // 3. the caption steps: the REAL addSubtitleCue primitive
    for (const step of recipe.steps) {
      if (step.kind === 'caption') {
        S.addSubtitleCue({ start: step.start, end: step.end, text: step.textKey });
      }
    }
    // 4. the marker steps: the REAL addMarker primitive
    for (const step of recipe.steps) {
      if (step.kind === 'marker') S.addMarker(step.time, step.labelKey);
    }
    // 5. the name step: the REAL setProjectName primitive
    const nameStep = recipe.steps.find((s) => s.kind === 'name');
    if (nameStep) {
      assert.equal(S.setProjectName(nameStep.nameKey), true);
      assert.equal(S.state.project.name, nameStep.nameKey);
    }
    // 6. the expected-shape proof: the executed project passes validate.js
    const project = S.state.project;
    const normalized = V.normalizeProject(project); // must not throw
    const result = V.validateProject(project);
    assert.equal(result.valid, true, `${recipe.id}: ${result.errors.join('; ')}`);
    assert.deepEqual(result.errors, [], `${recipe.id}: fatal problems`);
    assert.deepEqual(normalized.warnings, [], `${recipe.id}: unexpected normalization warnings`);
    const clipCount = normalized.tracks.reduce((n, t) => n + t.clips.length, 0);
    assert.equal(clipCount, plan.expected.clips, `${recipe.id}: clip count`);
    assert.equal(normalized.subtitles.length, plan.expected.cues, `${recipe.id}: cue count`);
    assert.equal(normalized.media.length, plan.expected.cards, `${recipe.id}: card count`);
    assert.equal(normalized.name, plan.expected.nameKey, `${recipe.id}: name`);
    assert.equal(normalized.preset, fmt.presetId, `${recipe.id}: preset`);
    // the project frame is the preset frame; the CARD dims (fmt.width/height)
    // ride the generated-card media records, not the project
    const frame = presets.getPreset(fmt.presetId);
    assert.equal(normalized.width, frame.width, `${recipe.id}: width`);
    assert.equal(normalized.height, frame.height, `${recipe.id}: height`);
    for (const m of normalized.media) {
      assert.equal(m.width, fmt.width, `${recipe.id}: card media width`);
      assert.equal(m.height, fmt.height, `${recipe.id}: card media height`);
    }
    // marker count rides the steps (the expected shape pins five fields)
    const markerSteps = recipe.steps.filter((s) => s.kind === 'marker').length;
    assert.equal(normalized.markers.length, markerSteps, `${recipe.id}: marker count`);
  }
});

// ------------------------------------------------------ legacy-sample pin

test('the legacy single-sample flow in app.js is untouched', () => {
  const appSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'app.js'), 'utf8');
  // the S20A/S41/S48 sample pipeline still stands exactly as documented
  assert.ok(appSrc.includes('async function loadSampleProject()'));
  assert.ok(appSrc.includes("if (!doNew(getPreset('shorts'))) return;"));
  assert.ok(appSrc.includes('insertCard(m1.id, 0, 3.2, { fadeIn: 0.25, fadeOut: 0.25 });'));
  assert.ok(appSrc.includes("addSubtitleCue({ start: 0.4, end: 5.8, text: t('sample.caption') });"));
  assert.ok(appSrc.includes("setProjectName(t('sample.name'));"));
});