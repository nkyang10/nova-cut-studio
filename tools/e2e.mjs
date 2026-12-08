// e2e.mjs - end-to-end export test via CDP
const PORT = process.argv[2] || '9333';
const BASE = `http://127.0.0.1:${PORT}`;
const fs = await import('fs');
const path = await import('path');
const { execFileSync } = await import('child_process');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MEDIA = path.resolve('testmedia');
const OUT = path.resolve('tools', 'e2e-output.mp4');
const FFPROBE = path.resolve('node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe');

let target = null;
for (let i = 0; i < 40; i++) {
  try {
    const targets = await (await fetch(`${BASE}/json/list`)).json();
    target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    if (target) break;
  } catch (e) {}
  await sleep(500);
}
if (!target) { console.error('NO_TARGET'); process.exit(2); }

const ws0 = new WebSocket(target.webSocketDebuggerUrl);
let ws = ws0;
let idSeq = 0;
const pending = new Map();
const errors = [];
function send(method, params = {}) {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
function attach(sock) {
  sock.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('EXC: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('CONSOLE.ERROR: ' + msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
    }
  };
}
attach(ws0);
await new Promise((res, rej) => { ws0.onopen = res; ws0.onerror = rej; });
await send('Runtime.enable');

async function evalJs(expression, awaitPromise = false) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

console.log('== reloading page for fresh modules ==');
await evalJs('location.reload()');
await sleep(7000);
ws.close();
ws = new WebSocket(target.webSocketDebuggerUrl);
attach(ws);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');
errors.length = 0; // only count errors from this session onward

console.log('== building project ==');
const built = await evalJs(`(async () => {
  const nc = window.__novacut;
  const MEDIA = ${JSON.stringify(MEDIA)};
  await nc.importMedia([
    MEDIA + '\\\\clip1.mp4',
    MEDIA + '\\\\clip2.mp4',
    MEDIA + '\\\\still.png',
    MEDIA + '\\\\music.mp3'
  ]);
  const vt = nc.state.project.tracks[0];
  const at = nc.state.project.tracks[1];
  const byName = n => nc.state.project.media.find(m => m.name === n);
  const c1 = nc.addClipToTrack(vt.id, byName('clip1.mp4').id, 0);
  const c2 = nc.addClipToTrack(vt.id, byName('clip2.mp4').id, 8);
  const c3 = nc.addClipToTrack(vt.id, byName('still.png').id, 16);
  const c4 = nc.addClipToTrack(at.id, byName('music.mp3').id, 0);
  nc.setClipProp(c1.id, 'title', { on: true, text: 'Hello NovaCut', size: 90, x: 960, y: 240 });
  nc.setClipProp(c2.id, 'volume', 0.8);
  nc.setClipProp(c1.id, 'speed', 1);
  return JSON.stringify({
    clips: nc.state.project.media.length,
    c1: !!c1, c2dur: c2 && c2.duration,
    transition: c1 && c1.transition,
    timeline: nc.timelineDuration()
  });
})()`, true);
console.log('built:', built);

console.log('== exporting (this encodes with ffmpeg) ==');
const t0 = Date.now();
const result = await evalJs(`(async () => {
  const nc = window.__novacut;
  const r = await nc.runExport(
    { width: 1280, height: 720, fps: 30, quality: 'low' },
    ${JSON.stringify(OUT)}
  );
  return JSON.stringify(r);
})()`, true);
console.log('export result:', result, `(${((Date.now() - t0) / 1000).toFixed(1)}s)`);

console.log('== verifying output ==');
if (fs.existsSync(OUT)) {
  const size = fs.statSync(OUT).size;
  console.log('output size:', size, 'bytes');
  try {
    const info = JSON.parse(execFileSync(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', OUT], { encoding: 'utf8' }));
    const v = info.streams.find(s => s.codec_type === 'video');
    const a = info.streams.find(s => s.codec_type === 'audio');
    console.log('video stream:', v ? `${v.codec_name} ${v.width}x${v.height} ${v.avg_frame_rate}fps` : 'NONE');
    console.log('audio stream:', a ? `${a.codec_name} ${a.sample_rate}Hz` : 'NONE');
    console.log('duration:', info.format.duration, 's');
  } catch (e) {
    console.log('FFPROBE FAILED:', e.message.slice(0, 300));
  }
} else {
  console.log('OUTPUT FILE MISSING');
}

console.log('page errors (' + errors.length + '):');
for (const e of errors.slice(0, 20)) console.log('  ' + e.slice(0, 400));
ws.close();
process.exit(errors.length || !fs.existsSync(OUT) ? 1 : 0);