// feat-test.mjs - verify formats + subtitles + UI hooks via CDP
const PORT = process.argv[2] || '9333';
const path = await import('path');
const fs = await import('fs');
const { execFileSync } = await import('child_process');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MEDIA = path.resolve('testmedia');
const FFPROBE = path.resolve('node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe');
const FFMPEG = path.resolve('node_modules', 'ffmpeg-static', 'ffmpeg.exe');

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map(); const errors = [];
let idSeq = 0;
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') errors.push('EXC: ' + (msg.params.exceptionDetails.exception?.description || ''));
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push('ERR: ' + msg.params.args.map(a => a.value ?? '').join(' ').slice(0, 200));
};
const send = (method, params = {}) => {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');
const results = [];
const check = (n, ok, d = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  (' + d + ')' : ''}`);
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

console.log('== build project with subtitles ==');
console.log(await ev(`(async () => {
  const nc = window.__novacut;
  nc.newProject(); nc.renderMediaBin();
  const MEDIA = ${JSON.stringify(MEDIA)};
  await nc.importMedia([MEDIA + '\\\\clip1.mp4', MEDIA + '\\\\clip2.mp4']);
  const vt = nc.state.project.tracks[0];
  const byName = n => nc.state.project.media.find(m => m.name === n);
  nc.addClipToTrack(vt.id, byName('clip1.mp4').id, 0);
  nc.addClipToTrack(vt.id, byName('clip2.mp4').id, 8);
  nc.importSubtitleCues([
    { start: 1, end: 4, text: 'Hello from the subtitles' },
    { start: 5, end: 8, text: 'Burned into the video' }
  ]);
  nc.setSubtitleStyle({ on: true, size: 56, color: '#ffffff', bottom: 70 });
  // UI: switch to subs tab and count cues
  nc.switchTab('subs');
  return JSON.stringify({ cues: nc.state.project.subtitles.length });
})()`));
await sleep(400);
let cueRows = await ev(`document.querySelectorAll('#subs-list .sub-cue').length`);
check('subtitle UI lists cues', cueRows === 2, 'rows=' + cueRows);
let tabOk = await ev(`!document.getElementById('subs-view').classList.contains('hidden')`);
check('subtitle tab visible', tabOk === true);

console.log('== export webm with burned subtitles ==');
const t0 = Date.now();
console.log(await ev(`(async () => {
  const nc = window.__novacut;
  const r = await nc.runExport({ width: 1280, height: 720, fps: 30, quality: 'low', format: 'webm' }, ${JSON.stringify(path.resolve('tools', 'feat-output.webm'))});
  return JSON.stringify(r);
})()`));
console.log(`(${((Date.now() - t0) / 1000).toFixed(1)}s)`);
if (fs.existsSync(path.resolve('tools', 'feat-output.webm'))) {
  const info = JSON.parse(execFileSync(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_streams', path.resolve('tools', 'feat-output.webm')], { encoding: 'utf8' }));
  const v = info.streams.find(s => s.codec_type === 'video');
  const a = info.streams.find(s => s.codec_type === 'audio');
  check('webm has vp9+opus', v && v.codec_name === 'vp9' && a && a.codec_name === 'opus', `${v && v.codec_name}/${a && a.codec_name}`);
  execFileSync(FFMPEG, ['-y', '-v', 'error', '-ss', '2', '-i', path.resolve('tools', 'feat-output.webm'), '-frames:v', '1', path.resolve('tools', 'feat-sub-frame.png')]);
  check('subtitle frame extracted', fs.existsSync(path.resolve('tools', 'feat-sub-frame.png')));
} else check('webm output exists', false);

console.log('== export mp3 audio-only ==');
console.log(await ev(`(async () => {
  const nc = window.__novacut;
  const r = await nc.runExport({ width: 1280, height: 720, fps: 30, quality: 'low', format: 'mp3' }, ${JSON.stringify(path.resolve('tools', 'feat-output.mp3'))});
  return JSON.stringify(r);
})()`));
if (fs.existsSync(path.resolve('tools', 'feat-output.mp3'))) {
  const info = JSON.parse(execFileSync(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_streams', path.resolve('tools', 'feat-output.mp3')], { encoding: 'utf8' }));
  check('mp3 audio-only', info.streams.length === 1 && info.streams[0].codec_type === 'audio', info.streams.map(s => s.codec_name).join(','));
} else check('mp3 output exists', false);

console.log('== record button present ==');
check('voice button in transport', await ev(`!!document.getElementById('btn-record')`) === true);

console.log(results.join('\n'));
console.log('page errors (' + errors.length + '):');
for (const e of errors.slice(0, 10)) console.log('  ' + e.slice(0, 300));
const failed = results.filter(r => r.startsWith('FAIL')).length;
ws.close();
process.exit(failed || errors.length ? 1 : 0);