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
// S32-A (task-65) additions (append-only, no behavior changes to the frozen
// 24-A/24-B output beyond additive fields): opts.reframeBias -> cropX per clip
// spec (via highlights.js reframeCropX - bias is the user control for the
// crop window; the motionHint S32-A reserved for a future deterministic motion
// analysis LANDED in S41/task-80 item 5: opts.motionBias is the analysis-hint
// DEFAULT when no user bias is supplied, see the S41 block below), and
// per-short cover/title fields (planShorts
// coverSource/titleText + normalizeCoverSource from highlights.js) riding on
// buildShortExportPlan results and planShortsBatch jobs for the GUI export
// integration. ./highlights.js is pure (same contract as this module), so the
// import keeps the purity guarantee.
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
// S32-A (task-65): pure geometry/model helpers from the Shorts Factory engine
// (highlights.js is import-free itself, so this introduces no cycles).
import { reframeCropX, normalizeCoverSource, REFRAME_BIAS_IDS } from './highlights.js';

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
//   { clips: [{ clipId, start, duration, inPoint, fit, transform?, cropX? }],
//     captionStyle: string,               // style ID reference, never mutated
//     cover: { type, ... },               // S32-A: normalized short.coverSource
//     title: string,                      // S32-A: short.titleText || suggestedTitle
//     exportSpec: { targetName, width, height, fps, codec: 'auto' },
//     warnings: [string] }
// where clips[].start/duration/inPoint are passed through from the sub-range
// (timeline seconds / source seconds per the header), fit is the reframe mode
// for that clip, and transform is a shallow copy of the source clip's
// transform when one exists (omitted otherwise). Pure: inputs never mutated.
//
// S32-A (task-65) additive fields:
//   - opts.reframeBias ('left'|'center'|'right') -> clips[].cropX: the
//     reframeCropX crop-window offset computed from the project dims (unknown
//     project size falls back to 1920x1080 -> 9:16 geometry) and the target
//     dims. Junk bias -> warning + center. Absent bias -> no cropX field (the
//     frozen 24-A clip shape is untouched).
//   - S41 (task-80 item 5): opts.motionBias ('left'|'center'|'right') - the
//     deterministic column-energy analysis hint (highlights.js) - is the
//     DEFAULT when opts.reframeBias is absent (user choice always wins).
//     Junk hint -> warning, no cropX. The resolved origin rides the additive
//     top-level biasSource field ('user' | 'motion' | null).
//   - cover/title: the short's coverSource (normalizeCoverSource-validated;
//     junk/absent -> { type: 'frame' }) and title text. exportSpec deliberately
//     keeps its frozen 5-key shape - the GUI reads cover/title from the plan
//     result / batch job, not from exportSpec.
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

  // S32-A: reframe bias -> cropX per clip spec (ADDITIVE: clip entries only
  // carry cropX when a bias is resolved). The bias is resolved once
  // here (case-insensitive); junk -> warning + center.
  // S41 (task-80 item 5): MOTION-AWARE DEFAULT. Resolution order:
  //   1. opts.reframeBias (the user control) ALWAYS wins when supplied;
  //   2. absent user bias -> opts.motionBias (the deterministic column-energy
  //      analysis hint, highlights.js motionBiasFromCentroid) is the DEFAULT;
  //   3. neither -> no cropX field (the frozen 24-A clip shape is untouched).
  // The motion hint is validated against REFRAME_BIAS_IDS like the user bias;
  // a junk hint warns and falls through to "no bias" (a broken analysis never
  // fabricates a crop window, and the hint NEVER overrides a user choice).
  // The resolved origin rides the additive top-level biasSource field
  // ('user' | 'motion' | null) for the GUI's Auto-chip display + tests.
  let bias = null;
  let biasSource = null;
  if (o.reframeBias !== undefined && o.reframeBias !== null && o.reframeBias !== '') {
    bias = String(o.reframeBias).trim().toLowerCase();
    if (!REFRAME_BIAS_IDS.includes(bias)) {
      warnings.push(`invalid reframe bias "${String(o.reframeBias)}" (expected ${REFRAME_BIAS_IDS.join('|')}) - using "center"`);
      bias = 'center';
    }
    biasSource = 'user';
  } else if (o.motionBias !== undefined && o.motionBias !== null && o.motionBias !== '') {
    const hint = String(o.motionBias).trim().toLowerCase();
    if (REFRAME_BIAS_IDS.includes(hint)) {
      bias = hint;
      biasSource = 'motion';
    } else {
      warnings.push(`invalid motion bias hint "${String(o.motionBias)}" - ignored (no cropX)`);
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
    // S32-A: crop-window offset per clip when a reframe bias is requested.
    // Project dims when known; an unknown project size falls back to the
    // 1920x1080 -> 9:16 geometry inside reframeCropX (documented there).
    if (bias) {
      entry.cropX = reframeCropX({
        sourceW: projW > 0 ? projW : undefined,
        sourceH: projH > 0 ? projH : undefined,
        targetW: width,
        targetH: height,
        bias
      });
    }
    if (!src) warnings.push(`source clip "${clipId}" not found in the project - fit/transform could not be inherited`);
    clips.push(entry);
  }

  const title = (short && typeof short === 'object' && short.suggestedTitle != null) ? String(short.suggestedTitle) : '';
  // S32-A: per-short cover/title fields (additive top-level fields; exportSpec
  // keeps its frozen 24-A shape - the GUI reads cover/title from the plan
  // result / batch job). titleText wins over suggestedTitle; targetName keeps
  // slugging the suggestedTitle (frozen behavior).
  const cover = normalizeCoverSource(
    (short && typeof short === 'object') ? short.coverSource : undefined, warnings);
  const rawTitleText = (short && typeof short === 'object') ? short.titleText : undefined;
  const titleText = (typeof rawTitleText === 'string' && rawTitleText.trim()) ? String(rawTitleText) : title;
  return {
    clips,
    captionStyle,
    cover,
    title: titleText,
    // S41 (task-80 item 5, additive): where the resolved crop-window bias came
    // from - 'user' (opts.reframeBias), 'motion' (the analysis hint default)
    // or null (no bias supplied: the frozen 24-A shape, no cropX fields).
    biasSource,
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
      cover: ep.cover, // S32-A: normalized per-short cover source (additive)
      title: ep.title, // S32-A: on-screen title text (additive)
      clips: ep.clips,
      exportSpec: ep.exportSpec,
      warnings: ep.warnings,
      planIndex: i
    };
  });

  return { jobs, warnings };
}

// ============================================================================
// SPRINT 24B (task-53) - pure GUI-support helpers, appended. Everything below
// is DOM-free / node-free and as pure as the module contract above; the GUI
// (renderer/js/app.js) consumes these so the repurposing flows share one
// tested code path. Input objects are never mutated.
// ============================================================================

// shortReframeDefault(projectLike, width, height) -> { differs, fit, reason }
//
// Surfaces the engine's fit-default decision (the header's FIT-MODE DEFAULT
// note) so the GUI can show WHY the toggle starts where it does:
//   - aspects differ (or the project size is unknown): fit 'blur',
//     reason 'differs' / 'unknown' - the conservative no-crop reframe.
//   - aspects match: fit null (clips keep their source fit), reason 'match'.
// The tolerance matches the engine (ASPECT_EPS). Junk-tolerant: a junk
// project is treated as unknown (conservative blur), matching the engine.
export function shortReframeDefault(projectLike, width, height) {
  const d = SHORT_PIPELINE_DEFAULTS;
  const { width: w, height: h } = normDims({ width, height }, []);
  const p = (projectLike && typeof projectLike === 'object') ? projectLike : null;
  const projW = p ? num(p.width, 0) : 0;
  const projH = p ? num(p.height, 0) : 0;
  const aspectsKnown = projW > 0 && projH > 0;
  const targetAspect = w / h;
  if (!aspectsKnown) return { differs: true, fit: d.fit, reason: 'unknown' };
  const differs = Math.abs((projW / projH) - targetAspect) > ASPECT_EPS;
  return { differs, fit: differs ? d.fit : null, reason: differs ? 'differs' : 'match' };
}

// prepareShortItems(exportPlan, accessors) -> { items, warnings }
//
// Materialisation prep shared by the GUI one-click "Make it a Short" and the
// batch export's per-job snapshots. Mirrors the CLI prepareShortTracks()
// rules (cli/cli.mjs) with ONE documented improvement: the plan entry is the
// single source of truth - each entry's own duration/inPoint/fit is used and
// the media is resolved THROUGH the source clip (getClip(clipId).mediaId ->
// getMedia), instead of pairing exportPlan.clips[i] with short.clips[i] by
// index (the CLI's pairing drifts when the engine skipped an invalid
// sub-range; here a skipped entry simply never appears in the loop).
//
// exportPlan is anything shaped { clips: [{ clipId, start, duration, inPoint,
// fit, transform? }] } - a buildShortExportPlan result OR a planShortsBatch
// job (same shape). accessors = { getClip(clipId), getMedia(mediaId) } -
// read-only lookups supplied by the caller (store in the GUI, fixtures in
// tests); a missing accessor behaves like "not found".
//
// items: [{ src, media, inPoint, dur, speed, fit, transform }] where dur is
// the timeline seconds (clamped to the media's remaining source, floor 0.1 -
// the store invariant createShortTracks/applyShortTracks enforce) and fit is
// the reframe mode from the plan entry (source fit fallback when the entry
// carries none). A sub-range whose source clip or media is gone is SKIPPED
// with a warning (the CLI/GUI materialise contract); invalid spans too.
export function prepareShortItems(exportPlan, accessors = {}) {
  const warnings = [];
  const items = [];
  const getClip = (accessors && typeof accessors.getClip === 'function') ? accessors.getClip : null;
  const getMedia = (accessors && typeof accessors.getMedia === 'function') ? accessors.getMedia : null;
  const clips = (exportPlan && Array.isArray(exportPlan.clips)) ? exportPlan.clips : [];
  for (let i = 0; i < clips.length; i++) {
    const e = clips[i];
    if (!e || typeof e !== 'object') { warnings.push(`clip entry #${i} is not an object - skipped`); continue; }
    const src = (getClip && e.clipId !== undefined && e.clipId !== null && e.clipId !== '')
      ? getClip(e.clipId) : null;
    const media = (getMedia && src && src.mediaId !== undefined && src.mediaId !== null && src.mediaId !== '')
      ? getMedia(src.mediaId) : null;
    if (!media) {
      warnings.push(`clip "${e.clipId == null ? '?' : e.clipId}": source clip or media is no longer in the project - skipped`);
      continue;
    }
    const durRaw = Number(e.duration);
    if (!Number.isFinite(durRaw) || !(durRaw > 0)) {
      warnings.push(`clip entry #${i} (${e.clipId}) has an invalid duration - skipped`);
      continue;
    }
    const speed = (src && Number.isFinite(src.speed) && src.speed > 0) ? src.speed : 1;
    const inRaw = Number(e.inPoint);
    const inPoint = (Number.isFinite(inRaw) && inRaw >= 0) ? inRaw : 0;
    // keep the fragment inside the media's remaining source (store invariant)
    let d = durRaw;
    const maxDur = (Number(media.duration) - inPoint) / speed;
    if (Number.isFinite(maxDur) && maxDur > 0 && d > maxDur) d = maxDur;
    items.push({
      src: src || null,
      media,
      inPoint,
      dur: Math.max(0.1, d),
      speed,
      fit: (typeof e.fit === 'string' && e.fit) ? e.fit : ((src && src.fit) || 'contain'),
      transform: (e.transform && typeof e.transform === 'object') ? e.transform : null
    });
  }
  return { items, warnings };
}

// shortsBatchPaths(jobs, opts) -> string[]
//
// Unique output file paths for a planShortsBatch job list. Naming follows the
// house batch convention (cli.mjs target suffixes): "<base>.<targetName>.<ext>"
// inside opts.dir; two jobs whose slugs collide get "-2", "-3", ... suffixes
// so the batch never overwrites itself (CJK-only titles all slug to 'short',
// so collisions are a real case, not a hypothetical).
// opts: { dir = '', base = 'shorts', ext = 'mp4', sep = '\\' }. dir may be
// '' (bare file names); sep joins dir and the file name. Junk jobs still get
// a slot (targetName falls back to 'short'), keeping paths aligned 1:1 with
// jobs by index.
export function shortsBatchPaths(jobs, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const dir = typeof o.dir === 'string' ? o.dir : '';
  const base = (typeof o.base === 'string' && o.base) ? o.base.replace(/[\\/:*?"<>|]+/g, '-') : 'shorts';
  const ext = (typeof o.ext === 'string' && o.ext) ? o.ext.replace(/^\./, '') : 'mp4';
  const sep = o.sep === '/' ? '/' : '\\';
  const seen = new Set();
  const out = [];
  const list = Array.isArray(jobs) ? jobs : [];
  for (let i = 0; i < list.length; i++) {
    const j = list[i];
    const name = (j && typeof j === 'object' && typeof j.targetName === 'string' && j.targetName)
      ? j.targetName : 'short';
    let file = `${base}.${name}.${ext}`;
    let n = 2;
    while (seen.has(file)) { file = `${base}.${name}-${n}.${ext}`; n++; }
    seen.add(file);
    out.push(dir ? dir + sep + file : file);
  }
  return out;
}

// shortJobToQueueSpec(job, opts) -> { label, path, settings } | null
//
// Maps ONE planShortsBatch job onto an S8 export-queue spec (the shape
// exporter.js enqueueExports consumes: { label, path, settings }). The
// exportSpec rides straight into the job settings (width/height/fps);
// codec 'auto' deliberately leaves settings.encoder UNSET when no explicit
// encoder is passed - the exporter then resolves its default (and the
// runtime hardware->x264 fallback still applies when the caller DID pass a
// hardware encoder). opts: { path, format = 'mp4', quality = 'high',
// loudnorm = false, ducking = false, encoder?, encoderPreset? }. A job
// without an exportSpec, or opts without a path, yields null (the caller
// skips that job). Quality defaults to 'high' (CRF 18): social platforms
// re-encode uploads, so starting from the highest-quality ladder rung is the
// safe creator default.
export function shortJobToQueueSpec(job, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const es = (job && typeof job === 'object') ? job.exportSpec : null;
  if (!es || typeof es !== 'object' || typeof o.path !== 'string' || !o.path) return null;
  const settings = {
    format: typeof o.format === 'string' && o.format ? o.format : 'mp4',
    quality: typeof o.quality === 'string' && o.quality ? o.quality : 'high',
    loudnorm: o.loudnorm === true,
    ducking: o.ducking === true,
    width: es.width,
    height: es.height,
    fps: es.fps
  };
  if (typeof o.encoder === 'string' && o.encoder) settings.encoder = o.encoder;
  if (typeof o.encoderPreset === 'string' && o.encoderPreset) settings.encoderPreset = o.encoderPreset;
  const title = (job && typeof job.suggestedTitle === 'string' && job.suggestedTitle)
    ? job.suggestedTitle : ((job && job.targetName) || 'Short');
  return { label: String(title).slice(0, 120), path: o.path, settings };
}

// ============================================================================
// SPRINT 32B (task-68) - pure GUI-support helpers for the Shorts v2 GUI,
// appended. Same contract as the S24-B block above (DOM-free / node-free,
// inputs never mutated, deterministic). The cover sidecar is the GUI's
// documented export treatment for a short's coverSource (the exporter itself
// is untouched - see the S32-B notes in renderer/js/app.js): the video path
// and the frame-cover default time are derived here so the GUI and the tests
// share one naming/lookup code path.
// ============================================================================

// shortCoverSidecarPath(mp4Path) -> string | null
//
// The cover sidecar naming convention: the video's own file name with its
// final extension replaced by ".cover.png" (no extension -> the name gains
// ".cover.png"). Only the extension AFTER the last path separator is touched,
// so dotted DIRECTORY names ('D:\cuts\v1.2\short.mp4') survive. Junk
// (non-string / empty) yields null - the caller skips the sidecar. Pure.
export function shortCoverSidecarPath(mp4Path) {
  if (typeof mp4Path !== 'string' || !mp4Path) return null;
  const base = mp4Path.replace(/\.[^./\\]*$/, '');
  return (base || mp4Path) + '.cover.png';
}

// shortCoverFrameTime(job) -> number
//
// The default SOURCE-seconds time for a { type: 'frame' } cover: the FIRST
// clip entry's inPoint (the short's start, in source seconds into the media -
// the highlights.js coverSource contract's "the consumer's default, typically
// the short's start"). Finite and >= 0, r6-rounded; 0 when the job carries no
// usable clip entry or inPoint. Pure.
export function shortCoverFrameTime(job) {
  const clips = (job && typeof job === 'object' && Array.isArray(job.clips)) ? job.clips : [];
  for (const e of clips) {
    if (!e || typeof e !== 'object') continue;
    const n = Number(e.inPoint);
    if (Number.isFinite(n) && n >= 0) return r6(n);
  }
  return 0;
}