// shot-ui.mjs - capture current UI state
const PORT = process.argv[2] || '9333';
const fs = await import('fs');
const path = await import('path');
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
let idSeq = 0;
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve } = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg.result);
  }
};
const send = (method, params = {}) => {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise(resolve => pending.set(id, { resolve }));
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');
await send('Runtime.evaluate', { expression: `window.__novacut.switchTab('subs')`, returnByValue: true });
await new Promise(r => setTimeout(r, 600));
const s = await send('Page.captureScreenshot', { format: 'png' });
fs.mkdirSync(path.resolve('tools', 'shots'), { recursive: true });
const p = path.resolve('tools', 'shots', '7-subtitles-tab.png');
fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
console.log('saved', p);
ws.close();
process.exit(0);