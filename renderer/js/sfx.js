// sfx.js - the built-in sound-effect library (Sprint 5, "Audio Polish Kit").
// Pure ESM, no DOM/node imports: the renderer, the headless CLI and the test
// suite all load the same module. Every effect is synthesised locally by
// FFmpeg lavfi sources (aevalsrc / anoisesrc) - no sample downloads, no
// network, fully offline and deterministic.
//
// Safety model: build(opts) receives NOTHING but numbers. volume/pitch are
// sanitised to finite, clamped values and interpolated through fixed-decimal
// formatters (r2/r3), so no user string can ever reach a filtergraph. The
// lavfi specs and filter chains below are therefore constant templates.
//
// NOTE: main.js (CommonJS, Electron main) mirrors SFX_SPECS for the
// 'sfx:generate' IPC handler; keep the two in sync (tests/sfx.test.mjs pins
// the mirror against this module's default build()).

const SFX_SAMPLE_RATE = 44100;

// fixed-decimal formatters: every interpolated number goes through these, so
// the emitted strings are deterministic and can only ever be plain decimals.
const r2 = (n) => String(Math.round(n * 100) / 100);
const r3 = (n) => String(Math.round(n * 1000) / 1000);

// Sanitise one numeric option: non-numeric/junk falls back, everything else is
// clamped into [lo, hi]. Strings are never trusted - Number('evil') is NaN.
function numOpt(v, fallback, lo, hi) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

// opts contract (all optional):
//   volume: 0..1 output level (default 1)
//   pitch:  0.5..2 frequency multiplier for tonal/band centres (default 1)
function optsOf(opts) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  return { volume: numOpt(o.volume, 1, 0, 1), pitch: numOpt(o.pitch, 1, 0.5, 2) };
}

// Shared tail: every effect lands as 48 kHz stereo fltp on the [sfxout] label
// the rest of the app consumes (exporter-style project media).
const TAIL = 'aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000[sfxout]';

export const SFX_PACK = [
  {
    id: 'whoosh',
    name: 'Whoosh',
    duration: 1.0,
    description: 'Filtered noise sweep - two pink-noise bands crossfaded low-to-high under a swell-and-decay envelope.',
    build(opts = {}) {
      const { volume: v, pitch: p } = optsOf(opts);
      return {
        inputs: [
          `anoisesrc=color=pink:duration=0.8:amplitude=1:seed=11`,
          `anoisesrc=color=pink:duration=0.8:amplitude=1:seed=29`
        ],
        filter: `[0:a]highpass=f=${r2(120 * p)},lowpass=f=${r2(520 * p)}[nl];` +
          `[1:a]highpass=f=${r2(1400 * p)},lowpass=f=${r2(4200 * p)}[nh];` +
          `[nl][nh]acrossfade=d=0.6:c1=tri:c2=tri,` +
          `volume=eval=frame:volume='min(1,t/0.22)*exp(-1.7*t)',` +
          `volume=${r3(3 * v)},` +
          `afade=t=out:st=0.9:d=0.1,${TAIL}`
      };
    }
  },
  {
    id: 'pop',
    name: 'Pop',
    duration: 0.25,
    description: 'Short sine blip with a fast pitch drop and exponential decay - the classic bubble pop.',
    build(opts = {}) {
      const { volume: v, pitch: p } = optsOf(opts);
      // exponential pitch glide 500*p -> ~120*p Hz; phase = integral of f(t)
      return {
        inputs: [
          `aevalsrc='${r3(0.85 * v)}*sin(2*PI*((${r2(500 * p)}/9)*(1-exp(-9*t))+${r2(120 * p)}*t))*exp(-12*t)':d=0.25:s=${SFX_SAMPLE_RATE}`
        ],
        filter: `[0:a]${TAIL}`
      };
    }
  },
  {
    id: 'ding',
    name: 'Ding',
    duration: 1.4,
    description: 'Two-tone bell (880 Hz + 1318.5 Hz partials), each with its own exponential decay.',
    build(opts = {}) {
      const { volume: v, pitch: p } = optsOf(opts);
      return {
        inputs: [
          `aevalsrc='${r3(0.6 * v)}*sin(2*PI*${r2(880 * p)}*t)':d=1.4:s=${SFX_SAMPLE_RATE}`,
          `aevalsrc='${r3(0.35 * v)}*sin(2*PI*${r2(1318.5 * p)}*t)':d=1.4:s=${SFX_SAMPLE_RATE}`
        ],
        filter: `[0:a]volume=eval=frame:volume='exp(-3.2*t)'[d0];` +
          `[1:a]volume=eval=frame:volume='0.85*exp(-4.4*t)'[d1];` +
          `[d0][d1]amix=inputs=2:normalize=0:duration=longest,${TAIL}`
      };
    }
  },
  {
    id: 'rise',
    name: 'Rise',
    duration: 1.2,
    description: 'Ascending sine sweep (exponential glide up) with a soft attack and a fading tail - builds tension.',
    build(opts = {}) {
      const { volume: v, pitch: p } = optsOf(opts);
      // f(t) = 180*p*exp(1.6t): phase = (180p/1.6)*(exp(1.6t)-1)
      return {
        inputs: [
          `aevalsrc='${r3(0.75 * v)}*sin(2*PI*((${r2(180 * p)}/1.6)*(exp(1.6*t)-1)))*min(1,t/0.3)*exp(-0.3*t)':d=1.2:s=${SFX_SAMPLE_RATE}`
        ],
        filter: `[0:a]afade=t=out:st=1.05:d=0.15,${TAIL}`
      };
    }
  },
  {
    id: 'click',
    name: 'Click',
    duration: 0.25,
    description: 'Tiny white-noise transient, band-limited and snapped off in ~30 ms - UI tick / cursor click.',
    build(opts = {}) {
      const { volume: v, pitch: p } = optsOf(opts);
      return {
        inputs: [
          `anoisesrc=color=white:duration=0.25:amplitude=1:seed=42`
        ],
        filter: `[0:a]highpass=f=${r2(1200 * p)},lowpass=f=${r2(9000 * p)},` +
          `volume=eval=frame:volume='${r3(0.8 * v)}*exp(-26*t)',` +
          `afade=t=out:st=0.18:d=0.07,${TAIL}`
      };
    }
  },
  {
    id: 'swipe',
    name: 'Swipe',
    duration: 0.45,
    description: 'Band-passed noise sweep, faster and brighter than the whoosh - quick transitions / page swipes.',
    build(opts = {}) {
      const { volume: v, pitch: p } = optsOf(opts);
      return {
        inputs: [
          `anoisesrc=color=pink:duration=0.35:amplitude=1:seed=17`,
          `anoisesrc=color=pink:duration=0.35:amplitude=1:seed=53`
        ],
        filter: `[0:a]highpass=f=${r2(200 * p)},lowpass=f=${r2(900 * p)}[nl];` +
          `[1:a]highpass=f=${r2(1800 * p)},lowpass=f=${r2(5200 * p)}[nh];` +
          `[nl][nh]acrossfade=d=0.25:c1=tri:c2=tri,` +
          `volume=eval=frame:volume='min(1,t/0.07)*exp(-4.5*t)',` +
          `volume=${r3(3 * v)},` +
          `afade=t=out:st=0.38:d=0.07,${TAIL}`
      };
    }
  }
];

// Public catalogue: id/name/duration/description only - never the builders.
export function listSfx() {
  return SFX_PACK.map(e => ({ id: e.id, name: e.name, duration: e.duration, description: e.description }));
}

export function sfxById(id) {
  if (typeof id !== 'string') return null;
  return SFX_PACK.find(e => e.id === id) || null;
}

export function isValidSfxId(id) {
  return typeof id === 'string' && SFX_PACK.some(e => e.id === id);
}

// Full ffmpeg argv that renders one effect to a WAV (PCM 16-bit). The caller
// owns the process (the CLI pipes it through runFfmpeg, main.js through
// runProcess and prepends '-y'); outPath defaults to 'sfx.wav' in the cwd.
export function sfxGenerateArgs(id, opts = {}) {
  const entry = sfxById(id);
  if (!entry) throw new Error(`unknown sfx id: ${String(id == null ? '' : id).slice(0, 40)}`);
  const o = (opts && typeof opts === 'object') ? opts : {};
  const built = entry.build(o);
  const args = ['-hide_banner'];
  for (const spec of built.inputs) args.push('-f', 'lavfi', '-i', spec);
  args.push('-filter_complex', built.filter, '-map', '[sfxout]', '-c:a', 'pcm_s16le');
  args.push(typeof o.outPath === 'string' && o.outPath ? o.outPath : 'sfx.wav');
  return args;
}