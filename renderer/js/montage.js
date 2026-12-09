// montage.js - turns a pile of clips into a ready-to-post promo montage.
// Pure planning logic (no DOM, no store access) so the same rules power the
// GUI dialog, the CLI and the unit tests. The caller applies the plan.

export const MIN_SHOT = 0.4;
export const MAX_SHOT = 12;

function clampNum(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

// Choose how long the next shot should be, optionally locked to the music.
export function nextShotLength(cursor, shotSeconds, beats, minShot) {
  const target = clampNum(shotSeconds, MIN_SHOT, MAX_SHOT);
  const min = Math.max(MIN_SHOT, Number(minShot) || target * 0.6);
  if (!Array.isArray(beats) || beats.length < 2) return target;
  let boundary = null;
  for (const b of beats) {
    if (b <= cursor + 1e-6) continue;
    if (b - cursor >= min) { boundary = b; break; }
  }
  if (boundary == null) return target;
  const len = boundary - cursor;
  if (len > target * 1.8) return target; // beat too far away, keep the rhythm steady
  return Math.max(MIN_SHOT, Math.round(len * 1000) / 1000);
}

/**
 * Plan a montage.
 * @param {object} opts
 * @param {Array<{mediaId:string,kind?:string,duration?:number,name?:string}>} opts.items
 * @param {number} [opts.shotSeconds=2]  target shot length
 * @param {number[]} [opts.beats]        beat times (seconds) for beat-synced cuts
 * @param {string} [opts.transition='fade']
 * @param {number} [opts.transitionDuration=0.35]
 * @param {number} [opts.startAt=0]
 * @param {boolean} [opts.loopItems=true] repeat the item list to fill the music
 * @param {number[]} [opts.beatRange]   [from,to] beat range to fill (beat-sync mode)
 * @param {number} [opts.duration]      target length (e.g. the music bed); loops items
 *                                      until this point. Without it a montage is one
 *                                      pass over the items.
 * @returns {{clips:Array, total:number, shots:number, beatSynced:boolean}}
 */
export function planMontage(opts = {}) {
  const items = Array.isArray(opts.items) ? opts.items.filter(Boolean) : [];
  const startAt = Math.max(0, Number(opts.startAt) || 0);
  const shotSeconds = clampNum(opts.shotSeconds == null ? 2 : opts.shotSeconds, MIN_SHOT, MAX_SHOT);
  const beats = Array.isArray(opts.beats) ? opts.beats.filter(b => Number.isFinite(b)).slice().sort((a, b) => a - b) : [];
  const transition = typeof opts.transition === 'string' && opts.transition ? opts.transition : 'fade';
  const beatSynced = !!opts.beatSync && beats.length > 1;
  const range = Array.isArray(opts.beatRange) && opts.beatRange.length === 2
    ? [Math.max(0, Number(opts.beatRange[0]) || 0), Number(opts.beatRange[1])]
    : null;
  const targetDuration = Number(opts.duration) > 0 ? Number(opts.duration) : null;
  // Fill the music (explicit duration, the beat range, or the last beat). With no
  // target the montage is a single pass over the items instead of 500 shots.
  let endTime = range && Number.isFinite(range[1]) && range[1] > 0 ? range[1] : null;
  if (endTime == null) endTime = targetDuration;
  if (endTime == null && beatSynced) endTime = beats[beats.length - 1];
  const loopItems = opts.loopItems !== false && endTime != null;

  if (!items.length) return { clips: [], total: 0, shots: 0, beatSynced };

  const usable = items.filter(it => it.duration == null || Number(it.duration) > 0);
  if (!usable.length) return { clips: [], total: 0, shots: 0, beatSynced };

  const clips = [];
  let cursor = startAt;
  let index = 0;
  const maxShots = 500;
  const wantedTransition = clampNum(opts.transitionDuration == null ? 0.35 : opts.transitionDuration, 0.1, 3);
  let guard = 0;
  while (clips.length < maxShots && guard++ < 20000) {
    if (endTime != null && cursor >= endTime - 0.05) break;
    const item = usable[index % usable.length];
    if (index >= usable.length && !loopItems) break;

    const srcDur = Number(item.duration);
    const isImage = item.kind === 'image';

    // Beat-synced mode makes the NEXT cut land exactly on a beat: the shot is
    // extended by the transition overlap so start + duration - overlap = beat.
    let shot;
    let plannedTransition = null;
    if (beatSynced) {
      const minShot = Math.max(MIN_SHOT, shotSeconds * 0.55);
      let boundary = null;
      for (const b of beats) {
        if (b <= cursor + minShot - 1e-6) continue;
        boundary = b;
        break;
      }
      if (boundary != null && boundary - cursor <= shotSeconds * 1.8) {
        const gap = boundary - cursor;
        let td = Math.min(wantedTransition, Math.round(gap * 0.4 * 1000) / 1000);
        const dur = gap + td;
        td = Math.min(wantedTransition, Math.round(dur * 0.4 * 1000) / 1000);
        shot = gap + td;
        plannedTransition = td;
      } else {
        shot = nextShotLength(cursor, shotSeconds, beats, shotSeconds * 0.55);
      }
    } else {
      shot = shotSeconds;
    }

    if (!isImage && Number.isFinite(srcDur) && srcDur > 0) {
      shot = Math.min(shot, srcDur);
    }
    if (endTime != null) shot = Math.min(shot, endTime - cursor);
    if (!(shot >= MIN_SHOT)) break;

    // keep the shot inside the source, centred when the source is long enough
    let inPoint = 0;
    if (!isImage && Number.isFinite(srcDur) && srcDur > shot) {
      inPoint = Math.round(((srcDur - shot) / 2) * 1000) / 1000;
    }
    const duration = Math.round(shot * 1000) / 1000;
    const maxOverlap = Math.round(duration * 0.4 * 1000) / 1000;
    const transitionDuration = plannedTransition != null
      ? Math.max(0.1, Math.min(plannedTransition, maxOverlap))
      : Math.max(0.1, Math.min(wantedTransition, maxOverlap));

    clips.push({
      mediaId: item.mediaId,
      start: Math.round(cursor * 1000) / 1000,
      inPoint,
      duration,
      transition: null,
      _transitionToNext: transitionDuration
    });

    cursor = Math.round((cursor + duration - transitionDuration) * 1000) / 1000;
    index++;
  }

  // attach outgoing transitions (the last clip never carries one)
  for (let i = 0; i < clips.length - 1; i++) {
    clips[i].transition = { type: transition, duration: clips[i]._transitionToNext };
    delete clips[i]._transitionToNext;
  }
  if (clips.length) delete clips[clips.length - 1]._transitionToNext;

  const total = clips.length ? Math.round((clips[clips.length - 1].start + clips[clips.length - 1].duration) * 1000) / 1000 : 0;
  return { clips, total, shots: clips.length, beatSynced };
}

// Suggest a shot length from the detected tempo: 2 beats per shot by default.
export function shotLengthForBpm(bpm, beatsPerShot = 2) {
  const b = Number(bpm);
  if (!(b > 0)) return 2;
  const perBeat = 60 / b;
  const n = clampNum(beatsPerShot, 0.5, 8);
  return Math.round(clampNum(perBeat * n, MIN_SHOT, MAX_SHOT) * 100) / 100;
}

// =====================================================================
// S38-A (task-73) - Beat-synced cutting (phase-5 research signal N24:
// Canva Beat Sync / vidio.ai productized beat-synced montages). One
// addition on top of the S7 montage engine above:
//
//   montageToBeats()  turns beat times (beat.js beatGrid output, or any
//                     sorted array of seconds) into a beat-aligned
//                     montage plan: cuts land ON beats, clips cycle
//                     through clipCount media slots.
//
// PLAN-SHAPE COMPATIBILITY (the applier contract, read from planMontage +
// store.js applyMontage): the returned object EXTENDS planMontage's
// return { clips, total, shots, beatSynced } with a `warnings` string
// array; plan.clips entries are EXACTLY the { mediaId, start, inPoint,
// duration, transition } objects applyMontage() consumes (inPoint 0,
// transition null on the last clip), so the plan can be handed to
// applyMontage(trackId, plan) - or to anything that reads planMontage
// output - unchanged. Unknown extra keys (warnings) are ignored by the
// applier.
//
// BEAT MAPPING (how cuts land on beats): the plan is laid out by
// planMontage itself in beatSync mode, so every cut lands ON a beat: the
// first clip starts at startAt (default 0) and its outgoing transition is
// the overlap that makes
//     start + duration - transition.duration === the next beat time
// (ms-exact, planMontage's r3 rounding), each subsequent clip starts at
// the previous cut, and clips cycle through clipCount media slots
// (index % clipCount) until the last beat (or opts.durationSec). The
// last clip carries no transition and may extend past the final beat by
// its transition overlap, clamped to the plan end (planMontage
// semantics). shotSeconds is RAISED (with a warning) when the sparsest
// beat gap cannot reach a beat within planMontage's 1.8x window - beat
// alignment wins over the nominal clip length.
// =====================================================================

/**
 * Plan a beat-synced montage: cuts on beats, clips cycled.
 *
 * @param {object} args
 * @param {number[]} args.beatTimes        beat times in seconds (beat.js
 *                                         beatGrid output; non-finite,
 *                                         negative and duplicate entries are
 *                                         dropped with a warning)
 * @param {number} args.clipCount          number of distinct media slots to
 *                                         cycle through (integer >= 1;
 *                                         invalid values THROW - planners
 *                                         fail loudly, planAngleSwitches
 *                                         precedent)
 * @param {number} [args.clipDurationSec]  nominal/target shot length
 *                                         (default 2, clamped MIN_SHOT..MAX_SHOT;
 *                                         raised when beat gaps are sparse)
 * @param {object} [args.opts]
 * @param {string[]} [args.opts.mediaIds]  real project media ids to cycle
 *                                         over the clipCount slots (shorter
 *                                         lists cycle; absent -> placeholder
 *                                         ids `beatshot_0..` with a warning -
 *                                         map them before applying)
 * @param {string} [args.opts.transition='fade']
 * @param {number} [args.opts.transitionDuration=0.35]
 * @param {number} [args.opts.startAt=0]
 * @param {number} [args.opts.durationSec]  cap the plan length (e.g. the
 *                                         music bed); default: fill to the
 *                                         last beat
 * @returns {{clips:Array, total:number, shots:number, beatSynced:boolean, warnings:string[]}}
 *          planMontage's shape + warnings; beatSynced false + empty clips
 *          when fewer than 2 distinct beat times are given.
 */
export function montageToBeats(args = {}) {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const { beatTimes, clipCount, clipDurationSec } =
    (args && typeof args === 'object') ? args : {};
  const o = (args && typeof args.opts === 'object' && args.opts) ? args.opts : {};

  const cc = Number(clipCount);
  if (!Number.isInteger(cc) || cc < 1) {
    throw new Error(`montageToBeats: clipCount must be an integer >= 1 (got ${String(clipCount == null ? 'null' : clipCount).slice(0, 20)})`);
  }

  // beats: finite, >= 0, ms-deduped, sorted (planMontage input hygiene)
  if (!Array.isArray(beatTimes)) warn('beatTimes is not an array; treated as empty.');
  const raw = Array.isArray(beatTimes) ? beatTimes : [];
  const beats = [];
  const seen = new Set();
  let dropped = 0;
  for (const bRaw of raw) {
    const b = Number(bRaw);
    if (!Number.isFinite(b) || b < 0) { dropped++; continue; }
    const key = Math.round(b * 1000);
    if (seen.has(key)) { dropped++; continue; }
    seen.add(key);
    beats.push(Math.round(b * 1000) / 1000);
  }
  if (dropped) warn(`dropped ${dropped} non-finite/negative/duplicate beat time(s).`);
  beats.sort((a, b) => a - b);
  if (beats.length < 2) {
    warn('need at least 2 distinct beat times for a beat-synced montage; returning an empty plan.');
    return { clips: [], total: 0, shots: 0, beatSynced: false, warnings };
  }

  // shot length: the requested clip duration, raised when the sparsest beat
  // gap cannot reach a beat within planMontage's 1.8x window. The worst-case
  // cut gap is MIN_SHOT-regime-dependent: minShot = max(MIN_SHOT, 0.55*shot),
  // so the requirement 1.8*shot >= minShot + maxIoI reads
  //   shot < MIN_SHOT/0.55 (minShot = MIN_SHOT):  shot >= (MIN_SHOT+maxIoI)/1.8
  //   shot >= MIN_SHOT/0.55 (minShot = 0.55*shot): shot >= (MIN_SHOT+maxIoI)/1.25
  // The piecewise floor below is the exact smallest satisfying shot; the
  // regime switch sits at need = 1.8*MIN_SHOT/0.55 (~1.3091 s).
  const req = Number(clipDurationSec);
  let shotSeconds = clampNum(Number.isFinite(req) ? req : 2, MIN_SHOT, MAX_SHOT);
  let maxIoI = 0;
  for (let i = 1; i < beats.length; i++) maxIoI = Math.max(maxIoI, beats[i] - beats[i - 1]);
  const need = MIN_SHOT + maxIoI;
  const shotFloor = (need <= 1.3090909090909092 ? need / 1.8 : need / 1.25) + 1e-6;
  // compare with the same epsilon: a shot already AT the floor must not raise
  if (shotFloor > shotSeconds + 1e-6) {
    const raised = Math.min(MAX_SHOT, Math.max(MIN_SHOT, shotFloor));
    warn(`shot length raised from ${Math.round(shotSeconds * 1000) / 1000}s to ${Math.round(raised * 1000) / 1000}s so cuts can land on beats (beat gaps up to ${Math.round(maxIoI * 1000) / 1000}s).`);
    shotSeconds = raised;
  }

  // media slots: opts.mediaIds cycles over the clipCount slots; placeholder
  // ids keep the planner pure when the caller has no media list yet
  const ids = (Array.isArray(o.mediaIds) ? o.mediaIds : [])
    .map(m => (typeof m === 'string' ? m.trim() : ''))
    .filter(Boolean);
  const items = [];
  for (let i = 0; i < cc; i++) {
    // no duration on purpose: the plan must never clamp shots to a source
    // length (inPoint stays 0), so cuts can land exactly on beats
    items.push({ mediaId: ids.length ? ids[i % ids.length] : `beatshot_${i}`, kind: 'video' });
  }
  if (!ids.length) {
    warn('no opts.mediaIds given; plan uses placeholder media ids (beatshot_0..); map them to project media before applying.');
  } else if (ids.length < cc) {
    warn(`opts.mediaIds has ${ids.length} id(s) for ${cc} clip slots; ids cycle.`);
  }

  const plan = planMontage({
    items,
    shotSeconds,
    beats,
    beatSync: true,
    transition: typeof o.transition === 'string' && o.transition ? o.transition : 'fade',
    transitionDuration: o.transitionDuration,
    startAt: o.startAt,
    duration: Number(o.durationSec) > 0 ? Number(o.durationSec) : null,
    loopItems: true
  });
  return { ...plan, warnings };
}
