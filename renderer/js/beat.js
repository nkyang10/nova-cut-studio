// beat.js - offline beat / onset detection for promo montages.
// Pure DSP helpers (no DOM, no dependencies) so they can be unit-tested and
// reused by the headless CLI. The renderer feeds in decoded PCM samples from
// an AudioContext; the CLI can decode with ffmpeg and pass a Float32Array.

const DEFAULT_FRAME = 1024;
const DEFAULT_HOP = 512;

function rmsOf(samples, start, length) {
  let sum = 0;
  const end = Math.min(samples.length, start + length);
  if (end <= start) return 0;
  for (let i = start; i < end; i++) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / (end - start));
}

// Energy envelope + positive-difference onset strength.
export function energyEnvelope(samples, sampleRate, opts = {}) {
  const frame = Math.max(64, Math.round(opts.frameSize || DEFAULT_FRAME));
  const hop = Math.max(32, Math.round(opts.hopSize || DEFAULT_HOP));
  const env = [];
  for (let i = 0; i + frame <= samples.length; i += hop) {
    env.push(rmsOf(samples, i, frame));
  }
  const flux = new Array(env.length).fill(0);
  for (let i = 1; i < env.length; i++) {
    flux[i] = Math.max(0, env[i] - env[i - 1]);
  }
  const frameRate = sampleRate / hop;
  return { env, flux, frameRate };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Pick local maxima of the onset strength envelope.
export function pickOnsets(flux, frameRate, opts = {}) {
  const minGap = Math.max(0.12, Number(opts.minGap) || 0.18); // seconds
  const gapFrames = Math.max(1, Math.round(minGap * frameRate));
  const window = Math.max(4, Math.round(frameRate * 1.5));
  const sensitivity = Number.isFinite(Number(opts.sensitivity)) ? Number(opts.sensitivity) : 1.4;

  const onsets = [];
  for (let i = 1; i < flux.length; i++) {
    const from = Math.max(0, i - window), to = Math.min(flux.length, i + window + 1);
    let sum = 0;
    for (let k = from; k < to; k++) sum += flux[k];
    const mean = sum / (to - from);
    const threshold = mean * sensitivity + 1e-5;
    if (flux[i] < threshold) continue;
    // local maximum within the min-gap neighbourhood
    let isMax = true;
    for (let k = Math.max(1, i - gapFrames); k <= Math.min(flux.length - 1, i + gapFrames); k++) {
      if (flux[k] > flux[i]) { isMax = false; break; }
    }
    if (!isMax) continue;
    if (onsets.length && (i - onsets[onsets.length - 1]) / frameRate < minGap) {
      // keep the stronger of two close onsets
      if (flux[i] > flux[onsets[onsets.length - 1]]) onsets[onsets.length - 1] = i;
      continue;
    }
    onsets.push(i);
  }
  return onsets.map(i => i / frameRate);
}

// Estimate a tempo from inter-onset intervals, folded into 60..190 BPM.
export function estimateBpm(onsets) {
  if (!Array.isArray(onsets) || onsets.length < 4) return 0;
  const gaps = [];
  for (let i = 1; i < onsets.length; i++) {
    const g = onsets[i] - onsets[i - 1];
    if (g >= 0.25 && g <= 1.5) gaps.push(g);
  }
  if (gaps.length < 3) return 0;
  let bpm = 60 / median(gaps);
  while (bpm < 60) bpm *= 2;
  while (bpm > 190) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

// Full analysis: onsets + tempo + a regular beat grid anchored on the first onset.
export function detectBeats(samples, sampleRate, opts = {}) {
  const data = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  const sr = Number(sampleRate) || 48000;
  if (data.length < 2048) {
    return { ok: false, bpm: 0, beats: [], onsets: [], duration: data.length / sr, reason: 'audio too short' };
  }
  const { flux, frameRate } = energyEnvelope(data, sr, opts);
  const onsets = pickOnsets(flux, frameRate, opts);
  const bpm = estimateBpm(onsets);
  const duration = data.length / sr;
  const beats = [];
  if (bpm > 0) {
    const period = 60 / bpm;
    // anchor the grid on the first onset so cuts land on the groove
    const anchor = onsets.length ? onsets[0] : 0;
    for (let t = anchor; t <= duration + 1e-6; t += period) beats.push(Math.round(t * 1000) / 1000);
    // snap each grid point to a nearby onset when one is very close
    for (let i = 0; i < beats.length; i++) {
      let best = beats[i], bestD = period * 0.28;
      for (const o of onsets) {
        const d = Math.abs(o - beats[i]);
        if (d < bestD) { bestD = d; best = o; }
      }
      beats[i] = Math.round(best * 1000) / 1000;
    }
    // enforce strictly increasing times after snapping
    for (let i = 1; i < beats.length; i++) {
      if (beats[i] <= beats[i - 1] + 0.05) beats[i] = Math.round((beats[i - 1] + period) * 1000) / 1000;
    }
  } else {
    // no clear pulse: fall back to a 2s grid so montage still works
    for (let t = 0; t <= duration + 1e-6; t += 2) beats.push(Math.round(t * 1000) / 1000);
  }
  return {
    ok: onsets.length >= 4,
    bpm,
    beats,
    onsets,
    duration,
    reason: onsets.length >= 4 ? null : 'no clear beat detected - using a steady grid'
  };
}

export function nearestBeat(t, beats) {
  if (!Array.isArray(beats) || !beats.length) return Number(t) || 0;
  let best = beats[0], bestD = Math.abs(beats[0] - t);
  for (const b of beats) {
    const d = Math.abs(b - t);
    if (d < bestD) { bestD = d; best = b; }
  }
  return best;
}

export function beatsInRange(beats, from, to) {
  if (!Array.isArray(beats)) return [];
  return beats.filter(b => b >= from - 1e-9 && b <= to + 1e-9);
}

// Down-sample a Float32Array to `buckets` peak values (0..1) for waveform UIs.
export function peaks(samples, buckets = 400) {
  const n = Math.max(1, Math.round(buckets));
  const out = new Array(n).fill(0);
  const data = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  if (!data.length) return out;
  const step = data.length / n;
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * step), to = Math.min(data.length, Math.floor((i + 1) * step));
    let peak = 0;
    for (let k = from; k < to; k++) {
      const v = Math.abs(data[k]);
      if (v > peak) peak = v;
    }
    out[i] = Math.round(peak * 1000) / 1000;
  }
  return out;
}
