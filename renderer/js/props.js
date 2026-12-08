// props.js - properties panel bound to the current selection
import {
  state, on, getClip, getMedia, findClipTrack, clipEnd,
  setClipProp, setClipDuration, setClipInPoint, setTransition, selectedClip,
  pushHistory
} from './store.js';
import { fmtDur } from './util.js';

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

  $('prop-title-on').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { on: e.target.checked }); });
  $('prop-title-text').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { text: e.target.value }); });
  bindNumber('prop-title-size', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { size: clampNum(v, 8, 300) }); });
  $('prop-title-color').addEventListener('change', e => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { color: e.target.value }); });
  bindNumber('prop-title-x', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { x: v }); });
  bindNumber('prop-title-y', v => { const c = selectedClip(); if (c) setClipProp(c.id, 'title', { y: v }); });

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
  el.addEventListener('change', () => {
    if (suppress) return;
    setter(parseFloat(el.value));
  });
}
// Range sliders: push ONE history entry at the start of a gesture, before the
// first mutation, then mutate live without committing. The dead post-mutation
// "commit on blur" hack (which always committed key 'volume') is gone.
function bindRange(id, valId, key, fmt) {
  const el = $(id), val = $(valId);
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

function renderProps() {
  const clip = selectedClip();
  const transClip = state.selectedTransition ? getClip(state.selectedTransition) : null;
  const empty = $('props-empty'), form = $('props-form');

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
    $('sec-title').classList.remove('hidden');

    $('prop-name').textContent = media ? media.name : '?';
    $('prop-start').value = round2(clip.start);
    $('prop-duration').value = round2(clip.duration);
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
    $('prop-title-on').checked = !!clip.title.on;
    $('prop-title-text').value = clip.title.text || '';
    $('prop-title-size').value = clip.title.size;
    $('prop-title-color').value = clip.title.color;
    $('prop-title-x').value = clip.title.x;
    $('prop-title-y').value = clip.title.y;

    // transition section: show if this clip has an outgoing transition
    const hasTrans = !!clip.transition;
    $('sec-transition').classList.toggle('hidden', !hasTrans);
    if (hasTrans) {
      $('prop-trans-type').value = clip.transition.type;
      $('prop-trans-duration').value = round2(clip.transition.duration);
      $('prop-trans-hint').textContent = 'Adjust the overlap on the timeline to change transition length.';
    }
  } else if (transClip) {
    // transition-only selection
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