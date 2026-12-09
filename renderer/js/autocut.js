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
//   removedSec  total TIMELINE seconds removed by all cuts
//   cutCount    number of cut regions applied
//   warnings    human-readable strings (e.g. silences exceeding maxCutSec)
//   endBefore   (extra, informational) max(start + duration) over all clips -
//               lets summarizePlan derive the new timeline end without opts
export function planAutoCut({ clips, silencesByMedia }, opts = {}) {
  const padSec = Math.max(0, num(opts.padSec, AUTO_CUT_DEFAULTS.padSec));
  const minClipSec = Math.max(0, num(opts.minClipSec, AUTO_CUT_DEFAULTS.minClipSec));
  const maxCutSec = Math.max(EPS, num(opts.maxCutSec, AUTO_CUT_DEFAULTS.maxCutSec));

  const warnings = [];
  const ops = [];
  const shifts = [];
  let cutCount = 0;
  let removedSec = 0; // timeline seconds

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

  return { ops, shifts, removedSec: r6(removedSec), cutCount, warnings, endBefore: r6(endBefore) };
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