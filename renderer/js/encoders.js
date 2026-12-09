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
//
// Sprint 15D (task-38) additions - HEVC/AV1 software + hardware variants:
//   libx265           -preset medium + -crf 31/26/23. MIRRORS the libx264
//                      shape: preset pinned to 'medium', CRF carries the
//                      quality buckets (the veryfast..placebo ladder is the
//                      explicit speed knob, mirrored in cli.mjs/exporter.js
//                      for --encoder-preset). CRF anchors = the x264 anchors
//                      offset by +5, keeping each bucket's distance-from-
//                      default relationship (x264 default CRF 23, x265
//                      default 28). Probe-verified on the bundled 6.1.1
//                      build: veryfast/medium/placebo x crf 31/26/23 all
//                      encode (exit 0, Avg QP tracks crf); a bogus preset
//                      name is rejected by ffmpeg (nonzero exit).
//   libsvtav1         -preset <0..13> + -crf. SVT-AV1 direction (official
//                      docs, Docs/Parameters.md "EncoderMode"): HIGHER preset
//                      = FASTER encode with a quality tradeoff; app default
//                      preset 8, default CRF/QP 35. Buckets: preset
//                      low '10' / medium '8' / high '5', crf 40/35/30 (the
//                      family default +-5 - the same offset pattern as x265).
//                      NOT compiled into the bundled gyan 6.1.1-essentials
//                      build (configuration lacks --enable-libsvtav1; the
//                      9.1-essentials build lacks it too) - options verified
//                      against the FFmpeg n6.1.1 libsvtav1.c wrapper source
//                      (-preset INT, -crf INT 0..63, default -2/0 = library
//                      default) + SVT-AV1 docs instead; the CLI falls back to
//                      libx264 with a warning when the id is not compiled in.
//                      The 0..13 ladder matches SVT-AV1 v1.8-v2.x (the FFmpeg
//                      6.1 era); re-verify on FFmpeg upgrades (SVT-AV1 v3.0.0
//                      repositioned the VOD ladder to max M10).
//   hevc_nvenc /      -preset p1/p5/p7 + -rc vbr -cq 28/23/18 + -b:v 0 - the
//   av1_nvenc           h264_nvenc shape unchanged (same NVENC wrapper: -h on
//                      6.1.1 verified the p1..p7 enum, -rc vbr and -cq 0..51
//                      for BOTH codecs; -b:v is the generic CLI bit_rate
//                      option). Probe encodes succeeded on the dev machine for
//                      both (av1_nvenc needs an Ada+/Blackwell-class GPU at
//                      runtime; this machine's passed). Calibration note: at
//                      -cq 23 av1_nvenc reported q=33.0 where hevc_nvenc
//                      reported q=23.0 - the AV1 cq->qindex mapping is
//                      shifted; the anchors are curated on the documented
//                      0..51 CLI scale, calibrate on real content.
//   hevc_qsv /        -preset fast/medium/slow buckets over the
//   av1_qsv             veryfast..veryslow ladder + -global_quality 32/26/21 -
//                      the h264_qsv shape unchanged (-h on 6.1.1 verified the
//                      same preset enum for both). -global_quality is the
//                      generic CLI quality option (verified: a bogus option
//                      fails with "Unrecognized option" at argument-split
//                      time, while these parses reach MFX session init).
//                      Device-less QSV fails with "Error creating a MFX
//                      session: -9" exactly like the h264_qsv control - both
//                      ARE compiled in (the CLI compiled-in check passes) and
//                      the runtime libx264 fallback covers the device-less
//                      failure.
//
// Sprint 26A (task-55) additions - AMF HEVC/AV1 + libaom-av1:
//   hevc_amf          -quality speed/balanced/quality + -rc cqp + -qp_i/-qp_p -
//                      the h264_amf shape unchanged. EMPIRICAL (-h on the
//                      bundled 6.1.1-essentials build + real probe encodes on
//                      the dev machine): -quality is an <int> 0..10 option on
//                      this codec (speed=10, balanced=5, quality=0 - the scale
//                      diverges from h264_amf's 0..2) but FFmpeg's AVOption
//                      layer accepts the NAME strings exactly like h264_amf,
//                      so the shared AMF_QUALITY enum carries over; a real
//                      `-quality balanced -rc cqp -qp_i/-qp_p 23` encode
//                      succeeded (exit 0). -qp_i/-qp_p are -1..51 like
//                      h264_amf (AMF_QP anchors 28/23/18 in range). hevc_amf
//                      has no -qp_b/-bf_delta_qp (same as h264_amf's B-frame
//                      extras) - only qp_i/qp_p are emitted, so nothing lost.
//   av1_amf           -quality + -rc cqp + -qp_i/-qp_p. EMPIRICAL (-h + range
//                      probe): -quality is an <int> **0..100** on this codec
//                      (high_quality=0, quality=30, balanced=70, speed=100 -
//                      INVERTED: lower = better) - the "0..100 AMF quality
//                      enum" that diverges from the H.264 ladder. The names
//                      speed/balanced/quality parse (both named and numeric
//                      values reach the encoder), so: bucket mode reuses the
//                      AMF_QUALITY names (speed/balanced/quality = 100/70/30),
//                      numeric mode rides the native 0..100 scale inverted
//                      (quantize(q, 100, 30): q=0 -> 100 'speed', q=100 -> 30
//                      'quality', continuous with the named anchors at both
//                      ends; the extra high_quality=0 mode stays outside the
//                      curated buckets). -qp_i/-qp_p are **-1..255** here
//                      (the AV1 QP scale, NOT the H.264/HEVC 0..51 scale) -
//                      the 28/23/18 anchors are valid values but the AV1
//                      qp->fidelity mapping is shifted (same calibration
//                      caveat as av1_nvenc's cq->qindex shift); calibrate on
//                      real content. RUNTIME caveat (dev machine): av1_amf is
//                      compiled in but CreateComponent(AMFVideoEncoderHW_AV1)
//                      fails with error 30 on pre-RDNA2 GPUs (no AV1 encode
//                      hardware) - a hardware-id runtime failure, so the
//                      established runtime libx264 fallback covers it.
//   libaom-av1        -cpu-used <0..8> + -row-mt 1 + -crf. libaom/aom
//                      direction (official docs + -h): HIGHER -cpu-used =
//                      FASTER encode with a quality tradeoff; FFmpeg default
//                      cpu-used 1. Buckets: cpu-used low '6' / medium '3' /
//                      high '1' (high = the FFmpeg/libaom default operating
//                      point; the ladder runs '8'.. '0' fastest-first like
//                      SVT_PRESETS). -row-mt is emitted explicitly '1'
//                      (deterministic row-based multithreading; the -h default
//                      is 'auto'). -crf is -1..63 on this build (default -1 =
//                      library default; EMPIRICAL size probe on the bundled
//                      6.1.1 build: the default lands between crf 30 and 35,
//                      so the SVT-style default +-5 anchors 40/35/30 carry
//                      over - both are software AV1 encoders on the same
//                      YouTube-delivery target). CONTRARY to the task note,
//                      libaom-av1 IS compiled into the bundled gyan
//                      6.1.1-essentials build on this machine (the -encoders
//                      list carries it; a probe encode with -cpu-used 4
//                      -row-mt 1 -crf 35 exited 0) - unlike libsvtav1. The
//                      compiled-in fallback path still stands exactly like
//                      libsvtav1's: other builds (or older installs) may lack
//                      it and the CLI falls back to libx264 with a warning.
//
// Ranking notes (S15-D): AV1 is the YouTube-preferred upload codec (smaller
// files at parity quality) and HEVC wins quality-per-bit over H.264 - but the
// DEFAULT ranking (bestEncoder / rankHardwareEncoders over HW_PREFERENCE)
// stays H.264-only: it is a frozen contract (the GUI dialog mirrors it) and
// auto-selection must not silently change codec families. The extended
// families are opt-in: explicit --encoder ids, or rankHardwareEncoders(list,
// HW_PREFERENCE_ALL / a custom prefs array). ENCODER_FALLBACK stays libx264
// and no-flag exports stay byte-identical (the legacy default segment lives
// in exporter.js, untouched by the catalog).
// Sprint 26A (task-55) ordering note: hevc_amf/av1_amf join the extended
// ranking at the END of their family blocks - i.e. after their H.264 AMF
// sibling (h264_amf sits in the frozen H.264 block that always comes first)
// and after their NVENC/QSV family siblings. The frozen HW_PREFERENCE block
// is untouched, so no AMF HEVC/AV1 variant can ever outrank an H.264 encoder
// in the extended view.

export const HW_PREFERENCE = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox'];

// Sprint 15D (task-38): extended hardware families. HW_PREFERENCE itself stays
// frozen at the H.264 list (frozen contract; main.js's CJS dialog mirror and
// app.js both key off it), so the HEVC/AV1 hardware variants get their own
// preference lists plus a combined view for "is this name hardware?" checks
// (cli.mjs encoderIsHardware, exporter.js runtime fallback). Order within
// HW_PREFERENCE_ALL only matters for rankHardwareEncoders(list, prefs) callers.
// Sprint 26A (task-55): hevc_amf/av1_amf join at the end of their family
// blocks (see the ranking note above).
export const HW_HEVC_PREFERENCE = ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'];
export const HW_AV1_PREFERENCE = ['av1_nvenc', 'av1_qsv', 'av1_amf'];
export const HW_PREFERENCE_ALL = [...HW_PREFERENCE, ...HW_HEVC_PREFERENCE, ...HW_AV1_PREFERENCE];

export const ENCODER_FALLBACK = { name: 'libx264', label: 'x264 (CPU)', isHardware: false };

const QUALITY_IDS = ['low', 'medium', 'high'];

const HW_LABELS = {
  h264_nvenc: 'NVIDIA NVENC (GPU)',
  h264_qsv: 'Intel Quick Sync (GPU)',
  h264_amf: 'AMD AMF/VCE (GPU)',
  h264_vaapi: 'VAAPI (GPU)',
  h264_videotoolbox: 'VideoToolbox (GPU)',
  // Sprint 15D: extended families (bestEncoder only returns HW_PREFERENCE
  // names, so these serve explicit selections / future GUI use).
  hevc_nvenc: 'NVIDIA NVENC HEVC (GPU)',
  hevc_qsv: 'Intel Quick Sync HEVC (GPU)',
  av1_nvenc: 'NVIDIA NVENC AV1 (GPU)',
  av1_qsv: 'Intel Quick Sync AV1 (GPU)',
  // Sprint 26A (task-55)
  hevc_amf: 'AMD AMF HEVC (GPU)',
  av1_amf: 'AMD AMF AV1 (GPU)'
};

// Names encoderArgs knows how to build argv for. A Set lookup (never property
// access) keeps unknown/attacker-controlled names out of the builders.
// Sprint 15D: libx265 (HEVC software), libsvtav1 (SVT-AV1 software) and the
// hardware HEVC/AV1 variants join the frozen H.264 set. Sprint 26A: libaom-av1
// (libaom software AV1) joins; hevc_amf/av1_amf ride the extended HW lists.
const KNOWN_ENCODERS = new Set([
  'libx264', ...HW_PREFERENCE,
  'libx265', 'libsvtav1', 'libaom-av1',
  ...HW_HEVC_PREFERENCE, ...HW_AV1_PREFERENCE
]);

// ---------- curated quality tables (validated enums/numbers only) ----------

const X264_CRF = { low: 26, medium: 21, high: 18 };        // mirrors exporter.js crfMap
// Sprint 15D: x265 CRF anchors = the x264 anchors +5 (each encoder's default
// sits +5 above x264's: x264 23, x265 28), so the buckets keep their
// distance-from-default relationship. Preset stays pinned to 'medium' exactly
// like libx264 (the veryfast..placebo ladder is the explicit --encoder-preset
// knob mirrored in cli.mjs/exporter.js, not part of the quality buckets).
const X265_CRF = { low: 31, medium: 26, high: 23 };
// Sprint 15D: SVT-AV1. Official docs (Docs/Parameters.md): higher preset =
// faster with a quality tradeoff; app default preset 8, default CRF 35. The
// ladder runs fast -> slow ('13' first) like every other preset ladder here;
// the bucket mapping leans the other way on purpose: low quality = fast
// preset, high quality = slow preset (matching NVENC p1->p7 / QSV fast->slow
// / AMF speed->quality).
const SVT_CRF = { low: 40, medium: 35, high: 30 };         // family default 35 +-5
const SVT_PRESET = { low: '10', medium: '8', high: '5' };  // 8 = SVT-AV1 app default
const SVT_PRESETS = ['13', '12', '11', '10', '9', '8', '7', '6', '5', '4', '3', '2', '1', '0'];
// Sprint 26A (task-55): libaom-av1. Same curation pattern as SVT-AV1: the
// speed knob runs fast -> slow in the ladder ('8' first - libaom direction:
// HIGHER -cpu-used = faster, FFmpeg default 1) and the bucket mapping leans
// the other way (low quality = fast preset). high '1' = the FFmpeg/libaom
// default operating point. CRF anchors mirror the SVT default +-5 pattern
// (empirical default probe on the bundled 6.1.1 build lands between crf 30
// and 35). -row-mt is always emitted '1' (deterministic).
const AOM_CRF = { low: 40, medium: 35, high: 30 };
const AOM_CPU_USED = { low: '6', medium: '3', high: '1' }; // 1 = FFmpeg/libaom default
const AOM_PRESETS = ['8', '7', '6', '5', '4', '3', '2', '1', '0']; // fastest first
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
    // ---------- Sprint 15D (task-38): HEVC/AV1 families ----------
    case 'libx265': {
      // libx264 shape: preset pinned 'medium', CRF carries the buckets.
      const crf = numeric ? quantize(q, 31, 23) : X265_CRF[q];
      return ['-c:v', 'libx265', '-preset', 'medium', '-crf', String(crf)];
    }
    case 'libsvtav1': {
      // preset + crf both move; preset ladder fast -> slow ('13'..'0').
      const preset = numeric ? ladder(q, SVT_PRESETS) : SVT_PRESET[q];
      const crf = numeric ? quantize(q, 40, 30) : SVT_CRF[q];
      return ['-c:v', 'libsvtav1', '-preset', preset, '-crf', String(crf)];
    }
    case 'hevc_nvenc': {
      // Identical shape to h264_nvenc (same NVENC wrapper options, -h verified).
      const preset = numeric ? ladder(q, NVENC_PRESETS) : NVENC_PRESET[q];
      const cq = numeric ? quantize(q, 28, 18) : NVENC_CQ[q];
      return ['-c:v', 'hevc_nvenc', '-preset', preset, '-rc', 'vbr', '-cq', String(cq), '-b:v', '0'];
    }
    case 'av1_nvenc': {
      // Identical shape to h264_nvenc; -cq shares the 0..51 CLI scale but the
      // AV1 cq->qindex mapping is shifted (header calibration note).
      const preset = numeric ? ladder(q, NVENC_PRESETS) : NVENC_PRESET[q];
      const cq = numeric ? quantize(q, 28, 18) : NVENC_CQ[q];
      return ['-c:v', 'av1_nvenc', '-preset', preset, '-rc', 'vbr', '-cq', String(cq), '-b:v', '0'];
    }
    case 'hevc_qsv': {
      // Identical shape to h264_qsv (same preset enum, -h verified).
      const preset = numeric ? ladder(q, QSV_PRESETS) : QSV_PRESET[q];
      const gq = numeric ? quantize(q, 32, 21) : QSV_GQ[q];
      return ['-c:v', 'hevc_qsv', '-preset', preset, '-global_quality', String(gq)];
    }
    case 'av1_qsv': {
      // Identical shape to h264_qsv (same preset enum, -h verified).
      const preset = numeric ? ladder(q, QSV_PRESETS) : QSV_PRESET[q];
      const gq = numeric ? quantize(q, 32, 21) : QSV_GQ[q];
      return ['-c:v', 'av1_qsv', '-preset', preset, '-global_quality', String(gq)];
    }
    // ---------- Sprint 26A (task-55): AMF HEVC/AV1 + libaom-av1 ----------
    case 'hevc_amf': {
      // h264_amf shape unchanged. -h on the bundled 6.1.1 build: -quality is
      // an <int> 0..10 here (speed=10/balanced=5/quality=0 - divergent scale)
      // but the AVOption layer accepts the NAME strings exactly like h264_amf
      // (real cqp encode verified, exit 0); -qp_i/-qp_p are -1..51.
      const quality2 = numeric ? ladder(q, AMF_QUALITIES) : AMF_QUALITY[q];
      const qp = numeric ? quantize(q, 28, 18) : AMF_QP[q];
      return ['-c:v', 'hevc_amf', '-quality', quality2, '-rc', 'cqp', '-qp_i', String(qp), '-qp_p', String(qp)];
    }
    case 'av1_amf': {
      // -h on the bundled 6.1.1 build: -quality is an <int> 0..100 INVERTED
      // (high_quality=0/quality=30/balanced=70/speed=100). Bucket mode uses
      // the shared AMF_QUALITY names (= 100/70/30); numeric mode rides the
      // native 0..100 scale inverted, continuous with the named anchors at
      // both ends (q=0 -> 100 'speed', q=100 -> 30 'quality'). -qp_i/-qp_p
      // are -1..255 (the AV1 QP scale - the 28/23/18 anchors are valid but
      // the fidelity mapping is shifted; calibration caveat, header note).
      const quality2 = numeric ? String(quantize(q, 100, 30)) : AMF_QUALITY[q];
      const qp = numeric ? quantize(q, 28, 18) : AMF_QP[q];
      return ['-c:v', 'av1_amf', '-quality', quality2, '-rc', 'cqp', '-qp_i', String(qp), '-qp_p', String(qp)];
    }
    case 'libaom-av1': {
      // cpu-used + crf both move (SVT-AV1 pattern). libaom direction: higher
      // -cpu-used = faster; the ladder runs '8'.. '0' fastest-first. -row-mt
      // is a fixed '1' (deterministic row-based multithreading).
      const preset = numeric ? ladder(q, AOM_PRESETS) : AOM_CPU_USED[q];
      const crf = numeric ? quantize(q, 40, 30) : AOM_CRF[q];
      return ['-c:v', 'libaom-av1', '-cpu-used', preset, '-row-mt', '1', '-crf', String(crf)];
    }
    default:
      // KNOWN_ENCODERS makes this unreachable; kept for exhaustiveness.
      throw new Error(`encoderArgs: unsupported encoder ${JSON.stringify(String(encoderName))}`);
  }
}