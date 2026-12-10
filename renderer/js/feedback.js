// feedback.js - Review & Feedback Lite engine for NovaCut Studio (Sprint 17A).
// The creator-collab loop without servers: reviewers leave time-stamped
// comments (Flask.do-style annotated feedback, research signal N13) that an
// editor imports headlessly. A review file is plain JSON:
//
//   { format: 'novacut-review', version: 1,
//     project?: string,
//     comments: [ { time, author, label?, text, id? }, ... ],
//     annotations: [ { id?, pinId?, time,
//                      ops: [ { kind: 'arrow'|'text'|'rect'|'blur', ... }, ... ] }, ... ] }
//
// All annotation geometry is fraction-of-frame (0..1) so the GUI canvas, the
// contact-sheet renderer and external review tools share ONE coordinate space.
//
// Pure ESM and dependency-free: no DOM, no Node runtime imports, not even the
// other renderer modules. Everything repairs junk with warnings instead of
// throwing, with the same hardened schema patterns as recipes.js/validate.js:
// forbidden __proto__/constructor/prototype keys are refused anywhere in the
// tree, nesting is depth-capped, every field is type- and range-checked, and
// text caps count CODE POINTS (emoji-safe), never UTF-16 units.

export const REVIEW_FORMAT = 'novacut-review';
export const REVIEW_VERSION = 1;
export const OP_KINDS = ['arrow', 'text', 'rect', 'blur'];

// Hard caps (untrusted input). markerLabel mirrors the project marker cap in
// store.js/validate.js - review comments ride markers until S17-B ships a
// richer comment store.
export const FEEDBACK_LIMITS = {
  author: 40,
  label: 24,
  text: 500,
  annotationText: 200,
  id: 64,
  projectName: 120,
  pins: 500,
  annotations: 500,
  opsPerAnnotation: 200,
  sheetCells: 1000,
  markerLabel: 120
};

const MAX_TIME = 1e7; // seconds; same guard as validate.js
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 32;
const MIN_ZONE = 0.01;          // smallest sane zone extent (fraction of frame)
const TEXT_SIZE_DEFAULT = 0.05; // fraction of frame height
const TEXT_SIZE_MIN = 0.005;
const BLUR_RADIUS_DEFAULT = 0.05;
const SHEET_DEFAULTS = { frameW: 320, frameH: 180, gap: 8, margin: 16 };
const SHEET_MAX_COLS = 6;

const r3 = (x) => Math.round(x * 1000) / 1000;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};

// Short, safe rendering of an arbitrary value for messages (recipes.js style).
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 60);
  } catch {
    return String(v);
  }
};

// Control characters never survive into a marker label or a rendered overlay.
const stripControl = (s) => s.replace(/[\u0000-\u001f\u007f]/g, '');

// Emoji-safe cap: count and cut CODE POINTS, so a 500-cap never splits a
// surrogate pair or a ZWJ sequence mid-grapheme-cluster boundary.
function clipCodePoints(s, max) {
  const cps = Array.from(s);
  if (cps.length <= max) return { text: s, truncated: false };
  return { text: cps.slice(0, max).join(''), truncated: true };
}

// Same forbidden-key walk as recipes.js/validate.js: throws, and every public
// entry point catches into its errors/warnings arrays (never throws at caller).
function assertSafe(value, path = 'review', depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new Error(`review nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`forbidden key "${key}" at ${path}`);
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

// ---------- comment pins ----------

// Repair one free-text field: coerce, strip control chars, trim, code-point cap.
function repairString(value, max, what, warnings) {
  if (value == null) return '';
  let s;
  if (typeof value === 'string') s = value;
  else { s = String(value); warnings.push(`${what} is not a string; coerced`); }
  s = stripControl(s).trim();
  const clipped = clipCodePoints(s, max);
  if (clipped.truncated) warnings.push(`${what} truncated to ${max} characters`);
  return clipped.text;
}

// normalizeFeedbackPin({time, author, label, text, id?}) -> { pin, warnings }.
// Junk is repaired, never thrown: a non-object entry yields pin:null plus a
// warning; bad times fall back to 0 (clamped into [0, MAX_TIME]); text caps are
// emoji-safe code-point caps. pin = { time, author, label, text, id? }.
export function normalizeFeedbackPin(input) {
  const warnings = [];
  if (!isObj(input)) {
    return { pin: null, warnings: ['entry is not an object; dropped'] };
  }
  const KNOWN = ['time', 'author', 'label', 'text', 'id', 'status']; // S110-A: 'status' rides additively (N65)
  for (const key of Object.keys(input)) {
    if (!KNOWN.includes(key)) warnings.push(`unknown key "${key}" ignored`);
  }
  let t = toNum(input.time);
  if (!Number.isFinite(t)) {
    warnings.push(`invalid time ${show(input.time)}; using 0`);
    t = 0;
  } else {
    if (t < 0) { warnings.push(`negative time ${t} clamped to 0`); t = 0; }
    if (t > MAX_TIME) { warnings.push(`time ${t} clamped to ${MAX_TIME}`); t = MAX_TIME; }
  }
  const pin = { time: r3(t) };
  pin.author = repairString(input.author, FEEDBACK_LIMITS.author, 'author', warnings);
  pin.label = repairString(input.label, FEEDBACK_LIMITS.label, 'label', warnings);
  pin.text = repairString(input.text, FEEDBACK_LIMITS.text, 'text', warnings);
  if (input.id !== undefined) {
    if (typeof input.id === 'string' && input.id.trim()) {
      const s = input.id.trim();
      pin.id = s.length > FEEDBACK_LIMITS.id ? s.slice(0, FEEDBACK_LIMITS.id) : s;
      if (pin.id.length !== s.length) warnings.push(`id truncated to ${FEEDBACK_LIMITS.id} characters`);
    } else {
      warnings.push('id is not a non-empty string; ignored');
    }
  }
  // S110-A: the status field rides additively (N62/N65). Only NON-default
  // statuses get a key (canonical order: status LAST), so a status-less v1
  // pin keeps its exact shape; junk statuses repair to 'open' + warning.
  const status = normalizeStatus(input.status, warnings);
  if (status !== 'open') pin.status = status;
  return { pin, warnings };
}

// normalizeFeedbackPins(list, opts={maxPins:500}) -> { pins, warnings }.
// Repairs each entry, sorts by time (deterministic tie-break: author, text),
// drops duplicates of an already-kept (r3-rounded time + author) pin and caps
// the list at maxPins. Non-array input yields no pins + a warning.
export function normalizeFeedbackPins(list, opts = {}) {
  const warnings = [];
  let maxPins = FEEDBACK_LIMITS.pins;
  if (opts && opts.maxPins !== undefined) {
    const n = toNum(opts.maxPins);
    if (Number.isInteger(n) && n >= 1) maxPins = n;
    else warnings.push(`invalid maxPins ${show(opts.maxPins)}; using ${FEEDBACK_LIMITS.pins}`);
  }
  if (!Array.isArray(list)) {
    warnings.push('pin list is not an array; returning no pins');
    return { pins: [], warnings };
  }
  const pins = [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!isObj(entry)) { warnings.push(`pin ${i}: not an object; dropped`); continue; }
    const { pin, warnings: w } = normalizeFeedbackPin(entry);
    for (const msg of w) warnings.push(`pin ${i}: ${msg}`);
    pins.push(pin);
  }
  pins.sort((a, b) =>
    (a.time - b.time) ||
    (a.author < b.author ? -1 : a.author > b.author ? 1 : 0) ||
    (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  const seen = new Set();
  const deduped = [];
  for (const pin of pins) {
    const key = `${pin.time}\u0000${pin.author}`;
    if (seen.has(key)) {
      warnings.push(`duplicate pin (time ${pin.time} + author "${pin.author}"); dropped`);
      continue;
    }
    seen.add(key);
    deduped.push(pin);
  }
  let out = deduped;
  if (out.length > maxPins) {
    warnings.push(`too many pins (${out.length} > ${maxPins}); kept the first ${maxPins}`);
    out = out.slice(0, maxPins);
  }
  return { pins: out, warnings };
}

// ---------- annotation geometry builders (pure, deterministic) ----------
// Fraction-of-frame coords: every builder clamps into 0..1 (or repairs a junk
// dimension) with warnings and returns { op, warnings }. Inputs are never
// mutated, and the same input always yields the same op.

// One fraction coord: finite-check first (NaN must not reach the clamp), then
// clamp into 0..1, rounded to 6 decimals so repeated math stays stable.
function coord(value, warnings, what) {
  let v = toNum(value);
  if (!Number.isFinite(v)) {
    warnings.push(`${what} is not a finite number; using 0`);
    v = 0;
  }
  const c = Math.min(1, Math.max(0, v));
  if (c !== v) warnings.push(`${what} ${v} clamped to ${c}`);
  return r6(c);
}

// One zone extent: must be finite and > 0, else repaired to MIN_ZONE.
function extent(value, warnings, what) {
  let v = toNum(value);
  if (!Number.isFinite(v) || v <= 0) {
    warnings.push(`${what} must be > 0; using ${MIN_ZONE}`);
    v = MIN_ZONE;
  }
  return v;
}

// Shared x/y/w/h repair for rect + blur zones: clamp the origin into the
// frame, then shrink w/h so the zone never spills past the right/bottom edge.
function zoneXYWH(src, warnings) {
  const x = coord(src.x, warnings, 'x');
  const y = coord(src.y, warnings, 'y');
  let w = extent(src.w, warnings, 'w');
  let h = extent(src.h, warnings, 'h');
  const maxW = Math.max(0, 1 - x);
  if (w > maxW) { warnings.push(`w ${w} clamped to ${r6(maxW)} (frame edge)`); w = maxW; }
  const maxH = Math.max(0, 1 - y);
  if (h > maxH) { warnings.push(`h ${h} clamped to ${r6(maxH)} (frame edge)`); h = maxH; }
  return { x, y, w: r6(w), h: r6(h) };
}

// arrowFromTo({x1,y1,x2,y2}) -> { op: {kind:'arrow', x1, y1, x2, y2}, warnings }
export function arrowFromTo(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) warnings.push('arrow input is not an object; coordinates defaulted');
  return {
    op: {
      kind: 'arrow',
      x1: coord(src.x1, warnings, 'x1'),
      y1: coord(src.y1, warnings, 'y1'),
      x2: coord(src.x2, warnings, 'x2'),
      y2: coord(src.y2, warnings, 'y2')
    },
    warnings
  };
}

// textBlock({x, y, text, size?}) -> { op: {kind:'text', x, y, text, size}, warnings }
// size is a fraction of frame height (default 0.05, clamped 0.005..1) so the
// contact-sheet renderer can scale it with the thumbnail.
export function textBlock(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) warnings.push('text input is not an object; values defaulted');
  const x = coord(src.x, warnings, 'x');
  const y = coord(src.y, warnings, 'y');
  let text = '';
  if (typeof src.text === 'string') text = src.text;
  else if (src.text != null) { text = String(src.text); warnings.push('text is not a string; coerced'); }
  text = stripControl(text).trim();
  const clipped = clipCodePoints(text, FEEDBACK_LIMITS.annotationText);
  if (clipped.truncated) warnings.push(`text truncated to ${FEEDBACK_LIMITS.annotationText} characters`);
  text = clipped.text;
  let size = TEXT_SIZE_DEFAULT;
  if (src.size !== undefined) {
    const s = toNum(src.size);
    if (!Number.isFinite(s) || s <= 0) warnings.push(`size must be > 0; using ${TEXT_SIZE_DEFAULT}`);
    else {
      const c = Math.min(1, Math.max(TEXT_SIZE_MIN, s));
      if (c !== s) warnings.push(`size ${s} clamped to ${c}`);
      size = r6(c);
    }
  }
  return { op: { kind: 'text', x, y, text, size }, warnings };
}

// rectZone({x, y, w, h}) -> { op: {kind:'rect', x, y, w, h}, warnings }
export function rectZone(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) warnings.push('rect input is not an object; values defaulted');
  const { x, y, w, h } = zoneXYWH(src, warnings);
  return { op: { kind: 'rect', x, y, w, h }, warnings };
}

// blurZone({x, y, w, h, radius?}) -> { op: {kind:'blur', x, y, w, h, radius}, warnings }
// radius is a fraction of the frame width (default 0.05, clamped 0..1).
export function blurZone(input) {
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) warnings.push('blur input is not an object; values defaulted');
  const { x, y, w, h } = zoneXYWH(src, warnings);
  let radius = BLUR_RADIUS_DEFAULT;
  if (src.radius !== undefined) {
    const rr = toNum(src.radius);
    if (!Number.isFinite(rr) || rr < 0) warnings.push(`radius must be >= 0; using ${BLUR_RADIUS_DEFAULT}`);
    else {
      const c = Math.min(1, rr);
      if (c !== rr) warnings.push(`radius ${rr} clamped to ${c}`);
      radius = r6(c);
    }
  }
  return { op: { kind: 'blur', x, y, w, h, radius }, warnings };
}

// ---------- contact-sheet layout (pure grid math) ----------

// contactSheetLayout({count, cols, frameW, frameH, gap, margin}) ->
//   { cells: [{x, y, w, h, col, row}], width, height, warnings }
// cols auto = ceil(sqrt(count)) capped to 1..SHEET_MAX_COLS when omitted or
// junk; count 0 yields an empty sheet; every junk field repairs with a warning.
// Cell thumbnails keep the frame aspect ratio; tiny frames grow the sheet so
// cells never collapse below 1px. Deterministic: same input, same layout.
export function contactSheetLayout(input, opts = {}) { // S110-A: additive second parameter
  const warnings = [];
  const src = isObj(input) ? input : {};
  if (!isObj(input)) warnings.push('layout input is not an object; using defaults');
  // S110-A additive opts (the SECOND parameter - existing single-arg calls are
  // unaffected): statusChips === true (STRICT true per the S110 spec) enables
  // the caption mode; any other truthy value is refused with a warning.
  const o = isObj(opts) ? opts : {};
  let statusChips = false;
  if (o.statusChips !== undefined) {
    if (o.statusChips === true) statusChips = true;
    else if (o.statusChips !== false) warnings.push(`statusChips ${show(o.statusChips)} is not true; caption mode off`);
  }

  let count = 0;
  if (src.count !== undefined) {
    const n = toNum(src.count);
    if (!Number.isFinite(n) || n < 0) warnings.push(`count ${show(src.count)} is invalid; using 0`);
    else {
      count = Math.trunc(n);
      if (count > FEEDBACK_LIMITS.sheetCells) {
        warnings.push(`count ${count} capped to ${FEEDBACK_LIMITS.sheetCells}`);
        count = FEEDBACK_LIMITS.sheetCells;
      }
    }
  }

  let cols = null;
  if (src.cols !== undefined) {
    const n = toNum(src.cols);
    if (!Number.isInteger(n) || n < 1) { warnings.push(`cols ${show(src.cols)} is invalid; auto`); }
    else if (n > SHEET_MAX_COLS) { warnings.push(`cols ${n} clamped to ${SHEET_MAX_COLS}`); cols = SHEET_MAX_COLS; }
    else cols = n;
  }
  if (cols === null) cols = count > 0 ? Math.min(SHEET_MAX_COLS, Math.max(1, Math.ceil(Math.sqrt(count)))) : 1;

  const positive = (key, fallback) => {
    if (src[key] === undefined) return fallback;
    const n = toNum(src[key]);
    if (!Number.isFinite(n) || n <= 0) { warnings.push(`${key} ${show(src[key])} is invalid; using ${fallback}`); return fallback; }
    return n;
  };
  const nonNeg = (key, fallback) => {
    if (src[key] === undefined) return fallback;
    const n = toNum(src[key]);
    if (!Number.isFinite(n) || n < 0) { warnings.push(`${key} ${show(src[key])} is invalid; using ${fallback}`); return fallback; }
    return n;
  };
  const frameW = positive('frameW', SHEET_DEFAULTS.frameW);
  const frameH = positive('frameH', SHEET_DEFAULTS.frameH);
  const gap = nonNeg('gap', SHEET_DEFAULTS.gap);
  const margin = nonNeg('margin', SHEET_DEFAULTS.margin);

  if (!count) return { cells: [], width: frameW, height: r3(2 * margin), warnings };

  const rows = Math.ceil(count / cols);
  let cellW = (frameW - 2 * margin - (cols - 1) * gap) / cols;
  if (cellW < 1) cellW = 1; // tiny frames: keep cells visible, the sheet grows
  const cellH = Math.max(1, (cellW * frameH) / frameW);
  // S110-A caption band (chip mode only): a ratio of the cell height (floored
  // at 1px) or an explicit opts.captionHeight override (junk -> default).
  let captionH = 0;
  if (statusChips) {
    captionH = r3(Math.max(SHEET_CAPTION_MIN, cellH * SHEET_CAPTION_RATIO));
    if (o.captionHeight !== undefined) {
      const n = toNum(o.captionHeight);
      if (Number.isFinite(n) && n > 0) captionH = r3(n);
      else warnings.push(`captionHeight ${show(o.captionHeight)} is invalid; using ${captionH}`);
    }
  }
  const width = Math.max(frameW, 2 * margin + cols * cellW + (cols - 1) * gap);
  let height = 2 * margin + rows * cellH + (rows - 1) * gap; // S110-A: let (chip mode re-spaces)
  const cells = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    cells.push({
      x: r3(margin + col * (cellW + gap)),
      y: r3(margin + row * (cellH + gap)),
      w: r3(cellW),
      h: r3(cellH),
      col,
      row
    });
  }
  // S110-A status-chip caption mode: re-space the rows to reserve a caption
  // band under every cell (the GUI S112 paints the status chip there) and
  // attach the segment. Legacy path untouched: statusChips off -> the exact
  // pre-S110 output (the legacy golden test pins it).
  if (statusChips) {
    const rowPitch = cellH + captionH + gap;
    for (const cell of cells) {
      cell.y = r3(margin + cell.row * rowPitch);
      cell.caption = { x: cell.x, y: r3(cell.y + cell.h), w: cell.w, h: captionH };
    }
    height = 2 * margin + rows * (cellH + captionH) + (rows - 1) * gap;
  }
  return { cells, width: r3(width), height: r3(height), warnings };
}

// ---------- import bridge ----------

// mapReviewCommentsToPins(doc, {projectDuration}) -> [{time, author, label, text}]
// Clamps every comment time into [0, projectDuration] (an invalid or missing
// duration means "no upper bound"; pins still pass through pin normalization).
// Order is preserved so the CLI can zip the result against doc.comments.
export function mapReviewCommentsToPins(doc, opts = {}) {
  const comments = isObj(doc) && Array.isArray(doc.comments) ? doc.comments : [];
  const rawDur = opts && opts.projectDuration !== undefined ? toNum(opts.projectDuration) : NaN;
  const duration = Number.isFinite(rawDur) && rawDur >= 0 ? rawDur : null;
  const out = [];
  for (const c of comments) {
    const { pin } = normalizeFeedbackPin(c);
    if (!pin) continue; // defensive: junk entries were dropped at parse time
    if (duration !== null && pin.time > duration) pin.time = r3(duration);
    out.push({ time: pin.time, author: pin.author, label: pin.label, text: pin.text });
  }
  return out;
}

// reviewMarkerLabel(pin) -> string: the marker label a review comment becomes
// ("💬 author · label: text", trimmed of empty parts, capped at the project's
// 120-char marker-label limit). Shared by the CLI import and any future GUI
// surface so both write identical labels.
export function reviewMarkerLabel(pin) {
  const p = isObj(pin) ? pin : {};
  const author = typeof p.author === 'string' ? p.author.trim() : '';
  const label = typeof p.label === 'string' ? p.label.trim() : '';
  const text = typeof p.text === 'string' ? p.text : '';
  let prefix = '💬';
  if (author) prefix += ` ${author}`;
  if (label) prefix += author ? ` · ${label}` : ` ${label}`;
  const body = text ? `${prefix}: ${text}` : prefix;
  return body.slice(0, FEEDBACK_LIMITS.markerLabel);
}

// ---------- review file parsing ----------

const TOP_KEYS = ['format', 'version', 'project', 'comments', 'annotations'];
const ANNOTATION_KEYS = ['id', 'pinId', 'time', 'ops'];
const OP_KEYS = {
  arrow: ['kind', 'x1', 'y1', 'x2', 'y2'],
  text: ['kind', 'x', 'y', 'text', 'size'],
  rect: ['kind', 'x', 'y', 'w', 'h'],
  blur: ['kind', 'x', 'y', 'w', 'h', 'radius']
};

// One annotation op through its geometry builder (same clamps the GUI gets).
// Arrows additionally require BOTH endpoints present and finite (a half-arrow
// paints nothing -> dropped); text ops require usable text.
function parseOp(raw, label, warnings) {
  if (!isObj(raw)) { warnings.push(`${label}: op is not an object; dropped`); return null; }
  const kind = raw.kind;
  if (typeof kind !== 'string' || !OP_KINDS.includes(kind)) {
    warnings.push(`${label}: unknown op kind ${show(kind)}; dropped`);
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!OP_KEYS[kind].includes(key)) warnings.push(`${label}: unknown key "${key}" on ${kind} op ignored`);
  }
  let res;
  if (kind === 'arrow') {
    for (const key of ['x1', 'y1', 'x2', 'y2']) {
      if (!Number.isFinite(toNum(raw[key]))) {
        warnings.push(`${label}: arrow endpoint ${key} is missing or not finite; op dropped`);
        return null;
      }
    }
    res = arrowFromTo(raw);
  } else if (kind === 'text') {
    if (typeof raw.text !== 'string' || !stripControl(raw.text).trim()) {
      warnings.push(`${label}: text op has no usable text; dropped`);
      return null;
    }
    res = textBlock(raw);
  } else if (kind === 'rect') {
    res = rectZone(raw);
  } else {
    res = blurZone(raw);
  }
  for (const w of res.warnings) warnings.push(w);
  return res.op;
}

function parseAnnotation(raw, index, warnings) {
  const label = `annotation ${index}`;
  if (!isObj(raw)) { warnings.push(`${label}: not an object; dropped`); return null; }
  for (const key of Object.keys(raw)) {
    if (!ANNOTATION_KEYS.includes(key)) warnings.push(`${label}: unknown key "${key}" ignored`);
  }
  const rawTime = toNum(raw.time);
  if (!Number.isFinite(rawTime) || rawTime < 0) {
    warnings.push(`${label}: invalid time ${show(raw.time)}; dropped`);
    return null;
  }
  const out = { time: r3(Math.min(rawTime, MAX_TIME)) };
  for (const key of ['id', 'pinId']) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === 'string' && v.trim()) {
      const s = v.trim();
      out[key] = s.length > FEEDBACK_LIMITS.id ? s.slice(0, FEEDBACK_LIMITS.id) : s;
      if (out[key].length !== s.length) warnings.push(`${label}: ${key} truncated to ${FEEDBACK_LIMITS.id} characters`);
    } else {
      warnings.push(`${label}: ${key} is not a non-empty string; ignored`);
    }
  }
  const opsIn = raw.ops === undefined ? [] : raw.ops;
  const ops = [];
  if (!Array.isArray(opsIn)) {
    warnings.push(`${label}: ops is not an array; using none`);
  } else {
    const shown = Math.min(opsIn.length, FEEDBACK_LIMITS.opsPerAnnotation);
    if (opsIn.length > shown) warnings.push(`${label}: ops beyond ${FEEDBACK_LIMITS.opsPerAnnotation} were not validated`);
    for (let i = 0; i < shown; i++) {
      const op = parseOp(opsIn[i], `${label} op ${i}`, warnings);
      if (op) ops.push(op);
    }
  }
  out.ops = ops;
  return out;
}

// parseReviewDocument(text) -> { doc, errors, warnings }; never throws.
// Accepts a JSON string (BOM tolerated) or an already-parsed object. Fatal
// problems (bad JSON, non-object, wrong format/version, forbidden keys,
// nesting over the depth cap) yield doc:null + errors; per-item junk is
// repaired or dropped with warnings, and unknown keys are dropped with
// warnings. On success doc = { format, version, project?, comments, annotations }.
export function parseReviewDocument(input) {
  const errors = [];
  const warnings = [];
  let doc = null;
  try {
    let raw = input;
    if (typeof raw === 'string') {
      const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
      try {
        raw = JSON.parse(text);
      } catch (e) {
        errors.push(`review doc is not valid JSON: ${e.message}`);
        return { doc: null, errors, warnings };
      }
    }
    if (!isObj(raw)) {
      errors.push('review doc must be an object');
      return { doc: null, errors, warnings };
    }
    assertSafe(raw);
    if (raw.format !== REVIEW_FORMAT) {
      errors.push(`format must be "${REVIEW_FORMAT}" (got ${show(raw.format)})`);
      return { doc: null, errors, warnings };
    }
    if (raw.version !== REVIEW_VERSION) {
      errors.push(`version must be ${REVIEW_VERSION} (got ${show(raw.version)})`);
      return { doc: null, errors, warnings };
    }
    for (const key of Object.keys(raw)) {
      if (!TOP_KEYS.includes(key)) warnings.push(`unknown top-level key "${key}" ignored`);
    }
    doc = { format: REVIEW_FORMAT, version: REVIEW_VERSION };
    if (raw.project !== undefined) {
      if (typeof raw.project === 'string' && raw.project.trim()) {
        doc.project = raw.project.trim().slice(0, FEEDBACK_LIMITS.projectName);
      } else {
        warnings.push('project is not a non-empty string; ignored');
      }
    }
    let commentsIn = raw.comments;
    if (commentsIn === undefined) {
      warnings.push('no comments array; using none');
      commentsIn = [];
    } else if (!Array.isArray(commentsIn)) {
      warnings.push('comments is not an array; using none');
      commentsIn = [];
    }
    const norm = normalizeFeedbackPins(commentsIn, { maxPins: FEEDBACK_LIMITS.pins });
    for (const w of norm.warnings) warnings.push(w);
    doc.comments = norm.pins;

    let annIn = raw.annotations;
    if (annIn === undefined) annIn = [];
    else if (!Array.isArray(annIn)) {
      warnings.push('annotations is not an array; using none');
      annIn = [];
    }
    if (annIn.length > FEEDBACK_LIMITS.annotations) {
      warnings.push(`too many annotations (${annIn.length} > ${FEEDBACK_LIMITS.annotations}); kept the first ${FEEDBACK_LIMITS.annotations}`);
      annIn = annIn.slice(0, FEEDBACK_LIMITS.annotations);
    }
    const annotations = [];
    for (let i = 0; i < annIn.length; i++) {
      const a = parseAnnotation(annIn[i], i, warnings);
      if (a) annotations.push(a);
    }
    doc.annotations = annotations;
  } catch (e) {
    errors.push((e && e.message) || String(e));
    return { doc: null, errors, warnings };
  }
  return { doc, errors, warnings };
}

// ---------- S17-B: GUI comment-store helpers (appended, still pure) ----------
// The project comment store (store.js project.comments) and the 💬 review
// dialog share these helpers so the GUI write path, the validate.js load
// path and the review-file round-trip all enforce ONE schema: same caps,
// same emoji-safe code-point counting, same repair-with-warning contract as
// everything above. No DOM, no runtime imports - the module stays
// dependency-free like the S17-A engine.

// Dedupe key for review imports: r3-rounded time + author + text. This is
// the rule the S17-A CLI marker ride-along could not express (markers only
// ever saw the 120-char label, so two distinct comments at one time merged
// into one marker). Two comments sharing a key ARE the same feedback.
export function commentDedupeKey(comment) {
  const c = isObj(comment) ? comment : {};
  let t = toNum(c.time);
  if (!Number.isFinite(t)) t = 0;
  t = Math.min(MAX_TIME, Math.max(0, t));
  const author = typeof c.author === 'string' ? c.author : '';
  const text = typeof c.text === 'string' ? c.text : '';
  return `${r3(t)}\u0000${author}\u0000${text}`;
}

// normalizeCommentOps(opsIn) -> { ops, warnings }.
// Validates a stored annotation op list through the SAME geometry builders
// the review-file parser uses (parseOp): unknown kinds dropped, half-arrows
// dropped, text ops without usable text dropped, zones clamped into the
// frame. Caps at FEEDBACK_LIMITS.opsPerAnnotation like parseAnnotation does.
export function normalizeCommentOps(opsIn) {
  const warnings = [];
  if (!Array.isArray(opsIn)) {
    warnings.push('ops list is not an array; using none');
    return { ops: [], warnings };
  }
  const ops = [];
  const cap = FEEDBACK_LIMITS.opsPerAnnotation;
  const shown = Math.min(opsIn.length, cap);
  if (opsIn.length > cap) warnings.push(`ops beyond ${cap} were not validated`);
  for (let i = 0; i < shown; i++) {
    const op = parseOp(opsIn[i], `op ${i}`, warnings);
    if (op) ops.push(op);
  }
  return { ops, warnings };
}

// attachAnnotationsToComments(comments, annotations, opts) ->
//   { assignments, orphans, warnings }
// assignments is an array PARALLEL to `comments`: assignments[i] collects the
// raw ops of every annotation that belongs to comment i (may be empty).
// Matching order per annotation:
//   1. pinId equals a comment id (exact);
//   2. else the annotation time equals a comment time (r3-rounded);
//   3. else the NEAREST comment within annotationToleranceSec (default 2s,
//      junk -> default with a warning).
// Unmatched annotations are orphans: counted + warned, never fatal. Ops are
// collected raw - the caller validates them through normalizeCommentOps.
// Deterministic: same inputs, same assignments.
export function attachAnnotationsToComments(comments, annotations, opts = {}) {
  const warnings = [];
  const list = Array.isArray(comments) ? comments : [];
  const anns = Array.isArray(annotations) ? annotations : [];
  const assignments = list.map(() => []);
  let tol = 2;
  if (opts && opts.annotationToleranceSec !== undefined) {
    const n = toNum(opts.annotationToleranceSec);
    if (!Number.isFinite(n) || n < 0) warnings.push(`annotationToleranceSec ${show(opts.annotationToleranceSec)} is invalid; using 2`);
    else tol = n;
  }
  const byId = new Map();
  const byTime = new Map();
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!isObj(c)) continue;
    if (typeof c.id === 'string' && c.id && !byId.has(c.id)) byId.set(c.id, i);
    const ct = toNum(c.time);
    if (Number.isFinite(ct)) {
      const key = r3(Math.min(MAX_TIME, Math.max(0, ct)));
      if (!byTime.has(key)) byTime.set(key, i); // first comment wins at a duplicate time
    }
  }
  let orphans = 0;
  for (let i = 0; i < anns.length; i++) {
    const a = anns[i];
    const label = `annotation ${i}`;
    if (!isObj(a)) {
      orphans++;
      warnings.push(`${label}: not an object; orphaned`);
      continue;
    }
    let target = -1;
    if (typeof a.pinId === 'string' && a.pinId && byId.has(a.pinId)) {
      target = byId.get(a.pinId);
    }
    if (target < 0) {
      const at = toNum(a.time);
      if (Number.isFinite(at)) {
        const key = r3(Math.min(MAX_TIME, Math.max(0, at)));
        if (byTime.has(key)) {
          target = byTime.get(key);
        } else {
          let bestD = Infinity;
          for (let ci = 0; ci < list.length; ci++) {
            const c = list[ci];
            if (!isObj(c)) continue;
            const ct = toNum(c.time);
            if (!Number.isFinite(ct)) continue;
            const d = Math.abs(ct - at);
            if (d <= tol && d < bestD) { bestD = d; target = ci; }
          }
        }
      }
    }
    if (target < 0) {
      orphans++;
      warnings.push(`${label}: matches no comment (pinId / time); orphaned`);
      continue;
    }
    const ops = Array.isArray(a.ops) ? a.ops : [];
    for (const op of ops) assignments[target].push(op);
  }
  return { assignments, orphans, warnings };
}

// buildReviewDocument(comments, opts) -> { doc, warnings }.
// The GUI export path: builds a novacut-review v1 doc from project comments
// ({ id?, time, author, label, text, annotations? }). Every pin passes through
// normalizeFeedbackPin (emoji-safe caps, control chars stripped, r3 times) and
// every non-empty annotations list becomes ONE annotation entry
// { pinId?, time, ops } whose ops pass normalizeCommentOps. opts.project
// (non-empty string) becomes doc.project. Insertion order is preserved (the
// caller sorts); junk repairs with warnings, never throws. Round-trips:
// parseReviewDocument(buildReviewDocument(c).doc) yields the same pins.
export function buildReviewDocument(comments, opts = {}) {
  const warnings = [];
  const doc = { format: REVIEW_FORMAT, version: REVIEW_VERSION };
  if (opts && typeof opts.project === 'string' && opts.project.trim()) {
    doc.project = opts.project.trim().slice(0, FEEDBACK_LIMITS.projectName);
  }
  const list = Array.isArray(comments) ? comments : [];
  if (!Array.isArray(comments)) warnings.push('comments list is not an array; exporting none');
  const outComments = [];
  const annotations = [];
  let overCap = 0;
  for (let i = 0; i < list.length; i++) {
    if (outComments.length >= FEEDBACK_LIMITS.pins) { overCap++; continue; }
    const src = isObj(list[i]) ? list[i] : {};
    const input = { time: src.time, author: src.author, label: src.label, text: src.text };
    if (typeof src.id === 'string' && src.id.trim()) input.id = src.id;
    // S110-A: status rides additively - normalizeFeedbackPin validates it and
    // only NON-default statuses reach the pin, so status-less comments export
    // as the exact v1 shape (byte-stable) and junk statuses warn.
    if (src.status !== undefined) input.status = src.status;
    const { pin, warnings: w } = normalizeFeedbackPin(input);
    for (const msg of w) warnings.push(`comment ${i}: ${msg}`);
    outComments.push(pin);
    const opsIn = Array.isArray(src.annotations) ? src.annotations : [];
    if (opsIn.length) {
      const { ops, warnings: ow } = normalizeCommentOps(opsIn);
      for (const msg of ow) warnings.push(`comment ${i}: ${msg}`);
      if (ops.length) {
        // schema key order: { pinId?, time, ops }
        const entry = typeof pin.id === 'string' && pin.id
          ? { pinId: pin.id, time: pin.time, ops }
          : { time: pin.time, ops };
        annotations.push(entry);
      }
    }
  }
  if (overCap) {
    warnings.push(`too many comments (${list.length} > ${FEEDBACK_LIMITS.pins}); exported the first ${FEEDBACK_LIMITS.pins}`);
  }
  if (annotations.length > FEEDBACK_LIMITS.annotations) {
    warnings.push(`too many annotations (${annotations.length} > ${FEEDBACK_LIMITS.annotations}); kept the first ${FEEDBACK_LIMITS.annotations}`);
    annotations.length = FEEDBACK_LIMITS.annotations;
  }
  doc.comments = outComments;
  doc.annotations = annotations;
  return { doc, warnings };
}

// ============================================================================
// Sprint 110-A (task-170): Review-Flow Engine - comment status, frame-grid
// anchoring, walkthrough model, status-chip sheet captions. APPEND-ONLY: the
// novacut-review v1 contract stands (research signal N65) - every addition is
// additive, v1 files stay valid, status-less v1 exports serialize
// byte-identically, and every pre-existing export keeps its exact behavior.
// Pure ESM, dependency-free: no DOM, no imports; junk repairs with warnings
// through the same opts.warn channel the accessibility.js/scalemodel.js
// engines use. Round-half convention, wrap choice and every degrade rule are
// documented at the function and pinned by tests/feedback.test.mjs.
// ============================================================================

// ---------- comment status model (N62: resolution states close the loop) ----------

// The resolution states a review comment can carry. 'open' is the documented
// DEFAULT - the status field rides the pin/comment shape additively, but the
// key is only present when the status DIFFERS from the default, so status-less
// v1 shapes stay byte-stable and old readers never see the new key unless a
// comment was actually resolved/approved. Case-sensitive; trimmed.
export const COMMENT_STATUSES = Object.freeze(['open', 'resolved', 'approved']);

// Canonical pin/comment key order WITH status: { time, author, label, text,
// id?, status? } - status is appended LAST so the v1 shape { time, author,
// label, text, id? } keeps its exact key (and JSON byte) order when no status
// is set. normalizeStatus is shared by normalizeFeedbackPin and setPinStatus
// (ONE validation rule across import, export and the GUI write path).
function normalizeStatus(value, warnings) {
  if (value === undefined) return 'open'; // missing == the default (v1 shape)
  if (typeof value !== 'string') {
    warnings.push('status is not a string; using open');
    return 'open';
  }
  const s = value.trim();
  if (s === 'open') return 'open';
  if (s === 'resolved' || s === 'approved') return s;
  warnings.push(`status ${show(value)} is not a valid status; using open`);
  return 'open';
}

// ---------- frame-grid anchoring (N62: the frame index is the anchor) ----------

// The warnings channel (the accessibility.js/scalemodel.js house pattern):
// collect into the result array AND forward to opts.warn when the caller
// supplied one. Junk never throws.
function makeWarns(opts) {
  const list = [];
  const cb = isObj(opts) && typeof opts.warn === 'function' ? opts.warn : null;
  const push = (msg) => { list.push(msg); if (cb) cb(msg); };
  return { list, push };
}

// One fps through the house toNum (numeric strings tolerated): valid means
// finite AND > 0. Junk (0/NaN/missing/negative/non-numeric) yields null +
// warning - the caller degrades, never throws.
function gridFps(value, push) {
  const f = toNum(value);
  if (!Number.isFinite(f) || f <= 0) {
    push(`fps ${show(value)} is invalid; frame-grid math degraded`);
    return null;
  }
  return f;
}

// One time through the house repair (the normalizeFeedbackPin convention):
// non-finite -> 0 + warning, negative -> clamped to 0 + warning. Frame math
// does NOT enforce MAX_TIME - that is a pin-storage concern, not a grid one.
function gridTime(value, push) {
  const t = toNum(value);
  if (!Number.isFinite(t)) {
    push(`time ${show(value)} is not a finite number; using 0`);
    return 0;
  }
  if (t < 0) {
    push(`negative time ${t} clamped to 0`);
    return 0;
  }
  return t;
}

// snapToFrame(timeSec, fps, opts={}) -> { time, warnings }.
// The frame-aligned time: the NEAREST frame-grid point. CONVENTIONS (pinned):
//   - grid point i occurs at i/fps seconds; the index is Math.round(t * fps)
//     - round HALF UP (an exact half-frame time rounds up; Math.round's
//     convention; times are clamped >= 0 first, so half-up is also
//     away-from-zero);
//   - result = index / fps, returned UNROUNDED: display rounding would
//     destroy frame accuracy at fps values like 29.97 (r3 would snap
//     1/29.97 onto 0.033); consumers that store r3 times round themselves;
//   - JUNK fps (0/NaN/missing/negative/non-numeric): degrade - the
//     (time-repaired) INPUT TIME comes back UNSNAPPED + a warning, never a
//     throw (the opts.warn channel carries the warning when supplied).
// Idempotent: snapping an already-snapped time is a fixed point.
export function snapToFrame(timeSec, fps, opts = {}) {
  const { list: warnings, push } = makeWarns(opts);
  const t = gridTime(timeSec, push);
  const f = gridFps(fps, push);
  if (f === null) return { time: t, warnings }; // degrade: raw (repaired) input
  return { time: Math.round(t * f) / f, warnings };
}

// frameIndexOf(timeSec, fps, opts={}) -> { index, warnings }.
// The index of the NEAREST frame-grid point - the SAME round-half-up
// convention as snapToFrame, so the pair stays consistent:
// snapToFrame(t).time === frameIndexOf(t).index / fps. Always an integer.
// Junk fps degrades to 0 + warning (0 is the house junk-repair floor; a GUI
// shows the raw time instead of a fake grid position). Junk times repair.
export function frameIndexOf(timeSec, fps, opts = {}) {
  const { list: warnings, push } = makeWarns(opts);
  const t = gridTime(timeSec, push);
  const f = gridFps(fps, push);
  if (f === null) return { index: 0, warnings };
  return { index: Math.round(t * f), warnings };
}

// framesBetween(aSec, bSec, fps, opts={}) -> { frames, warnings }.
// The grid distance between two times: |frameIndexOf(b) - frameIndexOf(a)| -
// consistent with frameIndexOf by construction (NOT round(|b-a| * fps), which
// can differ for sub-frame offsets). Symmetric: framesBetween(a, b) ===
// framesBetween(b, a). Junk fps degrades to 0 + warning; junk times repair.
export function framesBetween(aSec, bSec, fps, opts = {}) {
  const { list: warnings, push } = makeWarns(opts);
  const a = gridTime(aSec, push);
  const b = gridTime(bSec, push);
  const f = gridFps(fps, push);
  if (f === null) return { frames: 0, warnings };
  return { frames: Math.abs(Math.round(b * f) - Math.round(a * f)), warnings };
}

// ---------- walkthrough model (pure; N62: walk a piece in order) ----------

// walkthroughOrder(pins) -> string[] of pin ids: time-sorted and STABLE.
// The list is the whole result (no warnings channel by design - junk is
// skipped, never fatal):
//   - entries that are not objects, or carry no non-empty string id, are
//     SKIPPED: a walkthrough step is referenced by id, and an id-less pin
//     cannot be walked to;
//   - sort: time ascending; ties keep INPUT order (stable - an explicit index
//     tie-break makes it deterministic on any engine); junk times count as 0;
//   - duplicate ids: the first in sort order wins (later ones dropped - a
//     walkthrough step is unique).
export function walkthroughOrder(pins) {
  const list = Array.isArray(pins) ? pins : [];
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (!isObj(p)) continue;
    const id = typeof p.id === 'string' ? p.id.trim() : '';
    if (!id) continue;
    const t = toNum(p.time);
    rows.push({ id, time: Number.isFinite(t) ? t : 0, idx: i });
  }
  rows.sort((a, b) => (a.time - b.time) || (a.idx - b.idx));
  const seen = new Set();
  const order = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    order.push(r.id);
  }
  return order;
}

// nextPin/prevPin(order, currentId) -> { id, index }.
// WRAP (cyclic) is the documented choice (pinned in tests): stepping past the
// last pin lands on the first and stepping before the first lands on the last
// - a review pass is a loop, and a clamp would stall repeat clicks at the
// ends. Degradation is total, never throws:
//   - non-array or empty order -> { id: null, index: -1 };
//   - currentId not in the order (or not a string) -> { id: null, index: -1 }:
//     the GUI decides whether to restart the walk; the engine never guesses.
export function nextPin(order, currentId) {
  const list = Array.isArray(order) ? order : [];
  if (!list.length) return { id: null, index: -1 };
  const idx = typeof currentId === 'string' ? list.indexOf(currentId) : -1;
  if (idx < 0) return { id: null, index: -1 };
  const next = (idx + 1) % list.length;
  return { id: list[next], index: next };
}

export function prevPin(order, currentId) {
  const list = Array.isArray(order) ? order : [];
  if (!list.length) return { id: null, index: -1 };
  const idx = typeof currentId === 'string' ? list.indexOf(currentId) : -1;
  if (idx < 0) return { id: null, index: -1 };
  const prev = (idx - 1 + list.length) % list.length;
  return { id: list[prev], index: prev };
}

// setPinStatus(pins, id, status) -> { pins, warnings }. PURE: returns a NEW
// list - a shallow copy (the input array is never handed back, never mutated;
// untouched pins are shared references, the edited pin is a fresh object):
//   - the pin is matched by id (trimmed, house convention); an unknown id
//     yields the content-unchanged list + a warning;
//   - status rides the SAME normalizeStatus rule as normalizeFeedbackPin:
//     'resolved'/'approved' set pin.status; 'open' (or junk status, warned)
//     REMOVES the key - the canonical lean shape, since 'open' is the
//     documented default and rides no key;
//   - the list shape is the caller's (stored comments ride annotations and
//     whatever else the store keeps): the engine only adds/replaces/removes
//     the status field - nothing else is touched, re-normalized or re-sorted.
export function setPinStatus(pins, id, status) {
  const warnings = [];
  if (!Array.isArray(pins)) {
    warnings.push('pins list is not an array; returning no pins');
    return { pins: [], warnings };
  }
  const s = normalizeStatus(status, warnings);
  const want = typeof id === 'string' ? id.trim() : '';
  const idx = pins.findIndex((p) => isObj(p) && typeof p.id === 'string' && p.id.trim() === want);
  if (idx < 0 || !want) {
    warnings.push(`pin ${show(id)} not found; list unchanged`);
    return { pins: pins.slice(), warnings };
  }
  const out = pins.slice();
  const next = { ...out[idx] };
  if (s === 'open') delete next.status; // the default rides no key
  else next.status = s;
  out[idx] = next;
  return { pins: out, warnings };
}

// reviewSummary(pins) -> { total, open, resolved, approved, progressPct }.
// The S112 progress-pill data. total is the list length (non-array -> 0 and
// every count 0). Every entry counts: a valid status lands in its bucket;
// 'open'/missing/junk-status/junk-entry all land in `open` (the conservative
// unresolved bucket - the summary never warns; repair-with-warning lives in
// the normalize path). progressPct = round((resolved + approved) / total *
// 100) to an INTEGER; 0 pins -> 0 (never NaN).
export function reviewSummary(pins) {
  const list = Array.isArray(pins) ? pins : [];
  let open = 0;
  let resolved = 0;
  let approved = 0;
  for (const p of list) {
    const s = isObj(p) && typeof p.status === 'string' ? p.status.trim() : '';
    if (s === 'resolved') resolved++;
    else if (s === 'approved') approved++;
    else open++;
  }
  const total = list.length;
  const progressPct = total ? Math.round(((resolved + approved) / total) * 100) : 0;
  return { total, open, resolved, approved, progressPct };
}

// ---------- contact-sheet caption constants (S110-A status-chip mode) ----------
// The caption band under each cell in statusChips mode: SHEET_CAPTION_RATIO of
// the cell height (floored at SHEET_CAPTION_MIN px, the tiny-frame floor).
const SHEET_CAPTION_RATIO = 0.15;
const SHEET_CAPTION_MIN = 1;