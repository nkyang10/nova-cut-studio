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
