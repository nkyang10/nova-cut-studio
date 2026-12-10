// NovaCut Studio - Electron main process
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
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
  // extraFiles places cli/ next to the executable in packaged builds.
  // app.isPackaged is the reliable discriminator: process.resourcesPath is truthy
  // even for `electron .` in development, which used to break `electron . --cli`.
  const appRoot = app.isPackaged ? path.dirname(process.execPath) : __dirname;
  let coreDir = app.isPackaged
    ? path.join(appRoot, 'cli', 'core')
    : path.join(__dirname, 'renderer', 'js');
  coreDir = coreDir.replace(/\\/g, '/');
  if (!coreDir.endsWith('/')) coreDir += '/';
  process.env.NOVACUT_CORE = coreDir;
  process.env.NOVACUT_FFMPEG = unpack(require('ffmpeg-static'));
  process.env.NOVACUT_FFPROBE = unpack(require('ffprobe-static').path);

  const cliArgs = process.argv.slice(process.argv.indexOf('--cli') + 1);
  const { pathToFileURL } = require('url');
  const cliEntry = app.isPackaged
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

// GPU escape hatch for GUI hosts without a usable GPU (L-32). Default behaviour
// is unchanged; set NOVACUT_DISABLE_GPU=1 to opt in before app ready.
if (!cliMode && process.env.NOVACUT_DISABLE_GPU === '1' && !app.commandLine.hasSwitch('disable-gpu')) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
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
  // CI / remote-desktop hosts often cannot launch a GPU process at all; run the
  // compositor inside the browser process so the window still renders.
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  app.commandLine.appendSwitch('in-process-gpu');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}

let mainWindow = null;
let exportProc = null;
let appOrigin = null;

// per-launch secret for /__media/ URLs; never persisted
const MEDIA_TOKEN = crypto.randomBytes(16).toString('hex');

const MEDIA_EXTS = ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mpg', '.mpeg', '.wmv', '.flv', '.ts', '.m2ts', '.3gp', '.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus', '.jpg', '.jpeg', '.png', '.bmp', '.gif', '.webp', '.tiff', '.tif', '.srt', '.vtt', '.ass', '.ssa'];
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tiff', '.tif'];
const AUDIO_EXTS = ['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus'];

function isImage(p) { return IMAGE_EXTS.includes(path.extname(p).toLowerCase()); }
function isAudio(p) { return AUDIO_EXTS.includes(path.extname(p).toLowerCase()); }

function isAppUrl(u) {
  if (!appOrigin || typeof u !== 'string') return false;
  try { return new URL(u).origin === appOrigin; } catch (e) { return false; }
}

function showStartupError(err) {
  const msg = String((err && err.message) || err || 'Unknown startup error');
  try { dialog.showErrorBox('NovaCut Studio - Startup Error', msg); } catch (e) {}
}

function createWindow() {
  try {
    mainWindow = new BrowserWindow({
      width: 1600,
      height: 950,
      minWidth: 1200,
      minHeight: 720,
      backgroundColor: '#FFF7FB',
      title: 'NovaCut Studio',
      icon: (() => {
        // prefer the cute generated icon when present, fall back to the packaged ico/png
        const cute = path.join(__dirname, 'renderer', 'assets', 'icon-app.png');
        try { if (fs.existsSync(cute)) return cute; } catch (e) { /* fall through */ }
        return path.join(__dirname, 'build', 'icon.png');
      })(),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        // keep the preview compositor animating when the window is partly
        // covered (rAF is otherwise throttled and the canvas freezes)
        backgroundThrottling: false
      }
    });
    mainWindow.setMenu(buildMenu());

    const wc = mainWindow.webContents;
    // never let renderer content (including crafted project data rendered into
    // the DOM) navigate the app to another origin; preload must not survive there
    wc.on('will-navigate', (e, url) => {
      if (!isAppUrl(url)) e.preventDefault();
    });
    wc.on('will-redirect', (e, url) => {
      if (!isAppUrl(url)) e.preventDefault();
    });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (isMainFrame === false) return;
      if (code === -3) return; // ERR_ABORTED (e.g. shutdown)
      showStartupError(`Failed to load ${url || 'app'}: ${desc || 'unknown error'} (${code})`);
      app.quit();
    });
    // Sprint 20A (task-46): renderer-process crashes are the most common
    // real-world failure; feed the reason into the same opt-in local crash
    // logger (no-op while the toggle is OFF - see the crash-reporting section).
    wc.on('render-process-gone', (_e, details) => {
      const detail = details && typeof details === 'object' ? details : {};
      captureCrash('render-process-gone', new Error(
        `renderer process gone: reason=${String(detail.reason == null ? 'unknown' : detail.reason)} exitCode=${String(detail.exitCode == null ? 'n/a' : detail.exitCode)}`
      ));
    });

    try {
      startServer((port) => {
        appOrigin = `http://127.0.0.1:${port}`;
        mainWindow.loadURL(`${appOrigin}/index.html`).catch((err) => {
          showStartupError(err);
          app.quit();
        });
      });
    } catch (err) {
      showStartupError(err);
      app.quit();
      return;
    }
    mainWindow.on('closed', () => { mainWindow = null; });
  } catch (err) {
    showStartupError(err);
    app.quit();
  }
}

// ---------- local static + media server (supports Range for video seeking) ----------
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.aac': 'audio/aac',
  '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf'
};

const NOSNIFF = { 'X-Content-Type-Options': 'nosniff' };
const MEDIA_CSP = { 'Content-Security-Policy': "default-src 'none'" };

function isInsideDir(root, candidate) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// >>> parseRangeHeader >>>
// Parse one HTTP byte range. Supported forms: "bytes=start-end",
// "bytes=start-" and the suffix form "bytes=-n" (the LAST n bytes). Returns
// null for a malformed header (callers fall back to a full 200 response),
// { unsatisfiable: true } for a syntactically valid but impossible range
// (416), or { start, end } (inclusive, clamped to the file size) for 206.
// Multi-range request headers are treated as the first range only: Chromium's
// media stack asks for one range at a time, and answering a single 206 is
// preferable to a malformed multipart body.
function parseRangeHeader(header, size) {
  const m = /^bytes=(\d*)-(\d*)/.exec(String(header == null ? '' : header).trim());
  if (!m || (!m[1] && !m[2])) return null;
  const total = Math.max(0, Math.floor(Number(size) || 0));
  if (!(total > 0)) return { unsatisfiable: true };
  let start, end;
  if (!m[1]) {
    // suffix range: bytes=-500 = the final 500 bytes
    const suffix = parseInt(m[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] ? parseInt(m[2], 10) : total - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  start = Math.max(0, start);
  end = Math.min(end, total - 1);
  if (start > end) return { unsatisfiable: true };
  return { start, end };
}
// <<< parseRangeHeader <<<

let server = null;
function startServer(cb) {
  if (server) { cb(server.address().port); return; }
  const rendererDir = path.join(__dirname, 'renderer');
  server = http.createServer((req, res) => {
    const port = server.address() && server.address().port;
    const host = String(req.headers.host || '').toLowerCase();
    if (!port || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) {
      res.writeHead(403, { ...NOSNIFF, 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    let parsed;
    try { parsed = new URL(req.url, 'http://127.0.0.1'); } catch (e) {
      res.writeHead(400, { ...NOSNIFF, 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    let urlPath;
    try { urlPath = decodeURIComponent(parsed.pathname); } catch (e) {
      res.writeHead(400, { ...NOSNIFF, 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }

    const isMedia = urlPath.startsWith('/__media/');
    // Renderer assets are read from disk on every launch (and can be replaced by
    // an app update); never let Chromium serve a stale copy from its disk cache.
    const extraHeaders = isMedia
      ? { ...NOSNIFF, ...MEDIA_CSP }
      : { ...NOSNIFF, 'Cache-Control': 'no-store, max-age=0' };
    let filePath;
    if (isMedia) {
      if (parsed.searchParams.get('t') !== MEDIA_TOKEN) {
        res.writeHead(403, { ...extraHeaders, 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      // decode exactly once: pathname was not decoded by URL
      filePath = urlPath.slice('/__media/'.length);
    } else {
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      filePath = path.resolve(rendererDir, rel);
      if (!isInsideDir(rendererDir, filePath)) {
        res.writeHead(403, { ...NOSNIFF, 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
    }

    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { ...extraHeaders, 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      const mime = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.range;
      const parsedRange = range ? parseRangeHeader(range, st.size) : null;
      if (parsedRange && parsedRange.unsatisfiable) {
        res.writeHead(416, { ...extraHeaders, 'Content-Range': `bytes */${st.size}` });
        res.end();
        return;
      }
      if (parsedRange) {
        const { start, end } = parsedRange;
        res.writeHead(206, {
          ...extraHeaders,
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': mime
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { ...extraHeaders, 'Content-Type': mime, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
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
      label: 'Insert',
      submenu: [
        { label: 'Title Card…', accelerator: 'CmdOrCtrl+T', click: () => send('menu:titleCard') },
        { label: 'Auto Montage…', accelerator: 'CmdOrCtrl+M', click: () => send('menu:montage') },
        { type: 'separator' },
        { label: 'Add Marker', accelerator: 'CmdOrCtrl+Alt+M', click: () => send('menu:marker') },
        { label: 'Brand Watermark…', click: () => send('menu:brand') },
        { label: 'Safe Zone Guides', accelerator: 'CmdOrCtrl+Shift+G', click: () => send('menu:safeZones') }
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
        { label: 'Start Screen', accelerator: 'CmdOrCtrl+Shift+W', click: () => send('menu:welcome') },
        { label: 'Shortcuts & Tips', accelerator: 'F1', click: () => send('menu:help') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Shortcuts & Tips', accelerator: 'CmdOrCtrl+/', click: () => send('menu:help') },
        { label: 'Save Frame as Image…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('menu:frame') }
      ]
    }
  ];
  return Menu.buildFromTemplate(template);
}

// ---------- IPC ----------
// Every handler rejects callers whose frame is not the app origin captured at load.
function assertTrustedSender(event) {
  let url = '';
  try { url = (event && event.senderFrame && event.senderFrame.url) || ''; } catch (e) { url = ''; }
  if (!appOrigin || !isAppUrl(url)) {
    const err = new Error('IPC rejected: untrusted sender');
    err.code = 'EUNTRUSTED_SENDER';
    throw err;
  }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    assertTrustedSender(event);
    return fn(event, ...args);
  });
}

handle('media:token', () => MEDIA_TOKEN);

handle('dialog:openMedia', async () => {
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

handle('media:probe', async (_e, payload) => {
  // Sprint 26C (task-58): ONE channel, TWO shapes (documented):
  //  - string payload -> the S18-B import probe (probeMedia below, unchanged).
  //  - {path, kind}   -> the batch-relink target probe (probeRelinkTarget):
  //    fs.stat + kind-extension check FIRST, ffprobe (timeout-bounded) only
  //    for files that pass, so a missing/wrong-kind pick never spawns a
  //    process.
  if (payload && typeof payload === 'object') return await probeRelinkTarget(payload);
  return await probeMedia(payload);
});

// >>> probeFrameRateMirror >>>
// Sprint 35 (task-71 item 1): PURE parse of one ffprobe video-stream object
// -> { fps, vfr, bitDepth }. Extracted from probeMedia so BOTH probe paths
// share one parse and the renderer test suite can pin the behaviour hermetically
// (tests/audit.test.mjs extracts this marked block and compares it against
// store.snapImportFps on synthetic odd-fps vectors - the proxyCacheName mirror
// precedent; main.js is CJS + Electron-bound and not importable from node).
//   - fps: avg_frame_rate n/d rounded to 3 decimals (the historical probe
//     contract, byte-identical), 30 when absent/unusable.
//   - vfr: r_frame_rate (the container's nominal base rate) diverges from
//     avg_frame_rate (frames / duration) by more than 2% - the signature of a
//     variable-frame-rate screen capture. The fps value stays the average;
//     the flag only lets the import path warn instead of absorbing the source
//     silently (store.snapImportFps then snaps the average to a nominal rate).
//   - bitDepth: 10-bit phone-camera / OBS media decodes fine through ffmpeg
//     (export) and Chromium (preview), but preview decoding is slow on some
//     GPUs - the hint surfaces it once at import. bits_per_raw_name wins;
//     pixels_format ('yuv420p10le' etc.) is the fallback.
// All three keys ride the probe RESULT only; addMediaInfo picks known keys,
// so the media shape (and project byte stability) is unchanged.
function probeFrameRateInfo(v) {
  let fps = 30;
  let vfr = false;
  let bitDepth = 0;
  if (v && typeof v === 'object') {
    if (typeof v.avg_frame_rate === 'string' && v.avg_frame_rate.includes('/')) {
      const [n, d] = v.avg_frame_rate.split('/').map(Number);
      if (d > 0) fps = n / d;
    }
    if (typeof v.r_frame_rate === 'string' && v.r_frame_rate.includes('/')
        && typeof v.avg_frame_rate === 'string' && v.avg_frame_rate.includes('/')) {
      const [rn, rd] = v.r_frame_rate.split('/').map(Number);
      const [an, ad] = v.avg_frame_rate.split('/').map(Number);
      if (rd > 0 && ad > 0 && rn > 0 && an > 0) {
        const r = rn / rd, avg = an / ad;
        if (Math.abs(r - avg) / Math.max(avg, 0.001) > 0.02) vfr = true;
      }
    }
    const raw = parseInt(v.bits_per_raw_name, 10);
    if (Number.isFinite(raw) && raw > 0) bitDepth = raw;
    else {
      const pxMatch = String(v.pixels_format || '').match(/p(\d{2})(?:le|be)$/i);
      if (pxMatch) bitDepth = parseInt(pxMatch[1], 10) || 0;
    }
  }
  fps = Math.round(fps * 1000) / 1000;
  return { fps, vfr, bitDepth };
}
// <<< probeFrameRateMirror <<<

async function probeMedia(filePath) {
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath];
  const { code, stdout, stderr } = await runProcess(ffprobePath, args);
  if (code !== 0) throw new Error('probe failed: ' + stderr.slice(-400));
  const info = JSON.parse(stdout);
  const v = info.streams.find(s => s.codec_type === 'video');
  const a = info.streams.find(s => s.codec_type === 'audio');
  const fr = probeFrameRateInfo(v);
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
    fps: fr.fps,
    hasVideo: !!v,
    hasAudio: !!a,
    vfr: fr.vfr,
    bitDepth: fr.bitDepth
  };
}

// Sprint 26C (task-58): relink target probe. RELINK_KIND_EXTS is the CJS
// mirror of store.js's MEDIA_KIND_EXTS (main.js cannot import renderer ESM -
// the proxyCacheName mirror precedent; tests/store.test.mjs pins the store
// side). Video mirrors the probeMedia classification above (.gif stays video
// because IMAGE_EXTS excludes it; subtitle extensions are absent because
// ffprobe cannot probe them).
// CONFINEMENT (documented): relink targets are arbitrary USER-PICKED files -
// every path passes through a native open dialog (dialog:openMedia) before
// the renderer ever sees it - so there is NO project-anchored path
// restriction here (unlike media:thumb's userData confinement). The only
// content rule is the kind extension check below; an unknown/junk kind skips
// the kind check and falls back to the full MEDIA_EXTS list.
const RELINK_KIND_EXTS = {
  video: ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mpg', '.mpeg', '.wmv', '.flv', '.ts', '.m2ts', '.3gp', '.gif'],
  image: ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tiff', '.tif'],
  audio: ['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus']
};
const RELINK_PROBE_TIMEOUT_MS = 8000;

// {path, kind} -> {path, exists, isMedia, kind, width, height, duration, fps,
// hasVideo, hasAudio, error} (error null on a clean probe). File-level
// problems NEVER throw - the renderer maps exists/isMedia/error to its own
// i18n strings (relinkMediaBatch consumes the shape).
async function probeRelinkTarget(payload) {
  const p = typeof payload.path === 'string' ? payload.path : '';
  if (!p) return { path: '', exists: false, isMedia: false, kind: null, width: 0, height: 0, duration: 0, fps: 0, hasVideo: false, hasAudio: false, error: 'invalid path' };
  const kind = typeof payload.kind === 'string' ? payload.kind.trim().toLowerCase() : '';
  const ext = path.extname(p).toLowerCase();
  let st = null;
  try { st = await fs.promises.stat(p); } catch (e) { /* missing/unreadable */ }
  if (!st || !st.isFile()) {
    return { path: p, exists: false, isMedia: false, kind: kind || null, width: 0, height: 0, duration: 0, fps: 0, hasVideo: false, hasAudio: false, error: 'file not found' };
  }
  const allowed = RELINK_KIND_EXTS[kind];
  if (allowed) {
    if (!allowed.includes(ext)) {
      return { path: p, exists: true, isMedia: false, kind, width: 0, height: 0, duration: 0, fps: 0, hasVideo: false, hasAudio: false, error: `extension "${ext || '(none)'}" is not ${kind} media` };
    }
  } else if (!MEDIA_EXTS.includes(ext)) {
    return { path: p, exists: true, isMedia: false, kind: kind || null, width: 0, height: 0, duration: 0, fps: 0, hasVideo: false, hasAudio: false, error: `extension "${ext || '(none)'}" is not a media extension` };
  }
  const out = {
    path: p, exists: true, isMedia: true,
    kind: allowed ? kind : (isImage(p) ? 'image' : (isAudio(p) ? 'audio' : 'video')),
    width: 0, height: 0, duration: 0, fps: 30, hasVideo: false, hasAudio: false, error: null
  };
  // ffprobe for dimensions/duration/fps (same parse as probeMedia; images get
  // probeMedia's 5s duration convention). Timeout-bounded (runProcessTimeout
  // precedent): a wedged ffprobe must not hang the dialog.
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', p];
  const { code, stdout, stderr, timedOut } = await runProcessTimeout(ffprobePath, args, RELINK_PROBE_TIMEOUT_MS);
  if (code !== 0) {
    out.error = timedOut ? 'probe timed out' : 'probe failed: ' + String(stderr || '').slice(-200);
    return out;
  }
  try {
    const info = JSON.parse(stdout);
    const streams = Array.isArray(info.streams) ? info.streams : [];
    const v = streams.find(s => s.codec_type === 'video');
    const a = streams.find(s => s.codec_type === 'audio');
    out.hasVideo = !!v;
    out.hasAudio = !!a;
    if (v) {
      out.width = parseInt(v.width, 10) || 0;
      out.height = parseInt(v.height, 10) || 0;
      // S35 (task-71 item 1): shared parse via the marked mirror helper (same
      // rounding contract as before; the relink output shape is unchanged -
      // vfr/bitDepth stay import-path-only).
      out.fps = probeFrameRateInfo(v).fps;
    }
    if (isImage(p)) out.duration = 5; // probeMedia's image convention
    else {
      const fmtDur = info.format ? parseFloat(info.format.duration) : 0;
      out.duration = v ? (parseFloat(v.duration) || fmtDur || 0) : (fmtDur || 0);
    }
    return out;
  } catch (e) {
    out.error = 'probe output unreadable';
    return out;
  }
}

handle('media:thumb', async (_e, { src, time, outPath }) => {
  // M-22: thumbnails may only be written inside the app's userData directory
  const userData = path.resolve(app.getPath('userData'));
  const outResolved = path.resolve(String(outPath || ''));
  if (!isInsideDir(userData, outResolved)) return false;
  try { fs.mkdirSync(path.dirname(outResolved), { recursive: true }); } catch (e) {}
  const args = ['-ss', String(Math.max(0, time)), '-i', src, '-frames:v', '1', '-vf', 'scale=200:-2', '-y', outResolved];
  const { code } = await runProcess(ffmpegPath, args);
  // v2.12.0 gate finding: ffmpeg EXITS 0 WITHOUT WRITING when a still-image
  // source is seeked past its only frame ("Output file is empty, nothing was
  // encoded" - probed on a sample card PNG). Returning the bare exit code set
  // thumbUrl for a file that never existed (media-bin 404s for EVERY image
  // media). Fix: retry once from frame 0 (a still image's only frame is at 0),
  // then require a file that was actually written - the honest ok.
  let written = code === 0 && fs.existsSync(outResolved);
  if (!written && code === 0) {
    const retry = ['-ss', '0', '-i', src, '-frames:v', '1', '-vf', 'scale=200:-2', '-y', outResolved];
    const r2 = await runProcess(ffmpegPath, retry);
    written = r2.code === 0 && fs.existsSync(outResolved);
  }
  return written;
});

handle('dialog:saveProject', async (_e, defaultName) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Project',
    defaultPath: defaultName || 'project.ncproj',
    filters: [{ name: 'NovaCut Project', extensions: ['ncproj'] }]
  });
  return r.canceled ? null : r.filePaths[0];
});

handle('dialog:openProject', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Project',
    properties: ['openFile'],
    filters: [{ name: 'NovaCut Project', extensions: ['ncproj'] }, { name: 'All Files', extensions: ['*'] }]
  });
  return r.canceled ? null : r.filePaths[0];
});

// Word-timing import picker (S12-B backlog fix): the media dialog filters
// .json out (MEDIA_EXTS), so ⬆ Word timings used to fall back to the generic
// project picker. This handler is the same house pattern as dialog:openProject
// (single file, JSON filter first, All Files escape hatch, path|null).
handle('dialog:openWordTimings', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Word Timings',
    properties: ['openFile'],
    filters: [
      { name: 'Word timings', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  return r.canceled ? null : r.filePaths[0];
});

handle('project:read', async (_e, p) => {
  try {
    return await fs.promises.readFile(p, 'utf8');
  } catch (e) {
    // ENOENT -> empty string: callers (ui-prefs, recovery, project open, subtitle
    // import) all treat a failed read as "nothing there"; returning '' keeps
    // first-run flows (e.g. ui-prefs.json before the tour flag exists) from
    // logging a handler error. Other failures still reject.
    if (e && e.code === 'ENOENT') return '';
    throw e;
  }
});
handle('project:write', async (_e, { p, data }) => {
  // autosave/session files live in directories the app may not have created yet
  await fs.promises.mkdir(path.dirname(path.resolve(String(p))), { recursive: true });
  await fs.promises.writeFile(p, data, 'utf8');
  return true;
});

handle('dialog:exportVideo', async (_e, defaultName) => {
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

// ---------- text files for drawtext=textfile= (UTF-8, no BOM) ----------
function safeTextFileName(id) {
  const s = String(id == null ? '' : id).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 96);
  return (s || 'text') + '.txt';
}

handle('export:prepareTexts', async (_e, texts) => {
  const tempRoot = path.join(app.getPath('userData'), 'temp');
  const dir = path.join(tempRoot, `export-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  await fs.promises.mkdir(dir, { recursive: true });
  const files = {};
  const used = new Set();
  const list = Array.isArray(texts) ? texts : [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || item.id == null) continue;
    const id = String(item.id);
    // Sprint 10 (Color Studio): lut: payloads are 3D LUT .cube documents -
    // ffmpeg's lut3d picks its parser from the FILE EXTENSION (.cube/.dat/
    // .3dl/.m3d/.csp only; anything else fails with "Unrecognized file type"),
    // so LUT temp files must keep a .cube suffix while every other text keeps
    // .txt. See renderer/js/color.js for the full channel contract.
    const ext = id.startsWith('lut:') ? '.cube' : '.txt';
    const base = safeTextFileName(id).replace(/\.txt$/, ext);
    let name = base;
    let n = 1;
    while (used.has(name.toLowerCase())) {
      name = base.replace(/\.(txt|cube)$/, '') + `-${n++}${ext}`;
    }
    used.add(name.toLowerCase());
    const p = path.join(dir, name);
    // strip a leading BOM from the source text so the file is truly BOM-free
    const body = String(item.text == null ? '' : item.text).replace(/^\uFEFF/, '');
    await fs.promises.writeFile(p, body, 'utf8');
    files[id] = p;
  }
  return { dir, files };
});

handle('export:cleanupTexts', async (_e, dir) => {
  try {
    if (typeof dir !== 'string' || !dir) return true;
    const tempRoot = path.resolve(app.getPath('userData'), 'temp');
    const target = path.resolve(dir);
    if (!isInsideDir(tempRoot, target)) return true;
    await fs.promises.rm(target, { recursive: true, force: true });
  } catch (e) {}
  return true;
});

// output extension -> ffmpeg muxer (needed because we render to <out>.part)
const FORMAT_BY_EXT = {
  '.mp4': 'mp4', '.m4v': 'mp4', '.mov': 'mov', '.webm': 'webm', '.mkv': 'matroska',
  '.avi': 'avi', '.mp3': 'mp3', '.wav': 'wav', '.flac': 'flac', '.ogg': 'ogg',
  '.m4a': 'ipod', '.aac': 'adts', '.ts': 'mpegts', '.m2ts': 'mpegts', '.gif': 'gif',
  '.wmv': 'asf', '.flv': 'flv'
};

function normalizeExitCode(code) {
  if (code == null || !Number.isFinite(Number(code))) return -1;
  const n = Number(code) | 0; // Windows may report unsigned 4294967294 -> -2
  return n;
}

// L-05: never let a superseded encoder clean up the same <out>.part while the
// next one is starting. Kill it and wait (bounded) for its close handler.
function stopRunningExport() {
  if (!exportProc) return Promise.resolve();
  const prev = exportProc;
  prev.killedByUser = true;
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 3000);
    prev.once('close', done);
    prev.once('error', done);
    try { prev.kill('SIGKILL'); } catch (e) { done(); }
  });
}

handle('export:start', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const args = Array.isArray(p.args) ? p.args.slice() : [];
  const filterScript = typeof p.filterScript === 'string' && p.filterScript.length ? p.filterScript : null;
  const totalDuration = Number(p.totalDuration);
  const originalJoinedLength = args.join(' ').length;

  // supersede any running export and wait for it to finish its own cleanup
  await stopRunningExport();

  // output path is the last non-flag argument unless supplied explicitly
  let outPath = typeof p.outPath === 'string' && p.outPath ? p.outPath : null;
  if (outPath) {
    if (args.length && args[args.length - 1] === outPath) args.pop();
  } else if (args.length && typeof args[args.length - 1] === 'string' && !args[args.length - 1].startsWith('-')) {
    outPath = args.pop();
  }
  if (!outPath) {
    return { code: -1, canceled: false, stderr: '', error: 'export:start requires an output path' };
  }
  const partPath = outPath + '.part';

  // pull the filter graph out of args (or accept filterScript from exporter)
  let graph = filterScript;
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '-filter_complex') {
      if (!graph) graph = args[i + 1];
      args.splice(i, 2);
      break;
    }
    if (args[i] === '-filter_complex_script') {
      if (!graph) { try { graph = fs.readFileSync(args[i + 1], 'utf8'); } catch (e) {} }
      args.splice(i, 2);
      break;
    }
  }

  const useScript = !!filterScript || originalJoinedLength > 30000;
  let filterFile = null;
  const cleanupFilterFile = () => {
    if (filterFile) { try { fs.unlinkSync(filterFile); } catch (e) {} filterFile = null; }
  };
  const removePart = () => { try { fs.unlinkSync(partPath); } catch (e) {} };

  try {
    if (useScript && graph) {
      const tempRoot = path.join(app.getPath('userData'), 'temp');
      fs.mkdirSync(tempRoot, { recursive: true });
      filterFile = path.join(tempRoot, `filter-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.txt`);
      fs.writeFileSync(filterFile, graph, 'utf8');
      args.push('-filter_complex_script', filterFile);
    } else if (graph) {
      args.push('-filter_complex', graph);
    }

    const fmt = FORMAT_BY_EXT[path.extname(outPath).toLowerCase()];
    if (fmt) args.push('-f', fmt);
    args.push(partPath);

    const fullArgs = ['-progress', 'pipe:1', '-nostats', '-y', ...args];
    let proc;
    try {
      proc = spawn(ffmpegPath, fullArgs, { windowsHide: true });
    } catch (err) {
      cleanupFilterFile();
      removePart();
      return { code: -1, canceled: false, stderr: '', error: 'ffmpeg failed to start: ' + String((err && err.message) || err) };
    }

    exportProc = proc;
    let buf = '';
    let errBuf = '';
    const errLog = path.join(app.getPath('userData'), 'ffmpeg-last-error.log');

    const onData = (chunk) => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      let outMs = null;
      for (const line of lines) {
        const t = line.trim();
        if (t.startsWith('out_time_ms=')) {
          const n = Number(t.slice('out_time_ms='.length).trim());
          outMs = Number.isFinite(n) && n >= 0 ? n : null;
        } else if (t === 'progress=end' || t === 'progress=continue') {
          if (outMs != null && mainWindow && !mainWindow.isDestroyed() && exportProc === proc) {
            let seconds = outMs / 1e6;
            let pct = null;
            if (Number.isFinite(seconds) && seconds >= 0) {
              if (Number.isFinite(totalDuration) && totalDuration > 0) {
                seconds = Math.min(seconds, totalDuration);
                pct = Math.max(0, Math.min(100, (seconds / totalDuration) * 100));
              }
              mainWindow.webContents.send('export:progress', { seconds, total: totalDuration, pct });
            }
          }
          outMs = null;
        }
      }
    };
    if (proc.stdout) proc.stdout.on('data', onData);
    if (proc.stderr) proc.stderr.on('data', (d) => { errBuf = (errBuf + d.toString()).slice(-6000); });

    return await new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (exportProc === proc) exportProc = null;
        cleanupFilterFile();
        resolve(result);
      };

      proc.on('close', (code) => {
        const wasCancel = proc.killedByUser === true;
        const norm = normalizeExitCode(code);
        if (wasCancel) {
          removePart();
          finish({ code: norm, canceled: true, stderr: errBuf.slice(-3000), error: null });
          return;
        }
        if (norm === 0) {
          try {
            fs.renameSync(partPath, outPath);
            finish({ code: 0, canceled: false, stderr: errBuf.slice(-3000), error: null });
          } catch (err) {
            removePart();
            finish({ code: -1, canceled: false, stderr: errBuf.slice(-3000), error: 'failed to finalize output: ' + String((err && err.message) || err) });
          }
          return;
        }
        removePart();
        try { fs.writeFileSync(errLog, errBuf); } catch (e) {}
        finish({ code: norm, canceled: false, stderr: errBuf.slice(-3000), error: `ffmpeg exited with code ${norm}` });
      });

      proc.on('error', (err) => {
        removePart();
        finish({ code: -1, canceled: proc.killedByUser === true, stderr: errBuf.slice(-3000), error: 'ffmpeg failed to start: ' + String((err && err.message) || err) });
      });
    });
  } catch (err) {
    cleanupFilterFile();
    removePart();
    return { code: -1, canceled: false, stderr: '', error: String((err && err.message) || err) };
  }
});

handle('export:cancel', async () => {
  if (exportProc) {
    exportProc.killedByUser = true;
    try { exportProc.kill('SIGKILL'); } catch (e) {}
  }
  return true;
});

handle('app:version', () => app.getVersion());
handle('paths:userData', () => app.getPath('userData'));

handle('record:save', async (_e, { data, ext }) => {
  const dir = path.join(app.getPath('userData'), 'recordings');
  fs.mkdirSync(dir, { recursive: true });
  const safeExt = String(ext == null ? 'webm' : ext).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'webm';
  const p = path.join(dir, `voice-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${safeExt}`);
  await fs.promises.writeFile(p, Buffer.from(data));
  return p;
});

// ---------- creator extras: bundled fonts, stills, cards, waveforms, session ----------
const BUNDLED_FONTS = ['Fredoka.ttf', 'Sniglet-ExtraBold.ttf', 'Nunito.ttf'];

// ffmpeg cannot read inside app.asar, so the OFL fonts are copied to userData
// on first use and every filter graph points at that plain directory.
handle('app:fontDir', async () => {
  try {
    const src = path.join(__dirname, 'renderer', 'assets', 'fonts');
    const dest = path.join(app.getPath('userData'), 'fonts');
    fs.mkdirSync(dest, { recursive: true });
    for (const file of BUNDLED_FONTS) {
      const from = path.join(src, file);
      const to = path.join(dest, file);
      try {
        const a = fs.statSync(from);
        const b = fs.existsSync(to) ? fs.statSync(to) : null;
        if (!b || b.size !== a.size) fs.copyFileSync(from, to);
      } catch (e) { /* a missing font just falls back to Arial */ }
    }
    return dest;
  } catch (e) {
    return null;
  }
});

// Save the current preview frame (thumbnail / cover art).
handle('dialog:saveFrame', async (_e, defaultName) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Frame / Thumbnail',
    defaultPath: defaultName || 'thumbnail.png',
    filters: [
      { name: 'PNG image', extensions: ['png'] },
      { name: 'JPEG image', extensions: ['jpg', 'jpeg'] }
    ]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return r.filePaths[0];
});

handle('frame:write', async (_e, { p, data }) => {
  if (typeof p !== 'string' || !p) throw new Error('frame:write requires a path');
  const buf = Buffer.from(String(data || '').replace(/^data:image\/[a-z+]+;base64,/, ''), 'base64');
  if (!buf.length) throw new Error('frame:write received no image data');
  await fs.promises.writeFile(p, buf);
  return true;
});

// Generated title cards (intro / outro / link-in-bio cards) become normal media.
// S41 (task-80 item 2): JPEG cover writes. The payload gains an optional
// `format` hint ('jpeg' | 'jpg' | 'png'; absent = the frozen PNG behavior).
// The QUALITY lever stays in the renderer - canvas.toDataURL('image/jpeg', q)
// is exactly what the covers.js S35 budget walk (nextCoverExportQuality)
// drives - so main.js only picks the extension. The magic bytes (FF D8 FF)
// decide the real extension so the file never lies about its format; a
// format "jpeg" hint over non-JPEG bytes is a caller error and throws (the
// renderer owns both sides of the contract). Every pre-S41 caller sends
// canvas PNG dataURLs, so they keep landing as .png exactly as before.
handle('media:saveCard', async (_e, { data, name, format }) => {
  const dir = path.join(app.getPath('userData'), 'cards');
  fs.mkdirSync(dir, { recursive: true });
  const safe = String(name || 'card').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'card';
  const buf = Buffer.from(String(data || '').replace(/^data:image\/[a-z+]+;base64,/, ''), 'base64');
  if (!buf.length) throw new Error('media:saveCard received no image data');
  const isJpeg = buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
  const wantJpeg = format === 'jpeg' || format === 'jpg';
  if (wantJpeg && !isJpeg) throw new Error('media:saveCard format "jpeg" received non-JPEG image data');
  const ext = isJpeg ? 'jpg' : 'png';
  const p = path.join(dir, `${safe}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`);
  await fs.promises.writeFile(p, buf);
  return p;
});

// Audio waveform picture for the timeline (cached per media id).
handle('media:waveform', async (_e, { src, mediaId }) => {
  if (typeof src !== 'string' || !src) return null;
  const dir = path.join(app.getPath('userData'), 'waves');
  fs.mkdirSync(dir, { recursive: true });
  const safe = String(mediaId || '').replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 80) || crypto.randomBytes(6).toString('hex');
  const outPath = path.join(dir, safe + '.png');
  try {
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 200) return outPath;
  } catch (e) { /* regenerate */ }
  const args = ['-v', 'error', '-i', src, '-filter_complex', '[0:a]showwavespic=s=1200x160:colors=#ffffff[v]', '-map', '[v]', '-frames:v', '1', '-y', outPath];
  const { code } = await runProcess(ffmpegPath, args);
  return code === 0 ? outPath : null;
});

// Auto-cut silence detection (S1-A). Minimal silencedetect-stderr parser kept in
// sync with renderer/js/autocut.js parseSilenceDetect; duplicated here because
// main.js is CommonJS and never loads renderer modules (packaged builds keep
// renderer/js inside app.asar, where ESM dynamic import is unreliable).
function parseSilenceDetect(text, opts = {}) {
  const out = [];
  let pendingStart = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const startM = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/);
    const endM = line.match(/silence_end:\s*(-?\d+(?:\.\d+)?)/);
    if (startM) {
      const s = parseFloat(startM[1]);
      if (Number.isFinite(s)) pendingStart = s;
    }
    if (endM) {
      const e = parseFloat(endM[1]);
      if (pendingStart !== null && Number.isFinite(e) && e > pendingStart) {
        out.push({ start: pendingStart, end: e, duration: e - pendingStart });
      }
      pendingStart = null;
    }
  }
  // A trailing silence (no matching silence_end) is closed at the media duration
  // when known — mirrors renderer/js/autocut.js parseSilenceDetect.
  const mediaDuration = Number.isFinite(Number(opts.mediaDuration)) ? Number(opts.mediaDuration) : null;
  if (pendingStart !== null && mediaDuration !== null && mediaDuration > pendingStart) {
    out.push({ start: pendingStart, end: mediaDuration, duration: mediaDuration - pendingStart });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

handle('media:silences', async (_e, { src, thresholdDb, minSilenceSec, mediaDuration }) => {
  if (typeof src !== 'string' || !src || !path.isAbsolute(src)) {
    throw new Error('media:silences requires an absolute local media path');
  }
  const db = Number.isFinite(Number(thresholdDb)) ? Number(thresholdDb) : -35;
  const min = Number.isFinite(Number(minSilenceSec)) ? Number(minSilenceSec) : 0.5;
  const args = ['-hide_banner', '-i', src, '-af', `silencedetect=noise=${db}dB:d=${min}`, '-f', 'null', '-'];
  const { code, stderr } = await runProcess(ffmpegPath, args);
  if (code !== 0) throw new Error('silencedetect failed: ' + String(stderr).slice(-400));
  return { silences: parseSilenceDetect(stderr, { mediaDuration }) };
});

// Scene-change detection (S3-A). Minimal showinfo-stderr parser kept in sync with
// renderer/js/scenes.js parseSceneShowinfo; duplicated here because main.js is
// CommonJS and never loads renderer modules (packaged builds keep renderer/js
// inside app.asar, where ESM dynamic import is unreliable).
function parseSceneShowinfo(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const timeM = line.match(/pts_time:\s*(-?\d+(?:\.\d+)?)/);
    if (!timeM) continue;
    const time = parseFloat(timeM[1]);
    if (!Number.isFinite(time)) continue;
    // Newer builds attach the select filter's scene score to the frame metadata;
    // absent on many builds (e.g. FFmpeg 6.1) -> null, which is normal.
    const scoreM = line.match(/(?:lavfi\.(?:scene|scd)\.score|scene_score):\s*(-?\d+(?:\.\d+)?)/);
    const scoreRaw = scoreM ? parseFloat(scoreM[1]) : NaN;
    out.push({ time, score: Number.isFinite(scoreRaw) ? scoreRaw : null });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

handle('media:scenes', async (_e, { src, threshold, mediaDuration }) => {
  if (typeof src !== 'string' || !src || !path.isAbsolute(src)) {
    throw new Error('media:scenes requires an absolute local media path');
  }
  // mediaDuration is informational only (scene detection has no trailing case).
  let th = Number.isFinite(Number(threshold)) ? Number(threshold) : 0.35;
  th = Math.min(1, Math.max(0, th));
  // The comma inside gt(scene,T) must be backslash-escaped in the filtergraph.
  const args = ['-hide_banner', '-i', src, '-vf', `select='gt(scene\\,${th})',showinfo`, '-f', 'null', '-'];
  const { code, stderr } = await runProcess(ffmpegPath, args);
  if (code !== 0) throw new Error('scene detection failed: ' + String(stderr).slice(-400));
  return { scenes: parseSceneShowinfo(stderr) };
});

// Color Studio frame statistics (Sprint 10B): one signalstats sample at a
// seek time for the ✨ Auto color button. Minimal metadata parser - single
// source of truth (the renderer receives PARSED NUMBERS over IPC, so unlike
// the silencedetect/showinfo mirrors above there is no renderer twin to keep
// in sync; the lavfi.signalstats.* key names below are the metadata=print
// output, verified by running the exact command against the bundled
// FFmpeg 6.1.1-essentials build). Keep the key list in sync with what
// signalstats emits if the filter ever renames a metadata key.
// >>> signalstats parser (kept in sync: FFmpeg signalstats/metadata=print keys) >>>
function parseSignalStats(text) {
  // FIRST frame block wins: '-frames:v 1' still lets the filtergraph read a
  // few frames ahead (measured: ~18 metadata blocks on a 10s clip), so the
  // stream can carry more than one frame - the first block is the seek point.
  const out = { yAvg: null, yMin: null, yMax: null, saturationAvg: null };
  const keys = { YAVG: 'yAvg', YMIN: 'yMin', YMAX: 'yMax', SATAVG: 'saturationAvg' };
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/lavfi\.signalstats\.([A-Z]+)=(-?\d+(?:\.\d+)?)/);
    if (!m) continue;
    const field = keys[m[1]];
    if (!field || out[field] !== null) continue; // unknown key, or a later frame
    const v = parseFloat(m[2]);
    if (Number.isFinite(v)) out[field] = v;
  }
  return out;
}
// <<< signalstats parser <<<

handle('media:colorstats', async (_e, { src, time }) => {
  // same absolute-local-path policy as media:silences / media:scenes
  if (typeof src !== 'string' || !src || !path.isAbsolute(src)) {
    throw new Error('media:colorstats requires an absolute local media path');
  }
  // time: finite and >= 0, clamped to a sane maximum (1e7 s ~ 115 days beats
  // any real clip; junk input falls back to 0 like the silences defaults).
  let t = Number.isFinite(Number(time)) ? Number(time) : 0;
  t = Math.min(1e7, Math.max(0, t));
  // metadata=print:file=- writes the frame metadata to STDOUT (verified on the
  // bundled build; the default metadata=print would go to stderr instead).
  const args = ['-hide_banner', '-ss', String(t), '-i', src, '-frames:v', '1',
    '-vf', 'signalstats,metadata=print:file=-', '-f', 'null', '-'];
  const { code, stdout, stderr } = await runProcess(ffmpegPath, args);
  if (code !== 0) throw new Error('colorstats failed: ' + String(stderr).slice(-400));
  const stats = parseSignalStats(stdout);
  const any = (s) => s.yAvg !== null || s.yMin !== null || s.yMax !== null || s.saturationAvg !== null;
  // stderr fallback: a build that routes metadata=print to stderr (the
  // pre-6.1 default) still parses; nothing lost when stdout already has it.
  if (!any(stats)) {
    const fallback = parseSignalStats(stderr);
    if (any(fallback)) return fallback;
  }
  return stats;
});

// ---------- encoder catalog probe (Sprint 15B, task-32) ----------
// The export dialog's encoder select is populated from here. Strategy chosen
// (and why): a minimal CJS MIRROR of the probe/parse/rank logic rather than
// spawning `node -e` - main.js is CommonJS and never loads renderer modules
// (packaged builds keep renderer/js inside app.asar, where ESM dynamic import
// is unreliable; same policy as the showinfo/signalstats/proxyCacheName
// mirrors), runProcess already captures stdout/stderr like every other media
// handler, and a second process would add spawn+quoting fragility for zero
// benefit. The mirror covers ONLY what the dialog needs: the video-encoder
// line parser, the hardware preference order, and a vendor tag per encoder.
// Sprint 15D follow-up B (task-41): hardware membership now follows the
// encoders.js HW_PREFERENCE_ALL semantics (the frozen H.264 block first, then
// HEVC, then AV1) so the extended families reach the dialog; the parse/rank
// faithfulness against encoders.js is pinned by tests/encoders.test.mjs.
// >>> encoder probe mirror (kept in sync: renderer/js/encoders.js) >>>
// Sprint 15D (task-41): mirrors encoders.js HW_HEVC_PREFERENCE +
// HW_AV1_PREFERENCE + HW_PREFERENCE_ALL ([...HW_PREFERENCE, ...HEVC, ...AV1]).
// The H.264 block of the list is the frozen encoders.js HW_PREFERENCE order
// (bestEncoder/auto keep ranking H.264-only; the extended families are opt-in
// and never win Auto - see renderer/js/app.js). Sprint 26A (task-55):
// hevc_amf/av1_amf join at the end of their family blocks (after their H.264
// AMF sibling, which sits in the frozen H.264 block that always comes first).
const ENCODER_HW_HEVC_PREFERENCE_MIRROR = ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'];
const ENCODER_HW_AV1_PREFERENCE_MIRROR = ['av1_nvenc', 'av1_qsv', 'av1_amf'];
const ENCODER_HW_PREFERENCE_ALL_MIRROR = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi', 'h264_videotoolbox', ...ENCODER_HW_HEVC_PREFERENCE_MIRROR, ...ENCODER_HW_AV1_PREFERENCE_MIRROR];
// Same tolerant line pattern as encoders.js ENCODER_LINE_RE: 6 capability
// chars, the encoder name, free-form description. Video encoders only.
const ENCODER_LINE_RE_MIRROR = /^\s*([A-Z.#]{6})\s+([A-Za-z][A-Za-z0-9_.-]*)\s*(.*)$/;
const ENCODER_VENDORS_MIRROR = {
  h264_nvenc: ['nvidia'],
  h264_qsv: ['intel'],
  h264_amf: ['amd'],
  h264_vaapi: ['generic'],
  h264_videotoolbox: ['apple'],
  // Sprint 15D: the extended hardware variants reuse their vendor's tag.
  hevc_nvenc: ['nvidia'],
  av1_nvenc: ['nvidia'],
  hevc_qsv: ['intel'],
  av1_qsv: ['intel'],
  // Sprint 26A (task-55): AMF HEVC/AV1 reuse the AMD tag (amf -> amd).
  hevc_amf: ['amd'],
  av1_amf: ['amd']
};

function parseEncodersMirror(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = ENCODER_LINE_RE_MIRROR.exec(line);
    if (!m) continue;
    const [, flags, name] = m;
    if (!flags.includes('V')) continue; // audio/subtitle/caption encoders are not candidates
    out.push({ name, flags });
  }
  return out;
}

// Dialog list shape (kept in sync: renderer/js/encoders.js ranking +
// main.js media:encoders handler contract): hardware entries first ordered by
// HW_PREFERENCE_ALL (H.264 block, then HEVC, then AV1), everything else after
// in `ffmpeg -encoders` order (software: libx264, libx265, libsvtav1, ...),
// deduped by name. Pure - pinned against encoders.js by tests/encoders.test.mjs.
function buildEncoderListMirror(parsed) {
  // Defensive like encoders.js rankHardwareEncoders: non-array input yields
  // an empty list (the handler always passes parseEncodersMirror output).
  const list0 = Array.isArray(parsed) ? parsed : [];
  const rank = new Map(ENCODER_HW_PREFERENCE_ALL_MIRROR.map((n, i) => [n, i]));
  const hw = list0.filter(e => rank.has(e.name))
    .sort((a, b) => rank.get(a.name) - rank.get(b.name));
  const seen = new Set();
  const list = [];
  for (const e of hw.concat(list0)) {
    if (seen.has(e.name)) continue;
    seen.add(e.name);
    list.push({
      id: e.name,
      name: e.name,
      type: rank.has(e.name) ? 'hw' : 'sw',
      vendors: ENCODER_VENDORS_MIRROR[e.name] || []
    });
  }
  return list;
}
// <<< encoder probe mirror <<<

// Probe result cached per app session: the bundled ffmpeg binary cannot change
// while the app runs, so one probe per session is enough. A FAILED probe is
// deliberately NOT cached - a transient ffmpeg hiccup must be able to recover
// on the next dialog open.
let encodersProbeCache = null;

// Response shape (consumed by renderer/js/app.js):
// { encoders: [{ id, name, type: 'hw'|'sw', vendors: string[] }], error }
// - hardware encoders first, ordered by the extended HW preference
//   (HW_PREFERENCE_ALL: frozen H.264 block, then HEVC, then AV1 - Sprint
//   15D follow-up B);
// - software encoders after, in `ffmpeg -encoders` order (libx264, libx265,
//   libsvtav1 included);
// - `error` is null on success, a short message when the probe failed (the
//   handler never throws: the dialog degrades to its static Auto/x264 options).
handle('media:encoders', async () => {
  if (encodersProbeCache) return encodersProbeCache;
  const { code, stdout, stderr } = await runProcess(ffmpegPath, ['-hide_banner', '-encoders']);
  if (code !== 0) {
    return { encoders: [], error: 'encoder probe failed: ' + String(stderr).slice(-300) };
  }
  encodersProbeCache = { encoders: buildEncoderListMirror(parseEncodersMirror(stdout)), error: null };
  return encodersProbeCache;
});

// ---------- proxy media (Sprint 8A): low-res preview proxies ----------
// Heavy/4K footage is previewed (and thumbnailed when the import-time thumb
// never landed) from a 480p H.264 proxy rendered into userData/proxies; the
// export always uses the ORIGINAL files - proxies are preview-only.
// Cache file name = FNV-1a 64 over "normalized-src|size|mtimeMs".
// >>> proxyCacheName mirror (renderer/js/store.js) >>>
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;
function fnv1a64(str) {
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i));
    h = (h * FNV_PRIME) & FNV_MASK;
  }
  return h;
}
function proxyCacheName(src, stat) {
  const p = String(src == null ? '' : src).replace(/\\/g, '/');
  const size = stat && Number.isFinite(Number(stat.size)) ? Number(stat.size) : -1;
  const mtime = stat && Number.isFinite(Number(stat.mtimeMs)) ? Number(stat.mtimeMs) : -1;
  return fnv1a64(`${p}|${size}|${mtime}`).toString(16).padStart(16, '0') + '.mp4';
}
// <<< proxyCacheName mirror <<<
// The same duplication policy as the silencedetect/showinfo/SFX mirrors above:
// main.js is CommonJS and never loads renderer ESM modules; the mirror is
// pinned behaviourally by tests/proxy.test.mjs (it extracts the marked block
// and compares against the store.js export on live vectors).

// In-flight renders keyed by output path: two media items sharing one source
// file (or two windows racing) must not fight over the same <hash>.part file.
const proxyRenders = new Map();

handle('media:proxy', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const src = typeof p.src === 'string' ? p.src : '';
  // same absolute-local-path policy as media:silences / media:scenes
  if (!src || !path.isAbsolute(src)) {
    throw new Error('media:proxy requires an absolute local media path');
  }
  // mediaId is only a caller-correlation hint: the cache key is the source
  // content hash, so no renderer-supplied string ever reaches the filesystem.
  // (An optional outPath override was left out of v1 on purpose - the cache
  // is the only destination, which keeps confinement trivial.)
  const dir = path.join(app.getPath('userData'), 'proxies');
  fs.mkdirSync(dir, { recursive: true });
  let st = null;
  try { st = fs.statSync(src); } catch (e) { /* name falls back to -1 fields */ }
  const outPath = path.join(dir, proxyCacheName(src, st));
  const cacheHit = () => {
    try { const s = fs.statSync(outPath); return s.isFile() && s.size > 0; } catch (e) { return false; }
  };
  if (cacheHit()) return { outPath, cached: true, seconds: 0 };

  const pending = proxyRenders.get(outPath);
  if (pending) {
    // wait for the in-flight render of the same cache file, then reuse it
    try { await pending; } catch (e) { /* it failed: render again below */ }
    if (cacheHit()) return { outPath, cached: true, seconds: 0 };
  }

  const t0 = Date.now();
  const job = (async () => {
    // Keep the source frame rate when it is cheap to probe (one ffprobe
    // spawn, same parse as probeMedia); anything unusable falls back to 30.
    let fps = 30;
    try {
      const probe = await runProcess(ffprobePath, ['-v', 'quiet', '-print_format', 'json', '-show_streams', src]);
      if (probe.code === 0) {
        const info = JSON.parse(probe.stdout);
        const v = (Array.isArray(info.streams) ? info.streams : []).find(s => s.codec_type === 'video');
        if (v && typeof v.avg_frame_rate === 'string' && v.avg_frame_rate.includes('/')) {
          const [n, d] = v.avg_frame_rate.split('/').map(Number);
          if (d > 0 && n > 0 && Number.isFinite(n / d) && n / d > 0 && n / d <= 240) fps = n / d;
        }
      }
    } catch (e) { /* default 30 */ }
    const partPath = outPath + '.part';
    // '-f mp4' is mandatory: the .part extension is not a known muxer name
    // (the same reason export:start forces the format before the part path).
    // '-nostats' keeps runProcess' stderr buffer small on long transcodes.
    const args = ['-hide_banner', '-nostats', '-y', '-i', src,
      '-vf', 'scale=-2:480',
      '-r', String(Math.round(fps * 1000) / 1000),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28',
      '-an', '-movflags', '+faststart',
      '-f', 'mp4', partPath];
    const { code, stderr } = await runProcess(ffmpegPath, args);
    if (code !== 0) {
      try { fs.unlinkSync(partPath); } catch (e) {}
      throw new Error('proxy render failed: ' + String(stderr).slice(-400));
    }
    try {
      fs.renameSync(partPath, outPath); // atomic finalize (export:start pattern)
    } catch (err) {
      try { fs.unlinkSync(partPath); } catch (e) {}
      throw new Error('failed to finalize proxy: ' + String((err && err.message) || err));
    }
    return { outPath, cached: false, seconds: Math.max(0, (Date.now() - t0) / 1000) };
  })();
  proxyRenders.set(outPath, job);
  try {
    return await job;
  } finally {
    if (proxyRenders.get(outPath) === job) proxyRenders.delete(outPath);
  }
});

// ---------- SFX synthesis (Sprint 5, Audio Polish Kit) ----------
// The synth specs MIRROR renderer/js/sfx.js (default build(): volume 1, pitch
// 1). main.js is CommonJS and never loads renderer ESM modules (packaged
// builds keep renderer/js inside app.asar, where ESM dynamic import is
// unreliable) - the same duplication policy as the silencedetect/showinfo
// parsers above. tests/sfx.test.mjs pins this mirror against the ESM module,
// so the two can never drift silently. Keep ids, lavfi inputs and filter
// chains in sync with renderer/js/sfx.js.
const SFX_SPECS = {
  whoosh: {
    duration: 1.0,
    inputs: [
      'anoisesrc=color=pink:duration=0.8:amplitude=1:seed=11',
      'anoisesrc=color=pink:duration=0.8:amplitude=1:seed=29'
    ],
    filter: `[0:a]highpass=f=120,lowpass=f=520[nl];[1:a]highpass=f=1400,lowpass=f=4200[nh];[nl][nh]acrossfade=d=0.6:c1=tri:c2=tri,volume=eval=frame:volume='min(1,t/0.22)*exp(-1.7*t)',volume=3,afade=t=out:st=0.9:d=0.1,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000[sfxout]`
  },
  pop: {
    duration: 0.25,
    inputs: [
      `aevalsrc='0.85*sin(2*PI*((500/9)*(1-exp(-9*t))+120*t))*exp(-12*t)':d=0.25:s=44100`
    ],
    filter: '[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000[sfxout]'
  },
  ding: {
    duration: 1.4,
    inputs: [
      `aevalsrc='0.6*sin(2*PI*880*t)':d=1.4:s=44100`,
      `aevalsrc='0.35*sin(2*PI*1318.5*t)':d=1.4:s=44100`
    ],
    filter: `[0:a]volume=eval=frame:volume='exp(-3.2*t)'[d0];[1:a]volume=eval=frame:volume='0.85*exp(-4.4*t)'[d1];[d0][d1]amix=inputs=2:normalize=0:duration=longest,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000[sfxout]`
  },
  rise: {
    duration: 1.2,
    inputs: [
      `aevalsrc='0.75*sin(2*PI*((180/1.6)*(exp(1.6*t)-1)))*min(1,t/0.3)*exp(-0.3*t)':d=1.2:s=44100`
    ],
    filter: '[0:a]afade=t=out:st=1.05:d=0.15,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000[sfxout]'
  },
  click: {
    duration: 0.25,
    inputs: [
      'anoisesrc=color=white:duration=0.25:amplitude=1:seed=42'
    ],
    filter: `[0:a]highpass=f=1200,lowpass=f=9000,volume=eval=frame:volume='0.8*exp(-26*t)',afade=t=out:st=0.18:d=0.07,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000[sfxout]`
  },
  swipe: {
    duration: 0.45,
    inputs: [
      'anoisesrc=color=pink:duration=0.35:amplitude=1:seed=17',
      'anoisesrc=color=pink:duration=0.35:amplitude=1:seed=53'
    ],
    filter: `[0:a]highpass=f=200,lowpass=f=900[nl];[1:a]highpass=f=1800,lowpass=f=5200[nh];[nl][nh]acrossfade=d=0.25:c1=tri:c2=tri,volume=eval=frame:volume='min(1,t/0.07)*exp(-4.5*t)',volume=3,afade=t=out:st=0.38:d=0.07,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000[sfxout]`
  }
};

handle('sfx:generate', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const id = p.id;
  // tiny inline validation, same policy as the silences/scenes handlers:
  // exact match against the mirrored pack keys, nothing else is ever trusted.
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(SFX_SPECS, id)) {
    throw new Error(`unknown sfx id: ${String(id == null ? '' : id).slice(0, 40)}`);
  }
  const outPath = typeof p.outPath === 'string' ? p.outPath.trim() : '';
  if (!outPath) throw new Error('sfx:generate requires an output path');
  // confinement like media:thumb / record:save / media:saveCard: generated
  // media may only land inside the app's userData tree.
  const userData = path.resolve(app.getPath('userData'));
  const outResolved = path.resolve(outPath);
  if (!isInsideDir(userData, outResolved)) {
    throw new Error('sfx output must live inside the app userData directory');
  }
  if (path.extname(outResolved).toLowerCase() !== '.wav') {
    throw new Error('sfx output must be a .wav file');
  }
  const spec = SFX_SPECS[id];
  fs.mkdirSync(path.dirname(outResolved), { recursive: true });
  const args = ['-hide_banner'];
  for (const input of spec.inputs) args.push('-f', 'lavfi', '-i', input);
  args.push('-filter_complex', spec.filter, '-map', '[sfxout]', '-c:a', 'pcm_s16le', '-y', outResolved);
  const { code, stderr } = await runProcess(ffmpegPath, args);
  if (code !== 0) throw new Error('sfx render failed: ' + String(stderr).slice(-400));
  return { outPath: outResolved, seconds: spec.duration };
});

// ---------- ASR audio export (Sprint 34, task-70) ----------
// The GUI's 🎙 Prepare audio for ASR button: renders one media's audio to a
// 48 kHz mono WAV (pcm_s16le) for an EXTERNAL local ASR (whisper etc.) - no
// model is bundled, the wav is the hand-off. Same confinement as sfx:generate:
// the output may only land inside the app userData tree and must be a .wav.
// The source must be an absolute local media path (the media:silences /
// media:scenes policy) - the renderer passes media.path straight through.
handle('media:exportAudio', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const src = typeof p.src === 'string' ? p.src.trim() : '';
  if (!src || !path.isAbsolute(src)) {
    throw new Error('media:exportAudio requires an absolute local media path');
  }
  if (!fs.existsSync(src)) {
    throw new Error('media:exportAudio: source file not found: ' + src.slice(-200));
  }
  const outPath = typeof p.outPath === 'string' ? p.outPath.trim() : '';
  if (!outPath) throw new Error('media:exportAudio requires an output path');
  const userData = path.resolve(app.getPath('userData'));
  const outResolved = path.resolve(outPath);
  if (!isInsideDir(userData, outResolved)) {
    throw new Error('ASR audio output must live inside the app userData directory');
  }
  if (path.extname(outResolved).toLowerCase() !== '.wav') {
    throw new Error('ASR audio output must be a .wav file');
  }
  fs.mkdirSync(path.dirname(outResolved), { recursive: true });
  const args = ['-hide_banner', '-nostats', '-y', '-i', src,
    '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', outResolved];
  const { code, stderr } = await runProcess(ffmpegPath, args);
  if (code !== 0) throw new Error('ASR audio export failed: ' + String(stderr).slice(-400));
  return { outPath: outResolved };
});

// ---------- motion analysis (Sprint 41, task-80 item 5) ----------
// Deterministic column-energy motion analysis for the Shorts reframe bias
// (the engine half is highlights.js: columnEnergyFromGrayFrames ->
// centroidFromColumnEnergy -> motionBiasFromCentroid; this handler ships the
// bytes). COST (documented per task-80): ffmpeg decodes the source ONCE over
// a bounded [-ss, -ss -t] window and emits N downscaled GRAYSCALE frames
// (32x18 default - the MOTION_ANALYSIS_DEFAULTS contract in highlights.js)
// as rawvideo. 32x18 gray x 12 frames = 6.75 KB regardless of source
// resolution; the decode is the real cost and the 30s timeout bounds a
// wedged child. BINARY-SAFETY note: runProcess/runProcessTimeout accumulate
// stdout as UTF-8 strings, which would corrupt raw bytes - so the frames
// land in a temp file inside userData (the sfx/tts confinement tree), are
// read back as a Buffer and unlinked before the reply; stdout stays empty
// and the timeout variant is safe here.
handle('motion:analyze', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const src = typeof p.src === 'string' ? p.src.trim() : '';
  if (!src || !path.isAbsolute(src)) {
    throw new Error('motion:analyze requires an absolute local media path');
  }
  if (!fs.existsSync(src)) {
    throw new Error('motion:analyze: source file not found: ' + src.slice(-200));
  }
  const clampInt = (v, lo, hi, dflt) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  };
  const width = clampInt(p.width, 4, 128, 32);
  const height = clampInt(p.height, 4, 128, 18);
  const frames = clampInt(p.frames, 1, 60, 12);
  const startRaw = Number(p.start);
  const start = Number.isFinite(startRaw) && startRaw >= 0 ? startRaw : 0;
  const durRaw = Number(p.duration);
  const duration = Number.isFinite(durRaw) && durRaw > 0
    ? durRaw
    : 10; // MOTION_ANALYSIS_DEFAULTS.defaultWindowSec
  const dir = path.join(app.getPath('userData'), 'motion');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `motion-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.raw`);
  const fps = frames / duration; // the fps filter samples ~`frames` frames across the window
  const args = ['-hide_banner', '-nostats', '-ss', String(start), '-t', String(duration),
    '-i', src, '-vf', `fps=${fps},scale=${width}:${height}`, '-pix_fmt', 'gray',
    '-f', 'rawvideo', '-y', tmp];
  const { code, stderr, timedOut } = await runProcessTimeout(ffmpegPath, args, 30000);
  let bytes = Buffer.alloc(0);
  try {
    if (fs.existsSync(tmp)) bytes = await fs.promises.readFile(tmp);
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* best effort */ }
  }
  if (timedOut) throw new Error('motion analysis timed out (30s)');
  if (code !== 0) throw new Error('motion analysis failed: ' + String(stderr).slice(-400));
  const perFrame = width * height;
  const frameCount = Math.floor(bytes.length / perFrame);
  return {
    width, height,
    frames: frameCount,
    data: frameCount > 0 ? bytes.subarray(0, frameCount * perFrame).toString('base64') : ''
  };
});

// ---------- Voice Kit TTS (Sprint 12A): offline Windows SAPI voiceover ----------
// Two IPC channels back the voiceover feature; both shell out to Windows
// PowerShell (System.Speech is a Windows-only .NET Framework assembly; there
// is no bundled binary and no network). Machine-verified on Windows 11 24H2
// (build 26100, .NET Framework System.Speech 4.8, GAC):
//   - SpeechSynthesizer has NO GetVoices() (that is the newer .NET Core API)
//     and NO Pitch property (members are Rate/State/Voice/Volume only). Its
//     framework enumeration GetInstalledVoices() returns entries with EMPTY
//     VoiceInfo metadata on this build, while the registry tokens under
//     HKLM:\SOFTWARE\Microsoft\Speech\Voices\Tokens carry the full Attributes
//     (Name/Gender/Age/Language) that SelectVoice matches against. Voice
//     enumeration therefore reads the registry directly.
//   - SelectVoice(name) is case-sensitive and throws on unknown/disabled
//     names: the speak script catches that and falls back to the default
//     voice, reported through the NOVACUT_TTS marker line.
//   - SpeakSsml is unusable as a pitch route: its <speak lang=...> validation
//     rejects every culture on a TTS-only stack (verified: en-US, 409, zh-TW,
//     zh, en all rejected), so pitch rides an FFmpeg post-pass instead
//     (applyTtsPitchShift below; skipped entirely at pitch 0).
// Single-speaker caveat: SAPI speaks one voice at a time - fine for voiceover.

const TTS_VOICES_TIMEOUT_MS = 15000;

// >>> Voice Kit text sanitize/normalize mirror (renderer/js/tts.js) >>>
// main.js is CommonJS and never loads renderer modules (packaged builds keep
// renderer/js inside app.asar, where ESM dynamic import is unreliable), so the
// minimal TTS text rules are duplicated here. Keep the regexes, bounds and
// warning wording in sync with renderer/js/tts.js - tests/tts.test.mjs pins
// the module side; this block is the engine side.
const TTS_DEFAULTS = { rate: 0, pitch: 0 };
const TTS_MAX_CHARS = 5000;
const TTS_EMPHASIS_SPAN_RE = /(?<![\p{L}\p{N}])\*(?!\s)((?:[^\s*]|[^*\n]*[^\s*]))\*(?![\p{L}\p{N}])/gu;

function sanitizeTtsText(text) {
  const warnings = [];
  let s;
  try {
    s = String(text == null ? '' : text);
  } catch (e) {
    return { text: '', warnings: ['unusable text input'] };
  }
  const hadInput = s.length > 0;
  s = s.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = s.replace(TTS_EMPHASIS_SPAN_RE, '$1');
  s = s.replace(/\*/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  const cps = [...s];
  if (cps.length > TTS_MAX_CHARS) {
    s = cps.slice(0, TTS_MAX_CHARS).join('');
    warnings.push(`text truncated to ${TTS_MAX_CHARS} characters`);
  }
  if (!s && hadInput) warnings.push('no speakable text left after sanitization');
  return { text: s, warnings };
}

function normalizeTtsOpts(opts) {
  const o = (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
  const warnings = [];
  const pickInt = (raw, fallback, name) => {
    if (raw === undefined || raw === null) return fallback;
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) {
      warnings.push(`invalid ${name} - using ${fallback}`);
      return fallback;
    }
    return Math.min(10, Math.max(-10, n));
  };
  const rate = pickInt(o.rate, TTS_DEFAULTS.rate, 'rate');
  const pitch = pickInt(o.pitch, TTS_DEFAULTS.pitch, 'pitch');
  let voice = null;
  if (typeof o.voice === 'string') {
    const v = o.voice.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120);
    if (v) voice = v;
  } else if (o.voice !== undefined && o.voice !== null) {
    warnings.push('invalid voice - using the default voice');
  }
  return { rate, pitch, voice, warnings };
}
// <<< Voice Kit text sanitize/normalize mirror <<<

// >>> PowerShell TTS scripts (kept in sync: tests/tts.test.mjs runs minimal
// variants of both; the quoting rule for embedded values is psQuote below) >>>
function psQuote(v) {
  // PowerShell single-quoted literal: the only escape is a doubled quote.
  return "'" + String(v == null ? '' : v).replace(/'/g, "''") + "'";
}

// Enumerate installed voices from the SAPI registry tokens (see the section
// header for why GetInstalledVoices() is not used). Each token key carries an
// Attributes subkey: Name/Gender/Age/Language/Vendor/Version. Roots are
// scanned 64-bit first, then the 32-bit hive, then per-user; token key names
// dedupe across roots. Language is an LCID in one of two formats: decimal
// (legacy SAPI tokens, e.g. 1033) or the hex LCID digits read as a plain
// number (Windows 11 voices store 0x404/0x409 as "404"/"409" - verified on
// build 26100, where GetCultureInfo(404) is invalid but 1033 resolves). Both
// readings are tried as candidates; the culture name comes from .NET
// CultureInfo, falling back to the raw attribute value.
function buildTtsVoicesScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}",
    "$roots = @(",
    "  'HKLM:\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens',",
    "  'HKLM:\\SOFTWARE\\Wow6432Node\\Microsoft\\Speech\\Voices\\Tokens',",
    "  'HKCU:\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens'",
    ")",
    "$seen = @{}",
    "$voices = @()",
    "foreach ($root in $roots) {",
    "  if (-not (Test-Path $root)) { continue }",
    "  foreach ($tok in @(Get-ChildItem $root -ErrorAction SilentlyContinue)) {",
    "    $tokName = [string]$tok.PSChildName",
    "    if (-not $tokName -or $seen.ContainsKey($tokName)) { continue }",
    "    $seen[$tokName] = $true",
    "    $attr = $null",
    "    try { $attr = Get-ItemProperty (Join-Path $tok.PSPath 'Attributes') -ErrorAction Stop } catch { $attr = $null }",
    "    $name = ''; $gender = ''; $age = ''; $culture = $null",
    "    if ($attr) {",
    "      $name = [string]$attr.Name",
    "      $gender = [string]$attr.Gender",
    "      $age = [string]$attr.Age",
    "      $lraw = [string]$attr.Language",
    "      if ($lraw) {",
    "        $cands = @()",
    "        $d = 0",
    "        if ([int]::TryParse($lraw, [ref]$d)) { $cands += $d }",
    "        $h = 0",
    "        if ([int]::TryParse($lraw, [System.Globalization.NumberStyles]::HexNumber, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$h)) { $cands += $h }",
    "        foreach ($cand in $cands) {",
    "          if ($cand -le 0) { continue }",
    "          try { $culture = [System.Globalization.CultureInfo]::GetCultureInfo($cand).Name; break } catch { }",
    "        }",
    "        if (-not $culture) { $culture = $lraw }",
    "      }",
    "    }",
    "    if (-not $name) { $name = $tokName }",
    "    $voices += [PSCustomObject]@{ name = $name; gender = $gender; age = $age; culture = $culture }",
    "  }",
    "}",
    "$sorted = @($voices | Sort-Object -Property name)",
    "Write-Output (ConvertTo-Json -InputObject $sorted -Compress)"
  ].join('\n');
}

// Synthesize text to a WAV with System.Speech. The voice name (when given) is
// selected via SelectVoice - exact match against the registry Names above; a
// missing/invalid name falls back to the default voice and is reported in the
// NOVACUT_TTS marker line. try/finally guarantees Dispose even when Speak
// throws, so a failed run does not leave the WAV file locked.
function buildTtsSpeakScript({ text, voice, rate, outPath }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}",
    "Add-Type -AssemblyName System.Speech",
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$fellBack = $false",
    "try {",
    `  $voiceName = ${psQuote(voice)}`,
    "  if ($voiceName) {",
    "    try { $synth.SelectVoice($voiceName) } catch { $fellBack = $true }",
    "  }",
    `  $synth.Rate = ${rate}`,
    `  $synth.SetOutputToWaveFile(${psQuote(outPath)})`,
    `  $synth.Speak(${psQuote(text)})`,
    "} finally {",
    "  $used = ''",
    "  try { $used = [string]$synth.Voice.Name } catch { $used = '' }",
    "  $synth.Dispose()",
    "  $info = [PSCustomObject]@{ usedVoice = $used; fellBack = $fellBack }",
    "  Write-Output ('NOVACUT_TTS ' + (ConvertTo-Json -InputObject $info -Compress))",
    "}"
  ].join('\n');
}

// Parse the NOVACUT_TTS marker line out of the speak script's stdout.
function parseTtsSpeakMarker(stdout) {
  const text = String(stdout || '').replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('NOVACUT_TTS ')) continue;
    try {
      const info = JSON.parse(line.slice('NOVACUT_TTS '.length).trim());
      if (info && typeof info === 'object') {
        const used = typeof info.usedVoice === 'string' && info.usedVoice.trim() ? info.usedVoice.trim() : null;
        return { usedVoice: used, fellBack: info.fellBack === true };
      }
    } catch (e) { /* fall through: no usable marker */ }
    break;
  }
  return { usedVoice: null, fellBack: false };
}

// Parse the ConvertTo-Json voice array (a bare object for a single voice is
// tolerated; empty output means no voices installed). Names are trimmed,
// capped and de-duplicated; empty metadata fields become null.
function parseTtsVoices(stdout) {
  const text = String(stdout || '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error('tts:voices could not parse the voice list: ' + String((e && e.message) || e).slice(0, 120));
  }
  const list = Array.isArray(data) ? data : [data];
  const out = [];
  const seen = new Set();
  for (const v of list) {
    if (!v || typeof v !== 'object') continue;
    const name = typeof v.name === 'string' ? v.name.trim().slice(0, 120) : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      gender: typeof v.gender === 'string' && v.gender ? v.gender : null,
      age: typeof v.age === 'string' && v.age ? v.age : null,
      culture: typeof v.culture === 'string' && v.culture ? v.culture : null
    });
  }
  return out;
}
// <<< PowerShell TTS scripts <<<

// runProcess variant with a hard timeout + kill: a wedged SAPI/PowerShell (or
// FFmpeg) child must not hang the IPC forever. Mirrors runProcess' resolve
// shape and adds `timedOut` so callers can tell a kill from a real failure.
function runProcessTimeout(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(bin, args, { windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err), timedOut: false });
      return;
    }
    let stdout = '', stderr = '';
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { p.kill(); } catch (e) { /* already exited */ }
    }, timeoutMs);
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: normalizeExitCode(code), stdout, stderr, timedOut });
    });
    p.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err), timedOut });
    });
  });
}

// Read the sample rate from a PCM WAV header. SAPI writes 22050 Hz/16-bit/
// mono by default, but the pitch pass must never assume: chunks are scanned
// for 'fmt ' (word-aligned) and the rate read from the first 256 bytes.
function wavSampleRate(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      if (size < 16 || off + 8 + size > buf.length) return null;
      return buf.readUInt32LE(off + 8 + 4); // audioFormat(2) + channels(2), then sampleRate
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

// Apply the pitch shift with the bundled FFmpeg (see the section header for
// why this is not a SpeechSynthesizer property). k = 2^(pitch/20): +10 is
// ~+6 semitones, -10 is ~-6 semitones. The chain asetrate(sr*k) ->
// aresample(sr) -> atempo(1/k) keeps the original duration while shifting
// pitch by k. Returns { applied, reason }; throws when FFmpeg itself fails -
// a requested pitch must never silently vanish.
async function applyTtsPitchShift(wavPath, pitch) {
  const k = Math.pow(2, pitch / 20);
  let head = null;
  try {
    const fd = fs.openSync(wavPath, 'r');
    try {
      head = Buffer.alloc(256);
      const bytes = fs.readSync(fd, head, 0, 256, 0);
      if (bytes < head.length) head = head.slice(0, bytes);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    head = null;
  }
  const sr = wavSampleRate(head);
  if (!sr || !Number.isFinite(sr) || sr <= 0) {
    return { applied: false, reason: 'pitch not applied: could not read the WAV sample rate' };
  }
  const tmp = wavPath + '.part'; // house .part convention (gitignored)
  const args = ['-hide_banner', '-y', '-i', wavPath,
    '-af', `asetrate=${Math.round(sr * k)},aresample=${sr},atempo=${(1 / k).toFixed(6)}`,
    '-c:a', 'pcm_s16le', '-f', 'wav', tmp];
  const { code, stderr } = await runProcessTimeout(ffmpegPath, args, 300000);
  if (code !== 0) {
    try { fs.unlinkSync(tmp); } catch (e) { /* nothing to clean */ }
    throw new Error('tts pitch shift failed: ' + String(stderr).slice(-400));
  }
  fs.renameSync(tmp, wavPath);
  return { applied: true };
}

handle('tts:voices', async () => {
  if (process.platform !== 'win32') {
    throw new Error('tts:voices requires Windows (System.Speech)');
  }
  const { code, stdout, stderr, timedOut } = await runProcessTimeout(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', buildTtsVoicesScript()],
    TTS_VOICES_TIMEOUT_MS
  );
  if (timedOut) throw new Error('tts:voices timed out (killed)');
  if (code !== 0) throw new Error('tts:voices failed: ' + String(stderr).slice(-400));
  return { voices: parseTtsVoices(stdout) };
});

handle('tts:speak', async (_e, payload) => {
  if (process.platform !== 'win32') {
    throw new Error('tts:speak requires Windows (System.Speech)');
  }
  const p = payload && typeof payload === 'object' ? payload : {};
  // sanitize + normalize with the mirrored tts.js rules (kept-in-sync block)
  const clean = sanitizeTtsText(p.text);
  if (!clean.text) throw new Error('tts:speak received no speakable text');
  const opts = normalizeTtsOpts(p);
  const warnings = clean.warnings.concat(opts.warnings);
  const outPath = typeof p.outPath === 'string' ? p.outPath.trim() : '';
  if (!outPath) throw new Error('tts:speak requires an output path');
  // confinement like sfx:generate: generated media may only land inside the
  // app's userData tree - voiceovers specifically live in <userData>/tts.
  const ttsRoot = path.join(path.resolve(app.getPath('userData')), 'tts');
  const outResolved = path.resolve(outPath);
  if (!isInsideDir(ttsRoot, outResolved)) {
    throw new Error('tts output must live inside the app userData/tts directory');
  }
  if (path.extname(outResolved).toLowerCase() !== '.wav') {
    throw new Error('tts output must be a .wav file');
  }
  fs.mkdirSync(path.dirname(outResolved), { recursive: true });
  // Timeout policy: ~1.2 s per character (SAPI is far faster than that at
  // rate 0, but slow rates + PowerShell startup eat the margin), 15 s floor,
  // 5 min hard cap. Known limit: a 5000-char script at a very slow rate can
  // brush the cap and get killed.
  const timeoutMs = Math.min(300000, Math.max(15000, Math.round(clean.text.length * 1200)));
  const script = buildTtsSpeakScript({
    text: clean.text, voice: opts.voice, rate: opts.rate, outPath: outResolved
  });
  const { code, stdout, stderr, timedOut } = await runProcessTimeout(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    timeoutMs
  );
  if (timedOut) {
    try { fs.unlinkSync(outResolved); } catch (e) { /* nothing to clean */ }
    throw new Error(`tts synthesis timed out after ${Math.round(timeoutMs / 1000)}s (killed)`);
  }
  if (code !== 0) {
    // a failed synthesis can leave an empty/partial WAV behind: remove it so
    // the UI never sees a phantom voiceover file.
    try { fs.unlinkSync(outResolved); } catch (e) { /* nothing to clean */ }
    throw new Error('tts synthesis failed: ' + String(stderr).slice(-400));
  }
  const marker = parseTtsSpeakMarker(stdout);
  if (marker.fellBack && opts.voice) {
    warnings.push(`voice "${opts.voice}" was not available - spoke with the default voice`);
  }
  if (opts.pitch !== 0) {
    const shift = await applyTtsPitchShift(outResolved, opts.pitch);
    if (!shift.applied && shift.reason) warnings.push(shift.reason);
  }
  return { outPath: outResolved, voice: marker.usedVoice, rate: opts.rate, pitch: opts.pitch, warnings };
});

// ---------- session: recent projects + crash recovery pointer ----------
function sessionPath() { return path.join(app.getPath('userData'), 'session.json'); }

function sanitizeRecent(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.path !== 'string' || !path.isAbsolute(item.path)) continue;
    out.push({
      path: item.path,
      name: String(item.name || path.basename(item.path)).slice(0, 120),
      at: Number(item.at) || Date.now(),
      width: Math.round(Number(item.width) || 0),
      height: Math.round(Number(item.height) || 0),
      duration: Number(item.duration) || 0
    });
    if (out.length >= 8) break;
  }
  return out;
}

handle('session:get', async () => {
  let data = { recent: [], autosave: null };
  try {
    const raw = JSON.parse(await fs.promises.readFile(sessionPath(), 'utf8'));
    if (raw && typeof raw === 'object') data = raw;
  } catch (e) { /* first run */ }
  const autosave = data.autosave && typeof data.autosave === 'object' && typeof data.autosave.path === 'string'
    ? { path: data.autosave.path, at: Number(data.autosave.at) || 0, name: String(data.autosave.name || 'Autosave').slice(0, 120), project: String(data.autosave.project || '') }
    : null;
  return { recent: sanitizeRecent(data.recent), autosave };
});

handle('session:set', async (_e, patch) => {
  const current = await (async () => {
    try { return JSON.parse(await fs.promises.readFile(sessionPath(), 'utf8')) || {}; } catch (e) { return {}; }
  })();
  const next = { ...current };
  if (patch && typeof patch === 'object') {
    if ('recent' in patch) next.recent = sanitizeRecent(patch.recent);
    if ('autosave' in patch) {
      const a = patch.autosave;
      next.autosave = a && typeof a === 'object' && typeof a.path === 'string'
        ? { path: a.path, at: Number(a.at) || Date.now(), name: String(a.name || 'Autosave').slice(0, 120), project: String(a.project || '') }
        : null;
    }
  }
  try {
    fs.writeFileSync(sessionPath(), JSON.stringify(next), 'utf8');
    return true;
  } catch (e) {
    return false;
  }
});

handle('app:reveal', (_e, p) => {
  try {
    if (typeof p !== 'string' || !p) return false;
    shell.showItemInFolder(p);
    return true;
  } catch (e) {
    return false;
  }
});

// ---------- opt-in LOCAL crash reporting (Sprint 20A, task-46) ----------
// Privacy stance (ROADMAP-S9-20 Sprint 20): NO telemetry, NO network, ever.
// When the user opts in, unexpected main-process failures are written to
// rotated, capped log files under <userData>/crash-logs/. A log entry carries
// the timestamp, app version, UI locale, failure kind and the stack trace
// ONLY - file contents and media are never read, opened or copied here (the
// stack may name a path the failing code touched; that is the whole story).
//
// TOGGLE + LOCALE PERSISTENCE (the house ui-prefs pattern, documented choice):
// prefs live in <userData>/ui-prefs.json, written by the renderer through the
// EXISTING project:read/project:write IPC (renderer/js/app.js readUiPrefs /
// writeUiPrefs - the same file the S8 tour flag and locale live in). Main
// reads that file DIRECTLY with a sync fs read at crash time instead of
// riding a prefs IPC: a crash can arrive while the renderer is dead (or the
// process is tearing down), a sync read of a tiny JSON file is the only
// reliable source then, and no new channel is needed for persistence. The
// toggle defaults to OFF (opt-in): anything other than a literal `true` in
// the crashReports key means "do not capture".
//
// DESIGN CHOICES (documented for the sprint report):
//   - one file per crash (crash-<stamp>-<rand>.log), newest CRASH_LOG_RETENTION_CAP
//     (10, the house SNAPSHOT_RETENTION_CAP precedent) kept - a crash loop can
//     never grow the directory without bound;
//   - each entry is capped at CRASH_ENTRY_MAX_BYTES (16 KB) so one pathological
//     stack cannot bloat the folder;
//   - capture NEVER exits or rethrows: after writing the log the app keeps
//     running so the user does not lose an open edit (a crash loop is bounded
//     by the retention cap above);
//   - "View crash logs" (help modal) opens the folder via shell.openPath
//     (crash:openLogs below) - chosen over an in-app list: zero new renderer
//     state, the folder is the source of truth, and the same action serves
//     "inspect" and "share with support".
const CRASH_LOG_DIR_NAME = 'crash-logs';
const CRASH_LOG_RETENTION_CAP = 10;
const CRASH_ENTRY_MAX_BYTES = 16 * 1024;

function crashLogsDir() {
  return path.join(app.getPath('userData'), CRASH_LOG_DIR_NAME);
}

function readUiPrefsRaw() {
  try {
    const p = path.join(app.getPath('userData'), 'ui-prefs.json');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) { /* first run / unreadable: empty prefs */ }
  return {};
}

function crashReportsEnabled() {
  // opt-in: only a literal true turns capture on
  return readUiPrefsRaw().crashReports === true;
}

// Keep the newest CRASH_LOG_RETENTION_CAP crash-*.log files, delete the rest
// (same shape as enforceSnapshotRetention). Returns deleted names; best effort.
function enforceCrashRetention(dir) {
  let entries;
  try { entries = fs.readdirSync(dir); } catch (e) { return []; }
  const files = [];
  for (const name of entries) {
    if (!/^crash-.+\.log$/.test(name)) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile()) files.push({ name, mtimeMs: st.mtimeMs });
    } catch (e) { /* vanished: skip */ }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const deleted = [];
  for (let i = CRASH_LOG_RETENTION_CAP; i < files.length; i++) {
    try {
      fs.unlinkSync(path.join(dir, files[i].name));
      deleted.push(files[i].name);
    } catch (e) { /* best effort */ }
  }
  return deleted;
}

function captureCrash(kind, err) {
  if (!crashReportsEnabled()) return false; // toggle OFF (default): nothing is written
  try {
    const prefs = readUiPrefsRaw();
    const dir = crashLogsDir();
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
    const file = path.join(dir, `crash-${stamp}-${crypto.randomBytes(3).toString('hex')}.log`);
    const stack = String((err && err.stack) || (err && err.message) || err || 'no error object');
    const locale = typeof prefs.locale === 'string' && prefs.locale ? prefs.locale : app.getLocale();
    const body = [
      'NovaCut Studio - local crash log',
      '================================',
      `time:     ${now.toISOString()}`,
      `version:  ${app.getVersion()}`,
      `locale:   ${locale}`,
      `kind:     ${kind}`,
      `platform: ${process.platform} ${process.arch} / electron ${process.versions.electron}`,
      '',
      stack.slice(0, CRASH_ENTRY_MAX_BYTES)
    ].join('\n');
    fs.writeFileSync(file, body, 'utf8'); // sync: this runs on a crash path
    enforceCrashRetention(dir);
    return true;
  } catch (e) {
    return false; // the crash logger must never crash the crash path
  }
}

// "View crash logs" affordance (help modal -> app.js wireCrashToggle).
// CONTRACT: { dir, error } - error is '' on success (shell.openPath semantics:
// empty string means the folder opened). The directory is created up front so
// the affordance works before the first crash ever happens.
handle('crash:openLogs', async () => {
  const dir = crashLogsDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) { /* openPath reports the failure below */ }
  let error = '';
  try {
    error = await shell.openPath(dir);
  } catch (e) {
    error = String((e && e.message) || e);
  }
  return { dir, error };
});

// ---------- auto-update scaffold (Sprint 20A, task-46) ----------
// NO dependency is installed this sprint (node_modules is a shared junction;
// no npm install is allowed): electron-updater is deliberately NOT in
// package.json yet. This block is the runtime scaffold around it -
// SETUP GUIDE: docs/LAUNCH.md (the docs agent owns that file): add
// electron-updater to dependencies, point updateFeedUrl at the release feed
// and this code activates itself. Until then the dynamic import below
// rejects (module not found) and the app logs a single console note and runs
// in "no updater" mode - a missing updater is never a startup failure.
// NOTE: the dynamic import is safe here (unlike the renderer-module imports
// this file avoids): electron-updater is a node_modules package resolved
// through Node's normal resolution, not an asar-packed renderer ESM module.
const UPDATE_CONFIG = {
  updateFeedUrl: null,     // e.g. 'https://releases.example.com/novacut-studio/' - null keeps the scaffold idle
  updateChannel: 'stable'  // 'stable' | 'beta' (electron-updater channel semantics)
};

async function initAutoUpdater() {
  if (!UPDATE_CONFIG.updateFeedUrl) {
    console.log('[updater] no updateFeedUrl configured - auto-update scaffold idle (see docs/LAUNCH.md)');
    return;
  }
  try {
    const mod = await import('electron-updater');
    const autoUpdater = mod.autoUpdater || (mod.default && mod.default.autoUpdater);
    if (!autoUpdater) throw new Error('electron-updater loaded but exposes no autoUpdater');
    autoUpdater.setFeedURL({ url: UPDATE_CONFIG.updateFeedUrl, channel: UPDATE_CONFIG.updateChannel });
    if (typeof autoUpdater.on === 'function') {
      autoUpdater.on('error', (e) => console.error('[updater] error:', e));
    }
    const result = await autoUpdater.checkForUpdates();
    if (result && result.updateInfo) {
      console.log('[updater] update available:', result.updateInfo.version);
    }
  } catch (e) {
    // graceful absence: electron-updater not installed (the expected state
    // this sprint) or the feed unreachable - never throw out of here
    console.log('[updater] electron-updater unavailable - auto-update disabled (see docs/LAUNCH.md)');
  }
}

// ---------- media organization + project versioning (Sprint 18A) ----------
// The pure naming/format/plan logic lives in renderer/js/mediaorg.js (the GUI
// imports it). main.js is CommonJS and never loads renderer ESM modules
// (packaged builds keep renderer/js inside app.asar, where ESM dynamic import
// is unreliable - the same policy as the proxyCacheName/sfx/encoders mirrors),
// so the snapshot STAMP format is mirrored here. tests/mediaorg.test.mjs pins
// the mirror behaviourally against the mediaorg.js export on live vectors.
// >>> snapshot stamp mirror (kept in sync: renderer/js/mediaorg.js) >>>
function formatSnapshotStamp(d) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}
// <<< snapshot stamp mirror <<<

// Mirror of mediaorg.js RETENTION_CAP: the newest 10 project snapshots are
// kept, older ones are deleted. Enforced after every project:snapshot AND
// after the pre-restore safety copy of project:restoreSnapshot (the safety
// copy is newest, so it always survives the trim).
const SNAPSHOT_RETENTION_CAP = 10;

// A snapshot of a project file is a SIBLING file: <basename>.bak-<stamp>,
// with an optional -N suffix for same-second collisions (the pattern below
// accepts it). Anchoring the pattern to the project file's basename means a
// snapshot of another project - or of a renamed project - is never listed or
// restored through these handlers (documented: renaming a project orphans its
// snapshots; they stay on disk, invisible).
function snapshotPatternFor(projectPath) {
  const base = path.basename(projectPath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${base}\\.bak-\\d{8}-\\d{6}(?:-\\d+)?$`);
}

// { name, sizeBytes, mtimeMs } for every sibling snapshot file, newest first
// (same order as mediaorg.js restorePlan: mtimeMs desc, then name desc).
// null when the directory is unreadable; individual vanished files are skipped.
function snapshotStatsInDir(dir, projectPath) {
  const re = snapshotPatternFor(projectPath);
  let entries;
  try { entries = fs.readdirSync(dir); } catch (e) { return null; }
  const out = [];
  for (const name of entries) {
    if (!re.test(name)) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile()) out.push({ name, sizeBytes: st.size, mtimeMs: st.mtimeMs });
    } catch (e) { /* vanished between readdir and stat: skip */ }
  }
  out.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (b.name < a.name ? -1 : b.name > a.name ? 1 : 0));
  return out;
}

// Keep the newest SNAPSHOT_RETENTION_CAP snapshots, delete the rest.
// Returns the deleted file names (best effort; a failed delete is ignored).
function enforceSnapshotRetention(dir, projectPath) {
  const snaps = snapshotStatsInDir(dir, projectPath);
  if (!snaps) return [];
  const deleted = [];
  for (let i = SNAPSHOT_RETENTION_CAP; i < snaps.length; i++) {
    try {
      fs.unlinkSync(path.join(dir, snaps[i].name));
      deleted.push(snaps[i].name);
    } catch (e) { /* best effort */ }
  }
  return deleted;
}

// Atomic file copy: read the source fully, write <dest>.part, rename over
// dest (the export:start / media:proxy .part+rename pattern; Node renames
// replace an existing destination). A failed copy leaves neither a
// half-written dest nor a stray .part behind.
async function copyFileAtomic(srcPath, destPath) {
  const data = await fs.promises.readFile(srcPath);
  const partPath = destPath + '.part';
  try {
    await fs.promises.writeFile(partPath, data);
    await fs.promises.rename(partPath, destPath);
  } catch (e) {
    try { await fs.promises.rm(partPath, { force: true }); } catch (e2) {}
    throw e;
  }
}

function requireAbsoluteProjectPath(payload, channel) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const projectPath = typeof p.projectPath === 'string' ? p.projectPath.trim() : '';
  if (!projectPath || !path.isAbsolute(projectPath)) {
    throw new Error(`${channel} requires an absolute project path`);
  }
  return projectPath;
}

// CONTRACT (documented): { files: [{ name, path, sizeBytes|null }] } - one
// entry per distinct media source, in project order. CONFINEMENT: the only
// paths ever stat-ed are the ABSOLUTE paths this project document itself
// references (plus the project file read above) - the renderer cannot smuggle
// in an arbitrary path list; junk/relative paths are never stat-ed (null).
// Missing/unreadable files -> sizeBytes null. The renderer maps
// name -> sizeBytes into mediaorg.diskReportRows' sizesByName (exact-name
// match; two media sharing a name share one size entry - documented
// limitation of the name-keyed contract).
handle('media:diskusage', async (_e, payload) => {
  const projectPath = requireAbsoluteProjectPath(payload, 'media:diskusage');
  let raw;
  try {
    raw = JSON.parse(await fs.promises.readFile(projectPath, 'utf8'));
  } catch (e) {
    throw new Error(`media:diskusage could not read the project file: ${String((e && e.message) || e).slice(-200)}`);
  }
  const src = raw && typeof raw === 'object' && raw.project && typeof raw.project === 'object' ? raw.project : raw;
  const media = src && Array.isArray(src.media) ? src.media : [];
  const files = [];
  const seen = new Set();
  for (const m of media) {
    if (!m || typeof m !== 'object') continue;
    const mp = typeof m.path === 'string' ? m.path : '';
    const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : (mp ? path.basename(mp) : '');
    let sizeBytes = null;
    if (mp && path.isAbsolute(mp)) {
      try {
        const st = await fs.promises.stat(mp);
        if (st.isFile()) sizeBytes = st.size;
      } catch (e) { /* missing/unreadable -> null (the renderer counts it missing) */ }
    }
    const key = mp || `name:${name}`;
    if (seen.has(key)) continue; // duplicate media entries share one stat
    seen.add(key);
    files.push({ name, path: mp, sizeBytes });
  }
  return { files };
});

// CONTRACT (documented): { snapshots: [{ name, sizeBytes, mtimeMs }] }, newest
// first. A never-saved project (or a directory without snapshots) yields [].
handle('project:snapshots', async (_e, payload) => {
  const projectPath = requireAbsoluteProjectPath(payload, 'project:snapshots');
  const dir = path.dirname(projectPath);
  const snaps = snapshotStatsInDir(dir, projectPath);
  if (snaps === null) throw new Error('project:snapshots could not read the project directory');
  return { snapshots: snaps };
});

// CONTRACT (documented): copies the project file to
// <basename>.bak-<YYYYMMDD-HHmmss> (atomic .part+rename; a same-second
// collision appends -2, -3, ...), then trims to the newest
// SNAPSHOT_RETENTION_CAP (10) snapshots, deleting the older ones.
// Returns { name, sizeBytes, deleted: [names] }.
handle('project:snapshot', async (_e, payload) => {
  const projectPath = requireAbsoluteProjectPath(payload, 'project:snapshot');
  let isFile = false;
  try { isFile = (await fs.promises.stat(projectPath)).isFile(); } catch (e) {}
  if (!isFile) throw new Error('project:snapshot requires an existing project file');
  const dir = path.dirname(projectPath);
  const stamp = formatSnapshotStamp(new Date());
  let snapName = `${path.basename(projectPath)}.bak-${stamp}`;
  let n = 2;
  while (fs.existsSync(path.join(dir, snapName))) {
    snapName = `${path.basename(projectPath)}.bak-${stamp}-${n++}`;
  }
  await copyFileAtomic(projectPath, path.join(dir, snapName));
  // stat BEFORE retention runs (the new snapshot is newest and always kept,
  // but a rolled-back clock must not delete it out from under the result)
  const st = await fs.promises.stat(path.join(dir, snapName));
  const deleted = enforceSnapshotRetention(dir, projectPath);
  return { name: snapName, sizeBytes: st.size, deleted };
});

// CONTRACT (documented): { restored: true, snapshotOf: <projectPath>,
// safetySnapshot: <name|null> }. CONFINEMENT: snapshotName must match this
// project's snapshot pattern (path separators cannot survive the regex) AND
// resolve inside the project directory - both checked before any I/O.
// SAFETY: the CURRENT project file is snapshotted first when it exists (the
// safety copy counts toward the retention cap), so a restore is never
// destructive without an undo point; a project that was never saved (or was
// deleted) needs no safety copy and the restore simply recreates it. The
// copy back over the project file is atomic (.part + rename).
handle('project:restoreSnapshot', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const projectPath = requireAbsoluteProjectPath(p, 'project:restoreSnapshot');
  const snapshotName = typeof p.snapshotName === 'string' ? p.snapshotName.trim() : '';
  if (!snapshotName) throw new Error('project:restoreSnapshot requires a snapshot name');
  const dir = path.dirname(projectPath);
  if (!snapshotPatternFor(projectPath).test(snapshotName)) {
    throw new Error(`project:restoreSnapshot: "${snapshotName.slice(0, 120)}" is not a snapshot of this project`);
  }
  const snapPath = path.join(dir, snapshotName);
  if (!isInsideDir(dir, snapPath)) {
    throw new Error('project:restoreSnapshot: snapshot escapes the project directory');
  }
  let st;
  try { st = await fs.promises.stat(snapPath); } catch (e) { st = null; }
  if (!st || !st.isFile()) {
    throw new Error(`project:restoreSnapshot: snapshot "${snapshotName.slice(0, 120)}" does not exist`);
  }
  let projectExists = false;
  try { projectExists = (await fs.promises.stat(projectPath)).isFile(); } catch (e) {}
  let safetySnapshot = null;
  if (projectExists) {
    const stamp = formatSnapshotStamp(new Date());
    safetySnapshot = `${path.basename(projectPath)}.bak-${stamp}`;
    let n = 2;
    while (fs.existsSync(path.join(dir, safetySnapshot))) {
      safetySnapshot = `${path.basename(projectPath)}.bak-${stamp}-${n++}`;
    }
    await copyFileAtomic(projectPath, path.join(dir, safetySnapshot));
    enforceSnapshotRetention(dir, projectPath);
  }
  await copyFileAtomic(snapPath, projectPath);
  return { restored: true, snapshotOf: projectPath, safetySnapshot };
});

const MAX_PROCESS_MS = 10 * 60 * 1000; // no media/IPC child may hang a channel forever

function runProcess(bin, args, timeoutMs = MAX_PROCESS_MS) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(bin, args, { windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err), timedOut: false });
      return;
    }
    let stdout = '', stderr = '';
    let settled = false, timedOut = false;
    const timer = timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        try { p.kill('SIGKILL'); } catch (e) { /* already exited */ }
      }, timeoutMs)
      : null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    p.stdout.on('data', d => stdout += d);
    p.stderr.on('data', d => stderr += d);
    p.on('close', code => finish({ code: normalizeExitCode(code), stdout, stderr, timedOut }));
    p.on('error', err => finish({ code: -1, stdout, stderr: String(err), timedOut }));
  });
}

// ---------- archive bundles (Sprint 111, task-171): the project + its media as ONE local file ----------
// Research signal N64 (ROADMAP-S109-116.md): backup/relocation/hand-off needs
// ONE local file - the project (.ncproj) + every REFERENCED media + optional
// generated assets (cards/thumbs/proxies) + a manifest, zipped by the HOST
// bsdtar (`tar` on PATH - probed: bsdtar 3.8.9/libarchive/zlib; NO new npm
// dependency). The pure plan/manifest/validation brain lives in
// renderer/js/archivebundle.js; main.js is CommonJS and never loads renderer
// ESM modules (the SFX/silencedetect/proxyCacheName duplication policy), so
// the two functions the handlers need are mirrored here below and pinned
// BEHAVIOURALLY by tests/archivebundle.test.mjs (the tests/proxy.test.mjs
// marked-block precedent: extract, execute, compare against the ESM module).
//
// TAR CONFINEMENT (probed on this host - load-bearing): this host's bsdtar
// CORRUPTS non-ASCII argv and CRASHES (0xC0000005) while traversing
// non-ASCII directory entries, and its stdin extraction is broken. The
// handlers therefore keep tar's argv and every staged ENTRY NAME pure ASCII
// (the engine assigns the ASCII staged names; the manifest carries the
// original display names) and pass wide paths only through Node fs and the
// spawn `cwd` option (CreateProcessW lpCurrentDirectory - proven unicode-safe
// on this host). Commands proven on this host:
//   create:  spawn('tar', ['-a', '-cf', '../bundle.zip', '.'], { cwd: staged })
//            (the zip lands OUTSIDE the traversed tree - a zip written inside
//            the tree it packs includes ITSELF and breaks extraction)
//   extract: copy the bundle into destDir under a unique ASCII name, then
//            spawn('tar', ['-xf', <asciiName>], { cwd: destDir }), unlink after.
// Determinism limit (documented, accepted per the sprint spec): zip stores
// per-entry mtimes, so two creates of the same tree are not byte-identical;
// the ENTRY LIST is deterministic (same tree -> same entries, probed).
//
// ERROR SHAPE: the house convention - these handlers THROW Error (channel-
// prefixed message) on failure; ipcMain.handle rejects and the renderer
// consumes with try/catch like every other surface (app.js diskUsage/snapshots
// precedent). Success payloads: create -> { outPath, fileCount, bytes };
// list -> [{ name, path, bytes, mtime }] newest-first (dialog:openMedia
// returns a bare array - same shape policy); extract -> { destDir, report }.
// >>> archiveBundle mirror (renderer/js/archivebundle.js) >>>
const ARCHIVE_FORMAT = 'novacut-archive';
const ARCHIVE_VERSION = 1;
const ARCHIVE_LIMITS = {
  projectName: 120,
  mediaName: 200,
  assetName: 200,
  id: 64,
  file: 260,
  stagedBase: 96,
  role: 32,
  sha: 128,
  appVersion: 40,
  createdAt: 64,
  media: 5000,
  assetsPerKind: 5000,
  warnings: 100
};
const ASSET_KINDS = ['cards', 'thumbs', 'proxies'];
const MAX_WARNINGS = ARCHIVE_LIMITS.warnings;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};

const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 60);
  } catch {
    return String(v);
  }
};

const stripControl = (s) => s.replace(/[\u0000-\u001f\u007f]/g, '');

function clipCodePoints(s, max) {
  const cps = Array.from(s);
  if (cps.length <= max) return { text: s, truncated: false };
  return { text: cps.slice(0, max).join(''), truncated: true };
}

function deepFreeze(v) {
  if (v === null || typeof v !== 'object') return v;
  Object.freeze(v);
  for (const key of Object.keys(v)) deepFreeze(v[key]);
  return v;
}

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

function repairBytes(value, what, warnings) {
  const n = toNum(value);
  if (Number.isFinite(n) && n >= 0) return n;
  warnings.push(`${what} is not a finite byte count (${show(value)}); using 0`);
  return 0;
}

function pushWarning(warnings, msg) {
  if (warnings.length < MAX_WARNINGS) warnings.push(msg);
}

function normalizePresentEntries(presentEntries, warnings) {
  const present = new Map();
  const list = Array.isArray(presentEntries) ? presentEntries : [];
  if (!Array.isArray(presentEntries)) {
    pushWarning(warnings, 'presentEntries is not an array; nothing to validate against');
    return present;
  }
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    let file = '';
    let bytes = null;
    if (typeof e === 'string') file = e;
    else if (isObj(e)) {
      const raw = e.file !== undefined ? e.file : (e.path !== undefined ? e.path : e.name);
      file = typeof raw === 'string' ? raw : '';
      if (e.bytes !== undefined && e.bytes !== null) {
        const n = toNum(e.bytes);
        if (Number.isFinite(n) && n >= 0) bytes = n;
      }
    } else {
      pushWarning(warnings, `presentEntries ${i}: not a string/object; skipped`);
      continue;
    }
    file = stripControl(file).replace(/\\/g, '/').trim();
    if (!file) { pushWarning(warnings, `presentEntries ${i}: empty entry name; skipped`); continue; }
    if (!present.has(file)) present.set(file, bytes);
  }
  return present;
}

function compareAppVersions(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return null;
  const pa = a.trim().split('.');
  const pb = b.trim().split('.');
  if (!pa.length || !pb.length) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    // a missing part counts as 0 ('2.11' vs '2.11.0' are equal); a NON-numeric
    // part means no verdict at all (junk must never produce a fake ordering).
    const sa = i < pa.length ? pa[i] : '0';
    const sb = i < pb.length ? pb[i] : '0';
    if (!/^\d+$/.test(sa) || !/^\d+$/.test(sb)) return null;
    const va = parseInt(sa, 10);
    const vb = parseInt(sb, 10);
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return 0;
}

function buildArchiveManifest(input) {
  if (!isObj(input)) return null;
  const { plan, createdAt, appVersion } = input;
  if (!isObj(plan) || !isObj(plan.projectEntry) || !Array.isArray(plan.mediaEntries) || !Array.isArray(plan.assetEntries)) return null;
  if (typeof createdAt !== 'string' || !stripControl(createdAt).trim()) return null;
  if (typeof appVersion !== 'string' || !stripControl(appVersion).trim()) return null;

  const warnings = [];
  const pe = plan.projectEntry;
  const project = {
    name: repairString(pe.name, ARCHIVE_LIMITS.projectName, 'project.name', warnings),
    file: repairString(pe.file, ARCHIVE_LIMITS.file, 'project.file', warnings),
    bytes: repairBytes(pe.bytes, 'project.bytes', warnings)
  };
  if (!project.file) return null; // a manifest cannot name no project file

  const media = [];
  for (const m of plan.mediaEntries) {
    if (!isObj(m)) continue;
    const entry = {
      id: repairString(m.id, ARCHIVE_LIMITS.id, 'media id', warnings),
      name: repairString(m.name, ARCHIVE_LIMITS.mediaName, 'media name', warnings),
      role: repairString(m.role, ARCHIVE_LIMITS.role, 'media role', warnings),
      bytes: repairBytes(m.bytes, `media "${m.name || m.id}" bytes`, warnings),
      file: repairString(m.file, ARCHIVE_LIMITS.file, 'media file', warnings)
    };
    if (!entry.file) continue; // unstageable entry: dropped (the plan warned already)
    if (typeof m.sha === 'string' && m.sha.trim()) {
      const sha = stripControl(m.sha).trim();
      entry.sha = sha.length > ARCHIVE_LIMITS.sha ? sha.slice(0, ARCHIVE_LIMITS.sha) : sha;
    }
    media.push(entry);
  }

  const assets = {};
  for (const kind of ASSET_KINDS) {
    const rows = plan.assetEntries.filter((a) => isObj(a) && a.kind === kind);
    if (!rows.length) continue; // optional kinds stay ABSENT (byte-stable manifests)
    assets[kind] = rows.map((a) => ({
      file: repairString(a.file, ARCHIVE_LIMITS.file, `asset ${kind} file`, warnings),
      name: repairString(a.name, ARCHIVE_LIMITS.assetName, `asset ${kind} name`, warnings),
      bytes: repairBytes(a.bytes, `asset ${kind} bytes`, warnings)
    })).filter((a) => a.file);
    if (!assets[kind].length) delete assets[kind];
  }

  const ca = stripControl(createdAt).trim();
  const av = stripControl(appVersion).trim();
  const manifest = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    createdAt: ca.length > ARCHIVE_LIMITS.createdAt ? ca.slice(0, ARCHIVE_LIMITS.createdAt) : ca,
    project,
    media,
    assets,
    appVersion: av.length > ARCHIVE_LIMITS.appVersion ? av.slice(0, ARCHIVE_LIMITS.appVersion) : av
  };
  return deepFreeze(manifest);
}

function validateArchiveManifest(manifest, opts) {
  const warnings = [];
  const o = isObj(opts) ? opts : {};
  const empty = { missing: [], extra: [], sizeMismatch: [] };

  if (!isObj(manifest)) {
    pushWarning(warnings, `manifest is not an object (${show(manifest)}); nothing to validate`);
    return deepFreeze({ ok: false, ...empty, versionWarn: false, warnings });
  }
  if (manifest.format !== ARCHIVE_FORMAT) {
    pushWarning(warnings, `unknown format "${show(manifest.format)}"; expected "${ARCHIVE_FORMAT}"`);
    return deepFreeze({ ok: false, ...empty, versionWarn: false, warnings });
  }
  const version = toNum(manifest.version);
  if (!Number.isInteger(version) || version < 1) {
    pushWarning(warnings, `invalid manifest version ${show(manifest.version)}; expected >= 1`);
    return deepFreeze({ ok: false, ...empty, versionWarn: false, warnings });
  }
  let versionWarn = false;
  if (version > ARCHIVE_VERSION) {
    versionWarn = true; // additive stance (N65): read what we can, warn loudly
    pushWarning(warnings, `manifest version ${version} is newer than supported ${ARCHIVE_VERSION}; unknown fields are ignored`);
  }
  // NEWER appVersion = warn, not fail (the spec's stance, pinned by tests).
  const cmp = compareAppVersions(manifest.appVersion, o.appVersion);
  if (cmp === null) {
    if (o.appVersion !== undefined || manifest.appVersion !== undefined) {
      pushWarning(warnings, 'appVersion comparison unavailable (junk on one side); no version verdict');
    }
  } else if (cmp > 0) {
    versionWarn = true;
    pushWarning(warnings, `bundle was created with appVersion ${show(manifest.appVersion)}, newer than this app (${show(o.appVersion)}); restoring anyway`);
  }

  const present = normalizePresentEntries(o.presentEntries, warnings);

  // expected entries: project + media + assets (in manifest order)
  const expected = [];
  const pe = isObj(manifest.project) ? manifest.project : null;
  if (pe && typeof pe.file === 'string' && pe.file) {
    expected.push({ kind: 'project', file: pe.file, name: typeof pe.name === 'string' ? pe.name : '', bytes: toNum(pe.bytes) });
  } else {
    pushWarning(warnings, 'manifest.project.file missing; the project entry cannot be validated');
  }
  const mediaList = Array.isArray(manifest.media) ? manifest.media : [];
  for (const m of mediaList) {
    if (!isObj(m) || typeof m.file !== 'string' || !m.file) {
      pushWarning(warnings, 'manifest media entry without a usable file name; skipped');
      continue;
    }
    expected.push({ kind: 'media', file: m.file, id: typeof m.id === 'string' ? m.id : '', name: typeof m.name === 'string' ? m.name : '', role: typeof m.role === 'string' ? m.role : '', bytes: toNum(m.bytes) });
  }
  const assets = isObj(manifest.assets) ? manifest.assets : {};
  for (const kind of ASSET_KINDS) {
    const rows = Array.isArray(assets[kind]) ? assets[kind] : [];
    for (const a of rows) {
      if (!isObj(a) || typeof a.file !== 'string' || !a.file) {
        pushWarning(warnings, `manifest asset ${kind} entry without a usable file name; skipped`);
        continue;
      }
      expected.push({ kind, file: a.file, name: typeof a.name === 'string' ? a.name : '', bytes: toNum(a.bytes) });
    }
  }

  const expectedFiles = new Set();
  const missing = [];
  const sizeMismatch = [];
  for (const e of expected) {
    expectedFiles.add(e.file);
    if (!present.has(e.file)) {
      const row = { kind: e.kind, file: e.file };
      if (e.kind === 'media') {
        // THE RELINK HINT (S18-B vocabulary - app.js relinkMedia: the button
        // label is t('relink.button'), the tooltip t('relink.title', { name })).
        row.id = e.id;
        row.name = e.name;
        row.role = e.role;
        row.bytes = Number.isFinite(e.bytes) && e.bytes >= 0 ? e.bytes : 0;
        row.relinkKey = 'relink.button';
        row.relinkParams = { name: e.name };
      } else {
        if (e.name !== undefined) row.name = e.name;
        if (Number.isFinite(e.bytes) && e.bytes >= 0) row.bytes = e.bytes;
      }
      missing.push(row);
      continue;
    }
    const presentBytes = present.get(e.file);
    if (Number.isFinite(e.bytes) && e.bytes > 0 && Number.isFinite(presentBytes) && presentBytes !== e.bytes) {
      sizeMismatch.push({ kind: e.kind, file: e.file, name: e.name !== undefined ? e.name : '', manifestBytes: e.bytes, presentBytes });
    }
  }

  const extra = [];
  for (const file of present.keys()) {
    if (file === 'manifest.json') continue; // the bundle's own descriptor (documented)
    if (!expectedFiles.has(file)) extra.push({ file });
  }

  const ok = missing.length === 0 && sizeMismatch.length === 0;
  if (missing.length) pushWarning(warnings, `${missing.length} expected entr(y/ies) missing from the extracted tree`);
  if (extra.length) pushWarning(warnings, `${extra.length} unexpected entr(y/ies) found (not in the manifest)`);
  if (sizeMismatch.length) pushWarning(warnings, `${sizeMismatch.length} entr(y/ies) with a size mismatch`);
  return deepFreeze({ ok, missing, extra, sizeMismatch, versionWarn, warnings });
}
// <<< archiveBundle mirror <<<

// Archive helpers (main.js-local; the engine stays pure).
const ARCHIVE_WALK_CAP = 50000; // a pathological tree must not hang a handler

// Spawn the host bsdtar with cwd=dir and ALL-ASCII argv (see the TAR
// CONFINEMENT note above): wide paths travel through `cwd` only. stdout is
// ignored (binary zip data never crosses a string pipe); stderr is captured
// for the error tail (media:proxy precedent).
function runTarInDir(dir, args) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn('tar', args, { cwd: dir, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stderr: String(err) });
      return;
    }
    let stderr = '';
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code: normalizeExitCode(code), stderr }));
    p.on('error', (err) => resolve({ code: -1, stderr: String(err) }));
  });
}

// Walk a directory tree -> [{ file: <posix relative path>, bytes }], sorted
// deterministically (name asc, directories recursed in place), capped at
// ARCHIVE_WALK_CAP entries. Unreadable directories contribute nothing.
function walkFiles(dir) {
  const out = [];
  (function rec(current, prefix) {
    if (out.length >= ARCHIVE_WALK_CAP) return;
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch (e) { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (out.length >= ARCHIVE_WALK_CAP) return;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(current, e.name);
      if (e.isDirectory()) rec(full, rel);
      else if (e.isFile()) {
        let bytes = null;
        try { bytes = fs.statSync(full).size; } catch (err) { /* vanished: null */ }
        out.push({ file: rel, bytes });
      }
    }
  })(dir, '');
  return out;
}

// The M-22 rule applied to staging destinations: a plan entry 'file' may only
// resolve INSIDE the staging dir (no absolute paths, no '..' segments).
function stagedDestPath(staged, file, channel) {
  const rel = typeof file === 'string' ? file : '';
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
    throw new Error(`${channel}: plan entry file name is not safe: ${String(file).slice(0, 120)}`);
  }
  const dest = path.resolve(staged, rel);
  if (!isInsideDir(staged, dest)) {
    throw new Error(`${channel}: plan entry escapes the staging dir: ${String(file).slice(0, 120)}`);
  }
  return dest;
}

// The userData roots the archive handlers work with (single source):
// tempRoot = the export:prepareTexts staging convention; archives = the
// bundle home; extracted = the default restore target root.
function archiveRoots() {
  const userData = path.resolve(app.getPath('userData'));
  const archivesDir = path.join(userData, 'archives');
  return {
    userData,
    tempRoot: path.join(userData, 'temp'),
    archivesDir,
    extractedDir: path.join(archivesDir, 'extracted')
  };
}

// CONTRACT (documented): stages the plan's files and writes ONE zip bundle.
// Input { projectPath, plan, outPath, createdAt, allowedRoot? }:
//  - projectPath: the ABSOLUTE project file (house requireAbsoluteProjectPath);
//    copied by absolute path (missing -> error, never a crash);
//  - plan: the renderer's planArchiveBundle output (re-validated here: entry
//    file names must be safe + resolve inside the staging dir);
//  - outPath: ABSOLUTE. CONFINEMENT: inside payload.allowedRoot when the
//    caller provides one (the S114 dialog-chosen folder), else inside
//    userData/archives (the default home). The final write is the S8-A
//    atomic <out>.part + rename; a cross-volume rename falls back to a
//    streaming copy of the part (documented).
//  - createdAt: the CALLER-SUPPLIED ISO string (the engine never reads
//    clocks; this handler only type-checks it - the staging dir NAME may use
//    the clock, the manifest timestamp never does).
// Every media source must be an absolute existing file (missing -> ONE error
// listing up to 5); every asset must be absolute AND inside userData
// (the M-22 isInsideDir rule - a violation is a hard error).
// Result: { outPath, fileCount, bytes } - fileCount counts the staged files
// INCLUDING manifest.json; bytes is the final zip size. THROWS on failure
// (house error shape). Staging cleanup is best-effort (documented).
handle('archive:create', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const projectPath = requireAbsoluteProjectPath(p, 'archive:create');
  const outPath = typeof p.outPath === 'string' ? p.outPath.trim() : '';
  if (!outPath || !path.isAbsolute(outPath)) {
    throw new Error('archive:create requires an absolute outPath');
  }
  const createdAt = typeof p.createdAt === 'string' ? p.createdAt.trim() : '';
  if (!createdAt || !Number.isFinite(Date.parse(createdAt))) {
    throw new Error('archive:create requires a caller-supplied ISO createdAt string');
  }
  const plan = p.plan;
  if (!isObj(plan) || !isObj(plan.projectEntry) || !Array.isArray(plan.mediaEntries) || !Array.isArray(plan.assetEntries)) {
    throw new Error('archive:create requires a plan built by planArchiveBundle');
  }
  if (typeof plan.projectEntry.file !== 'string' || !plan.projectEntry.file) {
    throw new Error('archive:create: plan.projectEntry.file is malformed');
  }
  for (const m of plan.mediaEntries) {
    // shape first (a non-object entry or an unsafe staged name is a contract
    // violation); the SOURCE path is handled in the copy pass below - a
    // pathless/relative media row is a missing-file error ENTRY, not a crash.
    if (!isObj(m) || typeof m.file !== 'string' || !m.file) {
      throw new Error('archive:create: plan.mediaEntries carry a malformed entry (file required)');
    }
  }
  for (const a of plan.assetEntries) {
    if (!isObj(a) || !ASSET_KINDS.includes(a.kind) || typeof a.file !== 'string' || !a.file || typeof a.path !== 'string' || !a.path) {
      throw new Error('archive:create: plan.assetEntries carry a malformed entry (kind/file/path required)');
    }
  }

  const { userData, tempRoot, archivesDir } = archiveRoots();
  const allowedRoot = typeof p.allowedRoot === 'string' && p.allowedRoot && path.isAbsolute(p.allowedRoot)
    ? path.resolve(p.allowedRoot)
    : archivesDir;
  const outResolved = path.resolve(outPath);
  if (!isInsideDir(allowedRoot, outResolved)) {
    throw new Error(`archive:create: outPath escapes the allowed root (${allowedRoot.slice(0, 200)})`);
  }

  // Staging: ONE temp dir under the house tempRoot convention (the
  // export:prepareTexts shape), holding staged/ (the traversed tree) + the
  // zip written OUTSIDE staged/ (see TAR CONFINEMENT).
  const stagingRoot = path.join(tempRoot, `archive-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  const staged = path.join(stagingRoot, 'staged');
  fs.mkdirSync(staged, { recursive: true });
  try {
    // project file: absolute source, copied by path; missing -> error entry.
    let projSt = null;
    try { projSt = fs.statSync(projectPath); } catch (e) { /* missing below */ }
    if (!projSt || !projSt.isFile()) {
      throw new Error(`archive:create: project file missing: ${projectPath.slice(0, 200)}`);
    }
    const projDest = stagedDestPath(staged, plan.projectEntry.file, 'archive:create');
    fs.copyFileSync(projectPath, projDest);

    // media: absolute sources; missing files are COLLECTED (error entry, not
    // a crash) and reported as ONE error after the pass.
    const missing = [];
    for (const m of plan.mediaEntries) {
      const dest = stagedDestPath(staged, m.file, 'archive:create');
      if (typeof m.path !== 'string' || !m.path) {
        missing.push(`(no path) ${String(m.name || m.id || '?').slice(0, 120)}`);
        continue;
      }
      if (!path.isAbsolute(m.path)) {
        missing.push(`(relative) ${m.path.slice(0, 200)}`);
        continue;
      }
      let st = null;
      try { st = fs.statSync(m.path); } catch (e) { /* missing below */ }
      if (!st || !st.isFile()) { missing.push(m.path.slice(0, 200)); continue; }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(m.path, dest);
    }
    if (missing.length) {
      throw new Error(`archive:create: ${missing.length} media file(s) missing: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}`);
    }

    // assets: the M-22 confinement - absolute AND inside userData, else hard error.
    for (const a of plan.assetEntries) {
      const dest = stagedDestPath(staged, a.file, 'archive:create');
      const aResolved = path.resolve(a.path);
      if (!path.isAbsolute(a.path) || !isInsideDir(userData, aResolved)) {
        throw new Error(`archive:create: asset path must be absolute and inside userData (M-22): ${a.path.slice(0, 200)}`);
      }
      let st = null;
      try { st = fs.statSync(aResolved); } catch (e) { /* missing below */ }
      if (!st || !st.isFile()) {
        throw new Error(`archive:create: asset file missing: ${a.path.slice(0, 200)}`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(aResolved, dest);
    }

    // manifest.json into the staging root (via the mirrored builder; the REAL
    // project size is injected - the plan's prediction may be 0 "unknown").
    const manifestPlan = {
      ...plan,
      projectEntry: { ...plan.projectEntry, bytes: projSt.size }
    };
    const manifest = buildArchiveManifest({ plan: manifestPlan, createdAt, appVersion: app.getVersion() });
    if (!manifest) throw new Error('archive:create: the manifest could not be built from the plan');
    fs.writeFileSync(path.join(staged, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    const fileCount = walkFiles(staged).length; // content + manifest.json

    // zip via the host bsdtar (proven command shape - see TAR CONFINEMENT).
    const { code, stderr } = await runTarInDir(staged, ['-a', '-cf', '../bundle.zip', '.']);
    if (code !== 0) {
      throw new Error('archive:create: bsdtar failed: ' + String(stderr).slice(-400));
    }

    // atomic finalize (the S8-A <out>.part + rename pattern): the zip is
    // moved next to the destination, then renamed over it. A cross-volume
    // rename (EXDEV) falls back to a copy of the part (documented).
    const zipStaged = path.join(stagingRoot, 'bundle.zip');
    const partPath = outResolved + '.part';
    fs.mkdirSync(path.dirname(partPath), { recursive: true });
    try {
      fs.renameSync(zipStaged, partPath);
    } catch (e) {
      if (e && e.code === 'EXDEV') fs.copyFileSync(zipStaged, partPath);
      else throw new Error('archive:create: failed to stage the archive part: ' + String((e && e.message) || e).slice(-200));
    }
    try {
      fs.renameSync(partPath, outResolved); // atomic: no half-written bundle ever names the outPath
    } catch (e) {
      try { fs.unlinkSync(partPath); } catch (e2) {}
      throw new Error('archive:create: failed to finalize the archive: ' + String((e && e.message) || e).slice(-200));
    }
    const st = fs.statSync(outResolved);
    return { outPath: outResolved, fileCount, bytes: st.size };
  } finally {
    // best-effort staging cleanup (documented): a failed create may leave the
    // temp dir behind until the next OS temp sweep - never user-visible data.
    try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  }
});

// CONTRACT (documented): the userData/archives bundle listing ->
// [{ name, path, bytes, mtime }] sorted newest-first (mtime desc, then name
// desc - the snapshotStatsInDir order policy; 'mtime' is the epoch-ms value).
// A missing archives dir yields [] (the dir is created on first create).
handle('archive:list', async () => {
  const { archivesDir } = archiveRoots();
  fs.mkdirSync(archivesDir, { recursive: true });
  let entries;
  try { entries = fs.readdirSync(archivesDir); }
  catch (e) { throw new Error('archive:list could not read the archives directory'); }
  const out = [];
  for (const name of entries) {
    try {
      const st = fs.statSync(path.join(archivesDir, name));
      if (st.isFile()) out.push({ name, path: path.join(archivesDir, name), bytes: st.size, mtime: st.mtimeMs });
    } catch (e) { /* vanished between readdir and stat: skip (snapshot precedent) */ }
  }
  out.sort((a, b) => (b.mtime - a.mtime) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
});

// CONTRACT (documented): unzip a bundle + validate its manifest.
// Input { bundlePath, destDir?, allowedRoot? }:
//  - bundlePath: ABSOLUTE existing file (read anywhere - the renderer picks
//    it via a dialog, like opening a project file).
//  - destDir CONFINEMENT (chosen + documented): DEFAULT = a fresh dir under
//    userData/archives/extracted/<bundle-stem> (-2, -3... on collision - the
//    snapshot same-second collision policy). A caller-supplied destDir must
//    be ABSOLUTE and inside payload.allowedRoot when the caller provides
//    one, else inside userData/archives/extracted (same rule as
//    archive:create's outPath).
// Mechanics (proven - see TAR CONFINEMENT): the bundle is copied into
// destDir under a unique ASCII name, unzipped with tar -xf via cwd, unlinked.
// Then manifest.json is parsed (hard failure when missing/unparseable - a
// bundle without a readable manifest is not a bundle) and the mirrored
// validateArchiveManifest runs against the walked tree (manifest.json is
// excluded from the extra check by the validator).
// Result: { destDir, report }. THROWS on failure (house error shape).
handle('archive:extract', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const bundlePath = typeof p.bundlePath === 'string' ? p.bundlePath.trim() : '';
  if (!bundlePath || !path.isAbsolute(bundlePath)) {
    throw new Error('archive:extract requires an absolute bundle path');
  }
  let bst = null;
  try { bst = fs.statSync(bundlePath); } catch (e) { /* missing below */ }
  if (!bst || !bst.isFile()) {
    throw new Error(`archive:extract: bundle file does not exist: ${bundlePath.slice(0, 200)}`);
  }

  const { extractedDir } = archiveRoots();
  let destDir;
  if (typeof p.destDir === 'string' && p.destDir.trim()) {
    const d = p.destDir.trim();
    if (!path.isAbsolute(d)) throw new Error('archive:extract: destDir must be absolute when provided');
    const allowedRoot = typeof p.allowedRoot === 'string' && p.allowedRoot && path.isAbsolute(p.allowedRoot)
      ? path.resolve(p.allowedRoot)
      : extractedDir;
    const dResolved = path.resolve(d);
    if (!isInsideDir(allowedRoot, dResolved)) {
      throw new Error(`archive:extract: destDir escapes the allowed root (${allowedRoot.slice(0, 200)})`);
    }
    destDir = dResolved;
  } else {
    // default: userData/archives/extracted/<bundle-stem> (-2, -3 on collision)
    // The dest dir is created by Node fs (never a tar argv), so it keeps
    // unicode bundle stems - the ASCII discipline (S111) applies to the tar
    // argv + staged entry names (runTarInDir), NOT here. The v2.12.0 gate
    // caught the old [A-Za-z0-9._-] sanitize emptying CJK stems ("示例项目-
    // <stamp>.zip" extracted to "-<stamp>"): strip only path separators,
    // control chars, and leading dots/dashes.
    let stem = path.basename(bundlePath).replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/^[.\-]+/, '').slice(0, 64);
    if (!stem) stem = 'bundle';
    destDir = path.join(extractedDir, stem);
    let n = 2;
    while (fs.existsSync(destDir)) {
      destDir = path.join(extractedDir, `${stem}-${n++}`);
    }
  }
  const destExisted = fs.existsSync(destDir);
  fs.mkdirSync(destDir, { recursive: true });

  // unzip (copy-form; proven): unique ASCII copy name inside destDir, tar -xf
  // via cwd, unlink in a finally (a crash mid-extract may leave the copy -
  // documented; it is inside the extraction dir, never user data).
  const copyName = `nc-extract-${crypto.randomBytes(4).toString('hex')}.zip`;
  const copyPath = path.join(destDir, copyName);
  try {
    fs.copyFileSync(bundlePath, copyPath);
  } catch (e) {
    throw new Error('archive:extract: failed to stage the bundle for unzip: ' + String((e && e.message) || e).slice(-200));
  }
  let tarRes;
  try {
    tarRes = await runTarInDir(destDir, ['-xf', copyName]);
  } finally {
    try { fs.unlinkSync(copyPath); } catch (e) { /* best effort */ }
  }
  if (tarRes.code !== 0) {
    // A failed unzip leaves a half-extracted destDir behind (the user-visible
    // artifact of a corrupt bundle); remove it before throwing so a retry does
    // not collide with it. A caller-supplied EXISTING destDir is never deleted.
    if (!destExisted) {
      try { fs.rmSync(destDir, { recursive: true, force: true }); } catch (e) { /* best effort */ }
    }
    throw new Error('archive:extract: bsdtar failed: ' + String(tarRes.stderr).slice(-400));
  }

  // manifest + validation report (the mirrored validator's output rides).
  const manifestPath = path.join(destDir, 'manifest.json');
  let manifestText;
  try { manifestText = fs.readFileSync(manifestPath, 'utf8'); }
  catch (e) { throw new Error('archive:extract: the bundle has no readable manifest.json'); }
  let manifest;
  try { manifest = JSON.parse(manifestText); }
  catch (e) { throw new Error('archive:extract: manifest.json is not valid JSON'); }
  const report = validateArchiveManifest(manifest, {
    presentEntries: walkFiles(destDir),
    appVersion: app.getVersion()
  });
  return { destDir, report };
});

// CONTRACT (documented): delete ONE bundle from the userData/archives home -
// the S114 deferral, closed by S122 (ROADMAP-S117-124 §2 Sprint 122).
// Input { bundlePath }:
//  - bundlePath: ABSOLUTE. CONFINEMENT (the M-22 isInsideDir rule, tightened
//    to the flat-listing stance): the resolved path must sit DIRECTLY inside
//    userData/archives - the bundle home archive:list enumerates. The
//    dirname check rejects nesting (the extracted/ subtree, any other
//    directory); the isInsideDir rule rejects traversal ('..' collapses in
//    path.resolve BEFORE the check, so a traversing input can never resolve
//    inside and sneak past). The type check is lstat (never stat): a
//    symlinked entry is REJECTED, never followed - only real files directly
//    inside the home are deletable. (Defense in depth: the rename below
//    moves the directory ENTRY itself, so even a followed symlink could only
//    ever remove the link - the handler never reaches that.)
// Mechanics (the S8-A atomic pattern mirrored for removal - rename-to-tmp-
// then-remove + the remove-then-verify leg): the bundle is renamed to a
// unique temp name under userData/temp FIRST (atomic disappearance from the
// bundle home - the user-visible removal is done at that moment; the same
// .part + rename discipline the create's finalize rides), then the temp file
// is unlinked best-effort (the create staging-cleanup stance: a leftover
// temp file is never user-visible data). Both roots live under userData -
// same volume by construction, so no EXDEV fallback is needed (the create's
// cross-volume path exists because outPath is caller-chosen; this handler's
// temp name is main-chosen). A rename failure (locked file, vanished entry)
// throws BEFORE anything user-visible changes - the honest failure path.
// Result: { name } - the deleted bundle's file name (the GUI toast).
// THROWS on failure (house error shape).
handle('archive:delete', async (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const bundlePath = typeof p.bundlePath === 'string' ? p.bundlePath.trim() : '';
  if (!bundlePath || !path.isAbsolute(bundlePath)) {
    throw new Error('archive:delete requires an absolute bundle path');
  }
  const { tempRoot, archivesDir } = archiveRoots();
  const resolved = path.resolve(bundlePath);
  if (!isInsideDir(archivesDir, resolved)) {
    throw new Error(`archive:delete: bundle escapes the archives home (${archivesDir.slice(0, 200)})`);
  }
  if (path.dirname(resolved) !== archivesDir) {
    throw new Error(`archive:delete: bundle must sit directly in the archives home (${archivesDir.slice(0, 200)})`);
  }
  let lst;
  try { lst = fs.lstatSync(resolved); } catch (e) { /* missing below */ }
  if (!lst || !lst.isFile()) {
    throw new Error(`archive:delete: bundle file does not exist: ${bundlePath.slice(0, 200)}`);
  }
  const name = path.basename(resolved);
  fs.mkdirSync(tempRoot, { recursive: true });
  const tmpPath = path.join(tempRoot, `archive-del-${crypto.randomBytes(4).toString('hex')}.zip`);
  fs.renameSync(resolved, tmpPath); // atomic disappearance from the bundle home
  try { fs.unlinkSync(tmpPath); } catch (e) { /* best effort: never user-visible data */ }
  // remove-then-verify (the second leg): the original entry is gone.
  if (fs.existsSync(resolved)) {
    throw new Error(`archive:delete: the bundle could not be removed: ${name.slice(0, 200)}`);
  }
  return { name };
});

if (!cliMode) {
  // Sprint 20A (task-46): process-level crash capture. Both handlers only LOG
  // (opt-in toggle, default OFF - captureCrash no-ops while it is off) and
  // never swallow-and-exit: after the log is written the app keeps running so
  // the user does not lose an open edit. Registering these changes Node's
  // default exit-on-uncaught behaviour on purpose (documented in the
  // crash-reporting section above); a crash loop stays bounded by the
  // CRASH_LOG_RETENTION_CAP trim. CLI mode is excluded: the CLI has its own
  // error contract (exit codes) and no userData UI surface.
  process.on('uncaughtException', (err) => {
    captureCrash('uncaughtException', err);
    console.error('[crash] uncaughtException:', err);
  });
  process.on('unhandledRejection', (reason) => {
    const asError = reason instanceof Error
      ? reason
      : new Error(String((reason && reason.message) || reason));
    captureCrash('unhandledRejection', asError);
    console.error('[crash] unhandledRejection:', reason);
  });

  app.whenReady().then(() => {
    createWindow();
    // auto-update scaffold: never blocks startup, graceful without the dep
    initAutoUpdater().catch(() => { /* initAutoUpdater swallows its own errors */ });
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  }).catch((err) => {
    showStartupError(err);
    app.quit();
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
