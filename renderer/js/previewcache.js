// previewcache.js - Sprint 86A (task-143): incremental preview rendering -
// an LRU FRAME-CACHE POLICY model for NovaCut Studio. Pure ESM, no DOM, no
// node built-ins, imports NOTHING (hermetic by contract, like subtitles.js /
// kinetictext.js). Research signal N49 (ROADMAP-S85-92.md): frame/layer
// caching is the render-speed lever - exploit frame similarity + cached
// render stages, cache + invalidate on edit.
//
// ---------- what this engine OWNS (the policy, not the pixels) ----------
//  1. Cache keys: a pure key-builder over (mediaId, source-time quantum,
//     frame, composite hash). Quantization policy + explicit hash inputs
//     below.
//  2. Eviction: LRU by byte budget. Entries carry an estimated size
//     (pure size-estimator from frame dims x pixel format). The budget-bounded
//     map has a deterministic eviction order: same op sequence -> same
//     eviction set (pins below).
//  3. Invalidation rules per edit kind: a pure planInvalidation(editEvent)
//     turns store.js-shaped edit events into a frozen directive list. The
//     rule table is below and pinned test-per-kind.
//  4. Stats: hits/misses with miss-reasons (cold / evicted / invalidated /
//     not-cached-policy), hit-rate, all pure counters over scripted op
//     sequences.
//  5. Warm-up policy: playhead-adjacent frames first (pure window function).
//  6. Policy on/off: enabled === false makes EVERY cache op return the
//     identical state object - a zero-behavioral-difference pass-through (the
//     S86-B byte-stability contract when the cache is off).
//
// The engine is the POLICY. preview.js stays the EXECUTOR and is NOT touched
// here; the stateful LRU lives in a pure reducer (applyCacheOp) so every
// transition is a function of (state, op) and fully reproducible.
//
// ---------- executor seam (preview.js contract for S86-B) ----------
//  1. Time domain = SOURCE time. preview.js already maps each active clip to
//     its source time inside paintClip():
//        srcT = clip.inPoint + (t - clip.start) * clip.speed
//     The executor quantizes srcT (buildCacheEntry's sourceTimeSec) and
//     passes the project format as `frame`. Timeline-domain edits (start /
//     inPoint / speed / duration) change that mapping, which is exactly why
//     they carry clip-scoped invalidation (rule table below) even though the
//     key itself never names a timeline slot.
//  2. composite = the render-affecting clip fields the executor reads off the
//     clip. COMPOSITE_INPUTS is the CLOSED top-level list:
//     fit, opacity, fadeIn, fadeOut, speed, transform, keyframes, color,
//     chroma, title, transition. Carriers (title incl. title.kinetic and
//     title.effects, chroma incl. bg, color incl. lut, transform, keyframes)
//     canonicalize open: new sub-keys ride the carrier hash automatically.
//     volume/muted are deliberately EXCLUDED (audio-only; they never touch
//     preview pixels - preview.js syncAudio is not a cached visual).
//  3. Blit contract: a cached entry is the UN-ALPHA'D clip layer at its
//     quantized source slot. Time-varying alpha (fadeIn/fadeOut ramps,
//     transition fades/wipes - preview.js alphaFor/transitionProgress) stays
//     the executor's per-frame blit-time math and is NEVER baked into a
//     cached layer; the fade/transition PARAMETERS still ride the composite
//     hash so editing them invalidates conservatively.
//  4. Store wiring: every store.js mutation maps to an edit event (table
//     below); session.invalidate(event) plans + applies. S86-B may also wire
//     additively; legacy behavior with the cache OFF must stay byte-stable
//     (guaranteed here by the pass-through contract, item 6).
//
// ---------- invalidation-rule table (pinned per kind in the test suite) ----
//  editEvent.kind         fields                          directives
//  ---------------------  ------------------------------  ------------------------------
//  clipProp (style key)   clipId, key,                    style keys = title, chroma,
//                        previousComposite?,              color, fit, keyframes,
//                        nextComposite?                   opacity, fadeIn, fadeOut,
//                        transform.*                      -> composite directive with
//                           both contexts given:            staleHash = old hash when the
//                           hashes differ; none when equal  hashes differ; whole-clip
//                           (no contexts / one context):    directive as the conservative
//                                                           fallback (one context also
//                                                           warns)
//  clipProp (timing key)  clipId, key                     start/duration/inPoint/speed
//                        -> clip-scope directive (the timeline->source
//                           mapping moved; every slot of the clip is stale)
//  clipProp (audio key)   clipId, key                     volume/muted -> NO directive
//                                                           (documented: not a render prop)
//  clipProp (unknown key) clipId, key                     -> clip-scope + warning
//                                                           (conservative)
//  clipMove               clipId                          -> clip-scope
//  clipSplit              clipId, newClipId              -> clip-scope x2 (deduped)
//  clipRemove             clipId                          -> clip-scope
//  trackRemove            clipIds[]                       -> clip-scope per id (deduped)
//  transitionEdit         clipId, neighborClipId?         -> clip-scope x2; a missing
//                                                           neighbor warns (the pair
//                                                           overlap spans both clips)
//  projectFormat          width?/height?/fps?             -> ALL (every entry is
//                        (any one valid)                     frame-keyed; store.js
//                                                           rescaleProjectElements also
//                                                           moves title/transform values,
//                                                           which the hash would catch -
//                                                           the all-drop is the pinned
//                                                           superset). None valid ->
//                                                           empty + warning.
//  mediaReplace           mediaId                         -> media-scope (setMediaPath /
//                                                           relinkMediaBatch: the source
//                                                           pixels are new material)
//  mediaRemove            mediaId                         -> media-scope (removeMedia)
//  subtitleEdit / brandEdit -                             -> NO directive, no warning
//                                                           (documented judgment: subtitle
//                                                           cues + the brand watermark are
//                                                           executor-drawn per-frame
//                                                           overlays, NOT cache entries;
//                                                           if S86-B ever caches overlay
//                                                           renders, this rule family is
//                                                           where they attach)
//  unknown kind / junk    -                               -> empty + warning
//
//  Junk ids (missing/empty clipId/mediaId) never resolve a scope: the plan
//  stays EMPTY with a warning rather than nuking unrelated entries (an
//  unattributable event is junk, not a license to drop the whole cache).
//
// ---------- quantization policy ----------
//  Two modes, resolved by normalizeCacheConfig:
//   - frame grid (default): slot = Math.round(timeSec * fps). The natural
//     unit for video; +/- half a frame of jitter (decode timing, seek
//     epsilon) lands on the SAME slot -> same key -> hit. Halves round up
//     (Math.round semantics), documented. The effective fps is the one of
//     the frame being CACHED: a per-call frame override wins over the
//     config default, so the @fps baked into a key and its slot grid can
//     never drift apart (buildFrameKey/planWarmup rule).
//   - ms grid (opt-in, config.quantumMs > 0): slot =
//     Math.floor(timeSec * 1000 / quantumMs). Slot k covers [k*q,(k+1)*q) ms.
//  Negative or non-finite times refuse (slot null + warning); slots outside
//  the safe-integer range refuse too. Warm-up runs on the same grid.
//
// ---------- size-estimator calibration ----------
//  estimateFrameBytes: width * height * bytes-per-pixel, format 'rgba' = 4
//  (default, conservative ceiling for compressed formats) or 'rgb24' = 3.
//  Calibration: one 1920x1080 RGBA frame = 8,294,400 B (~7.91 MiB); the
//  default budget 128 MiB holds ~16 full-HD frames - a FLOOR, because the
//  executor caches at preview-canvas size (960x540 RGBA = 2,073,600 B ->
//  ~64 frames per 128 MiB). The executor tunes budgetBytes per canvas; the
//  engine never guesses measured sizes - it takes what it is told.
//
// ---------- determinism notes ----------
//  * Every public function is a pure function of its (frozen) inputs;
//    outputs are deep-frozen where the house does (audiorepair/audiochain
//    deepFreeze shape).
//  * applyCacheOp is a reducer: (state, op) -> new frozen state. The op
//    sequence counter (state.seq) stamps recency, so the SAME op sequence
//    always yields the same entries, eviction order, and stats. Eviction
//    order is fully deterministic: (lastUsedSeq asc, insertedSeq asc, key
//    asc) - the key tie-break makes even identical-stamp entries orderable.
//  * composite canonicalization sorts object keys and formats numbers via
//    String(n): semantically-equal composites hash equal (insertion order
//    never leaks into a key); any enumerated-input change changes the hash.
//    Depth-capped (CANONICAL_DEPTH_LIMIT) so circular junk cannot loop.
//  * Hash = FNV-1a 64 (the store.js proxyCacheName precedent) hex-padded.
//  * Tombstones (evicted/invalidated/rejected) are FIFO-capped at
//    TOMBSTONE_CAP so miss-reason reporting stays honest without unbounded
//    memory; a capped-out old key can later read 'cold' (documented).
//
// ---------- error policy ----------
//  Junk-tolerant via a warnings channel (newest-engine precedent): nothing
//  throws on junk input - builders return null results + warnings, the
//  reducer records rejectedOps + lastResult.warnings. The ONE loud refusal:
//  applyCacheOp throws a TypeError when handed a structurally invalid STATE
//  (engine-owned contract violation, not junk tolerance).
//
// ---------- miss reasons (MISS_REASONS) ----------
//  cold             key never seen before by this cache.
//  evicted          key was cached, then dropped by budget pressure; its key
//                   is in the evicted tombstone.
//  invalidated      key was cached, then dropped by an invalidation plan
//                   (edit rules or an explicit clear); tombstoned.
//  not-cached-policy the key could never be cached: an oversized put was
//                   rejected (bytes > budget), so later gets report policy.
//  Priority when a key sits in several tombstones: invalidated > evicted >
//  not-cached-policy (most recent causal drop wins); re-put prunes all.

const DEFAULT_BUDGET_BYTES = 128 * 1024 * 1024; // 128 MiB - see calibration above
const DEFAULT_FRAME_WIDTH = 1920;
const DEFAULT_FRAME_HEIGHT = 1080;
const DEFAULT_FPS = 30;
const TOMBSTONE_CAP = 256;
const CANONICAL_DEPTH_LIMIT = 16;
const MAX_WARMUP_KEYS = 4096;
const DEFAULT_WARMUP_WINDOW_FRAMES = 15;

export const PREVIEWCACHE_VERSION = 'pc1';
export const DEFAULT_BUDGET_BYTES_EXPORT = DEFAULT_BUDGET_BYTES;
export const DEFAULT_FRAME = Object.freeze({ width: DEFAULT_FRAME_WIDTH, height: DEFAULT_FRAME_HEIGHT });
export const DEFAULT_FPS_EXPORT = DEFAULT_FPS;
export const TOMBSTONE_CAP_EXPORT = TOMBSTONE_CAP;
export const CANONICAL_DEPTH_LIMIT_EXPORT = CANONICAL_DEPTH_LIMIT;
export const MAX_WARMUP_KEYS_EXPORT = MAX_WARMUP_KEYS;
export const DEFAULT_WARMUP_WINDOW_FRAMES_EXPORT = DEFAULT_WARMUP_WINDOW_FRAMES;

// The CLOSED top-level composite-hash input list (executor seam item 2).
export const COMPOSITE_INPUTS = Object.freeze([
  'fit', 'opacity', 'fadeIn', 'fadeOut', 'speed',
  'transform', 'keyframes', 'color', 'chroma', 'title', 'transition'
]);

// clipProp key classes (store.js setClipProp accepts exactly these carriers).
export const STYLE_KEYS = Object.freeze(['title', 'chroma', 'color', 'fit', 'keyframes', 'opacity', 'fadeIn', 'fadeOut']);
export const TIMING_KEYS = Object.freeze(['start', 'duration', 'inPoint', 'speed']);
export const AUDIO_KEYS = Object.freeze(['volume', 'muted']);

export const MISS_REASONS = Object.freeze(['cold', 'evicted', 'invalidated', 'not-cached-policy']);
// Reason vocabulary -> stats counter key (stats use the house camelCase; the
// miss-reason wire values stay kebab per the spec).
const REASON_TO_STAT_KEY = Object.freeze({
  cold: 'cold',
  evicted: 'evicted',
  invalidated: 'invalidated',
  'not-cached-policy': 'notCachedPolicy'
});
export const DIRECTIVE_SCOPES = Object.freeze(['all', 'media', 'clip', 'composite']);
export const EDIT_KINDS = Object.freeze([
  'clipProp', 'clipMove', 'clipSplit', 'clipRemove', 'trackRemove',
  'transitionEdit', 'projectFormat', 'mediaReplace', 'mediaRemove',
  'subtitleEdit', 'brandEdit'
]);
export const FRAME_FORMATS = Object.freeze(['rgba', 'rgb24']);
export const QUANTUM_MODES = Object.freeze(['frame', 'ms']);

// ---------- small house helpers (internal) ----------
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
};

const describe = (v) => {
  if (typeof v === 'string') return `"${v.length > 30 ? v.slice(0, 30) + '...' : v}"`;
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'number') return String(v);
  return typeof v;
};

// Safe numeric coercion for EXTERNAL input: Number() throws on symbols (and
// on exotic valueOf), and null/'' would coerce to 0 - both would break the
// never-throw-on-junk contract or silently accept missing values. Everything
// non-coercible becomes NaN (which every call site already refuses).
const numOf = (v) => {
  if (typeof v === 'number') return v;
  if (v == null) return NaN; // missing is junk, not 0
  const t = typeof v;
  if (t === 'string' || t === 'boolean' || t === 'bigint') {
    try { return Number(v); } catch (e) { return NaN; }
  }
  return NaN; // objects, functions, symbols: junk
};

const pushWarn = (warnings, msg) => { warnings.push(msg); };

// FNV-1a 64 over a string - the store.js proxyCacheName precedent (BigInt,
// masked), hex-padded to 16 chars.
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;
const fnv1a64 = (str) => {
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i));
    h = (h * FNV_PRIME) & FNV_MASK;
  }
  return h;
};

// ---------- config ----------
// Normalized config shape (frozen):
//   { enabled, budgetBytes, frame: { width, height, fps },
//     quantumMs: number|null, quantumMode: 'frame'|'ms', quantum: number }
// Junk tolerance: defaults with warnings; ONLY an explicit enabled === false
// disables (byte-stability contract: no fuzzy truthiness).
export function normalizeCacheConfig(raw) {
  const warnings = [];
  const src = isObj(raw) ? raw : null;
  if (raw != null && !src) pushWarn(warnings, 'Cache config is not an object; using defaults.');
  // Only an EXPLICIT enabled === false disables (byte-stability contract:
  // no fuzzy truthiness - absent/junk enabled stays ON).
  const enabled = src ? src.enabled !== false : true;

  let budgetBytes = DEFAULT_BUDGET_BYTES;
  if (src && src.budgetBytes != null) {
    const n = numOf(src.budgetBytes);
    if (Number.isFinite(n) && n > 0) budgetBytes = n;
    else pushWarn(warnings, `Cache budgetBytes ${describe(src.budgetBytes)} is not a positive number; using ${DEFAULT_BUDGET_BYTES}.`);
  }

  const frameIn = src && isObj(src.frame) ? src.frame : null;
  const pickDim = (val, dflt, label) => {
    if (val == null) return dflt; // absent -> silent default
    const n = numOf(val);
    if (Number.isFinite(n) && n > 0) return Math.round(n);
    pushWarn(warnings, `Frame ${label} ${describe(val)} is not a positive number; using ${dflt}.`);
    return dflt;
  };
  const width = pickDim(frameIn ? frameIn.width : null, DEFAULT_FRAME_WIDTH, 'width');
  const height = pickDim(frameIn ? frameIn.height : null, DEFAULT_FRAME_HEIGHT, 'height');
  let fps = DEFAULT_FPS;
  if (frameIn && frameIn.fps != null) {
    const n = numOf(frameIn.fps);
    if (Number.isFinite(n) && n >= 1 && n <= 240) fps = n;
    else pushWarn(warnings, `Frame fps ${describe(frameIn.fps)} is outside 1..240; using ${DEFAULT_FPS}.`);
  }

  let quantumMs = null;
  if (src && src.quantumMs != null) {
    const n = numOf(src.quantumMs);
    if (Number.isFinite(n) && n > 0) quantumMs = n;
    else pushWarn(warnings, `quantumMs ${describe(src.quantumMs)} is not a positive number; using the frame grid.`);
  }
  const quantumMode = quantumMs != null ? 'ms' : 'frame';
  const config = deepFreeze({
    enabled, budgetBytes,
    frame: deepFreeze({ width, height, fps }),
    quantumMs, quantumMode,
    quantum: quantumMs != null ? quantumMs : fps
  });
  return deepFreeze({ config, warnings });
}

// Accept a normalized config as-is, or normalize a raw one (pushing its
// warnings). Standalone builders pass raw configs; the session passes its
// normalized state.config.
const ensureConfig = (config, warnings) => {
  if (isObj(config) && typeof config.quantumMode === 'string'
    && QUANTUM_MODES.includes(config.quantumMode) && isObj(config.frame)
    && Number.isFinite(config.budgetBytes)) {
    return config;
  }
  const res = normalizeCacheConfig(config);
  for (const w of res.warnings) pushWarn(warnings, w);
  return res.config;
};

// ---------- quantization ----------
// Core slot math on an explicit (quantum, mode) grid; the public
// quantizeTimeSlot() and the key/warm-up builders all ride this so the slot
// grid and the fps baked into the key can never drift apart. Returns a FROZEN
// { slot, warnings } with its OWN warnings array (callers merge it into their
// channel separately - sharing one array would self-append while iterating).
// slot === null on refusal (never throws).
const slotOnGrid = (timeSec, quantum, mode) => {
  const warnings = [];
  const t = numOf(timeSec);
  if (!Number.isFinite(t)) {
    pushWarn(warnings, `Time ${describe(timeSec)} is not a finite number; no slot.`);
    return deepFreeze({ slot: null, warnings });
  }
  if (t < 0) {
    pushWarn(warnings, `Negative time ${t} refuses a slot (source times are non-negative).`);
    return deepFreeze({ slot: null, warnings });
  }
  let slot;
  if (mode === 'ms') slot = Math.floor((t * 1000) / quantum);
  else slot = Math.round(t * quantum); // frame grid: halves round up
  if (!Number.isSafeInteger(slot)) {
    pushWarn(warnings, `Time ${t} is out of the quantization range; no slot.`);
    return deepFreeze({ slot: null, warnings });
  }
  return deepFreeze({ slot, warnings });
};

// Public pure slot function over the CONFIG grid.
export function quantizeTimeSlot(timeSec, config = null) {
  const warnings = [];
  const cfg = ensureConfig(config, warnings);
  const r = slotOnGrid(timeSec, cfg.quantum, cfg.quantumMode);
  return deepFreeze({ slot: r.slot, warnings: deepFreeze([...warnings, ...r.warnings]) });
}

// ---------- composite canonicalization + hash ----------
// Canonical form: sorted own keys, String() numbers, JSON-escaped strings,
// depth-capped. Semantically-equal composites -> identical strings (object
// key order never leaks); any enumerated-input difference -> different
// string. Junk values canonicalize deterministically ('null'/'NaN'/...).
const canonicalize = (value, depth) => {
  if (value === undefined || value === null) return 'null';
  const t = typeof value;
  if (t === 'number') {
    if (Number.isFinite(value)) return String(value);
    if (Number.isNaN(value)) return 'NaN';
    return value > 0 ? 'Infinity' : '-Infinity';
  }
  if (t === 'boolean') return value ? '1' : '0';
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint') return `${String(value)}n`;
  if (t === 'function') return '[fn]';
  if (t === 'symbol') return `[symbol:${String(value).slice(0, 30)}]`;
  // object / array
  if (depth > CANONICAL_DEPTH_LIMIT) return '[maxdepth]';
  if (Array.isArray(value)) return `[${value.map(v => canonicalize(v, depth + 1)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalize(value[k], depth + 1)}`).join(',')}}`;
};

// The composite hash over the CLOSED COMPOSITE_INPUTS list (seam item 2).
// A junk composite (non-object) hashes as "every input missing" - documented
// junk tolerance, not a silent wrong-answer: the executor always passes the
// clip's render fields.
export function computeCompositeHash(composite) {
  const src = isObj(composite) ? composite : null;
  const parts = COMPOSITE_INPUTS.map(k => `${k}=${canonicalize(src ? src[k] : undefined, 0)}`);
  return fnv1a64(parts.join('|')).toString(16).padStart(16, '0');
}

// ---------- size estimator ----------
// Pure estimate: width * height * bytes-per-pixel. 'rgba' = 4 (default +
// conservative ceiling for compressed formats), 'rgb24' = 3. Junk dims
// refuse (bytes null + warning) rather than guessing.
export function estimateFrameBytes(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) pushWarn(warnings, 'Size-estimator input is not an object; dimensions required.');
  const pickDim = (val, label) => {
    if (val == null) { pushWarn(warnings, `Frame ${label} is missing; cannot estimate bytes.`); return null; }
    const n = numOf(val);
    if (!Number.isFinite(n) || n <= 0) { pushWarn(warnings, `Frame ${label} ${describe(val)} is not a positive number; cannot estimate bytes.`); return null; }
    return Math.round(n);
  };
  const w = pickDim(src.width, 'width');
  const h = pickDim(src.height, 'height');
  let format = typeof src.format === 'string' ? src.format.trim().toLowerCase() : 'rgba';
  if (!FRAME_FORMATS.includes(format)) {
    pushWarn(warnings, `Frame format ${describe(src.format)} is unknown; estimating as rgba (conservative).`);
    format = 'rgba';
  }
  if (w == null || h == null) return deepFreeze({ bytes: null, format, warnings });
  const bpp = format === 'rgb24' ? 3 : 4;
  return deepFreeze({ bytes: w * h * bpp, format, warnings });
}

// ---------- frame resolution (shared by key builder + warm-up) ----------
const resolveFrameSpec = (frameIn, cfg, warnings) => {
  const f = isObj(frameIn) ? frameIn : null;
  const pick = (val, dflt, label, lo, hi) => {
    if (val == null) return dflt;
    const n = numOf(val);
    if (Number.isFinite(n) && n >= lo && (hi == null || n <= hi)) return n;
    pushWarn(warnings, `Frame ${label} ${describe(val)} is out of range; using ${dflt}.`);
    return dflt;
  };
  return deepFreeze({
    width: pick(f ? f.width : null, cfg.frame.width, 'width', 1, null),
    height: pick(f ? f.height : null, cfg.frame.height, 'height', 1, null),
    fps: pick(f ? f.fps : null, cfg.frame.fps, 'fps', 1, 240)
  });
};

// ---------- key builder ----------
// Pure key over (mediaId, source-time slot, frame, composite hash):
//   pc1|{w}x{h}@{fps}|{mediaId}|{slot}|{hash16}
// The time domain is SOURCE time (seam item 1): the executor quantizes
// srcT = clip.inPoint + (t - clip.start) * clip.speed. Two clips that
// legitimately land on the same (media, slot, composite) render the same
// layer pixels - the hit is correct (N49 frame similarity).
export function buildFrameKey(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) pushWarn(warnings, 'Key input is not an object; no key.');
  const cfg = ensureConfig(src.config, warnings);
  const mediaId = typeof src.mediaId === 'string' && src.mediaId.trim() ? src.mediaId.trim() : null;
  if (!mediaId) {
    pushWarn(warnings, `mediaId ${describe(src.mediaId)} is not a usable string; no key.`);
    return deepFreeze({ key: null, mediaId: null, frame: null, sourceSlot: null, compositeHash: null, warnings });
  }
  const frame = resolveFrameSpec(src.frame, cfg, warnings);
  // The slot grid rides the RESOLVED frame: in frame mode the quantum is the
  // frame's fps (so the @fps baked into the key and the slot grid agree), in
  // ms mode it is the config's quantumMs (frame-independent by definition).
  const quantum = cfg.quantumMode === 'ms' ? cfg.quantumMs : frame.fps;
  const q = slotOnGrid(src.sourceTimeSec, quantum, cfg.quantumMode);
  for (const w of q.warnings) pushWarn(warnings, w);
  const compositeHash = computeCompositeHash(src.composite);
  if (q.slot == null) {
    return deepFreeze({ key: null, mediaId, frame, sourceSlot: null, compositeHash, warnings });
  }
  const key = `${PREVIEWCACHE_VERSION}|${frame.width}x${frame.height}@${frame.fps}|${mediaId}|${q.slot}|${compositeHash}`;
  return deepFreeze({ key, mediaId, frame, sourceSlot: q.slot, compositeHash, warnings: deepFreeze(warnings) });
}

// Frozen entry record shape (what the reducer stores):
//   { key, clipId, mediaId, frame: { width, height, fps }, sourceSlot,
//     compositeHash, bytes, format }
// buildCacheEntry composes the key builder + size estimator into one.
export function buildCacheEntry(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) pushWarn(warnings, 'Entry input is not an object; no entry.');
  const built = buildFrameKey(src);
  for (const w of built.warnings) pushWarn(warnings, w);
  if (!built.key) return deepFreeze({ entry: null, warnings });
  const est = estimateFrameBytes({ width: built.frame.width, height: built.frame.height, format: src.format });
  for (const w of est.warnings) pushWarn(warnings, w);
  if (est.bytes == null) return deepFreeze({ entry: null, warnings });
  const clipId = typeof src.clipId === 'string' && src.clipId.trim() ? src.clipId.trim() : '';
  if (!clipId) pushWarn(warnings, 'Cache entry has no clip id; clip-scoped invalidation cannot match it.');
  const entry = deepFreeze({
    key: built.key,
    clipId,
    mediaId: built.mediaId,
    frame: built.frame,
    sourceSlot: built.sourceSlot,
    compositeHash: built.compositeHash,
    bytes: est.bytes,
    format: est.format
  });
  return deepFreeze({ entry, warnings });
}

// ---------- warm-up policy ----------
// Pure window function: given playhead + window size (frames) + candidate
// clips (source-time spans + composites), return the ordered candidate KEYS
// - playhead-adjacent first (|slot - playheadSlot| ascending), ties by slot
// ascending then candidate order (fully deterministic). Slots outside a
// candidate's span are filtered (inclusive quantized bounds - warm-up is a
// perf hint, not a correctness boundary). Missing spans warn and warm every
// window slot of that candidate. Keys dedupe across candidates.
export function planWarmup(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) pushWarn(warnings, 'Warm-up input is not an object; no candidates.');
  const cfg = ensureConfig(src.config, warnings);
  const playhead = numOf(src.playheadSec);
  if (!Number.isFinite(playhead) || playhead < 0) {
    pushWarn(warnings, `Playhead ${describe(src.playheadSec)} is not a usable non-negative time; no warm-up.`);
    return deepFreeze({ keys: [], warnings });
  }
  let windowFrames = numOf(src.windowFrames);
  if (!Number.isFinite(windowFrames) || windowFrames < 0) {
    windowFrames = DEFAULT_WARMUP_WINDOW_FRAMES;
    pushWarn(warnings, `Warm-up window ${describe(src.windowFrames)} is not a non-negative number; using ${DEFAULT_WARMUP_WINDOW_FRAMES} frames.`);
  }
  windowFrames = Math.floor(windowFrames);
  // Junk-playhead pre-pass: refuse before any candidate work. The actual
  // playhead SLOT is computed per candidate below, because the slot grid
  // rides each candidate's resolved frame (same consistency rule as
  // buildFrameKey): in frame mode the quantum is the frame's fps.
  const psCheck = quantizeTimeSlot(playhead, cfg);
  if (psCheck.slot == null) {
    for (const w of psCheck.warnings) pushWarn(warnings, w);
    return deepFreeze({ keys: [], warnings });
  }
  const list = Array.isArray(src.candidates) ? src.candidates : null;
  if (!list) {
    pushWarn(warnings, 'Warm-up candidates are not an array; no candidates.');
    return deepFreeze({ keys: [], warnings });
  }
  const rows = []; // { key, dist, slot, order }
  list.forEach((cand, ci) => {
    if (!isObj(cand)) { pushWarn(warnings, `Warm-up candidate ${ci} is not an object; skipped.`); return; }
    const mediaId = typeof cand.mediaId === 'string' && cand.mediaId.trim() ? cand.mediaId.trim() : null;
    if (!mediaId) { pushWarn(warnings, `Warm-up candidate ${ci} has no usable mediaId; skipped.`); return; }
    const frame = resolveFrameSpec(cand.frame, cfg, warnings);
    const quantum = cfg.quantumMode === 'ms' ? cfg.quantumMs : frame.fps;
    const psQ = slotOnGrid(playhead, quantum, cfg.quantumMode);
    if (psQ.slot == null) {
      for (const w of psQ.warnings) pushWarn(warnings, w);
      pushWarn(warnings, `Warm-up candidate ${ci}: the playhead has no slot on this grid; skipped.`);
      return;
    }
    const ps = psQ.slot;
    const hash = computeCompositeHash(cand.composite);
    let lo = null, hi = null;
    const hasSpan = cand.startTime != null || cand.endTime != null;
    if (!hasSpan) {
      pushWarn(warnings, `Warm-up candidate ${ci} has no span; warming every window slot for it.`);
    } else {
      const s = numOf(cand.startTime), e = numOf(cand.endTime);
      const sQ = slotOnGrid(s, quantum, cfg.quantumMode);
      const eQ = slotOnGrid(e, quantum, cfg.quantumMode);
      for (const w of sQ.warnings) pushWarn(warnings, w);
      for (const w of eQ.warnings) pushWarn(warnings, w);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e < s || sQ.slot == null || eQ.slot == null) {
        pushWarn(warnings, `Warm-up candidate ${ci} span is invalid; warming every window slot for it.`);
      } else {
        lo = sQ.slot; hi = eQ.slot;
      }
    }
    const loBound = Math.max(0, ps - windowFrames);
    const hiBound = ps + windowFrames;
    for (let k = loBound; k <= hiBound; k++) {
      if (lo != null && (k < lo || k > hi)) continue;
      const key = `${PREVIEWCACHE_VERSION}|${frame.width}x${frame.height}@${frame.fps}|${mediaId}|${k}|${hash}`;
      rows.push({ key, dist: Math.abs(k - ps), slot: k, order: ci });
    }
  });
  rows.sort((a, b) => (a.dist - b.dist) || (a.slot - b.slot) || (a.order - b.order));
  const seen = new Set();
  const keys = [];
  for (const r of rows) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    keys.push(r.key);
  }
  if (keys.length > MAX_WARMUP_KEYS) {
    pushWarn(warnings, `Warm-up plan truncated from ${keys.length} to ${MAX_WARMUP_KEYS} keys.`);
    keys.length = MAX_WARMUP_KEYS;
  }
  return deepFreeze({ keys, warnings });
}

// ---------- invalidation planning (the heart) ----------
export function classifyClipPropKey(key) {
  if (typeof key !== 'string') return 'unknown';
  const k = key.trim();
  if (!k) return 'unknown';
  if (STYLE_KEYS.includes(k) || k.startsWith('transform.')) return 'style';
  if (TIMING_KEYS.includes(k)) return 'timing';
  if (AUDIO_KEYS.includes(k)) return 'audio';
  return 'unknown';
}

const usableId = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// editEvent -> { directives, warnings }. Directive shapes (frozen):
//   { scope: 'all', reason }
//   { scope: 'media', mediaId, reason }
//   { scope: 'clip', clipId, reason }
//   { scope: 'composite', clipId, staleHash, reason }
// Pure: the engine resolves nothing against the store (hermetic); the
// executor supplies ids/contexts on the event.
export function planInvalidation(event) {
  const warnings = [];
  const directives = [];
  const seenSig = new Set();
  const push = (d) => {
    const sig = `${d.scope}|${d.clipId || ''}|${d.mediaId || ''}|${d.staleHash || ''}`;
    if (seenSig.has(sig)) return;
    seenSig.add(sig);
    directives.push(deepFreeze(d));
  };
  const clipDir = (clipId, reason) => push({ scope: 'clip', clipId, reason });
  if (!isObj(event)) {
    pushWarn(warnings, 'Edit event is not an object; nothing to invalidate.');
    return deepFreeze({ directives, warnings });
  }
  const kind = typeof event.kind === 'string' ? event.kind.trim() : '';
  const clipId = usableId(event.clipId);
  const mediaId = usableId(event.mediaId);

  switch (kind) {
    case 'clipProp': {
      if (!clipId) {
        pushWarn(warnings, `clipProp without a usable clip id ${describe(event.clipId)}; nothing invalidated (an unattributable edit is junk, not license to drop unrelated entries).`);
        return deepFreeze({ directives, warnings });
      }
      const rawKey = typeof event.key === 'string' ? event.key.trim() : '';
      if (!rawKey) {
        pushWarn(warnings, 'clipProp without a usable key; treating the change as unknown (conservative whole-clip invalidation).');
        clipDir(clipId, 'clipProp:unknown-key');
        return deepFreeze({ directives, warnings });
      }
      const cls = classifyClipPropKey(rawKey);
      if (cls === 'audio') {
        // volume/muted: audio-only, never touches preview pixels (seam item 2).
        break;
      }
      if (cls === 'timing') {
        clipDir(clipId, 'clipProp:timing');
        break;
      }
      if (cls === 'style') {
        const hasPrev = isObj(event.previousComposite);
        const hasNext = isObj(event.nextComposite);
        if (hasPrev && hasNext) {
          const hOld = computeCompositeHash(event.previousComposite);
          const hNew = computeCompositeHash(event.nextComposite);
          if (hOld === hNew) {
            // The patch did not change any rendering input: nothing to drop.
            break;
          }
          push({ scope: 'composite', clipId, staleHash: hOld, reason: 'clipProp:style' });
          break;
        }
        if (hasPrev !== hasNext) {
          pushWarn(warnings, `clipProp style edit "${rawKey.slice(0, 30)}" carries only one composite context snapshot; falling back to whole-clip invalidation.`);
        }
        clipDir(clipId, 'clipProp:style-conservative');
        break;
      }
      pushWarn(warnings, `clipProp key "${rawKey.slice(0, 30)}" is not a known render prop; conservatively invalidating the whole clip.`);
      clipDir(clipId, 'clipProp:unknown-key');
      break;
    }
    case 'clipMove': {
      if (!clipId) { pushWarn(warnings, `clipMove without a usable clip id; nothing invalidated.`); break; }
      clipDir(clipId, 'clipMove');
      break;
    }
    case 'clipSplit': {
      if (!clipId) { pushWarn(warnings, 'clipSplit without a usable clip id; nothing invalidated.'); break; }
      clipDir(clipId, 'clipSplit:left');
      const newClipId = usableId(event.newClipId);
      if (!newClipId) {
        pushWarn(warnings, `clipSplit without a usable newClipId ${describe(event.newClipId)}; only the left half is invalidated.`);
        break;
      }
      clipDir(newClipId, 'clipSplit:right'); // dedupes when both halves share an id
      break;
    }
    case 'clipRemove': {
      if (!clipId) { pushWarn(warnings, 'clipRemove without a usable clip id; nothing invalidated.'); break; }
      clipDir(clipId, 'clipRemove');
      break;
    }
    case 'trackRemove': {
      const clipIds = Array.isArray(event.clipIds) ? event.clipIds : null;
      if (!clipIds) {
        pushWarn(warnings, `trackRemove without a clipIds array ${describe(event.clipIds)}; nothing invalidated.`);
        break;
      }
      let skipped = 0;
      for (const id of clipIds) {
        const cid = usableId(id);
        if (!cid) { skipped++; continue; }
        clipDir(cid, 'trackRemove');
      }
      if (skipped) pushWarn(warnings, `trackRemove: ${skipped} clip id(s) unusable; skipped.`);
      break;
    }
    case 'transitionEdit': {
      if (!clipId) { pushWarn(warnings, 'transitionEdit without a usable clip id; nothing invalidated.'); break; }
      clipDir(clipId, 'transitionEdit:source');
      const neighbor = usableId(event.neighborClipId);
      if (!neighbor) {
        pushWarn(warnings, `transitionEdit without a neighbor clip id ${describe(event.neighborClipId)}; invalidating only the source clip (the pair overlap spans both).`);
        break;
      }
      clipDir(neighbor, 'transitionEdit:neighbor');
      break;
    }
    case 'projectFormat': {
      const w = numOf(event.width), h = numOf(event.height), f = numOf(event.fps);
      const wOk = Number.isFinite(w) && w > 0;
      const hOk = Number.isFinite(h) && h > 0;
      const fOk = Number.isFinite(f) && f >= 1 && f <= 240;
      if (!wOk && !hOk && !fOk) {
        pushWarn(warnings, 'projectFormat event carries no valid width/height/fps; nothing invalidated.');
        break;
      }
      // Every entry is frame-keyed AND the slot grid may move (fps): the
      // pinned superset is an all-drop (store.js rescaleProjectElements also
      // moves title/transform values on the same call).
      push({ scope: 'all', reason: 'projectFormat' });
      break;
    }
    case 'mediaReplace': {
      if (!mediaId) { pushWarn(warnings, `mediaReplace without a usable media id ${describe(event.mediaId)}; nothing invalidated.`); break; }
      push({ scope: 'media', mediaId, reason: 'mediaReplace' });
      break;
    }
    case 'mediaRemove': {
      if (!mediaId) { pushWarn(warnings, `mediaRemove without a usable media id ${describe(event.mediaId)}; nothing invalidated.`); break; }
      push({ scope: 'media', mediaId, reason: 'mediaRemove' });
      break;
    }
    case 'subtitleEdit':
    case 'brandEdit': {
      // Documented no-op: executor-drawn per-frame overlays, not cache
      // entries (rule table). No warning - this is a known kind, not junk.
      break;
    }
    default: {
      pushWarn(warnings, `Unknown edit kind ${describe(event.kind)}; nothing invalidated.`);
      break;
    }
  }
  return deepFreeze({ directives, warnings });
}

// ---------- the reducer (LRU by byte budget) ----------
// State shape (frozen):
//   { config, seq, entries: [record...], usedBytes,
//     tombstones: { evicted: [], invalidated: [], rejected: [] },
//     stats: { requests, hits, misses, hitRate, missReasons: {...},
//              puts, putsRejected, putBytes, evictions, evictedBytes,
//              invalidations, invalidatedEntries, clears, rejectedOps,
//              budgetBytes, usedBytes, entryCount },
//     lastResult }
const isState = (s) => isObj(s) && isObj(s.config) && isObj(s.stats)
  && Number.isFinite(s.seq) && Array.isArray(s.entries)
  && Number.isFinite(s.usedBytes) && isObj(s.tombstones)
  && Array.isArray(s.tombstones.evicted) && Array.isArray(s.tombstones.invalidated)
  && Array.isArray(s.tombstones.rejected);

export function initialCacheState(rawConfig = null) {
  const { config, warnings } = normalizeCacheConfig(rawConfig);
  const state = deepFreeze({
    config,
    seq: 0,
    entries: [],
    usedBytes: 0,
    tombstones: deepFreeze({ evicted: [], invalidated: [], rejected: [] }),
    stats: deepFreeze({
      requests: 0, hits: 0, misses: 0, hitRate: 0,
      missReasons: deepFreeze({ cold: 0, evicted: 0, invalidated: 0, notCachedPolicy: 0 }),
      puts: 0, putsRejected: 0, putBytes: 0,
      evictions: 0, evictedBytes: 0,
      invalidations: 0, invalidatedEntries: 0, clears: 0, rejectedOps: 0,
      budgetBytes: config.budgetBytes, usedBytes: 0, entryCount: 0
    }),
    lastResult: null
  });
  return deepFreeze({ state, warnings });
}

const withStats = (stats, patch) => {
  const next = { ...stats, ...patch };
  next.hitRate = next.requests > 0 ? next.hits / next.requests : 0;
  return next;
};

const pushTombstone = (list, keys) => {
  const out = [...list];
  for (const k of keys) if (!out.includes(k)) out.push(k);
  return out.length > TOMBSTONE_CAP ? out.slice(out.length - TOMBSTONE_CAP) : out;
};

const pruneTombstones = (tombstones, key) => deepFreeze({
  evicted: tombstones.evicted.filter(k => k !== key),
  invalidated: tombstones.invalidated.filter(k => k !== key),
  rejected: tombstones.rejected.filter(k => k !== key)
});

// Fully deterministic LRU victim pick: (lastUsedSeq, insertedSeq, key).
const pickLruIndex = (entries) => {
  let best = -1;
  for (let i = 0; i < entries.length; i++) {
    if (best < 0) { best = i; continue; }
    const a = entries[i], b = entries[best];
    if (a.lastUsedSeq < b.lastUsedSeq) { best = i; continue; }
    if (a.lastUsedSeq > b.lastUsedSeq) continue;
    if (a.insertedSeq < b.insertedSeq) { best = i; continue; }
    if (a.insertedSeq > b.insertedSeq) continue;
    if (a.key < b.key) best = i;
  }
  return best;
};

const evictToFit = (state, entries, usedBytes, warnings) => {
  const evictedKeys = [];
  let evictedBytes = 0;
  while (usedBytes > state.config.budgetBytes && entries.length > 0) {
    const idx = pickLruIndex(entries);
    const victim = entries[idx];
    entries.splice(idx, 1);
    usedBytes -= victim.bytes;
    evictedKeys.push(victim.key);
    evictedBytes += victim.bytes;
  }
  return { entries, usedBytes, evictedKeys, evictedBytes };
};

const finish = (state, patch) => deepFreeze({ ...state, ...patch });

const rejectOp = (state, warnings, extra = {}) => {
  const stats = withStats(state.stats, { rejectedOps: state.stats.rejectedOps + 1 });
  return finish(state, {
    stats,
    lastResult: deepFreeze({ op: null, ok: false, warnings: deepFreeze([...warnings]), ...extra })
  });
};

// get: hit refreshes recency; miss classifies the reason via tombstone
// priority (invalidated > evicted > rejected) else cold.
const applyGet = (state, op, warnings) => {
  const key = typeof op.key === 'string' && op.key.trim() ? op.key.trim() : null;
  if (!key) {
    pushWarn(warnings, `get without a usable key ${describe(op.key)}; ignored.`);
    return rejectOp(state, warnings);
  }
  const idx = state.entries.findIndex(e => e.key === key);
  if (idx >= 0) {
    const entries = state.entries.slice();
    const rec = deepFreeze({ ...entries[idx], lastUsedSeq: state.seq + 1 });
    entries[idx] = rec;
    const stats = withStats(state.stats, {
      requests: state.stats.requests + 1,
      hits: state.stats.hits + 1
    });
    return finish(state, {
      seq: state.seq + 1,
      entries,
      tombstones: pruneTombstones(state.tombstones, key),
      stats,
      lastResult: deepFreeze({ op: 'get', ok: true, hit: true, entry: rec, reason: null, warnings: deepFreeze([]) })
    });
  }
  let reason = 'cold';
  if (state.tombstones.invalidated.includes(key)) reason = 'invalidated';
  else if (state.tombstones.evicted.includes(key)) reason = 'evicted';
  else if (state.tombstones.rejected.includes(key)) reason = 'not-cached-policy';
  const statKey = REASON_TO_STAT_KEY[reason];
  const missReasons = { ...state.stats.missReasons, [statKey]: state.stats.missReasons[statKey] + 1 };
  const stats = withStats(state.stats, { requests: state.stats.requests + 1, misses: state.stats.misses + 1, missReasons });
  return finish(state, {
    stats,
    lastResult: deepFreeze({ op: 'get', ok: true, hit: false, entry: null, reason, warnings: deepFreeze([]) })
  });
};

// put: policy-gated (oversized refuses into the rejected tombstone), then
// replace-or-insert, then evict LRU until the budget holds.
const applyPut = (state, op, warnings) => {
  const entryIn = op.entry;
  if (!isObj(entryIn)) {
    pushWarn(warnings, 'put without an entry object; ignored.');
    return rejectOp(state, warnings);
  }
  const key = typeof entryIn.key === 'string' && entryIn.key.trim() ? entryIn.key.trim() : null;
  if (!key) {
    pushWarn(warnings, `put entry key ${describe(entryIn.key)} is not a usable string; ignored.`);
    return rejectOp(state, warnings);
  }
  const bytes = numOf(entryIn.bytes);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    pushWarn(warnings, `put entry bytes ${describe(entryIn.bytes)} are not a positive number; ignored.`);
    return rejectOp(state, warnings);
  }
  const clipId = usableId(entryIn.clipId) || '';
  if (!clipId) pushWarn(warnings, 'put entry has no clip id; clip-scoped invalidation cannot match it.');
  const mediaId = usableId(entryIn.mediaId) || '';
  if (!mediaId) pushWarn(warnings, 'put entry has no media id; media-scoped invalidation cannot match it.');
  const sourceSlot = Number.isSafeInteger(entryIn.sourceSlot) ? entryIn.sourceSlot : null;
  if (entryIn.sourceSlot != null && sourceSlot == null) {
    pushWarn(warnings, `put entry sourceSlot ${describe(entryIn.sourceSlot)} is not a safe integer; stored as null.`);
  }
  const compositeHash = typeof entryIn.compositeHash === 'string' ? entryIn.compositeHash : '';
  const format = typeof entryIn.format === 'string' ? entryIn.format : 'rgba';
  const frame = isObj(entryIn.frame) ? deepFreeze({
    width: (() => { const n = numOf(entryIn.frame.width); return Number.isFinite(n) && n > 0 ? Math.round(n) : state.config.frame.width; })(),
    height: (() => { const n = numOf(entryIn.frame.height); return Number.isFinite(n) && n > 0 ? Math.round(n) : state.config.frame.height; })(),
    fps: (() => { const n = numOf(entryIn.frame.fps); return Number.isFinite(n) && n > 0 ? n : state.config.frame.fps; })()
  }) : state.config.frame;

  // Policy gate: a single frame larger than the whole budget can never be
  // cached - refuse loudly into the rejected tombstone (later gets report
  // not-cached-policy instead of silently churning).
  if (bytes > state.config.budgetBytes) {
    const stats = withStats(state.stats, { putsRejected: state.stats.putsRejected + 1 });
    return finish(state, {
      stats,
      tombstones: deepFreeze({ ...state.tombstones, rejected: pushTombstone(state.tombstones.rejected, [key]) }),
      lastResult: deepFreeze({ op: 'put', ok: true, stored: false, key, reason: 'oversized', evicted: deepFreeze([]), warnings: deepFreeze([...warnings]) })
    });
  }

  let entries = state.entries.slice();
  let usedBytes = state.usedBytes;
  const idx = entries.findIndex(e => e.key === key);
  if (idx >= 0) usedBytes -= entries[idx].bytes; // replace: the old bytes leave
  const rec = deepFreeze({
    key, clipId, mediaId, frame, sourceSlot, compositeHash, bytes, format,
    insertedSeq: state.seq + 1,
    lastUsedSeq: state.seq + 1
  });
  if (idx >= 0) entries[idx] = rec;
  else entries.push(rec);
  usedBytes += bytes;

  const ev = evictToFit(state, entries, usedBytes, warnings);
  const stats = withStats(state.stats, {
    puts: state.stats.puts + 1,
    putBytes: state.stats.putBytes + bytes,
    evictions: state.stats.evictions + ev.evictedKeys.length,
    evictedBytes: state.stats.evictedBytes + ev.evictedBytes,
    usedBytes: ev.usedBytes,
    entryCount: ev.entries.length
  });
  // The re-put key leaves every tombstone (it is live again); the keys this
  // put evicted join the evicted tombstone (FIFO-capped).
  const pruned = pruneTombstones(state.tombstones, key);
  return finish(state, {
    seq: state.seq + 1,
    entries: ev.entries,
    usedBytes: ev.usedBytes,
    tombstones: deepFreeze({
      ...pruned,
      evicted: pushTombstone(pruned.evicted, ev.evictedKeys)
    }),
    stats,
    lastResult: deepFreeze({
      op: 'put', ok: true, stored: true, key, reason: null,
      evicted: deepFreeze(ev.evictedKeys),
      warnings: deepFreeze([...warnings])
    })
  });
};

const validateDirective = (d, warnings) => {
  if (!isObj(d)) { pushWarn(warnings, `invalidate directive ${describe(d)} is not an object; skipped.`); return null; }
  const scope = typeof d.scope === 'string' ? d.scope.trim() : '';
  if (!DIRECTIVE_SCOPES.includes(scope)) {
    pushWarn(warnings, `invalidate directive scope ${describe(d.scope)} is unknown; skipped.`);
    return null;
  }
  if (scope === 'media') {
    const mediaId = usableId(d.mediaId);
    if (!mediaId) { pushWarn(warnings, 'invalidate media directive without a usable mediaId; skipped.'); return null; }
    return { scope, mediaId };
  }
  if (scope === 'clip' || scope === 'composite') {
    const clipId = usableId(d.clipId);
    if (!clipId) { pushWarn(warnings, `invalidate ${scope} directive without a usable clipId; skipped.`); return null; }
    if (scope === 'composite') {
      const staleHash = typeof d.staleHash === 'string' && d.staleHash ? d.staleHash : null;
      if (!staleHash) { pushWarn(warnings, 'invalidate composite directive without a staleHash; skipped.'); return null; }
      return { scope, clipId, staleHash };
    }
    return { scope, clipId };
  }
  return { scope }; // 'all'
};

// invalidate: apply directives in order; an entry dropped by an earlier
// directive is never re-counted (dedupe guard), and every dropped key is
// tombstoned as invalidated.
const applyInvalidate = (state, op, warnings) => {
  const dirs = Array.isArray(op.directives) ? op.directives : null;
  if (!dirs) {
    pushWarn(warnings, `invalidate without a directives array ${describe(op.directives)}; ignored.`);
    return rejectOp(state, warnings);
  }
  let entries = state.entries.slice();
  let usedBytes = state.usedBytes;
  let applied = 0;
  const droppedKeys = [];
  const droppedSet = new Set();
  for (const raw of dirs) {
    const d = validateDirective(raw, warnings);
    if (!d) continue;
    applied++;
    entries = entries.filter(e => {
      const match =
        d.scope === 'all' ||
        (d.scope === 'media' && e.mediaId === d.mediaId) ||
        (d.scope === 'clip' && e.clipId === d.clipId) ||
        (d.scope === 'composite' && e.clipId === d.clipId && e.compositeHash === d.staleHash);
      if (!match) return true;
      if (!droppedSet.has(e.key)) {
        droppedSet.add(e.key);
        droppedKeys.push(e.key);
        usedBytes -= e.bytes;
      }
      return false;
    });
  }
  const stats = withStats(state.stats, {
    invalidations: state.stats.invalidations + applied,
    invalidatedEntries: state.stats.invalidatedEntries + droppedKeys.length,
    usedBytes,
    entryCount: entries.length
  });
  return finish(state, {
    entries,
    usedBytes,
    tombstones: deepFreeze({ ...state.tombstones, invalidated: pushTombstone(state.tombstones.invalidated, droppedKeys) }),
    stats,
    lastResult: deepFreeze({ op: 'invalidate', ok: true, directives: applied, dropped: droppedKeys.length, droppedKeys: deepFreeze(droppedKeys), warnings: deepFreeze([...warnings]) })
  });
};

// clear: an explicit user action (the S86-B "clear cache" button). Dropped
// keys ride the invalidated tombstone (they WERE cached; an explicit clear
// is an invalidation) with the documented TOMBSTONE_CAP caveat.
const applyClear = (state, op, warnings) => {
  const droppedKeys = state.entries.map(e => e.key);
  const stats = withStats(state.stats, {
    clears: state.stats.clears + 1,
    invalidatedEntries: state.stats.invalidatedEntries + droppedKeys.length,
    usedBytes: 0,
    entryCount: 0
  });
  return finish(state, {
    entries: [],
    usedBytes: 0,
    tombstones: deepFreeze({ ...state.tombstones, invalidated: pushTombstone(state.tombstones.invalidated, droppedKeys) }),
    stats,
    lastResult: deepFreeze({ op: 'clear', ok: true, dropped: droppedKeys.length, warnings: deepFreeze([...warnings]) })
  });
};

const applySetBudget = (state, op, warnings) => {
  const n = numOf(op.budgetBytes);
  if (!Number.isFinite(n) || n <= 0) {
    pushWarn(warnings, `setBudget ${describe(op.budgetBytes)} is not a positive number; ignored.`);
    return rejectOp(state, warnings);
  }
  let entries = state.entries.slice();
  let usedBytes = state.usedBytes;
  const ev = evictToFit({ ...state, config: { ...state.config, budgetBytes: n } }, entries, usedBytes, warnings);
  const stats = withStats(state.stats, {
    budgetBytes: n,
    evictions: state.stats.evictions + ev.evictedKeys.length,
    evictedBytes: state.stats.evictedBytes + ev.evictedBytes,
    usedBytes: ev.usedBytes,
    entryCount: ev.entries.length
  });
  return finish(state, {
    config: deepFreeze({ ...state.config, budgetBytes: n }),
    entries: ev.entries,
    usedBytes: ev.usedBytes,
    tombstones: deepFreeze({
      ...state.tombstones,
      evicted: pushTombstone(state.tombstones.evicted, ev.evictedKeys)
    }),
    stats,
    lastResult: deepFreeze({ op: 'setBudget', ok: true, budgetBytes: n, evicted: deepFreeze(ev.evictedKeys), warnings: deepFreeze([...warnings]) })
  });
};

// The ONE loud refusal (documented error policy): a structurally invalid
// state is an engine-contract violation, not junk tolerance.
export function applyCacheOp(state, op) {
  if (!isState(state)) {
    throw new TypeError('applyCacheOp: state is not a preview-cache state (engine contract violation - build it with initialCacheState).');
  }
  // Byte-stability contract when off: EVERY op returns the identical state
  // object - no stats, no entries, no lastResult movement.
  if (!state.config.enabled) return state;
  const warnings = [];
  const kind = isObj(op) && typeof op.op === 'string' ? op.op.trim() : '';
  if (kind === 'get') return applyGet(state, op, warnings);
  if (kind === 'put') return applyPut(state, op, warnings);
  if (kind === 'invalidate') return applyInvalidate(state, op, warnings);
  if (kind === 'clear') return applyClear(state, op, warnings);
  if (kind === 'setBudget') return applySetBudget(state, op, warnings);
  pushWarn(warnings, `Cache op kind ${describe(op && op.op)} is unknown; ignored.`);
  return rejectOp(state, warnings);
}

// ---------- session wrapper (the ergonomic seam for S86-B) ----------
// A thin shell over the reducer: holds the current frozen state, exposes
// get/put/invalidate/clear/setBudget/stats/warmup. All results frozen.
// When the cache is disabled: get/put are inert (no state movement, no
// stats), invalidate still PLANS (pure) but drops nothing.
export function createFrameCache(rawConfig = null) {
  const init = initialCacheState(rawConfig);
  let state = init.state;
  const session = {
    get config() { return state.config; },
    get state() { return state; },
    get initialWarnings() { return init.warnings; },
    get(key) {
      if (!state.config.enabled) {
        return deepFreeze({ hit: false, entry: null, reason: null, warnings: deepFreeze([]) });
      }
      state = applyCacheOp(state, { op: 'get', key });
      const r = state.lastResult;
      return deepFreeze({ hit: r.hit, entry: r.entry, reason: r.reason, warnings: r.warnings });
    },
    put(entryInput) {
      if (!state.config.enabled) {
        return deepFreeze({ stored: false, key: null, evicted: deepFreeze([]), warnings: deepFreeze([]) });
      }
      const built = buildCacheEntry(isObj(entryInput) ? { ...entryInput, config: state.config } : entryInput);
      if (!built.entry) {
        return deepFreeze({ stored: false, key: null, evicted: deepFreeze([]), warnings: built.warnings });
      }
      state = applyCacheOp(state, { op: 'put', entry: built.entry });
      const r = state.lastResult;
      return deepFreeze({
        stored: r.stored,
        key: r.key,
        evicted: r.evicted || deepFreeze([]),
        warnings: deepFreeze([...built.warnings, ...r.warnings])
      });
    },
    invalidate(event) {
      const plan = planInvalidation(event);
      if (!state.config.enabled) {
        return deepFreeze({ directives: plan.directives, dropped: 0, warnings: plan.warnings });
      }
      state = applyCacheOp(state, { op: 'invalidate', directives: plan.directives });
      const r = state.lastResult;
      return deepFreeze({
        directives: plan.directives,
        dropped: r.dropped != null ? r.dropped : 0,
        warnings: r.warnings
      });
    },
    clear() {
      if (!state.config.enabled) {
        return deepFreeze({ cleared: false, dropped: 0, warnings: deepFreeze([]) });
      }
      state = applyCacheOp(state, { op: 'clear' });
      const r = state.lastResult;
      return deepFreeze({ cleared: true, dropped: r.dropped, warnings: r.warnings });
    },
    setBudget(budgetBytes) {
      if (!state.config.enabled) {
        return deepFreeze({ ok: false, evicted: deepFreeze([]), warnings: deepFreeze([]) });
      }
      state = applyCacheOp(state, { op: 'setBudget', budgetBytes });
      const r = state.lastResult;
      return deepFreeze({ ok: r.ok === true, budgetBytes: r.budgetBytes != null ? r.budgetBytes : null, evicted: r.evicted || deepFreeze([]), warnings: r.warnings });
    },
    stats() { return state.stats; },
    warmup(args) {
      return planWarmup(isObj(args) ? { ...args, config: state.config } : args);
    }
  };
  return deepFreeze(session);
}