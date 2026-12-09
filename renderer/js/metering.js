// metering.js - Sprint 65A: the Audio Metering engine. Pure ESM,
// DEPENDENCY-FREE BY CONTRACT (imports nothing - the same contract
// audiochain.js/wordtiming.js follow): text parsing + arg shaping only. The
// GUI/main process runs FFmpeg; this module turns its stderr text into
// structured readings for a meter display.
//
// SAMPLE PROVENANCE (house pattern: pin parsers against REAL filter output):
// every sample format below was captured with the bundled
// FFmpeg 6.1.1-essentials build (node_modules/ffmpeg-static) against
// testmedia/clip1.mp4 (aac mono 44.1 kHz) using the house analysis arg shape
// (main.js media:silences / media:scenes pattern):
//   ffmpeg -hide_banner -i <src> -af <filter> -f null -
// and read from STDERR - all three filters log their statistics at INFO level
// on stderr, exactly like silencedetect/showinfo. The test suite embeds the
// captured excerpts verbatim (hermetic: it never spawns a process).
//
//   ebur128      - per-frame "t: ... M: ... S: ... I: ... LUFS ..." lines
//                  (FTPK/TPK dBFS appended when peak=true) plus a final
//                  "Summary:" block: Integrated loudness (I), Loudness range
//                  (LRA), and - with peak=true - a "True peak: Peak:" entry.
//   astats       - one "[Parsed_astats_0 @ ...] <Key>: <value>" block per
//                  channel ("Channel: N") then an "Overall" block; keys used
//                  here: DC offset, Peak level dB, RMS level dB, RMS peak dB,
//                  RMS trough dB, Number of samples.
//   volumedetect - "n_samples: N", "mean_volume: X dB", "max_volume: X dB"
//                  plus histogram_* lines (ignored). NOTE: a stream-side
//                  artifact can emit "n_samples: 0" before the audio one
//                  (observed on the bundled build) - every metric here is
//                  LAST-OCCURRENCE-WINS for that reason.
//
// METER-STATE CONTRACT - readMeter(kind, text) normalizes any kind's raw
// text into ONE display shape { kind, lufs, peak, rms }:
//   lufs  integrated loudness in LUFS (ebur128 only; astats/volumedetect
//         measure raw dBFS, no K-weighting -> null, never a fake LUFS).
//         Fallback chain: integrated -> last short-term -> last momentary.
//   peak  sample/true-peak level in dBFS: ebur128 true peak (peak=true),
//         astats "Peak level dB", volumedetect "max_volume".
//   rms   RMS-style level in dBFS: astats "RMS level dB"; volumedetect
//         "mean_volume" (a time-averaged RMS-like surrogate - documented,
//         NOT K-weighted); ebur128 has no RMS -> always null.
//   All values are numbers or null (null = "no reading", the meter clamps);
//   non-finite dB tokens ("-inf" - ffmpeg's digital-silence / not-yet-measured
//   marker) normalize to null so a meter never sees Infinity.
//
// JUNK TOLERANCE (house pattern: malformed/partial ffmpeg output never
// throws, it degrades to documented nulls):
//   - empty/garbage text -> every field null (shortTermLufs/channels []),
//   - a missing Summary block -> parseEbur128 falls back to per-frame values
//     (integrated = last finite I, true peak = max finite TPK),
//   - astats without an "Overall" block -> aggregate across channel blocks
//     (peak/rms/rmsPeak = max, rmsTrough = min, dcOffset = first channel,
//     numberOfSamples = null),
//   - metric lines before any Channel/Overall marker are ignored.
//
// meterArgs(kind, src?) shapes the FFmpeg argv (frozen array) that produces
// each reading. With src it embeds '-i', src (full argv, same order as the
// main.js analysis handlers); without src it returns the argv minus the
// input pair so a caller can prepend '-i', <path> itself. Output is read from
// stderr - feed it straight into the matching parser.
const NUM = '-?\\d+(?:\\.\\d+)?';
const NUM_OR_INF = `(-?${NUM}|-inf|inf)`;

// Local helpers (dependency-free contract: no util.js import).
const dbNum = (token) => {
  if (token == null) return null;
  const n = Number(token);
  return Number.isFinite(n) ? n : null; // -inf/inf/NaN -> null (see header)
};
const deepFreeze = (o) => {
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(o);
};

export const METER_KINDS = Object.freeze(['ebur128', 'astats', 'volumedetect']);

// The filter string each kind needs. ebur128 carries peak=true: without it
// the Summary has no "True peak" entry and per-frame lines lose FTPK/TPK
// (verified on the bundled 6.1.1 build), and true peak is this engine's
// headline reading.
export const METER_FILTERS = Object.freeze({
  ebur128: 'ebur128=peak=true',
  astats: 'astats',
  volumedetect: 'volumedetect'
});

function requireKind(kind, fnName) {
  if (typeof kind !== 'string' || !METER_KINDS.includes(kind)) {
    throw new Error(`${fnName}: unknown meter kind ${JSON.stringify(kind)} (expected ${METER_KINDS.join('|')})`);
  }
  return kind;
}

// ---------- 1a. ebur128 ---------------------------------------------------
// parseEbur128(text) -> { integratedLufs, shortTermLufs, truePeak,
//                         lastMomentaryLufs, lraLufs }
// shortTermLufs: EVERY finite per-frame S value in log order (ffmpeg emits
// one line per ~100 ms; "-inf" warm-up frames are skipped - they are the
// "not measured yet" marker, not a reading). truePeak prefers the Summary
// entry and falls back to the max finite per-frame TPK. Values are kept
// exactly as printed (no rounding: ffmpeg already prints 1 decimal).
export function parseEbur128(text) {
  const s = String(text == null ? '' : text);
  const shortTermLufs = [];
  let lastMomentaryLufs = null;
  let lastFrameI = null;
  let maxTpk = null;
  let integratedLufs = null;
  let lraLufs = null;
  let truePeak = null;
  let section = ''; // Summary subsection: '' | 'integrated' | 'lra' | 'truepeak'
  for (const line of s.split(/\r?\n/)) {
    if (/\bSummary\s*:/.test(line)) { section = ''; continue; }
    if (/Integrated loudness\s*:/.test(line)) { section = 'integrated'; continue; }
    if (/Loudness range\s*:/.test(line)) { section = 'lra'; continue; }
    if (/True peak\s*:/.test(line)) { section = 'truepeak'; continue; }
    if (section === 'integrated') {
      const m = line.match(new RegExp(`I:\\s*${NUM_OR_INF}\\s*LUFS`));
      if (m) { integratedLufs = dbNum(m[1]); continue; }
    } else if (section === 'lra') {
      const m = line.match(new RegExp(`LRA:\\s*${NUM_OR_INF}\\s*LU`));
      if (m) { lraLufs = dbNum(m[1]); continue; }
    } else if (section === 'truepeak') {
      const m = line.match(new RegExp(`Peak:\\s*${NUM_OR_INF}\\s*dBFS`));
      if (m) { truePeak = dbNum(m[1]); continue; }
    }
    // Per-frame line: "t: 0.4  TARGET:-23 LUFS  M: -21.8 S: -21.7  I: -21.8 LUFS ... FTPK/TPK"
    // (warm-up frames print "M:-120.7" with no space after the colon, so the
    // guards are colon-only and the value regexes carry \s*.)
    if (/M:/.test(line) && /S:/.test(line)) {
      const mm = line.match(new RegExp(`M:\\s*${NUM_OR_INF}\\s+S:\\s*${NUM_OR_INF}\\s+I:\\s*${NUM_OR_INF}\\s+LUFS`));
      if (mm) {
        const mVal = dbNum(mm[1]);
        const sVal = dbNum(mm[2]);
        const iVal = dbNum(mm[3]);
        if (mVal !== null) lastMomentaryLufs = mVal;
        if (sVal !== null) shortTermLufs.push(sVal);
        if (iVal !== null) lastFrameI = iVal;
      }
      const tpk = line.match(new RegExp(`TPK:\\s*${NUM_OR_INF}\\s*dBFS`));
      if (tpk) {
        const v = dbNum(tpk[1]);
        if (v !== null && (maxTpk === null || v > maxTpk)) maxTpk = v;
      }
    }
  }
  // Documented fallbacks: a Summary-less (partial/killed) run still yields a
  // reading from the per-frame stream.
  if (integratedLufs === null) integratedLufs = lastFrameI;
  if (truePeak === null) truePeak = maxTpk;
  return deepFreeze({ integratedLufs, shortTermLufs, truePeak, lastMomentaryLufs, lraLufs });
}

// ---------- 1b. astats ----------------------------------------------------
// parseAstats(text) -> { peakLevel, rmsLevel, rmsPeak, rmsTrough, dcOffset,
//                        numberOfSamples, channels }
// Overall-block values win; without an Overall block the channel blocks are
// aggregated (max for peak/rms/rmsPeak, min for rmsTrough, first channel's
// dcOffset, numberOfSamples null - it is Overall-only). channels is
// [{ index, peakLevel, rmsLevel, rmsPeak, dcOffset }] in log order.
const ASTATS_KEYS = Object.freeze({
  dcOffset: /DC offset:\s*(-?\d+(?:\.\d+)?|-inf)/,
  peakLevel: new RegExp(`Peak level dB:\\s*${NUM_OR_INF}`),
  rmsLevel: new RegExp(`RMS level dB:\\s*${NUM_OR_INF}`),
  rmsPeak: new RegExp(`RMS peak dB:\\s*${NUM_OR_INF}`),
  rmsTrough: new RegExp(`RMS trough dB:\\s*${NUM_OR_INF}`)
});
export function parseAstats(text) {
  const s = String(text == null ? '' : text);
  const channels = [];
  let current = null; // active block: a channel record or the overall record
  const overall = { dcOffset: null, peakLevel: null, rmsLevel: null, rmsPeak: null, rmsTrough: null, numberOfSamples: null };
  for (const line of s.split(/\r?\n/)) {
    if (!/Parsed_astats|\S/.test(line)) continue; // cheap skip of blank lines
    const ch = line.match(/Channel:\s*(\d+)/);
    if (ch) {
      current = { index: Number(ch[1]), dcOffset: null, peakLevel: null, rmsLevel: null, rmsPeak: null };
      channels.push(current);
      continue;
    }
    if (/Overall\s*$/.test(line.replace(/\[[^\]]*\]/g, ''))) { current = overall; continue; }
    if (!current) continue; // metric before any block marker: ignored (header)
    for (const [key, re] of Object.entries(ASTATS_KEYS)) {
      const m = line.match(re);
      if (m) { current[key] = dbNum(m[1]); break; }
    }
    const ns = line.match(/Number of samples:\s*(-?\d+)/);
    if (ns && current === overall) overall.numberOfSamples = Number(ns[1]);
  }
  let out = { ...overall };
  if (out.peakLevel === null && out.rmsLevel === null && out.rmsPeak === null && out.dcOffset === null && channels.length > 0) {
    // No Overall block: aggregate the channel blocks (documented fallback).
    const pick = (key, cmp) => channels.reduce((acc, c) => {
      if (c[key] === null) return acc;
      return acc === null ? c[key] : cmp(c[key], acc);
    }, null);
    out.peakLevel = pick('peakLevel', Math.max);
    out.rmsLevel = pick('rmsLevel', Math.max);
    out.rmsPeak = pick('rmsPeak', Math.max);
    out.rmsTrough = pick('rmsTrough', Math.min);
    out.dcOffset = channels[0].dcOffset;
  }
  return deepFreeze({
    peakLevel: out.peakLevel,
    rmsLevel: out.rmsLevel,
    rmsPeak: out.rmsPeak,
    rmsTrough: out.rmsTrough,
    dcOffset: out.dcOffset,
    numberOfSamples: out.numberOfSamples,
    channels: deepFreeze(channels.map(c => ({
      index: c.index, peakLevel: c.peakLevel, rmsLevel: c.rmsLevel, rmsPeak: c.rmsPeak, dcOffset: c.dcOffset
    })))
  });
}

// ---------- 1c. volumedetect -----------------------------------------------
// parseVolumedetect(text) -> { maxVolume, meanVolume, nSamples }
// All metrics LAST-OCCURRENCE-WINS (the bundled build can emit a stream-side
// "n_samples: 0" artifact before the audio measurement - see header).
export function parseVolumedetect(text) {
  const s = String(text == null ? '' : text);
  let maxVolume = null;
  let meanVolume = null;
  let nSamples = null;
  for (const line of s.split(/\r?\n/)) {
    const mv = line.match(new RegExp(`max_volume:\\s*${NUM_OR_INF}\\s*dB`));
    if (mv) maxVolume = dbNum(mv[1]);
    const av = line.match(new RegExp(`mean_volume:\\s*${NUM_OR_INF}\\s*dB`));
    if (av) meanVolume = dbNum(av[1]);
    const ns = line.match(/n_samples:\s*(-?\d+)/);
    if (ns) nSamples = Number(ns[1]);
  }
  return deepFreeze({ maxVolume, meanVolume, nSamples });
}

// ---------- 2. meter-state contract ----------------------------------------
// readMeter(kind, text) -> { kind, lufs, peak, rms } (frozen; all values
// number|null). Junk text degrades to nulls, never throws (header). An
// unknown kind is a programming error and throws.
export function readMeter(kind, text) {
  requireKind(kind, 'readMeter');
  if (kind === 'ebur128') {
    const r = parseEbur128(text);
    const lastShort = r.shortTermLufs.length > 0 ? r.shortTermLufs[r.shortTermLufs.length - 1] : null;
    // Documented fallback chain: integrated -> last short-term -> momentary.
    const lufs = r.integratedLufs !== null ? r.integratedLufs : (lastShort !== null ? lastShort : r.lastMomentaryLufs);
    return deepFreeze({ kind, lufs, peak: r.truePeak, rms: null });
  }
  if (kind === 'astats') {
    const r = parseAstats(text);
    return deepFreeze({ kind, lufs: null, peak: r.peakLevel, rms: r.rmsLevel });
  }
  // volumedetect: mean_volume is the RMS-like surrogate (header contract).
  const r = parseVolumedetect(text);
  return deepFreeze({ kind, lufs: null, peak: r.maxVolume, rms: r.meanVolume });
}

// ---------- 3. ffmpeg arg shaping ------------------------------------------
// meterArgs(kind, src?) -> frozen argv (header contract). Same flag order as
// the main.js analysis handlers: ['-hide_banner', '-i', src, '-af', filter,
// '-f', 'null', '-']; with src omitted the '-i', src pair is left out.
export function meterArgs(kind, src) {
  requireKind(kind, 'meterArgs');
  const args = ['-hide_banner'];
  if (src !== undefined && src !== null) {
    if (typeof src !== 'string' || src.trim() === '') {
      throw new Error(`meterArgs: src must be a non-empty string when provided (got ${JSON.stringify(src)})`);
    }
    args.push('-i', src);
  }
  args.push('-af', METER_FILTERS[kind], '-f', 'null', '-');
  return Object.freeze(args);
}