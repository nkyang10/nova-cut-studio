// shots.mjs - capture operation screenshots via CDP
const PORT = process.argv[2] || '9333';
const path = await import('path');
const fs = await import('fs');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MEDIA = path.resolve('testmedia');
const OUTDIR = path.resolve('tools', 'shots');
fs.mkdirSync(OUTDIR, { recursive: true });

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
let idSeq = 0;
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
};
const send = (method, params = {}) => {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');
await send('Page.enable');

async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
async function mouse(type, x, y, opts = {}) {
  await send('Input.dispatchMouseEvent', { type, x, y, button: opts.button || 'none', buttons: opts.buttons || 0, clickCount: 1 });
  await sleep(80);
}
async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const p = path.join(OUTDIR, name + '.png');
  fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log('saved', p);
}

// ---- demo project ----
await ev(`(async () => {
  const nc = window.__novacut;
  nc.newProject(); nc.renderMediaBin();
  const MEDIA = ${JSON.stringify(MEDIA)};
  await nc.importMedia([MEDIA + '\\\\clip1.mp4', MEDIA + '\\\\clip2.mp4', MEDIA + '\\\\still.png', MEDIA + '\\\\music.mp3']);
  const vt = nc.state.project.tracks[0];
  const at = nc.state.project.tracks[1];
  const byName = n => nc.state.project.media.find(m => m.name === n);
  const c1 = nc.addClipToTrack(vt.id, byName('clip1.mp4').id, 0);
  const c2 = nc.addClipToTrack(vt.id, byName('clip2.mp4').id, 8);
  nc.addClipToTrack(vt.id, byName('still.png').id, 16);
  nc.addClipToTrack(at.id, byName('music.mp3').id, 0);
  nc.setClipProp(c1.id, 'title', { on: true, text: 'NovaCut Demo', size: 80, x: 960, y: 200 });
  nc.setTransition(c1.id, { type: 'fade', duration: 2 });
  document.getElementById('ctxmenu').classList.add('hidden');
  return 'ok';
})()`);
await sleep(1200);

// preview a frame mid-transition
await ev(`window.__novacut.preview.seek(9)`);
await sleep(1500);
await shot('1-timeline-with-transition');

// tooltip hover
const geo = await ev(`(() => {
  const tl = window.__ncTL;
  const r = tl.canvas.getBoundingClientRect();
  const vt = window.__novacut.state.project.tracks[0];
  return JSON.stringify({ x: r.left + tl.timeToX(3) - tl.scrollEl.scrollLeft, y: r.top + tl.trackY(vt) + 30 - tl.scrollEl.scrollTop });
})()`);
{
  const p = JSON.parse(geo);
  await mouse('mouseMoved', p.x, p.y);
  await sleep(400);
}
await shot('2-hover-tooltip');

// right-click menu on clip
{
  const p = JSON.parse(geo);
  await mouse('mousePressed', p.x, p.y, { button: 'right', buttons: 2 });
  await mouse('mouseReleased', p.x, p.y, { button: 'right', buttons: 0 });
  await sleep(400);
}
await shot('3-clip-context-menu');

// dismiss, then marquee mid-drag
await ev(`document.getElementById('ctxmenu').classList.add('hidden')`);
const mg = await ev(`(() => {
  const tl = window.__ncTL;
  const r = tl.canvas.getBoundingClientRect();
  const at2 = window.__novacut.state.project.tracks[1];
  return JSON.stringify({
    x0: r.left + tl.timeToX(22) - tl.scrollEl.scrollLeft, y0: r.top + tl.trackY(at2) + 20 - tl.scrollEl.scrollTop,
    x1: r.left + tl.timeToX(2) - tl.scrollEl.scrollLeft, y1: r.top + tl.trackY(window.__novacut.state.project.tracks[0]) + 30 - tl.scrollEl.scrollTop
  });
})()`);
{
  const p = JSON.parse(mg);
  await mouse('mousePressed', p.x0, p.y0, { button: 'left', buttons: 1 });
  await mouse('mouseMoved', (p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2, { button: 'left', buttons: 1 });
  await sleep(200);
  console.log('marquee state mid-drag:', await ev(`JSON.stringify(window.__ncTL.getMarquee())`));
}
await shot('4-marquee-selection');
{
  const p = JSON.parse(mg);
  await mouse('mouseMoved', p.x1, p.y1, { button: 'left', buttons: 1 });
  await mouse('mouseReleased', p.x1, p.y1, { button: 'left', buttons: 0 });
  await sleep(300);
}

// transition context menu
const tg = await ev(`(() => {
  const tl = window.__ncTL;
  const nc = window.__novacut;
  const vt = nc.state.project.tracks[0];
  const clips = nc.clipsSorted(vt);
  const r = tl.canvas.getBoundingClientRect();
  return JSON.stringify({ x: r.left + tl.timeToX(9) - tl.scrollEl.scrollLeft, y: r.top + tl.trackY(vt) + 30 - tl.scrollEl.scrollTop });
})()`);
{
  const p = JSON.parse(tg);
  await mouse('mousePressed', p.x, p.y, { button: 'right', buttons: 2 });
  await mouse('mouseReleased', p.x, p.y, { button: 'right', buttons: 0 });
  await sleep(400);
}
await shot('5-transition-menu');
await ev(`document.getElementById('ctxmenu').classList.add('hidden')`);

// export modal
await ev(`document.getElementById('btn-export').click()`);
await sleep(400);
await shot('6-export-dialog');
await ev(`document.getElementById('exp-cancel').click()`);

ws.close();
console.log('done');
process.exit(0);