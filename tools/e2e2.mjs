// e2e2.mjs - scenario 2: speed, wipe transition, split, gap padding
const PORT = process.argv[2] || '9333';
const BASE = `http://127.0.0.1:${PORT}`;
const fs = await import('fs');
const path = await import('path');
const { execFileSync } = await import('child_process');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MEDIA = path.resolve('testmedia');
const OUT = path.resolve('tools', 'e2e-output2.mp4');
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

const ws = new WebSocket(target.webSocketDebuggerUrl);
let idSeq = 0; const pending = new Map(); const errors = [];
function send(method, params = {}) {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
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
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');

async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

console.log('== scenario 2: rebuild from scratch ==');
console.log(await evalJs(`(async () => {
  const nc = window.__novacut;
  nc.newProject();
  nc.renderMediaBin();
  const MEDIA = ${JSON.stringify(MEDIA)};
  await nc.importMedia([MEDIA + '\\\\clip1.mp4', MEDIA + '\\\\clip2.mp4', MEDIA + '\\\\still.png', MEDIA + '\\\\music.mp3']);
  const vt = nc.state.project.tracks[0];
  const at = nc.state.project.tracks[1];
  const byName = n => nc.state.project.media.find(m => m.name === n);
  const c1 = nc.addClipToTrack(vt.id, byName('clip1.mp4').id, 0);
  const c2 = nc.addClipToTrack(vt.id, byName('clip2.mp4').id, 8);
  nc.addClipToTrack(vt.id, byName('still.png').id, 16);
  nc.addClipToTrack(at.id, byName('music.mp3').id, 0);
  // split clip1 at 5s
  nc.setPlayhead(5);
  nc.selectClip(c1.id);
  const parts = nc.splitAtPlayhead();
  // speed 2x on clip2, wipe transition on the split second-half
  nc.setClipProp(c2.id, 'speed', 2);
  const secondHalf = parts[0];
  nc.setTransition(secondHalf.id, { type: 'wipeleft', duration: 1.5 });
  return JSON.stringify({
    splitParts: parts.length,
    c2dur: c2.duration,
    trans: secondHalf.transition,
    timeline: nc.timelineDuration()
  });
})()`));

console.log('== export scenario 2 ==');
const t0 = Date.now();
console.log(await evalJs(`(async () => {
  const nc = window.__novacut;
  const r = await nc.runExport({ width: 1280, height: 720, fps: 30, quality: 'low' }, ${JSON.stringify(OUT)});
  return JSON.stringify(r);
})()`));
console.log(`(${((Date.now() - t0) / 1000).toFixed(1)}s)`);

if (fs.existsSync(OUT)) {
  const info = JSON.parse(execFileSync(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_format', OUT], { encoding: 'utf8' }));
  console.log('duration:', info.format.duration, 's (expected ~21)');
} else console.log('OUTPUT MISSING');
console.log('errors:', errors.length, errors.slice(0, 5));
ws.close();
process.exit(errors.length || !fs.existsSync(OUT) ? 1 : 0);