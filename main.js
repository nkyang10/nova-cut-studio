// NovaCut Studio - Electron main process
const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

// in packaged builds binaries live in app.asar.unpacked; spawn() cannot run them from inside asar
const unpack = (p) => (typeof p === 'string' ? p.replace('app.asar', 'app.asar.unpacked') : p);
const ffmpegPath = unpack(require('ffmpeg-static'));
const ffprobePath = unpack(require('ffprobe-static').path);

// ---------- headless CLI mode: "NovaCut Studio.exe" --cli <command> [options] ----------
const cliMode = process.argv.includes('--cli');
if (cliMode) {
  // CLI mode never shows a window; keep Chromium from spawning a GPU process
  // (which aborts the process on headless/sandboxed machines before ffmpeg finishes).
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  // extraFiles places cli/ next to the executable in packaged builds
  const appRoot = process.resourcesPath ? path.dirname(process.execPath) : __dirname;
  let coreDir = process.resourcesPath
    ? path.join(appRoot, 'cli', 'core')
    : path.join(__dirname, 'renderer', 'js');
  coreDir = coreDir.replace(/\\/g, '/');
  if (!coreDir.endsWith('/')) coreDir += '/';
  process.env.NOVACUT_CORE = coreDir;
  process.env.NOVACUT_FFMPEG = unpack(require('ffmpeg-static'));
  process.env.NOVACUT_FFPROBE = unpack(require('ffprobe-static').path);

  const cliArgs = process.argv.slice(process.argv.indexOf('--cli') + 1);
  const { pathToFileURL } = require('url');
  const cliEntry = process.resourcesPath
    ? path.join(appRoot, 'cli', 'cli.mjs')
    : path.join(__dirname, 'cli', 'cli.mjs');
  (async () => {
    try {
      const mod = await import(pathToFileURL(cliEntry).href);
      const code = await mod.runCli(cliArgs);
      process.exit(typeof code === 'number' ? code : 0);
    } catch (e) {
      console.error(String((e && e.stack) || e));
      process.exit(2);
    }
  })();
}

if (!cliMode) try {
  require('fs').writeFileSync(
    require('path').join(app.getPath('userData'), 'startup-paths.txt'),
    `ffmpeg=${ffmpegPath}\nffprobe=${ffprobePath}\nasar=${__dirname}\n`
  );
} catch (e) {}

// optional debug port for automated testing: NC_DEBUG_PORT=9333
if (process.env.NC_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.NC_DEBUG_PORT);
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
}

let mainWindow = null;
let exportProc = null;

const MEDIA_EXTS = ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mpg', '.mpeg', '.wmv', '.flv', '.ts', '.m2ts', '.3gp', '.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus', '.jpg', '.jpeg', '.png', '.bmp', '.gif', '.webp', '.tiff', '.tif', '.srt', '.vtt', '.ass', '.ssa'];
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tiff', '.tif'];
const AUDIO_EXTS = ['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus'];

function isImage(p) { return IMAGE_EXTS.includes(path.extname(p).toLowerCase()); }
function isAudio(p) { return AUDIO_EXTS.includes(path.extname(p).toLowerCase()); }

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 950,
    minWidth: 1200,
    minHeight: 720,
    backgroundColor: '#14151a',
    title: 'NovaCut Studio',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mainWindow.setMenu(buildMenu());
  startServer((port) => {
    mainWindow.loadURL(`http://127.0.0.1:${port}/index.html`);
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ---------- local static + media server (supports Range for video seeking) ----------
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.aac': 'audio/aac',
  '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.woff': 'font/woff', '.woff2': 'font/woff2'
};

let server = null;
function startServer(cb) {
  if (server) { cb(server.address().port); return; }
  const rendererDir = path.join(__dirname, 'renderer');
  server = http.createServer((req, res) => {
    let urlPath;
    try { urlPath = decodeURIComponent(req.url.split('?')[0]); } catch (e) { urlPath = req.url; }
    let filePath;
    if (urlPath.startsWith('/__media/')) {
      filePath = decodeURIComponent(urlPath.slice('/__media/'.length));
    } else {
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      filePath = path.join(rendererDir, rel);
      if (!filePath.startsWith(rendererDir)) { res.writeHead(403); res.end(); return; }
    }
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
      const mime = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = 0, end = st.size - 1;
        if (m) {
          if (m[1]) start = parseInt(m[1], 10);
          if (m[2]) end = parseInt(m[2], 10);
          else if (!m[1]) { start = st.size - parseInt(m[2], 10); }
        }
        start = Math.max(0, start); end = Math.min(end, st.size - 1);
        if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return; }
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': mime
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
        fs.createReadStream(filePath).pipe(res);
      }
    });
  });
  server.listen(0, '127.0.0.1', () => cb(server.address().port));
}

function buildMenu() {
  const send = (channel, arg) => { if (mainWindow) mainWindow.webContents.send(channel, arg); };
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Import Media...', accelerator: 'CmdOrCtrl+I', click: () => send('menu:import') },
        { type: 'separator' },
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => send('menu:new') },
        { label: 'Open Project...', accelerator: 'CmdOrCtrl+O', click: () => send('menu:openProject') },
        { label: 'Save Project', accelerator: 'CmdOrCtrl+S', click: () => send('menu:saveProject') },
        { label: 'Save Project As...', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('menu:saveProjectAs') },
        { type: 'separator' },
        { label: 'Export Video...', accelerator: 'CmdOrCtrl+E', click: () => send('menu:export') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('menu:undo') },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Y', click: () => send('menu:redo') },
        { type: 'separator' },
        { label: 'Split At Playhead', accelerator: 'CmdOrCtrl+K', click: () => send('menu:split') },
        { label: 'Delete Selection', accelerator: 'Delete', click: () => send('menu:delete') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
      ]
    },
    {
      label: 'Playback',
      submenu: [
        { label: 'Play/Pause', accelerator: 'Space', click: () => send('menu:playPause') },
        { label: 'Go to Start', click: () => send('menu:goStart') },
        { label: 'Go to End', click: () => send('menu:goEnd') },
        { label: 'Step Back One Frame', click: () => send('menu:stepBack') },
        { label: 'Step Forward One Frame', click: () => send('menu:stepFwd') }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    }
  ];
  return Menu.buildFromTemplate(template);
}

// ---------- IPC ----------
ipcMain.handle('dialog:openMedia', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Media',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Media Files', extensions: MEDIA_EXTS.map(e => e.slice(1)) },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (r.canceled) return [];
  return r.filePaths.filter(p => MEDIA_EXTS.includes(path.extname(p).toLowerCase()));
});

ipcMain.handle('media:probe', async (_e, filePath) => {
  return await probeMedia(filePath);
});

async function probeMedia(filePath) {
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath];
  const { code, stdout, stderr } = await runProcess(ffprobePath, args);
  if (code !== 0) throw new Error('probe failed: ' + stderr.slice(-400));
  const info = JSON.parse(stdout);
  const v = info.streams.find(s => s.codec_type === 'video');
  const a = info.streams.find(s => s.codec_type === 'audio');
  let fps = 30;
  if (v && v.avg_frame_rate && v.avg_frame_rate.includes('/')) {
    const [n, d] = v.avg_frame_rate.split('/').map(Number);
    if (d > 0) fps = n / d;
  }
  let duration = 0;
  if (isImage(filePath)) duration = 5;
  else if (v) duration = parseFloat(v.duration) || parseFloat(info.format.duration) || 0;
  else duration = parseFloat(info.format.duration) || 0;
  return {
    path: filePath,
    name: path.basename(filePath),
    kind: isImage(filePath) ? 'image' : (isAudio(filePath) ? 'audio' : 'video'),
    duration,
    width: v ? parseInt(v.width) || 0 : 0,
    height: v ? parseInt(v.height) || 0 : 0,
    fps: Math.round(fps * 1000) / 1000,
    hasVideo: !!v,
    hasAudio: !!a
  };
}

ipcMain.handle('media:thumb', async (_e, { src, time, outPath }) => {
  try { fs.mkdirSync(path.dirname(outPath), { recursive: true }); } catch (e) {}
  const args = ['-ss', String(Math.max(0, time)), '-i', src, '-frames:v', '1', '-vf', 'scale=200:-2', '-y', outPath];
  const { code } = await runProcess(ffmpegPath, args);
  return code === 0;
});

ipcMain.handle('dialog:saveProject', async (_e, defaultName) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Project',
    defaultPath: defaultName || 'project.ncproj',
    filters: [{ name: 'NovaCut Project', extensions: ['ncproj'] }]
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:openProject', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Project',
    properties: ['openFile'],
    filters: [{ name: 'NovaCut Project', extensions: ['ncproj'] }, { name: 'All Files', extensions: ['*'] }]
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('project:read', async (_e, p) => fs.promises.readFile(p, 'utf8'));
ipcMain.handle('project:write', async (_e, { p, data }) => { await fs.promises.writeFile(p, data, 'utf8'); return true; });

ipcMain.handle('dialog:exportVideo', async (_e, defaultName) => {
  const ext = (defaultName || 'output.mp4').split('.').pop().toLowerCase();
  const filters = [
    { name: 'Video & Audio', extensions: ['mp4', 'mov', 'webm'] },
    { name: 'Audio Only', extensions: ['mp3', 'wav'] },
    { name: 'All Files', extensions: ['*'] }
  ];
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Video',
    defaultPath: defaultName || 'output.mp4',
    filters
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('export:start', async (_e, { args, totalDuration }) => {
  if (exportProc) { try { exportProc.kill('SIGKILL'); } catch (e) {} }
  const fullArgs = ['-progress', 'pipe:1', '-nostats', '-y', ...args];
  exportProc = spawn(ffmpegPath, fullArgs, { windowsHide: true });
  let buf = '';
  let errBuf = '';
  const errLog = path.join(app.getPath('userData'), 'ffmpeg-last-error.log');
  const onData = (chunk) => {
    buf += chunk.toString();
    const parts = buf.split('\n');
    buf = parts.pop();
    let outMs = null;
    for (const line of parts) {
      if (line.startsWith('out_time_ms=')) outMs = parseInt(line.slice(12), 10);
      else if (line === 'progress=end' || line === 'progress=continue') {
        if (outMs != null && mainWindow) {
          mainWindow.webContents.send('export:progress', { seconds: outMs / 1e6, total: totalDuration });
        }
        outMs = null;
      }
    }
  };
  exportProc.stdout.on('data', onData);
  exportProc.stderr.on('data', (d) => {
    errBuf = (errBuf + d.toString()).slice(-6000);
  });
  return new Promise((resolve) => {
    exportProc.on('close', (code) => {
      const wasCancel = exportProc && exportProc.killedByUser === true;
      exportProc = null;
      if (code !== 0 && !wasCancel) {
        try { fs.writeFileSync(errLog, errBuf); } catch (e) {}
      }
      resolve({ code, canceled: wasCancel, stderr: errBuf.slice(-3000) });
    });
    exportProc.on('error', (err) => { exportProc = null; resolve({ code: -1, error: String(err) }); });
  });
});

ipcMain.handle('export:cancel', async () => {
  if (exportProc) { exportProc.killedByUser = true; try { exportProc.kill('SIGKILL'); } catch (e) {} }
  return true;
});

ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('paths:userData', () => app.getPath('userData'));

ipcMain.handle('record:save', async (_e, { data, ext }) => {
  const dir = path.join(app.getPath('userData'), 'recordings');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `voice-${Date.now()}.${ext || 'webm'}`);
  await fs.promises.writeFile(p, Buffer.from(data));
  return p;
});

function runProcess(bin, args) {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { windowsHide: true });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => stdout += d);
    p.stderr.on('data', d => stderr += d);
    p.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
    p.on('error', err => resolve({ code: -1, stdout, stderr: String(err) }));
  });
}

if (!cliMode) {
  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  // single instance: focus existing window instead of opening a second one
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }

  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}