// renderer/js/shortspipeline.js - Repurposing Pipeline 2.0 engine (Sprint 24A,
// task-51). Downstream stage of the Shorts Factory (renderer/js/highlights.js):
// given a planned short, work out the 9:16 reframe ops per clip, the caption
// style to ride along, and an export job spec - plus an ordered batch of those
// jobs for the whole plan.
//
// MODULE CHOICE (documented per task-51): a NEW module, not an append to
// highlights.js. highlights.js is the frozen Sprint 7 scoring/planning engine
// with a strict "no imports, no DOM, no node" contract and its own test suite;
// the Sprint 24 concerns (fit-mode selection, caption style references, export
// job specs, materialize support) are a separate pipeline stage that consumes
// planShorts output. This module may therefore import pure core data
// (./presets.js - pure data, no imports) while staying itself pure ESM: no
// DOM, no node: imports, no dependencies. Precedent: transcript.js imports
// wordtiming.js/util.js the same way. Inputs are never mutated; every function
// is deterministic.
//
// Time bases (identical to highlights.js / autocut.js):
//   short.start / short.end / short.duration  -> TIMELINE seconds
//   short.clips[].start / .end                -> TIMELINE seconds (sub-range)
//   short.clips[].inPoint                     -> SOURCE seconds into the media
//
// FIT-MODE DEFAULT (documented per task-51): 'blur' when the project aspect
// differs from the export target aspect. Rationale: it mirrors the batch-export
// precedent in cli/cli.mjs cmdExport (a target whose aspect differs from the
// project gets fitOverride 'blur'), and blur-pillarbox keeps the WHOLE source
// frame visible (blurred fill behind it) - the safe default for repurposing,
// where silently cropping edges ('cover') can cut a face or a caption.
// 'cover' is the opt-in for talk-head content where the edges do not matter.
// When the aspects match there is nothing to reframe: each clip keeps its
// source fit (usually 'contain'). opts.fit ('blur'|'cover') overrides both.
//
// CAPTION STYLE: a style-ID REFERENCE only (presets.js CAPTION_STYLES, e.g.
// 'punchy'). The project is never mutated here; the GUI/CLI applier decides
// whether and how to apply the patch (store.applyCaptionStyle is the mutation
// path). An unknown style id falls back to 'punchy' with a warning.

import { CAPTION_STYLES } from './presets.js';

export const SHORT_PIPELINE_DEFAULTS = {
  width: 1080,
  height: 1920,
  fps: 30,
  style: 'punchy',
  fit: 'blur',     // reframe mode when the project aspect differs from the target
  order: 'score'   // planShortsBatch default ordering
};

// The reframe fit ids this pipeline plans with (a subset of util.js FIT_IDS:
// contain/stretch are not reframe modes - contain would pillarbox hard, stretch
// distorts). The CLI --fit flag accepts exactly these two.
export const SHORT_REFIT_IDS = ['blur', 'cover'];

const CAPTION_IDS = new Set(CAPTION_STYLES.map(s => s.id));
const ASPECT_EPS = 0.02; // same tolerance cmdExport uses for "aspect differs"

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const num = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);

// Filename-safe slug for export job target names: lowercase, runs of
// non-alphanumerics collapse to single '-', trimmed, capped. CJK-only (or
// empty) titles degenerate to 'short' - deterministic, never empty.
function slugify(text) {
  const s = String(text == null ? '' : text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return s || 'short';
}

// clipId -> clip map over a project-shaped object (video AND audio tracks are
// scanned: a short sub-range references whatever clip it came from). Returns
// fresh references only; the input is never mutated.
function clipIndex(projectLike) {
  const map = new Map();
  const p = (projectLike && typeof projectLike === 'object') ? projectLike : {};
  for (const track of Array.isArray(p.tracks) ? p.tracks : []) {
    if (!track || typeof track !== 'object') continue;
    for (const clip of Array.isArray(track.clips) ? track.clips : []) {
      if (!clip || clip.id === undefined || clip.id === null || clip.id === '') continue;
      if (!map.has(clip.id)) map.set(clip.id, clip);
    }
  }
  return map;
}

// Normalise the numeric export dimensions. Returns { width, height, fps,
// warnings } - junk values fall back to the defaults with a warning. Absent
// values are simply defaults (no warning); a supplied-but-junk value warns.
function normDims(rawOpts, warnings) {
  const o = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const d = SHORT_PIPELINE_DEFAULTS;
  const pick = (raw, key, dflt) => {
    if (raw === undefined || raw === null || raw === '') return dflt;
    const n = Number(raw);
    if (!Number.isFinite(n) || !(n > 0)) {
      warnings.push(`invalid ${key} ${JSON.stringify(raw)} - using ${dflt}`);
      return dflt;
    }
    return n;
  };
  return {
    width: Math.round(pick(o.width, 'width', d.width)),
    height: Math.round(pick(o.height, 'height', d.height)),
    fps: pick(o.fps, 'fps', d.fps)
  };
}

// ---------- per-short export plan ----------

// buildShortExportPlan(short, project, opts={width,height,fps,style,fit})
//
// short is a planShorts entry: { start, end, duration, score, suggestedTitle,
// clips: [{ clipId, mediaId, start, end, inPoint }] }. project is the
// project-shaped object (used for the source-clip lookup + aspect comparison;
// may be null/unknown - see the fit note in the header). Returns
//   { clips: [{ clipId, start, duration, inPoint, fit, transform? }],
//     captionStyle: string,               // style ID reference, never mutated
//     exportSpec: { targetName, width, height, fps, codec: 'auto' },
//     warnings: [string] }
// where clips[].start/duration/inPoint are passed through from the sub-range
// (timeline seconds / source seconds per the header), fit is the reframe mode
// for that clip, and transform is a shallow copy of the source clip's
// transform when one exists (omitted otherwise). Pure: inputs never mutated.
export function buildShortExportPlan(short, projectLike, rawOpts = {}) {
  const warnings = [];
  const o = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const { width, height, fps } = normDims(o, warnings);

  // caption style: id reference validated against the presets catalog
  let captionStyle = String(o.style === undefined || o.style === null || o.style === '' ? SHORT_PIPELINE_DEFAULTS.style : o.style);
  if (!CAPTION_IDS.has(captionStyle)) {
    warnings.push(`unknown caption style "${captionStyle}" - falling back to "${SHORT_PIPELINE_DEFAULTS.style}"`);
    captionStyle = SHORT_PIPELINE_DEFAULTS.style;
  }

  // reframe fit override
  let fitOverride = null;
  if (o.fit !== undefined && o.fit !== null && o.fit !== '') {
    fitOverride = String(o.fit);
    if (!SHORT_REFIT_IDS.includes(fitOverride)) {
      warnings.push(`invalid fit "${fitOverride}" (expected ${SHORT_REFIT_IDS.join('|')}) - using the default reframe fit`);
      fitOverride = null;
    }
  }

  // aspect comparison: does the target aspect differ from the project's?
  const p = (projectLike && typeof projectLike === 'object') ? projectLike : null;
  const projW = p ? num(p.width, 0) : 0;
  const projH = p ? num(p.height, 0) : 0;
  const aspectsKnown = projW > 0 && projH > 0;
  const targetAspect = width / height;
  const differs = !aspectsKnown || Math.abs((projW / projH) - targetAspect) > ASPECT_EPS;
  // !aspectsKnown -> treated as differing: with an unknown source aspect the
  // conservative no-crop reframe ('blur') is the only safe default.

  const index = clipIndex(projectLike);
  const clips = [];
  const subs = (short && Array.isArray(short.clips)) ? short.clips : [];
  if (short && typeof short === 'object' && !subs.length) {
    warnings.push('short has no clips - nothing to reframe');
  }
  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i];
    if (!sub || typeof sub !== 'object') { warnings.push(`clip sub-range #${i} is not an object - skipped`); continue; }
    const clipId = sub.clipId;
    const startRaw = Number(sub.start);
    const endRaw = Number(sub.end);
    const inRaw = Number(sub.inPoint);
    if (clipId === undefined || clipId === null || clipId === '') { warnings.push(`clip sub-range #${i} has no clipId - skipped`); continue; }
    if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw) || !(endRaw > startRaw)) {
      warnings.push(`clip sub-range #${i} (${clipId}) has an invalid span - skipped`);
      continue;
    }
    const src = index.get(clipId);
    let fit;
    if (fitOverride) fit = fitOverride;
    else if (differs) fit = SHORT_PIPELINE_DEFAULTS.fit; // 'blur': never crop an unknown/mismatched aspect
    else fit = (src && typeof src.fit === 'string' && src.fit) ? src.fit : 'contain'; // aspects match: keep the source fit
    const entry = {
      clipId,
      start: r6(startRaw),
      duration: r6(endRaw - startRaw),
      inPoint: Number.isFinite(inRaw) && inRaw >= 0 ? r6(inRaw) : 0,
      fit
    };
    if (src && src.transform && typeof src.transform === 'object') {
      entry.transform = { ...src.transform }; // shallow copy; inputs never mutated
    }
    if (!src) warnings.push(`source clip "${clipId}" not found in the project - fit/transform could not be inherited`);
    clips.push(entry);
  }

  const title = (short && typeof short === 'object' && short.suggestedTitle != null) ? String(short.suggestedTitle) : '';
  return {
    clips,
    captionStyle,
    exportSpec: {
      targetName: slugify(title),
      width,
      height,
      fps,
      codec: 'auto'
    },
    warnings
  };
}

// ---------- batch planning ----------

// planShortsBatch(shortsPlan, opts) -> { jobs, warnings }
//
// shortsPlan is a planShorts result ({ shorts, warnings }); opts may carry the
// buildShortExportPlan opts plus { project, order }.
//
// ORDERING (documented per task-51): deterministic.
//   order 'score' (default): score DESC, ties by start ASC, then by plan index.
//     This equals the planShorts emission order (it already selects greedily
//     score-desc), so a batch of a fresh plan comes out in plan order -
//     repurposing priority: best moments first.
//   order 'start': timeline start ASC (chronological), ties by score DESC.
// Pure: inputs never mutated; identical inputs produce byte-identical output.
export function planShortsBatch(shortsPlan, rawOpts = {}) {
  const warnings = [];
  const o = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const plan = (shortsPlan && typeof shortsPlan === 'object') ? shortsPlan : {};
  const shorts = Array.isArray(plan.shorts) ? plan.shorts : [];
  if (!shorts.length) warnings.push('no shorts in the plan - batch is empty');

  const order = o.order === 'start' ? 'start' : 'score';
  // junk-tolerant numeric accessors (a plan entry may be null or malformed)
  const scoreOf = (s) => { const n = Number(s && s.score); return Number.isFinite(n) ? n : 0; };
  const startOf = (s) => { const n = Number(s && s.start); return Number.isFinite(n) ? r6(n) : 0; };
  const endOf = (s) => { const n = Number(s && s.end); return Number.isFinite(n) ? r6(n) : 0; };
  const durOf = (s) => { const n = Number(s && s.duration); return Number.isFinite(n) ? r6(n) : 0; };
  const indexed = shorts.map((short, i) => ({ short, i }));
  indexed.sort((a, b) => {
    if (order === 'start') {
      const d = startOf(a.short) - startOf(b.short);
      if (Math.abs(d) > 1e-9) return d;
      return scoreOf(b.short) - scoreOf(a.short) || a.i - b.i;
    }
    const d = scoreOf(b.short) - scoreOf(a.short);
    if (Math.abs(d) > 1e-9) return d;
    const s = startOf(a.short) - startOf(b.short);
    if (Math.abs(s) > 1e-9) return s;
    return a.i - b.i;
  });

  const jobs = indexed.map(({ short, i }, order_idx) => {
    const ep = buildShortExportPlan(short, o.project, o);
    return {
      order: order_idx,
      targetName: ep.exportSpec.targetName,
      score: scoreOf(short),
      start: startOf(short),
      end: endOf(short),
      duration: durOf(short),
      suggestedTitle: short && short.suggestedTitle != null ? String(short.suggestedTitle) : '',
      captionStyle: ep.captionStyle,
      clips: ep.clips,
      exportSpec: ep.exportSpec,
      warnings: ep.warnings,
      planIndex: i
    };
  });

  return { jobs, warnings };
}