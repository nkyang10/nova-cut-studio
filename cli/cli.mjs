#!/usr/bin/env node
// cli.mjs - headless automation CLI for NovaCut Studio.
// Usage: node cli/cli.mjs <command> [--key value ...]   (or "NovaCut Studio.exe" --cli <command> ...)
// stdout: exactly one JSON object: {ok, command, data} | {ok:false, command, error, warnings}
// stderr: JSON progress lines only: {type:'progress', command, pct, seconds}
// Exit codes: 0 = ok, 2 = usage/validation error, 3 = external tool (ffmpeg/ffprobe) failure.
//
// Project writes are atomic (<file>.tmp + rename) and serialized with a <file>.lock
// file, so two concurrent CLI invocations cannot lose each other's edits (R15).

import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import nodePath from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

// ---------- core module resolution (dev + packaged) ----------
// NOVACUT_CORE (set by the packaged app) is an absolute dir; otherwise resolve
// relative to this file. Both must become file:// URLs for dynamic import on Windows.
// renderer/js/package.json declares {"type":"module"} so Node emits no module-type warning.
const CORE_CANDIDATES = [];
if (process.env.NOVACUT_CORE) CORE_CANDIDATES.push(process.env.NOVACUT_CORE);
CORE_CANDIDATES.push(fileURLToPath(new URL('../renderer/js/', import.meta.url)));
let CORE = null;
for (const dir of CORE_CANDIDATES) {
  try {
    const resolved = nodePath.resolve(dir);
    if (fs.existsSync(nodePath.join(resolved, 'store.js'))) {
      CORE = resolved.replace(/\\/g, '/') + '/';
      break;
    }
  } catch { /* try next candidate */ }
}
function startupFailure(message) {
  process.stdout.write(JSON.stringify({ ok: false, command: 'startup', error: message, warnings: [] }) + '\n');
  process.exit(2);
}
if (!CORE) startupFailure(`NovaCut core modules not found (looked in: ${CORE_CANDIDATES.join(', ')})`);

let store, exporter, subtitles, util;
let presets = null, beatLib = null, montageLib = null;
try {
  store = await import(pathToFileURL(CORE + 'store.js').href);
  exporter = await import(pathToFileURL(CORE + 'exporter.js').href);
  subtitles = await import(pathToFileURL(CORE + 'subtitles.js').href);
  util = await import(pathToFileURL(CORE + 'util.js').href);
  presets = await import(pathToFileURL(CORE + 'presets.js').href);
  beatLib = await import(pathToFileURL(CORE + 'beat.js').href);
  montageLib = await import(pathToFileURL(CORE + 'montage.js').href);
} catch (e) {
  startupFailure(`failed to load NovaCut core modules from ${CORE}: ${(e && e.message) || e}`);
}

// OFL display fonts live beside the core modules (renderer/assets/fonts). ffmpeg
// cannot read inside app.asar, so the packaged app copies them out; here we only
// need to point drawtext at the real directory.
function resolveFontDir() {
  const candidates = [];
  if (process.env.NOVACUT_FONTS) candidates.push(process.env.NOVACUT_FONTS);
  candidates.push(nodePath.join(CORE, '..', 'assets', 'fonts'));
  candidates.push(nodePath.join(CORE, '..', '..', 'renderer', 'assets', 'fonts'));
  candidates.push(nodePath.join(CORE, 'fonts'));
  for (const dir of candidates) {
    try {
      if (fs.existsSync(nodePath.join(dir, 'Fredoka.ttf'))) return nodePath.resolve(dir);
    } catch { /* next */ }
  }
  return null;
}
const FONT_DIR = resolveFontDir();
if (FONT_DIR && typeof exporter.setFontDir === 'function') exporter.setFontDir(FONT_DIR);

// ---------- ffmpeg / ffprobe binaries ----------
const req = createRequire(import.meta.url);
const FFMPEG = process.env.NOVACUT_FFMPEG || req('ffmpeg-static');
const FFPROBE = process.env.NOVACUT_FFPROBE || req('ffprobe-static').path;

// ---------- constants ----------
const COMMANDS = [
  'help', 'new', 'status', 'validate', 'import', 'add', 'split', 'trim', 'move',
  'props', 'transition', 'delete', 'subtitle-import', 'subtitle-add',
  'subtitle-list', 'export', 'frame',
  'preset', 'marker', 'brand', 'mix', 'beats', 'montage'
];
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tiff', '.tif']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi', '.wmv', '.flv', '.webm', '.m4v', '.mpg', '.mpeg', '.ts', '.m2ts', '.3gp', '.ogv']);
const MEDIA_EXT = new Set([...IMAGE_EXT, ...AUDIO_EXT, ...VIDEO_EXT]);
const FORMATS = ['mp4', 'mov', 'webm', 'mp3', 'wav'];
const QUALITIES = ['high', 'medium', 'low'];
const FALLBACK_TRANSITIONS = [
  'fade', 'fadeblack', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'smoothleft', 'smoothright',
  'circleopen', 'radial', 'pixelize', 'dissolve', 'distance', 'zoomin'
];
const TRANSITIONS = new Set(
  (util && Array.isArray(util.TRANSITION_LIST) && util.TRANSITION_LIST)
  || (exporter && Array.isArray(exporter.TRANSITION_LIST) && exporter.TRANSITION_LIST)
  || FALLBACK_TRANSITIONS
);
const MAX_TIME = 1e7;            // seconds; same guard as renderer/js/validate.js
const LOCK_TIMEOUT_MS = 30000;   // how long to wait for another CLI holding the project
const LOCK_STALE_MS = 60000;     // a lock older than this is considered crashed

class CliError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}

// ---------- small helpers ----------
function out(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function progress(command, pct, seconds) {
  process.stderr.write(JSON.stringify({
    type: 'progress',
    command,
    pct: Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10,
    seconds: Math.round(seconds * 100) / 100
  }) + '\n');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (typeof tok !== 'string' || !tok.startsWith('--')) continue;
    let key = tok.slice(2);
    const eq = key.indexOf('=');
    if (eq >= 0) {
      args[key.slice(0, eq)] = key.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && typeof next === 'string' && !next.startsWith('--')) {
      args[key] = next;
      i++;
    } else {
      args[key] = true; // bare flag, e.g. --no-save
    }
  }
  return args;
}

function need(args, key, command) {
  const v = args[key];
  if (v === undefined || v === true || v === '') {
    throw new CliError(`missing --${key} for command "${command}"`);
  }
  return v;
}

function num(v, label) {
  if (v === undefined || v === true || v === '') throw new CliError(`missing value for ${label}`);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new CliError(`invalid number for ${label}: ${v}`);
  return n;
}

function parseBool(v, label) {
  if (v === true) return true;
  if (v === false) return false;
  const s = String(v).trim().toLowerCase();
  if (s === '' || s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  throw new CliError(`invalid boolean for ${label}: ${v} (expected true|false)`);
}

function bool(v, label = 'flag') {
  // An optional flag that was not passed is simply false; only a supplied but
  // unparseable value ("--beat maybe") is a usage error.
  if (v === undefined) return false;
  return parseBool(v, `--${label}`);
}

// --no-save is a boolean flag: "--no-save", "--no-save true", "--no-save=false"
function noSave(args) {
  if (args['no-save'] === undefined) return false;
  return parseBool(args['no-save'], '--no-save');
}

function baseName(p) {
  const s = String(p).replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1);
}

function extOf(p) {
  const b = baseName(p);
  const i = b.lastIndexOf('.');
  return i === -1 ? '' : b.slice(i).toLowerCase();
}

function normPath(p) {
  return String(p).replace(/\\/g, '/').toLowerCase();
}

function requireProject(args, command) {
  const p = need(args, 'project', command);
  if (!fs.existsSync(p)) throw new CliError(`project file not found: ${p}`);
  return p;
}

function readProjectFile(projectPath) {
  try {
    return fs.readFileSync(projectPath, 'utf8');
  } catch (e) {
    throw new CliError(`cannot read project file ${projectPath}: ${e.message}`);
  }
}

function loadProject(args, command) {
  const p = requireProject(args, command);
  store.deserialize(readProjectFile(p));
  store.state.currentFile = p;
  return p;
}

// Atomic project write: temp file in the same directory, then rename over the target.
function atomicWrite(file, text) {
  const abs = nodePath.resolve(file);
  const dir = nodePath.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${abs}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, abs);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw new CliError(`failed to write project ${file}: ${e.message}`);
  }
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Cross-process project lock (create-exclusive <project>.lock). Stale locks are
// removed after LOCK_STALE_MS. Keep it simple: one lock file, released in finally.
async function acquireLock(lockPath) {
  const started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      fs.closeSync(fd);
      return () => { try { fs.unlinkSync(lockPath); } catch { /* already gone */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw new CliError(`cannot create project lock ${lockPath}: ${e.message}`);
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(lockPath); continue; }
      } catch { continue; }
      if (Date.now() - started > LOCK_TIMEOUT_MS) {
        throw new CliError(`project is locked by another process: ${lockPath} (delete the .lock file if it is stale)`);
      }
      await sleep(25 + Math.floor(Math.random() * 50));
    }
  }
}

// Read-modify-write under the lock: always re-read the file inside the lock so a
// concurrent import cannot lose media (R15). No write on error and with --no-save.
async function mutateProject(args, command, fn) {
  const projectPath = requireProject(args, command);
  const release = await acquireLock(projectPath + '.lock');
  try {
    store.deserialize(readProjectFile(projectPath));
    store.state.currentFile = projectPath;
    const data = await fn(projectPath);
    if (!noSave(args)) atomicWrite(projectPath, store.serialize());
    return data;
  } finally {
    release();
  }
}

function getClipOrThrow(clipId, command) {
  if (!clipId || clipId === true) throw new CliError(`missing --clip for command "${command}"`);
  const clip = store.getClip(clipId);
  if (!clip) throw new CliError(`clip not found: ${clipId}`);
  return clip;
}

function timeArg(args, key, command) {
  const raw = need(args, key, command);
  const n = num(raw, `--${key}`);
  if (n < 0) throw new CliError(`--${key} must be >= 0 (got ${raw})`);
  if (n > MAX_TIME) throw new CliError(`--${key} is beyond the supported maximum of ${MAX_TIME}s (got ${raw})`);
  return n;
}

function dimension(args, key, fallback) {
  if (args[key] === undefined || args[key] === true) return fallback;
  const n = num(args[key], `--${key}`);
  const rounded = Math.round(n);
  if (!(rounded > 0)) throw new CliError(`--${key} must be > 0 (got ${args[key]})`);
  return rounded;
}

function fpsArg(args, fallback) {
  const v = args.fps === undefined || args.fps === true ? fallback : num(args.fps, '--fps');
  if (!(v > 0)) throw new CliError(`--fps must be > 0 (got ${args.fps === undefined ? fallback : args.fps})`);
  return v;
}

// ---------- ffprobe ----------
function probeMedia(p) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', p]);
    } catch (e) {
      return reject(new CliError(`ffprobe failed to start: ${e.message}`, 3));
    }
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < 4000) stderr += d; });
    child.on('error', err => reject(new CliError(`ffprobe failed to start: ${err.message}`, 3)));
    child.on('close', code => {
      if (code !== 0) {
        return reject(new CliError(`ffprobe failed on ${p} (exit ${code}): ${stderr.trim().slice(-300)}`, 3));
      }
      let info;
      try {
        info = JSON.parse(stdout);
      } catch {
        return reject(new CliError(`ffprobe returned unparsable output for ${p}`, 3));
      }
      const ext = extOf(p);
      const kind = IMAGE_EXT.has(ext) ? 'image' : AUDIO_EXT.has(ext) ? 'audio' : 'video';
      const streams = Array.isArray(info.streams) ? info.streams : [];
      const vStream = streams.find(s => s.codec_type === 'video') || null;
      const aStream = streams.find(s => s.codec_type === 'audio') || null;
      let duration = kind === 'image' ? 5 : Number(vStream && vStream.duration != null ? vStream.duration : (info.format && info.format.duration));
      if (!Number.isFinite(duration) || duration <= 0) duration = kind === 'image' ? 5 : 0;
      let fps = 30;
      if (vStream && vStream.avg_frame_rate) {
        const parts = String(vStream.avg_frame_rate).split('/').map(Number);
        if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) fps = parts[0] / parts[1];
      }
      resolve({
        path: p,
        name: baseName(p),
        kind,
        // L-27: keep ffprobe precision (µs) instead of rounding to milliseconds
        duration: Math.round(duration * 1e6) / 1e6,
        width: vStream ? vStream.width : undefined,
        height: vStream ? vStream.height : undefined,
        fps: Math.round(fps * 100) / 100,
        hasVideo: !!vStream,
        hasAudio: !!aStream
      });
    });
  });
}

// ---------- ffmpeg runner with progress streaming ----------
function runFfmpeg(fullArgs, total, command) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(FFMPEG, ['-progress', 'pipe:1', '-nostats', '-y', ...fullArgs]);
    } catch (e) {
      return reject(new CliError(`ffmpeg failed to start: ${e.message}`, 3));
    }
    let buf = '', stderr = '', lastPct = -1;
    child.stdout.on('data', chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        // ffmpeg reports out_time_ms in microseconds (historical naming quirk)
        if (line.startsWith('out_time_ms=')) {
          const sec = Number(line.slice('out_time_ms='.length)) / 1e6;
          if (Number.isFinite(sec) && sec >= 0 && total > 0) {
            const pct = Math.max(0, Math.min(100, (sec / total) * 100));
            if (pct - lastPct >= 0.5 || pct >= 100) {
              lastPct = pct;
              progress(command, pct, sec);
            }
          }
        }
      }
    });
    child.stderr.on('data', d => { if (stderr.length < 8000) stderr += d; });
    child.on('error', err => reject(new CliError(`ffmpeg failed to start: ${err.message}`, 3)));
    child.on('close', code => resolve({ code: code == null ? -1 : code, stderr: stderr.slice(-2000) }));
  });
}

// ---------- export temp files (textfile= for apostrophe-safe text, filter script) ----------
function collectTexts(project) {
  if (typeof exporter.collectTexts !== 'function') return [];
  try { return exporter.collectTexts(project) || []; } catch { return []; }
}

function prepareTextFiles(texts) {
  if (!texts.length) return { dir: null, files: {} };
  const dir = nodePath.join(os.tmpdir(), `novacut-cli-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  const files = {};
  for (const t of texts) {
    const safe = String(t.id).replace(/[^a-z0-9_.-]+/gi, '_') || 'text';
    const file = nodePath.join(dir, safe + '.txt');
    fs.writeFileSync(file, String(t.text == null ? '' : t.text), 'utf8');
    files[t.id] = file;
  }
  return { dir, files };
}

function replaceFilterComplex(argv, scriptPath) {
  const i = argv.indexOf('-filter_complex');
  if (i >= 0 && i + 1 < argv.length) {
    argv.splice(i, 2, '-filter_complex_script', scriptPath);
  }
  return argv;
}

function cleanupPath(p) {
  if (!p) return;
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
}

// Build + run one render (export or frame). Returns { total, warnings, stderr }.
async function render(project, settings, outPath, opts, command) {
  const texts = collectTexts(project);
  const prep = prepareTextFiles(texts);
  let scriptPath = null;
  const warnings = [];
  try {
    const built = exporter.buildExportArgs(project, settings, outPath, { ...opts, textFiles: prep.files, warnings });
    const fullArgs = Array.isArray(built.args) ? built.args.slice() : [];
    if (typeof built.filterScript === 'string' && built.filterScript.trim()) {
      // R8: Windows caps the command line at 32767 chars - use a filter script file
      scriptPath = nodePath.join(os.tmpdir(), `novacut-cli-filter-${process.pid}-${crypto.randomBytes(4).toString('hex')}.txt`);
      fs.writeFileSync(scriptPath, built.filterScript, 'utf8');
      replaceFilterComplex(fullArgs, scriptPath);
    }
    const dir = nodePath.dirname(outPath);
    if (dir) fs.mkdirSync(dir, { recursive: true });
    const { code, stderr } = await runFfmpeg(fullArgs, built.total, command);
    return { code, stderr, total: built.total, warnings: Array.isArray(built.warnings) ? built.warnings : warnings };
  } finally {
    cleanupPath(prep.dir);
    if (scriptPath) { try { fs.unlinkSync(scriptPath); } catch { /* ignore */ } }
  }
}

// ---------- track / media resolution for `add` ----------
function pickTrack(args, media) {
  const tracks = store.state.project.tracks;
  const spec = args.track && args.track !== true ? args.track : 'first';
  if (spec === 'first') {
    const kind = media.kind === 'audio' ? 'audio' : 'video';
    return tracks.find(t => t.kind === kind) || tracks[0] || null;
  }
  if (spec === 'video' || spec === 'audio') {
    return tracks.find(t => t.kind === spec) || null;
  }
  return store.getTrack(spec);
}

// ---------- commands ----------
function cmdHelp() {
  return {
    usage: 'node cli/cli.mjs <command> [--key value ...]',
    commands: COMMANDS,
    examples: [
      'node cli/cli.mjs new --out project.ncproj',
      'node cli/cli.mjs import --project project.ncproj --files "clip.mp4,audio.mp3"',
      'node cli/cli.mjs add --project project.ncproj --media clip.mp4 --at 0 --track video',
      'node cli/cli.mjs preset --project project.ncproj --name shorts',
      'node cli/cli.mjs beats --project project.ncproj --media music.mp3',
      'node cli/cli.mjs montage --project project.ncproj --shot 1.6 --beat --music music.mp3',
      'node cli/cli.mjs marker --project project.ncproj --add 3.5 --label hook',
      'node cli/cli.mjs brand --project project.ncproj --media logo.png --corner br',
      'node cli/cli.mjs export --project project.ncproj --out out.mp4 --targets "youtube,shorts,square"'
    ],
    notes: [
      'Every modifying command saves the project unless --no-save is passed.',
      'Exit codes: 0 = ok, 2 = usage/validation error, 3 = ffmpeg/ffprobe failure.',
      'Set NOVACUT_CORE, NOVACUT_FFMPEG, NOVACUT_FFPROBE, NOVACUT_FONTS to override module/binary/font locations.',
      'export --targets writes one extra file per size, suffixed with the target id (out.shorts.mp4).'
    ]
  };
}

function cmdNew(args, command) {
  const outPath = need(args, 'out', command);
  store.newProject();
  const saved = !noSave(args);
  if (saved) atomicWrite(outPath, store.serialize());
  return { out: outPath, name: store.state.project.name, saved };
}

function cmdStatus(args, command) {
  loadProject(args, command);
  const p = store.state.project;
  const clips = [];
  for (const t of p.tracks) {
    for (const c of store.clipsSorted(t)) {
      clips.push({
        id: c.id, trackId: t.id, media: c.mediaId, start: c.start, duration: c.duration,
        speed: c.speed, muted: !!c.muted, transition: c.transition || null
      });
    }
  }
  const cues = (p.subtitles || []).map(c => ({ id: c.id, start: c.start, end: c.end, text: c.text }));
  return {
    name: p.name,
    width: p.width,
    height: p.height,
    fps: p.fps,
    duration: store.timelineDuration(),
    tracks: p.tracks.map(t => ({
      id: t.id, kind: t.kind, name: t.name, muted: !!t.muted, locked: !!t.locked, visible: t.visible !== false,
      clips: t.clips.map(c => ({
        id: c.id, media: c.mediaId, start: c.start, duration: c.duration,
        speed: c.speed, muted: !!c.muted, transition: c.transition || null
      }))
    })),
    clips,
    media: p.media.map(m => ({ id: m.id, name: m.name, path: m.path, kind: m.kind, duration: m.duration, width: m.width ?? null, height: m.height ?? null })),
    subtitles: cues,
    subtitleCount: cues.length,
    preset: p.preset || null,
    markers: (p.markers || []).map(m => ({ id: m.id, time: m.time, label: m.label || '' })),
    brand: p.brand ? { ...p.brand } : null,
    mix: p.mix ? { ...p.mix } : null,
    beats: p.beats ? { bpm: p.beats.bpm || null, count: Array.isArray(p.beats.times) ? p.beats.times.length : 0, mediaId: p.beats.mediaId || null } : null,
    warnings: store.state.lastWarnings || []
  };
}

function cmdValidate(args, command) {
  const projectPath = requireProject(args, command);
  const raw = readProjectFile(projectPath);
  let parsed;
  try {
    parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (e) {
    throw new CliError(`invalid project JSON: ${e.message}`);
  }
  const result = store.validateProject(parsed);
  const errors = Array.isArray(result.errors) ? [...result.errors] : [];
  const warnings = Array.isArray(result.warnings) ? [...result.warnings] : [];
  if (result.valid) {
    try {
      store.deserialize(raw);
      const p = store.state.project;
      for (const m of p.media) {
        if (m.path && !fs.existsSync(m.path)) warnings.push(`Media file missing on disk: ${m.path}`);
      }
      for (const t of p.tracks) {
        const clips = store.clipsSorted(t);
        for (let i = 0; i < clips.length - 1; i++) {
          const a = clips[i], b = clips[i + 1];
          const overlap = store.clipEnd(a) - b.start;
          if (overlap > 0.05 && !a.transition) {
            warnings.push(`Track "${t.name}": clips ${a.id} and ${b.id} overlap by ${overlap.toFixed(2)}s without a transition.`);
          }
        }
      }
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { valid: result.valid && errors.length === 0, errors, warnings };
}

async function cmdImport(args, command) {
  const filesArg = need(args, 'files', command);
  const files = String(filesArg).split(',').map(s => s.trim()).filter(Boolean);
  if (!files.length) throw new CliError('--files contained no usable paths');
  return mutateProject(args, command, async () => {
    const imported = [], skipped = [];
    const existing = new Set(store.state.project.media.map(m => normPath(m.path)));
    for (const f of files) {
      // media.path must be local + absolute (renderer/js/validate.js); resolve here
      const abs = nodePath.resolve(f);
      const ext = extOf(abs);
      if (!MEDIA_EXT.has(ext)) {
        skipped.push({ file: f, reason: `unsupported file type "${ext || '(none)'}"` });
        continue;
      }
      if (!fs.existsSync(abs)) {
        skipped.push({ file: f, reason: 'file not found' });
        continue;
      }
      if (existing.has(normPath(abs))) {
        skipped.push({ file: f, reason: 'already imported' });
        continue;
      }
      try {
        const info = await probeMedia(abs);
        const m = store.addMediaInfo(info);
        existing.add(normPath(abs));
        imported.push({
          id: m.id, name: m.name, kind: m.kind, duration: m.duration,
          width: m.width ?? null, height: m.height ?? null
        });
      } catch (e) {
        skipped.push({ file: f, reason: e.message, probeFailed: true });
      }
    }
    if (!imported.length) {
      const onlyDuplicates = skipped.length > 0 && skipped.every(s => s.reason === 'already imported');
      if (!onlyDuplicates) {
        const probeFailed = skipped.some(s => s.probeFailed);
        const err = new CliError(probeFailed ? 'no media could be imported (probe failed)' : 'no media could be imported', probeFailed ? 3 : 2);
        err.warnings = skipped.map(s => `${s.file}: ${s.reason}`);
        throw err;
      }
    }
    return { imported, skipped, count: imported.length };
  });
}

async function cmdAdd(args, command) {
  const ref = need(args, 'media', command);
  const at = timeArg(args, 'at', command);
  return mutateProject(args, command, () => {
    const media = store.state.project.media.find(m => m.name === ref) || store.getMedia(ref);
    if (!media) throw new CliError(`media not found (by name or id): ${ref}`);
    const track = pickTrack(args, media);
    if (!track) throw new CliError(`no suitable track for --track ${args.track || 'first'}`);
    if (track.locked) throw new CliError(`track "${track.name}" is locked`);
    if (!store.compatible(track, media)) {
      throw new CliError(`media "${media.name}" (${media.kind}) is not compatible with track "${track.name}" (${track.kind})`);
    }
    const clip = store.addClipToTrack(track.id, media.id, at);
    if (!clip) throw new CliError(`failed to add clip to track "${track.name}"`);
    return { clipId: clip.id, start: clip.start, trackName: track.name };
  });
}

async function cmdSplit(args, command) {
  const clipId = need(args, 'clip', command);
  const at = timeArg(args, 'at', command);
  return mutateProject(args, command, () => {
    const clip = getClipOrThrow(clipId, command);
    const b = store.splitClipAt(clip, at);
    if (!b) {
      throw new CliError(`split point ${at}s is not strictly inside clip ${clip.id} (${clip.start}..${store.clipEnd(clip)})`);
    }
    const a = store.getClip(clip.id) || clip;
    return { newClipId: b.id, clipIds: [a.id, b.id] };
  });
}

async function cmdTrim(args, command) {
  const clipId = need(args, 'clip', command);
  const start = timeArg(args, 'start', command);
  const end = timeArg(args, 'end', command);
  const dur = end - start;
  if (dur < 0.1) throw new CliError(`trimmed duration would be ${dur}s (minimum 0.1s)`);
  return mutateProject(args, command, () => {
    const clip = getClipOrThrow(clipId, command);
    if (!store.moveClip(clip.id, start)) throw new CliError(`cannot move clip ${clip.id} to ${start}s`);
    if (!store.setClipDuration(clip.id, dur)) throw new CliError(`cannot trim clip ${clip.id} to ${dur}s`);
    const after = store.getClip(clip.id);
    return { clipId: clip.id, start: after.start, duration: after.duration };
  });
}

async function cmdMove(args, command) {
  const clipId = need(args, 'clip', command);
  const to = timeArg(args, 'to', command);
  const trackSpec = args.track && args.track !== true ? String(args.track) : null;
  return mutateProject(args, command, () => {
    const clip = getClipOrThrow(clipId, command);
    let trackId = null;
    if (trackSpec) {
      const target = store.getTrack(trackSpec)
        || (trackSpec === 'video' || trackSpec === 'audio'
          ? store.state.project.tracks.find(t => t.kind === trackSpec)
          : null);
      if (!target) throw new CliError(`track not found: ${trackSpec}`);
      if (target.locked) throw new CliError(`track "${target.name}" is locked`);
      const media = store.getMedia(clip.mediaId);
      if (!media || !store.compatible(target, media)) {
        throw new CliError(`media of clip ${clip.id} is not compatible with track "${target.name}" (${target.kind})`);
      }
      trackId = target.id;
    }
    if (!store.moveClip(clip.id, to, trackId)) throw new CliError(`move refused for clip ${clip.id}`);
    const after = store.getClip(clip.id);
    const track = store.findClipTrack(clip.id);
    return { clipId: clip.id, start: after.start, trackId: track ? track.id : null };
  });
}

async function cmdProps(args, command) {
  const clipId = need(args, 'clip', command);
  const patch = [];
  const addNum = (key, field) => {
    if (args[key] === undefined) return;
    const v = num(args[key], `--${key}`);
    if (field === 'speed' && !(v > 0)) throw new CliError(`--speed must be > 0 (got ${args[key]})`);
    patch.push([field, v]);
  };
  addNum('speed', 'speed');
  addNum('volume', 'volume');
  addNum('opacity', 'opacity');
  addNum('fade-in', 'fadeIn');
  addNum('fade-out', 'fadeOut');
  addNum('scale', 'transform.scale');
  addNum('rotation', 'transform.rotation');
  addNum('x', 'transform.x');
  addNum('y', 'transform.y');
  if (args.muted !== undefined) patch.push(['muted', bool(args.muted)]);
  const titlePatch = {};
  if (args.title !== undefined && args.title !== true) titlePatch.text = String(args.title);
  if (args['title-on'] !== undefined) titlePatch.on = bool(args['title-on']);
  if (args['title-size'] !== undefined) titlePatch.size = num(args['title-size'], '--title-size');
  if (Object.keys(titlePatch).length) patch.push(['title', titlePatch]);
  if (!patch.length) throw new CliError('no clip properties given (see help for --speed, --volume, ...)');
  return mutateProject(args, command, () => {
    getClipOrThrow(clipId, command);
    for (const [field, value] of patch) {
      if (!store.setClipProp(clipId, field, value)) throw new CliError(`store rejected ${field}=${JSON.stringify(value)} for clip ${clipId}`);
    }
    const clip = store.getClip(clipId);
    return {
      clipId,
      speed: clip.speed, volume: clip.volume, opacity: clip.opacity, muted: clip.muted,
      fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, transform: clip.transform, title: clip.title
    };
  });
}

async function cmdTransition(args, command) {
  const clipId = need(args, 'clip', command);
  const type = args.type && args.type !== true ? String(args.type) : null;
  if (!type) throw new CliError('missing --type for transition');
  if (!TRANSITIONS.has(type)) {
    throw new CliError(`invalid --type "${type}" (expected one of: ${[...TRANSITIONS].join('|')})`);
  }
  let duration;
  if (args.duration !== undefined && args.duration !== true) {
    duration = num(args.duration, '--duration');
    if (!(duration > 0)) throw new CliError(`--duration must be > 0 (got ${args.duration})`);
  }
  return mutateProject(args, command, () => {
    const clip = getClipOrThrow(clipId, command);
    const patch = { type };
    if (duration !== undefined) patch.duration = duration;
    const ok = store.setTransition(clip.id, patch);
    const applied = store.getClip(clip.id).transition;
    if (!ok || !applied) {
      throw new CliError(`cannot apply a transition to clip ${clip.id}: it has no following clip on its track, or the overlap is too small`);
    }
    return { clipId, transition: applied };
  });
}

async function cmdDelete(args, command) {
  const clipId = need(args, 'clip', command);
  return mutateProject(args, command, () => {
    const clip = getClipOrThrow(clipId, command);
    const track = store.findClipTrack(clip.id);
    if (!track) throw new CliError(`track not found for clip ${clip.id}`);
    if (track.locked) throw new CliError(`cannot delete clip ${clip.id}: track "${track.name}" is locked`);
    store.selectClip(clip.id);
    if (!store.deleteSelection()) throw new CliError(`delete failed for clip ${clip.id}`);
    return { deleted: clip.id };
  });
}

async function cmdSubtitleImport(args, command) {
  const file = need(args, 'file', command);
  if (!fs.existsSync(file)) throw new CliError(`subtitle file not found: ${file}`);
  return mutateProject(args, command, () => {
    const raw = fs.readFileSync(file, 'utf8');
    // subtitles.js tsToSec cannot parse SRT comma-milliseconds ("HH:MM:SS,mmm");
    // normalize commas to dots on timestamp lines only (text lines untouched).
    const text = raw.split('\n').map(line =>
      line.includes('-->') ? line.replace(/(\d),(\d{3})/g, '$1.$2') : line
    ).join('\n');
    const parsed = subtitles.parseSubtitles(text, extOf(file));
    const cues = parsed.filter(c => Number.isFinite(c.start) && Number.isFinite(c.end));
    store.importSubtitleCues(cues);
    return {
      file, imported: cues.length,
      skipped: parsed.length - cues.length,
      subtitleCount: store.state.project.subtitles.length
    };
  });
}

async function cmdSubtitleAdd(args, command) {
  const start = timeArg(args, 'start', command);
  const end = num(need(args, 'end', command), '--end');
  const text = args.text !== undefined && args.text !== true ? String(args.text) : '';
  if (!text) throw new CliError('missing --text');
  if (!(end > start)) throw new CliError(`subtitle end (${end}) must be after start (${start})`);
  return mutateProject(args, command, () => {
    store.addSubtitleCue({ start, end, text });
    return { subtitleCount: store.state.project.subtitles.length };
  });
}

function cmdSubtitleList(args, command) {
  loadProject(args, command);
  const cues = (store.state.project.subtitles || []).map(c => ({ id: c.id, start: c.start, end: c.end, text: c.text }));
  return { cues, count: cues.length };
}

// "out.mp4" + ".shorts" -> "out.shorts.mp4"
function withSuffix(p, suffix) {
  if (!suffix) return p;
  const slash = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  const dot = p.lastIndexOf('.');
  return dot > slash ? p.slice(0, dot) + suffix + p.slice(dot) : p + suffix;
}

function exportTargetsById() {
  const map = new Map();
  if (presets && Array.isArray(presets.EXPORT_TARGETS)) {
    for (const t of presets.EXPORT_TARGETS) map.set(t.id, t);
  }
  return map;
}

async function cmdExport(args, command) {
  const outPath = need(args, 'out', command);
  const format = args.format && args.format !== true ? String(args.format) : 'mp4';
  if (!FORMATS.includes(format)) throw new CliError(`invalid --format "${format}" (expected ${FORMATS.join('|')})`);
  const quality = args.quality && args.quality !== true ? String(args.quality) : 'medium';
  if (!QUALITIES.includes(quality)) throw new CliError(`invalid --quality "${quality}" (expected ${QUALITIES.join('|')})`);
  loadProject(args, command);
  const proj = store.state.project;
  const base = {
    quality,
    format,
    videoOnly: false,
    loudnorm: args.loudnorm !== undefined ? parseBool(args.loudnorm, '--loudnorm') : undefined,
    ducking: args.ducking !== undefined ? parseBool(args.ducking, '--ducking') : undefined,
    fitOverride: args.fit && args.fit !== true ? String(args.fit) : null
  };
  // FIT_IDS lives in util.js (presets.js does not export it), so validate against util.
  if (base.fitOverride && util && Array.isArray(util.FIT_IDS) && !util.FIT_IDS.includes(base.fitOverride)) {
    throw new CliError(`invalid --fit "${base.fitOverride}" (expected ${util.FIT_IDS.join('|')})`);
  }
  const warnings = [...(store.state.lastWarnings || [])];

  // optional batch: --targets "hd1080,shorts,square" writes one file per size
  const targetSpec = args.targets && args.targets !== true
    ? String(args.targets).split(',').map(s => s.trim()).filter(Boolean)
    : [];
  const known = exportTargetsById();
  const outputs = [];
  const jobs = [{
    path: outPath,
    settings: {
      ...base,
      width: dimension(args, 'width', proj.width || 1920),
      height: dimension(args, 'height', proj.height || 1080),
      fps: fpsArg(args, proj.fps || 30)
    },
    label: 'primary'
  }];
  const seen = new Set([`${jobs[0].settings.width}x${jobs[0].settings.height}`]);
  for (const id of targetSpec) {
    const t = known.get(id);
    if (!t) throw new CliError(`unknown export target "${id}" (expected ${[...known.keys()].join('|')})`);
    const key = `${t.width}x${t.height}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const projectAspect = (proj.width || 16) / (proj.height || 9);
    const differs = Math.abs(t.width / t.height - projectAspect) > 0.02;
    jobs.push({
      path: withSuffix(outPath, '.' + t.id),
      settings: {
        ...base,
        width: t.width,
        height: t.height,
        fps: t.fps || jobs[0].settings.fps,
        fitOverride: base.fitOverride || (differs ? 'blur' : null)
      },
      label: t.label || t.id
    });
  }

  for (const job of jobs) {
    const { code, stderr, total, warnings: buildWarnings } = await render(proj, job.settings, job.path, { videoOnly: false }, command);
    warnings.push(...buildWarnings);
    if (code !== 0) {
      const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500);
      throw new CliError(`ffmpeg export failed (exit ${code})${tail ? ': ' + tail : ''}`, 3);
    }
    if (!fs.existsSync(job.path)) throw new CliError(`ffmpeg exited 0 but produced no output at ${job.path}`, 3);
    outputs.push({
      out: job.path,
      label: job.label,
      width: job.settings.width,
      height: job.settings.height,
      fps: job.settings.fps,
      seconds: total
    });
  }
  return {
    out: outPath,
    seconds: outputs[0] ? outputs[0].seconds : 0,
    exitCode: 0,
    outputs,
    warnings
  };
}

async function cmdFrame(args, command) {
  const at = timeArg(args, 'at', command);
  const pngPath = need(args, 'out', command);
  if (extOf(pngPath) !== '.png') {
    throw new CliError(`--out must be a .png path for frame (got ${pngPath})`);
  }
  loadProject(args, command);
  const proj = store.state.project;
  const duration = store.timelineDuration();
  if (at > duration + 1e-9) {
    throw new CliError(`--at ${at}s is beyond the timeline (${duration.toFixed(3)}s)`);
  }
  const settings = {
    width: dimension(args, 'width', proj.width || 1920),
    height: dimension(args, 'height', proj.height || 1080),
    fps: fpsArg(args, proj.fps || 30),
    quality: args.quality && args.quality !== true ? String(args.quality) : 'medium',
    format: 'mp4',
    videoOnly: true
  };
  const warnings = [...(store.state.lastWarnings || [])];
  const texts = collectTexts(proj);
  const prep = prepareTextFiles(texts);
  let scriptPath = null;
  try {
    const built = exporter.buildExportArgs(proj, settings, pngPath, { videoOnly: true, textFiles: prep.files, warnings });
    let fullArgs = Array.isArray(built.args) ? built.args.slice() : [];
    if (typeof built.filterScript === 'string' && built.filterScript.trim()) {
      scriptPath = nodePath.join(os.tmpdir(), `novacut-cli-filter-${process.pid}-${crypto.randomBytes(4).toString('hex')}.txt`);
      fs.writeFileSync(scriptPath, built.filterScript, 'utf8');
      replaceFilterComplex(fullArgs, scriptPath);
    }
    // buildExportArgs appends the output path last; replace it with the frame args.
    fullArgs = fullArgs.slice(0, -1);
    fullArgs.push('-ss', String(at), '-frames:v', '1', pngPath);
    const dir = nodePath.dirname(pngPath);
    if (dir) fs.mkdirSync(dir, { recursive: true });
    const { code, stderr } = await runFfmpeg(fullArgs, built.total, command);
    if (code !== 0) {
      const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500);
      throw new CliError(`ffmpeg frame capture failed (exit ${code})${tail ? ': ' + tail : ''}`, 3);
    }
    if (!fs.existsSync(pngPath)) {
      throw new CliError(`ffmpeg exited 0 but produced no PNG at ${pngPath}`, 3);
    }
    return { png: pngPath, seconds: at, warnings };
  } finally {
    cleanupPath(prep.dir);
    if (scriptPath) { try { fs.unlinkSync(scriptPath); } catch { /* ignore */ } }
  }
}

// ---------- creator commands ----------
// Resolve a media reference: exact id, exact file name, or unique basename.
function resolveMedia(ref, command) {
  const p = store.state.project;
  const wanted = String(ref || '').trim();
  if (!wanted) throw new CliError(`empty media reference for command "${command}"`);
  const byId = p.media.find(m => m.id === wanted);
  if (byId) return byId;
  const byName = p.media.find(m => m.name === wanted);
  if (byName) return byName;
  const byBase = p.media.filter(m => normPath(m.path) === normPath(nodePath.resolve(wanted)));
  if (byBase.length === 1) return byBase[0];
  throw new CliError(`media not found: ${wanted} (imported: ${p.media.map(m => m.name).join(', ') || 'none'})`);
}

function pickAudioMedia(args, command) {
  if (args.media && args.media !== true) return resolveMedia(args.media, command);
  const audio = store.state.project.media.filter(m => m.kind === 'audio');
  if (!audio.length) throw new CliError('no audio media imported; pass --media <file> or import music first');
  return audio[0];
}

// Decode an audio file to mono float samples with ffmpeg (beat analysis input).
function decodePcm(p, maxSeconds = 180, sampleRate = 16000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(FFMPEG, ['-v', 'quiet', '-i', p, '-t', String(maxSeconds), '-f', 'f32le', '-ac', '1', '-ar', String(sampleRate), '-']);
    } catch (e) {
      return reject(new CliError(`ffmpeg failed to start: ${e.message}`, 3));
    }
    const chunks = [];
    let bytes = 0;
    child.stdout.on('data', d => { chunks.push(d); bytes += d.length; });
    child.stderr.on('data', () => {});
    child.on('error', err => reject(new CliError(`ffmpeg failed to start: ${err.message}`, 3)));
    child.on('close', code => {
      if (code !== 0) return reject(new CliError(`ffmpeg could not decode audio from ${p} (exit ${code})`, 3));
      const buf = Buffer.concat(chunks, bytes);
      const usable = buf.length - (buf.length % 4);
      const samples = new Float32Array(usable / 4);
      for (let i = 0; i < samples.length; i++) samples[i] = buf.readFloatLE(i * 4);
      resolve({ samples, sampleRate });
    });
  });
}

function presetList() {
  return presets && Array.isArray(presets.PROJECT_PRESETS) ? presets.PROJECT_PRESETS : [];
}

async function cmdPreset(args, command) {
  if (bool(args.list)) {
    return {
      presets: presetList().map(p => ({ id: p.id, label: p.label, width: p.width, height: p.height, aspect: p.aspect })),
      targets: presets && Array.isArray(presets.EXPORT_TARGETS)
        ? presets.EXPORT_TARGETS.map(t => ({ id: t.id, label: t.label, width: t.width, height: t.height }))
        : []
    };
  }
  if (!presets) throw new CliError('presets module unavailable');
  return mutateProject(args, command, async () => {
    if (args.name && args.name !== true) {
      const id = String(args.name);
      const known = presetList().map(p => p.id);
      if (!known.includes(id)) throw new CliError(`unknown preset "${id}" (expected ${known.join('|')})`);
      store.setProjectPreset(id);
    } else {
      const p = store.state.project;
      const w = dimension(args, 'width', p.width);
      const h = dimension(args, 'height', p.height);
      store.setProjectFormat(w, h, fpsArg(args, p.fps));
    }
    const p = store.state.project;
    return {
      preset: p.preset || null,
      width: p.width,
      height: p.height,
      fps: p.fps,
      aspect: presets.aspectLabel(p.width, p.height)
    };
  });
}

async function cmdMarker(args, command) {
  return mutateProject(args, command, async () => {
    const markers = () => (store.state.project.markers || []).map(m => ({ id: m.id, time: m.time, label: m.label || '' }));
    if (bool(args.clear)) {
      store.clearMarkers();
      return { cleared: true, markers: markers() };
    }
    if (args.remove && args.remove !== true) {
      if (!store.removeMarker(String(args.remove))) throw new CliError(`marker not found: ${args.remove}`);
      return { removed: String(args.remove), markers: markers() };
    }
    if (args.rename && args.rename !== true) {
      const label = args.label && args.label !== true ? String(args.label) : '';
      if (!store.updateMarker(String(args.rename), { label })) throw new CliError(`marker not found: ${args.rename}`);
      return { renamed: String(args.rename), markers: markers() };
    }
    if (args.add !== undefined) {
      const t = timeArg(args, 'add', command);
      const label = args.label && args.label !== true ? String(args.label) : '';
      const marker = store.addMarker(t, label);
      return { added: marker, markers: markers() };
    }
    return { markers: markers(), count: markers().length };
  });
}

async function cmdBrand(args, command) {
  return mutateProject(args, command, async () => {
    const patch = {};
    if (args.on !== undefined) patch.on = parseBool(args.on, '--on');
    if (args.media !== undefined) {
      if (args.media === true) throw new CliError('--media needs a file name, media id, or "none"');
      const ref = String(args.media);
      if (ref === 'none' || ref === '') patch.mediaId = null;
      else {
        const media = resolveMedia(ref, command);
        if (media.kind !== 'image') throw new CliError(`brand watermark must be an image (got ${media.kind}: ${media.name})`);
        patch.mediaId = media.id;
        patch.on = true;
      }
    }
    if (args.corner !== undefined && args.corner !== true) {
      const corner = String(args.corner);
      // All eight brand-watermark positions the model/exporter support. (The
      // canonical list is validate.js BRAND_CORNERS; presets.js has no such export.)
      const corners = ['tl', 'tc', 'tr', 'ml', 'mr', 'bl', 'bc', 'br'];
      const ids = corners.map(c => (typeof c === 'string' ? c : c.id));
      if (!ids.includes(corner)) throw new CliError(`invalid --corner "${corner}" (expected ${ids.join('|')})`);
      patch.corner = corner;
    }
    if (args.scale !== undefined && args.scale !== true) patch.scale = clamp01(num(args.scale, '--scale'), 0.01, 1);
    if (args.opacity !== undefined && args.opacity !== true) patch.opacity = clamp01(num(args.opacity, '--opacity'), 0, 1);
    if (args.margin !== undefined && args.margin !== true) patch.margin = Math.max(0, Math.round(num(args.margin, '--margin')));
    if (!Object.keys(patch).length) throw new CliError('brand needs at least one of --on/--media/--corner/--scale/--margin/--opacity');
    store.setBrand(patch);
    const br = store.state.project.brand || {};
    const media = br.mediaId ? store.getMedia(br.mediaId) : null;
    return { ...br, media: media ? media.name : null };
  });
}

function clamp01(v, lo, hi) {
  if (!Number.isFinite(v)) throw new CliError('expected a number');
  return Math.min(hi, Math.max(lo, v));
}

async function cmdMix(args, command) {
  return mutateProject(args, command, async () => {
    const patch = {};
    if (args.ducking !== undefined) patch.ducking = parseBool(args.ducking, '--ducking');
    if (args.loudnorm !== undefined) patch.loudnorm = parseBool(args.loudnorm, '--loudnorm');
    // music/voice gain may reach 2 to match the model (validate.js clamps
    // musicVolume/voiceVolume to 0..2), not just 0..1.
    if (args.music !== undefined && args.music !== true) patch.musicVolume = clamp01(num(args.music, '--music'), 0, 2);
    if (args.voice !== undefined && args.voice !== true) patch.voiceVolume = clamp01(num(args.voice, '--voice'), 0, 2);
    if (!Object.keys(patch).length) throw new CliError('mix needs at least one of --ducking/--loudnorm/--music/--voice');
    store.setMix(patch);
    return { ...(store.state.project.mix || {}) };
  });
}

async function cmdBeats(args, command) {
  if (!beatLib || typeof beatLib.detectBeats !== 'function') throw new CliError('beat detection module unavailable');
  return mutateProject(args, command, async () => {
    const media = pickAudioMedia(args, command);
    const maxSeconds = args['max-seconds'] !== undefined && args['max-seconds'] !== true
      ? Math.max(1, num(args['max-seconds'], '--max-seconds'))
      : Math.min(300, Math.max(1, media.duration || 60));
    const { samples, sampleRate } = await decodePcm(media.path, maxSeconds);
    const analysis = beatLib.detectBeats(samples, sampleRate);
    if (!analysis || !analysis.ok) {
      throw new CliError(`beat detection failed: ${(analysis && analysis.reason) || 'no usable onsets'}`, 3);
    }
    store.setBeats(analysis, media.id);
    return {
      media: media.name,
      bpm: analysis.bpm || null,
      beats: (analysis.beats || []).length,
      onsets: (analysis.onsets || []).length,
      duration: analysis.duration,
      sampleRate
    };
  });
}

async function cmdMontage(args, command) {
  if (!montageLib || typeof montageLib.planMontage !== 'function') throw new CliError('montage module unavailable');
  return mutateProject(args, command, async () => {
    const p = store.state.project;
    const spec = args.media && args.media !== true
      ? String(args.media).split(',').map(s => s.trim()).filter(Boolean)
      : null;
    let items = p.media.filter(m => m.kind !== 'audio');
    if (spec) items = spec.map(ref => resolveMedia(ref, command)).filter(m => m && m.kind !== 'audio');
    if (!items.length) throw new CliError('no video/photo media available for a montage');

    const shot = args.shot !== undefined && args.shot !== true ? num(args.shot, '--shot') : 2;
    if (!(shot > 0)) throw new CliError('--shot must be > 0');
    const transition = args.transition && args.transition !== true ? String(args.transition) : 'fade';
    if (!TRANSITIONS.has(transition)) throw new CliError(`invalid --transition "${transition}"`);
    const tdur = args['transition-duration'] !== undefined && args['transition-duration'] !== true
      ? num(args['transition-duration'], '--transition-duration')
      : 0.35;
    const cachedBeats = p.beats && Array.isArray(p.beats.times) ? p.beats.times : [];
    const useBeats = bool(args.beat) && cachedBeats.length > 1;
    const musicRef = args.music && args.music !== true ? resolveMedia(args.music, command) : null;
    if (musicRef && musicRef.kind !== 'audio') throw new CliError(`--music must be an audio file (got ${musicRef.name})`);
    const musicDur = musicRef && musicRef.duration > 0 ? musicRef.duration : null;
    const targetDuration = args.duration !== undefined && args.duration !== true
      ? Math.max(0.4, num(args.duration, '--duration'))
      : musicDur;

    const plan = montageLib.planMontage({
      items: items.map(m => ({ mediaId: m.id, kind: m.kind, duration: m.duration, name: m.name })),
      shotSeconds: shot,
      beats: useBeats ? cachedBeats : [],
      beatSync: useBeats,
      transition,
      transitionDuration: tdur,
      duration: targetDuration
    });
    if (!plan || !plan.clips.length) throw new CliError('could not plan a montage from those clips');

    const track = store.addTrack('video');
    if (args['track-name'] && args['track-name'] !== true) track.name = String(args['track-name']).slice(0, 120);
    const created = store.applyMontage(track.id, plan);
    if (!created) throw new CliError('could not apply the montage plan');

    let musicOut = null;
    if (musicRef) {
      let at = p.tracks.find(t => t.kind === 'audio' && (t.role || 'music') === 'music' && !t.locked)
        || p.tracks.find(t => t.kind === 'audio' && !t.locked);
      if (!at) at = store.addTrack('audio');
      const clip = store.addClipToTrack(at.id, musicRef.id, 0);
      if (clip) {
        clip.duration = Math.min(musicRef.duration || plan.total, Math.max(plan.total, shot));
        store.reconcileTrack(at);
      }
      musicOut = { track: at.name, media: musicRef.name };
    }
    return {
      track: track.name,
      trackId: track.id,
      shots: plan.shots,
      total: plan.total,
      beatSynced: !!plan.beatSynced,
      clips: plan.clips.length,
      music: musicOut
    };
  });
}

// ---------- dispatcher ----------
async function run(command, args) {
  switch (command) {
    case 'help': return cmdHelp();
    case 'new': return cmdNew(args, command);
    case 'status': return cmdStatus(args, command);
    case 'validate': return cmdValidate(args, command);
    case 'import': return cmdImport(args, command);
    case 'add': return cmdAdd(args, command);
    case 'split': return cmdSplit(args, command);
    case 'trim': return cmdTrim(args, command);
    case 'move': return cmdMove(args, command);
    case 'props': return cmdProps(args, command);
    case 'transition': return cmdTransition(args, command);
    case 'delete': return cmdDelete(args, command);
    case 'subtitle-import': return cmdSubtitleImport(args, command);
    case 'subtitle-add': return cmdSubtitleAdd(args, command);
    case 'subtitle-list': return cmdSubtitleList(args, command);
    case 'export': return cmdExport(args, command);
    case 'frame': return cmdFrame(args, command);
    case 'preset': return cmdPreset(args, command);
    case 'marker': return cmdMarker(args, command);
    case 'brand': return cmdBrand(args, command);
    case 'mix': return cmdMix(args, command);
    case 'beats': return cmdBeats(args, command);
    case 'montage': return cmdMontage(args, command);
    default: {
      const e = new CliError('unknown command');
      e.warnings = COMMANDS;
      throw e;
    }
  }
}

export async function runCli(argv = []) {
  argv = Array.isArray(argv) ? argv : [];
  const command = argv.length && typeof argv[0] === 'string' ? argv[0] : 'help';
  const args = parseArgs(argv.slice(1));
  try {
    const data = await run(command, args);
    out({ ok: true, command, data });
    return 0;
  } catch (e) {
    if (e instanceof CliError) {
      out({ ok: false, command, error: e.message, warnings: e.warnings || [] });
      return e.code;
    }
    out({ ok: false, command, error: (e && e.message) || String(e), warnings: [] });
    return 2;
  }
}

// ---------- self-execution ----------
const selfPath = (process.argv[1] || '').replace(/\\/g, '/');
if (selfPath.endsWith('cli.mjs')) {
  runCli(process.argv.slice(2))
    .then(code => { process.exitCode = code; })
    .catch(() => { process.exitCode = 2; });
}
