// export-smoke.mjs - build real filter graphs with the new creator features and
// run them through ffmpeg so graph errors surface before the GUI is touched.
//
//   node tools/export-smoke.mjs            # runs every scenario
//   node tools/export-smoke.mjs blur       # only scenarios whose name matches
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const CORE = pathToFileURL(nodePath.join(ROOT, 'renderer', 'js') + nodePath.sep).href;
const FFMPEG = nodePath.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
const MEDIA = nodePath.join(ROOT, 'testmedia').replace(/\\/g, '/');
const OUT = nodePath.join(ROOT, 'tools', 'export-test');
fs.mkdirSync(OUT, { recursive: true });

const E = await import(CORE + 'exporter.js');

const media = (id, name, kind, duration, extra = {}) => ({
  id, path: `${MEDIA}/${name}`, name, kind, duration,
  width: kind === 'audio' ? 0 : 1920, height: kind === 'audio' ? 0 : 1080,
  fps: 30, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', thumbUrl: null, ...extra
});
const clip = (id, mediaId, start, duration, extra = {}) => ({
  id, mediaId, start, inPoint: 0, duration, speed: 1, volume: 1, opacity: 1, muted: false,
  fit: 'contain', transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
  title: {
    on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
    animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded'
  },
  transition: null, ...extra
});
const track = (id, kind, clips, extra = {}) => ({
  id, kind, name: id, height: kind === 'video' ? 64 : 48,
  muted: false, locked: false, visible: true, clips, ...extra
});

const M_VID = media('m1', 'clip1.mp4', 'video', 6);
const M_VID2 = media('m2', 'clip2.mp4', 'video', 5);
const M_IMG = media('m3', 'still.png', 'image', 5, { width: 1280, height: 720, hasAudio: false });
const M_MUSIC = media('m4', 'music.mp3', 'audio', 8);
const M_LOGO = media('m5', 'still.png', 'image', 5, { width: 512, height: 512, hasVideo: true, hasAudio: false });

const baseProject = (extra = {}) => ({
  name: 'smoke', width: 1920, height: 1080, fps: 30, preset: 'youtube',
  tracks: [
    track('vt', 'video', [
      clip('a', 'm1', 0, 3, { transition: { type: 'fade', duration: 0.5 } }),
      clip('b', 'm2', 2.5, 3)
    ]),
    track('at', 'audio', [clip('m', 'm4', 0, 6)], { role: 'music' })
  ],
  media: [M_VID, M_VID2, M_IMG, M_MUSIC, M_LOGO],
  subtitles: [],
  markers: [],
  brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
  mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1 },
  subtitleStyle: {
    on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false,
    bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic'
  },
  ...extra
});

const settings = (extra = {}) => ({ width: 1920, height: 1080, fps: 30, quality: 'low', format: 'mp4', ...extra });

const SCENARIOS = {
  'plain-16x9': () => ({
    project: baseProject(),
    settings: settings()
  }),
  'fit-blur-vertical': () => ({
    project: baseProject(),
    settings: settings({ width: 1080, height: 1920, fitOverride: 'blur' })
  }),
  'fit-cover-vertical': () => ({
    project: baseProject(),
    settings: settings({ width: 1080, height: 1920, fitOverride: 'cover' })
  }),
  'fit-stretch-square': () => ({
    project: baseProject(),
    settings: settings({ width: 1080, height: 1080, fitOverride: 'stretch' })
  }),
  'titles-captions': () => ({
    project: baseProject({
      subtitles: [
        { id: 's1', start: 0.3, end: 2.6, text: "it's a wrap — 100% cute!" },
        { id: 's2', start: 3.0, end: 5.4, text: 'follow for more ✨' }
      ],
      subtitleStyle: {
        on: true, size: 56, color: '#ffffff', bottom: 140, outline: false, bg: true,
        bgColor: '#FF5C93', bgOpacity: 0.85, animation: 'pop', uppercase: false, style: 'candy'
      }
    }),
    settings: settings({ width: 1080, height: 1920 }),
    decorate: (p) => {
      const vt = p.tracks[0];
      vt.clips[0].title = {
        on: true, text: 'wait for it…', x: 540, y: 420, size: 96, color: '#FFF7FB',
        animation: 'pop', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: true, font: 'rounded'
      };
      vt.clips[1].title = {
        on: true, text: 'link in bio', x: 540, y: 1500, size: 72, color: '#4A3B52',
        animation: 'slideup', bg: true, bgColor: '#FFE9A8', bgOpacity: 0.95, uppercase: false, font: 'rounded'
      };
      return p;
    }
  }),
  'captions-only': () => ({
    project: baseProject({
      subtitles: [
        { id: 's1', start: 0.3, end: 2.6, text: 'plain ascii caption' },
        { id: 's2', start: 3.0, end: 5.4, text: 'second cue here' }
      ],
      subtitleStyle: {
        on: true, size: 56, color: '#ffffff', bottom: 140, outline: false, bg: true,
        bgColor: '#FF5C93', bgOpacity: 0.85, animation: 'fade', uppercase: false, style: 'candy'
      }
    }),
    settings: settings({ width: 1080, height: 1920 })
  }),
  'ducking-loudnorm': () => ({
    project: baseProject({
      tracks: [
        track('vt', 'video', [clip('a', 'm1', 0, 3), clip('b', 'm2', 3, 2)]),
        track('music', 'audio', [clip('m', 'm4', 0, 5)], { role: 'music' }),
        track('voice', 'audio', [clip('v', 'm4', 0.5, 2)], { role: 'voice' })
      ],
      mix: { ducking: true, loudnorm: true, musicVolume: 0.6, voiceVolume: 1.2 }
    }),
    settings: settings({ ducking: true, loudnorm: true })
  }),
  'ducking-single-music': () => ({
    // exactly one music bed (the video clip's own audio) + one voice track:
    // this is the case that used to emit an invalid filter graph.
    project: baseProject({
      tracks: [
        track('vt', 'video', [clip('a', 'm1', 0, 3)]),
        track('voice', 'audio', [clip('v', 'm4', 0.5, 2)], { role: 'voice' })
      ],
      mix: { ducking: true, loudnorm: false, musicVolume: 1, voiceVolume: 1 }
    }),
    settings: settings({ ducking: true })
  }),
  'brand-image': () => ({
    project: baseProject({
      brand: { on: true, mediaId: 'm5', corner: 'tr', margin: 40, scale: 0.2, opacity: 0.8 }
    }),
    settings: settings({ width: 1080, height: 1920 })
  }),
  'image-still-blur': () => ({
    project: baseProject({
      tracks: [track('vt', 'video', [clip('i', 'm3', 0, 2, { fit: 'blur' }), clip('j', 'm1', 2, 2, { fit: 'blur' })])]
    }),
    settings: settings({ width: 1080, height: 1920 })
  })
};

const only = process.argv[2] || '';
const FONT_DIR = nodePath.join(ROOT, 'renderer', 'assets', 'fonts');
let failures = 0;
for (const [name, build] of Object.entries(SCENARIOS)) {
  if (only && !name.includes(only)) continue;
  const spec = build();
  const project = spec.decorate ? spec.decorate(spec.project) : spec.project;
  const warnings = [];
  const outPath = nodePath.join(OUT, name + '.mp4');
  // real exports pass user text through temp files (apostrophe-safe drawtext)
  const textDir = nodePath.join(OUT, name + '.texts');
  fs.mkdirSync(textDir, { recursive: true });
  const textFiles = {};
  for (const t of E.collectTexts(project)) {
    const safe = String(t.id).replace(/[^a-z0-9_.-]+/gi, '_') + '.txt';
    const p = nodePath.join(textDir, safe);
    fs.writeFileSync(p, t.text, 'utf8');
    textFiles[t.id] = p;
  }
  let built;
  try {
    built = E.buildExportArgs(project, spec.settings, outPath, { warnings, textFiles, fontDir: FONT_DIR });
  } catch (err) {
    console.log(`FAIL ${name}: build threw ${err.message}`);
    failures++;
    continue;
  }
  const scriptPath = nodePath.join(OUT, name + '.filter.txt');
  fs.writeFileSync(scriptPath, built.filterScript, 'utf8');
  const args = built.args.slice();
  const i = args.indexOf('-filter_complex');
  if (i >= 0) args.splice(i, 2, '-filter_complex_script', scriptPath);
  fs.writeFileSync(nodePath.join(OUT, name + '.args.json'), JSON.stringify({ args, total: built.total }, null, 1));
  const r = spawnSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const ok = r.status === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000;
  if (!ok) {
    failures++;
    console.log(`FAIL ${name} (exit ${r.status})\n${(r.stderr || '').split('\n').slice(-14).join('\n')}`);
    console.log(`     graph: ${scriptPath}`);
  } else {
    console.log(`ok   ${name}  ${(fs.statSync(outPath).size / 1024).toFixed(0)}KB  graph=${built.filterScript.length}b  warnings=${warnings.length}`);
    // extract a representative frame for visual review
    const t = name === 'titles-captions' ? 1.2 : 1.0;
    const png = nodePath.join(OUT, name + '.png');
    spawnSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-ss', String(t), '-i', outPath, '-frames:v', '1', png], { encoding: 'utf8' });
  }
}
console.log(failures ? `\n${failures} scenario(s) failed` : '\nall scenarios rendered');
process.exit(failures ? 1 : 0);
