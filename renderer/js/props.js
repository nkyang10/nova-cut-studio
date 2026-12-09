// props.js - inspector bound to the current selection
import {
  state, on, getClip, getMedia, findClipTrack, clipEnd,
  setClipProp, setClipDuration, setClipInPoint, setTransition, selectedClip,
  setClipFit, rippleDelete, deleteSelection, pushHistory
} from './store.js';
import { FIT_MODES } from './util.js';

const $ = (id) => document.getElementById(id);
let suppress = false; // avoid feedback loops when programmatically setting inputs

export function initProps() {
  on('selection', renderProps);
  on('change', renderProps);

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
