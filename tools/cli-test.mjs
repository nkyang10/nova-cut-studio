// cli-test.mjs - end-to-end test of the headless CLI (node mode)
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const MEDIA = path.resolve('testmedia');
const PROJ = path.resolve('tools', 'cli-proj.ncproj');
const OUT = path.resolve('tools', 'cli-out.mp4');
const FRAME = path.resolve('tools', 'cli-frame.png');
const FFPROBE = path.resolve('node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe');
const CLI = ['cli/cli.mjs'];

const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);

function run(args, expectExit = 0) {
  try {
    const stdout = execFileSync('node', [...CLI, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, json: JSON.parse(stdout) };
  } catch (e) {
    let json = null;
    try { json = JSON.parse(e.stdout || ''); } catch {}
    return { code: e.status ?? 1, json, stderr: (e.stderr || '').slice(-400) };
  }
}

// fresh project
fs.rmSync(PROJ, { force: true });
fs.rmSync(OUT, { force: true });
fs.rmSync(FRAME, { force: true });

let r = run(['new', '--out', PROJ]);
check('new', r.json?.ok === true, r.json?.error || '');
check('project file written', fs.existsSync(PROJ));

r = run(['import', '--project', PROJ, '--files',
  `${MEDIA}\\clip1.mp4,${MEDIA}\\clip2.mp4,${MEDIA}\\still.png,${MEDIA}\\music.mp3`]);
const added = r.json?.data?.added || [];
check('import 4 media', added.length === 4, `added=${added.length} ${r.json?.error || ''}`);
const clip1 = added.find(m => m.name === 'clip1.mp4');
const clip2 = added.find(m => m.name === 'clip2.mp4');

r = run(['add', '--project', PROJ, '--media', clip1.id, '--at', '0']);
const c1 = r.json?.data?.clipId;
check('add clip1 @0', r.json?.ok && !!c1);
r = run(['add', '--project', PROJ, '--media', clip2.id, '--at', '8']);
const c2 = r.json?.data?.clipId;
check('add clip2 @8 (overlap → transition)', r.json?.ok && !!c2);
r = run(['add', '--project', PROJ, '--media', added.find(m => m.name === 'still.png').id, '--at', '16']);
check('add still @16', r.json?.ok);
r = run(['add', '--project', PROJ, '--media', added.find(m => m.name === 'music.mp3').id, '--at', '0', '--track', 'audio']);
check('add music to audio track', r.json?.ok);

r = run(['subtitle-add', '--project', PROJ, '--start', '1', '--end', '4', '--text', 'CLI subtitle check']);
check('subtitle-add', r.json?.ok);

r = run(['transition', '--project', PROJ, '--clip', c1, '--type', 'wipeleft', '--duration', '1.5']);
check('transition wipeleft 1.5s', r.json?.ok);

r = run(['status', '--project', PROJ]);
const st = r.json?.data;
check('status reports 21s timeline', st && Math.abs(st.duration - 21) < 0.6, st && String(st.duration));
check('status lists transition', st && st.tracks[0].clips[0].transition && st.tracks[0].clips[0].transition.type === 'wipeleft');

r = run(['validate', '--project', PROJ]);
check('validate ok', r.json?.ok === true);

r = run(['frame', '--project', PROJ, '--at', '2', '--out', FRAME]);
check('frame rendered', r.json?.ok && fs.existsSync(FRAME), r.json?.error || '');

r = run(['export', '--project', PROJ, '--out', OUT, '--format', 'mp4', '--quality', 'low', '--width', '1280', '--height', '720', '--fps', '30']);
check('export ok', r.json?.ok === true, r.json?.error || (r.stderr || '').slice(0, 200));
if (fs.existsSync(OUT)) {
  const info = JSON.parse(execFileSync(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_format', OUT], { encoding: 'utf8' }));
  check('exported duration ~21s', Math.abs(parseFloat(info.format.duration) - 21) < 1, info.format.duration);
} else check('export file exists', false);

// error feedback contract
r = run(['add', '--project', PROJ, '--media', 'nope.mp4', '--at', '0']);
check('bad media → ok:false with error', r.json?.ok === false && typeof r.json?.error === 'string', r.json?.error || '');
check('bad media exit code 2', r.code === 2, `code=${r.code}`);

console.log(results.join('\n'));
const failed = results.filter(x => x.startsWith('FAIL')).length;
console.log(failed ? `${failed} FAILURES` : 'ALL CLI TESTS PASS');
process.exit(failed ? 1 : 0);