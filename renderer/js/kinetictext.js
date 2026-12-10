// kinetictext.js - Sprint 77A (task-129): Kinetic Typography engine.
// Pure ESM, no DOM, no FFmpeg, no I/O: an EXTENDED title/text animation
// registry (beyond util.js TITLE_ANIMATIONS none/fade/pop/slideup) plus
// generators that turn an animation spec into (a) the drawtext expressions
// the exporter burns in and (b) the canvas-preview mirror.
//
// ---------- empirical basis (bundled FFmpeg 6.1.1-essentials, gyan.dev) ----
// Every expression shape below was probed against the bundled binary with
// real renders (320x180 color+drawtext, frame-brightness / bright-pixel
// measurement) before shipping - the same discipline as S63/S64/S70:
//   * alpha= IS evaluated per frame with `t` (ramp measured dark->bright).
//   * min()/max() take 2 args; nested min(1,min(a,b)) is the house form
//     (exporter.js animationExprs already relies on it). pow(), sin(), cos(),
//     if(c,a,b), lt(a,b), between(a,b,c) all evaluate. Commas inside the
//     quoted option value ('...') survive the filter-graph parser.
//   * x/y expressions accept the variables t, w, h, main_w, text_w, text_h
//     (probed accepted; the generator bakes numeric widths instead so the
//     expressions stay deterministic without depending on frame-size vars).
//   * fontsize= IS evaluated per frame as an expression (probed: constant
//     fontsize gives identical bright-pixel counts frame to frame, while
//     '20+40*t' grew 14x and if(lt(t,1),40,80) grew 3.7x = area ratio) -
//     this is what makes the continuous scale-bounce / zoomin specs real.
//   * enable='...' gates a filter per frame, and chaining several drawtext
//     filters with disjoint enable windows renders (probed: 3-step prefix
//     growth H -> HE -> HEY measured 288 -> 602 -> 816 bright pixels) -
//     the substrate for typewriter / per-word / per-line stagger.
//   * pow() with a negative base follows C semantics (probed), but every
//     generator below still keeps pow() bases >= 0 (the Q = max(0,1-p) form)
//     so no spec ever depends on that quirk.
//
// ---------- placeholders ----------
// Generated x/y strings may carry the house placeholders CENTER_X /
// CENTER_Y: titleFilter() already substitutes CENTER_Y with `y-text_h/2`;
// the additive wiring below also substitutes CENTER_X with the x base
// (`x-text_w/2`). Legacy specs (none/fade/pop/slideup) emit byte-identical
// strings to exporter.js animationExprs() (lines 614-641) - the y strings
// keep the same CENTER_Y convention and the 46/70px pop/slideup offsets.
//
// ---------- additive exporter wiring (S77-B or follow-up; NOT done here) --
// This engine only GENERATES expressions; rendering a NEW animation needs a
// mechanical additive case in exporter.js titleFilter()/animationExprs():
//   1. Legacy ids stay on the existing animationExprs() path untouched.
//   2. Single-filter kinetic ids: delegate to animationSpecToDrawtext() and
//      push its alpha/x/y/fontsize options. titleFilter must extend the y
//      substitution to x as well (CENTER_X -> `x-text_w/2`); when a
//      scalebounce/zoomin fontsize expression is present it replaces the
//      static `fontsize=${size}` option (probed: per-frame evaluated).
//   3. Steps kinds (typewriter / wordstagger / linestagger): call
//      typewriterSteps(text, spec) / staggerSteps(units, spec) at build time
//      and emit ONE chained drawtext filter per step (joined with ','),
//      each carrying its own text=, enable= and alpha= (plus the shared
//      x/y/fontsize base). Unknown ids must keep falling back to 'fade'
//      exactly like TITLE_ANIM_IDS does today, so old projects export
//      byte-identically while the new ids are purely additive.
//
// ---------- honesty notes ----------
//   * "wipe" ids are HARD edge slides (alpha stays 1): drawtext cannot
//     mask-reveal one string; a true mask wipe would need the ass= pipeline.
//     They give the hard-cut kinetic look; slide ids are the faded variants.
//   * pulse/flicker are sine-based (no noise function exists in ffmpeg
//     eval); strobe-like rather than random.
//   * staggerSteps() x offsets use the preview's 0.55*size/char advance
//     heuristic (same constant as preview.js charsPerLine) - the canvas
//     mirror measures real text, so the exporter side is approximate by
//     design; the alpha ramps (the visible effect) are exact.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r3 = (n) => Math.round(n * 1000) / 1000; // exporter.js round3 - byte parity

export const KINETIC_DEFAULTS = Object.freeze({
  entrance: 0.4,        // exporter animationExprs default
  duration: 1,          // exporter `Number(dur) || 1`
  entranceClamp: Object.freeze([0.16, 1.2]),   // animationExprs clamp
  titleEntranceClamp: Object.freeze([0.22, 0.8]), // titleFilter dur*0.28 clamp
  exit: 'fade',
  stagger: 0.12,
  staggerClamp: Object.freeze([0.02, 0.5]),
  width: 1920,
  height: 1080,
  fontSize: 64,
  staggerFontSize: 48,
  typewriterMaxSteps: 80,
  charAdvance: 0.55,    // preview.js charsPerLine heuristic
  wordGapFactor: 0.3
});

// The extended registry. `kind`: 'single' = one drawtext filter with
// alpha/x/y(/fontsize) expressions; 'steps' = chained drawtext filters
// (typewriter prefix growth / staggered units). Legacy ids must stay
// byte-identical to exporter.js animationExprs().
export const KINETIC_ANIMATIONS = Object.freeze([
  // legacy (util.js TITLE_ANIMATIONS) - untouched
  { id: 'none',       label: 'None',              family: 'legacy', kind: 'single' },
  { id: 'fade',       label: 'Fade in',           family: 'legacy', kind: 'single' },
  { id: 'pop',        label: 'Pop',               family: 'legacy', kind: 'single' },
  { id: 'slideup',    label: 'Slide up',          family: 'legacy', kind: 'single' },
  // kinetic slides (faded edge entrances)
  { id: 'slidown',    label: 'Slide down',        family: 'move',   kind: 'single' },
  { id: 'slideleft',  label: 'Slide left',        family: 'move',   kind: 'single' },
  { id: 'slideright', label: 'Slide right',       family: 'move',   kind: 'single' },
  // hard edge slides ("wipe" - no alpha ramp; see honesty notes)
  { id: 'wipeleft',   label: 'Wipe left',         family: 'hard',   kind: 'single' },
  { id: 'wiperight',  label: 'Wipe right',        family: 'hard',   kind: 'single' },
  { id: 'wipeup',     label: 'Wipe up',           family: 'hard',   kind: 'single' },
  { id: 'wipedown',   label: 'Wipe down',         family: 'hard',   kind: 'single' },
  // oscillation / scale (fontsize expressions - probed per-frame evaluated)
  { id: 'bounce',     label: 'Bounce',            family: 'osc',    kind: 'single' },
  { id: 'scalebounce', label: 'Scale bounce',     family: 'scale',  kind: 'single' },
  { id: 'zoomin',     label: 'Zoom in',           family: 'scale',  kind: 'single' },
  { id: 'pulse',      label: 'Pulse',             family: 'osc',    kind: 'single' },
  { id: 'flicker',    label: 'Flicker',           family: 'osc',    kind: 'single' },
  // exit-only
  { id: 'fadeout',    label: 'Fade out',          family: 'exit',   kind: 'single' },
  // steps (chained drawtext)
  { id: 'typewriter', label: 'Typewriter',        family: 'steps',  kind: 'steps' },
  { id: 'wordstagger', label: 'Word stagger',     family: 'steps',  kind: 'steps' },
  { id: 'linestagger', label: 'Line stagger',     family: 'steps',  kind: 'steps' }
].map(a => Object.freeze(a)));

export const KINETIC_LEGACY_IDS = Object.freeze(['none', 'fade', 'pop', 'slideup']);
const KINETIC_IDS = new Set(KINETIC_ANIMATIONS.map(a => a.id));
const KINETIC_BY_ID = new Map(KINETIC_ANIMATIONS.map(a => [a.id, a]));

export function kineticAnimIds() {
  return KINETIC_ANIMATIONS.map(a => a.id); // fresh array, frozen contents
}

const warnNothing = () => {};

// ---------------------------------------------------------------------------
// normalizeKineticSpec - junk-tolerant spec model. Accepts a bare id string
// or an object { animation|id, entrance, duration, exit, stagger,
// typeDuration }. Never throws, never mutates the input, always returns a
// fresh object; junk is repaired with a warning (house pattern).
// ---------------------------------------------------------------------------
export function normalizeKineticSpec(input, warn = warnNothing) {
  const w = typeof warn === 'function' ? warn : warnNothing;
  let rawId = null;
  let entranceRaw = null, durationRaw = null, exitRaw = null, staggerRaw = null, typeRaw = null;
  if (typeof input === 'string') {
    rawId = input;
  } else if (input && typeof input === 'object') {
    rawId = input.animation != null ? input.animation : (input.id != null ? input.id : null);
    if (rawId == null) w('kinetic spec object carries no animation/id - defaulting to fade');
    if (input.entrance !== undefined) entranceRaw = input.entrance;
    if (input.duration !== undefined) durationRaw = input.duration;
    if (input.exit !== undefined) exitRaw = input.exit;
    if (input.stagger !== undefined) staggerRaw = input.stagger;
    if (input.typeDuration !== undefined) typeRaw = input.typeDuration;
  } else {
    w(`kinetic spec ${JSON.stringify(String(input).slice(0, 40))} is not a string/object - defaulting to fade`);
  }
  // id
  let id = typeof rawId === 'string' && KINETIC_IDS.has(rawId) ? rawId : null;
  if (id == null) {
    if (rawId != null) w(`unknown kinetic animation "${String(rawId).slice(0, 40)}" - falling back to fade`);
    id = 'fade';
  }
  // duration (exporter: Math.max(0.2, Number(dur) || 1))
  let duration = KINETIC_DEFAULTS.duration;
  if (durationRaw !== null) {
    const d = Number(durationRaw);
    if (!Number.isFinite(d)) {
      w(`kinetic duration ${JSON.stringify(String(durationRaw).slice(0, 30))} is not a number - using ${duration}`);
    } else if (d < 0.2) {
      w(`kinetic duration ${d} clamped to 0.2`);
      duration = 0.2;
    } else duration = d;
  }
  // entrance: explicit values clamp like animationExprs [0.16, 1.2]; the
  // default mirrors titleFilter's min(0.8, max(0.22, dur*0.28)).
  let entrance = null;
  if (entranceRaw !== null) {
    const e = Number(entranceRaw);
    if (!Number.isFinite(e)) {
      w(`kinetic entrance ${JSON.stringify(String(entranceRaw).slice(0, 30))} is not a number - deriving from duration`);
    } else {
      entrance = clamp(e, KINETIC_DEFAULTS.entranceClamp[0], KINETIC_DEFAULTS.entranceClamp[1]);
      if (e !== entrance) w(`kinetic entrance ${e} clamped to ${entrance}`);
    }
  }
  if (entrance == null) entrance = Math.min(0.8, Math.max(0.22, duration * 0.28));
  // exit
  let exit = KINETIC_DEFAULTS.exit;
  if (exitRaw !== null) {
    if (exitRaw === 'fade' || exitRaw === 'hold') exit = exitRaw;
    else { w(`kinetic exit "${String(exitRaw).slice(0, 30)}" unknown - using fade`); }
  }
  // stagger (word/line units)
  let stagger = KINETIC_DEFAULTS.stagger;
  if (staggerRaw !== null) {
    const s = Number(staggerRaw);
    if (!Number.isFinite(s)) {
      w(`kinetic stagger ${JSON.stringify(String(staggerRaw).slice(0, 30))} is not a number - using ${stagger}`);
    } else {
      stagger = clamp(s, KINETIC_DEFAULTS.staggerClamp[0], KINETIC_DEFAULTS.staggerClamp[1]);
      if (s !== stagger) w(`kinetic stagger ${s} clamped to ${stagger}`);
    }
  }
  // typewriter typing window
  let typeDuration = null;
  if (typeRaw !== null) {
    const td = Number(typeRaw);
    if (!Number.isFinite(td) || td < 0.2) {
      w(`kinetic typeDuration ${JSON.stringify(String(typeRaw).slice(0, 30))} is not usable - deriving from entrance`);
    } else typeDuration = Math.min(8, td);
  }
  return { id, entrance, duration, exit, stagger, typeDuration };
}

// Envelope strings shared by every alpha-bearing animation. Byte-identical
// to exporter.js animationExprs() for the legacy ids.
function envelopes(entrance, duration) {
  const e = Math.max(0.16, Math.min(1.2, Number(entrance) || KINETIC_DEFAULTS.entrance));
  const d = Math.max(0.2, Number(duration) || KINETIC_DEFAULTS.duration);
  const fadeOut = Math.min(e, d / 2);
  const alphaIn = `max(0,t/${r3(e)})`;
  const alphaOut = `max(0,(${r3(d)}-t)/${r3(fadeOut)})`;
  const alphaAll = `min(1,min(${alphaIn},${alphaOut}))`;
  return { e, d, fadeOut, alphaIn, alphaOut, alphaAll };
}

const numOpt = (v, dflt) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : dflt);

// ---------------------------------------------------------------------------
// animationSpecToDrawtext(spec, opts) -> the drawtext expression payload.
// opts: { width=1920, height=1080, fontSize=64 }. Returns a FRESH object:
//   { id, kind, alpha, x, y, fontsize, steps, warnings }
// strings are null when the option must stay at drawtext's default (or when
// the exporter keeps its static numeric option, e.g. legacy x/y bases).
// x/y strings may carry CENTER_X / CENTER_Y placeholders (see header).
// ---------------------------------------------------------------------------
export function animationSpecToDrawtext(spec, opts = {}) {
  const warnings = [];
  const norm = normalizeKineticSpec(spec, (m) => warnings.push(m));
  const W = numOpt(opts.width, KINETIC_DEFAULTS.width);
  const H = numOpt(opts.height, KINETIC_DEFAULTS.height);
  const S = numOpt(opts.fontSize, KINETIC_DEFAULTS.fontSize);
  const P = numOpt(opts.pixelScale, 1);
  const { e, d, fadeOut, alphaIn, alphaOut, alphaAll } = envelopes(norm.entrance, norm.duration);
  const entry = KINETIC_BY_ID.get(norm.id);
  const base = { id: norm.id, kind: entry ? entry.kind : 'single', steps: null };
  const out = { ...base, alpha: null, x: null, y: null, fontsize: null, warnings };
  // ramp = entrance+exit envelope unless the animation is exit-only or the
  // spec asks for a hold (no exit ramp).
  const ramp = norm.exit === 'hold' ? `min(1,${alphaIn})` : alphaAll;
  const q = `max(0,1-min(1,t/${r3(e)}))`; // 1-p, always >= 0 (pow-safe form)
  switch (norm.id) {
    case 'none':
      return out; // alpha/x/y all null: static text (legacy byte parity)
    // Legacy ids: with the default exit:'fade' the `ramp` string is
    // byte-identical to the exporter's alphaAll - parity is pinned by tests.
    case 'fade':
      out.alpha = ramp;
      return out;
    case 'pop':
      out.alpha = ramp;
      out.y = `CENTER_Y+${r3(46 * P)}*pow(${q},2)`;
      return out;
    case 'slideup':
      out.alpha = ramp;
      out.y = `CENTER_Y+${r3(70 * P)}*${q}`;
      return out;
    case 'slidown':
      out.alpha = ramp;
      out.y = `CENTER_Y-${r3(70 * P)}*${q}`;
      return out;
    case 'slideleft': // enters from the right edge, moves left
      out.alpha = ramp;
      out.x = `CENTER_X+${r3(W)}*${q}`;
      return out;
    case 'slideright':
      out.alpha = ramp;
      out.x = `CENTER_X-${r3(W)}*${q}`;
      return out;
    case 'wipeleft':
      out.x = `CENTER_X+${r3(W)}*${q}`;
      return out;
    case 'wiperight':
      out.x = `CENTER_X-${r3(W)}*${q}`;
      return out;
    case 'wipeup':
      out.y = `CENTER_Y+${r3(H)}*${q}`;
      return out;
    case 'wipedown':
      out.y = `CENTER_Y-${r3(H)}*${q}`;
      return out;
    case 'bounce': // starts 46px low, damped oscillation settles at center
      out.alpha = ramp;
      out.y = `CENTER_Y+${r3(46 * P)}*${q}*cos(12*t)`;
      return out;
    case 'scalebounce': // easeOutBack on fontsize (overshoot ~1.1x, probed)
      out.alpha = ramp;
      out.fontsize = `max(2,${r3(S)}*(1-2.70158*pow(${q},3)+1.70158*pow(${q},2)))`;
      return out;
    case 'zoomin': // easeOutCubic growth on fontsize
      out.alpha = ramp;
      out.fontsize = `max(2,${r3(S)}*(1-pow(${q},3)))`;
      return out;
    case 'pulse': // heartbeat alpha multiplier (sine, probed)
      out.alpha = `${ramp}*(0.8+0.2*sin(12.566*t))`;
      return out;
    case 'flicker': // fast sine strobe (honesty note: sine, not noise)
      out.alpha = `${ramp}*(0.55+0.45*sin(30*t))`;
      return out;
    case 'fadeout': // exit-only: no entrance ramp
      out.alpha = `min(1,${alphaOut})`;
      return out;
    case 'typewriter':
      out.steps = {
        typeDuration: norm.typeDuration != null ? norm.typeDuration
          : Math.max(0.2, Math.min(e * 1.5, d * 0.5)),
        maxSteps: KINETIC_DEFAULTS.typewriterMaxSteps
      };
      return out;
    case 'wordstagger':
    case 'linestagger':
      out.steps = { delay: norm.stagger, entrance: e, duration: d, fadeOut };
      return out;
    default:
      // unreachable: normalizeKineticSpec guarantees a known id
      out.alpha = alphaAll;
      return out;
  }
}

// ---------------------------------------------------------------------------
// typewriterSteps(text, spec, opts) - the chained-drawtext payload for the
// typewriter id: one step per reveal chunk, each a drawtext with the grown
// prefix + an enable window; opts { x, y, fontsize } static base strings
// are copied onto every step when provided. Pure string math.
// ---------------------------------------------------------------------------
export function typewriterSteps(text, spec, opts = {}) {
  const warnings = [];
  const norm = normalizeKineticSpec(spec, (m) => warnings.push(m));
  const { d, fadeOut } = envelopes(norm.entrance, norm.duration);
  const s = String(text == null ? '' : text);
  const typeDuration = norm.typeDuration != null ? norm.typeDuration
    : Math.max(0.2, Math.min(norm.entrance * 1.5, norm.duration * 0.5));
  if (!s) {
    warnings.push('typewriter: empty text - no steps generated');
    return { id: norm.id, typeDuration, stepDuration: 0, steps: [], warnings };
  }
  const chars = Array.from(s); // code points: emoji/CJK stay whole
  const maxSteps = KINETIC_DEFAULTS.typewriterMaxSteps;
  let per = 1;
  if (chars.length > maxSteps) {
    per = Math.ceil(chars.length / maxSteps);
    warnings.push(`typewriter: ${chars.length} chars exceed ${maxSteps} steps - revealing ${per} chars per step`);
  }
  const stepCount = Math.ceil(chars.length / per);
  const stepDuration = typeDuration / stepCount;
  const alpha = `min(1,max(0,(${r3(d)}-t)/${r3(fadeOut)}))`; // exit ramp only
  const steps = [];
  for (let i = 0; i < stepCount; i++) {
    const upto = Math.min(chars.length, (i + 1) * per);
    const step = {
      index: i,
      text: chars.slice(0, upto).join(''),
      // last step holds open; earlier ones close where the next opens
      enable: i < stepCount - 1
        ? `between(t,${r3(i * stepDuration)},${r3((i + 1) * stepDuration)})`
        : `gte(t,${r3(i * stepDuration)})`,
      alpha
    };
    if (opts.x != null) step.x = opts.x;
    if (opts.y != null) step.y = opts.y;
    if (opts.fontSize != null) step.fontSize = opts.fontSize;
    steps.push(step);
  }
  return { id: norm.id, typeDuration, stepDuration: r3(stepDuration), steps, warnings };
}

// ---------------------------------------------------------------------------
// staggerSteps(units, spec, opts) - per-word / per-line payload: each unit
// gets its own alpha ramp delayed by index*delay. x offsets use the preview's
// 0.55*size/char advance heuristic (honesty note: approximate on the
// exporter side; the canvas mirror measures real text). Pure.
// ---------------------------------------------------------------------------
export function staggerSteps(units, spec, opts = {}) {
  const warnings = [];
  const norm = normalizeKineticSpec(spec, (m) => warnings.push(m));
  const { e, d, fadeOut } = envelopes(norm.entrance, norm.duration);
  const list = Array.isArray(units) ? units.filter(u => typeof u === 'string') : [];
  if (Array.isArray(units) && list.length !== units.length) {
    warnings.push(`stagger: dropped ${units.length - list.length} non-string units`);
  }
  if (!list.length) warnings.push('stagger: no units - no steps generated');
  const delay = norm.stagger;
  if (list.length > 1 && delay * (list.length - 1) > d * 0.75) {
    warnings.push(`stagger: delay ${r3(delay)} x ${list.length - 1} units outlasts ~75% of the ${r3(d)}s duration - late units barely appear`);
  }
  const fs = numOpt(opts.fontSize, KINETIC_DEFAULTS.staggerFontSize);
  const adv = KINETIC_DEFAULTS.charAdvance * fs;
  const gap = KINETIC_DEFAULTS.wordGapFactor * fs;
  const steps = [];
  let dx = 0;
  list.forEach((u, i) => {
    const di = i * delay;
    steps.push({
      index: i,
      text: u,
      alpha: `min(1,min(max(0,(t-${r3(di)})/${r3(e)}),max(0,(${r3(d)}-t)/${r3(fadeOut)})))`,
      dx: r3(dx)
    });
    dx += u.length * adv + gap;
  });
  return { id: norm.id, delay, entrance: e, duration: d, steps, warnings };
}

// ---------------------------------------------------------------------------
// animationSpecToCanvas(spec, opts) - the canvas-preview mirror descriptor
// (pure data preview.js can consume per frame). opts: { width, height }.
// ---------------------------------------------------------------------------
export function animationSpecToCanvas(spec, opts = {}) {
  const warnings = [];
  const norm = normalizeKineticSpec(spec, (m) => warnings.push(m));
  const W = numOpt(opts.width, KINETIC_DEFAULTS.width);
  const H = numOpt(opts.height, KINETIC_DEFAULTS.height);
  const { e, d } = envelopes(norm.entrance, norm.duration);
  const fadeOut = Math.min(e, d / 2);
  const motion = { entrance: e, duration: d, fadeOut, exit: norm.exit };
  switch (norm.id) {
    case 'none': motion.type = 'static'; break;
    case 'fade': motion.type = 'alpha'; break;
    case 'fadeout': motion.type = 'alpha-exit'; break;
    case 'pop': motion.type = 'alpha'; motion.dy = 46; motion.dyCurve = 'quad'; break;
    case 'slideup': motion.type = 'alpha'; motion.dy = 70; motion.dyCurve = 'linear'; break;
    case 'slidown': motion.type = 'alpha'; motion.dy = -70; motion.dyCurve = 'linear'; break;
    case 'slideleft': motion.type = 'alpha'; motion.dx = W; motion.curve = 'linear'; break;
    case 'slideright': motion.type = 'alpha'; motion.dx = -W; motion.curve = 'linear'; break;
    case 'wipeleft': motion.type = 'hard'; motion.dx = W; break;
    case 'wiperight': motion.type = 'hard'; motion.dx = -W; break;
    case 'wipeup': motion.type = 'hard'; motion.dy = H; break;
    case 'wipedown': motion.type = 'hard'; motion.dy = -H; break;
    case 'bounce': motion.type = 'alpha'; motion.dy = 46; motion.osc = { freq: 12, decay: 'linear' }; break;
    case 'scalebounce': motion.type = 'alpha'; motion.scale = { ease: 'outBack', c1: 1.70158, c3: 2.70158 }; break;
    case 'zoomin': motion.type = 'alpha'; motion.scale = { ease: 'outCubic' }; break;
    case 'pulse': motion.type = 'alpha'; motion.alphaOsc = { base: 0.8, amp: 0.2, freq: 12.566 }; break;
    case 'flicker': motion.type = 'alpha'; motion.alphaOsc = { base: 0.55, amp: 0.45, freq: 30 }; break;
    case 'typewriter':
      motion.type = 'typewriter';
      motion.typeDuration = norm.typeDuration != null ? norm.typeDuration
        : Math.max(0.2, Math.min(e * 1.5, d * 0.5));
      motion.maxSteps = KINETIC_DEFAULTS.typewriterMaxSteps;
      break;
    case 'wordstagger':
    case 'linestagger':
      motion.type = 'stagger'; motion.delay = norm.stagger;
      break;
    default: motion.type = 'alpha';
  }
  return { id: norm.id, kind: KINETIC_BY_ID.get(norm.id).kind, ...motion, warnings };
}

// ---------------------------------------------------------------------------
// kineticStateAt(spec, t, opts) - the deterministic canvas-side state at
// clip-local time t: { alpha, dx, dy, scale, charCount, unitAlphas }.
// Mirrors the generated drawtext expressions exactly (the test suite
// cross-evaluates both). opts: { fontSize, charCount, unitCount }.
// ---------------------------------------------------------------------------
export function kineticStateAt(spec, t, opts = {}) {
  const norm = normalizeKineticSpec(spec);
  const { e, d, fadeOut } = envelopes(norm.entrance, norm.duration);
  const S = numOpt(opts.fontSize, KINETIC_DEFAULTS.fontSize);
  const W = numOpt(opts.width, KINETIC_DEFAULTS.width);
  const H = numOpt(opts.height, KINETIC_DEFAULTS.height);
  const tv = Number.isFinite(Number(t)) ? Number(t) : 0;
  const p = clamp(tv / e, 0, 1);
  const q = Math.max(0, 1 - p);
  const outRamp = clamp((d - tv) / fadeOut, 0, 1);
  const state = { alpha: 1, dx: 0, dy: 0, scale: 1, charCount: null, unitAlphas: null };
  const withRamp = (a) => norm.exit === 'hold' ? Math.min(1, a) : Math.min(1, Math.min(a, outRamp));
  switch (norm.id) {
    case 'none':
      break;
    case 'fade':
      state.alpha = withRamp(p);
      break;
    case 'pop':
      state.alpha = withRamp(p);
      state.dy = 46 * q * q;
      break;
    case 'slideup':
      state.alpha = withRamp(p);
      state.dy = 70 * q;
      break;
    case 'slidown':
      state.alpha = withRamp(p);
      state.dy = -70 * q;
      break;
    case 'slideleft':
      state.alpha = withRamp(p);
      state.dx = W * q;
      break;
    case 'slideright':
      state.alpha = withRamp(p);
      state.dx = -W * q;
      break;
    case 'wipeleft':
      state.dx = W * q;
      break;
    case 'wiperight':
      state.dx = -W * q;
      break;
    case 'wipeup':
      state.dy = H * q;
      break;
    case 'wipedown':
      state.dy = -H * q;
      break;
    case 'bounce':
      state.alpha = withRamp(p);
      state.dy = 46 * q * Math.cos(12 * tv);
      break;
    case 'scalebounce': {
      state.alpha = withRamp(p);
      state.scale = Math.max(2, S * (1 - 2.70158 * q * q * q + 1.70158 * q * q)) / S;
      break;
    }
    case 'zoomin':
      state.alpha = withRamp(p);
      state.scale = Math.max(2, S * (1 - q * q * q)) / S;
      break;
    case 'pulse':
      state.alpha = withRamp(p) * (0.8 + 0.2 * Math.sin(12.566 * tv));
      break;
    case 'flicker':
      state.alpha = withRamp(p) * (0.55 + 0.45 * Math.sin(30 * tv));
      break;
    case 'fadeout':
      state.alpha = Math.min(1, outRamp);
      break;
    case 'typewriter': {
      const typeDuration = norm.typeDuration != null ? norm.typeDuration
        : Math.max(0.2, Math.min(e * 1.5, d * 0.5));
      const total = Number.isFinite(Number(opts.charCount)) && Number(opts.charCount) > 0
        ? Math.floor(Number(opts.charCount)) : 0;
      // mirror typewriterSteps(): the active step index is floor(t/sd) and
      // step i reveals (i+1)*per chars - including the >80-char chunking.
      const per = total > KINETIC_DEFAULTS.typewriterMaxSteps
        ? Math.ceil(total / KINETIC_DEFAULTS.typewriterMaxSteps) : 1;
      const stepCount = Math.max(1, Math.ceil(total / per));
      const sd = typeDuration / stepCount;
      state.charCount = total > 0 ? clamp((Math.floor(tv / sd) + 1) * per, 0, total) : 0;
      break;
    }
    case 'wordstagger':
    case 'linestagger': {
      const n = Number.isFinite(Number(opts.unitCount)) && Number(opts.unitCount) > 0
        ? Math.floor(Number(opts.unitCount)) : 0;
      const alphas = [];
      for (let i = 0; i < n; i++) {
        const pin = clamp((tv - i * norm.stagger) / e, 0, 1);
        alphas.push(norm.exit === 'hold' ? Math.min(1, pin) : Math.min(1, Math.min(pin, outRamp)));
      }
      state.unitAlphas = alphas;
      break;
    }
    default:
      break;
  }
  return state;
}