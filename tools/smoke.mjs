// smoke.mjs - CDP smoke test for NovaCut Studio
// Usage: node tools/smoke.mjs [port]
const PORT = process.argv[2] || '9333';
const BASE = `http://127.0.0.1:${PORT}`;
const fs = await import('fs');
const path = await import('path');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getTargets() {
  const res = await fetch(`${BASE}/json/list`);
  return res.json();
}

// wait for the app page target
let target = null;
for (let i = 0; i < 40; i++) {
  try {
    const targets = await getTargets();
    target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    if (target) break;
  } catch (e) {}
  await sleep(500);
}
if (!target) { console.error('NO_TARGET: app page not found'); process.exit(2); }
console.log('target:', target.url);

const ws = new WebSocket(target.webSocketDebuggerUrl);
let idSeq = 0;
const pending = new Map();
const errors = [];
const consoleMsgs = [];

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
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    errors.push('EXCEPTION: ' + (d.exception?.description || d.text) + ' @ ' + (d.url || '') + ':' + d.lineNumber);
  }
  if (msg.method === 'Log.entryAdded' && ['error', 'warning'].includes(msg.params.entry.level)) {
    errors.push(`LOG[${msg.params.entry.level}]: ${msg.params.entry.text} (${msg.params.entry.url || ''})`);
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    const text = msg.params.args.map(a => a.value ?? a.description ?? '').join(' ');
    consoleMsgs.push(`[${msg.params.type}] ${text}`);
    if (msg.params.type === 'error') errors.push('CONSOLE.ERROR: ' + text);
  }
};

await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');

// let the app boot and run for a few seconds
await sleep(6000);

const probe = await send('Runtime.evaluate', {
  expression: `(() => {
    const nc = window.__novacut;
    return JSON.stringify({
      status: document.getElementById('status-msg')?.textContent,
      version: document.getElementById('status-version')?.textContent,
      hasApi: !!window.api,
      hasNc: !!nc,
      tracks: nc ? nc.state.project.tracks.length : -1,
      canvasW: document.getElementById('timeline-canvas')?.width,
      previewW: document.getElementById('preview-canvas')?.width,
      mediaItems: document.querySelectorAll('.media-item').length,
      title: document.title
    });
  })()`,
  returnByValue: true
});
console.log('PROBE:', probe.result.value);

const shot = await send('Page.captureScreenshot', { format: 'png' });
const outPath = path.resolve('tools', 'smoke.png');
fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
console.log('screenshot saved:', outPath);

console.log('ERRORS (' + errors.length + '):');
for (const e of errors.slice(0, 30)) console.log('  ' + e);
console.log('CONSOLE (' + consoleMsgs.length + '):');
for (const m of consoleMsgs.slice(0, 20)) console.log('  ' + m.slice(0, 300));

ws.close();
process.exit(errors.length ? 1 : 0);