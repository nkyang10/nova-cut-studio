const { contextBridge, ipcRenderer, webUtils } = require('electron');

// One dispatcher per channel; consumers register/unregister without wiping each
// other out (M-05: removeAllListeners made prior consumers receive 0 events).
const exportProgressListeners = new Set();
ipcRenderer.on('export:progress', (_e, d) => {
  for (const cb of Array.from(exportProgressListeners)) {
    try { cb(d); } catch (e) { /* a consumer must not break the others */ }
  }
});

const menuListeners = new Map();
function menuSet(channel) {
  let set = menuListeners.get(channel);
  if (!set) {
    set = new Set();
    menuListeners.set(channel, set);
    ipcRenderer.on(channel, () => {
      for (const cb of Array.from(set)) {
        try { cb(); } catch (e) { /* isolate consumer errors */ }
      }
    });
  }
  return set;
}

contextBridge.exposeInMainWorld('api', {
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (e) { return null; }
  },
  openMediaDialog: () => ipcRenderer.invoke('dialog:openMedia'),
  probe: (p) => ipcRenderer.invoke('media:probe', p),
  // Sprint 26C (task-58): batch-relink target probe (same channel as probe(),
  // object payload shape). CONTRACT (main.js): mediaProbe({path, kind}) ->
  // {path, exists, isMedia, kind, width, height, duration, fps, hasVideo,
  // hasAudio, error} - fs.stat + kind-extension check first, ffprobe
  // (timeout-bounded) only for files that pass; file-level problems never
  // throw (error carries the reason).
  mediaProbe: (payload) => ipcRenderer.invoke('media:probe', payload),
  thumb: (src, time, outPath) => ipcRenderer.invoke('media:thumb', { src, time, outPath }),
  // Sprint 8A: low-res preview proxy (cached in userData/proxies by source hash)
  proxy: (src, mediaId) => ipcRenderer.invoke('media:proxy', { src, mediaId }),
  mediaToken: () => ipcRenderer.invoke('media:token'),
  saveProjectDialog: (name) => ipcRenderer.invoke('dialog:saveProject', name),
  openProjectDialog: () => ipcRenderer.invoke('dialog:openProject'),
  // Sprint 12B: dedicated word-timing picker (the media dialog filters .json out)
  openWordTimings: () => ipcRenderer.invoke('dialog:openWordTimings'),
  readProject: (p) => ipcRenderer.invoke('project:read', p),
  writeProject: (p, data) => ipcRenderer.invoke('project:write', { p, data }),
  exportDialog: (name) => ipcRenderer.invoke('dialog:exportVideo', name),
  prepareTexts: (texts) => ipcRenderer.invoke('export:prepareTexts', texts),
  cleanupTexts: (dir) => ipcRenderer.invoke('export:cleanupTexts', dir),
  startExport: (args, total, filterScript) => ipcRenderer.invoke('export:start', { args, totalDuration: total, filterScript }),
  cancelExport: () => ipcRenderer.invoke('export:cancel'),
  version: () => ipcRenderer.invoke('app:version'),
  userData: () => ipcRenderer.invoke('paths:userData'),
  saveRecording: (buffer, ext) => ipcRenderer.invoke('record:save', { data: buffer, ext }),
  // creator extras
  fontDir: () => ipcRenderer.invoke('app:fontDir'),
  saveFrameDialog: (name) => ipcRenderer.invoke('dialog:saveFrame', name),
  writeFrame: (p, data) => ipcRenderer.invoke('frame:write', { p, data }),
  // S41 (task-80 item 2): optional `format` hint ('jpeg' | 'png') for the
  // covers budget-walk JPEG export path; absent = the frozen PNG behavior.
  // CONTRACT (main.js): JPEG magic bytes decide the real extension; the
  // renderer's canvas emits the JPEG bytes (quality = the ladder rung).
  saveCard: (data, name, format) => ipcRenderer.invoke('media:saveCard', { data, name, format }),
  waveform: (src, mediaId) => ipcRenderer.invoke('media:waveform', { src, mediaId }),
  silences: (src, opts) => ipcRenderer.invoke('media:silences', { src, ...opts }),
  scenes: (src, opts) => ipcRenderer.invoke('media:scenes', { src, ...opts }),
  // Sprint 10B (Color Studio): one signalstats frame sample for ✨ Auto color
  colorStats: (src, time) => ipcRenderer.invoke('media:colorstats', { src, time }),
  // Sprint 15B (GPU & Performance): encoder catalog for the export dialog
  encoders: () => ipcRenderer.invoke('media:encoders'),
  sfxGenerate: (id, outPath) => ipcRenderer.invoke('sfx:generate', { id, outPath }),
  // Sprint 41 (task-80 item 5): deterministic column-energy motion analysis
  // for the Shorts reframe bias. CONTRACT (main.js): motionAnalyze({src,
  // start, duration, width, height, frames}) -> { width, height, frames,
  // data } - data is base64 rawvideo GRAYSCALE frames (width*height*frames
  // bytes); frames 0 = the source carries no decodable video. The renderer
  // runs the pure engine (highlights.js columnEnergyFromGrayFrames ->
  // centroidFromColumnEnergy -> motionBiasFromCentroid).
  motionAnalyze: (payload) => ipcRenderer.invoke('motion:analyze', payload),
  // Sprint 34 (task-70): ASR helper - render one media's audio to a 48 kHz
  // mono wav inside userData for an external local ASR (whisper etc.).
  // CONTRACT (main.js): exportAudio(src, outPath) -> { outPath } (absolute).
  exportAudio: (src, outPath) => ipcRenderer.invoke('media:exportAudio', { src, outPath }),
  // Sprint 12A (Voice Kit): offline Windows SAPI voiceover (engine half)
  ttsVoices: () => ipcRenderer.invoke('tts:voices'),
  ttsSpeak: (payload) => ipcRenderer.invoke('tts:speak', payload),
  sessionGet: () => ipcRenderer.invoke('session:get'),
  sessionSet: (patch) => ipcRenderer.invoke('session:set', patch),
  reveal: (p) => ipcRenderer.invoke('app:reveal', p),
  // Sprint 20A (task-46): "View crash logs" - opens <userData>/crash-logs via
  // shell.openPath in main. The crash toggle itself needs NO prefs IPC: it
  // persists through the house ui-prefs pattern (writeUiPrefs ->
  // userData/ui-prefs.json, which main.js reads directly at crash time).
  // CONTRACT (main.js): -> { dir, error } ('' error = folder opened).
  crashOpenLogs: () => ipcRenderer.invoke('crash:openLogs'),
  // Sprint 18A (Media & Project Management, engine half): disk-usage report
  // over the project's referenced media + project snapshot versioning.
  // Contracts (main.js): diskUsage -> { files: [{name, path, sizeBytes|null}] },
  // snapshots -> { snapshots: [{name, sizeBytes, mtimeMs}] } newest first,
  // snapshot -> { name, sizeBytes, deleted }, restoreSnapshot ->
  // { restored, snapshotOf, safetySnapshot }.
  diskUsage: (projectPath) => ipcRenderer.invoke('media:diskusage', { projectPath }),
  snapshots: (projectPath) => ipcRenderer.invoke('project:snapshots', { projectPath }),
  snapshot: (projectPath) => ipcRenderer.invoke('project:snapshot', { projectPath }),
  restoreSnapshot: (projectPath, snapshotName) => ipcRenderer.invoke('project:restoreSnapshot', { projectPath, snapshotName }),
  // Sprint 111 (task-171): archive bundles - the project + its media as ONE
  // local file (backup / machine move / hand-off; ROADMAP N64). Built on the
  // host bsdtar (no new dependency). Contracts (main.js): archiveCreate({
  // projectPath, plan, outPath, createdAt, allowedRoot? }) -> { outPath,
  // fileCount, bytes }; archiveList() -> [{ name, path, bytes, mtime }]
  // newest-first; archiveExtract({ bundlePath, destDir?, allowedRoot? }) ->
  // { destDir, report }, where report is the archivebundle.js
  // validateArchiveManifest output (missing media entries carry relinkKey /
  // relinkParams riding the S18-B relink vocabulary). All three THROW on
  // failure (house error shape - consume with try/catch like every surface).
  // Sprint 122 (task-183): archiveDelete({ bundlePath }) -> { name } - the
  // S114 delete deferral, closed: main-side confinement requires the bundle
  // to sit DIRECTLY inside userData/archives; the removal rides the atomic
  // rename-to-tmp-then-remove pattern (the main.js CONTRACT documents it).
  archiveCreate: (payload) => ipcRenderer.invoke('archive:create', payload),
  archiveList: () => ipcRenderer.invoke('archive:list'),
  archiveExtract: (payload) => ipcRenderer.invoke('archive:extract', payload),
  archiveDelete: (payload) => ipcRenderer.invoke('archive:delete', payload),
  onExportProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    exportProgressListeners.add(cb);
    return () => exportProgressListeners.delete(cb);
  },
  onMenu: (channel, cb) => {
    if (typeof channel !== 'string' || typeof cb !== 'function') return () => {};
    const set = menuSet(channel);
    set.add(cb);
    return () => set.delete(cb);
  }
});
