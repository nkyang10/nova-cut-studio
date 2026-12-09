// renderer/js/encoders.js - hardware H.264 encoder detection + argv builders (Sprint 15).
// Pure ESM, import-safe from BOTH the renderer (DOM) and the headless CLI. No DOM
// access, no top-level node: imports - the only node: dependency (child_process,
// inside probeEncoders) is loaded lazily so the module can be parsed/imported in a
// browser bundle without breaking. Module style mirrors renderer/js/autocut.js.
//
// Pipeline contract for the export dialog / CLI:
//   probeEncoders -> rankHardwareEncoders / bestEncoder -> encoderArgs
// bestEncoder picks a hardware encoder (preference order) or falls back to
// ENCODER_FALLBACK (libx264); encoderArgs turns that pick into validated ffmpeg
// argv fragments. NOTE: `ffmpeg -encoders` lists encoders COMPILED INTO the
// build, not devices present - a listed encoder can still fail to initialise at
// runtime (e.g. no matching GPU). Consumers must keep the software fallback
// reachable for runtime init failures.
//
// Quality contract (encoderArgs):
//   - 'low' | 'medium' | 'high'  -> curated per-vendor presets/quantizers.
//   - number                     -> 0..100 quality score (higher = better),
//     clamped into range; quantizers interpolate linearly between the low/high
//     anchors, preset ladders are indexed proportionally. Numeric mode is a
//     continuous scale and does NOT have to land on the bucket values.
//   - null/undefined/''          -> 'medium'. Anything else (other strings,
//     non-finite numbers, objects, booleans) THROWS - user input can never
//     reach an argv fragment.
//
// Injection safety: every emitted fragment is either a literal from the
// validated constant tables below or String(Math.round(finite, clamped number)).
// No user-supplied string is ever interpolated into argv.
//
// Vendor flag choices (verified against FFmpeg 6.1.1-essentials build on the
// dev machine via `-h encoder=` + real encodes, and against FFmpeg master
// source for the platform-specific encoders that Windows builds lack):
//   h264_nvenc        -preset p1/p5/p7 + -rc vbr -cq 18/23/18 + -b:v 0.
//                      -cq is documented "target quality ... for constant
//                      quality mode in VBR rate control" (0..51); -b:v 0 makes
//                      the bitrate unconstrained so cq is the effective knob.
//                      p5/cq 23 for medium matches the sprint reference shape.
//                      (-b:v is the current spelling of the legacy -bps alias.)
//   h264_qsv          -preset fast/medium/slow + -global_quality 32/26/21.
//                      -global_quality is the generic avctx quality option (not
//                      shown in -h encoder=); parse verified on 6.1.1. Values
//                      sit mid-scale on the 1..51 QP-like range; 26 is the
//                      commonly cited QSV default. Preset names verified via -h.
//   h264_amf          -quality speed/balanced/quality + -rc cqp + -qp_i/-qp_p.
//                      Enum and -qp_i/-qp_p (-1..51) verified via -h on 6.1.1;
//                      a real cqp encode succeeded on the dev machine. CQP
//                      mirrors x264 CRF semantics (constant quantizer, no
//                      bitrate cap - exports are quality-first, not streaming);
//                      qp_i/qp_p get the same validated value for determinism
//                      (B frames keep AMF's default bf_delta_qp). Older builds
//                      may expose a different -quality enum.
//   h264_vaapi        -qp 28/23/18. Option verified in FFmpeg source
//                      (vaapi_encode_h264.c: "qp" 0..52, "Constant QP (for
//                      P-frames; scaled by qfactor/qoffset for I/B)"); CQP mode
//                      clips to 1..51, so all anchors are in range. The
//                      separate -quality option is a SPEED tradeoff, not quality.
//   h264_videotoolbox -q:v 40/60/80. Source-verified (videotoolboxenc.c):
//                      global_quality maps to kVTCompressionPropertyKey_Quality
//                      (0..1, higher = better, capped), so higher -q:v is
//                      better and 40/60/80 is monotonic around the sprint
//                      reference value 60. CAVEATS: current FFmpeg enables VT
//                      constant quality on APPLE SILICON only (Intel Macs
//                      reject -q:v with "qscale not available" - keep the
//                      libx264 fallback reachable there), and the exact
//                      saturation point depends on the build's internal
//                      QP2LAMBDA scaling - calibrate on real Mac hardware.
//   libx264           -preset medium + -crf 26/21/18. MIRRORS exporter.js
//                      (crfMap { high: 18, medium: 21, low: 26 }, preset fixed
//                      to 'medium') so quality parity is intentional. The
//                      exporter keeps container-level flags (-pix_fmt, audio
//                      codec, -movflags) - encoderArgs emits ENCODER-specific
//                      fragments only.

export const HW_PREFERENCE = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox'];

export const ENCODER_FALLBACK = { name: 'libx264', label: 'x264 (CPU)', isHardware: false };

const QUALITY_IDS = ['low', 'medium', 'high'];

const HW_LABELS = {
  h264_nvenc: 'NVIDIA NVENC (GPU)',
  h264_qsv: 'Intel Quick Sync (GPU)',
  h264_amf: 'AMD AMF/VCE (GPU)',
  h264_vaapi: 'VAAPI (GPU)',
  h264_videotoolbox: 'VideoToolbox (GPU)'
};

// Names encoderArgs knows how to build argv for. A Set lookup (never property
// access) keeps unknown/attacker-controlled names out of the builders.
const KNOWN_ENCODERS = new Set(['libx264', ...HW_PREFERENCE]);

// ---------- curated quality tables (validated enums/numbers only) ----------

const X264_CRF = { low: 26, medium: 21, high: 18 };        // mirrors exporter.js crfMap
const NVENC_CQ = { low: 28, medium: 23, high: 18 };
const NVENC_PRESET = { low: 'p1', medium: 'p5', high: 'p7' };
const NVENC_PRESETS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
const QSV_GQ = { low: 32, medium: 26, high: 21 };
const QSV_PRESET = { low: 'fast', medium: 'medium', high: 'slow' };
const QSV_PRESETS = ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];
const AMF_QP = { low: 28, medium: 23, high: 18 };
const AMF_QUALITY = { low: 'speed', medium: 'balanced', high: 'quality' };
const AMF_QUALITIES = ['speed', 'balanced', 'quality'];
const VAAPI_QP = { low: 28, medium: 23, high: 18 };
const VT_QV = { low: 40, medium: 60, high: 80 };

// ---------- parsing ----------

// `ffmpeg -encoders` lines look like:
//   V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC ... (codec h264)
// First token: 6 capability characters (V/A/S/D types + F/S/X/B/D/# caps + '.').
// Second token: the encoder name. Rest: free-form description. Tolerant of the
// banner, the flag legend ("V..... = Video" - the '=' name fails the name
// pattern), the '------' separator, blank lines and arbitrary garbage. Video
// encoders only (flags contain 'V').
const ENCODER_LINE_RE = /^\s*([A-Z.#]{6})\s+([A-Za-z][A-Za-z0-9_.-]*)\s*(.*)$/;

export function parseEncoders(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = ENCODER_LINE_RE.exec(line);
    if (!m) continue;
    const [, flags, name, rest] = m;
    if (!flags.includes('V')) continue; // audio/subtitle/caption encoders are not candidates
    out.push({ name, description: rest.trim(), flags });
  }
  return out;
}

// ---------- probing (node/CLI side only; lazily imports child_process) ----------

function runCapture(spawn, bin, args) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(bin, args, { windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('close', code => resolve({ code, stdout, stderr }));
    p.on('error', err => resolve({ code: -1, stdout, stderr: String(err) }));
  });
}

// Run `ffmpeg -hide_banner -encoders` and parse the encoder list.
// Rejects with the stderr tail on nonzero exit / spawn failure.
export async function probeEncoders({ ffmpegPath } = {}) {
  if (!ffmpegPath) throw new Error('probeEncoders: ffmpegPath is required');
  const { spawn } = await import('node:child_process');
  const { code, stdout, stderr } = await runCapture(spawn, String(ffmpegPath), ['-hide_banner', '-encoders']);
  if (code !== 0) {
    throw new Error(`probeEncoders failed (exit ${code}): ${String(stderr).slice(-400)}`);
  }
  return parseEncoders(stdout);
}

// Board-contract alias (task-19 description): positional ffmpegPath instead of
// the options object. Returns the full parsed video-encoder list; ranking is
// rankHardwareEncoders' job.
export async function detectHardwareEncoders(ffmpegPath) {
  return probeEncoders({ ffmpegPath });
}

// ---------- ranking / selection (pure) ----------

function entryName(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object' && typeof entry.name === 'string') return entry.name;
  return null;
}

// Subset of `list` (parsed entries or plain names) restricted to hardware
// encoders, ordered by HW_PREFERENCE (or a custom `prefs` array). Returns the
// original entries; never mutates the input.
export function rankHardwareEncoders(list, prefs = HW_PREFERENCE) {
  if (!Array.isArray(list)) return [];
  const prefList = Array.isArray(prefs) ? prefs : HW_PREFERENCE;
  const rank = new Map();
  for (let i = 0; i < prefList.length; i++) rank.set(prefList[i], i);
  return list
    .filter(e => rank.has(entryName(e)))
    .sort((a, b) => rank.get(entryName(a)) - rank.get(entryName(b)));
}

// Pick the encoder to render with: the top hardware preference when present and
// preferred (default), else ENCODER_FALLBACK (libx264 - present in every real
// build; the fallback is returned as a fresh copy so callers cannot mutate the
// shared constant). Never returns an unknown name.
export function bestEncoder(list, opts = {}) {
  if (opts.preferHardware !== false) {
    const hw = rankHardwareEncoders(list);
    if (hw.length) {
      const name = entryName(hw[0]);
      return { name, label: HW_LABELS[name] || `${name} (GPU)`, isHardware: true };
    }
  }
  return { ...ENCODER_FALLBACK };
}

// Board-contract alias (task-19 description): bestEncoder plus the argv
// fragments for opts.quality (default 'medium').
export function bestEncoderFor(list, opts = {}) {
  const best = bestEncoder(list, opts);
  return { ...best, args: encoderArgs(best.name, opts.quality) };
}

// ---------- argv builders (pure, injection-safe) ----------

// 'low'|'medium'|'high' pass through; null/undefined/'' default to 'medium';
// finite numbers clamp into 0..100 (numeric quality mode); everything else
// throws BEFORE any value could reach argv.
function resolveQuality(quality) {
  if (quality == null || quality === '') return 'medium';
  if (typeof quality === 'string') {
    if (QUALITY_IDS.includes(quality)) return quality;
    throw new Error(`encoderArgs: quality must be 'low', 'medium' or 'high' (got ${JSON.stringify(quality.slice(0, 40))})`);
  }
  if (typeof quality === 'number') {
    if (!Number.isFinite(quality)) throw new Error('encoderArgs: numeric quality must be a finite number');
    return Math.min(100, Math.max(0, quality));
  }
  throw new Error(`encoderArgs: quality must be a string enum or a number (got ${typeof quality})`);
}

// Linear interpolation between the low-quality and high-quality anchors,
// rounded to an integer quantizer. lo/hi may be in either order.
const quantize = (q, lo, hi) => Math.round(lo + (hi - lo) * (q / 100));

// Index a preset ladder proportionally into 0..100 quality.
const ladder = (q, arr) => arr[Math.round((q / 100) * (arr.length - 1))];

// Build the encoder-specific ffmpeg argv fragments for `encoderName` at
// `quality`. Unknown encoder names throw (bestEncoder never yields one, so an
// unknown name here is a programming error, not a runtime condition).
export function encoderArgs(encoderName, quality) {
  if (!KNOWN_ENCODERS.has(encoderName)) {
    throw new Error(`encoderArgs: unsupported encoder ${JSON.stringify(String(encoderName).slice(0, 40))}`);
  }
  const q = resolveQuality(quality);
  const numeric = typeof q === 'number';
  switch (encoderName) {
    case 'libx264': {
      const crf = numeric ? quantize(q, 26, 18) : X264_CRF[q];
      return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf)];
    }
    case 'h264_nvenc': {
      const preset = numeric ? ladder(q, NVENC_PRESETS) : NVENC_PRESET[q];
      const cq = numeric ? quantize(q, 28, 18) : NVENC_CQ[q];
      return ['-c:v', 'h264_nvenc', '-preset', preset, '-rc', 'vbr', '-cq', String(cq), '-b:v', '0'];
    }
    case 'h264_qsv': {
      const preset = numeric ? ladder(q, QSV_PRESETS) : QSV_PRESET[q];
      const gq = numeric ? quantize(q, 32, 21) : QSV_GQ[q];
      return ['-c:v', 'h264_qsv', '-preset', preset, '-global_quality', String(gq)];
    }
    case 'h264_amf': {
      const quality2 = numeric ? ladder(q, AMF_QUALITIES) : AMF_QUALITY[q];
      const qp = numeric ? quantize(q, 28, 18) : AMF_QP[q];
      return ['-c:v', 'h264_amf', '-quality', quality2, '-rc', 'cqp', '-qp_i', String(qp), '-qp_p', String(qp)];
    }
    case 'h264_vaapi': {
      const qp = numeric ? quantize(q, 28, 18) : VAAPI_QP[q];
      return ['-c:v', 'h264_vaapi', '-qp', String(qp)];
    }
    case 'h264_videotoolbox': {
      const qv = numeric ? quantize(q, 40, 80) : VT_QV[q];
      return ['-c:v', 'h264_videotoolbox', '-q:v', String(qv)];
    }
    default:
      // KNOWN_ENCODERS makes this unreachable; kept for exhaustiveness.
      throw new Error(`encoderArgs: unsupported encoder ${JSON.stringify(String(encoderName))}`);
  }
}