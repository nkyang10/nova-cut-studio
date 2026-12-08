// tests/helpers.mjs - shared fixtures for the NovaCut test suite.
import nodePath from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROOT = nodePath.resolve(nodePath.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
export const CORE = pathToFileURL(nodePath.join(ROOT, 'renderer', 'js') + nodePath.sep).href;
export const MEDIA = nodePath.join(ROOT, 'testmedia').replace(/\\/g, '/');
export const FFMPEG = nodePath.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
export const FFPROBE = nodePath.join(ROOT, 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe');
export const CLI = nodePath.join(ROOT, 'cli', 'cli.mjs');

export const core = (name) => import(CORE + name + '.js');

export const media = (id, name, kind, duration, extra = {}) => ({
  id, path: `${MEDIA}/${name}`, name, kind, duration,
  width: kind === 'audio' ? 0 : 1920, height: kind === 'audio' ? 0 : 1080,
  fps: 30, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', thumbUrl: null, ...extra,
});

export const clip = (id, mediaId, start, duration, extra = {}) => ({
  id, mediaId, start, inPoint: 0, duration, speed: 1, volume: 1, opacity: 1, muted: false,
  transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
  title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null, ...extra,
});

export const track = (id, kind, clips, extra = {}) => ({
  id, kind, name: id, height: kind === 'video' ? 64 : 48,
  muted: false, locked: false, visible: true, clips, ...extra,
});

export const project = (tracks, mediaList, extra = {}) => ({
  name: 'test', width: 1920, height: 1080, fps: 30, tracks, media: mediaList,
  subtitles: [], subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true }, ...extra,
});

export const settings = (extra = {}) => ({ width: 640, height: 360, fps: 30, quality: 'low', format: 'mp4', ...extra });
