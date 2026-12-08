#!/usr/bin/env node
// cli.mjs - headless automation CLI for NovaCut Studio.
// Usage: node cli/cli.mjs <command> [--key value ...]
// Prints exactly one JSON object on stdout: {ok, command, data} | {ok:false, command, error, warnings}.
// Progress lines go to stderr as JSON: {type:'progress', command, pct, seconds}.
// Exit codes: 0 = ok, 2 = usage/validation, 3 = external tool (ffmpeg/ffprobe) failure.

import fs from 'node:fs';
import nodePath from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

// ---------- core module resolution (dev + packaged) ----------
// NOVACUT_CORE (set by the packaged app) is an absolute dir; otherwise resolve
// relative to this file. Both must become file:// URLs for dynamic import on Windows.
const coreDirRaw = process.env.NOVACUT_CORE
  || fileURLToPath(new URL('../renderer/js/', import.meta.url));
const CORE = nodePath.resolve(coreDirRaw).replace(/\\/g, '/') + '/';
const store = await import(pathToFileURL(CORE + 'store.js').href);
const exporter = await import(pathToFileURL(CORE + 'exporter.js').href);
const subtitles = await import(pathToFileURL(CORE + 'subtitles.js').href);

// ---------- ffmpeg / ffprobe binaries ----------
const req = createRequire(import.meta.url);
const FFMPEG = process.env.NOVACUT_FFMPEG || req('ffmpeg-static');
const FFPROBE = process.env.NOVACUT_FFPROBE || req('ffprobe-static').path;

// ---------- constants ----------
const COMMANDS = [
  'help', 'new', 'status', 'validate', 'import', 'add', 'split', 'trim', 'move',
  'props', 'transition', 'delete', 'subtitle-import', 'subtitle-add',
  'subtitle-list', 'export', 'frame'
];
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tiff', '.tif']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.wma', '.opus']);
const FORMATS = ['mp4', 'mov', 'webm', 'mp3', 'wav'];
const QUALITIES = ['high', 'medium', 'low'];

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
    const key = tok.slice(2);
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
  const n = Number(v);
  if (!isFinite(n)) throw new CliError(`invalid number for ${label}: ${v}`);
  return n;
}

function bool(v) {
  if (v === true || v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  throw new CliError(`invalid boolean (expected true|false): ${v}`);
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

function loadProject(args, command) {
  const p = requireProject(args, command);
  store.deserialize(fs.readFileSync(p, 'utf8'));
  store.state.currentFile = p;
  return p;
}

function saveProject(projectPath, args) {
  if (!args['no-save']) fs.writeFileSync(projectPath, store.serialize());
}

function getClipOrThrow(clipId, command) {
  if (!clipId || clipId === true) throw new CliError(`missing --clip for command "${command}"`);
  const clip = store.getClip(clipId);
  if (!clip) throw new CliError(`clip not found: ${clipId}`);
  return clip;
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
      if (!isFinite(duration) || duration <= 0) duration = kind === 'image' ? 5 : 0;
      let fps = 30;
      if (vStream && vStream.avg_frame_rate) {
        const parts = String(vStream.avg_frame_rate).split('/').map(Number);
        if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) fps = parts[0] / parts[1];
      }
      resolve({
        path: p,
        name: baseName(p),
        kind,
        duration: Math.round(duration * 1000) / 1000,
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
          if (isFinite(sec) && total > 0) {
            const pct = Math.min(100, (sec / total) * 100);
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

// ---------- track / media resolution for `add` ----------
function pickTrack(args, media, command) {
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
      'node cli/cli.mjs export --project project.ncproj --out out.mp4 --quality high'
    ],
    notes: [
      'Every modifying command saves the project unless --no-save is passed.',
      'Exit codes: 0 = ok, 2 = usage/validation error, 3 = ffmpeg/ffprobe failure.',
      'Set NOVACUT_CORE, NOVACUT_FFMPEG, NOVACUT_FFPROBE to override module/binary locations.'
    ]
  };
}

async function cmdNew(args, command) {
  const outPath = need(args, 'out', command);
  store.newProject();
  fs.mkdirSync(nodePath.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, store.serialize());
  return { out: outPath, name: store.state.project.name };
}

function cmdStatus(args, command) {
  loadProject(args, command);
  const p = store.state.project;
  return {
    name: p.name,
    width: p.width,
    height: p.height,
    fps: p.fps,
    duration: store.timelineDuration(),
    tracks: p.tracks.map(t => ({
      id: t.id, kind: t.kind, name: t.name, muted: !!t.muted, locked: !!t.locked,
      clips: t.clips.map(c => ({
        id: c.id, media: c.mediaId, start: c.start, duration: c.duration,
        speed: c.speed, muted: !!c.muted, transition: c.transition || null
      }))
    })),
    media: p.media.map(m => ({ id: m.id, name: m.name, kind: m.kind, duration: m.duration })),
    subtitleCount: (p.subtitles || []).length
  };
}

function cmdValidate(args, command) {
  loadProject(args, command);
  const p = store.state.project;
  const warnings = [];
  for (const t of p.tracks) {
    const clips = store.clipsSorted(t);
    for (let i = 0; i < clips.length - 1; i++) {
      const a = clips[i], b = clips[i + 1];
      const overlap = store.clipEnd(a) - b.start;
      if (overlap > 0.05 && !a.transition) {
        warnings.push(`Track "${t.name}": clips ${a.id} and ${b.id} overlap by ${overlap.toFixed(2)}s without a transition.`);
      }
    }
    for (const c of clips) {
      const media = store.getMedia(c.mediaId);
      if (!media) {
        warnings.push(`Clip ${c.id} references missing media ${c.mediaId}.`);
      } else if (c.inPoint + c.duration * c.speed > media.duration + 0.05) {
        warnings.push(`Clip ${c.id} ("${media.name}") extends beyond media duration (${media.duration}s).`);
      }
    }
  }
  for (const m of p.media) {
    if (!fs.existsSync(m.path)) warnings.push(`Media file missing on disk: ${m.path}`);
  }
  for (const cue of p.subtitles || []) {
    if (!(cue.end > cue.start)) warnings.push(`Subtitle cue ${cue.id} has an inverted range (${cue.start} -> ${cue.end}).`);
  }
  return { warnings };
}

async function cmdImport(args, command) {
  const projectPath = loadProject(args, command);
  const filesArg = need(args, 'files', command);
  const files = String(filesArg).split(',').map(s => s.trim()).filter(Boolean);
  if (!files.length) throw new CliError('--files contained no usable paths');
  const added = [], skipped = [];
  const existing = new Set(store.state.project.media.map(m => normPath(m.path)));
  for (const f of files) {
    if (!fs.existsSync(f)) {
      skipped.push({ file: f, reason: 'file not found' });
      continue;
    }
    if (existing.has(normPath(f))) {
      skipped.push({ file: f, reason: 'already imported' });
      continue;
    }
    try {
      const info = await probeMedia(f);
      const m = store.addMediaInfo(info);
      existing.add(normPath(f));
      added.push({ id: m.id, name: m.name, kind: m.kind, duration: m.duration });
    } catch (e) {
      skipped.push({ file: f, reason: e.message });
    }
  }
  saveProject(projectPath, args);
  return { added, skipped };
}

function cmdAdd(args, command) {
  const projectPath = loadProject(args, command);
  const ref = need(args, 'media', command);
  const at = Math.max(0, num(need(args, 'at', command), '--at'));
  const media = store.state.project.media.find(m => m.name === ref) || store.getMedia(ref);
  if (!media) throw new CliError(`media not found (by name or id): ${ref}`);
  const track = pickTrack(args, media, command);
  if (!track) throw new CliError(`no suitable track for --track ${args.track || 'first'}`);
  if (!store.compatible(track, media)) {
    throw new CliError(`media "${media.name}" (${media.kind}) is not compatible with track "${track.name}" (${track.kind})`);
  }
  const clip = store.addClipToTrack(track.id, media.id, at);
  if (!clip) throw new CliError(`failed to add clip to track "${track.name}"`);
  saveProject(projectPath, args);
  return { clipId: clip.id, start: clip.start, trackName: track.name };
}

function cmdSplit(args, command) {
  const projectPath = loadProject(args, command);
  const clip = getClipOrThrow(need(args, 'clip', command), command);
  const at = num(need(args, 'at', command), '--at');
  const b = store.splitClipAt(clip, at);
  if (!b) throw new CliError(`split point ${at}s is not strictly inside clip ${clip.id} (${clip.start}..${store.clipEnd(clip)})`);
  saveProject(projectPath, args);
  return { newClipId: b.id };
}

function cmdTrim(args, command) {
  const projectPath = loadProject(args, command);
  const clip = getClipOrThrow(need(args, 'clip', command), command);
  const start = Math.max(0, num(need(args, 'start', command), '--start'));
  const end = num(need(args, 'end', command), '--end');
  const dur = Math.max(0, end - start);
  if (dur < 0.1) throw new CliError(`trimmed duration would be ${dur}s (minimum 0.1s)`);
  store.moveClip(clip.id, start);
  store.setClipDuration(clip.id, dur);
  saveProject(projectPath, args);
  const after = store.getClip(clip.id);
  return { clipId: clip.id, start: after.start, duration: after.duration };
}

function cmdMove(args, command) {
  const projectPath = loadProject(args, command);
  const clip = getClipOrThrow(need(args, 'clip', command), command);
  const to = Math.max(0, num(need(args, 'to', command), '--to'));
  const trackId = args.track && args.track !== true ? args.track : null;
  store.moveClip(clip.id, to, trackId);
  saveProject(projectPath, args);
  const after = store.getClip(clip.id);
  const track = store.findClipTrack(clip.id);
  return { clipId: clip.id, start: after.start, trackId: track ? track.id : null };
}

function cmdProps(args, command) {
  const projectPath = loadProject(args, command);
  const clipId = need(args, 'clip', command);
  getClipOrThrow(clipId, command);
  let applied = 0;
  if (args.speed !== undefined) { store.setClipProp(clipId, 'speed', num(args.speed, '--speed')); applied++; }
  if (args.volume !== undefined) { store.setClipProp(clipId, 'volume', num(args.volume, '--volume')); applied++; }
  if (args.opacity !== undefined) { store.setClipProp(clipId, 'opacity', num(args.opacity, '--opacity')); applied++; }
  if (args.muted !== undefined) { store.setClipProp(clipId, 'muted', bool(args.muted)); applied++; }
  if (args['fade-in'] !== undefined) { store.setClipProp(clipId, 'fadeIn', num(args['fade-in'], '--fade-in')); applied++; }
  if (args['fade-out'] !== undefined) { store.setClipProp(clipId, 'fadeOut', num(args['fade-out'], '--fade-out')); applied++; }
  if (args.scale !== undefined) { store.setClipProp(clipId, 'transform.scale', num(args.scale, '--scale')); applied++; }
  if (args.rotation !== undefined) { store.setClipProp(clipId, 'transform.rotation', num(args.rotation, '--rotation')); applied++; }
  if (args.x !== undefined) { store.setClipProp(clipId, 'transform.x', num(args.x, '--x')); applied++; }
  if (args.y !== undefined) { store.setClipProp(clipId, 'transform.y', num(args.y, '--y')); applied++; }
  const titlePatch = {};
  if (args.title !== undefined && args.title !== true) { titlePatch.text = String(args.title); applied++; }
  if (args['title-on'] !== undefined) { titlePatch.on = bool(args['title-on']); applied++; }
  if (args['title-size'] !== undefined) { titlePatch.size = num(args['title-size'], '--title-size'); applied++; }
  if (Object.keys(titlePatch).length) { store.setClipProp(clipId, 'title', titlePatch); }
  if (!applied) throw new CliError('no clip properties given (see help for --speed, --volume, ...)');
  saveProject(projectPath, args);
  const clip = store.getClip(clipId);
  return {
    clipId,
    speed: clip.speed, volume: clip.volume, opacity: clip.opacity, muted: clip.muted,
    fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, transform: clip.transform, title: clip.title
  };
}

function cmdTransition(args, command) {
  const projectPath = loadProject(args, command);
  const clipId = need(args, 'clip', command);
  getClipOrThrow(clipId, command);
  const type = args.type && args.type !== true ? String(args.type) : null;
  if (!type) throw new CliError('missing --type for transition');
  const patch = { type };
  if (args.duration !== undefined && args.duration !== true) {
    patch.duration = Math.max(store.MIN_TRANSITION, num(args.duration, '--duration'));
  }
  store.setTransition(clipId, patch);
  saveProject(projectPath, args);
  return { clipId, transition: store.getClip(clipId).transition };
}

function cmdDelete(args, command) {
  const projectPath = loadProject(args, command);
  const clipId = need(args, 'clip', command);
  getClipOrThrow(clipId, command);
  store.selectClip(clipId);
  store.deleteSelection();
  saveProject(projectPath, args);
  return { deleted: clipId };
}

function cmdSubtitleImport(args, command) {
  const projectPath = loadProject(args, command);
  const file = need(args, 'file', command);
  if (!fs.existsSync(file)) throw new CliError(`subtitle file not found: ${file}`);
  const raw = fs.readFileSync(file, 'utf8');
  // subtitles.js tsToSec cannot parse SRT comma-milliseconds ("HH:MM:SS,mmm");
  // normalize commas to dots on timestamp lines only (text lines untouched).
  const text = raw.split('\n').map(line =>
    line.includes('-->') ? line.replace(/(\d),(\d{3})/g, '$1.$2') : line
  ).join('\n');
  const parsed = subtitles.parseSubtitles(text, extOf(file));
  const cues = parsed.filter(c => isFinite(c.start) && isFinite(c.end));
  store.importSubtitleCues(cues);
  saveProject(projectPath, args);
  return {
    file, imported: cues.length,
    skipped: parsed.length - cues.length,
    subtitleCount: store.state.project.subtitles.length
  };
}

function cmdSubtitleAdd(args, command) {
  const projectPath = loadProject(args, command);
  const start = num(need(args, 'start', command), '--start');
  const end = num(need(args, 'end', command), '--end');
  const text = args.text !== undefined && args.text !== true ? String(args.text) : '';
  if (!text) throw new CliError('missing --text');
  if (end <= start) throw new CliError(`subtitle end (${end}) must be after start (${start})`);
  store.addSubtitleCue({ start, end, text });
  saveProject(projectPath, args);
  return { subtitleCount: store.state.project.subtitles.length };
}

function cmdSubtitleList(args, command) {
  loadProject(args, command);
  const cues = (store.state.project.subtitles || []).map(c => ({ id: c.id, start: c.start, end: c.end, text: c.text }));
  return { cues };
}

async function cmdExport(args, command) {
  const projectPath = loadProject(args, command);
  const outPath = need(args, 'out', command);
  const format = args.format && args.format !== true ? String(args.format) : 'mp4';
  if (!FORMATS.includes(format)) throw new CliError(`invalid --format "${format}" (expected ${FORMATS.join('|')})`);
  const quality = args.quality && args.quality !== true ? String(args.quality) : 'medium';
  if (!QUALITIES.includes(quality)) throw new CliError(`invalid --quality "${quality}" (expected ${QUALITIES.join('|')})`);
  const proj = store.state.project;
  const settings = {
    width: args.width !== undefined && args.width !== true ? Math.round(num(args.width, '--width')) : (proj.width || 1920),
    height: args.height !== undefined && args.height !== true ? Math.round(num(args.height, '--height')) : (proj.height || 1080),
    fps: args.fps !== undefined && args.fps !== true ? num(args.fps, '--fps') : (proj.fps || 30),
    quality,
    format
  };
  const { args: fullArgs, total } = exporter.buildExportArgs(proj, settings, outPath);
  const dir = nodePath.dirname(outPath);
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const { code, stderr } = await runFfmpeg(fullArgs, total, command);
  if (code !== 0) {
    const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500);
    throw new CliError(`ffmpeg export failed (exit ${code})${tail ? ': ' + tail : ''}`, 3);
  }
  return { out: outPath, seconds: total, exitCode: 0 };
}

async function cmdFrame(args, command) {
  const projectPath = loadProject(args, command);
  const at = Math.max(0, num(need(args, 'at', command), '--at'));
  const pngPath = need(args, 'out', command);
  const proj = store.state.project;
  const settings = {
    width: args.width !== undefined && args.width !== true ? Math.round(num(args.width, '--width')) : (proj.width || 1920),
    height: args.height !== undefined && args.height !== true ? Math.round(num(args.height, '--height')) : (proj.height || 1080),
    fps: args.fps !== undefined && args.fps !== true ? num(args.fps, '--fps') : (proj.fps || 30),
    quality: args.quality && args.quality !== true ? String(args.quality) : 'medium',
    format: 'mp4',
    videoOnly: true
  };
  const { args: baseArgs, total } = exporter.buildExportArgs(proj, settings, pngPath);
  // buildExportArgs appends the output path last; replace it with the frame args.
  const fullArgs = baseArgs.slice(0, -1);
  fullArgs.push('-ss', String(at), '-frames:v', '1', pngPath);
  const dir = nodePath.dirname(pngPath);
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const { code, stderr } = await runFfmpeg(fullArgs, total, command);
  if (code !== 0) {
    const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500);
    throw new CliError(`ffmpeg frame capture failed (exit ${code})${tail ? ': ' + tail : ''}`, 3);
  }
  if (!fs.existsSync(pngPath)) {
    throw new CliError(`ffmpeg exited 0 but produced no PNG at ${pngPath}`, 3);
  }
  return { png: pngPath };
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