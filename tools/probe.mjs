// probe.mjs - check served renderer files
const PORT = process.argv[2] || '9333';
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(target.webSocketDebuggerUrl);
const errors = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
};
const pending = new Map();
let idSeq = 0;
const send = (method, params = {}) => {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');
const r = await send('Runtime.evaluate', {
  expression: `(async () => {
    const txt = await (await fetch('/js/timeline.js')).text();
    return JSON.stringify({
      hasNcTL: txt.includes('window.__ncTL'),
      hasMarquee: txt.includes('marquee'),
      len: txt.length
    });
  })()`,
  returnByValue: true, awaitPromise: true
});
console.log('served timeline.js:', r.result.value);
const r2 = await send('Runtime.evaluate', {
  expression: `JSON.stringify({ ncTLkeys: window.__ncTL ? Object.keys(window.__ncTL) : null })`,
  returnByValue: true
});
console.log('runtime __ncTL:', r2.result.value);
ws.close();
process.exit(0);