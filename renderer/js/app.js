// app.js - bootstrap and wiring
import {
  state, on, emit, newProject, getMedia, addTrack,
  undo, redo, serialize, deserialize, timelineDuration, setPlayhead,
  splitAtPlayhead, deleteSelection, selectedClip, selectClip, clearSelection,
  addClipToTrack, compatible, getTrack, clipsSorted, setTransition, setClipProp,
  findClipTrack, reconcileTrack, removeMedia, clipEnd, addMediaInfo,
  addSubtitleCue, importSubtitleCues, updateSubtitleCue, removeSubtitleCue, setSubtitleStyle
} from './store.js';
import { parseSubtitles, isSubtitleFile } from './subtitles.js';

// ---------- media import (GUI bridge: probe + thumbnails) ----------
async function generateThumb(m) {
  try {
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
  const added = [];
  for (const p of paths) {
    if (state.project.media.some(m => m.path === p)) continue;
    try {
      const info = await window.api.probe(p);
      const m = addMediaInfo(info);
      added.push(m);
      generateThumb(m);
    } catch (e) {
      console.error('probe failed', p, e);
    }
  }
  if (added.length) emit('media');
  return added;
}
import * as preview from './preview.js';
import { initTimeline, renderCtxMenu } from './timeline.js';
import { initProps } from './props.js';
import { runExport, isExporting } from './exporter.js';
import { fmtTC, fmtDur } from './util.js';

const $ = (id) => document.getElementById(id);

// ---------- media bin ----------
function renderMediaBin() {
  const list = $('media-list');
  const empty = $('media-empty');
  list.innerHTML = '';
  const media = state.project.media;
  empty.classList.toggle('hidden', media.length > 0 || subsTab !== 'media');
  for (const m of media) {
    const item = document.createElement('div');
    item.className = 'media-item';
    item.draggable = true;
    item.title = `${m.name}\n${m.path}\nDrag to timeline, double-click to add at playhead`;
    const thumb = document.createElement('div');
    if (m.thumbUrl) {
      const img = document.createElement('img');
      img.className = 'media-thumb';
      img.src = m.thumbUrl;
      thumb.replaceWith(img);
      item.appendChild(img);
    } else {
      thumb.className = 'media-thumb icon';
      thumb.textContent = m.kind === 'video' ? '🎬' : m.kind === 'audio' ? '🎵' : '🖼';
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
    meta.appendChild(name);
    meta.appendChild(dur);
    item.appendChild(meta);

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
        { label: 'Remove from Library', danger: true, fn: () => { removeMedia(m.id); renderMediaBin(); setStatus(`Removed "${m.name}" from library`); } }
      ];
      renderCtxMenu(document.getElementById('ctxmenu'), e.clientX, e.clientY, items);
    });
    list.appendChild(item);
  }
}

function addMediaAtPlayhead(m) {
  // find first compatible track, prefer video track for video/image
  let track = state.project.tracks.find(t => t.kind === (m.kind === 'audio' ? 'audio' : 'video') && compatible(t, m) && !t.locked);
  if (!track) track = state.project.tracks.find(t => compatible(t, m) && !t.locked);
  if (!track) { setStatus('No compatible track available'); return; }
  addClipToTrack(track.id, m.id, state.playhead);
  setStatus(`Added "${m.name}" to ${track.name}`);
}

function addMediaAtEnd(m) {
  let track = state.project.tracks.find(t => t.kind === (m.kind === 'audio' ? 'audio' : 'video') && compatible(t, m) && !t.locked);
  if (!track) track = state.project.tracks.find(t => compatible(t, m) && !t.locked);
  if (!track) { setStatus('No compatible track available'); return; }
  let end = 0;
  for (const c of track.clips) end = Math.max(end, clipEnd(c));
  addClipToTrack(track.id, m.id, end);
  setStatus(`Added "${m.name}" at end of ${track.name}`);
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
    setStatus(`Imported ${added.length} file(s)`);
  }
  for (const sp of subPaths) {
    try {
      const text = await window.api.readProject(sp);
      const ext = sp.slice(sp.lastIndexOf('.'));
      const cues = parseSubtitles(text, ext);
      importSubtitleCues(cues);
      setStatus(`Imported ${cues.length} subtitle cues from ${sp.split('\\').pop()}`);
    } catch (e) {
      setStatus('Failed to read subtitles: ' + e.message);
    }
  }
}

// ---------- subtitles UI ----------
let subsTab = 'media';

function switchTab(tab) {
  subsTab = tab;
  $('tab-media').classList.toggle('active', tab === 'media');
  $('tab-subs').classList.toggle('active', tab === 'subs');
  $('media-list').classList.toggle('hidden', tab !== 'media');
  $('media-empty').classList.toggle('hidden', tab !== 'media' || state.project.media.length > 0);
  $('subs-view').classList.toggle('hidden', tab !== 'subs');
  if (tab === 'subs') renderSubs();
}

function renderSubs() {
  const list = $('subs-list');
  list.innerHTML = '';
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  for (const cue of cues) {
    const row = document.createElement('div');
    row.className = 'sub-cue';
    const times = document.createElement('div');
    times.className = 'sub-times';
    const si = document.createElement('input');
    si.type = 'number'; si.step = '0.1'; si.min = '0'; si.value = Math.round(cue.start * 100) / 100; si.title = 'Start (seconds)';
    const arrow = document.createElement('span');
    arrow.textContent = '→'; arrow.style.color = '#6b6e78';
    const ei = document.createElement('input');
    ei.type = 'number'; ei.step = '0.1'; ei.min = '0'; ei.value = Math.round(cue.end * 100) / 100; ei.title = 'End (seconds)';
    const del = document.createElement('button');
    del.className = 'mini sub-del'; del.textContent = '✕'; del.title = 'Delete cue';
    si.addEventListener('change', () => updateSubtitleCue(cue.id, { start: Math.max(0, parseFloat(si.value) || 0) }));
    ei.addEventListener('change', () => updateSubtitleCue(cue.id, { end: Math.max(0.1, parseFloat(ei.value) || 0.1) }));
    del.addEventListener('click', () => { removeSubtitleCue(cue.id); renderSubs(); });
    times.append(si, arrow, ei, del);
    const ta = document.createElement('textarea');
    ta.rows = 2; ta.value = cue.text; ta.placeholder = 'Subtitle text…';
    ta.addEventListener('change', () => updateSubtitleCue(cue.id, { text: ta.value }));
    row.append(times, ta);
    list.appendChild(row);
  }
  const st = state.project.subtitleStyle;
  $('sub-on').checked = st.on !== false;
  $('sub-size').value = st.size;
  $('sub-color').value = st.color;
  $('sub-bottom').value = st.bottom;
}

function wireSubsUI() {
  $('tab-media').addEventListener('click', () => switchTab('media'));
  $('tab-subs').addEventListener('click', () => switchTab('subs'));
  $('btn-subs-add').addEventListener('click', () => {
    addSubtitleCue({ start: state.playhead, end: state.playhead + 3, text: 'New subtitle' });
    renderSubs();
    setStatus('Cue added at playhead');
  });
  $('sub-on').addEventListener('change', e => setSubtitleStyle({ on: e.target.checked }));
  $('sub-size').addEventListener('change', e => setSubtitleStyle({ size: Math.max(8, parseInt(e.target.value) || 48) }));
  $('sub-color').addEventListener('input', e => setSubtitleStyle({ color: e.target.value }));
  $('sub-bottom').addEventListener('change', e => setSubtitleStyle({ bottom: Math.max(0, parseInt(e.target.value) || 60) }));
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
    setStatus('Microphone unavailable: ' + e.message);
    return;
  }
  recChunks = [];
  const mime = (window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) ? 'audio/webm;codecs=opus' : '';
  try {
    recorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
  } catch (e) {
    setStatus('Recording not supported: ' + e.message);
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
        const at = state.project.tracks.find(t => t.kind === 'audio' && !t.locked) || state.project.tracks[1];
        let end = 0;
        for (const c of at.clips) end = Math.max(end, clipEnd(c));
        addClipToTrack(at.id, m.id, end);
        setStatus(`Voiceover recorded — "${m.name}" added to ${at.name}`);
      }
    } catch (e) {
      setStatus('Failed to save recording: ' + e.message);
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

// ---------- project ----------
async function doSave() {
  let p = state.currentFile;
  if (!p) {
    p = await window.api.saveProjectDialog(state.project.name + '.ncproj');
    if (!p) return false;
    state.currentFile = p;
  }
  await window.api.writeProject(p, serialize());
  state.dirty = false;
  updateTitle();
  setStatus(`Project saved: ${p}`);
  return true;
}

async function doSaveAs() {
  state.currentFile = null;
  return doSave();
}

async function doOpen() {
  if (state.dirty && !confirm('Unsaved changes will be lost. Continue?')) return;
  const p = await window.api.openProjectDialog();
  if (!p) return;
  try {
    const json = await window.api.readProject(p);
    deserialize(json);
    state.currentFile = p;
    renderMediaBin();
    updateTitle();
    setStatus(`Project opened: ${p}`);
  } catch (e) {
    alert('Failed to open project: ' + e.message);
  }
}

function doNew() {
  if (state.dirty && !confirm('Unsaved changes will be lost. Continue?')) return;
  newProject();
  renderMediaBin();
  updateTitle();
  setStatus('New project');
}

function updateTitle() {
  const nameEl = $('project-name');
  nameEl.textContent = state.project.name + (state.dirty ? ' •' : '');
  document.title = (state.dirty ? '• ' : '') + state.project.name + ' - NovaCut Studio';
}

// ---------- export ----------
function openExportModal() {
  if (timelineDuration() <= 0) { setStatus('Timeline is empty - add clips first'); return; }
  $('export-modal').classList.remove('hidden');
  $('exp-output').textContent = 'choose…';
  $('exp-output').dataset.path = '';
}
function closeExportModal() { $('export-modal').classList.add('hidden'); }

$('exp-resolution').addEventListener('change', () => {
  $('exp-custom-row').classList.toggle('hidden', $('exp-resolution').value !== 'custom');
});

const FMT_EXT = { mp4: 'mp4', mov: 'mov', webm: 'webm', mp3: 'mp3', wav: 'wav' };

$('exp-choose').addEventListener('click', async () => {
  const ext = FMT_EXT[$('exp-format').value] || 'mp4';
  const p = await window.api.exportDialog('output.' + ext);
  if (p) {
    $('exp-output').textContent = p;
    $('exp-output').dataset.path = p;
  }
});

$('exp-cancel').addEventListener('click', closeExportModal);

$('exp-go').addEventListener('click', async () => {
  const outPath = $('exp-output').dataset.path;
  if (!outPath) { setStatus('Choose an output file first'); return; }
  let width = 1920, height = 1080;
  const res = $('exp-resolution').value;
  if (res === 'custom') {
    width = parseInt($('exp-custom-w').value) || 1920;
    height = parseInt($('exp-custom-h').value) || 1080;
  } else {
    [width, height] = res.split('x').map(Number);
  }
  let fps = parseFloat($('exp-fps').value);
  if ($('exp-fps').value === 'source') {
    fps = 30;
    for (const m of state.project.media) {
      if (m.hasVideo && m.fps > 0) fps = Math.max(fps, m.fps);
    }
    fps = Math.min(60, Math.round(fps));
  }
  const settings = { width, height, fps, quality: $('exp-quality').value, format: $('exp-format').value };
  closeExportModal();
  const r = await runExport(settings, outPath);
  if (r.ok) {
    setStatus(`Export complete! ${outPath}`);
  }
});

$('exp-stop').addEventListener('click', async () => {
  await window.api.cancelExport();
});

// ---------- toolbar wiring ----------
function wireToolbar() {
  $('btn-import').addEventListener('click', doImport);
  $('btn-import2').addEventListener('click', doImport);
  $('btn-record').addEventListener('click', toggleRecord);
  wireSubsUI();
  $('btn-save').addEventListener('click', doSave);
  $('btn-open').addEventListener('click', doOpen);
  $('btn-new').addEventListener('click', doNew);
  $('btn-export').addEventListener('click', openExportModal);

  $('tool-select').addEventListener('click', () => setTool('select'));
  $('tool-razor').addEventListener('click', () => setTool('razor'));
  $('btn-split').addEventListener('click', () => { if (splitAtPlayhead().length) setStatus('Split at playhead'); else setStatus('Nothing to split at playhead'); });
  $('btn-delete').addEventListener('click', () => { if (deleteSelection()) setStatus('Deleted'); });
  $('btn-undo').addEventListener('click', () => { if (!undo()) setStatus('Nothing to undo'); });
  $('btn-redo').addEventListener('click', () => { if (!redo()) setStatus('Nothing to redo'); });
  $('chk-snap').addEventListener('change', e => { state.snap = e.target.checked; });

  $('btn-add-vtrack').addEventListener('click', () => { addTrack('video'); setStatus('Video track added'); });
  $('btn-add-atrack').addEventListener('click', () => { addTrack('audio'); setStatus('Audio track added'); });

  // transport
  $('tp-play').addEventListener('click', () => preview.togglePlay());
  $('tp-start').addEventListener('click', () => preview.stop());
  $('tp-back').addEventListener('click', () => preview.stepFrame(-1));
  $('tp-fwd').addEventListener('click', () => preview.stepFrame(1));
  $('tp-end').addEventListener('click', () => preview.seek(timelineDuration()));
  $('tp-loop').addEventListener('click', () => {
    state.loop = !state.loop;
    $('tp-loop').classList.toggle('active', state.loop);
    $('tp-loop').style.background = state.loop ? '#2f6feb' : '';
  });
  $('master-volume').addEventListener('input', e => { state.masterVolume = parseFloat(e.target.value); });

  // zoom sync
  $('tl-zoom').addEventListener('input', e => { state.zoom = parseFloat(e.target.value); });
  $('tl-zoom-in').addEventListener('click', () => { state.zoom = Math.min(8, state.zoom * 1.3); $('tl-zoom').value = state.zoom; });
  $('tl-zoom-out').addEventListener('click', () => { state.zoom = Math.max(0.2, state.zoom / 1.3); $('tl-zoom').value = state.zoom; });
  $('zoom-select').addEventListener('change', e => { state.zoom = parseFloat(e.target.value); $('tl-zoom').value = state.zoom; });

  // close ctx menu on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#ctxmenu')) $('ctxmenu').classList.add('hidden');
  });

  // OS file drop
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer.files || [])];
    if (files.length) {
      const paths = files.map(f => window.api.getPathForFile(f)).filter(Boolean);
      if (paths.length) {
        setStatus(`Importing ${paths.length} file(s)…`);
        await importMedia(paths);
        renderMediaBin();
        setStatus(`Imported ${paths.length} file(s)`);
      }
    }
  });
}

function setTool(tool) {
  state.tool = tool;
  $('tool-select').classList.toggle('active', tool === 'select');
  $('tool-razor').classList.toggle('active', tool === 'razor');
}

// ---------- keyboard ----------
function wireKeys() {
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
    if (typing) return;

    if (e.code === 'Space') { e.preventDefault(); preview.togglePlay(); return; }
    if (e.ctrlKey || e.metaKey) {
      switch (e.key.toLowerCase()) {
        case 'z': e.preventDefault(); if (!undo()) setStatus('Nothing to undo'); return;
        case 'y': e.preventDefault(); if (!redo()) setStatus('Nothing to redo'); return;
        case 's': e.preventDefault(); if (e.shiftKey) doSaveAs(); else doSave(); return;
        case 'o': e.preventDefault(); doOpen(); return;
        case 'i': e.preventDefault(); doImport(); return;
        case 'e': e.preventDefault(); openExportModal(); return;
        case 'k': e.preventDefault(); if (splitAtPlayhead().length) setStatus('Split at playhead'); return;
        case 'n': e.preventDefault(); doNew(); return;
        case 'a':
          e.preventDefault();
          for (const t of state.project.tracks) for (const c of t.clips) selectClip(c.id, true);
          return;
      }
      return;
    }
    switch (e.key) {
      case 'Delete': case 'Backspace': e.preventDefault(); if (deleteSelection()) setStatus('Deleted'); return;
      case 'ArrowLeft': e.preventDefault(); preview.stepFrame(e.shiftKey ? -10 : -1); return;
      case 'ArrowRight': e.preventDefault(); preview.stepFrame(e.shiftKey ? 10 : 1); return;
      case 'Home': e.preventDefault(); preview.stop(); return;
      case 'End': e.preventDefault(); preview.seek(timelineDuration()); return;
      case 'v': case 'V': setTool('select'); return;
      case 'r': case 'R': setTool('razor'); return;
    }
  });
}

// ---------- menu events from main process ----------
function wireMenus() {
  window.api.onMenu('menu:import', doImport);
  window.api.onMenu('menu:new', doNew);
  window.api.onMenu('menu:openProject', doOpen);
  window.api.onMenu('menu:saveProject', doSave);
  window.api.onMenu('menu:saveProjectAs', doSaveAs);
  window.api.onMenu('menu:export', openExportModal);
  window.api.onMenu('menu:undo', () => undo());
  window.api.onMenu('menu:redo', () => redo());
  window.api.onMenu('menu:split', () => splitAtPlayhead());
  window.api.onMenu('menu:delete', () => deleteSelection());
  window.api.onMenu('menu:playPause', () => preview.togglePlay());
  window.api.onMenu('menu:goStart', () => preview.stop());
  window.api.onMenu('menu:goEnd', () => preview.seek(timelineDuration()));
  window.api.onMenu('menu:stepBack', () => preview.stepFrame(-1));
  window.api.onMenu('menu:stepFwd', () => preview.stepFrame(1));
}

// ---------- playhead / time display ----------
function wireTime() {
  const cur = $('time-current'), tot = $('time-total');
  const update = () => {
    cur.textContent = fmtTC(state.playhead, state.project.fps);
    tot.textContent = fmtTC(timelineDuration(), state.project.fps);
  };
  on('playhead', update);
  on('change', update);
  update();
}

function setStatus(msg) {
  $('status-msg').textContent = msg;
}

// ---------- boot ----------
async function boot() {
  newProject();
  preview.initPreview();
  initTimeline();
  initProps();
  wireToolbar();
  wireKeys();
  wireMenus();
  wireTime();
  renderMediaBin();
  on('media', renderMediaBin);
  on('change', updateTitle);
  updateTitle();
  try {
    const v = await window.api.version();
    $('status-version').textContent = `NovaCut Studio v${v}`;
  } catch (e) {}
  setStatus('Ready - import media (Ctrl+I) to begin');

  // debug/automation hook (used by automated tests; harmless in production)
  window.__novacut = {
    state,
    newProject, importMedia, addClipToTrack, addTrack, splitAtPlayhead,
    deleteSelection, setPlayhead, timelineDuration, serialize, deserialize,
    selectClip, clearSelection, getMedia, getTrack, findClipTrack, clipsSorted,
    setTransition, setClipProp, reconcileTrack, preview, runExport, isExporting,
    renderMediaBin,
    addSubtitleCue, importSubtitleCues, updateSubtitleCue, removeSubtitleCue, setSubtitleStyle,
    switchTab, renderSubs
  };
}

boot();