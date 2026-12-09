// app.js - bootstrap and wiring for the creator-focused NovaCut Studio UI
import {
  state, on, emit, newProject, getMedia, addTrack,
  undo, redo, deserialize, timelineDuration, setPlayhead,
  splitAtPlayhead, deleteSelection, selectedClip, selectClip, clearSelection,
  addClipToTrack, compatible, getTrack, clipsSorted, setTransition, setClipProp,
  findClipTrack, reconcileTrack, removeMedia, clipEnd, addMediaInfo, getClip,
  addSubtitleCue, importSubtitleCues, updateSubtitleCue, removeSubtitleCue,
  setSubtitleStyle, replaceSubtitleCues, applyCaptionStyle,
  setProjectPreset, setProjectFormat, setProjectName,
  addMarker, setBrand, setMix, setTrackRole, setClipFit,
  setBeats, toggleBeatGrid, applyMontage, insertCard, pushHistory, allClips
} from './store.js';
import { parseSubtitles, isSubtitleFile } from './subtitles.js';
import { uid, clamp, fmtTC, fmtDur, FIT_MODES, TRANSITION_NAMES, TRANSITION_LIST } from './util.js';
import {
  PROJECT_PRESETS, EXPORT_TARGETS, CAPTION_STYLES, CARD_STYLES, CARD_TEMPLATES,
  presetIdFor, aspectLabel, getPreset, captionStyle
} from './presets.js';
import { detectBeats } from './beat.js';
import { planMontage, shotLengthForBpm } from './montage.js';
import { drawCard, cardFileName } from './cards.js';
import * as preview from './preview.js';
import { initTimeline, renderCtxMenu, serializeProject, redrawTimeline, zoomFit } from './timeline.js';
import { initProps } from './props.js';
import { runExport, isExporting, setFontDir } from './exporter.js';

const $ = (id) => document.getElementById(id);

// ---------- status + toasts ----------
function setStatus(msg) {
  const el = $('status-msg');
  if (el) el.textContent = msg;
}

const TOAST_ICON = { good: '✅', warn: '💡', bad: '⚠️', info: '✨' };
function toast(msg, kind = 'good', ms = 3400) {
  const wrap = $('toast-wrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  const icon = document.createElement('span');
  icon.textContent = TOAST_ICON[kind] || '✨';
  const text = document.createElement('span');
  text.textContent = String(msg);
  el.append(icon, text);
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, Math.max(1200, ms));
}

// ---------- media token (fetched once, reused for every /__media/ URL) ----------
let mediaToken = '';
let mediaTokenReady = false;
let mediaTokenPromise = null;
function loadMediaToken() {
  if (!mediaTokenPromise) {
    const supported = !!(window.api && typeof window.api.mediaToken === 'function');
    const p = supported ? Promise.resolve(window.api.mediaToken()) : Promise.resolve('');
    mediaTokenPromise = p
      .then(t => { mediaToken = t || ''; })
      .catch(() => { mediaToken = ''; })
      .finally(() => { mediaTokenReady = true; });
  }
  return mediaTokenPromise;
}
function withToken(url) {
  if (!url) return url;
  let base = url, params = [];
  const qi = url.indexOf('?');
  if (qi >= 0) {
    base = url.slice(0, qi);
    params = url.slice(qi + 1).split('&').filter(p => p && !/^t=/.test(p));
  }
  if (mediaToken) params.push('t=' + encodeURIComponent(mediaToken));
  return params.length ? base + '?' + params.join('&') : base;
}
function mediaUrl(media) {
  const base = '/__media/' + encodeURIComponent(media.path);
  return mediaToken ? base + '?t=' + encodeURIComponent(mediaToken) : base;
}

// ---------- media import ----------
async function generateThumb(m) {
  try {
    await loadMediaToken();
    const ud = await window.api.userData();
    const dir = ud + '\\thumbs';
    const outPath = dir + '\\' + m.id + '.jpg';
    const t = Math.min(1, (m.duration || 1) * 0.25);
    const ok = await window.api.thumb(m.path, t, outPath);
    if (ok) {
      m.thumbUrl = '/__media/' + encodeURIComponent(outPath);
      emit('media');
    }
  } catch (e) { /* thumbnails are optional */ }
}

async function importMedia(paths) {
  // Windows paths are case-insensitive and may mix separators: compare normalized
  // forms so the same file cannot be imported twice (L-12).
  const normPath = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase();
  const added = [];
  for (const p of paths) {
    if (state.project.media.some(m => normPath(m.path) === normPath(p))) continue;
    try {
      const info = await window.api.probe(p);
      const m = addMediaInfo(info);
      added.push(m);
      generateThumb(m);
    } catch (e) {
      console.error('probe failed', p, e);
    }
  }
  if (added.length) {
    emit('media');
    renderMediaBin();
    renderBrandPicker();
  }
  return added;
}

// ---------- media bin ----------
function mediaKindBadge(m) {
  if (m.kind === 'audio') return 'AUDIO';
  if (m.kind === 'image') return 'IMAGE';
  return m.hasAudio ? 'VIDEO' : 'VIDEO';
}

function renderMediaBin() {
  const list = $('media-list');
  if (!list) return;
  const empty = $('media-empty');
  list.innerHTML = '';
  const media = state.project.media;
  if (empty) empty.classList.toggle('hidden', media.length > 0);
  for (const m of media) {
    const item = document.createElement('div');
    item.className = 'media-item';
    item.draggable = true;
    item.title = `${m.name}\n${m.path}\nDrag to the timeline · double-click to add at the playhead`;
    if (m.thumbUrl) {
      const img = document.createElement('img');
      img.className = 'media-thumb';
      img.src = withToken(m.thumbUrl);
      img.alt = '';
      item.appendChild(img);
    } else {
      const thumb = document.createElement('div');
      thumb.className = 'media-thumb icon';
      thumb.textContent = m.kind === 'video' ? '🎬' : m.kind === 'audio' ? '🎵' : '🖼️';
      item.appendChild(thumb);
    }
    const meta = document.createElement('div');
    meta.className = 'media-meta';
    const name = document.createElement('div');
    name.className = 'media-name';
    name.textContent = m.name;
    const dur = document.createElement('div');
    dur.className = 'media-dur';
    dur.textContent = m.kind === 'image' ? 'Still image' : fmtDur(m.duration);
    meta.append(name, dur);
    const badge = document.createElement('span');
    badge.className = 'media-badge';
    badge.textContent = mediaKindBadge(m);
    item.append(meta, badge);

    item.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/novacut-media', m.id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    item.addEventListener('dblclick', () => addMediaAtPlayhead(m));
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const items = [
        { label: 'Add to Timeline at Playhead', fn: () => addMediaAtPlayhead(m) },
        { label: 'Add to End of Track', fn: () => addMediaAtEnd(m) },
        { sep: true },
        { label: 'Use as Brand Watermark', fn: () => useAsBrand(m) },
        { sep: true },
        { label: 'Remove from Library', danger: true, fn: () => {
          const n = state.project.tracks.reduce((s, t) => s + t.clips.filter(c => c.mediaId === m.id).length, 0);
          const msg = n
            ? `Remove "${m.name}" from the library? This also deletes ${n} clip(s) from the timeline.`
            : `Remove "${m.name}" from the library?`;
          if (!confirm(msg)) return;
          removeMedia(m.id);
          preview.releaseMedia(m.id);
          renderMediaBin();
          renderBrandPicker();
          setStatus(`Removed "${m.name}" from the library`);
        } }
      ];
      renderCtxMenu($('ctxmenu'), e.clientX, e.clientY, items);
    });
    list.appendChild(item);
  }
}

function firstTrackFor(m) {
  return state.project.tracks.find(t => t.kind === (m.kind === 'audio' ? 'audio' : 'video') && compatible(t, m) && !t.locked)
    || state.project.tracks.find(t => compatible(t, m) && !t.locked);
}

function addMediaAtPlayhead(m) {
  const track = firstTrackFor(m);
  if (!track) { toast('No compatible track available', 'warn'); return; }
  const eps = 1e-6;
  const occupied = track.clips.some(c => state.playhead >= c.start - eps && state.playhead < clipEnd(c) - eps);
  addClipToTrack(track.id, m.id, state.playhead);
  setStatus(occupied
    ? `Added "${m.name}" to ${track.name} — the playhead was busy, so a transition was created`
    : `Added "${m.name}" to ${track.name}`);
  refreshPreviewEmpty();
}

function addMediaAtEnd(m) {
  const track = firstTrackFor(m);
  if (!track) { toast('No compatible track available', 'warn'); return; }
  let end = 0;
  for (const c of track.clips) end = Math.max(end, clipEnd(c));
  addClipToTrack(track.id, m.id, end);
  setStatus(`Added "${m.name}" at the end of ${track.name}`);
  refreshPreviewEmpty();
}

async function doImport() {
  const paths = await window.api.openMediaDialog();
  if (!paths.length) return;
  const subPaths = paths.filter(isSubtitleFile);
  const mediaPaths = paths.filter(p => !isSubtitleFile(p));
  if (mediaPaths.length) {
    setStatus(`Importing ${mediaPaths.length} file(s)…`);
    const added = await importMedia(mediaPaths);
    renderMediaBin();
    if (added.length) toast(`Imported ${added.length} file(s)`, 'good');
    setStatus(`Imported ${added.length} file(s)`);
  }
  for (const sp of subPaths) {
    try {
      const text = await window.api.readProject(sp);
      const ext = sp.slice(sp.lastIndexOf('.'));
      const cues = parseSubtitles(text, ext);
      importSubtitleCues(cues);
      switchTab('subs');
      renderSubs();
      toast(`Imported ${cues.length} caption cues`, 'good');
    } catch (e) {
      setStatus('Failed to read subtitles: ' + e.message);
    }
  }
}

async function importSubtitles() {
  const paths = await window.api.openMediaDialog();
  const subs = paths.filter(isSubtitleFile);
  if (!subs.length) { toast('No .srt / .vtt / .ass file selected', 'warn'); return; }
  let total = 0;
  for (const sp of subs) {
    try {
      const text = await window.api.readProject(sp);
      const cues = parseSubtitles(text, sp.slice(sp.lastIndexOf('.')));
      importSubtitleCues(cues);
      total += cues.length;
    } catch (e) { toast('Failed to read ' + sp, 'bad'); }
  }
  renderSubs();
  toast(`Imported ${total} caption cues`, 'good');
}

// ---------- left panel tabs ----------
let subsTab = 'media';
const MIN_CUE_DURATION = 0.1;

function switchTab(tab) {
  subsTab = tab;
  for (const [id, name] of [['tab-media', 'media'], ['tab-subs', 'subs'], ['tab-project', 'project']]) {
    const btn = $(id);
    if (btn) btn.classList.toggle('active', tab === name);
  }
  $('media-view').classList.toggle('hidden', tab !== 'media');
  $('subs-view').classList.toggle('hidden', tab !== 'subs');
  $('project-view').classList.toggle('hidden', tab !== 'project');
  if (tab === 'subs') renderSubs();
  if (tab === 'project') renderStudio();
}

// ---------- captions ----------
function renderCaptionStyles() {
  const host = $('sub-styles');
  if (!host) return;
  host.innerHTML = '';
  const active = state.project.subtitleStyle.style;
  for (const st of CAPTION_STYLES) {
    const b = document.createElement('button');
    b.className = 'style-chip' + (active === st.id ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'style-swatch';
    for (const c of st.swatch) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const label = document.createElement('span');
    label.textContent = st.label;
    b.append(sw, label);
    b.addEventListener('click', () => {
      applyCaptionStyle(st.patch, st.id);
      renderCaptionStyles();
      syncCaptionControls();
      toast(`Caption style: ${st.label}`, 'good', 1800);
    });
    host.appendChild(b);
  }
}

function syncCaptionControls() {
  const st = state.project.subtitleStyle;
  const set = (id, prop, val) => { const el = $(id); if (el) el[prop] = val; };
  set('sub-on', 'checked', st.on !== false);
  set('sub-bg', 'checked', !!st.bg);
  set('sub-outline', 'checked', st.outline !== false);
  set('sub-upper', 'checked', !!st.uppercase);
  set('sub-size', 'value', st.size);
  set('sub-bottom', 'value', st.bottom);
  set('sub-color', 'value', /^#[0-9a-fA-F]{6}$/.test(st.color || '') ? st.color : '#ffffff');
  set('sub-bgcolor', 'value', /^#[0-9a-fA-F]{6}$/.test(st.bgColor || '') ? st.bgColor : '#ff8fc7');
  set('sub-anim', 'value', st.animation || 'fade');
}

function renderSubs() {
  const list = $('subs-list');
  if (!list) return;
  list.innerHTML = '';
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  for (const cue of cues) {
    const row = document.createElement('div');
    row.className = 'sub-cue';
    // remember the cue times so the playhead can move the "active" highlight
    // without rebuilding the list (which would destroy focused textareas)
    row.dataset.start = cue.start;
    row.dataset.end = cue.end;
    if (state.playhead >= cue.start && state.playhead < cue.end) row.classList.add('active');
    const times = document.createElement('div');
    times.className = 'sub-times';
    const si = document.createElement('input');
    si.type = 'number'; si.step = '0.1'; si.min = '0'; si.value = Math.round(cue.start * 100) / 100; si.title = 'Start (seconds)';
    const arrow = document.createElement('span');
    arrow.textContent = '→'; arrow.style.color = 'var(--muted)';
    const ei = document.createElement('input');
    ei.type = 'number'; ei.step = '0.1'; ei.min = '0'; ei.value = Math.round(cue.end * 100) / 100; ei.title = 'End (seconds)';
    const del = document.createElement('button');
    del.className = 'mini sub-del'; del.textContent = '✕'; del.title = 'Delete cue';
    si.addEventListener('change', () => {
      const s = Math.max(0, parseFloat(si.value) || 0);
      let e = cue.end;
      if (!(e >= s + MIN_CUE_DURATION)) e = s + MIN_CUE_DURATION;
      updateSubtitleCue(cue.id, { start: s, end: e });
      si.value = Math.round(s * 100) / 100;
      ei.value = Math.round(e * 100) / 100;
    });
    ei.addEventListener('change', () => {
      const e = Math.max(MIN_CUE_DURATION, parseFloat(ei.value) || MIN_CUE_DURATION);
      let s = cue.start;
      if (!(e >= s + MIN_CUE_DURATION)) s = Math.max(0, e - MIN_CUE_DURATION);
      updateSubtitleCue(cue.id, { start: s, end: e });
      si.value = Math.round(s * 100) / 100;
      ei.value = Math.round(e * 100) / 100;
    });
    del.addEventListener('click', () => { removeSubtitleCue(cue.id); renderSubs(); });
    times.append(si, arrow, ei, del);
    const ta = document.createElement('textarea');
    ta.rows = 2; ta.value = cue.text; ta.placeholder = 'Caption text…';
    ta.addEventListener('change', () => updateSubtitleCue(cue.id, { text: ta.value }));
    row.append(times, ta);
    list.appendChild(row);
  }
  if (!cues.length) {
    const hint = document.createElement('div');
    hint.className = 'empty-sub';
    hint.textContent = 'No captions yet — press ＋ Cue to add one at the playhead, or ⬆ Import an .srt file.';
    list.appendChild(hint);
  }
  const hintEl = $('subs-hint');
  if (hintEl) hintEl.textContent = `${cues.length} cue${cues.length === 1 ? '' : 's'} · styles apply to every caption`;
  renderCaptionStyles();
  syncCaptionControls();
}

// Playback fires 'playhead' ~60x/s. Rebuilding the caption list each tick
// would destroy a focused textarea and lose typed characters, so only move
// the "active" highlight between rows; real cue/style changes rebuild via
// the existing 'change' handler.
function updateActiveCueHighlight() {
  const list = $('subs-list');
  if (!list || subsTab !== 'subs') return;
  for (const row of list.children) {
    const start = parseFloat(row.dataset.start);
    const end = parseFloat(row.dataset.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    row.classList.toggle('active', state.playhead >= start && state.playhead < end);
  }
}

function splitLongCues() {
  const MAX = 42;
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  const out = [];
  let changed = false;
  for (const cue of cues) {
    const words = String(cue.text || '').split(/\s+/).filter(Boolean);
    const chunks = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      if (next.length > MAX && cur) { chunks.push(cur); cur = w; } else cur = next;
    }
    if (cur) chunks.push(cur);
    if (chunks.length <= 1) { out.push(cue); continue; }
    changed = true;
    const total = Math.max(0.6, cue.end - cue.start);
    const per = total / chunks.length;
    chunks.forEach((t, i) => {
      out.push({
        id: i === 0 ? cue.id : uid(),
        start: Math.round((cue.start + i * per) * 100) / 100,
        end: Math.round((cue.start + (i + 1) * per) * 100) / 100,
        text: t
      });
    });
  }
  if (!changed) { toast('No long captions to split', 'warn'); return; }
  replaceSubtitleCues(out);
  renderSubs();
  toast(`Split into ${out.length} shorter cues`, 'good');
}

function wireSubsUI() {
  $('tab-media').addEventListener('click', () => switchTab('media'));
  $('tab-subs').addEventListener('click', () => switchTab('subs'));
  $('tab-project').addEventListener('click', () => switchTab('project'));
  $('btn-subs-add').addEventListener('click', () => {
    addSubtitleCue({ start: state.playhead, end: state.playhead + 3, text: 'New caption' });
    renderSubs();
    setStatus('Caption cue added at the playhead');
  });
  $('btn-subs-import').addEventListener('click', importSubtitles);
  $('btn-subs-split').addEventListener('click', splitLongCues);
  $('sub-on').addEventListener('change', e => setSubtitleStyle({ on: e.target.checked }));
  $('sub-bg').addEventListener('change', e => setSubtitleStyle({ bg: e.target.checked }));
  $('sub-outline').addEventListener('change', e => setSubtitleStyle({ outline: e.target.checked }));
  $('sub-upper').addEventListener('change', e => setSubtitleStyle({ uppercase: e.target.checked }));
  $('sub-size').addEventListener('change', e => setSubtitleStyle({ size: clamp(parseInt(e.target.value) || 48, 8, 400) }));
  $('sub-bottom').addEventListener('change', e => setSubtitleStyle({ bottom: clamp(parseInt(e.target.value) || 60, 0, 4000) }));
  // 'change' (not 'input'): the picker fires 'input' on every drag step and
  // setSubtitleStyle() pushes history each time — one undo entry per gesture.
  $('sub-color').addEventListener('change', e => setSubtitleStyle({ color: e.target.value }));
  $('sub-bgcolor').addEventListener('change', e => setSubtitleStyle({ bgColor: e.target.value }));
  $('sub-anim').addEventListener('change', e => setSubtitleStyle({ animation: e.target.value }));
}

// ---------- studio tab ----------
function renderPresetGrid(host, onPick) {
  if (!host) return;
  host.innerHTML = '';
  const activeId = state.project.preset;
  for (const p of PROJECT_PRESETS) {
    const b = document.createElement('button');
    b.className = 'preset-btn' + (activeId === p.id ? ' active' : '');
    const b1 = document.createElement('b');
    b1.textContent = `${p.emoji} ${p.label}`;
    const b2 = document.createElement('span');
    b2.textContent = `${p.aspect} · ${p.width}×${p.height}`;
    b.append(b1, b2);
    b.title = p.blurb;
    b.addEventListener('click', () => onPick(p));
    host.appendChild(b);
  }
}

function renderStudio() {
  const p = state.project;
  if (!p) return;
  const preset = getPreset(p.preset);
  $('fmt-big').textContent = aspectLabel(p.width, p.height);
  $('fmt-sub').textContent = `${preset ? preset.label + ' · ' : ''}${p.width}×${p.height} · ${Math.round(p.fps)} fps`;
  renderPresetGrid($('preset-grid'), (pr) => {
    setProjectPreset(pr);
    toast(`Format: ${pr.label} (${pr.aspect})`, 'good');
  });
  $('proj-w').value = p.width;
  $('proj-h').value = p.height;
  $('proj-fps').value = Math.round(p.fps);

  const brand = p.brand || {};
  $('brand-on').checked = !!brand.on;
  $('brand-corner').value = brand.corner || 'br';
  $('brand-scale').value = brand.scale == null ? 0.16 : brand.scale;
  $('brand-margin').value = brand.margin == null ? 48 : brand.margin;
  $('brand-opacity').value = brand.opacity == null ? 0.9 : brand.opacity;
  renderBrandPicker();

  const mix = p.mix || {};
  $('mix-ducking').checked = !!mix.ducking;
  $('mix-loudnorm').checked = !!mix.loudnorm;
  $('mix-music').value = mix.musicVolume == null ? 1 : mix.musicVolume;
  $('mix-voice').value = mix.voiceVolume == null ? 1 : mix.voiceVolume;

  renderBeatsInfo();
  updateFormatChip();
}

function renderBrandPicker() {
  const sel = $('brand-pick');
  if (!sel) return;
  const current = state.project.brand ? state.project.brand.mediaId : null;
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '— choose an image from the media bin —';
  sel.appendChild(none);
  const images = state.project.media.filter(m => m.kind === 'image');
  for (const m of images) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.name;
    sel.appendChild(o);
  }
  sel.value = images.some(m => m.id === current) ? current : '';
  if (!images.length) {
    none.textContent = '— import a PNG/JPG logo first —';
  }
}

function useAsBrand(media) {
  if (media.kind !== 'image') { toast('Pick an image (PNG/JPG) as your logo', 'warn'); return; }
  setBrand({ mediaId: media.id, on: true });
  renderStudio();
  toast(`Watermark: ${media.name}`, 'good');
}

function updateFormatChip() {
  const p = state.project;
  const preset = getPreset(p.preset);
  const chip = $('btn-format');
  if (chip) chip.textContent = `${aspectLabel(p.width, p.height)} · ${preset ? preset.label : 'Custom'}`;
}

function renderBeatsInfo() {
  const el = $('beats-info');
  if (!el) return;
  const info = state.beats;
  const cached = state.project.beats;
  const bpm = info ? info.bpm : (cached ? cached.bpm : 0);
  const count = info ? (info.beats || []).length : (cached ? (cached.times || []).length : 0);
  const mediaId = state.beatSource || (cached && cached.mediaId);
  const media = mediaId ? getMedia(mediaId) : null;
  if (count > 1) {
    el.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = bpm ? `${bpm} BPM` : 'Beat grid';
    el.append(b, document.createTextNode(` · ${count} beats` + (media ? ` · ${media.name}` : '')));
    if (info && info.reason) el.append(document.createTextNode(` · ${info.reason}`));
  } else {
    el.textContent = 'Pick a music track, then analyse its tempo.';
  }
  const grid = $('chk-beats');
  if (grid) grid.checked = !!state.showBeats;
  const btn = $('btn-beat-grid');
  if (btn) btn.classList.toggle('active', !!state.showBeats);
}

async function analyseBeats() {
  const music = state.project.media.find(m => m.kind === 'audio');
  if (!music) { toast('Import a music track first', 'warn'); return; }
  setStatus('Analysing the beat…');
  try {
    const res = await fetch(mediaUrl(music));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('AudioContext unavailable');
    const ac = new AC();
    try {
      const audio = await ac.decodeAudioData(buf.slice(0));
      const ch = Math.max(1, audio.numberOfChannels);
      const mono = new Float32Array(audio.length);
      for (let c = 0; c < ch; c++) {
        const data = audio.getChannelData(c);
        for (let i = 0; i < data.length; i++) mono[i] += data[i] / ch;
      }
      const analysis = detectBeats(mono, audio.sampleRate);
      setBeats(analysis, music.id);
      toggleBeatGrid(true);
      renderBeatsInfo();
      toast(analysis.bpm ? `Found ${analysis.bpm} BPM — beat grid on` : 'Beat analysis finished', 'good');
      setStatus(`Beat analysis: ${analysis.bpm || '?'} BPM, ${(analysis.beats || []).length} beats`);
    } finally {
      // always release the context: leaked contexts accumulate and Chromium
      // eventually refuses to create new ones after repeated failures
      try { await ac.close(); } catch (e) { /* already closed */ }
    }
  } catch (e) {
    toast('Beat analysis failed: ' + e.message, 'bad', 5000);
    setStatus('Beat analysis failed');
  }
}

function wireStudio() {
  renderPresetGrid($('preset-grid'), (p) => { setProjectPreset(p); toast(`Format: ${p.label}`, 'good'); });
  $('btn-apply-size').addEventListener('click', () => {
    const w = parseInt($('proj-w').value), h = parseInt($('proj-h').value), fps = parseFloat($('proj-fps').value);
    if (!(w > 1) || !(h > 1)) { toast('Enter a valid width and height', 'warn'); return; }
    setProjectFormat(w, h, fps);
    toast(`Frame set to ${w}×${h}`, 'good');
  });

  $('brand-on').addEventListener('change', (e) => {
    const id = $('brand-pick').value || state.project.brand.mediaId;
    if (e.target.checked && !id) { e.target.checked = false; toast('Choose a logo image first', 'warn'); return; }
    setBrand({ on: e.target.checked, mediaId: id || null });
  });
  $('brand-pick').addEventListener('change', (e) => {
    const id = e.target.value;
    setBrand({ mediaId: id || null, on: !!id });
    renderStudio();
    if (id) toast('Watermark logo updated', 'good', 1800);
  });
  $('brand-corner').addEventListener('change', (e) => setBrand({ corner: e.target.value }));
  const brandSlider = (id, key, scale = 1) => {
    const el = $(id);
    let gesture = false;
    el.addEventListener('pointerdown', () => { gesture = false; });
    el.addEventListener('input', () => {
      const v = parseFloat(el.value) * scale;
      if (!Number.isFinite(v)) return;
      if (!gesture) { pushHistory(); gesture = true; }
      setBrand({ [key]: v }, false);
    });
    el.addEventListener('change', () => { gesture = false; });
  };
  brandSlider('brand-scale', 'scale');
  brandSlider('brand-opacity', 'opacity');
  $('brand-margin').addEventListener('change', (e) => setBrand({ margin: clamp(parseInt(e.target.value) || 0, 0, 2000) }));

  $('mix-ducking').addEventListener('change', e => { setMix({ ducking: e.target.checked }); toast(e.target.checked ? 'Music will duck under voice' : 'Auto-duck off', 'info', 2200); });
  $('mix-loudnorm').addEventListener('change', e => setMix({ loudnorm: e.target.checked }));
  const mixSlider = (id, key) => {
    const el = $(id);
    let gesture = false;
    el.addEventListener('pointerdown', () => { gesture = false; });
    el.addEventListener('input', () => {
      const v = parseFloat(el.value);
      if (!Number.isFinite(v)) return;
      if (!gesture) { pushHistory(); gesture = true; }
      setMix({ [key]: v }, false);
    });
    el.addEventListener('change', () => { gesture = false; });
  };
  mixSlider('mix-music', 'musicVolume');
  mixSlider('mix-voice', 'voiceVolume');

  $('btn-beats').addEventListener('click', analyseBeats);
  $('btn-beat-grid').addEventListener('click', () => { toggleBeatGrid(); renderBeatsInfo(); });
  $('btn-montage3').addEventListener('click', openMontage);
  $('btn-card3').addEventListener('click', openCardModal);
  $('btn-frame').addEventListener('click', saveFrame);
  $('btn-batch').addEventListener('click', () => openExportModal(true));
}

// ---------- voiceover recording ----------
let recorder = null, recChunks = [], recStream = null, recTimerInt = null;

async function toggleRecord() {
  const btn = $('btn-record');
  if (recorder && recorder.state === 'recording') {
    recorder.stop();
    return;
  }
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    toast('Microphone unavailable: ' + e.message, 'bad');
    return;
  }
  recChunks = [];
  const mime = (window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) ? 'audio/webm;codecs=opus' : '';
  try {
    recorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
  } catch (e) {
    if (recStream) {
      recStream.getTracks().forEach(t => t.stop());
      recStream = null;
    }
    toast('Recording not supported: ' + e.message, 'bad');
    return;
  }
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recorder.onstop = async () => {
    clearInterval(recTimerInt);
    btn.classList.remove('recording');
    btn.textContent = '🎙 Voice';
    if (recStream) recStream.getTracks().forEach(t => t.stop());
    const mt = recorder.mimeType || 'audio/webm';
    const blob = new Blob(recChunks, { type: mt });
    const buf = await blob.arrayBuffer();
    const ext = mt.includes('mp4') ? 'mp4' : 'webm';
    recorder = null;
    try {
      const p = await window.api.saveRecording(buf, ext);
      const [m] = await importMedia([p]);
      renderMediaBin();
      if (m) {
        let at = state.project.tracks.find(t => t.kind === 'audio' && t.role === 'voice' && !t.locked);
        if (!at) {
          at = state.project.tracks.find(t => t.kind === 'audio' && !t.locked);
          if (at) setTrackRole(at.id, 'voice');
        }
        if (!at) {
          at = addTrack('audio');
          setTrackRole(at.id, 'voice');
        }
        let end = 0;
        for (const c of at.clips) end = Math.max(end, clipEnd(c));
        addClipToTrack(at.id, m.id, end);
        toast(`Voiceover added to ${at.name}`, 'good');
      }
    } catch (e) {
      toast('Failed to save recording: ' + e.message, 'bad');
    }
  };
  recorder.start();
  btn.classList.add('recording');
  const t0 = Date.now();
  recTimerInt = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    btn.textContent = `● ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
  setStatus('Recording voiceover… press 🎙 again to stop');
}

// ---------- project files ----------
async function readSession() {
  try {
    return (await window.api.sessionGet()) || { recent: [], autosave: null };
  } catch (e) {
    return { recent: [], autosave: null };
  }
}

async function rememberProject() {
  if (!state.currentFile) return;
  try {
    const session = await readSession();
    const recent = [
      {
        path: state.currentFile,
        name: state.project.name,
        at: Date.now(),
        width: state.project.width,
        height: state.project.height,
        duration: timelineDuration()
      },
      ...(session.recent || []).filter(r => r.path !== state.currentFile)
    ].slice(0, 8);
    await window.api.sessionSet({ recent });
  } catch (e) { /* session bookkeeping is best-effort */ }
}

async function doSave() {
  let p = state.currentFile;
  if (!p) {
    p = await window.api.saveProjectDialog(state.project.name + '.ncproj');
    if (!p) return false;
    state.currentFile = p;
  }
  await window.api.writeProject(p, serializeProject());
  state.dirty = false;
  updateTitle();
  await rememberProject();
  await clearAutosavePointer();
  setStatus(`Project saved: ${p}`);
  return true;
}

async function doSaveAs() {
  const prevFile = state.currentFile;
  state.currentFile = null;
  const saved = await doSave();
  if (!saved) {
    state.currentFile = prevFile;
    updateTitle();
  }
  return saved;
}

async function doOpen() {
  if (state.dirty && !confirm('Unsaved changes will be lost. Continue?')) return false;
  const p = await window.api.openProjectDialog();
  if (!p) return false;
  return openProjectPath(p);
}

async function openProjectPath(p) {
  try {
    const json = await window.api.readProject(p);
    deserialize(json);
    state.currentFile = p;
    renderMediaBin();
    renderBrandPicker();
    renderStudio();
    updateTitle();
    refreshPreviewEmpty();
    await rememberProject();
    setStatus(`Project opened: ${p}`);
    return true;
  } catch (e) {
    toast('Failed to open project: ' + e.message, 'bad', 6000);
    return false;
  }
}

function doNew(preset = null) {
  if (state.dirty && !confirm('Unsaved changes will be lost. Continue?')) return;
  newProject(preset);
  clearAutosavePointer(); // a new project must never offer the old autosave back
  renderMediaBin();
  renderBrandPicker();
  renderStudio();
  renderSubs();
  updateTitle();
  refreshPreviewEmpty();
  setStatus('New project');
}

function updateTitle() {
  const nameEl = $('project-name');
  if (nameEl && nameEl.value !== state.project.name) nameEl.value = state.project.name;
  const dot = $('dirty-dot');
  if (dot) dot.classList.toggle('hidden', !state.dirty);
  document.title = (state.dirty ? '• ' : '') + state.project.name + ' - NovaCut Studio';
  updateFormatChip();
}

// ---------- autosave + recovery ----------
const AUTOSAVE_MS = 20000;
let autosaveTimer = null;

// Once the project is saved (or reset), the autosave snapshot is stale: clear
// the pointer so offerRecovery() can never offer it on a later launch and
// overwrite the newer file with an old one.
async function clearAutosavePointer() {
  try { await window.api.sessionSet({ autosave: null }); } catch (e) { /* best effort */ }
}

async function autosaveTick() {
  if (!state.dirty) return;
  if (!allClips().length) return;
  try {
    const ud = await window.api.userData();
    const p = ud + '\\autosave\\last.ncproj';
    await window.api.writeProject(p, serializeProject());
    state.lastAutosave = Date.now();
    await window.api.sessionSet({
      autosave: { path: p, at: Date.now(), name: state.project.name, project: state.currentFile || '' }
    });
  } catch (e) { /* autosave must never break editing */ }
}

async function offerRecovery() {
  const session = await readSession();
  const auto = session.autosave;
  if (!auto || !auto.at) return;
  if (auto.project && auto.project === state.currentFile) return;
  const card = document.querySelector('.welcome-card');
  if (!card) return;
  const bar = document.createElement('div');
  bar.className = 'recovery-bar';
  const text = document.createElement('div');
  text.className = 'recovery-text';
  const when = new Date(auto.at);
  text.innerHTML = '<b>Unsaved edit found</b>';
  const span = document.createElement('span');
  span.textContent = ` ${auto.name || 'Autosave'} · ${when.toLocaleString()}`;
  text.appendChild(span);
  const recover = document.createElement('button');
  recover.className = 'tbtn accent';
  recover.textContent = 'Recover it';
  const dismiss = document.createElement('button');
  dismiss.className = 'mini pill';
  dismiss.textContent = 'Dismiss';
  recover.addEventListener('click', async () => {
    try {
      const json = await window.api.readProject(auto.path);
      deserialize(json);
      state.currentFile = auto.project || null;
      renderMediaBin();
      renderBrandPicker();
      renderStudio();
      updateTitle();
      refreshPreviewEmpty();
      closeWelcome();
      toast('Recovered your unsaved edit', 'good');
    } catch (e) {
      toast('Could not recover the autosave', 'bad');
    }
  });
  dismiss.addEventListener('click', async () => {
    bar.remove();
    await window.api.sessionSet({ autosave: null });
  });
  bar.append(text, recover, dismiss);
  card.insertBefore(bar, card.querySelector('.welcome-body'));
}

// ---------- welcome screen ----------
function buildWelcomePresetCards() {
  const host = $('preset-cards');
  if (!host) return;
  host.innerHTML = '';
  for (const p of PROJECT_PRESETS) {
    const b = document.createElement('button');
    b.className = 'preset-card' + (state.project.preset === p.id ? ' active' : '');
    const emoji = document.createElement('span');
    emoji.className = 'preset-emoji';
    emoji.textContent = p.emoji;
    const copy = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = p.label;
    const aspect = document.createElement('span');
    aspect.className = 'preset-aspect';
    aspect.textContent = `${p.aspect} · ${p.width}×${p.height}`;
    const blurb = document.createElement('span');
    blurb.className = 'preset-blurb';
    blurb.textContent = p.blurb;
    copy.append(name, aspect, blurb);
    b.append(emoji, copy);
    b.addEventListener('click', async () => {
      setProjectPreset(p);
      buildWelcomePresetCards();
      closeWelcome();
      toast(`Format set to ${p.label}`, 'good');
      await doImport();
    });
    host.appendChild(b);
  }
}

async function renderRecent() {
  const host = $('recent-list');
  if (!host) return;
  host.innerHTML = '';
  const session = await readSession();
  const recent = session.recent || [];
  if (!recent.length) {
    const empty = document.createElement('div');
    empty.className = 'recent-empty';
    empty.textContent = 'No recent projects yet — your first edit will appear here.';
    host.appendChild(empty);
    return;
  }
  for (const item of recent) {
    const b = document.createElement('button');
    b.className = 'recent-item';
    const emoji = document.createElement('span');
    emoji.className = 'recent-emoji';
    emoji.textContent = '💾';
    const copy = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = item.name || item.path;
    const meta = document.createElement('span');
    const aspect = item.width && item.height ? aspectLabel(item.width, item.height) + ' · ' : '';
    meta.textContent = aspect + new Date(item.at).toLocaleDateString();
    copy.append(name, meta);
    b.append(emoji, copy);
    b.title = item.path;
    b.addEventListener('click', async () => {
      if (state.dirty && !confirm('Unsaved changes will be lost. Continue?')) return;
      const ok = await openProjectPath(item.path);
      if (ok) closeWelcome();
    });
    host.appendChild(b);
  }
}

async function openWelcome() {
  state.welcomeOpen = true;
  buildWelcomePresetCards();
  await renderRecent();
  $('welcome').classList.remove('hidden');
  if (!$('welcome').dataset.recoveryChecked) {
    $('welcome').dataset.recoveryChecked = '1';
    await offerRecovery();
  }
}
function closeWelcome() {
  state.welcomeOpen = false;
  $('welcome').classList.add('hidden');
}

function wireWelcome() {
  $('welcome-close').addEventListener('click', closeWelcome);
  $('welcome-start').addEventListener('click', async () => { closeWelcome(); await doImport(); });
  $('welcome-open').addEventListener('click', async () => { const ok = await doOpen(); if (ok) closeWelcome(); });
  $('btn-logo').addEventListener('click', openWelcome);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.welcomeOpen) closeWelcome();
  });
}

// ---------- preview empty state ----------
function refreshPreviewEmpty() {
  const has = allClips().length > 0;
  const el = $('preview-empty');
  if (el) el.classList.toggle('hidden', has);
  const tl = $('timeline-empty');
  if (tl) tl.classList.toggle('hidden', has);
}

// ---------- transport ----------
function wireTransport() {
  $('tp-play').addEventListener('click', () => preview.togglePlay());
  $('tp-start').addEventListener('click', () => preview.stop());
  $('tp-back').addEventListener('click', () => preview.stepFrame(-1));
  $('tp-fwd').addEventListener('click', () => preview.stepFrame(1));
  $('tp-end').addEventListener('click', () => preview.seek(timelineDuration()));
  $('tp-loop').addEventListener('click', () => {
    state.loop = !state.loop;
    $('tp-loop').classList.toggle('active', state.loop);
    $('tp-loop').style.background = state.loop ? 'linear-gradient(135deg,#FF5C93,#FF8FC7)' : '';
    $('tp-loop').style.color = state.loop ? '#fff' : '';
  });
  $('master-volume').addEventListener('input', e => { state.masterVolume = parseFloat(e.target.value); });
  $('btn-record').addEventListener('click', toggleRecord);
  $('zoom-select').addEventListener('change', e => { state.zoom = parseFloat(e.target.value); $('tl-zoom').value = state.zoom; redrawTimeline(); });
}

// ---------- timeline toolbar ----------
function wireTimelineTools() {
  $('tl-zoom').addEventListener('input', e => { state.zoom = parseFloat(e.target.value); redrawTimeline(); });
  $('tl-zoom-in').addEventListener('click', () => { state.zoom = Math.min(8, state.zoom * 1.3); $('tl-zoom').value = state.zoom; redrawTimeline(); });
  $('tl-zoom-out').addEventListener('click', () => { state.zoom = Math.max(0.2, state.zoom / 1.3); $('tl-zoom').value = state.zoom; redrawTimeline(); });
  $('btn-marker').addEventListener('click', addMarkerAtPlayhead);
  $('btn-close-gap').addEventListener('click', () => {
    const sel = selectedClip();
    const track = sel ? findClipTrack(sel.id) : state.project.tracks[0];
    if (closeGap(track ? track.id : null)) toast('Gap closed', 'good');
    else toast('No gap to close here', 'warn');
  });
  $('chk-beats').addEventListener('change', e => { toggleBeatGrid(e.target.checked); renderBeatsInfo(); });
}

function addMarkerAtPlayhead() {
  addMarker(state.playhead, 'marker');
  setStatus(`Marker at ${fmtTC(state.playhead, state.project.fps)}`);
  toast('Marker added', 'info', 1600);
}

// ---------- toolbar ----------
function setTool(tool) {
  state.tool = tool;
  $('tool-select').classList.toggle('active', tool === 'select');
  $('tool-razor').classList.toggle('active', tool === 'razor');
}

function wireToolbar() {
  $('btn-import').addEventListener('click', doImport);
  $('btn-import2').addEventListener('click', doImport);
  $('btn-save').addEventListener('click', doSave);
  $('btn-open').addEventListener('click', doOpen);
  $('btn-new').addEventListener('click', () => doNew());
  $('btn-export').addEventListener('click', () => openExportModal(false));
  $('btn-montage').addEventListener('click', openMontage);
  $('btn-montage2').addEventListener('click', openMontage);
  $('btn-titlecard').addEventListener('click', openCardModal);
  $('btn-card2').addEventListener('click', openCardModal);
  $('btn-help').addEventListener('click', openHelp);
  $('btn-safe').addEventListener('click', () => {
    state.safeZones = !state.safeZones;
    $('btn-safe').classList.toggle('active', state.safeZones);
    toast(state.safeZones ? 'Safe-zone guides on' : 'Safe-zone guides off', 'info', 1800);
  });
  $('btn-format').addEventListener('click', openFormatModal);

  $('tool-select').addEventListener('click', () => setTool('select'));
  $('tool-razor').addEventListener('click', () => setTool('razor'));
  $('btn-split').addEventListener('click', () => { if (splitAtPlayhead().length) setStatus('Split at playhead'); else setStatus('Nothing to split at the playhead'); });
  $('btn-delete').addEventListener('click', () => { if (deleteSelection()) setStatus('Deleted'); refreshPreviewEmpty(); });
  $('btn-undo').addEventListener('click', () => { if (!undo()) setStatus('Nothing to undo'); refreshPreviewEmpty(); });
  $('btn-redo').addEventListener('click', () => { if (!redo()) setStatus('Nothing to redo'); refreshPreviewEmpty(); });
  $('chk-snap').addEventListener('change', e => { state.snap = e.target.checked; });

  $('project-name').addEventListener('change', (e) => {
    if (setProjectName(e.target.value)) updateTitle();
    else e.target.value = state.project.name;
  });

  // close ctx menu on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#ctxmenu')) $('ctxmenu').classList.add('hidden');
  });

  // OS file drop
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer.files || [])];
    if (!files.length) return;
    const paths = files.map(f => window.api.getPathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    const subs = paths.filter(isSubtitleFile);
    const mediaPaths = paths.filter(p => !isSubtitleFile(p));
    if (mediaPaths.length) {
      setStatus(`Importing ${paths.length} file(s)…`);
      await importMedia(mediaPaths);
      renderMediaBin();
      toast(`Imported ${mediaPaths.length} file(s)`, 'good');
    }
    for (const sp of subs) {
      try {
        const text = await window.api.readProject(sp);
        importSubtitleCues(parseSubtitles(text, sp.slice(sp.lastIndexOf('.'))));
        switchTab('subs');
        renderSubs();
      } catch (err) { /* ignore a broken subtitle file */ }
    }
  });
}

// ---------- export ----------
const FMT_EXT = { mp4: 'mp4', mov: 'mov', webm: 'webm', mp3: 'mp3', wav: 'wav' };
const AUDIO_ONLY_FORMATS = new Set(['mp3', 'wav']);
let exportTargetState = new Map(); // targetId -> checked

function exportExt() { return FMT_EXT[$('exp-format').value] || 'mp4'; }

function withExt(p, ext) {
  if (!p) return p;
  const slash = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  const dot = p.lastIndexOf('.');
  const base = dot > slash ? p.slice(0, dot) : p;
  return base + '.' + ext;
}

function withSuffix(p, suffix) {
  if (!p) return p;
  const slash = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  const dot = p.lastIndexOf('.');
  if (dot > slash) return p.slice(0, dot) + suffix + p.slice(dot);
  return p + suffix;
}

function projectAspect() { return state.project.width / state.project.height; }

function renderExportTargets() {
  const host = $('exp-targets');
  if (!host) return;
  host.innerHTML = '';
  const preset = state.project.preset;
  const defaults = new Set([preset === 'landscape720' ? 'hd720' : preset]);
  if (!EXPORT_TARGETS.some(t => t.id === preset)) {
    defaults.clear();
    const closest = EXPORT_TARGETS.find(t => Math.abs(t.width / t.height - projectAspect()) < 0.02);
    if (closest) defaults.add(closest.id);
  }
  if (!exportTargetState.size) {
    for (const t of EXPORT_TARGETS) exportTargetState.set(t.id, defaults.has(t.id));
  }
  for (const t of EXPORT_TARGETS) {
    const row = document.createElement('label');
    row.className = 'target-row' + (exportTargetState.get(t.id) ? ' on' : '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!exportTargetState.get(t.id);
    cb.addEventListener('change', () => {
      exportTargetState.set(t.id, cb.checked);
      row.classList.toggle('on', cb.checked);
      updateExportSummary();
    });
    const emoji = document.createElement('span');
    emoji.textContent = t.emoji;
    const label = document.createElement('span');
    label.textContent = t.label;
    const spec = document.createElement('span');
    spec.className = 'target-spec';
    spec.textContent = `${t.width}×${t.height}`;
    row.append(cb, emoji, label, spec);
    host.appendChild(row);
  }
}

function syncExportFormatUI() {
  const audioOnly = AUDIO_ONLY_FORMATS.has($('exp-format').value);
  const resRow = $('exp-resolution').closest('.prop-row');
  if (resRow) resRow.classList.toggle('hidden', audioOnly);
  const qRow = $('exp-quality').closest('.prop-row');
  if (qRow) qRow.classList.toggle('hidden', audioOnly);
  if (audioOnly) $('exp-custom-row').classList.add('hidden');
  else $('exp-custom-row').classList.toggle('hidden', $('exp-resolution').value !== 'custom');
  const out = $('exp-output');
  if (out.dataset.path) {
    const fixed = withExt(out.dataset.path, exportExt());
    out.textContent = fixed;
    out.dataset.path = fixed;
  }
  updateExportSummary();
}

function setResolutionSelect() {
  const p = state.project;
  const key = `${p.width}x${p.height}`;
  const sel = $('exp-resolution');
  if ([...sel.options].some(o => o.value === key)) sel.value = key;
  else {
    sel.value = 'custom';
    $('exp-custom-w').value = p.width;
    $('exp-custom-h').value = p.height;
  }
  $('exp-custom-row').classList.toggle('hidden', sel.value !== 'custom');
}

function openExportModal(fromStudio = false) {
  if (isExporting()) { toast('An export is already running', 'warn'); return; }
  if (timelineDuration() <= 0) { toast('The timeline is empty — add clips first', 'warn'); return; }
  if (fromStudio) switchTab('project');
  renderExportTargets();
  setResolutionSelect();
  $('exp-loudnorm').checked = !!(state.project.mix && state.project.mix.loudnorm);
  $('exp-ducking').checked = !!(state.project.mix && state.project.mix.ducking);
  $('exp-fit').value = '';
  $('exp-batch').checked = false;
  syncExportFormatUI();
  $('export-modal').classList.remove('hidden');
  $('exp-output').textContent = 'choose…';
  $('exp-output').dataset.path = '';
  updateExportSummary();
}
function closeExportModal() { $('export-modal').classList.add('hidden'); }

function resolutionForExport() {
  const res = $('exp-resolution').value;
  if (res === 'custom') {
    return {
      width: clamp(parseInt($('exp-custom-w').value) || state.project.width, 2, 16384),
      height: clamp(parseInt($('exp-custom-h').value) || state.project.height, 2, 16384)
    };
  }
  const [w, h] = res.split('x').map(Number);
  return { width: w || state.project.width, height: h || state.project.height };
}

function fpsForExport() {
  if ($('exp-fps').value === 'source') {
    let fps = 0;
    for (const m of state.project.media) {
      if (m.hasVideo && m.fps > 0) fps = Math.max(fps, m.fps);
    }
    if (!(fps > 0)) fps = state.project.fps || 30;
    return clamp(Math.round(fps), 1, 120);
  }
  return parseFloat($('exp-fps').value) || state.project.fps || 30;
}

function updateExportSummary() {
  const el = $('exp-summary');
  if (!el) return;
  const { width, height } = resolutionForExport();
  const fmt = $('exp-format').value.toUpperCase();
  const audioOnly = AUDIO_ONLY_FORMATS.has($('exp-format').value);
  const parts = [];
  if (audioOnly) parts.push(`<b>${fmt}</b> audio only`);
  else parts.push(`<b>${width}×${height}</b> · ${fpsForExport()} fps · ${fmt}`);
  parts.push(`${$('exp-quality').value} quality`);
  if ($('exp-loudnorm').checked) parts.push('loudness −14 LUFS');
  if ($('exp-ducking').checked) parts.push('auto-ducking');
  if ($('exp-fit').value) parts.push('fit: ' + $('exp-fit').value);
  const extras = [...exportTargetState.entries()].filter(([id, on]) => on && EXPORT_TARGETS.find(t => t.id === id)).map(([id]) => EXPORT_TARGETS.find(t => t.id === id));
  if ($('exp-batch').checked && extras.length) parts.push(`+${extras.length} extra size${extras.length === 1 ? '' : 's'}`);
  el.innerHTML = parts.join(' · ');
}

function exportJobs(outPath) {
  const format = $('exp-format').value;
  const ext = FMT_EXT[format] || 'mp4';
  const quality = $('exp-quality').value;
  const fps = fpsForExport();
  const { width, height } = resolutionForExport();
  const base = {
    quality, format,
    loudnorm: $('exp-loudnorm').checked,
    ducking: $('exp-ducking').checked
  };
  const primaryFit = $('exp-fit').value || null;
  const jobs = [{ path: withExt(outPath, ext), settings: { ...base, width, height, fps, fitOverride: primaryFit } }];
  if ($('exp-batch').checked) {
    const seen = new Set([`${width}x${height}`]);
    const usedPaths = new Set([jobs[0].path]);
    for (const t of EXPORT_TARGETS) {
      if (!exportTargetState.get(t.id)) continue;
      const key = `${t.width}x${t.height}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const aspectDiffers = Math.abs((t.width / t.height) - projectAspect()) > 0.02;
      // A target whose suffix is empty (youtube) resolves to the primary render's
      // path; de-duplicate by output path so the batch never overwrites it.
      let path = withSuffix(withExt(outPath, ext), t.ext);
      if (usedPaths.has(path)) path = withSuffix(withExt(outPath, ext), '_' + t.id);
      usedPaths.add(path);
      jobs.push({
        path,
        settings: {
          ...base,
          width: t.width,
          height: t.height,
          fps: t.fps || fps,
          fitOverride: primaryFit || (aspectDiffers ? 'blur' : null)
        },
        label: t.label
      });
    }
  }
  return jobs;
}

async function startExport() {
  if (isExporting()) { toast('An export is already running', 'warn'); return; }
  const outPath = $('exp-output').dataset.path;
  if (!outPath) { toast('Choose an output file first', 'warn'); return; }
  const jobs = exportJobs(outPath);
  closeExportModal();
  const queueEl = $('exp-queue');
  if (queueEl) {
    queueEl.classList.toggle('hidden', jobs.length < 2);
    queueEl.textContent = jobs.length > 1 ? `Queued: ${jobs.length} renders (${jobs.map(j => j.settings.width + '×' + j.settings.height).join(', ')})` : '';
  }
  const done = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (jobs.length > 1) {
      setStatus(`Exporting ${i + 1}/${jobs.length} — ${job.settings.width}×${job.settings.height}`);
      const text = $('exp-text');
      if (text) text.textContent = `Render ${i + 1} of ${jobs.length}…`;
    }
    const r = await runExport(job.settings, job.path);
    if (r.canceled) { toast('Export canceled', 'warn'); return; }
    if (!r.ok) {
      toast('Export failed — check the console for ffmpeg details', 'bad', 7000);
      return;
    }
    done.push(job.path);
  }
  showExportDone(done);
  setStatus(`Export complete: ${done[0]}`);
  rememberProject();
}

function showExportDone(paths) {
  const list = $('exp-done-list');
  if (list) {
    list.innerHTML = '';
    for (const p of paths) {
      const row = document.createElement('div');
      row.textContent = p;
      list.appendChild(row);
    }
  }
  const text = $('exp-done-text');
  if (text) text.textContent = paths.length > 1 ? `${paths.length} videos are ready to post!` : 'Your video is ready to post!';
  $('export-done').dataset.path = paths[0] || '';
  $('export-done').classList.remove('hidden');
  confetti($('export-done'));
  toast('Export complete 🎉', 'good', 4000);
}

function confetti(host) {
  if (!host) return;
  for (let i = 0; i < 26; i++) {
    const s = document.createElement('i');
    s.className = 'confetti';
    s.style.left = (10 + Math.random() * 80) + '%';
    s.style.background = ['#FF8FC7', '#CDB4FF', '#9FE8D2', '#FFE9A8', '#A9D4FF'][i % 5];
    s.style.animationDelay = (Math.random() * 0.5).toFixed(2) + 's';
    s.style.animationDuration = (1.6 + Math.random() * 1.2).toFixed(2) + 's';
    s.style.transform = `rotate(${Math.random() * 360}deg)`;
    host.appendChild(s);
    setTimeout(() => s.remove(), 3200);
  }
}

function wireExport() {
  $('exp-format').addEventListener('change', syncExportFormatUI);
  $('exp-resolution').addEventListener('change', () => {
    $('exp-custom-row').classList.toggle('hidden', $('exp-resolution').value !== 'custom');
    updateExportSummary();
  });
  $('exp-fps').addEventListener('change', updateExportSummary);
  $('exp-quality').addEventListener('change', updateExportSummary);
  $('exp-loudnorm').addEventListener('change', updateExportSummary);
  $('exp-ducking').addEventListener('change', updateExportSummary);
  $('exp-fit').addEventListener('change', updateExportSummary);
  $('exp-batch').addEventListener('change', () => {
    if ($('exp-batch').checked) renderExportTargets();
    updateExportSummary();
  });
  $('exp-choose').addEventListener('click', async () => {
    const p = await window.api.exportDialog('output.' + exportExt());
    if (p) {
      $('exp-output').textContent = p;
      $('exp-output').dataset.path = p;
    }
  });
  $('exp-cancel').addEventListener('click', closeExportModal);
  $('exp-close').addEventListener('click', closeExportModal);
  $('exp-go').addEventListener('click', startExport);
  $('exp-stop').addEventListener('click', async () => { await window.api.cancelExport(); });
  $('exp-done-close').addEventListener('click', () => $('export-done').classList.add('hidden'));
  $('exp-done-reveal').addEventListener('click', async () => {
    const p = $('export-done').dataset.path;
    if (p && window.api.reveal) await window.api.reveal(p);
  });
}

// ---------- save frame / thumbnail ----------
async function saveFrame() {
  if (timelineDuration() <= 0) { toast('Nothing to export yet', 'warn'); return; }
  const name = (state.project.name || 'thumbnail').replace(/[\\/:*?"<>|]+/g, '-') + '-thumb.png';
  const p = await window.api.saveFrameDialog(name);
  if (!p) return;
  const type = /\.jpe?g$/i.test(p) ? 'image/jpeg' : 'image/png';
  // frameDataUrl renders the live canvas, so guides would be baked into the
  // saved file — hide them for the synchronous render, then restore.
  const prevSafe = state.safeZones;
  let data;
  try {
    state.safeZones = false;
    data = preview.frameDataUrl(type, 0.92);
  } finally {
    state.safeZones = prevSafe;
  }
  if (!data) { toast('Could not render the frame', 'bad'); return; }
  try {
    await window.api.writeFrame(p, data);
    toast('Frame saved: ' + p, 'good', 4200);
    setStatus('Frame saved');
  } catch (e) {
    toast('Failed to save the frame: ' + e.message, 'bad');
  }
}

// ---------- auto montage ----------
let montageSelection = new Set();

function openMontage() {
  const media = state.project.media.filter(m => m.kind !== 'audio');
  if (!media.length) { toast('Import some video or photos first', 'warn'); return; }
  montageSelection = new Set(media.map(m => m.id));
  renderMontageList();
  const music = state.project.media.filter(m => m.kind === 'audio');
  const sel = $('mg-music');
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '— no music —';
  sel.appendChild(none);
  for (const m of music) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.name;
    sel.appendChild(o);
  }
  const first = music.find(m => m.id === state.beatSource) || music[0];
  if (first) sel.value = first.id;
  const hasBeats = !!getBeatTimes().length;
  $('mg-beat').disabled = !hasBeats;
  $('mg-beat').checked = hasBeats;
  $('mg-add-music').checked = !!first;
  updateMontageSummary();
  $('montage-modal').classList.remove('hidden');
}

function getBeatTimes() {
  if (state.beats && Array.isArray(state.beats.beats) && state.beats.beats.length) return state.beats.beats;
  if (state.project.beats && Array.isArray(state.project.beats.times)) return state.project.beats.times;
  return [];
}

function renderMontageList() {
  const host = $('mg-list');
  if (!host) return;
  host.innerHTML = '';
  const media = state.project.media.filter(m => m.kind !== 'audio');
  for (const m of media) {
    const row = document.createElement('label');
    row.className = 'mg-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = montageSelection.has(m.id);
    cb.addEventListener('change', () => {
      if (cb.checked) montageSelection.add(m.id);
      else montageSelection.delete(m.id);
      updateMontageSummary();
    });
    if (m.thumbUrl) {
      const img = document.createElement('img');
      img.src = withToken(m.thumbUrl);
      img.alt = '';
      row.appendChild(img);
    }
    const name = document.createElement('span');
    name.textContent = m.name;
    const kind = document.createElement('span');
    kind.className = 'mg-kind';
    kind.textContent = m.kind === 'image' ? 'photo' : fmtDur(m.duration);
    row.append(cb, name, kind);
    host.appendChild(row);
  }
}

function montageItems() {
  return state.project.media
    .filter(m => montageSelection.has(m.id) && m.kind !== 'audio')
    .map(m => ({ mediaId: m.id, kind: m.kind, duration: m.duration, name: m.name }));
}

function updateMontageSummary() {
  const items = montageItems();
  const shot = parseFloat($('mg-shot').value) || 2;
  const el = $('mg-shot-val');
  if (el) el.textContent = shot.toFixed(1) + 's';
  const beats = getBeatTimes();
  const musicId = $('mg-music').value;
  const music = musicId ? getMedia(musicId) : null;
  const useBeats = $('mg-beat').checked && beats.length > 1;
  const musicDur = music ? music.duration : 0;
  const plan = planMontage({
    items,
    shotSeconds: shot,
    beats: useBeats ? beats : [],
    beatSync: useBeats,
    transition: $('mg-transition').value,
    transitionDuration: parseFloat($('mg-trans-dur').value) || 0.35,
    duration: musicDur > 0 ? musicDur : null
  });
  const summary = $('mg-summary');
  if (!summary) return;
  // build with DOM nodes: music.name is file content, never markup
  summary.textContent = '';
  if (!items.length) {
    summary.textContent = 'Pick at least one clip to build a montage.';
    return;
  }
  const appendBit = (node) => {
    if (summary.childNodes.length) summary.appendChild(document.createTextNode(' · '));
    summary.appendChild(node);
  };
  const boldBit = (text) => {
    const b = document.createElement('b');
    b.textContent = text;
    return b;
  };
  appendBit(boldBit(`${plan.shots} shot${plan.shots === 1 ? '' : 's'}`));
  appendBit(boldBit(`${fmtDur(plan.total)} long`));
  if (useBeats) appendBit(document.createTextNode('beat-synced'));
  if (music) appendBit(document.createTextNode(`music: ${music.name}`));
}

function wireMontage() {
  $('mg-close').addEventListener('click', () => $('montage-modal').classList.add('hidden'));
  $('mg-cancel').addEventListener('click', () => $('montage-modal').classList.add('hidden'));
  $('mg-all').addEventListener('click', () => { montageSelection = new Set(state.project.media.filter(m => m.kind !== 'audio').map(m => m.id)); renderMontageList(); updateMontageSummary(); });
  $('mg-none').addEventListener('click', () => { montageSelection = new Set(); renderMontageList(); updateMontageSummary(); });
  $('mg-invert').addEventListener('click', () => {
    const all = state.project.media.filter(m => m.kind !== 'audio').map(m => m.id);
    montageSelection = new Set(all.filter(id => !montageSelection.has(id)));
    renderMontageList();
    updateMontageSummary();
  });
  $('mg-shot').addEventListener('input', updateMontageSummary);
  $('mg-transition').addEventListener('change', updateMontageSummary);
  $('mg-trans-dur').addEventListener('change', updateMontageSummary);
  $('mg-beat').addEventListener('change', updateMontageSummary);
  $('mg-music').addEventListener('change', updateMontageSummary);
  $('mg-add-music').addEventListener('change', updateMontageSummary);
  $('mg-go').addEventListener('click', buildMontage);
}

function buildMontage() {
  const items = montageItems();
  if (!items.length) { toast('Pick at least one clip', 'warn'); return; }
  const beats = getBeatTimes();
  const useBeats = $('mg-beat').checked && beats.length > 1;
  const musicId = $('mg-music').value;
  const music = musicId ? getMedia(musicId) : null;
  const shot = parseFloat($('mg-shot').value) || 2;
  const musicDur = music ? music.duration : 0;
  const plan = planMontage({
    items,
    shotSeconds: shot,
    beats: useBeats ? beats : [],
    beatSync: useBeats,
    transition: $('mg-transition').value,
    transitionDuration: parseFloat($('mg-trans-dur').value) || 0.35,
    duration: musicDur > 0 ? musicDur : null
  });
  if (!plan.clips.length) { toast('Could not plan a montage from those clips', 'warn'); return; }

  const track = addTrack('video');
  track.name = 'Promo montage';
  emit('change');
  const created = applyMontage(track.id, plan);
  if (!created) { toast('Could not add the montage clips', 'bad'); return; }

  // drop the music bed underneath if requested
  if (music && $('mg-add-music').checked) {
    let audioTrack = state.project.tracks.find(t => t.kind === 'audio' && (t.role || 'music') === 'music' && !t.locked);
    if (!audioTrack) { audioTrack = addTrack('audio'); }
    const existing = audioTrack.clips.find(c => c.mediaId === music.id && c.start < 0.05);
    if (!existing) {
      const clip = addClipToTrack(audioTrack.id, music.id, 0);
      if (clip) {
        clip.duration = Math.min(music.duration, Math.max(plan.total, shot));
        reconcileTrack(audioTrack);
        emit('change');
      }
    }
    if (!state.project.mix.ducking && state.project.tracks.some(t => t.kind === 'audio' && t.role === 'voice')) {
      setMix({ ducking: true });
    }
  }
  $('montage-modal').classList.add('hidden');
  zoomFit();
  refreshPreviewEmpty();
  toast(`Montage ready — ${plan.shots} shots, ${fmtDur(plan.total)}`, 'good', 4200);
  setStatus('Promo montage built');
}

// ---------- title card ----------
let cardStyleId = CARD_STYLES[0].id;
let cardPreviewTimer = null;

function renderCardStyles() {
  const host = $('cd-styles');
  if (!host) return;
  host.innerHTML = '';
  for (const st of CARD_STYLES) {
    const b = document.createElement('button');
    b.className = 'style-chip' + (cardStyleId === st.id ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'style-swatch';
    for (const c of [st.from, st.to]) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const label = document.createElement('span');
    label.textContent = st.label;
    b.append(sw, label);
    b.addEventListener('click', () => { cardStyleId = st.id; renderCardStyles(); scheduleCardPreview(); });
    host.appendChild(b);
  }
}

function renderCardTemplates() {
  const sel = $('cd-template');
  if (!sel) return;
  sel.innerHTML = '';
  const custom = document.createElement('option');
  custom.value = '';
  custom.textContent = 'Custom text';
  sel.appendChild(custom);
  for (const t of CARD_TEMPLATES) {
    const o = document.createElement('option');
    o.value = t.id;
    o.textContent = `${t.label} — “${t.title}”`;
    sel.appendChild(o);
  }
}

function cardDims() {
  const p = state.project;
  const max = 1080;
  const ratio = p.width / p.height;
  if (ratio >= 1) return { width: max, height: Math.round(max / ratio) };
  return { width: Math.round(max * ratio), height: max };
}

function scheduleCardPreview() {
  if (cardPreviewTimer) clearTimeout(cardPreviewTimer);
  cardPreviewTimer = setTimeout(drawCardPreview, 120);
}

function drawCardPreview() {
  const cv = $('cd-preview');
  if (!cv) return;
  const p = state.project;
  const ratio = p.width / p.height;
  const box = 300;
  const w = ratio >= 1 ? box : Math.round(box * ratio);
  const h = ratio >= 1 ? Math.round(box / ratio) : box;
  cv.width = w;
  cv.height = h;
  const dims = cardDims();
  const dataUrl = drawCard({
    title: $('cd-title').value || 'wait for it…',
    subtitle: $('cd-subtitle').value,
    styleId: cardStyleId,
    width: dims.width,
    height: dims.height
  });
  const img = new Image();
  img.onload = () => {
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
  };
  img.src = dataUrl;
}

function openCardModal() {
  renderCardTemplates();
  renderCardStyles();
  const t = CARD_TEMPLATES[0];
  $('cd-title').value = t.title;
  $('cd-subtitle').value = t.subtitle;
  $('cd-template').value = t.id;
  $('cd-length').value = 3;
  $('cd-insert').checked = true;
  drawCardPreview();
  $('card-modal').classList.remove('hidden');
}

async function createCard() {
  const title = $('cd-title').value.trim();
  if (!title) { toast('Give the card a title first', 'warn'); return; }
  const dims = cardDims();
  const dataUrl = drawCard({
    title,
    subtitle: $('cd-subtitle').value,
    styleId: cardStyleId,
    width: dims.width,
    height: dims.height
  });
  try {
    const p = await window.api.saveCard(dataUrl, cardFileName(title));
    const [media] = await importMedia([p]);
    renderMediaBin();
    if (!media) throw new Error('could not import the card');
    if ($('cd-insert').checked) {
      const clip = insertCard(media.id, state.playhead, parseFloat($('cd-length').value) || 3, { fadeIn: 0.25, fadeOut: 0.25 });
      if (!clip) toast('Card added to the media bin (no free video track)', 'warn', 4200);
      else {
        toast('Title card added to the timeline', 'good');
        setStatus('Title card inserted');
        refreshPreviewEmpty();
      }
    } else {
      toast('Card saved to the media bin', 'good');
    }
    $('card-modal').classList.add('hidden');
    switchTab('media');
  } catch (e) {
    toast('Could not create the card: ' + e.message, 'bad', 5000);
  }
}

function wireCard() {
  $('cd-close').addEventListener('click', () => $('card-modal').classList.add('hidden'));
  $('cd-cancel').addEventListener('click', () => $('card-modal').classList.add('hidden'));
  $('cd-go').addEventListener('click', createCard);
  $('cd-title').addEventListener('input', scheduleCardPreview);
  $('cd-subtitle').addEventListener('input', scheduleCardPreview);
  $('cd-template').addEventListener('change', (e) => {
    const t = CARD_TEMPLATES.find(x => x.id === e.target.value);
    if (t) {
      $('cd-title').value = t.title;
      $('cd-subtitle').value = t.subtitle;
    }
    scheduleCardPreview();
  });
}

// ---------- format picker ----------
function openFormatModal() {
  const host = $('format-grid');
  host.innerHTML = '';
  for (const p of PROJECT_PRESETS) {
    const b = document.createElement('button');
    b.className = 'preset-card' + (state.project.preset === p.id ? ' active' : '');
    const emoji = document.createElement('span');
    emoji.className = 'preset-emoji';
    emoji.textContent = p.emoji;
    const copy = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = p.label;
    const aspect = document.createElement('span');
    aspect.className = 'preset-aspect';
    aspect.textContent = `${p.aspect} · ${p.width}×${p.height}`;
    const blurb = document.createElement('span');
    blurb.className = 'preset-blurb';
    blurb.textContent = p.blurb;
    copy.append(name, aspect, blurb);
    b.append(emoji, copy);
    b.addEventListener('click', () => {
      setProjectPreset(p);
      $('format-modal').classList.add('hidden');
      renderStudio();
      updateFormatChip();
      toast(`Format: ${p.label} (${p.aspect})`, 'good');
    });
    host.appendChild(b);
  }
  $('format-modal').classList.remove('hidden');
}

function wireFormatModal() {
  $('fmt-close').addEventListener('click', () => $('format-modal').classList.add('hidden'));
  $('fmt-cancel').addEventListener('click', () => $('format-modal').classList.add('hidden'));
}

// ---------- help ----------
function openHelp() {
  const host = $('help-body');
  if (!host) return;
  const groups = [
    ['Playback', [
      ['Play / pause', 'Space'],
      ['Rewind 1s / pause / play', 'J · K · L'],
      ['Step one frame', '← →'],
      ['Step 10 frames', 'Shift + ← →'],
      ['Jump to start / end', 'Home · End'],
      ['Loop playback', '🔁 in the transport bar']
    ]],
    ['Editing', [
      ['Import media', 'Ctrl + I'],
      ['Split at playhead', 'Ctrl + K'],
      ['Razor tool / select tool', 'R · V'],
      ['Delete selection', 'Del'],
      ['Ripple delete (close the hole)', 'Right-click a clip'],
      ['Undo / redo', 'Ctrl + Z / Ctrl + Y'],
      ['Add a marker', 'M or 📍 Marker'],
      ['Cycle clip fit mode', 'F'],
      ['Select all clips', 'Ctrl + A'],
      ['Zoom timeline', 'Ctrl + wheel'],
      ['Zoom to fit', 'Ctrl + 0']
    ]],
    ['Creator tools', [
      ['Title card generator', 'Ctrl + T'],
      ['Auto montage', 'Ctrl + M'],
      ['Save frame / thumbnail', 'Ctrl + Shift + E'],
      ['Safe-zone guides', 'Ctrl + Shift + G'],
      ['Export', 'Ctrl + E'],
      ['Shortcuts & tips', 'F1']
    ]],
    ['Projects', [
      ['New project', 'Ctrl + N'],
      ['Open project', 'Ctrl + O'],
      ['Save / save as', 'Ctrl + S / Ctrl + Shift + S'],
      ['Start screen', 'Click the logo']
    ]]
  ];
  host.innerHTML = '';
  for (const [title, rows] of groups) {
    const g = document.createElement('div');
    g.className = 'help-group';
    const h = document.createElement('h4');
    h.textContent = title;
    g.appendChild(h);
    for (const [label, keys] of rows) {
      const row = document.createElement('div');
      row.className = 'help-row';
      const l = document.createElement('span');
      l.textContent = label;
      const k = document.createElement('kbd');
      k.textContent = keys;
      row.append(l, k);
      g.appendChild(row);
    }
    host.appendChild(g);
  }
  const tip = document.createElement('div');
  tip.className = 'help-tip';
  const img = document.createElement('img');
  img.src = 'assets/mascot-tip.png';
  img.alt = '';
  const text = document.createElement('div');
  text.innerHTML = '<b>Creator tip:</b> keep captions inside the safe zone, set the format first (9:16 for Reels/Shorts), and use <b>Fit → Blur fill</b> when landscape clips meet a vertical frame.';
  tip.append(img, text);
  host.appendChild(tip);
  $('help-modal').classList.remove('hidden');
}

function wireHelp() {
  $('help-close').addEventListener('click', () => $('help-modal').classList.add('hidden'));
}

// ---------- keyboard ----------
function isTyping(e) {
  const tag = (e.target.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
}

function wireKeys() {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('help-modal').classList.add('hidden');
      $('export-modal').classList.add('hidden');
      $('montage-modal').classList.add('hidden');
      $('card-modal').classList.add('hidden');
      $('format-modal').classList.add('hidden');
      $('export-done').classList.add('hidden');
      $('ctxmenu').classList.add('hidden');
      return;
    }
    if (isTyping(e)) return;
    const mod = e.ctrlKey || e.metaKey;

    if (e.key === 'F1' || (e.key === '?' && !mod)) { e.preventDefault(); openHelp(); return; }

    if (mod) {
      const key = e.key.toLowerCase();
      if (key === 'z') { e.preventDefault(); if (!undo()) setStatus('Nothing to undo'); return; }
      if (key === 'y') { e.preventDefault(); if (!redo()) setStatus('Nothing to redo'); return; }
      if (key === 's') { e.preventDefault(); if (e.shiftKey) doSaveAs(); else doSave(); return; }
      if (key === 'o') { e.preventDefault(); doOpen(); return; }
      if (key === 'i') { e.preventDefault(); doImport(); return; }
      if (key === 'e') { e.preventDefault(); if (e.shiftKey) saveFrame(); else openExportModal(false); return; }
      if (key === 'k') { e.preventDefault(); if (splitAtPlayhead().length) setStatus('Split at playhead'); return; }
      if (key === 'n') { e.preventDefault(); doNew(); return; }
      if (key === 'm') { e.preventDefault(); openMontage(); return; }
      if (key === 't') { e.preventDefault(); openCardModal(); return; }
      if (key === 'g' && e.shiftKey) { e.preventDefault(); $('btn-safe').click(); return; }
      if (key === 'a') {
        e.preventDefault();
        // selectClip(id, true) toggles, so clear first or an existing selection
        // would be inverted instead of extended (matches the context-menu action).
        clearSelection();
        for (const t of state.project.tracks) for (const c of t.clips) selectClip(c.id, true);
        return;
      }
      if (key === '0') { e.preventDefault(); zoomFit(); return; }
      return;
    }

    switch (e.key) {
      case ' ': e.preventDefault(); preview.togglePlay(); return;
      case 'Delete': case 'Backspace': e.preventDefault(); if (deleteSelection()) { setStatus('Deleted'); refreshPreviewEmpty(); } return;
      case 'ArrowLeft': e.preventDefault(); preview.stepFrame(e.shiftKey ? -10 : -1); return;
      case 'ArrowRight': e.preventDefault(); preview.stepFrame(e.shiftKey ? 10 : 1); return;
      case 'Home': e.preventDefault(); preview.stop(); return;
      case 'End': e.preventDefault(); preview.seek(timelineDuration()); return;
      case 'v': case 'V': setTool('select'); return;
      case 'r': case 'R': setTool('razor'); return;
      case 'j': case 'J': preview.seek(Math.max(0, state.playhead - 1)); return;
      case 'k': case 'K': preview.pause(); return;
      case 'l': case 'L': preview.play(); return;
      case 'm': case 'M': addMarkerAtPlayhead(); return;
      case 'f': case 'F': cycleFit(); return;
    }
  });
}

function cycleFit() {
  const clips = state.selection.size ? [...state.selection].map(getClip).filter(Boolean) : [];
  if (!clips.length) { toast('Select a clip to change its fit mode', 'warn', 2000); return; }
  const order = FIT_MODES.map(f => f.id);
  // setClipFit() pushes history itself — no outer pushHistory, or the first
  // Ctrl+Z would undo an identical snapshot (a no-op step).
  for (const c of clips) {
    const idx = order.indexOf(c.fit || 'contain');
    const next = order[(idx + 1) % order.length];
    setClipFit(c.id, next);
  }
  const first = clips[0];
  toast(`Fit: ${FIT_MODES.find(f => f.id === first.fit)?.label || first.fit}`, 'info', 1800);
}

// ---------- menu events from the main process ----------
function wireMenus() {
  const map = {
    'menu:import': doImport,
    'menu:new': () => doNew(),
    'menu:openProject': doOpen,
    'menu:saveProject': doSave,
    'menu:saveProjectAs': doSaveAs,
    'menu:export': () => openExportModal(false),
    'menu:undo': () => undo(),
    'menu:redo': () => redo(),
    'menu:split': () => splitAtPlayhead(),
    'menu:delete': () => deleteSelection(),
    'menu:playPause': () => preview.togglePlay(),
    'menu:goStart': () => preview.stop(),
    'menu:goEnd': () => preview.seek(timelineDuration()),
    'menu:stepBack': () => preview.stepFrame(-1),
    'menu:stepFwd': () => preview.stepFrame(1),
    'menu:titleCard': openCardModal,
    'menu:montage': openMontage,
    'menu:marker': addMarkerAtPlayhead,
    'menu:brand': () => { switchTab('project'); toast('Brand watermark settings are in the Studio tab', 'info', 2600); },
    'menu:safeZones': () => $('btn-safe').click(),
    'menu:welcome': openWelcome,
    'menu:help': openHelp,
    'menu:frame': saveFrame
  };
  for (const [channel, fn] of Object.entries(map)) {
    try { window.api.onMenu(channel, () => { fn(); }); } catch (e) { /* ignore unknown channels */ }
  }
}

// ---------- time display ----------
function wireTime() {
  const cur = $('time-current'), tot = $('time-total');
  const update = () => {
    if (cur) cur.textContent = fmtTC(state.playhead, state.project.fps);
    if (tot) tot.textContent = fmtTC(timelineDuration(), state.project.fps);
  };
  on('playhead', update);
  on('change', update);
  update();
}

// ---------- boot ----------
async function boot() {
  newProject();
  await loadMediaToken(); // every /__media/ URL needs the per-launch token

  // OFL fonts are copied out of app.asar so ffmpeg can read them for drawtext
  try {
    if (window.api && typeof window.api.fontDir === 'function') {
      const dir = await window.api.fontDir();
      if (dir) setFontDir(dir);
    }
  } catch (e) { /* fall back to Arial */ }

  await preview.initPreview();
  initTimeline();
  initProps();
  wireToolbar();
  wireTransport();
  wireTimelineTools();
  wireSubsUI();
  wireStudio();
  wireExport();
  wireMontage();
  wireCard();
  wireFormatModal();
  wireHelp();
  wireWelcome();
  wireKeys();
  wireMenus();
  wireTime();

  renderMediaBin();
  renderStudio();
  renderSubs();
  renderBrandPicker();
  refreshPreviewEmpty();
  updateTitle();

  on('media', () => { renderMediaBin(); renderBrandPicker(); });
  on('change', () => { updateTitle(); refreshPreviewEmpty(); if (subsTab === 'subs') renderSubs(); if (subsTab === 'project') renderStudio(); });
  on('selection', () => refreshPreviewEmpty());
  on('preset', () => { updateFormatChip(); renderStudio(); });
  on('beats', () => { renderBeatsInfo(); renderStudio(); });
  on('playhead', updateActiveCueHighlight);

  try {
    const v = await window.api.version();
    $('status-version').textContent = `NovaCut Studio v${v}`;
  } catch (e) {}

  // autosave every 20s while there is unsaved work
  autosaveTimer = setInterval(autosaveTick, AUTOSAVE_MS);
  window.addEventListener('beforeunload', () => { autosaveTick(); });

  await openWelcome();
  setStatus('Ready — import media (Ctrl+I) to begin ✨');

  // debug/automation hooks: only when the page is opened with ?dev=1
  const devParam = new URLSearchParams(location.search).get('dev') === '1';
  if (devParam) window.__NC_DEV__ = true;
  if (window.__NC_DEV__ === true) {
    window.__novacut = {
      state,
      newProject, importMedia, addClipToTrack, addTrack, splitAtPlayhead,
      deleteSelection, setPlayhead, timelineDuration, serialize: serializeProject, deserialize,
      selectClip, clearSelection, getMedia, getTrack, findClipTrack, clipsSorted, getClip,
      setTransition, setClipProp, reconcileTrack, preview, runExport, isExporting,
      renderMediaBin, renderStudio, renderSubs, switchTab,
      addSubtitleCue, importSubtitleCues, updateSubtitleCue, removeSubtitleCue, setSubtitleStyle,
      setProjectPreset, setProjectFormat, setBrand, setMix, setClipFit, setBeats, toggleBeatGrid,
      applyMontage, insertCard, openMontage, openCardModal, openExportModal, openWelcome,
      closeWelcome, saveFrame, analyseBeats, addMarkerAtPlayhead, drawCard
    };
  }
}

boot();
