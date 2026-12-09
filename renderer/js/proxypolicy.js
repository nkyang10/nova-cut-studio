// renderer/js/proxypolicy.js - Proxy Policy engine (Sprint 89-A, task-145).
// Pure ESM: no DOM, no node: imports, no module-level mutable state, no
// execution. This module PLANS proxy generation; the queue/exporter path
// executes it (S89-B wires planProxyBatch output into the existing queue -
// "the queue executes; the policy plans", ROADMAP-S85-92 §Sprint 89).
//
// RESEARCH N51 (phase-11): proxy automation is table-stakes - proxy
// resolution matched to the offline editing resolution (4K -> 1080p/720p
// typically suffices), fast storage for hot proxies, bandwidth-aware
// placement. Sources: archiware.com "Automating Proxy Generation for Media
// Workflows (2026)", studio-supplies.com "How to build a proxy editing
// workflow (2026)".
//
// EXISTING PROXY PATH (S8A) - compatibility notes (READ, never modified):
//   * Naming/storage: store.js proxyCacheName(src, stat) = FNV-1a 64 over
//     "src|size|mtimeMs" (separators normalized, missing stat -> -1
//     placeholders) rendered as 16 hex chars + '.mp4'. Cache files live in
//     <userData>/proxies (main.js media:proxy handler). main.js carries a CJS
//     mirror of the naming function, pinned by tests/proxy.test.mjs.
//   * Live render shape (main.js media:proxy): ['-vf', 'scale=-2:480',
//     '-r', <source fps>, '-c:v', 'libx264', '-preset', 'veryfast', '-crf',
//     '28', '-an', '-movflags', '+faststart', '-f', 'mp4', <out>.part] with
//     atomic .part+rename finalize; the handler REQUIRES an absolute local
//     source path.
//   * Consumption: preview.js decodes the registered proxy when one exists
//     (original stays the fallback); the exporter always uses media.path.
//     The session registry (store.js get/set/clearProxyPath) is mediaId-keyed
//     and session-only (never serialized).
//   * COMPATIBILITY DECISION (documented judgment call): this policy engine
//     recommends {resolution, bitrate, container: 'mp4', encoder, quality}
//     and emits queue-compatible job descriptors - it does NOT re-declare the
//     render argv. The container stays 'mp4' (matches proxyCacheName's '.mp4'
//     suffix and '-f mp4'); resolutions stay on the scale=-2-compatible even
//     ladder (480/720/1080/2160); the S8A 480p/veryfast/crf28 live shape is
//     the FALLBACK the GUI keeps when no policy is applied - a policy job
//     descriptor carries the recommended shape in settings.proxy so S89-B can
//     choose per-job. The policy never invents storage paths: cache naming
//     stays proxyCacheName's business (main.js owns the filesystem).
//
// N51 POLICY TABLE (constants below are the frozen contract; tests pin the
// endpoints). Tier is decided by maxDim = max(width, height) so portrait 4K
// (2160x3840) classifies as 4K (mirrors store.js shouldAutoProxy's
// width>=3840 || height>=2160 rule):
//   tier uhd  (maxDim >= 3840): proxy 1080p; 720p when the source is VERY
//            LONG (duration >= PROXY_LONG_SOURCE_SECONDS) or HEAVY
//            (filesize >= PROXY_HEAVY_SOURCE_BYTES) - N51 "4K -> 1080p/720p".
//   tier qhd  (maxDim >= 2560): proxy 1080p (same long/heavy -> 720p rule).
//   tier fhd  (maxDim >= 1920): NO proxy by default; opts.smallProxyAllowed
//            -> 720p option (N51: "<=1080p sources -> no proxy or 720p").
//   tier hd   (1280 <= maxDim < 1920): only when an auto predicate fires
//            (e.g. a huge file) -> 480p, the only true downscale rung.
//   tier sd   (maxDim < 1280): no proxy, ever - a 480p proxy would be an
//            UPSCALE, and a big file on a tiny frame is misreported data
//            (documented judgment call; skipped 'below-thresholds').
//   opts.targetHeight (the offline editing resolution, e.g. the timeline
//   height): recommended height = snapDown(min(maxDim, targetHeight)) on the
//   ladder [2160, 1080, 720, 480]; when the target is at/above the source's
//   max dimension there is nothing to downscale -> no proxy (reason
//   'target-at-or-above-source'). Without targetHeight the default edit
//   resolution is 1080p (PROXY_DEFAULT_TARGET_HEIGHT).
//
// AUTO-PROXY THRESHOLDS (when a source is "big enough" to deserve a proxy -
// pixel-count x duration x bitrate predicates, all documented constants; a
// source qualifies when ANY predicate fires):
//   * maxDim >= PROXY_AUTO_4K_MIN_DIM (2160 - mirrors store.js
//     PROXY_4K_MIN_DIM so the eager-registry pass and this policy agree);
//   * filesize >= PROXY_AUTO_MIN_FILESIZE_BYTES (500 MB);
//   * pixelSeconds = width*height*duration >= PROXY_AUTO_MIN_PIXEL_SECONDS
//     (300e6 pixel-seconds: ~4.8 min of 1080p30, ~15.5 min of 4K30);
//   * duration >= PROXY_AUTO_MIN_DURATION_SECONDS (600 s = 10 min).
//   SKIP LIST (planProxyBatch / recommendProxy): 'already-proxied'
//   (media.proxyPath or opts.hasProxy), 'not-video' (kind image/audio or
//   hasVideo false - ensureProxy's own rule), 'tiny-source' (maxDim < 1280
//   AND filesize < PROXY_TINY_FILESIZE_BYTES AND pixelSeconds <
//   PROXY_TINY_PIXEL_SECONDS), 'unknown-dimensions' (w/h unusable - the
//   policy cannot classify), 'below-thresholds', 'invalid-source' (no usable
//   path), 'target-at-or-above-source'.
//
// STORAGE-PLACEMENT GUIDANCE (N51 fast storage / bandwidth-aware placement):
// HONESTY CONTRACT - the app CANNOT probe network latency or bandwidth from
// the renderer (no ICMP, no per-mount stats; a fetch-based probe would lie
// under load and block the UI thread). storageGuidance() therefore returns
// STATIC guidance text-keys + notes, never measurements: keep the proxy
// directory (userData/proxies) on the fastest LOCAL disk; proxies stay local
// even when the source media lives on a network mount (decode happens on
// this machine); bandwidth-aware placement is a human decision the GUI
// surfaces, not something the engine enforces.
//
// QUEUE COMPOSITION CONTRACT (queueModel.js P7 semantics, read-only):
// planProxyBatch(sources, opts) -> deep-frozen { jobs, skipped, warnings }.
// Each job is an S8-exporter-shaped descriptor that serializes straight into
// the queue: { id, label, path, settings, status: 'queued', pct: 0,
// error: null } (exporter.js queueJobs shape: status
// queued|rendering|done|canceled|failed) PLUS the queueModel v2 fields
// { priority: 'normal' (or opts.priority normalized), dependsOn: [] }.
// ids: the source's usable string id prefixed 'proxy-' (deduped first-wins,
// queueModel rule) else a deterministic synthesized `proxy-item-<index>`.
// Estimates ride job.settings.estimate (settings is policy-owned free
// shape; the queue-relevant keys above are the deep-pinned contract).
// Execution stays in the queue/GUI - this engine NEVER spawns ffmpeg.
//
// ESTIMATES (labeled estimated, never promises):
//   encodeSeconds = duration * (height/1080)^2 / ENCODER_SPEED_CLASS[encoder]
//   (source-seconds per wall-second at a 1080p proxy), diskBytes =
//   bitrateKbps * 1000 * duration / 8 * 1.02 (container overhead).
//   CALIBRATION (empirical, scratch probe tests/.tmp/probe-proxy-shape.mjs,
//   bundled ffmpeg 6.1.1-essentials gyan build, dev machine 2026-12): 6 s
//   4K testsrc2 source -> S8A shape (scale=-2:<h>, libx264, -an, +faststart)
//   measured wall 830 ms at 1080p (~7.2 source-fps incl. 4K decode), 595 ms
//   at 720p (~10.1), libx264 medium crf 26 1080p 1038 ms (~5.8). The engine
//   classes libx264 at 6 (the measured MEDIUM number - conservative vs
//   veryfast) and hardware encoders at 20 (ASSUMPTION: HW encoders typically
//   run 2-4x x264-veryfast at proxy sizes; NOT measured here - re-calibrate
//   on real hardware). Expect +-50% on real content; estimates exist to
//   size the batch, not to promise a finish time.
//
// House contract (queueModel.js / batchRender.js precedent): deterministic
// (no clocks/randomness), junk-tolerant (warnings channel; nothing throws
// except loud refusals - and this engine has none: every bad input is data),
// frozen-input safe, deep-frozen outputs (textpresets.js deepFreeze shape).
import { bestEncoder, encoderArgs } from './encoders.js';
import { normalizePriority } from './queueModel.js';

// ---------- frozen constants (the policy contract) ----------

export const PROXY_LADDER = Object.freeze([2160, 1080, 720, 480]); // even heights, scale=-2 compatible
export const PROXY_DEFAULT_TARGET_HEIGHT = 1080;

// N51 resolution-match policy.
export const PROXY_UHD_MIN_DIM = 3840;   // 4K/8K class
export const PROXY_QHD_MIN_DIM = 2560;   // 1440p class
export const PROXY_FHD_MIN_DIM = 1920;   // 1080p class
export const PROXY_LONG_SOURCE_SECONDS = 600;    // very long -> 720p instead of 1080p
export const PROXY_HEAVY_SOURCE_BYTES = 2 * 1000 * 1000 * 1000; // >= 2 GB -> 720p

// Auto-proxy thresholds (ANY firing qualifies the source).
export const PROXY_AUTO_4K_MIN_DIM = 2160; // mirrors store.js PROXY_4K_MIN_DIM
export const PROXY_AUTO_MIN_FILESIZE_BYTES = 500 * 1000 * 1000; // 500 MB
export const PROXY_AUTO_MIN_PIXEL_SECONDS = 300e6; // w*h*duration pixel-seconds
export const PROXY_AUTO_MIN_DURATION_SECONDS = 600; // 10 min

// Skip-list constants.
export const PROXY_TINY_MAX_DIM = 1280;                    // below this: candidate 'tiny'
export const PROXY_TINY_FILESIZE_BYTES = 50 * 1000 * 1000; // 50 MB
export const PROXY_TINY_PIXEL_SECONDS = 30e6;              // 30M pixel-seconds

// Bitrate guidance (kbps at 30 fps, scaled linearly by fps/30). GUIDANCE
// ONLY: the S8A live shape is CRF-based (crf 28 veryfast); these numbers
// serve bandwidth-aware placement estimates and a future VBR-cap mode.
const BASE_KBPS = Object.freeze({ 2160: 8000, 1080: 4000, 720: 2000, 480: 1000 });

// Encoder speed classes: source-seconds encoded per wall-second at a 1080p
// proxy (calibration note in the header). Hardware ids are matched by
// prefix/registry membership at lookup time.
export const ENCODER_SPEED_CLASS = Object.freeze({
  hardware: 20,        // ASSUMPTION (header): not measured on this machine
  libx264: 6,          // measured: libx264 medium crf26 ~5.8 source-fps
  libx265: 2.5,        // x265 medium is ~2-2.5x slower than x264 medium
  libsvtav1: 5,        // SVT-AV1 preset ladder, mid presets
  'libaom-av1': 0.6    // libaom is the slow software AV1 encoder
});

const HW_ENCODER_PREFIXES = Object.freeze(['h264_', 'hevc_', 'av1_']); // encoders.js HW families

// ---------- internal helpers ----------

function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// maxDim = max(width, height) so portrait 4K classifies as 4K (store.js
// shouldAutoProxy precedent). Both unusable -> null.
function maxDimOf(source) {
  const w = finiteOrNull(source.width);
  const h = finiteOrNull(source.height);
  if (w === null && h === null) return null;
  return Math.max(w === null ? 0 : w, h === null ? 0 : h);
}

function tierOf(maxDim) {
  if (maxDim >= PROXY_UHD_MIN_DIM) return 'uhd';
  if (maxDim >= PROXY_QHD_MIN_DIM) return 'qhd';
  if (maxDim >= PROXY_FHD_MIN_DIM) return 'fhd';
  if (maxDim >= PROXY_TINY_MAX_DIM) return 'hd'; // >= 1280 (tiny-source boundary)
  return 'sd';
}

// Snap a height DOWN onto the frozen ladder (smallest ladder entry <= h).
function snapDownHeight(h) {
  for (const rung of PROXY_LADDER) if (rung <= h) return rung;
  return PROXY_LADDER[PROXY_LADDER.length - 1]; // below 480 -> 480 floor
}

function encoderSpeedClass(encoderName) {
  if (typeof encoderName !== 'string') return ENCODER_SPEED_CLASS.libx264;
  for (const p of HW_ENCODER_PREFIXES) {
    if (encoderName.startsWith(p)) return ENCODER_SPEED_CLASS.hardware;
  }
  return Object.prototype.hasOwnProperty.call(ENCODER_SPEED_CLASS, encoderName)
    ? ENCODER_SPEED_CLASS[encoderName]
    : ENCODER_SPEED_CLASS.libx264; // unknown software id: assume x264-class
}

// pixelSeconds predicate input; null when w/h/duration are unusable.
function pixelSecondsOf(source) {
  const w = finiteOrNull(source.width);
  const h = finiteOrNull(source.height);
  const d = finiteOrNull(source.duration);
  if (w === null || h === null || d === null || w <= 0 || h <= 0 || d <= 0) return null;
  return w * h * d;
}

// Even width for a proxy height, keeping the source aspect (scale=-2 style
// even-dimension compatibility). Unknown dims -> 16:9.
function proxyWidthFor(height, source) {
  const w = finiteOrNull(source.width);
  const h = finiteOrNull(source.height);
  const aspect = w !== null && h !== null && h > 0 && w > 0 ? w / h : 16 / 9;
  return Math.max(2, Math.round((height * aspect) / 2) * 2);
}

function bitrateKbpsFor(height, source) {
  const base = BASE_KBPS[height] !== undefined ? BASE_KBPS[height] : 2000;
  const fps = finiteOrNull(source.fps);
  const f = fps !== null && fps > 0 ? Math.min(120, Math.max(1, fps)) : 30;
  return Math.round(base * (f / 30));
}

// Usable source path string (main.js media:proxy requires an absolute local
// path; the policy only checks "is there a usable string at all" - the
// absolute-path HEURISTIC below warns but never refuses, since the GUI may
// resolve relative paths before enqueueing).
function sourcePathOf(source) {
  return typeof source.path === 'string' && source.path.trim() ? source.path.trim() : null;
}

// Lightweight absolute-path heuristic (NO node:path import - pure ESM rule):
// drive-letter, UNC, or POSIX root.
function looksAbsolute(p) {
  return typeof p === 'string' && (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/'));
}

function displayName(source, index) {
  if (typeof source.name === 'string' && source.name.trim()) return source.name.trim();
  const p = sourcePathOf(source);
  if (p) {
    const seg = p.replace(/[\\/]+/g, '/').split('/').filter(Boolean);
    if (seg.length) return seg[seg.length - 1];
  }
  return `source-${index}`;
}

// ---------- source facts / classification ----------

// Normalize a raw media-ish entry into the fact bundle the policy reads.
// Returns null for unusable entries (non-object, array, no path).
function factsOf(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const p = sourcePathOf(source);
  if (!p) return null;
  return {
    id: typeof source.id === 'string' && source.id.trim() ? source.id.trim() : null,
    path: p,
    name: displayName(source, -1),
    width: finiteOrNull(source.width),
    height: finiteOrNull(source.height),
    duration: finiteOrNull(source.duration),
    fps: finiteOrNull(source.fps),
    filesize: finiteOrNull(source.filesize) !== null && finiteOrNull(source.filesize) >= 0
      ? finiteOrNull(source.filesize) : null,
    codec: typeof source.codec === 'string' ? source.codec : null,
    kind: typeof source.kind === 'string' ? source.kind : null,
    hasVideo: source.hasVideo !== false,
    proxyPath: typeof source.proxyPath === 'string' && source.proxyPath.trim() ? source.proxyPath.trim() : null,
    maxDim: maxDimOf(source)
  };
}

// The auto-proxy predicate: WHY does this source deserve a proxy? Returns
// { qualifies: bool, fired: [string, ...] } - the fired list is human-
// readable and deterministic (constant order).
function autoProxyQualifies(facts) {
  const fired = [];
  if (facts.maxDim !== null && facts.maxDim >= PROXY_AUTO_4K_MIN_DIM) fired.push('4K+ source');
  if (facts.filesize !== null && facts.filesize >= PROXY_AUTO_MIN_FILESIZE_BYTES) fired.push('large file');
  const ps = pixelSecondsOf(facts);
  if (ps !== null && ps >= PROXY_AUTO_MIN_PIXEL_SECONDS) fired.push('pixel-seconds workload');
  if (facts.duration !== null && facts.duration >= PROXY_AUTO_MIN_DURATION_SECONDS) fired.push('long duration');
  return { qualifies: fired.length > 0, fired };
}

// The skip-list decision (checked IN this order; first hit wins). Returns
// { skip: reasonCode|null, fired: [...] } where fired carries the auto-proxy
// predicates for the qualifies case.
function classify(facts, opts) {
  if (!facts) return { skip: 'invalid-source', fired: [] };
  if (facts.proxyPath || (opts && opts.hasProxy)) return { skip: 'already-proxied', fired: [] };
  if (facts.kind === 'image' || facts.kind === 'audio' || !facts.hasVideo) {
    return { skip: 'not-video', fired: [] };
  }
  if (facts.maxDim === null) return { skip: 'unknown-dimensions', fired: [] };
  const auto = autoProxyQualifies(facts);
  const tiny = facts.maxDim < PROXY_TINY_MAX_DIM
    && (facts.filesize === null || facts.filesize < PROXY_TINY_FILESIZE_BYTES)
    && (pixelSecondsOf(facts) === null || pixelSecondsOf(facts) < PROXY_TINY_PIXEL_SECONDS);
  if (tiny && !auto.qualifies) return { skip: 'tiny-source', fired: [] };
  const smallProxyAllowed = !!(opts && opts.smallProxyAllowed);
  if (!auto.qualifies && !(smallProxyAllowed && tierOf(facts.maxDim) === 'fhd')) {
    return { skip: 'below-thresholds', fired: [] };
  }
  return { skip: null, fired: auto.fired };
}

// ---------- estimates (labeled estimated; header calibration note) ----------

// Pure estimate for ONE proxy encode. duration/facts unusable -> null.
export function estimateProxy(source, opts = {}) {
  const facts = factsOf(source);
  if (!facts || facts.duration === null || facts.duration <= 0) return null;
  const height = finiteOrNull(opts.height) !== null && opts.height > 0
    ? opts.height
    : PROXY_DEFAULT_TARGET_HEIGHT;
  const width = proxyWidthFor(height, facts);
  const bitrate = bitrateKbpsFor(height, facts);
  const speed = encoderSpeedClass(opts.encoder);
  const areaFactor = Math.max(0.1, (height / 1080) * (height / 1080));
  const encodeSeconds = Math.round((facts.duration * areaFactor / speed) * 10) / 10;
  const diskBytes = Math.round((bitrate * 1000 * facts.duration / 8) * 1.02);
  return deepFreeze({
    encodeSeconds,
    diskBytes,
    encoder: typeof opts.encoder === 'string' ? opts.encoder : 'libx264',
    proxyHeight: height,
    proxyWidth: width,
    isEstimated: true,
    calibration: 'estimated: +-50% on real content; see proxypolicy.js header'
  });
}

// ---------- recommendation ----------

// recommendProxy(source, opts) -> deep-frozen
//   { recommended, reason, skipReason, proxy: { height, width, bitrateKbps,
//     container, encoder, quality } | null }
// Junk-tolerant: unusable input -> { recommended: false,
// skipReason: 'invalid-source', proxy: null } + a warning (opts.warnings).
export function recommendProxy(source, opts = {}) {
  const sink = (opts && Array.isArray(opts.warnings)) ? opts.warnings : null;
  const warn = (msg) => { if (sink) sink.push(msg); };
  const facts = factsOf(source);
  if (!facts) {
    warn('recommendProxy: source has no usable path - not recommended');
    return deepFreeze({ recommended: false, reason: null, skipReason: 'invalid-source', proxy: null });
  }
  const cls = classify(facts, opts);
  if (cls.skip) {
    return deepFreeze({ recommended: false, reason: null, skipReason: cls.skip, proxy: null });
  }
  // Resolution-match policy (N51 table in the header).
  const target = finiteOrNull(opts.targetHeight);
  let height;
  if (target !== null && target > 0) {
    const capped = Math.min(facts.maxDim, target);
    if (capped >= facts.maxDim) {
      return deepFreeze({
        recommended: false, reason: null, skipReason: 'target-at-or-above-source', proxy: null
      });
    }
    height = snapDownHeight(capped);
  } else {
    const tier = tierOf(facts.maxDim);
    if (tier === 'fhd') {
      height = 720; // smallProxyAllowed already guaranteed by classify()
    } else if (tier === 'hd') {
      height = 480; // 720p-class source: 480p is the only true downscale rung
    } else if (tier === 'sd') {
      // JUDGMENT CALL: a sub-1280-maxDim source that still fired an auto
      // predicate (e.g. a huge file on a tiny frame) is misreported or
      // corrupt more often than it is a real proxy candidate - a proxy below
      // 480p is off the ladder, and 480p would be an UPSCALE. Skip it.
      return deepFreeze({
        recommended: false, reason: null, skipReason: 'below-thresholds', proxy: null
      });
    } else {
      const veryLongOrHeavy = (facts.duration !== null && facts.duration >= PROXY_LONG_SOURCE_SECONDS)
        || (facts.filesize !== null && facts.filesize >= PROXY_HEAVY_SOURCE_BYTES);
      height = veryLongOrHeavy ? 720 : 1080;
    }
  }
  // Codec-aware encoder choice RIDES the encoders.js registry ONLY:
  // bestEncoder over the caller-supplied available list (frozen HW
  // preference order), ENCODER_FALLBACK (libx264) when nothing matches.
  // The source codec only informs warnings (e.g. an AV1/HEVC 10-bit source
  // decodes slower than H.264 - a decode-side fact, not an encode choice).
  const available = Array.isArray(opts.availableEncoders) ? opts.availableEncoders : [];
  const encoder = bestEncoder(available).name;
  // Sanity: the recommended encoder must be a shape encoderArgs knows (this
  // can only fail if encoders.js drifts - a loud programming error).
  encoderArgs(encoder, 'low');
  const proxy = deepFreeze({
    height,
    width: proxyWidthFor(height, facts),
    bitrateKbps: bitrateKbpsFor(height, facts),
    container: 'mp4', // proxyCacheName '.mp4' + main.js '-f mp4' compatibility
    encoder,
    quality: 'low' // the encoders.js fast bucket - proxies trade fidelity for speed
  });
  return deepFreeze({ recommended: true, reason: cls.fired.join(', ') || null, skipReason: null, proxy });
}

// ---------- storage-placement guidance ----------

// HONESTY CONTRACT (header): the app cannot probe network latency or
// bandwidth; this returns static guidance text-keys + notes, never
// measurements. Keys are i18n-ready; notes are the human-readable body.
const STORAGE_GUIDANCE_KEYS = Object.freeze([
  'proxy.storage.keepProxiesOnFastLocalDisk',
  'proxy.storage.proxiesStayLocalWhenSourceIsNetworked',
  'proxy.storage.bandwidthPlacementIsADecisionNotAMeasurement',
  'proxy.storage.defaultDirIsUserDataProxies'
]);

export function storageGuidance(opts = {}) {
  const notes = [
    'Keep the proxy directory (default: <userData>/proxies) on the fastest LOCAL storage - proxies are decoded on this machine, so an NVMe/SSD-local directory beats a network mount for scrub responsiveness.',
    'When source media lives on a network share or slow disk, proxies should STILL land on local fast storage: the whole point of a proxy is to remove the slow source from the editing loop.',
    'The app cannot measure network latency or bandwidth from the renderer - bandwidth-aware placement is guidance for the user (which disk is fastest here), not something this engine probes or enforces.',
    'Estimate the disk cost before generating: planProxyBatch jobs carry settings.estimate.diskBytes (labeled estimated) so a batch can be sized against free space.'
  ];
  const echoed = {};
  if (opts && typeof opts === 'object') {
    if (typeof opts.proxiesDir === 'string' && opts.proxiesDir.trim()) echoed.proxiesDir = opts.proxiesDir.trim();
    if (typeof opts.mediaPath === 'string' && opts.mediaPath.trim()) {
      echoed.mediaPath = opts.mediaPath.trim();
      echoed.mediaPathLooksAbsolute = looksAbsolute(echoed.mediaPath);
    }
  }
  return deepFreeze({ keys: STORAGE_GUIDANCE_KEYS, notes, echoed, isMeasured: false });
}

// ---------- batch generation plan ----------

// planProxyBatch(sources, opts) -> deep-frozen
//   { jobs: [queue-compatible descriptors], skipped: [{ id, label, reason,
//     message }], warnings: [string] }
// opts: { availableEncoders?, targetHeight?, smallProxyAllowed?, priority?,
//         hasProxy?(per-call only; per-source via source.proxyPath),
//         warnings? (array sink) }.
// The plan NEVER executes: S89-B feeds jobs to the existing queue.
export function planProxyBatch(sources, opts = {}) {
  const warnings = [];
  const sink = (opts && Array.isArray(opts.warnings)) ? opts.warnings : null;
  const warn = (msg) => { warnings.push(msg); if (sink) sink.push(msg); };

  const jobs = [];
  const skipped = [];
  const seenIds = new Set();

  if (!Array.isArray(sources)) {
    warn('planProxyBatch: sources must be an array - empty plan');
    return deepFreeze({ jobs, skipped, warnings });
  }

  const priority = normalizePriority(opts ? opts.priority : undefined);
  if (opts && opts.priority !== undefined && opts.priority !== priority) {
    warn(`planProxyBatch: unknown priority ${JSON.stringify(opts.priority)} - jobs use 'normal'`);
  }

  for (let i = 0; i < sources.length; i++) {
    const raw = sources[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warn(`source at index ${i} is not an object - skipped`);
      skipped.push({ id: null, label: null, reason: 'invalid-source', message: `source at index ${i} is not an object` });
      continue;
    }
    const facts = factsOf(raw);
    if (!facts) {
      warn(`source at index ${i} has no usable path - skipped`);
      skipped.push({ id: typeof raw.id === 'string' ? raw.id : null, label: null, reason: 'invalid-source', message: 'no usable path' });
      continue;
    }
    const cls = classify(facts, opts);
    if (cls.skip) {
      skipped.push({
        id: facts.id,
        label: facts.name,
        reason: cls.skip,
        message: `proxy skipped: ${cls.skip}`
      });
      continue;
    }
    if (!looksAbsolute(facts.path)) {
      warn(`source "${facts.name}" path is not absolute - media:proxy requires an absolute local path; the GUI must resolve it before enqueueing`);
    }
    const rec = recommendProxy(raw, { ...opts, warnings });
    if (!rec.recommended) {
      // classify passed but recommendProxy refused (target-at-or-above-source).
      skipped.push({ id: facts.id, label: facts.name, reason: rec.skipReason, message: `proxy skipped: ${rec.skipReason}` });
      continue;
    }
    // Deterministic job id: source id when usable + unique (first wins, the
    // queueModel duplicate rule), else a synthesized index-based id.
    let id = facts.id ? `proxy-${facts.id}` : null;
    if (id !== null && seenIds.has(id)) {
      warn(`duplicate source id "${facts.id}" - second occurrence skipped (the first wins)`);
      skipped.push({ id: facts.id, label: facts.name, reason: 'duplicate-id', message: 'duplicate source id' });
      continue;
    }
    if (id === null) id = `proxy-item-${i}`;
    seenIds.add(id);

    const estimate = estimateProxy(raw, { height: rec.proxy.height, encoder: rec.proxy.encoder });
    const job = {
      id,
      label: `Proxy: ${facts.name}`,
      path: facts.path,
      settings: {
        proxy: rec.proxy,          // { height, width, bitrateKbps, container, encoder, quality }
        mediaId: facts.id,         // correlation hint for the session registry
        estimate                      // { encodeSeconds, diskBytes, isEstimated: true, ... } | null
      },
      status: 'queued',            // exporter.js queueJobs status vocabulary
      pct: 0,
      error: null,
      priority,                    // queueModel v2 field
      dependsOn: []                // queueModel v2 field (proxies are independent)
    };
    jobs.push(deepFreeze(job));
  }

  return deepFreeze({ jobs, skipped, warnings });
}