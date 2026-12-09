// recipes.js - automation recipes for NovaCut Studio (Sprint 16).
// A recipe is a declarative, replayable edit workflow (.ncrecipe JSON) so power
// users AND AI agents can save and repeat workflows - NovaCut's answer to
// CapCut EditPilot, built on the existing CLI contract:
//
//   { format: 'novacut-recipe', version: 1,
//     name: string, description?: string,
//     steps: [ { op: string, args: object }, ... ] }
//
// Pure ESM: no DOM, no node: imports (only ./util.js, ./presets.js,
// ./validate.js and ./covers.js - all dependency-free themselves). The
// executor is host-injected: executeRecipe(projectApi, recipe) calls projectApi.run(op,
// args) once per step; the CLI maps ops onto its existing command handlers, so
// a recipe step behaves exactly like running the matching command by hand.
//
// validateRecipe(input) -> { valid, errors, warnings } (never throws), hardened
// like validate.js: forbidden __proto__/constructor/prototype keys are refused
// anywhere in the tree, nesting is depth-capped, and every op arg is type- and
// range-checked against the CLI flag contract it mirrors.

import { TRANSITION_LIST, FIT_IDS } from './util.js';
import { PRESET_IDS, CAPTION_STYLE_IDS, BRAND_PALETTE_IDS } from './presets.js';
import { MAX_TIME, BRAND_CORNERS, VOICE_PRESETS, CAPTION_ANIMATIONS } from './validate.js';
// Sprint 25: the cover-generate op validates against the Cover Studio engine's
// real catalogues (covers.js is pure ESM and dependency-free like the others).
import { COVER_TEMPLATE_IDS, COVER_SIZE_IDS } from './covers.js';

export const RECIPE_FORMAT = 'novacut-recipe';
export const RECIPE_VERSION = 1;

// Hard caps (untrusted input): steps, name, description, per-step file lists.
export const RECIPE_LIMITS = {
  steps: 500,
  name: 120,
  description: 500,
  filesPerStep: 500,
  text: 4096
};

// v1 placeholder ops: they validate and "run" (warning + skipped result) so
// recipes written against upcoming versions stay replayable today.
export const NOOP_OPS = ['template-insert', 'scenes-info'];

// ---------------------------------------------------------------------------
// schema
// ---------------------------------------------------------------------------
// const FORBIDDEN_KEYS is defined in the validation section below.
const MAX_DEPTH = 32;
const HEX_COLOR = /^#?[0-9a-fA-F]{3}$|^#?[0-9a-fA-F]{6}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Arg spec fields: type ('string'|'number'|'integer'|'boolean'|'string[]'),
// min/max (inclusive), exclusiveMin (value must be > min), enum, pattern,
// maxLen/minItems/maxItems, nonEmpty (strings), doc.
const OP_SPECS = {
  preset: {
    doc: 'Set the project frame by preset id or explicit width/height/fps.',
    args: {
      name: { type: 'string', enum: PRESET_IDS, doc: `preset id (${PRESET_IDS.join('|')})` },
      width: { type: 'integer', min: 2, max: 16384, doc: 'frame width px' },
      height: { type: 'integer', min: 2, max: 16384, doc: 'frame height px' },
      fps: { type: 'number', min: 1, max: 240, doc: 'frames per second' }
    },
    requireAny: ['name', 'width', 'height', 'fps']
  },
  import: {
    doc: 'Add media files to the project library (comma-joined on the CLI).',
    args: {
      files: { type: 'string[]', minItems: 1, maxItems: RECIPE_LIMITS.filesPerStep, maxLen: RECIPE_LIMITS.text, doc: 'file paths to import' }
    },
    require: ['files']
  },
  add: {
    doc: 'Add a clip from the media library to a track.',
    args: {
      media: { type: 'string', doc: 'media name or id' },
      at: { type: 'number', min: 0, max: MAX_TIME, doc: 'timeline start (s)' },
      track: { type: 'string', doc: 'track id, name or kind (video|audio)' }
    },
    require: ['media', 'at']
  },
  split: {
    doc: 'Split a clip at a timeline time.',
    args: {
      clip: { type: 'string', doc: 'clip id' },
      at: { type: 'number', min: 0, max: MAX_TIME, doc: 'split time (s), strictly inside the clip' }
    },
    require: ['clip', 'at']
  },
  trim: {
    doc: 'Trim a clip to a start..end timeline range.',
    args: {
      clip: { type: 'string', doc: 'clip id' },
      start: { type: 'number', min: 0, max: MAX_TIME, doc: 'new timeline start (s)' },
      end: { type: 'number', min: 0, max: MAX_TIME, doc: 'new timeline end (s), must be after start' }
    },
    require: ['clip', 'start', 'end'],
    cross: (a) => (a.end <= a.start ? `trim: end (${a.end}) must be after start (${a.start})` : null)
  },
  move: {
    doc: 'Move a clip to a new timeline position (and optionally track).',
    args: {
      clip: { type: 'string', doc: 'clip id' },
      to: { type: 'number', min: 0, max: MAX_TIME, doc: 'new timeline start (s)' },
      track: { type: 'string', doc: 'target track id, name or kind' }
    },
    require: ['clip', 'to']
  },
  props: {
    doc: 'Set clip properties. clip targets one clip; scope:"all" fans the same patch out to every clip on every (unlocked) track, optionally filtered by track. Recipe-only extension: fit (per-clip fit mode) has no CLI props flag yet.',
    args: {
      clip: { type: 'string', doc: 'clip id (required unless scope:"all")' },
      scope: { type: 'string', enum: ['all'], doc: '"all" = every clip on the target track(s)' },
      track: { type: 'string', doc: 'with scope:"all": track id, name or kind' },
      fit: { type: 'string', enum: FIT_IDS, doc: `fit mode (${FIT_IDS.join('|')})` },
      speed: { type: 'number', min: 0, exclusiveMin: true, doc: 'playback speed (> 0)' },
      volume: { type: 'number', doc: 'clip volume' },
      opacity: { type: 'number', doc: 'clip opacity' },
      'fade-in': { type: 'number', min: 0, doc: 'fade-in seconds' },
      'fade-out': { type: 'number', min: 0, doc: 'fade-out seconds' },
      scale: { type: 'number', doc: 'transform scale' },
      rotation: { type: 'number', doc: 'transform rotation (deg)' },
      x: { type: 'number', doc: 'transform x' },
      y: { type: 'number', doc: 'transform y' },
      muted: { type: 'boolean', doc: 'mute the clip' },
      title: { type: 'string', nonEmpty: false, maxLen: RECIPE_LIMITS.text, doc: 'title text' },
      'title-on': { type: 'boolean', doc: 'show the title' },
      'title-size': { type: 'number', min: 1, max: 1000, doc: 'title font size' },
      'chroma-on': { type: 'boolean', doc: 'enable chroma key' },
      'chroma-color': { type: 'string', pattern: HEX_COLOR, doc: 'chroma color #RRGGBB' },
      'chroma-similarity': { type: 'number', min: 0, max: 1, doc: 'chroma similarity 0..1' },
      'chroma-blend': { type: 'number', min: 0, max: 1, doc: 'chroma blend 0..1' },
      'chroma-bg-media': { type: 'string', doc: 'chroma background image name/id or "none"' },
      'chroma-bg-color': { type: 'string', pattern: HEX_COLOR, doc: 'chroma background color #RRGGBB' }
    },
    requireAny: ['fit', 'speed', 'volume', 'opacity', 'fade-in', 'fade-out', 'scale', 'rotation', 'x', 'y',
      'muted', 'title', 'title-on', 'title-size', 'chroma-on', 'chroma-color', 'chroma-similarity',
      'chroma-blend', 'chroma-bg-media', 'chroma-bg-color'],
    cross: (a) => {
      if (a.scope === 'all' && a.clip !== undefined) return 'props: scope "all" cannot be combined with clip';
      if (a.scope === undefined && a.clip === undefined) return 'props: clip is required unless scope is "all"';
      return null;
    }
  },
  transition: {
    doc: 'Apply an outgoing transition to a clip (needs a following clip).',
    args: {
      clip: { type: 'string', doc: 'clip id' },
      type: { type: 'string', enum: TRANSITION_LIST, doc: `transition type (${TRANSITION_LIST.join('|')})` },
      duration: { type: 'number', min: 0, exclusiveMin: true, doc: 'transition seconds (> 0)' }
    },
    require: ['clip', 'type']
  },
  delete: {
    doc: 'Delete a clip.',
    args: { clip: { type: 'string', doc: 'clip id' } },
    require: ['clip']
  },
  'subtitle-add': {
    doc: 'Append one subtitle cue.',
    args: {
      start: { type: 'number', min: 0, max: MAX_TIME, doc: 'cue start (s)' },
      end: { type: 'number', min: 0, max: MAX_TIME, doc: 'cue end (s), must be after start' },
      text: { type: 'string', maxLen: RECIPE_LIMITS.text, doc: 'cue text' }
    },
    require: ['start', 'end', 'text'],
    cross: (a) => (a.end <= a.start ? `subtitle-add: end (${a.end}) must be after start (${a.start})` : null)
  },
  'subtitle-import': {
    doc: 'Import subtitle cues from an .srt/.vtt/.ass file on disk.',
    args: { file: { type: 'string', doc: 'subtitle file path' } },
    require: ['file']
  },
  'subtitle-style': {
    doc: 'Recipe-only op (the GUI caption-style panel): set the project subtitle style. A known style id also applies that style\'s patch fields, like the GUI does.',
    args: {
      style: { type: 'string', enum: CAPTION_STYLE_IDS, doc: `caption style id (${CAPTION_STYLE_IDS.join('|')})` },
      size: { type: 'integer', min: 8, max: 400, doc: 'font size' },
      color: { type: 'string', pattern: HEX_COLOR, doc: 'text color #RRGGBB' },
      bottom: { type: 'number', min: 0, max: 4000, doc: 'bottom margin px' },
      outline: { type: 'boolean', doc: 'text outline' },
      bg: { type: 'boolean', doc: 'background box' },
      'bg-color': { type: 'string', pattern: HEX_COLOR, doc: 'background box color' },
      'bg-opacity': { type: 'number', min: 0, max: 1, doc: 'background box opacity 0..1' },
      animation: { type: 'string', enum: CAPTION_ANIMATIONS, doc: `entrance animation (${CAPTION_ANIMATIONS.join('|')})` },
      uppercase: { type: 'boolean', doc: 'force uppercase text' }
    },
    requireAny: ['style', 'size', 'color', 'bottom', 'outline', 'bg', 'bg-color', 'bg-opacity', 'animation', 'uppercase']
  },
  marker: {
    doc: 'Marker timeline flag: exactly one of add/rename/remove/clear.',
    args: {
      add: { type: 'number', min: 0, max: MAX_TIME, doc: 'marker time (s)' },
      rename: { type: 'string', doc: 'marker id to relabel' },
      remove: { type: 'string', doc: 'marker id to remove' },
      clear: { type: 'boolean', doc: 'true removes every marker' },
      label: { type: 'string', maxLen: 120, doc: 'label (with add/rename only)' }
    },
    cross: (a) => {
      const actions = ['add', 'rename', 'remove', 'clear'].filter(k => a[k] !== undefined);
      if (actions.length !== 1) {
        return actions.length === 0
          ? 'marker: needs exactly one of add/rename/remove/clear'
          : `marker: needs exactly one of add/rename/remove/clear (got ${actions.join('|')})`;
      }
      if (a.clear === false) return 'marker: clear must be true';
      if (a.label !== undefined && actions[0] !== 'add' && actions[0] !== 'rename') {
        return 'marker: label is only valid with add or rename';
      }
      return null;
    }
  },
  brand: {
    doc: 'Brand watermark settings.',
    args: {
      on: { type: 'boolean', doc: 'enable/disable the watermark' },
      media: { type: 'string', doc: 'logo image name/id or "none"' },
      corner: { type: 'string', enum: BRAND_CORNERS, doc: `corner (${BRAND_CORNERS.join('|')})` },
      scale: { type: 'number', min: 0.01, max: 1, doc: 'size relative to the frame' },
      opacity: { type: 'number', min: 0, max: 1, doc: 'opacity 0..1' },
      margin: { type: 'number', min: 0, doc: 'margin px from the corner' }
    },
    requireAny: ['on', 'media', 'corner', 'scale', 'opacity', 'margin']
  },
  mix: {
    doc: 'Audio mix finishing (ducking, loudness, gains, denoise, voice chain).',
    args: {
      ducking: { type: 'boolean', doc: 'auto-duck music under voice' },
      loudnorm: { type: 'boolean', doc: 'loudness normalisation' },
      music: { type: 'number', min: 0, max: 2, doc: 'music gain 0..2' },
      voice: { type: 'number', min: 0, max: 2, doc: 'voice gain 0..2' },
      'noise-remove': { type: 'boolean', doc: 'afftdn denoise per audio track' },
      'voice-preset': { type: 'string', enum: [...VOICE_PRESETS, 'none'], doc: `voice finishing chain (${[...VOICE_PRESETS, 'none'].join('|')})` }
    },
    requireAny: ['ducking', 'loudnorm', 'music', 'voice', 'noise-remove', 'voice-preset']
  },
  autocut: {
    doc: 'Auto Cut: silence detection + ripple cut on the loaded tracks. Needs ffmpeg (exit 3 on tool failure).',
    args: {
      track: { type: 'string', doc: 'limit to one track: id, name or kind' },
      'threshold-db': { type: 'number', doc: 'silence threshold in dB' },
      'min-silence': { type: 'number', min: 0, exclusiveMin: true, doc: 'minimum silence length (s)' },
      pad: { type: 'number', min: 0, doc: 'pad kept around silence (s)' },
      'max-cut': { type: 'number', min: 0, exclusiveMin: true, doc: 'maximum cut length (s)' }
    }
  },
  // ---- Sprint 25 engine ops (filler-clean / shorts-materialize / cover-generate / broll-suggest) ----
  'filler-clean': {
    doc: 'Transcript filler cleanup (transcript-clean command, Sprint 21A engine): build the transcript model from the caption cues, detect filler words and long pauses, and cut them out of the timeline like autocut cuts silences. FFmpeg-free. Needs cues with words (exit 2 otherwise); locked tracks stay untouched.',
    args: {
      fillers: { type: 'string', doc: '"en,zh" language ids or a csv list of literal filler words (default: both built-in lists)' },
      'min-pause': { type: 'number', min: 0, doc: 'flag same-cue silence gaps >= S seconds as pause candidates (default 0.4)' },
      pad: { type: 'number', min: 0, doc: 'seconds of audio kept around each cut (default 0.05)' }
    }
  },
  'shorts-materialize': {
    doc: 'Apply the planned Shorts to the project as new video tracks (shorts --materialize semantics, Sprint 24A pipeline): one track per short named after its suggested title, clips contiguous from 0, 9:16 reframe fit per clip (blur by default when the project aspect differs from 1080x1920). Planning flags mirror the shorts command; a project with no plannable highlights simply creates no tracks.',
    args: {
      count: { type: 'integer', min: 1, max: 64, doc: 'number of shorts to plan (default 3)' },
      'target-sec': { type: 'number', min: 0, exclusiveMin: true, doc: 'target short length in seconds (default 50)' },
      'min-sec': { type: 'number', min: 0, doc: 'minimum short length in seconds (default 15)' },
      'max-sec': { type: 'number', min: 0, exclusiveMin: true, doc: 'maximum short length in seconds (default 90)' },
      fit: { type: 'string', enum: ['blur', 'cover'], doc: 'reframe fit override (default: blur when the aspects differ)' }
    }
  },
  'cover-generate': {
    doc: 'Build a cover plan (covers command, Sprint 14A engine). Covers are DELIVERABLES, not project state: this op validates the options and returns the buildCoverPlan JSON in the step result (data.plan / data.variants); it never writes the project. "variants" (1..5) returns a deterministic A/B variant set instead of one plan.',
    args: {
      template: { type: 'string', enum: COVER_TEMPLATE_IDS, doc: `cover template (${COVER_TEMPLATE_IDS.join('|')})` },
      size: { type: 'string', enum: COVER_SIZE_IDS, doc: `platform size (${COVER_SIZE_IDS.join('|')})` },
      headline: { type: 'string', maxLen: 60, doc: 'headline text (<= 60 code points; the engine caps it)' },
      subtext: { type: 'string', maxLen: 48, doc: 'supporting line (<= 48 code points)' },
      number: { type: 'string', maxLen: 24, doc: 'big-number numeral (digits/%/./+; the engine sanitizes + caps it)' },
      palette: { type: 'string', enum: BRAND_PALETTE_IDS, doc: `brand palette id (${BRAND_PALETTE_IDS.join('|')})` },
      variant: { type: 'integer', min: 0, max: 1e6, doc: 'single-plan A/B variant index (odd -> mirrored layout + accent above)' },
      before: { type: 'string', maxLen: 24, doc: 'split-compare left panel label' },
      after: { type: 'string', maxLen: 24, doc: 'split-compare right panel label' },
      caption: { type: 'string', maxLen: 48, doc: 'big-number caption line' },
      variants: { type: 'integer', min: 1, max: 5, doc: 'emit a deterministic A/B variant set of this many plans instead of one' }
    }
  },
  'broll-suggest': {
    doc: 'Read-only B-roll suggestion (mediaorg suggestBroll, Sprint 18B engine): rated video/image media candidates for covering short shots/gaps, sorted rating desc + name asc. Never writes the project - the candidates ride in the step result (data.candidates).',
    args: {
      'rating-min': { type: 'number', min: 0, max: 5, doc: 'quality floor 0..5 (default 3; unrated media never matches)' },
      limit: { type: 'integer', min: 1, max: 100, doc: 'max candidates (default 5)' },
      kinds: { type: 'string[]', enum: ['video', 'image'], doc: 'media kinds to consider (default video+image - the B-roll lane is visual)' },
      'exclude-media-ids': { type: 'string[]', doc: 'media ids to leave out (e.g. the gap\'s own source media)' }
    }
  },
  'template-insert': {
    doc: 'v1 placeholder (not yet executable): insert a title-card/template pack.',
    noop: true,
    args: {}
  },
  'scenes-info': {
    doc: 'v1 placeholder (not yet executable): refresh the project scene-change cache.',
    noop: true,
    args: {}
  }
};

const OP_ORDER = [
  'preset', 'import', 'add', 'split', 'trim', 'move', 'props', 'transition', 'delete',
  'subtitle-add', 'subtitle-import', 'subtitle-style', 'marker', 'brand', 'mix', 'autocut',
  'filler-clean', 'shorts-materialize', 'cover-generate', 'broll-suggest',
  'template-insert', 'scenes-info'
];

// Machine-readable op catalogue for `recipe --list` (single source of truth:
// the same OP_SPECS the validator enforces).
export function recipeSchemaDoc() {
  return OP_ORDER.map(op => {
    const spec = OP_SPECS[op];
    const args = Object.entries(spec.args || {}).map(([name, s]) => {
      const range = [];
      if (s.type === 'string') {
        if (s.enum) range.push(`one of: ${s.enum.join('|')}`);
        if (s.pattern) range.push('format #RRGGBB/#RGB');
        if (s.maxLen !== undefined && s.maxLen !== RECIPE_LIMITS.text) range.push(`<= ${s.maxLen} chars`);
      } else if (s.type === 'number' || s.type === 'integer') {
        if (s.min !== undefined) range.push(s.exclusiveMin ? `> ${s.min}` : `>= ${s.min}`);
        if (s.max !== undefined) range.push(`<= ${s.max}`);
      }
      return { name, type: s.type, doc: s.doc, ...(range.length ? { range: range.join(', ') } : {}) };
    });
    return {
      op,
      doc: spec.doc,
      noop: !!spec.noop,
      require: spec.require || [],
      requireAny: spec.requireAny || [],
      args
    };
  });
}

// ---------------------------------------------------------------------------
// validation
// ---------------------------------------------------------------------------

// Same forbidden-key set as validate.js (recipes.js stays import-light).
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Short, safe rendering of an arbitrary value for error messages.
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 60);
  } catch {
    return String(v);
  }
};

function assertSafe(value, path = 'recipe', depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new Error(`recipe nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`forbidden key "${key}" at ${path}`);
    }
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

function checkString(key, v, s) {
  if (typeof v !== 'string') return `"${key}" must be a string`;
  if (v.length > (s.maxLen || RECIPE_LIMITS.text)) return `"${key}" is longer than ${s.maxLen || RECIPE_LIMITS.text} characters`;
  if (/[\u0000-\u001f\u007f]/.test(v)) return `"${key}" contains control characters`;
  if (s.nonEmpty !== false && !v.trim()) return `"${key}" must be a non-empty string`;
  if (s.enum && !s.enum.includes(v)) return `"${key}" "${v.slice(0, 80)}" is not one of: ${s.enum.join('|')}`;
  if (s.pattern && !s.pattern.test(v)) return `"${key}" "${v.slice(0, 80)}" has an invalid format (expected ${s.pattern})`;
  return null;
}

function checkNumber(key, v, s) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return `"${key}" must be a finite number`;
  if (s.type === 'integer' && !Number.isInteger(v)) return `"${key}" must be a whole number (got ${v})`;
  if (s.min !== undefined && (s.exclusiveMin ? v <= s.min : v < s.min)) {
    return `"${key}" must be ${s.exclusiveMin ? '>' : '>='} ${s.min} (got ${v})`;
  }
  if (s.max !== undefined && v > s.max) return `"${key}" must be <= ${s.max} (got ${v})`;
  return null;
}

function checkArg(key, v, s) {
  switch (s.type) {
    case 'string': return checkString(key, v, s);
    case 'number':
    case 'integer': return checkNumber(key, v, s);
    case 'boolean':
      return typeof v === 'boolean' ? null : `"${key}" must be true or false`;
    case 'string[]': {
      if (!Array.isArray(v)) return `"${key}" must be an array of strings`;
      if (v.length < (s.minItems || 1)) return `"${key}" needs at least ${s.minItems || 1} item(s)`;
      if (v.length > (s.maxItems || RECIPE_LIMITS.filesPerStep)) return `"${key}" has too many items (${v.length} > ${s.maxItems || RECIPE_LIMITS.filesPerStep})`;
      for (let i = 0; i < v.length; i++) {
        const problem = checkString(`${key}[${i}]`, v[i], s);
        if (problem) return problem;
      }
      return null;
    }
    default:
      return `"${key}" has an unsupported schema type`;
  }
}

function validateArgs(op, spec, args, label, errors) {
  for (const [key, val] of Object.entries(args)) {
    const s = spec.args[key];
    if (!s) {
      const known = Object.keys(spec.args);
      errors.push(`${label} (${op}): unknown arg "${key}"${known.length ? ` (expected ${known.join('|')})` : ' (takes no args)'}`);
      continue;
    }
    const problem = checkArg(key, val, s);
    if (problem) errors.push(`${label} (${op}): ${problem}`);
  }
  for (const key of (spec.require || [])) {
    if (args[key] === undefined) errors.push(`${label} (${op}): missing required arg "${key}"`);
  }
  if (spec.requireAny && !spec.requireAny.some(k => args[k] !== undefined)) {
    errors.push(`${label} (${op}): needs at least one of ${spec.requireAny.join('|')}`);
  }
  if (spec.cross) {
    const problem = spec.cross(args);
    if (problem) errors.push(`${label} (${op}): ${problem}`);
  }
}

function validateStep(step, index, errors, warnings) {
  const label = `step ${index + 1}`;
  if (!isObj(step)) {
    errors.push(`${label}: must be an object {op, args}`);
    return;
  }
  for (const key of Object.keys(step)) {
    if (key !== 'op' && key !== 'args') warnings.push(`${label}: unknown key "${key}" ignored`);
  }
  const op = step.op;
  if (typeof op !== 'string' || !op.trim()) {
    errors.push(`${label}: "op" must be a non-empty string`);
    return;
  }
  const spec = OP_SPECS[op];
  if (!spec) {
    errors.push(`${label}: unknown op "${op.slice(0, 80)}" (expected ${OP_ORDER.join('|')})`);
    return;
  }
  const args = step.args === undefined ? {} : step.args;
  if (!isObj(args)) {
    errors.push(`${label} (${op}): "args" must be an object`);
    return;
  }
  if (spec.noop) return; // v1 placeholder: args are accepted as-is (assertSafe walked them)
  validateArgs(op, spec, args, label, errors);
}

const TOP_KEYS = new Set(['format', 'version', 'name', 'description', 'steps']);

// validateRecipe(input) -> { valid, errors, warnings }. Accepts a recipe object
// or a JSON string (BOM tolerated). Never throws.
export function validateRecipe(input) {
  const errors = [];
  const warnings = [];
  let recipe = input;
  try {
    if (typeof recipe === 'string') {
      const text = recipe.charCodeAt(0) === 0xfeff ? recipe.slice(1) : recipe;
      try {
        recipe = JSON.parse(text);
      } catch (e) {
        errors.push(`recipe is not valid JSON: ${e.message}`);
        return { valid: false, errors, warnings };
      }
    }
    if (!isObj(recipe)) {
      errors.push('recipe must be an object');
      return { valid: false, errors, warnings };
    }
    assertSafe(recipe);
    if (recipe.format !== RECIPE_FORMAT) {
      errors.push(`format must be "${RECIPE_FORMAT}" (got ${show(recipe.format)})`);
    }
    if (recipe.version !== RECIPE_VERSION) {
      errors.push(`version must be ${RECIPE_VERSION} (got ${show(recipe.version)})`);
    }
    if (typeof recipe.name !== 'string' || !recipe.name.trim()) {
      errors.push('name must be a non-empty string');
    } else {
      if (recipe.name.trim().length > RECIPE_LIMITS.name) errors.push(`name is longer than ${RECIPE_LIMITS.name} characters`);
      if (/[\u0000-\u001f\u007f]/.test(recipe.name)) errors.push('name contains control characters');
    }
    if (recipe.description !== undefined) {
      if (typeof recipe.description !== 'string') errors.push('description must be a string');
      else {
        if (recipe.description.length > RECIPE_LIMITS.description) errors.push(`description is longer than ${RECIPE_LIMITS.description} characters`);
        if (/[\u0000-\u001f\u007f]/.test(recipe.description)) errors.push('description contains control characters');
      }
    }
    if (!Array.isArray(recipe.steps)) {
      errors.push('steps must be an array');
    } else {
      if (recipe.steps.length > RECIPE_LIMITS.steps) {
        errors.push(`too many steps (${recipe.steps.length} > ${RECIPE_LIMITS.steps})`);
      }
      const shown = Math.min(recipe.steps.length, RECIPE_LIMITS.steps);
      for (let i = 0; i < shown; i++) validateStep(recipe.steps[i], i, errors, warnings);
      if (recipe.steps.length > shown) warnings.push(`steps beyond ${RECIPE_LIMITS.steps} were not validated`);
    }
    for (const key of Object.keys(recipe)) {
      if (!TOP_KEYS.has(key)) warnings.push(`unknown top-level key "${key}" ignored`);
    }
  } catch (e) {
    errors.push((e && e.message) || String(e));
  }
  return { valid: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// built-in recipes
// ---------------------------------------------------------------------------
// Concrete, ffmpeg-free, id-free packs: every one runs on ANY project (even an
// empty one) because none of them needs to know a clip id - the "all clips"
// fan-out goes through the documented props scope:"all" selector.
export const BUILTIN_RECIPES = {
  'vertical-reframe-pack': {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    name: 'Vertical Reframe Pack',
    description: 'Reframes the project for Shorts/Reels (9:16 preset) and blur-fills every clip on every track. Runs on any project: no clip ids, no ffmpeg.',
    steps: [
      { op: 'preset', args: { name: 'shorts' } },
      { op: 'props', args: { scope: 'all', fit: 'blur' } }
    ]
  },
  'caption-punchy-pack': {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    name: 'Caption Punchy Pack',
    description: 'Applies the Punchy caption look (large, bold, uppercase, pop-in) to every cue.',
    steps: [
      { op: 'subtitle-style', args: { style: 'punchy', uppercase: true } }
    ]
  },
  'clean-audio-pack': {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    name: 'Clean Audio Pack',
    description: 'Ducking + loudness normalisation + noise removal for a clean voice-over bed.',
    steps: [
      { op: 'mix', args: { ducking: true, loudnorm: true, 'noise-remove': true } }
    ]
  },
  // Sprint 25: the content-free half of the repurposing workflow. Content-
  // dependent packs (e.g. a filler-clean talking-head pack) deliberately stay
  // OUT of the built-in set - they are documented as copy-pasteable .ncrecipe
  // files in docs/AGENT-MCP.md instead, because the built-ins must run on ANY
  // project (empty included): planShorts on an empty timeline yields 0 shorts,
  // so materializing is a no-op and the pack still exits 0.
  'shorts-repurpose-pack': {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    name: 'Shorts Repurpose Pack',
    description: 'Plans highlight Shorts from the timeline and materializes each one as its own 9:16 reframe video track (shorts --materialize semantics). Runs on any project: no clip ids, no ffmpeg - a project with no plannable highlights simply creates no tracks.',
    steps: [
      { op: 'shorts-materialize', args: { count: 3, 'target-sec': 50, 'min-sec': 15, 'max-sec': 90 } }
    ]
  }
};

// ---------------------------------------------------------------------------
// summary + execution
// ---------------------------------------------------------------------------

// recipeSummary(recipe) -> { name, description, steps, ops } for `recipe --list`.
// Defensive: never throws on a malformed recipe.
export function recipeSummary(recipe) {
  const r = isObj(recipe) ? recipe : {};
  const steps = Array.isArray(r.steps) ? r.steps : [];
  return {
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : '(unnamed)',
    description: typeof r.description === 'string' ? r.description : '',
    steps: steps.length,
    ops: steps.map(s => (isObj(s) && typeof s.op === 'string' && s.op.trim()) || '?')
  };
}

// executeRecipe(projectApi, recipe) -> { results, warnings, failedStep, steps }.
// Runs the steps IN ORDER, fail-fast: the first failing step stops the run and
// is reported as { op, ok:false, error, code } so the host can map the failure
// back to its own exit-code contract. projectApi.run(op, args) returns the
// step's data (any JSON-serialisable value); a returned data.warnings array is
// merged into the run's warnings. v1 noop ops never reach the host.
// Expects a recipe that already passed validateRecipe (the CLI validates first).
export async function executeRecipe(projectApi, recipe) {
  if (!isObj(projectApi) || typeof projectApi.run !== 'function') {
    throw new Error('executeRecipe: projectApi.run(op, args) is required');
  }
  const r = isObj(recipe) ? recipe : {};
  const steps = Array.isArray(r.steps) ? r.steps : [];
  const results = [];
  const warnings = [];
  let failedStep = null;
  for (let i = 0; i < steps.length; i++) {
    const step = isObj(steps[i]) ? steps[i] : {};
    const op = typeof step.op === 'string' ? step.op : '';
    const args = isObj(step.args) ? step.args : {};
    if (NOOP_OPS.includes(op)) {
      warnings.push(`op "${op}" is a v1 placeholder (not yet executable); skipped.`);
      results.push({ op, ok: true, data: { noop: true } });
      continue;
    }
    try {
      const data = await projectApi.run(op, args);
      results.push({ op, ok: true, data: data === undefined ? null : data });
      if (isObj(data) && Array.isArray(data.warnings)) {
        for (const w of data.warnings) warnings.push(String(w));
      }
    } catch (e) {
      failedStep = i;
      results.push({
        op,
        ok: false,
        error: (e && e.message) || String(e),
        code: (e && typeof e.code === 'number') ? e.code : 2
      });
      break;
    }
  }
  return { results, warnings, failedStep, steps: steps.length };
}