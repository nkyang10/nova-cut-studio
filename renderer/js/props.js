// props.js - inspector bound to the current selection
import {
  state, on, getClip, getMedia, findClipTrack, clipEnd,
  setClipProp, setClipDuration, setClipInPoint, setTransition, selectedClip,
  setClipFit, rippleDelete, deleteSelection, pushHistory, setPlayhead
} from './store.js';
import { FIT_MODES } from './util.js';
import {
  hasKeyframes, evaluate, addKeyframe, removeKeyframe,
  keyframesForProp, kenBurnsPunchIn, drift, spinIn
} from './keyframes.js';
// Sprint 10B (Color Studio): the shipped grading engine - defaults, the LUT
// pack list and the auto-color math. color.js is dependency-free (util.js
// only), DOM-free and already used by store.js/preview.js/exporter.js.
import { COLOR_DEFAULTS, listLuts, computeAutoColor } from './color.js';

const $ = (id) => document.getElementById(id);
let suppress = false; // avoid feedback loops when programmatically setting inputs

export function initProps() {
  on('selection', renderProps);
  on('change', renderProps);
  // Playback fires 'playhead' ~60x/s: only the Motion section's live readouts
  // refresh per tick (updateMotionLive); the full re-render stays on
  // selection/change so a focused number input is never rebuilt mid-edit.
  on('playhead', () => { const c = selectedClip(); if (c) updateMotionLive(c); });

  bindNumber('prop-start', v => { const c = selectedClip(); if (c) { setClipProp(c.id, 'start', Math.max(0, v)); } });
  bindNumber('prop-duration', v => { const c = selectedClip(); if (c) setClipDuration(c.id, v); });
  bindNumber('prop-speed', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'speed', clampNum(v, 0.1, 10)); });
  bindRange('prop-opacity', 'prop-opacity-val', 'opacity', v => `${Math.round(v * 100)}%`);
  bindNumber('prop-scale', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'transform.scale', clampNum(v, 0.1, 5)); });
  bindNumber('prop-rotation', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'transform.rotation', clampNum(v, -180, 180)); });
  bindNumber('prop-x', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'transform.x', v); });
  bindNumber('prop-y', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'transform.y', v); });
  bindRange('prop-volume', 'prop-volume-val', 'volume', v => `${Math.round(v * 100)}%`);
  $('prop-muted').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'muted', e.target.checked); });
  bindNumber('prop-fadein', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'fadeIn', Math.max(0, v)); });
  bindNumber('prop-fadeout', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'fadeOut', Math.max(0, v)); });

  // frame fit mode
  $('prop-fit').addEventListener('change', e => {
    if (suppress) return;
    const c = selectedClip();
    if (c) setClipFit(c.id, e.target.value);
  });

  // title overlay
  $('prop-title-on').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { on: e.target.checked }); });
  $('prop-title-text').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { text: e.target.value }); });
  bindNumber('prop-title-size', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { size: clampNum(v, 8, 300) }); });
  $('prop-title-color').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { color: e.target.value }); });
  bindNumber('prop-title-x', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { x: v }); });
  bindNumber('prop-title-y', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { y: v }); });
  $('prop-title-anim').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { animation: e.target.value }); });
  $('prop-title-bg').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { bg: e.target.checked }); });
  $('prop-title-bgcolor').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { bgColor: e.target.value }); });
  $('prop-title-upper').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { uppercase: e.target.checked }); });

  // The transition controls apply to the selected transition when one is
  // selected, otherwise to the selected clip's outgoing transition (R16).
  const transitionTarget = () => (state.selectedTransition ? getClip(state.selectedTransition) : selectedClip());
  $('prop-trans-type').addEventListener('change', e => {
    const c = transitionTarget();
    if (c) setTransition(c.id, { type: e.target.value });
  });
  bindNumber('prop-trans-duration', v => {
    const c = transitionTarget();
    if (c) setTransition(c.id, { duration: Math.max(0.1, v) });
  });

  bindChromaControls();
  bindMotionControls();
  bindColorControls(); // lands after Motion (each section inserts ahead of #sec-transition)
  renderProps();
}

function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, isNaN(v) ? lo : v)); }

function bindNumber(id, setter) {
  const el = $(id);
  if (!el) return;
  el.addEventListener('change', () => {
    if (suppress) return;
    const v = parseFloat(el.value);
    // cleared/invalid fields parse to NaN; never hand non-finite values to setters
    // (defence in depth - the store validates too)
    if (!Number.isFinite(v)) return;
    setter(v);
  });
}
// Range sliders: push ONE history entry at the start of a gesture, before the
// first mutation, then mutate live without committing.
function bindRange(id, valId, key, fmt) {
  const el = $(id), val = $(valId);
  if (!el) return;
  let gesture = false;
  el.addEventListener('pointerdown', () => { gesture = false; });
  el.addEventListener('keydown', () => { gesture = false; });
  el.addEventListener('input', () => {
    if (suppress) return;
    const c = selectedClip();
    if (!c) return;
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    if (!gesture) { pushHistory(); gesture = true; } // snapshot BEFORE the mutation
    if (val) val.textContent = fmt(v);
    setClipProp(c.id, key, v, false);
  });
  el.addEventListener('change', () => { gesture = false; });
  el.addEventListener('blur', () => { gesture = false; });
}

// ---------- chroma key section (Sprint 4) ----------
// index.html is owned by another workstream, so this section is created here
// (same on-demand pattern as ensureMultiPanel) and inserted into #props-form
// ahead of the transition section. Everything routes through
// setClipProp(clipId, 'chroma', patch), whose merge semantics keep partial
// patches (e.g. { on: true }) from clobbering sibling fields.
const CHROMA_PRESETS = [
  { label: 'Green', color: '#00ff00' },
  { label: 'Blue', color: '#0000ff' },
  { label: 'Magenta', color: '#ff00ff' }
];
let chromaSection = null;
// Direct references to the runtime-created controls. The section is built with
// document.createElement (index.html is owned by another workstream), so the
// controls are NEVER looked up by id - holding the references keeps the static
// ui-wiring id contract intact and avoids repeated getElementById calls.
const chromaEls = {};

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function ensureChromaSection() {
  if (chromaSection) return chromaSection;
  const form = $('props-form');
  if (!form) return null;
  const sec = el('div', 'prop-section hidden');
  sec.id = 'sec-chroma';
  sec.append(el('div', 'prop-head', 'Chroma key'));

  // enable
  const onRow = el('div', 'prop-row');
  onRow.append(el('label', null, 'Key out color'));
  const onBox = el('input');
  onBox.type = 'checkbox';
  onBox.id = 'prop-chroma-on';
  onRow.append(onBox);
  sec.append(onRow);
  chromaEls.on = onBox;

  // key colour: preset chips + custom picker
  const colorRow = el('div', 'prop-row');
  colorRow.append(el('label', null, 'Key colour'));
  const chips = el('div', 'mini-toolbar');
  chips.style.padding = '0';
  chips.style.border = 'none';
  chips.style.flex = '1';
  for (const p of CHROMA_PRESETS) {
    const b = el('button', 'mini pill', p.label);
    b.type = 'button';
    b.dataset.chromaPreset = p.color;
    b.title = `Key out ${p.color}`;
    chips.appendChild(b);
  }
  const custom = el('input');
  custom.type = 'color';
  custom.id = 'prop-chroma-color';
  custom.value = '#00ff00';
  custom.title = 'Custom key colour';
  chips.appendChild(custom);
  colorRow.append(chips);
  sec.append(colorRow);
  chromaEls.color = custom;
  chromaEls.chips = chips;

  // similarity / blend sliders with readouts
  const sliderRow = (label, key, valKey) => {
    const row = el('div', 'prop-row');
    row.append(el('label', null, label));
    const range = el('input');
    range.type = 'range';
    range.id = `prop-chroma-${key}`;
    range.min = '0';
    range.max = '1';
    range.step = '0.01';
    const val = el('span', 'prop-static');
    val.id = `prop-chroma-${key}-val`;
    row.append(range, val);
    chromaEls[key] = range;
    chromaEls[`${key}Val`] = val;
    return row;
  };
  sec.append(sliderRow('Similarity', 'sim', 'simVal'));
  sec.append(sliderRow('Blend', 'blend', 'blendVal'));

  // background: none / color / image
  const bgRow = el('div', 'prop-row');
  bgRow.append(el('label', null, 'Background'));
  const bgType = el('select');
  bgType.id = 'prop-chroma-bg-type';
  for (const [v, label] of [['none', 'None'], ['color', 'Solid color'], ['image', 'Image']]) {
    const o = el('option', null, label);
    o.value = v;
    bgType.appendChild(o);
  }
  bgRow.append(bgType);
  sec.append(bgRow);
  chromaEls.bgType = bgType;

  const bgColorRow = el('div', 'prop-row hidden');
  bgColorRow.id = 'prop-chroma-bg-color-row';
  bgColorRow.append(el('label', null, 'BG colour'));
  const bgColor = el('input');
  bgColor.type = 'color';
  bgColor.id = 'prop-chroma-bg-color';
  bgColor.value = '#000000';
  bgColorRow.append(bgColor);
  sec.append(bgColorRow);
  chromaEls.bgColorRow = bgColorRow;
  chromaEls.bgColor = bgColor;

  const bgImageRow = el('div', 'prop-row wide hidden');
  bgImageRow.id = 'prop-chroma-bg-image-row';
  const bgImageWrap = el('div');
  bgImageWrap.append(el('label', null, 'BG image (media library)'));
  const list = el('div', 'mini-toolbar');
  list.id = 'prop-chroma-bg-images';
  list.style.padding = '4px 0 0 0';
  list.style.border = 'none';
  list.style.flexWrap = 'wrap';
  list.style.maxHeight = '120px';
  list.style.overflowY = 'auto';
  bgImageWrap.append(list);
  bgImageRow.append(bgImageWrap);
  sec.append(bgImageRow);
  chromaEls.bgImageRow = bgImageRow;
  chromaEls.bgImages = list;

  const hint = el('div', 'prop-row');
  hint.append(el('span', 'prop-static', 'Video backgrounds are not supported yet.'));
  sec.append(hint);

  // insert ahead of the transition section when present
  const trans = $('sec-transition');
  if (trans && trans.parentNode === form) form.insertBefore(sec, trans);
  else form.appendChild(sec);
  chromaSection = sec;
  return sec;
}

// Slider binding for chroma fields: same one-history-entry-per-gesture rule as
// bindRange, but patches go through the merging setClipProp('chroma', ...) path.
// Takes the elements directly (no id lookups - see chromaEls).
function bindChromaRange(rangeEl, valEl, field, fmt) {
  if (!rangeEl) return;
  let gesture = false;
  rangeEl.addEventListener('pointerdown', () => { gesture = false; });
  rangeEl.addEventListener('keydown', () => { gesture = false; });
  rangeEl.addEventListener('input', () => {
    if (suppress) return;
    const c = selectedClip();
    if (!c) return;
    const v = parseFloat(rangeEl.value);
    if (!Number.isFinite(v)) return;
    if (!gesture) { pushHistory(); gesture = true; }
    if (valEl) valEl.textContent = fmt(v);
    setClipProp(c.id, 'chroma', { [field]: v }, false);
  });
  rangeEl.addEventListener('change', () => { gesture = false; });
  rangeEl.addEventListener('blur', () => { gesture = false; });
}

function bindChromaControls() {
  const sec = ensureChromaSection();
  if (!sec) return;
  const patch = (p) => { const c = selectedClip(); if (c) setClipProp(c.id, 'chroma', p); };
  chromaEls.on.addEventListener('change', e => {
    if (suppress) return;
    patch({ on: e.target.checked });
  });
  for (const chip of chromaEls.chips.querySelectorAll('[data-chroma-preset]')) {
    chip.addEventListener('click', () => {
      if (suppress) return;
      patch({ color: chip.dataset.chromaPreset });
    });
  }
  chromaEls.color.addEventListener('change', e => {
    if (suppress) return;
    patch({ color: e.target.value });
  });
  const pct = v => `${Math.round(v * 100)}%`;
  bindChromaRange(chromaEls.sim, chromaEls.simVal, 'similarity', pct);
  bindChromaRange(chromaEls.blend, chromaEls.blendVal, 'blend', pct);
  chromaEls.bgType.addEventListener('change', e => {
    if (suppress) return;
    patch({ bg: { type: e.target.value } });
  });
  chromaEls.bgColor.addEventListener('change', e => {
    if (suppress) return;
    patch({ bg: { color: e.target.value } });
  });
}

const isHex6 = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v == null ? '' : v));

// Populate the section for the selected clip (called under suppress = true).
function renderChromaInputs(clip) {
  const ch = (clip && clip.chroma && typeof clip.chroma === 'object') ? clip.chroma : {};
  const bg = (ch.bg && typeof ch.bg === 'object') ? ch.bg : {};
  chromaEls.on.checked = !!ch.on;
  chromaEls.color.value = isHex6(ch.color) ? ch.color : '#00ff00';
  const sim = Number.isFinite(Number(ch.similarity)) ? clampNum(Number(ch.similarity), 0, 1) : 0.3;
  const blend = Number.isFinite(Number(ch.blend)) ? clampNum(Number(ch.blend), 0, 1) : 0.1;
  chromaEls.sim.value = sim;
  chromaEls.simVal.textContent = `${Math.round(sim * 100)}%`;
  chromaEls.blend.value = blend;
  chromaEls.blendVal.textContent = `${Math.round(blend * 100)}%`;
  const type = ['none', 'color', 'image'].includes(bg.type) ? bg.type : 'none';
  chromaEls.bgType.value = type;
  chromaEls.bgColorRow.classList.toggle('hidden', type !== 'color');
  chromaEls.bgColor.value = isHex6(bg.color) ? bg.color : '#000000';
  chromaEls.bgImageRow.classList.toggle('hidden', type !== 'image');
  if (type === 'image') renderChromaImagePicker(bg);
}

// Media-library image picker, rebuilt per render (the library can change).
// Self-contained: no app.js/index.html hooks.
function renderChromaImagePicker(bg) {
  const wrap = chromaEls.bgImages;
  if (!wrap) return;
  wrap.textContent = '';
  const images = (state.project.media || []).filter(m => m && m.kind === 'image');
  if (!images.length) {
    wrap.appendChild(el('span', 'prop-static', 'No images in the media library yet.'));
    return;
  }
  for (const m of images) {
    const b = el('button', 'mini pill', m.name || m.id);
    b.type = 'button';
    b.title = m.path || m.name || '';
    if (bg.mediaId === m.id) {
      b.style.background = '#FF5C93';
      b.style.borderColor = '#FF5C93';
      b.style.color = '#fff';
    }
    b.addEventListener('click', () => {
      if (suppress) return;
      const c = selectedClip();
      if (c) setClipProp(c.id, 'chroma', { bg: { type: 'image', mediaId: m.id } });
    });
    wrap.appendChild(b);
  }
}

// ---------- motion / keyframe section (Sprint 9B) ----------
// The GUI half of renderer/js/keyframes.js: per-property rows (X/Y/Scale/
// Rotation) with the live effective value at the playhead, a static-value
// number input (same transform.* setClipProp path as the Frame section), and
// a ◆ toggle that adds/removes a key at the playhead. Preset buttons replace
// the clip's keyframes with a builder output spanning the clip duration.
// Same on-demand pattern as the Chroma section: created with
// document.createElement (index.html is owned by another workstream), direct
// element refs only - no id lookups - so the static ui-wiring id contract
// stays intact.

// Pure keyframe bookkeeping, exported for tests/keyframes.test.mjs (hermetic;
// this module is DOM-free at import time - the section is built on demand).

// The keyframe of `prop` sitting at clip-relative time t (the same float-safe
// equality removeKeyframe() uses), or undefined when there is none.
export function keyAt(list, t, prop) {
  if (!Array.isArray(list)) return undefined;
  const tt = Number(t);
  if (!Number.isFinite(tt)) return undefined;
  for (const k of list) {
    if (k && k.prop === prop && Number.isFinite(Number(k.t)) && Math.abs(Number(k.t) - tt) < 1e-9) return k;
  }
  return undefined;
}

// Effective value of one motion prop at clip-relative time t: the evaluated
// keyframe value when the prop is keyed, otherwise the static transform value
// (the same fallback resolveTransform() uses; junk statics fall back to the
// per-prop defaults so the UI never shows NaN).
export function motionValueAt(clip, prop, t) {
  const dflt = { x: 0, y: 0, scale: 1, rotation: 0 }[prop];
  const tf = (clip && clip.transform) || {};
  const staticV = Number.isFinite(Number(tf[prop])) ? Number(tf[prop]) : dflt;
  if (hasKeyframes(clip)) {
    const ev = evaluate(clip.keyframes, t, prop);
    if (ev !== undefined) return ev;
  }
  return staticV;
}

// Pure ◆ toggle: a NEW list with a key added at (t, prop) = value when none
// exists there, or with that key removed when one does. Returns
// { list, added }; the input is never mutated.
export function toggleKeyframe(list, t, prop, value) {
  const base = Array.isArray(list) ? list : [];
  if (keyAt(base, t, prop)) return { list: removeKeyframe(base, t, prop), added: false };
  return { list: addKeyframe(base, { t, prop, value, ease: 'linear' }), added: true };
}

// Preset buttons: each builder output REPLACES the clip's keyframes over the
// clip duration (one setClipProp step = one undo entry).
export const MOTION_PRESETS = [
  { id: 'kenburns', label: 'Ken Burns', title: 'Slow punch-in zoom across the clip', build: kenBurnsPunchIn },
  { id: 'drift', label: 'Drift', title: 'Gentle diagonal pan across the clip', build: drift },
  { id: 'spinin', label: 'Spin-in', title: 'Spin + scale settle entrance', build: spinIn }
];

// Row definitions mirror the Frame section's transform editing: the same
// clamps bindNumber() applies to prop-scale/prop-rotation (x/y stay free).
const MOTION_PROPS = [
  { prop: 'x', label: 'X', unit: 'px', step: '1', clamp: null },
  { prop: 'y', label: 'Y', unit: 'px', step: '1', clamp: null },
  { prop: 'scale', label: 'Scale', unit: '×', step: '0.05', clamp: [0.1, 5] },
  { prop: 'rotation', label: 'Rotation', unit: '°', step: '1', clamp: [-180, 180] }
];

let motionSection = null;
// Direct references to the runtime-created controls (see chromaEls note).
const motionEls = { rows: {} };

// Clip-relative playhead time, clamped into [0, duration]: a key past the
// clip's end could never be seen while the clip plays.
function motionLocalT(clip) {
  const t = state.playhead - (clip.start || 0);
  const d = Number.isFinite(Number(clip.duration)) ? Math.max(0, Number(clip.duration)) : 0;
  return Math.min(Math.max(0, t), d);
}

function fmtMotionValue(prop, v) {
  if (!Number.isFinite(v)) return '—';
  if (prop === 'scale') return v.toFixed(2);
  return String(Math.round(v));
}

function kfToast(msg, kind = 'good', ms = 2400) {
  const wrap = document.getElementById('toast-wrap');
  if (!wrap) return;
  const n = document.createElement('div');
  n.className = 'toast ' + kind;
  const icon = document.createElement('span');
  icon.textContent = kind === 'good' ? '✅' : kind === 'warn' ? '💡' : '✨';
  const text = document.createElement('span');
  text.textContent = String(msg);
  n.append(icon, text);
  wrap.appendChild(n);
  setTimeout(() => {
    n.classList.add('out');
    setTimeout(() => n.remove(), 260);
  }, Math.max(1200, ms));
}

function ensureMotionSection() {
  if (motionSection) return motionSection;
  const form = $('props-form');
  if (!form) return null;
  const sec = el('div', 'prop-section hidden');
  sec.id = 'sec-motion';
  sec.append(el('div', 'prop-head', 'Motion'));

  sec.append(el('div', 'prop-hint', 'Animate position, scale and rotation. ◆ keys the property at the playhead; presets replace all keyframes (one undo step).'));

  // preset buttons
  const presetRow = el('div', 'prop-row');
  presetRow.append(el('label', null, 'Presets'));
  const presets = el('div', 'kf-presets');
  for (const p of MOTION_PRESETS) {
    const b = el('button', 'mini pill', p.label);
    b.type = 'button';
    b.title = p.title;
    b.dataset.motionPreset = p.id;
    presets.appendChild(b);
  }
  presetRow.append(presets);
  sec.append(presetRow);

  // per-property rows + keyframe lists
  for (const def of MOTION_PROPS) {
    const row = el('div', 'prop-row kf-row');
    row.append(el('label', null, def.label));
    const value = el('span', 'prop-static kf-value');
    const unit = el('span', 'unit', def.unit);
    const input = el('input');
    input.type = 'number';
    input.step = def.step;
    input.title = `Static ${def.label} (the value with no key at the playhead)`;
    const diamond = el('button', 'mini kf-diamond', '◆');
    diamond.type = 'button';
    diamond.title = `Add a ${def.label} key at the playhead`;
    row.append(value, unit, input, diamond);
    sec.append(row);

    const list = el('div', 'kf-list');
    sec.append(list);
    motionEls.rows[def.prop] = { def, value, input, diamond, list };
  }

  // insert ahead of the transition section when present (Chroma lands before
  // it too, so the panel reads ... Title, Chroma, Motion, Transition; Color
  // binds after Motion and lands between Motion and Transition)
  const trans = $('sec-transition');
  if (trans && trans.parentNode === form) form.insertBefore(sec, trans);
  else form.appendChild(sec);
  motionSection = sec;
  return sec;
}

function bindMotionControls() {
  const sec = ensureMotionSection();
  if (!sec) return;
  for (const b of sec.querySelectorAll('[data-motion-preset]')) {
    b.addEventListener('click', () => {
      if (suppress) return;
      applyMotionPreset(MOTION_PRESETS.find(p => p.id === b.dataset.motionPreset));
    });
  }
  for (const def of MOTION_PROPS) {
    const els = motionEls.rows[def.prop];
    // static value edit: the exact transform.* path the Frame section uses
    els.input.addEventListener('change', () => {
      if (suppress) return;
      const c = selectedClip();
      if (!c) return;
      let v = parseFloat(els.input.value);
      if (!Number.isFinite(v)) return;
      if (def.clamp) v = clampNum(v, def.clamp[0], def.clamp[1]);
      setClipProp(c.id, 'transform.' + def.prop, v);
    });
    // ◆ toggle: add/remove a key at the playhead for this property
    els.diamond.addEventListener('click', () => {
      if (suppress) return;
      const c = selectedClip();
      if (!c) return;
      toggleMotionKey(c, def);
    });
  }
}

function toggleMotionKey(clip, def) {
  const t = motionLocalT(clip);
  const value = motionValueAt(clip, def.prop, t);
  const res = toggleKeyframe(clip.keyframes, t, def.prop, value);
  // whole-list replacement = exactly one history step (setClipProp commits)
  if (setClipProp(clip.id, 'keyframes', res.list)) {
    setStatus(res.added
      ? `◆ ${def.label} key added at ${t.toFixed(2)}s into the clip`
      : `${def.label} key removed at ${t.toFixed(2)}s`);
  }
}

function applyMotionPreset(p) {
  if (!p) return;
  const c = selectedClip();
  if (!c) return;
  const duration = Math.max(0.05, Number.isFinite(Number(c.duration)) ? Number(c.duration) : 0.05);
  const r = p.build({ duration, width: state.project.width, height: state.project.height });
  if (setClipProp(c.id, 'keyframes', r.keyframes)) {
    kfToast(`${p.label} applied across ${duration.toFixed(2)}s — undo with Ctrl+Z`, 'good', 2600);
    setStatus(`${p.label} keyframes applied`);
  }
}

// Keyframe chips for one property: click a chip to seek the playhead to the
// key, ✕ removes it. Rebuilt per render (the list is small and the model is
// the source of truth); handlers re-fetch the clip by id so a stale closure
// can never write to a replaced clip.
function renderMotionKeyList(clip, def, keys) {
  const listEl = motionEls.rows[def.prop].list;
  listEl.textContent = '';
  const ks = keyframesForProp(keys, def.prop);
  if (!ks.length) {
    listEl.appendChild(el('span', 'kf-empty', 'no keys yet'));
    return;
  }
  for (const k of ks) {
    const chip = el('div', 'kf-chip');
    const seek = el('button', 'kf-chip-seek');
    seek.type = 'button';
    seek.title = `Seek to ${Number(k.t).toFixed(2)}s into the clip`;
    seek.append(
      el('span', 'kf-chip-t', `${Number(k.t).toFixed(2)}s`),
      el('span', 'kf-chip-v', fmtMotionValue(def.prop, k.value))
    );
    const del = el('button', 'kf-chip-del', '✕');
    del.type = 'button';
    del.title = `Delete this ${def.label} key`;
    del.setAttribute('aria-label', `Delete ${def.label} key at ${Number(k.t).toFixed(2)}s`);
    seek.addEventListener('click', () => {
      if (suppress) return;
      const c = getClip(clip.id);
      if (c) setPlayhead(c.start + Number(k.t));
    });
    del.addEventListener('click', () => {
      if (suppress) return;
      const c = getClip(clip.id);
      if (!c) return;
      setClipProp(c.id, 'keyframes', removeKeyframe(c.keyframes, k.t, def.prop));
      setStatus(`${def.label} key at ${Number(k.t).toFixed(2)}s removed`);
    });
    chip.append(seek, del);
    listEl.appendChild(chip);
  }
}

// Populate the section for the selected clip (called under suppress = true).
function renderMotionInputs(clip) {
  const t = motionLocalT(clip);
  const keys = Array.isArray(clip.keyframes) ? clip.keyframes : [];
  for (const def of MOTION_PROPS) {
    const els = motionEls.rows[def.prop];
    els.value.textContent = fmtMotionValue(def.prop, motionValueAt(clip, def.prop, t));
    const tf = clip.transform || {};
    const dflt = { x: 0, y: 0, scale: 1, rotation: 0 }[def.prop];
    const sv = Number.isFinite(Number(tf[def.prop])) ? Number(tf[def.prop]) : dflt;
    els.input.value = Math.round(sv * 100) / 100;
    const has = !!keyAt(keys, t, def.prop);
    els.diamond.classList.toggle('on', has);
    els.diamond.title = has
      ? `Remove the ${def.label} key at the playhead`
      : `Add a ${def.label} key at the playhead`;
    renderMotionKeyList(clip, def, keys);
  }
}

// Playhead tick: refresh only the live readouts + ◆ states (no DOM rebuild),
// the way the captions list avoids rebuilding during playback.
function updateMotionLive(clip) {
  if (!motionSection || motionSection.classList.contains('hidden')) return;
  const t = motionLocalT(clip);
  const keys = Array.isArray(clip.keyframes) ? clip.keyframes : [];
  for (const def of MOTION_PROPS) {
    const els = motionEls.rows[def.prop];
    els.value.textContent = fmtMotionValue(def.prop, motionValueAt(clip, def.prop, t));
    els.diamond.classList.toggle('on', !!keyAt(keys, t, def.prop));
  }
}

// ---------- color grading section (Sprint 10B, Color Studio GUI) ----------
// The GUI half of renderer/js/color.js: per-clip exposure/contrast/saturation/
// temperature sliders, a LUT pack picker, Reset, a before/after compare toggle
// and a "✨ Auto color" button that samples the frame at the playhead through
// the media:colorstats IPC (preload.js colorStats -> main.js signalstats
// parse) and applies computeAutoColor()'s corrective deltas. Same on-demand
// pattern as Chroma/Motion: created with document.createElement (index.html
// carries no color ids), direct element refs only - the static ui-wiring id
// contract stays intact. Every mutation routes through
// setClipProp(clipId, 'color', patch): the store deep-merges partial patches
// and sanitises/clamps them, so one click = exactly one undo step.
//
// COMPARE is a transient VIEW state, deliberately NOT project data: the button
// flips clip.color.on (false = show the ungraded original, true = the grade)
// and remembers only "the user asked to see BEFORE". Each flip is one undoable
// setClipProp step; the flag is never saved, and every render re-derives the
// pressed styling from (flag && model says off) - so undo/redo, the master
// checkbox and clip switches can never leave it stuck.

const COLOR_SLIDERS = [
  { key: 'exposure', label: 'Exposure', title: 'Luma lift - brighter or darker' },
  { key: 'contrast', label: 'Contrast', title: 'Contrast around mid-grey' },
  { key: 'saturation', label: 'Saturation', title: 'Colour intensity' },
  { key: 'temperature', label: 'Temperature', title: 'White balance - cool (-) to warm (+)' }
];

let colorSection = null;
// Direct references to the runtime-created controls (see chromaEls note).
const colorEls = {};
// transient compare view state (see the block comment above)
let colorCompare = false;
let colorCompareClipId = null;

function ensureColorSection() {
  if (colorSection) return colorSection;
  const form = $('props-form');
  if (!form) return null;
  const sec = el('div', 'prop-section hidden');
  sec.id = 'sec-color';
  sec.append(el('div', 'prop-head', '🎨 Color'));
  sec.append(el('div', 'prop-hint', 'Grade this clip - every knob is per-clip and undoable. ✨ Auto color samples the frame at the playhead; Compare peeks at the original.'));

  // enable
  const onRow = el('div', 'prop-row');
  onRow.append(el('label', null, 'Color grading'));
  const onBox = el('input');
  onBox.type = 'checkbox';
  onBox.id = 'prop-color-on';
  onRow.append(onBox);
  sec.append(onRow);
  colorEls.on = onBox;

  // sliders with readouts (-1..1, step 0.05)
  for (const def of COLOR_SLIDERS) {
    const row = el('div', 'prop-row');
    row.append(el('label', null, def.label));
    const range = el('input');
    range.type = 'range';
    range.id = `prop-color-${def.key}`;
    range.min = '-1';
    range.max = '1';
    range.step = '0.05';
    range.title = def.title;
    const val = el('span', 'prop-static color-val');
    val.id = `prop-color-${def.key}-val`;
    row.append(range, val);
    sec.append(row);
    colorEls[def.key] = range;
    colorEls[`${def.key}Val`] = val;
  }

  // LUT pack picker: chips from listLuts() ('none' first by contract). The
  // pack is static, so the chips are built once; only the active state is
  // re-derived per render. Pack LUTs are export-only in v1 (ctx.filter cannot
  // load .cube files) - the preview approximates the sliders, the export is
  // the reference (color.js header).
  const lutRow = el('div', 'prop-row');
  lutRow.append(el('label', null, 'LUT look'));
  const luts = el('div', 'color-luts');
  colorEls.lutChips = [];
  for (const lut of listLuts()) {
    const b = el('button', 'mini pill', lut.name);
    b.type = 'button';
    b.title = lut.id === 'none'
      ? 'No LUT - the sliders alone'
      : `Apply the "${lut.name}" look on export`;
    b.dataset.colorLut = lut.id;
    b.addEventListener('click', () => {
      if (suppress) return;
      const c = selectedClip();
      if (c) setClipProp(c.id, 'color', { lut: lut.id });
    });
    luts.appendChild(b);
    colorEls.lutChips.push({ id: lut.id, btn: b });
  }
  lutRow.append(luts);
  sec.append(lutRow);

  // actions: auto color / reset / compare
  const actions = el('div', 'prop-row color-actions');
  const auto = el('button', 'mini pill', '✨ Auto color');
  auto.type = 'button';
  auto.title = 'Sample the frame at the playhead and apply corrective exposure/contrast/saturation (one undo step)';
  auto.addEventListener('click', () => { if (suppress) return; applyAutoColor(); });
  const reset = el('button', 'mini pill', '↺ Reset');
  reset.type = 'button';
  reset.title = 'Back to the neutral defaults - keeps the on/off switch as it is';
  reset.addEventListener('click', () => {
    if (suppress) return;
    const c = selectedClip();
    if (!c) return;
    const cc = (c.color && typeof c.color === 'object' && !Array.isArray(c.color)) ? c.color : null;
    // one step: every knob back to neutral, the master switch untouched
    setClipProp(c.id, 'color', { ...COLOR_DEFAULTS, on: !!(cc && cc.on) });
    setStatus('Color reset to defaults');
  });
  const compare = el('button', 'mini pill', '👁 Compare');
  compare.type = 'button';
  compare.title = 'Show the ungraded original, then click again to return to your grade';
  compare.addEventListener('click', () => { if (suppress) return; toggleColorCompare(); });
  actions.append(auto, reset, compare);
  sec.append(actions);
  colorEls.auto = auto;
  colorEls.compare = compare;

  // insert ahead of the transition section when present (Chroma and Motion
  // land before it too, so the panel reads ... Title, Chroma, Motion, Color, Transition)
  const trans = $('sec-transition');
  if (trans && trans.parentNode === form) form.insertBefore(sec, trans);
  else form.appendChild(sec);
  colorSection = sec;
  return sec;
}

function bindColorControls() {
  const sec = ensureColorSection();
  if (!sec) return;
  colorEls.on.addEventListener('change', e => {
    if (suppress) return;
    const c = selectedClip();
    if (c) setClipProp(c.id, 'color', { on: e.target.checked });
  });
  const fmt2 = v => v.toFixed(2);
  for (const def of COLOR_SLIDERS) {
    bindColorRange(colorEls[def.key], colorEls[`${def.key}Val`], def.key, fmt2);
  }
}

// Slider binding for color fields: the exact bindChromaRange() gesture rule
// (one history entry per drag, live mutation without per-tick commits), with
// patches going through the merging setClipProp('color', ...) path. Takes the
// elements directly (no id lookups - see colorEls).
function bindColorRange(rangeEl, valEl, field, fmt) {
  if (!rangeEl) return;
  let gesture = false;
  rangeEl.addEventListener('pointerdown', () => { gesture = false; });
  rangeEl.addEventListener('keydown', () => { gesture = false; });
  rangeEl.addEventListener('input', () => {
    if (suppress) return;
    const c = selectedClip();
    if (!c) return;
    const v = parseFloat(rangeEl.value);
    if (!Number.isFinite(v)) return;
    if (!gesture) { pushHistory(); gesture = true; }
    if (valEl) valEl.textContent = fmt(v);
    setClipProp(c.id, 'color', { [field]: v }, false);
  });
  rangeEl.addEventListener('change', () => { gesture = false; });
  rangeEl.addEventListener('blur', () => { gesture = false; });
}

// Compare toggle: flips clip.color.on between the grade (true) and the
// ungraded original (false), one undo step per flip, with the transient
// colorCompare flag driving the pressed styling (see the section block
// comment). Needs grading ON to have an "after" worth returning to.
function toggleColorCompare() {
  const c = selectedClip();
  if (!c) return;
  const cc = (c.color && typeof c.color === 'object' && !Array.isArray(c.color)) ? c.color : null;
  if (!colorCompare) {
    if (!cc || cc.on !== true) {
      setStatus('Color grading is off - switch it on first, then compare before/after');
      return;
    }
    colorCompareClipId = c.id;
    colorCompare = true;
    setClipProp(c.id, 'color', { on: false });
    setStatus('Showing the ORIGINAL - click Compare again for your grade');
  } else {
    colorCompare = false;
    setClipProp(c.id, 'color', { on: true });
    setStatus('Showing your GRADE');
  }
}

function autoColorSupported() {
  return !!(window.api && typeof window.api.colorStats === 'function');
}

const fmtDelta = (v) => `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}`;

// ✨ Auto color: one signalstats sample of the frame the preview shows at the
// playhead -> computeAutoColor() corrective deltas -> ONE setClipProp step.
// on:true rides along in the patch so the result is visible even when grading
// was off (still exactly one undo step - the store merges the whole patch).
async function applyAutoColor() {
  const c = selectedClip();
  if (!c) return;
  const media = getMedia(c.mediaId);
  if (!media || !media.path) {
    kfToast('This clip has no source file to analyze', 'warn');
    return;
  }
  if (!autoColorSupported()) {
    setStatus('Auto color is unavailable in this build');
    return;
  }
  colorEls.auto.disabled = true;
  setStatus('✨ Auto color - reading the frame at the playhead…');
  try {
    // Source time of the frame the preview shows (the same mapping preview.js
    // uses): inPoint + clip-relative playhead time * speed. Images are a
    // single frame -> 0. Clamped below the duration so a playhead parked at
    // the very end still samples a real frame.
    const speed = Number.isFinite(Number(c.speed)) && Number(c.speed) > 0 ? Number(c.speed) : 1;
    const inPoint = Number.isFinite(Number(c.inPoint)) ? Math.max(0, Number(c.inPoint)) : 0;
    let t = media.kind === 'image' ? 0 : inPoint + Math.max(0, state.playhead - (c.start || 0)) * speed;
    if (Number.isFinite(Number(media.duration)) && Number(media.duration) > 0.1) {
      t = Math.min(t, Math.max(0, Number(media.duration) - 0.05));
    }
    const stats = await window.api.colorStats(media.path, t);
    // the selection may have moved while ffmpeg ran: only patch the clip analyzed
    const now = selectedClip();
    if (!now || now.id !== c.id) return;
    const s = (stats && typeof stats === 'object') ? stats : null;
    const hasAny = !!(s && (s.yAvg != null || s.yMin != null || s.yMax != null || s.saturationAvg != null));
    if (!hasAny) {
      kfToast('Could not read frame statistics from this file', 'warn');
      setStatus('Auto color: no frame statistics available');
      return;
    }
    const fix = computeAutoColor(s);
    setClipProp(c.id, 'color', { ...fix, on: true });
    const parts = [];
    if (fix.exposure) parts.push(`exposure ${fmtDelta(fix.exposure)}`);
    if (fix.contrast) parts.push(`contrast ${fmtDelta(fix.contrast)}`);
    if (fix.saturation) parts.push(`saturation ${fmtDelta(fix.saturation)}`);
    if (parts.length) {
      kfToast(`✨ Auto color applied - ${parts.join(', ')}`, 'good', 3200);
      setStatus(`Auto color applied (${parts.join(', ')})`);
    } else {
      kfToast('✨ That frame already looks balanced - grading switched on, knobs neutral', 'info', 3200);
      setStatus('Auto color: frame already balanced');
    }
  } catch (e) {
    kfToast('Auto color failed: ' + ((e && e.message) || e), 'bad', 5000);
    setStatus('Auto color failed - see the toast for details');
  } finally {
    // re-enable unless the IPC is missing (renderColorInputs re-syncs anyway)
    colorEls.auto.disabled = !autoColorSupported();
  }
}

// Populate the section for the selected clip (called under suppress = true).
function renderColorInputs(clip) {
  // compare view-state hygiene (see the section block comment): drop the flag
  // when the viewing clip changes or the model says grading is back on
  // (undo/redo or the master checkbox) - the styling re-derives from it.
  if (colorCompareClipId !== clip.id) { colorCompareClipId = clip.id; colorCompare = false; }
  const cc = (clip.color && typeof clip.color === 'object' && !Array.isArray(clip.color)) ? clip.color : null;
  const on = !!(cc && cc.on);
  if (colorCompare && on) colorCompare = false;

  colorEls.on.checked = on;
  for (const def of COLOR_SLIDERS) {
    const raw = cc ? Number(cc[def.key]) : 0;
    const v = Number.isFinite(raw) ? clampNum(raw, -1, 1) : 0;
    colorEls[def.key].value = v;
    colorEls[`${def.key}Val`].textContent = v.toFixed(2);
  }
  // only a known pack id lights a chip; a {custom} lut (loaded project / CLI)
  // or no color data at all simply lights nothing
  const lut = (cc && typeof cc.lut === 'string' && cc.lut !== '') ? cc.lut : null;
  for (const { id, btn } of colorEls.lutChips) btn.classList.toggle('active', id === lut);
  // compare pressed styling = "the preview is showing the ungraded original"
  const showingBefore = colorCompare && !on;
  colorEls.compare.classList.toggle('active', showingBefore);
  colorEls.compare.title = showingBefore
    ? 'Viewing the ORIGINAL - click to return to your grade'
    : 'Show the ungraded original, then click again to return to your grade';
  // auto color availability (the IPC may be missing in odd hosts)
  const ok = autoColorSupported();
  colorEls.auto.disabled = !ok;
  colorEls.auto.title = ok
    ? 'Sample the frame at the playhead and apply corrective exposure/contrast/saturation (one undo step)'
    : 'Auto color is unavailable in this build (no colorStats IPC)';
}

// ---------- multi-selection helper panel (created on demand) ----------
let multiPanel = null;
function ensureMultiPanel() {
  if (multiPanel) return multiPanel;
  const host = $('props-body');
  const panel = document.createElement('div');
  panel.className = 'prop-section';
  panel.id = 'sec-multi';
  const head = document.createElement('div');
  head.className = 'prop-head';
  head.textContent = 'Selection';
  const count = document.createElement('div');
  count.className = 'prop-row';
  const countLabel = document.createElement('label');
  countLabel.textContent = 'Clips';
  const countVal = document.createElement('span');
  countVal.className = 'prop-static';
  countVal.id = 'multi-count';
  count.append(countLabel, countVal);
  const fitRow = document.createElement('div');
  fitRow.className = 'prop-row';
  const fitLabel = document.createElement('label');
  fitLabel.textContent = 'Fit all';
  const fitWrap = document.createElement('div');
  fitWrap.className = 'mini-toolbar';
  fitWrap.style.padding = '0';
  fitWrap.style.border = 'none';
  fitWrap.style.flex = '1';
  for (const f of FIT_MODES) {
    const b = document.createElement('button');
    b.className = 'mini pill';
    b.textContent = f.label;
    b.title = f.hint;
    b.addEventListener('click', () => {
      const ids = [...state.selection];
      if (!ids.length) return;
      // setClipFit() pushes its own history entry per clip; an outer pushHistory
      // here would make the first undo a no-op
      for (const id of ids) setClipFit(id, f.id);
    });
    fitWrap.appendChild(b);
  }
  fitRow.append(fitLabel, fitWrap);
  const actions = document.createElement('div');
  actions.className = 'mini-toolbar';
  actions.style.padding = '0';
  actions.style.border = 'none';
  const del = document.createElement('button');
  del.className = 'mini pill';
  del.textContent = 'Delete';
  del.addEventListener('click', () => { deleteSelection(); });
  const ripple = document.createElement('button');
  ripple.className = 'mini pill';
  ripple.textContent = 'Ripple delete';
  ripple.addEventListener('click', () => { if (rippleDelete()) setStatus('Ripple deleted'); });
  actions.append(del, ripple);
  panel.append(head, count, fitRow, actions);
  host.appendChild(panel);
  multiPanel = panel;
  return panel;
}

function setStatus(msg) {
  const el = document.getElementById('status-msg');
  if (el) el.textContent = msg;
}

function renderProps() {
  const clip = selectedClip();
  const transClip = state.selectedTransition ? getClip(state.selectedTransition) : null;
  const empty = $('props-empty'), form = $('props-form');
  const selCount = state.selection.size;

  // the color compare flag is transient view state: it only lives while a
  // single clip is selected (selectedClip() is null for multi/none/transition)
  if (!clip) { colorCompare = false; colorCompareClipId = null; }

  // multi-selection gets its own little panel
  const multi = ensureMultiPanel();
  if (selCount > 1) {
    multi.classList.remove('hidden');
    const c = $('multi-count');
    if (c) c.textContent = `${selCount} clips`;
    empty.classList.add('hidden');
    form.classList.add('hidden');
    return;
  }
  multi.classList.add('hidden');

  if (!clip && !transClip) {
    empty.classList.remove('hidden');
    form.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  form.classList.remove('hidden');
  suppress = true;

  if (clip) {
    const media = getMedia(clip.mediaId);
    $('sec-basic').classList.remove('hidden');
    $('sec-video').classList.toggle('hidden', !(media && media.hasVideo));
    $('sec-audio').classList.toggle('hidden', !(media && media.hasAudio));
    $('sec-title').classList.toggle('hidden', !(media && media.hasVideo));

    $('prop-name').textContent = media ? media.name : '?';
    $('prop-start').value = round2(clip.start);
    $('prop-duration').value = round2(clip.duration);
    $('prop-fit').value = clip.fit || 'contain';
    $('prop-speed').value = clip.speed;
    $('prop-opacity').value = clip.opacity;
    $('prop-opacity-val').textContent = `${Math.round(clip.opacity * 100)}%`;
    $('prop-scale').value = clip.transform.scale;
    $('prop-rotation').value = clip.transform.rotation;
    $('prop-x').value = Math.round(clip.transform.x);
    $('prop-y').value = Math.round(clip.transform.y);
    $('prop-volume').value = clip.volume;
    $('prop-volume-val').textContent = `${Math.round(clip.volume * 100)}%`;
    $('prop-muted').checked = !!clip.muted;
    $('prop-fadein').value = clip.fadeIn;
    $('prop-fadeout').value = clip.fadeOut;

    const title = clip.title || {};
    $('prop-title-on').checked = !!title.on;
    $('prop-title-text').value = title.text || '';
    $('prop-title-size').value = title.size || 64;
    $('prop-title-color').value = /^#[0-9a-fA-F]{6}$/.test(title.color || '') ? title.color : '#ffffff';
    $('prop-title-x').value = Math.round(title.x == null ? state.project.width / 2 : title.x);
    $('prop-title-y').value = Math.round(title.y == null ? state.project.height / 2 : title.y);
    $('prop-title-anim').value = title.animation || 'fade';
    $('prop-title-bg').checked = !!title.bg;
    $('prop-title-bgcolor').value = /^#[0-9a-fA-F]{6}$/.test(title.bgColor || '') ? title.bgColor : '#ff8fc7';
    $('prop-title-upper').checked = !!title.uppercase;

    // chroma key section: video clips only (stills cannot be keyed)
    const chromaSec = ensureChromaSection();
    if (chromaSec) {
      const showChroma = !!(media && media.kind === 'video');
      chromaSec.classList.toggle('hidden', !showChroma);
      if (showChroma) renderChromaInputs(clip);
    }

    // motion section: video clips only (same gate as chroma - the keyframe
    // engine animates the video transform path)
    const motionSec = ensureMotionSection();
    if (motionSec) {
      const showMotion = !!(media && media.kind === 'video');
      motionSec.classList.toggle('hidden', !showMotion);
      if (showMotion) renderMotionInputs(clip);
    }

    // color section: video AND image clips (grading applies to pictures;
    // audio clips have none)
    const colorSec = ensureColorSection();
    if (colorSec) {
      const showColor = !!(media && (media.kind === 'video' || media.kind === 'image'));
      colorSec.classList.toggle('hidden', !showColor);
      if (showColor) renderColorInputs(clip);
    }

    // transition section: show if this clip has an outgoing transition
    const hasTrans = !!clip.transition;
    $('sec-transition').classList.toggle('hidden', !hasTrans);
    if (hasTrans) {
      $('prop-trans-type').value = clip.transition.type;
      $('prop-trans-duration').value = round2(clip.transition.duration);
      $('prop-trans-hint').textContent = 'Adjust the overlap on the timeline to change transition length.';
    }
  } else if (transClip) {
    $('sec-basic').classList.add('hidden');
    $('sec-video').classList.add('hidden');
    $('sec-audio').classList.add('hidden');
    $('sec-title').classList.add('hidden');
    if (chromaSection) chromaSection.classList.add('hidden');
    if (motionSection) motionSection.classList.add('hidden');
    if (colorSection) colorSection.classList.add('hidden');
    $('sec-transition').classList.remove('hidden');
    if (transClip.transition) {
      $('prop-trans-type').value = transClip.transition.type;
      $('prop-trans-duration').value = round2(transClip.transition.duration);
      $('prop-trans-hint').textContent = `Transition between clips on ${findClipTrack(transClip.id)?.name || 'track'}.`;
    }
  }
  suppress = false;
}

function round2(v) { return Math.round(v * 100) / 100; }
