// renderer/js/keyframes.js - keyframe animation for clip motion (Sprint 9).
// Pure ESM, zero imports: safe in the browser renderer AND the headless CLI
// (cli.mjs loads the core via NOVACUT_CORE), and unit-testable in node --test.
//
// DATA MODEL
//   clip.keyframes = [{ t, prop, value, ease }, ...]
//     t      - CLIP-RELATIVE timeline seconds (0 = clip start). The exporter's
//              per-clip filter chain resets PTS with setpts=PTS-STARTPTS, so
//              ffmpeg's `t` variable inside that chain is exactly this time
//              base (timeline seconds, speed-adjusted).
//     prop   - one of KEYFRAME_PROPS: 'x' | 'y' | 'scale' | 'rotation'
//     value  - finite number in the same units as clip.transform (x/y = pixels,
//              scale = multiplier, rotation = degrees)
//     ease   - 'linear' (default) | 'ease' (smoothstep 3p^2 - 2p^3)
//   Lists are kept sorted by t; equal times keep insertion order (stable sort).
//
// SCOPE: opacity keyframes are OUT of scope for Sprint 9 - an 'opacity' prop
// is treated as unknown and dropped with a warning. Add it only together with
// a matching exporter/preview implementation.
//
// SEGMENT EASING RULE: the ease flag of the EARLIER key of a pair drives the
// interpolation between the two ('ease out' semantics). The final key's ease
// is never consumed by interpolation (kept for UI symmetry).
//
// INTERPOLATION CONTRACT (evaluate vs keyframeExpr - the two must stay in sync):
//   - piecewise between neighbouring keys of the SAME prop;
//   - 'ease' segments use smoothstep p*p*(3-2*p) on the pair progress p;
//   - clamped at both ends: t before the first key -> first value, t after the
//     last key -> last value;
//   - a prop with no valid keys yields undefined (callers fall back to the
//     static clip.transform value).
// keyframeExpr() emits the SAME math as an ffmpeg expression string. Export
// constants are rounded with toFixed(4) (see EXPRESSION SAFETY below), so the
// graph evaluates the identical formula on slightly rounded constants.

export const KEYFRAME_PROPS = ['x', 'y', 'scale', 'rotation'];
export const KEYFRAME_EASES = ['linear', 'ease'];
// Hard cap per clip (untrusted input): lists longer than this are truncated
// after sorting - the earliest keys win. Mirrors validate.js LIMITS policy.
export const KEYFRAME_LIMIT = 200;
// Times are clamped into [0, KEYFRAME_MAX_TIME]; KEYFRAME_MAX_TIME mirrors
// validate.js MAX_TIME so a hand-edited project cannot poison timeline math.
export const KEYFRAME_MAX_TIME = 1e7;
// Key values are clamped to +/-KEYFRAME_MAX_VALUE. Beyond that a value is
// meaningless for pixels/scale/degrees AND toFixed() would emit exponential
// notation, which ffmpeg expressions cannot parse.
export const KEYFRAME_MAX_VALUE = 1e6;

const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// r6 rounding for preset-computed values; -0 normalises to 0 so deepEqual
// comparisons and JSON output stay clean.
const r6 = (x) => { const r = Math.round(x * 1e6) / 1e6; return r === 0 ? 0 : r; };

// ---------- normalization ----------
// Repair/drop untrusted keyframe entries. Returns a NEW array of new objects
// (the input is never mutated); `warn` is an optional callback invoked once
// per repair/drop with a self-describing message (callers add their own clip
// context, e.g. validate.js prefixes "Clip <id>: ").
//   - non-object / array entries: dropped
//   - t: non-finite -> dropped; negative or over KEYFRAME_MAX_TIME -> clamped
//   - prop: outside KEYFRAME_PROPS -> dropped (this is how 'opacity' goes)
//   - value: non-finite -> dropped; clamped to +/-KEYFRAME_MAX_VALUE
//   - ease: missing/null -> 'linear' silently; 'ease' kept; anything else ->
//     'linear' with a warning (whitelist)
//   - result is stable-sorted by t and truncated to KEYFRAME_LIMIT entries
export function normalizeKeyframes(list, warn = null) {
  const w = typeof warn === 'function' ? warn : () => {};
  const out = [];
  if (!Array.isArray(list)) {
    w('keyframes field is not an array; ignored.');
    return out;
  }
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (!k || typeof k !== 'object' || Array.isArray(k)) {
      w(`dropped keyframe #${i}: not an object.`);
      continue;
    }
    const tRaw = Number(k.t);
    if (!Number.isFinite(tRaw)) {
      w(`dropped keyframe #${i}: non-finite time ${JSON.stringify(k.t == null ? null : String(k.t).slice(0, 20))}.`);
      continue;
    }
    let t = clampNum(tRaw, 0, KEYFRAME_MAX_TIME);
    if (t !== tRaw) w(`keyframe #${i} time ${tRaw} clamped to ${t}.`);
    const prop = k.prop;
    if (!KEYFRAME_PROPS.includes(prop)) {
      w(`dropped keyframe #${i}: unknown prop "${String(prop == null ? '' : prop).slice(0, 20)}" (opacity keyframes are not supported yet).`);
      continue;
    }
    const vRaw = Number(k.value);
    if (!Number.isFinite(vRaw)) {
      w(`dropped keyframe #${i} (${prop}@${t}): non-finite value.`);
      continue;
    }
    const value = clampNum(vRaw, -KEYFRAME_MAX_VALUE, KEYFRAME_MAX_VALUE);
    if (value !== vRaw) w(`keyframe #${i} (${prop}@${t}) value clamped to ${value}.`);
    let ease = 'linear';
    if (k.ease !== undefined && k.ease !== null) {
      if (k.ease === 'ease') ease = 'ease';
      else if (k.ease !== 'linear') {
        w(`keyframe #${i} (${prop}@${t}): unknown ease "${String(k.ease).slice(0, 20)}"; using linear.`);
      }
    }
    out.push({ t, prop, value, ease });
  }
  out.sort((a, b) => a.t - b.t); // stable: equal times keep insertion order
  if (out.length > KEYFRAME_LIMIT) {
    w(`keyframe list truncated to ${KEYFRAME_LIMIT} entries (earliest times kept).`);
    out.length = KEYFRAME_LIMIT;
  }
  return out;
}

// Pure add: returns a NEW list with kf added. A valid kf replacing an existing
// (t, prop) pair updates that key in place of the old one (editor semantics:
// setting a key twice at the same spot changes it). Invalid kf -> the list is
// returned normalized but unchanged.
export function addKeyframe(list, kf) {
  const base = normalizeKeyframes(list);
  const one = normalizeKeyframes([kf]);
  if (!one.length) return base;
  const k = one[0];
  const out = base.filter(e => !(e.t === k.t && e.prop === k.prop));
  out.push(k);
  out.sort((a, b) => a.t - b.t);
  return out;
}

// Pure remove: drops every entry whose prop matches and whose time equals t
// within 1e-9 (float-safe equality). Returns a NEW list; non-finite t removes
// nothing.
export function removeKeyframe(list, t, prop) {
  if (!Array.isArray(list)) return [];
  const tt = Number(t);
  if (!Number.isFinite(tt)) return list.slice();
  return list.filter(k => !k || !(k.prop === prop && Number.isFinite(Number(k.t)) && Math.abs(Number(k.t) - tt) < 1e-9));
}

// Keys of one prop, in list order (a normalized list is already t-sorted).
// Returns a NEW array; unknown props yield [].
export function keyframesForProp(list, prop) {
  if (!Array.isArray(list) || !KEYFRAME_PROPS.includes(prop)) return [];
  return list.filter(k => k && typeof k === 'object' && k.prop === prop);
}

// True when the clip carries at least one keyframe entry. An empty array (or a
// missing field) means "static": callers must keep the byte-identical static
// code path.
export function hasKeyframes(clip) {
  return !!(clip && Array.isArray(clip.keyframes) && clip.keyframes.length > 0);
}

// ---------- interpolation ----------
// Defensive per-prop view of a list: keeps only valid entries for `prop`,
// clamps t/value into range, stable-sorts by t, and dedupes equal times
// keeping the LAST entry (same rule addKeyframe uses when replacing). Used by
// both evaluate() and keyframeExpr() so the two can never drift apart.
function cleanKeys(list, prop) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const k of list) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) continue;
    if (k.prop !== prop) continue;
    const t = Number(k.t);
    const value = Number(k.value);
    if (!Number.isFinite(t) || !Number.isFinite(value)) continue;
    out.push({
      t: clampNum(t, 0, KEYFRAME_MAX_TIME),
      prop,
      value: clampNum(value, -KEYFRAME_MAX_VALUE, KEYFRAME_MAX_VALUE),
      ease: k.ease === 'ease' ? 'ease' : 'linear'
    });
  }
  out.sort((a, b) => a.t - b.t);
  const byT = new Map();
  for (const k of out) byT.set(k.t, k); // later duplicate overwrites, first-seen order kept
  return [...byT.values()];
}

const smoothstep = (p) => p * p * (3 - 2 * p);

// Interpolated value of `prop` at clip-relative time t, or undefined when the
// prop has no valid keys (caller falls back to the static transform). See the
// INTERPOLATION CONTRACT header.
export function evaluate(list, t, prop) {
  const keys = cleanKeys(list, prop);
  if (!keys.length) return undefined;
  const tt = Number(t);
  if (!Number.isFinite(tt)) return undefined;
  if (tt <= keys[0].t) return keys[0].value;
  const last = keys[keys.length - 1];
  if (tt >= last.t) return last.value;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (tt >= a.t && tt <= b.t) {
      const span = b.t - a.t; // > 0: cleanKeys deduped equal times
      const p = span > 0 ? (tt - a.t) / span : 1;
      const e = a.ease === 'ease' ? smoothstep(p) : p;
      return a.value + (b.value - a.value) * e;
    }
  }
  return last.value; // unreachable (the loop covers [first.t, last.t])
}

// ---------- ffmpeg expression ----------
// The SAME evaluate() math as an ffmpeg expression string over the filter's
// `t` variable (clip-relative seconds - the exporter's per-clip chain resets
// PTS with setpts=PTS-STARTPTS before these filters run). Returns null when
// the prop has no valid keys.
//
// EXPRESSION SAFETY: every constant is emitted via toFixed(4) - validated
// numbers only, never user text - and each number/operand is parenthesised so
// negative values can never produce an ambiguous "--" sequence. The formula
// structure mirrors evaluate() 1:1 (leading clamp, between() segments,
// trailing clamp default); the ONLY deviation is the 4-decimal rounding of
// constants (export approximation, <= 1e-4 relative).
//
// ffmpeg evaluator notes honoured here: 2-argument min()/max() only (we emit
// none), between()/lt()/if() are supported, and bare w/h are NOT used (scale
// expressions must reference in_w/in_h - the caller composes those).
export function keyframeExpr(list, prop, opts = {}) {
  const digits = Number.isFinite(opts.digits) ? clampNum(Math.round(opts.digits), 0, 12) : 4;
  const keys = cleanKeys(list, prop);
  if (!keys.length) return null;
  const fx = (n) => Number(n).toFixed(digits);
  if (keys.length === 1) return fx(keys[0].value);
  // innermost default: t beyond the last key clamps to the last value
  let expr = fx(keys[keys.length - 1].value);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i], b = keys[i + 1];
    const span = b.t - a.t; // > 0 after dedupe
    const q = `((t-${fx(a.t)})/${fx(span)})`;
    const p = a.ease === 'ease' ? `(${q}*${q}*(3-2*${q}))` : q;
    const val = `(${fx(a.value)})+(((${fx(b.value)})-(${fx(a.value)}))*${p})`;
    expr = `if(between(t,${fx(a.t)},${fx(b.t)}),${val},${expr})`;
  }
  return `if(lt(t,${fx(keys[0].t)}),${fx(keys[0].value)},${expr})`;
}

// ---------- preview integration ----------
// Resolved transform for one draw at clip-relative time `localT`: static
// clip.transform values, with every keyframed prop replaced by its evaluated
// value. Returns plain finite numbers (non-finite static values fall back to
// the defaults), so canvas math never sees NaN. No keyframes -> the static
// values, i.e. behaviour identical to before Sprint 9.
export function resolveTransform(clip, localT) {
  const tf = (clip && clip.transform) || {};
  const numOr = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  let x = numOr(tf.x, 0);
  let y = numOr(tf.y, 0);
  let scale = numOr(tf.scale, 1);
  let rotation = numOr(tf.rotation, 0);
  if (hasKeyframes(clip)) {
    const ex = evaluate(clip.keyframes, localT, 'x');
    if (ex !== undefined) x = ex;
    const ey = evaluate(clip.keyframes, localT, 'y');
    if (ey !== undefined) y = ey;
    const es = evaluate(clip.keyframes, localT, 'scale');
    if (es !== undefined) scale = es;
    const er = evaluate(clip.keyframes, localT, 'rotation');
    if (er !== undefined) rotation = er;
  }
  return { x, y, scale, rotation };
}

// ---------- preset builders ----------
// Pure + deterministic: same opts -> deep-equal keyframes. Each returns
// { keyframes, warnings }; invalid opts are repaired to defaults with a
// warning instead of throwing. Durations are clip-relative: keys always span
// [0, duration] so the animation fills the clip.

const PRESET_MIN_DURATION = 0.05;
const PRESET_MAX_DURATION = 3600;

function presetDuration(v, dflt, warnings) {
  if (v === undefined || v === null) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) {
    warnings.push(`Invalid duration ${JSON.stringify(String(v).slice(0, 20))}; using ${dflt}s.`);
    return dflt;
  }
  const c = clampNum(n, PRESET_MIN_DURATION, PRESET_MAX_DURATION);
  if (c !== n) warnings.push(`Duration ${n}s clamped to ${c}s.`);
  return c;
}

function presetNum(v, dflt, lo, hi, warnings, label) {
  if (v === undefined || v === null) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) {
    warnings.push(`Invalid ${label} ${JSON.stringify(String(v).slice(0, 20))}; using ${dflt}.`);
    return dflt;
  }
  const c = clampNum(n, lo, hi);
  if (c !== n) warnings.push(`${label} ${n} clamped to ${c}.`);
  return c;
}

// Ken Burns punch-in: scale scaleFrom -> scaleTo across the clip, eased.
// When the zoom centre (centerX, centerY - frame fractions, default 0.5/0.5)
// is off-centre, matching x/y drift keys keep that point visually fixed while
// the scale grows: X(t) = (0.5 - centerX) * (S(t) - 1) * frameWidth (and the
// same for y with frameHeight). opts.width/height default to the 1920x1080
// project default - pass the real frame size for pixel-exact drift.
export function kenBurnsPunchIn(opts = {}) {
  const warnings = [];
  const duration = presetDuration(opts.duration, 4, warnings);
  const scaleFrom = presetNum(opts.scaleFrom, 1, 0.01, 100, warnings, 'scaleFrom');
  const scaleTo = presetNum(opts.scaleTo, 1.15, 0.01, 100, warnings, 'scaleTo');
  const cx = presetNum(opts.centerX, 0.5, 0, 1, warnings, 'centerX');
  const cy = presetNum(opts.centerY, 0.5, 0, 1, warnings, 'centerY');
  const fw = presetNum(opts.width, 1920, 2, 16384, warnings, 'width');
  const fh = presetNum(opts.height, 1080, 2, 16384, warnings, 'height');
  const keyframes = [
    { t: 0, prop: 'scale', value: scaleFrom, ease: 'ease' },
    { t: duration, prop: 'scale', value: scaleTo, ease: 'linear' }
  ];
  if (cx !== 0.5 || cy !== 0.5) {
    const x0 = r6((0.5 - cx) * (scaleFrom - 1) * fw);
    const x1 = r6((0.5 - cx) * (scaleTo - 1) * fw);
    const y0 = r6((0.5 - cy) * (scaleFrom - 1) * fh);
    const y1 = r6((0.5 - cy) * (scaleTo - 1) * fh);
    keyframes.push(
      { t: 0, prop: 'x', value: x0, ease: 'ease' },
      { t: duration, prop: 'x', value: x1, ease: 'linear' },
      { t: 0, prop: 'y', value: y0, ease: 'ease' },
      { t: duration, prop: 'y', value: y1, ease: 'linear' }
    );
  }
  keyframes.sort((a, b) => a.t - b.t); // stable: equal times keep insertion order
  return { keyframes, warnings };
}

// Slow x/y pan: drifts between per-axis endpoints across the clip. Defaults
// are a gentle diagonal centred on the static position (x sweeps -distance/2
// -> +distance/2, y -distance/4 -> +distance/4, distance default 60px);
// fromX/toX/fromY/toY override individual endpoints. Eased for a soft start.
export function drift(opts = {}) {
  const warnings = [];
  const duration = presetDuration(opts.duration, 4, warnings);
  const distance = presetNum(opts.distance, 60, 0, 10000, warnings, 'distance');
  const x0 = presetNum(opts.fromX, r6(-distance / 2), -KEYFRAME_MAX_VALUE, KEYFRAME_MAX_VALUE, warnings, 'fromX');
  const x1 = presetNum(opts.toX, r6(distance / 2), -KEYFRAME_MAX_VALUE, KEYFRAME_MAX_VALUE, warnings, 'toX');
  const y0 = presetNum(opts.fromY, r6(-distance / 4), -KEYFRAME_MAX_VALUE, KEYFRAME_MAX_VALUE, warnings, 'fromY');
  const y1 = presetNum(opts.toY, r6(distance / 4), -KEYFRAME_MAX_VALUE, KEYFRAME_MAX_VALUE, warnings, 'toY');
  const keyframes = [
    { t: 0, prop: 'x', value: x0, ease: 'ease' },
    { t: duration, prop: 'x', value: x1, ease: 'linear' },
    { t: 0, prop: 'y', value: y0, ease: 'ease' },
    { t: duration, prop: 'y', value: y1, ease: 'linear' }
  ];
  keyframes.sort((a, b) => a.t - b.t);
  return { keyframes, warnings };
}

// Spin-in entrance: one full rotation 360 -> 0 degrees combined with a
// scale 1.3 -> 1 settle, both eased across the clip.
export function spinIn(opts = {}) {
  const warnings = [];
  const duration = presetDuration(opts.duration, 1.5, warnings);
  const scaleFrom = presetNum(opts.scaleFrom, 1.3, 0.01, 100, warnings, 'scaleFrom');
  const scaleTo = presetNum(opts.scaleTo, 1, 0.01, 100, warnings, 'scaleTo');
  const keyframes = [
    { t: 0, prop: 'rotation', value: 360, ease: 'ease' },
    { t: duration, prop: 'rotation', value: 0, ease: 'linear' },
    { t: 0, prop: 'scale', value: scaleFrom, ease: 'ease' },
    { t: duration, prop: 'scale', value: scaleTo, ease: 'linear' }
  ];
  keyframes.sort((a, b) => a.t - b.t);
  return { keyframes, warnings };
}