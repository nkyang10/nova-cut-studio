// ui-smoke.mjs - resilient CDP driver for the NovaCut UI.
// Every step is logged to tools/shots-ui/progress.log so a stalled step is visible
// even when the tool call times out.
import fs from 'node:fs';
import nodePath from 'node:path';

const PORT = process.argv[2] || '9333';
const OUTDIR = nodePath.resolve('tools/shots-ui');
fs.mkdirSync(OUTDIR, { recursive: true });
const LOG = nodePath.join(OUTDIR, 'progress.log');
fs.writeFileSync(LOG, '');
const log = (msg) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`; fs.appendFileSync(LOG, line + '\n'); console.error(line); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function cdpTarget() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
}

const target = await cdpTarget();
if (!target) { log('no page target'); process.exit(1); }
const origin = new URL(target.url).origin;
log('target ' + target.url);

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
const send = (method, params = {}, timeoutMs = 20000) => {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return Promise.race([
    new Promise((resolve, reject) => pending.set(id, { resolve, reject })),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${method}`)), timeoutMs))
  ]);
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
log('cdp connected');
await send('Runtime.enable', {}, 8000).catch(e => log('Runtime.enable ' + e.message));
await send('Page.enable', {}, 8000).catch(e => log('Page.enable ' + e.message));
log('domains enabled');

async function ev(expression, timeoutMs = 25000) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' }, 25000);
  const p = nodePath.join(OUTDIR, name + '.png');
  fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
  log('saved ' + p);
}

await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 950, deviceScaleFactor: 1, mobile: false }, 8000);
log('viewport set');

// Reload once with dev hooks (skip when already there).
const dev = await ev('!!window.__novacut').catch(() => false);
if (!dev) {
  log('navigating to dev mode');
  await send('Page.navigate', { url: origin + '/index.html?dev=1' }, 12000).catch(e => log('navigate ' + e.message));
  await sleep(2800);
}
log('dev hooks: ' + await ev('!!window.__novacut'));

// Dismiss any native dialog that might block the renderer.
await ev(`(() => { const c = document.querySelector('.modal:not(.hidden)'); return c ? c.id : 'none'; })()`).catch(() => {});

log('building demo project');
await ev(`(async () => {
  const nc = window.__novacut;
  const MEDIA = ${JSON.stringify(nodePath.resolve('testmedia'))};
  nc.closeWelcome();
  nc.newProject();
  const added = await nc.importMedia([
    MEDIA + '\\\\clip1.mp4',
    MEDIA + '\\\\clip2.mp4',
    MEDIA + '\\\\still.png',
    MEDIA + '\\\\music.mp3'
  ]);
  window.__demoAdded = added.length;
  return added.length;
})()`, 60000);
log('media imported');

await ev(`(async () => {
  const nc = window.__novacut;
  const byName = (n) => nc.state.project.media.find(m => m.name === n);
  const vt = nc.state.project.tracks[0];
  const at = nc.state.project.tracks[1];
  const c1 = nc.addClipToTrack(vt.id, byName('clip1.mp4').id, 0);
  const c2 = nc.addClipToTrack(vt.id, byName('clip2.mp4').id, 3.4);
  const c3 = nc.addClipToTrack(vt.id, byName('still.png').id, 6.6);
  nc.addClipToTrack(at.id, byName('music.mp3').id, 0);
  if (c1) {
    nc.setClipProp(c1.id, 'title', {
      on: true, text: 'wait for it\u2026', x: 960, y: 360, size: 118,
      color: '#FFF7FB', animation: 'pop', bg: false, bgColor: '#FF8FC7',
      bgOpacity: 0.9, uppercase: true, font: 'rounded'
    });
    nc.setTransition(c1.id, { type: 'zoomin', duration: 0.6 });
  }
  if (c2) {
    nc.setClipProp(c2.id, 'fit', 'blur');
    nc.setTransition(c2.id, { type: 'circleopen', duration: 0.5 });
  }
  nc.importSubtitleCues([
    { start: 0.4, end: 2.4, text: "it's giving main character \u2728" },
    { start: 3.6, end: 5.6, text: '100% self-made promo' }
  ]);
  const st = nc.state.project.subtitleStyle;
  st.size = 58; st.bottom = 120; st.bg = true; st.bgColor = '#FF5C93'; st.bgOpacity = 0.85;
  st.animation = 'pop'; st.style = 'candy';
  nc.setBrand({ mediaId: byName('still.png').id, on: true, corner: 'tr', margin: 48, scale: 0.14, opacity: 0.9 });
  nc.setMix({ ducking: true, loudnorm: true });
  nc.setBeats({ bpm: 124, beats: Array.from({ length: 40 }, (_, i) => Math.round(i * 48.39) / 100), onsets: [], duration: 20 }, byName('music.mp3').id);
  nc.toggleBeatGrid(true);
  nc.setPlayhead(1.2);
  nc.addMarkerAtPlayhead();
  nc.setPlayhead(3.2);
  nc.addMarkerAtPlayhead();
  nc.setPlayhead(1.2);
  nc.selectClip(c1.id);
  nc.renderMediaBin();
  nc.renderStudio();
  nc.renderSubs();
  window.__ncTL.zoomFit();
  return 'ok';
})()`, 30000);
log('demo project built');

await sleep(4600); // let toasts fade, thumbnails/waveforms load and the decoder deliver a frame
log('els: ' + await ev('JSON.stringify(window.__novacut.preview.debugEls ? window.__novacut.preview.debugEls() : (window.__novacut.debugEls ? window.__novacut.debugEls() : null))'));
log('videos: ' + await ev(`JSON.stringify([...document.querySelectorAll('video')].map(v=>({rs:v.readyState,w:v.videoWidth,h:v.videoHeight,t:Math.round(v.currentTime*100)/100,err:v.error&&v.error.code,paused:v.paused})))`));
log('canvas center: ' + await ev(`(() => { const c=document.getElementById('preview-canvas'); const d=Array.from(c.getContext('2d').getImageData(Math.round(c.width/2), Math.round(c.height/2),1,1).data); return JSON.stringify({size:[c.width,c.height],center:d}); })()`));
await shot('02-editor-media');
await ev(`window.__novacut.switchTab('subs')`);
await sleep(500);
await shot('03-editor-captions');
await ev(`window.__novacut.switchTab('project')`);
await sleep(600);
await shot('04-editor-studio');

await ev(`window.__novacut.switchTab('media'); window.__novacut.openExportModal(false);`);
await sleep(600);
await shot('05-export');

await ev(`document.getElementById('export-modal').classList.add('hidden'); window.__novacut.openMontage();`);
await sleep(700);
await shot('06-montage');

await ev(`document.getElementById('montage-modal').classList.add('hidden'); window.__novacut.openCardModal();`);
await sleep(900);
await shot('07-card');

await ev(`document.getElementById('card-modal').classList.add('hidden'); document.getElementById('btn-help').click();`);
await sleep(400);
await shot('08-help');

await ev(`document.getElementById('help-modal').classList.add('hidden'); document.getElementById('btn-format').click();`);
await sleep(400);
await shot('09-format');

await ev(`(async () => {
  const nc = window.__novacut;
  document.getElementById('format-modal').classList.add('hidden');
  nc.setProjectPreset('shorts');
  nc.state.safeZones = true;
  document.getElementById('btn-safe').classList.add('active');
  for (const t of nc.state.project.tracks) for (const c of t.clips) {
    if (c.mediaId) nc.setClipFit(c.id, 'blur');
  }
  nc.setPlayhead(1.4);
  nc.switchTab('media');
  window.__ncTL.zoomFit();
  return 'shorts';
})()`, 30000);
await sleep(2200);
await shot('10-shorts-blur-safe');

await ev(`window.__novacut.openWelcome()`);
await sleep(800);
await shot('11-welcome-again');
log('done');
ws.close();
process.exit(0);
