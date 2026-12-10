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

// Auto Cut engine (renderer/js/autocut.js). Loaded separately from the core set:
// an older install may not ship it, and silence/autocut then report "module
// unavailable" instead of taking down every other command at startup.
let autocutLib = null;
try {
  autocutLib = await import(pathToFileURL(CORE + 'autocut.js').href);
} catch { /* optional module */ }

// Scene detection engine (renderer/js/scenes.js). Loaded separately like autocut:
// an older install may not ship it, and `scenes` then reports "scene module
// unavailable" (exit 2) instead of taking down every other command at startup.
let scenesLib = null;
try {
  scenesLib = await import(pathToFileURL(CORE + 'scenes.js').href);
} catch { /* optional module */ }

// Sound-effect synthesis engine (renderer/js/sfx.js, Sprint 5). Loaded
// optionally like autocut/scenes: an older install may not ship it, and `sfx`
// then reports "sfx module unavailable" (exit 2) instead of taking down every
// other command at startup.
let sfxLib = null;
try {
  sfxLib = await import(pathToFileURL(CORE + 'sfx.js').href);
} catch { /* optional module */ }

// Voice Kit (Sprint 12B): renderer/js/tts.js carries the text rules (the
// engine mirror in main.js) and renderer/js/ttspipeline.js the pure PowerShell
// script builders/parsers + pitch math shared with the GUI engine. Both load
// optionally like the engines above: `tts` then reports "tts module
// unavailable" (exit 2) instead of taking down every other command.
let ttsRulesLib = null, ttsPipeLib = null;
try {
  ttsRulesLib = await import(pathToFileURL(CORE + 'tts.js').href);
} catch { /* optional module */ }
try {
  ttsPipeLib = await import(pathToFileURL(CORE + 'ttspipeline.js').href);
} catch { /* optional module */ }

// Shorts Factory engine (renderer/js/highlights.js, Sprint 7). Loaded
// optionally like autocut/scenes: an older install may not ship it, and
// `shorts` then reports "highlight module unavailable" (exit 2) instead of
// taking down every other command at startup.
let highlightsLib = null;
try {
  highlightsLib = await import(pathToFileURL(CORE + 'highlights.js').href);
} catch { /* optional module */ }

// Repurposing Pipeline engine (renderer/js/shortspipeline.js, Sprint 24A).
// Loaded optionally like the engines above: `shorts` then reports "shorts
// pipeline module unavailable" (exit 2) only when --materialize/--export-queue
// need it; plain planning keeps working with highlights.js alone.
let shortsPipelineLib = null;
try {
  shortsPipelineLib = await import(pathToFileURL(CORE + 'shortspipeline.js').href);
} catch { /* optional module */ }

// Word-timing engine (renderer/js/wordtiming.js, Sprint 11A). Loaded
// optionally like the engines above: an older install may not ship it, and
// `transcript-import` then reports "wordtiming module unavailable" (exit 2)
// instead of taking down every other command at startup.
let wordtimingLib = null;
try {
  wordtimingLib = await import(pathToFileURL(CORE + 'wordtiming.js').href);
} catch { /* optional module */ }

// Transcript Editing engine (renderer/js/transcript.js, Sprint 21A). Loaded
// optionally like the engines above: an older install may not ship it, and
// `transcript-clean` then reports "transcript module unavailable" (exit 2)
// instead of taking down every other command at startup.
let transcriptLib = null;
try {
  transcriptLib = await import(pathToFileURL(CORE + 'transcript.js').href);
} catch { /* optional module */ }

// Spoken-Word Footage Search engine (renderer/js/footageSearch.js, Sprint 37A).
// Loaded optionally like the engines above: an older install may not ship it,
// and `transcript-search` then reports "footage search module unavailable"
// (exit 2) instead of taking down every other command at startup.
let footageLib = null;
try {
  footageLib = await import(pathToFileURL(CORE + 'footageSearch.js').href);
} catch { /* optional module */ }

// Recipe engine (renderer/js/recipes.js, Sprint 16). Loaded optionally like
// autocut/scenes/sfx: an older install may not ship it, and `recipe` then
// reports "recipe module unavailable" (exit 2) instead of taking down every
// other command at startup.
let recipesLib = null;
try {
  recipesLib = await import(pathToFileURL(CORE + 'recipes.js').href);
} catch { /* optional module */ }

// Review & Feedback engine (renderer/js/feedback.js, Sprint 17A). Loaded
// optionally like the engines above: an older install may not ship it, and
// `feedback-import` then reports "feedback module unavailable" (exit 2)
// instead of taking down every other command at startup.
let feedbackLib = null;
try {
  feedbackLib = await import(pathToFileURL(CORE + 'feedback.js').href);
} catch { /* optional module */ }

// Cover Studio engine (renderer/js/covers.js, Sprint 14A; headless surface
// added in Sprint 25). Loaded optionally like the engines above: `covers` then
// reports "cover module unavailable" (exit 2) instead of taking down every
// other command at startup. Pure + deterministic; the recipe cover-generate
// step dispatches through the same command.
let coversLib = null;
try {
  coversLib = await import(pathToFileURL(CORE + 'covers.js').href);
} catch { /* optional module */ }

// Upload-metadata engine (renderer/js/uploadmeta.js, Sprint 34). Loaded
// optionally like the engines above: `chapters` then reports "uploadmeta
// module unavailable" (exit 2) instead of taking down every other command at
// startup. Pure + deterministic (no imports at all).
let uploadmetaLib = null;
try {
  uploadmetaLib = await import(pathToFileURL(CORE + 'uploadmeta.js').href);
} catch { /* optional module */ }

// Media & Project Organization engine (renderer/js/mediaorg.js, Sprint 18A;
// recipe surface added in Sprint 25). Loaded optionally like the engines
// above: the recipe broll-suggest step then reports "media-organization module
// unavailable" (exit 2). There is deliberately NO `mediaorg` CLI command (the
// agent-facing gap is documented in docs/AGENT-MCP.md): the engine's query
// helpers are consumed by the GUI and by the read-only recipe step.
let mediaorgLib = null;
try {
  mediaorgLib = await import(pathToFileURL(CORE + 'mediaorg.js').href);
} catch { /* optional module */ }

// Sprint 93-C (task-158): the LIBRARY ENGINES + the preset interchange engine
// (the CLI library surface's heads). Loaded optionally like every engine
// above: `library`/`bundle` then report "<engine> module unavailable" (exit 2)
// instead of taking down every other command at startup. All are pure ESM -
// the presetio.js validation map documents the dep-safety (looks/lutmanager/
// texttemplates/textpresets/colorworkflow/chain/recipes/templates/presets/color
// import nothing but pure modules, no DOM, no node built-ins).
let looksLib = null, lutLib = null, textTemplatesLib = null, textPresetsLib = null;
let colorWorkflowLib = null, chainLib = null, templatesLib = null, presetioLib = null;
try { looksLib = await import(pathToFileURL(CORE + 'looks.js').href); } catch { /* optional module */ }
try { lutLib = await import(pathToFileURL(CORE + 'lutmanager.js').href); } catch { /* optional module */ }
try { textTemplatesLib = await import(pathToFileURL(CORE + 'texttemplates.js').href); } catch { /* optional module */ }
try { textPresetsLib = await import(pathToFileURL(CORE + 'textpresets.js').href); } catch { /* optional module */ }
try { colorWorkflowLib = await import(pathToFileURL(CORE + 'colorworkflow.js').href); } catch { /* optional module */ }
try { chainLib = await import(pathToFileURL(CORE + 'chain.js').href); } catch { /* optional module */ }
try { templatesLib = await import(pathToFileURL(CORE + 'templates.js').href); } catch { /* optional module */ }
try { presetioLib = await import(pathToFileURL(CORE + 'presetio.js').href); } catch { /* optional module */ }

// Encoder catalog engine (renderer/js/encoders.js, Sprint 11A; wired into the
// export surface by Sprint 15B task-32). exporter.js imports it statically, so
// a working install always has it; loaded optionally here anyway so an older
// install degrades `export --encoder` to the default x264 segment instead of
// failing at startup.
let encodersLib = null;
try {
  encodersLib = await import(pathToFileURL(CORE + 'encoders.js').href);
} catch { /* optional module */ }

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
  'subtitle-list', 'transcript-import', 'transcript-clean', 'transcript-search', 'feedback-import', 'export', 'frame',
  'preset', 'marker', 'brand', 'mix', 'beats', 'montage', 'silence', 'autocut', 'scenes',
  'sfx', 'tts', 'shorts', 'recipe', 'covers', 'chapters', 'audio-for-asr',
  'library', 'bundle' // Sprint 93-C (task-158): additive library/interchange surface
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

// Chroma key colour flags accept #RRGGBB (or bare RRGGBB / #rgb); anything
// else is a usage error (exit 2) - the model only ever stores #rrggbb.
function chromaHex(raw, label) {
  const s = String(raw == null ? '' : raw).trim();
  const m6 = /^#?([0-9a-fA-F]{6})$/.exec(s);
  if (m6) return '#' + m6[1].toLowerCase();
  const m3 = /^#?([0-9a-fA-F]{3})$/.exec(s);
  if (m3) return '#' + m3[1].toLowerCase().split('').map(c => c + c).join('');
  throw new CliError(`invalid ${label} "${raw}" (expected #RRGGBB)`);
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
// `label` only shapes the failure message (the S93-C library/bundle writes pass
// 'library file' / 'bundle file'; the legacy default keeps project wording).
function atomicWrite(file, text, label = 'project') {
  const abs = nodePath.resolve(file);
  const dir = nodePath.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${abs}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, abs);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw new CliError(`failed to write ${label} ${file}: ${e.message}`);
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
function collectTexts(project, opts = {}) {
  if (typeof exporter.collectTexts !== 'function') return [];
  try { return exporter.collectTexts(project, opts) || []; } catch { return []; }
}

function prepareTextFiles(texts) {
  if (!texts.length) return { dir: null, files: {} };
  const dir = nodePath.join(os.tmpdir(), `novacut-cli-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  const files = {};
  for (const t of texts) {
    const safe = String(t.id).replace(/[^a-z0-9_.-]+/gi, '_') || 'text';
    // Sprint 10 (Color Studio): lut3d gates its parser on the file extension
    // (.cube/.dat/.3dl/.m3d/.csp only) - LUT payloads must land as .cube
    // files. Same rule as main.js prepareTexts; see renderer/js/color.js.
    const ext = String(t.id).startsWith('lut:') ? '.cube' : '.txt';
    const file = nodePath.join(dir, safe + ext);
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
  const metrics = typeof exporter.exportTextMetrics === 'function'
    ? exporter.exportTextMetrics(project, settings)
    : { W: settings.width, H: settings.height, textScale: 1 };
  const exportProject = typeof exporter.scaleTextForExport === 'function'
    ? exporter.scaleTextForExport(project, metrics)
    : project;
  const texts = collectTexts(exportProject, { width: metrics.W, height: metrics.H, textScale: metrics.textScale });
  const prep = prepareTextFiles(texts);
  let scriptPath = null;
  const warnings = [];
  try {
    const built = exporter.buildExportArgs(exportProject, settings, outPath, { ...opts, textFiles: prep.files, warnings, pixelScale: metrics.textScale });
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
      'node cli/cli.mjs silence --project project.ncproj --media clip1.mp4',
      'node cli/cli.mjs scenes --project project.ncproj --media clip1.mp4',
      'node cli/cli.mjs autocut --project project.ncproj --dry-run',
      'node cli/cli.mjs autocut --project project.ncproj --presets podcast --list',
      'node cli/cli.mjs shorts --project project.ncproj --count 3 --target-sec 50 --min-sec 15 --max-sec 90 --out shorts-plan.json',
      'node cli/cli.mjs shorts --project project.ncproj --materialize --export-queue --count 2',
      'node cli/cli.mjs marker --project project.ncproj --add 3.5 --label hook',
      'node cli/cli.mjs transcript-import --project project.ncproj --file words.json',
      'node cli/cli.mjs transcript-clean --project project.ncproj --fillers en --min-pause 0.5 --dry-run',
      'node cli/cli.mjs transcript-search --project project.ncproj --query "beach sunset" --limit 10',
      'node cli/cli.mjs feedback-import --project project.ncproj --file review.json --dry-run',
      'node cli/cli.mjs brand --project project.ncproj --media logo.png --corner br',
      'node cli/cli.mjs props --project project.ncproj --clip c1 --chroma-on true --chroma-color 00ff00 --chroma-bg-color 0000ff',
      'node cli/cli.mjs mix --project project.ncproj --noise-remove true --voice-preset podcast',
      'node cli/cli.mjs sfx --generate --id whoosh --out whoosh.wav',
      'node cli/cli.mjs tts --text "Welcome to the channel!" --out narration.wav',
      'node cli/cli.mjs tts --text "Deep dive, please." --voice "Microsoft Zira Desktop" --rate 2 --pitch 5 --out intro.wav',
      'node cli/cli.mjs export --project project.ncproj --out out.mp4 --targets "youtube,shorts,square"',
      'node cli/cli.mjs export --project project.ncproj --out out.mp4 --encoder nvenc --encoder-preset p5 --benchmark',
      'node cli/cli.mjs export --project project.ncproj --out out.mp4 --encoder hevc --encoder-preset fast',
      'node cli/cli.mjs recipe --list',
      'node cli/cli.mjs recipe --check my-pack.ncrecipe',
      'node cli/cli.mjs recipe --run my-pack.ncrecipe --project project.ncproj --dry-run',
      'node cli/cli.mjs covers --template bold-banner --size youtube --headline "10 Tips Tonight" --palette candy',
      'node cli/cli.mjs covers --headline "10 Tips Tonight" --variants 3',
      'node cli/cli.mjs chapters --project project.ncproj --format md',
      'node cli/cli.mjs chapters --project project.ncproj --out description.md --handle mychannel --tags "tips,beauty"',
      'node cli/cli.mjs audio-for-asr --project project.ncproj --media all --out asr.wav',
      'node cli/cli.mjs library --list --engine looks --library-dir "C:\\Users\\me\\AppData\\Roaming\\NovaCut Studio"',
      'node cli/cli.mjs library --apply --project project.ncproj --engine looks --entry teal-pop --targets clip_a,clip_b',
      'node cli/cli.mjs bundle --export --library-dir <libdir> --out bundle.json --creator "My Studio"',
      'node cli/cli.mjs bundle --import --in bundle.json --library-dir <libdir> --apply'
    ],
    notes: [
      'Every modifying command saves the project unless --no-save is passed.',
      'Exit codes: 0 = ok, 2 = usage/validation error, 3 = ffmpeg/ffprobe failure.',
      'Set NOVACUT_CORE, NOVACUT_FFMPEG, NOVACUT_FFPROBE, NOVACUT_FONTS to override module/binary/font locations.',
      'export --targets writes one extra file per size, suffixed with the target id (out.shorts.mp4).',
      'export --encoder nvenc|qsv|h264_amf|h264_vaapi|h264_videotoolbox|libx264|auto picks the H.264 encoder (auto = best hardware available via encoders.js ranking, else x264). Sprint 15D adds the HEVC/AV1 catalog: x265|hevc|libx265 (HEVC software), svt-av1|av1|libsvtav1 (AV1 software - NOT compiled into the bundled essentials build, so it falls back to libx264 with a warning here), plus the hardware variants hevc_nvenc, av1_nvenc (needs an Ada+/Blackwell-class GPU), hevc_qsv, av1_qsv; hyphenated forms (hevc-nvenc, av1-qsv, ...) are accepted too. Sprint 26A adds hevc_amf|amf-hevc|hevc-amf, av1_amf|av1-amf (AMD AMF HEVC/AV1 - av1_amf needs an RDNA2+-class GPU; older GPUs fail at runtime and fall back to libx264) and libaom-av1|aom-av1|aom (libaom software AV1 - compiled into the bundled build here, unlike libsvtav1; builds without it fall back to libx264 with a warning). --encoder-preset validates per family (nvenc/hevc_nvenc/av1_nvenc p1..p7, qsv/hevc_qsv/av1_qsv veryfast..veryslow, amf/hevc_amf/av1_amf speed|balanced|quality, libx264 ultrafast..placebo, libx265 veryfast..placebo, libsvtav1 0..13 and libaom-av1 8..0 both fastest-first). An encoder that is not compiled in, or fails at runtime, falls back to libx264 with a warning - the export never fails because of encoder selection. --benchmark times the primary render and adds data.benchmark { encoder, elapsedMs, fps (encoded frames per wall-second), sizeBytes, speedupVsSoftware (ESTIMATED from ranking notes, not a second run; the S15-D/S26-A families report 1 - no estimate on file yet) }.',
      'props chroma key flags: --chroma-on true|false, --chroma-color #RRGGBB, --chroma-similarity 0..1, --chroma-blend 0..1, --chroma-bg-media <nameOrId|none>, --chroma-bg-color #RRGGBB; partial flags merge into the clip. --fit contain|cover|blur|stretch sets the per-clip fit mode.',
      'mix finishing flags: --noise-remove true|false (afftdn denoise per audio track), --voice-preset podcast|punchy|asmr|none (fixed voice finishing chain; none clears it).',
      'transcript-import snaps caption words onto a whisper-style word-timing JSON ([{word,start,end}], {words:[...]} or {alignment:{words:[...]}}); matching is greedy in timeline order (--match order, the only mode) and times are timeline seconds as-is. data { imported, cues, warnings }: imported counts cues that received timings, unmatched caption/file words become warnings.',
      'transcript-clean is the text-based editing core (Sprint 21A): builds the transcript model from the caption cues (cue.words when present, else tokenizeCue + even distribution), detects filler words and cuts them like autocut cuts silences. --fillers "en,zh" selects the built-in lists or pass a csv list of literal fillers (default: both built-in lists; en phrases match consecutive words case-insensitively, zh matches atoms exactly/substring). --min-pause S (default 0.4) also flags same-cue silence gaps >= S as confidence-0 "pause" candidates. Each cut region is padded by --pad S (default 0.05, clamped to neighbors); adjacent fillers closer than 0.15s merge; a cut that would leave a fragment < 0.35s merges into its neighbor and a fully consumed clip is removed (locked tracks are left untouched). data { words (model summary {wordCount,cueCount,clipCount,fillerCount}), cutCount, removedSec, fillers (detection results [{from,to,filler,start,end,confidence}]), warnings }. Exit 2 on a missing project, no transcript words or an unresolvable --fillers.',
      'transcript-search is the Spoken-Word Footage Search engine (Sprint 37A; research signal N22 - Resolve IntelliSearch / Reelback / ClipCatalog): it builds a per-media word index from the caption cues (cue.words verbatim when whisper-timed, else tokenizeCue + estimateWordTimings estimation) and returns ranked cue-level hits - a hit is a cue where EVERY query term matched (multi-term AND; whole-word matches outrank substring matches; diacritic/case tolerant; CJK matches by substring inside the word atom). --media nameOrId restricts the search to one media (id, name or file name; unknown media is exit 2); --limit N caps the hits (positive integer); --whole-word requires whole-word matches only. READ-ONLY - the project file is never written. data { query, hits: [{mediaId, clipId, time, text, context (an ~12-word snippet with *term* markers), score}], warnings, indexedMedia: [{id,name}], unindexedMedia: [{id,name}] } - media without cues cannot be searched (run audio-for-asr + transcript-import, or add cue.words). Exit 2 on a missing project/query, an unknown --media or a junk --limit.',
      'feedback-import ingests a Review & Feedback Lite file ({format:"novacut-review",version:1,project?,comments:[{time,author,label?,text,id?}],annotations:[...]}): comments are clamped to [0, timeline duration] and attached twice - as project markers labelled "💬 author · label: text" (kept for click-to-seek jump-compat; the 120-char label cap can truncate long text) AND as full-fidelity project.comments entries ({id,time,author,label,text,annotations?}: full 500-char text, doc comment ids preserved when they do not collide, annotations matched pinId -> exact time -> nearest comment within 2s and persisted, orphans warned). Re-imports dedupe on r3 time + author + text against the existing comment store - skipped entries are counted in commentsSkipped, not silently dropped (markers still ride along for jump-compat). Legacy projects without a comments array are seeded only when a comment actually lands. data { imported, comments, warnings, markersAdded, commentsAdded, commentsSkipped }. --dry-run previews without writing (--no-save also works).',
      'autocut removes silences (ffmpeg silencedetect) with a ripple trim. Sprint 29A (Auto Cut Review Flow): --presets talkinghead|vlog|podcast layers a sensitivity preset over the engine defaults (talkinghead -25dB/0.35s = aggressive; vlog -35dB/0.5s = moderate, the defaults; podcast -45dB/0.8s = conservative); explicit --threshold-db/--min-silence flags still override the preset (flag > preset > default). --list previews the review list - data { list:true, dryRun:true, items: one entry per planned cut {id, clipId, inPoint (source s), duration, start, end (timeline s), removedSec, accepted:true}, ... } - without applying or saving anything. Protected pauses (media.protectedPauses, GUI-marked never-cut regions, ± pad) are respected: silences overlapping them are skipped with a warning. The `silence` command honours --presets too (shared settings helper).',
      'sfx --list prints the built-in effect catalogue; sfx --generate --id <id> --out <file.wav> [--volume 0..1] renders one effect locally (no project needed).',
      'tts --text "..." --out W.wav [--voice "Name"] [--rate -10..10] [--pitch -10..10] synthesises narration with Windows SAPI (no project needed; Windows only - exit 2 elsewhere). --out is required and must be .wav; --rate/--pitch are integers in -10..10 (pitch rides a local FFmpeg pass). Text over 5000 characters truncates with a warning (the sfx-style strict flags make junk rate/pitch/voice values exit 2 instead). data { out, voice, usedVoice, fellBack, rate, pitch, warnings[] }: voice is the REQUESTED voice (null = default), usedVoice the one that actually spoke; a voice name that is not installed falls back to the default and reports a warning. Exit 3 on powershell/ffmpeg failure; a failed run leaves no partial wav.',
      'shorts scores the timeline for highlight moments (markers, scene density, beat alignment) and plans non-overlapping shorts; plain planning is read-only and never writes the project. Use --scenes true / --silences true to re-run ffmpeg scene/silence detection per clip media (default false = fast, ffmpeg-free, uses the project scene cache when present).',
      'shorts Sprint 24A (Repurposing Pipeline): --materialize applies each planned short to the project as its own new video track (GUI semantics mirrored: track named after the suggested title, clips contiguous from 0, speed/volume/opacity/muted/transform copied from the source clip, duration clamped to the remaining media source, missing media skips the sub-range with a warning); each materialized clip gets its 9:16 reframe fit from the pipeline plan - blur by default when the project aspect differs from the 1080x1920 target, cover crops, --fit blur|cover overrides. Saves unless --no-save; --dry-run previews the counts (materialized.applied=false) without writing. --export-queue emits per-short export job specs into data.jobs ({order,targetName,score,start,end,duration,suggestedTitle,captionStyle,clips:[{clipId,start,duration,inPoint,fit,transform?}],exportSpec:{targetName,width,height,fps,codec:"auto"},warnings}) - actual queue execution is GUI-side (the export queue owns rendering; the CLI never renders jobs). data shape: { shorts, summary, materialized?, jobs?, warnings }.',
      'recipe --list prints the built-in packs + the .ncrecipe schema; --check validates one recipe file (STRICT: exit 2 and every error listed for ANY validation problem); --run replays a recipe step-by-step through the matching commands (fail-fast: a failing step aborts the run, earlier steps stay applied). --dry-run/--no-save preview against a throwaway copy - the project file is never written.',
      'recipe ops mirror the mutator commands (preset, import, add, split, trim, move, props, transition, delete, subtitle-add, subtitle-import, marker, brand, mix, autocut) plus recipe-only ops: subtitle-style (caption look, e.g. {style:"punchy",uppercase:true}) and props scope:"all" (one patch for every clip on every unlocked track, e.g. {scope:"all",fit:"blur"}; optional track filter). template-insert/scenes-info are v1 no-ops: they validate, warn and skip. Sprint 25 added four engine ops: filler-clean (the transcript-clean command: filler/pause cuts planned from the caption transcript; args fillers/min-pause/pad), shorts-materialize (shorts --materialize: apply the planned shorts as 9:16 reframe tracks; args count/target-sec/min-sec/max-sec/fit), cover-generate (the covers command: the cover plan rides in the STEP RESULT - covers are deliverables, not project state, and nothing is written; args template/size/headline/subtext/number/palette/variant/before/after/caption/variants) and broll-suggest (mediaorg suggestBroll: read-only rated B-roll candidates from the media library; args rating-min/limit/kinds/exclude-media-ids).',
      'covers plans cover/thumbnail layouts with the Cover Studio engine (renderer/js/covers.js): pure + deterministic, no --project needed and nothing is ever written (covers are deliverables, not project state). --template bold-banner|face-circle|arrow-callout|split-compare|big-number and --size youtube|shorts|igSquare|igPortrait are strict (exit 2 on typos); --headline/--subtext/--caption/--before/--after/--number are text the engine caps/repairs with warnings; --palette takes a brand palette id (candy|mint|sunset|ocean|grape|midnight) or a {from,to,accent,ink} JSON object; --variant N is the single-plan A/B index (odd -> mirrored layout); --variants N (1..5) emits the deterministic A/B variant set instead. data { mode, plan, fileName, warnings } or { mode:"variants", count, variants:[{name,fileName,plan}], warnings }.',
      'chapters --project P [--format md|txt] [--out F] [--handle H] [--tags "a,b"] turns the project markers into upload chapters (renderer/js/uploadmeta.js: sorted, mm:ss / hh:mm:ss timecodes, blank labels become "Chapter N", junk markers skipped) and builds the upload description skeleton (title, chapters block, handle/link placeholders, optional Tags line, and the sponsor-disclaimer slot when a 🤝 sponsor marker exists). READ-ONLY - the project file is never written. data { chapters: [{time, title}], description, warnings, format, out? }: --out writes the description text to the file, otherwise the command is data-only; --format other than md|txt is a usage error (exit 2).',
      'audio-for-asr --project P --media <nameOrId|all> --out W.wav exports the speech audio as a 48 kHz mono WAV (pcm_s16le) for an EXTERNAL local ASR (whisper etc.) - no model is bundled, the wav is the hand-off. --media all selects every media referenced by clips on voice-role tracks; --out is required and must be a .wav (sfx convention); several usable media render one wav each ("<out stem>-N.wav", N = 1-based among the rendered media), a single media writes exactly to --out. data { out (string | string[]), media: [{id, name, out}], sampleRate, channels, warnings }. Exit 2 on usage problems (missing flags, unknown media, no audio stream, missing file on disk), 3 on ffmpeg failure.',
      'library (Sprint 93-C) is the headless library surface: --list prints one engine\'s entries; --apply applies one entry to a project. --engine <id> is strict over the nine engines (looks|luts|textTemplates|textPresets|gradeRecipes|chains|recipes|templates|presets). LIBRARY DIRECTORY: the GUI keeps the library files (looks.json, luts.json, text-templates.json, text-presets.json, grade-recipes.json, chains.json) in its <userData> directory - the headless CLI has NO userData and NEVER guesses: pass --library-dir <path> (or set NOVACUT_LIBRARY_DIR); a missing dir/file is exit 2 with a clear message. The six file engines load STRICTLY (a corrupt file refuses the command - the engines\' all-or-nothing precedents; the CLI never half-loads); templates/presets/recipes are ENGINE-OWNED catalogs (no file - --list reports source:"engine-catalog"). APPLY SUPPORT MATRIX (per engine, honest - never faked): looks -> applyLooksToGroup -> clip.color per target clip; luts -> composeClipColor -> clip.color; textTemplates -> applyTextTemplatesToGroup -> clip.title; textPresets -> applyTextPresetsToGroup -> clip.title (title-side surfaces) + per-cue stylePatch (subtitleStyle surface), the GUI\'s target split mirrored; gradeRecipes -> parseGradeRecipe + groupGrade -> clip.color updates; chains -> chainToPatch composes the ops (the GUI applier\'s recipe envelope) then they ride the recipe execution path (fail-fast, earlier steps stay applied; the GUI\'s CHAIN_UNSUPPORTED_OPS boundary is mirrored - autocut/filler-clean/shorts-materialize/cover-generate/broll-suggest refuse the whole chain); recipes -> the built-in recipe rides executeRecipe (the same replay `recipe --run` performs; the built-ins are ffmpeg-free); presets -> caption-style reference applied as the project-level subtitleStyle patch (store.applyCaptionStyle). templates REFUSES with a precise reason (engine-owned placement-plan references; no headless project-apply semantics). --targets <clipId,...> restricts the clip targets (default: every clip on unlocked tracks; locked tracks are left untouched with a warning; an unknown clip id is exit 2). --dry-run previews without writing; --no-save skips the save. Exit 2 on usage/validation/refusal (unknown engine/entry, missing dir/file, corrupt library, engine refusal with the engine\'s reason).',
      'bundle (Sprint 93-C) is the preset interchange surface riding renderer/js/presetio.js (S97-A). --export --library-dir D --out B [--engines csv] [--creator label] assembles the creator-data libraries from D into one versioned JSON bundle (buildBundleFromLibraries validates every entry on the way out; the no-local-paths rule refuses machine-specific paths with a reason - the report carries them, the bundle carries the accepted entries only; a missing library file is skipped WITH a warning, a corrupt file is exit 2). --engines restricts to the six file engines (engine-owned catalogs are refused: a bundle carries creator library data, not engine constants). --import --in B --library-dir D [--apply] reads the bundle and runs validatePresetBundle (the never-throws report class); DEFAULT mode is the REPORT (data.report { ok, errors, warnings, accepted, rejected } - nothing is written; structural breakage is exit 2 with every error listed, the recipe --check precedent); --apply LANDS the accepted entries into the library files - all-or-nothing per engine (existing identities are skipped + reported, re-imports never overwrite; every serialization is pre-computed BEFORE the first write), engine-owned catalog entries ride data.notLanded with a precise reason (never silent drops). data: { out|in, libraryDir?, dryRun?, engines?, manifest?, report, landed?, notLanded? }. Exit 2 on usage/validation problems.'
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

// Per-clip fit mode ids (util.js FIT_IDS; local fallback keeps an older core usable).
function fitIds() {
  return (util && Array.isArray(util.FIT_IDS) && util.FIT_IDS.length)
    ? util.FIT_IDS
    : ['contain', 'cover', 'blur', 'stretch'];
}

// Parse the props flags into a reusable patch description:
//   { patch: [[field, value], ...], bgMediaRef: string|null, fit: string|null }
// Shared by the `props` command and recipe props steps (Sprint 16), so both
// validate and apply exactly the same values. The chroma-bg media reference
// stays unresolved here: the project only exists under the mutateProject lock.
function buildPropsPatch(args, command) {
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
  // ---- chroma key (Sprint 4): partial flags merge into clip.chroma ----
  const chromaPatch = {};
  if (args['chroma-on'] !== undefined) chromaPatch.on = bool(args['chroma-on']);
  if (args['chroma-color'] !== undefined && args['chroma-color'] !== true) {
    chromaPatch.color = chromaHex(args['chroma-color'], '--chroma-color');
  }
  if (args['chroma-similarity'] !== undefined && args['chroma-similarity'] !== true) {
    const v = num(args['chroma-similarity'], '--chroma-similarity');
    if (!(v >= 0 && v <= 1)) throw new CliError(`--chroma-similarity must be within 0..1 (got ${args['chroma-similarity']})`);
    chromaPatch.similarity = v;
  }
  if (args['chroma-blend'] !== undefined && args['chroma-blend'] !== true) {
    const v = num(args['chroma-blend'], '--chroma-blend');
    if (!(v >= 0 && v <= 1)) throw new CliError(`--chroma-blend must be within 0..1 (got ${args['chroma-blend']})`);
    chromaPatch.blend = v;
  }
  const bgPatch = {};
  // The media reference is resolved INSIDE mutateProject (the project only
  // exists under the lock); "none" clears the background immediately.
  let bgMediaRef = null;
  if (args['chroma-bg-media'] !== undefined && args['chroma-bg-media'] !== true) {
    bgMediaRef = String(args['chroma-bg-media']);
    if (bgMediaRef === 'none' || bgMediaRef === '') {
      bgPatch.type = 'none';
      bgPatch.mediaId = null;
    }
  }
  if (args['chroma-bg-color'] !== undefined && args['chroma-bg-color'] !== true) {
    bgPatch.type = 'color';
    bgPatch.color = chromaHex(args['chroma-bg-color'], '--chroma-bg-color');
  }
  // Attach the bg sub-patch whenever EITHER bg flag was given (a bare
  // --chroma-bg-media <file> resolves to type/mediaId inside the lock).
  if (bgMediaRef !== null || Object.keys(bgPatch).length) chromaPatch.bg = bgPatch;
  if (Object.keys(chromaPatch).length) patch.push(['chroma', chromaPatch]);
  // ---- per-clip fit mode (Sprint 16: recipe props steps mirror the flags) ----
  let fit = null;
  if (args.fit !== undefined && args.fit !== true) {
    fit = String(args.fit);
    const ids = fitIds();
    if (!ids.includes(fit)) throw new CliError(`invalid --fit "${fit}" (expected ${ids.join('|')})`);
  }
  if (!patch.length && fit === null) throw new CliError('no clip properties given (see help for --speed, --volume, ...)');
  return { patch, bgMediaRef, fit };
}

// Apply a buildPropsPatch() result to ONE clip (project loaded).
function applyPropsPatch(clipId, built, command) {
  const { patch, bgMediaRef, fit } = built;
  if (bgMediaRef !== null && bgMediaRef !== 'none' && bgMediaRef !== '') {
    const media = resolveMedia(bgMediaRef, command);
    if (media.kind !== 'image') {
      throw new CliError(`chroma background must be an image (got ${media.kind}: ${media.name})`);
    }
    const chromaEntry = patch.find(([field]) => field === 'chroma');
    if (chromaEntry) {
      chromaEntry[1].bg.type = 'image';
      chromaEntry[1].bg.mediaId = media.id;
    }
  }
  if (fit !== null) {
    if (!store.setClipFit(clipId, fit)) throw new CliError(`store rejected fit=${JSON.stringify(fit)} for clip ${clipId}`);
  }
  for (const [field, value] of patch) {
    if (!store.setClipProp(clipId, field, value)) throw new CliError(`store rejected ${field}=${JSON.stringify(value)} for clip ${clipId}`);
  }
}

async function cmdProps(args, command) {
  const clipId = need(args, 'clip', command);
  const built = buildPropsPatch(args, command);
  return mutateProject(args, command, () => {
    getClipOrThrow(clipId, command);
    applyPropsPatch(clipId, built, command);
    const clip = store.getClip(clipId);
    return {
      clipId,
      speed: clip.speed, volume: clip.volume, opacity: clip.opacity, muted: clip.muted,
      fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, transform: clip.transform, title: clip.title,
      chroma: clip.chroma || null, fit: clip.fit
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

// transcript-import (Sprint 11B, task-27): snap caption words onto an
// external whisper-style word-timing file (the GUI's ⬆ Word timings, headless).
// Alignment is the engine's greedy IN-ORDER match (--match order is the only
// mode): every cue's tokenizeCue atoms are concatenated in timeline order,
// matched once against the whole file, then sliced back per cue. Imported
// times are timeline seconds as-is. data: { imported, cues, warnings } -
// imported counts the cues that received at least one word timing; unmatched
// caption words and unused file words become warnings.
async function cmdTranscriptImport(args, command) {
  if (!wordtimingLib) throw new CliError('wordtiming module unavailable');
  const file = need(args, 'file', command);
  if (!fs.existsSync(file)) throw new CliError(`word-timing file not found: ${file}`);
  const matchRaw = args.match;
  const match = matchRaw === undefined || matchRaw === true ? 'order' : String(matchRaw).trim().toLowerCase();
  if (match !== 'order') {
    throw new CliError(`unsupported --match "${matchRaw === true ? '' : matchRaw}" (only "order" is supported)`);
  }
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new CliError(`cannot read word-timing file ${file}: ${e.message}`);
  }
  const parsed = wordtimingLib.parseWordTimings(raw);
  if (!parsed) {
    throw new CliError(`no usable word timings in ${file} (expected whisper-style JSON: [{word,start,end}], {words:[...]} or {alignment:{words:[...]}})`);
  }
  return mutateProject(args, command, () => {
    const cues = [...(store.state.project.subtitles || [])].sort((a, b) => a.start - b.start);
    const warnings = [];
    if (!cues.length) {
      warnings.push('the project has no subtitle cues - nothing to time');
      return { imported: 0, cues: 0, warnings };
    }
    // full token list across cues in timeline order -> one global alignment
    const groups = [];
    const allTokens = [];
    for (const cue of cues) {
      const toks = wordtimingLib.tokenizeCue(cue.text);
      groups.push({ cue, count: toks.length });
      allTokens.push(...toks);
    }
    const aligned = wordtimingLib.alignWordTimings(allTokens, parsed);
    let cursor = 0;
    let imported = 0;
    let matched = 0;
    for (const g of groups) {
      const slice = aligned.slice(cursor, cursor + g.count);
      cursor += g.count;
      const timed = slice.filter(w => w && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start);
      matched += timed.length;
      if (!timed.length) continue; // the cue keeps any timings it already had
      const words = subtitles.attachWords(g.cue, timed).words;
      if (!words) continue;
      store.updateSubtitleCue(g.cue.id, { words }); // the cue-update path cmdSubtitleAdd uses
      imported++;
    }
    const unmatched = allTokens.length - matched;
    if (unmatched > 0) warnings.push(`${unmatched} caption word${unmatched === 1 ? '' : 's'} found no timing in the file`);
    const unused = parsed.length - matched;
    if (unused > 0) warnings.push(`${unused} file word${unused === 1 ? '' : 's'} matched no caption text`);
    return { imported, cues: cues.length, warnings };
  });
}

// feedback-import (Sprint 17A, task-36; Follow-up A, task-40): ingest a Review
// & Feedback Lite file (format 'novacut-review', hardened by
// renderer/js/feedback.js) and attach its comments to the project. Since
// S17-B the project model HAS a full-fidelity comment store
// (project.comments = [{id, time, author, label, text, annotations?}]), so
// each comment is now attached twice:
//   - as a 💬 marker via the shared reviewMarkerLabel helper (kept EXACTLY as
//     the S17-A ride-along for click-to-seek jump-compat; the 120-char label
//     cap can truncate long text there);
//   - as a full-fidelity comment entry in project.comments (500-char text,
//     persisted annotations, stable ids) - the CLI writes the project object
//     directly and saves once through the house mutateProject/atomic pattern.
// The comment path mirrors store.js importReviewComments (read for reference
// ONLY - store.js behaviour is mirrored here, not imported): normalizeFeedbackPin
// fields (r3 times, emoji-safe caps, control chars stripped), clamp to the
// timeline, commentDedupeKey (r3 time + author + text) dedupe against the
// EXISTING project.comments AND within the batch (skipped entries are counted
// and warned, never silently dropped), doc comment ids kept when they do not
// collide (pinId annotation matching relies on them) else a fresh uid,
// annotations matched via attachAnnotationsToComments (pinId -> exact r3 time
// -> nearest comment within 2s; orphans counted + warned, never fatal) and
// validated per comment via normalizeCommentOps, FEEDBACK_LIMITS.pins cap,
// canonical key order {id, time, author, label, text, annotations?, status?}
// (S110-F: the additive status key rides the engine's normalizeStatus rule,
// sits LAST, the default 'open' rides no key) and the deterministic
// (time, author, text) sort. The legacy-absent comments array is
// seeded only when something is actually written (validate.js keeps
// absent-absent, the multicamGroups precedent).
// Comment times are clamped to [0, timeline duration]; the 500-marker project
// cap (LIMITS.markers in validate.js) bounds how many markers fit.
// data: { imported, comments, warnings, markersAdded, commentsAdded, commentsSkipped }.
// --dry-run previews without writing (the house --no-save flag also works).

// Mirror of store.js importReviewComments (S17-B) for the CLI path: build the
// comment batch from a parsed review doc and write it into the raw project
// object (store.state.project). Returns { commentsAdded, commentsSkipped,
// warnings }. Nothing is seeded when the batch is empty, so legacy projects
// that never receive a comment stay byte-stable.
function importReviewCommentsToProject(doc, project, rawDuration) {
  const warnings = [];
  const duration = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : null;
  const docComments = Array.isArray(doc.comments) ? doc.comments : [];
  const existing = Array.isArray(project.comments) ? project.comments : [];

  // 1. normalize (idempotent on parser output) + clamp + dedupe.
  //    commentDedupeKey = r3(time) + author + text: the S17-A marker ride-along
  //    could not express this (markers only ever saw the 120-char label).
  const seen = new Set(existing.map(c => feedbackLib.commentDedupeKey(c)));
  const accepted = [];
  for (let i = 0; i < docComments.length; i++) {
    const { pin, warnings: w } = feedbackLib.normalizeFeedbackPin(docComments[i]);
    for (const msg of w) warnings.push(`comment ${i}: ${msg}`);
    if (!pin) continue; // defensive: the parser already dropped junk entries
    if (duration !== null && pin.time > duration) {
      warnings.push(`comment ${i}: time ${pin.time} clamped to the project duration ${Math.round(duration * 1000) / 1000}`);
      pin.time = Math.round(duration * 1000) / 1000;
    }
    const key = feedbackLib.commentDedupeKey(pin);
    if (seen.has(key)) {
      warnings.push(`duplicate comment (time ${pin.time} + author "${pin.author}" + text); skipped`);
      continue;
    }
    seen.add(key);
    accepted.push(pin);
  }

  // 2. ids: keep a doc id when it does not collide (pinId annotation matching
  //    relies on the store ids being unique), else a fresh uid (store's rule).
  const usedIds = new Set();
  for (const c of existing) if (c && typeof c.id === 'string' && c.id) usedIds.add(c.id);
  for (const pin of accepted) {
    if (typeof pin.id === 'string' && pin.id && !usedIds.has(pin.id)) usedIds.add(pin.id);
    else { pin.id = util.uid(); usedIds.add(pin.id); }
  }

  // 3. annotations -> per-comment raw ops (pinId -> exact r3 time -> nearest
  //    within tolerance; orphans counted + warned), validated per comment.
  const { assignments, warnings: aw } = feedbackLib.attachAnnotationsToComments(
    accepted,
    Array.isArray(doc.annotations) ? doc.annotations : []
  );
  for (const msg of aw) warnings.push(msg);
  for (let i = 0; i < accepted.length; i++) {
    if (!assignments[i].length) continue;
    const { ops, warnings: ow } = feedbackLib.normalizeCommentOps(assignments[i]);
    for (const msg of ow) warnings.push(`comment ${i}: ${msg}`);
    if (ops.length) accepted[i].annotations = ops; // empty stays absent
  }

  // 4. cap: the store never exceeds FEEDBACK_LIMITS.pins comments in total.
  let batch = accepted;
  const remaining = feedbackLib.FEEDBACK_LIMITS.pins - existing.length;
  if (batch.length > remaining) {
    warnings.push(`too many comments (${existing.length + batch.length} > ${feedbackLib.FEEDBACK_LIMITS.pins}); kept the first ${Math.max(0, remaining)}`);
    batch = batch.slice(0, Math.max(0, remaining));
  }

  // skipped counts everything that did not land: duplicates AND cap trims.
  const commentsSkipped = docComments.length - batch.length;
  if (!batch.length) return { commentsAdded: 0, commentsSkipped, warnings };

  // 5. write: seed the legacy-absent array only now; canonical key order +
  //    deterministic sort (time, author, text - the store/validate comparator).
  if (!Array.isArray(project.comments)) project.comments = [];
  for (const pin of batch) {
    const comment = { id: pin.id, time: pin.time, author: pin.author, label: pin.label, text: pin.text };
    if (pin.annotations) comment.annotations = pin.annotations;
    // S110-F: status LAST (the silent-strip guard - the doc comment already
    // rides the pin from normalizeFeedbackPin above; the default rides no key)
    if (pin.status !== undefined) comment.status = pin.status;
    project.comments.push(comment);
  }
  project.comments.sort((a, b) =>
    (a.time - b.time) ||
    (a.author < b.author ? -1 : a.author > b.author ? 1 : 0) ||
    (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  return { commentsAdded: batch.length, commentsSkipped, warnings };
}
async function cmdFeedbackImport(args, command) {
  if (!feedbackLib) throw new CliError('feedback module unavailable');
  const file = need(args, 'file', command);
  if (!fs.existsSync(file)) throw new CliError(`review file not found: ${file}`);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new CliError(`cannot read review file ${file}: ${e.message}`);
  }
  const parsed = feedbackLib.parseReviewDocument(raw);
  if (!parsed.doc || parsed.errors.length) {
    throw new CliError(`invalid review file ${file}: ${parsed.errors.join('; ')}`);
  }
  const doc = parsed.doc;
  // --dry-run reuses the mutateProject no-write path (same as --no-save).
  const effectiveArgs = bool(args['dry-run']) ? { ...args, 'no-save': true } : args;
  return mutateProject(effectiveArgs, command, () => {
    const warnings = [...parsed.warnings];
    const project = store.state.project;
    if (typeof doc.project === 'string' && doc.project && doc.project !== project.name) {
      warnings.push(`review was authored for project "${doc.project}" but imported into "${project.name}"`);
    }
    const duration = store.timelineDuration();
    const pins = feedbackLib.mapReviewCommentsToPins(doc, { projectDuration: duration });
    // mapReviewCommentsToPins preserves order, so zip against the doc's own
    // comments to report what the duration clamp moved.
    const docComments = Array.isArray(doc.comments) ? doc.comments : [];
    for (let i = 0; i < pins.length && i < docComments.length; i++) {
      const srcTime = docComments[i] ? Number(docComments[i].time) : NaN;
      if (Number.isFinite(srcTime) && srcTime > duration && pins[i].time !== srcTime) {
        warnings.push(`comment at ${srcTime}s is beyond the ${duration}s timeline; clamped to ${pins[i].time}s`);
      }
    }
    const MARKER_CAP = 500; // LIMITS.markers in validate.js: normalizeProject throws past it
    const room = Math.max(0, MARKER_CAP - (project.markers || []).length);
    const accepted = pins.slice(0, room);
    if (pins.length > room) {
      warnings.push(`only ${room} of ${pins.length} comments fit under the ${MARKER_CAP}-marker project cap; the rest were skipped`);
    }
    let markersAdded = 0;
    for (const pin of accepted) {
      store.addMarker(pin.time, feedbackLib.reviewMarkerLabel(pin));
      markersAdded++;
    }
    // Follow-up A (task-40): the full-fidelity comment attachment rides along
    // with the markers (additive - the marker writes above stay untouched).
    // Mirrors store.importReviewComments on the raw project object; one save.
    const commentAttach = importReviewCommentsToProject(doc, project, duration);
    warnings.push(...commentAttach.warnings);
    return {
      imported: pins.length,
      comments: docComments.length,
      warnings,
      markersAdded,
      commentsAdded: commentAttach.commentsAdded,
      commentsSkipped: commentAttach.commentsSkipped
    };
  });
}

// "out.mp4" + ".shorts" -> "out.shorts.mp4"
function withSuffix(p, suffix) {
  if (!suffix) return p;
  const slash = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  const dot = p.lastIndexOf('.');
  return dot > slash ? p.slice(0, dot) + suffix + p.slice(dot) : p + suffix;
}

// ---------- encoder selection (Sprint 15B, task-32; Sprint 15D, task-38) ----------
// IDs accepted for --encoder. The short forms map to the encoders.js names.
// Sprint 15D: the S15-B "not in the encoder catalog yet" exit-2 path is gone -
// libx265/svt-av1 and the hardware HEVC/AV1 variants are cataloged now and
// resolve through the same compiled-in check + libx264 fallback as the H.264
// families. Unknown ids still exit 2 with the standard shape.
// kept in sync: renderer/js/encoders.js KNOWN_ENCODERS
const ENCODER_ALIASES = new Map([
  // H.264 (frozen S15-B set)
  ['nvenc', 'h264_nvenc'],
  ['h264_nvenc', 'h264_nvenc'],
  ['qsv', 'h264_qsv'],
  ['h264_qsv', 'h264_qsv'],
  ['h264_amf', 'h264_amf'],
  ['libx264', 'libx264'],
  ['h264_vaapi', 'h264_vaapi'],
  ['h264_videotoolbox', 'h264_videotoolbox'],
  // Sprint 15D: HEVC software. 'hevc' alone means the software family (the
  // hardware variants stay vendor-suffixed).
  ['libx265', 'libx265'],
  ['x265', 'libx265'],
  ['hevc', 'libx265'],
  // Sprint 15D: AV1 software (SVT-AV1; the ffmpeg encoder id is libsvtav1).
  ['libsvtav1', 'libsvtav1'],
  ['svt-av1', 'libsvtav1'],
  ['svtav1', 'libsvtav1'],
  ['av1', 'libsvtav1'],
  // Sprint 15D: hardware HEVC/AV1 variants (exact ffmpeg ids + hyphen forms).
  ['hevc_nvenc', 'hevc_nvenc'],
  ['hevc-nvenc', 'hevc_nvenc'],
  ['av1_nvenc', 'av1_nvenc'],
  ['av1-nvenc', 'av1_nvenc'],
  ['hevc_qsv', 'hevc_qsv'],
  ['hevc-qsv', 'hevc_qsv'],
  ['av1_qsv', 'av1_qsv'],
  ['av1-qsv', 'av1_qsv'],
  // Sprint 26A (task-55): AMF HEVC/AV1 variants + libaom-av1 software AV1.
  // 'av1' alone still means SVT-AV1 (the S15-D mapping is frozen); libaom
  // takes the 'aom' short forms.
  ['hevc_amf', 'hevc_amf'],
  ['hevc-amf', 'hevc_amf'],
  ['amf-hevc', 'hevc_amf'],
  ['av1_amf', 'av1_amf'],
  ['av1-amf', 'av1_amf'],
  ['libaom-av1', 'libaom-av1'],
  ['aom-av1', 'libaom-av1'],
  ['aom', 'libaom-av1']
]);
const ENCODER_ID_HINT = [...ENCODER_ALIASES.keys()].join('|');
// Preset ladders mirrored from renderer/js/encoders.js (NVENC_PRESETS,
// QSV_PRESETS, AMF_QUALITIES, SVT_PRESETS) for --encoder-preset validation;
// exporter.js applies the same tables as argv overrides and app.js offers them
// as select options. libx264 exposes the standard x264 ladder (encoders.js
// pins 'medium' and varies CRF only; the ladder is the explicit speed knob
// added here). Sprint 15D mirrors the new families the same way: libx265
// veryfast..placebo (encoders.js pins 'medium' like libx264), libsvtav1
// 0..13 written fastest-first ('13'..'0' - SVT-AV1 direction: higher preset =
// faster), hevc/av1_nvenc reuse the NVENC p-ladder, hevc/av1_qsv reuse the
// QSV ladder. Families without a ladder (h264_vaapi, h264_videotoolbox)
// reject presets - their encoderArgs shape has no speed token.
// >>> encoder preset ladders (kept in sync: renderer/js/encoders.js) >>>
const ENCODER_PRESETS = {
  h264_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  h264_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  h264_amf: ['speed', 'balanced', 'quality'],
  libx264: ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'],
  libx265: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'],
  libsvtav1: ['13', '12', '11', '10', '9', '8', '7', '6', '5', '4', '3', '2', '1', '0'],
  hevc_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  av1_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  hevc_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  av1_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  // Sprint 26A (task-55): AMF HEVC/AV1 reuse the speed/balanced/quality enum
  // (their -quality option accepts the same names - -h verified on the
  // bundled 6.1.1 build); libaom-av1 is the -cpu-used ladder written
  // fastest-first ('8'..'0' - libaom direction: higher -cpu-used = faster).
  hevc_amf: ['speed', 'balanced', 'quality'],
  av1_amf: ['speed', 'balanced', 'quality'],
  'libaom-av1': ['8', '7', '6', '5', '4', '3', '2', '1', '0']
};
// <<< encoder preset ladders <<<
// Estimated speedup vs the x264 'medium' reference for --benchmark. A real
// second (software) run would double wall time, so the reference time is
// ESTIMATED from the S15 ranking notes (NVENC ~2-4x faster than x264,
// AMF/QSV ~2-3x, VAAPI/VideoToolbox ~2x) instead of measured. The S15-D
// families have no estimate on file yet and report speedupVsSoftware 1 (the
// || 1 default below); the software families are not faster than the
// reference anyway. kept in sync: the parity note in renderer/js/app.js
// (HW_SPEED_NOTE).
const ENCODER_SPEEDUP_ESTIMATE = {
  h264_nvenc: 3, h264_amf: 2.5, h264_qsv: 2.5, h264_vaapi: 2, h264_videotoolbox: 2
};

// Hardware membership covers the extended S15-D families too: encoders.js
// HW_PREFERENCE_ALL = the frozen H.264 list + the HEVC/AV1 hardware variants
// (kept out of HW_PREFERENCE itself so the frozen ranking contract and the
// GUI dialog mirror stay untouched). An older install without the export
// degrades to the H.264-only list.
const HW_NAME_SET = new Set(
  (encodersLib && (Array.isArray(encodersLib.HW_PREFERENCE_ALL)
    ? encodersLib.HW_PREFERENCE_ALL : encodersLib.HW_PREFERENCE)) || []
);
const encoderIsHardware = (name) => HW_NAME_SET.has(name);

// Resolve --encoder/--encoder-preset into a concrete selection for the export:
// { requested, name, isHardware, preset, fellBack, warnings }. name null =
// "no encoder key in settings" (exporter.js legacy default x264 segment -
// byte-identical to pre-S15B argv). The probe runs at most once per invocation
// and only when needed (auto, or an explicit hardware pick); a failed probe
// degrades to the software fallback with a warning - encoder detection must
// never break the export (S15 context: QSV is compiled into many builds but
// is device-less at runtime).
async function resolveEncoderSelection(args, format) {
  const warnings = [];
  const raw = (args.encoder === undefined || args.encoder === true || args.encoder === '')
    ? '' : String(args.encoder).trim().toLowerCase();
  if (args.encoder === true) {
    throw new CliError(`--encoder requires a value (expected ${ENCODER_ID_HINT}|auto)`);
  }
  const presetRaw = (args['encoder-preset'] === undefined || args['encoder-preset'] === true || args['encoder-preset'] === '')
    ? '' : String(args['encoder-preset']).trim().toLowerCase();
  if (args['encoder-preset'] === true) {
    throw new CliError('--encoder-preset requires a value (per-family ladders are listed in help)');
  }

  if (raw && raw !== 'auto' && !ENCODER_ALIASES.has(raw)) {
    throw new CliError(`unknown encoder "${raw}" (expected ${ENCODER_ID_HINT}|auto)`);
  }

  // MP4/MOV only: the encoder selection cannot apply to webm/mp3/wav (webm
  // owns VP9; the audio formats have no video encoder). S15-D: same rule for
  // the HEVC/AV1 families.
  if ((raw || presetRaw) && format !== 'mp4' && format !== 'mov') {
    warnings.push(`--encoder/--encoder-preset apply to MP4/MOV only - ignored for --format ${format}`);
    return { requested: raw || 'auto', name: null, isHardware: false, preset: null, fellBack: false, warnings };
  }

  // probe once: auto resolution needs the compiled-in list, and any explicit
  // pick uses it to detect "not compiled in" before burning an encode
  // (S15-D: the compiled-in check is uniform across software and hardware
  // ids now - e.g. libsvtav1 is absent from the bundled essentials build).
  const needsProbe = raw !== '' || presetRaw !== '';
  let probedList = null;
  let probeError = null;
  if (needsProbe && encodersLib && typeof encodersLib.probeEncoders === 'function') {
    try {
      probedList = await encodersLib.probeEncoders({ ffmpegPath: FFMPEG });
    } catch (err) {
      probeError = String((err && err.message) || err).slice(0, 200);
    }
  }

  let requestedName = null; // the family the user asked for (preset validation target)
  let name = null;          // what will actually run
  let isHardware = false;
  let fellBack = false;

  if (raw === 'auto' || (!raw && presetRaw !== '')) {
    // auto (also implied by --encoder-preset alone): best ranked available,
    // else the libx264 fallback - encoders.js bestEncoder() decides.
    if (!probedList) {
      if (probeError) warnings.push(`encoder probe failed (${probeError}) - using the default x264 encoder`);
      if (presetRaw !== '') {
        throw new CliError(`cannot resolve an encoder family for --encoder-preset "${presetRaw}" (probe failed); pass --encoder <id> explicitly`);
      }
      return { requested: raw || 'auto', name: null, isHardware: false, preset: null, fellBack: false, warnings };
    }
    const best = encodersLib.bestEncoder(probedList);
    requestedName = name = best.name;
    isHardware = !!best.isHardware;
  } else if (raw !== '') {
    requestedName = name = ENCODER_ALIASES.get(raw);
    isHardware = encoderIsHardware(name);
    if (probedList && name !== 'libx264' && !probedList.some(e => e && e.name === name)) {
      // the compiled-in list says the encoder is NOT in this ffmpeg build:
      // fall back before running instead of burning a failed encode. S15-D:
      // uniform across software ids too (libsvtav1 is missing from the
      // bundled essentials build). libx264 IS the fallback - it never
      // "falls back" to itself.
      warnings.push(`encoder ${name} is not compiled into the bundled ffmpeg - falling back to libx264`);
      name = 'libx264';
      isHardware = false;
      fellBack = true;
    }
    // An explicit pick with a FAILED probe proceeds anyway: runtime
    // availability is unknown, and the job loop's runtime fallback (hardware
    // ids only) is the safety net.
  }

  // Preset validation against the family the user asked for (an auto-resolved
  // family included). A fallback to libx264 DROPS the preset (e.g. nvenc p5 is
  // not an x264 preset) and says so.
  let preset = null;
  if (presetRaw !== '') {
    if (!requestedName) {
      throw new CliError(`cannot resolve an encoder family for --encoder-preset "${presetRaw}" (probe failed); pass --encoder <id> explicitly`);
    }
    const ladder = ENCODER_PRESETS[requestedName];
    if (!ladder) {
      throw new CliError(`--encoder-preset is not declared for ${requestedName} (no preset knob in the encoder shape)`);
    }
    if (!ladder.includes(presetRaw)) {
      throw new CliError(`invalid --encoder-preset "${presetRaw}" for ${requestedName} (expected one of: ${ladder.join('|')})`);
    }
    preset = presetRaw;
    if (fellBack) {
      warnings.push(`--encoder-preset "${preset}" belongs to ${requestedName}; dropped for the libx264 fallback run`);
      preset = null;
    }
  }

  return { requested: raw || 'auto', name, isHardware, preset, fellBack, warnings };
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
  // Sprint 15B: encoder selection resolves BEFORE the project load so flag
  // errors (unknown encoder, invalid preset) exit 2 like every other usage
  // error. --benchmark wraps the primary render only (see the job loop).
  const encSel = await resolveEncoderSelection(args, format);
  const benchmark = bool(args.benchmark, 'benchmark');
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
  const warnings = [...(store.state.lastWarnings || []), ...encSel.warnings];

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

  // Sprint 15B runtime fallback state: a hardware encoder that fails at
  // runtime (device-less QSV, driver issues) flips later jobs straight to
  // software instead of burning one failed encode per target.
  let hwBroken = false;
  let benchmarkData = null;
  let primaryUsedName = null;
  for (const job of jobs) {
    let sel = encSel;
    if (hwBroken && encSel.isHardware) {
      sel = { ...encSel, name: 'libx264', isHardware: false, preset: null };
    }
    const jobSettings = { ...job.settings };
    if (sel.name) {
      jobSettings.encoder = sel.name;
      if (sel.preset) jobSettings.encoderPreset = sel.preset;
    }
    let t0 = performance.now();
    let { code, stderr, total, warnings: buildWarnings } = await render(proj, jobSettings, job.path, { videoOnly: false }, command);
    let usedName = sel.name || 'libx264';
    let fellBackRuntime = false;
    if (code !== 0 && sel.isHardware) {
      // A hardware encoder that fails to initialise must never break the
      // export (S15 contract): retry this job once with libx264 and warn. If
      // the software retry also fails, that exit-3 is the real external
      // failure and surfaces below.
      hwBroken = true;
      fellBackRuntime = true;
      const hwTail = String(stderr).trim().split('\n').slice(-2).join(' | ').slice(0, 300);
      warnings.push(`encoder ${sel.name} failed at runtime (exit ${code})${hwTail ? ': ' + hwTail : ''} - retried with libx264`);
      jobSettings.encoder = 'libx264';
      delete jobSettings.encoderPreset;
      usedName = 'libx264';
      t0 = performance.now(); // a clean benchmark window for the retry
      ({ code, stderr, total, warnings: buildWarnings } = await render(proj, jobSettings, job.path, { videoOnly: false }, command));
    }
    const elapsedMs = Math.round(performance.now() - t0);
    warnings.push(...buildWarnings);
    if (code !== 0) {
      const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500);
      const ctx = fellBackRuntime ? ' (after the hardware-encoder fallback)' : '';
      throw new CliError(`ffmpeg export failed${ctx} (exit ${code})${tail ? ': ' + tail : ''}`, 3);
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
    if (job.label === 'primary') primaryUsedName = usedName;
    if (benchmark && job.label === 'primary') {
      // fps = encoded frames per wall-clock second (timeline seconds x job fps
      // over elapsed). speedupVsSoftware is ESTIMATED from the ranking notes,
      // not measured - see ENCODER_SPEEDUP_ESTIMATE above.
      const frames = total * job.settings.fps;
      const elapsedSec = Math.max(elapsedMs, 1) / 1000;
      benchmarkData = {
        encoder: usedName,
        elapsedMs,
        fps: Math.round((frames / elapsedSec) * 10) / 10,
        sizeBytes: fs.statSync(job.path).size,
        speedupVsSoftware: ENCODER_SPEEDUP_ESTIMATE[usedName] || 1
      };
    }
  }
  const data = {
    out: outPath,
    seconds: outputs[0] ? outputs[0].seconds : 0,
    exitCode: 0,
    // the concrete encoder that rendered the primary output (never 'auto')
    encoder: primaryUsedName || 'libx264',
    outputs,
    warnings
  };
  if (benchmarkData) data.benchmark = benchmarkData;
  return data;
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
  const quality = args.quality === undefined || args.quality === true ? 'medium' : String(args.quality);
  if (!QUALITIES.includes(quality)) {
    throw new CliError(`invalid --quality "${quality}" (expected ${QUALITIES.join('|')})`);
  }
  const settings = {
    width: dimension(args, 'width', proj.width || 1920),
    height: dimension(args, 'height', proj.height || 1080),
    fps: fpsArg(args, proj.fps || 30),
    quality,
    format: 'mp4',
    videoOnly: true
  };
  const warnings = [...(store.state.lastWarnings || [])];
  const metrics = typeof exporter.exportTextMetrics === 'function'
    ? exporter.exportTextMetrics(proj, settings)
    : { W: settings.width, H: settings.height, textScale: 1 };
  const exportProject = typeof exporter.scaleTextForExport === 'function'
    ? exporter.scaleTextForExport(proj, metrics)
    : proj;
  const texts = collectTexts(exportProject, { width: metrics.W, height: metrics.H, textScale: metrics.textScale });
  const prep = prepareTextFiles(texts);
  let scriptPath = null;
  try {
    const built = exporter.buildExportArgs(exportProject, settings, pngPath, { videoOnly: true, textFiles: prep.files, warnings, pixelScale: metrics.textScale });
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

// Sprint 5 voice preset ids. The canonical list is validate.js VOICE_PRESETS
// (re-exported by store.js); the local fallback keeps an older core usable.
function voicePresetIds() {
  return (store && Array.isArray(store.VOICE_PRESETS) && store.VOICE_PRESETS.length)
    ? store.VOICE_PRESETS
    : ['podcast', 'punchy', 'asmr'];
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
    // Sprint 5 (Audio Polish Kit): noise removal + voice finishing presets.
    if (args['noise-remove'] !== undefined) patch.noiseRemove = parseBool(args['noise-remove'], '--noise-remove');
    if (args['voice-preset'] !== undefined) {
      if (args['voice-preset'] === true) {
        throw new CliError('--voice-preset needs a value (podcast|punchy|asmr|none)');
      }
      const vp = String(args['voice-preset']);
      if (vp === 'none') {
        patch.voicePreset = null; // clears the chain (validate.js maps none -> null)
      } else if (!voicePresetIds().includes(vp)) {
        throw new CliError(`invalid --voice-preset "${vp}" (expected ${voicePresetIds().join('|')}|none)`);
      } else {
        patch.voicePreset = vp;
      }
    }
    if (!Object.keys(patch).length) {
      throw new CliError('mix needs at least one of --ducking/--loudnorm/--music/--voice/--noise-remove/--voice-preset');
    }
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
      // Reuse an existing bed instead of stacking a second clip of the same
      // music at 0: two coincident clips made a full-length crossfade and a
      // phantom transition on the audio track.
      const existing = at.clips.find(c => c.mediaId === musicRef.id && c.start < 0.05);
      const clip = existing || store.addClipToTrack(at.id, musicRef.id, 0);
      if (clip) {
        clip.duration = Math.min(musicRef.duration || plan.total, Math.max(plan.total, shot));
        store.reconcileTrack(at);
      }
      musicOut = { track: at.name, media: musicRef.name, reused: !!existing };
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

// ---------- auto-cut commands (silence / autocut) ----------
// Core engine: renderer/js/autocut.js (AUTO_CUT_DEFAULTS, detectSilences,
// planAutoCut, summarizePlan), loaded optionally at startup as autocutLib.

function requireAutocut() {
  if (!autocutLib || typeof autocutLib.detectSilences !== 'function'
    || typeof autocutLib.planAutoCut !== 'function') {
    throw new CliError('auto-cut module unavailable (renderer/js/autocut.js)');
  }
  return autocutLib;
}

// Effective auto-cut settings: the engine's frozen defaults overlaid with
// validated CLI flags (--threshold-db, --min-silence, --pad, --max-cut).
// Sprint 29A: --presets <talkinghead|vlog|podcast> layers a sensitivity preset
// (AUTOCUT_PRESETS in autocut.js) over the defaults; explicit flags still win
// (precedence: flag > preset > default). The helper is shared by `silence` and
// `autocut`, so both commands honour --presets.
function autocutSettings(args) {
  const lib = requireAutocut();
  const defaults = lib.AUTO_CUT_DEFAULTS && typeof lib.AUTO_CUT_DEFAULTS === 'object' ? lib.AUTO_CUT_DEFAULTS : {};
  const opts = { ...defaults };
  if (args['presets'] !== undefined) {
    if (args['presets'] === true) {
      throw new CliError('missing value for --presets (expected talkinghead|vlog|podcast)');
    }
    const id = String(args['presets']).trim().toLowerCase();
    const preset = typeof lib.presetById === 'function' ? lib.presetById(id) : null;
    if (!preset) {
      throw new CliError(`unknown --presets "${args['presets']}" (expected talkinghead|vlog|podcast)`);
    }
    opts.thresholdDb = preset.thresholdDb;
    opts.minSilenceSec = preset.minSilenceSec;
  }
  const set = (key, flag, check) => {
    if (args[flag] === undefined) return;
    const v = num(args[flag], `--${flag}`);
    check(v);
    opts[key] = v;
  };
  set('thresholdDb', 'threshold-db', () => { /* any finite dB threshold is valid */ });
  set('minSilenceSec', 'min-silence', v => {
    if (!(v > 0)) throw new CliError(`--min-silence must be > 0 (got ${args['min-silence']})`);
  });
  set('padSec', 'pad', v => {
    if (!(v >= 0)) throw new CliError(`--pad must be >= 0 (got ${args['pad']})`);
  });
  set('maxCutSec', 'max-cut', v => {
    if (!(v > 0)) throw new CliError(`--max-cut must be > 0 (got ${args['max-cut']})`);
  });
  return opts;
}

// ffmpeg silencedetect over one media file. ffmpeg problems surface as exit 3
// (external tool failure); an empty/garbled result is the same category.
async function runSilenceDetect(media, opts) {
  let result;
  try {
    result = await autocutLib.detectSilences({
      ffmpegPath: FFMPEG,
      mediaPath: media.path,
      thresholdDb: opts.thresholdDb,
      minSilenceSec: opts.minSilenceSec,
      mediaDuration: Number.isFinite(media.duration) ? media.duration : undefined
    });
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError(`silence detection failed for ${media.name}: ${(e && e.message) || e}`, 3);
  }
  if (!Array.isArray(result)) {
    throw new CliError(`silence detection returned no results for ${media.name}`, 3);
  }
  return result;
}

async function cmdSilence(args, command) {
  requireAutocut();
  loadProject(args, command);
  const media = resolveMedia(need(args, 'media', command), command);
  if (!media.path) throw new CliError(`media "${media.name}" has no local file path`);
  if (!fs.existsSync(media.path)) throw new CliError(`media file not found on disk: ${media.path}`);
  const opts = autocutSettings(args);
  const silences = await runSilenceDetect(media, opts);
  return {
    media: { id: media.id, name: media.name },
    thresholdDb: opts.thresholdDb,
    minSilenceSec: opts.minSilenceSec,
    silences
  };
}

// Apply a planAutoCut result to the loaded project.
//
// The engine emits ONE op per KEPT fragment (source order): a clip cut into N
// fragments yields N ops sharing its clipId, and uncut clips get a single
// identity op ("ops describes the full new geometry"). So the first op of a
// clipId re-shapes the original clip, later ops become new clips (fresh id,
// copied properties) placed contiguously after it, and identity ops are
// skipped so untouched clips are not churned. Shifts move starts directly:
// store.moveClip clamps start to media.duration, which is wrong for
// ripple-left moves. After the geometry is applied, every touched track goes
// through store.reconcileTrack - the same post-edit path cmdMontage uses.
function applyAutoCutPlan(plan, warnings) {
  const shiftByClip = new Map();
  for (const s of Array.isArray(plan.shifts) ? plan.shifts : []) {
    if (!s || s.clipId === undefined || s.clipId === null) continue;
    const start = Number(s.start);
    if (!Number.isFinite(start) || start < 0) {
      throw new CliError(`auto-cut produced an invalid shift start ${s.start} for clip ${s.clipId}`);
    }
    shiftByClip.set(String(s.clipId), start);
  }

  const opsByClip = new Map();
  for (const op of Array.isArray(plan.ops) ? plan.ops : []) {
    if (!op || op.clipId === undefined || op.clipId === null) continue;
    const key = String(op.clipId);
    if (!opsByClip.has(key)) opsByClip.set(key, []);
    opsByClip.get(key).push(op);
  }

  const touched = new Set();
  let createdCount = 0;
  for (const [clipId, ops] of opsByClip) {
    const clip = store.getClip(clipId);
    if (!clip) throw new CliError(`clip not found: ${clipId}`);
    const track = store.findClipTrack(clipId);
    if (!track) throw new CliError(`track not found for clip ${clipId}`);
    touched.add(track);
    const media = store.getMedia(clip.mediaId);
    const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
    // A clip's transition is its OUTGOING transition: when the clip is split,
    // it must end up on the LAST fragment (the one adjacent to the next clip),
    // matching store.applyAutoCutPlan in the GUI.
    const originalTransition = clip.transition || null;
    let lastFrag = null;
    let cursor = shiftByClip.has(clipId) ? shiftByClip.get(clipId) : clip.start;
    let isFirst = true;
    for (const op of ops) {
      const inPoint = Number(op.inPoint);
      const duration = Number(op.duration);
      if (!Number.isFinite(inPoint) || inPoint < 0) {
        throw new CliError(`auto-cut produced an invalid inPoint ${op.inPoint} for clip ${clipId}`);
      }
      if (!Number.isFinite(duration) || !(duration > 0)) {
        throw new CliError(`auto-cut produced an invalid duration ${op.duration} for clip ${clipId}`);
      }
      // keep the fragment inside the media's remaining source (store invariant)
      let dur = duration;
      if (media && Number.isFinite(media.duration)) {
        const maxSource = media.duration - inPoint;
        if (maxSource <= 0) {
          throw new CliError(`auto-cut inPoint ${inPoint}s is past the end of "${media.name}" (${media.duration}s)`);
        }
        if (dur * speed > maxSource + 1e-6) dur = Math.max(0, maxSource) / speed;
      }
      if (isFirst) {
        isFirst = false;
        const identity = Math.abs(cursor - clip.start) < 1e-6
          && Math.abs(inPoint - clip.inPoint) < 1e-6
          && Math.abs(dur - clip.duration) < 1e-6;
        if (!identity) {
          clip.start = cursor;
          clip.inPoint = inPoint;
          clip.duration = dur;
        }
        cursor += dur;
        continue;
      }
      // later fragment: clone the clip's properties under a fresh id
      const frag = JSON.parse(JSON.stringify(clip));
      frag.id = util.uid();
      frag.start = cursor;
      frag.inPoint = inPoint;
      frag.duration = dur;
      frag.transition = null;
      track.clips.push(frag);
      lastFrag = frag;
      createdCount++;
      cursor += dur;
    }
    if (ops.length > 1) {
      clip.transition = null;
      if (lastFrag) lastFrag.transition = originalTransition;
    }
  }
  // shifts for clips without ops (defensive; the engine only shifts listed clips)
  for (const [clipId, start] of shiftByClip) {
    if (opsByClip.has(clipId)) continue;
    const clip = store.getClip(clipId);
    if (!clip) throw new CliError(`clip not found: ${clipId}`);
    clip.start = start;
    const t = store.findClipTrack(clipId);
    if (t) touched.add(t);
  }
  for (const t of touched) store.reconcileTrack(t);
  if (createdCount && Array.isArray(warnings)) {
    warnings.push(`auto-cut created ${createdCount} new clip(s) from cut fragments.`);
  }
}

async function cmdAutocut(args, command) {
  requireAutocut();
  const dryRun = bool(args['dry-run']);
  // Sprint 29A (Auto Cut Review Flow): --list previews the review list (one
  // item per planned cut region in data.items) - it never applies and never
  // saves (the dry-run no-write path, extended).
  const listMode = bool(args['list']);
  const opts = autocutSettings(args);
  const trackSpec = args.track !== undefined && args.track !== true ? String(args.track) : null;

  const planAndMaybeApply = async () => {
    // --track filter: id, name, or kind ("video"/"audio"). store.getTrack only
    // matches ids, so names are resolved here (the contract allows id-or-name).
    let tracks = store.state.project.tracks;
    if (trackSpec) {
      const target = store.getTrack(trackSpec)
        || store.state.project.tracks.find(t => t.name === trackSpec)
        || (trackSpec === 'video' || trackSpec === 'audio'
          ? store.state.project.tracks.find(t => t.kind === trackSpec)
          : null);
      if (!target) throw new CliError(`track not found: ${trackSpec}`);
      if (target.locked) throw new CliError(`track "${target.name}" is locked`);
      tracks = [target];
    }

    const warnings = [];
    const clips = [];
    for (const t of tracks) {
      if (t.locked) {
        if (t.clips.length) warnings.push(`Track "${t.name}" is locked; its clips were left untouched.`);
        continue;
      }
      for (const c of store.clipsSorted(t)) {
        const media = store.getMedia(c.mediaId);
        if (!media || !media.path) continue; // no local file: cannot analyze
        clips.push({
          id: c.id, trackId: t.id, mediaId: c.mediaId,
          start: c.start, duration: c.duration, speed: c.speed, inPoint: c.inPoint
        });
      }
    }
    if (!clips.length) {
      throw new CliError(trackSpec
        ? `no clips on track "${trackSpec}" reference media with a local file path`
        : 'no clips reference media with a local file path; import media first');
    }

    // Detect silences once per media (images carry no audio: skip detection).
    // Missing files warn and skip; their clips stay uncut.
    const silencesByMedia = {};
    for (const mediaId of new Set(clips.map(c => c.mediaId))) {
      const media = store.getMedia(mediaId);
      if (!media || media.kind === 'image') continue;
      if (!media.path || !fs.existsSync(media.path)) {
        warnings.push(`Media file missing on disk: ${media ? media.path : mediaId}; its clips were left uncut.`);
        continue;
      }
      silencesByMedia[mediaId] = await runSilenceDetect(media, opts);
    }

    // Sprint 29A: protected pauses (media.protectedPauses - GUI-marked never-cut
    // regions) ride into the plan: silences overlapping them (± padSec) are
    // skipped with a warning instead of cut.
    const protectedByMedia = {};
    for (const mediaId of new Set(clips.map(c => c.mediaId))) {
      const pauses = store.protectedPausesFor(mediaId);
      if (pauses.length) protectedByMedia[mediaId] = pauses;
    }

    const durationBefore = store.timelineDuration();
    const plan = autocutLib.planAutoCut({ clips, silencesByMedia }, { ...opts, protectedPauses: protectedByMedia });
    if (!plan || !Array.isArray(plan.ops)) {
      throw new CliError('auto-cut planning failed: planAutoCut returned no plan');
    }
    const summary = typeof autocutLib.summarizePlan === 'function'
      ? autocutLib.summarizePlan(plan, { durationBefore })
      : { cuts: plan.cutCount, removedSec: plan.removedSec, newDurationSec: null };
    const cuts = Number(summary.cuts) || 0;
    const removedSec = Number(summary.removedSec) || 0;
    const afterBase = Number(summary.newDurationSec);
    const durationAfter = Number.isFinite(afterBase) ? afterBase : Math.max(0, durationBefore - removedSec);
    const round6 = (x) => Math.round(x * 1e6) / 1e6;

    const data = {
      dryRun: dryRun || listMode,
      cuts,
      removedSec: round6(removedSec),
      durationBefore: round6(durationBefore),
      durationAfter: round6(durationAfter),
      ops: plan.ops,
      warnings: [
        ...warnings,
        ...(Array.isArray(plan.warnings) ? plan.warnings : []),
        ...(store.state.lastWarnings || [])
      ]
    };
    if (listMode) {
      // Sprint 29A review list: the plan's cut regions become review items
      // ({id, clipId, inPoint, duration, start, end, removedSec, accepted}).
      // Nothing is applied and nothing is written - the dryRun flag above
      // tells consumers no mutation happened. An engine without
      // reviewAutoCutPlan (older install) degrades to an empty list.
      const review = typeof autocutLib.reviewAutoCutPlan === 'function'
        ? autocutLib.reviewAutoCutPlan(plan)
        : { items: [] };
      data.list = true;
      data.items = Array.isArray(review.items) ? review.items : [];
      return data;
    }
    if (dryRun) return data;

    // Only errors the plan itself introduces block the save: a project that was
    // already invalid stays as invalid as it was (repair-with-warning policy).
    const errorsBefore = (store.validateProject(JSON.parse(store.serialize())).errors || []).slice();
    applyAutoCutPlan(plan, data.warnings);
    const errorsAfter = store.validateProject(JSON.parse(store.serialize())).errors || [];
    const newErrors = errorsAfter.filter(e => !errorsBefore.includes(e));
    if (newErrors.length) {
      throw new CliError(`auto-cut left the project invalid: ${newErrors.join('; ')}`);
    }
    return data;
  };

  if (dryRun || listMode) {
    // --dry-run and --list share the no-write path: load, plan, return.
    loadProject(args, command);
    return planAndMaybeApply();
  }
  return mutateProject(args, command, planAndMaybeApply);
}

// ---------- transcript-clean (Transcript Editing engine) - Sprint 21A ----------
// Core engine: renderer/js/transcript.js (buildTranscriptModel, deleteWordRange,
// FILLER_WORDS, normalizeFillerList, findFillerWords, planFillerCuts,
// summarizeTranscript), loaded optionally at startup as transcriptLib.
//
// The command mirrors the autocut family: build the transcript model from the
// loaded project, detect fillers, plan cuts (merge/pad/min-fragment rules
// live in the engine), then apply the plan through an applier that mirrors
// applyAutoCutPlan - first op reshapes the clip, later ops become fragments
// under fresh ids, the outgoing transition rides the LAST fragment, touched
// tracks reconcile - with one addition: model clips that carry NO ops were
// fully consumed by the cuts and are deleted (autocut's min-fragment rule
// never removes a whole clip; transcript deletes can).

function requireTranscript() {
  if (!transcriptLib || typeof transcriptLib.buildTranscriptModel !== 'function'
    || typeof transcriptLib.findFillerWords !== 'function'
    || typeof transcriptLib.planFillerCuts !== 'function') {
    throw new CliError('transcript module unavailable (renderer/js/transcript.js)');
  }
  return transcriptLib;
}

// --fillers resolution: "en,zh|csv-list". Language ids (case-insensitive en/zh)
// select the built-in lists; every other token is a literal filler entry.
// Absent flag -> both built-in lists. An unresolvable/empty value is exit 2.
function resolveFillers(args, command) {
  const lib = requireTranscript();
  const builtinEn = lib.FILLER_WORDS && Array.isArray(lib.FILLER_WORDS.en) ? lib.FILLER_WORDS.en : [];
  const builtinZh = lib.FILLER_WORDS && Array.isArray(lib.FILLER_WORDS.zh) ? lib.FILLER_WORDS.zh : [];
  const raw = args['fillers'];
  if (raw === undefined) {
    return { fillers: [...builtinEn, ...builtinZh], warnings: [] };
  }
  if (raw === true || String(raw).trim() === '') {
    throw new CliError(`missing value for --fillers for command "${command}" (expected "en,zh" or a csv list of filler words)`);
  }
  const entries = [];
  for (const part of String(raw).split(',')) {
    const t = part.trim();
    if (t) entries.push(t);
  }
  if (!entries.length) {
    throw new CliError('--fillers resolved to no entries; pass language ids (en, zh) or literal filler words');
  }
  const rawList = [];
  for (const t of entries) {
    const low = t.toLowerCase();
    if (low === 'en') rawList.push(...builtinEn);
    else if (low === 'zh') rawList.push(...builtinZh);
    else rawList.push(t);
  }
  const { fillers, warnings } = lib.normalizeFillerList(rawList);
  if (!fillers.length) {
    throw new CliError(`--fillers resolved to no usable entries (${warnings.join('; ') || 'all entries dropped'})`);
  }
  return { fillers, warnings };
}

// Apply a transcript plan (deleteWordRange/planFillerCuts shape) to the loaded
// project. Mirrors applyAutoCutPlan: shifts move starts directly (moveClip's
// media clamp is wrong for ripple-left moves), the first op of a clipId
// re-shapes the original clip, later ops become new clips (fresh id, copied
// properties) placed contiguously after it, identity ops are skipped so
// untouched clips are not churned, and every touched track goes through
// store.reconcileTrack. Differences from the autocut applier: ops carry an
// explicit start (validated, but placement uses the cursor pattern so a shift
// always wins), and model clips with NO ops are fully consumed -> deleted.
function applyTranscriptPlan(plan, modelClips, warnings) {
  const shiftByClip = new Map();
  for (const s of Array.isArray(plan.shifts) ? plan.shifts : []) {
    if (!s || s.clipId === undefined || s.clipId === null) continue;
    const start = Number(s.start);
    if (!Number.isFinite(start) || start < 0) {
      throw new CliError(`transcript plan produced an invalid shift start ${s.start} for clip ${s.clipId}`);
    }
    shiftByClip.set(String(s.clipId), start);
  }

  const opsByClip = new Map();
  for (const op of Array.isArray(plan.ops) ? plan.ops : []) {
    if (!op || op.clipId === undefined || op.clipId === null) continue;
    const key = String(op.clipId);
    if (!opsByClip.has(key)) opsByClip.set(key, []);
    opsByClip.get(key).push(op);
  }

  const touched = new Set();
  let createdCount = 0;
  let removedCount = 0;
  const seen = new Set();
  for (const mc of Array.isArray(modelClips) ? modelClips : []) {
    const clipId = mc && typeof mc.clipId === 'string' ? mc.clipId : '';
    if (!clipId || seen.has(clipId)) continue;
    seen.add(clipId);
    const ops = opsByClip.get(clipId);
    if (!ops || !ops.length) {
      // fully consumed by the plan: delete the clip from its track
      const clip = store.getClip(clipId);
      if (!clip) continue; // already gone (defensive)
      const track = store.findClipTrack(clipId);
      if (!track) throw new CliError(`track not found for clip ${clipId}`);
      track.clips = track.clips.filter(c => c.id !== clipId);
      touched.add(track);
      removedCount++;
      continue;
    }
    const clip = store.getClip(clipId);
    if (!clip) throw new CliError(`clip not found: ${clipId}`);
    const track = store.findClipTrack(clipId);
    if (!track) throw new CliError(`track not found for clip ${clipId}`);
    touched.add(track);
    const media = store.getMedia(clip.mediaId);
    const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
    // A clip's transition is its OUTGOING transition: when the clip is split,
    // it must end up on the LAST fragment (matching applyAutoCutPlan).
    const originalTransition = clip.transition || null;
    let lastFrag = null;
    let cursor = shiftByClip.has(clipId) ? shiftByClip.get(clipId) : clip.start;
    let isFirst = true;
    for (const op of ops) {
      if (op.start !== undefined && op.start !== null && !Number.isFinite(Number(op.start))) {
        throw new CliError(`transcript plan produced an invalid start ${op.start} for clip ${clipId}`);
      }
      const inPoint = Number(op.inPoint);
      const duration = Number(op.duration);
      if (!Number.isFinite(inPoint) || inPoint < 0) {
        throw new CliError(`transcript plan produced an invalid inPoint ${op.inPoint} for clip ${clipId}`);
      }
      if (!Number.isFinite(duration) || !(duration > 0)) {
        throw new CliError(`transcript plan produced an invalid duration ${op.duration} for clip ${clipId}`);
      }
      // keep the fragment inside the media's remaining source (store invariant)
      let dur = duration;
      if (media && Number.isFinite(media.duration)) {
        const maxSource = media.duration - inPoint;
        if (maxSource <= 0) {
          throw new CliError(`transcript inPoint ${inPoint}s is past the end of "${media.name}" (${media.duration}s)`);
        }
        if (dur * speed > maxSource + 1e-6) dur = Math.max(0, maxSource) / speed;
      }
      if (isFirst) {
        isFirst = false;
        const identity = Math.abs(cursor - clip.start) < 1e-6
          && Math.abs(inPoint - clip.inPoint) < 1e-6
          && Math.abs(dur - clip.duration) < 1e-6;
        if (!identity) {
          clip.start = cursor;
          clip.inPoint = inPoint;
          clip.duration = dur;
        }
        cursor += dur;
        continue;
      }
      // later fragment: clone the clip's properties under a fresh id
      const frag = JSON.parse(JSON.stringify(clip));
      frag.id = util.uid();
      frag.start = cursor;
      frag.inPoint = inPoint;
      frag.duration = dur;
      frag.transition = null;
      track.clips.push(frag);
      lastFrag = frag;
      createdCount++;
      cursor += dur;
    }
    if (ops.length > 1) {
      clip.transition = null;
      if (lastFrag) lastFrag.transition = originalTransition;
    }
  }
  // shifts for clips without ops (defensive; removed clips carry no shift)
  for (const [clipId, start] of shiftByClip) {
    if (opsByClip.has(clipId)) continue;
    const clip = store.getClip(clipId);
    if (!clip) continue;
    clip.start = start;
    const t = store.findClipTrack(clipId);
    if (t) touched.add(t);
  }
  for (const t of touched) store.reconcileTrack(t);
  if (createdCount && Array.isArray(warnings)) {
    warnings.push(`transcript-clean created ${createdCount} new clip(s) from cut fragments.`);
  }
  if (removedCount && Array.isArray(warnings)) {
    warnings.push(`transcript-clean removed ${removedCount} clip(s) consumed entirely by filler cuts.`);
  }
  return { createdCount, removedCount };
}

async function cmdTranscriptClean(args, command) {
  requireTranscript();
  const dryRun = bool(args['dry-run']);
  let minPauseSec = 0.4;
  if (args['min-pause'] !== undefined) {
    const v = num(args['min-pause'], '--min-pause');
    if (!(v >= 0)) throw new CliError(`--min-pause must be >= 0 (got ${args['min-pause']})`);
    minPauseSec = v;
  }
  let padSec = 0.05;
  if (args['pad'] !== undefined) {
    const v = num(args['pad'], '--pad');
    if (!(v >= 0)) throw new CliError(`--pad must be >= 0 (got ${args['pad']})`);
    padSec = v;
  }
  const { fillers, warnings: fillerWarnings } = resolveFillers(args, command);

  const planAndMaybeApply = async () => {
    const project = store.state.project;
    const model = transcriptLib.buildTranscriptModel(project);
    if (!model || !Array.isArray(model.words) || !Array.isArray(model.clips)) {
      throw new CliError('transcript model building failed: buildTranscriptModel returned no model');
    }
    // Locked tracks are left untouched (cmdAutocut policy): their clips and
    // words drop out of the PLANNING model, so no cut is planned there and
    // their tracks never ripple. (A pause gap spanning a locked clip may
    // still be flagged - confidence 0, guarded by minClipSec.)
    const lockedNames = [];
    const lockedClipIds = new Set();
    for (const t of project.tracks) {
      if (t.locked) {
        lockedNames.push(t.name || t.id);
        for (const c of t.clips) lockedClipIds.add(c.id);
      }
    }
    let planModel = model;
    if (lockedClipIds.size) {
      planModel = {
        words: model.words.filter(w => w.clipId === null || w.clipId === undefined || !lockedClipIds.has(w.clipId)),
        clips: model.clips.filter(c => !lockedClipIds.has(c.clipId)),
        warnings: [...(model.warnings || [])]
      };
      for (const n of lockedNames) fillerWarnings.push(`Track "${n}" is locked; its clips were left untouched.`);
    }
    if (!planModel.words.length) {
      throw new CliError('the project has no transcript words; add subtitle cues first');
    }
    const found = transcriptLib.findFillerWords(planModel, { fillers, opts: { minPauseSec } });
    const plan = transcriptLib.planFillerCuts(planModel, fillers, { padSec, minPauseSec });
    if (!plan || !Array.isArray(plan.ops)) {
      throw new CliError('transcript planning failed: planFillerCuts returned no plan');
    }
    const round6 = (x) => Math.round(x * 1e6) / 1e6;
    const summary = typeof transcriptLib.summarizeTranscript === 'function'
      ? transcriptLib.summarizeTranscript(model, found)
      : { wordCount: model.words.length, cueCount: 0, clipCount: model.clips.length };
    const data = {
      dryRun,
      words: summary,
      cutCount: Number(plan.cutCount) || 0,
      removedSec: round6(Number(plan.removedSec) || 0),
      fillers: found,
      warnings: [
        ...fillerWarnings,
        ...(model.warnings || []),
        ...(Array.isArray(plan.warnings) ? plan.warnings : []),
        ...(store.state.lastWarnings || [])
      ]
    };
    if (dryRun) return data;

    // Only errors the plan itself introduces block the save: a project that
    // was already invalid stays as invalid as it was (cmdAutocut policy).
    const errorsBefore = (store.validateProject(JSON.parse(store.serialize())).errors || []).slice();
    applyTranscriptPlan(plan, planModel.clips, data.warnings);
    const errorsAfter = store.validateProject(JSON.parse(store.serialize())).errors || [];
    const newErrors = errorsAfter.filter(e => !errorsBefore.includes(e));
    if (newErrors.length) {
      throw new CliError(`transcript-clean left the project invalid: ${newErrors.join('; ')}`);
    }
    return data;
  };

  if (dryRun) {
    loadProject(args, command);
    return planAndMaybeApply();
  }
  return mutateProject(args, command, planAndMaybeApply);
}

// ---------- transcript-search (Spoken-Word Footage Search engine) - Sprint 37A ----------
// Core engine: renderer/js/footageSearch.js (buildSearchIndex, querySearch,
// suggestBrollFromQuery), loaded optionally at startup as footageLib.
// N22 research (Resolve IntelliSearch / Reelback / ClipCatalog): find footage
// by what was SAID in it.
//
// READ-ONLY like status/subtitle-list: the project is loaded, searched and
// returned - the project file is NEVER written (no lock, no save).
// data: { query, hits, warnings, indexedMedia, unindexedMedia } - hits are the
// engine's ranked cue-level hits { mediaId, clipId, time, text, context, score };
// indexedMedia/unindexedMedia split the project's media by transcript coverage
// (the unindexed list is the GUI/agent guidance: audio-for-asr +
// transcript-import first, or add cue.words).

function requireFootage() {
  if (!footageLib || typeof footageLib.buildSearchIndex !== 'function'
    || typeof footageLib.querySearch !== 'function') {
    throw new CliError('footage search module unavailable (renderer/js/footageSearch.js)');
  }
  return footageLib;
}

// --media nameOrId resolution (the add/import convention): exact media id,
// else a case-insensitive media name, else a case-insensitive file basename.
// An unmatched value is a usage error (exit 2) - a silent empty result set
// would hide the typo.
function resolveMediaForSearch(mediaList, spec) {
  const trimmed = String(spec).trim();
  const low = trimmed.toLowerCase();
  const byId = mediaList.find(m => m && typeof m === 'object' && String(m.id) === trimmed);
  if (byId) return byId;
  const byName = mediaList.find(m => m && typeof m === 'object' && String(m.name || '').toLowerCase() === low);
  if (byName) return byName;
  return mediaList.find(m => m && typeof m === 'object' && baseName(String(m.path || '')).toLowerCase() === low) || null;
}

function cmdTranscriptSearch(args, command) {
  const lib = requireFootage();
  loadProject(args, command); // read-only: no lock, no save
  const query = need(args, 'query', command);

  // --limit: positive integer (the house strict-flag policy; junk exits 2)
  let maxResults;
  if (args.limit !== undefined) {
    if (args.limit === true || String(args.limit).trim() === '') {
      throw new CliError(`missing value for --limit for command "${command}"`);
    }
    const n = Number(args.limit);
    if (!Number.isInteger(n) || n <= 0) {
      throw new CliError(`--limit must be a positive integer (got ${args.limit})`);
    }
    maxResults = n;
  }
  const wholeWord = bool(args['whole-word']);

  const project = store.state.project;
  const mediaList = Array.isArray(project.media) ? project.media : [];

  // --media: restrict the search to one media (hits AND the index passed to
  // the engine); indexedMedia/unindexedMedia stay project-wide (they describe
  // the project, not the filter).
  let filterMediaId = null;
  if (args.media !== undefined && args.media !== true && String(args.media).trim() !== '') {
    const hit = resolveMediaForSearch(mediaList, args.media);
    if (!hit) {
      throw new CliError(`media not found: ${args.media} (pass a media id, name or file name)`);
    }
    filterMediaId = String(hit.id);
  }

  const built = lib.buildSearchIndex(project);
  const warnings = [...(built.warnings || [])];
  let index = built;
  if (filterMediaId !== null) {
    const entry = built.byMedia instanceof Map ? built.byMedia.get(filterMediaId) : null;
    index = { byMedia: new Map(entry ? [[filterMediaId, entry]] : []) };
    if (!entry) {
      warnings.push(`media "${filterMediaId}" has no indexed cues - add caption cues (or import word timings) first.`);
    }
  }

  const q = lib.querySearch(index, project, query, {
    wholeWord,
    ...(maxResults !== undefined ? { maxResults } : {})
  });
  const hits = Array.isArray(q.hits) ? q.hits : [];
  warnings.push(...(q.warnings || []));

  const indexedMedia = [];
  const unindexedMedia = [];
  for (const m of mediaList) {
    if (!m || typeof m !== 'object') continue;
    const id = typeof m.id === 'string' ? m.id : (m.id == null ? '' : String(m.id));
    const row = { id, name: typeof m.name === 'string' ? m.name : '' };
    const has = built.byMedia instanceof Map && built.byMedia.has(id);
    (has ? indexedMedia : unindexedMedia).push(row);
  }
  return { query: String(query), hits, warnings, indexedMedia, unindexedMedia };
}

// ---------- scene commands (scenes) ----------
// Core engine: renderer/js/scenes.js (SCENE_DEFAULTS, parseSceneShowinfo,
// detectScenes, planSceneMarkers), loaded optionally at startup as scenesLib.

function requireScenes() {
  if (!scenesLib || typeof scenesLib.detectScenes !== 'function'
    || typeof scenesLib.parseSceneShowinfo !== 'function') {
    throw new CliError('scene module unavailable (renderer/js/scenes.js)');
  }
  return scenesLib;
}

// Effective scene-detection threshold: SCENE_DEFAULTS.threshold overlaid with a
// validated --threshold flag (0..1).
function sceneThreshold(args) {
  const lib = requireScenes();
  const defaults = lib.SCENE_DEFAULTS && typeof lib.SCENE_DEFAULTS === 'object' ? lib.SCENE_DEFAULTS : {};
  let threshold = Number.isFinite(Number(defaults.threshold)) ? Number(defaults.threshold) : 0.35;
  if (args.threshold !== undefined) {
    const t = num(args.threshold, '--threshold');
    if (!(t >= 0 && t <= 1)) throw new CliError(`--threshold must be within 0..1 (got ${args.threshold})`);
    threshold = t;
  }
  return threshold;
}

// Read-only scene detection over one media file (never writes the project).
// ffmpeg problems surface as exit 3 (external tool failure); an empty/garbled
// result is the same category.
async function cmdScenes(args, command) {
  requireScenes();
  loadProject(args, command);
  const media = resolveMedia(need(args, 'media', command), command);
  if (!media.path) throw new CliError(`media "${media.name}" has no local file path`);
  if (!fs.existsSync(media.path)) throw new CliError(`media file not found on disk: ${media.path}`);
  const threshold = sceneThreshold(args);
  let scenes;
  try {
    scenes = await scenesLib.detectScenes({
      ffmpegPath: FFMPEG,
      mediaPath: media.path,
      threshold,
      mediaDuration: Number.isFinite(media.duration) ? media.duration : undefined
    });
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError(`scene detection failed for ${media.name}: ${(e && e.message) || e}`, 3);
  }
  if (!Array.isArray(scenes)) {
    throw new CliError(`scene detection returned no results for ${media.name}`, 3);
  }
  return {
    media: { id: media.id, name: media.name },
    threshold,
    scenes
  };
}

// ---------- shorts (Shorts Factory planning) - Sprint 7, Sprint 24A ----------
// Core engines: renderer/js/highlights.js (HIGHLIGHT_DEFAULTS, collectSignals,
// scoreSegments, planShorts, shortsSummary), loaded optionally at startup as
// highlightsLib, and renderer/js/shortspipeline.js (buildShortExportPlan,
// planShortsBatch), loaded optionally as shortsPipelineLib. Planning is pure
// and deterministic. Plain `shorts` never writes the project; --dry-run is
// accepted for symmetry with autocut and suppresses the --out plan file.
//
// Sprint 24A (Repurposing Pipeline 2.0) adds:
//   --materialize   apply each planned short to the project as its own new
//                   video track, mirroring the GUI semantics documented in
//                   app.js createShortTracks(): one track per short named
//                   after its suggested title, sub-range clips placed
//                   contiguously from 0 (first clip at 0, cursor += duration),
//                   speed/volume/opacity/muted/transform copied from the source
//                   clip, duration clamped to the media's remaining source
//                   (min 0.1s), missing media skips the sub-range with a
//                   warning, a short with no usable clips is dropped. PLUS the
//                   S24 reframe: each clip's fit comes from the export plan
//                   ('blur' by default when the project aspect differs from
//                   the 1080x1920 target - see shortspipeline.js). History is
//                   not applicable CLI-side (no undo stack in the headless
//                   flow); the mutation follows this file's patterns and
//                   auto-saves unless --dry-run/--no-save.
//   --export-queue  emit per-short export job specs (planShortsBatch) into
//                   data.jobs for GUI-side queue execution (the S8 export
//                   queue owns actual rendering - the CLI never renders jobs).
//   --fit blur|cover  reframe fit override (default: blur when aspects differ).

const SHORTS_FLAGS = new Set([
  'project', 'count', 'target-sec', 'min-sec', 'max-sec',
  'scenes', 'silences', 'dry-run', 'out', 'no-save',
  'materialize', 'export-queue', 'fit'
]);

function requireHighlights() {
  if (!highlightsLib || typeof highlightsLib.planShorts !== 'function'
    || typeof highlightsLib.shortsSummary !== 'function') {
    throw new CliError('highlight module unavailable (renderer/js/highlights.js)');
  }
  return highlightsLib;
}

function requireShortsPipeline() {
  if (!shortsPipelineLib || typeof shortsPipelineLib.buildShortExportPlan !== 'function'
    || typeof shortsPipelineLib.planShortsBatch !== 'function') {
    throw new CliError('shorts pipeline module unavailable (renderer/js/shortspipeline.js)');
  }
  return shortsPipelineLib;
}

// Validated shorts flags -> engine opts. Defaults come from HIGHLIGHT_DEFAULTS
// when present, so an older engine's tuning still drives the CLI. Unknown
// flags are a usage error (this command is strict; the generic parser only
// collects --key value pairs).
function shortsOptions(args, command) {
  const unknown = Object.keys(args).filter(k => !SHORTS_FLAGS.has(k));
  if (unknown.length) {
    const expected = [...SHORTS_FLAGS].filter(k => k !== 'project').map(k => '--' + k).join(', ');
    throw new CliError(`unknown flag${unknown.length === 1 ? '' : 's'} for shorts: ${unknown.map(k => '--' + k).join(', ')} (expected --project, ${expected})`);
  }
  const lib = requireHighlights();
  const defaults = lib.HIGHLIGHT_DEFAULTS && typeof lib.HIGHLIGHT_DEFAULTS === 'object' ? lib.HIGHLIGHT_DEFAULTS : {};
  const dflt = (key, fallback) => (Number.isFinite(Number(defaults[key])) ? Number(defaults[key]) : fallback);

  let count = dflt('count', 3);
  if (args.count !== undefined) {
    const n = num(args.count, '--count');
    if (!Number.isInteger(n)) throw new CliError(`--count must be a whole number (got ${args.count})`);
    if (!(n >= 1 && n <= 64)) throw new CliError(`--count must be within 1..64 (got ${args.count})`);
    count = n;
  }
  let targetSec = dflt('targetSec', 50);
  if (args['target-sec'] !== undefined) {
    targetSec = num(args['target-sec'], '--target-sec');
    if (!(targetSec > 0)) throw new CliError(`--target-sec must be > 0 (got ${args['target-sec']})`);
  }
  let minSec = dflt('minSec', 15);
  if (args['min-sec'] !== undefined) {
    minSec = num(args['min-sec'], '--min-sec');
    if (!(minSec >= 0)) throw new CliError(`--min-sec must be >= 0 (got ${args['min-sec']})`);
  }
  let maxSec = dflt('maxSec', 90);
  if (args['max-sec'] !== undefined) {
    maxSec = num(args['max-sec'], '--max-sec');
    if (!(maxSec > 0)) throw new CliError(`--max-sec must be > 0 (got ${args['max-sec']})`);
  }
  if (args.out !== undefined && args.out !== true && extOf(String(args.out)) !== '.json') {
    throw new CliError(`--out must be a .json path for shorts (got ${args.out})`);
  }
  // Sprint 24A: --fit picks the reframe mode. Only the two reframe ids are
  // meaningful here (contain would pillarbox hard, stretch distorts); the
  // strict-command policy makes anything else a usage error.
  let fit = null;
  if (args.fit !== undefined && args.fit !== true) {
    fit = String(args.fit);
    const refit = shortsPipelineLib && Array.isArray(shortsPipelineLib.SHORT_REFIT_IDS)
      ? shortsPipelineLib.SHORT_REFIT_IDS
      : ['blur', 'cover'];
    if (!refit.includes(fit)) {
      throw new CliError(`invalid --fit "${fit}" for shorts (expected ${refit.join('|')})`);
    }
  }
  return { count, targetSec, minSec, maxSec, fit };
}

// Sprint 24A: pipeline opts handed to shortspipeline.js (project is passed
// separately at call sites). --fit override only; the rest are engine
// defaults (1080x1920 @ 30, 'punchy' captions).
function shortsPipelineOpts(opts) {
  const o = {};
  if (opts.fit) o.fit = opts.fit;
  return o;
}

// Pre-flight for --materialize, mirroring app.js createShortTracks(): per
// short, resolve each sub-range's media (missing media skips the sub-range
// with a warning), copy speed, clamp the duration to the media's remaining
// source (floor 0.1s), and take the reframe fit from the short's export plan.
// Shorts with no usable clips are dropped (CLI adds a warning for that drop;
// the GUI drops silently). Returns prepared [{ short, items }] in plan order.
function prepareShortTracks(plan, project, pOpts, warnings) {
  const lib = requireShortsPipeline();
  const prepared = [];
  for (const short of Array.isArray(plan.shorts) ? plan.shorts : []) {
    const exportPlan = lib.buildShortExportPlan(short, project, pOpts);
    warnings.push(...exportPlan.warnings);
    const items = [];
    const subs = Array.isArray(short.clips) ? short.clips : [];
    for (let i = 0; i < subs.length; i++) {
      const sub = subs[i];
      const media = sub && sub.mediaId !== undefined && sub.mediaId !== null && sub.mediaId !== ''
        ? store.getMedia(sub.mediaId) : null;
      if (!media) {
        warnings.push(`"${short.suggestedTitle}": skipped a clip — its media is no longer in the library.`);
        continue;
      }
      const dur = Number(sub.end) - Number(sub.start);
      if (!(dur > 0)) continue;
      const src = store.getClip(sub.clipId);
      const speed = src && Number.isFinite(src.speed) && src.speed > 0 ? src.speed : 1;
      // keep the fragment inside the media's remaining source (store invariant)
      let d = dur;
      const maxDur = (Number(media.duration) - Number(sub.inPoint)) / speed;
      if (Number.isFinite(maxDur) && maxDur > 0 && d > maxDur) d = maxDur;
      const fit = (Array.isArray(exportPlan.clips) && exportPlan.clips[i] && exportPlan.clips[i].fit)
        ? exportPlan.clips[i].fit
        : ((src && src.fit) || 'contain');
      items.push({ media, sub, src, dur: Math.max(0.1, d), speed, fit });
    }
    if (items.length) prepared.push({ short, items });
    else warnings.push(`"${short && short.suggestedTitle}": dropped — no usable clips (source media missing).`);
  }
  return prepared;
}

// Apply the prepared tracks to the loaded project. Mirrors app.js: video
// tracks spliced in at index 1 in plan order (insertAt walks up so the plan
// order is kept), clips contiguous from 0, source props copied, reframe fit
// applied, track reconciled. No history on the CLI side (documented).
function applyShortTracks(prepared) {
  const tracks = store.state.project.tracks;
  const created = [];
  let insertAt = 1; // app.js splices video tracks at index 1; keep plan order
  for (const { short, items } of prepared) {
    const track = {
      id: util.uid(), kind: 'video',
      name: String((short && short.suggestedTitle) || 'Short').slice(0, 120),
      height: 64, muted: false, locked: false, visible: true, clips: []
    };
    tracks.splice(Math.min(insertAt, tracks.length), 0, track);
    insertAt++;
    let cursor = 0; // first clip at 0, subsequent clips contiguous
    for (const { media, sub, src, dur, speed, fit } of items) {
      const clip = store.makeClip(media, cursor, Math.max(0, Number(sub.inPoint) || 0));
      clip.duration = dur; // timeline seconds; the speed-aware source range is clamped above
      clip.speed = speed;
      if (src) {
        clip.volume = Number.isFinite(src.volume) ? src.volume : 1;
        clip.opacity = Number.isFinite(src.opacity) ? src.opacity : 1;
        clip.muted = !!src.muted;
        clip.transform = { ...(src.transform || { x: 0, y: 0, scale: 1, rotation: 0 }) };
      }
      clip.fit = fit; // S24 reframe: blur/cover per the export plan (or source fit when aspects match)
      track.clips.push(clip);
      cursor += dur;
    }
    store.reconcileTrack(track);
    created.push(track);
  }
  return created;
}

async function cmdShorts(args, command) {
  requireHighlights();
  const opts = shortsOptions(args, command);
  const wantScenes = bool(args.scenes, 'scenes');
  const wantSilences = bool(args.silences, 'silences');
  const wantMaterialize = bool(args['materialize']);
  const wantQueue = bool(args['export-queue']);
  const dryRun = bool(args['dry-run']);
  if (wantMaterialize || wantQueue) requireShortsPipeline();

  // Shared planning path: runs against whatever project the caller loaded
  // (mutateProject deserializes under the lock; the read path uses loadProject).
  const planEverything = async () => {
    const p = store.state.project;
    const warnings = [];

    // media ids referenced by video-track clips (the signals highlights.js scores)
    const mediaIds = new Set();
    for (const t of Array.isArray(p.tracks) ? p.tracks : []) {
      if (!t || t.kind === 'audio') continue;
      for (const c of Array.isArray(t.clips) ? t.clips : []) {
        if (c && c.mediaId !== undefined && c.mediaId !== null && c.mediaId !== '') mediaIds.add(String(c.mediaId));
      }
    }

    // Scenes are OPTIONAL. The engine already falls back to the on-disk project
    // cache (project.shortsScenes, the shape scenes.js allSceneData() produces)
    // when opts.scenesByMedia is absent, so the default path reads that cache
    // and stays ffmpeg-free. --scenes true re-detects per clip media via the
    // scenes module and overrides the cache (like cmdScenes).
    let scenesByMedia = null;
    if (wantScenes) {
      if (!scenesLib || typeof scenesLib.detectScenes !== 'function') {
        throw new CliError('scene module unavailable (renderer/js/scenes.js) - required for --scenes true');
      }
      scenesByMedia = {};
      for (const mediaId of mediaIds) {
        const media = store.getMedia(mediaId);
        if (!media || media.kind === 'image') continue; // photos carry no scene changes
        if (!media.path || !fs.existsSync(media.path)) {
          warnings.push(`Media file missing on disk: ${media ? media.name : mediaId}; scene data skipped for it.`);
          continue;
        }
        try {
          scenesByMedia[mediaId] = await scenesLib.detectScenes({
            ffmpegPath: FFMPEG,
            mediaPath: media.path,
            mediaDuration: Number.isFinite(media.duration) ? media.duration : undefined
          });
        } catch (e) {
          if (e instanceof CliError) throw e;
          throw new CliError(`scene detection failed for ${media.name}: ${(e && e.message) || e}`, 3);
        }
      }
    }

    // Silences are OPTIONAL too (--silences true re-runs autocut detectSilences
    // per unique clip media, like cmdAutocut; default false keeps the command
    // fast and ffmpeg-free). Same warn-and-skip policy for missing files.
    let silencesByMedia = null;
    if (wantSilences) {
      const acOpts = autocutSettings({}); // engine defaults, no CLI overrides here
      silencesByMedia = {};
      for (const mediaId of mediaIds) {
        const media = store.getMedia(mediaId);
        if (!media || media.kind === 'image') continue;
        if (!media.path || !fs.existsSync(media.path)) {
          warnings.push(`Media file missing on disk: ${media ? media.name : mediaId}; silence data skipped for it.`);
          continue;
        }
        silencesByMedia[mediaId] = await runSilenceDetect(media, acOpts); // ffmpeg failures surface as exit 3
      }
    }

    const planOpts = { count: opts.count, targetSec: opts.targetSec, minSec: opts.minSec, maxSec: opts.maxSec };
    // Only pass the keys we actually filled: an empty scenesByMedia would shadow
    // the project cache inside collectSignals (opts wins over project.shortsScenes).
    if (scenesByMedia) planOpts.scenesByMedia = scenesByMedia;
    if (silencesByMedia) planOpts.silencesByMedia = silencesByMedia;

    const plan = highlightsLib.planShorts(p, planOpts);
    const summary = highlightsLib.shortsSummary(plan);
    return { p, plan, summary, warnings };
  };

  // --export-queue job specs (actual queue execution is GUI-side: the S8
  // export queue owns rendering; the CLI only emits the specs).
  const queueJobs = (p, plan, warnings) => {
    const lib = requireShortsPipeline();
    const batch = lib.planShortsBatch(plan, { project: p, ...shortsPipelineOpts(opts) });
    warnings.push(...batch.warnings);
    return batch.jobs;
  };

  // --materialize on a real run: mutate under the lock, apply, validate the
  // way cmdAutocut does (only errors the mutation introduces block the save).
  if (wantMaterialize && !dryRun) {
    return mutateProject(args, command, async () => {
      const { p, plan, summary, warnings } = await planEverything();
      const data = {
        dryRun: false,
        summary,
        shorts: plan.shorts,
        warnings
      };
      if (wantQueue) data.jobs = queueJobs(p, plan, data.warnings);
      const pOpts = shortsPipelineOpts(opts);
      const prepared = prepareShortTracks(plan, p, pOpts, data.warnings);
      // Only errors the mutation itself introduces block the save (cmdAutocut
      // policy): a project that was already invalid stays as invalid as it was.
      const errorsBefore = (store.validateProject(JSON.parse(store.serialize())).errors || []).slice();
      const created = applyShortTracks(prepared);
      const errorsAfter = store.validateProject(JSON.parse(store.serialize())).errors || [];
      const newErrors = errorsAfter.filter(e => !errorsBefore.includes(e));
      if (newErrors.length) {
        throw new CliError(`shorts materialize left the project invalid: ${newErrors.join('; ')}`);
      }
      data.materialized = {
        applied: true,
        tracks: created.length,
        clips: created.reduce((n, t) => n + t.clips.length, 0),
        names: created.map(t => t.name)
      };
      data.warnings = [
        ...data.warnings,
        ...(Array.isArray(plan.warnings) ? plan.warnings : []),
        ...(store.state.lastWarnings || [])
      ];
      // --out writes the plan JSON (atomic tmp+rename like every other write);
      // the project save itself happens in mutateProject unless --no-save.
      if (args.out !== undefined && args.out !== true) {
        const outPath = String(args.out);
        atomicWrite(outPath, JSON.stringify({ ...data, out: outPath }, null, 2));
        data.out = outPath;
      }
      return data;
    });
  }

  // Read path (plain planning, --export-queue only, or --dry-run previews):
  // the project file is never written.
  loadProject(args, command);
  const { p, plan, summary, warnings } = await planEverything();
  const jobs = wantQueue ? queueJobs(p, plan, warnings) : null;
  let materialized = null;
  if (wantMaterialize) {
    // --dry-run + --materialize: preview the counts without touching anything.
    const prepared = prepareShortTracks(plan, p, shortsPipelineOpts(opts), warnings);
    materialized = {
      applied: false,
      tracks: prepared.length,
      clips: prepared.reduce((n, s) => n + s.items.length, 0),
      names: prepared.map(s => String(s.short.suggestedTitle || 'Short').slice(0, 120))
    };
  }
  const data = {
    dryRun,
    summary,
    shorts: plan.shorts,
    warnings: [
      ...warnings,
      ...(Array.isArray(plan.warnings) ? plan.warnings : []),
      ...(store.state.lastWarnings || [])
    ]
  };
  if (materialized) data.materialized = materialized;
  if (jobs) data.jobs = jobs;

  // --out writes the plan JSON (atomic tmp+rename like every other write).
  // --dry-run never writes anything, even with --out (read-only symmetry).
  if (args.out !== undefined && args.out !== true && !dryRun) {
    const outPath = String(args.out);
    atomicWrite(outPath, JSON.stringify({ ...data, out: outPath }, null, 2));
    data.out = outPath;
  }
  return data;
}

// ---------- sound effects (sfx) - Sprint 5 ----------
// Core engine: renderer/js/sfx.js (SFX_PACK, listSfx, sfxById, isValidSfxId,
// sfxGenerateArgs), loaded optionally at startup as sfxLib. Rendering needs no
// project: --list is pure data, --generate writes one WAV via the bundled
// ffmpeg. --out is REQUIRED for determinism (exit 2 otherwise).
function requireSfx() {
  if (!sfxLib || typeof sfxLib.listSfx !== 'function'
    || typeof sfxLib.sfxGenerateArgs !== 'function' || typeof sfxLib.isValidSfxId !== 'function') {
    throw new CliError('sfx module unavailable (renderer/js/sfx.js)');
  }
  return sfxLib;
}

async function cmdSfx(args, command) {
  requireSfx();
  const doGenerate = bool(args.generate);
  const doList = bool(args.list);
  if (doGenerate) {
    const id = need(args, 'id', command);
    // ids are matched exactly against the pack; anything else is a usage error
    if (!sfxLib.isValidSfxId(id)) {
      throw new CliError(`unknown sfx id "${id}" (expected ${sfxLib.listSfx().map(s => s.id).join('|')})`);
    }
    const outPath = need(args, 'out', command);
    if (extOf(outPath) !== '.wav') {
      throw new CliError(`--out must be a .wav path for sfx --generate (got ${outPath})`);
    }
    let volume;
    if (args.volume !== undefined) {
      if (args.volume === true) throw new CliError('--volume needs a number within 0..1');
      volume = num(args.volume, '--volume');
      if (!(volume >= 0 && volume <= 1)) throw new CliError(`--volume must be within 0..1 (got ${args.volume})`);
    }
    const entry = sfxLib.sfxById(id);
    const argv = sfxLib.sfxGenerateArgs(id, { outPath, volume });
    const dir = nodePath.dirname(outPath);
    if (dir) fs.mkdirSync(dir, { recursive: true });
    const { code, stderr } = await runFfmpeg(argv, entry.duration, command);
    if (code !== 0) {
      const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500);
      throw new CliError(`ffmpeg sfx render failed (exit ${code})${tail ? ': ' + tail : ''}`, 3);
    }
    if (!fs.existsSync(outPath)) {
      throw new CliError(`ffmpeg exited 0 but produced no output at ${outPath}`, 3);
    }
    return { id, out: outPath, seconds: entry.duration };
  }
  if (doList) return { sfx: sfxLib.listSfx() };
  throw new CliError('sfx needs --list or --generate --id <id> [--out <file.wav>] [--volume 0..1]');
}

// ---------- text-to-speech (tts) - Sprint 12B (Voice Kit) ----------
// Headless twin of the GUI's 🗣 Narrate button: the engine is Windows SAPI
// via powershell.exe (System.Speech is a Windows-only .NET Framework
// assembly - no bundled binary, no network). The speak script, parsers and
// pitch math come from renderer/js/ttspipeline.js (the pure ESM module
// main.js mirrors inline); the text rules from renderer/js/tts.js. --out is
// REQUIRED (determinism, like sfx --generate) and must be a .wav path.
//
// Conventions (documented in help): flag validation is strict (exit 2 - the
// sfx convention), but over-cap TEXT is not a usage error: it truncates to
// 5000 code points and reports a warning, exactly like the GUI and the
// engine's sanitize step. PowerShell/ffmpeg failures are exit 3. A failed or
// timed-out synthesis deletes the partial wav - no phantom files.
function requireTts() {
  if (!ttsPipeLib || typeof ttsPipeLib.buildSpeakCommand !== 'function'
    || typeof ttsPipeLib.parseSpeakMarker !== 'function'
    || typeof ttsPipeLib.wavSampleRate !== 'function'
    || typeof ttsPipeLib.pitchFactor !== 'function'
    || typeof ttsPipeLib.buildPitchChainArgs !== 'function') {
    throw new CliError('tts module unavailable (renderer/js/ttspipeline.js)');
  }
  if (!ttsRulesLib || typeof ttsRulesLib.sanitizeTtsText !== 'function') {
    throw new CliError('tts module unavailable (renderer/js/tts.js)');
  }
  return { pipe: ttsPipeLib, rules: ttsRulesLib };
}

// --rate/--pitch: integer -10..10 (SpeechSynthesizer.Rate's band; pitch is
// the FFmpeg post-pass step). Absent = 0. Junk or out-of-range = exit 2.
function ttsIntFlag(args, key) {
  if (args[key] === undefined) return 0;
  if (args[key] === true) throw new CliError(`--${key} needs a number within -10..10`);
  const raw = String(args[key]).trim();
  if (!/^[+-]?\d+$/.test(raw)) throw new CliError(`--${key} must be an integer within -10..10 (got ${args[key]})`);
  const n = Number(raw);
  if (!(n >= -10 && n <= 10)) throw new CliError(`--${key} must be within -10..10 (got ${args[key]})`);
  return n;
}

// powershell.exe runner with a hard timeout + kill (mirrors main.js
// runProcessTimeout: a wedged SAPI/PowerShell child must not hang forever).
function runPsTimeout(argv, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('powershell.exe', argv, { windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err), timedOut: false });
      return;
    }
    let stdout = '', stderr = '';
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch (e) { /* already exited */ }
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 8000) stderr += d; });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code == null ? -1 : code, stdout, stderr, timedOut });
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err), timedOut });
    });
  });
}

async function cmdTts(args, command) {
  const { pipe, rules } = requireTts();
  if (process.platform !== 'win32') {
    throw new CliError('tts requires Windows (System.Speech is a Windows-only .NET assembly)');
  }
  const rawText = need(args, 'text', command);
  const outPath = need(args, 'out', command);
  if (extOf(outPath) !== '.wav') {
    throw new CliError(`--out must be a .wav path for tts (got ${outPath})`);
  }
  const rate = ttsIntFlag(args, 'rate');
  const pitch = ttsIntFlag(args, 'pitch');
  let voice = null;
  if (args.voice !== undefined) {
    if (args.voice === true) throw new CliError('--voice needs a voice name (see the GUI voice picker for installed names)');
    const v = String(args.voice).replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120);
    if (v) voice = v;
  }
  // engine text rules (renderer/js/tts.js mirrors main.js): control chars ->
  // spaces, asterisks dropped, whitespace collapsed, 5000-code-point cap.
  // Over-cap text truncates WITH a warning (sfx convention: flags are strict,
  // text content follows the engine contract); empty speakable text is exit 2.
  const clean = rules.sanitizeTtsText(rawText);
  const warnings = clean.warnings.slice();
  if (!clean.text) throw new CliError('tts received no speakable text');
  const dir = nodePath.dirname(outPath);
  if (dir) fs.mkdirSync(dir, { recursive: true });
  // Timeout policy mirrors main.js tts:speak: ~1.2 s per character, 15 s
  // floor, 300 s hard cap (a 5000-char script at a very slow rate can brush
  // the cap and get killed - known limit, same as the GUI).
  const timeoutMs = Math.min(300000, Math.max(15000, Math.round(clean.text.length * 1200)));
  const argv = pipe.buildSpeakCommand({ outPath, text: clean.text, voice, rate });
  const { code, stdout, stderr, timedOut } = await runPsTimeout(argv, timeoutMs);
  if (timedOut) {
    try { fs.unlinkSync(outPath); } catch (e) { /* nothing to clean */ }
    throw new CliError(`tts synthesis timed out after ${Math.round(timeoutMs / 1000)}s (killed)`, 3);
  }
  if (code !== 0) {
    // a failed synthesis can leave an empty/partial WAV behind: remove it so
    // no phantom voiceover file survives a failed run.
    try { fs.unlinkSync(outPath); } catch (e) { /* nothing to clean */ }
    const tail = String(stderr).trim().split('\n').slice(-3).join(' | ').slice(0, 500);
    throw new CliError(`tts synthesis failed (exit ${code})${tail ? ': ' + tail : ''}`, 3);
  }
  if (!fs.existsSync(outPath)) {
    throw new CliError(`powershell exited 0 but produced no output at ${outPath}`, 3);
  }
  // NOVACUT_TTS marker line out of stdout (BOM-tolerant, like main.js).
  const text = String(stdout || '').replace(/^\uFEFF/, '');
  let marker = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('NOVACUT_TTS ')) continue;
    marker = pipe.parseSpeakMarker(line) || { usedVoice: null, fellBack: false };
    break;
  }
  if (!marker) marker = { usedVoice: null, fellBack: false };
  if (marker.fellBack && voice) {
    warnings.push(`voice "${voice}" was not available - spoke with the default voice`);
  }
  if (pitch !== 0) {
    // FFmpeg post-pass (the .NET Framework synthesizer has no Pitch
    // property): k = 2^(pitch/20); asetrate(sr*k) -> aresample(sr) ->
    // atempo(1/k) keeps the original duration. Same chain + .part rename
    // convention as main.js applyTtsPitchShift and the sfx renderer.
    let head = null;
    try {
      const fd = fs.openSync(outPath, 'r');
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
    const sr = pipe.wavSampleRate(head);
    if (!sr || !Number.isFinite(sr) || sr <= 0) {
      warnings.push('pitch not applied: could not read the WAV sample rate');
    } else {
      const k = pipe.pitchFactor(pitch);
      const chain = pipe.buildPitchChainArgs(sr, k);
      const tmp = outPath + '.part'; // house .part convention (gitignored)
      const { code: fcode, stderr: fstderr } = await runFfmpeg(
        ['-i', outPath, '-af', chain.join(','), '-c:a', 'pcm_s16le', '-f', 'wav', tmp],
        0, command
      );
      if (fcode !== 0) {
        try { fs.unlinkSync(tmp); } catch (e) { /* nothing to clean */ }
        const tail = String(fstderr).trim().split('\n').slice(-3).join(' | ').slice(0, 500);
        throw new CliError(`ffmpeg tts pitch shift failed (exit ${fcode})${tail ? ': ' + tail : ''}`, 3);
      }
      fs.renameSync(tmp, outPath);
    }
  }
  return {
    out: outPath,
    voice, // the voice that was REQUESTED (null = default)
    usedVoice: marker.usedVoice, // the voice that actually spoke
    fellBack: marker.fellBack,
    rate,
    pitch,
    warnings
  };
}

// ---------- automation recipes (recipe) - Sprint 16 ----------
// Core engine: renderer/js/recipes.js (RECIPE_FORMAT, validateRecipe,
// executeRecipe, BUILTIN_RECIPES, recipeSummary, recipeSchemaDoc), loaded
// optionally at startup as recipesLib. A recipe is a declarative, replayable
// edit workflow (.ncrecipe JSON). Steps are executed through the SAME command
// handlers the individual CLI commands use (runRecipeStep dispatches with
// constructed argv), so a recipe step behaves exactly like running the matching
// command by hand - including its exit-code contract (autocut's ffmpeg
// failures stay exit 3).
//
// Save policy: --run auto-saves unless --dry-run/--no-save is passed. Those two
// preview modes run the steps against a throwaway copy in the system temp dir
// (so steps still chain and the preview is faithful) and NEVER write the
// project file. Fail-fast: the first failing step aborts the run; earlier
// steps stay applied (each step saves atomically like its CLI equivalent).

const RECIPE_FLAGS = new Set(['list', 'check', 'run', 'project', 'dry-run', 'no-save']);

// props flags a recipe props step forwards to the props command (recipe-only
// keys scope/track are handled by recipePropsStep itself).
const PROPS_FLAG_KEYS = [
  'speed', 'volume', 'opacity', 'fade-in', 'fade-out', 'scale', 'rotation', 'x', 'y',
  'muted', 'title', 'title-on', 'title-size', 'fit',
  'chroma-on', 'chroma-color', 'chroma-similarity', 'chroma-blend', 'chroma-bg-media', 'chroma-bg-color'
];

function requireRecipes() {
  if (!recipesLib || typeof recipesLib.validateRecipe !== 'function'
    || typeof recipesLib.executeRecipe !== 'function' || typeof recipesLib.recipeSummary !== 'function') {
    throw new CliError('recipe module unavailable (renderer/js/recipes.js)');
  }
  return recipesLib;
}

// Keep only the keys that were actually supplied: handlers distinguish
// "flag absent" (undefined) from "flag present".
function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function loadRecipeFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    throw new CliError(`cannot read recipe file ${filePath}: ${e.message}`);
  }
  try {
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (e) {
    throw new CliError(`invalid recipe JSON (${filePath}): ${e.message}`);
  }
}

// STRICT policy (documented in help): ANY validation error fails the command
// (exit 2). The full error + warning lists ride on the error response's
// warnings array - the same detail-on-failure pattern cmdImport uses.
function recipeValidationFailure(recipe, v) {
  const name = recipe && typeof recipe.name === 'string' && recipe.name.trim() ? recipe.name.trim() : 'recipe';
  const e = new CliError(`recipe "${name}" is invalid: ${v.errors[0]}${v.errors.length > 1 ? ` (+${v.errors.length - 1} more)` : ''}`);
  e.warnings = [...v.errors, ...v.warnings];
  return e;
}

function recipeNameOf(recipe, file) {
  if (recipe && typeof recipe.name === 'string' && recipe.name.trim()) return recipe.name.trim();
  return baseName(file);
}

// Read-only timeline duration of a project file (same load path as status).
function recipeTimelineDuration(projectPath) {
  loadProject({ project: projectPath }, 'recipe');
  return Math.round(store.timelineDuration() * 1e6) / 1e6;
}

// Resolve the tracks a props scope:"all" step targets (read-only): id, name or
// kind filter like cmdMove/cmdAutocut; default = every track.
function recipeScopeTracks(trackSpec) {
  const tracks = store.state.project.tracks;
  if (trackSpec === undefined) return tracks;
  const target = store.getTrack(trackSpec)
    || tracks.find(t => t.name === trackSpec)
    || (trackSpec === 'video' || trackSpec === 'audio'
      ? tracks.find(t => t.kind === trackSpec)
      : null);
  if (!target) throw new CliError(`track not found: ${trackSpec}`);
  return [target];
}

// props step. Explicit clip: dispatch through the props command itself
// (identical semantics). scope:"all": fan the same patch out to every clip of
// the target tracks in ONE mutateProject - the GUI's "Fit all" bulk action is
// the same idea (props.js), locked tracks are skipped like every mutator.
async function recipePropsStep(args, projectPath) {
  const command = 'props';
  if (args.scope !== 'all') {
    return run('props', { project: projectPath, clip: args.clip, ...pick(args, PROPS_FLAG_KEYS) });
  }
  const built = buildPropsPatch(args, command);
  // Read-only enumeration pass (no lock needed to list clips).
  loadProject({ project: projectPath }, command);
  const warnings = [];
  const ids = [];
  for (const t of recipeScopeTracks(args.track)) {
    if (t.locked) {
      if (t.clips.length) warnings.push(`Track "${t.name}" is locked; its clips were left untouched.`);
      continue;
    }
    for (const c of store.clipsSorted(t)) ids.push(c.id);
  }
  if (!ids.length) {
    warnings.push(`props scope "all" matched no unlocked clips${args.track !== undefined ? ` on track "${args.track}"` : ''}; nothing was applied.`);
  }
  return mutateProject({ project: projectPath }, command, () => {
    for (const id of ids) {
      getClipOrThrow(id, command);
      applyPropsPatch(id, built, command);
    }
    return { applied: ids.length, clips: ids, warnings };
  });
}

// subtitle-style step: recipe-only op (the GUI caption-style panel). Applying a
// known style id also applies that style's patch fields, exactly like app.js
// does (applyCaptionStyle(st.patch, st.id)); explicit recipe keys win.
function captionStyleIds() {
  return (presets && Array.isArray(presets.CAPTION_STYLE_IDS) && presets.CAPTION_STYLE_IDS.length)
    ? presets.CAPTION_STYLE_IDS
    : ['classic', 'bubble', 'bold', 'punchy', 'highlight', 'candy', 'clean'];
}

async function recipeSubtitleStyleStep(args, projectPath) {
  const command = 'subtitle-style';
  let patch = {};
  if (args.style !== undefined) {
    const st = presets && Array.isArray(presets.CAPTION_STYLES)
      ? presets.CAPTION_STYLES.find(s => s && s.id === args.style)
      : null;
    if (!st) throw new CliError(`invalid subtitle style "${args.style}" (expected ${captionStyleIds().join('|')})`);
    patch = { ...(st.patch || {}) };
  }
  const KEYS = [
    ['size', 'size'], ['color', 'color'], ['bottom', 'bottom'], ['outline', 'outline'],
    ['bg', 'bg'], ['bg-color', 'bgColor'], ['bg-opacity', 'bgOpacity'],
    ['animation', 'animation'], ['uppercase', 'uppercase']
  ];
  for (const [flag, field] of KEYS) {
    if (args[flag] !== undefined) patch[field] = args[flag];
  }
  if (args.style !== undefined) patch.style = args.style;
  if (!Object.keys(patch).length) {
    throw new CliError('subtitle-style needs at least one of style/size/color/bottom/outline/bg/bg-color/bg-opacity/animation/uppercase');
  }
  return mutateProject({ project: projectPath }, command, () => {
    store.applyCaptionStyle(patch, args.style !== undefined ? args.style : null);
    return { ...store.state.project.subtitleStyle };
  });
}

// Map a recipe step onto the existing command handlers. Args are constructed
// exactly like parseArgs() would (only supplied keys), so every handler sees
// the same shapes it sees on the command line; numbers stay numbers and
// need()/num() accept both.
async function runRecipeStep(op, args, projectPath) {
  const base = { project: projectPath };
  const withTrack = (o) => (args.track !== undefined ? { ...o, track: args.track } : o);
  switch (op) {
    case 'preset':
      return run('preset', { ...base, ...pick(args, ['name', 'width', 'height', 'fps']) });
    case 'import':
      // Same comma-joined contract as the CLI --files flag.
      return run('import', { ...base, files: args.files.join(',') });
    case 'add':
      return run('add', withTrack({ ...base, media: args.media, at: args.at }));
    case 'split':
      return run('split', { ...base, clip: args.clip, at: args.at });
    case 'trim':
      return run('trim', { ...base, clip: args.clip, start: args.start, end: args.end });
    case 'move':
      return run('move', withTrack({ ...base, clip: args.clip, to: args.to }));
    case 'props':
      return recipePropsStep(args, projectPath);
    case 'transition':
      return run('transition', args.duration !== undefined
        ? { ...base, clip: args.clip, type: args.type, duration: args.duration }
        : { ...base, clip: args.clip, type: args.type });
    case 'delete':
      return run('delete', { ...base, clip: args.clip });
    case 'subtitle-add':
      return run('subtitle-add', { ...base, start: args.start, end: args.end, text: args.text });
    case 'subtitle-import':
      return run('subtitle-import', { ...base, file: args.file });
    case 'subtitle-style':
      return recipeSubtitleStyleStep(args, projectPath);
    case 'marker': {
      if (args.clear === true) return run('marker', { ...base, clear: true });
      if (args.add !== undefined) {
        return run('marker', { ...base, add: args.add, ...(args.label !== undefined ? { label: args.label } : {}) });
      }
      if (args.rename !== undefined) {
        return run('marker', { ...base, rename: args.rename, ...(args.label !== undefined ? { label: args.label } : {}) });
      }
      if (args.remove !== undefined) return run('marker', { ...base, remove: args.remove });
      throw new CliError(`invalid marker step: expected exactly one of add/rename/remove/clear (got ${JSON.stringify(args)})`);
    }
    case 'brand':
      return run('brand', { ...base, ...pick(args, ['on', 'media', 'corner', 'scale', 'opacity', 'margin']) });
    case 'mix':
      return run('mix', { ...base, ...pick(args, ['ducking', 'loudnorm', 'music', 'voice', 'noise-remove', 'voice-preset']) });
    case 'autocut':
      // Sprint 29A: 'presets' joins the forwarded flags; '--list' deliberately
      // does NOT (a recipe step is a mutating replay unit - the review list is
      // a GUI/preview concern, and a read-only step would break the chain).
      return run('autocut', { ...base, ...pick(args, ['track', 'threshold-db', 'min-silence', 'pad', 'max-cut', 'presets']) });
    // ---- Sprint 25 engine ops ----
    case 'filler-clean':
      // Transcript filler cleanup = the transcript-clean command (same plan +
      // applier, same exit-code contract: exit 2 when the project has no
      // transcript words yet).
      return run('transcript-clean', { ...base, ...pick(args, ['fillers', 'min-pause', 'pad']) });
    case 'shorts-materialize': {
      // shorts --materialize semantics: one 9:16 reframe track per planned
      // short (shorts is a strict command - only its declared flags pass).
      const o = { ...base, materialize: true };
      if (args.count !== undefined) o.count = args.count;
      if (args['target-sec'] !== undefined) o['target-sec'] = args['target-sec'];
      if (args['min-sec'] !== undefined) o['min-sec'] = args['min-sec'];
      if (args['max-sec'] !== undefined) o['max-sec'] = args['max-sec'];
      if (args.fit !== undefined) o.fit = args.fit;
      return run('shorts', o);
    }
    case 'cover-generate': {
      // Covers are DELIVERABLES, not project state: the covers command takes
      // no --project (it would be an unknown flag there) and writes nothing -
      // the plan JSON rides in the step result.
      const o = {};
      for (const key of ['template', 'size', 'headline', 'subtext', 'number', 'palette',
        'before', 'after', 'caption', 'variant', 'variants']) {
        if (args[key] !== undefined) o[key] = args[key];
      }
      return run('covers', o);
    }
    case 'broll-suggest': {
      // Read-only suggestion (mediaorg suggestBroll): the project is only
      // loaded for its media list; nothing is ever written.
      if (!mediaorgLib || typeof mediaorgLib.suggestBroll !== 'function') {
        throw new CliError('media-organization module unavailable (renderer/js/mediaorg.js)');
      }
      loadProject({ project: projectPath }, 'broll-suggest');
      const opts = {};
      if (args['rating-min'] !== undefined) opts.ratingMin = args['rating-min'];
      if (args.limit !== undefined) opts.limit = args.limit;
      if (args.kinds !== undefined) opts.kinds = args.kinds;
      if (args['exclude-media-ids'] !== undefined) opts.excludeMediaIds = args['exclude-media-ids'];
      const candidates = mediaorgLib.suggestBroll(store.state.project.media, opts);
      return {
        candidates: candidates.map(m => ({
          id: m.id, name: m.name, kind: m.kind,
          rating: Number.isFinite(m.rating) ? m.rating : null,
          tags: Array.isArray(m.tags) ? m.tags.slice() : []
        })),
        count: candidates.length,
        warnings: []
      };
    }
    default:
      // executeRecipe already filtered noops; anything else never validated.
      throw new CliError(`unknown recipe op "${op}"`);
  }
}

function cmdRecipeList(lib) {
  const builtins = lib.BUILTIN_RECIPES && typeof lib.BUILTIN_RECIPES === 'object' ? lib.BUILTIN_RECIPES : {};
  const recipes = Object.keys(builtins).sort().map(id => {
    const s = lib.recipeSummary(builtins[id]);
    return { id, name: s.name, description: s.description, steps: s.steps, ops: s.ops };
  });
  const schema = {
    format: lib.RECIPE_FORMAT || 'novacut-recipe',
    version: lib.RECIPE_VERSION != null ? lib.RECIPE_VERSION : 1,
    ops: typeof lib.recipeSchemaDoc === 'function' ? lib.recipeSchemaDoc() : []
  };
  return { recipes, schema };
}

async function cmdRecipeRun(lib, args, command) {
  const file = need(args, 'run', command);
  const recipe = loadRecipeFile(file);
  const v = lib.validateRecipe(recipe);
  if (!v.valid) throw recipeValidationFailure(recipe, v);
  const projectPath = requireProject(args, command);
  const dryRun = bool(args['dry-run']);
  const preview = dryRun || noSave(args);
  // --dry-run/--no-save never touch the project file. Steps still chain (each
  // step must see the previous step's result), so the preview runs against a
  // throwaway copy in the system temp dir; the original is only read.
  let target = projectPath;
  let tempCopy = null;
  if (preview) {
    tempCopy = nodePath.join(os.tmpdir(), `novacut-recipe-${process.pid}-${crypto.randomBytes(4).toString('hex')}.ncproj`);
    try {
      fs.copyFileSync(projectPath, tempCopy);
    } catch (e) {
      throw new CliError(`cannot copy project for preview: ${e.message}`);
    }
    target = tempCopy;
  }
  try {
    const durationBefore = recipeTimelineDuration(target);
    const outcome = await lib.executeRecipe({
      run: (op, stepArgs) => runRecipeStep(op, stepArgs, target)
    }, recipe);
    const durationAfter = recipeTimelineDuration(target);
    // Step-level warnings (e.g. autocut plan notes) were merged into
    // outcome.warnings by executeRecipe; add the load-time repairs of the
    // final state, de-duplicated.
    const warnings = [];
    for (const w of [...outcome.warnings, ...(store.state.lastWarnings || [])]) {
      if (!warnings.includes(w)) warnings.push(w);
    }
    if (outcome.failedStep !== null) {
      const fail = outcome.results[outcome.failedStep];
      const e = new CliError(
        `recipe "${recipeNameOf(recipe, file)}" failed at step ${outcome.failedStep + 1}/${outcome.steps} "${fail.op}": ${fail.error}`,
        fail.code || 2
      );
      const done = outcome.results.filter(r => r.ok).map((r, i) => `step ${i + 1} "${r.op}" ok`);
      e.warnings = [...warnings, ...done];
      throw e;
    }
    return {
      recipe: recipeNameOf(recipe, file),
      steps: outcome.steps,
      results: outcome.results,
      warnings,
      saved: !preview,
      dryRun,
      durationBefore,
      durationAfter
    };
  } finally {
    if (tempCopy) {
      try { fs.unlinkSync(tempCopy); } catch { /* already gone */ }
    }
  }
}

async function cmdRecipe(args, command) {
  const lib = requireRecipes();
  const unknown = Object.keys(args).filter(k => !RECIPE_FLAGS.has(k));
  if (unknown.length) {
    throw new CliError(`unknown flag${unknown.length === 1 ? '' : 's'} for recipe: ${unknown.map(k => '--' + k).join(', ')} (expected --list, --check <file.ncrecipe>, or --run <file.ncrecipe> --project <project.ncproj> [--dry-run] [--no-save])`);
  }
  // Mode precedence: --list > --check > --run (strict flag set above catches typos).
  if (bool(args.list)) return cmdRecipeList(lib);
  if (args.check !== undefined) {
    const file = need(args, 'check', command);
    const recipe = loadRecipeFile(file);
    const v = lib.validateRecipe(recipe);
    if (!v.valid) throw recipeValidationFailure(recipe, v);
    return { file, valid: true, errors: [], warnings: v.warnings };
  }
  if (args.run !== undefined) return cmdRecipeRun(lib, args, command);
  throw new CliError('recipe needs --list, --check <file.ncrecipe>, or --run <file.ncrecipe> --project <project.ncproj> [--dry-run] [--no-save]');
}

// ---------- cover plans (covers) - Sprint 14A engine, headless surface (Sprint 25) ----------
// Core engine: renderer/js/covers.js (buildCoverPlan, buildVariantSet,
// COVER_TEMPLATE_IDS, COVER_SIZE_IDS, coverFileName, coverVariantFileName),
// loaded optionally at startup as coversLib. Pure + deterministic: same flags
// -> deep-equal plans (no Math.random, no Date; junk TEXT is capped/repainted
// by the ENGINE with warnings, never thrown). Covers are DELIVERABLES, not
// project state: like sfx/tts the command needs no --project and writes
// nothing - the plan JSON (and, with --variants, the deterministic A/B set)
// rides in data for the agent/GUI to render.
const COVERS_FLAGS = new Set([
  'template', 'size', 'headline', 'subtext', 'number', 'palette',
  'variant', 'variants', 'before', 'after', 'caption'
]);

function requireCovers() {
  if (!coversLib || typeof coversLib.buildCoverPlan !== 'function'
    || typeof coversLib.buildVariantSet !== 'function') {
    throw new CliError('cover module unavailable (renderer/js/covers.js)');
  }
  return coversLib;
}

async function cmdCovers(args, command) {
  const lib = requireCovers();
  // Strict flag set (house convention for strict commands: shorts/sfx/tts/recipe).
  const unknown = Object.keys(args).filter(k => !COVERS_FLAGS.has(k));
  if (unknown.length) {
    throw new CliError(`unknown flag${unknown.length === 1 ? '' : 's'} for covers: ${unknown.map(k => '--' + k).join(', ')} (expected ${[...COVERS_FLAGS].map(k => '--' + k).join(', ')})`);
  }
  // template / size: strict ids. The engine would repair junk with a warning,
  // but a typo'd template must not silently plan the WRONG cover for an agent.
  const templateIds = Array.isArray(lib.COVER_TEMPLATE_IDS) ? lib.COVER_TEMPLATE_IDS : [];
  const sizeIds = Array.isArray(lib.COVER_SIZE_IDS) ? lib.COVER_SIZE_IDS : [];
  let template = null;
  if (args.template !== undefined && args.template !== true) {
    template = String(args.template);
    if (!templateIds.includes(template)) {
      throw new CliError(`invalid --template "${template}" (expected ${templateIds.join('|')})`);
    }
  }
  let size = null;
  if (args.size !== undefined && args.size !== true) {
    size = String(args.size);
    if (!sizeIds.includes(size)) {
      throw new CliError(`invalid --size "${size}" (expected ${sizeIds.join('|')})`);
    }
  }
  // palette: brand palette id, or a {from,to,accent,ink} JSON object.
  let palette;
  if (args.palette !== undefined && args.palette !== true) {
    const raw = String(args.palette).trim();
    if (raw.startsWith('{')) {
      try {
        palette = JSON.parse(raw);
      } catch (e) {
        throw new CliError(`invalid --palette JSON: ${e.message}`);
      }
    } else {
      const ids = presets && Array.isArray(presets.BRAND_PALETTE_IDS) ? presets.BRAND_PALETTE_IDS : [];
      if (ids.length && !ids.includes(raw)) {
        throw new CliError(`invalid --palette "${raw}" (expected ${ids.join('|')} or a {from,to,accent,ink} JSON object)`);
      }
      palette = raw;
    }
  }
  // A/B indices: --variant is the single-plan index (odd -> mirrored layout +
  // accent bar above), --variants emits a whole deterministic variant set (1..5).
  let variant = null;
  if (args.variant !== undefined) {
    const n = num(args.variant, '--variant');
    if (!Number.isInteger(n) || n < 0) throw new CliError(`--variant must be a whole number >= 0 (got ${args.variant})`);
    variant = n;
  }
  let variants = null;
  if (args.variants !== undefined) {
    const n = num(args.variants, '--variants');
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new CliError(`--variants must be a whole number within 1..5 (got ${args.variants})`);
    variants = n;
  }
  // Text flags pass through untouched: the engine caps/repairs them with
  // warnings (its documented junk policy), so the command never throws on text.
  const base = {};
  if (template !== null) base.template = template;
  if (size !== null) base.size = size;
  if (palette !== undefined) base.palette = palette;
  for (const key of ['headline', 'subtext', 'number', 'before', 'after', 'caption']) {
    if (args[key] !== undefined && args[key] !== true) base[key] = String(args[key]);
  }
  if (variant !== null) base.variant = variant;

  if (variants !== null) {
    const set = lib.buildVariantSet(variants, base);
    const entries = set.map(entry => ({
      name: entry.name,
      fileName: lib.coverVariantFileName(entry, base.size),
      plan: entry.plan
    }));
    // Top-level warnings = the deduped union of the per-plan engine warnings.
    const warnings = [];
    for (const e of entries) for (const w of e.plan.warnings) if (!warnings.includes(w)) warnings.push(w);
    return { mode: 'variants', count: entries.length, variants: entries, warnings };
  }
  const plan = lib.buildCoverPlan(base);
  return {
    mode: 'plan',
    fileName: lib.coverFileName(plan, base.size),
    plan,
    warnings: plan.warnings
  };
}

// ---------- chapters & description (Sprint 34, task-70) ----------
// READ-ONLY command: the project file is never written (no mutateProject).
// The chapters block comes from the project markers (uploadmeta.js
// chaptersFromProject: sorted, mm:ss / hh:mm:ss timecodes, junk markers
// skipped) and the text from descriptionSkeleton (title + chapters block +
// handle/link placeholders + tags line + the 🤝 sponsor-disclaimer slot).
// --out writes the description text (mkdir + write); without --out the
// command is data-only.
function requireUploadmeta() {
  if (!uploadmetaLib || typeof uploadmetaLib.chaptersFromProject !== 'function'
    || typeof uploadmetaLib.descriptionSkeleton !== 'function') {
    throw new CliError('uploadmeta module unavailable (renderer/js/uploadmeta.js)');
  }
  return uploadmetaLib;
}

async function cmdChapters(args, command) {
  requireUploadmeta();
  loadProject(args, command);
  const project = store.state.project;
  const formatRaw = args.format === undefined || args.format === true
    ? 'md'
    : String(args.format).trim().toLowerCase();
  if (formatRaw !== 'md' && formatRaw !== 'txt') {
    throw new CliError(`--format must be md|txt (got ${args.format === true ? '' : String(args.format)})`);
  }
  const chapters = uploadmetaLib.chaptersFromProject(project);
  const opts = { format: formatRaw, chapters: true };
  if (args.handle !== undefined && args.handle !== true) opts.handle = String(args.handle);
  if (args.tags !== undefined && args.tags !== true) opts.tags = String(args.tags);
  const description = uploadmetaLib.descriptionSkeleton(project, opts);
  const warnings = [];
  if (!chapters.length) {
    warnings.push('no usable markers - the chapters block is empty (add markers with `marker --add <sec> --label <text>`)');
  }
  const data = { chapters, description, warnings, format: formatRaw };
  if (args.out !== undefined && args.out !== true) {
    const outPath = String(args.out);
    const ext = extOf(outPath);
    if (ext && ext !== '.' + formatRaw) {
      warnings.push(`--out extension "${ext}" does not match --format ${formatRaw}`);
    }
    try {
      const abs = nodePath.resolve(outPath);
      fs.mkdirSync(nodePath.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, description, 'utf8');
      data.out = abs;
    } catch (e) {
      throw new CliError(`failed to write ${outPath}: ${e.message}`);
    }
  }
  return data;
}

// ---------- audio-for-asr (Sprint 34, task-70) ----------
// Exports the project's speech audio as a 48 kHz mono WAV for an EXTERNAL
// local ASR (whisper etc.) - the NO-model-bundled stance: the wav is the
// hand-off, transcription stays on the creator's own tooling. sfx-command
// pattern: --out is REQUIRED and must be a .wav; ffmpeg renders with
// pcm_s16le; a failed run is reported, never hidden.
// --media <nameOrId|all>: one media, or every media referenced by clips on
// voice-role tracks (track.role === 'voice', the voiceover convention).
// Several usable media -> one wav per media: the out path with "-N" inserted
// before the extension (N = 1-based index among the rendered media); a single
// media writes exactly to --out. Exit 2 on usage problems (missing flags,
// unknown media, no audio anywhere, missing file on disk); exit 3 on ffmpeg
// failure (house codes).
const ASR_SAMPLE_RATE = 48000;

async function cmdAudioForAsr(args, command) {
  loadProject(args, command);
  const project = store.state.project;
  const mediaRef = need(args, 'media', command);
  const outPath = need(args, 'out', command);
  if (extOf(outPath) !== '.wav') {
    throw new CliError(`--out must be a .wav path for audio-for-asr (got ${outPath})`);
  }
  let selected = [];
  if (String(mediaRef).trim().toLowerCase() === 'all') {
    const seen = new Set();
    for (const track of project.tracks || []) {
      if (!track || track.role !== 'voice') continue;
      for (const clip of track.clips || []) {
        const m = (project.media || []).find(x => x && x.id === clip.mediaId);
        if (m && !seen.has(m.id)) { seen.add(m.id); selected.push(m); }
      }
    }
    if (!selected.length) {
      throw new CliError('no voice-track media found; pass --media <nameOrId> or move clips onto a voice-role track');
    }
  } else {
    selected = [resolveMedia(mediaRef, command)];
  }
  const warnings = [];
  const usable = [];
  for (const m of selected) {
    const hasAudio = m.kind === 'audio' || (m.kind === 'video' && m.hasAudio !== false);
    if (!hasAudio) warnings.push(`${m.name || m.id}: no audio stream - skipped`);
    else usable.push(m);
  }
  if (!usable.length) {
    throw new CliError('the selected media has no audio; pick media with an audio stream');
  }
  const outStem = outPath.slice(0, outPath.length - extOf(outPath).length);
  const outExt = extOf(outPath);
  fs.mkdirSync(nodePath.dirname(nodePath.resolve(outPath)), { recursive: true });
  const results = [];
  for (let i = 0; i < usable.length; i++) {
    const m = usable[i];
    if (!fs.existsSync(m.path)) {
      throw new CliError(`media file not found on disk: ${m.path}`);
    }
    const target = usable.length === 1 ? outPath : `${outStem}-${i + 1}${outExt}`;
    const argv = ['-i', m.path, '-vn', '-ac', '1', '-ar', String(ASR_SAMPLE_RATE), '-c:a', 'pcm_s16le', target];
    const { code, stderr } = await runFfmpeg(argv, Number(m.duration) || 0, command);
    if (code !== 0) {
      const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500);
      throw new CliError(`ffmpeg ASR audio export failed on ${m.name || m.id} (exit ${code})${tail ? ': ' + tail : ''}`, 3);
    }
    if (!fs.existsSync(target)) {
      throw new CliError(`ffmpeg exited 0 but produced no output at ${target}`, 3);
    }
    results.push({ id: m.id, name: m.name, out: target });
  }
  return {
    out: results.length === 1 ? results[0].out : results.map(r => r.out),
    media: results,
    sampleRate: ASR_SAMPLE_RATE,
    channels: 1,
    warnings
  };
}

// ---------- library surface (library) - Sprint 93-C, task-158 ----------
// The headless twin of the GUI's nine library engines (the MCP deepening's
// action plane - S93-A documented the deferral, S97-A landed the interchange
// engine, THIS command is the CLI library surface they were waiting for).
//
// THE LIBRARY DIRECTORY (the honest mechanism - documented judgment call):
// the GUI writes the library files (looks.json, luts.json, text-templates.json,
// text-presets.json, grade-recipes.json, chains.json - the app.js persistence
// sections) into its <userData> directory. A headless CLI has NO userData: it
// must be POINTED at the directory explicitly - --library-dir <path> (flag
// wins) or NOVACUT_LIBRARY_DIR (env, the NOVACUT_* override precedent). There
// is NO silent default: no dir given -> exit 2 with the explanation; a dir
// that does not exist -> exit 2. The CLI never guesses where your libraries
// live (the S56 placeholder-path lesson's automation twin).
//
// THE NINE ENGINES (presetio.js ENGINE_ORDER; the validation map is the
// authority on each entry shape):
//   SIX creator-data engines own a library file in the directory:
//     looks (looks.json), luts (luts.json), textTemplates (text-templates.json),
//     textPresets (text-presets.json), gradeRecipes (grade-recipes.json),
//     chains (chains.json).
//   THREE engines are ENGINE-OWNED catalogs (no file - their entries are
//   references, the presetio mirror validators' stance): templates
//   (templates.js TEMPLATE_CATALOG), presets (presets.js CAPTION_STYLES),
//   recipes (recipes.js BUILTIN_RECIPES). `library --list` reports them with
//   source:"engine-catalog"; `bundle --export` refuses them (a bundle carries
//   creator library data, not engine constants).
//
// THE PER-ENGINE APPLY SUPPORT MATRIX (`library --apply`; documented in help):
//   looks         -> applyLooksToGroup (engine) -> clip.color per target clip.
//   luts          -> composeClipColor (engine) -> clip.color per target clip.
//   textTemplates -> applyTextTemplatesToGroup (engine) -> clip.title.
//   textPresets   -> applyTextPresetsToGroup (engine) -> clip.title (title-side
//                    surfaces) + per-cue stylePatch (subtitleStyle surface);
//                    the GUI's target split (app.js tpApplyNow) is mirrored.
//   gradeRecipes  -> parseGradeRecipe + groupGrade (colorworkflow.js engine) ->
//                    clip.color updates per target clip.
//   chains        -> chainToPatch composes the ops (the GUI applier's recipe
//                    envelope), then the ops ride runRecipeStep - the SAME
//                    recipe execution path `recipe --run` uses (fail-fast,
//                    earlier steps stay applied). The GUI's CHAIN_UNSUPPORTED_OPS
//                    boundary is mirrored: a chain carrying autocut/filler-clean/
//                    shorts-materialize/cover-generate/broll-suggest refuses
//                    WHOLE (never faked).
//   recipes       -> the built-in recipe object rides executeRecipe +
//                    runRecipeStep (the same replay `recipe --run` performs;
//                    the built-ins are ffmpeg-free).
//   presets       -> caption-style reference: store.applyCaptionStyle(patch, id)
//                    - the honest PROJECT-LEVEL patch (the recipe subtitle-style
//                    op's seam). No clip targets involved.
//   templates     -> REFUSED with a precise reason: templates.js entries are
//                    engine-owned placement-plan references (intro/outro/
//                    lower-third cards the GUI feeds to the insertion
//                    machinery + card image generation); there is NO headless
//                    project-apply semantics. The CLI never fakes an apply.
//
// Exit codes: 2 = usage/validation/refusal (unknown engine/entry, missing dir/
// file, corrupt library - the all-or-nothing engine precedents refuse loudly,
// the CLI never half-loads), 0 = ok. These commands are pure Node + file I/O:
// NO ffmpeg is ever spawned (the chains/recipes op replay rides the same
// ffmpeg-free op dispatch `recipe --run` uses for its built-in packs).

// The nine engine ids in presetio.js ENGINE_ORDER (the CLI's strict --engine set).
const LIBRARY_ENGINE_IDS = [
  'looks', 'luts', 'textTemplates', 'textPresets', 'gradeRecipes',
  'chains', 'recipes', 'templates', 'presets'
];
// The GUI's <userData> file names (the app.js persistence sections - kept in
// sync by name). Only the six creator-data engines own a file.
const LIBRARY_FILES = {
  looks: 'looks.json',
  luts: 'luts.json',
  textTemplates: 'text-templates.json',
  textPresets: 'text-presets.json',
  gradeRecipes: 'grade-recipes.json',
  chains: 'chains.json'
};
const LIBRARY_FILE_ENGINES = Object.keys(LIBRARY_FILES);
// The GUI chain applier's refused-op boundary (app.js CHAIN_UNSUPPORTED_OPS -
// mirrored here so `library --apply --engine chains` refuses the same chains
// the GUI would, with the same honesty).
const CHAIN_UNSUPPORTED_OPS = [
  'autocut', 'filler-clean', 'shorts-materialize',
  'cover-generate', 'broll-suggest'
];

function requireLooks() {
  if (!looksLib || typeof looksLib.deserializeLookLibrary !== 'function'
    || typeof looksLib.applyLooksToGroup !== 'function') {
    throw new CliError('looks module unavailable (renderer/js/looks.js)');
  }
  return looksLib;
}
function requireLut() {
  if (!lutLib || typeof lutLib.deserializeLutLibrary !== 'function'
    || typeof lutLib.composeClipColor !== 'function') {
    throw new CliError('lut manager module unavailable (renderer/js/lutmanager.js)');
  }
  return lutLib;
}
function requireTextTemplates() {
  if (!textTemplatesLib || typeof textTemplatesLib.deserializeTextTemplateLibrary !== 'function'
    || typeof textTemplatesLib.applyTextTemplatesToGroup !== 'function') {
    throw new CliError('text templates module unavailable (renderer/js/texttemplates.js)');
  }
  return textTemplatesLib;
}
function requireTextPresets() {
  if (!textPresetsLib || typeof textPresetsLib.deserializeTextPresetLibrary !== 'function'
    || typeof textPresetsLib.applyTextPresetsToGroup !== 'function') {
    throw new CliError('text presets module unavailable (renderer/js/textpresets.js)');
  }
  return textPresetsLib;
}
function requireColorWorkflow() {
  if (!colorWorkflowLib || typeof colorWorkflowLib.parseGradeRecipe !== 'function'
    || typeof colorWorkflowLib.groupGrade !== 'function') {
    throw new CliError('color workflow module unavailable (renderer/js/colorworkflow.js)');
  }
  return colorWorkflowLib;
}
function requireChain() {
  if (!chainLib || typeof chainLib.deserializeChainLibrary !== 'function'
    || typeof chainLib.chainToPatch !== 'function') {
    throw new CliError('chain module unavailable (renderer/js/chain.js)');
  }
  return chainLib;
}
function requireTemplates() {
  if (!templatesLib || typeof templatesLib.templateById !== 'function') {
    throw new CliError('templates module unavailable (renderer/js/templates.js)');
  }
  return templatesLib;
}
function requirePresetio() {
  if (!presetioLib || typeof presetioLib.buildBundleFromLibraries !== 'function'
    || typeof presetioLib.serializePresetBundle !== 'function'
    || typeof presetioLib.validatePresetBundle !== 'function') {
    throw new CliError('preset interchange module unavailable (renderer/js/presetio.js)');
  }
  return presetioLib;
}

// --library-dir / NOVACUT_LIBRARY_DIR resolution (the honest mechanism: no
// silent default, a missing/foreign dir is a usage error with a clear message).
function resolveLibraryDir(args, command) {
  let dir = null;
  if (args['library-dir'] !== undefined && args['library-dir'] !== true) {
    dir = String(args['library-dir']);
  }
  if (!dir && process.env.NOVACUT_LIBRARY_DIR) dir = process.env.NOVACUT_LIBRARY_DIR;
  if (!dir) {
    throw new CliError(`no library directory given for command "${command}": pass --library-dir <path> (or set NOVACUT_LIBRARY_DIR). The GUI keeps the library files (looks.json, luts.json, ...) in its userData directory; the headless CLI never guesses - point it at them explicitly.`);
  }
  try {
    if (!fs.statSync(dir).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new CliError(`library directory not found: ${dir}`);
  }
  return nodePath.resolve(dir);
}

// Read one library file (missing file = a loud usage error: the caller asked
// for a library that is not there - the CLI never reports a phantom empty one).
function readLibraryFile(engineId, dir) {
  const file = nodePath.join(dir, LIBRARY_FILES[engineId]);
  if (!fs.existsSync(file)) {
    throw new CliError(`library file not found: ${file} (the GUI writes it when the first entry is saved; point --library-dir at the GUI userData directory)`);
  }
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new CliError(`cannot read library file ${file}: ${e.message}`);
  }
  return { file, raw };
}

// The grade-recipes library is a GUI-owned envelope ({format,version,recipes});
// the engine serializes ONE recipe at a time (colorworkflow.js serializeGrade).
// The CLI reads it STRICTLY (the all-or-nothing library precedent): a wrong
// envelope or one unusable entry refuses the whole file - the GUI's lenient
// boot-read is a boot concern, an automation surface reports loudly.
const GRADE_RECIPE_FILE_FORMAT = 'novacut-grade-recipes';
const GRADE_RECIPE_FILE_VERSION = 1;

function loadGradeRecipeEntries(raw, file) {
  const lib = requireColorWorkflow();
  let doc;
  try {
    doc = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (e) {
    throw new CliError(`library file ${file} is not valid JSON: ${e.message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)
    || doc.format !== GRADE_RECIPE_FILE_FORMAT
    || doc.version !== GRADE_RECIPE_FILE_VERSION
    || !Array.isArray(doc.recipes)) {
    throw new CliError(`library file ${file} is not a grade-recipes library (expected {format:"${GRADE_RECIPE_FILE_FORMAT}",version:${GRADE_RECIPE_FILE_VERSION},recipes:[...]})`);
  }
  const out = [];
  for (let i = 0; i < doc.recipes.length; i++) {
    const entry = doc.recipes[i];
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id.trim()) {
      throw new CliError(`library file ${file} entry ${i} has no usable id (the CLI refuses a corrupt library, it never half-loads)`);
    }
    const parsed = lib.parseGradeRecipe(entry.recipe);
    if (!parsed.ok) {
      throw new CliError(`library file ${file} entry "${entry.id}" is an invalid grade recipe: ${parsed.warnings.join(' ')}`);
    }
    // The RAW recipe is kept (the GUI's byte-stable storage rule); apply-time
    // validation rides parseGradeRecipe again (the GUI's load+apply double).
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.id;
    out.push({ id: entry.id, name, recipe: entry.recipe });
  }
  return out;
}

// Load one file engine's library (canonical engine entries; STRICT: a corrupt
// file refuses the command - the engines' all-or-nothing deserialize precedents).
function loadLibraryEntries(engineId, dir) {
  const { file, raw } = readLibraryFile(engineId, dir);
  let entries;
  try {
    if (engineId === 'looks') entries = requireLooks().deserializeLookLibrary(raw);
    else if (engineId === 'luts') entries = requireLut().deserializeLutLibrary(raw);
    else if (engineId === 'textTemplates') entries = requireTextTemplates().deserializeTextTemplateLibrary(raw);
    else if (engineId === 'textPresets') entries = requireTextPresets().deserializeTextPresetLibrary(raw);
    else if (engineId === 'chains') {
      entries = Object.entries(requireChain().deserializeChainLibrary(raw))
        .map(([name, chain]) => ({ name, chain }));
    } else if (engineId === 'gradeRecipes') {
      entries = loadGradeRecipeEntries(raw, file);
    } else {
      throw new CliError(`engine "${engineId}" has no library file (engine-owned catalog)`);
    }
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError(`library file ${file} is invalid: ${(e && e.message) || e} (all-or-nothing: the CLI refuses a corrupt library, it never half-loads)`);
  }
  return entries;
}

// Cross-library references resolve against the OTHER library files when the
// directory is given (a look's patch.lut -> a LUT library entry, a grade
// recipe's look -> the looks library). A MISSING cross-referenced file is a
// normal state and stays silent (the engine's own lookup warnings cover the
// semantic gap - resolveLookLut/groupGrade report the unresolved reference);
// a CORRUPT one warns (noteworthy, but never blocks the primary apply).
function lenientLibraryEntries(engineId, dir, warnings) {
  if (!dir || !LIBRARY_FILES[engineId]) return null;
  const file = nodePath.join(dir, LIBRARY_FILES[engineId]);
  if (!fs.existsSync(file)) return null;
  try {
    return loadLibraryEntries(engineId, dir);
  } catch (e) {
    warnings.push(`cross-library reference: ${e.message}`);
    return null;
  }
}

// The engine-owned catalogs (templates/presets/recipes): list-time descriptors.
// templates: TEMPLATE_CATALOG entries carry build() FUNCTIONS (not data) - the
// descriptor carries the reference fields only (the presetio mirror stance).
function libraryCatalogEntries(engineId) {
  if (engineId === 'templates') {
    const lib = requireTemplates();
    return (Array.isArray(lib.TEMPLATE_CATALOG) ? lib.TEMPLATE_CATALOG : []).map(t => ({
      id: t.id, name: t.name || null, description: t.description || null, kind: t.kind || null
    }));
  }
  if (engineId === 'presets') {
    const list = presets && Array.isArray(presets.CAPTION_STYLES) ? presets.CAPTION_STYLES : [];
    return list.map(s => ({ id: s.id, label: s.label || null }));
  }
  if (engineId === 'recipes') {
    const lib = requireRecipes();
    const builtins = lib.BUILTIN_RECIPES && typeof lib.BUILTIN_RECIPES === 'object' ? lib.BUILTIN_RECIPES : {};
    return Object.keys(builtins).sort().map(id => ({ id, ...lib.recipeSummary(builtins[id]) }));
  }
  return [];
}

// --entry resolution: the engine's identity key first (chains are name-keyed,
// the rest id-keyed), then a name/label fallback. An unmatched value is a
// usage error listing what IS known (the house strict-reference convention -
// a silent empty result would hide the typo).
function findLibraryEntry(engineId, entries, ref, command) {
  const wanted = String(ref || '').trim();
  if (!wanted) throw new CliError(`empty --entry for command "${command}"`);
  const keyOf = (e) => (engineId === 'chains' ? e.name : e.id);
  const byId = entries.find(e => keyOf(e) === wanted);
  if (byId) return byId;
  const low = wanted.toLowerCase();
  const byName = entries.find(e =>
    String(e.name || '').toLowerCase() === low || String(e.label || '').toLowerCase() === low);
  if (byName) return byName;
  const known = entries.map(e => {
    const key = keyOf(e);
    return e.name && e.name !== key ? `${key} ("${e.name}")` : String(key);
  }).join(', ') || 'none';
  throw new CliError(`library entry "${wanted}" not found in engine "${engineId}" (known: ${known})`);
}

// Target clips for a clip-engine apply (the project is loaded): explicit
// --targets csv (unknown id = usage error, house strict convention; a locked
// track's clip is left untouched with a warning - the autocut policy), or
// every clip on every unlocked track (default).
function resolveApplyClipTargets(args, command) {
  const warnings = [];
  const spec = args.targets !== undefined && args.targets !== true
    ? String(args.targets).split(',').map(s => s.trim()).filter(Boolean)
    : null;
  const clips = [];
  if (spec) {
    for (const ref of spec) {
      const clip = getClipOrThrow(ref, command);
      const track = store.findClipTrack(clip.id);
      if (track && track.locked) {
        warnings.push(`clip "${clip.id}" is on locked track "${track.name}"; left untouched.`);
        continue;
      }
      if (!clips.includes(clip)) clips.push(clip);
    }
  } else {
    for (const t of store.state.project.tracks) {
      if (t.locked) {
        if (t.clips.length) warnings.push(`Track "${t.name}" is locked; its clips were left untouched.`);
        continue;
      }
      for (const c of store.clipsSorted(t)) clips.push(c);
    }
  }
  return { clips, warnings };
}

// Compose the per-clip updates ONE engine apply function shapes (no writes:
// the appliers are pure state-shaping; the CLI commits through setClipProp
// under the house mutateProject lock). Updates: { clipId, field, value }.
// `primaryEntries` is the engine's own strict library load (the entries the
// --entry was resolved from); cross-library references load leniently.
function composeLibraryUpdates(engineId, entry, clips, libraryDir, primaryEntries, warnings) {
  if (engineId === 'looks') {
    const lib = requireLooks();
    const lutLibrary = libraryDir ? lenientLibraryEntries('luts', libraryDir, warnings) : null;
    const patched = lib.applyLooksToGroup(entry.id, clips.map(c => c.color), {
      looks: primaryEntries,
      ...(lutLibrary ? { library: lutLibrary } : {}),
      warn: (m) => warnings.push(m)
    });
    return clips.map((c, i) => ({ clipId: c.id, field: 'color', value: patched[i] }));
  }
  if (engineId === 'luts') {
    const lib = requireLut();
    // The entry rides the engine's compose (entryToColorLut -> normalizeLut):
    // a pack entry maps to its pack id, a file kind to { custom: path }.
    return clips.map(c => ({
      clipId: c.id, field: 'color',
      value: lib.composeClipColor(c.color, entry, { warn: (m) => warnings.push(m) })
    }));
  }
  if (engineId === 'textTemplates') {
    const lib = requireTextTemplates();
    const patched = lib.applyTextTemplatesToGroup(entry.id, clips.map(c => c.title), {
      templates: primaryEntries,
      warn: (m) => warnings.push(m)
    });
    return clips.map((c, i) => ({ clipId: c.id, field: 'title', value: patched[i] }));
  }
  if (engineId === 'gradeRecipes') {
    const lib = requireColorWorkflow();
    const parsed = lib.parseGradeRecipe(entry.recipe);
    if (!parsed.ok) {
      throw new CliError(`grade recipe "${entry.id}" is invalid: ${parsed.warnings.join(' ')} (the engine refuses it; nothing was applied)`);
    }
    const looksLibrary = libraryDir ? lenientLibraryEntries('looks', libraryDir, warnings) : null;
    const lutLibrary = libraryDir ? lenientLibraryEntries('luts', libraryDir, warnings) : null;
    const result = lib.groupGrade(clips.map(c => c.id), parsed.grade, store.state.project, {
      ...(looksLibrary ? { looks: looksLibrary } : {}),
      ...(lutLibrary ? { library: lutLibrary } : {}),
      warn: (m) => warnings.push(m)
    });
    if (!result.updates.length) {
      throw new CliError(`grade recipe "${entry.id}" produced no updates: ${result.warnings.join(' ') || 'no usable clips'}`);
    }
    return result.updates.map(u => ({ clipId: u.clipId, field: 'color', value: u.color }));
  }
  throw new CliError(`engine "${engineId}" has no clip-state apply (see the support matrix in help)`);
}

// Op-replay execution (chains + recipes): the composed ops ride the SAME
// recipe execution path the GUI's chain applier uses - the ops wrapped in the
// recipe envelope executeRecipe consumes, runRecipeStep as the op dispatcher
// (the CLI's own contract; fail-fast, earlier steps stay applied). --dry-run
// previews against a throwaway copy; --no-save previews the same chain without
// writing the project file (the step commands save only the throwaway copy).
async function runOpReplay(projectPath, recipe, label, dryRun, noWrite = false) {
  const lib = requireRecipes();
  const preview = dryRun || noWrite;
  let target = projectPath;
  let tempCopy = null;
  if (preview) {
    tempCopy = nodePath.join(os.tmpdir(), `novacut-libapply-${process.pid}-${crypto.randomBytes(4).toString('hex')}.ncproj`);
    try {
      fs.copyFileSync(projectPath, tempCopy);
    } catch (e) {
      throw new CliError(`cannot copy project for preview: ${e.message}`);
    }
    target = tempCopy;
  }
  try {
    const outcome = await lib.executeRecipe({
      run: (op, stepArgs) => runRecipeStep(op, stepArgs, target)
    }, recipe);
    const warnings = [];
    for (const w of [...outcome.warnings, ...(store.state.lastWarnings || [])]) {
      if (!warnings.includes(w)) warnings.push(w);
    }
    if (outcome.failedStep !== null && outcome.failedStep !== undefined) {
      const fail = outcome.results[outcome.failedStep];
      const e = new CliError(
        `${label} failed at step ${outcome.failedStep + 1}/${outcome.steps} "${fail.op}": ${fail.error}`,
        fail.code || 2
      );
      const done = outcome.results.filter(r => r.ok).map((r, i) => `step ${i + 1} "${r.op}" ok`);
      e.warnings = [...warnings, ...done];
      throw e;
    }
    return { dryRun, saved: !preview, steps: outcome.steps, results: outcome.results, warnings };
  } finally {
    if (tempCopy) {
      try { fs.unlinkSync(tempCopy); } catch { /* already gone */ }
    }
  }
}

const LIBRARY_FLAGS = new Set([
  'list', 'apply', 'engine', 'entry', 'project', 'targets', 'dry-run', 'no-save', 'library-dir'
]);

async function cmdLibrary(args, command) {
  const unknown = Object.keys(args).filter(k => !LIBRARY_FLAGS.has(k));
  if (unknown.length) {
    throw new CliError(`unknown flag${unknown.length === 1 ? '' : 's'} for library: ${unknown.map(k => '--' + k).join(', ')} (expected --list, --apply, --engine, --entry, --project, --targets, --dry-run, --no-save, --library-dir)`);
  }
  const listMode = bool(args.list);
  const applyMode = bool(args.apply);
  if (listMode && applyMode) throw new CliError('library accepts only one mode: --list or --apply');
  if (!listMode && !applyMode) {
    throw new CliError('library needs --list or --apply (see help: node cli/cli.mjs help)');
  }
  const engineRaw = args.engine === undefined || args.engine === true ? '' : String(args.engine).trim();
  if (!engineRaw) {
    throw new CliError(`library needs --engine <id> (expected ${LIBRARY_ENGINE_IDS.join('|')})`);
  }
  if (!LIBRARY_ENGINE_IDS.includes(engineRaw)) {
    throw new CliError(`unknown library engine "${engineRaw}" (expected ${LIBRARY_ENGINE_IDS.join('|')})`);
  }
  if (listMode) return cmdLibraryList(engineRaw, args, command);
  return cmdLibraryApply(engineRaw, args, command);
}

function cmdLibraryList(engineId, args, command) {
  const warnings = [];
  if (LIBRARY_FILES[engineId]) {
    const dir = resolveLibraryDir(args, command);
    const entries = loadLibraryEntries(engineId, dir);
    return {
      engine: engineId,
      source: 'library-file',
      dir,
      file: nodePath.join(dir, LIBRARY_FILES[engineId]),
      entries,
      count: entries.length,
      warnings
    };
  }
  // Engine-owned catalogs (templates/presets/recipes): no library file - the
  // listing is the engine's own catalog data (source:"engine-catalog").
  const entries = libraryCatalogEntries(engineId);
  return { engine: engineId, source: 'engine-catalog', entries, count: entries.length, warnings };
}

async function cmdLibraryApply(engineId, args, command) {
  const entryRef = need(args, 'entry', command);
  const projectPath = requireProject(args, command);
  const dryRun = bool(args['dry-run']);

  // templates: REFUSE (documented: no headless project-apply semantics -
  // never fake an apply). Checked BEFORE anything else loads.
  if (engineId === 'templates') {
    throw new CliError(`library apply refuses engine "templates": templates.js entries are engine-owned placement-plan references (intro/outro/lower-third cards the GUI feeds to the insertion machinery + card image generation); there is no headless project-apply semantics for them. \`library --list --engine templates\` lists the catalog; the interchange bundle carries template entries as references only.`);
  }

  // The library directory: REQUIRED for the six file engines; optional for
  // the catalog engines (a given dir still resolves - loud on a bad one).
  const hasDirArg = args['library-dir'] !== undefined || !!process.env.NOVACUT_LIBRARY_DIR;
  let libraryDir = null;
  if (LIBRARY_FILES[engineId] || hasDirArg) libraryDir = resolveLibraryDir(args, command);

  // Load the library + resolve the entry (the engine's own loader is the
  // authority on the entry shape; corrupt files refuse loudly).
  const entries = LIBRARY_FILES[engineId]
    ? loadLibraryEntries(engineId, libraryDir)
    : libraryCatalogEntries(engineId);
  const entry = findLibraryEntry(engineId, entries, entryRef, command);

  // ---- presets: caption-style reference -> the project-level patch ----
  if (engineId === 'presets') {
    const style = presets && Array.isArray(presets.CAPTION_STYLES)
      ? presets.CAPTION_STYLES.find(s => s.id === entry.id) : null;
    if (!style) {
      throw new CliError(`caption style "${entry.id}" is not in presets.js CAPTION_STYLES (the presets engine's entries are caption-style references)`);
    }
    if (dryRun) {
      loadProject(args, command); // read-only preview path
      return {
        engine: 'presets', entry: entry.id, dryRun: true,
        wouldApply: { subtitleStylePatch: style.patch }, warnings: []
      };
    }
    return mutateProject(args, command, () => {
      store.applyCaptionStyle(style.patch, style.id);
      return {
        engine: 'presets', entry: entry.id, dryRun: false,
        subtitleStyle: { ...store.state.project.subtitleStyle }, warnings: []
      };
    });
  }

  // ---- recipes: the built-in recipe object rides executeRecipe ----
  if (engineId === 'recipes') {
    const lib = requireRecipes();
    const builtins = lib.BUILTIN_RECIPES && typeof lib.BUILTIN_RECIPES === 'object' ? lib.BUILTIN_RECIPES : {};
    const recipe = builtins[entry.id];
    if (!recipe) {
      throw new CliError(`built-in recipe "${entry.id}" not found (known: ${Object.keys(builtins).sort().join(', ') || 'none'})`);
    }
    const v = lib.validateRecipe(recipe);
    if (!v.valid) throw recipeValidationFailure(recipe, v);
    const replay = await runOpReplay(projectPath, recipe, `recipe "${entry.id}"`, dryRun, noSave(args));
    return { engine: 'recipes', entry: entry.id, ...replay };
  }

  // ---- chains: chainToPatch composes, the ops ride the recipe path ----
  if (engineId === 'chains') {
    const lib = requireChain();
    // chainToPatch validates + composes against a READ-ONLY project snapshot
    // (the engine never touches the store); the dry-run preview snapshot rides
    // the throwaway copy exactly like recipe --run.
    let target = projectPath;
    let tempCopy = null;
    if (dryRun) {
      tempCopy = nodePath.join(os.tmpdir(), `novacut-libchain-${process.pid}-${crypto.randomBytes(4).toString('hex')}.ncproj`);
      try {
        fs.copyFileSync(projectPath, tempCopy);
      } catch (e) {
        throw new CliError(`cannot copy project for preview: ${e.message}`);
      }
      target = tempCopy;
    }
    try {
      loadProject({ project: target }, command);
      const res = lib.chainToPatch(entry.chain, store.state.project, {});
      if (!res.ok) {
        throw new CliError(`chain "${entry.name}" was refused: ${res.errors.join('; ')} (nothing was applied - the chain is all-or-nothing)`);
      }
      const unsupported = [...new Set(res.patch.ops.map(o => o.op).filter(op => CHAIN_UNSUPPORTED_OPS.includes(op)))];
      if (unsupported.length) {
        throw new CliError(`chain "${entry.name}" carries op(s) the applier refuses (${unsupported.join(', ')}) - the whole chain is refused (the GUI chain applier's CHAIN_UNSUPPORTED_OPS boundary: those ops own their own history/pipeline contracts)`);
      }
      if (dryRun) {
        return {
          engine: 'chains', entry: entry.name, dryRun: true,
          wouldApply: { ops: res.patch.ops.length, plan: res.patch.plan },
          warnings: res.warnings
        };
      }
      const recipe = {
        format: requireRecipes().RECIPE_FORMAT,
        version: requireRecipes().RECIPE_VERSION,
        name: entry.name,
        steps: res.patch.ops.map(o => ({ op: o.op, args: o.args }))
      };
      const replay = await runOpReplay(projectPath, recipe, `chain "${entry.name}"`, false, noSave(args));
      return { engine: 'chains', entry: entry.name, ops: res.patch.ops.length, ...replay };
    } finally {
      if (tempCopy) {
        try { fs.unlinkSync(tempCopy); } catch { /* already gone */ }
      }
    }
  }

  // ---- textPresets: the GUI's target split (title-side rides clips, the
  // subtitleStyle surface rides cues - app.js tpApplyNow) ----
  if (engineId === 'textPresets') {
    const lib = requireTextPresets();
    const presetsLibrary = entries; // the strict primary load above
    const runPresets = () => {
      const warnings = [];
      const { clips, warnings: targetWarnings } = resolveApplyClipTargets(args, command);
      warnings.push(...targetWarnings);
      const cues = store.state.project.subtitles || [];
      const patches = lib.presetToPatches(entry.id, {
        presets: presetsLibrary,
        frame: { width: store.state.project.width, height: store.state.project.height },
        warn: (m) => warnings.push(m)
      });
      if (!patches) {
        throw new CliError(`text preset "${entry.id}" could not be resolved (the engine returned no patches)`);
      }
      const titleSide = patches.title !== undefined;
      const cueSide = patches.subtitleStyle !== undefined;
      if (!titleSide && !cueSide) {
        throw new CliError(`text preset "${entry.id}" carries no title or subtitleStyle surface - nothing to apply (layout/effects/animation ride GUI-side render wiring; the CLI applies the two project-state surfaces)`);
      }
      if (titleSide && !clips.length) {
        throw new CliError(`no target clips for text preset "${entry.id}"${args.targets !== undefined ? '' : ' (the project has no clips on unlocked tracks; pass --targets <clipId,...> or add clips first)'}`);
      }
      if (cueSide && !cues.length) {
        if (titleSide) {
          warnings.push('the project has no caption cues; the subtitleStyle surface had no targets (title-side surfaces applied).');
        } else {
          throw new CliError(`text preset "${entry.id}" needs targets: the project has no caption cues for its subtitleStyle surface (add cues first)`);
        }
      }
      const result = lib.applyTextPresetsToGroup(entry.id, {
        ...(titleSide && clips.length ? { clips } : {}),
        ...(cueSide && cues.length ? { cues } : {})
      }, {
        presets: presetsLibrary,
        frame: { width: store.state.project.width, height: store.state.project.height },
        warn: (m) => warnings.push(m)
      });
      if (dryRun) {
        return {
          engine: 'textPresets', entry: entry.id, dryRun: true,
          wouldApply: {
            clips: result.counts.clips, cues: result.counts.cues,
            titleSurfaces: result.titleStates.length,
            cueStylePatches: result.cues.filter(d => d.stylePatch).length
          },
          warnings
        };
      }
      result.titleStates.forEach((state, i) => {
        store.setClipProp(clips[i].id, 'title', state);
      });
      let cuePatches = 0;
      for (const desc of result.cues) {
        const cue = cues[desc.index];
        if (cue && desc.stylePatch && Object.keys(desc.stylePatch).length) {
          store.updateSubtitleCue(cue.id, { stylePatch: desc.stylePatch });
          cuePatches++;
        }
      }
      return {
        engine: 'textPresets', entry: entry.id, dryRun: false,
        applied: { clips: result.counts.clips, cues: result.counts.cues, cueStylePatches: cuePatches },
        warnings
      };
    };
    if (dryRun) {
      loadProject(args, command); // read-only preview path
      return runPresets();
    }
    return mutateProject(args, command, runPresets);
  }

  // ---- looks / luts / textTemplates / gradeRecipes: the engine's group-apply
  // shapes the patched states; the CLI commits them through setClipProp under
  // the house mutateProject lock (one atomic, serialized save). ----
  const runClips = () => {
    const { clips, warnings } = resolveApplyClipTargets(args, command);
    if (!clips.length) {
      throw new CliError(`no target clips for engine "${engineId}"${args.targets !== undefined ? '' : ' (the project has no clips on unlocked tracks; pass --targets <clipId,...> or add clips first)'}`);
    }
    const updates = composeLibraryUpdates(engineId, entry, clips, libraryDir, entries, warnings);
    if (dryRun) {
      return {
        engine: engineId, entry: entry.id, dryRun: true,
        wouldApply: { clips: updates.length }, warnings
      };
    }
    for (const u of updates) {
      if (!store.setClipProp(u.clipId, u.field, u.value)) {
        throw new CliError(`store rejected ${u.field}=${JSON.stringify(u.value).slice(0, 80)} for clip ${u.clipId}`);
      }
    }
    return {
      engine: engineId, entry: entry.id, dryRun: false,
      applied: { clips: updates.length },
      warnings
    };
  };
  if (dryRun) {
    loadProject(args, command); // read-only preview path
    return runClips();
  }
  return mutateProject(args, command, runClips);
}

// ---------- bundle surface (bundle) - Sprint 93-C, task-158 ----------
// The interchange commands ride renderer/js/presetio.js (S97-A): the bundle
// format (versioned JSON, honest manifest), the per-entry validation through
// each engine's own normalizer, the accept/reject REPORT (never silent drops)
// and the no-local-paths rule (a shareable bundle never carries machine-specific
// paths). File I/O is the CLI's job (the engine is text-in/text-out - the house
// split); every write is atomic (the atomicWrite tmp+rename discipline).
//
//   bundle --export --library-dir D --out B [--engines csv] [--creator label]
//     assembles the creator-data libraries from D into one bundle file:
//     buildBundleFromLibraries validates every entry on the way out (a refused
//     entry - e.g. a custom .cube path - rides the report with its reason, the
//     bundle carries the accepted entries only). A missing library file is
//     SKIPPED WITH A WARNING (aggregating interchange: a creator may have only
//     some libraries); a corrupt file is a loud exit-2 refusal.
//
//   bundle --import --in B --library-dir D [--apply]
//     reads the bundle file and runs validatePresetBundle (the never-throws
//     report class: { ok, errors, warnings, accepted, rejected }). DEFAULT mode
//     is the REPORT (nothing is written - the S98-B "preview of what will land"
//     stance); --apply LANDS the accepted entries into the library files:
//     all-or-nothing per engine (existing identities are skipped + reported -
//     re-imports never overwrite; every serialization is pre-computed BEFORE
//     the first write, so any refusal aborts with nothing written). Engine-
//     owned catalog engines (templates/presets/recipes) carry reference entries
//     with no library file to land into - they ride data.notLanded with a
//     precise reason, never silently dropped.

const BUNDLE_FLAGS = new Set(['export', 'import', 'library-dir', 'out', 'in', 'engines', 'creator', 'apply']);

async function cmdBundle(args, command) {
  const unknown = Object.keys(args).filter(k => !BUNDLE_FLAGS.has(k));
  if (unknown.length) {
    throw new CliError(`unknown flag${unknown.length === 1 ? '' : 's'} for bundle: ${unknown.map(k => '--' + k).join(', ')} (expected --export, --import, --library-dir, --out, --in, --engines, --creator, --apply)`);
  }
  const exportMode = bool(args.export);
  const importMode = bool(args.import);
  if (exportMode && importMode) throw new CliError('bundle accepts only one mode: --export or --import');
  if (!exportMode && !importMode) {
    throw new CliError('bundle needs --export or --import (see help: node cli/cli.mjs help)');
  }
  return exportMode ? cmdBundleExport(args, command) : cmdBundleImport(args, command);
}

function cmdBundleExport(args, command) {
  const lib = requirePresetio();
  const outPath = need(args, 'out', command);
  const dir = resolveLibraryDir(args, command);
  // Engines: default = the six creator-data engines; --engines restricts.
  let engines = LIBRARY_FILE_ENGINES.slice();
  if (args.engines !== undefined && args.engines !== true) {
    engines = String(args.engines).split(',').map(s => s.trim()).filter(Boolean);
    if (!engines.length) throw new CliError('--engines contained no usable engine ids');
    for (const e of engines) {
      if (!LIBRARY_ENGINE_IDS.includes(e)) {
        throw new CliError(`unknown engine "${e}" (expected ${LIBRARY_ENGINE_IDS.join('|')})`);
      }
      if (!LIBRARY_FILES[e]) {
        throw new CliError(`engine "${e}" is an engine-owned catalog (no library file): bundles carry creator library data only. The interchange format accepts their reference entries on IMPORT from other producers - this CLI exports the six file engines: ${LIBRARY_FILE_ENGINES.join(', ')}.`);
      }
    }
  }
  const libs = {};
  const warnings = [];
  for (const e of engines) {
    const file = nodePath.join(dir, LIBRARY_FILES[e]);
    if (!fs.existsSync(file)) {
      warnings.push(`engine "${e}": library file not found (${file}) - skipped (the engine contributes no entries)`);
      continue;
    }
    libs[e] = loadLibraryEntries(e, dir); // a corrupt file refuses loudly (exit 2)
  }
  if (!Object.keys(libs).length) {
    throw new CliError(`no library files found in ${dir} for engines ${engines.join(', ')} - nothing to export (the GUI writes the library files when the first entry is saved)`);
  }
  const opts = {};
  if (args.creator !== undefined && args.creator !== true) opts.manifest = { creator: String(args.creator) };
  const built = lib.buildBundleFromLibraries(libs, opts);
  let text;
  try {
    text = lib.serializePresetBundle(built.bundle);
  } catch (e) {
    throw new CliError(`bundle serialization failed: ${(e && e.message) || e} (all-or-nothing: nothing was written)`);
  }
  atomicWrite(outPath, text, 'bundle file');
  return {
    out: outPath,
    libraryDir: dir,
    engines: built.bundle.manifest.engines,
    manifest: built.bundle.manifest,
    report: {
      ok: built.ok,
      accepted: built.report.accepted.length,
      rejected: built.report.rejected,
      warnings: [...built.report.warnings, ...warnings]
    }
  };
}

function cmdBundleImport(args, command) {
  const lib = requirePresetio();
  const inPath = need(args, 'in', command);
  if (!fs.existsSync(inPath)) throw new CliError(`bundle file not found: ${inPath}`);
  let raw;
  try {
    raw = fs.readFileSync(inPath, 'utf8');
  } catch (e) {
    throw new CliError(`cannot read bundle file ${inPath}: ${e.message}`);
  }
  // The never-throws report class: structural breakage + per-entry problems
  // with reasons. The report IS the default deliverable (nothing is written).
  const report = lib.validatePresetBundle(raw);
  const data = {
    in: inPath,
    dryRun: !bool(args.apply),
    report: {
      ok: report.ok,
      errors: report.errors,
      warnings: report.warnings,
      accepted: report.accepted,
      rejected: report.rejected
    }
  };
  if (report.errors.length) {
    // Structural breakage: the recipe --check STRICT precedent - exit 2 with
    // every error listed (they ride the error response's warnings array).
    const e = new CliError(`bundle ${inPath} is invalid: ${report.errors[0]}${report.errors.length > 1 ? ` (+${report.errors.length - 1} more)` : ''}`);
    e.warnings = [...report.errors, ...report.warnings];
    throw e;
  }
  if (!bool(args.apply)) return data; // preview mode: the report is the deliverable

  // ---- land the accepted entries (all-or-nothing per engine) ----
  const dir = resolveLibraryDir(args, command);
  const byEngine = {};
  for (const a of report.accepted) {
    (byEngine[a.engineId] = byEngine[a.engineId] || []).push(a);
  }
  const notLanded = [];
  const landed = {};
  const planned = []; // { engineId, file, text } - ALL pre-computed before any write
  for (const engineId of LIBRARY_FILE_ENGINES.filter(e => byEngine[e])) {
    const file = nodePath.join(dir, LIBRARY_FILES[engineId]);
    // Merge into the existing library (strict read: a corrupt existing file
    // refuses loudly - the CLI never overwrites a library it cannot read).
    const existing = fs.existsSync(file) ? loadLibraryEntries(engineId, dir) : [];
    const identityOf = (e) => (engineId === 'chains' ? e.name : e.id);
    const merged = existing.slice();
    const skipped = [];
    let added = 0;
    for (const a of byEngine[engineId]) {
      const id = identityOf(a.entry);
      if (merged.some(m => identityOf(m) === id)) {
        skipped.push({ id, reason: 'already present in the library; skipped (re-imports never overwrite)' });
        continue;
      }
      merged.push(a.entry);
      added++;
    }
    // gradeRecipes entries from a bundle are { id, recipe } (the presetio
    // canonical shape); the GUI envelope carries { id, name, recipe } - name
    // falls back to the id (the GUI's loadGradeRecipes rule).
    const rows = engineId === 'gradeRecipes'
      ? merged.map(e => ({ id: e.id, name: typeof e.name === 'string' && e.name.trim() ? e.name.trim() : e.id, recipe: e.recipe }))
      : merged;
    let text;
    try {
      if (engineId === 'looks') text = requireLooks().serializeLookLibrary(rows);
      else if (engineId === 'luts') text = requireLut().serializeLutLibrary(rows);
      else if (engineId === 'textTemplates') text = requireTextTemplates().serializeTextTemplateLibrary(rows);
      else if (engineId === 'textPresets') text = requireTextPresets().serializeTextPresetLibrary(rows);
      else if (engineId === 'chains') {
        text = requireChain().serializeChainLibrary(Object.fromEntries(rows.map(e => [e.name, e.chain])));
      } else if (engineId === 'gradeRecipes') {
        text = JSON.stringify({ format: GRADE_RECIPE_FILE_FORMAT, version: GRADE_RECIPE_FILE_VERSION, recipes: rows });
      }
    } catch (e2) {
      throw new CliError(`bundle import: library "${engineId}" could not be serialized: ${(e2 && e2.message) || e2} (all-or-nothing: nothing was written)`);
    }
    planned.push({ engineId, file, text });
    landed[engineId] = { file, added, skipped };
  }
  // Engine-owned catalog engines: reference entries with no library file to
  // land into - reported, never silently dropped.
  for (const engineId of Object.keys(byEngine)) {
    if (!LIBRARY_FILES[engineId]) {
      notLanded.push({
        engineId,
        count: byEngine[engineId].length,
        reason: 'engine-owned catalog engine: the entry is a catalog reference (templates.js catalog / presets.js caption styles / recipes.js built-ins) - the CLI has no library file to land it into; nothing was written for it'
      });
    }
  }
  // Commit: every serialization was pre-computed above - any refusal aborted
  // BEFORE the first write (all-or-nothing across engines).
  for (const p of planned) atomicWrite(p.file, p.text, 'library file');
  data.libraryDir = dir;
  data.landed = landed;
  data.notLanded = notLanded;
  return data;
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
    case 'transcript-import': return cmdTranscriptImport(args, command);
    case 'transcript-clean': return cmdTranscriptClean(args, command);
    case 'transcript-search': return cmdTranscriptSearch(args, command);
    case 'feedback-import': return cmdFeedbackImport(args, command);
    case 'export': return cmdExport(args, command);
    case 'frame': return cmdFrame(args, command);
    case 'preset': return cmdPreset(args, command);
    case 'marker': return cmdMarker(args, command);
    case 'brand': return cmdBrand(args, command);
    case 'mix': return cmdMix(args, command);
    case 'beats': return cmdBeats(args, command);
    case 'montage': return cmdMontage(args, command);
    case 'silence': return cmdSilence(args, command);
    case 'autocut': return cmdAutocut(args, command);
    case 'scenes': return cmdScenes(args, command);
    case 'sfx': return cmdSfx(args, command);
    case 'tts': return cmdTts(args, command);
    case 'shorts': return cmdShorts(args, command);
    case 'recipe': return cmdRecipe(args, command);
    case 'covers': return cmdCovers(args, command);
    case 'chapters': return cmdChapters(args, command);
    case 'audio-for-asr': return cmdAudioForAsr(args, command);
    case 'library': return cmdLibrary(args, command);
    case 'bundle': return cmdBundle(args, command);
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
