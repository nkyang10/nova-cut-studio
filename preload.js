const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (e) { return null; }
  },
  openMediaDialog: () => ipcRenderer.invoke('dialog:openMedia'),
  probe: (p) => ipcRenderer.invoke('media:probe', p),
  thumb: (src, time, outPath) => ipcRenderer.invoke('media:thumb', { src, time, outPath }),
  saveProjectDialog: (name) => ipcRenderer.invoke('dialog:saveProject', name),
  openProjectDialog: () => ipcRenderer.invoke('dialog:openProject'),
  readProject: (p) => ipcRenderer.invoke('project:read', p),
  writeProject: (p, data) => ipcRenderer.invoke('project:write', { p, data }),
  exportDialog: (name) => ipcRenderer.invoke('dialog:exportVideo', name),
  startExport: (args, total) => ipcRenderer.invoke('export:start', { args, totalDuration: total }),
  cancelExport: () => ipcRenderer.invoke('export:cancel'),
  version: () => ipcRenderer.invoke('app:version'),
  userData: () => ipcRenderer.invoke('paths:userData'),
  saveRecording: (buffer, ext) => ipcRenderer.invoke('record:save', { data: buffer, ext }),
  onExportProgress: (cb) => {
    ipcRenderer.removeAllListeners('export:progress');
    ipcRenderer.on('export:progress', (_e, d) => cb(d));
  },
  onMenu: (channel, cb) => {
    ipcRenderer.on(channel, () => cb());
  }
});