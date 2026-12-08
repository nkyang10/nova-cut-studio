// tools/ui-boot-check.mjs - reload the app and report any renderer errors.
const PORT = process.argv[2] || '9333';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
if (!target) { console.error('no page target'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
let idSeq = 0;
const events = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    events.push('EXCEPTION: ' + (msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text));
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    events.push('console.error: ' + msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    events.push('log: ' + msg.params.entry.text);
  }
};
const send = (method, params = {}, timeoutMs = 20000) => {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return Promise.race([
    new Promise((resolve, reject) => pending.set(id, { resolve, reject })),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + method)), timeoutMs))
  ]);
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Page.reload', { ignoreCache: true }, 15000).catch(() => {});
await new Promise(r => setTimeout(r, 5000));

async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return 'EVAL-ERROR: ' + (r.exceptionDetails.exception?.description || '');
  return r.result.value;
}

const state = await ev(`JSON.stringify({
  title: document.title,
  welcomeVisible: !document.getElementById('welcome').classList.contains('hidden'),
  presetCards: document.querySelectorAll('#preset-cards .preset-card').length,
  recentEmpty: !!document.querySelector('.recent-empty'),
  tabs: [...document.querySelectorAll('.left-tabs .tab')].map(t => t.textContent.trim()),
  exportButton: !!document.getElementById('btn-export'),
  mediaPool: !!document.getElementById('media-pool'),
  canvas: [document.getElementById('preview-canvas').width, document.getElementById('preview-canvas').height],
  version: document.getElementById('status-version').textContent,
  status: document.getElementById('status-msg').textContent,
  bodyOverflow: getComputedStyle(document.body).overflow
})`);
console.log('state:', state);
console.log('events:', events.length ? JSON.stringify(events, null, 1) : 'none');
ws.close();
process.exit(events.some(e => e.startsWith('EXCEPTION')) ? 1 : 0);
