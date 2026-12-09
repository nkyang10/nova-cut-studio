// renderer/js/autocut.js - auto-cut engine: silence detection + ripple trim planning.
// Pure ESM, import-safe from BOTH the renderer (DOM) and the headless CLI (cli/core
// mirror via NOVACUT_CORE). No DOM access, no top-level node: imports - the only
// node: dependency (child_process, inside detectSilences) is loaded lazily so the
// module can be parsed/imported in a browser bundle without breaking.
//
// Clip semantics mirror renderer/js/store.js:
//   clip.start / clip.duration  -> TIMELINE seconds
//   clip.inPoint                -> SOURCE seconds into the media file
//   clip.speed                  -> playback rate; used source duration = duration * speed
//   used source range           -> [inPoint, inPoint + duration * speed]
// silencesByMedia entries are SOURCE seconds of the corresponding media file.

export const AUTO_CUT_DEFAULTS = {
  thresholdDb: -35,   // silencedetect noise threshold (dB)
  minSilenceSec: 0.5, // minimum silence length the detector reports
  padSec: 0.1,        // air kept around speech: the cut is trimmed inward by padSec
                      // from the detected silence on each side (a trailing silence
                      // is padded on the left side only - S1.5 tail trim), and a
                      // silence too short to keep the left-side air is never cut
  maxCutSec: 10,      // silences longer than this are skipped (with a warning)
  minClipSec: 0.35    // a cut is only made when the remaining fragments on BOTH sides
                      // of the cut stay at least this long (timeline-independent,
                      // measured in source seconds)
};

const EPS = 1e-9;

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const num = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);

// ---------- silencedetect stderr parsing ----------

// Parse FFmpeg silencedetect stderr output. Understands lines such as
//   [silencedetect @ 000001f2499ae000] silence_start: 1.234
//   [silencedetect @ 000001f2499ae000] silence_end: 5.678 | silence_duration: 4.444
// Tolerant of banner/progress/blank/unknown lines. A trailing silence_start with no
// matching silence_end is closed at opts.mediaDuration when provided (finite and >
// start), otherwise dropped. Returns [{ start, end, duration }] sorted by start.
export function parseSilenceDetect(text, opts = {}) {
  const out = [];
  let pendingStart = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const startM = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/);
    const endM = line.match(/silence_end:\s*(-?\d+(?:\.\d+)?)/);
    if (startM) {
      const s = parseFloat(startM[1]);
      if (Number.isFinite(s)) pendingStart = s;
    }
    if (endM) {
      const e = parseFloat(endM[1]);
      if (pendingStart !== null && Number.isFinite(e) && e > pendingStart) {
        out.push({ start: r6(pendingStart), end: r6(e), duration: r6(e - pendingStart) });
      }
      pendingStart = null;
    }
  }
  const mediaDuration = Number.isFinite(Number(opts.mediaDuration)) ? Number(opts.mediaDuration) : null;
  if (pendingStart !== null && mediaDuration !== null && mediaDuration > pendingStart) {
    out.push({ start: r6(pendingStart), end: r6(mediaDuration), duration: r6(mediaDuration - pendingStart) });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

// ---------- detection (node/CLI side only; lazily imports child_process) ----------

function runCollect(spawn, bin, args) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(bin, args, { windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stderr: String(err) });
      return;
    }
    let stderr = '';
    p.stderr.on('data', d => { stderr += d; });
    if (p.stdout) p.stdout.on('data', () => { /* discard */ });
    p.on('close', code => resolve({ code, stderr }));
    p.on('error', err => resolve({ code: -1, stderr: String(err) }));
  });
}

// Run ffmpeg silencedetect over a media file and return the detected silences.
// Rejects with the stderr tail on nonzero exit / spawn failure.
export async function detectSilences({
  ffmpegPath, mediaPath,
  thresholdDb = AUTO_CUT_DEFAULTS.thresholdDb,
  minSilenceSec = AUTO_CUT_DEFAULTS.minSilenceSec,
  mediaDuration // optional: close a trailing silence at this source duration
} = {}) {
  if (!ffmpegPath || !mediaPath) throw new Error('detectSilences: ffmpegPath and mediaPath are required');
  const { spawn } = await import('node:child_process');
  const args = [
    '-hide_banner', '-i', String(mediaPath),
    '-af', `silencedetect=noise=${num(thresholdDb, AUTO_CUT_DEFAULTS.thresholdDb)}dB:d=${num(minSilenceSec, AUTO_CUT_DEFAULTS.minSilenceSec)}`,
    '-f', 'null', '-'
  ];
  const { code, stderr } = await runCollect(spawn, ffmpegPath, args);
  if (code !== 0) {
    throw new Error(`silencedetect failed (exit ${code}): ${String(stderr).slice(-400)}`);
  }
  return parseSilenceDetect(stderr, { mediaDuration });
}

// ---------- planning (pure) ----------

// Merge overlapping/adjacent silence intervals; returns NEW intervals (no mutation).
function mergeSilences(list) {
  const sorted = (Array.isArray(list) ? list : [])
    .filter(s => s && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)) && Number(s.end) > Number(s.start))
    .map(s => ({ start: Number(s.start), end: Number(s.end) }))
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end + EPS) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

// Build an auto-cut plan from timeline clips + per-media silence maps.
// Pure: inputs are never mutated.
//
// Returns:
//   ops      [{ clipId, inPoint, duration }] - one entry per KEPT fragment, in
//            source order. inPoint is the fragment's absolute SOURCE start;
//            duration is TIMELINE seconds (source delta / speed). Clips without
//            cuts get a single identity op, so ops describes the full new geometry.
//   shifts   [{ clipId, start }] - new TIMELINE start for every clip that begins
//            after a cut on its track (ripple left by removed timeline seconds).
//   cuts     [{ clipId, inPoint, duration, start, end, removedSec, trailing }]
//            (Sprint 29A) - one entry per planned CUT region, the review-list
//            input for reviewAutoCutPlan. inPoint is the cut's SOURCE start;
//            duration/removedSec are TIMELINE seconds (equal by construction);
//            start/end are the cut's TIMELINE bounds on the CURRENT (pre-ripple)
//            timeline (the clip's own start + the cut's source offset - where
//            the cut sits today, independent of other cuts' accept/reject order).
//            Sorted by clipId (stable: source order within a clip).
//   removedSec  total TIMELINE seconds removed by all cuts
//   cutCount    number of cut regions applied
//   warnings    human-readable strings (e.g. silences exceeding maxCutSec or
//               overlapping a protected pause)
//   endBefore   (extra, informational) max(start + duration) over all clips -
//               lets summarizePlan derive the new timeline end without opts
//
// opts.protectedPauses (Sprint 29A: Auto Cut Review Flow): a BY-MEDIA MAP
// mirroring silencesByMedia - { [mediaId]: [{start, end}, ...] } in SOURCE
// seconds (the shape store.protectedPausesFor returns). CONTRACT DECISION
// (documented): a map rather than a flat [{mediaId, start, end}] array because
// it mirrors silencesByMedia 1:1 - both are per-media source-second region
// maps, and the planner looks up one media at a time. Each region is expanded
// by padSec on BOTH sides; a silence overlapping the expanded region
// (positive-length intersection) is NEVER cut - it is skipped with a warning
// (the check runs before maxCutSec, so protection takes precedence). Junk
// regions are filtered silently here; the store/validate write+load paths
// normalize on the way in.
export function planAutoCut({ clips, silencesByMedia }, opts = {}) {
  const padSec = Math.max(0, num(opts.padSec, AUTO_CUT_DEFAULTS.padSec));
  const minClipSec = Math.max(0, num(opts.minClipSec, AUTO_CUT_DEFAULTS.minClipSec));
  const maxCutSec = Math.max(EPS, num(opts.maxCutSec, AUTO_CUT_DEFAULTS.maxCutSec));

  const warnings = [];
  const ops = [];
  const shifts = [];
  const allCuts = []; // Sprint 29A: cut regions (review-list input)
  let cutCount = 0;
  let removedSec = 0; // timeline seconds

  // Protected-pause lookup: normalized once per mediaId, each region expanded
  // by padSec on both sides; `raw` keeps the unpadded region for the warning
  // message. null when the media has no (usable) protected pauses.
  const protRaw = opts.protectedPauses && typeof opts.protectedPauses === 'object'
    && !Array.isArray(opts.protectedPauses) ? opts.protectedPauses : null;
  const protCache = new Map();
  const protListFor = (mediaId) => {
    if (!protRaw) return null;
    if (!protCache.has(mediaId)) {
      const res = normalizeProtectedPauseList(protRaw[mediaId]);
      protCache.set(mediaId, res.pauses.length
        ? res.pauses.map(p => ({ start: p.start - padSec, end: p.end + padSec, raw: p }))
        : null);
    }
    return protCache.get(mediaId);
  };

  const byTrack = new Map();
  for (const clip of Array.isArray(clips) ? clips : []) {
    if (!clip || !clip.id) continue;
    const key = clip.trackId ?? '';
    if (!byTrack.has(key)) byTrack.set(key, []);
    byTrack.get(key).push(clip);
  }

  let endBefore = 0;
  for (const trackClips of byTrack.values()) {
    trackClips.sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
    let removedBefore = 0; // timeline seconds removed by earlier clips on this track
    for (const clip of trackClips) {
      const start = Number(clip.start) || 0;
      const speedRaw = Number(clip.speed);
      const speed = Number.isFinite(speedRaw) && speedRaw > 0 ? speedRaw : 1;
      const duration = Math.max(0, Number(clip.duration) || 0);
      const inPoint = Math.max(0, Number(clip.inPoint) || 0);
      const srcDur = duration * speed;          // used SOURCE duration
      const usedStart = inPoint;
      const usedEnd = inPoint + srcDur;
      endBefore = Math.max(endBefore, start + duration);

      // (a)+(b)+(d): merged silences of this clip's media, clipped to the used
      // source range; each becomes a candidate cut region padded inward by
      // padSec so a little air stays around the speech (never eat into speech).
      const candidates = []; // { start, end, trailing } in SOURCE seconds
      for (const s of mergeSilences(silencesByMedia?.[clip.mediaId])) {
        const cs = Math.max(s.start, usedStart);
        const ce = Math.min(s.end, usedEnd);
        if (!(ce > cs)) continue; // (e) outside the clip's used source range
        // Sprint 29A: a silence overlapping a protected pause (expanded by
        // padSec on both sides) is NEVER cut - skip with a warning. The check
        // runs before maxCutSec so protection takes precedence.
        const prot = protListFor(clip.mediaId);
        if (prot) {
          const hit = prot.find(p => ce > p.start && cs < p.end);
          if (hit) {
            warnings.push(`clip ${clip.id}: silence ${r6(s.start)}-${r6(s.end)}s overlaps protected pause ${r6(hit.raw.start)}-${r6(hit.raw.end)}s - skipped`);
            continue;
          }
        }
        if (ce - cs > maxCutSec) {
          warnings.push(`clip ${clip.id}: silence ${r6(s.start)}-${r6(s.end)}s is longer than maxCutSec ${maxCutSec}s - skipped`);
          continue;
        }
        // S1.5: a silence whose (unpadded) source end reaches the end of the used
        // range is trailing dead air - trim the tail, keeping padSec on the left
        // side only (the cut consumes to the end; no right-side pad).
        const trailing = ce >= usedEnd - EPS;
        const cutStart = cs + padSec;
        const cutEnd = trailing ? ce : ce - padSec;
        if (!(cutEnd > cutStart)) continue; // too short to keep the left-side air
        candidates.push({ start: cutStart, end: cutEnd, trailing });
      }
      // (c) a cut is only made when the remaining fragments on both sides of it
      // stay >= minClipSec. Fragments are bounded by the used range and the
      // neighbouring candidate cuts (candidates are disjoint and sorted, so a
      // single forward pass is conservative: dropping one only widens others).
      // Trailing cuts are exempt from the right-side check: the right fragment
      // may be zero-length (tail trim). A trailing cut is always the last
      // candidate, since nothing can start after the used range end.
      const cuts = [];
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const leftBound = i > 0 ? candidates[i - 1].end : usedStart;
        if (c.start - leftBound < minClipSec - EPS) continue;
        if (!c.trailing) {
          const rightBound = i < candidates.length - 1 ? candidates[i + 1].start : usedEnd;
          if (rightBound - c.end < minClipSec - EPS) continue;
        }
        cuts.push(c);
      }

      // Sprint 29A: the cut regions themselves (review-list input). Timeline
      // bounds are computed on the CURRENT (pre-ripple) timeline: the clip's
      // own start plus the cut's source offset, so a review UI can point at
      // where each cut sits today regardless of other cuts' verdicts.
      for (const c of cuts) {
        const durTl = (c.end - c.start) / speed;
        const tlStart = start + (c.start - usedStart) / speed;
        allCuts.push({
          clipId: clip.id,
          inPoint: r6(c.start),
          duration: r6(durTl),
          start: r6(tlStart),
          end: r6(tlStart + durTl),
          removedSec: r6(durTl),
          trailing: !!c.trailing
        });
      }

      // Kept fragments in SOURCE seconds; timeline values via /speed.
      const fragments = [];
      let cursor = usedStart;
      let removedSrc = 0;
      for (const c of cuts) {
        if (c.start > cursor + EPS) fragments.push({ start: cursor, end: c.start });
        removedSrc += c.end - c.start;
        cursor = c.end;
      }
      if (usedEnd > cursor + EPS) fragments.push({ start: cursor, end: usedEnd });

      if (cuts.length === 0) {
        // unchanged clip: single identity op so ops covers the full geometry
        ops.push({ clipId: clip.id, inPoint: r6(inPoint), duration: r6(duration) });
      } else {
        for (const f of fragments) {
          ops.push({
            clipId: clip.id,
            inPoint: r6(f.start),
            duration: r6((f.end - f.start) / speed)
          });
        }
      }

      const removedTimeline = removedSrc / speed;
      cutCount += cuts.length;
      removedSec += removedTimeline;
      // ripple: clips that begin after a cut on this track shift left
      if (removedBefore > EPS) {
        shifts.push({ clipId: clip.id, start: r6(start - removedBefore) });
      }
      removedBefore += removedTimeline;
    }
  }

  // stable, readable ordering
  ops.sort((a, b) => String(a.clipId).localeCompare(String(b.clipId)));
  shifts.sort((a, b) => String(a.clipId).localeCompare(String(b.clipId)));
  allCuts.sort((a, b) => String(a.clipId).localeCompare(String(b.clipId))); // stable: source order within a clip

  return { ops, shifts, cuts: allCuts, removedSec: r6(removedSec), cutCount, warnings, endBefore: r6(endBefore) };
}

// ---------- summary ----------

// { cuts, removedSec, keptSec, newDurationSec }.
// keptSec = sum of op durations (timeline seconds of kept media).
// newDurationSec: the new timeline end, derived from opts.durationBefore when
// given (finite), else from plan.endBefore (carried by planAutoCut); ops+shifts
// alone cannot fix an absolute end because original clip starts are not part of
// the contract fields. null when no base is available.
export function summarizePlan(plan, opts = {}) {
  const p = plan && typeof plan === 'object' ? plan : {};
  const ops = Array.isArray(p.ops) ? p.ops : [];
  const cuts = Number(p.cutCount) || 0;
  const removedSec = Number(p.removedSec) || 0;
  const keptSec = r6(ops.reduce((acc, op) => acc + (Number(op.duration) || 0), 0));
  let base = null;
  if (Number.isFinite(Number(opts.durationBefore))) base = Number(opts.durationBefore);
  else if (Number.isFinite(Number(p.endBefore))) base = Number(p.endBefore);
  const newDurationSec = base === null ? null : r6(Math.max(0, base - removedSec));
  return { cuts, removedSec: r6(removedSec), keptSec, newDurationSec };
}

// ---------- protected pauses (Sprint 29A: Auto Cut Review Flow) ----------
// A protected pause is a SOURCE-second region [{start, end}] of one media file
// that Auto Cut must never cut through (expanded by padSec on both sides by
// planAutoCut). Storage lives on the media entry (media.protectedPauses, see
// store.js) - the regions are properties of one media file, mirroring the
// silencesByMedia source-second contract. Caps + repair helpers live HERE
// (the multicam.js/mediaorg.js precedent: validate.js and the store write APIs
// share them, so a loaded entry and a freshly written one have the same shape).
export const PROTECTED_PAUSE_MAX = 64; // cap per media entry

// Region numbers accept finite numbers and non-empty numeric strings only
// (the validate.js toNum policy: booleans/null/empty strings are junk).
const regionNum = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

// Normalize ONE protected-pause region. Returns { start, end } (r6-rounded) or
// null for junk: non-object, non-finite/empty start/end, end <= start, or a
// region that vanishes under clamping. start is clamped to >= 0; when
// opts.duration is finite and > 0, end (and start) are clamped to it. Pure:
// the input object is never mutated.
export function normalizeProtectedPause(region, opts = {}) {
  if (!region || typeof region !== 'object' || Array.isArray(region)) return null;
  const s = regionNum(region.start);
  const e = regionNum(region.end);
  if (s === null || e === null) return null;
  let start = Math.max(0, s);
  let end = e;
  const dur = regionNum(opts.duration);
  if (dur !== null && dur > 0) {
    end = Math.min(end, dur);
    start = Math.min(start, dur);
  }
  if (!(end > start + EPS)) return null; // empty or inverted after clamping
  return { start: r6(start), end: r6(end) };
}

// Normalize a protected-pause LIST (the validate.js load path + defensive
// callers). Returns { pauses, warnings }: pauses are { id, start, end }
// SORTED by start (stable - equal starts keep input order); id is the raw
// entry's non-empty string id passed through, else null (the caller assigns:
// store addProtectedPause via uid(), validate.js via ensureId). Junk entries
// are dropped with a warning; regions are clamped to opts.duration when finite
// (warning on any change); the list is capped at PROTECTED_PAUSE_MAX - the
// EARLIEST regions win (sort first, then slice, warning on a drop).
// Already-normalized input round-trips unchanged (byte stability).
export function normalizeProtectedPauseList(list, opts = {}) {
  const warnings = [];
  const dur = regionNum(opts.duration);
  const clampDur = dur !== null && dur > 0 ? dur : null;
  if (!Array.isArray(list)) {
    if (list !== undefined && list !== null) warnings.push('protectedPauses is not an array; ignored.');
    return { pauses: [], warnings };
  }
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push('Dropped a protected pause that is not an object.');
      continue;
    }
    const s = regionNum(raw.start);
    const e = regionNum(raw.end);
    if (s === null || e === null) {
      warnings.push(`Dropped a protected pause with a non-finite or empty start/end (${String(raw.start)}-${String(raw.end)}).`);
      continue;
    }
    if (!(e > s)) {
      warnings.push(`Dropped a protected pause with end <= start (${s}-${s}s).`);
      continue;
    }
    let start = Math.max(0, s);
    let end = e;
    if (clampDur !== null) {
      end = Math.min(end, clampDur);
      start = Math.min(start, clampDur);
      if (start !== s || end !== e) {
        warnings.push(`Protected pause ${r6(s)}-${r6(e)}s clamped to [0, ${r6(clampDur)}].`);
      }
      if (!(end > start + EPS)) {
        warnings.push(`Dropped a protected pause (${r6(s)}-${r6(e)}s) fully outside [0, ${r6(clampDur)}].`);
        continue;
      }
    }
    const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
    out.push({ id, start: r6(start), end: r6(end) });
  }
  out.sort((a, b) => a.start - b.start); // stable
  if (out.length > PROTECTED_PAUSE_MAX) {
    warnings.push(`Too many protected pauses (${out.length}); kept the first ${PROTECTED_PAUSE_MAX}.`);
    out.length = PROTECTED_PAUSE_MAX;
  }
  return { pauses: out, warnings };
}

// ---------- sensitivity presets (Sprint 29A: Auto Cut Review Flow) ----------
// Calibration rationale (documented per the task; values sit inside the
// store.setAutoCutOpts clamps: thresholdDb -60..-20, minSilenceSec 0.2..3):
//  - talkinghead = AGGRESSIVE silence removal. Dry, close-mic'd speech at a
//    consistent level: pauses between phrases are dead time. A -25 dB floor
//    classifies room tone as silence, and the 0.35 s minimum catches quick
//    breath gaps - the most and shortest cuts of the three.
//  - vlog = MODERATE. B-roll and music beds carry intentional pauses; the
//    engine defaults (-35 dB / 0.5 s) cut obvious dead air while musical
//    beats and short breaths survive.
//  - podcast = CONSERVATIVE. Conversation naturally holds thinking beats and
//    breath pauses; a -45 dB floor flags only clear gaps and the 0.8 s minimum
//    keeps short "um" pauses intact.
export const AUTOCUT_PRESETS = {
  talkinghead: { thresholdDb: -25, minSilenceSec: 0.35 },
  vlog:        { thresholdDb: -35, minSilenceSec: 0.5 },
  podcast:     { thresholdDb: -45, minSilenceSec: 0.8 }
};

// Exact-id lookup (trimmed, case-insensitive). null for anything else -
// callers (e.g. the CLI --presets flag) turn a miss into a usage error.
export function presetById(id) {
  if (typeof id !== 'string') return null;
  const key = id.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(AUTOCUT_PRESETS, key) ? AUTOCUT_PRESETS[key] : null;
}

// ---------- review list (Sprint 29A: Auto Cut Review Flow) ----------
// reviewAutoCutPlan(plan) turns a planAutoCut result into a REVIEW STATE: one
// item per planned cut region (plan.cuts), pre-accepted, plus a summary. Pure:
// the plan is never mutated; items carry defensive number normalization so a
// hand-built plan cannot poison the state. Item shape:
//   { id, clipId, inPoint, duration, start, end, removedSec, accepted }
//   id          deterministic `cut-<clipId>-<n>` (n = 0-based index of the cut
//               within its clip, in source order - stable across runs)
//   clipId      the source clip the cut belongs to
//   inPoint     SOURCE seconds: the cut region's start in the media
//   duration    TIMELINE seconds: the cut region's duration (= removedSec)
//   start/end   TIMELINE seconds on the CURRENT (pre-ripple) timeline
//   removedSec  TIMELINE seconds this cut removes
//   accepted    review verdict; the initial state accepts everything
// summary: { count, accepted, rejected, clips, removedSec, removedSecAccepted }
const revNum = (v) => (Number.isFinite(Number(v)) ? r6(Number(v)) : 0);

function summarizeReviewItems(items) {
  let accepted = 0;
  let removedSec = 0;
  let removedSecAccepted = 0;
  const clips = new Set();
  for (const it of items) {
    if (it.accepted) { accepted++; removedSecAccepted += it.removedSec; }
    removedSec += it.removedSec;
    clips.add(it.clipId);
  }
  return {
    count: items.length,
    accepted,
    rejected: items.length - accepted,
    clips: clips.size,
    removedSec: r6(removedSec),
    removedSecAccepted: r6(removedSecAccepted)
  };
}

export function reviewAutoCutPlan(plan) {
  const cuts = Array.isArray(plan && plan.cuts) ? plan.cuts : [];
  const perClip = new Map();
  const items = [];
  for (const c of cuts) {
    if (!c || c.clipId == null) continue;
    const n = perClip.get(c.clipId) || 0;
    perClip.set(c.clipId, n + 1);
    items.push({
      id: `cut-${c.clipId}-${n}`,
      clipId: c.clipId,
      inPoint: revNum(c.inPoint),
      duration: revNum(c.duration),
      start: revNum(c.start),
      end: revNum(c.end),
      removedSec: revNum(c.removedSec),
      accepted: true
    });
  }
  return { items, summary: summarizeReviewItems(items) };
}

// Batch review helpers: PURE functions over a review state (the shape
// reviewAutoCutPlan returns). acceptAll/rejectAll always return a NEW state
// (new items array, new item objects, recomputed summary); the input state is
// never mutated. toggleItem(state, id) flips one item's verdict the same way;
// an unknown/missing id is a documented no-op that returns the SAME state
// reference (nothing changed, nothing to copy).
function reviewStateFrom(items) {
  return { items, summary: summarizeReviewItems(items) };
}

export function acceptAll(state) {
  const items = Array.isArray(state && state.items) ? state.items : [];
  return reviewStateFrom(items.map(it => ({ ...it, accepted: true })));
}

export function rejectAll(state) {
  const items = Array.isArray(state && state.items) ? state.items : [];
  return reviewStateFrom(items.map(it => ({ ...it, accepted: false })));
}

export function toggleItem(state, id) {
  const items = Array.isArray(state && state.items) ? state.items : [];
  const key = id == null ? null : String(id);
  let idx = -1;
  if (key !== null) {
    for (let i = 0; i < items.length; i++) {
      if (items[i] && items[i].id === key) { idx = i; break; }
    }
  }
  if (idx < 0) return state; // unknown id: no-op, same reference
  const next = items.slice();
  next[idx] = { ...items[idx], accepted: !items[idx].accepted };
  return reviewStateFrom(next);
}