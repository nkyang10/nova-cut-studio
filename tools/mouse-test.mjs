// mouse-test.mjs - verify enhanced timeline mouse & right-click operations via CDP
const PORT = process.argv[2] || '9333';
const BASE = `http://127.0.0.1:${PORT}`;
const path = await import('path');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MEDIA = path.resolve('testmedia');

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
await send('Input.enable').catch(() => {});

async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function mouse(type, x, y, opts = {}) {
  await send('Input.dispatchMouseEvent', {
    type, x, y, button: opts.button || 'none',
    buttons: opts.buttons || 0,
    clickCount: opts.clickCount || 1,
    modifiers: opts.modifiers || 0,
    deltaX: opts.deltaX || 0, deltaY: opts.deltaY || 0
  });
  await sleep(60);
}
async function rightClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
  await sleep(40);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', buttons: 0, clickCount: 1 });
  await sleep(120);
}
async function leftClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(40);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(120);
}
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
}

// ---- build a project ----
await ev(`(async () => {
  const nc = window.__novacut;
  nc.newProject(); nc.renderMediaBin();
  const MEDIA = ${JSON.stringify(MEDIA)};
  await nc.importMedia([MEDIA + '\\\\clip1.mp4', MEDIA + '\\\\clip2.mp4', MEDIA + '\\\\still.png']);
  const vt = nc.state.project.tracks[0];
  nc.addClipToTrack(vt.id, nc.state.project.media[0].id, 0);
  nc.addClipToTrack(vt.id, nc.state.project.media[1].id, 8);
  nc.addClipToTrack(vt.id, nc.state.project.media[2].id, 16);
  return 'ok';
})()`);
await sleep(500);
await ev(`document.getElementById('ctxmenu').classList.add('hidden')`);

const geo = await ev(`(() => {
  const tl = window.__ncTL;
  const r = tl.canvas.getBoundingClientRect();
  const vt = window.__novacut.state.project.tracks[0];
  return JSON.stringify({
    left: r.left, top: r.top,
    scrollLeft: tl.scrollEl.scrollLeft, scrollTop: tl.scrollEl.scrollTop,
    clipY: tl.trackY(vt) + 30 - tl.scrollEl.scrollTop,
    audioY: tl.trackY(window.__novacut.state.project.tracks[1]) + 20 - tl.scrollEl.scrollTop,
    x0: tl.timeToX(0) - tl.scrollEl.scrollLeft,
    x5: tl.timeToX(5) - tl.scrollEl.scrollLeft,
    x25: tl.timeToX(25) - tl.scrollEl.scrollLeft,
    x1: tl.timeToX(1) - tl.scrollEl.scrollLeft,
    clipCount: vt.clips.length
  });
})()`);
const G = JSON.parse(geo);

// ---- 1. hover tooltip ----
await mouse('mouseMoved', G.left + G.x5, G.top + G.clipY);
await sleep(200);
let tip = await ev(`!document.getElementById('tl-tooltip').classList.contains('hidden')`);
check('hover tooltip shows on clip', tip === true);

// ---- 2. marquee multi-select (drag from empty audio lane across clips) ----
await mouse('mousePressed', G.left + G.x25, G.top + G.audioY, { button: 'left', buttons: 1, clickCount: 1 });
await mouse('mouseMoved', G.left + G.x1, G.top + G.clipY, { button: 'left', buttons: 1 });
await mouse('mouseReleased', G.left + G.x1, G.top + G.clipY, { button: 'left', buttons: 0 });
let sel = await ev(`window.__novacut.state.selection.size`);
const lm = await ev(`JSON.stringify(window.__lastMarquee || null)`);
console.log('  marquee debug:', lm);
check('marquee selects 3 clips', sel === 3, 'selection=' + sel);

// ---- 3. context menu on clip: Duplicate ----
await rightClick(G.left + G.x5, G.top + G.clipY);
await sleep(200);
let menuInfo = await ev(`(() => {
  const m = document.getElementById('ctxmenu');
  const items = [...m.querySelectorAll('.ctx-item')].map(d => d.textContent);
  return JSON.stringify({ hidden: m.classList.contains('hidden'), count: items.length, items });
})()`);
let MI = JSON.parse(menuInfo);
console.log('  clip menu items:', JSON.stringify(MI.items));
check('clip context menu opens with items', !MI.hidden && MI.count >= 10, MI.count + ' items');
check('menu has speed/fade/title/duplicate entries',
  MI.items.some(t => t.includes('Duplicate')) && MI.items.some(t => t.includes('Speed')) &&
  MI.items.some(t => t.includes('Title')) && MI.items.some(t => t.includes('Fade In')) && MI.items.some(t => t.includes('Merge')));
// click Duplicate
let dupPos = await ev(`(() => {
  const m = document.getElementById('ctxmenu');
  const items = [...m.querySelectorAll('.ctx-item')];
  const it = items.find(d => d.textContent.includes('Duplicate'));
  if (!it) return 'null';
  const r = it.getBoundingClientRect();
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
})()`);
if (dupPos !== 'null') {
  const p = JSON.parse(dupPos);
  await leftClick(p.x, p.y);
  await sleep(200);
}
let cnt = await ev(`window.__novacut.state.project.tracks[0].clips.length`);
check('duplicate action added a clip', cnt === G.clipCount + 1, 'clips=' + cnt);

// ---- 4. context menu on empty lane: add track ----
await rightClick(G.left + G.x25, G.top + G.audioY);
await sleep(200);
let dbg = await ev(`(() => {
  const h = window.__ncTL.hitTest(${G.x25}, ${G.audioY});
  return JSON.stringify(h ? { type: h.type, track: h.track && h.track.name } : null);
})()`);
console.log('  debug hit at empty-lane point:', dbg);
MI = JSON.parse(await ev(`(() => {
  const m = document.getElementById('ctxmenu');
  return JSON.stringify({ hidden: m.classList.contains('hidden'), items: [...m.querySelectorAll('.ctx-item')].map(d => d.textContent) });
})()`));
check('empty-lane menu opens', !MI.hidden && MI.items.some(t => t.includes('Add Video Track')), MI.items.join('|').slice(0, 200));
let addPos = await ev(`(() => {
  const m = document.getElementById('ctxmenu');
  const it = [...m.querySelectorAll('.ctx-item')].find(d => d.textContent.includes('Add Video Track'));
  if (!it) return 'null';
  const r = it.getBoundingClientRect();
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
})()`);
if (addPos !== 'null') {
  const p = JSON.parse(addPos);
  await leftClick(p.x, p.y);
  await sleep(200);
}
let tracks = await ev(`window.__novacut.state.project.tracks.length`);
check('add video track from menu', tracks === 3, 'tracks=' + tracks);

// ---- 5. middle-button pan ----
await ev(`window.__ncTL.scrollEl.scrollLeft = 0`);
await mouse('mousePressed', G.left + 400, G.top + G.clipY, { button: 'middle', buttons: 4, clickCount: 1 });
await mouse('mouseMoved', G.left + 300, G.top + G.clipY, { button: 'middle', buttons: 4 });
await mouse('mouseReleased', G.left + 300, G.top + G.clipY, { button: 'middle', buttons: 0 });
let sl = await ev(`window.__ncTL.scrollEl.scrollLeft`);
check('middle-button pan scrolls', sl > 50, 'scrollLeft=' + sl);

// ---- 6. shift+wheel horizontal scroll ----
await ev(`window.__ncTL.scrollEl.scrollLeft = 0`);
await mouse('mouseWheel', G.left + 400, G.top + G.clipY, { modifiers: 8, deltaY: 200 });
await sleep(150);
sl = await ev(`window.__ncTL.scrollEl.scrollLeft`);
check('shift+wheel scrolls horizontally', sl > 0, 'scrollLeft=' + sl);

// ---- 7. ctrl+wheel zoom + ctrl+0 fit ----
await mouse('mouseWheel', G.left + 400, G.top + G.clipY, { modifiers: 2, deltaY: -100 });
await sleep(150);
let zoom1 = await ev(`window.__novacut.state.zoom`);
check('ctrl+wheel zooms in', zoom1 > 1, 'zoom=' + zoom1);
await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: '0', code: 'Digit0', windowsVirtualKeyCode: 48, nativeVirtualKeyCode: 48 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: '0', code: 'Digit0', windowsVirtualKeyCode: 48, nativeVirtualKeyCode: 48 });
await sleep(200);
let zoom2 = await ev(`window.__novacut.state.zoom`);
check('ctrl+0 zoom-to-fit', Math.abs(zoom2 - zoom1) > 0.01, `zoom ${zoom1} -> ${zoom2}`);

// ---- 8. context menu on track header ----
await rightClick(G.left + 100, G.top + G.clipY);
await sleep(200);
MI = JSON.parse(await ev(`(() => {
  const m = document.getElementById('ctxmenu');
  return JSON.stringify({ hidden: m.classList.contains('hidden'), items: [...m.querySelectorAll('.ctx-item')].map(d => d.textContent) });
})()`));
check('header menu has rename/mute/lock/clear/delete',
  !MI.hidden && MI.items.some(t => t.includes('Rename')) && MI.items.some(t => t.includes('Mute Track')) &&
  MI.items.some(t => t.includes('Lock Track')) && MI.items.some(t => t.includes('Clear Track')) && MI.items.some(t => t.includes('Delete Track')));

// ---- 9. transition context menu ----
// create a transition: move clip2 earlier via store
await ev(`(() => {
  const nc = window.__novacut;
  const vt = nc.state.project.tracks[0];
  const clips = nc.clipsSorted(vt);
  clips[1].start = 9.0; // overlap with clip1 (0-10) by 1s
  nc.reconcileTrack(vt);
  return 'ok';
})()`);
await sleep(300);
const tpos = await ev(`(() => {
  const tl = window.__ncTL;
  const nc = window.__novacut;
  const vt = nc.state.project.tracks[0];
  const clips = nc.clipsSorted(vt);
  const tx = (clips[0].start + 9.5);
  const r = tl.canvas.getBoundingClientRect();
  return JSON.stringify({ x: r.left + tl.timeToX(tx) - tl.scrollEl.scrollLeft, y: r.top + tl.trackY(vt) + 30 - tl.scrollEl.scrollTop });
})()`);
{
  const p = JSON.parse(tpos);
  await rightClick(p.x, p.y);
  await sleep(200);
}
MI = JSON.parse(await ev(`(() => {
  const m = document.getElementById('ctxmenu');
  return JSON.stringify({ hidden: m.classList.contains('hidden'), items: [...m.querySelectorAll('.ctx-item')].map(d => d.textContent) });
})()`));
check('transition menu with types', !MI.hidden && MI.items.some(t => t.includes('Delete Transition')) && MI.items.some(t => t.includes('Fade to Black')));

// ---- 10. media bin context menu ----
await mouse('mousePressed', 0, 0, { button: 'none' }); // dismiss
const mbox = await ev(`(() => {
  const it = document.querySelector('.media-item');
  if (!it) return 'null';
  const r = it.getBoundingClientRect();
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
})()`);
if (mbox !== 'null') {
  const p = JSON.parse(mbox);
  await rightClick(p.x, p.y);
  await sleep(200);
  MI = JSON.parse(await ev(`(() => {
    const m = document.getElementById('ctxmenu');
    return JSON.stringify({ hidden: m.classList.contains('hidden'), items: [...m.querySelectorAll('.ctx-item')].map(d => d.textContent) });
  })()`));
  check('media bin menu', !MI.hidden && MI.items.some(t => t.includes('Add to Timeline')) && MI.items.some(t => t.includes('Remove from Library')));
} else {
  check('media bin menu', false, 'no media item found');
}

console.log(results.join('\n'));
console.log('page errors (' + errors.length + '):');
for (const e of errors.slice(0, 10)) console.log('  ' + e.slice(0, 300));
const failed = results.filter(r => r.startsWith('FAIL')).length;
ws.close();
process.exit(failed || errors.length ? 1 : 0);