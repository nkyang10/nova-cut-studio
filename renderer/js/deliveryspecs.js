// deliveryspecs.js - Delivery-Spec engine for NovaCut Studio (Sprint 109-A,
// task-169). Research signal N63 (ROADMAP-S109-116.md §1): per-platform
// delivery specs are stable, documented and buyer-critical, but nothing in
// NovaCut checked the project/export settings against a platform's spec
// before the creator burned render time. This module is the DATA registry +
// the honest pure checker; the S113 GUI (export-modal platform picker,
// conformance badge chips, publish-pack per-target spec select) consumes it.
//
// MODULE CONTRACT (house precedent: publishpack.js / feedback.js headers):
// pure ESM, no DOM, no node: imports, NO dependencies at all (not even the
// sibling modules - the registry is self-contained DATA). Inputs are never
// mutated; every function is deterministic (no clocks, no randomness, no
// locale) - identical inputs produce deep-equal output. Junk input degrades
// with warnings instead of throwing, with the same hardened-schema patterns
// as feedback.js/recipes.js: forbidden __proto__/constructor/prototype keys
// are refused anywhere in the tree, nesting is depth-capped, every field is
// type- and range-checked, sides cap at DELIVERY_LIMITS.maxSide. Outputs are
// deep-frozen (the house engines' stance).
//
// I18N DISCIPLINE: user-facing strings are NEVER carried here. Every check
// detail is a detailKey - a single-quoted catalog-style key like
// 'delivery.conform.resolution.fail' plus a params object (the GUI translates
// via t()); every registry label is a labelKey like 'delivery.platform.
// youtube'. The static t()-key scanner sees literal keys only - no key is
// ever built dynamically. The `warnings` array carries ENGLISH DIAGNOSTIC
// strings exactly like publishpack.js/feedback.js do (developer-facing
// diagnostics, not catalog strings - the house engine precedent). The
// codecNotes/durationNotes registry fields are reference DATA (English notes
// naming their sources, like publishpack.js's `doc:` fields), not rendered
// UI copy.
//
// SPEC DATA SOURCES (ROADMAP-S109-116.md §1 N63 research round):
// - https://www.revid.ai/blog/what-is-youtube-video-format
// - https://defencebytestudio.com/guides/youtube-video-size/
// - https://reap.video/blog/instagram-reels-size
// - https://www.renderforest.com/blog/tiktok-video-specs-dimensions
// - https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html
//
// EXPORT-MODAL VOCABULARY MAPPED ONTO (read from renderer/index.html's export
// modal + renderer/js/app.js's exportJobs()/resolutionForExport()/
// fpsForExport() + renderer/js/exporter.js):
// - quality: 'high' (CRF 18) | 'medium' (CRF 21) | 'low' (CRF 26) - the
//   exp-quality select options; exporter.js crfMap { high: 18, medium: 21,
//   low: 26 }. publishpack.js pins quality 'high' = CRF 18 as the safe
//   social-upload default.
// - resolution select values: '3840x2160', '1920x1080', '1280x720',
//   '854x480', '1080x1920', '1080x1080', '1080x1350', 'custom' (the
//   exp-resolution options; a tier outside this list suggests 'custom').
// - fps select values: 24 | 25 | 30 | 60 | 'source' - applySpecToSettings
//   clamps fps NUMERICALLY into the platform range (the mission contract);
//   the GUI may additionally snap onto the select options.
// - format values: 'mp4' | 'mov' | 'webm' | 'mp3' | 'wav' (exp-format;
//   exporter.js treats mp3/wav as audio-only).
// - fit vocabulary (aspect reframe): 'contain' | 'cover' | 'blur' |
//   'stretch' (util.js FIT_MODES); publishpack.js + app.js exportJobs use
//   fitOverride 'blur' when the target aspect differs from the project -
//   the aspect reframe warning carries that hint in its params.
//
// AUDIO INSPECTABILITY (mission: "AAC via the project mix shape if
// inspectable"): the project mix shape ({ ducking, loudnorm, musicVolume,
// voiceVolume, noiseRemove, voicePreset }) carries NO codec field, so the
// audio codec is only inspectable through the export format: exporter.js
// pins '-c:a aac -b:a 192k' for the video containers (mp4/mov), the webm
// path is VP9/Opus, mp3/wav are audio-only. With no usable format the
// audio check degrades to a warning (unknown), never a fabricated verdict.

// ===========================================================================
// LIMITS + VOCABULARY CONSTANTS
// ===========================================================================

export const DELIVERY_LIMITS = Object.freeze({
  maxSide: 16384,          // same side cap app.js resolutionForExport clamps to
  maxFps: 240,             // generous sanity cap for a usable fps number
  aspectDeviationWarnPct: 2 // within this % of a tier aspect -> reframe warn
});

// The export modal's quality-tier vocabulary (index.html exp-quality;
// exporter.js crfMap). Ordered best-first; the rank drives the quality check.
export const QUALITY_TIERS = Object.freeze(['high', 'medium', 'low']);
const QUALITY_RANK = Object.freeze({ high: 2, medium: 1, low: 0 });

// The export modal's resolution select values (index.html exp-resolution).
// A suggested tier that is not one of these rides as 'custom' (the modal's
// custom W/H inputs then apply).
export const EXPORT_MODAL_RESOLUTIONS = Object.freeze([
  '3840x2160', '1920x1080', '1280x720', '854x480',
  '1080x1920', '1080x1080', '1080x1350', 'custom'
]);

// ===========================================================================
// PLATFORM_SPECS - the frozen buyer-platform registry (DATA)
//
// Entry fields: id, labelKey (i18n key - NOT English text), aspect {w,h},
// resolutionTiers (the RECOMMENDED sizes; accepted-but-lower minimums ride in
// codecNotes so an off-tier size warns instead of passing), fpsRange (bounds
// inclusive), bitrateGuidance (Mbps band), baseline (container/codec),
// codecNotes + durationNotes (reference DATA naming their sources), sources
// (the roadmap §1 N63 research URLs).
// ===========================================================================

const PLATFORM_SPECS_RAW = {
  youtube: {
    id: 'youtube',
    labelKey: 'delivery.platform.youtube',
    aspect: { w: 16, h: 9 },
    resolutionTiers: [
      { width: 3840, height: 2160 },
      { width: 2560, height: 1440 },
      { width: 1920, height: 1080 }
    ],
    fpsRange: { min: 24, max: 60 },
    bitrateGuidance: { minMbps: 8, maxMbps: 12 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac-lc' },
    codecNotes: 'MP4 with H.264 video and AAC-LC audio is the documented baseline; 4K uploads are recommended where the source allows (revid.ai / defencebytestudio guides).',
    durationNotes: 'Long-form platform; the 4K/1440p tiers exist for high-resolution viewers (the 1080p60 band is ~8-12 Mbps per the roadmap research).',
    sources: [
      'https://www.revid.ai/blog/what-is-youtube-video-format',
      'https://defencebytestudio.com/guides/youtube-video-size/'
    ]
  },
  youtube_shorts: {
    id: 'youtube_shorts',
    labelKey: 'delivery.platform.youtube_shorts',
    aspect: { w: 9, h: 16 },
    resolutionTiers: [
      { width: 1080, height: 1920 },
      { width: 1440, height: 2560 }
    ],
    fpsRange: { min: 24, max: 60 },
    bitrateGuidance: { minMbps: 8, maxMbps: 12 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac' },
    codecNotes: 'MP4/H.264 vertical; 1080x1920 at 8-12 Mbps, or 1440x2560 at 15-20 Mbps for the extra-sharpness step - YouTube\'s encoders are the only short-form ones where higher resolution actually reaches viewers (clipspeed guide).',
    durationNotes: 'Short-form vertical; 30 or 60 fps are the standard choices (clipspeed guide).',
    sources: [
      'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
    ]
  },
  instagram_reels: {
    id: 'instagram_reels',
    labelKey: 'delivery.platform.instagram_reels',
    aspect: { w: 9, h: 16 },
    resolutionTiers: [
      { width: 1080, height: 1920 }
    ],
    fpsRange: { min: 24, max: 60 },
    bitrateGuidance: { minMbps: 8, maxMbps: 12 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac' },
    codecNotes: 'MP4 or MOV, H.264 (HEVC accepted), AAC audio; 720x1280 is the accepted minimum but 1080x1920 is the recommended full-screen size; safe zones ~14% top / 35% bottom / 6% sides (reap.video).',
    durationNotes: 'Commonly up to 3 minutes with longer uploads rolling out (account-dependent ceiling, reap.video); 30 fps standard, 60 fps for fast motion.',
    sources: [
      'https://reap.video/blog/instagram-reels-size',
      'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
    ]
  },
  instagram_stories: {
    id: 'instagram_stories',
    labelKey: 'delivery.platform.instagram_stories',
    aspect: { w: 9, h: 16 },
    resolutionTiers: [
      { width: 1080, height: 1920 }
    ],
    fpsRange: { min: 24, max: 60 },
    bitrateGuidance: { minMbps: 8, maxMbps: 12 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac' },
    codecNotes: 'Vertical 9:16 story deliverable sharing Meta\'s pipeline with Reels (clipspeed: Facebook/Meta compression behaviour carries over); the Meta short-form bitrate band applies.',
    durationNotes: 'Story-length vertical deliverable; keep key content inside the Reels-style safe zones (reap.video safe-zone guidance).',
    sources: [
      'https://reap.video/blog/instagram-reels-size',
      'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
    ]
  },
  instagram_feed: {
    id: 'instagram_feed',
    labelKey: 'delivery.platform.instagram_feed',
    aspect: { w: 1, h: 1 },
    resolutionTiers: [
      { width: 1080, height: 1080 },
      { width: 1080, height: 1350 }
    ],
    fpsRange: { min: 24, max: 60 },
    bitrateGuidance: { minMbps: 8, maxMbps: 12 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac' },
    codecNotes: '1:1 (1080x1080) is the primary feed size; 4:5 (1080x1350) is the accepted portrait cross-posting alternative (reap.video ratio table).',
    durationNotes: 'Feed video; 4:5 shows in a smaller window inside the Reels player, 1:1 is the feed-primary size (reap.video ratio table).',
    sources: [
      'https://reap.video/blog/instagram-reels-size',
      'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
    ]
  },
  tiktok: {
    id: 'tiktok',
    labelKey: 'delivery.platform.tiktok',
    aspect: { w: 9, h: 16 },
    resolutionTiers: [
      { width: 1080, height: 1920 }
    ],
    fpsRange: { min: 23, max: 60 },
    bitrateGuidance: { minMbps: 8, maxMbps: 16 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac' },
    codecNotes: 'MP4 + H.264 + AAC recommended (MOV/WebM/H.265/VP8/VP9 accepted); 8-12 Mbps at 30fps, 12-16 Mbps at 60fps; up to 4GB via the posting API (clipspeed / renderforest guides).',
    durationNotes: 'Posting API accepts up to 4GB; Creator Rewards Program Additional Reward looks for videos produced in 1080p or higher and over a minute long (clipspeed guide).',
    sources: [
      'https://www.renderforest.com/blog/tiktok-video-specs-dimensions',
      'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
    ]
  },
  twitter_x: {
    id: 'twitter_x',
    labelKey: 'delivery.platform.twitter_x',
    aspect: { w: 16, h: 9 },
    resolutionTiers: [
      { width: 1920, height: 1080 },
      { width: 1280, height: 720 }
    ],
    fpsRange: { min: 24, max: 60 },
    bitrateGuidance: { minMbps: 10, maxMbps: 12 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac' },
    codecNotes: 'Landscape 1920x1080 primary; 1080x1920 vertical and 1080x1080 square are accepted; 10-12 Mbps recommended - X compresses softly, upload at the highest practical quality (clipspeed guide).',
    durationNotes: 'Shorter clips get more bitrate per second on X, so keep them tight (clipspeed guide).',
    sources: [
      'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
    ]
  },
  facebook_feed: {
    id: 'facebook_feed',
    labelKey: 'delivery.platform.facebook_feed',
    aspect: { w: 16, h: 9 },
    resolutionTiers: [
      { width: 1920, height: 1080 },
      { width: 1280, height: 720 }
    ],
    fpsRange: { min: 24, max: 60 },
    bitrateGuidance: { minMbps: 8, maxMbps: 12 },
    baseline: { container: 'mp4', video: 'h264', audio: 'aac' },
    codecNotes: 'Facebook uses Meta\'s shared video infrastructure - the same compression behaviour as Instagram applies (clipspeed guide); 16:9 feed primary.',
    durationNotes: 'Feed video; the Meta pipeline shares the Reels behaviour (clipspeed guide).',
    sources: [
      'https://www.clipspeed.ai/blog/video-resolution-guide-shorts-reels-tiktok.html'
    ]
  }
};

// Deep-freeze helper (the house engines' stance): recursive, idempotent,
// cycle-safe. Used on the registry and on every public output.
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

export const PLATFORM_SPECS = deepFreeze(PLATFORM_SPECS_RAW);
export const PLATFORM_SPEC_IDS = deepFreeze(Object.keys(PLATFORM_SPECS_RAW));

// ===========================================================================
// SHAPE VALIDATOR (exported so the tests - and any future registry gate -
// validate the DATA against its own contract). Returns an array of error
// strings; empty means valid. Pure, never throws.
// ===========================================================================

const KEY_SHAPE = /^delivery\.[a-z0-9_.]+$/;

export function validatePlatformSpec(spec) {
  const errors = [];
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(spec)) return ['entry is not an object'];
  if (typeof spec.id !== 'string' || !/^[a-z0-9_]+$/.test(spec.id)) {
    errors.push('id must be a snake_case string');
  }
  if (typeof spec.labelKey !== 'string' || !KEY_SHAPE.test(spec.labelKey)) {
    errors.push('labelKey must be a delivery.* catalog-style key');
  }
  const asp = spec.aspect;
  if (!isObj(asp) || !Number.isInteger(asp.w) || !Number.isInteger(asp.h) || asp.w <= 0 || asp.h <= 0) {
    errors.push('aspect must be { w, h } positive integers');
  }
  const tiers = spec.resolutionTiers;
  if (!Array.isArray(tiers) || tiers.length === 0) {
    errors.push('resolutionTiers must be a non-empty array');
  } else {
    tiers.forEach((t, i) => {
      if (!isObj(t) || !Number.isInteger(t.width) || !Number.isInteger(t.height) ||
          t.width < 2 || t.height < 2 ||
          t.width > DELIVERY_LIMITS.maxSide || t.height > DELIVERY_LIMITS.maxSide) {
        errors.push(`resolutionTiers[${i}] must be { width, height } sane integers`);
      }
    });
  }
  const fr = spec.fpsRange;
  if (!isObj(fr) || !Number.isInteger(fr.min) || !Number.isInteger(fr.max) ||
      fr.min < 1 || fr.max > DELIVERY_LIMITS.maxFps || fr.min > fr.max) {
    errors.push('fpsRange must be { min, max } sane inclusive integers');
  }
  const bg = spec.bitrateGuidance;
  if (!isObj(bg) || !Number.isFinite(bg.minMbps) || !Number.isFinite(bg.maxMbps) ||
      bg.minMbps <= 0 || bg.maxMbps <= 0 || bg.minMbps > bg.maxMbps) {
    errors.push('bitrateGuidance must be { minMbps, maxMbps } finite positive numbers, min <= max');
  }
  const bl = spec.baseline;
  if (!isObj(bl) || typeof bl.container !== 'string' || !bl.container ||
      typeof bl.video !== 'string' || !bl.video ||
      typeof bl.audio !== 'string' || !bl.audio) {
    errors.push('baseline must carry container/video/audio strings');
  }
  if (typeof spec.codecNotes !== 'string' || !spec.codecNotes.trim()) {
    errors.push('codecNotes must be a non-empty string');
  }
  if (typeof spec.durationNotes !== 'string' || !spec.durationNotes.trim()) {
    errors.push('durationNotes must be a non-empty string');
  }
  const src = spec.sources;
  if (!Array.isArray(src) || src.length === 0 ||
      src.some((u) => typeof u !== 'string' || !/^https:\/\//.test(u))) {
    errors.push('sources must be a non-empty array of https:// URLs');
  }
  return errors;
}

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
const r1 = (x) => Math.round(x * 10) / 10;

// Short, safe rendering of an arbitrary value for diagnostic warnings
// (recipes.js/feedback.js style).
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 40);
  } catch {
    return String(v).slice(0, 40);
  }
};

// Same forbidden-key walk as feedback.js/recipes.js: throws internally, and
// every public entry point catches into its warnings (never throws at the
// caller).
function assertSafe(value, path = 'input', depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new Error(`delivery nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`forbidden key "${key}" at ${path}`);
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

// A usable side pair from an object (both finite, within [2, maxSide]);
// numeric strings coerce like feedback.js toNum. Junk -> null (+ optional
// diagnostic warning).
function readSidePair(obj, what, warnings) {
  if (!obj) return null;
  const w = toNum(obj.width);
  const h = toNum(obj.height);
  if (Number.isFinite(w) && Number.isFinite(h) &&
      w >= 2 && h >= 2 && w <= DELIVERY_LIMITS.maxSide && h <= DELIVERY_LIMITS.maxSide) {
    return { width: w, height: h };
  }
  if (obj.width !== undefined || obj.height !== undefined) {
    warnings.push(`${what}.width/height is not a usable side pair - ignored`);
  }
  return null;
}

// Effective geometry: the export settings' width/height when usable (that is
// what actually ships), else the project's. Junk diagnostics ride warnings.
function effectiveGeometry(project, settings, warnings) {
  const fromSettings = readSidePair(settings, 'settings', warnings);
  const fromProject = readSidePair(project, 'project', warnings);
  if (fromSettings && fromProject &&
      (fromSettings.width !== fromProject.width || fromSettings.height !== fromProject.height)) {
    warnings.push('export geometry differs from the project frame - the fit/fitOverride reframe path applies');
  }
  return fromSettings || fromProject;
}

// Effective fps: settings.fps when a usable positive number (capped), else
// project.fps. Junk diagnostics ride warnings. Not rounded - 29.97-style
// rates are honest inputs and the range check is inclusive.
function effectiveFps(project, settings, warnings) {
  const read = (obj, what) => {
    if (!obj) return null;
    const f = toNum(obj.fps);
    if (Number.isFinite(f) && f > 0 && f <= DELIVERY_LIMITS.maxFps) return f;
    if (obj.fps !== undefined) {
      warnings.push(`${what}.fps "${show(obj.fps)}" is not a usable fps - ignored`);
    }
    return null;
  };
  return read(settings, 'settings') ?? read(project, 'project');
}

// The quality-tier rank the platform guidance demands (documented mapping:
// every current guidance band starts at >= 8 Mbps, which CRF 18 ('high')
// clears at 1080p-class sizes - the publishpack 'safe social-upload default';
// a >= 4 Mbps band asks 'medium'; below that 'low').
function qualityFloorRank(spec) {
  const min = spec.bitrateGuidance.minMbps;
  if (min >= 8) return QUALITY_RANK.high;
  if (min >= 4) return QUALITY_RANK.medium;
  return QUALITY_RANK.low;
}

function suggestedQuality(spec) {
  const rank = qualityFloorRank(spec);
  if (rank === QUALITY_RANK.high) return 'high';
  if (rank === QUALITY_RANK.medium) return 'medium';
  return 'low';
}

const VERDICT_RANK = { pass: 0, warn: 1, fail: 2 };
const worstVerdict = (checks) => checks.reduce(
  (worst, c) => (VERDICT_RANK[c.verdict] > VERDICT_RANK[worst] ? c.verdict : worst),
  'pass'
);

// ===========================================================================
// checkConformance({ project, settings }, specId)
// -> { specId, verdict: 'pass'|'warn'|'fail',
//      checks: [ { dimension, verdict, detailKey, params } ], warnings }
//
// Dimensions (fixed order): resolution, aspect, fps, quality, container,
// audio. Overall verdict = the WORST dimension verdict. Every detail is a
// detailKey ('delivery.*' literal) + params - never English user-facing text.
// Unknown specId -> verdict 'fail' with an empty checks list + a warning.
// Junk project/settings degrade to warnings (feedback.js precedent), never
// throws. Deterministic; inputs never mutated; output deep-frozen.
// ===========================================================================

export function checkConformance(rawInput, rawSpecId) {
  const warnings = [];
  const input = isObj(rawInput) ? rawInput : {};
  if (rawInput !== undefined && rawInput !== null && !isObj(rawInput)) {
    warnings.push('conformance input is not an object - treated as empty');
  }
  // Hardened-schema gate: forbidden keys / depth caps refuse the input.
  let safe = true;
  try {
    assertSafe(input, 'conformance');
  } catch (err) {
    safe = false;
    warnings.push(`${err.message} - input treated as junk`);
  }
  const project = safe && isObj(input.project) ? input.project : null;
  const settings = safe && isObj(input.settings) ? input.settings : null;
  if (!project) warnings.push('project missing or junk - project-based checks degrade to warnings');
  if (!settings) warnings.push('settings missing or junk - settings-based checks degrade to warnings');

  const specId = typeof rawSpecId === 'string' ? rawSpecId.trim() : '';
  const spec = specId && Object.prototype.hasOwnProperty.call(PLATFORM_SPECS, specId)
    ? PLATFORM_SPECS[specId]
    : null;
  if (!spec) {
    warnings.push(`unknown delivery spec id "${specId || show(rawSpecId)}" - conformance cannot run`);
    return deepFreeze({ specId: null, verdict: 'fail', checks: [], warnings });
  }

  const checks = [];
  const push = (dimension, verdict, detailKey, params) => {
    checks.push({ dimension, verdict, detailKey, params });
  };

  const geo = effectiveGeometry(project, settings, warnings);

  // ---- 1. resolution: is the effective size one of the recommended tiers? ----
  if (!geo) {
    push('resolution', 'warn', 'delivery.conform.resolution.unknown', {});
  } else {
    const { width, height } = geo;
    const exact = spec.resolutionTiers.find((t) => t.width === width && t.height === height);
    if (exact) {
      push('resolution', 'pass', 'delivery.conform.resolution.pass', { width, height });
    } else if (spec.resolutionTiers.some((t) => t.width * height === t.height * width)) {
      // Same aspect as a tier but a different size: the platform re-scales.
      push('resolution', 'warn', 'delivery.conform.resolution.offtier', { width, height });
    } else {
      push('resolution', 'fail', 'delivery.conform.resolution.fail', { width, height });
    }
  }

  // ---- 2. aspect: project/export frame vs the platform's accepted ratios ----
  if (!geo) {
    push('aspect', 'warn', 'delivery.conform.aspect.unknown', {});
  } else {
    const { width, height } = geo;
    const exactTier = spec.resolutionTiers.find((t) => t.width * height === t.height * width);
    if (exactTier) {
      push('aspect', 'pass', 'delivery.conform.aspect.pass', { width, height });
    } else {
      // Deviation (%) against the CLOSEST tier aspect; within the tolerance
      // -> reframe warning carrying the publish-pack fit hint, else fail.
      let closest = Infinity;
      for (const t of spec.resolutionTiers) {
        const tierRatio = t.width / t.height;
        const dev = Math.abs((width / height) - tierRatio) / tierRatio * 100;
        if (dev < closest) closest = dev;
      }
      if (closest <= DELIVERY_LIMITS.aspectDeviationWarnPct) {
        push('aspect', 'warn', 'delivery.conform.aspect.reframe', {
          width, height, deviationPct: r1(closest), fitHint: 'blur'
        });
      } else {
        push('aspect', 'fail', 'delivery.conform.aspect.fail', {
          width, height, closestDeviationPct: r1(closest)
        });
      }
    }
  }

  // ---- 3. fps: inside the platform range (inclusive bounds)? ----
  const fps = effectiveFps(project, settings, warnings);
  if (fps === null) {
    push('fps', 'warn', 'delivery.conform.fps.unknown', {});
  } else if (fps >= spec.fpsRange.min && fps <= spec.fpsRange.max) {
    push('fps', 'pass', 'delivery.conform.fps.pass', { fps });
  } else {
    push('fps', 'fail', 'delivery.conform.fps.fail', {
      fps, min: spec.fpsRange.min, max: spec.fpsRange.max
    });
  }

  // ---- 4. quality: the selected tier (or an explicit Mbps carrier) vs the
  // guidance band. Numeric bitrateMbps wins when present; else the CRF-tier
  // heuristic against the documented floor. ----
  const bm = settings && Number.isFinite(settings.bitrateMbps) && settings.bitrateMbps > 0
    ? settings.bitrateMbps
    : null;
  const q = settings && typeof settings.quality === 'string'
    ? settings.quality.trim().toLowerCase()
    : '';
  if (bm !== null) {
    if (bm >= spec.bitrateGuidance.minMbps && bm <= spec.bitrateGuidance.maxMbps) {
      push('quality', 'pass', 'delivery.conform.quality.bitrate.inband', { mbps: bm });
    } else if (bm > spec.bitrateGuidance.maxMbps) {
      // Above the band: wasted upload weight - every platform re-encodes.
      push('quality', 'warn', 'delivery.conform.quality.bitrate.above', {
        mbps: bm, maxMbps: spec.bitrateGuidance.maxMbps
      });
    } else {
      push('quality', 'fail', 'delivery.conform.quality.bitrate.below', {
        mbps: bm, minMbps: spec.bitrateGuidance.minMbps
      });
    }
  } else if (Object.prototype.hasOwnProperty.call(QUALITY_RANK, q)) {
    const floor = qualityFloorRank(spec);
    const rank = QUALITY_RANK[q];
    if (rank >= floor) {
      push('quality', 'pass', 'delivery.conform.quality.pass', { quality: q });
    } else if (rank === floor - 1) {
      push('quality', 'warn', 'delivery.conform.quality.warn', { quality: q });
    } else {
      push('quality', 'fail', 'delivery.conform.quality.fail', { quality: q });
    }
  } else {
    push('quality', 'warn', 'delivery.conform.quality.unknown', {});
  }

  // ---- 5. container sanity vs the MP4/H.264 baseline ----
  const fmt = settings && typeof settings.format === 'string'
    ? settings.format.trim().toLowerCase()
    : '';
  if (fmt === 'mp4') {
    push('container', 'pass', 'delivery.conform.container.pass', { format: fmt });
  } else if (fmt === 'mov') {
    // MOV rides H.264/AAC and is accepted by every registered platform
    // (reap/clipspeed), but MP4 is the documented baseline.
    push('container', 'warn', 'delivery.conform.container.mov', { format: fmt });
  } else if (fmt === 'webm') {
    // The exporter's webm path is VP9/Opus - off the H.264/AAC baseline.
    push('container', 'fail', 'delivery.conform.container.webm', { format: fmt });
  } else if (fmt === 'mp3' || fmt === 'wav') {
    push('container', 'fail', 'delivery.conform.container.audioonly', { format: fmt });
  } else {
    push('container', 'warn', 'delivery.conform.container.unknown', {});
  }

  // ---- 6. audio: AAC inspectability. The project mix shape carries no
  // codec field (see header), so the verdict rides the export format: the
  // exporter pins '-c:a aac -b:a 192k' for mp4/mov; webm is Opus; mp3/wav
  // are audio-only. Unknown format -> warn (unknown), never fabricate. ----
  if (fmt === 'mp4' || fmt === 'mov') {
    push('audio', 'pass', 'delivery.conform.audio.aac', { format: fmt });
  } else if (fmt === 'webm') {
    push('audio', 'fail', 'delivery.conform.audio.opus', { format: fmt });
  } else if (fmt === 'mp3') {
    push('audio', 'fail', 'delivery.conform.audio.mp3', { format: fmt });
  } else if (fmt === 'wav') {
    push('audio', 'fail', 'delivery.conform.audio.pcm', { format: fmt });
  } else {
    const mix = project && isObj(project.mix) ? project.mix : null;
    push('audio', 'warn', 'delivery.conform.audio.unknown', {
      mixPresent: mix !== null,
      loudnorm: mix && typeof mix.loudnorm === 'boolean' ? mix.loudnorm : null
    });
  }

  return deepFreeze({ specId, verdict: worstVerdict(checks), checks, warnings });
}

// ===========================================================================
// applySpecToSettings(settings, specId, opts?)
// -> a NEW suggested-settings object (the input is NEVER mutated; the GUI
// decides whether to apply). Keys: width/height from the best-fitting tier
// for the project aspect, fps clamped into the platform range, quality mapped
// onto the export modal's quality-tier vocabulary, plus `resolution` - the
// modal select value when the tier matches one, 'custom' otherwise.
//
// opts (optional): { project: { width, height, fps? } } - the project aspect
// drives tier selection; without it the CURRENT settings aspect does, and
// without either the spec's primary (first) tier is the canonical fallback.
// Tier choice among aspect-matching tiers: the one closest in pixel area to
// the source frame (deterministic; registry order breaks exact ties).
//
// Unknown specId -> null (nothing to suggest). Junk settings -> the
// suggestion rides on an empty base (only the five suggested keys). Forbidden
// keys in settings refuse the base copy (the suggestion still returns).
// ===========================================================================

export function applySpecToSettings(rawSettings, rawSpecId, rawOpts) {
  const specId = typeof rawSpecId === 'string' ? rawSpecId.trim() : '';
  const spec = specId && Object.prototype.hasOwnProperty.call(PLATFORM_SPECS, specId)
    ? PLATFORM_SPECS[specId]
    : null;
  if (!spec) return null;
  const o = isObj(rawOpts) ? rawOpts : {};

  // Base: the settings' own safe keys (a suggestion patch, so unknown keys
  // like loudnorm survive the round-trip). Junk/forbidden -> empty base.
  let base = {};
  if (isObj(rawSettings)) {
    try {
      assertSafe(rawSettings, 'settings');
      base = { ...rawSettings };
    } catch {
      base = {};
    }
  }

  // Source frame for tier selection: opts.project first, else the current
  // settings, else the primary tier (documented fallback).
  const proj = isObj(o.project) ? o.project : null;
  const src = (proj && readSidePair(proj, 'opts.project', [])) ||
    readSidePair(base, 'settings', []);
  let tier = null;
  if (src) {
    const aspectMatches = spec.resolutionTiers.filter(
      (t) => t.width * src.height === t.height * src.width
    );
    if (aspectMatches.length) {
      const srcArea = src.width * src.height;
      let bestDist = Infinity;
      for (const t of aspectMatches) {
        const d = Math.abs(t.width * t.height - srcArea);
        if (d < bestDist) { bestDist = d; tier = t; } // strict <: registry order wins ties
      }
    }
  }
  if (!tier) tier = spec.resolutionTiers[0];

  // fps: clamp the current (or project) fps into the platform range.
  let fps = toNum(base.fps);
  if (!Number.isFinite(fps) || fps <= 0) fps = proj ? toNum(proj.fps) : NaN;
  if (!Number.isFinite(fps) || fps <= 0) fps = 30;
  fps = Math.round(Math.min(Math.max(fps, spec.fpsRange.min), spec.fpsRange.max));

  const resKey = `${tier.width}x${tier.height}`;
  return deepFreeze({
    ...base,
    width: tier.width,
    height: tier.height,
    fps,
    quality: suggestedQuality(spec),
    resolution: EXPORT_MODAL_RESOLUTIONS.includes(resKey) ? resKey : 'custom'
  });
}

// ===========================================================================
// packTargetSpecId(target) - the ADDITIVE publish-pack bridge (S109-A item 4)
//
// Maps a publish-pack target (publishpack.js shape) to a delivery-spec id
// where one CLEARLY exists; everything else - including every ambiguous or
// platform-agnostic legacy target - maps to null, so legacy pack plans stay
// untouched (pinned in tests/deliveryspecs.test.mjs).
//
// The mapping table, with the registry-doc rationale:
//   vertical1080 -> 'instagram_feed'  (its own doc names the IG feed:
//                                      '1:1 reframe export (IG feed)')
//   vertical916  -> null (its doc names THREE platforms - Shorts/Reels/
//                         TikTok - no single spec clearly exists)
//   master4k / master1080 -> null (platform-agnostic masters)
//   subsSrt / subsVtt / subsBurned -> null (subtitle deliverables, no video
//                         geometry)
// Unknown ids / junk input -> null. Never throws.
// ===========================================================================

const PACK_SPEC_BRIDGE = deepFreeze({
  vertical1080: 'instagram_feed'
});

export function packTargetSpecId(target) {
  let id = '';
  if (typeof target === 'string') {
    id = target.trim();
  } else if (isObj(target)) {
    if (typeof target.targetId === 'string' && target.targetId.trim()) {
      id = target.targetId.trim();
    } else if (typeof target.id === 'string' && target.id.trim()) {
      id = target.id.trim();
    }
  }
  if (!id) return null;
  return Object.prototype.hasOwnProperty.call(PACK_SPEC_BRIDGE, id)
    ? PACK_SPEC_BRIDGE[id]
    : null;
}