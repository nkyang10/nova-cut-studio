// renderer/js/publishpack.js - Publish Pack Export engine (Sprint 31A,
// task-63). Panel pain #9: "14 deliverables/week - 4K master + 1080p + 6
// verticals + subs variants; the queue exists but preset chaining is
// one-at-a-time."
//
// This module is the pure ENGINE half: it turns (project, opts) into an
// ordered, collision-safe list of export jobs for a whole publish pack. The
// GUI/queue wiring that feeds these jobs into the S8 export queue is Sprint
// 31B (app.js) - zero changes to exporter.js/app.js land here.
//
// MODULE CONTRACT (same as shortspipeline.js / highlights.js): pure ESM, no
// DOM, no node: imports, no dependencies beyond pure core data. The single
// import is the S30A subtitle profile registry (./subtitles.js,
// profileById/SUBTITLE_PROFILES) so subs jobs can reference a VALID profile
// id; the plan never calls the generators itself - it only carries the id so
// the GUI can feed project cues through cuesToSrtProfiled at export time.
// Inputs are never mutated; every function is deterministic (no clocks, no
// randomness) - identical inputs produce deep-equal output. A caller that
// wants a dated filename passes opts.naming.date explicitly (the engine never
// reads the system clock, so plans stay reproducible).
//
// COMPOSITION NOTES (read-only reference shapes verified against the code):
// - VIDEO targets mirror the S8 queue job shape consumed by exporter.js
//   enqueueExports ({ label, path, settings }): spec.width/height ride into
//   settings.width/height, spec.quality into settings.quality, spec.fit into
//   settings.fitOverride - exactly like app.js exportJobs() batch targets
//   (fitOverride 'blur' when the target aspect differs from the project) and
//   like shortspipeline.js shortJobToQueueSpec (quality 'high' = CRF 18, the
//   safe social-upload default). fps is deliberately NOT carried here: the
//   GUI supplies it from the project at queue time (exportJobs uses
//   fpsForExport()), matching the S24 exportSpec convention where the plan
//   fixes geometry and the queue fixes the encode.
// - SUBS targets follow the S24 exportSpec naming convention: job.name is the
//   targetName-side slug (see shortsBatchPaths' base.name.ext pattern); the
//   GUI composes the final path and the extension from spec.format.
// - A subsBurned job additionally carries spec.burnIn = true so S31-B can
//   route it through the ASS burn-in path (exporter.js buildAssSubtitleFile)
//   instead of the plain file download (cuesToSrtProfiled/cuesToVtt).

import { profileById } from './subtitles.js';

// ===========================================================================
// TARGET REGISTRY
//
// Meaning of each target (documented per task-63):
//   master4k / master1080 - MASTER exports: full-timeline renders at the
//     canonical delivery sizes (3840x2160 / 1920x1080). No fit: the timeline
//     aspect is the source of truth for a master.
//   vertical916 / vertical1080 - VERTICAL reframe exports: 9:16 (1080x1920)
//     and 1:1 (1080x1080) repurposing targets that honor the S24 fit
//     mechanism - fit:'blur' is the conservative no-crop reframe (blurred
//     fill behind the whole source frame), mirroring
//     SHORT_PIPELINE_DEFAULTS.fit and the cli cmdExport aspect-differs
//     default. The GUI may still downgrade a vertical job to no-reframe when
//     the project aspect already matches.
//   subsSrt / subsVtt / subsBurned - SUBTITLE-FILE deliverables produced by
//     the S30 profiled generators (subtitles.js): srt/vtt via the download
//     path, ass via the burn-in path. Each carries the resolved profile id so
//     the GUI can feed cuesToSrtProfiled / the ASS builder the right per-
//     script line limits.
//
// Registry keys ARE the target ids. Fields beyond the task-63 minimum
// (kind, doc) are additive metadata for the GUI; the required keys match the
// spec exactly.
// ===========================================================================

export const PACK_TARGETS = {
  master4k: {
    id: 'master4k', kind: 'video', name: '4K Master',
    width: 3840, height: 2160, quality: 'high',
    doc: 'Full-timeline 4K (3840x2160) master render.'
  },
  master1080: {
    id: 'master1080', kind: 'video', name: '1080p Master',
    width: 1920, height: 1080, quality: 'high',
    doc: 'Full-timeline 1080p (1920x1080) master render.'
  },
  vertical916: {
    id: 'vertical916', kind: 'video', name: 'Vertical 9:16',
    width: 1080, height: 1920, quality: 'high', fit: 'blur',
    doc: '9:16 reframe export (Shorts/Reels/TikTok); S24 blur-fit reframe.'
  },
  vertical1080: {
    id: 'vertical1080', kind: 'video', name: 'Square 1:1',
    width: 1080, height: 1080, quality: 'high', fit: 'blur',
    doc: '1:1 reframe export (IG feed); S24 blur-fit reframe.'
  },
  subsSrt: {
    id: 'subsSrt', kind: 'subs', name: 'SRT subtitles',
    format: 'srt',
    doc: 'Subtitle file deliverable via the S30 profiled SRT generator.'
  },
  subsVtt: {
    id: 'subsVtt', kind: 'subs', name: 'VTT subtitles',
    format: 'vtt',
    doc: 'Subtitle file deliverable via the S30 profiled VTT generator.'
  },
  subsBurned: {
    id: 'subsBurned', kind: 'subs', name: 'Burned-in subs',
    format: 'ass', burnIn: true,
    doc: 'ASS burn-in subtitle deliverable (subs baked into the video).'
  }
};

export const PACK_TARGET_IDS = Object.keys(PACK_TARGETS);

// Deterministic category ordering: masters -> verticals -> subs. Within a
// category the REGISTRY order wins (canonical deliverable order: 4K before
// 1080p, 9:16 before 1:1, srt before vtt before burned); the input index only
// breaks ties between duplicate entries of the same target. A caller listing
// targets in any order still gets a reproducible plan.
const CATEGORY_RANK = {
  master4k: 0, master1080: 0,
  vertical916: 1, vertical1080: 1,
  subsSrt: 2, subsVtt: 2, subsBurned: 2
};
const REGISTRY_INDEX = Object.fromEntries(PACK_TARGET_IDS.map((id, i) => [id, i]));

// ===========================================================================
// DEFAULT PACKS
//
// weeklyBundle - the "14 deliverables/week" starter: both masters, the 9:16
//   vertical and an SRT subs deliverable.
// socialPack - the quick social drop: 9:16 vertical with burned-in subs.
// The GUI (S31-B) feeds pack.targets into publishPackPlan as opts.targets;
// a pack id is NOT accepted by publishPackPlan itself (targets are the only
// input channel, keeping the engine dumb and total).
// ===========================================================================

export const DEFAULT_PACKS = {
  weeklyBundle: {
    name: 'Weekly bundle',
    targets: ['master4k', 'master1080', 'vertical916', 'subsSrt'],
    notes: '4K master + 1080p master + 9:16 vertical + SRT subs: the standard weekly deliverable set.'
  },
  socialPack: {
    name: 'Social pack',
    targets: ['vertical916', 'subsBurned'],
    notes: '9:16 vertical with burned-in subs: the quick Shorts/Reels drop.'
  }
};

export const PACK_IDS = Object.keys(DEFAULT_PACKS);

// ===========================================================================
// helpers
// ===========================================================================

const BAD_NAME_CHARS = /[\\/:*?"<>|\x00-\x1F\x7F]/g;

// Filename-safe token: lowercased, illegal characters become '-', whitespace
// and collapsed '-' runs trimmed, capped. Mirrors shortspipeline.js slugify's
// intent (the S24 targetName convention). Never returns ''.
function sanitizeToken(text, fallback) {
  const s = String(text == null ? '' : text)
    .toLowerCase()
    .replace(BAD_NAME_CHARS, '-')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return s || fallback;
}

// Collision-safe name builder (the shortsBatchPaths pattern): first use of a
// base name wins, repeats get -2, -3, ... suffixes. Pure over the seen set.
function uniqueName(base, seen) {
  let name = base;
  let n = 2;
  while (seen.has(name)) { name = `${base}-${n}`; n++; }
  seen.add(name);
  return name;
}

// ===========================================================================
// publishPackPlan
// ===========================================================================

// publishPackPlan(project, opts) -> { jobs, warnings }
//
// project: project-shaped object (used ONLY for the default naming prefix -
//   junk/absent projects warn and fall back, never throw).
// opts: {
//   targets: [targetId, ...],          // registry ids; unknown ids warn + skip
//   naming: { prefix?, separator?, date? },
//   subtitleProfile?: string           // S30 profile id for subs jobs
// }
//
// Returns jobs in deterministic order (masters -> verticals -> subs, input
// order stable within a category):
//   { targetId, name, spec, order }
//   video spec: { width, height, quality, fit? }
//   subs  spec: { format, profile?, burnIn? }
// order is the 0-based position in the jobs array. Naming: prefix + target +
// optional date slug joined by separator (defaults '-', prefix from the
// project name slug or 'project'); duplicate names get -2/-3 suffixes.
//
// Junk tolerance: unknown/non-string target ids warn + skip; empty/absent
// targets yield empty jobs; junk opts/project warn instead of throwing; an
// unknown subtitleProfile warns (via the subtitles.js warning channel) and
// resolves to 'genericSrt'.
export function publishPackPlan(project, rawOpts = {}) {
  const warnings = [];
  const o = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const p = (project && typeof project === 'object') ? project : null;
  if (!p) warnings.push('project missing or junk - using the default naming prefix');

  // ---- naming options ----
  const naming = (o.naming && typeof o.naming === 'object') ? o.naming : {};
  const sep = sanitizeToken(
    typeof naming.separator === 'string' ? naming.separator : '-', ''
  ) || '-';
  const prefix = (typeof naming.prefix === 'string' && naming.prefix.trim())
    ? sanitizeToken(naming.prefix, 'project')
    : sanitizeToken(p && p.name, 'project');
  const dateToken = (typeof naming.date === 'string' && naming.date.trim())
    ? sanitizeToken(naming.date, '')
    : '';

  // ---- subtitle profile (subs jobs only) ----
  // Empty/absent stays absent (the GUI then uses the generator default);
  // unknown ids warn through the established profileById channel and resolve
  // to 'genericSrt' so every subs job still carries a VALID profile id.
  let profileId = null;
  const rawProfile = o.subtitleProfile;
  if (rawProfile !== undefined && rawProfile !== null && String(rawProfile).trim() !== '') {
    profileId = profileById(rawProfile, warnings).id;
  }

  // ---- target collection (input order preserved; junk warns + skips) ----
  const rawTargets = Array.isArray(o.targets) ? o.targets : null;
  if (o.targets !== undefined && !Array.isArray(o.targets)) {
    warnings.push('opts.targets is not an array - plan is empty');
  }
  const entries = [];
  for (const id of (rawTargets || [])) {
    const key = typeof id === 'string' ? id.trim() : '';
    const target = key ? PACK_TARGETS[key] : null;
    if (!target) {
      // label non-string junk by its value so the warning stays diagnosable
      const label = (typeof id === 'string' ? key : String(id)).slice(0, 40);
      warnings.push(`unknown pack target "${label}" - skipped`);
      continue;
    }
    entries.push({ targetId: key, target });
  }

  // ---- deterministic ordering: masters -> verticals -> subs ----
  const sorted = entries
    .map((e, i) => ({ ...e, i }))
    .sort((a, b) =>
      CATEGORY_RANK[a.targetId] - CATEGORY_RANK[b.targetId] ||
      REGISTRY_INDEX[a.targetId] - REGISTRY_INDEX[b.targetId] ||
      a.i - b.i);

  // ---- job building (collision-safe names) ----
  const seen = new Set();
  const jobs = sorted.map(({ targetId, target }, order) => {
    const name = uniqueName(
      [prefix, targetId, dateToken].filter(Boolean).join(sep), seen
    );
    const spec = target.kind === 'subs'
      ? {
          format: target.format,
          ...(profileId ? { profile: profileId } : {}),
          ...(target.burnIn ? { burnIn: true } : {})
        }
      : {
          width: target.width,
          height: target.height,
          quality: target.quality,
          ...(target.fit ? { fit: target.fit } : {})
        };
    return { targetId, name, spec, order };
  });

  return { jobs, warnings };
}

// ===========================================================================
// SPRINT 31B (task-69): GUI-SIDE PURE HELPERS
//
// Appended (never edited above - the S31-A engine contract is frozen) for the
// Publish pack GUI in app.js. Same module contract as everything above: pure
// ESM, no DOM, no node: imports, deterministic, inputs never mutated. These
// are the pieces the dialog/queue wiring needs that are NOT about turning
// (project, opts) into a plan:
//
//   packTargetGroups()            - the checkbox layout buckets (masters /
//                                   verticals / subs), derived from the
//                                   registry so a new target never needs the
//                                   GUI to know about it.
//   packDefaultPrefix(project)    - the dialog's default naming prefix: the
//                                   slugified project name ('project' junk
//                                   fallback - the SAME sanitizeToken rules
//                                   publishPackPlan applies, so what the input
//                                   shows is what the plan produces).
//   packSanitizeTargetList(raw)   - dedupe + registry-filter an arbitrary id
//                                   list (persisted custom presets can carry
//                                   junk from an older prefs file).
//   packCustomPresetNormalize(raw)- one persisted custom preset -> { name,
//                                   targets } or null when it has no valid
//                                   target (the GUI skips + counts it).
//   packVideoQueueSettings(job, opts)     - the S31-A COMPOSITION CONTRACT
//                                   made callable: a video job -> the exact
//                                   enqueueExports settings object
//                                   ({ format, quality, loudnorm, ducking,
//                                   width, height, fps?, fitOverride,
//                                   encoder?, encoderPreset? }). spec.fit
//                                   rides as fitOverride; fps is OPTIONAL and
//                                   supplied at queue time by the GUI
//                                   (fpsForExport(), mirroring S24) - absent
//                                   means the exporter falls back to the
//                                   project fps. quality 'high' = CRF 18
//                                   (exporter.js crfMap), the social-upload
//                                   default the registry bakes in.
//   packBurnInQueueSettings(job, opts)    - the same mapping for a subsBurned
//                                   job: a QUEUE video render (the burn-in
//                                   path - the exporter's runJob already
//                                   renders job.project with subtitles
//                                   baked when the snapshot forces
//                                   subtitleStyle.on), WITHOUT width/height/
//                                   fitOverride: the engine's subsBurned spec
//                                   carries no geometry, so the render keeps
//                                   the project's own frame (the GUI
//                                   documents this in the dialog).
//   packBatchPaths(jobs, opts)    - dir + job.name + ext per job (the
//                                   shortsBatchPaths composition; the engine
//                                   already made the names collision-safe, so
//                                   no extra dedupe pass is needed).
// ===========================================================================

// Checkbox layout buckets, derived from the registry (masters -> verticals ->
// subs, canonical registry order inside each bucket). Deterministic.
export function packTargetGroups() {
  const groups = { masters: [], verticals: [], subs: [] };
  for (const id of PACK_TARGET_IDS) {
    const target = PACK_TARGETS[id];
    if (target.kind === 'subs') groups.subs.push(id);
    else if (CATEGORY_RANK[id] === 1) groups.verticals.push(id);
    else groups.masters.push(id);
  }
  return groups;
}

// The dialog's default naming prefix: the slugified project name under the
// SAME sanitizeToken rules publishPackPlan uses (junk/absent -> 'project').
export function packDefaultPrefix(project) {
  const p = (project && typeof project === 'object') ? project : null;
  return sanitizeToken(p && p.name, 'project');
}

// Registry-filter + dedupe an arbitrary id list, input order preserved.
// Non-string entries are dropped silently (the persisted-prefs path already
// warned elsewhere; publishPackPlan is the channel that toasts unknown ids).
export function packSanitizeTargetList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id !== 'string') continue;
    const key = id.trim();
    if (!PACK_TARGETS[key] || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

// One persisted custom preset (ui-prefs publishPacks entry) -> a normalized
// { name, targets }, or null when it carries no valid target (the GUI skips
// it and counts the drop). Name is trimmed + capped, '' allowed (the GUI
// labels unnamed presets 'Custom').
export function packCustomPresetNormalize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const targets = packSanitizeTargetList(raw.targets);
  if (!targets.length) return null;
  const name = (typeof raw.name === 'string' && raw.name.trim())
    ? raw.name.trim().slice(0, 40)
    : '';
  return { name, targets };
}

// Shared base for the two queue-settings mappers: the keys every pack video
// render carries. fps/encoder are OPTIONAL queue-time supplies (absent ->
// the key is omitted and the exporter falls back: project fps / x264).
function packQueueBase(rawOpts, quality) {
  const o = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const settings = {
    format: typeof o.format === 'string' && o.format ? o.format : 'mp4',
    quality: typeof quality === 'string' && quality ? quality : 'high',
    loudnorm: o.loudnorm === true,
    ducking: o.ducking === true
  };
  if (Number.isFinite(o.fps) && o.fps > 0) settings.fps = Math.round(o.fps);
  if (typeof o.encoder === 'string' && o.encoder.trim()) settings.encoder = o.encoder.trim();
  if (typeof o.encoderPreset === 'string' && o.encoderPreset.trim()) settings.encoderPreset = o.encoderPreset.trim();
  return settings;
}

function isPackJob(job) {
  return !!(job && typeof job === 'object' && job.spec && typeof job.spec === 'object');
}

// A video job -> the enqueueExports settings object (S31-A composition
// contract): spec.width/height -> settings.width/height, spec.quality ->
// settings.quality, spec.fit -> settings.fitOverride. Returns null for a
// subs job, a burn-in job (use packBurnInQueueSettings) or junk.
export function packVideoQueueSettings(job, rawOpts) {
  if (!isPackJob(job)) return null;
  const spec = job.spec;
  if (spec.burnIn === true || !Number.isFinite(spec.width) || !Number.isFinite(spec.height)) return null;
  const settings = packQueueBase(rawOpts, spec.quality);
  settings.width = Math.max(2, Math.round(spec.width));
  settings.height = Math.max(2, Math.round(spec.height));
  settings.fitOverride = typeof spec.fit === 'string' && spec.fit ? spec.fit : null;
  return settings;
}

// A subsBurned job -> the enqueueExports settings object for the burn-in
// RENDER: same base as the video mapping but NO width/height/fitOverride -
// the engine's subsBurned spec carries no geometry, so the queue renders the
// project's own frame (the GUI snapshot forces subtitleStyle.on so the subs
// bake in; the exporter's existing drawtext/ASS burn-in path does the rest -
// no exporter change). Returns null for any other job kind or junk.
export function packBurnInQueueSettings(job, rawOpts) {
  if (!isPackJob(job)) return null;
  if (job.spec.burnIn !== true) return null;
  return packQueueBase(rawOpts, 'high');
}

// dir + job.name + '.' + ext per job (the shortsBatchPaths composition).
// Job names are already collision-safe (the engine's -2/-3 suffixes), so the
// paths need no extra dedupe. Junk jobs fall back to 'pack-job'; a missing
// dir yields a bare relative name. Deterministic.
export function packBatchPaths(jobs, rawOpts) {
  const o = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const dir = typeof o.dir === 'string' ? o.dir : '';
  const sep = (o.sep === '/' || o.sep === '\\')
    ? o.sep
    : (dir.indexOf('\\') >= 0 ? '\\' : '/');
  const ext = (typeof o.ext === 'string' && o.ext) ? o.ext.replace(/^\.+/, '') : 'mp4';
  const list = Array.isArray(jobs) ? jobs : [];
  return list.map((j) => {
    const name = (j && typeof j.name === 'string' && j.name) ? j.name : 'pack-job';
    return dir ? `${dir}${sep}${name}.${ext}` : `${name}.${ext}`;
  });
}