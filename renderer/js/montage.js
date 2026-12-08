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
